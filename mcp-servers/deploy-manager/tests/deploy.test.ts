// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deployPlanHandler,
  deployRollbackHandler,
  deployRunHandler,
  deployStatusHandler,
} from "../src/handlers/index.js";
import { setHttpFetch } from "../src/lib/http.js";
import { waitForJob } from "../src/lib/jobs.js";
import { jsonReply, mockBrokerFetch, parseBody } from "./helpers.js";

const BASE = "http://broker.internal:9321";
const TOKEN = "inst-secret-token-abc123";
const savedEnv = { ...process.env };

beforeEach(() => {
  process.env.DEPLOY_BROKER_URL = BASE;
  process.env.DEPLOY_BROKER_TOKEN = TOKEN;
  delete process.env.DEPLOY_BROKER_TOKEN_FILE;
  delete process.env.DEPLOY_PROJECT;
  process.env.DEPLOY_MCP_POLL_INTERVAL_MS = "50";
  process.env.DEPLOY_MCP_HTTP_TIMEOUT_MS = "5000";
});

afterEach(() => {
  setHttpFetch(null);
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
  vi.useRealTimers();
});

describe("deploy_plan", () => {
  it("calls POST /v1/deploy/plan with X-Agent-Token and default ref main", async () => {
    const calls = mockBrokerFetch([
      jsonReply({ ok: true, sha: "abc123", diffstat: "3 files", services: ["web"], healthchecks: ["/healthz"] }),
    ]);
    const res = await deployPlanHandler({ project: "finance" });
    expect(res.isError).toBeUndefined();
    const body = parseBody(res);
    expect(body).toMatchObject({ ok: true, sha: "abc123", diffstat: "3 files", services: ["web"], healthchecks: ["/healthz"] });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/v1/deploy/plan`);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].headers.get("x-agent-token")).toBe(TOKEN);
    expect(calls[0].headers.get("content-type")).toBe("application/json");
    expect(calls[0].bodyParsed).toEqual({ project: "finance", ref: "main" });
  });

  it("supports explicit SHA ref and branch alias", async () => {
    const calls = mockBrokerFetch([jsonReply({ ok: true, ref: "deadbeef" }), jsonReply({ ok: true, ref: "feat/x" })]);
    await deployPlanHandler({ project: "finance", ref: "deadbeef" });
    await deployPlanHandler({ project: "finance", branch: "feat/x" });
    expect(calls[0].bodyParsed).toEqual({ project: "finance", ref: "deadbeef" });
    expect(calls[1].bodyParsed).toEqual({ project: "finance", ref: "feat/x" });
  });

  it("resolves project from DEPLOY_PROJECT, input overrides, missing gives INVALID_ARGUMENT", async () => {
    process.env.DEPLOY_PROJECT = "finance";
    const calls = mockBrokerFetch([jsonReply({ ok: true }), jsonReply({ ok: true })]);
    const res1 = await deployPlanHandler({});
    expect(res1.isError).toBeUndefined();
    await deployPlanHandler({ project: "billing" });
    expect(calls[0].bodyParsed.project).toBe("finance");
    expect(calls[1].bodyParsed.project).toBe("billing");

    delete process.env.DEPLOY_PROJECT;
    const resMissing = await deployPlanHandler({});
    expect(resMissing.isError).toBe(true);
    const body = parseBody(resMissing);
    expect(body.code).toBe("INVALID_ARGUMENT");
    expect(body.error).toContain("DEPLOY_PROJECT");
    expect(body.error).toContain("project");
    expect(calls).toHaveLength(2);

    const resBad = await deployPlanHandler({ project: "Bad_Project!" });
    expect(resBad.isError).toBe(true);
    expect(parseBody(resBad).code).toBe("INVALID_ARGUMENT");
  });
});

describe("deploy_run", () => {
  it("dry_run:true calls plan and never creates a job", async () => {
    const calls = mockBrokerFetch([jsonReply({ ok: true, plan: "preview" })]);
    const res = await deployRunHandler({ project: "finance", dry_run: true });
    expect(res.isError).toBeUndefined();
    expect(parseBody(res).plan).toBe("preview");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/v1/deploy/plan`);
  });

  it("runs an async job via bounded long-poll until succeeded", async () => {
    const calls = mockBrokerFetch([
      jsonReply({ job_id: "j1", status: "queued" }, 202),
      jsonReply({ job_id: "j1", status: "running" }),
      jsonReply({
        job_id: "j1",
        status: "succeeded",
        done: true,
        result: {
          ok: true,
          project: "finance",
          sha: "abc",
          previous_sha: "prev",
          duration_ms: 1234,
          steps: [{ name: "build", ok: true, duration_ms: 1000, log_tail: "built ok" }],
          health: { ok: true },
          smoke: { ok: true },
          rolled_back: false,
        },
      }),
    ]);

    const res = await deployRunHandler({ project: "finance", ref: "main" });
    expect(res.isError).toBeUndefined();
    const body = parseBody(res);
    expect(body.ok).toBe(true);
    expect(body.sha).toBe("abc");
    expect(body.previous_sha).toBe("prev");
    expect(body.duration_ms).toBe(1234);
    expect(body.rolled_back).toBe(false);
    expect(body.job_id).toBe("j1");
    expect(body.steps).toEqual([{ name: "build", ok: true, duration_ms: 1000, log_tail: "built ok" }]);

    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/v1/deploy/jobs`);
    expect(calls[0].headers.get("idempotency-key")).toBeTruthy();
    expect(calls[0].bodyParsed).toEqual({ action: "deploy", project: "finance", ref: "main" });

    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const poll of calls.slice(1)) {
      expect(poll.method).toBe("GET");
      expect(poll.headers.get("x-agent-token")).toBe(TOKEN);
      const parsed = new URL(poll.url);
      expect(parsed.pathname).toBe("/v1/deploy/jobs/j1");
      const wait = Number(parsed.searchParams.get("wait_ms"));
      expect(wait).toBeGreaterThan(0);
      expect(wait).toBeLessThanOrEqual(20000);
    }
  });

  it("returns failed job with automatic rollback as a non-isError JSON result", async () => {
    mockBrokerFetch([
      jsonReply({ job_id: "jrb", status: "queued" }, 202),
      jsonReply({
        job_id: "jrb",
        status: "failed",
        result: {
          ok: false,
          project: "finance",
          sha: "badsha",
          previous_sha: "goodsha",
          rolled_back: true,
          steps: [{ name: "health", ok: false, duration_ms: 20, log_tail: "boom" }],
          health: { ok: false },
          error: "healthcheck failed",
        },
      }),
    ]);
    const res = await deployRunHandler({ project: "finance" });
    expect(res.isError).not.toBe(true);
    const body = parseBody(res);
    expect(body.ok).toBe(false);
    expect(body.rolled_back).toBe(true);
    expect(body.error).toBe("healthcheck failed");
    expect(body.job_id).toBe("jrb");
  });
});

describe("wait budget expiry and deploy_status", () => {
  it("waitForJob returns JOB_STILL_RUNNING pending result within injected budget", async () => {
    const client = {
      getJob: vi.fn(async (jobId: string, _waitMs: number) => ({ job_id: jobId, status: "running" })),
    };
    const result = await waitForJob(client, "j-long", { budgetMs: 50, pollIntervalMs: 5 });
    expect(result.pending).toBe(true);
    expect(result.code).toBe("JOB_STILL_RUNNING");
    expect(result.job_id).toBe("j-long");
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("rolled_back", true);
    expect(String(result.message)).toContain("do not start a duplicate deploy");
    expect(client.getJob.mock.calls.length).toBeGreaterThan(0);

    const calls = mockBrokerFetch([
      jsonReply({ job_id: "j-long", status: "succeeded", result: { ok: true, sha: "late" } }),
    ]);
    const statusRes = await deployStatusHandler({ job_id: "j-long" });
    expect(statusRes.isError).toBeUndefined();
    const statusBody = parseBody(statusRes);
    expect(statusBody.status).toBe("succeeded");
    expect(statusBody.result.sha).toBe("late");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/v1/deploy/jobs/j-long?wait_ms=0");
  });

  it("deploy_status({ job_id }) performs exactly one GET with wait_ms=0", async () => {
    const calls = mockBrokerFetch([
      jsonReply({ status: "running", progress: 40 }),
    ]);
    const res = await deployStatusHandler({ job_id: "job_ABC-123" });
    expect(res.isError).toBeUndefined();
    const body = parseBody(res);
    expect(body.job_id).toBe("job_ABC-123");
    expect(body.progress).toBe(40);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("GET");
    expect(new URL(calls[0].url).searchParams.get("wait_ms")).toBe("0");
  });

  it("deploy_status without job_id queries project status and normalizes sha from deployed_sha", async () => {
    const calls = mockBrokerFetch([
      jsonReply({ project: "finance", deployed_sha: "fedcba", healthy: true }),
    ]);
    const res = await deployStatusHandler({ project: "finance" });
    expect(res.isError).toBeUndefined();
    const body = parseBody(res);
    expect(body.sha).toBe("fedcba");
    expect(calls[0].url).toBe(`${BASE}/v1/deploy/projects/finance/status`);
    expect(calls[0].headers.get("x-agent-token")).toBe(TOKEN);
  });
});

describe("deploy_rollback and idempotent retry", () => {
  it("rolls back with action rollback, to_sha and Idempotency-Key", async () => {
    const calls = mockBrokerFetch([
      jsonReply({ job_id: "r1", status: "running" }, 202),
      jsonReply({ job_id: "r1", status: "rolled_back", result: { ok: true, sha: "oldsha", rolled_back: true } }),
    ]);
    const res = await deployRollbackHandler({ project: "finance", to_sha: "oldsha", idempotency_key: "custom-key-1234" });
    expect(res.isError).toBeUndefined();
    const body = parseBody(res);
    expect(body.ok).toBe(true);
    expect(body.rolled_back).toBe(true);
    expect(body.job_id).toBe("r1");
    expect(calls[0].bodyParsed).toEqual({ action: "rollback", project: "finance", to_sha: "oldsha" });
    expect(calls[0].headers.get("idempotency-key")).toBe("custom-key-1234");

    const calls2 = mockBrokerFetch([
      jsonReply({ job_id: "r2", status: "succeeded", result: { ok: true, rolled_back: true } }),
    ]);
    await deployRollbackHandler({ project: "finance" });
    expect(calls2[0].bodyParsed).toEqual({ action: "rollback", project: "finance" });
    expect(calls2[0].headers.get("idempotency-key")).toBeTruthy();
  });

  it("retries failed POST /jobs with the exact same Idempotency-Key", async () => {
    const calls = mockBrokerFetch([
      new TypeError("fetch failed"),
      jsonReply({ job_id: "jretry", status: "queued" }, 202),
      jsonReply({ job_id: "jretry", status: "succeeded", result: { ok: true, sha: "abc" } }),
    ]);
    const res = await deployRunHandler({ project: "finance" });
    expect(res.isError).toBeUndefined();
    expect(parseBody(res).ok).toBe(true);
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[0].headers.get("idempotency-key")).toBeTruthy();
    expect(posts[0].headers.get("idempotency-key")).toBe(posts[1].headers.get("idempotency-key"));
    expect(posts[0].bodyRaw).toBe(posts[1].bodyRaw);
  });
});
