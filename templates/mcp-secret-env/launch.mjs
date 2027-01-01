#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * dev-suite secret-env launcher — starts an MCP server with its secrets
 * injected from the local, per-project secret store.
 *
 * Installed by dev-suite into `.mcp-servers/secret-env-launch.mjs` of a target
 * project. Generated MCP configs reference it instead of carrying the secret:
 *
 *   node .mcp-servers/secret-env-launch.mjs <storeId> <NAME[,NAME...]> <serverEntry> [serverArgs...]
 *
 * Why not `${VAR}` in the config: the assistant expands that from its *own*
 * process environment, so one machine-wide `DATABASE_URL` would have to serve
 * every project — and several projects legitimately use the same name with
 * different values. The store is keyed per project.
 *
 * The store is `~/.dev-suite/env/<storeId>.json`. On Windows each value is a
 * DPAPI (CurrentUser) blob, decrypted here through `powershell.exe` with the
 * data on stdin; elsewhere the file is plaintext with mode 0600.
 *
 * Precedence per declared name: the store's value, else a non-empty inherited
 * value that is not an unexpanded reference such as `${NAME}`. The store wins
 * over the inherited environment on purpose — an inherited value is
 * machine-wide, which is the cross-project leak this launcher exists to stop.
 *
 * SECURITY: this file never prints a value. Diagnostics name variables and the
 * store path only. Dependency-free on purpose: it runs inside the target
 * project with nothing but Node.
 */

import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Must match `DPAPI_ENTROPY` in the dashboard server's installation/dpapi.ts. */
export const DPAPI_ENTROPY = 'dev-suite/mcp-secret-env/v1';

const STORE_ID = /^[a-z0-9][a-z0-9-]*$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Parse argv (without node and the script). Throws a usage error. */
export function parseLauncherArgs(argv) {
  const [storeId, namesArg, entry, ...rest] = argv;
  if (!storeId || !namesArg || !entry) {
    throw new Error('usage: secret-env-launch.mjs <storeId> <NAME[,NAME...]> <serverEntry> [serverArgs...]');
  }
  if (!STORE_ID.test(storeId)) throw new Error(`invalid store id "${storeId}"`);
  const names = namesArg.split(',').map(n => n.trim()).filter(Boolean);
  if (names.length === 0 || names.some(n => !ENV_NAME.test(n))) {
    throw new Error(`invalid secret name list "${namesArg}"`);
  }
  return { storeId, names, entry, rest };
}

/** Absolute path of a project's store record. */
export function storeFilePath(homeDir, storeId) {
  return path.join(homeDir, '.dev-suite', 'env', `${storeId}.json`);
}

/** Whether `value` is an assistant reference left unexpanded (`${NAME}`, `${env:NAME}`, `$NAME`). */
export function isUnexpandedReference(value, name) {
  return (
    value === '${' + name + '}' ||
    value === '${env:' + name + '}' ||
    value === '$' + name ||
    /^\$\{[^}]*\}$/.test(value)
  );
}

/**
 * Decode a store record into `{ NAME: value }`.
 * @param record parsed JSON of the store file
 * @param unprotect (base64[]) => string[] — DPAPI decrypt, injected for tests
 */
export function decodeRecord(record, unprotect = dpapiUnprotect) {
  const values = record && typeof record === 'object' ? record.values : null;
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new Error('the secret store record is malformed');
  }
  const names = [];
  const raw = [];
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === 'string' && value.length > 0) {
      names.push(name);
      raw.push(value);
    }
  }
  let decoded = raw;
  if (record.enc !== undefined) {
    if (record.enc !== 'dpapi') throw new Error(`unsupported store encryption "${String(record.enc)}"`);
    decoded = unprotect(raw);
  }
  const out = {};
  names.forEach((name, i) => {
    if (typeof decoded[i] === 'string' && decoded[i].length > 0) out[name] = decoded[i];
  });
  return out;
}

/**
 * Pure merge: which declared secrets end up in the child's environment.
 * Returns a new env object; `applied` and `missing` hold names only.
 */
export function mergeSecretEnv(env, names, stored) {
  const out = { ...env };
  const applied = [];
  const missing = [];
  for (const name of names) {
    const fromStore = stored[name];
    if (typeof fromStore === 'string' && fromStore.length > 0) {
      out[name] = fromStore;
      applied.push(name);
      continue;
    }
    const inherited = out[name];
    if (typeof inherited === 'string' && inherited.length > 0 && !isUnexpandedReference(inherited, name)) {
      continue; // an explicit value for a name the store does not hold
    }
    delete out[name];
    missing.push(name);
  }
  return { env: out, applied, missing };
}

/** DPAPI decrypt via PowerShell; ciphertexts on stdin, never argv. */
export function dpapiUnprotect(ciphertexts) {
  if (ciphertexts.length === 0) return [];
  const program = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    `$entropy = [Text.Encoding]::UTF8.GetBytes('${DPAPI_ENTROPY}')`,
    '$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser',
    '$data = [Console]::In.ReadToEnd()',
    "foreach ($line in ($data -split \"`n\")) {",
    '  $l = $line.Trim()',
    "  if ($l -eq '') { continue }",
    '  $out = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($l), $entropy, $scope)',
    '  [Console]::Out.WriteLine([Convert]::ToBase64String($out))',
    '}',
  ].join('\n');
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(program, 'utf16le').toString('base64')],
    { input: ciphertexts.join('\n') + '\n', encoding: 'utf-8', windowsHide: true, timeout: 30000 }
  );
  if (result.error) throw new Error(`DPAPI decrypt failed: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`DPAPI decrypt failed (exit ${result.status})`);
  const lines = String(result.stdout).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length !== ciphertexts.length) throw new Error('DPAPI decrypt returned an unexpected number of values');
  return lines.map(b64 => Buffer.from(b64, 'base64').toString('utf-8'));
}

/** Read and decode the store for `storeId`; `{}` when it does not exist. */
export function loadStoredSecrets(homeDir, storeId, unprotect = dpapiUnprotect) {
  const file = storeFilePath(homeDir, storeId);
  if (!fs.existsSync(file)) return { file, exists: false, values: {} };
  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    throw new Error(`the secret store ${file} is not valid JSON`);
  }
  return { file, exists: true, values: decodeRecord(record, unprotect) };
}

function fail(message) {
  process.stderr.write(`[dev-suite secret-env] ${message}\n`);
  process.exit(1);
}

function main() {
  let args;
  try {
    args = parseLauncherArgs(process.argv.slice(2));
  } catch (error) {
    fail(error.message);
  }

  let loaded;
  try {
    loaded = loadStoredSecrets(os.homedir(), args.storeId);
  } catch (error) {
    fail(`could not read the project's secrets: ${error.message}`);
  }

  const { env, missing } = mergeSecretEnv(process.env, args.names, loaded.values);
  if (missing.length > 0) {
    fail(
      `missing secret(s) ${missing.join(', ')} for this project ` +
        `(${loaded.exists ? 'not in' : 'no store at'} ${loaded.file}). ` +
        'Re-enter them in the dev-suite dashboard, or run `dev-suite migrate-secrets <projectPath>` ' +
        'if they are still in an old MCP config.'
    );
  }

  const entry = path.resolve(args.entry);
  if (!fs.existsSync(entry)) fail(`server entry not found: ${entry}`);

  const child = spawn(process.execPath, [entry, ...args.rest], { stdio: 'inherit', env });
  const forward = signal => {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => forward(signal));
  child.on('error', error => fail(`could not start the server: ${error.message}`));
  child.on('exit', (code, signal) => {
    if (signal) process.exit(1);
    process.exit(code ?? 0);
  });
}

function invokedDirectly() {
  const invoked = process.argv[1];
  if (!invoked) return false;
  try {
    return fs.realpathSync(invoked) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) main();
