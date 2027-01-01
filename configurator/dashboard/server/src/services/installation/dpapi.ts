// SPDX-License-Identifier: MIT
/**
 * Windows DPAPI (CurrentUser scope) for the secret env store.
 *
 * `ProtectedData.Protect` binds a ciphertext to the logged-in Windows account:
 * another account on the machine, or the same file copied to another machine,
 * cannot decrypt it. That is the protection a POSIX 0600 mode gives on Linux and
 * macOS, which NTFS cannot express through `fs.chmod`.
 *
 * There is no DPAPI binding in Node and dev-suite ships no native add-on, so the
 * .NET API is reached through `powershell.exe`, which every supported Windows
 * has. The contract that keeps the secret off every log and process listing:
 *  - the script is constant and carries no data, so it may sit in argv
 *    (`-EncodedCommand`);
 *  - the values travel on **stdin**, one base64 line each, and come back on
 *    stdout the same way — base64 on both sides so no console code page can
 *    mangle a non-ASCII password;
 *  - nothing here logs, and an error message never includes stdin or stdout.
 *
 * `templates/mcp-secret-env/launch.mjs` carries a copy of the decrypt half (it
 * runs inside a target project, with no access to this module); the roundtrip
 * test in tests/installation/secret-env-launcher.test.ts keeps the two in step.
 */

import { spawnSync } from 'node:child_process';

/**
 * Optional entropy mixed into every ciphertext. Not a secret — it only means a
 * blob is useless to an unrelated program that calls `Unprotect` with none.
 */
export const DPAPI_ENTROPY = 'dev-suite/mcp-secret-env/v1';

/** Marker stored on an encrypted record (`"enc": "dpapi"`). */
export const DPAPI_MARKER = 'dpapi';

const TIMEOUT_MS = 30_000;

/** The PowerShell program. `$mode` is substituted with a fixed literal, never data. */
function script(mode: 'Protect' | 'Unprotect'): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    `$entropy = [Text.Encoding]::UTF8.GetBytes('${DPAPI_ENTROPY}')`,
    '$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser',
    '$data = [Console]::In.ReadToEnd()',
    "foreach ($line in ($data -split \"`n\")) {",
    '  $l = $line.Trim()',
    "  if ($l -eq '') { continue }",
    '  $in = [Convert]::FromBase64String($l)',
    `  $out = [Security.Cryptography.ProtectedData]::${mode}($in, $entropy, $scope)`,
    '  [Console]::Out.WriteLine([Convert]::ToBase64String($out))',
    '}',
  ].join('\n');
}

/** `-EncodedCommand` wants UTF-16LE base64. */
function encodeCommand(source: string): string {
  return Buffer.from(source, 'utf16le').toString('base64');
}

/** Run one batch through DPAPI. Inputs and outputs are base64 strings. */
function runBatch(mode: 'Protect' | 'Unprotect', base64Inputs: string[]): string[] {
  if (base64Inputs.length === 0) return [];
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodeCommand(script(mode))],
    {
      input: base64Inputs.join('\n') + '\n',
      encoding: 'utf-8',
      windowsHide: true,
      timeout: TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    }
  );

  if (result.error) {
    // The spawn error names the binary, not the data.
    throw new Error(`DPAPI ${mode} failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    // stderr from a .NET exception is a type name and a message about the
    // blob ("The data is invalid"), never the plaintext — but it is trimmed to
    // its first line anyway so a future script change cannot widen it.
    const firstLine = String(result.stderr ?? '').split(/\r?\n/).find(l => l.trim()) ?? '';
    throw new Error(`DPAPI ${mode} failed (exit ${result.status}): ${firstLine.slice(0, 200)}`);
  }

  const lines = String(result.stdout ?? '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.length > 0);
  if (lines.length !== base64Inputs.length) {
    throw new Error(`DPAPI ${mode} returned ${lines.length} values for ${base64Inputs.length} inputs`);
  }
  return lines;
}

/** Encrypt each UTF-8 string; returns base64 ciphertexts in the same order. */
export function dpapiProtect(plaintexts: string[]): string[] {
  return runBatch(
    'Protect',
    plaintexts.map(p => Buffer.from(p, 'utf-8').toString('base64'))
  );
}

/** Decrypt base64 ciphertexts produced by {@link dpapiProtect}. */
export function dpapiUnprotect(ciphertexts: string[]): string[] {
  return runBatch('Unprotect', ciphertexts).map(b64 => Buffer.from(b64, 'base64').toString('utf-8'));
}

/** How the store encrypts a record's values. `null` means plaintext (0600). */
export interface SecretCipher {
  /** Written to the record as `enc`. */
  readonly id: string;
  protect(plaintexts: string[]): string[];
  unprotect(ciphertexts: string[]): string[];
}

export const dpapiCipher: SecretCipher = {
  id: DPAPI_MARKER,
  protect: dpapiProtect,
  unprotect: dpapiUnprotect,
};

/** The cipher this platform uses by default: DPAPI on Windows, none elsewhere. */
export function defaultSecretCipher(platform: NodeJS.Platform = process.platform): SecretCipher | null {
  return platform === 'win32' ? dpapiCipher : null;
}
