// SPDX-License-Identifier: MIT

import { runGit } from "../lib/exec.js";
import { parsePorcelain } from "../lib/forgejo.js";
import { resolveRepoPath } from "../lib/paths.js";
import { GitStatusSchema, defineHandler, type GitStatusInput } from "./types.js";

async function gitStatus(input: GitStatusInput): Promise<object> {
  const repoDir = resolveRepoPath(input.repo);
  const branchRes = await runGit(repoDir, ["symbolic-ref", "--short", "HEAD"], { allowNonZero: true });
  const branch = branchRes.exitCode === 0 && branchRes.stdout.trim() ? branchRes.stdout.trim() : null;

  const sha = (await runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
  const subjRes = await runGit(repoDir, ["log", "-1", "--format=%s"], { allowNonZero: true });
  const subject = subjRes.exitCode === 0 ? subjRes.stdout.trim() : "";

  const trackingRef = branch ? `refs/remotes/${input.remote}/${branch}` : null;
  let upstreamSha: string | null = null;
  let ahead: number | null = null;
  let behind: number | null = null;

  if (trackingRef) {
    const upRes = await runGit(repoDir, ["rev-parse", trackingRef], { allowNonZero: true });
    if (upRes.exitCode === 0) {
      const candidate = upRes.stdout.trim().split(/\s+/)[0];
      if (candidate) upstreamSha = candidate;
    }
    if (upstreamSha !== null) {
      const countRes = await runGit(
        repoDir,
        ["rev-list", "--left-right", "--count", `HEAD...${trackingRef}`],
        { allowNonZero: true },
      );
      if (countRes.exitCode === 0) {
        const m = /(\d+)\s+(\d+)/.exec(countRes.stdout.trim());
        if (m) {
          ahead = Number(m[1]);
          behind = Number(m[2]);
        }
      }
    }
  }

  const entries = parsePorcelain((await runGit(repoDir, ["status", "--porcelain"])).stdout);
  return {
    ok: true,
    repo: repoDir,
    branch,
    sha,
    subject,
    clean: entries.length === 0,
    dirty_files: entries.slice(0, 100).map((e) => ({ code: e.code, path: e.path })),
    tracking_ref: trackingRef,
    ahead,
    behind,
    upstream_sha: upstreamSha,
  };
}

export const handleGitStatus = defineHandler(GitStatusSchema, gitStatus);
