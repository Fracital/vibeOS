// Pure TypeScript Windows Installer (msiexec.exe) engine.
// Includes CLI flag parsing, OLE Compound File Binary (CFB) reader/writer,
// MSCF cabinet (.cab) parser/writer, and transactional install/uninstall with rollback.

import { NtRegistry } from './registry';
import type { RegValue } from './types';
import { RegValueType } from './types';
import { wasmParseCfb } from './cfbWasm';

export const CFB_SIGNATURE = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
export const MSCF_SIGNATURE = new Uint8Array([0x4d, 0x53, 0x43, 0x46]); // 'MSCF'

export const MsiExitCode = {
	ERROR_SUCCESS: 0,
	ERROR_INVALID_PARAMETER: 87,
	ERROR_INSTALL_USEREXIT: 1602,
	ERROR_INSTALL_FAILURE: 1603,
	ERROR_UNKNOWN_PRODUCT: 1605,
	ERROR_INSTALL_PACKAGE_OPEN_FAILED: 1619,
	ERROR_INSTALL_PACKAGE_INVALID: 1620,
} as const;

export type MsiActionMode = 'install' | 'uninstall' | 'admin' | 'repair' | 'help';
export type MsiUiLevel = 'full' | 'reduced' | 'basic' | 'none';

export interface MsiCommandLine {
	action: MsiActionMode;
	target: string;
	uiLevel: MsiUiLevel;
	logFlags: string | null;
	logFile: string | null;
	noRestart: boolean;
	forceRestart: boolean;
	properties: Record<string, string>;
}

export interface CfbHeader {
	majorVersion: number;
	minorVersion: number;
	sectorSize: number;
	miniSectorSize: number;
	fatSectorCount: number;
	firstDirSector: number;
	miniStreamCutoff: number;
	firstMiniFatSector: number;
	miniFatSectorCount: number;
	firstDifatSector: number;
	difatSectorCount: number;
}

export interface CfbDirectoryEntry {
	index: number;
	name: string;
	decodedMsiName: string;
	objectType: number; // 0=unknown, 1=storage, 2=stream, 5=root
	startSector: number;
	streamSize: number;
}

export interface CfbDocument {
	header: CfbHeader;
	entries: CfbDirectoryEntry[];
	streams: Map<string, Uint8Array>;
}

export interface CabHeader {
	cbCabinet: number;
	coffFiles: number;
	versionMinor: number;
	versionMajor: number;
	cFolders: number;
	cFiles: number;
	flags: number;
	setID: number;
	iCabinet: number;
}

export interface CabFolder {
	coffCabStart: number;
	cCFData: number;
	typeCompress: number;
	compressionName: string;
}

export interface CabFileEntry {
	name: string;
	size: number;
	folderOffset: number;
	folderIndex: number;
	date: number;
	time: number;
	attribs: number;
	data: Uint8Array | null;
}

export interface CabArchive {
	header: CabHeader;
	folders: CabFolder[];
	files: CabFileEntry[];
}

export interface MsiFileSpec {
	id: string;
	targetPath: string; // relative to TARGETDIR or absolute Windows path
	cabinetFile?: string;
	content?: Uint8Array | string;
}

export interface MsiRegistrySpec {
	keyPath: string;
	valueName: string;
	type: 'REG_SZ' | 'REG_EXPAND_SZ' | 'REG_DWORD';
	data: string | number;
}

export interface MsiShortcutSpec {
	name: string;
	location: 'Desktop' | 'StartMenu' | string;
	targetPath: string;
	arguments?: string;
	workingDirectory?: string;
	description?: string;
	iconLocation?: string;
}

export interface MsiPackageManifest {
	productCode: string;
	productName: string;
	productVersion: string;
	manufacturer: string;
	defaultInstallDir: string;
	properties: Record<string, string>;
	files: MsiFileSpec[];
	registryEntries: MsiRegistrySpec[];
	shortcuts: MsiShortcutSpec[];
	cabinets: CabArchive[];
}

export interface MsiVirtualFs {
	exists(winPath: string): Promise<boolean> | boolean;
	readBytes(winPath: string): Promise<Uint8Array> | Uint8Array;
	writeBytes(winPath: string, data: Uint8Array): Promise<void> | void;
	mkdir(winPath: string, recursive?: boolean): Promise<void> | void;
	unlink(winPath: string): Promise<void> | void;
	rmdir?(winPath: string, recursive?: boolean): Promise<void> | void;
}

export interface MsiExecutionOptions {
	fs: MsiVirtualFs;
	registry: NtRegistry;
	/** Optional fault injection hook for testing rollback paths. */
	onStep?: (stepName: string) => void;
}

export interface MsiExecutionResult {
	ok: boolean;
	exitCode: number;
	action: MsiActionMode;
	productCode: string | null;
	productName: string | null;
	installDir: string | null;
	installedFiles: string[];
	createdShortcuts: string[];
	appliedRegistryKeys: string[];
	rolledBack: boolean;
	error: string | null;
	log: string[];
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;

// MSI compressed stream name alphabet (64 characters mapped to 0x3800..0x483F).
const MSI_BASE64_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz._';

export function decodeMsiStreamName(raw: string): string {
	let out = '';
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i);
		if (code >= 0x3800 && code < 0x4800) {
			const val = code - 0x3800;
			out += MSI_BASE64_CHARS[val & 0x3f] + MSI_BASE64_CHARS[(val >> 6) & 0x3f];
		} else if (code >= 0x4800 && code < 0x4840) {
			out += MSI_BASE64_CHARS[code - 0x4800];
		} else if (code === 0x4840) {
			// Table prefix marker in MSI databases
			out += '!';
		} else {
			out += raw[i];
		}
	}
	return out;
}

export function encodeMsiStreamName(name: string, tablePrefix = false): string {
	let out = tablePrefix ? String.fromCharCode(0x4840) : '';
	let i = 0;
	while (i < name.length) {
		const c1 = MSI_BASE64_CHARS.indexOf(name[i]);
		const c2 = i + 1 < name.length ? MSI_BASE64_CHARS.indexOf(name[i + 1]) : -1;
		if (c1 >= 0 && c2 >= 0) {
			out += String.fromCharCode(0x3800 + c1 + (c2 << 6));
			i += 2;
		} else if (c1 >= 0) {
			out += String.fromCharCode(0x4800 + c1);
			i += 1;
		} else {
			out += name[i];
			i += 1;
		}
	}
	return out;
}

function normalizePath(p: string): string {
	const cleaned = p.trim().replace(/\//g, '\\');
	if (/^[a-zA-Z]:\\/.test(cleaned)) {
		return cleaned.length > 3 ? cleaned.replace(/\\+$/, '') : cleaned;
	}
	return cleaned.replace(/\\+$/, '');
}

function joinWinPath(base: string, rel: string): string {
	if (/^[a-zA-Z]:\\/.test(rel)) return normalizePath(rel);
	const cleanBase = normalizePath(base);
	const cleanRel = rel.replace(/^[\\/]+/, '').replace(/\//g, '\\');
	return cleanBase.endsWith('\\') ? `${cleanBase}${cleanRel}` : `${cleanBase}\\${cleanRel}`;
}

function parentDir(winPath: string): string {
	const norm = normalizePath(winPath);
	const idx = norm.lastIndexOf('\\');
	if (idx <= 2) return norm.slice(0, 3);
	return norm.slice(0, idx);
}

export function tokenizeMsiArgs(commandLine: string): string[] {
	const tokens: string[] = [];
	let cur = '';
	let inQuotes = false;
	let active = false;

	for (let i = 0; i < commandLine.length; i++) {
		const ch = commandLine[i];
		if (ch === '"') {
			inQuotes = !inQuotes;
			active = true;
			continue;
		}
		if (!inQuotes && /\s/.test(ch)) {
			if (active) {
				tokens.push(cur);
				cur = '';
				active = false;
			}
			continue;
		}
		cur += ch;
		active = true;
	}
	if (active) tokens.push(cur);
	return tokens;
}

export function parseMsiCommandLine(input: string | string[]): MsiCommandLine {
	const tokens = Array.isArray(input) ? [...input] : tokenizeMsiArgs(input);
	let startIdx = 0;
	if (tokens[0] && /^msiexec(\.exe)?$/i.test(tokens[0])) {
		startIdx = 1;
	}

	let action: MsiActionMode = 'help';
	let target = '';
	let uiLevel: MsiUiLevel = 'full';
	let logFlags: string | null = null;
	let logFile: string | null = null;
	let noRestart = false;
	let forceRestart = false;
	const properties: Record<string, string> = {};

	for (let i = startIdx; i < tokens.length; i++) {
		const tok = tokens[i];
		const low = tok.toLowerCase();

		if (low === '/i' || low === '-i' || low === '/package') {
			action = 'install';
			target = tokens[++i] ?? '';
			continue;
		}
		if (low === '/x' || low === '-x' || low === '/uninstall') {
			action = 'uninstall';
			target = tokens[++i] ?? '';
			continue;
		}
		if (low === '/a' || low === '-a') {
			action = 'admin';
			target = tokens[++i] ?? '';
			continue;
		}
		if (low.startsWith('/f') || low.startsWith('-f')) {
			action = 'repair';
			if (tokens[i + 1] && !tokens[i + 1].startsWith('/') && !tokens[i + 1].includes('=')) {
				target = tokens[++i];
			}
			continue;
		}
		if (low === '/qn' || low === '-qn' || low === '/quiet') {
			uiLevel = 'none';
			continue;
		}
		if (low === '/qb' || low === '-qb' || low === '/qb!' || low === '/passive') {
			uiLevel = 'basic';
			continue;
		}
		if (low === '/qr' || low === '-qr') {
			uiLevel = 'reduced';
			continue;
		}
		if (low === '/qf' || low === '-qf') {
			uiLevel = 'full';
			continue;
		}
		if (low.startsWith('/l') || low.startsWith('-l')) {
			logFlags = tok.slice(2) || 'iwearmo';
			logFile = tokens[++i] ?? null;
			continue;
		}
		if (low === '/norestart') {
			noRestart = true;
			continue;
		}
		if (low === '/forcerestart') {
			forceRestart = true;
			continue;
		}
		if (low === '/?' || low === '/h' || low === '-h') {
			action = 'help';
			continue;
		}

		const eq = tok.indexOf('=');
		if (eq > 0 && !tok.startsWith('/')) {
			const key = tok.slice(0, eq).trim();
			const val = tok.slice(eq + 1).replace(/^"|"$/g, '');
			properties[key] = val;
		}
	}

	return {
		action,
		target,
		uiLevel,
		logFlags,
		logFile,
		noRestart,
		forceRestart,
		properties,
	};
}

export function parseCfb(bytes: Uint8Array): CfbDocument {
	const wasmRes = wasmParseCfb(bytes, decodeMsiStreamName);
	if (wasmRes !== null) {
		if (!wasmRes.ok) throw new Error(wasmRes.errorMessage);
		return wasmRes.document;
	}
	return parseCfbTs(bytes);
}

export function parseCfbTs(bytes: Uint8Array): CfbDocument {
	if (bytes.length < 512) {
		throw new Error('CFB buffer too small (< 512 bytes)');
	}
	for (let i = 0; i < 8; i++) {
		if (bytes[i] !== CFB_SIGNATURE[i]) {
			throw new Error('Invalid OLE Compound File Binary signature');
		}
	}

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const minorVersion = view.getUint16(24, true);
	const majorVersion = view.getUint16(26, true);
	const byteOrder = view.getUint16(28, true);
	if (byteOrder !== 0xfffe) {
		throw new Error(`Unsupported CFB byte order: 0x${byteOrder.toString(16)}`);
	}
	const sectorShift = view.getUint16(30, true);
	const miniSectorShift = view.getUint16(32, true);
	const sectorSize = 1 << sectorShift;
	const miniSectorSize = 1 << miniSectorShift;
	const fatSectorCount = view.getUint32(44, true);
	const firstDirSector = view.getUint32(48, true);
	const miniStreamCutoff = view.getUint32(56, true);
	const firstMiniFatSector = view.getUint32(60, true);
	const miniFatSectorCount = view.getUint32(64, true);
	const firstDifatSector = view.getUint32(68, true);
	const difatSectorCount = view.getUint32(72, true);

	const header: CfbHeader = {
		majorVersion,
		minorVersion,
		sectorSize,
		miniSectorSize,
		fatSectorCount,
		firstDirSector,
		miniStreamCutoff,
		firstMiniFatSector,
		miniFatSectorCount,
		firstDifatSector,
		difatSectorCount,
	};

	const sectorOffset = (sector: number): number => (sector + 1) * sectorSize;

	// Collect FAT sector numbers from the 109 header DIFAT entries plus any DIFAT chain
	const fatSectors: number[] = [];
	for (let i = 0; i < 109; i++) {
		const s = view.getUint32(76 + i * 4, true);
		if (s !== FREESECT && s !== ENDOFCHAIN) {
			fatSectors.push(s);
		}
	}
	let difatSec = firstDifatSector;
	let difatGuard = 0;
	while (difatSec !== ENDOFCHAIN && difatSec !== FREESECT && difatGuard++ < difatSectorCount + 4) {
		const off = sectorOffset(difatSec);
		if (off + sectorSize > bytes.length) break;
		const entriesPerSec = sectorSize / 4 - 1;
		for (let i = 0; i < entriesPerSec; i++) {
			const s = view.getUint32(off + i * 4, true);
			if (s !== FREESECT && s !== ENDOFCHAIN) fatSectors.push(s);
		}
		difatSec = view.getUint32(off + entriesPerSec * 4, true);
	}

	// Build FAT table
	const fat: number[] = [];
	for (const sec of fatSectors) {
		const off = sectorOffset(sec);
		if (off + sectorSize > bytes.length) break;
		for (let i = 0; i < sectorSize; i += 4) {
			fat.push(view.getUint32(off + i, true));
		}
	}

	const readChain = (startSector: number, maxLength?: number): Uint8Array => {
		if (startSector === ENDOFCHAIN || startSector === FREESECT) return new Uint8Array(0);
		const chunks: Uint8Array[] = [];
		const visited = new Set<number>();
		let cur = startSector;
		while (cur !== ENDOFCHAIN && cur !== FREESECT && !visited.has(cur)) {
			visited.add(cur);
			const off = sectorOffset(cur);
			if (off + sectorSize > bytes.length) break;
			chunks.push(bytes.subarray(off, off + sectorSize));
			const next = fat[cur];
			if (next === undefined) break;
			cur = next;
		}
		const total = chunks.reduce((sum, c) => sum + c.length, 0);
		const targetLen = maxLength !== undefined ? Math.min(maxLength, total) : total;
		const out = new Uint8Array(targetLen);
		let pos = 0;
		for (const c of chunks) {
			const take = Math.min(c.length, targetLen - pos);
			if (take <= 0) break;
			out.set(c.subarray(0, take), pos);
			pos += take;
		}
		return out;
	};

	// Parse directory entries
	const dirBytes = readChain(firstDirSector);
	const dirView = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
	const entries: CfbDirectoryEntry[] = [];
	const entryCount = Math.floor(dirBytes.length / 128);

	for (let i = 0; i < entryCount; i++) {
		const base = i * 128;
		const objectType = dirBytes[base + 66];
		if (objectType === 0) continue;
		const nameLen = dirView.getUint16(base + 64, true);
		const charCount = Math.max(0, Math.min(32, Math.floor(nameLen / 2) - 1));
		let name = '';
		for (let c = 0; c < charCount; c++) {
			name += String.fromCharCode(dirView.getUint16(base + c * 2, true));
		}
		const startSector = dirView.getUint32(base + 116, true);
		const lowSize = dirView.getUint32(base + 120, true);
		const highSize = majorVersion >= 4 ? dirView.getUint32(base + 124, true) : 0;
		const streamSize = highSize * 0x100000000 + lowSize;

		entries.push({
			index: i,
			name,
			decodedMsiName: decodeMsiStreamName(name),
			objectType,
			startSector,
			streamSize,
		});
	}

	// Build mini-stream and mini-FAT if present
	const rootEntry = entries.find((e) => e.objectType === 5);
	const miniStream = rootEntry && rootEntry.streamSize > 0
		? readChain(rootEntry.startSector, rootEntry.streamSize)
		: new Uint8Array(0);
	const miniFatBytes = firstMiniFatSector !== ENDOFCHAIN && firstMiniFatSector !== FREESECT
		? readChain(firstMiniFatSector)
		: new Uint8Array(0);
	const miniFatView = new DataView(miniFatBytes.buffer, miniFatBytes.byteOffset, miniFatBytes.byteLength);
	const miniFat: number[] = [];
	for (let i = 0; i + 4 <= miniFatBytes.length; i += 4) {
		miniFat.push(miniFatView.getUint32(i, true));
	}

	const readMiniChain = (startSector: number, size: number): Uint8Array => {
		const out = new Uint8Array(size);
		let pos = 0;
		let cur = startSector;
		const visited = new Set<number>();
		while (cur !== ENDOFCHAIN && cur !== FREESECT && pos < size && !visited.has(cur)) {
			visited.add(cur);
			const off = cur * miniSectorSize;
			const take = Math.min(miniSectorSize, size - pos, Math.max(0, miniStream.length - off));
			if (take <= 0) break;
			out.set(miniStream.subarray(off, off + take), pos);
			pos += take;
			cur = miniFat[cur] ?? ENDOFCHAIN;
		}
		return out;
	};

	const streams = new Map<string, Uint8Array>();
	for (const entry of entries) {
		if (entry.objectType !== 2) continue;
		const useMini = entry.streamSize < miniStreamCutoff && miniStream.length > 0 && miniFat.length > 0;
		const data = useMini
			? readMiniChain(entry.startSector, entry.streamSize)
			: readChain(entry.startSector, entry.streamSize);
		streams.set(entry.decodedMsiName, data);
		if (entry.name !== entry.decodedMsiName) {
			streams.set(entry.name, data);
		}
	}

	return { header, entries, streams };
}

/**
 * Builds a valid OLE Compound File Binary (v3, 512-byte sectors) containing the given streams.
 * Useful for generating synthetic .msi files in tests and tooling.
 */
export function buildSyntheticCfb(streams: Record<string, Uint8Array>): Uint8Array {
	const sectorSize = 512;
	const streamList = Object.entries(streams);

	// Layout:
	// Header: bytes 0..511
	// Sector 0..dirSectors-1: Directory entries (Root + streams, 4 entries per 512B sector)
	// Next sectors: Stream payload sectors (full FAT sectors, miniStreamCutoff = 0)
	// Final sectors: FAT sectors
	const totalDirEntries = 1 + streamList.length;
	const dirSectorCount = Math.max(1, Math.ceil(totalDirEntries / 4));

	let nextSector = dirSectorCount;
	const streamMeta: Array<{ name: string; data: Uint8Array; startSector: number; sectorCount: number }> = [];
	for (const [name, data] of streamList) {
		const count = data.length === 0 ? 0 : Math.ceil(data.length / sectorSize);
		const start = count === 0 ? ENDOFCHAIN : nextSector;
		streamMeta.push({ name, data, startSector: start, sectorCount: count });
		nextSector += count;
	}

	const dataSectorCount = nextSector;
	const fatSectorCount = Math.max(1, Math.ceil((dataSectorCount + 1) / (sectorSize / 4)));
	const totalSectors = dataSectorCount + fatSectorCount;
	const fatStartSector = dataSectorCount;

	const out = new Uint8Array((1 + totalSectors) * sectorSize);
	const view = new DataView(out.buffer);

	// Write CFB v3 header
	out.set(CFB_SIGNATURE, 0);
	view.setUint16(24, 0x003e, true); // minor version
	view.setUint16(26, 0x0003, true); // major version 3
	view.setUint16(28, 0xfffe, true); // little-endian
	view.setUint16(30, 9, true); // 512-byte sectors
	view.setUint16(32, 6, true); // 64-byte mini sectors
	view.setUint32(44, fatSectorCount, true);
	view.setUint32(48, 0, true); // first dir sector = 0
	view.setUint32(56, 0, true); // mini stream cutoff = 0 (all streams in regular FAT)
	view.setUint32(60, ENDOFCHAIN, true); // first mini FAT
	view.setUint32(64, 0, true); // mini FAT count
	view.setUint32(68, ENDOFCHAIN, true); // first DIFAT
	view.setUint32(72, 0, true); // DIFAT count

	for (let i = 0; i < 109; i++) {
		view.setUint32(76 + i * 4, i < fatSectorCount ? fatStartSector + i : FREESECT, true);
	}

	// Build FAT array
	const fatEntries = new Uint32Array(fatSectorCount * (sectorSize / 4));
	fatEntries.fill(FREESECT);

	for (let s = 0; s < dirSectorCount; s++) {
		fatEntries[s] = s + 1 < dirSectorCount ? s + 1 : ENDOFCHAIN;
	}
	for (const sm of streamMeta) {
		for (let i = 0; i < sm.sectorCount; i++) {
			const sec = sm.startSector + i;
			fatEntries[sec] = i + 1 < sm.sectorCount ? sec + 1 : ENDOFCHAIN;
		}
	}
	for (let i = 0; i < fatSectorCount; i++) {
		fatEntries[fatStartSector + i] = FATSECT;
	}

	// Write directory entries
	const writeDirEntry = (
		index: number,
		name: string,
		objectType: number,
		startSector: number,
		size: number,
		childId: number,
		rightSiblingId: number,
	): void => {
		const base = sectorSize + index * 128;
		const truncated = name.slice(0, 31);
		for (let c = 0; c < truncated.length; c++) {
			view.setUint16(base + c * 2, truncated.charCodeAt(c), true);
		}
		view.setUint16(base + truncated.length * 2, 0, true);
		view.setUint16(base + 64, (truncated.length + 1) * 2, true);
		out[base + 66] = objectType;
		out[base + 67] = 1; // black node
		view.setUint32(base + 68, FREESECT, true); // left sibling
		view.setUint32(base + 72, rightSiblingId, true);
		view.setUint32(base + 76, childId, true);
		view.setUint32(base + 116, startSector, true);
		view.setUint32(base + 120, size >>> 0, true);
	};

	writeDirEntry(0, 'Root Entry', 5, ENDOFCHAIN, 0, streamMeta.length > 0 ? 1 : FREESECT, FREESECT);
	for (let i = 0; i < streamMeta.length; i++) {
		const sm = streamMeta[i];
		const rightSibling = i + 1 < streamMeta.length ? i + 2 : FREESECT;
		writeDirEntry(i + 1, sm.name, 2, sm.startSector, sm.data.length, FREESECT, rightSibling);
		if (sm.data.length > 0) {
			out.set(sm.data, (1 + sm.startSector) * sectorSize);
		}
	}

	// Write FAT sectors
	for (let i = 0; i < fatEntries.length; i++) {
		view.setUint32((1 + fatStartSector) * sectorSize + i * 4, fatEntries[i], true);
	}

	return out;
}

const CAB_COMPRESSION_NAMES: Record<number, string> = {
	0: 'NONE',
	1: 'MSZIP',
	2: 'QUANTUM',
	3: 'LZX',
};

export function parseCab(bytes: Uint8Array): CabArchive {
	if (bytes.length < 36) {
		throw new Error('CAB buffer too small (< 36 bytes)');
	}
	for (let i = 0; i < 4; i++) {
		if (bytes[i] !== MSCF_SIGNATURE[i]) {
			throw new Error('Invalid MSCF cabinet signature');
		}
	}

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const header: CabHeader = {
		cbCabinet: view.getUint32(8, true),
		coffFiles: view.getUint32(16, true),
		versionMinor: bytes[24],
		versionMajor: bytes[25],
		cFolders: view.getUint16(26, true),
		cFiles: view.getUint16(28, true),
		flags: view.getUint16(30, true),
		setID: view.getUint16(32, true),
		iCabinet: view.getUint16(34, true),
	};

	let offset = 36;
	let cbCFHeader = 0;
	let cbCFFolder = 0;
	let cbCFData = 0;
	if ((header.flags & 0x0004) !== 0) {
		cbCFHeader = view.getUint16(offset, true);
		cbCFFolder = bytes[offset + 2];
		cbCFData = bytes[offset + 3];
		offset += 4 + cbCFHeader;
	}
	// Skip prev/next cabinet names if present
	const skipCString = (): void => {
		while (offset < bytes.length && bytes[offset] !== 0) offset++;
		offset++;
	};
	if ((header.flags & 0x0001) !== 0) {
		skipCString();
		skipCString();
	}
	if ((header.flags & 0x0002) !== 0) {
		skipCString();
		skipCString();
	}

	const folders: CabFolder[] = [];
	for (let i = 0; i < header.cFolders; i++) {
		const coffCabStart = view.getUint32(offset, true);
		const cCFData = view.getUint16(offset + 4, true);
		const typeCompress = view.getUint16(offset + 6, true) & 0x000f;
		folders.push({
			coffCabStart,
			cCFData,
			typeCompress,
			compressionName: CAB_COMPRESSION_NAMES[typeCompress] ?? `UNKNOWN(${typeCompress})`,
		});
		offset += 8 + cbCFFolder;
	}

	// Reconstruct uncompressed folder streams for typeCompress === 0 (NONE)
	const folderPayloads = new Map<number, Uint8Array>();
	for (let fi = 0; fi < folders.length; fi++) {
		const folder = folders[fi];
		if (folder.typeCompress !== 0) continue;
		const blocks: Uint8Array[] = [];
		let dOff = folder.coffCabStart;
		for (let bi = 0; bi < folder.cCFData; bi++) {
			if (dOff + 8 > bytes.length) break;
			const cbData = view.getUint16(dOff + 4, true);
			const dataStart = dOff + 8 + cbCFData;
			if (dataStart + cbData > bytes.length) break;
			blocks.push(bytes.subarray(dataStart, dataStart + cbData));
			dOff = dataStart + cbData;
		}
		const total = blocks.reduce((acc, b) => acc + b.length, 0);
		const merged = new Uint8Array(total);
		let pos = 0;
		for (const b of blocks) {
			merged.set(b, pos);
			pos += b.length;
		}
		folderPayloads.set(fi, merged);
	}

	const files: CabFileEntry[] = [];
	let fOff = header.coffFiles;
	for (let i = 0; i < header.cFiles; i++) {
		if (fOff + 16 > bytes.length) break;
		const size = view.getUint32(fOff, true);
		const folderOffset = view.getUint32(fOff + 4, true);
		const folderIndex = view.getUint16(fOff + 8, true);
		const date = view.getUint16(fOff + 10, true);
		const time = view.getUint16(fOff + 12, true);
		const attribs = view.getUint16(fOff + 14, true);
		fOff += 16;

		let end = fOff;
		while (end < bytes.length && bytes[end] !== 0) end++;
		const name = textDecoder.decode(bytes.subarray(fOff, end));
		fOff = end + 1;

		const folderData = folderPayloads.get(folderIndex);
		const data = folderData && folderOffset + size <= folderData.length
			? folderData.slice(folderOffset, folderOffset + size)
			: null;

		files.push({ name, size, folderOffset, folderIndex, date, time, attribs, data });
	}

	return { header, folders, files };
}

/**
 * Builds an uncompressed (typeCompress = NONE) MSCF cabinet archive.
 */
export function buildSyntheticCab(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
	const encodedNames = files.map((f) => textEncoder.encode(f.name + '\0'));
	const payloadSize = files.reduce((acc, f) => acc + f.data.length, 0);
	const coffFiles = 36 + 8; // CFHEADER (36) + 1 CFFOLDER (8)
	const filesSectionSize = files.reduce((acc, _, i) => acc + 16 + encodedNames[i].length, 0);
	const coffCabStart = coffFiles + filesSectionSize;
	const cfDataSize = 8 + payloadSize;
	const totalSize = coffCabStart + cfDataSize;

	const out = new Uint8Array(totalSize);
	const view = new DataView(out.buffer);

	// CFHEADER
	out.set(MSCF_SIGNATURE, 0);
	view.setUint32(8, totalSize, true);
	view.setUint32(16, coffFiles, true);
	out[24] = 3; // versionMinor
	out[25] = 1; // versionMajor
	view.setUint16(26, 1, true); // cFolders
	view.setUint16(28, files.length, true); // cFiles
	view.setUint16(30, 0, true); // flags
	view.setUint16(32, 1, true); // setID
	view.setUint16(34, 0, true); // iCabinet

	// CFFOLDER (uncompressed, 1 CFDATA block)
	view.setUint32(36, coffCabStart, true);
	view.setUint16(40, 1, true);
	view.setUint16(42, 0, true); // NONE

	// CFFILE entries
	let fOff = coffFiles;
	let uoff = 0;
	for (let i = 0; i < files.length; i++) {
		view.setUint32(fOff, files[i].data.length, true);
		view.setUint32(fOff + 4, uoff, true);
		view.setUint16(fOff + 8, 0, true); // folder 0
		view.setUint16(fOff + 10, 0x5821, true); // date
		view.setUint16(fOff + 12, 0x6000, true); // time
		view.setUint16(fOff + 14, 0x20, true); // archive
		fOff += 16;
		out.set(encodedNames[i], fOff);
		fOff += encodedNames[i].length;
		uoff += files[i].data.length;
	}

	// CFDATA block
	view.setUint32(coffCabStart, 0, true); // checksum (0 = omitted)
	view.setUint16(coffCabStart + 4, payloadSize, true); // cbData
	view.setUint16(coffCabStart + 6, payloadSize, true); // cbUncomp
	let dOff = coffCabStart + 8;
	for (const f of files) {
		out.set(f.data, dOff);
		dOff += f.data.length;
	}

	return out;
}

export function parseMsiPackage(bytes: Uint8Array): MsiPackageManifest {
	const cfb = parseCfb(bytes);
	const properties: Record<string, string> = {};
	const files: MsiFileSpec[] = [];
	const registryEntries: MsiRegistrySpec[] = [];
	const shortcuts: MsiShortcutSpec[] = [];
	const cabinets: CabArchive[] = [];

	// Scan for embedded MSCF cabinets in any stream
	const cabFileMap = new Map<string, Uint8Array>();
	const seenStreams = new Set<Uint8Array>();
	for (const data of cfb.streams.values()) {
		if (seenStreams.has(data)) continue;
		seenStreams.add(data);
		if (
			data.length >= 36 &&
			data[0] === MSCF_SIGNATURE[0] &&
			data[1] === MSCF_SIGNATURE[1] &&
			data[2] === MSCF_SIGNATURE[2] &&
			data[3] === MSCF_SIGNATURE[3]
		) {
			const cab = parseCab(data);
			cabinets.push(cab);
			for (const entry of cab.files) {
				if (entry.data) {
					cabFileMap.set(entry.name.toLowerCase(), entry.data);
				}
			}
		}
	}

	// Parse Property table stream if present (JSON or KEY=VALUE lines)
	const propStream = cfb.streams.get('!Property') ?? cfb.streams.get('Property');
	if (propStream) {
		const raw = textDecoder.decode(propStream).trim();
		if (raw.startsWith('{')) {
			const parsed = JSON.parse(raw) as Record<string, unknown>;
			for (const [k, v] of Object.entries(parsed)) {
				properties[k] = String(v);
			}
		} else {
			for (const line of raw.split(/\r?\n/)) {
				const eq = line.indexOf('=');
				if (eq > 0) {
					properties[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
				}
			}
		}
	}

	// Parse structured manifest stream if present (for synthetic/vibeOS MSI packages)
	const manifestStream = cfb.streams.get('!Manifest') ?? cfb.streams.get('Manifest');
	if (manifestStream) {
		const parsed = JSON.parse(textDecoder.decode(manifestStream)) as Partial<MsiPackageManifest>;
		if (parsed.properties) {
			Object.assign(properties, parsed.properties);
		}
		if (Array.isArray(parsed.files)) {
			for (const f of parsed.files) {
				const cabKey = (f.cabinetFile ?? f.id).toLowerCase();
				files.push({
					...f,
					content: f.content ?? cabFileMap.get(cabKey),
				});
			}
		}
		if (Array.isArray(parsed.registryEntries)) {
			registryEntries.push(...parsed.registryEntries);
		}
		if (Array.isArray(parsed.shortcuts)) {
			shortcuts.push(...parsed.shortcuts);
		}
	} else {
		// Fall back to individual File / Registry / Shortcut JSON streams or cabinet files
		const fileStream = cfb.streams.get('!File') ?? cfb.streams.get('File');
		if (fileStream) {
			const parsed = JSON.parse(textDecoder.decode(fileStream)) as MsiFileSpec[];
			for (const f of parsed) {
				const cabKey = (f.cabinetFile ?? f.id).toLowerCase();
				files.push({ ...f, content: f.content ?? cabFileMap.get(cabKey) });
			}
		} else if (cabinets.length > 0) {
			for (const cab of cabinets) {
				for (const f of cab.files) {
					files.push({
						id: f.name,
						targetPath: f.name,
						cabinetFile: f.name,
						content: f.data ?? new Uint8Array(0),
					});
				}
			}
		}

		const regStream = cfb.streams.get('!Registry') ?? cfb.streams.get('Registry');
		if (regStream) {
			const parsed = JSON.parse(textDecoder.decode(regStream)) as MsiRegistrySpec[];
			registryEntries.push(...parsed);
		}

		const lnkStream = cfb.streams.get('!Shortcut') ?? cfb.streams.get('Shortcut');
		if (lnkStream) {
			const parsed = JSON.parse(textDecoder.decode(lnkStream)) as MsiShortcutSpec[];
			shortcuts.push(...parsed);
		}
	}

	const productName = properties.ProductName ?? 'Unnamed Application';
	const productVersion = properties.ProductVersion ?? '1.0.0';
	const productCode = properties.ProductCode ?? `{VIBE-${productName.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)}}`;
	const manufacturer = properties.Manufacturer ?? 'Unknown Publisher';
	const defaultInstallDir = properties.TARGETDIR
		?? properties.INSTALLDIR
		?? `C:\\Program Files\\${productName}`;

	return {
		productCode,
		productName,
		productVersion,
		manufacturer,
		defaultInstallDir,
		properties,
		files,
		registryEntries,
		shortcuts,
		cabinets,
	};
}

/**
 * Helper to create a valid synthetic OLE CFB .msi binary containing an optional embedded MSCF cabinet.
 */
export function buildSyntheticMsi(
	manifest: Omit<MsiPackageManifest, 'cabinets'> & { embedCabinet?: boolean },
): Uint8Array {
	const streams: Record<string, Uint8Array> = {};
	const props: Record<string, string> = {
		ProductCode: manifest.productCode,
		ProductName: manifest.productName,
		ProductVersion: manifest.productVersion,
		Manufacturer: manifest.manufacturer,
		TARGETDIR: manifest.defaultInstallDir,
		...manifest.properties,
	};
	streams[encodeMsiStreamName('Property', true)] = textEncoder.encode(JSON.stringify(props));

	const cabFiles: Array<{ name: string; data: Uint8Array }> = [];
	const manifestFiles: MsiFileSpec[] = [];
	for (const f of manifest.files) {
		const rawBytes = f.content instanceof Uint8Array
			? f.content
			: textEncoder.encode(f.content ?? '');
		if (manifest.embedCabinet !== false) {
			const cabName = f.cabinetFile ?? f.id;
			cabFiles.push({ name: cabName, data: rawBytes });
			manifestFiles.push({ id: f.id, targetPath: f.targetPath, cabinetFile: cabName });
		} else {
			manifestFiles.push({
				id: f.id,
				targetPath: f.targetPath,
				content: textDecoder.decode(rawBytes),
			});
		}
	}

	if (cabFiles.length > 0) {
		streams['Data1.cab'] = buildSyntheticCab(cabFiles);
	}

	streams[encodeMsiStreamName('Manifest', true)] = textEncoder.encode(
		JSON.stringify({
			productCode: manifest.productCode,
			productName: manifest.productName,
			productVersion: manifest.productVersion,
			manufacturer: manifest.manufacturer,
			defaultInstallDir: manifest.defaultInstallDir,
			properties: props,
			files: manifestFiles,
			registryEntries: manifest.registryEntries,
			shortcuts: manifest.shortcuts,
		}),
	);

	return buildSyntheticCfb(streams);
}

interface RollbackAction {
	description: string;
	undo: () => Promise<void> | void;
}

interface StoredInstallReceipt {
	productCode: string;
	productName: string;
	installDir: string;
	files: string[];
	shortcuts: string[];
	registryEntries: Array<{ keyPath: string; valueName: string }>;
}

const UNINSTALL_ROOT = 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

function substituteProperties(template: string, props: Record<string, string>): string {
	return template.replace(/\[([A-Za-z0-9_]+)\]/g, (full, name: string) => props[name] ?? full);
}

function resolveShortcutPath(spec: MsiShortcutSpec): string {
	const fileName = spec.name.toLowerCase().endsWith('.lnk') ? spec.name : `${spec.name}.lnk`;
	if (spec.location === 'Desktop') {
		return `C:\\Users\\user\\Desktop\\${fileName}`;
	}
	if (spec.location === 'StartMenu') {
		return `C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\${fileName}`;
	}
	return joinWinPath(spec.location, fileName);
}

function serializeShortcutLnk(spec: MsiShortcutSpec, targetPath: string): Uint8Array {
	const payload = {
		format: 'vibeOS-LNK-1',
		name: spec.name,
		targetPath,
		arguments: spec.arguments ?? '',
		workingDirectory: spec.workingDirectory ?? parentDir(targetPath),
		description: spec.description ?? spec.name,
		iconLocation: spec.iconLocation ?? targetPath,
	};
	return textEncoder.encode(JSON.stringify(payload, null, 2));
}

export class MsiExecEngine {
	private readonly fs: MsiVirtualFs;
	private readonly registry: NtRegistry;
	private readonly onStep?: (stepName: string) => void;

	constructor(options: MsiExecutionOptions) {
		this.fs = options.fs;
		this.registry = options.registry;
		this.onStep = options.onStep;
	}

	async run(commandLine: string | string[]): Promise<MsiExecutionResult> {
		const parsed = parseMsiCommandLine(commandLine);
		const log: string[] = [];
		const addLog = (msg: string): void => {
			log.push(`MSI (s): ${msg}`);
		};

		addLog(`Command line parsed: action=${parsed.action} target="${parsed.target}" ui=${parsed.uiLevel}`);

		let result: MsiExecutionResult;
		if (parsed.action === 'help') {
			result = {
				ok: true,
				exitCode: MsiExitCode.ERROR_SUCCESS,
				action: 'help',
				productCode: null,
				productName: null,
				installDir: null,
				installedFiles: [],
				createdShortcuts: [],
				appliedRegistryKeys: [],
				rolledBack: false,
				error: null,
				log,
			};
		} else if (parsed.action === 'install' || parsed.action === 'admin' || parsed.action === 'repair') {
			result = await this.executeInstall(parsed, log, addLog);
		} else {
			result = await this.executeUninstall(parsed, log, addLog);
		}

		if (parsed.logFile) {
			try {
				await this.fs.mkdir(parentDir(parsed.logFile), true);
				await this.fs.writeBytes(parsed.logFile, textEncoder.encode(log.join('\r\n') + '\r\n'));
			} catch {
				// Logging failure must not mask the installer result
			}
		}

		return result;
	}

	private async executeInstall(
		cmd: MsiCommandLine,
		log: string[],
		addLog: (msg: string) => void,
	): Promise<MsiExecutionResult> {
		if (!cmd.target || !(await this.fs.exists(cmd.target))) {
			addLog(`Failed to open package: ${cmd.target}`);
			return {
				ok: false,
				exitCode: MsiExitCode.ERROR_INSTALL_PACKAGE_OPEN_FAILED,
				action: cmd.action,
				productCode: null,
				productName: null,
				installDir: null,
				installedFiles: [],
				createdShortcuts: [],
				appliedRegistryKeys: [],
				rolledBack: false,
				error: `This installation package could not be opened: ${cmd.target}`,
				log,
			};
		}

		let manifest: MsiPackageManifest;
		try {
			const bytes = await this.fs.readBytes(cmd.target);
			manifest = parseMsiPackage(bytes);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			addLog(`Package parse error: ${message}`);
			return {
				ok: false,
				exitCode: MsiExitCode.ERROR_INSTALL_PACKAGE_INVALID,
				action: cmd.action,
				productCode: null,
				productName: null,
				installDir: null,
				installedFiles: [],
				createdShortcuts: [],
				appliedRegistryKeys: [],
				rolledBack: false,
				error: message,
				log,
			};
		}

		const installDir = normalizePath(
			cmd.properties.INSTALLDIR ?? cmd.properties.TARGETDIR ?? manifest.defaultInstallDir,
		);
		const props: Record<string, string> = {
			...manifest.properties,
			...cmd.properties,
			TARGETDIR: installDir,
			INSTALLDIR: installDir,
			ProgramFilesFolder: 'C:\\Program Files',
			SystemFolder: 'C:\\Windows\\System32',
		};

		addLog(`Starting transaction for ${manifest.productName} ${manifest.productVersion} (${manifest.productCode})`);
		addLog(`Target directory: ${installDir}`);

		const undoStack: RollbackAction[] = [];
		const installedFiles: string[] = [];
		const createdShortcuts: string[] = [];
		const appliedRegistryKeys: string[] = [];

		try {
			// Step 1: Extract and write files
			this.onStep?.('extractFiles');
			await this.fs.mkdir(installDir, true);
			let totalBytes = 0;

			for (const fileSpec of manifest.files) {
				const resolvedRel = substituteProperties(fileSpec.targetPath, props);
				const fullPath = joinWinPath(installDir, resolvedRel);
				const dir = parentDir(fullPath);
				await this.fs.mkdir(dir, true);

				const existed = await this.fs.exists(fullPath);
				const prevBytes = existed ? await this.fs.readBytes(fullPath) : null;
				const payload = fileSpec.content instanceof Uint8Array
					? fileSpec.content
					: textEncoder.encode(fileSpec.content ?? '');

				await this.fs.writeBytes(fullPath, payload);
				totalBytes += payload.length;
				installedFiles.push(fullPath);
				addLog(`Installed file: ${fullPath} (${payload.length} bytes)`);

				undoStack.push({
					description: `Restore/remove file ${fullPath}`,
					undo: async () => {
						if (prevBytes !== null) {
							await this.fs.writeBytes(fullPath, prevBytes);
						} else if (await this.fs.exists(fullPath)) {
							await this.fs.unlink(fullPath);
						}
					},
				});
			}

			// Step 2: Apply registry entries
			this.onStep?.('applyRegistry');
			for (const regSpec of manifest.registryEntries) {
				const keyPath = substituteProperties(regSpec.keyPath, props);
				const keyExisted = this.registry.hasKey(keyPath);
				const prevVal = keyExisted ? this.registry.queryValue(keyPath, regSpec.valueName) : null;

				let val: RegValue;
				if (regSpec.type === 'REG_DWORD') {
					val = { type: RegValueType.REG_DWORD, data: Number(regSpec.data) >>> 0 };
				} else if (regSpec.type === 'REG_EXPAND_SZ') {
					val = { type: RegValueType.REG_EXPAND_SZ, data: substituteProperties(String(regSpec.data), props) };
				} else {
					val = { type: RegValueType.REG_SZ, data: substituteProperties(String(regSpec.data), props) };
				}

				this.registry.createKey(keyPath);
				this.registry.setValue(keyPath, regSpec.valueName, val);
				appliedRegistryKeys.push(`${keyPath}\\${regSpec.valueName}`);
				addLog(`Applied registry: ${keyPath} -> ${regSpec.valueName}`);

				undoStack.push({
					description: `Restore registry ${keyPath}\\${regSpec.valueName}`,
					undo: () => {
						if (prevVal !== null) {
							this.registry.setValue(keyPath, regSpec.valueName, prevVal);
						} else if (!keyExisted) {
							this.registry.deleteKey(keyPath);
						} else {
							this.registry.deleteValue(keyPath, regSpec.valueName);
						}
					},
				});
			}

			// Step 3: Create .lnk shortcuts
			this.onStep?.('createShortcuts');
			for (const sc of manifest.shortcuts) {
				const shortcutPath = resolveShortcutPath(sc);
				const targetPath = joinWinPath(installDir, substituteProperties(sc.targetPath, props));
				await this.fs.mkdir(parentDir(shortcutPath), true);
				const existed = await this.fs.exists(shortcutPath);
				const prevBytes = existed ? await this.fs.readBytes(shortcutPath) : null;

				await this.fs.writeBytes(shortcutPath, serializeShortcutLnk(sc, targetPath));
				createdShortcuts.push(shortcutPath);
				addLog(`Created shortcut: ${shortcutPath} -> ${targetPath}`);

				undoStack.push({
					description: `Restore/remove shortcut ${shortcutPath}`,
					undo: async () => {
						if (prevBytes !== null) {
							await this.fs.writeBytes(shortcutPath, prevBytes);
						} else if (await this.fs.exists(shortcutPath)) {
							await this.fs.unlink(shortcutPath);
						}
					},
				});
			}

			// Step 4: Register in Uninstall key
			this.onStep?.('registerUninstall');
			const uninstallKey = `${UNINSTALL_ROOT}\\${manifest.productCode}`;
			const uninstallExisted = this.registry.hasKey(uninstallKey);
			this.registry.createKey(uninstallKey);
			this.registry.setValue(uninstallKey, 'DisplayName', {
				type: RegValueType.REG_SZ,
				data: manifest.productName,
			});
			this.registry.setValue(uninstallKey, 'DisplayVersion', {
				type: RegValueType.REG_SZ,
				data: manifest.productVersion,
			});
			this.registry.setValue(uninstallKey, 'Publisher', {
				type: RegValueType.REG_SZ,
				data: manifest.manufacturer,
			});
			this.registry.setValue(uninstallKey, 'InstallLocation', {
				type: RegValueType.REG_SZ,
				data: installDir,
			});
			this.registry.setValue(uninstallKey, 'UninstallString', {
				type: RegValueType.REG_EXPAND_SZ,
				data: `MsiExec.exe /X${manifest.productCode}`,
			});
			this.registry.setValue(uninstallKey, 'WindowsInstaller', {
				type: RegValueType.REG_DWORD,
				data: 1,
			});
			this.registry.setValue(uninstallKey, 'EstimatedSize', {
				type: RegValueType.REG_DWORD,
				data: Math.max(1, Math.ceil(totalBytes / 1024)),
			});

			const receipt: StoredInstallReceipt = {
				productCode: manifest.productCode,
				productName: manifest.productName,
				installDir,
				files: installedFiles,
				shortcuts: createdShortcuts,
				registryEntries: manifest.registryEntries.map((r) => ({
					keyPath: substituteProperties(r.keyPath, props),
					valueName: r.valueName,
				})),
			};
			this.registry.setValue(uninstallKey, 'VibeOsInstallReceipt', {
				type: RegValueType.REG_SZ,
				data: JSON.stringify(receipt),
			});

			undoStack.push({
				description: `Remove Uninstall key ${uninstallKey}`,
				undo: () => {
					if (!uninstallExisted) {
						this.registry.deleteKey(uninstallKey);
					}
				},
			});

			this.onStep?.('commit');
			addLog(`Installation completed successfully for ${manifest.productName}`);

			return {
				ok: true,
				exitCode: MsiExitCode.ERROR_SUCCESS,
				action: cmd.action,
				productCode: manifest.productCode,
				productName: manifest.productName,
				installDir,
				installedFiles,
				createdShortcuts,
				appliedRegistryKeys,
				rolledBack: false,
				error: null,
				log,
			};
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			addLog(`Install error: ${message}. Initiating rollback (${undoStack.length} actions)...`);
			for (let i = undoStack.length - 1; i >= 0; i--) {
				try {
					await undoStack[i].undo();
					addLog(`Rolled back: ${undoStack[i].description}`);
				} catch (undoErr) {
					addLog(`Rollback warning (${undoStack[i].description}): ${String(undoErr)}`);
				}
			}
			return {
				ok: false,
				exitCode: MsiExitCode.ERROR_INSTALL_FAILURE,
				action: cmd.action,
				productCode: manifest.productCode,
				productName: manifest.productName,
				installDir,
				installedFiles: [],
				createdShortcuts: [],
				appliedRegistryKeys: [],
				rolledBack: true,
				error: message,
				log,
			};
		}
	}

	private async executeUninstall(
		cmd: MsiCommandLine,
		log: string[],
		addLog: (msg: string) => void,
	): Promise<MsiExecutionResult> {
		let productCode = cmd.target.trim();
		if (productCode && !productCode.startsWith('{') && (await this.fs.exists(productCode))) {
			const manifest = parseMsiPackage(await this.fs.readBytes(productCode));
			productCode = manifest.productCode;
		}

		const uninstallKey = `${UNINSTALL_ROOT}\\${productCode}`;
		if (!productCode || !this.registry.hasKey(uninstallKey)) {
			addLog(`Unknown product for uninstall: ${productCode}`);
			return {
				ok: false,
				exitCode: MsiExitCode.ERROR_UNKNOWN_PRODUCT,
				action: 'uninstall',
				productCode: productCode || null,
				productName: null,
				installDir: null,
				installedFiles: [],
				createdShortcuts: [],
				appliedRegistryKeys: [],
				rolledBack: false,
				error: `This action is only valid for products that are currently installed (${productCode}).`,
				log,
			};
		}

		const displayName = this.registry.queryString(uninstallKey, 'DisplayName', productCode);
		const installDir = this.registry.queryString(uninstallKey, 'InstallLocation', '');
		const receiptRaw = this.registry.queryString(uninstallKey, 'VibeOsInstallReceipt', '');
		const receipt = receiptRaw ? (JSON.parse(receiptRaw) as StoredInstallReceipt) : null;

		const removedFiles: string[] = [];
		const removedShortcuts: string[] = [];
		const removedRegistry: string[] = [];

		if (receipt) {
			for (const file of receipt.files) {
				if (await this.fs.exists(file)) {
					await this.fs.unlink(file);
					removedFiles.push(file);
					addLog(`Removed file: ${file}`);
				}
			}
			for (const sc of receipt.shortcuts) {
				if (await this.fs.exists(sc)) {
					await this.fs.unlink(sc);
					removedShortcuts.push(sc);
					addLog(`Removed shortcut: ${sc}`);
				}
			}
			for (const reg of receipt.registryEntries) {
				this.registry.deleteValue(reg.keyPath, reg.valueName);
				removedRegistry.push(`${reg.keyPath}\\${reg.valueName}`);
				addLog(`Removed registry value: ${reg.keyPath}\\${reg.valueName}`);
			}
		}

		this.registry.deleteKey(uninstallKey);
		addLog(`Removed Uninstall registration: ${uninstallKey}`);

		return {
			ok: true,
			exitCode: MsiExitCode.ERROR_SUCCESS,
			action: 'uninstall',
			productCode,
			productName: displayName,
			installDir: installDir || null,
			installedFiles: removedFiles,
			createdShortcuts: removedShortcuts,
			appliedRegistryKeys: removedRegistry,
			rolledBack: false,
			error: null,
			log,
		};
	}
}
