// GNOME Disks (gnome-disks) port for vibeOS.
// References upstream GNOME/gnome-disk-utility (gdu-window.c, gdu-volume-grid.c,
// gdu-benchmark-dialog.c) and shares live storage state with DiskMountManager / GVfs / Thunar.
import type { DesktopAPI, DesktopWindow } from './types';
import { iconUrl } from './types';
import { getKernel, KERNEL_HOME } from './kernel';
import { openFileManager } from './fileManager';
import {
	GDRIVE_MOUNT_PATH,
	googleDrive,
	subscribeGoogleDrive,
	type GoogleDriveStatus,
} from './googleDriveSync';
import {
	diskMountManager,
	type DiskDriveInfo,
	type DiskPartitionInfo,
} from '../storage/fs/diskMountManager';
import './gnomeDisks.css';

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
	return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(1)} ${units[index]}`;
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

const svgIcon = (paths: string, size = 14, viewBox = '0 0 16 16'): SVGSVGElement => {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('viewBox', viewBox);
	svg.setAttribute('fill', 'currentColor');
	svg.setAttribute('aria-hidden', 'true');
	svg.innerHTML = paths;
	return svg;
};

const ICONS = {
	hamburger: '<rect x="2" y="3" width="12" height="1.6" rx="0.5"/><rect x="2" y="7.2" width="12" height="1.6" rx="0.5"/><rect x="2" y="11.4" width="12" height="1.6" rx="0.5"/>',
	dotsVertical: '<circle cx="8" cy="3.5" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="8" cy="12.5" r="1.4"/>',
	eject: '<path d="M8 3.2L3 9h10L8 3.2zM3 10.8h10v1.8H3v-1.8z"/>',
	minimize: '<rect x="4" y="8" width="8" height="1.5"/>',
	maximize: '<path d="M4.5 4.5h7v7h-7v-7zm1.4 1.4v4.2h4.2V5.9H5.9z"/>',
	close: '<path d="M5.2 4.2L8 7l2.8-2.8 1 1L9 8l2.8 2.8-1 1L8 9l-2.8 2.8-1-1L7 8 4.2 5.2l1-1z"/>',
	stop: '<rect x="3.5" y="3.5" width="9" height="9" rx="0.8"/>',
	play: '<path d="M4.5 3L13 8l-8.5 5V3z"/>',
	plus: '<path d="M7.2 3h1.6v4.2H13v1.6H8.8V13H7.2V8.8H3V7.2h4.2V3z"/>',
	minus: '<rect x="3" y="7.1" width="10" height="1.8" rx="0.5"/>',
	gear: '<path d="M9.3 2h-2.6l-.4 1.7a4.6 4.6 0 0 0-1.1.6L3.6 3.6 2.3 5.8l1.3 1.1a4.8 4.8 0 0 0 0 1.2L2.3 9.2l1.3 2.2 1.6-.7c.3.3.7.5 1.1.6l.4 1.7h2.6l.4-1.7c.4-.1.8-.3 1.1-.6l1.6.7 1.3-2.2-1.3-1.1a4.8 4.8 0 0 0 0-1.2l1.3-1.1-1.3-2.2-1.6.7a4.6 4.6 0 0 0-1.1-.6L9.3 2zM8 5.6a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8z"/>',
	star: '<path d="M8 1.5l1.95 4 4.4.64-3.18 3.1.75 4.38L8 11.55l-3.92 2.07.75-4.38-3.18-3.1 4.4-.64L8 1.5z"/>',
	lock: '<path d="M5 7V5a3 3 0 0 1 6 0v2h1a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h1zm1.5 0h3V5a1.5 1.5 0 0 0-3 0v2z"/>',
	unlock: '<path d="M9.5 7V5a1.5 1.5 0 0 0-3 0H5a3 3 0 0 1 6 0v2h1a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h5.5z"/>',
} as const;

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

const getMtpMount = async (): Promise<MtpMountLike | null> => {
	const win = window as VibeosStorageWindow;
	if (win.__vibeosMtpMount) return win.__vibeosMtpMount;
	const mod = await loadOptionalModule('../storage/mtp/mtpMount');
	if (!mod) return null;
	if (mod.mtpMount && typeof mod.mtpMount === 'object') return mod.mtpMount as MtpMountLike;
	if (mod.default && typeof mod.default === 'object') return mod.default as MtpMountLike;
	return null;
};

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

const syncGoogleDriveToManager = (status: GoogleDriveStatus): void => {
	diskMountManager.updateGoogleDriveState({
		connected: status.connected,
		mounted: status.mounted,
		email: status.email,
		displayName: status.displayName,
		quotaLimit: status.quotaLimit,
		quotaUsage: status.quotaUsage,
		vibeosFolderId: status.vibeosFolderId,
	});
};

export function openGnomeDisks(api: DesktopAPI): DesktopWindow {
	let windowRef: DesktopWindow | null = null;
	let destroyed = false;

	// Selection state
	let drives: DiskDriveInfo[] = [];
	let selectedDriveId = 'vibeos-sys';
	let selectedPartId = 'vda1';
	let selectedLayer: 'fs' | 'luks' = 'fs';

	// Encryption state
	let gdriveStatus: GoogleDriveStatus = googleDrive.getStatus();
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

	// DOM roots
	let rootEl: HTMLElement;
	let headerDriveTitleEl: HTMLElement;
	let headerDriveSubtitleEl: HTMLElement;
	let headerDriveMenuWrapEl: HTMLElement;
	let sidebarEl: HTMLElement;
	let mainEl: HTMLElement;
	let activePopover: HTMLElement | null = null;
	let activeModal: HTMLElement | null = null;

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

	const syncEncryptionToManager = (): void => {
		diskMountManager.updateEncryptionState({
			state: encStatus.state,
			targetMode: encStatus.targetMode,
			locked: encStatus.locked,
			initialized: encStatus.initialized,
		});
	};

	const openPathInThunar = (path: string): void => {
		openFileManager(api, path);
	};

	const getSelectedDrive = (): DiskDriveInfo => {
		const found = drives.find((d) => d.id === selectedDriveId);
		if (found) return found;
		selectedDriveId = drives[0]?.id ?? 'vibeos-sys';
		return drives[0];
	};

	const getSelectedPartition = (drive: DiskDriveInfo): DiskPartitionInfo | null => {
		const found = drive.partitions.find((p) => p.id === selectedPartId);
		if (found) return found;
		const first = drive.partitions[0] ?? null;
		selectedPartId = first?.id ?? '';
		selectedLayer = first?.encrypted && first.locked ? 'luks' : 'fs';
		return first;
	};

	const refreshSystemUsage = async (): Promise<void> => {
		let quotaBytes: number | undefined;
		let originUsage: number | undefined;
		try {
			if (navigator.storage?.estimate) {
				const est = await navigator.storage.estimate();
				if (est.quota && est.quota > 0) {
					quotaBytes = Math.min(est.quota, 256 * 1000 * 1000 * 1000);
				}
				if (typeof est.usage === 'number' && est.usage > 0) {
					originUsage = est.usage;
				}
			}
		} catch {
			// storage estimate unavailable
		}
		const [homeRes, rootRes] = await Promise.all([
			measureVfsDirBytes(KERNEL_HOME, ['/mnt', '/proc', '/dev'], 2000),
			measureVfsDirBytes('/', [KERNEL_HOME, '/mnt', '/proc', '/dev', '/tmp'], 2000),
		]);
		diskMountManager.updateSystemUsage({
			quotaBytes,
			homeBytes: Math.max(homeRes.bytes, originUsage ?? 0, 4096),
			homeFiles: homeRes.files,
			rootBytes: Math.max(rootRes.bytes, 4096),
			rootFiles: rootRes.files,
		});
	};

	// --- Attach Disk Image (.img / .iso / .vhd) ---
	const attachDiskImageFlow = (): void => {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = '.img,.iso,.vhd,.raw,.bin,.dmg';
		input.onchange = async () => {
			const file = input.files?.[0];
			if (!file) return;
			const drive = await diskMountManager.attachDiskImage(file);
			selectedDriveId = drive.id;
			selectedPartId = drive.partitions[0]?.id ?? '';
			selectedLayer = 'fs';
			if (!destroyed) render();
		};
		input.click();
	};

	// --- Connect USB / MTP Device via WebUSB ---
	const connectUsbMtpFlow = async (): Promise<void> => {
		const usb = (navigator as unknown as { usb?: WebUsbLike }).usb;
		if (!usb?.requestDevice) return;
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
			let partitions: DiskPartitionInfo[] = [];

			if (mtp?.connectDevice) {
				try {
					const info = await mtp.connectDevice(device);
					if (info.storages?.length) {
						partitions = info.storages.map((s, i) => {
							const cap = s.capacityBytes ?? 64 * 1000 * 1000 * 1000;
							const free = s.freeBytes ?? null;
							const used = free !== null ? Math.max(0, cap - free) : null;
							return {
								id: s.id ?? `${devId}-s${i}`,
								index: i + 1,
								label: s.label ?? `Internal Storage ${i + 1}`,
								device: `/mnt/mtp/${devId}/s${i}`,
								uuid: `MTP-${device.vendorId.toString(16)}-${i}`,
								partitionType: 'MTP Object Storage',
								fsType: 'MTP',
								fsVersion: 'PTP / MTP 1.1',
								sizeBytes: cap,
								usedBytes: used,
								freeBytes: free,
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
						index: 1,
						label: 'Internal Shared Storage',
						device: `usb://${device.vendorId.toString(16)}:${device.productId.toString(16)}`,
						uuid: device.serialNumber || `USB-${device.vendorId.toString(16)}-${device.productId.toString(16)}`,
						partitionType: 'MTP Object Storage',
						fsType: 'MTP',
						fsVersion: 'WebUSB',
						sizeBytes: 64 * 1000 * 1000 * 1000,
						usedBytes: null,
						freeBytes: null,
						offsetBytes: 0,
						mounted: false,
						mountPoint: null,
						encrypted: false,
						locked: false,
					},
				];
			}

			const totalSize = partitions.reduce((acc, p) => acc + p.sizeBytes, 0);
			const usbDrive: DiskDriveInfo = {
				id: devId,
				kind: 'mtp',
				title: devName,
				device: `usb://${device.vendorId.toString(16).padStart(4, '0')}:${device.productId.toString(16).padStart(4, '0')}`,
				subtitle: 'USB MTP Storage',
				icon: 'devices/32/drive-removable-media.png',
				iconName: 'drive-removable-media',
				model: devName,
				serial: device.serialNumber || 'Unavailable',
				sizeBytes: totalSize,
				partitioning: 'MTP Storage',
				partitions,
				removable: true,
				usbDevice: device,
			};
			diskMountManager.registerMtpDrive(usbDrive, {
				mountStorage: mtp?.mountStorage
					? (storageId) => mtp.mountStorage!(devId, storageId)
					: undefined,
				unmountStorage: mtp?.unmountStorage
					? (storageId) => mtp.unmountStorage!(devId, storageId)
					: undefined,
				disconnect: mtp?.disconnectDevice
					? () => mtp.disconnectDevice!(devId)
					: undefined,
			});
			selectedDriveId = usbDrive.id;
			selectedPartId = usbDrive.partitions[0]?.id ?? '';
			selectedLayer = 'fs';
			if (!destroyed) render();
		} catch {
			// cancelled or unavailable
		}
	};

	// --- Mount / Unmount / Detach ---
	const toggleMountPartition = async (drive: DiskDriveInfo, part: DiskPartitionInfo): Promise<void> => {
		if (drive.kind === 'gdrive') {
			if (!gdriveStatus.connected) {
				const flow = googleDrive.launchOAuthFlow({ syncEnabled: true });
				try {
					await flow.promise;
				} catch {
					// cancelled
				}
				return;
			}
			if (gdriveStatus.mounted) {
				googleDrive.unmountDrive();
			} else {
				await googleDrive.mountDrive();
			}
			return;
		}

		if (drive.kind === 'image' || drive.kind === 'mtp') {
			if (part.mounted) {
				await diskMountManager.unmountPartition(drive.id, part.id);
			} else {
				await diskMountManager.mountPartition(drive.id, part.id);
			}
		}
	};

	const detachDrive = async (drive: DiskDriveInfo): Promise<void> => {
		if (!drive.removable) return;
		await diskMountManager.detachDrive(drive.id);
		selectedDriveId = 'vibeos-sys';
		selectedPartId = 'vda1';
		selectedLayer = 'fs';
		if (!destroyed) render();
	};

	// --- Edit Filesystem Label Modal (authentic gdu-edit-filesystem-dialog.c) ---
	const openEditFilesystemModal = (drive: DiskDriveInfo, part: DiskPartitionInfo): void => {
		closeModal();
		const backdrop = el('div', 'vo-disks-modal-backdrop');
		const modal = el('div', 'vo-disks-modal');

		const header = el('div', 'vo-disks-modal-header');
		header.append(el('div', 'vo-disks-modal-title', 'Change Filesystem Label'));
		const closeBtn = el('button', 'vo-disks-header-btn');
		closeBtn.type = 'button';
		closeBtn.append(svgIcon(ICONS.close, 14));
		closeBtn.addEventListener('click', closeModal);
		header.append(closeBtn);

		const body = el('div', 'vo-disks-modal-body');
		const field = el('div', 'vo-disks-field');
		field.append(el('label', '', 'Label'));
		const input = el('input', 'vo-disks-input');
		input.value = part.label;
		field.append(input);
		body.append(field);

		const footer = el('div', 'vo-disks-modal-footer');
		const cancelBtn = el('button', 'vo-disks-btn', 'Cancel');
		cancelBtn.type = 'button';
		cancelBtn.addEventListener('click', closeModal);
		const changeBtn = el('button', 'vo-disks-btn vo-primary', 'Change');
		changeBtn.type = 'button';
		changeBtn.addEventListener('click', () => {
			if (input.value.trim()) {
				diskMountManager.editPartitionLabel(drive.id, part.id, input.value.trim());
			}
			closeModal();
		});
		footer.append(cancelBtn, changeBtn);

		modal.append(header, body, footer);
		backdrop.append(modal);
		rootEl.append(backdrop);
		activeModal = backdrop;
		window.setTimeout(() => input.focus(), 0);
	};

	// --- Disk Benchmark Modal (matching gdu-benchmark-dialog.c) ---
	const openBenchmarkModal = (drive: DiskDriveInfo, part: DiskPartitionInfo | null): void => {
		closeModal();
		const backdrop = el('div', 'vo-disks-modal-backdrop');
		const modal = el('div', 'vo-disks-modal');

		const header = el('div', 'vo-disks-modal-header');
		const title = el('div', 'vo-disks-modal-title', `Benchmark - ${part ? part.label : drive.title}`);
		const closeBtn = el('button', 'vo-disks-header-btn');
		closeBtn.type = 'button';
		closeBtn.append(svgIcon(ICONS.close, 14));
		header.append(title, closeBtn);

		const body = el('div', 'vo-disks-modal-body');

		const canvas = el('canvas', 'vo-disks-bench-canvas');
		canvas.width = 500;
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
		const statusText = el('span', 'vo-disks-sub-note', 'Ready to benchmark');
		statusText.style.marginRight = 'auto';
		const startBtn = el('button', 'vo-disks-btn vo-primary', 'Start Benchmark...');
		startBtn.type = 'button';
		const cancelBtn = el('button', 'vo-disks-btn', 'Close');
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
				ctx.textAlign = 'right';
				ctx.fillText(`${Math.round(maxRate * (1 - i / 4))} MB/s`, padL - 6, y + 3);
				ctx.textAlign = 'left';
				ctx.fillText(`${(maxAccess * (1 - i / 4)).toFixed(1)} ms`, w - padR + 5, y + 3);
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

			ctx.fillStyle = '#2ecc71';
			accessSamples.forEach((ms, idx) => {
				const x = padL + (plotW * idx) / Math.max(1, totalSamples - 1);
				const y = padT + plotH * (1 - Math.min(1, ms / maxAccess));
				ctx.beginPath();
				ctx.arc(x, y, 2.5, 0, Math.PI * 2);
				ctx.fill();
			});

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

			let benchError: unknown = null;
			try {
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

					if (doWrite && kernelFs) {
						const t0 = performance.now();
						await kernelFs.writeFileBytes(benchPath, payload);
						const dtSec = Math.max(0.0005, (performance.now() - t0) / 1000);
						writeSamples.push(sampleMB / dtSec);
					}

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

					const a0 = performance.now();
					if (kernelFs) {
						await kernelFs.stat(benchPath).catch(() => {});
					} else if (drive.kind === 'image' && drive.fileRef) {
						await drive.fileRef.slice(0, 512).arrayBuffer();
					}
					accessSamples.push(Math.max(0.05, performance.now() - a0));

					const avg = (arr: number[]): number =>
						arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;

					statRead.val.textContent = `${avg(readSamples).toFixed(1)} MB/s`;
					statWrite.val.textContent = writeSamples.length ? `${avg(writeSamples).toFixed(1)} MB/s` : 'Skipped';
					statAccess.val.textContent = `${avg(accessSamples).toFixed(2)} msec`;
					statusText.textContent = `Sample ${i + 1} of ${totalSamples}`;
					drawGraph(totalSamples);

					await new Promise((r) => window.setTimeout(r, 20));
				}
			} catch (err) {
				benchError = err;
			} finally {
				if (kernelFs) {
					await kernelFs.rm(benchPath).catch(() => {});
				}
				running = false;
				startBtn.textContent = 'Start Benchmark...';
				if (benchError) {
					statusText.textContent = `Benchmark failed: ${benchError instanceof Error ? benchError.message : String(benchError)}`;
				} else {
					statusText.textContent = aborted ? 'Benchmark stopped' : 'Benchmark complete';
				}
			}
		});
	};

	// --- LUKS / gocryptfs Encryption Options Modal ---
	const openEncryptionModal = (): void => {
		closeModal();
		const backdrop = el('div', 'vo-disks-modal-backdrop');
		const modal = el('div', 'vo-disks-modal');

		const header = el('div', 'vo-disks-modal-header');
		header.append(el('div', 'vo-disks-modal-title', 'Encryption Options (LUKS / gocryptfs)'));
		const closeBtn = el('button', 'vo-disks-header-btn');
		closeBtn.type = 'button';
		closeBtn.append(svgIcon(ICONS.close, 14));
		closeBtn.addEventListener('click', closeModal);
		header.append(closeBtn);

		const body = el('div', 'vo-disks-modal-body');
		const footer = el('div', 'vo-disks-modal-footer');

		let step: 'overview' | 'setup-pass' | 'setup-recovery' | 'unlock' | 'change-pass' = 'overview';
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
				'Keep this 48-digit recovery key in a safe place.',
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

			const isEncrypted =
				encStatus.initialized &&
				(encStatus.targetMode === 'encrypted' || encStatus.locked || encStatus.state === 'encrypting');

			if (step === 'overview') {
				body.append(
					el(
						'div',
						'vo-disks-info-note',
						isEncrypted
							? 'Volume /home/user is protected with AES-256-GCM (gocryptfs v2 / LUKS).'
							: 'Encrypt /home/user with AES-256-GCM (gocryptfs v2 / LUKS) in the background.'
					)
				);

				const statusGrid = el('div', 'vo-disks-meta-grid');
				const addRow = (k: string, v: string): void => {
					statusGrid.append(el('div', 'vo-disks-meta-key', k), el('div', 'vo-disks-meta-val', v));
				};
				const stateLabel =
					encStatus.state === 'encrypting'
						? 'Encrypting...'
						: encStatus.state === 'decrypting'
							? 'Decrypting...'
							: encStatus.state === 'paused'
								? 'Paused'
								: encStatus.initialized && encStatus.locked
									? 'Encrypted (Locked)'
									: isEncrypted
										? 'Encrypted (Unlocked)'
										: 'Unencrypted';
				addRow('Volume', '/home/user (/dev/vda3)');
				addRow('Status', stateLabel);
				addRow('Cipher', 'AES-256-GCM (gocryptfs v2)');
				if (encStatus.filesTotal > 0) {
					addRow(
						'Progress',
						`${encStatus.filesDone} / ${encStatus.filesTotal} files (${formatBytes(encStatus.bytesDone)} / ${formatBytes(encStatus.bytesTotal)})`
					);
				}
				body.append(statusGrid);

				if (encStatus.state === 'encrypting' || encStatus.state === 'decrypting') {
					const pct = encStatus.filesTotal > 0 ? Math.min(100, (encStatus.filesDone / encStatus.filesTotal) * 100) : 0;
					const track = el('div', 'vo-disks-progress-track');
					const fill = el('div', 'vo-disks-progress-fill');
					fill.style.width = `${pct.toFixed(1)}%`;
					track.append(fill);
					body.append(track);
				}

				const closeFooterBtn = el('button', 'vo-disks-btn', 'Close');
				closeFooterBtn.type = 'button';
				closeFooterBtn.addEventListener('click', closeModal);

				if (!isEncrypted && encStatus.state === 'idle') {
					const turnOnBtn = el('button', 'vo-disks-btn vo-primary', 'Turn on Encryption...');
					turnOnBtn.type = 'button';
					turnOnBtn.addEventListener('click', () => {
						modalError = '';
						step = 'setup-pass';
						renderModalContent();
					});
					footer.append(closeFooterBtn, turnOnBtn);
				} else if (encStatus.locked) {
					const unlockBtn = el('button', 'vo-disks-btn vo-primary', 'Unlock...');
					unlockBtn.type = 'button';
					unlockBtn.addEventListener('click', () => {
						modalError = '';
						step = 'unlock';
						renderModalContent();
					});
					footer.append(closeFooterBtn, unlockBtn);
				} else {
					const lockBtn = el('button', 'vo-disks-btn', 'Lock');
					lockBtn.type = 'button';
					lockBtn.addEventListener('click', async () => {
						if (encBridge?.lock) {
							await encBridge.lock();
						} else {
							encStatus = { ...encStatus, locked: true, state: 'idle' };
						}
						syncEncryptionToManager();
						renderModalContent();
					});

					const changeBtn = el('button', 'vo-disks-btn', 'Change Passphrase...');
					changeBtn.type = 'button';
					changeBtn.addEventListener('click', () => {
						modalError = '';
						step = 'change-pass';
						renderModalContent();
					});

					const decryptBtn = el('button', 'vo-disks-btn vo-danger', 'Turn off Encryption');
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
						syncEncryptionToManager();
						renderModalContent();
					});
					footer.append(closeFooterBtn, lockBtn, changeBtn, decryptBtn);
				}
				return;
			}

			if (step === 'setup-pass') {
				const f1 = el('div', 'vo-disks-field');
				f1.append(el('label', '', 'Passphrase'));
				const passInput = el('input', 'vo-disks-input');
				passInput.type = 'password';
				f1.append(passInput);

				const f2 = el('div', 'vo-disks-field');
				f2.append(el('label', '', 'Confirm Passphrase'));
				const confirmInput = el('input', 'vo-disks-input');
				confirmInput.type = 'password';
				f2.append(confirmInput);

				body.append(f1, f2);

				const backBtn = el('button', 'vo-disks-btn', 'Back');
				backBtn.type = 'button';
				backBtn.addEventListener('click', () => {
					modalError = '';
					step = 'overview';
					renderModalContent();
				});

				const nextBtn = el('button', 'vo-disks-btn vo-primary', 'Next');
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
					modalError = '';
					if (encBridge?.initVault) {
						try {
							const res = await encBridge.initVault(p1);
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
					el('div', 'vo-disks-info-note', 'Save this 48-digit recovery key before starting encryption.')
				);
				body.append(el('div', 'vo-disks-recovery-box', generatedRecoveryKey));

				const btnRow = el('div', 'vo-disks-enc-banner-row');
				const dlBtn = el('button', 'vo-disks-btn', 'Save Recovery Key (.txt)');
				dlBtn.type = 'button';
				dlBtn.addEventListener('click', () => downloadRecoveryKey(generatedRecoveryKey));
				btnRow.append(dlBtn);
				body.append(btnRow);

				const confirmRow = el('label', 'vo-disks-check-row');
				const confirmBox = document.createElement('input');
				confirmBox.type = 'checkbox';
				confirmRow.append(confirmBox, document.createTextNode('I have saved my 48-digit recovery key'));
				body.append(confirmRow);

				const startBtn = el('button', 'vo-disks-btn vo-primary', 'Start Encrypting');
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
						encStatus = {
							state: 'idle',
							targetMode: 'encrypted',
							locked: false,
							initialized: true,
							filesDone: 1,
							filesTotal: 1,
							bytesDone: 0,
							bytesTotal: 0,
							throughputMBs: 0,
							currentPath: '',
							lastError: null,
						};
					}
					syncEncryptionToManager();
					step = 'overview';
					renderModalContent();
				});

				const cancelBtn = el('button', 'vo-disks-btn', 'Cancel');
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
				f.append(secretInput);
				body.append(f);

				const backBtn = el('button', 'vo-disks-btn', 'Back');
				backBtn.type = 'button';
				backBtn.addEventListener('click', () => {
					modalError = '';
					step = 'overview';
					renderModalContent();
				});

				const unlockBtn = el('button', 'vo-disks-btn vo-primary', 'Unlock');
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
					syncEncryptionToManager();
					step = 'overview';
					renderModalContent();
				});
				footer.append(backBtn, unlockBtn);
				window.setTimeout(() => secretInput.focus(), 0);
				return;
			}

			if (step === 'change-pass') {
				const f1 = el('div', 'vo-disks-field');
				f1.append(el('label', '', 'Current Passphrase'));
				const curInput = el('input', 'vo-disks-input');
				curInput.type = 'password';
				f1.append(curInput);

				const f2 = el('div', 'vo-disks-field');
				f2.append(el('label', '', 'New Passphrase'));
				const newInput = el('input', 'vo-disks-input');
				newInput.type = 'password';
				f2.append(newInput);

				body.append(f1, f2);

				const backBtn = el('button', 'vo-disks-btn', 'Back');
				backBtn.type = 'button';
				backBtn.addEventListener('click', () => {
					modalError = '';
					step = 'overview';
					renderModalContent();
				});
				const saveBtn = el('button', 'vo-disks-btn vo-primary', 'Change');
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
	const openFormatModal = (drive: DiskDriveInfo, part: DiskPartitionInfo | null): void => {
		closeModal();
		const backdrop = el('div', 'vo-disks-modal-backdrop');
		const modal = el('div', 'vo-disks-modal');

		const header = el('div', 'vo-disks-modal-header');
		header.append(
			el('div', 'vo-disks-modal-title', part ? `Format Volume (${part.device})` : `Format Disk (${drive.device})`)
		);
		const closeBtn = el('button', 'vo-disks-header-btn');
		closeBtn.type = 'button';
		closeBtn.append(svgIcon(ICONS.close, 14));
		closeBtn.addEventListener('click', closeModal);
		header.append(closeBtn);

		const body = el('div', 'vo-disks-modal-body');
		if (drive.kind === 'system' || drive.kind === 'gdrive') {
			body.append(
				el('div', 'vo-disks-info-note', 'Active system and cloud volumes cannot be formatted while mounted.')
			);
		}

		const fLabel = el('div', 'vo-disks-field');
		fLabel.append(el('label', '', 'Volume Name'));
		const labelInput = el('input', 'vo-disks-input');
		labelInput.value = part ? part.label : drive.title;
		fLabel.append(labelInput);

		const fType = el('div', 'vo-disks-field');
		fType.append(el('label', '', 'Type'));
		const fsSelect = el('select', 'vo-disks-select');
		for (const fs of ['ext4', 'fat32', 'exfat', 'ntfs']) {
			const opt = document.createElement('option');
			opt.value = fs;
			opt.textContent = fs === 'ext4' ? 'Internal disk for use with Linux systems only (Ext4)' : fs.toUpperCase();
			if (part && part.fsType.toLowerCase() === fs) opt.selected = true;
			fsSelect.append(opt);
		}
		fType.append(fsSelect);
		body.append(fLabel, fType);

		const footer = el('div', 'vo-disks-modal-footer');
		const cancelBtn = el('button', 'vo-disks-btn', 'Cancel');
		cancelBtn.type = 'button';
		cancelBtn.addEventListener('click', closeModal);
		const formatBtn = el('button', 'vo-disks-btn vo-danger', 'Format');
		formatBtn.type = 'button';
		formatBtn.disabled = drive.kind === 'system' || drive.kind === 'gdrive';
		formatBtn.addEventListener('click', async () => {
			await diskMountManager.formatPartition(drive.id, part ? part.id : null, {
				label: labelInput.value.trim() || (part ? part.label : 'New Volume'),
				fsType: fsSelect.value,
			});
			closeModal();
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
		drives = diskMountManager.getDrives();
		const drive = getSelectedDrive();
		if (!drive) return;
		const part = getSelectedPartition(drive);

		// Headerbar right title + device path
		headerDriveTitleEl.textContent = drive.title;
		headerDriveSubtitleEl.textContent = drive.device;
		headerDriveMenuWrapEl.replaceChildren();

		if (drive.removable) {
			const ejectBtn = el('button', 'vo-disks-header-btn');
			ejectBtn.type = 'button';
			ejectBtn.setAttribute('aria-label', 'Detach / Eject');
			ejectBtn.append(svgIcon(ICONS.eject, 14));
			ejectBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				void detachDrive(drive);
			});
			headerDriveMenuWrapEl.append(ejectBtn);
		}

		const driveMenuBtn = el('button', 'vo-disks-header-btn');
		driveMenuBtn.type = 'button';
		driveMenuBtn.setAttribute('aria-label', 'Drive Options');
		driveMenuBtn.append(svgIcon(ICONS.dotsVertical, 14));
		driveMenuBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			openPopover(driveMenuBtn, [
				{
					label: 'Format Disk...',
					disabled: drive.kind === 'system' || drive.kind === 'gdrive',
					action: () => openFormatModal(drive, null),
				},
				{
					label: 'Benchmark Disk...',
					action: () => openBenchmarkModal(drive, null),
				},
				...(drive.kind === 'system'
					? [
							{ separator: true, label: '' },
							{
								label: 'Encryption Options...',
								action: () => openEncryptionModal(),
							},
						]
					: []),
				...(drive.removable
					? [
							{ separator: true, label: '' },
							{
								label: drive.kind === 'image' ? 'Detach Loop Device' : 'Eject',
								action: () => void detachDrive(drive),
							},
						]
					: []),
			]);
		});
		headerDriveMenuWrapEl.append(driveMenuBtn);

		// Left Sidebar (full-bleed rows matching gnome-disk-utility)
		sidebarEl.replaceChildren();
		const list = el('div', 'vo-disks-drive-list');
		for (const d of drives) {
			const row = el('button', 'vo-disks-drive-row' + (d.id === drive.id ? ' vo-selected' : ''));
			row.type = 'button';
			const img = el('img', 'vo-disks-drive-icon');
			img.src = iconUrl(d.icon);
			img.alt = '';
			const info = el('div', 'vo-disks-drive-row-info');
			info.append(
				el('div', 'vo-disks-drive-row-name', d.title),
				el('div', 'vo-disks-drive-row-sub', d.subtitle)
			);
			row.append(img, info);
			row.addEventListener('click', () => {
				selectedDriveId = d.id;
				const firstPart = d.partitions[0] ?? null;
				selectedPartId = firstPart?.id ?? '';
				selectedLayer = firstPart?.encrypted && firstPart.locked ? 'luks' : 'fs';
				render();
			});
			list.append(row);
		}
		sidebarEl.append(list);

		// Right Detail Pane
		mainEl.replaceChildren();

		// 1. Borderless Drive Metadata Grid (Model, Serial Number, Size, Partitioning)
		const metaGrid = el('div', 'vo-disks-meta-grid');
		const addMetaRow = (key: string, value: string): void => {
			metaGrid.append(el('div', 'vo-disks-meta-key', key), el('div', 'vo-disks-meta-val', value));
		};
		addMetaRow('Model', drive.model);
		addMetaRow('Serial Number', drive.serial);
		addMetaRow('Size', formatBytesExact(drive.sizeBytes));
		addMetaRow('Partitioning', drive.partitioning);
		mainEl.append(metaGrid);

		// Active background encryption/decryption progress bar (only while running)
		if (drive.kind === 'system' && (encStatus.state === 'encrypting' || encStatus.state === 'decrypting')) {
			const banner = el('div', 'vo-disks-enc-banner');
			const topRow = el('div', 'vo-disks-enc-banner-row');
			const label =
				encStatus.state === 'encrypting'
					? `Encrypting /home/user (${encStatus.filesDone}/${encStatus.filesTotal} files, ${encStatus.throughputMBs.toFixed(1)} MB/s)`
					: `Decrypting /home/user (${encStatus.filesDone}/${encStatus.filesTotal} files)`;
			topRow.append(el('span', '', label));
			const manageBtn = el('button', 'vo-disks-btn', 'Encryption Options...');
			manageBtn.type = 'button';
			manageBtn.addEventListener('click', openEncryptionModal);
			topRow.append(manageBtn);
			banner.append(topRow);
			const pct = encStatus.filesTotal > 0 ? Math.min(100, (encStatus.filesDone / encStatus.filesTotal) * 100) : 0;
			const track = el('div', 'vo-disks-progress-track');
			const fill = el('div', 'vo-disks-progress-fill');
			fill.style.width = `${pct.toFixed(1)}%`;
			track.append(fill);
			banner.append(track);
			mainEl.append(banner);
		}

		// 2. Bold Volumes Heading
		mainEl.append(el('div', 'vo-disks-volumes-heading', 'Volumes'));

		// 3. Proportional Volumes Partition Grid (140px tall)
		const grid = el('div', 'vo-disks-volume-grid');
		const totalPartBytes = drive.partitions.reduce((sum, p) => sum + Math.max(1, p.sizeBytes), 0) || 1;

		for (const p of drive.partitions) {
			const pctShare = Math.max(8, (p.sizeBytes / totalPartBytes) * 100);
			const col = el('div', 'vo-disks-vol-col');
			col.style.flexGrow = String(Math.round(pctShare));
			col.style.flexBasis = `${Math.round(pctShare)}%`;

			if (p.encrypted && !p.isFreeSpace) {
				// Stacked LUKS container (top) + unlocked filesystem (bottom)
				const luksCell = el(
					'button',
					'vo-disks-vol-cell' + (part && p.id === part.id && selectedLayer === 'luks' ? ' vo-selected' : '')
				);
				luksCell.type = 'button';
				luksCell.append(
					el('div', 'vo-disks-vol-line', `Partition ${p.index}`),
					el('div', 'vo-disks-vol-line vo-muted', `${formatBytes(p.sizeBytes)} LUKS`)
				);
				const luksBadges = el('div', 'vo-disks-vol-badges');
				if (p.configured) luksBadges.append(svgIcon(ICONS.star, 11));
				luksBadges.append(svgIcon(p.locked ? ICONS.lock : ICONS.unlock, 11));
				luksCell.append(luksBadges);
				luksCell.addEventListener('click', () => {
					selectedPartId = p.id;
					selectedLayer = 'luks';
					render();
				});
				col.append(luksCell);

				if (!p.locked) {
					const fsCell = el(
						'button',
						'vo-disks-vol-cell' + (part && p.id === part.id && selectedLayer === 'fs' ? ' vo-selected' : '')
					);
					fsCell.type = 'button';
					fsCell.append(
						el('div', 'vo-disks-vol-line', p.label),
						el('div', 'vo-disks-vol-line vo-muted', `${formatBytes(p.sizeBytes)} ${p.fsType}`)
					);
					const fsBadges = el('div', 'vo-disks-vol-badges');
					if (p.configured) fsBadges.append(svgIcon(ICONS.star, 11));
					if (p.mounted) fsBadges.append(svgIcon(ICONS.play, 10));
					fsCell.append(fsBadges);
					fsCell.addEventListener('click', () => {
						selectedPartId = p.id;
						selectedLayer = 'fs';
						render();
					});
					col.append(fsCell);
				}
			} else {
				const cell = el(
					'button',
					'vo-disks-vol-cell' +
						(p.isFreeSpace ? ' vo-free-space' : '') +
						(part && p.id === part.id ? ' vo-selected' : '')
				);
				cell.type = 'button';
				if (p.isFreeSpace) {
					cell.append(
						el('div', 'vo-disks-vol-line', 'Free Space'),
						el('div', 'vo-disks-vol-line vo-muted', formatBytes(p.sizeBytes))
					);
				} else {
					const partLine =
						p.label && p.label !== `Partition ${p.index}`
							? `Partition ${p.index}: ${p.label}`
							: `Partition ${p.index}`;
					cell.append(
						el('div', 'vo-disks-vol-line', 'Filesystem'),
						el('div', 'vo-disks-vol-line', partLine),
						el('div', 'vo-disks-vol-line vo-muted', `${formatBytes(p.sizeBytes)} ${p.fsType}`)
					);
					const badges = el('div', 'vo-disks-vol-badges');
					if (p.configured) badges.append(svgIcon(ICONS.star, 11));
					if (p.mounted) badges.append(svgIcon(ICONS.play, 10));
					if (badges.childElementCount > 0) cell.append(badges);
				}
				cell.addEventListener('click', () => {
					selectedPartId = p.id;
					selectedLayer = 'fs';
					render();
				});
				col.append(cell);
			}

			grid.append(col);
		}
		mainEl.append(grid);

		// 4. Attached Action Toolbar directly beneath Volumes Grid
		const toolbar = el('div', 'vo-disks-vol-toolbar');
		if (part) {
			const leftGroup = el('div', 'vo-disks-tool-group');

			if (part.isFreeSpace) {
				const addBtn = el('button', 'vo-disks-tool-btn');
				addBtn.type = 'button';
				addBtn.setAttribute('aria-label', 'Create partition in unallocated space');
				addBtn.append(svgIcon(ICONS.plus, 13));
				addBtn.addEventListener('click', () => openFormatModal(drive, part));
				leftGroup.append(addBtn);
			} else if (part.encrypted && selectedLayer === 'luks') {
				const lockBtn = el('button', 'vo-disks-tool-btn');
				lockBtn.type = 'button';
				lockBtn.setAttribute('aria-label', part.locked ? 'Unlock' : 'Lock');
				lockBtn.append(svgIcon(part.locked ? ICONS.unlock : ICONS.lock, 13));
				lockBtn.addEventListener('click', openEncryptionModal);
				leftGroup.append(lockBtn);
			} else {
				const mountBtn = el('button', 'vo-disks-tool-btn');
				mountBtn.type = 'button';
				mountBtn.setAttribute('aria-label', part.mounted ? 'Unmount' : 'Mount');
				mountBtn.append(svgIcon(part.mounted ? ICONS.stop : ICONS.play, 12));
				mountBtn.disabled = drive.kind === 'system';
				mountBtn.addEventListener('click', () => void toggleMountPartition(drive, part));
				leftGroup.append(mountBtn);
			}

			const gearBtn = el('button', 'vo-disks-tool-btn');
			gearBtn.type = 'button';
			gearBtn.setAttribute('aria-label', 'Additional partition options');
			gearBtn.append(svgIcon(ICONS.gear, 13));
			gearBtn.disabled = Boolean(part.isFreeSpace);
			gearBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				openPopover(gearBtn, [
					{
						label: 'Format Partition...',
						disabled: drive.kind === 'system' || drive.kind === 'gdrive',
						action: () => openFormatModal(drive, part),
					},
					{
						label: 'Edit Filesystem...',
						disabled: drive.kind === 'gdrive',
						action: () => openEditFilesystemModal(drive, part),
					},
					...(drive.kind === 'system' && part.id === 'vda3'
						? [
								{
									label: 'Encryption Options...',
									action: () => openEncryptionModal(),
								},
							]
						: []),
					{ separator: true, label: '' },
					{
						label: 'Benchmark Partition...',
						action: () => openBenchmarkModal(drive, part),
					},
					...(drive.kind === 'gdrive' && gdriveStatus.connected
						? [
								{ separator: true, label: '' },
								{
									label: 'Sync Now',
									action: () => void googleDrive.syncHomeNow(),
								},
								{
									label: 'Disconnect Google Account',
									action: () => googleDrive.disconnectDrive(),
								},
							]
						: []),
				]);
			});
			leftGroup.append(gearBtn);
			toolbar.append(leftGroup);

			toolbar.append(el('div', 'vo-disks-tool-bar-spacer'));

			const delBtn = el('button', 'vo-disks-tool-btn vo-delete-btn');
			delBtn.type = 'button';
			delBtn.setAttribute('aria-label', 'Delete selected partition');
			delBtn.append(svgIcon(ICONS.minus, 13));
			delBtn.disabled = drive.kind === 'system' || drive.kind === 'gdrive' || Boolean(part.isFreeSpace);
			delBtn.addEventListener('click', () => {
				void diskMountManager.deletePartition(drive.id, part.id);
			});
			toolbar.append(delBtn);
		}
		mainEl.append(toolbar);

		// 5. Borderless Selected Volume Metadata Grid (Size, Contents, Device, UUID, Partition Type)
		if (part) {
			const detailGrid = el('div', 'vo-disks-meta-grid vo-disks-vol-meta');
			const addDetail = (key: string, content: string | HTMLElement): void => {
				detailGrid.append(el('div', 'vo-disks-meta-key', key));
				const val = el('div', 'vo-disks-meta-val');
				if (typeof content === 'string') val.textContent = content;
				else val.append(content);
				detailGrid.append(val);
			};

			if (part.isFreeSpace) {
				addDetail('Size', formatBytesExact(part.sizeBytes));
				addDetail('Contents', 'Unallocated Space');
			} else if (part.encrypted && selectedLayer === 'luks') {
				addDetail('Size', formatBytesExact(part.sizeBytes));
				addDetail('Contents', `LUKS Encryption (version 2) - ${part.locked ? 'Locked' : 'Unlocked'}`);
				addDetail('Device', part.backingDevice ?? part.device);
				addDetail('UUID', part.luksUuid ?? part.uuid);
				addDetail('Partition Type', 'Linux LUKS');
			} else {
				const freeBytes =
					part.freeBytes !== null
						? part.freeBytes
						: part.usedBytes !== null
							? Math.max(0, part.sizeBytes - part.usedBytes)
							: null;
				const usedBytes =
					part.usedBytes !== null
						? part.usedBytes
						: freeBytes !== null
							? Math.max(0, part.sizeBytes - freeBytes)
							: null;

				const sizeSummary =
					usedBytes !== null && freeBytes !== null && part.sizeBytes > 0
						? `${formatBytes(part.sizeBytes)} - ${formatBytes(freeBytes)} free (${formatPct(usedBytes, part.sizeBytes)} full)`
						: formatBytesExact(part.sizeBytes);
				addDetail('Size', sizeSummary);

				const contentsWrap = el('span');
				contentsWrap.append(
					document.createTextNode(
						part.fsVersion ? `${part.fsType} (${part.fsVersion})` : part.fsType
					)
				);
				if (part.mounted && part.mountPoint) {
					contentsWrap.append(document.createTextNode(' - Mounted at '));
					const mpLink = el('button', 'vo-disks-link', part.mountPoint);
					mpLink.type = 'button';
					mpLink.addEventListener('click', () => openPathInThunar(part.mountPoint!));
					contentsWrap.append(mpLink);
				} else if (part.locked) {
					contentsWrap.append(document.createTextNode(' - Locked'));
				} else {
					contentsWrap.append(document.createTextNode(' - Not mounted'));
				}
				addDetail('Contents', contentsWrap);
				addDetail('Device', part.device);
				addDetail('UUID', part.uuid);
				addDetail('Partition Type', part.partitionType);
			}

			mainEl.append(detailGrid);
		}
	};

	windowRef = api.openWindow({
		title: 'Disks',
		appId: 'gnome-disks',
		icon: iconUrl('devices/24/drive-harddisk.png'),
		width: 820,
		height: 540,
		minWidth: 540,
		minHeight: 380,
		position: 'center',
		frameless: true,
		render: (win) => {
			rootEl = el('div', 'vo-disks-root');
			rootEl.addEventListener('click', () => closePopover());

			// Split Arc-Dark CSD Headerbar
			const headerbar = el('div', 'vo-disks-headerbar');

			const headerLeft = el('div', 'vo-disks-header-left');
			const appIcon = el('img', 'vo-disks-app-icon');
			appIcon.src = iconUrl('devices/24/drive-harddisk.png');
			appIcon.alt = '';

			const appTitle = el('span', 'vo-disks-app-title', 'Disks');

			const hamburgerBtn = el('button', 'vo-disks-header-btn');
			hamburgerBtn.type = 'button';
			hamburgerBtn.setAttribute('aria-label', 'Menu');
			hamburgerBtn.append(svgIcon(ICONS.hamburger, 14));
			hamburgerBtn.addEventListener('mousedown', (e) => e.stopPropagation());
			hamburgerBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				openPopover(hamburgerBtn, [
					{ label: 'Attach Disk Image...', action: attachDiskImageFlow },
					{ label: 'Connect USB / MTP Device...', action: () => void connectUsbMtpFlow() },
					{ separator: true, label: '' },
					{
						label: 'Refresh',
						action: () => {
							void refreshSystemUsage();
						},
					},
				]);
			});
			headerLeft.append(appIcon, appTitle, hamburgerBtn);

			const headerRight = el('div', 'vo-disks-header-right');
			const leftSpacer = el('div', 'vo-disks-header-spacer');

			const titleWrap = el('div', 'vo-disks-header-drive-title-wrap');
			headerDriveTitleEl = el('div', 'vo-disks-header-drive-title', '64 GB Disk');
			headerDriveSubtitleEl = el('div', 'vo-disks-header-drive-subtitle', '/dev/vda');
			titleWrap.append(headerDriveTitleEl, headerDriveSubtitleEl);

			const rightActions = el('div', 'vo-disks-header-actions');
			headerDriveMenuWrapEl = el('div', 'vo-disks-header-actions');
			headerDriveMenuWrapEl.addEventListener('mousedown', (e) => e.stopPropagation());

			const csdSep = el('div', 'vo-disks-csd-sep');

			const winControls = el('div', 'vo-disks-win-controls');

			const minBtn = el('button', 'vo-disks-win-btn vo-disks-win-min');
			minBtn.type = 'button';
			minBtn.setAttribute('aria-label', 'Minimize window');
			minBtn.append(svgIcon(ICONS.minimize, 14));
			minBtn.addEventListener('mousedown', (e) => e.stopPropagation());
			minBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				win.minimize();
			});

			const maxBtn = el('button', 'vo-disks-win-btn vo-disks-win-max');
			maxBtn.type = 'button';
			maxBtn.setAttribute('aria-label', 'Maximize window');
			maxBtn.append(svgIcon(ICONS.maximize, 14));
			maxBtn.addEventListener('mousedown', (e) => e.stopPropagation());
			maxBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				win.toggleMaximize();
			});

			const closeWinBtn = el('button', 'vo-disks-win-btn vo-disks-win-close');
			closeWinBtn.type = 'button';
			closeWinBtn.setAttribute('aria-label', 'Close Disks');
			closeWinBtn.append(svgIcon(ICONS.close, 12));
			closeWinBtn.addEventListener('mousedown', (e) => e.stopPropagation());
			closeWinBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				win.close();
			});

			winControls.append(minBtn, maxBtn, closeWinBtn);
			rightActions.append(headerDriveMenuWrapEl, csdSep, winControls);
			headerRight.append(leftSpacer, titleWrap, rightActions);

			headerbar.append(headerLeft, headerRight);
			const unbindTitlebar = win.bindTitlebar(headerbar);

			// Two-pane body
			const body = el('div', 'vo-disks-body');
			sidebarEl = el('aside', 'vo-disks-sidebar');
			mainEl = el('section', 'vo-disks-main');
			body.append(sidebarEl, mainEl);

			rootEl.append(headerbar, body);
			win.content.replaceChildren(rootEl);

			syncGoogleDriveToManager(gdriveStatus);
			const unsubGdrive = subscribeGoogleDrive((status) => {
				gdriveStatus = status;
				syncGoogleDriveToManager(status);
			});

			const unsubDisks = diskMountManager.subscribe(() => {
				if (!destroyed) render();
			});

			void getEncryptionBridge().then((bridge) => {
				if (destroyed || !bridge) return;
				encBridge = bridge;
				if (bridge.getStatus) {
					encStatus = bridge.getStatus();
					syncEncryptionToManager();
				}
				if (bridge.onProgress) {
					encUnsub = bridge.onProgress((st) => {
						encStatus = st;
						syncEncryptionToManager();
					});
				}
			});

			render();
			void refreshSystemUsage();

			return () => {
				destroyed = true;
				unbindTitlebar();
				unsubGdrive();
				unsubDisks();
				encUnsub?.();
				closePopover();
				closeModal();
			};
		},
	});

	return windowRef;
}
