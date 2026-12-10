// vibeDOS ATA/IDE hard disk controller (Primary channel 0x1F0..0x1F7, 0x3F6, IRQ14).

import type { DosMemory, IoPortHandler } from './memory';

export const IDE_SECTOR_SIZE = 512;
export const IDE_PRIMARY_BASE = 0x1F0;
export const IDE_PRIMARY_CTRL = 0x3F6;
export const IDE_PRIMARY_IRQ = 14;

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

	constructor(options?: IdeControllerOptions) {
		this.basePort = (options?.basePort ?? IDE_PRIMARY_BASE) & 0xFFFF;
		this.ctrlPort = (options?.ctrlPort ?? IDE_PRIMARY_CTRL) & 0xFFFF;
		this.irq = options?.irq ?? IDE_PRIMARY_IRQ;
		this.onIrq = options?.onIrq ?? null;
	}

	attachToMemory(memory: DosMemory): void {
		this.onIrq = () => memory.raiseIrq(this.irq);
		memory.registerIoPortRange(this.basePort, this.basePort + 7, this);
		memory.registerIoPortRange(this.ctrlPort, this.ctrlPort + 1, this);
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
		};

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
		if ((this.controlReg & 0x02) === 0 && this.onIrq !== null) {
			this.onIrq();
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

	private updateRegistersFromLba(drive: IdeDriveState, lba: number, isLba: boolean): void {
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
		words[49] = 0x0200; // LBA supported
		words[51] = 0x0200; // PIO data transfer cycle timing mode
		words[53] = 0x0003; // Words 54-58 and 64-70 are valid

		words[54] = Math.min(16383, drive.currentCylinders);
		words[55] = drive.currentHeads;
		words[56] = drive.currentSpt;
		words[57] = curCapacity & 0xFFFF;
		words[58] = (curCapacity >>> 16) & 0xFFFF;
		words[59] = drive.multipleSectors > 0 ? (0x0100 | (drive.multipleSectors & 0xFF)) : 0;

		words[60] = lba28Total & 0xFFFF;
		words[61] = (lba28Total >>> 16) & 0xFFFF;
		words[64] = 0x0003; // PIO modes 3 and 4 supported
		words[65] = 120;
		words[66] = 120;
		words[67] = 120;
		words[68] = 120;

		words[80] = 0x007E; // ATA-1 through ATA-6
		words[82] = 0x4000; // NOP supported
		words[83] = 0x4000; // Word 83 valid
		words[84] = 0x4000;
		words[85] = 0x4000;
		words[86] = 0x0000;
		words[87] = 0x4000;

		return buf;
	}

	private abortCommand(err = ATA_ER_ABRT): void {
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

		switch (cmd) {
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
			case 0xEF: // SET FEATURES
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
		switch (reg) {
			case 0: return this.readDataByte();
			case 1: return this.errorReg;
			case 2: return this.sectorCountReg;
			case 3: return this.lbaLowReg;
			case 4: return this.lbaMidReg;
			case 5: return this.lbaHighReg;
			case 6: return this.driveHeadReg;
			case 7:
				this.irqPending = false;
				return this.selectedDrive() !== null ? this.statusReg : 0x00;
			default:
				return 0xFF;
		}
	}

	out8(port: number, value: number): void {
		const v = value & 0xFF;
		if (port === this.ctrlPort) {
			const prevSrst = (this.controlReg & 0x04) !== 0;
			const nextSrst = (v & 0x04) !== 0;
			this.controlReg = v;
			if (prevSrst && !nextSrst) {
				this.softwareReset();
			}
			return;
		}

		const reg = port - this.basePort;
		switch (reg) {
			case 0: this.writeDataByte(v); break;
			case 1: this.featuresReg = v; break;
			case 2: this.sectorCountReg = v; break;
			case 3: this.lbaLowReg = v; break;
			case 4: this.lbaMidReg = v; break;
			case 5: this.lbaHighReg = v; break;
			case 6:
				this.driveHeadReg = v;
				this.statusReg = this.selectedDrive() !== null ? (ATA_SR_DRDY | ATA_SR_DSC) : 0x00;
				break;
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
		} | null>;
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
