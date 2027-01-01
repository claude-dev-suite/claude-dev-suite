// SPDX-License-Identifier: MIT

import { handleGitStatus } from "./status.js";
import { handleGitPush } from "./push.js";
import { handleGitFetch, handleGitSyncRefs } from "./sync.js";
import type { Handler } from "./types.js";

export const handlers: Record<string, Handler> = {
  git_status: handleGitStatus,
  git_push: handleGitPush,
  git_fetch: handleGitFetch,
  git_sync_refs: handleGitSyncRefs,
};

export { handleGitStatus, handleGitPush, handleGitFetch, handleGitSyncRefs };
export { errorResponse, jsonResponse, type Handler, type HandlerResult } from "./types.js";
