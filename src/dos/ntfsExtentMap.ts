// Synchronous NTFS sector-to-file map for guest disks, used by the boot profiler to charge
// disk reads to the file they read and by the startup rewrite tooling to find the sectors
// that hold a hive or DLL so it can patch them in the disk overlay.
//
// Reads the MFT once through any `readSectors(lba, count)` device (IdeBlockDevice shape).
// Handles MBR and GPT partition tables, update sequence fixups, extension records (their
// $DATA runs are charged to the base record) and sparse runs. Compressed and encrypted
// files map their allocated clusters; their content is not decoded.

export type SectorReader = (lba: number, count: number) => Uint8Array;

export interface NtfsFile {
	record: number;
	parent: number;
	name: string;
	size: number;
	isDir: boolean;
	resident: boolean;
	compressed: boolean;
	// cluster runs: [vcn, lcn, length]; lcn -1 for sparse
	runs: [number, number, number][];
}

export interface NtfsVolume {
	partitionLba: number;
	bytesPerSector: number;
	sectorsPerCluster: number;
	clusterBytes: number;
	recordBytes: number;
	files: Map<number, NtfsFile>;
}

export interface FileReadAttribution {
	path: string;
	bytes: number;
	reads: number;
	ms: number;
}

const SECTOR = 512;

function u16(b: Uint8Array, o: number): number {
	return b[o] | (b[o + 1] << 8);
}

function u32(b: Uint8Array, o: number): number {
	return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function u48(b: Uint8Array, o: number): number {
	return u32(b, o) + u16(b, o + 4) * 0x100000000;
}

function u64n(b: Uint8Array, o: number): number {
	return u32(b, o) + u32(b, o + 4) * 0x100000000;
}

function utf16(b: Uint8Array, o: number, chars: number): string {
	let s = '';
	for (let i = 0; i < chars; i++) s += String.fromCharCode(u16(b, o + i * 2));
	return s;
}

function isNtfsBoot(b: Uint8Array): boolean {
	return b.length >= 512 && b[3] === 0x4e && b[4] === 0x54 && b[5] === 0x46 && b[6] === 0x53 && b[510] === 0x55 && b[511] === 0xaa;
}

// start LBAs of every NTFS partition (MBR primaries and GPT entries), or [0] for a bare volume
export function findNtfsPartitions(read: SectorReader): number[] {
	const mbr = read(0, 1);
	if (isNtfsBoot(mbr)) return [0];
	if (mbr[510] !== 0x55 || mbr[511] !== 0xaa) return [];
	const starts: number[] = [];
	let gpt = false;
	for (let i = 0; i < 4; i++) {
		const e = 0x1be + i * 16;
		const type = mbr[e + 4];
		const start = u32(mbr, e + 8);
		if (type === 0xee) gpt = true;
		else if (type !== 0 && start > 0) starts.push(start);
	}
	if (gpt) {
		const hdr = read(1, 1);
		if (u32(hdr, 0) === 0x20494645) {
			const entryLba = u64n(hdr, 0x48);
			const count = Math.min(u32(hdr, 0x50), 256);
			const size = u32(hdr, 0x54);
			const bytes = read(entryLba, Math.ceil((count * size) / SECTOR));
			for (let i = 0; i < count; i++) {
				const first = u64n(bytes, i * size + 0x20);
				if (first > 0 && bytes.subarray(i * size, i * size + 16).some((x) => x !== 0)) starts.push(first);
			}
		}
	}
	return starts.filter((lba) => isNtfsBoot(read(lba, 1)));
}

export function decodeRuns(b: Uint8Array, o: number, end: number, startVcn: number): [number, number, number][] {
	const runs: [number, number, number][] = [];
	let lcn = 0;
	let vcn = startVcn;
	while (o < end) {
		const h = b[o];
		if (h === 0) break;
		const lenBytes = h & 0x0f;
		const offBytes = h >> 4;
		if (lenBytes === 0 || o + 1 + lenBytes + offBytes > end) break;
		let len = 0;
		for (let i = lenBytes - 1; i >= 0; i--) len = len * 256 + b[o + 1 + i];
		if (offBytes === 0) {
			runs.push([vcn, -1, len]);
		} else {
			let delta = 0;
			for (let i = offBytes - 1; i >= 0; i--) delta = delta * 256 + b[o + 1 + lenBytes + i];
			if (b[o + lenBytes + offBytes] & 0x80) delta -= 2 ** (8 * offBytes);
			lcn += delta;
			runs.push([vcn, lcn, len]);
		}
		vcn += len;
		o += 1 + lenBytes + offBytes;
	}
	return runs;
}

function applyFixups(rec: Uint8Array): boolean {
	const usaOff = u16(rec, 4);
	const usaCount = u16(rec, 6);
	if (usaOff + usaCount * 2 > rec.length) return false;
	const sig0 = rec[usaOff];
	const sig1 = rec[usaOff + 1];
	for (let i = 1; i < usaCount; i++) {
		const end = i * SECTOR - 2;
		if (end + 2 > rec.length) break;
		if (rec[end] !== sig0 || rec[end + 1] !== sig1) return false;
		rec[end] = rec[usaOff + i * 2];
		rec[end + 1] = rec[usaOff + i * 2 + 1];
	}
	return true;
}

interface ParsedRecord {
	record: number;
	base: number;
	inUse: boolean;
	isDir: boolean;
	name: string | null;
	nameSpace: number;
	parent: number;
	size: number;
	resident: boolean;
	compressed: boolean;
	runs: [number, number, number][];
}

function parseRecord(rec: Uint8Array, index: number): ParsedRecord | null {
	if (u32(rec, 0) !== 0x454c4946) return null;
	if (!applyFixups(rec)) return null;
	const flags = u16(rec, 0x16);
	const out: ParsedRecord = {
		record: index,
		base: u48(rec, 0x20),
		inUse: (flags & 1) !== 0,
		isDir: (flags & 2) !== 0,
		name: null,
		nameSpace: 99,
		parent: 0,
		size: 0,
		resident: false,
		compressed: false,
		runs: [],
	};
	let o = u16(rec, 0x14);
	while (o + 16 <= rec.length) {
		const type = u32(rec, o);
		if (type === 0xffffffff) break;
		const len = u32(rec, o + 4);
		if (len < 16 || o + len > rec.length) break;
		const nonRes = rec[o + 8];
		const nameLen = rec[o + 9];
		if (type === 0x30 && nonRes === 0) {
			const vo = o + u16(rec, o + 0x14);
			const ns = rec[vo + 0x41];
			// prefer Win32 (1) and Win32+DOS (3) names over the 8.3 DOS alias (2)
			const rank = ns === 2 ? 3 : ns === 0 ? 2 : 1;
			if (rank < out.nameSpace) {
				out.nameSpace = rank;
				out.parent = u48(rec, vo);
				out.name = utf16(rec, vo + 0x42, rec[vo + 0x40]);
			}
		} else if (type === 0x80 && nameLen === 0) {
			const attrFlags = u16(rec, o + 0x0c);
			out.compressed = (attrFlags & 0x0001) !== 0;
			if (nonRes === 0) {
				out.resident = true;
				out.size = u32(rec, o + 0x10);
			} else {
				const startVcn = u64n(rec, o + 0x10);
				if (startVcn === 0) out.size = u64n(rec, o + 0x30);
				out.runs.push(...decodeRuns(rec, o + u16(rec, o + 0x20), o + len, startVcn));
			}
		}
		o += len;
	}
	return out;
}

export function readNtfsVolume(read: SectorReader, partitionLba: number): NtfsVolume {
	const boot = read(partitionLba, 1);
	const bytesPerSector = u16(boot, 0x0b);
	const sectorsPerCluster = boot[0x0d];
	const clusterBytes = bytesPerSector * sectorsPerCluster;
	const mftLcn = u64n(boot, 0x30);
	const rawRecord = boot[0x40] < 0x80 ? boot[0x40] * clusterBytes : 2 ** (256 - boot[0x40]);
	const recordBytes = rawRecord;
	const sectorsPerRecord = recordBytes / SECTOR;
	const lbaOfLcn = (lcn: number): number => partitionLba + (lcn * clusterBytes) / SECTOR;

	const rec0 = parseRecord(read(lbaOfLcn(mftLcn), sectorsPerRecord).slice(), 0);
	if (!rec0) throw new Error('ntfs: unreadable $MFT record 0');
	const parsed: ParsedRecord[] = [];
	const batchRecords = 256;
	const readRuns = (runs: [number, number, number][]): void => {
		for (const [vcn, lcn, len] of runs) {
			if (lcn < 0) continue;
			const index = (vcn * clusterBytes) / recordBytes;
			const runRecords = (len * clusterBytes) / recordBytes;
			for (let r = 0; r < runRecords; r += batchRecords) {
				const n = Math.min(batchRecords, runRecords - r);
				const bytes = read(lbaOfLcn(lcn) + r * sectorsPerRecord, n * sectorsPerRecord);
				for (let i = 0; i < n; i++) {
					const rec = bytes.slice(i * recordBytes, (i + 1) * recordBytes);
					const p = parseRecord(rec, index + r + i);
					if (p && p.inUse) parsed.push(p);
				}
			}
		}
	};
	readRuns(rec0.runs);
	// a fragmented $MFT keeps the runs past its first ones in extension records (base reference 0,
	// no $FILE_NAME), which record 0 names through an $ATTRIBUTE_LIST; without them the scan
	// stopped at the first fragment (256 of about 3,500 files on the XP image)
	const isMftExtension = (p: ParsedRecord): boolean => p.record !== 0 && p.base === 0 && p.name === null && p.runs.length > 0 && p.runs[0][0] > 0;
	const known = new Set(rec0.runs.map((r) => r[0]));
	for (let pass = 0; pass < 8; pass++) {
		const extra: [number, number, number][] = [];
		for (const p of parsed) {
			if (!isMftExtension(p)) continue;
			for (const r of p.runs) {
				if (known.has(r[0])) continue;
				known.add(r[0]);
				extra.push(r);
			}
		}
		if (extra.length === 0) break;
		readRuns(extra);
	}

	const files = new Map<number, NtfsFile>();
	for (const p of parsed) {
		if (p.base !== 0 || isMftExtension(p)) continue;
		files.set(p.record, {
			record: p.record,
			parent: p.parent,
			name: p.name ?? `#${p.record}`,
			size: p.size,
			isDir: p.isDir,
			resident: p.resident,
			compressed: p.compressed,
			runs: p.runs,
		});
	}
	for (const p of parsed) {
		if (p.base === 0) continue;
		const f = files.get(p.base);
		if (!f) continue;
		f.runs.push(...p.runs);
		if (p.size > 0 && f.size === 0) f.size = p.size;
	}
	return { partitionLba, bytesPerSector, sectorsPerCluster, clusterBytes, recordBytes, files };
}

export function ntfsPath(vol: NtfsVolume, record: number): string {
	const parts: string[] = [];
	let cur = record;
	for (let depth = 0; depth < 64; depth++) {
		const f = vol.files.get(cur);
		if (!f || cur === 5) break;
		parts.push(f.name);
		if (f.parent === cur) break;
		cur = f.parent;
	}
	return '\\' + parts.reverse().join('\\');
}

// look a path up case-insensitively ("\Windows\System32\config\SYSTEM")
export function ntfsLookup(vol: NtfsVolume, path: string): NtfsFile | null {
	const want = path.toLowerCase().replace(/\//g, '\\');
	for (const f of vol.files.values()) {
		if (f.name.toLowerCase() !== want.slice(want.lastIndexOf('\\') + 1)) continue;
		if (ntfsPath(vol, f.record).toLowerCase() === want) return f;
	}
	return null;
}

// disk LBA of byte `offset` within a non-resident file, or -1 (sparse, resident, past end)
export function ntfsFileOffsetToLba(vol: NtfsVolume, file: NtfsFile, offset: number): number {
	const vcn = Math.floor(offset / vol.clusterBytes);
	for (const [v, lcn, len] of file.runs) {
		if (vcn >= v && vcn < v + len) {
			if (lcn < 0) return -1;
			const diskByte = (lcn + (vcn - v)) * vol.clusterBytes + (offset % vol.clusterBytes);
			return vol.partitionLba + Math.floor(diskByte / SECTOR);
		}
	}
	return -1;
}

export function ntfsReadFile(vol: NtfsVolume, read: SectorReader, file: NtfsFile, maxBytes = Infinity): Uint8Array | null {
	if (file.resident || file.compressed) return null;
	const size = Math.min(file.size, maxBytes);
	const out = new Uint8Array(size);
	const spc = vol.clusterBytes / SECTOR;
	for (const [vcn, lcn, len] of file.runs) {
		const at = vcn * vol.clusterBytes;
		if (at >= size) continue;
		const n = Math.min(len * vol.clusterBytes, size - at);
		if (lcn < 0) continue;
		const bytes = read(vol.partitionLba + lcn * spc, Math.ceil(n / SECTOR));
		out.set(bytes.subarray(0, n), at);
	}
	return out;
}

interface Extent {
	start: number;
	end: number;
	record: number;
}

// sorted LBA extents over every file in the volume, for charging reads to files
export class NtfsExtentIndex {
	readonly vol: NtfsVolume;
	private readonly extents: Extent[] = [];

	constructor(vol: NtfsVolume) {
		this.vol = vol;
		const spc = vol.clusterBytes / SECTOR;
		for (const f of vol.files.values()) {
			for (const [, lcn, len] of f.runs) {
				if (lcn < 0) continue;
				const start = vol.partitionLba + lcn * spc;
				this.extents.push({ start, end: start + len * spc, record: f.record });
			}
		}
		this.extents.sort((a, b) => a.start - b.start);
	}

	get size(): number {
		return this.extents.length;
	}

	// index of the extent holding `lba`, or -(insertion point) - 1
	private search(lba: number): number {
		const e = this.extents;
		let lo = 0;
		let hi = e.length - 1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			if (lba < e[mid].start) hi = mid - 1;
			else if (lba >= e[mid].end) lo = mid + 1;
			else return mid;
		}
		return -lo - 1;
	}

	recordAt(lba: number): number {
		const i = this.search(lba);
		return i >= 0 ? this.extents[i].record : -1;
	}

	// split a read across the files it covers
	charge(lba: number, count: number, ms: number, out: Map<number, { bytes: number; reads: number; ms: number }>): void {
		let cur = lba;
		const end = lba + count;
		while (cur < end) {
			const i = this.search(cur);
			let rec = -1;
			let next: number;
			if (i >= 0) {
				rec = this.extents[i].record;
				next = Math.min(end, this.extents[i].end);
			} else {
				// unmapped sectors (metadata, free space) up to the next extent or the end of the read
				const ins = -i - 1;
				next = ins < this.extents.length ? Math.min(end, this.extents[ins].start) : end;
			}
			const sectors = next - cur;
			let slot = out.get(rec);
			if (!slot) {
				slot = { bytes: 0, reads: 0, ms: 0 };
				out.set(rec, slot);
			}
			slot.bytes += sectors * SECTOR;
			slot.reads++;
			slot.ms += (ms * sectors) / count;
			cur = next;
		}
	}
}

// read the VS_VERSION_INFO FileDescription string from a PE file's bytes
export function peFileDescription(pe: Uint8Array): string | null {
	const needle = 'FileDescription';
	const pat: number[] = [];
	for (const ch of needle) pat.push(ch.charCodeAt(0), 0);
	outer: for (let i = 0; i + pat.length < pe.length; i++) {
		for (let j = 0; j < pat.length; j++) if (pe[i + j] !== pat[j]) continue outer;
		let o = i + pat.length + 2;
		while (o + 1 < pe.length && pe[o] === 0 && pe[o + 1] === 0) o += 2;
		let s = '';
		while (o + 1 < pe.length && s.length < 120) {
			const c = u16(pe, o);
			if (c === 0) break;
			s += String.fromCharCode(c);
			o += 2;
		}
		return s.trim() || null;
	}
	return null;
}
