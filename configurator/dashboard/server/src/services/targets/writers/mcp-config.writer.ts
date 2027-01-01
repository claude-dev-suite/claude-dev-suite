// SPDX-License-Identifier: MIT
/**
 * MCP configuration writers.
 *
 * MCP is the primitive that diverges most across assistants — different file,
 * different top-level key, different entry shape, sometimes two incompatible
 * shapes for the *same* vendor. See docs/ASSISTANT-FORMAT-REFERENCE.md section
 * 2.5, which is normative.
 *
 * | Surface           | File                  | Key          | `type`     |
 * |-------------------|-----------------------|--------------|------------|
 * | Claude Code       | `.mcp.json`           | `mcpServers` | omitted    |
 * | Copilot (VS Code) | `.vscode/mcp.json`    | `servers`    | `"stdio"`  |
 * | Copilot (CLI)     | `.github/mcp.json`    | `mcpServers` | `"local"`  |
 * | Cursor            | `.cursor/mcp.json`    | `mcpServers` | `"stdio"`  |
 * | Kimi Code         | `.kimi-code/mcp.json` | `mcpServers` | omitted    |
 *
 * **Merge, don't clobber.** Unlike `.mcp.json`, which dev-suite has always
 * owned outright, these files usually already contain the user's own servers.
 * Every writer preserves entries it does not manage.
 *
 * **Portability.** These files are committed, so an absolute path is not merely
 * inelegant — it is wrong on every machine but the one that generated it. Each
 * writer therefore renders the bundle path with its own confirmed project-root
 * token, and a secret env value as a reference to the ambient variable rather
 * than a literal:
 *
 * | Surface           | Root token                | Secret reference |
 * |-------------------|---------------------------|------------------|
 * | Claude Code       | `${CLAUDE_PROJECT_DIR:-.}`| `${VAR}`         |
 * | Cursor            | `${workspaceFolder}`      | `${env:VAR}`     |
 * | Copilot (VS Code) | `${workspaceFolder}`      | — (literal)      |
 * | Copilot (CLI)     | — (project-relative)      | — (literal)      |
 * | Kimi Code         | — (project-relative)      | — (literal)      |
 *
 * Every token above is CONFIRMED in docs/ASSISTANT-FORMAT-REFERENCE.md. Where a
 * surface has none, the path is left project-relative: still not guaranteed,
 * but a clone can resolve it where an absolute foreign path never can. Where a
 * surface has no confirmed env indirection — `${env:VAR}` in `.vscode/mcp.json`
 * is Part 5 item 1, and deliberately not used — the literal stays, and
 * `installation/gitignore.ts` keeps ignoring that one file, because it scans the
 * bytes actually on disk. So a project loses committability only on the
 * surfaces that genuinely cannot express the indirection, and only when a
 * secret is in play.
 *
 * **Secret-env launcher (preferred).** The reference column above is only the
 * fallback now. A reference is expanded from the assistant's own environment,
 * so one machine-wide `DATABASE_URL` would have to serve every project that
 * uses the name. When the entry carries `secretLauncher` (the launcher file is
 * on disk), every writer instead emits
 * `node <root>/.mcp-servers/secret-env-launch.mjs <storeId> <NAMES> <entry>`
 * and omits the secret keys from `env`: the launcher decrypts this project's
 * values from `~/.dev-suite/env/<storeId>.json` at start-up. This needs no
 * interpolation feature at all — it is an ordinary stdio `command`/`args` — so
 * it applies to every surface, including the ones that had no indirection.
 */

import type { McpServerEntry } from '../target-adapter.js';

/** Raised when an existing config file cannot be parsed. */
export class McpConfigParseError extends Error {
  constructor(
    readonly file: string,
    readonly cause: unknown
  ) {
    super(`Existing MCP config at ${file} is not valid JSON`);
    this.name = 'McpConfigParseError';
  }
}

export interface McpMergeOptions {
  /**
   * Current file content, when the file already exists. Entries dev-suite does
   * not manage are carried over untouched.
   */
  existing?: string | null;
  /**
   * Server names dev-suite wrote on a previous install. Any that are no longer
   * in the install set are removed, so deselecting a server actually removes
   * it. Without this, stale entries accumulate.
   */
  previouslyManaged?: readonly string[];
  /** Path used in error messages only. */
  file?: string;
  /**
   * Keep foreign machine-local entries (e.g. `uv run` or an absolute script
   * path outside `.mcp-servers/`) even if a stale manifest lists their name.
   * Used by the Kimi writer so a PC-only entry is never silently deleted on
   * sync; it is still left verbatim rather than rewritten or disabled.
   */
  protectForeignLocalEntries?: boolean;
}

type JsonObject = Record<string, unknown>;

/**
 * Strip a UTF-8 BOM before parsing.
 *
 * `JSON.parse` rejects U+FEFF, so a BOM made every merge refuse the file with
 * "not valid JSON" — and that is the Windows default (PowerShell `Out-File`,
 * Notepad's "UTF-8 with BOM"), on a product that ships a Windows desktop app.
 * It failed safe but told the user something untrue, and re-running never
 * helped. Not re-emitted: dev-suite writes plain UTF-8.
 */
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Merge dev-suite's servers into whatever the file already contains.
 *
 * @throws {McpConfigParseError} when existing content is present but unparseable —
 * the caller must decide whether to back it up and overwrite, or skip and report.
 * Silently discarding a user's config is never the right default.
 */
function parseExistingRoot(
  key: string,
  opts: McpMergeOptions
): { root: JsonObject; existingServers: Record<string, unknown> } {
  let root: JsonObject = {};

  if (opts.existing && opts.existing.trim().length > 0) {
    try {
      const parsed = JSON.parse(stripBom(opts.existing));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        // Valid JSON of the wrong shape used to fall through to `{}`, quietly
        // discarding the file — the one JSON path that lost data without
        // throwing, so the adapters' skip-and-report branch never fired.
        throw new McpConfigParseError(
          opts.file ?? key,
          new Error('root is not a JSON object')
        );
      }
      root = parsed as JsonObject;
    } catch (e) {
      if (e instanceof McpConfigParseError) throw e;
      throw new McpConfigParseError(opts.file ?? key, e);
    }
  }

  const existingUnderKey = root[key];
  if (
    existingUnderKey !== undefined &&
    (typeof existingUnderKey !== 'object' || existingUnderKey === null || Array.isArray(existingUnderKey))
  ) {
    // Same reasoning: `{"servers": [...]}` silently lost the array.
    throw new McpConfigParseError(
      opts.file ?? key,
      new Error(`"${key}" is present but is not an object`)
    );
  }
  return {
    root,
    existingServers: existingUnderKey ? { ...(existingUnderKey as JsonObject) } : {},
  };
}

function isMachineAbsolutePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || (value.startsWith('/') && !value.startsWith('//'));
}

/**
 * Whether an on-disk MCP entry is a machine-local launch (e.g. `uv run` or a
 * script under `C:/...`) that cannot be a dev-suite bundle in `.mcp-servers/`.
 * Relative legacy paths such as `ds.js` are NOT classified here, so genuine
 * dev-suite entries recorded by old manifests are still cleaned up.
 */
export function isForeignLocalOnlyEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const obj = entry as Record<string, unknown>;
  if (typeof obj.url === 'string') return false;
  const command = typeof obj.command === 'string' ? obj.command.toLowerCase() : '';
  const bin = command.split(/[\\/]/).pop() ?? '';
  const args = Array.isArray(obj.args)
    ? obj.args.filter((a): a is string => typeof a === 'string')
    : [];
  if (bin === 'uv' || bin === 'uv.exe') return true;
  if (
    (bin === 'python' || bin === 'python3' || bin === 'python.exe' || /^python3\.\d+$/.test(bin)) &&
    args.some(a => a.endsWith('.py'))
  ) {
    return true;
  }
  return args.some(
    a => isMachineAbsolutePath(a) && !a.split('\\').join('/').includes('.mcp-servers/')
  );
}

/**
 * Non-mutating portability check for a committed `.kimi-code/mcp.json`.
 * Reports entries that will fail on a Linux container because they invoke
 * `uv run` or a machine-specific absolute path; never rewrites user entries.
 */
export function findNonPortableKimiEntries(
  configText: string
): Array<{ name: string; reasons: string[] }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(configText));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const map = (parsed as JsonObject).mcpServers;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return [];
  const findings: Array<{ name: string; reasons: string[] }> = [];
  for (const [name, entry] of Object.entries(map as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const reasons: string[] = [];
    const command = typeof obj.command === 'string' ? obj.command.toLowerCase() : '';
    const args = Array.isArray(obj.args)
      ? obj.args.filter((a): a is string => typeof a === 'string')
      : [];
    if (command === 'uv' || command.endsWith('/uv') || command.endsWith('\\uv')) {
      reasons.push('launches via uv (uv run downloads Python at runtime and fails in offline/restricted instances)');
    }
    for (const arg of args) {
      if (isMachineAbsolutePath(arg) && !arg.split('\\').join('/').includes('.mcp-servers/')) {
        reasons.push(`machine-specific absolute path argument: ${arg}`);
      }
    }
    if (isForeignLocalOnlyEntry(entry) || reasons.length > 0) {
      findings.push({ name, reasons: reasons.length ? reasons : ['machine-local command'] });
    }
  }
  return findings;
}

function mergeUnderKey(
  key: string,
  ours: Record<string, unknown>,
  opts: McpMergeOptions
): string {
  const { root, existingServers } = parseExistingRoot(key, opts);

  // Drop entries we used to manage but no longer install; leave foreign ones.
  for (const stale of opts.previouslyManaged ?? []) {
    if (stale in ours) continue;
    if (opts.protectForeignLocalEntries && isForeignLocalOnlyEntry(existingServers[stale])) continue;
    delete existingServers[stale];
  }

  root[key] = { ...existingServers, ...ours };

  return JSON.stringify(root, null, 2);
}

/**
 * Rewrite the bundle argument into a form another machine can resolve.
 *
 * `entry.args` holds the absolute path, which is what a locally-generated
 * config wants; `entry.entryRelPath` is the project-relative twin. Only the
 * argument that *is* that entry point is touched — a server with extra flags
 * keeps them, and an entry dev-suite did not install (no `entryRelPath`) is
 * passed through untouched.
 */
export function portableArgs(entry: McpServerEntry, projectRootToken?: string): string[] {
  const rel = entry.entryRelPath;
  if (!rel) return entry.args;

  const rendered = projectRootToken ? `${projectRootToken}/${rel}` : rel;
  return entry.args.map(arg => {
    // The manifest and this comparison are POSIX; the resolved path is not, on
    // Windows. Normalise before matching or the entry is never recognised and
    // every Windows install keeps emitting an absolute path.
    const normalised = arg.split('\\').join('/').toLowerCase();
    const target = rel.toLowerCase();
    return normalised === target || normalised.endsWith(`/${target}`) ? rendered : arg;
  });
}

/**
 * Replace the values of `secret: true` env vars with a reference the assistant
 * expands from the ambient environment at launch.
 *
 * Non-secret values are left verbatim on purpose: `KB_REPO_BRANCH` or a cache
 * TTL is configuration a team wants to share, and turning it into a reference
 * would force every developer to set it by hand to get the documented default.
 * Without a `renderRef` the values are returned unchanged.
 */
export function portableEnv(
  entry: McpServerEntry,
  renderRef?: (name: string) => string
): Record<string, string> {
  const secrets = entry.secretEnvNames;
  if (!renderRef || !secrets || secrets.length === 0) return entry.env;

  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(entry.env)) {
    out[name] = secrets.includes(name) ? renderRef(name) : value;
  }
  return out;
}

/** Whether this entry is started through the secret-env launcher. */
export function usesSecretLauncher(entry: McpServerEntry): boolean {
  return Boolean(entry.secretLauncher) && (entry.secretEnvNames?.length ?? 0) > 0;
}

/**
 * The `args` + `env` an entry is written with.
 *
 * With the launcher: `[launcher, storeId, NAMES, ...serverArgs]` and an `env`
 * without any secret key. Without it: the portable args, and `env` with each
 * secret rendered by `renderRef` (or left literal when there is none).
 */
export function launchSpec(
  entry: McpServerEntry,
  projectRootToken?: string,
  renderRef?: (name: string) => string
): { args: string[]; env: Record<string, string>; launcher: boolean } {
  const launcher = entry.secretLauncher;
  if (launcher && usesSecretLauncher(entry)) {
    const secrets = entry.secretEnvNames as string[];
    const launcherPath = launcher.relPath
      ? projectRootToken
        ? `${projectRootToken}/${launcher.relPath}`
        : launcher.relPath
      : launcher.absPath;
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(entry.env)) {
      if (!secrets.includes(name)) env[name] = value;
    }
    return {
      args: [launcherPath, launcher.storeId, secrets.join(','), ...portableArgs(entry, projectRootToken)],
      env,
      launcher: true,
    };
  }
  return { args: portableArgs(entry, projectRootToken), env: portableEnv(entry, renderRef), launcher: false };
}

/** Claude Code — `.mcp.json`. Entry shape is passed through unchanged. */
export function writeClaudeCodeMcpConfig(
  servers: Record<string, McpServerEntry>,
  opts: McpMergeOptions = {}
): string {
  const converted: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(servers)) {
    // `${CLAUDE_PROJECT_DIR}` is set in the *server's* environment, not in
    // Claude Code's own, so a project-scoped `.mcp.json` needs the `:-.`
    // default for the expansion to resolve at all. It falls back to the
    // directory `claude` was launched from, which is the project root in the
    // normal case.
    const { args, env } = launchSpec(entry, '${CLAUDE_PROJECT_DIR:-.}', varName => '${' + varName + '}');
    // `env` is emitted even when empty: that is what this writer has always
    // produced, and an install that only gained a portable path should not also
    // rewrite every entry's shape.
    converted[name] = {
      command: entry.command,
      args,
      env,
    };
  }
  return mergeUnderKey('mcpServers', converted, opts);
}

/**
 * Copilot on the VS Code surface — `.vscode/mcp.json`.
 *
 * Top-level key is `servers`, not `mcpServers`, and `type` is required with
 * `"stdio"` as its only valid value for a local server. Reusing Claude's shape
 * here produces a file that parses and registers nothing.
 */
export function writeVsCodeMcpConfig(
  servers: Record<string, McpServerEntry>,
  opts: McpMergeOptions = {}
): string {
  const converted: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(servers)) {
    // `${workspaceFolder}` is confirmed here; `${env:VAR}` is not (Part 5 item
    // 1), so a secret stays a literal and this one file keeps being gitignored.
    // With the launcher the secret is not in the file at all.
    const { args, env } = launchSpec(entry, '${workspaceFolder}');
    converted[name] = {
      type: 'stdio',
      command: entry.command,
      args,
      ...(Object.keys(env).length > 0 ? { env } : {}),
    };
  }
  return mergeUnderKey('servers', converted, opts);
}

/**
 * Copilot on the CLI surface — `.github/mcp.json`.
 *
 * The CLI uses `type: "local"` and a `tools` allowlist, and disagrees with the
 * VS Code surface on both the key and the type value, so one file cannot serve
 * both.
 *
 * We write `.github/mcp.json` rather than `.mcp.json` even though the CLI reads
 * both: `.mcp.json` is Claude Code's file, and writing a Copilot-shaped entry
 * into it would either break Claude Code or depend on both tools tolerating the
 * other's fields. Separate files keep the targets independent, which is what
 * makes multiple assistants able to share one project.
 *
 * `tools: ['*']` mirrors dev-suite's Claude Code behaviour, where an installed
 * server's tools are all available.
 */
export function writeCopilotCliMcpConfig(
  servers: Record<string, McpServerEntry>,
  opts: McpMergeOptions = {}
): string {
  const converted: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(servers)) {
    const spec = launchSpec(entry);
    converted[name] = {
      type: 'local',
      command: entry.command,
      // No interpolation token is documented for this surface, so the path is
      // left project-relative rather than absolute: unverified, but resolvable
      // from a clone, which an absolute foreign path never is.
      args: spec.args,
      ...(Object.keys(spec.env).length > 0 ? { env: spec.env } : {}),
      tools: ['*'],
    };
  }
  return mergeUnderKey('mcpServers', converted, opts);
}

/**
 * Cursor — `.cursor/mcp.json`.
 *
 * Nearly Claude-compatible: same `mcpServers` key, but `type: "stdio"` is
 * documented as part of the entry shape.
 */
export function writeCursorMcpConfig(
  servers: Record<string, McpServerEntry>,
  opts: McpMergeOptions = {}
): string {
  const converted: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(servers)) {
    // Cursor documents both tokens, so this surface is fully committable: the
    // path resolves per-checkout and the credential never leaves the machine.
    const { args, env } = launchSpec(entry, '${workspaceFolder}', varName => '${env:' + varName + '}');
    converted[name] = {
      type: 'stdio',
      command: entry.command,
      args,
      ...(Object.keys(env).length > 0 ? { env } : {}),
    };
  }
  return mergeUnderKey('mcpServers', converted, opts);
}

/**
 * Kimi Code — `.kimi-code/mcp.json`.
 *
 * Same `mcpServers` key as Claude Code, and **no `type` discriminator**: the
 * presence of `command` is what makes an entry stdio (`url` would make it
 * HTTP/SSE). Adding `type: "stdio"` here would be inventing a field the docs
 * don't define, so it is deliberately omitted — see reference doc section 3.8.
 *
 * Kimi's own file, not Claude's: it reads only `.kimi-code/mcp.json` (project)
 * and `~/.kimi-code/mcp.json` (user), with the project entry winning. Empty
 * `env` is dropped rather than written as `{}`, matching the other writers.
 */
const KIMI_PRESERVED_FIELDS = [
  'enabled',
  'startupTimeoutMs',
  'toolTimeoutMs',
  'enabledTools',
  'disabledTools',
  'cwd',
] as const;

export function writeKimiMcpConfig(
  servers: Record<string, McpServerEntry>,
  opts: McpMergeOptions = {}
): string {
  const { existingServers } = parseExistingRoot('mcpServers', opts);
  const converted: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(servers)) {
    // As for the Copilot CLI surface: no documented token, so relative.
    const { args, env } = launchSpec(entry);
    const prior =
      existingServers[name] && typeof existingServers[name] === 'object' && !Array.isArray(existingServers[name])
        ? (existingServers[name] as JsonObject)
        : {};
    const preserved: JsonObject = {};
    for (const field of KIMI_PRESERVED_FIELDS) {
      if (prior[field] !== undefined) preserved[field] = prior[field];
    }
    if (entry.toolTimeoutMs !== undefined) preserved.toolTimeoutMs = entry.toolTimeoutMs;
    if (entry.startupTimeoutMs !== undefined) preserved.startupTimeoutMs = entry.startupTimeoutMs;
    converted[name] = {
      command: entry.command,
      args,
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...preserved,
    };
  }
  return mergeUnderKey('mcpServers', converted, { ...opts, protectForeignLocalEntries: true });
}
