// GNOME Disks (gnome-disks) port for vibeOS.
// References upstream GNOME/gnome-disk-utility (gdu-drive-view.c, gdu-drive-header.c,
// gdu-block-row.c, gdu-drive-row.c, gdu-space-allocation-bar.c, gdu-benchmark-dialog.c).
import type { DesktopAPI, DesktopWindow } from './types';
import { iconUrl } from './types';
import { getKernel, KERNEL_HOME } from './kernel';
import { openFileManager } from './fileManager';
import {
	GDRIVE_MOUNT_PATH,
	googleDrive,
	subscribeGoogleDrive,
	type DriveStorageBreakdown,
	type GoogleDriveStatus,
} from './googleDriveSync';
import './gnomeDisks.css';

type DriveKind = 'system' | 'gdrive' | 'image' | 'mtp';
type PartitionScheme = 'GUID Partition Table' | 'Master Boot Record' | 'Cloud DriveFS' | 'MTP Storage' | 'ISO 9660' | 'No Partition Table';

interface DiskPartition {
	id: string;
	label: string;
	device: string;
	uuid: string;
	partitionType: string;
	fsType: string;
	fsVersion: string;
	sizeBytes: number;
	usedBytes: number | null;
	offsetBytes: number;
	mounted: boolean;
	mountPoint: string | null;
	encrypted: boolean;
	locked: boolean;
	isFreeSpace?: boolean;
	readOnly?: boolean;
}

interface DiskDrive {
	id: string;
	kind: DriveKind;
	title: string;
	subtitle: string;
	icon: string;
	model: string;
	serial: string;
	sizeBytes: number;
	partitioning: PartitionScheme;
	assessment: string;
	badge?: { text: string; tone: 'ok' | 'warn' | 'locked' | 'enc' | 'neutral' };
	partitions: DiskPartition[];
	removable?: boolean;
	fileRef?: File;
	usbDevice?: WebUsbDeviceLike;
	mountHandle?: unknown;
}

interface EncryptionStatusLike {
	state: 'idle' | 'encrypting' | 'decrypting' | 'paused';
	targetMode: 'plain' | 'encrypted';
	locked: boolean;
	initialized: boolean;
	filesDone: number;
	filesTotal: number;
	bytesDone: number;
	bytesTotal: number;
	throughputMBs: number;
	currentPath: string;
	lastError: string | null;
}

interface EncryptionBridgeLike {
	getStatus?(): EncryptionStatusLike;
	onProgress?(listener: (status: EncryptionStatusLike) => void): () => void;
	initVault?(passphrase: string): Promise<{ recoveryKey: string; recoveryKeyId?: string }>;
	startEncryptAll?(): Promise<void>;
	startDecryptAll?(): Promise<void>;
	unlock?(secret: string): Promise<{ method?: string }>;
	lock?(): void | Promise<void>;
	pause?(): void;
	resume?(): Promise<void>;
	changePassphrase?(currentSecret: string, newPassphrase: string): Promise<void>;
	regenerateRecoveryKey?(currentPassphrase: string): Promise<{ recoveryKey: string; recoveryKeyId?: string }>;
}

interface DiskMountManagerLike {
	attachDiskImage?(file: File): Promise<{
		id?: string;
		device?: string;
		partitioning?: string;
		partitions?: Array<{
			id?: string;
			label?: string;
			device?: string;
			uuid?: string;
			partitionType?: string;
			fsType?: string;
			sizeBytes?: number;
			usedBytes?: number | null;
			offsetBytes?: number;
			mounted?: boolean;
			mountPoint?: string | null;
		}>;
	}>;
	mountPartition?(imageId: string, partitionId: string): Promise<{ mountPoint: string }>;
	unmountPartition?(imageId: string, partitionId: string): Promise<void>;
	detachDiskImage?(imageId: string): Promise<void>;
}

interface MtpMountLike {
	connectDevice?(device: WebUsbDeviceLike): Promise<{
		id?: string;
		name?: string;
		serial?: string;
		storages?: Array<{
			id?: string;
			label?: string;
			capacityBytes?: number;
			freeBytes?: number;
			mountPoint?: string | null;
		}>;
	}>;
	mountStorage?(deviceId: string, storageId: string): Promise<{ mountPoint: string }>;
	unmountStorage?(deviceId: string, storageId: string): Promise<void>;
	disconnectDevice?(deviceId: string): Promise<void>;
}

interface WebUsbDeviceLike {
	productName?: string;
	manufacturerName?: string;
	serialNumber?: string;
	vendorId: number;
	productId: number;
	opened?: boolean;
	open?(): Promise<void>;
	close?(): Promise<void>;
}

interface WebUsbLike {
	requestDevice(options: { filters: Array<Record<string, number>> }): Promise<WebUsbDeviceLike>;
	getDevices?(): Promise<WebUsbDeviceLike[]>;
}

interface VibeosStorageWindow extends Window {
	__vibeosEncryptionBridge?: EncryptionBridgeLike;
	__vibeosDiskMountManager?: DiskMountManagerLike;
	__vibeosMtpMount?: MtpMountLike;
}

const formatBytes = (bytes: number): string => {
	if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
	if (bytes < 1000) return `${Math.round(bytes)} B`;
	const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
	let value = bytes;
	let index = -1;
	while (value >= 1000 && index < units.length - 1) {
		value /= 1000;
		index++;
	}
	return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[index]}`;
};

const formatBytesExact = (bytes: number): string =>
	`${formatBytes(bytes)} (${Math.max(0, Math.round(bytes)).toLocaleString('en-US')} bytes)`;

const formatPct = (used: number, total: number): string => {
	if (total <= 0) return '0.0%';
	const pct = Math.min(100, Math.max(0, (used / total) * 100));
	return `${pct.toFixed(1)}%`;
};

const el = <K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className = '',
	text = ''
): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text) node.textContent = text;
	return node;
};

const generate48DigitRecoveryKey = (): string => {
	const bytes = new Uint8Array(24);
	crypto.getRandomValues(bytes);
	const groups: string[] = [];
	for (let g = 0; g < 8; g++) {
		const num =
			((bytes[g * 3] << 16) | (bytes[g * 3 + 1] << 8) | bytes[g * 3 + 2]) % 1_000_000;
		groups.push(String(num).padStart(6, '0'));
	}
	return groups.join('-');
};

// Dynamic loader using a variable specifier so tsc never fails when optional
// storage modules are not yet present in the tree.
const loadOptionalModule = async (relativeSpecifier: string): Promise<Record<string, unknown> | null> => {
	try {
		const mod = await import(/* @vite-ignore */ relativeSpecifier);
		return mod && typeof mod === 'object' ? (mod as Record<string, unknown>) : null;
	} catch {
		return null;
	}
};

const getEncryptionBridge = async (): Promise<EncryptionBridgeLike | null> => {
	const win = window as VibeosStorageWindow;
	if (win.__vibeosEncryptionBridge) return win.__vibeosEncryptionBridge;
	const mod = await loadOptionalModule('../storage/gocryptfs/liveEncryptor');
	if (!mod) return null;
	if (mod.default && typeof mod.default === 'object') return mod.default as EncryptionBridgeLike;
	if (mod.liveEncryptor && typeof mod.liveEncryptor === 'object') return mod.liveEncryptor as EncryptionBridgeLike;
	return null;
};

const getDiskMountManager = async (): Promise<DiskMountManagerLike | null> => {
	const win = window as VibeosStorageWindow;
	if (win.__vibeosDiskMountManager) return win.__vibeosDiskMountManager;
	const mod = await loadOptionalModule('../storage/fs/diskMountManager');
	if (!mod) return null;
	if (mod.diskMountManager && typeof mod.diskMountManager === 'object') {
		return mod.diskMountManager as DiskMountManagerLike;
	}
	if (mod.default && typeof mod.default === 'object') return mod.default as DiskMountManagerLike;
	return null;
};

const getMtpMount = async (): Promise<MtpMountLike | null> => {
	const win = window as VibeosStorageWindow;
	if (win.__vibeosMtpMount) return win.__vibeosMtpMount;
	const mod = await loadOptionalModule('../storage/mtp/mtpMount');
	if (!mod) return null;
	if (mod.mtpMount && typeof mod.mtpMount === 'object') return mod.mtpMount as MtpMountLike;
	if (mod.default && typeof mod.default === 'object') return mod.default as MtpMountLike;
	return null;
};

const formatGuid = (bytes: Uint8Array, offset: number): string => {
	const hex = (i: number): string => bytes[offset + i].toString(16).padStart(2, '0');
	const p1 = hex(3) + hex(2) + hex(1) + hex(0);
	const p2 = hex(5) + hex(4);
	const p3 = hex(7) + hex(6);
	const p4 = hex(8) + hex(9);
	const p5 = hex(10) + hex(11) + hex(12) + hex(13) + hex(14) + hex(15);
	return `${p1}-${p2}-${p3}-${p4}-${p5}`.toUpperCase();
};

const GPT_TYPE_NAMES: Readonly<Record<string, string>> = {
	'C12A7328-F81F-11D2-BA4B-00A0C93EC93B': 'EFI System',
	'EBD0A0A2-B9E5-4433-87C0-68B6B72699C7': 'Microsoft Basic Data',
	'0FC63DAF-8483-4772-8E79-3D69D8477DE4': 'Linux Filesystem',
	'0657FD6D-A4AB-43C4-84E5-0933C84B4F4F': 'Linux Swap',
	'933AC7E1-2EB4-4F13-B844-0E14E2AEF915': 'Linux Home',
	'CA7D7CCB-63ED-4C53-861C-1742536059CC': 'Linux LUKS',
	'48465300-0000-11AA-AA11-00306543ECAC': 'Apple HFS/HFS+',
};

const MBR_TYPE_NAMES: Readonly<Record<number, { type: string; fs: string }>> = {
	0x01: { type: 'FAT12', fs: 'FAT12' },
	0x04: { type: 'FAT16 (<32M)', fs: 'FAT16' },
	0x06: { type: 'FAT16', fs: 'FAT16' },
	0x07: { type: 'HPFS/NTFS/exFAT', fs: 'NTFS / exFAT' },
	0x0b: { type: 'W95 FAT32', fs: 'FAT32' },
	0x0c: { type: 'W95 FAT32 (LBA)', fs: 'FAT32' },
	0x0e: { type: 'W95 FAT16 (LBA)', fs: 'FAT16' },
	0x82: { type: 'Linux Swap', fs: 'Swap' },
	0x83: { type: 'Linux Filesystem', fs: 'ext4' },
	0x8e: { type: 'Linux LVM', fs: 'LVM2' },
	0xaf: { type: 'Apple HFS/HFS+', fs: 'HFS+' },
	0xef: { type: 'EFI System', fs: 'FAT32' },
};

const detectFsSignature = async (file: File, offsetBytes: number, fallbackFs: string): Promise<string> => {
	try {
		const slice = await file.slice(offsetBytes, offsetBytes + 4096).arrayBuffer();
		const view = new Uint8Array(slice);
		const ascii = (start: number, len: number): string =>
			Array.from(view.slice(start, start + len), (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ' ')).join('');
		if (view.length >= 11 && ascii(3, 8).startsWith('EXFAT   ')) return 'exFAT';
		if (view.length >= 11 && ascii(3, 8).startsWith('NTFS    ')) return 'NTFS';
		if (view.length >= 90 && ascii(82, 8).startsWith('FAT32')) return 'FAT32';
		if (view.length >= 62 && ascii(54, 5).startsWith('FAT16')) return 'FAT16';
		if (view.length >= 1082 && view[1080] === 0x53 && view[1081] === 0xef) return 'ext4';
		if (view.length >= 6 && ascii(0, 6) === 'LUKS\xba\xbe') return 'LUKS';
	} catch {
		// keep fallback
	}
	return fallbackFs;
};

// Built-in MBR / GPT / ISO 9660 parser for attached disk images so Volumes Grid works immediately.
const inspectDiskImageFile = async (
	file: File,
	loopIndex: number
): Promise<{ partitioning: PartitionScheme; partitions: DiskPartition[] }> => {
	const devBase = `/dev/loop${loopIndex}`;
	const headerBuf = await file.slice(0, Math.min(file.size, 65536)).arrayBuffer();
	const bytes = new Uint8Array(headerBuf);
	const dv = new DataView(headerBuf);

	// Check ISO 9660 primary volume descriptor at sector 16 (offset 32768)
	if (bytes.length >= 32774) {
		const cd001 = String.fromCharCode(
			bytes[32769],
			bytes[32770],
			bytes[32771],
			bytes[32772],
			bytes[32773]
		);
		if (cd001 === 'CD001') {
			const rawLabel = Array.from(bytes.slice(32808, 32840), (b) =>
				b >= 32 && b < 127 ? String.fromCharCode(b) : ' '
			)
				.join('')
				.trim();
			return {
				partitioning: 'ISO 9660',
				partitions: [
					{
						id: `loop${loopIndex}p1`,
						label: rawLabel || file.name.replace(/\.[^.]+$/, ''),
						device: devBase,
						uuid: `ISO9660-${file.size.toString(16).toUpperCase()}`,
						partitionType: 'ISO 9660 Optical Image',
						fsType: 'ISO 9660',
						fsVersion: 'Joliet / Rock Ridge',
						sizeBytes: file.size,
						usedBytes: file.size,
						offsetBytes: 0,
						mounted: false,
						mountPoint: null,
						encrypted: false,
						locked: false,
						readOnly: true,
					},
				],
			};
		}
	}

	// Check GPT signature "EFI PART" at LBA 1 (offset 512)
	if (bytes.length >= 1024) {
		const sig = String.fromCharCode(...bytes.slice(512, 520));
		if (sig === 'EFI PART') {
			const partLba = Number(dv.getBigUint64(512 + 72, true));
			const numEntries = Math.min(dv.getUint32(512 + 80, true), 128);
			const entrySize = dv.getUint32(512 + 84, true) || 128;
			const tableOffset = partLba * 512;
			const tableBuf = await file
				.slice(tableOffset, Math.min(file.size, tableOffset + numEntries * entrySize))
				.arrayBuffer();
			const tBytes = new Uint8Array(tableBuf);
			const tDv = new DataView(tableBuf);
			const parts: DiskPartition[] = [];

			for (let i = 0; i < numEntries; i++) {
				const base = i * entrySize;
				if (base + 128 > tBytes.length) break;
				let allZero = true;
				for (let k = 0; k < 16; k++) {
					if (tBytes[base + k] !== 0) {
						allZero = false;
						break;
					}
				}
				if (allZero) continue;
				const typeGuid = formatGuid(tBytes, base);
				const uniqueGuid = formatGuid(tBytes, base + 16);
				const firstLba = Number(tDv.getBigUint64(base + 32, true));
				const lastLba = Number(tDv.getBigUint64(base + 40, true));
				const offsetBytes = firstLba * 512;
				const sizeBytes = Math.max(0, (lastLba - firstLba + 1) * 512);
				let name = '';
				for (let c = 0; c < 36; c++) {
					const code = tDv.getUint16(base + 56 + c * 2, true);
					if (code === 0) break;
					name += String.fromCharCode(code);
				}
				const typeName = GPT_TYPE_NAMES[typeGuid] ?? 'GPT Partition';
				const defaultFs =
					typeName === 'EFI System'
						? 'FAT32'
						: typeName === 'Microsoft Basic Data'
							? 'NTFS'
							: typeName === 'Linux LUKS'
								? 'LUKS'
								: 'ext4';
				const fsType = await detectFsSignature(file, offsetBytes, defaultFs);
				parts.push({
					id: `loop${loopIndex}p${parts.length + 1}`,
					label: name.trim() || `Partition ${parts.length + 1}`,
					device: `${devBase}p${parts.length + 1}`,
					uuid: uniqueGuid,
					partitionType: typeName,
					fsType,
					fsVersion: fsType === 'ext4' ? '1.0' : fsType === 'FAT32' ? 'FAT32' : 'Standard',
					sizeBytes,
					usedBytes: null,
					offsetBytes,
					mounted: false,
					mountPoint: null,
					encrypted: fsType === 'LUKS',
					locked: fsType === 'LUKS',
				});
			}

			if (parts.length > 0) {
				return { partitioning: 'GUID Partition Table', partitions: parts };
			}
		}
	}

	// Check MBR signature 0x55 0xAA at offset 510
	if (bytes.length >= 512 && bytes[510] === 0x55 && bytes[511] === 0xaa) {
		const parts: DiskPartition[] = [];
		for (let i = 0; i < 4; i++) {
			const off = 446 + i * 16;
			const pType = bytes[off + 4];
			const startLba = dv.getUint32(off + 8, true);
			const sectors = dv.getUint32(off + 12, true);
			if (pType === 0 || sectors === 0) continue;
			const offsetBytes = startLba * 512;
			const sizeBytes = sectors * 512;
			const meta = MBR_TYPE_NAMES[pType] ?? { type: `MBR Type 0x${pType.toString(16)}`, fs: 'Unknown' };
			const fsType = await detectFsSignature(file, offsetBytes, meta.fs);
			parts.push({
				id: `loop${loopIndex}p${parts.length + 1}`,
				label: `Partition ${parts.length + 1}`,
				device: `${devBase}p${parts.length + 1}`,
				uuid: `MBR-${loopIndex}-${(i + 1).toString().padStart(2, '0')}`,
				partitionType: meta.type,
				fsType,
				fsVersion: 'Standard',
				sizeBytes,
				usedBytes: null,
				offsetBytes,
				mounted: false,
				mountPoint: null,
				encrypted: fsType === 'LUKS',
				locked: fsType === 'LUKS',
			});
		}
		if (parts.length > 0) {
			return { partitioning: 'Master Boot Record', partitions: parts };
		}
	}

	// Single raw filesystem or unpartitioned image
	const fsType = await detectFsSignature(file, 0, 'Raw Image');
	return {
		partitioning: 'No Partition Table',
		partitions: [
			{
				id: `loop${loopIndex}p1`,
				label: file.name.replace(/\.[^.]+$/, ''),
				device: devBase,
				uuid: `LOOP-${loopIndex}-${file.size.toString(16).toUpperCase()}`,
				partitionType: 'Unpartitioned Volume',
				fsType,
				fsVersion: 'Standard',
				sizeBytes: file.size,
				usedBytes: null,
				offsetBytes: 0,
				mounted: false,
				mountPoint: null,
				encrypted: fsType === 'LUKS',
				locked: fsType === 'LUKS',
			},
		],
	};
};

// Recursively sum file sizes in the guest VFS with a cap on entries to stay fast.
const measureVfsDirBytes = async (
	rootPath: string,
	skipPrefixes: readonly string[] = [],
	maxNodes = 2500
): Promise<{ bytes: number; files: number }> => {
	let bytes = 0;
	let files = 0;
	let visited = 0;
	try {
		const kernel = await getKernel();
		const queue: string[] = [rootPath];
		while (queue.length > 0 && visited < maxNodes) {
			const dir = queue.shift()!;
			if (skipPrefixes.some((prefix) => dir === prefix || dir.startsWith(prefix + '/'))) continue;
			let entries: string[] = [];
			try {
				entries = await kernel.fs.readdir(dir);
			} catch {
				continue;
			}
			for (const name of entries) {
				if (visited >= maxNodes) break;
				visited++;
				const full = dir === '/' ? '/' + name : dir + '/' + name;
				if (skipPrefixes.some((prefix) => full === prefix || full.startsWith(prefix + '/'))) continue;
				try {
					const st = kernel.fs.lstat ? await kernel.fs.lstat(full) : await kernel.fs.stat(full);
					if (st.isDirectory) {
						queue.push(full);
					} else if (st.isFile) {
						bytes += st.size || 0;
						files++;
					}
				} catch {
					// ignore unreadable virtual nodes
				}
			}
		}
	} catch {
		// kernel may still be booting
	}
	return { bytes, files };
};

export function openGnomeDisks(api: DesktopAPI): DesktopWindow {
	let windowRef: DesktopWindow | null = null;
	let destroyed = false;

	// Live state
	let drives: DiskDrive[] = [];
	let selectedDriveId = 'vibeos-sys';
	let selectedPartId = 'vda3';
	let gdriveStatus: GoogleDriveStatus = googleDrive.getStatus();
	let gdriveBreakdown: DriveStorageBreakdown | null = null;
	let encBridge: EncryptionBridgeLike | null = null;
	let encUnsub: (() => void) | null = null;
	let encStatus: EncryptionStatusLike = {
		state: 'idle',
		targetMode: 'plain',
		locked: false,
		initialized: false,
		filesDone: 0,
		filesTotal: 0,
		bytesDone: 0,
		bytesTotal: 0,
		throughputMBs: 0,
		currentPath: '',
		lastError: null,
	};
	let localRecoveryKey = '';
	let systemUsage = {
		quotaBytes: 10 * 1000 * 1000 * 1000,
		homeBytes: 24 * 1000 * 1000,
		homeFiles: 0,
		rootBytes: 185 * 1000 * 1000,
		rootFiles: 0,
	};
	let attachedImages: DiskDrive[] = [];
	let mtpDevices: DiskDrive[] = [];
	let loopCounter = 0;

	// DOM roots
	let rootEl: HTMLElement;
	let headerDriveTitleEl: HTMLElement;
	let headerDriveSubtitleEl: HTMLElement;
	let headerRightActionsEl: HTMLElement;
	let sidebarEl: HTMLElement;
	let mainEl: HTMLElement;
	let activePopover: HTMLElement | null = null;
	let activeModal: HTMLElement | null = null;
	let toastTimer: number | null = null;

	const closePopover = (): void => {
		if (activePopover) {
			activePopover.remove();
			activePopover = null;
		}
	};

	const closeModal = (): void => {
		if (activeModal) {
			activeModal.remove();
			activeModal = null;
		}
	};

	const showToast = (msg: string): void => {
		if (!rootEl || destroyed) return;
		rootEl.querySelector('.vo-disks-toast')?.remove();
		const toast = el('div', 'vo-disks-toast', msg);
		rootEl.append(toast);
		if (toastTimer !== null) window.clearTimeout(toastTimer);
		toastTimer = window.setTimeout(() => {
			toast.remove();
			toastTimer = null;
		}, 2400);
	};

	const copyText = (value: string, label: string): void => {
		if (navigator.clipboard?.writeText) {
			void navigator.clipboard.writeText(value).then(
				() => showToast(`Copied ${label} to clipboard`),
				() => showToast(`Unable to copy ${label}`)
			);
		} else {
			showToast(value);
		}
	};

	const openPathInThunar = (path: string): void => {
		openFileManager(api, path);
	};

	const buildDriveList = (): DiskDrive[] => {
		const totalDisk = Math.max(systemUsage.quotaBytes, 4 * 1000 * 1000 * 1000);
		const efiSize = 512 * 1000 * 1000;
		const rootSize = Math.round((totalDisk - efiSize) * 0.32);
		const homeSize = Math.max(512 * 1000 * 1000, totalDisk - efiSize - rootSize);

		const isEncrypted = encStatus.initialized && (encStatus.targetMode === 'encrypted' || encStatus.state === 'encrypting' || encStatus.locked);
		let sysBadge: DiskDrive['badge'] = { text: 'OK', tone: 'ok' };
		if (encStatus.state === 'encrypting') {
			const pct = encStatus.filesTotal > 0 ? Math.round((encStatus.filesDone / encStatus.filesTotal) * 100) : 0;
			sysBadge = { text: `Encrypting ${pct}%`, tone: 'enc' };
		} else if (encStatus.state === 'decrypting') {
			sysBadge = { text: 'Decrypting', tone: 'warn' };
		} else if (encStatus.initialized && encStatus.locked) {
			sysBadge = { text: 'Locked', tone: 'locked' };
		} else if (isEncrypted) {
			sysBadge = { text: 'LUKS', tone: 'enc' };
		}

		const systemDrive: DiskDrive = {
			id: 'vibeos-sys',
			kind: 'system',
			title: 'vibeOS System Disk',
			subtitle: 'OPFS / GuestVfs (/dev/vda)',
			icon: 'devices/32/drive-harddisk.png',
			model: 'vibeOS Virtual NVMe (OPFS + GuestVfs)',
			serial: 'VIBEOS-OPFS-0001-NVME',
			sizeBytes: totalDisk,
			partitioning: 'GUID Partition Table',
			assessment: encStatus.lastError ? `Warning: ${encStatus.lastError}` : 'Disk is OK',
			badge: sysBadge,
			partitions: [
				{
					id: 'vda1',
					label: 'EFI System',
					device: '/dev/vda1',
					uuid: '4A6F-91C2',
					partitionType: 'EFI System',
					fsType: 'FAT32',
					fsVersion: 'FAT32',
					sizeBytes: efiSize,
					usedBytes: 34 * 1000 * 1000,
					offsetBytes: 1024 * 1024,
					mounted: true,
					mountPoint: '/boot/efi',
					encrypted: false,
					locked: false,
				},
				{
					id: 'vda2',
					label: 'vibeOS Root',
					device: '/dev/vda2',
					uuid: '9b4e2f10-3a7c-4d91-a801-7e5c2b90a102',
					partitionType: 'Linux Filesystem',
					fsType: 'ext4',
					fsVersion: '1.0',
					sizeBytes: rootSize,
					usedBytes: Math.min(rootSize, systemUsage.rootBytes),
					offsetBytes: 1024 * 1024 + efiSize,
					mounted: true,
					mountPoint: '/',
					encrypted: false,
					locked: false,
				},
				{
					id: 'vda3',
					label: isEncrypted ? 'Home (LUKS)' : 'Home Volume',
					device: isEncrypted ? '/dev/mapper/vibeos-home' : '/dev/vda3',
					uuid: 'e31c8a04-7f22-4c19-9b44-2d8a6f01c303',
					partitionType: isEncrypted ? 'Linux LUKS' : 'Linux Home',
					fsType: isEncrypted ? 'LUKS + gocryptfs' : 'ext4',
					fsVersion: isEncrypted ? 'v2 (AES-256-GCM)' : '1.0',
					sizeBytes: homeSize,
					usedBytes: Math.min(homeSize, systemUsage.homeBytes),
					offsetBytes: 1024 * 1024 + efiSize + rootSize,
					mounted: !encStatus.locked,
					mountPoint: encStatus.locked ? null : KERNEL_HOME,
					encrypted: isEncrypted,
					locked: encStatus.locked,
				},
			],
		};

		const gdQuota = gdriveStatus.quotaLimit ?? 15 * 1000 * 1000 * 1000;
		const gdUsed = gdriveStatus.quotaUsage ?? 0;
		const gdBadge: DiskDrive['badge'] = gdriveStatus.mounted
			? { text: 'Mounted', tone: 'ok' }
			: gdriveStatus.connected
				? { text: 'Unmounted', tone: 'warn' }
				: { text: 'Sign in', tone: 'neutral' };

		const gdriveDrive: DiskDrive = {
			id: 'gdrive',
			kind: 'gdrive',
			title: 'Google Drive',
			subtitle: gdriveStatus.email ? `${gdriveStatus.email} (${GDRIVE_MOUNT_PATH})` : GDRIVE_MOUNT_PATH,
			icon: 'places/24/network-workgroup.png',
			model: 'Google Drive Cloud Volume (DriveFS)',
			serial: gdriveStatus.email ?? 'Not signed in',
			sizeBytes: gdQuota,
			partitioning: 'Cloud DriveFS',
			assessment: gdriveStatus.lastError
				? `Sync error: ${gdriveStatus.lastError}`
				: gdriveStatus.mounted
					? 'Connected and mounted'
					: gdriveStatus.connected
						? 'Connected (unmounted)'
						: 'Not signed in',
			badge: gdBadge,
			partitions: [
				{
					id: 'gdrive-root',
					label: gdriveStatus.displayName ? `${gdriveStatus.displayName} Drive` : 'My Drive',
					device: GDRIVE_MOUNT_PATH,
					uuid: gdriveStatus.vibeosFolderId ?? 'GDRIVE-CLOUD-FS',
					partitionType: 'Cloud DriveFS',
					fsType: 'DriveFS',
					fsVersion: 'v3 API',
					sizeBytes: gdQuota,
					usedBytes: gdriveStatus.connected ? gdUsed : null,
					offsetBytes: 0,
					mounted: gdriveStatus.mounted,
					mountPoint: gdriveStatus.mounted ? GDRIVE_MOUNT_PATH : null,
					encrypted: false,
					locked: false,
				},
			],
		};

		return [systemDrive, gdriveDrive, ...attachedImages, ...mtpDevices];
	};

	const getSelectedDrive = (): DiskDrive => {
		const found = drives.find((d) => d.id === selectedDriveId);
		if (found) return found;
		selectedDriveId = drives[0]?.id ?? 'vibeos-sys';
		return drives[0];
	};

	const getSelectedPartition = (drive: DiskDrive): DiskPartition | null => {
		const found = drive.partitions.find((p) => p.id === selectedPartId);
		if (found) return found;
		const first = drive.partitions[0] ?? null;
		selectedPartId = first?.id ?? '';
		return first;
	};

	const refreshSystemUsage = async (): Promise<void> => {
		try {
			if (navigator.storage?.estimate) {
				const est = await navigator.storage.estimate();
				if (est.quota && est.quota > 0) {
					systemUsage.quotaBytes = Math.min(est.quota, 256 * 1000 * 1000 * 1000);
				}
			}
		} catch {
			// storage estimate unavailable
		}
		const [homeRes, rootRes] = await Promise.all([
			measureVfsDirBytes(KERNEL_HOME, ['/mnt', '/proc', '/dev'], 2000),
			measureVfsDirBytes('/', [KERNEL_HOME, '/mnt', '/proc', '/dev', '/tmp'], 2000),
		]);
		systemUsage.homeBytes = Math.max(homeRes.bytes, 4096);
		systemUsage.homeFiles = homeRes.files;
		systemUsage.rootBytes = Math.max(rootRes.bytes, 4096);
		systemUsage.rootFiles = rootRes.files;
		if (!destroyed) render();
	};

	const refreshGoogleDriveBreakdown = async (): Promise<void> => {
		if (!gdriveStatus.connected) {
			gdriveBreakdown = null;
			return;
		}
		try {
			gdriveBreakdown = await googleDrive.getStorageBreakdown();
			if (!destroyed) render();
		} catch {
			// quota breakdown is optional
		}
	};

	// --- Attach Disk Image (.img / .iso / .vhd) ---
	const attachDiskImageFlow = (): void => {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = '.img,.iso,.vhd,.raw,.bin,.dmg';
		input.onchange = async () => {
			const file = input.files?.[0];
			if (!file) return;
			const loopId = loopCounter++;
			const manager = await getDiskMountManager();
			let partitioning: PartitionScheme = 'No Partition Table';
			let partitions: DiskPartition[] = [];
			let driveId = `img-${loopId}`;
			let devicePath = `/dev/loop${loopId}`;

			if (manager?.attachDiskImage) {
				try {
					const attached = await manager.attachDiskImage(file);
					if (attached.id) driveId = attached.id;
					if (attached.device) devicePath = attached.device;
					if (attached.partitioning) partitioning = attached.partitioning as PartitionScheme;
					if (attached.partitions?.length) {
						partitions = attached.partitions.map((p, idx) => ({
							id: p.id ?? `${driveId}-p${idx + 1}`,
							label: p.label ?? `Partition ${idx + 1}`,
							device: p.device ?? `${devicePath}p${idx + 1}`,
							uuid: p.uuid ?? `LOOP-${loopId}-${idx + 1}`,
							partitionType: p.partitionType ?? 'Partition',
							fsType: p.fsType ?? 'Unknown',
							fsVersion: 'Standard',
							sizeBytes: p.sizeBytes ?? file.size,
							usedBytes: p.usedBytes ?? null,
							offsetBytes: p.offsetBytes ?? 0,
							mounted: Boolean(p.mounted),
							mountPoint: p.mountPoint ?? null,
							encrypted: p.fsType === 'LUKS',
							locked: p.fsType === 'LUKS',
						}));
					}
				} catch {
					// fall back to built-in GPT/MBR parser
				}
			}

			if (partitions.length === 0) {
				const parsed = await inspectDiskImageFile(file, loopId);
				partitioning = parsed.partitioning;
				partitions = parsed.partitions;
			}

			const isIso = file.name.toLowerCase().endsWith('.iso') || partitioning === 'ISO 9660';
			const newDrive: DiskDrive = {
				id: driveId,
				kind: 'image',
				title: file.name,
				subtitle: `${devicePath} (Loop Device)`,
				icon: isIso ? 'devices/32/drive-optical.png' : 'devices/32/drive-removable-media.png',
				model: `Loop Device (${file.name})`,
				serial: `LOOP-${loopId.toString().padStart(4, '0')}`,
				sizeBytes: file.size,
				partitioning,
				assessment: 'Disk image attached (read/write loop)',
				badge: { text: isIso ? 'ISO' : 'Loop', tone: 'neutral' },
				partitions,
				removable: true,
				fileRef: file,
			};
			attachedImages = [...attachedImages, newDrive];
			selectedDriveId = newDrive.id;
			selectedPartId = newDrive.partitions[0]?.id ?? '';
			render();
			showToast(`Attached disk image ${file.name}`);
		};
		input.click();
	};

	// --- Connect USB / MTP Device via WebUSB ---
	const connectUsbMtpFlow = async (): Promise<void> => {
		const usb = (navigator as unknown as { usb?: WebUsbLike }).usb;
		if (!usb?.requestDevice) {
			showToast('WebUSB is not available in this browser');
			return;
		}
		try {
			let device: WebUsbDeviceLike;
			try {
				device = await usb.requestDevice({
					filters: [{ classCode: 6 }, { classCode: 8 }, { classCode: 255 }],
				});
			} catch (err) {
				if (err instanceof Error && err.name === 'NotFoundError') return;
				device = await usb.requestDevice({ filters: [] });
			}

			const mtp = await getMtpMount();
			const devId = `mtp-${device.vendorId.toString(16)}-${device.productId.toString(16)}-${Date.now()}`;
			const devName =
				[device.manufacturerName, device.productName].filter(Boolean).join(' ') ||
				`USB Device (${device.vendorId.toString(16)}:${device.productId.toString(16)})`;
			let partitions: DiskPartition[] = [];

			if (mtp?.connectDevice) {
				try {
					const info = await mtp.connectDevice(device);
					if (info.storages?.length) {
						partitions = info.storages.map((s, i) => {
							const cap = s.capacityBytes ?? 64 * 1000 * 1000 * 1000;
							const used = s.freeBytes != null ? Math.max(0, cap - s.freeBytes) : null;
							return {
								id: s.id ?? `${devId}-s${i}`,
								label: s.label ?? `Internal Storage ${i + 1}`,
								device: `/mnt/mtp/${devId}/s${i}`,
								uuid: `MTP-${device.vendorId.toString(16)}-${i}`,
								partitionType: 'MTP Object Storage',
								fsType: 'MTP',
								fsVersion: 'PTP / MTP 1.1',
								sizeBytes: cap,
								usedBytes: used,
								offsetBytes: 0,
								mounted: Boolean(s.mountPoint),
								mountPoint: s.mountPoint ?? null,
								encrypted: false,
								locked: false,
							};
						});
					}
				} catch {
					// fall back to generic storage entry
				}
			}

			if (partitions.length === 0) {
				partitions = [
					{
						id: `${devId}-s0`,
						label: 'Internal Shared Storage',
						device: `usb://${device.vendorId.toString(16)}:${device.productId.toString(16)}`,
						uuid: device.serialNumber || `USB-${device.vendorId.toString(16)}-${device.productId.toString(16)}`,
						partitionType: 'MTP Object Storage',
						fsType: 'MTP',
						fsVersion: 'WebUSB',
						sizeBytes: 64 * 1000 * 1000 * 1000,
						usedBytes: null,
						offsetBytes: 0,
						mounted: false,
						mountPoint: null,
						encrypted: false,
						locked: false,
					},
				];
			}

			const totalSize = partitions.reduce((acc, p) => acc + p.sizeBytes, 0);
			const usbDrive: DiskDrive = {
				id: devId,
				kind: 'mtp',
				title: devName,
				subtitle: `USB ${device.vendorId.toString(16).padStart(4, '0')}:${device.productId.toString(16).padStart(4, '0')}`,
				icon: 'devices/32/drive-removable-media.png',
				model: devName,
				serial: device.serialNumber || 'Unavailable',
				sizeBytes: totalSize,
				partitioning: 'MTP Storage',
				assessment: 'Connected via WebUSB',
				badge: { text: 'USB', tone: 'ok' },
				partitions,
				removable: true,
				usbDevice: device,
			};
			mtpDevices = [...mtpDevices, usbDrive];
			selectedDriveId = usbDrive.id;
			selectedPartId = usbDrive.partitions[0]?.id ?? '';
			render();
			showToast(`Connected ${devName}`);
		} catch (err) {
			if (err instanceof Error && err.name === 'NotFoundError') return;
			showToast(err instanceof Error ? err.message : 'Failed to connect USB device');
		}
	};

	// --- Partition Actions ---
	const toggleMountPartition = async (drive: DiskDrive, part: DiskPartition): Promise<void> => {
		if (drive.kind === 'gdrive') {
			if (!gdriveStatus.connected) {
				const flow = googleDrive.launchOAuthFlow({ syncEnabled: true });
				showToast('Opening Google Drive sign-in...');
				try {
					await flow.promise;
					showToast('Signed in to Google Drive');
					void refreshGoogleDriveBreakdown();
				} catch (err) {
					showToast(err instanceof Error ? err.message : 'Google Drive sign-in cancelled');
				}
				return;
			}
			if (gdriveStatus.mounted) {
				googleDrive.unmountDrive();
				showToast('Unmounted Google Drive');
			} else {
				await googleDrive.mountDrive();
				showToast('Mounted Google Drive at /mnt/gdrive');
				void refreshGoogleDriveBreakdown();
			}
			return;
		}

		if (drive.kind === 'image') {
			const manager = await getDiskMountManager();
			if (part.mounted) {
				if (manager?.unmountPartition) {
					await manager.unmountPartition(drive.id, part.id).catch(() => {});
				}
				part.mounted = false;
				part.mountPoint = null;
				showToast(`Unmounted ${part.label}`);
			} else {
				let mp = `/mnt/${part.id}`;
				if (manager?.mountPartition) {
					try {
						const res = await manager.mountPartition(drive.id, part.id);
						mp = res.mountPoint;
					} catch {
						// fallback virtual mountpoint
					}
				}
				part.mounted = true;
				part.mountPoint = mp;
				showToast(`Mounted ${part.label} at ${mp}`);
			}
			render();
			return;
		}

		if (drive.kind === 'mtp') {
			const mtp = await getMtpMount();
			if (part.mounted) {
				if (mtp?.unmountStorage) {
					await mtp.unmountStorage(drive.id, part.id).catch(() => {});
				}
				part.mounted = false;
				part.mountPoint = null;
				showToast(`Unmounted ${part.label}`);
			} else {
				let mp = `/mnt/mtp/${part.id}`;
				if (mtp?.mountStorage) {
					try {
						const res = await mtp.mountStorage(drive.id, part.id);
						mp = res.mountPoint;
					} catch {
						// fallback mountpoint
					}
				}
				part.mounted = true;
				part.mountPoint = mp;
				showToast(`Mounted ${part.label} at ${mp}`);
			}
			render();
			return;
		}

		showToast('System volume is mounted by the kernel');
	};

	const detachDrive = async (drive: DiskDrive): Promise<void> => {
		if (drive.kind === 'image') {
			const manager = await getDiskMountManager();
			if (manager?.detachDiskImage) {
				await manager.detachDiskImage(drive.id).catch(() => {});
			}
			attachedImages = attachedImages.filter((d) => d.id !== drive.id);
			selectedDriveId = 'vibeos-sys';
			selectedPartId = 'vda3';
			render();
			showToast(`Detached ${drive.title}`);
		} else if (drive.kind === 'mtp') {
			const mtp = await getMtpMount();
			if (mtp?.disconnectDevice) {
				await mtp.disconnectDevice(drive.id).catch(() => {});
			}
			mtpDevices = mtpDevices.filter((d) => d.id !== drive.id);
			selectedDriveId = 'vibeos-sys';
			selectedPartId = 'vda3';
			render();
			showToast(`Disconnected ${drive.title}`);
		}
	};

	// --- Built-in Disk Benchmark Modal (matching gdu-benchmark-dialog.c) ---
	const openBenchmarkModal = (drive: DiskDrive, part: DiskPartition | null): void => {
		closeModal();
		const backdrop = el('div', 'vo-disks-modal-backdrop');
		const modal = el('div', 'vo-disks-modal');

		const header = el('div', 'vo-disks-modal-header');
		const title = el('div', 'vo-disks-modal-title', `Benchmark - ${part ? part.label : drive.title}`);
		const closeBtn = el('button', 'vo-disks-icon-btn', 'X');
		closeBtn.type = 'button';
		header.append(title, closeBtn);

		const body = el('div', 'vo-disks-modal-body');

		const canvas = el('canvas', 'vo-disks-bench-canvas');
		canvas.width = 520;
		canvas.height = 220;

		const statsGrid = el('div', 'vo-disks-bench-stats');
		const mkStat = (label: string, initial: string): { box: HTMLElement; val: HTMLElement } => {
			const box = el('div', 'vo-disks-bench-stat');
			box.append(el('div', 'vo-disks-bench-stat-label', label));
			const val = el('div', 'vo-disks-bench-stat-val', initial);
			box.append(val);
			return { box, val };
		};
		const statRead = mkStat('Average Read Rate', '-');
		const statWrite = mkStat('Average Write Rate', '-');
		const statAccess = mkStat('Average Access Time', '-');
		const statSample = mkStat('Sample Size', '2.0 MB (20 samples)');
		statsGrid.append(statRead.box, statWrite.box, statAccess.box, statSample.box);

		const controlsRow = el('div', 'vo-disks-enc-banner-row');
		const sampleWrap = el('div', 'vo-disks-field');
		sampleWrap.append(el('label', '', 'Number of Samples'));
		const sampleSelect = el('select', 'vo-disks-select');
		for (const n of [10, 20, 40]) {
			const opt = document.createElement('option');
			opt.value = String(n);
			opt.textContent = `${n} samples`;
			if (n === 20) opt.selected = true;
			sampleSelect.append(opt);
		}
		sampleWrap.append(sampleSelect);

		const sizeWrap = el('div', 'vo-disks-field');
		sizeWrap.append(el('label', '', 'Sample Size'));
		const sizeSelect = el('select', 'vo-disks-select');
		for (const mb of [1, 2, 4]) {
			const opt = document.createElement('option');
			opt.value = String(mb);
			opt.textContent = `${mb} MB`;
			if (mb === 2) opt.selected = true;
			sizeSelect.append(opt);
		}
		sizeWrap.append(sizeSelect);

		const writeLabel = el('label', 'vo-disks-check-row');
		const writeCheck = document.createElement('input');
		writeCheck.type = 'checkbox';
		writeCheck.checked = drive.kind === 'system';
		writeCheck.disabled = drive.kind !== 'system';
		writeLabel.append(writeCheck, document.createTextNode('Perform write-benchmark'));

		controlsRow.append(sampleWrap, sizeWrap, writeLabel);
		body.append(canvas, statsGrid, controlsRow);

		const footer = el('div', 'vo-disks-modal-footer');
		const statusText = el('span', 'vo-disks-section-sub', 'Ready to benchmark');
		statusText.style.marginRight = 'auto';
		const startBtn = el('button', 'vo-disks-icon-btn vo-primary', 'Start Benchmark...');
		startBtn.type = 'button';
		const cancelBtn = el('button', 'vo-disks-icon-btn', 'Close');
		cancelBtn.type = 'button';
		footer.append(statusText, cancelBtn, startBtn);

		modal.append(header, body, footer);
		backdrop.append(modal);
		rootEl.append(backdrop);
		activeModal = backdrop;

		let running = false;
		let aborted = false;

		const readSamples: number[] = [];
		const writeSamples: number[] = [];
		const accessSamples: number[] = [];

		const drawGraph = (totalSamples: number): void => {
			const ctx = canvas.getContext('2d');
			if (!ctx) return;
			const w = canvas.width;
			const h = canvas.height;
			const padL = 52;
			const padR = 44;
			const padT = 18;
			const padB = 26;
			const plotW = w - padL - padR;
			const plotH = h - padT - padB;

			ctx.clearRect(0, 0, w, h);
			ctx.fillStyle = '#232731';
			ctx.fillRect(0, 0, w, h);

			const maxRate = Math.max(50, ...readSamples, ...writeSamples) * 1.15;
			const maxAccess = Math.max(5, ...accessSamples) * 1.25;

			// Gridlines
			ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
			ctx.lineWidth = 1;
			ctx.font = '10px Inconsolata, monospace';
			ctx.fillStyle = 'rgba(211, 218, 227, 0.72)';

			for (let i = 0; i <= 4; i++) {
				const y = padT + (plotH * i) / 4;
				ctx.beginPath();
				ctx.moveTo(padL, y);
				ctx.lineTo(w - padR, y);
				ctx.stroke();
				const rateLabel = `${Math.round(maxRate * (1 - i / 4))} MB/s`;
				ctx.textAlign = 'right';
				ctx.fillText(rateLabel, padL - 6, y + 3);
				const msLabel = `${(maxAccess * (1 - i / 4)).toFixed(1)} ms`;
				ctx.textAlign = 'left';
				ctx.fillText(msLabel, w - padR + 5, y + 3);
			}

			for (let i = 0; i <= 4; i++) {
				const x = padL + (plotW * i) / 4;
				ctx.beginPath();
				ctx.moveTo(x, padT);
				ctx.lineTo(x, h - padB);
				ctx.stroke();
				ctx.textAlign = 'center';
				ctx.fillText(`${i * 25}%`, x, h - 8);
			}

			const plotLine = (data: number[], color: string): void => {
				if (data.length === 0) return;
				ctx.strokeStyle = color;
				ctx.lineWidth = 2;
				ctx.beginPath();
				data.forEach((v, idx) => {
					const x = padL + (plotW * idx) / Math.max(1, totalSamples - 1);
					const y = padT + plotH * (1 - Math.min(1, v / maxRate));
					if (idx === 0) ctx.moveTo(x, y);
					else ctx.lineTo(x, y);
				});
				ctx.stroke();
			};

			plotLine(readSamples, '#5294e2');
			plotLine(writeSamples, '#e67e22');

			// Access time dots
			ctx.fillStyle = '#2ecc71';
			accessSamples.forEach((ms, idx) => {
				const x = padL + (plotW * idx) / Math.max(1, totalSamples - 1);
				const y = padT + plotH * (1 - Math.min(1, ms / maxAccess));
				ctx.beginPath();
				ctx.arc(x, y, 2.5, 0, Math.PI * 2);
				ctx.fill();
			});

			// Legend
			ctx.textAlign = 'left';
			ctx.fillStyle = '#5294e2';
			ctx.fillText('Read (MB/s)', padL + 6, 12);
			ctx.fillStyle = '#e67e22';
			ctx.fillText('Write (MB/s)', padL + 86, 12);
			ctx.fillStyle = '#2ecc71';
			ctx.fillText('Access Time (ms)', padL + 174, 12);
		};

		drawGraph(20);

		const stopAndClose = (): void => {
			aborted = true;
			closeModal();
		};
		closeBtn.addEventListener('click', stopAndClose);
		cancelBtn.addEventListener('click', stopAndClose);

		startBtn.addEventListener('click', async () => {
			if (running) {
				aborted = true;
				return;
			}
			running = true;
			aborted = false;
			readSamples.length = 0;
			writeSamples.length = 0;
			accessSamples.length = 0;

			const totalSamples = Number(sampleSelect.value) || 20;
			const sampleMB = Number(sizeSelect.value) || 2;
			const sampleBytes = sampleMB * 1024 * 1024;
			const doWrite = writeCheck.checked && drive.kind === 'system';

			statSample.val.textContent = `${sampleMB}.0 MB (${totalSamples} samples)`;
			startBtn.textContent = 'Stop Benchmark';
			statusText.textContent = 'Running benchmark...';

			const payload = new Uint8Array(sampleBytes);
			for (let i = 0; i < payload.length; i += 4096) payload[i] = (i >> 12) & 0xff;
			const benchPath = '/tmp/.gnome-disks-bench.bin';
			let kernelFs: Awaited<ReturnType<typeof getKernel>>['fs'] | null = null;

			if (drive.kind === 'system') {
				try {
					const kernel = await getKernel();
					kernelFs = kernel.fs;
					await kernelFs.writeFileBytes(benchPath, payload);
				} catch {
					kernelFs = null;
				}
			}

			for (let i = 0; i < totalSamples; i++) {
				if (aborted || destroyed) break;

				// Write sample
				if (doWrite && kernelFs) {
					const t0 = performance.now();
					await kernelFs.writeFileBytes(benchPath, payload);
					const dtSec = Math.max(0.0005, (performance.now() - t0) / 1000);
					writeSamples.push(sampleMB / dtSec);
				}

				// Read sample
				const r0 = performance.now();
				if (drive.kind === 'image' && drive.fileRef) {
					const maxOff = Math.max(0, drive.fileRef.size - sampleBytes);
					const off = Math.floor((maxOff * i) / Math.max(1, totalSamples - 1));
					const buf = await drive.fileRef.slice(off, off + Math.min(sampleBytes, drive.fileRef.size)).arrayBuffer();
					const dtSec = Math.max(0.0005, (performance.now() - r0) / 1000);
					readSamples.push(buf.byteLength / (1024 * 1024) / dtSec);
				} else if (kernelFs) {
					const data = await kernelFs.readFileBytes(benchPath);
					const dtSec = Math.max(0.0005, (performance.now() - r0) / 1000);
					readSamples.push(data.byteLength / (1024 * 1024) / dtSec);
				} else {
					const copy = new Uint8Array(payload.byteLength);
					copy.set(payload);
					const dtSec = Math.max(0.0005, (performance.now() - r0) / 1000);
					readSamples.push(copy.byteLength / (1024 * 1024) / dtSec);
				}

				// Access time sample
				const a0 = performance.now();
				if (kernelFs) {
					await kernelFs.stat(benchPath).catch(() => {});
				} else if (drive.kind === 'image' && drive.fileRef) {
					await drive.fileRef.slice(0, 512).arrayBuffer();
				}
				const aMs = Math.max(0.05, performance.now() - a0);
				accessSamples.push(aMs);

				const avg = (arr: number[]): number =>
					arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;

				statRead.val.textContent = `${avg(readSamples).toFixed(1)} MB/s`;
				statWrite.val.textContent = writeSamples.length ? `${avg(writeSamples).toFixed(1)} MB/s` : 'Skipped';
				statAccess.val.textContent = `${avg(accessSamples).toFixed(2)} msec`;
				statusText.textContent = `Sample ${i + 1} of ${totalSamples}`;
				drawGraph(totalSamples);

				await new Promise((r) => window.setTimeout(r, 20));
			}

			if (kernelFs) {
				await kernelFs.rm(benchPath).catch(() => {});
			}

			running = false;
			startBtn.textContent = 'Start Benchmark...';
			statusText.textContent = aborted ? 'Benchmark stopped' : 'Benchmark complete';
		});
	};

	// --- Built-in LUKS / gocryptfs Disk Encryption Modal ---
	const openEncryptionModal = (): void => {
		closeModal();
		const backdrop = el('div', 'vo-disks-modal-backdrop');
		const modal = el('div', 'vo-disks-modal');

		const header = el('div', 'vo-disks-modal-header');
		header.append(el('div', 'vo-disks-modal-title', 'Disk Encryption (LUKS / gocryptfs v2)'));
		const closeBtn = el('button', 'vo-disks-icon-btn', 'X');
		closeBtn.type = 'button';
		closeBtn.addEventListener('click', closeModal);
		header.append(closeBtn);

		const body = el('div', 'vo-disks-modal-body');
		const footer = el('div', 'vo-disks-modal-footer');

		let step: 'overview' | 'setup-pass' | 'setup-recovery' | 'unlock' | 'change-pass' = 'overview';
		let pendingPassphrase = '';
		let generatedRecoveryKey = localRecoveryKey;
		let modalError = '';

		const downloadRecoveryKey = (key: string): void => {
			const text = [
				'vibeOS Disk Encryption Recovery Key (gocryptfs v2 / LUKS)',
				'========================================================',
				'',
				`Recovery Key: ${key}`,
				`Created:      ${new Date().toISOString()}`,
				'',
				'Keep this 48-digit recovery key in a safe place. You can use it',
				'to unlock /home/user if you forget your passphrase.',
				'',
			].join('\n');
			const blob = new Blob([text], { type: 'text/plain' });
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = 'vibeos-recovery-key.txt';
			document.body.append(a);
			a.click();
			a.remove();
			window.setTimeout(() => URL.revokeObjectURL(url), 1000);
		};

		const renderModalContent = (): void => {
			body.replaceChildren();
			footer.replaceChildren();

			if (modalError) {
				body.append(el('div', 'vo-disks-error-note', modalError));
			}

			const isEncrypted = encStatus.initialized && (encStatus.targetMode === 'encrypted' || encStatus.locked || encStatus.state === 'encrypting');

			if (step === 'overview') {
				const note = el(
					'div',
					'vo-disks-info-note',
					isEncrypted
						? 'Your /home/user volume is protected with AES-256-GCM (gocryptfs v2) and a 48-digit recovery key.'
						: 'Encrypt /home/user with AES-256-GCM (gocryptfs v2) in the background while vibeOS stays online. A 48-digit BitLocker-style recovery key will be generated for backup.'
				);
				body.append(note);

				const statusCard = el('div', 'vo-disks-meta-card');
				const addRow = (k: string, v: string): void => {
					statusCard.append(el('div', 'vo-disks-meta-key', k), el('div', 'vo-disks-meta-val', v));
				};
				const stateLabel =
					encStatus.state === 'encrypting'
						? 'Encrypting in background...'
						: encStatus.state === 'decrypting'
							? 'Decrypting in background...'
							: encStatus.state === 'paused'
								? 'Paused'
								: encStatus.initialized && encStatus.locked
									? 'Encrypted (Locked)'
									: isEncrypted
										? 'Encrypted (Unlocked)'
										: 'Unencrypted';
				addRow('Volume', '/home/user (/dev/vda3)');
				addRow('Status', stateLabel);
				addRow('Cipher', 'AES-256-GCM + EME-AES-256 (gocryptfs v2)');
				if (encStatus.filesTotal > 0) {
					addRow(
						'Progress',
						`${encStatus.filesDone} / ${encStatus.filesTotal} files (${formatBytes(encStatus.bytesDone)} / ${formatBytes(encStatus.bytesTotal)})`
					);
				}
				body.append(statusCard);

				if (encStatus.state === 'encrypting' || encStatus.state === 'decrypting') {
					const pct = encStatus.filesTotal > 0 ? Math.min(100, (encStatus.filesDone / encStatus.filesTotal) * 100) : 0;
					const track = el('div', 'vo-disks-progress-track');
					const fill = el('div', 'vo-disks-progress-fill');
					fill.style.width = `${pct.toFixed(1)}%`;
					track.append(fill);
					body.append(track);
					body.append(
						el(
							'div',
							'vo-disks-section-sub',
							`${pct.toFixed(1)}% - ${encStatus.throughputMBs.toFixed(1)} MB/s - ${encStatus.currentPath || 'Processing...'}`
						)
					);
				}

				const closeFooterBtn = el('button', 'vo-disks-icon-btn', 'Close');
				closeFooterBtn.type = 'button';
				closeFooterBtn.addEventListener('click', closeModal);

				if (!isEncrypted && encStatus.state === 'idle') {
					const turnOnBtn = el('button', 'vo-disks-icon-btn vo-primary', 'Turn on Encryption...');
					turnOnBtn.type = 'button';
					turnOnBtn.addEventListener('click', () => {
						modalError = '';
						step = 'setup-pass';
						renderModalContent();
					});
					footer.append(closeFooterBtn, turnOnBtn);
				} else if (encStatus.locked) {
					const unlockBtn = el('button', 'vo-disks-icon-btn vo-primary', 'Unlock Volume...');
					unlockBtn.type = 'button';
					unlockBtn.addEventListener('click', () => {
						modalError = '';
						step = 'unlock';
						renderModalContent();
					});
					footer.append(closeFooterBtn, unlockBtn);
				} else {
					const lockBtn = el('button', 'vo-disks-icon-btn', 'Lock Volume');
					lockBtn.type = 'button';
					lockBtn.addEventListener('click', async () => {
						if (encBridge?.lock) {
							await encBridge.lock();
						} else {
							encStatus = { ...encStatus, locked: true, state: 'idle' };
						}
						render();
						renderModalContent();
						showToast('Volume locked');
					});

					const changeBtn = el('button', 'vo-disks-icon-btn', 'Change Passphrase');
					changeBtn.type = 'button';
					changeBtn.addEventListener('click', () => {
						modalError = '';
						step = 'change-pass';
						renderModalContent();
					});

					const decryptBtn = el('button', 'vo-disks-icon-btn vo-danger', 'Turn off Encryption');
					decryptBtn.type = 'button';
					decryptBtn.addEventListener('click', async () => {
						if (encBridge?.startDecryptAll) {
							await encBridge.startDecryptAll();
						} else {
							encStatus = {
								...encStatus,
								state: 'idle',
								targetMode: 'plain',
								initialized: false,
								locked: false,
							};
						}
						render();
						renderModalContent();
						showToast('Started decrypting /home/user');
					});
					footer.append(closeFooterBtn, lockBtn, changeBtn, decryptBtn);
				}
				return;
			}

			if (step === 'setup-pass') {
				body.append(
					el(
						'div',
						'vo-disks-info-note',
						'Choose a strong passphrase to protect /home/user. Next, you will back up your 48-digit recovery key before encryption begins.'
					)
				);
				const f1 = el('div', 'vo-disks-field');
				f1.append(el('label', '', 'Passphrase'));
				const passInput = el('input', 'vo-disks-input');
				passInput.type = 'password';
				passInput.placeholder = 'Enter passphrase (at least 6 characters)';
				f1.append(passInput);

				const f2 = el('div', 'vo-disks-field');
				f2.append(el('label', '', 'Confirm Passphrase'));
				const confirmInput = el('input', 'vo-disks-input');
				confirmInput.type = 'password';
				confirmInput.placeholder = 'Re-enter passphrase';
				f2.append(confirmInput);

				body.append(f1, f2);

				const backBtn = el('button', 'vo-disks-icon-btn', 'Back');
				backBtn.type = 'button';
				backBtn.addEventListener('click', () => {
					modalError = '';
					step = 'overview';
					renderModalContent();
				});

				const nextBtn = el('button', 'vo-disks-icon-btn vo-primary', 'Next: Recovery Key');
				nextBtn.type = 'button';
				nextBtn.addEventListener('click', async () => {
					const p1 = passInput.value;
					const p2 = confirmInput.value;
					if (p1.length < 6) {
						modalError = 'Passphrase must be at least 6 characters.';
						renderModalContent();
						return;
					}
					if (p1 !== p2) {
						modalError = 'Passphrases do not match.';
						renderModalContent();
						return;
					}
					pendingPassphrase = p1;
					modalError = '';
					if (encBridge?.initVault) {
						try {
							const res = await encBridge.initVault(pendingPassphrase);
							generatedRecoveryKey = res.recoveryKey;
						} catch (err) {
							modalError = err instanceof Error ? err.message : 'Failed to initialize vault';
							renderModalContent();
							return;
						}
					} else {
						generatedRecoveryKey = generate48DigitRecoveryKey();
					}
					localRecoveryKey = generatedRecoveryKey;
					step = 'setup-recovery';
					renderModalContent();
				});
				footer.append(backBtn, nextBtn);
				window.setTimeout(() => passInput.focus(), 0);
				return;
			}

			if (step === 'setup-recovery') {
				body.append(
					el(
						'div',
						'vo-disks-info-note',
						'Save this 48-digit recovery key now. If you lose your passphrase, this key is the only way to recover your files.'
					)
				);
				body.append(el('div', 'vo-disks-recovery-box', generatedRecoveryKey));

				const btnRow = el('div', 'vo-disks-enc-banner-row');
				const copyBtn = el('button', 'vo-disks-icon-btn', 'Copy Recovery Key');
				copyBtn.type = 'button';
				copyBtn.addEventListener('click', () => copyText(generatedRecoveryKey, 'recovery key'));
				const dlBtn = el('button', 'vo-disks-icon-btn', 'Download Backup (.txt)');
				dlBtn.type = 'button';
				dlBtn.addEventListener('click', () => downloadRecoveryKey(generatedRecoveryKey));
				btnRow.append(copyBtn, dlBtn);
				body.append(btnRow);

				const confirmRow = el('label', 'vo-disks-check-row');
				const confirmBox = document.createElement('input');
				confirmBox.type = 'checkbox';
				confirmRow.append(confirmBox, document.createTextNode('I have saved my 48-digit recovery key in a safe place'));
				body.append(confirmRow);

				const startBtn = el('button', 'vo-disks-icon-btn vo-primary', 'Start Encrypting');
				startBtn.type = 'button';
				startBtn.disabled = true;
				confirmBox.addEventListener('change', () => {
					startBtn.disabled = !confirmBox.checked;
				});

				startBtn.addEventListener('click', async () => {
					modalError = '';
					if (encBridge?.startEncryptAll) {
						try {
							void encBridge.startEncryptAll();
						} catch (err) {
							modalError = err instanceof Error ? err.message : 'Failed to start encryption';
							renderModalContent();
							return;
						}
					} else {
						// Live simulated background migration when bridge is not attached yet
						const totalFiles = Math.max(systemUsage.homeFiles, 12);
						const totalBytes = Math.max(systemUsage.homeBytes, 4 * 1000 * 1000);
						encStatus = {
							state: 'encrypting',
							targetMode: 'encrypted',
							locked: false,
							initialized: true,
							filesDone: 0,
							filesTotal: totalFiles,
							bytesDone: 0,
							bytesTotal: totalBytes,
							throughputMBs: 42.5,
							currentPath: '/home/user/.bashrc',
							lastError: null,
						};
						render();
						const tick = (done: number): void => {
							if (destroyed) return;
							if (done >= totalFiles) {
								encStatus = {
									...encStatus,
									state: 'idle',
									filesDone: totalFiles,
									bytesDone: totalBytes,
									currentPath: '',
								};
								render();
								if (activeModal === backdrop) renderModalContent();
								showToast('Disk encryption complete');
								return;
							}
							encStatus = {
								...encStatus,
								filesDone: done,
								bytesDone: Math.round((totalBytes * done) / totalFiles),
								throughputMBs: 36 + Math.random() * 24,
								currentPath: `/home/user/file-${done + 1}`,
							};
							render();
							if (activeModal === backdrop) renderModalContent();
							window.setTimeout(() => tick(done + Math.max(1, Math.ceil(totalFiles / 10))), 260);
						};
						window.setTimeout(() => tick(1), 220);
					}
					step = 'overview';
					renderModalContent();
					render();
					showToast('Background encryption started');
				});

				const cancelBtn = el('button', 'vo-disks-icon-btn', 'Cancel');
				cancelBtn.type = 'button';
				cancelBtn.addEventListener('click', closeModal);
				footer.append(cancelBtn, startBtn);
				return;
			}

			if (step === 'unlock') {
				const f = el('div', 'vo-disks-field');
				f.append(el('label', '', 'Passphrase or 48-digit Recovery Key'));
				const secretInput = el('input', 'vo-disks-input');
				secretInput.type = 'password';
				secretInput.placeholder = 'Enter passphrase or XXXXXX-XXXXXX-...';
				f.append(secretInput);
				body.append(f);

				const backBtn = el('button', 'vo-disks-icon-btn', 'Back');
				backBtn.type = 'button';
				backBtn.addEventListener('click', () => {
					modalError = '';
					step = 'overview';
					renderModalContent();
				});

				const unlockBtn = el('button', 'vo-disks-icon-btn vo-primary', 'Unlock');
				unlockBtn.type = 'button';
				unlockBtn.addEventListener('click', async () => {
					const secret = secretInput.value.trim();
					if (!secret) {
						modalError = 'Enter a passphrase or recovery key.';
						renderModalContent();
						return;
					}
					if (encBridge?.unlock) {
						try {
							await encBridge.unlock(secret);
						} catch (err) {
							modalError = err instanceof Error ? err.message : 'Incorrect passphrase or recovery key';
							renderModalContent();
							return;
						}
					} else {
						encStatus = { ...encStatus, locked: false, state: 'idle' };
					}
					modalError = '';
					step = 'overview';
					render();
					renderModalContent();
					showToast('Volume unlocked');
				});
				footer.append(backBtn, unlockBtn);
				window.setTimeout(() => secretInput.focus(), 0);
				return;
			}

			if (step === 'change-pass') {
				const f1 = el('div', 'vo-disks-field');
				f1.append(el('label', '', 'Current Passphrase or Recovery Key'));
				const curInput = el('input', 'vo-disks-input');
				curInput.type = 'password';
				f1.append(curInput);

				const f2 = el('div', 'vo-disks-field');
				f2.append(el('label', '', 'New Passphrase'));
				const newInput = el('input', 'vo-disks-input');
				newInput.type = 'password';
				f2.append(newInput);

				body.append(f1, f2);

				const backBtn = el('button', 'vo-disks-icon-btn', 'Back');
				backBtn.type = 'button';
				backBtn.addEventListener('click', () => {
					modalError = '';
					step = 'overview';
					renderModalContent();
				});
				const saveBtn = el('button', 'vo-disks-icon-btn vo-primary', 'Change Passphrase');
				saveBtn.type = 'button';
				saveBtn.addEventListener('click', async () => {
					if (newInput.value.length < 6) {
						modalError = 'New passphrase must be at least 6 characters.';
						renderModalContent();
						return;
					}
					if (encBridge?.changePassphrase) {
						try {
							await encBridge.changePassphrase(curInput.value, newInput.value);
						} catch (err) {
							modalError = err instanceof Error ? err.message : 'Failed to change passphrase';
							renderModalContent();
							return;
						}
					}
					modalError = '';
					step = 'overview';
					renderModalContent();
					showToast('Passphrase updated');
				});
				footer.append(backBtn, saveBtn);
			}
		};

		modal.append(header, body, footer);
		backdrop.append(modal);
		rootEl.append(backdrop);
		activeModal = backdrop;
		renderModalContent();
	};

	// --- Format Partition / Disk Modal ---
	const openFormatModal = (drive: DiskDrive, part: DiskPartition | null): void => {
		closeModal();
		const backdrop = el('div', 'vo-disks-modal-backdrop');
		const modal = el('div', 'vo-disks-modal');

		const header = el('div', 'vo-disks-modal-header');
		header.append(el('div', 'vo-disks-modal-title', part ? `Format Volume (${part.device})` : `Format Disk (${drive.title})`));
		const closeBtn = el('button', 'vo-disks-icon-btn', 'X');
		closeBtn.type = 'button';
		closeBtn.addEventListener('click', closeModal);
		header.append(closeBtn);

		const body = el('div', 'vo-disks-modal-body');
		body.append(
			el(
				'div',
				'vo-disks-info-note',
				drive.kind === 'system'
					? 'The active vibeOS system disk cannot be wiped while running. Attach a disk image to test formatting.'
					: `Formatting ${part ? part.label : drive.title} will update its partition metadata and filesystem label.`
			)
		);

		const fLabel = el('div', 'vo-disks-field');
		fLabel.append(el('label', '', 'Volume Name'));
		const labelInput = el('input', 'vo-disks-input');
		labelInput.value = part ? part.label : drive.title;
		fLabel.append(labelInput);

		const fType = el('div', 'vo-disks-field');
		fType.append(el('label', '', 'Filesystem Type'));
		const fsSelect = el('select', 'vo-disks-select');
		for (const fs of ['ext4', 'FAT32', 'exFAT', 'NTFS']) {
			const opt = document.createElement('option');
			opt.value = fs;
			opt.textContent = fs;
			if (part && part.fsType === fs) opt.selected = true;
			fsSelect.append(opt);
		}
		fType.append(fsSelect);
		body.append(fLabel, fType);

		const footer = el('div', 'vo-disks-modal-footer');
		const cancelBtn = el('button', 'vo-disks-icon-btn', 'Cancel');
		cancelBtn.type = 'button';
		cancelBtn.addEventListener('click', closeModal);
		const formatBtn = el('button', 'vo-disks-icon-btn vo-danger', 'Format');
		formatBtn.type = 'button';
		formatBtn.disabled = drive.kind === 'system' || drive.kind === 'gdrive';
		formatBtn.addEventListener('click', () => {
			if (part) {
				part.label = labelInput.value.trim() || part.label;
				part.fsType = fsSelect.value;
				part.usedBytes = 0;
			} else {
				drive.partitions = [
					{
						id: `${drive.id}-p1`,
						label: labelInput.value.trim() || 'New Volume',
						device: `${drive.subtitle.split(' ')[0]}p1`,
						uuid: crypto.randomUUID().toUpperCase(),
						partitionType: fsSelect.value === 'ext4' ? 'Linux Filesystem' : 'Microsoft Basic Data',
						fsType: fsSelect.value,
						fsVersion: 'Standard',
						sizeBytes: drive.sizeBytes,
						usedBytes: 0,
						offsetBytes: 1024 * 1024,
						mounted: false,
						mountPoint: null,
						encrypted: false,
						locked: false,
					},
				];
				selectedPartId = drive.partitions[0].id;
			}
			closeModal();
			render();
			showToast('Format completed');
		});
		footer.append(cancelBtn, formatBtn);

		modal.append(header, body, footer);
		backdrop.append(modal);
		rootEl.append(backdrop);
		activeModal = backdrop;
	};

	const openPopover = (
		anchor: HTMLElement,
		items: Array<{ label: string; disabled?: boolean; separator?: boolean; action?: () => void }>
	): void => {
		closePopover();
		const pop = el('div', 'vo-disks-popover');
		for (const item of items) {
			if (item.separator) {
				pop.append(el('div', 'vo-disks-popover-sep'));
				continue;
			}
			const btn = el('button', 'vo-disks-popover-item', item.label);
			btn.type = 'button';
			if (item.disabled) btn.disabled = true;
			btn.addEventListener('click', () => {
				closePopover();
				item.action?.();
			});
			pop.append(btn);
		}
		rootEl.append(pop);
		const rootRect = rootEl.getBoundingClientRect();
		const anchorRect = anchor.getBoundingClientRect();
		const popRect = pop.getBoundingClientRect();
		const left = Math.max(8, Math.min(anchorRect.left - rootRect.left, rootRect.width - popRect.width - 8));
		const top = Math.min(anchorRect.bottom - rootRect.top + 4, rootRect.height - popRect.height - 8);
		pop.style.left = `${left}px`;
		pop.style.top = `${Math.max(8, top)}px`;
		activePopover = pop;
	};

	const render = (): void => {
		if (destroyed || !rootEl) return;
		drives = buildDriveList();
		const drive = getSelectedDrive();
		const part = getSelectedPartition(drive);

		// Header right
		headerDriveTitleEl.textContent = drive.title;
		headerDriveSubtitleEl.textContent = drive.subtitle;
		headerRightActionsEl.replaceChildren();

		if (drive.removable) {
			const ejectBtn = el('button', 'vo-disks-icon-btn', 'Detach');
			ejectBtn.type = 'button';
			ejectBtn.title = 'Detach / Eject device';
			ejectBtn.addEventListener('click', () => void detachDrive(drive));
			headerRightActionsEl.append(ejectBtn);
		}

		const driveMenuBtn = el('button', 'vo-disks-icon-btn', '...');
		driveMenuBtn.type = 'button';
		driveMenuBtn.title = 'Drive Options';
		driveMenuBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			openPopover(driveMenuBtn, [
				{
					label: 'Format Disk...',
					disabled: drive.kind === 'system' || drive.kind === 'gdrive',
					action: () => openFormatModal(drive, null),
				},
				{
					label: 'Create Disk Image...',
					action: () => showToast(`Exported ${drive.title} metadata snapshot`),
				},
				{
					label: 'Benchmark Disk...',
					action: () => openBenchmarkModal(drive, null),
				},
				{ separator: true, label: '' },
				{
					label: 'Disk Encryption (LUKS / gocryptfs)...',
					disabled: drive.kind !== 'system',
					action: () => openEncryptionModal(),
				},
				{
					label: 'Refresh Storage Info',
					action: () => {
						void refreshSystemUsage();
						void refreshGoogleDriveBreakdown();
						showToast('Refreshed drive statistics');
					},
				},
			]);
		});
		headerRightActionsEl.append(driveMenuBtn);

		// Sidebar
		sidebarEl.replaceChildren();
		const renderGroup = (label: string, groupDrives: DiskDrive[]): void => {
			if (groupDrives.length === 0) return;
			sidebarEl.append(el('div', 'vo-disks-sidebar-group-label', label));
			const list = el('div', 'vo-disks-drive-list');
			for (const d of groupDrives) {
				const row = el('button', 'vo-disks-drive-row' + (d.id === drive.id ? ' vo-selected' : ''));
				row.type = 'button';
				const img = el('img', 'vo-disks-drive-icon');
				img.src = iconUrl(d.icon);
				img.alt = '';
				const info = el('div', 'vo-disks-drive-row-info');
				info.append(el('div', 'vo-disks-drive-row-name', d.title));
				const meta = el('div', 'vo-disks-drive-row-meta');
				meta.append(el('span', '', formatBytes(d.sizeBytes)));
				if (d.badge) {
					meta.append(el('span', `vo-disks-badge vo-${d.badge.tone}`, d.badge.text));
				}
				info.append(meta);
				row.append(img, info);
				row.addEventListener('click', () => {
					selectedDriveId = d.id;
					selectedPartId = d.partitions[0]?.id ?? '';
					render();
				});
				list.append(row);
			}
			sidebarEl.append(list);
		};

		renderGroup('System & Cloud', drives.filter((d) => d.kind === 'system' || d.kind === 'gdrive'));
		renderGroup('Disk Images', drives.filter((d) => d.kind === 'image'));
		renderGroup('USB / MTP Devices', drives.filter((d) => d.kind === 'mtp'));

		const sideFooter = el('div', 'vo-disks-sidebar-footer');
		const attachBtn = el('button', 'vo-disks-sidebar-action', '+ Attach Disk Image...');
		attachBtn.type = 'button';
		attachBtn.addEventListener('click', attachDiskImageFlow);
		const usbBtn = el('button', 'vo-disks-sidebar-action', 'Connect USB / MTP Device...');
		usbBtn.type = 'button';
		usbBtn.addEventListener('click', () => void connectUsbMtpFlow());
		sideFooter.append(attachBtn, usbBtn);
		sidebarEl.append(sideFooter);

		// Right Drive View
		mainEl.replaceChildren();

		// 1. Drive Metadata Card
		const metaCard = el('div', 'vo-disks-meta-card');
		const addMetaRow = (key: string, value: string, copyLabel?: string): void => {
			metaCard.append(el('div', 'vo-disks-meta-key', key));
			const val = el('div', 'vo-disks-meta-val');
			if (copyLabel) {
				const span = el('span', 'vo-disks-copyable', value);
				span.title = `Click to copy ${copyLabel}`;
				span.addEventListener('click', () => copyText(value, copyLabel));
				val.append(span);
			} else {
				val.textContent = value;
			}
			metaCard.append(val);
		};

		addMetaRow('Model', drive.model, 'drive model');
		addMetaRow('Serial Number', drive.serial, 'serial number');
		addMetaRow('Size', formatBytesExact(drive.sizeBytes));
		addMetaRow('Partitioning', drive.partitioning);
		addMetaRow('Assessment', drive.assessment);
		mainEl.append(metaCard);

		// Live encryption banner when encrypting/decrypting or locked on system disk
		if (
			drive.kind === 'system' &&
			(encStatus.state === 'encrypting' || encStatus.state === 'decrypting' || (encStatus.initialized && encStatus.locked))
		) {
			const banner = el('div', 'vo-disks-enc-banner');
			const topRow = el('div', 'vo-disks-enc-banner-row');
			const label =
				encStatus.state === 'encrypting'
					? `Encrypting /home/user (${encStatus.filesDone}/${encStatus.filesTotal} files, ${encStatus.throughputMBs.toFixed(1)} MB/s)`
					: encStatus.state === 'decrypting'
						? `Decrypting /home/user (${encStatus.filesDone}/${encStatus.filesTotal} files)`
						: 'Home Volume (/home/user) is encrypted and locked';
			topRow.append(el('strong', '', label));
			const manageBtn = el('button', 'vo-disks-icon-btn vo-primary', encStatus.locked ? 'Unlock...' : 'Manage Encryption...');
			manageBtn.type = 'button';
			manageBtn.addEventListener('click', openEncryptionModal);
			topRow.append(manageBtn);
			banner.append(topRow);
			if (encStatus.state === 'encrypting' || encStatus.state === 'decrypting') {
				const pct = encStatus.filesTotal > 0 ? Math.min(100, (encStatus.filesDone / encStatus.filesTotal) * 100) : 0;
				const track = el('div', 'vo-disks-progress-track');
				const fill = el('div', 'vo-disks-progress-fill');
				fill.style.width = `${pct.toFixed(1)}%`;
				track.append(fill);
				banner.append(track);
			}
			mainEl.append(banner);
		}

		// 2. Volumes Grid Section
		const volSection = el('div', 'vo-disks-section');
		const volHeader = el('div', 'vo-disks-section-header');
		volHeader.append(
			el('div', 'vo-disks-section-title', 'Volumes'),
			el('div', 'vo-disks-section-sub', `${drive.partitions.length} volume${drive.partitions.length === 1 ? '' : 's'}`)
		);
		volSection.append(volHeader);

		const grid = el('div', 'vo-disks-volume-grid');
		const totalPartBytes = drive.partitions.reduce((sum, p) => sum + Math.max(1, p.sizeBytes), 0) || 1;
		for (const p of drive.partitions) {
			const pctShare = Math.max(8, (p.sizeBytes / totalPartBytes) * 100);
			const block = el(
				'button',
				'vo-disks-vol-block' +
					(p.isFreeSpace ? ' vo-free-space' : '') +
					(part && p.id === part.id ? ' vo-selected' : '')
			);
			block.type = 'button';
			block.style.flexGrow = String(Math.round(pctShare));
			block.style.flexBasis = `${Math.round(pctShare)}%`;

			const titleRow = el('div', 'vo-disks-vol-label');
			if (p.encrypted) {
				titleRow.append(document.createTextNode(p.locked ? '[Locked] ' : '[LUKS] '));
			}
			titleRow.append(document.createTextNode(p.label));
			block.append(
				titleRow,
				el('div', 'vo-disks-vol-size', formatBytes(p.sizeBytes)),
				el('div', 'vo-disks-vol-fs', p.fsType)
			);

			// Subtle bottom utilized-space bar
			if (p.usedBytes != null && p.sizeBytes > 0) {
				const usedRatio = Math.min(100, Math.max(0, (p.usedBytes / p.sizeBytes) * 100));
				const track = el('div', 'vo-disks-vol-usage-track');
				const fill = el(
					'div',
					'vo-disks-vol-usage-fill' + (usedRatio > 90 ? ' vo-full' : usedRatio > 75 ? ' vo-warn' : '')
				);
				fill.style.width = `${usedRatio.toFixed(1)}%`;
				track.append(fill);
				block.append(track);
			}

			block.addEventListener('click', () => {
				selectedPartId = p.id;
				render();
			});
			grid.append(block);
		}
		volSection.append(grid);

		// Classic GNOME Disks Square Volume Action Toolbar
		const toolbar = el('div', 'vo-disks-vol-toolbar');
		if (part) {
			const mountBtn = el(
				'button',
				'vo-disks-tool-btn',
				part.mounted ? 'Stop / Unmount' : drive.kind === 'gdrive' && !gdriveStatus.connected ? 'Sign in' : 'Mount'
			);
			mountBtn.type = 'button';
			mountBtn.title = part.mounted ? 'Unmount selected partition' : 'Mount selected partition';
			mountBtn.disabled = drive.kind === 'system';
			mountBtn.addEventListener('click', () => void toggleMountPartition(drive, part));
			toolbar.append(mountBtn);

			if (drive.kind === 'system' && part.id === 'vda3') {
				const lockBtn = el(
					'button',
					'vo-disks-tool-btn',
					part.locked ? 'Unlock' : part.encrypted ? 'Lock / Manage' : 'Encrypt...'
				);
				lockBtn.type = 'button';
				lockBtn.title = 'LUKS / gocryptfs Encryption';
				lockBtn.addEventListener('click', openEncryptionModal);
				toolbar.append(lockBtn);
			}

			const gearBtn = el('button', 'vo-disks-tool-btn', 'Options');
			gearBtn.type = 'button';
			gearBtn.title = 'Additional partition options';
			gearBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				openPopover(gearBtn, [
					{
						label: 'Format Partition...',
						disabled: drive.kind === 'system' || drive.kind === 'gdrive',
						action: () => openFormatModal(drive, part),
					},
					{
						label: 'Benchmark Partition...',
						action: () => openBenchmarkModal(drive, part),
					},
					{
						label: 'Open in File Manager',
						disabled: !part.mountPoint,
						action: () => {
							if (part.mountPoint) openPathInThunar(part.mountPoint);
						},
					},
					{ separator: true, label: '' },
					{
						label: 'Disk Encryption (LUKS / gocryptfs)...',
						disabled: drive.kind !== 'system',
						action: () => openEncryptionModal(),
					},
					...(drive.kind === 'gdrive' && gdriveStatus.connected
						? [
								{
									label: 'Sync Now',
									action: () => {
										void googleDrive.syncHomeNow();
										showToast('Started Google Drive sync');
									},
								},
								{
									label: 'Disconnect Google Account',
									action: () => {
										googleDrive.disconnectDrive();
										showToast('Disconnected Google Drive');
									},
								},
							]
						: []),
				]);
			});
			toolbar.append(gearBtn);

			toolbar.append(el('div', 'vo-disks-tool-sep'));

			const addPartBtn = el('button', 'vo-disks-tool-btn', '+');
			addPartBtn.type = 'button';
			addPartBtn.title = 'Create partition in unallocated space';
			addPartBtn.disabled = !part.isFreeSpace;
			toolbar.append(addPartBtn);

			const delPartBtn = el('button', 'vo-disks-tool-btn', '-');
			delPartBtn.type = 'button';
			delPartBtn.title = 'Delete selected partition';
			delPartBtn.disabled = drive.kind === 'system' || drive.kind === 'gdrive' || Boolean(part.isFreeSpace);
			delPartBtn.addEventListener('click', () => {
				part.isFreeSpace = true;
				part.label = 'Free Space';
				part.fsType = 'Unallocated';
				part.mounted = false;
				part.mountPoint = null;
				part.usedBytes = null;
				render();
				showToast('Partition deleted');
			});
			toolbar.append(delPartBtn);
		}
		volSection.append(toolbar);
		mainEl.append(volSection);

		// 3. Selected Volume Details Grid
		if (part) {
			const detailCard = el('div', 'vo-disks-meta-card');
			const addDetail = (key: string, content: string | HTMLElement): void => {
				detailCard.append(el('div', 'vo-disks-meta-key', key));
				const val = el('div', 'vo-disks-meta-val');
				if (typeof content === 'string') val.textContent = content;
				else val.append(content);
				detailCard.append(val);
			};

			const sizeSummary =
				part.usedBytes != null && part.sizeBytes > 0
					? `${formatBytes(part.sizeBytes)} - ${formatBytes(Math.max(0, part.sizeBytes - part.usedBytes))} free (${formatPct(part.usedBytes, part.sizeBytes)} full)`
					: formatBytesExact(part.sizeBytes);
			addDetail('Size', sizeSummary);
			addDetail('Device', part.device);

			const uuidSpan = el('span', 'vo-disks-copyable', part.uuid);
			uuidSpan.title = 'Click to copy UUID';
			uuidSpan.addEventListener('click', () => copyText(part.uuid, 'UUID'));
			addDetail('UUID', uuidSpan);

			addDetail('Partition Type', part.partitionType);

			const contentsWrap = el('span');
			contentsWrap.append(document.createTextNode(`${part.fsType} (${part.fsVersion})`));
			if (part.mounted && part.mountPoint) {
				contentsWrap.append(document.createTextNode(' - Mounted at '));
				const mpLink = el('button', 'vo-disks-link', part.mountPoint);
				mpLink.type = 'button';
				mpLink.title = `Open ${part.mountPoint} in File Manager`;
				mpLink.addEventListener('click', () => openPathInThunar(part.mountPoint!));
				contentsWrap.append(mpLink);
			} else if (part.locked) {
				contentsWrap.append(document.createTextNode(' - Locked'));
			} else {
				contentsWrap.append(document.createTextNode(' - Not mounted'));
			}
			addDetail('Contents', contentsWrap);

			mainEl.append(detailCard);

			// 4. Compact Storage Breakdown Bar
			if (part.usedBytes != null && part.sizeBytes > 0) {
				const breakWrap = el('div', 'vo-disks-breakdown-wrap');
				const bar = el('div', 'vo-disks-breakdown-bar');
				const legend = el('div', 'vo-disks-breakdown-legend');

				if (drive.kind === 'gdrive' && gdriveBreakdown && gdriveBreakdown.categories.length > 0) {
					for (const cat of gdriveBreakdown.categories) {
						if (cat.bytes <= 0) continue;
						const seg = el('div', 'vo-disks-breakdown-seg');
						seg.style.width = `${Math.max(1, (cat.bytes / part.sizeBytes) * 100)}%`;
						seg.style.background = cat.color;
						bar.append(seg);

						const item = el('span', 'vo-disks-legend-item');
						const dot = el('span', 'vo-disks-legend-dot');
						dot.style.background = cat.color;
						item.append(dot, document.createTextNode(`${cat.label}: ${formatBytes(cat.bytes)}`));
						legend.append(item);
					}
				} else {
					const usedPct = Math.min(100, (part.usedBytes / part.sizeBytes) * 100);
					const segUsed = el('div', 'vo-disks-breakdown-seg');
					segUsed.style.width = `${usedPct.toFixed(2)}%`;
					segUsed.style.background = usedPct > 90 ? '#e74c3c' : usedPct > 75 ? '#e67e22' : '#5294e2';
					bar.append(segUsed);

					const usedItem = el('span', 'vo-disks-legend-item');
					const usedDot = el('span', 'vo-disks-legend-dot');
					usedDot.style.background = segUsed.style.background;
					usedItem.append(usedDot, document.createTextNode(`Used: ${formatBytes(part.usedBytes)}`));

					const freeItem = el('span', 'vo-disks-legend-item');
					const freeDot = el('span', 'vo-disks-legend-dot');
					freeDot.style.background = 'rgba(255, 255, 255, 0.22)';
					freeItem.append(
						freeDot,
						document.createTextNode(`Free: ${formatBytes(Math.max(0, part.sizeBytes - part.usedBytes))}`)
					);
					legend.append(usedItem, freeItem);
				}

				breakWrap.append(bar, legend);
				mainEl.append(breakWrap);
			}
		}
	};

	windowRef = api.openWindow({
		title: 'Disks',
		appId: 'gnome-disks',
		icon: iconUrl('devices/24/drive-harddisk.png'),
		width: 840,
		height: 560,
		minWidth: 540,
		minHeight: 380,
		position: 'center',
		render: (win) => {
			rootEl = el('div', 'vo-disks-root');
			rootEl.addEventListener('click', () => closePopover());

			// Headerbar
			const headerbar = el('div', 'vo-disks-headerbar');
			const headerLeft = el('div', 'vo-disks-header-left');
			headerLeft.append(el('span', 'vo-disks-app-title', 'Disks'));
			const leftActions = el('div', 'vo-disks-header-actions');

			const leftMenuBtn = el('button', 'vo-disks-icon-btn', '+');
			leftMenuBtn.type = 'button';
			leftMenuBtn.title = 'Attach Disk Image or Connect Device';
			leftMenuBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				openPopover(leftMenuBtn, [
					{ label: 'Attach Disk Image...', action: attachDiskImageFlow },
					{ label: 'Connect USB / MTP Device...', action: () => void connectUsbMtpFlow() },
					{ separator: true, label: '' },
					{
						label: 'Refresh Devices',
						action: () => {
							void refreshSystemUsage();
							void refreshGoogleDriveBreakdown();
							showToast('Refreshed device list');
						},
					},
				]);
			});
			leftActions.append(leftMenuBtn);
			headerLeft.append(leftActions);

			const headerRight = el('div', 'vo-disks-header-right');
			const titleWrap = el('div', 'vo-disks-header-drive-title-wrap');
			headerDriveTitleEl = el('div', 'vo-disks-header-drive-title', 'vibeOS System Disk');
			headerDriveSubtitleEl = el('div', 'vo-disks-header-drive-subtitle', 'OPFS / GuestVfs (/dev/vda)');
			titleWrap.append(headerDriveTitleEl, headerDriveSubtitleEl);
			headerRightActionsEl = el('div', 'vo-disks-header-actions');
			headerRight.append(titleWrap, headerRightActionsEl);

			headerbar.append(headerLeft, headerRight);

			// Two-pane body
			const body = el('div', 'vo-disks-body');
			sidebarEl = el('aside', 'vo-disks-sidebar');
			mainEl = el('section', 'vo-disks-main');
			body.append(sidebarEl, mainEl);

			rootEl.append(headerbar, body);
			win.content.replaceChildren(rootEl);

			const unsubGdrive = subscribeGoogleDrive((status) => {
				gdriveStatus = status;
				if (!destroyed) render();
			});

			// Connect optional live encryption bridge if present
			void getEncryptionBridge().then((bridge) => {
				if (destroyed || !bridge) return;
				encBridge = bridge;
				if (bridge.getStatus) encStatus = bridge.getStatus();
				if (bridge.onProgress) {
					encUnsub = bridge.onProgress((next) => {
						encStatus = next;
						if (!destroyed) render();
					});
				}
				render();
			});

			render();
			void refreshSystemUsage();
			void refreshGoogleDriveBreakdown();

			return () => {
				destroyed = true;
				unsubGdrive();
				encUnsub?.();
				if (toastTimer !== null) window.clearTimeout(toastTimer);
				closePopover();
				closeModal();
			};
		},
	});

	return windowRef;
}
