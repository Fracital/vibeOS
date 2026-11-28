// GLib glib/ghash.c (2.84 to 2.86: open addressing with quadratic probing
// and in-place resize) and g_str_hash from glib/gstring.c, for string keys.
// SPDX-License-Identifier: LGPL-2.1-or-later
// GTK keeps the accel map in a GHashTable and gtk_accel_map_save writes the
// entries in its bucket order, so the bucket layout is what decides the
// line order of accels.scm. Values are stored beside the keys; a JS Map
// answers lookups, the bucket arrays only keep the order.

const HASH_TABLE_MIN_SHIFT = 3;
const UNUSED_HASH_VALUE = 0;
const TOMBSTONE_HASH_VALUE = 1;
const hashIsUnused = (h: number) => h === UNUSED_HASH_VALUE;
const hashIsTombstone = (h: number) => h === TOMBSTONE_HASH_VALUE;
const hashIsReal = (h: number) => h >= 2;

const primeMod = [
	1, 2, 3, 7, 13, 31, 61, 127, 251, 509, 1021, 2039, 4093, 8191, 16381, 32749, 65521,
	131071, 262139, 524287, 1048573, 2097143, 4194301, 8388593, 16777213, 33554393,
	67108859, 134217689, 268435399, 536870909, 1073741789, 2147483647,
];

// g_str_hash: djb2 over signed chars of the UTF-8 bytes.
export function gStrHash(key: string): number {
	let h = 5381;
	for (const byte of new TextEncoder().encode(key)) {
		const signed = byte >= 0x80 ? byte - 0x100 : byte;
		h = (Math.imul(h, 33) + signed) >>> 0;
	}
	return h;
}

export class GStrHashTable<V> {
	private size = 0;
	private mod = 0;
	private mask = 0;
	private nnodes = 0;
	private noccupied = 0;
	private hashes: number[] = [];
	private keys: (string | undefined)[] = [];
	private readonly values = new Map<string, V>();

	// g_hash_table_new / g_hash_table_setup_storage
	constructor() {
		this.setShift(HASH_TABLE_MIN_SHIFT);
		this.hashes = new Array(this.size).fill(UNUSED_HASH_VALUE);
		this.keys = new Array(this.size).fill(undefined);
	}

	// g_hash_table_set_shift
	private setShift(shift: number): void {
		if (shift > 31) throw Error('adding more entries to hash table would overflow');
		this.size = 2 ** shift;
		this.mod = primeMod[shift];
		this.mask = this.size - 1;
	}

	// g_hash_table_find_closest_shift
	private static findClosestShift(n: number): number {
		let i = 0;
		for (; n; i++) n >>= 1;
		return i;
	}

	// g_hash_table_set_shift_from_size
	private setShiftFromSize(size: number): void {
		this.setShift(Math.max(GStrHashTable.findClosestShift(size), HASH_TABLE_MIN_SHIFT));
	}

	// g_hash_table_hash_to_index
	private hashToIndex(hash: number): number {
		return (Math.imul(hash, 11) >>> 0) % this.mod;
	}

	// g_hash_table_lookup_node
	private lookupNode(key: string): { index: number; hash: number } {
		let hashValue = gStrHash(key);
		if (!hashIsReal(hashValue)) hashValue = 2;
		let nodeIndex = this.hashToIndex(hashValue);
		let nodeHash = this.hashes[nodeIndex];
		let firstTombstone = 0;
		let haveTombstone = false;
		let step = 0;
		while (!hashIsUnused(nodeHash)) {
			if (nodeHash === hashValue) {
				if (this.keys[nodeIndex] === key) return { index: nodeIndex, hash: hashValue };
			} else if (hashIsTombstone(nodeHash) && !haveTombstone) {
				firstTombstone = nodeIndex;
				haveTombstone = true;
			}
			step++;
			nodeIndex += step;
			nodeIndex &= this.mask;
			nodeHash = this.hashes[nodeIndex];
		}
		if (haveTombstone) return { index: firstTombstone, hash: hashValue };
		return { index: nodeIndex, hash: hashValue };
	}

	// g_hash_table_resize (resize_set: the bitmap marks buckets already
	// given their final entry, entries are evicted along the probe chain)
	private resize(): void {
		const oldSize = this.size;
		this.setShiftFromSize(Math.trunc(this.nnodes * 1.333));
		if (this.size > oldSize) {
			for (let i = oldSize; i < this.size; i++) {
				this.hashes[i] = UNUSED_HASH_VALUE;
				this.keys[i] = undefined;
			}
		}
		const reallocated = new Uint8Array(Math.max(this.size, oldSize));
		for (let i = 0; i < oldSize; i++) {
			let nodeHash = this.hashes[i];
			if (!hashIsReal(nodeHash)) {
				this.hashes[i] = UNUSED_HASH_VALUE;
				continue;
			}
			if (reallocated[i]) continue;
			this.hashes[i] = UNUSED_HASH_VALUE;
			let key = this.keys[i];
			this.keys[i] = undefined;
			for (;;) {
				let step = 0;
				let hashVal = this.hashToIndex(nodeHash);
				while (reallocated[hashVal]) {
					step++;
					hashVal += step;
					hashVal &= this.mask;
				}
				reallocated[hashVal] = 1;
				const replacedHash = this.hashes[hashVal];
				this.hashes[hashVal] = nodeHash;
				if (!hashIsReal(replacedHash)) {
					this.keys[hashVal] = key;
					break;
				}
				nodeHash = replacedHash;
				const evicted = this.keys[hashVal];
				this.keys[hashVal] = key;
				key = evicted;
			}
		}
		if (this.size < oldSize) {
			this.hashes.length = this.size;
			this.keys.length = this.size;
		}
		this.noccupied = this.nnodes;
	}

	// g_hash_table_maybe_resize
	private maybeResize(): void {
		const noccupied = this.noccupied;
		const size = this.size;
		if ((size > this.nnodes * 4 && size > 1 << HASH_TABLE_MIN_SHIFT) || size <= noccupied + Math.floor(noccupied / 16)) {
			this.resize();
		}
	}

	// g_hash_table_insert (g_hash_table_insert_node with keep_new_key FALSE)
	insert(key: string, value: V): boolean {
		const { index, hash } = this.lookupNode(key);
		const oldHash = this.hashes[index];
		const alreadyExists = hashIsReal(oldHash);
		if (!alreadyExists) {
			this.hashes[index] = hash;
			this.keys[index] = key;
		}
		this.values.set(key, value);
		if (!alreadyExists) {
			this.nnodes++;
			if (hashIsUnused(oldHash)) {
				this.noccupied++;
				this.maybeResize();
			}
		}
		return !alreadyExists;
	}

	// g_hash_table_remove
	remove(key: string): boolean {
		const { index } = this.lookupNode(key);
		if (!hashIsReal(this.hashes[index])) return false;
		this.hashes[index] = TOMBSTONE_HASH_VALUE;
		this.keys[index] = undefined;
		this.values.delete(key);
		this.nnodes--;
		this.maybeResize();
		return true;
	}

	// g_hash_table_lookup
	lookup(key: string): V | undefined {
		return this.values.get(key);
	}

	get count(): number {
		return this.nnodes;
	}

	// g_hash_table_foreach: buckets in index order.
	foreach(callback: (key: string, value: V) => void): void {
		for (let i = 0; i < this.size; i++) {
			if (!hashIsReal(this.hashes[i])) continue;
			const key = this.keys[i]!;
			callback(key, this.values.get(key)!);
		}
	}
}
