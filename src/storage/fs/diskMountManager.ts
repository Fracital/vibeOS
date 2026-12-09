// Auto-detecting disk image mount manager.
// Inspects MBR/GPT partition tables (or raw superfloppy images), detects
// FAT16/FAT32, exFAT, ext2/ext3/ext4, and NTFS filesystems, and returns
// mountable DiskPartitionMount adapters ready for GVfsManager.
import {
	SliceBlockDevice,
	asBlockDevice,
	type BlockDevice,
	type DiskFilesystem,
	type DiskStat,
	type DiskStatfs,
} from './blockDevice';
import { ExfatFilesystem, probeExfat } from './exfat';
import { Ext4Filesystem, probeExt4 } from './ext4';
import { FatFilesystem, probeFat } from './fat32';
import { NtfsFilesystem, probeNtfs } from './ntfs';
import { parsePartitionTable, type PartitionEntry } from './partitionTable';

export type DetectedFsType = DiskStatfs['fsType'];

export interface DiskPartitionMount {
	readonly id: string;
	readonly imageName: string;
	readonly name: string;
	readonly label: string;
	readonly fsType: DetectedFsType;
	readonly partition: PartitionEntry | null;
	stat(path: string): Promise<DiskStat>;
	readdir(path: string): Promise<string[]>;
	readFile(path: string): Promise<Uint8Array>;
	statfs(): Promise<DiskStatfs>;
	unmount(): Promise<void>;
}

export const detectFilesystem = async (dev: BlockDevice): Promise<DetectedFsType | null> => {
	if (await probeNtfs(dev)) return 'ntfs';
	if (await probeExfat(dev)) return 'exfat';
	const ext = await probeExt4(dev);
	if (ext) return ext;
	const fat = await probeFat(dev);
	if (fat) return fat;
	return null;
};

export const openFilesystem = async (dev: BlockDevice): Promise<DiskFilesystem | null> => {
	const kind = await detectFilesystem(dev);
	if (!kind) return null;
	if (kind === 'ntfs') return NtfsFilesystem.open(dev);
	if (kind === 'exfat') return ExfatFilesystem.open(dev);
	if (kind === 'ext2' || kind === 'ext3' || kind === 'ext4') return Ext4Filesystem.open(dev);
	return FatFilesystem.open(dev);
};

const createMount = (
	imageName: string,
	fs: DiskFilesystem,
	partition: PartitionEntry | null,
	onUnmount?: () => void
): DiskPartitionMount => {
	let unmounted = false;
	const assertMounted = (): void => {
		if (unmounted) throw Object.assign(new Error('ENODEV: disk partition is unmounted'), { code: 'ENODEV' });
	};
	const partSuffix = partition ? `p${partition.index}` : 'raw';
	const displayLabel = fs.label || partition?.name || `${imageName} (${partSuffix})`;
	return {
		id: `disk:${imageName}:${partSuffix}`,
		imageName,
		name: displayLabel,
		label: fs.label,
		fsType: fs.fsType,
		partition,
		stat: async (path) => {
			assertMounted();
			return fs.stat(path);
		},
		readdir: async (path) => {
			assertMounted();
			return fs.readdir(path);
		},
		readFile: async (path) => {
			assertMounted();
			return fs.readFile(path);
		},
		statfs: async () => {
			assertMounted();
			return fs.statfs();
		},
		unmount: async () => {
			unmounted = true;
			onUnmount?.();
		},
	};
};

export const mountDiskImage = async (
	source: File | Blob | Uint8Array | BlockDevice,
	name = 'disk.img'
): Promise<DiskPartitionMount[]> => {
	const dev = asBlockDevice(source);
	const table = await parsePartitionTable(dev);
	const mounts: DiskPartitionMount[] = [];

	if (table.partitions.length > 0) {
		for (const part of table.partitions) {
			const slice = new SliceBlockDevice(dev, part.offsetBytes, part.sizeBytes);
			const fs = await openFilesystem(slice);
			if (fs) mounts.push(createMount(name, fs, part));
		}
		if (mounts.length > 0) return mounts;
	}

	// Fallback: superfloppy / raw unpartitioned filesystem image.
	const wholeFs = await openFilesystem(dev);
	if (wholeFs) {
		mounts.push(createMount(name, wholeFs, null));
	}
	return mounts;
};
