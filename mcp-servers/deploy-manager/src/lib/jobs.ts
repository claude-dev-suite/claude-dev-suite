// SPDX-License-Identifier: MIT

import { randomUUID } from "node:crypto";
import { DeployMcpError } from "./errors.js";
import { BrokerClient, intEnv } from "./http.js";
import { collectKnownSecrets, deepScrub, scrubSecrets } from "./redact.js";

const TERMINAL_STATUSES = new Set(["succeeded", "success", "failed", "rolled_back", "cancelled"]);
const NON_TERMINAL_FALLBACK = new Set(["queued", "running", "pending", "in_progress"]);

export interface JobPollClient {
  getJob(jobId: string, waitMs: number, timeoutMs: number): Promise<Record<string, unknown>>;
}

export interface WaitForJobOptions {
  budgetMs?: number;
  pollIntervalMs?: number;
  httpTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isTerminalJob(body: Record<string, unknown>): boolean {
  if (body.done === true) return true;
  const status = typeof body.status === "string" ? body.status.toLowerCase() : "";
  if (TERMINAL_STATUSES.has(status)) return true;
  if (!status && isPlainObject(body.result)) {
    const inner = body.result;
    if (inner.done === true) return true;
    if (typeof inner.status === "string" && TERMINAL_STATUSES.has(inner.status.toLowerCase())) return true;
  }
  return false;
}

export function sanitizeLogTail(value: unknown, secrets: readonly string[]): string {
  if (typeof value !== "string" || !value) return "";
  const cleaned = scrubSecrets(value, secrets);
  const lines = cleaned.split(/\r?\n/);
  const tail = lines.slice(-80).join("\n");
  const capped = tail.length > 16000 ? tail.slice(tail.length - 16000) : tail;
  return scrubSecrets(capped, secrets);
}

export function sanitizeSteps(steps: unknown, secrets: readonly string[]): Array<Record<string, unknown>> {
  if (!Array.isArray(steps)) return [];
  return steps.filter(isPlainObject).map((step) => ({
    name: typeof step.name === "string" ? scrubSecrets(step.name, secrets) : String(step.name ?? ""),
    ok: Boolean(step.ok),
    duration_ms: typeof step.duration_ms === "number" && Number.isFinite(step.duration_ms) ? step.duration_ms : null,
    log_tail: sanitizeLogTail(step.log_tail ?? step.log, secrets),
  }));
}

export function buildTerminalResult(body: Record<string, unknown>, jobId: string): Record<string, unknown> {
  const secrets = collectKnownSecrets();
  const rawSource = isPlainObject(body.result) ? body.result : body;
  const result = deepScrub(rawSource, secrets);
  const statusRaw = (typeof body.status === "string" ? body.status : undefined)
    ?? (typeof result.status === "string" ? result.status : undefined)
    ?? "";
  const status = statusRaw.toLowerCase();
  const ok = result.ok !== undefined ? Boolean(result.ok) : (status === "succeeded" || status === "success");
  const normalized: Record<string, unknown> = {
    ...result,
    ok,
    project: result.project ?? null,
    sha: result.sha ?? null,
    previous_sha: result.previous_sha ?? null,
    duration_ms: typeof result.duration_ms === "number" && Number.isFinite(result.duration_ms) ? result.duration_ms : null,
    steps: sanitizeSteps(result.steps, secrets),
    health: result.health !== undefined ? result.health : null,
    smoke: result.smoke !== undefined ? result.smoke : null,
    rolled_back: Boolean(result.rolled_back),
    job_id: typeof body.job_id === "string" && body.job_id ? body.job_id : jobId,
  };
  if (typeof normalized.status !== "string" && statusRaw) normalized.status = statusRaw;
  return normalized;
}

export async function waitForJob(
  client: JobPollClient,
  jobId: string,
  options: WaitForJobOptions = {},
): Promise<Record<string, unknown>> {
  const budgetMs = options.budgetMs ?? intEnv("DEPLOY_MCP_WAIT_TIMEOUT_MS", 240000, 5000, 3600000);
  const pollIntervalMs = options.pollIntervalMs ?? intEnv("DEPLOY_MCP_POLL_INTERVAL_MS", 2000, 50, 60000);
  const baseHttpTimeoutMs = options.httpTimeoutMs ?? intEnv("DEPLOY_MCP_HTTP_TIMEOUT_MS", 30000, 1000, 600000);
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  }));

  const start = now();
  let lastStatus = "queued";

  while (true) {
    const elapsed = now() - start;
    if (elapsed >= budgetMs) break;
    const remainingMs = budgetMs - elapsed;
    const waitMs = Math.max(1, Math.min(20000, Math.floor(remainingMs)));
    const pollStart = now();

    const body = await client.getJob(jobId, waitMs, Math.max(baseHttpTimeoutMs, waitMs + 10000));
    if (typeof body.status === "string" && body.status) lastStatus = body.status;

    if (isTerminalJob(body)) {
      return buildTerminalResult(body, jobId);
    }
    if (!NON_TERMINAL_FALLBACK.has(lastStatus.toLowerCase())) {
      lastStatus = typeof body.status === "string" ? body.status : lastStatus;
    }

    const afterPoll = now() - start;
    if (afterPoll >= budgetMs) break;
    const pollDuration = now() - pollStart;
    const remainingAfter = budgetMs - afterPoll;
    const delay = pollDuration < 100 ? Math.min(pollIntervalMs, remainingAfter) : 0;
    if (delay > 0) await sleep(delay);
  }

  return {
    ok: false,
    pending: true,
    code: "JOB_STILL_RUNNING",
    job_id: jobId,
    status: lastStatus,
    elapsed_ms: Math.max(0, Math.round(now() - start)),
    message: "Deploy still running on broker. Poll deploy_status({ job_id }) until terminal; do not start a duplicate deploy or blind rollback.",
  };
}

export async function submitAndWait(
  client: BrokerClient,
  body: Record<string, unknown>,
  idempotencyKey: string | undefined,
  project: string,
  waitOverrides: Pick<WaitForJobOptions, "budgetMs" | "pollIntervalMs"> = {},
): Promise<Record<string, unknown>> {
  const key = idempotencyKey ?? randomUUID();
  const submitted = await client.request("POST", "/v1/deploy/jobs", {
    body,
    idempotencyKey: key,
    maxRetries: 1,
    project,
  });

  const jobId = submitted.job_id;
  if (typeof jobId !== "string" || !jobId) {
    throw new DeployMcpError("BROKER_ERROR", "Broker job submission response is missing a valid job_id string", {
      status: typeof submitted.status === "string" ? submitted.status : undefined,
    });
  }
  if (isTerminalJob(submitted)) {
    return buildTerminalResult(submitted, jobId);
  }
  return waitForJob(client, jobId, waitOverrides);
}
