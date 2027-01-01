// SPDX-License-Identifier: MIT
/**
 * Docker Manager handlers registry
 */

export { type Handler, type HandlerResult, jsonResponse, errorResponse } from "./types.js";

import { checkDockerPolicy } from "../lib/policy.js";
import {
  handleDockerPs,
  handleDockerContainer,
  handleDockerRun,
  handleDockerExec,
  handleDockerCp,
  handleDockerStats,
} from "./containers.js";
import { handleDockerCompose } from "./compose.js";
import { handleDockerImages, handleDockerBuild, handleDockerRegistry } from "./images.js";
import { handleDockerNetworks, handleDockerVolumes, handleDockerSystem } from "./resources.js";
import { handleCleanupUnused } from "./cleanup.js";
import { errorResponse, type Handler } from "./types.js";

function withPolicy(tool: string, handler: Handler): Handler {
  return async (args: unknown) => {
    const reason = checkDockerPolicy(tool, args);
    if (reason) {
      return errorResponse(reason, { code: "POLICY_DENIED", tool });
    }
    return handler(args);
  };
}

export const handlers: Record<string, Handler> = {
  docker_ps: withPolicy("docker_ps", handleDockerPs),
  docker_container: withPolicy("docker_container", handleDockerContainer),
  docker_run: withPolicy("docker_run", handleDockerRun),
  docker_exec: withPolicy("docker_exec", handleDockerExec),
  docker_cp: withPolicy("docker_cp", handleDockerCp),
  docker_compose: withPolicy("docker_compose", handleDockerCompose),
  docker_images: withPolicy("docker_images", handleDockerImages),
  docker_build: withPolicy("docker_build", handleDockerBuild),
  docker_registry: withPolicy("docker_registry", handleDockerRegistry),
  docker_stats: withPolicy("docker_stats", handleDockerStats),
  docker_networks: withPolicy("docker_networks", handleDockerNetworks),
  docker_volumes: withPolicy("docker_volumes", handleDockerVolumes),
  docker_system: withPolicy("docker_system", handleDockerSystem),
  cleanup_unused: withPolicy("cleanup_unused", handleCleanupUnused),
};
