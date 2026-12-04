// GLib 2.86, glib/ghash.c: g_str_hash, insertion and resize of a
// GHashTable, kept only to reproduce its iteration order.
// LGPL-2.1-or-later, copyright 1995-1997 Peter Mattis, Spencer Kimball and Josh MacDonald.
// GetAllProperties builds its a{sv} reply by iterating a g_str_hash table,
// so the wire order of the reply follows the bucket layout below.

const minShift = 3;
const primeMod = [1, 2, 3, 7, 13, 31, 61, 127, 251, 509, 1021, 2039, 4093, 8191, 16381, 32749, 65521,
	131071, 262139, 524287, 1048573, 2097143, 4194301, 8388593, 16777213, 33554393, 67108859, 134217689,
	268435399, 536870909, 1073741789, 2147483647];
const encoder = new TextEncoder();

// g_str_hash walks the bytes as signed char.
export function strHash(key: string): number {
	let h = 5381;
	for (const byte of encoder.encode(key)) h = (Math.imul(h, 33) + (byte << 24 >> 24)) >>> 0;
	return h;
}

export class GHashOrder<V> {
	private size = 1 << minShift;
	private mod = primeMod[minShift];
	private mask = this.size - 1;
	private nnodes = 0;
	private noccupied = 0;
	private hashes: number[] = new Array(this.size).fill(0);
	private keys: (string | undefined)[] = new Array(this.size);
	private values: (V | undefined)[] = new Array(this.size);

	private setShift(shift: number): void {
		this.size = 1 << shift;
		this.mod = primeMod[shift];
		this.mask = this.size - 1;
	}

	private index(hash: number): number {
		return (Math.imul(hash, 11) >>> 0) % this.mod;
	}

	private lookup(key: string, hash: number): number {
		let node = this.index(hash);
		let step = 0;
		let tombstone: number | undefined;
		while (this.hashes[node] !== 0) {
			if (this.hashes[node] === hash && this.keys[node] === key) return node;
			if (this.hashes[node] === 1 && tombstone === undefined) tombstone = node;
			step++;
			node = (node + step) & this.mask;
		}
		return tombstone ?? node;
	}

	// g_hash_table_insert: an existing key keeps its bucket and gets the new value.
	insert(key: string, value: V): void {
		let hash = strHash(key);
		if (hash < 2) hash = 2;
		const node = this.lookup(key, hash);
		const old = this.hashes[node];
		if (old >= 2) {
			this.values[node] = value;
			return;
		}
		this.hashes[node] = hash;
		this.keys[node] = key;
		this.values[node] = value;
		this.nnodes++;
		if (old === 0) {
			this.noccupied++;
			if ((this.size > this.nnodes * 4 && this.size > 1 << minShift) || this.size <= this.noccupied + Math.trunc(this.noccupied / 16)) this.resize();
		}
	}

	private resize(): void {
		const oldSize = this.size;
		let shift = 0;
		for (let n = Math.trunc(this.nnodes * 1.333); n; n >>= 1) shift++;
		this.setShift(Math.max(shift, minShift));
		if (this.size > oldSize) {
			for (let i = oldSize; i < this.size; i++) this.hashes[i] = 0;
		}
		const placed = new Set<number>();
		for (let i = 0; i < oldSize; i++) {
			let nodeHash = this.hashes[i];
			if (nodeHash < 2) {
				this.hashes[i] = 0;
				continue;
			}
			if (placed.has(i)) continue;
			this.hashes[i] = 0;
			let key = this.keys[i];
			let value = this.values[i];
			for (;;) {
				let slot = this.index(nodeHash);
				let step = 0;
				while (placed.has(slot)) {
					step++;
					slot = (slot + step) & this.mask;
				}
				placed.add(slot);
				const replaced = this.hashes[slot];
				this.hashes[slot] = nodeHash;
				if (replaced < 2) {
					this.keys[slot] = key;
					this.values[slot] = value;
					break;
				}
				nodeHash = replaced;
				const evictedKey = this.keys[slot];
				const evictedValue = this.values[slot];
				this.keys[slot] = key;
				this.values[slot] = value;
				key = evictedKey;
				value = evictedValue;
			}
		}
		this.hashes.length = this.size;
		this.keys.length = this.size;
		this.values.length = this.size;
		this.noccupied = this.nnodes;
	}

	// g_hash_table_iter_next visits buckets in index order.
	entries(): [string, V][] {
		const result: [string, V][] = [];
		for (let i = 0; i < this.size; i++) if (this.hashes[i] >= 2) result.push([this.keys[i]!, this.values[i]!]);
		return result;
	}
}
