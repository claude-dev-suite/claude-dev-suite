import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleGitFetch, handleGitSyncRefs } from "../src/handlers/sync.js";
import { body, createTestSandbox, fakeGit, type GitCall } from "./helpers.js";

const TOKEN = "fg_fetch_sync_token_abcdef0123456789";
const SHA = "cccccccccccccccccccccccccccccccccccccccc";
const REMOTE_URL = "https://forgejo.dgtlz.dev/mario/finance-assistant.git";

const sandbox = createTestSandbox();

describe("git_fetch and git_sync_refs (local)", () => {
  let repoDir: string;
  let scriptPaths: string[];

  function track(call: GitCall) {
    const script = call.opts.env?.GIT_ASKPASS;
    if (script) {
      scriptPaths.push(script);
      sandbox.trackAskpassDir(path.dirname(script));
      expect(fs.existsSync(script)).toBe(true);
      expect(call.opts.env?.GIT_TERMINAL_PROMPT).toBe("0");
      expect(call.opts.env?.GIT_FORGEJO_MCP_ASKPASS_TOKEN).toBe(TOKEN);
    }
  }

  beforeEach(() => {
    sandbox.setup();
    scriptPaths = [];
    const root = sandbox.mkdtemp("gf-sync-root-");
    repoDir = path.join(root, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    process.env.GIT_MCP_ALLOWED_ROOTS = root;
    process.env.FORGEJO_URL = "https://forgejo.dgtlz.dev/";
    process.env.FORGEJO_TOKEN = TOKEN;
  });

  afterEach(() => {
    sandbox.assertAskpassCleaned();
    sandbox.teardown();
    for (const s of scriptPaths) expect(fs.existsSync(s)).toBe(false);
  });

  function baseRoutes() {
    return fakeGit([
      ["remote get-url origin", { stdout: "git@forgejo:mario/finance-assistant.git\n" }],
      ["symbolic-ref --short HEAD", { stdout: "main\n" }],
      [/^fetch /, (call) => { track(call); return { stdout: "" }; }],
      [/^rev-parse refs\/remotes\/origin\/main$/, { stdout: `${SHA}\n` }],
    ]);
  }

  function assertNoLocalMutations(calls: ReturnType<typeof fakeGit>["calls"]) {
    for (const c of calls) {
      expect(c.subArgs[0]).not.toBe("reset");
      expect(c.subArgs[0]).not.toBe("checkout");
      expect(c.subArgs[0]).not.toBe("switch");
      expect(c.sub).not.toMatch(/^branch\s+.*(-f|--force|main)/);
    }
  }

  it("git_fetch uses remote-tracking refspec and never resets local branches", async () => {
    const { calls } = baseRoutes();
    const res = await handleGitFetch({ repo: repoDir, branch: "main", mode: "local" });
    expect(res.isError).toBeUndefined();
    const b = body(res);
    expect(b.ok).toBe(true);
    expect(b.mode).toBe("local");
    expect(b.remote).toBe("origin");
    expect(b.remote_sha).toBe(SHA);

    const fetchCall = calls.find((c) => c.subArgs[0] === "fetch");
    expect(fetchCall).toBeDefined();
    expect(fetchCall!.subArgs).toContain("--prune");
    expect(fetchCall!.subArgs).toContain("--no-tags");
    expect(fetchCall!.args).toContain(REMOTE_URL);
    expect(fetchCall!.args).toContain("+refs/heads/main:refs/remotes/origin/main");
    assertNoLocalMutations(calls);
    expect(JSON.stringify(res)).not.toContain(TOKEN);
  });

  it("git_fetch without branch fetches wildcard into refs/remotes", async () => {
    const { calls } = baseRoutes();
    const b = body(await handleGitFetch({ repo: repoDir, mode: "local" }));
    expect(b.ok).toBe(true);
    const fetchCall = calls.find((c) => c.subArgs[0] === "fetch");
    expect(fetchCall!.args).toContain("+refs/heads/*:refs/remotes/origin/*");
    assertNoLocalMutations(calls);
  });

  it("git_sync_refs fetches explicit current branch refspec, verifies tracking ref and never resets", async () => {
    const { calls } = baseRoutes();
    const b = body(await handleGitSyncRefs({ repo: repoDir, mode: "local" }));
    expect(b).toMatchObject({
      ok: true,
      mode: "local",
      remote: "origin",
      tracking_ref: "refs/remotes/origin/main",
      remote_sha: SHA,
    });
    expect(typeof b.message).toBe("string");
    const fetchCall = calls.find((c) => c.subArgs[0] === "fetch");
    expect(fetchCall!.args).toContain("+refs/heads/main:refs/remotes/origin/main");
    expect(calls.some((c) => c.sub === "rev-parse refs/remotes/origin/main")).toBe(true);
    assertNoLocalMutations(calls);
  });
});
