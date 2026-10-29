// SPDX-License-Identifier: MIT
/**
 * `dev-suite adopt-legacy <projectPath>` — bring a pre-manifest install up to date.
 *
 * Projects installed by the 1.1.x releases carry `.dev-suite.json`
 * (`agents.enabled`, `mcpServers.enabled`/`pending`) and no
 * `.dev-suite-manifest.json`. `reinstall` refuses them (nothing records what
 * was installed) and `init` would keep their agents and commands as
 * hand-written. This command re-installs the recorded selection for Claude Code:
 *
 *  1. reads the selection from `.dev-suite.json` (ids no longer in the catalog
 *     are reported and dropped);
 *  2. imports every secret the old MCP configs hold as a literal into the
 *     encrypted per-project store (install-recovery);
 *  3. runs the normal install, which adopts the fingerprinted legacy agents,
 *     commands and skills (backed up under `.dev-suite-backup/`), starts
 *     secret-bearing servers through the secret-env launcher, and writes the
 *     manifest;
 *  4. redacts the imported values from dev-suite's own backups and verifies
 *     none is left in `.mcp.json`.
 *
 * Usage: dev-suite adopt-legacy <projectPath> [--yes] [--dry-run] [--json]
 * Exit codes: 0 done / dry run, 1 failed or a literal remains, 3 usage error.
 *
 * SECURITY: prints variable names and paths, never values.
 */

import * as fs from 'fs';
import * as path from 'path';

interface Args {
  project?: string;
  yes: boolean;
  dryRun: boolean;
  json: boolean;
  help: boolean;
  error?: string;
}

export function parseAdoptArgs(argv: string[]): Args {
  const args: Args = { yes: false, dryRun: false, json: false, help: false };
  for (const a of argv) {
    if (a === '--yes' || a === '-y') args.yes = true;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a.startsWith('-')) args.error ??= `Unknown flag: ${a}`;
    else if (!args.project) args.project = a;
    else args.error ??= `Unexpected argument: ${a}`;
  }
  return args;
}

export const ADOPT_USAGE = `Usage: dev-suite adopt-legacy <projectPath> [--yes] [--dry-run] [--json]

Re-installs the agents and MCP servers a pre-manifest install recorded in
.dev-suite.json, for Claude Code, adopting the files that install wrote.

  -y, --yes      Install (required: there is no interactive prompt)
      --dry-run  Show what would be adopted and installed; write nothing
      --json     Machine-readable output
`;

export interface AdoptOptions {
  /** Tests only: a store under a temp home instead of the real one. */
  store?: import('../services/installation/secret-store.js').SecretEnvStore;
}

export async function runAdoptLegacy(argv: string[], options: AdoptOptions = {}): Promise<number> {
  const args = parseAdoptArgs(argv);
  const out = (s: string) => process.stdout.write(s);
  const err = (s: string) => process.stderr.write(s);
  if (args.help) {
    out(ADOPT_USAGE);
    return 0;
  }
  if (args.error || !args.project) {
    err(`${args.error ?? 'Error: <projectPath> is required'}\n\n${ADOPT_USAGE}`);
    return 3;
  }
  const projectPath = path.resolve(args.project);
  if (!fs.existsSync(projectPath) || !fs.statSync(projectPath).isDirectory()) {
    err(`Not a directory: ${projectPath}\n`);
    return 3;
  }

  const legacy = await import('../services/installation/legacy-adopt.js');
  if (!legacy.isLegacyInstall(projectPath)) {
    err(
      fs.existsSync(path.join(projectPath, '.dev-suite-manifest.json'))
        ? 'This project has a manifest: use reinstall instead.\n'
        : 'No .dev-suite.json here: use init instead.\n'
    );
    return 3;
  }
  if (!args.dryRun && !args.yes) {
    err('Pass --yes to install, or --dry-run to preview.\n');
    return 3;
  }

  const { AgentsService } = await import('../services/agents.service.js');
  const { DetectionService } = await import('../services/detection.service.js');
  const { InstallationService } = await import('../services/installation.service.js');
  const { recoverEnvVars } = await import('../services/installation/install-recovery.js');
  const { getDevSuiteDir } = await import('../utils/dev-suite-dir.js');
  const store = options.store ?? (await import('../services/installation/secret-store.js')).secretEnvStore;

  const agentsService = new AgentsService();
  const knownAgents = new Set((await agentsService.getAgents()).map(a => a.id));
  const knownMcp = new Set((await agentsService.getMcpServers()).map(m => m.name));
  const recorded = legacy.readLegacySelection(projectPath);
  const agents = recorded.agents.filter(id => knownAgents.has(id));
  const mcpServers = recorded.mcpServers.filter(id => knownMcp.has(id));
  const dropped = [
    ...recorded.agents.filter(id => !knownAgents.has(id)),
    ...recorded.mcpServers.filter(id => !knownMcp.has(id)),
  ];
  const adoption = legacy.findLegacyAdoptions(projectPath, getDevSuiteDir());

  const plan = { projectPath, targets: ['claude-code'], agents, mcpServers, dropped, adoption };
  if (args.dryRun) {
    if (args.json) out(`${JSON.stringify({ dryRun: true, plan }, null, 2)}\n`);
    else out(formatPlan(plan));
    return 0;
  }

  // Literal secrets in the old configs go into the encrypted store here; the
  // install then starts those servers through the launcher, never a literal.
  const envVars = recoverEnvVars(projectPath, ['claude-code'], { store });
  const detectedStack = await new DetectionService().detectProject(projectPath);

  const installer = new InstallationService();
  const { failed } = await installer.prepareServers(mcpServers);
  if (failed.length > 0) err(`Warning: could not prepare MCP servers: ${failed.join(', ')}\n`);

  let manifest;
  try {
    manifest = await installer.install({
      projectPath,
      agents,
      mcpServers,
      envVars,
      targets: ['claude-code'],
      detectedStack,
    });
  } catch (e) {
    err(`Install failed; the files it touched were restored: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }

  const stored = store.read(projectPath);
  const { redactSecretsInBackups } = await import('../services/installation/backup-redaction.js');
  const redacted = redactSecretsInBackups(projectPath, Object.values(stored));
  const leaks: string[] = [];
  const mcpJson = path.join(projectPath, '.mcp.json');
  if (fs.existsSync(mcpJson)) {
    const content = fs.readFileSync(mcpJson, 'utf-8');
    for (const [name, value] of Object.entries(stored)) {
      if (value.length > 0 && content.includes(value)) leaks.push(name);
    }
  }

  const report = {
    ...plan,
    installed: { agents: manifest.agents.length, mcpServers: manifest.mcpServers.length, files: manifest.files.length },
    secretsStored: Object.keys(stored),
    redactedBackupFiles: redacted.length,
    literalSecretsRemaining: leaks,
  };
  if (args.json) {
    out(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    out(
      formatPlan(plan) +
        [
          `Installed: ${report.installed.agents} agents, ${report.installed.mcpServers} MCP servers, ${report.installed.files} files.`,
          `Secrets in the encrypted store: ${report.secretsStored.join(', ') || '(none)'}`,
          leaks.length > 0
            ? `ERROR: secret literal still present in .mcp.json: ${leaks.join(', ')}`
            : 'Verified: no stored secret appears in .mcp.json.',
        ].join('\n') +
        '\n'
    );
  }
  return leaks.length > 0 ? 1 : 0;
}

function formatPlan(plan: {
  projectPath: string;
  agents: string[];
  mcpServers: string[];
  dropped: string[];
  adoption: { adopted: string[]; preserved: Array<{ path: string; reason: string }> };
}): string {
  const list = (xs: string[]) => (xs.length > 0 ? xs.join(', ') : '(none)');
  return [
    `Project:      ${plan.projectPath}`,
    'Target:       claude-code',
    `Agents:       ${list(plan.agents)}`,
    `MCP servers:  ${list(plan.mcpServers)}`,
    ...(plan.dropped.length > 0 ? [`Not in catalog (skipped): ${plan.dropped.join(', ')}`] : []),
    `Adopt (backed up, then replaced): ${list(plan.adoption.adopted)}`,
    ...plan.adoption.preserved.map(p => `Keep as yours: ${p.path} — ${p.reason}`),
    '',
  ].join('\n');
}
