// vibeDOS real-mode 1 MiB + HMA memory, DOSBox-style HRT callback ROM, and PC I/O port bus.

import { MAX_UNACCEL_MOUSE_STEP, SubpixelDeltaAccumulator, splitMouseDelta } from './mouseSync';

export const CONVENTIONAL_END = 0xA0000;
export const VRAM_START = 0xA0000;
export const VRAM_END = 0xC0000;
export const BIOS_ROM_SEG = 0xF000;
export const CALLBACK_BASE_OFF = 0x1000;
export const CALLBACK_STRIDE = 8;
export const TOTAL_RAM_SIZE = 0x110000; // 1 MiB + 64 KiB HMA (minimum real-mode size)
export const DEFAULT_MEMORY_MB = 16;
export const MAX_MEMORY_MB = 3584; // Max 32-bit low RAM below the 0xE0000000 PCI MMIO hole

// BIOS Data Area (0x0040:0x0000 -> physical 0x0400)
export const BDA_BASE = 0x0400;
export const BDA_EBDA_SEG = 0x040E;
export const BDA_EQUIPMENT = 0x0410;
export const BDA_MEM_KB = 0x0413;
export const EBDA_SEG = 0x9FC0;
export const EBDA_PHYS = 0x9FC00;
export const EBDA_SIZE_KB = 1;
export const BDA_KBD_SHIFT1 = 0x0417;
export const BDA_KBD_SHIFT2 = 0x0418;
export const BDA_KBD_HEAD = 0x041A;
export const BDA_KBD_TAIL = 0x041C;
export const BDA_KBD_BUF_START = 0x041E;
export const BDA_KBD_BUF_END = 0x043E;
export const BDA_VIDEO_MODE = 0x0449;
export const BDA_VIDEO_COLS = 0x044A;
export const BDA_VIDEO_PAGE_SIZE = 0x044C;
export const BDA_VIDEO_PAGE_OFF = 0x044E;
export const BDA_CURSOR_POS = 0x0450; // 8 pages x 2 bytes (col, row)
export const BDA_CURSOR_SHAPE = 0x0460; // end line, start line
export const BDA_ACTIVE_PAGE = 0x0462;
export const BDA_CRTC_PORT = 0x0463;
export const BDA_TIMER_TICKS = 0x046C; // 32-bit tick counter (18.2 Hz)
export const BDA_TIMER_MIDNIGHT = 0x0470;
export const BDA_HD_COUNT = 0x0475; // Number of fixed hard disk drives (0x80..0x8F)
export const BDA_KBD_BUF_PTR_START = 0x0480;
export const BDA_KBD_BUF_PTR_END = 0x0482;
export const BDA_VIDEO_ROWS_MINUS1 = 0x0484;
export const BDA_VIDEO_CHAR_HEIGHT = 0x0485;
export const BDA_KBD_FLAGS3 = 0x0496; // Bit 4 (0x10) = 101/102-key enhanced keyboard installed

export interface VideoMemoryDevice {
	readMem(physAddr: number): number;
	writeMem(physAddr: number, value: number): void;
	in8(port: number): number;
	out8(port: number, value: number): void;
}

export interface MmioHandler {
	read8(offset: number): number;
	write8(offset: number, value: number): void;
	read16?(offset: number): number;
	write16?(offset: number, value: number): void;
	read32?(offset: number): number;
	write32?(offset: number, value: number): void;
}

export interface IoPortHandler {
	in8?(port: number): number;
	out8?(port: number, value: number): void;
	in16?(port: number): number;
	out16?(port: number, value: number): void;
	in32?(port: number): number;
	out32?(port: number, value: number): void;
}

export interface VmportCpuContext {
	eax: number;
	ebx: number;
	ecx: number;
	edx: number;
	esi: number;
	edi: number;
}

interface MmioRegion {
	base: number;
	end: number;
	handler: MmioHandler;
}

interface IoPortRange {
	start: number;
	end: number;
	handler: IoPortHandler;
}

interface KbdQueueEntry {
	byte: number;
	isAux: boolean;
}

export interface CpuCallbackContext {
	setInterruptCarry(cf: boolean): void;
	setInterruptZero(zf: boolean): void;
}

export type CallbackHandler<TCpu = unknown> = (cpu: TCpu) => void;

export class Pic8259 {
	imr = 0x00; // Interrupt Mask Register (0 = unmasked)
	irr = 0x00; // Interrupt Request Register
	isr = 0x00; // In-Service Register
	vectorBase: number;
	private icwStep = 0;
	private icw4Needed = false;
	private readIsr = false;

	constructor(vectorBase: number) {
		this.vectorBase = vectorBase;
	}

	raiseIrq(irq: number): void {
		if (irq < 0 || irq > 7) return;
		this.irr |= 1 << irq;
	}

	lowerIrq(irq: number): void {
		if (irq < 0 || irq > 7) return;
		this.irr &= ~(1 << irq);
	}

	hasPending(): boolean {
		const pending = this.irr & ~this.imr & 0xFF;
		if (pending === 0) return false;
		if (this.isr === 0) return true;
		return (pending & -pending) < (this.isr & -this.isr);
	}

	getPendingVector(): number {
		const pending = this.irr & ~this.imr;
		if (pending === 0) return -1;
		for (let i = 0; i < 8; i++) {
			const bit = 1 << i;
			if (this.isr & bit) {
				// Higher or equal priority IRQ is still in service.
				return -1;
			}
			if (pending & bit) {
				this.irr &= ~bit;
				this.isr |= bit;
				return (this.vectorBase + i) & 0xFF;
			}
		}
		return -1;
	}

	writeCommand(val: number): void {
		val &= 0xFF;
		if (val & 0x10) {
			// ICW1
			this.icwStep = 1;
			this.icw4Needed = (val & 0x01) !== 0;
			this.imr = 0;
			this.isr = 0;
			return;
		}
		if ((val & 0x18) === 0x00) {
			// OCW2
			const eoiType = (val >> 5) & 0x07;
			if (eoiType === 1) {
				// Non-specific EOI: clear highest-priority set bit in ISR.
				for (let i = 0; i < 8; i++) {
					if (this.isr & (1 << i)) {
						this.isr &= ~(1 << i);
						break;
					}
				}
			} else if (eoiType === 3) {
				// Specific EOI
				this.isr &= ~(1 << (val & 0x07));
			}
			return;
		}
		if ((val & 0x18) === 0x08) {
			// OCW3
			if (val & 0x02) {
				this.readIsr = (val & 0x01) !== 0;
			}
		}
	}

	writeData(val: number): void {
		val &= 0xFF;
		if (this.icwStep === 1) {
			this.vectorBase = val & 0xF8;
			this.icwStep = 2;
		} else if (this.icwStep === 2) {
			this.icwStep = this.icw4Needed ? 3 : 0;
		} else if (this.icwStep === 3) {
			this.icwStep = 0;
		} else {
			this.imr = val;
		}
	}

	readCommand(): number {
		return this.readIsr ? this.isr : this.irr;
	}

	readData(): number {
		return this.imr;
	}

	exportState(): {
		imr: number;
		irr: number;
		isr: number;
		vectorBase: number;
		icwStep: number;
		icw4Needed: boolean;
		readIsr: boolean;
	} {
		return {
			imr: this.imr & 0xFF,
			irr: this.irr & 0xFF,
			isr: this.isr & 0xFF,
			vectorBase: this.vectorBase & 0xFF,
			icwStep: this.icwStep,
			icw4Needed: this.icw4Needed,
			readIsr: this.readIsr,
		};
	}

	importState(state: {
		imr: number;
		irr: number;
		isr: number;
		vectorBase: number;
		icwStep: number;
		icw4Needed: boolean;
		readIsr: boolean;
	}): void {
		this.imr = state.imr & 0xFF;
		this.irr = state.irr & 0xFF;
		this.isr = state.isr & 0xFF;
		this.vectorBase = state.vectorBase & 0xFF;
		this.icwStep = state.icwStep | 0;
		this.icw4Needed = Boolean(state.icw4Needed);
		this.readIsr = Boolean(state.readIsr);
	}
}

interface PitChannel {
	reload: number;
	count: number;
	mode: number;
	accessMode: number;
	latched: number | null;
	latchedStatus?: number | null;
	readHigh: boolean;
	writeHigh: boolean;
	outHigh?: boolean;
}

export class Pit8253 {
	readonly channels: [PitChannel, PitChannel, PitChannel];

	constructor() {
		this.channels = [
			this.makeChannel(),
			this.makeChannel(),
			this.makeChannel(),
		];
	}

	private makeChannel(): PitChannel {
		return {
			reload: 0x10000,
			count: 0xFFFF,
			mode: 3,
			accessMode: 3,
			latched: null,
			latchedStatus: null,
			readHigh: false,
			writeHigh: false,
			outHigh: true,
		};
	}

	private advanceChannel(chIdx: number, cycles: number): boolean {
		const ch = this.channels[chIdx];
		const reload = ch.reload > 0 ? ch.reload : 0x10000;
		ch.count -= cycles;
		if (ch.count <= 0) {
			if (ch.mode === 0) {
				ch.outHigh = true;
			}
			ch.count = reload + (ch.count % reload);
			if (ch.count <= 0) ch.count = reload;
			return true;
		}
		return false;
	}

	tick(cycles: number): boolean {
		this.advanceChannel(1, cycles);
		this.advanceChannel(2, cycles);
		return this.advanceChannel(0, cycles);
	}

	tickChannel2(cycles: number): void {
		this.advanceChannel(2, cycles);
	}

	isChannel2High(): boolean {
		return this.channels[2].outHigh !== false;
	}

	writeControl(val: number): void {
		const chIdx = (val >> 6) & 0x03;
		if (chIdx === 3) {
			// Intel 8254 Read-Back Command: bit 5 = 0 latches count, bit 4 = 0 latches status.
			// Windows CE 7.0/8.0 OAL sends 0xC2 (both) and reads status first, then count lo/hi.
			for (let i = 0; i < 3; i++) {
				if ((val & (2 << i)) !== 0) {
					if ((val & 0x10) === 0 && (this.channels[i].latchedStatus ?? null) === null) {
						const ch = this.channels[i];
						const nullCount = ch.writeHigh ? 0x40 : 0;
						const outBit = ch.outHigh !== false ? 0x80 : 0;
						ch.latchedStatus = outBit | nullCount | ((ch.accessMode & 3) << 4) | ((ch.mode & 7) << 1);
					}
					if ((val & 0x20) === 0 && this.channels[i].latched === null) {
						this.advanceChannel(i, 17);
						this.channels[i].latched = this.channels[i].count & 0xFFFF;
						this.channels[i].readHigh = false;
					}
				}
			}
			return;
		}
		const ch = this.channels[chIdx];
		const access = (val >> 4) & 0x03;
		if (access === 0) {
			this.advanceChannel(chIdx, 17);
			ch.latched = ch.count & 0xFFFF;
			ch.readHigh = false;
			return;
		}
		ch.accessMode = access;
		ch.mode = (val >> 1) & 0x07;
		ch.latched = null;
		ch.latchedStatus = null;
		ch.readHigh = false;
		ch.writeHigh = false;
		ch.outHigh = ch.mode !== 0;
	}

	writeChannel(chIdx: number, val: number): void {
		const ch = this.channels[chIdx];
		val &= 0xFF;
		if (ch.accessMode === 1) {
			ch.reload = (ch.reload & 0xFF00) | val;
			ch.count = ch.reload === 0 ? 0x10000 : ch.reload;
			ch.outHigh = ch.mode !== 0;
		} else if (ch.accessMode === 2) {
			ch.reload = (ch.reload & 0x00FF) | (val << 8);
			ch.count = ch.reload === 0 ? 0x10000 : ch.reload;
			ch.outHigh = ch.mode !== 0;
		} else {
			if (!ch.writeHigh) {
				ch.reload = (ch.reload & 0xFF00) | val;
				ch.writeHigh = true;
			} else {
				ch.reload = (ch.reload & 0x00FF) | (val << 8);
				ch.count = ch.reload === 0 ? 0x10000 : ch.reload;
				ch.writeHigh = false;
				ch.outHigh = ch.mode !== 0;
			}
		}
	}

	readChannel(chIdx: number): number {
		const ch = this.channels[chIdx];
		if (ch.latchedStatus !== null && ch.latchedStatus !== undefined) {
			const st = ch.latchedStatus;
			ch.latchedStatus = null;
			return st;
		}
		if (ch.latched === null && !ch.readHigh) {
			this.advanceChannel(chIdx, 17);
		}
		const val = ch.latched !== null ? ch.latched : (ch.count & 0xFFFF);
		if (ch.accessMode === 1) {
			ch.latched = null;
			return val & 0xFF;
		}
		if (ch.accessMode === 2) {
			ch.latched = null;
			return (val >> 8) & 0xFF;
		}
		if (!ch.readHigh) {
			ch.readHigh = true;
			return val & 0xFF;
		}
		ch.readHigh = false;
		ch.latched = null;
		return (val >> 8) & 0xFF;
	}

	exportState(): { channels: PitChannel[] } {
		return {
			channels: this.channels.map((ch) => ({ ...ch })),
		};
	}

	importState(state: { channels: PitChannel[] }): void {
		for (let i = 0; i < 3; i++) {
			const src = state.channels[i];
			if (!src) continue;
			const dst = this.channels[i];
			dst.reload = src.reload;
			dst.count = src.count;
			dst.mode = src.mode;
			dst.accessMode = src.accessMode;
			dst.latched = src.latched;
			dst.readHigh = Boolean(src.readHigh);
			dst.writeHigh = Boolean(src.writeHigh);
			dst.outHigh = src.outHigh !== undefined ? Boolean(src.outHigh) : dst.mode !== 0;
		}
	}
}

function toBcd(n: number): number {
	return (((Math.floor(n / 10) % 10) << 4) | (n % 10)) & 0xFF;
}

// Unified WASM32 linear memory metadata layout (at metaBase = ramSize, 16 x 64 KiB pages = 1 MiB).
export const WASM_META_PAGES = 24;
export const WASM_META_CPU_STATE_OFF = 0x00000; // 4 KiB
export const WASM_META_TLB_TAG_OFF = 0x01000;   // 16 KiB (4096 x u32)
export const WASM_META_TLB_PHYS_OFF = 0x05000;  // 16 KiB (4096 x u32)
export const WASM_META_TLB_FLAGS_OFF = 0x09000; // 4 KiB (4096 x u8)
export const WASM_META_JIT_LINES_OFF = 0x0A000; // 8 KiB (8192 x u8)
export const WASM_META_JIT_PAGES_OFF = 0x0C000; // 976 KiB (up to 16*65536 - 0xC000)
export const WASM_META_X64_BASE_OFF = 0x100000; // 8 x 64 KiB per-CPU x64WasmJit metadata pages
export const WASM_META_X64_SLOTS = 8;

export interface DosMemoryOptions {
	shared?: boolean;
	buffer?: ArrayBuffer | SharedArrayBuffer;
	wasmMemory?: WebAssembly.Memory;
	memoryMb?: number;
	// true when `buffer` already holds a running guest (SMP AP workers attach to the BSP's
	// shared RAM after a snapshot restore): skips the power-on BDA defaults, which would
	// otherwise overwrite the live keyboard buffer pointers, equipment word and EBDA segment
	attachExisting?: boolean;
}

export class DosMemory {
	readonly wasmMemory: WebAssembly.Memory | null;
	readonly metaBase: number;
	private nextX64MetaSlot = 0;
	readonly backingBuffer: ArrayBuffer | SharedArrayBuffer;
	readonly isShared: boolean;
	readonly ramSize: number;
	readonly ramSizeMinus1: number;
	readonly ramSizeMinus3: number;
	readonly memoryMb: number;
	// guest RAM remapped above the 4 GiB line (physical 0x100000000 up), reported by E820 so a
	// backing store larger than the 3584 MB below the PCI hole is usable; zero until that store exists
	highRamSize = 0;
	readonly ram: Uint8Array;
	readonly ramView: DataView;
	readonly ram16: Uint16Array;
	readonly ram32: Uint32Array;
	a20Enabled = true;
	hasLowMmio = false;
	hasJitPages = false;
	readonly jitCodePages: Uint8Array;
	readonly jitCodeLines: Uint8Array;
	smcVersion = 0;
	onSmcWrite: ((physAddr: number, width: number) => void) | null = null;

	// guest requested a machine reset through the 8042 (0xFE) or port 0x92 bit 0
	onSystemReset: (() => void) | null = null;

	readonly picMaster = new Pic8259(0x08);
	readonly picSlave = new Pic8259(0x70);
	readonly pit = new Pit8253();

	video: VideoMemoryDevice | null = null;
	onIrq: ((irq: number) => void) | null = null;
	svgaBanked: {
		isBankedEnabled(): boolean;
		readBanked(offset16: number): number;
		writeBanked(offset16: number, value: number): void;
	} | null = null;

	// Registered MMIO regions (e.g., Bochs VBE LFB at 0xE0000000, APIC, PCI BARs)
	private readonly mmioRegions: MmioRegion[] = [];

	// Registered I/O port handlers (e.g., IDE, Bochs VBE, PCI)
	private readonly ioPortRanges: IoPortRange[] = [];

	// VMware VMPort backdoor handler (port 0x5658 with EAX = 'VMXh')
	vmportHandler: ((cpu: VmportCpuContext) => boolean) | null = null;

	// Keyboard and PS/2 auxiliary mouse 8042 controller state
	private readonly kbdQueue: KbdQueueEntry[] = [];
	private kbdLastByte = 0;
	private kbdLastIsAux = false;
	private kbdPendingCommand = 0;
	private kbdExpectParam = 0;
	private kbdCommandByte = 0x45; // bit0=IRQ1, bit1=IRQ12, bit2=SYS, bit4=kbdDis, bit5=auxDis, bit6=xlate
	private auxEnabled = false;
	private auxReporting = false;
	private auxSampleRate = 100;
	// IntelliMouse: the sample rates 200, 100, 80 set in a row switch the mouse to device ID 3,
	// which adds a fourth packet byte with the wheel movement; Windows i8042prt and every
	// other PS/2 wheel driver probe for it this way and fall back to 3 bytes on ID 0
	private auxDeviceId = 0;
	private auxRateHistory: number[] = [];
	private auxResolution = 2;
	private auxScaling21 = false;
	private auxRemoteMode = false;
	private auxExpectParam = 0;
	private auxButtons = 0;
	private auxReportingEpoch = 0;
	private readonly auxFrac = new SubpixelDeltaAccumulator();

	// Port 0x61 (PPI / PC Speaker / RAM refresh toggle)
	private port61 = 0x00;
	private refreshToggle = 0;

	// CMOS / RTC (ports 0x70 / 0x71)
	private cmosIndex = 0;
	private readonly cmosRam = new Uint8Array(128);

	// 82077AA Floppy Disk Controller (ports 0x3F0..0x3F5, 0x3F7, IRQ 6)
	private fdcDor = 0x0C;
	private fdcCcr = 0x00;
	private fdcCmd = 0;
	private fdcParamExpected = 0;
	private readonly fdcParams: number[] = [];
	private readonly fdcResult: number[] = [];
	private readonly fdcSenseQueue: Array<[number, number]> = [];
	private readonly fdcCyl = new Uint8Array(4);

	// DOSBox-style HRT callbacks indexed by callback ID (0..255)
	private readonly callbacks = new Map<number, CallbackHandler>();
	// callback ids (nonzero entry) whose 32-bit trap DosWasmJit dispatches inside a burst instead
	// of leaving the JIT for one interpreter step; guest function HRT traps cost about half as
	// much that way (guestKernelHle.ts)
	readonly jitInlineCallbacks = new Uint8Array(256);

	constructor(options?: DosMemoryOptions) {
		if (options?.wasmMemory) {
			const metaBytes = WASM_META_PAGES * 65536;
			const totalBytes = options.wasmMemory.buffer.byteLength;
			if (totalBytes < TOTAL_RAM_SIZE + metaBytes) {
				throw new Error(
					`DosMemory wasmMemory too small: ${totalBytes} < ${TOTAL_RAM_SIZE + metaBytes}`,
				);
			}
			this.wasmMemory = options.wasmMemory;
			this.ramSize = (totalBytes - metaBytes) >>> 0;
			this.metaBase = this.ramSize;
			this.memoryMb = Math.max(1, Math.floor(this.ramSize / (1024 * 1024)));
			this.backingBuffer = options.wasmMemory.buffer;
			this.isShared =
				typeof SharedArrayBuffer !== 'undefined' &&
				this.backingBuffer instanceof SharedArrayBuffer;
		} else if (options?.buffer) {
			if (options.buffer.byteLength < TOTAL_RAM_SIZE) {
				throw new Error(
					`DosMemory buffer too small: ${options.buffer.byteLength} < ${TOTAL_RAM_SIZE}`,
				);
			}
			this.wasmMemory = null;
			this.metaBase = 0;
			// a 4 GiB buffer is 2^32 bytes, which >>> 0 wraps to 0; guest RAM stops below the PCI hole
			this.ramSize = Math.min(options.buffer.byteLength, MAX_MEMORY_MB * 1024 * 1024);
			this.memoryMb = Math.max(1, Math.floor(this.ramSize / (1024 * 1024)));
			this.backingBuffer = options.buffer;
			this.isShared =
				typeof SharedArrayBuffer !== 'undefined' &&
				options.buffer instanceof SharedArrayBuffer;
		} else {
			const reqMb = options?.memoryMb ?? DEFAULT_MEMORY_MB;
			if (!Number.isFinite(reqMb) || reqMb < 1) {
				throw new Error(`DosMemory memoryMb out of range (1..${MAX_MEMORY_MB}): ${reqMb}`);
			}
			// a 4096 MB request (settings paths that skip the slider) clamps to the RAM that fits
			// below the 0xE0000000 PCI hole instead of failing the boot
			const clampedMb = Math.min(MAX_MEMORY_MB, Math.floor(reqMb));
			const wantShared = Boolean(options?.shared && typeof SharedArrayBuffer !== 'undefined');
			// Step down through browser-safe WASM32 memory sizes when the host rejects huge
			// contiguous or >2 GiB shared WebAssembly.Memory allocations, keeping wasmMemory !== null
			// so DosWasmJit always runs with inlineMem=true.
			const candidateMbs: number[] = [clampedMb];
			for (const tier of [2047, 1536, 1024, 512]) {
				if (tier < clampedMb) {
					candidateMbs.push(tier);
				}
			}
			let allocatedMb = clampedMb;
			let wasmMem: WebAssembly.Memory | null = null;
			let exactBuffer: ArrayBuffer | SharedArrayBuffer | null = null;
			let wasmErr: unknown = null;
			const sharedModes = wantShared ? [true, false] : [false];
			// First try exact requested size in WebAssembly.Memory (shared, then non-shared)
			// so 2048 MB snapshots (e.g. Windows 8.1/10/11) never silently lose their top 1 MB
			// of ACPI/HAL/PFN RAM when shared WebAssembly.Memory caps at 2 GiB.
			if (typeof WebAssembly !== 'undefined' && typeof WebAssembly.Memory === 'function') {
				const exactRamBytes = Math.max(TOTAL_RAM_SIZE, clampedMb * 1024 * 1024);
				const exactPages = (exactRamBytes >>> 16) + WASM_META_PAGES;
				for (const sharedMode of sharedModes) {
					try {
						const desc: WebAssembly.MemoryDescriptor = sharedMode
							? { initial: exactPages, maximum: exactPages, shared: true }
							: { initial: exactPages, maximum: exactPages };
						wasmMem = new WebAssembly.Memory(desc);
						allocatedMb = clampedMb;
						break;
					} catch (err) {
						if (wasmErr === null) wasmErr = err;
						wasmMem = null;
					}
				}
			}
			// If WebAssembly.Memory cannot fit the exact requested RAM + WASM_META_PAGES
			// (for example 2048 MB + metadata > 2 GiB in Chromium), preserve the exact RAM
			// size via SharedArrayBuffer/ArrayBuffer before ever stepping down memoryMb.
			if (wasmMem === null && clampedMb >= 2048) {
				const exactRamBytes = Math.max(TOTAL_RAM_SIZE, clampedMb * 1024 * 1024);
				for (const sharedMode of sharedModes) {
					try {
						exactBuffer = sharedMode
							? new SharedArrayBuffer(exactRamBytes)
							: new ArrayBuffer(exactRamBytes);
						allocatedMb = clampedMb;
						break;
					} catch {
						exactBuffer = null;
					}
				}
			}
			if (wasmMem === null && exactBuffer === null && typeof WebAssembly !== 'undefined' && typeof WebAssembly.Memory === 'function') {
				outer: for (const mb of candidateMbs) {
					if (mb === clampedMb) continue;
					for (const sharedMode of sharedModes) {
						const ramBytes = Math.max(TOTAL_RAM_SIZE, mb * 1024 * 1024);
						const pages = (ramBytes >>> 16) + WASM_META_PAGES;
						try {
							const desc: WebAssembly.MemoryDescriptor = sharedMode
								? { initial: pages, maximum: pages, shared: true }
								: { initial: pages, maximum: pages };
							wasmMem = new WebAssembly.Memory(desc);
							allocatedMb = mb;
							break outer;
						} catch (err) {
							if (wasmErr === null) wasmErr = err;
							wasmMem = null;
						}
					}
				}
			}
			this.memoryMb = allocatedMb;
			this.ramSize = Math.max(TOTAL_RAM_SIZE, allocatedMb * 1024 * 1024);
			if (wasmMem !== null) {
				this.wasmMemory = wasmMem;
				this.metaBase = this.ramSize;
				this.backingBuffer = wasmMem.buffer;
				this.isShared =
					typeof SharedArrayBuffer !== 'undefined' &&
					this.backingBuffer instanceof SharedArrayBuffer;
			} else if (exactBuffer !== null) {
				this.wasmMemory = null;
				this.metaBase = 0;
				this.backingBuffer = exactBuffer;
				this.isShared =
					typeof SharedArrayBuffer !== 'undefined' &&
					this.backingBuffer instanceof SharedArrayBuffer;
			} else {
				this.wasmMemory = null;
				this.metaBase = 0;
				try {
					if (wantShared) {
						this.backingBuffer = new SharedArrayBuffer(this.ramSize);
						this.isShared = true;
					} else {
						this.backingBuffer = new ArrayBuffer(this.ramSize);
						this.isShared = false;
					}
				} catch (err) {
					const detail = err instanceof Error ? err.message : String(err);
					const wasmDetail = wasmErr instanceof Error ? `; WebAssembly.Memory: ${wasmErr.message}` : '';
					throw new Error(
						`Failed to allocate ${this.memoryMb} MB of guest RAM (${this.ramSize} bytes). ` +
							`Host browser tab rejected the allocation; lower Base Memory in VM Settings. (${detail}${wasmDetail})`,
					);
				}
			}
		}
		this.ramSizeMinus1 = (this.ramSize - 1) >>> 0;
		this.ramSizeMinus3 = (this.ramSize - 3) >>> 0;
		this.ram = new Uint8Array(this.backingBuffer, 0, this.ramSize);
		this.ramView = new DataView(this.backingBuffer, 0, this.ramSize);
		this.ram16 = new Uint16Array(this.backingBuffer, 0, this.ramSize >>> 1);
		this.ram32 = new Uint32Array(this.backingBuffer, 0, this.ramSize >>> 2);
		const numPages = this.ramSize >>> 12;
		if (this.wasmMemory !== null) {
			const maxMetaJitPages = WASM_META_X64_BASE_OFF - WASM_META_JIT_PAGES_OFF;
			this.jitCodePages = new Uint8Array(
				this.backingBuffer,
				this.metaBase + WASM_META_JIT_PAGES_OFF,
				Math.min(maxMetaJitPages, numPages),
			);
			this.jitCodeLines = new Uint8Array(
				this.backingBuffer,
				this.metaBase + WASM_META_JIT_LINES_OFF,
				8192,
			);
		} else {
			this.jitCodePages = new Uint8Array(numPages);
			this.jitCodeLines = new Uint8Array(8192);
		}
		if (!options?.attachExisting) this.initBda();
		this.initCmos();
	}

	/** Reserve a dedicated 64 KiB metadata page inside wasmMemory for a CPU's X64WasmJit. */
	allocX64MetaBase(): number | null {
		if (this.wasmMemory === null) return null;
		if (this.nextX64MetaSlot >= WASM_META_X64_SLOTS) return null;
		const base = this.metaBase + WASM_META_X64_BASE_OFF + this.nextX64MetaSlot * 65536;
		if (base + 65536 > this.wasmMemory.buffer.byteLength) return null;
		this.nextX64MetaSlot++;
		return base;
	}

	markJitCodePage(physAddr: number, byteLen = 64): void {
		const start = physAddr >>> 0;
		const end = (start + Math.max(1, byteLen) - 1) >>> 0;
		const p0 = start >>> 12;
		const p1 = end >>> 12;
		for (let p = p0; p <= p1 && p < this.jitCodePages.length; p++) {
			this.jitCodePages[p] = 1;
		}
		const l0 = start >>> 6;
		const l1 = end >>> 6;
		for (let l = l0; l <= l1; l++) {
			this.jitCodeLines[l & 0x1FFF] = 1;
		}
		this.hasJitPages = true;
	}

	clearJitCodePages(): void {
		if (this.hasJitPages) {
			this.jitCodePages.fill(0);
			this.jitCodeLines.fill(0);
			this.hasJitPages = false;
		}
	}

	private updateLowMmioFlag(): void {
		for (let i = 0; i < this.mmioRegions.length; i++) {
			const r = this.mmioRegions[i];
			if (r.base < CONVENTIONAL_END || (r.base < this.ramSize && r.end > 0x100000)) {
				this.hasLowMmio = true;
				return;
			}
		}
		this.hasLowMmio = false;
	}

	initBda(): void {
		// Extended BIOS Data Area (1 KiB at 0x9FC00, segment 0x9FC0)
		this.write16(BDA_EBDA_SEG, EBDA_SEG);
		this.write8(EBDA_PHYS, EBDA_SIZE_KB);
		// Equipment word: floppy present, color 80x25, 1 floppy drive, PS/2/mouse
		this.write16(BDA_EQUIPMENT, 0x0025);
		// Conventional memory: 639 KB (leaving 1 KiB at 0x9FC00..0x9FFFF for writable EBDA)
		this.write16(BDA_MEM_KB, 640 - EBDA_SIZE_KB);
		// Keyboard circular buffer (16 words at 0x0040:0x001E..0x003D)
		this.write16(BDA_KBD_HEAD, 0x001E);
		this.write16(BDA_KBD_TAIL, 0x001E);
		this.write16(BDA_KBD_BUF_PTR_START, 0x001E);
		this.write16(BDA_KBD_BUF_PTR_END, 0x003E);
		// Default video mode: 03h (80x25 color text)
		this.write8(BDA_VIDEO_MODE, 0x03);
		this.write16(BDA_VIDEO_COLS, 80);
		this.write16(BDA_VIDEO_PAGE_SIZE, 0x1000);
		this.write16(BDA_VIDEO_PAGE_OFF, 0x0000);
		this.write16(BDA_CURSOR_SHAPE, 0x0607);
		this.write8(BDA_ACTIVE_PAGE, 0);
		this.write16(BDA_CRTC_PORT, 0x03D4);
		this.write8(BDA_VIDEO_ROWS_MINUS1, 24);
		this.write16(BDA_VIDEO_CHAR_HEIGHT, 16);
		// Standard AT/PS2 BIOS marks bit 4 (101/102-key enhanced keyboard installed) at 0040:0096
		this.write8(BDA_KBD_FLAGS3, 0x10);
	}

	private initCmos(): void {
		this.cmosRam[0x0A] = 0x26;
		this.cmosRam[0x0B] = 0x02; // 24-hour BCD mode
		this.cmosRam[0x0C] = 0x00;
		this.cmosRam[0x0D] = 0x80; // Battery OK
		this.cmosRam[0x10] = 0x40; // 1.44 MB floppy A:
		this.cmosRam[0x14] = 0x25; // Equipment byte
		this.cmosRam[0x15] = 0x80; // Base mem low (640 KB = 0x0280)
		this.cmosRam[0x16] = 0x02; // Base mem high

		// Extended memory above 1 MiB in KiB (capped at 64 MiB - 1 MiB = 65535 KiB)
		const extKb = Math.min(0xFFFF, Math.max(0, Math.floor((this.ramSize - 0x100000) / 1024)));
		this.cmosRam[0x17] = extKb & 0xFF;
		this.cmosRam[0x18] = (extKb >> 8) & 0xFF;
		this.cmosRam[0x30] = extKb & 0xFF;
		this.cmosRam[0x31] = (extKb >> 8) & 0xFF;

		// Extended memory above 16 MiB in 64 KiB blocks (Bochs/QEMU convention)
		const above16Mb = Math.max(0, this.ramSize - 16 * 1024 * 1024);
		const blocks64k = Math.min(0xFFFF, Math.floor(above16Mb / 65536));
		this.cmosRam[0x34] = blocks64k & 0xFF;
		this.cmosRam[0x35] = (blocks64k >> 8) & 0xFF;
	}

	registerMmio(base: number, size: number, handler: MmioHandler): void {
		const start = base >>> 0;
		const len = size >>> 0;
		if (len === 0) return;
		this.unregisterMmio(start);
		this.mmioRegions.push({ base: start, end: start + len, handler });
		this.updateLowMmioFlag();
	}

	unregisterMmio(base: number): boolean {
		const start = base >>> 0;
		const idx = this.mmioRegions.findIndex((r) => r.base === start);
		if (idx < 0) return false;
		this.mmioRegions.splice(idx, 1);
		this.updateLowMmioFlag();
		return true;
	}

	registerIoPortRange(startPort: number, endPort: number, handler: IoPortHandler): void {
		const start = startPort & 0xFFFF;
		const end = endPort & 0xFFFF;
		this.ioPortRanges.push({ start, end, handler });
	}

	unregisterIoPortRange(startPort: number, endPort: number): boolean {
		const start = startPort & 0xFFFF;
		const end = endPort & 0xFFFF;
		const idx = this.ioPortRanges.findIndex((r) => r.start === start && r.end === end);
		if (idx < 0) return false;
		this.ioPortRanges.splice(idx, 1);
		return true;
	}

	private findMmio(addr: number): MmioRegion | null {
		for (let i = 0; i < this.mmioRegions.length; i++) {
			const r = this.mmioRegions[i];
			if (addr >= r.base && addr < r.end) return r;
		}
		return null;
	}

	private findIoHandler(port: number): IoPortHandler | null {
		for (let i = 0; i < this.ioPortRanges.length; i++) {
			const r = this.ioPortRanges[i];
			if (port >= r.start && port <= r.end) return r.handler;
		}
		return null;
	}

	private maskA20(addr: number): number {
		const a = addr >>> 0;
		return this.a20Enabled ? a : ((a & 0xFFEFFFFF) >>> 0);
	}

	physAddr(seg: number, off: number): number {
		const lin = (((seg & 0xFFFF) << 4) + (off & 0xFFFF)) >>> 0;
		if (this.a20Enabled) {
			return lin < TOTAL_RAM_SIZE ? lin : lin & 0xFFFFF;
		}
		return lin & 0xFFFFF;
	}

	readPhysFast8(addr: number): number {
		const a = this.a20Enabled ? (addr >>> 0) : ((addr & 0xFFEFFFFF) >>> 0);
		if (!this.hasLowMmio && (a < CONVENTIONAL_END || (a >= 0x100000 && a < this.ramSize))) {
			return this.ram[a];
		}
		return this.readPhys8Slow(a);
	}

	writePhysFast8(addr: number, value: number): void {
		const a = this.a20Enabled ? (addr >>> 0) : ((addr & 0xFFEFFFFF) >>> 0);
		if (!this.hasLowMmio && (a < CONVENTIONAL_END || (a >= 0x100000 && a < this.ramSize))) {
			this.ram[a] = value & 0xFF;
			if (this.hasJitPages && this.jitCodePages[a >>> 12] !== 0 && this.jitCodeLines[(a >>> 6) & 0x1FFF] !== 0) {
				if (this.onSmcWrite !== null) this.onSmcWrite(a, 1);
				else this.smcVersion++;
			}
			return;
		}
		this.writePhys8Slow(a, value & 0xFF);
	}

	readPhysFast16(addr: number): number {
		const a = this.a20Enabled ? (addr >>> 0) : ((addr & 0xFFEFFFFF) >>> 0);
		if (!this.hasLowMmio && (a < 0x9FFFF || (a >= 0x100000 && a < this.ramSizeMinus1))) {
			return (a & 1) === 0 ? this.ram16[a >>> 1] : this.ramView.getUint16(a, true);
		}
		return this.readPhys16Slow(addr, a);
	}

	writePhysFast16(addr: number, value: number): void {
		const a = this.a20Enabled ? (addr >>> 0) : ((addr & 0xFFEFFFFF) >>> 0);
		if (!this.hasLowMmio && (a < 0x9FFFF || (a >= 0x100000 && a < this.ramSizeMinus1))) {
			if ((a & 1) === 0) this.ram16[a >>> 1] = value & 0xFFFF;
			else this.ramView.setUint16(a, value & 0xFFFF, true);
			if (
				this.hasJitPages &&
				(this.jitCodePages[a >>> 12] !== 0 || this.jitCodePages[(a + 1) >>> 12] !== 0) &&
				(this.jitCodeLines[(a >>> 6) & 0x1FFF] !== 0 || this.jitCodeLines[((a + 1) >>> 6) & 0x1FFF] !== 0)
			) {
				if (this.onSmcWrite !== null) this.onSmcWrite(a, 2);
				else this.smcVersion++;
			}
			return;
		}
		this.writePhys16Slow(addr, a, value & 0xFFFF);
	}

	readPhysFast32(addr: number): number {
		const a = this.a20Enabled ? (addr >>> 0) : ((addr & 0xFFEFFFFF) >>> 0);
		if (!this.hasLowMmio && (a < 0x9FFFD || (a >= 0x100000 && a < this.ramSizeMinus3))) {
			return (a & 3) === 0 ? this.ram32[a >>> 2] : this.ramView.getUint32(a, true);
		}
		return this.readPhys32Slow(addr, a);
	}

	writePhysFast32(addr: number, value: number): void {
		const a = this.a20Enabled ? (addr >>> 0) : ((addr & 0xFFEFFFFF) >>> 0);
		if (!this.hasLowMmio && (a < 0x9FFFD || (a >= 0x100000 && a < this.ramSizeMinus3))) {
			if ((a & 3) === 0) this.ram32[a >>> 2] = value >>> 0;
			else this.ramView.setUint32(a, value >>> 0, true);
			if (
				this.hasJitPages &&
				(this.jitCodePages[a >>> 12] !== 0 || this.jitCodePages[(a + 3) >>> 12] !== 0) &&
				(this.jitCodeLines[(a >>> 6) & 0x1FFF] !== 0 || this.jitCodeLines[((a + 3) >>> 6) & 0x1FFF] !== 0)
			) {
				if (this.onSmcWrite !== null) this.onSmcWrite(a, 4);
				else this.smcVersion++;
			}
			return;
		}
		this.writePhys32Slow(addr, a, value >>> 0);
	}

	private readPhys8Slow(a: number): number {
		if (this.svgaBanked !== null && a >= 0xA0000 && a < 0xB0000 && this.svgaBanked.isBankedEnabled()) {
			return this.svgaBanked.readBanked(a - 0xA0000);
		}
		if (this.video !== null && a >= VRAM_START && a < VRAM_END) {
			return this.video.readMem(a);
		}
		const mmio = this.findMmio(a);
		if (mmio !== null) {
			return mmio.handler.read8(a - mmio.base) & 0xFF;
		}
		if (a < this.ramSize) {
			return this.ram[a];
		}
		return 0xFF;
	}

	private writePhys8Slow(a: number, v: number): void {
		if (this.svgaBanked !== null && a >= 0xA0000 && a < 0xB0000 && this.svgaBanked.isBankedEnabled()) {
			this.svgaBanked.writeBanked(a - 0xA0000, v);
			return;
		}
		if (this.video !== null && a >= VRAM_START && a < VRAM_END) {
			this.video.writeMem(a, v);
			return;
		}
		if (a >= 0xF0000 && a < 0x100000) {
			// BIOS ROM is read-only to guest writes.
			return;
		}
		const mmio = this.findMmio(a);
		if (mmio !== null) {
			mmio.handler.write8(a - mmio.base, v);
			return;
		}
		if (a < this.ramSize) {
			this.ram[a] = v;
			if (this.hasJitPages && this.jitCodePages[a >>> 12] !== 0 && this.jitCodeLines[(a >>> 6) & 0x1FFF] !== 0) {
				if (this.onSmcWrite !== null) this.onSmcWrite(a, 1);
				else this.smcVersion++;
			}
		}
	}

	private readPhys16Slow(addr: number, a: number): number {
		const mmio = this.findMmio(a);
		if (mmio !== null && mmio.handler.read16 && a + 2 <= mmio.end) {
			return mmio.handler.read16(a - mmio.base) & 0xFFFF;
		}
		if (
			a + 1 < this.ramSize &&
			mmio === null &&
			(this.video === null || a + 1 < VRAM_START || a >= VRAM_END)
		) {
			return this.ram[a] | (this.ram[a + 1] << 8);
		}
		return this.readPhysFast8(addr) | (this.readPhysFast8((addr + 1) >>> 0) << 8);
	}

	private writePhys16Slow(addr: number, a: number, v: number): void {
		const mmio = this.findMmio(a);
		if (mmio !== null && mmio.handler.write16 && a + 2 <= mmio.end) {
			mmio.handler.write16(a - mmio.base, v);
			return;
		}
		if (
			a + 1 < this.ramSize &&
			mmio === null &&
			(this.video === null || a + 1 < VRAM_START || a >= VRAM_END) &&
			(a + 1 < 0xF0000 || a >= 0x100000)
		) {
			this.ram[a] = v & 0xFF;
			this.ram[a + 1] = (v >> 8) & 0xFF;
			if (
				this.hasJitPages &&
				(this.jitCodePages[a >>> 12] !== 0 || this.jitCodePages[(a + 1) >>> 12] !== 0) &&
				(this.jitCodeLines[(a >>> 6) & 0x1FFF] !== 0 || this.jitCodeLines[((a + 1) >>> 6) & 0x1FFF] !== 0)
			) {
				if (this.onSmcWrite !== null) this.onSmcWrite(a, 2);
				else this.smcVersion++;
			}
			return;
		}
		this.writePhysFast8(addr, v & 0xFF);
		this.writePhysFast8((addr + 1) >>> 0, (v >> 8) & 0xFF);
	}

	private readPhys32Slow(addr: number, a: number): number {
		const mmio = this.findMmio(a);
		if (mmio !== null && mmio.handler.read32 && a + 4 <= mmio.end) {
			return mmio.handler.read32(a - mmio.base) >>> 0;
		}
		if (
			a + 3 < this.ramSize &&
			mmio === null &&
			(this.video === null || a + 3 < VRAM_START || a >= VRAM_END)
		) {
			return (
				this.ram[a] |
				(this.ram[a + 1] << 8) |
				(this.ram[a + 2] << 16) |
				(this.ram[a + 3] << 24)
			) >>> 0;
		}
		return (this.readPhysFast16(addr) | (this.readPhysFast16((addr + 2) >>> 0) << 16)) >>> 0;
	}

	private writePhys32Slow(addr: number, a: number, v: number): void {
		const mmio = this.findMmio(a);
		if (mmio !== null && mmio.handler.write32 && a + 4 <= mmio.end) {
			mmio.handler.write32(a - mmio.base, v);
			return;
		}
		if (
			a + 3 < this.ramSize &&
			mmio === null &&
			(this.video === null || a + 3 < VRAM_START || a >= VRAM_END) &&
			(a + 3 < 0xF0000 || a >= 0x100000)
		) {
			this.ram[a] = v & 0xFF;
			this.ram[a + 1] = (v >>> 8) & 0xFF;
			this.ram[a + 2] = (v >>> 16) & 0xFF;
			this.ram[a + 3] = (v >>> 24) & 0xFF;
			if (
				this.hasJitPages &&
				(this.jitCodePages[a >>> 12] !== 0 || this.jitCodePages[(a + 3) >>> 12] !== 0) &&
				(this.jitCodeLines[(a >>> 6) & 0x1FFF] !== 0 || this.jitCodeLines[((a + 3) >>> 6) & 0x1FFF] !== 0)
			) {
				if (this.onSmcWrite !== null) this.onSmcWrite(a, 4);
				else this.smcVersion++;
			}
			return;
		}
		this.writePhysFast16(addr, v & 0xFFFF);
		this.writePhysFast16((addr + 2) >>> 0, (v >>> 16) & 0xFFFF);
	}

	readPhys8(addr: number): number {
		return this.readPhysFast8(addr);
	}

	writePhys8(addr: number, value: number): void {
		this.writePhysFast8(addr, value);
	}

	readPhys16(addr: number): number {
		return this.readPhysFast16(addr);
	}

	writePhys16(addr: number, value: number): void {
		this.writePhysFast16(addr, value);
	}

	readPhys32(addr: number): number {
		return this.readPhysFast32(addr);
	}

	writePhys32(addr: number, value: number): void {
		this.writePhysFast32(addr, value);
	}

	read8(addr: number): number {
		return this.readPhys8(addr);
	}

	write8(addr: number, value: number): void {
		this.writePhys8(addr, value);
	}

	writeRom8(addr: number, value: number): void {
		this.ram[addr & 0xFFFFF] = value & 0xFF;
	}

	read16(addr: number): number {
		return this.readPhys16(addr);
	}

	write16(addr: number, value: number): void {
		this.writePhys16(addr, value);
	}

	read32(addr: number): number {
		return this.readPhys32(addr);
	}

	write32(addr: number, value: number): void {
		this.writePhys32(addr, value);
	}

	readSeg8(seg: number, off: number): number {
		return this.read8(this.physAddr(seg, off));
	}

	writeSeg8(seg: number, off: number, value: number): void {
		this.write8(this.physAddr(seg, off), value);
	}

	readSeg16(seg: number, off: number): number {
		const lo = this.readSeg8(seg, off);
		const hi = this.readSeg8(seg, (off + 1) & 0xFFFF);
		return lo | (hi << 8);
	}

	writeSeg16(seg: number, off: number, value: number): void {
		this.writeSeg8(seg, off, value & 0xFF);
		this.writeSeg8(seg, (off + 1) & 0xFFFF, (value >> 8) & 0xFF);
	}

	readBlock(seg: number, off: number, length: number): Uint8Array {
		const out = new Uint8Array(length);
		for (let i = 0; i < length; i++) {
			out[i] = this.readSeg8(seg, (off + i) & 0xFFFF);
		}
		return out;
	}

	writeBlock(seg: number, off: number, data: Uint8Array): void {
		for (let i = 0; i < data.length; i++) {
			this.writeSeg8(seg, (off + i) & 0xFFFF, data[i]);
		}
	}

	readAsciiZ(seg: number, off: number, maxLen = 256): string {
		let s = '';
		for (let i = 0; i < maxLen; i++) {
			const b = this.readSeg8(seg, (off + i) & 0xFFFF);
			if (b === 0) break;
			s += String.fromCharCode(b);
		}
		return s;
	}

	readDollarString(seg: number, off: number, maxLen = 4096): string {
		let s = '';
		for (let i = 0; i < maxLen; i++) {
			const b = this.readSeg8(seg, (off + i) & 0xFFFF);
			if (b === 0x24) break; // '$'
			s += String.fromCharCode(b);
		}
		return s;
	}

	// DOSBox-style HRT callback registration in BIOS ROM (F000:1000 + id * 8).
	// Writes: 0xFE 0x38 <id> 0xCF (IRET) or 0xCB (RETF).
	registerCallback<TCpu>(
		id: number,
		handler: CallbackHandler<TCpu>,
		returnOp: 'iret' | 'retf' = 'iret',
	): { seg: number; off: number } {
		const cbId = id & 0xFF;
		const off = (CALLBACK_BASE_OFF + cbId * CALLBACK_STRIDE) & 0xFFFF;
		const phys = (BIOS_ROM_SEG << 4) + off;
		this.writeRom8(phys, 0xFE);
		this.writeRom8(phys + 1, 0x38);
		this.writeRom8(phys + 2, cbId);
		this.writeRom8(phys + 3, returnOp === 'iret' ? 0xCF : 0xCB);
		this.callbacks.set(cbId, handler as CallbackHandler);
		return { seg: BIOS_ROM_SEG, off };
	}

	invokeCallback(id: number, cpu: unknown): boolean {
		const fn = this.callbacks.get(id & 0xFF);
		if (!fn) return false;
		fn(cpu);
		return true;
	}

	setInterruptVector(vec: number, seg: number, off: number): void {
		const addr = (vec & 0xFF) * 4;
		this.write16(addr, off & 0xFFFF);
		this.write16(addr + 2, seg & 0xFFFF);
	}

	getInterruptVector(vec: number): { seg: number; off: number } {
		const addr = (vec & 0xFF) * 4;
		return {
			off: this.read16(addr),
			seg: this.read16(addr + 2),
		};
	}

	installInterruptCallback<TCpu>(
		vec: number,
		cbId: number,
		handler: CallbackHandler<TCpu>,
	): { seg: number; off: number } {
		const addr = this.registerCallback(cbId, handler, 'iret');
		this.setInterruptVector(vec, addr.seg, addr.off);
		return addr;
	}

	// Raise hardware IRQ (0..7 on master PIC, 8..15 on slave PIC with cascade IRQ2).
	raiseIrq(irq: number): void {
		if (irq >= 0 && irq <= 7) {
			this.picMaster.raiseIrq(irq);
		} else if (irq >= 8 && irq <= 15) {
			this.picSlave.raiseIrq(irq - 8);
			if ((this.picSlave.irr & ~this.picSlave.imr & 0xFF) !== 0) {
				this.picMaster.raiseIrq(2);
			}
		}
		this.onIrq?.(irq);
	}

	// Lower a deasserted hardware IRQ line in the PIC IRR.
	lowerIrq(irq: number): void {
		if (irq >= 0 && irq <= 7) {
			this.picMaster.lowerIrq(irq);
		} else if (irq >= 8 && irq <= 15) {
			this.picSlave.lowerIrq(irq - 8);
			if ((this.picSlave.irr & ~this.picSlave.imr & 0xFF) === 0) {
				this.picMaster.lowerIrq(2);
			}
		}
	}

	// Fast O(1) check for whether an unmasked, higher-priority IRQ is deliverable from master or slave PIC.
	hasPendingIrq(): boolean {
		const master = this.picMaster;
		let pending = master.irr & ~master.imr & 0xFF;
		if ((master.imr & 0x04) === 0 && (this.picSlave.irr & ~this.picSlave.imr & 0xFF) !== 0) {
			pending |= 0x04;
		}
		if (pending === 0) return false;
		if (master.isr === 0) return true;
		return (pending & -pending) < (master.isr & -master.isr);
	}

	private isLegacyPicFullyMasked(): boolean {
		return (this.picMaster.imr & 0xFF) === 0xFF && (this.picSlave.imr & 0xFF) === 0xFF;
	}

	private isKbdIrqDeliverable(): boolean {
		if ((this.kbdCommandByte & 0x01) === 0) return false;
		if (this.isLegacyPicFullyMasked()) return true;
		return (this.picMaster.imr & 0x02) === 0;
	}

	private isAuxIrqDeliverable(): boolean {
		if ((this.kbdCommandByte & 0x02) === 0) return false;
		if (this.isLegacyPicFullyMasked()) return true;
		return (
			(this.picMaster.imr & 0x04) === 0 &&
			(this.picSlave.imr & 0x10) === 0
		);
	}

	// Re-arm IRQ 1 or IRQ 12 when an unread byte sits at the head of the 8042 output buffer.
	// In APIC mode (both 8259 PICs masked), legacy PIC IRR bits stay latched forever, so this
	// pulses the I/O APIC line whenever an unread byte is waiting.
	tick8042(): void {
		if (this.kbdQueue.length === 0) return;
		const head = this.kbdQueue[0];
		const apicMode = this.isLegacyPicFullyMasked();
		if (head.isAux) {
			if (this.isAuxIrqDeliverable() && (apicMode || ((this.picSlave.irr & 0x10) === 0 && (this.picSlave.isr & 0x10) === 0))) {
				this.raise8042Irq(true);
			}
		} else if (this.isKbdIrqDeliverable() && (apicMode || ((this.picMaster.irr & 0x02) === 0 && (this.picMaster.isr & 0x02) === 0))) {
			this.raise8042Irq(false);
		}
	}

	private countAuxBytes(): number {
		let count = 0;
		for (let i = 0; i < this.kbdQueue.length; i++) {
			if (this.kbdQueue[i].isAux) count++;
		}
		return count;
	}

	// Drops one complete pktLen-byte PS/2 mouse packet without disturbing kbdQueue[0],
	// any partial in-flight packet being read by the guest, or interleaved keyboard bytes.
	private evictOldestAuxPacket(pktLen: number): boolean {
		const auxCount = this.countAuxBytes();
		const rem = auxCount % pktLen;
		const skip = rem > 0 ? rem : pktLen;
		if (auxCount < skip + pktLen) return false;
		let seenAux = 0;
		let dropped = 0;
		for (let i = 0; i < this.kbdQueue.length && dropped < pktLen; ) {
			if (!this.kbdQueue[i].isAux) {
				i++;
				continue;
			}
			const idx = seenAux++;
			if (idx >= skip) {
				this.kbdQueue.splice(i, 1);
				dropped++;
			} else {
				i++;
			}
		}
		return dropped === pktLen;
	}

	private makeAuxRoom(pktLen: number): void {
		// Both caps are multiples of 12 (divisible by both 3-byte and 4-byte PS/2 packets).
		const limit = this.isAuxIrqDeliverable() ? 4092 : 48;
		while (this.countAuxBytes() + pktLen > limit) {
			if (!this.evictOldestAuxPacket(pktLen)) break;
		}
	}

	private enqueue8042(byte: number, isAux: boolean): void {
		const entry: KbdQueueEntry = { byte: byte & 0xFF, isAux };
		if (this.kbdQueue.length === 0) {
			this.kbdQueue.push(entry);
			this.raise8042Irq(isAux);
			return;
		}
		const apicMode = this.isLegacyPicFullyMasked();
		if (!isAux && !this.isAuxIrqDeliverable()) {
			// Prevent keyboard scancodes from starving behind unread PS/2 aux bytes when IRQ 12
			// is disabled or masked in the PIC. Keep keyboard bytes in FIFO order ahead of stuck aux bytes.
			let insertIdx = this.kbdQueue.length;
			for (let i = 0; i < this.kbdQueue.length; i++) {
				if (this.kbdQueue[i].isAux) {
					insertIdx = i;
					break;
				}
			}
			this.kbdQueue.splice(insertIdx, 0, entry);
			if (insertIdx === 0 || apicMode || ((this.picMaster.irr & 0x02) === 0 && (this.picMaster.isr & 0x02) === 0)) {
				this.raise8042Irq(false);
			}
			return;
		}
		if (isAux && !this.isKbdIrqDeliverable()) {
			// Prevent PS/2 mouse packets from starving behind unread keyboard bytes when IRQ 1
			// is disabled or masked in the PIC (e.g. WinXP snapshot before keyboard IRQ1 connects).
			let insertIdx = this.kbdQueue.length;
			for (let i = 0; i < this.kbdQueue.length; i++) {
				if (!this.kbdQueue[i].isAux) {
					insertIdx = i;
					break;
				}
			}
			this.kbdQueue.splice(insertIdx, 0, entry);
			if (insertIdx === 0 || apicMode || ((this.picSlave.irr & 0x10) === 0 && (this.picSlave.isr & 0x10) === 0)) {
				this.raise8042Irq(true);
			}
			return;
		}
		this.kbdQueue.push(entry);
		if (!this.kbdQueue[0].isAux) {
			if (apicMode || ((this.picMaster.irr & 0x02) === 0 && (this.picMaster.isr & 0x02) === 0)) {
				// Re-arm IRQ 1 if a keyboard byte is at the head (including when an aux byte arrives behind it)
				// and IRQ 1 is neither pending nor in-service.
				this.raise8042Irq(false);
			}
		} else if (apicMode || ((this.picSlave.irr & 0x10) === 0 && (this.picSlave.isr & 0x10) === 0)) {
			// Re-arm IRQ 12 if an aux byte is at the head (including when a keyboard scancode is
			// enqueued behind it) and IRQ 12 is neither pending nor in-service.
			this.raise8042Irq(true);
		}
	}

	private raise8042Irq(isAux: boolean): void {
		if (isAux) {
			if ((this.kbdCommandByte & 0x02) !== 0) {
				this.raiseIrq(12);
			}
		} else if ((this.kbdCommandByte & 0x01) !== 0) {
			this.raiseIrq(1);
		}
	}

	// Queue a hardware scancode on the 8042 keyboard controller and raise IRQ 1.
	pushHardwareScancode(scancode: number): void {
		this.enqueue8042(scancode & 0xFF, false);
	}

	// Queue standard 3-byte PS/2 mouse movement/button packets and raise IRQ 12.
	// Preserves sub-pixel fractional remainders and splits large deltas into micro-packets
	// bounded to [-maxStep, +maxStep] so Windows PS/2 ballistic acceleration never desyncs.
	pushPs2MousePacket(
		dx: number,
		dy: number,
		buttons: number,
		maxStep = MAX_UNACCEL_MOUSE_STEP,
	): void {
		const prevButtons = this.auxButtons;
		const b = buttons & 0x07;
		this.auxButtons = b;
		if (!this.auxEnabled || !this.auxReporting) {
			this.auxFrac.reset();
			return;
		}

		const { dx: ix, dy: iy } = this.auxFrac.add(dx, dy);
		const btnChanged = b !== prevButtons;
		if (ix === 0 && iy === 0) {
			if (btnChanged || (dx === 0 && dy === 0)) {
				this.emitPs2SinglePacket(0, 0, b, btnChanged);
			}
			return;
		}

		const steps = splitMouseDelta(ix, iy, maxStep);
		for (let i = 0; i < steps.length; i++) {
			const step = steps[i];
			const isLast = i === steps.length - 1;
			const stepBtn = isLast ? b : prevButtons;
			this.emitPs2SinglePacket(step.dx, step.dy, stepBtn, isLast && btnChanged);
		}
	}

	private emitPs2SinglePacket(dx: number, dy: number, buttons: number, _isButtonEdge = false): void {
		// Evict whole stale packets (never partial bytes) when full so the latest motion and
		// button edges always enter the queue and re-arm IRQ 12.
		const pktLen = this.auxDeviceId === 3 ? 4 : 3;
		this.makeAuxRoom(pktLen);

		const rx = Math.trunc(dx);
		const ry = Math.trunc(dy);
		const xOverflow = rx > 255 || rx < -256 ? 0x40 : 0;
		const yOverflow = ry > 255 || ry < -256 ? 0x80 : 0;
		const cx = Math.max(-256, Math.min(255, rx));
		const cy = Math.max(-256, Math.min(255, ry));
		const xSign = cx < 0 ? 0x10 : 0;
		const ySign = cy < 0 ? 0x20 : 0;

		const b0 = 0x08 | (buttons & 0x07) | xSign | ySign | xOverflow | yOverflow;
		const b1 = cx & 0xFF;
		const b2 = cy & 0xFF;

		this.enqueue8042(b0, true);
		this.enqueue8042(b1, true);
		this.enqueue8042(b2, true);
		if (this.auxDeviceId === 3) this.enqueue8042(0, true);
	}

	// one wheel packet: z > 0 is toward the user (scroll down), as the IntelliMouse reports it;
	// false when the guest never switched the mouse to the wheel protocol
	pushPs2WheelPacket(z: number, buttons: number): boolean {
		if (!this.auxEnabled || !this.auxReporting || this.auxDeviceId !== 3) return false;
		const b = buttons & 0x07;
		this.auxButtons = b;
		let left = Math.trunc(z);
		while (left !== 0) {
			const step = Math.max(-8, Math.min(7, left));
			left -= step;
			this.makeAuxRoom(4);
			this.enqueue8042(0x08 | b, true);
			this.enqueue8042(0, true);
			this.enqueue8042(0, true);
			this.enqueue8042(step & 0xFF, true);
		}
		return true;
	}

	isPs2WheelMouse(): boolean {
		return this.auxDeviceId === 3;
	}

	resetPs2MouseFraction(): void {
		this.auxFrac.reset();
	}

	isAuxEnabled(): boolean {
		return this.auxEnabled;
	}

	isAuxReporting(): boolean {
		return this.auxReporting;
	}

	hasPendingAuxBytes(): boolean {
		for (let i = 0; i < this.kbdQueue.length; i++) {
			if (this.kbdQueue[i].isAux) return true;
		}
		return false;
	}

	getAuxReportingEpoch(): number {
		return this.auxReportingEpoch;
	}

	// True when the 8042 holds no unread byte and waits for no command parameter, the state a
	// snapshot must be captured in so the guest's INT 9 handler has nothing half-read on resume.
	isKeyboardControllerIdle(): boolean {
		return this.kbdQueue.length === 0 && this.kbdExpectParam === 0 && this.kbdPendingCommand === 0;
	}

	// Snapshot restore repair for the legacy 8259 pair and the 8042. Clears in-service bits
	// when `cpuIdle` says no interrupt handler can still be running (BSP halted with IF=1):
	// freegem.vds.br was captured with IRQ 14 in service after FreeDOS chained it to the BIOS
	// default IRET, and the stale IRQ 2 cascade bit then blocked IRQ 12 (CuteMouse) forever.
	// Re-raises IRQ 1/12 for a byte already waiting in the 8042 output buffer, since the
	// edge that announced it is gone once its IRR bit was consumed before the capture.
	// Returns the cleared master ISR bits in bits 0-7 and slave ISR bits in bits 8-15.
	repairInterruptStateAfterRestore(cpuIdle: boolean): number {
		let cleared = 0;
		if (cpuIdle) {
			cleared = (this.picMaster.isr & 0xFF) | ((this.picSlave.isr & 0xFF) << 8);
			this.picMaster.isr = 0;
			this.picSlave.isr = 0;
		}
		// 0xF0-0xFF are output-port pulses, never commands awaiting a data byte; older code
		// recorded the no-op 0xFF pulse as pending (freedos.vds.br, msdos622.vds.br)
		if (this.kbdPendingCommand >= 0xF0) this.kbdPendingCommand = 0;
		if (this.kbdQueue.length > 0) {
			const head = this.kbdQueue[0];
			if (head.isAux) {
				if ((this.picSlave.irr & 0x10) === 0 && (this.picSlave.isr & 0x10) === 0) this.raise8042Irq(true);
			} else if ((this.picMaster.irr & 0x02) === 0 && (this.picMaster.isr & 0x02) === 0) {
				this.raise8042Irq(false);
			}
		}
		return cleared;
	}

	// Programmatically configure the 8042 PS/2 auxiliary mouse port (used by INT 15h AH=C2h
	// and legacy Win9x snapshot restore when BIOS C2h previously stubbed aux enablement).
	setPs2AuxState(enabled: boolean, reporting: boolean, irq12Enabled?: boolean): void {
		const prevReporting = this.auxReporting;
		this.auxEnabled = enabled;
		this.auxReporting = reporting;
		if (enabled) {
			this.kbdCommandByte &= ~0x20;
		} else {
			this.kbdCommandByte |= 0x20;
		}
		if (irq12Enabled === true) {
			this.kbdCommandByte |= 0x02;
		} else if (irq12Enabled === false) {
			this.kbdCommandByte &= ~0x02;
		}
		if (reporting && !prevReporting) {
			this.auxReportingEpoch++;
		}
		this.auxFrac.reset();
	}

	enablePs2AuxMouse(): void {
		this.setPs2AuxState(true, true, true);
	}

	private handlePs2AuxByte(val: number): void {
		if (this.auxExpectParam !== 0) {
			const cmd = this.auxExpectParam;
			this.auxExpectParam = 0;
			if (cmd === 0xF3) {
				this.auxSampleRate = val;
				this.auxRateHistory.push(val & 0xFF);
				if (this.auxRateHistory.length > 3) this.auxRateHistory.shift();
				const [a, b, c] = this.auxRateHistory;
				if (a === 200 && b === 100 && c === 80) this.auxDeviceId = 3;
			} else if (cmd === 0xE8) {
				this.auxResolution = val & 0x03;
			}
			this.enqueue8042(0xFA, true);
			return;
		}

		switch (val) {
			case 0xFF: // Reset
				this.auxReporting = false;
				this.auxDeviceId = 0;
				this.auxRateHistory = [];
				this.auxSampleRate = 100;
				this.auxResolution = 2;
				this.auxScaling21 = false;
				this.auxRemoteMode = false;
				this.auxFrac.reset();
				this.enqueue8042(0xFA, true);
				this.enqueue8042(0xAA, true);
				this.enqueue8042(0x00, true);
				break;
			case 0xF6: // Set Defaults
				this.auxReporting = false;
				this.auxSampleRate = 100;
				this.auxResolution = 2;
				this.auxScaling21 = false;
				this.auxRemoteMode = false;
				this.auxFrac.reset();
				this.enqueue8042(0xFA, true);
				break;
			case 0xF5: // Disable Data Reporting
				this.auxReporting = false;
				this.auxFrac.reset();
				this.enqueue8042(0xFA, true);
				break;
			case 0xF4: // Enable Data Reporting
				if (!this.auxReporting) {
					this.auxReportingEpoch++;
				}
				this.auxReporting = true;
				this.auxFrac.reset();
				this.enqueue8042(0xFA, true);
				break;
			case 0xF3: // Set Sample Rate (1 parameter byte)
			case 0xE8: // Set Resolution (1 parameter byte)
				this.auxExpectParam = val;
				this.enqueue8042(0xFA, true);
				break;
			case 0xF2: // Get Device ID (0x00 standard PS/2 mouse, 0x03 IntelliMouse wheel)
				this.enqueue8042(0xFA, true);
				this.enqueue8042(this.auxDeviceId, true);
				break;
			case 0xF0: // Set Remote Mode
				this.auxRemoteMode = true;
				this.enqueue8042(0xFA, true);
				break;
			case 0xEA: // Set Stream Mode
				this.auxRemoteMode = false;
				this.enqueue8042(0xFA, true);
				break;
			case 0xEB: // Read Data
				this.enqueue8042(0xFA, true);
				this.enqueue8042(0x08 | (this.auxButtons & 0x07), true);
				this.enqueue8042(0x00, true);
				this.enqueue8042(0x00, true);
				if (this.auxDeviceId === 3) this.enqueue8042(0x00, true);
				break;
			case 0xE9: { // Status Request
				const status =
					(this.auxRemoteMode ? 0x40 : 0) |
					(this.auxReporting ? 0x20 : 0) |
					(this.auxScaling21 ? 0x10 : 0) |
					(this.auxButtons & 0x07);
				this.enqueue8042(0xFA, true);
				this.enqueue8042(status, true);
				this.enqueue8042(this.auxResolution, true);
				this.enqueue8042(this.auxSampleRate, true);
				break;
			}
			case 0xE7: // Set Scaling 2:1
				this.auxScaling21 = true;
				this.enqueue8042(0xFA, true);
				break;
			case 0xE6: // Set Scaling 1:1
				this.auxScaling21 = false;
				this.enqueue8042(0xFA, true);
				break;
			default:
				this.enqueue8042(0xFA, true);
				break;
		}
	}

	// Hardware I/O port bus
	in8(port: number): number {
		port &= 0xFFFF;
		// ISA POST / I/O delay ports (0x80, 0xED): zero-cost no-op fast path.
		if (port === 0x80 || port === 0xED) return 0xFF;
		// PIC 8259A
		if (port === 0x20) return this.picMaster.readCommand();
		if (port === 0x21) return this.picMaster.readData();
		if (port === 0xA0) return this.picSlave.readCommand();
		if (port === 0xA1) return this.picSlave.readData();

		// PIT 8253
		if (port >= 0x40 && port <= 0x42) return this.pit.readChannel(port - 0x40);

		// Keyboard / PS/2 Mouse 8042
		if (port === 0x60) {
			if (this.kbdQueue.length > 0) {
				const entry = this.kbdQueue.shift()!;
				this.kbdLastByte = entry.byte;
				this.kbdLastIsAux = entry.isAux;
				if (this.kbdQueue.length > 0) {
					if (this.kbdQueue[0].isAux && !this.isAuxIrqDeliverable()) {
						const kbdIdx = this.kbdQueue.findIndex((item) => !item.isAux);
						if (kbdIdx > 0) {
							const [kbdEntry] = this.kbdQueue.splice(kbdIdx, 1);
							this.kbdQueue.unshift(kbdEntry);
						}
					} else if (!this.kbdQueue[0].isAux && !this.isKbdIrqDeliverable()) {
						const auxIdx = this.kbdQueue.findIndex((item) => item.isAux);
						if (auxIdx > 0) {
							const [auxEntry] = this.kbdQueue.splice(auxIdx, 1);
							this.kbdQueue.unshift(auxEntry);
						}
					}
					this.raise8042Irq(this.kbdQueue[0].isAux);
				}
			}
			return this.kbdLastByte;
		}
		if (port === 0x61) {
			this.refreshToggle ^= 0x10;
			if ((this.port61 & 0x01) !== 0) {
				this.pit.tickChannel2(17);
			}
			const out2 = this.pit.isChannel2High() ? 0x20 : 0x00;
			return (this.port61 & 0x0F) | this.refreshToggle | out2;
		}
		if (port === 0x64) {
			const hasData = this.kbdQueue.length > 0;
			const isAux = hasData && this.kbdQueue[0].isAux;
			return (hasData ? 0x01 : 0x00) | (isAux ? 0x20 : 0x00) | 0x14;
		}

		// CMOS / RTC
		if (port === 0x71) {
			return this.readCmos(this.cmosIndex);
		}

		// Fast A20 gate
		if (port === 0x92) {
			return this.a20Enabled ? 0x02 : 0x00;
		}

		// VGA / CGA / EGA
		if (this.video !== null && port >= 0x3B0 && port <= 0x3DF) {
			return this.video.in8(port);
		}

		// 82077AA Floppy Disk Controller (0x3F0..0x3F5, 0x3F7; 0x3F6 belongs to Primary IDE)
		if (port >= 0x3F0 && port <= 0x3F7 && port !== 0x3F6) {
			return this.readFdcPort(port);
		}

		// Registered I/O devices (IDE, Bochs VBE, PCI, etc.)
		const io = this.findIoHandler(port);
		if (io !== null && io.in8) {
			return io.in8(port) & 0xFF;
		}

		return 0xFF;
	}

	out8(port: number, value: number): void {
		port &= 0xFFFF;
		// ISA POST / I/O delay ports (0x80, 0xED): zero-cost no-op fast path.
		if (port === 0x80 || port === 0xED) return;
		const v = value & 0xFF;

		// PIC 8259A
		if (port === 0x20) { this.picMaster.writeCommand(v); return; }
		if (port === 0x21) { this.picMaster.writeData(v); this.tick8042(); return; }
		if (port === 0xA0) {
			this.picSlave.writeCommand(v);
			if ((this.picSlave.irr & ~this.picSlave.imr & 0xFF) !== 0) {
				this.picMaster.irr |= 0x04;
			} else {
				this.picMaster.irr &= ~0x04;
			}
			return;
		}
		if (port === 0xA1) {
			this.picSlave.writeData(v);
			if ((this.picSlave.irr & ~this.picSlave.imr & 0xFF) !== 0) {
				this.picMaster.irr |= 0x04;
			} else {
				this.picMaster.irr &= ~0x04;
			}
			this.tick8042();
			return;
		}

		// PIT 8253
		if (port >= 0x40 && port <= 0x42) { this.pit.writeChannel(port - 0x40, v); return; }
		if (port === 0x43) { this.pit.writeControl(v); return; }

		// Keyboard / PS/2 Mouse 8042 / PPI
		if (port === 0x60) {
			const cmd = this.kbdPendingCommand;
			this.kbdPendingCommand = 0;
			if (cmd === 0x60) {
				this.kbdCommandByte = v;
				this.auxEnabled = (v & 0x20) === 0;
				if (this.kbdQueue.length > 0) {
					this.raise8042Irq(this.kbdQueue[0].isAux);
				}
				return;
			}
			if (cmd === 0xD1) {
				this.a20Enabled = (v & 0x02) !== 0;
				return;
			}
			if (cmd === 0xD2) {
				this.enqueue8042(v, false);
				return;
			}
			if (cmd === 0xD3) {
				this.enqueue8042(v, true);
				return;
			}
			if (cmd === 0xD4) {
				this.handlePs2AuxByte(v);
				return;
			}
			// Direct write to keyboard device (port 1): acknowledge standard commands
			if (this.kbdExpectParam !== 0) {
				const paramCmd = this.kbdExpectParam;
				this.kbdExpectParam = 0;
				this.enqueue8042(0xFA, false);
				if (paramCmd === 0xF0 && v === 0x00) {
					// Query current scancode set -> Set 2 (translated to Set 1 when xlate bit is set)
					this.enqueue8042(0x02, false);
				}
				return;
			}
			if (v === 0xFF) {
				this.enqueue8042(0xFA, false);
				this.enqueue8042(0xAA, false);
			} else if (v === 0xF2) {
				this.enqueue8042(0xFA, false);
				this.enqueue8042(0xAB, false);
				// When 8042 scancode translation (bit 6) is enabled, Set 2 ID byte 0x83 translates to 0x41
				this.enqueue8042((this.kbdCommandByte & 0x40) !== 0 ? 0x41 : 0x83, false);
			} else if (v === 0xEE) {
				this.enqueue8042(0xEE, false);
			} else if (v === 0xED || v === 0xF0 || v === 0xF3) {
				this.kbdExpectParam = v;
				this.enqueue8042(0xFA, false);
			} else {
				this.enqueue8042(0xFA, false);
			}
			return;
		}
		if (port === 0x61) {
			this.port61 = v;
			return;
		}
		if (port === 0x64) {
			this.kbdPendingCommand = 0;

			// 0xF0..0xFF pulse the output port lines, and a pulse with bit 0 clear drives the cpu
			// reset line (0xFE is the classic reboot that Windows HalpReboot falls back to)
			if ((v & 0xF0) === 0xF0 && (v & 0x01) === 0) {
				this.onSystemReset?.();
				return;
			}
			switch (v) {
				case 0x20: // Read command byte
					this.enqueue8042(this.kbdCommandByte, false);
					break;
				case 0xC0: // Read controller input port
					this.enqueue8042(0x80, false);
					break;
				case 0xD0: // Read controller output port
					this.enqueue8042(0x01 | (this.a20Enabled ? 0x02 : 0x00), false);
					break;
				case 0x60: // Write command byte
				case 0xD1: // Write controller output port
				case 0xD2: // Write keyboard output buffer
				case 0xD3: // Write aux output buffer
				case 0xD4: // Write byte to aux device
					this.kbdPendingCommand = v;
					break;
				case 0xA7: // Disable aux port
					this.auxEnabled = false;
					this.kbdCommandByte |= 0x20;
					break;
				case 0xA8: // Enable aux port
					this.auxEnabled = true;
					this.kbdCommandByte &= ~0x20;
					if (this.kbdQueue.length > 0 && this.kbdQueue[0].isAux) {
						this.raise8042Irq(true);
					}
					break;
				case 0xA9: // Test aux port
				case 0xAB: // Test keyboard port
					this.enqueue8042(0x00, false);
					break;
				case 0xAA: // Controller self-test
					this.enqueue8042(0x55, false);
					break;
				case 0xAD: // Disable keyboard
					this.kbdCommandByte |= 0x10;
					break;
				case 0xAE: // Enable keyboard
					this.kbdCommandByte &= ~0x10;
					if (this.kbdQueue.length > 0 && !this.kbdQueue[0].isAux) {
						this.raise8042Irq(false);
					}
					break;
				case 0xDD:
					this.a20Enabled = false;
					break;
				case 0xDF:
					this.a20Enabled = true;
					break;
				default:
					if (v < 0xF0) {
						this.kbdPendingCommand = v;
					}
					break;
			}
			return;
		}

		// CMOS / RTC
		if (port === 0x70) {
			this.cmosIndex = v & 0x7F;
			return;
		}
		if (port === 0x71) {
			this.cmosRam[this.cmosIndex] = v;
			return;
		}

		// Fast A20 gate
		if (port === 0x92) {
			this.a20Enabled = (v & 0x02) !== 0;

			// bit 0 is the fast init (cpu reset) line of system control port a
			if ((v & 0x01) !== 0) this.onSystemReset?.();
			return;
		}

		// VGA / CGA / EGA
		if (this.video !== null && port >= 0x3B0 && port <= 0x3DF) {
			this.video.out8(port, v);
			return;
		}

		// 82077AA Floppy Disk Controller (0x3F0..0x3F5, 0x3F7; 0x3F6 belongs to Primary IDE)
		if (port >= 0x3F0 && port <= 0x3F7 && port !== 0x3F6) {
			this.writeFdcPort(port, v);
			return;
		}

		// Registered I/O devices
		const io = this.findIoHandler(port);
		if (io !== null && io.out8) {
			io.out8(port, v);
		}
	}

	in16(port: number): number {
		port &= 0xFFFF;
		const io = this.findIoHandler(port);
		if (io !== null && io.in16) {
			return io.in16(port) & 0xFFFF;
		}
		return this.in8(port) | (this.in8((port + 1) & 0xFFFF) << 8);
	}

	out16(port: number, value: number): void {
		port &= 0xFFFF;
		const v = value & 0xFFFF;
		const io = this.findIoHandler(port);
		if (io !== null && io.out16) {
			io.out16(port, v);
			return;
		}
		this.out8(port, v & 0xFF);
		this.out8((port + 1) & 0xFFFF, (v >> 8) & 0xFF);
	}

	in32(port: number): number {
		port &= 0xFFFF;
		const io = this.findIoHandler(port);
		if (io !== null && io.in32) {
			return io.in32(port) >>> 0;
		}
		return (this.in16(port) | (this.in16((port + 2) & 0xFFFF) << 16)) >>> 0;
	}

	out32(port: number, value: number): void {
		port &= 0xFFFF;
		const v = value >>> 0;
		const io = this.findIoHandler(port);
		if (io !== null && io.out32) {
			io.out32(port, v);
			return;
		}
		this.out16(port, v & 0xFFFF);
		this.out16((port + 2) & 0xFFFF, (v >>> 16) & 0xFFFF);
	}

	private fdcReset(): void {
		this.fdcCmd = 0;
		this.fdcParamExpected = 0;
		this.fdcParams.length = 0;
		this.fdcResult.length = 0;
		this.fdcSenseQueue.length = 0;
		this.fdcCyl.fill(0);
		for (let d = 0; d < 4; d++) {
			this.fdcSenseQueue.push([0xC0 | d, 0x00]);
		}
		if ((this.fdcDor & 0x08) !== 0) {
			this.raiseIrq(6);
		}
	}

	private readFdcPort(port: number): number {
		switch (port) {
			case 0x3F2:
				return this.fdcDor;
			case 0x3F4:
				if (this.fdcResult.length > 0) return 0xD0; // RQM | DIO | CB
				if (this.fdcParamExpected > 0) return 0x90; // RQM | CB
				return 0x80; // RQM
			case 0x3F5:
				return this.fdcResult.length > 0 ? this.fdcResult.shift()! : 0x00;
			case 0x3F7:
				return 0x00; // DIR: floppy present, disk unchanged
			default:
				return 0x00;
		}
	}

	private writeFdcPort(port: number, v: number): void {
		switch (port) {
			case 0x3F2: {
				const prevReset = (this.fdcDor & 0x04) !== 0;
				const nextReset = (v & 0x04) !== 0;
				this.fdcDor = v;
				if (!prevReset && nextReset) {
					this.fdcReset();
				} else if (!nextReset) {
					this.fdcCmd = 0;
					this.fdcParamExpected = 0;
					this.fdcParams.length = 0;
					this.fdcResult.length = 0;
				}
				break;
			}
			case 0x3F4:
				// DSR: bit 7 triggers software reset
				if ((v & 0x80) !== 0) {
					this.fdcReset();
				}
				break;
			case 0x3F5:
				this.writeFdcData(v);
				break;
			case 0x3F7:
				this.fdcCcr = v;
				break;
			default:
				break;
		}
	}

	private writeFdcData(v: number): void {
		if (this.fdcParamExpected > 0) {
			this.fdcParams.push(v);
			if (this.fdcParams.length >= this.fdcParamExpected) {
				const cmd = this.fdcCmd;
				const params = this.fdcParams.slice();
				this.fdcParamExpected = 0;
				this.fdcParams.length = 0;
				this.executeFdcCommand(cmd, params);
			}
			return;
		}

		this.fdcResult.length = 0;
		this.fdcParams.length = 0;
		this.fdcCmd = v;
		const op = v & 0x1F;
		switch (op) {
			case 0x03: // SPECIFY (2 params)
			case 0x0F: // SEEK (2 params)
				this.fdcParamExpected = 2;
				break;
			case 0x04: // SENSE DRIVE STATUS (1 param)
			case 0x07: // RECALIBRATE (1 param)
				this.fdcParamExpected = 1;
				break;
			case 0x13: // CONFIGURE (3 params)
				this.fdcParamExpected = 3;
				break;
			default:
				this.executeFdcCommand(v, []);
				break;
		}
	}

	private executeFdcCommand(cmd: number, params: number[]): void {
		const op = cmd & 0x1F;
		switch (op) {
			case 0x08: { // SENSE INTERRUPT STATUS
				if (this.fdcSenseQueue.length > 0) {
					const [st0, pcn] = this.fdcSenseQueue.shift()!;
					this.fdcResult.push(st0, pcn);
				} else {
					this.fdcResult.push(0x80);
				}
				break;
			}
			case 0x10: // VERSION
				this.fdcResult.push(0x90);
				break;
			case 0x03: // SPECIFY (no result)
			case 0x13: // CONFIGURE (no result)
				break;
			case 0x07: { // RECALIBRATE
				const drive = params[0] & 0x03;
				this.fdcCyl[drive] = 0;
				this.fdcSenseQueue.push([0x20 | drive, 0x00]);
				if ((this.fdcDor & 0x08) !== 0) {
					this.raiseIrq(6);
				}
				break;
			}
			case 0x0F: { // SEEK
				const drive = params[0] & 0x03;
				const cyl = params[1] & 0xFF;
				this.fdcCyl[drive] = cyl;
				this.fdcSenseQueue.push([0x20 | drive, cyl]);
				if ((this.fdcDor & 0x08) !== 0) {
					this.raiseIrq(6);
				}
				break;
			}
			case 0x04: { // SENSE DRIVE STATUS (ST3 bit 4 = Track 0)
				const drive = params[0] & 0x03;
				const trk0 = (drive === 0 && this.fdcCyl[drive] === 0) ? 0x10 : 0x00;
				this.fdcResult.push(0x28 | trk0 | (params[0] & 0x07));
				break;
			}
			case 0x0E: // DUMPREG
				for (let i = 0; i < 10; i++) {
					this.fdcResult.push(0x00);
				}
				break;
			case 0x14: // LOCK (0x94) / UNLOCK (0x14)
				this.fdcResult.push((cmd & 0x80) !== 0 ? 0x10 : 0x00);
				break;
			default:
				this.fdcResult.push(0x80); // Invalid command
				break;
		}
	}

	// Advance MC146818 RTC periodic / update-ended interrupt (IRQ 8) when enabled in Status B.
	tickRtc(): boolean {
		const regB = this.cmosRam[0x0B];
		let flags = 0;
		if ((regB & 0x40) !== 0) flags |= 0x40; // PIE -> PF
		if ((regB & 0x10) !== 0) flags |= 0x10; // UIE -> UF
		if (flags !== 0) {
			this.cmosRam[0x0C] |= 0x80 | flags; // IRQF | PF/UF
			this.raiseIrq(8);
			return true;
		}
		return false;
	}

	private readCmos(reg: number): number {
		const now = new Date();
		switch (reg) {
			case 0x00: return toBcd(now.getSeconds());
			case 0x02: return toBcd(now.getMinutes());
			case 0x04: return toBcd(now.getHours());
			case 0x06: return now.getDay() + 1;
			case 0x07: return toBcd(now.getDate());
			case 0x08: return toBcd(now.getMonth() + 1);
			case 0x09: return toBcd(now.getFullYear() % 100);
			case 0x0A: {
				// Bit 7 = UIP (Update In Progress): assert briefly at the end of each second
				// so Windows HAL RTC calibration loops observe the 0 -> 1 -> 0 UIP edge.
				const uip = now.getMilliseconds() >= 985 ? 0x80 : 0x00;
				return (this.cmosRam[0x0A] & 0x7F) | uip;
			}
			case 0x0C: {
				const v = this.cmosRam[0x0C];
				this.cmosRam[0x0C] = 0;
				return v;
			}
			case 0x32:
			case 0x37: return toBcd(Math.floor(now.getFullYear() / 100));
			default: return this.cmosRam[reg & 0x7F];
		}
	}

	exportState(): {
		ramSize: number;
		memoryMb: number;
		a20Enabled: boolean;
		picMaster: ReturnType<Pic8259['exportState']>;
		picSlave: ReturnType<Pic8259['exportState']>;
		pit: ReturnType<Pit8253['exportState']>;
		kbd: {
			queue: KbdQueueEntry[];
			lastByte: number;
			lastIsAux: boolean;
			pendingCommand: number;
			// optional: snapshots before 2026-12-11 did not record it
			expectParam?: number;
			commandByte: number;
			auxEnabled: boolean;
			auxReporting: boolean;
			auxSampleRate: number;
			auxResolution: number;
			auxScaling21: boolean;
			auxRemoteMode: boolean;
			auxExpectParam: number;
			auxButtons: number;
			// optional: snapshots before 2026-12-12 have a 3-byte mouse
			auxDeviceId?: number;
		};
		port61: number;
		refreshToggle: number;
		cmosIndex: number;
		cmosRam: number[];
		fdc: {
			dor: number;
			ccr: number;
			cmd: number;
			paramExpected: number;
			params: number[];
			result: number[];
			senseQueue: Array<[number, number]>;
			cyl: number[];
		};
	} {
		return {
			ramSize: this.ramSize,
			memoryMb: this.memoryMb,
			a20Enabled: this.a20Enabled,
			picMaster: this.picMaster.exportState(),
			picSlave: this.picSlave.exportState(),
			pit: this.pit.exportState(),
			kbd: {
				queue: this.kbdQueue.map((e) => ({ byte: e.byte & 0xFF, isAux: Boolean(e.isAux) })),
				lastByte: this.kbdLastByte & 0xFF,
				lastIsAux: this.kbdLastIsAux,
				pendingCommand: this.kbdPendingCommand & 0xFF,
				expectParam: this.kbdExpectParam & 0xFF,
				commandByte: this.kbdCommandByte & 0xFF,
				auxEnabled: this.auxEnabled,
				auxReporting: this.auxReporting,
				auxSampleRate: this.auxSampleRate,
				auxResolution: this.auxResolution,
				auxScaling21: this.auxScaling21,
				auxRemoteMode: this.auxRemoteMode,
				auxExpectParam: this.auxExpectParam,
				auxButtons: this.auxButtons,
				auxDeviceId: this.auxDeviceId,
			},
			port61: this.port61 & 0xFF,
			refreshToggle: this.refreshToggle & 0xFF,
			cmosIndex: this.cmosIndex & 0x7F,
			cmosRam: Array.from(this.cmosRam),
			fdc: {
				dor: this.fdcDor & 0xFF,
				ccr: this.fdcCcr & 0xFF,
				cmd: this.fdcCmd & 0xFF,
				paramExpected: this.fdcParamExpected,
				params: this.fdcParams.slice(),
				result: this.fdcResult.slice(),
				senseQueue: this.fdcSenseQueue.map(([a, b]): [number, number] => [a & 0xFF, b & 0xFF]),
				cyl: Array.from(this.fdcCyl),
			},
		};
	}

	importState(state: ReturnType<DosMemory['exportState']>): void {
		this.a20Enabled = Boolean(state.a20Enabled);
		this.picMaster.importState(state.picMaster);
		this.picSlave.importState(state.picSlave);
		this.pit.importState(state.pit);
		this.kbdQueue.length = 0;
		for (const e of state.kbd.queue) {
			this.kbdQueue.push({ byte: e.byte & 0xFF, isAux: Boolean(e.isAux) });
		}
		this.kbdLastByte = state.kbd.lastByte & 0xFF;
		this.kbdLastIsAux = Boolean(state.kbd.lastIsAux);
		this.kbdPendingCommand = state.kbd.pendingCommand & 0xFF;
		this.kbdExpectParam = (state.kbd.expectParam ?? 0) & 0xFF;
		this.kbdCommandByte = state.kbd.commandByte & 0xFF;
		this.auxEnabled = Boolean(state.kbd.auxEnabled);
		this.auxReporting = Boolean(state.kbd.auxReporting);
		this.auxSampleRate = state.kbd.auxSampleRate;
		this.auxResolution = state.kbd.auxResolution;
		this.auxScaling21 = Boolean(state.kbd.auxScaling21);
		this.auxRemoteMode = Boolean(state.kbd.auxRemoteMode);
		this.auxExpectParam = state.kbd.auxExpectParam;
		this.auxButtons = state.kbd.auxButtons;
		this.auxDeviceId = state.kbd.auxDeviceId === 3 ? 3 : 0;
		this.auxRateHistory = [];
		this.auxFrac.reset();
		this.auxReportingEpoch++;
		this.port61 = state.port61 & 0xFF;
		this.refreshToggle = state.refreshToggle & 0xFF;
		this.cmosIndex = state.cmosIndex & 0x7F;
		for (let i = 0; i < 128; i++) {
			this.cmosRam[i] = (state.cmosRam[i] ?? 0) & 0xFF;
		}
		this.fdcDor = state.fdc.dor & 0xFF;
		this.fdcCcr = state.fdc.ccr & 0xFF;
		this.fdcCmd = state.fdc.cmd & 0xFF;
		this.fdcParamExpected = state.fdc.paramExpected;
		this.fdcParams.length = 0;
		this.fdcParams.push(...state.fdc.params);
		this.fdcResult.length = 0;
		this.fdcResult.push(...state.fdc.result);
		this.fdcSenseQueue.length = 0;
		for (const [a, b] of state.fdc.senseQueue) {
			this.fdcSenseQueue.push([a & 0xFF, b & 0xFF]);
		}
		for (let i = 0; i < 4; i++) {
			this.fdcCyl[i] = (state.fdc.cyl[i] ?? 0) & 0xFF;
		}
		this.clearJitCodePages();
		this.smcVersion = (this.smcVersion + 1) | 0;
	}
}
