/**
 * Golden/behavioural tests for the Codex config.toml MCP writer.
 *
 * This writer does a text-level section merge (no TOML dependency), so the
 * risky behaviours are: producing valid TOML, dropping only dev-suite's own
 * server tables, and preserving everything else — the user's tables, their own
 * MCP servers, and their comments.
 */

import { describe, it, expect } from 'vitest';
import { writeCodexTomlMcp } from '../../../src/services/targets/writers/codex-toml.writer.js';
import type { McpServerEntry } from '../../../src/services/targets/target-adapter.js';

const SERVERS: Record<string, McpServerEntry> = {
  documentation: {
    command: 'node',
    args: ['/abs/project/.mcp-servers/documentation/dist/index.js'],
    env: { KB_BRANCH: 'main' },
  },
};

describe('writeCodexTomlMcp — fresh file', () => {
  it('renders an mcp_servers table with command, args and an env sub-table', () => {
    const out = writeCodexTomlMcp(SERVERS);
    expect(out).toBe(
      `[mcp_servers.documentation]
command = "node"
args = ["/abs/project/.mcp-servers/documentation/dist/index.js"]
[mcp_servers.documentation.env]
KB_BRANCH = "main"
`
    );
  });

  it('omits the env sub-table when there is no env', () => {
    const out = writeCodexTomlMcp({ 'skill-loader': { command: 'node', args: ['/abs/x.js'], env: {} } });
    expect(out).toContain('[mcp_servers.skill-loader]');
    expect(out).not.toContain('.env]');
  });

  it('produces empty output when nothing is installed', () => {
    expect(writeCodexTomlMcp({})).toBe('');
  });
});

describe('writeCodexTomlMcp — merging an existing config.toml', () => {
  it("preserves the user's other tables, servers and comments", () => {
    const existing = `# My Codex config
model = "gpt-5-codex"

[mcp_servers.user-own]
command = "python"
args = ["server.py"]

[some_other_table]
key = "value"
`;

    const out = writeCodexTomlMcp(SERVERS, { existing });

    // User content survives, verbatim.
    expect(out).toContain('# My Codex config');
    expect(out).toContain('model = "gpt-5-codex"');
    expect(out).toContain('[mcp_servers.user-own]');
    expect(out).toContain('command = "python"');
    expect(out).toContain('[some_other_table]');
    expect(out).toContain('key = "value"');
    // ...and ours is appended.
    expect(out).toContain('[mcp_servers.documentation]');
  });

  it('replaces a stale copy of a server it manages, rather than duplicating it', () => {
    const existing = `[mcp_servers.documentation]
command = "node"
args = ["OLD"]
[mcp_servers.documentation.env]
KB_BRANCH = "old"
`;
    const out = writeCodexTomlMcp(SERVERS, { existing });

    // Exactly one documentation table, with the new args.
    expect(out.match(/\[mcp_servers\.documentation\]/g)).toHaveLength(1);
    expect(out).toContain('args = ["/abs/project/.mcp-servers/documentation/dist/index.js"]');
    expect(out).not.toContain('"OLD"');
    expect(out).not.toContain('KB_BRANCH = "old"');
  });

  it('drops a previously-managed server that is no longer installed, keeping the user\'s', () => {
    const existing = `[mcp_servers.documentation]
command = "node"
args = ["x"]

[mcp_servers.api-tester]
command = "node"
args = ["stale"]

[mcp_servers.user-own]
command = "python"
args = ["s.py"]
`;
    const out = writeCodexTomlMcp(SERVERS, {
      existing,
      previouslyManaged: ['documentation', 'api-tester'],
    });

    expect(out).not.toContain('api-tester');
    expect(out).toContain('[mcp_servers.user-own]'); // untouched
    expect(out.match(/\[mcp_servers\.documentation\]/g)).toHaveLength(1);
  });

  it('does not mistake an array-of-tables for one of its own sections', () => {
    const existing = `[[projects]]
name = "a"

[[projects]]
name = "b"
`;
    const out = writeCodexTomlMcp(SERVERS, { existing });
    expect(out.match(/\[\[projects\]\]/g)).toHaveLength(2);
  });
});

describe('writeCodexTomlMcp — escaping', () => {
  it('escapes backslashes and quotes in values (e.g. Windows paths)', () => {
    const out = writeCodexTomlMcp({
      srv: { command: 'C:\\Program Files\\node.exe', args: ['a"b'], env: {} },
    });
    expect(out).toContain('command = "C:\\\\Program Files\\\\node.exe"');
    expect(out).toContain('args = ["a\\"b"]');
  });
});

/**
 * Real-world config.toml files carry comments in every position, including on
 * the table header itself. The line classifier used to require the line to end
 * with `]`, so an annotated header was not a header at all:
 *
 *  - a user's `[mcp_servers.mine]  # my server` was absorbed into the section
 *    above it and deleted with it — silently, because the output was still
 *    valid TOML, and by default, because dev-suite appends its tables last;
 *  - an annotated *managed* header was not recognised as ours, so the merge
 *    appended a second copy of the table, which TOML forbids — Codex then
 *    loads none of the project config while the adapter logs success.
 */
describe('codex TOML merge: comment-annotated headers', () => {
  const server = { command: 'node', args: ['ds.js'], env: {} };

  it('keeps a user table whose header carries a trailing comment', () => {
    const existing = [
      '[mcp_servers.documentation]',
      'command = "node"',
      'args = ["old.js"]',
      '',
      '[mcp_servers.mine]  # my own server, do not touch',
      'command = "python"',
      'args = ["mine.py"]',
      '',
    ].join('\n');

    const out = writeCodexTomlMcp(
      { documentation: server },
      { existing, previouslyManaged: ['documentation'] }
    );

    expect(out).toContain('[mcp_servers.mine]  # my own server, do not touch');
    expect(out).toContain('args = ["mine.py"]');
    expect(out).toContain('[mcp_servers.documentation]');
    expect(out).not.toContain('old.js');
  });

  it('does not duplicate a managed table whose header carries a comment', () => {
    const existing = [
      '[mcp_servers.documentation]  # added by dev-suite',
      'command = "node"',
      'args = ["old.js"]',
      '',
    ].join('\n');

    const out = writeCodexTomlMcp(
      { documentation: server },
      { existing, previouslyManaged: ['documentation'] }
    );

    const occurrences = out.split('[mcp_servers.documentation]').length - 1;
    expect(occurrences).toBe(1);
    expect(out).toContain('args = ["ds.js"]');
    expect(out).not.toContain('old.js');
  });

  it('keeps an annotated foreign table when dropping a deselected managed one', () => {
    const existing = [
      'model = "o3"',
      '',
      '[mcp_servers.gone]',
      'command = "node"',
      '',
      '[tui]  # my theme block',
      'theme = "dark"',
      '',
    ].join('\n');

    const out = writeCodexTomlMcp({}, { existing, previouslyManaged: ['gone'] });

    expect(out).toContain('model = "o3"');
    expect(out).toContain('[tui]  # my theme block');
    expect(out).toContain('theme = "dark"');
    expect(out).not.toContain('mcp_servers.gone');
  });

  it('does not mistake a bracketed value for a table header', () => {
    const existing = [
      '[tui]',
      'note = "see [docs] for details"',
      '',
    ].join('\n');

    const out = writeCodexTomlMcp({ documentation: server }, { existing });

    expect(out).toContain('note = "see [docs] for details"');
    expect(out).toContain('[mcp_servers.documentation]');
  });
});

/**
 * Portability. Codex has no string interpolation, but `env_vars` forwards a
 * variable from the launching environment by name — which is strictly better
 * for this: the credential is named, never written. `.codex/config.toml` is the
 * assistant's whole project configuration and teams commit it on purpose, so a
 * literal there is the worst case of all.
 */
describe('writeCodexTomlMcp — portable output', () => {
  const PORTABLE: Record<string, McpServerEntry> = {
    'database-query': {
      command: 'node',
      args: ['/abs/project/.mcp-servers/database-query/dist/index.js'],
      env: { DATABASE_URL: 'postgres://u:pw@h/db', DB_POOL_SIZE: '5' },
      entryRelPath: '.mcp-servers/database-query/dist/index.js',
      secretEnvNames: ['DATABASE_URL'],
    },
  };

  it('forwards the secret by name and keeps non-secret config in the env table', () => {
    const out = writeCodexTomlMcp(PORTABLE);
    expect(out).toBe(
      `[mcp_servers.database-query]
command = "node"
args = [".mcp-servers/database-query/dist/index.js"]
env_vars = ["DATABASE_URL"]
[mcp_servers.database-query.env]
DB_POOL_SIZE = "5"
`
    );
    expect(out).not.toContain('postgres://');
  });

  it('emits no env_vars and no env table when the server has neither', () => {
    const out = writeCodexTomlMcp({
      'skill-loader': {
        command: 'node',
        args: ['/abs/project/.mcp-servers/skill-loader/dist/index.js'],
        env: {},
        entryRelPath: '.mcp-servers/skill-loader/dist/index.js',
        secretEnvNames: [],
      },
    });
    expect(out).not.toContain('env_vars');
    expect(out).not.toContain('.env]');
  });
});

describe('writeCodexTomlMcp — secret-env launcher', () => {
  it('starts the server through the launcher, with neither env_vars nor the literal', () => {
    const out = writeCodexTomlMcp({
      'database-query': {
        command: 'node',
        args: ['/abs/project/.mcp-servers/database-query/dist/index.js'],
        env: { DATABASE_URL: 'postgres://u:pw@h/db', DB_POOL_SIZE: '5' },
        entryRelPath: '.mcp-servers/database-query/dist/index.js',
        secretEnvNames: ['DATABASE_URL'],
        secretLauncher: {
          storeId: 'project-0123456789abcdef',
          relPath: '.mcp-servers/secret-env-launch.mjs',
          absPath: '/abs/project/.mcp-servers/secret-env-launch.mjs',
        },
      },
    });
    expect(out).toBe(
      `[mcp_servers.database-query]
command = "node"
args = [".mcp-servers/secret-env-launch.mjs", "project-0123456789abcdef", "DATABASE_URL", ".mcp-servers/database-query/dist/index.js"]
[mcp_servers.database-query.env]
DB_POOL_SIZE = "5"
`
    );
    expect(out).not.toContain('postgres://');
    expect(out).not.toContain('env_vars');
  });
});
