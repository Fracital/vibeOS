// Pure TypeScript ext2 / ext3 / ext4 filesystem reader.
// Supports 32/64-bit block group descriptors, extent trees (EXT4_EXTENTS_FL),
// direct/indirect block pointers, linear directories, and fast/slow symlinks.
import {
	diskErrno,
	normalizeDiskPath,
	type BlockDevice,
	type DiskFilesystem,
	type DiskStat,
	type DiskStatfs,
} from './blockDevice';

const EXT4_SUPER_MAGIC = 0xef53;
const EXT4_ROOT_INO = 2;
const EXT4_EXTENTS_FL = 0x00080000;
const EXT4_EXTENT_MAGIC = 0xf30a;
const EXT4_FEATURE_COMPAT_HAS_JOURNAL = 0x0004;
const EXT4_FEATURE_INCOMPAT_EXTENTS = 0x0040;
const EXT4_FEATURE_INCOMPAT_64BIT = 0x0080;

const S_IFMT = 0xf000;
const S_IFDIR = 0x4000;
const S_IFREG = 0x8000;
const S_IFLNK = 0xa000;

interface Ext4Inode {
	ino: number;
	mode: number;
	size: number;
	mtimeMs: number;
	flags: number;
	iBlock: Uint8Array;
}

interface Ext4DirEntry {
	inode: number;
	name: string;
	fileType: number;
}

const decoder = new TextDecoder();

const cString = (bytes: Uint8Array, start: number, maxLen: number): string => {
	let end = start;
	while (end < start + maxLen && bytes[end] !== 0) end++;
	return decoder.decode(bytes.subarray(start, end));
};

export const probeExt4 = async (dev: BlockDevice): Promise<'ext2' | 'ext3' | 'ext4' | null> => {
	if (dev.size < 2048) return null;
	const sb = await dev.read(1024, 1024);
	if (sb.length < 256) return null;
	const view = new DataView(sb.buffer, sb.byteOffset, sb.byteLength);
	if (view.getUint16(56, true) !== EXT4_SUPER_MAGIC) return null;
	const compat = view.getUint32(92, true);
	const incompat = view.getUint32(96, true);
	if ((incompat & (EXT4_FEATURE_INCOMPAT_EXTENTS | EXT4_FEATURE_INCOMPAT_64BIT)) !== 0) return 'ext4';
	if ((compat & EXT4_FEATURE_COMPAT_HAS_JOURNAL) !== 0) return 'ext3';
	return 'ext2';
};

export class Ext4Filesystem implements DiskFilesystem {
	readonly fsType: 'ext2' | 'ext3' | 'ext4';
	readonly label: string;
	private dev: BlockDevice;
	private blockSize: number;
	private blocksPerGroup: number;
	private inodesPerGroup: number;
	private inodeSize: number;
	private descSize: number;
	private is64Bit: boolean;
	private totalBlocks: number;
	private freeBlocks: number;
	private gdtOffset: number;

	private constructor(
		dev: BlockDevice,
		fsType: 'ext2' | 'ext3' | 'ext4',
		label: string,
		params: {
			blockSize: number;
			blocksPerGroup: number;
			inodesPerGroup: number;
			inodeSize: number;
			descSize: number;
			is64Bit: boolean;
			totalBlocks: number;
			freeBlocks: number;
			gdtOffset: number;
		}
	) {
		this.dev = dev;
		this.fsType = fsType;
		this.label = label;
		this.blockSize = params.blockSize;
		this.blocksPerGroup = params.blocksPerGroup;
		this.inodesPerGroup = params.inodesPerGroup;
		this.inodeSize = params.inodeSize;
		this.descSize = params.descSize;
		this.is64Bit = params.is64Bit;
		this.totalBlocks = params.totalBlocks;
		this.freeBlocks = params.freeBlocks;
		this.gdtOffset = params.gdtOffset;
	}

	static async open(dev: BlockDevice): Promise<Ext4Filesystem> {
		const detected = await probeExt4(dev);
		if (!detected) throw new Error('Not a valid ext2/ext3/ext4 filesystem');
		const sb = await dev.read(1024, 1024);
		const view = new DataView(sb.buffer, sb.byteOffset, sb.byteLength);
		const logBlockSize = view.getUint32(24, true);
		const blockSize = 1024 << logBlockSize;
		const blocksPerGroup = view.getUint32(32, true);
		const inodesPerGroup = view.getUint32(40, true);
		const revLevel = view.getUint32(76, true);
		const inodeSize = revLevel >= 1 ? view.getUint16(88, true) || 128 : 128;
		const incompat = view.getUint32(96, true);
		const is64Bit = (incompat & EXT4_FEATURE_INCOMPAT_64BIT) !== 0;
		const rawDescSize = view.getUint16(254, true);
		const descSize = is64Bit && rawDescSize >= 64 ? rawDescSize : 32;

		const blocksLo = view.getUint32(4, true);
		const blocksHi = is64Bit ? view.getUint32(336, true) : 0;
		const freeLo = view.getUint32(12, true);
		const freeHi = is64Bit ? view.getUint32(344, true) : 0;
		const label = cString(sb, 120, 16) || 'ext4 Volume';
		// For 1024-byte blocks, superblock is block 1 so GDT starts at block 2 (2048);
		// for >= 2048-byte blocks, superblock is inside block 0 so GDT starts at block 1.
		const gdtOffset = blockSize === 1024 ? 2048 : blockSize;

		return new Ext4Filesystem(dev, detected, label, {
			blockSize,
			blocksPerGroup,
			inodesPerGroup,
			inodeSize,
			descSize,
			is64Bit,
			totalBlocks: blocksHi * 0x100000000 + blocksLo,
			freeBlocks: freeHi * 0x100000000 + freeLo,
			gdtOffset,
		});
	}

	private async readBlock(blockNo: number): Promise<Uint8Array> {
		if (blockNo === 0) return new Uint8Array(this.blockSize);
		return this.dev.read(blockNo * this.blockSize, this.blockSize);
	}

	private async readInodeTableBlock(group: number): Promise<number> {
		const desc = await this.dev.read(this.gdtOffset + group * this.descSize, this.descSize);
		if (desc.length < 32) throw new Error('corrupt ext4 block group descriptor');
		const view = new DataView(desc.buffer, desc.byteOffset, desc.byteLength);
		const lo = view.getUint32(8, true);
		const hi = this.is64Bit && desc.length >= 44 ? view.getUint32(40, true) : 0;
		return hi * 0x100000000 + lo;
	}

	private async readInode(ino: number): Promise<Ext4Inode> {
		if (ino < 1) throw new Error('invalid ext4 inode number');
		const group = Math.floor((ino - 1) / this.inodesPerGroup);
		const index = (ino - 1) % this.inodesPerGroup;
		const tableBlock = await this.readInodeTableBlock(group);
		const offset = tableBlock * this.blockSize + index * this.inodeSize;
		const raw = await this.dev.read(offset, Math.min(this.inodeSize, 128));
		if (raw.length < 128) throw new Error('truncated ext4 inode');
		const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
		const mode = view.getUint16(0, true);
		const sizeLo = view.getUint32(4, true);
		const mtimeSec = view.getUint32(16, true);
		const flags = view.getUint32(32, true);
		const sizeHi = (mode & S_IFMT) === S_IFREG ? view.getUint32(108, true) : 0;
		const size = sizeHi * 0x100000000 + sizeLo;
		return {
			ino,
			mode,
			size,
			mtimeMs: mtimeSec * 1000,
			flags,
			iBlock: raw.slice(40, 100),
		};
	}

	private async collectExtentLeaves(
		nodeBytes: Uint8Array,
		out: { logicalBlock: number; length: number; physBlock: number; uninit: boolean }[]
	): Promise<void> {
		if (nodeBytes.length < 12) return;
		const view = new DataView(nodeBytes.buffer, nodeBytes.byteOffset, nodeBytes.byteLength);
		if (view.getUint16(0, true) !== EXT4_EXTENT_MAGIC) return;
		const entries = view.getUint16(2, true);
		const depth = view.getUint16(6, true);
		if (depth === 0) {
			for (let i = 0; i < entries; i++) {
				const off = 12 + i * 12;
				if (off + 12 > nodeBytes.length) break;
				const logicalBlock = view.getUint32(off, true);
				const rawLen = view.getUint16(off + 4, true);
				const uninit = rawLen > 32768;
				const length = uninit ? rawLen - 32768 : rawLen;
				const startHi = view.getUint16(off + 6, true);
				const startLo = view.getUint32(off + 8, true);
				const physBlock = startHi * 0x100000000 + startLo;
				out.push({ logicalBlock, length, physBlock, uninit });
			}
			return;
		}
		for (let i = 0; i < entries; i++) {
			const off = 12 + i * 12;
			if (off + 12 > nodeBytes.length) break;
			const leafLo = view.getUint32(off + 4, true);
			const leafHi = view.getUint16(off + 8, true);
			const childBlock = leafHi * 0x100000000 + leafLo;
			const childBytes = await this.readBlock(childBlock);
			await this.collectExtentLeaves(childBytes, out);
		}
	}

	private async readIndirectBlocks(blockNo: number, level: number, needed: number, out: number[]): Promise<void> {
		if (out.length >= needed) return;
		if (blockNo === 0) {
			const perBlock = this.blockSize / 4;
			const count = Math.min(needed - out.length, Math.pow(perBlock, level));
			for (let i = 0; i < count; i++) out.push(0);
			return;
		}
		const buf = await this.readBlock(blockNo);
		const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
		const count = Math.floor(buf.length / 4);
		for (let i = 0; i < count && out.length < needed; i++) {
			const ptr = view.getUint32(i * 4, true);
			if (level === 1) out.push(ptr);
			else await this.readIndirectBlocks(ptr, level - 1, needed, out);
		}
	}

	private async readInodeData(inode: Ext4Inode): Promise<Uint8Array> {
		if (inode.size === 0) return new Uint8Array(0);
		if ((inode.mode & S_IFMT) === S_IFLNK && inode.size <= 60) {
			return inode.iBlock.slice(0, inode.size);
		}

		const result = new Uint8Array(inode.size);
		if ((inode.flags & EXT4_EXTENTS_FL) !== 0) {
			const leaves: { logicalBlock: number; length: number; physBlock: number; uninit: boolean }[] = [];
			await this.collectExtentLeaves(inode.iBlock, leaves);
			for (const leaf of leaves) {
				if (leaf.uninit) continue;
				const dstOff = leaf.logicalBlock * this.blockSize;
				if (dstOff >= inode.size) continue;
				const maxBytes = Math.min(leaf.length * this.blockSize, inode.size - dstOff);
				const data = await this.dev.read(leaf.physBlock * this.blockSize, maxBytes);
				result.set(data, dstOff);
			}
			return result;
		}

		const totalBlocks = Math.ceil(inode.size / this.blockSize);
		const view = new DataView(inode.iBlock.buffer, inode.iBlock.byteOffset, 60);
		const blockList: number[] = [];
		for (let i = 0; i < 12 && blockList.length < totalBlocks; i++) {
			blockList.push(view.getUint32(i * 4, true));
		}
		if (blockList.length < totalBlocks) {
			await this.readIndirectBlocks(view.getUint32(48, true), 1, totalBlocks, blockList);
		}
		if (blockList.length < totalBlocks) {
			await this.readIndirectBlocks(view.getUint32(52, true), 2, totalBlocks, blockList);
		}
		if (blockList.length < totalBlocks) {
			await this.readIndirectBlocks(view.getUint32(56, true), 3, totalBlocks, blockList);
		}

		for (let i = 0; i < blockList.length; i++) {
			const dstOff = i * this.blockSize;
			const len = Math.min(this.blockSize, inode.size - dstOff);
			if (len <= 0) break;
			if (blockList[i] === 0) continue;
			const data = await this.dev.read(blockList[i] * this.blockSize, len);
			result.set(data, dstOff);
		}
		return result;
	}

	private async readDirectoryEntries(inode: Ext4Inode): Promise<Ext4DirEntry[]> {
		const raw = await this.readInodeData(inode);
		const entries: Ext4DirEntry[] = [];
		let off = 0;
		while (off + 8 <= raw.length) {
			const view = new DataView(raw.buffer, raw.byteOffset + off, 8);
			const ino = view.getUint32(0, true);
			const recLen = view.getUint16(4, true);
			const nameLen = raw[off + 6];
			const fileType = raw[off + 7];
			if (recLen < 8) break;
			if (ino !== 0 && nameLen > 0 && off + 8 + nameLen <= raw.length) {
				const name = decoder.decode(raw.subarray(off + 8, off + 8 + nameLen));
				if (name !== '.' && name !== '..') {
					entries.push({ inode: ino, name, fileType });
				}
			}
			off += recLen;
		}
		return entries;
	}

	private async resolveInode(path: string): Promise<Ext4Inode> {
		const norm = normalizeDiskPath(path);
		let current = await this.readInode(EXT4_ROOT_INO);
		if (norm === '/') return current;
		for (const part of norm.split('/').filter(Boolean)) {
			if ((current.mode & S_IFMT) !== S_IFDIR) throw diskErrno('ENOTDIR', norm);
			const entries = await this.readDirectoryEntries(current);
			const match = entries.find((e) => e.name === part);
			if (!match) throw diskErrno('ENOENT', norm);
			current = await this.readInode(match.inode);
		}
		return current;
	}

	async stat(path: string): Promise<DiskStat> {
		const inode = await this.resolveInode(path);
		const kind = inode.mode & S_IFMT;
		return {
			isFile: kind === S_IFREG,
			isDirectory: kind === S_IFDIR,
			isSymlink: kind === S_IFLNK,
			size: inode.size,
			mtimeMs: inode.mtimeMs,
			mode: inode.mode,
		};
	}

	async readdir(path: string): Promise<string[]> {
		const inode = await this.resolveInode(path);
		if ((inode.mode & S_IFMT) !== S_IFDIR) throw diskErrno('ENOTDIR', path);
		const entries = await this.readDirectoryEntries(inode);
		return entries.map((e) => e.name).sort();
	}

	async readFile(path: string): Promise<Uint8Array> {
		const inode = await this.resolveInode(path);
		if ((inode.mode & S_IFMT) === S_IFDIR) throw diskErrno('EISDIR', path);
		return this.readInodeData(inode);
	}

	async readlink(path: string): Promise<string> {
		const inode = await this.resolveInode(path);
		if ((inode.mode & S_IFMT) !== S_IFLNK) throw diskErrno('EINVAL', path, 'not a symlink');
		return decoder.decode(await this.readInodeData(inode));
	}

	async statfs(): Promise<DiskStatfs> {
		return {
			fsType: this.fsType,
			label: this.label,
			totalBytes: this.totalBlocks * this.blockSize,
			freeBytes: this.freeBlocks * this.blockSize,
			blockSize: this.blockSize,
		};
	}
}
