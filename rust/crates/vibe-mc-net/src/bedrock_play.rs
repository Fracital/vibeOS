//! Bedrock Edition play on the 1.12.2 world: the client joins the same `Game` as Java players
//! through a `BedrockSink` that turns the game's output into Bedrock packets (protocol tables of
//! the current version, mcdata.rs), and its PlayerAuthInput, chat and block actions become the
//! game's input. Blocks are sent as state hashes (Start Game's block_network_ids_are_hashes), so
//! the client's own palette order does not matter.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use tokio::sync::mpsc::UnboundedSender;
use vibe_mc_core::{BlockPos, ChatMessage, ChunkSnapshot, GameMode, Input, Output, PlayerSink, Slot};

use crate::bedrock::PeerId;
use crate::mcdata::{self, BedrockData};
use crate::nbt::{Tag, put_uvar};
use crate::protodef::V;

/// Height of a player's eyes over its feet: Bedrock positions players by their eyes.
pub const EYE: f64 = 1.62;

/// What a sink on the game thread hands the Bedrock task for one peer.
pub enum ToPeer {
	/// encoded game packets, sent together in one batch
	Packets(Vec<Vec<u8>>),
	Chunk(Arc<ChunkSnapshot>),
	Close,
}

pub type PeerTx = UnboundedSender<(PeerId, ToPeer)>;

pub fn encode(name: &str, v: &V) -> Option<Vec<u8>> {
	match mcdata::bedrock().proto.encode("game", "both", name, v) {
		Ok(b) => Some(b),
		Err(e) => {
			eprintln!("vibe-mc: Bedrock {name}: {e}");
			None
		}
	}
}

fn vec3(x: f64, y: f64, z: f64) -> V {
	V::obj([("x", x.into()), ("y", y.into()), ("z", z.into())])
}

fn block_pos(p: BlockPos) -> V {
	V::obj([("x", p.x.into()), ("y", p.y.into()), ("z", p.z.into())])
}

fn item(d: &BedrockData, s: Slot) -> V {
	let extra = V::obj([("has_nbt", "false".into())]);
	match (s.is_empty(), d.item(s.id, s.damage)) {
		(false, Some((id, block))) => V::obj([("network_id", id.into()), ("count", (s.count as i64).into()), ("block_runtime_id", block.into()), ("extra", extra)]),
		_ => V::obj([("network_id", 0.into()), ("extra", extra)]),
	}
}

/// A blank 64 by 64 skin with the standard humanoid geometry, for players who have no Bedrock
/// skin (every Java player, and Bedrock players as seen by each other for now).
fn skin() -> V {
	let image = |w: i64, h: i64| V::obj([("width", w.into()), ("height", h.into()), ("data", V::B(vec![0x80; (w * h * 4) as usize]))]);
	V::obj([
		("skin_id", "vibe-mc.default".into()),
		("skin_data", image(64, 64)),
		("cape_data", image(0, 0)),
		("geometry_data", r#"{"geometry":{"default":"geometry.humanoid.custom"}}"#.into()),
		("geometry_data_version", "1.12.0".into()),
		("full_skin_id", "vibe-mc.default".into()),
		("arm_size", "wide".into()),
	])
}

fn player_record(uuid: u128, eid: i32, name: &str) -> V {
	V::obj([
		("type", "add".into()),
		("uuid", V::U128(uuid)),
		("entity_unique_id", eid.into()),
		("username", name.into()),
		("build_platform", 7.into()),
		("skin_data", skin()),
	])
}

/// The game's output for one Bedrock player, encoded for the current protocol.
pub struct BedrockSink {
	peer: PeerId,
	tx: PeerTx,
	d: &'static BedrockData,
	uuid: u128,
	name: String,
	eid: i32,
	names: HashMap<u128, String>,
	chunks: usize,
	spawned: bool,
	view: i32,
	motd: String,
	creative: Arc<AtomicBool>,
}

impl BedrockSink {
	pub fn new(peer: PeerId, tx: PeerTx, uuid: u128, name: String, view: i32, motd: String, creative: Arc<AtomicBool>) -> Self {
		BedrockSink { peer, tx, d: mcdata::bedrock(), uuid, name, eid: 0, names: HashMap::new(), chunks: 0, spawned: false, view, motd, creative }
	}

	fn push(&self, packets: Vec<Vec<u8>>) {
		if !packets.is_empty() {
			let _ = self.tx.send((self.peer, ToPeer::Packets(packets)));
		}
	}

	fn one(&self, name: &str, v: V) {
		self.push(encode(name, &v).into_iter().collect());
	}

	fn start_game(&mut self, eid: i32, mode: GameMode, spawn: BlockPos) {
		let gm = if mode == GameMode::Creative { "creative" } else { "survival" };
		let d = self.d;
		let sg = V::obj([
			("entity_id", eid.into()),
			("runtime_entity_id", eid.into()),
			("player_gamemode", gm.into()),
			("player_position", vec3(spawn.x as f64 + 0.5, spawn.y as f64 + EYE, spawn.z as f64 + 0.5)),
			("biome_name", "plains".into()),
			("dimension", "overworld".into()),
			// 2 is a flat world
			("generator", 2.into()),
			("world_gamemode", gm.into()),
			("difficulty", 1.into()),
			("spawn_position", block_pos(spawn)),
			("achievements_disabled", true.into()),
			("day_cycle_stop_time", (-1).into()),
			("is_multiplayer", true.into()),
			("broadcast_to_lan", true.into()),
			("xbox_live_broadcast_mode", 4.into()),
			("platform_broadcast_mode", 4.into()),
			("enable_commands", true.into()),
			("permission_level", "member".into()),
			("server_chunk_tick_range", 4.into()),
			("game_version", "*".into()),
			("limited_world_width", 16.into()),
			("limited_world_length", 16.into()),
			("level_id", "vibeos".into()),
			("world_name", self.motd.as_str().into()),
			("server_authoritative_block_breaking", true.into()),
			("multiplayer_correlation_id", "".into()),
			("engine", mcdata::BEDROCK_VERSION.into()),
			("property_data", Tag::Compound(Vec::new()).into()),
			("block_network_ids_are_hashes", true.into()),
		]);
		let items: Vec<V> = d
			.item_registry
			.iter()
			.map(|i| {
				V::obj([
					("name", i["name"].as_str().unwrap_or("").into()),
					("runtime_id", i["id"].as_i64().unwrap_or(0).into()),
					("component_based", i["componentBased"].as_bool().unwrap_or(false).into()),
					("version", i["version"].as_str().unwrap_or("none").into()),
					("nbt", i.get("nbt").and_then(Tag::from_json).unwrap_or(Tag::Compound(Vec::new())).into()),
				])
			})
			.collect();
		let biome = |name_index: i64, id: i64, temp: f64| {
			V::obj([("name_index", name_index.into()), ("biome_id", id.into()), ("temperature", temp.into()), ("downfall", 0.4.into()), ("depth", 0.1.into()), ("scale", 0.2.into()), ("map_water_colour", (-14_745_518).into()), ("rain", true.into())])
		};
		let entities = Tag::compound(vec![(
			"idlist",
			Tag::List(10, vec![Tag::compound(vec![("id", Tag::string("minecraft:player")), ("bid", Tag::string("")), ("rid", Tag::Int(63)), ("hasspawnegg", Tag::Byte(0)), ("summonable", Tag::Byte(0)), ("experimental", Tag::Byte(0))])]),
		)]);
		let packets = [
			encode("start_game", &sg),
			encode("item_registry", &V::obj([("itemstates", V::A(items))])),
			encode("biome_definition_list", &V::obj([("biome_definitions", V::A(vec![biome(0, 1, 0.8), biome(1, 16, 0.8)])), ("string_list", V::A(vec!["plains".into(), "beach".into()]))])),
			encode("available_entity_identifiers", &V::obj([("nbt", entities.into())])),
			encode("creative_content", &V::obj([])),
			encode("chunk_radius_update", &V::obj([("chunk_radius", self.view.into())])),
		];
		self.push(packets.into_iter().flatten().collect());
		// the player's own entry, so its own name and skin show
		self.one("player_list", V::obj([("records", V::A(vec![player_record(self.uuid, eid, &self.name)]))]));
	}

	fn publisher(&self, x: f64, y: f64, z: f64) {
		let at = BlockPos::new(x.floor() as i32, y.floor() as i32, z.floor() as i32);
		self.one("network_chunk_publisher_update", V::obj([("coordinates", block_pos(at)), ("radius", ((self.view.max(2) * 16) as i64).into())]));
	}
}

fn chat_text(m: &ChatMessage) -> String {
	match m {
		ChatMessage::Text { from, text } => format!("<{from}> {text}"),
		ChatMessage::Joined(n) => format!("\u{a7}e{n} joined the game"),
		ChatMessage::Left(n) => format!("\u{a7}e{n} left the game"),
		ChatMessage::System(s) => s.clone(),
	}
}

impl PlayerSink for BedrockSink {
	fn send(&mut self, ev: Output) {
		match ev {
			Output::Join { eid, mode, level_type: _, max_players: _, spawn } => {
				self.eid = eid;
				self.creative.store(mode == GameMode::Creative, Ordering::Relaxed);
				self.start_game(eid, mode, spawn);
			}
			Output::Time { time_of_day, .. } => self.one("set_time", V::obj([("time", time_of_day.into())])),
			Output::Inventory { slots, .. } => {
				// Bedrock's inventory is the hotbar (0 to 8) then the main inventory (9 to 35)
				let order = (36..45).chain(9..36);
				let items: Vec<V> = order.map(|i| item(self.d, slots[i])).collect();
				self.one("inventory_content", V::obj([("window_id", "inventory".into()), ("input", V::A(items)), ("container", V::obj([("container_id", 0.into())])), ("storage_item", item(self.d, Slot::EMPTY))]));
			}
			Output::PlayerInfoAdd { uuid, name, .. } => {
				self.names.insert(uuid, name);
			}
			Output::PlayerInfoRemove(uuid) => {
				self.names.remove(&uuid);
				self.one("player_list", V::obj([("records", V::A(vec![V::obj([("type", "remove".into()), ("uuid", V::U128(uuid))])]))]));
			}
			Output::SpawnPlayer { eid, uuid, x, y, z, yaw, pitch, .. } => {
				let name = self.names.get(&uuid).cloned().unwrap_or_else(|| format!("Player{eid}"));
				let list = encode("player_list", &V::obj([("records", V::A(vec![player_record(uuid, eid, &name)]))]));
				let add = encode(
					"add_player",
					&V::obj([
						("uuid", V::U128(uuid)),
						("username", name.as_str().into()),
						("runtime_id", eid.into()),
						("position", vec3(x, y + EYE, z)),
						("pitch", pitch.into()),
						("yaw", yaw.into()),
						("head_yaw", yaw.into()),
						("held_item", item(self.d, Slot::EMPTY)),
						("gamemode", "creative".into()),
						("unique_id", eid.into()),
						("permission_level", "member".into()),
					]),
				);
				self.push([list, add].into_iter().flatten().collect());
			}
			Output::EntityTeleport { eid, x, y, z, yaw, pitch, on_ground } => self.one(
				"move_player",
				V::obj([("runtime_id", eid.into()), ("position", vec3(x, y + EYE, z)), ("pitch", pitch.into()), ("yaw", yaw.into()), ("head_yaw", yaw.into()), ("mode", "normal".into()), ("on_ground", on_ground.into())]),
			),
			Output::Animation { eid, .. } => self.one("animate", V::obj([("action_id", "swing_arm".into()), ("runtime_entity_id", eid.into())])),
			Output::DestroyEntities(ids) => {
				let p: Vec<Vec<u8>> = ids.into_iter().filter_map(|id| encode("remove_entity", &V::obj([("entity_id_self", id.into())]))).collect();
				self.push(p);
			}
			Output::Teleport { x, y, z, yaw, pitch, .. } => {
				if self.spawned {
					self.one("move_player", V::obj([("runtime_id", self.eid.into()), ("position", vec3(x, y + EYE, z)), ("pitch", pitch.into()), ("yaw", yaw.into()), ("head_yaw", yaw.into()), ("mode", "teleport".into())]));
				}
				self.publisher(x, y, z);
			}
			Output::ChunkLoad(s) => {
				let _ = self.tx.send((self.peer, ToPeer::Chunk(s)));
				self.chunks += 1;
				// the client leaves the loading screen on Player Spawn, once the chunks under it are there
				if !self.spawned && self.chunks >= 9 {
					self.spawned = true;
					self.one("play_status", V::obj([("status", "player_spawn".into())]));
				}
			}
			Output::BlockChange { pos, state } => {
				self.one("update_block", V::obj([("position", block_pos(pos)), ("block_runtime_id", self.d.block(state).into()), ("flags", V::obj([("neighbors", true.into()), ("network", true.into())])), ("layer", 0.into())]))
			}
			Output::Chat(m) => self.one("text", V::obj([("type", "raw".into()), ("message", chat_text(&m).into())])),
			Output::GameModeChanged(mode) => {
				self.creative.store(mode == GameMode::Creative, Ordering::Relaxed);
				self.one("set_player_game_type", V::obj([("gamemode", (if mode == GameMode::Creative { "creative" } else { "survival" }).into())]));
			}
			Output::Disconnect(why) => {
				self.one("disconnect", V::obj([("message", why.into())]));
				let _ = self.tx.send((self.peer, ToPeer::Close));
			}
			_ => {}
		}
	}

	// Bedrock has no Teleport Confirm; its next PlayerAuthInput comes from the new position
	fn confirms_teleports(&self) -> bool {
		false
	}
}

/// The game input in one Bedrock packet, by its decoded name and fields. `last` keeps the last
/// position and look so a standing player's input every tick does not become a move every tick.
pub fn input(name: &str, v: &V, last: &mut Option<(f64, f64, f64, f32, f32)>, creative: bool) -> Vec<Input> {
	let f = |v: Option<&V>| v.and_then(V::f).unwrap_or(0.0);
	let at = |p: Option<&V>| BlockPos::new(f(p.and_then(|p| p.get("x"))) as i32, f(p.and_then(|p| p.get("y"))) as i32, f(p.and_then(|p| p.get("z"))) as i32);
	let mut out = Vec::new();
	match name {
		"player_auth_input" => {
			let (x, y, z) = (f(v.at("position/x")), f(v.at("position/y")) - EYE, f(v.at("position/z")));
			let (yaw, pitch) = (f(v.get("yaw")) as f32, f(v.get("pitch")) as f32);
			let now = (x, y, z, yaw, pitch);
			let moved = match last {
				Some(l) => (l.0 - x).abs() > 1e-3 || (l.1 - y).abs() > 1e-3 || (l.2 - z).abs() > 1e-3 || (l.3 - yaw).abs() > 0.1 || (l.4 - pitch).abs() > 0.1,
				None => true,
			};
			if moved {
				*last = Some(now);
				out.push(Input::MoveLook { x, y, z, yaw, pitch, on_ground: true });
			}
			if let Some(V::A(actions)) = v.get("block_action") {
				for a in actions {
					let p = at(a.get("position"));
					match a.get("action").and_then(V::s) {
						Some("start_break") | Some("creative_player_destroy_block") if creative => out.push(Input::Dig { status: 0, pos: p }),
						Some("predict_break") | Some("stop_break") | Some("crack_break") if !creative => out.push(Input::Dig { status: 2, pos: p }),
						Some("predict_break") if creative => out.push(Input::Dig { status: 0, pos: p }),
						_ => {}
					}
				}
			}
			if let Some(t) = v.get("transaction").and_then(|t| t.get("data")) {
				use_item(t, &at, creative, &mut out);
			}
		}
		"inventory_transaction" => {
			if let Some(t) = v.at("transaction/transaction_data") {
				use_item(t, &at, creative, &mut out);
			}
		}
		"text" => {
			if let Some(m) = v.get("message").and_then(V::s) {
				out.push(Input::Chat(m.chars().take(256).collect()));
			}
		}
		"command_request" => {
			if let Some(c) = v.get("command").and_then(V::s) {
				out.push(Input::Chat(format!("/{}", c.trim_start_matches('/'))));
			}
		}
		"mob_equipment" => {
			if let Some(s) = v.get("selected_slot").and_then(V::i).filter(|s| (0..9).contains(s)) {
				out.push(Input::HeldItem(s as i16));
			}
		}
		"animate" => {
			if v.get("action_id").and_then(V::s) == Some("swing_arm") {
				out.push(Input::Swing { offhand: false });
			}
		}
		"request_chunk_radius" => out.push(Input::ViewDistance(v.get("chunk_radius").and_then(V::i).unwrap_or(8) as i32)),
		_ => {}
	}
	out
}

fn use_item(t: &V, at: &dyn Fn(Option<&V>) -> BlockPos, creative: bool, out: &mut Vec<Input>) {
	let p = at(t.get("block_position"));
	match t.get("action_type").and_then(V::s) {
		Some("click_block") => out.push(Input::Place { pos: p, face: t.get("face").and_then(V::i).unwrap_or(1) as i32, offhand: false }),
		Some("break_block") => out.push(Input::Dig { status: if creative { 0 } else { 2 }, pos: p }),
		_ => {}
	}
}

/// Sub-chunks from y -64 to 319 in the overworld.
pub const SUB_CHUNKS: usize = 24;
/// Our y 0 is sub-chunk index 4 counted from the bottom.
const OFFSET: usize = 4;

fn zigzag(v: i32) -> u64 {
	((v << 1) ^ (v >> 31)) as u32 as u64
}

/// One block or biome storage in the network form: (bits << 1) | 1, little-endian words, the
/// palette size (none at 0 bits) and the palette, each as a ZigZag VarInt.
fn storage(out: &mut Vec<u8>, values: &[i32]) {
	let mut palette: Vec<i32> = Vec::new();
	let idx: Vec<u16> = values
		.iter()
		.map(|v| match palette.iter().position(|p| p == v) {
			Some(i) => i as u16,
			None => {
				palette.push(*v);
				(palette.len() - 1) as u16
			}
		})
		.collect();
	let bits = match palette.len() {
		1 => 0,
		2 => 1,
		3..=4 => 2,
		5..=8 => 3,
		9..=16 => 4,
		17..=32 => 5,
		33..=64 => 6,
		65..=256 => 8,
		_ => 16,
	};
	out.push((bits << 1) | 1);
	if bits > 0 {
		let per = 32 / bits as usize;
		let words = idx.len().div_ceil(per);
		let mut w = vec![0u32; words];
		for (i, &e) in idx.iter().enumerate() {
			w[i / per] |= (e as u32) << ((i % per) * bits as usize);
		}
		for x in w {
			out.extend_from_slice(&x.to_le_bytes());
		}
		put_uvar(out, zigzag(palette.len() as i32));
	}
	for p in palette {
		put_uvar(out, zigzag(p));
	}
}

/// Level Chunk for a snapshot: 24 sub-chunks (version 9, one storage each), a biome storage per
/// sub-chunk and no border blocks.
pub fn level_chunk(c: &ChunkSnapshot) -> Vec<u8> {
	let d = mcdata::bedrock();
	let air = d.block(0);
	let mut payload = Vec::with_capacity(16 * 1024);
	let mut states = vec![0i32; 4096];
	for sy in 0..SUB_CHUNKS {
		payload.push(9);
		payload.push(1);
		payload.push((sy as i32 - OFFSET as i32) as i8 as u8);
		match sy.checked_sub(OFFSET).filter(|i| *i < 16).and_then(|i| c.sections[i].as_ref()) {
			Some(s) => {
				// Bedrock orders a sub-chunk x, then z, then y
				for x in 0..16 {
					for z in 0..16 {
						for y in 0..16 {
							states[(x << 8) | (z << 4) | y] = d.block(s.blocks[(y << 8) | (z << 4) | x]);
						}
					}
				}
			}
			None => states.iter_mut().for_each(|v| *v = air),
		}
		storage(&mut payload, &states);
	}
	// Bedrock's numeric biome ids are the 1.12 ones; one biome per sub-chunk, the column at 0, 0
	for _ in 0..SUB_CHUNKS {
		storage(&mut payload, &[c.biomes[0] as i32]);
	}
	payload.push(0);
	let v = V::obj([
		("x", c.x.into()),
		("z", c.z.into()),
		("dimension", 0.into()),
		("sub_chunk_count", (SUB_CHUNKS as i64).into()),
		("cache_enabled", false.into()),
		("payload", V::B(payload)),
	]);
	match d.proto.encode("game", "both", "level_chunk", &v) {
		Ok(b) => b,
		Err(e) => {
			eprintln!("vibe-mc: Bedrock level_chunk: {e}");
			Vec::new()
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_single_value_storage_has_no_words_or_size() {
		let mut b = Vec::new();
		storage(&mut b, &[7; 4096]);
		assert_eq!(b, [1, 14]);
		let mut b = Vec::new();
		let mut v = vec![5; 4096];
		v[1] = -3;
		storage(&mut b, &v);
		// 1 bit, 128 words, palette of 2: 5 and -3
		assert_eq!(b[0], 3);
		assert_eq!(b.len(), 1 + 128 * 4 + 1 + 1 + 1);
		assert_eq!(&b[513..], &[4, 10, 5]);
	}

	#[test]
	fn level_chunk_encodes_and_decodes() {
		let mut w = vibe_mc_core::World::new(vibe_mc_core::Generator::Flat, 0, 0);
		let snap = w.load_chunk(2, -1);
		let p = level_chunk(&snap);
		let (name, v) = mcdata::bedrock().proto.decode("game", "both", &p).unwrap();
		assert_eq!(name, "level_chunk");
		assert_eq!(v.get("x"), Some(&V::I(2)));
		assert_eq!(v.get("z"), Some(&V::I(-1)));
		assert_eq!(v.get("sub_chunk_count"), Some(&V::I(24)));
	}
}
