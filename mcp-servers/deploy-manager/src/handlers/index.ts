// SPDX-License-Identifier: MIT

import { DeployMcpError } from "../lib/errors.js";
import { BrokerClient } from "../lib/http.js";
import { submitAndWait } from "../lib/jobs.js";
import { collectKnownSecrets, deepScrub } from "../lib/redact.js";
import {
  DeployPlanSchema,
  DeployRollbackSchema,
  DeployRunSchema,
  DeployStatusSchema,
  ProjectNameSchema,
  defineHandler,
  type Handler,
} from "./types.js";

const PROJECT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function resolveProject(inputProject: string | undefined): string {
  const raw = inputProject?.trim() || (process.env.DEPLOY_PROJECT ?? "").trim();
  if (!raw) {
    throw new DeployMcpError(
      "INVALID_ARGUMENT",
      "Missing project: pass 'project' in the tool input or set the DEPLOY_PROJECT environment variable.",
    );
  }
  if (!PROJECT_RE.test(raw) || !ProjectNameSchema.safeParse(raw).success) {
    throw new DeployMcpError("INVALID_ARGUMENT", `Invalid project name "${raw}": must match /^[a-z0-9][a-z0-9-]{0,62}$/`);
  }
  return raw;
}

async function runPlan(input: { project?: string; ref?: string; branch?: string }): Promise<object> {
  const project = resolveProject(input.project);
  const ref = input.ref ?? input.branch ?? "main";
  const client = new BrokerClient();
  const data = await client.request("POST", "/v1/deploy/plan", {
    body: { project, ref },
    maxRetries: 0,
    project,
  });
  return deepScrub(data, collectKnownSecrets());
}

export const deployPlanHandler = defineHandler(DeployPlanSchema, async (input) => {
  return runPlan(input);
});

export const deployRunHandler = defineHandler(DeployRunSchema, async (input) => {
  const project = resolveProject(input.project);
  if (input.dry_run === true) {
    return runPlan({ project, ref: input.ref, branch: input.branch });
  }
  const ref = input.ref ?? input.branch ?? "main";
  const client = new BrokerClient();
  return submitAndWait(client, { action: "deploy", project, ref }, input.idempotency_key, project);
});

export const deployRollbackHandler = defineHandler(DeployRollbackSchema, async (input) => {
  const project = resolveProject(input.project);
  const body: Record<string, unknown> = { action: "rollback", project };
  if (input.to_sha) body.to_sha = input.to_sha;
  const client = new BrokerClient();
  return submitAndWait(client, body, input.idempotency_key, project);
});

export const deployStatusHandler = defineHandler(DeployStatusSchema, async (input) => {
  const client = new BrokerClient();
  if (input.job_id) {
    const jobId = input.job_id;
    const data = await client.request("GET", `/v1/deploy/jobs/${encodeURIComponent(jobId)}?wait_ms=0`, {
      maxRetries: 0,
    });
    const scrubbed = deepScrub(data, collectKnownSecrets());
    return {
      ...scrubbed,
      job_id: typeof scrubbed.job_id === "string" && scrubbed.job_id ? scrubbed.job_id : jobId,
    };
  }
  const project = resolveProject(input.project);
  const data = await client.request("GET", `/v1/deploy/projects/${encodeURIComponent(project)}/status`, {
    maxRetries: 0,
    project,
  });
  const scrubbed = deepScrub(data, collectKnownSecrets());
  return {
    ...scrubbed,
    sha: scrubbed.sha ?? scrubbed.deployed_sha ?? null,
  };
});

export const handlers: Record<string, Handler> = {
  deploy_plan: deployPlanHandler,
  deploy_run: deployRunHandler,
  deploy_rollback: deployRollbackHandler,
  deploy_status: deployStatusHandler,
};
