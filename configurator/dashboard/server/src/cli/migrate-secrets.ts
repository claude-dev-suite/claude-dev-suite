// SPDX-License-Identifier: MIT
/**
 * `dev-suite migrate-secrets <projectPath>` — take every MCP secret out of a
 * project's configs and into the encrypted per-project store.
 *
 * For each assistant the project was installed for, it:
 *  1. backs up the existing MCP config files (`.dev-suite-backup-<ts>/`);
 *  2. imports any secret still written as a literal into
 *     `~/.dev-suite/env/<id>.json` (DPAPI-encrypted on Windows) and re-writes a
 *     legacy plaintext store encrypted;
 *  3. installs `.mcp-servers/secret-env-launch.mjs` and rewrites the configs so
 *     a server with secrets is started through it — no literal, no `${VAR}`;
 *  4. redacts the values from dev-suite's backups, now that they are stored;
 *  5. verifies that no stored value is left in any MCP config.
 *
 * Works from `.dev-suite.json` alone (no manifest needed) and touches nothing
 * but the MCP configs, the launcher and `.gitignore`. A full re-sync of agents
 * and skills is `reinstall` (`node dist/cli/reinstall.js --project <path>`).
 *
 * Usage: dev-suite migrate-secrets <projectPath> [--json]
 * Exit codes: 0 migrated (or nothing to do), 1 failed / a literal remains,
 * 3 usage error.
 *
 * SECURITY: prints variable names and file paths, never values.
 */

import * as fs from 'fs';
import * as path from 'path';

interface ParsedArgs {
  project?: string;
  json: boolean;
  help: boolean;
  error?: string;
}

export function parseMigrateArgs(argv: string[]): ParsedArgs {
  const args: ParsedArgs = { json: false, help: false };
  for (const a of argv) {
    if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a.startsWith('-')) args.error = `Unknown flag: ${a}`;
    else if (!args.project) args.project = a;
    else args.error = `Unexpected argument: ${a}`;
  }
  return args;
}

const USAGE = 'Usage: dev-suite migrate-secrets <projectPath> [--json]\n';

function readTargets(projectPath: string): string[] {
  const targets = new Set<string>();
  for (const file of ['.dev-suite.json', '.dev-suite-manifest.json']) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(projectPath, file), 'utf-8')) as { targets?: unknown };
      if (Array.isArray(parsed.targets)) {
        for (const t of parsed.targets) if (typeof t === 'string') targets.add(t);
      }
    } catch {
      /* absent — materialize reports the missing record */
    }
  }
  return targets.size > 0 ? [...targets] : ['claude-code'];
}

export interface MigrateSecretsOptions {
  /** Tests only: a store under a temp home instead of the real one. */
  store?: import('../services/installation/secret-store.js').SecretEnvStore;
  /** Tests only: the catalog to take the launcher and metadata from. */
  devSuiteDir?: string;
}

export async function runMigrateSecrets(argv: string[], options: MigrateSecretsOptions = {}): Promise<number> {
  const args = parseMigrateArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (args.error || !args.project) {
    process.stderr.write(`${args.error ?? 'Error: <projectPath> is required'}\n\n${USAGE}`);
    return 3;
  }

  const projectPath = path.resolve(args.project);
  if (!fs.existsSync(projectPath) || !fs.statSync(projectPath).isDirectory()) {
    process.stderr.write(`Not a directory: ${projectPath}\n`);
    return 3;
  }

  const { materializeLocal } = await import('../services/installation/materialize-local.js');
  const secretEnvStore =
    options.store ?? (await import('../services/installation/secret-store.js')).secretEnvStore;
  const { redactSecretsInBackups } = await import('../services/installation/backup-redaction.js');
  const { mcpConfigFilesFor } = await import('../services/targets/target-layout.js');
  type TargetId = import('../services/targets/target-layout.js').TargetId;

  // ---- 1. Backup -------------------------------------------------------
  const configFiles = new Set<string>();
  for (const target of readTargets(projectPath)) {
    try {
      for (const rel of mcpConfigFilesFor(target as TargetId)) configFiles.add(rel);
    } catch {
      /* unknown target — materialize reports it */
    }
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(projectPath, `.dev-suite-backup-${timestamp}`);
  const backedUp: string[] = [];
  for (const rel of configFiles) {
    const src = path.join(projectPath, ...rel.split('/'));
    if (!fs.existsSync(src)) continue;
    const dest = path.join(backupDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    backedUp.push(rel);
  }

  // ---- 2 + 3. Import, launcher, rewrite --------------------------------
  const result = await materializeLocal(projectPath, {
    store: secretEnvStore,
    ...(options.devSuiteDir ? { devSuiteDir: options.devSuiteDir } : {}),
  });

  // ---- 4. Redact backups -----------------------------------------------
  const stored = secretEnvStore.read(projectPath);
  const values = Object.values(stored);
  const redacted = redactSecretsInBackups(projectPath, values);

  // ---- 5. Verify -------------------------------------------------------
  const leaks: string[] = [];
  for (const rel of configFiles) {
    const abs = path.join(projectPath, ...rel.split('/'));
    if (!fs.existsSync(abs)) continue;
    const content = fs.readFileSync(abs, 'utf-8');
    for (const [name, value] of Object.entries(stored)) {
      if (value.length > 0 && content.includes(value)) leaks.push(`${rel}: ${name}`);
    }
  }

  const status = secretEnvStore.getStatus(projectPath);
  const report = {
    projectPath,
    backupDir: backedUp.length > 0 ? backupDir : null,
    backedUp,
    written: result.written,
    servers: result.servers,
    secretsApplied: result.secretsApplied,
    store: { path: status.storePath, names: status.names, encryption: status.encryption ?? null },
    redactedBackupFiles: redacted,
    skipped: result.skipped,
    literalSecretsRemaining: leaks,
  };

  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const lines = [
      `Secrets migrated for ${projectPath}`,
      `  backup:          ${report.backupDir ?? '(no MCP config to back up)'}`,
      `  rewritten:       ${result.written.join(', ') || '(none)'}`,
      `  store:           ${status.storePath} [${status.encryption ?? 'absent'}]`,
      `  secrets (names): ${status.names.join(', ') || '(none)'}`,
      `  launcher for:    ${result.secretsApplied.join(', ') || '(no server with a stored secret)'}`,
      ...(redacted.length > 0 ? [`  redacted:        ${redacted.length} backup file(s)`] : []),
      // `mcp-env` notes list every optional variable left unset, which is noise
      // here; they stay in --json. A missing *secret* fails the launcher loudly.
      ...result.skipped.filter(s => s.capability !== 'mcp-env').map(s => `  note: ${s.reason}`),
      leaks.length > 0
        ? `  ERROR: secret literal still present in ${leaks.join('; ')}`
        : '  verified:        no stored secret appears in any MCP config',
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  }

  return leaks.length > 0 ? 1 : 0;
}
