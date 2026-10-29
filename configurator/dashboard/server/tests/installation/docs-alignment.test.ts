/**
 * Installed configuration follows the Claude Code documentation.
 *
 * Each block pins one audit finding against a real install:
 *  - skill directory name == frontmatter name == the name the agent preloads,
 *    including projects installed by releases that wrote untracked flat copies
 *    or the nested `<category>/<name>` layout Claude Code never discovers;
 *  - agents reference only MCP servers the project has;
 *  - the manifest records the running version;
 *  - settings.json is merged ($schema, secret-file deny rules), and an
 *    unparseable one is backed up and left alone instead of replaced.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { InstallationService } from '../../src/services/installation.service.js';
import { HooksService } from '../../src/services/hooks.service.js';
import { toInstalledAgentContent } from '../../src/services/installation/file-operations.js';
import { DEV_SUITE_VERSION } from '../../src/utils/dev-suite-version.js';
import { SECRET_DENY_RULES, CLAUDE_SETTINGS_SCHEMA } from '../../src/services/targets/adapters/claude-code.adapter.js';
import {
  createTempDir,
  cleanupTempDir,
  createMockDevSuiteDir,
  createMockProject,
} from '../test-utils.js';

const RN_DESCRIPTION = 'React Native mobile patterns, navigation and native modules.';
const RN_SKILL = `---\nname: react-native\ndescription: ${RN_DESCRIPTION}\n---\n\n# React Native\n\nBody.\n`;
/** A catalog skill no test agent uses, with a multi-line block description. */
const GO_SKILL = '---\nname: go\ndescription: |\n  Go idioms, modules\n  and concurrency.\n---\n\n# Go\n';

describe('installed configuration matches the Claude Code docs', () => {
  let svc: InstallationService;
  let devSuiteDir: string;
  let projectDir: string;

  const proj = (rel: string) => path.join(projectDir, ...rel.split('/'));
  const writeProj = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(proj(rel)), { recursive: true });
    fs.writeFileSync(proj(rel), body);
  };
  const read = (rel: string) => fs.readFileSync(proj(rel), 'utf-8');

  beforeEach(() => {
    devSuiteDir = createTempDir('align-devsuite-');
    projectDir = createTempDir('align-project-');
    createMockDevSuiteDir(devSuiteDir);
    createMockProject(projectDir, { packageJson: { name: 'p' }, hasGit: true });

    // A catalog skill whose frontmatter name differs from its flattened dir.
    fs.mkdirSync(path.join(devSuiteDir, 'skills', 'mobile', 'react-native'), { recursive: true });
    fs.writeFileSync(path.join(devSuiteDir, 'skills', 'mobile', 'react-native', 'SKILL.md'), RN_SKILL);
    fs.mkdirSync(path.join(devSuiteDir, 'skills', 'languages', 'go'), { recursive: true });
    fs.writeFileSync(path.join(devSuiteDir, 'skills', 'languages', 'go', 'SKILL.md'), GO_SKILL);
    fs.mkdirSync(path.join(devSuiteDir, 'agents', 'mobile'), { recursive: true });
    fs.writeFileSync(
      path.join(devSuiteDir, 'agents', 'mobile', 'rn-expert.md'),
      [
        '---',
        'name: rn-expert',
        'description: React Native expert',
        'allowed-tools: Read, Edit, mcp__documentation__*, mcp__github__*',
        'skills:',
        '  - mobile/react-native',
        'mcp_servers:',
        '  - documentation',
        '  - github',
        '---',
        '',
        '# RN',
        '',
      ].join('\n')
    );

    svc = new InstallationService();
    process.env.DEV_SUITE_DIR = devSuiteDir;
  });

  afterEach(() => {
    cleanupTempDir(devSuiteDir);
    cleanupTempDir(projectDir);
    delete process.env.DEV_SUITE_DIR;
  });

  const install = (extra: Record<string, unknown> = {}) =>
    svc.install({
      projectPath: projectDir,
      agents: ['rn-expert'],
      mcpServers: ['documentation'],
      envVars: {},
      skillLoadingMode: 'eager',
      ...extra,
    });

  const agentSkills = () =>
    [...read('.claude/agents/rn-expert.md').matchAll(/^ {2}- (.+)$/gm)].map(m => m[1]);

  describe('skill directory name == frontmatter name == agent reference', () => {
    it('adopts an untracked flat copy from an older install, after backing it up', async () => {
      // Old releases copied byte-for-byte, so the name still says react-native.
      writeProj('.claude/skills/mobile-react-native/SKILL.md', RN_SKILL);

      await install();

      expect(read('.claude/skills/mobile-react-native/SKILL.md')).toMatch(/^name: mobile-react-native$/m);
      expect(fs.existsSync(proj('.claude/skills/mobile-react-native/.dev-suite-owned'))).toBe(true);
      expect(fs.existsSync(proj('.dev-suite-backup/legacy-skills/.claude/skills/mobile-react-native/SKILL.md'))).toBe(true);
      expect(agentSkills()).toContain('mobile-react-native');

      const manifest = JSON.parse(read('.dev-suite-manifest.json'));
      expect(manifest.files.map((f: { path: string }) => f.path)).toContain('.claude/skills/mobile-react-native');
    });

    it('removes an orphaned untracked dev-suite copy no agent uses any more', async () => {
      writeProj('.claude/skills/languages-go/SKILL.md', GO_SKILL);

      await install();

      expect(fs.existsSync(proj('.claude/skills/languages-go'))).toBe(false);
    });

    it('never touches a hand-written skill in the way, and installs ours beside it', async () => {
      const mine = '---\nname: my-rn\ndescription: My own notes.\n---\nMine.\n';
      writeProj('.claude/skills/mobile-react-native/SKILL.md', mine);

      await install();

      expect(read('.claude/skills/mobile-react-native/SKILL.md')).toBe(mine);
      const ref = agentSkills().find(s => s.startsWith('mobile-react-native-'));
      expect(ref).toBeDefined();
      expect(read(`.claude/skills/${ref}/SKILL.md`)).toMatch(new RegExp(`^name: ${ref}$`, 'm'));
    });

    it('migrates the nested <category>/<name> layout to flat, keeping hand-written skills', async () => {
      // Claude Code does not discover nested skill directories at all.
      writeProj('.claude/skills/mobile/react-native/SKILL.md', RN_SKILL);
      writeProj('.claude/skills/mobile/my-notes/SKILL.md', '---\nname: my-notes\ndescription: mine\n---\n');
      writeProj('.claude/skills/languages/go/SKILL.md', GO_SKILL);

      await install();

      expect(fs.existsSync(proj('.claude/skills/mobile/react-native'))).toBe(false);
      expect(fs.existsSync(proj('.claude/skills/mobile/my-notes/SKILL.md'))).toBe(true);
      expect(fs.existsSync(proj('.claude/skills/languages'))).toBe(false);
      expect(fs.existsSync(proj('.dev-suite-backup/legacy-skills/.claude/skills/mobile/react-native/SKILL.md'))).toBe(true);
      expect(read('.claude/skills/mobile-react-native/SKILL.md')).toMatch(/^name: mobile-react-native$/m);
      expect(agentSkills()).toContain('mobile-react-native');
    });
  });

  it('lists only MCP servers the project installed in the agent file', async () => {
    await install();

    const agent = read('.claude/agents/rn-expert.md');
    expect(agent).toMatch(/^mcpServers:\n {2}- documentation$/m);
    expect(agent).not.toContain('github');
    expect(agent).toMatch(/^tools: .*mcp__documentation__\*/m);
  });

  it('never empties a restrictive tools list while filtering', () => {
    const out = toInstalledAgentContent(
      '---\nname: x\ndescription: d\nallowed-tools: mcp__github__*\n---\nBody\n',
      { installedSkillFlatNames: [], installedMcpServers: [] }
    );
    expect(out).toMatch(/^tools: mcp__github__\*$/m);
  });

  it('records the running dev-suite version in the manifest', async () => {
    await install();
    expect(JSON.parse(read('.dev-suite-manifest.json')).version).toBe(DEV_SUITE_VERSION);
  });

  describe('.claude/settings.json', () => {
    it('adds $schema and the secret-file deny rules without touching user entries', async () => {
      writeProj('.claude/settings.json', JSON.stringify({
        permissions: { allow: ['Bash(npm test)'], deny: ['Bash(rm -rf *)', 'Read(./.env)'] },
        hooks: { Stop: [] },
      }));

      await install();

      const s = JSON.parse(read('.claude/settings.json'));
      expect(s.$schema).toBe(CLAUDE_SETTINGS_SCHEMA);
      expect(s.permissions.allow).toEqual(['Bash(npm test)']);
      expect(s.permissions.deny[0]).toBe('Bash(rm -rf *)');
      for (const rule of SECRET_DENY_RULES) expect(s.permissions.deny).toContain(rule);
      expect(s.permissions.deny.filter((r: string) => r === 'Read(./.env)')).toHaveLength(1);
      // `.env.example` must stay readable.
      expect(s.permissions.deny).not.toContain('Read(./.env.*)');
      expect(s.hooks).toEqual({ Stop: [] });
    });

    it('backs up an unparseable file and leaves it exactly as it was', async () => {
      const broken = '{ "hooks": { "Stop": [ ] }, // trailing comment\n';
      writeProj('.claude/settings.json', broken);

      const result = await install();

      expect(read('.claude/settings.json')).toBe(broken);
      const backups = fs.readdirSync(proj('.dev-suite-backup/invalid-settings'));
      expect(backups).toHaveLength(1);
      expect(fs.readFileSync(path.join(proj('.dev-suite-backup/invalid-settings'), backups[0]!, '.claude', 'settings.json'), 'utf-8')).toBe(broken);
      const skipped = (result as { skipped?: Array<{ capability: string }> }).skipped ?? [];
      expect(skipped.some(s => s.capability === 'settings')).toBe(true);
    });
  });

  it('accepts the documented project-dir token in a hook command and nothing else with $', () => {
    const hooks = new HooksService();
    const ok = hooks.addClaudeHook(projectDir, {
      event: 'PostToolUse',
      matcher: 'Write',
      commands: ['node "$CLAUDE_PROJECT_DIR"/.claude/hooks/x.mjs'],
    } as never);
    expect(ok.success).toBe(true);
    expect(() => hooks.addClaudeHook(projectDir, {
      event: 'PostToolUse',
      matcher: 'Write',
      commands: ['echo $HOME'],
    } as never)).toThrow();
  });
});
