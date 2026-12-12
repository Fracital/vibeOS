// Reads files from an NTFS volume by walking directory indexes from the root, the way a boot
// loader does: only the MFT records and index blocks on the path are read, so a streamed disk
// fetches a few hundred KB for a boot instead of the whole MFT (33 MB on the Windows 2000
// image). Handles resident and non-resident $DATA, attribute lists and the update sequence
// fixups; names compare upper-cased, which is the NTFS collation for the ASCII names a boot
// needs.

const SECTOR = 512;

type SectorRead = (lba: number, count: number) => Uint8Array;
type Run = [vcn: number, lcn: number, length: number];

interface Attribute {
	type: number;
	name: string;
	resident: boolean;
	data: Uint8Array | null;
	runs: Run[];
	size: number;
	flags: number;
}

function fixup(buf: Uint8Array, bytesPerSector: number): boolean {
	const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const usaOff = dv.getUint16(4, true);
	const usaCount = dv.getUint16(6, true);
	if (usaOff + usaCount * 2 > buf.byteLength) return false;
	const check = dv.getUint16(usaOff, true);
	for (let i = 1; i < usaCount; i++) {
		const at = i * bytesPerSector - 2;
		if (at + 2 > buf.byteLength) break;
		if (dv.getUint16(at, true) !== check) return false;
		dv.setUint16(at, dv.getUint16(usaOff + i * 2, true), true);
	}
	return true;
}

function decodeRuns(b: Uint8Array, o: number, end: number, startVcn: number): Run[] {
	const runs: Run[] = [];
	let vcn = startVcn;
	let lcn = 0;
	while (o < end && b[o] !== 0) {
		const lenBytes = b[o] & 0xf;
		const offBytes = b[o] >> 4;
		let len = 0;
		for (let i = 0; i < lenBytes; i++) len += b[o + 1 + i] * 2 ** (8 * i);
		let delta = 0;
		for (let i = 0; i < offBytes; i++) delta += b[o + 1 + lenBytes + i] * 2 ** (8 * i);
		if (offBytes > 0 && b[o + lenBytes + offBytes] & 0x80) delta -= 2 ** (8 * offBytes);
		o += 1 + lenBytes + offBytes;
		if (offBytes === 0) runs.push([vcn, -1, len]);
		else {
			lcn += delta;
			runs.push([vcn, lcn, len]);
		}
		vcn += len;
	}
	return runs;
}

export class NtfsBootReader {
	private readonly read: SectorRead;
	private readonly partitionLba: number;
	private readonly bytesPerSector: number;
	private readonly clusterBytes: number;
	private readonly recordBytes: number;
	private readonly indexBytes: number;
	private mftRuns: Run[] = [];

	constructor(read: SectorRead, partitionLba: number) {
		this.read = read;
		this.partitionLba = partitionLba;
		const boot = read(partitionLba, 1);
		const dv = new DataView(boot.buffer, boot.byteOffset, boot.byteLength);
		if (boot[3] !== 0x4e || boot[4] !== 0x54 || boot[5] !== 0x46 || boot[6] !== 0x53) throw new Error('not an NTFS boot sector');
		this.bytesPerSector = dv.getUint16(0x0b, true);
		this.clusterBytes = this.bytesPerSector * boot[0x0d];
		const rec = dv.getInt8(0x40);
		this.recordBytes = rec > 0 ? rec * this.clusterBytes : 2 ** -rec;
		const idx = dv.getInt8(0x44);
		this.indexBytes = idx > 0 ? idx * this.clusterBytes : 2 ** -idx;
		const mftLcn = dv.getUint32(0x30, true) + dv.getUint32(0x34, true) * 2 ** 32;
		const raw = this.readClusters([[0, mftLcn, Math.max(1, Math.ceil(this.recordBytes / this.clusterBytes))]], 0, this.recordBytes);
		if (!fixup(raw, this.bytesPerSector)) throw new Error('$MFT record 0 fails its fixup');
		this.mftRuns = [[0, mftLcn, Math.max(1, Math.ceil(this.recordBytes / this.clusterBytes))]];
		const data = this.attributes(raw).find((a) => a.type === 0x80 && a.name === '');
		if (!data || data.resident) throw new Error('$MFT has no data runs');
		this.mftRuns = data.runs;
	}

	private readClusters(runs: Run[], offset: number, length: number): Uint8Array {
		const out = new Uint8Array(length);
		let done = 0;
		while (done < length) {
			const pos = offset + done;
			const vcn = Math.floor(pos / this.clusterBytes);
			const run = runs.find(([v, , len]) => vcn >= v && vcn < v + len);
			const inCluster = pos - vcn * this.clusterBytes;
			if (!run) break;
			const [v, lcn, len] = run;
			const avail = (v + len - vcn) * this.clusterBytes - inCluster;
			const n = Math.min(avail, length - done);
			if (lcn >= 0) {
				const byte = (lcn + (vcn - v)) * this.clusterBytes + inCluster;
				const firstSector = Math.floor(byte / SECTOR);
				const skip = byte - firstSector * SECTOR;
				const sectors = Math.ceil((skip + n) / SECTOR);
				out.set(this.read(this.partitionLba + firstSector, sectors).subarray(skip, skip + n), done);
			}
			done += n;
		}
		return out;
	}

	private record(index: number): Uint8Array | null {
		const raw = this.readClusters(this.mftRuns, index * this.recordBytes, this.recordBytes);
		if (raw[0] !== 0x46 || raw[1] !== 0x49 || raw[2] !== 0x4c || raw[3] !== 0x45) return null;
		return fixup(raw, this.bytesPerSector) ? raw : null;
	}

	private attributes(rec: Uint8Array): Attribute[] {
		const dv = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
		const out: Attribute[] = [];
		let o = dv.getUint16(0x14, true);
		while (o + 16 <= rec.byteLength) {
			const type = dv.getUint32(o, true);
			if (type === 0xffffffff) break;
			const len = dv.getUint32(o + 4, true);
			if (len < 16 || o + len > rec.byteLength) break;
			const nonRes = rec[o + 8];
			const nameLen = rec[o + 9];
			const nameOff = dv.getUint16(o + 10, true);
			let name = '';
			for (let i = 0; i < nameLen; i++) name += String.fromCharCode(dv.getUint16(o + nameOff + i * 2, true));
			const flags = dv.getUint16(o + 12, true);
			if (nonRes === 0) {
				const clen = dv.getUint32(o + 0x10, true);
				const coff = dv.getUint16(o + 0x14, true);
				out.push({ type, name, resident: true, data: rec.slice(o + coff, o + coff + clen), runs: [], size: clen, flags });
			} else {
				const startVcn = dv.getUint32(o + 0x10, true);
				const runOff = dv.getUint16(o + 0x20, true);
				const size = dv.getUint32(o + 0x30, true) + dv.getUint32(o + 0x34, true) * 2 ** 32;
				out.push({ type, name, resident: false, data: null, runs: decodeRuns(rec, o + runOff, o + len, startVcn), size, flags });
			}
			o += len;
		}
		return out;
	}

	// attributes of a file including those an $ATTRIBUTE_LIST moved into extension records
	private fileAttributes(index: number): Attribute[] | null {
		const rec = this.record(index);
		if (!rec) return null;
		const attrs = this.attributes(rec);
		const list = attrs.find((a) => a.type === 0x20);
		if (!list) return attrs;
		const bytes = list.resident ? list.data! : this.readClusters(list.runs, 0, list.size);
		const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const extra = new Set<number>();
		for (let o = 0; o + 0x1a <= bytes.byteLength; ) {
			const len = dv.getUint16(o + 4, true);
			if (len === 0) break;
			const ref = dv.getUint32(o + 0x10, true) + (dv.getUint16(o + 0x14, true) * 2 ** 32);
			if (ref !== index) extra.add(ref);
			o += len;
		}
		for (const ref of extra) {
			const r = this.record(ref);
			if (r) attrs.push(...this.attributes(r));
		}
		// non-resident attributes split across records: merge runs of the same type and name
		const merged: Attribute[] = [];
		for (const a of attrs) {
			const same = merged.find((m) => !a.resident && !m.resident && m.type === a.type && m.name === a.name);
			if (same) {
				same.runs.push(...a.runs);
				same.size = Math.max(same.size, a.size);
			} else merged.push({ ...a, runs: [...a.runs] });
		}
		return merged;
	}

	private compare(a: string, b: string): number {
		const x = a.toUpperCase();
		const y = b.toUpperCase();
		return x < y ? -1 : x > y ? 1 : 0;
	}

	// index entries of a node: [file reference, name, subnode VCN or -1]
	private entries(buf: Uint8Array, start: number): Array<{ ref: number; name: string | null; sub: number }> {
		const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
		const out: Array<{ ref: number; name: string | null; sub: number }> = [];
		let o = start;
		while (o + 16 <= buf.byteLength) {
			const len = dv.getUint16(o + 8, true);
			const flags = dv.getUint16(o + 12, true);
			if (len < 16) break;
			const sub = flags & 1 ? dv.getUint32(o + len - 8, true) + dv.getUint32(o + len - 4, true) * 2 ** 32 : -1;
			if (flags & 2) {
				out.push({ ref: 0, name: null, sub });
				break;
			}
			const ref = dv.getUint32(o, true) + (dv.getUint16(o + 4, true) * 2 ** 32);
			const nlen = buf[o + 16 + 0x40];
			let name = '';
			for (let i = 0; i < nlen; i++) name += String.fromCharCode(dv.getUint16(o + 16 + 0x42 + i * 2, true));
			// DOS 8.3 aliases stay in: they sit in collation order and name the same record
			out.push({ ref, name, sub });
			o += len;
		}
		return out;
	}

	private lookupIn(dir: number, name: string): number | null {
		const attrs = this.fileAttributes(dir);
		if (!attrs) return null;
		const root = attrs.find((a) => a.type === 0x90 && a.name === '$I30');
		const alloc = attrs.find((a) => a.type === 0xa0 && a.name === '$I30');
		if (!root || !root.data) return null;
		const rdv = new DataView(root.data.buffer, root.data.byteOffset, root.data.byteLength);
		let entries = this.entries(root.data, 0x10 + rdv.getUint32(0x10, true));
		for (let depth = 0; depth < 16; depth++) {
			let next = -1;
			let found: number | null = null;
			for (const e of entries) {
				if (e.name === null) {
					next = e.sub;
					break;
				}
				const c = this.compare(name, e.name);
				if (c === 0) {
					found = e.ref;
					break;
				}
				if (c < 0) {
					next = e.sub;
					break;
				}
			}
			if (found !== null) return found;
			if (next < 0 || !alloc) return null;
			const block = this.readClusters(alloc.runs, next * (this.indexBytes >= this.clusterBytes ? this.clusterBytes : 512), this.indexBytes);
			if (block[0] !== 0x49 || block[1] !== 0x4e || block[2] !== 0x44 || block[3] !== 0x58 || !fixup(block, this.bytesPerSector)) return null;
			const bdv = new DataView(block.buffer, block.byteOffset, block.byteLength);
			entries = this.entries(block, 0x18 + bdv.getUint32(0x18, true));
		}
		return null;
	}

	readFile(path: string): Uint8Array | null {
		let cur = 5;
		for (const part of path.split('\\').filter((p) => p.length > 0)) {
			const next = this.lookupIn(cur, part);
			if (next === null) return null;
			cur = next;
		}
		const attrs = this.fileAttributes(cur);
		const data = attrs?.find((a) => a.type === 0x80 && a.name === '');
		if (!data) return null;
		if (data.resident) return data.data;
		// compressed or sparse files are not boot files; the loader refuses them too
		if (data.flags & 0x0001) return null;
		return this.readClusters(data.runs, 0, data.size);
	}
}
