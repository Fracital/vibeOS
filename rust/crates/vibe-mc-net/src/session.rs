//! Puts a vibe-mc-core `Game` behind the network: each remote player gets a `NetSink` that turns
//! the core's `Output` events into 1.12.2 packets, and the game thread applies their inputs and
//! ticks at 20 Hz. A singleplayer game opens to multiplayer by handing its `Game` to `run`.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::json;
use vibe_mc_core::{ChatMessage, Game, GameMode, Input, Output, PlayerSink};

use crate::net::{Out, OutTx, Shared};
use crate::proto::{Packet, put_varint};

const TICK: Duration = Duration::from_millis(50);

/// What connections tell the game thread. `conn` is the connection's own id.
pub enum Event {
	Join { conn: u64, name: String, uuid: u128, properties: Vec<(String, String, Option<String>)>, out: OutTx },
	Input { conn: u64, input: Input },
	Leave { conn: u64 },
	/// runs on the game thread with the game itself: how the host of a world opened to
	/// multiplayer keeps calling the core directly (its own player joins with a LocalQueue)
	Call(Box<dyn FnOnce(&mut Game) + Send>),
}

pub struct NetSink {
	out: OutTx,
}

impl NetSink {
	fn packet(&self, p: Packet) {
		let _ = self.out.send(Out::Packet(p.build()));
	}
}

fn abilities(mode: GameMode) -> Packet {
	// invulnerable, may fly and breaks blocks instantly in creative
	let flags = if mode == GameMode::Creative { 0x01 | 0x04 | 0x08 } else { 0 };
	Packet::new(0x2C).u8(flags).f32(0.05).f32(0.1)
}

/// Entity metadata with only index 0 (status flags, a byte): 0x02 is crouching.
fn sneak_meta(sneaking: bool) -> [u8; 4] {
	[0, 0, if sneaking { 0x02 } else { 0 }, 0xFF]
}

pub fn chat_json(m: &ChatMessage) -> (serde_json::Value, u8) {
	match m {
		ChatMessage::Text { from, text } => (json!({ "translate": "chat.type.text", "with": [from, text] }), 0),
		ChatMessage::Joined(n) => (json!({ "translate": "multiplayer.player.joined", "with": [n], "color": "yellow" }), 0),
		ChatMessage::Left(n) => (json!({ "translate": "multiplayer.player.left", "with": [n], "color": "yellow" }), 0),
		ChatMessage::System(s) => (json!({ "text": s }), 1),
	}
}

impl PlayerSink for NetSink {
	fn send(&mut self, ev: Output) {
		match ev {
			Output::Join { eid, mode, level_type, max_players, spawn } => {
				let mut brand = Vec::new();
				put_varint(&mut brand, 7);
				brand.extend_from_slice(b"vibe-mc");
				self.packet(Packet::new(0x23).i32(eid).u8(mode as u8).i32(0).u8(1).u8(max_players.min(255) as u8).string(level_type).bool(false));
				self.packet(Packet::new(0x18).string("MC|Brand").bytes(&brand));
				self.packet(Packet::new(0x0D).u8(1));
				self.packet(Packet::new(0x46).pos(spawn));
			}
			Output::Abilities(mode) => self.packet(abilities(mode)),
			Output::HeldSlot(s) => self.packet(Packet::new(0x3A).u8(s)),
			Output::Time { world_age, time_of_day } => self.packet(Packet::new(0x47).i64(world_age).i64(time_of_day)),
			Output::Inventory { slots, cursor } => {
				let mut p = Packet::new(0x14).u8(0).i16(46);
				for s in slots.iter() {
					p = p.slot(*s);
				}
				self.packet(p);
				self.packet(Packet::new(0x16).i8(-1).i16(-1).slot(cursor));
			}
			Output::SetSlot { slot, item } => self.packet(Packet::new(0x16).i8(0).i16(slot).slot(item)),
			Output::Health { health, food, saturation } => self.packet(Packet::new(0x41).f32(health).varint(food).f32(saturation)),
			Output::PlayerInfoAdd { uuid, name, properties, mode } => {
				let mut p = Packet::new(0x2E).varint(0).varint(1).uuid(uuid).string(&name).varint(properties.len() as i32);
				for (n, v, sig) in &properties {
					p = p.string(n).string(v).bool(sig.is_some());
					if let Some(s) = sig {
						p = p.string(s);
					}
				}
				self.packet(p.varint(mode as i32).varint(0).bool(false));
			}
			Output::PlayerInfoMode { uuid, mode } => self.packet(Packet::new(0x2E).varint(1).varint(1).uuid(uuid).varint(mode as i32)),
			Output::PlayerInfoRemove(uuid) => self.packet(Packet::new(0x2E).varint(4).varint(1).uuid(uuid)),
			Output::SpawnPlayer { eid, uuid, x, y, z, yaw, pitch, sneaking } => {
				self.packet(Packet::new(0x05).varint(eid).uuid(uuid).f64(x).f64(y).f64(z).angle(yaw).angle(pitch).bytes(&sneak_meta(sneaking)))
			}
			Output::EntityTeleport { eid, x, y, z, yaw, pitch, on_ground } => {
				self.packet(Packet::new(0x4C).varint(eid).f64(x).f64(y).f64(z).angle(yaw).angle(pitch).bool(on_ground))
			}
			Output::HeadLook { eid, yaw } => self.packet(Packet::new(0x36).varint(eid).angle(yaw)),
			Output::EntitySneak { eid, sneaking } => self.packet(Packet::new(0x3C).varint(eid).bytes(&sneak_meta(sneaking))),
			Output::Animation { eid, offhand } => self.packet(Packet::new(0x06).varint(eid).u8(if offhand { 3 } else { 0 })),
			Output::DestroyEntities(ids) => {
				let mut p = Packet::new(0x32).varint(ids.len() as i32);
				for id in ids {
					p = p.varint(id);
				}
				self.packet(p);
			}
			Output::Teleport { x, y, z, yaw, pitch, id } => self.packet(Packet::new(0x2F).f64(x).f64(y).f64(z).f32(yaw).f32(pitch).u8(0).varint(id)),
			// encoded by the connection's writer task, once per snapshot across all players
			Output::ChunkLoad(s) => {
				let _ = self.out.send(Out::Chunk(s));
			}
			Output::ChunkUnload(x, z) => self.packet(Packet::new(0x1D).i32(x).i32(z)),
			Output::BlockChange { pos, state } => self.packet(Packet::new(0x0B).pos(pos).varint(state as i32)),
			Output::BlockBreakEffect { pos, state } => {
				// effect 2001 takes the block id with the metadata in bits 12 and up
				self.packet(Packet::new(0x21).i32(2001).pos(pos).i32(((state >> 4) | ((state & 15) << 12)) as i32).bool(false))
			}
			Output::Chat(m) => {
				let (j, position) = chat_json(&m);
				self.packet(Packet::new(0x0F).chat(&j).u8(position));
			}
			Output::GameModeChanged(mode) => self.packet(Packet::new(0x1E).u8(3).f32(mode as i32 as f32)),
			Output::ConfirmTransaction { window, action, accepted } => self.packet(Packet::new(0x11).u8(window).i16(action).bool(accepted)),
			Output::Disconnect(why) => {
				self.packet(Packet::new(0x1A).chat(&json!({ "text": why })));
				let _ = self.out.send(Out::Close);
			}
		}
	}
}

fn update_status(shared: &Shared, game: &Game) {
	shared.online.store(game.player_count(), Ordering::Relaxed);
	*shared.sample.lock().unwrap() = game.player_list();
}

/// Runs `game` for network players until every event sender is gone.
pub fn run(mut game: Game, shared: Arc<Shared>, events: mpsc::Receiver<Event>) {
	let mut conns: HashMap<u64, i32> = HashMap::new();
	let mut next = Instant::now() + TICK;
	loop {
		let now = Instant::now();
		if now >= next {
			game.tick();
			next += TICK;
			if Instant::now() > next + TICK * 20 {
				// more than a second behind: skip ahead instead of running a burst of ticks
				next = Instant::now() + TICK;
			}
			continue;
		}
		match events.recv_timeout(next - now) {
			Ok(Event::Join { conn, name, uuid, properties, out }) => {
				let id = game.join(name, uuid, properties, Box::new(NetSink { out }));
				conns.insert(conn, id);
				update_status(&shared, &game);
			}
			Ok(Event::Input { conn, input }) => {
				if let Some(&id) = conns.get(&conn) {
					if let Input::Chat(m) = &input {
						if !m.starts_with('/') {
							eprintln!("vibe-mc: chat from entity {id}: {m}");
						}
					}
					game.input(id, input);
				}
			}
			Ok(Event::Leave { conn }) => {
				if let Some(id) = conns.remove(&conn) {
					game.leave(id);
					update_status(&shared, &game);
				}
			}
			Ok(Event::Call(f)) => {
				f(&mut game);
				update_status(&shared, &game);
			}
			Err(mpsc::RecvTimeoutError::Timeout) => {}
			Err(mpsc::RecvTimeoutError::Disconnected) => return,
		}
	}
}
