// Sparse disk image block devices (VMware streamOptimized/sparse VMDK and VirtualBox VDI)
// implementing IdeBlockDevice for vibeDOS without expanding multi-GiB images to raw disk.

import { IDE_SECTOR_SIZE, type DirtySectorEntry, type IdeBlockDevice } from './ide';

export interface ByteRangeReader {
	readonly sizeBytes: number;
	readRange(offset: number, length: number): Uint8Array;
}

export class SliceByteRangeReader implements ByteRangeReader {
	readonly sizeBytes: number;
	private readonly parent: ByteRangeReader;
	private readonly baseOffset: number;

	constructor(parent: ByteRangeReader, baseOffset: number, sizeBytes: number) {
		this.parent = parent;
		this.baseOffset = baseOffset;
		this.sizeBytes = sizeBytes;
	}

	readRange(offset: number, length: number): Uint8Array {
		if (offset < 0 || length <= 0 || offset >= this.sizeBytes) {
			return new Uint8Array(0);
		}
		const clamped = Math.min(length, this.sizeBytes - offset);
		return this.parent.readRange(this.baseOffset + offset, clamped);
	}
}

export interface OvaTarEntry {
	name: string;
	offset: number;
	size: number;
}

export function listOvaTarEntries(reader: ByteRangeReader): OvaTarEntry[] {
	const entries: OvaTarEntry[] = [];
	let pos = 0;
	while (pos + 512 <= reader.sizeBytes) {
		const hdr = reader.readRange(pos, 512);
		if (hdr.byteLength < 512) break;
		let allZero = true;
		for (let i = 0; i < 512; i++) {
			if (hdr[i] !== 0) {
				allZero = false;
				break;
			}
		}
		if (allZero) break;
		let nameEnd = 0;
		while (nameEnd < 100 && hdr[nameEnd] !== 0) nameEnd++;
		const name = new TextDecoder().decode(hdr.subarray(0, nameEnd));
		let sizeStr = '';
		for (let i = 124; i < 136; i++) {
			const c = hdr[i];
			if (c === 0 || c === 0x20) continue;
			sizeStr += String.fromCharCode(c);
		}
		const size = sizeStr.length > 0 ? parseInt(sizeStr, 8) : 0;
		const dataOffset = pos + 512;
		entries.push({ name, offset: dataOffset, size });
		const blocks = Math.ceil(size / 512);
		pos = dataOffset + blocks * 512;
	}
	return entries;
}

export interface VmdkHeaderInfo {
	version: number;
	flags: number;
	capacitySectors: number;
	grainSizeSectors: number;
	descriptorOffsetSectors: number;
	descriptorSizeSectors: number;
	numGtesPerGt: number;
	rgdOffsetSectors: number;
	gdOffsetSectors: number;
	overheadSectors: number;
	compressAlgorithm: number;
	compressedGrains: boolean;
	hasMarkers: boolean;
}

const VMDK_MAGIC = 0x564D444B; // "KDMV" little-endian
const VMDK_FLAG_COMPRESSED = 0x00010000;
const VMDK_FLAG_MARKERS = 0x00020000;

function readU16LE(buf: Uint8Array, off: number): number {
	return buf[off] | (buf[off + 1] << 8);
}

function readU32LE(buf: Uint8Array, off: number): number {
	return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

function readU64LE(buf: Uint8Array, off: number): bigint {
	const lo = BigInt(readU32LE(buf, off));
	const hi = BigInt(readU32LE(buf, off + 4));
	return lo | (hi << 32n);
}

export function parseVmdkSparseHeader(hdr: Uint8Array): VmdkHeaderInfo {
	if (hdr.byteLength < 512) {
		throw new Error('VMDK header is shorter than 512 bytes.');
	}
	const magic = readU32LE(hdr, 0);
	if (magic !== VMDK_MAGIC) {
		throw new Error(`Invalid VMDK magic 0x${magic.toString(16)} (expected 0x${VMDK_MAGIC.toString(16)}).`);
	}
	const version = readU32LE(hdr, 4);
	const flags = readU32LE(hdr, 8);
	const capacity = Number(readU64LE(hdr, 12));
	const grainSize = Number(readU64LE(hdr, 20));
	const descriptorOffset = Number(readU64LE(hdr, 28));
	const descriptorSize = Number(readU64LE(hdr, 36));
	const numGtesPerGt = readU32LE(hdr, 44);
	const rgdOffset = readU64LE(hdr, 48);
	const gdOffset = readU64LE(hdr, 56);
	const overhead = Number(readU64LE(hdr, 64));
	const compressAlgorithm = readU16LE(hdr, 77);

	return {
		version,
		flags,
		capacitySectors: capacity,
		grainSizeSectors: grainSize,
		descriptorOffsetSectors: descriptorOffset,
		descriptorSizeSectors: descriptorSize,
		numGtesPerGt,
		rgdOffsetSectors: rgdOffset === 0xFFFFFFFFFFFFFFFFn ? -1 : Number(rgdOffset),
		gdOffsetSectors: gdOffset === 0xFFFFFFFFFFFFFFFFn ? -1 : Number(gdOffset),
		overheadSectors: overhead,
		compressAlgorithm,
		compressedGrains: (flags & VMDK_FLAG_COMPRESSED) !== 0,
		hasMarkers: (flags & VMDK_FLAG_MARKERS) !== 0,
	};
}

export interface StreamVmdkOptions {
	inflateSync?: (compressed: Uint8Array) => Uint8Array;
	cacheMaxGrains?: number;
	readOnly?: boolean;
}

export class StreamVmdkBlockDevice implements IdeBlockDevice {
	readonly header: VmdkHeaderInfo;
	readonly sizeBytes: number;
	readonly readOnly: boolean;

	private readonly reader: ByteRangeReader;
	private readonly inflateSync?: (compressed: Uint8Array) => Uint8Array;
	private readonly grainBytes: number;
	private readonly grainDirectory: Uint32Array;
	private readonly gtCache = new Map<number, Uint32Array>();
	private readonly grainCache = new Map<number, Uint8Array>();
	private readonly cacheMaxGrains: number;
	private readonly cowOverlay = new Map<number, Uint8Array>();

	constructor(reader: ByteRangeReader, options?: StreamVmdkOptions) {
		this.reader = reader;
		this.inflateSync = options?.inflateSync;
		this.cacheMaxGrains = Math.max(16, options?.cacheMaxGrains ?? 256);
		this.readOnly = options?.readOnly ?? false;

		let header = parseVmdkSparseHeader(reader.readRange(0, 512));
		// streamOptimized VMDK stores gdOffset = -1 in the header and places the
		// real footer header at fileSize - 1024 (followed by a 512-byte EOS marker).
		if (header.gdOffsetSectors < 0) {
			if (reader.sizeBytes < 1024) {
				throw new Error('streamOptimized VMDK is too small to hold a footer.');
			}
			const footerBytes = reader.readRange(reader.sizeBytes - 1024, 512);
			header = parseVmdkSparseHeader(footerBytes);
		}
		if (header.gdOffsetSectors <= 0) {
			throw new Error('VMDK Grain Directory offset is missing.');
		}
		if (header.compressedGrains && !this.inflateSync) {
			throw new Error('Compressed VMDK requires an inflateSync function.');
		}
		this.header = header;
		this.sizeBytes = header.capacitySectors * IDE_SECTOR_SIZE;
		this.grainBytes = header.grainSizeSectors * IDE_SECTOR_SIZE;

		const sectorsPerGt = header.grainSizeSectors * header.numGtesPerGt;
		const numGdes = Math.ceil(header.capacitySectors / sectorsPerGt);
		const gdBytes = reader.readRange(header.gdOffsetSectors * IDE_SECTOR_SIZE, numGdes * 4);
		this.grainDirectory = new Uint32Array(numGdes);
		for (let i = 0; i < numGdes; i++) {
			this.grainDirectory[i] = readU32LE(gdBytes, i * 4);
		}
	}

	private getGrainTable(gdIndex: number): Uint32Array | null {
		const cached = this.gtCache.get(gdIndex);
		if (cached) return cached;
		const gtSector = this.grainDirectory[gdIndex];
		if (!gtSector) return null;
		const count = this.header.numGtesPerGt;
		const raw = this.reader.readRange(gtSector * IDE_SECTOR_SIZE, count * 4);
		const gt = new Uint32Array(count);
		for (let i = 0; i < count; i++) {
			gt[i] = readU32LE(raw, i * 4);
		}
		this.gtCache.set(gdIndex, gt);
		return gt;
	}

	private getGrain(grainIndex: number): Uint8Array | null {
		const cached = this.grainCache.get(grainIndex);
		if (cached) {
			this.grainCache.delete(grainIndex);
			this.grainCache.set(grainIndex, cached);
			return cached;
		}
		const gtIdx = Math.floor(grainIndex / this.header.numGtesPerGt);
		const gteIdx = grainIndex % this.header.numGtesPerGt;
		if (gtIdx < 0 || gtIdx >= this.grainDirectory.length) return null;
		const gt = this.getGrainTable(gtIdx);
		if (!gt) return null;
		const grainSector = gt[gteIdx];
		if (!grainSector) return null;

		const fileOff = grainSector * IDE_SECTOR_SIZE;
		let grain: Uint8Array;
		if (this.header.compressedGrains) {
			// Compressed streamOptimized grain starts with a 12-byte marker:
			// uint64 lba + uint32 compressedSize, followed by zlib-deflated bytes.
			const marker = this.reader.readRange(fileOff, 12);
			const compSize = readU32LE(marker, 8);
			const compBytes = this.reader.readRange(fileOff + 12, compSize);
			const inflated = this.inflateSync!(compBytes);
			if (inflated.byteLength === this.grainBytes) {
				grain = inflated;
			} else {
				grain = new Uint8Array(this.grainBytes);
				grain.set(inflated.subarray(0, Math.min(inflated.byteLength, this.grainBytes)));
			}
		} else {
			const raw = this.reader.readRange(fileOff, this.grainBytes);
			if (raw.byteLength === this.grainBytes) {
				grain = raw;
			} else {
				grain = new Uint8Array(this.grainBytes);
				grain.set(raw);
			}
		}

		this.grainCache.set(grainIndex, grain);
		while (this.grainCache.size > this.cacheMaxGrains) {
			const oldest = this.grainCache.keys().next().value;
			if (oldest === undefined) break;
			this.grainCache.delete(oldest);
		}
		return grain;
	}

	readSectorsInto(lba: number, count: number, dest: Uint8Array, destOffset = 0): boolean {
		if (count <= 0) return true;
		const totalBytes = count * IDE_SECTOR_SIZE;
		if (destOffset < 0 || destOffset + totalBytes > dest.byteLength) return false;

		const grainSectors = this.header.grainSizeSectors;
		for (let i = 0; i < count; i++) {
			const curLba = lba + i;
			const dstOff = destOffset + i * IDE_SECTOR_SIZE;
			const cow = this.cowOverlay.get(curLba);
			if (cow) {
				dest.set(cow, dstOff);
				continue;
			}
			if (curLba < 0 || curLba >= this.header.capacitySectors) {
				dest.fill(0, dstOff, dstOff + IDE_SECTOR_SIZE);
				continue;
			}
			const grainIndex = Math.floor(curLba / grainSectors);
			const sectorInGrain = curLba % grainSectors;
			const grain = this.getGrain(grainIndex);
			if (!grain) {
				dest.fill(0, dstOff, dstOff + IDE_SECTOR_SIZE);
			} else {
				const srcOff = sectorInGrain * IDE_SECTOR_SIZE;
				dest.set(grain.subarray(srcOff, srcOff + IDE_SECTOR_SIZE), dstOff);
			}
		}
		return true;
	}

	readSectors(lba: number, count: number): Uint8Array {
		const out = new Uint8Array(Math.max(0, count) * IDE_SECTOR_SIZE);
		if (count <= 0) return out;
		this.readSectorsInto(lba, count, out, 0);
		return out;
	}

	writeSectors(lba: number, data: Uint8Array): void {
		if (this.readOnly) return;
		const count = Math.floor(data.byteLength / IDE_SECTOR_SIZE);
		for (let i = 0; i < count; i++) {
			const curLba = lba + i;
			if (curLba < 0 || curLba >= this.header.capacitySectors) continue;
			const sector = new Uint8Array(IDE_SECTOR_SIZE);
			sector.set(data.subarray(i * IDE_SECTOR_SIZE, (i + 1) * IDE_SECTOR_SIZE));
			this.cowOverlay.set(curLba, sector);
		}
	}

	exportDirtySectors(): DirtySectorEntry[] {
		const lbas = Array.from(this.cowOverlay.keys()).sort((a, b) => a - b);
		return lbas.map((lba) => ({
			lba,
			data: this.cowOverlay.get(lba)!.slice(),
		}));
	}

	importDirtySectors(sectors: ReadonlyArray<DirtySectorEntry>): void {
		this.cowOverlay.clear();
		for (const entry of sectors) {
			const sector = new Uint8Array(IDE_SECTOR_SIZE);
			sector.set(entry.data.subarray(0, Math.min(entry.data.byteLength, IDE_SECTOR_SIZE)));
			this.cowOverlay.set(entry.lba, sector);
		}
	}

	clearDirtySectors(): void {
		this.cowOverlay.clear();
	}
}

const VDI_SIGNATURE = 0xBEDA107F;
const VDI_BLOCK_FREE = 0xFFFFFFFF;
const VDI_BLOCK_ZERO = 0xFFFFFFFE;

export interface VdiHeaderInfo {
	versionMajor: number;
	versionMinor: number;
	imageType: number;
	offsetBlocks: number;
	offsetData: number;
	diskSizeBytes: number;
	blockSizeBytes: number;
	blocksInHdd: number;
	blocksAllocated: number;
}

export function parseVdiHeader(hdr: Uint8Array): VdiHeaderInfo {
	if (hdr.byteLength < 0x1A0) {
		throw new Error('VDI header is shorter than 416 bytes.');
	}
	const sig = readU32LE(hdr, 0x40);
	if (sig !== VDI_SIGNATURE) {
		throw new Error(`Invalid VDI signature 0x${sig.toString(16)} (expected 0x${VDI_SIGNATURE.toString(16)}).`);
	}
	const versionMinor = readU16LE(hdr, 0x44);
	const versionMajor = readU16LE(hdr, 0x46);
	const imageType = readU32LE(hdr, 0x4C);
	const offsetBlocks = readU32LE(hdr, 0x154);
	const offsetData = readU32LE(hdr, 0x158);
	const diskSizeBytes = Number(readU64LE(hdr, 0x170));
	const blockSizeBytes = readU32LE(hdr, 0x178);
	const blocksInHdd = readU32LE(hdr, 0x180);
	const blocksAllocated = readU32LE(hdr, 0x184);
	return {
		versionMajor,
		versionMinor,
		imageType,
		offsetBlocks,
		offsetData,
		diskSizeBytes,
		blockSizeBytes,
		blocksInHdd,
		blocksAllocated,
	};
}

export class VdiBlockDevice implements IdeBlockDevice {
	readonly header: VdiHeaderInfo;
	readonly sizeBytes: number;
	readonly readOnly: boolean;

	private readonly reader: ByteRangeReader;
	private readonly blockMap: Uint32Array;
	private readonly cowOverlay = new Map<number, Uint8Array>();

	constructor(reader: ByteRangeReader, readOnly = false) {
		this.reader = reader;
		this.readOnly = readOnly;
		this.header = parseVdiHeader(reader.readRange(0, 512));
		this.sizeBytes = this.header.diskSizeBytes;
		const bamBytes = reader.readRange(this.header.offsetBlocks, this.header.blocksInHdd * 4);
		this.blockMap = new Uint32Array(this.header.blocksInHdd);
		for (let i = 0; i < this.header.blocksInHdd; i++) {
			this.blockMap[i] = readU32LE(bamBytes, i * 4);
		}
	}

	readSectorsInto(lba: number, count: number, dest: Uint8Array, destOffset = 0): boolean {
		if (count <= 0) return true;
		const totalBytes = count * IDE_SECTOR_SIZE;
		if (destOffset < 0 || destOffset + totalBytes > dest.byteLength) return false;
		const totalSectors = Math.floor(this.sizeBytes / IDE_SECTOR_SIZE);
		const blockSize = this.header.blockSizeBytes;

		for (let i = 0; i < count; i++) {
			const curLba = lba + i;
			const dstOff = destOffset + i * IDE_SECTOR_SIZE;
			const cow = this.cowOverlay.get(curLba);
			if (cow) {
				dest.set(cow, dstOff);
				continue;
			}
			if (curLba < 0 || curLba >= totalSectors) {
				dest.fill(0, dstOff, dstOff + IDE_SECTOR_SIZE);
				continue;
			}
			const byteOff = curLba * IDE_SECTOR_SIZE;
			const blockIdx = Math.floor(byteOff / blockSize);
			const offInBlock = byteOff % blockSize;
			const physBlock = this.blockMap[blockIdx];
			if (physBlock === undefined || physBlock === VDI_BLOCK_FREE || physBlock === VDI_BLOCK_ZERO) {
				dest.fill(0, dstOff, dstOff + IDE_SECTOR_SIZE);
			} else {
				const fileOff = this.header.offsetData + physBlock * blockSize + offInBlock;
				const raw = this.reader.readRange(fileOff, IDE_SECTOR_SIZE);
				dest.set(raw, dstOff);
				if (raw.byteLength < IDE_SECTOR_SIZE) {
					dest.fill(0, dstOff + raw.byteLength, dstOff + IDE_SECTOR_SIZE);
				}
			}
		}
		return true;
	}

	readSectors(lba: number, count: number): Uint8Array {
		const out = new Uint8Array(Math.max(0, count) * IDE_SECTOR_SIZE);
		if (count <= 0) return out;
		this.readSectorsInto(lba, count, out, 0);
		return out;
	}

	writeSectors(lba: number, data: Uint8Array): void {
		if (this.readOnly) return;
		const totalSectors = Math.floor(this.sizeBytes / IDE_SECTOR_SIZE);
		const count = Math.floor(data.byteLength / IDE_SECTOR_SIZE);
		for (let i = 0; i < count; i++) {
			const curLba = lba + i;
			if (curLba < 0 || curLba >= totalSectors) continue;
			const sector = new Uint8Array(IDE_SECTOR_SIZE);
			sector.set(data.subarray(i * IDE_SECTOR_SIZE, (i + 1) * IDE_SECTOR_SIZE));
			this.cowOverlay.set(curLba, sector);
		}
	}

	exportDirtySectors(): DirtySectorEntry[] {
		const lbas = Array.from(this.cowOverlay.keys()).sort((a, b) => a - b);
		return lbas.map((lba) => ({
			lba,
			data: this.cowOverlay.get(lba)!.slice(),
		}));
	}

	importDirtySectors(sectors: ReadonlyArray<DirtySectorEntry>): void {
		this.cowOverlay.clear();
		for (const entry of sectors) {
			const sector = new Uint8Array(IDE_SECTOR_SIZE);
			sector.set(entry.data.subarray(0, Math.min(entry.data.byteLength, IDE_SECTOR_SIZE)));
			this.cowOverlay.set(entry.lba, sector);
		}
	}

	clearDirtySectors(): void {
		this.cowOverlay.clear();
	}
}
