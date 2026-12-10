// Unified Windows Driver Host, NT I/O Manager, PnP Device Tree, and Driver Loader for vibeOS.
// Supports loading and dispatching drivers across Windows 1.0 through Windows 11 (.sys, .vxd, .drv, .dll).

import { NtStatus } from '../types';
import {
	CORE_HAL_PNP_DRIVER_MANIFEST,
	createCoreHalPnpDrivers,
} from './coreHalPnpDrivers';

export const IrpMajorFunction = {
	IRP_MJ_CREATE: 0x00,
	IRP_MJ_CREATE_NAMED_PIPE: 0x01,
	IRP_MJ_CLOSE: 0x02,
	IRP_MJ_READ: 0x03,
	IRP_MJ_WRITE: 0x04,
	IRP_MJ_QUERY_INFORMATION: 0x05,
	IRP_MJ_SET_INFORMATION: 0x06,
	IRP_MJ_QUERY_EA: 0x07,
	IRP_MJ_SET_EA: 0x08,
	IRP_MJ_FLUSH_BUFFERS: 0x09,
	IRP_MJ_QUERY_VOLUME_INFORMATION: 0x0a,
	IRP_MJ_SET_VOLUME_INFORMATION: 0x0b,
	IRP_MJ_DIRECTORY_CONTROL: 0x0c,
	IRP_MJ_FILE_SYSTEM_CONTROL: 0x0d,
	IRP_MJ_DEVICE_CONTROL: 0x0e,
	IRP_MJ_INTERNAL_DEVICE_CONTROL: 0x0f,
	IRP_MJ_SHUTDOWN: 0x10,
	IRP_MJ_LOCK_CONTROL: 0x11,
	IRP_MJ_CLEANUP: 0x12,
	IRP_MJ_CREATE_MAILSLOT: 0x13,
	IRP_MJ_QUERY_SECURITY: 0x14,
	IRP_MJ_SET_SECURITY: 0x15,
	IRP_MJ_POWER: 0x16,
	IRP_MJ_SYSTEM_CONTROL: 0x17,
	IRP_MJ_DEVICE_CHANGE: 0x18,
	IRP_MJ_QUERY_QUOTA: 0x19,
	IRP_MJ_SET_QUOTA: 0x1a,
	IRP_MJ_PNP: 0x1b,
} as const;

export type IrpMajorFunctionCode = (typeof IrpMajorFunction)[keyof typeof IrpMajorFunction];

export const DeviceType = {
	FILE_DEVICE_BEEP: 0x00000001,
	FILE_DEVICE_CD_ROM: 0x00000002,
	FILE_DEVICE_CONTROLLER: 0x00000004,
	FILE_DEVICE_DISK: 0x00000007,
	FILE_DEVICE_DISK_FILE_SYSTEM: 0x00000008,
	FILE_DEVICE_KEYBOARD: 0x0000000b,
	FILE_DEVICE_MOUSE: 0x0000000f,
	FILE_DEVICE_NETWORK: 0x00000012,
	FILE_DEVICE_NETWORK_FILE_SYSTEM: 0x00000014,
	FILE_DEVICE_NULL: 0x00000015,
	FILE_DEVICE_PARALLEL_PORT: 0x00000016,
	FILE_DEVICE_PRINTER: 0x00000018,
	FILE_DEVICE_SERIAL_PORT: 0x0000001b,
	FILE_DEVICE_SOUND: 0x0000001d,
	FILE_DEVICE_UNKNOWN: 0x00000022,
	FILE_DEVICE_VIDEO: 0x00000023,
	FILE_DEVICE_BUS_EXTENDER: 0x0000002a,
	FILE_DEVICE_ACPI: 0x00000032,
	FILE_DEVICE_TERMSRV: 0x00000038,
	FILE_DEVICE_KSEC: 0x00000039,
	FILE_DEVICE_VMBUS: 0x0000003e,
} as const;

export type DeviceTypeCode = (typeof DeviceType)[keyof typeof DeviceType];

export const PoolType = {
	NonPagedPool: 0,
	PagedPool: 1,
	NonPagedPoolNx: 512,
} as const;

export type PoolTypeCode = (typeof PoolType)[keyof typeof PoolType];

export type WindowsEra =
	| 'win1x_3x'
	| 'win9x'
	| 'nt3_4'
	| 'win2000_xp'
	| 'vista_7'
	| 'win8_10'
	| 'win11'
	| 'cross_era';

export type DriverCategory =
	| 'hal_smp'
	| 'acpi_pnp_bus'
	| 'hyperv_paravirt'
	| 'kmdf_security_system'
	| 'storage_fs'
	| 'network'
	| 'display_gpu'
	| 'input_usb_audio';

export type DriverFormat = 'sys' | 'vxd' | 'drv' | 'dll';

export interface IoStatusBlock {
	status: number;
	information: number;
}

export interface IrpStackLocation {
	majorFunction: IrpMajorFunctionCode;
	minorFunction: number;
	deviceObject: DeviceObject | null;
	ioControlCode: number;
	inputBufferLength: number;
	outputBufferLength: number;
	readLength: number;
	writeLength: number;
	byteOffset: bigint;
	completionRoutine?: (deviceObject: DeviceObject, irp: Irp, context: unknown) => number;
	completionContext?: unknown;
}

export interface Irp {
	readonly irpId: number;
	majorFunction: IrpMajorFunctionCode;
	minorFunction: number;
	ioStatus: IoStatusBlock;
	ioControlCode: number;
	inputBuffer: Uint8Array | null;
	outputBuffer: Uint8Array | null;
	systemBuffer: Uint8Array | null;
	byteOffset: bigint;
	completed: boolean;
	cancelled: boolean;
	pendingReturned: boolean;
	stackCount: number;
	currentLocation: number;
	stack: IrpStackLocation[];
	readonly parameters: Record<string, unknown>;
}

export type DriverDispatchFn = (
	deviceObject: DeviceObject,
	irp: Irp,
	host: WindowsDriverHost,
) => number;

export interface DeviceObject {
	readonly deviceId: number;
	readonly driverObject: DriverObject;
	readonly deviceName: string;
	readonly deviceType: number;
	readonly characteristics: number;
	readonly exclusive: boolean;
	flags: number;
	stackSize: number;
	attachedDevice: DeviceObject | null;
	lowerDevice: DeviceObject | null;
	deviceExtension: Uint8Array;
	state: Record<string, unknown>;
}

export interface DriverObject {
	readonly name: string;
	readonly driverPath: string;
	readonly format: DriverFormat;
	readonly era: WindowsEra;
	readonly category: DriverCategory;
	readonly description: string;
	readonly baseAddress: bigint;
	readonly loadedAtMs: number;
	referenceCount: number;
	devices: DeviceObject[];
	majorFunction: Partial<Record<IrpMajorFunctionCode, DriverDispatchFn>>;
	driverUnload?: (driverObject: DriverObject, host: WindowsDriverHost) => void;
	addDevice?: (driverObject: DriverObject, physicalDeviceObject: DeviceObject, host: WindowsDriverHost) => number;
	exports: Record<string, unknown>;
}

export interface DriverRegistration {
	readonly name: string;
	readonly aliases?: readonly string[];
	readonly format: DriverFormat;
	readonly era: WindowsEra;
	readonly category: DriverCategory;
	readonly description: string;
	readonly driverEntry: (driverObject: DriverObject, host: WindowsDriverHost) => number;
}

export interface DriverInventoryEntry {
	readonly name: string;
	readonly format: DriverFormat;
	readonly era: WindowsEra;
	readonly category: DriverCategory;
	readonly description: string;
	readonly aliases: readonly string[];
	readonly module: string;
}

export interface DriverCatalogModule {
	readonly drivers?: readonly DriverRegistration[];
	readonly default?: readonly DriverRegistration[];
}

export interface DeviceResourceDescriptor {
	readonly type: 'memory' | 'port' | 'irq' | 'dma' | 'bus';
	readonly start: bigint;
	readonly length: bigint;
	readonly flags?: number;
}

export type DeviceNodeState =
	| 'initialized'
	| 'enumerated'
	| 'drivers_loaded'
	| 'started'
	| 'stopped'
	| 'removed';

export interface DeviceNode {
	readonly instanceId: string;
	readonly hardwareIds: string[];
	readonly compatibleIds: string[];
	readonly deviceDesc: string;
	serviceName: string | null;
	parent: DeviceNode | null;
	children: DeviceNode[];
	pdo: DeviceObject | null;
	fdo: DeviceObject | null;
	lowerFilters: DeviceObject[];
	upperFilters: DeviceObject[];
	state: DeviceNodeState;
	resources: DeviceResourceDescriptor[];
}

export interface PoolAllocation {
	readonly address: bigint;
	readonly size: number;
	readonly poolType: PoolTypeCode;
	readonly tag: string;
	readonly buffer: Uint8Array;
	freed: boolean;
}

export interface PoolStats {
	activeAllocations: number;
	activeBytes: number;
	totalAllocations: number;
	totalFrees: number;
	byTag: Record<string, { count: number; bytes: number }>;
}

export function normalizeDriverKey(nameOrPath: string): string {
	const trimmed = nameOrPath.trim();
	const slashIdx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
	const base = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
	return base.toLowerCase();
}

export function stripDriverExtension(name: string): string {
	return name.replace(/\.(sys|vxd|drv|dll)$/i, '');
}

export function normalizeNtObjectPath(objectPath: string): string {
	let normalized = objectPath.trim().replace(/\//g, '\\');
	if (!normalized.startsWith('\\')) {
		normalized = '\\' + normalized;
	}
	return normalized.toLowerCase();
}

export function formatPoolTag(tag: string | number): string {
	if (typeof tag === 'string') {
		return tag.slice(0, 4).padEnd(4, ' ');
	}
	const b0 = tag & 0xff;
	const b1 = (tag >>> 8) & 0xff;
	const b2 = (tag >>> 16) & 0xff;
	const b3 = (tag >>> 24) & 0xff;
	return String.fromCharCode(b0, b1, b2, b3);
}

// Companion driver catalog inventory entries for the other driver modules across Windows 1.0 to 11.
const COMPANION_DRIVER_INVENTORY: readonly DriverInventoryEntry[] = [
	// Storage & Filesystem Drivers (storageFsDrivers.ts)
	{ name: 'ntfs.sys', format: 'sys', era: 'cross_era', category: 'storage_fs', description: 'NT File System driver', aliases: ['ntfs'], module: 'storageFsDrivers' },
	{ name: 'fastfat.sys', format: 'sys', era: 'cross_era', category: 'storage_fs', description: 'FAT12/FAT16/FAT32 filesystem driver', aliases: ['fat'], module: 'storageFsDrivers' },
	{ name: 'exfat.sys', format: 'sys', era: 'vista_7', category: 'storage_fs', description: 'exFAT filesystem driver', aliases: ['exfat'], module: 'storageFsDrivers' },
	{ name: 'refs.sys', format: 'sys', era: 'win8_10', category: 'storage_fs', description: 'Resilient File System driver', aliases: ['refs'], module: 'storageFsDrivers' },
	{ name: 'cdfs.sys', format: 'sys', era: 'cross_era', category: 'storage_fs', description: 'ISO 9660 CD-ROM filesystem driver', aliases: ['cdfs'], module: 'storageFsDrivers' },
	{ name: 'udfs.sys', format: 'sys', era: 'win2000_xp', category: 'storage_fs', description: 'UDF optical filesystem driver', aliases: ['udfs'], module: 'storageFsDrivers' },
	{ name: 'disk.sys', format: 'sys', era: 'cross_era', category: 'storage_fs', description: 'PnP disk class driver', aliases: ['disk'], module: 'storageFsDrivers' },
	{ name: 'partmgr.sys', format: 'sys', era: 'win2000_xp', category: 'storage_fs', description: 'Partition manager filter driver', aliases: ['partmgr'], module: 'storageFsDrivers' },
	{ name: 'volmgr.sys', format: 'sys', era: 'vista_7', category: 'storage_fs', description: 'Volume manager driver', aliases: ['volmgr'], module: 'storageFsDrivers' },
	{ name: 'stornvme.sys', format: 'sys', era: 'win8_10', category: 'storage_fs', description: 'NVMe storage miniport driver', aliases: ['nvme'], module: 'storageFsDrivers' },
	{ name: 'storahci.sys', format: 'sys', era: 'win8_10', category: 'storage_fs', description: 'AHCI SATA storage miniport driver', aliases: ['msahci.sys'], module: 'storageFsDrivers' },
	{ name: 'atapi.sys', format: 'sys', era: 'nt3_4', category: 'storage_fs', description: 'IDE/ATAPI storage miniport driver', aliases: ['pciide.sys'], module: 'storageFsDrivers' },
	{ name: 'storport.sys', format: 'sys', era: 'win2000_xp', category: 'storage_fs', description: 'Storage port driver', aliases: ['scsiport.sys'], module: 'storageFsDrivers' },
	{ name: 'fltmgr.sys', format: 'sys', era: 'win2000_xp', category: 'storage_fs', description: 'Filesystem filter manager', aliases: ['fltmgr'], module: 'storageFsDrivers' },
	{ name: 'vfat.vxd', format: 'vxd', era: 'win9x', category: 'storage_fs', description: 'Windows 9x 32-bit VFAT filesystem driver', aliases: ['vfat'], module: 'storageFsDrivers' },
	{ name: 'ios.vxd', format: 'vxd', era: 'win9x', category: 'storage_fs', description: 'Windows 9x I/O Supervisor', aliases: ['ios'], module: 'storageFsDrivers' },

	// Network Drivers (networkDrivers.ts)
	{ name: 'ndis.sys', format: 'sys', era: 'cross_era', category: 'network', description: 'Network Driver Interface Specification wrapper', aliases: ['ndis'], module: 'networkDrivers' },
	{ name: 'tcpip.sys', format: 'sys', era: 'cross_era', category: 'network', description: 'TCP/IP protocol stack driver', aliases: ['tcpip6.sys'], module: 'networkDrivers' },
	{ name: 'afd.sys', format: 'sys', era: 'cross_era', category: 'network', description: 'Ancillary Function Driver for WinSock', aliases: ['afd'], module: 'networkDrivers' },
	{ name: 'http.sys', format: 'sys', era: 'win2000_xp', category: 'network', description: 'Kernel-mode HTTP protocol stack', aliases: ['http'], module: 'networkDrivers' },
	{ name: 'netio.sys', format: 'sys', era: 'vista_7', category: 'network', description: 'Network I/O subsystem', aliases: ['netio'], module: 'networkDrivers' },
	{ name: 'fwpkclnt.sys', format: 'sys', era: 'vista_7', category: 'network', description: 'Windows Filtering Platform callout API', aliases: ['wfplwfs.sys'], module: 'networkDrivers' },
	{ name: 'e1000.sys', format: 'sys', era: 'win2000_xp', category: 'network', description: 'Intel PRO/1000 Gigabit Ethernet miniport', aliases: ['e1i65x64.sys'], module: 'networkDrivers' },
	{ name: 'netvsc.sys', format: 'sys', era: 'vista_7', category: 'network', description: 'Hyper-V synthetic network VSC', aliases: ['netvsc63.sys'], module: 'networkDrivers' },
	{ name: 'wsock2.vxd', format: 'vxd', era: 'win9x', category: 'network', description: 'Windows 9x WinSock 2 VxD', aliases: ['vtcp.386'], module: 'networkDrivers' },

	// Display & GPU Drivers (displayGpuDrivers.ts)
	{ name: 'dxgkrnl.sys', format: 'sys', era: 'vista_7', category: 'display_gpu', description: 'DirectX Graphics Kernel Subsystem (WDDM)', aliases: ['dxgmms2.sys'], module: 'displayGpuDrivers' },
	{ name: 'videoprt.sys', format: 'sys', era: 'nt3_4', category: 'display_gpu', description: 'XDDM Video Port Driver', aliases: ['videoprt'], module: 'displayGpuDrivers' },
	{ name: 'vga.sys', format: 'sys', era: 'nt3_4', category: 'display_gpu', description: 'Standard VGA display miniport', aliases: ['vgapnp.sys'], module: 'displayGpuDrivers' },
	{ name: 'basicdisplay.sys', format: 'sys', era: 'win8_10', category: 'display_gpu', description: 'Microsoft Basic Display Driver', aliases: ['basicrender.sys'], module: 'displayGpuDrivers' },
	{ name: 'monitor.sys', format: 'sys', era: 'vista_7', category: 'display_gpu', description: 'PnP monitor class driver', aliases: ['monitor'], module: 'displayGpuDrivers' },
	{ name: 'display.drv', format: 'drv', era: 'win1x_3x', category: 'display_gpu', description: 'Windows 1.x-3.x display driver', aliases: ['vga.drv', 'supervga.drv'], module: 'displayGpuDrivers' },
	{ name: 'vdd.vxd', format: 'vxd', era: 'win9x', category: 'display_gpu', description: 'Windows 9x Virtual Display Driver', aliases: ['vflatd.vxd'], module: 'displayGpuDrivers' },

	// Input, USB & Audio Drivers (inputUsbAudioDrivers.ts)
	{ name: 'kbdclass.sys', format: 'sys', era: 'cross_era', category: 'input_usb_audio', description: 'Keyboard class driver', aliases: ['i8042prt.sys'], module: 'inputUsbAudioDrivers' },
	{ name: 'mouclass.sys', format: 'sys', era: 'cross_era', category: 'input_usb_audio', description: 'Mouse class driver', aliases: ['mouhid.sys'], module: 'inputUsbAudioDrivers' },
	{ name: 'hidclass.sys', format: 'sys', era: 'win2000_xp', category: 'input_usb_audio', description: 'Human Interface Device class driver', aliases: ['hidusb.sys', 'kbdhid.sys'], module: 'inputUsbAudioDrivers' },
	{ name: 'usbxhci.sys', format: 'sys', era: 'win8_10', category: 'input_usb_audio', description: 'USB 3.x xHCI host controller driver', aliases: ['usbhub3.sys', 'ucx01000.sys'], module: 'inputUsbAudioDrivers' },
	{ name: 'usbehci.sys', format: 'sys', era: 'win2000_xp', category: 'input_usb_audio', description: 'USB 2.0 EHCI host controller driver', aliases: ['usbhub.sys', 'usbport.sys'], module: 'inputUsbAudioDrivers' },
	{ name: 'hdaudbus.sys', format: 'sys', era: 'vista_7', category: 'input_usb_audio', description: 'Intel High Definition Audio bus driver', aliases: ['hdaudio.sys', 'portcls.sys'], module: 'inputUsbAudioDrivers' },
	{ name: 'keyboard.drv', format: 'drv', era: 'win1x_3x', category: 'input_usb_audio', description: 'Windows 1.x-3.x keyboard driver', aliases: ['kbd.drv'], module: 'inputUsbAudioDrivers' },
	{ name: 'mouse.drv', format: 'drv', era: 'win1x_3x', category: 'input_usb_audio', description: 'Windows 1.x-3.x mouse driver', aliases: ['lmouse.drv'], module: 'inputUsbAudioDrivers' },
	{ name: 'sound.drv', format: 'drv', era: 'win1x_3x', category: 'input_usb_audio', description: 'Windows 1.x-3.x sound driver', aliases: ['mmsound.drv'], module: 'inputUsbAudioDrivers' },
	{ name: 'vkd.vxd', format: 'vxd', era: 'win9x', category: 'input_usb_audio', description: 'Windows 9x Virtual Keyboard Device', aliases: ['vmouse.vxd'], module: 'inputUsbAudioDrivers' },
];

export type LazyCatalogLoader = () => Promise<readonly DriverRegistration[] | DriverCatalogModule>;

const OPTIONAL_SIBLING_MODULES: readonly string[] = [
	'./storageFsDrivers',
	'./networkDrivers',
	'./displayGpuDrivers',
	'./inputUsbAudioDrivers',
];

export class WindowsDriverHost {
	private readonly registryByName = new Map<string, DriverRegistration>();
	private readonly registryByAlias = new Map<string, DriverRegistration>();
	private readonly loadedDrivers = new Map<string, DriverObject>();
	private readonly devicesByName = new Map<string, DeviceObject>();
	private readonly devicesById = new Map<number, DeviceObject>();
	private readonly symbolicLinks = new Map<string, string>();
	private readonly deviceNodes = new Map<string, DeviceNode>();
	private readonly poolAllocations = new Map<bigint, PoolAllocation>();
	private readonly lazyLoaders = new Map<string, LazyCatalogLoader>();
	private readonly loadedLazyModules = new Set<string>();

	private nextDeviceId = 1;
	private nextIrpId = 1;
	private nextPoolAddress = 0xfffff80010000000n;
	private nextDriverBase = 0xfffff80001000000n;
	private totalPoolAllocations = 0;
	private totalPoolFrees = 0;
	private rootDeviceNode: DeviceNode;

	constructor(options?: { autoRegisterCore?: boolean; registerOptionalSiblingLoaders?: boolean }) {
		this.rootDeviceNode = {
			instanceId: 'HTREE\\ROOT\\0',
			hardwareIds: ['ROOT\\SYSTEM'],
			compatibleIds: [],
			deviceDesc: 'Windows PnP Root Device Tree',
			serviceName: null,
			parent: null,
			children: [],
			pdo: null,
			fdo: null,
			lowerFilters: [],
			upperFilters: [],
			state: 'started',
			resources: [],
		};
		this.deviceNodes.set(this.rootDeviceNode.instanceId.toLowerCase(), this.rootDeviceNode);

		if (options?.autoRegisterCore !== false) {
			this.registerCatalog(createCoreHalPnpDrivers());
		}

		if (options?.registerOptionalSiblingLoaders !== false) {
			for (const modPath of OPTIONAL_SIBLING_MODULES) {
				this.registerLazyModuleLoader(modPath, async () => {
					const mod = (await import(modPath)) as Record<string, unknown>;
					return extractRegistrationsFromModule(mod);
				});
			}
		}
	}

	// ---- Registration & Discovery ----

	registerDriver(registration: DriverRegistration): void {
		const primaryKey = normalizeDriverKey(registration.name);
		this.registryByName.set(primaryKey, registration);
		this.registryByAlias.set(primaryKey, registration);

		const stem = stripDriverExtension(primaryKey);
		if (!this.registryByAlias.has(stem)) {
			this.registryByAlias.set(stem, registration);
		}

		if (registration.aliases) {
			for (const alias of registration.aliases) {
				const aliasKey = normalizeDriverKey(alias);
				this.registryByAlias.set(aliasKey, registration);
				const aliasStem = stripDriverExtension(aliasKey);
				if (!this.registryByAlias.has(aliasStem)) {
					this.registryByAlias.set(aliasStem, registration);
				}
			}
		}
	}

	registerCatalog(registrations: readonly DriverRegistration[]): void {
		for (const reg of registrations) {
			this.registerDriver(reg);
		}
	}

	registerLazyModuleLoader(moduleName: string, loader: LazyCatalogLoader): void {
		this.lazyLoaders.set(moduleName, loader);
	}

	resolveDriver(nameOrPath: string): DriverRegistration | undefined {
		const key = normalizeDriverKey(nameOrPath);
		return (
			this.registryByName.get(key) ??
			this.registryByAlias.get(key) ??
			this.registryByAlias.get(stripDriverExtension(key))
		);
	}

	getRegisteredDrivers(): DriverRegistration[] {
		return Array.from(this.registryByName.values());
	}

	getLoadedDrivers(): DriverObject[] {
		return Array.from(this.loadedDrivers.values());
	}

	getLoadedDriver(nameOrPath: string): DriverObject | undefined {
		const reg = this.resolveDriver(nameOrPath);
		if (!reg) return undefined;
		return this.loadedDrivers.get(normalizeDriverKey(reg.name));
	}

	// ---- Driver Loader ----

	loadDriver(nameOrPath: string): DriverObject {
		const reg = this.resolveDriver(nameOrPath);
		if (!reg) {
			throw new Error(`Driver not found: ${nameOrPath}`);
		}

		const key = normalizeDriverKey(reg.name);
		const existing = this.loadedDrivers.get(key);
		if (existing) {
			existing.referenceCount += 1;
			return existing;
		}

		const baseAddress = this.nextDriverBase;
		this.nextDriverBase += 0x00100000n;

		const driverObject: DriverObject = {
			name: reg.name,
			driverPath: `\\SystemRoot\\System32\\drivers\\${reg.name}`,
			format: reg.format,
			era: reg.era,
			category: reg.category,
			description: reg.description,
			baseAddress,
			loadedAtMs: Date.now(),
			referenceCount: 1,
			devices: [],
			majorFunction: {},
			exports: {},
		};

		this.loadedDrivers.set(key, driverObject);

		const status = reg.driverEntry(driverObject, this);
		if ((status >>> 0) >= 0x80000000) {
			this.loadedDrivers.delete(key);
			throw new Error(
				`DriverEntry failed for ${reg.name} with status 0x${(status >>> 0).toString(16)}`,
			);
		}

		return driverObject;
	}

	async loadOptionalCatalogs(): Promise<string[]> {
		const loaded: string[] = [];
		for (const [moduleName, loader] of this.lazyLoaders.entries()) {
			if (this.loadedLazyModules.has(moduleName)) continue;
			try {
				const result = await loader();
				const list: readonly DriverRegistration[] = Array.isArray(result)
					? result
					: ((result as DriverCatalogModule).drivers ?? (result as DriverCatalogModule).default ?? []);
				this.registerCatalog(list);
				this.loadedLazyModules.add(moduleName);
				loaded.push(moduleName);
			} catch {
				// Optional companion module is absent or not yet built; skip cleanly.
			}
		}
		return loaded;
	}

	async loadDriverAsync(nameOrPath: string): Promise<DriverObject> {
		if (!this.resolveDriver(nameOrPath)) {
			await this.loadOptionalCatalogs();
		}
		return this.loadDriver(nameOrPath);
	}

	unloadDriver(nameOrPath: string): number {
		const driver = this.getLoadedDriver(nameOrPath);
		if (!driver) return NtStatus.STATUS_OBJECT_NAME_NOT_FOUND;

		if (driver.referenceCount > 1) {
			driver.referenceCount -= 1;
			return NtStatus.STATUS_SUCCESS;
		}

		if (driver.driverUnload) {
			driver.driverUnload(driver, this);
		}

		for (const dev of [...driver.devices]) {
			this.IoDeleteDevice(dev);
		}

		this.loadedDrivers.delete(normalizeDriverKey(driver.name));
		return NtStatus.STATUS_SUCCESS;
	}

	// ---- NT I/O Manager ----

	IoCreateDevice(
		driverObject: DriverObject,
		deviceExtensionSize: number,
		deviceName: string | null,
		deviceType: number,
		deviceCharacteristics = 0,
		exclusive = false,
	): { status: number; deviceObject: DeviceObject | null } {
		const finalName =
			deviceName && deviceName.length > 0
				? deviceName
				: `\\Device\\Unnamed_${this.nextDeviceId}`;
		const key = normalizeNtObjectPath(finalName);

		if (this.devicesByName.has(key)) {
			return { status: NtStatus.STATUS_OBJECT_NAME_COLLISION, deviceObject: null };
		}

		const deviceObject: DeviceObject = {
			deviceId: this.nextDeviceId++,
			driverObject,
			deviceName: finalName,
			deviceType,
			characteristics: deviceCharacteristics,
			exclusive,
			flags: 0,
			stackSize: 1,
			attachedDevice: null,
			lowerDevice: null,
			deviceExtension: new Uint8Array(Math.max(0, deviceExtensionSize)),
			state: {},
		};

		this.devicesByName.set(key, deviceObject);
		this.devicesById.set(deviceObject.deviceId, deviceObject);
		driverObject.devices.push(deviceObject);

		return { status: NtStatus.STATUS_SUCCESS, deviceObject };
	}

	IoDeleteDevice(deviceObject: DeviceObject): number {
		const key = normalizeNtObjectPath(deviceObject.deviceName);
		if (!this.devicesById.has(deviceObject.deviceId)) {
			return NtStatus.STATUS_OBJECT_NAME_NOT_FOUND;
		}

		if (deviceObject.lowerDevice) {
			deviceObject.lowerDevice.attachedDevice = deviceObject.attachedDevice;
		}
		if (deviceObject.attachedDevice) {
			deviceObject.attachedDevice.lowerDevice = deviceObject.lowerDevice;
		}

		this.devicesByName.delete(key);
		this.devicesById.delete(deviceObject.deviceId);

		const idx = deviceObject.driverObject.devices.indexOf(deviceObject);
		if (idx >= 0) {
			deviceObject.driverObject.devices.splice(idx, 1);
		}

		for (const [linkKey, targetKey] of [...this.symbolicLinks.entries()]) {
			if (targetKey === key) {
				this.symbolicLinks.delete(linkKey);
			}
		}

		return NtStatus.STATUS_SUCCESS;
	}

	IoCreateSymbolicLink(symbolicLinkName: string, deviceName: string): number {
		const linkKey = normalizeNtObjectPath(symbolicLinkName);
		const targetKey = normalizeNtObjectPath(deviceName);
		this.symbolicLinks.set(linkKey, targetKey);
		return NtStatus.STATUS_SUCCESS;
	}

	IoDeleteSymbolicLink(symbolicLinkName: string): number {
		const linkKey = normalizeNtObjectPath(symbolicLinkName);
		if (!this.symbolicLinks.has(linkKey)) {
			return NtStatus.STATUS_OBJECT_NAME_NOT_FOUND;
		}
		this.symbolicLinks.delete(linkKey);
		return NtStatus.STATUS_SUCCESS;
	}

	IoGetDeviceObjectPointer(
		objectName: string,
		_desiredAccess = 0,
	): { status: number; deviceObject: DeviceObject | null } {
		let key = normalizeNtObjectPath(objectName);

		// Support DosDevices and \??\ aliases interchangeably.
		if (key.startsWith('\\??\\') && !this.symbolicLinks.has(key)) {
			const alt = '\\dosdevices\\' + key.slice(4);
			if (this.symbolicLinks.has(alt)) key = alt;
		} else if (key.startsWith('\\dosdevices\\') && !this.symbolicLinks.has(key)) {
			const alt = '\\??\\' + key.slice(12);
			if (this.symbolicLinks.has(alt)) key = alt;
		}

		let hops = 0;
		while (this.symbolicLinks.has(key) && hops < 8) {
			key = this.symbolicLinks.get(key)!;
			hops += 1;
		}

		let device = this.devicesByName.get(key) ?? null;
		if (!device) {
			return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND, deviceObject: null };
		}

		// Return top of the attached device stack, matching Windows IoGetAttachedDeviceReference.
		while (device.attachedDevice) {
			device = device.attachedDevice;
		}

		return { status: NtStatus.STATUS_SUCCESS, deviceObject: device };
	}

	IoAttachDeviceToDeviceStack(
		sourceDevice: DeviceObject,
		targetDevice: DeviceObject,
	): DeviceObject {
		let top = targetDevice;
		while (top.attachedDevice) {
			top = top.attachedDevice;
		}
		top.attachedDevice = sourceDevice;
		sourceDevice.lowerDevice = top;
		sourceDevice.stackSize = top.stackSize + 1;
		return top;
	}

	IoDetachDevice(targetDevice: DeviceObject): void {
		const upper = targetDevice.attachedDevice;
		if (!upper) return;
		targetDevice.attachedDevice = null;
		upper.lowerDevice = null;
	}

	IoAllocateIrp(stackSize: number): Irp {
		const count = Math.max(1, stackSize);
		const stack: IrpStackLocation[] = [];
		for (let i = 0; i < count; i++) {
			stack.push({
				majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
				minorFunction: 0,
				deviceObject: null,
				ioControlCode: 0,
				inputBufferLength: 0,
				outputBufferLength: 0,
				readLength: 0,
				writeLength: 0,
				byteOffset: 0n,
			});
		}

		return {
			irpId: this.nextIrpId++,
			majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
			minorFunction: 0,
			ioStatus: { status: NtStatus.STATUS_SUCCESS, information: 0 },
			ioControlCode: 0,
			inputBuffer: null,
			outputBuffer: null,
			systemBuffer: null,
			byteOffset: 0n,
			completed: false,
			cancelled: false,
			pendingReturned: false,
			stackCount: count,
			currentLocation: count - 1,
			stack,
			parameters: {},
		};
	}

	IoFreeIrp(irp: Irp): void {
		irp.stack.length = 0;
		irp.inputBuffer = null;
		irp.outputBuffer = null;
		irp.systemBuffer = null;
	}

	IoCallDriver(deviceObject: DeviceObject, irp: Irp): number {
		const slotIndex = Math.max(0, Math.min(irp.currentLocation, irp.stack.length - 1));
		const slot = irp.stack[slotIndex];
		if (slot) {
			slot.majorFunction = irp.majorFunction;
			slot.minorFunction = irp.minorFunction;
			slot.deviceObject = deviceObject;
			slot.ioControlCode = irp.ioControlCode;
			slot.inputBufferLength = irp.inputBuffer?.byteLength ?? 0;
			slot.outputBufferLength = irp.outputBuffer?.byteLength ?? 0;
			slot.byteOffset = irp.byteOffset;
		}

		const handler = deviceObject.driverObject.majorFunction[irp.majorFunction];
		if (!handler) {
			if (
				irp.majorFunction === IrpMajorFunction.IRP_MJ_CREATE ||
				irp.majorFunction === IrpMajorFunction.IRP_MJ_CLOSE ||
				irp.majorFunction === IrpMajorFunction.IRP_MJ_CLEANUP
			) {
				irp.ioStatus.status = NtStatus.STATUS_SUCCESS;
				irp.ioStatus.information = 0;
				this.IoCompleteRequest(irp, 0);
				return NtStatus.STATUS_SUCCESS;
			}
			irp.ioStatus.status = NtStatus.STATUS_NOT_IMPLEMENTED;
			irp.ioStatus.information = 0;
			this.IoCompleteRequest(irp, 0);
			return NtStatus.STATUS_NOT_IMPLEMENTED;
		}

		const status = handler(deviceObject, irp, this);
		if (!irp.completed && status !== NtStatus.STATUS_PENDING) {
			irp.ioStatus.status = status;
			this.IoCompleteRequest(irp, 0);
		}
		return status;
	}

	IoCompleteRequest(irp: Irp, _priorityBoost = 0): void {
		if (irp.completed) return;
		for (let i = irp.currentLocation; i < irp.stack.length; i++) {
			const slot = irp.stack[i];
			if (slot?.completionRoutine && slot.deviceObject) {
				slot.completionRoutine(slot.deviceObject, irp, slot.completionContext);
			}
		}
		irp.completed = true;
	}

	sendIoctl(
		devicePath: string,
		ioControlCode: number,
		inputBuffer: Uint8Array | null = null,
		outputLength = 4096,
	): { status: number; information: number; output: Uint8Array } {
		const lookup = this.IoGetDeviceObjectPointer(devicePath);
		if (!lookup.deviceObject) {
			return { status: lookup.status, information: 0, output: new Uint8Array(0) };
		}

		const irp = this.IoAllocateIrp(lookup.deviceObject.stackSize);
		irp.majorFunction = IrpMajorFunction.IRP_MJ_DEVICE_CONTROL;
		irp.ioControlCode = ioControlCode;
		irp.inputBuffer = inputBuffer;
		irp.outputBuffer = new Uint8Array(outputLength);
		irp.systemBuffer = irp.outputBuffer;

		const status = this.IoCallDriver(lookup.deviceObject, irp);
		const info = irp.ioStatus.information;
		const out = irp.outputBuffer ? irp.outputBuffer.slice(0, info) : new Uint8Array(0);
		return { status, information: info, output: out };
	}

	// ---- Kernel Pool Allocator ----

	ExAllocatePoolWithTag(
		poolType: PoolTypeCode,
		numberOfBytes: number,
		tag: string | number,
	): PoolAllocation {
		if (numberOfBytes < 0 || !Number.isFinite(numberOfBytes)) {
			throw new RangeError(`Invalid pool allocation size: ${numberOfBytes}`);
		}
		const aligned = Math.max(16, (numberOfBytes + 15) & ~15);
		const address = this.nextPoolAddress;
		this.nextPoolAddress += BigInt(aligned);

		const allocation: PoolAllocation = {
			address,
			size: numberOfBytes,
			poolType,
			tag: formatPoolTag(tag),
			buffer: new Uint8Array(numberOfBytes),
			freed: false,
		};

		this.poolAllocations.set(address, allocation);
		this.totalPoolAllocations += 1;
		return allocation;
	}

	ExFreePoolWithTag(addressOrAlloc: bigint | PoolAllocation, tag?: string | number): void {
		const address = typeof addressOrAlloc === 'bigint' ? addressOrAlloc : addressOrAlloc.address;
		const entry = this.poolAllocations.get(address);
		if (!entry || entry.freed) {
			throw new Error(`Invalid or double pool free at 0x${address.toString(16)}`);
		}
		if (tag !== undefined) {
			const expected = formatPoolTag(tag);
			if (entry.tag !== expected) {
				throw new Error(
					`Pool tag mismatch at 0x${address.toString(16)}: expected '${expected}', got '${entry.tag}'`,
				);
			}
		}
		entry.freed = true;
		this.poolAllocations.delete(address);
		this.totalPoolFrees += 1;
	}

	getPoolStats(): PoolStats {
		let activeBytes = 0;
		const byTag: Record<string, { count: number; bytes: number }> = {};

		for (const alloc of this.poolAllocations.values()) {
			activeBytes += alloc.size;
			const bucket = byTag[alloc.tag] ?? { count: 0, bytes: 0 };
			bucket.count += 1;
			bucket.bytes += alloc.size;
			byTag[alloc.tag] = bucket;
		}

		return {
			activeAllocations: this.poolAllocations.size,
			activeBytes,
			totalAllocations: this.totalPoolAllocations,
			totalFrees: this.totalPoolFrees,
			byTag,
		};
	}

	// ---- PnP Device Node Tree ----

	getRootDeviceNode(): DeviceNode {
		return this.rootDeviceNode;
	}

	createDeviceNode(params: {
		instanceId: string;
		hardwareIds: string[];
		compatibleIds?: string[];
		deviceDesc: string;
		serviceName?: string | null;
		parentInstanceId?: string;
		pdo?: DeviceObject | null;
		resources?: DeviceResourceDescriptor[];
	}): DeviceNode {
		const key = params.instanceId.toLowerCase();
		const existing = this.deviceNodes.get(key);
		if (existing) return existing;

		const parent = params.parentInstanceId
			? (this.deviceNodes.get(params.parentInstanceId.toLowerCase()) ?? this.rootDeviceNode)
			: this.rootDeviceNode;

		const node: DeviceNode = {
			instanceId: params.instanceId,
			hardwareIds: [...params.hardwareIds],
			compatibleIds: [...(params.compatibleIds ?? [])],
			deviceDesc: params.deviceDesc,
			serviceName: params.serviceName ?? null,
			parent,
			children: [],
			pdo: params.pdo ?? null,
			fdo: null,
			lowerFilters: [],
			upperFilters: [],
			state: 'enumerated',
			resources: [...(params.resources ?? [])],
		};

		parent.children.push(node);
		this.deviceNodes.set(key, node);
		return node;
	}

	getDeviceNode(instanceId: string): DeviceNode | undefined {
		return this.deviceNodes.get(instanceId.toLowerCase());
	}

	startDeviceNode(instanceId: string): DeviceNode | undefined {
		const node = this.deviceNodes.get(instanceId.toLowerCase());
		if (!node) return undefined;
		node.state = 'started';
		return node;
	}

	removeDeviceNode(instanceId: string): boolean {
		const key = instanceId.toLowerCase();
		const node = this.deviceNodes.get(key);
		if (!node || node === this.rootDeviceNode) return false;

		for (const child of [...node.children]) {
			this.removeDeviceNode(child.instanceId);
		}
		if (node.parent) {
			const idx = node.parent.children.indexOf(node);
			if (idx >= 0) node.parent.children.splice(idx, 1);
		}
		node.state = 'removed';
		this.deviceNodes.delete(key);
		return true;
	}

	enumerateDeviceTree(): DeviceNode[] {
		const result: DeviceNode[] = [];
		const walk = (node: DeviceNode): void => {
			result.push(node);
			for (const child of node.children) {
				walk(child);
			}
		};
		walk(this.rootDeviceNode);
		return result;
	}

	findDeviceNodesByService(serviceName: string): DeviceNode[] {
		const target = serviceName.toLowerCase();
		return Array.from(this.deviceNodes.values()).filter(
			(n) => n.serviceName?.toLowerCase() === target,
		);
	}

	getDevices(): DeviceObject[] {
		return Array.from(this.devicesById.values());
	}

	getSymbolicLinks(): Array<{ link: string; target: string }> {
		return Array.from(this.symbolicLinks.entries()).map(([link, target]) => ({
			link,
			target,
		}));
	}
}

function extractRegistrationsFromModule(mod: Record<string, unknown>): DriverRegistration[] {
	const found: DriverRegistration[] = [];
	const pushIfValid = (candidate: unknown): void => {
		if (!Array.isArray(candidate)) return;
		for (const item of candidate) {
			if (
				item &&
				typeof item === 'object' &&
				typeof (item as DriverRegistration).name === 'string' &&
				typeof (item as DriverRegistration).driverEntry === 'function'
			) {
				found.push(item as DriverRegistration);
			}
		}
	};

	for (const value of Object.values(mod)) {
		if (Array.isArray(value)) {
			pushIfValid(value);
		} else if (typeof value === 'function' && value.name.startsWith('create')) {
			try {
				pushIfValid((value as () => unknown)());
			} catch {
				// Ignore factories that require arguments.
			}
		}
	}
	return found;
}

export interface WindowsDriverInventory {
	readonly totalCount: number;
	readonly byEra: Record<WindowsEra, DriverInventoryEntry[]>;
	readonly byCategory: Record<DriverCategory, DriverInventoryEntry[]>;
	readonly drivers: readonly DriverInventoryEntry[];
}

export function getFullWindowsDriverInventory(
	host?: WindowsDriverHost,
): WindowsDriverInventory {
	const seen = new Map<string, DriverInventoryEntry>();

	for (const entry of CORE_HAL_PNP_DRIVER_MANIFEST) {
		seen.set(entry.name.toLowerCase(), entry);
	}
	for (const entry of COMPANION_DRIVER_INVENTORY) {
		if (!seen.has(entry.name.toLowerCase())) {
			seen.set(entry.name.toLowerCase(), entry);
		}
	}

	if (host) {
		for (const reg of host.getRegisteredDrivers()) {
			const key = reg.name.toLowerCase();
			if (!seen.has(key)) {
				seen.set(key, {
					name: reg.name,
					format: reg.format,
					era: reg.era,
					category: reg.category,
					description: reg.description,
					aliases: reg.aliases ?? [],
					module: 'registered',
				});
			}
		}
	}

	const drivers = Array.from(seen.values());

	const byEra: Record<WindowsEra, DriverInventoryEntry[]> = {
		win1x_3x: [],
		win9x: [],
		nt3_4: [],
		win2000_xp: [],
		vista_7: [],
		win8_10: [],
		win11: [],
		cross_era: [],
	};

	const byCategory: Record<DriverCategory, DriverInventoryEntry[]> = {
		hal_smp: [],
		acpi_pnp_bus: [],
		hyperv_paravirt: [],
		kmdf_security_system: [],
		storage_fs: [],
		network: [],
		display_gpu: [],
		input_usb_audio: [],
	};

	for (const drv of drivers) {
		byEra[drv.era].push(drv);
		byCategory[drv.category].push(drv);
	}

	return {
		totalCount: drivers.length,
		byEra,
		byCategory,
		drivers,
	};
}
