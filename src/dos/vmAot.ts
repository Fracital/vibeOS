// Server-side precompiled guest code for the vibeDOS wasm JIT (dosWasmJit.ts).
//
// tooling/build-vm-aot.mjs resumes a shipped snapshot headless, compiles every block the guest
// runs in its first seconds, and writes the emitted wasm function bodies beside the state as
// <state>.aot.br. A machine that resumes the same state loads the file before its CPU starts:
// the bodies are assembled into modules for this machine's memory import and compiled off the
// guest's path, and DosWasmJit takes a block from here instead of interpreting it until hot and
// compiling it.
//
// A record is used only when the guest page it was compiled from still holds the same bytes
// (a 64-bit hash of the 4 KiB physical page, and of the second page for blocks that cross one),
// checked on every take, so a page the guest has not loaded yet, or has changed, falls back to
// the normal JIT path. The first takes re-emit the block with this build's emitter and compare
// the bytes, which drops the whole file if the emitter or the memory layout changed since the
// file was built.
//
// File (brotli compressed): "VAOT", u32 version, u32 JSON length, JSON header, then records:
//   f64 key, u32 startEip, endEip, csBase, i32 physPage, secondPhysPage, u32 physStart, physEnd,
//   instrCount, flags, targetEip, fallthroughEip, csLimit, hashA, hashB, hash2A, hash2B,
//   codeLength, hintCount, then the code bytes and hintCount (u32 offset, u8 likely) pairs.

export const VM_AOT_MAGIC = 0x544f4156; // "VAOT" little endian
export const VM_AOT_VERSION = 1;
const FIXED_BYTES = 8 + 4 * 20;
const FIRST_MODULE_FUNCS = 64;
const MODULE_FUNCS = 256;
const CANARY_TAKES = 4;

export const VMAOT_SELF_LOOP = 1;
export const VMAOT_COUNTS_INSNS = 2;
export const VMAOT_IS32 = 4;
export const VMAOT_PAGED = 8;
export const VMAOT_USER = 16;
export const VMAOT_USES_FS = 32;
export const VMAOT_USES_ES = 64;
export const VMAOT_USES_XMM = 128;
export const VMAOT_PM16 = 256;

export interface VmAotHint {
	offset: number;
	likely: 0 | 1;
}

export interface VmAotRecord {
	key: number;
	startEip: number;
	endEip: number;
	csBase: number;
	physPage: number;
	secondPhysPage: number;
	physStart: number;
	physEnd: number;
	instrCount: number;
	flags: number;
	targetEip: number;
	fallthroughEip: number;
	csLimit: number;
	hashA: number;
	hashB: number;
	hash2A: number;
	hash2B: number;
	code: Uint8Array;
	hints: VmAotHint[];
}

export interface VmAotHeader {
	jit: 'dos';
	version: number;
	state?: string;
	ramSize?: number;
	seconds?: number;
	records?: number;
	builtAt?: string;
}

/** Two independent 32-bit hashes of a 4 KiB page; a stale page has to collide in both. */
export function hashPage(words: Int32Array, page: number): [number, number] {
	const w = page >>> 2;
	if (w + 1024 > words.length) return [0, 0];
	let a = 0x811c9dc5 | 0;
	let b = 0x2545f491 | 0;
	for (let i = 0; i < 1024; i++) {
		const v = words[w + i];
		a = Math.imul(a ^ v, 0x01000193);
		b = Math.imul((b << 5) | (b >>> 27), 0x9e3779b1) ^ v;
	}
	b = Math.imul(b ^ (b >>> 16), 0x85ebca6b);
	return [a >>> 0, (b ^ (b >>> 13)) >>> 0];
}

export function encodeVmAot(header: VmAotHeader, records: readonly VmAotRecord[]): Uint8Array {
	const json = new TextEncoder().encode(JSON.stringify({ ...header, records: records.length }));
	let total = 12 + json.length;
	for (const r of records) total += FIXED_BYTES + r.code.length + r.hints.length * 5;
	const out = new Uint8Array(total);
	const dv = new DataView(out.buffer);
	dv.setUint32(0, VM_AOT_MAGIC, true);
	dv.setUint32(4, VM_AOT_VERSION, true);
	dv.setUint32(8, json.length, true);
	out.set(json, 12);
	let p = 12 + json.length;
	for (const r of records) {
		dv.setFloat64(p, r.key, true);
		const u = [
			r.startEip, r.endEip, r.csBase, r.physPage, r.secondPhysPage, r.physStart, r.physEnd, r.instrCount, r.flags,
			r.targetEip, r.fallthroughEip, r.csLimit, r.hashA, r.hashB, r.hash2A, r.hash2B, r.code.length, r.hints.length,
		];
		for (let i = 0; i < u.length; i++) dv.setUint32(p + 8 + i * 4, u[i] >>> 0, true);
		p += FIXED_BYTES;
		out.set(r.code, p);
		p += r.code.length;
		for (const h of r.hints) {
			dv.setUint32(p, h.offset, true);
			out[p + 4] = h.likely;
			p += 5;
		}
	}
	return out;
}

export function decodeVmAot(bytes: Uint8Array): { header: VmAotHeader; records: VmAotRecord[] } {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.byteLength < 12 || dv.getUint32(0, true) !== VM_AOT_MAGIC) throw new Error('not a VAOT file');
	const version = dv.getUint32(4, true);
	if (version !== VM_AOT_VERSION) throw new Error(`VAOT version ${version} is not ${VM_AOT_VERSION}`);
	const jsonLen = dv.getUint32(8, true);
	const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + jsonLen))) as VmAotHeader;
	const records: VmAotRecord[] = [];
	let p = 12 + jsonLen;
	const i32 = (o: number) => dv.getInt32(o, true);
	const u32 = (o: number) => dv.getUint32(o, true);
	while (p + FIXED_BYTES <= bytes.byteLength) {
		const f = p + 8;
		const codeLen = u32(f + 64);
		const hintCount = u32(f + 68);
		const codeStart = p + FIXED_BYTES;
		if (codeStart + codeLen + hintCount * 5 > bytes.byteLength) throw new Error('truncated VAOT record');
		const hints: VmAotHint[] = [];
		for (let h = 0; h < hintCount; h++) {
			const o = codeStart + codeLen + h * 5;
			hints.push({ offset: u32(o), likely: bytes[o + 4] ? 1 : 0 });
		}
		records.push({
			key: dv.getFloat64(p, true),
			startEip: u32(f),
			endEip: u32(f + 4),
			csBase: u32(f + 8),
			physPage: i32(f + 12),
			secondPhysPage: i32(f + 16),
			physStart: u32(f + 20),
			physEnd: u32(f + 24),
			instrCount: u32(f + 28),
			flags: u32(f + 32),
			targetEip: u32(f + 36),
			fallthroughEip: u32(f + 40),
			csLimit: u32(f + 44),
			hashA: u32(f + 48),
			hashB: u32(f + 52),
			hash2A: u32(f + 56),
			hash2B: u32(f + 60),
			code: bytes.subarray(codeStart, codeStart + codeLen),
			hints,
		});
		p = codeStart + codeLen + hintCount * 5;
	}
	return { header, records };
}

/** What DosWasmJit exposes to the store (dosWasmJit.ts vmAotContext). */
export interface VmAotJitContext {
	ram: Uint8Array;
	buildModuleBytes(blocks: readonly { code: ArrayLike<number>; branchHints: readonly VmAotHint[] }[]): Uint8Array;
	imports(isPaged: boolean, isUser: boolean): WebAssembly.Imports;
	reemit(rec: VmAotRecord): ArrayLike<number> | null;
}

interface StoreModule {
	isPaged: boolean;
	isUser: boolean;
	mod: WebAssembly.Module | null;
	instance: WebAssembly.Instance | null;
	exports: Record<string, VmAotFn> | null;
}

interface StoreEntry {
	rec: VmAotRecord;
	module: number;
	func: number;
}

export interface VmAotStats {
	records: number;
	modules: number;
	compiledModules: number;
	compileMs: number;
	takes: number;
	hashMisses: number;
	notReady: number;
	canaryFailures: number;
	disabled: string | null;
}

/** Function returned by a taken block: same contract as a compiled block's `fn`. */
export type VmAotFn = (maxIters: number) => number;

export class VmAotStore {
	private readonly byKey = new Map<number, StoreEntry[]>();
	private readonly modules: StoreModule[] = [];
	private words: Int32Array | null = null;
	private ctx: VmAotJitContext | null = null;
	private canaryLeft = CANARY_TAKES;
	readonly header: VmAotHeader;
	readonly stats: VmAotStats;

	constructor(bytes: Uint8Array) {
		const { header, records } = decodeVmAot(bytes);
		this.header = header;
		// Group by import variant so each module binds one import object, ordered so
		// kernel boot code compiles before user mode and self-loop boot blocks compile
		// first in a small initial module (FIRST_MODULE_FUNCS) for faster early availability.
		const variants = new Map<number, VmAotRecord[]>();
		for (const r of records) {
			const v = r.flags & (VMAOT_PAGED | VMAOT_USER);
			let list = variants.get(v);
			if (!list) variants.set(v, (list = []));
			list.push(r);
		}
		const variantOrder = [VMAOT_PAGED, 0, VMAOT_PAGED | VMAOT_USER, VMAOT_USER];
		for (const v of variantOrder) {
			const raw = variants.get(v);
			if (!raw || raw.length === 0) continue;
			const selfLoops: VmAotRecord[] = [];
			const other: VmAotRecord[] = [];
			for (let i = 0; i < raw.length; i++) {
				const r = raw[i];
				if ((r.flags & VMAOT_SELF_LOOP) !== 0) selfLoops.push(r);
				else other.push(r);
			}
			const list = selfLoops.length > 0 && other.length > 0 ? selfLoops.concat(other) : raw;
			let offset = 0;
			let firstChunk = true;
			while (offset < list.length) {
				const limit = firstChunk ? FIRST_MODULE_FUNCS : MODULE_FUNCS;
				firstChunk = false;
				const end = Math.min(list.length, offset + limit);
				const m = this.modules.length;
				this.modules.push({
					isPaged: (v & VMAOT_PAGED) !== 0,
					isUser: (v & VMAOT_USER) !== 0,
					mod: null,
					instance: null,
					exports: null,
				});
				for (let f = 0; offset + f < end; f++) {
					const rec = list[offset + f];
					let bucket = this.byKey.get(rec.key);
					if (!bucket) this.byKey.set(rec.key, (bucket = []));
					bucket.push({ rec, module: m, func: f });
				}
				offset = end;
			}
		}
		this.stats = {
			records: records.length,
			modules: this.modules.length,
			compiledModules: 0,
			compileMs: 0,
			takes: 0,
			hashMisses: 0,
			notReady: 0,
			canaryFailures: 0,
			disabled: null,
		};
	}

	/**
	 * Binds the store to a JIT and compiles every module. Resolves when all are compiled; with
	 * `sync` the modules compile on the calling thread before it returns.
	 */
	attach(ctx: VmAotJitContext, sync = false): Promise<void> {
		this.ctx = ctx;
		const ram = ctx.ram;
		this.words = new Int32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
		const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
		const done = () => {
			this.stats.compileMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
		};
		const byModule: VmAotRecord[][] = this.modules.map(() => []);
		for (const bucket of this.byKey.values()) for (const e of bucket) byModule[e.module][e.func] = e.rec;
		const jobs = this.modules.map((m, i) => {
			const bytes = ctx.buildModuleBytes(byModule[i].map((r) => ({ code: r.code, branchHints: r.hints })));
			if (sync) {
				m.mod = new WebAssembly.Module(bytes as unknown as BufferSource);
				this.stats.compiledModules++;
				return Promise.resolve();
			}
			return WebAssembly.compile(bytes as unknown as BufferSource).then(
				(mod) => {
					m.mod = mod;
					this.stats.compiledModules++;
				},
				() => {},
			);
		});
		return Promise.all(jobs).then(done);
	}

	private pageMatches(page: number, a: number, b: number): boolean {
		if (page < 0) return true;
		const [ha, hb] = hashPage(this.words!, page);
		return ha === a && hb === b;
	}

	/**
	 * The precompiled block for a JIT key, or null. `secondPage` is the physical page the guest
	 * maps after the block's first page right now (-1 when unknown or not paged).
	 */
	take(key: number, startEip: number, csBase: number): { rec: VmAotRecord; fn: VmAotFn } | null {
		if (this.stats.disabled !== null || this.ctx === null) return null;
		const bucket = this.byKey.get(key);
		if (!bucket) return null;
		for (let i = 0; i < bucket.length; i++) {
			const e = bucket[i];
			const r = e.rec;
			if (r.startEip !== startEip || ((r.flags & VMAOT_IS32) === 0 && r.csBase !== csBase)) continue;
			const m = this.modules[e.module];
			if (m.mod === null) {
				this.stats.notReady++;
				return null;
			}
			if (!this.pageMatches(r.physPage, r.hashA, r.hashB) || !this.pageMatches(r.secondPhysPage, r.hash2A, r.hash2B)) {
				this.stats.hashMisses++;
				continue;
			}
			if (this.canaryLeft > 0) {
				this.canaryLeft--;
				const fresh = this.ctx.reemit(r);
				if (fresh === null || fresh.length !== r.code.length || !sameBytes(fresh, r.code)) {
					this.stats.canaryFailures++;
					this.stats.disabled = `emitter output differs at key ${key.toString(16)}`;
					return null;
				}
			}
			if (m.instance === null) {
				m.instance = new WebAssembly.Instance(m.mod, this.ctx.imports(m.isPaged, m.isUser));
				m.exports = m.instance.exports as Record<string, VmAotFn>;
			}
			this.stats.takes++;
			return { rec: r, fn: m.exports![`f${e.func}`] };
		}
		return null;
	}
}

function sameBytes(a: ArrayLike<number>, b: Uint8Array): boolean {
	for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
	return true;
}
