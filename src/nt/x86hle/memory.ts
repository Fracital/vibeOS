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

export const MEM_COMMIT = 0x0000_1000;
export const MEM_RESERVE = 0x0000_2000;
export const MEM_RELEASE = 0x0000_8000;
export const PAGE_READWRITE = 0x04;

export interface VirtualAllocBlock {
	base: number;
	size: number;
	protect: number;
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
	return (value + mask) & ~mask;
}

export function isHleThunkAddress(addr: number): boolean {
	const u = addr >>> 0;
	return u >= HLE_THUNK_BASE && u < HLE_THUNK_LIMIT;
}

export interface GuestMemoryOptions {
	shared?: boolean;
	wasmMemory?: WebAssembly.Memory;
}

export class GuestMemory {
	readonly wasmMemory: WebAssembly.Memory;
	readonly isShared: boolean;
	readonly maxBytes: number;
	u8: Uint8Array;
	u32: Uint32Array;
	view: DataView;

	private stringCursor = KERNEL_STRINGS_BASE;
	private virtualCursor = DYNAMIC_ALLOC_BASE;
	private imageCursor = IMAGE_ALLOC_BASE;
	private readonly virtualBlocks = new Map<number, VirtualAllocBlock>();
	private readonly imageBlocks = new Map<number, VirtualAllocBlock>();
	private readonly heapBlocks = new Map<number, HeapBlock>();
	private readonly freeHeapBuckets: HeapBlock[][] = HEAP_SIZE_CLASSES.map(() => []);
	private readonly freeLargeHeapBlocks: HeapBlock[] = [];
	private readonly freeLargeEndMap = new Map<number, HeapBlock>();
	private heapCursor = 0;
	private heapLimit = 0;
	readonly defaultHeapHandle = 0x0001_0000;

	constructor(initialMb = 16, maxMb = 512, options: GuestMemoryOptions = {}) {
		const initialPages = Math.max(256, Math.ceil((initialMb * 1024 * 1024) / WASM_PAGE_SIZE));
		const maximumPages = Math.max(initialPages, Math.ceil((maxMb * 1024 * 1024) / WASM_PAGE_SIZE));
		this.maxBytes = maximumPages * WASM_PAGE_SIZE;
		if (options.wasmMemory) {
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
		this.u8 = new Uint8Array(this.wasmMemory.buffer);
		this.u32 = new Uint32Array(this.wasmMemory.buffer);
		this.view = new DataView(this.wasmMemory.buffer);
		this.initKUserSharedData();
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
		return this.u8.byteLength;
	}

	private refreshViews(): void {
		if (this.u8.buffer !== this.wasmMemory.buffer || this.u8.byteLength !== this.wasmMemory.buffer.byteLength) {
			this.u8 = new Uint8Array(this.wasmMemory.buffer);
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
		const neededPages = Math.ceil((target - this.byteLength) / WASM_PAGE_SIZE);
		this.wasmMemory.grow(neededPages);
		this.refreshViews();
	}

	private checkBounds(addr: number, size: number): number {
		const u = addr >>> 0;
		if (u >= KUSER_SHARED_DATA_VA && u + size <= KUSER_SHARED_DATA_VA + PAGE_SIZE) {
			return KUSER_SHARED_DATA_PHYS + (u - KUSER_SHARED_DATA_VA);
		}
		if (u + size > this.u8.byteLength) {
			throw new GuestMemoryError(`Out-of-bounds memory access (size=${size}, limit=0x${this.u8.byteLength.toString(16)})`, u);
		}
		return u;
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
		return this.view.getUint16(u, true);
	}

	readI16(addr: number): number {
		const u = this.checkBounds(addr, 2);
		return this.view.getInt16(u, true);
	}

	readU32(addr: number): number {
		const u = addr >>> 0;
		if (u + 4 <= this.u8.byteLength) {
			return (u & 3) === 0 ? (this.u32[u >>> 2] >>> 0) : this.view.getUint32(u, true);
		}
		const mapped = this.checkBounds(u, 4);
		return (mapped & 3) === 0 ? (this.u32[mapped >>> 2] >>> 0) : this.view.getUint32(mapped, true);
	}

	readI32(addr: number): number {
		const u = addr >>> 0;
		if (u + 4 <= this.u8.byteLength) {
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
		this.view.setUint16(u, value & 0xffff, true);
	}

	writeU32(addr: number, value: number): void {
		const u = addr >>> 0;
		if (u + 4 <= this.u8.byteLength) {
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
	}

	zero(addr: number, length: number): void {
		if (length <= 0) return;
		const u = this.checkBounds(addr, length);
		this.u8.fill(0, u, u + length);
	}

	readCString(addr: number, maxLen = 4096): string {
		const u = addr >>> 0;
		if (u === 0 || u >= this.u8.byteLength) return '';
		const limit = Math.min(this.u8.byteLength, u + maxLen);
		let end = u;
		while (end < limit && this.u8[end] !== 0) end++;
		let out = '';
		for (let i = u; i < end; i++) {
			out += String.fromCharCode(this.u8[i]);
		}
		return out;
	}

	writeCString(addr: number, text: string, maxBytes?: number): number {
		const limit = maxBytes !== undefined ? Math.max(0, maxBytes - 1) : text.length;
		const len = Math.min(text.length, limit);
		const u = this.checkBounds(addr, len + 1);
		for (let i = 0; i < len; i++) {
			this.u8[u + i] = text.charCodeAt(i) & 0xff;
		}
		this.u8[u + len] = 0;
		return len;
	}

	readWString(addr: number, maxChars = 4096): string {
		const u = addr >>> 0;
		if (u === 0 || u + 2 > this.u8.byteLength) return '';
		let out = '';
		for (let i = 0; i < maxChars; i++) {
			const off = u + i * 2;
			if (off + 2 > this.u8.byteLength) break;
			const ch = this.view.getUint16(off, true);
			if (ch === 0) break;
			out += String.fromCharCode(ch);
		}
		return out;
	}

	writeWString(addr: number, text: string, maxChars?: number): number {
		const limit = maxChars !== undefined ? Math.max(0, maxChars - 1) : text.length;
		const len = Math.min(text.length, limit);
		const u = this.checkBounds(addr, (len + 1) * 2);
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
		this.writeU32(PEB_ADDR + 0x18, this.defaultHeapHandle); // ProcessHeap
	}

	setLastError(err: number): void {
		this.writeU32(TEB_ADDR + 0x34, err >>> 0);
	}

	getLastError(): number {
		return this.readU32(TEB_ADDR + 0x34);
	}

	virtualAlloc(preferredAddr: number, size: number, _allocType = MEM_COMMIT | MEM_RESERVE, protect = PAGE_READWRITE): number {
		const alignedSize = alignUp(Math.max(1, size >>> 0), PAGE_SIZE);
		let base: number;

		if (preferredAddr !== 0) {
			const alignedPref = (preferredAddr >>> 0) & ~(PAGE_SIZE - 1);
			const overlaps = this.overlapsVirtual(alignedPref, alignedSize);
			if (!overlaps && alignedPref >= PAGE_SIZE && alignedPref + alignedSize <= this.maxBytes) {
				base = alignedPref;
			} else {
				base = this.findFreeVirtualRange(alignedSize);
			}
		} else {
			base = this.findFreeVirtualRange(alignedSize);
		}

		if (base === 0) return 0;
		this.ensureCapacity(base + alignedSize);
		this.zero(base, alignedSize);
		this.virtualBlocks.set(base, { base, size: alignedSize, protect });
		if (base + alignedSize > this.virtualCursor) {
			this.virtualCursor = base + alignedSize;
		}
		return base;
	}

	virtualFree(addr: number, _size = 0, _freeType = MEM_RELEASE): boolean {
		const base = (addr >>> 0) & ~(PAGE_SIZE - 1);
		return this.virtualBlocks.delete(base);
	}

	private overlapsVirtual(base: number, size: number): boolean {
		const end = base + size;
		for (const blk of this.virtualBlocks.values()) {
			if (base < blk.base + blk.size && end > blk.base) {
				return true;
			}
		}
		for (const blk of this.imageBlocks.values()) {
			if (base < blk.base + blk.size && end > blk.base) {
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

	private findFreeVirtualRange(alignedSize: number): number {
		let candidate = alignUp(this.virtualCursor, PAGE_SIZE);
		if (candidate + alignedSize <= this.maxBytes && !this.overlapsVirtual(candidate, alignedSize)) {
			return candidate;
		}
		// Linear scan from DYNAMIC_ALLOC_BASE for freed gaps.
		candidate = DYNAMIC_ALLOC_BASE;
		while (candidate + alignedSize <= this.maxBytes) {
			let conflict: VirtualAllocBlock | null = null;
			for (const blk of this.virtualBlocks.values()) {
				if (candidate < blk.base + blk.size && candidate + alignedSize > blk.base) {
					conflict = blk;
					break;
				}
			}
			if (!conflict) return candidate;
			candidate = alignUp(conflict.base + conflict.size, PAGE_SIZE);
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

		// Large block path (> 4096 bytes) with first-fit reuse and remainder splitting
		const alignedSize = alignUp(reqSize, 8);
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

	isHleThunk(addr: number): boolean {
		return isHleThunkAddress(addr);
	}
}
