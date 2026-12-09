// Pure TypeScript exFAT filesystem reader (VBR, cluster heap, 0x85/0xC0/0xC1
// directory entry sets, NoFatChain and FAT-chained file reads).
import {
	diskErrno,
	normalizeDiskPath,
	type BlockDevice,
	type DiskFilesystem,
	type DiskStat,
	type DiskStatfs,
} from './blockDevice';

interface ExfatEntry {
	name: string;
	isDirectory: boolean;
	firstCluster: number;
	dataLength: number;
	noFatChain: boolean;
	mtimeMs: number;
}

const decodeExfatTimestamp = (ts: number): number => {
	if (ts === 0) return 0;
	const sec = (ts & 0x1f) * 2;
	const min = (ts >>> 5) & 0x3f;
	const hour = (ts >>> 11) & 0x1f;
	const day = Math.max(1, (ts >>> 16) & 0x1f);
	const month = Math.max(1, (ts >>> 21) & 0x0f) - 1;
	const year = ((ts >>> 25) & 0x7f) + 1980;
	return Date.UTC(year, month, day, hour, min, sec);
};

const readUint64Le = (view: DataView, offset: number): number => {
	const lo = view.getUint32(offset, true);
	const hi = view.getUint32(offset + 4, true);
	return hi * 0x100000000 + lo;
};

export const probeExfat = async (dev: BlockDevice): Promise<boolean> => {
	if (dev.size < 512) return false;
	const vbr = await dev.read(0, 512);
	if (vbr.length < 512 || vbr[510] !== 0x55 || vbr[511] !== 0xaa) return false;
	// "EXFAT   " at offset 3..10
	return (
		vbr[3] === 0x45 &&
		vbr[4] === 0x58 &&
		vbr[5] === 0x46 &&
		vbr[6] === 0x41 &&
		vbr[7] === 0x54 &&
		vbr[8] === 0x20 &&
		vbr[9] === 0x20 &&
		vbr[10] === 0x20
	);
};

export class ExfatFilesystem implements DiskFilesystem {
	readonly fsType = 'exfat' as const;
	readonly label: string;
	private dev: BlockDevice;
	private bytesPerSector: number;
	private bytesPerCluster: number;
	private fatOffsetBytes: number;
	private fatLengthBytes: number;
	private clusterHeapOffsetBytes: number;
	private clusterCount: number;
	private rootCluster: number;
	private fatCache: Uint8Array | null = null;

	private constructor(
		dev: BlockDevice,
		label: string,
		params: {
			bytesPerSector: number;
			bytesPerCluster: number;
			fatOffsetBytes: number;
			fatLengthBytes: number;
			clusterHeapOffsetBytes: number;
			clusterCount: number;
			rootCluster: number;
		}
	) {
		this.dev = dev;
		this.label = label;
		this.bytesPerSector = params.bytesPerSector;
		this.bytesPerCluster = params.bytesPerCluster;
		this.fatOffsetBytes = params.fatOffsetBytes;
		this.fatLengthBytes = params.fatLengthBytes;
		this.clusterHeapOffsetBytes = params.clusterHeapOffsetBytes;
		this.clusterCount = params.clusterCount;
		this.rootCluster = params.rootCluster;
	}

	static async open(dev: BlockDevice): Promise<ExfatFilesystem> {
		if (!(await probeExfat(dev))) throw new Error('Not a valid exFAT filesystem');
		const vbr = await dev.read(0, 512);
		const view = new DataView(vbr.buffer, vbr.byteOffset, 512);
		const fatOffsetSectors = view.getUint32(80, true);
		const fatLengthSectors = view.getUint32(84, true);
		const clusterHeapOffsetSectors = view.getUint32(88, true);
		const clusterCount = view.getUint32(92, true);
		const rootCluster = view.getUint32(96, true);
		const sectorShift = vbr[108];
		const clusterShift = vbr[109];
		const bytesPerSector = 1 << sectorShift;
		const bytesPerCluster = bytesPerSector * (1 << clusterShift);

		const fs = new ExfatFilesystem(dev, 'exFAT Volume', {
			bytesPerSector,
			bytesPerCluster,
			fatOffsetBytes: fatOffsetSectors * bytesPerSector,
			fatLengthBytes: fatLengthSectors * bytesPerSector,
			clusterHeapOffsetBytes: clusterHeapOffsetSectors * bytesPerSector,
			clusterCount,
			rootCluster,
		});

		// Scan root directory for a 0x83 Volume Label entry if present.
		const rootRaw = await fs.readData(rootCluster, false);
		for (let off = 0; off + 32 <= rootRaw.length; off += 32) {
			if (rootRaw[off] === 0x00) break;
			if (rootRaw[off] === 0x83) {
				const charCount = Math.min(11, rootRaw[off + 1]);
				const rView = new DataView(rootRaw.buffer, rootRaw.byteOffset + off + 2, charCount * 2);
				let lbl = '';
				for (let i = 0; i < charCount; i++) lbl += String.fromCharCode(rView.getUint16(i * 2, true));
				if (lbl.trim()) (fs as { label: string }).label = lbl.trim();
				break;
			}
		}
		return fs;
	}

	private async loadFat(): Promise<Uint8Array> {
		if (this.fatCache) return this.fatCache;
		this.fatCache = await this.dev.read(this.fatOffsetBytes, this.fatLengthBytes);
		return this.fatCache;
	}

	private async nextCluster(cluster: number): Promise<number | null> {
		const fat = await this.loadFat();
		const off = cluster * 4;
		if (off + 4 > fat.length) return null;
		const view = new DataView(fat.buffer, fat.byteOffset, fat.byteLength);
		const val = view.getUint32(off, true);
		if (val < 2 || val >= 0xfffffff8) return null;
		return val;
	}

	private async readData(firstCluster: number, noFatChain: boolean, dataLength?: number): Promise<Uint8Array> {
		if (firstCluster < 2) return new Uint8Array(0);
		if (noFatChain) {
			const offset = this.clusterHeapOffsetBytes + (firstCluster - 2) * this.bytesPerCluster;
			const len = dataLength ?? this.bytesPerCluster;
			return this.dev.read(offset, len);
		}
		const chunks: Uint8Array[] = [];
		let total = 0;
		let cluster: number | null = firstCluster;
		const visited = new Set<number>();
		while (cluster !== null && !visited.has(cluster)) {
			visited.add(cluster);
			const offset = this.clusterHeapOffsetBytes + (cluster - 2) * this.bytesPerCluster;
			const toRead =
				dataLength !== undefined
					? Math.min(this.bytesPerCluster, Math.max(0, dataLength - total))
					: this.bytesPerCluster;
			if (toRead === 0) break;
			const chunk = await this.dev.read(offset, toRead);
			chunks.push(chunk);
			total += chunk.length;
			if (dataLength !== undefined && total >= dataLength) break;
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

	private parseDirectoryBytes(buf: Uint8Array): ExfatEntry[] {
		const entries: ExfatEntry[] = [];
		for (let off = 0; off + 32 <= buf.length; off += 32) {
			const entryType = buf[off];
			if (entryType === 0x00) break;
			if (entryType !== 0x85) continue;

			const secondaryCount = buf[off + 1];
			const fileView = new DataView(buf.buffer, buf.byteOffset + off, 32);
			const fileAttrs = fileView.getUint16(4, true);
			const mtimeMs = decodeExfatTimestamp(fileView.getUint32(12, true));
			const isDirectory = (fileAttrs & 0x10) !== 0;

			let firstCluster = 0;
			let dataLength = 0;
			let noFatChain = false;
			let nameLen = 0;
			let name = '';

			for (let s = 1; s <= secondaryCount; s++) {
				const sOff = off + s * 32;
				if (sOff + 32 > buf.length) break;
				const sType = buf[sOff];
				if (sType === 0xc0) {
					const sView = new DataView(buf.buffer, buf.byteOffset + sOff, 32);
					noFatChain = (buf[sOff + 1] & 0x02) !== 0;
					nameLen = buf[sOff + 3];
					firstCluster = sView.getUint32(20, true);
					dataLength = readUint64Le(sView, 24);
				} else if (sType === 0xc1) {
					const sView = new DataView(buf.buffer, buf.byteOffset + sOff + 2, 30);
					for (let i = 0; i < 15; i++) {
						const ch = sView.getUint16(i * 2, true);
						if (ch === 0) break;
						name += String.fromCharCode(ch);
					}
				}
			}

			if (nameLen > 0) name = name.slice(0, nameLen);
			if (name) {
				entries.push({ name, isDirectory, firstCluster, dataLength, noFatChain, mtimeMs });
			}
			off += secondaryCount * 32;
		}
		return entries;
	}

	private async resolve(path: string): Promise<ExfatEntry | 'root'> {
		const norm = normalizeDiskPath(path);
		if (norm === '/') return 'root';
		const parts = norm.split('/').filter(Boolean);
		let current: ExfatEntry | 'root' = 'root';
		for (const part of parts) {
			if (current !== 'root' && !current.isDirectory) throw diskErrno('ENOTDIR', norm);
			const raw =
				current === 'root'
					? await this.readData(this.rootCluster, false)
					: await this.readData(current.firstCluster, current.noFatChain, current.dataLength || undefined);
			const entries = this.parseDirectoryBytes(raw);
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
			size: entry.dataLength,
			mtimeMs: entry.mtimeMs,
		};
	}

	async readdir(path: string): Promise<string[]> {
		const entry = await this.resolve(path);
		if (entry !== 'root' && !entry.isDirectory) throw diskErrno('ENOTDIR', path);
		const raw =
			entry === 'root'
				? await this.readData(this.rootCluster, false)
				: await this.readData(entry.firstCluster, entry.noFatChain, entry.dataLength || undefined);
		return this.parseDirectoryBytes(raw)
			.map((e) => e.name)
			.sort();
	}

	async readFile(path: string): Promise<Uint8Array> {
		const entry = await this.resolve(path);
		if (entry === 'root' || entry.isDirectory) throw diskErrno('EISDIR', path);
		if (entry.dataLength === 0) return new Uint8Array(0);
		return this.readData(entry.firstCluster, entry.noFatChain, entry.dataLength);
	}

	async statfs(): Promise<DiskStatfs> {
		return {
			fsType: 'exfat',
			label: this.label,
			totalBytes: this.clusterCount * this.bytesPerCluster,
			freeBytes: 0,
			blockSize: this.bytesPerCluster,
		};
	}
}
