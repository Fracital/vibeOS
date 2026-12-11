// Synchronous FAT12/16/32 file rewrite over a raw sector device, for boot-time edits of guest
// configuration files (SYSTEM.INI) before a cold boot. Only 8.3 names are resolved; a rewrite
// keeps the directory entry and grows or shrinks its cluster chain in place.

export interface SectorIo {
	readSectors(lba: number, count: number): Uint8Array;
	writeSectors(lba: number, data: Uint8Array): void;
}

const SECTOR = 512;

// MBR partition types that hold a FAT volume
const FAT_PARTITION_TYPES = new Set([0x01, 0x04, 0x06, 0x0B, 0x0C, 0x0E]);

interface DirSlot {
	// sector holding the 32-byte entry and the entry's byte offset in it
	lba: number;
	offset: number;
	cluster: number;
	size: number;
	attr: number;
}

function u16(b: Uint8Array, o: number): number {
	return b[o] | (b[o + 1] << 8);
}

function u32(b: Uint8Array, o: number): number {
	return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function put16(b: Uint8Array, o: number, v: number): void {
	b[o] = v & 0xFF;
	b[o + 1] = (v >>> 8) & 0xFF;
}

function put32(b: Uint8Array, o: number, v: number): void {
	put16(b, o, v & 0xFFFF);
	put16(b, o + 2, (v >>> 16) & 0xFFFF);
}

// 'SYSTEM.INI' -> 'SYSTEM  INI'
export function toShortName(name: string): string | null {
	const up = name.toUpperCase();
	const dot = up.lastIndexOf('.');
	const base = dot >= 0 ? up.slice(0, dot) : up;
	const ext = dot >= 0 ? up.slice(dot + 1) : '';
	if (base.length === 0 || base.length > 8 || ext.length > 3) return null;
	return base.padEnd(8, ' ') + ext.padEnd(3, ' ');
}

function looksLikeBpb(s: Uint8Array): boolean {
	if (s[510] !== 0x55 || s[511] !== 0xAA) return false;
	if (s[0] !== 0xEB && s[0] !== 0xE9) return false;
	const spc = s[13];
	return u16(s, 11) === SECTOR && spc !== 0 && (spc & (spc - 1)) === 0 && s[16] >= 1 && s[16] <= 2 && u16(s, 14) >= 1;
}

export class FatVolume {
	readonly fatType: 12 | 16 | 32;
	readonly clusterBytes: number;
	private readonly spc: number;
	private readonly fatLba: number;
	private readonly fatSectors: number;
	private readonly numFats: number;
	private readonly rootLba: number;
	private readonly rootSectors: number;
	private readonly rootCluster: number;
	private readonly dataLba: number;
	private readonly clusterCount: number;
	private readonly fsInfoLba: number;
	private readonly fatCache = new Map<number, Uint8Array>();

	private constructor(
		private readonly io: SectorIo,
		partLba: number,
		bpb: Uint8Array,
	) {
		this.spc = bpb[13];
		this.clusterBytes = this.spc * SECTOR;
		const reserved = u16(bpb, 14);
		this.numFats = bpb[16];
		const rootEntries = u16(bpb, 17);
		const total = u16(bpb, 19) || u32(bpb, 32);
		const fat16Size = u16(bpb, 22);
		this.fatSectors = fat16Size || u32(bpb, 36);
		this.fatLba = partLba + reserved;
		this.rootLba = this.fatLba + this.numFats * this.fatSectors;
		this.rootSectors = Math.ceil((rootEntries * 32) / SECTOR);
		this.dataLba = this.rootLba + this.rootSectors;
		this.clusterCount = Math.floor((total - (this.dataLba - partLba)) / this.spc);
		this.fatType = this.clusterCount < 4085 ? 12 : this.clusterCount < 65525 ? 16 : 32;
		this.rootCluster = this.fatType === 32 ? u32(bpb, 44) : 0;
		this.fsInfoLba = this.fatType === 32 && u16(bpb, 48) !== 0 ? partLba + u16(bpb, 48) : -1;
	}

	// Opens the first FAT partition of an MBR disk, or a partitionless volume. Null when sector 0
	// or the boot sector does not look like FAT (for example a chunk that failed to load).
	static open(io: SectorIo): FatVolume | null {
		const s0 = io.readSectors(0, 1);
		if (looksLikeBpb(s0) && (u16(s0, 22) || u32(s0, 36)) !== 0) return FatVolume.tryAt(io, 0, s0);
		if (s0[510] !== 0x55 || s0[511] !== 0xAA) return null;
		for (let i = 0; i < 4; i++) {
			const e = 446 + i * 16;
			if (!FAT_PARTITION_TYPES.has(s0[e + 4])) continue;
			const lba = u32(s0, e + 8);
			if (lba === 0) continue;
			const vol = FatVolume.tryAt(io, lba, io.readSectors(lba, 1));
			if (vol !== null) return vol;
		}
		return null;
	}

	private static tryAt(io: SectorIo, lba: number, bpb: Uint8Array): FatVolume | null {
		if (!looksLikeBpb(bpb)) return null;
		const vol = new FatVolume(io, lba, bpb);
		if (vol.clusterCount < 1 || vol.fatSectors === 0) return null;
		return vol;
	}

	private fatSector(index: number): Uint8Array {
		let s = this.fatCache.get(index);
		if (s === undefined) {
			s = this.io.readSectors(this.fatLba + index, 1);
			this.fatCache.set(index, s);
		}
		return s;
	}

	private storeFatSector(index: number): void {
		const s = this.fatSector(index);
		for (let f = 0; f < this.numFats; f++) this.io.writeSectors(this.fatLba + f * this.fatSectors + index, s);
	}

	private fatByte(off: number): number {
		return this.fatSector(Math.floor(off / SECTOR))[off % SECTOR];
	}

	private setFatByte(off: number, v: number, dirty: Set<number>): void {
		const idx = Math.floor(off / SECTOR);
		this.fatSector(idx)[off % SECTOR] = v & 0xFF;
		dirty.add(idx);
	}

	readFat(cl: number): number {
		if (this.fatType === 16) return this.fatByte(cl * 2) | (this.fatByte(cl * 2 + 1) << 8);
		if (this.fatType === 32) {
			const o = cl * 4;
			return (this.fatByte(o) | (this.fatByte(o + 1) << 8) | (this.fatByte(o + 2) << 16) | (this.fatByte(o + 3) << 24)) & 0x0FFFFFFF;
		}
		const o = cl + (cl >>> 1);
		const v = this.fatByte(o) | (this.fatByte(o + 1) << 8);
		return cl & 1 ? v >>> 4 : v & 0xFFF;
	}

	private writeFat(cl: number, v: number, dirty: Set<number>): void {
		if (this.fatType === 16) {
			this.setFatByte(cl * 2, v, dirty);
			this.setFatByte(cl * 2 + 1, v >>> 8, dirty);
		} else if (this.fatType === 32) {
			const o = cl * 4;
			// the top four bits are reserved and must be preserved
			const keep = this.fatByte(o + 3) & 0xF0;
			this.setFatByte(o, v, dirty);
			this.setFatByte(o + 1, v >>> 8, dirty);
			this.setFatByte(o + 2, v >>> 16, dirty);
			this.setFatByte(o + 3, keep | ((v >>> 24) & 0x0F), dirty);
		} else {
			const o = cl + (cl >>> 1);
			if (cl & 1) {
				this.setFatByte(o, (this.fatByte(o) & 0x0F) | ((v << 4) & 0xF0), dirty);
				this.setFatByte(o + 1, v >>> 4, dirty);
			} else {
				this.setFatByte(o, v, dirty);
				this.setFatByte(o + 1, (this.fatByte(o + 1) & 0xF0) | ((v >>> 8) & 0x0F), dirty);
			}
		}
	}

	private get eoc(): number {
		return this.fatType === 12 ? 0xFFF : this.fatType === 16 ? 0xFFFF : 0x0FFFFFFF;
	}

	private isEnd(v: number): boolean {
		return v >= (this.fatType === 12 ? 0xFF8 : this.fatType === 16 ? 0xFFF8 : 0x0FFFFFF8);
	}

	private validCluster(cl: number): boolean {
		return cl >= 2 && cl < this.clusterCount + 2;
	}

	// Cluster chain from `start`; null on a free, bad or looping link.
	chain(start: number): number[] | null {
		const out: number[] = [];
		let cl = start;
		while (true) {
			if (!this.validCluster(cl) || out.length > this.clusterCount) return null;
			out.push(cl);
			const next = this.readFat(cl);
			if (this.isEnd(next)) return out;
			cl = next;
		}
	}

	private clusterLba(cl: number): number {
		return this.dataLba + (cl - 2) * this.spc;
	}

	// Sectors of a directory: the fixed root region on FAT12/16, else the cluster chain.
	private dirSectors(cluster: number): number[] | null {
		const lbas: number[] = [];
		if (cluster === 0 && this.fatType !== 32) {
			for (let i = 0; i < this.rootSectors; i++) lbas.push(this.rootLba + i);
			return lbas;
		}
		const ch = this.chain(cluster === 0 ? this.rootCluster : cluster);
		if (ch === null) return null;
		for (const cl of ch) for (let i = 0; i < this.spc; i++) lbas.push(this.clusterLba(cl) + i);
		return lbas;
	}

	private findInDir(dirCluster: number, shortName: string): DirSlot | null {
		const lbas = this.dirSectors(dirCluster);
		if (lbas === null) return null;
		for (const lba of lbas) {
			const s = this.io.readSectors(lba, 1);
			for (let off = 0; off < SECTOR; off += 32) {
				const first = s[off];
				if (first === 0) return null;
				const attr = s[off + 11];
				if (first === 0xE5 || attr === 0x0F || (attr & 0x08) !== 0) continue;
				let name = '';
				for (let i = 0; i < 11; i++) name += String.fromCharCode(s[off + i]);
				if (name !== shortName) continue;
				const hi = this.fatType === 32 ? u16(s, off + 20) << 16 : 0;
				return { lba, offset: off, cluster: (hi | u16(s, off + 26)) >>> 0, size: u32(s, off + 28), attr };
			}
		}
		return null;
	}

	// Resolves a backslash or slash separated 8.3 path from the root.
	find(path: string): DirSlot | null {
		const parts = path.split(/[\\/]+/).filter((p) => p.length > 0);
		let dir = 0;
		let slot: DirSlot | null = null;
		for (let i = 0; i < parts.length; i++) {
			const sn = toShortName(parts[i]);
			if (sn === null) return null;
			slot = this.findInDir(dir, sn);
			if (slot === null) return null;
			if (i < parts.length - 1) {
				if ((slot.attr & 0x10) === 0) return null;
				dir = slot.cluster;
			}
		}
		return slot;
	}

	readFile(path: string): Uint8Array | null {
		const slot = this.find(path);
		if (slot === null || (slot.attr & 0x10) !== 0) return null;
		if (slot.size === 0) return new Uint8Array(0);
		const ch = this.chain(slot.cluster);
		if (ch === null || ch.length * this.clusterBytes < slot.size) return null;
		const out = new Uint8Array(ch.length * this.clusterBytes);
		ch.forEach((cl, i) => out.set(this.io.readSectors(this.clusterLba(cl), this.spc), i * this.clusterBytes));
		return out.subarray(0, slot.size);
	}

	// Replaces the contents of an existing file. False (and nothing written) when the file is
	// missing, its chain is damaged or the volume has too few free clusters.
	rewriteFile(path: string, data: Uint8Array): boolean {
		const slot = this.find(path);
		if (slot === null || (slot.attr & 0x10) !== 0) return false;
		const old = slot.size === 0 && slot.cluster === 0 ? [] : this.chain(slot.cluster);
		if (old === null) return false;
		const need = Math.ceil(data.byteLength / this.clusterBytes);
		const clusters = old.slice(0, need);
		const extra: number[] = [];
		if (need > old.length) {
			for (let cl = 2; cl < this.clusterCount + 2 && clusters.length + extra.length < need; cl++) {
				if (this.readFat(cl) === 0) extra.push(cl);
			}
			if (clusters.length + extra.length < need) return false;
		}
		const dirty = new Set<number>();
		const all = clusters.concat(extra);
		const link = (cl: number, v: number): void => {
			if (this.readFat(cl) !== v) this.writeFat(cl, v, dirty);
		};
		for (let i = 0; i < all.length; i++) link(all[i], i + 1 < all.length ? all[i + 1] : this.eoc);
		for (let i = need; i < old.length; i++) link(old[i], 0);
		for (const idx of dirty) this.storeFatSector(idx);
		if (this.fsInfoLba >= 0 && (extra.length > 0 || need < old.length)) {
			// free count is advisory; mark it unknown rather than keep a stale value
			const fsi = this.io.readSectors(this.fsInfoLba, 1);
			if (u32(fsi, 0) === 0x41615252 && u32(fsi, 484) === 0x61417272) {
				put32(fsi, 488, 0xFFFFFFFF);
				this.io.writeSectors(this.fsInfoLba, fsi);
			}
		}
		const buf = new Uint8Array(this.clusterBytes);
		all.forEach((cl, i) => {
			buf.fill(0);
			buf.set(data.subarray(i * this.clusterBytes, Math.min(data.byteLength, (i + 1) * this.clusterBytes)));
			this.io.writeSectors(this.clusterLba(cl), buf);
		});
		const dir = this.io.readSectors(slot.lba, 1);
		const first = all.length > 0 ? all[0] : 0;
		put16(dir, slot.offset + 26, first & 0xFFFF);
		if (this.fatType === 32) put16(dir, slot.offset + 20, first >>> 16);
		put32(dir, slot.offset + 28, data.byteLength);
		this.io.writeSectors(slot.lba, dir);
		return true;
	}
}

// Sets `key=value` in `[section]` of INI text unless the key is already there. Keeps the file's
// line ending style; appends the section when it is missing.
export function iniEnsureValue(text: string, section: string, key: string, value: string): string {
	const nl = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	const want = section.toLowerCase();
	let start = -1;
	for (let i = 0; i < lines.length; i++) {
		const m = /^\s*\[([^\]]*)\]/.exec(lines[i]);
		if (m && m[1].trim().toLowerCase() === want) {
			start = i;
			break;
		}
	}
	const line = `${key}=${value}`;
	if (start < 0) {
		let body = text;
		if (body.length > 0 && !body.endsWith('\n')) body += nl;
		return `${body}${nl}[${section}]${nl}${line}${nl}`;
	}
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		if (/^\s*\[/.test(lines[i])) {
			end = i;
			break;
		}
		const eq = lines[i].indexOf('=');
		if (eq > 0 && lines[i].slice(0, eq).trim().toLowerCase() === key.toLowerCase()) return text;
	}
	// insert after the section's last non-blank line so the blank separator stays in place
	let at = start + 1;
	for (let i = start + 1; i < end; i++) if (lines[i].trim().length > 0) at = i + 1;
	lines.splice(at, 0, line);
	return lines.join(nl);
}

// Windows 9x settings that let it start with more RAM than its defaults handle: VCACHE sizes
// itself from RAM and above 512 MiB exhausts the system arena ("Insufficient memory to
// initialize Windows", out-of-memory errors), and above about 1.5 GiB VMM fails outright
// unless MaxPhysPage caps the memory it manages (1 GiB here).
export function win9xHighMemoryEdits(memoryMb: number): Array<{ section: string; key: string; value: string }> {
	const edits: Array<{ section: string; key: string; value: string }> = [];
	if (memoryMb > 512) edits.push({ section: 'vcache', key: 'MaxFileCache', value: '262144' });
	if (memoryMb > 1024) edits.push({ section: '386Enh', key: 'MaxPhysPage', value: '40000' });
	return edits;
}

export interface Win9xPatchResult {
	applied: boolean;
	reason: string;
	path?: string;
}

function windowsDirFromMsdosSys(vol: FatVolume): string {
	const raw = vol.readFile('MSDOS.SYS');
	// the Windows 9x MSDOS.SYS is an INI text file; DOS 6 and earlier keep a binary kernel there
	if (raw !== null && raw.byteLength < 8192) {
		const text = new TextDecoder('latin1').decode(raw);
		const m = /^\s*WinDir\s*=\s*[A-Za-z]:\\?([^\r\n]*)/im.exec(text);
		if (m && m[1].trim().length > 0) return m[1].trim();
	}
	return 'WINDOWS';
}

// Adds the high-memory SYSTEM.INI settings to a Windows 95/98/ME disk before a cold boot.
// Leaves the disk untouched when it is not Windows 9x, the memory size needs nothing, or any
// value is already set.
export function patchWin9xHighMemory(io: SectorIo, memoryMb: number): Win9xPatchResult {
	const edits = win9xHighMemoryEdits(memoryMb);
	if (edits.length === 0) return { applied: false, reason: 'memory size needs no change' };
	const vol = FatVolume.open(io);
	if (vol === null) return { applied: false, reason: 'no FAT volume' };
	const winDir = windowsDirFromMsdosSys(vol);
	if (vol.find(`${winDir}\\SYSTEM\\VMM32.VXD`) === null) return { applied: false, reason: 'not Windows 9x' };
	const path = `${winDir}\\SYSTEM.INI`;
	const raw = vol.readFile(path);
	if (raw === null) return { applied: false, reason: 'no SYSTEM.INI', path };
	const before = new TextDecoder('latin1').decode(raw);
	let text = before;
	for (const e of edits) text = iniEnsureValue(text, e.section, e.key, e.value);
	if (text === before) return { applied: false, reason: 'already set', path };
	const out = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xFF;
	if (!vol.rewriteFile(path, out)) return { applied: false, reason: 'rewrite failed', path };
	return { applied: true, reason: edits.map((e) => `[${e.section}] ${e.key}=${e.value}`).join(', '), path };
}
