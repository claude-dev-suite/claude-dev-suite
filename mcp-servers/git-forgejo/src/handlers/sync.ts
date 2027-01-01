// SPDX-License-Identifier: MIT

import { createAskpass } from "../lib/askpass.js";
import { callBroker, resolveBrokerProject } from "../lib/broker.js";
import { GitMcpError } from "../lib/errors.js";
import { runGit } from "../lib/exec.js";
import {
  assertValidBranch,
  assertValidRemote,
  normalizeRemoteUrl,
  readForgejoToken,
  resolveOperationMode,
} from "../lib/forgejo.js";
import { resolveRepoPath } from "../lib/paths.js";
import {
  GitFetchSchema,
  GitSyncRefsSchema,
  defineHandler,
  type GitFetchInput,
  type GitSyncRefsInput,
} from "./types.js";

async function resolveBranch(repoDir: string, inputBranch?: string): Promise<string> {
  if (inputBranch) return assertValidBranch(inputBranch);
  const res = await runGit(repoDir, ["symbolic-ref", "--short", "HEAD"], { allowNonZero: true });
  const name = res.exitCode === 0 ? res.stdout.trim() : "";
  if (!name) throw new GitMcpError("INVALID_ARGUMENT", "HEAD is detached: pass an explicit branch name.");
  return assertValidBranch(name);
}

async function gitFetch(input: GitFetchInput): Promise<object> {
  const mode = resolveOperationMode(input.mode);
  const branch = input.branch ? assertValidBranch(input.branch) : undefined;
  const remote = assertValidRemote(input.remote);

  if (mode === "broker") {
    const project = resolveBrokerProject(input.project, input.repo);
    const resp = await callBroker("/v1/git/fetch", { project, branch, remote });
    return {
      ...resp,
      ok: typeof resp.ok === "boolean" ? resp.ok : true,
      mode: "broker",
      remote: resp.remote ?? remote,
      remote_sha: resp.remote_sha ?? resp.sha,
    };
  }

  const repoDir = resolveRepoPath(input.repo);
  const token = readForgejoToken();
  const rawRemoteUrl = (await runGit(repoDir, ["remote", "get-url", remote])).stdout;
  const pushUrl = normalizeRemoteUrl(rawRemoteUrl);
  const refspec = branch
    ? `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`
    : `+refs/heads/*:refs/remotes/${remote}/*`;

  const askpass = createAskpass(token);
  try {
    const env = { ...process.env, ...askpass.env };
    await runGit(repoDir, ["fetch", "--prune", "--no-tags", pushUrl, refspec], {
      env,
      secrets: [token],
    });

    let remoteSha: string | undefined;
    const targetBranch = branch ?? (await runGit(repoDir, ["symbolic-ref", "--short", "HEAD"], { allowNonZero: true })).stdout.trim();
    if (targetBranch) {
      const shaRes = await runGit(repoDir, ["rev-parse", `refs/remotes/${remote}/${targetBranch}`], {
        allowNonZero: true,
      });
      if (shaRes.exitCode === 0 && shaRes.stdout.trim()) remoteSha = shaRes.stdout.trim();
    }
    return { ok: true, mode: "local", remote, remote_sha: remoteSha };
  } finally {
    askpass.cleanup();
  }
}

async function gitSyncRefs(input: GitSyncRefsInput): Promise<object> {
  const mode = resolveOperationMode(input.mode);
  const remote = assertValidRemote(input.remote);
  const branch = input.branch ? assertValidBranch(input.branch) : undefined;

  if (mode === "broker") {
    const project = resolveBrokerProject(input.project, input.repo);
    const resp = await callBroker("/v1/git/sync", { project, branch, remote });
    return {
      ...resp,
      ok: typeof resp.ok === "boolean" ? resp.ok : true,
      mode: "broker",
      remote: resp.remote ?? remote,
      message: typeof resp.message === "string" ? resp.message : "Remote-tracking refs synchronized via broker",
    };
  }

  const repoDir = resolveRepoPath(input.repo);
  const token = readForgejoToken();
  const targetBranch = await resolveBranch(repoDir, branch);
  const rawRemoteUrl = (await runGit(repoDir, ["remote", "get-url", remote])).stdout;
  const pushUrl = normalizeRemoteUrl(rawRemoteUrl);
  const refspec = `+refs/heads/${targetBranch}:refs/remotes/${remote}/${targetBranch}`;
  const trackingRef = `refs/remotes/${remote}/${targetBranch}`;

  const askpass = createAskpass(token);
  try {
    const env = { ...process.env, ...askpass.env };
    await runGit(repoDir, ["fetch", "--prune", "--no-tags", pushUrl, refspec], {
      env,
      secrets: [token],
    });
    const shaRes = await runGit(repoDir, ["rev-parse", trackingRef]);
    const remoteSha = shaRes.stdout.trim();
    if (!remoteSha) {
      throw new GitMcpError("GIT_FAILED", `Could not verify remote-tracking ref ${trackingRef} after fetch.`);
    }
    return {
      ok: true,
      mode: "local",
      remote,
      tracking_ref: trackingRef,
      remote_sha: remoteSha,
      message: `Fetched and verified ${trackingRef}; local branches and working tree unchanged.`,
    };
  } finally {
    askpass.cleanup();
  }
}

export const handleGitFetch = defineHandler(GitFetchSchema, gitFetch);
export const handleGitSyncRefs = defineHandler(GitSyncRefsSchema, gitSyncRefs);
