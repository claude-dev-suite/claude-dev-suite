import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleGitStatus } from "../src/handlers/status.js";
import { GitMcpError, scrubSecrets } from "../src/lib/errors.js";
import { runGit } from "../src/lib/exec.js";
import { body, createTestSandbox, fakeGit } from "./helpers.js";

const sandbox = createTestSandbox();
const SHA = "1111111111111111111111111111111111111111";
const UP_SHA = "2222222222222222222222222222222222222222";

describe("git_status", () => {
  let repoDir: string;

  beforeEach(() => {
    sandbox.setup();
    const root = sandbox.mkdtemp("gf-root-");
    repoDir = path.join(root, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    process.env.GIT_MCP_ALLOWED_ROOTS = root;
  });

  afterEach(() => {
    sandbox.assertAskpassCleaned();
    sandbox.teardown();
  });

  it("returns branch, sha, subject, dirty files and ahead/behind with safe.directory on every git call", async () => {
    const { calls } = fakeGit([
      ["symbolic-ref --short HEAD", { stdout: "main\n" }],
      ["rev-parse HEAD", { stdout: `${SHA}\n` }],
      ["log -1 --format=%s", { stdout: "feat: ship it\n" }],
      ["rev-parse refs/remotes/origin/main", { stdout: `${UP_SHA}\n` }],
      ["rev-list --left-right --count HEAD...refs/remotes/origin/main", { stdout: "2\t3\n" }],
      ["status --porcelain", { stdout: " M src/a.ts\n?? notes.md\n" }],
    ]);

    const res = await handleGitStatus({ repo: repoDir });
    expect(res.isError).toBeUndefined();
    const b = body(res);
    expect(b).toMatchObject({
      ok: true,
      repo: repoDir,
      branch: "main",
      sha: SHA,
      subject: "feat: ship it",
      clean: false,
      tracking_ref: "refs/remotes/origin/main",
      ahead: 2,
      behind: 3,
      upstream_sha: UP_SHA,
    });
    expect(b.dirty_files).toEqual([
      { code: "M", path: "src/a.ts" },
      { code: "??", path: "notes.md" },
    ]);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.args[0]).toBe("-c");
      expect(c.args[1]).toBe(`safe.directory=${repoDir}`);
      expect(c.args.slice(2, 4)).toEqual(["-c", "credential.helper="]);
    }
  });

  it("handles detached HEAD and missing tracking ref with null ahead/behind, and caps dirty_files at 100", async () => {
    const porcelain = Array.from({ length: 140 }, (_, i) => `?? f${i}.txt`).join("\n") + "\n";
    fakeGit([
      ["symbolic-ref --short HEAD", { exitCode: 128, stderr: "fatal: ref HEAD is not a symbolic ref" }],
      ["rev-parse HEAD", { stdout: `${SHA}\n` }],
      ["log -1 --format=%s", { stdout: "detached commit\n" }],
      ["status --porcelain", { stdout: porcelain }],
    ]);

    const b = body(await handleGitStatus({ repo: repoDir, remote: "upstream" }));
    expect(b.branch).toBeNull();
    expect(b.clean).toBe(false);
    expect(b.dirty_files).toHaveLength(100);
    expect(b.ahead).toBeNull();
    expect(b.behind).toBeNull();
    expect(b.upstream_sha).toBeNull();
  });

  it("returns null ahead/behind when tracking ref does not exist", async () => {
    fakeGit([
      ["symbolic-ref --short HEAD", { stdout: "topic\n" }],
      ["rev-parse HEAD", { stdout: `${SHA}\n` }],
      ["log -1 --format=%s", { stdout: "topic\n" }],
      ["rev-parse refs/remotes/origin/topic", { exitCode: 128, stderr: "fatal: Needed a single revision" }],
      ["status --porcelain", { stdout: "" }],
    ]);
    const b = body(await handleGitStatus({ repo: repoDir }));
    expect(b.tracking_ref).toBe("refs/remotes/origin/topic");
    expect(b.upstream_sha).toBeNull();
    expect(b.ahead).toBeNull();
    expect(b.behind).toBeNull();
    expect(b.clean).toBe(true);
  });

  it("classifies ENOENT and timeouts from runGit", async () => {
    fakeGit([]);
    const { setRawRunner } = await import("../src/lib/exec.js");
    setRawRunner(async () => ({
      ...{ stdout: "", stderr: "", exitCode: null, timedOut: false, stdoutTruncated: false, stderrTruncated: false },
      spawnError: Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" }),
    }));
    await expect(runGit(repoDir, ["status"])).rejects.toMatchObject({ code: "GIT_NOT_FOUND" });

    setRawRunner(async () => ({
      stdout: "", stderr: "", exitCode: null, timedOut: true, stdoutTruncated: false, stderrTruncated: false,
    }));
    await expect(runGit(repoDir, ["status"])).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(GitMcpError).toBeDefined();
    expect(scrubSecrets("https://u:p@host/x")).toBe("https://***@host/x");
  });
});
