//! vibe-mc-core: Minecraft 1.12.2 game logic with no protocol in it.
//!
//! A singleplayer client owns a `Game`, joins with a `LocalQueue` as its sink and calls it
//! directly: `game.world.load_chunk(x, z)`, `game.break_block(id, pos)`, `game.tick()`. Chunks
//! come back as shared snapshots, never serialized. vibe-mc-net puts the same `Game` behind the
//! network for multiplayer. The crate has no dependencies and builds for wasm32, where chunk
//! generation runs inline on the Worker that calls `tick`.

pub mod game;
pub mod generate;
pub mod types;
pub mod world;

#[cfg(feature = "ffi")]
pub mod ffi;

pub use game::{ChatMessage, Game, GameConfig, Input, LocalQueue, Output, PlayerSink};
pub use generate::Generator;
pub use types::{BlockPos, GameMode, Slot};
pub use world::{ChunkSnapshot, World};
