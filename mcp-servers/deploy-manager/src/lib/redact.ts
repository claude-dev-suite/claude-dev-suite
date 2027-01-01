// SPDX-License-Identifier: MIT

import { readFileSync } from "node:fs";

const REDACTED = "[REDACTED]";
const URL_USERINFO_RE = /((?:https?|ssh):\/\/[^:/@\s]+:)[^@\s]+@/gi;
const HEADER_ASSIGN_RE = /((?:X-Agent-Token|Authorization)"?\s*[:=]\s*"?)(?:Bearer\s+)?[^\s,;"'}]+/gi;
const BEARER_RE = /\bBearer\s+[^\s,;"']+/gi;
const KV_ASSIGN_RE = /\b(token|password)(["']?\s*[:=]\s*["']?)([^\s,;"'}]+)/gi;

export function scrubSecrets(text: string, secrets: readonly string[] = []): string {
  let out = typeof text === "string" ? text : String(text ?? "");
  const seen = new Set<string>();
  for (const raw of secrets) {
    if (typeof raw !== "string") continue;
    const secret = raw.trim();
    if (secret.length < 3 || seen.has(secret)) continue;
    seen.add(secret);
    if (out.includes(secret)) out = out.split(secret).join(REDACTED);
  }
  out = out.replace(URL_USERINFO_RE, `$1${REDACTED}@`);
  out = out.replace(HEADER_ASSIGN_RE, `$1${REDACTED}`);
  out = out.replace(BEARER_RE, `Bearer ${REDACTED}`);
  out = out.replace(KV_ASSIGN_RE, `$1$2${REDACTED}`);
  return out;
}

export function deepScrub<T>(value: T, secrets: readonly string[] = collectKnownSecrets()): T {
  return scrubValue(value, secrets, new WeakSet<object>(), 0) as T;
}

function scrubValue(value: unknown, secrets: readonly string[], seen: WeakSet<object>, depth: number): unknown {
  if (typeof value === "string") return scrubSecrets(value, secrets);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value) || depth > 32) return "[TRUNCATED]";
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => scrubValue(item, secrets, seen, depth + 1));
    }
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (key === "X-Agent-Token" || key.toLowerCase() === "x-agent-token") continue;
      out[key] = scrubValue(entry, secrets, seen, depth + 1);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function collectKnownSecrets(): string[] {
  const secrets: string[] = [];
  try {
    for (const [name, raw] of Object.entries(process.env)) {
      if (typeof raw !== "string") continue;
      if (name.endsWith("_TOKEN_FILE")) {
        if (!raw.trim()) continue;
        try {
          const content = readFileSync(raw.trim(), "utf8").trim();
          if (content.length >= 3) secrets.push(content);
        } catch {
          // Unreadable token files are handled by the HTTP client on demand.
        }
      } else if (name.endsWith("_TOKEN")) {
        const value = raw.trim();
        if (value.length >= 3) secrets.push(value);
      }
    }
  } catch {
    // Never let secret collection itself throw during error handling.
  }
  return secrets;
}
