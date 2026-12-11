// Windows NT binary registry hive (regf) parser and NtRegistry mounter.
// Parses real regf base blocks, hbin cells, nk keys, lf/lh/li/ri subkey lists,
// vk values (inline, normal, and db big-data segments), and mounts them into NtRegistry.

import type { NtRegistry, RegLazySource } from './registry';
import { RegValueType, type RegValue } from './types';

const REGF_SIGNATURE = 0x66676572; // 'regf' LE
const HIVE_BINS_OFFSET = 0x1000;
const INVALID_CELL_OFFSET = 0xffffffff;

const SIG_NK = 0x6b6e; // 'nk'
const SIG_VK = 0x6b76; // 'vk'
const SIG_LF = 0x666c; // 'lf'
const SIG_LH = 0x686c; // 'lh'
const SIG_LI = 0x696c; // 'li'
const SIG_RI = 0x6972; // 'ri'
const SIG_DB = 0x6264; // 'db'

const NK_FLAG_COMP_NAME = 0x0020;
const VK_FLAG_COMP_NAME = 0x0001;
const VK_DATA_INLINE_MASK = 0x80000000;

export interface RegfHeader {
	primarySeq: number;
	secondarySeq: number;
	lastWrittenFiletime: bigint;
	majorVersion: number;
	minorVersion: number;
	fileType: number;
	fileFormat: number;
	rootCellOffset: number;
	hiveBinsDataSize: number;
	clusteringFactor: number;
	fileName: string;
}

export interface ParsedRegfValue {
	name: string;
	rawType: number;
	value: RegValue;
}

export interface ParsedRegfKey {
	name: string;
	lastWrittenFiletime: bigint;
	subkeys: ParsedRegfKey[];
	values: ParsedRegfValue[];
}

export interface ParsedRegfStats {
	keyCount: number;
	valueCount: number;
	skippedCells: number;
}

export interface ParsedRegfHive {
	header: RegfHeader;
	root: ParsedRegfKey;
	stats: ParsedRegfStats;
}

export interface ParseRegfOptions {
	maxKeys?: number;
	maxDepth?: number;
}

export interface MountRegfOptions {
	// True by default because real Windows hives use a synthetic root key name
	// (such as CMI-CreateHive{...} or $$$PROTO.HIV) that maps directly onto the mount point.
	skipRootName?: boolean;
	// Populate HKLM\SYSTEM\CurrentControlSet from ControlSet00N when mounting a SYSTEM hive.
	aliasCurrentControlSet?: boolean;
}

export interface MountRegfResult {
	mountPoint: string;
	keysMounted: number;
	valuesMounted: number;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
	const end = Math.min(bytes.length, offset + length);
	let out = '';
	for (let i = offset; i < end; i++) {
		out += String.fromCharCode(bytes[i]);
	}
	return out;
}

function readUtf16Le(bytes: Uint8Array, offset: number, byteLength: number, stopAtNull = true): string {
	const end = Math.min(bytes.length, offset + byteLength);
	let out = '';
	for (let i = offset; i + 1 < end; i += 2) {
		const code = bytes[i] | (bytes[i + 1] << 8);
		if (stopAtNull && code === 0) break;
		out += String.fromCharCode(code);
	}
	return out;
}

function decodeMultiSzBytes(bytes: Uint8Array): string[] {
	const result: string[] = [];
	let cur = '';
	for (let i = 0; i + 1 < bytes.length; i += 2) {
		const code = bytes[i] | (bytes[i + 1] << 8);
		if (code === 0) {
			if (cur.length === 0) break;
			result.push(cur);
			cur = '';
		} else {
			cur += String.fromCharCode(code);
		}
	}
	return result;
}

export function isRegfHive(bytes: Uint8Array): boolean {
	if (bytes.byteLength < HIVE_BINS_OFFSET) return false;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return view.getUint32(0, true) === REGF_SIGNATURE;
}

function getCellPayload(
	bytes: Uint8Array,
	view: DataView,
	cellOffset: number,
): { offset: number; length: number } | null {
	if (cellOffset === INVALID_CELL_OFFSET || cellOffset > 0x7fffffff) return null;
	const fileOffset = HIVE_BINS_OFFSET + cellOffset;
	if (fileOffset < HIVE_BINS_OFFSET || fileOffset + 4 > bytes.byteLength) return null;
	const rawSize = view.getInt32(fileOffset, true);
	// Allocated cells store negative sizes; positive sizes mark free cells.
	if (rawSize >= 0) return null;
	const totalSize = -rawSize;
	if (totalSize < 4 || fileOffset + totalSize > bytes.byteLength) return null;
	return { offset: fileOffset + 4, length: totalSize - 4 };
}

function decodeRegValue(rawType: number, data: Uint8Array): RegValue {
	switch (rawType) {
		case RegValueType.REG_NONE:
			return { type: RegValueType.REG_NONE, data: new Uint8Array(data) };
		case RegValueType.REG_SZ:
			return { type: RegValueType.REG_SZ, data: readUtf16Le(data, 0, data.byteLength, true) };
		case RegValueType.REG_EXPAND_SZ:
			return { type: RegValueType.REG_EXPAND_SZ, data: readUtf16Le(data, 0, data.byteLength, true) };
		case RegValueType.REG_DWORD: {
			if (data.byteLength < 4) return { type: RegValueType.REG_DWORD, data: 0 };
			const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
			return { type: RegValueType.REG_DWORD, data: dv.getUint32(0, true) };
		}
		case 5: {
			// REG_DWORD_BIG_ENDIAN
			if (data.byteLength < 4) return { type: RegValueType.REG_DWORD, data: 0 };
			const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
			return { type: RegValueType.REG_DWORD, data: dv.getUint32(0, false) };
		}
		case RegValueType.REG_MULTI_SZ:
			return { type: RegValueType.REG_MULTI_SZ, data: decodeMultiSzBytes(data) };
		case RegValueType.REG_QWORD: {
			if (data.byteLength < 8) return { type: RegValueType.REG_QWORD, data: 0n };
			const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
			return { type: RegValueType.REG_QWORD, data: dv.getBigUint64(0, true) };
		}
		case RegValueType.REG_BINARY:
		default:
			return { type: RegValueType.REG_BINARY, data: new Uint8Array(data) };
	}
}

function readBigDataBytes(
	bytes: Uint8Array,
	view: DataView,
	dbOffset: number,
	dbLength: number,
	expectedSize: number,
): Uint8Array | null {
	if (dbLength < 8) return null;
	if (view.getUint16(dbOffset, true) !== SIG_DB) return null;
	const segCount = view.getUint16(dbOffset + 2, true);
	const segListOffset = view.getUint32(dbOffset + 4, true);
	const segListCell = getCellPayload(bytes, view, segListOffset);
	if (!segListCell || segListCell.length < segCount * 4) return null;

	const out = new Uint8Array(expectedSize);
	let written = 0;
	for (let i = 0; i < segCount && written < expectedSize; i++) {
		const chunkCellOffset = view.getUint32(segListCell.offset + i * 4, true);
		const chunkCell = getCellPayload(bytes, view, chunkCellOffset);
		if (!chunkCell) break;
		// Each Windows regf db segment stores up to 16344 bytes (before 8-byte cell padding).
		const copyLen = Math.min(16344, chunkCell.length, expectedSize - written);
		out.set(bytes.subarray(chunkCell.offset, chunkCell.offset + copyLen), written);
		written += copyLen;
	}
	return written === expectedSize ? out : out.subarray(0, written);
}

interface RegfNkHeader {
	name: string;
	lastWrittenFiletime: bigint;
	subkeysCount: number;
	subkeysListOffset: number;
	valuesCount: number;
	valuesListOffset: number;
}

function readNkHeader(bytes: Uint8Array, view: DataView, cellOffset: number): RegfNkHeader | null {
	const cell = getCellPayload(bytes, view, cellOffset);
	if (!cell || cell.length < 0x4c) return null;
	if (view.getUint16(cell.offset, true) !== SIG_NK) return null;
	const flags = view.getUint16(cell.offset + 0x02, true);
	const nameLen = view.getUint16(cell.offset + 0x48, true);
	let name = '';
	if (nameLen > 0 && cell.offset + 0x4c + nameLen <= cell.offset + cell.length) {
		name =
			(flags & NK_FLAG_COMP_NAME) !== 0
				? readAscii(bytes, cell.offset + 0x4c, nameLen)
				: readUtf16Le(bytes, cell.offset + 0x4c, nameLen, false);
	}
	return {
		name,
		lastWrittenFiletime: view.getBigUint64(cell.offset + 0x04, true),
		subkeysCount: view.getUint32(cell.offset + 0x14, true),
		subkeysListOffset: view.getUint32(cell.offset + 0x1c, true),
		valuesCount: view.getUint32(cell.offset + 0x24, true),
		valuesListOffset: view.getUint32(cell.offset + 0x28, true),
	};
}

function parseVkCell(bytes: Uint8Array, view: DataView, cellOffset: number, skip: () => void): ParsedRegfValue | null {
	const cell = getCellPayload(bytes, view, cellOffset);
	if (!cell || cell.length < 20 || view.getUint16(cell.offset, true) !== SIG_VK) {
		skip();
		return null;
	}

	const nameLen = view.getUint16(cell.offset + 0x02, true);
	const rawDataSize = view.getUint32(cell.offset + 0x04, true);
	const dataOffset = view.getUint32(cell.offset + 0x08, true);
	const rawType = view.getUint32(cell.offset + 0x0c, true);
	const flags = view.getUint16(cell.offset + 0x10, true);

	let name = '';
	if (nameLen > 0 && cell.offset + 0x14 + nameLen <= cell.offset + cell.length) {
		name =
			(flags & VK_FLAG_COMP_NAME) !== 0
				? readAscii(bytes, cell.offset + 0x14, nameLen)
				: readUtf16Le(bytes, cell.offset + 0x14, nameLen, false);
	}

	const isInline = (rawDataSize & VK_DATA_INLINE_MASK) !== 0;
	const dataSize = rawDataSize & 0x7fffffff;

	let rawBytes: Uint8Array;
	if (dataSize === 0) {
		rawBytes = new Uint8Array(0);
	} else if (isInline) {
		const inlineLen = Math.min(dataSize, 4);
		rawBytes = bytes.slice(cell.offset + 0x08, cell.offset + 0x08 + inlineLen);
	} else {
		const dataCell = getCellPayload(bytes, view, dataOffset);
		if (!dataCell) {
			skip();
			rawBytes = new Uint8Array(0);
		} else if (dataSize > 16344 && dataCell.length >= 8 && view.getUint16(dataCell.offset, true) === SIG_DB) {
			rawBytes = readBigDataBytes(bytes, view, dataCell.offset, dataCell.length, dataSize) ?? new Uint8Array(0);
		} else {
			const copyLen = Math.min(dataSize, dataCell.length);
			rawBytes = bytes.slice(dataCell.offset, dataCell.offset + copyLen);
		}
	}

	return {
		name,
		rawType,
		value: decodeRegValue(rawType, rawBytes),
	};
}

function readNkValues(bytes: Uint8Array, view: DataView, nk: RegfNkHeader, skip: () => void): ParsedRegfValue[] {
	const values: ParsedRegfValue[] = [];
	if (nk.valuesCount === 0 || nk.valuesListOffset === INVALID_CELL_OFFSET) return values;
	const valListCell = getCellPayload(bytes, view, nk.valuesListOffset);
	if (!valListCell) {
		skip();
		return values;
	}
	const maxVals = Math.min(nk.valuesCount, Math.floor(valListCell.length / 4));
	for (let i = 0; i < maxVals; i++) {
		const parsed = parseVkCell(bytes, view, view.getUint32(valListCell.offset + i * 4, true), skip);
		if (parsed) values.push(parsed);
	}
	return values;
}

function collectSubkeyOffsets(bytes: Uint8Array, view: DataView, listCellOffset: number, depth: number, skip: () => void): number[] {
	if (depth > 8) return [];
	const cell = getCellPayload(bytes, view, listCellOffset);
	if (!cell || cell.length < 4) {
		skip();
		return [];
	}
	const sig = view.getUint16(cell.offset, true);
	const count = view.getUint16(cell.offset + 2, true);
	const offsets: number[] = [];

	if (sig === SIG_LF || sig === SIG_LH) {
		const maxEntries = Math.min(count, Math.floor((cell.length - 4) / 8));
		for (let i = 0; i < maxEntries; i++) {
			offsets.push(view.getUint32(cell.offset + 4 + i * 8, true));
		}
	} else if (sig === SIG_LI) {
		const maxEntries = Math.min(count, Math.floor((cell.length - 4) / 4));
		for (let i = 0; i < maxEntries; i++) {
			offsets.push(view.getUint32(cell.offset + 4 + i * 4, true));
		}
	} else if (sig === SIG_RI) {
		const maxEntries = Math.min(count, Math.floor((cell.length - 4) / 4));
		for (let i = 0; i < maxEntries; i++) {
			const childListOffset = view.getUint32(cell.offset + 4 + i * 4, true);
			for (const off of collectSubkeyOffsets(bytes, view, childListOffset, depth + 1, skip)) offsets.push(off);
		}
	} else {
		skip();
	}
	return offsets;
}

export function parseRegfHive(bytes: Uint8Array, options: ParseRegfOptions = {}): ParsedRegfHive {
	if (!isRegfHive(bytes)) {
		throw new Error('Invalid Windows registry hive: missing regf header signature');
	}

	const maxKeys = options.maxKeys ?? 250000;
	const maxDepth = options.maxDepth ?? 64;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

	const header: RegfHeader = {
		primarySeq: view.getUint32(0x04, true),
		secondarySeq: view.getUint32(0x08, true),
		lastWrittenFiletime: view.getBigUint64(0x0c, true),
		majorVersion: view.getUint32(0x14, true),
		minorVersion: view.getUint32(0x18, true),
		fileType: view.getUint32(0x1c, true),
		fileFormat: view.getUint32(0x20, true),
		rootCellOffset: view.getUint32(0x24, true),
		hiveBinsDataSize: view.getUint32(0x28, true),
		clusteringFactor: view.getUint32(0x2c, true),
		fileName: readUtf16Le(bytes, 0x30, 64, true),
	};

	const stats: ParsedRegfStats = {
		keyCount: 0,
		valueCount: 0,
		skippedCells: 0,
	};
	const visitedKeys = new Set<number>();

	const skip = (): void => {
		stats.skippedCells++;
	};

	const parseNkCell = (cellOffset: number, depth: number): ParsedRegfKey | null => {
		if (depth > maxDepth || stats.keyCount >= maxKeys) return null;
		if (visitedKeys.has(cellOffset)) return null;
		const nk = readNkHeader(bytes, view, cellOffset);
		if (!nk) {
			skip();
			return null;
		}
		visitedKeys.add(cellOffset);
		stats.keyCount++;

		const values = readNkValues(bytes, view, nk, skip);
		stats.valueCount += values.length;

		const subkeys: ParsedRegfKey[] = [];
		if (nk.subkeysCount > 0 && nk.subkeysListOffset !== INVALID_CELL_OFFSET) {
			const childOffsets = collectSubkeyOffsets(bytes, view, nk.subkeysListOffset, 0, skip);
			for (const childOffset of childOffsets) {
				if (stats.keyCount >= maxKeys) break;
				const child = parseNkCell(childOffset, depth + 1);
				if (child) subkeys.push(child);
			}
		}

		return {
			name: nk.name,
			lastWrittenFiletime: nk.lastWrittenFiletime,
			subkeys,
			values,
		};
	};

	const root = parseNkCell(header.rootCellOffset, 0);
	if (!root) {
		throw new Error(`Invalid Windows registry hive: could not parse root nk cell at 0x${header.rootCellOffset.toString(16)}`);
	}

	return { header, root, stats };
}

export function resolveStandardHiveMountPoint(hiveName: string): string {
	const cleaned = hiveName
		.trim()
		.replace(/^.*[/\\]/, '')
		.replace(/\.(hive|hiv|dat|br|gz)$/gi, '')
		.replace(/\.(hive|hiv|dat)$/gi, '')
		.toUpperCase();

	switch (cleaned) {
		case 'SYSTEM':
			return 'HKLM\\SYSTEM';
		case 'SOFTWARE':
			return 'HKLM\\SOFTWARE';
		case 'SAM':
			return 'HKLM\\SAM';
		case 'SECURITY':
			return 'HKLM\\SECURITY';
		case 'COMPONENTS':
			return 'HKLM\\COMPONENTS';
		case 'DRIVERS':
			return 'HKLM\\DRIVERS';
		case 'DEFAULT':
			return 'HKU\\.DEFAULT';
		case 'NTUSER':
		case 'USER':
			return 'HKCU';
		case 'USRCLASS':
			return 'HKCU\\Software\\Classes';
		default:
			return `HKLM\\${cleaned || 'HIVE'}`;
	}
}

export function mountRegfHive(
	registry: NtRegistry,
	mountPoint: string,
	hiveOrBytes: ParsedRegfHive | Uint8Array,
	options: MountRegfOptions = {},
): MountRegfResult {
	const parsed = hiveOrBytes instanceof Uint8Array ? parseRegfHive(hiveOrBytes) : hiveOrBytes;
	const skipRootName = options.skipRootName ?? true;
	const aliasCurrentControlSet = options.aliasCurrentControlSet ?? true;

	const baseMount = mountPoint.replace(/\\+$/, '');
	let keysMounted = 0;
	let valuesMounted = 0;

	const mountNode = (targetPath: string, node: ParsedRegfKey): void => {
		registry.createKey(targetPath);
		keysMounted++;
		for (const entry of node.values) {
			registry.setValue(targetPath, entry.name, entry.value);
			valuesMounted++;
		}
		for (const child of node.subkeys) {
			if (!child.name) continue;
			mountNode(`${targetPath}\\${child.name}`, child);
		}
	};

	if (skipRootName) {
		mountNode(baseMount, parsed.root);
	} else {
		const rootPath = parsed.root.name ? `${baseMount}\\${parsed.root.name}` : baseMount;
		mountNode(rootPath, parsed.root);
	}

	// Real Windows SYSTEM hives store ControlSet001/002 and point Select\Current to the active set.
	// Alias that active control set onto CurrentControlSet so Win32 apps see expected system values.
	if (aliasCurrentControlSet && baseMount.toUpperCase() === 'HKLM\\SYSTEM') {
		const hasCurrentControlSet = parsed.root.subkeys.some(
			(sub) => sub.name.toLowerCase() === 'currentcontrolset',
		);
		if (!hasCurrentControlSet) {
			const selectVal = registry.queryValue(`${baseMount}\\Select`, 'Current');
			const activeNum =
				selectVal && selectVal.type === RegValueType.REG_DWORD && selectVal.data > 0
					? selectVal.data
					: 1;
			const expectedName = `controlset${String(activeNum).padStart(3, '0')}`;
			const sourceControlSet =
				parsed.root.subkeys.find((sub) => sub.name.toLowerCase() === expectedName) ??
				parsed.root.subkeys.find((sub) => /^controlset\d{3}$/i.test(sub.name));
			if (sourceControlSet) {
				mountNode(`${baseMount}\\CurrentControlSet`, sourceControlSet);
			}
		}
	}

	return {
		mountPoint: baseMount,
		keysMounted,
		valuesMounted,
	};
}

// A regf hive read one key at a time, for mountRegfHiveLazy.
export class RegfLazyHive {
	readonly bytes: Uint8Array;
	readonly rootOffset: number;
	private readonly view: DataView;
	private readonly noop = (): void => {};

	constructor(bytes: Uint8Array) {
		if (!isRegfHive(bytes)) throw new Error('Invalid Windows registry hive: missing regf header signature');
		this.bytes = bytes;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.rootOffset = this.view.getUint32(0x24, true);
	}

	private header(offset: number): RegfNkHeader | null {
		return readNkHeader(this.bytes, this.view, offset);
	}

	// subkeys of the key at offset by name, with their cell offsets
	children(offset: number): Array<{ name: string; offset: number }> {
		const nk = this.header(offset);
		if (!nk || nk.subkeysCount === 0 || nk.subkeysListOffset === INVALID_CELL_OFFSET) return [];
		const out: Array<{ name: string; offset: number }> = [];
		for (const off of collectSubkeyOffsets(this.bytes, this.view, nk.subkeysListOffset, 0, this.noop)) {
			const child = this.header(off);
			if (child && child.name) out.push({ name: child.name, offset: off });
		}
		return out;
	}

	child(offset: number, name: string): number | null {
		const want = name.toLowerCase();
		return this.children(offset).find((c) => c.name.toLowerCase() === want)?.offset ?? null;
	}

	values(offset: number): ParsedRegfValue[] {
		const nk = this.header(offset);
		return nk ? readNkValues(this.bytes, this.view, nk, this.noop) : [];
	}

	source(offset: number): RegLazySource {
		return {
			load: () => ({
				values: this.values(offset).map((v) => ({ name: v.name, value: v.value })),
				subkeys: this.children(offset).map((c) => ({ name: c.name, source: this.source(c.offset) })),
			}),
		};
	}
}

// mountRegfHive without the up-front parse: keys are read when a lookup reaches them. Also
// gives HKEY_CLASSES_ROOT the SOFTWARE hive's Classes key (the view advapi32 merges in for
// HKCR\CLSID, file types and ProgIDs) and a SYSTEM hive's active ControlSet00N as
// CurrentControlSet, as the eager mount does.
export function mountRegfHiveLazy(
	registry: NtRegistry,
	mountPoint: string,
	bytes: Uint8Array,
	options: MountRegfOptions = {},
): MountRegfResult {
	const hive = new RegfLazyHive(bytes);
	const baseMount = mountPoint.replace(/\\+$/, '');
	const upper = baseMount.toUpperCase();
	registry.attachLazySource(baseMount, hive.source(hive.rootOffset));
	const top = hive.children(hive.rootOffset);
	if (upper === 'HKLM\\SOFTWARE') {
		const classes = top.find((c) => c.name.toLowerCase() === 'classes');
		if (classes) registry.attachLazySource('HKCR', hive.source(classes.offset));
	}
	if ((options.aliasCurrentControlSet ?? true) && upper === 'HKLM\\SYSTEM' && !top.some((c) => c.name.toLowerCase() === 'currentcontrolset')) {
		const select = top.find((c) => c.name.toLowerCase() === 'select');
		const current = select ? hive.values(select.offset).find((v) => v.name.toLowerCase() === 'current') : undefined;
		const activeNum = current && current.value.type === RegValueType.REG_DWORD && current.value.data > 0 ? current.value.data : 1;
		const expected = `controlset${String(activeNum).padStart(3, '0')}`;
		const set = top.find((c) => c.name.toLowerCase() === expected) ?? top.find((c) => /^controlset\d{3}$/i.test(c.name));
		if (set) registry.attachLazySource(`${baseMount}\\CurrentControlSet`, hive.source(set.offset));
	}
	return { mountPoint: baseMount, keysMounted: top.length, valuesMounted: 0 };
}
