//! The protocol tables generated from PrismarineJS minecraft-data (MIT, see
//! data/LICENSE-minecraft-data.txt) by tools/gen_mc_data.py, embedded gzipped and parsed on first
//! use: per Java version the packets, the 1.12 block state and item to version id tables, the login
//! template and the registries; for Bedrock the same plus the item registry.

use std::collections::HashMap;
use std::io::Read;
use std::sync::OnceLock;

use flate2::read::GzDecoder;
use serde_json::Value;

use crate::nbt::Tag;
use crate::protodef::{Protocol, V};

pub struct JavaData {
	pub protocol: i32,
	pub name: String,
	pub proto: Protocol,
	/// version state id for each 1.12 state (block id << 4 | metadata)
	pub blocks: Vec<u32>,
	items: HashMap<(i16, i16), i32>,
	items_rev: HashMap<i32, (i16, i16)>,
	biomes: HashMap<u8, i32>,
	pub player_entity: i32,
	/// the Join Game fields minecraft-data recorded from a real server, as a template
	pub login: V,
	/// 1.20.5 on: each registry's id and entry keys, sent without data for the core pack
	pub registries: Option<Vec<(String, Vec<String>)>>,
	/// 1.20.2 to 1.20.4: the whole registry codec in one tag
	pub codec: Option<Tag>,
	pub min_y: i32,
	pub height: i32,
	pub block_states_total: u32,
}

impl JavaData {
	pub fn block(&self, state: u16) -> u32 {
		self.blocks.get(state as usize).copied().unwrap_or(1)
	}

	/// The version's item id for a 1.12 item, falling back to its damage 0 form and then stone.
	pub fn item(&self, id: i16, damage: i16) -> i32 {
		self.items.get(&(id, damage)).or_else(|| self.items.get(&(id, 0))).or_else(|| self.items.get(&(1, 0))).copied().unwrap_or(1)
	}

	/// The 1.12 item a version item id stands for; stone for items 1.12 does not have.
	pub fn item_back(&self, id: i32) -> (i16, i16) {
		self.items_rev.get(&id).copied().unwrap_or((1, 0))
	}

	pub fn biome(&self, id: u8) -> i32 {
		self.biomes.get(&id).or_else(|| self.biomes.get(&1)).copied().unwrap_or(0)
	}

	pub fn has(&self, state: &str, dir: &str, packet: &str) -> bool {
		self.proto.space(state, dir).is_some_and(|ns| ns.has(packet))
	}
}

pub struct BedrockData {
	pub protocol: i32,
	pub name: String,
	pub proto: Protocol,
	/// network block id (state hash) for each 1.12 state
	pub blocks: Vec<i32>,
	/// Bedrock item id and the block hash of its block form for each 1.12 item
	items: HashMap<(i16, i16), (i32, i32)>,
	items_rev: HashMap<i32, (i16, i16)>,
	pub item_registry: Vec<Value>,
}

impl BedrockData {
	pub fn block(&self, state: u16) -> i32 {
		self.blocks.get(state as usize).copied().unwrap_or(self.blocks[16])
	}

	pub fn item(&self, id: i16, damage: i16) -> Option<(i32, i32)> {
		self.items.get(&(id, damage)).or_else(|| self.items.get(&(id, 0))).copied()
	}

	pub fn item_back(&self, id: i32) -> (i16, i16) {
		self.items_rev.get(&id).copied().unwrap_or((1, 0))
	}
}

fn unzip(gz: &[u8]) -> Value {
	let mut s = String::new();
	GzDecoder::new(gz).read_to_string(&mut s).expect("embedded data is gzip");
	serde_json::from_str(&s).expect("embedded data is JSON")
}

fn key_pair(k: &str) -> Option<(i16, i16)> {
	let (a, b) = k.split_once(':')?;
	Some((a.parse().ok()?, b.parse().ok()?))
}

fn java_from(j: Value) -> JavaData {
	let blocks = j["blocks"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap_or(1) as u32).collect();
	let items = j["items"].as_object().unwrap().iter().filter_map(|(k, v)| Some((key_pair(k)?, v.as_i64()? as i32))).collect();
	let items_rev = j["items_rev"].as_object().unwrap().iter().filter_map(|(k, v)| Some((k.parse().ok()?, key_pair(v.as_str()?)?))).collect();
	let biomes = j["biomes"].as_object().unwrap().iter().filter_map(|(k, v)| Some((k.parse().ok()?, v.as_i64()? as i32))).collect();
	let registries = j["registries"].as_array().map(|a| {
		a.iter()
			.map(|r| (r["id"].as_str().unwrap_or("").to_string(), r["entries"].as_array().map(|e| e.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()))
			.collect()
	});
	let protocol = j["protocol"].as_i64().unwrap_or(0) as i32;
	let mut login_json = j["login"].clone();
	// 1.20.2 to 1.20.4 send the codec in the configuration state, not in Join Game
	let codec = if protocol >= 764 && registries.is_none() { login_json.as_object_mut().and_then(|o| o.remove("dimensionCodec")).and_then(|c| Tag::from_json(&c)) } else { None };
	JavaData {
		protocol,
		name: j["name"].as_str().unwrap_or("").to_string(),
		proto: Protocol::java(&j["proto"]),
		blocks,
		items,
		items_rev,
		biomes,
		player_entity: j["player_entity"].as_i64().unwrap_or(0) as i32,
		login: V::from_json(&login_json),
		registries,
		codec,
		min_y: j["min_y"].as_i64().unwrap_or(0) as i32,
		height: j["height"].as_i64().unwrap_or(256) as i32,
		block_states_total: j["block_states_total"].as_u64().unwrap_or(1) as u32,
	}
}

macro_rules! java_files {
	($($p:literal),*) => {
		const JAVA_FILES: &[(i32, &[u8])] = &[$(($p, include_bytes!(concat!("../data/java-", stringify!($p), ".json.gz")))),*];
	};
}
java_files!(754, 763, 765, 766, 767, 769, 774);

/// Java versions from 1.13 on that the server speaks, with their names, oldest first.
pub const JAVA_VERSIONS: &[(i32, &str)] = &[(754, "1.16.5"), (763, "1.20.1"), (765, "1.20.4"), (766, "1.20.6"), (767, "1.21.1"), (769, "1.21.4"), (774, "1.21.11")];

static JAVA: [OnceLock<JavaData>; 7] = [const { OnceLock::new() }; 7];

/// The tables of Java protocol `protocol`, parsed on first use (a few milliseconds).
pub fn java(protocol: i32) -> Option<&'static JavaData> {
	let i = JAVA_FILES.iter().position(|(p, _)| *p == protocol)?;
	Some(JAVA[i].get_or_init(|| java_from(unzip(JAVA_FILES[i].1))))
}

pub const BEDROCK_PROTOCOL: i32 = 2225;
pub const BEDROCK_VERSION: &str = "1.26.60";
static BEDROCK_FILE: &[u8] = include_bytes!("../data/bedrock-2225.json.gz");
static BEDROCK: OnceLock<BedrockData> = OnceLock::new();

pub fn bedrock() -> &'static BedrockData {
	BEDROCK.get_or_init(|| {
		let j = unzip(BEDROCK_FILE);
		let blocks = j["blocks"].as_array().unwrap().iter().map(|v| v.as_i64().unwrap_or(0) as i32).collect();
		let items = j["items"]
			.as_object()
			.unwrap()
			.iter()
			.filter_map(|(k, v)| {
				let a = v.as_array()?;
				Some((key_pair(k)?, (a.first()?.as_i64()? as i32, a.get(1)?.as_i64()? as i32)))
			})
			.collect();
		let items_rev = j["items_rev"].as_object().unwrap().iter().filter_map(|(k, v)| Some((k.parse().ok()?, key_pair(v.as_str()?)?))).collect();
		BedrockData {
			protocol: j["protocol"].as_i64().unwrap_or(0) as i32,
			name: j["name"].as_str().unwrap_or("").to_string(),
			proto: Protocol::bedrock(&j["proto"]),
			blocks,
			items,
			items_rev,
			item_registry: j["item_registry"].as_array().cloned().unwrap_or_default(),
		}
	})
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn every_java_table_loads_and_maps_the_flat_world() {
		for (p, name) in JAVA_VERSIONS {
			let d = java(*p).unwrap();
			assert_eq!(d.protocol, *p);
			assert_eq!(d.name, *name);
			assert_eq!(d.block(0), 0, "air is state 0 in {name}");
			assert_ne!(d.block(2 << 4), d.block(1 << 4), "grass and stone differ in {name}");
			assert!(d.has("play", "toClient", "map_chunk") && d.has("play", "toClient", "login"), "{name}");
			assert!(d.item(1, 0) > 0);
		}
		// 1.16.5 global state ids: stone is 1, grass block (snowy=false) is 9
		let d = java(754).unwrap();
		assert_eq!((d.block(1 << 4), d.block(2 << 4)), (1, 9));
	}

	#[test]
	fn bedrock_table_loads() {
		let b = bedrock();
		assert_eq!(b.protocol, BEDROCK_PROTOCOL);
		assert!(b.proto.space("game", "both").unwrap().has("start_game"));
		assert_ne!(b.block(1 << 4), b.block(0));
		assert!(b.item(1, 0).is_some());
		assert!(b.item_registry.len() > 1000);
	}
}
