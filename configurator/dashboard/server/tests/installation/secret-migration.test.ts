/**
 * Migrating a project whose MCP configs still carry secret literals.
 *
 * The path a pre-launcher project takes on its next sync: recovery imports the
 * literal into the encrypted store, the rewrite starts the server through the
 * secret-env launcher, and dev-suite's own backups stop holding the value.
 * Every assertion that matters is "the secret is not in this file".
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { SecretEnvStore } from '../../src/services/installation/secret-store.js';
import type { SecretCipher } from '../../src/services/installation/dpapi.js';
import { recoverEnvVars, isEnvReference } from '../../src/services/installation/install-recovery.js';
import { materializeLocal } from '../../src/services/installation/materialize-local.js';
import { redactSecretsInBackups, REDACTED_PLACEHOLDER } from '../../src/services/installation/backup-redaction.js';
import { runMigrateSecrets, parseMigrateArgs } from '../../src/cli/migrate-secrets.js';
import { createTempDir, cleanupTempDir } from '../test-utils.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..', '..', '..', '..', '..');
const SECRET = 'postgres://app:s3cr3t-pw@db.internal:5432/prod';

/** Reversible stand-in for DPAPI so this runs, fast, on every platform. */
const fakeCipher: SecretCipher = {
  id: 'dpapi',
  protect: values => values.map(v => 'X' + Buffer.from(v).toString('base64')),
  unprotect: values => values.map(v => Buffer.from(v.slice(1), 'base64').toString()),
};

/** A pre-launcher install: in-project bundle, `.mcp.json` with the literal. */
function legacyProject(project: string, opts: { manifest?: boolean } = {}): void {
  const server = path.join(project, '.mcp-servers', 'database-query');
  fs.mkdirSync(path.join(server, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(server, 'dist', 'index.js'), '// bundle\n');
  fs.writeFileSync(
    path.join(server, 'metadata.json'),
    JSON.stringify({ name: 'database-query', envVars: [{ name: 'DATABASE_URL', secret: true }, { name: 'DB_POOL_SIZE' }] })
  );
  const docs = path.join(project, '.mcp-servers', 'documentation');
  fs.mkdirSync(path.join(docs, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(docs, 'dist', 'index.js'), '// bundle\n');
  fs.writeFileSync(path.join(docs, 'metadata.json'), JSON.stringify({ name: 'documentation', envVars: [{ name: 'KB_REPO_URL' }] }));

  fs.writeFileSync(
    path.join(project, '.dev-suite.json'),
    JSON.stringify({ mcpServers: { enabled: ['database-query', 'documentation'] } })
  );
  if (opts.manifest) {
    fs.writeFileSync(
      path.join(project, '.dev-suite-manifest.json'),
      JSON.stringify({ mcpServers: ['database-query', 'documentation'], files: [] })
    );
  }
  fs.writeFileSync(
    path.join(project, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        'database-query': {
          command: 'node',
          args: [path.join(server, 'dist', 'index.js')],
          env: { DATABASE_URL: SECRET, DB_POOL_SIZE: '5' },
        },
        documentation: {
          command: 'node',
          args: [path.join(docs, 'dist', 'index.js')],
          env: { KB_REPO_URL: 'https://example.test/kb.git' },
        },
        mine: { command: 'npx', args: ['my-server'] },
      },
    }, null, 2)
  );
}

describe('recovery and references', () => {
  let home: string;
  let project: string;
  let store: SecretEnvStore;
  beforeEach(() => {
    home = createTempDir('migr-rec-home-');
    project = createTempDir('migr-rec-proj-');
    store = new SecretEnvStore(home, { cipher: fakeCipher });
  });
  afterEach(() => { cleanupTempDir(home); cleanupTempDir(project); });

  it('recognises every reference spelling the writers emit', () => {
    for (const ref of ['${DATABASE_URL}', '${env:DATABASE_URL}', '$DATABASE_URL', '${X:-default}']) {
      expect(isEnvReference(ref)).toBe(true);
    }
    for (const value of [SECRET, 'a$b', '$', 'prefix-${X}']) expect(isEnvReference(value)).toBe(false);
  });

  it('never recovers a `${VAR}` reference as the value of the secret', () => {
    // What the reference renderer wrote into .mcp.json before the launcher.
    fs.writeFileSync(
      path.join(project, '.mcp.json'),
      JSON.stringify({ mcpServers: { db: { command: 'node', env: { DATABASE_URL: '${DATABASE_URL}' } } } })
    );
    expect(recoverEnvVars(project, ['claude-code'], { store, devSuiteDir: REPO_ROOT })).toEqual({});
    expect(store.read(project)).toEqual({});
  });

  it('encrypts a legacy plaintext store during recovery, even with nothing new to import', () => {
    new SecretEnvStore(home, { cipher: null }).write(project, { DATABASE_URL: SECRET });
    expect(store.isLegacyPlaintext(project)).toBe(true);

    expect(recoverEnvVars(project, ['claude-code'], { store, devSuiteDir: REPO_ROOT })).toEqual({ DATABASE_URL: SECRET });
    expect(store.isLegacyPlaintext(project)).toBe(false);
    expect(fs.readFileSync(store.getStorePath(project), 'utf-8')).not.toContain('s3cr3t-pw');
  });
});

describe('materializeLocal migrates literal secrets', () => {
  let home: string;
  let project: string;
  let store: SecretEnvStore;
  beforeEach(() => {
    home = createTempDir('migr-mat-home-');
    project = createTempDir('migr-mat-proj-');
    store = new SecretEnvStore(home, { cipher: fakeCipher });
  });
  afterEach(() => { cleanupTempDir(home); cleanupTempDir(project); });

  it('imports the literal, installs the launcher, and leaves no secret in .mcp.json', async () => {
    legacyProject(project);
    const result = await materializeLocal(project, { store, devSuiteDir: REPO_ROOT });

    expect(store.read(project)).toEqual({ DATABASE_URL: SECRET });
    expect(result.written).toContain('.mcp-servers/secret-env-launch.mjs');
    expect(fs.existsSync(path.join(project, '.mcp-servers', 'secret-env-launch.mjs'))).toBe(true);

    const raw = fs.readFileSync(path.join(project, '.mcp.json'), 'utf-8');
    expect(raw).not.toContain('s3cr3t-pw');
    expect(raw).not.toContain('${DATABASE_URL}');
    const servers = JSON.parse(raw).mcpServers;
    expect(servers['database-query'].args).toEqual([
      '${CLAUDE_PROJECT_DIR:-.}/.mcp-servers/secret-env-launch.mjs',
      store.getStoreId(project),
      'DATABASE_URL',
      '${CLAUDE_PROJECT_DIR:-.}/.mcp-servers/database-query/dist/index.js',
    ]);
    // Non-secret settings stay shared; a server without secrets is untouched;
    // the user's own entry survives the merge.
    expect(servers['database-query'].env).toEqual({ DB_POOL_SIZE: '5' });
    expect(servers.documentation.args).toEqual(['${CLAUDE_PROJECT_DIR:-.}/.mcp-servers/documentation/dist/index.js']);
    expect(servers.documentation.env).toEqual({ KB_REPO_URL: 'https://example.test/kb.git' });
    expect(servers.mine).toEqual({ command: 'npx', args: ['my-server'] });

    // Nothing secret left on disk in the project, so nothing to gitignore.
    const gitignore = fs.existsSync(path.join(project, '.gitignore'))
      ? fs.readFileSync(path.join(project, '.gitignore'), 'utf-8')
      : '';
    expect(gitignore).not.toMatch(/^\.mcp\.json$/m);
  });

  it('is idempotent: a second run keeps the launcher entry and the stored value', async () => {
    legacyProject(project);
    await materializeLocal(project, { store, devSuiteDir: REPO_ROOT });
    const first = fs.readFileSync(path.join(project, '.mcp.json'), 'utf-8');
    await materializeLocal(project, { store, devSuiteDir: REPO_ROOT });
    expect(fs.readFileSync(path.join(project, '.mcp.json'), 'utf-8')).toBe(first);
    expect(store.read(project)).toEqual({ DATABASE_URL: SECRET });
  });
});

describe('redactSecretsInBackups', () => {
  let project: string;
  beforeEach(() => { project = createTempDir('migr-redact-'); });
  afterEach(() => { cleanupTempDir(project); });

  it('scrubs raw and JSON-escaped spellings from dev-suite backups only', () => {
    const tricky = 'pa"ss\\word-123';
    const backup = path.join(project, '.dev-suite-backup-2026-01-01');
    fs.mkdirSync(path.join(backup, '.cursor'), { recursive: true });
    fs.writeFileSync(path.join(backup, '.mcp.json'), JSON.stringify({ env: { DATABASE_URL: SECRET, P: tricky } }));
    fs.writeFileSync(path.join(backup, '.cursor', 'mcp.json'), 'nothing here');
    fs.writeFileSync(path.join(project, 'notes.txt'), SECRET); // not a backup: untouched

    const redacted = redactSecretsInBackups(project, [SECRET, tricky, 'ab']);
    expect(redacted).toEqual(['.dev-suite-backup-2026-01-01/.mcp.json']);
    const scrubbed = fs.readFileSync(path.join(backup, '.mcp.json'), 'utf-8');
    expect(scrubbed).not.toContain('s3cr3t-pw');
    expect(scrubbed).not.toContain('ss\\\\word');
    expect(scrubbed).toContain(REDACTED_PLACEHOLDER);
    expect(JSON.parse(scrubbed).env.DATABASE_URL).toBe(REDACTED_PLACEHOLDER);
    expect(fs.readFileSync(path.join(project, 'notes.txt'), 'utf-8')).toBe(SECRET);
  });
});

describe('dev-suite migrate-secrets', () => {
  let home: string;
  let project: string;
  let store: SecretEnvStore;
  beforeEach(() => {
    home = createTempDir('migr-cli-home-');
    project = createTempDir('migr-cli-proj-');
    store = new SecretEnvStore(home, { cipher: fakeCipher });
  });
  afterEach(() => { cleanupTempDir(home); cleanupTempDir(project); });

  it('parses its arguments', () => {
    expect(parseMigrateArgs(['/p', '--json'])).toEqual({ project: '/p', json: true, help: false });
    expect(parseMigrateArgs(['--bogus']).error).toMatch(/Unknown flag/);
  });

  it('migrates a project with only .dev-suite.json, backs up then redacts, and verifies', async () => {
    legacyProject(project);
    const out: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string) => { out.push(String(chunk)); return true; }) as typeof process.stdout.write;
    let code: number;
    try {
      code = await runMigrateSecrets([project, '--json'], { store, devSuiteDir: REPO_ROOT });
    } finally {
      process.stdout.write = write;
    }

    expect(code).toBe(0);
    const printed = out.join('');
    expect(printed).not.toContain('s3cr3t-pw');
    const report = JSON.parse(printed);
    expect(report.literalSecretsRemaining).toEqual([]);
    expect(report.store.names).toEqual(['DATABASE_URL']);
    expect(report.backedUp).toEqual(['.mcp.json']);

    // The backup exists (rule: back up before overwriting), but no longer
    // holds the plaintext now that the store does.
    const backup = fs.readFileSync(path.join(report.backupDir, '.mcp.json'), 'utf-8');
    expect(backup).not.toContain('s3cr3t-pw');
    expect(backup).toContain(REDACTED_PLACEHOLDER);
    expect(fs.readFileSync(path.join(project, '.mcp.json'), 'utf-8')).not.toContain('s3cr3t-pw');
  });

  it('refuses a missing path with a usage error', async () => {
    const err = process.stderr.write.bind(process.stderr);
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      expect(await runMigrateSecrets([], { store })).toBe(3);
    } finally {
      process.stderr.write = err;
    }
  });
});
