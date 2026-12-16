// vibeDOS AHCI 1.2 SATA host controller (Intel ICH9 8086:2922, BAR5 MMIO)
// Implements single-port SATA disk access for Windows 7 msahci.sys / Linux ahci, with native
// command queuing (READ/WRITE FPDMA QUEUED). No port multiplier and no FIS-based switching:
// CAP.SPM and CAP.FBSS stay clear, so PxFBS and PxSNTF read as zero.

import { dmaReadGuest, dmaWriteGuest } from './busDma';
import { IDE_SECTOR_SIZE, type IdeBlockDevice } from './ide';
import type { DosMemory, MmioHandler } from './memory';

export const AHCI_VENDOR_ID = 0x8086;
export const AHCI_DEVICE_ID = 0x2922; // Intel 82801IR/IO/IH (ICH9R/DO/DH) 6-port SATA AHCI
export const AHCI_DEFAULT_MMIO_BASE = 0xFEBF0000;
export const AHCI_MMIO_SIZE = 0x1000; // 4 KiB
export const AHCI_DEFAULT_IRQ = 11;

const AHCI_SIG_ATA = 0x00000101;
const AHCI_SSTS_PRESENT_ACTIVE = 0x00000113; // DET=3, SPD=1 (Gen1), IPM=1 (Active)

const GHC_HR = 0x00000001;
const GHC_IE = 0x00000002;
const GHC_AE = 0x80000000;

const PXCMD_ST = 0x00000001;
const PXCMD_CLO = 0x00000008;
const PXCMD_FRE = 0x00000010;
const PXCMD_FR = 0x00004000;
const PXCMD_CR = 0x00008000;

const PXIS_DHRS = 0x00000001; // Device to Host Register FIS Interrupt
const PXIS_PSS = 0x00000002;  // PIO Setup FIS Interrupt
const PXIS_SDBS = 0x00000008; // Set Device Bits FIS Interrupt (NCQ completion)
const PXIS_TFES = 0x40000000; // Task File Error Status

// CAP: SNCQ, SAM, SCLO, ISS=Gen1, PMD, NCS=31 (32 slots), NP=0 (1 port); SPM and FBSS clear
const AHCI_CAP = 0x41149F00;

const ATA_ERR_ABRT = 0x04;
const ATA_ERR_IDNF = 0x10;

function bytesToB64(bytes: Uint8Array): string {
	let s = '';
	for (let i = 0; i < bytes.length; i += 0x8000) {
		s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(s);
}

function b64ToBytes(text: string): Uint8Array {
	const s = atob(text);
	const out = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
	return out;
}

function writeIdentifyString(buf: Uint8Array, wordIndex: number, wordCount: number, text: string): void {
	const byteLen = wordCount * 2;
	for (let i = 0; i < byteLen; i += 2) {
		const c0 = i < text.length ? text.charCodeAt(i) & 0x7F : 0x20;
		const c1 = i + 1 < text.length ? text.charCodeAt(i + 1) & 0x7F : 0x20;
		const off = wordIndex * 2 + i;
		buf[off] = c1;
		buf[off + 1] = c0;
	}
}

function setIdentifyWord(buf: Uint8Array, wordIndex: number, value: number): void {
	const off = wordIndex * 2;
	buf[off] = value & 0xFF;
	buf[off + 1] = (value >>> 8) & 0xFF;
}

export interface AhciControllerState {
	mmioBase: number;
	ghc: number;
	is: number;
	pxClb: number;
	pxClbu: number;
	pxFb: number;
	pxFbu: number;
	pxIs: number;
	pxIe: number;
	pxCmd: number;
	pxTfd: number;
	pxSig: number;
	pxSsts: number;
	pxSctl: number;
	pxSerr: number;
	pxSact: number;
	pxCi: number;
	// copy-on-write sectors written to a read-only disk, base64 encoded (absent in older snapshots)
	cowSectors?: Array<{ lba: number; data: string }>;
	ncqError?: { tag: number; status: number; error: number } | null;
}

export class AhciController {
	mmioBase: number;
	readonly irq: number;

	private memory: DosMemory | null = null;
	private device: IdeBlockDevice | null = null;

	// Global HBA registers
	private ghc = GHC_AE;
	private is = 0;

	// Port 0 registers
	private pxClb = 0;
	private pxClbu = 0;
	private pxFb = 0;
	private pxFbu = 0;
	private pxIs = 0;
	private pxIe = 0;
	private pxCmd = 0x00000006; // SUD | POD
	private pxTfd = 0x00000050; // DRDY | DSC
	private pxSig = AHCI_SIG_ATA;
	private pxSsts = AHCI_SSTS_PRESENT_ACTIVE;
	private pxSctl = 0;
	private pxSerr = 0;
	private pxSact = 0;
	private pxCi = 0;

	// writes to a read-only disk (base image without writeSectors) land here instead of vanishing,
	// which left Windows 7 reading back stale sectors and corrupting NTFS
	private useCow = false;
	private readonly cowOverlay = new Map<number, Uint8Array>();
	// failed NCQ command, reported through READ LOG EXT page 10h
	private ncqError: { tag: number; status: number; error: number } | null = null;
	private halted = false;

	private readonly mmioHandler: MmioHandler;

	constructor(mmioBase = AHCI_DEFAULT_MMIO_BASE, irq = AHCI_DEFAULT_IRQ) {
		this.mmioBase = mmioBase >>> 0;
		this.irq = irq & 0x0F;
		this.mmioHandler = {
			read8: (off: number) => (this.read32(off & ~3) >>> ((off & 3) * 8)) & 0xFF,
			read16: (off: number) => (this.read32(off & ~3) >>> ((off & 2) * 8)) & 0xFFFF,
			read32: (off: number) => this.read32(off),
			write8: (off: number, val: number) => {
				const aligned = off & ~3;
				const shift = (off & 3) * 8;
				const cur = this.read32(aligned);
				const next = ((cur & ~(0xFF << shift)) | ((val & 0xFF) << shift)) >>> 0;
				this.write32(aligned, next);
			},
			write16: (off: number, val: number) => {
				const aligned = off & ~3;
				const shift = (off & 2) * 8;
				const cur = this.read32(aligned);
				const next = ((cur & ~(0xFFFF << shift)) | ((val & 0xFFFF) << shift)) >>> 0;
				this.write32(aligned, next);
			},
			write32: (off: number, val: number) => this.write32(off, val),
		};
	}

	attachToMemory(memory: DosMemory): void {
		this.memory = memory;
		memory.registerMmio(this.mmioBase, AHCI_MMIO_SIZE, this.mmioHandler);
	}

	relocateMmio(memory: DosMemory, newBase: number): void {
		const nextBase = (newBase & ~0xFFF) >>> 0;
		// Never map MMIO over low RAM / IVT (e.g. BAR5 === 0 restored from older snapshots).
		if (nextBase < 0x100000 || nextBase === this.mmioBase) return;
		memory.unregisterMmio(this.mmioBase);
		this.mmioBase = nextBase;
		memory.registerMmio(this.mmioBase, AHCI_MMIO_SIZE, this.mmioHandler);
	}

	attachDrive(device: IdeBlockDevice | null, options?: { readOnly?: boolean }): void {
		this.device = device;
		this.cowOverlay.clear();
		this.useCow = device !== null &&
			((options?.readOnly ?? false) || (device.readOnly ?? false) || typeof device.writeSectors !== 'function');
		if (device) {
			this.pxSsts = AHCI_SSTS_PRESENT_ACTIVE;
			this.pxSig = AHCI_SIG_ATA;
			this.pxTfd = 0x50;
		} else {
			this.pxSsts = 0;
			this.pxSig = 0xFFFFFFFF;
			this.pxTfd = 0x7F;
		}
	}

	reset(): void {
		this.ghc = GHC_AE;
		this.is = 0;
		this.pxClb = 0;
		this.pxClbu = 0;
		this.pxFb = 0;
		this.pxFbu = 0;
		this.pxIs = 0;
		this.pxIe = 0;
		this.pxCmd = 0x00000006;
		this.pxTfd = this.device ? 0x50 : 0x7F;
		this.pxSig = this.device ? AHCI_SIG_ATA : 0xFFFFFFFF;
		this.pxSsts = this.device ? AHCI_SSTS_PRESENT_ACTIVE : 0;
		this.pxSctl = 0;
		this.pxSerr = 0;
		this.pxSact = 0;
		this.pxCi = 0;
		this.ncqError = null;
		this.halted = false;
	}

	exportState(): AhciControllerState {
		return {
			mmioBase: this.mmioBase >>> 0,
			ghc: this.ghc >>> 0,
			is: this.is >>> 0,
			pxClb: this.pxClb >>> 0,
			pxClbu: this.pxClbu >>> 0,
			pxFb: this.pxFb >>> 0,
			pxFbu: this.pxFbu >>> 0,
			pxIs: this.pxIs >>> 0,
			pxIe: this.pxIe >>> 0,
			pxCmd: this.pxCmd >>> 0,
			pxTfd: this.pxTfd >>> 0,
			pxSig: this.pxSig >>> 0,
			pxSsts: this.pxSsts >>> 0,
			pxSctl: this.pxSctl >>> 0,
			pxSerr: this.pxSerr >>> 0,
			pxSact: this.pxSact >>> 0,
			pxCi: this.pxCi >>> 0,
			cowSectors: Array.from(this.cowOverlay.entries())
				.sort((a, b) => a[0] - b[0])
				.map(([lba, data]) => ({ lba, data: bytesToB64(data) })),
			ncqError: this.ncqError ? { ...this.ncqError } : null,
		};
	}

	importState(state: Partial<AhciControllerState> | null | undefined, memory?: DosMemory): void {
		if (!state) {
			this.reset();
			return;
		}
		if (typeof state.mmioBase === 'number') {
			const targetBase = (state.mmioBase & ~0xFFF) >>> 0;
			if (targetBase >= 0x100000) {
				if (memory) {
					this.relocateMmio(memory, targetBase);
				} else {
					this.mmioBase = targetBase;
				}
			}
		}
		this.ghc = ((state.ghc ?? GHC_AE) & (GHC_AE | GHC_IE)) | GHC_AE;
		this.is = (state.is ?? 0) >>> 0;
		this.pxClb = ((state.pxClb ?? 0) & 0xFFFFFC00) >>> 0;
		this.pxClbu = (state.pxClbu ?? 0) >>> 0;
		this.pxFb = ((state.pxFb ?? 0) & 0xFFFFFF00) >>> 0;
		this.pxFbu = (state.pxFbu ?? 0) >>> 0;
		this.pxIs = (state.pxIs ?? 0) >>> 0;
		this.pxIe = (state.pxIe ?? 0) >>> 0;
		this.pxCmd = (state.pxCmd ?? 0x00000006) >>> 0;
		this.pxTfd = (state.pxTfd ?? (this.device ? 0x50 : 0x7F)) >>> 0;
		this.pxSig = (state.pxSig ?? (this.device ? AHCI_SIG_ATA : 0xFFFFFFFF)) >>> 0;
		this.pxSsts = (state.pxSsts ?? (this.device ? AHCI_SSTS_PRESENT_ACTIVE : 0)) >>> 0;
		this.pxSctl = (state.pxSctl ?? 0) >>> 0;
		this.pxSerr = (state.pxSerr ?? 0) >>> 0;
		this.pxSact = (state.pxSact ?? 0) >>> 0;
		this.pxCi = (state.pxCi ?? 0) >>> 0;
		this.cowOverlay.clear();
		for (const e of state.cowSectors ?? []) this.cowOverlay.set(e.lba, b64ToBytes(e.data));
		this.ncqError = state.ncqError ? { ...state.ncqError } : null;
	}

	private updateInterrupt(): void {
		if ((this.pxIs & this.pxIe) !== 0) {
			this.is |= 1;
		} else {
			this.is &= ~1;
		}
		if ((this.ghc & GHC_IE) !== 0 && (this.is & 1) !== 0) {
			this.memory?.raiseIrq(this.irq);
		}
	}

	read32(offset: number): number {
		const off = offset & 0xFFC;
		switch (off) {
			// Global HBA Control
			case 0x00: // CAP
				return AHCI_CAP;
			case 0x04: // GHC
				return this.ghc >>> 0;
			case 0x08: // IS
				return this.is >>> 0;
			case 0x0C: // PI (Ports Implemented: Port 0)
				return 0x00000001;
			case 0x10: // VS (AHCI 1.2)
				return 0x00010200;
			case 0x24: // CAP2
				return 0x00000000;

			// Port 0 Registers (0x100..0x17F)
			case 0x100: return this.pxClb >>> 0;
			case 0x104: return this.pxClbu >>> 0;
			case 0x108: return this.pxFb >>> 0;
			case 0x10C: return this.pxFbu >>> 0;
			case 0x110: return this.pxIs >>> 0;
			case 0x114: return this.pxIe >>> 0;
			case 0x118: return this.pxCmd >>> 0;
			case 0x120: return this.pxTfd >>> 0;
			case 0x124: return this.pxSig >>> 0;
			case 0x128: return this.pxSsts >>> 0;
			case 0x12C: return this.pxSctl >>> 0;
			case 0x130: return this.pxSerr >>> 0;
			case 0x134: return this.pxSact >>> 0;
			case 0x138: return this.pxCi >>> 0;
			case 0x13C: return 0; // PxSNTF: no port multiplier behind the port
			case 0x140: return 0; // PxFBS: FIS-based switching not supported (CAP.FBSS = 0)
			default:
				return 0;
		}
	}

	write32(offset: number, value: number): void {
		const off = offset & 0xFFC;
		const v = value >>> 0;
		switch (off) {
			case 0x04: // GHC
				if ((v & GHC_HR) !== 0) {
					this.reset();
					return;
				}
				this.ghc = (v & (GHC_AE | GHC_IE)) | GHC_AE;
				this.updateInterrupt();
				return;
			case 0x08: // IS (write-1-to-clear)
				this.is = (this.is & ~v) >>> 0;
				return;

			// Port 0 Registers
			case 0x100: this.pxClb = (v & 0xFFFFFC00) >>> 0; return;
			case 0x104: this.pxClbu = v; return;
			case 0x108: this.pxFb = (v & 0xFFFFFF00) >>> 0; return;
			case 0x10C: this.pxFbu = v; return;
			case 0x110: // PxIS (write-1-to-clear)
				this.pxIs = (this.pxIs & ~v) >>> 0;
				if ((v & PXIS_TFES) !== 0 && this.halted) {
					this.halted = false;
					if (this.pxCi !== 0 && (this.pxCmd & PXCMD_ST) !== 0) this.processCommandList();
				}
				this.updateInterrupt();
				return;
			case 0x114: // PxIE
				this.pxIe = v;
				this.updateInterrupt();
				return;
			case 0x118: { // PxCMD
				if ((v & PXCMD_CLO) !== 0) {
					// Command List Override clears BSY/DRQ and self-clears CLO bit immediately.
					this.pxTfd = (this.pxTfd & ~0x88) | 0x40;
				}
				const wasStarted = (this.pxCmd & PXCMD_ST) !== 0;
				const writable = v & ~(PXCMD_CLO | PXCMD_FR | PXCMD_CR);
				const fr = (writable & PXCMD_FRE) !== 0 ? PXCMD_FR : 0;
				const cr = (writable & PXCMD_ST) !== 0 ? PXCMD_CR : 0;
				this.pxCmd = (writable | fr | cr) >>> 0;
				const started = (writable & PXCMD_ST) !== 0;
				if (wasStarted && !started) {
					// AHCI 1.3 3.3.14: clearing ST clears PxCI and PxSACT; Linux EH does this to
					// recover from a failed NCQ command
					this.pxCi = 0;
					this.pxSact = 0;
				} else if (!wasStarted && started) {
					this.halted = false;
					if (this.pxCi !== 0) this.processCommandList();
				}
				return;
			}
			case 0x12C: { // PxSCTL
				const prevDet = this.pxSctl & 0x0F;
				this.pxSctl = v;
				const det = v & 0x0F;
				if (det === 1) {
					// COMRESET initiated
					this.pxSsts = 0;
				} else if (det === 0 && (prevDet === 1 || this.device !== null)) {
					// COMRESET released: device comes online
					if (this.device) {
						this.pxSsts = AHCI_SSTS_PRESENT_ACTIVE;
						this.pxSig = AHCI_SIG_ATA;
						this.pxTfd = 0x50;
						this.writeD2hFis(0x50, 0x00, 1, 0, false);
					}
				}
				return;
			}
			case 0x130: // PxSERR (write-1-to-clear)
				this.pxSerr = (this.pxSerr & ~v) >>> 0;
				return;
			case 0x134: // PxSACT
				this.pxSact = (this.pxSact | v) >>> 0;
				return;
			case 0x138: // PxCI (Command Issue)
				this.pxCi = (this.pxCi | v) >>> 0;
				if ((this.pxCmd & PXCMD_ST) !== 0) {
					this.processCommandList();
				}
				return;
		}
	}

	private writeD2hFis(status: number, error: number, sectorCount: number, lba: number, interrupt: boolean): void {
		if (!this.memory || this.pxFb === 0) return;
		const base = (this.pxFb + 0x40) >>> 0;
		const fis = new Uint8Array(20);
		fis[0] = 0x34; // Register FIS - Device to Host
		fis[1] = interrupt ? 0x40 : 0x00;
		fis[2] = status & 0xFF;
		fis[3] = error & 0xFF;
		fis[4] = lba & 0xFF;
		fis[5] = (lba >>> 8) & 0xFF;
		fis[6] = (lba >>> 16) & 0xFF;
		fis[7] = 0x40; // LBA bit
		fis[8] = (lba >>> 24) & 0xFF;
		fis[9] = Math.floor(lba / 0x100000000) & 0xFF;
		fis[10] = 0;
		fis[12] = sectorCount & 0xFF;
		fis[13] = (sectorCount >>> 8) & 0xFF;
		for (let i = 0; i < fis.length; i++) {
			this.memory.writePhysFast8((base + i) >>> 0, fis[i]);
		}
	}

	private writePioSetupFis(status: number, error: number, transferCount: number): void {
		if (!this.memory || this.pxFb === 0) return;
		const base = (this.pxFb + 0x20) >>> 0;
		const fis = new Uint8Array(20);
		fis[0] = 0x5F; // PIO Setup FIS
		fis[1] = 0x60; // Direction = D2H (bit 5) | Interrupt (bit 6)
		fis[2] = status & 0xFF;
		fis[3] = error & 0xFF;
		fis[15] = status & 0xFF; // E_Status
		fis[16] = transferCount & 0xFF;
		fis[17] = (transferCount >>> 8) & 0xFF;
		for (let i = 0; i < fis.length; i++) {
			this.memory.writePhysFast8((base + i) >>> 0, fis[i]);
		}
	}

	private buildIdentifyBuffer(): Uint8Array {
		const buf = new Uint8Array(IDE_SECTOR_SIZE);
		const totalSectors = this.device ? Math.floor(this.device.sizeBytes / IDE_SECTOR_SIZE) : 0;
		const lba28Total = Math.min(0x0FFFFFFF, totalSectors);

		setIdentifyWord(buf, 0, 0x0040); // Non-removable ATA disk
		setIdentifyWord(buf, 1, Math.min(16383, Math.max(1, Math.floor(totalSectors / (16 * 63)))));
		setIdentifyWord(buf, 3, 16);
		setIdentifyWord(buf, 6, 63);
		writeIdentifyString(buf, 10, 10, 'VBOSAHCI000000000001');
		writeIdentifyString(buf, 23, 4, '1.00');
		writeIdentifyString(buf, 27, 20, 'VIBEOS AHCI HARDDISK');
		setIdentifyWord(buf, 47, 0x8010); // Max 16 sectors per R/W multiple
		setIdentifyWord(buf, 49, 0x0300); // LBA + DMA supported
		setIdentifyWord(buf, 53, 0x0007); // Words 54..58, 64..70, 88 valid
		setIdentifyWord(buf, 60, lba28Total & 0xFFFF);
		setIdentifyWord(buf, 61, (lba28Total >>> 16) & 0xFFFF);
		setIdentifyWord(buf, 63, 0x0407); // Multiword DMA 0..2
		setIdentifyWord(buf, 64, 0x0003); // PIO modes 3 & 4
		setIdentifyWord(buf, 75, 0x001F); // Queue depth 32
		setIdentifyWord(buf, 76, 0x0102); // NCQ supported, SATA Gen1 (1.5 Gbps)
		setIdentifyWord(buf, 80, 0x01F0); // ATA/ATAPI-4..8
		setIdentifyWord(buf, 82, 0x346B); // Write cache, look-ahead, NOP
		setIdentifyWord(buf, 83, 0x7400); // 48-bit LBA + FLUSH CACHE EXT
		setIdentifyWord(buf, 84, 0x4000);
		setIdentifyWord(buf, 85, 0x3469);
		setIdentifyWord(buf, 86, 0x3400); // 48-bit LBA enabled
		setIdentifyWord(buf, 87, 0x4000);
		setIdentifyWord(buf, 88, 0x407F); // UDMA 0..6 (UDMA6 active)
		setIdentifyWord(buf, 93, 0x6001);
		setIdentifyWord(buf, 100, totalSectors & 0xFFFF);
		setIdentifyWord(buf, 101, (totalSectors >>> 16) & 0xFFFF);
		setIdentifyWord(buf, 102, Math.floor(totalSectors / 0x100000000) & 0xFFFF);
		setIdentifyWord(buf, 103, 0);
		setIdentifyWord(buf, 106, 0x4000); // 512-byte logical/physical sectors
		return buf;
	}

	private writeToPrdt(ctba: number, prdtl: number, src: Uint8Array): number {
		if (!this.memory) return 0;
		let written = 0;
		for (let i = 0; i < prdtl && written < src.byteLength; i++) {
			const ent = (ctba + 0x80 + i * 16) >>> 0;
			const dba = this.memory.readPhysFast32(ent) & 0xFFFFFFFE;
			const dbc = this.memory.readPhysFast32((ent + 12) >>> 0);
			const chunkLen = ((dbc & 0x3FFFFF) + 1) >>> 0;
			const toCopy = Math.min(chunkLen, src.byteLength - written);
			dmaWriteGuest(this.memory, dba, src, written, toCopy);
			written += toCopy;
		}
		return written;
	}

	private readFromPrdt(ctba: number, prdtl: number, totalBytes: number): Uint8Array {
		const out = new Uint8Array(totalBytes);
		if (!this.memory) return out;
		let copied = 0;
		for (let i = 0; i < prdtl && copied < totalBytes; i++) {
			const ent = (ctba + 0x80 + i * 16) >>> 0;
			const dba = this.memory.readPhysFast32(ent) & 0xFFFFFFFE;
			const dbc = this.memory.readPhysFast32((ent + 12) >>> 0);
			const chunkLen = ((dbc & 0x3FFFFF) + 1) >>> 0;
			const toCopy = Math.min(chunkLen, totalBytes - copied);
			dmaReadGuest(this.memory, dba, out, copied, toCopy);
			copied += toCopy;
		}
		return out;
	}

	private totalSectors(): number {
		return this.device ? Math.floor(this.device.sizeBytes / IDE_SECTOR_SIZE) : 0;
	}

	private readDisk(lba: number, count: number): Uint8Array {
		const data = this.device!.readSectors(lba, count);
		if (this.cowOverlay.size > 0) {
			for (let i = 0; i < count; i++) {
				const s = this.cowOverlay.get(lba + i);
				if (s) data.set(s, i * IDE_SECTOR_SIZE);
			}
		}
		return data;
	}

	private writeDisk(lba: number, data: Uint8Array): void {
		if (!this.useCow && this.device!.writeSectors) {
			this.device!.writeSectors(lba, data);
			return;
		}
		const count = Math.floor(data.byteLength / IDE_SECTOR_SIZE);
		for (let i = 0; i < count; i++) {
			this.cowOverlay.set(lba + i, data.slice(i * IDE_SECTOR_SIZE, (i + 1) * IDE_SECTOR_SIZE));
		}
	}

	// READ LOG EXT pages: 00h (log directory) and 10h (NCQ command error)
	private buildLogPage(page: number): Uint8Array | null {
		const buf = new Uint8Array(IDE_SECTOR_SIZE);
		if (page === 0x00) {
			buf[0] = 0x01; // general purpose logging version 1
			buf[0x10 * 2] = 1; // log 10h is one page long
			return buf;
		}
		if (page === 0x10) {
			const e = this.ncqError;
			// NQ (bit 7) set when the failed command was not queued; here it always was
			buf[0] = e ? e.tag & 0x1F : 0x80;
			buf[2] = e ? e.status : 0;
			buf[3] = e ? e.error : 0;
			let sum = 0;
			for (let i = 0; i < 511; i++) sum += buf[i];
			buf[511] = (0x100 - (sum & 0xFF)) & 0xFF;
			// reading the log is what clears the NCQ error condition
			this.ncqError = null;
			return buf;
		}
		return null;
	}

	private writeSdbFis(status: number, error: number, completed: number): void {
		if (!this.memory || this.pxFb === 0) return;
		const base = (this.pxFb + 0x58) >>> 0;
		this.memory.writePhysFast8(base, 0xA1); // Set Device Bits FIS
		this.memory.writePhysFast8((base + 1) >>> 0, 0x40); // I bit
		this.memory.writePhysFast8((base + 2) >>> 0, status & 0x77);
		this.memory.writePhysFast8((base + 3) >>> 0, error & 0xFF);
		this.memory.writePhysFast32((base + 4) >>> 0, completed >>> 0);
	}

	private processCommandList(): void {
		if (!this.memory || !this.device || this.pxClb === 0) return;
		let ncqCompletedMask = 0;

		for (let slot = 0; slot < 32; slot++) {
			const bit = (1 << slot) >>> 0;
			if ((this.pxCi & bit) === 0) continue;
			// a task file error halts the command list until software restarts the port (ST 0 -> 1)
			// or acknowledges TFES in PxIS
			if (this.halted) break;

			const hdrAddr = (this.pxClb + slot * 32) >>> 0;
			const dw0 = this.memory.readPhysFast32(hdrAddr);
			const prdtl = (dw0 >>> 16) & 0xFFFF;
			const ctba = this.memory.readPhysFast32((hdrAddr + 8) >>> 0) & 0xFFFFFF80;

			const fisType = this.memory.readPhysFast8(ctba);
			const fisFlags = this.memory.readPhysFast8((ctba + 1) >>> 0);
			if (fisType !== 0x27 || (fisFlags & 0x80) === 0) {
				// Not an H2D Command FIS (e.g. SRST control FIS)
				this.pxCi = (this.pxCi & ~bit) >>> 0;
				this.pxTfd = 0x50;
				this.writeD2hFis(0x50, 0x00, 1, 0, true);
				this.pxIs |= PXIS_DHRS;
				continue;
			}

			const cmd = this.memory.readPhysFast8((ctba + 2) >>> 0);
			const feat0 = this.memory.readPhysFast8((ctba + 3) >>> 0);
			const lba0 = this.memory.readPhysFast8((ctba + 4) >>> 0);
			const lba1 = this.memory.readPhysFast8((ctba + 5) >>> 0);
			const lba2 = this.memory.readPhysFast8((ctba + 6) >>> 0);
			const dev = this.memory.readPhysFast8((ctba + 7) >>> 0);
			const lba3 = this.memory.readPhysFast8((ctba + 8) >>> 0);
			const lba4 = this.memory.readPhysFast8((ctba + 9) >>> 0);
			const lba5 = this.memory.readPhysFast8((ctba + 10) >>> 0);
			const feat1 = this.memory.readPhysFast8((ctba + 11) >>> 0);
			const cnt0 = this.memory.readPhysFast8((ctba + 12) >>> 0);
			const cnt1 = this.memory.readPhysFast8((ctba + 13) >>> 0);

			const lba28 = (lba0 | (lba1 << 8) | (lba2 << 16) | ((dev & 0x0F) << 24)) >>> 0;
			const lba48 =
				((lba0 | (lba1 << 8) | (lba2 << 16) | (lba3 << 24)) >>> 0) +
				((lba4 | (lba5 << 8)) * 0x100000000);
			const count28 = cnt0 === 0 ? 256 : cnt0;
			const count48 = (cnt0 | (cnt1 << 8)) === 0 ? 65536 : (cnt0 | (cnt1 << 8));
			const total = this.totalSectors();
			const inRange = (lba: number, n: number): boolean => lba + n <= total;

			let transferred = 0;
			let status = 0x50; // DRDY | DSC
			let error = 0x00;
			let d2hCount = 0;
			let isPio = false;

			if (cmd === 0x60 || cmd === 0x61) {
				// READ / WRITE FPDMA QUEUED: sector count in the features field, tag in count 7:3
				const tag = (cnt0 >>> 3) & 0x1F;
				const n = (feat0 | (feat1 << 8)) === 0 ? 65536 : (feat0 | (feat1 << 8));
				this.pxCi = (this.pxCi & ~bit) >>> 0;
				if (!inRange(lba48, n)) {
					this.ncqError = { tag, status: 0x41, error: ATA_ERR_IDNF };
					this.pxTfd = (0x41 | (ATA_ERR_IDNF << 8)) >>> 0;
					this.writeD2hFis(0x41, ATA_ERR_IDNF, 0, lba48, true);
					this.pxIs |= PXIS_TFES;
					this.halted = true;
					break;
				}
				if (cmd === 0x60) {
					transferred = this.writeToPrdt(ctba, prdtl, this.readDisk(lba48, n));
				} else {
					const bytes = n * IDE_SECTOR_SIZE;
					this.writeDisk(lba48, this.readFromPrdt(ctba, prdtl, bytes));
					transferred = bytes;
				}
				this.memory.writePhysFast32((hdrAddr + 4) >>> 0, transferred >>> 0);
				// the device clears its tag with a Set Device Bits FIS; the HBA mirrors it in PxSACT
				const tagMask = (1 << tag) >>> 0;
				this.pxSact = (this.pxSact & ~tagMask) >>> 0;
				this.pxTfd = 0x50;
				ncqCompletedMask = (ncqCompletedMask | tagMask) >>> 0;
				this.pxIs |= PXIS_SDBS;
				continue;
			}

			switch (cmd) {
				case 0xEC: { // IDENTIFY DEVICE
					const idBuf = this.buildIdentifyBuffer();
					transferred = this.writeToPrdt(ctba, prdtl, idBuf);
					isPio = true;
					break;
				}
				case 0x20: // READ SECTORS (PIO 28-bit)
				case 0xC4: // READ MULTIPLE
				case 0xC8: { // READ DMA (28-bit)
					isPio = cmd === 0x20 || cmd === 0xC4;
					if (!inRange(lba28, count28)) {
						status = 0x51;
						error = ATA_ERR_IDNF;
						break;
					}
					transferred = this.writeToPrdt(ctba, prdtl, this.readDisk(lba28, count28));
					break;
				}
				case 0x24: // READ SECTORS EXT (PIO 48-bit)
				case 0x29: // READ MULTIPLE EXT
				case 0x25: { // READ DMA EXT (48-bit)
					isPio = cmd === 0x24 || cmd === 0x29;
					if (!inRange(lba48, count48)) {
						status = 0x51;
						error = ATA_ERR_IDNF;
						break;
					}
					transferred = this.writeToPrdt(ctba, prdtl, this.readDisk(lba48, count48));
					break;
				}
				case 0x30: // WRITE SECTORS (PIO 28-bit)
				case 0xC5: // WRITE MULTIPLE
				case 0xCA: { // WRITE DMA (28-bit)
					isPio = cmd === 0x30 || cmd === 0xC5;
					if (!inRange(lba28, count28)) {
						status = 0x51;
						error = ATA_ERR_IDNF;
						break;
					}
					const totalBytes = count28 * IDE_SECTOR_SIZE;
					this.writeDisk(lba28, this.readFromPrdt(ctba, prdtl, totalBytes));
					transferred = totalBytes;
					break;
				}
				case 0x34: // WRITE SECTORS EXT (PIO 48-bit)
				case 0x39: // WRITE MULTIPLE EXT
				case 0x35: { // WRITE DMA EXT (48-bit)
					isPio = cmd === 0x34 || cmd === 0x39;
					if (!inRange(lba48, count48)) {
						status = 0x51;
						error = ATA_ERR_IDNF;
						break;
					}
					const totalBytes = count48 * IDE_SECTOR_SIZE;
					this.writeDisk(lba48, this.readFromPrdt(ctba, prdtl, totalBytes));
					transferred = totalBytes;
					break;
				}
				case 0x2F: { // READ LOG EXT
					const page = this.buildLogPage(lba0);
					if (page === null) {
						status = 0x51;
						error = ATA_ERR_ABRT;
						break;
					}
					transferred = this.writeToPrdt(ctba, prdtl, page);
					isPio = true;
					break;
				}
				case 0xE7: // FLUSH CACHE
				case 0xEA: // FLUSH CACHE EXT
				case 0xEF: // SET FEATURES
				case 0xC6: // SET MULTIPLE MODE
				case 0x91: // INITIALIZE DEVICE PARAMETERS
				case 0xE0: // STANDBY IMMEDIATE
				case 0xE1: // IDLE IMMEDIATE
				case 0xE5: // CHECK POWER MODE -> 0xFF = Active/Idle
					d2hCount = 0xFF;
					break;
				case 0x00: // NOP
					break;
				default:
					// Unsupported ATA command: return ABRT cleanly
					status = 0x51; // DRDY | DSC | ERR
					error = ATA_ERR_ABRT;
					break;
			}

			// Update PRDBC (Command Header DW1)
			this.memory.writePhysFast32((hdrAddr + 4) >>> 0, transferred >>> 0);
			this.pxCi = (this.pxCi & ~bit) >>> 0;
			this.pxTfd = (status | (error << 8)) >>> 0;
			if (isPio && (status & 0x01) === 0) {
				this.writePioSetupFis(status, error, transferred);
				this.writeD2hFis(status, error, d2hCount, 0, true);
				this.pxIs |= PXIS_PSS | PXIS_DHRS;
			} else {
				this.writeD2hFis(status, error, d2hCount, 0, true);
				this.pxIs |= PXIS_DHRS;
			}
			if ((status & 0x01) !== 0) {
				this.pxIs |= PXIS_TFES;
				this.halted = true;
				break;
			}
		}

		if (ncqCompletedMask !== 0) {
			this.writeSdbFis(0x50, 0, ncqCompletedMask);
		}
		this.updateInterrupt();
	}
}
