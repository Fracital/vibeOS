//! vibe-mc-net: the Minecraft network layer over vibe-mc-core's 1.12.2 world. Java Edition
//! clients from 1.8 to 1.12.2 (version.rs, hand-written tables) and 1.16.5 to 1.21.11 (modern.rs,
//! tables generated from minecraft-data and read by protodef.rs) and Bedrock 1.26.60 clients
//! (bedrock.rs, bedrock_play.rs over RakNet) play in it together on one address.
//!
//! Threads: tokio runs the listeners, two tasks per Java connection (packet parsing and keep
//! alive on one, chunk encoding, compression and encryption on the other) and one task for every
//! Bedrock peer's RakNet state; the game thread runs the core `Game` at 20 Hz, and the core's
//! generator threads make chunks. TCP and WebSocket share one port; Bedrock takes UDP 19132.

pub mod auth;
pub mod bedrock;
pub mod bedrock_play;
pub mod chunk;
pub mod mcdata;
pub mod modern;
pub mod nbt;
pub mod net;
pub mod proto;
pub mod protodef;
pub mod raknet;
pub mod remap;
pub mod session;
pub mod version;
pub mod vlan;
