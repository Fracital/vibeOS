// vibeDOS ATA/IDE hard disk controller (Primary channel 0x1F0..0x1F7, 0x3F6, IRQ14), with the
// PIIX3 bus master IDE function (BMIDE registers at PCI 00:01.1 BAR4) for READ/WRITE DMA.

import { dmaReadGuest, dmaWriteGuest } from './busDma';
import type { DosMemory, IoPortHandler } from './memory';

export const IDE_SECTOR_SIZE = 512;
export const IDE_PRIMARY_BASE = 0x1F0;
export const IDE_PRIMARY_CTRL = 0x3F6;
export const IDE_PRIMARY_IRQ = 14;

// PIIX3 BMIDE: 8 bytes per channel (command, status, PRD table pointer), 16 bytes in BAR4
export const IDE_BUSMASTER_IO_BASE = 0xC000;
export const IDE_BUSMASTER_IO_SIZE = 16;
export const BM_CMD_START = 0x01;
export const BM_CMD_READ = 0x08; // bus master writes memory (device to host)
export const BM_ST_ACTIVE = 0x01;
export const BM_ST_ERROR = 0x02;
export const BM_ST_INTR = 0x04;
export const BM_ST_DRV0_DMA = 0x20;
export const BM_ST_DRV1_DMA = 0x40;
// a PRD table cannot cross a 64 KiB boundary, so 8192 entries is the most a real one can hold;
// the cap stops a table with no EOT bit from walking all of guest memory
const BM_MAX_PRD_ENTRIES = 8192;
// DMA moves at most this many sectors per device read, so a 65536 sector READ DMA EXT does not
// allocate a 32 MiB buffer
const DMA_CHUNK_SECTORS = 256;

// ATA Status Register bits (0x1F7 / 0x3F6)
export const ATA_SR_BSY = 0x80;
export const ATA_SR_DRDY = 0x40;
export const ATA_SR_DF = 0x20;
export const ATA_SR_DSC = 0x10;
export const ATA_SR_DRQ = 0x08;
export const ATA_SR_CORR = 0x04;
export const ATA_SR_IDX = 0x02;
export const ATA_SR_ERR = 0x01;

// ATA Error Register bits (0x1F1)
export const ATA_ER_BBK = 0x80;
export const ATA_ER_UNC = 0x40;
export const ATA_ER_MC = 0x20;
export const ATA_ER_IDNF = 0x10;
export const ATA_ER_MCR = 0x08;
export const ATA_ER_ABRT = 0x04;
export const ATA_ER_TK0NF = 0x02;
export const ATA_ER_AMNF = 0x01;

export interface DirtySectorEntry {
	lba: number;
	data: Uint8Array;
}

export interface IdeBlockDevice {
	readonly sizeBytes: number;
	readonly readOnly?: boolean;
	readSectors(lba: number, count: number): Uint8Array;
	readSectorsInto?(lba: number, count: number, dest: Uint8Array, destOffset: number): boolean;
	writeSectors?(lba: number, data: Uint8Array): void;
	exportDirtySectors?(): DirtySectorEntry[];
	importDirtySectors?(sectors: ReadonlyArray<DirtySectorEntry>): void;
	clearDirtySectors?(): void;
}

export class MemoryIdeBlockDevice implements IdeBlockDevice {
	readonly data: Uint8Array;
	readonly readOnly: boolean;
	private readonly dirtyLbas = new Set<number>();

	constructor(image: Uint8Array, readOnly = false) {
		this.data = image;
		this.readOnly = readOnly;
	}

	get sizeBytes(): number {
		return this.data.byteLength;
	}

	readSectorsInto(lba: number, count: number, dest: Uint8Array, destOffset = 0): boolean {
		if (count <= 0) return true;
		const totalBytes = count * IDE_SECTOR_SIZE;
		if (destOffset < 0 || destOffset + totalBytes > dest.byteLength) return false;
		const byteOff = lba * IDE_SECTOR_SIZE;
		if (byteOff < 0 || byteOff >= this.data.byteLength) {
			dest.fill(0, destOffset, destOffset + totalBytes);
			return true;
		}
		const avail = Math.min(totalBytes, this.data.byteLength - byteOff);
		dest.set(this.data.subarray(byteOff, byteOff + avail), destOffset);
		if (avail < totalBytes) {
			dest.fill(0, destOffset + avail, destOffset + totalBytes);
		}
		return true;
	}

	readSectors(lba: number, count: number): Uint8Array {
		const out = new Uint8Array(Math.max(0, count) * IDE_SECTOR_SIZE);
		if (count <= 0) return out;
		this.readSectorsInto(lba, count, out, 0);
		return out;
	}

	writeSectors(lba: number, src: Uint8Array): void {
		if (this.readOnly) return;
		const byteOff = lba * IDE_SECTOR_SIZE;
		if (byteOff < 0 || byteOff >= this.data.byteLength) return;
		const avail = Math.min(src.byteLength, this.data.byteLength - byteOff);
		this.data.set(src.subarray(0, avail), byteOff);
		const count = Math.ceil(avail / IDE_SECTOR_SIZE);
		for (let i = 0; i < count; i++) {
			this.dirtyLbas.add(lba + i);
		}
	}

	exportDirtySectors(): DirtySectorEntry[] {
		const lbas = Array.from(this.dirtyLbas).sort((a, b) => a - b);
		const out: DirtySectorEntry[] = [];
		for (const lba of lbas) {
			const off = lba * IDE_SECTOR_SIZE;
			if (off < 0 || off >= this.data.byteLength) continue;
			const sector = new Uint8Array(IDE_SECTOR_SIZE);
			const avail = Math.min(IDE_SECTOR_SIZE, this.data.byteLength - off);
			sector.set(this.data.subarray(off, off + avail), 0);
			out.push({ lba, data: sector });
		}
		return out;
	}

	importDirtySectors(sectors: ReadonlyArray<DirtySectorEntry>): void {
		this.dirtyLbas.clear();
		if (this.readOnly) return;
		for (const entry of sectors) {
			const off = entry.lba * IDE_SECTOR_SIZE;
			if (off < 0 || off >= this.data.byteLength) continue;
			const avail = Math.min(entry.data.byteLength, IDE_SECTOR_SIZE, this.data.byteLength - off);
			this.data.set(entry.data.subarray(0, avail), off);
			this.dirtyLbas.add(entry.lba);
		}
	}

	clearDirtySectors(): void {
		this.dirtyLbas.clear();
	}
}

export interface IdeDriveAttachOptions {
	model?: string;
	serial?: string;
	firmware?: string;
	readOnly?: boolean;
	copyOnWrite?: boolean;
}

export interface IdeControllerOptions {
	basePort?: number;
	ctrlPort?: number;
	irq?: number;
	onIrq?: () => void;
}

type TransferDirection = 'none' | 'read' | 'write';

interface IdeDriveState {
	device: IdeBlockDevice;
	totalSectors: number;
	cylinders: number;
	heads: number;
	sectorsPerTrack: number;
	currentCylinders: number;
	currentHeads: number;
	currentSpt: number;
	model: string;
	serial: string;
	firmware: string;
	useCow: boolean;
	cowOverlay: Map<number, Uint8Array>;
	multipleSectors: number;
	maxMultipleSectors: number;
	// transfer mode chosen with SET FEATURES 0x03, echoed in IDENTIFY words 63 and 88 (-1 = none)
	mwdmaMode: number;
	udmaMode: number;
	// Sequential boot read-ahead cache
	raStartLba: number;
	raSectors: number;
	raBuf: Uint8Array | null;
	lastReadEndLba: number;
	seqHits: number;
}

type DmaDirection = 'none' | 'read' | 'write';

// cursor over a BMIDE physical region descriptor table
interface PrdCursor {
	next: number;
	addr: number;
	left: number;
	eot: boolean;
	entries: number;
}

function writeAtaString(words: Uint16Array, wordOffset: number, wordCount: number, text: string): void {
	const padded = text.padEnd(wordCount * 2, ' ');
	for (let i = 0; i < wordCount; i++) {
		const hi = padded.charCodeAt(i * 2) & 0xFF;
		const lo = padded.charCodeAt(i * 2 + 1) & 0xFF;
		words[wordOffset + i] = (hi << 8) | lo;
	}
}

function computeChsGeometry(totalSectors: number): { cylinders: number; heads: number; sectorsPerTrack: number } {
	if (totalSectors <= 0) {
		return { cylinders: 1, heads: 1, sectorsPerTrack: 1 };
	}
	if (totalSectors < 16 * 63) {
		const spt = Math.min(63, Math.max(1, totalSectors));
		const heads = Math.min(16, Math.max(1, Math.floor(totalSectors / spt)));
		const cyls = Math.max(1, Math.floor(totalSectors / (heads * spt)));
		return { cylinders: cyls, heads, sectorsPerTrack: spt };
	}
	const sectorsPerTrack = 63;
	const heads = 16;
	const cylinders = Math.max(1, Math.min(16383, Math.floor(totalSectors / (heads * sectorsPerTrack))));
	return { cylinders, heads, sectorsPerTrack };
}

export class IdeController implements IoPortHandler {
	readonly basePort: number;
	readonly ctrlPort: number;
	readonly irq: number;

	private onIrq: (() => void) | null;
	private readonly drives: [IdeDriveState | null, IdeDriveState | null] = [null, null];

	// Taskfile registers
	private errorReg = 0x01;
	private featuresReg = 0x00;
	private sectorCountReg = 0x01;
	private lbaLowReg = 0x01;
	private lbaMidReg = 0x00;
	private lbaHighReg = 0x00;
	private driveHeadReg = 0xA0;
	private statusReg = ATA_SR_DRDY | ATA_SR_DSC;
	private controlReg = 0x00; // bit 1 = nIEN, bit 2 = SRST
	private irqPending = false;

	// PIO transfer state (preallocated 128 KiB buffer covers max 256-sector ATA transfers)
	private transferDir: TransferDirection = 'none';
	private transferBuf: Uint8Array = new Uint8Array(128 * 1024);
	private transferOffset = 0;
	private transferLength = 0;
	private transferLba = 0;
	private transferSectorsRemaining = 0;
	private transferChunkSectors = 1;
	private transferLbaMode = false;
	private transferExt = false;

	// 48-bit taskfile: the previous value of each register, read back while device control HOB is set
	private hobFeatures = 0;
	private hobSectorCount = 0;
	private hobLbaLow = 0;
	private hobLbaMid = 0;
	private hobLbaHigh = 0;

	// bus master IDE (index 0 primary; the secondary channel has no drives and only keeps its values)
	private memory: DosMemory | null = null;
	busMasterIoBase = IDE_BUSMASTER_IO_BASE;
	private busMasterRegistered = false;
	private readonly bmCommand = [0, 0];
	private readonly bmStatus = [0, 0];
	private readonly bmPrdt = [0, 0];
	private dmaDir: DmaDirection = 'none';
	private dmaLba = 0;
	private dmaSectors = 0;

	constructor(options?: IdeControllerOptions) {
		this.basePort = (options?.basePort ?? IDE_PRIMARY_BASE) & 0xFFFF;
		this.ctrlPort = (options?.ctrlPort ?? IDE_PRIMARY_CTRL) & 0xFFFF;
		this.irq = options?.irq ?? IDE_PRIMARY_IRQ;
		this.onIrq = options?.onIrq ?? null;
	}

	attachToMemory(memory: DosMemory, busMasterIoBase = IDE_BUSMASTER_IO_BASE): void {
		this.onIrq = () => memory.raiseIrq(this.irq);
		this.memory = memory;
		memory.registerIoPortRange(this.basePort, this.basePort + 7, this);
		memory.registerIoPortRange(this.ctrlPort, this.ctrlPort + 1, this);
		this.relocateBusMaster(memory, busMasterIoBase);
	}

	// PCI BAR4 moved (the BIOS or the guest PCI driver reassigned the BMIDE window)
	relocateBusMaster(memory: DosMemory, newBase: number): void {
		const base = newBase & 0xFFF0;
		if (base === 0) return;
		if (this.busMasterRegistered) {
			if (base === this.busMasterIoBase) return;
			memory.unregisterIoPortRange(this.busMasterIoBase, this.busMasterIoBase + IDE_BUSMASTER_IO_SIZE - 1);
		}
		this.busMasterIoBase = base;
		memory.registerIoPortRange(base, base + IDE_BUSMASTER_IO_SIZE - 1, this);
		this.busMasterRegistered = true;
	}

	attachDrive(
		slot: 0 | 1,
		source: Uint8Array | IdeBlockDevice,
		options?: IdeDriveAttachOptions,
	): void {
		const device: IdeBlockDevice =
			source instanceof Uint8Array
				? new MemoryIdeBlockDevice(source, options?.readOnly ?? false)
				: source;
		const totalSectors = Math.floor(device.sizeBytes / IDE_SECTOR_SIZE);
		const geom = computeChsGeometry(totalSectors);
		const useCow =
			(options?.copyOnWrite ?? false) ||
			(options?.readOnly ?? false) ||
			(device.readOnly ?? false) ||
			typeof device.writeSectors !== 'function';

		this.drives[slot] = {
			device,
			totalSectors,
			cylinders: geom.cylinders,
			heads: geom.heads,
			sectorsPerTrack: geom.sectorsPerTrack,
			currentCylinders: geom.cylinders,
			currentHeads: geom.heads,
			currentSpt: geom.sectorsPerTrack,
			model: options?.model ?? 'vibeDOS Virtual IDE',
			serial: options?.serial ?? `VDOS000000000000000${slot}`,
			firmware: options?.firmware ?? '1.00',
			useCow,
			cowOverlay: new Map<number, Uint8Array>(),
			multipleSectors: 1,
			maxMultipleSectors: 16,
			mwdmaMode: -1,
			udmaMode: 2,
			raStartLba: 0,
			raSectors: 0,
			raBuf: null,
			lastReadEndLba: -1,
			seqHits: 0,
		};
		// the BIOS sets the drive DMA capable bits for drives it found; Windows 9x ESDI_506 and the
		// NT pciide miniport only turn on DMA for a drive whose bit is set
		this.bmStatus[0] |= slot === 0 ? BM_ST_DRV0_DMA : BM_ST_DRV1_DMA;

		if (this.selectedDriveIndex() === slot) {
			this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
			this.errorReg = 0x01;
		}
	}

	detachDrive(slot: 0 | 1): void {
		this.drives[slot] = null;
	}

	getDrive(slot: 0 | 1): IdeBlockDevice | null {
		return this.drives[slot]?.device ?? null;
	}

	getCowSectorCount(slot: 0 | 1): number {
		return this.drives[slot]?.cowOverlay.size ?? 0;
	}

	private selectedDriveIndex(): 0 | 1 {
		return (this.driveHeadReg & 0x10) !== 0 ? 1 : 0;
	}

	private selectedDrive(): IdeDriveState | null {
		return this.drives[this.selectedDriveIndex()];
	}

	private raiseInterrupt(): void {
		this.irqPending = true;
		// BMIDE status bit 2 follows the drive's INTRQ for PIO and DMA commands alike
		this.bmStatus[0] |= BM_ST_INTR;
		if ((this.controlReg & 0x02) === 0 && this.onIrq !== null) {
			this.onIrq();
		}
	}

	private clearInterrupt(): void {
		const hadIrq = this.irqPending;
		this.irqPending = false;
		if (hadIrq && (this.controlReg & 0x02) === 0 && this.memory !== null) {
			this.memory.lowerIrq(this.irq);
		}
	}

	private ensureTransferBuf(byteLen: number): Uint8Array {
		if (this.transferBuf.byteLength < byteLen) {
			this.transferBuf = new Uint8Array(byteLen);
		}
		return this.transferBuf;
	}

	private readDriveSectors(drive: IdeDriveState, lba: number, count: number, dest: Uint8Array): void {
		const totalBytes = count * IDE_SECTOR_SIZE;
		const endLba = lba + count;
		const raEnd = drive.raStartLba + drive.raSectors;
		if (drive.raBuf !== null && drive.raSectors > 0 && lba >= drive.raStartLba && endLba <= raEnd) {
			const off = (lba - drive.raStartLba) * IDE_SECTOR_SIZE;
			dest.set(drive.raBuf.subarray(off, off + totalBytes), 0);
			drive.lastReadEndLba = endLba;
		} else {
			const isSeq =
				drive.lastReadEndLba >= 0 &&
				lba >= drive.lastReadEndLba &&
				lba <= drive.lastReadEndLba + 8;
			drive.seqHits = isSeq ? Math.min(drive.seqHits + 1, 4) : 0;
			drive.lastReadEndLba = endLba;

			if (isSeq && count <= 256 && lba < drive.totalSectors) {
				const target = Math.min(Math.max(count, 64) << Math.min(drive.seqHits, 2), 512);
				const fetchSectors = Math.max(count, Math.min(target, drive.totalSectors - lba));
				const fetchBytes = fetchSectors * IDE_SECTOR_SIZE;
				if (drive.raBuf === null || drive.raBuf.byteLength < fetchBytes) {
					drive.raBuf = new Uint8Array(fetchBytes);
				}
				const usedDirect =
					typeof drive.device.readSectorsInto === 'function' &&
					drive.device.readSectorsInto(lba, fetchSectors, drive.raBuf, 0);
				if (!usedDirect) {
					const raw = drive.device.readSectors(lba, fetchSectors);
					const copyLen = Math.min(raw.byteLength, fetchBytes);
					drive.raBuf.set(raw.subarray(0, copyLen), 0);
					if (copyLen < fetchBytes) {
						drive.raBuf.fill(0, copyLen, fetchBytes);
					}
				}
				drive.raStartLba = lba;
				drive.raSectors = fetchSectors;
				dest.set(drive.raBuf.subarray(0, totalBytes), 0);
			} else {
				const usedDirect =
					typeof drive.device.readSectorsInto === 'function' &&
					drive.device.readSectorsInto(lba, count, dest, 0);
				if (!usedDirect) {
					const raw = drive.device.readSectors(lba, count);
					const copyLen = Math.min(raw.byteLength, totalBytes);
					dest.set(raw.subarray(0, copyLen), 0);
					if (copyLen < totalBytes) {
						dest.fill(0, copyLen, totalBytes);
					}
				}
			}
		}
		if (drive.cowOverlay.size > 0) {
			for (let i = 0; i < count; i++) {
				const overlay = drive.cowOverlay.get(lba + i);
				if (overlay !== undefined) {
					dest.set(overlay, i * IDE_SECTOR_SIZE);
				}
			}
		}
	}

	private writeDriveSectors(drive: IdeDriveState, lba: number, data: Uint8Array): void {
		const count = Math.floor(data.byteLength / IDE_SECTOR_SIZE);
		if (drive.raBuf !== null && drive.raSectors > 0) {
			const raEnd = drive.raStartLba + drive.raSectors;
			if (lba < raEnd && lba + count > drive.raStartLba) {
				for (let i = 0; i < count; i++) {
					const cur = lba + i;
					if (cur >= drive.raStartLba && cur < raEnd) {
						const dstOff = (cur - drive.raStartLba) * IDE_SECTOR_SIZE;
						drive.raBuf.set(data.subarray(i * IDE_SECTOR_SIZE, (i + 1) * IDE_SECTOR_SIZE), dstOff);
					}
				}
			}
		}
		if (drive.useCow || !drive.device.writeSectors) {
			for (let i = 0; i < count; i++) {
				const slice = new Uint8Array(IDE_SECTOR_SIZE);
				slice.set(data.subarray(i * IDE_SECTOR_SIZE, (i + 1) * IDE_SECTOR_SIZE));
				drive.cowOverlay.set(lba + i, slice);
			}
			return;
		}
		drive.device.writeSectors(lba, data);
	}

	private computeAddress(drive: IdeDriveState): { lba: number; isLba: boolean } {
		const isLba = (this.driveHeadReg & 0x40) !== 0;
		if (isLba) {
			const lba =
				((this.driveHeadReg & 0x0F) << 24) |
				(this.lbaHighReg << 16) |
				(this.lbaMidReg << 8) |
				this.lbaLowReg;
			return { lba: lba >>> 0, isLba: true };
		}
		const cyl = (this.lbaHighReg << 8) | this.lbaMidReg;
		const head = this.driveHeadReg & 0x0F;
		const sec = this.lbaLowReg;
		if (sec === 0) {
			return { lba: -1, isLba: false };
		}
		const lba = ((cyl * drive.currentHeads) + head) * drive.currentSpt + (sec - 1);
		return { lba, isLba: false };
	}

	private computeAddress48(): number {
		return (
			this.lbaLowReg +
			this.lbaMidReg * 0x100 +
			this.lbaHighReg * 0x10000 +
			this.hobLbaLow * 0x1000000 +
			this.hobLbaMid * 0x100000000 +
			this.hobLbaHigh * 0x10000000000
		);
	}

	private sectorCount48(): number {
		const n = (this.hobSectorCount << 8) | this.sectorCountReg;
		return n === 0 ? 65536 : n;
	}

	private updateRegistersFromLba48(lba: number): void {
		this.lbaLowReg = lba & 0xFF;
		this.lbaMidReg = Math.floor(lba / 0x100) & 0xFF;
		this.lbaHighReg = Math.floor(lba / 0x10000) & 0xFF;
		this.hobLbaLow = Math.floor(lba / 0x1000000) & 0xFF;
		this.hobLbaMid = Math.floor(lba / 0x100000000) & 0xFF;
		this.hobLbaHigh = Math.floor(lba / 0x10000000000) & 0xFF;
	}

	private updateRegistersFromLba(drive: IdeDriveState, lba: number, isLba: boolean): void {
		if (this.transferExt) {
			this.updateRegistersFromLba48(lba);
			return;
		}
		if (isLba) {
			this.lbaLowReg = lba & 0xFF;
			this.lbaMidReg = (lba >>> 8) & 0xFF;
			this.lbaHighReg = (lba >>> 16) & 0xFF;
			this.driveHeadReg = (this.driveHeadReg & 0xF0) | ((lba >>> 24) & 0x0F);
		} else {
			const spt = Math.max(1, drive.currentSpt);
			const heads = Math.max(1, drive.currentHeads);
			const sec = (lba % spt) + 1;
			const tmp = Math.floor(lba / spt);
			const head = tmp % heads;
			const cyl = Math.floor(tmp / heads);
			this.lbaLowReg = sec & 0xFF;
			this.lbaMidReg = cyl & 0xFF;
			this.lbaHighReg = (cyl >> 8) & 0xFF;
			this.driveHeadReg = (this.driveHeadReg & 0xF0) | (head & 0x0F);
		}
	}

	private buildIdentifyBlock(drive: IdeDriveState): Uint8Array {
		const buf = new Uint8Array(IDE_SECTOR_SIZE);
		const words = new Uint16Array(buf.buffer);
		const lba28Total = Math.min(0x0FFFFFFF, drive.totalSectors);
		const curCapacity = Math.min(
			lba28Total,
			drive.currentCylinders * drive.currentHeads * drive.currentSpt,
		);

		words[0] = 0x0040; // Fixed disk
		words[1] = Math.min(16383, drive.cylinders);
		words[3] = drive.heads;
		words[6] = drive.sectorsPerTrack;

		writeAtaString(words, 10, 10, drive.serial);
		words[20] = 0x0003; // Dual-ported multi-sector buffer
		words[21] = 512;    // Buffer size in 512-byte increments
		words[22] = 4;      // ECC bytes
		writeAtaString(words, 23, 4, drive.firmware);
		writeAtaString(words, 27, 20, drive.model);

		words[47] = 0x8000 | (drive.maxMultipleSectors & 0xFF);
		words[48] = 0x0001; // 32-bit PIO supported
		words[49] = 0x0300; // LBA and DMA supported
		words[51] = 0x0200; // PIO data transfer cycle timing mode
		words[53] = 0x0007; // Words 54-58, 64-70 and 88 are valid

		words[54] = Math.min(16383, drive.currentCylinders);
		words[55] = drive.currentHeads;
		words[56] = drive.currentSpt;
		words[57] = curCapacity & 0xFFFF;
		words[58] = (curCapacity >>> 16) & 0xFFFF;
		words[59] = drive.multipleSectors > 0 ? (0x0100 | (drive.multipleSectors & 0xFF)) : 0;

		words[60] = lba28Total & 0xFFFF;
		words[61] = (lba28Total >>> 16) & 0xFFFF;
		// multiword DMA 0..2 supported, high byte = the mode SET FEATURES selected
		words[63] = 0x0007 | (drive.mwdmaMode >= 0 ? (0x0100 << drive.mwdmaMode) : 0);
		words[64] = 0x0003; // PIO modes 3 and 4 supported
		words[65] = 120;
		words[66] = 120;
		words[67] = 120;
		words[68] = 120;

		words[80] = 0x007E; // ATA-1 through ATA-6
		words[82] = 0x4000; // NOP supported
		words[83] = 0x6400; // Word 83 valid, FLUSH CACHE EXT, 48-bit address feature set
		words[84] = 0x4000;
		words[85] = 0x4000;
		words[86] = 0x2400; // FLUSH CACHE EXT and 48-bit addressing enabled
		words[87] = 0x4000;
		// Ultra DMA 0..5 supported, high byte = the selected mode
		words[88] = 0x003F | (drive.udmaMode >= 0 ? (0x0100 << drive.udmaMode) : 0);
		// hardware reset result: device 0 passed, 80-conductor cable detected (CBLID-)
		words[93] = 0x6001;
		words[100] = drive.totalSectors & 0xFFFF;
		words[101] = Math.floor(drive.totalSectors / 0x10000) & 0xFFFF;
		words[102] = Math.floor(drive.totalSectors / 0x100000000) & 0xFFFF;
		words[103] = 0;

		return buf;
	}

	private abortCommand(err = ATA_ER_ABRT): void {
		this.dmaDir = 'none';
		this.transferDir = 'none';
		this.transferOffset = 0;
		this.transferLength = 0;
		this.transferSectorsRemaining = 0;
		this.errorReg = err;
		this.statusReg = ATA_SR_DRDY | ATA_SR_DSC | ATA_SR_ERR;
		this.raiseInterrupt();
	}

	private prepareNextReadChunk(drive: IdeDriveState): void {
		const chunk = Math.min(this.transferChunkSectors, this.transferSectorsRemaining);
		const byteLen = chunk * IDE_SECTOR_SIZE;
		const buf = this.ensureTransferBuf(byteLen);
		this.readDriveSectors(drive, this.transferLba, chunk, buf);
		this.transferOffset = 0;
		this.transferLength = byteLen;
		this.transferDir = 'read';
		this.statusReg = ATA_SR_DRDY | ATA_SR_DSC | ATA_SR_DRQ;
		this.raiseInterrupt();
	}

	private prepareNextWriteChunk(): void {
		const chunk = Math.min(this.transferChunkSectors, this.transferSectorsRemaining);
		const byteLen = chunk * IDE_SECTOR_SIZE;
		this.ensureTransferBuf(byteLen);
		this.transferOffset = 0;
		this.transferLength = byteLen;
		this.transferDir = 'write';
		this.statusReg = ATA_SR_DRDY | ATA_SR_DSC | ATA_SR_DRQ;
	}

	private executeCommand(cmd: number): void {
		const drive = this.selectedDrive();
		this.errorReg = 0x00;

		if (cmd === 0x90) {
			// EXECUTE DEVICE DIAGNOSTIC
			this.transferDir = 'none';
			this.errorReg = 0x01;
			this.sectorCountReg = 0x01;
			this.lbaLowReg = 0x01;
			this.lbaMidReg = 0x00;
			this.lbaHighReg = 0x00;
			this.driveHeadReg = 0x00;
			this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
			this.raiseInterrupt();
			return;
		}

		if (drive === null) {
			this.statusReg = 0x00;
			this.errorReg = ATA_ER_ABRT;
			return;
		}

		this.dmaDir = 'none';
		this.transferExt = false;

		switch (cmd) {
			case 0x24: // READ SECTORS EXT
			case 0x29: // READ MULTIPLE EXT
			case 0x34: // WRITE SECTORS EXT
			case 0x39: { // WRITE MULTIPLE EXT
				const count = this.sectorCount48();
				const lba = this.computeAddress48();
				if (lba + count > drive.totalSectors) {
					this.abortCommand(ATA_ER_IDNF);
					return;
				}
				this.transferExt = true;
				this.transferLba = lba;
				this.transferLbaMode = true;
				this.transferSectorsRemaining = count;
				const multiple = cmd === 0x29 || cmd === 0x39;
				this.transferChunkSectors = multiple ? Math.max(1, drive.multipleSectors) : 1;
				if (cmd === 0x24 || cmd === 0x29) this.prepareNextReadChunk(drive);
				else this.prepareNextWriteChunk();
				return;
			}

			case 0xC8: // READ DMA (with retry)
			case 0xC9: // READ DMA (without retry)
			case 0xCA: // WRITE DMA (with retry)
			case 0xCB: // WRITE DMA (without retry)
			case 0x25: // READ DMA EXT
			case 0x35: { // WRITE DMA EXT
				const ext = cmd === 0x25 || cmd === 0x35;
				let lba: number;
				let count: number;
				if (ext) {
					lba = this.computeAddress48();
					count = this.sectorCount48();
				} else {
					const addr = this.computeAddress(drive);
					lba = addr.lba;
					count = this.sectorCountReg === 0 ? 256 : this.sectorCountReg;
				}
				if (lba < 0 || lba + count > drive.totalSectors) {
					this.abortCommand(ATA_ER_IDNF);
					return;
				}
				this.transferDir = 'none';
				this.transferExt = ext;
				this.dmaDir = cmd === 0xC8 || cmd === 0xC9 || cmd === 0x25 ? 'read' : 'write';
				this.dmaLba = lba;
				this.dmaSectors = count;
				// the drive waits with DRQ for the host to start the bus master engine
				this.statusReg = ATA_SR_DRDY | ATA_SR_DSC | ATA_SR_DRQ;
				this.tryStartDma();
				return;
			}

			case 0x40: // READ VERIFY SECTORS
			case 0x41: // READ VERIFY SECTORS (without retry)
			case 0x42: { // READ VERIFY SECTORS EXT
				const ext = cmd === 0x42;
				const lba = ext ? this.computeAddress48() : this.computeAddress(drive).lba;
				const count = ext ? this.sectorCount48() : (this.sectorCountReg === 0 ? 256 : this.sectorCountReg);
				if (lba < 0 || lba + count > drive.totalSectors) {
					this.abortCommand(ATA_ER_IDNF);
					return;
				}
				this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
				this.raiseInterrupt();
				return;
			}

			case 0xF8: // READ NATIVE MAX ADDRESS
			case 0x27: { // READ NATIVE MAX ADDRESS EXT
				const max = Math.max(0, drive.totalSectors - 1);
				if (cmd === 0x27) {
					this.updateRegistersFromLba48(max);
				} else {
					const m = Math.min(max, 0x0FFFFFFF);
					this.lbaLowReg = m & 0xFF;
					this.lbaMidReg = (m >>> 8) & 0xFF;
					this.lbaHighReg = (m >>> 16) & 0xFF;
					this.driveHeadReg = (this.driveHeadReg & 0xF0) | ((m >>> 24) & 0x0F);
				}
				this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
				this.raiseInterrupt();
				return;
			}

			case 0xEF: { // SET FEATURES
				if (this.featuresReg === 0x03) {
					// set transfer mode: 00h/01h PIO default, 08h+n PIO n, 20h+n MWDMA n, 40h+n UDMA n
					const mode = this.sectorCountReg;
					const kind = mode & 0xF8;
					const n = mode & 0x07;
					if (kind === 0x20 && n <= 2) {
						drive.mwdmaMode = n;
						drive.udmaMode = -1;
					} else if (kind === 0x40 && n <= 5) {
						drive.udmaMode = n;
						drive.mwdmaMode = -1;
					} else if (!(mode <= 0x01 || (kind === 0x08 && n <= 4))) {
						this.abortCommand(ATA_ER_ABRT);
						return;
					}
				}
				this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
				this.raiseInterrupt();
				return;
			}

			case 0xEC: { // IDENTIFY DEVICE
				const buf = this.ensureTransferBuf(IDE_SECTOR_SIZE);
				buf.set(this.buildIdentifyBlock(drive), 0);
				this.transferOffset = 0;
				this.transferLength = IDE_SECTOR_SIZE;
				this.transferSectorsRemaining = 0;
				this.transferDir = 'read';
				this.statusReg = ATA_SR_DRDY | ATA_SR_DSC | ATA_SR_DRQ;
				this.raiseInterrupt();
				return;
			}

			case 0x20: // READ SECTORS (with retry)
			case 0x21: // READ SECTORS (without retry)
			case 0xC4: { // READ MULTIPLE
				const count = this.sectorCountReg === 0 ? 256 : this.sectorCountReg;
				const { lba, isLba } = this.computeAddress(drive);
				if (lba < 0 || lba + count > drive.totalSectors) {
					this.abortCommand(ATA_ER_IDNF);
					return;
				}
				this.transferLba = lba;
				this.transferLbaMode = isLba;
				this.transferSectorsRemaining = count;
				this.transferChunkSectors = cmd === 0xC4 ? Math.max(1, drive.multipleSectors) : 1;
				this.prepareNextReadChunk(drive);
				return;
			}

			case 0x30: // WRITE SECTORS (with retry)
			case 0x31: // WRITE SECTORS (without retry)
			case 0xC5: { // WRITE MULTIPLE
				const count = this.sectorCountReg === 0 ? 256 : this.sectorCountReg;
				const { lba, isLba } = this.computeAddress(drive);
				if (lba < 0 || lba + count > drive.totalSectors) {
					this.abortCommand(ATA_ER_IDNF);
					return;
				}
				this.transferLba = lba;
				this.transferLbaMode = isLba;
				this.transferSectorsRemaining = count;
				this.transferChunkSectors = cmd === 0xC5 ? Math.max(1, drive.multipleSectors) : 1;
				this.prepareNextWriteChunk();
				return;
			}

			case 0xC6: { // SET MULTIPLE MODE
				const n = this.sectorCountReg;
				if (n === 0) {
					drive.multipleSectors = 1;
				} else if (n > drive.maxMultipleSectors || (n & (n - 1)) !== 0) {
					this.abortCommand(ATA_ER_ABRT);
					return;
				} else {
					drive.multipleSectors = n;
				}
				this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
				this.raiseInterrupt();
				return;
			}

			case 0x91: { // INITIALIZE DEVICE PARAMETERS
				const heads = (this.driveHeadReg & 0x0F) + 1;
				const spt = this.sectorCountReg;
				if (spt === 0) {
					this.abortCommand(ATA_ER_ABRT);
					return;
				}
				drive.currentHeads = heads;
				drive.currentSpt = spt;
				drive.currentCylinders = Math.max(
					1,
					Math.min(16383, Math.floor(drive.totalSectors / (heads * spt))),
				);
				this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
				this.raiseInterrupt();
				return;
			}

			case 0xE7: // FLUSH CACHE
			case 0xEA: // FLUSH CACHE EXT
			case 0x70: // SEEK
			case 0xE0: // STANDBY IMMEDIATE
			case 0xE1: { // IDLE IMMEDIATE
				this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
				this.raiseInterrupt();
				return;
			}

			case 0xE5: { // CHECK POWER MODE
				this.sectorCountReg = 0xFF; // Active or idle
				this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
				this.raiseInterrupt();
				return;
			}

			default: {
				if ((cmd & 0xF0) === 0x10) {
					// 0x10..0x1F RECALIBRATE
					this.lbaMidReg = 0;
					this.lbaHighReg = 0;
					this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
					this.raiseInterrupt();
					return;
				}
				this.abortCommand(ATA_ER_ABRT);
			}
		}
	}

	// a DMA command runs once both halves are there: the ATA command and the BMIDE start bit, in
	// either order (Linux and NT write the command first, some DOS drivers start the engine first)
	private tryStartDma(): void {
		if (this.dmaDir === 'none' || (this.bmCommand[0] & BM_CMD_START) === 0 || this.memory === null) return;
		const drive = this.selectedDrive();
		if (drive === null) return;
		this.runDma(drive, this.memory);
	}

	private nextPrd(memory: DosMemory, c: PrdCursor): boolean {
		if (c.eot || c.entries >= BM_MAX_PRD_ENTRIES) return false;
		c.addr = memory.readPhysFast32(c.next) & 0xFFFFFFFE;
		const ctl = memory.readPhysFast32((c.next + 4) >>> 0);
		const count = ctl & 0xFFFE;
		c.left = count === 0 ? 0x10000 : count;
		c.eot = (ctl & 0x80000000) !== 0;
		c.next = (c.next + 8) >>> 0;
		c.entries++;
		return true;
	}

	// moves len bytes between buf and the PRD regions; returns the bytes the table had room for
	private copyPrd(memory: DosMemory, c: PrdCursor, buf: Uint8Array, len: number, toGuest: boolean): number {
		let done = 0;
		while (done < len) {
			if (c.left === 0 && !this.nextPrd(memory, c)) break;
			const take = Math.min(c.left, len - done);
			if (toGuest) dmaWriteGuest(memory, c.addr, buf, done, take);
			else dmaReadGuest(memory, c.addr, buf, done, take);
			c.addr = (c.addr + take) >>> 0;
			c.left -= take;
			done += take;
		}
		return done;
	}

	private runDma(drive: IdeDriveState, memory: DosMemory): void {
		const toGuest = this.dmaDir === 'read';
		const cursor: PrdCursor = { next: this.bmPrdt[0] & 0xFFFFFFFC, addr: 0, left: 0, eot: false, entries: 0 };
		let lba = this.dmaLba;
		let remaining = this.dmaSectors;
		let short = false;
		while (remaining > 0) {
			const n = Math.min(DMA_CHUNK_SECTORS, remaining);
			const bytes = n * IDE_SECTOR_SIZE;
			const buf = this.ensureTransferBuf(bytes);
			if (toGuest) {
				this.readDriveSectors(drive, lba, n, buf);
				if (this.copyPrd(memory, cursor, buf, bytes, true) < bytes) short = true;
			} else {
				const got = this.copyPrd(memory, cursor, buf, bytes, false);
				const whole = Math.floor(got / IDE_SECTOR_SIZE);
				if (whole > 0) this.writeDriveSectors(drive, lba, buf.subarray(0, whole * IDE_SECTOR_SIZE));
				if (got < bytes) short = true;
			}
			if (short) break;
			lba += n;
			remaining -= n;
		}
		this.dmaDir = 'none';
		this.transferDir = 'none';
		this.sectorCountReg = 0;
		if (this.transferExt) this.hobSectorCount = 0;
		if (short) {
			// the PRD table ended before the drive's data did: the engine stops with its error bit set
			this.bmStatus[0] = (this.bmStatus[0] & ~BM_ST_ACTIVE) | BM_ST_ERROR;
			this.errorReg = ATA_ER_ABRT;
			this.statusReg = ATA_SR_DRDY | ATA_SR_DSC | ATA_SR_ERR;
			this.raiseInterrupt();
			return;
		}
		// Active stays set when the table had room left (PRD sizes larger than the transfer), the
		// case drivers detect as "interrupt with active"; an exact fit clears it
		const prdLonger = cursor.left > 0 || !cursor.eot;
		if (!prdLonger) this.bmStatus[0] &= ~BM_ST_ACTIVE;
		this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
		this.raiseInterrupt();
	}

	private isBusMasterPort(port: number): boolean {
		return this.busMasterRegistered && port >= this.busMasterIoBase && port < this.busMasterIoBase + IDE_BUSMASTER_IO_SIZE;
	}

	private busMasterRead8(port: number): number {
		const off = port - this.busMasterIoBase;
		const ch = off >= 8 ? 1 : 0;
		switch (off & 7) {
			case 0: return this.bmCommand[ch] & 0x09;
			case 2: return this.bmStatus[ch] & 0x67;
			case 4: case 5: case 6: case 7:
				return (this.bmPrdt[ch] >>> ((off & 3) * 8)) & 0xFF;
			default: return 0;
		}
	}

	private busMasterWrite8(port: number, value: number): void {
		const off = port - this.busMasterIoBase;
		const ch = off >= 8 ? 1 : 0;
		const v = value & 0xFF;
		switch (off & 7) {
			case 0: {
				const wasStarted = (this.bmCommand[ch] & BM_CMD_START) !== 0;
				const start = (v & BM_CMD_START) !== 0;
				// the direction bit is frozen while the engine runs
				const dir = wasStarted ? (this.bmCommand[ch] & BM_CMD_READ) : (v & BM_CMD_READ);
				this.bmCommand[ch] = dir | (start ? BM_CMD_START : 0);
				if (start && !wasStarted) {
					this.bmStatus[ch] |= BM_ST_ACTIVE;
					if (ch === 0) this.tryStartDma();
				} else if (!start && wasStarted) {
					// stopping the engine ends any transfer it still had
					this.bmStatus[ch] &= ~BM_ST_ACTIVE;
					if (ch === 0 && this.dmaDir !== 'none') {
						this.dmaDir = 'none';
						this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
					}
				}
				return;
			}
			case 2:
				// bits 1 and 2 are write-1-to-clear, bits 5 and 6 are BIOS scratch, the rest read-only
				this.bmStatus[ch] = (this.bmStatus[ch] & BM_ST_ACTIVE) |
					(this.bmStatus[ch] & ~v & (BM_ST_ERROR | BM_ST_INTR)) |
					(v & (BM_ST_DRV0_DMA | BM_ST_DRV1_DMA));
				return;
			case 4: case 5: case 6: case 7: {
				const shift = (off & 3) * 8;
				const next = ((this.bmPrdt[ch] & ~(0xFF << shift)) | (v << shift)) >>> 0;
				this.bmPrdt[ch] = (next & 0xFFFFFFFC) >>> 0;
				return;
			}
			default:
				return;
		}
	}

	private readDataByte(): number {
		if (this.transferDir !== 'read' || this.transferOffset >= this.transferLength) {
			return 0xFF;
		}
		const b = this.transferBuf[this.transferOffset++];
		if (this.transferOffset >= this.transferLength) {
			this.finishReadChunk();
		}
		return b;
	}

	private finishReadChunk(): void {
		const sectorsDone = Math.floor(this.transferLength / IDE_SECTOR_SIZE);
		const drive = this.selectedDrive();
		if (this.transferSectorsRemaining > 0 && drive !== null) {
			this.transferLba += sectorsDone;
			this.transferSectorsRemaining = Math.max(0, this.transferSectorsRemaining - sectorsDone);
			this.sectorCountReg = this.transferSectorsRemaining & 0xFF;
			this.updateRegistersFromLba(drive, this.transferLba, this.transferLbaMode);
			if (this.transferSectorsRemaining > 0) {
				this.prepareNextReadChunk(drive);
				return;
			}
		}
		this.transferDir = 'none';
		this.transferOffset = 0;
		this.transferLength = 0;
		this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
	}

	private writeDataByte(val: number): void {
		if (this.transferDir !== 'write' || this.transferOffset >= this.transferLength) {
			return;
		}
		this.transferBuf[this.transferOffset++] = val & 0xFF;
		if (this.transferOffset >= this.transferLength) {
			this.finishWriteChunk();
		}
	}

	private finishWriteChunk(): void {
		const sectorsDone = Math.floor(this.transferLength / IDE_SECTOR_SIZE);
		const drive = this.selectedDrive();
		if (drive !== null) {
			this.writeDriveSectors(drive, this.transferLba, this.transferBuf.subarray(0, this.transferLength));
			this.transferLba += sectorsDone;
			this.transferSectorsRemaining = Math.max(0, this.transferSectorsRemaining - sectorsDone);
			this.sectorCountReg = this.transferSectorsRemaining & 0xFF;
			this.updateRegistersFromLba(drive, this.transferLba, this.transferLbaMode);
		}
		if (this.transferSectorsRemaining > 0 && drive !== null) {
			this.prepareNextWriteChunk();
			this.raiseInterrupt();
			return;
		}
		this.transferDir = 'none';
		this.transferOffset = 0;
		this.transferLength = 0;
		this.statusReg = ATA_SR_DRDY | ATA_SR_DSC;
		this.raiseInterrupt();
	}

	private softwareReset(): void {
		this.dmaDir = 'none';
		this.transferExt = false;
		this.hobFeatures = 0;
		this.hobSectorCount = 0;
		this.hobLbaLow = 0;
		this.hobLbaMid = 0;
		this.hobLbaHigh = 0;
		this.transferDir = 'none';
		this.transferOffset = 0;
		this.transferLength = 0;
		this.transferSectorsRemaining = 0;
		this.errorReg = 0x01;
		this.sectorCountReg = 0x01;
		this.lbaLowReg = 0x01;
		this.lbaMidReg = 0x00;
		this.lbaHighReg = 0x00;
		this.driveHeadReg = 0xA0;
		this.irqPending = false;
		this.statusReg = this.selectedDrive() !== null ? (ATA_SR_DRDY | ATA_SR_DSC) : 0x00;
	}

	in8(port: number): number {
		if (this.isBusMasterPort(port)) return this.busMasterRead8(port);
		if (port === this.ctrlPort) {
			// Alternate Status (does not clear pending interrupt)
			return this.selectedDrive() !== null ? this.statusReg : 0x00;
		}
		if (port === this.ctrlPort + 1) {
			// Drive Address register
			const ds = this.selectedDriveIndex() === 0 ? 0x01 : 0x02;
			const headInv = (~(this.driveHeadReg & 0x0F)) & 0x0F;
			return 0x80 | (headInv << 2) | ds;
		}

		const reg = port - this.basePort;
		const hob = (this.controlReg & 0x80) !== 0;
		switch (reg) {
			case 0: return this.readDataByte();
			case 1: return hob ? this.hobFeatures : this.errorReg;
			case 2: return hob ? this.hobSectorCount : this.sectorCountReg;
			case 3: return hob ? this.hobLbaLow : this.lbaLowReg;
			case 4: return hob ? this.hobLbaMid : this.lbaMidReg;
			case 5: return hob ? this.hobLbaHigh : this.lbaHighReg;
			case 6: return this.driveHeadReg;
			case 7:
				this.clearInterrupt();
				return this.selectedDrive() !== null ? this.statusReg : 0x00;
			default:
				return 0xFF;
		}
	}

	out8(port: number, value: number): void {
		const v = value & 0xFF;
		if (this.isBusMasterPort(port)) {
			this.busMasterWrite8(port, v);
			return;
		}
		if (port === this.ctrlPort) {
			const prevSrst = (this.controlReg & 0x04) !== 0;
			const nextSrst = (v & 0x04) !== 0;
			const wasNien = (this.controlReg & 0x02) !== 0;
			const nowNien = (v & 0x02) !== 0;
			const hadIrq = this.irqPending;
			this.controlReg = v;
			if (prevSrst && !nextSrst) {
				this.softwareReset();
				if (hadIrq && !wasNien && this.memory !== null) {
					this.memory.lowerIrq(this.irq);
				}
			} else if (!wasNien && nowNien && hadIrq && this.memory !== null) {
				this.memory.lowerIrq(this.irq);
			}
			return;
		}

		const reg = port - this.basePort;
		// any command block write clears device control HOB (ATA-6 7.9.6)
		if (reg >= 1 && reg <= 6) this.controlReg &= ~0x80;
		switch (reg) {
			case 0: this.writeDataByte(v); break;
			// registers 1..5 are two deep for 48-bit commands: the old value moves to the HOB copy
			case 1: this.hobFeatures = this.featuresReg; this.featuresReg = v; break;
			case 2: this.hobSectorCount = this.sectorCountReg; this.sectorCountReg = v; break;
			case 3: this.hobLbaLow = this.lbaLowReg; this.lbaLowReg = v; break;
			case 4: this.hobLbaMid = this.lbaMidReg; this.lbaMidReg = v; break;
			case 5: this.hobLbaHigh = this.lbaHighReg; this.lbaHighReg = v; break;
			case 6: {
				const prevDrive = this.selectedDriveIndex();
				this.driveHeadReg = v;
				if (this.selectedDriveIndex() !== prevDrive) {
					this.statusReg = this.selectedDrive() !== null ? (ATA_SR_DRDY | ATA_SR_DSC) : 0x00;
				} else if (this.selectedDrive() === null) {
					this.statusReg = 0x00;
				}
				break;
			}
			case 7:
				this.executeCommand(v);
				break;
			default:
				break;
		}
	}

	in16(port: number): number {
		if (port === this.basePort) {
			const lo = this.readDataByte();
			const hi = this.readDataByte();
			return lo | (hi << 8);
		}
		return this.in8(port) | (this.in8(port + 1) << 8);
	}

	out16(port: number, value: number): void {
		if (port === this.basePort) {
			this.writeDataByte(value & 0xFF);
			this.writeDataByte((value >> 8) & 0xFF);
			return;
		}
		this.out8(port, value & 0xFF);
		this.out8(port + 1, (value >> 8) & 0xFF);
	}

	in32(port: number): number {
		if (port === this.basePort) {
			const b0 = this.readDataByte();
			const b1 = this.readDataByte();
			const b2 = this.readDataByte();
			const b3 = this.readDataByte();
			return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
		}
		return (this.in16(port) | (this.in16(port + 2) << 16)) >>> 0;
	}

	out32(port: number, value: number): void {
		if (port === this.basePort) {
			this.writeDataByte(value & 0xFF);
			this.writeDataByte((value >>> 8) & 0xFF);
			this.writeDataByte((value >>> 16) & 0xFF);
			this.writeDataByte((value >>> 24) & 0xFF);
			return;
		}
		this.out16(port, value & 0xFFFF);
		this.out16(port + 2, (value >>> 16) & 0xFFFF);
	}

	isIrqPending(): boolean {
		return this.irqPending;
	}

	exportState(): {
		errorReg: number;
		featuresReg: number;
		sectorCountReg: number;
		lbaLowReg: number;
		lbaMidReg: number;
		lbaHighReg: number;
		driveHeadReg: number;
		statusReg: number;
		controlReg: number;
		irqPending: boolean;
		transferDir: TransferDirection;
		transferOffset: number;
		transferLength: number;
		transferLba: number;
		transferSectorsRemaining: number;
		transferChunkSectors: number;
		transferLbaMode: boolean;
		transferData: Uint8Array | null;
		drives: Array<{
			currentCylinders: number;
			currentHeads: number;
			currentSpt: number;
			multipleSectors: number;
			cowSectors: DirtySectorEntry[];
			deviceDirtySectors: DirtySectorEntry[];
			mwdmaMode?: number;
			udmaMode?: number;
		} | null>;
		// fields below arrived with bus master DMA and 48-bit LBA; older snapshots lack them
		transferExt?: boolean;
		hob?: number[];
		busMaster?: {
			ioBase: number;
			command: number[];
			status: number[];
			prdt: number[];
			dmaDir: DmaDirection;
			dmaLba: number;
			dmaSectors: number;
		};
	} {
		const drives = this.drives.map((d) => {
			if (!d) return null;
			const cowSectors: DirtySectorEntry[] = Array.from(d.cowOverlay.entries())
				.sort((a, b) => a[0] - b[0])
				.map(([lba, data]) => ({ lba, data: new Uint8Array(data) }));
			const deviceDirtySectors = d.device.exportDirtySectors
				? d.device.exportDirtySectors().map((e) => ({ lba: e.lba, data: new Uint8Array(e.data) }))
				: [];
			return {
				currentCylinders: d.currentCylinders,
				currentHeads: d.currentHeads,
				currentSpt: d.currentSpt,
				multipleSectors: d.multipleSectors,
				cowSectors,
				deviceDirtySectors,
				mwdmaMode: d.mwdmaMode,
				udmaMode: d.udmaMode,
			};
		});
		return {
			errorReg: this.errorReg & 0xFF,
			featuresReg: this.featuresReg & 0xFF,
			sectorCountReg: this.sectorCountReg & 0xFF,
			lbaLowReg: this.lbaLowReg & 0xFF,
			lbaMidReg: this.lbaMidReg & 0xFF,
			lbaHighReg: this.lbaHighReg & 0xFF,
			driveHeadReg: this.driveHeadReg & 0xFF,
			statusReg: this.statusReg & 0xFF,
			controlReg: this.controlReg & 0xFF,
			irqPending: this.irqPending,
			transferDir: this.transferDir,
			transferOffset: this.transferOffset,
			transferLength: this.transferLength,
			transferLba: this.transferLba,
			transferSectorsRemaining: this.transferSectorsRemaining,
			transferChunkSectors: this.transferChunkSectors,
			transferLbaMode: this.transferLbaMode,
			transferData:
				this.transferDir !== 'none' && this.transferLength > 0
					? this.transferBuf.slice(0, this.transferLength)
					: null,
			drives,
			transferExt: this.transferExt,
			hob: [this.hobFeatures, this.hobSectorCount, this.hobLbaLow, this.hobLbaMid, this.hobLbaHigh],
			busMaster: {
				ioBase: this.busMasterIoBase,
				command: [...this.bmCommand],
				status: [...this.bmStatus],
				prdt: [...this.bmPrdt],
				dmaDir: this.dmaDir,
				dmaLba: this.dmaLba,
				dmaSectors: this.dmaSectors,
			},
		};
	}

	importState(state: ReturnType<IdeController['exportState']>): void {
		this.errorReg = state.errorReg & 0xFF;
		this.featuresReg = state.featuresReg & 0xFF;
		this.sectorCountReg = state.sectorCountReg & 0xFF;
		this.lbaLowReg = state.lbaLowReg & 0xFF;
		this.lbaMidReg = state.lbaMidReg & 0xFF;
		this.lbaHighReg = state.lbaHighReg & 0xFF;
		this.driveHeadReg = state.driveHeadReg & 0xFF;
		this.statusReg = state.statusReg & 0xFF;
		this.controlReg = state.controlReg & 0xFF;
		this.irqPending = Boolean(state.irqPending);
		this.transferDir = state.transferDir;
		this.transferOffset = state.transferOffset;
		this.transferLength = state.transferLength;
		this.transferLba = state.transferLba;
		this.transferSectorsRemaining = state.transferSectorsRemaining;
		this.transferChunkSectors = state.transferChunkSectors;
		this.transferLbaMode = Boolean(state.transferLbaMode);
		this.transferExt = Boolean(state.transferExt);
		const hob = state.hob ?? [0, 0, 0, 0, 0];
		this.hobFeatures = hob[0] & 0xFF;
		this.hobSectorCount = hob[1] & 0xFF;
		this.hobLbaLow = hob[2] & 0xFF;
		this.hobLbaMid = hob[3] & 0xFF;
		this.hobLbaHigh = hob[4] & 0xFF;
		const bm = state.busMaster;
		if (bm) {
			if (this.memory !== null && bm.ioBase !== this.busMasterIoBase) this.relocateBusMaster(this.memory, bm.ioBase);
			for (let ch = 0; ch < 2; ch++) {
				this.bmCommand[ch] = (bm.command[ch] ?? 0) & 0x09;
				this.bmStatus[ch] = (bm.status[ch] ?? 0) & 0x67;
				this.bmPrdt[ch] = (bm.prdt[ch] ?? 0) >>> 0;
			}
			this.dmaDir = bm.dmaDir;
			this.dmaLba = bm.dmaLba;
			this.dmaSectors = bm.dmaSectors;
		} else {
			this.bmCommand[0] = this.bmCommand[1] = 0;
			this.bmPrdt[0] = this.bmPrdt[1] = 0;
			this.dmaDir = 'none';
		}
		if (state.transferData && state.transferData.byteLength > 0) {
			const buf = this.ensureTransferBuf(state.transferData.byteLength);
			buf.set(state.transferData, 0);
		}
		for (let slot = 0; slot < 2; slot++) {
			const d = this.drives[slot];
			const src = state.drives[slot];
			if (!d || !src) continue;
			d.currentCylinders = src.currentCylinders;
			d.currentHeads = src.currentHeads;
			d.currentSpt = src.currentSpt;
			d.multipleSectors = src.multipleSectors;
			if (typeof src.mwdmaMode === 'number') d.mwdmaMode = src.mwdmaMode;
			if (typeof src.udmaMode === 'number') d.udmaMode = src.udmaMode;
			d.cowOverlay.clear();
			for (const entry of src.cowSectors) {
				d.cowOverlay.set(entry.lba, new Uint8Array(entry.data));
			}
			d.device.clearDirtySectors?.();
			if (src.deviceDirtySectors.length > 0) {
				if (d.device.importDirtySectors) {
					d.device.importDirtySectors(src.deviceDirtySectors);
				} else if (!d.useCow && d.device.writeSectors) {
					for (const entry of src.deviceDirtySectors) {
						d.device.writeSectors(entry.lba, entry.data);
					}
				} else {
					for (const entry of src.deviceDirtySectors) {
						d.cowOverlay.set(entry.lba, new Uint8Array(entry.data));
					}
				}
			}
		}
	}
}
