// vibeDOS real-mode 1 MiB + HMA memory, DOSBox-style HLE callback ROM, and PC I/O port bus.

export const CONVENTIONAL_END = 0xA0000;
export const VRAM_START = 0xA0000;
export const VRAM_END = 0xC0000;
export const BIOS_ROM_SEG = 0xF000;
export const CALLBACK_BASE_OFF = 0x1000;
export const CALLBACK_STRIDE = 8;
export const TOTAL_RAM_SIZE = 0x110000; // 1 MiB + 64 KiB HMA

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

	tick(cycles: number): boolean {
		const ch0 = this.channels[0];
		ch0.count -= cycles;
		if (ch0.count <= 0) {
			const reload = ch0.reload > 0 ? ch0.reload : 0x10000;
			ch0.count = reload + (ch0.count % reload);
			return true;
		}
		return false;
	}

	writeControl(val: number): void {
		const chIdx = (val >> 6) & 0x03;
		if (chIdx === 3) return;
		const ch = this.channels[chIdx];
		const access = (val >> 4) & 0x03;
		if (access === 0) {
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
}

export class DosMemory {
	readonly backingBuffer: ArrayBuffer | SharedArrayBuffer;
	readonly isShared: boolean;
	readonly ram: Uint8Array;
	a20Enabled = true;

	readonly picMaster = new Pic8259(0x08);
	readonly picSlave = new Pic8259(0x70);
	readonly pit = new Pit8253();

	video: VideoMemoryDevice | null = null;

	// Keyboard controller 8042 state
	private kbdQueue: number[] = [];
	private kbdLastByte = 0;
	private kbdPendingCommand = 0;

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
			this.backingBuffer = options.buffer;
			this.isShared =
				typeof SharedArrayBuffer !== 'undefined' &&
				options.buffer instanceof SharedArrayBuffer;
		} else if (options?.shared && typeof SharedArrayBuffer !== 'undefined') {
			this.backingBuffer = new SharedArrayBuffer(TOTAL_RAM_SIZE);
			this.isShared = true;
		} else {
			this.backingBuffer = new ArrayBuffer(TOTAL_RAM_SIZE);
			this.isShared = false;
		}
		this.ram = new Uint8Array(this.backingBuffer, 0, TOTAL_RAM_SIZE);
		this.initBda();
		this.initCmos();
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
		this.cmosRam[0x17] = 0x00; // Extended mem low
		this.cmosRam[0x18] = 0x00; // Extended mem high
	}

	physAddr(seg: number, off: number): number {
		const lin = (((seg & 0xFFFF) << 4) + (off & 0xFFFF)) >>> 0;
		if (this.a20Enabled) {
			return lin < TOTAL_RAM_SIZE ? lin : lin & 0xFFFFF;
		}
		return lin & 0xFFFFF;
	}

	read8(addr: number): number {
		const a = addr >>> 0;
		if (this.video !== null && a >= VRAM_START && a < VRAM_END) {
			return this.video.readMem(a);
		}
		if (a >= TOTAL_RAM_SIZE) {
			return this.ram[a & 0xFFFFF];
		}
		return this.ram[a];
	}

	write8(addr: number, value: number): void {
		const a = addr >>> 0;
		const v = value & 0xFF;
		if (this.video !== null && a >= VRAM_START && a < VRAM_END) {
			this.video.writeMem(a, v);
			return;
		}
		if (a >= 0xF0000 && a < 0x100000) {
			// BIOS ROM is read-only to guest writes.
			return;
		}
		if (a >= TOTAL_RAM_SIZE) {
			this.ram[a & 0xFFFFF] = v;
			return;
		}
		this.ram[a] = v;
	}

	writeRom8(addr: number, value: number): void {
		this.ram[addr & 0xFFFFF] = value & 0xFF;
	}

	read16(addr: number): number {
		return this.read8(addr) | (this.read8(addr + 1) << 8);
	}

	write16(addr: number, value: number): void {
		this.write8(addr, value & 0xFF);
		this.write8(addr + 1, (value >> 8) & 0xFF);
	}

	read32(addr: number): number {
		return (this.read16(addr) | (this.read16(addr + 2) << 16)) >>> 0;
	}

	write32(addr: number, value: number): void {
		this.write16(addr, value & 0xFFFF);
		this.write16(addr + 2, (value >>> 16) & 0xFFFF);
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

	// Queue a hardware scancode on the 8042 keyboard controller and raise IRQ 1.
	pushHardwareScancode(scancode: number): void {
		this.kbdQueue.push(scancode & 0xFF);
		this.picMaster.raiseIrq(1);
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

		// Keyboard 8042
		if (port === 0x60) {
			if (this.kbdQueue.length > 0) {
				this.kbdLastByte = this.kbdQueue.shift()!;
			}
			return this.kbdLastByte;
		}
		if (port === 0x61) {
			this.refreshToggle ^= 0x10;
			return (this.port61 & ~0x10) | this.refreshToggle;
		}
		if (port === 0x64) {
			return (this.kbdQueue.length > 0 ? 0x01 : 0x00) | 0x14;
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

		// Keyboard 8042 / PPI
		if (port === 0x60) {
			if (this.kbdPendingCommand === 0xD1) {
				this.a20Enabled = (v & 0x02) !== 0;
				this.kbdPendingCommand = 0;
			}
			return;
		}
		if (port === 0x61) {
			this.port61 = v;
			return;
		}
		if (port === 0x64) {
			this.kbdPendingCommand = v;
			if (v === 0xDD) this.a20Enabled = false;
			if (v === 0xDF) this.a20Enabled = true;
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
		}
	}

	in16(port: number): number {
		return this.in8(port) | (this.in8(port + 1) << 8);
	}

	out16(port: number, value: number): void {
		this.out8(port, value & 0xFF);
		this.out8(port + 1, (value >> 8) & 0xFF);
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
			case 0x32: return toBcd(Math.floor(now.getFullYear() / 100));
			default: return this.cmosRam[reg & 0x7F];
		}
	}
}
