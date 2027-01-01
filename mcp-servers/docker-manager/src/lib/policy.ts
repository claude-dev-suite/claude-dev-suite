// SPDX-License-Identifier: MIT
/**
 * Optional, opt-in action guardrails for restricted Docker proxy environments.
 *
 * Everything here is OFF by default: with `DOCKER_MCP_ALLOWED_ACTIONS` unset
 * and `DOCKER_MCP_SAFE_MODE` unset, behaviour is byte-for-byte identical to the
 * local desktop workflow.
 */

export function parseAllowedActions(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function truthyFlag(raw: string | undefined): boolean {
  return raw !== undefined && /^(1|true)$/i.test(raw.trim());
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Returns a human-readable denial reason, or null when the call is permitted.
 * `rules` entries are either `tool` (all actions of the tool) or
 * `tool.action` / `tool.*`. Tools without an `action` field match by tool name.
 */
export function checkDockerPolicy(
  tool: string,
  args: unknown,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const record = isRecord(args) ? args : {};
  const action = typeof record.action === "string" ? record.action : undefined;

  const rules = parseAllowedActions(env.DOCKER_MCP_ALLOWED_ACTIONS);
  if (rules.length > 0) {
    const allowed = rules.some((rule) => {
      const dot = rule.indexOf(".");
      if (dot === -1) return rule === tool;
      const ruleTool = rule.slice(0, dot);
      const ruleAction = rule.slice(dot + 1);
      return ruleTool === tool && (ruleAction === "*" || ruleAction === action);
    });
    if (!allowed) {
      return `Action '${action ? `${tool}.${action}` : tool}' is denied by DOCKER_MCP_ALLOWED_ACTIONS ` +
        `(allowed: ${rules.join(", ")}). Unset DOCKER_MCP_ALLOWED_ACTIONS to remove this allowlist.`;
    }
  }

  if (truthyFlag(env.DOCKER_MCP_SAFE_MODE)) {
    const target = action ? `${tool}.${action}` : tool;
    let denied: string | null = null;
    if (tool === "docker_run") {
      denied = "docker_run is disabled (arbitrary containers can bind-mount the Docker socket or host paths)";
    } else if (tool === "cleanup_unused" && record.dryRun === false) {
      denied = "non-dry-run cleanup_unused is disabled (prune can delete shared images/volumes)";
    } else if (tool === "docker_compose" && action === "down" && record.volumes === true) {
      denied = "docker_compose.down with volumes=true is disabled (data loss on named volumes)";
    } else if (tool === "docker_container" && action === "remove" && record.removeVolumes === true) {
      denied = "docker_container.remove with removeVolumes=true is disabled";
    }
    if (denied) {
      return `${target} blocked by DOCKER_MCP_SAFE_MODE: ${denied}. ` +
        "DOCKER_MCP_SAFE_MODE is intended for restricted Docker proxy (e.g. dockgate) profiles; " +
        "unset it or narrow DOCKER_MCP_ALLOWED_ACTIONS to permit specific operations.";
    }
  }

  return null;
}
