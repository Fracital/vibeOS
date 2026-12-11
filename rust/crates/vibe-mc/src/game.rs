//! The game thread: players, the world and the 20 Hz tick. Chunk generation and Chunk Data
//! encoding run on a pool of generator threads; the game thread only stores and hands out the
//! encoded frames, so a player walking into new terrain never stalls the tick.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::json;

use crate::net::{Event, Out, OutTx, Play, Shared};
use crate::proto::{BlockPos, Packet, Slot, VERSION_NAME};
use crate::world::{self, AIR, BEDROCK, Chunk, Frame, Generator, block_id};

const TICK: Duration = Duration::from_millis(50);
const KEEPALIVE_EVERY: Duration = Duration::from_secs(15);
const KEEPALIVE_TIMEOUT: Duration = Duration::from_secs(30);

pub struct WorldConfig {
	pub generator: Generator,
	pub seed: i64,
	pub gen_threads: usize,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum GameMode {
	Survival = 0,
	Creative = 1,
}

struct Player {
	id: i32,
	name: String,
	uuid: u128,
	properties: Vec<(String, String, Option<String>)>,
	out: OutTx,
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
	keepalive_sent: Option<(i64, Instant)>,
	last_keepalive: Instant,
	inventory: [Slot; 46],
	cursor: Slot,
	held: usize,
	sneaking: bool,
	/// chunks wait for Client Settings (or one second) so a client with a short render distance
	/// is not sent the server's whole view and then told to unload most of it
	view_ready: bool,
	joined_at: Instant,
}

impl Player {
	fn send(&self, p: Vec<u8>) {
		let _ = self.out.send(Out::Packet(p));
	}

	fn chat(&self, text: serde_json::Value) {
		self.send(Packet::new(0x0F).chat(&text).u8(1).build());
	}

	fn chunk(&self) -> (i32, i32) {
		((self.x.floor() as i32) >> 4, (self.z.floor() as i32) >> 4)
	}

	fn held_slot(&self) -> usize {
		36 + self.held
	}
}

struct GenPool {
	jobs: mpsc::Sender<(i32, i32)>,
	done: mpsc::Receiver<Chunk>,
}

impl GenPool {
	fn new(cfg: &WorldConfig) -> Self {
		let (jtx, jrx) = mpsc::channel::<(i32, i32)>();
		let (dtx, drx) = mpsc::channel();
		let jrx = Arc::new(Mutex::new(jrx));
		for i in 0..cfg.gen_threads.max(1) {
			let jrx = jrx.clone();
			let dtx = dtx.clone();
			let (generator, seed) = (cfg.generator, cfg.seed);
			thread::Builder::new()
				.name(format!("vibe-mc-gen{i}"))
				.spawn(move || {
					loop {
						let job = jrx.lock().unwrap().recv();
						let Ok((cx, cz)) = job else { return };
						let mut c = generator.generate(seed, cx, cz);
						c.frame();
						if dtx.send(c).is_err() {
							return;
						}
					}
				})
				.expect("spawn generator thread");
		}
		GenPool { jobs: jtx, done: drx }
	}
}

pub struct Game {
	shared: Arc<Shared>,
	cfg: WorldConfig,
	players: HashMap<i32, Player>,
	chunks: HashMap<(i32, i32), Chunk>,
	generating: HashSet<(i32, i32)>,
	pool: GenPool,
	spawn: (f64, f64, f64),
	world_age: i64,
	time_of_day: i64,
	tick: u64,
}

fn now_millis() -> i64 {
	SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn player_list_add(p: &Player) -> Vec<u8> {
	let mut pk = Packet::new(0x2E).varint(0).varint(1).uuid(p.uuid).string(&p.name).varint(p.properties.len() as i32);
	for (name, value, sig) in &p.properties {
		pk = pk.string(name).string(value).bool(sig.is_some());
		if let Some(s) = sig {
			pk = pk.string(s);
		}
	}
	pk.varint(p.mode as i32).varint(0).bool(false).build()
}

fn spawn_player(p: &Player) -> Vec<u8> {
	Packet::new(0x05).varint(p.id).uuid(p.uuid).f64(p.x).f64(p.y).f64(p.z).angle(p.yaw).angle(p.pitch).bytes(&sneak_meta(p.sneaking)).build()
}

/// Entity metadata with only index 0 (status flags, a byte): 0x02 is crouching.
fn sneak_meta(sneaking: bool) -> [u8; 4] {
	[0, 0, if sneaking { 0x02 } else { 0 }, 0xFF]
}

fn abilities(mode: GameMode) -> Vec<u8> {
	// invulnerable, may fly and breaks blocks instantly in creative
	let flags = if mode == GameMode::Creative { 0x01 | 0x04 | 0x08 } else { 0 };
	Packet::new(0x2C).u8(flags).f32(0.05).f32(0.1).build()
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
	// stone, cobblestone, dirt, planks, log, glass, wool, sand and a torch in the hotbar
	let kit = [(1, 0), (4, 0), (3, 0), (5, 0), (17, 0), (20, 0), (35, 14), (12, 0), (50, 0)];
	for (i, (id, dmg)) in kit.iter().enumerate() {
		inv[36 + i] = Slot::new(*id, 64, *dmg);
	}
	inv
}

impl Game {
	pub fn new(shared: Arc<Shared>, cfg: WorldConfig) -> Self {
		let pool = GenPool::new(&cfg);
		let mut g = Game { shared, cfg, players: HashMap::new(), chunks: HashMap::new(), generating: HashSet::new(), pool, spawn: (0.5, 64.0, 0.5), world_age: 0, time_of_day: 1000, tick: 0 };
		// the spawn chunk is made up front so the spawn height is known before anyone joins
		let c = g.cfg.generator.generate(g.cfg.seed, 0, 0);
		g.spawn = (0.5, c.top(0, 0) as f64, 0.5);
		g.chunks.insert((0, 0), c);
		g
	}

	pub fn run(mut self, events: mpsc::Receiver<Event>) {
		let mut next = Instant::now() + TICK;
		loop {
			let now = Instant::now();
			if now >= next {
				self.tick();
				next += TICK;
				if Instant::now() > next + TICK * 20 {
					// more than a second behind: skip ahead instead of running a burst of ticks
					next = Instant::now() + TICK;
				}
				continue;
			}
			match events.recv_timeout(next - now) {
				Ok(ev) => self.event(ev),
				Err(mpsc::RecvTimeoutError::Timeout) => {}
				Err(mpsc::RecvTimeoutError::Disconnected) => return,
			}
		}
	}

	fn update_status(&self) {
		self.shared.online.store(self.players.len(), Ordering::Relaxed);
		*self.shared.sample.lock().unwrap() = self.players.values().map(|p| (p.name.clone(), p.uuid)).collect();
	}

	fn broadcast(&self, p: &[u8], except: Option<i32>) {
		for pl in self.players.values() {
			if Some(pl.id) != except {
				pl.send(p.to_vec());
			}
		}
	}

	fn broadcast_chat(&self, text: serde_json::Value) {
		let p = Packet::new(0x0F).chat(&text).u8(0).build();
		self.broadcast(&p, None);
	}

	fn tick(&mut self) {
		self.tick += 1;
		self.world_age += 1;
		self.time_of_day = (self.time_of_day + 1) % 24000;
		while let Ok(c) = self.pool.done.try_recv() {
			self.chunk_ready(c);
		}
		if self.tick % 20 == 0 {
			let t = Packet::new(0x47).i64(self.world_age).i64(self.time_of_day).build();
			self.broadcast(&t, None);
		}
		let now = Instant::now();
		let late: Vec<i32> = self.players.values().filter(|p| !p.view_ready && now.duration_since(p.joined_at) > Duration::from_secs(1)).map(|p| p.id).collect();
		for id in late {
			self.players.get_mut(&id).unwrap().view_ready = true;
			self.update_view(id);
		}
		let mut kick = Vec::new();
		for p in self.players.values_mut() {
			match p.keepalive_sent {
				Some((_, at)) if now.duration_since(at) > KEEPALIVE_TIMEOUT => kick.push(p.id),
				None if now.duration_since(p.last_keepalive) > KEEPALIVE_EVERY => {
					let id = now_millis();
					p.keepalive_sent = Some((id, now));
					let _ = p.out.send(Out::Packet(Packet::new(0x1F).i64(id).build()));
				}
				_ => {}
			}
		}
		for id in kick {
			self.kick(id, "Timed out");
		}
	}

	fn kick(&mut self, id: i32, why: &str) {
		if let Some(p) = self.players.get(&id) {
			p.send(Packet::new(0x1A).chat(&json!({ "text": why })).build());
			let _ = p.out.send(Out::Close);
		}
		self.remove(id);
	}

	fn remove(&mut self, id: i32) {
		let Some(p) = self.players.remove(&id) else { return };
		self.broadcast(&Packet::new(0x32).varint(1).varint(id).build(), None);
		self.broadcast(&Packet::new(0x2E).varint(4).varint(1).uuid(p.uuid).build(), None);
		self.broadcast_chat(json!({ "translate": "multiplayer.player.left", "with": [p.name], "color": "yellow" }));
		self.update_status();
	}

	fn event(&mut self, ev: Event) {
		match ev {
			Event::Join { id, name, uuid, properties, out } => self.join(id, name, uuid, properties, out),
			Event::Leave { id } => self.remove(id),
			Event::Play { id, p } => {
				if self.players.contains_key(&id) {
					self.play(id, p);
				}
			}
		}
	}

	fn join(&mut self, id: i32, name: String, uuid: u128, properties: Vec<(String, String, Option<String>)>, out: OutTx) {
		let dup: Vec<i32> = self.players.values().filter(|p| p.uuid == uuid).map(|p| p.id).collect();
		for d in dup {
			self.kick(d, "You logged in from another location");
		}
		let (sx, sy, sz) = self.spawn;
		let p = Player {
			id,
			name,
			uuid,
			properties,
			out,
			x: sx,
			y: sy,
			z: sz,
			yaw: 0.0,
			pitch: 0.0,
			on_ground: true,
			mode: GameMode::Creative,
			view: self.shared.config.view_distance,
			center: (i32::MAX, i32::MAX),
			loaded: HashSet::new(),
			waiting: HashSet::new(),
			teleport_pending: None,
			next_teleport: 1,
			keepalive_sent: None,
			last_keepalive: Instant::now(),
			inventory: starter_kit(),
			cursor: Slot::EMPTY,
			held: 0,
			sneaking: false,
			view_ready: false,
			joined_at: Instant::now(),
		};
		let spawn_pos = BlockPos::new(sx.floor() as i32, sy as i32, sz.floor() as i32);
		let mut brand = Vec::new();
		crate::proto::put_varint(&mut brand, 7);
		brand.extend_from_slice(b"vibe-mc");
		p.send(
			Packet::new(0x23)
				.i32(id)
				.u8(p.mode as u8)
				.i32(0)
				.u8(1)
				.u8(self.shared.config.max_players.min(255) as u8)
				.string(self.cfg.generator.level_type())
				.bool(false)
				.build(),
		);
		p.send(Packet::new(0x18).string("MC|Brand").bytes(&brand).build());
		p.send(Packet::new(0x0D).u8(1).build());
		p.send(Packet::new(0x46).pos(spawn_pos).build());
		p.send(abilities(p.mode));
		p.send(Packet::new(0x3A).i8(0).build());
		p.send(Packet::new(0x47).i64(self.world_age).i64(self.time_of_day).build());
		self.players.insert(id, p);
		self.send_inventory(id);
		let pl = &self.players[&id];
		pl.send(Packet::new(0x41).f32(20.0).varint(20).f32(5.0).build());
		// everyone, the new player included, learns about the new player; the new player learns
		// about everyone already here
		let add = player_list_add(pl);
		self.broadcast(&add, None);
		let spawn_new = spawn_player(pl);
		for other in self.players.values().filter(|o| o.id != id) {
			pl.send(player_list_add(other));
			pl.send(spawn_player(other));
			other.send(spawn_new.clone());
		}
		self.teleport(id, sx, sy, sz);
		self.update_view(id);
		let name = self.players[&id].name.clone();
		self.broadcast_chat(json!({ "translate": "multiplayer.player.joined", "with": [name], "color": "yellow" }));
		self.update_status();
	}

	fn teleport(&mut self, id: i32, x: f64, y: f64, z: f64) {
		let Some(p) = self.players.get_mut(&id) else { return };
		p.x = x;
		p.y = y;
		p.z = z;
		let tid = p.next_teleport;
		p.next_teleport += 1;
		p.teleport_pending = Some(tid);
		p.send(Packet::new(0x2F).f64(x).f64(y).f64(z).f32(p.yaw).f32(p.pitch).u8(0).varint(tid).build());
		self.moved(id);
		self.update_view(id);
	}

	fn send_inventory(&self, id: i32) {
		let p = &self.players[&id];
		let mut pk = Packet::new(0x14).u8(0).i16(46);
		for s in &p.inventory {
			pk = pk.slot(*s);
		}
		p.send(pk.build());
		p.send(Packet::new(0x16).i8(-1).i16(-1).slot(p.cursor).build());
	}

	fn set_slot(&mut self, id: i32, slot: usize, item: Slot) {
		let Some(p) = self.players.get_mut(&id) else { return };
		p.inventory[slot] = if item.is_empty() { Slot::EMPTY } else { item };
		p.send(Packet::new(0x16).i8(0).i16(slot as i16).slot(p.inventory[slot]).build());
	}

	/// Puts an item into the hotbar or main inventory, stacking first; returns what did not fit.
	fn give(&mut self, id: i32, mut item: Slot) -> Slot {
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

	fn moved(&self, id: i32) {
		let p = &self.players[&id];
		let tp = Packet::new(0x4C).varint(id).f64(p.x).f64(p.y).f64(p.z).angle(p.yaw).angle(p.pitch).bool(p.on_ground).build();
		let head = Packet::new(0x36).varint(id).angle(p.yaw).build();
		for o in self.players.values().filter(|o| o.id != id) {
			o.send(tp.clone());
			o.send(head.clone());
		}
	}

	fn request_chunk(&mut self, key: (i32, i32)) {
		if self.chunks.contains_key(&key) || !self.generating.insert(key) {
			return;
		}
		let _ = self.pool.jobs.send(key);
	}

	fn chunk_ready(&mut self, mut c: Chunk) {
		let key = (c.x, c.z);
		self.generating.remove(&key);
		let frame = c.frame();
		self.chunks.insert(key, c);
		for p in self.players.values_mut() {
			if p.waiting.remove(&key) {
				p.loaded.insert(key);
				let _ = p.out.send(Out::Shared(frame.clone()));
			}
		}
	}

	fn update_view(&mut self, id: i32) {
		let (center, view) = {
			let p = &self.players[&id];
			(p.chunk(), p.view)
		};
		if self.players[&id].center == center || !self.players[&id].view_ready {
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
		let mut ready: Vec<Arc<Frame>> = Vec::new();
		let mut missing = Vec::new();
		for key in &want {
			let p = &self.players[&id];
			if p.loaded.contains(key) || p.waiting.contains(key) {
				continue;
			}
			match self.chunks.get_mut(key) {
				Some(c) => ready.push(c.frame()),
				None => missing.push(*key),
			}
		}
		for key in &missing {
			self.request_chunk(*key);
		}
		let p = self.players.get_mut(&id).unwrap();
		p.center = center;
		let gone: Vec<(i32, i32)> = p.loaded.iter().filter(|k| !want_set.contains(k)).copied().collect();
		for key in gone {
			p.loaded.remove(&key);
			p.send(Packet::new(0x1D).i32(key.0).i32(key.1).build());
		}
		p.waiting.retain(|k| want_set.contains(k));
		for f in ready {
			let (x, z) = (i32::from_be_bytes(f.payload[1..5].try_into().unwrap()), i32::from_be_bytes(f.payload[5..9].try_into().unwrap()));
			p.loaded.insert((x, z));
			let _ = p.out.send(Out::Shared(f));
		}
		p.waiting.extend(missing);
	}

	fn block(&self, pos: BlockPos) -> u16 {
		match self.chunks.get(&(pos.x >> 4, pos.z >> 4)) {
			Some(c) => c.get(pos.x & 15, pos.y, pos.z & 15),
			None => AIR,
		}
	}

	fn set_block(&mut self, pos: BlockPos, st: u16, except: Option<i32>) {
		let key = (pos.x >> 4, pos.z >> 4);
		let Some(c) = self.chunks.get_mut(&key) else { return };
		c.set(pos.x & 15, pos.y, pos.z & 15, st);
		let p = Packet::new(0x0B).pos(pos).varint(st as i32).build();
		for pl in self.players.values() {
			if pl.loaded.contains(&key) && Some(pl.id) != except {
				pl.send(p.clone());
			}
		}
	}

	fn resync_block(&self, id: i32, pos: BlockPos) {
		self.players[&id].send(Packet::new(0x0B).pos(pos).varint(self.block(pos) as i32).build());
	}

	fn break_block(&mut self, id: i32, pos: BlockPos) {
		let st = self.block(pos);
		let mode = self.players[&id].mode;
		if st == AIR || (st == BEDROCK && mode == GameMode::Survival) || !(0..256).contains(&pos.y) {
			self.resync_block(id, pos);
			return;
		}
		self.set_block(pos, AIR, Some(id));
		// block break particles and sound for everyone else; the breaker's client plays its own
		let fx = Packet::new(0x21).i32(2001).pos(pos).i32((block_id(st) | ((st & 15) << 12)) as i32).bool(false).build();
		let key = (pos.x >> 4, pos.z >> 4);
		for pl in self.players.values().filter(|p| p.id != id && p.loaded.contains(&key)) {
			pl.send(fx.clone());
		}
		if mode == GameMode::Survival {
			if let Some(item) = drop_for(st) {
				self.give(id, item);
			}
		}
	}

	fn place_block(&mut self, id: i32, clicked: BlockPos, face: i32, hand: i32) {
		let p = &self.players[&id];
		let slot = if hand == 1 { 45 } else { p.held_slot() };
		let item = p.inventory[slot];
		let target = if replaceable(self.block(clicked)) { Some(clicked) } else { clicked.offset(face) };
		let Some(target) = target else { return };
		let ok = (1..256).contains(&(item.id as i32)) && (0..256).contains(&target.y) && replaceable(self.block(target)) && !item.is_empty();
		// no block goes where a player stands (0.6 wide, 1.8 tall)
		let blocked = self.players.values().any(|o| {
			let (bx, by, bz) = (target.x as f64, target.y as f64, target.z as f64);
			o.x + 0.3 > bx && o.x - 0.3 < bx + 1.0 && o.y + 1.8 > by && o.y < by + 1.0 && o.z + 0.3 > bz && o.z - 0.3 < bz + 1.0
		});
		if !ok || blocked {
			self.resync_block(id, target);
			let p = &self.players[&id];
			p.send(Packet::new(0x16).i8(0).i16(slot as i16).slot(p.inventory[slot]).build());
			return;
		}
		self.set_block(target, world::state(item.id as u16, item.damage as u16), Some(id));
		if self.players[&id].mode == GameMode::Survival {
			self.set_slot(id, slot, Slot::new(item.id, item.count - 1, item.damage));
		}
	}

	fn set_mode(&mut self, id: i32, mode: GameMode) {
		let Some(p) = self.players.get_mut(&id) else { return };
		p.mode = mode;
		p.send(Packet::new(0x1E).u8(3).f32(mode as i32 as f32).build());
		p.send(abilities(mode));
		let up = Packet::new(0x2E).varint(1).varint(1).uuid(p.uuid).varint(mode as i32).build();
		self.broadcast(&up, None);
	}

	fn command(&mut self, id: i32, line: &str) {
		let args: Vec<&str> = line.split_whitespace().collect();
		let reply = |g: &Game, s: &str| g.players[&id].chat(json!({ "text": s }));
		match args.first().copied().unwrap_or("") {
			"gamemode" | "gm" => {
				let mode = match args.get(1).copied() {
					Some("0" | "s" | "survival") => GameMode::Survival,
					Some("1" | "c" | "creative") => GameMode::Creative,
					_ => return reply(self, "Usage: /gamemode <survival|creative>"),
				};
				self.set_mode(id, mode);
				reply(self, &format!("Your game mode has been updated to {}", if mode == GameMode::Creative { "Creative" } else { "Survival" }));
			}
			"tp" => {
				let nums: Vec<f64> = args[1..].iter().filter_map(|a| a.parse().ok()).collect();
				if nums.len() == 3 {
					self.teleport(id, nums[0], nums[1], nums[2]);
					return;
				}
				let target = args.get(1).and_then(|n| self.players.values().find(|p| p.name.eq_ignore_ascii_case(n)).map(|p| (p.x, p.y, p.z)));
				match target {
					Some((x, y, z)) => self.teleport(id, x, y, z),
					None => reply(self, "Usage: /tp <x> <y> <z> or /tp <player>"),
				}
			}
			"spawn" => {
				let (x, y, z) = self.spawn;
				self.teleport(id, x, y, z);
			}
			"list" => {
				let names: Vec<&str> = self.players.values().map(|p| p.name.as_str()).collect();
				reply(self, &format!("There are {} of a max {} players online: {}", names.len(), self.shared.config.max_players, names.join(", ")));
			}
			"time" => {
				let t = match (args.get(1).copied(), args.get(2).copied()) {
					(Some("set"), Some("day")) => 1000,
					(Some("set"), Some("night")) => 13000,
					(Some("set"), Some(n)) => match n.parse::<i64>() {
						Ok(v) => v.rem_euclid(24000),
						Err(_) => return reply(self, "Usage: /time set <day|night|ticks>"),
					},
					_ => return reply(self, "Usage: /time set <day|night|ticks>"),
				};
				self.time_of_day = t;
				let pk = Packet::new(0x47).i64(self.world_age).i64(t).build();
				self.broadcast(&pk, None);
			}
			"version" => reply(self, &format!("vibe-mc, Minecraft {VERSION_NAME} (protocol 340)")),
			_ => reply(self, "Commands: /gamemode, /tp, /spawn, /list, /time set, /version"),
		}
	}

	fn click(&mut self, id: i32, window: u8, slot: i16, button: i8, action: i16, mode: i32) {
		let accepted = window == 0 && self.apply_click(id, slot, button, mode);
		let p = &self.players[&id];
		p.send(Packet::new(0x11).u8(window).i16(action).bool(accepted).build());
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

	fn play(&mut self, id: i32, pkt: Play) {
		match pkt {
			Play::TeleportConfirm(t) => {
				let p = self.players.get_mut(&id).unwrap();
				if p.teleport_pending == Some(t) {
					p.teleport_pending = None;
				}
			}
			Play::KeepAlive(k) => {
				let p = self.players.get_mut(&id).unwrap();
				if matches!(p.keepalive_sent, Some((sent, _)) if sent == k) {
					p.keepalive_sent = None;
					p.last_keepalive = Instant::now();
				}
			}
			Play::Settings { view_distance } => {
				let p = self.players.get_mut(&id).unwrap();
				p.view = (view_distance as i32).clamp(2, self.shared.config.view_distance);
				p.center = (i32::MAX, i32::MAX);
				p.view_ready = true;
				self.update_view(id);
			}
			Play::Chat(msg) => {
				if let Some(cmd) = msg.strip_prefix('/') {
					self.command(id, cmd);
				} else {
					let name = self.players[&id].name.clone();
					eprintln!("vibe-mc: <{name}> {msg}");
					self.broadcast_chat(json!({ "translate": "chat.type.text", "with": [name, msg] }));
				}
			}
			Play::Move { x, y, z, on_ground } => self.player_move(id, Some((x, y, z)), None, on_ground),
			Play::MoveLook { x, y, z, yaw, pitch, on_ground } => self.player_move(id, Some((x, y, z)), Some((yaw, pitch)), on_ground),
			Play::Look { yaw, pitch, on_ground } => self.player_move(id, None, Some((yaw, pitch)), on_ground),
			Play::Ground(g) => self.players.get_mut(&id).unwrap().on_ground = g,
			Play::Dig { status, pos, face: _ } => {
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
			Play::Place { pos, face, hand } => self.place_block(id, pos, face, hand),
			Play::HeldItem(s) => {
				if (0..9).contains(&s) {
					self.players.get_mut(&id).unwrap().held = s as usize;
				}
			}
			Play::Creative { slot, item } => {
				if self.players[&id].mode == GameMode::Creative && (1..46).contains(&slot) {
					self.players.get_mut(&id).unwrap().inventory[slot as usize] = item;
				}
			}
			Play::Swing(hand) => {
				let pk = Packet::new(0x06).varint(id).u8(if hand == 1 { 3 } else { 0 }).build();
				self.broadcast(&pk, Some(id));
			}
			Play::Click { window, slot, button, action, mode } => self.click(id, window, slot, button, action, mode),
			Play::CloseWindow(_) => {
				let cursor = std::mem::replace(&mut self.players.get_mut(&id).unwrap().cursor, Slot::EMPTY);
				if !cursor.is_empty() {
					self.give(id, cursor);
				}
			}
			Play::ClientStatus(0) => {
				let (x, y, z) = self.spawn;
				self.teleport(id, x, y, z);
			}
			Play::ClientStatus(_) => {}
			Play::EntityAction(a) => {
				if a == 0 || a == 1 {
					let p = self.players.get_mut(&id).unwrap();
					p.sneaking = a == 0;
					let pk = Packet::new(0x3C).varint(id).bytes(&sneak_meta(p.sneaking)).build();
					self.broadcast(&pk, Some(id));
				}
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
			let d2 = (x - p.x).powi(2) + (y - p.y).powi(2) + (z - p.z).powi(2);
			if d2 > 100.0 * 100.0 {
				let (ox, oy, oz) = (p.x, p.y, p.z);
				self.teleport(id, ox, oy, oz);
				return;
			}
			p.x = x;
			p.y = y;
			p.z = z;
			if y < -64.0 {
				let (sx, sy, sz) = self.spawn;
				self.teleport(id, sx, sy, sz);
				return;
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
