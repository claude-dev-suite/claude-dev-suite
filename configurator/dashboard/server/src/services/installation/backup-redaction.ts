// SPDX-License-Identifier: MIT
/**
 * Scrub secret literals out of dev-suite's own backups.
 *
 * A reinstall or migration backs up the MCP configs before rewriting them, and
 * for a project installed before the secret-env launcher those configs hold
 * the credential in plaintext. Once the run has *succeeded* the value lives in
 * the encrypted store and the live config no longer carries it, so the only
 * plaintext copy left on disk would be the backup. The backup is still needed
 * during the run (rollback restores it verbatim), which is why this runs only
 * afterwards.
 *
 * Only directories dev-suite creates are touched (`.dev-suite-backup-*` and
 * `.dev-suite-backup/`), bundle and dependency trees inside them are skipped,
 * and a file is rewritten only when it actually contains a value. Values
 * shorter than {@link MIN_SECRET_LENGTH} are ignored: replacing a two-letter
 * string everywhere would corrupt the backup for nothing.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { getLogger } from '../../utils/logger.js';

const logger = getLogger('BackupRedaction');

export const REDACTED_PLACEHOLDER = '<redacted: stored in ~/.dev-suite/env>';
const MIN_SECRET_LENGTH = 6;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SKIP_DIRS = new Set(['.mcp-servers', 'node_modules', '.git', 'skills']);

/** The spellings a value can take inside a config file (raw, JSON, TOML basic string). */
function spellings(value: string): string[] {
  const json = JSON.stringify(value).slice(1, -1);
  return [...new Set([value, json])].filter(s => s.length >= MIN_SECRET_LENGTH);
}

function* walk(dir: string): Generator<string> {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(abs);
    } else if (entry.isFile()) {
      yield abs;
    }
  }
}

/**
 * Replace every occurrence of `secretValues` in dev-suite backups under
 * `projectPath`. Returns project-relative paths of the files rewritten.
 */
export function redactSecretsInBackups(projectPath: string, secretValues: readonly string[]): string[] {
  const needles = [...new Set(secretValues.flatMap(spellings))].sort((a, b) => b.length - a.length);
  if (needles.length === 0) return [];

  const redacted: string[] = [];
  let roots: string[];
  try {
    roots = fs
      .readdirSync(projectPath, { withFileTypes: true })
      .filter(e => e.isDirectory() && (e.name.startsWith('.dev-suite-backup-') || e.name === '.dev-suite-backup'))
      .map(e => path.join(projectPath, e.name));
  } catch {
    return redacted;
  }

  for (const root of roots) {
    for (const file of walk(root)) {
      try {
        if (fs.statSync(file).size > MAX_FILE_BYTES) continue;
        const original = fs.readFileSync(file, 'utf-8');
        let next = original;
        for (const needle of needles) {
          if (next.includes(needle)) next = next.split(needle).join(REDACTED_PLACEHOLDER);
        }
        if (next !== original) {
          fs.writeFileSync(file, next, 'utf-8');
          redacted.push(path.relative(projectPath, file).split(path.sep).join('/'));
        }
      } catch {
        /* unreadable or binary — leave it */
      }
    }
  }

  if (redacted.length > 0) {
    // Paths only; the point of this module is that values never leave it.
    logger.info('Redacted secret literals from dev-suite backups', { context: { files: redacted } });
  }
  return redacted;
}
