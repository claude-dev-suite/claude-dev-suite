// SPDX-License-Identifier: MIT

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { handlers, errorResponse } from "./handlers/index.js";
import { GitFetchSchema, GitPushSchema, GitStatusSchema, GitSyncRefsSchema } from "./handlers/types.js";

const server = new Server(
  {
    name: "git-forgejo-server",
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

const TOOLS = [
  { name: "git_status", description: "Local branch, HEAD sha, dirty files (no diffs) and ahead/behind tracking state", schema: GitStatusSchema },
  { name: "git_push", description: "Push a branch via the trusted broker or direct Forgejo HTTPS, then verify remote SHA", schema: GitPushSchema },
  { name: "git_fetch", description: "Fetch remote-tracking refs via broker or Forgejo HTTPS without touching local branches", schema: GitFetchSchema },
  { name: "git_sync_refs", description: "Sync and verify remote-tracking refs via broker or Forgejo HTTPS without resets", schema: GitSyncRefsSchema },
];

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: inputSchema(t.schema) })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const handler = handlers[name];
  if (!handler) return errorResponse(`Unknown tool: ${name}`, "INVALID_ARGUMENT");
  try {
    return await handler(args);
  } catch (e) {
    return errorResponse(e instanceof Error ? e.message : "Unknown error", "INTERNAL_ERROR");
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Git Forgejo MCP Server running on stdio");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
