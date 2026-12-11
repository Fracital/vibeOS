// Virtual PE Stub Pack loader, O(1) export/import registry, and instant PE
// materialization / zero-allocation range reader for vibeOS NT binaries.

import { brotliDecode } from '../dos/brotliDecode';

export const PE_STUB_PACK_SCHEMA_VERSION = 1;
export const DEFAULT_PE_STUB_PACK_URL = '/catalogs/pe-stubs.json.br';

export const PE_MACHINE_X86 = 0x014c;
export const PE_MACHINE_X64 = 0x8664;

export const PE_IMAGE_FILE_DLL = 0x2000;

export interface PeStubVersionInfo {
	fileVersion?: string;
	productVersion?: string;
	fileDescription?: string;
	companyName?: string;
	productName?: string;
	originalFilename?: string;
}

// Compact tuple: [name, ordinal, rva]
export type PeStubExportTuple = readonly [name: string, ordinal: number, rva: number];

// Compact tuple: [name, virtualAddress, virtualSize, rawAddress, rawSize, characteristics]
export type PeStubSectionTuple = readonly [
	name: string,
	virtualAddress: number,
	virtualSize: number,
	rawAddress: number,
	rawSize: number,
	characteristics: number,
];

export interface PeStubEntry {
	name: string;
	osId: string;
	path: string;
	fileSize: number;
	machine: number;
	imageBase: number;
	sizeOfImage: number;
	entryPointRva: number;
	subsystem: number;
	characteristics: number;
	dllCharacteristics: number;
	timeDateStamp: number;
	headersB64: string;
	exports: PeStubExportTuple[];
	imports: Record<string, string[]>;
	versionInfo?: PeStubVersionInfo;
	iconDataUrl?: string;
	previewId?: string;
	sections: PeStubSectionTuple[];
}

export interface PeStubPackDocument {
	schemaVersion: number;
	generatedAt: string;
	stubCount: number;
	stubs: PeStubEntry[];
}

export interface PeExportMatch {
	dllName: string;
	name: string;
	ordinal: number;
	rva: number;
}

// Prefer newer mainstream Windows editions when picking a default entry for a basename.
const OS_PRIORITY: Readonly<Record<string, number>> = {
	win10: 100,
	win11: 98,
	win81: 95,
	win7: 92,
	winxp: 90,
	win2k: 85,
	winnt4: 75,
	winme: 65,
	win98: 60,
	win95: 55,
	winnt351: 50,
	winnt31: 45,
	synthetic: 40,
	local: 80,
};

export function normalizeStubPath(path: string): string {
	const replaced = path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '');
	const parts = replaced.split('/');
	const out: string[] = [];
	for (const part of parts) {
		if (!part || part === '.') continue;
		if (part === '..') out.pop();
		else out.push(part.toLowerCase());
	}
	return out.join('/');
}

export function normalizeModuleName(name: string): string {
	const cleaned = name.trim().replace(/\\/g, '/');
	const slash = cleaned.lastIndexOf('/');
	const base = (slash >= 0 ? cleaned.slice(slash + 1) : cleaned).toLowerCase();
	return base;
}

export function stripDllSuffix(name: string): string {
	const lower = normalizeModuleName(name);
	return lower.endsWith('.dll') ? lower.slice(0, -4) : lower;
}

export function decodeBase64Bytes(b64: string): Uint8Array {
	if (!b64) return new Uint8Array(0);
	if (typeof atob === 'function') {
		const bin = atob(b64);
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) {
			out[i] = bin.charCodeAt(i) & 0xff;
		}
		return out;
	}
	// Node fallback without importing node:buffer so browser bundlers stay clean.
	const g = globalThis as unknown as {
		Buffer?: { from(input: string, encoding: string): Uint8Array };
	};
	if (g.Buffer) {
		const buf = g.Buffer.from(b64, 'base64');
		return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
	}
	throw new Error('No base64 decoder available in this environment');
}

const headerDecodeCache = new WeakMap<PeStubEntry, Uint8Array>();

export function decodePeStubHeaders(entry: PeStubEntry): Uint8Array {
	const cached = headerDecodeCache.get(entry);
	if (cached) return cached;
	const decoded = decodeBase64Bytes(entry.headersB64);
	headerDecodeCache.set(entry, decoded);
	return decoded;
}

function findEdataSection(entry: PeStubEntry): PeStubSectionTuple | null {
	for (const sec of entry.sections) {
		if (sec[0].toLowerCase() === '.edata') {
			return sec;
		}
	}
	return null;
}

function rvaToSectionFileOffset(rva: number, sections: readonly PeStubSectionTuple[]): number | null {
	if (rva <= 0) return null;
	for (const sec of sections) {
		const vAddr = sec[1];
		const vSize = sec[2];
		const rawAddr = sec[3];
		const rawSize = sec[4];
		const span = Math.max(vSize, rawSize);
		if (rva >= vAddr && rva < vAddr + span) {
			const delta = rva - vAddr;
			if (delta < rawSize) {
				return rawAddr + delta;
			}
			return null;
		}
	}
	return null;
}

function getEntryPointStub(entry: PeStubEntry): { offset: number; bytes: Uint8Array } | null {
	const off = rvaToSectionFileOffset(entry.entryPointRva, entry.sections);
	if (off === null || off >= entry.fileSize) return null;
	const isDll = (entry.characteristics & PE_IMAGE_FILE_DLL) !== 0;
	if (isDll) {
		// DllMain returns TRUE (1): x86 stdcall pops 3 args (12 bytes), x64 uses ret.
		const bytes =
			entry.machine === PE_MACHINE_X64
				? new Uint8Array([0xb8, 0x01, 0x00, 0x00, 0x00, 0xc3])
				: new Uint8Array([0xb8, 0x01, 0x00, 0x00, 0x00, 0xc2, 0x0c, 0x00]);
		return { offset: off, bytes };
	}
	// Process entrypoint returns 0: xor eax, eax; ret
	return { offset: off, bytes: new Uint8Array([0x31, 0xc0, 0xc3]) };
}

/**
 * Builds a valid PE IMAGE_EXPORT_DIRECTORY section payload for the given export
 * list starting at `edataRva`. Export names are sorted lexicographically so
 * standard binary-search GetProcAddress loaders resolve every symbol.
 */
export function buildSyntheticExportSection(
	dllName: string,
	exports: readonly PeStubExportTuple[],
	edataRva: number,
	maxSize?: number,
): Uint8Array {
	if (exports.length === 0) return new Uint8Array(0);

	// Compute ordinal base and table span.
	let minOrd = Number.MAX_SAFE_INTEGER;
	let maxOrd = 0;
	for (const exp of exports) {
		const ord = exp[1] > 0 ? exp[1] : 1;
		if (ord < minOrd) minOrd = ord;
		if (ord > maxOrd) maxOrd = ord;
	}
	if (minOrd === Number.MAX_SAFE_INTEGER) {
		minOrd = 1;
		maxOrd = exports.length;
	}
	const base = minOrd;
	// Guard against wildly sparse ordinals blowing up the EAT.
	const ordinalSpan = maxOrd - base + 1;
	const compactOrdinals = ordinalSpan > exports.length + 4096;
	const numberOfFunctions = compactOrdinals ? exports.length : ordinalSpan;

	// Named exports sorted in ascending ASCII order per PE/COFF spec.
	const named: Array<{ name: string; ordIndex: number; rva: number }> = [];
	for (let i = 0; i < exports.length; i++) {
		const [name, ordinal, rva] = exports[i];
		const ordIndex = compactOrdinals ? i : Math.max(0, (ordinal > 0 ? ordinal : i + 1) - base);
		if (name) {
			named.push({ name, ordIndex, rva });
		}
	}
	named.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

	const numberOfNames = named.length;
	const headerSize = 40;
	const eatOffset = headerSize;
	const eatSize = numberOfFunctions * 4;
	const namePtrOffset = eatOffset + eatSize;
	const namePtrSize = numberOfNames * 4;
	const ordTableOffset = namePtrOffset + namePtrSize;
	const ordTableSize = numberOfNames * 2;

	let strOffset = ordTableOffset + ordTableSize;
	const dllNameOffset = strOffset;
	strOffset += dllName.length + 1;

	const nameOffsets = new Uint32Array(numberOfNames);
	for (let i = 0; i < numberOfNames; i++) {
		nameOffsets[i] = strOffset;
		strOffset += named[i].name.length + 1;
	}

	const totalSize = maxSize !== undefined ? Math.min(maxSize, strOffset) : strOffset;
	if (totalSize < headerSize) return new Uint8Array(0);

	// If maxSize truncates the tables, trim to what fits cleanly.
	const full = new Uint8Array(strOffset);
	const view = new DataView(full.buffer);

	// IMAGE_EXPORT_DIRECTORY (40 bytes)
	view.setUint32(0, 0, true); // Characteristics
	view.setUint32(4, 0, true); // TimeDateStamp
	view.setUint16(8, 0, true); // MajorVersion
	view.setUint16(10, 0, true); // MinorVersion
	view.setUint32(12, edataRva + dllNameOffset, true); // Name RVA
	view.setUint32(16, base, true); // Base
	view.setUint32(20, numberOfFunctions, true); // NumberOfFunctions
	view.setUint32(24, numberOfNames, true); // NumberOfNames
	view.setUint32(28, edataRva + eatOffset, true); // AddressOfFunctions
	view.setUint32(32, edataRva + namePtrOffset, true); // AddressOfNames
	view.setUint32(36, edataRva + ordTableOffset, true); // AddressOfNameOrdinals

	// Populate EAT
	for (let i = 0; i < exports.length; i++) {
		const [, ordinal, rva] = exports[i];
		const idx = compactOrdinals ? i : Math.max(0, (ordinal > 0 ? ordinal : i + 1) - base);
		if (idx < numberOfFunctions) {
			view.setUint32(eatOffset + idx * 4, rva >>> 0, true);
		}
	}

	// Populate Name Pointer Table, Ordinal Table, and ASCII strings
	for (let i = 0; i < dllName.length; i++) {
		full[dllNameOffset + i] = dllName.charCodeAt(i) & 0x7f;
	}
	full[dllNameOffset + dllName.length] = 0;

	for (let i = 0; i < numberOfNames; i++) {
		const item = named[i];
		const nOff = nameOffsets[i];
		view.setUint32(namePtrOffset + i * 4, edataRva + nOff, true);
		view.setUint16(ordTableOffset + i * 2, item.ordIndex & 0xffff, true);
		for (let c = 0; c < item.name.length; c++) {
			full[nOff + c] = item.name.charCodeAt(c) & 0x7f;
		}
		full[nOff + item.name.length] = 0;
	}

	return totalSize < full.length ? full.subarray(0, totalSize) : full;
}

const edataBuildCache = new WeakMap<PeStubEntry, Uint8Array>();

function getOrBuildEdata(entry: PeStubEntry): { rawAddress: number; rawSize: number; bytes: Uint8Array } | null {
	if (entry.exports.length === 0) return null;
	const sec = findEdataSection(entry);
	if (!sec) return null;
	const [, vAddr, , rawAddr, rawSize] = sec;
	if (rawAddr <= 0 || rawSize <= 0) return null;
	let bytes = edataBuildCache.get(entry);
	if (!bytes) {
		bytes = buildSyntheticExportSection(entry.name, entry.exports, vAddr, rawSize);
		edataBuildCache.set(entry, bytes);
	}
	return { rawAddress: rawAddr, rawSize, bytes };
}

/**
 * Reconstructs a valid PE binary Uint8Array from a PeStubEntry: exact DOS/PE
 * headers at offset 0, synthetic .edata export directory when present, minimal
 * entry-point return stub, and deterministic zero padding up to fileSize (or
 * maxBytes).
 */
export function materializeVirtualPeBytes(entry: PeStubEntry, maxBytes?: number): Uint8Array {
	const targetLen =
		maxBytes !== undefined
			? Math.max(0, Math.min(entry.fileSize, Math.floor(maxBytes)))
			: Math.max(0, entry.fileSize);
	if (targetLen === 0) return new Uint8Array(0);

	const out = new Uint8Array(targetLen);
	const headers = decodePeStubHeaders(entry);
	if (headers.length > 0) {
		const copyLen = Math.min(headers.length, targetLen);
		out.set(headers.subarray(0, copyLen), 0);
	}

	const epStub = getEntryPointStub(entry);
	if (epStub && epStub.offset < targetLen) {
		const copyLen = Math.min(epStub.bytes.length, targetLen - epStub.offset);
		out.set(epStub.bytes.subarray(0, copyLen), epStub.offset);
	}

	const edata = getOrBuildEdata(entry);
	if (edata && edata.rawAddress < targetLen) {
		const avail = Math.min(edata.bytes.length, edata.rawSize, targetLen - edata.rawAddress);
		if (avail > 0) {
			out.set(edata.bytes.subarray(0, avail), edata.rawAddress);
		}
	}

	return out;
}

/**
 * Zero-full-file-allocation range reader for a PeStubEntry. Allocates only the
 * requested slice length (clamped to fileSize), returning exact header bytes
 * for [0..headers.length), synthetic .edata bytes if overlapped, entry-point
 * stub bytes if overlapped, and zero padding for the rest up to fileSize.
 */
export function readVirtualPeRange(entry: PeStubEntry, offset: number, length: number): Uint8Array {
	if (!Number.isFinite(offset) || !Number.isFinite(length)) return new Uint8Array(0);
	const start = Math.floor(offset);
	const reqLen = Math.floor(length);
	if (start < 0 || reqLen <= 0 || start >= entry.fileSize) {
		return new Uint8Array(0);
	}

	const clampedLen = Math.min(reqLen, entry.fileSize - start);
	const end = start + clampedLen;
	const out = new Uint8Array(clampedLen);

	const copyOverlay = (srcStart: number, src: Uint8Array, limit = src.length): void => {
		const srcEnd = srcStart + Math.min(src.length, limit);
		const ovStart = Math.max(start, srcStart);
		const ovEnd = Math.min(end, srcEnd);
		if (ovEnd <= ovStart) return;
		const srcOffset = ovStart - srcStart;
		const dstOffset = ovStart - start;
		out.set(src.subarray(srcOffset, srcOffset + (ovEnd - ovStart)), dstOffset);
	};

	// 1. DOS + PE + OptionalHeader + Section Table at [0..headers.length)
	const headers = decodePeStubHeaders(entry);
	if (start < headers.length) {
		copyOverlay(0, headers);
	}

	// 2. Tiny entry-point stub if range overlaps it
	const epStub = getEntryPointStub(entry);
	if (epStub && end > epStub.offset && start < epStub.offset + epStub.bytes.length) {
		copyOverlay(epStub.offset, epStub.bytes);
	}

	// 3. Synthetic .edata section only if range overlaps it
	if (entry.exports.length > 0) {
		const sec = findEdataSection(entry);
		if (sec) {
			const rawAddr = sec[3];
			const rawSize = sec[4];
			if (end > rawAddr && start < rawAddr + rawSize) {
				const edata = getOrBuildEdata(entry);
				if (edata) {
					copyOverlay(edata.rawAddress, edata.bytes, edata.rawSize);
				}
			}
		}
	}

	return out;
}

function isPlainJsonBytes(bytes: Uint8Array): boolean {
	for (let i = 0; i < Math.min(bytes.length, 32); i++) {
		const b = bytes[i];
		if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
		return b === 0x7b; // '{'
	}
	return false;
}

function scoreEntryAsDefault(entry: PeStubEntry): number {
	let score = OS_PRIORITY[entry.osId.toLowerCase()] ?? 30;
	if (entry.exports.length > 0) score += 200;
	if (Object.keys(entry.imports).length > 0) score += 25;
	if (entry.versionInfo?.fileVersion) score += 10;
	if (entry.previewId || entry.iconDataUrl) score += 5;
	if (entry.machine === PE_MACHINE_X86) score += 3;
	return score;
}

export class PeStubRegistry {
	readonly schemaVersion: number;
	readonly generatedAt: string;
	private readonly entries: readonly PeStubEntry[];
	private readonly byOsPath = new Map<string, PeStubEntry>();
	private readonly byName = new Map<string, PeStubEntry[]>();
	private readonly defaultByName = new Map<string, PeStubEntry>();
	private readonly exportByName = new Map<string, Map<string, PeExportMatch>>();
	private readonly exportByNameLower = new Map<string, Map<string, PeExportMatch>>();
	private readonly exportByOrdinal = new Map<string, Map<number, PeExportMatch>>();

	constructor(doc: PeStubPackDocument) {
		this.schemaVersion = doc.schemaVersion ?? PE_STUB_PACK_SCHEMA_VERSION;
		this.generatedAt = doc.generatedAt ?? '';
		this.entries = Array.isArray(doc.stubs) ? doc.stubs : [];
		this.buildIndexes();
	}

	private buildIndexes(): void {
		const defaultScores = new Map<string, number>();

		for (const entry of this.entries) {
			const normName = normalizeModuleName(entry.name);
			const normPath = normalizeStubPath(entry.path);
			const osKey = `${entry.osId.toLowerCase()}:${normPath}`;
			this.byOsPath.set(osKey, entry);

			let bucket = this.byName.get(normName);
			if (!bucket) {
				bucket = [];
				this.byName.set(normName, bucket);
			}
			bucket.push(entry);

			const score = scoreEntryAsDefault(entry);
			const prevScore = defaultScores.get(normName) ?? -1;
			if (score > prevScore) {
				defaultScores.set(normName, score);
				this.defaultByName.set(normName, entry);
			}

			if (entry.exports && entry.exports.length > 0) {
				this.indexExportsForKey(normName, normName, entry.exports);
				const stem = stripDllSuffix(normName);
				if (stem !== normName) {
					this.indexExportsForKey(stem, normName, entry.exports);
				}
			}
		}
	}

	private indexExportsForKey(
		key: string,
		canonicalDllName: string,
		exports: readonly PeStubExportTuple[],
	): void {
		let exactMap = this.exportByName.get(key);
		let lowerMap = this.exportByNameLower.get(key);
		let ordMap = this.exportByOrdinal.get(key);
		if (!exactMap) {
			exactMap = new Map<string, PeExportMatch>();
			this.exportByName.set(key, exactMap);
		}
		if (!lowerMap) {
			lowerMap = new Map<string, PeExportMatch>();
			this.exportByNameLower.set(key, lowerMap);
		}
		if (!ordMap) {
			ordMap = new Map<number, PeExportMatch>();
			this.exportByOrdinal.set(key, ordMap);
		}

		for (const [name, ordinal, rva] of exports) {
			const match: PeExportMatch = { dllName: canonicalDllName, name, ordinal, rva };
			if (name) {
				if (!exactMap.has(name)) exactMap.set(name, match);
				const lower = name.toLowerCase();
				if (!lowerMap.has(lower)) lowerMap.set(lower, match);
			}
			if (ordinal > 0 && !ordMap.has(ordinal)) {
				ordMap.set(ordinal, match);
			}
		}
	}

	get size(): number {
		return this.entries.length;
	}

	getAllEntries(): readonly PeStubEntry[] {
		return this.entries;
	}

	listNames(): string[] {
		return [...this.defaultByName.keys()];
	}

	getByOsPath(osId: string, path: string): PeStubEntry | undefined {
		return this.byOsPath.get(`${osId.toLowerCase()}:${normalizeStubPath(path)}`);
	}

	getEntriesByName(name: string): readonly PeStubEntry[] {
		return this.byName.get(normalizeModuleName(name)) ?? [];
	}

	getEntry(nameOrPath: string, osId?: string): PeStubEntry | undefined {
		if (osId) {
			const byExact = this.getByOsPath(osId, nameOrPath);
			if (byExact) return byExact;
		}
		const normName = normalizeModuleName(nameOrPath);
		if (osId) {
			const bucket = this.byName.get(normName);
			if (bucket) {
				const lowerOs = osId.toLowerCase();
				for (const item of bucket) {
					if (item.osId.toLowerCase() === lowerOs) return item;
				}
			}
		}
		const direct = this.defaultByName.get(normName);
		if (direct) return direct;
		// Allow looking up DLLs without the .dll suffix (e.g. "kernel32").
		if (!normName.includes('.')) {
			return this.defaultByName.get(`${normName}.dll`);
		}
		return undefined;
	}

	/**
	 * O(1) export resolution by DLL name (with or without .dll) and either
	 * export name (exact first, case-insensitive fallback) or numeric ordinal
	 * (including "#123" / "Ordinal#123" strings).
	 */
	resolveExport(dllName: string, procNameOrOrdinal: string | number): PeExportMatch | null {
		const normDll = normalizeModuleName(dllName);
		const lookupKey = this.exportByName.has(normDll) ? normDll : stripDllSuffix(normDll);

		if (typeof procNameOrOrdinal === 'number') {
			return this.exportByOrdinal.get(lookupKey)?.get(procNameOrOrdinal) ?? null;
		}

		const proc = procNameOrOrdinal.trim();
		if (!proc) return null;

		if (proc.startsWith('#') || /^ordinal#\d+$/i.test(proc)) {
			const ordNum = Number.parseInt(proc.replace(/^ordinal#/i, '').replace(/^#/, ''), 10);
			if (Number.isFinite(ordNum)) {
				return this.exportByOrdinal.get(lookupKey)?.get(ordNum) ?? null;
			}
		}

		const exact = this.exportByName.get(lookupKey)?.get(proc);
		if (exact) return exact;
		return this.exportByNameLower.get(lookupKey)?.get(proc.toLowerCase()) ?? null;
	}

	/**
	 * Exact-case export name table for one DLL (with or without .dll), so a caller
	 * resolving many imports from the same DLL normalizes the DLL name once.
	 */
	getExportNameTable(dllName: string): ReadonlyMap<string, PeExportMatch> | undefined {
		const normDll = normalizeModuleName(dllName);
		return this.exportByName.get(normDll) ?? this.exportByName.get(stripDllSuffix(normDll));
	}

	/**
	 * O(1) import table lookup for a given executable or DLL name.
	 */
	getImports(imageName: string, osId?: string): Record<string, string[]> {
		const entry = this.getEntry(imageName, osId);
		if (!entry) return {};
		return entry.imports ?? {};
	}

	getHeadersBytes(entry: PeStubEntry): Uint8Array {
		return decodePeStubHeaders(entry);
	}

	materializeVirtualPeBytes(entry: PeStubEntry, maxBytes?: number): Uint8Array {
		return materializeVirtualPeBytes(entry, maxBytes);
	}

	readVirtualPeRange(entry: PeStubEntry, offset: number, length: number): Uint8Array {
		return readVirtualPeRange(entry, offset, length);
	}

	static fromDocument(doc: PeStubPackDocument): PeStubRegistry {
		return new PeStubRegistry(doc);
	}

	static fromBytes(bytes: Uint8Array): PeStubRegistry {
		const jsonBytes = isPlainJsonBytes(bytes) ? bytes : brotliDecode(bytes);
		const text = new TextDecoder().decode(jsonBytes);
		const doc = JSON.parse(text) as PeStubPackDocument;
		return new PeStubRegistry(doc);
	}

	static async loadFromUrl(
		url = DEFAULT_PE_STUB_PACK_URL,
		fetcher?: (url: string) => Promise<Uint8Array>,
	): Promise<PeStubRegistry> {
		let bytes: Uint8Array;
		if (fetcher) {
			bytes = await fetcher(url);
		} else {
			const resp = await fetch(url);
			if (!resp.ok) {
				throw new Error(`HTTP ${resp.status} loading PE stub pack from ${url}`);
			}
			bytes = new Uint8Array(await resp.arrayBuffer());
		}
		return PeStubRegistry.fromBytes(bytes);
	}
}

let singletonRegistry: PeStubRegistry | null = null;
let singletonLoadPromise: Promise<PeStubRegistry> | null = null;

export function getLoadedPeStubRegistry(): PeStubRegistry | null {
	return singletonRegistry;
}

export function setPeStubRegistry(registry: PeStubRegistry | null): void {
	singletonRegistry = registry;
	singletonLoadPromise = registry ? Promise.resolve(registry) : null;
}

export function resetPeStubRegistry(): void {
	singletonRegistry = null;
	singletonLoadPromise = null;
}

export async function getPeStubRegistry(
	url = DEFAULT_PE_STUB_PACK_URL,
	fetcher?: (url: string) => Promise<Uint8Array>,
): Promise<PeStubRegistry> {
	if (singletonRegistry) return singletonRegistry;
	if (!singletonLoadPromise) {
		singletonLoadPromise = PeStubRegistry.loadFromUrl(url, fetcher)
			.then((reg) => {
				singletonRegistry = reg;
				return reg;
			})
			.catch((err) => {
				singletonLoadPromise = null;
				throw err;
			});
	}
	return singletonLoadPromise;
}
