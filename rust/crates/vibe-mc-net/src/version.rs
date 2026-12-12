//! The Java Edition protocol versions the server accepts and what differs between them. The game
//! runs one 1.12.2 model; each connection encodes it for its client's version (session.rs) and
//! decodes the client's packets back into it (net.rs), as ViaVersion and ViaBackwards do for a
//! server of one version.
//!
//! Only the versions before the 1.13 block flattening are here: they share the 1.12 block and
//! item ids (block id << 4 | metadata), so blocks and items newer than the client are swapped
//! for older ones (remap.rs) and everything else is packet ids and field layouts. 1.13 and later
//! need the per-version block state, item and registry tables, which are not in the tree.

/// Clientbound packet ids for the packets the server sends.
pub struct Clientbound {
	pub spawn_player: i32,
	pub animation: i32,
	pub block_change: i32,
	pub difficulty: i32,
	pub chat: i32,
	pub confirm_transaction: i32,
	pub window_items: i32,
	pub set_slot: i32,
	pub plugin_message: i32,
	pub disconnect: i32,
	/// 1.8 has no Unload Chunk: an empty Chunk Data unloads
	pub unload_chunk: Option<i32>,
	pub game_state: i32,
	pub keep_alive: i32,
	pub chunk_data: i32,
	pub effect: i32,
	pub join_game: i32,
	pub abilities: i32,
	pub player_list: i32,
	pub position: i32,
	pub destroy_entities: i32,
	pub head_look: i32,
	pub held_item: i32,
	pub metadata: i32,
	pub health: i32,
	pub spawn_position: i32,
	pub time: i32,
	pub entity_teleport: i32,
}

/// 1.8 to 1.8.9 (protocol 47).
pub const CB_1_8: Clientbound = Clientbound {
	spawn_player: 0x0C,
	animation: 0x0B,
	block_change: 0x23,
	difficulty: 0x41,
	chat: 0x02,
	confirm_transaction: 0x32,
	window_items: 0x30,
	set_slot: 0x2F,
	plugin_message: 0x3F,
	disconnect: 0x40,
	unload_chunk: None,
	game_state: 0x2B,
	keep_alive: 0x00,
	chunk_data: 0x21,
	effect: 0x28,
	join_game: 0x01,
	abilities: 0x39,
	player_list: 0x38,
	position: 0x08,
	destroy_entities: 0x13,
	head_look: 0x19,
	held_item: 0x09,
	metadata: 0x1C,
	health: 0x06,
	spawn_position: 0x05,
	time: 0x03,
	entity_teleport: 0x18,
};

/// 1.9 to 1.9.2 (protocols 107 to 109): Update Sign (0x46) still sits before Sound Effect, so
/// Entity Teleport is one higher than in 1.9.4.
pub const CB_1_9: Clientbound = Clientbound { entity_teleport: 0x4A, ..CB_1_9_4 };

/// 1.9.3 and 1.9.4 (110), 1.10.x (210), 1.11 (315), 1.11.1 and 1.11.2 (316).
pub const CB_1_9_4: Clientbound = Clientbound {
	spawn_player: 0x05,
	animation: 0x06,
	block_change: 0x0B,
	difficulty: 0x0D,
	chat: 0x0F,
	confirm_transaction: 0x11,
	window_items: 0x14,
	set_slot: 0x16,
	plugin_message: 0x18,
	disconnect: 0x1A,
	unload_chunk: Some(0x1D),
	game_state: 0x1E,
	keep_alive: 0x1F,
	chunk_data: 0x20,
	effect: 0x21,
	join_game: 0x23,
	abilities: 0x2B,
	player_list: 0x2D,
	position: 0x2E,
	destroy_entities: 0x30,
	head_look: 0x34,
	held_item: 0x37,
	metadata: 0x39,
	health: 0x3E,
	spawn_position: 0x43,
	time: 0x44,
	entity_teleport: 0x49,
};

/// 1.12.1 (338) and 1.12.2 (340): Craft Recipe Response (0x2B), Unlock Recipes (0x31), Select
/// Advancement Tab (0x37) and Advancements (0x4D) pushed the later ids up.
pub const CB_1_12_1: Clientbound = Clientbound {
	abilities: 0x2C,
	player_list: 0x2E,
	position: 0x2F,
	destroy_entities: 0x32,
	head_look: 0x36,
	held_item: 0x3A,
	metadata: 0x3C,
	health: 0x41,
	spawn_position: 0x46,
	time: 0x47,
	entity_teleport: 0x4C,
	..CB_1_9_4
};

/// Serverbound packets the server reads; the rest are ignored.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Sb {
	TeleportConfirm,
	Chat,
	ClientStatus,
	Settings,
	Click,
	CloseWindow,
	KeepAlive,
	Ground,
	Position,
	PositionLook,
	Look,
	Dig,
	EntityAction,
	HeldItem,
	Creative,
	Swing,
	Place,
}

const fn sb_table(entries: &[(u8, Sb)]) -> [Option<Sb>; 0x30] {
	let mut t = [None; 0x30];
	let mut i = 0;
	while i < entries.len() {
		t[entries[i].0 as usize] = Some(entries[i].1);
		i += 1;
	}
	t
}

pub static SB_1_8: [Option<Sb>; 0x30] = sb_table(&[
	(0x00, Sb::KeepAlive),
	(0x01, Sb::Chat),
	(0x03, Sb::Ground),
	(0x04, Sb::Position),
	(0x05, Sb::Look),
	(0x06, Sb::PositionLook),
	(0x07, Sb::Dig),
	(0x08, Sb::Place),
	(0x09, Sb::HeldItem),
	(0x0A, Sb::Swing),
	(0x0B, Sb::EntityAction),
	(0x0D, Sb::CloseWindow),
	(0x0E, Sb::Click),
	(0x10, Sb::Creative),
	(0x15, Sb::Settings),
	(0x16, Sb::ClientStatus),
]);

/// 1.9 to 1.11.2: the serverbound ids did not move in that span.
pub static SB_1_9: [Option<Sb>; 0x30] = sb_table(&[
	(0x00, Sb::TeleportConfirm),
	(0x02, Sb::Chat),
	(0x03, Sb::ClientStatus),
	(0x04, Sb::Settings),
	(0x07, Sb::Click),
	(0x08, Sb::CloseWindow),
	(0x0B, Sb::KeepAlive),
	(0x0C, Sb::Position),
	(0x0D, Sb::PositionLook),
	(0x0E, Sb::Look),
	(0x0F, Sb::Ground),
	(0x13, Sb::Dig),
	(0x14, Sb::EntityAction),
	(0x17, Sb::HeldItem),
	(0x18, Sb::Creative),
	(0x1A, Sb::Swing),
	(0x1C, Sb::Place),
]);

/// 1.12.1 and 1.12.2: Player moved in front of the position packets, and Craft Recipe Request,
/// Crafting Book Data and Advancement Tab pushed the later ids up.
pub static SB_1_12_1: [Option<Sb>; 0x30] = sb_table(&[
	(0x00, Sb::TeleportConfirm),
	(0x02, Sb::Chat),
	(0x03, Sb::ClientStatus),
	(0x04, Sb::Settings),
	(0x07, Sb::Click),
	(0x08, Sb::CloseWindow),
	(0x0B, Sb::KeepAlive),
	(0x0C, Sb::Ground),
	(0x0D, Sb::Position),
	(0x0E, Sb::PositionLook),
	(0x0F, Sb::Look),
	(0x14, Sb::Dig),
	(0x15, Sb::EntityAction),
	(0x1A, Sb::HeldItem),
	(0x1B, Sb::Creative),
	(0x1D, Sb::Swing),
	(0x1F, Sb::Place),
]);

/// How Chunk Data is laid out for a version, and which blocks it knows. Each snapshot keeps one
/// encoded frame per format (chunk.rs).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ChunkFormat {
	/// 1.8: two bytes per block, little-endian, and a 16-bit section mask
	V1_8,
	/// 1.9 to 1.9.2: palette sections, no block entity list
	V1_9,
	/// 1.9.4: the block entity list follows the data
	V1_9_4,
	V1_10,
	V1_11,
	V1_12,
	/// a Java version from 1.13 on, by its index in `mcdata::JAVA_VERSIONS`
	Modern(u8),
	/// Bedrock Level Chunk
	Bedrock,
}

pub const CHUNK_FORMATS: usize = 6 + crate::mcdata::JAVA_VERSIONS.len() + 1;

impl ChunkFormat {
	/// The Minecraft minor version whose blocks the format may carry (8 to 12); the modern
	/// formats map every 1.12 block themselves.
	pub fn block_level(self) -> u8 {
		match self {
			ChunkFormat::V1_8 => 8,
			ChunkFormat::V1_9 | ChunkFormat::V1_9_4 => 9,
			ChunkFormat::V1_10 => 10,
			ChunkFormat::V1_11 => 11,
			_ => 12,
		}
	}

	/// The format's place in a snapshot's frame cache.
	pub fn slot(self) -> usize {
		match self {
			ChunkFormat::V1_8 => 0,
			ChunkFormat::V1_9 => 1,
			ChunkFormat::V1_9_4 => 2,
			ChunkFormat::V1_10 => 3,
			ChunkFormat::V1_11 => 4,
			ChunkFormat::V1_12 => 5,
			ChunkFormat::Modern(i) => 6 + i as usize,
			ChunkFormat::Bedrock => CHUNK_FORMATS - 1,
		}
	}
}

pub struct Version {
	pub protocol: i32,
	pub name: &'static str,
	pub cb: &'static Clientbound,
	pub sb: &'static [Option<Sb>; 0x30],
	pub chunk: ChunkFormat,
}

impl Version {
	pub fn is_1_8(&self) -> bool {
		self.protocol == 47
	}

	/// 1.9 added the main and off hand, slot 45 of the player inventory and Teleport Confirm.
	pub fn has_offhand(&self) -> bool {
		self.protocol >= 107
	}

	/// Keep Alive ids are a VarInt before 1.12.2 and a long from it on.
	pub fn long_keep_alive(&self) -> bool {
		self.protocol >= 340
	}

	/// Join Game's dimension is a byte in 1.8 and 1.9, an int from 1.9.1 on.
	pub fn int_dimension(&self) -> bool {
		self.protocol >= 108
	}

	/// Block placement cursor position: three bytes in sixteenths before 1.11, floats from it on.
	pub fn float_cursor(&self) -> bool {
		self.protocol >= 315
	}

	/// Longest chat message the client may send.
	pub fn chat_max(&self) -> usize {
		if self.protocol >= 315 { 256 } else { 100 }
	}

	/// The Minecraft minor version whose items the client knows; 1.11.1 added the iron nugget, so
	/// 1.11.1 and 1.11.2 (316) count as 11 with it.
	pub fn item_level(&self) -> (u8, bool) {
		(self.chunk.block_level(), self.protocol >= 316)
	}
}

/// Every version the server accepts, oldest first.
pub static SUPPORTED: [Version; 10] = [
	Version { protocol: 47, name: "1.8.9", cb: &CB_1_8, sb: &SB_1_8, chunk: ChunkFormat::V1_8 },
	Version { protocol: 107, name: "1.9", cb: &CB_1_9, sb: &SB_1_9, chunk: ChunkFormat::V1_9 },
	Version { protocol: 108, name: "1.9.1", cb: &CB_1_9, sb: &SB_1_9, chunk: ChunkFormat::V1_9 },
	Version { protocol: 109, name: "1.9.2", cb: &CB_1_9, sb: &SB_1_9, chunk: ChunkFormat::V1_9 },
	Version { protocol: 110, name: "1.9.4", cb: &CB_1_9_4, sb: &SB_1_9, chunk: ChunkFormat::V1_9_4 },
	Version { protocol: 210, name: "1.10.2", cb: &CB_1_9_4, sb: &SB_1_9, chunk: ChunkFormat::V1_10 },
	Version { protocol: 315, name: "1.11", cb: &CB_1_9_4, sb: &SB_1_9, chunk: ChunkFormat::V1_11 },
	Version { protocol: 316, name: "1.11.2", cb: &CB_1_9_4, sb: &SB_1_9, chunk: ChunkFormat::V1_11 },
	Version { protocol: 338, name: "1.12.1", cb: &CB_1_12_1, sb: &SB_1_12_1, chunk: ChunkFormat::V1_12 },
	Version { protocol: 340, name: "1.12.2", cb: &CB_1_12_1, sb: &SB_1_12_1, chunk: ChunkFormat::V1_12 },
];

/// The server list text for the whole range.
pub const RANGE_NAME: &str = "1.8.x-1.12.2";

pub fn lookup(protocol: i32) -> Option<&'static Version> {
	SUPPORTED.iter().find(|v| v.protocol == protocol)
}

/// The protocol numbers, comma separated, for the vLAN service TXT.
pub fn protocol_list() -> String {
	SUPPORTED.iter().map(|v| v.protocol.to_string()).collect::<Vec<_>>().join(",")
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn the_1_12_2_table_is_the_one_the_server_always_spoke() {
		let v = lookup(340).unwrap();
		let cb = v.cb;
		let ids = [
			cb.spawn_player,
			cb.animation,
			cb.block_change,
			cb.chat,
			cb.disconnect,
			cb.keep_alive,
			cb.chunk_data,
			cb.join_game,
			cb.abilities,
			cb.player_list,
			cb.position,
			cb.destroy_entities,
			cb.head_look,
			cb.held_item,
			cb.metadata,
			cb.health,
			cb.spawn_position,
			cb.time,
			cb.entity_teleport,
		];
		assert_eq!(ids, [0x05, 0x06, 0x0B, 0x0F, 0x1A, 0x1F, 0x20, 0x23, 0x2C, 0x2E, 0x2F, 0x32, 0x36, 0x3A, 0x3C, 0x41, 0x46, 0x47, 0x4C]);
		assert_eq!(v.sb[0x0E], Some(Sb::PositionLook));
		assert_eq!(v.sb[0x1F], Some(Sb::Place));
	}

	#[test]
	fn every_supported_version_reads_moves_and_keep_alive() {
		for v in SUPPORTED.iter() {
			for k in [Sb::KeepAlive, Sb::Position, Sb::PositionLook, Sb::Chat, Sb::Dig, Sb::Place, Sb::Settings] {
				assert!(v.sb.contains(&Some(k)), "{} lacks {k:?}", v.name);
			}
		}
	}
}
