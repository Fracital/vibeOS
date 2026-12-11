//! The game: players in one world, block rules, inventory, chat and commands, and the 20 Hz tick.
//!
//! Players speak to the game through `Input` and hear back through `Output` events handed to
//! their `PlayerSink`. A singleplayer client keeps a `LocalQueue` as its sink and calls the game
//! directly; vibe-mc-net gives each remote player a sink that turns events into packets. Both
//! kinds can share one game, which is how a singleplayer world opens to multiplayer.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};

use crate::generate::Generator;
use crate::types::{AIR, BEDROCK, BlockPos, GameMode, Slot, block_id, state};
use crate::world::{ChunkSnapshot, World};

pub struct GameConfig {
	pub generator: Generator,
	pub seed: i64,
	/// generator threads; 0 generates on the thread that calls `tick` (always so on wasm32)
	pub gen_threads: usize,
	pub view_distance: i32,
	pub max_players: usize,
}

impl Default for GameConfig {
	fn default() -> Self {
		GameConfig { generator: Generator::Flat, seed: 0, gen_threads: 0, view_distance: 10, max_players: 20 }
	}
}

#[derive(Clone, Debug, PartialEq)]
pub enum ChatMessage {
	Text { from: String, text: String },
	Joined(String),
	Left(String),
	System(String),
}

/// What a player does.
#[derive(Clone, Debug)]
pub enum Input {
	TeleportConfirm(i32),
	Chat(String),
	ViewDistance(i32),
	Move { x: f64, y: f64, z: f64, on_ground: bool },
	MoveLook { x: f64, y: f64, z: f64, yaw: f32, pitch: f32, on_ground: bool },
	Look { yaw: f32, pitch: f32, on_ground: bool },
	Ground(bool),
	/// digging status as the 1.12 client reports it: 0 start, 1 cancel, 2 finish, 3 drop stack,
	/// 4 drop item, 6 swap hands
	Dig { status: i32, pos: BlockPos },
	Place { pos: BlockPos, face: i32, offhand: bool },
	HeldItem(i16),
	Creative { slot: i16, item: Slot },
	Swing { offhand: bool },
	Click { window: u8, slot: i16, button: i8, action: i16, mode: i32 },
	CloseWindow,
	Respawn,
	Sneak(bool),
}

/// What a player is told.
#[derive(Clone)]
pub enum Output {
	Join { eid: i32, mode: GameMode, level_type: &'static str, max_players: usize, spawn: BlockPos },
	Abilities(GameMode),
	HeldSlot(u8),
	Time { world_age: i64, time_of_day: i64 },
	Inventory { slots: Box<[Slot; 46]>, cursor: Slot },
	SetSlot { slot: i16, item: Slot },
	Health { health: f32, food: i32, saturation: f32 },
	PlayerInfoAdd { uuid: u128, name: String, properties: Vec<(String, String, Option<String>)>, mode: GameMode },
	PlayerInfoMode { uuid: u128, mode: GameMode },
	PlayerInfoRemove(u128),
	SpawnPlayer { eid: i32, uuid: u128, x: f64, y: f64, z: f64, yaw: f32, pitch: f32, sneaking: bool },
	EntityTeleport { eid: i32, x: f64, y: f64, z: f64, yaw: f32, pitch: f32, on_ground: bool },
	HeadLook { eid: i32, yaw: f32 },
	EntitySneak { eid: i32, sneaking: bool },
	Animation { eid: i32, offhand: bool },
	DestroyEntities(Vec<i32>),
	Teleport { x: f64, y: f64, z: f64, yaw: f32, pitch: f32, id: i32 },
	ChunkLoad(Arc<ChunkSnapshot>),
	ChunkUnload(i32, i32),
	BlockChange { pos: BlockPos, state: u16 },
	BlockBreakEffect { pos: BlockPos, state: u16 },
	Chat(ChatMessage),
	GameModeChanged(GameMode),
	ConfirmTransaction { window: u8, action: i16, accepted: bool },
	Disconnect(String),
}

pub trait PlayerSink: Send {
	fn send(&mut self, ev: Output);
	/// whether moves after a teleport wait for TeleportConfirm; a network client must confirm,
	/// a client in the same process sees the teleport at once
	fn confirms_teleports(&self) -> bool {
		true
	}
}

/// The sink of a player in the same process: events pile up until the client drains them.
#[derive(Clone, Default)]
pub struct LocalQueue(pub Arc<Mutex<VecDeque<Output>>>);

impl LocalQueue {
	pub fn drain(&self) -> Vec<Output> {
		self.0.lock().unwrap().drain(..).collect()
	}
}

impl PlayerSink for LocalQueue {
	fn send(&mut self, ev: Output) {
		self.0.lock().unwrap().push_back(ev);
	}

	fn confirms_teleports(&self) -> bool {
		false
	}
}

struct Player {
	id: i32,
	name: String,
	uuid: u128,
	properties: Vec<(String, String, Option<String>)>,
	sink: Box<dyn PlayerSink>,
	x: f64,
	y: f64,
	z: f64,
	yaw: f32,
	pitch: f32,
	on_ground: bool,
	mode: GameMode,
	view: i32,
	center: (i32, i32),
	loaded: HashSet<(i32, i32)>,
	waiting: HashSet<(i32, i32)>,
	teleport_pending: Option<i32>,
	next_teleport: i32,
	inventory: [Slot; 46],
	cursor: Slot,
	held: usize,
	sneaking: bool,
	/// chunks wait for the client's render distance (or 20 ticks) so a client with a short one is
	/// not sent the server's whole view and then told to unload most of it
	view_ready: bool,
	joined_tick: u64,
}

impl Player {
	fn send(&mut self, ev: Output) {
		self.sink.send(ev);
	}

	fn chunk(&self) -> (i32, i32) {
		((self.x.floor() as i32) >> 4, (self.z.floor() as i32) >> 4)
	}

	fn held_slot(&self) -> usize {
		36 + self.held
	}
}

/// Whether a block can be placed into (air, water, lava, tall grass, fire, snow layer).
fn replaceable(st: u16) -> bool {
	matches!(block_id(st), 0 | 8 | 9 | 10 | 11 | 31 | 51 | 78)
}

/// The item a block gives when broken in survival, for the common blocks; None drops nothing.
fn drop_for(st: u16) -> Option<Slot> {
	let (id, meta) = (block_id(st), st & 15);
	match id {
		0 | 7 | 8..=11 | 18 | 20 | 31 | 51 | 78 => None,
		1 if meta == 0 => Some(Slot::new(4, 1, 0)),
		2 | 60 | 110 => Some(Slot::new(3, 1, 0)),
		17 => Some(Slot::new(17, 1, (meta & 3) as i16)),
		16 => Some(Slot::new(263, 1, 0)),
		56 => Some(Slot::new(264, 1, 0)),
		73 | 74 => Some(Slot::new(331, 4, 0)),
		_ => Some(Slot::new(id as i16, 1, meta as i16)),
	}
}

fn starter_kit() -> [Slot; 46] {
	let mut inv = [Slot::EMPTY; 46];
	// stone, cobblestone, dirt, planks, log, glass, red wool, sand and a torch in the hotbar
	let kit = [(1, 0), (4, 0), (3, 0), (5, 0), (17, 0), (20, 0), (35, 14), (12, 0), (50, 0)];
	for (i, (id, dmg)) in kit.iter().enumerate() {
		inv[36 + i] = Slot::new(*id, 64, *dmg);
	}
	inv
}

pub struct Game {
	pub config: GameConfig,
	pub world: World,
	players: HashMap<i32, Player>,
	next_id: i32,
	spawn: (f64, f64, f64),
	pub world_age: i64,
	pub time_of_day: i64,
	tick: u64,
}

impl Game {
	pub fn new(config: GameConfig) -> Self {
		let mut world = World::new(config.generator, config.seed, config.gen_threads);
		let spawn = (0.5, world.top(0, 0) as f64, 0.5);
		Game { config, world, players: HashMap::new(), next_id: 1, spawn, world_age: 0, time_of_day: 1000, tick: 0 }
	}

	pub fn spawn(&self) -> (f64, f64, f64) {
		self.spawn
	}

	pub fn player_count(&self) -> usize {
		self.players.len()
	}

	pub fn player_list(&self) -> Vec<(String, u128)> {
		self.players.values().map(|p| (p.name.clone(), p.uuid)).collect()
	}

	/// Player position and look, for a client that renders from the game state directly.
	pub fn player_pos(&self, id: i32) -> Option<(f64, f64, f64, f32, f32)> {
		self.players.get(&id).map(|p| (p.x, p.y, p.z, p.yaw, p.pitch))
	}

	pub fn inventory(&self, id: i32) -> Option<&[Slot; 46]> {
		self.players.get(&id).map(|p| &p.inventory)
	}

	fn each(&mut self, except: Option<i32>, ev: impl Fn() -> Output) {
		for p in self.players.values_mut() {
			if Some(p.id) != except {
				p.send(ev());
			}
		}
	}

	fn chat_all(&mut self, msg: ChatMessage) {
		self.each(None, || Output::Chat(msg.clone()));
	}

	fn tell(&mut self, id: i32, s: impl Into<String>) {
		let s = s.into();
		if let Some(p) = self.players.get_mut(&id) {
			p.send(Output::Chat(ChatMessage::System(s)));
		}
	}

	/// Advances the world one tick (50 ms): time, finished chunks, deferred views.
	pub fn tick(&mut self) {
		self.tick += 1;
		self.world_age += 1;
		self.time_of_day = (self.time_of_day + 1) % 24000;
		for key in self.world.poll() {
			self.chunk_ready(key);
		}
		if self.tick % 20 == 0 {
			let (world_age, time_of_day) = (self.world_age, self.time_of_day);
			self.each(None, || Output::Time { world_age, time_of_day });
		}
		let late: Vec<i32> = self.players.values().filter(|p| !p.view_ready && self.tick - p.joined_tick >= 20).map(|p| p.id).collect();
		for id in late {
			self.players.get_mut(&id).unwrap().view_ready = true;
			self.update_view(id);
		}
	}

	pub fn kick(&mut self, id: i32, why: &str) {
		if let Some(p) = self.players.get_mut(&id) {
			p.send(Output::Disconnect(why.to_string()));
		}
		self.leave(id);
	}

	pub fn leave(&mut self, id: i32) {
		let Some(p) = self.players.remove(&id) else { return };
		self.each(None, || Output::DestroyEntities(vec![id]));
		self.each(None, || Output::PlayerInfoRemove(p.uuid));
		self.chat_all(ChatMessage::Left(p.name));
	}

	/// Adds a player at the spawn point and returns its entity id.
	pub fn join(&mut self, name: String, uuid: u128, properties: Vec<(String, String, Option<String>)>, sink: Box<dyn PlayerSink>) -> i32 {
		let dup: Vec<i32> = self.players.values().filter(|p| p.uuid == uuid).map(|p| p.id).collect();
		for d in dup {
			self.kick(d, "You logged in from another location");
		}
		let id = self.next_id;
		self.next_id += 1;
		let (sx, sy, sz) = self.spawn;
		let mut p = Player {
			id,
			name,
			uuid,
			properties,
			sink,
			x: sx,
			y: sy,
			z: sz,
			yaw: 0.0,
			pitch: 0.0,
			on_ground: true,
			mode: GameMode::Creative,
			view: self.config.view_distance,
			center: (i32::MAX, i32::MAX),
			loaded: HashSet::new(),
			waiting: HashSet::new(),
			teleport_pending: None,
			next_teleport: 1,
			inventory: starter_kit(),
			cursor: Slot::EMPTY,
			held: 0,
			sneaking: false,
			view_ready: false,
			joined_tick: self.tick,
		};
		// a client in this process has no settings handshake to wait for
		p.view_ready = !p.sink.confirms_teleports();
		let spawn = BlockPos::new(sx.floor() as i32, sy as i32, sz.floor() as i32);
		p.send(Output::Join { eid: id, mode: p.mode, level_type: self.config.generator.level_type(), max_players: self.config.max_players, spawn });
		p.send(Output::Abilities(p.mode));
		p.send(Output::HeldSlot(0));
		p.send(Output::Time { world_age: self.world_age, time_of_day: self.time_of_day });
		p.send(Output::Inventory { slots: Box::new(p.inventory), cursor: p.cursor });
		p.send(Output::Health { health: 20.0, food: 20, saturation: 5.0 });
		let info = |p: &Player| Output::PlayerInfoAdd { uuid: p.uuid, name: p.name.clone(), properties: p.properties.clone(), mode: p.mode };
		let spawn_of = |p: &Player| Output::SpawnPlayer { eid: p.id, uuid: p.uuid, x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, sneaking: p.sneaking };
		let (new_info, new_spawn) = (info(&p), spawn_of(&p));
		p.send(new_info.clone());
		for o in self.players.values_mut() {
			p.send(info(o));
			p.send(spawn_of(o));
			o.send(new_info.clone());
			o.send(new_spawn.clone());
		}
		let name = p.name.clone();
		self.players.insert(id, p);
		self.teleport(id, sx, sy, sz);
		self.chat_all(ChatMessage::Joined(name));
		id
	}

	pub fn teleport(&mut self, id: i32, x: f64, y: f64, z: f64) {
		let Some(p) = self.players.get_mut(&id) else { return };
		p.x = x;
		p.y = y;
		p.z = z;
		let tid = p.next_teleport;
		p.next_teleport += 1;
		if p.sink.confirms_teleports() {
			p.teleport_pending = Some(tid);
		}
		let (yaw, pitch) = (p.yaw, p.pitch);
		p.send(Output::Teleport { x, y, z, yaw, pitch, id: tid });
		self.moved(id);
		self.update_view(id);
	}

	fn set_slot(&mut self, id: i32, slot: usize, item: Slot) {
		let Some(p) = self.players.get_mut(&id) else { return };
		p.inventory[slot] = if item.is_empty() { Slot::EMPTY } else { item };
		let item = p.inventory[slot];
		p.send(Output::SetSlot { slot: slot as i16, item });
	}

	fn send_inventory(&mut self, id: i32) {
		let p = self.players.get_mut(&id).unwrap();
		let (slots, cursor) = (Box::new(p.inventory), p.cursor);
		p.send(Output::Inventory { slots, cursor });
	}

	/// Puts an item into the hotbar or main inventory, stacking first; returns what did not fit.
	pub fn give(&mut self, id: i32, mut item: Slot) -> Slot {
		let order: Vec<usize> = (36..45).chain(9..36).collect();
		for pass in 0..2 {
			for &i in &order {
				if item.is_empty() {
					return Slot::EMPTY;
				}
				let cur = self.players[&id].inventory[i];
				if pass == 0 && !cur.is_empty() && cur.same_item(&item) && cur.count < 64 {
					let n = item.count.min(64 - cur.count);
					self.set_slot(id, i, Slot::new(cur.id, cur.count + n, cur.damage));
					item.count -= n;
				} else if pass == 1 && cur.is_empty() {
					self.set_slot(id, i, item);
					return Slot::EMPTY;
				}
			}
		}
		item
	}

	fn moved(&mut self, id: i32) {
		let p = &self.players[&id];
		let (x, y, z, yaw, pitch, on_ground) = (p.x, p.y, p.z, p.yaw, p.pitch, p.on_ground);
		for o in self.players.values_mut().filter(|o| o.id != id) {
			o.send(Output::EntityTeleport { eid: id, x, y, z, yaw, pitch, on_ground });
			o.send(Output::HeadLook { eid: id, yaw });
		}
	}

	fn chunk_ready(&mut self, key: (i32, i32)) {
		let Some(snap) = self.world.get_chunk(key.0, key.1) else { return };
		for p in self.players.values_mut() {
			if p.waiting.remove(&key) {
				p.loaded.insert(key);
				p.send(Output::ChunkLoad(snap.clone()));
			}
		}
	}

	fn update_view(&mut self, id: i32) {
		let p = &self.players[&id];
		let (center, view) = (p.chunk(), p.view);
		if p.center == center || !p.view_ready {
			return;
		}
		let mut want: Vec<(i32, i32)> = Vec::new();
		for dx in -view..=view {
			for dz in -view..=view {
				want.push((center.0 + dx, center.1 + dz));
			}
		}
		want.sort_by_key(|(x, z)| (x - center.0).pow(2) + (z - center.1).pow(2));
		let want_set: HashSet<(i32, i32)> = want.iter().copied().collect();
		let mut ready = Vec::new();
		let mut missing = Vec::new();
		for key in &want {
			let p = &self.players[&id];
			if p.loaded.contains(key) || p.waiting.contains(key) {
				continue;
			}
			match self.world.get_chunk(key.0, key.1) {
				Some(s) => ready.push(s),
				None => missing.push(*key),
			}
		}
		for key in &missing {
			self.world.request(key.0, key.1);
		}
		let p = self.players.get_mut(&id).unwrap();
		p.center = center;
		let gone: Vec<(i32, i32)> = p.loaded.iter().filter(|k| !want_set.contains(k)).copied().collect();
		for key in gone {
			p.loaded.remove(&key);
			p.send(Output::ChunkUnload(key.0, key.1));
		}
		p.waiting.retain(|k| want_set.contains(k));
		for s in ready {
			p.loaded.insert((s.x, s.z));
			p.send(Output::ChunkLoad(s));
		}
		p.waiting.extend(missing);
	}

	fn set_block_for(&mut self, pos: BlockPos, st: u16, except: Option<i32>) {
		if !self.world.set_block(pos, st) {
			return;
		}
		let key = pos.chunk();
		for p in self.players.values_mut() {
			if p.loaded.contains(&key) && Some(p.id) != except {
				p.send(Output::BlockChange { pos, state: st });
			}
		}
	}

	fn resync_block(&mut self, id: i32, pos: BlockPos) {
		let st = self.world.get_block(pos);
		self.players.get_mut(&id).unwrap().send(Output::BlockChange { pos, state: st });
	}

	/// Breaks the block at `pos` as player `id` would.
	pub fn break_block(&mut self, id: i32, pos: BlockPos) {
		let st = self.world.get_block(pos);
		let mode = self.players[&id].mode;
		if st == AIR || (st == BEDROCK && mode == GameMode::Survival) || !(0..256).contains(&pos.y) {
			self.resync_block(id, pos);
			return;
		}
		self.set_block_for(pos, AIR, Some(id));
		let key = pos.chunk();
		for p in self.players.values_mut().filter(|p| p.id != id && p.loaded.contains(&key)) {
			p.send(Output::BlockBreakEffect { pos, state: st });
		}
		if mode == GameMode::Survival {
			if let Some(item) = drop_for(st) {
				self.give(id, item);
			}
		}
	}

	/// Places the held item against `face` of the block at `clicked`, as player `id` would.
	pub fn place_block(&mut self, id: i32, clicked: BlockPos, face: i32, offhand: bool) {
		let p = &self.players[&id];
		let slot = if offhand { 45 } else { p.held_slot() };
		let item = p.inventory[slot];
		let target = if replaceable(self.world.get_block(clicked)) { Some(clicked) } else { clicked.offset(face) };
		let Some(target) = target else { return };
		let ok = !item.is_empty() && (1..256).contains(&(item.id as i32)) && (0..256).contains(&target.y) && replaceable(self.world.get_block(target));
		// no block goes where a player stands (0.6 wide, 1.8 tall)
		let blocked = self.players.values().any(|o| {
			let (bx, by, bz) = (target.x as f64, target.y as f64, target.z as f64);
			o.x + 0.3 > bx && o.x - 0.3 < bx + 1.0 && o.y + 1.8 > by && o.y < by + 1.0 && o.z + 0.3 > bz && o.z - 0.3 < bz + 1.0
		});
		if !ok || blocked {
			self.resync_block(id, target);
			let p = self.players.get_mut(&id).unwrap();
			let item = p.inventory[slot];
			p.send(Output::SetSlot { slot: slot as i16, item });
			return;
		}
		self.set_block_for(target, state(item.id as u16, item.damage as u16), Some(id));
		if self.players[&id].mode == GameMode::Survival {
			self.set_slot(id, slot, Slot::new(item.id, item.count - 1, item.damage));
		}
	}

	pub fn set_mode(&mut self, id: i32, mode: GameMode) {
		let Some(p) = self.players.get_mut(&id) else { return };
		p.mode = mode;
		p.send(Output::GameModeChanged(mode));
		p.send(Output::Abilities(mode));
		let uuid = p.uuid;
		self.each(None, || Output::PlayerInfoMode { uuid, mode });
	}

	/// Runs a chat command (without the leading slash) as player `id`.
	pub fn command(&mut self, id: i32, line: &str) {
		let args: Vec<&str> = line.split_whitespace().collect();
		match args.first().copied().unwrap_or("") {
			"gamemode" | "gm" => {
				let mode = match args.get(1).copied() {
					Some("0" | "s" | "survival") => GameMode::Survival,
					Some("1" | "c" | "creative") => GameMode::Creative,
					_ => return self.tell(id, "Usage: /gamemode <survival|creative>"),
				};
				self.set_mode(id, mode);
				self.tell(id, format!("Your game mode has been updated to {}", if mode == GameMode::Creative { "Creative" } else { "Survival" }));
			}
			"tp" => {
				let nums: Vec<f64> = args[1..].iter().filter_map(|a| a.parse().ok()).collect();
				if nums.len() == 3 {
					return self.teleport(id, nums[0], nums[1], nums[2]);
				}
				let target = args.get(1).and_then(|n| self.players.values().find(|p| p.name.eq_ignore_ascii_case(n)).map(|p| (p.x, p.y, p.z)));
				match target {
					Some((x, y, z)) => self.teleport(id, x, y, z),
					None => self.tell(id, "Usage: /tp <x> <y> <z> or /tp <player>"),
				}
			}
			"spawn" => {
				let (x, y, z) = self.spawn;
				self.teleport(id, x, y, z);
			}
			"list" => {
				let names: Vec<String> = self.players.values().map(|p| p.name.clone()).collect();
				let max = self.config.max_players;
				self.tell(id, format!("There are {} of a max {max} players online: {}", names.len(), names.join(", ")));
			}
			"time" => {
				let t = match (args.get(1).copied(), args.get(2).copied()) {
					(Some("set"), Some("day")) => 1000,
					(Some("set"), Some("night")) => 13000,
					(Some("set"), Some(n)) => match n.parse::<i64>() {
						Ok(v) => v.rem_euclid(24000),
						Err(_) => return self.tell(id, "Usage: /time set <day|night|ticks>"),
					},
					_ => return self.tell(id, "Usage: /time set <day|night|ticks>"),
				};
				self.time_of_day = t;
				let world_age = self.world_age;
				self.each(None, || Output::Time { world_age, time_of_day: t });
			}
			"version" => self.tell(id, "vibe-mc, Minecraft 1.12.2 (protocol 340)"),
			_ => self.tell(id, "Commands: /gamemode, /tp, /spawn, /list, /time set, /version"),
		}
	}

	fn click(&mut self, id: i32, window: u8, slot: i16, button: i8, action: i16, mode: i32) {
		let accepted = window == 0 && self.apply_click(id, slot, button, mode);
		self.players.get_mut(&id).unwrap().send(Output::ConfirmTransaction { window, action, accepted });
		if !accepted {
			self.send_inventory(id);
		}
	}

	/// Applies a click in the player's own inventory the way the vanilla container does for plain
	/// clicks, shift clicks, number keys and Q; drags, double clicks and crafting are refused and
	/// the client is resynced.
	fn apply_click(&mut self, id: i32, slot: i16, button: i8, mode: i32) -> bool {
		let p = self.players.get_mut(&id).unwrap();
		if slot == -999 && mode == 0 {
			// dropped outside the window: item entities do not exist yet, so the stack is gone
			p.cursor = Slot::EMPTY;
			return true;
		}
		if !(5..46).contains(&slot) {
			return false;
		}
		let s = slot as usize;
		match (mode, button) {
			(0, 0) => {
				let (cur, cursor) = (p.inventory[s], p.cursor);
				if !cursor.is_empty() && !cur.is_empty() && cur.same_item(&cursor) {
					let n = cursor.count.min(64 - cur.count);
					p.inventory[s].count += n;
					p.cursor.count -= n;
					if p.cursor.count <= 0 {
						p.cursor = Slot::EMPTY;
					}
				} else {
					p.inventory[s] = cursor;
					p.cursor = cur;
				}
				true
			}
			(0, 1) => {
				let (cur, cursor) = (p.inventory[s], p.cursor);
				if cursor.is_empty() {
					if cur.is_empty() {
						return true;
					}
					let take = (cur.count + 1) / 2;
					p.cursor = Slot::new(cur.id, take, cur.damage);
					p.inventory[s] = if cur.count - take > 0 { Slot::new(cur.id, cur.count - take, cur.damage) } else { Slot::EMPTY };
				} else if cur.is_empty() || (cur.same_item(&cursor) && cur.count < 64) {
					p.inventory[s] = Slot::new(cursor.id, if cur.is_empty() { 1 } else { cur.count + 1 }, cursor.damage);
					p.cursor.count -= 1;
					if p.cursor.count <= 0 {
						p.cursor = Slot::EMPTY;
					}
				} else {
					p.inventory[s] = cursor;
					p.cursor = cur;
				}
				true
			}
			(1, _) => {
				let mut item = p.inventory[s];
				if item.is_empty() {
					return true;
				}
				let range: Vec<usize> = if (36..45).contains(&s) { (9..36).collect() } else { (36..45).collect() };
				for pass in 0..2 {
					for &i in &range {
						if item.is_empty() {
							break;
						}
						let cur = p.inventory[i];
						if pass == 0 && !cur.is_empty() && cur.same_item(&item) && cur.count < 64 {
							let n = item.count.min(64 - cur.count);
							p.inventory[i].count += n;
							item.count -= n;
						} else if pass == 1 && cur.is_empty() {
							p.inventory[i] = item;
							item = Slot::EMPTY;
						}
					}
				}
				p.inventory[s] = if item.is_empty() { Slot::EMPTY } else { item };
				true
			}
			(2, b) if (0..9).contains(&b) => {
				p.inventory.swap(s, 36 + b as usize);
				true
			}
			(4, b) if b == 0 || b == 1 => {
				let cur = p.inventory[s];
				p.inventory[s] = if b == 1 || cur.count <= 1 { Slot::EMPTY } else { Slot::new(cur.id, cur.count - 1, cur.damage) };
				true
			}
			_ => false,
		}
	}

	/// Applies one input from player `id`.
	pub fn input(&mut self, id: i32, input: Input) {
		if !self.players.contains_key(&id) {
			return;
		}
		match input {
			Input::TeleportConfirm(t) => {
				let p = self.players.get_mut(&id).unwrap();
				if p.teleport_pending == Some(t) {
					p.teleport_pending = None;
				}
			}
			Input::ViewDistance(v) => {
				let max = self.config.view_distance;
				let p = self.players.get_mut(&id).unwrap();
				p.view = v.clamp(2, max);
				p.center = (i32::MAX, i32::MAX);
				p.view_ready = true;
				self.update_view(id);
			}
			Input::Chat(msg) => {
				if let Some(cmd) = msg.strip_prefix('/') {
					self.command(id, cmd);
				} else {
					let from = self.players[&id].name.clone();
					self.chat_all(ChatMessage::Text { from, text: msg });
				}
			}
			Input::Move { x, y, z, on_ground } => self.player_move(id, Some((x, y, z)), None, on_ground),
			Input::MoveLook { x, y, z, yaw, pitch, on_ground } => self.player_move(id, Some((x, y, z)), Some((yaw, pitch)), on_ground),
			Input::Look { yaw, pitch, on_ground } => self.player_move(id, None, Some((yaw, pitch)), on_ground),
			Input::Ground(g) => self.players.get_mut(&id).unwrap().on_ground = g,
			Input::Dig { status, pos } => {
				let mode = self.players[&id].mode;
				match status {
					0 if mode == GameMode::Creative => self.break_block(id, pos),
					2 if mode == GameMode::Survival => self.break_block(id, pos),
					3 | 4 => {
						let p = &self.players[&id];
						let s = p.held_slot();
						let cur = p.inventory[s];
						let left = if status == 3 { 0 } else { cur.count - 1 };
						self.set_slot(id, s, Slot::new(cur.id, left, cur.damage));
					}
					6 => {
						let p = self.players.get_mut(&id).unwrap();
						let s = p.held_slot();
						p.inventory.swap(s, 45);
						self.send_inventory(id);
					}
					_ => {}
				}
			}
			Input::Place { pos, face, offhand } => self.place_block(id, pos, face, offhand),
			Input::HeldItem(s) => {
				if (0..9).contains(&s) {
					self.players.get_mut(&id).unwrap().held = s as usize;
				}
			}
			Input::Creative { slot, item } => {
				if self.players[&id].mode == GameMode::Creative && (1..46).contains(&slot) {
					self.players.get_mut(&id).unwrap().inventory[slot as usize] = item;
				}
			}
			Input::Swing { offhand } => self.each(Some(id), || Output::Animation { eid: id, offhand }),
			Input::Click { window, slot, button, action, mode } => self.click(id, window, slot, button, action, mode),
			Input::CloseWindow => {
				let cursor = std::mem::replace(&mut self.players.get_mut(&id).unwrap().cursor, Slot::EMPTY);
				if !cursor.is_empty() {
					self.give(id, cursor);
				}
			}
			Input::Respawn => {
				let (x, y, z) = self.spawn;
				self.teleport(id, x, y, z);
			}
			Input::Sneak(sneaking) => {
				self.players.get_mut(&id).unwrap().sneaking = sneaking;
				self.each(Some(id), || Output::EntitySneak { eid: id, sneaking });
			}
		}
	}

	fn player_move(&mut self, id: i32, pos: Option<(f64, f64, f64)>, look: Option<(f32, f32)>, on_ground: bool) {
		let p = self.players.get_mut(&id).unwrap();
		// moves sent before the client confirmed a teleport describe the old position
		if p.teleport_pending.is_some() {
			return;
		}
		if let Some((x, y, z)) = pos {
			if !(x.is_finite() && y.is_finite() && z.is_finite()) || x.abs() > 3.0e7 || z.abs() > 3.0e7 {
				self.kick(id, "Invalid move");
				return;
			}
			if (x - p.x).powi(2) + (y - p.y).powi(2) + (z - p.z).powi(2) > 100.0 * 100.0 {
				let (ox, oy, oz) = (p.x, p.y, p.z);
				return self.teleport(id, ox, oy, oz);
			}
			p.x = x;
			p.y = y;
			p.z = z;
			if y < -64.0 {
				let (sx, sy, sz) = self.spawn;
				return self.teleport(id, sx, sy, sz);
			}
		}
		if let Some((yaw, pitch)) = look {
			p.yaw = yaw;
			p.pitch = pitch;
		}
		p.on_ground = on_ground;
		self.moved(id);
		if pos.is_some() {
			self.update_view(id);
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::types::STONE;

	fn local_game(generator: Generator) -> (Game, i32, LocalQueue) {
		let mut g = Game::new(GameConfig { generator, view_distance: 4, ..Default::default() });
		let q = LocalQueue::default();
		let id = g.join("Steve".into(), 1, Vec::new(), Box::new(q.clone()));
		(g, id, q)
	}

	#[test]
	fn local_player_gets_chunks_without_any_protocol() {
		let (mut g, _id, q) = local_game(Generator::Flat);
		// the inline source makes 16 chunks a tick; 81 need 5 ticks after the spawn chunk
		for _ in 0..6 {
			g.tick();
		}
		let chunks = q.drain().iter().filter(|e| matches!(e, Output::ChunkLoad(_))).count();
		assert_eq!(chunks, 81, "a view distance of 4 is a 9 by 9 square");
	}

	#[test]
	fn break_and_place_change_the_world() {
		let (mut g, id, _q) = local_game(Generator::Flat);
		let below = BlockPos::new(3, 3, 3);
		g.break_block(id, below);
		assert_eq!(g.world.get_block(below), AIR);
		g.place_block(id, BlockPos::new(3, 2, 3), 1, false);
		assert_eq!(g.world.get_block(below), STONE, "the held stone goes back where the grass was");
	}

	#[test]
	fn second_player_sees_the_first_build() {
		let (mut g, id, _q) = local_game(Generator::Flat);
		let q2 = LocalQueue::default();
		let other = g.join("Alex".into(), 2, Vec::new(), Box::new(q2.clone()));
		assert!(q2.drain().iter().any(|e| matches!(e, Output::SpawnPlayer { eid, .. } if *eid == id)));
		g.break_block(id, BlockPos::new(1, 3, 1));
		let evs = q2.drain();
		assert!(evs.iter().any(|e| matches!(e, Output::BlockChange { state: AIR, .. })));
		assert!(evs.iter().any(|e| matches!(e, Output::BlockBreakEffect { .. })));
		g.input(other, Input::Chat("/gamemode survival".into()));
		assert!(q2.drain().iter().any(|e| matches!(e, Output::GameModeChanged(GameMode::Survival))));
	}
}
