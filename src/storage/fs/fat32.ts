// Pure TypeScript FAT16 / FAT32 filesystem reader (BPB, FAT cache, LFN long filenames).
import {
	diskErrno,
	normalizeDiskPath,
	type BlockDevice,
	type DiskFilesystem,
	type DiskStat,
	type DiskStatfs,
} from './blockDevice';

interface FatDirEntry {
	name: string;
	isDirectory: boolean;
	firstCluster: number;
	size: number;
	mtimeMs: number;
}

const ascii = (bytes: Uint8Array, start: number, len: number): string => {
	let out = '';
	for (let i = 0; i < len; i++) {
		const b = bytes[start + i];
		if (b === 0) break;
		out += String.fromCharCode(b);
	}
	return out.trim();
};

const decodeDosDateTime = (date: number, time: number): number => {
	if (date === 0) return 0;
	const year = ((date >>> 9) & 0x7f) + 1980;
	const month = Math.max(1, (date >>> 5) & 0x0f) - 1;
	const day = Math.max(1, date & 0x1f);
	const hour = (time >>> 11) & 0x1f;
	const min = (time >>> 5) & 0x3f;
	const sec = (time & 0x1f) * 2;
	return Date.UTC(year, month, day, hour, min, sec);
};

const decodeShortName = (entry: Uint8Array, offset: number): string => {
	const base = ascii(entry, offset, 8);
	const ext = ascii(entry, offset + 8, 3);
	const ntFlags = entry[offset + 12];
	const baseOut = (ntFlags & 0x08) !== 0 ? base.toLowerCase() : base;
	const extOut = (ntFlags & 0x10) !== 0 ? ext.toLowerCase() : ext;
	return extOut ? `${baseOut}.${extOut}` : baseOut;
};

const shortNameChecksum = (entry: Uint8Array, offset: number): number => {
	let sum = 0;
	for (let i = 0; i < 11; i++) {
		sum = (((sum & 1) << 7) + (sum >>> 1) + entry[offset + i]) & 0xff;
	}
	return sum;
};

const decodeLfnSegment = (entry: Uint8Array, offset: number): string => {
	const view = new DataView(entry.buffer, entry.byteOffset + offset, 32);
	const positions = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30];
	let out = '';
	for (const pos of positions) {
		const code = view.getUint16(pos, true);
		if (code === 0x0000 || code === 0xffff) break;
		out += String.fromCharCode(code);
	}
	return out;
};

export const probeFat = async (dev: BlockDevice): Promise<'fat16' | 'fat32' | null> => {
	if (dev.size < 512) return null;
	const bpb = await dev.read(0, 512);
	if (bpb.length < 512 || bpb[510] !== 0x55 || bpb[511] !== 0xaa) return null;
	// Exclude NTFS and exFAT VBRs which also end in 0x55AA.
	const oem = ascii(bpb, 3, 8);
	if (oem === 'NTFS' || oem === 'EXFAT') return null;

	const view = new DataView(bpb.buffer, bpb.byteOffset, 512);
	const bytesPerSector = view.getUint16(11, true);
	const sectorsPerCluster = bpb[13];
	const reservedSectors = view.getUint16(14, true);
	const numFats = bpb[16];
	if (
		![512, 1024, 2048, 4096].includes(bytesPerSector) ||
		sectorsPerCluster === 0 ||
		(sectorsPerCluster & (sectorsPerCluster - 1)) !== 0 ||
		reservedSectors === 0 ||
		numFats === 0
	) {
		return null;
	}

	const rootEntryCount = view.getUint16(17, true);
	const totalSectors16 = view.getUint16(19, true);
	const fatSize16 = view.getUint16(22, true);
	const totalSectors32 = view.getUint32(32, true);
	const fatSize32 = view.getUint32(36, true);
	const totalSectors = totalSectors16 !== 0 ? totalSectors16 : totalSectors32;
	const fatSize = fatSize16 !== 0 ? fatSize16 : fatSize32;
	if (totalSectors === 0 || fatSize === 0) return null;

	const fsType32 = ascii(bpb, 82, 8);
	const fsType16 = ascii(bpb, 54, 8);
	if (fsType32.startsWith('FAT32')) return 'fat32';
	if (fsType16.startsWith('FAT16') || fsType16.startsWith('FAT12') || fsType16 === 'FAT') return 'fat16';

	const rootDirSectors = Math.ceil((rootEntryCount * 32) / bytesPerSector);
	const dataSectors = totalSectors - (reservedSectors + numFats * fatSize + rootDirSectors);
	const clusterCount = Math.floor(dataSectors / sectorsPerCluster);
	if (clusterCount >= 65525) return 'fat32';
	if (clusterCount >= 4085) return 'fat16';
	return null;
};

export class FatFilesystem implements DiskFilesystem {
	readonly fsType: 'fat16' | 'fat32';
	readonly label: string;
	private dev: BlockDevice;
	private bytesPerSector: number;
	private sectorsPerCluster: number;
	private bytesPerCluster: number;
	private fatOffset: number;
	private fatBytes: number;
	private rootDirOffset: number;
	private rootDirBytes: number;
	private rootCluster: number;
	private dataOffset: number;
	private totalClusters: number;
	private fatCache: Uint8Array | null = null;

	invalidateCache(): void {
		this.fatCache = null;
	}

	private constructor(
		dev: BlockDevice,
		fsType: 'fat16' | 'fat32',
		label: string,
		params: {
			bytesPerSector: number;
			sectorsPerCluster: number;
			fatOffset: number;
			fatBytes: number;
			rootDirOffset: number;
			rootDirBytes: number;
			rootCluster: number;
			dataOffset: number;
			totalClusters: number;
		}
	) {
		this.dev = dev;
		this.fsType = fsType;
		this.label = label;
		this.bytesPerSector = params.bytesPerSector;
		this.sectorsPerCluster = params.sectorsPerCluster;
		this.bytesPerCluster = params.bytesPerSector * params.sectorsPerCluster;
		this.fatOffset = params.fatOffset;
		this.fatBytes = params.fatBytes;
		this.rootDirOffset = params.rootDirOffset;
		this.rootDirBytes = params.rootDirBytes;
		this.rootCluster = params.rootCluster;
		this.dataOffset = params.dataOffset;
		this.totalClusters = params.totalClusters;
	}

	static async open(dev: BlockDevice): Promise<FatFilesystem> {
		const detected = await probeFat(dev);
		if (!detected) throw new Error('Not a valid FAT16/FAT32 filesystem');
		const bpb = await dev.read(0, 512);
		const view = new DataView(bpb.buffer, bpb.byteOffset, 512);
		const bytesPerSector = view.getUint16(11, true);
		const sectorsPerCluster = bpb[13];
		const reservedSectors = view.getUint16(14, true);
		const numFats = bpb[16];
		const rootEntryCount = view.getUint16(17, true);
		const totalSectors = view.getUint16(19, true) || view.getUint32(32, true);
		const fatSize = view.getUint16(22, true) || view.getUint32(36, true);
		const rootCluster = detected === 'fat32' ? view.getUint32(44, true) : 0;
		const rootDirSectors = Math.ceil((rootEntryCount * 32) / bytesPerSector);
		const firstDataSector = reservedSectors + numFats * fatSize + rootDirSectors;
		const dataSectors = Math.max(0, totalSectors - firstDataSector);
		const totalClusters = Math.floor(dataSectors / sectorsPerCluster);
		const label = detected === 'fat32' ? ascii(bpb, 71, 11) : ascii(bpb, 43, 11);

		return new FatFilesystem(dev, detected, label || 'FAT Volume', {
			bytesPerSector,
			sectorsPerCluster,
			fatOffset: reservedSectors * bytesPerSector,
			fatBytes: fatSize * bytesPerSector,
			rootDirOffset: (reservedSectors + numFats * fatSize) * bytesPerSector,
			rootDirBytes: rootDirSectors * bytesPerSector,
			rootCluster,
			dataOffset: firstDataSector * bytesPerSector,
			totalClusters,
		});
	}

	private async loadFat(): Promise<Uint8Array> {
		if (this.fatCache) return this.fatCache;
		this.fatCache = await this.dev.read(this.fatOffset, this.fatBytes);
		return this.fatCache;
	}

	private async nextCluster(cluster: number): Promise<number | null> {
		const fat = await this.loadFat();
		const view = new DataView(fat.buffer, fat.byteOffset, fat.byteLength);
		if (this.fsType === 'fat32') {
			const off = cluster * 4;
			if (off + 4 > fat.length) return null;
			const val = view.getUint32(off, true) & 0x0fffffff;
			if (val < 2 || val >= 0x0ffffff8) return null;
			return val;
		}
		const off = cluster * 2;
		if (off + 2 > fat.length) return null;
		const val = view.getUint16(off, true);
		if (val < 2 || val >= 0xfff8) return null;
		return val;
	}

	private async readClusterChain(startCluster: number, maxBytes?: number): Promise<Uint8Array> {
		if (startCluster < 2) return new Uint8Array(0);
		const chunks: Uint8Array[] = [];
		let total = 0;
		let cluster: number | null = startCluster;
		const visited = new Set<number>();
		while (cluster !== null && !visited.has(cluster)) {
			visited.add(cluster);
			const offset = this.dataOffset + (cluster - 2) * this.bytesPerCluster;
			const toRead =
				maxBytes !== undefined
					? Math.min(this.bytesPerCluster, Math.max(0, maxBytes - total))
					: this.bytesPerCluster;
			if (toRead === 0) break;
			const chunk = await this.dev.read(offset, toRead);
			chunks.push(chunk);
			total += chunk.length;
			if (maxBytes !== undefined && total >= maxBytes) break;
			cluster = await this.nextCluster(cluster);
		}
		const out = new Uint8Array(total);
		let pos = 0;
		for (const c of chunks) {
			out.set(c, pos);
			pos += c.length;
		}
		return out;
	}

	private parseDirectoryBytes(buf: Uint8Array): FatDirEntry[] {
		const entries: FatDirEntry[] = [];
		let lfnParts: { seq: number; text: string; checksum: number }[] = [];

		for (let off = 0; off + 32 <= buf.length; off += 32) {
			const first = buf[off];
			if (first === 0x00) break;
			if (first === 0xe5) {
				lfnParts = [];
				continue;
			}
			const attr = buf[off + 11];
			if (attr === 0x0f) {
				const seq = first & 0x1f;
				const checksum = buf[off + 13];
				lfnParts.push({ seq, text: decodeLfnSegment(buf, off), checksum });
				continue;
			}
			// Skip volume label entries.
			if ((attr & 0x08) !== 0) {
				lfnParts = [];
				continue;
			}
			let name = decodeShortName(buf, off);
			if (lfnParts.length > 0) {
				const expected = shortNameChecksum(buf, off);
				if (lfnParts.every((p) => p.checksum === expected)) {
					lfnParts.sort((a, b) => a.seq - b.seq);
					const assembled = lfnParts.map((p) => p.text).join('');
					if (assembled) name = assembled;
				}
				lfnParts = [];
			}
			if (name === '.' || name === '..') continue;
			const view = new DataView(buf.buffer, buf.byteOffset + off, 32);
			const hi = this.fsType === 'fat32' ? view.getUint16(20, true) : 0;
			const lo = view.getUint16(26, true);
			const firstCluster = (hi << 16) | lo;
			const size = view.getUint32(28, true);
			const mtime = decodeDosDateTime(view.getUint16(24, true), view.getUint16(22, true));
			entries.push({
				name,
				isDirectory: (attr & 0x10) !== 0,
				firstCluster,
				size,
				mtimeMs: mtime,
			});
		}
		return entries;
	}

	private async readDirectory(cluster: number | 'root'): Promise<FatDirEntry[]> {
		const raw =
			cluster === 'root' && this.fsType === 'fat16'
				? await this.dev.read(this.rootDirOffset, this.rootDirBytes)
				: await this.readClusterChain(cluster === 'root' ? this.rootCluster : cluster);
		return this.parseDirectoryBytes(raw);
	}

	private async resolve(path: string): Promise<FatDirEntry | 'root'> {
		const norm = normalizeDiskPath(path);
		if (norm === '/') return 'root';
		const parts = norm.split('/').filter(Boolean);
		let current: FatDirEntry | 'root' = 'root';
		for (const part of parts) {
			if (current !== 'root' && !current.isDirectory) throw diskErrno('ENOTDIR', norm);
			const entries = await this.readDirectory(current === 'root' ? 'root' : current.firstCluster);
			const match = entries.find((e) => e.name.toLowerCase() === part.toLowerCase());
			if (!match) throw diskErrno('ENOENT', norm);
			current = match;
		}
		return current;
	}

	async stat(path: string): Promise<DiskStat> {
		const entry = await this.resolve(path);
		if (entry === 'root') return { isFile: false, isDirectory: true, size: 0, mtimeMs: 0 };
		return {
			isFile: !entry.isDirectory,
			isDirectory: entry.isDirectory,
			size: entry.size,
			mtimeMs: entry.mtimeMs,
		};
	}

	async readdir(path: string): Promise<string[]> {
		const entry = await this.resolve(path);
		if (entry !== 'root' && !entry.isDirectory) throw diskErrno('ENOTDIR', path);
		const entries = await this.readDirectory(entry === 'root' ? 'root' : entry.firstCluster);
		return entries.map((e) => e.name).sort();
	}

	async readFile(path: string): Promise<Uint8Array> {
		const entry = await this.resolve(path);
		if (entry === 'root' || entry.isDirectory) throw diskErrno('EISDIR', path);
		if (entry.size === 0) return new Uint8Array(0);
		return this.readClusterChain(entry.firstCluster, entry.size);
	}

	async statfs(): Promise<DiskStatfs> {
		const fat = await this.loadFat();
		const view = new DataView(fat.buffer, fat.byteOffset, fat.byteLength);
		let freeClusters = 0;
		const limit = Math.min(this.totalClusters + 2, this.fsType === 'fat32' ? fat.length / 4 : fat.length / 2);
		for (let c = 2; c < limit; c++) {
			const val =
				this.fsType === 'fat32' ? view.getUint32(c * 4, true) & 0x0fffffff : view.getUint16(c * 2, true);
			if (val === 0) freeClusters++;
		}
		return {
			fsType: this.fsType,
			label: this.label,
			totalBytes: this.totalClusters * this.bytesPerCluster,
			freeBytes: freeClusters * this.bytesPerCluster,
			blockSize: this.bytesPerCluster,
		};
	}
}
