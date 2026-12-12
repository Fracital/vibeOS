//! vibe-mc-net: the Minecraft network layer over vibe-mc-core's 1.12.2 world. Java Edition
//! clients from 1.8 to 1.12.2 play on it (version.rs, each connection translated to and from
//! the 1.12.2 model); Bedrock Edition clients find it and log in over RakNet (bedrock.rs) on the
//! same address.
//!
//! Threads: tokio runs the listeners, two tasks per Java connection (packet parsing and keep
//! alive on one, chunk encoding, compression and encryption on the other) and one task for every
//! Bedrock peer's RakNet state; the game thread runs the core `Game` at 20 Hz, and the core's
//! generator threads make chunks. TCP and WebSocket share one port; Bedrock takes UDP 19132.

pub mod auth;
pub mod bedrock;
pub mod chunk;
pub mod net;
pub mod proto;
pub mod raknet;
pub mod remap;
pub mod session;
pub mod version;
pub mod vlan;
