// SPDX-License-Identifier: MIT

import { z } from "zod";
import { DeployMcpError } from "../lib/errors.js";
import { collectKnownSecrets, deepScrub, scrubSecrets } from "../lib/redact.js";

export interface HandlerResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export type Handler = (args: unknown) => Promise<HandlerResult>;

export const ProjectNameSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "must match /^[a-z0-9][a-z0-9-]{0,62}$/");

export const DeployPlanSchema = z.object({
  project: z.string().min(1).max(63).optional().describe("Project name (defaults to DEPLOY_PROJECT)"),
  ref: z.string().min(1).max(256).optional().describe("Branch name or commit SHA (default: branch or main)"),
  branch: z.string().min(1).max(256).optional().describe("Branch name alias for ref"),
});

export const DeployRunSchema = z.object({
  project: z.string().min(1).max(63).optional().describe("Project name (defaults to DEPLOY_PROJECT)"),
  ref: z.string().min(1).max(256).optional().describe("Branch name or commit SHA (default: branch or main)"),
  branch: z.string().min(1).max(256).optional().describe("Branch name alias for ref"),
  dry_run: z.boolean().optional().default(false).describe("Only run deploy_plan preview without creating a job"),
  idempotency_key: z.string().min(8).max(128).optional().describe("Optional client-supplied Idempotency-Key (8-128 chars)"),
});

export const DeployRollbackSchema = z.object({
  project: z.string().min(1).max(63).optional().describe("Project name (defaults to DEPLOY_PROJECT)"),
  to_sha: z.string().min(1).max(128).optional().describe("Target commit SHA to roll back to (optional)"),
  idempotency_key: z.string().min(8).max(128).optional().describe("Optional client-supplied Idempotency-Key (8-128 chars)"),
});

export const DeployStatusSchema = z.object({
  project: z.string().min(1).max(63).optional().describe("Project name (defaults to DEPLOY_PROJECT)"),
  job_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional().describe("Job ID for a single non-blocking status check"),
});

export function jsonResponse(data: object): HandlerResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
  };
}

export function errorResponse(message: string, extra: Record<string, unknown> = {}): HandlerResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: message, ...extra }) }],
    isError: true,
  };
}

export function defineHandler<S extends z.ZodType>(
  schema: S,
  fn: (input: z.output<S>) => Promise<object>,
): Handler {
  return async (args) => {
    const secrets = collectKnownSecrets();
    const parsed = schema.safeParse(args ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
      const message = scrubSecrets(`Invalid arguments: ${issues.join("; ")}`, secrets);
      return errorResponse(message, { code: "INVALID_ARGUMENT" });
    }
    try {
      return jsonResponse(deepScrub(await fn(parsed.data), secrets));
    } catch (e) {
      const liveSecrets = collectKnownSecrets();
      if (e instanceof DeployMcpError) {
        const details = deepScrub(e.details, liveSecrets) as Record<string, unknown>;
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: scrubSecrets(e.message, liveSecrets),
              code: e.code,
              ...details,
            }),
          }],
          isError: true,
        };
      }
      const rawMessage = e instanceof Error ? e.message : String(e);
      return errorResponse(scrubSecrets(rawMessage, liveSecrets));
    }
  };
}
