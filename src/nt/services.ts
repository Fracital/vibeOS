// Windows NT Service Control Manager (services.exe)
// base/system/services/. Manages service registration, dependency-ordered startup,
// state transitions, and Win32 SCM APIs.

import type { NtRegistry } from './registry';
import { RegValueType } from './types';

export type WindowsEra =
	| 'win31'
	| 'win95'
	| 'win98'
	| 'win2k'
	| 'winxp'
	| 'vista'
	| 'win7'
	| 'win8'
	| 'win10'
	| 'win11';

export const ServiceState = {
	SERVICE_STOPPED: 0x00000001,
	SERVICE_START_PENDING: 0x00000002,
	SERVICE_STOP_PENDING: 0x00000003,
	SERVICE_RUNNING: 0x00000004,
	SERVICE_CONTINUE_PENDING: 0x00000005,
	SERVICE_PAUSE_PENDING: 0x00000006,
	SERVICE_PAUSED: 0x00000007,
} as const;

export type ServiceStateCode = (typeof ServiceState)[keyof typeof ServiceState];

export const ServiceType = {
	SERVICE_KERNEL_DRIVER: 0x00000001,
	SERVICE_FILE_SYSTEM_DRIVER: 0x00000002,
	SERVICE_WIN32_OWN_PROCESS: 0x00000010,
	SERVICE_WIN32_SHARE_PROCESS: 0x00000020,
	SERVICE_WIN32: 0x00000030,
	SERVICE_INTERACTIVE_PROCESS: 0x00000100,
} as const;

export type ServiceTypeCode = number;

export const ServiceStartType = {
	SERVICE_BOOT_START: 0x00000000,
	SERVICE_SYSTEM_START: 0x00000001,
	SERVICE_AUTO_START: 0x00000002,
	SERVICE_DEMAND_START: 0x00000003,
	SERVICE_DISABLED: 0x00000004,
} as const;

export type ServiceStartTypeCode = (typeof ServiceStartType)[keyof typeof ServiceStartType];

export const ServiceErrorControl = {
	SERVICE_ERROR_IGNORE: 0x00000000,
	SERVICE_ERROR_NORMAL: 0x00000001,
	SERVICE_ERROR_SEVERE: 0x00000002,
	SERVICE_ERROR_CRITICAL: 0x00000003,
} as const;

export type ServiceErrorControlCode = (typeof ServiceErrorControl)[keyof typeof ServiceErrorControl];

export const ServiceControl = {
	SERVICE_CONTROL_STOP: 0x00000001,
	SERVICE_CONTROL_PAUSE: 0x00000002,
	SERVICE_CONTROL_CONTINUE: 0x00000003,
	SERVICE_CONTROL_INTERROGATE: 0x00000004,
	SERVICE_CONTROL_SHUTDOWN: 0x00000005,
} as const;

export type ServiceControlCode = (typeof ServiceControl)[keyof typeof ServiceControl];

export const ServiceAccept = {
	SERVICE_ACCEPT_STOP: 0x00000001,
	SERVICE_ACCEPT_PAUSE_CONTINUE: 0x00000002,
	SERVICE_ACCEPT_SHUTDOWN: 0x00000004,
} as const;

export const ScmAccess = {
	SC_MANAGER_CONNECT: 0x0001,
	SC_MANAGER_CREATE_SERVICE: 0x0002,
	SC_MANAGER_ENUMERATE_SERVICE: 0x0004,
	SC_MANAGER_LOCK: 0x0008,
	SC_MANAGER_QUERY_LOCK_STATUS: 0x0010,
	SC_MANAGER_ALL_ACCESS: 0x000f003f,
} as const;

export const ServiceAccess = {
	SERVICE_QUERY_CONFIG: 0x0001,
	SERVICE_CHANGE_CONFIG: 0x0002,
	SERVICE_QUERY_STATUS: 0x0004,
	SERVICE_ENUMERATE_DEPENDENTS: 0x0008,
	SERVICE_START: 0x0010,
	SERVICE_STOP: 0x0020,
	SERVICE_PAUSE_CONTINUE: 0x0040,
	SERVICE_INTERROGATE: 0x0080,
	SERVICE_USER_DEFINED_CONTROL: 0x0100,
	DELETE: 0x00010000,
	SERVICE_ALL_ACCESS: 0x000f01ff,
} as const;

export const ScmError = {
	ERROR_SUCCESS: 0,
	ERROR_ACCESS_DENIED: 5,
	ERROR_INVALID_HANDLE: 6,
	ERROR_INVALID_PARAMETER: 87,
	ERROR_DEPENDENT_SERVICES_RUNNING: 1051,
	ERROR_INVALID_SERVICE_CONTROL: 1052,
	ERROR_SERVICE_ALREADY_RUNNING: 1056,
	ERROR_SERVICE_DISABLED: 1058,
	ERROR_CIRCULAR_DEPENDENCY: 1059,
	ERROR_SERVICE_DOES_NOT_EXIST: 1060,
	ERROR_SERVICE_CANNOT_ACCEPT_CTRL: 1061,
	ERROR_SERVICE_NOT_ACTIVE: 1062,
	ERROR_SERVICE_DEPENDENCY_FAIL: 1068,
	ERROR_SERVICE_MARKED_FOR_DELETE: 1072,
	ERROR_SERVICE_EXISTS: 1073,
} as const;

export type ScmErrorCode = (typeof ScmError)[keyof typeof ScmError];

export type ScHandle = number;

// Authentic NT HKLM\SYSTEM\CurrentControlSet\Control\ServiceGroupOrder\List.
export const SERVICE_GROUP_ORDER: readonly string[] = [
	'System Reserved',
	'Boot Bus Extender',
	'System Bus Extender',
	'SCSI miniport',
	'Primary Disk',
	'File System',
	'Event Log',
	'COM Infrastructure',
	'UIGroup',
	'LocalValidation',
	'PlugPlay',
	'PNP_TDI',
	'TDI',
	'NetBIOSGroup',
	'ShellSvcGroup',
	'SchedulerGroup',
	'NetworkProvider',
	'AudioGroup',
	'RemoteValidation',
	'NetDDEGroup',
	'Parallel arbitrator',
	'Extended Base',
	'Network',
	'Security',
];

export interface ServiceConfig {
	serviceName: string;
	displayName: string;
	description?: string;
	serviceType: ServiceTypeCode;
	startType: ServiceStartTypeCode;
	errorControl: ServiceErrorControlCode;
	binaryPathName: string;
	loadOrderGroup?: string;
	dependencies?: string[];
	serviceStartName?: string;
	svchostGroup?: string;
	serviceDll?: string;
	controlsAccepted?: number;
}

export interface ServiceStatusProcess {
	serviceType: ServiceTypeCode;
	currentState: ServiceStateCode;
	controlsAccepted: number;
	win32ExitCode: number;
	serviceSpecificExitCode: number;
	checkPoint: number;
	waitHint: number;
	processId: number;
	serviceFlags: number;
}

export interface EnumServiceStatusProcess {
	serviceName: string;
	displayName: string;
	serviceStatusProcess: ServiceStatusProcess;
}

export interface ServiceRecord {
	config: ServiceConfig;
	status: ServiceStatusProcess;
	markedForDelete: boolean;
	startArgs: string[];
	startedAt: number | null;
	stoppedAt: number | null;
	stateHistory: ServiceStateCode[];
}

export interface ScmResult<T> {
	ok: boolean;
	error: ScmErrorCode;
	value?: T;
}

export interface ScmEnumFilter {
	serviceType?: number;
	serviceState?: 'active' | 'inactive' | 'all';
	groupName?: string;
}

export interface ScmServiceWave {
	wave: number;
	services: string[];
	startedAtMs: number;
	durationMs: number;
}

export interface ScmBootMetrics {
	mode: 'sequential' | 'parallel-waves';
	startedAtMs: number;
	completedAtMs: number;
	totalDurationMs: number;
	waveCount: number;
	maxConcurrency: number;
	waves: ScmServiceWave[];
}

export interface ScmBootReport {
	era: WindowsEra;
	order: string[];
	started: string[];
	failed: Array<{ serviceName: string; error: ScmErrorCode }>;
	skipped: string[];
	waves?: string[][];
	bootMetrics?: ScmBootMetrics;
}

export interface ScmServiceHostBridge {
	onServiceStarting?(record: ServiceRecord, args: string[]): number | void;
	onServiceStarted?(record: ServiceRecord): void;
	onServiceStopping?(record: ServiceRecord): void;
	onServiceStopped?(record: ServiceRecord): void;
	onServicePaused?(record: ServiceRecord): void;
	onServiceContinued?(record: ServiceRecord): void;
}

export interface ServiceControlManagerOptions {
	era?: WindowsEra | string;
	scmPid?: number;
	lsassPid?: number;
	hostBridge?: ScmServiceHostBridge;
	pidAllocator?: () => number;
}

interface ScmHandleEntry {
	kind: 'scm' | 'service';
	desiredAccess: number;
	serviceKey?: string;
}

export function normalizeWindowsEra(era?: string): WindowsEra {
	const raw = (era ?? 'win10').trim().toLowerCase();
	if (raw === 'win31' || raw === '3.1' || raw === 'windows31') return 'win31';
	if (raw === 'win95' || raw === '95' || raw === 'windows95') return 'win95';
	if (raw === 'win98' || raw === '98' || raw === 'windows98') return 'win98';
	if (raw === 'win2k' || raw === '2000' || raw === 'win2000' || raw === 'nt5') return 'win2k';
	if (raw === 'winxp' || raw === 'xp' || raw === 'windowsxp') return 'winxp';
	if (raw === 'vista' || raw === 'winvista') return 'vista';
	if (raw === 'win7' || raw === '7' || raw === 'windows7') return 'win7';
	if (raw === 'win8' || raw === '8' || raw === 'win81') return 'win8';
	if (raw === 'win10' || raw === '10' || raw === 'windows10') return 'win10';
	if (raw === 'win11' || raw === '11' || raw === 'windows11') return 'win11';
	return 'win10';
}

const ERA_RANK: Record<WindowsEra, number> = {
	win31: 1,
	win95: 2,
	win98: 3,
	win2k: 4,
	winxp: 5,
	vista: 6,
	win7: 7,
	win8: 8,
	win10: 9,
	win11: 10,
};

function eraAtLeast(era: WindowsEra, minEra: WindowsEra): boolean {
	return ERA_RANK[era] >= ERA_RANK[minEra];
}

export function getDefaultServicesForEra(eraInput?: WindowsEra | string): ServiceConfig[] {
	const era = normalizeWindowsEra(eraInput);
	const sysRoot = era === 'win2k' ? 'C:\\WINNT' : 'C:\\Windows';
	const svchost = `${sysRoot}\\System32\\svchost.exe`;
	const hasDcomLaunch = eraAtLeast(era, 'winxp');
	const isVistaPlus = eraAtLeast(era, 'vista');
	const services: ServiceConfig[] = [];

	if (hasDcomLaunch) {
		services.push({
			serviceName: 'DcomLaunch',
			displayName: 'DCOM Server Process Launcher',
			description: 'Launches COM and DCOM servers in response to object activation requests.',
			serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
			startType: ServiceStartType.SERVICE_AUTO_START,
			errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
			binaryPathName: `${svchost} -k DcomLaunch`,
			loadOrderGroup: 'COM Infrastructure',
			dependencies: [],
			serviceStartName: 'LocalSystem',
			svchostGroup: 'DcomLaunch',
			serviceDll: `${sysRoot}\\System32\\rpcss.dll`,
			controlsAccepted: ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
		});
	}

	services.push({
		serviceName: 'PlugPlay',
		displayName: 'Plug and Play',
		description: 'Enables a computer to recognize and adapt to hardware changes.',
		serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
		startType: ServiceStartType.SERVICE_AUTO_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: isVistaPlus ? `${svchost} -k DcomLaunch` : `${sysRoot}\\System32\\services.exe`,
		loadOrderGroup: 'PlugPlay',
		dependencies: [],
		serviceStartName: 'LocalSystem',
		svchostGroup: isVistaPlus ? 'DcomLaunch' : undefined,
		serviceDll: isVistaPlus ? `${sysRoot}\\System32\\umpnpmgr.dll` : undefined,
		controlsAccepted: ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
	});

	services.push({
		serviceName: 'RpcSs',
		displayName: 'Remote Procedure Call (RPC)',
		description: 'Provides the endpoint mapper and COM Service Control Manager.',
		serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
		startType: ServiceStartType.SERVICE_AUTO_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: `${svchost} -k NetworkService`,
		loadOrderGroup: 'COM Infrastructure',
		dependencies: hasDcomLaunch ? ['DcomLaunch'] : [],
		serviceStartName: 'NT AUTHORITY\\NetworkService',
		svchostGroup: 'NetworkService',
		serviceDll: `${sysRoot}\\System32\\rpcss.dll`,
		controlsAccepted: ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
	});

	services.push({
		serviceName: 'EventLog',
		displayName: 'Windows Event Log',
		description: 'Manages events and event logs for the local computer.',
		serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
		startType: ServiceStartType.SERVICE_AUTO_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: isVistaPlus ? `${svchost} -k LocalService` : `${sysRoot}\\System32\\services.exe`,
		loadOrderGroup: 'Event Log',
		dependencies: [],
		serviceStartName: isVistaPlus ? 'NT AUTHORITY\\LocalService' : 'LocalSystem',
		svchostGroup: isVistaPlus ? 'LocalService' : undefined,
		serviceDll: isVistaPlus ? `${sysRoot}\\System32\\wevtsvc.dll` : undefined,
		controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
	});

	services.push({
		serviceName: 'SamSs',
		displayName: 'Security Accounts Manager',
		description: 'Stores security information for local user accounts.',
		serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
		startType: ServiceStartType.SERVICE_AUTO_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: `${sysRoot}\\System32\\lsass.exe`,
		loadOrderGroup: 'LocalValidation',
		dependencies: ['RpcSs'],
		serviceStartName: 'LocalSystem',
		controlsAccepted: ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
	});

	services.push({
		serviceName: 'Dhcp',
		displayName: 'DHCP Client',
		description: 'Registers and updates IP addresses and DNS records for this computer.',
		serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
		startType: ServiceStartType.SERVICE_AUTO_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: `${svchost} -k LocalService`,
		loadOrderGroup: 'TDI',
		dependencies: ['EventLog'],
		serviceStartName: 'NT AUTHORITY\\LocalService',
		svchostGroup: 'LocalService',
		serviceDll: `${sysRoot}\\System32\\dhcpcore.dll`,
		controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
	});

	services.push({
		serviceName: 'Dnscache',
		displayName: 'DNS Client',
		description: 'Caches Domain Name System names and registers the computer name.',
		serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
		startType: ServiceStartType.SERVICE_AUTO_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: `${svchost} -k NetworkService`,
		loadOrderGroup: 'TDI',
		dependencies: ['Dhcp'],
		serviceStartName: 'NT AUTHORITY\\NetworkService',
		svchostGroup: 'NetworkService',
		serviceDll: `${sysRoot}\\System32\\dnsrslvr.dll`,
		controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
	});

	services.push({
		serviceName: 'LanmanWorkstation',
		displayName: 'Workstation',
		description: 'Creates and maintains client network connections to remote servers using SMB.',
		serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
		startType: ServiceStartType.SERVICE_AUTO_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: `${svchost} -k NetworkService`,
		loadOrderGroup: 'NetworkProvider',
		dependencies: ['RpcSs'],
		serviceStartName: 'NT AUTHORITY\\NetworkService',
		svchostGroup: 'NetworkService',
		serviceDll: `${sysRoot}\\System32\\wkssvc.dll`,
		controlsAccepted:
			ServiceAccept.SERVICE_ACCEPT_STOP |
			ServiceAccept.SERVICE_ACCEPT_PAUSE_CONTINUE |
			ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
	});

	if (eraAtLeast(era, 'winxp')) {
		services.push({
			serviceName: 'CryptSvc',
			displayName: 'Cryptographic Services',
			description: 'Provides catalog database, protected root, and key services.',
			serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
			startType: ServiceStartType.SERVICE_AUTO_START,
			errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
			binaryPathName: `${svchost} -k NetworkService`,
			loadOrderGroup: 'NetworkProvider',
			dependencies: ['RpcSs'],
			serviceStartName: 'NT AUTHORITY\\NetworkService',
			svchostGroup: 'NetworkService',
			serviceDll: `${sysRoot}\\System32\\cryptsvc.dll`,
			controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
		});

		services.push({
			serviceName: 'Themes',
			displayName: 'Themes',
			description: 'Provides user experience theme management.',
			serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
			startType: ServiceStartType.SERVICE_AUTO_START,
			errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
			binaryPathName: `${svchost} -k netsvcs`,
			loadOrderGroup: 'UIGroup',
			dependencies: ['RpcSs'],
			serviceStartName: 'LocalSystem',
			svchostGroup: 'netsvcs',
			serviceDll: `${sysRoot}\\System32\\themeservice.dll`,
			controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
		});

		services.push({
			serviceName: 'AudioSrv',
			displayName: 'Windows Audio',
			description: 'Manages audio for Windows-based programs.',
			serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
			startType: ServiceStartType.SERVICE_AUTO_START,
			errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
			binaryPathName: `${svchost} -k LocalService`,
			loadOrderGroup: 'AudioGroup',
			dependencies: ['RpcSs', 'PlugPlay'],
			serviceStartName: 'NT AUTHORITY\\LocalService',
			svchostGroup: 'LocalService',
			serviceDll: `${sysRoot}\\System32\\audiosrv.dll`,
			controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
		});
	}

	services.push({
		serviceName: 'W32Time',
		displayName: 'Windows Time',
		description: 'Maintains date and time synchronization on all clients and servers.',
		serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
		startType: isVistaPlus ? ServiceStartType.SERVICE_DEMAND_START : ServiceStartType.SERVICE_AUTO_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: `${svchost} -k LocalService`,
		loadOrderGroup: 'Network',
		dependencies: ['EventLog'],
		serviceStartName: 'NT AUTHORITY\\LocalService',
		svchostGroup: 'LocalService',
		serviceDll: `${sysRoot}\\System32\\w32time.dll`,
		controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
	});

	services.push({
		serviceName: 'Schedule',
		displayName: 'Task Scheduler',
		description: 'Enables a user to configure and schedule automated tasks on this computer.',
		serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
		startType: ServiceStartType.SERVICE_AUTO_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: `${svchost} -k netsvcs`,
		loadOrderGroup: 'SchedulerGroup',
		dependencies: ['RpcSs'],
		serviceStartName: 'LocalSystem',
		svchostGroup: 'netsvcs',
		serviceDll: `${sysRoot}\\System32\\schedsvc.dll`,
		controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
	});

	services.push({
		serviceName: 'TermService',
		displayName: 'Remote Desktop Services',
		description: 'Allows users to connect interactively to a remote computer.',
		serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
		startType: ServiceStartType.SERVICE_DEMAND_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: `${svchost} -k NetworkService`,
		loadOrderGroup: 'RemoteValidation',
		dependencies: ['RpcSs'],
		serviceStartName: 'NT AUTHORITY\\NetworkService',
		svchostGroup: 'NetworkService',
		serviceDll: `${sysRoot}\\System32\\termsrv.dll`,
		controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
	});

	if (isVistaPlus) {
		services.push({
			serviceName: 'Appinfo',
			displayName: 'Application Information',
			description: 'Facilitates the running of interactive applications with additional administrative privileges.',
			serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
			startType: ServiceStartType.SERVICE_DEMAND_START,
			errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
			binaryPathName: `${svchost} -k netsvcs`,
			loadOrderGroup: 'Extended Base',
			dependencies: ['RpcSs'],
			serviceStartName: 'LocalSystem',
			svchostGroup: 'netsvcs',
			serviceDll: `${sysRoot}\\System32\\appinfo.dll`,
			controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
		});

		services.push({
			serviceName: 'SysMain',
			displayName: 'Superfetch',
			description: 'Maintains and improves system performance over time.',
			serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
			startType: ServiceStartType.SERVICE_AUTO_START,
			errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
			binaryPathName: `${svchost} -k LocalSystemNetworkRestricted`,
			loadOrderGroup: 'Extended Base',
			dependencies: ['RpcSs'],
			serviceStartName: 'LocalSystem',
			svchostGroup: 'LocalSystemNetworkRestricted',
			serviceDll: `${sysRoot}\\System32\\sysmain.dll`,
			controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
		});
	}

	// UxSms (Desktop Window Manager Session Manager) exists on Vista and Windows 7.
	if (era === 'vista' || era === 'win7') {
		services.push({
			serviceName: 'UxSms',
			displayName: 'Desktop Window Manager Session Manager',
			description: 'Provides Desktop Window Manager startup and maintenance services.',
			serviceType: ServiceType.SERVICE_WIN32_SHARE_PROCESS,
			startType: ServiceStartType.SERVICE_AUTO_START,
			errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
			binaryPathName: `${svchost} -k LocalSystemNetworkRestricted`,
			loadOrderGroup: 'UIGroup',
			dependencies: ['Themes'],
			serviceStartName: 'LocalSystem',
			svchostGroup: 'LocalSystemNetworkRestricted',
			serviceDll: `${sysRoot}\\System32\\uxsms.dll`,
			controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
		});
	}

	return services;
}

export class ServiceControlManager {
	readonly era: WindowsEra;
	readonly scmPid: number;
	readonly lsassPid: number;
	readonly groupOrder: string[];
	private readonly services = new Map<string, ServiceRecord>();
	private readonly handles = new Map<ScHandle, ScmHandleEntry>();
	private nextHandle: ScHandle = 0x100;
	private nextOwnPid = 2400;
	private hostBridge: ScmServiceHostBridge | null;
	private readonly pidAllocator: () => number;

	constructor(options: ServiceControlManagerOptions = {}) {
		this.era = normalizeWindowsEra(options.era);
		this.scmPid = options.scmPid ?? 488;
		this.lsassPid = options.lsassPid ?? 504;
		this.groupOrder = [...SERVICE_GROUP_ORDER];
		this.hostBridge = options.hostBridge ?? null;
		this.pidAllocator =
			options.pidAllocator ??
			(() => {
				const pid = this.nextOwnPid;
				this.nextOwnPid += 4;
				return pid;
			});
		this.seedEraServices();
	}

	setHostBridge(bridge: ScmServiceHostBridge | null): void {
		this.hostBridge = bridge;
	}

	private seedEraServices(): void {
		for (const cfg of getDefaultServicesForEra(this.era)) {
			this.registerInternal(cfg);
		}
	}

	private registerInternal(cfg: ServiceConfig): ServiceRecord {
		const key = cfg.serviceName.toLowerCase();
		const normalized: ServiceConfig = {
			...cfg,
			dependencies: cfg.dependencies ? [...cfg.dependencies] : [],
			controlsAccepted:
				cfg.controlsAccepted ??
				(ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN),
		};
		const rec: ServiceRecord = {
			config: normalized,
			status: {
				serviceType: normalized.serviceType,
				currentState: ServiceState.SERVICE_STOPPED,
				controlsAccepted: 0,
				win32ExitCode: ScmError.ERROR_SUCCESS,
				serviceSpecificExitCode: 0,
				checkPoint: 0,
				waitHint: 0,
				processId: 0,
				serviceFlags: 0,
			},
			markedForDelete: false,
			startArgs: [],
			startedAt: null,
			stoppedAt: null,
			stateHistory: [ServiceState.SERVICE_STOPPED],
		};
		this.services.set(key, rec);
		return rec;
	}

	private allocHandle(entry: ScmHandleEntry): ScHandle {
		const h = this.nextHandle;
		this.nextHandle += 4;
		this.handles.set(h, entry);
		return h;
	}

	private getScmHandle(handle: ScHandle): ScmHandleEntry | null {
		const entry = this.handles.get(handle);
		if (!entry || entry.kind !== 'scm') return null;
		return entry;
	}

	private getServiceHandle(handle: ScHandle): { entry: ScmHandleEntry; record: ServiceRecord } | null {
		const entry = this.handles.get(handle);
		if (!entry || entry.kind !== 'service' || !entry.serviceKey) return null;
		const record = this.services.get(entry.serviceKey);
		if (!record) return null;
		return { entry, record };
	}

	private transitionState(record: ServiceRecord, nextState: ServiceStateCode): void {
		record.status.currentState = nextState;
		record.stateHistory.push(nextState);
	}

	private groupOrderIndex(group?: string): number {
		if (!group) return this.groupOrder.length;
		const lower = group.toLowerCase();
		const idx = this.groupOrder.findIndex((g) => g.toLowerCase() === lower);
		return idx === -1 ? this.groupOrder.length : idx;
	}

	openSCManager(
		_machineName: string | null = null,
		_databaseName: string | null = null,
		desiredAccess: number = ScmAccess.SC_MANAGER_ALL_ACCESS,
	): ScmResult<ScHandle> {
		const handle = this.allocHandle({ kind: 'scm', desiredAccess });
		return { ok: true, error: ScmError.ERROR_SUCCESS, value: handle };
	}

	openService(
		scmHandle: ScHandle,
		serviceName: string,
		desiredAccess: number = ServiceAccess.SERVICE_ALL_ACCESS,
	): ScmResult<ScHandle> {
		if (!this.getScmHandle(scmHandle)) {
			return { ok: false, error: ScmError.ERROR_INVALID_HANDLE };
		}
		const key = serviceName.trim().toLowerCase();
		const rec = this.services.get(key);
		if (!rec) {
			return { ok: false, error: ScmError.ERROR_SERVICE_DOES_NOT_EXIST };
		}
		const handle = this.allocHandle({ kind: 'service', desiredAccess, serviceKey: key });
		return { ok: true, error: ScmError.ERROR_SUCCESS, value: handle };
	}

	closeServiceHandle(handle: ScHandle): boolean {
		const entry = this.handles.get(handle);
		if (!entry) return false;
		this.handles.delete(handle);
		if (entry.kind === 'service' && entry.serviceKey) {
			this.purgeIfDeleted(entry.serviceKey);
		}
		return true;
	}

	private hasOpenHandlesForService(serviceKey: string): boolean {
		for (const entry of this.handles.values()) {
			if (entry.kind === 'service' && entry.serviceKey === serviceKey) return true;
		}
		return false;
	}

	private purgeIfDeleted(serviceKey: string): void {
		const rec = this.services.get(serviceKey);
		if (!rec || !rec.markedForDelete) return;
		if (rec.status.currentState !== ServiceState.SERVICE_STOPPED) return;
		if (this.hasOpenHandlesForService(serviceKey)) return;
		this.services.delete(serviceKey);
	}

	createService(scmHandle: ScHandle, config: ServiceConfig): ScmResult<ScHandle> {
		const scm = this.getScmHandle(scmHandle);
		if (!scm) return { ok: false, error: ScmError.ERROR_INVALID_HANDLE };
		if ((scm.desiredAccess & ScmAccess.SC_MANAGER_CREATE_SERVICE) === 0) {
			return { ok: false, error: ScmError.ERROR_ACCESS_DENIED };
		}
		const name = config.serviceName.trim();
		if (!name || !config.binaryPathName.trim()) {
			return { ok: false, error: ScmError.ERROR_INVALID_PARAMETER };
		}
		const key = name.toLowerCase();
		const existing = this.services.get(key);
		if (existing) {
			return {
				ok: false,
				error: existing.markedForDelete
					? ScmError.ERROR_SERVICE_MARKED_FOR_DELETE
					: ScmError.ERROR_SERVICE_EXISTS,
			};
		}
		this.registerInternal({ ...config, serviceName: name });
		const handle = this.allocHandle({
			kind: 'service',
			desiredAccess: ServiceAccess.SERVICE_ALL_ACCESS,
			serviceKey: key,
		});
		return { ok: true, error: ScmError.ERROR_SUCCESS, value: handle };
	}

	deleteService(serviceHandle: ScHandle): ScmResult<void> {
		const resolved = this.getServiceHandle(serviceHandle);
		if (!resolved) return { ok: false, error: ScmError.ERROR_INVALID_HANDLE };
		if ((resolved.entry.desiredAccess & ServiceAccess.DELETE) === 0) {
			return { ok: false, error: ScmError.ERROR_ACCESS_DENIED };
		}
		if (resolved.record.markedForDelete) {
			return { ok: false, error: ScmError.ERROR_SERVICE_MARKED_FOR_DELETE };
		}
		resolved.record.markedForDelete = true;
		return { ok: true, error: ScmError.ERROR_SUCCESS };
	}

	private resolveProcessId(record: ServiceRecord, args: string[]): number {
		const bridgedPid = this.hostBridge?.onServiceStarting?.(record, args);
		if (typeof bridgedPid === 'number' && bridgedPid > 0) return bridgedPid;
		const binLower = record.config.binaryPathName.toLowerCase();
		if (binLower.endsWith('lsass.exe')) return this.lsassPid;
		if (binLower.endsWith('services.exe')) return this.scmPid;
		return this.pidAllocator();
	}

	private startServiceInternal(
		record: ServiceRecord,
		args: string[],
		visiting: Set<string>,
	): ScmResult<ServiceStatusProcess> {
		const key = record.config.serviceName.toLowerCase();
		if (record.markedForDelete) {
			return { ok: false, error: ScmError.ERROR_SERVICE_MARKED_FOR_DELETE };
		}
		if (record.config.startType === ServiceStartType.SERVICE_DISABLED) {
			return { ok: false, error: ScmError.ERROR_SERVICE_DISABLED };
		}
		if (
			record.status.currentState === ServiceState.SERVICE_RUNNING ||
			record.status.currentState === ServiceState.SERVICE_START_PENDING
		) {
			return { ok: false, error: ScmError.ERROR_SERVICE_ALREADY_RUNNING };
		}
		if (visiting.has(key)) {
			return { ok: false, error: ScmError.ERROR_CIRCULAR_DEPENDENCY };
		}

		visiting.add(key);
		for (const depName of record.config.dependencies ?? []) {
			const dep = this.services.get(depName.toLowerCase());
			if (!dep) {
				visiting.delete(key);
				return { ok: false, error: ScmError.ERROR_SERVICE_DEPENDENCY_FAIL };
			}
			if (dep.status.currentState !== ServiceState.SERVICE_RUNNING) {
				const depRes = this.startServiceInternal(dep, [], visiting);
				if (!depRes.ok) {
					visiting.delete(key);
					return {
						ok: false,
						error:
							depRes.error === ScmError.ERROR_CIRCULAR_DEPENDENCY
								? ScmError.ERROR_CIRCULAR_DEPENDENCY
								: ScmError.ERROR_SERVICE_DEPENDENCY_FAIL,
					};
				}
			}
		}
		visiting.delete(key);

		this.transitionState(record, ServiceState.SERVICE_START_PENDING);
		record.status.checkPoint = 1;
		record.status.waitHint = 1500;
		record.startArgs = [...args];
		record.status.processId = this.resolveProcessId(record, args);

		this.transitionState(record, ServiceState.SERVICE_RUNNING);
		record.status.checkPoint = 0;
		record.status.waitHint = 0;
		record.status.controlsAccepted =
			record.config.controlsAccepted ??
			(ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN);
		record.status.win32ExitCode = ScmError.ERROR_SUCCESS;
		record.startedAt = Date.now();
		record.stoppedAt = null;
		this.hostBridge?.onServiceStarted?.(record);

		return { ok: true, error: ScmError.ERROR_SUCCESS, value: { ...record.status } };
	}

	startService(serviceHandle: ScHandle, args: string[] = []): ScmResult<ServiceStatusProcess> {
		const resolved = this.getServiceHandle(serviceHandle);
		if (!resolved) return { ok: false, error: ScmError.ERROR_INVALID_HANDLE };
		if ((resolved.entry.desiredAccess & ServiceAccess.SERVICE_START) === 0) {
			return { ok: false, error: ScmError.ERROR_ACCESS_DENIED };
		}
		return this.startServiceInternal(resolved.record, args, new Set());
	}

	private findRunningDependents(serviceName: string): ServiceRecord[] {
		const target = serviceName.toLowerCase();
		const dependents: ServiceRecord[] = [];
		for (const rec of this.services.values()) {
			if (
				rec.status.currentState === ServiceState.SERVICE_RUNNING ||
				rec.status.currentState === ServiceState.SERVICE_PAUSED
			) {
				const deps = rec.config.dependencies ?? [];
				if (deps.some((d) => d.toLowerCase() === target)) {
					dependents.push(rec);
				}
			}
		}
		return dependents;
	}

	controlService(
		serviceHandle: ScHandle,
		controlCode: ServiceControlCode,
	): ScmResult<ServiceStatusProcess> {
		const resolved = this.getServiceHandle(serviceHandle);
		if (!resolved) return { ok: false, error: ScmError.ERROR_INVALID_HANDLE };
		const { entry, record } = resolved;

		if (controlCode === ServiceControl.SERVICE_CONTROL_INTERROGATE) {
			if ((entry.desiredAccess & ServiceAccess.SERVICE_INTERROGATE) === 0) {
				return { ok: false, error: ScmError.ERROR_ACCESS_DENIED };
			}
			if (record.status.currentState === ServiceState.SERVICE_STOPPED) {
				return { ok: false, error: ScmError.ERROR_SERVICE_NOT_ACTIVE };
			}
			return { ok: true, error: ScmError.ERROR_SUCCESS, value: { ...record.status } };
		}

		if (
			controlCode === ServiceControl.SERVICE_CONTROL_STOP ||
			controlCode === ServiceControl.SERVICE_CONTROL_SHUTDOWN
		) {
			if ((entry.desiredAccess & ServiceAccess.SERVICE_STOP) === 0) {
				return { ok: false, error: ScmError.ERROR_ACCESS_DENIED };
			}
			if (record.status.currentState === ServiceState.SERVICE_STOPPED) {
				return { ok: false, error: ScmError.ERROR_SERVICE_NOT_ACTIVE };
			}
			if (
				controlCode === ServiceControl.SERVICE_CONTROL_STOP &&
				(record.status.controlsAccepted & ServiceAccept.SERVICE_ACCEPT_STOP) === 0
			) {
				return { ok: false, error: ScmError.ERROR_SERVICE_CANNOT_ACCEPT_CTRL };
			}
			if (
				controlCode === ServiceControl.SERVICE_CONTROL_STOP &&
				this.findRunningDependents(record.config.serviceName).length > 0
			) {
				return { ok: false, error: ScmError.ERROR_DEPENDENT_SERVICES_RUNNING };
			}
			this.transitionState(record, ServiceState.SERVICE_STOP_PENDING);
			this.hostBridge?.onServiceStopping?.(record);
			this.transitionState(record, ServiceState.SERVICE_STOPPED);
			record.status.controlsAccepted = 0;
			record.status.processId = 0;
			record.stoppedAt = Date.now();
			this.hostBridge?.onServiceStopped?.(record);
			return { ok: true, error: ScmError.ERROR_SUCCESS, value: { ...record.status } };
		}

		if (controlCode === ServiceControl.SERVICE_CONTROL_PAUSE) {
			if ((entry.desiredAccess & ServiceAccess.SERVICE_PAUSE_CONTINUE) === 0) {
				return { ok: false, error: ScmError.ERROR_ACCESS_DENIED };
			}
			if (record.status.currentState !== ServiceState.SERVICE_RUNNING) {
				return { ok: false, error: ScmError.ERROR_SERVICE_NOT_ACTIVE };
			}
			if ((record.status.controlsAccepted & ServiceAccept.SERVICE_ACCEPT_PAUSE_CONTINUE) === 0) {
				return { ok: false, error: ScmError.ERROR_SERVICE_CANNOT_ACCEPT_CTRL };
			}
			this.transitionState(record, ServiceState.SERVICE_PAUSE_PENDING);
			this.transitionState(record, ServiceState.SERVICE_PAUSED);
			this.hostBridge?.onServicePaused?.(record);
			return { ok: true, error: ScmError.ERROR_SUCCESS, value: { ...record.status } };
		}

		if (controlCode === ServiceControl.SERVICE_CONTROL_CONTINUE) {
			if ((entry.desiredAccess & ServiceAccess.SERVICE_PAUSE_CONTINUE) === 0) {
				return { ok: false, error: ScmError.ERROR_ACCESS_DENIED };
			}
			if (record.status.currentState !== ServiceState.SERVICE_PAUSED) {
				return { ok: false, error: ScmError.ERROR_SERVICE_CANNOT_ACCEPT_CTRL };
			}
			this.transitionState(record, ServiceState.SERVICE_CONTINUE_PENDING);
			this.transitionState(record, ServiceState.SERVICE_RUNNING);
			this.hostBridge?.onServiceContinued?.(record);
			return { ok: true, error: ScmError.ERROR_SUCCESS, value: { ...record.status } };
		}

		return { ok: false, error: ScmError.ERROR_INVALID_SERVICE_CONTROL };
	}

	queryServiceStatusEx(serviceHandle: ScHandle): ScmResult<ServiceStatusProcess> {
		const resolved = this.getServiceHandle(serviceHandle);
		if (!resolved) return { ok: false, error: ScmError.ERROR_INVALID_HANDLE };
		if ((resolved.entry.desiredAccess & ServiceAccess.SERVICE_QUERY_STATUS) === 0) {
			return { ok: false, error: ScmError.ERROR_ACCESS_DENIED };
		}
		return { ok: true, error: ScmError.ERROR_SUCCESS, value: { ...resolved.record.status } };
	}

	enumServicesStatusEx(
		scmHandle: ScHandle,
		filter: ScmEnumFilter = {},
	): ScmResult<EnumServiceStatusProcess[]> {
		const scm = this.getScmHandle(scmHandle);
		if (!scm) return { ok: false, error: ScmError.ERROR_INVALID_HANDLE };
		if ((scm.desiredAccess & ScmAccess.SC_MANAGER_ENUMERATE_SERVICE) === 0) {
			return { ok: false, error: ScmError.ERROR_ACCESS_DENIED };
		}
		const stateFilter = filter.serviceState ?? 'all';
		const typeMask = filter.serviceType ?? ServiceType.SERVICE_WIN32;
		const groupFilter = filter.groupName?.toLowerCase();
		const out: EnumServiceStatusProcess[] = [];

		for (const rec of this.services.values()) {
			if ((rec.config.serviceType & typeMask) === 0) continue;
			const isActive = rec.status.currentState !== ServiceState.SERVICE_STOPPED;
			if (stateFilter === 'active' && !isActive) continue;
			if (stateFilter === 'inactive' && isActive) continue;
			if (groupFilter && (rec.config.loadOrderGroup ?? '').toLowerCase() !== groupFilter) continue;
			out.push({
				serviceName: rec.config.serviceName,
				displayName: rec.config.displayName,
				serviceStatusProcess: { ...rec.status },
			});
		}

		out.sort((a, b) => a.serviceName.localeCompare(b.serviceName));
		return { ok: true, error: ScmError.ERROR_SUCCESS, value: out };
	}

	getServiceRecord(serviceName: string): ServiceRecord | null {
		return this.services.get(serviceName.toLowerCase()) ?? null;
	}

	listServiceRecords(): ServiceRecord[] {
		return [...this.services.values()];
	}

	// Computes startup order respecting ServiceGroupOrder and explicit dependencies.
	computeAutoStartOrder(): string[] {
		const autoServices = [...this.services.values()].filter(
			(rec) => !rec.markedForDelete && rec.config.startType === ServiceStartType.SERVICE_AUTO_START,
		);
		autoServices.sort((a, b) => {
			const ga = this.groupOrderIndex(a.config.loadOrderGroup);
			const gb = this.groupOrderIndex(b.config.loadOrderGroup);
			if (ga !== gb) return ga - gb;
			return a.config.serviceName.localeCompare(b.config.serviceName);
		});

		const order: string[] = [];
		const visited = new Set<string>();
		const stack = new Set<string>();

		const visit = (rec: ServiceRecord): void => {
			const key = rec.config.serviceName.toLowerCase();
			if (visited.has(key) || stack.has(key)) return;
			stack.add(key);
			for (const depName of rec.config.dependencies ?? []) {
				const dep = this.services.get(depName.toLowerCase());
				if (dep && !dep.markedForDelete && dep.config.startType !== ServiceStartType.SERVICE_DISABLED) {
					visit(dep);
				}
			}
			stack.delete(key);
			visited.add(key);
			order.push(rec.config.serviceName);
		};

		for (const rec of autoServices) {
			visit(rec);
		}
		return order;
	}

	// Groups auto-start services (and their non-disabled transitive dependencies) into
	// topological dependency waves so every service in the same wave can start concurrently.
	computeAutoStartWaves(): string[][] {
		const included = new Map<string, ServiceRecord>();
		const collect = (rec: ServiceRecord): void => {
			const key = rec.config.serviceName.toLowerCase();
			if (included.has(key)) return;
			included.set(key, rec);
			for (const depName of rec.config.dependencies ?? []) {
				const dep = this.services.get(depName.toLowerCase());
				if (dep && !dep.markedForDelete && dep.config.startType !== ServiceStartType.SERVICE_DISABLED) {
					collect(dep);
				}
			}
		};
		for (const rec of this.services.values()) {
			if (!rec.markedForDelete && rec.config.startType === ServiceStartType.SERVICE_AUTO_START) {
				collect(rec);
			}
		}

		const inDegree = new Map<string, number>();
		const dependents = new Map<string, string[]>();
		for (const [key] of included) {
			inDegree.set(key, 0);
			dependents.set(key, []);
		}
		for (const [key, rec] of included) {
			for (const depName of rec.config.dependencies ?? []) {
				const depKey = depName.toLowerCase();
				if (included.has(depKey) && depKey !== key) {
					inDegree.set(key, (inDegree.get(key) ?? 0) + 1);
					dependents.get(depKey)!.push(key);
				}
			}
		}

		const sortByGroupAndName = (keys: string[]): string[] =>
			keys.sort((ka, kb) => {
				const a = included.get(ka)!;
				const b = included.get(kb)!;
				const ga = this.groupOrderIndex(a.config.loadOrderGroup);
				const gb = this.groupOrderIndex(b.config.loadOrderGroup);
				if (ga !== gb) return ga - gb;
				return a.config.serviceName.localeCompare(b.config.serviceName);
			});

		const waves: string[][] = [];
		let ready = sortByGroupAndName(
			[...inDegree.entries()].filter(([, deg]) => deg === 0).map(([key]) => key),
		);
		const placed = new Set<string>();

		while (ready.length > 0) {
			waves.push(ready.map((key) => included.get(key)!.config.serviceName));
			const nextReady: string[] = [];
			for (const key of ready) {
				placed.add(key);
				for (const depOf of dependents.get(key) ?? []) {
					const rem = (inDegree.get(depOf) ?? 1) - 1;
					inDegree.set(depOf, rem);
					if (rem === 0) nextReady.push(depOf);
				}
			}
			ready = sortByGroupAndName(nextReady);
		}

		const remaining = sortByGroupAndName(
			[...included.keys()].filter((key) => !placed.has(key)),
		);
		if (remaining.length > 0) {
			waves.push(remaining.map((key) => included.get(key)!.config.serviceName));
		}
		return waves;
	}

	private async startServiceWaveMemberAsync(
		record: ServiceRecord,
		asyncStarter?: (record: ServiceRecord) => Promise<void> | void,
	): Promise<ScmResult<ServiceStatusProcess>> {
		if (!asyncStarter) {
			return this.startServiceInternal(record, [], new Set());
		}
		if (record.markedForDelete) {
			return { ok: false, error: ScmError.ERROR_SERVICE_MARKED_FOR_DELETE };
		}
		if (record.config.startType === ServiceStartType.SERVICE_DISABLED) {
			return { ok: false, error: ScmError.ERROR_SERVICE_DISABLED };
		}
		if (
			record.status.currentState === ServiceState.SERVICE_RUNNING ||
			record.status.currentState === ServiceState.SERVICE_START_PENDING
		) {
			return { ok: false, error: ScmError.ERROR_SERVICE_ALREADY_RUNNING };
		}
		for (const depName of record.config.dependencies ?? []) {
			const dep = this.services.get(depName.toLowerCase());
			if (!dep || dep.status.currentState !== ServiceState.SERVICE_RUNNING) {
				return { ok: false, error: ScmError.ERROR_SERVICE_DEPENDENCY_FAIL };
			}
		}

		this.transitionState(record, ServiceState.SERVICE_START_PENDING);
		record.status.checkPoint = 1;
		record.status.waitHint = 1500;
		record.startArgs = [];
		record.status.processId = this.resolveProcessId(record, []);

		await asyncStarter(record);

		this.transitionState(record, ServiceState.SERVICE_RUNNING);
		record.status.checkPoint = 0;
		record.status.waitHint = 0;
		record.status.controlsAccepted =
			record.config.controlsAccepted ??
			(ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN);
		record.status.win32ExitCode = ScmError.ERROR_SUCCESS;
		record.startedAt = Date.now();
		record.stoppedAt = null;
		this.hostBridge?.onServiceStarted?.(record);

		return { ok: true, error: ScmError.ERROR_SUCCESS, value: { ...record.status } };
	}

	// Boots all auto-start services in parallel topological dependency waves via Promise.all
	// and records per-wave timing metrics.
	async bootAutoStartServicesParallel(
		asyncStarter?: (record: ServiceRecord) => Promise<void> | void,
	): Promise<ScmBootReport> {
		const startedAtMs = performance.now();
		const wavePlan = this.computeAutoStartWaves();
		const order = wavePlan.flat();
		const started: string[] = [];
		const failed: Array<{ serviceName: string; error: ScmErrorCode }> = [];
		const skipped: string[] = [];
		const waveMetrics: ScmServiceWave[] = [];

		for (let i = 0; i < wavePlan.length; i++) {
			const wave = wavePlan[i];
			const waveStart = performance.now();
			const results = await Promise.all(
				wave.map(async (name) => {
					const rec = this.services.get(name.toLowerCase());
					if (!rec) return { kind: 'missing' as const, name };
					if (rec.status.currentState === ServiceState.SERVICE_RUNNING) {
						return { kind: 'skipped' as const, name: rec.config.serviceName };
					}
					const res = await this.startServiceWaveMemberAsync(rec, asyncStarter);
					return res.ok
						? { kind: 'started' as const, name: rec.config.serviceName }
						: { kind: 'failed' as const, name: rec.config.serviceName, error: res.error };
				}),
			);
			const waveDuration = performance.now() - waveStart;
			waveMetrics.push({
				wave: i,
				services: [...wave],
				startedAtMs: waveStart,
				durationMs: waveDuration,
			});
			for (const r of results) {
				if (r.kind === 'started') started.push(r.name);
				else if (r.kind === 'skipped') skipped.push(r.name);
				else if (r.kind === 'failed') failed.push({ serviceName: r.name, error: r.error });
			}
		}

		for (const rec of this.services.values()) {
			if (
				rec.config.startType === ServiceStartType.SERVICE_DEMAND_START ||
				rec.config.startType === ServiceStartType.SERVICE_DISABLED
			) {
				if (!order.includes(rec.config.serviceName)) {
					skipped.push(rec.config.serviceName);
				}
			}
		}

		const completedAtMs = performance.now();
		const maxConcurrency = wavePlan.reduce((max, w) => Math.max(max, w.length), 0);
		return {
			era: this.era,
			order,
			started,
			failed,
			skipped,
			waves: wavePlan,
			bootMetrics: {
				mode: 'parallel-waves',
				startedAtMs,
				completedAtMs,
				totalDurationMs: completedAtMs - startedAtMs,
				waveCount: wavePlan.length,
				maxConcurrency,
				waves: waveMetrics,
			},
		};
	}

	bootAutoStartServices(): ScmBootReport {
		const startedAtMs = performance.now();
		const order = this.computeAutoStartOrder();
		const waves = this.computeAutoStartWaves();
		const started: string[] = [];
		const failed: Array<{ serviceName: string; error: ScmErrorCode }> = [];
		const skipped: string[] = [];

		for (const name of order) {
			const rec = this.services.get(name.toLowerCase());
			if (!rec) continue;
			if (rec.status.currentState === ServiceState.SERVICE_RUNNING) {
				skipped.push(rec.config.serviceName);
				continue;
			}
			const res = this.startServiceInternal(rec, [], new Set());
			if (res.ok) {
				started.push(rec.config.serviceName);
			} else {
				failed.push({ serviceName: rec.config.serviceName, error: res.error });
			}
		}

		for (const rec of this.services.values()) {
			if (
				rec.config.startType === ServiceStartType.SERVICE_DEMAND_START ||
				rec.config.startType === ServiceStartType.SERVICE_DISABLED
			) {
				if (!order.includes(rec.config.serviceName)) {
					skipped.push(rec.config.serviceName);
				}
			}
		}

		const completedAtMs = performance.now();
		return {
			era: this.era,
			order,
			started,
			failed,
			skipped,
			waves,
			bootMetrics: {
				mode: 'sequential',
				startedAtMs,
				completedAtMs,
				totalDurationMs: completedAtMs - startedAtMs,
				waveCount: waves.length,
				maxConcurrency: 1,
				waves: [
					{
						wave: 0,
						services: [...order],
						startedAtMs,
						durationMs: completedAtMs - startedAtMs,
					},
				],
			},
		};
	}

	syncToRegistry(registry: NtRegistry): void {
		registry.setValue(
			'HKLM\\SYSTEM\\CurrentControlSet\\Control\\ServiceGroupOrder',
			'List',
			{ type: RegValueType.REG_MULTI_SZ, data: [...this.groupOrder] },
		);

		for (const rec of this.services.values()) {
			const baseKey = `HKLM\\SYSTEM\\CurrentControlSet\\Services\\${rec.config.serviceName}`;
			registry.setValue(baseKey, 'DisplayName', {
				type: RegValueType.REG_SZ,
				data: rec.config.displayName,
			});
			registry.setValue(baseKey, 'ImagePath', {
				type: RegValueType.REG_EXPAND_SZ,
				data: rec.config.binaryPathName,
			});
			registry.setValue(baseKey, 'Type', {
				type: RegValueType.REG_DWORD,
				data: rec.config.serviceType,
			});
			registry.setValue(baseKey, 'Start', {
				type: RegValueType.REG_DWORD,
				data: rec.config.startType,
			});
			registry.setValue(baseKey, 'ErrorControl', {
				type: RegValueType.REG_DWORD,
				data: rec.config.errorControl,
			});
			if (rec.config.loadOrderGroup) {
				registry.setValue(baseKey, 'Group', {
					type: RegValueType.REG_SZ,
					data: rec.config.loadOrderGroup,
				});
			}
			if (rec.config.serviceStartName) {
				registry.setValue(baseKey, 'ObjectName', {
					type: RegValueType.REG_SZ,
					data: rec.config.serviceStartName,
				});
			}
			if (rec.config.dependencies && rec.config.dependencies.length > 0) {
				registry.setValue(baseKey, 'DependOnService', {
					type: RegValueType.REG_MULTI_SZ,
					data: [...rec.config.dependencies],
				});
			}
			if (rec.config.serviceDll) {
				registry.setValue(`${baseKey}\\Parameters`, 'ServiceDll', {
					type: RegValueType.REG_EXPAND_SZ,
					data: rec.config.serviceDll,
				});
			}
		}
	}
}
