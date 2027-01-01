// Realtek RTL8029AS / NE2000 PCI (10EC:8029) + Legacy ISA (0x300) DP8390 NIC.
// Implements DP8390 register pages 0-3, 16 KiB NIC SRAM (0x4000..0x7FFF),
// doubled 16-bit PROM MAC bytes (0x0000..0x001F), Remote DMA, TX/RX ring,
// IRQ 11 signaling, and RX interrupt coalescing.

import type { DosMemory, IoPortHandler } from './memory';

export const NE2000_PCI_IO_BASE = 0xC100;
export const NE2000_ISA_IO_BASE = 0x300;
export const NE2000_IO_SIZE = 0x20;
export const NE2000_DEFAULT_IRQ = 11;

export const NE2000_SRAM_BASE = 0x4000;
export const NE2000_SRAM_SIZE = 0x4000; // 16 KiB (pages 0x40..0x7F)
export const NE2000_SRAM_END = NE2000_SRAM_BASE + NE2000_SRAM_SIZE;

// DP8390 Command Register (CR, offset 0x00) bits
const CR_STP = 0x01;
const CR_STA = 0x02;
const CR_TXP = 0x04;
const CR_RD_MASK = 0x38;
const CR_RD_ABORT = 0x20;
const CR_PS_SHIFT = 6;

// DP8390 Interrupt Status / Mask Register (ISR / IMR) bits
export const NE2000_ISR_PRX = 0x01; // Packet Received
export const NE2000_ISR_PTX = 0x02; // Packet Transmitted
export const NE2000_ISR_RXE = 0x04; // Receive Error
export const NE2000_ISR_TXE = 0x08; // Transmit Error
export const NE2000_ISR_OVW = 0x10; // Overwrite Warning
export const NE2000_ISR_CNT = 0x20; // Counter Overflow
export const NE2000_ISR_RDC = 0x40; // Remote DMA Complete
export const NE2000_ISR_RST = 0x80; // Reset Status

// DP8390 Transmit / Receive Status bits
const TSR_PTX = 0x01;
const RSR_PRX = 0x01;

const MIN_ETH_FRAME_BYTES = 60;
// 1514 bytes plus a 4-byte 802.1Q tag and the 4-byte FCS budget; a longer frame is dropped whole,
// because cutting it to length left a packet whose IP and TCP lengths disagree with the frame
const MAX_ETH_FRAME_BYTES = 1522;

export interface Ne2000Options {
	mac?: Uint8Array | number[];
	pciBase?: number;
	isaBase?: number;
	enableIsa?: boolean;
	irq?: number;
	onTxFrame?: (frame: Uint8Array) => void;
	onRxIrq?: () => void;
}

export class Ne2000Nic implements IoPortHandler {
	readonly mac = new Uint8Array(6);
	readonly prom = new Uint8Array(32);
	readonly sram = new Uint8Array(NE2000_SRAM_SIZE);
	irq: number;

	onTxFrame: ((frame: Uint8Array) => void) | null = null;
	onRxIrq: (() => void) | null = null;
	onRxRingFreed: (() => void) | null = null;

	private memory: DosMemory | null = null;
	private pciBase: number;
	private readonly isaBase: number;
	private readonly enableIsa: boolean;
	private attached = false;

	// DP8390 Core Registers
	cr = CR_STP | CR_RD_ABORT;
	pstart = 0x46;
	pstop = 0x80;
	bnry = 0x46;
	tpsr = 0x40;
	tbcr = 0;
	tsr = 0;
	isr = NE2000_ISR_RST;
	imr = 0;
	rsar = 0;
	rbcr = 0;
	rcr = 0;
	tcr = 0;
	dcr = 0;
	rsr = 0;
	curr = 0x47;
	readonly par = new Uint8Array(6);
	readonly mar = new Uint8Array(8);

	// RTL8029AS Page 3 registers
	private reg9346Cr = 0;
	private config1 = 0;
	private config2 = 0;
	private config3 = 0;

	private irqAsserted = false;
	// a transmit may cover the whole 16 KiB buffer: the DP8390 sends TBCR bytes without a length
	// check, and a guest with a raised MTU ("jumbo-ish" 1600..9000 byte frames) relies on that
	private readonly txScratch = new Uint8Array(NE2000_SRAM_SIZE);
	// CNTR2, frames lost to a full ring or dropped as oversize; clears when read
	private missedPackets = 0;

	constructor(options?: Ne2000Options) {
		const defaultMac = [0x52, 0x54, 0x00, 0x12, 0x34, 0x56];
		const macSrc = options?.mac && options.mac.length === 6 ? options.mac : defaultMac;
		for (let i = 0; i < 6; i++) {
			this.mac[i] = macSrc[i] & 0xFF;
		}
		this.pciBase = (options?.pciBase ?? NE2000_PCI_IO_BASE) & 0xFFE0;
		this.isaBase = (options?.isaBase ?? NE2000_ISA_IO_BASE) & 0xFFE0;
		this.enableIsa = options?.enableIsa ?? true;
		this.irq = options?.irq ?? NE2000_DEFAULT_IRQ;
		this.onTxFrame = options?.onTxFrame ?? null;
		this.onRxIrq = options?.onRxIrq ?? null;

		this.buildProm();
		this.reset();
	}

	private buildProm(): void {
		// NE2000 16-bit PROM: each byte of the 16-byte PROM is doubled at 0x0000..0x001F.
		// Bytes 0..11 hold the MAC address, bytes 28..31 hold the 0x57 ('W') signature.
		this.prom.fill(0);
		for (let i = 0; i < 6; i++) {
			this.prom[i * 2] = this.mac[i];
			this.prom[i * 2 + 1] = this.mac[i];
		}
		this.prom[28] = 0x57;
		this.prom[29] = 0x57;
		this.prom[30] = 0x57;
		this.prom[31] = 0x57;
	}

	reset(): void {
		this.cr = CR_STP | CR_RD_ABORT;
		this.pstart = 0x46;
		this.pstop = 0x80;
		this.bnry = 0x46;
		this.tpsr = 0x40;
		this.tbcr = 0;
		this.tsr = 0;
		this.isr = NE2000_ISR_RST;
		this.imr = 0;
		this.rsar = 0;
		this.rbcr = 0;
		this.rcr = 0;
		this.tcr = 0;
		this.dcr = 0;
		this.rsr = 0;
		this.curr = 0x47;
		this.par.set(this.mac);
		this.mar.fill(0);
		this.reg9346Cr = 0;
		this.config1 = 0;
		this.config2 = 0;
		this.config3 = 0;
		this.irqAsserted = false;
	}

	get pciIoBase(): number {
		return this.pciBase;
	}

	get isaIoBase(): number {
		return this.isaBase;
	}

	attachToMemory(memory: DosMemory): void {
		this.memory = memory;
		if (this.attached) return;
		if (this.pciBase !== 0) {
			memory.registerIoPortRange(this.pciBase, this.pciBase + NE2000_IO_SIZE - 1, this);
		}
		if (this.enableIsa && this.isaBase !== this.pciBase) {
			memory.registerIoPortRange(this.isaBase, this.isaBase + NE2000_IO_SIZE - 1, this);
		}
		this.attached = true;
	}

	relocatePciBase(memory: DosMemory, newBase: number): void {
		const aligned = newBase & 0xFFE0;
		// Never shadow legacy PIC/PIT/8042/CMOS I/O ports (< 0x100).
		if (aligned < 0x100 || aligned === this.pciBase) return;
		if (this.attached && this.pciBase !== 0 && (!this.enableIsa || this.pciBase !== this.isaBase)) {
			memory.unregisterIoPortRange(this.pciBase, this.pciBase + NE2000_IO_SIZE - 1);
		}
		this.pciBase = aligned;
		if (this.attached && aligned !== 0 && (!this.enableIsa || aligned !== this.isaBase)) {
			memory.registerIoPortRange(aligned, aligned + NE2000_IO_SIZE - 1, this);
		}
	}

	private portOffset(port: number): number {
		const p = port & 0xFFFF;
		if (this.pciBase !== 0 && p >= this.pciBase && p < this.pciBase + NE2000_IO_SIZE) {
			return p - this.pciBase;
		}
		if (this.enableIsa && p >= this.isaBase && p < this.isaBase + NE2000_IO_SIZE) {
			return p - this.isaBase;
		}
		return p & 0x1F;
	}

	private updateIrq(): void {
		const want = (this.isr & this.imr & 0x7F) !== 0;
		if (want && !this.irqAsserted) {
			this.irqAsserted = true;
			if (this.memory) {
				this.memory.raiseIrq(this.irq);
			}
		} else if (!want && this.irqAsserted) {
			this.irqAsserted = false;
			if (this.memory) {
				this.memory.lowerIrq(this.irq);
			}
		}
	}

	// Flush pending RX IRQ after a coalesced burst of receiveFrame(..., true) calls.
	flushRxIrq(): void {
		const wasAsserted = this.irqAsserted;
		this.updateIrq();
		if (!wasAsserted && this.irqAsserted && this.onRxIrq) {
			this.onRxIrq();
		}
	}

	// Inject an Ethernet frame into the DP8390 circular RX ring.
	// Pass deferIrq = true when delivering a burst of frames, then call flushRxIrq() once.
	receiveFrame(frame: Uint8Array, deferIrq = false): boolean {
		if ((this.cr & CR_STP) !== 0) return false;
		const pstart = this.pstart;
		const pstop = this.pstop;
		if (pstart < 0x40 || pstop > 0x80 || pstop <= pstart) return false;

		if (frame.length > MAX_ETH_FRAME_BYTES) {
			this.missedPackets = (this.missedPackets + 1) & 0xFF;
			return false;
		}
		const rawLen = frame.length;
		const paddedLen = rawLen < MIN_ETH_FRAME_BYTES ? MIN_ETH_FRAME_BYTES : rawLen;
		const totalLen = paddedLen + 4; // 4-byte DP8390 RX header + padded Ethernet frame
		const pagesNeeded = (totalLen + 255) >>> 8;
		const ringPages = pstop - pstart;
		if (pagesNeeded >= ringPages) return false;

		let cur = this.curr;
		if (cur < pstart || cur >= pstop) cur = pstart;
		const bnry = this.bnry;
		const availPages = cur < bnry ? bnry - cur : ringPages - (cur - bnry);
		if (availPages <= pagesNeeded) {
			this.missedPackets = (this.missedPackets + 1) & 0xFF;
			this.isr |= NE2000_ISR_OVW;
			if (!deferIrq) this.updateIrq();
			return false;
		}

		let nextPage = cur + pagesNeeded;
		if (nextPage >= pstop) {
			nextPage = pstart + (nextPage - pstop);
		}

		// Write 4-byte DP8390 receive status header at start of `cur` page.
		const hdrSramOff = (cur << 8) - NE2000_SRAM_BASE;
		this.sram[hdrSramOff] = RSR_PRX;
		this.sram[hdrSramOff + 1] = nextPage & 0xFF;
		this.sram[hdrSramOff + 2] = totalLen & 0xFF;
		this.sram[hdrSramOff + 3] = (totalLen >>> 8) & 0xFF;

		// Write Ethernet frame payload into circular ring SRAM.
		const ringStartOff = (pstart << 8) - NE2000_SRAM_BASE;
		const ringEndOff = (pstop << 8) - NE2000_SRAM_BASE;
		let dst = hdrSramOff + 4;
		if (dst >= ringEndOff) dst = ringStartOff;

		const firstChunk = Math.min(rawLen, ringEndOff - dst);
		this.sram.set(frame.subarray(0, firstChunk), dst);
		dst += firstChunk;
		if (firstChunk < rawLen) {
			const rem = rawLen - firstChunk;
			this.sram.set(frame.subarray(firstChunk, rawLen), ringStartOff);
			dst = ringStartOff + rem;
		}

		// Zero-pad frames shorter than 60 bytes.
		let padRemaining = paddedLen - rawLen;
		while (padRemaining > 0) {
			if (dst >= ringEndOff) dst = ringStartOff;
			const chunk = Math.min(padRemaining, ringEndOff - dst);
			this.sram.fill(0, dst, dst + chunk);
			dst += chunk;
			padRemaining -= chunk;
		}

		this.curr = nextPage & 0xFF;
		this.rsr = RSR_PRX;
		this.isr |= NE2000_ISR_PRX;

		if (!deferIrq) {
			const wasAsserted = this.irqAsserted;
			this.updateIrq();
			if (!wasAsserted && this.irqAsserted && this.onRxIrq) {
				this.onRxIrq();
			}
		}
		return true;
	}

	private readNicMem8(addr: number): number {
		const a = addr & 0xFFFF;
		if (a < 32) {
			return this.prom[a];
		}
		if (a >= NE2000_SRAM_BASE && a < NE2000_SRAM_END) {
			return this.sram[a - NE2000_SRAM_BASE];
		}
		return 0xFF;
	}

	private writeNicMem8(addr: number, val: number): void {
		const a = addr & 0xFFFF;
		if (a >= NE2000_SRAM_BASE && a < NE2000_SRAM_END) {
			this.sram[a - NE2000_SRAM_BASE] = val & 0xFF;
		}
	}

	private wrapRemoteAddr(addr: number): number {
		const pstartAddr = this.pstart << 8;
		const pstopAddr = this.pstop << 8;
		const canWrap = this.pstart >= 0x40 && this.pstop <= 0x80 && this.pstop > this.pstart;
		let next = addr & 0xFFFF;
		if (canWrap && this.rsar >= pstartAddr && this.rsar < pstopAddr && next >= pstopAddr) {
			next = pstartAddr + (next - pstopAddr);
		}
		return next & 0xFFFF;
	}

	private advanceRemoteDma(bytes: number): void {
		this.rsar = this.wrapRemoteAddr(this.rsar + bytes);

		if (this.rbcr > 0) {
			this.rbcr = this.rbcr > bytes ? this.rbcr - bytes : 0;
			if (this.rbcr === 0) {
				this.isr |= NE2000_ISR_RDC;
				this.updateIrq();
			}
		}
	}

	private readData8(): number {
		const val = this.readNicMem8(this.rsar);
		// Match vibe-dev ne2000.rs: step by 2 across doubled PROM bytes when DCR.WTS=1.
		const step = (this.dcr & 0x01) !== 0 && this.rsar < 32 ? 2 : 1;
		this.advanceRemoteDma(step);
		return val;
	}

	private readData16(): number {
		const lo = this.readNicMem8(this.rsar);
		const hi = this.readNicMem8(this.wrapRemoteAddr(this.rsar + 1));
		this.advanceRemoteDma(2);
		return lo | (hi << 8);
	}

	private writeData8(val: number): void {
		this.writeNicMem8(this.rsar, val);
		this.advanceRemoteDma(1);
	}

	private writeData16(val: number): void {
		this.writeNicMem8(this.rsar, val & 0xFF);
		this.writeNicMem8(this.wrapRemoteAddr(this.rsar + 1), (val >>> 8) & 0xFF);
		this.advanceRemoteDma(2);
	}

	private transmitPacket(): void {
		const len = this.tbcr & 0xFFFF;
		const startAddr = (this.tpsr << 8) & 0xFFFF;
		if (len > 0 && len <= this.txScratch.length && startAddr >= NE2000_SRAM_BASE && startAddr < NE2000_SRAM_END) {
			const sramOff = startAddr - NE2000_SRAM_BASE;
			const first = Math.min(len, NE2000_SRAM_SIZE - sramOff);
			this.txScratch.set(this.sram.subarray(sramOff, sramOff + first), 0);
			if (first < len) {
				this.txScratch.set(this.sram.subarray(0, len - first), first);
			}
			const frame = this.txScratch.subarray(0, len);
			this.tsr = TSR_PTX;
			this.isr |= NE2000_ISR_PTX;
			this.cr &= ~CR_TXP;
			if ((this.tcr & 0x06) !== 0) {
				// DP8390 loopback mode (used by DOS/Win3.1 NE2000 driver self-tests):
				// loop back into the RX ring instead of transmitting onto Wisp.
				this.receiveFrame(frame, false);
			} else if (this.onTxFrame) {
				this.onTxFrame(frame);
			}
			this.updateIrq();
			return;
		}
		this.tsr = TSR_PTX;
		this.isr |= NE2000_ISR_PTX;
		this.cr &= ~CR_TXP;
		this.updateIrq();
	}

	in8(port: number): number {
		const off = this.portOffset(port);
		if (off === 0x00) {
			return this.cr;
		}
		if (off >= 0x10 && off <= 0x17) {
			return this.readData8();
		}
		if (off >= 0x18 && off <= 0x1F) {
			// Reset port: read triggers soft reset, stops DP8390, and sets ISR.RST.
			this.cr = CR_STP | CR_RD_ABORT;
			this.isr |= NE2000_ISR_RST;
			return 0x00;
		}

		const page = (this.cr >>> CR_PS_SHIFT) & 0x03;
		if (page === 0) {
			switch (off) {
				case 0x01: return this.rsar & 0xFF; // CLDA0
				case 0x02: return (this.rsar >>> 8) & 0xFF; // CLDA1
				case 0x03: return this.bnry;
				case 0x04: return this.tsr;
				case 0x05: return 0x00; // NCR (collisions)
				case 0x06: return 0x00; // FIFO
				case 0x07: return this.isr;
				case 0x08: return this.rsar & 0xFF; // CRDA0
				case 0x09: return (this.rsar >>> 8) & 0xFF; // CRDA1
				case 0x0A: return 0x50; // RTL8029AS ID0 ('P')
				case 0x0B: return 0x43; // RTL8029AS ID1 ('C')
				case 0x0C: return this.rsr;
				case 0x0D: return 0x00; // CNTR0
				case 0x0E: return 0x00; // CNTR1
				case 0x0F: { // CNTR2 (missed packets)
					const n = this.missedPackets;
					this.missedPackets = 0;
					return n;
				}
				default: return 0xFF;
			}
		}
		if (page === 1) {
			if (off >= 0x01 && off <= 0x06) return this.par[off - 1];
			if (off === 0x07) return this.curr;
			if (off >= 0x08 && off <= 0x0F) return this.mar[off - 8];
			return 0xFF;
		}
		if (page === 2) {
			switch (off) {
				case 0x01: return this.pstart;
				case 0x02: return this.pstop;
				case 0x04: return this.tpsr;
				case 0x0C: return this.rcr;
				case 0x0D: return this.tcr;
				case 0x0E: return this.dcr;
				case 0x0F: return this.imr;
				default: return 0x00;
			}
		}
		// Page 3 (RTL8029AS)
		switch (off) {
			case 0x01: return this.reg9346Cr;
			case 0x03: return 0x00; // CONFIG0
			case 0x04: return this.config1;
			case 0x05: return this.config2;
			case 0x06: return this.config3;
			case 0x0E: return 0x50; // 8029ASID0
			case 0x0F: return 0x43; // 8029ASID1
			default: return 0x00;
		}
	}

	out8(port: number, value: number): void {
		const off = this.portOffset(port);
		const v = value & 0xFF;

		if (off === 0x00) {
			const prev = this.cr;
			this.cr = v;
			if ((v & CR_STP) !== 0) {
				this.cr = (this.cr & ~CR_STA) | CR_STP;
				this.isr |= NE2000_ISR_RST;
			} else if ((v & CR_STA) !== 0) {
				this.cr = (this.cr & ~CR_STP) | CR_STA;
				this.isr &= ~NE2000_ISR_RST;
			}
			// Abort / complete remote DMA
			if ((v & CR_RD_MASK) === CR_RD_ABORT) {
				this.rbcr = 0;
			} else if ((v & CR_RD_MASK) === 0x18 && (prev & CR_RD_MASK) !== 0x18) {
				// Send Packet command: point RSAR at next RX page
				let page = this.bnry + 1;
				if (page >= this.pstop) page = this.pstart;
				this.rsar = page << 8;
			}
			if ((v & CR_TXP) !== 0) {
				this.transmitPacket();
			}
			return;
		}

		if (off >= 0x10 && off <= 0x17) {
			this.writeData8(v);
			return;
		}

		if (off >= 0x18 && off <= 0x1F) {
			// Write to reset port acknowledges reset strobe.
			return;
		}

		const page = (this.cr >>> CR_PS_SHIFT) & 0x03;
		if (page === 0) {
			switch (off) {
				case 0x01: this.pstart = v; break;
				case 0x02: this.pstop = v; break;
				case 0x03:
					if (this.bnry !== v) {
						this.bnry = v;
						this.onRxRingFreed?.();
					}
					break;
				case 0x04: this.tpsr = v; break;
				case 0x05: this.tbcr = (this.tbcr & 0xFF00) | v; break;
				case 0x06: this.tbcr = (this.tbcr & 0x00FF) | (v << 8); break;
				case 0x07:
					// Writing 1 clears ISR bits 0..6 (RST bit 7 is controlled by STA/STP/reset)
					this.isr &= ~(v & 0x7F);
					this.updateIrq();
					break;
				case 0x08: this.rsar = (this.rsar & 0xFF00) | v; break;
				case 0x09: this.rsar = (this.rsar & 0x00FF) | (v << 8); break;
				case 0x0A: this.rbcr = (this.rbcr & 0xFF00) | v; break;
				case 0x0B: this.rbcr = (this.rbcr & 0x00FF) | (v << 8); break;
				case 0x0C: this.rcr = v; break;
				case 0x0D: this.tcr = v; break;
				case 0x0E: this.dcr = v; break;
				case 0x0F:
					this.imr = v;
					this.updateIrq();
					break;
			}
			return;
		}

		if (page === 1) {
			if (off >= 0x01 && off <= 0x06) {
				this.par[off - 1] = v;
			} else if (off === 0x07) {
				this.curr = v;
			} else if (off >= 0x08 && off <= 0x0F) {
				this.mar[off - 8] = v;
			}
			return;
		}

		if (page === 3) {
			switch (off) {
				case 0x01: this.reg9346Cr = v; break;
				case 0x04: this.config1 = v; break;
				case 0x05: this.config2 = v; break;
				case 0x06: this.config3 = v; break;
			}
		}
	}

	in16(port: number): number {
		const off = this.portOffset(port);
		if (off >= 0x10 && off <= 0x17) {
			return this.readData16();
		}
		return this.in8(port) | (this.in8((port + 1) & 0xFFFF) << 8);
	}

	out16(port: number, value: number): void {
		const off = this.portOffset(port);
		const v = value & 0xFFFF;
		if (off >= 0x10 && off <= 0x17) {
			this.writeData16(v);
			return;
		}
		this.out8(port, v & 0xFF);
		this.out8((port + 1) & 0xFFFF, (v >>> 8) & 0xFF);
	}

	in32(port: number): number {
		const off = this.portOffset(port);
		if (off >= 0x10 && off <= 0x17) {
			const lo = this.readData16();
			const hi = this.readData16();
			return (lo | (hi << 16)) >>> 0;
		}
		return (this.in16(port) | (this.in16((port + 2) & 0xFFFF) << 16)) >>> 0;
	}

	out32(port: number, value: number): void {
		const off = this.portOffset(port);
		const v = value >>> 0;
		if (off >= 0x10 && off <= 0x17) {
			this.writeData16(v & 0xFFFF);
			this.writeData16((v >>> 16) & 0xFFFF);
			return;
		}
		this.out16(port, v & 0xFFFF);
		this.out16((port + 2) & 0xFFFF, (v >>> 16) & 0xFFFF);
	}

	exportState(): {
		pciBase: number;
		irq?: number;
		mac: number[];
		cr: number;
		pstart: number;
		pstop: number;
		bnry: number;
		tpsr: number;
		tbcr: number;
		tsr: number;
		isr: number;
		imr: number;
		rsar: number;
		rbcr: number;
		rcr: number;
		tcr: number;
		dcr: number;
		rsr: number;
		curr: number;
		par: number[];
		mar: number[];
		reg9346Cr: number;
		config1: number;
		config2: number;
		config3: number;
		irqAsserted: boolean;
		sram: Uint8Array;
	} {
		return {
			pciBase: this.pciBase & 0xFFFF,
			irq: this.irq & 0x0F,
			mac: Array.from(this.mac),
			cr: this.cr & 0xFF,
			pstart: this.pstart & 0xFF,
			pstop: this.pstop & 0xFF,
			bnry: this.bnry & 0xFF,
			tpsr: this.tpsr & 0xFF,
			tbcr: this.tbcr & 0xFFFF,
			tsr: this.tsr & 0xFF,
			isr: this.isr & 0xFF,
			imr: this.imr & 0xFF,
			rsar: this.rsar & 0xFFFF,
			rbcr: this.rbcr & 0xFFFF,
			rcr: this.rcr & 0xFF,
			tcr: this.tcr & 0xFF,
			dcr: this.dcr & 0xFF,
			rsr: this.rsr & 0xFF,
			curr: this.curr & 0xFF,
			par: Array.from(this.par),
			mar: Array.from(this.mar),
			reg9346Cr: this.reg9346Cr & 0xFF,
			config1: this.config1 & 0xFF,
			config2: this.config2 & 0xFF,
			config3: this.config3 & 0xFF,
			irqAsserted: this.irqAsserted,
			sram: new Uint8Array(this.sram),
		};
	}

	importState(state: ReturnType<Ne2000Nic['exportState']>, memory?: DosMemory): void {
		const targetBase = state.pciBase & 0xFFE0;
		if (targetBase >= 0x100) {
			if (memory && targetBase !== this.pciBase) {
				this.relocatePciBase(memory, targetBase);
			} else {
				this.pciBase = targetBase;
			}
		}
		if (typeof state.irq === 'number') {
			this.irq = state.irq & 0x0F;
		}
		for (let i = 0; i < 6; i++) this.mac[i] = (state.mac[i] ?? this.mac[i]) & 0xFF;
		this.buildProm();
		this.cr = state.cr & 0xFF;
		this.pstart = state.pstart & 0xFF;
		this.pstop = state.pstop & 0xFF;
		this.bnry = state.bnry & 0xFF;
		this.tpsr = state.tpsr & 0xFF;
		this.tbcr = state.tbcr & 0xFFFF;
		this.tsr = state.tsr & 0xFF;
		this.isr = state.isr & 0xFF;
		this.imr = state.imr & 0xFF;
		this.rsar = state.rsar & 0xFFFF;
		this.rbcr = state.rbcr & 0xFFFF;
		this.rcr = state.rcr & 0xFF;
		this.tcr = state.tcr & 0xFF;
		this.dcr = state.dcr & 0xFF;
		this.rsr = state.rsr & 0xFF;
		this.curr = state.curr & 0xFF;
		for (let i = 0; i < 6; i++) this.par[i] = (state.par[i] ?? 0) & 0xFF;
		for (let i = 0; i < 8; i++) this.mar[i] = (state.mar[i] ?? 0) & 0xFF;
		this.reg9346Cr = state.reg9346Cr & 0xFF;
		this.config1 = state.config1 & 0xFF;
		this.config2 = state.config2 & 0xFF;
		this.config3 = state.config3 & 0xFF;
		this.irqAsserted = Boolean(state.irqAsserted);
		this.sram.set(state.sram.subarray(0, Math.min(this.sram.length, state.sram.length)));
	}
}
