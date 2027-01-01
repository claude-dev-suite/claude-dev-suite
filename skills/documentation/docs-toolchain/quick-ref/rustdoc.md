# rustdoc — Rust API Documentation

> Reference for the `documentation/docs-toolchain` skill — loaded on demand from SKILL.md.

## rustdoc — Rust API Documentation

```rust
//! Crate-level docs go here.
//!
//! # Examples
//!
//! ```
//! let wallet = bhodl::Wallet::new("abandon abandon ...");
//! ```

/// Creates a new wallet from a BIP39 mnemonic.
///
/// # Arguments
/// * `mnemonic` - The BIP39 seed phrase (12 or 24 words)
///
/// # Errors
/// Returns [`WalletError::InvalidMnemonic`] if the mnemonic is malformed.
///
/// # Example
/// ```
/// use bhodl::Wallet;
/// let wallet = Wallet::new("abandon abandon abandon ...")?;
/// # Ok::<(), bhodl::WalletError>(())
/// ```
pub fn new(mnemonic: &str) -> Result<Wallet, WalletError> {
    // ...
}
```

### Build

```bash
cargo doc                     # build docs for current crate
cargo doc --open              # build and open in browser
cargo doc --no-deps           # only your crate, not deps
cargo doc --workspace         # all workspace crates
cargo doc --document-private-items
```

Output in `target/doc/<crate_name>/`.

### Doc Tests

Code blocks in `///` comments are run as tests:

```bash
cargo test --doc
```

Catches docs that drift out of sync with code. Use `# ` prefix to hide setup lines.

### Cargo.toml Metadata

```toml
[package]
name = "bhodl"
version = "0.1.0"
authors = ["BHODL Team"]
description = "Self-custodial Bitcoin wallet"
documentation = "https://docs.rs/bhodl"
repository = "https://github.com/bhodl/bhodl"
keywords = ["bitcoin", "wallet", "lightning"]
categories = ["cryptography"]

[package.metadata.docs.rs]
all-features = true
rustdoc-args = ["--cfg", "docsrs"]
```

For docs.rs publishing: ensure `Cargo.toml` metadata is rich. The site auto-builds on each crates.io release.

### Publish to docs.rs

```bash
cargo publish                 # auto-triggers docs.rs build
```

For private projects: host rustdoc output on GitHub Pages.
