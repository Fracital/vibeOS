// Pure TypeScript MBR (legacy + EBR extended chain) and GPT (protective MBR +
// CRC32-verified header and partition entry array) parser.
import type { BlockDevice } from './blockDevice';

export interface PartitionEntry {
	index: number;
	scheme: 'mbr' | 'gpt';
	name: string;
	typeCode?: number;
	typeGuid?: string;
	uniqueGuid?: string;
	startLba: number;
	sectorCount: number;
	offsetBytes: number;
	sizeBytes: number;
	bootable: boolean;
}

export interface PartitionTableResult {
	scheme: 'gpt' | 'mbr' | 'none';
	sectorSize: number;
	diskGuid?: string;
	partitions: PartitionEntry[];
}

// Standard IEEE 802.3 CRC32 table for GPT header and partition entry verification.
const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let j = 0; j < 8; j++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

export const crc32 = (data: Uint8Array): number => {
	let crc = 0xffffffff;
	for (let i = 0; i < data.length; i++) {
		crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
};

const hexByte = (b: number): string => b.toString(16).padStart(2, '0');

export const formatMixedEndianGuid = (bytes: Uint8Array, offset = 0): string => {
	const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 16);
	const d1 = view.getUint32(0, true).toString(16).padStart(8, '0');
	const d2 = view.getUint16(4, true).toString(16).padStart(4, '0');
	const d3 = view.getUint16(6, true).toString(16).padStart(4, '0');
	const d4 = hexByte(bytes[offset + 8]) + hexByte(bytes[offset + 9]);
	let d5 = '';
	for (let i = 10; i < 16; i++) d5 += hexByte(bytes[offset + i]);
	return `${d1}-${d2}-${d3}-${d4}-${d5}`.toUpperCase();
};

const isZeroGuid = (bytes: Uint8Array, offset: number): boolean => {
	for (let i = 0; i < 16; i++) {
		if (bytes[offset + i] !== 0) return false;
	}
	return true;
};

const decodeUtf16LeNullTerm = (bytes: Uint8Array, offset: number, maxBytes: number): string => {
	const view = new DataView(bytes.buffer, bytes.byteOffset + offset, maxBytes);
	let out = '';
	for (let i = 0; i + 2 <= maxBytes; i += 2) {
		const ch = view.getUint16(i, true);
		if (ch === 0) break;
		out += String.fromCharCode(ch);
	}
	return out;
};

const readUint64Le = (view: DataView, offset: number): number => {
	const lo = view.getUint32(offset, true);
	const hi = view.getUint32(offset + 4, true);
	return hi * 0x100000000 + lo;
};

const isExtendedMbrType = (typeCode: number): boolean =>
	typeCode === 0x05 || typeCode === 0x0f || typeCode === 0x85;

export const parseGpt = async (dev: BlockDevice): Promise<PartitionTableResult | null> => {
	const sectorSize = dev.sectorSize || 512;
	if (dev.size < sectorSize * 3) return null;
	const hdrBytes = await dev.read(sectorSize, sectorSize);
	if (hdrBytes.length < 92) return null;
	// Check "EFI PART" signature at LBA 1.
	if (
		hdrBytes[0] !== 0x45 ||
		hdrBytes[1] !== 0x46 ||
		hdrBytes[2] !== 0x49 ||
		hdrBytes[3] !== 0x20 ||
		hdrBytes[4] !== 0x50 ||
		hdrBytes[5] !== 0x41 ||
		hdrBytes[6] !== 0x52 ||
		hdrBytes[7] !== 0x54
	) {
		return null;
	}
	const view = new DataView(hdrBytes.buffer, hdrBytes.byteOffset, hdrBytes.byteLength);
	const headerSize = view.getUint32(12, true);
	if (headerSize < 92 || headerSize > hdrBytes.length) return null;
	const expectedHdrCrc = view.getUint32(16, true);
	const hdrCopy = hdrBytes.slice(0, headerSize);
	hdrCopy[16] = 0;
	hdrCopy[17] = 0;
	hdrCopy[18] = 0;
	hdrCopy[19] = 0;
	if (crc32(hdrCopy) !== expectedHdrCrc) return null;

	const diskGuid = formatMixedEndianGuid(hdrBytes, 56);
	const entriesLba = readUint64Le(view, 72);
	const numEntries = view.getUint32(80, true);
	const entrySize = view.getUint32(84, true);
	const expectedEntriesCrc = view.getUint32(88, true);
	if (entrySize < 128 || numEntries > 1024) return null;

	const tableBytes = await dev.read(entriesLba * sectorSize, numEntries * entrySize);
	if (tableBytes.length < numEntries * entrySize) return null;
	if (crc32(tableBytes) !== expectedEntriesCrc) return null;

	const partitions: PartitionEntry[] = [];
	for (let i = 0; i < numEntries; i++) {
		const off = i * entrySize;
		if (isZeroGuid(tableBytes, off)) continue;
		const eView = new DataView(tableBytes.buffer, tableBytes.byteOffset + off, entrySize);
		const firstLba = readUint64Le(eView, 32);
		const lastLba = readUint64Le(eView, 40);
		if (lastLba < firstLba) continue;
		const sectorCount = lastLba - firstLba + 1;
		const attrsLo = eView.getUint32(48, true);
		const name = decodeUtf16LeNullTerm(tableBytes, off + 56, Math.min(72, entrySize - 56));
		partitions.push({
			index: partitions.length + 1,
			scheme: 'gpt',
			name: name || `Partition ${partitions.length + 1}`,
			typeGuid: formatMixedEndianGuid(tableBytes, off),
			uniqueGuid: formatMixedEndianGuid(tableBytes, off + 16),
			startLba: firstLba,
			sectorCount,
			offsetBytes: firstLba * sectorSize,
			sizeBytes: sectorCount * sectorSize,
			bootable: (attrsLo & 0x04) !== 0,
		});
	}

	return { scheme: 'gpt', sectorSize, diskGuid, partitions };
};

export const parseMbr = async (dev: BlockDevice): Promise<PartitionTableResult | null> => {
	const sectorSize = dev.sectorSize || 512;
	if (dev.size < 512) return null;
	const mbr = await dev.read(0, 512);
	if (mbr.length < 512 || mbr[510] !== 0x55 || mbr[511] !== 0xaa) return null;

	const view = new DataView(mbr.buffer, mbr.byteOffset, 512);
	const partitions: PartitionEntry[] = [];
	const extendedStarts: { baseLba: number; sectorCount: number }[] = [];

	for (let i = 0; i < 4; i++) {
		const off = 446 + i * 16;
		const status = mbr[off];
		const typeCode = mbr[off + 4];
		const startLba = view.getUint32(off + 8, true);
		const sectorCount = view.getUint32(off + 12, true);
		if (typeCode === 0 || sectorCount === 0) continue;
		if (status !== 0x00 && status !== 0x80) return null;
		// Sanity-check partition bounds against device size to avoid mistaking a
		// raw FAT/NTFS VBR boot sector (which also ends in 0x55AA) for an MBR.
		if ((startLba + sectorCount) * sectorSize > dev.size) return null;
		if (isExtendedMbrType(typeCode)) {
			extendedStarts.push({ baseLba: startLba, sectorCount });
			continue;
		}
		partitions.push({
			index: partitions.length + 1,
			scheme: 'mbr',
			name: `Partition ${partitions.length + 1}`,
			typeCode,
			startLba,
			sectorCount,
			offsetBytes: startLba * sectorSize,
			sizeBytes: sectorCount * sectorSize,
			bootable: status === 0x80,
		});
	}

	// Walk EBR chain for logical partitions inside extended partitions.
	for (const ext of extendedStarts) {
		let curLba = ext.baseLba;
		const visited = new Set<number>();
		while (curLba > 0 && !visited.has(curLba) && visited.size < 64) {
			visited.add(curLba);
			const ebr = await dev.read(curLba * sectorSize, 512);
			if (ebr.length < 512 || ebr[510] !== 0x55 || ebr[511] !== 0xaa) break;
			const eView = new DataView(ebr.buffer, ebr.byteOffset, 512);
			const logicalType = ebr[446 + 4];
			const relStart = eView.getUint32(446 + 8, true);
			const logicalSectors = eView.getUint32(446 + 12, true);
			if (logicalType !== 0 && logicalSectors > 0) {
				const absStart = curLba + relStart;
				if ((absStart + logicalSectors) * sectorSize <= dev.size) {
					partitions.push({
						index: partitions.length + 1,
						scheme: 'mbr',
						name: `Logical ${partitions.length + 1}`,
						typeCode: logicalType,
						startLba: absStart,
						sectorCount: logicalSectors,
						offsetBytes: absStart * sectorSize,
						sizeBytes: logicalSectors * sectorSize,
						bootable: ebr[446] === 0x80,
					});
				}
			}
			const nextType = ebr[462 + 4];
			const nextRel = eView.getUint32(462 + 8, true);
			if (isExtendedMbrType(nextType) && nextRel > 0) {
				curLba = ext.baseLba + nextRel;
			} else {
				break;
			}
		}
	}

	if (partitions.length === 0) return null;
	return { scheme: 'mbr', sectorSize, partitions };
};

export const parsePartitionTable = async (dev: BlockDevice): Promise<PartitionTableResult> => {
	const gpt = await parseGpt(dev);
	if (gpt) return gpt;
	const mbr = await parseMbr(dev);
	if (mbr) return mbr;
	return { scheme: 'none', sectorSize: dev.sectorSize || 512, partitions: [] };
};
