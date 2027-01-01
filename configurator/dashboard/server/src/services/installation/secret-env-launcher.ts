// SPDX-License-Identifier: MIT
/**
 * Install the secret-env launcher into a project's MCP bundle directory.
 *
 * The launcher (`templates/mcp-secret-env/launch.mjs`) is what lets a generated
 * MCP config name a secret without containing it: the config starts
 * `node .mcp-servers/secret-env-launch.mjs <storeId> <NAMES> <server entry>`,
 * and the launcher decrypts the project's values from the secret store at
 * start-up. See targets/writers/mcp-config.writer.ts for the config side and
 * installation/secret-store.ts for the store.
 *
 * It is a single file directly under `.mcp-servers/` rather than a directory:
 * every directory there is read as an installed server (management.service,
 * reinstall's orphan detection), and the launcher is not one.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { MCP_SERVERS_DIR } from '../targets/target-layout.js';
import type { McpServerEntry } from '../targets/target-adapter.js';

/** File name inside `.mcp-servers/`. */
export const SECRET_LAUNCHER_FILE = 'secret-env-launch.mjs';

/** Project-relative POSIX path of the installed launcher. */
export const SECRET_LAUNCHER_REL_PATH = `${MCP_SERVERS_DIR}/${SECRET_LAUNCHER_FILE}`;

/** Where the launcher source lives in a dev-suite catalog. */
export function secretLauncherTemplate(devSuiteDir: string): string {
  return path.join(devSuiteDir, 'templates', 'mcp-secret-env', 'launch.mjs');
}

/** Absolute path of the launcher inside `projectPath` (whether or not it exists). */
export function secretLauncherPath(projectPath: string): string {
  return path.join(projectPath, MCP_SERVERS_DIR, SECRET_LAUNCHER_FILE);
}

/**
 * Copy the launcher into the project. Returns its absolute path, or `null` when
 * the catalog has no launcher (an older dev-suite) — callers then fall back to
 * the reference rendering, which is the previous behaviour.
 */
export function installSecretLauncher(projectPath: string, devSuiteDir: string | undefined): string | null {
  if (!devSuiteDir) return null;
  const source = secretLauncherTemplate(devSuiteDir);
  if (!fs.existsSync(source)) return null;

  const dest = secretLauncherPath(projectPath);
  const content = fs.readFileSync(source);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (!fs.existsSync(dest) || !fs.readFileSync(dest).equals(content)) {
    fs.writeFileSync(dest, content);
  }
  return dest;
}

/**
 * Point every entry that has secrets at the launcher.
 *
 * @param launcherAbs absolute path of the installed launcher
 * @param projectRoot when the launcher is inside this root, its path is also
 *   recorded project-relative, so writers can render it portably
 */
export function attachSecretLauncher(
  entries: Record<string, McpServerEntry>,
  launcherAbs: string,
  storeId: string,
  projectRoot: string
): void {
  const root = path.resolve(projectRoot);
  const inside = path.resolve(launcherAbs).startsWith(root + path.sep);
  const relPath = inside ? path.relative(root, launcherAbs).split(path.sep).join('/') : undefined;
  for (const entry of Object.values(entries)) {
    if ((entry.secretEnvNames?.length ?? 0) === 0) continue;
    // A relative launcher next to an absolute server entry would resolve
    // against two different roots; keep both absolute in that case.
    const useRel = relPath !== undefined && entry.entryRelPath !== undefined;
    entry.secretLauncher = {
      storeId,
      ...(useRel ? { relPath } : {}),
      absPath: launcherAbs,
    };
  }
}
