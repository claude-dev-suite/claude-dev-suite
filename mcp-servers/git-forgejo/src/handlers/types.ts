// SPDX-License-Identifier: MIT

import { z } from "zod";
import { GitMcpError, deepScrub, scrubSecrets } from "../lib/errors.js";

export interface HandlerResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export type Handler = (args: unknown) => Promise<HandlerResult>;

const repoField = z.string().min(1).max(4096).optional().describe("Repository path confined to GIT_MCP_ALLOWED_ROOTS");
const projectField = z.string().min(1).max(63).optional().describe("Forgejo project slug for broker operations");
const branchField = z.string().min(1).max(255).optional().describe("Branch name (defaults to the current branch)");
const remoteField = z.string().min(1).max(128).default("origin").describe("Git remote name (default: origin)");
const modeField = z.enum(["auto", "broker", "local"]).default("auto").describe("Broker vs local HTTPS mode");

export const GitStatusSchema = z.object({
  repo: repoField,
  remote: remoteField,
});

export const GitPushSchema = z.object({
  repo: repoField,
  project: projectField,
  branch: branchField,
  remote: remoteField,
  force: z.boolean().default(false).describe("Force push with lease (requires GIT_MCP_ALLOW_FORCE)"),
  allow_dirty: z.boolean().default(true).describe("Allow uncommitted changes (only commits are pushed)"),
  mode: modeField,
});

export const GitFetchSchema = z.object({
  repo: repoField,
  project: projectField,
  branch: branchField,
  remote: remoteField,
  mode: modeField,
});

export const GitSyncRefsSchema = z.object({
  repo: repoField,
  project: projectField,
  branch: branchField,
  remote: remoteField,
  mode: modeField,
});

export type GitStatusInput = z.output<typeof GitStatusSchema>;
export type GitPushInput = z.output<typeof GitPushSchema>;
export type GitFetchInput = z.output<typeof GitFetchSchema>;
export type GitSyncRefsInput = z.output<typeof GitSyncRefsSchema>;

export function jsonResponse(data: object): HandlerResult {
  return {
    content: [{ type: "text", text: JSON.stringify(deepScrub(data)) }],
  };
}

export function errorResponse(message: string, code = "GIT_FAILED", details: Record<string, unknown> = {}): HandlerResult {
  const payload = deepScrub({ ...details, error: scrubSecrets(message).slice(0, 2000), code });
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    isError: true,
  };
}

export function defineHandler<S extends z.ZodType>(
  schema: S,
  fn: (input: z.output<S>) => Promise<object>,
): Handler {
  return async (args) => {
    const parsed = schema.safeParse(args ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
      return errorResponse(`Invalid arguments: ${issues.join("; ")}`, "INVALID_ARGUMENT");
    }
    try {
      return jsonResponse(await fn(parsed.data));
    } catch (e) {
      if (e instanceof GitMcpError) {
        return errorResponse(e.message, e.code, e.details);
      }
      return errorResponse(e instanceof Error ? e.message : String(e), "INTERNAL_ERROR");
    }
  };
}
