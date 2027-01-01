// SPDX-License-Identifier: MIT

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deployPlanHandler, deployRunHandler, deployStatusHandler } from "../src/handlers/index.js";
import { setHttpFetch } from "../src/lib/http.js";
import { jsonReply, mockBrokerFetch, parseBody } from "./helpers.js";

const BASE = "http://broker.internal:9321";
const TOKEN = "super-secret-per-instance-token-xyz789";
const savedEnv = { ...process.env };
let tempDirs: string[] = [];

beforeEach(() => {
  process.env.DEPLOY_BROKER_URL = BASE;
  process.env.DEPLOY_BROKER_TOKEN = TOKEN;
  delete process.env.DEPLOY_BROKER_TOKEN_FILE;
  delete process.env.DEPLOY_PROJECT;
  process.env.DEPLOY_MCP_POLL_INTERVAL_MS = "50";
  tempDirs = [];
});

afterEach(() => {
  setHttpFetch(null);
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("authentication and token resolution", () => {
  for (const status of [401, 403]) {
    it(`returns BROKER_AUTH_FAILED on HTTP ${status} with exactly 1 fetch and no token leak`, async () => {
      const calls = mockBrokerFetch([jsonReply({ error: `bad token ${TOKEN}` }, status)]);
      const res = await deployRunHandler({ project: "finance" });
      expect(res.isError).toBe(true);
      const body = parseBody(res);
      expect(body.code).toBe("BROKER_AUTH_FAILED");
      expect(body.status).toBe(status);
      expect(calls).toHaveLength(1);
      expect(JSON.stringify(res)).not.toContain(TOKEN);
    });
  }

  it("returns TOKEN_MISSING without calling fetch when token is absent", async () => {
    delete process.env.DEPLOY_BROKER_TOKEN;
    const calls = mockBrokerFetch([jsonReply({ ok: true })]);
    const res = await deployPlanHandler({ project: "finance" });
    expect(res.isError).toBe(true);
    expect(parseBody(res).code).toBe("TOKEN_MISSING");
    expect(calls).toHaveLength(0);
  });

  it("returns TOKEN_MISSING when token file exists but is empty", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deploy-mcp-token-"));
    tempDirs.push(dir);
    const file = join(dir, "token");
    writeFileSync(file, "   \n", "utf8");
    delete process.env.DEPLOY_BROKER_TOKEN;
    process.env.DEPLOY_BROKER_TOKEN_FILE = file;
    const calls = mockBrokerFetch([jsonReply({ ok: true })]);
    const res = await deployPlanHandler({ project: "finance" });
    expect(parseBody(res).code).toBe("TOKEN_MISSING");
    expect(calls).toHaveLength(0);
  });

  it("returns TOKEN_FILE_UNREADABLE without calling fetch for unreadable file", async () => {
    delete process.env.DEPLOY_BROKER_TOKEN;
    process.env.DEPLOY_BROKER_TOKEN_FILE = join(tmpdir(), "definitely-missing-deploy-token-file-99999");
    const calls = mockBrokerFetch([jsonReply({ ok: true })]);
    const res = await deployPlanHandler({ project: "finance" });
    expect(res.isError).toBe(true);
    expect(parseBody(res).code).toBe("TOKEN_FILE_UNREADABLE");
    expect(calls).toHaveLength(0);
  });

  it("uses token from DEPLOY_BROKER_TOKEN_FILE and trims it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deploy-mcp-token-"));
    tempDirs.push(dir);
    const file = join(dir, "token");
    const fileToken = "file-token-value-987654";
    writeFileSync(file, `${fileToken}\n`, "utf8");
    delete process.env.DEPLOY_BROKER_TOKEN;
    process.env.DEPLOY_BROKER_TOKEN_FILE = file;

    const calls = mockBrokerFetch([jsonReply({ ok: true })]);
    const res = await deployPlanHandler({ project: "finance" });
    expect(res.isError).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0].headers.get("x-agent-token")).toBe(fileToken);
  });

  it("prefers non-empty DEPLOY_BROKER_TOKEN over token file", async () => {
    process.env.DEPLOY_BROKER_TOKEN = TOKEN;
    process.env.DEPLOY_BROKER_TOKEN_FILE = "/nonexistent/should/not/be/read";
    const calls = mockBrokerFetch([jsonReply({ ok: true })]);
    await deployPlanHandler({ project: "finance" });
    expect(calls[0].headers.get("x-agent-token")).toBe(TOKEN);
  });
});

describe("broker URL validation", () => {
  it("fails BROKER_CONFIG_MISSING without fetch when URL is missing", async () => {
    delete process.env.DEPLOY_BROKER_URL;
    const calls = mockBrokerFetch([jsonReply({ ok: true })]);
    const res = await deployPlanHandler({ project: "finance" });
    expect(res.isError).toBe(true);
    expect(parseBody(res).code).toBe("BROKER_CONFIG_MISSING");
    expect(calls).toHaveLength(0);
  });

  it("rejects URLs with embedded username/password without fetch", async () => {
    process.env.DEPLOY_BROKER_URL = "http://user:embeddedpass@broker.internal:9321";
    const calls = mockBrokerFetch([jsonReply({ ok: true })]);
    const res = await deployPlanHandler({ project: "finance" });
    expect(res.isError).toBe(true);
    expect(parseBody(res).code).toBe("INVALID_ARGUMENT");
    expect(calls).toHaveLength(0);
  });
});

describe("secret redaction and broker errors", () => {
  it("redacts token, bearer header and URL userinfo in HTTP 400 rejection", async () => {
    mockBrokerFetch([jsonReply({ error: `invalid token ${TOKEN}`, detail: `Bearer ${TOKEN} https://u:${TOKEN}@host/x` }, 400)]);
    const res = await deployPlanHandler({ project: "finance" });
    expect(res.isError).toBe(true);
    const raw = JSON.stringify(res);
    expect(raw).not.toContain(TOKEN);
    expect(raw).not.toContain("embeddedpass");
    expect(raw).toContain("[REDACTED]");
    expect(parseBody(res).code).toBe("BROKER_REJECTED");
  });

  it("redacts secrets after 500 retry exhaustion", async () => {
    const calls = mockBrokerFetch([
      jsonReply({ error: `server saw ${TOKEN}` }, 500),
      jsonReply({ error: `server saw ${TOKEN}` }, 500),
    ]);
    const res = await deployRunHandler({ project: "finance" });
    expect(res.isError).toBe(true);
    expect(parseBody(res).code).toBe("BROKER_UNAVAILABLE");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
    expect(JSON.stringify(res)).not.toContain(TOKEN);
    expect(JSON.stringify(res)).toContain("[REDACTED]");
  });

  it("redacts token echoed inside network error messages", async () => {
    mockBrokerFetch([
      new Error(`connect failed using token ${TOKEN}`),
      new Error(`connect failed using token ${TOKEN}`),
    ]);
    const res = await deployPlanHandler({ project: "finance" });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).not.toContain(TOKEN);
    expect(JSON.stringify(res)).toContain("[REDACTED]");
  });

  it("redacts token from token file in unexpected errors via collectKnownSecrets", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deploy-mcp-token-"));
    tempDirs.push(dir);
    const file = join(dir, "token");
    const fileToken = "file-only-super-secret-77777";
    writeFileSync(file, fileToken, "utf8");
    process.env.DEPLOY_BROKER_TOKEN_FILE = file;

    mockBrokerFetch([
      new Error(`socket hang up while sending ${fileToken}`),
      new Error(`socket hang up while sending ${fileToken}`),
    ]);
    const res = await deployRunHandler({ project: "finance" });
    expect(JSON.stringify(res)).not.toContain(fileToken);
    expect(JSON.stringify(res)).toContain("[REDACTED]");
  });

  it("truncates step log_tail to <=80 lines and <=16000 chars with redaction", async () => {
    const longLog = Array.from({ length: 220 }, (_, i) => `line ${i} ${i % 10 === 0 ? TOKEN : "ok"}`).join("\n");
    mockBrokerFetch([
      jsonReply({ job_id: "jlog", status: "succeeded", result: { ok: true, steps: [{ name: "build", ok: true, log: longLog }] } }),
    ]);
    const res = await deployRunHandler({ project: "finance" });
    expect(res.isError).toBeUndefined();
    const step = parseBody(res).steps[0];
    expect(step.log_tail.split("\n")).toHaveLength(80);
    expect(step.log_tail.length).toBeLessThanOrEqual(16000);
    expect(step.log_tail).not.toContain(TOKEN);
    expect(step.log_tail).toContain("[REDACTED]");
    expect(step.log_tail).toContain("line 219");
  });

  it("returns BROKER_ERROR on non-JSON 200 and BROKER_ERROR when job_id missing in submit", async () => {
    mockBrokerFetch([{ status: 200, text: "<html>bad gateway</html>" }]);
    const planRes = await deployPlanHandler({ project: "finance" });
    expect(planRes.isError).toBe(true);
    expect(parseBody(planRes).code).toBe("BROKER_ERROR");

    mockBrokerFetch([jsonReply({ status: "queued" }, 202)]);
    const runRes = await deployRunHandler({ project: "finance" });
    expect(runRes.isError).toBe(true);
    expect(parseBody(runRes).code).toBe("BROKER_ERROR");

    const calls = mockBrokerFetch([jsonReply({ error: "not found" }, 404)]);
    const statusRes = await deployStatusHandler({ job_id: "missing" });
    expect(parseBody(statusRes).code).toBe("BROKER_NOT_FOUND");
    expect(calls).toHaveLength(1);
  });
});
