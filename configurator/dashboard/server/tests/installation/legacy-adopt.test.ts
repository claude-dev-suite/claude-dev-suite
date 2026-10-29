/**
 * Legacy installs the earlier fixes could not reach.
 *
 *  1. Skills from the oldest catalog had no frontmatter, so the name+description
 *     signal cannot recognise them. In a project dev-suite was installed into,
 *     the path itself (`<category>/<name>` = a catalog skill path, or a flat
 *     dir = a catalog flattened name) is the signal — never for a path the
 *     catalog does not have, and never in a project with no dev-suite record.
 *  2. Pre-manifest installs (`.dev-suite.json` only): fingerprinted agents and
 *     commands are adopted, hand-written ones kept; `adopt-legacy` re-installs
 *     the recorded selection and moves literal secrets into the store.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

// Keep install()'s secret writes away from the real ~/.dev-suite.
const { TEST_HOME } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('fs') as typeof import('fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeOs = require('os') as typeof import('os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodePath = require('path') as typeof import('path');
  return { TEST_HOME: nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'adopt-home-')) };
});
vi.mock('../../src/services/installation/secret-store.js', async importOriginal => {
  const orig = await importOriginal<typeof import('../../src/services/installation/secret-store.js')>();
  const cipher = {
    id: 'dpapi' as const,
    protect: (v: string[]) => v.map(x => 'X' + Buffer.from(x).toString('base64')),
    unprotect: (v: string[]) => v.map(x => Buffer.from(x.slice(1), 'base64').toString()),
  };
  return { ...orig, secretEnvStore: new orig.SecretEnvStore(TEST_HOME, { cipher }) };
});

import { InstallationService } from '../../src/services/installation.service.js';
import { findLegacyAdoptions } from '../../src/services/installation/legacy-adopt.js';
import { runAdoptLegacy } from '../../src/cli/adopt-legacy.js';
import { secretEnvStore } from '../../src/services/installation/secret-store.js';
import { createTempDir, cleanupTempDir, createMockDevSuiteDir, createMockProject } from '../test-utils.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..', '..', '..', '..', '..');
const SECRET = 'tok-live-9f8e7d6c5b4a';
const GO_SKILL = '---\nname: go\ndescription: Go idioms.\n---\n# Go\n';

describe('legacy installs', () => {
  let devSuiteDir: string;
  let projectDir: string;

  const proj = (rel: string) => path.join(projectDir, ...rel.split('/'));
  const writeProj = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(proj(rel)), { recursive: true });
    fs.writeFileSync(proj(rel), body);
  };
  const writeCat = (rel: string, body: string) => {
    const full = path.join(devSuiteDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  };

  beforeEach(() => {
    devSuiteDir = createTempDir('adopt-devsuite-');
    projectDir = createTempDir('adopt-project-');
    createMockDevSuiteDir(devSuiteDir);
    createMockProject(projectDir, { packageJson: { name: 'p' }, hasGit: true });

    // Catalog: a frontmatter-less skill (as the oldest ones were), a normal one.
    writeCat('skills/animation/gsap/SKILL.md', '# GSAP Skill\n\nTimelines.\n');
    writeCat('skills/languages/go/SKILL.md', GO_SKILL);
    writeCat(
      'agents/frontend/anim-expert.md',
      '---\nname: anim-expert\ndescription: Animation expert\nallowed-tools: Read, Edit, mcp__api-tester__*\n'
        + 'skills:\n  - animation/gsap\n---\n\n# Anim\n'
    );
    writeCat('commands/docs.md', '---\nname: docs\ndescription: Fetch docs\n---\nDocs.\n');
    // A server with a secret, and the launcher the install starts it through.
    writeCat('mcp-servers/api-tester/metadata.json', JSON.stringify({
      name: 'api-tester', description: 'd', shortDescription: 'd', category: 'testing', tools: ['t'],
      envVars: [{ name: 'API_TESTER_TOKEN', secret: true, required: false }],
      recommendedFor: [], detectedWhen: [],
    }));
    writeCat(
      'templates/mcp-secret-env/launch.mjs',
      fs.readFileSync(path.join(REPO_ROOT, 'templates', 'mcp-secret-env', 'launch.mjs'), 'utf-8')
    );

    process.env.DEV_SUITE_DIR = devSuiteDir;
  });

  afterEach(() => {
    cleanupTempDir(devSuiteDir);
    cleanupTempDir(projectDir);
    delete process.env.DEV_SUITE_DIR;
  });

  const install = () =>
    new InstallationService().install({
      projectPath: projectDir,
      agents: ['anim-expert'],
      mcpServers: ['documentation'],
      envVars: {},
      skillLoadingMode: 'eager',
      targets: ['claude-code'],
    });

  describe('frontmatter-less skills, recognised by catalog path', () => {
    it('migrates nested and flat copies in a dev-suite project, keeping non-catalog paths', async () => {
      writeProj('.dev-suite.json', JSON.stringify({ version: '1.1.2' }));
      writeProj('.claude/skills/animation/gsap/SKILL.md', '# GSAP Skill\n');
      writeProj('.claude/skills/industrial/pid-vision/SKILL.md', '# PID vision\n');
      writeProj('.claude/skills/tools/reportlab/SKILL.md', '# ReportLab\n');
      writeProj('.claude/skills/languages-go/SKILL.md', '# Go\n');

      await install();

      expect(fs.existsSync(proj('.claude/skills/animation'))).toBe(false);
      expect(fs.existsSync(proj('.dev-suite-backup/legacy-skills/.claude/skills/animation/gsap/SKILL.md'))).toBe(true);
      expect(fs.existsSync(proj('.claude/skills/languages-go'))).toBe(false);
      expect(fs.readFileSync(proj('.claude/skills/industrial/pid-vision/SKILL.md'), 'utf-8')).toBe('# PID vision\n');
      expect(fs.existsSync(proj('.claude/skills/tools/reportlab/SKILL.md'))).toBe(true);
      expect(fs.existsSync(proj('.claude/skills/animation-gsap/SKILL.md'))).toBe(true);
    });

    it('keeps a catalog-path folder whose frontmatter differs (an edited or own skill)', async () => {
      writeProj('.dev-suite.json', '{}');
      const mine = '---\nname: gsap\ndescription: my own notes\n---\n';
      writeProj('.claude/skills/animation/gsap/SKILL.md', mine);

      await install();

      expect(fs.readFileSync(proj('.claude/skills/animation/gsap/SKILL.md'), 'utf-8')).toBe(mine);
    });

    it('does not use the path signal in a project dev-suite was never installed into', async () => {
      writeProj('.claude/skills/animation/gsap/SKILL.md', '# GSAP Skill\n');

      await install();

      expect(fs.existsSync(proj('.claude/skills/animation/gsap/SKILL.md'))).toBe(true);
    });
  });

  describe('pre-manifest installs', () => {
    const legacyAgent =
      '---\nname: anim-expert\ndescription: old\nmodel: sonnet\nallowed-tools: Read, Write\nskills:\n'
      + '  # animation\n  - animation/gsap\n---\n\nOld body.\n';

    const seedLegacy = () => {
      writeProj('.dev-suite.json', JSON.stringify({
        version: '1.1.2',
        agents: { enabled: ['anim-expert', 'no-longer-in-catalog'] },
        mcpServers: { enabled: ['documentation'], pending: ['api-tester'] },
      }));
      writeProj('.claude/agents/anim-expert.md', legacyAgent);
      // Catalog name, but nothing dev-suite would have written.
      writeProj('.claude/agents/typescript-expert.md', '---\nname: typescript-expert\ndescription: mine\n---\nMy agent.\n');
      writeProj('.claude/agents/my-agent.md', '---\nname: my-agent\nallowed-tools: Read\n---\n');
      writeProj('.claude/commands/docs.md', '---\nname: docs\ndescription: Fetch docs\n---\nOld.\n');
      writeProj('.claude/commands/uninstall.md', '---\nname: uninstall\ndescription: Alias\n---\nOld.\n');
      writeProj('.claude/commands/mine.md', 'My command.\n');
      writeProj('.mcp.json', JSON.stringify({
        mcpServers: {
          'api-tester': { command: 'node', args: ['C:/old/abs/path/index.js'], env: { API_TESTER_TOKEN: SECRET } },
          mine: { command: 'npx', args: ['my-server'] },
        },
      }));
    };

    it('classifies fingerprinted files as dev-suite\'s and keeps the rest', () => {
      seedLegacy();
      const result = findLegacyAdoptions(projectDir, devSuiteDir);
      expect(result.adopted.sort()).toEqual([
        '.claude/agents/anim-expert.md',
        '.claude/commands/docs.md',
        '.claude/commands/uninstall.md',
      ]);
      expect(result.preserved.map(p => p.path)).toEqual(['.claude/agents/typescript-expert.md']);
    });

    it('adopt-legacy re-installs the recorded selection and stores literal secrets', async () => {
      seedLegacy();
      const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const code = await runAdoptLegacy([projectDir, '--yes', '--json'], { store: secretEnvStore });
      write.mockRestore();

      expect(code).toBe(0);
      // Adopted and replaced, with a backup of what was there.
      const agent = fs.readFileSync(proj('.claude/agents/anim-expert.md'), 'utf-8');
      expect(agent).not.toContain('Old body.');
      expect(agent).not.toMatch(/^allowed-tools:/m);
      expect(agent).toMatch(/^ {2}- animation-gsap$/m);
      expect(fs.readFileSync(proj('.dev-suite-backup/legacy-adopt/.claude/agents/anim-expert.md'), 'utf-8')).toBe(legacyAgent);
      expect(fs.existsSync(proj('.claude/commands/docs.md'))).toBe(false);
      expect(fs.existsSync(proj('.claude/commands/uninstall.md'))).toBe(false);
      expect(fs.existsSync(proj('.claude/skills/docs/SKILL.md'))).toBe(true);
      // Kept as the user's.
      expect(fs.readFileSync(proj('.claude/agents/typescript-expert.md'), 'utf-8')).toContain('My agent.');
      expect(fs.existsSync(proj('.claude/agents/my-agent.md'))).toBe(true);
      expect(fs.existsSync(proj('.claude/commands/mine.md'))).toBe(true);
      // Now a managed install.
      const manifest = JSON.parse(fs.readFileSync(proj('.dev-suite-manifest.json'), 'utf-8'));
      expect(manifest.agents).toEqual(['anim-expert']);
      expect(manifest.mcpServers).toContain('api-tester');
      // The secret moved to the store and appears in no MCP config.
      expect(secretEnvStore.read(projectDir).API_TESTER_TOKEN).toBe(SECRET);
      const mcp = fs.readFileSync(proj('.mcp.json'), 'utf-8');
      expect(mcp).not.toContain(SECRET);
      expect(mcp).not.toContain('C:/old/abs/path');
      expect(JSON.parse(mcp).mcpServers.mine).toEqual({ command: 'npx', args: ['my-server'] });
    });

    it('refuses a project that already has a manifest, and previews without writing', async () => {
      seedLegacy();
      const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      expect(await runAdoptLegacy([projectDir, '--dry-run'], { store: secretEnvStore })).toBe(0);
      expect(fs.existsSync(proj('.dev-suite-manifest.json'))).toBe(false);
      expect(fs.readFileSync(proj('.claude/agents/anim-expert.md'), 'utf-8')).toBe(legacyAgent);

      writeProj('.dev-suite-manifest.json', '{"files":[]}');
      expect(await runAdoptLegacy([projectDir, '--yes'], { store: secretEnvStore })).toBe(3);
      err.mockRestore();
      out.mockRestore();
    });
  });
});

afterAll(() => {
  fs.rmSync(TEST_HOME, { recursive: true, force: true });
});
