// SPDX-License-Identifier: MIT

import { readFileSync } from "node:fs";
import { DeployMcpError } from "./errors.js";
import { collectKnownSecrets, scrubSecrets } from "./redact.js";

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

const defaultFetch: FetchFn = (url, init) => globalThis.fetch(url, init);
let httpFetch: FetchFn = defaultFetch;

export function setHttpFetch(fn: FetchFn | null): void {
  httpFetch = fn ?? defaultFetch;
}

export function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  const intValue = Math.floor(value);
  return Math.min(max, Math.max(min, intValue));
}

export interface BrokerConnection {
  baseUrl: string;
  httpTimeoutMs: number;
}

export function getBrokerConnection(): BrokerConnection {
  const rawUrl = (process.env.DEPLOY_BROKER_URL ?? "").trim();
  if (!rawUrl) {
    throw new DeployMcpError(
      "BROKER_CONFIG_MISSING",
      "DEPLOY_BROKER_URL is not configured. Set it to the trusted host-side deploy broker URL (e.g. http://host.docker.internal:8080).",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new DeployMcpError("INVALID_ARGUMENT", "DEPLOY_BROKER_URL is not a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new DeployMcpError("INVALID_ARGUMENT", "DEPLOY_BROKER_URL must use http: or https:");
  }
  if (parsed.username || parsed.password) {
    throw new DeployMcpError(
      "INVALID_ARGUMENT",
      "DEPLOY_BROKER_URL must not contain embedded credentials (username or password in URL is forbidden)",
    );
  }
  return {
    baseUrl: parsed.toString().replace(/\/+$/, ""),
    httpTimeoutMs: intEnv("DEPLOY_MCP_HTTP_TIMEOUT_MS", 30000, 1000, 600000),
  };
}

export function getBrokerToken(): string {
  const direct = (process.env.DEPLOY_BROKER_TOKEN ?? "").trim();
  if (direct) return direct;

  const filePath = (process.env.DEPLOY_BROKER_TOKEN_FILE ?? "").trim();
  if (filePath) {
    let content: string;
    try {
      content = readFileSync(filePath, "utf8");
    } catch {
      throw new DeployMcpError(
        "TOKEN_FILE_UNREADABLE",
        "Cannot read the token file pointed to by DEPLOY_BROKER_TOKEN_FILE. Check that the file exists and is readable by this container.",
      );
    }
    const token = content.trim();
    if (token) return token;
    throw new DeployMcpError(
      "TOKEN_MISSING",
      "The token file pointed to by DEPLOY_BROKER_TOKEN_FILE is empty. Set a non-empty per-instance broker token.",
    );
  }

  throw new DeployMcpError(
    "TOKEN_MISSING",
    "Broker token is missing. Set DEPLOY_BROKER_TOKEN or DEPLOY_BROKER_TOKEN_FILE with the per-instance broker token.",
  );
}

export interface RequestOptions {
  body?: Record<string, unknown>;
  idempotencyKey?: string;
  timeoutMs?: number;
  maxRetries?: number;
  project?: string;
}

interface AttemptFailure {
  code: string;
  kind: "timeout" | "network" | "http";
  retryable: boolean;
  message: string;
  details: Record<string, unknown>;
}

const RETRY_DELAY_MS = 250;
const MAX_TEXT_READ = 4 * 1024 * 1024;
const ERROR_SNIPPET = 64 * 1024;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class BrokerClient {
  get httpTimeoutMs(): number {
    return getBrokerConnection().httpTimeoutMs;
  }

  getJob(jobId: string, waitMs: number, timeoutMs: number): Promise<Record<string, unknown>> {
    return this.request(
      "GET",
      `/v1/deploy/jobs/${encodeURIComponent(jobId)}?wait_ms=${encodeURIComponent(String(waitMs))}`,
      { timeoutMs, maxRetries: 1 },
    );
  }

  async request(
    method: "GET" | "POST",
    path: string,
    options: RequestOptions = {},
  ): Promise<Record<string, unknown>> {
    const maxRetries = options.maxRetries ?? (method === "GET" || options.idempotencyKey ? 1 : 0);
    let lastFailure: AttemptFailure | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) await sleep(RETRY_DELAY_MS);
      const outcome = await this.attemptOnce(method, path, options);
      if (outcome.ok) return outcome.data;
      lastFailure = outcome.failure;
      if (!lastFailure.retryable) {
        throw new DeployMcpError(lastFailure.code, lastFailure.message, lastFailure.details);
      }
    }

    const failure = lastFailure!;
    throw new DeployMcpError(failure.code, failure.message, failure.details);
  }

  private async attemptOnce(
    method: "GET" | "POST",
    path: string,
    options: RequestOptions,
  ): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; failure: AttemptFailure }> {
    const conn = getBrokerConnection();
    const token = getBrokerToken();
    const timeoutMs = options.timeoutMs ?? conn.httpTimeoutMs;
    const url = `${conn.baseUrl}${path}`;

    const headers = new Headers({ "X-Agent-Token": token });
    if (options.body !== undefined) headers.set("Content-Type", "application/json");
    if (options.idempotencyKey) headers.set("Idempotency-Key", options.idempotencyKey);

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timer.unref();

    let response: Response;
    try {
      response = await httpFetch(url, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const detail = scrubSecrets(rawMessage, [...collectKnownSecrets(), token]).slice(0, 1000);
      if (timedOut || (err instanceof Error && err.name === "AbortError")) {
        return {
          ok: false,
          failure: {
            code: "TIMEOUT",
            kind: "timeout",
            retryable: true,
            message: `Broker request timed out after ${timeoutMs} ms (${method} ${path})`,
            details: { timeout_ms: timeoutMs, path },
          },
        };
      }
      return {
        ok: false,
        failure: {
          code: "BROKER_UNAVAILABLE",
          kind: "network",
          retryable: true,
          message: `Broker network error during ${method} ${path}: ${detail}`,
          details: { path, cause: detail },
        },
      };
    } finally {
      clearTimeout(timer);
    }

    const status = response.status;
    let text = "";
    try {
      text = (await response.text()).slice(0, MAX_TEXT_READ);
    } catch (err) {
      const detail = scrubSecrets(err instanceof Error ? err.message : String(err), [...collectKnownSecrets(), token]).slice(0, 1000);
      return {
        ok: false,
        failure: {
          code: "BROKER_UNAVAILABLE",
          kind: "network",
          retryable: true,
          message: `Failed reading broker response for ${method} ${path}: ${detail}`,
          details: { status, path },
        },
      };
    }

    const secrets = [...collectKnownSecrets(), token];
    if (status < 200 || status >= 300) {
      const reason = scrubSecrets(text.slice(0, ERROR_SNIPPET), secrets).slice(0, 1000);
      if (status === 401 || status === 403) {
        const projectNote = options.project ? ` (project "${options.project}")` : "";
        return {
          ok: false,
          failure: {
            code: "BROKER_AUTH_FAILED",
            kind: "http",
            retryable: false,
            message: `Broker authentication failed (HTTP ${status}): the per-instance broker token is missing/wrong or is not authorized for this project${projectNote}`,
            details: { status, ...(options.project ? { project: options.project } : {}) },
          },
        };
      }
      if (status === 400 || status === 404 || status === 409 || status === 422) {
        return {
          ok: false,
          failure: {
            code: status === 404 ? "BROKER_NOT_FOUND" : "BROKER_REJECTED",
            kind: "http",
            retryable: false,
            message: `Broker rejected ${method} ${path} (HTTP ${status})${reason ? `: ${reason}` : ""}`,
            details: { status, reason },
          },
        };
      }
      return {
        ok: false,
        failure: {
          code: "BROKER_UNAVAILABLE",
          kind: "http",
          retryable: status >= 500,
          message: `Broker request ${method} ${path} failed with HTTP ${status}${reason ? `: ${reason}` : ""}`,
          details: { status, reason },
        },
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return {
        ok: false,
        failure: {
          code: "BROKER_ERROR",
          kind: "http",
          retryable: false,
          message: `Broker returned a non-JSON response to ${method} ${path} (HTTP ${status})`,
          details: { status },
        },
      };
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        failure: {
          code: "BROKER_ERROR",
          kind: "http",
          retryable: false,
          message: `Broker returned an unexpected non-object JSON response to ${method} ${path}`,
          details: { status },
        },
      };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  }
}
