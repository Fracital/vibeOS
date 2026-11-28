// GLib 2.86.0 glib/ghash.c, the string-keyed GHashTable that
// xfdesktop-icon-position-configs.c iterates when it saves icons.screen0.yaml.
// Copyright (C) 1995-1997 Peter Mattis, Spencer Kimball and Josh MacDonald.
// SPDX-License-Identifier: LGPL-2.1-or-later
// The wasm xfdesktop writes monitors and icons in GHashTableIter order, which
// is bucket order: a function of g_str_hash, insertion history, tombstones and
// resizes. This class keeps that bucket layout (open addressing, quadratic
// probing, the prime modulus, the in-place resize) next to the Map storage, so
// iteration matches C while get/has stay Map lookups. The bucket arrays are
// #private so node's deepEqual compares only the entries.

const HASH_TABLE_MIN_SHIFT = 3;
const UNUSED_HASH_VALUE = 0;
const TOMBSTONE_HASH_VALUE = 1;

const primeMod = [
	1, 2, 3, 7, 13, 31, 61, 127, 251, 509, 1021, 2039, 4093, 8191, 16381, 32749,
	65521, 131071, 262139, 524287, 1048573, 2097143, 4194301, 8388593, 16777213,
	33554393, 67108859, 134217689, 268435399, 536870909, 1073741789, 2147483647,
];

const encoder = new TextEncoder();

function hashIsReal(hash: number): boolean {
	return hash >= 2;
}

// ghash.c g_str_hash: djb2 over signed chars, stopping at NUL.
export function gStrHash(key: string): number {
	let h = 5381;
	for (const octet of encoder.encode(key)) {
		if (octet === 0) break;
		const signed = octet >= 0x80 ? octet - 0x100 : octet;
		h = (((h << 5) >>> 0) + h + signed) >>> 0;
	}
	return h;
}

export class GStrHashTable<V> extends Map<string, V> {
	#size = 0;
	#mod = 0;
	#mask = 0;
	#nnodes = 0;
	#noccupied = 0;
	#hashes: number[] = [];
	#keys: (string | undefined)[] = [];
	#values: (V | undefined)[] = [];

	// ghash.c g_hash_table_new_full and g_hash_table_setup_storage
	constructor() {
		super();
		this.#setupStorage();
	}

	#setupStorage(): void {
		this.#setShift(HASH_TABLE_MIN_SHIFT);
		this.#hashes = new Array(this.#size).fill(UNUSED_HASH_VALUE);
		this.#keys = new Array(this.#size).fill(undefined);
		this.#values = new Array(this.#size).fill(undefined);
	}

	// ghash.c g_hash_table_set_shift
	#setShift(shift: number): void {
		if (shift > 31) throw Error('adding more entries to hash table would overflow');
		this.#size = 1 << shift >>> 0;
		this.#mod = primeMod[shift];
		this.#mask = this.#size - 1;
	}

	// ghash.c g_hash_table_find_closest_shift
	static #findClosestShift(n: number): number {
		let i = 0;
		for (; n; i++) n >>= 1;
		return i;
	}

	// ghash.c g_hash_table_set_shift_from_size
	#setShiftFromSize(size: number): void {
		let shift = GStrHashTable.#findClosestShift(size);
		shift = Math.max(shift, HASH_TABLE_MIN_SHIFT);
		this.#setShift(shift);
	}

	// ghash.c g_hash_table_hash_to_index: guint multiply wraps at 2^32.
	#hashToIndex(hash: number): number {
		return (Math.imul(hash, 11) >>> 0) % this.#mod;
	}

	// ghash.c g_hash_table_lookup_node
	#lookupNode(key: string): { index: number; hash: number } {
		let firstTombstone = 0;
		let haveTombstone = false;
		let step = 0;
		let hashValue = gStrHash(key);
		if (!hashIsReal(hashValue)) hashValue = 2;
		let nodeIndex = this.#hashToIndex(hashValue);
		let nodeHash = this.#hashes[nodeIndex];
		while (nodeHash !== UNUSED_HASH_VALUE) {
			if (nodeHash === hashValue) {
				if (this.#keys[nodeIndex] === key) return { index: nodeIndex, hash: hashValue };
			} else if (nodeHash === TOMBSTONE_HASH_VALUE && !haveTombstone) {
				firstTombstone = nodeIndex;
				haveTombstone = true;
			}
			step++;
			nodeIndex += step;
			nodeIndex &= this.#mask;
			nodeHash = this.#hashes[nodeIndex];
		}
		if (haveTombstone) return { index: firstTombstone, hash: hashValue };
		return { index: nodeIndex, hash: hashValue };
	}

	// ghash.c g_hash_table_remove_node (no resize)
	#removeNode(i: number): void {
		this.#hashes[i] = TOMBSTONE_HASH_VALUE;
		this.#keys[i] = undefined;
		this.#values[i] = undefined;
		this.#nnodes--;
	}

	// ghash.c g_hash_table_resize with resize_map
	#resize(): void {
		const oldSize = this.#size;
		this.#setShiftFromSize(Math.trunc(this.#nnodes * 1.333));
		const bitmapSize = Math.max(this.#size, oldSize);
		if (this.#size > oldSize) {
			for (let i = oldSize; i < this.#size; i++) {
				this.#hashes[i] = UNUSED_HASH_VALUE;
				this.#keys[i] = undefined;
				this.#values[i] = undefined;
			}
		}
		const reallocated = new Uint8Array(bitmapSize);
		for (let i = 0; i < oldSize; i++) {
			let nodeHash = this.#hashes[i];
			if (!hashIsReal(nodeHash)) {
				this.#hashes[i] = UNUSED_HASH_VALUE;
				continue;
			}
			if (reallocated[i]) continue;
			this.#hashes[i] = UNUSED_HASH_VALUE;
			let key = this.#keys[i];
			let value = this.#values[i];
			this.#keys[i] = undefined;
			this.#values[i] = undefined;
			for (;;) {
				let step = 0;
				let hashVal = this.#hashToIndex(nodeHash);
				while (reallocated[hashVal]) {
					step++;
					hashVal += step;
					hashVal &= this.#mask;
				}
				reallocated[hashVal] = 1;
				const replacedHash = this.#hashes[hashVal];
				this.#hashes[hashVal] = nodeHash;
				if (!hashIsReal(replacedHash)) {
					this.#keys[hashVal] = key;
					this.#values[hashVal] = value;
					break;
				}
				nodeHash = replacedHash;
				const evictedKey = this.#keys[hashVal];
				const evictedValue = this.#values[hashVal];
				this.#keys[hashVal] = key;
				this.#values[hashVal] = value;
				key = evictedKey;
				value = evictedValue;
			}
		}
		if (this.#size < oldSize) {
			this.#hashes.length = this.#size;
			this.#keys.length = this.#size;
			this.#values.length = this.#size;
		}
		this.#noccupied = this.#nnodes;
	}

	// ghash.c g_hash_table_maybe_resize
	#maybeResize(): void {
		const noccupied = this.#noccupied;
		const size = this.#size;
		if ((size > this.#nnodes * 4 && size > 1 << HASH_TABLE_MIN_SHIFT) ||
			(size <= noccupied + Math.trunc(noccupied / 16))) this.#resize();
	}

	// ghash.c g_hash_table_insert (insert_internal and insert_node with
	// keep_new_key FALSE): an existing key keeps its bucket and its key.
	override set(key: string, value: V): this {
		const { index, hash } = this.#lookupNode(key);
		const oldHash = this.#hashes[index];
		const alreadyExists = hashIsReal(oldHash);
		if (!alreadyExists) {
			this.#hashes[index] = hash;
			this.#keys[index] = key;
		}
		this.#values[index] = value;
		super.set(key, value);
		if (!alreadyExists) {
			this.#nnodes++;
			if (oldHash === UNUSED_HASH_VALUE) {
				this.#noccupied++;
				this.#maybeResize();
			}
		}
		return this;
	}

	// ghash.c g_hash_table_remove (remove_internal)
	override delete(key: string): boolean {
		const { index } = this.#lookupNode(key);
		if (!hashIsReal(this.#hashes[index])) return false;
		this.#removeNode(index);
		this.#maybeResize();
		super.delete(key);
		return true;
	}

	// ghash.c g_hash_table_remove_all: the tables have destroy notifies, so
	// remove_all_nodes sets up fresh storage unless the table is empty.
	override clear(): void {
		if (this.#nnodes !== 0) {
			this.#nnodes = 0;
			this.#noccupied = 0;
			this.#setupStorage();
		}
		this.#maybeResize();
		super.clear();
	}

	// ghash.c g_hash_table_iter_next: bucket order.
	override *entries(): MapIterator<[string, V]> {
		for (let i = 0; i < this.#size; i++) {
			if (hashIsReal(this.#hashes[i])) yield [this.#keys[i]!, this.#values[i]!];
		}
	}
	override *keys(): MapIterator<string> {
		for (const [key] of this.entries()) yield key;
	}
	override *values(): MapIterator<V> {
		for (const [, value] of this.entries()) yield value;
	}
	override [Symbol.iterator](): MapIterator<[string, V]> {
		return this.entries();
	}
	override forEach(callback: (value: V, key: string, map: Map<string, V>) => void, thisArg?: unknown): void {
		for (const [key, value] of this.entries()) callback.call(thisArg, value, key, this);
	}
}
