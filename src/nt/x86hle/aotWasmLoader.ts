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

function bindCompiledModule(
	module: WebAssembly.Module,
	mem: GuestMemory,
	loadBase: number,
	sha256: string,
): LoadedAotModule | null {
	const sections = WebAssembly.Module.customSections(module, AOT_CUSTOM_SECTION_NAME);
	if (!sections || sections.length === 0) return null;
	const meta = parseAotCustomSection(new Uint8Array(sections[0]));
	if (!meta || meta.blockCount === 0) return null;

	// If the PE had no .reloc table and was relocated to a different base, do not use AOT
	if (!meta.hasRelocs && (loadBase >>> 0) !== (meta.preferredImageBase >>> 0)) {
		return null;
	}

	const instance = new WebAssembly.Instance(module, buildImportObject(mem));
	const dispatch = instance.exports.dispatch as AotDispatchFn | undefined;
	if (typeof dispatch !== 'function') return null;

	return new LoadedAotModule(sha256, loadBase, meta, dispatch);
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
}

export class AotWasmLoader {
	private readonly baseUrl: string;
	private readonly localIndexUrl: string;
	private readonly fetchImpl: typeof fetch | undefined;
	private readonly decompressBrotli: (bytes: Uint8Array) => Uint8Array | Promise<Uint8Array>;
	private indexPromise: Promise<AotCatalogIndex | null> | null = null;
	private indexCache: AotCatalogIndex | null = null;
	private readonly compiledCache = new Map<string, Promise<WebAssembly.Module | null>>();

	constructor(options: AotLoaderOptions = {}) {
		this.baseUrl = (options.baseUrl ?? AOT_CATALOG_BASE_URL).replace(/\/+$/, '');
		this.localIndexUrl = options.localIndexUrl ?? LOCAL_AOT_INDEX_URL;
		this.fetchImpl = options.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined);
		this.decompressBrotli = options.decompressBrotli ?? ((bytes) => brotliDecode(bytes));
	}

	async loadIndex(): Promise<AotCatalogIndex | null> {
		if (this.indexCache) return this.indexCache;
		if (this.indexPromise) return this.indexPromise;
		if (!this.fetchImpl) return null;

		const doFetch = this.fetchImpl;
		this.indexPromise = (async () => {
			// Try local pre-bundled Brotli index first in browser environments
			if (typeof window !== 'undefined' && this.localIndexUrl) {
				try {
					const res = await doFetch(this.localIndexUrl);
					if (res.ok) {
						const raw = new Uint8Array(await res.arrayBuffer());
						const decoded = this.localIndexUrl.endsWith('.br')
							? await this.decompressBrotli(raw)
							: raw;
						const parsed = JSON.parse(new TextDecoder().decode(decoded)) as AotCatalogIndex;
						if (parsed && parsed.modules) {
							this.indexCache = parsed;
							return parsed;
						}
					}
				} catch {
					// Fall through to remote edge index
				}
			}
			try {
				const res = await doFetch(`${this.baseUrl}/index.json`);
				if (!res.ok) return null;
				const parsed = (await res.json()) as AotCatalogIndex;
				if (parsed && parsed.modules) {
					this.indexCache = parsed;
					return parsed;
				}
			} catch {
				return null;
			}
			return null;
		})();
		return this.indexPromise;
	}

	async loadModuleForSha256(
		sha256: string,
		mem: GuestMemory,
		loadBase: number,
	): Promise<LoadedAotModule | null> {
		const normSha = sha256.trim().toLowerCase();
		if (!normSha || !this.fetchImpl) return null;

		const index = await this.loadIndex();
		const entry = index?.modules?.[normSha];
		if (!entry) return null;

		const cacheKey = `${normSha}:${mem.isShared ? `s${Math.ceil(mem.maxBytes / WASM_PAGE_SIZE)}` : 'n'}`;
		let modPromise = this.compiledCache.get(cacheKey);
		if (!modPromise) {
			const doFetch = this.fetchImpl;
			modPromise = (async () => {
				try {
					const url = entry.url.startsWith('http') ? entry.url : `${this.baseUrl}/${entry.url}`;
					const res = await doFetch(url);
					if (!res.ok) return null;
					const compressed = new Uint8Array(await res.arrayBuffer());
					const wasmBytes = url.endsWith('.br')
						? await this.decompressBrotli(compressed)
						: compressed;
					let finalBytes = wasmBytes;
					if (mem.isShared) {
						const maxPages = Math.max(1, Math.ceil(mem.maxBytes / WASM_PAGE_SIZE));
						finalBytes = patchWasmMemoryImportForShared(wasmBytes, maxPages);
					}
					return await WebAssembly.compile(finalBytes as BufferSource);
				} catch {
					return null;
				}
			})();
			this.compiledCache.set(cacheKey, modPromise);
		}

		const compiled = await modPromise;
		if (!compiled) return null;
		return bindCompiledModule(compiled, mem, loadBase, normSha);
	}

	prefetchForPeBytes(
		peBytes: Uint8Array,
		mem: GuestMemory,
		loadBase: number,
		onReady: (mod: LoadedAotModule) => void,
		knownSha256?: string,
	): void {
		if (!this.fetchImpl) return;
		void (async () => {
			try {
				const sha = knownSha256 || (await computeSha256Hex(peBytes));
				if (!sha) return;
				const mod = await this.loadModuleForSha256(sha, mem, loadBase);
				if (mod) onReady(mod);
			} catch {
				// Non-fatal: X86HleJit handles execution seamlessly without AOT
			}
		})();
	}
}

export const defaultAotWasmLoader = new AotWasmLoader();
