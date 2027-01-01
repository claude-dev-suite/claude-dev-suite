// SPDX-License-Identifier: MIT

import { createAskpass } from "../lib/askpass.js";
import { callBroker, resolveBrokerProject } from "../lib/broker.js";
import { GitMcpError } from "../lib/errors.js";
import { runGit } from "../lib/exec.js";
import {
  assertForceAllowed,
  assertValidBranch,
  assertValidRemote,
  normalizeRemoteUrl,
  parsePorcelain,
  readForgejoToken,
  resolveOperationMode,
} from "../lib/forgejo.js";
import { resolveRepoPath } from "../lib/paths.js";
import { GitPushSchema, defineHandler, type GitPushInput } from "./types.js";

const NON_FAST_FORWARD_RE = /non-fast-forward|fetch first|\[rejected\]|failed to push some refs/i;

export function parseLsRemoteSha(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sha = trimmed.split(/\s+/)[0];
    if (sha && sha !== "refs/heads") return sha;
  }
  return null;
}

async function currentBranch(repoDir: string): Promise<string> {
  const res = await runGit(repoDir, ["symbolic-ref", "--short", "HEAD"], { allowNonZero: true });
  const name = res.exitCode === 0 ? res.stdout.trim() : "";
  if (!name) {
    throw new GitMcpError("INVALID_ARGUMENT", "HEAD is detached: pass an explicit branch name.");
  }
  return assertValidBranch(name);
}

async function gitPush(input: GitPushInput): Promise<object> {
  const mode = resolveOperationMode(input.mode);
  assertForceAllowed(input.force);

  if (mode === "broker") {
    const branch = input.branch ? assertValidBranch(input.branch) : undefined;
    const remote = assertValidRemote(input.remote);
    const project = resolveBrokerProject(input.project, input.repo);
    const resp = await callBroker("/v1/git/push", {
      project,
      branch,
      remote,
      force: input.force,
      expected_sha: undefined,
    });
    return {
      ...resp,
      ok: typeof resp.ok === "boolean" ? resp.ok : true,
      mode: "broker",
      branch: resp.branch ?? branch ?? null,
      sha: resp.sha ?? null,
      remote_url_host: resp.remote_url_host ?? null,
      pushed_refs: Array.isArray(resp.pushed_refs)
        ? resp.pushed_refs
        : branch ? [`refs/heads/${branch}`] : [],
      message: typeof resp.message === "string" ? resp.message : "Push completed via broker",
    };
  }

  const repoDir = resolveRepoPath(input.repo);
  const token = readForgejoToken();
  const remote = assertValidRemote(input.remote);
  const rawRemoteUrl = (await runGit(repoDir, ["remote", "get-url", remote])).stdout;
  const pushUrl = normalizeRemoteUrl(rawRemoteUrl);
  const branch = input.branch ? assertValidBranch(input.branch) : await currentBranch(repoDir);
  const localSha = (await runGit(repoDir, ["rev-parse", `refs/heads/${branch}`])).stdout.trim();

  const dirty = parsePorcelain((await runGit(repoDir, ["status", "--porcelain"])).stdout);
  if (dirty.length > 0 && !input.allow_dirty) {
    throw new GitMcpError(
      "DIRTY_WORKTREE",
      `Working tree has ${dirty.length} uncommitted change(s); commit/stash them or set allow_dirty: true.`,
      { dirty_count: dirty.length, dirty_files: dirty.slice(0, 100).map((d) => d.path) },
    );
  }

  const remoteUrlHost = new URL(pushUrl).host;
  const askpass = createAskpass(token);
  try {
    const env = { ...process.env, ...askpass.env };
    const pushArgs = [
      "push",
      ...(input.force ? ["--force-with-lease"] : []),
      pushUrl,
      `refs/heads/${branch}:refs/heads/${branch}`,
    ];
    const pushRes = await runGit(repoDir, pushArgs, {
      env,
      secrets: [token],
      allowNonZero: true,
    });
    if (pushRes.exitCode !== 0) {
      const combined = `${pushRes.stdout}\n${pushRes.stderr}`;
      if (NON_FAST_FORWARD_RE.test(combined)) {
        throw new GitMcpError(
          "NOT_FAST_FORWARD",
          "Push rejected: non-fast-forward update. Fetch and integrate the remote changes first.",
          {
            exitCode: pushRes.exitCode,
            stderr: pushRes.stderr.slice(-2000),
            stdout: pushRes.stdout.slice(-1000),
          },
        );
      }
      throw new GitMcpError("GIT_FAILED", `git push failed with exit code ${pushRes.exitCode}.`, {
        exitCode: pushRes.exitCode,
        command: pushRes.command,
        stderr: pushRes.stderr.slice(-2000),
        stdout: pushRes.stdout.slice(-1000),
      });
    }

    const lsRes = await runGit(repoDir, ["ls-remote", pushUrl, `refs/heads/${branch}`], {
      env,
      secrets: [token],
    });
    const remoteSha = parseLsRemoteSha(lsRes.stdout);
    if (!remoteSha || remoteSha.toLowerCase() !== localSha.toLowerCase()) {
      throw new GitMcpError(
        "PUSH_VERIFY_MISMATCH",
        "Remote SHA after push does not match the pushed local commit; remote-tracking ref left unchanged.",
        { branch, expected_sha: localSha, remote_sha: remoteSha },
      );
    }

    await runGit(repoDir, ["update-ref", `refs/remotes/${remote}/${branch}`, remoteSha], {
      secrets: [token],
    });

    return {
      ok: true,
      mode: "local",
      branch,
      sha: localSha,
      remote_url_host: remoteUrlHost,
      pushed_refs: [`refs/heads/${branch}`],
      message: `Pushed ${branch} (${localSha.slice(0, 12)}) to ${remoteUrlHost}`,
      ...(dirty.length > 0
        ? {
            warning: `Working tree has ${dirty.length} uncommitted change(s); only committed objects were pushed.`,
            dirty_files: dirty.slice(0, 100).map((d) => d.path),
            dirty_count: dirty.length,
          }
        : {}),
    };
  } finally {
    askpass.cleanup();
  }
}

export const handleGitPush = defineHandler(GitPushSchema, gitPush);
