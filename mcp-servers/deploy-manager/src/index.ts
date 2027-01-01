// SPDX-License-Identifier: MIT
/**
 * Deploy Manager MCP Server
 *
 * Lightweight stdio client for a trusted host-side deployment broker.
 * The server never executes shell commands, opens Docker sockets or mounts host
 * paths; it only speaks HTTP(S) to DEPLOY_BROKER_URL with `X-Agent-Token`.
 *
 * Pattern: Async job + bounded client-side wait with server-side long-poll.
 * 1. Non-dry-run deploy_run and deploy_rollback submit POST /v1/deploy/jobs with
 *    an Idempotency-Key (crypto.randomUUID() unless input.idempotency_key). The
 *    single automatic retry on network error, timeout or 5xx reuses the exact
 *    same Idempotency-Key and JSON body so a lost response cannot double-deploy.
 * 2. Wait budget is DEPLOY_MCP_WAIT_TIMEOUT_MS (default 240000 ms). Each poll is
 *    GET /v1/deploy/jobs/<job_id>?wait_ms=<min(20000, remainingMs)>; the broker
 *    answers early when job state changes. Per-poll HTTP timeout is
 *    max(DEPLOY_MCP_HTTP_TIMEOUT_MS, wait + 10000) with a cleaned-up unref timer.
 *    Immediate non-terminal replies sleep DEPLOY_MCP_POLL_INTERVAL_MS (bounded
 *    by the remaining budget) before the next poll.
 * 3. Terminal jobs return their scrubbed result JSON (ok false is a normal result
 *    with rollback details, not an MCP error). If the budget expires first, the
 *    tool returns pending:true / JOB_STILL_RUNNING and tells the caller to poll
 *    deploy_status({ job_id }) instead of re-deploying or blindly rolling back.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { collectKnownSecrets, scrubSecrets } from "./lib/redact.js";
import { handlers } from "./handlers/index.js";
import {
  errorResponse,
  DeployPlanSchema,
  DeployRollbackSchema,
  DeployRunSchema,
  DeployStatusSchema,
} from "./handlers/types.js";

const server = new Server(
  {
    name: "deploy-manager-server",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  },
);

function inputSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export const TOOLS = [
  {
    name: "deploy_plan",
    description: "Preview a deployment via the broker (project and ref/branch); returns sha, diffstat and checks without deploying",
    schema: DeployPlanSchema,
  },
  {
    name: "deploy_run",
    description: "Deploy a project through the broker (or plan with dry_run) and wait bounded time for the async job result",
    schema: DeployRunSchema,
  },
  {
    name: "deploy_rollback",
    description: "Roll back a project on the broker (optionally to to_sha) and wait bounded time for the async rollback job",
    schema: DeployRollbackSchema,
  },
  {
    name: "deploy_status",
    description: "Check one broker deploy job by job_id (single non-blocking poll) or current project status by project",
    schema: DeployStatusSchema,
  },
];

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: inputSchema(t.schema) })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const handler = handlers[name];
  if (!handler) {
    return errorResponse(`Unknown tool: ${name}`);
  }
  try {
    return await handler(args);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return errorResponse(scrubSecrets(message, collectKnownSecrets()));
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Deploy Manager MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Deploy Manager MCP Server failed to start:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
