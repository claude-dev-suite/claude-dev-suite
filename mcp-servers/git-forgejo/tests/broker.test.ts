import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleGitPush } from "../src/handlers/push.js";
import { handleGitFetch, handleGitSyncRefs } from "../src/handlers/sync.js";
import { setHttpFetch } from "../src/lib/broker.js";
import { body, createTestSandbox, fakeGit } from "./helpers.js";

const BROKER_TOKEN = "agent_broker_secret_tok_1234567890xyz";
const BROKER_URL = "http://broker.internal:9100";

function jsonResponse(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
}

const sandbox = createTestSandbox();

describe("broker mode and HTTP client", () => {
  let calls: Array<{ url: string; init?: RequestInit }>;
  let nextReply: (url: string, init?: RequestInit) => Promise<Response> | Response;

  beforeEach(() => {
    sandbox.setup();
    calls = [];
    nextReply = () => jsonResponse({ ok: true });
    process.env.GIT_FORGEJO_BROKER_URL = BROKER_URL;
    process.env.GIT_FORGEJO_BROKER_TOKEN = BROKER_TOKEN;
    setHttpFetch(async (url, init) => {
      calls.push({ url, init });
      return nextReply(url, init);
    });
  });

  afterEach(() => {
    sandbox.assertAskpassCleaned();
    sandbox.teardown();
  });

  it("pushes via POST /v1/git/push with X-Agent-Token, no git or Forgejo token needed, body without token", async () => {
    delete process.env.GIT_FORGEJO_BROKER_TOKEN;
    const dir = sandbox.mkdtemp("gf-broker-tok-");
    const tokenFile = path.join(dir, "broker-token");
    fs.writeFileSync(tokenFile, `${BROKER_TOKEN}\n`, "utf8");
    process.env.GIT_FORGEJO_BROKER_TOKEN_FILE = tokenFile;

    const git = fakeGit([]);
    nextReply = () => jsonResponse({
      ok: true,
      branch: "main",
      sha: "1234567890abcdef1234567890abcdef12345678",
      remote_url_host: "forgejo.dgtlz.dev",
      pushed_refs: ["refs/heads/main"],
      message: "Broker pushed main",
      extra_info: "kept",
    });

    const res = await handleGitPush({ project: "finance", branch: "main", mode: "auto" });
    expect(res.isError).toBeUndefined();
    const b = body(res);
    expect(b).toMatchObject({
      ok: true,
      mode: "broker",
      branch: "main",
      sha: "1234567890abcdef1234567890abcdef12345678",
      remote_url_host: "forgejo.dgtlz.dev",
      pushed_refs: ["refs/heads/main"],
      message: "Broker pushed main",
      extra_info: "kept",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BROKER_URL}/v1/git/push`);
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers["X-Agent-Token"]).toBe(BROKER_TOKEN);
    expect(headers["Content-Type"]).toBe("application/json");
    const sent = JSON.parse(String(calls[0].init?.body));
    expect(sent).toEqual({ project: "finance", branch: "main", remote: "origin", force: false });
    expect(JSON.stringify(sent)).not.toContain(BROKER_TOKEN);
    expect(calls[0].url).not.toContain(BROKER_TOKEN);
    expect(JSON.stringify(res)).not.toContain(BROKER_TOKEN);
    expect(git.calls).toHaveLength(0);
  });

  it("uses mode broker explicitly and force requires GIT_MCP_ALLOW_FORCE before HTTP call", async () => {
    const denied = await handleGitPush({ project: "finance", force: true, mode: "broker" });
    expect(denied.isError).toBe(true);
    expect(body(denied).code).toBe("FORCE_NOT_ALLOWED");
    expect(calls).toHaveLength(0);

    process.env.GIT_MCP_ALLOW_FORCE = "true";
    const ok = await handleGitPush({ project: "finance", force: true, mode: "broker" });
    expect(body(ok).ok).toBe(true);
    const sent = JSON.parse(String(calls[0].init?.body));
    expect(sent.force).toBe(true);
  });

  it("returns BROKER_AUTH_FAILED for 401 and 403 without retrying", async () => {
    for (const status of [401, 403]) {
      calls = [];
      nextReply = () => jsonResponse({ error: "unauthorized" }, status);
      const res = await handleGitPush({ project: "finance", mode: "broker" });
      expect(res.isError).toBe(true);
      expect(body(res).code).toBe("BROKER_AUTH_FAILED");
      expect(calls).toHaveLength(1);
    }
  });

  it("fails with TOKEN_MISSING before calling fetch when broker token is missing", async () => {
    delete process.env.GIT_FORGEJO_BROKER_TOKEN;
    const res = await handleGitPush({ project: "finance", mode: "broker" });
    expect(res.isError).toBe(true);
    expect(body(res).code).toBe("TOKEN_MISSING");
    expect(calls).toHaveLength(0);
  });

  it("scrubs broker token from network errors and 500 response bodies", async () => {
    nextReply = () => { throw new Error(`connect refused for ${BROKER_URL} token=${BROKER_TOKEN}`); };
    const netRes = await handleGitPush({ project: "finance", mode: "broker" });
    expect(netRes.isError).toBe(true);
    expect(body(netRes).code).toBe("BROKER_UNAVAILABLE");
    expect(JSON.stringify(netRes)).not.toContain(BROKER_TOKEN);

    nextReply = () => new Response(`upstream boom with secret ${BROKER_TOKEN} inside`, { status: 500 });
    const text500 = await handleGitPush({ project: "finance", mode: "broker" });
    expect(text500.isError).toBe(true);
    expect(body(text500).code).toBe("BROKER_ERROR");
    expect(JSON.stringify(text500)).not.toContain(BROKER_TOKEN);

    nextReply = () => jsonResponse({ message: `bad token ${BROKER_TOKEN}` }, 500);
    const json500 = await handleGitPush({ project: "finance", mode: "broker" });
    expect(json500.isError).toBe(true);
    expect(JSON.stringify(json500)).not.toContain(BROKER_TOKEN);
  });

  it("rejects broker URLs containing userinfo credentials with INVALID_ARGUMENT", async () => {
    process.env.GIT_FORGEJO_BROKER_URL = `https://user:pass@broker.internal:9100`;
    const res = await handleGitPush({ project: "finance", mode: "broker" });
    expect(body(res).code).toBe("INVALID_ARGUMENT");
    expect(calls).toHaveLength(0);
  });

  it("validates project: required via arg or env for workspace basename, and slug regex", async () => {
    delete process.env.GIT_FORGEJO_PROJECT;
    const missing = await handleGitPush({ mode: "broker" });
    expect(body(missing).code).toBe("INVALID_ARGUMENT");
    process.env.GIT_FORGEJO_PROJECT = "from-env";
    const wsRepo = sandbox.mkdtemp("gf-ws-");
    const wsDir = path.join(wsRepo, "workspace");
    fs.mkdirSync(wsDir);
    const ws = body(await handleGitPush({ repo: wsDir, mode: "broker" }));
    expect(ws.ok).toBe(true);
    expect(JSON.parse(String(calls[calls.length - 1].init?.body)).project).toBe("from-env");
    const explicit = await handleGitPush({ repo: wsDir, project: "finance", mode: "broker" });
    expect(body(explicit).ok).toBe(true);
    const badSlug = await handleGitPush({ project: "Bad_Project", mode: "broker" });
    expect(body(badSlug).code).toBe("INVALID_ARGUMENT");
  });

  it("maps broker fetch and sync_refs to /v1/git/fetch and /v1/git/sync", async () => {
    nextReply = (url) => jsonResponse({
      ok: true,
      remote: "origin",
      remote_sha: "abc",
      tracking_ref: "refs/remotes/origin/main",
      message: "done via broker",
      endpoint: url,
    });
    const f = body(await handleGitFetch({ project: "finance", branch: "main" }));
    expect(f.mode).toBe("broker");
    expect(f.remote_sha).toBe("abc");
    const s = body(await handleGitSyncRefs({ project: "finance", branch: "main", mode: "broker" }));
    expect(s.mode).toBe("broker");
    expect(s.message).toBe("done via broker");

    expect(calls.map((c) => c.url)).toEqual([
      `${BROKER_URL}/v1/git/fetch`,
      `${BROKER_URL}/v1/git/sync`,
    ]);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ project: "finance", branch: "main", remote: "origin" });
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ project: "finance", branch: "main", remote: "origin" });
  });
});

describe("broker project resolution and broker non-fast-forward mapping", () => {
  it("uses GIT_FORGEJO_PROJECT env even when workspace path basename is /workspace", async () => {
    sandbox.setup();
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    try {
      delete process.env.GIT_FORGEJO_PROJECT;
      process.env.GIT_FORGEJO_PROJECT = "finance";
      process.env.GIT_FORGEJO_BROKER_URL = BROKER_URL;
      process.env.GIT_FORGEJO_BROKER_TOKEN = BROKER_TOKEN;
      setHttpFetch(async (url, init) => {
        calls.push({ url, init });
        return jsonResponse({ ok: true, branch: "main", sha: "abc", pushed_refs: ["refs/heads/main"] });
      });
      const ws = sandbox.mkdtemp("workspace").replace(/\\/g, "/");
      const workspaceDir = `${ws}/workspace`;
      fs.mkdirSync(workspaceDir, { recursive: true });
      const res = await handleGitPush({ repo: workspaceDir, branch: "main", mode: "broker" });
      expect(res.isError).toBeUndefined();
      expect(JSON.parse(String(calls[0]!.init?.body))).toMatchObject({ project: "finance", branch: "main" });
    } finally {
      sandbox.teardown();
    }
  });

  it("maps broker HTTP 409 code NOT_FAST_FORWARD to structured NOT_FAST_FORWARD", async () => {
    sandbox.setup();
    try {
      process.env.GIT_FORGEJO_BROKER_URL = BROKER_URL;
      process.env.GIT_FORGEJO_BROKER_TOKEN = BROKER_TOKEN;
      setHttpFetch(async () =>
        jsonResponse({ ok: false, code: "NOT_FAST_FORWARD", error: `rejected for ${BROKER_TOKEN}` }, 409)
      );
      const res = await handleGitPush({ project: "finance", branch: "main", mode: "broker" });
      expect(res.isError).toBe(true);
      expect(body(res).code).toBe("NOT_FAST_FORWARD");
      expect(JSON.stringify(res)).not.toContain(BROKER_TOKEN);
    } finally {
      sandbox.teardown();
    }
  });
});
