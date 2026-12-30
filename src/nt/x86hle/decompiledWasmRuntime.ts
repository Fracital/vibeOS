// Browser-safe runtime and multi-module linker for decompiled Windows PE/DLL WASM modules
// produced by rust/crates/vibe-exe2c (PE64 `*64` ABI, PE32 32-bit ABI, and Win16 NE ABI).
// Executes real compiled .wasm binaries directly through WebAssembly.instantiate without
// an x86/x64 CPU emulator and records exact fallback VAs and HRT calls without faking returns.

export type DecompiledModuleAbi = 'pe64' | 'pe32' | 'ne16' | 'unknown';

export interface VaRange {
	readonly start: bigint;
	readonly end: bigint;
}

export interface VibeCpu64Snapshot {
	rax: bigint;
	rcx: bigint;
	rdx: bigint;
	rbx: bigint;
	rsp: bigint;
	rbp: bigint;
	rsi: bigint;
	rdi: bigint;
	r8: bigint;
	r9: bigint;
	r10: bigint;
	r11: bigint;
	r12: bigint;
	r13: bigint;
	r14: bigint;
	r15: bigint;
	rip: bigint;
	rflags: bigint;
	fsBase: bigint;
	gsBase: bigint;
	memSize: bigint;
	halted: number;
}

export interface VibeCpu32Snapshot {
	eax: number;
	ecx: number;
	edx: number;
	ebx: number;
	esp: number;
	ebp: number;
	esi: number;
	edi: number;
	eip: number;
	eflags: number;
	fsBase: number;
	gsBase: number;
	halted: number;
	memSize: number;
}

export interface FallbackDiagnostic {
	readonly module: string;
	readonly abi: DecompiledModuleAbi;
	readonly va: bigint;
	readonly vaHex: string;
	readonly halted: number;
	readonly cpuPtr: number;
	readonly timestampMs: number;
	readonly routedToModule?: string;
}

export interface HleCallDiagnostic {
	readonly module: string;
	readonly abi: DecompiledModuleAbi;
	readonly thunkId: number;
	readonly callerVa: bigint;
	readonly callerVaHex: string;
	readonly handled: boolean;
	readonly cpuPtr: number;
	readonly timestampMs: number;
}

export interface LoadedCompiledModuleInfo {
	readonly name: string;
	readonly normalizedName: string;
	readonly abi: DecompiledModuleAbi;
	readonly entryVa: bigint;
	readonly entryVaHex: string;
	readonly usesSharedMemory: boolean;
	readonly memoryPages: number;
	readonly hasDispatch: boolean;
	readonly hasExec: boolean;
	readonly hasHleCallImport: boolean;
	readonly hasFallbackImport: boolean;
	readonly vaRanges: readonly VaRange[];
	readonly execCount: number;
	readonly dispatchCount: number;
	readonly fallbackCount: number;
	readonly hleCallCount: number;
	readonly isPartModule: boolean;
}

export interface ExecModuleResult {
	readonly module: string;
	readonly abi: DecompiledModuleAbi;
	readonly entryVa: bigint;
	readonly entryVaHex: string;
	readonly cpuPtr: number;
	readonly memPtr: number;
	readonly guestMemSize: number;
	readonly halted: number;
	readonly fallbacksDuringCall: number;
	readonly hleCallsDuringCall: number;
	readonly durationMs: number;
	readonly cpu64?: VibeCpu64Snapshot;
	readonly cpu32?: VibeCpu32Snapshot;
	readonly neReturnCode?: number;
}

export interface LoadedEditionStats {
	readonly moduleCount: number;
	readonly pe64Count: number;
	readonly pe32Count: number;
	readonly ne16Count: number;
	readonly sharedMemoryPages: number;
	readonly totalExecCalls: number;
	readonly totalDispatchCalls: number;
	readonly totalFallbacks: number;
	readonly totalHleCalls: number;
	readonly unhandledHleCalls: number;
}

export type HleCallHandler = (
	moduleName: string,
	thunkId: number,
	cpuPtr: number,
	memory: WebAssembly.Memory,
	abi: DecompiledModuleAbi
) => boolean | void;

export type FallbackHandler = (entry: FallbackDiagnostic) => void;

export interface LoadModuleOptions {
	/** Optional explicit virtual address ranges owned by this module for cross-DLL dispatch. */
	vaRanges?: readonly VaRange[];
	/** Override initial guest memory size (bytes) recorded in cpu->mem_size. */
	guestMemSize?: number;
}

export interface ExecModuleOptions {
	/** Custom target VA to dispatch instead of the module's vibe_get_entry_va[64](). */
	entryVa?: bigint | number;
	/** Initial register overrides for PE64 modules. */
	cpu64?: Partial<VibeCpu64Snapshot>;
	/** Initial register overrides for PE32 modules. */
	cpu32?: Partial<VibeCpu32Snapshot>;
	/** Arguments for Win16 NE vibe_ne_exec(a0, a1, a2). */
	neArgs?: readonly [number, number, number];
	/** Optional explicit CPU struct pointer inside the module's linear memory. */
	cpuPtr?: number;
	/** Optional explicit guest memory base pointer inside the module's linear memory. */
	memPtr?: number;
	/** Optional guest memory size written to cpu->mem_size. */
	guestMemSize?: number;
}

export interface DecompiledWasmRuntimeOptions {
	/** Initial pages for the shared WebAssembly.Memory (64 KiB each). Defaults to 32 (2 MiB). */
	initialMemoryPages?: number;
	/** Optional maximum pages for the shared WebAssembly.Memory. */
	maxMemoryPages?: number;
	/** Optional host HRT thunk callback. Return true when handled. */
	onHleCall?: HleCallHandler;
	/** Optional fallback observer called whenever an uncompiled VA is reached. */
	onFallback?: FallbackHandler;
	/** Maximum entries retained in fallbackLog / hleCallLog. Defaults to 4096. */
	maxLogEntries?: number;
	/** Maximum nested cross-module dispatch depth. Defaults to 16. */
	maxDispatchDepth?: number;
	/** Default linear memory offset for the CPU state struct. Defaults to 0x1000. */
	defaultCpuPtr?: number;
	/** Default linear memory offset for the guest memory arena. Defaults to 0x2000. */
	defaultMemPtr?: number;
}

// Exact offsets matching VibeCpu64 in rust/crates/vibe-exe2c/src/lift.rs
export const VIBE_CPU64_SIZE = 432;
export const VIBE_CPU64_OFF = {
	rax: 0,
	rcx: 8,
	rdx: 16,
	rbx: 24,
	rsp: 32,
	rbp: 40,
	rsi: 48,
	rdi: 56,
	r8: 64,
	r9: 72,
	r10: 80,
	r11: 88,
	r12: 96,
	r13: 104,
	r14: 112,
	r15: 120,
	rip: 128,
	rflags: 136,
	fsBase: 144,
	gsBase: 152,
	memSize: 160,
	halted: 168,
	reserved: 172,
	xmm0: 176,
} as const;

// Exact offsets matching VibeCpu in rust/crates/vibe-exe2c/src/lift.rs
export const VIBE_CPU32_SIZE = 56;
export const VIBE_CPU32_OFF = {
	eax: 0,
	ecx: 4,
	edx: 8,
	ebx: 12,
	esp: 16,
	ebp: 20,
	esi: 24,
	edi: 28,
	eip: 32,
	eflags: 36,
	fsBase: 40,
	gsBase: 44,
	halted: 48,
	memSize: 52,
} as const;

const WASM_PAGE_BYTES = 65536;
const DEFAULT_INITIAL_MEMORY_PAGES = 32;
const DEFAULT_CPU_PTR = 0x1000;
const DEFAULT_MEM_PTR = 0x2000;
const DEFAULT_MAX_LOG_ENTRIES = 4096;
const DEFAULT_MAX_DISPATCH_DEPTH = 16;

interface LoadedModuleRecord {
	name: string;
	normalizedName: string;
	abi: DecompiledModuleAbi;
	module: WebAssembly.Module;
	instance: WebAssembly.Instance;
	memory: WebAssembly.Memory;
	memViews: MemoryViewCache;
	usesSharedMemory: boolean;
	entryVa: bigint;
	vaRanges: VaRange[];
	hasHleCallImport: boolean;
	hasFallbackImport: boolean;
	isPartModule: boolean;
	execCount: number;
	dispatchCount: number;
	fallbackCount: number;
	hleCallCount: number;
	fnExports: Map<string, (...args: never[]) => unknown>;
	vibeDispatch64?: (target: bigint, cpuPtr: number, memPtr: number) => void;
	vibeExec64?: (cpuPtr: number, memPtr: number) => void;
	vibeGetEntryVa64?: () => bigint;
	vibeDispatch32?: (target: number, cpuPtr: number, memPtr: number) => void;
	vibeExec32?: (cpuPtr: number, memPtr: number) => void;
	vibeGetEntryVa32?: () => number;
	vibeNeExec?: (a0: number, a1: number, a2: number) => number;
	vibeNeEntryVa?: () => number;
}

function normalizeModuleName(name: string): string {
	const trimmed = name.trim().replace(/\\/g, '/');
	const slash = trimmed.lastIndexOf('/');
	const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
	return base.toLowerCase();
}

function formatVaHex(va: bigint, abi: DecompiledModuleAbi): string {
	const width = abi === 'pe64' ? 16 : 8;
	const mask = abi === 'pe64' ? 0xffffffffffffffffn : 0xffffffffn;
	return `0x${(va & mask).toString(16).toUpperCase().padStart(width, '0')}`;
}

function detectAbi(wasmModule: WebAssembly.Module): DecompiledModuleAbi {
	const exportNames = new Set(WebAssembly.Module.exports(wasmModule).map((e) => e.name));
	const importNames = new Set(WebAssembly.Module.imports(wasmModule).map((i) => i.name));
	if (
		exportNames.has('vibe_exec64') ||
		exportNames.has('vibe_dispatch64') ||
		exportNames.has('vibe_get_entry_va64') ||
		importNames.has('vibe_fallback64') ||
		importNames.has('vibe_hle_call64')
	) {
		return 'pe64';
	}
	if (
		exportNames.has('vibe_exec') ||
		exportNames.has('vibe_dispatch') ||
		exportNames.has('vibe_get_entry_va') ||
		importNames.has('vibe_fallback') ||
		importNames.has('vibe_hle_call')
	) {
		return 'pe32';
	}
	if (exportNames.has('vibe_ne_exec') || exportNames.has('vibe_ne_entry_va')) {
		return 'ne16';
	}
	return 'unknown';
}

function toArrayBufferView(bytes: ArrayBuffer | Uint8Array): Uint8Array<ArrayBuffer> {
	if (bytes instanceof Uint8Array) {
		return bytes.buffer instanceof ArrayBuffer
			? (bytes as Uint8Array<ArrayBuffer>)
			: new Uint8Array(bytes);
	}
	return new Uint8Array(bytes);
}

interface MemoryViewCache {
	buffer: ArrayBufferLike | null;
	u8: Uint8Array | null;
	dv: DataView | null;
}

function getMemoryViews(
	cache: MemoryViewCache,
	memory: WebAssembly.Memory
): { u8: Uint8Array; dv: DataView } {
	const buf = memory.buffer;
	if (cache.buffer !== buf || cache.u8 === null || cache.dv === null) {
		cache.buffer = buf;
		cache.u8 = new Uint8Array(buf);
		cache.dv = new DataView(buf);
	}
	return { u8: cache.u8, dv: cache.dv };
}

function readCpu64(memory: WebAssembly.Memory, cpuPtr: number, cache?: MemoryViewCache): VibeCpu64Snapshot {
	const dv = cache ? getMemoryViews(cache, memory).dv : new DataView(memory.buffer);
	return {
		rax: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.rax, true),
		rcx: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.rcx, true),
		rdx: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.rdx, true),
		rbx: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.rbx, true),
		rsp: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.rsp, true),
		rbp: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.rbp, true),
		rsi: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.rsi, true),
		rdi: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.rdi, true),
		r8: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.r8, true),
		r9: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.r9, true),
		r10: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.r10, true),
		r11: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.r11, true),
		r12: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.r12, true),
		r13: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.r13, true),
		r14: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.r14, true),
		r15: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.r15, true),
		rip: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.rip, true),
		rflags: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.rflags, true),
		fsBase: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.fsBase, true),
		gsBase: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.gsBase, true),
		memSize: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFF.memSize, true),
		halted: dv.getUint32(cpuPtr + VIBE_CPU64_OFF.halted, true),
	};
}

function writeCpu64(
	memory: WebAssembly.Memory,
	cpuPtr: number,
	entryVa: bigint,
	guestMemSize: number,
	overrides?: Partial<VibeCpu64Snapshot>,
	cache?: MemoryViewCache
): void {
	const views = cache
		? getMemoryViews(cache, memory)
		: { u8: new Uint8Array(memory.buffer), dv: new DataView(memory.buffer) };
	views.u8.fill(0, cpuPtr, cpuPtr + VIBE_CPU64_SIZE);
	const dv = views.dv;
	const defaultRsp = guestMemSize >= 0x1000 ? BigInt((guestMemSize - 0x100) & ~0xf) : 0n;
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.rax, overrides?.rax ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.rcx, overrides?.rcx ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.rdx, overrides?.rdx ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.rbx, overrides?.rbx ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.rsp, overrides?.rsp ?? defaultRsp, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.rbp, overrides?.rbp ?? defaultRsp, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.rsi, overrides?.rsi ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.rdi, overrides?.rdi ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.r8, overrides?.r8 ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.r9, overrides?.r9 ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.r10, overrides?.r10 ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.r11, overrides?.r11 ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.r12, overrides?.r12 ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.r13, overrides?.r13 ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.r14, overrides?.r14 ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.r15, overrides?.r15 ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.rip, overrides?.rip ?? entryVa, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.rflags, overrides?.rflags ?? 0x202n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.fsBase, overrides?.fsBase ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.gsBase, overrides?.gsBase ?? 0n, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFF.memSize, overrides?.memSize ?? BigInt(guestMemSize), true);
	dv.setUint32(cpuPtr + VIBE_CPU64_OFF.halted, overrides?.halted ?? 0, true);
}

function readCpu32(memory: WebAssembly.Memory, cpuPtr: number, cache?: MemoryViewCache): VibeCpu32Snapshot {
	const dv = cache ? getMemoryViews(cache, memory).dv : new DataView(memory.buffer);
	return {
		eax: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.eax, true),
		ecx: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.ecx, true),
		edx: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.edx, true),
		ebx: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.ebx, true),
		esp: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.esp, true),
		ebp: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.ebp, true),
		esi: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.esi, true),
		edi: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.edi, true),
		eip: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.eip, true),
		eflags: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.eflags, true),
		fsBase: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.fsBase, true),
		gsBase: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.gsBase, true),
		halted: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.halted, true),
		memSize: dv.getUint32(cpuPtr + VIBE_CPU32_OFF.memSize, true),
	};
}

function writeCpu32(
	memory: WebAssembly.Memory,
	cpuPtr: number,
	entryVa: number,
	guestMemSize: number,
	overrides?: Partial<VibeCpu32Snapshot>,
	cache?: MemoryViewCache
): void {
	const views = cache
		? getMemoryViews(cache, memory)
		: { u8: new Uint8Array(memory.buffer), dv: new DataView(memory.buffer) };
	views.u8.fill(0, cpuPtr, cpuPtr + VIBE_CPU32_SIZE);
	const dv = views.dv;
	const defaultEsp = guestMemSize >= 0x1000 ? (guestMemSize - 0x100) & ~0xf : 0;
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.eax, overrides?.eax ?? 0, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.ecx, overrides?.ecx ?? 0, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.edx, overrides?.edx ?? 0, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.ebx, overrides?.ebx ?? 0, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.esp, overrides?.esp ?? defaultEsp, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.ebp, overrides?.ebp ?? defaultEsp, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.esi, overrides?.esi ?? 0, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.edi, overrides?.edi ?? 0, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.eip, overrides?.eip ?? entryVa >>> 0, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.eflags, overrides?.eflags ?? 0x202, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.fsBase, overrides?.fsBase ?? 0, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.gsBase, overrides?.gsBase ?? 0, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.halted, overrides?.halted ?? 0, true);
	dv.setUint32(cpuPtr + VIBE_CPU32_OFF.memSize, overrides?.memSize ?? guestMemSize >>> 0, true);
}

function nowMs(): number {
	return typeof performance !== 'undefined' && typeof performance.now === 'function'
		? performance.now()
		: Date.now();
}

export class DecompiledWasmRuntime {
	readonly sharedMemory: WebAssembly.Memory;
	private readonly modules = new Map<string, LoadedModuleRecord>();
	private readonly fnSymbolRegistry = new Map<string, (...args: never[]) => unknown>();
	private readonly fallbackLog: FallbackDiagnostic[] = [];
	private readonly hleCallLog: HleCallDiagnostic[] = [];
	private readonly maxLogEntries: number;
	private readonly maxDispatchDepth: number;
	private readonly defaultCpuPtr: number;
	private readonly defaultMemPtr: number;
	private readonly onHleCall?: HleCallHandler;
	private readonly onFallback?: FallbackHandler;
	private dispatchDepth = 0;

	constructor(options: DecompiledWasmRuntimeOptions = {}) {
		const initial = Math.max(1, options.initialMemoryPages ?? DEFAULT_INITIAL_MEMORY_PAGES);
		const memoryDescriptor: WebAssembly.MemoryDescriptor =
			options.maxMemoryPages !== undefined
				? { initial, maximum: Math.max(initial, options.maxMemoryPages) }
				: { initial };
		this.sharedMemory = new WebAssembly.Memory(memoryDescriptor);
		this.onHleCall = options.onHleCall;
		this.onFallback = options.onFallback;
		this.maxLogEntries = Math.max(16, options.maxLogEntries ?? DEFAULT_MAX_LOG_ENTRIES);
		this.maxDispatchDepth = Math.max(1, options.maxDispatchDepth ?? DEFAULT_MAX_DISPATCH_DEPTH);
		this.defaultCpuPtr = options.defaultCpuPtr ?? DEFAULT_CPU_PTR;
		this.defaultMemPtr = options.defaultMemPtr ?? DEFAULT_MEM_PTR;
	}

	private pushFallback(entry: FallbackDiagnostic): void {
		if (this.fallbackLog.length >= this.maxLogEntries) {
			const drop = Math.max(1, this.maxLogEntries >>> 2);
			this.fallbackLog.splice(0, Math.min(drop, this.fallbackLog.length));
		}
		this.fallbackLog.push(entry);
		this.onFallback?.(entry);
	}

	private pushHleCall(entry: HleCallDiagnostic): void {
		if (this.hleCallLog.length >= this.maxLogEntries) {
			const drop = Math.max(1, this.maxLogEntries >>> 2);
			this.hleCallLog.splice(0, Math.min(drop, this.hleCallLog.length));
		}
		this.hleCallLog.push(entry);
	}

	private findModuleOwningVa(va: bigint, excludeNormalizedName?: string): LoadedModuleRecord | null {
		for (const rec of this.modules.values()) {
			if (rec.normalizedName === excludeNormalizedName) continue;
			for (const range of rec.vaRanges) {
				if (va >= range.start && va < range.end) {
					return rec;
				}
			}
		}
		return null;
	}

	private buildImportObject(
		name: string,
		normalizedName: string,
		abi: DecompiledModuleAbi,
		wasmModule: WebAssembly.Module,
		activeMemoryRef: { current: WebAssembly.Memory },
		memViews: MemoryViewCache
	): WebAssembly.Imports {
		const env: Record<string, WebAssembly.ImportValue> = {};
		const imports = WebAssembly.Module.imports(wasmModule);
		const wantsSharedMemory = imports.some(
			(i) => i.module === 'env' && i.name === 'memory' && i.kind === 'memory'
		);

		if (wantsSharedMemory) {
			env.memory = activeMemoryRef.current;
		}

		const handleHleCall = (thunkId: number, cpuPtr: number): void => {
			const rec = this.modules.get(normalizedName);
			if (rec) rec.hleCallCount += 1;
			const mem = activeMemoryRef.current;
			let callerVa = 0n;
			try {
				if (abi === 'pe64' && cpuPtr + VIBE_CPU64_SIZE <= mem.buffer.byteLength) {
					callerVa = getMemoryViews(memViews, mem).dv.getBigUint64(
						cpuPtr + VIBE_CPU64_OFF.rip,
						true
					);
				} else if (abi === 'pe32' && cpuPtr + VIBE_CPU32_SIZE <= mem.buffer.byteLength) {
					callerVa = BigInt(
						getMemoryViews(memViews, mem).dv.getUint32(cpuPtr + VIBE_CPU32_OFF.eip, true)
					);
				}
			} catch {
				// Leave callerVa as 0n if caller passed an out-of-bounds cpuPtr.
			}
			const handled = Boolean(this.onHleCall?.(name, thunkId >>> 0, cpuPtr, mem, abi));
			this.pushHleCall({
				module: name,
				abi,
				thunkId: thunkId >>> 0,
				callerVa,
				callerVaHex: formatVaHex(callerVa, abi),
				handled,
				cpuPtr,
				timestampMs: nowMs(),
			});
		};

		const handleFallback = (vaRaw: bigint | number, cpuPtr: number): void => {
			const rec = this.modules.get(normalizedName);
			if (rec) rec.fallbackCount += 1;
			const va =
				typeof vaRaw === 'bigint'
					? BigInt.asUintN(abi === 'pe64' ? 64 : 32, vaRaw)
					: BigInt(vaRaw >>> 0);
			const mem = activeMemoryRef.current;
			let halted = 0;
			try {
				if (abi === 'pe64' && cpuPtr + VIBE_CPU64_SIZE <= mem.buffer.byteLength) {
					halted = getMemoryViews(memViews, mem).dv.getUint32(
						cpuPtr + VIBE_CPU64_OFF.halted,
						true
					);
				} else if (abi === 'pe32' && cpuPtr + VIBE_CPU32_SIZE <= mem.buffer.byteLength) {
					halted = getMemoryViews(memViews, mem).dv.getUint32(
						cpuPtr + VIBE_CPU32_OFF.halted,
						true
					);
				}
			} catch {
				// Leave halted as 0 when cpuPtr is outside linear memory.
			}

			// Attempt cross-module dispatch when another loaded module owns this VA range.
			let routedToModule: string | undefined;
			if (this.dispatchDepth < this.maxDispatchDepth) {
				const targetMod = this.findModuleOwningVa(va, normalizedName);
				if (targetMod && targetMod.usesSharedMemory === Boolean(rec?.usesSharedMemory)) {
					if (targetMod.abi === 'pe64' && targetMod.vibeDispatch64) {
						routedToModule = targetMod.name;
						targetMod.dispatchCount += 1;
						this.dispatchDepth += 1;
						try {
							targetMod.vibeDispatch64(va, cpuPtr, this.defaultMemPtr);
						} finally {
							this.dispatchDepth -= 1;
						}
					} else if (targetMod.abi === 'pe32' && targetMod.vibeDispatch32) {
						routedToModule = targetMod.name;
						targetMod.dispatchCount += 1;
						this.dispatchDepth += 1;
						try {
							targetMod.vibeDispatch32(Number(va & 0xffffffffn), cpuPtr, this.defaultMemPtr);
						} finally {
							this.dispatchDepth -= 1;
						}
					}
				}
			}

			this.pushFallback({
				module: name,
				abi,
				va,
				vaHex: formatVaHex(va, abi),
				halted,
				cpuPtr,
				timestampMs: nowMs(),
				routedToModule,
			});
		};

		// Populate required env imports for all supported ABIs.
		for (const imp of imports) {
			if (imp.module !== 'env' || imp.kind !== 'function') continue;
			if (imp.name === 'vibe_hle_call64' || imp.name === 'vibe_hle_call') {
				env[imp.name] = (thunkId: number, cpuPtr: number) => handleHleCall(thunkId, cpuPtr);
			} else if (imp.name === 'vibe_fallback64' || imp.name === 'vibe_fallback') {
				env[imp.name] = (va: bigint | number, cpuPtr: number) => handleFallback(va, cpuPtr);
			} else if (imp.name === 'vibe_dispatch64') {
				env[imp.name] = (target: bigint, cpuPtr: number, memPtr: number) => {
					const targetU64 = BigInt.asUintN(64, target);
					const targetMod = this.findModuleOwningVa(targetU64, normalizedName);
					if (targetMod?.vibeDispatch64 && this.dispatchDepth < this.maxDispatchDepth) {
						targetMod.dispatchCount += 1;
						this.dispatchDepth += 1;
						try {
							targetMod.vibeDispatch64(targetU64, cpuPtr, memPtr);
						} finally {
							this.dispatchDepth -= 1;
						}
						return;
					}
					handleFallback(targetU64, cpuPtr);
				};
			} else if (imp.name === 'vibe_dispatch') {
				env[imp.name] = (target: number, cpuPtr: number, memPtr: number) => {
					const targetMod = this.findModuleOwningVa(BigInt(target >>> 0), normalizedName);
					if (targetMod?.vibeDispatch32 && this.dispatchDepth < this.maxDispatchDepth) {
						targetMod.dispatchCount += 1;
						this.dispatchDepth += 1;
						try {
							targetMod.vibeDispatch32(target >>> 0, cpuPtr, memPtr);
						} finally {
							this.dispatchDepth -= 1;
						}
						return;
					}
					handleFallback(target >>> 0, cpuPtr);
				};
			} else if (imp.name === 'strlen') {
				env.strlen = (ptr: number): number => {
					const mem = getMemoryViews(memViews, activeMemoryRef.current).u8;
					let i = ptr >>> 0;
					while (i < mem.length && mem[i] !== 0) i += 1;
					return i - (ptr >>> 0);
				};
			} else if (imp.name === '__multi3') {
				env.__multi3 = (
					retPtr: number,
					aLo: bigint,
					aHi: bigint,
					bLo: bigint,
					bHi: bigint
				): void => {
					const mask64 = 0xffffffffffffffffn;
					const a = (aHi << 64n) | (aLo & mask64);
					const b = (bHi << 64n) | (bLo & mask64);
					const prod = (a * b) & 0xffffffffffffffffffffffffffffffffn;
					const dv = getMemoryViews(memViews, activeMemoryRef.current).dv;
					dv.setBigUint64(retPtr >>> 0, prod & mask64, true);
					dv.setBigUint64((retPtr >>> 0) + 8, (prod >> 64n) & mask64, true);
				};
			} else if (/^fn(64)?_/.test(imp.name)) {
				env[imp.name] = (...args: never[]) => {
					const resolved = this.fnSymbolRegistry.get(imp.name);
					if (resolved) return resolved(...args);
					const vaText = imp.name.replace(/^fn(64)?_/, '');
					let va = 0n;
					try {
						va = BigInt(`0x${vaText}`);
					} catch {
						va = 0n;
					}
					handleFallback(va, this.defaultCpuPtr);
				};
			} else if (imp.name === 'vibe_host_fallback') {
				env[imp.name] = (_seg: number, off: number, _op: number, _a: number, _b: number) => {
					handleFallback(BigInt(off >>> 0), this.defaultCpuPtr);
				};
			} else if (imp.name === 'vibe_host_call') {
				// Win16 NE WASMs invoke vibe_host_call(cpuPtr, memPtr, seg, off).
				env[imp.name] = (cpuPtr: number, _memPtr: number, seg: number, off: number) => {
					const thunkId = (((seg & 0xffff) << 16) | (off & 0xffff)) >>> 0;
					handleHleCall(thunkId, cpuPtr);
				};
			} else if (imp.name === 'vibe_host_int') {
				// Win16 NE WASMs invoke vibe_host_int(cpuPtr, memPtr, intNum).
				env[imp.name] = (cpuPtr: number, _memPtr: number, intNum: number) => {
					handleHleCall(0x10000 | (intNum & 0xff), cpuPtr);
				};
			} else if (imp.name === 'vibe_host_in') {
				env[imp.name] = () => 0;
			} else if (imp.name === 'vibe_host_out') {
				env[imp.name] = () => {};
			}
		}

		return { env };
	}

	/**
	 * Instantiate a real compiled PE/DLL/NE .wasm module and register its exports and VA ranges.
	 */
	async loadModule(
		name: string,
		bytes: ArrayBuffer | Uint8Array,
		options: LoadModuleOptions = {}
	): Promise<LoadedCompiledModuleInfo> {
		const normalizedName = normalizeModuleName(name);
		const view = toArrayBufferView(bytes);
		const wasmModule = await WebAssembly.compile(view);
		const abi = detectAbi(wasmModule);
		const imports = WebAssembly.Module.imports(wasmModule);
		const wantsSharedMemory = imports.some(
			(i) => i.module === 'env' && i.name === 'memory' && i.kind === 'memory'
		);
		const hasHleCallImport = imports.some(
			(i) =>
				i.module === 'env' &&
				(i.name === 'vibe_hle_call64' || i.name === 'vibe_hle_call' || i.name === 'vibe_host_call')
		);
		const hasFallbackImport = imports.some(
			(i) =>
				i.module === 'env' &&
				(i.name === 'vibe_fallback64' ||
					i.name === 'vibe_fallback' ||
					i.name === 'vibe_host_fallback')
		);

		const activeMemoryRef: { current: WebAssembly.Memory } = { current: this.sharedMemory };
		const memViews: MemoryViewCache = { buffer: null, u8: null, dv: null };
		let usesSharedMemory = wantsSharedMemory;
		let instance: WebAssembly.Instance;

		try {
			const importObj = this.buildImportObject(name, normalizedName, abi, wasmModule, activeMemoryRef, memViews);
			instance = await WebAssembly.instantiate(wasmModule, importObj);
		} catch (err) {
			if (!wantsSharedMemory) throw err;
			// Fallback to an isolated memory if the module requires incompatible memory limits.
			const fallbackMem = new WebAssembly.Memory({ initial: Math.max(16, DEFAULT_INITIAL_MEMORY_PAGES) });
			activeMemoryRef.current = fallbackMem;
			usesSharedMemory = false;
			const importObj = this.buildImportObject(name, normalizedName, abi, wasmModule, activeMemoryRef, memViews);
			instance = await WebAssembly.instantiate(wasmModule, importObj);
		}

		const exports = instance.exports;
		const exportedMemory =
			exports.memory instanceof WebAssembly.Memory ? exports.memory : undefined;
		const memory = wantsSharedMemory ? activeMemoryRef.current : (exportedMemory ?? activeMemoryRef.current);
		activeMemoryRef.current = memory;

		const vibeGetEntryVa64 =
			typeof exports.vibe_get_entry_va64 === 'function'
				? (exports.vibe_get_entry_va64 as () => bigint)
				: undefined;
		const vibeDispatch64 =
			typeof exports.vibe_dispatch64 === 'function'
				? (exports.vibe_dispatch64 as (target: bigint, cpuPtr: number, memPtr: number) => void)
				: undefined;
		const vibeExec64 =
			typeof exports.vibe_exec64 === 'function'
				? (exports.vibe_exec64 as (cpuPtr: number, memPtr: number) => void)
				: undefined;

		const vibeGetEntryVa32 =
			typeof exports.vibe_get_entry_va === 'function'
				? (exports.vibe_get_entry_va as () => number)
				: undefined;
		const vibeDispatch32 =
			typeof exports.vibe_dispatch === 'function'
				? (exports.vibe_dispatch as (target: number, cpuPtr: number, memPtr: number) => void)
				: undefined;
		const vibeExec32 =
			typeof exports.vibe_exec === 'function'
				? (exports.vibe_exec as (cpuPtr: number, memPtr: number) => void)
				: undefined;

		const vibeNeEntryVa =
			typeof exports.vibe_ne_entry_va === 'function'
				? (exports.vibe_ne_entry_va as () => number)
				: undefined;
		const vibeNeExec =
			typeof exports.vibe_ne_exec === 'function'
				? (exports.vibe_ne_exec as (a0: number, a1: number, a2: number) => number)
				: undefined;

		let entryVa = 0n;
		if (vibeGetEntryVa64) {
			entryVa = BigInt.asUintN(64, BigInt(vibeGetEntryVa64()));
		} else if (vibeGetEntryVa32) {
			entryVa = BigInt(vibeGetEntryVa32() >>> 0);
		} else if (vibeNeEntryVa) {
			entryVa = BigInt(vibeNeEntryVa() >>> 0);
		}

		const fnExports = new Map<string, (...args: never[]) => unknown>();
		for (const [key, val] of Object.entries(exports)) {
			if (typeof val === 'function' && /^fn(64)?_/.test(key)) {
				const fn = val as (...args: never[]) => unknown;
				fnExports.set(key, fn);
				this.fnSymbolRegistry.set(key, fn);
			}
		}

		const vaRanges: VaRange[] = options.vaRanges ? [...options.vaRanges] : [];
		const record: LoadedModuleRecord = {
			name,
			normalizedName,
			abi,
			module: wasmModule,
			instance,
			memory,
			memViews,
			usesSharedMemory,
			entryVa,
			vaRanges,
			hasHleCallImport,
			hasFallbackImport,
			isPartModule: /\.part\d+\.wasm$/i.test(normalizedName),
			execCount: 0,
			dispatchCount: 0,
			fallbackCount: 0,
			hleCallCount: 0,
			fnExports,
			vibeDispatch64,
			vibeExec64,
			vibeGetEntryVa64,
			vibeDispatch32,
			vibeExec32,
			vibeGetEntryVa32,
			vibeNeExec,
			vibeNeEntryVa,
		};

		this.modules.set(normalizedName, record);
		return this.toModuleInfo(record);
	}

	private toModuleInfo(rec: LoadedModuleRecord): LoadedCompiledModuleInfo {
		return {
			name: rec.name,
			normalizedName: rec.normalizedName,
			abi: rec.abi,
			entryVa: rec.entryVa,
			entryVaHex: formatVaHex(rec.entryVa, rec.abi),
			usesSharedMemory: rec.usesSharedMemory,
			memoryPages: Math.floor(rec.memory.buffer.byteLength / WASM_PAGE_BYTES),
			hasDispatch: Boolean(rec.vibeDispatch64 || rec.vibeDispatch32),
			hasExec: Boolean(rec.vibeExec64 || rec.vibeExec32 || rec.vibeNeExec),
			hasHleCallImport: rec.hasHleCallImport,
			hasFallbackImport: rec.hasFallbackImport,
			vaRanges: [...rec.vaRanges],
			execCount: rec.execCount,
			dispatchCount: rec.dispatchCount,
			fallbackCount: rec.fallbackCount,
			hleCallCount: rec.hleCallCount,
			isPartModule: rec.isPartModule,
		};
	}

	/**
	 * Register additional VA ranges owned by a loaded module for cross-DLL dispatch routing.
	 */
	registerVaRange(name: string, start: bigint, end: bigint): boolean {
		const rec = this.modules.get(normalizeModuleName(name));
		if (!rec) return false;
		rec.vaRanges.push({ start, end });
		return true;
	}

	hasModule(name: string): boolean {
		return this.modules.has(normalizeModuleName(name));
	}

	getModuleInfo(name: string): LoadedCompiledModuleInfo | null {
		const rec = this.modules.get(normalizeModuleName(name));
		return rec ? this.toModuleInfo(rec) : null;
	}

	getModuleMemory(name: string): WebAssembly.Memory | null {
		const rec = this.modules.get(normalizeModuleName(name));
		return rec ? rec.memory : null;
	}

	/**
	 * Execute a loaded module's real entry point (vibe_get_entry_va[64] + vibe_exec[64] or vibe_ne_exec).
	 */
	execModule(name: string, options: ExecModuleOptions = {}): ExecModuleResult {
		const normalizedName = normalizeModuleName(name);
		const rec = this.modules.get(normalizedName);
		if (!rec) {
			throw new Error(`DecompiledWasmRuntime: module not loaded: ${name}`);
		}

		const cpuPtr = options.cpuPtr ?? this.defaultCpuPtr;
		const memPtr = options.memPtr ?? this.defaultMemPtr;
		const availableBytes = Math.max(0, rec.memory.buffer.byteLength - memPtr);
		const guestMemSize = options.guestMemSize ?? availableBytes;
		const startFallbacks = rec.fallbackCount;
		const startHle = rec.hleCallCount;
		const t0 = nowMs();

		rec.execCount += 1;

		if (rec.abi === 'pe64') {
			if (!rec.vibeExec64 && !rec.vibeDispatch64) {
				throw new Error(`DecompiledWasmRuntime: ${name} has no vibe_exec64 or vibe_dispatch64 export`);
			}
			const entryVa =
				options.entryVa !== undefined
					? BigInt.asUintN(64, BigInt(options.entryVa))
					: (rec.vibeGetEntryVa64 ? BigInt.asUintN(64, BigInt(rec.vibeGetEntryVa64())) : rec.entryVa);
			writeCpu64(rec.memory, cpuPtr, entryVa, guestMemSize, options.cpu64, rec.memViews);
			if (options.entryVa !== undefined && rec.vibeDispatch64) {
				rec.vibeDispatch64(entryVa, cpuPtr, memPtr);
			} else if (rec.vibeExec64) {
				rec.vibeExec64(cpuPtr, memPtr);
			} else if (rec.vibeDispatch64) {
				rec.vibeDispatch64(entryVa, cpuPtr, memPtr);
			}
			const cpu64 = readCpu64(rec.memory, cpuPtr, rec.memViews);
			return {
				module: rec.name,
				abi: rec.abi,
				entryVa,
				entryVaHex: formatVaHex(entryVa, rec.abi),
				cpuPtr,
				memPtr,
				guestMemSize,
				halted: cpu64.halted,
				fallbacksDuringCall: rec.fallbackCount - startFallbacks,
				hleCallsDuringCall: rec.hleCallCount - startHle,
				durationMs: nowMs() - t0,
				cpu64,
			};
		}

		if (rec.abi === 'pe32') {
			if (!rec.vibeExec32 && !rec.vibeDispatch32) {
				throw new Error(`DecompiledWasmRuntime: ${name} has no vibe_exec or vibe_dispatch export`);
			}
			const entryVaNum =
				options.entryVa !== undefined
					? Number(BigInt(options.entryVa) & 0xffffffffn) >>> 0
					: (rec.vibeGetEntryVa32 ? rec.vibeGetEntryVa32() >>> 0 : Number(rec.entryVa & 0xffffffffn) >>> 0);
			const entryVa = BigInt(entryVaNum);
			writeCpu32(rec.memory, cpuPtr, entryVaNum, guestMemSize, options.cpu32, rec.memViews);
			if (options.entryVa !== undefined && rec.vibeDispatch32) {
				rec.vibeDispatch32(entryVaNum, cpuPtr, memPtr);
			} else if (rec.vibeExec32) {
				rec.vibeExec32(cpuPtr, memPtr);
			} else if (rec.vibeDispatch32) {
				rec.vibeDispatch32(entryVaNum, cpuPtr, memPtr);
			}
			const cpu32 = readCpu32(rec.memory, cpuPtr, rec.memViews);
			return {
				module: rec.name,
				abi: rec.abi,
				entryVa,
				entryVaHex: formatVaHex(entryVa, rec.abi),
				cpuPtr,
				memPtr,
				guestMemSize,
				halted: cpu32.halted,
				fallbacksDuringCall: rec.fallbackCount - startFallbacks,
				hleCallsDuringCall: rec.hleCallCount - startHle,
				durationMs: nowMs() - t0,
				cpu32,
			};
		}

		if (rec.abi === 'ne16' && rec.vibeNeExec) {
			const entryVa = rec.vibeNeEntryVa ? BigInt(rec.vibeNeEntryVa() >>> 0) : rec.entryVa;
			const [a0, a1, a2] = options.neArgs ?? [0, 0, 0];
			const neReturnCode = rec.vibeNeExec(a0, a1, a2);
			return {
				module: rec.name,
				abi: rec.abi,
				entryVa,
				entryVaHex: formatVaHex(entryVa, rec.abi),
				cpuPtr,
				memPtr,
				guestMemSize,
				halted: 0,
				fallbacksDuringCall: rec.fallbackCount - startFallbacks,
				hleCallsDuringCall: rec.hleCallCount - startHle,
				durationMs: nowMs() - t0,
				neReturnCode,
			};
		}

		throw new Error(`DecompiledWasmRuntime: ${name} has unsupported ABI (${rec.abi})`);
	}

	/**
	 * Dispatch directly to a target VA inside a loaded module (or the owning module by VA range).
	 */
	dispatchVa(name: string, targetVa: bigint | number, cpuPtr = this.defaultCpuPtr, memPtr = this.defaultMemPtr): boolean {
		const rec = this.modules.get(normalizeModuleName(name));
		if (!rec) return false;
		const va = typeof targetVa === 'bigint' ? targetVa : BigInt(targetVa >>> 0);
		if (rec.abi === 'pe64' && rec.vibeDispatch64) {
			rec.dispatchCount += 1;
			rec.vibeDispatch64(va, cpuPtr, memPtr);
			return true;
		}
		if (rec.abi === 'pe32' && rec.vibeDispatch32) {
			rec.dispatchCount += 1;
			rec.vibeDispatch32(Number(va & 0xffffffffn) >>> 0, cpuPtr, memPtr);
			return true;
		}
		return false;
	}

	listCompiledModules(): LoadedCompiledModuleInfo[] {
		return Array.from(this.modules.values()).map((rec) => this.toModuleInfo(rec));
	}

	getFallbackLog(): readonly FallbackDiagnostic[] {
		return this.fallbackLog;
	}

	getHleCallLog(): readonly HleCallDiagnostic[] {
		return this.hleCallLog;
	}

	clearLogs(): void {
		this.fallbackLog.length = 0;
		this.hleCallLog.length = 0;
	}

	getLoadedEditionStats(): LoadedEditionStats {
		let pe64Count = 0;
		let pe32Count = 0;
		let ne16Count = 0;
		let totalExecCalls = 0;
		let totalDispatchCalls = 0;
		let totalFallbacks = 0;
		let totalHleCalls = 0;
		for (const rec of this.modules.values()) {
			if (rec.abi === 'pe64') pe64Count += 1;
			else if (rec.abi === 'pe32') pe32Count += 1;
			else if (rec.abi === 'ne16') ne16Count += 1;
			totalExecCalls += rec.execCount;
			totalDispatchCalls += rec.dispatchCount;
			totalFallbacks += rec.fallbackCount;
			totalHleCalls += rec.hleCallCount;
		}
		let unhandledHleCalls = 0;
		for (const c of this.hleCallLog) {
			if (!c.handled) unhandledHleCalls += 1;
		}
		return {
			moduleCount: this.modules.size,
			pe64Count,
			pe32Count,
			ne16Count,
			sharedMemoryPages: Math.floor(this.sharedMemory.buffer.byteLength / WASM_PAGE_BYTES),
			totalExecCalls,
			totalDispatchCalls,
			totalFallbacks,
			totalHleCalls,
			unhandledHleCalls,
		};
	}
}

export function listCompiledModules(runtime: DecompiledWasmRuntime): LoadedCompiledModuleInfo[] {
	return runtime.listCompiledModules();
}

export function getFallbackLog(runtime: DecompiledWasmRuntime): readonly FallbackDiagnostic[] {
	return runtime.getFallbackLog();
}

export function getLoadedEditionStats(runtime: DecompiledWasmRuntime): LoadedEditionStats {
	return runtime.getLoadedEditionStats();
}
