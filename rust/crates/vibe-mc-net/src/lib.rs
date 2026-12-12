//! vibe-mc-net: the Minecraft 1.12.2 (protocol 340) network layer over vibe-mc-core.
//!
//! Threads: tokio runs the listener and two tasks per connection (packet parsing and keep alive
//! on one, chunk encoding, compression and encryption on the other), the game thread runs the
//! core `Game` at 20 Hz, and the core's generator threads make chunks. TCP and WebSocket share
//! one port.

pub mod auth;
pub mod chunk;
pub mod net;
pub mod proto;
pub mod remap;
pub mod session;
pub mod version;
pub mod vlan;
