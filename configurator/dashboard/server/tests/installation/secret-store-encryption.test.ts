/**
 * The secret store at rest: encrypted on Windows (DPAPI, CurrentUser), 0600
 * plaintext elsewhere, and a legacy plaintext record read transparently and
 * re-written encrypted.
 *
 * Most cases inject a reversible fake cipher so they run on every platform and
 * spawn nothing; the DPAPI cases run only on win32 and use the real API.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { SecretEnvStore } from '../../src/services/installation/secret-store.js';
import {
  defaultSecretCipher,
  dpapiProtect,
  dpapiUnprotect,
  type SecretCipher,
} from '../../src/services/installation/dpapi.js';
import { createTempDir, cleanupTempDir } from '../test-utils.js';

const SECRET = 'postgres://app:s3cr3t-pw@db.internal:5432/prod';

/** Reversible and obviously not plaintext. Counts calls so tests can assert them. */
function fakeCipher(): SecretCipher & { protects: number; unprotects: number } {
  const c = {
    id: 'dpapi',
    protects: 0,
    unprotects: 0,
    protect(values: string[]) {
      c.protects++;
      return values.map(v => 'X' + Buffer.from(v, 'utf-8').toString('base64').split('').reverse().join(''));
    },
    unprotect(values: string[]) {
      c.unprotects++;
      return values.map(v => {
        if (!v.startsWith('X')) throw new Error('The data is invalid');
        return Buffer.from(v.slice(1).split('').reverse().join(''), 'base64').toString('utf-8');
      });
    },
  };
  return c;
}

describe('SecretEnvStore — encryption at rest', () => {
  let home: string;
  const project = path.join(path.sep === '\\' ? 'C:\\' : '/', 'work', 'enc-app');

  beforeEach(() => { home = createTempDir('store-enc-home-'); });
  afterEach(() => { cleanupTempDir(home); });

  const fileOf = (store: SecretEnvStore) => store.getStorePath(project);
  const rawOf = (store: SecretEnvStore) => fs.readFileSync(fileOf(store), 'utf-8');

  it('round-trips through the cipher and never writes the plaintext', () => {
    const cipher = fakeCipher();
    const store = new SecretEnvStore(home, { cipher });
    store.write(project, { DATABASE_URL: SECRET, API_TOKEN: 'tok-123456' });

    const raw = rawOf(store);
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain('s3cr3t-pw');
    expect(raw).not.toContain('tok-123456');
    const record = JSON.parse(raw);
    expect(record.enc).toBe('dpapi');
    expect(record.version).toBe(2);
    expect(Object.keys(record.values).sort()).toEqual(['API_TOKEN', 'DATABASE_URL']);

    expect(store.read(project)).toEqual({ DATABASE_URL: SECRET, API_TOKEN: 'tok-123456' });
    expect(store.getStatus(project).encryption).toBe('dpapi');
  });

  it('reads a legacy plaintext record and re-writes it encrypted on the next merge', () => {
    // Exactly what the schema-1 store wrote.
    fs.mkdirSync(path.dirname(new SecretEnvStore(home, { cipher: null }).getStorePath(project)), { recursive: true });
    const legacy = new SecretEnvStore(home, { cipher: null });
    legacy.write(project, { DATABASE_URL: SECRET });
    const legacyRecord = JSON.parse(rawOf(legacy));
    expect(legacyRecord.enc).toBeUndefined();

    const store = new SecretEnvStore(home, { cipher: fakeCipher() });
    expect(store.isLegacyPlaintext(project)).toBe(true);
    expect(store.read(project)).toEqual({ DATABASE_URL: SECRET });

    // A merge that adds nothing still upgrades the record.
    store.merge(project, {});
    expect(store.isLegacyPlaintext(project)).toBe(false);
    expect(rawOf(store)).not.toContain(SECRET);
    expect(store.read(project)).toEqual({ DATABASE_URL: SECRET });
  });

  it('treats an undecryptable record as empty on read, and sets it aside on merge', () => {
    const store = new SecretEnvStore(home, { cipher: fakeCipher() });
    fs.mkdirSync(store.getDirPath(), { recursive: true });
    fs.writeFileSync(
      fileOf(store),
      JSON.stringify({ version: 2, projectPath: project, updatedAt: '', enc: 'dpapi', values: { DATABASE_URL: 'not-ours' } })
    );

    expect(store.read(project)).toEqual({});

    // The merge must not silently replace credentials it merely failed to
    // decrypt: the old record is kept beside the new one.
    store.merge(project, { API_TOKEN: 'tok-abcdef' });
    expect(store.read(project)).toEqual({ API_TOKEN: 'tok-abcdef' });
    const aside = fs.readdirSync(store.getDirPath()).filter(f => f.includes('.unreadable-'));
    expect(aside).toHaveLength(1);
  });

  it('fails closed when encryption is unavailable', () => {
    const broken: SecretCipher = {
      id: 'dpapi',
      protect: () => { throw new Error('powershell.exe not found'); },
      unprotect: () => [],
    };
    const store = new SecretEnvStore(home, { cipher: broken });
    expect(() => store.write(project, { DATABASE_URL: SECRET })).toThrow(/powershell/);
    expect(fs.existsSync(fileOf(store))).toBe(false);
  });

  it('refuses to read a DPAPI record without a cipher (a non-Windows reader)', () => {
    const writer = new SecretEnvStore(home, { cipher: fakeCipher() });
    writer.write(project, { DATABASE_URL: SECRET });
    expect(new SecretEnvStore(home, { cipher: null }).read(project)).toEqual({});
  });

  it('defaults to DPAPI on win32 only', () => {
    expect(defaultSecretCipher('win32')?.id).toBe('dpapi');
    expect(defaultSecretCipher('linux')).toBeNull();
    expect(defaultSecretCipher('darwin')).toBeNull();
  });

  it.runIf(process.platform !== 'win32')('keeps the documented 0600 plaintext behaviour off Windows', () => {
    const store = new SecretEnvStore(home);
    store.write(project, { DATABASE_URL: SECRET });
    expect(JSON.parse(rawOf(store)).enc).toBeUndefined();
    expect(fs.statSync(fileOf(store)).mode & 0o777).toBe(0o600);
    expect(store.getStatus(project).encryption).toBe('none');
  });
});

describe.runIf(process.platform === 'win32')('DPAPI (real, win32 only)', () => {
  let home: string;
  beforeEach(() => { home = createTempDir('store-dpapi-home-'); });
  afterEach(() => { cleanupTempDir(home); });

  it('round-trips non-ASCII values in one batch', () => {
    const values = [SECRET, 'pässwörd-€-日本', 'x'];
    const sealed = dpapiProtect(values);
    expect(sealed).toHaveLength(3);
    for (const blob of sealed) expect(blob).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(sealed[0]).not.toContain('postgres');
    expect(dpapiUnprotect(sealed)).toEqual(values);
  }, 30_000);

  it('rejects a blob that is not DPAPI output, without echoing it', () => {
    const bogus = Buffer.from('definitely-not-a-dpapi-blob').toString('base64');
    expect(() => dpapiUnprotect([bogus])).toThrow(/DPAPI Unprotect failed/);
    try {
      dpapiUnprotect([bogus]);
    } catch (error) {
      expect(String((error as Error).message)).not.toContain(bogus);
    }
  }, 30_000);

  it('is the default store cipher: the file holds no plaintext', () => {
    const project = 'C:\\work\\dpapi-app';
    const store = new SecretEnvStore(home);
    store.write(project, { DATABASE_URL: SECRET });
    const raw = fs.readFileSync(store.getStorePath(project), 'utf-8');
    expect(raw).not.toContain('s3cr3t-pw');
    expect(JSON.parse(raw).enc).toBe('dpapi');
    expect(store.read(project)).toEqual({ DATABASE_URL: SECRET });
    expect(store.getStatus(project).encryption).toBe('dpapi');
  }, 30_000);
});
