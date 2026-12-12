// Cell allocation for regf hives, used by the boot accelerator plans to add values and keys
// (DelayedAutostart, Control\AutostartDelay, Image File Execution Options\...\PerfOptions,
// Run entries) that the in-place editor in hivePatch.ts cannot create. The hive file keeps
// its length, because the caller writes it back over the same NTFS clusters: a new cell
// comes from a free cell inside an existing hbin, or from a new hbin placed in the slack
// between the last hbin and the end of the file. Sequence numbers are never touched, so a
// clean hive stays clean; only a new hbin changes the base block (data length and checksum).

import type { RegistryHive } from './hivePatch';

const HBIN_START = 0x1000;
const HBIN_UNIT = 0x1000;
// Windows keeps value data above this in big-data (db) cells, which this writer does not make
const MAX_DATA = 16344;

export const REG_SZ = 1;
export const REG_EXPAND_SZ = 2;
export const REG_DWORD = 4;

function u16(b: Uint8Array, o: number): number {
	return b[o] | (b[o + 1] << 8);
}

function u32(b: Uint8Array, o: number): number {
	return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function i32(b: Uint8Array, o: number): number {
	return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
}

function w16(b: Uint8Array, o: number, v: number): void {
	b[o] = v & 0xff;
	b[o + 1] = (v >>> 8) & 0xff;
}

function w32(b: Uint8Array, o: number, v: number): void {
	b[o] = v & 0xff;
	b[o + 1] = (v >>> 8) & 0xff;
	b[o + 2] = (v >>> 16) & 0xff;
	b[o + 3] = (v >>> 24) & 0xff;
}

function upper(s: string): string {
	return s.toUpperCase();
}

// the order Windows keeps subkey lists in (it binary-searches them): upcased UTF-16 code units
function compareNames(a: string, b: string): number {
	const x = upper(a);
	const y = upper(b);
	const n = Math.min(x.length, y.length);
	for (let i = 0; i < n; i++) {
		const d = x.charCodeAt(i) - y.charCodeAt(i);
		if (d !== 0) return d;
	}
	return x.length - y.length;
}

// 'lh' leaf hash: h = h * 37 + upcase(c) over the name
export function lhHash(name: string): number {
	let h = 0;
	for (const c of upper(name)) h = (Math.imul(h, 37) + c.charCodeAt(0)) >>> 0;
	return h;
}

export function utf16z(s: string): Uint8Array {
	const out = new Uint8Array((s.length + 1) * 2);
	for (let i = 0; i < s.length; i++) w16(out, i * 2, s.charCodeAt(i));
	return out;
}

export function dwordBytes(v: number): Uint8Array {
	const out = new Uint8Array(4);
	w32(out, 0, v >>> 0);
	return out;
}

// base block checksum: XOR of the first 127 dwords, with 0 and 0xffffffff remapped
export function baseBlockChecksum(b: Uint8Array): number {
	let x = 0;
	for (let o = 0; o < 0x1fc; o += 4) x = (x ^ u32(b, o)) >>> 0;
	if (x === 0xffffffff) return 0xfffffffe;
	if (x === 0) return 1;
	return x;
}

function isLatin1(s: string): boolean {
	for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0xff) return false;
	return true;
}

// FILETIME for the key timestamps of keys and values this writer touches
function nowFiletime(): [number, number] {
	const t = BigInt(Date.now()) * 10000n + 116444736000000000n;
	return [Number(t & 0xffffffffn), Number(t >> 32n)];
}

export class HiveWriter {
	readonly hive: RegistryHive;
	readonly bytes: Uint8Array;
	private readonly stamp = nowFiletime();

	constructor(hive: RegistryHive) {
		if (!hive.clean) throw new Error('hive: dirty (sequence numbers differ)');
		this.hive = hive;
		this.bytes = hive.bytes;
	}

	get dataLength(): number {
		return u32(this.bytes, 0x28);
	}

	get minorVersion(): number {
		return u32(this.bytes, 0x18);
	}

	private at(cell: number): number {
		return HBIN_START + cell;
	}

	private payload(cell: number): number {
		return HBIN_START + cell + 4;
	}

	private touch(offset: number, length: number, note: string): void {
		this.hive.edits.push({ offset, length, note });
	}

	private stampKey(key: number): void {
		const nk = this.payload(key);
		w32(this.bytes, nk + 4, this.stamp[0]);
		w32(this.bytes, nk + 8, this.stamp[1]);
		this.touch(nk + 4, 8, 'key timestamp');
	}

	// every cell of the hive in file order: [cell offset, size (negative when allocated)]
	*cells(): Generator<[number, number]> {
		const b = this.bytes;
		const end = HBIN_START + this.dataLength;
		for (let hb = HBIN_START; hb < end; ) {
			if (u32(b, hb) !== 0x6e696268) throw new Error(`hive: no hbin at 0x${hb.toString(16)}`);
			const size = u32(b, hb + 8);
			if (size < HBIN_UNIT || size % HBIN_UNIT !== 0 || hb + size > end) throw new Error(`hive: bad hbin size at 0x${hb.toString(16)}`);
			for (let c = hb + 0x20; c < hb + size; ) {
				const s = i32(b, c);
				const len = Math.abs(s);
				if (len < 8 || len % 8 !== 0 || c + len > hb + size) throw new Error(`hive: bad cell at 0x${(c - HBIN_START).toString(16)}`);
				yield [c - HBIN_START, s];
				c += len;
			}
			hb += size;
		}
	}

	freeBytes(): number {
		let n = 0;
		for (const [, s] of this.cells()) if (s > 0) n += s;
		return n;
	}

	// room left for new hbins between the last hbin and the end of the file
	slackBytes(): number {
		return this.bytes.length - HBIN_START - this.dataLength;
	}

	// returns a zeroed, allocated cell with room for `payloadBytes`
	alloc(payloadBytes: number): number {
		const need = (payloadBytes + 4 + 7) & ~7;
		const b = this.bytes;
		let found = -1;
		let foundSize = 0;
		for (const [cell, s] of this.cells()) {
			if (s >= need && (found < 0 || s < foundSize)) {
				found = cell;
				foundSize = s;
				if (s === need) break;
			}
		}
		if (found < 0) {
			found = this.appendHbin(need);
			foundSize = i32(b, this.at(found));
		}
		const o = this.at(found);
		// a remainder too small for a cell stays with the allocation
		const take = foundSize - need >= 16 ? need : foundSize;
		if (take < foundSize) {
			w32(b, o + take, foundSize - take);
			this.touch(o + take, 4, 'free cell split');
		}
		b.fill(0, o + 4, o + take);
		w32(b, o, -take);
		this.touch(o, take, `alloc ${take} bytes`);
		return found;
	}

	private appendHbin(need: number): number {
		const b = this.bytes;
		const size = Math.ceil((need + 0x20) / HBIN_UNIT) * HBIN_UNIT;
		const rel = this.dataLength;
		const hb = HBIN_START + rel;
		if (hb + size > b.length) throw new Error(`hive: no free cell of ${need} bytes and only ${this.slackBytes()} bytes of file slack for a new hbin`);
		b.fill(0, hb, hb + size);
		w32(b, hb, 0x6e696268);
		w32(b, hb + 4, rel);
		w32(b, hb + 8, size);
		w32(b, hb + 0x20, size - 0x20);
		this.touch(hb, size, `new hbin at 0x${rel.toString(16)}`);
		w32(b, 0x28, rel + size);
		w32(b, 0x1fc, baseBlockChecksum(b));
		this.touch(0, 0x200, 'base block data length and checksum');
		return rel + 0x20;
	}

	// marks a cell free and merges it with free neighbours in the same hbin
	free(cell: number): void {
		const b = this.bytes;
		let prev: [number, number] | null = null;
		let hbEnd = 0;
		const end = HBIN_START + this.dataLength;
		for (let hb = HBIN_START; hb < end; hb += u32(b, hb + 8)) {
			if (this.at(cell) < hb || this.at(cell) >= hb + u32(b, hb + 8)) continue;
			hbEnd = hb + u32(b, hb + 8);
			for (let c = hb + 0x20; c < this.at(cell); c += Math.abs(i32(b, c))) prev = [c, i32(b, c)];
			break;
		}
		let start = this.at(cell);
		let size = -i32(b, start);
		if (size <= 0) throw new Error(`hive: cell 0x${cell.toString(16)} is not allocated`);
		const next = start + size;
		if (next < hbEnd && i32(b, next) > 0) size += i32(b, next);
		if (prev && prev[1] > 0 && prev[0] + prev[1] === start) {
			start = prev[0];
			size += prev[1];
		}
		w32(b, start, size);
		this.touch(start, 4, 'free cell');
	}

	private cellSize(cell: number): number {
		return -i32(this.bytes, this.at(cell));
	}

	// keeps `cell` when `payloadBytes` fits, otherwise moves its payload to a new cell
	private grow(cell: number, payloadBytes: number, oldBytes: number): number {
		if (cell !== 0xffffffff && this.cellSize(cell) - 4 >= payloadBytes) return cell;
		const fresh = this.alloc(payloadBytes);
		if (cell !== 0xffffffff) {
			this.bytes.copyWithin(this.payload(fresh), this.payload(cell), this.payload(cell) + oldBytes);
			this.free(cell);
		}
		return fresh;
	}

	private keyFieldMax(nk: number, field: number, v: number, low16 = false): void {
		const b = this.bytes;
		const cur = low16 ? u16(b, nk + field) : u32(b, nk + field);
		if (v <= cur) return;
		if (low16) w16(b, nk + field, v);
		else w32(b, nk + field, v);
		this.touch(nk + field, 4, 'key max length');
	}

	// writes (creating or replacing) a value under an existing key cell
	setValue(key: number, name: string, type: number, data: Uint8Array): void {
		if (data.length > MAX_DATA) throw new Error(`hive: ${data.length} bytes of value data needs a big-data cell`);
		const b = this.bytes;
		const existing = this.hive.values(key).find((v) => v.name.toLowerCase() === name.toLowerCase());
		let vkCell: number;
		if (existing) {
			vkCell = existing.cell;
			const vk = this.payload(vkCell);
			if (!existing.inline && existing.size > 0 && existing.size <= MAX_DATA) {
				const old = u32(b, vk + 8);
				if (data.length > 4 && this.cellSize(old) - 4 >= data.length) {
					b.set(data, this.payload(old));
					this.touch(this.payload(old), data.length, `${name} data`);
				} else {
					this.free(old);
					this.writeData(vkCell, data);
				}
			} else {
				this.writeData(vkCell, data);
			}
			w32(b, vk + 0x0c, type);
			this.touch(vk, 0x14, `${name} vk`);
		} else {
			const latin = isLatin1(name);
			const nameBytes = latin ? name.length : name.length * 2;
			vkCell = this.alloc(0x14 + nameBytes);
			const vk = this.payload(vkCell);
			b[vk] = 0x76;
			b[vk + 1] = 0x6b;
			w16(b, vk + 2, nameBytes);
			w32(b, vk + 0x0c, type);
			w16(b, vk + 0x10, latin ? 1 : 0);
			for (let i = 0; i < name.length; i++) {
				if (latin) b[vk + 0x14 + i] = name.charCodeAt(i);
				else w16(b, vk + 0x14 + i * 2, name.charCodeAt(i));
			}
			this.writeData(vkCell, data);
			const nk = this.payload(key);
			const count = u32(b, nk + 0x24);
			const list = count === 0 ? 0xffffffff : u32(b, nk + 0x28);
			const grown = this.grow(list, (count + 1) * 4, count * 4);
			w32(b, this.payload(grown) + count * 4, vkCell);
			this.touch(this.payload(grown), (count + 1) * 4, `${name} in value list`);
			w32(b, nk + 0x24, count + 1);
			w32(b, nk + 0x28, grown);
			this.touch(nk + 0x24, 8, 'value count and list');
			this.keyFieldMax(nk, 0x3c, name.length * 2);
		}
		this.keyFieldMax(this.payload(key), 0x40, data.length);
		this.stampKey(key);
	}

	private writeData(vkCell: number, data: Uint8Array): void {
		const b = this.bytes;
		const vk = this.payload(vkCell);
		if (data.length <= 4) {
			w32(b, vk + 8, 0);
			b.set(data, vk + 8);
			w32(b, vk + 4, (data.length | 0x80000000) >>> 0);
		} else {
			const cell = this.alloc(data.length);
			b.set(data, this.payload(cell));
			w32(b, vk + 4, data.length);
			w32(b, vk + 8, cell);
		}
		this.touch(vk + 4, 8, 'value data');
	}

	setDword(key: number, name: string, v: number): void {
		this.setValue(key, name, REG_DWORD, dwordBytes(v));
	}

	setString(key: number, name: string, s: string, type = REG_SZ): void {
		this.setValue(key, name, type, utf16z(s));
	}

	// key cell for `path`, creating each missing key with its parent's security descriptor
	ensureKey(path: string): number {
		let cell = this.hive.rootCell;
		for (const part of path.split('\\').filter(Boolean)) {
			const next = this.hive.subkeys(cell).find((k) => k.name.toLowerCase() === part.toLowerCase());
			cell = next ? next.cell : this.createKey(cell, part);
		}
		return cell;
	}

	createKey(parent: number, name: string): number {
		if (!/^[\x20-\x5b\x5d-\x7e]{1,255}$/.test(name)) throw new Error(`hive: unsupported key name ${JSON.stringify(name)}`);
		const b = this.bytes;
		const pk = this.payload(parent);
		const cell = this.alloc(0x4c + name.length);
		const nk = this.payload(cell);
		b[nk] = 0x6e;
		b[nk + 1] = 0x6b;
		// KEY_COMP_NAME: the name is stored as single bytes
		w16(b, nk + 2, 0x20);
		w32(b, nk + 4, this.stamp[0]);
		w32(b, nk + 8, this.stamp[1]);
		w32(b, nk + 0x10, parent);
		w32(b, nk + 0x1c, 0xffffffff);
		w32(b, nk + 0x20, 0xffffffff);
		w32(b, nk + 0x28, 0xffffffff);
		const sk = u32(b, pk + 0x2c);
		w32(b, nk + 0x2c, sk);
		w32(b, nk + 0x30, 0xffffffff);
		w16(b, nk + 0x48, name.length);
		for (let i = 0; i < name.length; i++) b[nk + 0x4c + i] = name.charCodeAt(i);
		this.touch(nk, 0x4c + name.length, `key ${name}`);
		if (sk !== 0xffffffff) {
			const sp = this.payload(sk);
			if (b[sp] !== 0x73 || b[sp + 1] !== 0x6b) throw new Error('hive: parent security cell is not sk');
			w32(b, sp + 0x0c, u32(b, sp + 0x0c) + 1);
			this.touch(sp + 0x0c, 4, 'sk reference count');
		}
		this.insertSubkey(parent, cell, name);
		return cell;
	}

	private listSig(cell: number): string {
		const p = this.payload(cell);
		return String.fromCharCode(this.bytes[p], this.bytes[p + 1]);
	}

	private leafEntry(sig: string, cell: number, name: string): Uint8Array {
		const e = new Uint8Array(sig === 'li' ? 4 : 8);
		w32(e, 0, cell);
		if (sig === 'lh') w32(e, 4, lhHash(name));
		else if (sig === 'lf') for (let i = 0; i < 4 && i < name.length; i++) e[4 + i] = name.charCodeAt(i);
		return e;
	}

	private leafNames(leaf: number): string[] {
		const p = this.payload(leaf);
		const n = u16(this.bytes, p + 2);
		const stride = this.listSig(leaf) === 'li' ? 4 : 8;
		const out: string[] = [];
		for (let i = 0; i < n; i++) {
			const sub = u32(this.bytes, p + 4 + i * stride);
			out.push(this.hive.subkeys(this.parentOf(sub)).find((k) => k.cell === sub)?.name ?? '');
		}
		return out;
	}

	private parentOf(key: number): number {
		return u32(this.bytes, this.payload(key) + 0x10);
	}

	// inserts into a leaf list in sorted position; returns the (possibly moved) leaf cell
	private leafInsert(leaf: number, sub: number, name: string): number {
		const b = this.bytes;
		const sig = this.listSig(leaf);
		const stride = sig === 'li' ? 4 : 8;
		const p = this.payload(leaf);
		const n = u16(b, p + 2);
		const names = this.leafNames(leaf);
		let at = names.findIndex((x) => compareNames(name, x) < 0);
		if (at < 0) at = n;
		const grown = this.grow(leaf, 4 + (n + 1) * stride, 4 + n * stride);
		const g = this.payload(grown);
		b.copyWithin(g + 4 + (at + 1) * stride, g + 4 + at * stride, g + 4 + n * stride);
		b.set(this.leafEntry(sig, sub, name), g + 4 + at * stride);
		w16(b, g + 2, n + 1);
		this.touch(g, 4 + (n + 1) * stride, `subkey list ${sig} +${name}`);
		return grown;
	}

	private insertSubkey(parent: number, sub: number, name: string): void {
		const b = this.bytes;
		const pk = this.payload(parent);
		const count = u32(b, pk + 0x14);
		const list = u32(b, pk + 0x1c);
		let newList: number;
		if (count === 0 || list === 0xffffffff) {
			const sig = this.minorVersion >= 5 ? 'lh' : this.minorVersion >= 3 ? 'lf' : 'li';
			newList = this.alloc(4 + (sig === 'li' ? 4 : 8));
			const p = this.payload(newList);
			b[p] = sig.charCodeAt(0);
			b[p + 1] = sig.charCodeAt(1);
			w16(b, p + 2, 1);
			b.set(this.leafEntry(sig, sub, name), p + 4);
			this.touch(p, 12, `subkey list ${sig} ${name}`);
		} else if (this.listSig(list) === 'ri') {
			const p = this.payload(list);
			const n = u16(b, p + 2);
			let pick = n - 1;
			for (let i = 0; i < n; i++) {
				const names = this.leafNames(u32(b, p + 4 + i * 4));
				if (names.length && compareNames(name, names[names.length - 1]) <= 0) {
					pick = i;
					break;
				}
			}
			const leaf = u32(b, p + 4 + pick * 4);
			const moved = this.leafInsert(leaf, sub, name);
			if (moved !== leaf) {
				w32(b, p + 4 + pick * 4, moved);
				this.touch(p + 4 + pick * 4, 4, 'ri leaf pointer');
			}
			newList = list;
		} else {
			newList = this.leafInsert(list, sub, name);
		}
		w32(b, pk + 0x14, count + 1);
		w32(b, pk + 0x1c, newList);
		this.touch(pk + 0x14, 12, 'subkey count and list');
		this.keyFieldMax(pk, 0x34, name.length * 2, true);
		this.stampKey(parent);
	}
}

// Structural check of a hive: hbins tile the data area, cells tile each hbin, and every key
// reachable from the root points at allocated nk, list, vk, data and sk cells. Returns the
// problems found (empty when the hive is consistent).
export function checkHive(hive: RegistryHive): string[] {
	const b = hive.bytes;
	const problems: string[] = [];
	const w = new HiveWriter(hive);
	const allocated = new Set<number>();
	try {
		for (const [cell, s] of w.cells()) if (s < 0) allocated.add(cell);
	} catch (e) {
		return [(e as Error).message];
	}
	if (u32(b, 0x1fc) !== baseBlockChecksum(b)) problems.push('base block checksum');
	const need = (cell: number, what: string, sig?: string): boolean => {
		if (!allocated.has(cell)) {
			problems.push(`${what}: cell 0x${cell.toString(16)} not allocated`);
			return false;
		}
		if (sig) {
			const p = HBIN_START + cell + 4;
			if (String.fromCharCode(b[p], b[p + 1]) !== sig) {
				problems.push(`${what}: cell 0x${cell.toString(16)} is not ${sig}`);
				return false;
			}
		}
		return true;
	};
	const walk = (key: number, path: string, depth: number): void => {
		if (depth > 64 || !need(key, path || '\\', 'nk')) return;
		const nk = HBIN_START + key + 4;
		const sk = u32(b, nk + 0x2c);
		if (sk !== 0xffffffff) need(sk, `${path} security`, 'sk');
		const vcount = u32(b, nk + 0x24);
		if (vcount > 0 && need(u32(b, nk + 0x28), `${path} value list`)) {
			for (const v of hive.values(key)) {
				if (!need(v.cell, `${path}\\${v.name}`, 'vk')) continue;
				if (!v.inline && v.size > 0 && v.size <= MAX_DATA) need(u32(b, HBIN_START + v.cell + 4 + 8), `${path}\\${v.name} data`);
			}
			if (hive.values(key).length !== vcount) problems.push(`${path}: ${vcount} values listed, ${hive.values(key).length} readable`);
		}
		const subs = hive.subkeys(key);
		if (subs.length !== u32(b, nk + 0x14)) problems.push(`${path}: subkey count ${u32(b, nk + 0x14)} but ${subs.length} listed`);
		for (let i = 1; i < subs.length; i++) {
			if (compareNames(subs[i - 1].name, subs[i].name) >= 0) problems.push(`${path}: subkeys out of order at ${subs[i].name}`);
		}
		for (const s of subs) {
			if (u32(b, HBIN_START + s.cell + 4 + 0x10) !== key) problems.push(`${path}\\${s.name}: parent link`);
			walk(s.cell, `${path}\\${s.name}`, depth + 1);
		}
	};
	walk(hive.rootCell, '', 0);
	return problems;
}
