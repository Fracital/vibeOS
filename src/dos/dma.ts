// vibeDOS Dual Intel 8237A DMA Controller (Master 0x00..0x0F, Slave 0xC0..0xDF, Page 0x81..0x8F).

import type { DosMemory, IoPortHandler } from './memory';

export const DMA_TRANSFER_VERIFY = 0;
export const DMA_TRANSFER_WRITE = 1; // Device to memory (RAM write)
export const DMA_TRANSFER_READ = 2;  // Memory to device (RAM read)

export const DMA_MODE_DEMAND = 0;
export const DMA_MODE_SINGLE = 1;
export const DMA_MODE_BLOCK = 2;
export const DMA_MODE_CASCADE = 3;

export interface DmaChannelState {
	readonly channel: number;
	readonly is16Bit: boolean;
	baseAddr: number;
	currentAddr: number;
	baseCount: number;
	currentCount: number;
	page: number;
	masked: boolean;
	request: boolean;
	transferType: number;
	autoInit: boolean;
	decrement: boolean;
	mode: number;
	tcReached: boolean;
}

export interface DmaMemoryAccess {
	readPhys8(addr: number): number;
	writePhys8(addr: number, value: number): void;
	readPhys16?(addr: number): number;
	writePhys16?(addr: number, value: number): void;
}

// Page port to DMA channel mapping on IBM PC/AT.
const PAGE_PORT_TO_CHANNEL: Readonly<Record<number, number>> = {
	0x87: 0,
	0x83: 1,
	0x81: 2,
	0x82: 3,
	0x8F: 4,
	0x8B: 5,
	0x89: 6,
	0x8A: 7,
};

function makeChannel(channel: number): DmaChannelState {
	return {
		channel,
		is16Bit: channel >= 4,
		baseAddr: 0,
		currentAddr: 0,
		baseCount: 0,
		currentCount: 0,
		page: 0,
		masked: true,
		request: false,
		transferType: DMA_TRANSFER_VERIFY,
		autoInit: false,
		decrement: false,
		mode: channel === 4 ? DMA_MODE_CASCADE : DMA_MODE_SINGLE,
		tcReached: false,
	};
}

class DmaController8237 {
	readonly isSlave: boolean;
	readonly channels: [DmaChannelState, DmaChannelState, DmaChannelState, DmaChannelState];
	flipFlop = false;
	command = 0;
	status = 0;
	temp = 0;

	constructor(isSlave: boolean) {
		this.isSlave = isSlave;
		const base = isSlave ? 4 : 0;
		this.channels = [
			makeChannel(base + 0),
			makeChannel(base + 1),
			makeChannel(base + 2),
			makeChannel(base + 3),
		];
	}

	masterClear(): void {
		this.flipFlop = false;
		this.command = 0;
		this.status = 0;
		this.temp = 0;
		for (let i = 0; i < 4; i++) {
			this.channels[i].masked = true;
			this.channels[i].request = false;
			this.channels[i].tcReached = false;
		}
	}

	reset(): void {
		this.masterClear();
		for (let i = 0; i < 4; i++) {
			const ch = this.channels[i];
			ch.baseAddr = 0;
			ch.currentAddr = 0;
			ch.baseCount = 0;
			ch.currentCount = 0;
			ch.page = 0;
			ch.transferType = DMA_TRANSFER_VERIFY;
			ch.autoInit = false;
			ch.decrement = false;
			ch.mode = ch.channel === 4 ? DMA_MODE_CASCADE : DMA_MODE_SINGLE;
		}
	}

	readReg(reg: number): number {
		const r = reg & 0x0F;
		if (r < 8) {
			const chIdx = r >> 1;
			const ch = this.channels[chIdx];
			const isCount = (r & 1) === 1;
			const val = isCount ? ch.currentCount : ch.currentAddr;
			const out = this.flipFlop ? (val >> 8) & 0xFF : val & 0xFF;
			this.flipFlop = !this.flipFlop;
			return out;
		}
		switch (r) {
			case 0x08: {
				// Status register: bits 0..3 = TC reached, bits 4..7 = request pending.
				// Reading status clears the TC bits.
				let st = 0;
				for (let i = 0; i < 4; i++) {
					if (this.channels[i].tcReached) {
						st |= 1 << i;
						this.channels[i].tcReached = false;
					}
					if (this.channels[i].request) {
						st |= 1 << (i + 4);
					}
				}
				this.status = st & 0xF0;
				return st;
			}
			case 0x0D:
				return this.temp & 0xFF;
			case 0x0F: {
				let mask = 0;
				for (let i = 0; i < 4; i++) {
					if (this.channels[i].masked) mask |= 1 << i;
				}
				return mask;
			}
			default:
				return 0xFF;
		}
	}

	writeReg(reg: number, value: number): void {
		const r = reg & 0x0F;
		const v = value & 0xFF;
		if (r < 8) {
			const chIdx = r >> 1;
			const ch = this.channels[chIdx];
			const isCount = (r & 1) === 1;
			if (!this.flipFlop) {
				if (isCount) {
					ch.baseCount = (ch.baseCount & 0xFF00) | v;
					ch.currentCount = (ch.currentCount & 0xFF00) | v;
				} else {
					ch.baseAddr = (ch.baseAddr & 0xFF00) | v;
					ch.currentAddr = (ch.currentAddr & 0xFF00) | v;
				}
			} else {
				if (isCount) {
					ch.baseCount = (ch.baseCount & 0x00FF) | (v << 8);
					ch.currentCount = (ch.currentCount & 0x00FF) | (v << 8);
					ch.tcReached = false;
				} else {
					ch.baseAddr = (ch.baseAddr & 0x00FF) | (v << 8);
					ch.currentAddr = (ch.currentAddr & 0x00FF) | (v << 8);
				}
			}
			this.flipFlop = !this.flipFlop;
			return;
		}
		switch (r) {
			case 0x08:
				this.command = v;
				break;
			case 0x09: {
				const chIdx = v & 0x03;
				this.channels[chIdx].request = (v & 0x04) !== 0;
				break;
			}
			case 0x0A: {
				const chIdx = v & 0x03;
				this.channels[chIdx].masked = (v & 0x04) !== 0;
				break;
			}
			case 0x0B: {
				const chIdx = v & 0x03;
				const ch = this.channels[chIdx];
				ch.transferType = (v >> 2) & 0x03;
				ch.autoInit = (v & 0x10) !== 0;
				ch.decrement = (v & 0x20) !== 0;
				ch.mode = (v >> 6) & 0x03;
				break;
			}
			case 0x0C:
				this.flipFlop = false;
				break;
			case 0x0D:
				this.masterClear();
				break;
			case 0x0E:
				for (let i = 0; i < 4; i++) {
					this.channels[i].masked = false;
				}
				break;
			case 0x0F:
				for (let i = 0; i < 4; i++) {
					this.channels[i].masked = ((v >> i) & 1) !== 0;
				}
				break;
		}
	}

	exportState(): {
		flipFlop: boolean;
		command: number;
		status: number;
		temp: number;
		channels: DmaChannelState[];
	} {
		return {
			flipFlop: this.flipFlop,
			command: this.command & 0xFF,
			status: this.status & 0xFF,
			temp: this.temp & 0xFF,
			channels: this.channels.map((ch) => ({ ...ch })),
		};
	}

	importState(state: ReturnType<DmaController8237['exportState']>): void {
		this.flipFlop = Boolean(state.flipFlop);
		this.command = state.command & 0xFF;
		this.status = state.status & 0xFF;
		this.temp = state.temp & 0xFF;
		for (let i = 0; i < 4; i++) {
			const src = state.channels[i];
			if (!src) continue;
			const dst = this.channels[i];
			dst.baseAddr = src.baseAddr & 0xFFFF;
			dst.currentAddr = src.currentAddr & 0xFFFF;
			dst.baseCount = src.baseCount & 0xFFFF;
			dst.currentCount = src.currentCount & 0xFFFF;
			dst.page = src.page & 0xFF;
			dst.masked = Boolean(src.masked);
			dst.request = Boolean(src.request);
			dst.transferType = src.transferType & 0x03;
			dst.autoInit = Boolean(src.autoInit);
			dst.decrement = Boolean(src.decrement);
			dst.mode = src.mode & 0x03;
			dst.tcReached = Boolean(src.tcReached);
		}
	}
}

export class DualDmaController {
	private readonly master = new DmaController8237(false);
	private readonly slave = new DmaController8237(true);
	private readonly pageLatch = new Uint8Array(16);

	private readonly masterHandler: IoPortHandler;
	private readonly slaveHandler: IoPortHandler;
	private readonly pageHandler: IoPortHandler;

	constructor() {
		this.masterHandler = {
			in8: (port: number) => this.master.readReg(port & 0x0F),
			out8: (port: number, value: number) => this.master.writeReg(port & 0x0F, value),
		};
		this.slaveHandler = {
			in8: (port: number) => {
				if ((port & 1) !== 0) return 0xFF;
				return this.slave.readReg((port - 0xC0) >> 1);
			},
			out8: (port: number, value: number) => {
				if ((port & 1) !== 0) return;
				this.slave.writeReg((port - 0xC0) >> 1, value);
			},
		};
		this.pageHandler = {
			in8: (port: number) => this.readPagePort(port),
			out8: (port: number, value: number) => this.writePagePort(port, value),
		};
	}

	reset(): void {
		this.master.reset();
		this.slave.reset();
		this.pageLatch.fill(0);
	}

	attachToMemory(memory: DosMemory): void {
		memory.registerIoPortRange(0x00, 0x0F, this.masterHandler);
		memory.registerIoPortRange(0x81, 0x8F, this.pageHandler);
		memory.registerIoPortRange(0xC0, 0xDF, this.slaveHandler);
	}

	detachFromMemory(memory: DosMemory): void {
		memory.unregisterIoPortRange(0x00, 0x0F);
		memory.unregisterIoPortRange(0x81, 0x8F);
		memory.unregisterIoPortRange(0xC0, 0xDF);
	}

	getChannel(ch: number): DmaChannelState {
		const idx = ch & 0x07;
		return idx < 4 ? this.master.channels[idx] : this.slave.channels[idx - 4];
	}

	isChannelMasked(ch: number): boolean {
		return this.getChannel(ch).masked;
	}

	isChannelAutoInit(ch: number): boolean {
		return this.getChannel(ch).autoInit;
	}

	isTerminalCount(ch: number): boolean {
		return this.getChannel(ch).tcReached;
	}

	// Returns the current 24-bit physical address for channel ch.
	// 8-bit channels (0-3) address within a 64 KiB page; 16-bit channels (4-7)
	// shift the 16-bit word address left by 1 within a 128 KiB aligned page.
	getPhysicalAddress(ch: number): number {
		const state = this.getChannel(ch);
		if (state.is16Bit) {
			return (((state.page & 0xFE) << 16) | ((state.currentAddr & 0xFFFF) << 1)) >>> 0;
		}
		return (((state.page & 0xFF) << 16) | (state.currentAddr & 0xFFFF)) >>> 0;
	}

	// Returns remaining bytes before Terminal Count (inclusive of current count).
	getRemainingBytes(ch: number): number {
		const state = this.getChannel(ch);
		const units = (state.currentCount & 0xFFFF) + 1;
		return state.is16Bit ? units * 2 : units;
	}

	readPagePort(port: number): number {
		const idx = port & 0x0F;
		const ch = PAGE_PORT_TO_CHANNEL[port & 0xFF];
		if (ch !== undefined) {
			return this.getChannel(ch).page & 0xFF;
		}
		return this.pageLatch[idx];
	}

	writePagePort(port: number, value: number): void {
		const v = value & 0xFF;
		const idx = port & 0x0F;
		this.pageLatch[idx] = v;
		const ch = PAGE_PORT_TO_CHANNEL[port & 0xFF];
		if (ch !== undefined) {
			this.getChannel(ch).page = v;
		}
	}

	// Device reads bytes from system RAM via DMA channel ch (e.g. Sound Blaster playback).
	// Stops when count bytes are read or when a non-auto-init channel reaches TC.
	readChannelBytes(ch: number, count: number, mem: DmaMemoryAccess): Uint8Array {
		const state = this.getChannel(ch);
		if (state.masked || count <= 0) {
			return new Uint8Array(0);
		}

		const out = new Uint8Array(count);
		let written = 0;

		if (!state.is16Bit) {
			while (written < count) {
				const phys = (((state.page & 0xFF) << 16) | (state.currentAddr & 0xFFFF)) >>> 0;
				out[written++] = mem.readPhys8(phys) & 0xFF;
				if (this.advanceUnit(state)) {
					if (!state.autoInit) break;
				}
			}
		} else {
			while (written < count) {
				const phys = (((state.page & 0xFE) << 16) | ((state.currentAddr & 0xFFFF) << 1)) >>> 0;
				const lo = mem.readPhys8(phys) & 0xFF;
				const hi = mem.readPhys8((phys + 1) >>> 0) & 0xFF;
				out[written++] = lo;
				if (written < count) {
					out[written++] = hi;
				}
				if (this.advanceUnit(state)) {
					if (!state.autoInit) break;
				}
			}
		}

		return written === count ? out : out.subarray(0, written);
	}

	// Device writes bytes into system RAM via DMA channel ch (e.g. FDC sector read or SB16 record).
	// Returns the number of bytes transferred into memory.
	writeChannelBytes(ch: number, data: Uint8Array, mem: DmaMemoryAccess): number {
		const state = this.getChannel(ch);
		if (state.masked || data.length === 0) {
			return 0;
		}

		let transferred = 0;

		if (!state.is16Bit) {
			while (transferred < data.length) {
				const phys = (((state.page & 0xFF) << 16) | (state.currentAddr & 0xFFFF)) >>> 0;
				mem.writePhys8(phys, data[transferred++] & 0xFF);
				if (this.advanceUnit(state)) {
					if (!state.autoInit) break;
				}
			}
		} else {
			while (transferred < data.length) {
				const phys = (((state.page & 0xFE) << 16) | ((state.currentAddr & 0xFFFF) << 1)) >>> 0;
				const lo = data[transferred++] & 0xFF;
				const hi = transferred < data.length ? data[transferred++] & 0xFF : 0;
				mem.writePhys8(phys, lo);
				mem.writePhys8((phys + 1) >>> 0, hi);
				if (this.advanceUnit(state)) {
					if (!state.autoInit) break;
				}
			}
		}

		return transferred;
	}

	private advanceUnit(state: DmaChannelState): boolean {
		const delta = state.decrement ? -1 : 1;
		state.currentAddr = (state.currentAddr + delta) & 0xFFFF;
		const nextCount = state.currentCount - 1;
		if (nextCount < 0) {
			state.tcReached = true;
			if (state.autoInit) {
				state.currentAddr = state.baseAddr & 0xFFFF;
				state.currentCount = state.baseCount & 0xFFFF;
			} else {
				state.currentCount = 0xFFFF;
			}
			return true;
		}
		state.currentCount = nextCount & 0xFFFF;
		return false;
	}

	exportState(): {
		master: ReturnType<DmaController8237['exportState']>;
		slave: ReturnType<DmaController8237['exportState']>;
		// optional: snapshots taken before the page latch was recorded do not carry it
		pageLatch?: number[];
	} {
		return {
			master: this.master.exportState(),
			slave: this.slave.exportState(),
			pageLatch: Array.from(this.pageLatch),
		};
	}

	importState(state: ReturnType<DualDmaController['exportState']>): void {
		this.master.importState(state.master);
		this.slave.importState(state.slave);
		for (let i = 0; i < this.pageLatch.length; i++) {
			this.pageLatch[i] = (state.pageLatch?.[i] ?? 0) & 0xFF;
		}
	}
}
