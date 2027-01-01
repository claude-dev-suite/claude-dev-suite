// SPDX-License-Identifier: MIT
/**
 * Per-project store for the environment values that are actually secrets.
 *
 * Wizard env values were written verbatim into every selected assistant's MCP
 * config and lived nowhere else, so the only thing standing between a database
 * password and a public repository was a `.gitignore` block — one the user is
 * explicitly allowed to delete, and one that is absent entirely in a fresh git
 * worktree. Worse, `install-recovery.ts` treated those config files as the
 * system of record: in a checkout without them, a reinstall recovered `{}` and
 * silently wiped every credential.
 *
 * Secrets now live outside the repository, in `~/.dev-suite/env/<id>.json` —
 * beside `credentials.json`, whose ownership model this mirrors (see
 * services/credentials.service.ts).
 *
 * At rest:
 *  - **Windows**: every value is DPAPI-encrypted (CurrentUser scope, see
 *    `dpapi.ts`) and the record carries `"enc": "dpapi"`. NTFS ignores
 *    `chmod`, so a mode bit protected nothing there.
 *  - **Linux / macOS**: plaintext, mode 0600 in a 0700 directory — the same
 *    protection `~/.ssh` relies on; no keyring dependency is added.
 * A legacy plaintext record (schema 1) is still read, and is re-written
 * encrypted by the next write; `merge()` re-writes it even when nothing
 * changed, so any install, sync or migration upgrades it.
 *
 * MCP configs no longer receive the value at all: a server that declares a
 * secret is started through `templates/mcp-secret-env/launch.mjs`, which reads
 * this store at launch (see targets/writers/mcp-config.writer.ts).
 *
 * SECURITY: values are never logged. Everything this module reports about a
 * stored secret is its variable *name*.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getLogger } from '../../utils/logger.js';
import type { EnvVarConfig } from '../../types.js';
import { validateEntryName } from './security-helpers.js';
import { linkedWorktreeMainCheckout } from './worktree.js';
import { defaultSecretCipher, type SecretCipher } from './dpapi.js';

const logger = getLogger('SecretEnvStore');

const STORE_DIR_NAME = '.dev-suite';
const ENV_DIR_NAME = 'env';
/** 2 adds the optional `enc` marker; 1 is the legacy all-plaintext record. */
const SCHEMA_VERSION = 2;

/**
 * Names that are treated as secret when the dev-suite catalog cannot be read.
 *
 * Mirrors `scripts/validate-env-secrets.mjs`, which fails CI for any catalog
 * variable matching this and lacking `secret: true` — so the heuristic and the
 * declarations cannot drift apart in the direction that leaks.
 */
const SENSITIVE_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;

/** On-disk shape. `values` is the only field that carries secrets. */
interface StoredEnvRecord {
  version: number;
  /** The project this belongs to, for auditing a directory of opaque ids. */
  projectPath: string;
  updatedAt: string;
  /**
   * How `values` are encoded. Absent: plaintext. `"dpapi"`: each value is the
   * base64 of a CurrentUser DPAPI blob.
   */
  enc?: string;
  values: Record<string, string>;
}

/** A record exists but cannot be turned back into values. */
class UnreadableStoreError extends Error {}

/** Masked description of one project's store, safe to return from an endpoint. */
export interface SecretStoreStatus {
  storePath: string;
  /** Variable names held, never their values. */
  names: string[];
  /** `undefined` when no store file exists; false on Windows, where mode says nothing. */
  restrictedPermissions?: boolean;
  /** How the values are protected at rest; `undefined` when no store file exists. */
  encryption?: 'dpapi' | 'none';
  updatedAt?: string;
}

// ============================================
// WHICH VARIABLES ARE SECRET
// ============================================

/**
 * Every env var the dev-suite catalog declares `secret: true`, read from
 * `mcp-servers/<name>/metadata.json`.
 *
 * The declaration is the authority; `isLikelySecretName` is the fallback for
 * callers that have no dev-suite checkout to consult (a materialize run inside
 * a worktree, for instance).
 */
export function collectSecretEnvNames(devSuiteDir: string): Set<string> {
  const names = new Set<string>();
  const mcpRoot = path.join(devSuiteDir, 'mcp-servers');

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(mcpRoot, { withFileTypes: true });
  } catch {
    // No catalog here — callers fall back to the name heuristic.
    return names;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || !validateEntryName(entry.name)) continue;
    const metadataPath = path.join(mcpRoot, entry.name, 'metadata.json');
    if (!fs.existsSync(metadataPath)) continue;
    try {
      const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8')) as {
        envVars?: EnvVarConfig[];
      };
      for (const envVar of metadata.envVars ?? []) {
        if (envVar?.secret === true && typeof envVar.name === 'string') names.add(envVar.name);
      }
    } catch (error: unknown) {
      logger.warn('Could not read MCP metadata while collecting secret env names', {
        error,
        context: { server: entry.name },
      });
    }
  }

  return names;
}

/** Whether a variable name is sensitive on its face. @see SENSITIVE_NAME */
export function isLikelySecretName(name: string): boolean {
  return SENSITIVE_NAME.test(name);
}

/**
 * Split wizard env values into the ones that must be protected and the rest.
 *
 * `declaredSecrets` comes from {@link collectSecretEnvNames}; the name
 * heuristic is applied on top so a variable the catalog forgot to mark is still
 * treated as a secret. Erring toward "secret" only costs an extra `.gitignore`
 * entry; erring the other way commits a credential.
 */
export function splitSecretEnvVars(
  envVars: Record<string, string>,
  declaredSecrets: ReadonlySet<string>
): { secrets: Record<string, string>; plain: Record<string, string> } {
  const secrets: Record<string, string> = {};
  const plain: Record<string, string> = {};

  for (const [name, value] of Object.entries(envVars)) {
    if (declaredSecrets.has(name) || isLikelySecretName(name)) secrets[name] = value;
    else plain[name] = value;
  }

  return { secrets, plain };
}

/** The non-empty secret *values* present in `envVars`. Used by the gitignore pass. */
export function secretValuesIn(
  envVars: Record<string, string>,
  declaredSecrets: ReadonlySet<string>
): string[] {
  return Object.values(splitSecretEnvVars(envVars, declaredSecrets).secrets)
    .map(v => v?.trim?.() ?? '')
    .filter(v => v.length > 0);
}

// ============================================
// PROJECT IDENTITY
// ============================================

/**
 * The checkout a project's secrets belong to.
 *
 * A linked worktree resolves to its main checkout: `git worktree add` produces
 * a second path for the *same* repository, and keying the store by path alone
 * would give every isolated agent an empty store — which is the failure this
 * whole change exists to remove. One repository, one set of credentials.
 */
export function canonicalProjectPath(projectPath: string): string {
  return linkedWorktreeMainCheckout(projectPath) ?? path.resolve(projectPath);
}

/**
 * Stable, filesystem-safe id for a project path.
 *
 * `<slug>-<hash>`: the slug makes `~/.dev-suite/env/` auditable by a human, the
 * hash makes it unique. The hashed input is normalised first — separators to
 * `/`, trailing separator dropped, and lower-cased on Windows and macOS, whose
 * filesystems are case-insensitive by default. Without that, `C:\Users\...` and
 * `c:\users\...` are the same project to the OS but two different stores, and a
 * reinstall launched from a differently-cased path would find no secrets and
 * report the project as uncredentialed.
 *
 * Case is preserved on Linux, where two such paths really are two directories.
 */
/**
 * Strip a repeated character from the end of a string.
 *
 * A loop rather than `/x+$/`: that shape backtracks polynomially when the input
 * is mostly the character being stripped, and these run on paths, which are
 * influenced by whoever names the project directory.
 */
function trimTrailing(value: string, ch: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === ch) end--;
  return value.slice(0, end);
}

/** Same, from both ends. */
function trimBoth(value: string, ch: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === ch) start++;
  while (end > start && value[end - 1] === ch) end--;
  return value.slice(start, end);
}

export function projectStoreId(projectPath: string): string {
  const resolved = canonicalProjectPath(projectPath);
  // Trailing separators are stripped with a loop rather than `/\/+$/`: that
  // pattern backtracks polynomially on a path that is mostly separators, and a
  // project path is attacker-influenced often enough not to want to find out.
  let normalized = trimTrailing(resolved.replace(/[\\/]+/g, '/'), '/');
  if (process.platform === 'win32' || process.platform === 'darwin') {
    normalized = normalized.toLowerCase();
  }

  const hash = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
  const slug =
    path
      .basename(resolved)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-');
  const slugTrimmed = trimBoth(slug, '-').slice(0, 32) || 'project';

  return `${slugTrimmed}-${hash}`;
}

// ============================================
// STORE
// ============================================

/** An error for the log: its message only, never values. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class SecretEnvStore {
  private readonly rootDir: string;
  private readonly envDir: string;
  private readonly cipher: SecretCipher | null;

  /**
   * @param homeDir - Overridable only so tests can point at a temp directory.
   * @param options.cipher - Overridable only for tests; defaults to DPAPI on
   *   Windows and none (0600 plaintext) elsewhere.
   */
  constructor(homeDir: string = os.homedir(), options: { cipher?: SecretCipher | null } = {}) {
    this.rootDir = path.join(homeDir, STORE_DIR_NAME);
    this.envDir = path.join(this.rootDir, ENV_DIR_NAME);
    this.cipher = options.cipher === undefined ? defaultSecretCipher() : options.cipher;
  }

  /** Directory holding every project's secret file. */
  getDirPath(): string {
    return this.envDir;
  }

  /** The id of a project's record — what the secret-env launcher is given. */
  getStoreId(projectPath: string): string {
    return path.basename(this.getStorePath(projectPath), '.json');
  }

  /**
   * Absolute path of one project's secret file.
   *
   * The id is derived, never user-supplied, but it is still asserted to be a
   * single path segment: it is the only thing between `path.join` and the
   * caller's project path, and `projectStoreId` is the sort of function a later
   * change makes "more readable" by dropping the sanitisation.
   */
  getStorePath(projectPath: string): string {
    const id = projectStoreId(projectPath);
    if (!validateEntryName(id) || !/^[a-z0-9][a-z0-9-]*$/.test(id)) {
      throw new Error(`SECURITY: refusing an unsafe secret-store id derived from "${projectPath}"`);
    }
    return path.join(this.envDir, `${id}.json`);
  }

  /**
   * Secrets stored for a project, or `{}` when none are stored or the file is
   * unreadable. A broken store is treated as absent, like the credential store:
   * the dashboard must still start, and the user can re-enter the value.
   */
  read(projectPath: string): Record<string, string> {
    try {
      return this.readStrict(projectPath);
    } catch (error: unknown) {
      logger.warn('Failed to read the secret env store', { error: describe(error) });
      return {};
    }
  }

  /**
   * Whether this project's record is plaintext although this platform
   * encrypts — a schema-1 record written before encryption existed.
   */
  isLegacyPlaintext(projectPath: string): boolean {
    if (!this.cipher) return false;
    try {
      const file = this.getStorePath(projectPath);
      if (!fs.existsSync(file)) return false;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<StoredEnvRecord>;
      return parsed?.enc === undefined;
    } catch {
      return false;
    }
  }

  /**
   * Values, or `{}` when no file exists. Throws {@link UnreadableStoreError}
   * when a file exists but cannot be decoded — `merge()` must not mistake that
   * for "empty" and overwrite credentials it merely failed to decrypt.
   */
  private readStrict(projectPath: string): Record<string, string> {
    const file = this.getStorePath(projectPath);
    if (!fs.existsSync(file)) return {};

    let parsed: Partial<StoredEnvRecord>;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<StoredEnvRecord>;
    } catch {
      throw new UnreadableStoreError(`secret store ${file} is not valid JSON`);
    }
    const values = parsed?.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      throw new UnreadableStoreError(`secret store ${file} is malformed`);
    }

    const names: string[] = [];
    const raw: string[] = [];
    for (const [name, value] of Object.entries(values)) {
      if (typeof value === 'string' && value.length > 0) {
        names.push(name);
        raw.push(value);
      }
    }

    let decoded = raw;
    if (parsed.enc !== undefined) {
      if (!this.cipher || parsed.enc !== this.cipher.id) {
        throw new UnreadableStoreError(
          `secret store ${file} is encrypted with "${String(parsed.enc)}", which this platform cannot decrypt`
        );
      }
      try {
        decoded = this.cipher.unprotect(raw);
      } catch (error: unknown) {
        throw new UnreadableStoreError(`secret store ${file} could not be decrypted (${describe(error)})`);
      }
    }

    const out: Record<string, string> = {};
    names.forEach((name, i) => {
      const value = decoded[i];
      if (typeof value === 'string' && value.length > 0) out[name] = value;
    });
    return out;
  }

  /** Replace a project's stored secrets wholesale. An empty map deletes the file. */
  write(projectPath: string, values: Record<string, string>): void {
    const file = this.getStorePath(projectPath);

    const clean: Record<string, string> = {};
    for (const [name, value] of Object.entries(values)) {
      if (typeof value === 'string' && value.trim().length > 0) clean[name] = value;
    }

    if (Object.keys(clean).length === 0) {
      this.clear(projectPath);
      return;
    }

    const names = Object.keys(clean);
    let stored: Record<string, string> = clean;
    if (this.cipher) {
      // Fail closed: when encryption is unavailable the write throws rather
      // than falling back to the plaintext this module exists to avoid.
      const sealed = this.cipher.protect(names.map(name => clean[name] as string));
      stored = Object.fromEntries(names.map((name, i) => [name, sealed[i] as string]));
    }

    const record: StoredEnvRecord = {
      version: SCHEMA_VERSION,
      projectPath: canonicalProjectPath(projectPath),
      updatedAt: new Date().toISOString(),
      ...(this.cipher ? { enc: this.cipher.id } : {}),
      values: stored,
    };

    fs.mkdirSync(this.envDir, { recursive: true, mode: 0o700 });
    // 0600 at creation rather than a chmod afterwards, so the secret is never
    // briefly readable by another local account.
    fs.writeFileSync(file, JSON.stringify(record, null, 2), { encoding: 'utf-8', mode: 0o600 });
    this.restrictPermissions(file);

    logger.info('Stored project secrets outside the repository', {
      context: { file, names, encryption: this.cipher?.id ?? 'none' },
    });
  }

  /**
   * Add or update values, keeping any already-stored name this call does not
   * mention. This is what an install uses: the wizard may only re-collect a
   * subset, and a missing field must not erase a working credential.
   *
   * Always re-writes, so a legacy plaintext record comes out encrypted even
   * when `values` adds nothing.
   */
  merge(projectPath: string, values: Record<string, string>): Record<string, string> {
    let current: Record<string, string>;
    try {
      current = this.readStrict(projectPath);
    } catch (error: unknown) {
      // A record that exists but cannot be decrypted (copied from another
      // account or machine) is set aside, not overwritten: it may still be
      // recoverable under the account that wrote it.
      current = {};
      this.quarantine(projectPath, error);
    }
    const merged = { ...current };
    for (const [name, value] of Object.entries(values)) {
      if (typeof value === 'string' && value.trim().length > 0) merged[name] = value;
    }
    this.write(projectPath, merged);
    return merged;
  }

  /** Move an unreadable record aside so a fresh one can be written. */
  private quarantine(projectPath: string, error: unknown): void {
    try {
      const file = this.getStorePath(projectPath);
      const aside = `${file}.unreadable-${Date.now()}`;
      fs.renameSync(file, aside);
      logger.warn('Secret store could not be read; moved it aside and starting a new one', {
        error: describe(error),
        context: { aside },
      });
    } catch (renameError: unknown) {
      logger.warn('Could not move an unreadable secret store aside', { error: describe(renameError) });
    }
  }

  /** Remove a project's stored secrets. */
  clear(projectPath: string): void {
    let file: string;
    try {
      file = this.getStorePath(projectPath);
    } catch {
      return;
    }
    try {
      if (fs.existsSync(file)) {
        fs.rmSync(file);
        logger.info('Cleared stored project secrets', { context: { file } });
      }
    } catch (error: unknown) {
      logger.warn('Failed to remove the secret env store', { error, context: { file } });
    }
  }

  /** Masked status, safe to hand to the UI. */
  getStatus(projectPath: string): SecretStoreStatus {
    let storePath: string;
    try {
      storePath = this.getStorePath(projectPath);
    } catch {
      return { storePath: this.envDir, names: [] };
    }

    const names = Object.keys(this.read(projectPath)).sort();

    let updatedAt: string | undefined;
    let encryption: SecretStoreStatus['encryption'];
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as Partial<StoredEnvRecord>;
      if (typeof parsed?.updatedAt === 'string') updatedAt = parsed.updatedAt;
      encryption = parsed?.enc === 'dpapi' ? 'dpapi' : 'none';
    } catch {
      /* absent or unreadable — reported by the empty name list */
    }

    return {
      storePath,
      names,
      restrictedPermissions: this.isOwnerOnly(storePath),
      encryption,
      updatedAt,
    };
  }

  /**
   * Re-apply 0600 to an existing file — `mode` on `writeFileSync` is ignored
   * when the file already exists. No-op on Windows, where chmod cannot express
   * POSIX modes; the values are DPAPI-encrypted there instead.
   */
  private restrictPermissions(file: string): void {
    if (process.platform === 'win32') return;
    try {
      fs.chmodSync(this.envDir, 0o700);
      fs.chmodSync(file, 0o600);
    } catch (error: unknown) {
      logger.warn('Failed to restrict secret store permissions', { error });
    }
  }

  /** Measured, not assumed — chmod fails silently on SMB/NFS/exFAT `$HOME`. */
  private isOwnerOnly(file: string): boolean | undefined {
    let mode: number;
    try {
      mode = fs.statSync(file).mode & 0o777;
    } catch {
      return undefined;
    }
    if (process.platform === 'win32') return false;
    return mode === 0o600;
  }
}

/**
 * Process-wide instance. The store is a single directory under `$HOME`, so the
 * install pipeline and the routes must not hold divergent copies of it.
 */
export const secretEnvStore = new SecretEnvStore();
