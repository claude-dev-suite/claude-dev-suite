// SPDX-License-Identifier: MIT

export type GitMcpErrorCode =
  | "INVALID_ARGUMENT"
  | "PATH_OUTSIDE_ALLOWED_ROOTS"
  | "GIT_NOT_FOUND"
  | "GIT_FAILED"
  | "NOT_FAST_FORWARD"
  | "PUSH_VERIFY_MISMATCH"
  | "DIRTY_WORKTREE"
  | "FORCE_NOT_ALLOWED"
  | "TIMEOUT"
  | "TOKEN_MISSING"
  | "TOKEN_FILE_UNREADABLE"
  | "BROKER_UNAVAILABLE"
  | "BROKER_AUTH_FAILED"
  | "BROKER_ERROR"
  | "INTERNAL_ERROR";

export class GitMcpError extends Error {
  constructor(
    public readonly code: GitMcpErrorCode,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "GitMcpError";
  }
}

const registeredSecrets = new Set<string>();

export function registerSecret(secret: string | undefined): void {
  if (!secret || secret.length < 3) return;
  registeredSecrets.delete(secret);
  registeredSecrets.add(secret);
  while (registeredSecrets.size > 100) {
    const oldest = registeredSecrets.values().next().value as string;
    registeredSecrets.delete(oldest);
  }
}

function knownSecrets(extra?: string[]): string[] {
  const set = new Set<string>(registeredSecrets);
  for (const value of [process.env.FORGEJO_TOKEN, process.env.GIT_FORGEJO_BROKER_TOKEN]) {
    if (value && value.trim().length >= 3) set.add(value.trim());
  }
  for (const s of extra ?? []) {
    if (s && s.length >= 3) set.add(s);
  }
  return [...set];
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const URL_USERINFO_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s@]+@/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

export function scrubSecrets(text: string, secrets?: string[], useRegistered = true): string {
  if (!text) return text;
  let out = stripAnsi(text).replace(URL_USERINFO_RE, "$1***@").replace(BEARER_RE, "Bearer ***");
  const list = useRegistered ? knownSecrets(secrets) : (secrets ?? []).filter((s) => s && s.length >= 3);
  for (const s of list) {
    if (out.includes(s)) out = out.split(s).join("***");
    try {
      const encoded = encodeURIComponent(s);
      if (encoded !== s && out.includes(encoded)) out = out.split(encoded).join("***");
    } catch {
      /* non-encodable string */
    }
  }
  return out;
}

export function deepScrub<T>(value: T, secrets: string[] = [], seen = new WeakSet<object>()): T {
  if (typeof value === "string") {
    return scrubSecrets(value, secrets) as T;
  }
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value as object)) return "[circular]" as T;
  seen.add(value as object);
  if (Array.isArray(value)) {
    const out = value.map((item) => deepScrub(item, secrets, seen)) as T;
    seen.delete(value as object);
    return out;
  }
  if (value instanceof Error) {
    return { name: value.name, message: scrubSecrets(value.message, secrets) } as T;
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    out[key] = deepScrub(val, secrets, seen);
  }
  seen.delete(value as object);
  return out as T;
}
