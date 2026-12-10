// vibeDOS real-mode 1 MiB + HMA memory, DOSBox-style HLE callback ROM, and PC I/O port bus.

export const CONVENTIONAL_END = 0xA0000;
export const VRAM_START = 0xA0000;
export const VRAM_END = 0xC0000;
export const BIOS_ROM_SEG = 0xF000;
export const CALLBACK_BASE_OFF = 0x1000;
export const CALLBACK_STRIDE = 8;
export const TOTAL_RAM_SIZE = 0x110000; // 1 MiB + 64 KiB HMA (minimum real-mode size)
export const DEFAULT_MEMORY_MB = 16;
export const MAX_MEMORY_MB = 256;

// BIOS Data Area (0x0040:0x0000 -> physical 0x0400)
export const BDA_BASE = 0x0400;
export const BDA_EQUIPMENT = 0x0410;
export const BDA_MEM_KB = 0x0413;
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
export const BDA_KBD_BUF_PTR_START = 0x0480;
export const BDA_KBD_BUF_PTR_END = 0x0482;
export const BDA_VIDEO_ROWS_MINUS1 = 0x0484;
export const BDA_VIDEO_CHAR_HEIGHT = 0x0485;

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
}

interface PitChannel {
	reload: number;
	count: number;
	mode: number;
	accessMode: number;
	latched: number | null;
	readHigh: boolean;
	writeHigh: boolean;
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
			readHigh: false,
			writeHigh: false,
		};
	}

	private advanceChannel(chIdx: number, cycles: number): boolean {
		const ch = this.channels[chIdx];
		const reload = ch.reload > 0 ? ch.reload : 0x10000;
		ch.count -= cycles;
		if (ch.count <= 0) {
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

	writeControl(val: number): void {
		const chIdx = (val >> 6) & 0x03;
		if (chIdx === 3) {
			// 8254 Read-Back Command: bit 5 = 0 latches count for selected channels (bits 1..3).
			if ((val & 0x20) === 0) {
				for (let i = 0; i < 3; i++) {
					if ((val & (2 << i)) !== 0) {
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
		ch.readHigh = false;
		ch.writeHigh = false;
	}

	writeChannel(chIdx: number, val: number): void {
		const ch = this.channels[chIdx];
		val &= 0xFF;
		if (ch.accessMode === 1) {
			ch.reload = (ch.reload & 0xFF00) | val;
			ch.count = ch.reload === 0 ? 0x10000 : ch.reload;
		} else if (ch.accessMode === 2) {
			ch.reload = (ch.reload & 0x00FF) | (val << 8);
			ch.count = ch.reload === 0 ? 0x10000 : ch.reload;
		} else {
			if (!ch.writeHigh) {
				ch.reload = (ch.reload & 0xFF00) | val;
				ch.writeHigh = true;
			} else {
				ch.reload = (ch.reload & 0x00FF) | (val << 8);
				ch.count = ch.reload === 0 ? 0x10000 : ch.reload;
				ch.writeHigh = false;
			}
		}
	}

	readChannel(chIdx: number): number {
		const ch = this.channels[chIdx];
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
}

function toBcd(n: number): number {
	return (((Math.floor(n / 10) % 10) << 4) | (n % 10)) & 0xFF;
}

export interface DosMemoryOptions {
	shared?: boolean;
	buffer?: ArrayBuffer | SharedArrayBuffer;
	memoryMb?: number;
}

export class DosMemory {
	readonly backingBuffer: ArrayBuffer | SharedArrayBuffer;
	readonly isShared: boolean;
	readonly ramSize: number;
	readonly ramSizeMinus1: number;
	readonly ramSizeMinus3: number;
	readonly memoryMb: number;
	readonly ram: Uint8Array;
	readonly ramView: DataView;
	readonly ram16: Uint16Array;
	readonly ram32: Uint32Array;
	a20Enabled = true;
	hasLowMmio = false;
	hasJitPages = false;
	readonly jitCodePages: Uint8Array;
	readonly jitCodeLines = new Uint8Array(8192);
	smcVersion = 0;

	readonly picMaster = new Pic8259(0x08);
	readonly picSlave = new Pic8259(0x70);
	readonly pit = new Pit8253();

	video: VideoMemoryDevice | null = null;

	// Registered MMIO regions (e.g., Bochs VBE LFB at 0xE0000000, APIC, PCI BARs)
	private readonly mmioRegions: MmioRegion[] = [];

	// Registered I/O port handlers (e.g., IDE, Bochs VBE, PCI)
	private readonly ioPortRanges: IoPortRange[] = [];

	// Keyboard and PS/2 auxiliary mouse 8042 controller state
	private readonly kbdQueue: KbdQueueEntry[] = [];
	private kbdLastByte = 0;
	private kbdLastIsAux = false;
	private kbdPendingCommand = 0;
	private kbdCommandByte = 0x45; // bit0=IRQ1, bit1=IRQ12, bit2=SYS, bit4=kbdDis, bit5=auxDis, bit6=xlate
	private auxEnabled = false;
	private auxReporting = false;
	private auxSampleRate = 100;
	private auxResolution = 2;
	private auxScaling21 = false;
	private auxRemoteMode = false;
	private auxExpectParam = 0;
	private auxButtons = 0;

	// Port 0x61 (PPI / PC Speaker / RAM refresh toggle)
	private port61 = 0x00;
	private refreshToggle = 0;

	// CMOS / RTC (ports 0x70 / 0x71)
	private cmosIndex = 0;
	private readonly cmosRam = new Uint8Array(128);

	// DOSBox-style HLE callbacks indexed by callback ID (0..255)
	private readonly callbacks = new Map<number, CallbackHandler>();

	constructor(options?: DosMemoryOptions) {
		if (options?.buffer) {
			if (options.buffer.byteLength < TOTAL_RAM_SIZE) {
				throw new Error(
					`DosMemory buffer too small: ${options.buffer.byteLength} < ${TOTAL_RAM_SIZE}`,
				);
			}
			this.ramSize = options.buffer.byteLength;
			this.memoryMb = Math.max(1, Math.floor(this.ramSize / (1024 * 1024)));
			this.backingBuffer = options.buffer;
			this.isShared =
				typeof SharedArrayBuffer !== 'undefined' &&
				options.buffer instanceof SharedArrayBuffer;
		} else {
			const reqMb = options?.memoryMb ?? DEFAULT_MEMORY_MB;
			if (!Number.isFinite(reqMb) || reqMb < 1 || reqMb > MAX_MEMORY_MB) {
				throw new Error(`DosMemory memoryMb out of range (1..${MAX_MEMORY_MB}): ${reqMb}`);
			}
			const clampedMb = Math.floor(reqMb);
			this.memoryMb = clampedMb;
			this.ramSize = Math.max(TOTAL_RAM_SIZE, clampedMb * 1024 * 1024);
			if (options?.shared && typeof SharedArrayBuffer !== 'undefined') {
				this.backingBuffer = new SharedArrayBuffer(this.ramSize);
				this.isShared = true;
			} else {
				this.backingBuffer = new ArrayBuffer(this.ramSize);
				this.isShared = false;
			}
		}
		this.ramSizeMinus1 = this.ramSize - 1;
		this.ramSizeMinus3 = this.ramSize - 3;
		this.ram = new Uint8Array(this.backingBuffer, 0, this.ramSize);
		this.ramView = new DataView(this.backingBuffer, 0, this.ramSize);
		this.ram16 = new Uint16Array(this.backingBuffer, 0, this.ramSize >>> 1);
		this.ram32 = new Uint32Array(this.backingBuffer, 0, this.ramSize >>> 2);
		this.jitCodePages = new Uint8Array(this.ramSize >>> 12);
		this.initBda();
		this.initCmos();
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
		// Equipment word: floppy present, color 80x25, 1 floppy drive, PS/2/mouse
		this.write16(BDA_EQUIPMENT, 0x0025);
		// Conventional memory: 640 KB
		this.write16(BDA_MEM_KB, 640);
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
				this.smcVersion++;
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
				this.smcVersion++;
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
				this.smcVersion++;
			}
			return;
		}
		this.writePhys32Slow(addr, a, value >>> 0);
	}

	private readPhys8Slow(a: number): number {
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
				this.smcVersion++;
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
				this.smcVersion++;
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
				this.smcVersion++;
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

	// DOSBox-style HLE callback registration in BIOS ROM (F000:1000 + id * 8).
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
			this.picMaster.raiseIrq(2);
		}
	}

	private enqueue8042(byte: number, isAux: boolean): void {
		const wasEmpty = this.kbdQueue.length === 0;
		this.kbdQueue.push({ byte: byte & 0xFF, isAux });
		if (wasEmpty) {
			this.raise8042Irq(isAux);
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

	// Queue a standard 3-byte PS/2 mouse movement/button packet and raise IRQ 12.
	pushPs2MousePacket(dx: number, dy: number, buttons: number): void {
		const b = buttons & 0x07;
		this.auxButtons = b;
		if (!this.auxEnabled || !this.auxReporting) return;

		const rx = Math.trunc(dx);
		const ry = Math.trunc(dy);
		const xOverflow = rx > 255 || rx < -256 ? 0x40 : 0;
		const yOverflow = ry > 255 || ry < -256 ? 0x80 : 0;
		const cx = Math.max(-256, Math.min(255, rx));
		const cy = Math.max(-256, Math.min(255, ry));
		const xSign = cx < 0 ? 0x10 : 0;
		const ySign = cy < 0 ? 0x20 : 0;

		const b0 = 0x08 | b | xSign | ySign | xOverflow | yOverflow;
		const b1 = cx & 0xFF;
		const b2 = cy & 0xFF;

		this.enqueue8042(b0, true);
		this.enqueue8042(b1, true);
		this.enqueue8042(b2, true);
	}

	isAuxEnabled(): boolean {
		return this.auxEnabled;
	}

	isAuxReporting(): boolean {
		return this.auxReporting;
	}

	private handlePs2AuxByte(val: number): void {
		if (this.auxExpectParam !== 0) {
			const cmd = this.auxExpectParam;
			this.auxExpectParam = 0;
			if (cmd === 0xF3) {
				this.auxSampleRate = val;
			} else if (cmd === 0xE8) {
				this.auxResolution = val & 0x03;
			}
			this.enqueue8042(0xFA, true);
			return;
		}

		switch (val) {
			case 0xFF: // Reset
				this.auxReporting = false;
				this.auxSampleRate = 100;
				this.auxResolution = 2;
				this.auxScaling21 = false;
				this.auxRemoteMode = false;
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
				this.enqueue8042(0xFA, true);
				break;
			case 0xF5: // Disable Data Reporting
				this.auxReporting = false;
				this.enqueue8042(0xFA, true);
				break;
			case 0xF4: // Enable Data Reporting
				this.auxReporting = true;
				this.enqueue8042(0xFA, true);
				break;
			case 0xF3: // Set Sample Rate (1 parameter byte)
			case 0xE8: // Set Resolution (1 parameter byte)
				this.auxExpectParam = val;
				this.enqueue8042(0xFA, true);
				break;
			case 0xF2: // Get Device ID (0x00 = standard PS/2 mouse)
				this.enqueue8042(0xFA, true);
				this.enqueue8042(0x00, true);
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
					this.raise8042Irq(this.kbdQueue[0].isAux);
				}
			}
			return this.kbdLastByte;
		}
		if (port === 0x61) {
			this.refreshToggle ^= 0x10;
			return (this.port61 & ~0x10) | this.refreshToggle;
		}
		if (port === 0x64) {
			const hasData = this.kbdQueue.length > 0;
			const isAux = hasData ? this.kbdQueue[0].isAux : this.kbdLastIsAux;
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

		// Registered I/O devices (IDE, Bochs VBE, PCI, etc.)
		const io = this.findIoHandler(port);
		if (io !== null && io.in8) {
			return io.in8(port) & 0xFF;
		}

		return 0xFF;
	}

	out8(port: number, value: number): void {
		port &= 0xFFFF;
		const v = value & 0xFF;

		// PIC 8259A
		if (port === 0x20) { this.picMaster.writeCommand(v); return; }
		if (port === 0x21) { this.picMaster.writeData(v); return; }
		if (port === 0xA0) { this.picSlave.writeCommand(v); return; }
		if (port === 0xA1) { this.picSlave.writeData(v); return; }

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
			if (v === 0xFF) {
				this.enqueue8042(0xFA, false);
				this.enqueue8042(0xAA, false);
			} else if (v === 0xF2) {
				this.enqueue8042(0xFA, false);
				this.enqueue8042(0xAB, false);
				this.enqueue8042(0x83, false);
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
			switch (v) {
				case 0x20: // Read command byte
					this.enqueue8042(this.kbdCommandByte, false);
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
					break;
				case 0xDD:
					this.a20Enabled = false;
					break;
				case 0xDF:
					this.a20Enabled = true;
					break;
				default:
					this.kbdPendingCommand = v;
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
			return;
		}

		// VGA / CGA / EGA
		if (this.video !== null && port >= 0x3B0 && port <= 0x3DF) {
			this.video.out8(port, v);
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
			case 0x0C: {
				const v = this.cmosRam[0x0C];
				this.cmosRam[0x0C] = 0;
				return v;
			}
			case 0x32: return toBcd(Math.floor(now.getFullYear() / 100));
			default: return this.cmosRam[reg & 0x7F];
		}
	}
}
