// Zero-latency AOT WebAssembly module loader and runtime binder for X86HleJit.
// Fetches pre-compiled Brotli-compressed .wasm.br modules from the vibeOS catalog
// (https://pages.eli.gift/vibedos/catalogs/aot/), compiles them asynchronously via
// WebAssembly.compile off the main thread, extracts the embedded "vibeos.aot.v1"
// block table custom section, and binds them directly to GuestMemory + X86HleJit.

import { brotliDecode } from '../../dos/brotliDecode';
import {
	AOT_CUSTOM_SECTION_NAME,
	parseAotCustomSection,
	type AotCustomSectionData,
} from './aotWasmCompiler';
import {
	CPU_STATE_ADDR,
	CPU_STATE_OFFSETS,
	GuestMemory,
	WASM_PAGE_SIZE,
} from './memory';
import type { X86Cpu } from './cpu';

export const AOT_CATALOG_BASE_URL = 'https://pages.eli.gift/vibedos/catalogs/aot';
export const LOCAL_AOT_INDEX_URL = '/catalogs/aot-index.json.br';
const AOT_CACHE_STORAGE_NAME = 'vibeos-aot-wasm-v1';

let aotCacheStoragePromise: Promise<Cache | null> | null = null;

function openAotCacheStorage(): Promise<Cache | null> {
	if (aotCacheStoragePromise) return aotCacheStoragePromise;
	if (typeof caches === 'undefined' || typeof caches.open !== 'function') {
		return Promise.resolve(null);
	}
	aotCacheStoragePromise = caches.open(AOT_CACHE_STORAGE_NAME).catch(() => null);
	return aotCacheStoragePromise;
}

async function readBytesFromCacheStorage(url: string): Promise<Uint8Array | null> {
	try {
		const cache = await openAotCacheStorage();
		if (!cache) return null;
		const hit = await cache.match(url);
		if (!hit) return null;
		const buf = await hit.arrayBuffer();
		return buf.byteLength > 0 ? new Uint8Array(buf) : null;
	} catch {
		return null;
	}
}

function writeBytesToCacheStorage(url: string, bytes: Uint8Array): void {
	if (bytes.byteLength === 0) return;
	void openAotCacheStorage()
		.then((cache) => {
			if (!cache) return;
			const copy = new Uint8Array(bytes.byteLength);
			copy.set(bytes);
			return cache.put(
				url,
				new Response(copy.buffer, {
					headers: { 'Content-Type': 'application/octet-stream' },
				}),
			);
		})
		.catch(() => {});
}

// Raw (decompressed) modules kept as application/wasm responses: compileStreaming on a
// Response is the path Chromium attaches its wasm code cache to, so a second launch skips
// most of the Liftoff and TurboFan work for modules it has seen.
async function compileFromCodeCache(url: string): Promise<WebAssembly.Module | null> {
	if (typeof WebAssembly.compileStreaming !== 'function') return null;
	try {
		const cache = await openAotCacheStorage();
		const hit = cache ? await cache.match(url) : undefined;
		return hit ? await WebAssembly.compileStreaming(hit) : null;
	} catch {
		return null;
	}
}

function storeForCodeCache(url: string, bytes: Uint8Array): void {
	if (typeof WebAssembly.compileStreaming !== 'function') return;
	void openAotCacheStorage()
		.then((cache) => cache?.put(url, new Response(bytes as BufferSource, { headers: { 'Content-Type': 'application/wasm' } })))
		.catch(() => {});
}

export interface AotIndexEntry {
	sha256: string;
	programId: string;
	name: string;
	url: string;
	blockCount: number;
	totalInsns: number;
	wasmBytes: number;
	compressedBytes: number;
	preferredImageBase: number;
	hasRelocs: boolean;
}

// One module of a binary. Binaries over the build's part size (tooling/build-aot-wasm-corpus.mjs
// --part-blocks) are several modules over contiguous RVA ranges; the rest have a single part.
export interface AotPartEntry {
	part: number;
	url: string;
	rvaStart: number;
	rvaEnd: number;
	blocks: number;
}

// shards/<first two hex digits of the sha256>.json.br: the per-binary lookup, so a session
// fetches a few KB for the binaries it maps instead of the full index
// shards-manifest.json, uploaded after every shard: its presence says the shards exist on the
// edge, and its stamp versions the shard URLs so a rebuild never serves a stale part list
interface AotShardManifest {
	stamp: string;
	prefixes: string[];
}

// how long a fetched manifest, or the fact that there is none, is trusted before asking again;
// without the remembered miss every worker session re-requested one 404 shard per binary
const SHARD_MANIFEST_TTL_MS = 10 * 60 * 1000;

interface AotShard {
	schemaVersion: number;
	modules: Record<string, { name: string; programId: string; blockCount: number; parts: AotPartEntry[] }>;
}

export interface AotCatalogIndex {
	schemaVersion: number;
	generatedAt: string;
	baseUrl: string;
	summary: {
		totalModules: number;
		totalPrograms: number;
		totalBlocks: number;
		totalInsns: number;
		totalWasmBytes: number;
		totalCompressedBytes: number;
	};
	modules: Record<string, AotIndexEntry>;
}

export type AotDispatchFn = (blockIdx: number, maxSteps: number, imageBase: number) => number;

export class LoadedAotModule {
	readonly sha256: string;
	// which module of a split binary this is (0 for single-module binaries)
	part = 0;
	readonly loadBase: number;
	readonly preferredImageBase: number;
	readonly hasRelocs: boolean;
	readonly blockCount: number;
	readonly totalInsns: number;
	readonly codeStartVa: number;
	readonly codeEndVa: number;
	readonly dispatch: AotDispatchFn;
	private readonly startRvas: Uint32Array;
	private readonly endRvas: Uint32Array;
	private readonly rvaToBlockIdx: Map<number, number>;
	private readonly invalidated: Uint8Array;
	private invalidatedCount = 0;

	constructor(
		sha256: string,
		loadBase: number,
		meta: AotCustomSectionData,
		dispatch: AotDispatchFn,
	) {
		this.sha256 = sha256;
		this.loadBase = loadBase >>> 0;
		this.preferredImageBase = meta.preferredImageBase >>> 0;
		this.hasRelocs = meta.hasRelocs;
		this.blockCount = meta.blockCount;
		this.totalInsns = meta.totalInsns;
		this.codeStartVa = (this.loadBase + meta.codeRvaStart) >>> 0;
		this.codeEndVa = (this.loadBase + meta.codeRvaEnd) >>> 0;
		this.dispatch = dispatch;
		this.startRvas = meta.startRvas;
		this.endRvas = meta.endRvas;
		this.rvaToBlockIdx = new Map<number, number>();
		for (let i = 0; i < meta.blockCount; i++) {
			this.rvaToBlockIdx.set(meta.startRvas[i], i);
		}
		this.invalidated = new Uint8Array(meta.blockCount);
	}

	containsVa(va: number): boolean {
		const u = va >>> 0;
		return u >= this.codeStartVa && u < this.codeEndVa;
	}

	lookupBlock(eip: number): number {
		const u = eip >>> 0;
		if (u < this.codeStartVa || u >= this.codeEndVa) return -1;
		const rva = (u - this.loadBase) >>> 0;
		const idx = this.rvaToBlockIdx.get(rva);
		if (idx === undefined) return -1;
		if (this.invalidatedCount > 0 && this.invalidated[idx] !== 0) return -1;
		return idx;
	}

	invalidateRange(addr: number, len: number): void {
		if (len <= 0 || this.blockCount === 0) return;
		const start = addr >>> 0;
		const end = (start + (len >>> 0)) >>> 0;
		if (end <= this.codeStartVa || start >= this.codeEndVa) return;

		const rvaStart = start > this.loadBase ? ((start - this.loadBase) >>> 0) : 0;
		const rvaEnd = end > this.loadBase ? ((end - this.loadBase) >>> 0) : 0;

		// Binary search for first block with startRva >= rvaEnd; walk backward over overlapping blocks
		let lo = 0;
		let hi = this.blockCount;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (this.startRvas[mid] < rvaEnd) lo = mid + 1;
			else hi = mid;
		}
		for (let i = lo - 1; i >= 0; i--) {
			if (this.endRvas[i] <= rvaStart) {
				// Blocks can overlap in x86 variable-length code, so scan back up to 512 bytes
				if (this.startRvas[i] + 512 <= rvaStart) break;
				continue;
			}
			if (this.startRvas[i] < rvaEnd && this.endRvas[i] > rvaStart) {
				if (this.invalidated[i] === 0) {
					this.invalidated[i] = 1;
					this.invalidatedCount++;
				}
			}
		}
	}

	executeBurst(cpu: X86Cpu, blockIdx: number, maxSteps: number): number {
		const mem = cpu.mem;
		// Sync registers, EFLAGS, and FS_BASE into CPU_STATE_ADDR (0x1000)
		const regs = cpu.regs;
		const u32 = mem.u32;
		const baseIdx = CPU_STATE_ADDR >>> 2;
		u32[baseIdx] = regs[0];
		u32[baseIdx + 1] = regs[1];
		u32[baseIdx + 2] = regs[2];
		u32[baseIdx + 3] = regs[3];
		u32[baseIdx + 4] = regs[4];
		u32[baseIdx + 5] = regs[5];
		u32[baseIdx + 6] = regs[6];
		u32[baseIdx + 7] = regs[7];
		u32[baseIdx + (CPU_STATE_OFFSETS.EIP >>> 2)] = cpu.eip >>> 0;
		u32[baseIdx + (CPU_STATE_OFFSETS.EFLAGS >>> 2)] = cpu.eflags >>> 0;
		u32[baseIdx + (CPU_STATE_OFFSETS.FS_BASE >>> 2)] = cpu.fsBase >>> 0;

		const ran = this.dispatch(blockIdx | 0, maxSteps | 0, this.loadBase | 0) | 0;

		// Refresh typed array view in case GuestMemory grew during a fallback write
		const outU32 = mem.u32;
		regs[0] = outU32[baseIdx];
		regs[1] = outU32[baseIdx + 1];
		regs[2] = outU32[baseIdx + 2];
		regs[3] = outU32[baseIdx + 3];
		regs[4] = outU32[baseIdx + 4];
		regs[5] = outU32[baseIdx + 5];
		regs[6] = outU32[baseIdx + 6];
		regs[7] = outU32[baseIdx + 7];
		cpu.eip = outU32[baseIdx + (CPU_STATE_OFFSETS.EIP >>> 2)] >>> 0;
		cpu.eflags = outU32[baseIdx + (CPU_STATE_OFFSETS.EFLAGS >>> 2)] | 0;

		return ran > 0 ? ran : 0;
	}
}

function readU32Leb(bytes: Uint8Array, pos: number): { val: number; next: number } {
	let val = 0;
	let shift = 0;
	let p = pos;
	while (p < bytes.length) {
		const b = bytes[p++];
		val |= (b & 0x7f) << shift;
		if ((b & 0x80) === 0) break;
		shift += 7;
	}
	return { val: val >>> 0, next: p };
}

function encodeU32Leb(val: number): number[] {
	const out: number[] = [];
	let v = val >>> 0;
	do {
		let b = v & 0x7f;
		v >>>= 7;
		if (v !== 0) b |= 0x80;
		out.push(b);
	} while (v !== 0);
	return out;
}

// Rewrites the non-shared `(memory (import "env" "mem") 1)` descriptor in a pre-compiled
// AOT WASM binary to `(memory (import "env" "mem") 1 <maxPages> shared)` when GuestMemory
// is backed by a SharedArrayBuffer.
export function patchWasmMemoryImportForShared(
	wasmBytes: Uint8Array,
	maxPages: number,
): Uint8Array {
	if (wasmBytes.length < 16) return wasmBytes;
	let pos = 8; // skip \0asm + version
	while (pos < wasmBytes.length) {
		const secId = wasmBytes[pos++];
		const lenRes = readU32Leb(wasmBytes, pos);
		const secPayloadStart = lenRes.next;
		const secPayloadEnd = secPayloadStart + lenRes.val;
		if (secId === 2) {
			// Import section: first import is env.mem -> [count][3,"env"][3,"mem"][0x02, 0x00, 0x01]
			const cntRes = readU32Leb(wasmBytes, secPayloadStart);
			let p = cntRes.next;
			const modLen = readU32Leb(wasmBytes, p);
			p = modLen.next + modLen.val;
			const nameLen = readU32Leb(wasmBytes, p);
			p = nameLen.next + nameLen.val;
			if (
				p + 3 <= secPayloadEnd &&
				wasmBytes[p] === 0x02 &&
				wasmBytes[p + 1] === 0x00 &&
				wasmBytes[p + 2] === 0x01
			) {
				const maxLeb = encodeU32Leb(Math.max(1, maxPages >>> 0));
				const newLimits = [0x02, 0x03, 0x01, ...maxLeb];
				const newPayloadLen = lenRes.val - 3 + newLimits.length;
				const newLenLeb = encodeU32Leb(newPayloadLen);
				const out = new Uint8Array(
					wasmBytes.length - (secPayloadStart - (pos)) - 3 + newLenLeb.length + newLimits.length,
				);
				let w = 0;
				out.set(wasmBytes.subarray(0, pos), w); w += pos;
				out.set(newLenLeb, w); w += newLenLeb.length;
				out.set(wasmBytes.subarray(secPayloadStart, p), w); w += p - secPayloadStart;
				out.set(newLimits, w); w += newLimits.length;
				out.set(wasmBytes.subarray(p + 3), w);
				return out;
			}
			break;
		}
		pos = secPayloadEnd;
	}
	return wasmBytes;
}

function buildImportObject(mem: GuestMemory): WebAssembly.Imports {
	return {
		env: {
			mem: mem.wasmMemory,
			readU8: (addr: number) => mem.readU8(addr >>> 0),
			readU16: (addr: number) => mem.readU16(addr >>> 0),
			readU32: (addr: number) => mem.readU32(addr >>> 0) | 0,
			writeU8: (addr: number, val: number) => { mem.writeU8(addr >>> 0, val & 0xff); },
			writeU16: (addr: number, val: number) => { mem.writeU16(addr >>> 0, val & 0xffff); },
			writeU32: (addr: number, val: number) => { mem.writeU32(addr >>> 0, val >>> 0); },
		},
	};
}

const parsedAotMetaCache = new WeakMap<WebAssembly.Module, AotCustomSectionData | null>();

function getOrParseAotMeta(module: WebAssembly.Module): AotCustomSectionData | null {
	if (parsedAotMetaCache.has(module)) {
		return parsedAotMetaCache.get(module) ?? null;
	}
	const sections = WebAssembly.Module.customSections(module, AOT_CUSTOM_SECTION_NAME);
	if (!sections || sections.length === 0) {
		parsedAotMetaCache.set(module, null);
		return null;
	}
	const meta = parseAotCustomSection(new Uint8Array(sections[0]));
	const valid = meta && meta.blockCount > 0 ? meta : null;
	parsedAotMetaCache.set(module, valid);
	return valid;
}

function bindCompiledModule(
	module: WebAssembly.Module,
	mem: GuestMemory,
	loadBase: number,
	sha256: string,
	part = 0,
): LoadedAotModule | null {
	const meta = getOrParseAotMeta(module);
	if (!meta) return null;

	// If the PE had no .reloc table and was relocated to a different base, do not use AOT
	if (!meta.hasRelocs && (loadBase >>> 0) !== (meta.preferredImageBase >>> 0)) {
		return null;
	}

	const instance = new WebAssembly.Instance(module, buildImportObject(mem));
	const dispatch = instance.exports.dispatch as AotDispatchFn | undefined;
	if (typeof dispatch !== 'function') return null;

	const bound = new LoadedAotModule(sha256, loadBase, meta, dispatch);
	bound.part = part;
	return bound;
}

export interface StudioAotIndexPart {
	part: number;
	url: string;
	rvaStart?: number;
	rvaEnd?: number;
	blocks?: number;
	wasmBytes?: number;
	compressedBytes?: number;
}

export interface StudioAotIndexEntry {
	name: string;
	sha256?: string;
	url?: string;
	parts?: StudioAotIndexPart[];
	part?: number;
	loadBase?: number;
	preferredImageBase?: number;
	timeDateStamp?: number;
	sizeOfImage?: number;
	blockCount?: number;
	wasmBytes?: number;
}

export interface StudioAotIndex {
	schemaVersion?: number;
	generatedAt?: string;
	baseUrl?: string;
	modules: StudioAotIndexEntry[] | Record<string, StudioAotIndexEntry>;
}

export interface StudioAotBindResult {
	indexLoaded: boolean;
	modulesLoaded: number;
	blocksCount: number;
	matchedNames: string[];
}

/**
 * Bind pre-compiled Studio AOT `.wasm` / `.wasm.br` modules listed in `indexUrl`
 * (supports both flat array and `AotCatalogIndex` `Record<sha, entry>` with `parts[]`)
 * against a restored `GuestMemory` and `X86HleJit`. Caches raw `.wasm` responses in
 * `CacheStorage` for Chromium's wasm code cache. Fails silently when the index is
 * not staged yet (never throws).
 */
export async function bindStudioAotModules(options: {
	indexUrl: string;
	loadedModules: Map<string, number>;
	mem: GuestMemory;
	attachModule: (mod: LoadedAotModule) => void;
	fetchImpl?: typeof fetch;
	cacheStorage?: Cache | null;
	decodeBrotli?: (bytes: Uint8Array) => Uint8Array;
	maxParts?: number;
}): Promise<StudioAotBindResult> {
	const fetchFn = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
	if (!fetchFn) {
		return { indexLoaded: false, modulesLoaded: 0, blocksCount: 0, matchedNames: [] };
	}
	let index: StudioAotIndex | null = null;
	try {
		const res = await fetchFn(options.indexUrl, { cache: 'no-cache' });
		if (!res.ok) {
			return { indexLoaded: false, modulesLoaded: 0, blocksCount: 0, matchedNames: [] };
		}
		index = (await res.json()) as StudioAotIndex;
	} catch {
		return { indexLoaded: false, modulesLoaded: 0, blocksCount: 0, matchedNames: [] };
	}
	const entryList: StudioAotIndexEntry[] = !index || !index.modules
		? []
		: Array.isArray(index.modules)
			? index.modules
			: Object.values(index.modules);
	if (entryList.length === 0) {
		return { indexLoaded: true, modulesLoaded: 0, blocksCount: 0, matchedNames: [] };
	}

	const baseDir = options.indexUrl.slice(0, options.indexUrl.lastIndexOf('/') + 1);
	const lowerLoaded = new Map<string, number>();
	for (const [k, v] of options.loadedModules.entries()) {
		lowerLoaded.set(k.toLowerCase(), v >>> 0);
	}
	const sharedMaxPages = options.mem.isShared
		? Math.max(1, Math.ceil(options.mem.maxBytes / WASM_PAGE_SIZE))
		: undefined;
	const cache = options.cacheStorage !== undefined ? options.cacheStorage : await openAotCacheStorage();
	const decodeBr = options.decodeBrotli ?? brotliDecode;

	const workItems: Array<{ entry: StudioAotIndexEntry; loadBase: number; partIdx: number; partUrl: string }> = [];
	for (const entry of entryList) {
		if (!entry || typeof entry.name !== 'string') continue;
		const baseName = entry.name.toLowerCase();
		const loadBase = lowerLoaded.get(baseName) ?? (typeof entry.loadBase === 'number' ? entry.loadBase >>> 0 : 0);
		if (loadBase === 0) continue;
		// Verify PE header identity (timeDateStamp + sizeOfImage) when present in the index
		// so a stale AOT module is never bound to a different binary version.
		if (entry.timeDateStamp !== undefined || entry.sizeOfImage !== undefined) {
			if (options.mem.isMapped(loadBase, 0x400) && options.mem.readU16(loadBase) === 0x5a4d) {
				const eLfanew = options.mem.readU32(loadBase + 0x3c) >>> 0;
				const peOff = (loadBase + eLfanew) >>> 0;
				if (options.mem.isMapped(peOff, 0x58) && options.mem.readU32(peOff) === 0x0000_4550) {
					const actualTimeDateStamp = options.mem.readU32(peOff + 4 + 4) >>> 0;
					const actualSizeOfImage = options.mem.readU32(peOff + 24 + 56) >>> 0;
					if (
						(entry.timeDateStamp !== undefined && actualTimeDateStamp !== (entry.timeDateStamp >>> 0)) ||
						(entry.sizeOfImage !== undefined && actualSizeOfImage !== (entry.sizeOfImage >>> 0))
					) {
						console.warn(
							'[vibestudio-aot] skipping %s: PE identity mismatch (guest ts=0x%s size=0x%s, aot ts=0x%s size=0x%s)',
							entry.name,
							actualTimeDateStamp.toString(16),
							actualSizeOfImage.toString(16),
							(entry.timeDateStamp ?? 0).toString(16),
							(entry.sizeOfImage ?? 0).toString(16),
						);
						continue;
					}
				}
			}
		}
		if (Array.isArray(entry.parts) && entry.parts.length > 0) {
			for (const p of entry.parts) {
				if (p && typeof p.url === 'string') {
					workItems.push({ entry, loadBase, partIdx: p.part ?? 0, partUrl: p.url });
				}
			}
		} else if (typeof entry.url === 'string') {
			workItems.push({ entry, loadBase, partIdx: entry.part ?? 0, partUrl: entry.url });
		}
	}
	const limitedItems = options.maxParts && options.maxParts > 0 ? workItems.slice(0, options.maxParts) : workItems;

	let modulesLoaded = 0;
	let blocksCount = 0;
	const matchedNames: string[] = [];

	const hostConc = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 4) : 4;
	const fetchConcurrency = Math.min(8, Math.max(4, hostConc), limitedItems.length);
	let nextIdx = 0;
	const worker = async (): Promise<void> => {
		while (true) {
			const idx = nextIdx++;
			if (idx >= limitedItems.length) return;
			const { entry, loadBase, partIdx, partUrl } = limitedItems[idx];
			const baseName = entry.name.toLowerCase();
			const rawUrl = partUrl.startsWith('http') || partUrl.startsWith('/')
				? partUrl
				: `${baseDir}${partUrl}`;
			const isBrotli = partUrl.toLowerCase().endsWith('.br');
			const fetchUrl = entry.sha256 ? `${rawUrl}?sha=${entry.sha256.slice(0, 12)}` : rawUrl;
			const cacheKey = entry.sha256 ? `${rawUrl}?sha256=${entry.sha256}&p=${partIdx}` : rawUrl;

			try {
				let mod: WebAssembly.Module | null = null;
				if (cache) {
					try {
						const hit = await cache.match(cacheKey);
						if (hit && hit.ok) {
							if (typeof WebAssembly.compileStreaming === 'function' && !sharedMaxPages) {
								mod = await WebAssembly.compileStreaming(hit);
							} else {
								const raw = new Uint8Array(await hit.arrayBuffer());
								const patched = sharedMaxPages ? patchWasmMemoryImportForShared(raw, sharedMaxPages) : raw;
								mod = await WebAssembly.compile(patched as BufferSource);
							}
						}
					} catch {
						mod = null;
					}
				}
				if (!mod) {
					const res = await fetchFn(fetchUrl);
					if (!res.ok) continue;
					const wire = new Uint8Array(await res.arrayBuffer());
					if (wire.byteLength < 8) continue;
					// Only decode Brotli manually if the bytes are not already raw WASM (\0asm).
					const isRawWasm = wire[0] === 0x00 && wire[1] === 0x61 && wire[2] === 0x73 && wire[3] === 0x6d;
					const raw = isBrotli && !isRawWasm ? decodeBr(wire) : wire;
					if (raw.byteLength < 8) continue;
					if (cache) {
						cache
							.put(
								cacheKey,
								new Response(raw.slice(), { headers: { 'Content-Type': 'application/wasm' } }),
							)
							.catch(() => {});
					}
					const patched = sharedMaxPages ? patchWasmMemoryImportForShared(raw, sharedMaxPages) : raw;
					mod = await WebAssembly.compile(patched as BufferSource);
				}
				const bound = bindCompiledModule(
					mod,
					options.mem,
					loadBase,
					entry.sha256 ?? baseName,
					partIdx,
				);
				if (!bound) continue;
				options.attachModule(bound);
				modulesLoaded += 1;
				blocksCount += bound.blockCount;
				if (!matchedNames.includes(entry.name)) matchedNames.push(entry.name);
			} catch {
				// Non-fatal: X86HleJit executes normally without this AOT module.
			}
		}
	};
	await Promise.all(Array.from({ length: fetchConcurrency }, () => worker()));

	return { indexLoaded: true, modulesLoaded, blocksCount, matchedNames };
}

export async function instantiateAotModule(
	wasmBytes: Uint8Array,
	mem: GuestMemory,
	loadBase: number,
	sha256 = '',
): Promise<LoadedAotModule | null> {
	let bytes = wasmBytes;
	if (mem.isShared) {
		const maxPages = Math.max(1, Math.ceil(mem.maxBytes / WASM_PAGE_SIZE));
		bytes = patchWasmMemoryImportForShared(wasmBytes, maxPages);
	}
	const module = await WebAssembly.compile(bytes as BufferSource);
	return bindCompiledModule(module, mem, loadBase, sha256);
}

export function instantiateAotModuleSync(
	wasmBytes: Uint8Array,
	mem: GuestMemory,
	loadBase: number,
	sha256 = '',
): LoadedAotModule | null {
	let bytes = wasmBytes;
	if (mem.isShared) {
		const maxPages = Math.max(1, Math.ceil(mem.maxBytes / WASM_PAGE_SIZE));
		bytes = patchWasmMemoryImportForShared(wasmBytes, maxPages);
	}
	const module = new WebAssembly.Module(bytes as BufferSource);
	return bindCompiledModule(module, mem, loadBase, sha256);
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string | null> {
	const subtle = globalThis.crypto?.subtle;
	if (!subtle) return null;
	const digest = await subtle.digest('SHA-256', bytes as BufferSource);
	const arr = new Uint8Array(digest);
	let hex = '';
	for (let i = 0; i < arr.length; i++) {
		hex += arr[i].toString(16).padStart(2, '0');
	}
	return hex;
}

export interface AotLoaderOptions {
	baseUrl?: string;
	localIndexUrl?: string;
	fetchImpl?: typeof fetch;
	decompressBrotli?: (bytes: Uint8Array) => Uint8Array | Promise<Uint8Array>;
	useCacheStorage?: boolean;
}

export interface AotPrefetchOptions {
	sharedMaxPages?: number;
	maxModules?: number;
}

function normalizeAotLookupKeys(raw: string): string[] {
	const trimmed = raw.trim().toLowerCase();
	if (!trimmed) return [];
	const normalized = trimmed.replace(/\\/g, '/');
	const slash = normalized.lastIndexOf('/');
	const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
	const stem = base.replace(/\.(exe|dll|com|ocx|cpl|drv|bpl|scr)$/i, '');
	const strippedPrefix = stem.replace(/^(win(?:95|98|me|nt4|2k|xp|7|81|10|11)|vapp|game)-/, '');
	const out: string[] = [];
	for (const candidate of [base, stem, strippedPrefix]) {
		if (candidate && !out.includes(candidate)) {
			out.push(candidate);
		}
	}
	return out;
}

export class AotWasmLoader {
	private readonly baseUrl: string;
	private readonly localIndexUrl: string;
	private readonly fetchImpl: typeof fetch | undefined;
	private readonly decompressBrotli: (bytes: Uint8Array) => Uint8Array | Promise<Uint8Array>;
	private readonly useCacheStorage: boolean;
	private indexPromise: Promise<AotCatalogIndex | null> | null = null;
	private indexCache: AotCatalogIndex | null = null;
	private nameLookup: Map<string, AotIndexEntry[]> | null = null;
	private readonly rawWasmCache = new Map<string, Promise<Uint8Array | null>>();
	private readonly compiledCache = new Map<string, Promise<WebAssembly.Module | null>>();
	private readonly compiledModules = new Map<string, WebAssembly.Module>();
	private readonly shardCache = new Map<string, Promise<AotShard | null>>();
	private shardManifest: Promise<{ stamp: string; prefixes: Set<string> } | null> | null = null;
	private readonly partsCache = new Map<string, Promise<AotPartEntry[] | null>>();
	private readonly partsResolved = new Map<string, AotPartEntry[]>();
	// decompressed module bytes handed over by an app bundle, keyed `${sha256}:${part}`
	private readonly providedBytes = new Map<string, Uint8Array>();

	constructor(options: AotLoaderOptions = {}) {
		this.baseUrl = (options.baseUrl ?? AOT_CATALOG_BASE_URL).replace(/\/+$/, '');
		this.localIndexUrl = options.localIndexUrl ?? LOCAL_AOT_INDEX_URL;
		this.fetchImpl = options.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined);
		this.decompressBrotli = options.decompressBrotli ?? ((bytes) => brotliDecode(bytes));
		this.useCacheStorage =
			options.useCacheStorage ?? (!options.fetchImpl && typeof caches !== 'undefined');
	}

	private buildNameLookup(index: AotCatalogIndex): Map<string, AotIndexEntry[]> {
		const map = new Map<string, AotIndexEntry[]>();
		const add = (key: string, entry: AotIndexEntry): void => {
			if (!key) return;
			let list = map.get(key);
			if (!list) {
				list = [];
				map.set(key, list);
			}
			if (!list.includes(entry)) {
				list.push(entry);
			}
		};
		for (const entry of Object.values(index.modules)) {
			if (entry.name) {
				for (const key of normalizeAotLookupKeys(entry.name)) {
					add(key, entry);
				}
			}
			if (entry.programId) {
				for (const key of normalizeAotLookupKeys(entry.programId)) {
					add(key, entry);
				}
			}
		}
		return map;
	}

	private resolveEntryUrl(entry: { url: string }): string {
		return entry.url.startsWith('http') ? entry.url : `${this.baseUrl}/${entry.url}`;
	}

	private resolveEntriesForQuery(query: string, index: AotCatalogIndex): AotIndexEntry[] {
		const clean = query.trim().toLowerCase();
		if (!clean) return [];
		const direct = index.modules[clean];
		if (direct) return [direct];
		if (!this.nameLookup) {
			this.nameLookup = this.buildNameLookup(index);
		}
		const matches: AotIndexEntry[] = [];
		const seen = new Set<string>();
		for (const key of normalizeAotLookupKeys(clean)) {
			const list = this.nameLookup.get(key);
			if (!list) continue;
			for (const entry of list) {
				const sha = entry.sha256.toLowerCase();
				if (!seen.has(sha)) {
					seen.add(sha);
					matches.push(entry);
				}
			}
		}
		return matches;
	}

	private async fetchAndDecompressWasm(entry: { url: string }): Promise<Uint8Array | null> {
		const url = this.resolveEntryUrl(entry);
		const normSha = url;
		let pending = this.rawWasmCache.get(normSha);
		if (!pending) {
			const doFetch = this.fetchImpl;
			if (!doFetch) return null;
			pending = (async () => {
				try {
					let compressed: Uint8Array | null = null;
					if (this.useCacheStorage) {
						compressed = await readBytesFromCacheStorage(url);
					}
					if (!compressed) {
						const res = await doFetch(url);
						if (!res.ok) return null;
						compressed = new Uint8Array(await res.arrayBuffer());
						if (this.useCacheStorage && compressed.byteLength > 0) {
							writeBytesToCacheStorage(url, compressed);
						}
					}
					const wasmBytes = url.endsWith('.br')
						? await this.decompressBrotli(compressed)
						: compressed;
					return wasmBytes.byteLength >= 8 ? wasmBytes : null;
				} catch {
					return null;
				}
			})().then((bytes) => {
				if (!bytes) {
					this.rawWasmCache.delete(normSha);
				}
				return bytes;
			});
			this.rawWasmCache.set(normSha, pending);
		}
		return pending;
	}

	async loadIndex(): Promise<AotCatalogIndex | null> {
		if (this.indexCache) return this.indexCache;
		if (this.indexPromise) return this.indexPromise;
		if (!this.fetchImpl) return null;

		const doFetch = this.fetchImpl;
		const decodeIndexBytes = async (raw: Uint8Array, isBr: boolean): Promise<AotCatalogIndex | null> => {
			const decoded = isBr ? await this.decompressBrotli(raw) : raw;
			const parsed = JSON.parse(new TextDecoder().decode(decoded)) as AotCatalogIndex;
			if (parsed && parsed.modules) {
				this.indexCache = parsed;
				this.nameLookup = this.buildNameLookup(parsed);
				return parsed;
			}
			return null;
		};

		this.indexPromise = (async () => {
			// Try local pre-bundled Brotli index first in browser environments
			if (typeof window !== 'undefined' && this.localIndexUrl) {
				try {
					const isBr = this.localIndexUrl.endsWith('.br');
					if (this.useCacheStorage) {
						const cachedRaw = await readBytesFromCacheStorage(this.localIndexUrl);
						if (cachedRaw) {
							const parsed = await decodeIndexBytes(cachedRaw, isBr);
							if (parsed) return parsed;
						}
					}
					const res = await doFetch(this.localIndexUrl);
					if (res.ok) {
						const raw = new Uint8Array(await res.arrayBuffer());
						if (this.useCacheStorage && raw.byteLength > 0) {
							writeBytesToCacheStorage(this.localIndexUrl, raw);
						}
						const parsed = await decodeIndexBytes(raw, isBr);
						if (parsed) return parsed;
					}
				} catch {
					// Fall through to remote edge index
				}
			}
			const remoteUrl = `${this.baseUrl}/index.json`;
			try {
				if (this.useCacheStorage) {
					const cachedRaw = await readBytesFromCacheStorage(remoteUrl);
					if (cachedRaw) {
						const parsed = await decodeIndexBytes(cachedRaw, false);
						if (parsed) return parsed;
					}
				}
				const res = await doFetch(remoteUrl);
				if (!res.ok) return null;
				const raw = new Uint8Array(await res.arrayBuffer());
				if (this.useCacheStorage && raw.byteLength > 0) {
					writeBytesToCacheStorage(remoteUrl, raw);
				}
				return await decodeIndexBytes(raw, false);
			} catch {
				return null;
			}
		})().then((idx) => {
			if (!idx) {
				this.indexPromise = null;
			}
			return idx;
		});
		return this.indexPromise;
	}

	// Registers module bytes an app bundle already carries, so compiling that part skips the
	// fetch. `bytes` is the decompressed module (application/wasm).
	provideWasmBytes(sha256: string, part: number, bytes: Uint8Array): void {
		this.providedBytes.set(`${sha256.trim().toLowerCase()}:${part | 0}`, bytes);
	}

	// Registers every part of one binary an app bundle carries, with the part ranges copied from
	// its shard, so resolving that binary needs no shard or index request at all.
	provideWasmParts(
		sha256: string,
		parts: Array<{ part: number; rvaStart: number; rvaEnd: number; blocks: number; bytes: Uint8Array }>,
	): void {
		const normSha = sha256.trim().toLowerCase();
		if (parts.length === 0) return;
		const entries: AotPartEntry[] = [];
		for (const p of parts) {
			this.providedBytes.set(`${normSha}:${p.part | 0}`, p.bytes);
			entries.push({ part: p.part | 0, url: '', rvaStart: p.rvaStart >>> 0, rvaEnd: p.rvaEnd >>> 0, blocks: p.blocks | 0 });
		}
		entries.sort((a, b) => a.part - b.part);
		this.partsResolved.set(normSha, entries);
		this.partsCache.set(normSha, Promise.resolve(entries));
	}

	// The shard manifest, from CacheStorage while it is fresh (a remembered miss included), else
	// from the edge. Null means the edge has no shards: callers skip shard requests entirely.
	private loadShardManifest(): Promise<{ stamp: string; prefixes: Set<string> } | null> {
		if (this.shardManifest) return this.shardManifest;
		const url = `${this.baseUrl}/shards-manifest.json`;
		const doFetch = this.fetchImpl;
		this.shardManifest = (async () => {
			const parse = (m: AotShardManifest | null) => (m && Array.isArray(m.prefixes) ? { stamp: String(m.stamp), prefixes: new Set(m.prefixes) } : null);
			try {
				const cache = this.useCacheStorage ? await openAotCacheStorage() : null;
				const hit = cache ? await cache.match(url) : undefined;
				const at = Number(hit?.headers.get('X-Vibeos-Fetched-At') ?? 0);
				if (hit && Date.now() - at < SHARD_MANIFEST_TTL_MS) {
					return parse((await hit.json()) as AotShardManifest | null);
				}
				if (!doFetch) return null;
				const res = await doFetch(url);
				const manifest = res.ok ? ((await res.json()) as AotShardManifest) : null;
				if (cache) {
					void cache
						.put(url, new Response(JSON.stringify(manifest), { headers: { 'Content-Type': 'application/json', 'X-Vibeos-Fetched-At': String(Date.now()) } }))
						.catch(() => {});
				}
				return parse(manifest);
			} catch {
				return null;
			}
		})();
		return this.shardManifest;
	}

	private fetchShard(prefix: string): Promise<AotShard | null> {
		let pending = this.shardCache.get(prefix);
		if (!pending) {
			const doFetch = this.fetchImpl;
			if (!doFetch) return Promise.resolve(null);
			pending = (async () => {
				const manifest = await this.loadShardManifest();
				if (!manifest || !manifest.prefixes.has(prefix)) return null;
				const url = `${this.baseUrl}/shards/${prefix}.json.br?v=${encodeURIComponent(manifest.stamp)}`;
				try {
					let raw = this.useCacheStorage ? await readBytesFromCacheStorage(url) : null;
					if (!raw) {
						const res = await doFetch(url);
						if (!res.ok) return null;
						raw = new Uint8Array(await res.arrayBuffer());
						if (this.useCacheStorage && raw.byteLength > 0) writeBytesToCacheStorage(url, raw);
					}
					const parsed = JSON.parse(new TextDecoder().decode(await this.decompressBrotli(raw))) as AotShard;
					return parsed && parsed.modules ? parsed : null;
				} catch {
					return null;
				}
			})();
			this.shardCache.set(prefix, pending);
		}
		return pending;
	}

	// The modules of one binary: from its shard (every binary the full build covers, split ones
	// as several parts), else from the bundled catalog index (single module).
	resolvePartsForSha256(sha256: string): Promise<AotPartEntry[] | null> {
		const normSha = sha256.trim().toLowerCase();
		let pending = this.partsCache.get(normSha);
		if (!pending) {
			pending = (async () => {
				// part list an app bundle seeded into CacheStorage: a worker session never sees the
				// page's provideWasmParts, and modules built after the last upload have no shard
				const seeded = this.useCacheStorage ? await readBytesFromCacheStorage(`${this.baseUrl}/bundle-parts/${normSha}.json`) : null;
				if (seeded) {
					try {
						const parsed = JSON.parse(new TextDecoder().decode(seeded)) as { parts?: AotPartEntry[] };
						if (parsed.parts && parsed.parts.length > 0) return parsed.parts;
					} catch {
						// a damaged entry falls through to the shard lookup
					}
				}
				const shard = await this.fetchShard(normSha.slice(0, 2));
				const hit = shard?.modules?.[normSha];
				if (hit && hit.parts && hit.parts.length > 0) return hit.parts;
				const index = this.indexCache ?? (await this.loadIndex());
				const entry = index?.modules?.[normSha];
				if (entry) return [{ part: 0, url: entry.url, rvaStart: 0, rvaEnd: 0xffffffff, blocks: entry.blockCount }];
				const provided = this.providedBytes.has(`${normSha}:0`);
				return provided ? [{ part: 0, url: '', rvaStart: 0, rvaEnd: 0xffffffff, blocks: 0 }] : null;
			})().then((parts) => {
				if (parts) this.partsResolved.set(normSha, parts);
				else this.partsCache.delete(normSha);
				return parts;
			});
			this.partsCache.set(normSha, pending);
		}
		return pending;
	}

	private compilePart(normSha: string, part: AotPartEntry, sharedMaxPages?: number): Promise<WebAssembly.Module | null> {
		const cacheKey = `${normSha}:${part.part}:${sharedMaxPages ? `s${sharedMaxPages}` : 'n'}`;
		const ready = this.compiledModules.get(cacheKey);
		if (ready) return Promise.resolve(ready);
		let modPromise = this.compiledCache.get(cacheKey);
		if (!modPromise) {
			modPromise = (async () => {
				try {
					const provided = this.providedBytes.get(`${normSha}:${part.part}`);
					// warm launch: the decoded module sits in CacheStorage as application/wasm, and
					// compileStreaming from it lets the browser reuse its cached machine code
					const rawUrl = part.url ? `${this.resolveEntryUrl(part)}#wasm${sharedMaxPages ? `-s${sharedMaxPages}` : ''}` : '';
					const streamed = !provided && rawUrl && this.useCacheStorage ? await compileFromCodeCache(rawUrl) : null;
					if (streamed) {
						this.compiledModules.set(cacheKey, streamed);
						getOrParseAotMeta(streamed);
						return streamed;
					}
					const wasmBytes = provided ?? (part.url ? await this.fetchAndDecompressWasm(part) : null);
					if (!wasmBytes) return null;
					const finalBytes = sharedMaxPages ? patchWasmMemoryImportForShared(wasmBytes, sharedMaxPages) : wasmBytes;
					if (rawUrl && this.useCacheStorage) storeForCodeCache(rawUrl, finalBytes);
					const compiled = await WebAssembly.compile(finalBytes as BufferSource);
					this.compiledModules.set(cacheKey, compiled);
					// Pre-parse the embedded block table immediately so repeat binds take <1 ms.
					getOrParseAotMeta(compiled);
					return compiled;
				} catch {
					return null;
				}
			})().then((mod) => {
				if (!mod) this.compiledCache.delete(cacheKey);
				return mod;
			});
			this.compiledCache.set(cacheKey, modPromise);
		}
		return modPromise;
	}

	// Compiles every part of a binary; `onPart` sees each one as soon as it is ready, so a large
	// split DLL starts serving blocks before its last part lands.
	async compileModulesForSha256(
		sha256: string,
		sharedMaxPages?: number,
		onPart?: (module: WebAssembly.Module, part: number) => void,
	): Promise<WebAssembly.Module[]> {
		const normSha = sha256.trim().toLowerCase();
		if (!normSha || !this.fetchImpl) return [];
		const parts = await this.resolvePartsForSha256(normSha);
		if (!parts) return [];
		const mods = await Promise.all(
			parts.map((p) =>
				this.compilePart(normSha, p, sharedMaxPages).then((m) => {
					if (m && onPart) onPart(m, p.part);
					return m;
				}),
			),
		);
		return mods.filter((m): m is WebAssembly.Module => m !== null);
	}

	async compileModuleForSha256(
		sha256: string,
		sharedMaxPages?: number,
	): Promise<WebAssembly.Module | null> {
		const mods = await this.compileModulesForSha256(sha256, sharedMaxPages);
		return mods[0] ?? null;
	}

	async prefetchAotSha256sParallel(
		sha256s: readonly string[],
		options: AotPrefetchOptions = {},
	): Promise<number> {
		if (!this.fetchImpl || sha256s.length === 0) return 0;
		const unique: string[] = [];
		const seen = new Set<string>();
		const limit = options.maxModules ?? 24;
		for (const raw of sha256s) {
			const norm = raw.trim().toLowerCase();
			if (!norm || seen.has(norm)) continue;
			seen.add(norm);
			unique.push(norm);
			if (unique.length >= limit) break;
		}
		if (unique.length === 0) return 0;
		const settled = await Promise.allSettled(
			unique.map((sha) => this.compileModulesForSha256(sha, options.sharedMaxPages)),
		);
		let okCount = 0;
		for (const item of settled) {
			if (item.status === 'fulfilled' && item.value.length > 0) okCount++;
		}
		return okCount;
	}

	async prefetchAotModulesParallel(
		names: readonly string[],
		options: AotPrefetchOptions = {},
	): Promise<number> {
		if (!this.fetchImpl || names.length === 0) return 0;
		const index = this.indexCache ?? (await this.loadIndex());
		if (!index) return 0;

		const limit = options.maxModules ?? 16;
		const seen = new Set<string>();
		const targetShas: string[] = [];
		for (const name of names) {
			if (targetShas.length >= limit) break;
			const entries = this.resolveEntriesForQuery(name, index);
			for (const entry of entries) {
				const sha = entry.sha256.trim().toLowerCase();
				if (!sha || seen.has(sha)) continue;
				seen.add(sha);
				targetShas.push(sha);
				if (targetShas.length >= limit) break;
			}
		}
		if (targetShas.length === 0) return 0;
		const settled = await Promise.allSettled(
			targetShas.map((sha) => this.compileModulesForSha256(sha, options.sharedMaxPages)),
		);
		let okCount = 0;
		for (const item of settled) {
			if (item.status === 'fulfilled' && item.value.length > 0) okCount++;
		}
		return okCount;
	}

	// Binds every part of the binary at `loadBase`, calling onReady for each as it compiles.
	async loadModulesForSha256(
		sha256: string,
		mem: GuestMemory,
		loadBase: number,
		onReady?: (mod: LoadedAotModule) => void,
	): Promise<LoadedAotModule[]> {
		const normSha = sha256.trim().toLowerCase();
		if (!normSha || !this.fetchImpl) return [];
		const sharedMaxPages = mem.isShared ? Math.max(1, Math.ceil(mem.maxBytes / WASM_PAGE_SIZE)) : undefined;
		const out: LoadedAotModule[] = [];
		await this.compileModulesForSha256(normSha, sharedMaxPages, (module, part) => {
			const bound = bindCompiledModule(module, mem, loadBase, normSha, part);
			if (!bound) return;
			out.push(bound);
			onReady?.(bound);
		});
		return out;
	}

	async loadModuleForSha256(
		sha256: string,
		mem: GuestMemory,
		loadBase: number,
	): Promise<LoadedAotModule | null> {
		const mods = await this.loadModulesForSha256(sha256, mem, loadBase);
		return mods[0] ?? null;
	}

	// Resolves once every part is bound (or known to be missing), so a caller can wait a
	// bounded time for warm modules before running the image's first instruction.
	prefetchForPeBytes(
		peBytes: Uint8Array,
		mem: GuestMemory,
		loadBase: number,
		onReady: (mod: LoadedAotModule) => void,
		knownSha256?: string,
	): Promise<void> {
		if (!this.fetchImpl) return Promise.resolve();
		if (knownSha256) {
			// warm path: every part already compiled, so bind before the first instruction
			// without yielding
			const normSha = knownSha256.trim().toLowerCase();
			const parts = this.partsResolved.get(normSha);
			const sharedMaxPages = mem.isShared ? Math.max(1, Math.ceil(mem.maxBytes / WASM_PAGE_SIZE)) : undefined;
			const suffix = sharedMaxPages ? `s${sharedMaxPages}` : 'n';
			const mods = parts?.map((p) => this.compiledModules.get(`${normSha}:${p.part}:${suffix}`));
			if (parts && mods && mods.every((m) => m)) {
				parts.forEach((p, i) => {
					const bound = bindCompiledModule(mods[i]!, mem, loadBase, normSha, p.part);
					if (bound) onReady(bound);
				});
				return Promise.resolve();
			}
		}
		return (async () => {
			try {
				const sha = knownSha256 || (await computeSha256Hex(peBytes));
				if (!sha) return;
				await this.loadModulesForSha256(sha, mem, loadBase, onReady);
			} catch {
				// Non-fatal: X86HleJit handles execution without AOT
			}
		})();
	}
}

export const defaultAotWasmLoader = new AotWasmLoader();

export function prefetchAotModulesParallel(
	names: readonly string[],
	options?: AotPrefetchOptions,
): Promise<number> {
	return defaultAotWasmLoader.prefetchAotModulesParallel(names, options);
}

// Warm aot-index.json.br eagerly on startup in browser environments so app launches
// never block on index discovery before fetching and compiling .wasm.br modules.
if (typeof window !== 'undefined' && typeof fetch === 'function') {
	void defaultAotWasmLoader.loadIndex();
}
