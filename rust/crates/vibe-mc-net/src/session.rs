//! Puts a vibe-mc-core `Game` behind the network: each remote player gets a `NetSink` that turns
//! the core's `Output` events into packets of the player's protocol version, and the game thread
//! applies their inputs and ticks at 20 Hz. A singleplayer game opens to multiplayer by handing its `Game` to `run`.

use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

use serde_json::json;
use vibe_mc_core::{ChatMessage, Game, GameMode, Input, Output, PlayerSink, Slot};

use crate::net::{Out, OutTx, Shared};
use crate::proto::{Packet, put_varint};
use crate::remap;
use crate::version::Version;

const TICK: Duration = Duration::from_millis(50);

/// What connections tell the game thread. `conn` is the connection's own id.
pub enum Event {
	Join { conn: u64, name: String, uuid: u128, properties: Vec<(String, String, Option<String>)>, sink: Box<dyn PlayerSink> },
	Input { conn: u64, input: Input },
	Leave { conn: u64 },
	/// runs on the game thread with the game itself: how the host of a world opened to
	/// multiplayer keeps calling the core directly (its own player joins with a LocalQueue)
	Call(Box<dyn FnOnce(&mut Game) + Send>),
}

pub struct NetSink {
	out: OutTx,
	v: &'static Version,
	/// the last teleport sent to a 1.8 client, which has no Teleport Confirm: the reader confirms
	/// it when the client echoes the position (net.rs)
	teleport: Arc<Mutex<Option<PendingTeleport>>>,
}

/// A teleport a 1.8 client has not echoed yet.
#[derive(Clone, Copy, Debug)]
pub struct PendingTeleport {
	pub id: i32,
	pub x: f64,
	pub y: f64,
	pub z: f64,
}

impl NetSink {
	pub fn new(out: OutTx, v: &'static Version, teleport: Arc<Mutex<Option<PendingTeleport>>>) -> Self {
		NetSink { out, v, teleport }
	}

	fn packet(&self, p: Packet) {
		let _ = self.out.send(Out::Packet(p.build()));
	}

	fn slot(&self, p: Packet, s: Slot) -> Packet {
		p.slot(remap::item(s, self.v.item_level()))
	}

	fn block(&self, state: u16) -> u16 {
		remap::block(state, self.v.chunk.block_level())
	}

	/// Entity position: doubles from 1.9 on, 1.8 sends fixed point in 1/32 of a block.
	fn xyz(&self, p: Packet, x: f64, y: f64, z: f64) -> Packet {
		if self.v.is_1_8() {
			return p.i32((x * 32.0).floor() as i32).i32((y * 32.0).floor() as i32).i32((z * 32.0).floor() as i32);
		}
		p.f64(x).f64(y).f64(z)
	}

	/// Entity metadata with only index 0 (status flags, a byte): 0x02 is crouching. 1.8 packs the
	/// type into the key byte and ends the list with 0x7F; 1.9 on has the type as its own field
	/// and ends with 0xFF.
	fn sneak_meta(&self, p: Packet, sneaking: bool) -> Packet {
		let flags = if sneaking { 0x02 } else { 0 };
		if self.v.is_1_8() {
			return p.bytes(&[0x00, flags, 0x7F]);
		}
		p.bytes(&[0, 0, flags, 0xFF])
	}
}

fn abilities(id: i32, mode: GameMode) -> Packet {
	// invulnerable, may fly and breaks blocks instantly in creative
	let flags = if mode == GameMode::Creative { 0x01 | 0x04 | 0x08 } else { 0 };
	Packet::new(id).u8(flags).f32(0.05).f32(0.1)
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
		let cb = self.v.cb;
		match ev {
			Output::Join { eid, mode, level_type, max_players, spawn } => {
				let mut brand = Vec::new();
				put_varint(&mut brand, 7);
				brand.extend_from_slice(b"vibe-mc");
				let p = Packet::new(cb.join_game).i32(eid).u8(mode as u8);
				let p = if self.v.int_dimension() { p.i32(0) } else { p.i8(0) };
				self.packet(p.u8(1).u8(max_players.min(255) as u8).string(level_type).bool(false));
				self.packet(Packet::new(cb.plugin_message).string("MC|Brand").bytes(&brand));
				self.packet(Packet::new(cb.difficulty).u8(1));
				self.packet(Packet::new(cb.spawn_position).pos(spawn));
			}
			Output::Abilities(mode) => self.packet(abilities(cb.abilities, mode)),
			Output::HeldSlot(s) => self.packet(Packet::new(cb.held_item).u8(s)),
			Output::Time { world_age, time_of_day } => self.packet(Packet::new(cb.time).i64(world_age).i64(time_of_day)),
			Output::Inventory { slots, cursor } => {
				// 1.8 has no off hand slot, so its player window is 45 slots
				let n = if self.v.has_offhand() { 46 } else { 45 };
				let mut p = Packet::new(cb.window_items).u8(0).i16(n as i16);
				for s in slots.iter().take(n) {
					p = self.slot(p, *s);
				}
				self.packet(p);
				let p = Packet::new(cb.set_slot).i8(-1).i16(-1);
				self.packet(self.slot(p, cursor));
			}
			Output::SetSlot { slot, item } => {
				if slot == 45 && !self.v.has_offhand() {
					return;
				}
				let p = Packet::new(cb.set_slot).i8(0).i16(slot);
				self.packet(self.slot(p, item));
			}
			Output::Health { health, food, saturation } => self.packet(Packet::new(cb.health).f32(health).varint(food).f32(saturation)),
			Output::PlayerInfoAdd { uuid, name, properties, mode } => {
				let mut p = Packet::new(cb.player_list).varint(0).varint(1).uuid(uuid).string(&name).varint(properties.len() as i32);
				for (n, v, sig) in &properties {
					p = p.string(n).string(v).bool(sig.is_some());
					if let Some(s) = sig {
						p = p.string(s);
					}
				}
				self.packet(p.varint(mode as i32).varint(0).bool(false));
			}
			Output::PlayerInfoMode { uuid, mode } => self.packet(Packet::new(cb.player_list).varint(1).varint(1).uuid(uuid).varint(mode as i32)),
			Output::PlayerInfoRemove(uuid) => self.packet(Packet::new(cb.player_list).varint(4).varint(1).uuid(uuid)),
			Output::SpawnPlayer { eid, uuid, x, y, z, yaw, pitch, sneaking } => {
				let p = self.xyz(Packet::new(cb.spawn_player).varint(eid).uuid(uuid), x, y, z).angle(yaw).angle(pitch);
				// 1.8 sends the held item id; 0 is an empty hand
				let p = if self.v.is_1_8() { p.i16(0) } else { p };
				self.packet(self.sneak_meta(p, sneaking));
			}
			Output::EntityTeleport { eid, x, y, z, yaw, pitch, on_ground } => {
				self.packet(self.xyz(Packet::new(cb.entity_teleport).varint(eid), x, y, z).angle(yaw).angle(pitch).bool(on_ground))
			}
			Output::HeadLook { eid, yaw } => self.packet(Packet::new(cb.head_look).varint(eid).angle(yaw)),
			Output::EntitySneak { eid, sneaking } => self.packet(self.sneak_meta(Packet::new(cb.metadata).varint(eid), sneaking)),
			Output::Animation { eid, offhand } => {
				// 3 swings the off hand, which 1.8 does not have
				let anim = if offhand && self.v.has_offhand() { 3 } else { 0 };
				self.packet(Packet::new(cb.animation).varint(eid).u8(anim))
			}
			Output::DestroyEntities(ids) => {
				let mut p = Packet::new(cb.destroy_entities).varint(ids.len() as i32);
				for id in ids {
					p = p.varint(id);
				}
				self.packet(p);
			}
			Output::Teleport { x, y, z, yaw, pitch, id } => {
				let p = Packet::new(cb.position).f64(x).f64(y).f64(z).f32(yaw).f32(pitch).u8(0);
				if self.v.has_offhand() {
					self.packet(p.varint(id));
				} else {
					*self.teleport.lock().unwrap() = Some(PendingTeleport { id, x, y, z });
					self.packet(p);
				}
			}
			// encoded by the connection's writer task, once per snapshot and format across all players
			Output::ChunkLoad(s) => {
				let _ = self.out.send(Out::Chunk(s));
			}
			Output::ChunkUnload(x, z) => match cb.unload_chunk {
				Some(id) => self.packet(Packet::new(id).i32(x).i32(z)),
				// 1.8: a full chunk with no sections unloads it
				None => self.packet(Packet::new(cb.chunk_data).i32(x).i32(z).bool(true).u16(0).varint(0)),
			},
			Output::BlockChange { pos, state } => self.packet(Packet::new(cb.block_change).pos(pos).varint(self.block(state) as i32)),
			Output::BlockBreakEffect { pos, state } => {
				// effect 2001 takes the block id with the metadata in bits 12 and up
				let state = self.block(state);
				self.packet(Packet::new(cb.effect).i32(2001).pos(pos).i32(((state >> 4) | ((state & 15) << 12)) as i32).bool(false))
			}
			Output::Chat(m) => {
				let (j, position) = chat_json(&m);
				self.packet(Packet::new(cb.chat).chat(&j).u8(position));
			}
			Output::GameModeChanged(mode) => self.packet(Packet::new(cb.game_state).u8(3).f32(mode as i32 as f32)),
			Output::ConfirmTransaction { window, action, accepted } => self.packet(Packet::new(cb.confirm_transaction).u8(window).i16(action).bool(accepted)),
			Output::Disconnect(why) => {
				self.packet(Packet::new(cb.disconnect).chat(&json!({ "text": why })));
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
			Ok(Event::Join { conn, name, uuid, properties, sink }) => {
				let id = game.join(name, uuid, properties, sink);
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
