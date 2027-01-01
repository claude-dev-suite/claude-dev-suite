// SPDX-License-Identifier: MIT
/**
 * Slash command installer — written as Claude Code skills.
 *
 * `commands/*.md` in the dev-suite source are the project-facing slash
 * commands. Claude Code has merged custom commands into skills: a skill at
 * `.claude/skills/<name>/SKILL.md` is invoked as `/<name>` exactly like a
 * command, and skills are the documented form for new work. `name:` is also a
 * skill field, not a command one — the copies in `.claude/commands` carried a
 * key their format does not define. So each command is installed as a skill
 * directory, and the side-effect ones carry `disable-model-invocation: true` in
 * their source frontmatter so only the user can start them.
 *
 * Written only when Claude Code is a selected target, and after the shared
 * substrate (so they are not mirrored into `.agents/skills` for assistants that
 * cannot run them). Each directory gets the skill ownership sentinel and is
 * tracked as a skill, so a re-install replaces it and an uninstall removes it,
 * never a user skill of the same name.
 *
 * Migration: `.claude/commands/*.md` files a previous install wrote (recorded in
 * its manifest) are removed when they are unchanged; an edited one is left in
 * place and reported, since it is now the user's.
 */

import * as fs from 'fs';
import * as path from 'path';
import { getLogger } from '../../utils/logger.js';
import type { InstallManifest } from '../../types.js';
import type { ExtendedManifest } from '../../types/index.js';
import { trackManifestDir } from './manifest-tracking.js';
import { markSkillDirOwned } from './skill-ownership.js';
import { renameSkillFrontmatter } from './skill-frontmatter.js';
import { calculateFileHashFromPath } from './file-operations.js';
import { validatePathWithinBase, validateEntryName } from './security-helpers.js';
import { targetPaths } from '../targets/target-paths.js';
import type { InstallPlan } from '../targets/target-adapter.js';

const logger = getLogger('CommandsInstaller');

/**
 * Commands that operate on the dev-suite repository itself (release and
 * community workflows) rather than on a configured project. Installing them
 * into a user's project would offer actions that cannot work there.
 */
const MAINTAINER_ONLY = new Set([
  'awesome-list-pr.md',
  'community-draft.md',
  'release-promote.md',
  'README.md',
]);

/**
 * Command names earlier releases installed and this one no longer ships —
 * deprecated aliases. Their old `.claude/commands` copies are migrated away
 * like every other tracked command.
 */
export const RETIRED_COMMANDS: readonly string[] = ['sync-dev-suite', 'uninstall'];

/** Command files a target project should receive, sorted for stable output. */
export function projectCommandFiles(devSuiteDir: string): string[] {
  const dir = path.join(devSuiteDir, 'commands');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md') && !MAINTAINER_ONLY.has(f))
    .filter((f) => !RETIRED_COMMANDS.includes(f.slice(0, -3)))
    .sort();
}

/**
 * Remove the `.claude/commands/*.md` files the previous install wrote.
 *
 * Only paths the previous manifest recorded are candidates, so a command the
 * user authored is never touched; of those, only files still byte-identical to
 * what dev-suite wrote are deleted. No baseline hash (an install that predates
 * hashing) counts as unchanged — the file is still ours by the manifest.
 */
export function removeLegacyCommandFiles(plan: InstallPlan): { removed: string[]; preserved: string[] } {
  const removed: string[] = [];
  const preserved: string[] = [];
  const paths = targetPaths(plan.projectPath, 'claude-code');
  const prefix = `${paths.relCommandsDir}/`;
  for (const rel of plan.previouslyManaged) {
    if (!rel.startsWith(prefix) || !rel.endsWith('.md')) continue;
    const file = rel.slice(prefix.length);
    if (file.includes('/') || !validateEntryName(file)) continue;
    let abs: string;
    try {
      abs = validatePathWithinBase(path.join(paths.commandsDir, file), paths.commandsDir, false);
    } catch {
      continue;
    }
    if (!fs.existsSync(abs)) continue;
    const baseline = plan.previousFileHashes?.get(rel);
    if (baseline && calculateFileHashFromPath(abs) !== baseline) {
      preserved.push(rel);
      continue;
    }
    try {
      fs.unlinkSync(abs);
      removed.push(rel);
    } catch (error: unknown) {
      logger.warn('Could not remove a legacy slash command file', { error, context: { rel } });
    }
  }
  // Drop the directory if migration emptied it; leave it if anything else lives there.
  try {
    if (removed.length > 0 && fs.readdirSync(paths.commandsDir).length === 0) {
      fs.rmdirSync(paths.commandsDir);
    }
  } catch {
    // Absent or not empty — both fine.
  }
  if (removed.length > 0 || preserved.length > 0) {
    logger.info('Migrated slash commands from .claude/commands to skills', {
      context: { removed, preservedEdited: preserved },
    });
  }
  return { removed, preserved };
}

/**
 * Install the project-facing slash commands as `.claude/skills/<name>/SKILL.md`.
 *
 * No-op unless Claude Code is one of the selected targets. Returns the relative
 * skill directories written.
 */
export function installCommands(
  plan: InstallPlan,
  manifest: InstallManifest,
  extendedManifest: ExtendedManifest
): string[] {
  if (!plan.targets.includes('claude-code')) return [];

  removeLegacyCommandFiles(plan);

  const { projectPath, devSuiteDir } = plan;
  const files = projectCommandFiles(devSuiteDir);
  if (files.length === 0) {
    logger.warn('No slash commands found in dev-suite source', {
      context: { dir: path.join(devSuiteDir, 'commands') },
    });
    return [];
  }

  const paths = targetPaths(projectPath, 'claude-code');
  fs.mkdirSync(paths.skillsDir, { recursive: true });

  const written: string[] = [];
  for (const file of files) {
    const name = file.slice(0, -3);
    if (!validateEntryName(name) || name === 'custom') continue;
    const source = path.join(devSuiteDir, 'commands', file);
    let destDir: string;
    try {
      destDir = validatePathWithinBase(path.join(paths.skillsDir, name), paths.skillsDir, false);
    } catch {
      continue;
    }
    // The substrate already removed every skill directory dev-suite owns, so
    // anything still here is the user's or another tool's: never overwrite it.
    if (fs.existsSync(destDir)) {
      logger.warn('A skill with this command name already exists — command not installed', {
        context: { name },
      });
      continue;
    }
    try {
      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(source, path.join(destDir, 'SKILL.md'));
      // A skill's `name:` must match its directory; the command's file name is it.
      renameSkillFrontmatter(destDir, name);
      markSkillDirOwned(destDir);
      const rel = paths.relSkillDir(name);
      trackManifestDir(extendedManifest, rel, 'skill', source, 'claude-code');
      manifest.files.push({ path: rel, type: 'skill', source });
      written.push(rel);
    } catch (error: unknown) {
      logger.warn('Failed to install slash command as a skill', { error, context: { file } });
    }
  }

  logger.info('Installed slash commands as skills', { context: { count: written.length } });
  return written;
}
