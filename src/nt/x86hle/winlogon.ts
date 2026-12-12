// Winlogon session subsystem, Window Station / Desktop
// manager, and era-authentic Lock / Logon / SAS overlay controller.
//
// Modeled on base/system/winlogon/ (winlogon.c, sas.c, wlx.c) and win32ss/user/ntuser/winsta.c:
// - Manages WinSta0 and its Winlogon, Default, and Screen-saver desktops.
// - Drives the Winlogon state machine (INITIALIZING -> LOGGED_OFF -> LOGGING_ON ->
//   LOGGED_ON -> LOCKED -> LOGGING_OFF -> SHUTTING_DOWN).
// - Implements WLX GINA entrypoints (WlxInitialize, WlxDisplaySASNotice,
//   WlxLoggedOutSAS, WlxActivateUserShell, WlxLoggedOnSAS, WlxDisplayLockedNotice,
//   WlxWkstaLockedSAS, WlxLogoff, WlxShutdown).
// - Supports a zero-lag instant auto-logon path into WinSta0\Default as well as
//   an optional pure HTML/CSS era-authentic interactive overlay.

import {
	prefetchShellImportsAndFonts,
	type ShellPrefetchResult,
} from './importPrefetch';

// ============================================================================
// Win32 Winlogon and Window Station Constants
// ============================================================================

export const WLX_SAS_TYPE_TIMEOUT = 0;
export const WLX_SAS_TYPE_CTRL_ALT_DEL = 1;
export const WLX_SAS_TYPE_SCRNSVR_TIMEOUT = 2;
export const WLX_SAS_TYPE_SCRNSVR_ACTIVITY = 3;
export const WLX_SAS_TYPE_USER_LOGOFF = 4;
export const WLX_SAS_TYPE_SC_INSERT = 5;
export const WLX_SAS_TYPE_SC_REMOVE = 6;
export const WLX_SAS_TYPE_AUTHENTICATED = 7;

export const WLX_SAS_ACTION_LOGON = 1;
export const WLX_SAS_ACTION_NONE = 2;
export const WLX_SAS_ACTION_LOCK_WKSTA = 3;
export const WLX_SAS_ACTION_LOGOFF = 4;
export const WLX_SAS_ACTION_SHUTDOWN = 5;
export const WLX_SAS_ACTION_PWD_CHANGED = 6;
export const WLX_SAS_ACTION_TASKLIST = 7;
export const WLX_SAS_ACTION_UNLOCK_WKSTA = 8;
export const WLX_SAS_ACTION_FORCE_LOGOFF = 9;
export const WLX_SAS_ACTION_SHUTDOWN_POWER_OFF = 10;
export const WLX_SAS_ACTION_SHUTDOWN_REBOOT = 11;
export const WLX_SAS_ACTION_SHUTDOWN_SLEEP = 12;

export const EWX_LOGOFF = 0x0000_0000;
export const EWX_SHUTDOWN = 0x0000_0001;
export const EWX_REBOOT = 0x0000_0002;
export const EWX_FORCE = 0x0000_0004;
export const EWX_POWEROFF = 0x0000_0008;
export const EWX_FORCEIFHUNG = 0x0000_0010;

// GetUserObjectInformation / SetUserObjectInformation indices
export const UOI_FLAGS = 1;
export const UOI_NAME = 2;
export const UOI_TYPE = 3;
export const UOI_USER_SID = 4;
export const UOI_HEAPSIZE = 5;
export const UOI_IO = 6;

// WTS connect states
export const WTS_ACTIVE = 0;
export const WTS_CONNECTED = 1;
export const WTS_CONNECT_QUERY = 2;
export const WTS_SHADOW = 3;
export const WTS_DISCONNECTED = 4;
export const WTS_IDLE = 5;
export const WTS_LISTEN = 6;
export const WTS_RESET = 7;
export const WTS_DOWN = 8;
export const WTS_INIT = 9;

// WTS session lock notifications (WM_WTSSESSION_CHANGE)
export const WTS_SESSION_LOGON = 0x5;
export const WTS_SESSION_LOGOFF = 0x6;
export const WTS_SESSION_LOCK = 0x7;
export const WTS_SESSION_UNLOCK = 0x8;

export const WINSTA_ALL_ACCESS = 0x000f_037f;
export const DESKTOP_ALL_ACCESS = 0x000f_01ff;

// ============================================================================
// Core Types
// ============================================================================

export type WinlogonSessionState =
	| 'INITIALIZING'
	| 'LOGGED_OFF'
	| 'LOGGING_ON'
	| 'LOGGED_ON'
	| 'LOCKED'
	| 'LOGGING_OFF'
	| 'SHUTTING_DOWN';

export type WinlogonEra =
	| 'win31'
	| 'win95'
	| 'win98'
	| 'winme'
	| 'winnt4'
	| 'win2k'
	| 'winxp'
	| 'win7'
	| 'win81'
	| 'win10'
	| 'win11';

export const WINLOGON_ERAS: readonly WinlogonEra[] = [
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
];

export type WinlogonLogonStyle =
	| 'win31-classic'
	| 'win9x-network'
	| 'nt-gina'
	| 'xp-welcome'
	| 'aero-7'
	| 'metro-81'
	| 'fluent-10'
	| 'mica-11';

export interface WinlogonEraProfile {
	era: WinlogonEra;
	displayName: string;
	systemRoot: string;
	userinitChain: readonly string[];
	shellExecutable: string;
	shellPath: string;
	logonStyle: WinlogonLogonStyle;
	sasBannerTitle: string;
	sasPromptText: string;
	accentColor: string;
	backgroundCss: string;
	supportsCtrlAltDelNotice: boolean;
	defaultUser: string;
	defaultDomain: string;
}

export type WinlogonSasOption = 'lock' | 'taskmgr' | 'logoff' | 'shutdown' | 'restart' | 'cancel';

export interface WinlogonCredentials {
	username?: string;
	domain?: string;
	password?: string;
}

export interface WinlogonUserSession {
	sessionId: number;
	username: string;
	domain: string;
	sid: string;
	tokenHandle: number;
	profileDir: string;
	logonTimeMs: number;
	environment: Record<string, string>;
	launchedChain: string[];
}

export interface WinStationRecord {
	handle: number;
	name: string;
	flags: number;
	desiredAccess: number;
	interactive: boolean;
	refCount: number;
	builtIn: boolean;
	desktopHandles: Set<number>;
	activeDesktopHandle: number;
}

export interface DesktopRecord {
	handle: number;
	stationHandle: number;
	name: string;
	flags: number;
	desiredAccess: number;
	heapSizeKb: number;
	refCount: number;
	builtIn: boolean;
}

export interface WinUserObjectInfo {
	kind: 'WindowStation' | 'Desktop';
	handle: number;
	name: string;
	typeName: 'WindowStation' | 'Desktop';
	flags: number;
	heapSizeKb: number;
	isInputOutput: boolean;
	sid: string;
}

export interface WinlogonInitOptions {
	autoLogon?: boolean;
	username?: string;
	domain?: string;
	password?: string;
}

export interface WinlogonInitResult {
	state: WinlogonSessionState;
	stationHandle: number;
	winlogonDesktopHandle: number;
	defaultDesktopHandle: number;
	screenSaverDesktopHandle: number;
	activeDesktopName: string;
	session: WinlogonUserSession | null;
	bootDurationMs: number;
}

export interface WinlogonBootPhaseMetric {
	phase: string;
	startedAtMs: number;
	durationMs: number;
	overlapped?: boolean;
}

export interface WinlogonParallelPrefetchOptions {
	resolve: (assetName: string) => Promise<Uint8Array | null>;
	have?: (lowerBase: string) => boolean;
	exeBytes?: Uint8Array;
	maxDlls?: number;
}

export interface WinlogonParallelInitOptions extends WinlogonInitOptions {
	prefetch?: WinlogonParallelPrefetchOptions;
	onSessionInit?: () => Promise<void> | void;
}

export interface WinlogonParallelInitResult extends WinlogonInitResult {
	prefetchResult: ShellPrefetchResult | null;
	bootMetrics: WinlogonBootMetrics;
}

export interface WinlogonBootMetrics {
	era: WinlogonEra;
	displayName: string;
	startedAtMs: number;
	completedAtMs: number;
	bootDurationMs: number;
	state: WinlogonSessionState;
	stationName: string;
	activeDesktopName: string;
	shellExecutable: string;
	shellPath: string;
	launchedChain: readonly string[];
	sessionId: number;
	username: string;
	domain: string;
	phases?: WinlogonBootPhaseMetric[];
	prefetchDurationMs?: number;
	overlappedPrefetch?: boolean;
	prefetchedAssets?: number;
}

export interface WinlogonShellLaunchResult {
	launched: readonly string[];
	shellExecutable: string;
	shellPath: string;
	desktopName: string;
}

export interface WlxSasActionResult {
	action: number;
	state: WinlogonSessionState;
	activeDesktopName: string;
	session: WinlogonUserSession | null;
	availableOptions?: readonly WinlogonSasOption[];
}

export interface WinlogonSnapshot {
	state: WinlogonSessionState;
	era: WinlogonEra;
	sessionId: number;
	stationName: string;
	activeDesktopName: string;
	sasDialogOpen: boolean;
	session: WinlogonUserSession | null;
	lastTransitionMs: number;
}

export interface WinlogonCallbacks {
	onStateChange?: (state: WinlogonSessionState, previous: WinlogonSessionState, snapshot: WinlogonSnapshot) => void;
	onDesktopSwitch?: (desktop: DesktopRecord, previous: DesktopRecord | null) => void;
	onLaunchProcess?: (executable: string, fullPath: string, session: WinlogonUserSession) => void;
	onActivateShell?: (result: WinlogonShellLaunchResult, session: WinlogonUserSession) => void;
	onOpenTaskManager?: (session: WinlogonUserSession | null) => void;
	onLock?: (session: WinlogonUserSession | null) => void;
	onUnlock?: (session: WinlogonUserSession | null) => void;
	onLogoff?: (previousSession: WinlogonUserSession | null) => void;
	onShutdown?: (shutdownAction: number, previousSession: WinlogonUserSession | null) => void;
}

export interface WinlogonControllerOptions {
	era?: WinlogonEra;
	sessionId?: number;
	username?: string;
	domain?: string;
	computerName?: string;
	windowStationManager?: WindowStationManager;
	callbacks?: WinlogonCallbacks;
}

// ============================================================================
// Era Profiles
// ============================================================================

const ERA_PROFILES: Record<WinlogonEra, WinlogonEraProfile> = {
	win31: {
		era: 'win31',
		displayName: 'Windows 3.1',
		systemRoot: 'C:\\WINDOWS',
		userinitChain: ['progman.exe'],
		shellExecutable: 'progman.exe',
		shellPath: 'C:\\WINDOWS\\progman.exe',
		logonStyle: 'win31-classic',
		sasBannerTitle: 'Microsoft Windows 3.1',
		sasPromptText: 'Enter your user name to start Program Manager.',
		accentColor: '#000080',
		backgroundCss: '#008080',
		supportsCtrlAltDelNotice: false,
		defaultUser: 'User',
		defaultDomain: 'WORKGROUP',
	},
	win95: {
		era: 'win95',
		displayName: 'Windows 95',
		systemRoot: 'C:\\WINDOWS',
		userinitChain: ['explorer.exe'],
		shellExecutable: 'explorer.exe',
		shellPath: 'C:\\WINDOWS\\explorer.exe',
		logonStyle: 'win9x-network',
		sasBannerTitle: 'Welcome to Windows 95',
		sasPromptText: 'Type a user name and password to log on to Windows.',
		accentColor: '#000080',
		backgroundCss: '#008080',
		supportsCtrlAltDelNotice: false,
		defaultUser: 'User',
		defaultDomain: 'WORKGROUP',
	},
	win98: {
		era: 'win98',
		displayName: 'Windows 98',
		systemRoot: 'C:\\WINDOWS',
		userinitChain: ['explorer.exe'],
		shellExecutable: 'explorer.exe',
		shellPath: 'C:\\WINDOWS\\explorer.exe',
		logonStyle: 'win9x-network',
		sasBannerTitle: 'Enter Windows Password',
		sasPromptText: 'Type your user name and password to log on to Windows 98.',
		accentColor: '#000080',
		backgroundCss: '#008080',
		supportsCtrlAltDelNotice: false,
		defaultUser: 'User',
		defaultDomain: 'WORKGROUP',
	},
	winme: {
		era: 'winme',
		displayName: 'Windows Me',
		systemRoot: 'C:\\WINDOWS',
		userinitChain: ['explorer.exe'],
		shellExecutable: 'explorer.exe',
		shellPath: 'C:\\WINDOWS\\explorer.exe',
		logonStyle: 'win9x-network',
		sasBannerTitle: 'Enter Windows Password',
		sasPromptText: 'Type your user name and password to log on to Windows Millennium Edition.',
		accentColor: '#0a246a',
		backgroundCss: '#008080',
		supportsCtrlAltDelNotice: false,
		defaultUser: 'User',
		defaultDomain: 'WORKGROUP',
	},
	winnt4: {
		era: 'winnt4',
		displayName: 'Windows NT 4.0',
		systemRoot: 'C:\\WINNT',
		userinitChain: ['userinit.exe', 'explorer.exe'],
		shellExecutable: 'explorer.exe',
		shellPath: 'C:\\WINNT\\explorer.exe',
		logonStyle: 'nt-gina',
		sasBannerTitle: 'Windows NT Logon',
		sasPromptText: 'Press Ctrl+Alt+Del to log on.',
		accentColor: '#000080',
		backgroundCss: '#004e98',
		supportsCtrlAltDelNotice: true,
		defaultUser: 'Administrator',
		defaultDomain: 'VIBEOS-NT4',
	},
	win2k: {
		era: 'win2k',
		displayName: 'Windows 2000',
		systemRoot: 'C:\\WINNT',
		userinitChain: ['userinit.exe', 'explorer.exe'],
		shellExecutable: 'explorer.exe',
		shellPath: 'C:\\WINNT\\explorer.exe',
		logonStyle: 'nt-gina',
		sasBannerTitle: 'Log On to Windows',
		sasPromptText: 'Press Ctrl+Alt+Delete to begin.',
		accentColor: '#0a246a',
		backgroundCss: '#3a6ea5',
		supportsCtrlAltDelNotice: true,
		defaultUser: 'Administrator',
		defaultDomain: 'VIBEOS-2K',
	},
	winxp: {
		era: 'winxp',
		displayName: 'Windows XP',
		systemRoot: 'C:\\WINDOWS',
		userinitChain: ['userinit.exe', 'explorer.exe'],
		shellExecutable: 'explorer.exe',
		shellPath: 'C:\\WINDOWS\\explorer.exe',
		logonStyle: 'xp-welcome',
		sasBannerTitle: 'Welcome',
		sasPromptText: 'To begin, click your user name.',
		accentColor: '#00309c',
		backgroundCss: 'linear-gradient(180deg, #00309c 0%, #00309c 12%, #5a7edc 12.5%, #5a7edc 87.5%, #00309c 88%, #00309c 100%)',
		supportsCtrlAltDelNotice: false,
		defaultUser: 'User',
		defaultDomain: 'VIBEOS-XP',
	},
	win7: {
		era: 'win7',
		displayName: 'Windows 7',
		systemRoot: 'C:\\Windows',
		userinitChain: ['userinit.exe', 'explorer.exe'],
		shellExecutable: 'explorer.exe',
		shellPath: 'C:\\Windows\\explorer.exe',
		logonStyle: 'aero-7',
		sasBannerTitle: 'Windows 7',
		sasPromptText: 'Click your user account to sign in.',
		accentColor: '#1b5e91',
		backgroundCss: 'radial-gradient(circle at 30% 25%, #3ea6db 0%, #1b5e91 55%, #0c2e52 100%)',
		supportsCtrlAltDelNotice: false,
		defaultUser: 'User',
		defaultDomain: 'VIBEOS-7',
	},
	win81: {
		era: 'win81',
		displayName: 'Windows 8.1',
		systemRoot: 'C:\\Windows',
		userinitChain: ['userinit.exe', 'explorer.exe'],
		shellExecutable: 'explorer.exe',
		shellPath: 'C:\\Windows\\explorer.exe',
		logonStyle: 'metro-81',
		sasBannerTitle: 'Windows 8.1',
		sasPromptText: 'Sign in to your account.',
		accentColor: '#005a9e',
		backgroundCss: '#005a9e',
		supportsCtrlAltDelNotice: false,
		defaultUser: 'User',
		defaultDomain: 'VIBEOS-81',
	},
	win10: {
		era: 'win10',
		displayName: 'Windows 10',
		systemRoot: 'C:\\Windows',
		userinitChain: ['userinit.exe', 'explorer.exe'],
		shellExecutable: 'explorer.exe',
		shellPath: 'C:\\Windows\\explorer.exe',
		logonStyle: 'fluent-10',
		sasBannerTitle: 'Windows 10',
		sasPromptText: 'Sign in',
		accentColor: '#0067b8',
		backgroundCss: 'linear-gradient(135deg, #004275 0%, #0067b8 50%, #002050 100%)',
		supportsCtrlAltDelNotice: false,
		defaultUser: 'User',
		defaultDomain: 'VIBEOS-10',
	},
	win11: {
		era: 'win11',
		displayName: 'Windows 11',
		systemRoot: 'C:\\Windows',
		userinitChain: ['userinit.exe', 'explorer.exe'],
		shellExecutable: 'explorer.exe',
		shellPath: 'C:\\Windows\\explorer.exe',
		logonStyle: 'mica-11',
		sasBannerTitle: 'Windows 11',
		sasPromptText: 'Sign in',
		accentColor: '#0067c0',
		backgroundCss: 'radial-gradient(circle at 60% 35%, #2b6cb0 0%, #163a6b 48%, #0b1930 100%)',
		supportsCtrlAltDelNotice: false,
		defaultUser: 'User',
		defaultDomain: 'VIBEOS-11',
	},
};

export function getWinlogonEraProfile(era: WinlogonEra): WinlogonEraProfile {
	return ERA_PROFILES[era] ?? ERA_PROFILES.winxp;
}

// ============================================================================
// Window Station & Desktop Manager (WinSta0 + Winlogon / Default / Screen-saver)
// ============================================================================

export class WindowStationManager {
	private nextStationHandle = 0x000c_0001;
	private nextDesktopHandle = 0x000d_0001;
	private readonly stations = new Map<number, WinStationRecord>();
	private readonly stationsByName = new Map<string, number>();
	private readonly desktops = new Map<number, DesktopRecord>();
	private readonly threadDesktops = new Map<number, number>();
	private processStationHandle = 0;
	private readonly winSta0Handle: number;
	private readonly winlogonDesktopHandle: number;
	private readonly defaultDesktopHandle: number;
	private readonly screenSaverDesktopHandle: number;
	private readonly onDesktopSwitch?: (desktop: DesktopRecord, previous: DesktopRecord | null) => void;

	constructor(options: {
		initialDesktop?: 'Winlogon' | 'Default' | 'Screen-saver';
		onDesktopSwitch?: (desktop: DesktopRecord, previous: DesktopRecord | null) => void;
	} = {}) {
		this.onDesktopSwitch = options.onDesktopSwitch;
		this.winSta0Handle = this.createWindowStationInternal('WinSta0', 0, WINSTA_ALL_ACCESS, true, true);
		this.processStationHandle = this.winSta0Handle;

		this.winlogonDesktopHandle = this.createDesktopInternal(
			'Winlogon',
			this.winSta0Handle,
			0,
			DESKTOP_ALL_ACCESS,
			true,
		);
		this.defaultDesktopHandle = this.createDesktopInternal(
			'Default',
			this.winSta0Handle,
			0,
			DESKTOP_ALL_ACCESS,
			true,
		);
		this.screenSaverDesktopHandle = this.createDesktopInternal(
			'Screen-saver',
			this.winSta0Handle,
			0,
			DESKTOP_ALL_ACCESS,
			true,
		);

		const initial =
			options.initialDesktop === 'Winlogon'
				? this.winlogonDesktopHandle
				: options.initialDesktop === 'Screen-saver'
					? this.screenSaverDesktopHandle
					: this.defaultDesktopHandle;
		const winSta0 = this.stations.get(this.winSta0Handle);
		if (winSta0) {
			winSta0.activeDesktopHandle = initial;
		}
	}

	private createWindowStationInternal(
		name: string,
		flags: number,
		desiredAccess: number,
		interactive: boolean,
		builtIn: boolean,
	): number {
		const key = name.trim().toLowerCase();
		const existingHandle = this.stationsByName.get(key);
		if (existingHandle !== undefined) {
			const rec = this.stations.get(existingHandle);
			if (rec) {
				rec.refCount += 1;
				return rec.handle;
			}
		}
		const handle = this.nextStationHandle++;
		const record: WinStationRecord = {
			handle,
			name: name.trim() || `WinSta${handle & 0xff}`,
			flags,
			desiredAccess,
			interactive,
			refCount: 1,
			builtIn,
			desktopHandles: new Set<number>(),
			activeDesktopHandle: 0,
		};
		this.stations.set(handle, record);
		this.stationsByName.set(record.name.toLowerCase(), handle);
		return handle;
	}

	private createDesktopInternal(
		name: string,
		stationHandle: number,
		flags: number,
		desiredAccess: number,
		builtIn: boolean,
	): number {
		const station = this.stations.get(stationHandle) ?? this.stations.get(this.winSta0Handle);
		if (!station) return 0;

		const cleanName = name.trim() || 'Default';
		const lower = cleanName.toLowerCase();
		for (const dh of station.desktopHandles) {
			const existing = this.desktops.get(dh);
			if (existing && existing.name.toLowerCase() === lower) {
				existing.refCount += 1;
				return existing.handle;
			}
		}

		const handle = this.nextDesktopHandle++;
		const record: DesktopRecord = {
			handle,
			stationHandle: station.handle,
			name: cleanName,
			flags,
			desiredAccess,
			heapSizeKb: 3072,
			refCount: 1,
			builtIn,
		};
		this.desktops.set(handle, record);
		station.desktopHandles.add(handle);
		if (station.activeDesktopHandle === 0) {
			station.activeDesktopHandle = handle;
		}
		return handle;
	}

	getWinSta0Handle(): number {
		return this.winSta0Handle;
	}

	getWinlogonDesktopHandle(): number {
		return this.winlogonDesktopHandle;
	}

	getDefaultDesktopHandle(): number {
		return this.defaultDesktopHandle;
	}

	getScreenSaverDesktopHandle(): number {
		return this.screenSaverDesktopHandle;
	}

	openWindowStation(name: string, desiredAccess = WINSTA_ALL_ACCESS): number | null {
		const normalized = name.trim().toLowerCase();
		const handle = this.stationsByName.get(normalized);
		if (handle === undefined) return null;
		const rec = this.stations.get(handle);
		if (!rec) return null;
		rec.refCount += 1;
		rec.desiredAccess |= desiredAccess;
		return rec.handle;
	}

	createWindowStation(name: string, flags = 0, desiredAccess = WINSTA_ALL_ACCESS): number {
		const interactive = name.trim().toLowerCase() === 'winsta0';
		return this.createWindowStationInternal(name, flags, desiredAccess, interactive, false);
	}

	closeWindowStation(handle: number): boolean {
		const rec = this.stations.get(handle);
		if (!rec) return false;
		if (rec.refCount > 1) {
			rec.refCount -= 1;
			return true;
		}
		if (rec.builtIn || handle === this.processStationHandle) {
			return true;
		}
		for (const dh of rec.desktopHandles) {
			this.desktops.delete(dh);
		}
		this.stationsByName.delete(rec.name.toLowerCase());
		this.stations.delete(handle);
		return true;
	}

	getProcessWindowStation(): number {
		return this.processStationHandle;
	}

	setProcessWindowStation(handle: number): boolean {
		if (!this.stations.has(handle)) return false;
		this.processStationHandle = handle;
		return true;
	}

	openDesktop(name: string, stationHandle?: number, desiredAccess = DESKTOP_ALL_ACCESS): number | null {
		const targetStationHandle = stationHandle ?? this.processStationHandle;
		const station = this.stations.get(targetStationHandle);
		if (!station) return null;
		const lower = name.trim().toLowerCase();
		for (const dh of station.desktopHandles) {
			const d = this.desktops.get(dh);
			if (d && d.name.toLowerCase() === lower) {
				d.refCount += 1;
				d.desiredAccess |= desiredAccess;
				return d.handle;
			}
		}
		return null;
	}

	openInputDesktop(_flags = 0, _inherit = false, desiredAccess = DESKTOP_ALL_ACCESS): number {
		const current = this.getCurrentDesktop();
		current.refCount += 1;
		current.desiredAccess |= desiredAccess;
		return current.handle;
	}

	createDesktop(
		name: string,
		stationHandle?: number,
		flags = 0,
		desiredAccess = DESKTOP_ALL_ACCESS,
	): number {
		return this.createDesktopInternal(
			name,
			stationHandle ?? this.processStationHandle,
			flags,
			desiredAccess,
			false,
		);
	}

	switchDesktop(desktopHandle: number): boolean {
		const next = this.desktops.get(desktopHandle);
		if (!next) return false;
		const station = this.stations.get(next.stationHandle);
		if (!station) return false;
		const previous = this.desktops.get(station.activeDesktopHandle) ?? null;
		if (previous?.handle === next.handle) return true;
		station.activeDesktopHandle = next.handle;
		this.onDesktopSwitch?.(next, previous);
		return true;
	}

	getCurrentDesktop(stationHandle?: number): DesktopRecord {
		const station = this.stations.get(stationHandle ?? this.winSta0Handle) ?? this.stations.get(this.winSta0Handle)!;
		const active = this.desktops.get(station.activeDesktopHandle);
		if (active) return active;
		return this.desktops.get(this.defaultDesktopHandle)!;
	}

	setThreadDesktop(threadId: number, desktopHandle: number): boolean {
		if (!this.desktops.has(desktopHandle)) return false;
		this.threadDesktops.set(threadId, desktopHandle);
		return true;
	}

	getThreadDesktop(threadId: number): number {
		const assigned = this.threadDesktops.get(threadId);
		if (assigned !== undefined && this.desktops.has(assigned)) {
			return assigned;
		}
		return this.getCurrentDesktop(this.processStationHandle).handle;
	}

	closeDesktop(handle: number): boolean {
		const desktop = this.desktops.get(handle);
		if (!desktop) return false;
		if (desktop.refCount > 1) {
			desktop.refCount -= 1;
			return true;
		}
		if (desktop.builtIn) {
			return true;
		}
		const station = this.stations.get(desktop.stationHandle);
		if (station) {
			if (station.activeDesktopHandle === handle) {
				// Cannot destroy the currently active desktop while it is displayed.
				return false;
			}
			station.desktopHandles.delete(handle);
		}
		for (const [tid, dh] of this.threadDesktops) {
			if (dh === handle) this.threadDesktops.delete(tid);
		}
		this.desktops.delete(handle);
		return true;
	}

	getWindowStationByHandle(handle: number): WinStationRecord | null {
		return this.stations.get(handle) ?? null;
	}

	getDesktopByHandle(handle: number): DesktopRecord | null {
		return this.desktops.get(handle) ?? null;
	}

	getObjectInfo(handle: number): WinUserObjectInfo | null {
		const station = this.stations.get(handle);
		if (station) {
			return {
				kind: 'WindowStation',
				handle: station.handle,
				name: station.name,
				typeName: 'WindowStation',
				flags: station.flags | (station.interactive ? 0x0001 : 0),
				heapSizeKb: 0,
				isInputOutput: station.interactive,
				sid: 'S-1-5-21-3623811015-3361044348-30300820-1001',
			};
		}
		const desktop = this.desktops.get(handle);
		if (desktop) {
			const parentStation = this.stations.get(desktop.stationHandle);
			return {
				kind: 'Desktop',
				handle: desktop.handle,
				name: desktop.name,
				typeName: 'Desktop',
				flags: desktop.flags,
				heapSizeKb: desktop.heapSizeKb,
				isInputOutput: Boolean(parentStation?.interactive && parentStation.activeDesktopHandle === desktop.handle),
				sid: 'S-1-5-21-3623811015-3361044348-30300820-1001',
			};
		}
		return null;
	}

	setObjectFlags(handle: number, flags: number): boolean {
		const station = this.stations.get(handle);
		if (station) {
			station.flags = flags;
			return true;
		}
		const desktop = this.desktops.get(handle);
		if (desktop) {
			desktop.flags = flags;
			return true;
		}
		return false;
	}

	listWindowStations(): WinStationRecord[] {
		return [...this.stations.values()];
	}

	listDesktops(stationHandle?: number): DesktopRecord[] {
		const station = this.stations.get(stationHandle ?? this.processStationHandle);
		if (!station) return [];
		const list: DesktopRecord[] = [];
		for (const dh of station.desktopHandles) {
			const d = this.desktops.get(dh);
			if (d) list.push(d);
		}
		return list;
	}
}

// ============================================================================
// Era-Authentic Winlogon Overlay CSS (injected lazily into DOM on mount)
// ============================================================================

const OVERLAY_STYLE_ID = 'vibeos-winlogon-overlay-style';

const OVERLAY_CSS = `
.vibe-wlx-overlay {
	position: absolute;
	inset: 0;
	z-index: 99990;
	display: flex;
	align-items: center;
	justify-content: center;
	user-select: none;
	box-sizing: border-box;
	font-family: "Segoe UI", Tahoma, "MS Sans Serif", sans-serif;
	color: #ffffff;
}
.vibe-wlx-overlay[hidden] {
	display: none;
}
.vibe-wlx-card {
	width: min(420px, calc(100% - 32px));
	box-sizing: border-box;
	padding: 20px;
}
.vibe-wlx-title {
	margin: 0 0 8px 0;
	font-size: 18px;
	font-weight: 600;
}
.vibe-wlx-subtitle {
	margin: 0 0 16px 0;
	font-size: 13px;
	opacity: 0.9;
}
.vibe-wlx-field {
	display: flex;
	flex-direction: column;
	gap: 4px;
	margin-bottom: 12px;
}
.vibe-wlx-field label {
	font-size: 12px;
}
.vibe-wlx-field input {
	padding: 6px 8px;
	font-size: 13px;
	box-sizing: border-box;
}
.vibe-wlx-actions {
	display: flex;
	flex-wrap: wrap;
	gap: 8px;
	margin-top: 14px;
}
.vibe-wlx-btn {
	padding: 6px 14px;
	font-size: 13px;
	cursor: pointer;
}
.vibe-wlx-sas-grid {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: 8px;
	margin-top: 12px;
}
.vibe-wlx-style-win31-classic .vibe-wlx-card,
.vibe-wlx-style-win9x-network .vibe-wlx-card,
.vibe-wlx-style-nt-gina .vibe-wlx-card {
	background: #c0c0c0;
	color: #000000;
	border: 2px solid #ffffff;
	border-right-color: #404040;
	border-bottom-color: #404040;
	box-shadow: 2px 2px 0 rgba(0, 0, 0, 0.45);
	padding: 0;
}
.vibe-wlx-style-win31-classic .vibe-wlx-titlebar,
.vibe-wlx-style-win9x-network .vibe-wlx-titlebar,
.vibe-wlx-style-nt-gina .vibe-wlx-titlebar {
	background: #000080;
	color: #ffffff;
	font-weight: 700;
	font-size: 13px;
	padding: 5px 8px;
}
.vibe-wlx-style-win31-classic .vibe-wlx-body,
.vibe-wlx-style-win9x-network .vibe-wlx-body,
.vibe-wlx-style-nt-gina .vibe-wlx-body {
	padding: 14px 16px 16px;
}
.vibe-wlx-style-win31-classic .vibe-wlx-btn,
.vibe-wlx-style-win9x-network .vibe-wlx-btn,
.vibe-wlx-style-nt-gina .vibe-wlx-btn {
	background: #c0c0c0;
	color: #000000;
	border: 2px solid #ffffff;
	border-right-color: #404040;
	border-bottom-color: #404040;
}
.vibe-wlx-style-xp-welcome .vibe-wlx-card {
	background: rgba(0, 48, 156, 0.72);
	border: 1px solid rgba(255, 255, 255, 0.45);
	border-radius: 8px;
	box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
}
.vibe-wlx-style-xp-welcome .vibe-wlx-btn {
	background: linear-gradient(180deg, #54a832 0%, #347a1b 100%);
	color: #ffffff;
	border: 1px solid #d4f7c5;
	border-radius: 4px;
}
.vibe-wlx-style-aero-7 .vibe-wlx-card {
	background: rgba(20, 46, 78, 0.56);
	backdrop-filter: blur(10px);
	border: 1px solid rgba(255, 255, 255, 0.4);
	border-radius: 8px;
	box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
}
.vibe-wlx-style-aero-7 .vibe-wlx-btn {
	background: rgba(255, 255, 255, 0.16);
	color: #ffffff;
	border: 1px solid rgba(255, 255, 255, 0.45);
	border-radius: 4px;
}
.vibe-wlx-style-metro-81 .vibe-wlx-card {
	background: rgba(0, 0, 0, 0.25);
	border: 1px solid rgba(255, 255, 255, 0.35);
	border-radius: 0;
}
.vibe-wlx-style-metro-81 .vibe-wlx-btn {
	background: transparent;
	color: #ffffff;
	border: 2px solid #ffffff;
	border-radius: 0;
}
.vibe-wlx-style-fluent-10 .vibe-wlx-card {
	background: rgba(15, 28, 46, 0.72);
	backdrop-filter: blur(14px);
	border: 1px solid rgba(255, 255, 255, 0.22);
	border-radius: 4px;
}
.vibe-wlx-style-fluent-10 .vibe-wlx-btn {
	background: rgba(255, 255, 255, 0.14);
	color: #ffffff;
	border: 1px solid rgba(255, 255, 255, 0.35);
	border-radius: 2px;
}
.vibe-wlx-style-mica-11 .vibe-wlx-card {
	background: rgba(24, 34, 52, 0.76);
	backdrop-filter: blur(18px);
	border: 1px solid rgba(255, 255, 255, 0.18);
	border-radius: 12px;
	box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
}
.vibe-wlx-style-mica-11 .vibe-wlx-btn {
	background: #0067c0;
	color: #ffffff;
	border: 1px solid rgba(255, 255, 255, 0.25);
	border-radius: 6px;
}
`;

// ============================================================================
// WinlogonSessionController
// ============================================================================

export class WinlogonSessionController {
	private state: WinlogonSessionState = 'INITIALIZING';
	private era: WinlogonEra;
	private readonly sessionId: number;
	private readonly defaultUsername: string;
	private readonly defaultDomain: string;
	private readonly computerName: string;
	private readonly callbacks: WinlogonCallbacks;
	readonly windowStations: WindowStationManager;

	private activeSession: WinlogonUserSession | null = null;
	private bootMetrics: WinlogonBootMetrics | null = null;
	private sasDialogOpen = false;
	private lastTransitionMs = Date.now();
	private nextTokenHandle = 0x000e_0100;

	private overlayHost: HTMLElement | null = null;
	private overlayRoot: HTMLElement | null = null;
	private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;

	constructor(options: WinlogonControllerOptions = {}) {
		this.era = options.era ?? 'winxp';
		const profile = getWinlogonEraProfile(this.era);
		this.sessionId = options.sessionId ?? 1;
		this.defaultUsername = options.username ?? profile.defaultUser;
		this.defaultDomain = options.domain ?? profile.defaultDomain;
		this.computerName = options.computerName ?? profile.defaultDomain;
		this.callbacks = options.callbacks ?? {};
		this.windowStations =
			options.windowStationManager ??
			new WindowStationManager({
				initialDesktop: 'Winlogon',
				onDesktopSwitch: (next, prev) => {
					this.callbacks.onDesktopSwitch?.(next, prev);
				},
			});
	}

	getState(): WinlogonSessionState {
		return this.state;
	}

	getEra(): WinlogonEra {
		return this.era;
	}

	getEraProfile(): WinlogonEraProfile {
		return getWinlogonEraProfile(this.era);
	}

	setEra(era: WinlogonEra): void {
		this.era = era;
		this.renderOverlay();
	}

	getSession(): WinlogonUserSession | null {
		return this.activeSession;
	}

	getBootMetrics(): WinlogonBootMetrics | null {
		return this.bootMetrics
			? {
					...this.bootMetrics,
					launchedChain: [...this.bootMetrics.launchedChain],
					...(this.bootMetrics.phases
						? { phases: this.bootMetrics.phases.map((p) => ({ ...p })) }
						: {}),
				}
			: null;
	}

	private static nowMs(): number {
		if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
			return performance.now();
		}
		return Date.now();
	}

	isSasDialogOpen(): boolean {
		return this.sasDialogOpen;
	}

	getSnapshot(): WinlogonSnapshot {
		const station = this.windowStations.getWindowStationByHandle(this.windowStations.getProcessWindowStation());
		const desktop = this.windowStations.getCurrentDesktop();
		return {
			state: this.state,
			era: this.era,
			sessionId: this.sessionId,
			stationName: station?.name ?? 'WinSta0',
			activeDesktopName: desktop.name,
			sasDialogOpen: this.sasDialogOpen,
			session: this.activeSession,
			lastTransitionMs: this.lastTransitionMs,
		};
	}

	private transition(next: WinlogonSessionState): void {
		if (this.state === next) return;
		const previous = this.state;
		this.state = next;
		this.lastTransitionMs = Date.now();
		this.callbacks.onStateChange?.(next, previous, this.getSnapshot());
	}

	private buildEnvironmentBlock(username: string, domain: string): Record<string, string> {
		const profile = this.getEraProfile();
		const isModernUsersDir =
			this.era === 'win7' || this.era === 'win81' || this.era === 'win10' || this.era === 'win11';
		const profileDir = isModernUsersDir
			? `C:\\Users\\${username}`
			: this.era === 'winnt4'
				? `${profile.systemRoot}\\Profiles\\${username}`
				: `C:\\Documents and Settings\\${username}`;
		return {
			ALLUSERSPROFILE: isModernUsersDir ? 'C:\\ProgramData' : 'C:\\Documents and Settings\\All Users',
			APPDATA: isModernUsersDir ? `${profileDir}\\AppData\\Roaming` : `${profileDir}\\Application Data`,
			COMPUTERNAME: this.computerName,
			HOMEDRIVE: 'C:',
			HOMEPATH: profileDir.slice(2),
			LOCALAPPDATA: isModernUsersDir ? `${profileDir}\\AppData\\Local` : `${profileDir}\\Local Settings\\Application Data`,
			LOGONSERVER: `\\\\${this.computerName}`,
			OS: this.era === 'win31' || this.era === 'win95' || this.era === 'win98' || this.era === 'winme'
				? 'Windows_95'
				: 'Windows_NT',
			PATH: `${profile.systemRoot}\\system32;${profile.systemRoot}`,
			SYSTEMDRIVE: 'C:',
			SYSTEMROOT: profile.systemRoot,
			TEMP: isModernUsersDir ? `${profileDir}\\AppData\\Local\\Temp` : `${profile.systemRoot}\\TEMP`,
			TMP: isModernUsersDir ? `${profileDir}\\AppData\\Local\\Temp` : `${profile.systemRoot}\\TEMP`,
			USERDOMAIN: domain,
			USERNAME: username,
			USERPROFILE: profileDir,
			WINDIR: profile.systemRoot,
		};
	}

	// ========================================================================
	// WLX Lifecycle Entrypoints
	// ========================================================================

	/**
	 * WlxInitialize: sets up WinSta0 and its Winlogon, Default, and Screen-saver
	 * desktops. When autoLogon is true (default), performs the zero-lag instant
	 * logon path straight into WinSta0\Default with no artificial spinner delay.
	 */
	WlxInitialize(options: WinlogonInitOptions = {}): WinlogonInitResult {
		const startedAtMs = WinlogonSessionController.nowMs();
		const autoLogon = options.autoLogon ?? true;
		const winSta0 = this.windowStations.getWinSta0Handle();
		const winlogonDesk = this.windowStations.getWinlogonDesktopHandle();
		const defaultDesk = this.windowStations.getDefaultDesktopHandle();
		const scrnsvrDesk = this.windowStations.getScreenSaverDesktopHandle();

		this.windowStations.setProcessWindowStation(winSta0);
		this.windowStations.switchDesktop(winlogonDesk);
		this.sasDialogOpen = false;
		this.transition('LOGGED_OFF');

		if (autoLogon) {
			this.WlxLoggedOutSAS(WLX_SAS_TYPE_AUTHENTICATED, {
				username: options.username ?? this.defaultUsername,
				domain: options.domain ?? this.defaultDomain,
				password: options.password,
			});
		} else {
			this.WlxDisplaySASNotice();
		}

		const completedAtMs = WinlogonSessionController.nowMs();
		const bootDurationMs = Math.max(0, completedAtMs - startedAtMs);
		const profile = this.getEraProfile();
		const activeDesktopName = this.windowStations.getCurrentDesktop().name;
		const station = this.windowStations.getWindowStationByHandle(this.windowStations.getProcessWindowStation());

		this.bootMetrics = {
			era: this.era,
			displayName: profile.displayName,
			startedAtMs,
			completedAtMs,
			bootDurationMs,
			state: this.state,
			stationName: station?.name ?? 'WinSta0',
			activeDesktopName,
			shellExecutable: profile.shellExecutable,
			shellPath: profile.shellPath,
			launchedChain: this.activeSession ? [...this.activeSession.launchedChain] : [],
			sessionId: this.sessionId,
			username: this.activeSession?.username ?? this.defaultUsername,
			domain: this.activeSession?.domain ?? this.defaultDomain,
		};

		return {
			state: this.state,
			stationHandle: winSta0,
			winlogonDesktopHandle: winlogonDesk,
			defaultDesktopHandle: defaultDesk,
			screenSaverDesktopHandle: scrnsvrDesk,
			activeDesktopName,
			session: this.activeSession,
			bootDurationMs,
		};
	}

	/**
	 * Fast zero-lag auto-logon convenience helper that initializes and enters
	 * WinSta0\Default synchronously in one call.
	 */
	fastAutoLogon(credentials?: WinlogonCredentials): WinlogonInitResult {
		return this.WlxInitialize({
			autoLogon: true,
			username: credentials?.username,
			domain: credentials?.domain,
			password: credentials?.password,
		});
	}

	/**
	 * Parallel Winlogon boot: overlaps DLL/PE-stub/font prefetching (importPrefetch.ts)
	 * with WinSta0 setup, user session token/environment construction, and optional
	 * async session init so Explorer's imports and fonts are warm before userinit
	 * launches explorer.exe.
	 */
	async WlxInitializeParallel(
		options: WinlogonParallelInitOptions = {},
	): Promise<WinlogonParallelInitResult> {
		const startedAtMs = WinlogonSessionController.nowMs();
		const phases: WinlogonBootPhaseMetric[] = [];
		const autoLogon = options.autoLogon ?? true;
		const winSta0 = this.windowStations.getWinSta0Handle();
		const winlogonDesk = this.windowStations.getWinlogonDesktopHandle();
		const defaultDesk = this.windowStations.getDefaultDesktopHandle();
		const scrnsvrDesk = this.windowStations.getScreenSaverDesktopHandle();

		// Start Explorer DLL/PE-stub/font prefetch immediately so it overlaps with
		// window-station setup and user session initialization.
		const prefetchStart = WinlogonSessionController.nowMs();
		const prefetchPromise: Promise<ShellPrefetchResult | null> = options.prefetch
			? prefetchShellImportsAndFonts({
					era: this.era,
					resolve: options.prefetch.resolve,
					have: options.prefetch.have,
					exeBytes: options.prefetch.exeBytes,
					maxDlls: options.prefetch.maxDlls,
				})
			: Promise.resolve(null);

		const sessionPrepStart = WinlogonSessionController.nowMs();
		const sessionPrepPromise = (async () => {
			this.windowStations.setProcessWindowStation(winSta0);
			this.windowStations.switchDesktop(winlogonDesk);
			this.sasDialogOpen = false;
			this.transition('LOGGED_OFF');

			if (options.onSessionInit) {
				await options.onSessionInit();
			}

			if (!autoLogon) {
				this.WlxDisplaySASNotice();
				return null;
			}

			this.transition('LOGGING_ON');
			const username = (options.username ?? this.defaultUsername).trim() || this.defaultUsername;
			const domain = (options.domain ?? this.defaultDomain).trim() || this.defaultDomain;
			const env = this.buildEnvironmentBlock(username, domain);
			const session: WinlogonUserSession = {
				sessionId: this.sessionId,
				username,
				domain,
				sid: 'S-1-5-21-3623811015-3361044348-30300820-1001',
				tokenHandle: this.nextTokenHandle++,
				profileDir: env.USERPROFILE,
				logonTimeMs: Date.now(),
				environment: env,
				launchedChain: [],
			};
			this.activeSession = session;
			return session;
		})();

		const [prefetchResult, preparedSession] = await Promise.all([
			prefetchPromise,
			sessionPrepPromise,
		]);
		const overlapDoneMs = WinlogonSessionController.nowMs();
		phases.push({
			phase: 'sessionInit',
			startedAtMs: sessionPrepStart,
			durationMs: Math.max(0, overlapDoneMs - sessionPrepStart),
			overlapped: Boolean(options.prefetch),
		});
		if (prefetchResult) {
			phases.push({
				phase: 'importAndFontPrefetch',
				startedAtMs: prefetchStart,
				durationMs: prefetchResult.durationMs,
				overlapped: true,
			});
		}

		// Launch Userinit -> Shell only after the overlapped prefetch has warmed Explorer's imports.
		if (autoLogon && preparedSession) {
			const shellStart = WinlogonSessionController.nowMs();
			this.WlxActivateUserShell(preparedSession);
			this.windowStations.switchDesktop(defaultDesk);
			this.sasDialogOpen = false;
			this.transition('LOGGED_ON');
			this.renderOverlay();
			phases.push({
				phase: 'activateUserShell',
				startedAtMs: shellStart,
				durationMs: Math.max(0, WinlogonSessionController.nowMs() - shellStart),
				overlapped: false,
			});
		}

		const completedAtMs = WinlogonSessionController.nowMs();
		const bootDurationMs = Math.max(0, completedAtMs - startedAtMs);
		const profile = this.getEraProfile();
		const activeDesktopName = this.windowStations.getCurrentDesktop().name;
		const station = this.windowStations.getWindowStationByHandle(this.windowStations.getProcessWindowStation());

		const metrics: WinlogonBootMetrics = {
			era: this.era,
			displayName: profile.displayName,
			startedAtMs,
			completedAtMs,
			bootDurationMs,
			state: this.state,
			stationName: station?.name ?? 'WinSta0',
			activeDesktopName,
			shellExecutable: profile.shellExecutable,
			shellPath: profile.shellPath,
			launchedChain: this.activeSession ? [...this.activeSession.launchedChain] : [],
			sessionId: this.sessionId,
			username: this.activeSession?.username ?? this.defaultUsername,
			domain: this.activeSession?.domain ?? this.defaultDomain,
			phases,
			prefetchDurationMs: prefetchResult?.durationMs ?? 0,
			overlappedPrefetch: Boolean(options.prefetch),
			prefetchedAssets: prefetchResult ? prefetchResult.files.size : 0,
		};
		this.bootMetrics = metrics;

		return {
			state: this.state,
			stationHandle: winSta0,
			winlogonDesktopHandle: winlogonDesk,
			defaultDesktopHandle: defaultDesk,
			screenSaverDesktopHandle: scrnsvrDesk,
			activeDesktopName,
			session: this.activeSession,
			bootDurationMs,
			prefetchResult,
			bootMetrics: this.getBootMetrics()!,
		};
	}

	async fastAutoLogonParallel(
		options: Omit<WinlogonParallelInitOptions, 'autoLogon'> = {},
	): Promise<WinlogonParallelInitResult> {
		return this.WlxInitializeParallel({ ...options, autoLogon: true });
	}

	/**
	 * WlxDisplaySASNotice: switches to the secure Winlogon desktop and displays
	 * the era-authentic SAS / Welcome screen while LOGGED_OFF.
	 */
	WlxDisplaySASNotice(): void {
		this.sasDialogOpen = false;
		this.windowStations.switchDesktop(this.windowStations.getWinlogonDesktopHandle());
		if (this.state !== 'LOGGED_OFF') {
			this.transition('LOGGED_OFF');
		}
		this.renderOverlay();
	}

	/**
	 * WlxLoggedOutSAS: authenticates credentials, builds the user session token
	 * and environment block, runs WlxActivateUserShell (Userinit -> Shell), and
	 * switches to WinSta0\Default.
	 */
	WlxLoggedOutSAS(sasType = WLX_SAS_TYPE_CTRL_ALT_DEL, credentials?: WinlogonCredentials): WlxSasActionResult {
		void sasType;
		if (this.state !== 'LOGGED_OFF' && this.state !== 'INITIALIZING') {
			return {
				action: WLX_SAS_ACTION_NONE,
				state: this.state,
				activeDesktopName: this.windowStations.getCurrentDesktop().name,
				session: this.activeSession,
			};
		}

		this.transition('LOGGING_ON');
		const username = (credentials?.username ?? this.defaultUsername).trim() || this.defaultUsername;
		const domain = (credentials?.domain ?? this.defaultDomain).trim() || this.defaultDomain;
		const env = this.buildEnvironmentBlock(username, domain);

		const session: WinlogonUserSession = {
			sessionId: this.sessionId,
			username,
			domain,
			sid: 'S-1-5-21-3623811015-3361044348-30300820-1001',
			tokenHandle: this.nextTokenHandle++,
			profileDir: env.USERPROFILE,
			logonTimeMs: Date.now(),
			environment: env,
			launchedChain: [],
		};
		this.activeSession = session;

		this.WlxActivateUserShell(session);
		this.windowStations.switchDesktop(this.windowStations.getDefaultDesktopHandle());
		this.sasDialogOpen = false;
		this.transition('LOGGED_ON');
		this.renderOverlay();

		return {
			action: WLX_SAS_ACTION_LOGON,
			state: this.state,
			activeDesktopName: this.windowStations.getCurrentDesktop().name,
			session: this.activeSession,
		};
	}

	/**
	 * WlxActivateUserShell: executes the era-authentic Userinit -> Shell chain
	 * (e.g. progman.exe on Win3.1, explorer.exe on Win9x, userinit.exe -> explorer.exe
	 * on WinNT4..Win11).
	 */
	WlxActivateUserShell(session?: WinlogonUserSession): WinlogonShellLaunchResult {
		const targetSession = session ?? this.activeSession;
		const profile = this.getEraProfile();
		const launched: string[] = [];

		for (const exe of profile.userinitChain) {
			const fullPath =
				exe.toLowerCase() === 'userinit.exe'
					? `${profile.systemRoot}\\system32\\userinit.exe`
					: `${profile.systemRoot}\\${exe}`;
			launched.push(exe);
			if (targetSession) {
				targetSession.launchedChain.push(exe);
				this.callbacks.onLaunchProcess?.(exe, fullPath, targetSession);
			}
		}

		const result: WinlogonShellLaunchResult = {
			launched,
			shellExecutable: profile.shellExecutable,
			shellPath: profile.shellPath,
			desktopName: 'Default',
		};
		if (targetSession) {
			this.callbacks.onActivateShell?.(result, targetSession);
		}
		return result;
	}

	/**
	 * WlxLoggedOnSAS: handles Ctrl+Alt+Del while a user is logged on by switching
	 * to WinSta0\Winlogon and opening the Windows Security options menu.
	 */
	WlxLoggedOnSAS(sasType = WLX_SAS_TYPE_CTRL_ALT_DEL): WlxSasActionResult {
		void sasType;
		if (this.state !== 'LOGGED_ON') {
			return {
				action: WLX_SAS_ACTION_NONE,
				state: this.state,
				activeDesktopName: this.windowStations.getCurrentDesktop().name,
				session: this.activeSession,
			};
		}

		this.windowStations.switchDesktop(this.windowStations.getWinlogonDesktopHandle());
		this.sasDialogOpen = true;
		this.renderOverlay();

		return {
			action: WLX_SAS_ACTION_NONE,
			state: this.state,
			activeDesktopName: this.windowStations.getCurrentDesktop().name,
			session: this.activeSession,
			availableOptions: ['lock', 'taskmgr', 'logoff', 'shutdown', 'restart', 'cancel'],
		};
	}

	/**
	 * Executes one of the Windows Security (SAS) options while logged on.
	 */
	executeSasOption(option: WinlogonSasOption): WlxSasActionResult {
		this.sasDialogOpen = false;
		switch (option) {
			case 'cancel': {
				this.windowStations.switchDesktop(this.windowStations.getDefaultDesktopHandle());
				this.renderOverlay();
				return {
					action: WLX_SAS_ACTION_NONE,
					state: this.state,
					activeDesktopName: this.windowStations.getCurrentDesktop().name,
					session: this.activeSession,
				};
			}
			case 'taskmgr': {
				this.windowStations.switchDesktop(this.windowStations.getDefaultDesktopHandle());
				this.renderOverlay();
				this.callbacks.onOpenTaskManager?.(this.activeSession);
				return {
					action: WLX_SAS_ACTION_TASKLIST,
					state: this.state,
					activeDesktopName: this.windowStations.getCurrentDesktop().name,
					session: this.activeSession,
				};
			}
			case 'lock': {
				this.WlxDisplayLockedNotice();
				return {
					action: WLX_SAS_ACTION_LOCK_WKSTA,
					state: this.state,
					activeDesktopName: this.windowStations.getCurrentDesktop().name,
					session: this.activeSession,
				};
			}
			case 'logoff': {
				return this.WlxLogoff();
			}
			case 'shutdown': {
				return this.WlxShutdown(WLX_SAS_ACTION_SHUTDOWN_POWER_OFF);
			}
			case 'restart': {
				return this.WlxShutdown(WLX_SAS_ACTION_SHUTDOWN_REBOOT);
			}
		}
	}

	/**
	 * WlxDisplayLockedNotice: locks the workstation, switches to WinSta0\Winlogon,
	 * and displays the era-authentic Lock screen.
	 */
	WlxDisplayLockedNotice(): void {
		if (this.state !== 'LOGGED_ON' && this.state !== 'LOCKED') return;
		this.sasDialogOpen = false;
		this.windowStations.switchDesktop(this.windowStations.getWinlogonDesktopHandle());
		this.transition('LOCKED');
		this.callbacks.onLock?.(this.activeSession);
		this.renderOverlay();
	}

	/**
	 * WlxWkstaLockedSAS: unlocks a locked workstation and switches back to
	 * WinSta0\Default.
	 */
	WlxWkstaLockedSAS(sasType = WLX_SAS_TYPE_CTRL_ALT_DEL, credentials?: WinlogonCredentials): WlxSasActionResult {
		void sasType;
		void credentials;
		if (this.state !== 'LOCKED') {
			return {
				action: WLX_SAS_ACTION_NONE,
				state: this.state,
				activeDesktopName: this.windowStations.getCurrentDesktop().name,
				session: this.activeSession,
			};
		}

		this.sasDialogOpen = false;
		this.windowStations.switchDesktop(this.windowStations.getDefaultDesktopHandle());
		this.transition('LOGGED_ON');
		this.callbacks.onUnlock?.(this.activeSession);
		this.renderOverlay();

		return {
			action: WLX_SAS_ACTION_UNLOCK_WKSTA,
			state: this.state,
			activeDesktopName: this.windowStations.getCurrentDesktop().name,
			session: this.activeSession,
		};
	}

	/**
	 * WlxLogoff: terminates the interactive user session (LOGGED_ON/LOCKED ->
	 * LOGGING_OFF -> LOGGED_OFF) and switches to WinSta0\Winlogon.
	 */
	WlxLogoff(): WlxSasActionResult {
		if (this.state === 'LOGGED_OFF' || this.state === 'SHUTTING_DOWN') {
			return {
				action: WLX_SAS_ACTION_LOGOFF,
				state: this.state,
				activeDesktopName: this.windowStations.getCurrentDesktop().name,
				session: this.activeSession,
			};
		}

		const previousSession = this.activeSession;
		this.sasDialogOpen = false;
		this.windowStations.switchDesktop(this.windowStations.getWinlogonDesktopHandle());
		this.transition('LOGGING_OFF');
		this.activeSession = null;
		this.transition('LOGGED_OFF');
		this.callbacks.onLogoff?.(previousSession);
		this.renderOverlay();

		return {
			action: WLX_SAS_ACTION_LOGOFF,
			state: this.state,
			activeDesktopName: this.windowStations.getCurrentDesktop().name,
			session: null,
		};
	}

	/**
	 * WlxShutdown: transitions to SHUTTING_DOWN on WinSta0\Winlogon and notifies
	 * the host shell / kernel desktop.
	 */
	WlxShutdown(shutdownType = WLX_SAS_ACTION_SHUTDOWN_POWER_OFF): WlxSasActionResult {
		const previousSession = this.activeSession;
		this.sasDialogOpen = false;
		this.windowStations.switchDesktop(this.windowStations.getWinlogonDesktopHandle());
		this.transition('SHUTTING_DOWN');
		this.activeSession = null;
		this.callbacks.onShutdown?.(shutdownType, previousSession);
		this.renderOverlay();

		return {
			action: shutdownType,
			state: this.state,
			activeDesktopName: this.windowStations.getCurrentDesktop().name,
			session: null,
		};
	}

	// ========================================================================
	// Optional Pure HTML/CSS Era-Authentic Interactive Overlay
	// ========================================================================

	mountOverlay(container: HTMLElement): void {
		this.unmountOverlay();
		const doc = container.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
		if (!doc || typeof doc.createElement !== 'function') return;

		if (typeof doc.getElementById === 'function' && doc.head && !doc.getElementById(OVERLAY_STYLE_ID)) {
			const style = doc.createElement('style');
			style.id = OVERLAY_STYLE_ID;
			style.textContent = OVERLAY_CSS;
			doc.head.appendChild(style);
		}

		const root = doc.createElement('div');
		root.className = 'vibe-wlx-overlay';
		root.hidden = true;
		container.appendChild(root);

		this.overlayHost = container;
		this.overlayRoot = root;

		this.keydownHandler = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape' && this.sasDialogOpen) {
				ev.preventDefault();
				this.executeSasOption('cancel');
			}
		};
		if (typeof doc.addEventListener === 'function') {
			doc.addEventListener('keydown', this.keydownHandler);
		}
		this.renderOverlay();
	}

	unmountOverlay(): void {
		const doc = this.overlayRoot?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
		if (this.overlayRoot && this.keydownHandler && doc && typeof doc.removeEventListener === 'function') {
			doc.removeEventListener('keydown', this.keydownHandler);
		}
		this.keydownHandler = null;
		if (this.overlayRoot && this.overlayRoot.parentNode) {
			this.overlayRoot.parentNode.removeChild(this.overlayRoot);
		}
		this.overlayRoot = null;
		this.overlayHost = null;
	}

	renderOverlay(): void {
		const root = this.overlayRoot;
		if (!root) return;

		const shouldShow =
			this.state === 'LOGGED_OFF' ||
			this.state === 'LOCKED' ||
			this.state === 'SHUTTING_DOWN' ||
			this.sasDialogOpen;

		root.hidden = !shouldShow;
		const clearChildren = (el: HTMLElement): void => {
			if (typeof el.replaceChildren === 'function') {
				el.replaceChildren();
			} else {
				el.innerHTML = '';
			}
		};
		if (!shouldShow) {
			clearChildren(root);
			return;
		}

		const profile = this.getEraProfile();
		const doc = root.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
		if (!doc) return;
		root.className = `vibe-wlx-overlay vibe-wlx-style-${profile.logonStyle}`;
		root.style.background = profile.backgroundCss;
		clearChildren(root);

		const card = doc.createElement('div');
		card.className = 'vibe-wlx-card';
		root.appendChild(card);

		const isClassic =
			profile.logonStyle === 'win31-classic' ||
			profile.logonStyle === 'win9x-network' ||
			profile.logonStyle === 'nt-gina';

		let body: HTMLElement = card;
		if (isClassic) {
			const titlebar = doc.createElement('div');
			titlebar.className = 'vibe-wlx-titlebar';
			titlebar.textContent = this.sasDialogOpen
				? `${profile.displayName} Security`
				: this.state === 'LOCKED'
					? 'Computer Locked'
					: this.state === 'SHUTTING_DOWN'
						? `Shutting down ${profile.displayName}`
						: profile.sasBannerTitle;
			card.appendChild(titlebar);
			body = doc.createElement('div');
			body.className = 'vibe-wlx-body';
			card.appendChild(body);
		}

		const title = doc.createElement('h2');
		title.className = 'vibe-wlx-title';
		const subtitle = doc.createElement('p');
		subtitle.className = 'vibe-wlx-subtitle';

		if (this.sasDialogOpen) {
			title.textContent = `${profile.displayName} Security`;
			subtitle.textContent = `Signed in as ${this.activeSession?.domain ?? profile.defaultDomain}\\${this.activeSession?.username ?? profile.defaultUser} on WinSta0\\Winlogon.`;
			body.appendChild(title);
			body.appendChild(subtitle);

			const grid = doc.createElement('div');
			grid.className = 'vibe-wlx-sas-grid';
			const buttons: Array<{ label: string; option: WinlogonSasOption }> = [
				{ label: 'Lock Computer', option: 'lock' },
				{ label: 'Task Manager', option: 'taskmgr' },
				{ label: 'Log Off', option: 'logoff' },
				{ label: 'Shut Down', option: 'shutdown' },
				{ label: 'Restart', option: 'restart' },
				{ label: 'Cancel', option: 'cancel' },
			];
			for (const spec of buttons) {
				const btn = doc.createElement('button');
				btn.type = 'button';
				btn.className = 'vibe-wlx-btn';
				btn.textContent = spec.label;
				btn.addEventListener('click', () => {
					this.executeSasOption(spec.option);
				});
				grid.appendChild(btn);
			}
			body.appendChild(grid);
			return;
		}

		if (this.state === 'LOCKED') {
			title.textContent = 'Workstation Locked';
			subtitle.textContent = `Only ${this.activeSession?.domain ?? profile.defaultDomain}\\${this.activeSession?.username ?? profile.defaultUser} can unlock this computer.`;
			body.appendChild(title);
			body.appendChild(subtitle);

			const actions = doc.createElement('div');
			actions.className = 'vibe-wlx-actions';
			const unlockBtn = doc.createElement('button');
			unlockBtn.type = 'button';
			unlockBtn.className = 'vibe-wlx-btn';
			unlockBtn.textContent = 'Unlock';
			unlockBtn.addEventListener('click', () => {
				this.WlxWkstaLockedSAS(WLX_SAS_TYPE_CTRL_ALT_DEL);
			});
			const logoffBtn = doc.createElement('button');
			logoffBtn.type = 'button';
			logoffBtn.className = 'vibe-wlx-btn';
			logoffBtn.textContent = 'Log Off';
			logoffBtn.addEventListener('click', () => {
				this.WlxLogoff();
			});
			actions.appendChild(unlockBtn);
			actions.appendChild(logoffBtn);
			body.appendChild(actions);
			return;
		}

		if (this.state === 'SHUTTING_DOWN') {
			title.textContent = `Shutting down ${profile.displayName}...`;
			subtitle.textContent = 'Saving your settings and closing WinSta0\\Default.';
			body.appendChild(title);
			body.appendChild(subtitle);

			const actions = doc.createElement('div');
			actions.className = 'vibe-wlx-actions';
			const restartBtn = doc.createElement('button');
			restartBtn.type = 'button';
			restartBtn.className = 'vibe-wlx-btn';
			restartBtn.textContent = 'Power On';
			restartBtn.addEventListener('click', () => {
				this.WlxInitialize({ autoLogon: true });
			});
			actions.appendChild(restartBtn);
			body.appendChild(actions);
			return;
		}

		// LOGGED_OFF logon form
		title.textContent = profile.sasBannerTitle;
		subtitle.textContent = profile.sasPromptText;
		body.appendChild(title);
		body.appendChild(subtitle);

		const userField = doc.createElement('div');
		userField.className = 'vibe-wlx-field';
		const userLabel = doc.createElement('label');
		userLabel.textContent = 'User name';
		const userInput = doc.createElement('input');
		userInput.type = 'text';
		userInput.value = this.defaultUsername;
		userField.appendChild(userLabel);
		userField.appendChild(userInput);
		body.appendChild(userField);

		const actions = doc.createElement('div');
		actions.className = 'vibe-wlx-actions';
		const logonBtn = doc.createElement('button');
		logonBtn.type = 'button';
		logonBtn.className = 'vibe-wlx-btn';
		logonBtn.textContent = 'Log On';
		logonBtn.addEventListener('click', () => {
			this.WlxLoggedOutSAS(WLX_SAS_TYPE_AUTHENTICATED, {
				username: userInput.value || this.defaultUsername,
				domain: this.defaultDomain,
			});
		});
		const shutdownBtn = doc.createElement('button');
		shutdownBtn.type = 'button';
		shutdownBtn.className = 'vibe-wlx-btn';
		shutdownBtn.textContent = 'Shut Down';
		shutdownBtn.addEventListener('click', () => {
			this.WlxShutdown(WLX_SAS_ACTION_SHUTDOWN_POWER_OFF);
		});
		actions.appendChild(logonBtn);
		actions.appendChild(shutdownBtn);
		body.appendChild(actions);
	}

	dispose(): void {
		this.unmountOverlay();
	}
}

export function createWinlogonController(options?: WinlogonControllerOptions): WinlogonSessionController {
	return new WinlogonSessionController(options);
}
