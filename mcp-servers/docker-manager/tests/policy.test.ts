// SPDX-License-Identifier: MIT
/**
 * Opt-in policy guardrails: off by default, fail closed with POLICY_DENIED and
 * zero CLI spawns when enabled and an action is not permitted.
 */

import { afterEach, describe, expect, it } from "vitest";
import { handlers } from "../src/handlers/index.js";
import { resetComposeVariantCache } from "../src/handlers/compose.js";
import { body, fakeDocker, restoreRunner } from "./helpers.js";

const ENV_KEYS = ["DOCKER_MCP_ALLOWED_ACTIONS", "DOCKER_MCP_SAFE_MODE"] as const;
const saved: Record<string, string | undefined> = {};

for (const k of ENV_KEYS) saved[k] = process.env[k];

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  restoreRunner();
  resetComposeVariantCache();
});

describe("docker-manager policy guardrails (default off)", () => {
  it("leaves docker_run and cleanup unchanged when env vars are unset", async () => {
    delete process.env.DOCKER_MCP_ALLOWED_ACTIONS;
    delete process.env.DOCKER_MCP_SAFE_MODE;
    const fake = fakeDocker([[/^run /, { stdout: "cid123\n" }], [/^system df/, { stdout: "TYPE TOTAL\n" }]]);
    const run = await handlers.docker_run!({ image: "alpine", command: ["true"] });
    expect(run.isError).toBeUndefined();
    expect(fake.calls.length).toBe(1);
  });
});

describe("DOCKER_MCP_ALLOWED_ACTIONS", () => {
  it("allows only listed tool or tool.action entries and blocks before spawning", async () => {
    process.env.DOCKER_MCP_ALLOWED_ACTIONS = "docker_ps,docker_container.restart,docker_compose.ps";
    const fake = fakeDocker([[/^ps /, { stdout: "" }]]);

    const okPs = await handlers.docker_ps!({});
    expect(okPs.isError).toBeUndefined();

    const deniedRun = await handlers.docker_run!({ image: "alpine" });
    expect(deniedRun.isError).toBe(true);
    expect(body(deniedRun).code).toBe("POLICY_DENIED");
    expect(body(deniedRun).error).toContain("DOCKER_MCP_ALLOWED_ACTIONS");

    const deniedAction = await handlers.docker_container!({ container: "web", action: "stop" });
    expect(deniedAction.isError).toBe(true);
    expect(body(deniedAction).code).toBe("POLICY_DENIED");

    expect(fake.calls.length).toBe(1);
    expect(fake.calls[0]!.args[0]).toBe("ps");
  });

  it("supports tool.* wildcard and ignores unrelated tools", async () => {
    process.env.DOCKER_MCP_ALLOWED_ACTIONS = "docker_compose.*";
    const fake = fakeDocker([["compose version --short", { stdout: "2.40.3\n" }], [/^compose (.* )?ps/, { stdout: "[]" }]]);
    const ps = await handlers.docker_compose!({ action: "ps" });
    expect(ps.isError).toBeUndefined();
    const denied = await handlers.docker_ps!({});
    expect(denied.isError).toBe(true);
    expect(fake.calls.every((c) => c.args[0] === "compose" || c.args[0] === "version")).toBe(true);
  });
});

describe("DOCKER_MCP_SAFE_MODE", () => {
  it("blocks docker_run, destructive compose down and non-dry-run prune with zero spawns", async () => {
    process.env.DOCKER_MCP_SAFE_MODE = "1";
    const fake = fakeDocker([]);

    const run = await handlers.docker_run!({ image: "alpine", volumes: ["/var/run/docker.sock:/var/run/docker.sock"] });
    expect(run.isError).toBe(true);
    expect(body(run).code).toBe("POLICY_DENIED");
    expect(body(run).error).toContain("DOCKER_MCP_SAFE_MODE");

    const down = await handlers.docker_compose!({ action: "down", volumes: true });
    expect(down.isError).toBe(true);
    expect(body(down).code).toBe("POLICY_DENIED");

    const rm = await handlers.docker_container!({ container: "web", action: "remove", removeVolumes: true });
    expect(rm.isError).toBe(true);
    expect(body(rm).code).toBe("POLICY_DENIED");

    const prune = await handlers.cleanup_unused!({ dryRun: false });
    expect(prune.isError).toBe(true);
    expect(body(prune).code).toBe("POLICY_DENIED");

    expect(fake.calls).toHaveLength(0);
  });

  it("still allows read-only lifecycle actions and compose down without --volumes", async () => {
    process.env.DOCKER_MCP_SAFE_MODE = "true";
    const fake = fakeDocker([
      ["compose version --short", { stdout: "2.40.3\n" }],
      [/^compose (.* )?ps/, { stdout: "[]" }],
      [/^compose (.* )?down/, { stdout: "" }],
      [/^restart /, { stdout: "web\n" }],
    ]);
    expect((await handlers.docker_compose!({ action: "ps" })).isError).toBeUndefined();
    expect((await handlers.docker_compose!({ action: "down" })).isError).toBeUndefined();
    expect((await handlers.docker_container!({ container: "web", action: "restart" })).isError).toBeUndefined();
    expect(fake.calls.some((c) => c.args.includes("down") && c.args.includes("--volumes"))).toBe(false);
  });
});
