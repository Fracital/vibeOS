//! Blocks and items the 1.12.2 world can hold that an older client does not know, swapped for the
//! closest block it has (ViaBackwards does the same). A client sent an unknown block id renders a
//! hole or crashes on 1.8, so every block and item crosses this before it goes out. Ids are the
//! shared pre-1.13 ones: block id << 4 | metadata, items by id and damage.

use vibe_mc_core::Slot;

const WOOL: u16 = 35;
const STAINED_CLAY: u16 = 159;
const BARRIER: i16 = 166;

/// Whether `id` exists in Minecraft 1.`level`.
fn block_known(id: u16, level: u8) -> bool {
	match id {
		0..=197 => true,
		198..=212 | 255 => level >= 9,
		213..=217 => level >= 10,
		218..=234 => level >= 11,
		_ => level >= 12,
	}
}

fn st(id: u16, meta: u16) -> u16 {
	(id << 4) | (meta & 15)
}

/// The block state a client of Minecraft 1.`level` (8 to 12) is sent for the 1.12 state `state`.
pub fn block(state: u16, level: u8) -> u16 {
	let (id, meta) = (state >> 4, state & 15);
	if block_known(id, level) {
		return state;
	}
	let out = match id {
		// end rod: a standing torch
		198 => st(50, 5),
		// chorus plant and flower, purpur block, pillar and double slab: purple
		199 | 200 => st(WOOL, 10),
		201 | 202 | 204 => st(STAINED_CLAY, 10),
		// purpur stairs and slab keep their shape as quartz
		203 => st(156, meta),
		205 => st(44, (meta & 8) | 7),
		// end bricks
		206 => st(121, 0),
		// beetroots (age 0 to 3) as carrots (age 0 to 7)
		207 => st(141, (meta & 3) * 2 + 1),
		// grass path is the height of farmland
		208 => st(60, 0),
		209 => st(119, 0),
		// repeating and chain command blocks
		210 | 211 => st(137, 0),
		// frosted ice
		212 => st(79, 0),
		// magma, nether wart block, red nether brick, bone block, structure void
		213 => st(87, 0),
		214 => st(STAINED_CLAY, 14),
		215 => st(112, 0),
		216 => st(155, 0),
		217 => 0,
		// observer faces the same way as a dispenser
		218 => st(23, meta & 7),
		// shulker boxes by colour as wool
		219..=234 => st(WOOL, id - 219),
		// glazed terracotta by colour as stained clay
		235..=250 => st(STAINED_CLAY, id - 235),
		// concrete as stained clay, concrete powder as wool, both by colour
		251 => st(STAINED_CLAY, meta),
		252 => st(WOOL, meta),
		255 => st(1, 0),
		_ => st(1, 0),
	};
	// every replacement exists in 1.8, which covers every older level
	debug_assert!(block_known(out >> 4, 8));
	out
}

/// Whether item `id` exists for a client whose items are `level` (see `Version::item_level`).
fn item_known(id: i16, (level, nugget): (u8, bool)) -> bool {
	match id {
		0..=255 => block_known(id as u16, level),
		256..=431 | 2256..=2267 => true,
		432..=448 => level >= 9,
		449 | 450 => level >= 11,
		452 => level >= 12 || (level == 11 && nugget),
		453 => level >= 12,
		_ => false,
	}
}

/// The item a client with items `level` is shown for `s`.
pub fn item(s: Slot, level: (u8, bool)) -> Slot {
	if s.is_empty() || item_known(s.id, level) {
		return s;
	}
	if (0..256).contains(&s.id) {
		let b = block(st(s.id as u16, s.damage as u16), level.0);
		return Slot::new((b >> 4) as i16, s.count, (b & 15) as i16);
	}
	// an item from a newer version shows as a barrier, which every supported version has
	Slot::new(BARRIER, s.count, 0)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn known_blocks_pass_and_new_ones_fall_back_to_old_ones() {
		assert_eq!(block(st(2, 0), 8), st(2, 0));
		assert_eq!(block(st(251, 14), 12), st(251, 14));
		assert_eq!(block(st(251, 14), 11), st(STAINED_CLAY, 14));
		assert_eq!(block(st(230, 0), 10), st(WOOL, 11));
		assert_eq!(block(st(230, 0), 11), st(230, 0));
		assert_eq!(block(st(201, 0), 9), st(201, 0));
		assert_eq!(block(st(201, 0), 8), st(STAINED_CLAY, 10));
		for id in 0..256u16 {
			for meta in 0..16 {
				for level in 8..=12 {
					assert!(block_known(block(st(id, meta), level) >> 4, level), "{id}:{meta} on 1.{level}");
				}
			}
		}
	}

	#[test]
	fn items_from_newer_versions_become_old_ones() {
		assert_eq!(item(Slot::new(443, 1, 0), (8, false)), Slot::new(BARRIER, 1, 0));
		assert_eq!(item(Slot::new(443, 1, 0), (9, false)), Slot::new(443, 1, 0));
		assert_eq!(item(Slot::new(452, 9, 0), (11, false)), Slot::new(BARRIER, 9, 0));
		assert_eq!(item(Slot::new(452, 9, 0), (11, true)), Slot::new(452, 9, 0));
		assert_eq!(item(Slot::new(251, 64, 5), (11, true)), Slot::new(STAINED_CLAY as i16, 64, 5));
		assert_eq!(item(Slot::EMPTY, (8, false)), Slot::EMPTY);
	}
}
