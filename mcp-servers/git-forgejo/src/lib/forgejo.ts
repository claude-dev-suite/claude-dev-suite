// SPDX-License-Identifier: MIT

import * as fs from "fs";
import { GitMcpError, registerSecret, scrubSecrets } from "./errors.js";

export type OperationMode = "broker" | "local";

export function resolveOperationMode(mode: "auto" | "broker" | "local"): OperationMode {
  if (mode === "broker") return "broker";
  if (mode === "auto" && (process.env.GIT_FORGEJO_BROKER_URL ?? "").trim() !== "") return "broker";
  return "local";
}

export function isForceAllowed(): boolean {
  const v = process.env.GIT_MCP_ALLOW_FORCE;
  return v === "1" || v === "true";
}

export function assertForceAllowed(force: boolean): void {
  if (force && !isForceAllowed()) {
    throw new GitMcpError(
      "FORCE_NOT_ALLOWED",
      "force: true requires GIT_MCP_ALLOW_FORCE=1 (or true) on the server environment.",
    );
  }
}

export function assertValidBranch(branch: string): string {
  const ok =
    branch.length > 0 &&
    branch.length <= 255 &&
    !branch.startsWith("-") &&
    !branch.startsWith("/") &&
    !branch.endsWith("/") &&
    !branch.endsWith(".") &&
    !branch.includes("..") &&
    !branch.includes("@{") &&
    !/[\s~^:?*\\[\]\x00-\x1f\x7f]/.test(branch);
  if (!ok) {
    throw new GitMcpError("INVALID_ARGUMENT", `Unsafe or invalid branch name: ${scrubSecrets(branch)}`);
  }
  return branch;
}

export function assertValidRemote(remote: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(remote) || remote.includes("..")) {
    throw new GitMcpError("INVALID_ARGUMENT", `Invalid remote name: ${scrubSecrets(remote)}`);
  }
  return remote;
}

export function assertValidProject(project: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(project)) {
    throw new GitMcpError("INVALID_ARGUMENT", `Invalid Forgejo project name: '${scrubSecrets(project)}' (expected /^[a-z0-9][a-z0-9-]{0,62}$/).`);
  }
  return project;
}

export function readForgejoToken(): string {
  const direct = (process.env.FORGEJO_TOKEN ?? "").trim();
  if (direct) {
    registerSecret(direct);
    return direct;
  }
  const file = (process.env.FORGEJO_TOKEN_FILE ?? "").trim();
  if (file) {
    let content: string;
    try {
      content = fs.readFileSync(file, "utf8");
    } catch {
      throw new GitMcpError("TOKEN_FILE_UNREADABLE", `Could not read FORGEJO_TOKEN_FILE: ${file}`, {
        token_file: file,
      });
    }
    const token = content.trim();
    if (!token) {
      throw new GitMcpError("TOKEN_MISSING", `FORGEJO_TOKEN_FILE is empty: ${file}`, { token_file: file });
    }
    registerSecret(token);
    return token;
  }
  throw new GitMcpError(
    "TOKEN_MISSING",
    "A Forgejo token is required in local mode: set FORGEJO_TOKEN or FORGEJO_TOKEN_FILE.",
  );
}

export function getForgejoBaseUrl(): string {
  const raw = (process.env.FORGEJO_URL ?? "").trim();
  if (!raw) {
    throw new GitMcpError("INVALID_ARGUMENT", "FORGEJO_URL is required for local git operations (e.g. https://forgejo.example.com).");
  }
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new GitMcpError("INVALID_ARGUMENT", "FORGEJO_URL is not a valid URL.");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new GitMcpError("INVALID_ARGUMENT", "FORGEJO_URL must use http or https.");
  }
  if (u.username || u.password) {
    throw new GitMcpError("INVALID_ARGUMENT", "FORGEJO_URL must not contain userinfo/credentials.");
  }
  return raw.replace(/\/+$/, "");
}

export function normalizeRemoteUrl(rawRemoteUrl: string): string {
  const firstLine = rawRemoteUrl.split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine || firstLine.includes("\0")) {
    throw new GitMcpError("INVALID_ARGUMENT", "Remote URL is empty.");
  }
  let repoPath: string | undefined;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(firstLine)) {
    try {
      const u = new URL(firstLine);
      repoPath = u.pathname.replace(/^\/+/, "");
    } catch {
      throw new GitMcpError("INVALID_ARGUMENT", "Remote URL could not be parsed.");
    }
  } else {
    const scp = /^(?:[^@/\s]+@)?[^:/\s]+:(.+)$/.exec(firstLine);
    if (scp) repoPath = scp[1].replace(/^\/+/, "");
  }
  if (!repoPath || /\s/.test(repoPath) || repoPath.split("/").some((seg) => seg === "..")) {
    throw new GitMcpError("INVALID_ARGUMENT", "Unsupported remote URL format for Forgejo HTTPS normalization.");
  }
  const pushUrl = `${getForgejoBaseUrl()}/${repoPath}`;
  new URL(pushUrl);
  return pushUrl;
}

export interface DirtyEntry {
  code: string;
  path: string;
}

export function parsePorcelain(stdout: string): DirtyEntry[] {
  const out: DirtyEntry[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const code = line.slice(0, 2).trim();
    let p = line.slice(3).trim();
    const arrow = p.indexOf(" -> ");
    if (arrow >= 0) p = p.slice(arrow + 4).trim();
    if (p.startsWith('"') && p.endsWith('"') && p.length >= 2) p = p.slice(1, -1);
    out.push({ code, path: p });
  }
  return out;
}
