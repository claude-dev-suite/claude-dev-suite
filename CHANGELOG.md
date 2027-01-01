# Changelog

All notable changes to dev-suite are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [Unreleased]

## [1.20.0] - 2027-01-01

Trusted host-side Git push and Docker deployment for sandboxed agents (`git-forgejo` and `deploy-manager` MCP servers), encrypted MCP secrets at rest and legacy adoption, headless CLI installation, and progressive-disclosure skill references.

### Fixed

- **Java memory profiling works on JDK 25.** G1's `jcmd GC.heap_info` output now
  includes separate reserved and committed values, which the parser rejected, so
  profiling failed with no heap samples. Parse the new format using committed as
  the heap total while preserving the legacy format and the other collectors.
- **An unparseable `.claude/settings.json` is no longer replaced.** When the
  file did not parse (a trailing comma was enough), the Claude Code install
  wrote `{ "skillListingBudgetFraction": 0.05 }` over it, deleting the user's
  hooks, permissions and env; the integration-validator hook step had the same
  fallback. The file is now left untouched and reported as an
  action-required skipped capability, as an unparseable `.mcp.json` already is.

### Added

- **`git-forgejo` and `deploy-manager` MCP servers + `kimi-bridge` broker spec** — two Node 22 stdio servers bundled self-contained with esbuild (no `uv`, no Python). `git-forgejo` provides `git_status`, `git_push`, `git_fetch` and `git_sync_refs` via a trusted host broker (`X-Agent-Token`, `GIT_FORGEJO_PROJECT`) or direct Forgejo HTTPS with remote URL normalization per-command, ephemeral `GIT_ASKPASS` (token via child env, script removed in `finally`), `safe.directory` per call, opt-in-only force (`GIT_MCP_ALLOW_FORCE`), post-push `ls-remote` verification and tracking-ref alignment without resetting local branches. `deploy-manager` provides `deploy_plan` (also `deploy_run({dry_run: true})`), `deploy_run`, `deploy_rollback` and `deploy_status` against a broker job API with `Idempotency-Key` retries and bounded long-poll waits (`DEPLOY_MCP_WAIT_TIMEOUT_MS` default 240s, safe non-error `JOB_STILL_RUNNING` result carrying `job_id`), 80-line redacted `log_tail` and structured `rolled_back` results. Added `toolTimeoutMs` metadata propagation to Kimi `.kimi-code/mcp.json` (120s / 300s respectively). Full server-side broker integration spec and ready-to-run server session prompt: `docs/kimi-bridge-deploy-broker.md`, `docs/kimi-bridge-server-config-prompt.md`.
- **Optional `docker-manager` policy guardrails (off by default)** — `DOCKER_MCP_ALLOWED_ACTIONS` allowlist (`tool` or `tool.action`) and `DOCKER_MCP_SAFE_MODE` profile blocking `docker_run`, non-dry-run prune, `down --volumes` and volume-removing container removal before any CLI spawn (`code: "POLICY_DENIED"`). Local behavior without env vars is unchanged.
- **Kimi MCP writer portability and safety** — `writeKimiMcpConfig` preserves documented user fields (`enabled`, `toolTimeoutMs`, `startupTimeoutMs`, `enabledTools`, `disabledTools`, `cwd`) on managed entries while still replacing stale `env`/`args`/`command` and never merging stray `url`/`type`; protects foreign machine-local entries (`uv run`, Python scripts, absolute script paths outside `.mcp-servers/`) from `previouslyManaged` deletion and from uninstall unmerge; adds non-mutating `findNonPortableKimiEntries()` diagnostic for detecting `C:/...` or `uv` entries committed to `.kimi-code/mcp.json`; makes `portableArgs` case-insensitive when matching Windows bundle paths.
- **`dev-suite init`, the wizard without a window** — published as
  `npx @claude-dev-suite/cli init`. It detects the stack, selects what the
  wizard pre-selects (recommended agents, MCP servers and rules; the assistants
  the project already uses), prints the plan, asks, and installs through the
  same `InstallationService`. `--dry-run` and `--json` for previews and CI,
  `--targets`/`--agents`/`--mcp`/`--rules` to change the selection; an id not
  in the catalog is an error rather than a silent omission. Required MCP
  variables nothing could prefill are listed, not prompted for. The package
  (`cli/`) is one self-contained bundle plus a copy of the catalog with the
  MCP servers prebuilt; CI builds it and installs from it on every run.
- **A library entry for the dashboard server** (`@dev-suite/dashboard-server/lib`).
  The package's only entry started the HTTP and WebSocket servers as a side
  effect of being imported, so nothing outside the dashboard could reuse the
  detection and installation services. The new entry re-exports them and
  starts nothing. It is the groundwork for a command-line install.
- **Headless logging** (`DEV_SUITE_HEADLESS=1`). Every logger used to write
  to stdout, rotate files under the user's home and register process-wide
  exception handlers the moment a service module loaded — unusable from a
  command whose stdout is its output. In headless mode all levels go to
  stderr, the default level is `warn`, and nothing is written to disk.

### Security

- **MCP secrets are encrypted at rest on Windows and no longer appear in any
  MCP config.** The per-project secret store (`~/.dev-suite/env/<id>.json`)
  now DPAPI-encrypts each value (CurrentUser scope, `"enc": "dpapi"`) through
  `powershell.exe`, with values on stdin, never in argv or logs; a legacy
  plaintext record is still read and is re-written encrypted by the next
  install, sync or migration. Linux and macOS keep the 0600 plaintext file. A
  server that declares a `secret: true` variable is now started through a
  dependency-free launcher installed as `.mcp-servers/secret-env-launch.mjs`
  (`node <launcher> <storeId> <NAMES> <server entry>`), which decrypts the
  project's own values at start-up — on every assistant surface, so the
  `${VAR}` reference (expanded from one machine-wide environment, wrong as soon
  as two projects use `DATABASE_URL`) and the VS Code / Copilot CLI / Kimi
  literal fallback are both gone. The store's value wins over an inherited
  one; a missing secret fails the launch loudly, by name.
- **Migration of existing projects.** Recovery imports a secret still written
  as a literal into the encrypted store, ignores a `${VAR}` reference instead
  of storing it as the credential, and the rewrite that follows uses the
  launcher. After a successful reinstall, secret literals are redacted from
  dev-suite's own `.dev-suite-backup*` directories. New
  `dev-suite migrate-secrets <projectPath>` does the same for a project's MCP
  configs alone — backup, import, launcher, rewrite, redact, verify — and works
  from `.dev-suite.json` without a manifest.
- **Request logs no longer contain wizard env values.** Install bodies were
  logged with `envVars` intact (`DATABASE_URL` matched no redacted field name).

### Changed

- **Oversized skills follow progressive disclosure** — every `SKILL.md` over 500 lines now keeps its workflow and quick patterns under 400 lines and moves long reference sections, unchanged, into linked `quick-ref/` files.

- **The desktop installers are the first thing the README offers.** Every
  release has shipped installers for Windows, macOS and Linux, but the README
  put `npx skills add` and `git clone` above them and kept the download table
  halfway down the page — and the last three releases were downloaded between
  zero and twelve times per installer. The download buttons now sit above the
  clone instructions.
- **Each release also carries version-free copies of its installers**
  (`dev-suite-windows-x64-setup.exe`, `dev-suite-macos-arm64.dmg`, …), so a
  `releases/latest/download/` link never goes stale. The updater keeps reading
  the versioned assets, which means the download count on the fixed names is
  the count of people who clicked.
- **Fifteen dependabot bumps as one change** (#259, #261–#263, #265–#271,
  #274–#277): the PRs touched the same three lockfiles, so merging them one by
  one would have conflicted each against the last. The only major is `graphql`
  16 → 17 in `api-explorer`; it builds and its suite passes unchanged. The
  dashboard lockfile shrinks by ~1,500 lines because electron-builder 26.15
  dropped the `fs-extra`/`@npmcli` dependency trees it used to carry.
- **Slash commands install as skills.** Claude Code has merged custom commands
  into skills, and `name:` is a skill field, not a command one. Each command is
  now written to `.claude/skills/<name>/SKILL.md` (owned and tracked like any
  other skill), the side-effect ones (`/init-project`, `/ui-wizard`,
  `/reconfigure`, `/generate`, `/reinstall-dev-suite`, `/uninstall-dev-suite`,
  `/release-promote`) carry `disable-model-invocation: true`, and the next
  install or Sync removes the unchanged `.claude/commands/*.md` copies an older
  install wrote — an edited copy is left in place. The deprecated aliases
  `/uninstall` and `/sync-dev-suite` are no longer shipped; use
  `/uninstall-dev-suite` and `/reinstall-dev-suite`.
- **Generated `.claude/settings.json` carries `$schema` and secret-file deny
  rules** — `Read(./.env)`, `Read(./.env.local)`, `Read(./.env.*.local)`,
  `Read(./.env.production)`, appended to the user's own `permissions.deny`.
  Not `.env.*`, which would also hide `.env.example`.
- **Hook commands are anchored at `"$CLAUDE_PROJECT_DIR"`.** A bare
  `node .claude/hooks/…` resolved against Claude's current directory and failed
  after any `cd`. The output filters now run as `bash "$CLAUDE_PROJECT_DIR"/…`
  instead of relying on the exec bit. On Windows this form needs Git Bash, which
  Claude Code uses for hooks whenever it is installed. The `suggest-skills` hook
  also matches the subagent tool under its current name, `Agent`, as well as
  `Task`.
- **Shorter generated instructions.** The `## Commands` list in `AGENTS.md`
  duplicated Claude Code's `/` menu and is gone, as is the `**Important**:`
  emphasis; path-scoped rule files carry each agent's first sentence instead of
  its whole description and name the `Agent` tool rather than `Task`.
  `decision-model-expert` and `rag-expert` no longer get the `data` rule, whose
  `*.csv`/`*.parquet` globs sent the model to them for spreadsheet work.
- **`qa-expert` and `security-expert` can edit files.** Their bodies default to
  applying fixes with Edit/Write, but `allowed-tools` granted neither.

### Fixed

- **The JFR integration test no longer fails intermittently on CI.** It gave a
  never-ending JVM a 4-second window, and on a loaded runner the source launcher
  compiling the fixture could use most of it, leaving a recording with no
  execution samples. The window is now 8 seconds.

- **Pre-manifest installs can be brought up to date: `dev-suite adopt-legacy
  <path> --yes`.** Projects from the 1.1.x releases have `.dev-suite.json` but
  no manifest, so `reinstall` refused them and `init` kept their agents and
  commands as hand-written. The command re-installs the selection the record
  lists (`agents.enabled`, `mcpServers.enabled` + `pending`) for Claude Code,
  imports literal secrets from the old `.mcp.json` into the encrypted store,
  redacts them from dev-suite's backups and verifies none is left. Any install
  into such a project now adopts the files that carry dev-suite's fingerprints —
  an agent whose `name:` is a catalog id and that has `allowed-tools:`,
  `mcp_servers:` or a catalog `<category>/<name>` skill entry; a catalog
  command with matching `name:` and a `description:` — after backing them up
  under `.dev-suite-backup/legacy-adopt/`. Anything else is kept and reported.
- **Frontmatter-less legacy skills are migrated too.** The oldest catalog
  skills had no YAML, so the name+description match could not see them; in a
  project with a dev-suite record, a SKILL.md with no frontmatter at a catalog
  skill's `<category>/<name>` path (or in a folder named after its flattened
  name) is now backed up and replaced. Paths the catalog does not have are
  never touched.
- **Installed skills always resolve under the name agents preload.** A skill
  directory left by an older install — copied byte-for-byte, so
  `mobile-react-native/` still said `name: react-native`, and untracked because
  it predated tracking — was skipped by every later install, which nevertheless
  pointed agents at it and never cleaned it up. Such copies (recognised by a
  frontmatter name *and* description matching a catalog skill) are now backed
  up to `.dev-suite-backup/legacy-skills/` and replaced, orphans included; the
  nested `.claude/skills/<category>/<name>/` layout, which Claude Code does not
  discover at all, is migrated to the flat one the same way. A hand-written
  skill occupying the name is left alone and dev-suite's copy is installed
  beside it under a suffixed name that the agent then references.
- **Agents no longer reference MCP servers the project did not install** —
  `mcpServers:` and `mcp__<server>__*` tool entries are filtered to the
  project's servers (never down to an empty allowlist).
- **An unparseable `.claude/settings.json` is no longer replaced with `{}`.** It
  is backed up under `.dev-suite-backup/invalid-settings/`, left untouched, and
  reported as a skipped capability; the integration-validator hook is not
  written into it either.
- **The manifest records the running version** instead of a fixed `1.0.0`.
- **Automation recipes write only schema-valid hook keys** — no `_recipeId` tag
  (entries are identified by their own command) and `timeout` on the handler,
  not the matcher group.
- **The lazy-mode `_README.md` no longer embeds an absolute machine path** or
  claims `DEV_SUITE_ROOT` is set in `.mcp.json`.

- **Detection reads npm, yarn and pnpm workspace packages.** The directory
  scan stopped one level down, so in an `apps/*` + `packages/*` workspace it
  read only the `apps` and `packages` folders, which hold no manifest, and
  every framework inside went undetected. On a real Electron + React monorepo
  the recommendations were the language agents alone. Workspace globs from
  `package.json` (array or `{ packages }`) and `pnpm-workspace.yaml` are now
  expanded, bounded, and never followed out of the project.
- **Electron survives a renderer framework.** `"electron"` was only recorded
  when no frontend framework had been found, and React is detected first —
  so a React renderer hid Electron and the project never got
  `electron-expert`. It is now added as an additional technology.
- **The integration-validator hook scripts are found through `DEV_SUITE_DIR`.**
  `copyHookScript` climbed six directories from the compiled service to find
  `templates/hooks/`, which only lands on the repo in a source checkout; the
  Claude Code adapter never passed the root it already had. In the packaged
  app the server runs from `resources/app.asar.unpacked/server/`, where six
  levels up is the install directory, not `resources/` — so the copy should
  fail with "Source script not found" and leave the hook uninstalled (inferred
  from the layout, not reproduced on an installed build). The adapter now
  passes the install's dev-suite root, and the fallback is `getDevSuiteDir()`.
- The README's asset table named files the build has never produced
  (`Dev-Suite-Dashboard-x.y.z-x64.dmg`, `…-x64.AppImage`, `…-x64.deb`); it now
  lists the real names.
- **Disabling a git-hook recipe removes its command from the hook.** Disabling
  only flipped the manifest flag, so the command written to `.git/hooks/<type>`
  kept running on every commit or push while the dashboard showed the recipe as
  off. Disabling now removes the recipe's marker and command and leaves the
  rest of the hook, including other recipes, as it was; the hook file itself is
  never deleted. Projects that disabled a git-hook recipe before this fix still
  have its command on disk: enable the recipe and disable it again to remove it.

## [1.19.0] - 2026-10-03

A new kind of model went on sale on 2026-09-15: TypeSafe's Jev reads text but
answers with a typed decision and its probabilities, never with prose. It is
pitched as the replacement for every LLM that is really being used as a
classifier. This release adds an agent that finds those call sites in a
codebase. It decides which of them would gain anything from a confidence
score, and it treats the vendor's numbers as claims to check, not facts. The
knowledge base gains the material that makes those checks possible: the full
integration surface, and a calibration procedure with code that was run before
it was written down.

### Added

- **`decision-model-expert`, and three skills for typed decision models.**
  TypeSafe's Jev launched on 2026-09-15 as a replacement for any LLM used as a
  classifier: it returns a typed answer plus probabilities instead of prose.
  The agent finds the call sites where a model is asked a closed question. It
  then judges each one on whether anything downstream needs a confidence at
  all.
  - `typed-decision-models` (core) covers when the class fits and what the
    independent evidence says.
  - `typesafe-jev` covers the HTTP API, both SDKs and every framework
    integration, with code checked against the live docs on 2026-10-03.
  - `decision-model-calibration` covers corpus, ECE against its noise floor,
    temperature/Platt fits, option-order debiasing, conformal sets and which
    providers expose logprobs at all. Its code was run on simulated data with
    known over-confidence before it was written down.
- **Knowledge-base coverage for Jev and calibration, served by the
  `documentation` MCP server.** The technology `typesafe-jev` has ten topics:
  the API reference, both SDKs, Pydantic AI, LangChain, Vercel AI SDK, DSPy,
  two sets of ported cookbooks, and an evidence ledger. The technology
  `decision-calibration` has five: calibration, order bias, conformal sets,
  provider logprobs, and a runnable eval harness. All three skills now point to
  these topics. Every code block on those pages was quoted from a cited source,
  executed offline against mocks, or type-checked. Each page was then checked
  by a separate adversarial verifier.

## [1.18.0] - 2026-09-29

The eight domain MCP servers — database-query, docker-manager, api-tester,
api-explorer, log-analyzer, performance-profiler, code-quality and
security-scanner — were audited against their code, not their descriptions,
and rebuilt. The audit's headline was not missing features but wrong answers
presented as right ones: a scanner that crashed reported zero vulnerabilities,
a profiler measured its own wrapper's heap, and a linter wrapper fell back to
five regexes while calling the result a lint. Every server now reports a tool
that is missing, crashed or timed out as exactly that. All existing tool names
still work; the full tool lists are in the README's MCP Servers Reference.

### Security

- **database-query: a read-only query could write.** `SELECT 1; COMMIT; CREATE
  TABLE …` committed its write on PostgreSQL, because the "read-only" check was a
  prefix test on the SQL string. Multi-statement strings and transaction-control
  statements are now refused, and read-only is enforced by the database itself
  (read-only transactions, `PRAGMA query_only`). `restore` used to write with no
  guard at all; it now needs a writable connection and `confirm: true`.
- **security-scanner: trufflehog returned the raw secret** in its results, and
  trivy's partially-masked match was copied through. Neither reaches the model
  any more; gitleaks runs with `--redact`.
- **docker-manager: inspect returned `Config.Env` verbatim**, so any secret in a
  container's environment went straight into the model's context. Environment
  values are redacted unless `revealEnv` is set, and secrets passed in (build
  args, registry passwords, env values) are scrubbed from all output.
- **Shared SSRF guard** (`mcp-servers/shared`):
  - An "Invalid URL" error echoed the input, which for database-query is a URL
    carrying a password. It no longer does.
  - A hostname that failed to resolve was let through; it is now refused.
  - New `createGuardedLookup` re-checks the address a socket actually connects
    to, closing DNS rebinding; api-tester uses it for HTTP, WebSocket and SSE.
  - `assertWithinRoot` now resolves symlinks, so a link inside an allowed
    directory pointing outside it is refused.

### Changed

- **Loopback is allowed consistently.** The shared guard allowed the hostname
  `localhost` but refused `127.0.0.1` and `::1` — the same socket — which
  protected nothing and rejected the URL most dev servers print. All loopback
  forms are now allowed by default; `allowLoopback: false` (and api-explorer's
  `API_EXPLORER_ALLOW_PRIVATE_URLS=0`) blocks every one of them.
- **docker-manager `cleanup_unused` is a dry run by default**, and the preview
  lists exactly what the real prune would delete — it used to list only dangling
  images while the real run pruned every unused one, and could remove volumes in
  the same call. Deleting volumes now needs `includeVolumes: true`. The `force`
  parameter, which was never read, is gone.
- **database-query is described as what it is**: PostgreSQL, MySQL/MariaDB and
  SQLite. It was PostgreSQL-only while its metadata recommended it for MySQL,
  MongoDB and SQLite projects. MongoDB remains out of scope and says so.
- **`log-analyst` and `performance-expert` take their whole server**
  (`mcp__<server>__*`). They listed tools by name, so nothing added since was
  reachable. `sql-expert` gains the read-only introspection and diagnostic tools
  but deliberately not `execute_write` or `backup_restore`.

### Added

- **database-query**: MySQL/MariaDB and SQLite (via `node:sqlite`, Node 22.13+);
  several named connections (`DATABASE_URLS`), each read-only unless marked
  writable; `execute_write` (dry run unless confirmed); schemas, views, enums,
  functions, triggers and constraints; `search_objects`, `preview_table`;
  `find_slow_queries` from `pg_stat_statements` / `performance_schema`;
  `index_recommendations` and `health_check`; per-query timeout; schema diff and
  migrations covering indexes, constraints and enums; `EXPLAIN` no longer
  executes the query unless `analyze: true`.
- **docker-manager**: `docker_run`, `docker_exec`, `docker_cp`, `docker_build`,
  `docker_registry`, `docker_system`; container kill/pause/rename/top/port/diff/
  wait/health; image tag/push/history/search/save/load; network and volume
  create/connect/prune; Compose on a chosen project (`projectDir`, `files`,
  `projectName`, `profiles`, `envFile`), with exec, run, config and a fallback to
  standalone `docker-compose`; per-call timeouts, output caps, Docker contexts.
- **api-tester**: auth helpers (bearer, basic, API key, digest, OAuth2 with token
  caching), cookie sessions, environments and `{{variables}}`, JSONPath/schema
  assertions, `run_scenario` with value extraction, `validate_contract` against
  OpenAPI, `export_collection`, `graphql_request`, `websocket`, `sse_listen`,
  bounded `load_test`; imports Bruno, `.http`/`.rest`, HAR and Insomnia v5;
  form, multipart and raw bodies; Swagger 2 and OAS 3.1 throughout; the mock
  server validates requests and binds to 127.0.0.1.
- **api-explorer**: local spec files and git revisions as sources, runtime
  `add_api_source`, `discover_api_specs`, `match_api_operation`,
  `get_api_security`, `lint_api_spec`, `diff_api_specs` with breaking-change
  classification, `generate_api_request` snippets, and GraphQL, AsyncAPI 2/3
  and gRPC `.proto` exploration; full `$ref` resolution across files and URLs
  with explicit cycle and truncation markers.
- **log-analyzer**: `query_logs` (group-by, counts over time, top-k,
  percentiles), `mine_templates` (Drain), `access_log_stats`, `trace_timeline`,
  `detect_format`; directories, globs, rotated `.gz` files and live `docker`,
  `docker compose`, `kubectl` and `journalctl` sources; logfmt, zap, zerolog,
  logrus, Serilog, .NET, Rails, CRI, Docker json-file, Heroku, CloudWatch and
  OpenTelemetry formats; error fingerprints with new-vs-known against a baseline.
- **performance-profiler**: Go and .NET, py-spy sampling and attach, Node attach
  via the inspector; flame graph SVG and speedscope files kept on disk; heap
  snapshot diffs; A/B benchmarks with confidence intervals and a significance
  test; open-model load tests with thresholds and background jobs (`get_job`,
  `stop_job`, `list_jobs`); `save_baseline`, `list_baselines`,
  `compare_results`; `audit_web_vitals`; startup measured to readiness.
- **code-quality**: tree-sitter parsing for JS/TS/TSX, Python, Go, Java, Rust
  and C# (Sonar-spec cognitive complexity, Halstead, maintainability index);
  token-based clone detection including renamed identifiers; unused files,
  exports and dependencies; resolved import graph with tsconfig paths,
  workspaces and boundary rules; `check_types` (tsc, mypy, pyright),
  `analyze_coverage` (LCOV, Cobertura, JaCoCo), `quality_gate`; `changedSince`
  on every tool; SARIF output.
- **security-scanner**: recursive, multi-ecosystem dependency scanning through
  trivy or osv-scanner with native auditors as fallback (npm, yarn, pnpm, pip,
  cargo, go); `scan_iac`, `scan_licenses` with an allow/deny policy,
  `generate_sbom` (CycloneDX, SPDX); SARIF 2.1.0 output; diff-only secrets and
  SAST against a git ref; `check_tools` with per-OS install hints.
- Installed projects gitignore `.perf-profiler/runs/`; saved baselines stay
  tracked.
- Detection recognises Compose v2's `compose.yaml`/`compose.yml`, so a project
  using only those is offered Docker and has its compose-declared database found.

### Fixed

- **security-scanner**: a crashed, missing or timed-out scanner came back as
  zero findings. pip-audit output could not be parsed and audited the server's
  own Python environment; govulncheck always returned nothing; cargo-audit
  severity was read from a field that does not exist; npm reported the advisory
  range instead of the installed version; trivy never ran its misconfiguration
  scanner; gitleaks failed on Windows.
- **code-quality**: `check_style` fell back to four regex checks on almost every
  project — `npx.cmd` cannot be spawned on Windows, no linter got the project as
  its working directory, `fix` was ignored, Clippy never matched a file and
  Checkstyle always failed. Dead-code analysis reported every function on
  Windows as unused, and the import graph was empty for ESM TypeScript.
- **performance-profiler**: Node memory analysis measured the wrapper instead of
  the target; Java script profiling always returned nothing and counted every
  frame as self time; CPU profiles of long-running processes were never
  written; the env flags documented as `true` only accepted `1`; Windows spawned
  user arguments through `cmd.exe`.
- **log-analyzer**: the first line of every Java and Python stack trace was
  dropped, so every exception type read `Unknown`; an unparseable timestamp
  became "now" and landed in the wrong time window; format detection and
  `tail_logs` read whole files.
- **api-tester**: every body was forced to JSON, so forms, multipart and falsy
  bodies were sent wrong; recursive schemas overflowed the stack.
- **api-explorer**: resolving an endpoint mutated the cached spec, and framework
  detection confidence was always "high".
- **smoke-test-expert** told the model to pass `interval`/`maxRetries` to
  `health_check`, which has never accepted them.

### Removed

- **`release-checklist.yml`**, which opened a promotion checklist issue on every
  stable tag. It had produced three — v1.16.0, v1.16.1, v1.17.0 — all identical,
  none ever closed. The reminder was never the missing part: the copy already
  exists under `docs/release-promo/`. Three open issues for one piece of work
  look like a backlog without being one.

## [1.17.0] - 2026-09-21

### Fixed

- **`list_skills({ search })` found the right skill a third of the time.** It
  was one case-insensitive substring test over path, name and description, so a
  multi-word query — which is what a model passes when it repeats what the user
  said — almost never matched anything, because the phrase does not appear
  verbatim in any description. Measured against the real catalog with each
  skill's own `USE WHEN` trigger words, the friendliest input it will ever see:
  **32.2%**. Scoring the terms independently: **97.8%**, first-ranked in all but
  one case.

  This is the extended tier's only retrieval path on every assistant that cannot
  run a hook, and its failure mode is silent — an empty result reads as "the
  catalog has nothing on this", and the agent answers from general knowledge.

  `search` now ranks instead of filtering, best match first. The floor is
  adaptive: single-term matches are dropped once anything matches two or more
  terms, and kept when nothing does, so a one-word query still behaves as it
  always did. The term floor is two characters rather than three — `go`, `c#`,
  `ai` and `ml` are exactly the identifiers people search for, and a three-char
  floor turned "go concurrency" into "concurrency". skill-loader 1.0.0 → 1.1.0.

- **The skill-suggestion hook read only two levels of the catalog.** It scanned
  `<category>/<skill>` and stopped, while the server's own index walks the whole
  tree — so it suggested from 544 of 736 skills and silently ignored every
  bitcoin skill, all of which live under `bitcoin/<area>/<name>`. A miss looked
  exactly like "nothing matched". Found by the new retrieval eval, not by a
  test. The preloaded-skill check had the same shape of bug: it flattened a
  path with `replace('/', '-')`, which replaces only the first separator.

- **Codex had `skill-loader` configured and no idea what it was for.** Codex
  loads no agent files (`agentsSource: 'none'`), so the `## Extended skills`
  protocol written into every installed agent body never reached it — while
  `.codex/config.toml` gave it the server. The protocol is now also emitted
  into the generated `AGENTS.md` section, which Codex reads natively, and only
  for targets that cannot receive the agent-body copy.

- **Lazy skill loading deferred skills to nowhere on a Cline-only install.**
  Cline's MCP config is user-global — a permanent gap — so `skill-loader`
  cannot be configured for it. Lazy mode there did not defer the rest of the
  catalog, it made it unreachable for the life of the project. An install where
  no selected target accepts project MCP config is now promoted to eager; in a
  mixed install, where another assistant justifies lazy, the Cline adapter
  reports the gap instead of leaving it silent.

### Added

- **`scripts/eval-skill-retrieval.mjs`** — measures the one step of skill
  retrieval that can be measured without a model: whether the matcher returns
  the right skill. It queries the real catalog with each skill's own `USE WHEN`
  trigger words, which is the strongest case a matcher will ever face, so the
  result is an upper bound. It exists because the reasoning for leaving the
  matcher alone was an assumption nobody had checked — and the first run
  contradicted it (see below).

- **A hook that suggests skills when delegating** (`suggest-skills.mjs`,
  `PreToolUse` with matcher `Task`). The extended tier depends on a model
  noticing, unprompted, that it lacks knowledge and then guessing a search term
  against hundreds of skills; both steps fail quietly. The hook is the one place
  code sees the task text before the model acts on it, so it runs the match
  itself and names the skills — the agent chooses whether to load a named skill
  rather than whether to go looking. Additive only: `additionalContext` carries
  the suggestion, and `updatedInput` appends to the subagent's own prompt when
  the input has a prompt field to append to, never replacing it. Fail-open on
  every malformed payload, since a suggestion is never worth a failed
  delegation.

- **Six more hook events in the dashboard.** The catalog offered five;
  `UserPromptSubmit` and `SubagentStart` — the only two places a script sees a
  prompt before the model acts — could not be selected at all. Added with their
  matcher semantics from the vendor reference, since an event whose matcher
  target is wrong fires on everything.

### Changed

- **`docs/ASSISTANT-FORMAT-REFERENCE.md` Part 5** gains six entries: whether a
  Cursor, Gemini, Copilot, Codex or Cline hook can inject context the model
  reads (the events are confirmed for all five; an output contract that reaches
  the model is not), and whether Claude Code's `updatedInput` applies to the
  `Task` tool. Until those resolve, every assistant keeps the model-driven
  protocol as its baseline and the hook layer is strictly additive.

- **Adding an agent from the Manage tab ignored the project's skill-loading
  mode.** `management.service.ts` always behaved as eager: it copied the
  agent's full skill set and passed no `extraMcpServers`. An agent added to a
  lazy project therefore came out unlike every other agent in it — skill
  directories the install had deliberately not written, no `skill-loader` in
  its `mcpServers:`, and none of the instructions for reaching the extended
  tier. It now recovers the mode with `recoverSkillLoadingMode`, the same
  helper reinstall and Sync already use.

- **An agent that restricted nothing came out restricted.** `grantSkillTool`
  pushed `Skill` onto the tool list unconditionally, and `toInstalledAgentContent`
  emits a `tools:` line whenever that list is non-empty. For an agent with no
  `allowed-tools` — every tool by omission, by design — that produced
  `tools: Skill`, an allowlist of exactly one. The shipped catalog is safe,
  since `validate-catalog.mjs` requires the field, but custom agents go through
  the same transform. Both `Skill` and the MCP tool patterns are now added only
  alongside an allowlist that already exists.

- **The extended skill tier was unreachable in practice, which is the default
  install.** `skill-loader` carries `isDefault: true`, so it is auto-included
  and `installation.service.ts:283-286` promotes the install to lazy mode
  whenever it is in the set. Lazy mode copies only `core_skills` to disk and
  leaves the rest of the catalog behind the MCP server. Two things then stood
  between an agent and that catalog:

  - **Nothing told the agent it was there.** The server was connected and its
    tools listed, but an agent rarely concludes on its own that it is missing
    knowledge — and if it does, it has to invent a search term against ~700
    skills, because the `extended_skills:` curated for it are discarded by
    `toInstalledAgentContent` and never reach the installed file. Exactly two
    agents had the protocol written by hand (`core/architect`,
    `core/code-reviewer`) and were the only two that could use the tier as
    designed. It is now generated into every installed agent in lazy mode:
    `groupByCategory` for the map, then `search`, then `load_skill` — with the
    warning that the match is a literal substring, so the term matters.
    Deliberately no list of the agent's own skills: the tier exists so an agent
    can reach something nobody configured for it, and an inventory would read
    as the boundary of what it may load.
  - **The tools were not in the allowlist.** `extraMcpServers` reached
    `mcpServers:` only, so the server was connected to an agent whose `tools:`
    never permitted `mcp__skill-loader__*` — and no agent in the catalog
    declares it, while 61 of them carry a restrictive allowlist naming other
    servers explicitly. The pattern is now added alongside the server, but only
    where an allowlist already exists: synthesising one for an agent that
    declared none would restrict an agent deliberately left open.

- **Installing an agent as an upgrade prerequisite crashed outside the packaged
  app.** `package-installer.service.ts` carried its own copy of
  `getDevSuiteDir`, and the copy's fallback branch read `__dirname` — which
  does not exist in an ESM module, and the server is `"type": "module"`. The
  branch runs whenever `DEV_SUITE_DIR` is unset, which is every machine running
  from a clone, and it threw a ReferenceError rather than returning a bad path,
  so nothing downstream could report it. It now imports the canonical helper.
  (The copy also checked the *resolved* path for `..`, after `path.resolve` has
  collapsed it — a check that could never fire.)

- **A failed job reported "Job completed successfully".** Three layers had to
  agree for this to be visible, and none of them did:

  - A multi-step job set `job.status = 'completed'` after its loop whatever the
    steps did. `result.success` was read only to broadcast a per-subtask event.
    So a chain whose first agent errored ran every remaining agent against its
    broken output — paying for each one — and then announced success. Each
    step's prompt is built from the previous step's output, so there was
    nothing to salvage by continuing; the run now stops at the failed step and
    says which one it was.
  - The dashboard's socket hook destructured `sessionId`, `recap` and
    `jobContext` out of `job_complete` and dropped the rest. Both
    `job_complete` and `chat_complete` have always carried `success`
    (`!message.is_error`).
  - `OrchestratorPanel` then hardcoded the outcome: the status text, the job's
    status, and `setRecapData({ success: true, … })` — on a recap card whose
    own component already knows how to render a failure in red with a ✗.

  `job_complete` also carries `error` now, so the panel can say which step
  failed rather than just "failed".

- **The Usage panel reported $0.00 against a billed account.** Three
  independent faults, each of which degrades to a zero, so none of them could
  be seen:

  1. The request was built from parameters the Anthropic Admin API does not
     define — `start_date`, `end_date`, `bucket_size`. The API ignored them and
     answered with its own default window.
  2. The response was parsed as a flat list of items carrying `input_tokens`
     and `total_cost_usd`. Both endpoints return *time buckets*
     (`data[].results[]`), with `uncached_input_tokens`, split cache-creation
     figures, and an `amount` string denominated in the lowest currency unit.
     Every field read missed and fell through `?? 0`.
  3. The server returned one flat month-to-date report while the dashboard read
     `summary.cost.today.totalCostUsd` — a shape it never produced. So the
     tiles rendered zeros and the alert strip affirmed "All thresholds clear"
     from data it had not read.

  The request now uses `starting_at`/`ending_at`/`bucket_width` with daily
  buckets and follows `next_page`; the parser follows the published schemas;
  and the summary carries a real `today` and `monthly` window
  (`UsageWindow<T>`), which is the shape the client already expected.

- **A "$50/day" cost alert compared today against the whole month.** The daily
  figures fed to the evaluator came from `getDailyTotal`/`getDailyTokens`,
  whose own comment conceded they returned the period total "as an
  approximation". A daily threshold therefore fired on the month-to-date spend
  and stayed fired for the rest of the month. Both helpers are gone; each
  metric now reads the window it names.

- **The month-to-date window started a day early east of Greenwich.** The month
  boundary was built with `new Date(y, m, 1)` — local midnight — while every
  other date in the service is a UTC calendar date and the API's buckets are
  UTC days. Now `Date.UTC`.

- **Every deep link in the Usage panel lost its icon once the panel worked.**
  The dashboard switches on `DeepLink.icon` and draws nothing for an unknown
  value; the server's four links declared no icon, and they replace the
  client's own defaults as soon as an Admin API key is configured. The server
  type now requires the icon.

- **Client usage types promised fields nothing can fill.** `UsageReport`
  declared `totalRequests` and `ModelUsage` declared `requestCount`; the Admin
  API's usage report carries no request count at all. `CostBreakdown` was also
  missing `codeExecutionCostUsd`, which the server does send.

- **New-component discovery never fired.** `ManagePanel` fetched
  `/api/management/new-components`, but management routes are mounted at `/api`
  (`routes/index.ts:41`), so the router-relative path *is* the public path. Every
  call 404'd, and a bare `catch {}` marked "Non-critical — silently ignore"
  meant nothing ever said so: the badge simply never appeared, which is
  indistinguishable from "no new components". The sibling call two functions
  down always had it right.

  This falsified CLAUDE.md's own manual-verification item — *"New-component
  discovery works (add agent to dev-suite, reopen dashboard, verify
  notification)"* — and quietly wasted the `availableAtInstall` catalog snapshot
  the installer records for exactly this purpose. The catch now logs; a missing
  badge still must not break the panel.

  The same wrong prefix had propagated to two more places: the endpoint table in
  `commands/reconfigure.md` (written in 6a6ec02, where every one of the six
  documented paths 404'd) and the doc comment on `NewComponentsResponse` in both
  synced copies of `types/api.ts`. One original mistake, three sites, one fix.

- **An unparseable MCP config was filed under "Nothing to do."** The skip entry
  `installation/mcp-config-file.ts` returns when it refuses to touch a malformed
  `.mcp.json` carried no `kind`, and an absent `kind` defaults to `limitation` —
  whose card reads "No equivalent mechanism exists. Nothing to do." A stray
  comma means no MCP server reaches that assistant at all, which is about as
  actionable as a finding gets. Now `action-required`, and the reason says to
  fix the syntax and re-run. (Introduced by the classification change earlier in
  this release; the copilot and kimi copies of the same branch were already
  correct.)

- **`CLAUDE.md` claimed detection identifies the Git provider.** It does not:
  `DetectionResult.gitProvider` is declared and never assigned anywhere. Git
  remote data comes from `git.service.ts`. The service map says so now.

- **Detected technologies that routed nowhere.** `NPM_AUTH_RULES` has detected
  `next-auth`, `passport`, `jsonwebtoken`/`jose`, Clerk and Supabase all along —
  and none of the five values had an entry in `STACK_TO_AGENTS`, so they added
  to `confidence` and were then discarded. `security-expert` ships in the
  catalogue and detection could never recommend it. Same for `sql-expert`: a
  database's `dbType` was looked up in `STACK_TO_MCP` only, so a Postgres
  project got the `database-query` server and never the SQL specialist.

  Also: `runtime` had a branch for `nodejs` and nothing else, so a Python
  project detected only from `requirements.txt` or `pyproject.toml` got no
  language agent at all.

- **Django and Flask projects were routed to the FastAPI specialist.**
  `STACK_TO_AGENTS` mapped `django` and `flask` to `fastapi-expert` — a
  different framework with different idioms — while `python-expert` shipped in
  the catalogue unused. `sqlalchemy` likewise pointed at `fastapi-expert`
  rather than the Python generalist.

  A new test asserts that **every agent id named in `STACK_TO_AGENTS` exists on
  disk**. That is the check that would have caught this class of bug: a missing
  or misspelled entry fails silently, because an unmatched key simply
  contributes nothing.

### Added

- **Rule templates now reach Cursor and Copilot.** A rule template is project
  prose — "every change gets a CHANGELOG entry" — with nothing Claude-specific
  about it, and both assistants have a mechanism for exactly that. Cursor gets
  `.cursor/rules/<id>.mdc` with `alwaysApply: true` and no `globs` (an "Always"
  rule); Copilot gets `.github/instructions/<id>.instructions.md` with
  `applyTo: "**"`. Both were reported as unsupported capabilities until now,
  which was never true of either: it was unimplemented, not impossible.

  Covered by golden-file tests, as `docs/ASSISTANT-FORMAT-REFERENCE.md` §3.3
  asks for in terms — every failure mode here is silent, because a rule with the
  wrong frontmatter key parses cleanly and simply never activates.

### Changed

- **Skipped capabilities are classified instead of being one amber list.**
  `SkippedCapability` gains a `kind`: `limitation`, `action-required`,
  `not-implemented` or `delivered-differently`, and the install groups them.

  Reporting them identically made dev-suite look worse than it is. "Codex only
  loads project MCP config in a trusted folder — run `codex` here once and trust
  it" is an instruction about a file that was written correctly, not a defect.
  "The guidance is summarised in AGENTS.md, which Codex reads natively" is a
  success reported as a failure. Both sat under the same warning heading as
  genuine platform dead ends.

  A real install for Cursor, Copilot and Codex now reports six entries of which
  exactly two are limitations, where before it reported eight undifferentiated
  warnings. The field is optional and a manifest written without it reads as
  `limitation` — the pessimistic default, which is how those entries already
  looked.

## [1.16.1] - 2026-09-20

Fixes and documentation only. Two of the three supported platforms could not
complete a first run, and fifteen skills were unusable by any consumer. Nothing
new was built, which is why this is a patch.

### Added

- **`npx skills add claude-dev-suite/claude-dev-suite` in the README**, above the
  clone. It installs the framework skills into whichever assistants are already
  on the machine, with no clone and no build — and no agents, no MCP servers and
  no configurator, which the README says plainly so the two paths are not
  confused. This is not a new channel: skills.sh already accounts for most of
  dev-suite's installs, it was simply undocumented here.

### Documentation

- **The Claude Code plugin/marketplace format is now specified in
  `docs/ASSISTANT-FORMAT-REFERENCE.md` (§3.1.1), with the conclusion that
  dev-suite will not ship one.** Three documented constraints each remove a
  different payload: a plugin cannot reference files outside its own directory
  (so it cannot reach the launcher or the configurator, and a symlink is
  dereferenced into the cache without bringing the build); MCP servers cannot
  ship because `dist/` is gitignored and a marketplace install performs no
  build; and agents cannot usefully ship because a project's `.claude/agents/`
  overrides same-named plugin agents. What is left self-contained is the skills,
  which `npx skills add` already distributes to all seven target assistants.

  Four new entries in the Part 5 unconfirmed register: the validity of
  `"source": "./"`, plugin-vs-project command precedence, whether the
  256 MiB / 20,000-entry ceiling generalises beyond command sources, and whether
  a Gemini CLI extension could carry a useful payload.

- **`presets/README.md` now records that the preset files have drifted.**
  Nothing reads them, so no gate validates them: across the nine presets, 18
  skill names resolve to no directory and 10 are ambiguous because presets name
  skills bare while skills live at `{category}/{tech}` — `java` alone matches
  four directories. Any future preset loader needs a disambiguation rule and
  must fail loudly on an unresolved name, or it will silently install a preset
  missing a third of its skills.

### Changed

- **`/sync-dev-suite` is deprecated and now delegates to `/reinstall-dev-suite`.**
  `scripts/sync-dev-suite.sh` predates the multi-assistant work: it knows only
  `.claude/{agents,skills,commands}`, `.mcp-servers/` and `.mcp.json`, never
  touches `.cursor/`, `.vscode/`, `.github/`, `.gemini/`, `.codex/`,
  `.clinerules/`, `.kimi-code/`, `.agents/skills` or `AGENTS.md`, and never
  updates `.dev-suite-manifest.json`. On a Cursor-, Gemini- or Codex-only
  project it did almost nothing while reporting success; on any project it left
  the manifest hashes stale, so the next drift check flagged the whole
  installation. `reinstall.service.ts` already does the job target-aware,
  transactionally, with backup, rollback and orphan removal. The script stays on
  disk for Claude-Code-only projects and now prints a deprecation banner.

- **`/reconfigure` no longer hand-edits `.dev-suite.json`.** It offered to change
  "automation hooks" and "documentation strategy" — neither key exists. Worse,
  editing the file directly bypasses `project-lock.ts`, `write-guard.ts`,
  `managed-file.ts` and manifest tracking, leaving an untracked project that
  `drift.service.ts` then reports as wholly modified; and the file is rebuilt
  from the install request on every install anyway. It now documents the real
  shape and drives the `/api/management/*` endpoints. It also no longer runs
  `find` over the parent directory, which scanned a first-time user's entire
  workspace.

### Fixed

- **Command documentation had drifted up to seven months behind the product,**
  and four commands stated things that were simply untrue. `commands/README.md`
  described a "CLI-based wizard" that does not exist and claimed every question
  used `AskUserQuestion` (`/init-project` only launches the dashboard); it said
  `/uninstall-dev-suite` "backs up user content" when `uninstall.ts` states in
  terms that uninstall takes no backup; and it described `/uninstall` as
  interactive and selective when it is a two-line alias to a non-interactive CLI
  whose only flags are `--project`, `--dry-run` and `--json`. The same rows were
  mirrored in the repository README.

  `commands/init-project.md` still carried content from February 2026: the wrong
  entry path (`./dev-suite/init-project.sh`, which assumes dev-suite is cloned
  *inside* the project), no Windows launcher, a hard-coded port that the
  launchers actually scan past, a four-item feature list instead of the real
  seven wizard steps, **no mention of multi-assistant targets at all**, a file
  tree omitting `AGENTS.md` — where routing now lives — and a stale table of
  nine MCP servers plus a "121+ technologies" count.

  `commands/generate.md` contradicted itself: it correctly stated that
  `.dev-suite.json` holds no path information, then instructed reading
  `project.isMonorepo`, `project.frontendPath` and `project.backendPath` from
  it. It now detects the workspace layout from the filesystem and points at the
  real spec-driven Codegen pipeline for contract-based generation.

  Also corrected: the hard-coded technology list in `commands/docs.md`, the
  missing `--drift` and `--promote` flags in `commands/reinstall-dev-suite.md`,
  the "Knowledge base" label on health check 6 (it checks the documentation
  server; the knowledge base is remote), the absent scope note saying
  `/health-check` validates the dev-suite checkout rather than a project's
  installation, and the missing PowerShell path in `commands/ui-wizard.md`.

- **The repository README documented `.dev-suite.json` keys that do not exist.**
  It showed a `project` object with `isMonorepo`, `frontendPath` and
  `backendPath`. Monorepo detection is real and does drive the wizard's
  recommendations, but it is never persisted: the installer writes only
  `version`, `installedAt`, `agents`, `mcpServers`, `rules` and `targets`.

- **`DevSuiteConfig` in `types/core.ts` declared the same fiction** — `stack`,
  `selectedAgents`, `selectedMcpServers`, `envVars` — none of which is written.
  Nothing used the exported type (`custom-agents.service.ts` declares its own),
  so it was pure misdirection. Replaced with the real shape in both the client
  and server copies.

- **15 SKILL.md files had no frontmatter at all, and were invisible to every
  skills consumer.** The Agent Skills spec makes `name` and `description`
  mandatory; `npx skills add` skips a skill that lacks them, so
  `skills/animation/`, `skills/graphics/` and `skills/codegen/` — three complete
  categories — were never published. Discoverable skills go from 720 to 736.

  `validate-frontmatter.mjs` could not catch it: it skips files with no
  frontmatter by design, so that READMEs and quick-ref pages pass. That
  exemption also covered SKILL.md. It now errors on a `SKILL.md` with no
  frontmatter block, while leaving every other file's exemption intact.

- **Windows first runs built zero MCP servers, and said nothing.**

- **Windows first runs built zero MCP servers, and said nothing.**
  `scripts/setup-mcp-servers.ps1` entered each server directory and ran
  `npm install && npm run build` there, where `setup-mcp-servers.sh` installs
  once at the workspace root. That can never work: `esbuild` and `typescript`
  are devDependencies of `mcp-servers/package.json` alone, so
  `scripts/bundle.mjs`'s `import { build } from 'esbuild'` cannot resolve from
  inside a workspace member. A child-scoped install lands 118 packages with
  neither of them; the root install lands 311 with both. Measured on a cold
  clone: 0 of 11 bundles before, 11 of 11 after.

  It was silent because `init-project.ps1` never checked the setup script's exit
  code and had no equivalent of the `MISSING_DIST` retry that `init-project.sh`
  has carried all along. The wizard ran, the user selected MCP servers, and the
  failure surfaced later — inside the assistant, as servers that refuse to
  start. Both the exit-code check and the retry are now present, and the retry
  builds with `npm run build -w <workspace>` from the root for the same
  dependency-resolution reason.

- **Stock macOS aborted the launcher about ten seconds in.**
  `setup-mcp-servers.sh` read the workspace list with `readarray`, a bash 4
  builtin; macOS ships bash 3.2 at `/bin/bash`, and `init-project.sh` invokes
  the script as `bash <path>`, so the shebang never selected a newer shell.
  Under `set -e` the resulting `readarray: command not found` took the whole
  launcher down with no explanation. Replaced with a `while read` loop that runs
  on 3.2. Anyone with Homebrew bash was unaffected, which is why it survived.

- **`/sync-dev-suite` copied the maintainer-only commands into user projects.**
  `scripts/sync-dev-suite.sh` iterated `commands/*.md` with no filter, so
  `release-promote.md`, `awesome-list-pr.md`, `community-draft.md` and the
  directory's own `README.md` were installed into every project that ran it.
  The TypeScript install path has excluded them via `MAINTAINER_ONLY` in
  `installation/commands.ts` all along; the shell path now honours the same
  list. Projects synced before this fix still have the four files in
  `.claude/commands/` and must remove them by hand — the script does not delete
  anything it finds.

- **Every setup run was a full rebuild.** Both setup scripts counted the
  `shared` workspace as missing its bundle. It is a source-only workspace with
  no build script — the root build passes `--if-present` — so it never emits
  one, which kept `NEEDS_BUILD` permanently true and reported a phantom failure
  in the summary. It is now reported as source-only and excluded from both the
  build trigger and the failure count.

- **A clean `npm install` could read as a failure.** `setup-mcp-servers.sh`
  tested `npm install 2>&1 | grep -v "^npm warn"`, which reports *grep's* exit
  code; grep exits 1 when it filters every line away, so an install whose output
  was nothing but warnings aborted the script. Now checks `${PIPESTATUS[0]}`.

- **No browser meant no dashboard on Windows.** `init-project.ps1` called
  `Start-Process "http://localhost:$port"` under
  `$ErrorActionPreference = "Stop"`, so on a machine with no default browser
  association — Windows Server, an SSH session — it threw and killed the script
  *before* the server was started. It is now best-effort with a fallback
  message, matching the `xdg-open`/`open`/`wslview` chain in `init-project.sh`.

## [1.16.0] - 2026-09-15

### Added

- **Four workflows that run the community side of the project without anyone
  remembering to.** Each automates something that had already been skipped at
  least once, and none of them posts anything anywhere on its own.

  `metrics.yml` snapshots the traffic API weekly into `docs/metrics/`. That API
  keeps a rolling 14-day window and discards the rest, so the question "did the
  README rewrite change anything?" was previously unanswerable by construction.
  It needs the `GH_TOKEN` PAT: the traffic endpoints require push access and the
  Actions `GITHUB_TOKEN` has no `administration` permission to grant, so the job
  fails loudly rather than committing an empty file.

  The snapshot is pushed with that same PAT rather than the Actions token: the
  `pull_request` rule on `main` names only the repository admin as a bypass
  actor, so a push authenticated as github-actions[bot] is refused by the
  ruleset.

  `contributor-queue.yml` keeps the `good first issue` queue from emptying — the
  README links that label, and a newcomer who finds an empty list does not come
  back — by opening a quick-ref issue for a skill that has none whenever the
  count drops below a floor. Candidates come from the filesystem, filtered
  against every issue ever opened, so nothing is proposed twice. Its second job
  labels an outside contributor's PR that has been waiting on a reply for 48
  hours, and clears the label as soon as the reply lands.

  `claim.yml` recognises a claim by the `/claim` token or by the phrasings people
  actually use — the first real claim this repository received was "I'd like to
  take this one", which a token-only match ignored, leaving the issue looking
  unclaimed while someone worked on it. It turns a claim into an assignment, or — for the
  majority of contributors, since GitHub only accepts assignees with write
  access — into a `claimed` label and a comment saying who has it.

  `release-checklist.yml` opens a promotion checklist when a stable tag is
  pushed, ordered so the release artefacts are verified before anyone is told
  the release exists. Pre-release tags are skipped.

- **A contributor entry point.** CONTRIBUTING.md opens with four tracks ordered by
  friction — a quick-ref guide for a skill that has none, a new skill, a new agent, a
  code fix — each with the validation command CI will run and an honest estimate of how
  long it takes. Three of the four need only Node: no `npm install`, no build. Until now
  the file told newcomers to look for a `good first issue` label on a repository that had
  no open issues at all.
- Issue templates for a **new skill** and a **new agent**, both asking the questions the
  catalog gate would otherwise fail the PR on (does the skill path exist, does the agent
  declare `allowed-tools`, does it need `Bash` or `Task`), plus a template chooser linking
  Discussions, the first-contribution guide, and the security policy.

### Changed

- **The dashboard no longer contacts Google to render itself.** `index.html`
  carried a `<link>` to fonts.googleapis.com, so a desktop app that loads its UI
  from disk made the user's machine reach out to Google on every launch — sending
  an IP address and a timestamp for two font families — and degraded silently to
  system fallbacks with no network.

  Inter and JetBrains Mono are now bundled through `@fontsource`, in the same
  weights the `<link>` requested. Vite emits them into `dist/assets` and the
  renderer reads them off disk, so there is no service to host and nothing for
  anyone to call: the build has zero remote references. All unicode subsets are
  kept rather than latin alone, since the UI renders the user's own project paths
  and file contents, and `@font-face` unicode-range still means only the subset in
  use is ever read. It costs 512 KB in a build measured in tens of megabytes, and
  the dashboard now looks identical offline.

  Both content security policies drop the two Google origins, so `style-src` and
  `font-src` are back to `'self'` on the Express server and in Electron's injected
  headers. A test pins all of it — the markup and both policies — because the
  reintroduction is a one-line `<link>` or a CSP relaxed "to make the font work".

- **`refetch()` from `useApi` now forces a network request and writes the fresh
  response back into the cache.** It was `fetchData`, which took the cache branch
  like any other read, and caching is on by default with a 30s TTL — so a manual
  refetch inside that window resolved from the cache and never reached the server.

  The evidence it was a bug rather than a policy was already in the tree:
  `useReleaseCheck`'s `recheck` called `invalidateCache('/api/release-check')` by
  hand immediately before `refetch()`. The one caller that wanted a fresh manual
  refetch had written the workaround itself, because the hook would not do it.
  That line is now redundant.

  Bypassing alone would not have been enough — it would leave the stale entry for
  the next read to serve — so the fresh response overwrites it. `forceRefresh` was
  no answer either: it is a hook-level option, so a caller reaching for it disables
  caching for every read of that hook rather than just the refresh. The cached
  behaviour is still reachable per call with `refetch({ force: false })`, and no
  existing call site needed changing: they all call `refetch()` bare, which is the
  behaviour they already assumed.

- **vitest 5 across all three workspaces**, as one change rather than the five
  dependabot proposed. `vitest` and `@vitest/coverage-v8` share a major and CI
  never runs `test:coverage`, so a half-bumped pair would have merged green and
  broken coverage silently. In `mcp-servers` the root and its twelve members each
  declare vitest, and raising only the root leaves npm unable to resolve the graph
  at all (`Cannot read properties of null (reading 'edgesOut')`).

  The migration it required: vitest 5 fails a file containing a `vi.mock()` call
  that is not at the top level, where vitest 4 hoisted it silently. Seven such
  calls sat inside `beforeEach`/`beforeAll` in two security test files. Moving
  them changes nothing about when they run — the hoist was already happening —
  and it is what keeps those files loading under 5. The suite total is unchanged
  either side of the bump: 97 files, 2745 passed, 6 skipped.

- The README now leads with what dev-suite does and a diagram of where its output lands,
  instead of a table of contents. The quick start is above the fold and the badge row
  carries CI status and the count of open good first issues.
- The welcome bot points first-time contributors at the good-first-issue list and the two
  validation scripts; the stale bot now leaves `help wanted` issues open, since a
  long-lived one is the point.

- **A PR that closes someone else's claimed issue now says so on arrival.** `claim.yml`
  recorded who owns an issue but nothing checked the other direction, so #224 was opened
  against #223 the same day #223 was claimed and assigned — by a different contributor,
  who found out a day later. The cost of that lands on the contributor, not on the
  maintainer, and a late comment does not give the evening back.

  The check reads both halves of "taken", because they are not the same thing: an
  assignee, and the `claimed` label that `claim.yml` falls back to when GitHub refuses
  the assignment — which it does for an account that has never interacted with the
  repository. Reading assignees alone would miss precisely the first-time contributor
  the fallback exists for.

  It rides the existing daily cron rather than `pull_request_target`. Answering a fork's
  PR on arrival needs a write token on a trigger controlled by untrusted input, and the
  notice lands after the work was written either way — the day of latency costs a
  contributor further iteration on a PR that will not merge, not the evening that was
  already spent. That trade buys the check zero new attack surface.

  The comment is posted once per PR, so an edit to the body does not stack another copy
  onto someone who already read it, and only GitHub's nine documented closing keywords
  count: a bare `#223` links a thread without closing it.

- **The maintainer's personal identifiers are out of the tracked files.** A privacy
  sweep over the working tree and all 8997 objects in the history found no real
  credential anywhere, but four files carried personal data that served no purpose:
  a note in `docs/kb-audit-2026-07.md` naming the maintainer's personal `gh` account,
  a full `C:/Users/<name>/OneDrive/...` path in `test/TESTING-GUIDE.md`, and the same
  Windows username in five path fixtures across two test files. The fixtures now use
  `testuser`, which is what they always meant. The community and release-promo commands
  sign off as the maintainers rather than by first name.

## [1.15.0] - 2026-09-05

### Added

- **Three knowledge-base articles that no upstream publishes**, registered as
  KB-only entries (`local`, no `url`). Tier 1 added references to indexes the
  tool authors maintain; these are the cases where following that rule would
  mean pointing at nothing, because the comparison itself is the content.

  `code-review/default-analysis-by-language` — what each language's toolchain
  reports out of the box, ordered by how much of the review is already done for
  you. Rust at one end, where restraint is the skill; SQL at the other, where
  the reviewer *is* the analysis. Each section names the config file to read,
  because the same finding is essential or noise depending on one line of it.

  `sql-fundamentals/engine-differences` — the differences that change what a
  query *means*: REPEATABLE READ on MySQL against READ COMMITTED everywhere
  else, `UNIQUE` accepting one NULL on SQL Server and many elsewhere, Oracle
  treating `''` as NULL, MySQL's case-insensitive default collation, and which
  DDL rewrites a table or blocks writes.

  `nodejs/runtime-failure-modes` — the failures that produce no error, no
  warning and no failed test. Including the two that only fail *outside*
  development, which local testing actively confirms as working: `process.exit()`
  truncates stdout when it is a pipe rather than a TTY, so a CLI loses its output
  exactly when used in a script; and module-scope state is per process, so under
  `cluster` a rate limiter allows N times its limit and a lock locks nothing.

  `tests/fetch-docs-live.test.ts` pins the url-less list for the same reason its
  sibling pins the local-less one — a KB-only entry must be a deliberate act,
  not a forgotten field. It failed correctly and is updated.

- **Authoritative analyser references behind the `review/*` skills.** Each
  review skill carries a table of what the toolchain already reports, and that
  half is the one that dates: a rule moves in or out of a default set with the
  tool, not with us. Only three of the eleven languages had anything in the
  documentation index backing it — `ruff`, `eslint` and `clang-tidy`.

  Added `go-quality`, `rust-quality`, `java-quality`, `dotnet-quality`,
  `kotlin-quality` and `swift-quality`, extended `cpp-quality` with the GCC
  warning set and the sanitizers, `ruff` with `settings` (where `select` is
  decided), and `typescript` with `tsconfig` — the two settings that matter most
  for review, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`, are
  not in `strict`.

  Every new entry is **live-only** on purpose. `DocEntry.local` is what makes
  `fetch_docs` attempt a sparse checkout, so naming a file the knowledge base
  never wrote costs a failed checkout and an error log on every request. More
  to the point: these indexes are maintained and versioned by the tool authors,
  and a copy of ours would diverge from the tool the reader is running — the one
  thing that must not happen when the question is "did the linter already report
  this?". The pinned live-only list in `tests/docs-index.test.ts` is updated
  accordingly, which is that guard working as designed.

  Each skill now points at its index from directly under the table, so the
  reader can check the version their project pins rather than the one the skill
  was written against.

- **Per-language review skills, starting with `review/go`.** A reviewer's
  leverage is what the toolchain cannot say, and a general-purpose model spends
  most of a Go review re-deriving what `errcheck` and `go vet` already print.
  The new `skills/review/<language>/` category carries the delta explicitly:
  the defects that survive the compiler, `go vet` and a default golangci-lint
  run — a typed nil landing in an interface, a lock held across a blocking
  call, a sub-slice handed to a second owner, `defer` in a loop over unbounded
  input — and, just as deliberately, a table of what the tools *already* report
  so the review stays silent about those.

  Wired into `code-reviewer` as an **extended** skill, so it costs nothing until
  a Go diff appears; the agent loads the one matching the language and pays for
  no others. `languages/go` gained a routing note pointing review work here,
  since the skill for *writing* Go is the wrong one for critiquing it.

- **`review/typescript`**, the second language in the review category. Two
  things make TypeScript different from Go here. The compiler's strictness is a
  *setting*, so the skill carries a config table: `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes` are **not** in `strict`, which means array access
  lying about presence is invisible in most projects. And the rules that would
  catch floating promises are type-aware only, so they never ran unless the repo
  enabled `parserOptions.project` — worth checking before assuming a clean lint
  means clean async.

  The checks are the ones that survive `tsc --strict`: an `as T` laundering an
  unvalidated payload, a type predicate whose body does not establish the type
  it claims, `Promise.all` where partial failure is normal, an `async` callback
  handed to `forEach`, a spread treated as a deep copy.

- **`review/python`**, the third language. The crux here is that **ruff's
  default rule set is `E4, E7, E9, F`** — far narrower than its reputation
  suggests. Mutable default arguments (`B006`), naive `datetime.now()` (`DTZ`),
  blocking calls inside `async def` (`ASYNC`) and `shell=True` (`S`) all live in
  opt-in families, so in a project that never widened `select` those are the
  reviewer's job, not the linter's. The skill says to settle that from
  `pyproject.toml` once, rather than guess per file.

  Two of the checks fail silently, which is why they earn the space: a coroutine
  never awaited warns only at garbage collection, on stderr, at an unrelated
  moment that logging configs routinely swallow; and `asyncio.create_task` whose
  result is discarded can be collected mid-flight, because the loop holds only a
  weak reference — intermittently, under load.

- **`review/java`**, the fourth language. Java's trap is the inverse of
  Python's: its static analysis is not narrow by default, it is **absent** by
  default. `javac` alone reports very little, and SpotBugs, ErrorProne and
  NullAway are separate build steps a plain Spring Boot starter does not have —
  so `equals` without `hashCode`, boxed `==`, and string comparison by reference
  are review findings in most projects rather than tool findings.

  The checks lean where Java's defaults surprise: an `Optional` reintroducing
  the null it replaced, `stream.toList()` (immutable since 16) mutated
  downstream, a JPA entity whose `equals` uses a generated id that is null
  before persist and changes on flush, a `ThreadLocal` never removed on a pooled
  container thread — which leaks the previous request's context into the next
  one — and `synchronized` around I/O inside a virtual thread, the one construct
  that pins the carrier and defeats the model.

- **`review/rust`**, the fifth language, and the one that argues hardest for
  restraint. `rustc` plus a default clippy run already covers most of what a
  reviewer would flag elsewhere, so here the "already covered" table is long and
  the check list is short — reviewing Rust as if it were C++ produces almost
  entirely noise.

  What is left clusters in the four places the compiler cannot reach by
  construction: `RefCell` moving an aliasing error from compile time to a
  runtime panic, an `Rc` cycle the borrow checker is perfectly happy with and
  reference counting can never collect, a lock held across an `.await`, and
  `unsafe` whose invariant is not written down.

  One finding is profile-dependent rather than code-dependent: overflow checks
  are on in debug and **off in release**, so an unsigned subtraction panics
  under `cargo test` and wraps silently in the binary users run.

- **`review/cpp`**, the sixth language and the one with the widest gap between
  what compiles and what is correct — which is precisely why it needed a stated
  discipline. Listing undefined-behaviour categories is not a review, it is a
  textbook, so the skill scopes itself to one thing: **a lifetime or ownership
  claim the code makes and nothing checks.**

  Two project settings decide how much the toolchain said before the reviewer
  did, and neither is a language fact: warnings are **off by default**, so a
  CMake project that never sets `-Wall -Wextra` compiles almost silently; and
  sanitizers turn most of these into loud failures, but only on **executed
  paths**, so an untested branch is exactly where they survive.

  The checks are concrete rather than categorical: an unnamed `lock_guard`
  temporary that unlocks at the semicolon, a `string_view` into a temporary, a
  range-for over a *subobject* of a temporary (which C++23 did not fix), an
  owning raw pointer whose implicit copy double-frees, a `shared_ptr` built from
  raw `this` creating a second control block, and a moved-from object read
  afterwards — valid but unspecified, so sanitizers stay silent and the bug
  reproduces on one standard library and not another.

- **`review/kotlin`**, the seventh language. Kotlin's compiler closes Java's
  largest hole, so what remains concentrates in the two places its guarantees
  stop. **The Java boundary**: a platform type (`String!`) is not nullable and
  not non-null, it is an opt-out — the compiler accepts both uses, so on that
  line Kotlin's central guarantee does not apply, which covers everything
  arriving from unannotated JPA entities, Jackson and older SDKs. **Structured
  concurrency**: `GlobalScope` is the documented way to opt out of it, and
  `catch (e: Exception)` inside a coroutine also catches `CancellationException`,
  turning a cancelled job into one that keeps running and reports a spurious
  error.

  Also included: `lateinit` moves a check the compiler was doing into a runtime
  exception you chose, `runBlocking` on a dispatcher thread can deadlock waiting
  for the pool it occupies, and a `private` constructor does **not** close a
  `data class` — the generated `copy` stays public and re-exposes it.

- **`review/csharp`**, the eighth language. C# ships a large analyzer set in the
  SDK, but its two most valuable guarantees — nullable reference types and
  warnings-as-errors — are **opt-in per project**, so the review starts by
  reading the `.csproj`. With `<Nullable>` disabled there are no null guarantees
  at all, and that is one architectural comment rather than a per-line campaign.

  Two places the skill is deliberately precise, because the superficial review
  gets them wrong. `ConfigureAwait(false)` matters in libraries and is **noise**
  in an ASP.NET Core app, which has no synchronization context. And the captured
  loop variable was fixed for `foreach` in C# 5 — it is the three-clause `for`
  that never changed and is still the one worth flagging.

  The finding nothing reports: a `CancellationToken` accepted and never
  forwarded. The signature promises cooperative cancellation, the body does not
  deliver it, and to the compiler the parameter counts as used.

- **`review/sql`**, and it inverts the category's usual balance. Every other
  language has a compiler or a linter that checked *something* first; SQL has
  none that checks **meaning**. The parser accepts anything well-formed and
  `sqlfluff` checks layout, so a query returning the wrong rows and one
  returning the right rows are equally valid to the whole pipeline. The "already
  covered" table is therefore the shortest in the category, and deliberately so.

  Three themes carry it. **NULL is not a value**: `NOT IN (subquery)` returns
  *zero rows* when the subquery yields a single NULL, which reads as a data
  problem rather than a logic one. **A query is only correct at the isolation
  level it actually runs at**: check-then-act is safe under SERIALIZABLE and
  nowhere else, and the defaults differ per engine — READ COMMITTED almost
  everywhere, REPEATABLE READ in MySQL. **The plan decides the cost**: a
  function or an implicit cast on the column side of a predicate silently
  disables the index while still returning the right answer.

  Also covered: pagination whose `ORDER BY` is not unique, so a row can appear
  on two pages or none; a second one-to-many join inflating an aggregate into a
  plausible wrong total; and the N+1, whose SQL is individually fine because the
  defect lives at the ORM boundary.

- **`review/swift`**. The compiler is strong on nullability and exhaustiveness,
  so what remains sits in the two things it does not model by default: **object
  graph lifetime** — ARC frees nothing in a cycle and reports nothing, so a
  stored escaping closure capturing `self` leaves a controller that is never
  deinitialised and keeps handling events after dismissal — and **concurrency**,
  whose checking is a per-target setting rather than a language guarantee. Under
  Swift 5 with minimal checking every data-race finding here is unreported.

  The subtlest check is actor re-entrancy: actors guarantee no *simultaneous*
  execution, not that a method runs atomically, so a check-then-`await`-then-
  mutate sequence can interleave at the suspension point — and the compiler does
  not mention it even under strict concurrency. Also covered: `[weak self]`
  followed by a force unwrap, which crashes in exactly the case the capture list
  was written for, and an unstructured `Task { }`, which does not inherit
  cancellation from the scope that created it.

- **`review/nodejs`**, the one entry that is not a language. It sits beside
  `review/typescript` rather than duplicating it: type and syntax findings stay
  there, and this covers defects that exist only because the code runs on a
  single-threaded event loop with an async I/O layer. The organising fact is one
  process, one thread for your code — almost every check is a way of occupying
  that thread or of losing track of work scheduled on it.

  Four of the runtime's most expensive mistakes have **no diagnostic at all**:
  blocking the event loop, a stream written faster than it drains, a listener
  added per request, and a callback invoked twice. Two more fail only outside
  development — `process.exit()` truncates stdout when it is a pipe rather than
  a TTY, so a CLI loses its output exactly when used in a script; and
  module-scope state is per *process*, so under `cluster` or PM2 a rate limiter
  allows N times its limit and a lock locks nothing.

  It also carries the distinction that removes most false positives in Node
  review: `readFileSync` on the startup path is usually correct and deserves no
  comment; on the request path it stalls every concurrent request, including
  unrelated endpoints.

### Changed

- **`code-reviewer` selects review skills by what the diff contains**, not by
  file extension. The instruction was written when `review/go` was the only such
  skill and said "`review/go` for Go, and so on" — which does not describe two of
  the eleven that now exist. `review/sql` applies to queries wherever they live,
  including SQL embedded in application code or generated by an ORM, and
  `review/nodejs` stacks *with* `review/typescript` rather than replacing it,
  since one covers the language and the other the event loop. The body no longer
  enumerates the languages: `extended_skills` is the authoritative list, and
  duplicating it there was one more place to go stale.

### Fixed

- **168 index entries declared a knowledge-base article that has never existed.**
  Each named a `local` path, so every request paid a failed sparse checkout and
  an error log before falling through to `url` — precisely the waste the
  `DocEntry.local` doc comment describes, in the past tense, as the way those
  topics "used to be spelled".

  They were not lost or stranded on a branch: the knowledge base has two
  branches and thirty-one commits, and `git log --all` finds **no commit
  touching any of them**. Whole technologies — `astro`, `bun`, `deno`, `nuxt`,
  `remix`, `fastify`, `django`, `flask`, `solid`, `nx`, `opentelemetry` — were
  added to the index with the articles left for later, and later did not come.

  Dropping `local` from those entries states the truth and skips the checkout.
  Nothing is lost: all 168 carry a `url`, so they were already being served from
  the official upstream — which for these frameworks is better than a copy of
  ours would be, and does not drift from the version the reader is running. That
  is the same reasoning the analyser references were added under.

  The pinned live-only list in `tests/docs-index.test.ts` goes from 43 to 211
  entries, and its comment now records why most of it is a correction rather
  than a series of choices.

- **An `-rc` tag published as a stable release, and the updater offered it.**
  `release.yml` called `gh release create` with no `--prerelease`, so
  `v1.14.0-rc.1` became the repository's "Latest" release, and anyone on 1.13.0
  would have been offered an rc as a stable update.

  `autoUpdater.allowPrerelease = false` is set (`electron/updater.cjs`) and does
  **not** protect against this. With it false, `GitHubProvider` calls
  `getLatestTagName()`, which for github.com requests `/releases/latest` — and
  GitHub excludes from that endpoint only the releases *flagged* as
  pre-releases. The judgement is delegated entirely to that flag; nothing in
  that path parses the semver pre-release component of the tag. An unflagged
  `-rc.1` is therefore indistinguishable from a stable release to the updater.

  The workflow now flags any tag containing a hyphen (semver's pre-release
  marker) and, for robustness, re-flags an existing release created before this
  guard. `v1.14.0-rc.1` has been marked retroactively; `v1.13.0` is "Latest"
  again.

## [1.14.0] - 2026-09-05

> Shipped only as `v1.14.0-rc.1`, whose purpose was validating the Node 22
> release pipeline on all three runners. Fifteen commits landed before it was
> promoted, so this content ships inside 1.15.0 rather than under its own
> stable tag. The section is kept as written rather than folded upward: a
> dated entry rewritten to absorb later work is how a changelog stops being
> trustworthy.

### Changed

- **A dev-suite install is now committable, so a clone arrives working.** The
  generated MCP config was written with absolute paths — `C:\Users\<whoever
  installed it>\...` — while `.mcp-servers/`, the bundles those paths point at,
  was unconditionally gitignored. Both decisions were defensible alone and
  disastrous together: the file that *was* committed pointed at a directory that
  never was, so every teammate who cloned the repository got servers that failed
  to connect, with no fix short of installing dev-suite themselves. The reasoning
  behind the ignore ("regenerable build output") quietly assumed every checkout
  runs an install; a teammate who clones does not.

  Three changes make the pair portable and land together, because none of them
  is worth anything alone:

  - **Paths.** Each writer renders the bundle path with its own surface's
    *confirmed* project-root token — `${CLAUDE_PROJECT_DIR:-.}` for Claude Code,
    `${workspaceFolder}` for Cursor and the VS Code surface — and leaves it
    project-relative where no token is documented (Copilot CLI, Kimi, Gemini,
    Codex). Nothing is implemented against a mechanism sitting in Part 5 of
    `docs/ASSISTANT-FORMAT-REFERENCE.md`.
  - **Secrets.** An env var the catalog marks `secret: true` is written as a
    reference to the ambient variable, not a literal: `${VAR}`, `${env:VAR}`,
    `$VAR`, and for Codex the `env_vars` forward-list, which names the variable
    instead of storing it. Non-secret configuration (`KB_CACHE_TTL`, a pool size)
    stays verbatim — that is configuration a team wants to share. The one gap is
    deliberate: `${env:VAR}` in `.vscode/mcp.json` is unconfirmed, so that file
    keeps the literal and `installation/gitignore.ts` keeps ignoring it, since
    that scan reads the bytes actually on disk rather than inferring.
  - **Bundles.** `.mcp-servers/` left the ignore list, and an install now copies
    only what running a server needs (`dist/`, `metadata.json`, `package.json`,
    and skill-loader's `skills/`) instead of the whole package — `src/`,
    `tests/`, `scripts/` and the tsconfig no longer land in someone else's
    repository.

  Consequences worth knowing: the reinstall verification no longer demands an
  absolute path — that is now the one shape the entry must *not* have — and
  instead resolves each entry and checks the bundle is really there. A git
  worktree now checks out the bundles like any other tracked file, so
  `materializeLocal()` no longer has to borrow them from the main checkout. The
  cost is repository size: roughly 1 MB per server, ~3.5 MB for `documentation`,
  and ~7.8 MB for `skill-loader`, most of which is the markdown skill payload
  that lazy loading exists to serve.

- **Fifteen pending dependency updates applied as one verified batch**, across
  `mcp-servers`, the dashboard and the dashboard server. Notably TypeScript
  5.9.3 → 7.0.2: the new compiler removed `baseUrl`, and the server's `paths`
  were already written relative to the config, so dropping it leaves module
  resolution unchanged.

- **A second batch of fifteen dependency updates**, this time including six
  major bumps, each verified rather than taken on faith: Electron 40 → 44,
  jsdom 24 → 30, zod 3 → 4 across nine MCP servers, `@types/node` 25 → 26,
  `open` 10 → 11 and the Claude Agent SDK 0.2 → 0.3.

  Two needed more than a version change. **zod 4 removed the single-argument
  `z.record(valueSchema)` overload** — the key schema is now mandatory, so
  `z.record(z.string())` read its lone argument as the *key* type and inferred
  an unknown value type, breaking the build of `api-tester` and
  `performance-profiler`. All six call sites meant `Record<string, string>`
  (HTTP headers, template variables) and now say so explicitly.

  **Electron was verified by building the installer, not by CI**, which runs no
  Electron step at all: a green pipeline says nothing about the desktop app.
  The NSIS build produces the full Windows artifact set on 44.

### Fixed

- **Two callers could hold the same knowledge-base clone lock.** Judging a lock
  stale and acting on it are two steps against a *path*. The reclaim stole the
  stale directory with a `rename`, and because `rename` is atomic the code
  argued exactly one waiter could win it — but atomicity of the operation says
  nothing about the identity of what it moves. Every waiter reads the same stale
  owner file before any of them acts; the first renames it away and re-creates a
  fresh lock, and the ones whose rename lands a moment later carry off *that*
  lock and then take it themselves. CI caught it as `expected 2 to be less than
  or equal to 1`. A stale lock is now adopted in place: nothing removes the
  directory, so no `mkdir` can win against a live holder, and the hand-off is
  serialised by a marker created *inside* the lock — winning it proves we hold
  the directory we judged rather than merely its name.

### Internal

- **The `e2e` status check was required but could never report.** It was moved
  off the PR gate in #65 and left as `workflow_dispatch`, while the branch
  ruleset went on requiring it — so every pull request since sat in `BLOCKED`
  regardless of its CI. Removed from the required checks; E2E stays manual.

- **The test workflows moved to Node 22.** `jsdom` 30 pulls in `undici` 8,
  which calls `worker_threads.markAsUncloneable` — absent from the Node 20 the
  workflows pinned, so every Vitest worker died during setup with
  `TypeError: webidl.util.markAsUncloneable is not a function`. It read as a
  jsdom incompatibility and was not one: the same branch on Node 22 passes the
  frontend suite whole. Node 20 was deprecated on GitHub Actions regardless —
  every run already logged that the actions were being forced onto Node 24.

## [1.13.0] - 2026-09-02

### Security

- **A custom skill's rename target was not confined to the skills directory.**
  `updateCustomSkill` asserts its `skillId`, but `name` — the rename target —
  went straight into `path.join` and on to `renameSync` and `writeFileSync`. The
  update route's Zod pattern rejects a separator, so this was not reachable
  through the API; the point is that the service was depending on its caller for
  the guarantee the id assertion beside it exists to state. The computed path now
  goes through `validatePathWithinBase`, which confines it without re-validating
  the name, so every name the route accepts keeps working.
- **A generated file could be written outside the project through a symlinked
  directory.** `codegen.service.ts` confined its writes with
  `resolvedFilePath.startsWith(resolvedProject + path.sep)`, a comparison
  between paths neither of which had been canonicalised — an intermediate
  directory that is a symlink satisfies the prefix and redirects the write
  anyway. It now goes through `validatePathWithinBase`, the same guard the
  installation pipeline uses, which realpaths the deepest existing ancestor
  before deciding and refuses a path it cannot canonicalise. The write uses the
  value the guard returned, not the one it was handed.
- **Two path traversals reaching destructive filesystem calls.** Custom
  agent/skill ids (`agentId`, `skillId`) were validated on the *create* path and
  nowhere else, so `DELETE /api/custom-skills/..%2F..%2Fsrc` reached a recursive
  `rmSync` outside the project and the rename path reached a `renameSync` of an
  arbitrary directory. The hook endpoints had the mirror problem: `repoPath` was
  joined onto the project without any check, and `path.join` resolves `..`
  rather than rejecting it, so hooks could be installed into or deleted from a
  repository elsewhere on disk. Both now go through one shared assertion
  (`assertValidComponentId`, `resolveRepoPath`), plus a Zod pattern at the route
  boundary so a bad id is a 400 before any handler runs.
- **SSRF: `api-tester` followed redirects unchecked.** Only the initial URL was
  validated and `fetch` defaults to `redirect: "follow"`, so a public URL
  answering `302 Location: http://169.254.169.254/…` was fetched with no further
  check. Each hop is re-validated now, matching the policy
  `performance-profiler` already applied.
- **SSRF: one guard instead of three.** The three implementations differed in
  strength — `api-tester`'s let every non-loopback IPv6 through (`fc00::/7`
  unique-local, `fe80::/10` link-local) and never decoded decimal/hex/octal IPv4
  literals, so `http://2852039166/` reached the cloud-metadata endpoint. All
  servers now use `@dev-suite/shared`, which handles both.
- **The orchestrator's MCP WebSocket accepted job submissions from anyone.**
  `dashboard-bridge` called `listen(port)` — binding `0.0.0.0` — and accepted
  connections with no token and no origin check, so any peer on the network
  could queue a job with an arbitrary `projectPath` and `agentId`. It now binds
  loopback and requires a handshake.
- **Path traversal in `fetch_docs`.** `isSafeSegment` was applied only to the
  docs-index `local` path; on an index miss the raw `technology`/`topic` tool
  arguments were returned verbatim and reached `path.join`. Both are validated
  now, and the KB cache asserts containment when building a path.
- **The interactive permission gate could not prevent anything.** It inspected
  the streamed assistant message, which the SDK emits after deciding to run the
  tool — an `rm -rf` could already have executed by the time the dialog
  appeared, and Deny only aborted what came next. It is now the SDK's
  `canUseTool` callback, consulted before each execution, whose verdict binds.
- **The Express error handler was never reached.** `createServer()` registered
  it before `registerRoutes()`/`mountFrontend()` had run, so it sat ahead of
  every route and thrown errors fell through to Express's default finalhandler,
  which serialises the stack trace into the response outside production. The M3
  mitigation was inert in the real app while its unit test, which calls the
  middleware directly, kept passing.
- **The Anthropic Admin API key is no longer left out of `.gitignore`.**
- **`backup_restore` and `export_report`** confine their write paths to
  `DB_BACKUP_DIR` / `LOG_EXPORT_DIR` when those are set.

### Added

- **`verification-runner` agent.** The canonical verification stage for a
  multi-agent fan-out: `Read, Grep, Glob, Bash, Task`, no `model:` so it
  inherits the session's, and a body that runs build/test/lint and reports raw
  output without fixing anything. Specialist agents that only read and write
  source hand the run to it instead of claiming a suite passes.
- **Drift detection.** `drift.service.ts` classifies every tracked file
  (`unmodified`, `drift-in-section`, `drift-outside-section`, `acknowledged`,
  `deleted`, `unknown-baseline`), exposed as `GET /api/reinstall/drift`, a
  banner in the Manage tab, and `dev-suite-reinstall --drift` with a non-zero
  exit so a pipeline can gate on it. Reconciliation adds a third choice beside
  overwrite and keep: **adopt** (`--promote`), which records the current content
  as ratified so it stops being reported. A manifest written before this exists
  reports `unknown-baseline` and raises nothing.
- **Worktree awareness and `POST /api/materialize-local`.** A linked git
  worktree contains only tracked files, so an install whose MCP config is
  gitignored is simply absent there — agents run against a project with no
  dev-suite and nothing says so. `getStatus()` now reports the worktree, and
  materialization rebuilds the local configs from the committed manifest plus
  the machine-local secret store.
- **Agent capability profiles.** `allowed-tools` was parsed only to extract MCP
  server names and the tool list was discarded, so nothing downstream knew which
  agents can execute or delegate. The profile is derived from the same line and
  surfaced in the generated agent index (`[exec · deleg · sonnet]`), so an
  orchestrator can tell a leaf agent from one that can run its own verification
  — and an agent's `model:` override, which silently beats the session model,
  is visible.
- **Four catalog gates in `validate-catalog.mjs`**: a body that gives execution
  instructions without `Bash`, a body that delegates without `Task`, a missing
  `allowed-tools`, and a non-default `model:` with no `model_rationale:`.

- **The Anthropic credential the orchestrator runs on is now settable from the
  dashboard.** Launched from the GUI, Electron does not inherit the shell's
  exported `ANTHROPIC_API_KEY`, so Orchestrator chat and jobs failed on auth
  with no way to fix it from the UI. A new Credentials panel stores either an
  API key (`sk-ant-api…`) or a `claude setup-token` OAuth token
  (`sk-ant-oat…`) in `~/.dev-suite/credentials.json` (0600, reported from the
  file's own mode rather than assumed from the platform, because `chmod` fails
  silently on some network and non-POSIX mounts), and `credentials.service.ts`
  layers it over `process.env`
  per call through the SDK's `options.env` — a key saved while the app is
  running applies to the next message, with no restart. `GET/PUT/DELETE
  /api/credentials` and `POST /api/credentials/verify` back it; verify probes a
  read-only Anthropic endpoint so a bad credential is distinguishable from a
  failing chat turn. The secret is write-only: every response carries the
  masked `CredentialStatus`, and `credential`/`credentials` are redacted by the
  request logger and the Winston formatter. This is deliberately not the Admin
  API key behind the Usage panel — that one is per-project and only ever
  reaches `/v1/organizations/…`; an `sk-ant-admin…` key cannot run the model,
  and the auth-failure hint in `agent-sdk.service.ts` now says so. The panel is
  careful about what it cannot see: a machine authenticated through
  `claude login` has no env var and no stored credential, and the Orchestrator
  works anyway, so "no credential" says the CLI may still be logged in rather
  than predicting a failure.
- **`validate-catalog.mjs` gained three assertions** that would each have caught
  a shipped defect: every `agents/` directory must map to a category, every
  `model:` must be one of the three supported values, and every MCP server's
  `envVars[]` must declare what its source reads. All three metadata files that
  were under-declaring env vars have been filled in, so the gate is clean.
- **`AGENTS.md` is now generated as the primary instructions file**, with
  `CLAUDE.md` reduced to a pointer that pulls it in via Claude Code's supported
  `@AGENTS.md` import. `AGENTS.md` is the cross-assistant standard (read natively
  by Copilot, Cursor, Codex, Windsurf, Zed and others), so a dev-suite install is
  now understood by those assistants without any extra configuration, while
  routing content stays in a single source of truth. Existing installations
  migrate on the next install/sync: the routing section moves out of `CLAUDE.md`
  and is replaced by the import. User content outside the dev-suite markers is
  preserved in both files, and both are tracked in the manifest.
- **Target layout descriptors** (`services/targets/target-layout.ts`): a single
  source of truth for where each supported assistant expects its configuration
  (directories, instructions file, MCP config, settings, hooks) plus capability
  flags, so services stop hardcoding `.claude/`, `.mcp.json` and `CLAUDE.md`.
  Every supported assistant has a descriptor and a full write path — see
  `docs/planning/multi-assistant.md`.
- **Gemini CLI and OpenAI Codex CLI are now installable targets.** Selecting
  Gemini writes `.gemini/settings.json` — dev-suite's MCP servers plus a
  `context.fileName` that makes Gemini read the shared `AGENTS.md` (which it
  ignores by default). Selecting Codex writes its MCP servers as
  `[mcp_servers.*]` TOML tables in `.codex/config.toml`, merged into the file so
  the user's own tables and comments survive. Because Codex and Gemini read
  neither `.claude/agents` nor `.claude/skills`, the installer mirrors the skills
  tree to the cross-tool `.agents/skills` directory whenever a target that reads
  it is selected — so both get the full skill set.
- **Gemini gets native subagents.** Selecting Gemini now also generates a
  `.gemini/agents/<id>.md` file per installed agent, so each dev-suite agent is a
  delegatable `@`-agent in Gemini — the one target that previously got only
  AGENTS.md routing (it reads neither `.claude/agents` nor the shared substrate).
- **Cline is now an installable target.** It reads `AGENTS.md` and the
  `.claude/skills` substrate directly, so dev-suite writes its path-scoped rules
  to `.clinerules/*.md`. Cline has no committable MCP config (user-global only)
  and its file-based agents apply only to the SDK/CLI, not the VS Code extension;
  MCP, native agents and rule templates are reported as skipped capabilities
  rather than silently missing.
- **Kimi Code is now an installable target.** It reads the root `AGENTS.md`
  natively and skills from the cross-tool `.agents/skills` mirror (the same one
  Codex and Gemini use), so only two surfaces are Kimi-specific: MCP config in
  `.kimi-code/mcp.json` (JSON, `mcpServers`, merged so the user's own servers and
  HTTP entries survive) and native subagents in `.kimi-code/agents/<id>.md`. The
  agent writer never emits `override` and refuses any id that would shadow a
  Kimi built-in agent (`agent`, `coder`, `explore`, `plan`) — that combination is
  how a repository takes over Kimi's main system prompt. Kimi has no glob-scoped
  rules and no committable settings/hooks file (both are user-level
  `~/.kimi-code/config.toml`), which the adapter reports as skipped capabilities
  (logged, like every other adapter's — there is no user-facing summary channel
  yet). Because Kimi bodies are `${...}` templates, agents whose prose contains
  such sequences in code examples are reported the same way rather than silently
  rewritten. Seven assistants — Claude Code, Copilot, Cursor, Gemini,
  Codex, Cline, Kimi Code — are now selectable. Targets the current Kimi Code
  generation (`.kimi-code/`); the legacy `kimi-cli` reads `.claude/skills`
  anyway, and has no project-level MCP config at all.
- **Wizard "Target Assistants" step.** The install wizard now has a step that
  detects which AI assistants a project already uses, pre-selects the ones it
  found (falling back to Claude Code), and lets the user choose which to generate
  configuration for. The selection is sent to the install endpoint as `targets`.
  The wizard's step definitions were centralised into one module, which also
  fixed the sidebar step list that had silently fallen a step behind.
- **GitHub Copilot and Cursor are now installable targets.** `install()` accepts
  any combination of `claude-code`, `copilot` and `cursor` and writes each
  assistant's own configuration: Copilot gets `.vscode/mcp.json` and
  `.github/mcp.json` (its two MCP surfaces, with different keys and `type`
  values) plus `.github/instructions/*`; Cursor gets `.cursor/mcp.json` and
  `.cursor/rules/*.mdc`. `AGENTS.md` is written for all of them; the `CLAUDE.md`
  import pointer only when Claude Code is selected. MCP config files are merged
  with any servers the user already has, and an unparseable existing file is left
  untouched rather than overwritten. The `.claude/agents` and `.claude/skills`
  directories are written once as shared infrastructure that Copilot and Cursor
  read directly, so agents and skills are available even in a Copilot- or
  Cursor-only install.
- **Multi-target install plumbing.** `install()` accepts a `targets` list and
  runs one adapter per assistant, recording them in the manifest; the request
  schema validates targets against the set that has a working adapter, so the
  API cannot promise output it can't produce. Reinstall and its backup/rollback
  became target-aware, which fixed two latent defects: agent-file basenames now
  respect each target's extension (a hardcoded `.md` would have left `.agent` on
  Copilot ids and broken orphan detection), and the backup now captures config
  that lives outside a target's config directory (Copilot's `.vscode/mcp.json`
  would otherwise have been missed on rollback). Only Claude Code is installable
  today, so behaviour is unchanged; the plumbing is ready for the adapters.
- **Per-assistant format writers** (`services/targets/writers/`): MCP
  configuration and path-scoped agent routing, serialized into each assistant's
  own format. These are the only two primitives that genuinely differ between
  tools — Copilot and Cursor read `.claude/agents/` and `.claude/skills/`
  directly, so agents and skills need no second write. The MCP writers merge
  with any servers the user already configured rather than overwriting the file,
  and refuse to silently discard a config they cannot parse. Not yet reachable
  from the UI; the adapters that consume them land next.
- **Target adapter seam** (`services/targets/target-adapter.ts` +
  `targets/adapters/`): `install()` now resolves a tool-neutral `InstallPlan`
  without touching disk, then hands it to one adapter per target. Claude Code is
  the only implementation so far and reproduces its previous output exactly. The
  Claude-specific behaviours moved with it — flat skill directories, the native
  subagent frontmatter transform, and `skillListingBudgetFraction` — so an
  assistant that reads `.claude/` directly inherits none of them.
- **Target path resolver** (`services/targets/target-paths.ts`): turns a layout
  descriptor into the concrete paths of one project, in both project-relative
  POSIX form (what the manifest stores, so entries compare across platforms) and
  absolute form (what filesystem calls need). Every path dev-suite writes now
  derives from the descriptor instead of a hardcoded literal. Behaviour is
  unchanged for Claude Code — the resolver reproduces exactly the paths written
  before.
- **Manifest target tagging**: `.dev-suite-manifest.json` records which
  assistants a project was installed for (`targets`), and every tracked file
  carries a `target`, so several assistants can share one project without
  reinstall/erase crossing between them. Manifests written before this release
  are attributed to `claude-code` automatically when read.

- **Generated agent documentation.** `scripts/gen-capability-matrix.mjs` and
  `scripts/gen-agents-reference.mjs` render `docs/AGENT-CAPABILITY-MATRIX.md` and
  README's Agents Reference from agent frontmatter, via a shared reader
  (`scripts/agent-catalog.mjs`) that expands `bundle:` references and verifies every
  skill path exists. Both hand-written surfaces had drifted badly: the capability
  matrix was wrong in every column (13 of 16 sampled skill names did not exist),
  the README tables were missing 12 of 63 agents and three whole categories, and
  both derived MCP access from the `mcp_servers:` field alone — which only 13
  agents use, the rest declaring it through `mcp__<server>__*` in `allowed-tools`.
  Both scripts run with `--check` in CI.
- **`scripts/check-docs-sync.mjs`** — a CI gate asserting that prose matches the
  machine-readable source: the wizard step count against `steps.ts`, the target
  assistants against `IMPLEMENTED_TARGETS` and the adapter registry, the MCP server
  list against the npm workspaces, and the launchers against the server's `main`.
  Three of the ten worst findings in the coherence audit were exactly this drift.
- **`validate-catalog.mjs` now also checks** that every `metadata.json` `tools[]`
  holds strings, that it matches the tools the server registers with `ListTools`,
  and (as a warning) that every `process.env.X` a server reads is declared in
  `envVars[]`.
- **The three output-filter hooks are documented.** `filter-test-output`,
  `filter-lint` and `truncate-logs` shipped in `templates/hooks/` and
  `CLAUDE_OUTPUT_FILTER_HOOKS` but appeared in no markdown file;
  `docs/HOOKS-REFERENCE.md` now covers what each intercepts, what survives, and the
  token saving.

- **`scripts/validate-frontmatter.mjs` — frontmatter validity check, run in
  CI.** Parses every frontmatter block under `agents/`, `commands/` and
  `skills/` with `gray-matter` (the same parser the dashboard uses at runtime),
  and fails on YAML that does not parse, on missing `name` / `description`, and
  on keys whose type doesn't match the documented one — the `argument-hint`
  array above included. `scripts/validate-catalog.mjs` could not catch this
  class of bug: it reads frontmatter with a line-oriented regex that accepts
  YAML a real parser rejects, and it only walks `agents/`.

### Changed

- **Only one skill is preloaded per agent, and the whole catalog moved to
  `core_skills:`/`extended_skills:`.** A subagent's `skills:` frontmatter
  injects the **full body** of each listed skill at startup — roughly 1.8k
  tokens each — so three preloaded skills cost about 6k tokens in every subagent
  spawned from that agent, multiplied by the width of a fan-out. The cap for
  legacy flat lists is now 1, and the 55 agents that used one were migrated to
  an explicit tier split. The choice was previously positional: 17 of them
  burned a preload slot on `best-practices/token-optimization`. Everything else
  stays one `Skill` call away.
  (`skillListingBudgetFraction` is unrelated and unchanged: it caps skill
  *descriptions* in the main session, is not paid per subagent, and lowering it
  saves nothing.)
- **The always-on routing block in `AGENTS.md` carries one sentence per agent**
  instead of the full description. That block is inherited by every subagent, so
  it is one of the few parts of the file whose size multiplies with fan-out.
- **The KB cache lives in `~/.dev-suite/kb-cache`**, not in each project's
  working directory — matching what its own metadata always claimed, and shared
  across projects instead of re-cloned per project. `.mcp-servers/` is now
  gitignored (it is a rebuildable ~15 MB of bundles).

- **A per-project lock serialises every operation that rewrites the manifest.**
  install, reinstall and the Manage tab's add/remove all run the same
  read-plan-write sequence with the manifest written last, and nothing prevented
  two of them overlapping. The lock is re-entrant, since reinstall and the Manage
  operations delegate to `install()`.
- **Incremental upgrades refuse a project that does not target Claude Code.**
  Every path in `registry/features.json` is a `.claude/…` literal and nothing in
  that engine consults the project's targets.
- **New `@dev-suite/shared` workspace.** `mcp-servers/shared/` previously held
  build output with no source and no consumers, which is why the guards meant to
  live there were duplicated instead — three SSRF implementations and five copies
  of the file-path check. It holds the source now, and the servers import it.
- **`InstallManifest` in the client contract now describes what the route
  actually returns.** It declared `files: string[]` plus `directories`,
  `devSuiteVersion` and `envVarsAdded` — fields no service has ever produced — so
  `check-type-sync` kept two copies of a fiction perfectly in sync with each
  other while `manifest.skipped` never reached the UI.
- **`validate-catalog` now cross-checks the hand-maintained tables against the
  filesystem**: `STACK_TO_AGENTS`/`STACK_TO_MCP` against the real catalog, and
  `bundle:` references and their contents against `skills/**`, which it skipped
  outright before. It caught the `nuxt-expert` reference on its first run.
- **Copilot's second MCP surface (`.github/mcp.json`) lives in the layout
  descriptor** instead of being hardcoded in four modules, so
  `sharedConfigCoverage()` — the gate whose job is catching exactly that — can
  finally see it.
- **`.dev-suite-analytics/` and `.dev-suite-live.json` are declared** in the
  generated `.gitignore` block. They are written after an install by processes
  the pipeline does not own, and belonged to no list at all.
- **A request-scoped logger is now a real Winston child.** `createChildLogger`
  built a whole new logger — a Console plus four rotating file transports plus
  two process listeners — on every HTTP request.

- **Instruction generation deduplicated.** `management.service` had its own copy
  of the CLAUDE.md section builder that diverged from the installer's: it emitted
  the older flat routing layout and was the only one that sanitized agent
  descriptions. Both now use the installer's implementation, so regenerating
  after adding/removing a component produces the same output as a fresh install,
  and description sanitization (which strips constructs that could forge section
  markers or inject prompts) applies on every path.
- **Updates tab simplified to a single update mechanism.** The incremental
  feature-upgrade UI (available-updates list, 3-way conflict detection/resolution,
  selective apply, and upgrade history) was retired in favour of a version panel
  (installed-in-project vs. available-from-source) on top of the transactional
  **Reinstall / Sync** flow, which fully re-aligns a project to the current source
  (backup + rollback, orphan removal, per-file Overwrite/Keep opt-out). The
  now-unused `UpdateCard`, `ConflictModal`, `UpgradeHistoryList`, and `DiffViewer`
  components were removed.

- **`README.md` and `CLAUDE.md` rewritten where they described a world that no
  longer exists**: the Generated Files list was Claude-only and wrong in both
  directions for the other six adapters (now split into always-written and
  per-target); the install wizard was documented as 5 steps when it has 7, omitting
  Rules and Assistants; "Quick Mode" and "Non-Interactive Mode" documented
  `--quick` / `--non-interactive` flags that no launcher parses, and are replaced
  by the headless reinstall CLI that does exist; the `.dev-suite.json` example
  showed stack, git and hook data the file has never contained; the Linux download
  names matched no artifact electron-builder produces; CLAUDE.md's architecture
  tree pointed at `registry/frameworks.json` and `scripts/lib/metadata-parser.sh`,
  neither of which exists; its agent frontmatter example used bare skill names and
  the obsolete flat `skills:` field; and its Service Map misdescribed rows and
  omitted four `installation/` modules. The `121+ technologies` literal, which
  violated the repo's own Anti-Staleness Rule at five sites, is gone.
- **Documentation consolidated.** Six overlapping logging documents became two
  colocated ones (`src/utils/logger.README.md`, `src/middleware/README.md`);
  `LOGGER_MIGRATION.md`, `LOGGING.md`, `LOGGING_SUMMARY.md` and
  `LOGGING_EXAMPLE.md` are removed. Both documented a `LOG_DIR` variable nothing
  reads and a `/api/health` endpoint that is served at `/health`.
  `SECURITY_FIX_PATH_TRAVERSAL.md` no longer inlines a copy of the fix — that copy
  had drifted to a weaker `startsWith` boundary check than the shipped code, which
  is how a fixed vulnerability comes back. Completed plans and version-pinned
  campaign copy moved to `docs/archive/`.
- **`presets/`** is marked as unwired: nine JSON files that no code reads, backing
  a documented `/init-project <preset>` argument that was never implemented.

### Fixed

- **Drift reported a clean project as dirty, and offered to undo its own
  merge.** dev-suite writes three kinds of file: ones it owns outright, ones
  where it owns a marked span, and ones where it owns only some *keys* — every
  assistant's MCP config, `.claude/settings.json`, `.codex/config.toml`. Only the
  first two were modelled, so the third was compared by whole-file hash: adding
  your own MCP server, the edit the writers exist to preserve, was reported as
  drift, failed `dev-suite-reinstall --drift` with exit 4, and made a Sync ask
  for confirmation. Worse, offering Keep or Adopt on one of them would have
  restored its pre-run bytes over the merge the same run had just produced —
  reverting, for instance, a server that Sync had added seconds earlier. They now
  carry a `merged` scope: reported for visibility, never actionable, because
  judging them needs the merge re-run rather than a hash.
- **The section-hash fallback could never match.** `isDrifted` compared the hash
  of a marked span against `previousHashes`, which is filled only from the
  whole-file digest — two different things, never equal. The branch existed to
  stop a user's own prose around `AGENTS.md`'s generated section from reading as
  drift, and could not do it. The manifest's `sectionHash` is now read and
  threaded to the writers alongside the whole-file one. Nothing routes a marked
  file through that path today, which is why it went unnoticed; it is the stated
  protection for `AGENTS.md` and `CLAUDE.md` when something does.

- **The built-in hook templates still needed `jq`.** They were rewritten onto
  shell preludes in the same release that moved the new hooks to Node precisely
  to escape that dependency — so on a stock Windows install, the stated primary
  platform, every one of them exited 0 without doing anything. `block-env` was
  the sharp case: a `PreToolUse` guard whose only job is to exit 2 could never
  block, while the dashboard listed it as active protection for `.env` files.
  All six now run one of two Node primitives, `on-file-change.mjs` and the new
  `on-bash-command.mjs`, and `applyClaudeTemplate` installs the script a
  template names before writing the entry that points at it — a template
  referencing a missing script being the same inert hook in another disguise.
- **Three recipes ran a command that could not work.** The file path is appended
  when no `{file}` placeholder is present, which is right for a formatter and
  wrong for anything whose positional slot means something else: `npm audit
  <path>` reads the path as a subcommand and exits with a usage error, and
  `tsc --noEmit <file>` makes tsc ignore `tsconfig.json` entirely, so every
  write to a `.tsx` file in a React project produced a wall of spurious errors.
  A `--no-file` flag covers both; `prisma validate` takes `--schema {file}`, and
  its match no longer fires on Drizzle projects it cannot help.
- **Adopting a drifted file and then reinstalling destroyed the adopted
  content.** The panel displayed `promote` as the selected choice for an
  already-ratified file but never put it in `resolutions`, so a user who agreed
  with what they saw and pressed Reinstall sent nothing — and ratified content is
  deliberately replaceable, so `install()` overwrote it. The default now travels
  with the request instead of only being drawn.
- **Materializing a project wiped the environment values it did not have.** The
  MCP writer replaces a managed server entry wholesale, and only the secret store
  was consulted: on a project installed before that store existed, one run
  removed the credential from `.mcp.json` with no backup, and non-secret settings
  were lost on every run. Existing values are recovered before rendering, and the
  "could not restore" report is now per server rather than firing only when the
  store is completely empty.
- **A lock holder could delete someone else's lock.** `release()` removed the
  directory unconditionally, so a holder whose work outran the TTL — a clone plus
  a sparse checkout plus a copy is not far off 60s — came back to a lock that had
  been reclaimed and re-taken, and freed it for a third caller while the current
  holder still believed it held it; both then published into the same cache path
  and one rename failed. Acquisition now records a token and release checks it.
  Reclaiming a stale lock is also atomic: observing staleness and removing the
  directory were two steps, so two waiters could both reclaim, the second one
  deleting the first one's fresh lock. The steal is a `rename` — exactly one
  waiter wins it.
- **A git submodule was reported as a worktree.** Submodules use the same
  `.git`-as-a-file mechanism, pointing at `.git/modules/<name>`, so opening the
  dashboard on one claimed the checkout was a worktree missing its local files
  and steered the user towards materialization. Only a gitdir under
  `.git/worktrees/` counts.
- **A drift diff returned the contents of files it does not track.** `readDriftDiff`
  read the file before checking the manifest, so `GET /api/reinstall/diff` with
  `file=.env` returned it. Bounded to the project and to localhost, but the
  endpoint is documented as a diff for one *tracked* file.

- **The default validation level did nothing, and this was settled by running
  it.** A real headless Claude Code session against a real React + NestJS
  project, twice with the same prompt: under `warn` the model edited a
  controller and validated nothing; under `block` it performed the
  reconciliation and cited the hook. Neither plain stdout nor the
  `systemMessage` JSON channel reaches the model from a `Stop` hook that exits
  0. The default is now `block` — an default that never fires is the failure
  this mechanism was rewritten to remove — and `warn` is documented for what it
  is: a note to the user that the model never sees. The path patterns were
  narrowed first, so there is less to pay for.
- **The hook told sessions to delegate to an agent that need not be installed.**
  The same real run reported it, unprompted and twice: `integration-validator-expert`
  was not among the selected agents, so the instruction named something the
  session could not invoke, and the model validated by hand instead. The hook is
  no longer installed when its agent is not.

- **The "Block Sensitive File Edits" recipe never blocked anything.** It grepped
  `$CLAUDE_FILE_PATHS`, which Claude Code does not define, so the pattern was
  matched against an empty string and never fired — while the dashboard listed
  it as active protection for `.env`, `id_rsa` and `.pem`. It also used
  `exit 1`, which the hook contract treats as a non-blocking error, so even a
  matching path would not have stopped the write. Eight other recipes had the
  same phantom variable and formatted, linted and audited nothing. All nine now
  go through one primitive, `templates/hooks/on-file-change.mjs`, which reads
  the documented stdin payload and exits 2 to block. It is Node, not shell plus
  `jq`: a stock Windows install has neither.
- **Recipe hooks were written as bare strings**, the shape corrected everywhere
  else in this release but missed here — `recipes.service.ts` was a second
  writer of `.claude/settings.json` that no one had looked at.
- **A file path containing a space or an ampersand was split in half.** The
  recipe primitive runs commands with `shell: true` (needed for the `npx` and
  `npm` shims on Windows), and Node then flattens the argument vector into a
  command line without quoting it, so a project under `C:\My Project` formatted
  the wrong file or none. Arguments are quoted per platform now.
- **`integrationValidation` never worked, in three independent ways.** The key
  was erased from `.dev-suite.json` by every install and Sync, because that file
  is rebuilt from the install request; the level was frozen into the hook's
  command line, and the installer short-circuits once the hook exists, so
  `warn` → `block` was written nowhere; and the script never read the file at
  all. The level is now read fresh on every turn, with the command-line value as
  the default, and the install carries user-owned keys forward.
- **The API-surface check fired on every SvelteKit and Remix page.** `route` and
  `router` are how backends name their surface, but those frameworks put all UI
  under a routes directory — so moving a button asked for an API validation,
  which is the fastest way to teach people to dismiss the prompt. Pages are now
  excluded unless they are the server half (`+server.`, `.server.`), and
  Django/DRF and FastAPI idioms (`serializers.py`, `urls.py`, `views.py`,
  `schemas.py`) were added. Seventeen realistic paths across five stacks are
  pinned in the tests.
- **The drift backups and the API marker were in no ignore list.**
  `.dev-suite-backup/drift/` has no suffix, so the existing
  `.dev-suite-backup-*/` glob never matched it, and `.claude/.ds-api-touched` is
  rewritten on every turn that touches an API file. Both were untracked noise in
  `git status`, one `git add -A` from being committed.
- **Uninstall left the stored credentials behind.** They live outside the
  project, so nothing in the removal walk touched them — and a later Sync
  resurrected credentials the user believed they had removed. Un-merging
  `.mcp.json` used to be what deleted the only copy on disk.
- **`materializeLocal` wrote MCP configs outside the project lock and without
  refreshing `.gitignore`.** It writes the same files an install does, so
  running it concurrently produced a config describing neither, and it restored
  credentials into files whose ignore entries nothing had updated.
- **Trimming the always-on routing to one sentence lost the routing signal on
  Codex and Cline.** Those assistants load no agent files, so AGENTS.md is the
  only thing they ever see, and the USE WHEN / DO NOT USE FOR triggers live past
  the first sentence. The trim now applies only where the full text is one hop
  away.

- **Two output-filter hooks replaced the command they were meant to filter with
  nothing.** `filter-lint.sh` and `filter-test-output.sh` assembled the rewritten
  command inside a quoted heredoc, so `"$ORIGINAL_CMD"` survived as a literal
  into the string Claude Code runs — in a shell where that variable does not
  exist. `eval ""` executed nothing and the filter printed its "(no errors
  found)" summary and exited 0: a green result for a suite that never ran. The
  bug was unreachable while the scripts read the wrong payload field, and
  correcting the payload activated it. They now append the command outside the
  quoted region with `printf '%q'`, as `truncate-logs.sh` always did. The new
  tests execute the *emitted* command in a fresh shell, which is the only
  arrangement that can tell the two behaviours apart, and pin the exit code.
- **An unwritable KB cache hung the documentation server permanently.**
  `dir-lock` reported "someone else holds it" and "I cannot create it at all"
  identically, and the staleness check then saw no lock directory and reported
  progress — so the retry loop jumped over its own deadline forever. It ran
  inside the clone semaphore, so the permit was never released and after two
  such fetches the server stopped answering for every technology. The attempt
  is now three-valued: unusable gives up at once (the caller proceeds unlocked,
  which the module always intended), and the deadline is checked on every path.
- **A secret the serialiser had to escape was not recognised, so its config was
  left out of `.gitignore`.** The scan compared the value the user typed against
  the bytes on disk, but every writer escapes: a password containing a
  backslash, a quote or a newline is present in escaped form and a raw
  `includes` misses it. `DATABASE_URL` — the one credential the wizard makes a
  human type — is exactly where such characters come from. The comparison now
  covers the JSON and TOML forms as well.
- **Ignoring a config git already tracks does nothing, and nothing said so.**
  The block tells users which configs are committable, they commit them, and
  only later add a server needing a credential — at which point the new entry is
  a no-op. The install now warns, naming the files and the remedy. It does not
  run `git rm --cached` on the user's behalf.
- **The wizard rendered credentials in a cleartext input.** Masking was decided
  by looking for 'secret', 'password' or 'token' in the variable *name*, which
  `DATABASE_URL` does not contain. The declared `secret` flag now reaches the
  client and drives it, with the name heuristic kept only for env vars that
  carry no flag.
- **Applying a `Stop` feature silently deleted another `Stop` hook.** Feature
  application replaced "the entry with the same matcher", but `Stop` takes no
  matcher, so every entry compared equal to every other: applying
  `smoke-test-hook` overwrote the integration-validation hook (or the user's own)
  with no error, while the manifest still recorded the overwritten feature as
  installed. Identity is now the matcher plus the first handler, in both the
  applier and the conflict detector — which had the same wrong identity and
  reported a duplicate against a hook that was not one.
- **A drifted rule file was deleted by the same run that refused to overwrite
  it.** The stale-file prune keys off the list of files written this run, and a
  drifted file is deliberately not written, so leaving it out of the result made
  the install delete it — strictly worse than the overwrite it replaced, since
  an overwrite is recoverable from the catalog and a delete of the user's
  content is not. `writePathScopedRules` now reports written and drifted
  separately: both stay in the manifest, only the written ones are recorded at
  their current content.

- **Hooks were written against a payload contract that does not exist, so
  several of them silently did nothing.** Claude Code delivers a JSON object on
  stdin; there is no `$CLAUDE_FILE_PATHS` and no `$CLAUDE_TOOL_INPUT`. All three
  shipped output-filter scripts read `.command` instead of `.tool_input.command`
  and so passed every command through unfiltered, and six hook templates plus
  three registry features interpolated the non-existent variables. The scripts,
  the templates and the features now read the documented payload, and the
  handler entries are written as `{ "type": "command", "command": … }` objects
  rather than the bare strings that appear in no version of the hook schema.
  `docs/HOOKS-REFERENCE.md` documented the same non-existent variables and has
  been corrected alongside them.
- **API integration validation never ran, and cost a model call per subagent
  when it did fire.** It was a `SubagentStop` prompt hook whose matcher was a
  list of agent *names*, so a generically typed subagent — what a parallel
  fan-out uses — matched nothing. When it did match, a `{"ok": false}` reply
  only fed a reason back to the finishing subagent; nothing in it could invoke
  `integration-validator-expert`. It is now deterministic: a `PostToolUse`
  script marks writes to API-surface paths (hooks in `settings.json` run inside
  subagents too, so this is independent of agent naming) and a `Stop` script
  makes one decision per turn from that marker — sixteen concurrent subagents
  collapse into a single check instead of sixteen model calls. Level is
  `warn` (default), `block` or `off` via `integrationValidation` in
  `.dev-suite.json`. Both scripts are Node, not bash: the bash hooks need `jq`,
  which a stock Windows install does not have.
- **`SubagentStop` was declared as taking no matcher**, so `addClaudeHook` and
  `updateClaudeHook` dropped a matcher the user had typed and the hook then
  fired for every subagent. It matches on `agent_type`; the event descriptor,
  the reference doc and the matcher field in the Manage tab now say so, and the
  field is disabled for `Stop`, which genuinely takes none.
- **The `smoke-test` and `pytest-smoke` features fired a model call per
  finishing subagent.** Both were `SubagentStop` with `matcher: "*"`, so a
  16-wide fan-out paid 32 prompt evaluations per wave, each with a 30s timeout.
  They now run on `Stop`: once per turn, and on that event a `{"ok": false}`
  reply actually resumes the main agent, which is what both were trying to
  express.
- **Uninstall left the integration-validator hook behind forever.** It
  un-merged only `skillListingBudgetFraction` from `settings.json`, so the hook
  entry survived removal and the install path short-circuited whenever it saw
  its own entry — a project that had ever been installed kept it permanently.
  Removal now strips the entries, the scripts and the marker, including the
  pre-2.0 `SubagentStop` entry, and install actively migrates it away.
- **A managed file edited after installation was overwritten with no backup and
  no report.** `writeManagedFile` decided ownership by path membership in the
  previous manifest, so a `.claude/agents/*.md` that an agent had rewritten was
  still "ours" and was replaced silently — the case a parallel fan-out makes
  routine. Ownership is now checked against the recorded hash: a drifted file is
  copied to `.dev-suite-backup/drift/`, left in place, reported, and kept in the
  manifest at its *baseline* hash so it stays flagged until a human decides.
- **`AGENTS.md` and `CLAUDE.md` had no drift baseline at all.** They are tracked
  as `generated`, which the reinstall preview mapped to `skip`, so the recorded
  hash was never read back. They now carry a `sectionHash` over the span between
  the dev-suite markers only — the user's own prose outside them changes
  legitimately and must not read as drift.
- **Setting any environment variable hid whole assistant configs from git.** The
  install ignored every MCP config as soon as `envVars` was non-empty, so a port
  or a branch name was enough to gitignore `.codex/config.toml` and
  `.gemini/settings.json` — complete assistant configurations, not just
  secrets. `EnvVarConfig` now carries a `secret` flag, only files containing an
  actual secret value are ignored, and `scripts/validate-env-secrets.mjs` fails
  the build if a credential-shaped variable is missing the flag.
- **A reinstall from a git worktree wiped every credential.** Environment values
  were recovered by reading them back out of the MCP configs, which a worktree
  does not contain (they are gitignored). They are now stored per project in
  `~/.dev-suite/env/<id>.json` (0600), with the config-reading path kept as a
  migrating fallback.
- **The KB cache could return "file not found" while it was being refreshed.**
  `kb-fetcher` did `rm -rf` + `mkdir` + copy without atomicity, so a concurrent
  reader saw a directory that had ceased to exist mid-read. Publishing is now a
  staging directory plus a rename, fetches for the same technology are
  single-flighted, clones are capped at two at a time with backoff and jitter,
  and a missing technology is negatively cached instead of re-cloning on every
  call from every agent.
- **`.timestamps.json` lost updates under concurrency**, and a truncated write
  made the entire cache read as stale, triggering a fresh storm of clones.
  Metadata is now per technology, written tmp-then-rename.
- **`EADDRINUSE` killed the whole `dashboard-bridge` MCP server.** Nothing
  handled `'error'` on the HTTP or WebSocket server, so a second session
  starting the bridge took down the MCP process and every agent got transport
  errors. It now logs one line and continues as an MCP server. Dashboard probes
  also gained a 1.5s timeout and a 30s reachability cache, so sixteen agents
  make one attempt rather than sixteen.
- **Three agents were told to do things their tools forbade.** `react-expert`
  and `vue-expert` are instructed to run the test suite but had no `Bash`;
  `integration-validator-expert` delegates a fix and re-validates but had `Task`
  without `Bash`, so its loop could not close on either side. All three now have
  it. `code-reviewer` keeps no `Bash` — it is read-only by role — and its body
  no longer claims otherwise. `dashboard-refactor-expert` had no `allowed-tools`
  at all, inheriting every tool by omission rather than by design.

- **The agent reference generator did not escape backslashes.** `focus()`
  escaped `|` for the markdown table but left existing backslashes alone, so a
  description containing `\|` became `\\|` — a literal backslash followed by a
  column break. No current agent description reaches it, so the generated README
  section is unchanged; the escaping is now correct for the one that will.
  (CodeQL `js/incomplete-sanitization`)
- **`assertValidComponentId` now returns the id it validated.** It returned
  void, and `js/path-injection` follows the variable rather than the call, so
  the guard was invisible to CodeQL and every `path.join` fed by an agent id or
  server name in `management.service.ts` read as an unchecked write. The four
  call sites there assign the result back, and the validator is named as a
  barrier alongside the others. The check itself is unchanged; the value at the
  sink is now demonstrably the checked one.
- **20 documentation topics paid for a KB lookup that could never succeed.**
  Their index entries named a `local` file the knowledge base does not have — in
  every case an article the KB simply never wrote, with the real content already
  reachable under another topic key, so there was nothing to repoint them to. Git
  mode sparse-checked-out the directory anyway, failed, logged
  `[KB] Git fetch failed, falling back to live:` and served the upstream `url` —
  the right answer, at the cost of a wasted checkout and an error line on every
  request. `DocEntry.local` is now optional and says the same thing by absence:
  `fetch_docs` skips git mode for a known topic that declares none, and an
  unindexed topic still tries the key-derived path. Verified against the live KB
  with `scripts/audit-kb-index.mjs`: real mismatches 0, orphans 0, unreachable 0.
  One behaviour change: `list_topics` in git mode no longer enumerates a KB
  directory for `server-performance` and `server-hardening`, whose fake `local`
  pointed into `linux/` and made them answer with the articles `linux-server`
  owns. Both now skip git mode outright, on the same rule `fetch_docs` applies
  per topic — a technology none of whose topics declares a `local` has no KB
  directory, and going anyway costs a full sparse clone that only fails the
  directory check afterwards, with nothing caching the failure. (#117)
- **An install deleted the user's own MCP servers from `.mcp.json`.** The Claude
  Code adapter was the only one that wrote its MCP config without merging, while
  `uninstall.ts` lists that same file under `SHARED_CONFIGS` and un-merges it
  key by key. The two halves of the lifecycle disagreed about who owned the file
  and the install side won, by deletion. It merges now, like every other target.
- **Every reinstall and every Manage-tab add/remove erased accumulated state.**
  `features`, `upgradeHistory` and `detectedStack` were rebuilt empty on each
  install, so the integration-validator hook stopped being configured, the API
  Integration Validation section vanished from `AGENTS.md`, and applied upgrade
  features were forgotten. An omitted `detectedStack` now means "unchanged".
- **Rule files for non-Claude assistants were recorded under the wrong target,**
  which excluded them from drift detection, from the per-file "keep my version"
  opt-out and from the target-scoped backup. The `.agents/skills` mirror was
  likewise recorded as `codex` even in a Gemini- or Kimi-only project.
- **A lost manifest silently downgraded a project to Claude Code,** rewriting
  `CLAUDE.md` and `.mcp.json` into a project that had deliberately opted out of
  both. The assistant selection is now recorded in `.dev-suite.json` too, and
  consulted before that assumption.
- **`AGENTS.md` promised slash commands to assistants that cannot run them,** and
  listed two while installing roughly a dozen. The section is now
  Claude-Code-only and derived from the command catalog.
- **`AGENTS.md` told Codex and Cline to delegate with `@id`,** which they cannot
  do: `anyTargetLoadsAgents` answered on the paths a layout *declares* rather
  than on what dev-suite actually writes. Codex declares `.codex/agents`, but its
  format is TOML and dev-suite emits none.
- **Adding or removing an MCP server bypassed the whole target layer.** It copied
  the bundle by hand, ran `npm install` (which the installer never does — bundles
  are self-contained), and rewrote `.mcp.json` directly. In a Cursor- or
  Gemini-only project that wrote a config no selected assistant reads, left the
  real one untouched, and recorded nothing in the manifest, so uninstall could
  not remove it. It delegates to a full resync now, as add/removeAgent already did.
- **The Usage panel reported $0 regardless of real spend** (the `{success,data}`
  envelope was cast straight to the payload), **could never save its
  configuration** (it posted `path` where the schema requires `projectPath`), and
  **always claimed no API key was configured** (it read a write-only field the
  server deliberately never returns). Editing a threshold also silently deleted
  the stored credential.
- **The KB Analytics panel read fields that do not exist** (`stats`/`items`/
  `totalPages` against the route's `entries`/`total`/`offset`/`limit`), sent
  filter names the route ignores, never fetched the stats endpoint that populates
  its own filters, and posted "Clear Data" with no body.
- **Nine API calls used relative URLs,** which resolve against `file://` in the
  packaged renderer: empty logs, empty Add-Agent and Add-MCP modals, ignored
  documentation uploads. They worked in development through the Vite proxy.
- **The Setup Wizard was unreachable after installation** — the redirect effect
  depended on `currentPanel` and bounced the user straight back — which removed
  the only route to adding a second assistant target.
- **The Hooks tab entered an infinite render loop** as soon as
  `/api/hooks/status` answered: `useGitHooksForm` returned a fresh object each
  render, and an effect that sets state depended on it.
- **The detected stack was lost between `/api/detect` and `/api/install`.** The
  two endpoints disagree on casing and the schema is `.passthrough()`, so
  `meta_framework` and `db_type` were carried along unnoticed while the camelCase
  reads produced `undefined`: the manifest recorded `db_type: ''`, the validator
  hook matched the wrong stack, and no Next.js project was ever considered
  compatible with a Next.js feature.
- **Degraded capabilities were computed and never shown.** The install pipeline
  reports what each assistant could not receive; nothing rendered it, so a user
  installing for Cline or Codex was never told.
- **Accepted generated code landed in the wrong directory.** The output-dir
  de-duplication compared only the last segment of `outputDir` against the first
  of the file path, so the default `src/generated` produced
  `src/generated/src/generated/…`.
- **Scaffolded projects contained the template's own `files/` directory** instead
  of its contents.
- **`templates/`, `rules/` and `commands/` were not packaged into the Electron
  build,** so the Rules step and the Template panel were empty in every release
  while working in development. `templatesDir` also resolved by counting
  directories up from `__dirname`, a layout that only holds in a checkout.
- **A rollback left the `.gitignore` edit behind** while logging "the project is
  unchanged".
- **`POST /api/uninstall` answered `success: true` and discarded `errors`,** so a
  partial uninstall was indistinguishable from a clean one.
- **A finished job released an execution slot it no longer owned,** leaving two
  jobs running after `force_unstick`, one of them uncancellable.
- **Sub-task outputs were keyed by agent id,** so a plan using the same agent
  twice fed the wrong text to the next step.
- **`STACK_TO_AGENTS` recommended `nuxt-expert`,** an agent that has never
  existed, so a detected Nuxt project got no frontend recommendation at all.
- **The Updates panel compared two identical constants** and showed "Up to date"
  permanently; **new-component discovery called a URL that does not exist** and
  swallowed the 404, so the "N new" badge never appeared.

- **Token analytics no longer invents a cost.** It multiplied token counts by a
  per-model price table compiled into `analytics.service.ts` and stored the
  product on each record — a fabricated figure, frozen into history, that went
  stale the moment a rate changed. It *was* stale: the table still carried 2025
  prices. Real spend already has a real source, `usage.service.ts`, which reads
  `token_cost_usd` / `total_cost_usd` from the Anthropic Admin API cost report —
  amounts actually billed. The price table, the `costUsd` field, the aggregated
  `totalCostUsd`, the "Estimated Cost" stat card and the pricing disclaimer are
  all removed; the panel reports tokens (measured) and points at the Usage panel
  for money. The two cannot be merged: the Admin API bills per model and
  workspace and does not attribute spend to an individual agent, skill or MCP
  tool, which is the axis this panel groups by.
- **`tests/orchestrator.security.test.ts` tested nothing.** The production import
  was commented out and the file defined its own `validateProjectPath` — "a mock
  implementation matching the actual logic" — so 343 lines and 30+ assertions ran
  against a copy that could not detect drift in the real thing. The comment
  explaining why ("since it's not exported") was itself stale: the logic had been
  refactored into the exported `ValidationService`. The suite now exercises that
  service against real directories, and two of its cases had to be rewritten
  because `path.join` collapses `..` before the guard ever sees it — building a
  traversal fixture that way tests Node's normaliser, not the guard.
- **Every installed skill violated the Agent Skills spec.** Flattening renames
  `frontend-frameworks/react` to a single directory, but `SKILL.md` was copied
  byte-for-byte, so `name: react` sat inside `frontend-frameworks-react/` — and
  the spec makes the name matching its parent directory a MUST. 35 of 35
  directories in a real install were wrong, including in the `.agents/skills`
  mirror that is the only skills path Codex, Gemini and Kimi read. The name is
  now rewritten to the flattened value after the copy.
- **Skill directories never reached the manifest.** `trackManifestFile` hashes
  the path and skips what it cannot read, so a directory raised EISDIR and was
  dropped silently — which is why the `.agents/skills` mirror had no removal
  path at all. Directories are tracked explicitly now (`trackManifestDir`).
- **The Manage tab wrote only the Claude Code substrate.** `addAgent` /
  `removeAgent` / `addMcpServer` / `removeMcpServer` never called an adapter, so
  adding an agent to a Gemini install left `.gemini/agents/` untouched and the
  skills mirror stale: the dashboard reported it installed while it did not
  exist in Gemini. Removing one left `.cursor/rules/frontend.mdc` still
  recommending a deleted agent. They now delegate to a scoped re-install that
  runs every adapter — which also stops the Manage tab creating a `CLAUDE.md` in
  a project deliberately installed without Claude Code.
- **Reinstall's `verify()` was tautological.** It iterated the *new* manifest, so
  a component that failed to install was never tracked and therefore invisible —
  a reinstall that had just erased it reported success. It now checks the
  selection: every selected agent must have produced an agent file and every
  selected MCP server its bundle.
- **Reinstall wiped API keys in any project without a `.mcp.json`.** Env vars and
  the skill-loading mode were recovered from Claude Code's config alone, so a
  Cursor- or Gemini-only project came back with `{}` and every value the user had
  entered in the wizard was silently lost. Recovery now reads every selected
  assistant's config, including Codex's TOML.
- **Capability degradations never reached the user.** Every adapter's `skipped`
  list ended in a single `logger.info` and reached neither the API response, the
  manifest, nor the UI — so the contract that says nothing is dropped silently
  was, in practice, silent. They are returned on the manifest and persisted.
  Codex did not even build a list (it ignored `plan.rules` entirely), and
  Gemini/Kimi blamed the wrong feature ("no glob-scoped rules") while reassuring
  about something that was not dropped.
- **Deselecting an agent left an orphaned, still-invocable native subagent.**
  `.gemini/agents/<id>.md` and `.kimi-code/agents/<id>.md` were written per id
  and never pruned, and the manifest is rebuilt from scratch — so `@qa-expert`
  stayed live forever and no removal path could see it. Pruning is scoped to what
  the previous manifest recorded, never a directory wipe.
- **Seventeen agents never got a path-scoped rule file.** Six of the fifteen
  directories under `agents/` had no entry in `categoryMap`, so mobile, cloud,
  data, gamedev, industrial and bitcoin agents fell through to `core` — which is
  always-on. The token-cost reduction path-scoped rules exist for was inverted
  for exactly the categories with the longest descriptions. `validate-catalog.mjs`
  now fails if a directory has no category.
- **Rule files were neither reconciled nor tracked.** `installedRuleFiles` was
  *assigned* on each install rather than merged, so a rule file a later install
  no longer wrote vanished from the record while staying on disk, unreachable by
  any removal path. They are now diffed against the previous install and removed,
  and recorded in `manifest.files` so reinstall's preview can see a local edit and
  the per-file "keep my version" opt-out can protect it.
- **`validatePathWithinBase` canonicalized only the leaf.** A symlinked
  *intermediate* directory redirected every write underneath it: a junction at
  `<project>/.claude` sent 23 files outside the project with no error. It now
  canonicalizes the deepest existing ancestor, and refuses a path it cannot
  canonicalize rather than trusting it. The unguarded `mkdir` sinks in
  `substrate.ts` go through it too.
- **`removePathScopedRules` used a bare `startsWith` on the raw string**, so
  `.claude/rules/../../../x.md` passed and resolved outside the project — the
  only remaining barrier being a marker every dev-suite rule file on the machine
  carries, which is to say rule files in the user's *other* projects. It resolves
  first and compares after, with separators normalised so Windows is not silently
  exempt.
- **Wizard credentials were committable and unmentioned.** The env values a user
  types are written verbatim into up to seven config files, two of which teams
  routinely commit, and the local backup directories hold copies. A marked
  `.gitignore` block now covers both; it is deliberately not tracked in the
  manifest, since `.gitignore` is the user's file — uninstall strips only the
  block.
- **The file viewer served MCP configs while hiding assistant directories.**
  `.env` was denied while `/api/files/read?file=.cursor/mcp.json` returned the
  same credential verbatim, and only `.claude` was whitelisted, so a
  multi-assistant install was largely invisible in the tree. Every assistant
  directory is now listed, and every MCP config is on the secret deny-list.
- **`acceptFiles` flattened every generated path** with `path.basename`, so a Go
  server previewed as `models/models.go` + `handlers/handlers.go` +
  `routes/routes.go` landed in one directory with three different package
  clauses — `go build` fails outright. The relative structure is preserved,
  traversing segments are rejected explicitly, and the containment check still
  bounds the result.
- **`POST /api/upgrade/install-agent` could not find six agent categories**: it
  hardcoded nine of the fifteen directories. The list is read from disk now.
- **Re-applying a hook-merge feature appended a duplicate** instead of replacing
  the entry with the same matcher, so the prompt fired twice per event.
- **An MCP config could be silently discarded.** Valid JSON of an unexpected
  shape (`[…]`, `null`, a string, or a non-object under `servers`) fell through
  to `{}` without throwing, so the adapters' skip-and-report branch never fired.
  It now raises `McpConfigParseError` like any other unusable file. A UTF-8 BOM —
  the Windows default, on a product that ships a Windows desktop app — made every
  merge refuse the file with a misleading "not valid JSON"; it is stripped before
  parsing and not re-emitted.
- **A stale `_README.md` survived an eager re-install**, still instructing the
  model to call a `skill-loader` server that mode does not install, and its
  "runtime requirement" paragraph claimed `DEV_SUITE_ROOT` was set in `.mcp.json`
  (it is not), named Claude Code's config even for a Cursor-only install, and
  baked the installing machine's absolute path into a project file — pointing it
  at a directory without `skills/` makes the server throw on startup. The index
  is removed before each install, rewritten only in lazy mode, and mirrored to
  `.agents/skills` so the assistants that read only the mirror can see it.
- **The mirror stopped being a mirror** when a re-install dropped the
  agents-reading target, leaving stale skills that Copilot, Cursor and Cline still
  read. It is reconciled either way, removing only folders dev-suite marked.
- **A pre-existing directory occupying a flattened skill name silently suppressed
  that skill**: the name still landed in the agent's frontmatter while nothing
  resolved it, and `cleanStaleSkills` never cleared a directory without a
  `SKILL.md`, so it could not self-heal.
- **`previewReinstall` could not report a deleted managed file** — it hashed to
  null and fell through both branches, so the reinstall recreated it with no
  mention. **Reinstall backups accumulated unboundedly** inside the project,
  each holding a copy of the user's credentials; the three most recent are kept.
- **The wizard tab was hidden once anything was installed**, so there was no way
  to add an assistant afterwards — a Cursor user who later adopted Codex had to
  uninstall to reach the step. A non-array `targets` in the manifest threw an
  uncaught TypeError out of assistant detection and hard-blocked the wizard.
  `selectedAssistants` was not reset when the project path changed, carrying one
  project's choice into another. `Step5Install` discarded the server's error and
  showed a fixed string.
- **Dev-suite's own substrate made every project self-detect as Claude Code**:
  `.claude` is written for every install whatever the targets, so any project it
  had touched looked like a Claude Code project on the next run. Markers
  dev-suite writes itself are ignored once a manifest exists.
- **`AGENTS.md` promised things six assistants cannot do**: slash commands
  (`.claude/commands` is Claude-Code-only), `@agent` delegation to Codex and
  Cline, which load no agent files at all, automatic glob activation for targets
  with no glob mechanism, and an API-validation hook only Claude Code runs. Each
  is now written only when it applies. Deselecting Claude Code left a legacy
  routing section in `CLAUDE.md`; it is stripped.
- **Cursor `.mdc` `globs:` still opened with `*`** for 7 of 12 categories,
  because reordering cannot help when every glob starts with one. The value is
  quoted when it does.
- **`model:` was never parsed.** It is on every agent file and drives real cost,
  but `parseAgent` ignored it, so nothing downstream could display or check it —
  and a custom agent with an unrecognised value validated as OK and *displayed*
  as sonnet, making a typo invisible. Both are fixed, and `validate-catalog.mjs`
  now rejects a `model:` that is not sonnet, opus or haiku.
- **Uninstalling no longer deletes the user's own files.** `uninstall()` unlinked
  every entry in `manifest.files`, and multi-assistant support newly put the files
  dev-suite *merges into* on that list. Uninstalling therefore deleted hand-written
  `AGENTS.md` prose, `.codex/config.toml` (model, comments, `[tui]`),
  `.gemini/settings.json` (theme and the user's own MCP servers), `.cursor/mcp.json`
  and `.claude/settings.json` permissions outright — with `errors: []`, no backup,
  and reported as success, contradicting the command's own documented list of what
  it preserves. A file dev-suite merged into is now un-merged instead of deleted:
  its own entries come out, everything else is written back, and the file is
  removed only when nothing of the user's is left in it
  (`installation/uninstall.ts`).
- **Uninstalling no longer destroys `custom/` agents and skills.**
  `.claude/agents` and `.claude/skills` were removed with
  `rmSync({recursive:true})` and no guard, taking every dashboard-authored custom
  agent and skill with them — while the CLI printed "directories removed when empty
  of user content". Both trees are now walked file by file: only what the manifest
  or an ownership marker attributes to dev-suite is removed, parents are pruned
  bottom-up when empty, and `custom/` is never touched.
- **A manifest path can no longer point outside the project.** The unlink loop did
  `path.join(projectPath, filePath)` with no `..` check, so a manifest listing
  `../../.ssh/authorized_keys` deleted that file and reported it in `removed[]`.
  Every path is now bounds-checked, and a rejected entry is reported as an error
  rather than silently skipped.
- **The cross-tool `.agents/skills` mirror is removed on uninstall**, which it never
  was — the whole tree was left behind. Only folders carrying dev-suite's ownership
  marker go: reference doc section 2.2 makes that directory shared ground with
  Copilot, Cursor, Codex, Gemini, Kimi and Devin.
- **Re-installing no longer deletes skills dev-suite did not write.**
  `cleanStaleSkills` inferred ownership from "this folder contains a SKILL.md",
  which is equally true of a skill the user wrote, and the same rule ran over
  `.agents/skills`. Dev-suite now writes a `.dev-suite-owned` marker into each skill
  directory it materialises and removes only marked ones; directories recorded in a
  manifest written before markers existed are still recognised, so upgrading does
  not strand stale skills (`installation/skill-ownership.ts`).
- **A rule id can no longer escape the rules directory.** `rules` is
  `z.array(z.string())` with no pattern and the id was interpolated straight into
  both the source lookup and the destination, so `rules: ['../../README']`
  overwrote a project's README.md with dev-suite's — reachable without any crafted
  request, because `reinstall.service.ts` reads the id list back out of the
  project's own `.dev-suite.json` during a Sync. The id is now validated at the
  sinks (`isValidRuleId` in `rules.service.ts`), the destination is bounds-checked,
  and the Sync path filters the list.
- **A failed install rolls back instead of leaving a half-installed project.**
  `install()` wrote with no snapshot and writes the manifest last, so a throw
  part-way through the adapter loop left files on disk with no record of them —
  `.mcp.json` overwritten to `{"mcpServers":{}}`, `.claude/` and `.mcp-servers/`
  populated — while `getStatus()` reported "not installed" and the dashboard
  offered the wizard again. The write phase now snapshots every surface it may
  touch and restores it on failure (`installation/write-guard.ts`), the same
  discipline `reinstall.service.ts` already had. `InstallConfig.createBackup`
  turns it off for the reinstall flow, which has already taken its own backup.
- **Writers no longer overwrite an agent or rule file the user wrote.**
  `.gemini/agents/<id>.md`, `.kimi-code/agents/<id>.md`, `.claude/agents/<id>.md`
  and the path-scoped rule files were written unconditionally, replacing a
  hand-written prompt with no backup and no report — and then recording it as
  dev-suite's, so a later uninstall deleted what had been the user's file. Gemini
  and Kimi are the sharp cases: detection pre-selects them precisely because those
  directories already exist. A file is now replaced only when the previous manifest
  recorded it, and a preserved file is reported as a skipped capability
  (`installation/managed-file.ts`).
- **Codex TOML merge: a comment on a table header no longer corrupts the file.**
  `isTableHeader` required the line to end with `]`, so `[mcp_servers.mine]  # my
  server` was not recognised as a header: the user's table was absorbed into the
  section above it and deleted along with it — silently, because the output was
  still valid TOML, and by default, since dev-suite appends its tables last. An
  annotated *managed* header had the mirror-image bug, producing a duplicate table
  that TOML forbids, so Codex would load none of the project config while the
  adapter logged success.

- **Five commands are no longer dropped by strict frontmatter parsers.**
  `argument-hint` was written with bare brackets, which YAML does not read as
  the documented string: `[project-path]` parses as the array
  `["project-path"]` (`init-project`, `uninstall`, `uninstall-dev-suite`),
  while `[--quick] [--verbose]` and `[version] — e.g. ...` are a flow sequence
  followed by trailing content — invalid YAML that makes the *entire*
  frontmatter block throw, taking `name`, `description` and `allowed-tools`
  down with it (`health-check`, `release-promote`). Claude Code tolerated both
  shapes, so this stayed invisible until GitHub Copilot CLI ≥1.0.65 tightened
  its type check and silently stopped listing the commands. All five values are
  now quoted. Reported and fixed by @thejesh23 in #112 / #113.
- **Documentation MCP server: git-mode now reaches KB content that lives under a
  different path than its record keys.** `fetch_docs`/`list_topics` previously
  rebuilt the KB path from the `{technology}/{topic}` record keys, ignoring the
  index `local` field. When the knowledge base stores a topic elsewhere (e.g.
  technology `bitcoin-consensus` → `bitcoin/protocol/consensus/overview.md`),
  git-mode looked in the wrong place, failed, and silently degraded to live HTML
  scraping. Path resolution now derives the KB directory and file from `local`
  (new `resolveKbCoords`/`resolveKbDir` helpers, with traversal guards), falling
  back to the key-derived path when `local` is absent. This makes ~526 additional
  (technology, topic) pairs — whole domains such as `bitcoin-*`, most `rag-*`,
  and `gamedev-2d-art-*` — serveable from the KB instead of via live scraping,
  raising git-mode reachability from ~40% to ~85% of indexed pairs.
- **Documentation MCP server: repointed 10 dead upstream doc URLs** (the ones with
  no KB fallback either — `gin`, `echo`, `fresh`, `nx`, and the OWASP JWT
  cheatsheet used by `jwt`/`cryptography`) to their web-verified current pages, so
  those live-only topics resolve again. Full audit in `docs/kb-audit-2026-07.md`.

- **The documented browser entry point now works from a clean clone.**
  `init-project.sh`, `init-project.ps1` and `/ui-wizard` all launched
  `configurator/dashboard/server.cjs`, a file that has never existed in this
  repository and that no build produces — both launchers exited 1 and the slash
  command died with `MODULE_NOT_FOUND`. They now launch the server's real entry
  point (`server/dist/index.js`) and build the server and UI on first run.
  Because the Express app was a pure JSON API that never served HTML (the Electron
  shell loads the Vite bundle itself with `loadFile`), the browser flow was
  missing its other half too: a new `server/src/frontend.ts` serves the built SPA
  with a client-side-routing fallback, or an explanatory 503 when the UI has not
  been built. `scripts/check-docs-sync.mjs` now fails CI if a launcher ever again
  points at something the build does not produce.
- **The Windows MCP setup script built 4 of the 11 servers.**
  `scripts/setup-mcp-servers.ps1` hardcoded a four-name list while its bash twin
  derived the list from the npm workspaces, so Windows users routed there by
  `init-project.ps1` were left with seven servers that had no `dist/index.js` —
  including `skill-loader`, which is always required. It now reads the workspaces
  the same way.
- **The MCP tool-description CI gate was passing on data that violated it.**
  `scripts/audit-mcp-descriptions.mjs` required the opening quote on the same line
  as `description:`, so every multi-line field was silently skipped: it reported
  "Over limit, NOT justified: 0" while 19 descriptions across six servers exceeded
  120 characters with no justification. The extractor now reads the whole string
  expression (multi-line templates and `+` concatenation included), and all 19
  descriptions have been shortened — 280 fields are measured, up from 235.
- **The uninstaller removed nothing and reported success.** Both
  `commands/uninstall-dev-suite.md` (an embedded script) and
  `scripts/uninstall-dev-suite.sh` parsed manifest shapes that have never existed
  — a line-based `grep -oP` over a pretty-printed JSON array of objects in one,
  `.actions.files_copied[]` in the other. Manifest parsing now lives with the code
  that writes the manifest: a new headless CLI
  (`npm run uninstall -- --project <path> [--dry-run] [--json]`) calls the same
  `InstallationService.uninstall()` the dashboard uses, and both documented entry
  points are thin wrappers over it. This replaces roughly 800 lines of shell.
- **Slash commands were never installed, but uninstall deleted the directory.**
  `installCommands()` now writes the project-facing `commands/*.md` into
  `.claude/commands` when Claude Code is a target (maintainer-only release and
  community commands excluded), tracked in the manifest. `relCommandsDir` has been
  removed from uninstall's recursive `dirsToRemove`, so a user's own commands in
  that directory survive — dev-suite's are removed individually, the way rule
  files already were.
- **`/sync-dev-suite` documented backups it does not make.** The command claimed
  it "creates backups before modifying files"; only `.mcp.json` is backed up,
  while agents, skills and commands are overwritten with a plain `cp`, and step 1
  runs an undocumented `git reset --hard` on the dev-suite checkout. The doc now
  states both plainly, lists the real nine steps, and points at
  `/reinstall-dev-suite` for anyone with local edits.
- **Cline silently discarded selected rule templates.** Its adapter never
  inspected `plan.rules`, unlike every sibling adapter, so a Cline install dropped
  them with no degradation report. It now reports `rule-templates` as skipped.
- **Four adapter and writer file headers contradicted the code below them** — the
  Gemini adapter denied writing the native subagents it writes, the Kimi adapter
  claimed skipped-capability reports it never pushes, and the Gemini subagent
  writer cited Cursor's section of the format reference instead of Gemini's.
- **`registry/features.json` declared a `matcherBuilder` that nothing dispatches.**
  Three hook features named a builder function that does not exist and is never
  called, so applying them wrote a matcher-less `SubagentStop` hook. They now carry
  an explicit `matcher`, and the dead field is gone from `HookMergeConfig`.
- **MCP metadata corrections**: `code-quality`'s `tools[]` shipped
  `{name, description}` objects where the type is `string[]` (the dashboard
  rendered them as `[object Object]`); `documentation` did not declare its
  `list_docs` tool; and `api-explorer` declared no env vars at all despite reading
  `API_EXPLORER_ENDPOINTS` — with `envVars: []` the wizard never prompted for it,
  so the server shipped inert while its README documented a configuration
  mechanism that did not exist.
- **API caching doc**: `useApi(..., { cache: false })` is a TypeScript error —
  `UseApiOptions` omits `cache`; the option is `useCache`. The debug-logging
  instruction (`localStorage.setItem('debug', '*')`) does nothing; the frontend
  logger enables `debug` from `import.meta.env.DEV`.
- **Launcher Node floor** raised from 18 to 20 in both scripts, matching the
  documented prerequisite.
- **CHANGELOG hygiene**: an Updates-tab entry filed under `[1.12.0]` describes a
  change that landed after that tag and was already recorded under `[Unreleased]`;
  it has been removed. `[1.9.0]` is marked as never tagged — only `v1.9.0-rc.1`
  was published.

### Tests

- Regression suites for each tier of the audit: `audit-2026-tier0.test.ts`
  through `tier4`, plus `src/__tests__/audit-2026-tier1.test.tsx` and
  `App.wizard-redirect.test.tsx` on the client, and per-server suites under
  `mcp-servers/*/tests/`.
- **Fixtures that could not detect the bug they covered were corrected.** The
  templates fixture placed files at the template root rather than under `files/`,
  which is why it could not see that the prefix was never stripped.

## [1.12.0] - 2026-07-02

### Fixed

- **External links now work in the packaged Electron app.** The preload script
  exposes `electronAPI.openExternal` (backed by a new `open-external` IPC handler
  that validates URLs against the https allowlist), and `setWindowOpenHandler`
  routes allowlisted URLs to the system browser instead of silently denying
  everything. `console.anthropic.com` was added to the allowlist so the Usage
  panel's "Add Credits" / "Enable Extra Usage" / API-key links open correctly.

### Added

- **`scripts/validate-catalog.mjs` — component-catalog consistency check, run
  in CI.** Validates that every MCP workspace has a complete `metadata.json`
  (including `detectedWhen`), that `package.json` versions match the
  `new Server()` version literals, that `recommendedFor` / agent-frontmatter
  `skills` / `mcp_servers` references resolve, and that `registry/*.json`
  parses with existing `$schema` refs. It already caught and fixed: a broken
  `frontend/react` skill reference in `code-reviewer`, version drift in 5 MCP
  servers, missing `detectedWhen` in 6 metadata files, and the missing
  `registry/features.schema.json`.

### Changed

- **`codegen.service.ts` split by target-language family** (2,010 → ~500
  lines). Code generators now live in
  `server/src/services/codegen/` (`typescript.ts`, `java.ts`, `python.ts`,
  `go.ts`, plus `spec-parser.ts`, `targets.ts`, `shared.ts`); the service file
  keeps only the `CodeGenService` class with an unchanged public surface.
  Pure move-refactor, no behaviour change.

- **Shared API-contract types are now kept in sync and enforced in CI.** The
  hand-maintained duplicate type files between `src/types/` (frontend) and
  `server/src/types/` had drifted (stale `ChatMessagePayload`, missing
  `isDefault` on `McpServer`, lost JSDoc, and more). Eight contract file pairs
  (`agents`, `api`, `core`, `git`, `mcp`, `orchestrator`, `reinstall`,
  `release`) are realigned to the runtime-verified shape, marked with a
  `KEPT IN SYNC` header, and checked byte-for-byte (modulo ESM import
  extensions) by the new `scripts/check-type-sync.mjs` in CI. Side-specific
  files (`custom-agents`, `templates`, `upgrade`) are documented as
  intentionally different.

- **GitHub auth flow extracted into `GitAuthService`**
  (`configurator/dashboard/server/src/services/git/git-auth.service.ts`). The
  ~126-line inline `/auth-login` handler and its module-level mutable state in
  `git.routes.ts` now live in a dedicated, unit-tested service (process
  lifecycle, one-time-code parsing, status polling, cancel/cleanup). Concurrent
  `/auth-login` calls no longer race: a second call joins the in-flight login
  and receives the same one-time code instead of killing and respawning the
  `gh` process. Observable API behaviour is otherwise unchanged.

- **CI now enforces what it builds:** `ci.yml` typechecks and builds the
  frontend (`tsc && vite build`), runs the MCP-server workspace test suites
  (previously local-only, including the SSRF/ReDoS security suites), and also
  triggers on direct pushes to `main` (previously pull requests only).
  `log-analyzer` uses `--passWithNoTests` until it gets its first suite.

### Removed

- Repository housekeeping: removed the orphaned `mcp-servers/shared/` package
  (never in the npm workspaces, imported by nothing, yet bundled into the
  Electron build), dead files in `server/src/services/`
  (`orchestrator.service.ts.old`, two leftover `.sh` scripts), and the tracked
  runtime `.dev-suite.json` (forbidden by the repo rules). `.gitignore` now
  covers `*.prt` agent-test artifacts and the bundled `node-x64/` runtime.

### Security

- **PR-CI-surfaced fixes** (first run of MCP tests + CodeQL over the moved
  codegen code): `getDiffForReview` now enforces string type, `..` barrier,
  containment, and realpath canonicalization on `repoPath` before using it as
  a spawn cwd; the codegen YAML-fallback regexes were rewritten linear-time
  (polynomial backtracking on untrusted spec content).

- **Second hardening round — gaps found re-auditing the first pass:**
  - **`benchmark_code` Java runtime now honours the raw-code gate** (it had no
    `PERF_PROFILER_ALLOW_RAW_CODE` check and ran arbitrary Java by default).
  - **SSRF guards now block IPv6 and encoded-IP bypasses** (`::ffff:` IPv4-mapped,
    `fc00::/7` ULA, `fe80::/10` link-local, and decimal/octal/hex IPv4 forms) across
    performance-profiler, api-tester, database-query, and the dashboard
    `live-performance` route; DB-URL validation now fails closed on DNS-resolution
    failure, and redirects are re-validated per hop.
  - **`explain_query` now runs inside a `READ ONLY` transaction** (EXPLAIN ANALYZE
    previously executed statements with no read-only wrapper).
  - **Dashboard server:** `/api/files/read` denies secret files
    (`.dev-suite/usage-config.json`, `.env*`, `*.pem`, `*.key`, `id_*`); path
    containment compares with a trailing separator (no sibling-dir escape);
    git stage/unstage/discard use a `--` end-of-options separator; the permission
    prompt times out to **deny** (was allow); `deepMerge` blocks prototype-pollution
    keys; request-log redaction matches by substring incl. URL query params;
    `mcp-suggestions`/`analyze-mcp` validate input; CSP drops `'unsafe-inline'`
    from `script-src`; production server build emits no sourcemaps.
  - **CI:** remaining workflows (`ci.yml`, `codeql.yml`, `e2e.yml`) pin all
    third-party actions to commit SHAs.
  - The misleading dead symlink-escape check in `validateScriptPath` was removed;
    `security-scanner` container scans reject leading-dash targets.

- **Hardening pass across MCP servers, dashboard server, frontend, Electron, and
  CI** (follow-up to the June 2026 audit):
  - **performance-profiler `benchmark_code` no longer executes attacker-controllable
    raw code.** The bypassable regex blocklist was removed; the tool now takes a
    validated `scriptPath` by default, with raw-code execution gated behind an
    opt-in `PERF_PROFILER_ALLOW_RAW_CODE=1` flag. `runCommand` was converted from
    `exec()` (shell) to `execFile`/argv (no shell) across all profilers.
  - **SSRF guards added** to performance-profiler (`profile_endpoint`,
    `replay_flow`, `stress_test`) and database-query (`compare_schemas`,
    `generate_migration` reject private-range / metadata DB URLs and redact
    credentials). `validateScriptPath` now requires absolute paths and resolves
    symlinks; api-tester file-read tools validate paths.
  - **security-scanner** ReDoS-guards user-supplied `excludePaths`; **docker-manager**
    bounds the `tail` parameter.
  - **Dashboard server:** Anthropic admin API key is masked in `GET /usage/config`
    and added to log redaction; `Host`-header validation middleware blocks DNS
    rebinding; the `gh auth` flow and code-review/management git calls use
    `shell:false`; `addMcpServer` runs `npm install --ignore-scripts`; Zod
    validation and size/limit caps applied to git, management, orchestrator, and
    logging routes; Claude hook commands validated before write.
  - **WebSocket auth** moved from the URL query string to a first-message `auth`
    handshake (token no longer leaks to logs/history), with a 5s auth timeout.
  - **Frontend:** production sourcemaps disabled; `window.open`/`openExternal`
    gated behind an `https`-only allowlist helper.
  - **Electron:** `shell.openExternal` restricted to an `https` host allowlist;
    unused `versions` preload surface removed; CSP rationale documented.
  - **CI:** bundled Node.js download verified against `SHASUMS256.txt`; all
    third-party GitHub Actions pinned to commit SHAs; `community.yml`
    `pull_request_target` jobs owner-guarded.

### Fixed

- **Uninstalling from the full-screen Manage modal now returns to the install
  wizard.** Uninstall correctly reset state and navigated back to the setup
  wizard when triggered from the Manage *tool window*, but the full-screen
  **Manage** modal mounted `ManagePanel` without an `onUninstall` handler, so
  uninstalling there left the modal open on a now-empty panel. The modal now
  wires the same handler — it closes itself, clears `isInstalled`, returns to
  the wizard (step 1), and invalidates the API cache.

- **MCP servers no longer break on install when `npm` is unavailable.**
  Installed servers previously shipped as unbundled `dist/index.js` files with
  bare imports, relying on a post-copy `npm install --omit=dev` in the target
  project to fetch runtime dependencies. That step is network/`npm`/PATH
  dependent and failed silently inside the packaged Electron app (where
  `process.execPath` is the Electron binary, not Node, and the GUI process PATH
  often lacks `npm`), leaving servers whose `.mcp.json` entry crashed with
  `ERR_MODULE_NOT_FOUND`. Each MCP server is now built into a **self-contained
  esbuild bundle** at dev-suite build time — every third-party dependency is
  inlined, so the copied server needs nothing but Node. The install /
  reinstall flow no longer runs `npm install` for MCP servers at all.

### Changed

- **MCP server build is now an esbuild bundle, not `tsc` emit.** Each server's
  `build` script type-checks with `tsc --noEmit` and then bundles
  `src/index.ts` into a single self-contained `dist/index.js`
  (`mcp-servers/scripts/bundle.mjs`). The bundler is **fail-loud**: it inspects
  esbuild's metafile and fails the build if any non-builtin dependency is left
  external (the only allowed externals are optional native add-ons —
  `bufferutil`, `utf-8-validate`, `pg-native` — that `ws`/`pg` degrade
  gracefully without). This guarantees new or updated components that pull in
  new dependencies have them bundled at build time; install / reinstall /
  upgrade on the user's machine never touch npm for MCP servers.

### Security

- **Hardened shell/command-injection surfaces and input validation across the
  backend and MCP servers** (security audit remediation):
  - Git-hook generation no longer writes user-supplied `script` or
    `protectedBranches` verbatim into executable `.git/hooks/*` files. The hook
    install schema dropped its `.passthrough()` and now validates per-hook
    config: custom scripts are restricted to a safe-character allowlist and
    branch names go through `validateGitRef` (plus single-quote escaping in the
    generated script as defense-in-depth).
  - The `code-quality` MCP server now validates every tool's arguments with Zod
    (previously raw `as unknown as` casts) and spawns all language linters with
    `shell: false` (was `shell: true`), so metacharacters in a `filePath` can no
    longer be interpreted by a shell.
  - The `documentation` MCP server's KB fetcher uses `execFile` with argument
    arrays instead of `exec` string interpolation, and validates
    `KB_REPO_BRANCH` against a safe pattern (falls back to `main`).
  - The `database-query` MCP server wraps every query in a read-only Postgres
    transaction (`SET TRANSACTION READ ONLY`) so writes are rejected at the
    engine level regardless of the SELECT-prefix text check.
  - The npm package-installer spawns with `shell: false` (Windows-safe `.cmd`
    resolution), closing a CMD-metacharacter injection path.
  - The `live-performance` URL probe extends its SSRF blocklist to IPv4-mapped
    IPv6, ULA (`fc00::/7`), link-local (`fe80::/10`) and unspecified addresses
    (loopback remains intentionally allowed and is now documented).
  - `files/read` resolves symlinks with `realpathSync` before the containment
    check, blocking symlink escapes out of the project root.
  - Error responses never include stack traces; the raw error message is only
    surfaced with the explicit `DEV_SUITE_DEBUG_ERRORS=true` opt-in.
  - WebSocket token comparison uses `crypto.timingSafeEqual`.
  - The release-check service only exposes a `releaseUrl` that starts with
    `https://github.com/`, and the dashboard banner re-validates the scheme —
    closing an open-redirect / `javascript:` vector on API-sourced URLs.
  - `getDevSuiteDir()` is consolidated into a single validated helper (three
    copies previously skipped the `DEV_SUITE_DIR` existence/absolute/traversal
    checks). Silent hash-read failures now log; `saveManifest` throws on write
    failure; stray `console.warn` calls moved to the structured logger; native
    `alert()` dialogs replaced with the in-app toast system; file-content
    preview runs Shiki output through DOMPurify as defense-in-depth.

## [1.11.0] - 2026-06-02

### Fixed

- **Splash logo clipped at the top.** The Electron splash window was 520×400, but
  with the project-path selector visible the content (logo + tagline + 4 steps +
  path selector + version) needs ~490px. Because the container centers its content
  vertically with `overflow: hidden`, the overflow spilled off the top and cropped
  the "Dev-Suite" wordmark. Increased the splash window height to 520px so the full
  content fits while staying centred (`electron/main.cjs`).

### Added

- **GitHub release update alert.** The dashboard now checks the latest published
  GitHub release of dev-suite and compares it against the running version
  (`package.json`), showing a dismissible "Update available: vX.Y.Z" banner in
  the header when a newer release exists. Backend endpoint
  `GET /api/release-check` (new `release-check.service.ts`) queries
  `releases/latest` for `claude-dev-suite/claude-dev-suite` — unauthenticated
  (public repo), using `GH_TOKEN`/`GITHUB_TOKEN` only if present, with a 1h
  in-memory cache, a 5s timeout, and graceful degradation on network/rate-limit
  errors. Suppressed inside the packaged Electron app (the native auto-updater
  already covers app updates) and dismissible per version; fills the gap in
  web/dev where the Electron updater does not run.
- **Erase-and-replace reinstall/sync.** A new transactional way to bring an
  installed project back in line with the current dev-suite source, replacing
  the incremental upgrade engine for component sync (which only covered
  `hook-merge`/`agent-replace` and had no orphan removal). It scopes its erase
  to manifest-tracked *managed* files (agents, MCP servers, rules) and
  re-installs from `.dev-suite.json`, so it removes orphaned/renamed components,
  while preserving user content: custom agents/skills under `custom/`, user text
  in `CLAUDE.md` (outside the dev-suite markers), and user keys in
  `.claude/settings.json`. Locally modified managed files are surfaced in a
  preview with a per-file **Overwrite / Keep** opt-out. The whole operation is
  wrapped in a backup + automatic rollback on failure, and a post-install verify
  (tracked files exist, `.mcp.json` has absolute server paths). Surfaced via a
  new **Reinstall / Sync** tab in the dashboard Updates view
  (`ReinstallPanel` + `useReinstall`), a `POST /api/reinstall/{preview,execute}`
  API, a headless CLI (`npm run reinstall -- --project <path> [--dry-run|--yes|--keep …]`),
  and a `/reinstall-dev-suite` slash command.
- **`cleanStaleSkills` now preserves the reserved `.claude/skills/custom/`
  folder** (previously any top-level skill dir containing a `SKILL.md` — including
  user `custom/` skills — was wiped on every install/reinstall).
- **Multi-domain architect.** The `architect` agent was reworked from a
  web/enterprise-biased agent into a domain-agnostic one. It now runs a
  "Step 0 — Domain routing" protocol (classify the request's domain, then
  discover + load the relevant skills via `skill-loader`/`Skill` before
  designing) and uses a small domain-agnostic `core_skills` + on-demand
  `extended_skills`.
- **`systems/` skill pack** — low-level / systems architecture domains the
  catalog lacked: `os-kernel-architecture`, `embedded-rtos`,
  `systems-networking`, `storage-engines`, `distributed-consensus`,
  `virtualization`, `hardware-aware-design`, `data-intensive`,
  `security-architecture`.
- **`ai-systems/` skill pack** — AI-integrated systems architecture (decision
  layer): `edge-inference`, `inference-serving-topology`, `hybrid-edge-cloud`,
  `ai-hardware-selection`, `model-gateway-routing`, `agentic-architecture`.
- **Generalized vertical architecture skills** (engine-agnostic counterparts of
  existing domain-specific packs): `systems/distributed-ledger` (from
  `bitcoin/*`), `systems/cyber-physical` (from `industrial/*`),
  `systems/game-engine-architecture` (from `gamedev/unity-*`).

### Fixed

- **Installed agents now use Claude Code's native subagent frontmatter, so tool
  restrictions and skill preload actually take effect.** Previously the
  installer copied agents verbatim, leaving dev-suite's `allowed-tools:` field
  (which Claude Code ignores for subagents — they silently inherited *all*
  tools) and path-style `skills:` entries (which don't match the flattened skill
  directories, so preload was skipped with a "skill not found" warning). The
  installer now rewrites each `.claude/agents/*.md` at install time into native
  `tools:` + `mcpServers:` + flat `skills:` via a new `toInstalledAgentContent`
  transform, and installs skills as flat top-level dirs in both eager and lazy
  modes. Verified end-to-end against Claude Code 2.1.158: subagents are now
  restricted to their declared tools, preload their core skills without
  warnings, and reach their MCP servers (incl. `skill-loader`) at runtime.

## [1.10.0] - 2026-05-18

Minor release — adds water-treatment domain expertise to dev-suite. New
`membrane-expert` agent for Reverse Osmosis (RO), Nanofiltration (NF), and
Electrodeionization (EDI) processes, backed by six knowledge skills covering
the full diagnostic chain: pretreatment → fundamentals → NF distinct
selectivity → troubleshooting → autopsy → economics/EDI. First domain-vertical
agent in dev-suite (previous industrial agents were DCS/PLC engineering only).

### Added

- **membrane-expert agent** — Reverse Osmosis and EDI process expert (Sonnet)
  for water treatment, desalination, ultrapure water, and pharmaceutical WFI.
  Covers ASTM D4516 KPI normalization (NPF, NSP, NDP), fouling/scaling
  diagnostics, CIP planning, integrity testing, SEC/LCOW economics, EDI
  sizing with FCE, and regulatory citation (ASTM, ISO, USP, Ph. Eur., WHO,
  EN, SEMI). Bilingual IT/EN. Filed under `agents/industrial/`.
- **Six new industrial skills** backing the agent:
  - `industrial/membrane-ro-fundamentals` — formulas, standards reference,
    vendor design windows (DuPont, Hydranautics, Toray, Suez, LANXESS),
    water chemistry, EDI quick reference, IT/EN glossary
  - `industrial/membrane-troubleshooting` — diagnostic frame of reference,
    fouling taxonomy, scaling by mineral species, integrity loss, CIP
    decision matrix, ASTM D4516 trend-based diagnostics, baseline schema
  - `industrial/membrane-economics-edi` — SEC/LCOW benchmarks, lifecycle
    decision matrix, EDI fundamentals + FCE, 8 EDI failure modes, EDI vs
    Mixed-Bed DI economics, pharma UPW/WFI regulatory context
  - `industrial/membrane-pretreatment` — pretreatment chain architectures
    (SWRO open/beach well, BWRO well/surface, tertiary reuse), KPI targets
    (SDI, turbidity, AOC, Fe/Mn), coagulation chemistry, antiscalant
    selection, SBS dechlorination + the oxidant paradox, biocide strategy
  - `industrial/membrane-nf` — Nanofiltration distinct from RO/UF: DSPM-DE
    rejection mechanism, IEP-driven pH selectivity tuning, vendor matrix
    (NF270/NF90/NF200/NF245, Suez DK/DL/HL, Toray SUL, Pentair tubular),
    applications (softening, NOM removal, offshore sulfate, mining, dairy,
    OSN), per-ion rejection tracking
  - `industrial/membrane-autopsy` — autopsy decision matrix, sampling and
    preservation protocol, lab method suite (visual, weight-loss, dye test
    per ASTM D6908, SEM/EDS, FTIR, biofilm characterization, Fujiwara
    chlorine confirmation, cross-section), findings-to-action interpretation,
    warranty claim workflow (open RMA before pulling element)

### Changed

- README "Industrial Automation Agents" section renamed to "Industrial
  Agents" to host both DCS/PLC automation and water-treatment process
  expertise.

## [1.9.0] - 2026-05-14 (never tagged — only `v1.9.0-rc.1` was published; these changes shipped in 1.10.0)

Minor release — Dev-Suite Dashboard is now published as a native
installer for **Windows, macOS (Apple Silicon + Intel), and Linux
(AppImage / .deb / .rpm)**. The previous workflow only produced a
Windows `.exe`. Existing users see no behavioural change; new platforms
gain a one-click installer flow.

### Added

- **Cross-platform release artifacts** — every tagged release now ships:
  - Windows: NSIS `Setup-x.y.z.exe` (x64) + blockmap + `latest.yml`
  - macOS: `arm64.dmg` and `x64.dmg` + blockmaps + `latest-mac.yml`
  - Linux: `AppImage`, `.deb` + `latest-linux.yml` (RPM postponed — see Notes)
- **Multi-platform GitHub Actions matrix** — `release.yml` runs on
  `windows-latest`, `macos-latest`, and `ubuntu-latest` in parallel.
  A new `clean-assets` job runs first to strip stale artifacts.
- **`Desktop App Downloads` section in README** — per-platform install
  steps including unsigned-build mitigations (SmartScreen "Run anyway"
  on Windows, right-click → Open / `xattr -d com.apple.quarantine` on
  macOS, AppImage `chmod +x` and FUSE 2 fallback on Linux).
- **Platform-aware Node.js bundling** — `extraResources` now uses
  `node-${arch}` so per-arch Node distributions can coexist; the macOS
  build packs both `arm64` and `x64` binaries in the same run.
- **System Node.js detection on startup** — the Electron app now probes
  the user's PATH for `node` after the splash screen and, if missing,
  shows a warning dialog with a direct link to nodejs.org. Without a
  system Node, Claude Code cannot spawn the MCP servers listed in
  `.mcp.json`, so the dialog prevents silent failures users would
  otherwise blame on dev-suite. The app still opens (user can dismiss
  the warning) but the message makes the dependency explicit.

### Changed

- **`electron/main.cjs` path resolution** — five helpers
  (`findBundledNode`, `findServerPath`, `findSplashPreload`,
  `findSplashHtml`, `findPreload`) now use `process.resourcesPath` and
  pick `node.exe` vs `bin/node` based on `process.platform`. Required
  for macOS, where resources live under `.app/Contents/Resources/`
  rather than `./resources/`.
- **`CLAUDE.md` release checklist** — extended from 9 to 11 steps to
  reflect multi-platform CI: local rebuild is now an optional Windows
  smoke test, CI publishes the full asset set, and pre-release `rc.N`
  tags are documented for risky releases.

### Notes

- Installers are **unsigned**. macOS users must approve via right-click
  → Open or strip the quarantine flag on first launch. Windows users
  see a one-time SmartScreen prompt. Code signing / Apple notarization
  is planned for a follow-up release.
- **RPM target temporarily disabled.** `rpmbuild` fails when fpm passes
  the productName "Dev-Suite Dashboard" (with space) as the spec
  package name, and fpm swallows rpmbuild's stderr. The AppImage runs
  natively on Fedora/RHEL/openSUSE so users on RPM distros are still
  covered. RPM can be re-enabled later by setting `linux.executableName`
  or shipping a custom spec template.

## [1.8.2] - 2026-05-10

Patch release — eliminates the Claude Code *"N skill descriptions
dropped"* warning on dev-suite installs by promoting the `skill-loader`
MCP server to a built-in capability, introducing a tiered skill schema
on agent frontmatters, and auto-tuning the project's
`skillListingBudgetFraction`. Existing projects continue to work
unchanged; re-installing the dev-suite picks up the new behaviour
automatically.

### Added

- **Tiered skill schema on agent frontmatters** — agents can now declare
  two separate lists:
  - `core_skills:` — always preloaded under
    `.claude/skills/<flat-name>/SKILL.md` (Level 1 description budget).
  - `extended_skills:` — not preloaded; reachable on demand via the
    `skill-loader` MCP server (`list_skills`, `load_skill`).
  Legacy `skills:` is still accepted; when present without
  `core_skills:`, the first 3 entries are treated as core
  (`LEGACY_SKILLS_CORE_CAP`) and the rest fall through to extended.
  This protects Claude Code's Level 1 budget when an unmigrated agent
  declares 20+ skills (e.g. `spring-boot-expert`).

- **`skill-loader` is now a built-in** — `isDefault: true` in its
  `metadata.json` causes the install pipeline to auto-include it
  regardless of user wizard selection, and `Step3McpServers.tsx`
  renders a non-interactive *"Always installed"* badge instead of a
  checkbox. Lazy mode becomes the default for any install where
  `skill-loader` is present. Explicit `skillLoadingMode: 'eager'`
  (`@deprecated`) is preserved as a documented escape hatch.

- **`skill-loader` self-bundles its skills catalog** — a `prebuild`
  step (`scripts/copy-skills.mjs`) syncs `dev-suite/skills/` into the
  package's own `skills/` directory, which is shipped both inside the
  Electron installer (via `extraResources`) and into per-project
  `.mcp-servers/skill-loader/` copies. The server self-resolves at
  runtime to its own bundled catalog, so projects are fully portable
  across machines without `DEV_SUITE_ROOT`. The env var remains a
  documented dev-time override against a live `dev-suite/skills/`.

- **Auto-tuned `skillListingBudgetFraction`** — install pipeline writes
  `0.05` (5%, ~100 descriptions of headroom) into the project's
  `.claude/skills/settings.json` if no value is set. Costs ~10K tokens
  per session (trivial vs ~200K context). User-set values are
  preserved unchanged.

- **Stale skill cleanup on re-install** — `.claude/skills/` is scrubbed
  of dev-suite-managed folders (any subfolder containing a `SKILL.md`)
  before the install populates it, so eager→lazy transitions and
  changes to selected agents don't accumulate orphan descriptions.
  Top-level non-skill files (e.g. user's `NOTES.md`) are preserved.

- **Top-10 heaviest agents migrated to the new schema** — `rag-expert`,
  `sysadmin-expert`, `ux-expert`, `mongodb-expert`,
  `creative-frontend-expert`, `electron-expert`,
  `spring-boot-integration-test-expert`, `windows-driver-expert`,
  `svelte-expert`, `react-expert`. Each declares ≤ 3 individual
  `core_skills`; bundles are exclusively in `extended_skills`.

### Changed

- **`installAgentLazy()` preloads only `core_skills`** (or, for legacy
  agents, the first 3 entries of `skills:`). Extended skills stay in
  the dev-suite catalog and are fetched on demand by `skill-loader` at
  runtime, drastically reducing the `.claude/skills/` footprint.
- **`.claude/skills/_README.md`** rewritten to describe the new
  *core preloaded vs. extended on-demand* model.
- **`installAgent()` (eager mode)** now correctly expands `bundle:<id>`
  references via the shared parser (regression fix: before this
  release, bundle entries were silently dropped in eager mode because
  `parseAgentSkills` used a non-bundle-aware regex).
- **Three duplicate `parseAgentSkills` implementations consolidated**
  into a single `parseAgentSkillsStructured()` in
  `installation/file-operations.ts`. `agents.service.ts`,
  `installation.service.ts`, and `management.service.ts` share the
  same parser (line-by-line, comment-tolerant, bundle-expanding).
- **`Step3McpServers.tsx`** banner copy updated: tiered skill loading
  is now described as built-in, not as something the user enables.

### Fixed

- **`skill-loader.load_skill` honors `disable-model-invocation`** —
  skills tagged this way were already filtered out of `list_skills`
  but could still be loaded by guessing the path. The loader now
  checks the frontmatter and rejects the load.

### Tests

- Three test files extended:
  `configurator/dashboard/server/tests/installation/file-operations.test.ts`
  (parser cap, explicit `core_skills:` bypass, bundle expansion in
  both tiers), `tests/installation.service.test.ts` (auto-include of
  `isDefault` MCP servers, eager bypass, stale cleanup, settings.json
  budget write/preserve/merge), `tests/agents.service.test.ts`
  (`coreSkills`/`extendedSkills`/`isDefault` shape).
- New `mcp-servers/skill-loader/tests/lib.test.ts` — 44 unit tests
  covering `parseFrontmatter` (CRLF, multi-line `|`, malformed),
  `firstSentence`, `resolveSkillPath` (traversal + absolute escape),
  `buildSkillIndex` (filters, sort, fallback names), `loadSkillBody`,
  `loadQuickRefBody` (path-separator rejection), and `resolveSkillsDir`
  (env override vs bundled fallback).
- `configurator/dashboard/server/tests/test-utils.ts` —
  `createMockSkillLoader()` helper for auto-include scenarios.

### Modified files

- `mcp-servers/skill-loader/` — `metadata.json` (`isDefault: true`,
  optional env), `src/index.ts` (uses `lib.resolveSkillsDir`),
  `src/lib.ts` (new pure-function library, ~250 lines), `package.json`
  (`prebuild` script + test scripts), `scripts/copy-skills.mjs`
  (skills sync), `tests/lib.test.ts` (new).
- `configurator/dashboard/server/src/types.ts` — `Agent.coreSkills`,
  `Agent.extendedSkills`, `McpServer.isDefault`, `@deprecated 'eager'`.
- `configurator/dashboard/server/src/services/installation/file-operations.ts`
  — `parseAgentSkillsStructured()`, `LEGACY_SKILLS_CORE_CAP`.
- `configurator/dashboard/server/src/services/installation.service.ts`
  — `cleanStaleSkills()`, `ensureSkillBudget()`, auto-include of
  `isDefault` MCP servers, `installAgentLazy` preloads only core.
- `configurator/dashboard/server/src/services/agents.service.ts` —
  uses shared parser, surfaces `isDefault`, no longer auto-prefills
  `DEV_SUITE_ROOT`.
- `configurator/dashboard/server/src/services/management.service.ts`
  — duplicate `parseAgentSkills` removed.
- `configurator/dashboard/src/components/wizard/Step3McpServers.tsx`
  — checkbox replaced by *"Always installed"* badge for built-ins;
  auto-select on mount.
- `configurator/dashboard/src/types/mcp.ts` — `McpServer.isDefault`.
- `configurator/dashboard/package.json` — `extraResources` filter
  includes `skill-loader/skills/**`.
- `agents/{data/rag,infrastructure/sysadmin,frontend/ux,
  database/mongodb,frontend/creative-frontend,frontend/electron,
  testing/spring-boot-integration-test,backend/windows-driver,
  frontend/svelte,frontend/react}-expert.md` — split into
  `core_skills` + `extended_skills`, ≤ 3 individual cores per agent.
- `.gitignore` — `mcp-servers/skill-loader/skills/`.

## [1.8.1] - 2026-05-06

Patch release — fixes a regression where the orchestrator chat would fail
with `Claude SDK execution error (subtype: error_during_execution): No
conversation found with session ID: ...` after switching projects in the
dashboard.

### Fixed

- **Orchestrator chat: stale cross-project session resume** — the
  dashboard persisted the chat session ID in `localStorage` under a
  single global key (`orchestrator_session_id`), so opening the
  dashboard for project B after using project A would re-send the
  stored session ID with `resumeSession: true`. The Claude Agent SDK
  stores sessions per-CWD under `~/.claude/projects/<encoded-cwd>/`,
  so resume across projects always failed with "No conversation found".

  The `localStorage` key is now scoped per project
  (`orchestrator_session_id::<projectPath>`), and a one-shot migration
  removes the legacy unscoped key on first launch. The state hook also
  re-reads the stored ID when `projectPath` changes within the same
  dashboard instance, so switching projects no longer leaks a session
  ID across boundaries.

  **Modified files**:
  - `configurator/dashboard/src/components/orchestrator/session-storage.ts`
    — new helper module (`getSessionStorageKey`, `readStoredSessionId`,
    `writeStoredSessionId`, `clearStoredSessionId`,
    `migrateLegacySessionKey`).
  - `configurator/dashboard/src/components/orchestrator/hooks/useOrchestratorState.ts`
    — accepts `projectPath`, uses the helper, and re-initializes
    `chatSessionId` when `projectPath` changes.
  - `configurator/dashboard/src/components/orchestrator/OrchestratorPanel.tsx`
    and `hooks/useSlashCommands.ts` — every previous
    `localStorage.{get,set,remove}Item('orchestrator_session_id')`
    callsite now goes through the scoped helper.

- **Defensive fallback for invalidated sessions** — when the SDK
  returns the `No conversation found with session ID` error during a
  resume attempt (e.g. session was manually deleted or expired), the
  server now emits a dedicated `chat_session_invalidated` WebSocket
  event and the client clears the scoped `localStorage` entry plus the
  in-memory `chatSessionId`. The user gets a friendly "starting fresh
  — please resend your message" notice instead of the raw SDK error.

  **Modified files**:
  - `configurator/dashboard/server/src/types/orchestrator.ts` and
    `src/types/orchestrator.ts` — new `chat_session_invalidated`
    message type and `ChatSessionInvalidatedPayload`.
  - `configurator/dashboard/server/src/services/orchestrator/chat-session.service.ts`
    — detects the SDK error string when `resume` was set, clears
    `state.sessionId`, broadcasts `chat_session_invalidated`, and
    surfaces a localized warning instead of the raw stack trace.
  - `configurator/dashboard/src/components/orchestrator/hooks/useOrchestratorWebSocket.ts`
    — handles the new event and exposes
    `onChatSessionInvalidated(sessionId, reason)`.
  - `configurator/dashboard/src/components/orchestrator/OrchestratorPanel.tsx`
    — wires the callback to clear stored state in this project.

## [1.8.0] - 2026-05-06

Sprint 5 release — token-cost optimization Phase 1 + lazy skill loading + 3
new mobile agents + skill-loader MCP server + token analytics dashboard +
output-filter hook templates.

### Changed

- **Lazy skill loading — hybrid native + MCP discovery**:
  When `skill-loader` is selected, the installer now copies the skills
  *referenced by the selected agents* into `.claude/skills/<flat-name>/SKILL.md`
  so Claude Code's built-in Skills auto-discovery picks up only their
  YAML descriptions at boot (bodies stay on-demand, per the official
  progressive-disclosure model). All other dev-suite skills remain reachable
  on demand through the `skill-loader` MCP server (`list_skills` /
  `load_skill`), with zero boot cost.

  **Why**: previous lazy mode emitted a single `.claude/skills/index.md`
  that Claude Code does not auto-load — discovery had to be model-driven
  via `list_skills`. The new hybrid keeps boot context minimal (only the
  ~30–80 skills relevant to the chosen agents are visible at boot) while
  preserving native discoverability for the agents' core skill set.

  **Modified files**:
  - `configurator/dashboard/server/src/services/installation.service.ts` —
    `installAgentLazy()` now copies referenced skills under flattened names,
    handles flat-name collisions with a hash suffix, and the lazy README
    documents the dual mechanism.
  - `configurator/dashboard/server/src/services/installation/file-operations.ts`
    — new `flattenSkillName()` helper enforcing Claude Code's naming rules
    (lowercase, digits, hyphens, max 64 chars) with a hash-truncation
    fallback for over-length paths.
  - `configurator/dashboard/src/components/wizard/Step3McpServers.tsx` —
    info banner reworded to describe the hybrid model.

  **Replaces**: `.claude/skills/index.md` with `.claude/skills/_README.md`
  (leading underscore prevents Claude Code from mistaking the file for a
  skill folder).

  **Tests**: lazy-mode tests in `installation.service.test.ts` updated;
  new `tests/installation/file-operations.test.ts` covers the flatten
  helper (10 tests).

### Added

- **Sprint 5 — Token cost optimization Phase 1.3 (skill bundle resolver)**:
  Agent YAML frontmatter can now declare skill bundles that expand to many
  skill paths at load time, compressing heavy frontmatters without losing
  any skills at install time.

  **New file**: `configurator/dashboard/server/src/services/agent-bundles.ts`
  — exports `BUNDLES: Record<string, string[]>` (15 bundle definitions,
  covering 7 RAG groups and 7 infra groups) and `expandBundleEntry()`.

  **Modified**: `parseAgentFile()` in `agents.service.ts` now uses a
  line-by-line parser (replacing the single-regex approach) that tolerates
  YAML comment lines in skill lists, then expands `bundle:<id>` entries and
  deduplicates the final list. Plain skill lists (all other agents) are
  completely unaffected.

  **Converted agents**:
  - `agents/data/rag-expert.md` — 95 skills / 109 frontmatter lines → 11 bundles
    + 6 explicit skills / 19 lines (83% frontmatter reduction)
  - `agents/infrastructure/sysadmin-expert.md` — 56 skills / 56 frontmatter
    lines → 7 bundles + 14 explicit skills / 22 lines (61% reduction)

  **Tests**: 12 new tests in `agents.service.test.ts` covering bundle
  expansion, mixed bundle+explicit, deduplication, unknown-bundle graceful
  degradation, and backward compatibility of plain skill lists.

### Changed

- **Sprint 5 — Token cost optimization Phase 1.1 (model routing)**:
  Per-agent model recalibration based on dedicated research + 11 empirical
  benchmarks. Final distribution: 50 sonnet / 8 opus / 3 haiku (was 56/5/0).

  **Promoted to Opus** (5 agents — high-stakes specialized domains):
  - `agents/backend/windows-driver-expert.md` — kernel-mode driver code,
    BSOD-stakes, IRQL/SAL/WDF reasoning where Sonnet had documented failure modes
  - `agents/mobile/kmp-expert.md` — genuine cross-platform orchestration
    (Kotlin/Native + iOS Keychain + Android Keystore + Rust UniFFI + Gradle KMP)
    with sparse training data on UniFFI KMP fork
  - `agents/gamedev/unity-expert.md` — 30 skills spanning qualitatively
    distinct subsystems (DOTS/ECS, Netcode, Shader Graph, 2D toolkit) requiring
    multi-system reasoning per task
  - `agents/mobile/android-native-expert.md` — wallet-grade Keystore +
    biometric crypto-object binding for BHODL-class apps
  - `agents/mobile/ios-native-expert.md` — wallet-grade Secure Enclave +
    Keychain access control for BHODL-class apps

  **Demoted to Sonnet** (2 agents from Opus — benchmark confirmed equivalent):
  - `agents/industrial/dcs-analyst.md` — Sonnet matched Opus on PRT
    cross-reference anomaly detection across all evaluated criteria
  - `agents/industrial/freelance-engineer.md` — Sonnet matched Opus on
    bulk PRT generation + 5-step validation

  **Demoted to Haiku** (3 agents from Sonnet — benchmark passed 90/40 threshold):
  - `agents/infrastructure/docker-expert.md` — Dockerfile multi-stage
    refactor with cache/non-root/healthcheck handled equivalently by Haiku
  - `agents/core/documentation-expert.md` — TSDoc generation including
    `@typeParam`, `@example`, `@throws` produced at parity quality
  - `agents/core/log-analyst.md` — multi-service correlation across 5
    microservices with cascade chain identification matched Sonnet

  **Kept on Sonnet** (after benchmark, FAIL verdict on 6 candidates):
  - `vitest-expert` (Haiku missed `vi.hoisted()` for ESM mock)
  - `playwright-expert` (Haiku had `||` locator logic bug + wrong devices key)
  - `streamlit-expert` (Haiku used inline `if st.button():` anti-pattern)
  - `open-source-expert` (Haiku missed transitive AGPL through pdfkit — legal exposure)
  - `architect` (Opus differences were presentational, not substantive)
  - `deno-expert` (Haiku functional gap on `-1` button + JSX `.value` drops)
  - `prisma-expert` (conservative — multi-phase shadow column migration too complex for Haiku per pattern observed elsewhere)

### Added

- **`docs/MODEL-ROUTING-AUDIT.md`** — full per-agent rationale for the 62
  agents analyzed, benchmark methodology, decision framework (90/40 cost
  threshold, bias-to-Sonnet for ambiguity), and lessons learned. Reference
  document for future model routing decisions and onboarding.

### Architectural decision

Phase 1.1 of the token-optimization roadmap is now complete. The estimated
cumulative impact is **−10-15% session token spend** from the 3 high-frequency
Haiku demotions (docker, documentation, log-analyst), partially offset by the
5 Opus promotions on low-frequency specialists. Net cost reduction is modest
but the quality improvement on cross-platform/wallet/specialized domains is
meaningful. Phase 1.2 (top-10 agent body slimming) and Phase 1.3 (skill bundle
resolver in `agents.service.ts`) remain to be executed in subsequent sprints
to reach the original −20-30% Phase 1 target.

Key lesson from the 11 benchmarks: Haiku is reliably good at pattern-matched
codegen with mechanical correctness criteria, and consistently fails on
legal/security reasoning, framework anti-pattern detection, and simultaneous
multi-system tasks. The 90/40 threshold (90% quality at 40% cost) with bias
toward Sonnet for ambiguity prevented 6 user-facing quality regressions while
still capturing 5 meaningful cost wins.

- **11 new skills (Sprint 4 — completing the BHODL TECH_STACK coverage)**:

  Rust ecosystem (Sprint 4A):
  - `skills/network/arti/SKILL.md` — Arti pure-Rust Tor implementation by
    Tor Project. Embeddable Tor client for privacy-respecting wallets:
    TorClient API, bootstrap with persistent state cache, .onion connections,
    bridges (obfs4, snowflake), arti-hyper for HTTP through Tor, mobile
    integration via UniFFI, BootstrapStatus events for progress UI,
    onion service hosting, full BHODL pattern (BDK + Tor) and Cargo cross-compile.
  - `skills/network/rustls/SKILL.md` — rustls modern pure-Rust TLS. Drop-in
    replacement for OpenSSL/native-tls in Rust apps with mobile cross-compile
    in mind. ClientConfig + ServerConfig, certificate verification with
    webpki-roots, mTLS, custom verifier with **certificate pinning**
    (SHA-256 SPKI hash for wallet apps), ALPN, session resumption,
    crypto provider selection (ring vs aws-lc-rs), reqwest/hyper/tokio
    integration, mobile cross-compile examples.
  - `skills/databases/rusqlite/SKILL.md` — rusqlite ergonomic Rust SQLite.
    Bundled SQLite (no system dep), transactions, prepared statements,
    custom types via `ToSql`/`FromSql`, JSON1 support (BIP329 labels storage),
    blob streaming, FTS5 full-text search, migrations via rusqlite_migration,
    connection pooling (r2d2_sqlite), async via tokio-rusqlite, SQLCipher
    integration, mobile cross-compile, custom SQL functions.
  - `skills/data-processing/rust-decimal/SKILL.md` — rust_decimal exact
    fixed-point arithmetic. Critical for BHODL fiat conversions and
    cost-basis tracking — never use f64 for money. RoundingStrategy
    reference, sat ↔ fiat conversion patterns, serde + SQLite storage
    (always TEXT not REAL), wallet capital-gain calculation pattern,
    locale-aware display.
  - `skills/testing/proptest/SKILL.md` — Property-based testing for Rust.
    Strategies (regex strings, custom Arbitrary, structs via proptest-derive),
    common patterns (round-trip, invariants, equivalence, idempotence),
    shrinking + regression files, stateful property tests for state
    machines, Bitcoin-specific arbitraries (sats, xpubs, descriptors,
    PSBTs), differential testing for BDK/legacy migrations, integration
    with cargo-fuzz.
  - `skills/quality/rust-supply-chain/SKILL.md` — Production Rust supply
    chain: cargo-deny (license + advisory + bans with detailed deny.toml
    config rejecting GPL/AGPL for permissive wallet apps), cargo-audit,
    cargo-nextest (faster + more reliable than cargo test), cargo-tarpaulin
    + llvm-cov (coverage), cargo-machete (unused deps), cargo-outdated,
    cargo-vet (audit attestations), cargo-msrv. Full GitHub Actions CI
    pattern, wallet app quality checklist, MSRV pinning.

  Kotlin/Java quality (Sprint 4B):
  - `skills/quality/kotlin-quality/SKILL.md` — detekt + ktlint + Compose
    Rules. Production-grade detekt.yml config (complexity, exceptions,
    naming with Composable exception, performance, potential-bugs, style),
    ktlint Gradle plugin, .editorconfig, baseline workflow for legacy code,
    custom detekt rule example, Compose Rules cross-platform integration,
    SARIF upload to GitHub Code Scanning. Replaces a much shorter
    pre-existing kotlin-quality skill stub.
  - `skills/languages/java-foreign/SKILL.md` — JDK 22+ Foreign Function &
    Memory API (Project Panama, JEP 442/454) and jextract. Replaces JNI
    for desktop wallet OS interop (libsecret on Linux, Keychain on macOS,
    Credential Manager on Windows). MemorySegment + Arena pattern,
    downcall/upcall handles, struct layouts, jextract auto-binding
    generation, BHODL-style cross-platform Keyring abstraction with
    expect/actual KMP integration.

  Observability + docs + cross-language scanning (Sprint 4C):
  - `skills/observability/sentry-selfhosted/SKILL.md` — Privacy-respecting
    crash reporting via self-hosted Sentry (or GlitchTip lighter alt).
    Docker Compose install, Rust + Android + iOS SDKs with `beforeSend`
    PII scrubbing (addresses, balances, seeds redacted), opt-in only
    pattern for wallet apps, route via Tor, source-map/symbol upload,
    release health, alert rules, retention/backup strategy.
  - `skills/documentation/docs-toolchain/SKILL.md` — mdBook (long-form
    Bitcoin Core-style handbook) + rustdoc (Rust API auto-gen) + Dokka
    (Kotlin API auto-gen, multiplatform-aware) + Showkase (Compose
    component browser). Single-site deployment to GitHub Pages combining
    all four outputs, versioning strategy, custom CSS branding, doc
    linting via `missing_docs` lint and detekt documentation rules.
  - `skills/quality/osv-scanner/SKILL.md` — Google's OSV-Scanner —
    language-agnostic vulnerability scanner querying OSV.dev (aggregates
    RustSec, GHSA, PyPA, npm, Go vulndb, Android, distro CVEs). Single
    tool for polyglot projects (BHODL: Rust + Kotlin + Swift + JS).
    Configuration, GitHub Actions integration with scheduled weekly scan,
    SARIF output, comparison with cargo-audit/Dependabot/Snyk/Trivy,
    SBOM scanning workflow.

### Changed

- **`kmp-expert` agent** — extended `skills:` array with all 11 Sprint 4
  skills (now declares 21 skills total; covers full BHODL stack end-to-end).
- **`android-native-expert` agent** — extended with `quality/kotlin-quality`,
  `quality/osv-scanner`, `observability/sentry-selfhosted`.
- **`ios-native-expert` agent** — extended with `quality/osv-scanner`,
  `observability/sentry-selfhosted`.
- **`rust-expert` agent** — extended with all Rust-ecosystem Sprint 4
  skills (`testing/proptest`, `network/rustls`, `network/arti`,
  `databases/rusqlite`, `data-processing/rust-decimal`,
  `quality/rust-supply-chain`, `quality/osv-scanner`,
  `observability/rust-tracing`, `build-tools/rust-cross-compile`).
  This makes `rust-expert` complete for any production Rust app, not just
  web frameworks.

### Architectural decision

Sprint 4 brings the BHODL TECH_STACK coverage to ~100% of P0/P1 items. The
new skills are all framework-agnostic — they serve any project with the
respective tech, not just BHODL. The major themes:

1. **Rust ecosystem completion**: arti + rustls + rusqlite + rust_decimal
   + proptest + rust-supply-chain are foundational for any production
   Rust app, not specifically wallet code. They were missing across the
   dev-suite generally.
2. **Java Foreign Memory API**: JDK 22+ desktop apps need this for OS
   keyring access (the legitimate JNI replacement). Important for any
   Kotlin/JVM desktop app.
3. **OSV-Scanner**: cross-language vuln scanning is the right default
   for polyglot projects. Sits alongside cargo-deny (Rust-specific
   policy) without redundancy.
4. **Self-hosted Sentry**: opt-in privacy-respecting crash reporting is
   underserved by mainstream tooling. Documented patterns make this
   achievable for small teams.
5. **Docs toolchain**: combining mdBook + rustdoc + Dokka into a unified
   docs site is the Bitcoin Core / BDK pattern — high-quality docs for
   open-source software.

With Sprint 1+2+3+4, the BHODL TECH_STACK is fully covered. Future work
on dev-suite should focus on:
- The token-cost optimization roadmap (Phase 1.1 model routing — saved in memory)
- Other verticals (gaming, web3, etc.) as projects demand
- Skill maintenance as ecosystems evolve (Compose 2.x, Kotlin 2.3, etc.)

- **9 new skills (Sprint 3 — mobile testing, build pipeline, observability)**:

  Testing skills:
  - `skills/testing/maestro/SKILL.md` — Maestro E2E mobile testing by mobile.dev:
    YAML-based declarative flow files, single tool for Android + iOS (Compose
    Multiplatform / Flutter / React Native), Maestro Studio recording, JS scripting,
    cloud runner integration, biometric/permission auto-grant patterns, full CI
    examples (GitHub Actions both Android emulator and iOS simulator), wallet
    app patterns including biometric debug-bypass for E2E.
  - `skills/testing/kotest/SKILL.md` — Kotest Kotlin testing framework: 9 spec
    styles (StringSpec, FunSpec, BehaviorSpec, etc.), rich matchers, data-driven
    tests with `withData`, property-based testing with arbs and shrinking,
    coroutine-native test bodies, test isolation modes, Spring + Testcontainers
    + Koin extensions, MockK integration, full KMP support including
    iosSimulatorArm64Test.
  - `skills/testing/turbine/SKILL.md` — Turbine for kotlinx.coroutines Flow
    testing: `flow.test { }` DSL, `awaitItem`/`awaitComplete`/`awaitError`,
    StateFlow/SharedFlow patterns, virtual time (`runTest` + `advanceTimeBy`)
    for debounce/flatMapLatest, `turbineScope` for parallel flow assertions,
    multi-platform commonTest support.
  - `skills/testing/compose-snapshot/SKILL.md` — Paparazzi (JVM, Square) +
    Roborazzi (Robolectric, Takahirom) Compose snapshot/visual regression
    testing. Multi-variant tests (themes, locales, font scales), Showkase
    auto-discovery, image diff thresholds, CI artifact upload patterns,
    re-recording workflow, KMP shared composable coverage via Android target.

  Build & supply-chain skills:
  - `skills/build-tools/gradle-kmp/SKILL.md` — Gradle for KMP: settings.gradle.kts,
    version catalogs (`libs.versions.toml`), KMP plugin config, source set
    hierarchy, XCFramework + CocoaPods + SwiftPM output, Maven Central
    publishing (vanniktech plugin), build cache + configuration cache,
    composite builds, convention plugins (`build-logic/`), full GitHub
    Actions / GitLab CI matrix patterns.
  - `skills/build-tools/rust-cross-compile/SKILL.md` — cross-compiling Rust
    for mobile and other targets: rustup target management, cargo-ndk for
    Android, native iOS targets (aarch64-apple-ios + sim variants), `lipo`
    for universal sim libs, XCFramework packaging, `cross` Docker-based
    cross-compile for Linux/Windows, openssl/sqlite/sqlcipher cross-compile
    pitfalls and fixes (vendored / rustls / bundled-sqlcipher), build profiles
    for size optimization, sccache, full CI matrix examples.
  - `skills/security/sigstore-cosign/SKILL.md` — Sigstore + Cosign keyless
    signing: OIDC-based identity (no long-lived keys), Fulcio CA, Rekor
    transparency log, signing containers + blobs + attestations (SLSA
    provenance, SBOMs), GitHub Actions integration with `id-token: write`,
    Kubernetes policy enforcement (policy-controller, Kyverno), Gitsign for
    commit signing, Cosign vs Notary v2, mobile artifact signing pattern
    for wallet app releases.
  - `skills/infrastructure/reproducible-builds/SKILL.md` — bit-for-bit
    identical builds: SOURCE_DATE_EPOCH, Bitcoin Core's Guix-based approach
    (the gold standard), Nix Flakes alternative, Rust reproducibility
    (`--remap-path-prefix`, pinned toolchain, `Cargo.lock`, codegen-units),
    Android APK reproducibility considerations, iOS dSYM/Xcode caveats with
    pragmatic XCFramework-only-reproducible recommendation, CI verification
    pattern (build twice, diff with diffoscope), distribution pattern
    (Bitcoin Core multi-builder SHA256SUMS attestations).

  Observability skill:
  - `skills/observability/rust-tracing/SKILL.md` — Rust `tracing` crate:
    spans + events + structured fields, `#[instrument]` macro, async-aware
    context propagation, multi-layer subscribers (fmt, JSON, file appender,
    OpenTelemetry, Tokio Console), env-filter and per-target filtering,
    mobile FFI integration (Android Logcat via `tracing-android`, iOS
    `os.Logger` via `tracing-oslog`) for wallet apps shipping Rust core
    via UniFFI, privacy-respecting log redaction patterns
    (`RedactedAddr` Display impl, feature-flag gated secret logging).

### Changed

- **`kmp-expert` agent** — extended `skills:` array to include the 9 new
  Sprint 3 skills: build (`gradle-kmp`, `rust-cross-compile`), testing
  (`kotest`, `turbine`, `maestro`, `compose-snapshot`), observability
  (`rust-tracing`), supply chain (`reproducible-builds`, `sigstore-cosign`).
- **`android-native-expert` agent** — extended `skills:` array with
  `testing/{kotest,turbine,maestro,compose-snapshot}` and
  `security/sigstore-cosign`.
- **`ios-native-expert` agent** — extended `skills:` array with
  `testing/maestro` and `security/sigstore-cosign`.

### Architectural decision

Sprint 3 closes the loop on the mobile/wallet stack from Sprint 1+2 by
adding the surrounding production discipline: testing (unit, Flow,
snapshot, E2E), reproducible cross-platform builds (Rust + Gradle), keyless
signing for releases, and structured observability for the Rust core. The
testing skills are deliberately framework-agnostic — Maestro works for any
mobile UI, Kotest for any Kotlin/JVM project, Turbine for any
coroutines.Flow code, Paparazzi/Roborazzi for any Jetpack Compose code.
The build/supply-chain skills (`gradle-kmp`, `rust-cross-compile`,
`sigstore-cosign`, `reproducible-builds`) form a coherent reproducibility +
verifiability story for any open-source binary distribution, modeled on
Bitcoin Core's process. `rust-tracing` is positioned as a generic
observability skill but with explicit FFI-to-mobile-logger patterns for
the BHODL-style use case. With Sprint 1+2+3 the mobile/wallet vertical
is end-to-end self-sufficient: KMP/native code → cross-compile + signed
reproducible build → tested at every layer → shipped with verifiable
provenance.

- **`android-native-expert` agent** under `agents/mobile/` — native
  Android specialist for Jetpack Compose UI + the Android platform API
  surface. Covers Compose 1.8+ with `collectAsStateWithLifecycle`, type-safe
  Navigation Compose 2.8 routes, Hilt DI; Android Keystore (with StrongBox
  detection and fallback) + BiometricPrompt with `CryptoObject` cipher
  binding for unlocking wallet secrets; WorkManager (Hilt-injected periodic
  sync); Foreground Services with Android 14+ `foregroundServiceType`
  declarations; NFC (NDEF reader-mode + HCE); Universal/App Links with
  `assetlinks.json`; FileProvider; ProGuard/R8 rules for Compose + KMP +
  UniFFI; Network Security Config + cert pinning; SQLCipher with
  Keystore-derived database key.

- **`ios-native-expert` agent** under `agents/mobile/` — native iOS
  specialist for SwiftUI 6.x + the iOS platform API surface. Covers
  SwiftUI with `@Observable` (Swift 5.9+), NavigationStack /
  NavigationSplitView with type-safe paths, Swift Concurrency (`async let`,
  `TaskGroup`, actors, `@MainActor`); Keychain Services with biometric
  Secure Access Control (`.biometryCurrentSet` + `WhenPasscodeSetThisDeviceOnly`);
  Secure Enclave P-256 keys with `dataRepresentation` persistence;
  BGTaskScheduler app-refresh + processing tasks; Universal Links via
  associated domains + AASA hosting; App Groups for extension data sharing;
  Share Extensions; Privacy Manifest (`PrivacyInfo.xcprivacy`) with
  required-reason API entries; StoreKit 2; GRDB.swift with SQLCipher;
  age-plugin-se for SEP-bound encrypted backups.

- **6 new supporting skills** (Sprint 2 of mobile/security coverage):
  - `skills/mobile/jetpack-compose/SKILL.md` +
    `quick-ref/{state-effects,navigation,interop}.md` — Compose for
    Android only: `collectAsStateWithLifecycle`, ViewModel + Hilt
    integration, `@Observable` with Compose, side-effect APIs
    (`LaunchedEffect`, `DisposableEffect`, `LifecycleEventEffect`,
    `produceState`, `derivedStateOf`, `snapshotFlow`); Navigation Compose
    2.8 type-safe `@Serializable` routes with deep links, multi-stack
    bottom nav, dialog/bottom-sheet destinations; Activity Result
    Contracts (permissions, Photo Picker, custom contracts); AndroidView /
    ComposeView interop, Fragment hosting; window insets and edge-to-edge.
  - `skills/mobile/android-native/SKILL.md` +
    `quick-ref/{keystore-biometric,nfc-services}.md` — Activity lifecycle
    (modern with `enableEdgeToEdge`); Android Keystore deep dive
    (KeyGenParameterSpec full reference, StrongBox vs TEE detection, key
    attestation chain, key invalidation handling); BiometricPrompt with
    crypto-object binding (Cipher/Signature/Mac modes), authenticator
    classes (BIOMETRIC_STRONG vs WEAK), error code reference, complete
    wallet seed-storage pattern; EncryptedSharedPreferences;
    WorkManager full reference (constraints, periodic, chained, Hilt
    workers, Foreground WorkManager); Foreground Services (Android 14+
    `foregroundServiceType` taxonomy); NFC (foreground dispatch vs reader
    mode, NDEF read/write, HCE setup); Notifications + permission;
    Universal/App Links + custom URI; FileProvider; ProGuard/R8 rules;
    Network Security Config.
  - `skills/mobile/ios-native/SKILL.md` +
    `quick-ref/{swiftui-architecture,secure-storage,system-integration}.md` —
    SwiftUI App protocol, scenes, state APIs (`@State`, `@Binding`,
    `@Observable`, `@Environment`, `@AppStorage`, `@SceneStorage`);
    NavigationStack with type-safe paths and `NavigationPath`,
    NavigationSplitView, sheets/detents/fullScreenCover/popover, alerts,
    `@FocusState`, toolbars, TabView, lifecycle modifiers, animations;
    Keychain Services deep dive (accessibility levels with focus on
    `WhenPasscodeSetThisDeviceOnly`, access controls including biometric
    SAC flags, access groups, iCloud sync semantics); Secure Enclave
    (P-256 key generation, `dataRepresentation` persistence, signing,
    ECDH, key agreement, attestation via DCAppAttest); wallet seed
    pattern with SEP-wrapped DB key; BGTaskScheduler (registration,
    scheduling, expiration handling, Xcode debugger simulation);
    Universal Links with AASA file format; App Groups (UserDefaults +
    file storage + Keychain); Share Extensions; Privacy Manifest with
    required-reason API category reference; StoreKit 2; Push
    Notifications.
  - `skills/databases/sqlcipher/SKILL.md` — SQLCipher (encrypted SQLite)
    for mobile wallet data: PRAGMA reference (key, rekey, kdf_iter,
    cipher_compatibility, cipher_use_hmac), passphrase vs raw 256-bit
    key derivation, integration in Rust (`rusqlite` with
    `bundled-sqlcipher` feature), Android (`sqlcipher-android` with Room
    or SQLDelight via SupportFactory), iOS (CocoaPods or SwiftPM with
    GRDB.swift), KMP (SQLDelight + custom drivers); key rotation;
    performance tuning (WAL, NORMAL synchronous, cache_size); backup +
    integrity checks; complete BHODL-style wallet pattern (Keystore-derived
    DB key) with troubleshooting.
  - `skills/security/libsodium/SKILL.md` — libsodium primitives cheat
    sheet, Rust bindings (`dryoc` pure-Rust preferred, `sodiumoxide` as
    alternative); SecretBox (XSalsa20-Poly1305) and SecretStream (chunked
    streaming) patterns; Argon2id password hashing with Config presets
    (interactive / moderate / sensitive); X25519 + Ed25519 public-key
    operations; key derivation; memory hygiene with `Protected<T>`
    locked-memory wrappers; bindings for Python (PyNaCl), JS
    (`libsodium-wrappers`), Java/Android (lazysodium), Swift (Sodium);
    complete wallet seed-encryption pattern.
  - `skills/security/age-encryption/SKILL.md` — age (and rage) modern
    file encryption: CLI quick start, X25519 recipients, passphrase
    Scrypt recipients, SSH key recipients (encrypt to GitHub
    `~/.ssh/authorized_keys`), plugin system (age-yubikey, age-plugin-se
    for SEP, age-plugin-tpm); file format details; Rust integration with
    the `age` crate (encrypt/decrypt + streaming); multi-recipient
    backup pattern (passphrase + YubiKey + companion's age key) for
    wallet exports; comparison with GPG.

### Architectural decision

Sprint 2 completes mobile coverage by splitting concerns three ways:
**`kmp-expert`** for shared business logic + cross-platform Compose UI,
**`android-native-expert`** for the Android side (Compose UI + Android
platform APIs + Keystore-backed crypto), **`ios-native-expert`** for the
iOS side (SwiftUI + Apple platform APIs + Keychain/SEP). Three agents +
the cross-cutting skills allow apps to pick: pure native per-platform,
shared logic + native UI, or fully shared via Compose Multiplatform —
without forcing a single approach. The cross-loaded skills
(`databases/sqlcipher`, `security/libsodium`, `security/age-encryption`)
are deliberately framework-agnostic so they remain useful in other
contexts (desktop wallets, server-side secret management, encrypted
backups for any project).

This unblocks BHODL (and similar Bitcoin/wallet apps) end-to-end at the
KMP, native Android, and native iOS layers. Sprint 3 will add mobile
testing (Maestro, Kotest, Turbine, Paparazzi/Roborazzi), build/CI
extensions (Gradle KMP CI presets, sigstore/cosign, reproducible
builds), and observability (rust-tracing, mobile crash reporting
patterns).

- **`kmp-expert` agent** under `agents/mobile/` — Kotlin Multiplatform +
  Compose Multiplatform specialist. Covers shared business logic across
  Android, iOS, JVM Desktop and Web (Wasm); declarative UI with Compose
  Multiplatform; Rust ↔ Kotlin/Swift bindings via **UniFFI** (including
  the **UbiqueInnovation KMP fork** used by BDK, LDK Node, LWK, CDK,
  Breez SDK Liquid); Gradle KMP setup (XCFramework, CocoaPods, SwiftPM);
  state/navigation/DI patterns (StateFlow + Voyager/Decompose + Koin);
  Material 3 + custom design tokens. Designed to fill the major gap in
  mobile coverage (the existing `mobile-expert` only covered React
  Native / Flutter / Expo).

- **5 new supporting skills** (Sprint 1 of mobile/FFI coverage):
  - `skills/languages/kotlin/SKILL.md` + `quick-ref/{coroutines,advanced}.md` —
    Kotlin 2.x language fundamentals (null safety, sealed/data classes,
    scope functions, coroutines/Flow, generics variance, KSP, context
    parameters, inline value classes, multiplatform `expect`/`actual`
    introduction).
  - `skills/languages/swift/SKILL.md` + `quick-ref/{concurrency,interop}.md` —
    Swift 5.10/6.x fundamentals (optionals, value vs reference,
    protocols/generics, Codable, Result Builders), Swift 6 strict
    concurrency (actors, Sendable, MainActor, AsyncSequence/Stream,
    TaskGroup), and Apple platform interop (ObjC, C, Rust via UniFFI,
    Keychain Services, Secure Enclave with biometric access control,
    `os.Logger` privacy markers).
  - `skills/languages/uniffi/SKILL.md` + `quick-ref/{proc-macro,kmp-bindings}.md` —
    Mozilla UniFFI for Rust → Kotlin/Swift bindings: UDL definition,
    proc-macro mode (`#[uniffi::export]`), async support (Tokio runtime),
    callback interfaces, trait interfaces, custom type validation at FFI
    boundary, error mapping (thiserror + `uniffi::Error`), memory model
    (`Disposable`/`AutoCloseable`), and full setup of the
    **uniffi-kotlin-multiplatform-bindings** fork (cargo-ndk, sparse iOS
    builds, KMP cinterop, Bitcoin libraries reference list).
  - `skills/mobile/kotlin-multiplatform/SKILL.md` +
    `quick-ref/{gradle,ios-integration,libraries}.md` — KMP setup
    (Gradle plugin, source set hierarchy, default + custom intermediate
    sets, target configuration), `expect`/`actual` patterns (functions,
    classes, type aliases), iOS framework export (XCFramework, CocoaPods,
    SwiftPM, embedAndSign workflow, Skie integration for idiomatic Swift
    Flow/sealed wrappers), and a curated KMP library matrix (Ktor 3,
    SQLDelight, Koin, kotlinx-datetime, Coil 3, Decompose, Kermit,
    Multiplatform Settings, Realm, etc.).
  - `skills/frontend-frameworks/compose-multiplatform/SKILL.md` +
    `quick-ref/{ios-platform,navigation-di,theming}.md` — Compose
    Multiplatform 1.8+ (Stable iOS): `@Composable`, state hoisting,
    `remember`/`mutableStateOf`/`rememberSaveable`, side effects
    (`LaunchedEffect`/`DisposableEffect`/`produceState`/`derivedStateOf`),
    Material 3, modifier order rules, performance (`@Immutable`/`@Stable`,
    `key` on `LazyColumn`), iOS platform bridging
    (`ComposeUIViewController`, `UIKitViewController` / `UIKitView`,
    SwiftUI ↔ Compose hybrid, keyboard/safe-area/gestures/haptics/share
    sheet via `expect`/`actual`), navigation libraries (Voyager, Decompose,
    Jetpack Navigation Compose KMP) with DI integration (Koin,
    kotlin-inject), and theming (Material 3 color schemes, custom design
    tokens via `CompositionLocal`, dynamic color, multi-brand, dark mode,
    high contrast, accessibility).

### Architectural decision

The new mobile/FFI skills are designed for the BHODL-style stack
(Bitcoin wallet on KMP + Compose Multiplatform with Rust core via UniFFI)
but stay framework-agnostic enough to serve any cross-platform Kotlin
project. The split between `languages/uniffi` (binding mechanics) and
`mobile/kotlin-multiplatform` (KMP build system) keeps each skill focused.
The `kmp-expert` agent cross-loads all five skills to act as the single
entry point for KMP+Compose+Rust mobile work, mirroring the
`unity-expert` cross-load pattern. This is **Sprint 1** of a larger
mobile-coverage plan; future sprints will add native Android (`android-native-expert` +
`mobile/jetpack-compose`), native iOS (`ios-native-expert` + `mobile/ios-native`),
SQLCipher / libsodium / age encryption skills, and mobile testing skills
(Maestro, Kotest, Turbine, Paparazzi/Roborazzi).

- **`gamedev/2d-art/ai-art-tools` skill** — AI-assisted 2D / pixel-art
  generation tools. Compares **PixelLab** (purpose-built pixel-art
  generator with Aseprite plugin and animation support), **Scenario**
  (per-project style-locked custom-trained models), **Leonardo.AI**
  (general game-asset generator), **Retro Diffusion** (Stable Diffusion
  fine-tune that runs locally), DIY **Stable Diffusion + LoRAs**, and
  general-purpose models (Midjourney, DALL-E 3) for concept art. Includes
  a 30-second decision matrix, integration patterns (Aseprite plugin /
  REST API / ComfyUI / batch script), hybrid AI+human workflows that
  ship, May 2026 cost reality check, and anti-patterns (raw AI ship,
  high-res-then-downscale, ignoring commercial license).

- **PixelLab pointer in `tools/SKILL.md`** — short cross-reference under
  the new "AI-assisted generation" section, pointing to the dedicated
  `ai-art-tools` skill.

- **`unity-expert` cross-loads `ai-art-tools`** — added to the existing
  engine-agnostic 2D art skills bundle (joins the 10 skills shipped in
  1.6.0). Future `godot-expert` / `phaser-expert` will inherit the same
  skill without duplication.

- **Documentation MCP — `gamedev-2d-art-ai-art-tools` registered** under
  the `gamedev-2d-art` category with `https://www.pixellab.ai/` as the
  upstream link.

### Architectural decision

PixelLab (and AI pixel-art generation in general) is a SaaS / tooling
domain, not a paradigm requiring behavioral steering or context
isolation, so a dedicated agent would be overkill. Instead, the
knowledge lives as a skill cross-loaded from existing engine agents,
which is the same pattern used for the engine-agnostic 2D art skills
(1.6.0). The split between hand-authoring tools (`tools/`) and AI
generators (`ai-art-tools/`) keeps each skill focused while letting
either be fetched independently.

---

## [1.7.0] - 2026-05-03

### Added

- **`cpp-expert` agent** under `agents/backend/` — modern C++ (C++17/20/23) generalist:
  RAII, move semantics, smart pointers, concepts, ranges, `std::expected`, `std::span`,
  coroutines, modules. CMake (presets, FetchContent, vcpkg/Conan), Google Test + Google Mock,
  clang-tidy / clang-format, and the sanitizer suite (ASan/UBSan/TSan/MSan). Designed to
  be useful as a standalone agent for any C++ work, and to be cross-loaded by other
  systems agents (e.g. `windows-driver-expert`).

- **5 supporting C++ skills**:
  - `skills/languages/cpp/SKILL.md` — modern C++ language and STL quick reference
  - `skills/build-tools/cmake/SKILL.md` — modern CMake (target-centric, presets, packaging)
  - `skills/testing/googletest/SKILL.md` — GTest + GMock (fixtures, parameterized,
    typed tests, mock interfaces, CMake `gtest_discover_tests`)
  - `skills/quality/cpp-quality/SKILL.md` — clang-tidy, clang-format, cppcheck, IWYU,
    CI integration
  - `skills/security/cpp-security/SKILL.md` — sanitizers, MSVC `/sdl` and `/guard:cf`,
    Linux/GCC hardening flags, CERT C++ patterns, fuzzing harness template

- **`windows-driver-expert` agent** under `agents/backend/` — Windows kernel and
  user-mode driver specialist (WDF / KMDF / UMDF). Covers HID stack and filter drivers
  (mouse / keyboard / touch / pen), Indirect Display Drivers (IDD) for virtual
  monitors with network streaming, IRP/IOCTL handling, IRQL discipline, the WDK
  toolchain, WinDbg with KDNET, Driver Verifier, Static Driver Verifier (SDV), WDK
  CodeQL queries, EV-cert + attestation signing, and HLK/WHQL submissions. Cross-loads
  the C++ skills and the new `windows/*` skills below.

- **6 new Windows driver skills** under `skills/windows/`:
  - `wdf-kmdf` — KMDF: DriverEntry, EvtDeviceAdd, IRPs, IOCTLs, queues, IRQL,
    pool allocation (`ExAllocatePool2`), WPP tracing, SAL annotations, PnP/Power
    callbacks, synchronization primitives
  - `wdf-umdf` — UMDF v2 in `WUDFHost.exe`: differences vs. KMDF, when to use it,
    INF entries, reflector, debugging, companion-driver patterns
  - `hid-input-filter` — HID stack architecture (Hidusb / HIDClass / Mouclass /
    Kbdclass), filter placement (upper vs. lower), internal IOCTLs
    (`IOCTL_HID_READ_REPORT` etc.), report-completion interception and
    suppression, inverted-call delivery to user mode, Virtual HID Framework (VHF)
    for input injection
  - `indirect-display` — IDD framework (`IddCx`): adapter / monitor lifecycle,
    EDID generation, swap-chain processing loop (`AcquireBuffer` →
    `FinishedProcessingFrame`), GPU-staying frame pipelines, NVENC / Quick Sync /
    AMF encoding, low-latency network transports (Rivermax, RIST/SRT, RDMA), HDR,
    multi-monitor, hardware cursor
  - `driver-debugging` — WinDbg / WinDbg-Preview, KDNET kernel debugging setup,
    Driver Verifier, Application Verifier (UMDF), `!analyze -v` flow, common
    bugcheck cheatsheet, `!irp` / `!devstack` / `!wdfkd.*` commands, kernel
    dump configuration, WPP/ETW trace decoding (`tracefmt`, `wpr`, WPA)
  - `driver-signing` — EV code-signing certificates, Microsoft Hardware Dev
    Center attestation signing vs. WHQL/HLK certification, INF compliance with
    `infverif`, test-signing for development, the build → catalog → sign →
    submit flow, dual-signing notes, `signtool verify /kp` validation

- **Documentation MCP — index entries for the new C++ and Windows-driver
  technologies**:
  - `cpp` registered under the `languages` category
  - `cmake` and `cpp-quality` registered under the `tooling` category
  - `googletest` registered under the `testing` category
  - `cpp-security` registered under the `security` category
  - New **`windows-drivers`** category file
    `mcp-servers/documentation/src/docs-index/windows-drivers.ts` registering
    `wdf-kmdf`, `wdf-umdf`, `hid-input-filter`, `indirect-display`,
    `driver-debugging`, and `driver-signing` with canonical upstream URLs
    (Microsoft Learn `windows-hardware/drivers/...` pages and
    `microsoft/Windows-driver-samples` samples). The new category is wired into
    `docs-index/index.ts` (`SUPPORTED_TECHNOLOGIES`, `docsIndex`,
    `CATEGORY_MAP`).

- **Knowledge base content (Phase A)** — 97 markdown topic files committed to
  the external `claude-dev-suite/knowledge_base` repo (commit `2a40afa`):
  - `knowledge/cpp/` (8 files), `knowledge/cmake/` (9), `knowledge/googletest/` (9),
    `knowledge/cpp-quality/` (7), `knowledge/cpp-security/` (10)
  - `knowledge/windows-drivers/{wdf-kmdf,wdf-umdf,hid-input-filter,
    indirect-display,driver-debugging,driver-signing}/` (54 files total)
  - Each file is complementary depth (internals, edge cases, advanced patterns)
    beyond the always-loaded `SKILL.md` quick references. Fetched on-demand by
    `mcp__documentation__fetch_docs(technology, topic)` with 2h cache.

### Architectural decision

Two-agent split (cpp-expert + windows-driver-expert) instead of one combined agent:
the C++ generalist is genuinely useful on its own (anyone writing modern C++
benefits), and the Windows driver specialist legitimately needs domain-specific
behavioral steering (IRQL discipline, DDI rules, signing flow, kernel
constraints) that would dilute a generic C++ agent. They cross-reference each
other through shared `cpp` / `cmake` / `cpp-quality` / `cpp-security` skills,
keeping authoritative guidance in one place per topic.

---

## [1.6.0] - 2026-05-01

### Added

- **10 engine-agnostic 2D game art skills** under `skills/gamedev/2d-art/`:
  - **`tile-design`** - autotiling math (Wang 4-bit, 16-bit, 47-tile, 256-tile blob), grid types (square/hex flat-top/hex pointy-top/staggered iso/true iso), terrain blending, transitional pieces, 9-slice rendering. Quick-refs: `wang-bitmask-table.md`, `blob-256-template.md`, `hex-flat-vs-pointy.md`.
  - **`pixel-art-fundamentals`** - resolution choice (160x144 GameBoy through 480x270 modern lo-fi), pixel-perfect display, anti-aliasing rules (selective AA on diagonals only), dithering (Bayer ordered, hand-placed checkerboard, when to dither vs not), outline philosophy (full / selective "selout" / inline / gradient), pixel hinting / sub-pixel rules, common mistakes (pillow shading, banding, jaggies, PSD-soft rendering). Quick-refs: `dithering-patterns.md`, `antialiasing-rules.md`.
  - **`palettes`** - color theory practical (warm/cool, complementary, analogous, triadic), restricted palettes ready-made (PICO-8, GameBoy DMG, DB16, DB32, AAP-64, Resurrect 64, NES, C64, Endesga 32, Sweetie 16), hue shifting (warm-cool ramps), color ramps (foliage, stone, skin, water, fire), palette swap conventions (character variants, faction colors, status effects, day/night), `.gpl/.pal/.ase/.json` formats, indexed mode workflow. Quick-refs: `lospec-recommended-palettes.md`, `hue-shift-recipes.md`.
  - **`seamless-textures`** - offset-and-paint trick, mirror techniques, repetition reduction (variant tiles + decoration overlays), transitional tiles (edge / corner / T-junction), normal map authoring (Sprite Lamp / Sprite DLight / Materialize / hand-paint), procedural + hand-pixel hybrid, specialized surfaces (roof / floor / wall / water / sky).
  - **`animation-frames`** - frame counts (idle 2-4f / walk 6-8f / run 6-8f / attack 4-6f), squash/stretch limits in pixel art, looping cycles, anticipation/impact/recovery beats, sub-pixel motion problem, sprite sheet layouts (Aseprite tags + JSON sidecar / TexturePacker / manual grid), per-frame easing. Quick-refs: `walk-cycle-keyframes.md`, `attack-anticipation.md`.
  - **`tools`** - Aseprite (de facto pixel art DCC), Tiled, LDtk, Tilesetter, Pixelorama, Spine / DragonBones (skeletal 2D), TexturePacker, Sprite Lamp / Sprite DLight (normal maps), PSD Importer / Aseprite Importer, Krita / Procreate / Photoshop. Quick-refs: `aseprite-shortcuts.md`, `ldtk-vs-tiled.md`, `aseprite-lua-scripting.md`.
  - **`lighting-art`** - workflow for Unity 2D Lights / Godot CanvasLight, normal map painting, sprite layer separation (diffuse / normal / emissive / mask), self-shadowing in pixel art, day/night palette swap vs realtime light mixing, glow / emissive layers, bloom interaction with pixel art.
  - **`vfx-2d`** - canonical frame patterns (smoke / fire / water / electricity / sparks / hit / explosion / heal), hitstop / hit pause durations, screen shake intensity curves and parameters, color flash, trail effects, procedural particles vs pre-baked frames, Vlambeer "Art of Screenshake" juice principles (squash / hitstop / flash / particles / shake / sound / trail / decal layering), decals.
  - **`environment-design`** - parallax planning (layer count, scroll-speed ratios, atmospheric perspective via palette desaturation), foreground/background composition, silhouette readability vs busy backgrounds, tile density and rhythm, environmental storytelling via tiles (worn paths, broken architecture, scorch marks), light direction consistency, mood palette mapping.
  - **`character-design`** - silhouette-first methodology with black-out test, character-to-tile size ratio, expressions in low resolution (eye / mouth pixel placement), anatomy shortcuts in pixel art, faction/role visual language (silhouette + palette identifying class), walk cycle conveying weight and attitude, player-vs-NPC distinction.

- **Documentation MCP - `gamedev-2d-art` category**: new file `mcp-servers/documentation/src/docs-index/gamedev-2d-art.ts` registering all 10 skills with canonical upstream links (Lospec, Aseprite docs, Vlambeer talk, Boris-the-Brave Wang tiles, Saint11 art tutorials, Unity URP 2D Lighting docs).

- **`unity-expert` agent updated**: cross-loads all 10 `gamedev/2d-art/*` skills in addition to the existing 20 Unity-specific gamedev skills. Skills are engine-agnostic - when future Godot/Phaser/etc. agents are added they will load the same 2D art skills.

### Architectural decision

The 10 new skills are engine-agnostic and live under `skills/gamedev/2d-art/`
(parallel to the existing `skills/gamedev/unity-*` engine-specific skills).
Cross-loading onto `unity-expert` today; ready to attach to a future
`godot-expert` / `phaser-expert` without duplication. No new agent created
because the knowledge is purely instructional (no behavioral steering or
context-isolation justifying a dedicated agent).

---

## [1.5.0] - 2026-04-30

### Added

- **5 Bitcoin / Lightning / L2 domain agents** under `agents/bitcoin/`:
  - **`bitcoin-protocol-expert`** (opus) — consensus, transactions, scripts (P2PK→P2TR+Tapscript), SegWit, Taproot (BIP340/341/342), PSBT (BIP174/370/371), descriptors (BIP380-385), Miniscript, P2P (BIP155/152/157/158/324), package relay (BIP331), TRUC v3 (BIP431), message signing (BIP137/322), proposals (CTV/APO/OP_VAULT/CAT/drivechains), cryptography (secp256k1, ECDSA, Schnorr, BIP32, MuSig2 BIP327, FROST, adaptor signatures, DLCs), metaprotocols (Ordinals, Inscriptions, BRC-20, Runes, Atomicals).
  - **`bitcoin-core-expert`** — bitcoin.conf, JSON-RPC, REST, ZMQ, indexes (txindex/blockfilter/coinstats), pruning, descriptors wallet, signet, P2P configuration, Tor/I2P/CJDNS, Guix reproducible builds, Bitcoin Knots, integration with Electrs/Fulcrum/Esplora/mempool.space/BTCPay, self-hosted node distros (Umbrel/Start9/RaspiBlitz/MyNode/Citadel).
  - **`lightning-expert`** (opus) — full BOLT specs, channel state machines, HTLC mechanics, onion routing (Sphinx), gossip, watchtowers, splicing, taproot channels; LND/CLN/LDK/Eclair/Greenlight/phoenixd; BOLT12 offers, LNURL, Lightning Address, LSP (BLIPs), WebLN, NWC (NIP-47), UMA; Loop/Pool/Lit, submarine swaps via Boltz; security (replacement cycling 2023, channel jamming, pinning, anchor outputs); multi-asset over LN (Taproot Assets v0.7, RGB-Lightning); consumer wallets matrix (Phoenix, Mutiny, Breez SDK, Zeus, Aqua, BlueWallet).
  - **`bitcoin-wallet-expert`** — HD wallets (BIP32/39/44/49/84/86), output descriptors, PSBT signing flows, multisig coordination (cross-vendor), time-locked vaults (CSV, OP_VAULT BIP345 proposal), coin selection (BnB / SRD / waste metric), fee estimation, RBF/CPFP, hardware wallet integration (Trezor, Ledger, Coldcard Mk4/Q, BitBox02, Jade, Foundation Passport, SeedSigner, Krux, Keystone, Specter DIY, HWI), privacy (CoinJoin Wabisabi/Whirlpool/JoinMarket, PayJoin BIP78, Silent Payments BIP352, BIP47 PayNyms), payment standards (BIP21, BIP329 labels, BIP85 entropy, SLIP-39 Shamir, SeedQR).
  - **`bitcoin-testing-expert`** — regtest, signet (incl. **Mutinynet** with 30-second blocks for fast LN dev), Polar (LN regtest GUI), Nigiri (full stack regtest with Esplora), Bitcoin Core's Python functional test framework, fuzzing (libFuzzer harnesses + cargo-fuzz on rust-bitcoin/bdk/secp256k1), property-based testing (proptest, hypothesis).

- **Bitcoin skills tree** under `skills/bitcoin/` covering protocol, cryptography, wallets, Bitcoin Core, Lightning (protocol + impl + app + security + consumer-wallets), L2 (statechains/Ark/Spark/Liquid/Taproot Assets/RGB/Counterparty/Stacks/Rootstock/Fedimint/Cashu/Citrea/Strata/BSquared/Bitlayer/Merlin/Botanix/BOB/Hemi/MAP/Babylon/BitVM/threshold-tBTC/drivechains-spacechains), metaprotocols (Ordinals/Inscriptions/BRC-20/Runes/Atomicals), privacy (CoinJoin/PayJoin/Silent Payments/stealth/Tor/BIP47/Dandelion/p2p-exchanges/atomic-swaps), mining (PoW/difficulty/Stratum V1/V2/pool architectures/decentralized pools/firmware), hardware (13 vendors + DIY signers + HWI + PSBT flows + multi-vendor multisig), infrastructure (Electrs/Fulcrum/Esplora/mempool.space/BTCPay/Specter/Sparrow/Electrum/BlueWallet/Caravan/node-distros), testing (regtest/signet/Polar/Nigiri/core-test-framework/fuzz/property-based), and libraries across Rust (rust-bitcoin, BDK, LDK, miniscript-rs, rust-secp256k1, rust-dlc), TypeScript/JS (bitcoinjs-lib, @scure/btc-signer, mempool.js, bcoin, bolt11), Python (python-bitcoinlib, embit, bitcoinlib, hdwallet, bdkpython), Go (btcd, btcsuite, lnd-go, tapd-go), JVM (bitcoinj, bdk-jvm), .NET (NBitcoin), C (libsecp256k1, libwally, libbitcoin). Quick-ref subdirectories on the densest topics (scripts opcodes / output-types / Tapscript, transactions sighash / serialization / malleability / RBF-CPFP / v3-TRUC, Taproot tweak / control-block / sighash-default / taptree, Schnorr pseudocode / batch-verify / pitfalls, MuSig2 protocol / key-agg / attacks, BOLT summary / feature bits, channel state-machine / commitment-tx / force-close).

- **Bitcoin detection in `detection.service.ts`**: new `BitcoinDetectionService` runs alongside language detection. Recognizes signals across `Cargo.toml` (bitcoin/bdk/ldk/miniscript/secp256k1/rust-dlc/taproot-assets/rgb), `package.json` (bitcoinjs-lib/@scure/btc-signer/mempool.js/bolt11/cashu-ts/NWC/WebLN/stacks/rsk), `requirements.txt`+`pyproject.toml` (python-bitcoinlib/embit/bdkpython/bitcoinlib/hdwallet/cashu/pyln-client), `go.mod` (btcd/lnd/tapd), `pom.xml`+`build.gradle` (bitcoinj/bdk-jvm/bdk-android), `.csproj` (NBitcoin/BTCPayServer), operational config files (bitcoin.conf/lnd.conf/eclair.conf/electrs.toml/fulcrum.conf/tapd.conf/arkd.conf/phoenix.conf), Docker compose images (lncm/bitcoind, lightninglabs/lnd, lightninglabs/tapd, elementsproject/lightningd, cashubtc/nutshell, fedimint/fedimintd, btcpayserver, getumbrel/electrs, mempool/backend, mempool/frontend, arkade/arkd, blockstream/esplora), and Ordinals/Runes assets (`inscriptions/`, `runes.json`, `ord.yaml`). New `STACK_TO_AGENTS` mappings route detected Bitcoin tags to the appropriate Bitcoin domain agents (and to language-experts for library-specific work).

- **Documentation MCP — `bitcoin` category** in `mcp-servers/documentation/src/docs-index/bitcoin.ts`: registers Bitcoin technologies under the `bitcoin` category with canonical upstream URLs and `local` paths under `bitcoin/<area>/<topic>/overview.md` for the external `claude-dev-suite/knowledge_base` repo (Phase B topic-deep articles to follow in a later release).

### Architectural decision

After research into agent-vs-skill efficiency in Claude Code (per official Anthropic docs), Bitcoin support is delivered as **5 domain-experts + ~170 skills** rather than per-language Bitcoin agents. Language-specific work routes through the existing language-experts (`rust-expert`, `typescript-expert`, etc.) with Bitcoin library skills loaded onto them via detection. This avoids duplicating language knowledge while preserving cross-language Bitcoin domain expertise (consensus, BOLT specs, hardware multisig coordination).

---

## [1.4.0] - 2026-04-28

### Added

- **`unity-expert` agent**: new deep-expertise agent for Unity 6 game development covering both 2D and 3D. Comprehensive coverage of: MonoBehaviour lifecycle, ScriptableObjects, GameObject/Component model, prefabs, serialization, coroutines, events; rendering pipelines (Built-in / URP / HDRP), Shader Graph, Volume framework, Renderer Features, GPU Resident Drawer, lighting; new Input System (`InputAction`, `InputActionAsset`, rebinding, multi-device), UI Toolkit (UXML/USS) and uGUI optimization; 3D physics (Rigidbody, Collider, Joints) and animation (Animator state machines, Animation Rigging, Humanoid retargeting); Addressables (AssetReference, labels, groups, build profiles, remote content, Cloud Content Delivery); performance tooling (Profiler, Frame Debugger, Memory Profiler, GC allocation hunting, object pooling, IL2CPP, Burst, batching, LOD); DOTS/ECS (Entities 1.x, Burst, Jobs, ISystem, baking); Netcode for GameObjects (NetworkVariable, RPCs, client-side prediction, lag compensation, Multiplay/Relay/Lobby); XR (XR Interaction Toolkit 3.x, AR Foundation, OpenXR, hand tracking); editor tooling (custom Inspectors, PropertyDrawers, EditorWindow, asset post-processors, headless `-batchmode -executeMethod` builds); Unity Test Framework (EditMode + PlayMode, performance tests); platform builds (IL2CPP vs Mono, Build Profiles, Android AAB + PAD, iOS Xcode post-processing, WebGL). **Dedicated 2D cluster** (deep): Sprite Renderer + Sprite Atlas v2 (master/variants, packing, tight mesh), 9-slice rendering, Sorting Layers / Order in Layer / Sorting Group, sprite import settings, Pixels Per Unit consistency, Pixel Perfect Camera; Tilemap (Grid + Tilemap, Rule Tiles, Animated Tiles, Tile Palette, Hexagonal/Isometric grids, Composite Collider 2D + Tilemap Collider 2D, procedural generation); 2D physics (Rigidbody2D body types, Collider2D shapes, joints, effectors, layer collision matrix, allocation-free queries); 2D Animation (frame-by-frame, skeletal bones + skinning + IK, PSD Importer, Aseprite Importer, Sprite Library / Resolver); 2D Lighting (URP 2D Renderer, Light 2D types, Shadow Casters 2D, Sprite Mask, Renderer2DData, normal-mapped sprites, blend styles); 2D cameras (Cinemachine 2D, Position Composer, Group Composer, Confiner 2D, Pixel Perfect integration, parallax, Cinemachine Impulse for screen shake); 2D gameplay (kinematic vs dynamic character controllers, **coyote time**, **jump buffer**, variable jump, wall slide / wall jump, dash, hitstop / juice, top-down 8-way movement). Ships with `agents/gamedev/unity-expert.md`.
- **20 Unity skills** under `skills/gamedev/`: 13 generic (`unity-core`, `unity-rendering`, `unity-input-ui`, `unity-physics-anim`, `unity-addressables`, `unity-performance`, `unity-dots`, `unity-netcode`, `unity-xr`, `unity-editor-tooling`, `unity-testing`, `unity-build-platforms`, `unity-best-practices`) + 7 dedicated 2D (`unity-2d-core`, `unity-2d-tilemap`, `unity-2d-physics`, `unity-2d-animation`, `unity-2d-lighting`, `unity-2d-cameras`, `unity-2d-gameplay`). Each skill ships frontmatter with `USE WHEN` / `DO NOT USE FOR`, code patterns, anti-patterns table, and production checklist.
- **Unity / 2D detection in `detection.service.ts`**: new `detectUnity()` runs **before** `detectDotnet()` so Unity-auto-generated `.csproj`/`.sln` files are no longer misclassified as ASP.NET. Detection signals: `ProjectSettings/ProjectVersion.txt` (definitive) + `Assets/` + `Packages/manifest.json`. Maps installed `com.unity.*` packages to `additionalTechnologies`: `unity-urp`, `unity-hdrp`, `unity-netcode`, `unity-dots`, `unity-ar`, `unity-xr`, `unity-addressables`, `unity-input-system`, `unity-cinemachine`, `unity-timeline`, `unity-localization`, plus a `unity-2d` flag whenever any `com.unity.2d.*` package is present. Sets `frontend.framework = 'unity'`, `runtime = 'csharp'`, and `projectType = 'game'`. New stack-to-agent mappings route Unity projects to `unity-expert`.
- **Knowledge base — Phase A overview stubs for 20 Unity skills**: registered the new `gamedev` category in `mcp-servers/documentation/src/docs-index/gamedev.ts`, with 20 entries pointing to per-skill `overview.md` stubs in the `claude-dev-suite/knowledge_base` repo. Each stub cross-references the canonical Unity Manual / package docs page and the matching dev-suite `SKILL.md`.
- **Knowledge base — Phase B topic articles for the 2D cluster (21)**: registered 21 additional topic entries in `gamedev.ts` (3 per dedicated 2D skill) and produced full deep-dive markdown for each. Articles: `unity-2d-core/{sprite-atlas-v2, sorting-layers-and-groups, pixel-perfect-camera}`, `unity-2d-tilemap/{rule-tiles, composite-collider-tilemap, procedural-tilemap-generation}`, `unity-2d-physics/{rigidbody2d-body-types, effectors-2d, contact-filters-and-allocation-free-queries}`, `unity-2d-animation/{skeletal-2d-animation, psd-importer-workflow, sprite-library-and-resolver}`, `unity-2d-lighting/{2d-lights-and-blend-styles, shadow-casters-2d, normal-mapped-sprites}`, `unity-2d-cameras/{cinemachine-2d-position-composer, confiner-2d, parallax-techniques}`, `unity-2d-gameplay/{coyote-time-and-jump-buffer, variable-jump-and-fall-gravity, dash-and-wall-jump}`. Each ships canonical-source link, ready-to-paste C# snippets, tuning ranges, and an anti-patterns table. Articles are bundled in `unity-kb-phase-b-2d.tar.gz` for push to the external `claude-dev-suite/knowledge_base` repo. Phase B for non-2D skills will follow in a later release.
- **`unity-2d-game` project template**: scaffolds a Unity 6 project with `_Project/` folder layout, asmdef-ready `Scripts/` root, sample `PlayerController2D.cs` (kinematic-style with coyote time + jump buffer + variable jump height + early-release detection), `CameraFollow2D.cs` starter, `.gitignore`, `.gitattributes` (Git LFS for `.psd` / `.fbx` / `.png` / `.wav` / `.aseprite` and Unity merge tool for `.unity` / `.prefab` / `.asset`), `.editorconfig`, and a templated `README.md` with placeholders for product / company / pixels-per-unit. `template.json` lists recommended packages: `com.unity.render-pipelines.universal`, `com.unity.inputsystem`, `com.unity.cinemachine`, `com.unity.2d.sprite`, `com.unity.2d.tilemap`, `com.unity.2d.tilemap.extras`, `com.unity.2d.animation`, `com.unity.2d.pixel-perfect`, `com.unity.test-framework`.
- **3 Unity automation recipes** in `automation-recipes.ts`: `unity-csharp-format` (Auto-format `.cs` files via dotnet format / CSharpier on Write/Edit), `unity-meta-check` (pre-commit guard for orphaned `.meta` files), `unity-no-binary-text` (pre-commit check that scenes / prefabs / assets are serialized as text — catches missing `Asset Serialization Mode = Force Text`).
- **README — Game Development Agents section**: new bullet under `What is Dev-Suite?` and a dedicated row in the Agents Reference table covering `unity-expert` and the 20 Unity skills. Stack detection bullet now lists Unity (2D, URP, HDRP, DOTS, Netcode, XR, Addressables, Cinemachine, Input System); auto-detection scan list now includes `ProjectSettings/ProjectVersion.txt` and `Packages/manifest.json`.
- **External MCP recommendation (not bundled)**: README and `unity-expert` agent recommend `CoplayDev/unity-mcp` (MIT) and `IvanMurzak/Unity-MCP` (Apache-2.0) as optional open-source MCP servers if the user wants Claude Code to drive the Unity Editor directly (scene / script / asset / profiler / build tools). Dev-suite does not bundle or require them — agents and skills work standalone.

---

## [1.3.0] - 2026-04-18

### Added

- **`list_docs` tool for documentation MCP server**: new tool that returns a compact catalog of all available KB articles (`{ technology: [topics...] }`), optionally filtered by category (24 categories: frontend, backend, rag, retrieval, embeddings, vector-stores, document-processing, rag-frameworks, rag-ops, etc.). Enables agent-driven retrieval — agents call `list_docs()` to discover what knowledge is available, then `fetch_docs(technology, topic)` to retrieve specific articles. Server version bumped to 2.4.0.
- **Knowledge Base Protocol for all agents**: updated 46 agent files — replaced `mcp__documentation__fetch_docs` with `mcp__documentation__*` wildcard in frontmatter (access to all documentation tools), and replaced the old `## Documentation Loading Protocol` section with a concise `## Knowledge Base Protocol` that instructs agents to call `list_docs()` for KB discovery before fetching deep-dive articles.
- **Knowledge base stubs for rag-expert skills (Phase 1)**: registered 85 new technologies in the `documentation` MCP server index across 7 new category files (`rag.ts`, `retrieval.ts`, `embeddings.ts`, `vector-stores.ts`, `document-processing.ts`, `rag-frameworks.ts`, `rag-ops.ts`) totalling 283 supported technologies. Pushed matching 85 stub `overview.md` files to the `claude-dev-suite/knowledge_base` repo (one per skill), cross-referencing the corresponding `SKILL.md` cheat-sheet and upstream canonical docs. Phase 2+ will replace stubs with full tutorials, benchmarks, paper summaries, troubleshooting, and migration guides.
- **rag-expert agent**: new deep-expertise agent for Retrieval-Augmented Generation systems. Comprehensive knowledge base across the full RAG stack. **Architecture & retrieval**: naive → advanced → agentic RAG, Self-RAG/CRAG/Adaptive, chunking strategies (recursive, semantic, contextual, parent-child, proposition-based, late chunking), query transformations (HyDE, multi-query, RAG-fusion, step-back, sub-query decomposition, self-querying, routing), hybrid search + RRF, advanced retrieval (parent-document, small-to-big, RAPTOR, auto-merging). **Retrieval algorithms**: ColBERT, SPLADE, BM25 deep tuning, RankGPT, cross-encoder training, Cohere/Voyage/BGE/Jina reranking. **Conversational/specialized**: conversational RAG with memory, streaming with citations, personalization, time-aware retrieval, tabular (NL2SQL hybrid), long-context vs RAG, feedback loops. **Graph RAG**: Microsoft GraphRAG, HippoRAG, entity resolution, knowledge graph construction, ontology-guided retrieval. **Multimodal**: vision, tables, audio (Whisper/AssemblyAI/Deepgram), video (keyframe + transcript). **Embeddings**: OpenAI/Voyage/Cohere/BGE/E5/Jina/Nomic/mxbai, multilingual, Matryoshka, fine-tuning, hard-negative mining, drift detection, semantic dedup. **Vector stores**: pgvector, Qdrant, Weaviate, Pinecone, Milvus, Redis, LanceDB, MongoDB Atlas, ChromaDB, OpenSearch, Vespa, Elasticsearch, ANN algorithms, quantization. **Ingestion**: PDF/DOCX/PPTX/XLSX/EML/audio/video/markdown/web-scraping, Airflow/Prefect/Dagster orchestration, Debezium/Kafka CDC. **Evaluation**: RAGAS, DeepEval, TruLens, ARES, Giskard RAGET, continuous evaluation in CI, shadow-mode deployment. **Guardrails/security**: hallucination detection, forced citations, NeMo Guardrails, PII redaction (Presidio), multi-tenant isolation, GDPR, indirect prompt injection. **Ops/infra**: TEI/Triton GPU serving, batch inference (OpenAI/Anthropic batches), cost allocation, multi-region deployment, LLM gateways (Portkey/OpenRouter/LiteLLM). **Frameworks**: LangChain 0.3+, LlamaIndex 0.12+, Haystack 2.x, DSPy 2.5+, LangGraph, Ragatouille, R2R, Canopy, txtai. **Observability**: LangSmith, Langfuse, Arize Phoenix, Comet Opik, OpenTelemetry GenAI. Ships with new skill categories: `skills/rag/`, `skills/retrieval/`, `skills/embeddings/`, `skills/vector-stores/`, `skills/document-processing/`, `skills/rag-frameworks/`, `skills/rag-ops/`.
- **Native Android / Kotlin detection**: `detection.service.ts` now recognizes Android modules (`com.android.application` / `com.android.library` plugins, including `libs.versions.toml` aliases) and classifies them as `mobile` projects with `frontend.framework = 'android-native'` and `runtime = 'kotlin'`. Detects **Room** (mapped to `dbType: 'sqlite'`, `orm: 'room'`), **Jetpack Compose**, and Kotlin as additional technologies. Java/Spring detection is skipped on Android modules so they're no longer mislabeled as JVM backends. New stack-to-agent mappings route Android projects to `mobile-expert`.
- **Project Rules wizard step**: a new step 4 in the installation wizard lets users select behavioral rules for Claude Code agents. Rules are copied to `.claude/rules/` in the target project and tracked in `.dev-suite.json`. Five templates are bundled: Conventional Commits ⭐, Semantic Versioning ⭐, Branch Protection, Changelog Maintenance ⭐, README Accuracy ⭐ (starred = pre-selected as recommended).
- **Remember last project folder**: the splash screen now pre-fills the last successfully opened project path on startup. The path is persisted in `dev-suite-prefs.json` inside the Electron user-data directory and validated (existence check) before use.
- **sysadmin-expert agent**: new agent for production server configuration covering Nginx, Caddy, Traefik, SSL/TLS (Let's Encrypt), DNS, UFW/fail2ban, systemd, WireGuard VPN, Prometheus/Grafana monitoring, backup strategies, server hardening, email infrastructure (SPF/DKIM/DMARC), zero-downtime deployments, load balancing, and WAF. Ships with 17 new skill files under `skills/infrastructure/`.

---

## [1.2.2] - 2026-04-04

### Fixed

- **Project selector — WSL Linux paths**: `validateProjectPath` in the Electron main process now correctly handles Windows UNC paths (`\\wsl$\Ubuntu\...`, `\\wsl.localhost\Ubuntu\...`) — backslashes are no longer corrupted by the forward-slash normalization, and traversal checks skip the server+share prefix as required by the UNC spec.
- **Project selector — manual path input**: the path field in the splash screen is now editable; users can type or paste any path (including WSL UNC paths) directly without having to use the Browse dialog. A WSL example hint is shown below the field.
- **Project selector — window too small**: splash window enlarged from 400×340 to 520×400.
- **Agent selection — checkbox click doesn't toggle**: clicking the checkbox element inside an agent card was calling `onToggleAgent` twice (once from `Checkbox.onChange` and once from the bubbled `Card.onClick`), causing the selection to double-toggle and appear broken. Fixed by making the Checkbox `pointer-events-none` so the Card's single `onClick` handler is the only toggle trigger.
- **Workflow template dropdown**: secondary subtasks (`{testing}`, `qa-expert`) are now marked `optional: true` — workflows like *Frontend Feature*, *Backend Feature*, *Full Stack Feature*, *Bug Fix*, and *Code Review* are no longer grayed out when a testing/QA agent isn't installed. Compatible workflows with skipped optional agents show a hint in the dropdown (e.g. `"Frontend Feature (no testing)"`). Adds `skippedAgents` tracking to `ResolvedWorkflow`.
- **Files viewer — "cannot load file" on Markdown and other files**: Shiki syntax highlighter now has a top-level `try/catch`; if the dynamic import or highlighting fails (e.g. inside Electron's asar bundle), the file content is rendered as escaped plain text instead of showing an error.

---

## [1.1.2] - 2026-04-03

### Added

- **creative-frontend-expert** agent — advanced animation (Framer Motion, GSAP), Three.js/R3F, SVG animation, Canvas/WebGL, advanced CSS effects
- **6 New Skills** — `animation/framer-motion`, `animation/gsap`, `graphics/three-js`, `graphics/svg-animation`, `graphics/canvas-webgl`, `styling/advanced-css-effects`
- **Files viewer API** — new `files.routes.ts` with read-only project file browsing endpoints

### Fixed

- **MCP server preparation** (`/prepare-servers`): route was ignoring the `failed[]` return value and always responding `success: true` even when individual servers failed to build
- **Install error message**: `Step5Install` was swallowing the real backend error and showing a generic message; now surfaces the actual error from the response body
- **Electron packaged app**: `prepareServers()` was attempting `npm install` on the pre-built `resources/dev-suite/mcp-servers/` directory (no `node_modules`, potentially read-only), throwing "Failed to install MCP dependencies" before installation even started; now skips npm install when all requested server `dist/index.js` files already exist
- **MCP server `npm install`**: `installMcpServer()` invoked npm via `npm.cmd` which looks for `npm-cli.js` relative to itself — unreliable in Electron where the bundled node's `node_modules/npm/` may be stripped; now calls `npm-cli.js` directly via `process.execPath`, falling back to system npm
- **Orchestrator path validation**: projects outside the home directory or on a different drive (e.g. `D:\projects\...`) were rejected with "Path must be within allowed workspace directories"; fixed by adding `PROJECT_PATH` (set by Electron at launch) to allowed roots and making comparisons case-insensitive on Windows
- **TypeScript build errors** (pre-existing, blocked CI): `useEffect` TDZ in `LivePerformancePanel`, `useRef` React 19 regression in `useOrchestratorWebSocket`, `unknown`-typed `summary`/`st` in `OrchestratorPanel`

---

## [1.1.1] - 2026-03-15

### Added

- **Python Integration Testing** — Complete Python integration testing infrastructure
  - **1 New Agent**
    - `python-integration-test-expert` — pytest, testcontainers-python, pytest-django, FastAPI TestClient, factory_boy, Celery testing, respx/responses/pytest-httpserver HTTP mocking, Pact contract testing
  - **5 New Skills**
    - `testing/python-integration` — Test pyramid, conftest.py architecture, pytest markers, GitHub Actions CI/CD, pytest-xdist parallel execution
    - `testing/testcontainers-python` — All container modules (PostgreSQL, MySQL, MongoDB, Redis, Kafka, RabbitMQ), wait strategies, async support, Docker Compose
    - `testing/pytest-django` — All `@pytest.mark.django_db` options, fixtures (db, client, rf, settings, mailoutbox, django_assert_num_queries), DRF APIClient, async views, factory_boy integration
    - `testing/fastapi-testing` — TestClient, AsyncClient/anyio, dependency overrides, JWT auth, WebSocket, file upload, HTTP mocking (respx, responses, pytest-httpserver)
    - `testing/factory-boy` — All declarations (Faker, Sequence, SubFactory, RelatedFactory, Trait, post_generation, Maybe, Dict), DjangoModelFactory, SQLAlchemyModelFactory
  - **7 Quick-Refs** added to `skills/testing/pytest/quick-ref/`
    - `testcontainers-python.md`, `integration-patterns.md`, `sqlalchemy-fixtures.md`, `alembic-testing.md`, `redis-kafka-testing.md`, `pact-python.md`, `grpc-testing.md`
  - **15 Knowledge Base files** across 7 new directories
    - `testcontainers-python/` — basics, databases (SQLAlchemy 2.0 savepoint, Alembic, async), messaging (Kafka, RabbitMQ, Celery)
    - `pytest-django/` — basics (all fixtures), advanced (DRF, async views, factory_boy, signals, management commands, Django Channels)
    - `fastapi-testing/` — basics, async (AsyncClient, anyio, lifespan), http-mocking (respx, responses, pytest-httpserver)
    - `factory-boy/` — basics (all declarations), advanced (traits, pytest-factoryboy, complex chains)
    - `celery-testing/` — pytest plugin, all fixtures, chains/chords/groups, retry, signals, Django integration
    - `python-integration-testing/` — patterns (test pyramid, CI/CD, xdist), sqlalchemy (savepoint isolation), alembic (migration testing)
    - `pact-python/` — consumer-driven contract testing, all matchers, provider verification, Pact Broker, V3 message pacts
  - **docs-index** updated — 7 new technologies registered in `mcp-servers/documentation/src/docs-index/testing.ts`

### Fixed

- **CI/CD** — E2E workflow now installs server dependencies and builds frontend before running Playwright tests
- **CI/CD** — E2E workflow uses 6-way sharding to stay within timeout limits
- **E2E Fixture** — Fixed race condition where `mainPage` fixture could capture DevTools window instead of the app window
- **CI/CD** — CI workflow now installs server dependencies before TypeScript build
- **Security** — Fixed 13 ReDoS vulnerabilities in codegen spec parsers (OpenAPI, AsyncAPI, TypeSpec, Protobuf, BPMN)
- **Security** — Fixed path-injection in `management.service.ts` `updateClaudeMd()` with `resolveProjectPath()` validation
- **Security** — Fixed path-injection in `code-review.routes.ts` with path containment check for file diffs

### Added

- **DriftWire / Industrial Automation Integration** — Full support for Python DCS/PLC engineering projects
  - **5 New Agents**
    - `streamlit-expert` — Streamlit UI specialist (session state, caching, forms, multipage, Docker, testing)
    - `data-engineering-expert` — pandas, openpyxl, lxml, bulk data pipelines, Excel/XML/CSV, UTF-16 file formats
    - `dcs-analyst` — ABB Freelance PRT/DMF/CSV file analysis, tag extraction, DCS reverse engineering (Opus model)
    - `freelance-engineer` — ABB Freelance engineering file generation, PRT/DMF bulk templating (Opus model)
    - `automation-architect` — DCS/PLC automation pipeline design, cross-platform (ABB, Siemens, Emerson, Honeywell) (Opus model)
  - **10 New Skills**
    - `backend-frameworks/streamlit` — Complete Streamlit reference (layout, widgets, caching, config, secrets, Docker)
    - `data-validation/pydantic` — Pydantic v2 (BaseModel, validators, Annotated types, pydantic-settings, serialization)
    - `data-processing/pandas` — pandas + openpyxl + lxml + UTF-16LE file handling, bulk generation patterns
    - `ai-integration/anthropic-python` — Anthropic Python SDK (messages, streaming, tool use, vision, async, Streamlit integration)
    - `best-practices/ruff` — Ruff linter/formatter (CLI, pyproject.toml config, rule sets, CI, pre-commit)
    - `industrial/freelance-formats` — ABB Freelance PRT/DMF/CSV format reference, section grammar, encoding rules
    - `industrial/isa-standards` — ISA-5.1 tag naming, ISA-88 batch, ISA-95 hierarchy, ISA-18.2 alarms, ISA-101 HMI
    - `industrial/dcs-platforms` — ABB Freelance, Siemens PCS7/TIA Portal, Emerson DeltaV, Honeywell Experion cross-platform reference
    - `industrial/iec61131` — IEC 61131-3 languages (LD/FBD/ST/IL/SFC), POUs, PLCopen, exchange formats
    - `industrial/bulk-engineering` — Bulk engineering pipeline, PRT templating, NAMUR NE 148, recommended tech stack
  - **Python detection extended** — `detection.service.ts` now detects `streamlit` as a backend framework and `ruff`, `pydantic`, `anthropic`, `openpyxl`, `pandas`, `lxml` as additional technologies from `requirements.txt`/`pyproject.toml`
  - **Detection constants** — `aiosqlite` added to `PYTHON_DB_RULES`; new `STACK_TO_AGENTS` mappings for `streamlit`, `pandas`, `openpyxl`, `lxml`, `pydantic`, `ruff`, `anthropic`
  - **2 New Registry Hooks** (`registry/features.json`)
    - `python-ruff-format-hook` — PostToolUse hook that runs `ruff format` + `ruff check --fix` on `.py` file saves
    - `pytest-smoke-hook` — SubagentStop hook triggering `qa-expert` with pytest after Python agent completions
  - **MCP metadata** — `database-query` server `detectedWhen` extended with `sqlite` and `sqlalchemy`

- **Code Generator** — Spec-driven code generation dashboard tab with 3-phase pipeline
  - Supports OpenAPI (JSON/YAML), AsyncAPI, TypeSpec, Protobuf, and BPMN spec formats
  - Deterministic code generation for 9 target languages/frameworks (TypeScript Express/Fastify/NestJS/Koa, Java Spring, Python FastAPI/Flask, Go Gin/Echo)
  - AI refinement phase using existing agents + dedicated `codegen-refinement` skill for naming, imports, error-handling adaptation
  - Convention scanner reads `.prettierrc`, `tsconfig.json`, ESLint config, and `package.json` to align generated code with project style
  - 5-step dashboard UI: Technology → Upload Spec → Configure → Preview → Generate
  - Drag-and-drop file upload with real-time spec validation
  - File browser with code preview and Accept All / Refine with Claude options
  - Backend: 8 REST endpoints with multer upload, Zod validation, rate limiting
  - New skill: `skills/codegen/codegen-refinement/SKILL.md`

---

## [1.1.0] - 2026-03-05

### Added

- **51 New Skills** covering AI, mobile, real-time, infrastructure, security, architecture, and production patterns
  - AI integration: `vector-databases`, `rag-patterns`, `etl-pipelines`
  - Mobile: `react-native`, `flutter`, `expo`
  - Real-time: `socket-io`, `sse`, `webrtc`
  - Infrastructure: `terraform`, `job-queues`, `cron-scheduling`, `api-gateway`, `health-checks`, `deployment-strategies`, `service-mesh`
  - Security: `rate-limiting`, `cryptography`, `audit-logging`, `gdpr`, `cors-security-headers`
  - Architecture: `ddd`, `event-sourcing-cqrs`, `multitenancy`
  - API design: `webhooks`, `pagination`, `grpc`
  - Testing: `load-testing`, `contract-testing`
  - Observability: `error-tracking`
  - Utilities: `pdf-generation`, `data-export`, `image-processing`, `charting`
  - Best practices: `resilience-patterns`, `caching-strategies`, `feature-flags`, `error-handling`
  - Other: `i18n`, `push-notifications`, `pwa`, `webauthn`, `stripe`
- **2 New Agents**
  - `mobile-expert` — React Native, Flutter, Expo, push notifications, payments
  - `cloud-expert` — AWS, Azure, GCP, Terraform, serverless, API gateway, service mesh
- **Comprehensive Agent-Skill Cross-Reference** — All 321 skills mapped to at least one agent, zero orphans, zero broken references. Extensive skill additions to 22 existing agents
- **Knowledge Base (Tier 1)** — 61 deep-dive documentation files across 13 technologies
  - Architecture: DDD (5 files), Event Sourcing/CQRS (5 files), Multitenancy (4 files)
  - AI: RAG Patterns (5 files), Vector Databases (5 files)
  - Security: Cryptography (5 files), GDPR (5 files)
  - Infrastructure: Terraform (5 files), Service Mesh (4 files)
  - Best Practices: Resilience Patterns (5 files), Caching Strategies (4 files)
  - Testing: Load Testing (5 files), Contract Testing (4 files)
- **Documentation MCP Server** — 3 new docs-index categories (architecture, ai, security) and updates to infrastructure, standards, testing indexes registering all 13 KB technologies
- **Messaging Integration Testing Skills** - Three new testing skills for message broker integration testing
  - `messaging-testing-kafka`, `messaging-testing-rabbitmq`, `messaging-testing` with quick-ref guides
  - Updated `testcontainers`, `spring-kafka`, and `spring-amqp` skills with test examples
- **Smoke Test Agent** - `smoke-test-expert` for post-implementation end-to-end verification with 7-phase pipeline and fix orchestration
- **New Component Discovery** - Surfaces agents/MCP servers added after initial installation with catalog snapshots
- **Angular/.NET Ecosystem** - `angular-expert` and `dotnet-expert` agents with 20+ new skills
- **Git Authentication Flow** - Dashboard Git panel detects auth errors and prompts `gh auth login`
- **Electron Performance** - Faster splash screen, lazy-loaded modules, NSIS installer

---

## [1.0.0] - 2026-02-06

### Initial Public Release

- **10 MCP Servers**: Documentation, Database Query, Docker Manager, API Tester, API Explorer, Log Analyzer, Performance Profiler, Code Quality, Security Scanner, Dashboard Bridge
- **34 Agents**: Core, Frontend, Backend, Testing, Database, Infrastructure, Messaging, Security experts (at release)
- **240+ Skills**: Framework-specific knowledge files with quick-reference guides (at release)
- **Web Dashboard**: React + TypeScript + Vite + TailwindCSS + Zustand frontend with Express TypeScript backend
- **Electron Desktop App**: Native desktop app with auto-updater and splash screen
- **Orchestrator**: WebSocket-based multi-agent task execution from dashboard
- **Code Review**: AI-powered code review with scope selection and multi-agent support
- **Git Integration**: Full Git operations panel with staging, commits, branches, and diff viewer
- **Templates**: Project scaffolding for React, Next.js, Spring Boot, Express, FastAPI, and more
- **Custom Agents**: Create and manage custom agents from the dashboard
- **Upgrade System**: Feature registry with upgrade detection and conflict resolution
- **Analytics**: Track knowledge base usage and agent performance

### Technical Stack

- **Frontend**: React 19, TypeScript, Vite, TailwindCSS, Zustand
- **Backend**: Express 5, TypeScript, Zod validation
- **Desktop**: Electron with auto-updates
- **MCP Servers**: TypeScript, npm workspaces
- **Knowledge Base**: Git-based on-demand fetching for 137 technologies

---

## Summary

| Version | MCP Servers | Agents | Skills | KB Files | Tools |
|---------|-------------|--------|--------|----------|-------|
| 1.1.1   | 10          | 47     | 337+   | 76+      | 79    |
| 1.1.0   | 10          | 41     | 321    | 61       | 79    |
| 1.0.0   | 10          | 34     | 240+   | —        | 79    |
