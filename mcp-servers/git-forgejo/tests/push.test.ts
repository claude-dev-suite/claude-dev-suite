import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleGitPush } from "../src/handlers/push.js";
import { body, createTestSandbox, fakeGit, type GitCall, type GitRoute } from "./helpers.js";

const LOCAL_TOKEN = "fg_local_secret_token_9876543210abcdef";
const LOCAL_SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const REMOTE_URL = "https://forgejo.dgtlz.dev/mario/finance-assistant.git";

function localBaseRoutes(overrides: GitRoute[] = []): GitRoute[] {
  const defaults: GitRoute[] = [
    ["remote get-url origin", { stdout: "ssh://git@forgejo:22/mario/finance-assistant.git\n" }],
    ["symbolic-ref --short HEAD", { stdout: "main\n" }],
    ["rev-parse refs/heads/main", { stdout: `${LOCAL_SHA}\n` }],
    ["status --porcelain", { stdout: "" }],
    [/^ls-remote /, { stdout: `${LOCAL_SHA}\trefs/heads/main\n` }],
    [/^update-ref /, { stdout: "" }],
    [/push/, { stdout: "pushed\n" }],
  ];
  return [...overrides, ...defaults];
}

const sandbox = createTestSandbox();

describe("git_push (local HTTPS mode)", () => {
  let repoDir: string;
  let scriptPaths: string[];

  function trackAskpassFromCall(call: GitCall) {
    const script = call.opts.env?.GIT_ASKPASS;
    if (script) {
      scriptPaths.push(script);
      sandbox.trackAskpassDir(path.dirname(script));
      expect(fs.existsSync(script)).toBe(true);
    }
  }

  beforeEach(() => {
    sandbox.setup();
    scriptPaths = [];
    const root = sandbox.mkdtemp("gf-root-");
    repoDir = path.join(root, "finance-assistant");
    fs.mkdirSync(repoDir, { recursive: true });
    process.env.GIT_MCP_ALLOWED_ROOTS = root;
    process.env.FORGEJO_URL = "https://forgejo.dgtlz.dev";
    process.env.FORGEJO_TOKEN = LOCAL_TOKEN;
  });

  afterEach(() => {
    sandbox.assertAskpassCleaned();
    sandbox.teardown();
    for (const script of scriptPaths) {
      expect(fs.existsSync(script)).toBe(false);
    }
  });

  it("normalizes ssh remote to FORGEJO_URL, pushes via ephemeral askpass, verifies ls-remote and updates tracking ref", async () => {
    const { calls } = fakeGit(localBaseRoutes([
      [/push/, (call) => {
        trackAskpassFromCall(call);
        const script = call.opts.env?.GIT_ASKPASS ?? "";
        const scriptContent = fs.readFileSync(script, "utf8");
        expect(scriptContent).not.toContain(LOCAL_TOKEN);
        expect(call.opts.env?.GIT_FORGEJO_MCP_ASKPASS_TOKEN).toBe(LOCAL_TOKEN);
        expect(call.opts.env?.GIT_TERMINAL_PROMPT).toBe("0");
        expect(call.opts.env?.GIT_ASKPASS).toBe(script);
        return { stdout: "Everything up-to-date\n" };
      }],
    ]));

    const res = await handleGitPush({ repo: repoDir });
    expect(res.isError).toBeUndefined();
    const b = body(res);
    expect(b).toMatchObject({
      ok: true,
      mode: "local",
      branch: "main",
      sha: LOCAL_SHA,
      remote_url_host: "forgejo.dgtlz.dev",
      pushed_refs: ["refs/heads/main"],
    });
    expect(typeof b.message).toBe("string");
    expect(JSON.stringify(res)).not.toContain(LOCAL_TOKEN);

    const pushCall = calls.find((c) => c.subArgs[0] === "push");
    expect(pushCall).toBeDefined();
    expect(pushCall!.sub).toBe(`push ${REMOTE_URL} refs/heads/main:refs/heads/main`);
    expect(pushCall!.sub).not.toContain("--force");
    expect(pushCall!.sub).not.toContain("+refs/heads");
    expect(calls.some((c) => c.sub.startsWith("ls-remote " + REMOTE_URL))).toBe(true);
    expect(calls.some((c) => c.sub === `update-ref refs/remotes/origin/main ${LOCAL_SHA}`)).toBe(true);
    expect(calls.some((c) => c.sub.includes("remote set-url") || c.sub.startsWith("config "))).toBe(false);
    for (const c of calls) {
      expect(c.args[1]).toBe(`safe.directory=${repoDir}`);
    }
  });

  it("supports scp-like and http remote URLs without modifying remote config", async () => {
    for (const rawUrl of ["git@forgejo:mario/finance-assistant.git", "http://forgejo:3000/mario/finance-assistant.git"]) {
      const { calls } = fakeGit(localBaseRoutes([
        ["remote get-url origin", { stdout: `${rawUrl}\n` }],
        [/push/, { stdout: "ok\n" }],
      ]));
      const b = body(await handleGitPush({ repo: repoDir, remote: "origin" }));
      expect(b.ok).toBe(true);
      const pushCall = calls.find((c) => c.subArgs[0] === "push");
      expect(pushCall!.args).toContain(REMOTE_URL);
      expect(calls.some((c) => c.sub.includes("set-url"))).toBe(false);
    }
  });

  it("maps non-fast-forward rejection to NOT_FAST_FORWARD and never updates tracking ref", async () => {
    const { calls } = fakeGit(localBaseRoutes([
      [/push/, {
        exitCode: 1,
        stderr: `! [rejected] main -> main (non-fast-forward)\nerror: failed to push some refs to '${REMOTE_URL}'\nhint: fetch first\nremote: token=${LOCAL_TOKEN}\n`,
      }],
    ]));
    const res = await handleGitPush({ repo: repoDir });
    expect(res.isError).toBe(true);
    const b = body(res);
    expect(b.code).toBe("NOT_FAST_FORWARD");
    expect(b.error).toBeTruthy();
    expect(JSON.stringify(res)).not.toContain(LOCAL_TOKEN);
    expect(calls.some((c) => c.subArgs[0] === "update-ref")).toBe(false);
  });

  it("fails with TOKEN_MISSING before git push/ls-remote when no token is configured", async () => {
    delete process.env.FORGEJO_TOKEN;
    const { calls } = fakeGit(localBaseRoutes());
    const res = await handleGitPush({ repo: repoDir });
    expect(res.isError).toBe(true);
    expect(body(res).code).toBe("TOKEN_MISSING");
    expect(calls.some((c) => c.subArgs[0] === "push" || c.subArgs[0] === "ls-remote")).toBe(false);
  });

  it("fails with TOKEN_FILE_UNREADABLE when FORGEJO_TOKEN_FILE does not exist", async () => {
    delete process.env.FORGEJO_TOKEN;
    process.env.FORGEJO_TOKEN_FILE = path.join(sandbox.mkdtemp("gf-missing-"), "nope", "token.txt");
    const { calls } = fakeGit(localBaseRoutes());
    const res = await handleGitPush({ repo: repoDir });
    expect(res.isError).toBe(true);
    expect(body(res).code).toBe("TOKEN_FILE_UNREADABLE");
    expect(calls.some((c) => c.subArgs[0] === "push")).toBe(false);
  });

  it("reads FORGEJO_TOKEN_FILE trimmed and authenticates with it", async () => {
    const fileToken = "fg_file_token_5555666677778888";
    const dir = sandbox.mkdtemp("gf-token-file-");
    const file = path.join(dir, "token");
    fs.writeFileSync(file, `  ${fileToken}\r\n`, "utf8");
    delete process.env.FORGEJO_TOKEN;
    process.env.FORGEJO_TOKEN_FILE = file;

    fakeGit(localBaseRoutes([
      [/push/, (call) => {
        trackAskpassFromCall(call);
        expect(call.opts.env?.GIT_FORGEJO_MCP_ASKPASS_TOKEN).toBe(fileToken);
        return { stdout: "ok" };
      }],
    ]));
    const res = await handleGitPush({ repo: repoDir });
    expect(body(res).ok).toBe(true);
    expect(JSON.stringify(res)).not.toContain(fileToken);
  });

  it("never leaks the token in JSON output when git echoes it in stderr, stdout or credential URLs, and cleans askpass on failure", async () => {
    const { calls } = fakeGit(localBaseRoutes([
      [/push/, (call) => {
        trackAskpassFromCall(call);
        const script = call.opts.env?.GIT_ASKPASS ?? "";
        expect(fs.readFileSync(script, "utf8")).not.toContain(LOCAL_TOKEN);
        return {
          exitCode: 1,
          stdout: `pushing with https://oauth2:${LOCAL_TOKEN}@forgejo.dgtlz.dev/mario/finance-assistant.git\n`,
          stderr: `fatal: Authentication failed for 'https://oauth2:${LOCAL_TOKEN}@forgejo.dgtlz.dev/...' token=${LOCAL_TOKEN}\n`,
        };
      }],
    ]));
    const res = await handleGitPush({ repo: repoDir });
    expect(res.isError).toBe(true);
    expect(body(res).code).toBe("GIT_FAILED");
    const text = JSON.stringify(res);
    expect(text).not.toContain(LOCAL_TOKEN);
    expect(text).not.toContain(`oauth2:${LOCAL_TOKEN}@`);
    expect(calls.some((c) => c.subArgs[0] === "update-ref")).toBe(false);
  });

  it("cleans askpass directory even when ls-remote fails after a successful push", async () => {
    fakeGit(localBaseRoutes([
      [/push/, (call) => { trackAskpassFromCall(call); return { stdout: "ok" }; }],
      [/^ls-remote /, { exitCode: 128, stderr: "fatal: could not read from remote repository" }],
    ]));
    const res = await handleGitPush({ repo: repoDir });
    expect(res.isError).toBe(true);
    expect(scriptPaths.length).toBe(1);
  });

  it("returns PUSH_VERIFY_MISMATCH and skips update-ref when remote SHA differs after push", async () => {
    const otherSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const { calls } = fakeGit(localBaseRoutes([
      [/push/, (call) => { trackAskpassFromCall(call); return { stdout: "ok" }; }],
      [/^ls-remote /, { stdout: `${otherSha}\trefs/heads/main\n` }],
    ]));
    const res = await handleGitPush({ repo: repoDir });
    expect(res.isError).toBe(true);
    expect(body(res).code).toBe("PUSH_VERIFY_MISMATCH");
    expect(calls.some((c) => c.subArgs[0] === "update-ref")).toBe(false);
  });

  it("rejects repo paths outside GIT_MCP_ALLOWED_ROOTS without running push", async () => {
    const outside = sandbox.mkdtemp("gf-outside-");
    const { calls } = fakeGit(localBaseRoutes());
    const res = await handleGitPush({ repo: outside });
    expect(res.isError).toBe(true);
    expect(body(res).code).toBe("PATH_OUTSIDE_ALLOWED_ROOTS");
    expect(calls).toHaveLength(0);

    const traversal = await handleGitPush({ repo: path.join(repoDir, "..", "..", "..", "escape") });
    expect(body(traversal).code).toBe("PATH_OUTSIDE_ALLOWED_ROOTS");
  });

  it("enforces FORCE_NOT_ALLOWED without GIT_MCP_ALLOW_FORCE and passes --force-with-lease with it", async () => {
    const denied = fakeGit(localBaseRoutes());
    const resDenied = await handleGitPush({ repo: repoDir, force: true });
    expect(resDenied.isError).toBe(true);
    expect(body(resDenied).code).toBe("FORCE_NOT_ALLOWED");
    expect(denied.pushCalls()).toHaveLength(0);

    process.env.GIT_MCP_ALLOW_FORCE = "1";
    const allowed = fakeGit(localBaseRoutes([
      [/push/, (call) => { trackAskpassFromCall(call); return { stdout: "forced" }; }],
    ]));
    const resAllowed = await handleGitPush({ repo: repoDir, force: true });
    expect(resAllowed.isError).toBeUndefined();
    expect(allowed.pushCalls()).toHaveLength(1);
    const sub = allowed.pushCalls()[0].subArgs;
    expect(sub.includes("--force-with-lease") || sub.includes("--force")).toBe(true);
  });

  it("enforces allow_dirty:false with DIRTY_WORKTREE and warns by default when dirty", async () => {
    const dirtyRoutes = localBaseRoutes([["status --porcelain", { stdout: " M src/app.ts\n" }]]);
    fakeGit(dirtyRoutes);
    const denied = await handleGitPush({ repo: repoDir, allow_dirty: false });
    expect(denied.isError).toBe(true);
    expect(body(denied).code).toBe("DIRTY_WORKTREE");

    const allowedFake = fakeGit(localBaseRoutes([
      ["status --porcelain", { stdout: " M src/app.ts\n?? untracked.log\n" }],
      [/push/, (call) => { trackAskpassFromCall(call); return { stdout: "ok" }; }],
    ]));
    const allowed = await handleGitPush({ repo: repoDir });
    expect(allowed.isError).toBeUndefined();
    const b = body(allowed);
    expect(b.ok).toBe(true);
    expect(b.warning).toBeTruthy();
    expect(allowedFake.pushCalls()).toHaveLength(1);
  });

  it("rejects unsafe branch names and detached HEAD without explicit branch", async () => {
    fakeGit(localBaseRoutes());
    const unsafe = await handleGitPush({ repo: repoDir, branch: "--force" });
    expect(body(unsafe).code).toBe("INVALID_ARGUMENT");
    const dotdot = await handleGitPush({ repo: repoDir, branch: "main..evil" });
    expect(body(dotdot).code).toBe("INVALID_ARGUMENT");

    fakeGit(localBaseRoutes([["symbolic-ref --short HEAD", { exitCode: 128, stdout: "" }]]));
    const detached = await handleGitPush({ repo: repoDir });
    expect(body(detached).code).toBe("INVALID_ARGUMENT");
  });
});
