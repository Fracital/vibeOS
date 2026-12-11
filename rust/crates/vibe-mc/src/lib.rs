//! vibe-mc: a Minecraft Java Edition 1.12.2 (protocol 340) server for vibeOS.
//!
//! Threads: tokio runs the listener and two tasks per connection (packet parsing on one,
//! compression and encryption on the other), the game thread runs the 20 Hz tick, and a pool of
//! generator threads makes and encodes chunks. TCP and WebSocket share one port.

pub mod auth;
pub mod game;
pub mod net;
pub mod proto;
pub mod world;
