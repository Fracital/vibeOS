//! Value types shared by the game logic and the protocol layer. Block states are the 1.12 global
//! ids (block id << 4 | metadata), items are 1.12 item ids with a damage value.

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct BlockPos {
	pub x: i32,
	pub y: i32,
	pub z: i32,
}

impl BlockPos {
	pub const fn new(x: i32, y: i32, z: i32) -> Self {
		BlockPos { x, y, z }
	}

	/// The neighbour on `face` (0 down, 1 up, 2 north, 3 south, 4 west, 5 east).
	pub fn offset(self, face: i32) -> Option<Self> {
		let (dx, dy, dz) = match face {
			0 => (0, -1, 0),
			1 => (0, 1, 0),
			2 => (0, 0, -1),
			3 => (0, 0, 1),
			4 => (-1, 0, 0),
			5 => (1, 0, 0),
			_ => return None,
		};
		Some(BlockPos::new(self.x + dx, self.y + dy, self.z + dz))
	}

	pub fn chunk(self) -> (i32, i32) {
		(self.x >> 4, self.z >> 4)
	}
}

/// An inventory slot. `id` -1 is empty.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Slot {
	pub id: i16,
	pub count: i8,
	pub damage: i16,
}

impl Slot {
	pub const EMPTY: Slot = Slot { id: -1, count: 0, damage: 0 };

	pub const fn new(id: i16, count: i8, damage: i16) -> Self {
		Slot { id, count, damage }
	}

	pub fn is_empty(&self) -> bool {
		self.id < 0 || self.count <= 0
	}

	pub fn same_item(&self, o: &Slot) -> bool {
		self.id == o.id && self.damage == o.damage
	}
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum GameMode {
	Survival = 0,
	Creative = 1,
}

pub const AIR: u16 = 0;
pub const STONE: u16 = 1 << 4;
pub const GRASS: u16 = 2 << 4;
pub const DIRT: u16 = 3 << 4;
pub const BEDROCK: u16 = 7 << 4;
pub const WATER: u16 = 9 << 4;
pub const SAND: u16 = 12 << 4;
pub const LOG: u16 = 17 << 4;
pub const LEAVES: u16 = 18 << 4;

pub const fn state(id: u16, meta: u16) -> u16 {
	(id << 4) | (meta & 15)
}

pub const fn block_id(state: u16) -> u16 {
	state >> 4
}
