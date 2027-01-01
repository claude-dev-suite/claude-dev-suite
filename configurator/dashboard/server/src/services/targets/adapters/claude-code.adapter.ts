// SPDX-License-Identifier: MIT
/**
 * Claude Code Target Adapter
 *
 * Writes only what is *specific* to Claude Code as a target — the shared
 * `.claude/agents` + `.claude/skills` substrate is installed once by the service
 * (see installation/substrate.ts), because Copilot and Cursor read it too.
 *
 * What stays here, because it has no analogue elsewhere:
 *  - **`.claude/settings.json`** — `skillListingBudgetFraction` (sized for
 *    dev-suite's core-skill count), the `$schema` reference and a minimal
 *    `permissions.deny` for local secret files. Merged into the user's file;
 *    an unparseable file is backed up and left alone, never replaced.
 *  - **`.mcp.json`** — Claude Code's MCP config. Shared with the user, so it is
 *    merged, never overwritten (see the note at the write site).
 *  - **`.claude/rules/*.md`** — path-scoped routing (`paths:` frontmatter) plus
 *    any selected rule templates.
 *  - the integration-validator hook, which lives in `.claude/settings.json`.
 */

import * as fs from 'fs';
import * as path from 'path';
import { getLogger } from '../../../utils/logger.js';
import type { InstallManifest } from '../../../types.js';
import type { ExtendedManifest } from '../../../types/index.js';
import { HooksService } from '../../hooks.service.js';
import {
  INTEGRATION_VALIDATOR_MARK_SCRIPT,
  INTEGRATION_VALIDATOR_DECIDE_SCRIPT,
} from '../../hooks/hooks.constants.js';
import { trackManifestFile } from '../../installation/manifest-tracking.js';
import { validatePathWithinBase } from '../../installation/security-helpers.js';
import { writeMergedMcpConfig } from '../../installation/mcp-config-file.js';
import { writePathScopedRules } from '../../installation/path-scoped-rules.js';
import { getTargetLayout, type TargetLayout } from '../target-layout.js';
import type { TargetPaths } from '../target-paths.js';
import { writeClaudeCodeMcpConfig } from '../writers/mcp-config.writer.js';
import type {
  SkippedCapability,
  TargetAdapter,
  TargetWriteContext,
  TargetWriteResult,
} from '../target-adapter.js';

const logger = getLogger('ClaudeCodeAdapter');

/** The agent the integration-validation hook tells the session to delegate to. */
const VALIDATOR_AGENT_ID = 'integration-validator-expert';

/** JSON schema reference Claude Code documents for settings files. */
export const CLAUDE_SETTINGS_SCHEMA = 'https://json.schemastore.org/claude-code-settings.json';

/**
 * Deny rules for local secret files, merged into `permissions.deny`.
 *
 * Deliberately not `Read(./.env.*)`: that also blocks `.env.example`, the one
 * env file Claude is supposed to read. Deny rules apply in every permission
 * mode and take effect without folder trust, unlike allow rules.
 */
export const SECRET_DENY_RULES: readonly string[] = [
  'Read(./.env)',
  'Read(./.env.local)',
  'Read(./.env.*.local)',
  'Read(./.env.production)',
];

/** Where an unparseable settings.json is copied before the install skips it. */
const INVALID_SETTINGS_BACKUP_DIR = '.dev-suite-backup/invalid-settings';

export class ClaudeCodeAdapter implements TargetAdapter {
  readonly id = 'claude-code' as const;
  readonly layout: TargetLayout = getTargetLayout('claude-code');

  private hooksService = new HooksService();

  async write(ctx: TargetWriteContext): Promise<TargetWriteResult> {
    const { plan, paths, manifest, extendedManifest } = ctx;
    const { projectPath, rules, detectedStack } = plan;

    // Raise the skill listing budget: dev-suite installs enough core skills to
    // exceed Claude Code's default, which would fire a "N descriptions dropped"
    // warning. No analogue on other assistants.
    const settingsSkip = this.ensureSettings(paths, manifest, extendedManifest, projectPath);

    // Rule templates the user selected (e.g. security.md) → `.claude/rules/`.
    await this.installRules(rules, paths, manifest);

    // `.mcp.json` — a *shared* config, merged like every other assistant's.
    //
    // This file used to be overwritten wholesale on the theory that dev-suite
    // owned it outright. It does not: a user can add their own servers to it,
    // and `uninstall.ts` already lists it under SHARED_CONFIGS and un-merges it
    // key by key on removal. Install and uninstall therefore disagreed about who
    // owned the file, and the install side won by deleting the user's entries.
    // Merging here is what makes the two halves of the lifecycle agree.
    const relMcp = paths.relMcpConfigFile; // .mcp.json
    const skipped = writeMergedMcpConfig({
      projectPath,
      relPath: relMcp,
      target: this.id,
      manifest,
      extendedManifest,
      render: existing => writeClaudeCodeMcpConfig(ctx.mcpServers, {
        existing,
        previouslyManaged: plan.mcpCatalog,
        file: relMcp,
      }),
    });

    // The hook writer reads settings.json as `{}` when it cannot parse it and
    // would then replace the user's file — so it must not run in that case.
    const validatorHookConfigured = settingsSkip
      ? false
      : this.configureValidatorHook(
          projectPath, paths, manifest, extendedManifest, detectedStack, plan.devSuiteDir
        );

    const installedAgents = plan.agentCatalog.filter(a => manifest.agents.includes(a.id));
    const ruleResult = writePathScopedRules('claude-code', installedAgents, projectPath, plan.previouslyManaged, {
      previousHashes: plan.previousFileHashes,
      sectionHashes: plan.previousSectionHashes,
      acknowledgedHashes: plan.acknowledgedFileHashes,
    });

    return {
      ruleFiles: [...ruleResult.written, ...ruleResult.drifted],
      driftedRuleFiles: ruleResult.drifted,
      validatorHookConfigured,
      skipped: settingsSkip ? [...skipped, settingsSkip] : skipped,
    };
  }

  /** Copy selected rule templates into the target's rules directory. */
  private async installRules(
    rules: string[],
    paths: TargetPaths,
    manifest: InstallManifest
  ): Promise<void> {
    if (rules.length === 0) return;

    fs.mkdirSync(paths.rulesDir, { recursive: true });
    const { RulesService } = await import('../../rules.service.js');
    const rulesService = new RulesService();
    for (const ruleId of rules) {
      const src = rulesService.findRuleFile(ruleId);
      if (!src) {
        logger.warn('Skipped unknown or unsafe rule id', { context: { ruleId } });
        continue;
      }
      // Belt and braces: `findRuleFile` already refuses an unsafe id, but the
      // destination is built by string interpolation, so bound it too.
      let dest: string;
      try {
        dest = validatePathWithinBase(paths.ruleFile(ruleId), paths.rulesDir, false);
      } catch {
        logger.warn('Refused a rule whose destination escapes the rules directory', {
          context: { ruleId },
        });
        continue;
      }
      fs.copyFileSync(src, dest);
      manifest.rules.push(ruleId);
      manifest.files.push({ path: paths.relRuleFile(ruleId), type: 'config', source: src });
    }
  }

  /** Configure the integration-validator hook when a stack was detected. */
  private configureValidatorHook(
    projectPath: string,
    paths: TargetPaths,
    manifest: InstallManifest,
    extendedManifest: ExtendedManifest,
    detectedStack: TargetWriteContext['plan']['detectedStack'],
    devSuiteDir: string
  ): boolean {
    if (!detectedStack) return false;

    // The hook's whole message is "delegate to `integration-validator-expert`".
    // If that agent was not selected, the instruction names something the
    // session cannot invoke — verified in a real run, where the model reported
    // the agent missing and validated by hand instead. Better to install
    // nothing than to install a broken instruction.
    if (!manifest.agents.includes(VALIDATOR_AGENT_ID)) {
      logger.info('Skipped integration validation: its agent is not installed', {
        context: { projectPath, agent: VALIDATOR_AGENT_ID },
      });
      return false;
    }

    const hookResult = this.hooksService.configureIntegrationValidatorHook(projectPath, detectedStack, {
      devSuiteRoot: devSuiteDir,
    });
    if (!hookResult.configured) return false;

    manifest.files.push({ path: paths.relSettingsFile, type: 'config', source: 'generated' });
    trackManifestFile(extendedManifest, projectPath, paths.relSettingsFile, 'config');

    // Track the scripts too. They were written but never recorded, so uninstall
    // walked past them and a reinstall could not tell they were ours.
    for (const script of [INTEGRATION_VALIDATOR_MARK_SCRIPT, INTEGRATION_VALIDATOR_DECIDE_SCRIPT]) {
      const rel = `${paths.relConfigDir}/hooks/${script}`;
      manifest.files.push({ path: rel, type: 'config', source: 'generated' });
      trackManifestFile(extendedManifest, projectPath, rel, 'config');
    }

    extendedManifest.features['integration-validator-hook'] = {
      // 2.0.0 marks the move off the SubagentStop prompt hook. The upgrade path
      // keys migration off this version, so it must not silently stay at 1.0.0.
      version: '2.0.0',
      appliedAt: new Date().toISOString(),
    };
    logger.info('Integration validator hook configured', { context: { projectPath } });
    return true;
  }

  /**
   * Merge dev-suite's keys into `.claude/settings.json`, never replacing it.
   *
   * - `skillListingBudgetFraction`: raised to a value that fits dev-suite's
   *   typical core-skill count (default budget is ~1%, which fires the "N
   *   descriptions dropped" warning on heavy installs). A user-set value, even
   *   a lower one, is kept.
   * - `$schema`: added when absent, so editors validate the file.
   * - `permissions.deny`: {@link SECRET_DENY_RULES} appended where missing; the
   *   user's own rules (allow, ask and deny) are kept untouched.
   *
   * An existing file that is not valid JSON used to be overwritten with `{}`,
   * deleting the user's hooks and permissions. It is now backed up under
   * `.dev-suite-backup/` and left exactly as it is; the install reports the
   * skip so the user can fix the syntax and re-run.
   *
   * @returns a skipped-capability entry when the file was unparseable, else null.
   */
  private ensureSettings(
    paths: TargetPaths,
    manifest: InstallManifest,
    extendedManifest: ExtendedManifest | undefined,
    projectPath: string,
  ): SkippedCapability | null {
    const TARGET_BUDGET = 0.05;
    const settingsPath = paths.settingsFile;
    let settings: Record<string, unknown> = {};
    const before = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf-8') : null;

    if (before !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(before);
      } catch {
        parsed = undefined;
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        const backup = this.backupInvalidSettings(projectPath, settingsPath, paths.relSettingsFile);
        logger.warn('Existing .claude/settings.json is not a JSON object — left untouched', {
          context: { settingsPath, backup },
        });
        return {
          capability: 'settings',
          kind: 'action-required',
          reason: `${paths.relSettingsFile} exists but is not valid JSON, so it was left untouched`
            + (backup ? ` (a copy is in ${backup})` : '')
            + '. dev-suite did not add its skill budget, secret-file deny rules or hooks. '
            + 'Fix the syntax and re-run the install',
        };
      }
      settings = parsed as Record<string, unknown>;
    }

    if (!Object.prototype.hasOwnProperty.call(settings, 'skillListingBudgetFraction')) {
      settings.skillListingBudgetFraction = TARGET_BUDGET;
    }

    // `$schema` first, so it reads as the file's header.
    if (!Object.prototype.hasOwnProperty.call(settings, '$schema')) {
      settings = { $schema: CLAUDE_SETTINGS_SCHEMA, ...settings };
    }

    // A malformed `permissions` value (not an object) is the user's to fix;
    // replacing it would discard whatever they meant by it.
    const rawPerms = settings.permissions;
    if (rawPerms === undefined || (typeof rawPerms === 'object' && rawPerms !== null && !Array.isArray(rawPerms))) {
      const perms = (rawPerms as Record<string, unknown> | undefined) ?? {};
      const deny = Array.isArray(perms.deny) ? [...(perms.deny as unknown[])] : [];
      for (const rule of SECRET_DENY_RULES) if (!deny.includes(rule)) deny.push(rule);
      perms.deny = deny;
      settings.permissions = perms;
    }

    const content = JSON.stringify(settings, null, 2);
    try {
      if (before === null || content !== before) {
        fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
        fs.writeFileSync(settingsPath, content);
        logger.info('Merged dev-suite settings into .claude/settings.json', { context: { settingsPath } });
      }
      manifest.files.push({ path: paths.relSettingsFile, type: 'config', source: 'generated' });
      if (extendedManifest) {
        trackManifestFile(extendedManifest, projectPath, paths.relSettingsFile, 'config');
      }
    } catch (error: unknown) {
      logger.warn('Failed to write .claude/settings.json — settings not merged', {
        error,
        context: { settingsPath },
      });
    }
    return null;
  }

  /** Copy an unparseable settings file aside; returns its project-relative path. */
  private backupInvalidSettings(projectPath: string, absPath: string, relPath: string): string | null {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const rel = `${INVALID_SETTINGS_BACKUP_DIR}/${stamp}/${relPath}`;
      const dest = path.join(projectPath, ...rel.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(absPath, dest);
      return rel;
    } catch (error: unknown) {
      logger.error('Could not back up the unparseable settings.json', { error });
      return null;
    }
  }
}
