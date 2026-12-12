//! Java Edition clients from 1.13 on (1.16.5, 1.20.1, 1.20.4, 1.20.6, 1.21.1, 1.21.4, 1.21.11)
//! on the 1.12.2 world, as ViaVersion does for an old server. Every packet goes through the
//! protocol tables of the client's version (mcdata.rs, protodef.rs); blocks and items cross the
//! 1.12 to 1.13 flattening through minecraft-data's legacy mapping. What differs by version beyond
//! field layouts is here: the configuration state of 1.20.2 on, registries, the chunk format, the
//! player list, chat as JSON or NBT.

use std::io;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use tokio::io::AsyncRead;
use vibe_mc_core::{BlockPos, ChunkSnapshot, GameMode, Input, Output, PlayerSink, Slot};

use crate::mcdata::{self, JavaData};
use crate::nbt::Tag;
use crate::net::{Out, OutTx, PacketReader, Shared};
use crate::proto::put_varint;
use crate::protodef::V;
use crate::session::{Event, chat_json};
use crate::version::ChunkFormat;

/// Protocol numbers where a behaviour changed.
const CONFIG_STATE: i32 = 764;
const NBT_TEXT: i32 = 765;
const KNOWN_PACKS: i32 = 766;
const NEW_PLAYER_INFO: i32 = 761;
/// 1.21.5 dropped the length in front of each paletted container's longs
const UNPREFIXED_LONGS: i32 = 770;

fn pos(p: BlockPos) -> V {
	V::obj([("x", p.x.into()), ("y", p.y.into()), ("z", p.z.into())])
}

fn angle(deg: f32) -> V {
	V::I((deg / 360.0 * 256.0) as i32 as i8 as i64)
}

fn uuid(u: u128) -> V {
	V::U128(u)
}

/// A JSON text component as an NBT one (1.20.3 on): objects become compounds, strings strings.
pub fn json_to_nbt(j: &serde_json::Value) -> Tag {
	match j {
		serde_json::Value::String(s) => Tag::String(s.clone()),
		serde_json::Value::Bool(b) => Tag::Byte(*b as i8),
		serde_json::Value::Number(n) => Tag::Int(n.as_i64().unwrap_or(0) as i32),
		serde_json::Value::Array(a) => {
			let items: Vec<Tag> = a.iter().map(json_to_nbt).collect();
			// a list holds one tag type; mixed lists become compounds with a "text" field
			let id = items.first().map(Tag::id).unwrap_or(8);
			if items.iter().all(|t| t.id() == id) {
				Tag::List(id, items)
			} else {
				Tag::List(10, items.into_iter().map(|t| if let Tag::Compound(_) = t { t } else { Tag::compound(vec![("text", t)]) }).collect())
			}
		}
		serde_json::Value::Object(o) => Tag::Compound(o.iter().map(|(k, v)| (k.clone(), json_to_nbt(v))).collect()),
		serde_json::Value::Null => Tag::String(String::new()),
	}
}

pub fn text(d: &JavaData, j: &serde_json::Value) -> V {
	if d.protocol >= NBT_TEXT { V::Nbt(Some(json_to_nbt(j))) } else { V::S(j.to_string()) }
}

fn slot_out(d: &JavaData, s: Slot) -> V {
	if s.is_empty() {
		return V::obj([("present", false.into()), ("itemCount", 0.into())]);
	}
	V::obj([("present", true.into()), ("itemId", d.item(s.id, s.damage).into()), ("itemCount", (s.count as i64).into())])
}

fn slot_in(d: &JavaData, v: &V) -> Slot {
	let count = v.get("itemCount").and_then(V::i).unwrap_or(0);
	if count <= 0 || v.get("present").is_some_and(|p| !p.truthy()) {
		return Slot::EMPTY;
	}
	let (id, damage) = d.item_back(v.get("itemId").and_then(V::i).unwrap_or(1) as i32);
	Slot::new(id, count.min(64) as i8, damage)
}

/// The version index of `d` in `mcdata::JAVA_VERSIONS`, its chunk format.
fn format_of(d: &JavaData) -> ChunkFormat {
	ChunkFormat::Modern(mcdata::JAVA_VERSIONS.iter().position(|(p, _)| *p == d.protocol).unwrap_or(0) as u8)
}

pub struct ModernSink {
	out: OutTx,
	d: &'static JavaData,
}

impl ModernSink {
	pub fn new(out: OutTx, d: &'static JavaData) -> Self {
		ModernSink { out, d }
	}

	fn pkt(&self, name: &str, v: V) {
		match self.d.proto.encode("play", "toClient", name, &v) {
			Ok(b) => {
				let _ = self.out.send(Out::Packet(b));
			}
			Err(e) => eprintln!("vibe-mc: Java {} {name}: {e}", self.d.name),
		}
	}

	fn has(&self, name: &str) -> bool {
		self.d.has("play", "toClient", name)
	}

	fn sneak_meta(&self, eid: i32, sneaking: bool) {
		let items = vec![
			V::obj([("key", 0.into()), ("type", "byte".into()), ("value", (if sneaking { 0x02 } else { 0 }).into())]),
			// pose 5 is crouching, 0 standing
			V::obj([("key", 6.into()), ("type", "pose".into()), ("value", (if sneaking { 5 } else { 0 }).into())]),
		];
		self.pkt("entity_metadata", V::obj([("entityId", eid.into()), ("metadata", V::A(items))]));
	}
}

impl PlayerSink for ModernSink {
	fn send(&mut self, ev: Output) {
		let d = self.d;
		match ev {
			Output::Join { eid, mode, level_type: _, max_players, spawn } => {
				let mut login = d.login.clone();
				let creative = mode == GameMode::Creative;
				login.set("entityId", eid.into());
				login.set("maxPlayers", (max_players as i64).into());
				login.set("viewDistance", 10.into());
				login.set("simulationDistance", 10.into());
				login.set("gameMode", (mode as i32).into());
				login.set("previousGameMode", V::I(255));
				login.set("hashedSeed", 0.into());
				login.set("isFlat", true.into());
				login.set("enforcesSecureChat", false.into());
				if let Some(ws) = login.get("worldState").cloned() {
					let mut ws = ws;
					ws.set("gamemode", (if creative { "creative" } else { "survival" }).into());
					ws.set("previousGamemode", V::I(255));
					ws.set("hashedSeed", 0.into());
					ws.set("isFlat", true.into());
					ws.set("death", V::Null);
					login.set("worldState", ws);
				}
				login.set("death", V::Null);
				self.pkt("login", login);
				let mut brand = Vec::new();
				put_varint(&mut brand, 7);
				brand.extend_from_slice(b"vibe-mc");
				self.pkt("custom_payload", V::obj([("channel", "minecraft:brand".into()), ("data", V::B(brand))]));
				let at = pos(spawn);
				self.pkt(
					"spawn_position",
					V::obj([("location", at.clone()), ("angle", 0.0f32.into()), ("globalPos", V::obj([("dimensionName", "minecraft:overworld".into()), ("location", at)]))]),
				);
				if d.protocol >= NBT_TEXT {
					// 1.20.3 on stays on "loading terrain" until told chunks are coming
					self.pkt("game_state_change", V::obj([("reason", 13.into()), ("gameMode", 0.0f32.into())]));
				}
			}
			Output::Abilities(mode) => {
				let flags = if mode == GameMode::Creative { 0x01 | 0x04 | 0x08 } else { 0 };
				self.pkt("abilities", V::obj([("flags", flags.into()), ("flyingSpeed", 0.05f32.into()), ("walkingSpeed", 0.1f32.into())]));
			}
			Output::HeldSlot(s) => {
				let name = if self.has("held_item_slot") { "held_item_slot" } else { "set_held_slot" };
				self.pkt(name, V::obj([("slot", s.into()), ("slotId", s.into())]));
			}
			Output::Time { world_age, time_of_day } => self.pkt("update_time", V::obj([("age", world_age.into()), ("time", time_of_day.into()), ("tickDayTime", true.into())])),
			Output::Inventory { slots, cursor } => {
				let items: Vec<V> = slots.iter().map(|s| slot_out(d, *s)).collect();
				self.pkt("window_items", V::obj([("windowId", 0.into()), ("stateId", 0.into()), ("items", V::A(items)), ("carriedItem", slot_out(d, cursor))]));
			}
			Output::SetSlot { slot, item } => {
				self.pkt("set_slot", V::obj([("windowId", 0.into()), ("stateId", 0.into()), ("slot", slot.into()), ("item", slot_out(d, item))]));
			}
			Output::Health { health, food, saturation } => self.pkt("update_health", V::obj([("health", health.into()), ("food", food.into()), ("foodSaturation", saturation.into())])),
			Output::PlayerInfoAdd { uuid: u, name, properties, mode } => {
				let props: Vec<V> = properties
					.iter()
					.map(|(n, v, s)| V::obj([("name", n.as_str().into()), ("key", n.as_str().into()), ("value", v.as_str().into()), ("signature", s.as_ref().map(|x| V::S(x.clone())).unwrap_or(V::Null))]))
					.collect();
				if d.protocol < NEW_PLAYER_INFO {
					let entry = V::obj([("uuid", uuid(u)), ("name", name.into()), ("properties", V::A(props)), ("gamemode", (mode as i32).into()), ("ping", 0.into())]);
					self.pkt("player_info", V::obj([("action", "add_player".into()), ("data", V::A(vec![entry]))]));
				} else {
					let action = V::obj([("add_player", true.into()), ("update_game_mode", true.into()), ("update_listed", true.into()), ("update_latency", true.into())]);
					let entry = V::obj([
						("uuid", uuid(u)),
						("player", V::obj([("name", name.into()), ("properties", V::A(props))])),
						("gamemode", (mode as i32).into()),
						("listed", 1.into()),
						("latency", 0.into()),
					]);
					self.pkt("player_info", V::obj([("action", action), ("data", V::A(vec![entry]))]));
				}
			}
			Output::PlayerInfoMode { uuid: u, mode } => {
				if d.protocol < NEW_PLAYER_INFO {
					let entry = V::obj([("uuid", uuid(u)), ("gamemode", (mode as i32).into())]);
					self.pkt("player_info", V::obj([("action", "update_game_mode".into()), ("data", V::A(vec![entry]))]));
				} else {
					let entry = V::obj([("uuid", uuid(u)), ("gamemode", (mode as i32).into())]);
					self.pkt("player_info", V::obj([("action", V::obj([("update_game_mode", true.into())])), ("data", V::A(vec![entry]))]));
				}
			}
			Output::PlayerInfoRemove(u) => {
				if self.has("player_remove") {
					self.pkt("player_remove", V::obj([("players", V::A(vec![uuid(u)]))]));
				} else {
					self.pkt("player_info", V::obj([("action", "remove_player".into()), ("data", V::A(vec![V::obj([("uuid", uuid(u))])]))]));
				}
			}
			Output::SpawnPlayer { eid, uuid: u, x, y, z, yaw, pitch, sneaking } => {
				if self.has("named_entity_spawn") {
					self.pkt(
						"named_entity_spawn",
						V::obj([("entityId", eid.into()), ("playerUUID", uuid(u)), ("x", x.into()), ("y", y.into()), ("z", z.into()), ("yaw", angle(yaw)), ("pitch", angle(pitch))]),
					);
				} else {
					self.pkt(
						"spawn_entity",
						V::obj([
							("entityId", eid.into()),
							("objectUUID", uuid(u)),
							("type", d.player_entity.into()),
							("x", x.into()),
							("y", y.into()),
							("z", z.into()),
							("yaw", angle(yaw)),
							("pitch", angle(pitch)),
							("headPitch", angle(yaw)),
						]),
					);
				}
				self.pkt("entity_head_rotation", V::obj([("entityId", eid.into()), ("headYaw", angle(yaw))]));
				if sneaking {
					self.sneak_meta(eid, true);
				}
			}
			Output::EntityTeleport { eid, x, y, z, yaw, pitch, on_ground } => {
				if self.has("sync_entity_position") {
					self.pkt(
						"sync_entity_position",
						V::obj([("entityId", eid.into()), ("x", x.into()), ("y", y.into()), ("z", z.into()), ("yaw", yaw.into()), ("pitch", pitch.into()), ("onGround", on_ground.into())]),
					);
				} else {
					self.pkt(
						"entity_teleport",
						V::obj([("entityId", eid.into()), ("x", x.into()), ("y", y.into()), ("z", z.into()), ("yaw", angle(yaw)), ("pitch", angle(pitch)), ("onGround", on_ground.into())]),
					);
				}
			}
			Output::HeadLook { eid, yaw } => self.pkt("entity_head_rotation", V::obj([("entityId", eid.into()), ("headYaw", angle(yaw))])),
			Output::EntitySneak { eid, sneaking } => self.sneak_meta(eid, sneaking),
			Output::Animation { eid, offhand } => self.pkt("animation", V::obj([("entityId", eid.into()), ("animation", (if offhand { 3 } else { 0 }).into())])),
			Output::DestroyEntities(ids) => self.pkt("entity_destroy", V::obj([("entityIds", V::A(ids.into_iter().map(V::from).collect()))])),
			Output::Teleport { x, y, z, yaw, pitch, id } => {
				self.pkt("position", V::obj([("teleportId", id.into()), ("x", x.into()), ("y", y.into()), ("z", z.into()), ("yaw", yaw.into()), ("pitch", pitch.into()), ("flags", 0.into())]));
				self.pkt("update_view_position", V::obj([("chunkX", ((x.floor() as i32) >> 4).into()), ("chunkZ", ((z.floor() as i32) >> 4).into())]));
			}
			Output::ChunkLoad(s) => {
				let _ = self.out.send(Out::Chunk(s));
			}
			Output::ChunkUnload(x, z) => self.pkt("unload_chunk", V::obj([("chunkX", x.into()), ("chunkZ", z.into())])),
			Output::BlockChange { pos: p, state } => self.pkt("block_change", V::obj([("location", pos(p)), ("type", (d.block(state) as i64).into())])),
			Output::BlockBreakEffect { pos: p, state } => {
				self.pkt("world_event", V::obj([("effectId", 2001.into()), ("location", pos(p)), ("data", (d.block(state) as i64).into()), ("global", false.into())]))
			}
			Output::Chat(m) => {
				let (j, position) = chat_json(&m);
				if self.has("system_chat") {
					self.pkt("system_chat", V::obj([("content", text(d, &j)), ("isActionBar", false.into()), ("overlay", false.into())]));
				} else {
					self.pkt("chat", V::obj([("message", j.to_string().into()), ("position", position.into()), ("sender", V::U128(0))]));
				}
			}
			Output::GameModeChanged(mode) => self.pkt("game_state_change", V::obj([("reason", 3.into()), ("gameMode", (mode as i32 as f32).into())])),
			Output::ConfirmTransaction { window, action, accepted } => {
				if self.has("transaction") {
					self.pkt("transaction", V::obj([("windowId", window.into()), ("action", action.into()), ("accepted", accepted.into())]));
				}
			}
			Output::Disconnect(why) => {
				self.pkt("kick_disconnect", V::obj([("reason", text(d, &serde_json::json!({ "text": why })))]));
				let _ = self.out.send(Out::Close);
			}
		}
	}
}

fn bad(e: crate::proto::ProtoError) -> io::Error {
	io::Error::other(e.0)
}

fn send(tx: &OutTx, d: &JavaData, state: &str, name: &str, v: V) -> io::Result<()> {
	let b = d.proto.encode(state, "toClient", name, &v).map_err(bad)?;
	let _ = tx.send(Out::Packet(b));
	Ok(())
}

/// The rest of a login after authentication and compression: Login Success, the configuration
/// state on 1.20.2 and later, then play until the client leaves.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn session<R: AsyncRead + Unpin>(
	shared: &Arc<Shared>,
	reader: &mut PacketReader<R>,
	tx: &OutTx,
	d: &'static JavaData,
	uuid_v: u128,
	name: String,
	properties: Vec<(String, String, Option<String>)>,
	addr: SocketAddr,
	authenticated: bool,
) -> io::Result<()> {
	let props: Vec<V> = properties.iter().map(|(n, v, s)| V::obj([("name", n.as_str().into()), ("value", v.as_str().into()), ("signature", s.as_ref().map(|x| V::S(x.clone())).unwrap_or(V::Null))])).collect();
	send(tx, d, "login", "success", V::obj([("uuid", V::U128(uuid_v)), ("username", name.as_str().into()), ("properties", V::A(props)), ("strictErrorHandling", false.into())]))?;
	let mut view: Option<i32> = None;
	if d.protocol >= CONFIG_STATE {
		// Login Acknowledged moves both sides to the configuration state
		loop {
			let p = reader.next().await?;
			let (pname, _) = d.proto.decode("login", "toServer", &p).map_err(bad)?;
			if pname == "login_acknowledged" {
				break;
			}
		}
		view = configure(reader, tx, d).await?;
	}
	let _ = tx.send(Out::Format(format_of(d)));
	let conn = shared.next_conn.fetch_add(1, Ordering::Relaxed);
	eprintln!(
		"vibe-mc: {name} ({}) joined from {addr} with Minecraft {} (protocol {}){}",
		crate::proto::uuid_string(uuid_v),
		d.name,
		d.protocol,
		if authenticated { ", authenticated" } else { ", offline" }
	);
	shared.send(Event::Join { conn, name, uuid: uuid_v, properties, sink: Box::new(ModernSink::new(tx.clone(), d)) });
	if let Some(v) = view {
		shared.send(Event::Input { conn, input: Input::ViewDistance(v) });
	}
	let res = play(shared, reader, tx, conn, d).await;
	shared.send(Event::Leave { conn });
	res
}

/// The configuration state: feature flags, known packs, registries, then Finish Configuration.
/// Returns the view distance the client asked for, if it said.
async fn configure<R: AsyncRead + Unpin>(reader: &mut PacketReader<R>, tx: &OutTx, d: &'static JavaData) -> io::Result<Option<i32>> {
	let mut view = None;
	send(tx, d, "configuration", "feature_flags", V::obj([("features", V::A(vec!["minecraft:vanilla".into()]))]))?;
	if d.protocol >= KNOWN_PACKS {
		send(tx, d, "configuration", "select_known_packs", V::obj([("packs", V::A(vec![V::obj([("namespace", "minecraft".into()), ("id", "core".into()), ("version", d.name.as_str().into())])]))]))?;
		// the registries go out once the client says which packs it has
		let deadline = Instant::now() + Duration::from_secs(10);
		loop {
			let p = tokio::time::timeout_at(deadline.into(), reader.next()).await.map_err(|_| io::Error::other("no Select Known Packs from the client"))??;
			let (pname, v) = d.proto.decode("configuration", "toServer", &p).unwrap_or_default();
			match pname.as_str() {
				"select_known_packs" => break,
				"settings" => view = v.get("viewDistance").and_then(V::i).map(|x| x as i32),
				_ => {}
			}
		}
	}
	if let Some(regs) = &d.registries {
		for (id, entries) in regs {
			let entries: Vec<V> = entries.iter().map(|k| V::obj([("key", k.as_str().into())])).collect();
			send(tx, d, "configuration", "registry_data", V::obj([("id", id.as_str().into()), ("entries", V::A(entries))]))?;
		}
	} else if let Some(codec) = &d.codec {
		send(tx, d, "configuration", "registry_data", V::obj([("codec", V::Nbt(Some(codec.clone())))]))?;
	}
	send(tx, d, "configuration", "finish_configuration", V::obj([]))?;
	let deadline = Instant::now() + Duration::from_secs(10);
	loop {
		let p = tokio::time::timeout_at(deadline.into(), reader.next()).await.map_err(|_| io::Error::other("no Finish Configuration from the client"))??;
		let (pname, v) = d.proto.decode("configuration", "toServer", &p).unwrap_or_default();
		match pname.as_str() {
			"finish_configuration" => return Ok(view),
			"settings" => view = v.get("viewDistance").and_then(V::i).map(|x| x as i32),
			_ => {}
		}
	}
}

const KEEPALIVE_EVERY: Duration = Duration::from_secs(15);
const KEEPALIVE_TIMEOUT: Duration = Duration::from_secs(30);

async fn play<R: AsyncRead + Unpin>(shared: &Shared, reader: &mut PacketReader<R>, tx: &OutTx, conn: u64, d: &'static JavaData) -> io::Result<()> {
	let mut timer = tokio::time::interval(KEEPALIVE_EVERY);
	timer.tick().await;
	let mut outstanding: Option<(i64, Instant)> = None;
	let mut center: Option<(i32, i32)> = None;
	loop {
		let p = tokio::select! {
			p = reader.next() => p?,
			_ = timer.tick() => {
				match outstanding {
					Some((_, at)) if at.elapsed() > KEEPALIVE_TIMEOUT => {
						let _ = send(tx, d, "play", "kick_disconnect", V::obj([("reason", text(d, &serde_json::json!({ "text": "Timed out" })))]));
						return Err(io::Error::other("keep alive timed out"));
					}
					Some(_) => {}
					None => {
						let id = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|t| t.as_millis() as i64).unwrap_or(0);
						outstanding = Some((id, Instant::now()));
						send(tx, d, "play", "keep_alive", V::obj([("keepAliveId", id.into())]))?;
					}
				}
				continue;
			}
		};
		let (name, v) = match d.proto.decode("play", "toServer", &p) {
			Ok(x) => x,
			// packets the server has no use for are not in its tables
			Err(_) => continue,
		};
		let ground = |v: &V| v.get("onGround").or_else(|| v.at("flags/onGround")).is_some_and(V::truthy);
		let f = |k: &str| v.get(k).and_then(V::f).unwrap_or(0.0);
		let input = match name.as_str() {
			"keep_alive" => {
				if matches!(outstanding, Some((id, _)) if Some(id) == v.get("keepAliveId").and_then(V::i)) {
					outstanding = None;
				}
				None
			}
			"teleport_confirm" => Some(Input::TeleportConfirm(v.get("teleportId").and_then(V::i).unwrap_or(0) as i32)),
			"chat" | "chat_message" => Some(Input::Chat(v.get("message").and_then(V::s).unwrap_or("").chars().take(256).collect())),
			"chat_command" | "chat_command_signed" => Some(Input::Chat(format!("/{}", v.get("command").and_then(V::s).unwrap_or("")))),
			"settings" => v.get("viewDistance").and_then(V::i).map(|x| Input::ViewDistance(x as i32)),
			"client_command" => match v.get("actionId") {
				Some(V::S(s)) if s == "perform_respawn" => Some(Input::Respawn),
				Some(V::I(0)) => Some(Input::Respawn),
				_ => None,
			},
			"position" | "position_look" => {
				let (x, y, z) = (f("x"), f("y"), f("z"));
				let c = ((x.floor() as i32) >> 4, (z.floor() as i32) >> 4);
				if center != Some(c) {
					// a client draws only chunks around the center it was given
					center = Some(c);
					let _ = send(tx, d, "play", "update_view_position", V::obj([("chunkX", c.0.into()), ("chunkZ", c.1.into())]));
				}
				Some(if name == "position" {
					Input::Move { x, y, z, on_ground: ground(&v) }
				} else {
					Input::MoveLook { x, y, z, yaw: f("yaw") as f32, pitch: f("pitch") as f32, on_ground: ground(&v) }
				})
			}
			"look" => Some(Input::Look { yaw: f("yaw") as f32, pitch: f("pitch") as f32, on_ground: ground(&v) }),
			"flying" => Some(Input::Ground(ground(&v))),
			"block_dig" | "block_place" => {
				let l = v.get("location");
				let at = BlockPos::new(
					l.and_then(|l| l.get("x")).and_then(V::i).unwrap_or(0) as i32,
					l.and_then(|l| l.get("y")).and_then(V::i).unwrap_or(0) as i32,
					l.and_then(|l| l.get("z")).and_then(V::i).unwrap_or(0) as i32,
				);
				if let Some(seq) = v.get("sequence").and_then(V::i) {
					let _ = send(tx, d, "play", "acknowledge_player_digging", V::obj([("sequenceId", seq.into())]));
				}
				if name == "block_dig" {
					Some(Input::Dig { status: v.get("status").and_then(V::i).unwrap_or(0) as i32, pos: at })
				} else {
					Some(Input::Place { pos: at, face: v.get("direction").and_then(V::i).unwrap_or(1) as i32, offhand: v.get("hand").and_then(V::i) == Some(1) })
				}
			}
			"held_item_slot" => v.get("slotId").and_then(V::i).map(|s| Input::HeldItem(s as i16)),
			"set_creative_slot" => Some(Input::Creative { slot: v.get("slot").and_then(V::i).unwrap_or(-1) as i16, item: v.get("item").map(|i| slot_in(d, i)).unwrap_or(Slot::EMPTY) }),
			"arm_animation" => Some(Input::Swing { offhand: v.get("hand").and_then(V::i) == Some(1) }),
			"entity_action" => match v.get("actionId").and_then(V::s) {
				Some("start_sneaking") => Some(Input::Sneak(true)),
				Some("stop_sneaking") => Some(Input::Sneak(false)),
				_ => None,
			},
			"close_window" => Some(Input::CloseWindow),
			_ => None,
		};
		if let Some(input) = input {
			shared.send(Event::Input { conn, input });
		}
	}
}

/// A paletted container: `bits` per entry from `palette_min` up for an indirect palette, the
/// direct (global) ids at `direct_bits`, or a single value at 0 bits (1.18 on).
fn paletted(out: &mut Vec<u8>, values: &[u32], min_bits: usize, max_indirect: usize, direct_bits: usize, single: bool, prefixed: bool) {
	let mut palette: Vec<u32> = Vec::new();
	for &v in values {
		if !palette.contains(&v) {
			palette.push(v);
			if palette.len() > (1 << max_indirect) {
				break;
			}
		}
	}
	if single && palette.len() == 1 {
		out.push(0);
		put_varint(out, palette[0] as i32);
		if prefixed {
			put_varint(out, 0);
		}
		return;
	}
	let need = (usize::BITS - (palette.len().max(2) - 1).leading_zeros()) as usize;
	let (bits, direct) = if need <= max_indirect { (need.max(min_bits), false) } else { (direct_bits, true) };
	out.push(bits as u8);
	if !direct {
		put_varint(out, palette.len() as i32);
		for &p in &palette {
			put_varint(out, p as i32);
		}
	}
	// entries never straddle two longs from 1.16 on
	let per = 64 / bits;
	let longs = values.len().div_ceil(per);
	if prefixed {
		put_varint(out, longs as i32);
	}
	let mut packed = vec![0u64; longs];
	for (i, &v) in values.iter().enumerate() {
		let e = if direct { v } else { palette.iter().position(|p| *p == v).unwrap() as u32 };
		packed[i / per] |= (e as u64) << ((i % per) * bits);
	}
	for l in packed {
		out.extend_from_slice(&l.to_be_bytes());
	}
}

fn bits_for(n: u32) -> usize {
	(u32::BITS - (n.max(2) - 1).leading_zeros()) as usize
}

/// MOTION_BLOCKING heights, 9 bits each, relative to the world's bottom.
fn heightmap(c: &ChunkSnapshot, min_y: i32, height: i32) -> Vec<i64> {
	let bits = bits_for(height as u32 + 1);
	let per = 64 / bits;
	let mut longs = vec![0i64; 256usize.div_ceil(per)];
	for z in 0..16 {
		for x in 0..16 {
			let top = (0..256).rev().find(|&y| c.get(x, y, z) != 0).map(|y| y + 1).unwrap_or(0);
			let v = (top - min_y) as i64;
			let i = (z * 16 + x) as usize;
			longs[i / per] |= v << ((i % per) * bits);
		}
	}
	longs
}

/// Chunk Data (and Update Light for 1.16.5) for one Java version from 1.13 on.
pub fn chunk_packets(d: &JavaData, c: &ChunkSnapshot) -> Vec<Vec<u8>> {
	let direct = bits_for(d.block_states_total);
	let world_sections = (d.height / 16) as usize;
	// our sections are y 0 to 255; below 0 (from 1.18 on) is air
	let offset = ((0 - d.min_y) / 16) as usize;
	let mut data = Vec::with_capacity(32 * 1024);
	let mut mask: i64 = 0;
	let old = d.protocol < 757;
	let prefixed = d.protocol < UNPREFIXED_LONGS;
	let mut states = vec![0u32; 4096];
	for sy in 0..world_sections {
		let ours = sy.checked_sub(offset).filter(|i| *i < 16).and_then(|i| c.sections[i].as_ref());
		if old && ours.is_none() {
			continue;
		}
		match ours {
			Some(s) => {
				for (i, b) in s.blocks.iter().enumerate() {
					states[i] = d.block(*b);
				}
			}
			None => states.iter_mut().for_each(|v| *v = 0),
		}
		let count = states.iter().filter(|v| **v != 0).count() as i16;
		data.extend_from_slice(&count.to_be_bytes());
		mask |= 1 << sy;
		paletted(&mut data, &states, 4, 8, direct, !old, prefixed);
		if !old {
			let biomes: Vec<u32> = (0..64).map(|i| d.biome(c.biomes[(((i >> 2) & 3) * 4) * 16 + (i & 3) * 4]) as u32).collect();
			paletted(&mut data, &biomes, 1, 3, 7, true, prefixed);
		}
	}
	let hm = heightmap(c, d.min_y, d.height);
	let full_light = || V::B(vec![0xFF; 2048]);
	let light_sections = world_sections + 2;
	let light_mask = (1i64 << light_sections) - 1;
	if old {
		let biomes: Vec<V> = (0..1024).map(|i| V::I(d.biome(c.biomes[(((i >> 2) & 3) * 4) * 16 + (i & 3) * 4]) as i64)).collect();
		let heightmaps = Tag::compound(vec![("MOTION_BLOCKING", Tag::LongArray(hm))]);
		let chunk = V::obj([
			("x", c.x.into()),
			("z", c.z.into()),
			("groundUp", true.into()),
			("bitMap", mask.into()),
			("heightmaps", heightmaps.into()),
			("biomes", V::A(biomes)),
			("chunkData", V::B(data)),
		]);
		let mut light = Vec::new();
		for _ in 0..light_sections {
			put_varint(&mut light, 2048);
			light.extend(std::iter::repeat_n(0xFFu8, 2048));
		}
		let lv = V::obj([
			("chunkX", c.x.into()),
			("chunkZ", c.z.into()),
			("trustEdges", true.into()),
			("skyLightMask", light_mask.into()),
			("emptyBlockLightMask", light_mask.into()),
			("data", V::B(light)),
		]);
		return [("map_chunk", chunk), ("update_light", lv)].into_iter().filter_map(|(n, v)| d.proto.encode("play", "toClient", n, &v).map_err(|e| eprintln!("vibe-mc: Java {} {n}: {e}", d.name)).ok()).collect();
	}
	let heightmaps = if d.protocol >= UNPREFIXED_LONGS {
		V::A(vec![V::obj([("type", "motion_blocking".into()), ("data", V::A(hm.into_iter().map(V::from).collect()))])])
	} else {
		Tag::compound(vec![("MOTION_BLOCKING", Tag::LongArray(hm))]).into()
	};
	let chunk = V::obj([
		("x", c.x.into()),
		("z", c.z.into()),
		("heightmaps", heightmaps),
		("chunkData", V::B(data)),
		("skyLightMask", V::A(vec![light_mask.into()])),
		("emptyBlockLightMask", V::A(vec![light_mask.into()])),
		("skyLight", V::A((0..light_sections).map(|_| full_light()).collect())),
	]);
	match d.proto.encode("play", "toClient", "map_chunk", &chunk) {
		Ok(b) => vec![b],
		Err(e) => {
			eprintln!("vibe-mc: Java {} map_chunk: {e}", d.name);
			Vec::new()
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::proto::Reader;

	#[test]
	fn chunks_encode_for_every_version() {
		let mut w = vibe_mc_core::World::new(vibe_mc_core::Generator::Flat, 0, 0);
		let snap = w.load_chunk(0, 0);
		for (p, name) in mcdata::JAVA_VERSIONS {
			let d = mcdata::java(*p).unwrap();
			let pk = chunk_packets(d, &snap);
			assert_eq!(pk.len(), if *p < 757 { 2 } else { 1 }, "{name}");
			let (n, v) = d.proto.decode("play", "toClient", &pk[0]).unwrap();
			assert_eq!(n, "map_chunk");
			let V::B(data) = v.get("chunkData").unwrap() else { panic!("{name}: chunkData") };
			let mut r = Reader::new(data);
			if *p < 757 {
				// 1.16.5: our one section, 4 bits (bedrock, dirt, grass, air), 256 longs
				assert_eq!(r.i16().unwrap(), 1024, "{name} block count");
				assert_eq!(r.u8().unwrap(), 4);
			} else {
				// 1.18 on: four air sections below y 0, then ours
				for _ in 0..4 {
					assert_eq!(r.i16().unwrap(), 0);
					assert_eq!(r.u8().unwrap(), 0, "{name}: an air section is a single value");
					r.varint().unwrap();
					if *p < UNPREFIXED_LONGS {
						r.varint().unwrap();
					}
					assert_eq!(r.u8().unwrap(), 0);
					r.varint().unwrap();
					if *p < UNPREFIXED_LONGS {
						r.varint().unwrap();
					}
				}
				assert_eq!(r.i16().unwrap(), 1024, "{name} block count of section y 0");
			}
		}
	}

	#[test]
	fn text_is_nbt_from_1_20_3() {
		let j = serde_json::json!({ "translate": "chat.type.text", "with": ["a", "b"] });
		assert!(matches!(text(mcdata::java(765).unwrap(), &j), V::Nbt(Some(Tag::Compound(_)))));
		assert!(matches!(text(mcdata::java(763).unwrap(), &j), V::S(_)));
	}
}
