// 16-bit Windows New Executable (NE, 0x454E) parser and loader for Windows 1.0/2.0/3.x EXE/DLL.

import { wasmIsNeBinary, wasmParseNeImage } from './neWasm';

const DOS_MAGIC = 0x5a4d; // 'MZ'
const NE_SIGNATURE = 0x454e; // 'NE'

export const NeSegmentFlag = {
	DATA: 0x0001,
	ALLOCATED: 0x0002,
	LOADED: 0x0004,
	MOVEABLE: 0x0010,
	PURE: 0x0020,
	PRELOAD: 0x0040,
	READONLY: 0x0080,
	RELOCINFO: 0x0100,
	DISCARDABLE: 0x1000,
} as const;

export const NeRelocSourceType = {
	LOBYTE: 0,
	SELECTOR: 2,
	POINTER32: 3,
	OFFSET16: 5,
	POINTER48: 11,
	OFFSET32: 13,
} as const;

export const NeRelocTargetType = {
	INTERNALREF: 0,
	IMPORTORDINAL: 1,
	IMPORTNAME: 2,
	OSFIXUP: 3,
} as const;

export const NeRelocFlag = {
	TARGET_MASK: 0x03,
	ADDITIVE: 0x04,
} as const;

export const NeTargetOs = {
	UNKNOWN: 0x00,
	OS2: 0x01,
	WINDOWS: 0x02,
	DOS4: 0x03,
	WIN386: 0x04,
	BOSS: 0x05,
} as const;

export const NeResourceTypeId = {
	RT_CURSOR: 1,
	RT_BITMAP: 2,
	RT_ICON: 3,
	RT_MENU: 4,
	RT_DIALOG: 5,
	RT_STRING: 6,
	RT_FONTDIR: 7,
	RT_FONT: 8,
	RT_ACCELERATOR: 9,
	RT_RCDATA: 10,
	RT_GROUP_CURSOR: 12,
	RT_GROUP_ICON: 14,
	RT_VERSION: 16,
} as const;

const RESOURCE_TYPE_NAMES: Readonly<Record<number, string>> = {
	1: 'RT_CURSOR',
	2: 'RT_BITMAP',
	3: 'RT_ICON',
	4: 'RT_MENU',
	5: 'RT_DIALOG',
	6: 'RT_STRING',
	7: 'RT_FONTDIR',
	8: 'RT_FONT',
	9: 'RT_ACCELERATOR',
	10: 'RT_RCDATA',
	12: 'RT_GROUP_CURSOR',
	14: 'RT_GROUP_ICON',
	16: 'RT_VERSION',
};

export class NeParseError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'NeParseError';
	}
}

export interface NeHeader {
	neOffset: number;
	linkerVersion: number;
	linkerRevision: number;
	entryTableOffset: number;
	entryTableLength: number;
	crc: number;
	programFlags: number;
	appFlags: number;
	isDll: boolean;
	autoDataSegment: number;
	initialHeapSize: number;
	initialStackSize: number;
	initialIp: number;
	initialCs: number;
	initialSp: number;
	initialSs: number;
	segmentCount: number;
	moduleRefCount: number;
	nonResidentNameTableSize: number;
	segmentTableOffset: number;
	resourceTableOffset: number;
	residentNameTableOffset: number;
	moduleRefTableOffset: number;
	importedNamesTableOffset: number;
	nonResidentNameTableFileOffset: number;
	movableEntryCount: number;
	alignShift: number;
	resourceSegmentCount: number;
	targetOs: number;
	otherFlags: number;
	expectedWindowsVersionMajor: number;
	expectedWindowsVersionMinor: number;
}

export interface NeRelocation {
	sourceType: number;
	targetType: number;
	additive: boolean;
	offset: number;
	segmentNumber?: number;
	targetOffset?: number;
	moduleIndex?: number;
	moduleName?: string;
	ordinal?: number;
	procName?: string;
	osFixupType?: number;
}

export interface NeSegment {
	index: number; // 1-based NE segment index
	sectorOffset: number;
	fileOffset: number;
	dataLength: number;
	flags: number;
	isData: boolean;
	hasRelocations: boolean;
	minAllocSize: number;
	data: Uint8Array;
	relocations: NeRelocation[];
}

export interface NeEntry {
	ordinal: number;
	kind: 'fixed' | 'movable' | 'constant';
	flags: number;
	segmentNumber: number;
	offset: number;
}

export interface NeNameEntry {
	name: string;
	ordinal: number;
}

export interface NeResourceEntry {
	id: number | string;
	fileOffset: number;
	length: number;
	flags: number;
	data: Uint8Array;
}

export interface NeResourceGroup {
	typeId: number | string;
	typeName: string;
	entries: NeResourceEntry[];
}

export interface NeImage {
	header: NeHeader;
	moduleName: string;
	description: string;
	segments: NeSegment[];
	entries: NeEntry[];
	residentNames: NeNameEntry[];
	nonResidentNames: NeNameEntry[];
	moduleRefs: string[];
	resources: NeResourceGroup[];
}

export interface NeFarAddress {
	selector: number;
	offset: number;
}

export interface LoadedNeSegment {
	index: number;
	selector: number;
	isData: boolean;
	memory: Uint8Array;
}

export interface LoadedNeImage {
	image: NeImage;
	segments: LoadedNeSegment[];
	entryPoint: NeFarAddress;
	stackPointer: NeFarAddress;
	autoDataSelector: number;
	appliedRelocations: number;
	unresolvedImports: string[];
}

export type NeImportResolver = (
	moduleName: string,
	target: { kind: 'ordinal'; ordinal: number } | { kind: 'name'; procName: string },
) => NeFarAddress | null;

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
	let out = '';
	const end = Math.min(bytes.byteLength, offset + length);
	for (let i = offset; i < end; i++) {
		out += String.fromCharCode(bytes[i]);
	}
	return out;
}

function readLengthPrefixedString(bytes: Uint8Array, offset: number): { text: string; nextOffset: number } {
	if (offset >= bytes.byteLength) return { text: '', nextOffset: offset };
	const len = bytes[offset];
	const text = readAscii(bytes, offset + 1, len);
	return { text, nextOffset: offset + 1 + len };
}

export function isNeBinary(bytes: Uint8Array): boolean {
	const wasmHit = wasmIsNeBinary(bytes);
	if (wasmHit !== undefined) return wasmHit;
	if (bytes.byteLength < 0x40) return false;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint16(0, true) !== DOS_MAGIC) return false;
	const neOffset = view.getUint32(0x3c, true);
	if (neOffset < 0x40 || neOffset + 0x40 > bytes.byteLength) return false;
	return view.getUint16(neOffset, true) === NE_SIGNATURE;
}

export function parseNeImage(bytes: Uint8Array): NeImage {
	const wasmResult = wasmParseNeImage(bytes);
	if (wasmResult !== null) {
		if (!wasmResult.ok) throw new NeParseError(wasmResult.errorMessage);
		return wasmResult.image;
	}
	return parseNeImageTs(bytes);
}

export function parseNeImageTs(bytes: Uint8Array): NeImage {
	if (bytes.byteLength < 0x40) {
		throw new NeParseError('File too small for MZ header');
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint16(0, true) !== DOS_MAGIC) {
		throw new NeParseError('Missing MZ signature');
	}
	const neOffset = view.getUint32(0x3c, true);
	if (neOffset < 0x40 || neOffset + 0x40 > bytes.byteLength) {
		throw new NeParseError(`Invalid e_lfanew offset 0x${neOffset.toString(16)}`);
	}
	if (view.getUint16(neOffset, true) !== NE_SIGNATURE) {
		throw new NeParseError('Missing NE (0x454E) signature');
	}

	const rawShift = view.getUint16(neOffset + 0x32, true);
	const alignShift = rawShift === 0 ? 9 : rawShift;
	const programFlags = view.getUint8(neOffset + 0x0c);
	const appFlags = view.getUint8(neOffset + 0x0d);

	const header: NeHeader = {
		neOffset,
		linkerVersion: view.getUint8(neOffset + 0x02),
		linkerRevision: view.getUint8(neOffset + 0x03),
		entryTableOffset: view.getUint16(neOffset + 0x04, true),
		entryTableLength: view.getUint16(neOffset + 0x06, true),
		crc: view.getUint32(neOffset + 0x08, true),
		programFlags,
		appFlags,
		isDll: (appFlags & 0x80) !== 0,
		autoDataSegment: view.getUint16(neOffset + 0x0e, true),
		initialHeapSize: view.getUint16(neOffset + 0x10, true),
		initialStackSize: view.getUint16(neOffset + 0x12, true),
		initialIp: view.getUint16(neOffset + 0x14, true),
		initialCs: view.getUint16(neOffset + 0x16, true),
		initialSp: view.getUint16(neOffset + 0x18, true),
		initialSs: view.getUint16(neOffset + 0x1a, true),
		segmentCount: view.getUint16(neOffset + 0x1c, true),
		moduleRefCount: view.getUint16(neOffset + 0x1e, true),
		nonResidentNameTableSize: view.getUint16(neOffset + 0x20, true),
		segmentTableOffset: view.getUint16(neOffset + 0x22, true),
		resourceTableOffset: view.getUint16(neOffset + 0x24, true),
		residentNameTableOffset: view.getUint16(neOffset + 0x26, true),
		moduleRefTableOffset: view.getUint16(neOffset + 0x28, true),
		importedNamesTableOffset: view.getUint16(neOffset + 0x2a, true),
		nonResidentNameTableFileOffset: view.getUint32(neOffset + 0x2c, true),
		movableEntryCount: view.getUint16(neOffset + 0x30, true),
		alignShift,
		resourceSegmentCount: view.getUint16(neOffset + 0x34, true),
		targetOs: view.getUint8(neOffset + 0x36),
		otherFlags: view.getUint8(neOffset + 0x37),
		expectedWindowsVersionMinor: view.getUint8(neOffset + 0x3e),
		expectedWindowsVersionMajor: view.getUint8(neOffset + 0x3f),
	};

	const importedNamesBase = neOffset + header.importedNamesTableOffset;
	const moduleRefs = parseModuleRefTable(bytes, view, neOffset + header.moduleRefTableOffset, header.moduleRefCount, importedNamesBase);
	const residentNames = parseNameTable(bytes, view, neOffset + header.residentNameTableOffset);
	const nonResidentNames =
		header.nonResidentNameTableFileOffset > 0 && header.nonResidentNameTableSize > 0
			? parseNameTable(bytes, view, header.nonResidentNameTableFileOffset, header.nonResidentNameTableSize)
			: [];

	const moduleName = residentNames.find((e) => e.ordinal === 0)?.name ?? '';
	const description = nonResidentNames.find((e) => e.ordinal === 0)?.name ?? '';

	const segments = parseSegments(bytes, view, header, moduleRefs, importedNamesBase);
	const entries = parseEntryTable(bytes, view, neOffset + header.entryTableOffset, header.entryTableLength);
	const resources = parseResourceTable(bytes, view, neOffset + header.resourceTableOffset, neOffset + header.residentNameTableOffset);

	return {
		header,
		moduleName,
		description,
		segments,
		entries,
		residentNames,
		nonResidentNames,
		moduleRefs,
		resources,
	};
}

function parseModuleRefTable(
	bytes: Uint8Array,
	view: DataView,
	tableOffset: number,
	count: number,
	importedNamesBase: number,
): string[] {
	const refs: string[] = [];
	for (let i = 0; i < count; i++) {
		const pos = tableOffset + i * 2;
		if (pos + 2 > bytes.byteLength) break;
		const nameOff = view.getUint16(pos, true);
		const { text } = readLengthPrefixedString(bytes, importedNamesBase + nameOff);
		refs.push(text.toUpperCase());
	}
	return refs;
}

function parseNameTable(bytes: Uint8Array, view: DataView, offset: number, maxSize?: number): NeNameEntry[] {
	const entries: NeNameEntry[] = [];
	const limit = maxSize != null ? Math.min(bytes.byteLength, offset + maxSize) : bytes.byteLength;
	let pos = offset;
	while (pos < limit) {
		const len = bytes[pos];
		if (len === 0) break;
		if (pos + 1 + len + 2 > limit) break;
		const name = readAscii(bytes, pos + 1, len);
		const ordinal = view.getUint16(pos + 1 + len, true);
		entries.push({ name, ordinal });
		pos += 1 + len + 2;
	}
	return entries;
}

function parseSegments(
	bytes: Uint8Array,
	view: DataView,
	header: NeHeader,
	moduleRefs: string[],
	importedNamesBase: number,
): NeSegment[] {
	const segments: NeSegment[] = [];
	const tableBase = header.neOffset + header.segmentTableOffset;

	for (let i = 0; i < header.segmentCount; i++) {
		const entryPos = tableBase + i * 8;
		if (entryPos + 8 > bytes.byteLength) {
			throw new NeParseError(`Truncated segment table at segment ${i + 1}`);
		}
		const sectorOffset = view.getUint16(entryPos, true);
		const rawLen = view.getUint16(entryPos + 2, true);
		const flags = view.getUint16(entryPos + 4, true);
		const rawMinAlloc = view.getUint16(entryPos + 6, true);

		const fileOffset = sectorOffset === 0 ? 0 : sectorOffset << header.alignShift;
		const dataLength = sectorOffset === 0 ? 0 : rawLen === 0 ? 65536 : rawLen;
		const minAllocSize = rawMinAlloc === 0 ? 65536 : rawMinAlloc;
		const isData = (flags & NeSegmentFlag.DATA) !== 0;
		const hasRelocations = (flags & NeSegmentFlag.RELOCINFO) !== 0;

		let data: Uint8Array;
		if (fileOffset > 0 && dataLength > 0 && fileOffset + dataLength <= bytes.byteLength) {
			data = bytes.slice(fileOffset, fileOffset + dataLength);
		} else {
			data = new Uint8Array(0);
		}

		const relocations: NeRelocation[] = [];
		if (hasRelocations && fileOffset > 0) {
			const relocBase = fileOffset + dataLength;
			if (relocBase + 2 <= bytes.byteLength) {
				const count = view.getUint16(relocBase, true);
				for (let r = 0; r < count; r++) {
					const rPos = relocBase + 2 + r * 8;
					if (rPos + 8 > bytes.byteLength) break;
					const sourceType = bytes[rPos];
					const rawFlags = bytes[rPos + 1];
					const targetType = rawFlags & NeRelocFlag.TARGET_MASK;
					const additive = (rawFlags & NeRelocFlag.ADDITIVE) !== 0;
					const offset = view.getUint16(rPos + 2, true);
					const field1 = view.getUint16(rPos + 4, true);
					const field2 = view.getUint16(rPos + 6, true);

					const reloc: NeRelocation = { sourceType, targetType, additive, offset };
					if (targetType === NeRelocTargetType.INTERNALREF) {
						reloc.segmentNumber = field1 & 0xff;
						reloc.targetOffset = field2;
					} else if (targetType === NeRelocTargetType.IMPORTORDINAL) {
						reloc.moduleIndex = field1;
						reloc.moduleName = moduleRefs[field1 - 1] ?? `MOD_${field1}`;
						reloc.ordinal = field2;
					} else if (targetType === NeRelocTargetType.IMPORTNAME) {
						reloc.moduleIndex = field1;
						reloc.moduleName = moduleRefs[field1 - 1] ?? `MOD_${field1}`;
						reloc.procName = readLengthPrefixedString(bytes, importedNamesBase + field2).text;
					} else if (targetType === NeRelocTargetType.OSFIXUP) {
						reloc.osFixupType = field1;
					}
					relocations.push(reloc);
				}
			}
		}

		segments.push({
			index: i + 1,
			sectorOffset,
			fileOffset,
			dataLength,
			flags,
			isData,
			hasRelocations,
			minAllocSize,
			data,
			relocations,
		});
	}
	return segments;
}

function parseEntryTable(bytes: Uint8Array, view: DataView, offset: number, length: number): NeEntry[] {
	const entries: NeEntry[] = [];
	const end = Math.min(bytes.byteLength, offset + length);
	let pos = offset;
	let ordinal = 1;

	while (pos + 2 <= end) {
		const count = bytes[pos];
		const indicator = bytes[pos + 1];
		pos += 2;
		if (count === 0) break;

		if (indicator === 0x00) {
			ordinal += count;
		} else if (indicator === 0xff) {
			for (let i = 0; i < count && pos + 6 <= end; i++) {
				const flags = bytes[pos];
				// bytes[pos+1..pos+2] is INT 3Fh (0xCD 0x3F).
				const segmentNumber = bytes[pos + 3];
				const entryOffset = view.getUint16(pos + 4, true);
				entries.push({
					ordinal: ordinal++,
					kind: 'movable',
					flags,
					segmentNumber,
					offset: entryOffset,
				});
				pos += 6;
			}
		} else if (indicator === 0xfe) {
			for (let i = 0; i < count && pos + 3 <= end; i++) {
				const flags = bytes[pos];
				const entryOffset = view.getUint16(pos + 1, true);
				entries.push({
					ordinal: ordinal++,
					kind: 'constant',
					flags,
					segmentNumber: 0xfe,
					offset: entryOffset,
				});
				pos += 3;
			}
		} else {
			for (let i = 0; i < count && pos + 3 <= end; i++) {
				const flags = bytes[pos];
				const entryOffset = view.getUint16(pos + 1, true);
				entries.push({
					ordinal: ordinal++,
					kind: 'fixed',
					flags,
					segmentNumber: indicator,
					offset: entryOffset,
				});
				pos += 3;
			}
		}
	}
	return entries;
}

function parseResourceTable(
	bytes: Uint8Array,
	view: DataView,
	tableOffset: number,
	endOffset: number,
): NeResourceGroup[] {
	const groups: NeResourceGroup[] = [];
	if (tableOffset >= endOffset || tableOffset + 2 > bytes.byteLength) return groups;

	const rscAlignShift = view.getUint16(tableOffset, true);
	let pos = tableOffset + 2;

	while (pos + 2 <= endOffset && pos + 2 <= bytes.byteLength) {
		const rawTypeId = view.getUint16(pos, true);
		if (rawTypeId === 0) break;
		if (pos + 8 > bytes.byteLength) break;

		const count = view.getUint16(pos + 2, true);
		pos += 8; // skip typeId (2), count (2), reserved (4)

		let typeId: number | string;
		let typeName: string;
		if ((rawTypeId & 0x8000) !== 0) {
			const intId = rawTypeId & 0x7fff;
			typeId = intId;
			typeName = RESOURCE_TYPE_NAMES[intId] ?? `RT_${intId}`;
		} else {
			const str = readLengthPrefixedString(bytes, tableOffset + rawTypeId).text;
			typeId = str;
			typeName = str;
		}

		const entries: NeResourceEntry[] = [];
		for (let i = 0; i < count && pos + 12 <= bytes.byteLength; i++) {
			const rnOffset = view.getUint16(pos, true);
			const rnLength = view.getUint16(pos + 2, true);
			const rnFlags = view.getUint16(pos + 4, true);
			const rnId = view.getUint16(pos + 6, true);
			pos += 12;

			const fileOffset = rnOffset << rscAlignShift;
			const length = rnLength << rscAlignShift;
			const id: number | string =
				(rnId & 0x8000) !== 0
					? rnId & 0x7fff
					: readLengthPrefixedString(bytes, tableOffset + rnId).text;
			const data =
				fileOffset + length <= bytes.byteLength
					? bytes.slice(fileOffset, fileOffset + length)
					: new Uint8Array(0);
			entries.push({ id, fileOffset, length, flags: rnFlags, data });
		}
		groups.push({ typeId, typeName, entries });
	}
	return groups;
}

export function loadNeImage(image: NeImage, resolveImport?: NeImportResolver): LoadedNeImage {
	const segments: LoadedNeSegment[] = [];
	const selectorBySegIndex = new Map<number, number>();
	let nextSelector = 0x1007; // 16-bit LDT ring-3 selector

	for (const seg of image.segments) {
		const selector = nextSelector;
		nextSelector += 8;
		selectorBySegIndex.set(seg.index, selector);

		const allocSize = Math.max(seg.data.byteLength, seg.minAllocSize);
		const memory = new Uint8Array(allocSize);
		memory.set(seg.data, 0);
		segments.push({
			index: seg.index,
			selector,
			isData: seg.isData,
			memory,
		});
	}

	let appliedRelocations = 0;
	const unresolvedImports: string[] = [];

	for (let sIdx = 0; sIdx < image.segments.length; sIdx++) {
		const seg = image.segments[sIdx];
		const loaded = segments[sIdx];
		const view = new DataView(loaded.memory.buffer, loaded.memory.byteOffset, loaded.memory.byteLength);

		for (const reloc of seg.relocations) {
			let target: NeFarAddress | null = null;
			if (reloc.targetType === NeRelocTargetType.INTERNALREF) {
				if (reloc.segmentNumber === 0xff && reloc.targetOffset != null) {
					const entry = image.entries.find((e) => e.ordinal === reloc.targetOffset);
					if (entry) {
						const sel = selectorBySegIndex.get(entry.segmentNumber) ?? 0;
						target = { selector: sel, offset: entry.offset };
					}
				} else if (reloc.segmentNumber != null && reloc.targetOffset != null) {
					const sel = selectorBySegIndex.get(reloc.segmentNumber) ?? 0;
					target = { selector: sel, offset: reloc.targetOffset };
				}
			} else if (reloc.targetType === NeRelocTargetType.IMPORTORDINAL && reloc.moduleName && reloc.ordinal != null) {
				target = resolveImport
					? resolveImport(reloc.moduleName, { kind: 'ordinal', ordinal: reloc.ordinal })
					: null;
				if (!target) unresolvedImports.push(`${reloc.moduleName}!#${reloc.ordinal}`);
			} else if (reloc.targetType === NeRelocTargetType.IMPORTNAME && reloc.moduleName && reloc.procName) {
				target = resolveImport
					? resolveImport(reloc.moduleName, { kind: 'name', procName: reloc.procName })
					: null;
				if (!target) unresolvedImports.push(`${reloc.moduleName}!${reloc.procName}`);
			}

			if (!target) continue;
			patchRelocation(loaded.memory, view, reloc, target);
			appliedRelocations++;
		}
	}

	const entryCs = selectorBySegIndex.get(image.header.initialCs) ?? 0;
	const stackSs = selectorBySegIndex.get(image.header.initialSs) ?? 0;
	const autoDataSelector = selectorBySegIndex.get(image.header.autoDataSegment) ?? 0;

	return {
		image,
		segments,
		entryPoint: { selector: entryCs, offset: image.header.initialIp },
		stackPointer: { selector: stackSs, offset: image.header.initialSp },
		autoDataSelector,
		appliedRelocations,
		unresolvedImports,
	};
}

function patchRelocation(memory: Uint8Array, view: DataView, reloc: NeRelocation, target: NeFarAddress): void {
	const off = reloc.offset;
	if (reloc.additive) {
		applySinglePatch(memory, view, off, reloc.sourceType, target, true);
		return;
	}
	// Non-additive NE relocations form a chain terminated by 0xffff.
	let cur = off;
	const visited = new Set<number>();
	while (cur !== 0xffff && cur + 2 <= memory.byteLength && !visited.has(cur)) {
		visited.add(cur);
		const next = view.getUint16(cur, true);
		applySinglePatch(memory, view, cur, reloc.sourceType, target, false);
		cur = next;
	}
}

function applySinglePatch(
	memory: Uint8Array,
	view: DataView,
	offset: number,
	sourceType: number,
	target: NeFarAddress,
	additive: boolean,
): void {
	switch (sourceType) {
		case NeRelocSourceType.LOBYTE:
			if (offset < memory.byteLength) {
				memory[offset] = additive ? (memory[offset] + target.offset) & 0xff : target.offset & 0xff;
			}
			break;
		case NeRelocSourceType.SELECTOR:
			if (offset + 2 <= memory.byteLength) {
				const cur = additive ? view.getUint16(offset, true) : 0;
				view.setUint16(offset, (cur + target.selector) & 0xffff, true);
			}
			break;
		case NeRelocSourceType.OFFSET16:
			if (offset + 2 <= memory.byteLength) {
				const cur = additive ? view.getUint16(offset, true) : 0;
				view.setUint16(offset, (cur + target.offset) & 0xffff, true);
			}
			break;
		case NeRelocSourceType.POINTER32:
			if (offset + 4 <= memory.byteLength) {
				const curOff = additive ? view.getUint16(offset, true) : 0;
				view.setUint16(offset, (curOff + target.offset) & 0xffff, true);
				view.setUint16(offset + 2, target.selector & 0xffff, true);
			}
			break;
		case NeRelocSourceType.OFFSET32:
			if (offset + 4 <= memory.byteLength) {
				const cur = additive ? view.getUint32(offset, true) : 0;
				view.setUint32(offset, (cur + target.offset) >>> 0, true);
			}
			break;
		default:
			break;
	}
}

export interface NeMenuItemTemplate {
	id: number;
	text: string;
	flags: number;
	children?: NeMenuItemTemplate[];
}

export interface NeDialogItemTemplate {
	x: number;
	y: number;
	cx: number;
	cy: number;
	id: number;
	style: number;
	className: string;
	text: string;
}

export interface NeDialogTemplate {
	style: number;
	x: number;
	y: number;
	cx: number;
	cy: number;
	menuName: string | number;
	className: string;
	caption: string;
	fontPointSize: number;
	fontFaceName: string;
	items: NeDialogItemTemplate[];
}

export interface NeAcceleratorEntry {
	flags: number;
	key: number;
	cmd: number;
}

const PREDEFINED_DIALOG_CLASSES: Readonly<Record<number, string>> = {
	0x80: 'BUTTON',
	0x81: 'EDIT',
	0x82: 'STATIC',
	0x83: 'LISTBOX',
	0x84: 'SCROLLBAR',
	0x85: 'COMBOBOX',
};

function readCString(bytes: Uint8Array, offset: number): { text: string; nextOffset: number } {
	let pos = offset;
	let out = '';
	while (pos < bytes.byteLength && bytes[pos] !== 0) {
		out += String.fromCharCode(bytes[pos]);
		pos++;
	}
	if (pos < bytes.byteLength && bytes[pos] === 0) pos++;
	return { text: out, nextOffset: pos };
}

export function findNeResource(
	image: NeImage,
	typeId: number | string,
	resId: number | string,
): NeResourceEntry | null {
	let wantType: number | string = typeId;
	if (typeof wantType === 'string' && wantType.startsWith('#')) {
		const n = Number.parseInt(wantType.slice(1), 10);
		if (!Number.isNaN(n)) wantType = n;
	}
	let wantId: number | string = resId;
	if (typeof wantId === 'string' && wantId.startsWith('#')) {
		const n = Number.parseInt(wantId.slice(1), 10);
		if (!Number.isNaN(n)) wantId = n;
	}

	const group = image.resources.find((g) => {
		if (typeof wantType === 'number') return g.typeId === wantType;
		return (
			typeof g.typeId === 'string' && g.typeId.toUpperCase() === wantType.toUpperCase()
		) || g.typeName.toUpperCase() === wantType.toUpperCase();
	});
	if (!group) return null;

	const entry = group.entries.find((e) => {
		if (typeof wantId === 'number') return e.id === wantId;
		return typeof e.id === 'string' && e.id.toUpperCase() === wantId.toUpperCase();
	});
	return entry ?? null;
}

export function loadNeStringResource(image: NeImage, stringId: number): string | null {
	const blockId = ((stringId >>> 4) + 1) & 0xffff;
	const indexInBlock = stringId & 0x0f;
	const entry = findNeResource(image, NeResourceTypeId.RT_STRING, blockId);
	if (!entry) return null;

	let pos = 0;
	for (let i = 0; i <= indexInBlock && pos < entry.data.byteLength; i++) {
		const len = entry.data[pos++];
		if (pos + len > entry.data.byteLength) return null;
		if (i === indexInBlock) {
			return readAscii(entry.data, pos, len);
		}
		pos += len;
	}
	return null;
}

export function parseNeMenuResource(data: Uint8Array): NeMenuItemTemplate[] {
	if (data.byteLength < 2) return [];
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

	// Windows 3.0+ NE menus start with a 4-byte header (WORD version=0, WORD headerSize)
	// followed by 16-bit item flags. Windows 1.x/2.x NE menus have no header and use
	// 8-bit item flags directly at offset 0.
	const isWin30Menu =
		data.byteLength >= 4 &&
		view.getUint16(0, true) === 0 &&
		4 + view.getUint16(2, true) < data.byteLength;

	let pos = isWin30Menu ? 4 + view.getUint16(2, true) : 0;
	const flagSize = isWin30Menu ? 2 : 1;

	const parseList = (): NeMenuItemTemplate[] => {
		const items: NeMenuItemTemplate[] = [];
		while (pos + flagSize <= data.byteLength) {
			const rawFlags = isWin30Menu ? view.getUint16(pos, true) : data[pos];
			pos += flagSize;
			const isPopup = (rawFlags & 0x0010) !== 0;
			const isEnd = (rawFlags & 0x0080) !== 0;
			const flags = rawFlags & ~0x0080;

			let id = 0;
			if (!isPopup) {
				if (pos + 2 > data.byteLength) break;
				id = view.getUint16(pos, true);
				pos += 2;
			}
			const { text, nextOffset } = readCString(data, pos);
			pos = nextOffset;

			const item: NeMenuItemTemplate = {
				id,
				text,
				flags: text === '' && id === 0 && !isPopup ? flags | 0x0800 : flags,
			};
			if (isPopup) {
				item.children = parseList();
			}
			items.push(item);
			if (isEnd) break;
		}
		return items;
	};

	return parseList();
}

export function parseNeDialogResource(data: Uint8Array): NeDialogTemplate | null {
	if (data.byteLength < 13) return null;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const style = view.getUint32(0, true);
	const itemCount = data[4];
	const x = view.getInt16(5, true);
	const y = view.getInt16(7, true);
	const cx = view.getInt16(9, true);
	const cy = view.getInt16(11, true);
	let pos = 13;

	let menuName: string | number = '';
	if (pos < data.byteLength) {
		if (data[pos] === 0) {
			pos++;
		} else if (data[pos] === 0xff && pos + 3 <= data.byteLength) {
			menuName = view.getUint16(pos + 1, true);
			pos += 3;
		} else {
			const r = readCString(data, pos);
			menuName = r.text;
			pos = r.nextOffset;
		}
	}

	let className = '#32770';
	if (pos < data.byteLength) {
		if (data[pos] === 0) {
			pos++;
		} else {
			const r = readCString(data, pos);
			if (r.text) className = r.text;
			pos = r.nextOffset;
		}
	}

	const cap = readCString(data, pos);
	const caption = cap.text;
	pos = cap.nextOffset;

	let fontPointSize = 8;
	let fontFaceName = 'MS Sans Serif';
	if ((style & 0x0000_0040) !== 0 && pos + 2 <= data.byteLength) {
		fontPointSize = view.getUint16(pos, true);
		pos += 2;
		const f = readCString(data, pos);
		if (f.text) fontFaceName = f.text;
		pos = f.nextOffset;
	}

	const items: NeDialogItemTemplate[] = [];
	for (let i = 0; i < itemCount && pos + 14 <= data.byteLength; i++) {
		const ix = view.getInt16(pos, true);
		const iy = view.getInt16(pos + 2, true);
		const icx = view.getInt16(pos + 4, true);
		const icy = view.getInt16(pos + 6, true);
		const id = view.getUint16(pos + 8, true);
		const istyle = view.getUint32(pos + 10, true);
		pos += 14;

		let itemClass = 'STATIC';
		if (pos < data.byteLength) {
			const b = data[pos];
			if ((b & 0x80) !== 0) {
				itemClass = PREDEFINED_DIALOG_CLASSES[b] ?? `CLASS_${b.toString(16)}`;
				pos++;
			} else {
				const r = readCString(data, pos);
				itemClass = r.text || 'STATIC';
				pos = r.nextOffset;
			}
		}

		let text = '';
		if (pos < data.byteLength) {
			if (data[pos] === 0xff && pos + 3 <= data.byteLength) {
				text = `#${view.getUint16(pos + 1, true)}`;
				pos += 3;
			} else {
				const r = readCString(data, pos);
				text = r.text;
				pos = r.nextOffset;
			}
		}

		if (pos < data.byteLength) {
			const extraLen = data[pos++];
			pos += extraLen;
		}

		items.push({
			x: ix,
			y: iy,
			cx: icx,
			cy: icy,
			id,
			style: istyle,
			className: itemClass,
			text,
		});
	}

	return {
		style,
		x,
		y,
		cx,
		cy,
		menuName,
		className,
		caption,
		fontPointSize,
		fontFaceName,
		items,
	};
}

export function parseNeAcceleratorResource(data: Uint8Array): NeAcceleratorEntry[] {
	const entries: NeAcceleratorEntry[] = [];
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	let pos = 0;
	while (pos + 5 <= data.byteLength) {
		const flags = data[pos];
		const key = view.getUint16(pos + 1, true);
		const cmd = view.getUint16(pos + 3, true);
		entries.push({ flags: flags & ~0x80, key, cmd });
		pos += 5;
		if ((flags & 0x80) !== 0) break;
	}
	return entries;
}

