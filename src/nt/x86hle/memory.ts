// Flat 32-bit guest linear address space backed by WebAssembly.Memory.
// Shared directly between the x86-32 CPU interpreter, the WASM basic-block JIT,
// the PE32 loader, and the Win32 HLE subsystem.

export const PAGE_SIZE = 0x1000;
export const WASM_PAGE_SIZE = 0x10000; // 64 KiB

// Fixed linear memory layout (fits inside default 16 MiB guest RAM with zero address translation).
export const CPU_STATE_ADDR = 0x0000_1000; // 4 KiB: shared register state for wasmJit
export const TEB_ADDR = 0x0000_2000; // 4 KiB: Thread Environment Block (FS base)
export const PEB_ADDR = 0x0000_3000; // 4 KiB: Process Environment Block
export const KUSER_SHARED_DATA_PHYS = 0x0000_4000; // 4 KiB: backing page for KUSER_SHARED_DATA (0x7FFE0000)
export const KUSER_SHARED_DATA_VA = 0x7ffe_0000;
export const KERNEL_STRINGS_BASE = 0x0001_0000; // 960 KiB: command line, env, static HLE strings
export const KERNEL_STRINGS_LIMIT = 0x0010_0000;
export const STACK_LIMIT = 0x0010_0000; // 1 MiB guest stack
export const STACK_TOP = 0x001f_f000;
export const DEFAULT_IMAGE_BASE = 0x0040_0000;
export const DYNAMIC_ALLOC_BASE = 0x0080_0000; // VirtualAlloc / HeapAlloc region
export const IMAGE_ALLOC_BASE = 0x1000_0000; // Base for dynamically mapped PE images (DLLs / relocated EXEs)
export const IMAGE_ALLOC_ALIGNMENT = 0x10000; // 64 KiB Windows allocation granularity

// Reserved synthetic HLE import thunk address range (not backed by RAM).
export const HLE_THUNK_BASE = 0xf100_0000;
export const HLE_THUNK_LIMIT = 0xf200_0000;
export const HLE_THUNK_STRIDE = 4;

// Offsets inside CPU_STATE_ADDR (0x1000) used by wasmJit and X86Cpu.
export const CPU_STATE_OFFSETS = {
	EAX: 0,
	ECX: 4,
	EDX: 8,
	EBX: 12,
	ESP: 16,
	EBP: 20,
	ESI: 24,
	EDI: 28,
	EIP: 32,
	EFLAGS: 36,
	FS_BASE: 40,
} as const;

export const ALLOC_GRANULARITY = 0x10000; // 64 KiB Windows VirtualAlloc granularity
export const SUPER_PAGE_ALIGNMENT = 0x20_0000; // 2 MiB PartitionAlloc superpage alignment
export const MEM_COMMIT = 0x0000_1000;
export const MEM_RESERVE = 0x0000_2000;
export const MEM_DECOMMIT = 0x0000_4000;
export const MEM_RELEASE = 0x0000_8000;
export const MEM_RESET = 0x0008_0000;
export const PAGE_READWRITE = 0x04;

export interface VirtualAllocBlock {
	base: number;
	size: number;
	protect: number;
	state?: number;
	committedBits?: Uint32Array;
}

const HEAP_SIZE_CLASSES = [16, 32, 64, 128, 256, 512, 1024, 2048, 4096] as const;
const HEAP_MAX_SMALL_SIZE = 4096;

function heapBucketForSize(size: number): number {
	if (size <= 16) return 0;
	if (size > HEAP_MAX_SMALL_SIZE) return -1;
	return 28 - Math.clz32((size - 1) >>> 0);
}

interface HeapBlock {
	addr: number;
	size: number;
	bucket: number;
	free: boolean;
}

export interface VirtualProtectBlockChange {
	base: number;
	size: number;
	oldProtect: number;
}

export interface VirtualProtectResult {
	oldProtect: number;
	oldProtects: VirtualProtectBlockChange[];
}

export class GuestMemoryError extends Error {
	readonly addr: number;
	constructor(message: string, addr: number) {
		super(`${message} (addr=0x${(addr >>> 0).toString(16).padStart(8, '0')})`);
		this.name = 'GuestMemoryError';
		this.addr = addr >>> 0;
	}
}

export function alignUp(value: number, alignment: number): number {
	const mask = alignment - 1;
	return ((value + mask) & ~mask) >>> 0;
}

export function isHleThunkAddress(addr: number): boolean {
	const u = addr >>> 0;
	return u >= HLE_THUNK_BASE && u < HLE_THUNK_LIMIT;
}

export interface WasmGuestRamBackend {
	wasmMemory: WebAssembly.Memory;
	getRamPtr(): number;
	getRamLen(): number;
	ensureCapacity(minBytes: number): boolean;
	onHighMappingAdded?(vaStart: number, vaEnd: number, physBase: number): void;
}

export interface GuestMemoryOptions {
	shared?: boolean;
	wasmMemory?: WebAssembly.Memory;
	wasmBackend?: WasmGuestRamBackend;
}

export class GuestMemory {
	wasmMemory: WebAssembly.Memory;
	readonly isShared: boolean;
	readonly maxBytes: number;
	private wasmBackend: WasmGuestRamBackend | null;
	u8: Uint8Array;
	u16: Uint16Array;
	u32: Uint32Array;
	view: DataView;

	/**
	 * Rebinds this GuestMemory in place to a WASM-owned linear memory backend
	 * (zero-copy view over `backend.wasmMemory.buffer` at `backend.getRamPtr()`).
	 * Copies the initial reserved low-memory pages (0..KERNEL_STRINGS_LIMIT) so
	 * KUSER_SHARED_DATA, TEB, PEB, and static kernel strings are preserved.
	 */
	attachWasmBackend(backend: WasmGuestRamBackend): void {
		const prevU8 = this.u8;
		const copyLen = Math.min(prevU8.byteLength, KERNEL_STRINGS_LIMIT);
		const targetBytes = Math.max(this.byteLength, backend.getRamLen());
		if (targetBytes > backend.getRamLen()) {
			backend.ensureCapacity(targetBytes);
		}
		this.wasmBackend = backend;
		this.wasmMemory = backend.wasmMemory;
		const ptr = backend.getRamPtr() >>> 0;
		const len = backend.getRamLen() >>> 0;
		this.u8 = new Uint8Array(this.wasmMemory.buffer, ptr, len);
		this.u16 = new Uint16Array(this.wasmMemory.buffer, ptr, len >>> 1);
		this.u32 = new Uint32Array(this.wasmMemory.buffer, ptr, len >>> 2);
		this.view = new DataView(this.wasmMemory.buffer, ptr, len);
		this.u8.set(prevU8.subarray(0, Math.min(copyLen, len)), 0);
		for (const m of this.highMappings) {
			backend.onHighMappingAdded?.(m.vaStart, m.vaEnd, m.physBase);
		}
	}

	private stringCursor = KERNEL_STRINGS_BASE;
	private virtualCursor = DYNAMIC_ALLOC_BASE;
	private imageCursor = IMAGE_ALLOC_BASE;
	private readonly virtualBlocks = new Map<number, VirtualAllocBlock>();
	private readonly imageBlocks = new Map<number, VirtualAllocBlock>();
	private readonly highMappings: Array<{ vaStart: number; vaEnd: number; physBase: number }> = [];
	private readonly heapBlocks = new Map<number, HeapBlock>();
	private readonly freeHeapBuckets: HeapBlock[][] = HEAP_SIZE_CLASSES.map(() => []);
	private readonly freeLargeHeapBlocks: HeapBlock[] = [];
	private readonly freeLargeEndMap = new Map<number, HeapBlock>();
	private readonly guardRanges: Array<{ start: number; end: number }> = [];
	private guardMin = 0xffff_ffff;
	private guardMax = 0;
	private heapCursor = 0;
	private heapLimit = 0;
	readonly defaultHeapHandle = 0x0001_0000;
	private is64BitTeb = false;
	private readonly codeInvalidationListeners = new Set<(addr: number, len: number) => void>();

	addCodeInvalidationListener(listener: (addr: number, len: number) => void): () => void {
		this.codeInvalidationListeners.add(listener);
		return () => {
			this.codeInvalidationListeners.delete(listener);
		};
	}

	notifyCodeWrite(addr: number, len: number): void {
		if (this.codeInvalidationListeners.size === 0 || len <= 0) return;
		const start = addr >>> 0;
		const length = len >>> 0;
		for (const listener of this.codeInvalidationListeners) {
			listener(start, length);
		}
	}

	constructor(initialMb = 16, maxMb = 512, options: GuestMemoryOptions = {}) {
		const initialPages = Math.max(256, Math.ceil((initialMb * 1024 * 1024) / WASM_PAGE_SIZE));
		const maximumPages = Math.max(initialPages, Math.ceil((maxMb * 1024 * 1024) / WASM_PAGE_SIZE));
		this.maxBytes = maximumPages * WASM_PAGE_SIZE;
		this.wasmBackend = options.wasmBackend ?? null;
		if (this.wasmBackend) {
			this.wasmMemory = this.wasmBackend.wasmMemory;
		} else if (options.wasmMemory) {
			this.wasmMemory = options.wasmMemory;
		} else if (options.shared && typeof SharedArrayBuffer !== 'undefined') {
			let mem: WebAssembly.Memory;
			try {
				mem = new WebAssembly.Memory({
					initial: initialPages,
					maximum: maximumPages,
					shared: true,
				});
			} catch {
				mem = new WebAssembly.Memory({
					initial: initialPages,
					maximum: maximumPages,
				});
			}
			this.wasmMemory = mem;
		} else {
			this.wasmMemory = new WebAssembly.Memory({
				initial: initialPages,
				maximum: maximumPages,
			});
		}
		this.isShared =
			typeof SharedArrayBuffer !== 'undefined' && this.wasmMemory.buffer instanceof SharedArrayBuffer;
		if (this.wasmBackend) {
			const ptr = this.wasmBackend.getRamPtr() >>> 0;
			const len = this.wasmBackend.getRamLen() >>> 0;
			this.u8 = new Uint8Array(this.wasmMemory.buffer, ptr, len);
			this.u16 = new Uint16Array(this.wasmMemory.buffer, ptr, len >>> 1);
			this.u32 = new Uint32Array(this.wasmMemory.buffer, ptr, len >>> 2);
			this.view = new DataView(this.wasmMemory.buffer, ptr, len);
		} else {
			this.u8 = new Uint8Array(this.wasmMemory.buffer);
			this.u16 = new Uint16Array(this.wasmMemory.buffer);
			this.u32 = new Uint32Array(this.wasmMemory.buffer);
			this.view = new DataView(this.wasmMemory.buffer);
		}
		this.initKUserSharedData();
		// Map page 0 (0x0000_0000..0x0000_0fff) as a readable/writable data page that is
		// never executable so guest null-pointer data writes behave cleanly while any
		// instruction fetch on page 0 faults instead of executing arbitrary data bytes.
		this.virtualBlocks.set(0, {
			base: 0,
			size: PAGE_SIZE,
			protect: PAGE_READWRITE,
			state: MEM_COMMIT,
		});
	}

	private initKUserSharedData(): void {
		const base = KUSER_SHARED_DATA_PHYS;
		this.view.setUint32(base + 0x000, 1000, true); // TickCountLowDeprecated
		this.view.setUint32(base + 0x004, 0x0fa0_0000, true); // TickCountMultiplier
		const sysRoot = 'C:\\WINDOWS';
		for (let i = 0; i < sysRoot.length; i++) {
			this.view.setUint16(base + 0x030 + i * 2, sysRoot.charCodeAt(i), true);
		}
		this.view.setUint16(base + 0x030 + sysRoot.length * 2, 0, true);
		this.view.setUint32(base + 0x264, 1, true); // NtProductType = NtProductWinNt
		this.u8[base + 0x268] = 1; // ProductTypeIsValid
		this.view.setUint32(base + 0x26c, 5, true); // NtMajorVersion (Windows XP = 5.1)
		this.view.setUint32(base + 0x270, 1, true); // NtMinorVersion
		this.view.setUint32(base + 0x2d0, 0x0100, true); // SuiteMask = VER_SUITE_SINGLEUSERTS
		this.view.setUint32(base + 0x2e8, 65536, true); // NumberOfPhysicalPages (256 MiB)
	}

	get byteLength(): number {
		if (this.u8.buffer !== this.wasmMemory.buffer) {
			this.refreshViews();
		}
		return this.u8.byteLength;
	}

	refreshViews(): void {
		if (this.wasmBackend) {
			const ptr = this.wasmBackend.getRamPtr() >>> 0;
			const len = this.wasmBackend.getRamLen() >>> 0;
			if (
				this.u8.buffer !== this.wasmMemory.buffer ||
				this.u8.byteOffset !== ptr ||
				this.u8.byteLength !== len
			) {
				this.u8 = new Uint8Array(this.wasmMemory.buffer, ptr, len);
				this.u16 = new Uint16Array(this.wasmMemory.buffer, ptr, len >>> 1);
				this.u32 = new Uint32Array(this.wasmMemory.buffer, ptr, len >>> 2);
				this.view = new DataView(this.wasmMemory.buffer, ptr, len);
			}
			return;
		}
		if (this.u8.buffer !== this.wasmMemory.buffer || this.u8.byteLength !== this.wasmMemory.buffer.byteLength) {
			this.u8 = new Uint8Array(this.wasmMemory.buffer);
			this.u16 = new Uint16Array(this.wasmMemory.buffer);
			this.u32 = new Uint32Array(this.wasmMemory.buffer);
			this.view = new DataView(this.wasmMemory.buffer);
		}
	}

	ensureCapacity(endAddr: number): void {
		const target = endAddr >>> 0;
		if (target <= this.byteLength) return;
		if (target > this.maxBytes) {
			throw new GuestMemoryError(
				`Guest memory limit exceeded (requested ${target} bytes, max ${this.maxBytes})`,
				target,
			);
		}
		if (this.wasmBackend) {
			if (!this.wasmBackend.ensureCapacity(target)) {
				throw new GuestMemoryError(
					`WASM guest memory limit exceeded (requested ${target} bytes, max ${this.maxBytes})`,
					target,
				);
			}
			this.refreshViews();
			return;
		}
		const neededPages = Math.ceil((target - this.byteLength) / WASM_PAGE_SIZE);
		this.wasmMemory.grow(neededPages);
		this.refreshViews();
	}

	mapHighRegion(vaBase: number, size: number): boolean {
		const vaStart = vaBase >>> 0;
		const alignedSize = alignUp(Math.max(size, PAGE_SIZE), PAGE_SIZE);
		const vaEnd = (vaStart + alignedSize) >>> 0;
		if (vaEnd <= vaStart) return false;
		for (const m of this.highMappings) {
			if (vaStart < m.vaEnd && vaEnd > m.vaStart) {
				return false;
			}
		}
		const physBase = this.virtualAlloc(0, alignedSize);
		if (physBase === 0) return false;
		this.highMappings.push({ vaStart, vaEnd, physBase });
		this.wasmBackend?.onHighMappingAdded?.(vaStart, vaEnd, physBase);
		return true;
	}

	isHighMapped(addr: number, size = 1): boolean {
		const u = addr >>> 0;
		for (const m of this.highMappings) {
			if (u >= m.vaStart && u + size <= m.vaEnd) return true;
		}
		return false;
	}

	isMapped(addr: number, size = 1): boolean {
		const u = addr >>> 0;
		if (u + size <= this.u8.byteLength) return true;
		if (this.u8.buffer !== this.wasmMemory.buffer) {
			this.refreshViews();
			if (u + size <= this.u8.byteLength) return true;
		}
		return this.resolveHighMapping(u, size) !== null;
	}

	toPhysical(addr: number, size = 1): number {
		const u = addr >>> 0;
		if (u + size <= this.u8.byteLength) return u;
		if (this.u8.buffer !== this.wasmMemory.buffer) {
			this.refreshViews();
			if (u + size <= this.u8.byteLength) return u;
		}
		const mapped = this.resolveHighMapping(u, size);
		return mapped ? mapped.phys : -1;
	}

	private resolveHighMapping(addr: number, size: number): { phys: number; maxAvail: number } | null {
		const u = addr >>> 0;
		if (u >= KUSER_SHARED_DATA_VA && u + size <= KUSER_SHARED_DATA_VA + PAGE_SIZE) {
			const off = u - KUSER_SHARED_DATA_VA;
			return { phys: KUSER_SHARED_DATA_PHYS + off, maxAvail: PAGE_SIZE - off };
		}
		for (const m of this.highMappings) {
			if (u >= m.vaStart && u + size <= m.vaEnd) {
				const off = u - m.vaStart;
				return { phys: m.physBase + off, maxAvail: m.vaEnd - u };
			}
		}
		return null;
	}

	addGuardRange(base: number, size: number): void {
		const start = base >>> 0;
		const len = size >>> 0;
		if (len === 0) return;
		const end = (start + len) >>> 0;
		for (let i = 0; i < this.guardRanges.length; i++) {
			if (this.guardRanges[i].start === start && this.guardRanges[i].end === end) return;
		}
		this.guardRanges.push({ start, end });
		if (start < this.guardMin) this.guardMin = start;
		if (end > this.guardMax) this.guardMax = end;
	}

	removeGuardRange(base: number): void {
		const start = base >>> 0;
		const idx = this.guardRanges.findIndex((g) => g.start === start);
		if (idx < 0) return;
		this.guardRanges.splice(idx, 1);
		let min = 0xffff_ffff;
		let max = 0;
		for (let i = 0; i < this.guardRanges.length; i++) {
			if (this.guardRanges[i].start < min) min = this.guardRanges[i].start;
			if (this.guardRanges[i].end > max) max = this.guardRanges[i].end;
		}
		this.guardMin = min;
		this.guardMax = max;
	}

	getGuardRanges(): ReadonlyArray<{ start: number; end: number }> {
		return this.guardRanges;
	}

	private checkGuard(u: number, size: number): void {
		if (this.guardRanges.length > 0 && u + size > this.guardMin && u < this.guardMax) {
			for (let i = 0; i < this.guardRanges.length; i++) {
				const g = this.guardRanges[i];
				if (u + size > g.start && u < g.end) {
					throw new GuestMemoryError(
						`Stack guard page fault (range=0x${g.start.toString(16)}..0x${g.end.toString(16)}, size=${size})`,
						u,
					);
				}
			}
		}
	}

	private checkBounds(addr: number, size: number): number {
		const u = addr >>> 0;
		if (u + size <= this.u8.byteLength) {
			this.checkGuard(u, size);
			return u;
		}
		if (this.u8.buffer !== this.wasmMemory.buffer) {
			this.refreshViews();
			if (u + size <= this.u8.byteLength) {
				this.checkGuard(u, size);
				return u;
			}
		}
		const mapped = this.resolveHighMapping(u, size);
		if (mapped) return mapped.phys;
		if (isHleThunkAddress(u)) {
			throw new GuestMemoryError(
				`Attempted memory access to unbacked HLE thunk address (missing guest DLL data export? size=${size})`,
				u,
			);
		}
		throw new GuestMemoryError(`Out-of-bounds memory access (size=${size}, limit=0x${this.u8.byteLength.toString(16)})`, u);
	}

	readU8(addr: number): number {
		const u = this.checkBounds(addr, 1);
		return this.u8[u];
	}

	readI8(addr: number): number {
		const u = this.checkBounds(addr, 1);
		return (this.u8[u] << 24) >> 24;
	}

	readU16(addr: number): number {
		const u = this.checkBounds(addr, 2);
		return (u & 1) === 0 ? this.u16[u >>> 1] : this.view.getUint16(u, true);
	}

	readI16(addr: number): number {
		const u = this.checkBounds(addr, 2);
		const v = (u & 1) === 0 ? this.u16[u >>> 1] : this.view.getUint16(u, true);
		return (v << 16) >> 16;
	}

	readU32(addr: number): number {
		const u = addr >>> 0;
		if (u + 4 <= this.u8.byteLength) {
			if (this.guardRanges.length > 0 && u + 4 > this.guardMin && u < this.guardMax) {
				this.checkGuard(u, 4);
			}
			return (u & 3) === 0 ? (this.u32[u >>> 2] >>> 0) : this.view.getUint32(u, true);
		}
		const mapped = this.checkBounds(u, 4);
		return (mapped & 3) === 0 ? (this.u32[mapped >>> 2] >>> 0) : this.view.getUint32(mapped, true);
	}

	readI32(addr: number): number {
		const u = addr >>> 0;
		if (u + 4 <= this.u8.byteLength) {
			if (this.guardRanges.length > 0 && u + 4 > this.guardMin && u < this.guardMax) {
				this.checkGuard(u, 4);
			}
			return (u & 3) === 0 ? (this.u32[u >>> 2] | 0) : this.view.getInt32(u, true);
		}
		const mapped = this.checkBounds(u, 4);
		return (mapped & 3) === 0 ? (this.u32[mapped >>> 2] | 0) : this.view.getInt32(mapped, true);
	}

	readU64(addr: number): bigint {
		const u = this.checkBounds(addr, 8);
		return this.view.getBigUint64(u, true);
	}

	readI64(addr: number): bigint {
		const u = this.checkBounds(addr, 8);
		return this.view.getBigInt64(u, true);
	}

	readF32(addr: number): number {
		const u = this.checkBounds(addr, 4);
		return this.view.getFloat32(u, true);
	}

	readF64(addr: number): number {
		const u = this.checkBounds(addr, 8);
		return this.view.getFloat64(u, true);
	}

	writeU8(addr: number, value: number): void {
		const u = this.checkBounds(addr, 1);
		this.u8[u] = value & 0xff;
	}

	writeU16(addr: number, value: number): void {
		const u = this.checkBounds(addr, 2);
		if ((u & 1) === 0) {
			this.u16[u >>> 1] = value & 0xffff;
		} else {
			this.view.setUint16(u, value & 0xffff, true);
		}
	}

	writeU32(addr: number, value: number): void {
		const u = addr >>> 0;
		if (u + 4 <= this.u8.byteLength) {
			if (this.guardRanges.length > 0 && u + 4 > this.guardMin && u < this.guardMax) {
				this.checkGuard(u, 4);
			}
			if ((u & 3) === 0) {
				this.u32[u >>> 2] = value >>> 0;
			} else {
				this.view.setUint32(u, value >>> 0, true);
			}
			return;
		}
		const mapped = this.checkBounds(u, 4);
		if ((mapped & 3) === 0) {
			this.u32[mapped >>> 2] = value >>> 0;
		} else {
			this.view.setUint32(mapped, value >>> 0, true);
		}
	}

	writeU64(addr: number, value: bigint): void {
		const u = this.checkBounds(addr, 8);
		this.view.setBigUint64(u, BigInt.asUintN(64, value), true);
	}

	writeF32(addr: number, value: number): void {
		const u = this.checkBounds(addr, 4);
		this.view.setFloat32(u, value, true);
	}

	writeF64(addr: number, value: number): void {
		const u = this.checkBounds(addr, 8);
		this.view.setFloat64(u, value, true);
	}

	readBytes(addr: number, length: number): Uint8Array {
		if (length <= 0) return new Uint8Array(0);
		const u = this.checkBounds(addr, length);
		return this.u8.slice(u, u + length);
	}

	writeBytes(addr: number, data: Uint8Array): void {
		if (data.length === 0) return;
		const u = this.checkBounds(addr, data.length);
		this.u8.set(data, u);
		this.notifyCodeWrite(addr, data.length);
	}

	zero(addr: number, length: number): void {
		if (length <= 0) return;
		const u = this.checkBounds(addr, length);
		this.u8.fill(0, u, u + length);
		this.notifyCodeWrite(addr, length);
	}

	// Bulk overlapping-safe copy (memcpy/memmove) with a single bounds check per side.
	copyBlock(dst: number, src: number, len: number): void {
		const n = len >>> 0;
		if (n === 0) return;
		const d = this.checkBounds(dst, n);
		const s = this.checkBounds(src, n);
		if (d === s) return;
		this.u8.copyWithin(d, s, s + n);
		this.notifyCodeWrite(dst, n);
	}

	// Bulk byte fill (memset) with a single bounds check.
	fillBlock(dst: number, val: number, len: number): void {
		const n = len >>> 0;
		if (n === 0) return;
		const d = this.checkBounds(dst, n);
		this.u8.fill(val & 0xff, d, d + n);
		this.notifyCodeWrite(dst, n);
	}

	// Bulk 16-bit fill (wmemset) with a single bounds check.
	fillBlock16(dst: number, val: number, count: number): void {
		const n = count >>> 0;
		if (n === 0) return;
		const d = this.checkBounds(dst, n * 2);
		const v = val & 0xffff;
		if ((d & 1) === 0) {
			const start = d >>> 1;
			this.u16.fill(v, start, start + n);
			return;
		}
		for (let i = 0; i < n; i++) {
			this.view.setUint16(d + i * 2, v, true);
		}
	}

	// Fast unsigned byte comparison (memcmp) using 32-bit word scans before byte fallback.
	compareBlock(a: number, b: number, len: number): number {
		const n = len >>> 0;
		if (n === 0) return 0;
		const ua = this.checkBounds(a, n);
		const ub = this.checkBounds(b, n);
		if (ua === ub) return 0;
		const u8 = this.u8;
		let i = 0;

		if (n >= 4 && (ua & 3) === (ub & 3)) {
			const prefix = (4 - (ua & 3)) & 3;
			for (; i < prefix; i++) {
				const d = u8[ua + i] - u8[ub + i];
				if (d !== 0) return d;
			}
			const u32 = this.u32;
			let wi = (ua + i) >>> 2;
			let wj = (ub + i) >>> 2;
			const words = (n - i) >>> 2;
			const wEnd = wi + words;
			while (wi < wEnd && u32[wi] === u32[wj]) {
				wi++;
				wj++;
			}
			i = (wi << 2) - ua;
		} else if (n >= 8) {
			const view = this.view;
			while (i + 4 <= n && view.getUint32(ua + i, true) === view.getUint32(ub + i, true)) {
				i += 4;
			}
		}

		for (; i < n; i++) {
			const d = u8[ua + i] - u8[ub + i];
			if (d !== 0) return d;
		}
		return 0;
	}

	// Fast unsigned 16-bit comparison (wmemcmp).
	compareBlock16(a: number, b: number, count: number): number {
		const n = count >>> 0;
		if (n === 0) return 0;
		const ua = this.checkBounds(a, n * 2);
		const ub = this.checkBounds(b, n * 2);
		if (ua === ub) return 0;

		if ((ua & 1) === 0 && (ub & 1) === 0) {
			const u16 = this.u16;
			let i = 0;
			if (n >= 2 && (ua & 3) === (ub & 3)) {
				if ((ua & 2) !== 0) {
					const d = u16[ua >>> 1] - u16[ub >>> 1];
					if (d !== 0) return d;
					i = 1;
				}
				const u32 = this.u32;
				let wi = (ua + (i << 1)) >>> 2;
				let wj = (ub + (i << 1)) >>> 2;
				const wEnd = wi + ((n - i) >>> 1);
				while (wi < wEnd && u32[wi] === u32[wj]) {
					wi++;
					wj++;
				}
				i = ((wi << 2) - ua) >>> 1;
			}
			const ia = ua >>> 1;
			const ib = ub >>> 1;
			for (; i < n; i++) {
				const d = u16[ia + i] - u16[ib + i];
				if (d !== 0) return d;
			}
			return 0;
		}

		const view = this.view;
		for (let i = 0; i < n; i++) {
			const d = view.getUint16(ua + i * 2, true) - view.getUint16(ub + i * 2, true);
			if (d !== 0) return d;
		}
		return 0;
	}

	// Native TypedArray.indexOf byte scan (memchr). Returns guest address or 0.
	memchrFast(addr: number, val: number, len: number): number {
		const n = len >>> 0;
		if (n === 0) return 0;
		const u = this.checkBounds(addr, n);
		const idx = this.u8.indexOf(val & 0xff, u);
		if (idx === -1 || idx >= u + n) return 0;
		return ((addr >>> 0) + (idx - u)) >>> 0;
	}

	// Native Uint16Array.indexOf scan (wmemchr). Returns guest address or 0.
	wmemchrFast(addr: number, val: number, count: number): number {
		const n = count >>> 0;
		if (n === 0) return 0;
		const u = this.checkBounds(addr, n * 2);
		const target = val & 0xffff;
		if ((u & 1) === 0) {
			const start = u >>> 1;
			const idx = this.u16.indexOf(target, start);
			if (idx === -1 || idx >= start + n) return 0;
			return ((addr >>> 0) + (idx - start) * 2) >>> 0;
		}
		const view = this.view;
		for (let i = 0; i < n; i++) {
			if (view.getUint16(u + i * 2, true) === target) {
				return ((addr >>> 0) + i * 2) >>> 0;
			}
		}
		return 0;
	}

	// Native Uint8Array.indexOf(0) scan for NUL-terminated byte strings.
	strlenFast(addr: number, maxLen?: number): number {
		const u = addr >>> 0;
		if (u === 0) return 0;
		let phys = u;
		let avail = 0;
		if (u < this.u8.byteLength) {
			avail = this.u8.byteLength - u;
		} else {
			const mapped = this.resolveHighMapping(u, 1);
			if (!mapped) return 0;
			phys = mapped.phys;
			avail = mapped.maxAvail;
		}
		const cap = maxLen !== undefined ? Math.min(avail, maxLen >>> 0) : avail;
		if (cap === 0) return 0;
		const idx = this.u8.indexOf(0, phys);
		if (idx === -1 || idx >= phys + cap) return cap;
		return idx - phys;
	}

	// Native Uint16Array.indexOf(0) scan for NUL-terminated UTF-16LE strings.
	wcslenFast(addr: number, maxChars?: number): number {
		const u = addr >>> 0;
		if (u === 0) return 0;
		let phys = u;
		let maxAvail = 0;
		if (u + 2 <= this.u8.byteLength) {
			maxAvail = (this.u8.byteLength - u) >>> 1;
		} else {
			const mapped = this.resolveHighMapping(u, 2);
			if (!mapped) return 0;
			phys = mapped.phys;
			maxAvail = mapped.maxAvail >>> 1;
		}
		const cap = maxChars !== undefined ? Math.min(maxAvail, maxChars >>> 0) : maxAvail;
		if (cap === 0) return 0;
		if ((phys & 1) === 0) {
			const start = phys >>> 1;
			const idx = this.u16.indexOf(0, start);
			if (idx === -1 || idx >= start + cap) return cap;
			return idx - start;
		}
		const view = this.view;
		for (let i = 0; i < cap; i++) {
			if (view.getUint16(phys + i * 2, true) === 0) return i;
		}
		return cap;
	}

	readCString(addr: number, maxLen = 4096): string {
		const u = addr >>> 0;
		if (u === 0) return '';
		let phys = u;
		if (u >= this.u8.byteLength) {
			const mapped = this.resolveHighMapping(u, 1);
			if (!mapped) return '';
			phys = mapped.phys;
		}
		const len = this.strlenFast(u, maxLen);
		if (len === 0) return '';
		const u8 = this.u8;
		if (len <= 64) {
			let out = '';
			const end = phys + len;
			for (let i = phys; i < end; i++) {
				out += String.fromCharCode(u8[i]);
			}
			return out;
		}
		const chunks: string[] = [];
		const end = phys + len;
		for (let pos = phys; pos < end; pos += 4096) {
			const sliceEnd = Math.min(end, pos + 4096);
			chunks.push(String.fromCharCode.apply(null, u8.subarray(pos, sliceEnd) as unknown as number[]));
		}
		return chunks.join('');
	}

	writeCString(addr: number, text: string, maxBytes?: number): number {
		const limit = maxBytes !== undefined ? Math.max(0, maxBytes - 1) : text.length;
		const len = Math.min(text.length, limit);
		const u = this.checkBounds(addr, len + 1);
		const u8 = this.u8;
		for (let i = 0; i < len; i++) {
			u8[u + i] = text.charCodeAt(i) & 0xff;
		}
		u8[u + len] = 0;
		return len;
	}

	readWString(addr: number, maxChars = 4096): string {
		const u = addr >>> 0;
		if (u === 0) return '';
		let phys = u;
		if (u + 2 > this.u8.byteLength) {
			const mapped = this.resolveHighMapping(u, 2);
			if (!mapped) return '';
			phys = mapped.phys;
		}
		const len = this.wcslenFast(u, maxChars);
		if (len === 0) return '';
		if ((phys & 1) === 0) {
			const start = phys >>> 1;
			const u16 = this.u16;
			if (len <= 64) {
				let out = '';
				const end = start + len;
				for (let i = start; i < end; i++) {
					out += String.fromCharCode(u16[i]);
				}
				return out;
			}
			const chunks: string[] = [];
			const end = start + len;
			for (let pos = start; pos < end; pos += 4096) {
				const sliceEnd = Math.min(end, pos + 4096);
				chunks.push(String.fromCharCode.apply(null, u16.subarray(pos, sliceEnd) as unknown as number[]));
			}
			return chunks.join('');
		}
		let out = '';
		const view = this.view;
		for (let i = 0; i < len; i++) {
			out += String.fromCharCode(view.getUint16(phys + i * 2, true));
		}
		return out;
	}

	writeWString(addr: number, text: string, maxChars?: number): number {
		const limit = maxChars !== undefined ? Math.max(0, maxChars - 1) : text.length;
		const len = Math.min(text.length, limit);
		const u = this.checkBounds(addr, (len + 1) * 2);
		if ((u & 1) === 0) {
			const start = u >>> 1;
			const u16 = this.u16;
			for (let i = 0; i < len; i++) {
				u16[start + i] = text.charCodeAt(i) & 0xffff;
			}
			u16[start + len] = 0;
			return len;
		}
		for (let i = 0; i < len; i++) {
			this.view.setUint16(u + i * 2, text.charCodeAt(i) & 0xffff, true);
		}
		this.view.setUint16(u + len * 2, 0, true);
		return len;
	}

	allocStaticStringA(text: string): number {
		const bytesNeeded = text.length + 1;
		const addr = alignUp(this.stringCursor, 4);
		if (addr + bytesNeeded > KERNEL_STRINGS_LIMIT) {
			return this.heapAlloc(bytesNeeded, true);
		}
		this.stringCursor = addr + bytesNeeded;
		this.writeCString(addr, text);
		return addr;
	}

	allocStaticStringW(text: string): number {
		const bytesNeeded = (text.length + 1) * 2;
		const addr = alignUp(this.stringCursor, 4);
		if (addr + bytesNeeded > KERNEL_STRINGS_LIMIT) {
			return this.heapAlloc(bytesNeeded, true);
		}
		this.stringCursor = addr + bytesNeeded;
		this.writeWString(addr, text);
		return addr;
	}

	initTebPeb(imageBase: number, pid = 1200, tid = 1204): void {
		this.is64BitTeb = false;
		this.zero(TEB_ADDR, PAGE_SIZE);
		this.zero(PEB_ADDR, PAGE_SIZE);

		// TEB fields (32-bit NT_TIB + TEB)
		this.writeU32(TEB_ADDR + 0x00, 0xffff_ffff); // ExceptionList (end of SEH chain)
		this.writeU32(TEB_ADDR + 0x04, STACK_TOP); // StackBase
		this.writeU32(TEB_ADDR + 0x08, STACK_LIMIT); // StackLimit
		this.writeU32(TEB_ADDR + 0x18, TEB_ADDR); // Self pointer (FS:[0x18])
		this.writeU32(TEB_ADDR + 0x20, pid); // ClientId.UniqueProcess
		this.writeU32(TEB_ADDR + 0x24, tid); // ClientId.UniqueThread
		this.writeU32(TEB_ADDR + 0x30, PEB_ADDR); // ProcessEnvironmentBlock (FS:[0x30])
		this.writeU32(TEB_ADDR + 0x34, 0); // LastErrorValue

		// PEB fields (32-bit)
		this.writeU32(PEB_ADDR + 0x08, imageBase >>> 0); // ImageBaseAddress
		const ldrAddr = (PEB_ADDR + 0x400) >>> 0;
		this.writeU32(PEB_ADDR + 0x0c, ldrAddr); // Ldr (PEB_LDR_DATA*)
		this.writeU32(PEB_ADDR + 0x18, this.defaultHeapHandle); // ProcessHeap
		// Initialize empty circular PEB_LDR_DATA module lists so guest PEB walkers terminate cleanly.
		this.writeU32(ldrAddr + 0x00, 0x30); // Length
		this.writeU32(ldrAddr + 0x04, 1); // Initialized = TRUE
		this.writeU32(ldrAddr + 0x0c, (ldrAddr + 0x0c) >>> 0); // InLoadOrderModuleList.Flink
		this.writeU32(ldrAddr + 0x10, (ldrAddr + 0x0c) >>> 0); // InLoadOrderModuleList.Blink
		this.writeU32(ldrAddr + 0x14, (ldrAddr + 0x14) >>> 0); // InMemoryOrderModuleList.Flink
		this.writeU32(ldrAddr + 0x18, (ldrAddr + 0x14) >>> 0); // InMemoryOrderModuleList.Blink
		this.writeU32(ldrAddr + 0x1c, (ldrAddr + 0x1c) >>> 0); // InInitializationOrderModuleList.Flink
		this.writeU32(ldrAddr + 0x20, (ldrAddr + 0x1c) >>> 0); // InInitializationOrderModuleList.Blink
	}

	initTebPeb64(imageBase: number, pid = 1200, tid = 1204): void {
		this.is64BitTeb = true;
		this.zero(TEB_ADDR, PAGE_SIZE);
		this.zero(PEB_ADDR, PAGE_SIZE);

		// TEB64 fields (NT_TIB64 + TEB64 at GS:0)
		this.writeU64(TEB_ADDR + 0x00, 0xffff_ffff_ffff_ffffn); // ExceptionList
		this.writeU64(TEB_ADDR + 0x08, BigInt(STACK_TOP >>> 0)); // StackBase
		this.writeU64(TEB_ADDR + 0x10, BigInt(STACK_LIMIT >>> 0)); // StackLimit
		this.writeU64(TEB_ADDR + 0x30, BigInt(TEB_ADDR >>> 0)); // Self pointer (GS:[0x30])
		this.writeU64(TEB_ADDR + 0x40, BigInt(pid >>> 0)); // ClientId.UniqueProcess
		this.writeU64(TEB_ADDR + 0x48, BigInt(tid >>> 0)); // ClientId.UniqueThread
		this.writeU64(TEB_ADDR + 0x58, 0n); // ThreadLocalStoragePointer (GS:[0x58])
		this.writeU64(TEB_ADDR + 0x60, BigInt(PEB_ADDR >>> 0)); // ProcessEnvironmentBlock (GS:[0x60])
		this.writeU32(TEB_ADDR + 0x68, 0); // LastErrorValue

		// PEB64 fields
		this.writeU8(PEB_ADDR + 0x02, 0); // BeingDebugged
		this.writeU64(PEB_ADDR + 0x10, BigInt(imageBase >>> 0)); // ImageBaseAddress
		const ldrAddr = (PEB_ADDR + 0x400) >>> 0;
		this.writeU64(PEB_ADDR + 0x18, BigInt(ldrAddr)); // Ldr (PEB_LDR_DATA*)
		this.writeU64(PEB_ADDR + 0x30, BigInt(this.defaultHeapHandle >>> 0)); // ProcessHeap
		// Initialize empty circular 64-bit PEB_LDR_DATA lists so guest PEB walkers terminate cleanly.
		this.writeU32(ldrAddr + 0x00, 0x58); // Length
		this.writeU32(ldrAddr + 0x04, 1); // Initialized = TRUE
		this.writeU64(ldrAddr + 0x10, BigInt((ldrAddr + 0x10) >>> 0)); // InLoadOrderModuleList.Flink
		this.writeU64(ldrAddr + 0x18, BigInt((ldrAddr + 0x10) >>> 0)); // InLoadOrderModuleList.Blink
		this.writeU64(ldrAddr + 0x20, BigInt((ldrAddr + 0x20) >>> 0)); // InMemoryOrderModuleList.Flink
		this.writeU64(ldrAddr + 0x28, BigInt((ldrAddr + 0x20) >>> 0)); // InMemoryOrderModuleList.Blink
		this.writeU64(ldrAddr + 0x30, BigInt((ldrAddr + 0x30) >>> 0)); // InInitializationOrderModuleList.Flink
		this.writeU64(ldrAddr + 0x38, BigInt((ldrAddr + 0x30) >>> 0)); // InInitializationOrderModuleList.Blink
		this.writeU32(PEB_ADDR + 0x118, 10); // OSMajorVersion
		this.writeU32(PEB_ADDR + 0x11c, 0); // OSMinorVersion
		this.writeU16(PEB_ADDR + 0x120, 22621); // OSBuildNumber (Windows 11)
	}

	setLastError(err: number): void {
		this.writeU32(TEB_ADDR + (this.is64BitTeb ? 0x68 : 0x34), err >>> 0);
	}

	getLastError(): number {
		return this.readU32(TEB_ADDR + (this.is64BitTeb ? 0x68 : 0x34));
	}

	private findContainingVirtualBlock(addr: number, size: number): VirtualAllocBlock | null {
		const exact = this.virtualBlocks.get(addr);
		if (exact && addr + size <= exact.base + exact.size) {
			return exact;
		}
		const end = addr + size;
		for (const blk of this.virtualBlocks.values()) {
			if (addr >= blk.base && end <= blk.base + blk.size) {
				return blk;
			}
		}
		return null;
	}

	private isInsideImageBlock(addr: number, size: number): boolean {
		const end = addr + size;
		for (const blk of this.imageBlocks.values()) {
			if (addr >= blk.base && end <= blk.base + blk.size) {
				return true;
			}
		}
		return false;
	}

	private commitVirtualRange(blk: VirtualAllocBlock, pageBase: number, commitSize: number, protect: number): void {
		this.ensureCapacity(pageBase + commitSize);
		const totalPages = blk.size >>> 12;
		if (!blk.committedBits) {
			blk.committedBits = new Uint32Array((totalPages + 31) >>> 5);
		}
		const bits = blk.committedBits;
		const startPage = (pageBase - blk.base) >>> 12;
		const pageCount = commitSize >>> 12;
		// Only zero pages transitioning from reserved/decommitted to committed so live committed data is preserved.
		for (let i = 0; i < pageCount; i++) {
			const p = startPage + i;
			const word = p >>> 5;
			const mask = 1 << (p & 31);
			if ((bits[word] & mask) === 0) {
				this.zero((blk.base + (p << 12)) >>> 0, PAGE_SIZE);
				bits[word] |= mask;
			}
		}
		blk.protect = protect;
		blk.state = MEM_COMMIT;
	}

	private decommitVirtualRange(blk: VirtualAllocBlock, pageBase: number, decommitSize: number): void {
		const bits = blk.committedBits;
		if (!bits) {
			blk.state = MEM_RESERVE;
			return;
		}
		const startPage = (pageBase - blk.base) >>> 12;
		const pageCount = decommitSize >>> 12;
		for (let i = 0; i < pageCount; i++) {
			const p = startPage + i;
			bits[p >>> 5] &= ~(1 << (p & 31));
		}
		let anyCommitted = false;
		for (let i = 0; i < bits.length; i++) {
			if (bits[i] !== 0) {
				anyCommitted = true;
				break;
			}
		}
		if (!anyCommitted) {
			blk.state = MEM_RESERVE;
		}
	}

	// bytes a fresh VirtualAlloc(NULL, ...) can still get above the allocation cursor. Guest
	// addresses are offsets into one linear memory of maxBytes, so this, not the 2 GB user space
	// of real Windows, is what GlobalMemoryStatus has to report: Visual FoxPro sizes its first
	// reservation from dwAvailVirtual and quits with "Insufficient Memory" when every try fails.
	availableVirtualBytes(): number {
		return Math.max(0, this.maxBytes - alignUp(this.virtualCursor, ALLOC_GRANULARITY));
	}

	getVirtualBlock(addr: number): VirtualAllocBlock | undefined {
		const u = addr >>> 0;
		return this.findContainingVirtualBlock(u, 1) ?? undefined;
	}

	isExecutableAddress(addr: number): boolean {
		const u = addr >>> 0;
		if (u < PAGE_SIZE) return false;
		if (!this.isMapped(u, 1)) return false;
		const blk = this.findContainingVirtualBlock(u, 1);
		if (blk && (blk.protect & 0xf0) === 0) return false;
		return true;
	}

	/**
	 * Update protection on every virtualBlocks entry overlapping [addr, addr + size).
	 * Refuses any range touching page 0 (addr < PAGE_SIZE) by returning false without
	 * mutating any block. Preserves every block's base and size.
	 */
	virtualProtect(addr: number, size: number, newProtect: number): VirtualProtectResult | false {
		const reqStart = addr >>> 0;
		if (reqStart < PAGE_SIZE) return false;
		const reqLen = Math.max(1, size >>> 0);
		const reqEnd = reqStart + reqLen;
		const nextProtect = newProtect >>> 0;

		const overlapping: VirtualAllocBlock[] = [];
		for (const blk of this.virtualBlocks.values()) {
			const blkEnd = blk.base + blk.size;
			if (blk.base < reqEnd && blkEnd > reqStart) {
				if (blk.base < PAGE_SIZE) return false;
				overlapping.push(blk);
			}
		}
		if (overlapping.length === 0 && !this.isMapped(reqStart, 1)) {
			return false;
		}
		overlapping.sort((a, b) => a.base - b.base);
		const oldProtects: VirtualProtectBlockChange[] = [];
		for (const blk of overlapping) {
			oldProtects.push({
				base: blk.base,
				size: blk.size,
				oldProtect: blk.protect,
			});
			blk.protect = nextProtect;
		}
		return {
			oldProtect: oldProtects.length > 0 ? oldProtects[0].oldProtect : PAGE_READWRITE,
			oldProtects,
		};
	}

	virtualAlloc(preferredAddr: number, size: number, allocType = MEM_COMMIT | MEM_RESERVE, protect = PAGE_READWRITE): number {
		const reqAddr = preferredAddr >>> 0;
		const reqSize = Math.max(1, size >>> 0);
		const hasReserve = (allocType & MEM_RESERVE) !== 0;
		const hasCommit = (allocType & MEM_COMMIT) !== 0;

		if (!hasReserve && !hasCommit) {
			if (reqAddr === 0) return 0;
			const pageBase = reqAddr & ~(PAGE_SIZE - 1);
			const span = alignUp((reqAddr - pageBase) + reqSize, PAGE_SIZE);
			if (this.findContainingVirtualBlock(pageBase, span) || this.isInsideImageBlock(pageBase, span)) {
				return pageBase;
			}
			return 0;
		}

		// Commit-only on a specific address must commit pages within an existing reservation.
		if (hasCommit && !hasReserve && reqAddr !== 0) {
			const pageBase = reqAddr & ~(PAGE_SIZE - 1);
			const commitSize = alignUp((reqAddr - pageBase) + reqSize, PAGE_SIZE);
			const blk = this.findContainingVirtualBlock(pageBase, commitSize);
			if (blk) {
				this.commitVirtualRange(blk, pageBase, commitSize, protect);
				return pageBase;
			}
			if (this.isInsideImageBlock(pageBase, commitSize)) {
				this.ensureCapacity(pageBase + commitSize);
				return pageBase;
			}
			return 0;
		}

		const alignedSize = alignUp(reqSize, PAGE_SIZE);
		// PartitionAlloc expects 2 MiB alignment for superpages (>= 2 MiB) and 64 KiB granularity otherwise.
		const wantSuperPage =
			alignedSize >= SUPER_PAGE_ALIGNMENT &&
			(reqAddr === 0 || (reqAddr & (SUPER_PAGE_ALIGNMENT - 1)) === 0);
		const alignment = wantSuperPage ? SUPER_PAGE_ALIGNMENT : ALLOC_GRANULARITY;

		let base: number;
		let allocSize: number;

		if (reqAddr !== 0) {
			const alignedPref = reqAddr & ~(ALLOC_GRANULARITY - 1);
			const spanSize = alignUp((reqAddr - alignedPref) + reqSize, PAGE_SIZE);
			const reservedSpan = alignUp(spanSize, ALLOC_GRANULARITY);
			if (
				alignedPref >= ALLOC_GRANULARITY &&
				alignedPref + spanSize <= this.maxBytes &&
				!this.overlapsVirtual(alignedPref, reservedSpan)
			) {
				base = alignedPref;
				allocSize = spanSize;
			} else {
				return 0;
			}
		} else {
			base = this.findFreeVirtualRange(alignedSize, alignment);
			allocSize = alignedSize;
		}

		if (base === 0) return 0;
		const totalPages = allocSize >>> 12;
		const committedBits = new Uint32Array((totalPages + 31) >>> 5);
		const blk: VirtualAllocBlock = {
			base,
			size: allocSize,
			protect,
			state: hasCommit ? MEM_COMMIT : MEM_RESERVE,
			committedBits,
		};

		if (hasCommit) {
			this.ensureCapacity(base + allocSize);
			this.zero(base, allocSize);
			const fullWords = totalPages >>> 5;
			for (let i = 0; i < fullWords; i++) {
				committedBits[i] = 0xffff_ffff;
			}
			const remBits = totalPages & 31;
			if (remBits > 0) {
				committedBits[fullWords] = ((1 << remBits) - 1) >>> 0;
			}
		}

		this.virtualBlocks.set(base, blk);
		if (reqAddr === 0) {
			const nextCursor = alignUp(base + allocSize, ALLOC_GRANULARITY);
			if (nextCursor > this.virtualCursor) {
				this.virtualCursor = nextCursor;
			}
		}
		return base;
	}

	virtualFree(addr: number, size = 0, freeType = MEM_RELEASE): boolean {
		const reqAddr = addr >>> 0;
		if (reqAddr < PAGE_SIZE) return false;
		if ((freeType & MEM_DECOMMIT) !== 0) {
			const pageBase = reqAddr & ~(PAGE_SIZE - 1);
			const blk = this.findContainingVirtualBlock(pageBase, PAGE_SIZE);
			if (!blk) return false;
			const reqSize = size >>> 0;
			const decommitSize =
				reqSize === 0 && pageBase === blk.base
					? blk.size
					: Math.min(alignUp((reqAddr - pageBase) + Math.max(1, reqSize), PAGE_SIZE), blk.base + blk.size - pageBase);
			this.decommitVirtualRange(blk, pageBase, decommitSize);
			return true;
		}
		const granBase = reqAddr & ~(ALLOC_GRANULARITY - 1);
		if (this.virtualBlocks.delete(granBase)) return true;
		const pageBase = reqAddr & ~(PAGE_SIZE - 1);
		return this.virtualBlocks.delete(pageBase);
	}

	private overlapsVirtual(base: number, size: number): boolean {
		const end = base + size;
		for (const blk of this.virtualBlocks.values()) {
			const blkEnd = alignUp(blk.base + blk.size, ALLOC_GRANULARITY);
			if (base < blkEnd && end > blk.base) {
				return true;
			}
		}
		for (const blk of this.imageBlocks.values()) {
			const blkEnd = alignUp(blk.base + blk.size, ALLOC_GRANULARITY);
			if (base < blkEnd && end > blk.base) {
				return true;
			}
		}
		return false;
	}

	reserveImageRange(base: number, size: number): boolean {
		const alignedBase = (base >>> 0) & ~(IMAGE_ALLOC_ALIGNMENT - 1);
		const alignedSize = alignUp(Math.max(1, size >>> 0), IMAGE_ALLOC_ALIGNMENT);
		if (alignedBase + alignedSize > this.maxBytes) return false;
		if (this.overlapsVirtual(alignedBase, alignedSize)) return false;
		this.imageBlocks.set(alignedBase, { base: alignedBase, size: alignedSize, protect: PAGE_READWRITE });
		return true;
	}

	allocateImageBase(size: number, preferredBase = 0): number {
		const alignedSize = alignUp(Math.max(1, size >>> 0), IMAGE_ALLOC_ALIGNMENT);

		if (preferredBase !== 0) {
			const alignedPref = (preferredBase >>> 0) & ~(IMAGE_ALLOC_ALIGNMENT - 1);
			if (
				alignedPref >= PAGE_SIZE &&
				alignedPref + alignedSize <= this.maxBytes &&
				!this.overlapsVirtual(alignedPref, alignedSize)
			) {
				this.ensureCapacity(alignedPref + alignedSize);
				this.zero(alignedPref, alignedSize);
				this.imageBlocks.set(alignedPref, { base: alignedPref, size: alignedSize, protect: PAGE_READWRITE });
				return alignedPref;
			}
		}

		let candidate = alignUp(this.imageCursor, IMAGE_ALLOC_ALIGNMENT);
		while (candidate + alignedSize <= this.maxBytes) {
			if (!this.overlapsVirtual(candidate, alignedSize)) {
				this.ensureCapacity(candidate + alignedSize);
				this.zero(candidate, alignedSize);
				this.imageBlocks.set(candidate, { base: candidate, size: alignedSize, protect: PAGE_READWRITE });
				this.imageCursor = alignUp(candidate + alignedSize, IMAGE_ALLOC_ALIGNMENT);
				return candidate;
			}
			candidate = alignUp(candidate + IMAGE_ALLOC_ALIGNMENT, IMAGE_ALLOC_ALIGNMENT);
		}

		// Fallback for smaller GuestMemory instances where maxBytes < IMAGE_ALLOC_BASE.
		candidate = alignUp(DYNAMIC_ALLOC_BASE, IMAGE_ALLOC_ALIGNMENT);
		while (candidate + alignedSize <= this.maxBytes) {
			if (!this.overlapsVirtual(candidate, alignedSize)) {
				this.ensureCapacity(candidate + alignedSize);
				this.zero(candidate, alignedSize);
				this.imageBlocks.set(candidate, { base: candidate, size: alignedSize, protect: PAGE_READWRITE });
				return candidate;
			}
			candidate = alignUp(candidate + IMAGE_ALLOC_ALIGNMENT, IMAGE_ALLOC_ALIGNMENT);
		}

		throw new GuestMemoryError(
			`Unable to allocate PE image range of ${alignedSize} bytes (max ${this.maxBytes})`,
			candidate,
		);
	}

	private findFreeVirtualRange(alignedSize: number, alignment = ALLOC_GRANULARITY): number {
		const reservedSpan = alignUp(alignedSize, ALLOC_GRANULARITY);
		let candidate = alignUp(this.virtualCursor, alignment);
		if (candidate + alignedSize <= this.maxBytes && !this.overlapsVirtual(candidate, reservedSpan)) {
			return candidate;
		}
		// Linear scan from DYNAMIC_ALLOC_BASE for freed gaps.
		candidate = alignUp(DYNAMIC_ALLOC_BASE, alignment);
		while (candidate + alignedSize <= this.maxBytes) {
			let conflictEnd = 0;
			for (const blk of this.virtualBlocks.values()) {
				const blkEnd = alignUp(blk.base + blk.size, ALLOC_GRANULARITY);
				if (candidate < blkEnd && candidate + reservedSpan > blk.base) {
					conflictEnd = blkEnd;
					break;
				}
			}
			if (conflictEnd === 0) {
				for (const blk of this.imageBlocks.values()) {
					const blkEnd = alignUp(blk.base + blk.size, ALLOC_GRANULARITY);
					if (candidate < blkEnd && candidate + reservedSpan > blk.base) {
						conflictEnd = blkEnd;
						break;
					}
				}
			}
			if (conflictEnd === 0) return candidate;
			candidate = alignUp(conflictEnd, alignment);
		}
		return 0;
	}

	private removeLargeFreeBlock(blk: HeapBlock): void {
		this.freeLargeEndMap.delete((blk.addr + blk.size) >>> 0);
		const idx = this.freeLargeHeapBlocks.indexOf(blk);
		if (idx >= 0) {
			const last = this.freeLargeHeapBlocks.pop()!;
			if (idx < this.freeLargeHeapBlocks.length) {
				this.freeLargeHeapBlocks[idx] = last;
			}
		}
	}

	private bumpHeapBlock(allocSize: number, bucket: number, zeroInit: boolean): number {
		if (this.heapCursor === 0 || this.heapCursor + allocSize > this.heapLimit) {
			const chunkSize = alignUp(Math.max(allocSize, 256 * 1024), PAGE_SIZE);
			const base = this.virtualAlloc(0, chunkSize);
			if (base === 0) return 0;
			this.heapCursor = base;
			this.heapLimit = base + chunkSize;
		}

		const addr = this.heapCursor;
		this.heapCursor += allocSize;
		const blk: HeapBlock = { addr, size: allocSize, bucket, free: false };
		this.heapBlocks.set(addr, blk);
		if (zeroInit) this.zero(addr, allocSize);
		return addr;
	}

	heapAlloc(size: number, zeroInit = false): number {
		const reqSize = Math.max(1, size >>> 0);
		const bucket = heapBucketForSize(reqSize);

		// O(1) segregated size-class fast path for small blocks (<= 4096 bytes)
		if (bucket >= 0) {
			const allocSize = HEAP_SIZE_CLASSES[bucket];
			const freeBucket = this.freeHeapBuckets[bucket];
			if (freeBucket.length > 0) {
				const blk = freeBucket.pop()!;
				blk.free = false;
				if (zeroInit) this.zero(blk.addr, allocSize);
				return blk.addr;
			}
			return this.bumpHeapBlock(allocSize, bucket, zeroInit);
		}

		// Large block path (> 4096 bytes) with first-fit reuse and remainder splitting.
		// Keep 16-byte alignment (Windows x64 MEMORY_ALLOCATION_ALIGNMENT) so subsequent
		// bump allocations stay 16-byte aligned for SSE movdqa/movaps accesses.
		const alignedSize = alignUp(reqSize, 16);
		for (let i = 0; i < this.freeLargeHeapBlocks.length; i++) {
			const blk = this.freeLargeHeapBlocks[i];
			if (blk.size >= alignedSize) {
				this.freeLargeEndMap.delete((blk.addr + blk.size) >>> 0);
				const last = this.freeLargeHeapBlocks.pop()!;
				if (i < this.freeLargeHeapBlocks.length) {
					this.freeLargeHeapBlocks[i] = last;
				}
				const remainder = blk.size - alignedSize;
				if (remainder > HEAP_MAX_SMALL_SIZE) {
					const remBlk: HeapBlock = {
						addr: (blk.addr + alignedSize) >>> 0,
						size: remainder,
						bucket: -1,
						free: true,
					};
					blk.size = alignedSize;
					this.heapBlocks.set(remBlk.addr, remBlk);
					this.freeLargeHeapBlocks.push(remBlk);
					this.freeLargeEndMap.set((remBlk.addr + remBlk.size) >>> 0, remBlk);
				}
				blk.free = false;
				if (zeroInit) this.zero(blk.addr, blk.size);
				return blk.addr;
			}
		}

		return this.bumpHeapBlock(alignedSize, -1, zeroInit);
	}

	heapFree(addr: number): boolean {
		const u = addr >>> 0;
		if (u === 0) return true;
		const blk = this.heapBlocks.get(u);
		if (!blk || blk.free) return false;
		blk.free = true;

		// O(1) push back into segregated size-class bucket
		if (blk.bucket >= 0) {
			this.freeHeapBuckets[blk.bucket].push(blk);
			return true;
		}

		// Large block free with O(1) forward and backward coalescing
		const nextBlk = this.heapBlocks.get((blk.addr + blk.size) >>> 0);
		if (nextBlk && nextBlk.free && nextBlk.bucket === -1) {
			this.removeLargeFreeBlock(nextBlk);
			this.heapBlocks.delete(nextBlk.addr);
			blk.size += nextBlk.size;
		}

		const prevBlk = this.freeLargeEndMap.get(blk.addr);
		if (prevBlk && prevBlk.free && prevBlk.bucket === -1) {
			this.freeLargeEndMap.delete((prevBlk.addr + prevBlk.size) >>> 0);
			this.heapBlocks.delete(blk.addr);
			prevBlk.size += blk.size;
			this.freeLargeEndMap.set((prevBlk.addr + prevBlk.size) >>> 0, prevBlk);
			return true;
		}

		this.freeLargeHeapBlocks.push(blk);
		this.freeLargeEndMap.set((blk.addr + blk.size) >>> 0, blk);
		return true;
	}

	heapSize(addr: number): number {
		const blk = this.heapBlocks.get(addr >>> 0);
		return blk && !blk.free ? blk.size : 0;
	}

	heapRealloc(addr: number, newSize: number, zeroInit = false): number {
		const u = addr >>> 0;
		const req = newSize >>> 0;
		if (u === 0) {
			return this.heapAlloc(Math.max(1, req), zeroInit);
		}
		if (req === 0) {
			this.heapFree(u);
			return 0;
		}
		const blk = this.heapBlocks.get(u);
		if (!blk || blk.free) {
			return this.heapAlloc(req, zeroInit);
		}
		if (req <= blk.size) {
			return u;
		}
		const next = this.heapAlloc(req, zeroInit);
		if (next === 0) return 0;
		this.copyBlock(next, u, blk.size);
		this.heapFree(u);
		return next;
	}

	isHleThunk(addr: number): boolean {
		return isHleThunkAddress(addr);
	}
}
