/**
 * Slash-command installation.
 *
 * The installer never wrote `.claude/commands` while uninstall listed that
 * directory in its recursive `dirsToRemove` — so three docs promised commands a
 * wizard install never produced, and uninstall deleted a directory dev-suite had
 * not created, taking any user-authored command with it. These tests pin both
 * halves of the fix.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { InstallationService } from '../../src/services/installation.service.js';
import { projectCommandFiles } from '../../src/services/installation/commands.js';
import {
  createTempDir,
  cleanupTempDir,
  createMockDevSuiteDir,
  createMockProject,
} from '../test-utils.js';

describe('slash-command installation', () => {
  let svc: InstallationService;
  let devSuiteDir: string;
  let projectDir: string;

  const write = (rel: string, body: string) => {
    const full = path.join(devSuiteDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  };
  const exists = (rel: string) => fs.existsSync(path.join(projectDir, rel));
  const readJson = (rel: string) =>
    JSON.parse(fs.readFileSync(path.join(projectDir, rel), 'utf-8'));

  beforeEach(() => {
    devSuiteDir = createTempDir('cmd-devsuite-');
    projectDir = createTempDir('cmd-project-');
    createMockDevSuiteDir(devSuiteDir);
    createMockProject(projectDir, { packageJson: { name: 'test-project' }, hasGit: true });

    write('commands/docs.md', '---\nname: docs\n---\nFetch docs.\n');
    write('commands/show-config.md', '---\nname: show-config\n---\nShow config.\n');
    write('commands/README.md', '# Commands index\n');
    write('commands/release-promote.md', '---\nname: release-promote\n---\nMaintainer only.\n');

    svc = new InstallationService();
    process.env.DEV_SUITE_DIR = devSuiteDir;
  });

  afterEach(() => {
    cleanupTempDir(devSuiteDir);
    cleanupTempDir(projectDir);
    delete process.env.DEV_SUITE_DIR;
  });

  const install = (targets: string[]) =>
    svc.install({
      projectPath: projectDir,
      agents: ['typescript-expert'],
      mcpServers: ['documentation'],
      envVars: {},
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      targets: targets as any,
    });

  it('excludes the index and maintainer-only commands from the project set', () => {
    const files = projectCommandFiles(devSuiteDir);
    expect(files).toContain('docs.md');
    expect(files).toContain('show-config.md');
    expect(files).not.toContain('README.md');
    expect(files).not.toContain('release-promote.md');
  });

  it('installs the project-facing commands as skills and tracks them in the manifest', async () => {
    await install(['claude-code']);

    // Commands are merged into skills in Claude Code; `/docs` resolves from here.
    expect(exists('.claude/skills/docs/SKILL.md')).toBe(true);
    expect(exists('.claude/skills/show-config/SKILL.md')).toBe(true);
    expect(exists('.claude/skills/README')).toBe(false);
    expect(exists('.claude/skills/release-promote')).toBe(false);
    expect(exists('.claude/commands')).toBe(false);

    const manifest = readJson('.dev-suite-manifest.json');
    const tracked = manifest.files
      .filter((f: { path: string }) => ['.claude/skills/docs', '.claude/skills/show-config'].includes(f.path));
    expect(tracked).toHaveLength(2);
    for (const f of tracked) {
      expect(f.target).toBe('claude-code');
      expect(f.type).toBe('skill');
    }
  });

  it('keeps the skill name equal to the directory and the source frontmatter intact', async () => {
    write('commands/reconfigure.md', '---\nname: wrong-name\ndescription: x\ndisable-model-invocation: true\n---\nBody.\n');
    await install(['claude-code']);

    const body = fs.readFileSync(path.join(projectDir, '.claude/skills/reconfigure/SKILL.md'), 'utf-8');
    expect(body).toMatch(/^name: reconfigure$/m);
    expect(body).toMatch(/^disable-model-invocation: true$/m);
  });

  it('does not install the retired alias commands', () => {
    write('commands/uninstall.md', '---\nname: uninstall\n---\nAlias.\n');
    write('commands/sync-dev-suite.md', '---\nname: sync-dev-suite\n---\nAlias.\n');
    expect(projectCommandFiles(devSuiteDir)).not.toContain('uninstall.md');
    expect(projectCommandFiles(devSuiteDir)).not.toContain('sync-dev-suite.md');
  });

  it('never overwrites a user skill that shares a command name', async () => {
    const userSkill = path.join(projectDir, '.claude/skills/docs');
    fs.mkdirSync(userSkill, { recursive: true });
    fs.writeFileSync(path.join(userSkill, 'SKILL.md'), '---\nname: docs\ndescription: mine\n---\nMine.\n');

    await install(['claude-code']);

    expect(fs.readFileSync(path.join(userSkill, 'SKILL.md'), 'utf-8')).toContain('Mine.');
  });

  it('migrates unchanged .claude/commands files an older install wrote, keeping edited and user ones', async () => {
    // State of a project installed by a release that wrote .claude/commands.
    const cmdDir = path.join(projectDir, '.claude/commands');
    fs.mkdirSync(cmdDir, { recursive: true });
    const old = '---\nname: docs\n---\nOld.\n';
    fs.writeFileSync(path.join(cmdDir, 'docs.md'), old);
    fs.writeFileSync(path.join(cmdDir, 'uninstall.md'), old);
    fs.writeFileSync(path.join(cmdDir, 'show-config.md'), 'edited by the user\n');
    fs.writeFileSync(path.join(cmdDir, 'my-own.md'), 'user command\n');
    const { calculateFileHash } = await import('../../src/services/installation/file-operations.js');
    fs.writeFileSync(path.join(projectDir, '.dev-suite-manifest.json'), JSON.stringify({
      version: '1.0.0',
      files: [
        { path: '.claude/commands/docs.md', type: 'generated', hash: calculateFileHash(old), target: 'claude-code' },
        { path: '.claude/commands/uninstall.md', type: 'generated', hash: calculateFileHash(old), target: 'claude-code' },
        { path: '.claude/commands/show-config.md', type: 'generated', hash: calculateFileHash(old), target: 'claude-code' },
      ],
    }));

    await install(['claude-code']);

    expect(exists('.claude/commands/docs.md')).toBe(false);
    expect(exists('.claude/commands/uninstall.md')).toBe(false);
    expect(exists('.claude/commands/show-config.md')).toBe(true);
    expect(exists('.claude/commands/my-own.md')).toBe(true);
    expect(exists('.claude/skills/docs/SKILL.md')).toBe(true);
  });

  it('writes no commands when Claude Code is not a target', async () => {
    await install(['copilot']);

    expect(exists('.claude/agents/typescript-expert.md')).toBe(true);
    expect(exists('.claude/commands')).toBe(false);
    expect(exists('.claude/skills/docs')).toBe(false);
  });

  it('uninstall removes its own command skills but keeps user-authored ones', async () => {
    await install(['claude-code']);

    const userSkill = path.join(projectDir, '.claude/skills/my-own');
    fs.mkdirSync(userSkill, { recursive: true });
    fs.writeFileSync(path.join(userSkill, 'SKILL.md'), '---\nname: my-own\n---\nMine.\n');

    await svc.uninstall(projectDir);

    expect(exists('.claude/skills/docs')).toBe(false);
    expect(exists('.claude/skills/show-config')).toBe(false);
    expect(fs.existsSync(path.join(userSkill, 'SKILL.md'))).toBe(true);
  });
});
