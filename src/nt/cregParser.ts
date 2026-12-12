// Windows 95, 98 and ME registry files (SYSTEM.DAT, USER.DAT, CLASSES.DAT): the CREG format.
// A CREG file is a header, an RGKN block with one fixed-size entry per key (parent, first
// child and next sibling offsets, plus the number of the RGDB block and the record inside it
// that hold the key's name and values), then the RGDB data blocks. Keys are read lazily,
// like regf hives in regfParser.ts, and mounted where Windows 9x shows them.

import { mountRegfHiveLazy } from './regfParser';
import type { NtRegistry, RegLazySource } from './registry';
import { RegValueType, type RegValue } from './types';

const CREG = 0x4745_5243; // 'CREG' read little-endian
const RGKN = 0x4e4b_4752;
const RGDB = 0x4244_4752;
const NONE = 0xffff_ffff;
const RGKN_ENTRY = 0x1c;
const RGDB_HEADER = 0x20;

export function isCregHive(bytes: Uint8Array): boolean {
	return bytes.byteLength >= 0x40 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) === CREG;
}

// the file's Windows-1252 bytes; names and REG_SZ data are stored in the ANSI code page
function ansi(bytes: Uint8Array, start: number, len: number): string {
	let s = '';
	for (let i = 0; i < len; i++) {
		const b = bytes[start + i];
		if (b === 0) break;
		s += String.fromCharCode(b);
	}
	return s;
}

interface CregRecord {
	name: string;
	valuesOffset: number;
	valueCount: number;
	end: number;
}

export class CregLazyHive {
	private readonly bytes: Uint8Array;
	private readonly view: DataView;
	private readonly rgkn: number;
	readonly rootOffset: number;
	// (block << 16 | id) -> record, built on first use
	private records: Map<number, CregRecord> | null = null;

	constructor(bytes: Uint8Array) {
		if (!isCregHive(bytes)) throw new Error('Invalid Windows 9x registry file: missing CREG signature');
		this.bytes = bytes;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.rgkn = 0x20;
		if (this.view.getUint32(this.rgkn, true) !== RGKN) throw new Error('Invalid Windows 9x registry file: missing RGKN block');
		this.rootOffset = this.view.getUint32(this.rgkn + 8, true);
	}

	private u32(off: number): number {
		return off + 4 <= this.bytes.byteLength ? this.view.getUint32(off, true) : NONE;
	}

	private u16(off: number): number {
		return off + 2 <= this.bytes.byteLength ? this.view.getUint16(off, true) : 0xffff;
	}

	private index(): Map<number, CregRecord> {
		if (this.records) return this.records;
		const map = new Map<number, CregRecord>();
		const rgknSize = this.u32(this.rgkn + 4);
		let block = this.u32(0x08);
		if (block === NONE || block < this.rgkn + rgknSize) block = this.rgkn + rgknSize;
		const blocks = this.u16(0x10);
		for (let b = 0; b < blocks && block + RGDB_HEADER <= this.bytes.byteLength; b++) {
			if (this.u32(block) !== RGDB) break;
			const size = this.u32(block + 4);
			if (size < RGDB_HEADER || size === NONE) break;
			const end = Math.min(this.bytes.byteLength, block + size);
			let off = block + RGDB_HEADER;
			while (off + 0x14 <= end) {
				const recSize = this.u32(off);
				if (recSize < 0x14 || recSize === NONE || off + recSize > end) break;
				const id = this.u16(off + 4);
				const blockNo = this.u16(off + 6);
				if (id !== 0xffff) {
					const nameLen = this.u16(off + 0x0c);
					map.set(((blockNo << 16) | id) >>> 0, {
						name: ansi(this.bytes, off + 0x14, nameLen),
						valuesOffset: off + 0x14 + nameLen,
						valueCount: this.u16(off + 0x0e),
						end: off + recSize,
					});
				}
				off += recSize;
			}
			block += size;
		}
		this.records = map;
		return map;
	}

	private record(entry: number): CregRecord | undefined {
		const at = this.rgkn + entry;
		const id = this.u16(at + 0x18);
		const blockNo = this.u16(at + 0x1a);
		if (id === 0xffff) return undefined;
		return this.index().get(((blockNo << 16) | id) >>> 0);
	}

	children(entry: number): Array<{ name: string; offset: number }> {
		const out: Array<{ name: string; offset: number }> = [];
		let child = this.u32(this.rgkn + entry + 0x10);
		const seen = new Set<number>();
		while (child !== NONE && !seen.has(child) && this.rgkn + child + RGKN_ENTRY <= this.bytes.byteLength) {
			seen.add(child);
			const rec = this.record(child);
			if (rec?.name) out.push({ name: rec.name, offset: child });
			child = this.u32(this.rgkn + child + 0x14);
		}
		return out;
	}

	values(entry: number): Array<{ name: string; value: RegValue }> {
		const rec = this.record(entry);
		if (!rec) return [];
		const out: Array<{ name: string; value: RegValue }> = [];
		let off = rec.valuesOffset;
		for (let i = 0; i < rec.valueCount && off + 0x0c <= rec.end; i++) {
			const type = this.u32(off);
			const nameLen = this.u16(off + 8);
			const dataLen = this.u16(off + 0x0a);
			const dataAt = off + 0x0c + nameLen;
			if (dataAt + dataLen > rec.end) break;
			const name = ansi(this.bytes, off + 0x0c, nameLen);
			const data = this.bytes.subarray(dataAt, dataAt + dataLen);
			out.push({ name, value: this.decode(type, data) });
			off = dataAt + dataLen;
		}
		return out;
	}

	private decode(type: number, data: Uint8Array): RegValue {
		switch (type) {
			case RegValueType.REG_SZ:
			case RegValueType.REG_EXPAND_SZ:
				return { type, data: ansi(data, 0, data.byteLength) } as RegValue;
			case RegValueType.REG_DWORD:
				if (data.byteLength >= 4) return { type: RegValueType.REG_DWORD, data: new DataView(data.buffer, data.byteOffset, 4).getUint32(0, true) } as RegValue;
				break;
			case RegValueType.REG_MULTI_SZ:
				return { type, data: ansi(data, 0, data.byteLength).length ? [...new TextDecoder('latin1').decode(data).split('\0').filter(Boolean)] : [] } as RegValue;
		}
		return { type: RegValueType.REG_BINARY, data: new Uint8Array(data) } as RegValue;
	}

	source(entry: number): RegLazySource {
		return {
			load: () => ({
				values: this.values(entry),
				subkeys: this.children(entry).map((c) => ({ name: c.name, source: this.source(c.offset) })),
			}),
		};
	}
}

// SYSTEM.DAT is HKEY_LOCAL_MACHINE, USER.DAT is HKEY_USERS (its .DEFAULT, or the one profile
// in it, is HKEY_CURRENT_USER), and Windows ME's CLASSES.DAT is SOFTWARE\Classes; in every
// case HKEY_CLASSES_ROOT is HKLM\SOFTWARE\Classes
export function mountCregHiveLazy(registry: NtRegistry, fileName: string, bytes: Uint8Array): { mountPoint: string; keysMounted: number } {
	const hive = new CregLazyHive(bytes);
	const base = fileName.replace(/^.*[/\\]/, '').toUpperCase();
	const top = hive.children(hive.rootOffset);
	const find = (list: Array<{ name: string; offset: number }>, name: string) => list.find((c) => c.name.toLowerCase() === name);
	if (base.startsWith('USER')) {
		registry.attachLazySource('HKU', hive.source(hive.rootOffset));
		const current = find(top, '.default') ?? top[0];
		if (current) registry.attachLazySource('HKCU', hive.source(current.offset));
		return { mountPoint: 'HKU', keysMounted: top.length };
	}
	if (base.startsWith('CLASSES')) {
		registry.attachLazySource('HKLM\\SOFTWARE\\Classes', hive.source(hive.rootOffset));
		registry.attachLazySource('HKCR', hive.source(hive.rootOffset));
		return { mountPoint: 'HKLM\\SOFTWARE\\Classes', keysMounted: top.length };
	}
	registry.attachLazySource('HKLM', hive.source(hive.rootOffset));
	const software = find(top, 'software');
	const classes = software ? find(hive.children(software.offset), 'classes') : undefined;
	if (classes) registry.attachLazySource('HKCR', hive.source(classes.offset));
	return { mountPoint: 'HKLM', keysMounted: top.length };
}

// a CREG file's mount point is "CREG:<file name>", since where it goes depends on which file
// it is; every other mount point is a regf hive's
export const CREG_MOUNT_PREFIX = 'CREG:';

export function mountAnyHiveLazy(registry: NtRegistry, mountPoint: string, bytes: Uint8Array): { mountPoint: string; keysMounted: number; valuesMounted: number } {
	if (isCregHive(bytes)) {
		const res = mountCregHiveLazy(registry, mountPoint.startsWith(CREG_MOUNT_PREFIX) ? mountPoint.slice(CREG_MOUNT_PREFIX.length) : mountPoint, bytes);
		return { ...res, valuesMounted: 0 };
	}
	return mountRegfHiveLazy(registry, mountPoint, bytes);
}
