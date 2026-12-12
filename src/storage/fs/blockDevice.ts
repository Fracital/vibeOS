// BlockDevice abstraction supporting in-memory buffers, lazy File/Blob slices
// (so multi-GB disk images do not blow RAM), and sub-partition SliceBlockDevice.

export interface BlockDevice {
	readonly size: number;
	readonly sectorSize: number;
	read(offset: number, length: number): Promise<Uint8Array>;
}

export interface DiskStat {
	isFile: boolean;
	isDirectory: boolean;
	isSymlink?: boolean;
	size: number;
	mtimeMs: number;
	mode?: number;
}

export interface DiskStatfs {
	fsType: 'fat16' | 'fat32' | 'exfat' | 'ext2' | 'ext3' | 'ext4' | 'ntfs' | 'iso9660';
	label: string;
	totalBytes: number;
	freeBytes: number;
	blockSize: number;
}

export interface DiskFilesystem {
	readonly fsType: DiskStatfs['fsType'];
	readonly label: string;
	stat(path: string): Promise<DiskStat>;
	readdir(path: string): Promise<string[]>;
	readFile(path: string): Promise<Uint8Array>;
	statfs(): Promise<DiskStatfs>;
	invalidateCache?(): void;
	// a listing with each child's stat from one directory read (NTFS index entries)
	readdirStat?(path: string): Promise<Array<DiskStat & { name: string }>>;
	// bytes [offset, offset + length) of a file without reading the rest of it
	readRange?(path: string, offset: number, length: number): Promise<Uint8Array>;
}

export const normalizeDiskPath = (path: string): string => {
	const parts: string[] = [];
	for (const seg of path.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return '/' + parts.join('/');
};

export const diskErrno = (code: string, path: string, detail?: string): Error & { code: string } =>
	Object.assign(new Error(`${code}: ${detail ?? path}`), { code });

export class MemoryBlockDevice implements BlockDevice {
	readonly size: number;
	readonly sectorSize: number;
	private data: Uint8Array;

	constructor(data: Uint8Array, sectorSize = 512) {
		this.data = data;
		this.size = data.byteLength;
		this.sectorSize = sectorSize;
	}

	async read(offset: number, length: number): Promise<Uint8Array> {
		if (offset < 0 || length < 0) throw new RangeError('negative block read offset or length');
		if (offset >= this.size || length === 0) return new Uint8Array(0);
		const end = Math.min(this.size, offset + length);
		return this.data.subarray(offset, end);
	}
}

export class BlobBlockDevice implements BlockDevice {
	readonly size: number;
	readonly sectorSize: number;
	private blob: Blob;

	constructor(blob: Blob, sectorSize = 512) {
		this.blob = blob;
		this.size = blob.size;
		this.sectorSize = sectorSize;
	}

	async read(offset: number, length: number): Promise<Uint8Array> {
		if (offset < 0 || length < 0) throw new RangeError('negative block read offset or length');
		if (offset >= this.size || length === 0) return new Uint8Array(0);
		const end = Math.min(this.size, offset + length);
		const buf = await this.blob.slice(offset, end).arrayBuffer();
		return new Uint8Array(buf);
	}
}

export class SliceBlockDevice implements BlockDevice {
	readonly size: number;
	readonly sectorSize: number;
	private base: BlockDevice;
	private baseOffset: number;

	constructor(base: BlockDevice, offset: number, size: number) {
		this.base = base;
		this.baseOffset = Math.max(0, offset);
		this.size = Math.max(0, Math.min(size, base.size - this.baseOffset));
		this.sectorSize = base.sectorSize;
	}

	async read(offset: number, length: number): Promise<Uint8Array> {
		if (offset < 0 || length < 0) throw new RangeError('negative slice read offset or length');
		if (offset >= this.size || length === 0) return new Uint8Array(0);
		const clamped = Math.min(length, this.size - offset);
		return this.base.read(this.baseOffset + offset, clamped);
	}
}

export const asBlockDevice = (source: File | Blob | Uint8Array | BlockDevice, sectorSize = 512): BlockDevice => {
	if (source instanceof Uint8Array) return new MemoryBlockDevice(source, sectorSize);
	if (typeof Blob !== 'undefined' && source instanceof Blob) return new BlobBlockDevice(source, sectorSize);
	return source as BlockDevice;
};
