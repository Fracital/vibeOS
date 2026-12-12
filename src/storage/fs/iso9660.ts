// Pure TypeScript ISO 9660 reader (ECMA-119) with the two extensions Linux and Windows CDs
// use for real file names: Rock Ridge (SUSP NM, CE, TF, PX, CL, RE entries in the system use
// area) and Joliet (a supplementary volume descriptor with UCS-2 names). Rock Ridge wins
// when present, since it keeps case and POSIX names; Joliet next; plain 8.3 names last.
import {
	diskErrno,
	normalizeDiskPath,
	type BlockDevice,
	type DiskFilesystem,
	type DiskStat,
	type DiskStatfs,
} from './blockDevice';

const ISO_SECTOR = 2048;
const VD_START = 16;
const FLAG_DIRECTORY = 0x02;

interface IsoEntry {
	name: string;
	isDirectory: boolean;
	extent: number;
	size: number;
	mtimeMs: number;
	// Rock Ridge: a relocated directory's real location (CL), or a relocated entry to hide (RE)
	childLink?: number;
	relocated?: boolean;
}

const u32 = (b: Uint8Array, o: number): number => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const u16 = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8);
const ascii = (b: Uint8Array, o: number, n: number): string => {
	let s = '';
	for (let i = 0; i < n; i++) s += String.fromCharCode(b[o + i]);
	return s;
};
const ucs2be = (b: Uint8Array, o: number, n: number): string => {
	let s = '';
	for (let i = 0; i + 1 < n; i += 2) s += String.fromCharCode((b[o + i] << 8) | b[o + i + 1]);
	return s;
};

// directory record time: years since 1900, month, day, hour, minute, second, GMT offset in 15 min
const recordTime = (b: Uint8Array, o: number): number => {
	if (b[o] === 0) return 0;
	const gmt = (b[o + 6] << 24) >> 24;
	return Date.UTC(1900 + b[o], b[o + 1] - 1, b[o + 2], b[o + 3], b[o + 4], b[o + 5]) - gmt * 15 * 60 * 1000;
};

// Rock Ridge TF long form: "YYYYMMDDHHMMSScc" plus GMT offset byte
const longTime = (b: Uint8Array, o: number): number => {
	const t = ascii(b, o, 16);
	if (!/^\d{16}$/.test(t) || t.startsWith('0000')) return 0;
	const gmt = (b[o + 16] << 24) >> 24;
	return (
		Date.UTC(+t.slice(0, 4), +t.slice(4, 6) - 1, +t.slice(6, 8), +t.slice(8, 10), +t.slice(10, 12), +t.slice(12, 14)) -
		gmt * 15 * 60 * 1000
	);
};

const plainName = (raw: string): string => {
	let name = raw.replace(/;\d+$/, '');
	if (name.endsWith('.')) name = name.slice(0, -1);
	return name;
};

export const probeIso9660 = async (dev: BlockDevice): Promise<boolean> => {
	if (dev.size < (VD_START + 1) * ISO_SECTOR) return false;
	const vd = await dev.read(VD_START * ISO_SECTOR, 8);
	return vd[0] === 1 && ascii(vd, 1, 5) === 'CD001';
};

export class Iso9660Filesystem implements DiskFilesystem {
	readonly fsType = 'iso9660' as const;
	readonly label: string;
	readonly extension: 'rockridge' | 'joliet' | 'none';
	private readonly dev: BlockDevice;
	private readonly blockSize: number;
	private readonly volumeBlocks: number;
	private readonly root: IsoEntry;
	private readonly joliet: boolean;
	// bytes to skip at the start of each system use area (SUSP SP entry)
	private suspSkip = 0;
	private readonly dirCache = new Map<number, IsoEntry[]>();

	private constructor(
		dev: BlockDevice,
		params: { label: string; blockSize: number; volumeBlocks: number; root: IsoEntry; joliet: boolean; extension: 'rockridge' | 'joliet' | 'none' },
	) {
		this.dev = dev;
		this.label = params.label;
		this.blockSize = params.blockSize;
		this.volumeBlocks = params.volumeBlocks;
		this.root = params.root;
		this.joliet = params.joliet;
		this.extension = params.extension;
	}

	static async open(dev: BlockDevice): Promise<Iso9660Filesystem> {
		let pvd: Uint8Array | null = null;
		let svd: Uint8Array | null = null;
		for (let i = VD_START; i < VD_START + 32; i++) {
			const vd = await dev.read(i * ISO_SECTOR, ISO_SECTOR);
			if (vd.length < ISO_SECTOR || ascii(vd, 1, 5) !== 'CD001') break;
			if (vd[0] === 255) break;
			if (vd[0] === 1 && !pvd) pvd = vd;
			// Joliet: escape sequence %/@, %/C or %/E (UCS-2 levels 1 to 3)
			if (vd[0] === 2 && vd[88] === 0x25 && vd[89] === 0x2f && [0x40, 0x43, 0x45].includes(vd[90])) svd = vd;
		}
		if (!pvd) throw new Error('Not an ISO 9660 filesystem');
		const blockSize = u16(pvd, 128) || ISO_SECTOR;
		const volumeBlocks = u32(pvd, 80);
		const rootOf = (vd: Uint8Array): IsoEntry => ({
			name: '',
			isDirectory: true,
			extent: u32(vd, 156 + 2),
			size: u32(vd, 156 + 10),
			mtimeMs: recordTime(vd, 156 + 18),
		});
		const label = ascii(pvd, 40, 32).trim();
		const plain = new Iso9660Filesystem(dev, { label, blockSize, volumeBlocks, root: rootOf(pvd), joliet: false, extension: 'none' });
		if (await plain.detectRockRidge()) {
			const rr = new Iso9660Filesystem(dev, { label, blockSize, volumeBlocks, root: rootOf(pvd), joliet: false, extension: 'rockridge' });
			rr.suspSkip = plain.suspSkip;
			return rr;
		}
		if (svd) {
			const jolietLabel = ucs2be(svd, 40, 32).trim() || label;
			return new Iso9660Filesystem(dev, { label: jolietLabel, blockSize, volumeBlocks, root: rootOf(svd), joliet: true, extension: 'joliet' });
		}
		return plain;
	}

	// the root's "." record carries SUSP SP and a Rock Ridge ER or RR entry when present
	private async detectRockRidge(): Promise<boolean> {
		const data = await this.dev.read(this.root.extent * this.blockSize, Math.min(this.root.size, this.blockSize));
		const len = data[0];
		if (len < 34) return false;
		const nameLen = data[32];
		let su = 33 + nameLen + (nameLen % 2 === 0 ? 1 : 0);
		if (su + 7 > len || ascii(data, su, 2) !== 'SP' || data[su + 4] !== 0xbe || data[su + 5] !== 0xef) return false;
		this.suspSkip = data[su + 6];
		let found = false;
		await this.walkSusp(data.subarray(su, len), (sig) => {
			if (sig === 'RR' || sig === 'ER' || sig === 'NM' || sig === 'PX') found = true;
		});
		su = 0;
		return found;
	}

	// calls fn for each SUSP entry, following CE continuation areas
	private async walkSusp(area: Uint8Array, fn: (sig: string, body: Uint8Array) => void): Promise<void> {
		let cur: Uint8Array | null = area;
		for (let hops = 0; cur && hops < 16; hops++) {
			let next: Uint8Array | null = null;
			let o = 0;
			while (o + 4 <= cur.length) {
				const sig = ascii(cur, o, 2);
				const len = cur[o + 2];
				if (len < 4 || o + len > cur.length) break;
				const body = cur.subarray(o, o + len);
				if (sig === 'ST') break;
				if (sig === 'CE' && len >= 28) {
					const block = u32(body, 4);
					const offset = u32(body, 12);
					const size = u32(body, 20);
					if (size > 0 && size < 65536) next = await this.dev.read(block * this.blockSize + offset, size);
				} else {
					fn(sig, body);
				}
				o += len;
			}
			cur = next;
		}
	}

	private async parseRecord(data: Uint8Array, o: number, len: number): Promise<IsoEntry | null> {
		const flags = data[o + 25];
		const nameLen = data[o + 32];
		if (nameLen === 1 && (data[o + 33] === 0 || data[o + 33] === 1)) return null;
		const entry: IsoEntry = {
			name: this.joliet ? ucs2be(data, o + 33, nameLen) : ascii(data, o + 33, nameLen),
			isDirectory: (flags & FLAG_DIRECTORY) !== 0,
			extent: u32(data, o + 2),
			size: u32(data, o + 10),
			mtimeMs: recordTime(data, o + 18),
		};
		if (this.joliet) entry.name = entry.name.replace(/;\d+$/, '');
		if (this.extension !== 'rockridge') {
			if (!this.joliet) entry.name = plainName(entry.name);
			return entry;
		}
		const suStart = o + 33 + nameLen + (nameLen % 2 === 0 ? 1 : 0) + this.suspSkip;
		let rrName = '';
		let nameDone = false;
		if (suStart < o + len) {
			await this.walkSusp(data.subarray(suStart, o + len), (sig, body) => {
				if (sig === 'NM' && !nameDone) {
					const nmFlags = body[4];
					if (nmFlags & 0x06) return;
					rrName += ascii(body, 5, body.length - 5);
					if (!(nmFlags & 0x01)) nameDone = true;
				} else if (sig === 'TF') {
					// flags: creation 1, modify 2, access 4, ...; long form when bit 0x80
					const tfFlags = body[4];
					const long = (tfFlags & 0x80) !== 0;
					const size = long ? 17 : 7;
					let off = 5;
					if (tfFlags & 0x01) off += size;
					if (tfFlags & 0x02) entry.mtimeMs = long ? longTime(body, off) : recordTime(body, off);
				} else if (sig === 'CL') {
					entry.childLink = u32(body, 4);
					entry.isDirectory = true;
				} else if (sig === 'RE') {
					entry.relocated = true;
				}
			});
		}
		entry.name = rrName || plainName(entry.name);
		return entry;
	}

	private async readDirectory(extent: number, size: number): Promise<IsoEntry[]> {
		const cached = this.dirCache.get(extent);
		if (cached) return cached;
		const data = await this.dev.read(extent * this.blockSize, size);
		const out: IsoEntry[] = [];
		let o = 0;
		while (o < data.length) {
			const len = data[o];
			if (len === 0) {
				// records never cross a sector: the rest of this one is padding
				o = (Math.floor(o / ISO_SECTOR) + 1) * ISO_SECTOR;
				continue;
			}
			if (len < 34 || o + len > data.length) break;
			const entry = await this.parseRecord(data, o, len);
			if (entry && !entry.relocated) {
				if (entry.childLink !== undefined) {
					// a relocated deep directory: its "." record holds the real extent and size
					const head = await this.dev.read(entry.childLink * this.blockSize, 34);
					entry.extent = u32(head, 2);
					entry.size = u32(head, 10);
				}
				out.push(entry);
			}
			o += len;
		}
		if (this.dirCache.size > 512) this.dirCache.clear();
		this.dirCache.set(extent, out);
		return out;
	}

	private async resolve(path: string): Promise<IsoEntry> {
		const norm = normalizeDiskPath(path);
		let cur = this.root;
		if (norm === '/') return cur;
		for (const part of norm.split('/').filter(Boolean)) {
			if (!cur.isDirectory) throw diskErrno('ENOTDIR', norm);
			const list = await this.readDirectory(cur.extent, cur.size);
			const needle = part.toLowerCase();
			const match = list.find((e) => e.name === part) ?? list.find((e) => e.name.toLowerCase() === needle);
			if (!match) throw diskErrno('ENOENT', norm);
			cur = match;
		}
		return cur;
	}

	async stat(path: string): Promise<DiskStat> {
		const e = await this.resolve(path);
		return { isFile: !e.isDirectory, isDirectory: e.isDirectory, size: e.isDirectory ? 0 : e.size, mtimeMs: e.mtimeMs };
	}

	async readdir(path: string): Promise<string[]> {
		const e = await this.resolve(path);
		if (!e.isDirectory) throw diskErrno('ENOTDIR', path);
		return (await this.readDirectory(e.extent, e.size)).map((c) => c.name);
	}

	async readdirStat(path: string): Promise<Array<DiskStat & { name: string }>> {
		const e = await this.resolve(path);
		if (!e.isDirectory) throw diskErrno('ENOTDIR', path);
		return (await this.readDirectory(e.extent, e.size)).map((c) => ({
			name: c.name,
			isFile: !c.isDirectory,
			isDirectory: c.isDirectory,
			size: c.isDirectory ? 0 : c.size,
			mtimeMs: c.mtimeMs,
		}));
	}

	async readFile(path: string): Promise<Uint8Array> {
		const e = await this.resolve(path);
		if (e.isDirectory) throw diskErrno('EISDIR', path);
		return e.size === 0 ? new Uint8Array(0) : this.dev.read(e.extent * this.blockSize, e.size);
	}

	async readRange(path: string, offset: number, length: number): Promise<Uint8Array> {
		const e = await this.resolve(path);
		if (e.isDirectory) throw diskErrno('EISDIR', path);
		const start = Math.max(0, Math.min(offset, e.size));
		const end = Math.max(start, Math.min(e.size, offset + length));
		return end > start ? this.dev.read(e.extent * this.blockSize + start, end - start) : new Uint8Array(0);
	}

	async statfs(): Promise<DiskStatfs> {
		return {
			fsType: 'iso9660',
			label: this.label,
			totalBytes: this.volumeBlocks * this.blockSize,
			freeBytes: 0,
			blockSize: this.blockSize,
		};
	}
}
