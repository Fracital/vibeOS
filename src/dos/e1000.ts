// Intel 82540EM Gigabit Ethernet controller, PCI 8086:100E revision 03 at 00:03.0 with subsystem
// 1AF4:1100: the identity QEMU gives its e1000, which the Tiny images were installed with (Tiny 10
// has E1G60 bound to exactly that device, so the driver starts with no new-hardware install).
// Windows Vista through 11 bind it with their inbox driver (nete1g32.inf on
// Tiny 10, nete1g3e.inf on Tiny 8.1 and 11; Tiny 7 was stripped of it). None of Windows 7 and later
// carries a driver for the RTL8029 in ne2000.ts, so disks that boot BOOTMGR get this adapter while
// NTLDR systems, DOS and Windows 9x keep the NE2000 (the SandboXP image has neither driver, not
// even in driver.cab or sp3.cab).
//
// The register file sits in a 128 KiB memory BAR and behind the IOADDR/IODATA window of a 64-byte
// I/O BAR. Implemented: the 64-word Microwire EEPROM (bit-banged through EECD and read through
// EERD), the M88E1011 PHY behind MDIC, legacy and extended transmit descriptors with IPv4, TCP and
// UDP checksum insertion and TCP segmentation (Windows turns on Large Send Offload by default),
// legacy receive descriptors with the exact-match, multicast hash and broadcast filters, the
// statistics block (clear on read), and the ICR/ICS/IMS/IMC interrupt registers. Descriptor rings
// and buffers live in guest RAM and move through busDma.ts. Interrupt moderation timers (ITR,
// RDTR, RADV, TIDV, TADV) are accepted and ignored: every event interrupts at once.

import { dmaReadGuest, dmaWriteGuest } from './busDma';
import type { GuestNic } from './guestNic';
import type { DosMemory, IoPortHandler, MmioHandler } from './memory';
import { PciDevice } from './pci';

export const E1000_VENDOR_ID = 0x8086;
export const E1000_DEVICE_ID = 0x100E;
export const E1000_SUBSYSTEM_VENDOR_ID = 0x1AF4;
export const E1000_SUBSYSTEM_ID = 0x1100;
export const E1000_MMIO_BASE = 0xFEBA0000;
export const E1000_MMIO_SIZE = 0x20000;
export const E1000_IO_BASE = 0xC400;
export const E1000_IO_SIZE = 0x40;
// the RTL8029's slot, which the NIC model replaces; INTA of slot 3 is GSI 11 in the DSDT _PRT
// (acpi.ts) and the $PIR link for IRQ 11
export const E1000_DEFAULT_IRQ = 11;
export const E1000_PCI_SLOT = 3;

// register byte offsets
const CTRL = 0x0000;
const STATUS = 0x0008;
const EECD = 0x0010;
const EERD = 0x0014;
const MDIC = 0x0020;
const ICR = 0x00C0;
const ICS = 0x00C8;
const IMS = 0x00D0;
const IMC = 0x00D8;
const RCTL = 0x0100;
const TCTL = 0x0400;
const LEDCTL = 0x0E00;
const PBA = 0x1000;
const RDBAL = 0x2800;
const RDBAH = 0x2804;
const RDLEN = 0x2808;
const RDH = 0x2810;
const RDT = 0x2818;
const TDBAL = 0x3800;
const TDBAH = 0x3804;
const TDLEN = 0x3808;
const TDH = 0x3810;
const TDT = 0x3818;
const STATS_START = 0x4000;
const STATS_END = 0x4100;
const MTA = 0x5200;
const RA = 0x5400;

// statistics registers
const MPC = 0x4010;
const GPRC = 0x4074;
const BPRC = 0x4078;
const MPRC = 0x407C;
const GPTC = 0x4080;
const GORCL = 0x4088;
const GOTCL = 0x4090;
const RNBC = 0x40A0;
const ROC = 0x40AC;
const TORL = 0x40C0;
const TOTL = 0x40C8;
const TPR = 0x40D0;
const TPT = 0x40D4;
const MPTC = 0x40F0;
const BPTC = 0x40F4;

const CTRL_SLU = 1 << 6;
const CTRL_RST = 1 << 26;
const CTRL_PHY_RST = 1 << 31;

// full duplex, link up, 1000 Mb/s (and the matching ASDV), MTXCKOK, GIO master enable
const STATUS_LINK_UP = 0x80080783;

const EECD_SK = 0x01;
const EECD_CS = 0x02;
const EECD_DI = 0x04;
const EECD_DO = 0x08;
const EECD_GNT = 0x80;
const EECD_PRES = 0x100;

const EERD_START = 0x01;
const EERD_DONE = 0x10;

const MDIC_OP_WRITE = 0x04000000;
const MDIC_OP_READ = 0x08000000;
const MDIC_READY = 0x10000000;
const MDIC_INT_EN = 0x20000000;
const MDIC_ERROR = 0x40000000;

export const E1000_ICR_TXDW = 0x01;
export const E1000_ICR_TXQE = 0x02;
export const E1000_ICR_LSC = 0x04;
export const E1000_ICR_RXDMT0 = 0x10;
export const E1000_ICR_RXO = 0x40;
export const E1000_ICR_RXT0 = 0x80;
const ICR_MDAC = 0x200;

const RCTL_EN = 1 << 1;
const RCTL_UPE = 1 << 3;
const RCTL_MPE = 1 << 4;
const RCTL_LPE = 1 << 5;
const RCTL_BAM = 1 << 15;
const RCTL_BSEX = 1 << 25;
const RCTL_SECRC = 1 << 26;

const TCTL_EN = 1 << 1;

// transmit command bits (legacy CMD and extended DCMD/TUCMD share the positions)
const TXD_CMD_EOP = 0x01;
const TXD_CMD_IC = 0x04;
const TXD_CMD_TSE = 0x04;
const TXD_CMD_RS = 0x08;
const TXD_CMD_RPS = 0x10;
const TXD_CMD_DEXT = 0x20;
const TXD_STA_DD = 0x01;
const TXD_POPTS_IXSM = 0x01;
const TXD_POPTS_TXSM = 0x02;
const TUCMD_TCP = 0x01;
const TUCMD_IP = 0x02;

const RXD_STA_DD = 0x01;
const RXD_STA_EOP = 0x02;
// "ignore checksum indication": RXCSUM offload is not modelled, so the driver checks every packet
const RXD_STA_IXSM = 0x04;

const MIN_FRAME = 60;
const MAX_FRAME = 1522;
const MAX_LONG_FRAME = 16384;
// a TCP segmentation context covers at most 64 KiB of payload plus the header template
const TX_BUF_SIZE = 0x10000 + 0x400;

// 64-word EEPROM image: words 0..2 hold the MAC, 0x0A the init control word, 0x0B..0x0E the
// subsystem and device IDs, 0x3F makes the sum of all words 0xBABA
const EEPROM_TEMPLATE = [
	0x0000, 0x0000, 0x0000, 0x0000, 0xFFFF, 0x0000, 0x0000, 0x0000,
	0x3000, 0x1000, 0x6403, E1000_SUBSYSTEM_ID, E1000_SUBSYSTEM_VENDOR_ID, E1000_DEVICE_ID, 0x8086, 0x3040,
	0x0008, 0x2000, 0x7E14, 0x0048, 0x1000, 0x00D8, 0x0000, 0x2700,
	0x6CC9, 0x3150, 0x0722, 0x040B, 0x0984, 0x0000, 0xC000, 0x0706,
	0x1008, 0x0000, 0x0F04, 0x7FFF, 0x4D01, 0xFFFF, 0xFFFF, 0xFFFF,
	0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF,
	0x0100, 0x4000, 0x121C, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF,
	0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0x0000,
];

// M88E1011 PHY registers after reset: autonegotiation done, 1000BASE-T full duplex, link up
const PHY_DEFAULTS: Array<[number, number]> = [
	[0x00, 0x1140], // control: autoneg enable, full duplex, 1000 Mb/s
	[0x01, 0x796D], // status: autoneg complete, link up
	[0x02, 0x0141], // PHY ID 1
	[0x03, 0x0C20], // PHY ID 2 (M88E1011)
	[0x04, 0x0DE1], // autoneg advertisement
	[0x05, 0x45E1], // link partner ability
	[0x06, 0x0001], // autoneg expansion
	[0x09, 0x0E00], // 1000BASE-T control
	[0x0A, 0x3C00], // 1000BASE-T status: partner 1000 FD/HD, local and remote receiver OK
	[0x0F, 0x3000], // extended status
	[0x10, 0x0360], // PHY specific control
	[0x11, 0xAC00], // PHY specific status: 1000 Mb/s, full duplex, resolved, link up
	[0x14, 0x0C60], // extended PHY specific control
];

function fold(sum: number): number {
	while (sum > 0xFFFF) sum = (sum & 0xFFFF) + (sum >>> 16);
	return sum;
}

function sum16(buf: Uint8Array, start: number, end: number): number {
	let sum = 0;
	let i = start;
	for (; i + 1 < end; i += 2) sum += (buf[i] << 8) | buf[i + 1];
	if (i < end) sum += buf[i] << 8;
	return sum;
}

// ones-complement checksum of buf[start, end) stored big endian at buf[at]
function insertChecksum(buf: Uint8Array, len: number, start: number, at: number, end: number): void {
	const stop = end > 0 ? Math.min(len, end) : len;
	if (at + 1 >= len || start >= stop) return;
	const c = ~fold(sum16(buf, start, stop)) & 0xFFFF;
	buf[at] = c >>> 8;
	buf[at + 1] = c & 0xFF;
}

function rd16be(b: Uint8Array, o: number): number {
	return (b[o] << 8) | b[o + 1];
}

function wr16be(b: Uint8Array, o: number, v: number): void {
	b[o] = (v >>> 8) & 0xFF;
	b[o + 1] = v & 0xFF;
}

function wr32be(b: Uint8Array, o: number, v: number): void {
	b[o] = (v >>> 24) & 0xFF;
	b[o + 1] = (v >>> 16) & 0xFF;
	b[o + 2] = (v >>> 8) & 0xFF;
	b[o + 3] = v & 0xFF;
}

interface TxContext {
	ipcss: number;
	ipcso: number;
	ipcse: number;
	tucss: number;
	tucso: number;
	tucse: number;
	paylen: number;
	tucmd: number;
	hdrlen: number;
	mss: number;
}

function emptyContext(): TxContext {
	return { ipcss: 0, ipcso: 0, ipcse: 0, tucss: 0, tucso: 0, tucse: 0, paylen: 0, tucmd: 0, hdrlen: 0, mss: 0 };
}

export interface E1000Options {
	mac?: Uint8Array | number[];
	mmioBase?: number;
	ioBase?: number;
	irq?: number;
}

export interface E1000State {
	mmioBase: number;
	ioBase: number;
	irq: number;
	mac: number[];
	// nonzero registers as [dword index, value] pairs
	regs: number[];
	phy: number[];
	eeprom: { valIn: number; bitsIn: number; outPos: number; reading: boolean; lastEecd: number };
	ioAddr: number;
	ctx: TxContext;
	txLen: number;
	txPending: Uint8Array;
	txPopts: number;
	txTse: boolean;
	txLegacyCso: number;
	txLegacyCss: number;
	txLegacyIc: boolean;
	irqAsserted?: boolean;
}

export class E1000Nic implements GuestNic, IoPortHandler {
	readonly mac = new Uint8Array(6);
	readonly eeprom = new Uint16Array(64);
	irq: number;

	onTxFrame: ((frame: Uint8Array) => void) | null = null;
	onRxIrq: (() => void) | null = null;
	onRxRingFreed: (() => void) | null = null;

	private memory: DosMemory | null = null;
	private mmioBase: number;
	private ioBase: number;
	private mmioMapped = false;
	private ioMapped = false;

	private readonly regs = new Uint32Array(E1000_MMIO_SIZE >>> 2);
	private readonly phy = new Uint16Array(32);
	private ioAddr = 0;

	// Microwire shift state
	private eeValIn = 0;
	private eeBitsIn = 0;
	private eeOutPos = 0;
	private eeReading = false;
	private eeLastEecd = 0;

	// transmit state carried across descriptors of one packet
	private ctx: TxContext = emptyContext();
	private readonly txBuf = new Uint8Array(TX_BUF_SIZE);
	private readonly segBuf = new Uint8Array(MAX_LONG_FRAME + 256);
	private txLen = 0;
	private txPopts = 0;
	private txTse = false;
	private txLegacyCso = 0;
	private txLegacyCss = 0;
	private txLegacyIc = false;
	private readonly txDesc = new Uint8Array(16);
	private readonly txDescView = new DataView(this.txDesc.buffer);

	private readonly rxScratch = new Uint8Array(MAX_LONG_FRAME + 4);
	private readonly rxDesc = new Uint8Array(16);
	private readonly rxDescView = new DataView(this.rxDesc.buffer);
	private readonly descWb = new Uint8Array(8);
	private readonly ddByte = new Uint8Array([TXD_STA_DD]);
	private rxIrqDeferred = false;
	private irqAsserted = false;
	private inTx = false;

	readonly mmioHandler: MmioHandler;

	constructor(options?: E1000Options) {
		const defaultMac = [0x52, 0x54, 0x00, 0x12, 0x34, 0x56];
		const macSrc = options?.mac && options.mac.length === 6 ? options.mac : defaultMac;
		for (let i = 0; i < 6; i++) this.mac[i] = macSrc[i] & 0xFF;
		this.mmioBase = (options?.mmioBase ?? E1000_MMIO_BASE) >>> 0;
		this.ioBase = (options?.ioBase ?? E1000_IO_BASE) & 0xFFC0;
		this.irq = options?.irq ?? E1000_DEFAULT_IRQ;
		this.mmioHandler = {
			read8: (off: number) => (this.read32(off & ~3) >>> ((off & 3) * 8)) & 0xFF,
			read16: (off: number) => (this.read32(off & ~3) >>> ((off & 2) * 8)) & 0xFFFF,
			read32: (off: number) => this.read32(off),
			write8: (off: number, val: number) => this.writePartial(off, val & 0xFF, 0xFF, (off & 3) * 8),
			write16: (off: number, val: number) => this.writePartial(off, val & 0xFFFF, 0xFFFF, (off & 2) * 8),
			write32: (off: number, val: number) => this.write32(off, val),
		};
		this.buildEeprom();
		this.reset();
	}

	get mmioAddress(): number {
		return this.mmioBase;
	}

	get ioAddress(): number {
		return this.ioBase;
	}

	private buildEeprom(): void {
		for (let i = 0; i < 64; i++) this.eeprom[i] = EEPROM_TEMPLATE[i];
		this.eeprom[0] = this.mac[0] | (this.mac[1] << 8);
		this.eeprom[1] = this.mac[2] | (this.mac[3] << 8);
		this.eeprom[2] = this.mac[4] | (this.mac[5] << 8);
		let sum = 0;
		for (let i = 0; i < 63; i++) sum += this.eeprom[i];
		this.eeprom[63] = (0xBABA - sum) & 0xFFFF;
	}

	reset(): void {
		this.regs.fill(0);
		this.regs[CTRL >>> 2] = 0x00140240; // SWDPIN0, SWDPIN2, 1000 Mb/s, link up
		this.regs[STATUS >>> 2] = STATUS_LINK_UP;
		this.regs[LEDCTL >>> 2] = 0x07068302;
		this.regs[PBA >>> 2] = 0x00100030; // 48 KiB receive, 16 KiB transmit packet buffer
		this.regs[RA >>> 2] = (this.mac[0] | (this.mac[1] << 8) | (this.mac[2] << 16) | (this.mac[3] << 24)) >>> 0;
		this.regs[(RA + 4) >>> 2] = (this.mac[4] | (this.mac[5] << 8) | 0x80000000) >>> 0; // AV
		this.phy.fill(0);
		for (const [r, v] of PHY_DEFAULTS) this.phy[r] = v;
		this.eeValIn = 0;
		this.eeBitsIn = 0;
		this.eeOutPos = 0;
		this.eeReading = false;
		this.eeLastEecd = 0;
		this.ctx = emptyContext();
		this.txLen = 0;
		this.txPopts = 0;
		this.txTse = false;
		this.txLegacyIc = false;
		this.rxIrqDeferred = false;
		this.irqAsserted = false;
	}

	attachToMemory(memory: DosMemory): void {
		this.memory = memory;
		if (!this.mmioMapped && this.mmioBase >= 0x100000) {
			memory.registerMmio(this.mmioBase, E1000_MMIO_SIZE, this.mmioHandler);
			this.mmioMapped = true;
		}
		if (!this.ioMapped && this.ioBase >= 0x100) {
			memory.registerIoPortRange(this.ioBase, this.ioBase + E1000_IO_SIZE - 1, this);
			this.ioMapped = true;
		}
	}

	detachFromMemory(memory: DosMemory): void {
		if (this.mmioMapped) memory.unregisterMmio(this.mmioBase);
		if (this.ioMapped) memory.unregisterIoPortRange(this.ioBase, this.ioBase + E1000_IO_SIZE - 1);
		this.mmioMapped = false;
		this.ioMapped = false;
	}

	relocateMmio(memory: DosMemory, newBase: number): void {
		const next = (newBase & ~(E1000_MMIO_SIZE - 1)) >>> 0;
		// a BAR of 0 (still unassigned, or from an older snapshot) must not cover low RAM
		if (next < 0x100000 || next === this.mmioBase) return;
		if (this.mmioMapped) memory.unregisterMmio(this.mmioBase);
		this.mmioBase = next;
		if (this.mmioMapped) memory.registerMmio(this.mmioBase, E1000_MMIO_SIZE, this.mmioHandler);
	}

	relocateIo(memory: DosMemory, newBase: number): void {
		const next = newBase & 0xFFC0;
		// never shadow the legacy PIC, PIT, 8042 and CMOS ports
		if (next < 0x100 || next === this.ioBase) return;
		if (this.ioMapped) memory.unregisterIoPortRange(this.ioBase, this.ioBase + E1000_IO_SIZE - 1);
		this.ioBase = next;
		if (this.ioMapped) memory.registerIoPortRange(this.ioBase, this.ioBase + E1000_IO_SIZE - 1, this);
	}

	// --- interrupts ---

	private pulseIrq(): void {
		this.irqAsserted = true;
		this.memory?.raiseIrq(this.irq);
	}

	private syncIrq(): void {
		const want = (this.regs[ICR >>> 2] & this.regs[IMS >>> 2]) !== 0;
		if (want && !this.irqAsserted) {
			this.irqAsserted = true;
			this.memory?.raiseIrq(this.irq);
		} else if (!want && this.irqAsserted) {
			this.irqAsserted = false;
			this.memory?.lowerIrq(this.irq);
		}
	}

	// sets cause bits; interrupts when an enabled cause is newly pending. A pulse can be lost while
	// the I/O APIC still holds the line's remote IRR, so IMS writes, flushRxIrq and the end of a
	// transmit pass pulse again whenever an enabled cause is pending.
	private setCause(cause: number, defer = false): boolean {
		const ims = this.regs[IMS >>> 2];
		const prev = this.regs[ICR >>> 2];
		this.regs[ICR >>> 2] = (prev | cause) >>> 0;
		if ((cause & ims & ~prev) === 0) return false;
		if (defer) {
			this.rxIrqDeferred = true;
			return false;
		}
		this.pulseIrq();
		return true;
	}

	private pulseIfPending(): boolean {
		if ((this.regs[ICR >>> 2] & this.regs[IMS >>> 2]) === 0) return false;
		this.pulseIrq();
		return true;
	}

	flushRxIrq(): void {
		const deferred = this.rxIrqDeferred;
		this.rxIrqDeferred = false;
		if (this.pulseIfPending() && deferred) this.onRxIrq?.();
	}

	// --- register file ---

	read32(offset: number): number {
		const off = offset & (E1000_MMIO_SIZE - 4);
		const idx = off >>> 2;
		switch (off) {
			case ICR: {
				const v = this.regs[idx];
				this.regs[idx] = 0;
				this.syncIrq();
				return v;
			}
			case EECD:
				return this.readEecd();
			default:
				break;
		}
		if (off >= STATS_START && off < STATS_END) {
			const v = this.regs[idx];
			this.regs[idx] = 0;
			return v;
		}
		return this.regs[idx];
	}

	private writePartial(offset: number, val: number, mask: number, shift: number): void {
		const off = offset & (E1000_MMIO_SIZE - 4);
		// write-one registers take only the written bits, never a read-back of the others
		if (off === ICR || off === ICS || off === IMS || off === IMC) {
			this.write32(off, (val << shift) >>> 0);
			return;
		}
		const cur = off === EECD ? this.eeLastEecd : this.regs[off >>> 2];
		this.write32(off, ((cur & ~(mask << shift)) | (val << shift)) >>> 0);
	}

	write32(offset: number, value: number): void {
		const off = offset & (E1000_MMIO_SIZE - 4);
		const idx = off >>> 2;
		const v = value >>> 0;
		switch (off) {
			case CTRL: {
				if ((v & CTRL_RST) !== 0) {
					const was = this.irqAsserted;
					this.reset();
					if (was) this.memory?.lowerIrq(this.irq);
					return;
				}
				// STATUS already reports STATUS_LINK_UP; avoid a spurious synchronous ICR_LSC
				// storm in e1G5132e.sys before it sets its software interrupts-enabled flag.
				this.regs[idx] = (v & ~(CTRL_RST | CTRL_PHY_RST)) >>> 0;
				return;
			}
			case STATUS:
				return;
			case EECD:
				this.writeEecd(v);
				return;
			case EERD:
				if ((v & EERD_START) !== 0) {
					const addr = (v >>> 8) & 0xFF;
					const data = addr < 64 ? this.eeprom[addr] : 0xFFFF;
					this.regs[idx] = ((data << 16) | (addr << 8) | EERD_DONE) >>> 0;
				} else {
					this.regs[idx] = (v & ~EERD_DONE) >>> 0;
				}
				return;
			case MDIC:
				this.writeMdic(v);
				return;
			case ICR:
				this.regs[idx] = (this.regs[idx] & ~v) >>> 0;
				this.syncIrq();
				return;
			case ICS:
				this.setCause(v);
				return;
			case IMS:
				this.regs[idx] = (this.regs[idx] | v) >>> 0;
				this.pulseIfPending();
				return;
			case IMC:
				this.regs[IMS >>> 2] = (this.regs[IMS >>> 2] & ~v) >>> 0;
				this.syncIrq();
				return;
			case RCTL: {
				const prev = this.regs[idx];
				this.regs[idx] = v;
				if ((v & RCTL_EN) !== 0 && (prev & RCTL_EN) === 0) this.onRxRingFreed?.();
				return;
			}
			case RDLEN:
			case TDLEN:
				this.regs[idx] = v & 0xFFF80;
				return;
			case RDH:
			case TDH:
				this.regs[idx] = v & 0xFFFF;
				return;
			case RDT:
				this.regs[idx] = v & 0xFFFF;
				this.onRxRingFreed?.();
				return;
			case TDT:
				this.regs[idx] = v & 0xFFFF;
				this.processTx();
				return;
			case TCTL:
				this.regs[idx] = v;
				if ((v & TCTL_EN) !== 0) this.processTx();
				return;
			default:
				break;
		}
		if (off >= STATS_START && off < STATS_END) return;
		this.regs[idx] = v;
	}

	// --- EEPROM ---

	private readEecd(): number {
		let v = (this.eeLastEecd & ~EECD_DO) | EECD_PRES | EECD_GNT;
		if (!this.eeReading) {
			v |= EECD_DO;
		} else {
			const word = this.eeprom[(this.eeOutPos >>> 4) & 0x3F];
			if (((word >>> (15 - (this.eeOutPos & 0xF))) & 1) !== 0) v |= EECD_DO;
		}
		return v >>> 0;
	}

	// 93C46 Microwire: CS high, then start bit, opcode 10 (read) and a 6-bit address clocked in on
	// rising SK, then 16 data bits per word clocked out MSB first, advancing on falling SK
	private writeEecd(v: number): void {
		const prev = this.eeLastEecd;
		this.eeLastEecd = v & ~EECD_DO;
		if ((v & EECD_CS) === 0) return;
		if ((prev & EECD_CS) === 0) {
			this.eeValIn = 0;
			this.eeBitsIn = 0;
			this.eeOutPos = 0;
			this.eeReading = false;
		}
		if (((v ^ prev) & EECD_SK) === 0) return;
		if ((v & EECD_SK) === 0) {
			this.eeOutPos++;
			return;
		}
		this.eeValIn = ((this.eeValIn << 1) | ((v & EECD_DI) !== 0 ? 1 : 0)) & 0xFFFF;
		this.eeBitsIn++;
		if (this.eeBitsIn === 9 && !this.eeReading) {
			// the falling edge after the last address bit moves to bit 15 of the addressed word
			this.eeOutPos = ((this.eeValIn & 0x3F) << 4) - 1;
			this.eeReading = ((this.eeValIn >>> 6) & 7) === 6;
		}
	}

	// --- PHY ---

	private writeMdic(v: number): void {
		const reg = (v >>> 16) & 0x1F;
		const phyAddr = (v >>> 21) & 0x1F;
		let data = v & 0xFFFF;
		let result = v & 0x0FFFFFFF;
		if (phyAddr !== 1) {
			result |= MDIC_ERROR;
		} else if ((v & MDIC_OP_READ) !== 0) {
			data = this.phy[reg];
			result = (result & ~0xFFFF) | data;
		} else if ((v & MDIC_OP_WRITE) !== 0) {
			this.writePhy(reg, data);
		}
		this.regs[MDIC >>> 2] = (result | MDIC_READY) >>> 0;
		if ((v & MDIC_INT_EN) !== 0) this.setCause(ICR_MDAC);
	}

	private writePhy(reg: number, data: number): void {
		if (reg === 0x00) {
			// reset (bit 15) and restart autonegotiation (bit 9) complete at once; link stays up
			this.phy[0] = data & ~0x8200;
			// PHY reset / autoneg restart completes immediately while link stays up; avoid
			// a synchronous ICR_LSC storm while drivers such as e1G5132e.sys mask ISR entry.
			if ((data & 0x8200) !== 0) {
				this.phy[1] |= 0x0024;
			}
			return;
		}
		if (reg === 0x01 || reg === 0x02 || reg === 0x03 || reg === 0x05 || reg === 0x0A || reg === 0x11) return;
		this.phy[reg] = data;
	}

	// --- statistics ---

	private stat(off: number, n = 1): void {
		this.regs[off >>> 2] = (this.regs[off >>> 2] + n) >>> 0;
	}

	private stat64(off: number, n: number): void {
		const lo = this.regs[off >>> 2] + n;
		this.regs[off >>> 2] = lo >>> 0;
		if (lo > 0xFFFFFFFF) this.regs[(off + 4) >>> 2] = (this.regs[(off + 4) >>> 2] + 1) >>> 0;
	}

	// --- receive ---

	private acceptsFrame(frame: Uint8Array): boolean {
		const rctl = this.regs[RCTL >>> 2];
		if (frame.length < 6) return false;
		const isGroup = (frame[0] & 1) !== 0;
		if (isGroup) {
			const isBroadcast = frame[0] === 0xFF && frame[1] === 0xFF && frame[2] === 0xFF &&
				frame[3] === 0xFF && frame[4] === 0xFF && frame[5] === 0xFF;
			if (isBroadcast) return (rctl & RCTL_BAM) !== 0 || (rctl & RCTL_MPE) !== 0;
			if ((rctl & RCTL_MPE) !== 0) return true;
			// multicast offset (RCTL.MO) picks which 12 bits of the address index the 4096-bit table
			const shift = [4, 3, 2, 0][(rctl >>> 12) & 3];
			const hash = (((frame[5] << 8) | frame[4]) >>> shift) & 0xFFF;
			return ((this.regs[(MTA >>> 2) + (hash >>> 5)] >>> (hash & 31)) & 1) !== 0;
		}
		if ((rctl & RCTL_UPE) !== 0) return true;
		const lo = (frame[0] | (frame[1] << 8) | (frame[2] << 16) | (frame[3] << 24)) >>> 0;
		const hi = frame[4] | (frame[5] << 8);
		for (let i = 0; i < 16; i++) {
			const rah = this.regs[(RA >>> 2) + i * 2 + 1];
			if ((rah & 0x80000000) === 0) continue;
			if (this.regs[(RA >>> 2) + i * 2] === lo && (rah & 0xFFFF) === hi) return true;
		}
		return false;
	}

	private rxBufferSize(rctl: number): number {
		const bsize = (rctl >>> 16) & 3;
		if ((rctl & RCTL_BSEX) !== 0) return bsize === 1 ? 16384 : bsize === 2 ? 8192 : bsize === 3 ? 4096 : 2048;
		return bsize === 0 ? 2048 : bsize === 1 ? 1024 : bsize === 2 ? 512 : 256;
	}

	receiveFrame(frame: Uint8Array, deferIrq = false): boolean {
		const memory = this.memory;
		if (!memory) return false;
		const rctl = this.regs[RCTL >>> 2];
		if ((rctl & RCTL_EN) === 0) return false;
		// a frame the address filter rejects is consumed, the way the wire would drop it
		if (!this.acceptsFrame(frame)) return true;
		const maxLen = (rctl & RCTL_LPE) !== 0 ? MAX_LONG_FRAME : MAX_FRAME;
		if (frame.length > maxLen) {
			this.stat(ROC);
			return true;
		}
		const n = this.regs[RDLEN >>> 2] >>> 4;
		const rdh = this.regs[RDH >>> 2];
		const rdt = this.regs[RDT >>> 2];
		if (n === 0 || rdh >= n || rdt >= n || this.regs[RDBAH >>> 2] !== 0) return false;

		const len = frame.length < MIN_FRAME ? MIN_FRAME : frame.length;
		// without SECRC the length the driver sees includes the 4 FCS bytes, which it strips
		const total = len + ((rctl & RCTL_SECRC) !== 0 ? 0 : 4);
		const scratch = this.rxScratch;
		scratch.set(frame, 0);
		scratch.fill(0, frame.length, total);

		const bufSize = this.rxBufferSize(rctl);
		const needed = Math.ceil(total / bufSize);
		const avail = (rdt - rdh + n) % n;
		if (avail < needed) {
			this.stat(RNBC);
			this.stat(MPC);
			this.setCause(E1000_ICR_RXO, deferIrq);
			return false;
		}

		const base = this.regs[RDBAL >>> 2] & ~0xF;
		let head = rdh;
		let done = 0;
		while (done < total) {
			const descAddr = (base + head * 16) >>> 0;
			dmaReadGuest(memory, descAddr, this.rxDesc, 0, 16);
			const bufAddr = this.rxDescView.getUint32(0, true);
			const bufHi = this.rxDescView.getUint32(4, true);
			const chunk = Math.min(bufSize, total - done);
			if (bufHi === 0 && bufAddr !== 0) dmaWriteGuest(memory, bufAddr, scratch, done, chunk);
			done += chunk;
			const wb = this.descWb;
			wb[0] = chunk & 0xFF;
			wb[1] = chunk >>> 8;
			wb[2] = 0;
			wb[3] = 0;
			wb[4] = RXD_STA_DD | RXD_STA_IXSM | (done >= total ? RXD_STA_EOP : 0);
			wb[5] = 0;
			wb[6] = 0;
			wb[7] = 0;
			dmaWriteGuest(memory, descAddr + 8, wb, 0, 8);
			head = (head + 1) % n;
		}
		this.regs[RDH >>> 2] = head;

		this.stat(GPRC);
		this.stat(TPR);
		this.stat64(GORCL, total);
		this.stat64(TORL, total);
		if ((frame[0] & 1) !== 0) this.stat(frame[0] === 0xFF && frame[1] === 0xFF ? BPRC : MPRC);

		let cause = E1000_ICR_RXT0;
		const left = avail - needed;
		if (left <= n >>> (((rctl >>> 8) & 3) + 1)) cause |= E1000_ICR_RXDMT0;
		if (this.setCause(cause, deferIrq)) this.onRxIrq?.();
		return true;
	}

	// --- transmit ---

	private processTx(): void {
		const memory = this.memory;
		if (!memory || this.inTx) return;
		if ((this.regs[TCTL >>> 2] & TCTL_EN) === 0) return;
		const n = this.regs[TDLEN >>> 2] >>> 4;
		if (n === 0 || this.regs[TDBAH >>> 2] !== 0) return;
		const base = this.regs[TDBAL >>> 2] & ~0xF;
		let head = this.regs[TDH >>> 2];
		const tail = this.regs[TDT >>> 2];
		if (head >= n || tail >= n) return;
		this.inTx = true;
		let processed = 0;
		try {
			while (head !== tail && processed < n) {
				const descAddr = (base + head * 16) >>> 0;
				dmaReadGuest(memory, descAddr, this.txDesc, 0, 16);
				const cmd = this.txDesc[11];
				this.handleTxDescriptor(memory, cmd);
				if ((cmd & (TXD_CMD_RS | TXD_CMD_RPS)) !== 0) {
					dmaWriteGuest(memory, descAddr + 12, this.ddByte, 0, 1);
				}
				head = (head + 1) % n;
				processed++;
			}
		} finally {
			this.inTx = false;
		}
		this.regs[TDH >>> 2] = head;
		if (processed > 0) {
			if (!this.setCause(E1000_ICR_TXDW | E1000_ICR_TXQE)) this.pulseIfPending();
		}
	}

	private handleTxDescriptor(memory: DosMemory, cmd: number): void {
		const d = this.txDesc;
		const view = this.txDescView;
		if ((cmd & TXD_CMD_DEXT) === 0) {
			// legacy descriptor
			const len = view.getUint16(8, true);
			if (this.txLen === 0) {
				this.txLegacyIc = (cmd & TXD_CMD_IC) !== 0;
				this.txLegacyCso = d[10];
				this.txLegacyCss = d[13];
				this.txTse = false;
				this.txPopts = 0;
			}
			this.appendTx(memory, view.getUint32(0, true), view.getUint32(4, true), len);
			if ((cmd & TXD_CMD_EOP) !== 0) {
				const pkt = this.txBuf.subarray(0, this.txLen);
				if (this.txLegacyIc) insertChecksum(pkt, pkt.length, this.txLegacyCss, this.txLegacyCso, 0);
				this.emit(pkt);
				this.txLen = 0;
			}
			return;
		}
		const dtyp = (d[10] >>> 4) & 0xF;
		if (dtyp === 0) {
			// context descriptor
			this.ctx = {
				ipcss: d[0],
				ipcso: d[1],
				ipcse: view.getUint16(2, true),
				tucss: d[4],
				tucso: d[5],
				tucse: view.getUint16(6, true),
				paylen: view.getUint32(8, true) & 0xFFFFF,
				tucmd: d[11],
				hdrlen: d[13],
				mss: view.getUint16(14, true),
			};
			return;
		}
		if (dtyp !== 1) return;
		// data descriptor
		if (this.txLen === 0) {
			this.txPopts = d[13];
			this.txTse = (cmd & TXD_CMD_TSE) !== 0;
			this.txLegacyIc = false;
		}
		this.appendTx(memory, view.getUint32(0, true), view.getUint32(4, true), view.getUint32(8, true) & 0xFFFFF);
		if ((cmd & TXD_CMD_EOP) === 0) return;
		if (this.txTse) {
			this.sendSegmented();
		} else {
			const pkt = this.txBuf.subarray(0, this.txLen);
			this.applyChecksums(pkt, pkt.length, false);
			this.emit(pkt);
		}
		this.txLen = 0;
	}

	private appendTx(memory: DosMemory, addrLo: number, addrHi: number, len: number): void {
		if (len === 0 || addrHi !== 0) return;
		const room = TX_BUF_SIZE - this.txLen;
		const n = Math.min(len, room);
		if (n > 0) dmaReadGuest(memory, addrLo, this.txBuf, this.txLen, n);
		this.txLen += n;
	}

	private applyChecksums(pkt: Uint8Array, len: number, ipv4: boolean): void {
		const c = this.ctx;
		if ((this.txPopts & TXD_POPTS_IXSM) !== 0 && (ipv4 || (c.tucmd & TUCMD_IP) !== 0)) {
			insertChecksum(pkt, len, c.ipcss, c.ipcso, c.ipcse > 0 ? c.ipcse + 1 : 0);
		}
		if ((this.txPopts & TXD_POPTS_TXSM) !== 0) {
			insertChecksum(pkt, len, c.tucss, c.tucso, c.tucse > 0 ? c.tucse + 1 : 0);
		}
	}

	// TCP segmentation: the header template is repeated in front of every MSS-sized slice of the
	// payload with the IP length and ID, the TCP sequence number and flags, and both checksums
	// redone per segment. The TCP checksum field arrives seeded with the pseudo-header sum
	// without the length, which is added here per segment.
	private sendSegmented(): void {
		const c = this.ctx;
		const hdr = c.hdrlen;
		const total = this.txLen;
		const buf = this.txBuf;
		if (hdr === 0 || c.mss === 0 || hdr > total || hdr + c.mss > this.segBuf.length) {
			const pkt = buf.subarray(0, total);
			this.applyChecksums(pkt, total, false);
			this.emit(pkt);
			return;
		}
		const isIpv4 = (c.tucmd & TUCMD_IP) !== 0;
		const isTcp = (c.tucmd & TUCMD_TCP) !== 0;
		const payTotal = total - hdr;
		const ipId = isIpv4 ? rd16be(buf, c.ipcss + 4) : 0;
		const seq = isTcp ? ((buf[c.tucss + 4] << 24) | (buf[c.tucss + 5] << 16) | (buf[c.tucss + 6] << 8) | buf[c.tucss + 7]) >>> 0 : 0;
		const flags = isTcp ? buf[c.tucss + 13] : 0;
		const seed = rd16be(buf, c.tucso);
		const ihl = (buf[c.ipcss] & 0x0F) * 4;
		const seg = this.segBuf;
		let off = 0;
		let index = 0;
		do {
			const n = Math.min(c.mss, payTotal - off);
			const len = hdr + n;
			const last = off + n >= payTotal;
			seg.set(buf.subarray(0, hdr), 0);
			seg.set(buf.subarray(hdr + off, hdr + off + n), hdr);
			if (isIpv4) {
				wr16be(seg, c.ipcss + 2, len - c.ipcss);
				wr16be(seg, c.ipcss + 4, (ipId + index) & 0xFFFF);
			} else {
				wr16be(seg, c.ipcss + 4, len - c.ipcss - 40);
			}
			if (isTcp) {
				wr32be(seg, c.tucss + 4, (seq + off) >>> 0);
				// FIN and PSH belong to the last segment only
				if (!last) seg[c.tucss + 13] = flags & ~0x09;
			} else {
				wr16be(seg, c.tucss + 4, len - c.tucss);
			}
			if ((this.txPopts & TXD_POPTS_IXSM) !== 0 && isIpv4) {
				wr16be(seg, c.ipcso, 0);
				const ipEnd = c.ipcse > 0 ? c.ipcse + 1 : c.ipcss + ihl;
				insertChecksum(seg, len, c.ipcss, c.ipcso, ipEnd);
			}
			if ((this.txPopts & TXD_POPTS_TXSM) !== 0) {
				wr16be(seg, c.tucso, fold(seed + (len - c.tucss)));
				insertChecksum(seg, len, c.tucss, c.tucso, 0);
			}
			this.emit(seg.subarray(0, len));
			off += n;
			index++;
		} while (off < payTotal);
	}

	private emit(frame: Uint8Array): void {
		if (frame.length === 0) return;
		this.stat(GPTC);
		this.stat(TPT);
		this.stat64(GOTCL, frame.length);
		this.stat64(TOTL, frame.length);
		if ((frame[0] & 1) !== 0) this.stat(frame[0] === 0xFF && frame[1] === 0xFF ? BPTC : MPTC);
		// MAC loopback (RCTL.LBM), used by driver self-tests: back into the receive ring
		if (((this.regs[RCTL >>> 2] >>> 6) & 3) !== 0) {
			this.receiveFrame(frame.slice(), false);
			return;
		}
		this.onTxFrame?.(frame);
	}

	// --- I/O BAR: IOADDR at 0, IODATA at 4 ---

	private ioOffset(port: number): number {
		return (port & 0xFFFF) - this.ioBase;
	}

	in32(port: number): number {
		const off = this.ioOffset(port);
		if (off === 0) return this.ioAddr >>> 0;
		if (off === 4) return this.read32(this.ioAddr);
		return 0xFFFFFFFF;
	}

	out32(port: number, value: number): void {
		const off = this.ioOffset(port);
		if (off === 0) this.ioAddr = value & (E1000_MMIO_SIZE - 4);
		else if (off === 4) this.write32(this.ioAddr, value >>> 0);
	}

	in16(port: number): number {
		const off = this.ioOffset(port);
		const base = (port & ~3) & 0xFFFF;
		return (this.in32(base) >>> ((off & 2) * 8)) & 0xFFFF;
	}

	out16(port: number, value: number): void {
		const off = this.ioOffset(port);
		if ((off & ~3) === 0) {
			const shift = (off & 2) * 8;
			this.ioAddr = ((this.ioAddr & ~(0xFFFF << shift)) | ((value & 0xFFFF) << shift)) & (E1000_MMIO_SIZE - 4);
		} else if ((off & ~3) === 4) {
			this.writePartial(this.ioAddr, value & 0xFFFF, 0xFFFF, (off & 2) * 8);
		}
	}

	in8(port: number): number {
		const off = this.ioOffset(port);
		const base = (port & ~3) & 0xFFFF;
		return (this.in32(base) >>> ((off & 3) * 8)) & 0xFF;
	}

	out8(port: number, value: number): void {
		const off = this.ioOffset(port);
		if ((off & ~3) === 0) {
			const shift = (off & 3) * 8;
			this.ioAddr = ((this.ioAddr & ~(0xFF << shift)) | ((value & 0xFF) << shift)) & (E1000_MMIO_SIZE - 4);
		} else if ((off & ~3) === 4) {
			this.writePartial(this.ioAddr, value & 0xFF, 0xFF, (off & 3) * 8);
		}
	}

	// --- snapshot ---

	exportState(): E1000State {
		const regs: number[] = [];
		for (let i = 0; i < this.regs.length; i++) {
			if (this.regs[i] !== 0) regs.push(i, this.regs[i]);
		}
		return {
			mmioBase: this.mmioBase >>> 0,
			ioBase: this.ioBase,
			irq: this.irq,
			mac: Array.from(this.mac),
			regs,
			phy: Array.from(this.phy),
			eeprom: {
				valIn: this.eeValIn,
				bitsIn: this.eeBitsIn,
				outPos: this.eeOutPos,
				reading: this.eeReading,
				lastEecd: this.eeLastEecd,
			},
			ioAddr: this.ioAddr,
			ctx: { ...this.ctx },
			txLen: this.txLen,
			txPending: this.txBuf.slice(0, this.txLen),
			txPopts: this.txPopts,
			txTse: this.txTse,
			txLegacyCso: this.txLegacyCso,
			txLegacyCss: this.txLegacyCss,
			txLegacyIc: this.txLegacyIc,
			irqAsserted: this.irqAsserted,
		};
	}

	importState(state: E1000State, memory?: DosMemory): void {
		for (let i = 0; i < 6; i++) this.mac[i] = (state.mac[i] ?? this.mac[i]) & 0xFF;
		this.buildEeprom();
		if (memory) {
			this.relocateMmio(memory, state.mmioBase);
			this.relocateIo(memory, state.ioBase);
		} else {
			this.mmioBase = state.mmioBase >>> 0;
			this.ioBase = state.ioBase & 0xFFC0;
		}
		this.irq = state.irq & 0x0F;
		this.regs.fill(0);
		for (let i = 0; i + 1 < state.regs.length; i += 2) {
			const idx = state.regs[i];
			if (idx >= 0 && idx < this.regs.length) this.regs[idx] = state.regs[i + 1] >>> 0;
		}
		for (let i = 0; i < 32; i++) this.phy[i] = (state.phy[i] ?? 0) & 0xFFFF;
		this.eeValIn = state.eeprom.valIn;
		this.eeBitsIn = state.eeprom.bitsIn;
		this.eeOutPos = state.eeprom.outPos;
		this.eeReading = state.eeprom.reading;
		this.eeLastEecd = state.eeprom.lastEecd;
		this.ioAddr = state.ioAddr & (E1000_MMIO_SIZE - 4);
		this.ctx = { ...emptyContext(), ...state.ctx };
		this.txLen = Math.min(state.txLen, TX_BUF_SIZE, state.txPending.length);
		this.txBuf.set(state.txPending.subarray(0, this.txLen), 0);
		this.txPopts = state.txPopts;
		this.txTse = state.txTse;
		this.txLegacyCso = state.txLegacyCso;
		this.txLegacyCss = state.txLegacyCss;
		this.txLegacyIc = state.txLegacyIc;
		this.rxIrqDeferred = false;
		this.irqAsserted = state.irqAsserted ?? ((this.regs[ICR >>> 2] & this.regs[IMS >>> 2]) !== 0);
	}
}

// PCI function for the adapter: BAR0 the register file, BAR1 the IOADDR/IODATA window, INTA
export function createE1000PciDevice(nic: E1000Nic, memory: DosMemory): PciDevice {
	return new PciDevice({
		bus: 0,
		slot: E1000_PCI_SLOT,
		func: 0,
		vendorId: E1000_VENDOR_ID,
		deviceId: E1000_DEVICE_ID,
		revisionId: 0x03,
		classCode: 0x02,
		subclass: 0x00,
		progIf: 0x00,
		headerType: 0x00,
		command: 0x0007, // I/O, memory, bus master
		status: 0x0200,
		subsystemVendorId: E1000_SUBSYSTEM_VENDOR_ID,
		subsystemId: E1000_SUBSYSTEM_ID,
		interruptLine: nic.irq,
		interruptPin: 1,
		bars: [
			{
				index: 0,
				base: nic.mmioAddress,
				size: E1000_MMIO_SIZE,
				isIo: false,
				prefetchable: false,
				onRelocate: (newBase) => nic.relocateMmio(memory, newBase),
			},
			{
				index: 1,
				base: nic.ioAddress,
				size: E1000_IO_SIZE,
				isIo: true,
				onRelocate: (newBase) => nic.relocateIo(memory, newBase),
			},
		],
	});
}
