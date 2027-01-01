/**
 * The secret-env launcher (`templates/mcp-secret-env/launch.mjs`).
 *
 * It is the only thing that turns a store entry back into an environment
 * variable, and it runs inside the target project with nothing but Node, so
 * its pure logic is exported and tested directly, and the whole thing is also
 * executed for real: a fake MCP server reports whether it received the secret
 * (never the value itself), and its exit code must come back through.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { SecretEnvStore } from '../../src/services/installation/secret-store.js';
import {
  SECRET_LAUNCHER_REL_PATH,
  attachSecretLauncher,
  installSecretLauncher,
  secretLauncherPath,
} from '../../src/services/installation/secret-env-launcher.js';
import { DPAPI_ENTROPY } from '../../src/services/installation/dpapi.js';
import type { McpServerEntry } from '../../src/services/targets/target-adapter.js';
import { createTempDir, cleanupTempDir } from '../test-utils.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..', '..', '..', '..', '..');
const LAUNCHER = path.join(REPO_ROOT, 'templates', 'mcp-secret-env', 'launch.mjs');
const SECRET = 'postgres://app:s3cr3t-pw@db.internal:5432/prod';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const L: any = await import(pathToFileURL(LAUNCHER).href);

describe('launcher pure logic', () => {
  it('parses store id, names and server entry, passing extra args through', () => {
    expect(L.parseLauncherArgs(['app-0123456789abcdef', 'DATABASE_URL,DATABASE_URLS', 'srv.js', '--x'])).toEqual({
      storeId: 'app-0123456789abcdef',
      names: ['DATABASE_URL', 'DATABASE_URLS'],
      entry: 'srv.js',
      rest: ['--x'],
    });
  });

  it('rejects a traversing store id and malformed names', () => {
    expect(() => L.parseLauncherArgs(['../../etc', 'A', 'srv.js'])).toThrow(/store id/);
    expect(() => L.parseLauncherArgs(['app-1', 'A;rm', 'srv.js'])).toThrow(/name/);
    expect(() => L.parseLauncherArgs(['app-1', 'A'])).toThrow(/usage/);
  });

  it('the store value wins over a machine-wide inherited one', () => {
    // The whole point: two projects, one global DATABASE_URL.
    const env = { DATABASE_URL: 'postgres://other-project/db', PATH: '/bin' };
    const out = L.mergeSecretEnv(env, ['DATABASE_URL'], { DATABASE_URL: SECRET });
    expect(out.env.DATABASE_URL).toBe(SECRET);
    expect(out.env.PATH).toBe('/bin');
    expect(out.applied).toEqual(['DATABASE_URL']);
    expect(out.missing).toEqual([]);
    expect(env.DATABASE_URL).toBe('postgres://other-project/db'); // input untouched
  });

  it('treats an unexpanded ${NAME} as missing, and keeps an explicit value the store lacks', () => {
    const out = L.mergeSecretEnv(
      { DATABASE_URL: '${DATABASE_URL}', API_TESTER_PROXY: 'http://proxy:8080' },
      ['DATABASE_URL', 'API_TESTER_PROXY'],
      {}
    );
    expect(out.missing).toEqual(['DATABASE_URL']);
    expect(out.env.DATABASE_URL).toBeUndefined();
    expect(out.env.API_TESTER_PROXY).toBe('http://proxy:8080');
  });

  it('only injects the names it was given', () => {
    const out = L.mergeSecretEnv({}, ['DATABASE_URL'], { DATABASE_URL: SECRET, OTHER_TOKEN: 'tok' });
    expect(out.env.OTHER_TOKEN).toBeUndefined();
  });

  it('decodes plaintext and encrypted records, and refuses an unknown scheme', () => {
    expect(L.decodeRecord({ values: { A: 'one' } })).toEqual({ A: 'one' });
    const unprotect = (xs: string[]) => xs.map(x => x.toUpperCase());
    expect(L.decodeRecord({ enc: 'dpapi', values: { A: 'one', B: '' } }, unprotect)).toEqual({ A: 'ONE' });
    expect(() => L.decodeRecord({ enc: 'rot13', values: { A: 'x' } })).toThrow(/unsupported/);
    expect(() => L.decodeRecord({ values: [] })).toThrow(/malformed/);
  });

  it('shares its DPAPI entropy with the server module', () => {
    expect(L.DPAPI_ENTROPY).toBe(DPAPI_ENTROPY);
  });
});

describe('launcher end to end', () => {
  let home: string;
  let project: string;

  beforeEach(() => {
    home = createTempDir('launcher-home-');
    project = createTempDir('launcher-project-');
    const dist = path.join(project, '.mcp-servers', 'database-query', 'dist');
    fs.mkdirSync(dist, { recursive: true });
    // Reports a verdict, never the value, and exits with a recognisable code.
    fs.writeFileSync(
      path.join(dist, 'index.js'),
      [
        `const ok = process.env.DATABASE_URL === ${JSON.stringify(SECRET)};`,
        `process.stdout.write((ok ? 'SECRET_OK' : 'SECRET_WRONG') + ' ' + process.argv.slice(2).join(' '));`,
        'process.exit(7);',
      ].join('\n')
    );
  });
  afterEach(() => { cleanupTempDir(home); cleanupTempDir(project); });

  /** Run the installed launcher the way an assistant would, under a temp home. */
  function launch(storeId: string, extraEnv: Record<string, string> = {}) {
    const launcher = installSecretLauncher(project, REPO_ROOT)!;
    return spawnSync(
      process.execPath,
      [launcher, storeId, 'DATABASE_URL', '.mcp-servers/database-query/dist/index.js', '--flag'],
      {
        cwd: project,
        encoding: 'utf-8',
        env: { ...process.env, HOME: home, USERPROFILE: home, DATABASE_URL: '', ...extraEnv },
        timeout: 60_000,
      }
    );
  }

  it('injects the stored secret (DPAPI on Windows) and forwards args and exit code', () => {
    // The platform default store: DPAPI on win32, so this is also the
    // cross-implementation roundtrip — the server module encrypts, the
    // standalone launcher decrypts.
    const store = new SecretEnvStore(home);
    store.write(project, { DATABASE_URL: SECRET });

    const result = launch(store.getStoreId(project), { DATABASE_URL: 'postgres://some-other-project/db' });
    expect(result.stderr).toBe('');
    expect(result.stdout).toBe('SECRET_OK --flag');
    expect(result.status).toBe(7);
  }, 60_000);

  it('fails loudly, naming the variable but never a value, when the secret is missing', () => {
    const store = new SecretEnvStore(home);
    store.write(project, { OTHER_TOKEN: 'tok-should-not-print' });

    const result = launch(store.getStoreId(project), { DATABASE_URL: '${DATABASE_URL}' });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('DATABASE_URL');
    expect(result.stderr).not.toContain('tok-should-not-print');
  }, 60_000);

  it('fails loudly when the store does not exist at all', () => {
    const result = launch('nobody-0123456789abcdef');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/missing secret\(s\) DATABASE_URL/);
  }, 60_000);
});

describe('installSecretLauncher / attachSecretLauncher', () => {
  let project: string;
  beforeEach(() => { project = createTempDir('launcher-install-'); });
  afterEach(() => { cleanupTempDir(project); });

  it('installs a single file under .mcp-servers, not a directory a server listing would pick up', () => {
    const abs = installSecretLauncher(project, REPO_ROOT);
    expect(abs).toBe(secretLauncherPath(project));
    expect(fs.readFileSync(abs!, 'utf-8')).toBe(fs.readFileSync(LAUNCHER, 'utf-8'));
    const dirs = fs.readdirSync(path.join(project, '.mcp-servers'), { withFileTypes: true }).filter(d => d.isDirectory());
    expect(dirs).toEqual([]);
    expect(SECRET_LAUNCHER_REL_PATH).toBe('.mcp-servers/secret-env-launch.mjs');
  });

  it('returns null for a catalog without the launcher, so writers keep the old rendering', () => {
    expect(installSecretLauncher(project, path.join(project, 'no-catalog'))).toBeNull();
  });

  it('attaches only to entries with secrets, relative when both paths are in the project', () => {
    const launcher = installSecretLauncher(project, REPO_ROOT)!;
    const entries: Record<string, McpServerEntry> = {
      db: { command: 'node', args: ['x'], env: {}, entryRelPath: '.mcp-servers/db/dist/index.js', secretEnvNames: ['DATABASE_URL'] },
      outside: { command: 'node', args: ['/main/x'], env: {}, secretEnvNames: ['DATABASE_URL'] },
      docs: { command: 'node', args: ['y'], env: {}, entryRelPath: '.mcp-servers/docs/dist/index.js', secretEnvNames: [] },
    };
    attachSecretLauncher(entries, launcher, 'app-0123456789abcdef', project);
    expect(entries.db!.secretLauncher).toEqual({
      storeId: 'app-0123456789abcdef',
      relPath: '.mcp-servers/secret-env-launch.mjs',
      absPath: launcher,
    });
    expect(entries.outside!.secretLauncher?.relPath).toBeUndefined();
    expect(entries.docs!.secretLauncher).toBeUndefined();
  });
});
