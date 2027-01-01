// SPDX-License-Identifier: MIT

import * as fs from "fs";
import * as path from "path";
import { assertWithinRoot } from "@dev-suite/shared";
import { GitMcpError } from "./errors.js";

function realpathOfExistingPrefix(p: string): string {
  let current = p;
  const rest: string[] = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return p;
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

function realRoot(root: string): string {
  try {
    return fs.realpathSync.native(root);
  } catch {
    return root;
  }
}

export function getAllowedRoots(): string[] {
  const raw = process.env.GIT_MCP_ALLOWED_ROOTS;
  const parts = raw ? raw.split(path.delimiter).map((s) => s.trim()).filter(Boolean) : [];
  const roots = parts.length > 0 ? parts : [process.cwd()];
  return roots.map((r) => path.resolve(r));
}

export function resolveRepoPath(input?: string): string {
  if (input !== undefined && (typeof input !== "string" || input.includes("\0"))) {
    throw new GitMcpError("INVALID_ARGUMENT", "repo must be a valid path without null bytes.");
  }
  const roots = getAllowedRoots();
  const resolved = path.resolve(roots[0], input === undefined || input === "" ? "." : input);
  const real = realpathOfExistingPrefix(resolved);
  for (const root of roots) {
    try {
      assertWithinRoot(resolved, root);
      assertWithinRoot(real, realRoot(root));
      return resolved;
    } catch {
      /* try the next allowed root */
    }
  }
  throw new GitMcpError(
    "PATH_OUTSIDE_ALLOWED_ROOTS",
    `Repository path '${input}' resolves outside GIT_MCP_ALLOWED_ROOTS.`,
    { repo: input ?? ".", allowed_roots: roots },
  );
}
