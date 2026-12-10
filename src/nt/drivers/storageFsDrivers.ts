// Windows Storage, Controller, Bus, and Filesystem Drivers (Windows 1.0 through Windows 11).
// Implements 27 real kernel-mode and Win9x VxD/PDR drivers with block I/O, MBR/GPT parsing,
// FAT12/16/32, NTFS, ISO9660/CDFS, UDF, FltMgr minifilters, SMB/MUP/RDBSS, and NT IOCTL/FSCTL dispatch.

import { FileAttributes, NtFileDisposition, NtStatus } from '../types';

export const StorageNtStatus = {
	...NtStatus,
	STATUS_INVALID_DEVICE_REQUEST: 0xc0000010,
	STATUS_NO_MEDIA_IN_DEVICE: 0xc0000013,
	STATUS_UNRECOGNIZED_MEDIA: 0xc0000014,
	STATUS_NONEXISTENT_SECTOR: 0xc0000015,
	STATUS_BUFFER_TOO_SMALL: 0xc0000023,
	STATUS_MEDIA_WRITE_PROTECTED: 0xc00000a2,
	STATUS_DEVICE_NOT_READY: 0xc00000a3,
	STATUS_BAD_NETWORK_PATH: 0xc00000be,
	STATUS_BAD_NETWORK_NAME: 0xc00000cc,
	STATUS_UNRECOGNIZED_VOLUME: 0xc000014f,
	STATUS_IO_DEVICE_ERROR: 0xc0000185,
	STATUS_VOLUME_DISMOUNTED: 0xc000026e,
} as const;

export const IrpMajorFunction = {
	IRP_MJ_CREATE: 0x00,
	IRP_MJ_CLOSE: 0x02,
	IRP_MJ_READ: 0x03,
	IRP_MJ_WRITE: 0x04,
	IRP_MJ_QUERY_INFORMATION: 0x05,
	IRP_MJ_SET_INFORMATION: 0x06,
	IRP_MJ_FLUSH_BUFFERS: 0x09,
	IRP_MJ_DIRECTORY_CONTROL: 0x0c,
	IRP_MJ_FILE_SYSTEM_CONTROL: 0x0d,
	IRP_MJ_DEVICE_CONTROL: 0x0e,
	IRP_MJ_INTERNAL_DEVICE_CONTROL: 0x0f,
	IRP_MJ_PNP: 0x1b,
} as const;

export type IrpMajorFunctionCode = (typeof IrpMajorFunction)[keyof typeof IrpMajorFunction];

export const StorageIoctl = {
	IOCTL_CDROM_READ_TOC: 0x00024000,
	IOCTL_DISK_GET_DRIVE_GEOMETRY: 0x00070000,
	IOCTL_DISK_GET_PARTITION_INFO_EX: 0x00070048,
	IOCTL_DISK_GET_DRIVE_GEOMETRY_EX: 0x000700a0,
	IOCTL_DISK_GET_LENGTH_INFO: 0x0007405c,
	IOCTL_STORAGE_QUERY_PROPERTY: 0x002d1400,
	IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS: 0x00560000,
} as const;

export const FsctlCode = {
	FSCTL_LOCK_VOLUME: 0x00090018,
	FSCTL_UNLOCK_VOLUME: 0x0009001c,
	FSCTL_DISMOUNT_VOLUME: 0x00090020,
	FSCTL_IS_VOLUME_MOUNTED: 0x00090028,
	FSCTL_GET_NTFS_VOLUME_DATA: 0x00090064,
} as const;

export const FileInfoClass = {
	FileDirectoryInformation: 1,
	FileBasicInformation: 4,
	FileStandardInformation: 5,
	FileNameInformation: 9,
	FileRenameInformation: 10,
	FileDispositionInformation: 13,
	FileAllInformation: 18,
	FileEndOfFileInformation: 20,
} as const;

export const StorageBusType = {
	BusTypeUnknown: 0x00,
	BusTypeScsi: 0x01,
	BusTypeAtapi: 0x02,
	BusTypeAta: 0x03,
	BusTypeSata: 0x0b,
	BusTypeNvme: 0x11,
	BusTypeFileBackedVirtual: 0x0f,
} as const;

export const MediaType = {
	Unknown: 0x00,
	F3_1Pt44_512: 0x05,
	RemovableMedia: 0x0b,
	FixedMedia: 0x0c,
} as const;

export const PartitionStyle = {
	PARTITION_STYLE_MBR: 0,
	PARTITION_STYLE_GPT: 1,
	PARTITION_STYLE_RAW: 2,
} as const;

export const ScsiOpcode = {
	TEST_UNIT_READY: 0x00,
	INQUIRY: 0x12,
	READ_CAPACITY_10: 0x25,
	READ_10: 0x28,
	WRITE_10: 0x2a,
	SYNCHRONIZE_CACHE: 0x35,
	READ_TOC: 0x43,
} as const;

export const FltPreOpCallbackStatus = {
	FLT_PREOP_SUCCESS_WITH_CALLBACK: 0,
	FLT_PREOP_SUCCESS_NO_CALLBACK: 1,
	FLT_PREOP_COMPLETE: 2,
} as const;

export const FltPostOpCallbackStatus = {
	FLT_POSTOP_FINISHED_PROCESSING: 0,
} as const;

export type StorageFsDriverCategory =
	| 'controller'
	| 'port'
	| 'class'
	| 'partition'
	| 'volume'
	| 'filesystem'
	| 'filter'
	| 'network-fs'
	| 'vxd';

export interface StorageFsDriverDescriptor {
	filename: string;
	displayName: string;
	category: StorageFsDriverCategory;
	era: 'win9x' | 'nt' | 'both';
	windowsVersions: string;
	deviceNames: string[];
	description: string;
}

export interface BlockDevice {
	readonly id: string;
	readonly name: string;
	readonly sectorSize: number;
	readonly sectorCount: number;
	readonly readOnly: boolean;
	readonly removable: boolean;
	readonly mediaType: number;
	readonly busType: number;
	readonly vendorId: string;
	readonly productId: string;
	readonly productRevision: string;
	readonly serialNumber: string;
	readSectors(lba: number, count: number): Uint8Array;
	writeSectors(lba: number, data: Uint8Array): void;
	flush(): void;
}

export interface DriverIrp {
	majorFunction: IrpMajorFunctionCode;
	minorFunction?: number;
	deviceName?: string;
	volumeId?: string;
	path?: string;
	handle?: number;
	disposition?: number;
	desiredAccess?: number;
	fileAttributes?: number;
	createDirectory?: boolean;
	byteOffset?: number;
	length?: number;
	inputBuffer?: Uint8Array;
	outputBufferLength?: number;
	ioctlCode?: number;
	fsctlCode?: number;
	fileInformationClass?: number;
	fileInfo?: Record<string, unknown>;
	searchPattern?: string;
	srb?: ScsiRequestBlock;
}

export interface IrpCompletion {
	status: number;
	information: number;
	outputBuffer?: Uint8Array;
	handle?: number;
	data?: unknown;
}

export interface StorageFsDriver {
	readonly descriptor: StorageFsDriverDescriptor;
	readonly filename: string;
	loaded: boolean;
	load(): void;
	unload(): void;
	dispatchIrp(irp: DriverIrp): IrpCompletion;
}

export interface ScsiRequestBlock {
	pathId: number;
	targetId: number;
	lun: number;
	cdb: Uint8Array;
	dataBuffer?: Uint8Array;
	dataTransferLength?: number;
	srbStatus?: number;
	scsiStatus?: number;
}

export interface DiskGeometry {
	cylinders: bigint;
	mediaType: number;
	tracksPerCylinder: number;
	sectorsPerTrack: number;
	bytesPerSector: number;
	diskSize: bigint;
}

export interface PartitionEntry {
	partitionNumber: number;
	style: number;
	bootable: boolean;
	partitionType: number;
	typeGuid?: string;
	uniqueGuid?: string;
	name?: string;
	startLba: number;
	sectorCount: number;
	startingOffset: bigint;
	partitionLength: bigint;
	attributes?: bigint;
}

export interface PartitionTableInfo {
	style: number;
	diskSignature?: number;
	diskGuid?: string;
	firstUsableLba?: number;
	lastUsableLba?: number;
	partitions: PartitionEntry[];
}

export interface VolumeDiskExtent {
	diskNumber: number;
	startingOffset: bigint;
	extentLength: bigint;
}

export interface VolumeRecord {
	volumeId: string;
	deviceName: string;
	volumeGuid: string;
	driveLetter: string | null;
	label: string;
	fileSystemName: string;
	blockDevice: BlockDevice;
	extents: VolumeDiskExtent[];
	mounted: boolean;
	locked: boolean;
	partition?: PartitionEntry;
}

export interface CdromTocTrack {
	trackNumber: number;
	adr: number;
	control: number;
	lba: number;
	msf: [number, number, number];
}

export interface FatBpbInfo {
	fatType: 'FAT12' | 'FAT16' | 'FAT32';
	oemName: string;
	bytesPerSector: number;
	sectorsPerCluster: number;
	reservedSectorCount: number;
	numFats: number;
	rootEntryCount: number;
	totalSectors: number;
	media: number;
	fatSizeSectors: number;
	rootDirSectors: number;
	firstDataSector: number;
	dataSectors: number;
	clusterCount: number;
	rootCluster: number;
	volumeSerial: number;
	volumeLabel: string;
}

export interface NtfsBootInfo {
	oemId: string;
	bytesPerSector: number;
	sectorsPerCluster: number;
	bytesPerCluster: number;
	totalSectors: bigint;
	totalClusters: bigint;
	mftStartLcn: bigint;
	mft2StartLcn: bigint;
	bytesPerFileRecordSegment: number;
	clustersPerFileRecordSegment: number;
	volumeSerialNumber: bigint;
}

export interface Iso9660DirectoryEntry {
	name: string;
	isDirectory: boolean;
	extentLba: number;
	dataLength: number;
}

export interface Iso9660VolumeInfo {
	systemId: string;
	volumeId: string;
	volumeSpaceSize: number;
	logicalBlockSize: number;
	rootExtentLba: number;
	rootDataLength: number;
}

export interface UdfVolumeInfo {
	nsrDescriptor: string;
	anchorTagId: number;
	mainVdsLocation: number;
	mainVdsLength: number;
	volumeLabel: string;
}

export interface FltCallbackData {
	driverName: string;
	irp: DriverIrp;
	ioStatus: IrpCompletion;
}

export interface FltPreOpResult {
	status: number;
	completionContext?: unknown;
}

export interface FltMinifilterRegistration {
	name: string;
	altitude: number;
	preOperation?: (data: FltCallbackData) => FltPreOpResult;
	postOperation?: (data: FltCallbackData, completionContext: unknown) => number;
}

export interface SmbShareRecord {
	server: string;
	share: string;
	protocol: 'SMB1' | 'SMB2' | 'SMB3';
	fs: OverlayFileSystem;
}

export interface OverlayFileNode {
	path: string;
	name: string;
	isDirectory: boolean;
	data: Uint8Array;
	attributes: number;
	createdMs: number;
	modifiedMs: number;
	accessedMs: number;
	deletePending: boolean;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

function encodeAscii(str: string, length: number, padByte = 0x20): Uint8Array {
	const out = new Uint8Array(length);
	out.fill(padByte);
	for (let i = 0; i < Math.min(str.length, length); i++) {
		out[i] = str.charCodeAt(i) & 0x7f;
	}
	return out;
}

function decodeAscii(bytes: Uint8Array): string {
	let end = bytes.length;
	for (let i = 0; i < bytes.length; i++) {
		if (bytes[i] === 0) {
			end = i;
			break;
		}
	}
	return textDecoder.decode(bytes.subarray(0, end)).trim();
}

function decodeUtf16Le(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i + 1 < bytes.length; i += 2) {
		const code = bytes[i] | (bytes[i + 1] << 8);
		if (code === 0) break;
		out += String.fromCharCode(code);
	}
	return out;
}

function encodeUtf16Le(str: string, byteLength: number): Uint8Array {
	const out = new Uint8Array(byteLength);
	const maxChars = Math.floor(byteLength / 2);
	for (let i = 0; i < Math.min(str.length, maxChars); i++) {
		const code = str.charCodeAt(i);
		out[i * 2] = code & 0xff;
		out[i * 2 + 1] = (code >>> 8) & 0xff;
	}
	return out;
}

function formatGuid(bytes: Uint8Array, offset = 0): string {
	const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 16);
	const d1 = view.getUint32(0, true).toString(16).padStart(8, '0');
	const d2 = view.getUint16(4, true).toString(16).padStart(4, '0');
	const d3 = view.getUint16(6, true).toString(16).padStart(4, '0');
	const d4 = Array.from(bytes.subarray(offset + 8, offset + 10))
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
	const d5 = Array.from(bytes.subarray(offset + 10, offset + 16))
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
	return `${d1}-${d2}-${d3}-${d4}-${d5}`.toUpperCase();
}

function parseGuidToBytes(guid: string): Uint8Array {
	const clean = guid.replace(/[{}-]/g, '');
	const out = new Uint8Array(16);
	if (clean.length !== 32) return out;
	const view = new DataView(out.buffer);
	view.setUint32(0, parseInt(clean.slice(0, 8), 16) >>> 0, true);
	view.setUint16(4, parseInt(clean.slice(8, 12), 16) & 0xffff, true);
	view.setUint16(6, parseInt(clean.slice(12, 16), 16) & 0xffff, true);
	for (let i = 0; i < 8; i++) {
		out[8 + i] = parseInt(clean.slice(16 + i * 2, 18 + i * 2), 16) & 0xff;
	}
	return out;
}

function isZeroGuid(bytes: Uint8Array, offset: number): boolean {
	for (let i = 0; i < 16; i++) {
		if (bytes[offset + i] !== 0) return false;
	}
	return true;
}

function crc32(data: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < data.length; i++) {
		crc ^= data[i];
		for (let bit = 0; bit < 8; bit++) {
			crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function lbaToMsf(lba: number): [number, number, number] {
	const totalFrames = lba + 150;
	const minutes = Math.floor(totalFrames / (60 * 75));
	const seconds = Math.floor((totalFrames / 75) % 60);
	const frames = totalFrames % 75;
	return [minutes, seconds, frames];
}

function wildcardMatch(name: string, pattern: string): boolean {
	if (!pattern || pattern === '*' || pattern === '*.*') return true;
	const escaped = pattern
		.toLowerCase()
		.replace(/[.+^${}()|[\]\\]/g, '\\$&')
		.replace(/\*/g, '.*')
		.replace(/\?/g, '.');
	return new RegExp(`^${escaped}$`).test(name.toLowerCase());
}

function normalizeFsPath(rawPath: string | undefined): string {
	if (!rawPath || rawPath === '' || rawPath === '\\' || rawPath === '/') return '/';
	const stripped = rawPath
		.replace(/^[a-zA-Z]:/, '')
		.replace(/\\/g, '/')
		.replace(/\/+/g, '/');
	const parts = stripped.split('/').filter(Boolean);
	const resolved: string[] = [];
	for (const part of parts) {
		if (part === '.') continue;
		if (part === '..') {
			resolved.pop();
			continue;
		}
		resolved.push(part);
	}
	return '/' + resolved.join('/');
}

function parentPathOf(normPath: string): string {
	if (normPath === '/') return '/';
	const idx = normPath.lastIndexOf('/');
	return idx <= 0 ? '/' : normPath.slice(0, idx);
}

function baseNameOf(normPath: string): string {
	if (normPath === '/') return '';
	const idx = normPath.lastIndexOf('/');
	return normPath.slice(idx + 1);
}

export interface MemoryBlockDeviceOptions {
	id: string;
	name?: string;
	sectorSize?: number;
	sectorCount?: number;
	initialData?: Uint8Array;
	readOnly?: boolean;
	removable?: boolean;
	mediaType?: number;
	busType?: number;
	vendorId?: string;
	productId?: string;
	productRevision?: string;
	serialNumber?: string;
}

export class MemoryBlockDevice implements BlockDevice {
	readonly id: string;
	readonly name: string;
	readonly sectorSize: number;
	readonly sectorCount: number;
	readonly readOnly: boolean;
	readonly removable: boolean;
	readonly mediaType: number;
	readonly busType: number;
	readonly vendorId: string;
	readonly productId: string;
	readonly productRevision: string;
	readonly serialNumber: string;
	readonly backing: Uint8Array;
	readOps = 0;
	writeOps = 0;
	flushOps = 0;

	constructor(options: MemoryBlockDeviceOptions) {
		this.id = options.id;
		this.name = options.name ?? options.id;
		this.sectorSize = options.sectorSize ?? 512;
		this.readOnly = options.readOnly ?? false;
		this.removable = options.removable ?? false;
		this.mediaType = options.mediaType ?? (this.removable ? MediaType.RemovableMedia : MediaType.FixedMedia);
		this.busType = options.busType ?? StorageBusType.BusTypeSata;
		this.vendorId = options.vendorId ?? 'VIBEOS';
		this.productId = options.productId ?? 'VIRTUAL DISK';
		this.productRevision = options.productRevision ?? '1.0';
		this.serialNumber = options.serialNumber ?? `VIBE-${options.id.toUpperCase()}`;

		if (options.initialData) {
			this.sectorCount = options.sectorCount ?? Math.ceil(options.initialData.byteLength / this.sectorSize);
			this.backing = new Uint8Array(this.sectorCount * this.sectorSize);
			this.backing.set(options.initialData.subarray(0, this.backing.byteLength));
		} else {
			this.sectorCount = options.sectorCount ?? 2048;
			this.backing = new Uint8Array(this.sectorCount * this.sectorSize);
		}
	}

	readSectors(lba: number, count: number): Uint8Array {
		if (lba < 0 || count < 0 || lba + count > this.sectorCount) {
			throw new RangeError(`Sector read out of range: lba=${lba} count=${count} max=${this.sectorCount}`);
		}
		this.readOps++;
		const start = lba * this.sectorSize;
		const end = start + count * this.sectorSize;
		return new Uint8Array(this.backing.subarray(start, end));
	}

	writeSectors(lba: number, data: Uint8Array): void {
		if (this.readOnly) {
			throw new Error('STATUS_MEDIA_WRITE_PROTECTED');
		}
		if (data.byteLength % this.sectorSize !== 0) {
			throw new RangeError(`Write buffer length ${data.byteLength} is not aligned to sector size ${this.sectorSize}`);
		}
		const count = data.byteLength / this.sectorSize;
		if (lba < 0 || lba + count > this.sectorCount) {
			throw new RangeError(`Sector write out of range: lba=${lba} count=${count} max=${this.sectorCount}`);
		}
		this.writeOps++;
		this.backing.set(data, lba * this.sectorSize);
	}

	flush(): void {
		this.flushOps++;
	}
}

export class PartitionBlockDevice implements BlockDevice {
	readonly id: string;
	readonly name: string;
	readonly sectorSize: number;
	readonly sectorCount: number;
	readonly readOnly: boolean;
	readonly removable: boolean;
	readonly mediaType: number;
	readonly busType: number;
	readonly vendorId: string;
	readonly productId: string;
	readonly productRevision: string;
	readonly serialNumber: string;
	readonly parent: BlockDevice;
	readonly startLba: number;

	constructor(parent: BlockDevice, partition: PartitionEntry) {
		this.parent = parent;
		this.startLba = partition.startLba;
		this.id = `${parent.id}-p${partition.partitionNumber}`;
		this.name = `${parent.name}\\Partition${partition.partitionNumber}`;
		this.sectorSize = parent.sectorSize;
		this.sectorCount = partition.sectorCount;
		this.readOnly = parent.readOnly;
		this.removable = parent.removable;
		this.mediaType = parent.mediaType;
		this.busType = parent.busType;
		this.vendorId = parent.vendorId;
		this.productId = parent.productId;
		this.productRevision = parent.productRevision;
		this.serialNumber = parent.serialNumber;
	}

	readSectors(lba: number, count: number): Uint8Array {
		if (lba < 0 || count < 0 || lba + count > this.sectorCount) {
			throw new RangeError(`Partition read out of range: lba=${lba} count=${count} max=${this.sectorCount}`);
		}
		return this.parent.readSectors(this.startLba + lba, count);
	}

	writeSectors(lba: number, data: Uint8Array): void {
		const count = Math.ceil(data.byteLength / this.sectorSize);
		if (lba < 0 || lba + count > this.sectorCount) {
			throw new RangeError(`Partition write out of range: lba=${lba} count=${count} max=${this.sectorCount}`);
		}
		this.parent.writeSectors(this.startLba + lba, data);
	}

	flush(): void {
		this.parent.flush();
	}
}

// ============================================================================
// MBR & GPT partition table parsing and image builders
// ============================================================================

export function parseMbr(device: BlockDevice): PartitionTableInfo | null {
	if (device.sectorCount < 1 || device.sectorSize < 512) return null;
	const sector0 = device.readSectors(0, 1);
	if (sector0[510] !== 0x55 || sector0[511] !== 0xaa) return null;

	const view = new DataView(sector0.buffer, sector0.byteOffset, sector0.byteLength);
	const diskSignature = view.getUint32(440, true);
	const partitions: PartitionEntry[] = [];
	let partNum = 1;

	for (let i = 0; i < 4; i++) {
		const off = 446 + i * 16;
		const status = sector0[off];
		const partitionType = sector0[off + 4];
		const startLba = view.getUint32(off + 8, true);
		const sectorCount = view.getUint32(off + 12, true);
		if (partitionType === 0 || sectorCount === 0) continue;

		// Extended partition (EBR chain)
		if ((partitionType === 0x05 || partitionType === 0x0f) && startLba < device.sectorCount) {
			let ebrLba = startLba;
			let guard = 0;
			while (ebrLba < device.sectorCount && guard < 16) {
				guard++;
				const ebr = device.readSectors(ebrLba, 1);
				if (ebr[510] !== 0x55 || ebr[511] !== 0xaa) break;
				const eView = new DataView(ebr.buffer, ebr.byteOffset, ebr.byteLength);
				const logType = ebr[446 + 4];
				const relStart = eView.getUint32(446 + 8, true);
				const logCount = eView.getUint32(446 + 12, true);
				if (logType !== 0 && logCount > 0) {
					const absStart = ebrLba + relStart;
					partitions.push({
						partitionNumber: partNum++,
						style: PartitionStyle.PARTITION_STYLE_MBR,
						bootable: ebr[446] === 0x80,
						partitionType: logType,
						startLba: absStart,
						sectorCount: logCount,
						startingOffset: BigInt(absStart) * BigInt(device.sectorSize),
						partitionLength: BigInt(logCount) * BigInt(device.sectorSize),
					});
				}
				const nextType = ebr[462 + 4];
				const nextRel = eView.getUint32(462 + 8, true);
				if (nextType === 0 || nextRel === 0) break;
				ebrLba = startLba + nextRel;
			}
			continue;
		}

		partitions.push({
			partitionNumber: partNum++,
			style: PartitionStyle.PARTITION_STYLE_MBR,
			bootable: status === 0x80,
			partitionType,
			startLba,
			sectorCount,
			startingOffset: BigInt(startLba) * BigInt(device.sectorSize),
			partitionLength: BigInt(sectorCount) * BigInt(device.sectorSize),
		});
	}

	return {
		style: PartitionStyle.PARTITION_STYLE_MBR,
		diskSignature,
		partitions,
	};
}

export function parseGpt(device: BlockDevice): PartitionTableInfo | null {
	if (device.sectorCount < 4 || device.sectorSize < 512) return null;
	const hdr = device.readSectors(1, 1);
	const sig = decodeAscii(hdr.subarray(0, 8));
	if (sig !== 'EFI PART') return null;

	const view = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
	const firstUsableLba = Number(view.getBigUint64(40, true));
	const lastUsableLba = Number(view.getBigUint64(48, true));
	const diskGuid = formatGuid(hdr, 56);
	const entriesLba = Number(view.getBigUint64(72, true));
	const numEntries = view.getUint32(80, true);
	const entrySize = view.getUint32(84, true);

	if (entrySize < 128 || numEntries === 0) {
		return {
			style: PartitionStyle.PARTITION_STYLE_GPT,
			diskGuid,
			firstUsableLba,
			lastUsableLba,
			partitions: [],
		};
	}

	const totalBytes = numEntries * entrySize;
	const sectorsNeeded = Math.min(
		Math.ceil(totalBytes / device.sectorSize),
		Math.max(0, device.sectorCount - entriesLba),
	);
	const rawEntries = device.readSectors(entriesLba, sectorsNeeded);
	const partitions: PartitionEntry[] = [];
	let partNum = 1;

	for (let i = 0; i < numEntries; i++) {
		const off = i * entrySize;
		if (off + 128 > rawEntries.byteLength) break;
		if (isZeroGuid(rawEntries, off)) continue;

		const eView = new DataView(rawEntries.buffer, rawEntries.byteOffset + off, 128);
		const firstLba = Number(eView.getBigUint64(32, true));
		const lastLba = Number(eView.getBigUint64(40, true));
		const attributes = eView.getBigUint64(48, true);
		const name = decodeUtf16Le(rawEntries.subarray(off + 56, off + 128));
		const sectorCount = lastLba >= firstLba ? lastLba - firstLba + 1 : 0;

		partitions.push({
			partitionNumber: partNum++,
			style: PartitionStyle.PARTITION_STYLE_GPT,
			bootable: (attributes & 0x4n) !== 0n,
			partitionType: 0xee,
			typeGuid: formatGuid(rawEntries, off),
			uniqueGuid: formatGuid(rawEntries, off + 16),
			name,
			startLba: firstLba,
			sectorCount,
			startingOffset: BigInt(firstLba) * BigInt(device.sectorSize),
			partitionLength: BigInt(sectorCount) * BigInt(device.sectorSize),
			attributes,
		});
	}

	return {
		style: PartitionStyle.PARTITION_STYLE_GPT,
		diskGuid,
		firstUsableLba,
		lastUsableLba,
		partitions,
	};
}

export function parsePartitionTable(device: BlockDevice): PartitionTableInfo {
	const mbr = parseMbr(device);
	if (mbr) {
		const hasProtectiveGpt = mbr.partitions.some((p) => p.partitionType === 0xee);
		if (hasProtectiveGpt) {
			const gpt = parseGpt(device);
			if (gpt) return gpt;
		}
		return mbr;
	}
	const gpt = parseGpt(device);
	if (gpt) return gpt;
	return {
		style: PartitionStyle.PARTITION_STYLE_RAW,
		partitions: [],
	};
}

export interface MbrPartitionSpec {
	bootable?: boolean;
	partitionType: number;
	startLba: number;
	sectorCount: number;
	payload?: Uint8Array;
}

export function createMbrDiskImage(
	totalSectors: number,
	partitions: MbrPartitionSpec[],
	diskSignature = 0x56494245,
): Uint8Array {
	const sectorSize = 512;
	const img = new Uint8Array(totalSectors * sectorSize);
	const view = new DataView(img.buffer);
	view.setUint32(440, diskSignature >>> 0, true);

	for (let i = 0; i < Math.min(4, partitions.length); i++) {
		const p = partitions[i];
		const off = 446 + i * 16;
		img[off] = p.bootable ? 0x80 : 0x00;
		img[off + 4] = p.partitionType & 0xff;
		view.setUint32(off + 8, p.startLba >>> 0, true);
		view.setUint32(off + 12, p.sectorCount >>> 0, true);
		if (p.payload) {
			const dest = p.startLba * sectorSize;
			img.set(p.payload.subarray(0, Math.min(p.payload.byteLength, p.sectorCount * sectorSize)), dest);
		}
	}

	img[510] = 0x55;
	img[511] = 0xaa;
	return img;
}

export interface GptPartitionSpec {
	typeGuid: string;
	uniqueGuid: string;
	name: string;
	firstLba: number;
	lastLba: number;
	attributes?: bigint;
	payload?: Uint8Array;
}

export function createGptDiskImage(
	totalSectors: number,
	diskGuid: string,
	partitions: GptPartitionSpec[],
): Uint8Array {
	const sectorSize = 512;
	const img = new Uint8Array(totalSectors * sectorSize);
	const mbrView = new DataView(img.buffer);

	// Protective MBR at LBA 0
	img[446 + 4] = 0xee;
	mbrView.setUint32(446 + 8, 1, true);
	mbrView.setUint32(446 + 12, Math.min(0xffffffff, totalSectors - 1) >>> 0, true);
	img[510] = 0x55;
	img[511] = 0xaa;

	// Partition entries array at LBA 2 (128 entries * 128 bytes = 32 sectors)
	const numEntries = 128;
	const entrySize = 128;
	const entriesOffset = 2 * sectorSize;
	const entriesBytes = img.subarray(entriesOffset, entriesOffset + numEntries * entrySize);

	for (let i = 0; i < Math.min(numEntries, partitions.length); i++) {
		const p = partitions[i];
		const off = i * entrySize;
		entriesBytes.set(parseGuidToBytes(p.typeGuid), off);
		entriesBytes.set(parseGuidToBytes(p.uniqueGuid), off + 16);
		const eView = new DataView(entriesBytes.buffer, entriesBytes.byteOffset + off, entrySize);
		eView.setBigUint64(32, BigInt(p.firstLba), true);
		eView.setBigUint64(40, BigInt(p.lastLba), true);
		eView.setBigUint64(48, p.attributes ?? 0n, true);
		entriesBytes.set(encodeUtf16Le(p.name, 72), off + 56);

		if (p.payload) {
			const dest = p.firstLba * sectorSize;
			const maxBytes = (p.lastLba - p.firstLba + 1) * sectorSize;
			img.set(p.payload.subarray(0, Math.min(p.payload.byteLength, maxBytes)), dest);
		}
	}

	const entriesCrc = crc32(entriesBytes);
	const hdr = img.subarray(sectorSize, sectorSize * 2);
	const hView = new DataView(hdr.buffer, hdr.byteOffset, sectorSize);
	hdr.set(encodeAscii('EFI PART', 8), 0);
	hView.setUint32(8, 0x00010000, true);
	hView.setUint32(12, 92, true);
	hView.setBigUint64(24, 1n, true);
	hView.setBigUint64(32, BigInt(totalSectors - 1), true);
	hView.setBigUint64(40, 34n, true);
	hView.setBigUint64(48, BigInt(totalSectors - 34), true);
	hdr.set(parseGuidToBytes(diskGuid), 56);
	hView.setBigUint64(72, 2n, true);
	hView.setUint32(80, numEntries, true);
	hView.setUint32(84, entrySize, true);
	hView.setUint32(88, entriesCrc, true);
	hView.setUint32(16, crc32(hdr.subarray(0, 92)), true);

	return img;
}

// ============================================================================
// Filesystem parsers & image builders (FAT12/16/32, NTFS, ISO9660, UDF)
// ============================================================================

export function parseFatBpb(sector0: Uint8Array): FatBpbInfo | null {
	if (sector0.byteLength < 512) return null;
	if (sector0[510] !== 0x55 || sector0[511] !== 0xaa) return null;

	const view = new DataView(sector0.buffer, sector0.byteOffset, sector0.byteLength);
	const oemName = decodeAscii(sector0.subarray(3, 11));
	if (oemName === 'NTFS') return null;

	const bytesPerSector = view.getUint16(11, true);
	const sectorsPerCluster = sector0[13];
	const reservedSectorCount = view.getUint16(14, true);
	const numFats = sector0[16];
	const rootEntryCount = view.getUint16(17, true);
	const totalSectors16 = view.getUint16(19, true);
	const media = sector0[21];
	const fatSize16 = view.getUint16(22, true);
	const totalSectors32 = view.getUint32(32, true);

	if (bytesPerSector < 512 || (bytesPerSector & (bytesPerSector - 1)) !== 0) return null;
	if (sectorsPerCluster === 0 || (sectorsPerCluster & (sectorsPerCluster - 1)) !== 0) return null;
	if (numFats === 0 || reservedSectorCount === 0) return null;

	const fatSize32 = view.getUint32(36, true);
	const fatSizeSectors = fatSize16 !== 0 ? fatSize16 : fatSize32;
	const totalSectors = totalSectors16 !== 0 ? totalSectors16 : totalSectors32;
	if (fatSizeSectors === 0 || totalSectors === 0) return null;

	const rootDirSectors = Math.floor((rootEntryCount * 32 + (bytesPerSector - 1)) / bytesPerSector);
	const firstDataSector = reservedSectorCount + numFats * fatSizeSectors + rootDirSectors;
	if (firstDataSector >= totalSectors) return null;

	const dataSectors = totalSectors - firstDataSector;
	const clusterCount = Math.floor(dataSectors / sectorsPerCluster);

	let fatType: 'FAT12' | 'FAT16' | 'FAT32';
	if (clusterCount < 4085) {
		fatType = 'FAT12';
	} else if (clusterCount < 65525) {
		fatType = 'FAT16';
	} else {
		fatType = 'FAT32';
	}

	const rootCluster = fatType === 'FAT32' ? view.getUint32(44, true) : 0;
	const volumeSerial = fatType === 'FAT32' ? view.getUint32(67, true) : view.getUint32(39, true);
	const volumeLabel =
		fatType === 'FAT32'
			? decodeAscii(sector0.subarray(71, 82))
			: decodeAscii(sector0.subarray(43, 54));

	return {
		fatType,
		oemName,
		bytesPerSector,
		sectorsPerCluster,
		reservedSectorCount,
		numFats,
		rootEntryCount,
		totalSectors,
		media,
		fatSizeSectors,
		rootDirSectors,
		firstDataSector,
		dataSectors,
		clusterCount,
		rootCluster,
		volumeSerial,
		volumeLabel,
	};
}

function readFatNextCluster(fatBytes: Uint8Array, cluster: number, fatType: 'FAT12' | 'FAT16' | 'FAT32'): number {
	const view = new DataView(fatBytes.buffer, fatBytes.byteOffset, fatBytes.byteLength);
	if (fatType === 'FAT12') {
		const off = Math.floor(cluster + cluster / 2);
		if (off + 1 >= fatBytes.byteLength) return 0xfff;
		const val = view.getUint16(off, true);
		return cluster & 1 ? val >>> 4 : val & 0x0fff;
	}
	if (fatType === 'FAT16') {
		const off = cluster * 2;
		if (off + 1 >= fatBytes.byteLength) return 0xffff;
		return view.getUint16(off, true);
	}
	const off = cluster * 4;
	if (off + 3 >= fatBytes.byteLength) return 0x0fffffff;
	return view.getUint32(off, true) & 0x0fffffff;
}

function isFatEoc(cluster: number, fatType: 'FAT12' | 'FAT16' | 'FAT32'): boolean {
	if (fatType === 'FAT12') return cluster >= 0xff8;
	if (fatType === 'FAT16') return cluster >= 0xfff8;
	return cluster >= 0x0ffffff8;
}

function readFatClusterChain(
	device: BlockDevice,
	bpb: FatBpbInfo,
	fatBytes: Uint8Array,
	startCluster: number,
	maxBytes?: number,
): Uint8Array {
	const clusterBytes = bpb.sectorsPerCluster * bpb.bytesPerSector;
	const chunks: Uint8Array[] = [];
	let current = startCluster;
	let guard = 0;

	while (current >= 2 && !isFatEoc(current, bpb.fatType) && guard < 65536) {
		guard++;
		const lba = bpb.firstDataSector + (current - 2) * bpb.sectorsPerCluster;
		if (lba + bpb.sectorsPerCluster > device.sectorCount) break;
		chunks.push(device.readSectors(lba, bpb.sectorsPerCluster));
		if (maxBytes != null && chunks.length * clusterBytes >= maxBytes) break;
		current = readFatNextCluster(fatBytes, current, bpb.fatType);
	}

	const totalLen = chunks.reduce((acc, c) => acc + c.byteLength, 0);
	const combined = new Uint8Array(maxBytes != null ? Math.min(totalLen, maxBytes) : totalLen);
	let offset = 0;
	for (const chunk of chunks) {
		const remaining = combined.byteLength - offset;
		if (remaining <= 0) break;
		combined.set(chunk.subarray(0, Math.min(chunk.byteLength, remaining)), offset);
		offset += Math.min(chunk.byteLength, remaining);
	}
	return combined;
}

function formatShortFatName(entry: Uint8Array): string {
	const name = decodeAscii(entry.subarray(0, 8));
	const ext = decodeAscii(entry.subarray(8, 11));
	return ext ? `${name}.${ext}` : name;
}

function extractLfnFragment(entry: Uint8Array): string {
	const chars: number[] = [];
	const ranges: [number, number][] = [
		[1, 11],
		[14, 26],
		[28, 32],
	];
	for (const [start, end] of ranges) {
		for (let i = start; i < end; i += 2) {
			const code = entry[i] | (entry[i + 1] << 8);
			if (code === 0x0000 || code === 0xffff) return String.fromCharCode(...chars);
			chars.push(code);
		}
	}
	return String.fromCharCode(...chars);
}

export function loadFatIntoOverlay(device: BlockDevice, overlay: OverlayFileSystem): FatBpbInfo | null {
	if (device.sectorCount < 2) return null;
	const bpb = parseFatBpb(device.readSectors(0, 1));
	if (!bpb) return null;

	const fatSectorsToRead = Math.min(bpb.fatSizeSectors, Math.max(0, device.sectorCount - bpb.reservedSectorCount));
	const fatBytes = device.readSectors(bpb.reservedSectorCount, fatSectorsToRead);

	const parseDirBytes = (dirBytes: Uint8Array, parentPath: string): void => {
		let lfnParts: string[] = [];
		for (let off = 0; off + 32 <= dirBytes.byteLength; off += 32) {
			const entry = dirBytes.subarray(off, off + 32);
			const firstByte = entry[0];
			if (firstByte === 0x00) break;
			if (firstByte === 0xe5) {
				lfnParts = [];
				continue;
			}
			const attr = entry[11];
			if (attr === 0x0f) {
				lfnParts.unshift(extractLfnFragment(entry));
				continue;
			}
			if ((attr & 0x08) !== 0) {
				lfnParts = [];
				continue;
			}

			const name = lfnParts.length > 0 ? lfnParts.join('') : formatShortFatName(entry);
			lfnParts = [];
			if (name === '.' || name === '..' || !name) continue;

			const view = new DataView(entry.buffer, entry.byteOffset, 32);
			const clusterHi = view.getUint16(20, true);
			const clusterLo = view.getUint16(26, true);
			const startCluster = ((clusterHi << 16) | clusterLo) >>> 0;
			const fileSize = view.getUint32(28, true);
			const isDir = (attr & 0x10) !== 0;
			const fullPath = parentPath === '/' ? `/${name}` : `${parentPath}/${name}`;

			if (isDir) {
				overlay.ensureDirectory(fullPath);
				if (startCluster >= 2) {
					const subBytes = readFatClusterChain(device, bpb, fatBytes, startCluster);
					parseDirBytes(subBytes, fullPath);
				}
			} else {
				const content =
					startCluster >= 2
						? readFatClusterChain(device, bpb, fatBytes, startCluster, fileSize)
						: new Uint8Array(0);
				overlay.seedFile(fullPath, content, attr);
			}
		}
	};

	if (bpb.fatType === 'FAT32') {
		const rootBytes = readFatClusterChain(device, bpb, fatBytes, bpb.rootCluster);
		parseDirBytes(rootBytes, '/');
	} else {
		const rootStartLba = bpb.reservedSectorCount + bpb.numFats * bpb.fatSizeSectors;
		const rootSectors = Math.min(bpb.rootDirSectors, Math.max(0, device.sectorCount - rootStartLba));
		if (rootSectors > 0) {
			const rootBytes = device.readSectors(rootStartLba, rootSectors);
			parseDirBytes(rootBytes, '/');
		}
	}

	return bpb;
}

export function createFatVolumeImage(options: {
	fatType?: 'FAT12' | 'FAT16' | 'FAT32';
	volumeLabel?: string;
	files?: Record<string, Uint8Array | string>;
}): Uint8Array {
	const fatType = options.fatType ?? 'FAT16';
	const volumeLabel = (options.volumeLabel ?? 'VIBEOS').slice(0, 11);
	const bytesPerSector = 512;

	const sectorsPerCluster = fatType === 'FAT12' ? 1 : fatType === 'FAT16' ? 1 : 1;
	const totalSectors = fatType === 'FAT12' ? 2880 : fatType === 'FAT16' ? 8192 : 67000;
	const reservedSectorCount = fatType === 'FAT32' ? 32 : 1;
	const numFats = 2;
	const rootEntryCount = fatType === 'FAT32' ? 0 : 224;
	const fatSizeSectors = fatType === 'FAT12' ? 9 : fatType === 'FAT16' ? 32 : 520;
	const rootDirSectors = Math.floor((rootEntryCount * 32 + (bytesPerSector - 1)) / bytesPerSector);
	const firstDataSector = reservedSectorCount + numFats * fatSizeSectors + rootDirSectors;

	const img = new Uint8Array(totalSectors * bytesPerSector);
	const view = new DataView(img.buffer);

	// Boot sector BPB
	img[0] = 0xeb;
	img[1] = 0x3c;
	img[2] = 0x90;
	img.set(encodeAscii('MSDOS5.0', 8), 3);
	view.setUint16(11, bytesPerSector, true);
	img[13] = sectorsPerCluster;
	view.setUint16(14, reservedSectorCount, true);
	img[16] = numFats;
	view.setUint16(17, rootEntryCount, true);
	if (totalSectors < 65536) {
		view.setUint16(19, totalSectors, true);
	} else {
		view.setUint32(32, totalSectors, true);
	}
	img[21] = fatType === 'FAT12' ? 0xf0 : 0xf8;
	if (fatType === 'FAT32') {
		view.setUint32(36, fatSizeSectors, true);
		view.setUint32(44, 2, true); // root cluster = 2
		view.setUint16(48, 1, true); // FSInfo
		img[66] = 0x29;
		view.setUint32(67, 0x12345678, true);
		img.set(encodeAscii(volumeLabel, 11), 71);
		img.set(encodeAscii('FAT32   ', 8), 82);
	} else {
		view.setUint16(22, fatSizeSectors, true);
		img[38] = 0x29;
		view.setUint32(39, 0x12345678, true);
		img.set(encodeAscii(volumeLabel, 11), 43);
		img.set(encodeAscii(fatType === 'FAT12' ? 'FAT12   ' : 'FAT16   ', 8), 54);
	}
	img[510] = 0x55;
	img[511] = 0xaa;

	const fatOffset = reservedSectorCount * bytesPerSector;
	const writeFatEntry = (cluster: number, value: number): void => {
		for (let f = 0; f < numFats; f++) {
			const base = fatOffset + f * fatSizeSectors * bytesPerSector;
			const fView = new DataView(img.buffer, base, fatSizeSectors * bytesPerSector);
			if (fatType === 'FAT12') {
				const off = Math.floor(cluster + cluster / 2);
				const prev = fView.getUint16(off, true);
				const next = cluster & 1 ? (prev & 0x000f) | ((value & 0x0fff) << 4) : (prev & 0xf000) | (value & 0x0fff);
				fView.setUint16(off, next, true);
			} else if (fatType === 'FAT16') {
				fView.setUint16(cluster * 2, value & 0xffff, true);
			} else {
				fView.setUint32(cluster * 4, value & 0x0fffffff, true);
			}
		}
	};

	const eoc = fatType === 'FAT12' ? 0xfff : fatType === 'FAT16' ? 0xffff : 0x0fffffff;
	writeFatEntry(0, fatType === 'FAT12' ? 0xff0 : fatType === 'FAT16' ? 0xfff8 : 0x0ffffff8);
	writeFatEntry(1, eoc);

	let nextFreeCluster = 2;
	let rootDirOffset: number;
	if (fatType === 'FAT32') {
		writeFatEntry(2, eoc);
		nextFreeCluster = 3;
		rootDirOffset = firstDataSector * bytesPerSector;
	} else {
		rootDirOffset = (reservedSectorCount + numFats * fatSizeSectors) * bytesPerSector;
	}

	let dirEntryIndex = 0;
	const files = options.files ?? {};
	for (const [rawName, rawContent] of Object.entries(files)) {
		const content = typeof rawContent === 'string' ? textEncoder.encode(rawContent) : rawContent;
		const clusterBytes = sectorsPerCluster * bytesPerSector;
		const clustersNeeded = Math.max(1, Math.ceil(content.byteLength / clusterBytes));
		const startCluster = nextFreeCluster;

		for (let c = 0; c < clustersNeeded; c++) {
			const curCluster = nextFreeCluster++;
			const nextCluster = c + 1 < clustersNeeded ? curCluster + 1 : eoc;
			writeFatEntry(curCluster, nextCluster);
			const dataSector = firstDataSector + (curCluster - 2) * sectorsPerCluster;
			const slice = content.subarray(c * clusterBytes, (c + 1) * clusterBytes);
			img.set(slice, dataSector * bytesPerSector);
		}

		const cleanName = rawName.replace(/^[/\\]+/, '');
		const dotIdx = cleanName.lastIndexOf('.');
		const base = (dotIdx >= 0 ? cleanName.slice(0, dotIdx) : cleanName).toUpperCase().slice(0, 8);
		const ext = (dotIdx >= 0 ? cleanName.slice(dotIdx + 1) : '').toUpperCase().slice(0, 3);

		const entryOff = rootDirOffset + dirEntryIndex * 32;
		dirEntryIndex++;
		img.set(encodeAscii(base, 8), entryOff);
		img.set(encodeAscii(ext, 3), entryOff + 8);
		img[entryOff + 11] = 0x20; // Archive
		view.setUint16(entryOff + 20, (startCluster >>> 16) & 0xffff, true);
		view.setUint16(entryOff + 26, startCluster & 0xffff, true);
		view.setUint32(entryOff + 28, content.byteLength >>> 0, true);
	}

	return img;
}

export function parseNtfsBootSector(sector0: Uint8Array): NtfsBootInfo | null {
	if (sector0.byteLength < 512) return null;
	const oemId = textDecoder.decode(sector0.subarray(3, 11));
	if (oemId !== 'NTFS    ') return null;

	const view = new DataView(sector0.buffer, sector0.byteOffset, sector0.byteLength);
	const bytesPerSector = view.getUint16(11, true);
	const sectorsPerCluster = sector0[13];
	const totalSectors = view.getBigUint64(40, true);
	const mftStartLcn = view.getBigUint64(48, true);
	const mft2StartLcn = view.getBigUint64(56, true);
	const rawClustersPerMft = view.getInt8(64);
	const volumeSerialNumber = view.getBigUint64(72, true);

	if (bytesPerSector < 512 || sectorsPerCluster === 0) return null;
	const bytesPerCluster = bytesPerSector * sectorsPerCluster;
	const bytesPerFileRecordSegment =
		rawClustersPerMft < 0 ? 1 << -rawClustersPerMft : rawClustersPerMft * bytesPerCluster;
	const clustersPerFileRecordSegment = Math.max(1, Math.ceil(bytesPerFileRecordSegment / bytesPerCluster));
	const totalClusters = totalSectors / BigInt(sectorsPerCluster);

	return {
		oemId,
		bytesPerSector,
		sectorsPerCluster,
		bytesPerCluster,
		totalSectors,
		totalClusters,
		mftStartLcn,
		mft2StartLcn,
		bytesPerFileRecordSegment,
		clustersPerFileRecordSegment,
		volumeSerialNumber,
	};
}

export function createNtfsVolumeImage(options?: {
	totalSectors?: number;
	sectorsPerCluster?: number;
	volumeSerial?: bigint;
}): Uint8Array {
	const totalSectors = options?.totalSectors ?? 4096;
	const sectorsPerCluster = options?.sectorsPerCluster ?? 8;
	const volumeSerial = options?.volumeSerial ?? 0x4e54465356494245n;
	const bytesPerSector = 512;
	const img = new Uint8Array(totalSectors * bytesPerSector);
	const view = new DataView(img.buffer);

	img[0] = 0xeb;
	img[1] = 0x52;
	img[2] = 0x90;
	img.set(encodeAscii('NTFS    ', 8), 3);
	view.setUint16(11, bytesPerSector, true);
	img[13] = sectorsPerCluster;
	img[21] = 0xf8;
	view.setUint16(24, 63, true);
	view.setUint16(26, 255, true);
	view.setBigUint64(40, BigInt(totalSectors), true);
	view.setBigUint64(48, 4n, true); // $MFT at cluster 4
	view.setBigUint64(56, 16n, true); // $MFTMirr at cluster 16
	view.setInt8(64, -10); // 2^10 = 1024 bytes per MFT record
	view.setInt8(68, 1); // 1 cluster per index buffer
	view.setBigUint64(72, volumeSerial, true);
	img[510] = 0x55;
	img[511] = 0xaa;

	return img;
}

export function parseIso9660(device: BlockDevice): Iso9660VolumeInfo | null {
	if (device.sectorSize !== 2048 || device.sectorCount < 17) return null;
	const pvd = device.readSectors(16, 1);
	if (pvd[0] !== 1 || decodeAscii(pvd.subarray(1, 6)) !== 'CD001') return null;

	const view = new DataView(pvd.buffer, pvd.byteOffset, pvd.byteLength);
	const systemId = decodeAscii(pvd.subarray(8, 40));
	const volumeId = decodeAscii(pvd.subarray(40, 72));
	const volumeSpaceSize = view.getUint32(80, true);
	const logicalBlockSize = view.getUint16(128, true);

	// Root directory record starts at byte 156 of PVD
	const rootView = new DataView(pvd.buffer, pvd.byteOffset + 156, 34);
	const rootExtentLba = rootView.getUint32(2, true);
	const rootDataLength = rootView.getUint32(10, true);

	return {
		systemId,
		volumeId,
		volumeSpaceSize,
		logicalBlockSize,
		rootExtentLba,
		rootDataLength,
	};
}

export function readIso9660Directory(
	device: BlockDevice,
	extentLba: number,
	dataLength: number,
): Iso9660DirectoryEntry[] {
	const sectors = Math.max(1, Math.ceil(dataLength / device.sectorSize));
	const buf = device.readSectors(extentLba, sectors);
	const entries: Iso9660DirectoryEntry[] = [];
	let offset = 0;

	while (offset < dataLength && offset < buf.byteLength) {
		const recordLen = buf[offset];
		if (recordLen === 0) {
			const nextSector = (Math.floor(offset / device.sectorSize) + 1) * device.sectorSize;
			if (nextSector >= dataLength) break;
			offset = nextSector;
			continue;
		}
		if (offset + recordLen > buf.byteLength) break;
		const view = new DataView(buf.buffer, buf.byteOffset + offset, recordLen);
		const entryLba = view.getUint32(2, true);
		const entryLen = view.getUint32(10, true);
		const flags = buf[offset + 25];
		const idLen = buf[offset + 32];
		const idBytes = buf.subarray(offset + 33, offset + 33 + idLen);

		if (!(idLen === 1 && (idBytes[0] === 0 || idBytes[0] === 1))) {
			const rawName = decodeAscii(idBytes);
			const cleanName = rawName.replace(/;1$/, '');
			entries.push({
				name: cleanName,
				isDirectory: (flags & 0x02) !== 0,
				extentLba: entryLba,
				dataLength: entryLen,
			});
		}
		offset += recordLen;
	}

	return entries;
}

export function createIso9660Image(options: {
	volumeId?: string;
	files?: Record<string, Uint8Array | string>;
}): Uint8Array {
	const sectorSize = 2048;
	const volumeId = (options.volumeId ?? 'VIBEOS_CD').slice(0, 32);
	const fileEntries = Object.entries(options.files ?? {});

	// Sectors 0-15: system area, 16: PVD, 17: terminator, 18: root dir, 19+: file extents
	const fileExtents: { name: string; bytes: Uint8Array; lba: number; sectors: number }[] = [];
	let nextLba = 19;
	for (const [name, raw] of fileEntries) {
		const bytes = typeof raw === 'string' ? textEncoder.encode(raw) : raw;
		const sectors = Math.max(1, Math.ceil(bytes.byteLength / sectorSize));
		fileExtents.push({
			name: name.replace(/^[/\\]+/, '').toUpperCase(),
			bytes,
			lba: nextLba,
			sectors,
		});
		nextLba += sectors;
	}

	const totalSectors = Math.max(32, nextLba);
	const img = new Uint8Array(totalSectors * sectorSize);

	// Helper to write an ISO9660 directory record
	const writeDirRecord = (
		dest: Uint8Array,
		offset: number,
		lba: number,
		size: number,
		isDir: boolean,
		id: Uint8Array,
	): number => {
		const recLen = 33 + id.byteLength + ((33 + id.byteLength) % 2);
		const view = new DataView(dest.buffer, dest.byteOffset + offset, recLen);
		dest[offset] = recLen;
		view.setUint32(2, lba, true);
		view.setUint32(6, lba, false);
		view.setUint32(10, size, true);
		view.setUint32(14, size, false);
		dest[offset + 25] = isDir ? 0x02 : 0x00;
		view.setUint16(28, 1, true);
		view.setUint16(30, 1, false);
		dest[offset + 32] = id.byteLength;
		dest.set(id, offset + 33);
		return recLen;
	};

	// Root directory at sector 18
	const rootBuf = img.subarray(18 * sectorSize, 19 * sectorSize);
	let rootOff = 0;
	rootOff += writeDirRecord(rootBuf, rootOff, 18, sectorSize, true, new Uint8Array([0]));
	rootOff += writeDirRecord(rootBuf, rootOff, 18, sectorSize, true, new Uint8Array([1]));
	for (const f of fileExtents) {
		const isoId = textEncoder.encode(`${f.name};1`);
		rootOff += writeDirRecord(rootBuf, rootOff, f.lba, f.bytes.byteLength, false, isoId);
		img.set(f.bytes, f.lba * sectorSize);
	}

	// Primary Volume Descriptor at sector 16
	const pvd = img.subarray(16 * sectorSize, 17 * sectorSize);
	const pView = new DataView(pvd.buffer, pvd.byteOffset, sectorSize);
	pvd[0] = 1;
	pvd.set(encodeAscii('CD001', 5), 1);
	pvd[6] = 1;
	pvd.set(encodeAscii('VIBEOS', 32), 8);
	pvd.set(encodeAscii(volumeId, 32), 40);
	pView.setUint32(80, totalSectors, true);
	pView.setUint32(84, totalSectors, false);
	pView.setUint16(120, 1, true);
	pView.setUint16(122, 1, false);
	pView.setUint16(124, 1, true);
	pView.setUint16(126, 1, false);
	pView.setUint16(128, sectorSize, true);
	pView.setUint16(130, sectorSize, false);
	writeDirRecord(pvd, 156, 18, sectorSize, true, new Uint8Array([0]));

	// Volume Descriptor Set Terminator at sector 17
	const term = img.subarray(17 * sectorSize, 18 * sectorSize);
	term[0] = 255;
	term.set(encodeAscii('CD001', 5), 1);
	term[6] = 1;

	return img;
}

export function parseUdfVolume(device: BlockDevice): UdfVolumeInfo | null {
	if (device.sectorSize !== 2048 || device.sectorCount < 257) return null;
	let nsrDescriptor = '';
	for (let s = 16; s < Math.min(32, device.sectorCount); s++) {
		const sec = device.readSectors(s, 1);
		const id = decodeAscii(sec.subarray(1, 6));
		if (id === 'NSR02' || id === 'NSR03') {
			nsrDescriptor = id;
			break;
		}
	}
	if (!nsrDescriptor) return null;

	const avdp = device.readSectors(256, 1);
	const view = new DataView(avdp.buffer, avdp.byteOffset, avdp.byteLength);
	const anchorTagId = view.getUint16(0, true);
	if (anchorTagId !== 2) return null;
	const mainVdsLength = view.getUint32(16, true);
	const mainVdsLocation = view.getUint32(20, true);
	let volumeLabel = 'UDF_VOLUME';

	if (mainVdsLocation > 0 && mainVdsLocation < device.sectorCount) {
		const pvd = device.readSectors(mainVdsLocation, 1);
		const lbl = decodeAscii(pvd.subarray(24, 56));
		if (lbl) volumeLabel = lbl;
	}

	return {
		nsrDescriptor,
		anchorTagId,
		mainVdsLocation,
		mainVdsLength,
		volumeLabel,
	};
}

export function createUdfImage(volumeLabel = 'VIBEOS_UDF'): Uint8Array {
	const sectorSize = 2048;
	const totalSectors = 264;
	const img = new Uint8Array(totalSectors * sectorSize);

	// Volume Recognition Sequence at sectors 16..18
	const bea = img.subarray(16 * sectorSize, 17 * sectorSize);
	bea.set(encodeAscii('BEA01', 5), 1);
	const nsr = img.subarray(17 * sectorSize, 18 * sectorSize);
	nsr.set(encodeAscii('NSR03', 5), 1);
	const tea = img.subarray(18 * sectorSize, 19 * sectorSize);
	tea.set(encodeAscii('TEA01', 5), 1);

	// Primary Volume Descriptor at sector 32
	const pvd = img.subarray(32 * sectorSize, 33 * sectorSize);
	const pView = new DataView(pvd.buffer, pvd.byteOffset, sectorSize);
	pView.setUint16(0, 1, true);
	pvd.set(encodeAscii(volumeLabel, 32), 24);

	// Anchor Volume Descriptor Pointer at sector 256
	const avdp = img.subarray(256 * sectorSize, 257 * sectorSize);
	const aView = new DataView(avdp.buffer, avdp.byteOffset, sectorSize);
	aView.setUint16(0, 2, true); // Tag ID 2 = AVDP
	aView.setUint32(16, 16 * sectorSize, true);
	aView.setUint32(20, 32, true); // Main VDS at sector 32

	return img;
}

// ============================================================================
// In-Memory Overlay Filesystem (IRP_MJ_* engine for NTFS, FAT, CDFS, UDF, SMB, VFAT)
// ============================================================================

interface OpenFileObject {
	handle: number;
	path: string;
	desiredAccess: number;
	deleteOnClose: boolean;
}

export class OverlayFileSystem {
	readonly fsName: string;
	readonly readOnly: boolean;
	private readonly nodes = new Map<string, OverlayFileNode>();
	private readonly handles = new Map<number, OpenFileObject>();
	private nextHandle = 1;
	mounted = true;
	locked = false;

	constructor(fsName: string, readOnly = false) {
		this.fsName = fsName;
		this.readOnly = readOnly;
		const now = Date.now();
		this.nodes.set('/', {
			path: '/',
			name: '',
			isDirectory: true,
			data: new Uint8Array(0),
			attributes: FileAttributes.FILE_ATTRIBUTE_DIRECTORY,
			createdMs: now,
			modifiedMs: now,
			accessedMs: now,
			deletePending: false,
		});
	}

	private keyOf(normPath: string): string {
		return normPath.toLowerCase();
	}

	getNode(rawPath: string): OverlayFileNode | undefined {
		return this.nodes.get(this.keyOf(normalizeFsPath(rawPath)));
	}

	ensureDirectory(rawPath: string): OverlayFileNode {
		const norm = normalizeFsPath(rawPath);
		const parts = norm.split('/').filter(Boolean);
		let cur = '';
		const now = Date.now();
		for (const part of parts) {
			cur += '/' + part;
			const key = this.keyOf(cur);
			if (!this.nodes.has(key)) {
				this.nodes.set(key, {
					path: cur,
					name: part,
					isDirectory: true,
					data: new Uint8Array(0),
					attributes: FileAttributes.FILE_ATTRIBUTE_DIRECTORY,
					createdMs: now,
					modifiedMs: now,
					accessedMs: now,
					deletePending: false,
				});
			}
		}
		return this.nodes.get(this.keyOf(norm))!;
	}

	seedFile(rawPath: string, content: Uint8Array | string, attributes: number = FileAttributes.FILE_ATTRIBUTE_ARCHIVE): void {
		const norm = normalizeFsPath(rawPath);
		const parent = parentPathOf(norm);
		this.ensureDirectory(parent);
		const now = Date.now();
		const bytes = typeof content === 'string' ? textEncoder.encode(content) : new Uint8Array(content);
		this.nodes.set(this.keyOf(norm), {
			path: norm,
			name: baseNameOf(norm),
			isDirectory: false,
			data: bytes,
			attributes,
			createdMs: now,
			modifiedMs: now,
			accessedMs: now,
			deletePending: false,
		});
	}

	listDirectory(rawPath: string, pattern = '*'): OverlayFileNode[] {
		const norm = normalizeFsPath(rawPath);
		const prefix = norm === '/' ? '/' : norm + '/';
		const prefixLower = prefix.toLowerCase();
		const results: OverlayFileNode[] = [];
		for (const node of this.nodes.values()) {
			if (node.path === '/') continue;
			const lowerPath = node.path.toLowerCase();
			if (!lowerPath.startsWith(prefixLower)) continue;
			const rest = node.path.slice(prefix.length);
			if (rest.includes('/')) continue;
			if (wildcardMatch(node.name, pattern)) {
				results.push(node);
			}
		}
		results.sort((a, b) => a.name.localeCompare(b.name));
		return results;
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		if (!this.mounted && irp.majorFunction !== IrpMajorFunction.IRP_MJ_FILE_SYSTEM_CONTROL) {
			return { status: StorageNtStatus.STATUS_VOLUME_DISMOUNTED, information: 0 };
		}

		switch (irp.majorFunction) {
			case IrpMajorFunction.IRP_MJ_CREATE:
				return this.handleCreate(irp);
			case IrpMajorFunction.IRP_MJ_CLOSE:
				return this.handleClose(irp);
			case IrpMajorFunction.IRP_MJ_READ:
				return this.handleRead(irp);
			case IrpMajorFunction.IRP_MJ_WRITE:
				return this.handleWrite(irp);
			case IrpMajorFunction.IRP_MJ_QUERY_INFORMATION:
				return this.handleQueryInformation(irp);
			case IrpMajorFunction.IRP_MJ_SET_INFORMATION:
				return this.handleSetInformation(irp);
			case IrpMajorFunction.IRP_MJ_DIRECTORY_CONTROL:
				return this.handleDirectoryControl(irp);
			case IrpMajorFunction.IRP_MJ_FLUSH_BUFFERS:
				return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };
			case IrpMajorFunction.IRP_MJ_FILE_SYSTEM_CONTROL:
				return this.handleFsctl(irp);
			default:
				return { status: StorageNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
		}
	}

	private handleCreate(irp: DriverIrp): IrpCompletion {
		const norm = normalizeFsPath(irp.path);
		const key = this.keyOf(norm);
		const existing = this.nodes.get(key);
		const disposition = irp.disposition ?? NtFileDisposition.FILE_OPEN;
		const wantsDir = Boolean(irp.createDirectory);
		const now = Date.now();

		const isMutating =
			disposition === NtFileDisposition.FILE_CREATE ||
			disposition === NtFileDisposition.FILE_OVERWRITE ||
			disposition === NtFileDisposition.FILE_OVERWRITE_IF ||
			disposition === NtFileDisposition.FILE_SUPERSEDE ||
			(disposition === NtFileDisposition.FILE_OPEN_IF && !existing);

		if (isMutating && this.readOnly) {
			return { status: StorageNtStatus.STATUS_MEDIA_WRITE_PROTECTED, information: 0 };
		}

		if (disposition === NtFileDisposition.FILE_OPEN) {
			if (!existing) {
				return { status: StorageNtStatus.STATUS_OBJECT_NAME_NOT_FOUND, information: 0 };
			}
		} else if (disposition === NtFileDisposition.FILE_CREATE) {
			if (existing) {
				return { status: StorageNtStatus.STATUS_OBJECT_NAME_COLLISION, information: 0 };
			}
			const parent = this.nodes.get(this.keyOf(parentPathOf(norm)));
			if (!parent || !parent.isDirectory) {
				return { status: StorageNtStatus.STATUS_OBJECT_PATH_NOT_FOUND, information: 0 };
			}
			this.nodes.set(key, {
				path: norm,
				name: baseNameOf(norm),
				isDirectory: wantsDir,
				data: new Uint8Array(0),
				attributes: wantsDir
					? FileAttributes.FILE_ATTRIBUTE_DIRECTORY
					: irp.fileAttributes ?? FileAttributes.FILE_ATTRIBUTE_ARCHIVE,
				createdMs: now,
				modifiedMs: now,
				accessedMs: now,
				deletePending: false,
			});
		} else if (disposition === NtFileDisposition.FILE_OPEN_IF) {
			if (!existing) {
				const parent = this.nodes.get(this.keyOf(parentPathOf(norm)));
				if (!parent || !parent.isDirectory) {
					return { status: StorageNtStatus.STATUS_OBJECT_PATH_NOT_FOUND, information: 0 };
				}
				this.nodes.set(key, {
					path: norm,
					name: baseNameOf(norm),
					isDirectory: wantsDir,
					data: new Uint8Array(0),
					attributes: wantsDir
						? FileAttributes.FILE_ATTRIBUTE_DIRECTORY
						: irp.fileAttributes ?? FileAttributes.FILE_ATTRIBUTE_ARCHIVE,
					createdMs: now,
					modifiedMs: now,
					accessedMs: now,
					deletePending: false,
				});
			}
		} else if (
			disposition === NtFileDisposition.FILE_OVERWRITE ||
			disposition === NtFileDisposition.FILE_OVERWRITE_IF ||
			disposition === NtFileDisposition.FILE_SUPERSEDE
		) {
			if (!existing && disposition === NtFileDisposition.FILE_OVERWRITE) {
				return { status: StorageNtStatus.STATUS_OBJECT_NAME_NOT_FOUND, information: 0 };
			}
			if (existing && existing.isDirectory) {
				return { status: StorageNtStatus.STATUS_FILE_IS_A_DIRECTORY, information: 0 };
			}
			const parent = this.nodes.get(this.keyOf(parentPathOf(norm)));
			if (!parent || !parent.isDirectory) {
				return { status: StorageNtStatus.STATUS_OBJECT_PATH_NOT_FOUND, information: 0 };
			}
			this.nodes.set(key, {
				path: norm,
				name: baseNameOf(norm),
				isDirectory: false,
				data: new Uint8Array(0),
				attributes: irp.fileAttributes ?? FileAttributes.FILE_ATTRIBUTE_ARCHIVE,
				createdMs: existing?.createdMs ?? now,
				modifiedMs: now,
				accessedMs: now,
				deletePending: false,
			});
		}

		const handle = this.nextHandle++;
		this.handles.set(handle, {
			handle,
			path: norm,
			desiredAccess: irp.desiredAccess ?? 0,
			deleteOnClose: false,
		});

		return {
			status: StorageNtStatus.STATUS_SUCCESS,
			information: existing ? 1 : 2, // FILE_OPENED = 1, FILE_CREATED = 2
			handle,
		};
	}

	private handleClose(irp: DriverIrp): IrpCompletion {
		if (irp.handle == null) {
			return { status: StorageNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		}
		const fo = this.handles.get(irp.handle);
		if (!fo) {
			return { status: StorageNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		}
		this.handles.delete(irp.handle);
		const node = this.nodes.get(this.keyOf(fo.path));
		if (node && (fo.deleteOnClose || node.deletePending)) {
			if (node.isDirectory && this.listDirectory(node.path).length > 0) {
				return { status: StorageNtStatus.STATUS_DIRECTORY_NOT_EMPTY, information: 0 };
			}
			this.nodes.delete(this.keyOf(fo.path));
		}
		return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };
	}

	private resolveNodeFromIrp(irp: DriverIrp): OverlayFileNode | null {
		if (irp.handle != null) {
			const fo = this.handles.get(irp.handle);
			if (!fo) return null;
			return this.nodes.get(this.keyOf(fo.path)) ?? null;
		}
		if (irp.path) {
			return this.nodes.get(this.keyOf(normalizeFsPath(irp.path))) ?? null;
		}
		return null;
	}

	private handleRead(irp: DriverIrp): IrpCompletion {
		const node = this.resolveNodeFromIrp(irp);
		if (!node) return { status: StorageNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		if (node.isDirectory) return { status: StorageNtStatus.STATUS_FILE_IS_A_DIRECTORY, information: 0 };

		const offset = irp.byteOffset ?? 0;
		const length = irp.length ?? irp.outputBufferLength ?? node.data.byteLength;
		if (offset >= node.data.byteLength) {
			return { status: StorageNtStatus.STATUS_END_OF_FILE, information: 0, outputBuffer: new Uint8Array(0) };
		}
		const end = Math.min(node.data.byteLength, offset + length);
		const slice = new Uint8Array(node.data.subarray(offset, end));
		node.accessedMs = Date.now();
		return {
			status: StorageNtStatus.STATUS_SUCCESS,
			information: slice.byteLength,
			outputBuffer: slice,
		};
	}

	private handleWrite(irp: DriverIrp): IrpCompletion {
		if (this.readOnly) return { status: StorageNtStatus.STATUS_MEDIA_WRITE_PROTECTED, information: 0 };
		const node = this.resolveNodeFromIrp(irp);
		if (!node) return { status: StorageNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		if (node.isDirectory) return { status: StorageNtStatus.STATUS_FILE_IS_A_DIRECTORY, information: 0 };

		const payload = irp.inputBuffer ?? new Uint8Array(0);
		const offset = irp.byteOffset ?? 0;
		const neededSize = Math.max(node.data.byteLength, offset + payload.byteLength);
		if (neededSize > node.data.byteLength) {
			const next = new Uint8Array(neededSize);
			next.set(node.data);
			node.data = next;
		}
		node.data.set(payload, offset);
		node.modifiedMs = Date.now();
		return {
			status: StorageNtStatus.STATUS_SUCCESS,
			information: payload.byteLength,
		};
	}

	private handleQueryInformation(irp: DriverIrp): IrpCompletion {
		const node = this.resolveNodeFromIrp(irp);
		if (!node) return { status: StorageNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		const infoClass = irp.fileInformationClass ?? FileInfoClass.FileStandardInformation;

		if (infoClass === FileInfoClass.FileBasicInformation) {
			const buf = new Uint8Array(40);
			const view = new DataView(buf.buffer);
			const toFileTime = (ms: number): bigint => BigInt(ms) * 10000n + 116444736000000000n;
			view.setBigUint64(0, toFileTime(node.createdMs), true);
			view.setBigUint64(8, toFileTime(node.accessedMs), true);
			view.setBigUint64(16, toFileTime(node.modifiedMs), true);
			view.setBigUint64(24, toFileTime(node.modifiedMs), true);
			view.setUint32(32, node.attributes >>> 0, true);
			return {
				status: StorageNtStatus.STATUS_SUCCESS,
				information: buf.byteLength,
				outputBuffer: buf,
				data: {
					createdMs: node.createdMs,
					accessedMs: node.accessedMs,
					modifiedMs: node.modifiedMs,
					attributes: node.attributes,
				},
			};
		}

		if (infoClass === FileInfoClass.FileStandardInformation) {
			const buf = new Uint8Array(24);
			const view = new DataView(buf.buffer);
			const allocSize = Math.ceil(node.data.byteLength / 4096) * 4096;
			view.setBigInt64(0, BigInt(allocSize), true);
			view.setBigInt64(8, BigInt(node.data.byteLength), true);
			view.setUint32(16, 1, true); // NumberOfLinks
			buf[20] = node.deletePending ? 1 : 0;
			buf[21] = node.isDirectory ? 1 : 0;
			return {
				status: StorageNtStatus.STATUS_SUCCESS,
				information: buf.byteLength,
				outputBuffer: buf,
				data: {
					allocationSize: allocSize,
					endOfFile: node.data.byteLength,
					numberOfLinks: 1,
					deletePending: node.deletePending,
					directory: node.isDirectory,
				},
			};
		}

		if (infoClass === FileInfoClass.FileNameInformation) {
			const winPath = node.path.replace(/\//g, '\\');
			const nameBytes = encodeUtf16Le(winPath, winPath.length * 2);
			const buf = new Uint8Array(4 + nameBytes.byteLength);
			new DataView(buf.buffer).setUint32(0, nameBytes.byteLength, true);
			buf.set(nameBytes, 4);
			return {
				status: StorageNtStatus.STATUS_SUCCESS,
				information: buf.byteLength,
				outputBuffer: buf,
				data: { fileName: winPath },
			};
		}

		return {
			status: StorageNtStatus.STATUS_SUCCESS,
			information: 0,
			data: {
				path: node.path,
				name: node.name,
				isDirectory: node.isDirectory,
				size: node.data.byteLength,
				attributes: node.attributes,
				createdMs: node.createdMs,
				modifiedMs: node.modifiedMs,
			},
		};
	}

	private handleSetInformation(irp: DriverIrp): IrpCompletion {
		if (this.readOnly) return { status: StorageNtStatus.STATUS_MEDIA_WRITE_PROTECTED, information: 0 };
		const node = this.resolveNodeFromIrp(irp);
		if (!node) return { status: StorageNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		const infoClass = irp.fileInformationClass;
		const info = irp.fileInfo ?? {};

		if (infoClass === FileInfoClass.FileDispositionInformation) {
			const deleteFile = Boolean(info.deleteFile ?? (irp.inputBuffer ? irp.inputBuffer[0] !== 0 : true));
			node.deletePending = deleteFile;
			if (irp.handle != null) {
				const fo = this.handles.get(irp.handle);
				if (fo) fo.deleteOnClose = deleteFile;
			}
			return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };
		}

		if (infoClass === FileInfoClass.FileEndOfFileInformation) {
			if (node.isDirectory) return { status: StorageNtStatus.STATUS_FILE_IS_A_DIRECTORY, information: 0 };
			const newSize = Number(info.endOfFile ?? 0);
			if (newSize < 0) return { status: StorageNtStatus.STATUS_INVALID_PARAMETER, information: 0 };
			const next = new Uint8Array(newSize);
			next.set(node.data.subarray(0, Math.min(node.data.byteLength, newSize)));
			node.data = next;
			node.modifiedMs = Date.now();
			return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };
		}

		if (infoClass === FileInfoClass.FileRenameInformation) {
			const targetRaw = String(info.fileName ?? '');
			if (!targetRaw) return { status: StorageNtStatus.STATUS_INVALID_PARAMETER, information: 0 };
			const targetNorm = normalizeFsPath(targetRaw);
			const targetKey = this.keyOf(targetNorm);
			if (this.nodes.has(targetKey) && !info.replaceIfExists) {
				return { status: StorageNtStatus.STATUS_OBJECT_NAME_COLLISION, information: 0 };
			}
			const oldKey = this.keyOf(node.path);
			this.nodes.delete(oldKey);
			node.path = targetNorm;
			node.name = baseNameOf(targetNorm);
			node.modifiedMs = Date.now();
			this.nodes.set(targetKey, node);
			if (irp.handle != null) {
				const fo = this.handles.get(irp.handle);
				if (fo) fo.path = targetNorm;
			}
			return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };
		}

		if (infoClass === FileInfoClass.FileBasicInformation) {
			if (typeof info.attributes === 'number') node.attributes = info.attributes;
			if (typeof info.modifiedMs === 'number') node.modifiedMs = info.modifiedMs;
			return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };
		}

		return { status: StorageNtStatus.STATUS_INVALID_PARAMETER, information: 0 };
	}

	private handleDirectoryControl(irp: DriverIrp): IrpCompletion {
		const node = this.resolveNodeFromIrp(irp);
		if (!node) return { status: StorageNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		if (!node.isDirectory) return { status: StorageNtStatus.STATUS_NOT_A_DIRECTORY, information: 0 };

		const entries = this.listDirectory(node.path, irp.searchPattern ?? '*').map((n) => ({
			name: n.name,
			isDirectory: n.isDirectory,
			size: n.data.byteLength,
			attributes: n.attributes,
			modifiedMs: n.modifiedMs,
		}));
		return {
			status: StorageNtStatus.STATUS_SUCCESS,
			information: entries.length,
			data: entries,
		};
	}

	private handleFsctl(irp: DriverIrp): IrpCompletion {
		switch (irp.fsctlCode) {
			case FsctlCode.FSCTL_IS_VOLUME_MOUNTED:
				return {
					status: this.mounted ? StorageNtStatus.STATUS_SUCCESS : StorageNtStatus.STATUS_VOLUME_DISMOUNTED,
					information: 0,
				};
			case FsctlCode.FSCTL_LOCK_VOLUME:
				this.locked = true;
				return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };
			case FsctlCode.FSCTL_UNLOCK_VOLUME:
				this.locked = false;
				return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };
			case FsctlCode.FSCTL_DISMOUNT_VOLUME:
				this.mounted = false;
				return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };
			default:
				return { status: StorageNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
		}
	}
}

// ============================================================================
// Binary IOCTL / FSCTL response encoders
// ============================================================================

export function computeDiskGeometry(device: BlockDevice): DiskGeometry {
	const bytesPerSector = device.sectorSize;
	const sectorsPerTrack = device.mediaType === MediaType.F3_1Pt44_512 ? 18 : 63;
	const tracksPerCylinder = device.mediaType === MediaType.F3_1Pt44_512 ? 2 : 255;
	const sectorsPerCyl = sectorsPerTrack * tracksPerCylinder;
	const cylinders = BigInt(Math.max(1, Math.floor(device.sectorCount / sectorsPerCyl)));
	const diskSize = BigInt(device.sectorCount) * BigInt(bytesPerSector);
	return {
		cylinders,
		mediaType: device.mediaType,
		tracksPerCylinder,
		sectorsPerTrack,
		bytesPerSector,
		diskSize,
	};
}

function encodeDiskGeometry(geom: DiskGeometry, extended: boolean): Uint8Array {
	const buf = new Uint8Array(extended ? 32 : 24);
	const view = new DataView(buf.buffer);
	view.setBigInt64(0, geom.cylinders, true);
	view.setUint32(8, geom.mediaType, true);
	view.setUint32(12, geom.tracksPerCylinder, true);
	view.setUint32(16, geom.sectorsPerTrack, true);
	view.setUint32(20, geom.bytesPerSector, true);
	if (extended) {
		view.setBigInt64(24, geom.diskSize, true);
	}
	return buf;
}

function encodeLengthInfo(lengthBytes: bigint): Uint8Array {
	const buf = new Uint8Array(8);
	new DataView(buf.buffer).setBigInt64(0, lengthBytes, true);
	return buf;
}

function encodePartitionInfoEx(part: PartitionEntry): Uint8Array {
	const buf = new Uint8Array(144);
	const view = new DataView(buf.buffer);
	view.setUint32(0, part.style, true);
	view.setBigInt64(8, part.startingOffset, true);
	view.setBigInt64(16, part.partitionLength, true);
	view.setUint32(24, part.partitionNumber, true);
	buf[28] = 0; // RewritePartition

	if (part.style === PartitionStyle.PARTITION_STYLE_MBR) {
		buf[32] = part.partitionType & 0xff;
		buf[33] = part.bootable ? 1 : 0;
		buf[34] = 1; // RecognizedPartition
		view.setUint32(36, part.startLba >>> 0, true);
	} else if (part.style === PartitionStyle.PARTITION_STYLE_GPT) {
		buf.set(parseGuidToBytes(part.typeGuid ?? ''), 32);
		buf.set(parseGuidToBytes(part.uniqueGuid ?? ''), 48);
		view.setBigUint64(64, part.attributes ?? 0n, true);
		buf.set(encodeUtf16Le(part.name ?? '', 72), 72);
	}
	return buf;
}

function encodeStorageDeviceDescriptor(device: BlockDevice): Uint8Array {
	const vendor = textEncoder.encode(`${device.vendorId}\0`);
	const product = textEncoder.encode(`${device.productId}\0`);
	const rev = textEncoder.encode(`${device.productRevision}\0`);
	const serial = textEncoder.encode(`${device.serialNumber}\0`);

	const headerSize = 40;
	const vendorOff = headerSize;
	const productOff = vendorOff + vendor.byteLength;
	const revOff = productOff + product.byteLength;
	const serialOff = revOff + rev.byteLength;
	const totalSize = serialOff + serial.byteLength;

	const buf = new Uint8Array(totalSize);
	const view = new DataView(buf.buffer);
	view.setUint32(0, headerSize, true); // Version
	view.setUint32(4, totalSize, true); // Size
	buf[8] = device.sectorSize === 2048 ? 0x05 : 0x00; // DeviceType (5=CDROM, 0=DirectAccess)
	buf[9] = 0; // DeviceTypeModifier
	buf[10] = device.removable ? 1 : 0;
	buf[11] = 1; // CommandQueueing
	view.setUint32(12, vendorOff, true);
	view.setUint32(16, productOff, true);
	view.setUint32(20, revOff, true);
	view.setUint32(24, serialOff, true);
	view.setUint32(28, device.busType, true);

	buf.set(vendor, vendorOff);
	buf.set(product, productOff);
	buf.set(rev, revOff);
	buf.set(serial, serialOff);
	return buf;
}

function encodeVolumeDiskExtents(extents: VolumeDiskExtent[]): Uint8Array {
	const buf = new Uint8Array(8 + extents.length * 24);
	const view = new DataView(buf.buffer);
	view.setUint32(0, extents.length, true);
	for (let i = 0; i < extents.length; i++) {
		const off = 8 + i * 24;
		view.setUint32(off, extents[i].diskNumber >>> 0, true);
		view.setBigInt64(off + 8, extents[i].startingOffset, true);
		view.setBigInt64(off + 16, extents[i].extentLength, true);
	}
	return buf;
}

function encodeCdromToc(tracks: CdromTocTrack[]): Uint8Array {
	const dataLen = 2 + tracks.length * 8;
	const buf = new Uint8Array(2 + dataLen);
	const view = new DataView(buf.buffer);
	view.setUint16(0, dataLen, false); // Big-endian per MMC/SCSI READ TOC
	buf[2] = tracks.length > 0 ? tracks[0].trackNumber : 1;
	const dataTracks = tracks.filter((t) => t.trackNumber !== 0xaa);
	buf[3] = dataTracks.length > 0 ? dataTracks[dataTracks.length - 1].trackNumber : 1;

	for (let i = 0; i < tracks.length; i++) {
		const t = tracks[i];
		const off = 4 + i * 8;
		buf[off] = 0;
		buf[off + 1] = ((t.adr & 0x0f) << 4) | (t.control & 0x0f);
		buf[off + 2] = t.trackNumber & 0xff;
		buf[off + 3] = 0;
		buf[off + 4] = 0;
		buf[off + 5] = t.msf[0] & 0xff;
		buf[off + 6] = t.msf[1] & 0xff;
		buf[off + 7] = t.msf[2] & 0xff;
	}
	return buf;
}

function encodeNtfsVolumeDataBuffer(info: NtfsBootInfo, freeClusters: bigint): Uint8Array {
	const buf = new Uint8Array(96);
	const view = new DataView(buf.buffer);
	view.setBigUint64(0, info.volumeSerialNumber, true);
	view.setBigUint64(8, info.totalSectors, true);
	view.setBigUint64(16, info.totalClusters, true);
	view.setBigUint64(24, freeClusters, true);
	view.setBigUint64(32, 0n, true); // TotalReserved
	view.setUint32(40, info.bytesPerSector, true);
	view.setUint32(44, info.bytesPerCluster, true);
	view.setUint32(48, info.bytesPerFileRecordSegment, true);
	view.setUint32(52, info.clustersPerFileRecordSegment, true);
	view.setBigUint64(56, BigInt(info.bytesPerFileRecordSegment) * 64n, true); // MftValidDataLength
	view.setBigUint64(64, info.mftStartLcn, true);
	view.setBigUint64(72, info.mft2StartLcn, true);
	view.setBigUint64(80, info.mftStartLcn, true); // MftZoneStart
	view.setBigUint64(88, info.mftStartLcn + 32n, true); // MftZoneEnd
	return buf;
}

// ============================================================================
// Base Driver Class & Driver Catalog
// ============================================================================

abstract class BaseStorageFsDriver implements StorageFsDriver {
	readonly descriptor: StorageFsDriverDescriptor;
	readonly filename: string;
	loaded = false;

	constructor(descriptor: StorageFsDriverDescriptor) {
		this.descriptor = descriptor;
		this.filename = descriptor.filename;
	}

	load(): void {
		this.loaded = true;
	}

	unload(): void {
		this.loaded = false;
	}

	abstract dispatchIrp(irp: DriverIrp): IrpCompletion;
}

export const STORAGE_FS_DRIVERS: readonly StorageFsDriverDescriptor[] = [
	// Controller, Port, Class, Partition, Volume & Win9x Storage Drivers (16)
	{
		filename: 'atapi.sys',
		displayName: 'IDE Channel / ATAPI Miniport Driver',
		category: 'controller',
		era: 'nt',
		windowsVersions: 'Windows NT 3.1 - Windows 11',
		deviceNames: ['\\Device\\Ide\\IdePort0', '\\Device\\Ide\\IdePort1'],
		description: 'ATA/ATAPI PIO and Bus-Master DMA miniport driver for IDE disks and optical drives.',
	},
	{
		filename: 'pciidex.sys',
		displayName: 'PCI IDE Bus Driver',
		category: 'controller',
		era: 'nt',
		windowsVersions: 'Windows 2000 - Windows 11',
		deviceNames: ['\\Device\\PCIIDE0'],
		description: 'Enumerates primary and secondary IDE channels on PCI IDE host controllers.',
	},
	{
		filename: 'intelide.sys',
		displayName: 'Intel PCI IDE Controller Miniport',
		category: 'controller',
		era: 'nt',
		windowsVersions: 'Windows 2000 - Windows 11',
		deviceNames: ['\\Device\\IntelIde0'],
		description: 'Intel PIIX/ICH PCI IDE timing and channel-enable miniport for pciidex.sys.',
	},
	{
		filename: 'storahci.sys',
		displayName: 'Standard SATA AHCI Controller Driver',
		category: 'controller',
		era: 'nt',
		windowsVersions: 'Windows 8 - Windows 11',
		deviceNames: ['\\Device\\RaidPort0'],
		description: 'Storport miniport implementing AHCI 1.3 FIS command lists and NCQ for SATA drives.',
	},
	{
		filename: 'msahci.sys',
		displayName: 'Microsoft AHCI 1.0 Serial ATA Driver',
		category: 'controller',
		era: 'nt',
		windowsVersions: 'Windows Vista - Windows 7',
		deviceNames: ['\\Device\\Ide\\msahci0'],
		description: 'ATAPort miniport for AHCI 1.0 SATA host bus adapters.',
	},
	{
		filename: 'stornvme.sys',
		displayName: 'Standard NVM Express Controller Driver',
		category: 'controller',
		era: 'nt',
		windowsVersions: 'Windows 8.1 - Windows 11',
		deviceNames: ['\\Device\\NvmePort0'],
		description: 'Storport miniport implementing NVMe submission/completion queues and namespace I/O.',
	},
	{
		filename: 'storport.sys',
		displayName: 'Microsoft Storage Port Driver',
		category: 'port',
		era: 'nt',
		windowsVersions: 'Windows Server 2003 - Windows 11',
		deviceNames: ['\\Device\\StorPort0'],
		description: 'High-performance SCSI/SATA/NVMe storage port driver translating SRB/CDB requests.',
	},
	{
		filename: 'scsiport.sys',
		displayName: 'Legacy SCSI Port Driver',
		category: 'port',
		era: 'nt',
		windowsVersions: 'Windows NT 3.1 - Windows 7',
		deviceNames: ['\\Device\\ScsiPort0'],
		description: 'Legacy NT SCSI port driver dispatching SRB/CDB packets to attached targets.',
	},
	{
		filename: 'disk.sys',
		displayName: 'PnP Disk Class Driver',
		category: 'class',
		era: 'nt',
		windowsVersions: 'Windows NT 3.1 - Windows 11',
		deviceNames: ['\\Device\\Harddisk0\\DR0'],
		description: 'Block disk class driver handling sector read/write and IOCTL_DISK_* / IOCTL_STORAGE_*.',
	},
	{
		filename: 'partmgr.sys',
		displayName: 'Partition Manager Driver',
		category: 'partition',
		era: 'nt',
		windowsVersions: 'Windows 2000 - Windows 11',
		deviceNames: ['\\Device\\PartMgr'],
		description: 'Parses MBR, EBR, and GPT partition tables and exposes partition extents.',
	},
	{
		filename: 'volmgr.sys',
		displayName: 'Volume Manager Driver',
		category: 'volume',
		era: 'nt',
		windowsVersions: 'Windows Vista - Windows 11',
		deviceNames: ['\\Device\\VolMgrControl', '\\Device\\HarddiskVolume1'],
		description: 'Mounts partition volumes, assigns drive letters and volume GUIDs, and handles volume IOCTLs.',
	},
	{
		filename: 'cdrom.sys',
		displayName: 'CD-ROM / DVD Class Driver',
		category: 'class',
		era: 'nt',
		windowsVersions: 'Windows NT 3.1 - Windows 11',
		deviceNames: ['\\Device\\CdRom0'],
		description: 'Optical media class driver supporting 2048-byte sector reads and IOCTL_CDROM_READ_TOC.',
	},
	{
		filename: 'flpydisk.sys',
		displayName: 'Floppy Disk Driver',
		category: 'class',
		era: 'nt',
		windowsVersions: 'Windows NT 3.1 - Windows 11',
		deviceNames: ['\\Device\\Floppy0'],
		description: '3.5-inch 1.44MB floppy disk class driver with CHS geometry and removable media support.',
	},
	{
		filename: 'esdi_506.pdr',
		displayName: 'Protected-Mode IDE/ESDI Port Driver',
		category: 'vxd',
		era: 'win9x',
		windowsVersions: 'Windows 95 - Windows Me',
		deviceNames: ['ESDI_506'],
		description: 'Windows 9x IOS port driver for IDE/ATA/ESDI ST-506 compatible fixed disks.',
	},
	{
		filename: 'ios.vxd',
		displayName: 'I/O Supervisor VxD',
		category: 'vxd',
		era: 'win9x',
		windowsVersions: 'Windows 95 - Windows Me',
		deviceNames: ['IOS'],
		description: 'Windows 9x 32-bit protected-mode block I/O supervisor routing IOR packets to PDRs.',
	},
	{
		filename: 'voltrack.vxd',
		displayName: 'Volume Tracker VxD',
		category: 'vxd',
		era: 'win9x',
		windowsVersions: 'Windows 95 - Windows Me',
		deviceNames: ['VOLTRACK'],
		description: 'Windows 9x removable volume tracker managing media-change detection and volume locks.',
	},
	// Filesystem, Filter, Network Redirector & Win9x IFS Drivers (11)
	{
		filename: 'ntfs.sys',
		displayName: 'NT File System Driver',
		category: 'filesystem',
		era: 'nt',
		windowsVersions: 'Windows NT 3.1 - Windows 11',
		deviceNames: ['\\Ntfs'],
		description: 'NTFS filesystem driver with boot-sector metadata, overlay storage, and NTFS FSCTLs.',
	},
	{
		filename: 'fastfat.sys',
		displayName: 'FAT12/FAT16/FAT32 File System Driver',
		category: 'filesystem',
		era: 'nt',
		windowsVersions: 'Windows NT 3.1 - Windows 11',
		deviceNames: ['\\Fat'],
		description: 'FAT12, FAT16, and FAT32 filesystem driver with BPB/FAT parsing, LFN support, and overlay writes.',
	},
	{
		filename: 'cdfs.sys',
		displayName: 'CD-ROM File System (ISO 9660) Driver',
		category: 'filesystem',
		era: 'nt',
		windowsVersions: 'Windows NT 3.1 - Windows 11',
		deviceNames: ['\\Cdfs'],
		description: 'Read-only ISO 9660 filesystem driver reading PVD, directories, and extents from CD-ROMs.',
	},
	{
		filename: 'udfs.sys',
		displayName: 'Universal Disk Format (UDF) Driver',
		category: 'filesystem',
		era: 'nt',
		windowsVersions: 'Windows 2000 - Windows 11',
		deviceNames: ['\\UdfsCdRom', '\\UdfsDisk'],
		description: 'UDF 1.02-2.60 filesystem driver parsing NSR02/NSR03 and AVDP descriptors.',
	},
	{
		filename: 'fltmgr.sys',
		displayName: 'Filesystem Filter Manager',
		category: 'filter',
		era: 'nt',
		windowsVersions: 'Windows XP SP2 - Windows 11',
		deviceNames: ['\\FileSystem\\Filters\\FltMgr'],
		description: 'Altitude-ordered minifilter manager invoking pre-operation and post-operation callbacks.',
	},
	{
		filename: 'mup.sys',
		displayName: 'Multiple UNC Provider',
		category: 'network-fs',
		era: 'nt',
		windowsVersions: 'Windows NT 3.1 - Windows 11',
		deviceNames: ['\\Device\\Mup'],
		description: 'Routes UNC paths (\\\\server\\share\\path) to registered network redirectors.',
	},
	{
		filename: 'rdbss.sys',
		displayName: 'Redirected Drive Buffering SubSystem',
		category: 'network-fs',
		era: 'nt',
		windowsVersions: 'Windows 2000 - Windows 11',
		deviceNames: ['\\Device\\Rdbss'],
		description: 'Shared buffering, FCB/FOBX caching, and IRP dispatch library for network mini-redirectors.',
	},
	{
		filename: 'mrxsmb.sys',
		displayName: 'SMB 1.0 / CIFS Mini-Redirector',
		category: 'network-fs',
		era: 'nt',
		windowsVersions: 'Windows 2000 - Windows 10',
		deviceNames: ['\\Device\\LanmanRedirector'],
		description: 'SMB 1.0/CIFS network filesystem mini-redirector backed by rdbss.sys.',
	},
	{
		filename: 'mrxsmb20.sys',
		displayName: 'SMB 2.0 / 2.1 / 3.x Mini-Redirector',
		category: 'network-fs',
		era: 'nt',
		windowsVersions: 'Windows Vista - Windows 11',
		deviceNames: ['\\Device\\LanmanRedirector2'],
		description: 'SMB 2.x/3.x network filesystem mini-redirector with dialect negotiation and share caching.',
	},
	{
		filename: 'vfat.vxd',
		displayName: 'Virtual FAT File System Driver',
		category: 'vxd',
		era: 'win9x',
		windowsVersions: 'Windows 95 - Windows Me',
		deviceNames: ['VFAT'],
		description: 'Windows 9x 32-bit protected-mode FAT filesystem with VFAT Long File Name support.',
	},
	{
		filename: 'ifsmgr.vxd',
		displayName: 'Installable File System Manager VxD',
		category: 'vxd',
		era: 'win9x',
		windowsVersions: 'Windows 95 - Windows Me',
		deviceNames: ['IFSMGR'],
		description: 'Windows 9x IFS dispatcher routing drive calls and filesystem hooks to FSDs.',
	},
];

function getDescriptor(filename: string): StorageFsDriverDescriptor {
	const found = STORAGE_FS_DRIVERS.find((d) => d.filename === filename);
	if (!found) throw new Error(`Unknown storage/FS driver descriptor: ${filename}`);
	return found;
}

// ============================================================================
// Controller, Port, Class, Partition, Volume & Win9x Storage Driver Classes
// ============================================================================

export class StoragePortDriver extends BaseStorageFsDriver {
	readonly targets = new Map<string, BlockDevice>();

	attachTarget(pathId: number, targetId: number, lun: number, device: BlockDevice): void {
		this.targets.set(`${pathId}:${targetId}:${lun}`, device);
	}

	getTarget(pathId: number, targetId: number, lun: number): BlockDevice | undefined {
		return this.targets.get(`${pathId}:${targetId}:${lun}`);
	}

	executeSrb(srb: ScsiRequestBlock): IrpCompletion {
		const device = this.getTarget(srb.pathId, srb.targetId, srb.lun);
		if (!device) {
			srb.srbStatus = 0x0a; // SRB_STATUS_SELECTION_TIMEOUT
			return { status: StorageNtStatus.STATUS_NO_SUCH_FILE, information: 0 };
		}

		const opcode = srb.cdb[0];
		switch (opcode) {
			case ScsiOpcode.TEST_UNIT_READY:
				srb.srbStatus = 0x01;
				srb.scsiStatus = 0x00;
				return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };

			case ScsiOpcode.INQUIRY: {
				const out = new Uint8Array(36);
				out[0] = device.sectorSize === 2048 ? 0x05 : 0x00;
				out[1] = device.removable ? 0x80 : 0x00;
				out[2] = 0x05; // SPC-3
				out[3] = 0x02;
				out[4] = 31;
				out.set(encodeAscii(device.vendorId, 8), 8);
				out.set(encodeAscii(device.productId, 16), 16);
				out.set(encodeAscii(device.productRevision, 4), 32);
				srb.srbStatus = 0x01;
				srb.scsiStatus = 0x00;
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out };
			}

			case ScsiOpcode.READ_CAPACITY_10: {
				const out = new Uint8Array(8);
				const view = new DataView(out.buffer);
				view.setUint32(0, Math.max(0, device.sectorCount - 1) >>> 0, false);
				view.setUint32(4, device.sectorSize >>> 0, false);
				srb.srbStatus = 0x01;
				srb.scsiStatus = 0x00;
				return { status: StorageNtStatus.STATUS_SUCCESS, information: 8, outputBuffer: out };
			}

			case ScsiOpcode.READ_10: {
				const cView = new DataView(srb.cdb.buffer, srb.cdb.byteOffset, srb.cdb.byteLength);
				const lba = cView.getUint32(2, false);
				const count = cView.getUint16(7, false);
				try {
					const data = device.readSectors(lba, count);
					srb.srbStatus = 0x01;
					srb.scsiStatus = 0x00;
					return { status: StorageNtStatus.STATUS_SUCCESS, information: data.byteLength, outputBuffer: data };
				} catch {
					srb.srbStatus = 0x04;
					return { status: StorageNtStatus.STATUS_NONEXISTENT_SECTOR, information: 0 };
				}
			}

			case ScsiOpcode.WRITE_10: {
				const cView = new DataView(srb.cdb.buffer, srb.cdb.byteOffset, srb.cdb.byteLength);
				const lba = cView.getUint32(2, false);
				if (!srb.dataBuffer) {
					return { status: StorageNtStatus.STATUS_INVALID_PARAMETER, information: 0 };
				}
				try {
					device.writeSectors(lba, srb.dataBuffer);
					srb.srbStatus = 0x01;
					srb.scsiStatus = 0x00;
					return { status: StorageNtStatus.STATUS_SUCCESS, information: srb.dataBuffer.byteLength };
				} catch (err) {
					srb.srbStatus = 0x04;
					const msg = err instanceof Error ? err.message : '';
					return {
						status: msg.includes('WRITE_PROTECTED')
							? StorageNtStatus.STATUS_MEDIA_WRITE_PROTECTED
							: StorageNtStatus.STATUS_IO_DEVICE_ERROR,
						information: 0,
					};
				}
			}

			case ScsiOpcode.SYNCHRONIZE_CACHE:
				device.flush();
				srb.srbStatus = 0x01;
				srb.scsiStatus = 0x00;
				return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };

			default:
				srb.srbStatus = 0x04;
				return { status: StorageNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
		}
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		if (irp.srb) return this.executeSrb(irp.srb);
		return { status: StorageNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
	}
}

export class ControllerMiniportDriver extends BaseStorageFsDriver {
	readonly busType: number;
	readonly channels = new Map<number, BlockDevice>();
	private readonly portDriver: StoragePortDriver;
	commandsProcessed = 0;

	constructor(descriptor: StorageFsDriverDescriptor, busType: number, portDriver: StoragePortDriver) {
		super(descriptor);
		this.busType = busType;
		this.portDriver = portDriver;
	}

	attachDevice(portNumber: number, device: BlockDevice): void {
		this.channels.set(portNumber, device);
		this.portDriver.attachTarget(0, portNumber, 0, device);
	}

	getDevice(portNumber: number): BlockDevice | undefined {
		return this.channels.get(portNumber);
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		this.commandsProcessed++;
		if (irp.srb) return this.portDriver.executeSrb(irp.srb);
		const firstDev = this.channels.values().next().value;
		if (!firstDev) return { status: StorageNtStatus.STATUS_DEVICE_NOT_READY, information: 0 };
		if (irp.ioctlCode === StorageIoctl.IOCTL_STORAGE_QUERY_PROPERTY) {
			const out = encodeStorageDeviceDescriptor(firstDev);
			return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out };
		}
		return { status: StorageNtStatus.STATUS_SUCCESS, information: 0, data: { busType: this.busType, ports: this.channels.size } };
	}
}

export class DiskClassDriver extends BaseStorageFsDriver {
	readonly disks = new Map<number, BlockDevice>();
	private nextDiskNumber = 0;

	attachDisk(device: BlockDevice, diskNumber?: number): number {
		const num = diskNumber ?? this.nextDiskNumber++;
		this.disks.set(num, device);
		if (num >= this.nextDiskNumber) this.nextDiskNumber = num + 1;
		return num;
	}

	getDisk(diskNumber: number): BlockDevice | undefined {
		return this.disks.get(diskNumber);
	}

	private resolveDisk(deviceName?: string): BlockDevice | undefined {
		if (!deviceName) return this.disks.get(0);
		const match = /Harddisk(\d+)/i.exec(deviceName);
		if (match) return this.disks.get(Number(match[1]));
		for (const d of this.disks.values()) {
			if (d.id === deviceName || d.name === deviceName) return d;
		}
		return this.disks.get(0);
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		const device = this.resolveDisk(irp.deviceName);
		if (!device) return { status: StorageNtStatus.STATUS_NO_MEDIA_IN_DEVICE, information: 0 };

		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_READ) {
			const offset = irp.byteOffset ?? 0;
			const length = irp.length ?? device.sectorSize;
			if (offset % device.sectorSize !== 0 || length % device.sectorSize !== 0) {
				return { status: StorageNtStatus.STATUS_INVALID_PARAMETER, information: 0 };
			}
			try {
				const out = device.readSectors(offset / device.sectorSize, length / device.sectorSize);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out };
			} catch {
				return { status: StorageNtStatus.STATUS_NONEXISTENT_SECTOR, information: 0 };
			}
		}

		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_WRITE) {
			const offset = irp.byteOffset ?? 0;
			const data = irp.inputBuffer ?? new Uint8Array(0);
			if (offset % device.sectorSize !== 0 || data.byteLength % device.sectorSize !== 0) {
				return { status: StorageNtStatus.STATUS_INVALID_PARAMETER, information: 0 };
			}
			try {
				device.writeSectors(offset / device.sectorSize, data);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: data.byteLength };
			} catch (err) {
				const msg = err instanceof Error ? err.message : '';
				return {
					status: msg.includes('WRITE_PROTECTED')
						? StorageNtStatus.STATUS_MEDIA_WRITE_PROTECTED
						: StorageNtStatus.STATUS_IO_DEVICE_ERROR,
					information: 0,
				};
			}
		}

		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_FLUSH_BUFFERS) {
			device.flush();
			return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };
		}

		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_DEVICE_CONTROL) {
			return this.handleIoctl(device, irp);
		}

		return { status: StorageNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
	}

	handleIoctl(device: BlockDevice, irp: DriverIrp, partition?: PartitionEntry): IrpCompletion {
		switch (irp.ioctlCode) {
			case StorageIoctl.IOCTL_DISK_GET_DRIVE_GEOMETRY: {
				const geom = computeDiskGeometry(device);
				const out = encodeDiskGeometry(geom, false);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out, data: geom };
			}
			case StorageIoctl.IOCTL_DISK_GET_DRIVE_GEOMETRY_EX: {
				const geom = computeDiskGeometry(device);
				const out = encodeDiskGeometry(geom, true);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out, data: geom };
			}
			case StorageIoctl.IOCTL_DISK_GET_LENGTH_INFO: {
				const len = BigInt(device.sectorCount) * BigInt(device.sectorSize);
				const out = encodeLengthInfo(len);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out, data: { length: len } };
			}
			case StorageIoctl.IOCTL_DISK_GET_PARTITION_INFO_EX: {
				const p: PartitionEntry = partition ?? {
					partitionNumber: 0,
					style: PartitionStyle.PARTITION_STYLE_RAW,
					bootable: false,
					partitionType: 0,
					startLba: 0,
					sectorCount: device.sectorCount,
					startingOffset: 0n,
					partitionLength: BigInt(device.sectorCount) * BigInt(device.sectorSize),
				};
				const out = encodePartitionInfoEx(p);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out, data: p };
			}
			case StorageIoctl.IOCTL_STORAGE_QUERY_PROPERTY: {
				const out = encodeStorageDeviceDescriptor(device);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out };
			}
			default:
				return { status: StorageNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
		}
	}
}

export class PartMgrDriver extends BaseStorageFsDriver {
	readonly tables = new Map<number, PartitionTableInfo>();
	readonly partitionDevices = new Map<string, { diskNumber: number; partition: PartitionEntry; device: PartitionBlockDevice }>();

	scanDisk(diskNumber: number, device: BlockDevice): PartitionTableInfo {
		const table = parsePartitionTable(device);
		this.tables.set(diskNumber, table);
		for (const part of table.partitions) {
			const pDev = new PartitionBlockDevice(device, part);
			const key = `\\Device\\Harddisk${diskNumber}\\Partition${part.partitionNumber}`;
			this.partitionDevices.set(key.toLowerCase(), { diskNumber, partition: part, device: pDev });
		}
		return table;
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_DEVICE_CONTROL && irp.deviceName) {
			const rec = this.partitionDevices.get(irp.deviceName.toLowerCase());
			if (!rec) return { status: StorageNtStatus.STATUS_OBJECT_NAME_NOT_FOUND, information: 0 };
			if (irp.ioctlCode === StorageIoctl.IOCTL_DISK_GET_PARTITION_INFO_EX) {
				const out = encodePartitionInfoEx(rec.partition);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out, data: rec.partition };
			}
			if (irp.ioctlCode === StorageIoctl.IOCTL_DISK_GET_LENGTH_INFO) {
				const out = encodeLengthInfo(rec.partition.partitionLength);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out };
			}
		}
		return { status: StorageNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
	}
}

export class VolMgrDriver extends BaseStorageFsDriver {
	readonly volumes = new Map<string, VolumeRecord>();
	readonly driveLetters = new Map<string, VolumeRecord>();
	private nextVolumeIndex = 1;
	private readonly diskDriver: DiskClassDriver;

	constructor(diskDriver: DiskClassDriver) {
		super(getDescriptor('volmgr.sys'));
		this.diskDriver = diskDriver;
	}

	mountVolume(options: {
		blockDevice: BlockDevice;
		diskNumber: number;
		partition?: PartitionEntry;
		driveLetter?: string | null;
		label?: string;
		fileSystemName?: string;
	}): VolumeRecord {
		const idx = this.nextVolumeIndex++;
		const volumeId = `HarddiskVolume${idx}`;
		const deviceName = `\\Device\\${volumeId}`;
		const volumeGuid = `\\\\?\\Volume{00000000-0000-0000-0000-${idx.toString(16).padStart(12, '0')}}\\`;
		const startingOffset = options.partition?.startingOffset ?? 0n;
		const extentLength =
			options.partition?.partitionLength ?? BigInt(options.blockDevice.sectorCount) * BigInt(options.blockDevice.sectorSize);

		const letter = options.driveLetter ? options.driveLetter.toUpperCase().replace(/:?$/, ':') : null;
		const record: VolumeRecord = {
			volumeId,
			deviceName,
			volumeGuid,
			driveLetter: letter,
			label: options.label ?? '',
			fileSystemName: options.fileSystemName ?? 'RAW',
			blockDevice: options.blockDevice,
			extents: [{ diskNumber: options.diskNumber, startingOffset, extentLength }],
			mounted: true,
			locked: false,
			partition: options.partition,
		};

		this.volumes.set(volumeId.toLowerCase(), record);
		this.volumes.set(deviceName.toLowerCase(), record);
		if (letter) {
			this.driveLetters.set(letter, record);
		}
		return record;
	}

	assignDriveLetter(volumeIdOrDevice: string, driveLetter: string): boolean {
		const rec = this.volumes.get(volumeIdOrDevice.toLowerCase());
		if (!rec) return false;
		const letter = driveLetter.toUpperCase().replace(/:?$/, ':');
		if (rec.driveLetter) this.driveLetters.delete(rec.driveLetter);
		rec.driveLetter = letter;
		this.driveLetters.set(letter, rec);
		return true;
	}

	getVolume(idOrLetter: string): VolumeRecord | undefined {
		const upper = idOrLetter.toUpperCase().replace(/:?$/, ':');
		if (upper.length === 2 && upper.endsWith(':')) {
			const byLetter = this.driveLetters.get(upper);
			if (byLetter) return byLetter;
		}
		return this.volumes.get(idOrLetter.toLowerCase());
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		const key = irp.volumeId ?? irp.deviceName ?? '';
		const vol = this.getVolume(key);
		if (!vol) return { status: StorageNtStatus.STATUS_OBJECT_NAME_NOT_FOUND, information: 0 };

		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_DEVICE_CONTROL) {
			if (irp.ioctlCode === StorageIoctl.IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS) {
				const out = encodeVolumeDiskExtents(vol.extents);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out, data: vol.extents };
			}
			return this.diskDriver.handleIoctl(vol.blockDevice, irp, vol.partition);
		}
		return { status: StorageNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
	}
}

export class CdromClassDriver extends BaseStorageFsDriver {
	readonly drives = new Map<number, BlockDevice>();
	private nextDrive = 0;

	attachCdrom(device: BlockDevice, driveNumber?: number): number {
		const num = driveNumber ?? this.nextDrive++;
		this.drives.set(num, device);
		if (num >= this.nextDrive) this.nextDrive = num + 1;
		return num;
	}

	getToc(device: BlockDevice): CdromTocTrack[] {
		return [
			{ trackNumber: 1, adr: 1, control: 4, lba: 0, msf: lbaToMsf(0) },
			{ trackNumber: 0xaa, adr: 1, control: 4, lba: device.sectorCount, msf: lbaToMsf(device.sectorCount) },
		];
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		const match = irp.deviceName ? /CdRom(\d+)/i.exec(irp.deviceName) : null;
		const dev = this.drives.get(match ? Number(match[1]) : 0);
		if (!dev) return { status: StorageNtStatus.STATUS_NO_MEDIA_IN_DEVICE, information: 0 };

		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_READ) {
			const offset = irp.byteOffset ?? 0;
			const length = irp.length ?? dev.sectorSize;
			if (offset % dev.sectorSize !== 0 || length % dev.sectorSize !== 0) {
				return { status: StorageNtStatus.STATUS_INVALID_PARAMETER, information: 0 };
			}
			try {
				const out = dev.readSectors(offset / dev.sectorSize, length / dev.sectorSize);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out };
			} catch {
				return { status: StorageNtStatus.STATUS_NONEXISTENT_SECTOR, information: 0 };
			}
		}

		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_WRITE) {
			return { status: StorageNtStatus.STATUS_MEDIA_WRITE_PROTECTED, information: 0 };
		}

		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_DEVICE_CONTROL) {
			if (irp.ioctlCode === StorageIoctl.IOCTL_CDROM_READ_TOC) {
				const tracks = this.getToc(dev);
				const out = encodeCdromToc(tracks);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out, data: tracks };
			}
			if (irp.ioctlCode === StorageIoctl.IOCTL_DISK_GET_DRIVE_GEOMETRY) {
				const geom = computeDiskGeometry(dev);
				const out = encodeDiskGeometry(geom, false);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out, data: geom };
			}
			if (irp.ioctlCode === StorageIoctl.IOCTL_DISK_GET_LENGTH_INFO) {
				const len = BigInt(dev.sectorCount) * BigInt(dev.sectorSize);
				const out = encodeLengthInfo(len);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out };
			}
			if (irp.ioctlCode === StorageIoctl.IOCTL_STORAGE_QUERY_PROPERTY) {
				const out = encodeStorageDeviceDescriptor(dev);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out };
			}
		}

		return { status: StorageNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
	}
}

export class FloppyDiskDriver extends BaseStorageFsDriver {
	readonly drives = new Map<number, BlockDevice>();

	attachFloppy(device: BlockDevice, driveNumber = 0): void {
		this.drives.set(driveNumber, device);
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		const match = irp.deviceName ? /Floppy(\d+)/i.exec(irp.deviceName) : null;
		const dev = this.drives.get(match ? Number(match[1]) : 0);
		if (!dev) return { status: StorageNtStatus.STATUS_NO_MEDIA_IN_DEVICE, information: 0 };

		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_READ) {
			const offset = irp.byteOffset ?? 0;
			const length = irp.length ?? dev.sectorSize;
			const out = dev.readSectors(offset / dev.sectorSize, length / dev.sectorSize);
			return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out };
		}
		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_WRITE) {
			const offset = irp.byteOffset ?? 0;
			const data = irp.inputBuffer ?? new Uint8Array(0);
			dev.writeSectors(offset / dev.sectorSize, data);
			return { status: StorageNtStatus.STATUS_SUCCESS, information: data.byteLength };
		}
		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_DEVICE_CONTROL) {
			if (irp.ioctlCode === StorageIoctl.IOCTL_DISK_GET_DRIVE_GEOMETRY) {
				const geom = computeDiskGeometry(dev);
				const out = encodeDiskGeometry(geom, false);
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out, data: geom };
			}
			if (irp.ioctlCode === StorageIoctl.IOCTL_DISK_GET_LENGTH_INFO) {
				const out = encodeLengthInfo(BigInt(dev.sectorCount) * BigInt(dev.sectorSize));
				return { status: StorageNtStatus.STATUS_SUCCESS, information: out.byteLength, outputBuffer: out };
			}
		}
		return { status: StorageNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
	}
}

export class Win9xIosDriver extends BaseStorageFsDriver {
	readonly pdrs = new Map<string, BaseStorageFsDriver>();
	iorCount = 0;

	registerPdr(name: string, driver: BaseStorageFsDriver): void {
		this.pdrs.set(name.toLowerCase(), driver);
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		this.iorCount++;
		const target = this.pdrs.get('esdi_506.pdr') ?? this.pdrs.values().next().value;
		if (!target) return { status: StorageNtStatus.STATUS_DEVICE_NOT_READY, information: 0 };
		return target.dispatchIrp(irp);
	}
}

export class Win9xVolTrackDriver extends BaseStorageFsDriver {
	readonly mediaChangeCounts = new Map<string, number>();
	readonly lockedVolumes = new Set<string>();

	notifyMediaChange(volumeId: string): number {
		const key = volumeId.toUpperCase();
		const next = (this.mediaChangeCounts.get(key) ?? 0) + 1;
		this.mediaChangeCounts.set(key, next);
		return next;
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		const key = (irp.volumeId ?? irp.deviceName ?? 'A:').toUpperCase();
		if (irp.fsctlCode === FsctlCode.FSCTL_LOCK_VOLUME) {
			this.lockedVolumes.add(key);
			return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };
		}
		if (irp.fsctlCode === FsctlCode.FSCTL_UNLOCK_VOLUME) {
			this.lockedVolumes.delete(key);
			return { status: StorageNtStatus.STATUS_SUCCESS, information: 0 };
		}
		return {
			status: StorageNtStatus.STATUS_SUCCESS,
			information: this.mediaChangeCounts.get(key) ?? 0,
			data: { locked: this.lockedVolumes.has(key), mediaChanges: this.mediaChangeCounts.get(key) ?? 0 },
		};
	}
}

// ============================================================================
// Filesystem, Filter, Network Redirector & Win9x IFS Drivers
// ============================================================================

export class FltMgrDriver extends BaseStorageFsDriver {
	private readonly minifilters: FltMinifilterRegistration[] = [];

	registerMinifilter(registration: FltMinifilterRegistration): void {
		const existingIdx = this.minifilters.findIndex((m) => m.name === registration.name);
		if (existingIdx >= 0) {
			this.minifilters.splice(existingIdx, 1);
		}
		this.minifilters.push(registration);
		// Higher altitude runs first in PreOp, lowest altitude runs first in PostOp
		this.minifilters.sort((a, b) => b.altitude - a.altitude);
	}

	unregisterMinifilter(name: string): boolean {
		const idx = this.minifilters.findIndex((m) => m.name === name);
		if (idx < 0) return false;
		this.minifilters.splice(idx, 1);
		return true;
	}

	listMinifilters(): FltMinifilterRegistration[] {
		return [...this.minifilters];
	}

	invokeFiltered(driverName: string, irp: DriverIrp, targetDispatch: (i: DriverIrp) => IrpCompletion): IrpCompletion {
		const data: FltCallbackData = {
			driverName,
			irp,
			ioStatus: { status: StorageNtStatus.STATUS_SUCCESS, information: 0 },
		};

		const postStack: { filter: FltMinifilterRegistration; context: unknown }[] = [];
		let shortCircuited = false;

		for (const filter of this.minifilters) {
			if (!filter.preOperation) continue;
			const res = filter.preOperation(data);
			if (res.status === FltPreOpCallbackStatus.FLT_PREOP_COMPLETE) {
				shortCircuited = true;
				break;
			}
			if (res.status === FltPreOpCallbackStatus.FLT_PREOP_SUCCESS_WITH_CALLBACK) {
				postStack.push({ filter, context: res.completionContext });
			}
		}

		if (!shortCircuited) {
			data.ioStatus = targetDispatch(data.irp);
		}

		// Post-operation callbacks run in reverse order (ascending altitude)
		for (let i = postStack.length - 1; i >= 0; i--) {
			const { filter, context } = postStack[i];
			if (filter.postOperation) {
				filter.postOperation(data, context);
			}
		}

		return data.ioStatus;
	}

	dispatchIrp(_irp: DriverIrp): IrpCompletion {
		return {
			status: StorageNtStatus.STATUS_SUCCESS,
			information: this.minifilters.length,
			data: this.minifilters.map((m) => ({ name: m.name, altitude: m.altitude })),
		};
	}
}

export class NtfsDriver extends BaseStorageFsDriver {
	readonly volumes = new Map<string, { boot: NtfsBootInfo; overlay: OverlayFileSystem; blockDevice?: BlockDevice }>();
	private readonly volMgr: VolMgrDriver;

	constructor(volMgr: VolMgrDriver) {
		super(getDescriptor('ntfs.sys'));
		this.volMgr = volMgr;
	}

	mountDevice(volumeId: string, device: BlockDevice): NtfsBootInfo | null {
		if (device.sectorCount < 1) return null;
		const boot = parseNtfsBootSector(device.readSectors(0, 1));
		if (!boot) return null;
		const overlay = new OverlayFileSystem('NTFS', device.readOnly);
		this.volumes.set(volumeId.toLowerCase(), { boot, overlay, blockDevice: device });
		return boot;
	}

	mountVirtualVolume(volumeId: string, totalSectors = 65536): OverlayFileSystem {
		const bootImg = createNtfsVolumeImage({ totalSectors });
		const boot = parseNtfsBootSector(bootImg.subarray(0, 512))!;
		const overlay = new OverlayFileSystem('NTFS', false);
		this.volumes.set(volumeId.toLowerCase(), { boot, overlay });
		return overlay;
	}

	getVolumeOverlay(volumeId: string): OverlayFileSystem | undefined {
		return this.volumes.get(volumeId.toLowerCase())?.overlay;
	}

	private resolveVolume(irp: DriverIrp): { boot: NtfsBootInfo; overlay: OverlayFileSystem; blockDevice?: BlockDevice } | undefined {
		const key = (irp.volumeId ?? irp.deviceName ?? '').toLowerCase();
		if (key && this.volumes.has(key)) return this.volumes.get(key);
		if (irp.path && /^[a-zA-Z]:/.test(irp.path)) {
			const letter = irp.path.slice(0, 2).toUpperCase();
			const vol = this.volMgr.getVolume(letter);
			if (vol) return this.volumes.get(vol.volumeId.toLowerCase());
		}
		return this.volumes.values().next().value;
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		const rec = this.resolveVolume(irp);
		if (!rec) return { status: StorageNtStatus.STATUS_UNRECOGNIZED_VOLUME, information: 0 };

		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_FILE_SYSTEM_CONTROL) {
			if (irp.fsctlCode === FsctlCode.FSCTL_GET_NTFS_VOLUME_DATA) {
				const freeClusters = rec.boot.totalClusters > 64n ? rec.boot.totalClusters - 64n : 0n;
				const out = encodeNtfsVolumeDataBuffer(rec.boot, freeClusters);
				return {
					status: StorageNtStatus.STATUS_SUCCESS,
					information: out.byteLength,
					outputBuffer: out,
					data: { ...rec.boot, freeClusters },
				};
			}
		}

		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_DEVICE_CONTROL) {
			return this.volMgr.dispatchIrp(irp);
		}

		return rec.overlay.dispatchIrp(irp);
	}
}

export class FastFatDriver extends BaseStorageFsDriver {
	readonly volumes = new Map<string, { bpb: FatBpbInfo; overlay: OverlayFileSystem; blockDevice?: BlockDevice }>();
	private readonly volMgr: VolMgrDriver;

	constructor(volMgr: VolMgrDriver, descriptor = getDescriptor('fastfat.sys')) {
		super(descriptor);
		this.volMgr = volMgr;
	}

	mountDevice(volumeId: string, device: BlockDevice): FatBpbInfo | null {
		const overlay = new OverlayFileSystem('FAT', device.readOnly);
		const bpb = loadFatIntoOverlay(device, overlay);
		if (!bpb) return null;
		this.volumes.set(volumeId.toLowerCase(), { bpb, overlay, blockDevice: device });
		return bpb;
	}

	private resolveVolume(irp: DriverIrp) {
		const key = (irp.volumeId ?? irp.deviceName ?? '').toLowerCase();
		if (key && this.volumes.has(key)) return this.volumes.get(key);
		if (irp.path && /^[a-zA-Z]:/.test(irp.path)) {
			const vol = this.volMgr.getVolume(irp.path.slice(0, 2).toUpperCase());
			if (vol) return this.volumes.get(vol.volumeId.toLowerCase());
		}
		return this.volumes.values().next().value;
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		const rec = this.resolveVolume(irp);
		if (!rec) return { status: StorageNtStatus.STATUS_UNRECOGNIZED_VOLUME, information: 0 };
		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_DEVICE_CONTROL) {
			return this.volMgr.dispatchIrp(irp);
		}
		return rec.overlay.dispatchIrp(irp);
	}
}

export class CdfsDriver extends BaseStorageFsDriver {
	readonly volumes = new Map<string, { info: Iso9660VolumeInfo; overlay: OverlayFileSystem; device: BlockDevice }>();
	private readonly cdromDriver: CdromClassDriver;

	constructor(cdromDriver: CdromClassDriver) {
		super(getDescriptor('cdfs.sys'));
		this.cdromDriver = cdromDriver;
	}

	mountDevice(volumeId: string, device: BlockDevice): Iso9660VolumeInfo | null {
		const info = parseIso9660(device);
		if (!info) return null;
		const overlay = new OverlayFileSystem('CDFS', true);

		const walk = (extentLba: number, dataLength: number, parentPath: string): void => {
			const entries = readIso9660Directory(device, extentLba, dataLength);
			for (const entry of entries) {
				const fullPath = parentPath === '/' ? `/${entry.name}` : `${parentPath}/${entry.name}`;
				if (entry.isDirectory) {
					overlay.ensureDirectory(fullPath);
					walk(entry.extentLba, entry.dataLength, fullPath);
				} else {
					const sectors = Math.max(1, Math.ceil(entry.dataLength / device.sectorSize));
					const raw = device.readSectors(entry.extentLba, sectors);
					overlay.seedFile(fullPath, raw.subarray(0, entry.dataLength), FileAttributes.FILE_ATTRIBUTE_READONLY);
				}
			}
		};

		walk(info.rootExtentLba, info.rootDataLength, '/');
		this.volumes.set(volumeId.toLowerCase(), { info, overlay, device });
		return info;
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		const key = (irp.volumeId ?? irp.deviceName ?? '').toLowerCase();
		const rec = (key ? this.volumes.get(key) : undefined) ?? this.volumes.values().next().value;
		if (!rec) return { status: StorageNtStatus.STATUS_UNRECOGNIZED_VOLUME, information: 0 };
		if (irp.majorFunction === IrpMajorFunction.IRP_MJ_DEVICE_CONTROL) {
			return this.cdromDriver.dispatchIrp(irp);
		}
		return rec.overlay.dispatchIrp(irp);
	}
}

export class UdfsDriver extends BaseStorageFsDriver {
	readonly volumes = new Map<string, { info: UdfVolumeInfo; overlay: OverlayFileSystem; device: BlockDevice }>();

	constructor() {
		super(getDescriptor('udfs.sys'));
	}

	mountDevice(volumeId: string, device: BlockDevice): UdfVolumeInfo | null {
		const info = parseUdfVolume(device);
		if (!info) return null;
		const overlay = new OverlayFileSystem('UDF', device.readOnly);
		this.volumes.set(volumeId.toLowerCase(), { info, overlay, device });
		return info;
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		const key = (irp.volumeId ?? irp.deviceName ?? '').toLowerCase();
		const rec = (key ? this.volumes.get(key) : undefined) ?? this.volumes.values().next().value;
		if (!rec) return { status: StorageNtStatus.STATUS_UNRECOGNIZED_VOLUME, information: 0 };
		return rec.overlay.dispatchIrp(irp);
	}
}

export class RdbssDriver extends BaseStorageFsDriver {
	readonly fcbCache = new Map<string, { shareKey: string; path: string; lastAccessMs: number }>();

	constructor() {
		super(getDescriptor('rdbss.sys'));
	}

	dispatchToShare(share: SmbShareRecord, relativePath: string, irp: DriverIrp): IrpCompletion {
		const cacheKey = `${share.server}\\${share.share}${relativePath}`.toLowerCase();
		this.fcbCache.set(cacheKey, {
			shareKey: `${share.server}\\${share.share}`,
			path: relativePath,
			lastAccessMs: Date.now(),
		});
		return share.fs.dispatchIrp({ ...irp, path: relativePath });
	}

	dispatchIrp(_irp: DriverIrp): IrpCompletion {
		return {
			status: StorageNtStatus.STATUS_SUCCESS,
			information: this.fcbCache.size,
			data: { cachedFcbs: this.fcbCache.size },
		};
	}
}

export class SmbMiniRedirectorDriver extends BaseStorageFsDriver {
	readonly protocol: 'SMB1' | 'SMB2';
	readonly shares = new Map<string, SmbShareRecord>();
	private readonly rdbss: RdbssDriver;

	constructor(descriptor: StorageFsDriverDescriptor, protocol: 'SMB1' | 'SMB2', rdbss: RdbssDriver) {
		super(descriptor);
		this.protocol = protocol;
		this.rdbss = rdbss;
	}

	mountShare(server: string, share: string, fs?: OverlayFileSystem): SmbShareRecord {
		const record: SmbShareRecord = {
			server,
			share,
			protocol: this.protocol,
			fs: fs ?? new OverlayFileSystem(this.protocol, false),
		};
		this.shares.set(`${server}\\${share}`.toLowerCase(), record);
		return record;
	}

	resolveUnc(uncPath: string): { share: SmbShareRecord; relativePath: string } | null {
		const clean = uncPath.replace(/\//g, '\\').replace(/^\\\\/, '');
		const parts = clean.split('\\').filter(Boolean);
		if (parts.length < 2) return null;
		const key = `${parts[0]}\\${parts[1]}`.toLowerCase();
		const share = this.shares.get(key);
		if (!share) return null;
		const relativePath = '/' + parts.slice(2).join('/');
		return { share, relativePath };
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		if (!irp.path) return { status: StorageNtStatus.STATUS_BAD_NETWORK_PATH, information: 0 };
		const resolved = this.resolveUnc(irp.path);
		if (!resolved) return { status: StorageNtStatus.STATUS_BAD_NETWORK_NAME, information: 0 };
		return this.rdbss.dispatchToShare(resolved.share, resolved.relativePath, irp);
	}
}

export class MupDriver extends BaseStorageFsDriver {
	readonly providers: { prefix: string; driver: StorageFsDriver }[] = [];

	constructor() {
		super(getDescriptor('mup.sys'));
	}

	registerProvider(prefix: string, driver: StorageFsDriver): void {
		this.providers.push({ prefix: prefix.toLowerCase(), driver });
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		const rawPath = irp.path ?? '';
		if (!rawPath.startsWith('\\\\') && !rawPath.startsWith('//')) {
			return { status: StorageNtStatus.STATUS_BAD_NETWORK_PATH, information: 0 };
		}
		const lower = rawPath.replace(/\//g, '\\').toLowerCase();
		for (const p of this.providers) {
			if (p.prefix === '*' || lower.startsWith(p.prefix)) {
				const res = p.driver.dispatchIrp(irp);
				if (res.status !== StorageNtStatus.STATUS_BAD_NETWORK_NAME) return res;
			}
		}
		return { status: StorageNtStatus.STATUS_BAD_NETWORK_NAME, information: 0 };
	}
}

export class IfsMgrDriver extends BaseStorageFsDriver {
	readonly fsdMap = new Map<string, StorageFsDriver>();
	readonly hooks: Array<(irp: DriverIrp) => void> = [];

	constructor() {
		super(getDescriptor('ifsmgr.vxd'));
	}

	registerFsd(driveLetter: string, driver: StorageFsDriver): void {
		this.fsdMap.set(driveLetter.toUpperCase().replace(/:?$/, ':'), driver);
	}

	installHook(hook: (irp: DriverIrp) => void): void {
		this.hooks.push(hook);
	}

	dispatchIrp(irp: DriverIrp): IrpCompletion {
		for (const hook of this.hooks) hook(irp);
		const letter =
			irp.path && /^[a-zA-Z]:/.test(irp.path)
				? irp.path.slice(0, 2).toUpperCase()
				: (irp.volumeId ?? 'C:').toUpperCase().replace(/:?$/, ':');
		const fsd = this.fsdMap.get(letter) ?? this.fsdMap.values().next().value;
		if (!fsd) return { status: StorageNtStatus.STATUS_UNRECOGNIZED_VOLUME, information: 0 };
		return fsd.dispatchIrp(irp);
	}
}

// ============================================================================
// Storage & Filesystem Driver Suite Factory
// ============================================================================

export interface DriverHostLike {
	registerDriver?: (filename: string, driver: StorageFsDriver) => void;
	register?: (driver: StorageFsDriver) => void;
}

export interface AttachBlockDeviceOptions {
	controller?: 'storahci.sys' | 'msahci.sys' | 'stornvme.sys' | 'atapi.sys' | 'esdi_506.pdr' | 'flpydisk.sys';
	driveLetters?: string[];
}

export interface AttachedDeviceResult {
	diskNumber: number;
	partitionTable: PartitionTableInfo;
	volumes: VolumeRecord[];
}

export interface StorageFsDriverSuite {
	readonly catalog: readonly StorageFsDriverDescriptor[];
	readonly drivers: Map<string, StorageFsDriver>;
	readonly storport: StoragePortDriver;
	readonly scsiport: StoragePortDriver;
	readonly storahci: ControllerMiniportDriver;
	readonly msahci: ControllerMiniportDriver;
	readonly stornvme: ControllerMiniportDriver;
	readonly atapi: ControllerMiniportDriver;
	readonly pciidex: ControllerMiniportDriver;
	readonly intelide: ControllerMiniportDriver;
	readonly esdi506: ControllerMiniportDriver;
	readonly ios: Win9xIosDriver;
	readonly voltrack: Win9xVolTrackDriver;
	readonly disk: DiskClassDriver;
	readonly partmgr: PartMgrDriver;
	readonly volmgr: VolMgrDriver;
	readonly cdrom: CdromClassDriver;
	readonly flpydisk: FloppyDiskDriver;
	readonly fltmgr: FltMgrDriver;
	readonly ntfs: NtfsDriver;
	readonly fastfat: FastFatDriver;
	readonly cdfs: CdfsDriver;
	readonly udfs: UdfsDriver;
	readonly mup: MupDriver;
	readonly rdbss: RdbssDriver;
	readonly mrxsmb: SmbMiniRedirectorDriver;
	readonly mrxsmb20: SmbMiniRedirectorDriver;
	readonly vfat: FastFatDriver;
	readonly ifsmgr: IfsMgrDriver;
	listDrivers(): StorageFsDriver[];
	getDriver(name: string): StorageFsDriver | undefined;
	dispatchIrp(driverName: string, irp: DriverIrp): IrpCompletion;
	attachBlockDevice(device: BlockDevice, options?: AttachBlockDeviceOptions): AttachedDeviceResult;
	registerWithHost(host: DriverHostLike): number;
}

export function createStorageFsDriverSuite(): StorageFsDriverSuite {
	const storport = new StoragePortDriver(getDescriptor('storport.sys'));
	const scsiport = new StoragePortDriver(getDescriptor('scsiport.sys'));
	const storahci = new ControllerMiniportDriver(getDescriptor('storahci.sys'), StorageBusType.BusTypeSata, storport);
	const msahci = new ControllerMiniportDriver(getDescriptor('msahci.sys'), StorageBusType.BusTypeSata, storport);
	const stornvme = new ControllerMiniportDriver(getDescriptor('stornvme.sys'), StorageBusType.BusTypeNvme, storport);
	const atapi = new ControllerMiniportDriver(getDescriptor('atapi.sys'), StorageBusType.BusTypeAtapi, scsiport);
	const pciidex = new ControllerMiniportDriver(getDescriptor('pciidex.sys'), StorageBusType.BusTypeAta, scsiport);
	const intelide = new ControllerMiniportDriver(getDescriptor('intelide.sys'), StorageBusType.BusTypeAta, scsiport);
	const esdi506 = new ControllerMiniportDriver(getDescriptor('esdi_506.pdr'), StorageBusType.BusTypeAta, scsiport);

	const ios = new Win9xIosDriver(getDescriptor('ios.vxd'));
	ios.registerPdr('esdi_506.pdr', esdi506);
	const voltrack = new Win9xVolTrackDriver(getDescriptor('voltrack.vxd'));

	const disk = new DiskClassDriver(getDescriptor('disk.sys'));
	const partmgr = new PartMgrDriver(getDescriptor('partmgr.sys'));
	const volmgr = new VolMgrDriver(disk);
	const cdrom = new CdromClassDriver(getDescriptor('cdrom.sys'));
	const flpydisk = new FloppyDiskDriver(getDescriptor('flpydisk.sys'));

	const fltmgr = new FltMgrDriver(getDescriptor('fltmgr.sys'));
	const ntfs = new NtfsDriver(volmgr);
	const fastfat = new FastFatDriver(volmgr, getDescriptor('fastfat.sys'));
	const cdfs = new CdfsDriver(cdrom);
	const udfs = new UdfsDriver();
	const rdbss = new RdbssDriver();
	const mrxsmb = new SmbMiniRedirectorDriver(getDescriptor('mrxsmb.sys'), 'SMB1', rdbss);
	const mrxsmb20 = new SmbMiniRedirectorDriver(getDescriptor('mrxsmb20.sys'), 'SMB2', rdbss);
	const mup = new MupDriver();
	mup.registerProvider('*', mrxsmb20);
	mup.registerProvider('*', mrxsmb);

	const vfat = new FastFatDriver(volmgr, getDescriptor('vfat.vxd'));
	const ifsmgr = new IfsMgrDriver();
	ifsmgr.registerFsd('C:', vfat);

	const allDrivers: StorageFsDriver[] = [
		atapi,
		pciidex,
		intelide,
		storahci,
		msahci,
		stornvme,
		storport,
		scsiport,
		disk,
		partmgr,
		volmgr,
		cdrom,
		flpydisk,
		esdi506,
		ios,
		voltrack,
		ntfs,
		fastfat,
		cdfs,
		udfs,
		fltmgr,
		mup,
		rdbss,
		mrxsmb,
		mrxsmb20,
		vfat,
		ifsmgr,
	];

	const drivers = new Map<string, StorageFsDriver>();
	for (const drv of allDrivers) {
		drv.load();
		drivers.set(drv.filename.toLowerCase(), drv);
	}

	const fsDriverNames = new Set(['ntfs.sys', 'fastfat.sys', 'cdfs.sys', 'udfs.sys', 'mup.sys', 'mrxsmb.sys', 'mrxsmb20.sys']);

	const normalizeDriverName = (name: string): string => {
		const base = name.replace(/\\/g, '/').split('/').pop() ?? name;
		return base.toLowerCase();
	};

	const getDriver = (name: string): StorageFsDriver | undefined => drivers.get(normalizeDriverName(name));

	const dispatchIrp = (driverName: string, irp: DriverIrp): IrpCompletion => {
		const canonical = normalizeDriverName(driverName);
		const drv = drivers.get(canonical);
		if (!drv) return { status: StorageNtStatus.STATUS_OBJECT_NAME_NOT_FOUND, information: 0 };
		if (fsDriverNames.has(canonical)) {
			return fltmgr.invokeFiltered(canonical, irp, (innerIrp) => drv.dispatchIrp(innerIrp));
		}
		return drv.dispatchIrp(irp);
	};

	const pickNextDriveLetter = (preferred?: string): string => {
		if (preferred) return preferred.toUpperCase().replace(/:?$/, ':');
		for (let code = 67; code <= 90; code++) {
			const letter = `${String.fromCharCode(code)}:`;
			if (!volmgr.driveLetters.has(letter)) return letter;
		}
		return 'Z:';
	};

	const attachBlockDevice = (device: BlockDevice, options?: AttachBlockDeviceOptions): AttachedDeviceResult => {
		const letters = options?.driveLetters ? [...options.driveLetters] : [];

		// Optical drive (2048-byte sectors)
		if (device.sectorSize === 2048) {
			const cdNum = cdrom.attachCdrom(device);
			atapi.attachDevice(cdNum, device);
			const letter = pickNextDriveLetter(letters.shift());
			const iso = parseIso9660(device);
			const udf = !iso ? parseUdfVolume(device) : null;
			const fsName = iso ? 'CDFS' : udf ? 'UDF' : 'RAW';
			const vol = volmgr.mountVolume({
				blockDevice: device,
				diskNumber: cdNum,
				driveLetter: letter,
				label: iso?.volumeId ?? udf?.volumeLabel ?? 'CDROM',
				fileSystemName: fsName,
			});
			if (iso) cdfs.mountDevice(vol.volumeId, device);
			if (udf) udfs.mountDevice(vol.volumeId, device);
			return {
				diskNumber: cdNum,
				partitionTable: { style: PartitionStyle.PARTITION_STYLE_RAW, partitions: [] },
				volumes: [vol],
			};
		}

		// Floppy drive
		if (options?.controller === 'flpydisk.sys' || device.mediaType === MediaType.F3_1Pt44_512) {
			flpydisk.attachFloppy(device, 0);
			const letter = letters.shift() ?? 'A:';
			const vol = volmgr.mountVolume({
				blockDevice: device,
				diskNumber: 0,
				driveLetter: letter,
				label: 'FLOPPY',
				fileSystemName: 'FAT12',
			});
			fastfat.mountDevice(vol.volumeId, device);
			vfat.mountDevice(vol.volumeId, device);
			ifsmgr.registerFsd(letter, vfat);
			return {
				diskNumber: 0,
				partitionTable: { style: PartitionStyle.PARTITION_STYLE_RAW, partitions: [] },
				volumes: [vol],
			};
		}

		// Fixed / removable block disk
		const diskNumber = disk.attachDisk(device);
		const ctrlName =
			options?.controller ??
			(device.busType === StorageBusType.BusTypeNvme
				? 'stornvme.sys'
				: device.busType === StorageBusType.BusTypeAta
					? 'atapi.sys'
					: 'storahci.sys');
		const ctrl = drivers.get(ctrlName);
		if (ctrl instanceof ControllerMiniportDriver) {
			ctrl.attachDevice(diskNumber, device);
		}

		const partitionTable = partmgr.scanDisk(diskNumber, device);
		const volumes: VolumeRecord[] = [];

		const mountBlock = (blockDev: BlockDevice, part?: PartitionEntry): void => {
			const letter = pickNextDriveLetter(letters.shift());
			const sector0 = blockDev.sectorCount > 0 ? blockDev.readSectors(0, 1) : new Uint8Array(512);
			const ntfsInfo = parseNtfsBootSector(sector0);
			const fatInfo = !ntfsInfo ? parseFatBpb(sector0) : null;
			const fsName = ntfsInfo ? 'NTFS' : fatInfo ? fatInfo.fatType : 'RAW';

			const vol = volmgr.mountVolume({
				blockDevice: blockDev,
				diskNumber,
				partition: part,
				driveLetter: letter,
				label: fatInfo?.volumeLabel ?? part?.name ?? '',
				fileSystemName: fsName,
			});

			if (ntfsInfo) {
				ntfs.mountDevice(vol.volumeId, blockDev);
			} else if (fatInfo) {
				fastfat.mountDevice(vol.volumeId, blockDev);
				vfat.mountDevice(vol.volumeId, blockDev);
				ifsmgr.registerFsd(letter, vfat);
			}
			volumes.push(vol);
		};

		if (partitionTable.partitions.length > 0) {
			for (const part of partitionTable.partitions) {
				const pKey = `\\Device\\Harddisk${diskNumber}\\Partition${part.partitionNumber}`.toLowerCase();
				const pRec = partmgr.partitionDevices.get(pKey);
				if (pRec) mountBlock(pRec.device, part);
			}
		} else {
			mountBlock(device);
		}

		return { diskNumber, partitionTable, volumes };
	};

	const registerWithHost = (host: DriverHostLike): number => {
		let count = 0;
		for (const drv of allDrivers) {
			if (host.registerDriver) {
				host.registerDriver(drv.filename, drv);
				count++;
			} else if (host.register) {
				host.register(drv);
				count++;
			}
		}
		return count;
	};

	return {
		catalog: STORAGE_FS_DRIVERS,
		drivers,
		storport,
		scsiport,
		storahci,
		msahci,
		stornvme,
		atapi,
		pciidex,
		intelide,
		esdi506,
		ios,
		voltrack,
		disk,
		partmgr,
		volmgr,
		cdrom,
		flpydisk,
		fltmgr,
		ntfs,
		fastfat,
		cdfs,
		udfs,
		mup,
		rdbss,
		mrxsmb,
		mrxsmb20,
		vfat,
		ifsmgr,
		listDrivers: () => [...allDrivers],
		getDriver,
		dispatchIrp,
		attachBlockDevice,
		registerWithHost,
	};
}
