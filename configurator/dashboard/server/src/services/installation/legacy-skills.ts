// SPDX-License-Identifier: MIT
/**
 * Recognise skill directories dev-suite wrote before it tracked them.
 *
 * Installs that predate both the ownership sentinel and per-directory manifest
 * tracking left skill folders that nothing marks as ours. They were also copied
 * byte-for-byte, so `.claude/skills/mobile-react-native/SKILL.md` still says
 * `name: react-native`. Because such a folder was neither owned nor tracked,
 * every later install skipped it, still pointed the agent's `skills:` preload at
 * it, and never cleaned it up — orphans accumulated and each one kept costing
 * always-on description context.
 *
 * A folder is treated as a dev-suite copy only when its frontmatter `name:` is a
 * catalog skill's name (or that skill's flattened directory name) AND its
 * `description:` is byte-identical (whitespace-normalised) to that catalog
 * skill's. A hand-written skill fails the second test, so it is never touched.
 * Callers back the folder up before removing it.
 */

import * as fs from 'fs';
import * as path from 'path';
import { getLogger } from '../../utils/logger.js';
import { flattenSkillName } from './file-operations.js';

const logger = getLogger('LegacySkills');

/** Where a removed legacy skill folder is copied before deletion. */
export const LEGACY_SKILL_BACKUP_DIR = '.dev-suite-backup/legacy-skills';

export interface SkillFrontmatter {
  name?: string;
  description?: string;
}

/** Minimal frontmatter reader for `name:` and `description:` (scalar or block). */
export function readSkillFrontmatter(skillMdPath: string): SkillFrontmatter | null {
  let content: string;
  try {
    content = fs.readFileSync(skillMdPath, 'utf-8');
  } catch {
    return null;
  }
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const lines = (match[1] ?? '').split(/\r?\n/);
  const out: SkillFrontmatter = {};
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(/^(name|description)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1] as 'name' | 'description';
    let value = m[2] ?? '';
    // Block scalar (`|`, `>`, `|-` …) or a value continued on indented lines.
    const parts: string[] = /^[|>][+-]?\s*$/.test(value) ? [] : [value];
    while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) {
      parts.push(lines[++i]!.trim());
    }
    value = parts.join(' ');
    out[key] = normalise(value.replace(/^["']|["']$/g, ''));
  }
  return out;
}

function normalise(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** What a legacy folder is compared against. */
export interface CatalogSkillIndex {
  /** name (frontmatter or flattened dir) → descriptions of catalog skills with it. */
  byName: Map<string, Set<string>>;
  /** Every catalog skill path, `<category>/<name>` as under `skills/`. */
  paths: Set<string>;
  /** Every catalog skill's flattened directory name. */
  flatNames: Set<string>;
}

/** Index every catalog `skills/**\/SKILL.md` by frontmatter name and flat name. */
export function buildCatalogSkillIndex(devSuiteDir: string): CatalogSkillIndex {
  const index: CatalogSkillIndex = { byName: new Map(), paths: new Set(), flatNames: new Set() };
  const root = path.join(devSuiteDir, 'skills');
  const add = (key: string | undefined, description: string) => {
    if (!key) return;
    const set = index.byName.get(key) ?? new Set<string>();
    set.add(description);
    index.byName.set(key, set);
  };
  const walk = (dir: string, depth: number) => {
    if (depth > 6) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sub = path.join(dir, entry.name);
      const skillMd = path.join(sub, 'SKILL.md');
      if (fs.existsSync(skillMd)) {
        const rel = path.relative(root, sub).split(path.sep).join('/');
        index.paths.add(rel);
        index.flatNames.add(flattenSkillName(rel));
        const fm = readSkillFrontmatter(skillMd);
        if (fm?.description) {
          add(fm.name, fm.description);
          add(flattenSkillName(rel), fm.description);
        }
      }
      walk(sub, depth + 1);
    }
  };
  walk(root, 0);
  return index;
}

/** True when the SKILL.md exists and opens with no YAML frontmatter at all. */
function lacksFrontmatter(skillMd: string): boolean {
  try {
    return !fs.readFileSync(skillMd, 'utf-8').startsWith('---');
  } catch {
    return false;
  }
}

export interface LegacySkillContext {
  /**
   * The folder's path below the skills root (`animation/gsap`) when it sits in
   * the nested layout; omitted for a top-level folder.
   */
  nestedPath?: string;
  /**
   * The project carries `.dev-suite.json` or `.dev-suite-manifest.json` — a
   * dev-suite install has happened here, so a catalog-shaped path is evidence.
   */
  projectIsDevSuite?: boolean;
}

/**
 * True when `skillDir` holds a copy of a catalog skill an older install wrote.
 *
 * Two signals:
 *  1. Content — frontmatter `name:` and `description:` both match a catalog
 *     skill (see the module comment).
 *  2. Path, only in a project dev-suite has already been installed into, and
 *     only for a SKILL.md with **no frontmatter** (the oldest catalog skills
 *     had none, so signal 1 cannot see them): a nested folder whose
 *     `<category>/<name>` is exactly a catalog skill path, or a top-level
 *     folder named exactly like a catalog skill's flattened directory.
 *
 * A folder that matches neither is the user's — including a hand-written one
 * whose frontmatter differs from the catalog's at the same path.
 */
export function isLegacyDevSuiteSkill(
  skillDir: string,
  index: CatalogSkillIndex,
  context: LegacySkillContext = {}
): boolean {
  const skillMd = path.join(skillDir, 'SKILL.md');
  const fm = readSkillFrontmatter(skillMd);
  if (fm?.description) {
    for (const key of [fm.name, path.basename(skillDir)]) {
      if (key && index.byName.get(key)?.has(fm.description)) return true;
    }
  }
  if (!context.projectIsDevSuite || !lacksFrontmatter(skillMd)) return false;
  if (context.nestedPath !== undefined) return index.paths.has(context.nestedPath);
  return index.flatNames.has(path.basename(skillDir));
}

/** True when a dev-suite install has left its record in the project. */
export function isDevSuiteProject(projectPath: string): boolean {
  return ['.dev-suite.json', '.dev-suite-manifest.json'].some(f =>
    fs.existsSync(path.join(projectPath, f))
  );
}

/** Copy a skill folder under `.dev-suite-backup/legacy-skills/` before removal. */
export function backupLegacySkillDir(
  projectPath: string,
  relPath: string,
  absDir: string
): boolean {
  try {
    const dest = path.join(projectPath, ...LEGACY_SKILL_BACKUP_DIR.split('/'), ...relPath.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(absDir, dest, { recursive: true, force: true });
    return true;
  } catch (error: unknown) {
    logger.error('Could not back up a legacy skill folder — left in place', {
      error,
      context: { path: relPath },
    });
    return false;
  }
}
