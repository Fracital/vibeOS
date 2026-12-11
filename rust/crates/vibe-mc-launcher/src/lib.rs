//! The vibeOS Minecraft launcher's backend: listing Mojang's versions, installing one into the
//! guest filesystem, building the launch arguments, offline names and Microsoft sign-in.
//!
//! Forked from RustLauncherMC/Launcher `crates/rlmc-core` 0.2.0 (commit e9e125a, MIT, see
//! LICENSE). Upstream installs Horizon and Cinnabar on a desktop with threads, ureq, the system
//! keyring and real files. Here every effect goes through [`host::Host`], which the browser
//! implements with `fetch`, the vibeOS VFS and `localStorage`, so the crate builds for
//! `wasm32-unknown-unknown` and runs on the page's event loop without threads.
//!
//! - [`mojang`]: the version manifest, library rules, downloads and installed versions.
//! - [`launch`]: classpath and game arguments for a version file.
//! - [`offline`]: offline-mode names and UUIDs (the default mode).
//! - [`microsoft`] and [`accounts`]: optional Microsoft sign-in for online-mode servers.
//! - [`skins`]: player heads, default skins and skins of signed-in players.
//! - [`servers`]: server addresses and `servers.dat`.
//! - [`settings`] and [`installations`]: the launcher's saved choices.

pub mod accounts;
pub mod checksum;
pub mod host;
pub mod installations;
pub mod launch;
pub mod microsoft;
pub mod mojang;
pub mod offline;
pub mod servers;
pub mod settings;
pub mod skins;

#[cfg(target_arch = "wasm32")]
mod wasm;

#[cfg(test)]
pub(crate) mod testing;

/// Where the game's files go unless the player picks another folder.
pub const DEFAULT_GAME_DIR: &str = "/home/user/.minecraft";
