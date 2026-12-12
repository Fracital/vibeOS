// Pure TypeScript NTFS filesystem reader.
// Parses BPB, $MFT records with USA update sequence fixup, resident and
// non-resident data runs, $INDEX_ROOT + $INDEX_ALLOCATION directories, and UTF-16LE $FILE_NAMEs.
import {
	diskErrno,
	normalizeDiskPath,
	type BlockDevice,
	type DiskFilesystem,
	type DiskStat,
	type DiskStatfs,
} from './blockDevice';

const NTFS_ATTR_STANDARD_INFO = 0x10;
const NTFS_ATTR_FILE_NAME = 0x30;
const NTFS_ATTR_VOLUME_NAME = 0x60;
const NTFS_ATTR_DATA = 0x80;
const NTFS_ATTR_INDEX_ROOT = 0x90;
const NTFS_ATTR_INDEX_ALLOCATION = 0xa0;
const NTFS_ATTR_END = 0xffffffff;

const NTFS_MFT_ROOT_DIR = 5;
const NTFS_MFT_VOLUME = 3;

interface DataRun {
	lengthClusters: number;
	lcn: number | null; // null = sparse run
}

interface NtfsAttribute {
	type: number;
	name: string;
	nonResident: boolean;
	residentData?: Uint8Array;
	dataSize: number;
	runs?: DataRun[];
}

interface NtfsMftRecord {
	recordNumber: number;
	flags: number;
	isInUse: boolean;
	isDirectory: boolean;
	attributes: NtfsAttribute[];
}

interface NtfsDirEntry {
	mftRecord: number;
	name: string;
	namespace: number;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
}

const decodeUtf16Le = (bytes: Uint8Array, offset: number, byteLen: number): string => {
	const view = new DataView(bytes.buffer, bytes.byteOffset + offset, byteLen);
	let out = '';
	for (let i = 0; i + 2 <= byteLen; i += 2) {
		out += String.fromCharCode(view.getUint16(i, true));
	}
	return out;
};

const readUint64Le = (view: DataView, offset: number): number => {
	const lo = view.getUint32(offset, true);
	const hi = view.getUint32(offset + 4, true);
	return hi * 0x100000000 + lo;
};

// Windows FILETIME (100ns ticks since 1601-01-01) -> Unix epoch milliseconds.
const filetimeToMs = (ticks: number): number => {
	if (ticks <= 0) return 0;
	const ms = Math.floor(ticks / 10000) - 11644473600000;
	return ms > 0 ? ms : 0;
};

// Apply NTFS Update Sequence Array (USA) fixup to FILE or INDX records.
const applyUsaFixup = (record: Uint8Array, usaOffset: number, usaCount: number): Uint8Array => {
	const out = record.slice();
	if (usaCount < 2 || usaOffset + usaCount * 2 > out.length) return out;
	const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
	const usn = view.getUint16(usaOffset, true);
	for (let i = 1; i < usaCount; i++) {
		const sectorEnd = i * 512 - 2;
		if (sectorEnd + 2 > out.length) break;
		const existing = view.getUint16(sectorEnd, true);
		if (existing !== usn) continue;
		const orig = view.getUint16(usaOffset + i * 2, true);
		view.setUint16(sectorEnd, orig, true);
	}
	return out;
};

const decodeDataRuns = (bytes: Uint8Array): DataRun[] => {
	const runs: DataRun[] = [];
	let off = 0;
	let currentLcn = 0;
	while (off < bytes.length) {
		const header = bytes[off++];
		if (header === 0) break;
		const lenBytes = header & 0x0f;
		const offBytes = (header >>> 4) & 0x0f;
		if (off + lenBytes + offBytes > bytes.length) break;

		let lengthClusters = 0;
		for (let i = 0; i < lenBytes; i++) {
			lengthClusters += bytes[off + i] * Math.pow(256, i);
		}
		off += lenBytes;

		if (offBytes === 0) {
			runs.push({ lengthClusters, lcn: null });
			continue;
		}
		let delta = 0;
		for (let i = 0; i < offBytes; i++) {
			delta += bytes[off + i] * Math.pow(256, i);
		}
		// Sign-extend if MSB of the last byte is set.
		if ((bytes[off + offBytes - 1] & 0x80) !== 0) {
			delta -= Math.pow(256, offBytes);
		}
		off += offBytes;
		currentLcn += delta;
		runs.push({ lengthClusters, lcn: currentLcn });
	}
	return runs;
};

const parseAttributes = (record: Uint8Array, firstAttrOffset: number): NtfsAttribute[] => {
	const attrs: NtfsAttribute[] = [];
	let off = firstAttrOffset;
	while (off + 16 <= record.length) {
		const view = new DataView(record.buffer, record.byteOffset + off, record.length - off);
		const type = view.getUint32(0, true);
		if (type === NTFS_ATTR_END || type === 0) break;
		const attrLen = view.getUint32(4, true);
		if (attrLen < 16 || off + attrLen > record.length) break;
		const nonResident = record[off + 8] !== 0;
		const nameLen = record[off + 9];
		const nameOffset = view.getUint16(10, true);
		const name =
			nameLen > 0 && nameOffset + nameLen * 2 <= attrLen
				? decodeUtf16Le(record, off + nameOffset, nameLen * 2)
				: '';

		if (!nonResident) {
			const valLen = view.getUint32(16, true);
			const valOff = view.getUint16(20, true);
			const data =
				valOff + valLen <= attrLen
					? record.subarray(off + valOff, off + valOff + valLen)
					: new Uint8Array(0);
			attrs.push({ type, name, nonResident: false, residentData: data, dataSize: valLen });
		} else if (attrLen >= 64) {
			const runsOff = view.getUint16(32, true);
			const realSize = readUint64Le(view, 48);
			const runs = runsOff < attrLen ? decodeDataRuns(record.subarray(off + runsOff, off + attrLen)) : [];
			attrs.push({ type, name, nonResident: true, dataSize: realSize, runs });
		}
		off += attrLen;
	}
	return attrs;
};

export const probeNtfs = async (dev: BlockDevice): Promise<boolean> => {
	if (dev.size < 512) return false;
	const bpb = await dev.read(0, 512);
	if (bpb.length < 512) return false;
	// "NTFS    " at offset 3..10
	return (
		bpb[3] === 0x4e &&
		bpb[4] === 0x54 &&
		bpb[5] === 0x46 &&
		bpb[6] === 0x53 &&
		bpb[7] === 0x20 &&
		bpb[8] === 0x20 &&
		bpb[9] === 0x20 &&
		bpb[10] === 0x20
	);
};

export class NtfsFilesystem implements DiskFilesystem {
	readonly fsType = 'ntfs' as const;
	readonly label: string;
	private dev: BlockDevice;
	private bytesPerSector: number;
	private bytesPerCluster: number;
	private mftRecordSize: number;
	private mftOffset: number;
	private totalSectors: number;
	// $MFT's own data runs: a grown MFT is fragmented, and record N is not always at
	// mftOffset + N * mftRecordSize once the first run is full
	private mftRuns: DataRun[] | null = null;
	// a folder like System32 lists from one directory read instead of one per child, and
	// repeated lookups under the same folder stop re-reading its index from the disk
	private readonly recordCache = new Map<number, NtfsMftRecord>();
	private readonly dirCache = new Map<number, NtfsDirEntry[]>();
	private readonly pathCache = new Map<string, number>();

	private constructor(
		dev: BlockDevice,
		label: string,
		params: {
			bytesPerSector: number;
			bytesPerCluster: number;
			mftRecordSize: number;
			mftOffset: number;
			totalSectors: number;
		}
	) {
		this.dev = dev;
		this.label = label;
		this.bytesPerSector = params.bytesPerSector;
		this.bytesPerCluster = params.bytesPerCluster;
		this.mftRecordSize = params.mftRecordSize;
		this.mftOffset = params.mftOffset;
		this.totalSectors = params.totalSectors;
	}

	static async open(dev: BlockDevice): Promise<NtfsFilesystem> {
		if (!(await probeNtfs(dev))) throw new Error('Not a valid NTFS filesystem');
		const bpb = await dev.read(0, 512);
		const view = new DataView(bpb.buffer, bpb.byteOffset, 512);
		const bytesPerSector = view.getUint16(11, true) || 512;
		const sectorsPerCluster = bpb[13] || 8;
		const bytesPerCluster = bytesPerSector * sectorsPerCluster;
		const totalSectors = readUint64Le(view, 40);
		const mftCluster = readUint64Le(view, 48);
		const rawRecSize = view.getInt8(64);
		const mftRecordSize = rawRecSize < 0 ? 1 << -rawRecSize : rawRecSize * bytesPerCluster;

		const fs = new NtfsFilesystem(dev, 'NTFS Volume', {
			bytesPerSector,
			bytesPerCluster,
			mftRecordSize: mftRecordSize || 1024,
			mftOffset: mftCluster * bytesPerCluster,
			totalSectors,
		});

		try {
			const mft = await fs.readMftRecord(0);
			const data = mft.attributes.find((a) => a.type === NTFS_ATTR_DATA && a.name === '' && a.nonResident);
			if (data?.runs && data.runs.length > 1) fs.mftRuns = data.runs;
		} catch {
			// keep the contiguous layout
		}
		fs.recordCache.clear();
		try {
			const vol = await fs.readMftRecord(NTFS_MFT_VOLUME);
			const volName = vol.attributes.find((a) => a.type === NTFS_ATTR_VOLUME_NAME && !a.nonResident);
			if (volName?.residentData && volName.residentData.length > 0) {
				const decoded = decodeUtf16Le(volName.residentData, 0, volName.residentData.length).trim();
				if (decoded) (fs as { label: string }).label = decoded;
			}
		} catch {
			// volume label record is optional on minimal images
		}
		return fs;
	}

	invalidateCache(): void {
		this.recordCache.clear();
		this.dirCache.clear();
		this.pathCache.clear();
	}

	private mftRecordOffset(recordNumber: number): number {
		const byteOff = recordNumber * this.mftRecordSize;
		if (!this.mftRuns) return this.mftOffset + byteOff;
		let vcnBytes = 0;
		for (const run of this.mftRuns) {
			const runBytes = run.lengthClusters * this.bytesPerCluster;
			if (byteOff < vcnBytes + runBytes) {
				if (run.lcn === null) break;
				return run.lcn * this.bytesPerCluster + (byteOff - vcnBytes);
			}
			vcnBytes += runBytes;
		}
		return this.mftOffset + byteOff;
	}

	private async readMftRecord(recordNumber: number): Promise<NtfsMftRecord> {
		const cached = this.recordCache.get(recordNumber);
		if (cached) return cached;
		const record = await this.readMftRecordUncached(recordNumber);
		if (this.recordCache.size >= 4096) {
			const oldest = this.recordCache.keys().next().value;
			if (oldest !== undefined) this.recordCache.delete(oldest);
		}
		this.recordCache.set(recordNumber, record);
		return record;
	}

	private async readMftRecordUncached(recordNumber: number): Promise<NtfsMftRecord> {
		const raw = await this.dev.read(this.mftRecordOffset(recordNumber), this.mftRecordSize);
		if (raw.length < 48) throw new Error('truncated NTFS MFT record ' + recordNumber);
		// Check "FILE" signature.
		if (raw[0] !== 0x46 || raw[1] !== 0x49 || raw[2] !== 0x4c || raw[3] !== 0x45) {
			throw new Error('invalid NTFS MFT record signature at ' + recordNumber);
		}
		const rawView = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
		const usaOffset = rawView.getUint16(4, true);
		const usaCount = rawView.getUint16(6, true);
		const fixed = applyUsaFixup(raw, usaOffset, usaCount);
		const view = new DataView(fixed.buffer, fixed.byteOffset, fixed.byteLength);
		const firstAttrOffset = view.getUint16(20, true);
		const flags = view.getUint16(22, true);
		return {
			recordNumber,
			flags,
			isInUse: (flags & 0x01) !== 0,
			isDirectory: (flags & 0x02) !== 0,
			attributes: parseAttributes(fixed, firstAttrOffset),
		};
	}

	// bytes [offset, offset + length) of an attribute's value, reading only the clusters
	// that hold them: a PE icon lookup reads the header and resource section, not the file
	private async readAttributeRange(attr: NtfsAttribute, offset: number, length: number): Promise<Uint8Array> {
		const start = Math.max(0, Math.min(offset, attr.dataSize));
		const end = Math.max(start, Math.min(attr.dataSize, offset + Math.max(0, length)));
		if (!attr.nonResident) return (attr.residentData ?? new Uint8Array(0)).slice(start, end);
		const out = new Uint8Array(end - start);
		const reads: Promise<void>[] = [];
		let runStart = 0;
		for (const run of attr.runs ?? []) {
			const runBytes = run.lengthClusters * this.bytesPerCluster;
			const runEnd = runStart + runBytes;
			if (runEnd > start && runStart < end && run.lcn !== null) {
				const from = Math.max(start, runStart);
				const to = Math.min(end, runEnd);
				const diskOff = run.lcn * this.bytesPerCluster + (from - runStart);
				reads.push(
					this.dev.read(diskOff, to - from).then((data) => {
						out.set(data.subarray(0, to - from), from - start);
					}),
				);
			}
			runStart = runEnd;
			if (runStart >= end) break;
		}
		await Promise.all(reads);
		return out;
	}

	// every run is read at once: a large directory index or file spans many runs, and the
	// device behind them (extent packs, live RPC) serves parallel reads
	private async readAttributeData(attr: NtfsAttribute): Promise<Uint8Array> {
		return this.readAttributeRange(attr, 0, attr.dataSize);
	}

	private parseIndexEntries(buf: Uint8Array, startOffset: number, out: Map<number, NtfsDirEntry>): void {
		let off = startOffset;
		while (off + 16 <= buf.length) {
			const view = new DataView(buf.buffer, buf.byteOffset + off, buf.length - off);
			const mftRefLo = view.getUint32(0, true);
			const mftRefHi = view.getUint16(4, true);
			const mftRecord = mftRefHi * 0x100000000 + mftRefLo;
			const entryLen = view.getUint16(8, true);
			const keyLen = view.getUint16(10, true);
			const flags = view.getUint32(12, true);
			if (entryLen < 16 || off + entryLen > buf.length) break;
			if ((flags & 0x02) !== 0) break; // last index entry
			if (keyLen >= 66 && off + 16 + keyLen <= buf.length) {
				const fnOff = off + 16;
				const fnView = new DataView(buf.buffer, buf.byteOffset + fnOff, keyLen);
				const mtimeMs = filetimeToMs(readUint64Le(fnView, 16));
				const realSize = readUint64Le(fnView, 48);
				const fileFlags = fnView.getUint32(56, true);
				const nameLen = buf[fnOff + 64];
				const namespace = buf[fnOff + 65];
				if (fnOff + 66 + nameLen * 2 <= buf.length) {
					const name = decodeUtf16Le(buf, fnOff + 66, nameLen * 2);
					if (name && name !== '.' && !name.startsWith('$')) {
						const prev = out.get(mftRecord);
						// Prefer Win32/POSIX (0, 1, 3) over DOS 8.3 (2) names.
						if (!prev || (prev.namespace === 2 && namespace !== 2)) {
							out.set(mftRecord, {
								mftRecord,
								name,
								namespace,
								isDirectory: (fileFlags & 0x10000000) !== 0,
								size: realSize,
								mtimeMs,
							});
						}
					}
				}
			}
			off += entryLen;
		}
	}

	private async readDirectory(record: NtfsMftRecord): Promise<NtfsDirEntry[]> {
		const cached = this.dirCache.get(record.recordNumber);
		if (cached) return cached;
		const entries = await this.readDirectoryUncached(record);
		if (this.dirCache.size >= 256) {
			const oldest = this.dirCache.keys().next().value;
			if (oldest !== undefined) this.dirCache.delete(oldest);
		}
		this.dirCache.set(record.recordNumber, entries);
		return entries;
	}

	private async readDirectoryUncached(record: NtfsMftRecord): Promise<NtfsDirEntry[]> {
		const map = new Map<number, NtfsDirEntry>();
		const indexRoot = record.attributes.find((a) => a.type === NTFS_ATTR_INDEX_ROOT && !a.nonResident);
		if (indexRoot?.residentData && indexRoot.residentData.length >= 32) {
			const ir = indexRoot.residentData;
			const irView = new DataView(ir.buffer, ir.byteOffset, ir.byteLength);
			const firstEntryOff = 16 + irView.getUint32(16, true);
			this.parseIndexEntries(ir, firstEntryOff, map);
		}
		const indexAlloc = record.attributes.find((a) => a.type === NTFS_ATTR_INDEX_ALLOCATION);
		if (indexAlloc) {
			const rawAlloc = await this.readAttributeData(indexAlloc);
			const blockSize = 4096;
			for (let off = 0; off + blockSize <= rawAlloc.length; off += blockSize) {
				const block = rawAlloc.subarray(off, off + blockSize);
				if (block[0] !== 0x49 || block[1] !== 0x4e || block[2] !== 0x44 || block[3] !== 0x58) continue;
				const bView = new DataView(block.buffer, block.byteOffset, block.byteLength);
				const fixed = applyUsaFixup(block, bView.getUint16(4, true), bView.getUint16(6, true));
				const fView = new DataView(fixed.buffer, fixed.byteOffset, fixed.byteLength);
				const firstEntryOff = 24 + fView.getUint32(24, true);
				this.parseIndexEntries(fixed, firstEntryOff, map);
			}
		}
		return [...map.values()];
	}

	private async resolveRecord(path: string): Promise<NtfsMftRecord> {
		const norm = normalizeDiskPath(path);
		const key = norm.toLowerCase();
		const known = this.pathCache.get(key);
		if (known !== undefined) return this.readMftRecord(known);
		let current = await this.readMftRecord(NTFS_MFT_ROOT_DIR);
		if (norm === '/') return current;
		let walked = '';
		for (const part of norm.split('/').filter(Boolean)) {
			walked += '/' + part.toLowerCase();
			const hit = this.pathCache.get(walked);
			if (hit !== undefined) {
				current = await this.readMftRecord(hit);
				continue;
			}
			if (!current.isDirectory) throw diskErrno('ENOTDIR', norm);
			const entries = await this.readDirectory(current);
			const needle = part.toLowerCase();
			const match = entries.find((e) => e.name.toLowerCase() === needle);
			if (!match) throw diskErrno('ENOENT', norm);
			current = await this.readMftRecord(match.mftRecord);
			if (this.pathCache.size >= 8192) this.pathCache.clear();
			this.pathCache.set(walked, match.mftRecord);
		}
		return current;
	}

	// a directory listing with each child's type, size and time from the index entries
	// themselves, so listing N files costs one directory read instead of N record reads
	async readdirStat(path: string): Promise<Array<DiskStat & { name: string }>> {
		const rec = await this.resolveRecord(path);
		if (!rec.isDirectory) throw diskErrno('ENOTDIR', path);
		const entries = await this.readDirectory(rec);
		return entries.map((e) => ({
			name: e.name,
			isFile: !e.isDirectory,
			isDirectory: e.isDirectory,
			size: e.isDirectory ? 0 : e.size,
			mtimeMs: e.mtimeMs,
		}));
	}

	async readRange(path: string, offset: number, length: number): Promise<Uint8Array> {
		const rec = await this.resolveRecord(path);
		if (rec.isDirectory) throw diskErrno('EISDIR', path);
		const dataAttr = rec.attributes.find((a) => a.type === NTFS_ATTR_DATA && a.name === '');
		if (!dataAttr) return new Uint8Array(0);
		return this.readAttributeRange(dataAttr, offset, length);
	}

	async stat(path: string): Promise<DiskStat> {
		const rec = await this.resolveRecord(path);
		const dataAttr = rec.attributes.find((a) => a.type === NTFS_ATTR_DATA && a.name === '');
		const stdAttr = rec.attributes.find((a) => a.type === NTFS_ATTR_STANDARD_INFO && !a.nonResident);
		let mtimeMs = 0;
		if (stdAttr?.residentData && stdAttr.residentData.length >= 24) {
			const v = new DataView(stdAttr.residentData.buffer, stdAttr.residentData.byteOffset, 24);
			mtimeMs = filetimeToMs(readUint64Le(v, 8));
		}
		return {
			isFile: !rec.isDirectory,
			isDirectory: rec.isDirectory,
			size: rec.isDirectory ? 0 : (dataAttr?.dataSize ?? 0),
			mtimeMs,
		};
	}

	async readdir(path: string): Promise<string[]> {
		const rec = await this.resolveRecord(path);
		if (!rec.isDirectory) throw diskErrno('ENOTDIR', path);
		const entries = await this.readDirectory(rec);
		return entries.map((e) => e.name).sort();
	}

	async readFile(path: string): Promise<Uint8Array> {
		const rec = await this.resolveRecord(path);
		if (rec.isDirectory) throw diskErrno('EISDIR', path);
		const dataAttr = rec.attributes.find((a) => a.type === NTFS_ATTR_DATA && a.name === '');
		if (!dataAttr) return new Uint8Array(0);
		return this.readAttributeData(dataAttr);
	}

	async statfs(): Promise<DiskStatfs> {
		return {
			fsType: 'ntfs',
			label: this.label,
			totalBytes: this.totalSectors * this.bytesPerSector,
			freeBytes: 0,
			blockSize: this.bytesPerCluster,
		};
	}
}
