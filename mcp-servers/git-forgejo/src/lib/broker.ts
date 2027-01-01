// SPDX-License-Identifier: MIT

import * as fs from "fs";
import * as path from "path";
import { GitMcpError, deepScrub, registerSecret, scrubSecrets } from "./errors.js";
import { assertValidProject } from "./forgejo.js";

export type HttpFetch = (input: string, init?: RequestInit) => Promise<Response>;

const nativeHttpFetch: HttpFetch = (input, init) => fetch(input, init);
let httpFetch: HttpFetch = nativeHttpFetch;

export function setHttpFetch(fn: HttpFetch | null): HttpFetch {
  const prev = httpFetch;
  httpFetch = fn ?? nativeHttpFetch;
  return prev;
}

export function resolveBrokerProject(project: string | undefined, repo: string | undefined): string {
  const explicit = (project ?? "").trim();
  const fromEnv = (process.env.GIT_FORGEJO_PROJECT ?? "").trim();
  const resolved = explicit || fromEnv;
  if (!resolved) {
    throw new GitMcpError(
      "INVALID_ARGUMENT",
      "Broker mode needs a concrete 'project' argument or GIT_FORGEJO_PROJECT environment variable " +
        "(a repository directory name is not assumed to be the project name, e.g. /workspace).",
    );
  }
  return assertValidProject(resolved);
}

export function getBrokerBaseUrl(): string {
  const raw = (process.env.GIT_FORGEJO_BROKER_URL ?? "").trim();
  if (!raw) {
    throw new GitMcpError("INVALID_ARGUMENT", "GIT_FORGEJO_BROKER_URL is required when broker mode is selected.");
  }
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new GitMcpError("INVALID_ARGUMENT", "GIT_FORGEJO_BROKER_URL is not a valid URL.");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new GitMcpError("INVALID_ARGUMENT", "GIT_FORGEJO_BROKER_URL must use http or https.");
  }
  if (u.username || u.password) {
    throw new GitMcpError("INVALID_ARGUMENT", "GIT_FORGEJO_BROKER_URL must not contain credentials/userinfo.");
  }
  return raw.replace(/\/+$/, "");
}

export function readBrokerToken(): string {
  const direct = (process.env.GIT_FORGEJO_BROKER_TOKEN ?? "").trim();
  if (direct) {
    registerSecret(direct);
    return direct;
  }
  const file = (process.env.GIT_FORGEJO_BROKER_TOKEN_FILE ?? "").trim();
  if (file) {
    let content: string;
    try {
      content = fs.readFileSync(file, "utf8");
    } catch {
      throw new GitMcpError("TOKEN_FILE_UNREADABLE", `Could not read GIT_FORGEJO_BROKER_TOKEN_FILE: ${file}`, {
        token_file: file,
      });
    }
    const token = content.trim();
    if (!token) {
      throw new GitMcpError("TOKEN_MISSING", `GIT_FORGEJO_BROKER_TOKEN_FILE is empty: ${file}`, { token_file: file });
    }
    registerSecret(token);
    return token;
  }
  throw new GitMcpError(
    "TOKEN_MISSING",
    "Broker token is missing: set GIT_FORGEJO_BROKER_TOKEN or GIT_FORGEJO_BROKER_TOKEN_FILE.",
  );
}

function brokerTimeoutMs(): number {
  const n = Number(process.env.GIT_FORGEJO_BROKER_TIMEOUT_MS);
  if (!Number.isFinite(n) || n <= 0) return 60_000;
  return Math.min(600_000, Math.max(1_000, Math.floor(n)));
}

export type BrokerEndpoint = "/v1/git/push" | "/v1/git/fetch" | "/v1/git/sync";

export async function callBroker(
  endpoint: BrokerEndpoint,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const base = getBrokerBaseUrl();
  const token = readBrokerToken();
  const timeoutMs = brokerTimeoutMs();
  const url = `${base}${endpoint}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  let rawText: string;
  try {
    res = await httpFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Agent-Token": token,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    rawText = typeof res.text === "function" ? await res.text() : "";
  } catch (e) {
    const timedOut = controller.signal.aborted || (e instanceof Error && e.name === "AbortError");
    const detail = scrubSecrets(e instanceof Error ? e.message : String(e), [token]).slice(0, 1000);
    throw new GitMcpError(
      "BROKER_UNAVAILABLE",
      timedOut
        ? `Broker request timed out after ${timeoutMs} ms.`
        : `Broker request failed: ${detail || "network error"}`,
      { url, timeout_ms: timeoutMs, timed_out: timedOut, detail },
    );
  } finally {
    clearTimeout(timer);
  }

  const secrets = [token];
  const status = res.status;
  const bodySnippet = scrubSecrets(rawText.slice(0, 4000), secrets);
  let parsed: unknown;
  if (rawText.trim() !== "") {
    try {
      parsed = JSON.parse(rawText.slice(0, 65_536));
    } catch {
      parsed = undefined;
    }
  } else {
    parsed = {};
  }
  const obj = parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : undefined;
  const brokerMsgRaw = obj?.message ?? obj?.error;
  const brokerMsg = typeof brokerMsgRaw === "string"
    ? scrubSecrets(brokerMsgRaw, secrets).slice(0, 500)
    : "";

  if (status === 401 || status === 403) {
    throw new GitMcpError("BROKER_AUTH_FAILED", `Broker rejected the agent token (HTTP ${status}).`, {
      status,
      body: bodySnippet,
    });
  }
  if (status === 404) {
    throw new GitMcpError("BROKER_ERROR", `Broker endpoint ${endpoint} was not found (HTTP 404).`, {
      status,
      broker_code: "ENDPOINT_NOT_FOUND",
      body: bodySnippet,
    });
  }
  if (status === 409 && obj?.code === "NOT_FAST_FORWARD") {
    throw new GitMcpError(
      "NOT_FAST_FORWARD",
      brokerMsg || "Push rejected by Forgejo: non-fast-forward update. Fetch and integrate remote changes first.",
      { status, branch: payload.branch, broker_code: "NOT_FAST_FORWARD" },
    );
  }
  if (status >= 500) {
    throw new GitMcpError(
      "BROKER_ERROR",
      `Broker server error (HTTP ${status})${brokerMsg ? `: ${brokerMsg}` : ""}`,
      { status, body: bodySnippet },
    );
  }
  if (status < 200 || status >= 300) {
    throw new GitMcpError(
      "BROKER_ERROR",
      `Broker request failed (HTTP ${status})${brokerMsg ? `: ${brokerMsg}` : ""}`,
      { status, body: bodySnippet },
    );
  }
  if (parsed === undefined || !obj) {
    throw new GitMcpError("BROKER_ERROR", `Broker returned an unexpected non-JSON response (HTTP ${status}).`, {
      status,
      body: bodySnippet,
    });
  }
  return deepScrub(obj, secrets);
}
