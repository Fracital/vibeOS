// GLib 2.86.0 glib/ghash.c, the parts GtkAccelMap's accel_entry_ht uses:
// g_str_hash, insertion, the in-place resize and g_hash_table_foreach.
// Copyright (C) 1995-1997 Peter Mattis, Spencer Kimball and Josh MacDonald.
// SPDX-License-Identifier: LGPL-2.1-or-later.
// gtk_accel_map_foreach walks the table in bucket order, and that order is
// the line order of accels.scm. Removal is not translated: GtkAccelMap
// never removes an entry.

const HASH_TABLE_MIN_SHIFT = 3;
const UNUSED_HASH_VALUE = 0;
const TOMBSTONE_HASH_VALUE = 1;
const HASH_IS_UNUSED = (h: number) => h === UNUSED_HASH_VALUE;
const HASH_IS_TOMBSTONE = (h: number) => h === TOMBSTONE_HASH_VALUE;
const HASH_IS_REAL = (h: number) => h >= 2;
const prime_mod = [
	1, 2, 3, 7, 13, 31, 61, 127, 251, 509, 1021, 2039, 4093, 8191, 16381, 32749, 65521,
	131071, 262139, 524287, 1048573, 2097143, 4194301, 8388593, 16777213, 33554393,
	67108859, 134217689, 268435399, 536870909, 1073741789, 2147483647,
];

// g_str_hash: djb2 over signed chars, so bytes >= 0x80 subtract.
export function g_str_hash(bytes: Uint8Array): number {
	let h = 5381;
	for (const byte of bytes) {
		if (byte === 0) break;
		h = (Math.imul(h, 33) + (byte << 24 >> 24)) >>> 0;
	}
	return h;
}

export class GHashTable<K, V> {
	private size = 0;
	private mod = 0;
	private mask = 0;
	private nnodes = 0;
	private noccupied = 0;
	private hashes: number[] = [];
	private keys: (K | undefined)[] = [];
	private values: (V | undefined)[] = [];

	// g_hash_table_new_full
	constructor(private readonly hash_func: (key: K) => number, private readonly key_equal_func: (a: K, b: K) => boolean) {
		this.g_hash_table_set_shift(HASH_TABLE_MIN_SHIFT);
		this.hashes = new Array<number>(this.size).fill(UNUSED_HASH_VALUE);
		this.keys = new Array<K | undefined>(this.size).fill(undefined);
		this.values = new Array<V | undefined>(this.size).fill(undefined);
	}

	// g_hash_table_set_shift
	private g_hash_table_set_shift(shift: number): void {
		if (shift > 31) throw Error('adding more entries to hash table would overflow');
		this.size = 2 ** shift;
		this.mod = prime_mod[shift];
		this.mask = this.size - 1;
	}

	// g_hash_table_find_closest_shift
	private static g_hash_table_find_closest_shift(n: number): number {
		let i = 0;
		for (; n; i++) n >>= 1;
		return i;
	}

	// g_hash_table_set_shift_from_size
	private g_hash_table_set_shift_from_size(size: number): void {
		const shift = Math.max(GHashTable.g_hash_table_find_closest_shift(size), HASH_TABLE_MIN_SHIFT);
		this.g_hash_table_set_shift(shift);
	}

	// g_hash_table_hash_to_index: the guint multiplication wraps at 32 bits.
	private g_hash_table_hash_to_index(hash: number): number {
		return (Math.imul(hash, 11) >>> 0) % this.mod;
	}

	// g_hash_table_lookup_node
	private g_hash_table_lookup_node(key: K): { index: number; hash: number } {
		let hash_value = this.hash_func(key) >>> 0;
		if (!HASH_IS_REAL(hash_value)) hash_value = 2;
		let node_index = this.g_hash_table_hash_to_index(hash_value);
		let node_hash = this.hashes[node_index];
		let first_tombstone = 0, have_tombstone = false, step = 0;
		while (!HASH_IS_UNUSED(node_hash)) {
			if (node_hash === hash_value) {
				if (this.key_equal_func(this.keys[node_index] as K, key)) return {index: node_index, hash: hash_value};
			} else if (HASH_IS_TOMBSTONE(node_hash) && !have_tombstone) {
				first_tombstone = node_index;
				have_tombstone = true;
			}
			step++;
			node_index = (node_index + step) & this.mask;
			node_hash = this.hashes[node_index];
		}
		return {index: have_tombstone ? first_tombstone : node_index, hash: hash_value};
	}

	// DEFINE_RESIZE_FUNC (resize_map), a boolean array in place of the bitmap.
	private resize_map(old_size: number, reallocated: boolean[]): void {
		for (let i = 0; i < old_size; i++) {
			let node_hash = this.hashes[i];
			if (!HASH_IS_REAL(node_hash)) {
				this.hashes[i] = UNUSED_HASH_VALUE;
				continue;
			}
			if (reallocated[i]) continue;
			this.hashes[i] = UNUSED_HASH_VALUE;
			let key = this.keys[i], value = this.values[i];
			this.keys[i] = undefined;
			this.values[i] = undefined;
			for (;;) {
				let step = 0;
				let hash_val = this.g_hash_table_hash_to_index(node_hash);
				while (reallocated[hash_val]) {
					step++;
					hash_val = (hash_val + step) & this.mask;
				}
				reallocated[hash_val] = true;
				const replaced_hash = this.hashes[hash_val];
				this.hashes[hash_val] = node_hash;
				if (!HASH_IS_REAL(replaced_hash)) {
					this.keys[hash_val] = key;
					this.values[hash_val] = value;
					break;
				}
				node_hash = replaced_hash;
				const evicted_key = this.keys[hash_val], evicted_value = this.values[hash_val];
				this.keys[hash_val] = key;
				this.values[hash_val] = value;
				key = evicted_key;
				value = evicted_value;
			}
		}
	}

	// g_hash_table_resize
	private g_hash_table_resize(): void {
		const old_size = this.size;
		// (gint) (nnodes * 1.333) truncates toward zero.
		this.g_hash_table_set_shift_from_size(Math.trunc(this.nnodes * 1.333));
		const reallocated = new Array<boolean>(Math.max(this.size, old_size)).fill(false);
		for (let i = old_size; i < this.size; i++) {
			this.hashes[i] = UNUSED_HASH_VALUE;
			this.keys[i] = undefined;
			this.values[i] = undefined;
		}
		this.resize_map(old_size, reallocated);
		if (this.size < old_size) {
			this.hashes.length = this.size;
			this.keys.length = this.size;
			this.values.length = this.size;
		}
		this.noccupied = this.nnodes;
	}

	// g_hash_table_maybe_resize
	private g_hash_table_maybe_resize(): void {
		const noccupied = this.noccupied, size = this.size;
		if ((size > this.nnodes * 4 && size > 2 ** HASH_TABLE_MIN_SHIFT) || size <= noccupied + Math.floor(noccupied / 16)) this.g_hash_table_resize();
	}

	// g_hash_table_insert: g_hash_table_insert_internal with keep_new_key FALSE.
	g_hash_table_insert(key: K, value: V): boolean {
		const {index, hash} = this.g_hash_table_lookup_node(key);
		const old_hash = this.hashes[index];
		const already_exists = HASH_IS_REAL(old_hash);
		if (!already_exists) {
			this.hashes[index] = hash;
			this.keys[index] = key;
		}
		this.values[index] = value;
		if (!already_exists) {
			this.nnodes++;
			if (HASH_IS_UNUSED(old_hash)) {
				this.noccupied++;
				this.g_hash_table_maybe_resize();
			}
		}
		return !already_exists;
	}

	// g_hash_table_lookup
	g_hash_table_lookup(key: K): V | undefined {
		const {index} = this.g_hash_table_lookup_node(key);
		return HASH_IS_REAL(this.hashes[index]) ? this.values[index] : undefined;
	}

	// g_hash_table_foreach, in bucket order.
	g_hash_table_foreach(func: (key: K, value: V) => void): void {
		for (let i = 0; i < this.size; i++) {
			if (HASH_IS_REAL(this.hashes[i])) func(this.keys[i] as K, this.values[i] as V);
		}
	}
}
