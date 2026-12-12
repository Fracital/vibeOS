// Auto-detecting disk image mount manager.
// Inspects MBR/GPT partition tables (or raw superfloppy images), detects
// FAT16/FAT32, exFAT, ext2/ext3/ext4, NTFS and ISO 9660 filesystems, and returns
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
import { Iso9660Filesystem, probeIso9660 } from './iso9660';
import { NtfsFilesystem, probeNtfs } from './ntfs';
import { parsePartitionTable, type PartitionEntry } from './partitionTable';
import { gvfsManager } from '../../gvfs/manager';
import type { GVfsBackend, GVfsStat, GVfsStatFs } from '../../gvfs/types';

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
	// after the others: an isohybrid image also carries an MBR, and its partition starts
	// at the ISO's own sector 0
	if (await probeIso9660(dev)) return 'iso9660';
	return null;
};

export const openFilesystem = async (dev: BlockDevice): Promise<DiskFilesystem | null> => {
	const kind = await detectFilesystem(dev);
	if (!kind) return null;
	if (kind === 'ntfs') return NtfsFilesystem.open(dev);
	if (kind === 'exfat') return ExfatFilesystem.open(dev);
	if (kind === 'ext2' || kind === 'ext3' || kind === 'ext4') return Ext4Filesystem.open(dev);
	if (kind === 'iso9660') return Iso9660Filesystem.open(dev);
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

// ---------------------------------------------------------------------------
// Unified live DiskMountManager (single source of truth for Disks, GVfs, Thunar)
// ---------------------------------------------------------------------------

export type DiskDriveKind = 'system' | 'gdrive' | 'image' | 'mtp';
export type DiskPartitionScheme =
	| 'GUID Partition Table'
	| 'Master Boot Record'
	| 'Cloud DriveFS'
	| 'MTP Storage'
	| 'ISO 9660'
	| 'No Partition Table';

export interface DiskPartitionInfo {
	id: string;
	index: number;
	label: string;
	device: string;
	backingDevice?: string;
	uuid: string;
	luksUuid?: string;
	partitionType: string;
	fsType: string;
	fsVersion: string;
	sizeBytes: number;
	usedBytes: number | null;
	freeBytes: number | null;
	offsetBytes: number;
	mounted: boolean;
	mountPoint: string | null;
	encrypted: boolean;
	locked: boolean;
	configured?: boolean;
	isFreeSpace?: boolean;
	readOnly?: boolean;
	gvfsKey?: string;
}

export interface DiskDriveInfo {
	id: string;
	kind: DiskDriveKind;
	title: string;
	device: string;
	subtitle: string;
	icon: string;
	iconName: string;
	model: string;
	serial: string;
	sizeBytes: number;
	partitioning: DiskPartitionScheme;
	partitions: DiskPartitionInfo[];
	removable?: boolean;
	fileRef?: File;
	usbDevice?: unknown;
}

export interface DiskVolumeStatFs {
	type: string;
	filesystemId: string;
	totalBytes: number;
	freeBytes: number;
	availableBytes: number;
	usedBytes: number;
	mountPoint: string;
	device: string;
	label: string;
	maxNameLength: number;
	capacityScope: 'origin' | 'mount' | 'shared-kernel';
}

export interface DiskIoCounters {
	reads: number;
	readsMerged: number;
	sectorsRead: number;
	readMs: number;
	writes: number;
	writesMerged: number;
	sectorsWritten: number;
	writeMs: number;
	ioInProgress: number;
	ioMs: number;
	weightedIoMs: number;
}

export interface DiskProcVolume {
	id: string;
	device: string;
	name: string;
	major: number;
	minor: number;
	mountPoint: string;
	fsType: string;
	readOnly: boolean;
	totalBytes: number;
	freeBytes: number;
	usedBytes: number;
	io: DiskIoCounters;
}

export interface DiskProcSnapshot {
	volumes: DiskProcVolume[];
}

export interface DiskSystemUsageUpdate {
	quotaBytes?: number;
	homeBytes?: number;
	homeFiles?: number;
	rootBytes?: number;
	rootFiles?: number;
}

export interface DiskEncryptionStateUpdate {
	state: 'idle' | 'encrypting' | 'decrypting' | 'paused';
	targetMode: 'plain' | 'encrypted';
	locked: boolean;
	initialized: boolean;
}

export interface DiskGoogleDriveStateUpdate {
	connected: boolean;
	mounted: boolean;
	email: string | null;
	displayName: string | null;
	quotaLimit: number | null;
	quotaUsage: number | null;
	vibeosFolderId: string | null;
}

export interface DiskMtpHandlers {
	mountStorage?: (storageId: string) => Promise<{ mountPoint: string; backend?: GVfsBackend }>;
	unmountStorage?: (storageId: string) => Promise<void>;
	disconnect?: () => Promise<void>;
}

const GPT_TYPE_LABELS: Readonly<Record<string, string>> = {
	'C12A7328-F81F-11D2-BA4B-00A0C93EC93B': 'EFI System',
	'EBD0A0A2-B9E5-4433-87C0-68B6B72699C7': 'Microsoft Basic Data',
	'0FC63DAF-8483-4772-8E79-3D69D8477DE4': 'Linux Filesystem',
	'0657FD6D-A4AB-43C4-84E5-0933C84B4F4F': 'Linux Swap',
	'933AC7E1-2EB4-4F13-B844-0E14E2AEF915': 'Linux Home',
	'CA7D7CCB-63ED-4C53-861C-1742536059CC': 'Linux LUKS',
	'48465300-0000-11AA-AA11-00306543ECAC': 'Apple HFS/HFS+',
};

const MBR_TYPE_LABELS: Readonly<Record<number, { type: string; fs: string }>> = {
	0x01: { type: 'FAT12', fs: 'FAT' },
	0x04: { type: 'FAT16 (<32M)', fs: 'FAT' },
	0x06: { type: 'FAT16', fs: 'FAT' },
	0x07: { type: 'HPFS/NTFS/exFAT', fs: 'NTFS' },
	0x0b: { type: 'W95 FAT32', fs: 'FAT' },
	0x0c: { type: 'W95 FAT32 (LBA)', fs: 'FAT' },
	0x0e: { type: 'W95 FAT16 (LBA)', fs: 'FAT' },
	0x82: { type: 'Linux Swap', fs: 'Swap' },
	0x83: { type: 'Linux Filesystem', fs: 'Ext4' },
	0x8e: { type: 'Linux LVM', fs: 'LVM2' },
	0xaf: { type: 'Apple HFS/HFS+', fs: 'HFS+' },
	0xef: { type: 'EFI System', fs: 'FAT' },
};

const formatDiskTitleSize = (bytes: number): string => {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
	const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
	let val = bytes;
	let i = 0;
	while (val >= 1000 && i < units.length - 1) {
		val /= 1000;
		i++;
	}
	if (i === 0) return `${Math.round(val)} B`;
	return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
};

const sanitizeMountSlug = (value: string): string =>
	value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'disk';

const normalizeMountPath = (path: string): string => {
	const collapsed = path.replace(/\/+/g, '/');
	return collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed;
};

const displayFsName = (fsType: DetectedFsType | string): { fsType: string; fsVersion: string } => {
	const lower = fsType.toLowerCase();
	if (lower === 'fat32') return { fsType: 'FAT', fsVersion: '32-bit version' };
	if (lower === 'fat16') return { fsType: 'FAT', fsVersion: '16-bit version' };
	if (lower === 'fat12') return { fsType: 'FAT', fsVersion: '12-bit version' };
	if (lower === 'exfat') return { fsType: 'exFAT', fsVersion: '1.0' };
	if (lower === 'ext4') return { fsType: 'Ext4', fsVersion: 'version 1.0' };
	if (lower === 'ext3') return { fsType: 'Ext3', fsVersion: 'version 1.0' };
	if (lower === 'ext2') return { fsType: 'Ext2', fsVersion: 'version 1.0' };
	if (lower === 'ntfs') return { fsType: 'NTFS', fsVersion: '3.1' };
	if (lower === 'iso 9660') return { fsType: 'ISO 9660', fsVersion: 'Joliet' };
	return { fsType: fsType || 'Unknown', fsVersion: 'Standard' };
};

const toGVfsStat = (st: DiskStat): GVfsStat => ({
	isFile: st.isFile,
	isDirectory: st.isDirectory,
	isSymlink: Boolean(st.isSymlink),
	size: st.size,
	mtimeMs: st.mtimeMs,
	atimeMs: st.mtimeMs,
	ctimeMs: st.mtimeMs,
	mode: st.mode ?? (st.isDirectory ? 0o040755 : 0o100644),
	uid: 1000,
	gid: 1000,
	ino: 1,
	nlink: st.isDirectory ? 2 : 1,
	rdev: 0,
	blksize: 4096,
	blocks: Math.ceil(st.size / 512),
});

const createDiskGVfsBackend = (
	mount: DiskPartitionMount,
	part: DiskPartitionInfo,
	friendlyPath: string,
	iconName: string,
	onExternalUnmount: () => void
): GVfsBackend => {
	let isMounted = true;
	return {
		scheme: 'disk',
		id: sanitizeMountSlug(part.id),
		get label() {
			return part.label || mount.name;
		},
		iconName,
		get mounted() {
			return isMounted;
		},
		removable: true,
		canEject: true,
		readOnly: true,
		friendlyMountPath: friendlyPath,
		async stat(relPath: string): Promise<GVfsStat> {
			const st = await mount.stat(relPath);
			return toGVfsStat(st);
		},
		async readdir(relPath: string): Promise<string[]> {
			return mount.readdir(relPath);
		},
		async readFile(relPath: string): Promise<Uint8Array> {
			return mount.readFile(relPath);
		},
		async statfs(): Promise<GVfsStatFs> {
			const sf = await mount.statfs();
			const used = Math.max(0, sf.totalBytes - sf.freeBytes);
			part.sizeBytes = sf.totalBytes || part.sizeBytes;
			part.usedBytes = used;
			part.freeBytes = sf.freeBytes;
			return {
				type: sf.fsType,
				totalBytes: sf.totalBytes,
				freeBytes: sf.freeBytes,
				availableBytes: sf.freeBytes,
				usedBytes: used,
				filesystemId: mount.id,
				maxNameLength: 255,
				capacityScope: 'mount',
			};
		},
		async unmount(): Promise<void> {
			if (!isMounted) return;
			isMounted = false;
			await mount.unmount();
			onExternalUnmount();
		},
	};
};

export class DiskMountManager {
	private systemUsage = {
		quotaBytes: 64 * 1000 * 1000 * 1000,
		homeBytes: 24 * 1000 * 1000,
		homeFiles: 0,
		rootBytes: 185 * 1000 * 1000,
		rootFiles: 0,
	};

	private encState: DiskEncryptionStateUpdate = {
		state: 'idle',
		targetMode: 'plain',
		locked: false,
		initialized: false,
	};

	private gdriveState: DiskGoogleDriveStateUpdate = {
		connected: false,
		mounted: false,
		email: null,
		displayName: null,
		quotaLimit: null,
		quotaUsage: null,
		vibeosFolderId: null,
	};

	private systemLabels: Record<string, string> = {
		vda1: 'EFI System',
		vda2: 'vibeOS Root',
		vda3: 'vibeOS',
	};

	private imageDrives: DiskDriveInfo[] = [];
	private mtpDrives: DiskDriveInfo[] = [];
	private readonly imageMounts = new Map<string, DiskPartitionMount>();
	private readonly mtpHandlers = new Map<string, DiskMtpHandlers>();
	private readonly ioByDevice = new Map<string, DiskIoCounters>();
	private readonly listeners = new Set<(drives: DiskDriveInfo[]) => void>();
	private loopCounter = 0;
	private lastStorageEstimateAt = 0;
	private storageEstimatePending = false;

	constructor() {
		gvfsManager.attachDiskManager(this);
	}

	private buildSystemDrive(): DiskDriveInfo {
		const totalDisk = Math.max(this.systemUsage.quotaBytes, 4 * 1000 * 1000 * 1000);
		const efiSize = 512 * 1000 * 1000;
		const rootSize = Math.max(1000 * 1000 * 1000, Math.round((totalDisk - efiSize) * 0.25));
		const homeSize = Math.max(512 * 1000 * 1000, totalDisk - efiSize - rootSize);

		const isEncrypted =
			this.encState.initialized &&
			(this.encState.targetMode === 'encrypted' ||
				this.encState.state === 'encrypting' ||
				this.encState.locked);

		const efiUsed = Math.min(efiSize, 34 * 1000 * 1000);
		const rootUsed = Math.min(rootSize, Math.max(4096, this.systemUsage.rootBytes));
		const homeUsed = Math.min(homeSize, Math.max(4096, this.systemUsage.homeBytes));

		return {
			id: 'vibeos-sys',
			kind: 'system',
			title: `${formatDiskTitleSize(totalDisk)} Disk`,
			device: '/dev/vda',
			subtitle: 'vibeOS Virtual NVMe',
			icon: 'devices/32/drive-harddisk.png',
			iconName: 'drive-harddisk',
			model: 'vibeOS Virtual NVMe (OPFS)',
			serial: 'VIBEOS-OPFS-0001-NVME',
			sizeBytes: totalDisk,
			partitioning: 'GUID Partition Table',
			partitions: [
				{
					id: 'vda1',
					index: 1,
					label: this.systemLabels.vda1,
					device: '/dev/vda1',
					uuid: '4A6F-91C2',
					partitionType: 'EFI System',
					fsType: 'FAT',
					fsVersion: '32-bit version',
					sizeBytes: efiSize,
					usedBytes: efiUsed,
					freeBytes: Math.max(0, efiSize - efiUsed),
					offsetBytes: 1024 * 1024,
					mounted: true,
					mountPoint: '/boot/efi',
					encrypted: false,
					locked: false,
					configured: true,
				},
				{
					id: 'vda2',
					index: 2,
					label: this.systemLabels.vda2,
					device: '/dev/vda2',
					uuid: '9b4e2f10-3a7c-4d91-a801-7e5c2b90a102',
					partitionType: 'Linux Filesystem',
					fsType: 'Ext4',
					fsVersion: 'version 1.0',
					sizeBytes: rootSize,
					usedBytes: rootUsed,
					freeBytes: Math.max(0, rootSize - rootUsed),
					offsetBytes: 1024 * 1024 + efiSize,
					mounted: true,
					mountPoint: '/',
					encrypted: false,
					locked: false,
					configured: true,
				},
				{
					id: 'vda3',
					index: 3,
					label: this.systemLabels.vda3,
					device: isEncrypted ? '/dev/mapper/vibeos-home' : '/dev/vda3',
					backingDevice: '/dev/vda3',
					uuid: 'e31c8a04-7f22-4c19-9b44-2d8a6f01c303',
					luksUuid: '7c2e9f14-8a30-4b65-b109-4e7a3d20f8a1',
					partitionType: isEncrypted ? 'Linux LUKS' : 'Linux Filesystem',
					fsType: 'Ext4',
					fsVersion: 'version 1.0',
					sizeBytes: homeSize,
					usedBytes: homeUsed,
					freeBytes: Math.max(0, homeSize - homeUsed),
					offsetBytes: 1024 * 1024 + efiSize + rootSize,
					mounted: !this.encState.locked,
					mountPoint: this.encState.locked ? null : '/home/user',
					encrypted: isEncrypted,
					locked: this.encState.locked,
					configured: true,
				},
			],
		};
	}

	private buildGoogleDrive(): DiskDriveInfo {
		const gdQuota = this.gdriveState.quotaLimit ?? 15 * 1000 * 1000 * 1000;
		const gdUsed = this.gdriveState.connected ? (this.gdriveState.quotaUsage ?? 0) : null;
		const gdFree = gdUsed !== null ? Math.max(0, gdQuota - gdUsed) : null;
		return {
			id: 'gdrive',
			kind: 'gdrive',
			title: 'Google Drive',
			device: '/mnt/gdrive',
			subtitle: this.gdriveState.email ?? (this.gdriveState.mounted ? 'Mounted Cloud Storage' : 'Cloud DriveFS'),
			icon: 'places/24/network-workgroup.png',
			iconName: 'network-server',
			model: 'Google Drive Cloud Storage (DriveFS)',
			serial: this.gdriveState.email ?? 'Not signed in',
			sizeBytes: gdQuota,
			partitioning: 'Cloud DriveFS',
			partitions: [
				{
					id: 'gdrive-root',
					index: 1,
					label: this.gdriveState.displayName ? `${this.gdriveState.displayName} Drive` : 'My Drive',
					device: '/mnt/gdrive',
					uuid: this.gdriveState.vibeosFolderId ?? 'GDRIVE-CLOUD-FS',
					partitionType: 'Cloud DriveFS',
					fsType: 'DriveFS',
					fsVersion: 'v3 API',
					sizeBytes: gdQuota,
					usedBytes: gdUsed,
					freeBytes: gdFree,
					offsetBytes: 0,
					mounted: this.gdriveState.mounted,
					mountPoint: this.gdriveState.mounted ? '/mnt/gdrive' : null,
					encrypted: false,
					locked: false,
					configured: this.gdriveState.connected,
				},
			],
		};
	}

	getDrives(): DiskDriveInfo[] {
		return [this.buildSystemDrive(), this.buildGoogleDrive(), ...this.imageDrives, ...this.mtpDrives];
	}

	getDrive(id: string): DiskDriveInfo | undefined {
		return this.getDrives().find((d) => d.id === id);
	}

	getMountedVolumes(): Array<{ drive: DiskDriveInfo; partition: DiskPartitionInfo }> {
		const result: Array<{ drive: DiskDriveInfo; partition: DiskPartitionInfo }> = [];
		for (const drive of this.getDrives()) {
			for (const partition of drive.partitions) {
				if (partition.mounted && partition.mountPoint && !partition.isFreeSpace) {
					result.push({ drive, partition });
				}
			}
		}
		return result;
	}

	getMountedVolumeStatFs(): DiskVolumeStatFs[] {
		const list: DiskVolumeStatFs[] = [];
		for (const { drive, partition } of this.getMountedVolumes()) {
			if (!partition.mountPoint) continue;
			const total = Math.max(0, partition.sizeBytes);
			const used = partition.usedBytes !== null ? Math.min(total, Math.max(0, partition.usedBytes)) : 0;
			const free = partition.freeBytes !== null ? Math.max(0, partition.freeBytes) : Math.max(0, total - used);
			list.push({
				type: partition.fsType.toLowerCase(),
				filesystemId: partition.gvfsKey ? `gvfs:${partition.gvfsKey}` : `${drive.id}:${partition.id}`,
				totalBytes: total,
				freeBytes: free,
				availableBytes: free,
				usedBytes: used,
				mountPoint: normalizeMountPath(partition.mountPoint),
				device: partition.device,
				label: partition.label,
				maxNameLength: 255,
				capacityScope: drive.kind === 'system' ? 'origin' : 'mount',
			});
		}
		return list;
	}

	getStatFsForPath(absPath: string): DiskVolumeStatFs | null {
		const target = normalizeMountPath(absPath);
		let best: DiskVolumeStatFs | null = null;
		let bestLen = -1;
		for (const vol of this.getMountedVolumeStatFs()) {
			const mp = vol.mountPoint;
			const matches =
				mp === '/'
					? target.startsWith('/')
					: target === mp || target.startsWith(mp + '/');
			if (matches && mp.length > bestLen) {
				best = vol;
				bestLen = mp.length;
			}
		}
		return best;
	}

	private ioCountersFor(deviceKey: string): DiskIoCounters {
		let counters = this.ioByDevice.get(deviceKey);
		if (!counters) {
			counters = {
				reads: 0,
				readsMerged: 0,
				sectorsRead: 0,
				readMs: 0,
				writes: 0,
				writesMerged: 0,
				sectorsWritten: 0,
				writeMs: 0,
				ioInProgress: 0,
				ioMs: 0,
				weightedIoMs: 0,
			};
			this.ioByDevice.set(deviceKey, counters);
		}
		return counters;
	}

	recordIo(absPath: string, opts: { readBytes?: number; writeBytes?: number; durationMs?: number }): void {
		const readBytes = opts.readBytes ?? 0;
		const writeBytes = opts.writeBytes ?? 0;
		if (readBytes <= 0 && writeBytes <= 0) return;
		const vol = this.getStatFsForPath(absPath);
		const deviceKey = vol ? vol.device : '/dev/vda3';
		const counters = this.ioCountersFor(deviceKey);
		const ms = Math.max(0, Math.round(opts.durationMs ?? 0));
		if (readBytes > 0) {
			counters.reads += 1;
			counters.sectorsRead += Math.max(1, Math.ceil(readBytes / 512));
			counters.readMs += ms;
		}
		if (writeBytes > 0) {
			counters.writes += 1;
			counters.sectorsWritten += Math.max(1, Math.ceil(writeBytes / 512));
			counters.writeMs += ms;
		}
		counters.ioMs += Math.max(1, ms);
		counters.weightedIoMs += Math.max(1, ms);
	}

	private refreshStorageEstimate(): void {
		const now = Date.now();
		if (this.storageEstimatePending || now - this.lastStorageEstimateAt < 5000) return;
		const storage = globalThis.navigator?.storage;
		if (!storage || typeof storage.estimate !== 'function') return;
		this.storageEstimatePending = true;
		this.lastStorageEstimateAt = now;
		storage
			.estimate()
			.then((est) => {
				const update: DiskSystemUsageUpdate = {};
				if (typeof est.quota === 'number' && est.quota > 0) {
					update.quotaBytes = est.quota;
				}
				if (typeof est.usage === 'number' && est.usage > 0 && est.usage > this.systemUsage.homeBytes) {
					update.homeBytes = est.usage;
				}
				if (update.quotaBytes !== undefined || update.homeBytes !== undefined) {
					this.updateSystemUsage(update);
				}
			})
			.catch(() => undefined)
			.finally(() => {
				this.storageEstimatePending = false;
			});
	}

	getDiskSnapshot(): DiskProcSnapshot {
		this.refreshStorageEstimate();
		const volumes: DiskProcVolume[] = [];
		let extraMinor = 17;
		const normalizeLinuxFs = (fsType: string): string => {
			const lower = fsType.trim().toLowerCase();
			if (lower === 'fat' || lower === 'fat32' || lower === 'fat16' || lower === 'fat12') return 'vfat';
			if (lower === 'ext4' || lower === 'ext3' || lower === 'ext2') return lower;
			if (lower === 'exfat') return 'exfat';
			if (lower === 'ntfs') return 'ntfs';
			if (lower === 'iso 9660' || lower === 'iso9660') return 'iso9660';
			if (lower === 'drivefs') return 'fuse.drivefs';
			if (lower === 'mtp' || lower === 'mtpfs') return 'fuse.mtpfs';
			return lower.replace(/\s+/g, '') || 'ext4';
		};
		for (const { drive, partition } of this.getMountedVolumes()) {
			if (!partition.mountPoint) continue;
			const mountPoint = normalizeMountPath(partition.mountPoint);
			const totalBytes = Math.max(0, partition.sizeBytes);
			const usedBytes = partition.usedBytes !== null ? Math.min(totalBytes, Math.max(0, partition.usedBytes)) : 0;
			const freeBytes = partition.freeBytes !== null ? Math.max(0, partition.freeBytes) : Math.max(0, totalBytes - usedBytes);
			let major = 254;
			let minor = extraMinor;
			let name = partition.id;
			if (drive.kind === 'system') {
				major = 254;
				minor = Math.max(1, partition.index);
				name = `vda${minor}`;
			} else if (drive.kind === 'image') {
				const devName = partition.device.replace(/^\/dev\//, '');
				const m = /^loop(\d+)(?:p(\d+))?$/.exec(devName);
				major = 7;
				minor = m ? Number(m[1]) * 16 + (m[2] ? Number(m[2]) : 0) : extraMinor++;
				name = devName || `loop${minor}`;
			} else if (drive.kind === 'gdrive') {
				major = 254;
				minor = 16;
				name = 'gdrive';
			} else {
				major = 254;
				minor = extraMinor++;
				name = `mtp${minor - 17}`;
			}
			const io = { ...this.ioCountersFor(partition.device) };
			volumes.push({
				id: `${drive.id}:${partition.id}`,
				device: partition.device,
				name,
				major,
				minor,
				mountPoint,
				fsType: normalizeLinuxFs(partition.fsType),
				readOnly: Boolean(partition.readOnly),
				totalBytes,
				freeBytes,
				usedBytes,
				io,
			});
		}
		return { volumes };
	}

	updateSystemUsage(update: DiskSystemUsageUpdate): void {
		let changed = false;
		if (typeof update.quotaBytes === 'number' && update.quotaBytes > 0 && update.quotaBytes !== this.systemUsage.quotaBytes) {
			this.systemUsage.quotaBytes = update.quotaBytes;
			changed = true;
		}
		if (typeof update.homeBytes === 'number' && update.homeBytes !== this.systemUsage.homeBytes) {
			this.systemUsage.homeBytes = update.homeBytes;
			changed = true;
		}
		if (typeof update.homeFiles === 'number' && update.homeFiles !== this.systemUsage.homeFiles) {
			this.systemUsage.homeFiles = update.homeFiles;
			changed = true;
		}
		if (typeof update.rootBytes === 'number' && update.rootBytes !== this.systemUsage.rootBytes) {
			this.systemUsage.rootBytes = update.rootBytes;
			changed = true;
		}
		if (typeof update.rootFiles === 'number' && update.rootFiles !== this.systemUsage.rootFiles) {
			this.systemUsage.rootFiles = update.rootFiles;
			changed = true;
		}
		if (changed) this.emit();
	}

	updateEncryptionState(update: DiskEncryptionStateUpdate): void {
		if (
			this.encState.state === update.state &&
			this.encState.targetMode === update.targetMode &&
			this.encState.locked === update.locked &&
			this.encState.initialized === update.initialized
		) {
			return;
		}
		this.encState = { ...update };
		this.emit();
	}

	updateGoogleDriveState(update: DiskGoogleDriveStateUpdate): void {
		if (
			this.gdriveState.connected === update.connected &&
			this.gdriveState.mounted === update.mounted &&
			this.gdriveState.email === update.email &&
			this.gdriveState.displayName === update.displayName &&
			this.gdriveState.quotaLimit === update.quotaLimit &&
			this.gdriveState.quotaUsage === update.quotaUsage &&
			this.gdriveState.vibeosFolderId === update.vibeosFolderId
		) {
			return;
		}
		this.gdriveState = { ...update };
		this.emit();
	}

	async attachDiskImage(file: File): Promise<DiskDriveInfo> {
		const loopIndex = this.loopCounter++;
		const driveId = `img-${loopIndex}`;
		const devBase = `/dev/loop${loopIndex}`;
		const dev = asBlockDevice(file);
		const table = await parsePartitionTable(dev);
		const mounts = await mountDiskImage(file, file.name);

		let partitioning: DiskPartitionScheme =
			table.scheme === 'gpt'
				? 'GUID Partition Table'
				: table.scheme === 'mbr'
					? 'Master Boot Record'
					: 'No Partition Table';
		const partitions: DiskPartitionInfo[] = [];

		// Check ISO 9660 primary volume descriptor at sector 16 when no GPT/MBR table.
		let isIso = false;
		if (table.partitions.length === 0 && file.size >= 32774) {
			const buf = await dev.read(32768, 128);
			const cd001 = String.fromCharCode(buf[1], buf[2], buf[3], buf[4], buf[5]);
			if (cd001 === 'CD001') {
				isIso = true;
				partitioning = 'ISO 9660';
				const rawLabel = Array.from(buf.slice(40, 72), (b) =>
					b >= 32 && b < 127 ? String.fromCharCode(b) : ' '
				)
					.join('')
					.trim();
				partitions.push({
					id: `loop${loopIndex}p1`,
					index: 1,
					label: rawLabel || file.name.replace(/\.[^.]+$/, ''),
					device: devBase,
					uuid: `ISO9660-${file.size.toString(16).toUpperCase()}`,
					partitionType: 'ISO 9660 Optical Image',
					fsType: 'ISO 9660',
					fsVersion: 'Joliet',
					sizeBytes: file.size,
					usedBytes: file.size,
					freeBytes: 0,
					offsetBytes: 0,
					mounted: false,
					mountPoint: null,
					encrypted: false,
					locked: false,
					readOnly: true,
				});
			}
		}

		if (!isIso && table.partitions.length > 0) {
			for (let i = 0; i < table.partitions.length; i++) {
				const entry = table.partitions[i];
				const partId = `loop${loopIndex}p${entry.index}`;
				const matchedMount = mounts.find((m) => m.partition?.index === entry.index) ?? null;
				let usedBytes: number | null = null;
				let freeBytes: number | null = null;
				let fsLabel = entry.name || `Partition ${entry.index}`;
				let fsDisplay = { fsType: 'Unknown', fsVersion: 'Standard' };

				if (matchedMount) {
					this.imageMounts.set(`${driveId}:${partId}`, matchedMount);
					if (matchedMount.label) fsLabel = matchedMount.label;
					fsDisplay = displayFsName(matchedMount.fsType);
					try {
						const sf = await matchedMount.statfs();
						freeBytes = sf.freeBytes;
						usedBytes = Math.max(0, (sf.totalBytes || entry.sizeBytes) - sf.freeBytes);
					} catch {
						// leave usage null if statfs fails
					}
				} else if (entry.typeCode !== undefined && MBR_TYPE_LABELS[entry.typeCode]) {
					fsDisplay = displayFsName(MBR_TYPE_LABELS[entry.typeCode].fs);
				}

				const partType =
					(entry.typeGuid && GPT_TYPE_LABELS[entry.typeGuid.toUpperCase()]) ||
					(entry.typeCode !== undefined && MBR_TYPE_LABELS[entry.typeCode]?.type) ||
					(entry.scheme === 'gpt' ? 'Linux Filesystem' : 'MBR Partition');

				partitions.push({
					id: partId,
					index: entry.index,
					label: fsLabel,
					device: `${devBase}p${entry.index}`,
					uuid: entry.uniqueGuid || `LOOP-${loopIndex}-${String(entry.index).padStart(2, '0')}`,
					partitionType: partType,
					fsType: fsDisplay.fsType,
					fsVersion: fsDisplay.fsVersion,
					sizeBytes: entry.sizeBytes,
					usedBytes,
					freeBytes,
					offsetBytes: entry.offsetBytes,
					mounted: false,
					mountPoint: null,
					encrypted: fsDisplay.fsType === 'LUKS',
					locked: fsDisplay.fsType === 'LUKS',
					configured: entry.bootable,
					readOnly: true,
				});
			}
		} else if (!isIso) {
			const partId = `loop${loopIndex}p1`;
			const rawMount = mounts[0] ?? null;
			let usedBytes: number | null = null;
			let freeBytes: number | null = null;
			let fsDisplay = { fsType: 'Raw Image', fsVersion: 'Standard' };
			let label = file.name.replace(/\.[^.]+$/, '');
			if (rawMount) {
				this.imageMounts.set(`${driveId}:${partId}`, rawMount);
				if (rawMount.label) label = rawMount.label;
				fsDisplay = displayFsName(rawMount.fsType);
				try {
					const sf = await rawMount.statfs();
					freeBytes = sf.freeBytes;
					usedBytes = Math.max(0, (sf.totalBytes || file.size) - sf.freeBytes);
				} catch {
					// keep null
				}
			}
			partitions.push({
				id: partId,
				index: 1,
				label,
				device: devBase,
				uuid: `LOOP-${loopIndex}-${file.size.toString(16).toUpperCase()}`,
				partitionType: 'Unpartitioned Volume',
				fsType: fsDisplay.fsType,
				fsVersion: fsDisplay.fsVersion,
				sizeBytes: file.size,
				usedBytes,
				freeBytes,
				offsetBytes: 0,
				mounted: false,
				mountPoint: null,
				encrypted: false,
				locked: false,
				readOnly: true,
			});
		}

		const drive: DiskDriveInfo = {
			id: driveId,
			kind: 'image',
			title: `${formatDiskTitleSize(file.size)} Loop Device`,
			device: devBase,
			subtitle: file.name,
			icon: isIso || file.name.toLowerCase().endsWith('.iso')
				? 'devices/32/drive-optical.png'
				: 'devices/32/drive-removable-media.png',
			iconName: isIso || file.name.toLowerCase().endsWith('.iso') ? 'drive-optical' : 'drive-removable-media',
			model: `Loop Device (${file.name})`,
			serial: `LOOP-${loopIndex.toString().padStart(4, '0')}`,
			sizeBytes: file.size,
			partitioning,
			partitions,
			removable: true,
			fileRef: file,
		};

		this.imageDrives = [...this.imageDrives, drive];
		this.emit();
		return drive;
	}

	registerMtpDrive(drive: DiskDriveInfo, handlers?: DiskMtpHandlers): void {
		this.mtpDrives = [...this.mtpDrives.filter((d) => d.id !== drive.id), drive];
		if (handlers) this.mtpHandlers.set(drive.id, handlers);
		this.emit();
	}

	async mountPartition(driveId: string, partId: string): Promise<{ mountPoint: string; gvfsKey?: string }> {
		const imageDrive = this.imageDrives.find((d) => d.id === driveId);
		if (imageDrive) {
			const part = imageDrive.partitions.find((p) => p.id === partId);
			if (!part || part.isFreeSpace) throw new Error('Partition not found');
			if (part.mounted && part.mountPoint) {
				return { mountPoint: part.mountPoint, gvfsKey: part.gvfsKey };
			}
			const friendlyPath = `/mnt/${sanitizeMountSlug(part.id)}`;
			const backingMount = this.imageMounts.get(`${driveId}:${partId}`);
			if (backingMount) {
				const backend = createDiskGVfsBackend(
					backingMount,
					part,
					friendlyPath,
					imageDrive.iconName,
					() => {
						part.mounted = false;
						part.mountPoint = null;
						part.gvfsKey = undefined;
						this.emit();
					}
				);
				const gvfsMount = gvfsManager.mount(backend, { friendlyPath });
				part.mounted = true;
				part.mountPoint = gvfsMount.friendlyPath ?? gvfsMount.mountPath;
				part.gvfsKey = gvfsMount.key;
			} else {
				part.mounted = true;
				part.mountPoint = friendlyPath;
			}
			this.emit();
			return { mountPoint: part.mountPoint, gvfsKey: part.gvfsKey };
		}

		const mtpDrive = this.mtpDrives.find((d) => d.id === driveId);
		if (mtpDrive) {
			const part = mtpDrive.partitions.find((p) => p.id === partId);
			if (!part) throw new Error('Storage not found');
			const handlers = this.mtpHandlers.get(driveId);
			let mp = `/mnt/mtp-${sanitizeMountSlug(partId)}`;
			if (handlers?.mountStorage) {
				const res = await handlers.mountStorage(partId);
				mp = res.mountPoint;
				if (res.backend) {
					const gvfsMount = gvfsManager.mount(res.backend, { friendlyPath: mp });
					part.gvfsKey = gvfsMount.key;
					mp = gvfsMount.friendlyPath ?? gvfsMount.mountPath;
				}
			}
			part.mounted = true;
			part.mountPoint = mp;
			this.emit();
			return { mountPoint: mp, gvfsKey: part.gvfsKey };
		}

		throw new Error('Drive cannot be mounted via DiskMountManager');
	}

	async unmountPartition(driveId: string, partId: string): Promise<void> {
		const imageDrive = this.imageDrives.find((d) => d.id === driveId);
		if (imageDrive) {
			const part = imageDrive.partitions.find((p) => p.id === partId);
			if (!part) return;
			const gvfsKey = part.gvfsKey;
			part.mounted = false;
			part.mountPoint = null;
			part.gvfsKey = undefined;
			if (gvfsKey) {
				await gvfsManager.unmount(gvfsKey).catch(() => {});
			}
			this.emit();
			return;
		}

		const mtpDrive = this.mtpDrives.find((d) => d.id === driveId);
		if (mtpDrive) {
			const part = mtpDrive.partitions.find((p) => p.id === partId);
			if (!part) return;
			const gvfsKey = part.gvfsKey;
			part.mounted = false;
			part.mountPoint = null;
			part.gvfsKey = undefined;
			if (gvfsKey) {
				await gvfsManager.unmount(gvfsKey).catch(() => {});
			}
			const handlers = this.mtpHandlers.get(driveId);
			if (handlers?.unmountStorage) {
				await handlers.unmountStorage(partId).catch(() => {});
			}
			this.emit();
		}
	}

	async detachDrive(driveId: string): Promise<void> {
		const imageDrive = this.imageDrives.find((d) => d.id === driveId);
		if (imageDrive) {
			for (const part of imageDrive.partitions) {
				if (part.mounted) await this.unmountPartition(driveId, part.id);
				this.imageMounts.delete(`${driveId}:${part.id}`);
			}
			this.imageDrives = this.imageDrives.filter((d) => d.id !== driveId);
			this.emit();
			return;
		}

		const mtpDrive = this.mtpDrives.find((d) => d.id === driveId);
		if (mtpDrive) {
			for (const part of mtpDrive.partitions) {
				if (part.mounted) await this.unmountPartition(driveId, part.id);
			}
			const handlers = this.mtpHandlers.get(driveId);
			if (handlers?.disconnect) await handlers.disconnect().catch(() => {});
			this.mtpHandlers.delete(driveId);
			this.mtpDrives = this.mtpDrives.filter((d) => d.id !== driveId);
			this.emit();
		}
	}

	editPartitionLabel(driveId: string, partId: string, newLabel: string): void {
		const trimmed = newLabel.trim();
		if (!trimmed) return;
		if (driveId === 'vibeos-sys') {
			this.systemLabels[partId] = trimmed;
			this.emit();
			return;
		}
		const drive =
			this.imageDrives.find((d) => d.id === driveId) ??
			this.mtpDrives.find((d) => d.id === driveId);
		const part = drive?.partitions.find((p) => p.id === partId);
		if (part) {
			part.label = trimmed;
			this.emit();
		}
	}

	async formatPartition(
		driveId: string,
		partId: string | null,
		opts: { label: string; fsType: string }
	): Promise<void> {
		const drive = this.imageDrives.find((d) => d.id === driveId);
		if (!drive) return;
		const display = displayFsName(opts.fsType);
		if (partId) {
			const part = drive.partitions.find((p) => p.id === partId);
			if (!part) return;
			if (part.mounted) await this.unmountPartition(driveId, partId);
			part.label = opts.label.trim() || part.label;
			part.fsType = display.fsType;
			part.fsVersion = display.fsVersion;
			part.usedBytes = 0;
			part.freeBytes = part.sizeBytes;
			part.isFreeSpace = false;
			this.emit();
			return;
		}
		for (const p of drive.partitions) {
			if (p.mounted) await this.unmountPartition(driveId, p.id);
			this.imageMounts.delete(`${driveId}:${p.id}`);
		}
		drive.partitions = [
			{
				id: `${drive.id}-p1`,
				index: 1,
				label: opts.label.trim() || 'New Volume',
				device: `${drive.device}p1`,
				uuid: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().toUpperCase() : `FMT-${Date.now()}`,
				partitionType: display.fsType === 'Ext4' ? 'Linux Filesystem' : 'Microsoft Basic Data',
				fsType: display.fsType,
				fsVersion: display.fsVersion,
				sizeBytes: drive.sizeBytes,
				usedBytes: 0,
				freeBytes: drive.sizeBytes,
				offsetBytes: 1024 * 1024,
				mounted: false,
				mountPoint: null,
				encrypted: false,
				locked: false,
			},
		];
		this.emit();
	}

	async deletePartition(driveId: string, partId: string): Promise<void> {
		const drive = this.imageDrives.find((d) => d.id === driveId);
		if (!drive) return;
		const part = drive.partitions.find((p) => p.id === partId);
		if (!part || part.isFreeSpace) return;
		if (part.mounted) await this.unmountPartition(driveId, partId);
		this.imageMounts.delete(`${driveId}:${partId}`);
		part.isFreeSpace = true;
		part.label = 'Free Space';
		part.fsType = 'Unallocated';
		part.fsVersion = '';
		part.mounted = false;
		part.mountPoint = null;
		part.usedBytes = null;
		part.freeBytes = null;
		this.emit();
	}

	subscribe(listener: (drives: DiskDriveInfo[]) => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private emit(): void {
		const snapshot = this.getDrives();
		for (const listener of this.listeners) {
			try {
				listener(snapshot);
			} catch {
				// isolate subscriber errors
			}
		}
	}
}

export const diskMountManager = new DiskMountManager();
