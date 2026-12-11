// Era-authentic pure HTML/CSS Windows Control Panel (.cpl) host and applet registry.
// Supports Win95/98/ME/NT4/2K Classic icon grid, XP Luna Category + Classic toggle,
// Win7 Aero Category + Icons view, and Win8.1/10/11 Control Panel views, plus a
// CPlApplet plugin registration API for built-in and custom .cpl applets.

import { CONTROL_PANEL_CATEGORY_ICONS, CONTROL_PANEL_ERA_ITEMS, type ControlPanelEraItem } from './controlPanelEraItems';

// ============================================================================
// Win32 CPlApplet Message Constants (cpl.h)
// ============================================================================

export const CPL_INIT = 1;
export const CPL_GETCOUNT = 2;
export const CPL_INQUIRE = 3;
export const CPL_SELECT = 4;
export const CPL_DBLCLK = 5;
export const CPL_STOP = 6;
export const CPL_EXIT = 7;
export const CPL_NEWINQUIRE = 8;
export const CPL_STARTWPARMSA = 9;
export const CPL_STARTWPARMSW = 10;

// ============================================================================
// Era, View Mode, and Category Types
// ============================================================================

export type ControlPanelEra =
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

export type ControlPanelEraInput =
	| ControlPanelEra
	| 'Win95'
	| 'Win98'
	| 'WinME'
	| 'NT4'
	| 'WinNT4'
	| 'Win2K'
	| 'WinXP'
	| 'Win7'
	| 'Win8.1'
	| 'Win81'
	| 'Win10'
	| 'Win11'
	| (string & {});

export const CONTROL_PANEL_ERAS: readonly ControlPanelEra[] = [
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

export type ControlPanelStyleMode =
	| 'classic'
	| 'xp-luna'
	| 'win7-aero'
	| 'win81-metro'
	| 'win10-fluent'
	| 'win11-mica';

export type ControlPanelViewMode = 'category' | 'classic' | 'large-icons' | 'small-icons';

export type ControlPanelCategoryId =
	| 'system-security'
	| 'network-internet'
	| 'hardware-sound'
	| 'programs'
	| 'user-accounts'
	| 'appearance'
	| 'clock-region'
	| 'printers-hardware'
	| 'sounds'
	| 'accessibility'
	| 'security-center'
	| 'ease-of-access'
	| 'other';

export interface ControlPanelCategoryMeta {
	id: ControlPanelCategoryId;
	label: string;
	xpLabel: string;
	// labels that differ from `label` in a given era (Windows 7 "User Accounts and Family Safety")
	eraLabels?: Partial<Record<ControlPanelEra, string>>;
	// eras whose category view shows this category; unset means every era with a category view
	eras?: readonly ControlPanelEra[];
	description: string;
	iconSvg: string;
}

export interface ControlPanelSystemInfo {
	osName: string;
	osVersion: string;
	buildNumber: string;
	servicePack: string;
	edition: string;
	processor: string;
	memoryMb: number;
	computerName: string;
	workgroup: string;
	userName: string;
	architecture: '32-bit' | '64-bit';
}

export interface ControlPanelInstalledProgram {
	id: string;
	name: string;
	publisher: string;
	version: string;
	sizeMb: number;
	installedOn: string;
}

export interface ControlPanelNetworkAdapter {
	id: string;
	name: string;
	type: 'ethernet' | 'wifi' | 'loopback';
	enabled: boolean;
	status: 'Connected' | 'Disabled' | 'Disconnected';
	ipv4: string;
	subnetMask: string;
	gateway: string;
	dns: string;
	macAddress: string;
	speedMbps: number;
}

export interface ControlPanelSettingsState {
	wallpaper: string;
	resolution: string;
	colorDepth: string;
	dpiScale: number;
	timeZone: string;
	ntpSyncEnabled: boolean;
	clockOffsetMs: number;
	volume: number;
	muted: boolean;
	soundScheme: string;
	playbackDevice: string;
	mouseSwapButtons: boolean;
	mouseDoubleClickSpeed: number;
	mousePointerSpeed: number;
	mousePointerScheme: string;
	keyboardRepeatDelay: number;
	keyboardRepeatRate: number;
	locale: string;
	keyboardLayout: string;
	powerPlan: 'balanced' | 'high-performance' | 'power-saver';
	displayOffMinutes: number;
	sleepMinutes: number;
	userName: string;
	accountType: 'Administrator' | 'Standard';
	uacLevel: number;
	envVars: Record<string, string>;
	installedPrograms: ControlPanelInstalledProgram[];
	networkAdapters: ControlPanelNetworkAdapter[];
}

export interface CPlAppletTab {
	id: string;
	label: string;
	render?: (ctx: CPlAppletRenderContext) => HTMLElement;
}

export interface CPlAppletRenderContext {
	doc: Document;
	era: ControlPanelEra;
	applet: CPlAppletDefinition;
	subIndex: number;
	tabIndex: number;
	settings: ControlPanelSettingsState;
	systemInfo: ControlPanelSystemInfo;
	updateSetting: <K extends keyof ControlPanelSettingsState>(
		key: K,
		value: ControlPanelSettingsState[K],
	) => void;
	notifyStatus: (message: string) => void;
}

export interface CPlAppletDefinition {
	id: string;
	cplFile: string;
	canonicalName: string;
	name: string;
	eraNames?: Partial<Record<ControlPanelEra, string>>;
	description: string;
	category: ControlPanelCategoryId;
	// every category the item is filed under (System.ControlPanel.Category can list several)
	categories?: readonly ControlPanelCategoryId[];
	iconSvg: string;
	// icons extracted from the era's own module, 32x32 and 16x16
	iconUrl?: string;
	iconUrlSmall?: string;
	eraItem?: ControlPanelEraItem;
	aliases?: readonly string[];
	subApplets?: readonly string[];
	tabs: readonly CPlAppletTab[];
	eras?: readonly ControlPanelEra[];
	onCPlMessage?: (msg: number, lParam1: number, lParam2: unknown) => number;
	render?: (ctx: CPlAppletRenderContext) => HTMLElement;
}

export interface CPlInvokeOptions {
	era?: ControlPanelEraInput;
	subIndex?: number;
	tab?: number | string;
	params?: string;
}

export interface CPlInvokeResult {
	ok: boolean;
	applet: CPlAppletDefinition | null;
	subIndex: number;
	tabIndex: number;
	tabId: string | null;
	tabLabel: string | null;
	cplCount: number;
	cplReturnCode: number;
	error?: string;
}

export interface ControlPanelWindowOptions {
	document?: Document;
	registry?: ControlPanelRegistry;
	initialViewMode?: ControlPanelViewMode;
	initialApplet?: string;
	initialSubIndex?: number;
	initialTab?: number | string;
	initialSettings?: Partial<ControlPanelSettingsState>;
	systemInfo?: Partial<ControlPanelSystemInfo>;
	onSettingChange?: <K extends keyof ControlPanelSettingsState>(
		key: K,
		value: ControlPanelSettingsState[K],
		allSettings: ControlPanelSettingsState,
	) => void;
	onAppletOpen?: (result: CPlInvokeResult) => void;
	onClose?: () => void;
}

export interface ControlPanelHostState {
	era: ControlPanelEra;
	styleMode: ControlPanelStyleMode;
	viewMode: ControlPanelViewMode;
	searchQuery: string;
	activeCategory: ControlPanelCategoryId | null;
	activeAppletId: string | null;
	activeSubIndex: number;
	activeTabIndex: number;
	statusText: string;
}

export interface ControlPanelWindowHandle {
	readonly era: ControlPanelEra;
	readonly styleMode: ControlPanelStyleMode;
	readonly element: HTMLElement | null;
	readonly registry: ControlPanelRegistry;
	getViewMode(): ControlPanelViewMode;
	setViewMode(mode: ControlPanelViewMode): void;
	toggleClassicView(): ControlPanelViewMode;
	selectCategory(category: ControlPanelCategoryId | null): void;
	openApplet(query: string, subIndex?: number, tab?: number | string): CPlInvokeResult;
	openHome(): void;
	setSearchQuery(query: string): CPlAppletDefinition[];
	listVisibleApplets(): CPlAppletDefinition[];
	getState(): ControlPanelHostState;
	getSettings(): ControlPanelSettingsState;
	updateSetting<K extends keyof ControlPanelSettingsState>(
		key: K,
		value: ControlPanelSettingsState[K],
	): void;
	destroy(): void;
}

// ============================================================================
// Era Normalization & Metadata Helpers
// ============================================================================

export function normalizeControlPanelEra(era: ControlPanelEraInput): ControlPanelEra {
	const key = String(era).trim().toLowerCase().replace(/[\s._-]+/g, '');
	switch (key) {
		case 'win95':
		case '95':
		case 'windows95':
			return 'win95';
		case 'win98':
		case '98':
		case 'windows98':
			return 'win98';
		case 'winme':
		case 'me':
		case 'windowsme':
			return 'winme';
		case 'winnt4':
		case 'nt4':
		case 'nt40':
		case 'windowsnt4':
			return 'winnt4';
		case 'win2k':
		case '2k':
		case 'win2000':
		case 'windows2000':
			return 'win2k';
		case 'winxp':
		case 'xp':
		case 'windowsxp':
			return 'winxp';
		case 'win7':
		case '7':
		case 'windows7':
		case 'vista':
		case 'winvista':
			return 'win7';
		case 'win81':
		case '81':
		case 'win8':
		case 'windows81':
			return 'win81';
		case 'win10':
		case '10':
		case 'windows10':
			return 'win10';
		case 'win11':
		case '11':
		case 'windows11':
			return 'win11';
		default:
			return 'winxp';
	}
}

export function resolveControlPanelStyleMode(era: ControlPanelEraInput): ControlPanelStyleMode {
	const norm = normalizeControlPanelEra(era);
	switch (norm) {
		case 'win95':
		case 'win98':
		case 'winme':
		case 'winnt4':
		case 'win2k':
			return 'classic';
		case 'winxp':
			return 'xp-luna';
		case 'win7':
			return 'win7-aero';
		case 'win81':
			return 'win81-metro';
		case 'win10':
			return 'win10-fluent';
		case 'win11':
			return 'win11-mica';
	}
}

export function getDefaultViewModeForEra(era: ControlPanelEraInput): ControlPanelViewMode {
	const style = resolveControlPanelStyleMode(era);
	if (style === 'classic') return 'classic';
	return 'category';
}

export function getAvailableViewModesForEra(era: ControlPanelEraInput): readonly ControlPanelViewMode[] {
	const style = resolveControlPanelStyleMode(era);
	if (style === 'classic') return ['classic', 'small-icons'];
	if (style === 'xp-luna') return ['category', 'classic'];
	return ['category', 'large-icons', 'small-icons'];
}

export function getDefaultSystemInfoForEra(era: ControlPanelEraInput): ControlPanelSystemInfo {
	const norm = normalizeControlPanelEra(era);
	const base = {
		processor: 'Intel Pentium / x86 Compatible @ 2.40 GHz',
		memoryMb: 1024,
		computerName: 'VIBEOS-PC',
		workgroup: 'WORKGROUP',
		userName: 'Administrator',
		architecture: '32-bit' as '32-bit' | '64-bit',
	};
	switch (norm) {
		case 'win95':
			return { ...base, osName: 'Microsoft Windows 95', osVersion: '4.00.950', buildNumber: '950', servicePack: 'OSR2', edition: 'Windows 95', memoryMb: 64 };
		case 'win98':
			return { ...base, osName: 'Microsoft Windows 98', osVersion: '4.10.2222 A', buildNumber: '2222', servicePack: 'Second Edition', edition: 'Windows 98 SE', memoryMb: 128 };
		case 'winme':
			return { ...base, osName: 'Microsoft Windows Millennium Edition', osVersion: '4.90.3000', buildNumber: '3000', servicePack: '', edition: 'Windows Me', memoryMb: 256 };
		case 'winnt4':
			return { ...base, osName: 'Microsoft Windows NT Workstation', osVersion: '4.00.1381', buildNumber: '1381', servicePack: 'Service Pack 6a', edition: 'Workstation', memoryMb: 256 };
		case 'win2k':
			return { ...base, osName: 'Microsoft Windows 2000 Professional', osVersion: '5.00.2195', buildNumber: '2195', servicePack: 'Service Pack 4', edition: 'Professional', memoryMb: 512 };
		case 'winxp':
			return { ...base, osName: 'Microsoft Windows XP Professional', osVersion: '5.1.2600', buildNumber: '2600', servicePack: 'Service Pack 3', edition: 'Professional', memoryMb: 1024 };
		case 'win7':
			return { ...base, osName: 'Windows 7 Professional', osVersion: '6.1.7601', buildNumber: '7601', servicePack: 'Service Pack 1', edition: 'Professional', memoryMb: 4096, architecture: '64-bit' };
		case 'win81':
			return { ...base, osName: 'Windows 8.1 Pro', osVersion: '6.3.9600', buildNumber: '9600', servicePack: '', edition: 'Pro', memoryMb: 4096, architecture: '64-bit' };
		case 'win10':
			return { ...base, osName: 'Windows 10 Pro', osVersion: '10.0.19045', buildNumber: '19045', servicePack: '22H2', edition: 'Pro', memoryMb: 8192, architecture: '64-bit' };
		case 'win11':
			return { ...base, osName: 'Windows 11 Pro', osVersion: '10.0.22631', buildNumber: '22631', servicePack: '23H2', edition: 'Pro', memoryMb: 16384, architecture: '64-bit' };
	}
}

export function createDefaultControlPanelSettings(era: ControlPanelEraInput): ControlPanelSettingsState {
	const norm = normalizeControlPanelEra(era);
	const defaultWallpaper =
		norm === 'winxp'
			? 'Bliss'
			: norm === 'win7'
				? 'Harmony (Aero)'
				: norm === 'win10'
					? 'Windows Hero'
					: norm === 'win11'
						? 'Bloom (Mica)'
						: 'Teal Classic';
	return {
		wallpaper: defaultWallpaper,
		resolution: norm === 'win95' || norm === 'win98' || norm === 'winnt4' ? '800 x 600' : '1024 x 768',
		colorDepth: '32-bit (True Color)',
		dpiScale: 100,
		timeZone: '(UTC+00:00) Coordinated Universal Time',
		ntpSyncEnabled: true,
		clockOffsetMs: 0,
		volume: 75,
		muted: false,
		soundScheme: 'Windows Default',
		playbackDevice: 'vibeOS Virtual Audio Output',
		mouseSwapButtons: false,
		mouseDoubleClickSpeed: 5,
		mousePointerSpeed: 6,
		mousePointerScheme: 'Windows Default (system scheme)',
		keyboardRepeatDelay: 2,
		keyboardRepeatRate: 24,
		locale: 'English (United States)',
		keyboardLayout: 'US',
		powerPlan: 'balanced',
		displayOffMinutes: 15,
		sleepMinutes: 30,
		userName: 'Administrator',
		accountType: 'Administrator',
		uacLevel: 2,
		envVars: {
			OS: 'Windows_NT',
			SystemRoot: 'C:\\Windows',
			SystemDrive: 'C:',
			TEMP: 'C:\\Windows\\Temp',
			PATH: 'C:\\Windows\\system32;C:\\Windows;C:\\Windows\\System32\\Wbem',
			USERNAME: 'Administrator',
			COMPUTERNAME: 'VIBEOS-PC',
		},
		installedPrograms: [
			{ id: 'notepad', name: 'Windows Accessories', publisher: 'Microsoft Corporation', version: '1.0', sizeMb: 4.2, installedOn: '2026-01-15' },
			{ id: 'ie', name: 'Internet Explorer / Stomp Browser', publisher: 'Microsoft Corporation', version: '8.0', sizeMb: 28.5, installedOn: '2026-01-15' },
			{ id: 'vcredist', name: 'Microsoft Visual C++ Redistributable', publisher: 'Microsoft Corporation', version: '14.38.33135', sizeMb: 22.1, installedOn: '2026-02-01' },
			{ id: '7zip', name: '7-Zip File Manager', publisher: 'Igor Pavlov', version: '23.01', sizeMb: 5.4, installedOn: '2026-03-10' },
		],
		networkAdapters: [
			{
				id: 'eth0',
				name: 'Local Area Connection',
				type: 'ethernet',
				enabled: true,
				status: 'Connected',
				ipv4: '10.0.2.15',
				subnetMask: '255.255.255.0',
				gateway: '10.0.2.2',
				dns: '1.1.1.1',
				macAddress: '52-54-00-12-34-56',
				speedMbps: 1000,
			},
			{
				id: 'wlan0',
				name: 'Wireless Network Connection',
				type: 'wifi',
				enabled: false,
				status: 'Disabled',
				ipv4: '0.0.0.0',
				subnetMask: '0.0.0.0',
				gateway: '0.0.0.0',
				dns: '0.0.0.0',
				macAddress: '52-54-00-AB-CD-EF',
				speedMbps: 300,
			},
		],
	};
}

// ============================================================================
// Inline SVG Icons (Zero External Dependencies)
// ============================================================================

function svgUri(body: string): string {
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${body}</svg>`;
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const ICONS = {
	display: svgUri(
		'<rect x="3" y="4" width="26" height="19" rx="2" fill="#3a6ea5" stroke="#1b3a5c" stroke-width="2"/>' +
		'<rect x="6" y="7" width="20" height="13" fill="#7fc8f8"/>' +
		'<circle cx="12" cy="12" r="2.5" fill="#ffe066"/>' +
		'<path d="M6 20 L13 13 L18 17 L22 14 L26 20 Z" fill="#4f9d69"/>' +
		'<rect x="13" y="23" width="6" height="3" fill="#666"/>' +
		'<rect x="9" y="26" width="14" height="2.5" rx="1" fill="#444"/>',
	),
	timedate: svgUri(
		'<circle cx="16" cy="16" r="12" fill="#f7f9fc" stroke="#2d5a88" stroke-width="2.5"/>' +
		'<circle cx="16" cy="16" r="1.5" fill="#2d5a88"/>' +
		'<line x1="16" y1="16" x2="16" y2="8.5" stroke="#1b3a5c" stroke-width="2" stroke-linecap="round"/>' +
		'<line x1="16" y1="16" x2="22" y2="16" stroke="#c0392b" stroke-width="1.8" stroke-linecap="round"/>',
	),
	system: svgUri(
		'<rect x="4" y="5" width="24" height="16" rx="2" fill="#2b579a" stroke="#18325a" stroke-width="2"/>' +
		'<rect x="7" y="8" width="18" height="10" fill="#dbe9ff"/>' +
		'<rect x="3" y="22" width="26" height="5" rx="1" fill="#bfc5cc" stroke="#555" stroke-width="1.5"/>' +
		'<circle cx="24" cy="24.5" r="1.2" fill="#2ecc71"/>',
	),
	programs: svgUri(
		'<rect x="5" y="6" width="22" height="20" rx="2" fill="#f2c94c" stroke="#9b7313" stroke-width="2"/>' +
		'<path d="M5 12 H27" stroke="#9b7313" stroke-width="2"/>' +
		'<rect x="11" y="15" width="10" height="7" fill="#fff" stroke="#9b7313" stroke-width="1.5"/>',
	),
	sound: svgUri(
		'<polygon points="5,12 11,12 18,6 18,26 11,20 5,20" fill="#4a7ab5" stroke="#1f3b5c" stroke-width="1.8" stroke-linejoin="round"/>' +
		'<path d="M21 11 C24 13.5 24 18.5 21 21" fill="none" stroke="#2e8b57" stroke-width="2.2" stroke-linecap="round"/>' +
		'<path d="M24.5 8 C29 12 29 20 24.5 24" fill="none" stroke="#2e8b57" stroke-width="2.2" stroke-linecap="round"/>',
	),
	mouse: svgUri(
		'<rect x="9" y="5" width="14" height="22" rx="7" fill="#eceff4" stroke="#4c566a" stroke-width="2"/>' +
		'<line x1="16" y1="5" x2="16" y2="14" stroke="#4c566a" stroke-width="1.8"/>' +
		'<line x1="9" y1="14" x2="23" y2="14" stroke="#4c566a" stroke-width="1.8"/>' +
		'<rect x="14.7" y="8" width="2.6" height="4.5" rx="1" fill="#5e81ac"/>',
	),
	network: svgUri(
		'<circle cx="16" cy="16" r="11" fill="#d9ecff" stroke="#1e5fa8" stroke-width="2"/>' +
		'<ellipse cx="16" cy="16" rx="5" ry="11" fill="none" stroke="#1e5fa8" stroke-width="1.6"/>' +
		'<line x1="5" y1="16" x2="27" y2="16" stroke="#1e5fa8" stroke-width="1.6"/>' +
		'<line x1="7" y1="10.5" x2="25" y2="10.5" stroke="#1e5fa8" stroke-width="1.4"/>' +
		'<line x1="7" y1="21.5" x2="25" y2="21.5" stroke="#1e5fa8" stroke-width="1.4"/>',
	),
	region: svgUri(
		'<circle cx="16" cy="16" r="11" fill="#98d8aa" stroke="#2a6f47" stroke-width="2"/>' +
		'<path d="M10 11 Q15 8 19 13 Q23 16 18 22 Q13 24 10 18 Z" fill="#2a6f47"/>',
	),
	power: svgUri(
		'<rect x="6" y="9" width="18" height="14" rx="2" fill="#27ae60" stroke="#186a3b" stroke-width="2"/>' +
		'<rect x="24" y="13" width="3" height="6" rx="1" fill="#186a3b"/>' +
		'<polygon points="16,11 11,17 15,17 14,21 19,15 15,15" fill="#f9e79f"/>',
	),
	users: svgUri(
		'<circle cx="13" cy="11" r="4.5" fill="#4a7ab5" stroke="#1f3b5c" stroke-width="1.6"/>' +
		'<path d="M5 25 C5 19.5 21 19.5 21 25 Z" fill="#4a7ab5" stroke="#1f3b5c" stroke-width="1.6"/>' +
		'<circle cx="22" cy="12" r="3.5" fill="#7aa6d6" stroke="#1f3b5c" stroke-width="1.4"/>' +
		'<path d="M18 25 C18 20.5 28 20.5 28 25 Z" fill="#7aa6d6" stroke="#1f3b5c" stroke-width="1.4"/>',
	),
};

// ============================================================================
// Category Metadata
// ============================================================================

export const CONTROL_PANEL_CATEGORIES: readonly ControlPanelCategoryMeta[] = [
	{
		id: 'system-security',
		label: 'System and Security',
		xpLabel: 'Performance and Maintenance',
		description: 'Review your computer status, system properties, and power options.',
		iconSvg: ICONS.system,
	},
	{
		id: 'network-internet',
		label: 'Network and Internet',
		xpLabel: 'Network and Internet Connections',
		description: 'View network status, adapters, and connection settings.',
		iconSvg: ICONS.network,
	},
	{
		id: 'hardware-sound',
		label: 'Hardware and Sound',
		xpLabel: 'Hardware and Sound',
		eras: ['win7', 'win81', 'win10', 'win11'],
		description: 'Adjust system volume, audio devices, mouse, and keyboard settings.',
		iconSvg: ICONS.sound,
	},
	{
		id: 'printers-hardware',
		label: 'Printers and Other Hardware',
		xpLabel: 'Printers and Other Hardware',
		eras: ['winxp'],
		description: 'Printers, scanners, cameras, mouse, keyboard and other hardware.',
		iconSvg: ICONS.mouse,
	},
	{
		id: 'sounds',
		label: 'Sounds, Speech, and Audio Devices',
		xpLabel: 'Sounds, Speech, and Audio Devices',
		eras: ['winxp'],
		description: 'Sound schemes, speakers and recording devices.',
		iconSvg: ICONS.sound,
	},
	{
		id: 'programs',
		label: 'Programs',
		xpLabel: 'Add or Remove Programs',
		description: 'View or uninstall installed applications and Windows features.',
		iconSvg: ICONS.programs,
	},
	{
		id: 'user-accounts',
		label: 'User Accounts',
		xpLabel: 'User Accounts',
		eraLabels: { win7: 'User Accounts and Family Safety' },
		description: 'Change user account settings, account type, and passwords.',
		iconSvg: ICONS.users,
	},
	{
		id: 'appearance',
		label: 'Appearance and Personalization',
		xpLabel: 'Appearance and Themes',
		description: 'Change desktop wallpaper, screen resolution, and display scaling.',
		iconSvg: ICONS.display,
	},
	{
		id: 'clock-region',
		label: 'Clock, Language, and Region',
		xpLabel: 'Date, Time, Language, and Regional Options',
		eraLabels: { win10: 'Clock and Region', win11: 'Clock and Region' },
		description: 'Change date, time, time zone, region formats, and keyboard layout.',
		iconSvg: ICONS.timedate,
	},
	{
		id: 'accessibility',
		label: 'Accessibility Options',
		xpLabel: 'Accessibility Options',
		eras: ['winxp'],
		description: 'Settings for vision, hearing and mobility.',
		iconSvg: ICONS.users,
	},
	{
		id: 'security-center',
		label: 'Security Center',
		xpLabel: 'Security Center',
		eras: ['winxp'],
		description: 'Security settings and Automatic Updates.',
		iconSvg: ICONS.system,
	},
	{
		id: 'ease-of-access',
		label: 'Ease of Access',
		xpLabel: 'Ease of Access',
		eras: ['win7', 'win81', 'win10', 'win11'],
		description: 'Let Windows suggest settings and optimize visual display.',
		iconSvg: ICONS.users,
	},
	{
		id: 'other',
		label: 'Other Control Panel Options',
		xpLabel: 'Other Control Panel Options',
		eras: [],
		description: 'Items the category view does not file under a category.',
		iconSvg: ICONS.system,
	},
];

// category view order: XP lists its nine categories top to bottom, Vista and later
// read left to right across two columns
const CATEGORY_ORDER_XP: readonly ControlPanelCategoryId[] = [
	'appearance',
	'printers-hardware',
	'network-internet',
	'user-accounts',
	'programs',
	'clock-region',
	'sounds',
	'accessibility',
	'system-security',
	'security-center',
];
const CATEGORY_ORDER_MODERN: readonly ControlPanelCategoryId[] = [
	'system-security',
	'user-accounts',
	'network-internet',
	'appearance',
	'hardware-sound',
	'clock-region',
	'programs',
	'ease-of-access',
];

export function getControlPanelCategoriesForEra(era: ControlPanelEraInput): ControlPanelCategoryMeta[] {
	const norm = normalizeControlPanelEra(era);
	const order = norm === 'winxp' ? CATEGORY_ORDER_XP : CATEGORY_ORDER_MODERN;
	return order
		.map((id) => CONTROL_PANEL_CATEGORIES.find((c) => c.id === id))
		.filter((c): c is ControlPanelCategoryMeta => c != null && (!c.eras || c.eras.includes(norm)));
}

export function getControlPanelCategoryLabel(cat: ControlPanelCategoryMeta, era: ControlPanelEraInput): string {
	const norm = normalizeControlPanelEra(era);
	if (norm === 'winxp') return cat.xpLabel;
	return cat.eraLabels?.[norm] ?? cat.label;
}

// System.ControlPanel.Category values: XP files items into its own nine categories plus
// Security Center; Vista and later use 1 to 10 with 4 and 10 folded into their parents
const XP_CATEGORY_IDS: Record<number, ControlPanelCategoryId> = {
	1: 'appearance',
	2: 'printers-hardware',
	3: 'network-internet',
	4: 'sounds',
	5: 'system-security',
	6: 'clock-region',
	7: 'accessibility',
	8: 'programs',
	9: 'user-accounts',
	10: 'security-center',
};
const MODERN_CATEGORY_IDS: Record<number, ControlPanelCategoryId> = {
	1: 'appearance',
	2: 'hardware-sound',
	3: 'network-internet',
	4: 'hardware-sound',
	5: 'system-security',
	6: 'clock-region',
	7: 'ease-of-access',
	8: 'programs',
	9: 'user-accounts',
	10: 'system-security',
};

function eraItemCategories(era: ControlPanelEra, item: ControlPanelEraItem): ControlPanelCategoryId[] {
	const table = era === 'winxp' ? XP_CATEGORY_IDS : MODERN_CATEGORY_IDS;
	const out: ControlPanelCategoryId[] = [];
	for (const n of item.category) {
		const id = table[n];
		if (id && !out.includes(id)) out.push(id);
	}
	return out.length > 0 ? out : ['other'];
}

// built-in applet whose pages an era item opens, and the page it starts on
const ERA_ITEM_BUILT_IN: Record<string, readonly [string, number]> = {
	'desk.cpl': ['desk.cpl', 0],
	'Microsoft.Display': ['desk.cpl', 0],
	'Microsoft.Personalization': ['desk.cpl', 0],
	'timedate.cpl': ['timedate.cpl', 0],
	'Microsoft.DateAndTime': ['timedate.cpl', 0],
	'sysdm.cpl': ['sysdm.cpl', 0],
	'Microsoft.System': ['sysdm.cpl', 0],
	'appwiz.cpl': ['appwiz.cpl', 0],
	'Microsoft.ProgramsAndFeatures': ['appwiz.cpl', 0],
	'mmsys.cpl': ['mmsys.cpl', 0],
	'Microsoft.Sound': ['mmsys.cpl', 0],
	'main.cpl': ['main.cpl', 0],
	'main.cpl,@1': ['main.cpl', 1],
	'Microsoft.Mouse': ['main.cpl', 0],
	'Microsoft.Keyboard': ['main.cpl', 1],
	'ncpa.cpl': ['ncpa.cpl', 0],
	'netcpl.cpl': ['ncpa.cpl', 0],
	'{7007ACC7-3202-11D1-AAD2-00805FC1270E}': ['ncpa.cpl', 0],
	'Microsoft.NetworkAndSharingCenter': ['ncpa.cpl', 0],
	'intl.cpl': ['intl.cpl', 0],
	'Microsoft.RegionAndLanguage': ['intl.cpl', 0],
	'powercfg.cpl': ['powercfg.cpl', 0],
	'Microsoft.PowerOptions': ['powercfg.cpl', 0],
	'password.cpl': ['useraccounts', 0],
	'{7A9D77BD-5403-11d2-8785-2E0420524153}': ['useraccounts', 0],
	'Microsoft.UserAccounts': ['useraccounts', 0],
};

export function eraItemAppletId(item: ControlPanelEraItem): string {
	if (item.module) return item.applet ? `${item.module},@${item.applet}` : item.module;
	return item.canonicalName ?? item.clsid ?? item.id;
}

// ============================================================================
// DOM Helper Utilities for Built-In Applet UIs
// ============================================================================

function el<K extends keyof HTMLElementTagNameMap>(
	doc: Document,
	tag: K,
	className?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = doc.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

function makeFieldRow(doc: Document, labelText: string, control: HTMLElement): HTMLElement {
	const row = el(doc, 'div', 'vcp-field-row');
	const lbl = el(doc, 'label', 'vcp-field-label', labelText);
	row.appendChild(lbl);
	row.appendChild(control);
	return row;
}

function makeSelect(
	doc: Document,
	options: readonly string[],
	selected: string,
	onChange: (value: string) => void,
): HTMLSelectElement {
	const select = el(doc, 'select', 'vcp-select');
	for (const optVal of options) {
		const opt = el(doc, 'option', undefined, optVal);
		opt.value = optVal;
		if (optVal === selected) opt.selected = true;
		select.appendChild(opt);
	}
	select.addEventListener('change', () => onChange(select.value));
	return select;
}

// ============================================================================
// Built-In .cpl Applets
// ============================================================================

export function createBuiltInApplets(): CPlAppletDefinition[] {
	return [
		{
			id: 'desk.cpl',
			cplFile: 'desk.cpl',
			canonicalName: 'Microsoft.Display',
			name: 'Display',
			eraNames: {
				win95: 'Display',
				win98: 'Display',
				winme: 'Display',
				winnt4: 'Display',
				win2k: 'Display',
				winxp: 'Display',
				win7: 'Display',
				win81: 'Display',
				win10: 'Display',
				win11: 'Display',
			},
			description: 'Change the appearance of your desktop, wallpaper, and screen resolution.',
			category: 'appearance',
			iconSvg: ICONS.display,
			aliases: ['desk', 'display', 'personalization', 'themes'],
			subApplets: ['Display Properties'],
			tabs: [
				{
					id: 'background',
					label: 'Desktop',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const preview = el(ctx.doc, 'div', 'vcp-display-preview', `Wallpaper: ${ctx.settings.wallpaper}`);
						wrap.appendChild(preview);
						const wpSelect = makeSelect(
							ctx.doc,
							['Teal Classic', 'Bliss', 'Harmony (Aero)', 'Windows Hero', 'Bloom (Mica)', 'Solid Navy', 'Midnight Grid'],
							ctx.settings.wallpaper,
							(v) => {
								ctx.updateSetting('wallpaper', v);
								preview.textContent = `Wallpaper: ${v}`;
								ctx.notifyStatus(`Wallpaper set to ${v}`);
							},
						);
						wrap.appendChild(makeFieldRow(ctx.doc, 'Background wallpaper:', wpSelect));
						return wrap;
					},
				},
				{
					id: 'settings',
					label: 'Settings',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const resSelect = makeSelect(
							ctx.doc,
							['640 x 480', '800 x 600', '1024 x 768', '1280 x 720', '1366 x 768', '1920 x 1080'],
							ctx.settings.resolution,
							(v) => {
								ctx.updateSetting('resolution', v);
								ctx.notifyStatus(`Resolution set to ${v}`);
							},
						);
						const colorSelect = makeSelect(
							ctx.doc,
							['16-bit (High Color)', '24-bit (True Color)', '32-bit (True Color)'],
							ctx.settings.colorDepth,
							(v) => ctx.updateSetting('colorDepth', v),
						);
						const dpiSelect = makeSelect(
							ctx.doc,
							['100%', '125%', '150%'],
							`${ctx.settings.dpiScale}%`,
							(v) => ctx.updateSetting('dpiScale', Number.parseInt(v, 10) || 100),
						);
						wrap.appendChild(makeFieldRow(ctx.doc, 'Screen resolution:', resSelect));
						wrap.appendChild(makeFieldRow(ctx.doc, 'Color quality:', colorSelect));
						wrap.appendChild(makeFieldRow(ctx.doc, 'DPI scaling:', dpiSelect));
						return wrap;
					},
				},
			],
		},
		{
			id: 'timedate.cpl',
			cplFile: 'timedate.cpl',
			canonicalName: 'Microsoft.DateAndTime',
			name: 'Date and Time',
			description: 'Set the date, time, and time zone for your computer.',
			category: 'clock-region',
			iconSvg: ICONS.timedate,
			aliases: ['timedate', 'date', 'time', 'clock'],
			subApplets: ['Date and Time Properties'],
			tabs: [
				{
					id: 'datetime',
					label: 'Date & Time',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const now = new Date(Date.now() + ctx.settings.clockOffsetMs);
						const clockBox = el(ctx.doc, 'div', 'vcp-info-box', `Current system time: ${now.toLocaleString()}`);
						wrap.appendChild(clockBox);
						const offsetInput = el(ctx.doc, 'input', 'vcp-input');
						offsetInput.type = 'number';
						offsetInput.value = String(Math.round(ctx.settings.clockOffsetMs / 60_000));
						offsetInput.addEventListener('change', () => {
							const mins = Number.parseInt(offsetInput.value, 10) || 0;
							ctx.updateSetting('clockOffsetMs', mins * 60_000);
							clockBox.textContent = `Current system time: ${new Date(Date.now() + mins * 60_000).toLocaleString()}`;
						});
						wrap.appendChild(makeFieldRow(ctx.doc, 'Clock offset (minutes):', offsetInput));
						return wrap;
					},
				},
				{
					id: 'timezone',
					label: 'Time Zone',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const tzSelect = makeSelect(
							ctx.doc,
							[
								'(UTC-08:00) Pacific Time (US & Canada)',
								'(UTC-05:00) Eastern Time (US & Canada)',
								'(UTC+00:00) Coordinated Universal Time',
								'(UTC+01:00) Central European Time',
								'(UTC+09:00) Osaka, Sapporo, Tokyo',
							],
							ctx.settings.timeZone,
							(v) => ctx.updateSetting('timeZone', v),
						);
						wrap.appendChild(makeFieldRow(ctx.doc, 'Time zone:', tzSelect));
						const ntpCheck = el(ctx.doc, 'input');
						ntpCheck.type = 'checkbox';
						ntpCheck.checked = ctx.settings.ntpSyncEnabled;
						ntpCheck.addEventListener('change', () => ctx.updateSetting('ntpSyncEnabled', ntpCheck.checked));
						wrap.appendChild(makeFieldRow(ctx.doc, 'Automatically synchronize with time.windows.com:', ntpCheck));
						return wrap;
					},
				},
			],
		},
		{
			id: 'sysdm.cpl',
			cplFile: 'sysdm.cpl',
			canonicalName: 'Microsoft.System',
			name: 'System',
			description: 'View information about your computer, OS version, CPU, RAM, and environment variables.',
			category: 'system-security',
			iconSvg: ICONS.system,
			aliases: ['sysdm', 'system', 'sysprops', 'environment'],
			subApplets: ['System Properties'],
			tabs: [
				{
					id: 'general',
					label: 'General',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const info = ctx.systemInfo;
						const lines = [
							`System: ${info.osName} (${info.architecture})`,
							`Version: ${info.osVersion} (Build ${info.buildNumber})${info.servicePack ? ` ${info.servicePack}` : ''}`,
							`Processor: ${info.processor}`,
							`Installed Memory (RAM): ${info.memoryMb >= 1024 ? `${(info.memoryMb / 1024).toFixed(1)} GB` : `${info.memoryMb} MB`}`,
							`Computer Name: ${info.computerName} (${info.workgroup})`,
						];
						for (const line of lines) {
							wrap.appendChild(el(ctx.doc, 'div', 'vcp-sys-line', line));
						}
						return wrap;
					},
				},
				{
					id: 'computer-name',
					label: 'Computer Name',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						wrap.appendChild(el(ctx.doc, 'div', 'vcp-sys-line', `Full computer name: ${ctx.systemInfo.computerName}`));
						wrap.appendChild(el(ctx.doc, 'div', 'vcp-sys-line', `Workgroup: ${ctx.systemInfo.workgroup}`));
						return wrap;
					},
				},
				{
					id: 'hardware',
					label: 'Hardware',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						wrap.appendChild(el(ctx.doc, 'div', 'vcp-sys-line', `CPU: ${ctx.systemInfo.processor}`));
						wrap.appendChild(el(ctx.doc, 'div', 'vcp-sys-line', 'Display Adapter: vibeOS Virtual SVGA / DWM'));
						wrap.appendChild(el(ctx.doc, 'div', 'vcp-sys-line', 'Audio Controller: vibeOS Virtual Audio'));
						return wrap;
					},
				},
				{
					id: 'advanced',
					label: 'Advanced',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						wrap.appendChild(el(ctx.doc, 'div', 'vcp-section-title', 'Environment Variables'));
						const list = el(ctx.doc, 'div', 'vcp-env-list');
						for (const [k, v] of Object.entries(ctx.settings.envVars)) {
							const row = el(ctx.doc, 'div', 'vcp-env-row');
							row.appendChild(el(ctx.doc, 'span', 'vcp-env-key', k));
							row.appendChild(el(ctx.doc, 'span', 'vcp-env-val', v));
							list.appendChild(row);
						}
						wrap.appendChild(list);
						return wrap;
					},
				},
			],
		},
		{
			id: 'appwiz.cpl',
			cplFile: 'appwiz.cpl',
			canonicalName: 'Microsoft.ProgramsAndFeatures',
			name: 'Programs and Features',
			eraNames: {
				win95: 'Add/Remove Programs',
				win98: 'Add/Remove Programs',
				winme: 'Add/Remove Programs',
				winnt4: 'Add/Remove Programs',
				win2k: 'Add/Remove Programs',
				winxp: 'Add or Remove Programs',
				win7: 'Programs and Features',
				win81: 'Programs and Features',
				win10: 'Programs and Features',
				win11: 'Programs and Features',
			},
			description: 'Install or remove programs and Windows components.',
			category: 'programs',
			iconSvg: ICONS.programs,
			aliases: ['appwiz', 'programs', 'addremove', 'uninstall'],
			subApplets: ['Programs and Features'],
			tabs: [
				{
					id: 'installed',
					label: 'Installed Programs',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const table = el(ctx.doc, 'div', 'vcp-list-table');
						for (const prog of ctx.settings.installedPrograms) {
							const row = el(ctx.doc, 'div', 'vcp-list-row');
							row.appendChild(el(ctx.doc, 'span', 'vcp-list-name', `${prog.name} (${prog.version})`));
							row.appendChild(el(ctx.doc, 'span', 'vcp-list-meta', `${prog.publisher} | ${prog.sizeMb.toFixed(1)} MB`));
							const btn = el(ctx.doc, 'button', 'vcp-btn', 'Uninstall');
							btn.type = 'button';
							btn.addEventListener('click', () => {
								const next = ctx.settings.installedPrograms.filter((p) => p.id !== prog.id);
								ctx.updateSetting('installedPrograms', next);
								row.remove();
								ctx.notifyStatus(`Uninstalled ${prog.name}`);
							});
							row.appendChild(btn);
							table.appendChild(row);
						}
						wrap.appendChild(table);
						return wrap;
					},
				},
			],
		},
		{
			id: 'mmsys.cpl',
			cplFile: 'mmsys.cpl',
			canonicalName: 'Microsoft.Sound',
			name: 'Sound',
			eraNames: {
				win95: 'Multimedia',
				win98: 'Multimedia',
				winme: 'Sounds and Multimedia',
				winnt4: 'Multimedia',
				win2k: 'Sounds and Multimedia',
				winxp: 'Sounds and Audio Devices',
				win7: 'Sound',
				win81: 'Sound',
				win10: 'Sound',
				win11: 'Sound',
			},
			description: 'Change sound scheme, volume level, and audio playback devices.',
			category: 'hardware-sound',
			iconSvg: ICONS.sound,
			aliases: ['mmsys', 'sound', 'audio', 'volume', 'multimedia'],
			subApplets: ['Sound Properties'],
			tabs: [
				{
					id: 'playback',
					label: 'Playback',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const vol = el(ctx.doc, 'input', 'vcp-range');
						vol.type = 'range';
						vol.min = '0';
						vol.max = '100';
						vol.value = String(ctx.settings.volume);
						const volLabel = el(ctx.doc, 'span', 'vcp-range-val', `${ctx.settings.volume}%`);
						vol.addEventListener('input', () => {
							const n = Number.parseInt(vol.value, 10) || 0;
							ctx.updateSetting('volume', n);
							volLabel.textContent = `${n}%`;
						});
						const volWrap = el(ctx.doc, 'div', 'vcp-inline-group');
						volWrap.appendChild(vol);
						volWrap.appendChild(volLabel);
						wrap.appendChild(makeFieldRow(ctx.doc, 'Master volume:', volWrap));

						const muteCheck = el(ctx.doc, 'input');
						muteCheck.type = 'checkbox';
						muteCheck.checked = ctx.settings.muted;
						muteCheck.addEventListener('change', () => ctx.updateSetting('muted', muteCheck.checked));
						wrap.appendChild(makeFieldRow(ctx.doc, 'Mute audio:', muteCheck));

						const devSelect = makeSelect(
							ctx.doc,
							['vibeOS Virtual Audio Output', 'Speakers (High Definition Audio)', 'Headphones (USB Audio)'],
							ctx.settings.playbackDevice,
							(v) => ctx.updateSetting('playbackDevice', v),
						);
						wrap.appendChild(makeFieldRow(ctx.doc, 'Default playback device:', devSelect));
						return wrap;
					},
				},
				{
					id: 'sounds',
					label: 'Sounds',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const schemeSelect = makeSelect(
							ctx.doc,
							['Windows Default', 'No Sounds', 'Classic Windows 98', 'Windows XP Default', 'Windows Aero'],
							ctx.settings.soundScheme,
							(v) => ctx.updateSetting('soundScheme', v),
						);
						wrap.appendChild(makeFieldRow(ctx.doc, 'Sound scheme:', schemeSelect));
						return wrap;
					},
				},
			],
		},
		{
			id: 'main.cpl',
			cplFile: 'main.cpl',
			canonicalName: 'Microsoft.Mouse',
			name: 'Mouse & Keyboard',
			eraNames: {
				win95: 'Mouse',
				win98: 'Mouse',
				winme: 'Mouse',
				winnt4: 'Mouse',
				win2k: 'Mouse',
				winxp: 'Mouse',
				win7: 'Mouse',
				win81: 'Mouse',
				win10: 'Mouse',
				win11: 'Mouse',
			},
			description: 'Customize mouse buttons, double-click speed, pointers, and keyboard repeat rate.',
			category: 'hardware-sound',
			iconSvg: ICONS.mouse,
			aliases: ['main', 'mouse', 'keyboard', 'pointers'],
			subApplets: ['Mouse', 'Keyboard'],
			tabs: [
				{
					id: 'mouse',
					label: 'Mouse',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const swapCheck = el(ctx.doc, 'input');
						swapCheck.type = 'checkbox';
						swapCheck.checked = ctx.settings.mouseSwapButtons;
						swapCheck.addEventListener('change', () => ctx.updateSetting('mouseSwapButtons', swapCheck.checked));
						wrap.appendChild(makeFieldRow(ctx.doc, 'Switch primary and secondary buttons:', swapCheck));

						const dbl = el(ctx.doc, 'input', 'vcp-range');
						dbl.type = 'range';
						dbl.min = '1';
						dbl.max = '10';
						dbl.value = String(ctx.settings.mouseDoubleClickSpeed);
						dbl.addEventListener('input', () => ctx.updateSetting('mouseDoubleClickSpeed', Number.parseInt(dbl.value, 10) || 5));
						wrap.appendChild(makeFieldRow(ctx.doc, 'Double-click speed:', dbl));

						const ptrSelect = makeSelect(
							ctx.doc,
							['Windows Default (system scheme)', 'Windows Classic', 'Windows Aero (system scheme)', 'Windows Inverted'],
							ctx.settings.mousePointerScheme,
							(v) => ctx.updateSetting('mousePointerScheme', v),
						);
						wrap.appendChild(makeFieldRow(ctx.doc, 'Pointer scheme:', ptrSelect));
						return wrap;
					},
				},
				{
					id: 'keyboard',
					label: 'Keyboard',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const delay = el(ctx.doc, 'input', 'vcp-range');
						delay.type = 'range';
						delay.min = '0';
						delay.max = '3';
						delay.value = String(ctx.settings.keyboardRepeatDelay);
						delay.addEventListener('input', () => ctx.updateSetting('keyboardRepeatDelay', Number.parseInt(delay.value, 10) || 2));
						wrap.appendChild(makeFieldRow(ctx.doc, 'Repeat delay:', delay));

						const rate = el(ctx.doc, 'input', 'vcp-range');
						rate.type = 'range';
						rate.min = '1';
						rate.max = '31';
						rate.value = String(ctx.settings.keyboardRepeatRate);
						rate.addEventListener('input', () => ctx.updateSetting('keyboardRepeatRate', Number.parseInt(rate.value, 10) || 24));
						wrap.appendChild(makeFieldRow(ctx.doc, 'Repeat rate:', rate));
						return wrap;
					},
				},
			],
		},
		{
			id: 'ncpa.cpl',
			cplFile: 'ncpa.cpl',
			canonicalName: 'Microsoft.NetworkConnections',
			name: 'Network Connections',
			description: 'View and configure network adapters, IPv4 addresses, and connection status.',
			category: 'network-internet',
			iconSvg: ICONS.network,
			aliases: ['ncpa', 'network', 'netconnections', 'adapters'],
			subApplets: ['Network Connections'],
			tabs: [
				{
					id: 'adapters',
					label: 'Adapters',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const table = el(ctx.doc, 'div', 'vcp-list-table');
						for (const adapter of ctx.settings.networkAdapters) {
							const row = el(ctx.doc, 'div', 'vcp-list-row');
							const statusSpan = el(
								ctx.doc,
								'span',
								'vcp-list-meta',
								`${adapter.status} | IPv4: ${adapter.ipv4} | ${adapter.speedMbps} Mbps`,
							);
							row.appendChild(el(ctx.doc, 'span', 'vcp-list-name', adapter.name));
							row.appendChild(statusSpan);
							const toggleBtn = el(ctx.doc, 'button', 'vcp-btn', adapter.enabled ? 'Disable' : 'Enable');
							toggleBtn.type = 'button';
							toggleBtn.addEventListener('click', () => {
								const nextAdapters = ctx.settings.networkAdapters.map((a) => {
									if (a.id !== adapter.id) return a;
									const enabled = !a.enabled;
									return {
										...a,
										enabled,
										status: (enabled ? 'Connected' : 'Disabled') as 'Connected' | 'Disabled',
										ipv4: enabled ? (a.id === 'eth0' ? '10.0.2.15' : '192.168.1.42') : '0.0.0.0',
									};
								});
								ctx.updateSetting('networkAdapters', nextAdapters);
								const updated = nextAdapters.find((a) => a.id === adapter.id);
								if (updated) {
									toggleBtn.textContent = updated.enabled ? 'Disable' : 'Enable';
									statusSpan.textContent = `${updated.status} | IPv4: ${updated.ipv4} | ${updated.speedMbps} Mbps`;
								}
							});
							row.appendChild(toggleBtn);
							table.appendChild(row);
						}
						wrap.appendChild(table);
						return wrap;
					},
				},
			],
		},
		{
			id: 'intl.cpl',
			cplFile: 'intl.cpl',
			canonicalName: 'Microsoft.RegionAndLanguage',
			name: 'Region and Language',
			eraNames: {
				win95: 'Regional Settings',
				win98: 'Regional Settings',
				winme: 'Regional Settings',
				winnt4: 'Regional Settings',
				win2k: 'Regional Options',
				winxp: 'Regional and Language Options',
				win7: 'Region and Language',
				win81: 'Region',
				win10: 'Region',
				win11: 'Region',
			},
			description: 'Customize display formats for dates, times, numbers, currency, and keyboard layout.',
			category: 'clock-region',
			iconSvg: ICONS.region,
			aliases: ['intl', 'region', 'language', 'regional'],
			subApplets: ['Region and Language'],
			tabs: [
				{
					id: 'formats',
					label: 'Formats',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const localeSelect = makeSelect(
							ctx.doc,
							['English (United States)', 'English (United Kingdom)', 'German (Germany)', 'French (France)', 'Japanese (Japan)'],
							ctx.settings.locale,
							(v) => ctx.updateSetting('locale', v),
						);
						const kbSelect = makeSelect(
							ctx.doc,
							['US', 'UK', 'DE', 'FR', 'JP'],
							ctx.settings.keyboardLayout,
							(v) => ctx.updateSetting('keyboardLayout', v),
						);
						wrap.appendChild(makeFieldRow(ctx.doc, 'Format locale:', localeSelect));
						wrap.appendChild(makeFieldRow(ctx.doc, 'Keyboard layout:', kbSelect));
						return wrap;
					},
				},
			],
		},
		{
			id: 'powercfg.cpl',
			cplFile: 'powercfg.cpl',
			canonicalName: 'Microsoft.PowerOptions',
			name: 'Power Options',
			description: 'Conserve energy or maximize performance by choosing a power plan.',
			category: 'system-security',
			iconSvg: ICONS.power,
			aliases: ['powercfg', 'power', 'battery'],
			subApplets: ['Power Options'],
			tabs: [
				{
					id: 'plans',
					label: 'Power Plans',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const planSelect = makeSelect(
							ctx.doc,
							['balanced', 'high-performance', 'power-saver'],
							ctx.settings.powerPlan,
							(v) => ctx.updateSetting('powerPlan', v as ControlPanelSettingsState['powerPlan']),
						);
						wrap.appendChild(makeFieldRow(ctx.doc, 'Preferred power plan:', planSelect));

						const dispInput = el(ctx.doc, 'input', 'vcp-input');
						dispInput.type = 'number';
						dispInput.min = '0';
						dispInput.value = String(ctx.settings.displayOffMinutes);
						dispInput.addEventListener('change', () =>
							ctx.updateSetting('displayOffMinutes', Math.max(0, Number.parseInt(dispInput.value, 10) || 0)),
						);
						wrap.appendChild(makeFieldRow(ctx.doc, 'Turn off display after (minutes, 0 = Never):', dispInput));

						const sleepInput = el(ctx.doc, 'input', 'vcp-input');
						sleepInput.type = 'number';
						sleepInput.min = '0';
						sleepInput.value = String(ctx.settings.sleepMinutes);
						sleepInput.addEventListener('change', () =>
							ctx.updateSetting('sleepMinutes', Math.max(0, Number.parseInt(sleepInput.value, 10) || 0)),
						);
						wrap.appendChild(makeFieldRow(ctx.doc, 'Put computer to sleep after (minutes, 0 = Never):', sleepInput));
						return wrap;
					},
				},
			],
		},
		{
			id: 'useraccounts',
			cplFile: 'nusrmgr.cpl',
			canonicalName: 'Microsoft.UserAccounts',
			name: 'User Accounts',
			description: 'Change user account settings, passwords, and User Account Control.',
			category: 'user-accounts',
			iconSvg: ICONS.users,
			aliases: ['nusrmgr.cpl', 'nusrmgr', 'userpasswords2', 'users', 'accounts'],
			subApplets: ['User Accounts'],
			tabs: [
				{
					id: 'account',
					label: 'User Profile',
					render: (ctx) => {
						const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
						const nameInput = el(ctx.doc, 'input', 'vcp-input');
						nameInput.type = 'text';
						nameInput.value = ctx.settings.userName;
						nameInput.addEventListener('change', () => ctx.updateSetting('userName', nameInput.value.trim() || 'Administrator'));
						wrap.appendChild(makeFieldRow(ctx.doc, 'Account name:', nameInput));

						const typeSelect = makeSelect(
							ctx.doc,
							['Administrator', 'Standard'],
							ctx.settings.accountType,
							(v) => ctx.updateSetting('accountType', v as 'Administrator' | 'Standard'),
						);
						wrap.appendChild(makeFieldRow(ctx.doc, 'Account type:', typeSelect));
						return wrap;
					},
				},
			],
		},
	];
}

// ============================================================================
// ControlPanelRegistry (CPlApplet Registration & Discovery)
// ============================================================================

export class ControlPanelRegistry {
	private readonly applets = new Map<string, CPlAppletDefinition>();
	private readonly lookupIndex = new Map<string, string>();
	private readonly builtInIds = new Set<string>();
	private readonly eraApplets = new Map<ControlPanelEra, CPlAppletDefinition[]>();
	private readonly includeEraItems: boolean;

	constructor(includeBuiltIns = true) {
		this.includeEraItems = includeBuiltIns;
		if (includeBuiltIns) {
			for (const applet of createBuiltInApplets()) {
				this.registerApplet(applet);
				this.builtInIds.add(this.normalizeKey(applet.id));
			}
		}
	}

	// The folder of an era lists the applets and namespace items found on that era's disk
	// (CONTROL_PANEL_ERA_ITEMS). Items vibeOS has pages for open the built-in applet's
	// tabs under the era's own name and icon; the rest open a General page with the
	// module's own description.
	listEraApplets(eraInput: ControlPanelEraInput): CPlAppletDefinition[] {
		const era = normalizeControlPanelEra(eraInput);
		if (!this.includeEraItems) return [];
		const cached = this.eraApplets.get(era);
		if (cached) return cached;
		const list: CPlAppletDefinition[] = [];
		for (const item of CONTROL_PANEL_ERA_ITEMS[era] ?? []) {
			const id = eraItemAppletId(item);
			const target =
				ERA_ITEM_BUILT_IN[id] ??
				(item.canonicalName ? ERA_ITEM_BUILT_IN[item.canonicalName] : undefined) ??
				(item.clsid ? ERA_ITEM_BUILT_IN[item.clsid] : undefined);
			const builtIn = target ? this.applets.get(this.normalizeKey(target[0])) : undefined;
			const categories = eraItemCategories(era, item);
			const tabs: CPlAppletTab[] = builtIn
				? builtIn.id === 'main.cpl'
					? [builtIn.tabs[target![1]] ?? builtIn.tabs[0]]
					: [...builtIn.tabs]
				: [
						{
							id: 'general',
							label: 'General',
							render: (ctx) => {
								const wrap = el(ctx.doc, 'div', 'vcp-applet-pane');
								wrap.appendChild(el(ctx.doc, 'p', 'vcp-list-meta', item.description));
								return wrap;
							},
						},
					];
			list.push({
				id,
				cplFile: item.module ?? id,
				canonicalName: item.canonicalName ?? builtIn?.canonicalName ?? id,
				name: item.name,
				description: item.description,
				category: categories[0],
				categories,
				iconSvg: builtIn?.iconSvg ?? '',
				iconUrl: item.icon32,
				iconUrlSmall: item.icon16,
				eraItem: item,
				aliases: [item.name, ...(item.module && !item.applet ? [item.module] : [])],
				subApplets: [item.name],
				tabs,
				eras: [era],
				onCPlMessage: builtIn?.onCPlMessage,
			});
		}
		this.eraApplets.set(era, list);
		return list;
	}

	private findEraApplet(query: string, era: ControlPanelEraInput, subIndex = 0): CPlAppletDefinition | undefined {
		const list = this.listEraApplets(era);
		if (list.length === 0) return undefined;
		const key = this.normalizeKey(query);
		const stem = key.endsWith('.cpl') ? key : `${key}.cpl`;
		// "main.cpl" with an applet index picks that CPlApplet entry of the module
		const byModule = list.filter((a) => a.eraItem?.module?.toLowerCase() === stem);
		if (byModule.length > 0) return byModule.find((a) => (a.eraItem?.applet ?? 0) === subIndex) ?? byModule[0];
		return list.find(
			(a) =>
				a.id.toLowerCase() === key ||
				a.name.toLowerCase() === key ||
				a.canonicalName.toLowerCase() === key ||
				a.eraItem?.id === key ||
				a.eraItem?.clsid?.toLowerCase() === key,
		);
	}

	private normalizeKey(raw: string): string {
		const trimmed = raw.trim().toLowerCase();
		const lastSlash = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
		return lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
	}

	registerApplet(applet: CPlAppletDefinition): void {
		const idKey = this.normalizeKey(applet.id);
		this.applets.set(idKey, applet);

		const keys = new Set<string>([
			idKey,
			this.normalizeKey(applet.cplFile),
			this.normalizeKey(applet.canonicalName),
			this.normalizeKey(applet.name),
		]);
		if (applet.cplFile.toLowerCase().endsWith('.cpl')) {
			keys.add(this.normalizeKey(applet.cplFile.slice(0, -4)));
		}
		if (applet.aliases) {
			for (const alias of applet.aliases) {
				keys.add(this.normalizeKey(alias));
			}
		}
		for (const k of keys) {
			this.lookupIndex.set(k, idKey);
		}
	}

	unregisterApplet(idOrCpl: string): boolean {
		const found = this.getApplet(idOrCpl);
		if (!found) return false;
		const idKey = this.normalizeKey(found.id);
		this.applets.delete(idKey);
		for (const [k, v] of this.lookupIndex.entries()) {
			if (v === idKey) this.lookupIndex.delete(k);
		}
		return true;
	}

	getApplet(query: string, era?: ControlPanelEraInput, subIndex = 0): CPlAppletDefinition | undefined {
		if (era !== undefined) {
			const eraHit = this.findEraApplet(query, era, subIndex);
			if (eraHit) return eraHit;
		}
		const key = this.normalizeKey(query);
		const directId = this.lookupIndex.get(key);
		if (directId) return this.applets.get(directId);
		if (key.endsWith('.cpl')) {
			const stemId = this.lookupIndex.get(key.slice(0, -4));
			if (stemId) return this.applets.get(stemId);
		} else {
			const cplId = this.lookupIndex.get(`${key}.cpl`);
			if (cplId) return this.applets.get(cplId);
		}
		return undefined;
	}

	getAppletDisplayName(applet: CPlAppletDefinition, era: ControlPanelEraInput): string {
		const norm = normalizeControlPanelEra(era);
		return applet.eraNames?.[norm] ?? applet.name;
	}

	listApplets(era?: ControlPanelEraInput): CPlAppletDefinition[] {
		const norm = era !== undefined ? normalizeControlPanelEra(era) : null;
		const eraList = norm ? this.listEraApplets(norm) : [];
		const out: CPlAppletDefinition[] = [...eraList];
		for (const [key, applet] of this.applets) {
			// with an era item list, the built-ins are reached through its items; custom
			// registered applets still show beside them
			if (eraList.length > 0 && this.builtInIds.has(key)) continue;
			if (norm && applet.eras && !applet.eras.includes(norm)) continue;
			out.push(applet);
		}
		return out;
	}

	listByCategory(era?: ControlPanelEraInput): Map<ControlPanelCategoryId, CPlAppletDefinition[]> {
		const grouped = new Map<ControlPanelCategoryId, CPlAppletDefinition[]>();
		for (const cat of CONTROL_PANEL_CATEGORIES) {
			grouped.set(cat.id, []);
		}
		for (const applet of this.listApplets(era)) {
			for (const cat of applet.categories ?? [applet.category]) {
				grouped.get(cat)?.push(applet);
			}
		}
		return grouped;
	}

	searchApplets(query: string, era?: ControlPanelEraInput): CPlAppletDefinition[] {
		const needle = query.trim().toLowerCase();
		const list = this.listApplets(era);
		if (!needle) return list;
		const norm = era !== undefined ? normalizeControlPanelEra(era) : 'winxp';
		return list.filter((applet) => {
			const eraName = this.getAppletDisplayName(applet, norm).toLowerCase();
			return (
				eraName.includes(needle) ||
				applet.name.toLowerCase().includes(needle) ||
				applet.cplFile.toLowerCase().includes(needle) ||
				applet.description.toLowerCase().includes(needle) ||
				(applet.aliases?.some((a) => a.toLowerCase().includes(needle)) ?? false)
			);
		});
	}

	invokeCPlApplet(query: string, options: CPlInvokeOptions = {}): CPlInvokeResult {
		const applet = this.getApplet(query, options.era, options.subIndex ?? 0);
		if (!applet) {
			return {
				ok: false,
				applet: null,
				subIndex: 0,
				tabIndex: 0,
				tabId: null,
				tabLabel: null,
				cplCount: 0,
				cplReturnCode: 0,
				error: `Control Panel applet not found: ${query}`,
			};
		}

		let cplCount = applet.subApplets?.length ?? 1;
		let cplReturnCode = 0;

		if (applet.onCPlMessage) {
			const initOk = applet.onCPlMessage(CPL_INIT, 0, null);
			if (initOk === 0) {
				return {
					ok: false,
					applet,
					subIndex: 0,
					tabIndex: 0,
					tabId: null,
					tabLabel: null,
					cplCount: 0,
					cplReturnCode: initOk,
					error: `CPlApplet CPL_INIT failed for ${applet.cplFile}`,
				};
			}
			const reportedCount = applet.onCPlMessage(CPL_GETCOUNT, 0, null);
			if (reportedCount > 0) cplCount = reportedCount;
		}

		const requestedSub = options.subIndex ?? 0;
		const subIndex = Math.max(0, Math.min(requestedSub, Math.max(0, cplCount - 1)));

		let tabIndex = 0;
		if (options.tab !== undefined) {
			if (typeof options.tab === 'number' && Number.isFinite(options.tab)) {
				tabIndex = Math.max(0, Math.min(Math.trunc(options.tab), Math.max(0, applet.tabs.length - 1)));
			} else if (typeof options.tab === 'string' && options.tab.trim().length > 0) {
				const rawTab = options.tab.trim();
				const numeric = Number.parseInt(rawTab, 10);
				if (/^\d+$/.test(rawTab) && Number.isFinite(numeric)) {
					tabIndex = Math.max(0, Math.min(numeric, Math.max(0, applet.tabs.length - 1)));
				} else {
					const lower = rawTab.toLowerCase();
					const foundIdx = applet.tabs.findIndex(
						(t) => t.id.toLowerCase() === lower || t.label.toLowerCase() === lower,
					);
					if (foundIdx >= 0) tabIndex = foundIdx;
				}
			}
		} else if (subIndex > 0 && subIndex < applet.tabs.length) {
			// For multi-applet CPLs like main.cpl (@0 Mouse, @1 Keyboard), map subIndex to tab.
			tabIndex = subIndex;
		}

		if (applet.onCPlMessage) {
			applet.onCPlMessage(CPL_NEWINQUIRE, subIndex, null);
			if (options.params !== undefined && options.params.length > 0) {
				cplReturnCode = applet.onCPlMessage(CPL_STARTWPARMSW, subIndex, options.params);
			} else {
				cplReturnCode = applet.onCPlMessage(CPL_DBLCLK, subIndex, tabIndex);
			}
		}

		const tab = applet.tabs[tabIndex] ?? null;
		return {
			ok: true,
			applet,
			subIndex,
			tabIndex,
			tabId: tab?.id ?? null,
			tabLabel: tab?.label ?? null,
			cplCount,
			cplReturnCode,
		};
	}
}

export const defaultControlPanelRegistry = new ControlPanelRegistry(true);

// ============================================================================
// Pure HTML/CSS Era Stylesheet
// ============================================================================

const STYLE_ATTR = 'data-vibeos-control-panel';

export function getControlPanelStylesheet(): string {
	return `
.vcp-root {
	display: flex;
	flex-direction: column;
	width: 100%;
	height: 100%;
	min-height: 420px;
	box-sizing: border-box;
	font-family: 'Open Sans', 'Segoe UI', Tahoma, sans-serif;
	font-size: 12px;
	color: #111;
	background: #fff;
	overflow: hidden;
	user-select: none;
}
.vcp-root * {
	box-sizing: border-box;
}
.vcp-menubar {
	display: flex;
	gap: 12px;
	padding: 3px 8px;
	background: #d4d0c8;
	border-bottom: 1px solid #808080;
	font-size: 11px;
}
.vcp-toolbar {
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 6px 10px;
	border-bottom: 1px solid #c6cdd6;
}
.vcp-breadcrumb {
	flex: 1;
	display: flex;
	align-items: center;
	gap: 4px;
	padding: 3px 8px;
	background: #fff;
	border: 1px solid #a0b3c6;
	border-radius: 2px;
	font-size: 12px;
	min-width: 0;
	overflow: hidden;
}
.vcp-crumb-btn {
	background: transparent;
	border: none;
	padding: 1px 4px;
	color: #1b4f8a;
	cursor: pointer;
	font: inherit;
}
.vcp-crumb-btn:hover {
	text-decoration: underline;
}
.vcp-search {
	width: 190px;
	padding: 3px 8px;
	border: 1px solid #a0b3c6;
	border-radius: 2px;
	font: inherit;
}
.vcp-body {
	flex: 1;
	display: flex;
	min-height: 0;
	overflow: hidden;
}
.vcp-sidebar {
	width: 210px;
	padding: 12px 10px;
	overflow-y: auto;
	flex-shrink: 0;
}
.vcp-main {
	flex: 1;
	padding: 14px 18px;
	overflow-y: auto;
	background: #fff;
}
.vcp-header-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	margin-bottom: 14px;
}
.vcp-heading {
	margin: 0;
	font-size: 16px;
	font-weight: 600;
	color: #003399;
}
.vcp-view-picker {
	display: flex;
	align-items: center;
	gap: 6px;
	font-size: 12px;
}
.vcp-category-grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
	gap: 16px 22px;
}
.vcp-category-card {
	display: flex;
	gap: 10px;
	align-items: flex-start;
	padding: 6px;
	border-radius: 4px;
}
.vcp-category-card:hover {
	background: #eef5fd;
}
.vcp-cat-icon {
	width: 48px;
	height: 48px;
	flex-shrink: 0;
}
.vcp-cat-title {
	background: none;
	border: none;
	padding: 0;
	margin: 0 0 4px 0;
	font-size: 13px;
	font-weight: 600;
	color: #006600;
	cursor: pointer;
	text-align: left;
}
.vcp-cat-title:hover {
	text-decoration: underline;
}
.vcp-cat-links {
	display: flex;
	flex-direction: column;
	gap: 2px;
}
.vcp-cat-link {
	background: none;
	border: none;
	padding: 1px 0;
	font: inherit;
	font-size: 11.5px;
	color: #0055aa;
	cursor: pointer;
	text-align: left;
}
.vcp-cat-link:hover {
	text-decoration: underline;
}
.vcp-icon-grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
	gap: 12px 8px;
}
.vcp-icon-grid.vcp-small-icons {
	grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
	gap: 4px 10px;
}
.vcp-icon-tile {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 5px;
	padding: 8px 6px;
	border: 1px solid transparent;
	border-radius: 3px;
	background: transparent;
	cursor: pointer;
	font: inherit;
	text-align: center;
	color: #111;
}
.vcp-icon-grid.vcp-small-icons .vcp-icon-tile {
	flex-direction: row;
	text-align: left;
	padding: 4px 6px;
}
.vcp-icon-tile:hover {
	background: #e5f3ff;
	border-color: #99d1ff;
}
.vcp-icon-img {
	width: 32px;
	height: 32px;
	flex-shrink: 0;
	image-rendering: pixelated;
}
.vcp-icon-grid.vcp-small-icons .vcp-icon-img {
	width: 16px;
	height: 16px;
}
.vcp-statusbar {
	display: flex;
	justify-content: space-between;
	padding: 3px 10px;
	font-size: 11px;
	border-top: 1px solid #c6cdd6;
	background: #f0f0f0;
	color: #333;
}

/* Classic Win95/98/ME/NT4/2K */
.vcp-classic {
	background: #d4d0c8;
}
.vcp-classic .vcp-toolbar {
	background: #d4d0c8;
	border-bottom: 1px solid #808080;
}
.vcp-classic .vcp-main {
	margin: 2px;
	border: 2px inset #fff;
}
.vcp-classic .vcp-icon-tile:hover {
	background: #0a246a;
	color: #fff;
	border-color: #0a246a;
	border-radius: 0;
}
.vcp-classic .vcp-statusbar {
	background: #d4d0c8;
	border-top: 1px solid #808080;
}

/* Windows XP Luna */
.vcp-xp-luna .vcp-toolbar {
	background: linear-gradient(180deg, #f6f6f0 0%, #e4e2d5 100%);
	border-bottom: 1px solid #aca899;
}
.vcp-xp-luna .vcp-sidebar {
	background: linear-gradient(180deg, #7ba2e7 0%, #6375d6 100%);
	color: #fff;
}
.vcp-xp-card {
	background: #d6dff7;
	color: #215dc6;
	border-radius: 4px 4px 0 0;
	margin-bottom: 12px;
	overflow: hidden;
}
.vcp-xp-card-title {
	padding: 6px 10px;
	font-weight: 700;
	background: linear-gradient(90deg, #fff 0%, #c6d3f7 100%);
	color: #215dc6;
}
.vcp-xp-card-body {
	display: flex;
	flex-direction: column;
	gap: 6px;
	padding: 8px 10px;
}
.vcp-xp-link {
	background: none;
	border: none;
	padding: 0;
	text-align: left;
	color: #215dc6;
	cursor: pointer;
	font: inherit;
	font-size: 11.5px;
}
.vcp-xp-link:hover {
	text-decoration: underline;
	color: #428eff;
}
.vcp-xp-luna .vcp-cat-title {
	color: #003399;
}

/* Windows 7 Aero */
.vcp-win7-aero .vcp-toolbar {
	background: linear-gradient(180deg, #eef6fc 0%, #cfe4f7 100%);
	border-bottom: 1px solid #9ab9d7;
}
.vcp-win7-aero .vcp-sidebar {
	background: linear-gradient(180deg, #f1f5fb 0%, #e3ecf8 100%);
	border-right: 1px solid #c5d6e8;
}

/* Windows 8.1 Metro / 10 Fluent / 11 Mica */
.vcp-win81-metro .vcp-toolbar,
.vcp-win10-fluent .vcp-toolbar {
	background: #f5f6f7;
	border-bottom: 1px solid #d9d9d9;
}
.vcp-win11-mica .vcp-toolbar {
	background: #f3f3f3;
	border-bottom: 1px solid #e2e2e2;
}
.vcp-win11-mica .vcp-breadcrumb,
.vcp-win11-mica .vcp-search,
.vcp-win11-mica .vcp-icon-tile {
	border-radius: 6px;
}

/* Applet Property Sheet View */
.vcp-applet-header {
	display: flex;
	align-items: center;
	gap: 10px;
	margin-bottom: 12px;
	padding-bottom: 8px;
	border-bottom: 1px solid #d9dee4;
}
.vcp-tabs {
	display: flex;
	gap: 2px;
	border-bottom: 1px solid #b5bcc7;
	margin-bottom: 12px;
}
.vcp-tab {
	padding: 5px 12px;
	background: #eceef2;
	border: 1px solid #b5bcc7;
	border-bottom: none;
	border-radius: 3px 3px 0 0;
	cursor: pointer;
	font: inherit;
}
.vcp-tab.vcp-tab-active {
	background: #fff;
	font-weight: 600;
	position: relative;
	top: 1px;
}
.vcp-applet-pane {
	display: flex;
	flex-direction: column;
	gap: 10px;
	max-width: 560px;
}
.vcp-field-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
}
.vcp-field-label {
	color: #222;
	font-weight: 500;
}
.vcp-select,
.vcp-input {
	padding: 4px 6px;
	border: 1px solid #9aa5b1;
	border-radius: 2px;
	font: inherit;
	min-width: 210px;
}
.vcp-display-preview {
	padding: 20px 14px;
	background: linear-gradient(135deg, #2b579a 0%, #4b8ad1 100%);
	color: #fff;
	border-radius: 4px;
	font-weight: 600;
	text-align: center;
}
.vcp-info-box,
.vcp-sys-line {
	padding: 6px 10px;
	background: #f5f7fa;
	border: 1px solid #dce2ea;
	border-radius: 3px;
}
.vcp-section-title {
	font-weight: 600;
	color: #003399;
}
.vcp-env-list,
.vcp-list-table {
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.vcp-env-row,
.vcp-list-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	padding: 6px 8px;
	border: 1px solid #dde3eb;
	border-radius: 3px;
	background: #fafbfd;
}
.vcp-env-key,
.vcp-list-name {
	font-weight: 600;
}
.vcp-env-val,
.vcp-list-meta {
	color: #444;
	font-size: 11px;
	word-break: break-all;
}
.vcp-btn {
	padding: 4px 10px;
	border: 1px solid #8a95a5;
	border-radius: 2px;
	background: #f2f4f7;
	cursor: pointer;
	font: inherit;
}
.vcp-btn:hover {
	background: #e1ecf9;
	border-color: #3c7fb1;
}
.vcp-inline-group {
	display: flex;
	align-items: center;
	gap: 8px;
}
`;
}

function appletIconSrc(applet: CPlAppletDefinition, small: boolean): string {
	return (small ? applet.iconUrlSmall : applet.iconUrl) ?? applet.iconUrl ?? applet.iconSvg;
}

function ensureStylesheetInjected(doc: Document): void {
	if (!doc.head) return;
	if (doc.head.querySelector(`style[${STYLE_ATTR}="1"]`)) return;
	const style = doc.createElement('style');
	style.setAttribute(STYLE_ATTR, '1');
	style.textContent = getControlPanelStylesheet();
	doc.head.appendChild(style);
}

// ============================================================================
// Control Panel Host Window Factory
// ============================================================================

export function createControlPanelWindow(
	eraInput: ControlPanelEraInput,
	options: ControlPanelWindowOptions = {},
): ControlPanelWindowHandle {
	const era = normalizeControlPanelEra(eraInput);
	const styleMode = resolveControlPanelStyleMode(era);
	const registry = options.registry ?? defaultControlPanelRegistry;
	const systemInfo: ControlPanelSystemInfo = {
		...getDefaultSystemInfoForEra(era),
		...(options.systemInfo ?? {}),
	};
	const settings: ControlPanelSettingsState = {
		...createDefaultControlPanelSettings(era),
		...(options.initialSettings ?? {}),
	};

	const state: ControlPanelHostState = {
		era,
		styleMode,
		viewMode: options.initialViewMode ?? getDefaultViewModeForEra(era),
		searchQuery: '',
		activeCategory: null,
		activeAppletId: null,
		activeSubIndex: 0,
		activeTabIndex: 0,
		statusText: 'Ready',
	};

	const doc: Document | null =
		options.document ?? (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
	let rootEl: HTMLElement | null = null;
	let destroyed = false;

	if (doc) {
		ensureStylesheetInjected(doc);
		rootEl = el(doc, 'div', `vcp-root vcp-${styleMode}`);
		rootEl.dataset.era = era;
		rootEl.dataset.styleMode = styleMode;
	}

	const updateSetting = <K extends keyof ControlPanelSettingsState>(
		key: K,
		value: ControlPanelSettingsState[K],
	): void => {
		settings[key] = value;
		options.onSettingChange?.(key, value, { ...settings });
	};

	const listVisibleApplets = (): CPlAppletDefinition[] => {
		let items = state.searchQuery
			? registry.searchApplets(state.searchQuery, era)
			: registry.listApplets(era);
		if (state.activeCategory && !state.searchQuery) {
			const cat = state.activeCategory;
			items = items.filter((a) => (a.categories ?? [a.category]).includes(cat));
		}
		return items;
	};

	const renderDom = (): void => {
		if (!doc || !rootEl || destroyed) return;
		rootEl.innerHTML = '';
		rootEl.dataset.viewMode = state.viewMode;

		// Classic menu bar (Win95/98/ME/NT4/2K and XP)
		if (styleMode === 'classic' || styleMode === 'xp-luna') {
			const menubar = el(doc, 'div', 'vcp-menubar');
			for (const label of ['File', 'Edit', 'View', 'Favorites', 'Tools', 'Help']) {
				menubar.appendChild(el(doc, 'span', undefined, label));
			}
			rootEl.appendChild(menubar);
		}

		// Toolbar with breadcrumb navigation and search
		const toolbar = el(doc, 'div', 'vcp-toolbar');
		const backBtn = el(doc, 'button', 'vcp-btn', 'Home');
		backBtn.type = 'button';
		backBtn.addEventListener('click', () => openHome());
		toolbar.appendChild(backBtn);

		const breadcrumb = el(doc, 'div', 'vcp-breadcrumb');
		const cpCrumb = el(doc, 'button', 'vcp-crumb-btn', 'Control Panel');
		cpCrumb.type = 'button';
		cpCrumb.addEventListener('click', () => openHome());
		breadcrumb.appendChild(cpCrumb);

		if (state.activeCategory && state.viewMode === 'category') {
			const catMeta = CONTROL_PANEL_CATEGORIES.find((c) => c.id === state.activeCategory);
			if (catMeta) {
				breadcrumb.appendChild(el(doc, 'span', undefined, '>'));
				const catBtn = el(doc, 'button', 'vcp-crumb-btn', getControlPanelCategoryLabel(catMeta, era));
				catBtn.type = 'button';
				catBtn.addEventListener('click', () => selectCategory(catMeta.id));
				breadcrumb.appendChild(catBtn);
			}
		}

		if (state.activeAppletId) {
			const activeApplet = registry.getApplet(state.activeAppletId, era);
			if (activeApplet) {
				breadcrumb.appendChild(el(doc, 'span', undefined, '>'));
				breadcrumb.appendChild(el(doc, 'span', undefined, registry.getAppletDisplayName(activeApplet, era)));
			}
		}
		toolbar.appendChild(breadcrumb);

		if (styleMode !== 'classic') {
			const search = el(doc, 'input', 'vcp-search');
			search.type = 'search';
			search.placeholder = 'Search Control Panel';
			search.value = state.searchQuery;
			search.addEventListener('input', () => {
				state.searchQuery = search.value;
				state.activeAppletId = null;
				renderDom();
			});
			toolbar.appendChild(search);
		}
		rootEl.appendChild(toolbar);

		// Main body (optional sidebar + main pane)
		const body = el(doc, 'div', 'vcp-body');

		if (styleMode === 'xp-luna') {
			const sidebar = el(doc, 'aside', 'vcp-sidebar');
			const card = el(doc, 'div', 'vcp-xp-card');
			card.appendChild(el(doc, 'div', 'vcp-xp-card-title', 'Control Panel'));
			const cardBody = el(doc, 'div', 'vcp-xp-card-body');
			const toggleBtn = el(
				doc,
				'button',
				'vcp-xp-link',
				state.viewMode === 'classic' ? 'Switch to Category View' : 'Switch to Classic View',
			);
			toggleBtn.type = 'button';
			toggleBtn.addEventListener('click', () => toggleClassicView());
			cardBody.appendChild(toggleBtn);
			card.appendChild(cardBody);
			sidebar.appendChild(card);

			// category view files items with no category (Add Hardware, Fonts) under this link
			if (state.viewMode === 'category') {
				const seeAlso = el(doc, 'div', 'vcp-xp-card');
				seeAlso.appendChild(el(doc, 'div', 'vcp-xp-card-title', 'See Also'));
				const seeBody = el(doc, 'div', 'vcp-xp-card-body');
				const other = el(doc, 'button', 'vcp-xp-link', 'Other Control Panel Options');
				other.type = 'button';
				other.addEventListener('click', () => selectCategory('other'));
				seeBody.appendChild(other);
				seeAlso.appendChild(seeBody);
				sidebar.appendChild(seeAlso);
			}
			body.appendChild(sidebar);
		}

		const main = el(doc, 'main', 'vcp-main');

		if (state.activeAppletId) {
			const applet = registry.getApplet(state.activeAppletId, era);
			if (applet) {
				const header = el(doc, 'div', 'vcp-applet-header');
				const icon = el(doc, 'img', 'vcp-icon-img');
				icon.src = appletIconSrc(applet, false);
				icon.alt = applet.name;
				header.appendChild(icon);
				const titleWrap = el(doc, 'div');
				titleWrap.appendChild(el(doc, 'h2', 'vcp-heading', registry.getAppletDisplayName(applet, era)));
				titleWrap.appendChild(el(doc, 'div', 'vcp-list-meta', applet.description));
				header.appendChild(titleWrap);
				main.appendChild(header);

				if (applet.tabs.length > 0) {
					const tabsBar = el(doc, 'div', 'vcp-tabs');
					applet.tabs.forEach((tab, idx) => {
						const tabBtn = el(
							doc,
							'button',
							idx === state.activeTabIndex ? 'vcp-tab vcp-tab-active' : 'vcp-tab',
							tab.label,
						);
						tabBtn.type = 'button';
						tabBtn.addEventListener('click', () => {
							state.activeTabIndex = idx;
							renderDom();
						});
						tabsBar.appendChild(tabBtn);
					});
					main.appendChild(tabsBar);
				}

				const renderCtx: CPlAppletRenderContext = {
					doc,
					era,
					applet,
					subIndex: state.activeSubIndex,
					tabIndex: state.activeTabIndex,
					settings,
					systemInfo,
					updateSetting,
					notifyStatus: (msg) => {
						state.statusText = msg;
						const sb = rootEl?.querySelector('.vcp-status-msg');
						if (sb) sb.textContent = msg;
					},
				};

				const activeTab = applet.tabs[state.activeTabIndex];
				if (activeTab?.render) {
					main.appendChild(activeTab.render(renderCtx));
				} else if (applet.render) {
					main.appendChild(applet.render(renderCtx));
				}
			}
		} else {
			// Home view (Category or Icon grid)
			const headerRow = el(doc, 'div', 'vcp-header-row');
			const headingText =
				styleMode === 'xp-luna' && state.viewMode === 'category'
					? 'Pick a category'
					: styleMode === 'classic'
						? 'Control Panel'
						: 'Adjust your computer\'s settings';
			headerRow.appendChild(el(doc, 'h2', 'vcp-heading', headingText));

			const availableViews = getAvailableViewModesForEra(era);
			if (availableViews.length > 1 && styleMode !== 'xp-luna') {
				const picker = el(doc, 'div', 'vcp-view-picker');
				picker.appendChild(el(doc, 'span', undefined, 'View by:'));
				const viewSelect = el(doc, 'select', 'vcp-select');
				viewSelect.style.minWidth = '130px';
				for (const mode of availableViews) {
					const opt = el(doc, 'option');
					opt.value = mode;
					opt.textContent =
						mode === 'category'
							? 'Category'
							: mode === 'large-icons'
								? 'Large icons'
								: mode === 'small-icons'
									? 'Small icons'
									: 'Classic';
					if (mode === state.viewMode) opt.selected = true;
					viewSelect.appendChild(opt);
				}
				viewSelect.addEventListener('change', () => setViewMode(viewSelect.value as ControlPanelViewMode));
				picker.appendChild(viewSelect);
				headerRow.appendChild(picker);
			}
			main.appendChild(headerRow);

			if (state.viewMode === 'category' && !state.searchQuery && !state.activeCategory) {
				const grid = el(doc, 'div', 'vcp-category-grid');
				const grouped = registry.listByCategory(era);
				for (const cat of getControlPanelCategoriesForEra(era)) {
					const appletsInCat = grouped.get(cat.id) ?? [];
					if (appletsInCat.length === 0) continue;
					const card = el(doc, 'div', 'vcp-category-card');
					const icon = el(doc, 'img', 'vcp-cat-icon');
					icon.src = CONTROL_PANEL_CATEGORY_ICONS[era]?.[cat.id]?.icon48 ?? cat.iconSvg;
					icon.alt = cat.label;
					card.appendChild(icon);

					const infoCol = el(doc, 'div');
					const titleBtn = el(doc, 'button', 'vcp-cat-title', getControlPanelCategoryLabel(cat, era));
					titleBtn.type = 'button';
					titleBtn.addEventListener('click', () => selectCategory(cat.id));
					infoCol.appendChild(titleBtn);

					const links = el(doc, 'div', 'vcp-cat-links');
					for (const ap of appletsInCat) {
						const link = el(doc, 'button', 'vcp-cat-link', registry.getAppletDisplayName(ap, era));
						link.type = 'button';
						link.addEventListener('click', () => openApplet(ap.id));
						links.appendChild(link);
					}
					infoCol.appendChild(links);
					card.appendChild(infoCol);
					grid.appendChild(card);
				}
				main.appendChild(grid);
			} else {
				const visible = listVisibleApplets();
				const gridClass =
					state.viewMode === 'small-icons' ? 'vcp-icon-grid vcp-small-icons' : 'vcp-icon-grid';
				const grid = el(doc, 'div', gridClass);
				for (const ap of visible) {
					const tile = el(doc, 'button', 'vcp-icon-tile');
					tile.type = 'button';
					tile.title = ap.description;
					const img = el(doc, 'img', 'vcp-icon-img');
					img.src = appletIconSrc(ap, state.viewMode === 'small-icons');
					img.alt = '';
					img.draggable = false;
					tile.appendChild(img);
					tile.appendChild(el(doc, 'span', undefined, registry.getAppletDisplayName(ap, era)));
					tile.addEventListener('click', () => openApplet(ap.id));
					grid.appendChild(tile);
				}
				main.appendChild(grid);
			}
		}

		body.appendChild(main);
		rootEl.appendChild(body);

		// Status bar
		const statusbar = el(doc, 'div', 'vcp-statusbar');
		statusbar.appendChild(el(doc, 'span', 'vcp-status-msg', state.statusText));
		statusbar.appendChild(el(doc, 'span', undefined, `${registry.listApplets(era).length} items`));
		rootEl.appendChild(statusbar);
	};

	const setViewMode = (mode: ControlPanelViewMode): void => {
		state.viewMode = mode;
		state.activeAppletId = null;
		state.activeCategory = null;
		state.statusText = `View: ${mode}`;
		renderDom();
	};

	const toggleClassicView = (): ControlPanelViewMode => {
		const next: ControlPanelViewMode = state.viewMode === 'classic' ? 'category' : 'classic';
		setViewMode(next);
		return next;
	};

	const selectCategory = (category: ControlPanelCategoryId | null): void => {
		state.activeCategory = category;
		state.activeAppletId = null;
		state.statusText = category ? `Category: ${category}` : 'Ready';
		renderDom();
	};

	const openApplet = (query: string, subIndex = 0, tab?: number | string): CPlInvokeResult => {
		const result = registry.invokeCPlApplet(query, { era, subIndex, tab });
		if (result.ok && result.applet) {
			state.activeAppletId = result.applet.id;
			state.activeCategory = state.viewMode === 'category' ? result.applet.category : null;
			state.activeSubIndex = result.subIndex;
			state.activeTabIndex = result.tabIndex;
			state.statusText = `Opened ${result.applet.cplFile}`;
			renderDom();
		} else {
			state.statusText = result.error ?? 'Applet error';
		}
		options.onAppletOpen?.(result);
		return result;
	};

	const openHome = (): void => {
		state.activeAppletId = null;
		state.activeCategory = null;
		state.searchQuery = '';
		state.statusText = 'Ready';
		renderDom();
	};

	const setSearchQuery = (query: string): CPlAppletDefinition[] => {
		state.searchQuery = query;
		state.activeAppletId = null;
		renderDom();
		return listVisibleApplets();
	};

	if (options.initialApplet) {
		openApplet(options.initialApplet, options.initialSubIndex ?? 0, options.initialTab);
	} else {
		renderDom();
	}

	return {
		era,
		styleMode,
		element: rootEl,
		registry,
		getViewMode: () => state.viewMode,
		setViewMode,
		toggleClassicView,
		selectCategory,
		openApplet,
		openHome,
		setSearchQuery,
		listVisibleApplets,
		getState: () => ({ ...state }),
		getSettings: () => ({ ...settings }),
		updateSetting,
		destroy: () => {
			if (destroyed) return;
			destroyed = true;
			rootEl?.remove();
			options.onClose?.();
		},
	};
}
