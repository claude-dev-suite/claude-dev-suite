// SPDX-License-Identifier: MIT
/**
 * Adopt the files of a legacy install that left no manifest.
 *
 * Installs from the 1.1.x era wrote `.dev-suite.json` (`agents.enabled`,
 * `mcpServers.enabled`) but no `.dev-suite-manifest.json`. Every later install
 * then saw `.claude/agents/*.md` and `.claude/commands/*.md` with no record of
 * who wrote them and — correctly, by the managed-file contract — preserved them
 * as hand-written. The project could never be brought up to date.
 *
 * In exactly that situation (record present, manifest absent) a file is treated
 * as dev-suite's when it carries dev-suite's fingerprints:
 *
 *  - an agent: frontmatter `name:` equal to its file name *and* to a catalog
 *    agent id, plus at least one marker no hand-written Claude Code agent has —
 *    the dev-suite-only `allowed-tools:` or `mcp_servers:` keys, or a skills
 *    list naming a `<category>/<name>` catalog skill path;
 *  - a command: a file named after a catalog (or retired) command whose
 *    frontmatter `name:` is that name and which has a `description:`.
 *
 * Anything else is left alone and reported. Adopted files are backed up under
 * `.dev-suite-backup/legacy-adopt/` before the install replaces them.
 */

import * as fs from 'fs';
import * as path from 'path';
import { getLogger } from '../../utils/logger.js';
import { buildCatalogSkillIndex } from './legacy-skills.js';
import { RETIRED_COMMANDS } from './commands.js';

const logger = getLogger('LegacyAdopt');

export const LEGACY_ADOPT_BACKUP_DIR = '.dev-suite-backup/legacy-adopt';

const AGENTS_REL = '.claude/agents';
const COMMANDS_REL = '.claude/commands';

export interface LegacyAdoption {
  /** Project-relative paths judged to be dev-suite's. */
  adopted: string[];
  /** Candidates left in place, with the reason. */
  preserved: Array<{ path: string; reason: string }>;
}

/** A project with a dev-suite record but no manifest: a pre-manifest install. */
export function isLegacyInstall(projectPath: string): boolean {
  return (
    fs.existsSync(path.join(projectPath, '.dev-suite.json')) &&
    !fs.existsSync(path.join(projectPath, '.dev-suite-manifest.json'))
  );
}

/** The selection a legacy `.dev-suite.json` records (unknown shapes yield empty lists). */
export function readLegacySelection(projectPath: string): { agents: string[]; mcpServers: string[] } {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(projectPath, '.dev-suite.json'), 'utf-8')) as {
      agents?: { enabled?: unknown };
      mcpServers?: { enabled?: unknown; pending?: unknown };
    };
    const strings = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    return {
      agents: [...new Set(strings(raw.agents?.enabled))],
      mcpServers: [...new Set([...strings(raw.mcpServers?.enabled), ...strings(raw.mcpServers?.pending)])],
    };
  } catch {
    return { agents: [], mcpServers: [] };
  }
}

function frontmatter(content: string): string | null {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return m ? (m[1] ?? '') : null;
}

function scalar(fm: string, key: string): string | undefined {
  const m = fm.match(new RegExp(`^${key}\\s*:\\s*(.*)$`, 'm'));
  return m?.[1]?.trim().replace(/^["']|["']$/g, '') || undefined;
}

/** Catalog agent ids, from the `agents/<category>/<id>.md` tree. */
function catalogAgentIds(devSuiteDir: string): Set<string> {
  const out = new Set<string>();
  const root = path.join(devSuiteDir, 'agents');
  if (!fs.existsSync(root)) return out;
  for (const cat of fs.readdirSync(root, { withFileTypes: true })) {
    if (!cat.isDirectory()) continue;
    for (const f of fs.readdirSync(path.join(root, cat.name))) {
      if (f.endsWith('.md')) out.add(f.slice(0, -3));
    }
  }
  return out;
}

function catalogCommandNames(devSuiteDir: string): Set<string> {
  const out = new Set<string>(RETIRED_COMMANDS);
  const dir = path.join(devSuiteDir, 'commands');
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.md') && f !== 'README.md') out.add(f.slice(0, -3));
    }
  }
  return out;
}

/**
 * Decide which legacy files are dev-suite's. Read-only; returns empty lists
 * unless {@link isLegacyInstall} holds.
 */
export function findLegacyAdoptions(projectPath: string, devSuiteDir: string): LegacyAdoption {
  const result: LegacyAdoption = { adopted: [], preserved: [] };
  if (!isLegacyInstall(projectPath)) return result;

  const agentIds = catalogAgentIds(devSuiteDir);
  const skillPaths = buildCatalogSkillIndex(devSuiteDir).paths;

  const agentsDir = path.join(projectPath, ...AGENTS_REL.split('/'));
  if (fs.existsSync(agentsDir)) {
    for (const f of fs.readdirSync(agentsDir, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith('.md')) continue;
      const id = f.name.slice(0, -3);
      const rel = `${AGENTS_REL}/${f.name}`;
      if (!agentIds.has(id)) continue; // not a catalog name: plainly the user's
      const fm = frontmatter(fs.readFileSync(path.join(agentsDir, f.name), 'utf-8'));
      if (fm === null || scalar(fm, 'name') !== id) {
        result.preserved.push({ path: rel, reason: 'no frontmatter name matching the catalog agent' });
        continue;
      }
      const listsCatalogSkill = [...fm.matchAll(/^\s+-\s+([A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+)\s*$/gm)]
        .some(m => skillPaths.has(m[1]!));
      const fingerprint =
        /^allowed-tools\s*:/m.test(fm) || /^mcp_servers\s*:/m.test(fm) || listsCatalogSkill;
      if (fingerprint) result.adopted.push(rel);
      else result.preserved.push({ path: rel, reason: 'catalog name but no dev-suite fingerprint' });
    }
  }

  const commandNames = catalogCommandNames(devSuiteDir);
  const commandsDir = path.join(projectPath, ...COMMANDS_REL.split('/'));
  if (fs.existsSync(commandsDir)) {
    for (const f of fs.readdirSync(commandsDir, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith('.md')) continue;
      const name = f.name.slice(0, -3);
      if (!commandNames.has(name)) continue;
      const rel = `${COMMANDS_REL}/${f.name}`;
      const fm = frontmatter(fs.readFileSync(path.join(commandsDir, f.name), 'utf-8'));
      if (fm !== null && scalar(fm, 'name') === name && scalar(fm, 'description')) {
        result.adopted.push(rel);
      } else {
        result.preserved.push({ path: rel, reason: 'catalog command name but no dev-suite frontmatter' });
      }
    }
  }
  return result;
}

/** Copy each adopted file aside before the install replaces or removes it. */
export function backupLegacyAdoptions(projectPath: string, adopted: readonly string[]): void {
  for (const rel of adopted) {
    const src = path.join(projectPath, ...rel.split('/'));
    const dest = path.join(projectPath, ...LEGACY_ADOPT_BACKUP_DIR.split('/'), ...rel.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
  if (adopted.length > 0) {
    logger.info('Adopting files from a pre-manifest dev-suite install', {
      context: { projectPath, adopted: adopted.length, backup: LEGACY_ADOPT_BACKUP_DIR },
    });
  }
}
