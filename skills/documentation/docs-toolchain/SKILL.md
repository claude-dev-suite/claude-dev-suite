---
name: docs-toolchain
description: |
  Documentation toolchain for multi-language projects: mdBook (Markdown books with
  Rust ecosystem support — used by Bitcoin Core, Rust Book), rustdoc (Rust API
  docs auto-gen), Dokka (Kotlin API docs, JVM + KMP + multiplatform sections),
  Showkase (Compose component browser). Covers single-source-of-truth setup, CI
  publication to GitHub Pages, cross-linking between API docs and prose books,
  versioning strategies for releases.

  USE WHEN: user mentions "mdBook", "Dokka", "rustdoc", "Showkase",
  "API documentation", "documentation site", "GitHub Pages docs",
  "docs.rs", "docs publishing", "Kotlin API docs"

  DO NOT USE FOR: Code-level inline docs syntax (KDoc, rustdoc comments) - that's part of language skills
  DO NOT USE FOR: README authoring - generic markdown
  DO NOT USE FOR: Sphinx (Python) - separate Python docs skill
  DO NOT USE FOR: TypeDoc (TS) - already in `documentation` (typedoc-specific)
allowed-tools: Read, Grep, Glob, Write, Edit
---
# Documentation Toolchain (mdBook + Dokka + rustdoc)

> **Deep Knowledge**: Use `mcp__documentation__fetch_docs` with technology: `mdbook`, `dokka`, or `rustdoc`.

## Reference Files

Detailed reference material lives in sibling files — read only when the task needs it:

- [quick-ref/mdbook.md](quick-ref/mdbook.md) — mdBook install, config, SUMMARY.md, build/serve, custom CSS/JS; read when working on prose docs.
- [quick-ref/rustdoc.md](quick-ref/rustdoc.md) — rustdoc build, doc tests, Cargo.toml metadata, docs.rs publishing; read when documenting Rust APIs.
- [quick-ref/dokka.md](quick-ref/dokka.md) — Dokka setup, KDoc syntax, build, multiplatform source sets, publishing; read when documenting Kotlin APIs.

## Tool Selection

| Tool | Best for | Output |
|---|---|---|
| **mdBook** | Long-form prose docs (book/handbook style) | Static HTML site, searchable |
| **rustdoc** | Rust API reference (auto-generated from `///` comments) | docs.rs-style HTML |
| **Dokka** | Kotlin/JVM/KMP API reference | HTML or Markdown |
| **Showkase** | Compose UI component browser (interactive previews) | Embedded in app or live site |

For BHODL-style multi-language project (Rust core + Kotlin/Swift mobile + Compose UI), use **all four** — each auto-targets its language.

## Showkase — Compose Component Browser

Auto-discovers `@Preview` composables and renders them in a browsable UI (in-app or static site).

```kotlin
// build.gradle.kts
implementation("com.airbnb.android:showkase:1.0.4")
ksp("com.airbnb.android:showkase-processor:1.0.4")
```

```kotlin
@ShowkaseRoot
class MyShowkaseRootModule : ShowkaseRootModule

// Annotate composables for browser
@ShowkaseComposable(name = "WalletItem", group = "Wallet")
@Composable
fun WalletItemPreview() {
    BhodlTheme {
        WalletItem(testWallet())
    }
}
```

```kotlin
// In MainActivity (debug build only)
@Composable
fun ShowkaseEntry() {
    val context = LocalContext.current
    Button(onClick = {
        context.startActivity(Showkase.getBrowserIntent(context))
    }) { Text("Component browser") }
}
```

For static site export (in CI):

```kotlin
// Use showkase-screenshot-testing or manual export
```

Pair with **Paparazzi** for snapshots — see `testing/compose-snapshot`.

## Combining All Tools — Project Layout

```
bhodl/
├── docs/
│   ├── book.toml                                # mdBook config
│   └── src/
│       ├── SUMMARY.md
│       ├── user/...
│       ├── arch/...
│       └── reference/
│           ├── rust-api.md                       # links to rustdoc
│           └── kotlin-api.md                     # links to Dokka
├── crates/
│   └── bhodl-core/
│       ├── Cargo.toml
│       └── src/                                  # rustdoc auto-generated
├── shared/                                       # KMP module (Dokka auto-generated)
│   └── src/
└── .github/workflows/
    └── docs.yml                                  # publish all to GitHub Pages
```

## Single Site Deployment

Combine all outputs into one site:

```
docs-site/
├── /                                            # mdBook output
├── /api/rust/                                    # cargo doc output
├── /api/kotlin/                                  # Dokka multiModule output
└── /components/                                  # Showkase static export
```

Cross-link from book chapters to API docs:

```markdown
For details see the [`Wallet` Rust API](api/rust/bhodl/struct.Wallet.html)
or the [Kotlin API](api/kotlin/-shared/com.bhodl/-wallet/).
```

## CI Publication — GitHub Pages

```yaml
# .github/workflows/docs.yml
name: Publish docs

on:
  push:
    branches: [main]
  release:
    types: [published]

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: dtolnay/rust-toolchain@stable
      - uses: actions/setup-java@v4
        with: { java-version: '17', distribution: 'temurin' }
      - uses: gradle/actions/setup-gradle@v4

      - name: Install mdBook
        run: cargo binstall -y mdbook mdbook-mermaid mdbook-toc mdbook-linkcheck

      - name: Build mdBook
        run: cd docs && mdbook build

      - name: Build rustdoc
        run: cargo doc --workspace --no-deps --all-features
        env:
          RUSTDOCFLAGS: "-D warnings"

      - name: Build Dokka
        run: ./gradlew dokkaHtmlMultiModule

      - name: Combine output
        run: |
          mkdir -p public
          cp -r docs/book/* public/
          mkdir -p public/api/rust
          cp -r target/doc/* public/api/rust/
          mkdir -p public/api/kotlin
          cp -r docs/api/* public/api/kotlin/

      - name: Deploy to GitHub Pages
        uses: peaceiris/actions-gh-pages@v4
        with:
          github_token: ${{ secrets.GITHUB_TOKEN }}
          publish_dir: ./public
          cname: docs.bhodl.app
```

## Versioning Strategy

For each release, archive docs:

```
/                            # latest stable
/v0.1.0/                      # historical
/v0.2.0/
/dev/                         # rolling main branch
```

Use `mike` (mkdocs versioning) or roll-your-own with workflow that copies to versioned subdir.

For Rust: docs.rs handles this automatically per crate version.

For Kotlin: Dokka's `moduleVersion` parameter sets version label; archive output dirs.

## Custom Branding

mdBook theme override:

```
docs/theme/
├── index.hbs                 # custom HTML template
├── bhodl.css                 # custom CSS
└── favicon.svg
```

```toml
[output.html]
theme = "theme"
preferred-dark-theme = "ayu"
additional-css = ["theme/bhodl.css"]
```

## Inline Doc Linting

For consistent doc style, integrate with linters:

```toml
# Cargo.toml
[lints.rust]
missing_docs = "warn"

[lints.rustdoc]
broken_intra_doc_links = "deny"
private_doc_tests = "warn"
```

```kotlin
// detekt.yml
documentation:
  CommentOverPrivateFunction: { active: true }
  EndOfSentenceFormat: { active: true }
  UndocumentedPublicClass: { active: true, searchInNestedClass: true }
  UndocumentedPublicFunction: { active: true }
  UndocumentedPublicProperty: { active: true }
```

## Anti-Patterns

| Anti-pattern | Why it's bad | Correct approach |
|---|---|---|
| Manual `docs/api/` HTML files | Drift with code | Auto-generate from comments |
| `pub fn foo() -> u32` with no docs | Silent acceptance | Enable `missing_docs` lint |
| Code blocks in docs that don't compile | Outdated examples | Use `cargo test --doc` and Dokka samples |
| Mixing language tutorials in API docs | Confusing | mdBook for prose, rustdoc/Dokka for API |
| One huge `README.md` for everything | Unsearchable | Split into mdBook chapters |
| No search in docs site | Hard to navigate | Enable `[output.html.search] enable = true` |
| Hardcoded version in docs | Goes stale | Use template substitution via mdBook preprocessors |
| Skipping linkcheck | Dead links accumulate | `mdbook-linkcheck` in CI |
| Hosting docs but no `cname` | URL changes | Set custom domain |
| No `edit on GitHub` link | Can't fix typos easily | Configure `edit-url-template` |
| API docs without examples | Hard to onboard | Always include `# Example` blocks |

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `mdbook serve` not refreshing | Plugin caching | Restart, check plugin output |
| `cargo doc` slow | Recompiling deps | Use `--no-deps` for dev |
| Dokka memory error | Large multimodule | Increase Gradle heap (`-Xmx4g`) |
| Doc links broken in rustdoc | Wrong syntax | Use `[Wallet]` for intra-doc, full URL for external |
| Showkase shows empty browser | KSP not running | Verify `ksp` config |
| Mermaid diagrams not rendering | Plugin not enabled | `[preprocessor.mermaid]` config + `cargo install mdbook-mermaid` |
| GitHub Pages 404 after deploy | `_config.yml` missing | Add `theme: jekyll-theme-cayman` or use `.nojekyll` to bypass Jekyll |
| Dokka multiplatform source sets missing | Wrong source set name | Match Gradle sourceSet name exactly |
| Custom CSS not loading | Path wrong | mdBook resolves relative to `book.toml` dir |
| `cargo doc` warns about broken intra-doc | Bad link syntax | Use `[Wallet]` or `[crate::Wallet]` |

## When NOT to Use This Skill

| Scenario | Use Instead |
|----------|-------------|
| Inline doc syntax | Language-specific (rustdoc / KDoc / TSDoc skills) |
| README authoring | Generic markdown |
| Sphinx (Python) | Python docs skill |
| TypeDoc (TypeScript) | `documentation/typedoc` |
| API design (OpenAPI) | `api-design/openapi` |
| Storybook (React/Vue) | Storybook docs |
