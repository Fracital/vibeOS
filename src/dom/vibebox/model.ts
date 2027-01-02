// vibeBox data model, preset catalog, persistent store and inline SVG icon set.
import { TINY_WINDOWS_PRESETS } from './tinyPresets';
import { PRIMARY_RELAY } from '../relayEndpoints';

export type VmState = 'powered-off' | 'running' | 'paused' | 'saved' | 'aborted';

export type VmEngine = 'vibedos';

export type VibeBoxEngine = 'ts' | 'v86' | 'v86_64' | 'v64' | 'rust' | 'native' | 'kvm';
export type SwitchableNativeEngine = VibeBoxEngine;
export type VibeDosEngine = VibeBoxEngine;

export function isVibeDosEngine(value: unknown): value is VibeDosEngine {
	return (
		value === 'ts' ||
		value === 'v86' ||
		value === 'v86_64' ||
		value === 'v64' ||
		value === 'rust' ||
		value === 'native' ||
		value === 'kvm'
	);
}

export function isVibeNativeHost(): boolean {
	return typeof (globalThis as { __vibeNativeLaunchXfceApp?: unknown }).__vibeNativeLaunchXfceApp === 'function';
}

export const VIBEDOS_ENGINE_LABELS: Record<VibeDosEngine, string> = {
	ts: 'vibeDOS WASM JIT',
	v86: 'v86',
	v86_64: 'v86_64 (x86-64 WASM JIT)',
	v64: 'v64 (x86-64 WASM)',
	rust: 'vibeDOS Rust',
	native: 'vibeDOS Native',
	kvm: 'vibeDOS KVM',
};

export const VIBEDOS_ENGINE_BADGES: Record<VibeDosEngine, string> = {
	ts: '',
	v86: '',
	v86_64: '',
	v64: '',
	rust: '',
	native: '',
	kvm: '',
};

export function vibeDosEngineOf(vm?: Pick<VmConfig, 'vibeDosEngine'>): VibeDosEngine {
	if (isVibeDosEngine(vm?.vibeDosEngine)) return vm.vibeDosEngine;
	return isVibeNativeHost() ? 'rust' : 'ts';
}

export function vibeDosDisplayEngineInfo(
	vm?: Pick<VmConfig, 'vibeDosEngine'>
): { badge: string; label: string; runtimeDesc: string } {
	const eng = vibeDosEngineOf(vm);
	const runtimeDesc =
		eng === 'v86'
			? 'v86 WASM JIT + HRT'
			: eng === 'v86_64'
				? 'v86_64 x86-64 WASM JIT'
				: eng === 'v64'
					? 'v64 x86-64 WASM'
					: eng === 'ts'
						? 'vibeDOS WASM JIT'
						: eng === 'rust'
							? 'vibe-win / vibe-cpu'
							: eng === 'kvm'
								? 'Linux KVM'
								: 'vibeDOS Native';
	return {
		badge: '',
		label: VIBEDOS_ENGINE_LABELS[eng],
		runtimeDesc,
	};
}

export function isV86BackendEngine(engine: VibeDosEngine): boolean {
	return engine === 'v86' || engine === 'v86_64' || engine === 'v64';
}

export function isV86FormatStateUrl(url?: string): boolean {
	if (!url) return false;
	const clean = url.split('?')[0].trim().toLowerCase();
	return (
		clean.endsWith('.bin') ||
		clean.endsWith('.bin.zst') ||
		clean.endsWith('.v86state') ||
		clean.endsWith('.state')
	);
}

/**
 * Returns the built-in snapshot URL compatible with `engine`, preventing vibeDOS `.vds.br`
 * snapshots from leaking into v86 / v86_64 (and vice versa).
 */
export function vmBuiltInStateUrlForEngine(
	vm: Pick<VmConfig, 'stateImageUrl' | 'v86StateUrl' | 'v86_64StateUrl' | 'vibeDosEngine'>,
	engine: VibeDosEngine = vibeDosEngineOf(vm)
): string | undefined {
	if (engine === 'v86') {
		const dedicated = vm.v86StateUrl?.trim();
		if (dedicated) return dedicated;
		return isV86FormatStateUrl(vm.stateImageUrl) ? vm.stateImageUrl!.trim() : undefined;
	}
	if (engine === 'v86_64') {
		const dedicated = vm.v86_64StateUrl?.trim();
		if (dedicated) return dedicated;
		return isV86FormatStateUrl(vm.stateImageUrl) ? vm.stateImageUrl!.trim() : undefined;
	}
	if (engine === 'v64') {
		return isV86FormatStateUrl(vm.stateImageUrl) ? vm.stateImageUrl!.trim() : undefined;
	}
	return vm.stateImageUrl?.trim() || undefined;
}

export function isSnapshotCompatibleWithEngine(
	snap: Pick<VmSnapshot, 'engine' | 'stateUrl'>,
	targetEngine: VibeDosEngine
): boolean {
	if (snap.engine) {
		if (isV86BackendEngine(snap.engine) || isV86BackendEngine(targetEngine)) {
			return snap.engine === targetEngine;
		}
		if (snap.engine === 'native' || targetEngine === 'native') {
			return snap.engine === targetEngine;
		}
		return true;
	}
	if (snap.stateUrl) {
		if (isV86BackendEngine(targetEngine)) {
			return isV86FormatStateUrl(snap.stateUrl);
		}
		return !isV86FormatStateUrl(snap.stateUrl);
	}
	return true;
}

// presets whose guest kernel HRT (src/dos/guestKernelHle.ts, with the win32k.sys pointer, input and
// GDI traps of src/dos/win32kHle.ts) is on unless the VM's settings turn it off
export const GUEST_KERNEL_HLE_PRESETS: ReadonlySet<string> = new Set([
	'vibedos-win2k',
	'vibedos-win2k-smp',
	'vibedos-winxp',
	'vibedos-winxp-x64',
	'vibedos-tinyvista',
	'vibedos-tiny7',
	'vibedos-tiny81',
	'vibedos-tiny10',
	'vibedos-tiny11',
]);

export function guestKernelHleOf(vm: Pick<VmConfig, 'guestKernelHle' | 'presetKey'>): boolean {
	return vm.guestKernelHle ?? (vm.presetKey !== undefined && GUEST_KERNEL_HLE_PRESETS.has(vm.presetKey));
}

export type VmOsFamily =
	| 'dos'
	| 'win31'
	| 'win95'
	| 'win98'
	| 'win2k'
	| 'win7'
	| 'win81'
	| 'win10'
	| 'win11'
	| 'reactos'
	| 'linux'
	| 'archlinux'
	| 'debian'
	| 'freebsd'
	| 'kolibri'
	| 'other';

export const VM_GROUPS = [
	'Windows',
	'Linux',
	'DOS',
	'BSD & Unix',
	'Hobby & Retro OS',
	'Boot Games',
] as const;

export type VmGroup = (typeof VM_GROUPS)[number] | 'Systems' | 'Games';

export type NetworkAttachment = 'wisp-nat' | 'wisp-nat-network' | 'internal' | 'none';

export type NetworkAdapterType = 'ne2k' | 'e1000' | 'virtio';

export type GraphicsControllerType = 'VBoxSVGA' | 'VBoxVGA' | 'VMSVGA' | 'None';

export const GRAPHICS_CONTROLLERS: readonly GraphicsControllerType[] = [
	'VBoxSVGA',
	'VBoxVGA',
	'VMSVGA',
	'None',
] as const;

export function is3dCapableController(controller: GraphicsControllerType): boolean {
	return controller === 'VBoxSVGA' || controller === 'VMSVGA' || controller === 'VBoxVGA';
}

export function defaultGraphicsController(
	vm: Pick<VmConfig, 'engine' | 'osFamily'>
): GraphicsControllerType {
	if (vm.engine === 'vibedos') return 'VBoxSVGA';
	if (
		vm.osFamily === 'linux' ||
		vm.osFamily === 'archlinux' ||
		vm.osFamily === 'debian'
	) {
		return 'VMSVGA';
	}
	if (
		vm.osFamily === 'win95' ||
		vm.osFamily === 'win98' ||
		vm.osFamily === 'win2k' ||
		vm.osFamily === 'win7' ||
		vm.osFamily === 'win81' ||
		vm.osFamily === 'win10' ||
		vm.osFamily === 'win11' ||
		vm.osFamily === 'reactos' ||
		vm.osFamily === 'win31' ||
		vm.osFamily === 'dos'
	) {
		return 'VBoxSVGA';
	}
	return 'VBoxVGA';
}

export function defaultEnable3d(
	vm: Pick<VmConfig, 'engine' | 'graphicsController'>
): boolean {
	if (vm.graphicsController === 'None') return false;
	return true;
}

export interface PortForwardRule {
	id: string;
	name: string;
	protocol: 'tcp' | 'udp';
	hostIp: string;
	hostPort: number;
	guestIp: string;
	guestPort: number;
}

export interface VmNetworkAdapter {
	index: number;
	enabled: boolean;
	attachment: NetworkAttachment;
	networkName: string;
	type: NetworkAdapterType;
	mac: string;
	cableConnected: boolean;
	relayUrl: string;
	portForwarding: PortForwardRule[];
}

export interface VmStorageSlot {
	kind: 'fda' | 'hda' | 'cdrom';
	source: 'preset' | 'remote' | 'upload' | 'none';
	label: string;
	url?: string;
	image?: string;
	size?: number;
	async?: boolean;
	fixedChunkSize?: number;
	useParts?: boolean;
	partfileFormat?: 'range' | 'start';
	uploadId?: string;
}

export interface VmSnapshot {
	id: string;
	name: string;
	description: string;
	createdAt: number;
	engine?: VibeDosEngine;
	stateBytes?: ArrayBuffer;
	stateUrl?: string;
	sizeBytes?: number;
	previewDataUrl?: string;
	builtIn?: boolean;
	savedState?: boolean;
}

export const VIBEDOS_PREVIEW_VERSION = '20270101';

export const STATIC_VIBEDOS_PREVIEWS = new Set([
	'vibedos-86dos',
	'vibedos-basiclinux',
	'vibedos-cpm386',
	'vibedos-drdos',
	'vibedos-elks',
	'vibedos-freedos',
	'vibedos-freegem',
	'vibedos-kolibri',
	'vibedos-msdos',
	'vibedos-msdos622',
	'vibedos-netbsd',
	'vibedos-openbsd',
	'vibedos-psychdos',
	'vibedos-reactos',
	'vibedos-tinycore',
	'vibedos-tinyvista',
	'vibedos-win101',
	'vibedos-win203',
	'vibedos-win30',
	'vibedos-win31',
	'vibedos-win95',
	'vibedos-win98',
	'vibedos-winme',
	'vibedos-winnt31',
	'vibedos-winnt35',
	'vibedos-winnt4',
	'vibedos-win2k',
	'vibedos-win2k-smp',
	'vibedos-winxp',
	'vibedos-winxp-x64',
	'vibedos-wince100',
	'vibedos-wince200',
	'vibedos-wince211',
	'vibedos-wince3',
	'vibedos-wince420',
	'vibedos-wince500',
	'vibedos-wince600',
	'vibedos-wince700',
	'vibedos-wince800',
	// the Tiny presets ship /vibedos-previews/<key>.png too; without them here the manager showed
	// the empty black "No preview" box for Tiny 7, Tiny 8.1, Tiny 10 and Tiny 11
	...TINY_WINDOWS_PRESETS.filter((p) => p.previewUrl === `/vibedos-previews/${p.key}.png`).map((p) => p.key),
]);

export function staticVibeDosPreviewUrl(vmId: string): string | undefined {
	return STATIC_VIBEDOS_PREVIEWS.has(vmId)
		? `/vibedos-previews/${vmId}.png?v=${VIBEDOS_PREVIEW_VERSION}`
		: undefined;
}

export interface VmSerialPort {
	port: number;
	enabled: boolean;
}

export interface VmSharedFolder {
	name: string;
	path: string;
	readOnly: boolean;
}

export interface VmConfig {
	id: string;
	name: string;
	group: VmGroup;
	osFamily: VmOsFamily;
	osLabel: string;
	description: string;
	engine?: VmEngine;
	vibeDosEngine?: VibeDosEngine;
	// guest kernel HRT on the TypeScript engine; unset: on for GUEST_KERNEL_HLE_PRESETS
	guestKernelHle?: boolean;
	cpuCount?: number;
	cpuExecutionCap?: number;
	paeNx?: boolean;
	nestedVirt?: boolean;
	unrestrictedResources?: boolean;
	memoryMb: number;
	vgaMemoryMb: number;
	vramMb?: number;
	graphicsController?: GraphicsControllerType;
	enable3d?: boolean;
	bootOrder: ('fda' | 'cdrom' | 'hda')[];
	acpi: boolean;
	fastBoot: boolean;
	bootMenu: boolean;
	scalePercent: number;
	audioEnabled: boolean;
	audioController: 'sb16' | 'pcspkr';
	storage: {
		fda?: VmStorageSlot;
		hda?: VmStorageSlot;
		cdrom?: VmStorageSlot;
	};
	adapters: VmNetworkAdapter[];
	serialPorts: VmSerialPort[];
	usbEnabled: boolean;
	sharedFolders: VmSharedFolder[];
	showMenubar: boolean;
	showStatusbar: boolean;
	hostKey: 'ControlRight' | 'AltRight';
	presetKey?: string;
	stateImageUrl?: string;
	v86StateUrl?: string;
	v86_64StateUrl?: string;
	preserveMacFromState?: boolean;
	needsClockSync?: boolean;
	filesystemBaseUrl?: string;
}

export interface VirtualNetwork {
	id: string;
	kind: 'wisp-nat-network' | 'internal';
	name: string;
	enabled: boolean;
	cidr: string;
	gateway: string;
	dhcp: boolean;
	relayUrl: string;
	portForwarding: PortForwardRule[];
}

export const DEFAULT_WISP_RELAY = PRIMARY_RELAY;
export const VIBEDOS_NET_TOOLS_SLOT: VmStorageSlot = {
	kind: 'cdrom',
	source: 'remote',
	label: 'vibeBox Guest Additions (D:)',
	url: '/vibedos-extras/vibeos-net-tools.img',
	size: 2_621_440,
};
export const VIBEDOS_MAX_MEMORY_MB = 65536;
export const VIBEDOS_MAX_CPUS = 256;
export const VIBEDOS_MAX_VRAM_MB = 8192;

export function getHostCpuCount(): number {
	const hw =
		typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
			? Math.floor(navigator.hardwareConcurrency)
			: 16;
	return Math.max(1, Math.min(VIBEDOS_MAX_CPUS, hw || 16));
}

export function isVibeDosAutoCpuEngine(engine: VibeDosEngine): boolean {
	return engine === 'ts' || engine === 'rust' || engine === 'native' || engine === 'kvm';
}

export function resolveEffectiveCpuCount(vm: Pick<VmConfig, 'cpuCount' | 'vibeDosEngine'>): number {
	if (isVibeDosAutoCpuEngine(vibeDosEngineOf(vm))) {
		return getHostCpuCount();
	}
	return Math.max(1, Math.min(VIBEDOS_MAX_CPUS, Math.floor(vm.cpuCount ?? getHostCpuCount())));
}
const STORAGE_KEY = 'vibebox.v1';
const edgeImageUrl = (name: string): string => `https://pages.eli.gift/vibedos/images/${name}`;
const EXTENT_CACHE_VERSION = '20261229';
const PAGES_ELI_GIFT_EXTENTS: ReadonlySet<string> = new Set([
	'win2',
	'win30',
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt31',
	'winnt351',
	'winnt4',
	'winxp',
	'winxp-x64',
	'vista',
	'win2k',
	'win2k-smp',
	'win7',
	'win81',
	'win10',
	'win11',
	'reactos',
	'msdos',
	'drdos9',
	'pc86dos',
	'cpm386',
	'bl3-5',
	'elks-hd32-fat',
	'openbsd',
	'freebsd',
	'netbsd',
]);
const edgeExtentUrl = (osId: string): string => {
	if (PAGES_ELI_GIFT_EXTENTS.has(osId)) {
		return `https://pages.eli.gift/vibedos/catalogs/extents/${osId}.vext.br?v=20270101`;
	}
	return `https://vibedos-catalog.pages.dev/vibedos/catalogs/extents/${osId}.vext.br?v=${EXTENT_CACHE_VERSION}`;
};

const STALE_TINYVISTA_ISO_RE = /Windows-TinyVista-Rev02-eXPerience_with_programs\.iso/i;
const LEGACY_IMG_URL_TO_VEXT: Readonly<Record<string, { label: string; url: string }>> = {
	'https://pages.eli.gift/vibedos/images/windows2.img': { label: 'win2.vext.br', url: edgeExtentUrl('win2') },
	'https://pages.eli.gift/vibedos/images/windows30.img': { label: 'win30.vext.br', url: edgeExtentUrl('win30') },
	'https://pages.eli.gift/vibedos/images/win31.img': { label: 'win31.vext.br', url: edgeExtentUrl('win31') },
	'https://pages.eli.gift/vibedos/images/win95.img': { label: 'win95.vext.br', url: edgeExtentUrl('win95') },
	'https://pages.eli.gift/vibedos/images/win98.img': { label: 'win98.vext.br', url: edgeExtentUrl('win98') },
	'https://pages.eli.gift/vibedos/images/winme.img': { label: 'winme.vext.br', url: edgeExtentUrl('winme') },
	'https://pages.eli.gift/vibedos/images/winnt4.img': { label: 'winnt4.vext.br', url: edgeExtentUrl('winnt4') },
	'https://pages.eli.gift/vibedos/images/win2k.img': { label: 'win2k.vext.br', url: edgeExtentUrl('win2k') },
	'https://pages.eli.gift/vibedos/images/xp.img': { label: 'winxp.vext.br', url: edgeExtentUrl('winxp') },
	'https://pages.eli.gift/vibedos/images/msdos.img': { label: 'msdos.vext.br', url: edgeExtentUrl('msdos') },
	'https://pages.eli.gift/vibedos/images/freegem.img': { label: 'freegem.vext.br', url: edgeExtentUrl('freegem') },
	'https://pages.eli.gift/vibedos/images/drdos9_boot16_en.img': { label: 'drdos9.vext.br', url: edgeExtentUrl('drdos9') },
	'https://pages.eli.gift/vibedos/images/winnt351.img': { label: 'winnt351.vext.br', url: edgeExtentUrl('winnt351') },
	'https://pages.eli.gift/vibedos/images/winnt31.img': { label: 'winnt31.vext.br', url: edgeExtentUrl('winnt31') },
	'https://pages.eli.gift/vibedos/images/reactos.img': { label: 'reactos.vext.br', url: edgeExtentUrl('reactos') },
	'https://pages.eli.gift/vibedos/images/pc86dos.img': { label: 'pc86dos.vext.br', url: edgeExtentUrl('pc86dos') },
	'https://pages.eli.gift/vibedos/images/psychdos.img': { label: 'psychdos.vext.br', url: edgeExtentUrl('psychdos') },
	'https://pages.eli.gift/vibedos/images/xcom144.img': { label: 'xcom144.vext.br', url: edgeExtentUrl('xcom144') },
	'https://pages.eli.gift/vibedos/images/cpm386.img': { label: 'cpm386.vext.br', url: edgeExtentUrl('cpm386') },
	'https://pages.eli.gift/vibedos/images/bl3-5.img': { label: 'bl3-5.vext.br', url: edgeExtentUrl('bl3-5') },
	'https://pages.eli.gift/vibedos/images/elks-hd32-fat.img': { label: 'elks-hd32-fat.vext.br', url: edgeExtentUrl('elks-hd32-fat') },
	'https://pages.eli.gift/vibedos/images/freebsd.img': { label: 'freebsd.vext.br', url: edgeExtentUrl('freebsd') },
	'https://pages.eli.gift/vibedos/images/openbsd.img': { label: 'openbsd.vext.br', url: edgeExtentUrl('openbsd') },
	'https://pages.eli.gift/vibedos/images/netbsd.img': { label: 'netbsd.vext.br', url: edgeExtentUrl('netbsd') },
	'https://pages.eli.gift/vibedos/images/unix-v7.img': { label: 'unix-v7.vext.br', url: edgeExtentUrl('unix-v7') },
	'https://pages.eli.gift/vibedos/win2k-smp.img': { label: 'win2k-smp.vext.br', url: edgeExtentUrl('win2k-smp') },
	'https://pages.eli.gift/vibedos/tiny7-x86.img': { label: 'win7.vext.br', url: 'https://pages.eli.gift/vibedos/catalogs/extents/win7.vext.br?v=20270101' },
	'https://pages.eli.gift/vibedos/tiny81-x86.img': { label: 'win81.vext.br', url: 'https://pages.eli.gift/vibedos/catalogs/extents/win81.vext.br?v=20270101' },
	'https://pages.eli.gift/vibedos/tiny10-x86.img': { label: 'win10.vext.br', url: 'https://pages.eli.gift/vibedos/catalogs/extents/win10.vext.br?v=20270101' },
	'https://pages.eli.gift/vibedos/tiny11-x64.img': { label: 'win11.vext.br', url: 'https://pages.eli.gift/vibedos/catalogs/extents/win11.vext.br?v=20270101' },
};

export function generateMac(): string {
	const bytes = new Uint8Array(3);
	if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
		crypto.getRandomValues(bytes);
	} else {
		for (let i = 0; i < 3; i++) bytes[i] = Math.floor(Math.random() * 256);
	}
	const tail = Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(':');
	return `52:54:00:${tail}`;
}

function deterministicMac(seed: number): string {
	const a = ((seed * 37 + 17) & 0xff).toString(16).toUpperCase().padStart(2, '0');
	const b = ((seed * 73 + 53) & 0xff).toString(16).toUpperCase().padStart(2, '0');
	const c = ((seed * 131 + 97) & 0xff).toString(16).toUpperCase().padStart(2, '0');
	return `52:54:00:${a}:${b}:${c}`;
}

export function createDefaultAdapters(seed?: number): VmNetworkAdapter[] {
	return [0, 1, 2, 3].map((index) => ({
		index,
		enabled: index === 0,
		attachment: index === 0 ? 'wisp-nat' : 'none',
		networkName: index === 0 ? 'WispNet' : '',
		type: 'ne2k',
		mac: seed !== undefined ? deterministicMac(seed * 7 + index + 1) : generateMac(),
		cableConnected: true,
		relayUrl: DEFAULT_WISP_RELAY,
		portForwarding: [],
	}));
}

export function createDefaultSerialPorts(): VmSerialPort[] {
	return [
		{ port: 1, enabled: false },
		{ port: 2, enabled: false },
		{ port: 3, enabled: false },
		{ port: 4, enabled: false },
	];
}

export function createDefaultNetworks(): VirtualNetwork[] {
	return [
		{
			id: 'net-wispnet',
			kind: 'wisp-nat-network',
			name: 'WispNet',
			enabled: true,
			cidr: '192.168.86.0/24',
			gateway: '192.168.86.1',
			dhcp: true,
			relayUrl: DEFAULT_WISP_RELAY,
			portForwarding: [],
		},
		{
			id: 'net-intnet',
			kind: 'internal',
			name: 'intnet',
			enabled: true,
			cidr: '10.10.0.0/24',
			gateway: '10.10.0.1',
			dhcp: true,
			relayUrl: '',
			portForwarding: [],
		},
	];
}

interface PresetSeed {
	key: string;
	name: string;
	group: VmGroup;
	osFamily: VmOsFamily;
	osLabel: string;
	description: string;
	engine?: VmEngine;
	cpuCount?: number;
	cpuExecutionCap?: number;
	paeNx?: boolean;
	nestedVirt?: boolean;
	memoryMb?: number;
	vgaMemoryMb?: number;
	graphicsController?: GraphicsControllerType;
	enable3d?: boolean;
	acpi?: boolean;
	fastBoot?: boolean;
	bootOrder?: ('fda' | 'cdrom' | 'hda')[];
	storage: VmConfig['storage'];
	stateImageUrl?: string;
	v86StateUrl?: string;
	v86_64StateUrl?: string;
	preserveMacFromState?: boolean;
	needsClockSync?: boolean;
	netDeviceType?: NetworkAdapterType;
	filesystemBaseUrl?: string;
}

const PRESET_SEEDS: PresetSeed[] = [
	{
		key: 'vibedos-win101',
		name: 'Windows 1.01',
		group: 'Windows',
		osFamily: 'win31',
		osLabel: 'Windows 1.01 (16-bit)',
		description: 'Original 1985 Microsoft Windows 1.01 floppy booted natively on vibeDOS with Clock, Calendar, Cardfile, Notepad, Paint, Reversi, Write, Calculator, Terminal, Control Panel, and an attached C: extras disk (README, notes, Paint .MSP art, launcher).',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 16,
		vgaMemoryMb: 1,
		graphicsController: 'VBoxVGA',
		enable3d: false,
		netDeviceType: 'ne2k',
		stateImageUrl: '/vibedos-states/win101.vds.br',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'windows101.img', image: 'windows101.img', url: '/scripts/v86/images/windows101.img', size: 1474560 },
			hda: { kind: 'hda', source: 'preset', label: 'win101-extras.img', url: '/vibedos-disks/win101-extras.img', size: 2064384 },
		},
	},
	{
		key: 'vibedos-win203',
		name: 'Windows 2.03',
		group: 'Windows',
		osFamily: 'win31',
		osLabel: 'Windows 2.03 (16-bit)',
		description: 'Microsoft Windows 2.03 overlapping-window desktop over MS-DOS 3.30 booted natively on vibeDOS with VGA graphics and Wisp networking.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 16,
		vgaMemoryMb: 1,
		graphicsController: 'VBoxVGA',
		enable3d: false,
		netDeviceType: 'ne2k',
		stateImageUrl: '/vibedos-states/win203.vds.br',
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'storage.fda', url: 'virtual-fat://blank-1440', size: 1474560 },
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win2.vext.br',
				url: edgeExtentUrl('win2'),
				size: 4177920,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-win30',
		name: 'Windows 3.0',
		group: 'Windows',
		osFamily: 'win31',
		osLabel: 'Windows 3.0 (16-bit)',
		description: 'Microsoft Windows 3.0 with Program Manager, Accessories, Games, and CorelDRAW booted natively on vibeDOS over Wisp streaming.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 32,
		vgaMemoryMb: 16,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		netDeviceType: 'ne2k',
		stateImageUrl: '/vibedos-states/win30.vds.br',
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'storage.fda', url: 'virtual-fat://blank-1440', size: 1474560 },
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win30.vext.br',
				url: edgeExtentUrl('win30'),
				size: 25165824,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-win31',
		name: 'Windows 3.1',
		group: 'Windows',
		osFamily: 'win31',
		osLabel: 'Windows 3.1 (16-bit)',
		description: 'Windows 3.1 hard disk image booted natively on vibeDOS with Bochs SVGA and SoundBlaster 16.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 64,
		vgaMemoryMb: 16,
		netDeviceType: 'ne2k',
		stateImageUrl: '/vibedos-states/win31.vds.br',
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'storage.fda', url: 'virtual-fat://blank-1440', size: 1474560 },
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win31.vext.br',
				url: edgeExtentUrl('win31'),
				size: 34463744,
				async: false,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-win95',
		name: 'Windows 95',
		group: 'Windows',
		osFamily: 'win95',
		osLabel: 'Windows 95 (32-bit)',
		description: 'Streamed Windows 95 hard disk image booted natively on vibeDOS with chunked IDE streaming and Bochs SVGA.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 128,
		vgaMemoryMb: 16,
		netDeviceType: 'ne2k',
		stateImageUrl: '/vibedos-states/win95.vds.br',
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win95.vext.br',
				url: edgeExtentUrl('win95'),
				size: 527966208,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-win98',
		name: 'Windows 98',
		group: 'Windows',
		osFamily: 'win98',
		osLabel: 'Windows 98 (32-bit)',
		description: 'Streamed Windows 98 SE hard disk image booted natively on vibeDOS with chunked IDE streaming and 256 MB RAM.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 256,
		vgaMemoryMb: 16,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/win98.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win98.vext.br',
				url: edgeExtentUrl('win98'),
				size: 419430400,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-winme',
		name: 'Windows ME',
		group: 'Windows',
		osFamily: 'win98',
		osLabel: 'Windows ME (32-bit)',
		description: 'Streamed Windows ME hard disk image booted natively on vibeDOS with chunked IDE streaming and 256 MB RAM.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 256,
		vgaMemoryMb: 16,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/winme.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'winme.vext.br',
				url: edgeExtentUrl('winme'),
				size: 21474836480,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-winnt4',
		name: 'Windows NT 4.0',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows NT 4.0 (32-bit)',
		description: 'Streamed Windows NT 4.0 hard disk image booted natively on vibeDOS with chunked IDE streaming and 256 MB RAM.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 256,
		vgaMemoryMb: 16,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/winnt4.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'winnt4.vext.br',
				url: edgeExtentUrl('winnt4'),
				size: 4294967296,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-win2k',
		name: 'Windows 2000',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows 2000 (32-bit)',
		description: 'Streamed Windows 2000 Professional hard disk image booted natively on vibeDOS with chunked IDE streaming and 256 MB RAM.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 256,
		vgaMemoryMb: 16,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: 'https://pages.eli.gift/vibedos/states/win2k.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win2k.vext.br',
				url: edgeExtentUrl('win2k'),
				size: 21474836480,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-win2k-smp',
		name: 'Windows 2000 (SMP 4-CPU)',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows 2000 Pro SMP (32-bit)',
		description:
			'Windows 2000 Professional SP4 upgraded to MPS Multiprocessor PC HAL (halmps.dll) with patched ntkrnlmp.exe removing the 2-CPU Pro license cap (up to 32 CPUs) and 2 GB RAM.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 2048,
		vgaMemoryMb: 32,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: true,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: 'https://pages.eli.gift/vibedos/states/win2k-smp.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win2k-smp.vext.br',
				url: edgeExtentUrl('win2k-smp'),
				size: 21474836480,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-winxp',
		name: 'Windows XP',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows XP (32-bit)',
		description: 'Streamed Windows XP (SandboXP) hard disk image booted natively on vibeDOS over Wisp chunk streaming with 1024 MB RAM.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 1024,
		vgaMemoryMb: 32,
		acpi: false,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/winxp.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'winxp.vext.br',
				url: edgeExtentUrl('winxp'),
				size: 2684215296,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-winxp-x64',
		name: 'Windows XP x64',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows XP Professional x64 (64-bit)',
		description: 'Streamed Windows XP Professional x64 SP2 hard disk image booted natively on vibeDOS over Wisp chunk streaming with 1024 MB RAM.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 1024,
		vgaMemoryMb: 32,
		graphicsController: 'VBoxSVGA',
		acpi: true,
		// Keep ne2k and win2k osFamily (NT5.x grouping) to preserve winxp-x64.vds.br snapshot compatibility.
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: 'https://pages.eli.gift/vibedos/states/winxp-x64.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'winxp-x64.vext.br',
				url: edgeExtentUrl('winxp-x64'),
				size: 4294967296,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-tinyvista',
		name: 'Windows Vista (TinyVista Rev02)',
		group: 'Windows',
		osFamily: 'win7',
		osLabel: 'Windows Vista SP1 (Build 6001, 32-bit)',
		description: 'Windows Vista SP1 (TinyVista Rev02) hard disk image streamed over vibeDOS extent packs.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 1024,
		vgaMemoryMb: 64,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: true,
		netDeviceType: 'e1000',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: 'https://pages.eli.gift/vibedos/states/tinyvista.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'vista.vext.br',
				url: edgeExtentUrl('vista'),
				size: 10737418240,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-wince100',
		name: 'Windows CE 1.0',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows CE 1.0 (Pegasus x86 HLE)',
		description: 'Real x86 Windows CE 1.0 PE32 binaries (shell32.exe, filesys.exe, coredll.dll, wceobstr.dat) launched via X86HleKernel.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 64,
		vgaMemoryMb: 8,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: false,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		storage: {},
	},
	{
		key: 'vibedos-wince200',
		name: 'Windows CE 2.0',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows CE 2.0 (CEPC x86)',
		description: 'Real x86 Windows CE 2.0 (20xSTD.bin) CEPC snapshot booted at 640x480x8 on S3 Trio64.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 64,
		vgaMemoryMb: 8,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: false,
		netDeviceType: 'ne2k',
		stateImageUrl: '/vibedos-states/wince200.vds.br',
		bootOrder: ['hda', 'cdrom', 'fda'],
		storage: {},
	},
	{
		key: 'vibedos-wince211',
		name: 'Windows CE 2.11',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows CE 2.11 (CEPC x86)',
		description: 'Real x86 Windows CE 2.11 CEPC (XIP desktop snapshot).',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 128,
		vgaMemoryMb: 8,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: false,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/wince211.vds.br',
		storage: {},
	},
	{
		key: 'vibedos-wince3',
		name: 'Windows CE 3.0',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows CE 3.0 (CEPC x86)',
		description: 'Real x86 Windows CE 3.0 CEPC (800x600x16 XIP desktop snapshot with Pocket Word, Internet Explorer, and Inbox).',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 64,
		vgaMemoryMb: 8,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: false,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/wince3.vds.br',
		storage: {},
	},
	{
		key: 'vibedos-wince420',
		name: 'Windows CE 4.20',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows CE .NET 4.20 (CEPC x86)',
		description: 'Real x86 Windows CE .NET 4.20 CEPC (800x600x16 XIP desktop snapshot with Internet Explorer and Explorer shell).',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 64,
		vgaMemoryMb: 8,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: false,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/wince420.vds.br',
		storage: {},
	},
	{
		key: 'vibedos-wince500',
		name: 'Windows CE 5.00',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows CE 5.00 (CEPC x86)',
		description: 'Real x86 Windows CE 5.00 CEPC (800x600x16 XIP desktop snapshot with WordPad, Internet Explorer, and Messenger).',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 128,
		vgaMemoryMb: 8,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: false,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/wince500.vds.br',
		storage: {},
	},
	{
		key: 'vibedos-wince600',
		name: 'Windows CE 6.00',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows Embedded CE 6.00 (CEPC x86)',
		description: 'Real x86 Windows Embedded CE 6.00 CEPC (800x600x16 XIP desktop snapshot).',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 128,
		vgaMemoryMb: 16,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: false,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/wince600.vds.br',
		storage: {},
	},
	{
		key: 'vibedos-wince700',
		name: 'Windows Embedded Compact 7',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows Embedded Compact 7 (CE 7.00)',
		description: 'Real x86 Windows Embedded Compact 7 CEPC (800x600x16 XIP desktop snapshot).',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 256,
		vgaMemoryMb: 16,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: false,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/wince700.vds.br',
		storage: {},
	},
	{
		key: 'vibedos-wince800',
		name: 'Windows Embedded Compact 2013',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows Embedded Compact 2013 (CE 8.00)',
		description: 'Real x86 Windows Embedded Compact 2013 CEPC (800x600x16 XIP desktop snapshot).',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 256,
		vgaMemoryMb: 16,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: false,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/wince800.vds.br',
		storage: {},
	},
	{
		key: 'vibedos-dos330',
		name: 'MS-DOS 3.30',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'MS-DOS 3.30 (16-bit)',
		description: 'MS-DOS 3.30 kernel, FAT12/16, INT 21h/33h, and utilities built from ~/src/dos-3.30 (vibe-dos330.wasm).',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 16,
		vgaMemoryMb: 4,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: false,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {},
	},
	{
		key: 'vibedos-dos60',
		name: 'MS-DOS 6.00',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'MS-DOS 6.00 (16-bit)',
		description: 'MS-DOS 6.00 kernel, HIMEM/EMM386, DBLSPACE, DOSSHELL, and INT 33h mouse built from ~/src/dos-6.0 (vibe-dos60.wasm).',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 32,
		vgaMemoryMb: 4,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: false,
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {},
	},
	{
		key: 'vibedos-msdos800',
		name: 'MS-DOS 8.00',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'DOS (16-bit)',
		description: 'Real MS-DOS 8.00 booted from Windows Millennium Edition with real-mode DOS enabled; type win to launch Windows Me.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 512,
		vgaMemoryMb: 32,
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: 'https://pages.eli.gift/vibedos/states/msdos800.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'msdos800.vext.br',
				url: edgeExtentUrl('msdos800'),
				size: 1073741824,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-msdos710',
		name: 'MS-DOS 7.10',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'DOS (16-bit)',
		description: 'MS-DOS 7.10 extracted from Windows 98 SE with LOGO.SYS boot splash, HIMEM, DOSKEY, EDIT, and full C:\\WINDOWS\\COMMAND utilities streamed over Wisp on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 32,
		vgaMemoryMb: 8,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: 'https://pages.eli.gift/vibedos/states/msdos710.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'msdos710.vext.br',
				url: edgeExtentUrl('msdos710'),
				size: 16515072,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-msdos622',
		name: 'MS-DOS 6.22',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'DOS (16-bit)',
		description: 'Classic MS-DOS 6.22 hard disk image with SMARTDRV, DOSKEY, and standard utilities streamed over Wisp and booted natively on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 16,
		vgaMemoryMb: 8,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/msdos622.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'msdos.vext.br',
				url: edgeExtentUrl('msdos'),
				size: 8388608,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-msdos',
		name: 'MS-DOS 4.01',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'DOS (16-bit)',
		description: 'MS-DOS 4.01 boot floppy running natively on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 16,
		vgaMemoryMb: 8,
		bootOrder: ['fda', 'hda', 'cdrom'],
		stateImageUrl: '/vibedos-states/msdos.vds.br',
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'msdos4.img', image: 'msdos4.img', size: 1474560 },
		},
	},
	{
		key: 'vibedos-freegem',
		name: 'FreeDOS 1.1 + FreeGEM',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'DOS (16-bit)',
		description: 'Full 200 MB FreeDOS 1.1 hard disk with the 800x600 SVGA OpenGEM graphical desktop, CuteMouse, DOSLFN, and Wisp chunk streaming on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 32,
		vgaMemoryMb: 16,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/freegem.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'freegem.vext.br',
				url: edgeExtentUrl('freegem'),
				size: 209715200,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-freedos',
		name: 'FreeDOS 7.22',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'DOS (16-bit)',
		description: 'FreeDOS 720 KB floppy image running natively on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 16,
		vgaMemoryMb: 8,
		bootOrder: ['fda', 'hda', 'cdrom'],
		stateImageUrl: '/vibedos-states/freedos.vds.br',
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'freedos722.img', image: 'freedos722.img', size: 737280 },
		},
	},
	{
		key: 'vibedos-drdos',
		name: 'DR DOS 9.0',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'DOS (16-bit)',
		description: 'DR DOS 9.0 FAT16 hard disk image with EMS and LBA support streamed over Wisp and booted natively on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 32,
		vgaMemoryMb: 16,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/drdos.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'drdos9.vext.br',
				url: edgeExtentUrl('drdos9'),
				size: 125829120,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-winnt35',
		name: 'Windows NT 3.51',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows NT 3.51 (32-bit)',
		description: 'Streamed Windows NT 3.51 hard disk image booted natively on vibeDOS over Wisp chunk streaming.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 256,
		vgaMemoryMb: 16,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/winnt35.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'winnt351.vext.br',
				url: edgeExtentUrl('winnt351'),
				size: 245661696,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-winnt31',
		name: 'Windows NT 3.1',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows NT 3.1 (32-bit)',
		description: 'Streamed Windows NT 3.1 hard disk image booted natively on vibeDOS over Wisp chunk streaming.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 256,
		vgaMemoryMb: 16,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/winnt31.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'winnt31.vext.br',
				url: edgeExtentUrl('winnt31'),
				size: 169795584,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-reactos',
		name: 'ReactOS',
		group: 'Windows',
		osFamily: 'reactos',
		osLabel: 'ReactOS (32-bit)',
		description: 'Open-source Windows NT-compatible operating system streamed over Wisp and booted natively on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 1,
		memoryMb: 512,
		vgaMemoryMb: 16,
		acpi: true,
		netDeviceType: 'ne2k',
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/reactos.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'reactos.vext.br',
				url: edgeExtentUrl('reactos'),
				size: 734003200,
				async: true,
				fixedChunkSize: 1048576,
				useParts: false,
			},
		},
	},
	...TINY_WINDOWS_PRESETS,
	{
		key: 'vibedos-86dos',
		name: '86-DOS',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'DOS (16-bit)',
		description: 'Original 86-DOS floppy image booted natively on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 8,
		bootOrder: ['fda', 'hda', 'cdrom'],
		stateImageUrl: '/vibedos-states/86dos.vds.br',
		storage: {
			fda: { kind: 'fda', source: 'remote', label: 'pc86dos.vext.br', url: edgeExtentUrl('pc86dos'), size: 163840, useParts: false },
		},
	},
	{
		key: 'vibedos-psychdos',
		name: 'PsychDOS',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'DOS (16-bit)',
		description: 'PsychDOS hard disk image streamed over Wisp and booted natively on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 128,
		vgaMemoryMb: 16,
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/psychdos.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'psychdos.vext.br',
				url: edgeExtentUrl('psychdos'),
				size: 549453824,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-xcom',
		name: 'FreeDOS with Xcom',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'DOS (16-bit)',
		description: 'FreeDOS floppy image with Xcom file manager booted natively on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 64,
		vgaMemoryMb: 16,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'remote', label: 'xcom144.vext.br', url: edgeExtentUrl('xcom144'), size: 1474560, useParts: false },
		},
	},
	{
		key: 'vibedos-cpm386',
		name: 'CP/M-386',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'CP/M-386',
		description: 'CP/M-386 floppy image booted natively on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 64,
		vgaMemoryMb: 16,
		bootOrder: ['fda', 'hda', 'cdrom'],
		stateImageUrl: '/vibedos-states/cpm386.vds.br',
		storage: {
			fda: { kind: 'fda', source: 'remote', label: 'cpm386.vext.br', url: edgeExtentUrl('cpm386'), size: 1474560, useParts: false },
		},
	},
	{
		key: 'vibedos-linux',
		name: 'Linux 2.6',
		group: 'Linux',
		osFamily: 'linux',
		osLabel: 'Linux 2.6 (32-bit)',
		description: 'Compact Buildroot Linux 2.6 live CD image with BusyBox shell booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 256,
		vgaMemoryMb: 16,
		bootOrder: ['cdrom', 'hda', 'fda'],
		storage: {
			cdrom: { kind: 'cdrom', source: 'preset', label: 'linux.iso', image: 'linux.iso', size: 5666816 },
		},
	},
	{
		key: 'vibedos-linux3',
		name: 'Linux 3',
		group: 'Linux',
		osFamily: 'linux',
		osLabel: 'Linux 3.x (32-bit)',
		description: 'Linux 3.x live CD image with networking tools and BusyBox booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 512,
		vgaMemoryMb: 16,
		bootOrder: ['cdrom', 'hda', 'fda'],
		stateImageUrl: 'https://pages.eli.gift/vibedos/states/linux3.vds.br',
		storage: {
			cdrom: { kind: 'cdrom', source: 'preset', label: 'linux3.iso', image: 'linux3.iso', size: 8638464 },
		},
	},
	{
		key: 'vibedos-linux4',
		name: 'Linux 4',
		group: 'Linux',
		osFamily: 'linux',
		osLabel: 'Linux 4 (32-bit)',
		description: 'Compact Linux 4 live CD image booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 512,
		vgaMemoryMb: 16,
		bootOrder: ['cdrom', 'hda', 'fda'],
		storage: {
			cdrom: { kind: 'cdrom', source: 'remote', label: 'linux4.iso', url: edgeImageUrl('linux4.iso'), size: 7731200, async: false, useParts: false },
		},
	},
	{
		key: 'vibedos-basiclinux',
		name: 'BasicLinux',
		group: 'Linux',
		osFamily: 'linux',
		osLabel: 'BasicLinux (32-bit)',
		description: 'Lightweight BasicLinux hard disk image booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 128,
		vgaMemoryMb: 16,
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/basiclinux.vds.br',
		storage: {
			hda: { kind: 'hda', source: 'remote', label: 'bl3-5.vext.br', url: edgeExtentUrl('bl3-5'), size: 104857600, async: true, useParts: false },
		},
	},
	{
		key: 'vibedos-dsl',
		name: 'Damn Small Linux',
		group: 'Linux',
		osFamily: 'linux',
		osLabel: 'Damn Small Linux (32-bit)',
		description: 'Damn Small Linux 4.11 live CD image booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 512,
		vgaMemoryMb: 16,
		bootOrder: ['cdrom', 'hda', 'fda'],
		stateImageUrl: 'https://pages.eli.gift/vibedos/states/dsl.vds.br',
		storage: {
			cdrom: { kind: 'cdrom', source: 'remote', label: 'dsl-4.11.rc2.iso', url: edgeImageUrl('dsl-4.11.rc2.iso'), size: 52824064, async: false, useParts: false },
		},
	},
	{
		key: 'vibedos-tinycore',
		name: 'TinyCore Linux',
		group: 'Linux',
		osFamily: 'linux',
		osLabel: 'TinyCore Linux (32-bit)',
		description: 'TinyCore Linux 11.0 live CD image booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 512,
		vgaMemoryMb: 16,
		bootOrder: ['cdrom', 'hda', 'fda'],
		stateImageUrl: '/vibedos-states/tinycore.vds.br',
		storage: {
			cdrom: { kind: 'cdrom', source: 'remote', label: 'TinyCore-11.0.iso', url: edgeImageUrl('TinyCore-11.0.iso'), size: 19922944, async: false, useParts: false },
		},
	},
	{
		key: 'vibedos-elks',
		name: 'ELKS',
		group: 'Linux',
		osFamily: 'linux',
		osLabel: 'ELKS (16-bit)',
		description: 'Embeddable Linux Kernel Subset 16-bit disk image booted natively on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 8,
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/elks.vds.br',
		storage: {
			hda: { kind: 'hda', source: 'remote', label: 'elks-hd32-fat.vext.br', url: edgeExtentUrl('elks-hd32-fat'), size: 32514048, async: true, useParts: false },
		},
	},
	{
		key: 'vibedos-freebsd',
		name: 'FreeBSD',
		group: 'BSD & Unix',
		osFamily: 'freebsd',
		osLabel: 'FreeBSD (32-bit)',
		description: 'Streamed FreeBSD hard disk image booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 512,
		vgaMemoryMb: 16,
		bootOrder: ['hda', 'cdrom', 'fda'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'freebsd.vext.br',
				url: edgeExtentUrl('freebsd'),
				size: 2147483648,
				async: true,
				fixedChunkSize: 1048576,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-openbsd',
		name: 'OpenBSD',
		group: 'BSD & Unix',
		osFamily: 'freebsd',
		osLabel: 'OpenBSD (32-bit)',
		description: 'Streamed OpenBSD hard disk image booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 512,
		vgaMemoryMb: 16,
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/openbsd.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'openbsd.vext.br',
				url: edgeExtentUrl('openbsd'),
				size: 1073741824,
				async: true,
				fixedChunkSize: 1048576,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-netbsd',
		name: 'NetBSD',
		group: 'BSD & Unix',
		osFamily: 'freebsd',
		osLabel: 'NetBSD (32-bit)',
		description: 'Streamed NetBSD hard disk image booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 512,
		vgaMemoryMb: 16,
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/netbsd.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'netbsd.vext.br',
				url: edgeExtentUrl('netbsd'),
				size: 511000064,
				async: true,
				fixedChunkSize: 1048576,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-minix',
		name: 'Minix 3.3',
		group: 'BSD & Unix',
		osFamily: 'freebsd',
		osLabel: 'Minix 3.3 (32-bit)',
		description: 'Minix 3.3 microkernel live CD streamed over Wisp and booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 256,
		vgaMemoryMb: 16,
		bootOrder: ['cdrom', 'hda', 'fda'],
		storage: {
			cdrom: {
				kind: 'cdrom',
				source: 'remote',
				label: 'minix-3.3.0.iso',
				url: edgeImageUrl('minix-3.3.0.iso'),
				size: 605581312,
				async: true,
				fixedChunkSize: 1048576,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-unixv7',
		name: 'Unix V7',
		group: 'BSD & Unix',
		osFamily: 'freebsd',
		osLabel: 'Unix V7 (x86)',
		description: 'Seventh Edition Unix x86 disk image streamed over Wisp and booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 128,
		vgaMemoryMb: 16,
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: 'https://pages.eli.gift/vibedos/states/unixv7.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'unix-v7.vext.br',
				url: edgeExtentUrl('unix-v7'),
				size: 152764416,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-kolibri',
		name: 'KolibriOS',
		group: 'Hobby & Retro OS',
		osFamily: 'kolibri',
		osLabel: 'KolibriOS',
		description: 'Fast assembly-written graphical operating system fitting on a 1.44 MB floppy, booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 256,
		vgaMemoryMb: 16,
		bootOrder: ['fda', 'hda', 'cdrom'],
		stateImageUrl: '/vibedos-states/kolibri.vds.br',
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'kolibri.img', image: 'kolibri.img', size: 1474560 },
		},
	},
	{
		key: 'vibedos-floppybird',
		name: 'Floppy Bird',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Bootable Floppy Game',
		description: 'x86 assembly Floppy Bird game booting directly from floppy on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 8,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'floppybird.img', image: 'floppybird.img', size: 1474560 },
		},
	},
	{
		key: 'vibedos-tetros',
		name: 'TetrOS',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Boot Sector Game (512 B)',
		description: 'Tetris clone fitting inside a single 512-byte x86 boot sector, booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 8,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'tetros.img', image: 'tetros.img', size: 512 },
		},
	},
	{
		key: 'vibedos-invaders',
		name: 'Invaders',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Boot Sector Game (512 B)',
		description: 'Space Invaders written in 512 bytes of x86 boot sector assembly, booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 8,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'invaders.img', image: 'invaders.img', size: 512 },
		},
	},
	{
		key: 'vibedos-pillman',
		name: 'Pillman',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Boot Sector Game (512 B)',
		description: 'Pac-Man inspired maze game in a 512-byte boot sector, booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 8,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'pillman.img', image: 'pillman.img', size: 512 },
		},
	},
	{
		key: 'vibedos-bootrogue',
		name: 'bootRogue',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Boot Sector Game (512 B)',
		description: 'Roguelike dungeon crawler in a 512-byte x86 boot sector, booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 8,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'bootrogue.img', image: 'bootrogue.img', size: 512 },
		},
	},
	{
		key: 'vibedos-dino',
		name: 'dino',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Boot Sector Game (512 B)',
		description: 'Endless runner dinosaur game in a 512-byte x86 boot sector, booted on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 8,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'bootdino.img', image: 'bootdino.img', size: 512 },
		},
	},
	{
		key: 'vibedos-bootchess',
		name: 'BootChess',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Bootable Floppy Game',
		description: 'Compact x86 chess engine booting directly from floppy on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 8,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'bootchess.img', image: 'bootchess.img', size: 1474560 },
		},
	},
	{
		key: 'vibedos-doof',
		name: 'DOOF',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Bootable Floppy Game',
		description: 'First-person raycaster game booting from a 1.44 MB floppy on vibeDOS.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 8,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'doof-1440.img', image: 'doof-1440.img', size: 1474560 },
		},
	},
];

// Legacy built-in non-vibeDOS preset IDs pruned from persisted stores during migration.
const LEGACY_BUILTIN_PRESET_IDS = new Set<string>(["unkernel-alpine","unkernel-debian","unkernel-ubuntu","doswasmx-win95","doswasmx-win31","doswasmx-win101","doswasmx-msdos","doswasmx-freedos","doswasmx-dos","freedos","msdos4","windows1","kolibri","linux","linux3","msdos622","windows31","windows95","windows98","windows2000","windowsxp","floppybird","tetros","invaders","pillman","bootrogue","dino","bootchess","doof","archlinux","copy-skiffos","serenity","redox","helenos","fiwix","haiku","beos","drdos","quantixos","chip4504","forthos","chimaeraos","freegem","xcom","psychdos","86dos","oberon","gentleos16","gentleos32","windows2","linux4","basiclinux","xpud","elks","dsl","xwoaf","minix","unix-v7","mu","openbsd","netbsd","sortix","solos","bootbasic","bootlogo","bootos","sectorlisp","sectorforth","stillalive","hello-v86","duskos","windows-me","windowsnt4","windowsnt35","windowsnt3","windows30","tilck","sanos","386bsd","freebsd","reactos","skift","snowdrop","cpm386","openwrt","qnx","qnx6","9front","9legacy","plan9","mobius","android","android4","tinycore","slitaz","freenos","syllable","toaruos","nopeos","soso","pcmos","jx","house","bleskos","boneos","mikeos","bluejay","t3xforth","nanoshell","catk","mcp","ibm-exploring","leetos","newos","newos-notion","aros-broadway","icaros","tinyaros","dancy","curios","os64","ipxe","netboot.xyz","squeaknos","chokanji4","archhurd","prettyos","vanadium","xenus","mojo","bsdos","asuro"]);

const LEGACY_VM_ALIASES: Record<string, string> = {
	windows1: 'vibedos-win101',
	win20: 'vibedos-win203',
	windows2: 'vibedos-win203',
	windows30: 'vibedos-win30',
	windows31: 'vibedos-win31',
	windows95: 'vibedos-win95',
	windows98: 'vibedos-win98',
	'windows-me': 'vibedos-winme',
	windowsnt4: 'vibedos-winnt4',
	windowsnt35: 'vibedos-winnt35',
	winnt351: 'vibedos-winnt35',
	windowsnt3: 'vibedos-winnt31',
	windows2000: 'vibedos-win2k',
	'win2k-smp': 'vibedos-win2k-smp',
	win2ksmp: 'vibedos-win2k-smp',
	windows2000smp: 'vibedos-win2k-smp',
	windowsxp: 'vibedos-winxp',
	winxpx64: 'vibedos-winxp-x64',
	windowsxpx64: 'vibedos-winxp-x64',
	xp64: 'vibedos-winxp-x64',
	vista: 'vibedos-tinyvista',
	winvista: 'vibedos-tinyvista',
	windowsvista: 'vibedos-tinyvista',
	tinyvista: 'vibedos-tinyvista',
	win7: 'vibedos-tiny7',
	windows7: 'vibedos-tiny7',
	tiny7: 'vibedos-tiny7',
	win81: 'vibedos-tiny81',
	windows81: 'vibedos-tiny81',
	tiny81: 'vibedos-tiny81',
	win10: 'vibedos-tiny10',
	windows10: 'vibedos-tiny10',
	tiny10: 'vibedos-tiny10',
	win11: 'vibedos-tiny11',
	windows11: 'vibedos-tiny11',
	tiny11: 'vibedos-tiny11',
	wince10: 'vibedos-wince100',
	wince100: 'vibedos-wince100',
	wince20: 'vibedos-wince200',
	wince200: 'vibedos-wince200',
	wince21: 'vibedos-wince211',
	wince211: 'vibedos-wince211',
	wince3: 'vibedos-wince3',
	wince30: 'vibedos-wince3',
	wince300: 'vibedos-wince3',
	wince42: 'vibedos-wince420',
	wince420: 'vibedos-wince420',
	wince50: 'vibedos-wince500',
	wince500: 'vibedos-wince500',
	wince60: 'vibedos-wince600',
	wince600: 'vibedos-wince600',
	wince70: 'vibedos-wince700',
	wince700: 'vibedos-wince700',
	wince80: 'vibedos-wince800',
	wince800: 'vibedos-wince800',
	dos330: 'vibedos-dos330',
	dos60: 'vibedos-dos60',
	reactos: 'vibedos-reactos',
	msdos4: 'vibedos-msdos',
	msdos622: 'vibedos-msdos622',
	freedos: 'vibedos-freedos',
	freegem: 'vibedos-freegem',
	drdos: 'vibedos-drdos',
	'86dos': 'vibedos-86dos',
	psychdos: 'vibedos-psychdos',
	xcom: 'vibedos-xcom',
	cpm386: 'vibedos-cpm386',
	linux: 'vibedos-linux',
	linux3: 'vibedos-linux3',
	linux4: 'vibedos-linux4',
	basiclinux: 'vibedos-basiclinux',
	dsl: 'vibedos-dsl',
	tinycore: 'vibedos-tinycore',
	elks: 'vibedos-elks',
	freebsd: 'vibedos-freebsd',
	openbsd: 'vibedos-openbsd',
	netbsd: 'vibedos-netbsd',
	minix: 'vibedos-minix',
	'unix-v7': 'vibedos-unixv7',
	kolibri: 'vibedos-kolibri',
	floppybird: 'vibedos-floppybird',
	tetros: 'vibedos-tetros',
	invaders: 'vibedos-invaders',
	pillman: 'vibedos-pillman',
	bootrogue: 'vibedos-bootrogue',
	dino: 'vibedos-dino',
	bootchess: 'vibedos-bootchess',
	doof: 'vibedos-doof',
};

export function createDefaultVms(): VmConfig[] {
	return PRESET_SEEDS.filter((seed) => (seed.engine ?? 'vibedos') === 'vibedos').map((seed, index) => {
		const engine: VmEngine = 'vibedos';
		const adapters = createDefaultAdapters(index + 1);
		if (seed.netDeviceType) adapters[0].type = seed.netDeviceType;
		const vgaMemoryMb = seed.vgaMemoryMb ?? 16;
		const graphicsController =
			seed.graphicsController ??
			defaultGraphicsController({ engine, osFamily: seed.osFamily });
		const enable3d =
			is3dCapableController(graphicsController) &&
			(seed.enable3d ?? defaultEnable3d({ engine, graphicsController }));
		return {
		id: seed.key,
		name: seed.name,
		group: seed.group,
		osFamily: seed.osFamily,
		osLabel: seed.osLabel,
		description: seed.description,
		engine,
		cpuCount: Math.max(1, seed.cpuCount ?? 1),
		unrestrictedResources: true,
		memoryMb: seed.memoryMb ?? 128,
		vgaMemoryMb,
		vramMb: vgaMemoryMb,
		graphicsController,
		enable3d,
		bootOrder: seed.bootOrder ? [...seed.bootOrder] : ['fda', 'hda', 'cdrom'],
		acpi:
			seed.acpi ??
			(seed.osFamily === 'win98' ||
				seed.osFamily === 'win2k' ||
				seed.osFamily === 'win7' ||
				seed.osFamily === 'win81' ||
				seed.osFamily === 'win10' ||
				seed.osFamily === 'win11' ||
				seed.osFamily === 'reactos' ||
				seed.osFamily === 'linux' ||
				seed.osFamily === 'archlinux' ||
				seed.osFamily === 'debian'),
		fastBoot: seed.fastBoot ?? false,
		bootMenu: false,
		scalePercent: 100,
		audioEnabled: true,
		audioController: 'sb16',
		storage: {
			...(seed.storage.fda ? { fda: { ...seed.storage.fda } } : {}),
			...(seed.storage.hda ? { hda: { ...seed.storage.hda } } : {}),
			...(seed.storage.cdrom
				? { cdrom: { ...seed.storage.cdrom } }
				: engine === 'vibedos' && seed.group === 'Windows'
					? { cdrom: { ...VIBEDOS_NET_TOOLS_SLOT } }
					: {}),
		},
		adapters,
		serialPorts: createDefaultSerialPorts(),
		usbEnabled: false,
		sharedFolders: [],
		showMenubar: true,
		showStatusbar: true,
		hostKey: 'ControlRight',
		presetKey: seed.key,
		...(seed.stateImageUrl ? { stateImageUrl: seed.stateImageUrl } : {}),
		...(seed.v86StateUrl ? { v86StateUrl: seed.v86StateUrl } : {}),
		...(seed.v86_64StateUrl ? { v86_64StateUrl: seed.v86_64StateUrl } : {}),
		...(seed.preserveMacFromState !== undefined ? { preserveMacFromState: seed.preserveMacFromState } : {}),
		...(seed.needsClockSync !== undefined ? { needsClockSync: seed.needsClockSync } : {}),
		...(seed.filesystemBaseUrl ? { filesystemBaseUrl: seed.filesystemBaseUrl } : {}),
		};
	});
}

function cloneVmConfig(vm: VmConfig): VmConfig {
	return {
		...vm,
		bootOrder: [...vm.bootOrder],
		storage: {
			...(vm.storage.fda ? { fda: { ...vm.storage.fda } } : {}),
			...(vm.storage.hda ? { hda: { ...vm.storage.hda } } : {}),
			...(vm.storage.cdrom ? { cdrom: { ...vm.storage.cdrom } } : {}),
		},
		adapters: vm.adapters.map((adapter) => ({
			...adapter,
			portForwarding: adapter.portForwarding.map((rule) => ({ ...rule })),
		})),
		serialPorts: vm.serialPorts.map((port) => ({ ...port })),
		sharedFolders: vm.sharedFolders.map((folder) => ({ ...folder })),
	};
}

function cloneNetwork(net: VirtualNetwork): VirtualNetwork {
	return {
		...net,
		portForwarding: net.portForwarding.map((rule) => ({ ...rule })),
	};
}

interface PersistedPayload {
	version: 1;
	vms: VmConfig[];
	networks: VirtualNetwork[];
}

interface PersistedSuspendedRecord {
	key: string;
	vmId: string;
	engine: VibeDosEngine;
	stateBytes: ArrayBuffer;
	previewDataUrl?: string;
	savedAt: number;
}

const SNAPSHOT_IDB_NAME = 'vibebox-snapshots-v1';
const SNAPSHOT_IDB_STORE = 'suspended';

function openSnapshotIdb(): Promise<IDBDatabase | null> {
	if (typeof indexedDB === 'undefined' || typeof indexedDB.open !== 'function') {
		return Promise.resolve(null);
	}
	return new Promise((resolve) => {
		try {
			const req = indexedDB.open(SNAPSHOT_IDB_NAME, 1);
			req.onupgradeneeded = () => {
				const db = req.result;
				if (!db.objectStoreNames.contains(SNAPSHOT_IDB_STORE)) {
					db.createObjectStore(SNAPSHOT_IDB_STORE, { keyPath: 'key' });
				}
			};
			req.onsuccess = () => resolve(req.result);
			req.onerror = () => resolve(null);
		} catch {
			resolve(null);
		}
	});
}

function backendStateKey(vmId: string, engine: VibeDosEngine): string {
	return `${vmId}::${engine}`;
}

export class VibeBoxStore {
	private vms: VmConfig[] = [];
	private networks: VirtualNetwork[] = [];
	private states = new Map<string, VmState>();
	private snapshots = new Map<string, VmSnapshot[]>();
	private previews = new Map<string, string>();
	private discardedSavedState = new Set<string>();
	private suspendedStates = new Map<string, { stateBytes: ArrayBuffer; previewDataUrl?: string; savedAt: number }>();
	private sortMode: 'default' | 'asc' | 'desc' = 'default';
	private listeners = new Set<() => void>();

	readonly uploadedFiles = new Map<string, { name: string; buffer: ArrayBuffer }>();

	constructor() {
		this.load();
		void this.hydratePersistedSuspendedStates();
	}

	private engineFor(vmId: string, engine?: VibeDosEngine): VibeDosEngine {
		if (engine) return engine;
		return vibeDosEngineOf(this.vms.find((vm) => vm.id === vmId));
	}

	private async hydratePersistedSuspendedStates(): Promise<void> {
		const db = await openSnapshotIdb();
		if (!db) return;
		try {
			await new Promise<void>((resolve) => {
				const tx = db.transaction(SNAPSHOT_IDB_STORE, 'readonly');
				const store = tx.objectStore(SNAPSHOT_IDB_STORE);
				const req = store.getAll();
				req.onsuccess = () => {
					const records = Array.isArray(req.result) ? (req.result as PersistedSuspendedRecord[]) : [];
					let changed = false;
					for (const rec of records) {
						if (!rec || !rec.key || !(rec.stateBytes instanceof ArrayBuffer) || rec.stateBytes.byteLength === 0) {
							continue;
						}
						if (!this.suspendedStates.has(rec.key)) {
							this.suspendedStates.set(rec.key, {
								stateBytes: rec.stateBytes,
								previewDataUrl: rec.previewDataUrl,
								savedAt: rec.savedAt,
							});
							changed = true;
						}
					}
					if (changed) this.notify();
					resolve();
				};
				req.onerror = () => resolve();
			});
		} catch {
			// ignore IndexedDB read errors
		} finally {
			db.close();
		}
	}

	private persistSuspendedRecord(rec: PersistedSuspendedRecord): void {
		void openSnapshotIdb().then((db) => {
			if (!db) return;
			try {
				const tx = db.transaction(SNAPSHOT_IDB_STORE, 'readwrite');
				tx.objectStore(SNAPSHOT_IDB_STORE).put(rec);
				tx.oncomplete = () => db.close();
				tx.onerror = () => db.close();
				tx.onabort = () => db.close();
			} catch {
				db.close();
			}
		});
	}

	private deletePersistedSuspendedRecord(key: string): void {
		void openSnapshotIdb().then((db) => {
			if (!db) return;
			try {
				const tx = db.transaction(SNAPSHOT_IDB_STORE, 'readwrite');
				tx.objectStore(SNAPSHOT_IDB_STORE).delete(key);
				tx.oncomplete = () => db.close();
				tx.onerror = () => db.close();
				tx.onabort = () => db.close();
			} catch {
				db.close();
			}
		});
	}

	private load(): void {
		const defaults = createDefaultVms();
		const defaultNets = createDefaultNetworks();
		try {
			const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
			if (!raw) {
				this.vms = defaults;
				this.networks = defaultNets;
				return;
			}
			const parsed = JSON.parse(raw) as Partial<PersistedPayload>;
			let migrated = false;
			if (parsed && parsed.version === 1 && Array.isArray(parsed.vms) && parsed.vms.length > 0) {
				const defaultById = new Map(defaults.map((d) => [d.id, d]));
				const seenIds = new Set<string>();
				const loaded: VmConfig[] = [];
				for (const vm of parsed.vms) {
					const rawEngine = (vm as { engine?: string }).engine;
					const norm = this.normalizeVm(vm);
					if (norm.id === 'windows30-old' || seenIds.has(norm.id)) {
						migrated = true;
						continue;
					}
					const isLegacyBuiltin =
						!defaultById.has(norm.id) &&
						(LEGACY_BUILTIN_PRESET_IDS.has(norm.id) ||
							(Boolean(norm.presetKey) && LEGACY_BUILTIN_PRESET_IDS.has(norm.presetKey!)));
					if (isLegacyBuiltin && rawEngine !== 'vibedos') {
						migrated = true;
						continue;
					}
					if (rawEngine !== 'vibedos') {
						migrated = true;
					}
					seenIds.add(norm.id);
					const def = defaultById.get(norm.id);
					if (def && (norm.group === 'Systems' || norm.group === 'Games' || (norm.id === 'bsdos' && norm.group === 'DOS'))) {
						norm.group = def.group;
					}
					if (def && norm.id === 'linux4' && norm.name === 'Linux') {
						norm.name = def.name;
					}
					if (
						def &&
						norm.osFamily === 'win2k' &&
						def.osFamily !== 'win2k' &&
						(norm.id === 'vibedos-tinyvista' ||
							norm.id === 'vibedos-tiny7' ||
							norm.id === 'vibedos-tiny81' ||
							norm.id === 'vibedos-tiny10' ||
							norm.id === 'vibedos-tiny11' ||
							norm.id === 'vibedos-reactos')
					) {
						norm.osFamily = def.osFamily;
						migrated = true;
					}
					if (
						def &&
						norm.id === 'vibedos-tiny81' &&
						/64-bit/i.test(norm.osLabel) &&
						(norm.name !== def.name || norm.osLabel !== def.osLabel || norm.description !== def.description)
					) {
						norm.name = def.name;
						norm.osLabel = def.osLabel;
						norm.description = def.description;
						migrated = true;
					}
					if (def) {
						const targetCpus = def.cpuCount ?? 1;
						if ((norm.cpuCount ?? 0) < targetCpus) {
							norm.cpuCount = targetCpus;
							migrated = true;
						}
						if (norm.memoryMb < def.memoryMb) {
							norm.memoryMb = def.memoryMb;
							migrated = true;
						}
						if (norm.vgaMemoryMb < def.vgaMemoryMb) {
							norm.vgaMemoryMb = def.vgaMemoryMb;
							norm.vramMb = def.vgaMemoryMb;
							migrated = true;
						}
						if (
							(norm.id === 'vibedos-win101' || norm.id === 'vibedos-win203') &&
							norm.vgaMemoryMb === 8 &&
							norm.graphicsController === 'VBoxSVGA' &&
							norm.enable3d === true
						) {
							norm.vgaMemoryMb = def.vgaMemoryMb;
							norm.vramMb = def.vgaMemoryMb;
							norm.graphicsController = def.graphicsController;
							norm.enable3d = def.enable3d;
							migrated = true;
						}
					}
					if (def && def.stateImageUrl !== undefined) {
						const curState = typeof norm.stateImageUrl === 'string' ? norm.stateImageUrl.trim() : '';
						const defIsRemote = /^https?:\/\//i.test(def.stateImageUrl);
						const curIsStaleLocal = defIsRemote && curState.startsWith('/vibedos-states/');
						const curIsStaleRemoteWinxp =
							def.presetKey === 'vibedos-winxp' &&
							def.stateImageUrl === '/vibedos-states/winxp.vds.br' &&
							curState === 'https://pages.eli.gift/vibedos/states/winxp.vds.br';
						if (!curState || curIsStaleLocal || curIsStaleRemoteWinxp) {
							if (norm.stateImageUrl !== def.stateImageUrl) {
								norm.stateImageUrl = def.stateImageUrl;
								migrated = true;
							}
						}
					}
					if (def && def.adapters[0]?.type === 'e1000' && norm.adapters[0]?.type === 'ne2k') {
						norm.adapters[0].type = 'e1000';
						migrated = true;
					}
					if (def && norm.id === 'vibedos-win101' && !norm.storage.hda && def.storage.hda) {
						norm.storage.hda = { ...def.storage.hda };
					}
					if (
						norm.id === 'vibedos-tinyvista' ||
						norm.presetKey === 'vibedos-tinyvista'
					) {
						let strippedStaleIso = false;
						for (const slotKey of ['cdrom', 'hda', 'fda'] as const) {
							const slot = norm.storage[slotKey];
							if (!slot) continue;
							const matchesStaleIso =
								(typeof slot.url === 'string' && STALE_TINYVISTA_ISO_RE.test(slot.url)) ||
								(typeof slot.label === 'string' && STALE_TINYVISTA_ISO_RE.test(slot.label)) ||
								(typeof slot.image === 'string' && STALE_TINYVISTA_ISO_RE.test(slot.image));
							if (matchesStaleIso) {
								delete norm.storage[slotKey];
								strippedStaleIso = true;
								migrated = true;
							}
						}
						if (!norm.storage.hda && def?.storage.hda) {
							norm.storage.hda = { ...def.storage.hda };
							migrated = true;
						}
						if (def && (strippedStaleIso || norm.bootOrder[0] !== 'hda')) {
							norm.bootOrder = [...def.bootOrder];
							migrated = true;
						}
					}
					if (
						def &&
						!norm.storage.cdrom &&
						def.storage.cdrom &&
						def.storage.cdrom.url === VIBEDOS_NET_TOOLS_SLOT.url
					) {
						norm.storage.cdrom = { ...def.storage.cdrom };
					}
					for (const slotKey of ['hda', 'fda'] as const) {
						const slot = norm.storage[slotKey];
						if (slot?.url && LEGACY_IMG_URL_TO_VEXT[slot.url]) {
							const mapped = LEGACY_IMG_URL_TO_VEXT[slot.url];
							slot.url = mapped.url;
							slot.label = mapped.label;
							if (slotKey === 'hda') slot.async = true;
							migrated = true;
						}
					}
					if (
						def?.storage.hda &&
						norm.storage.hda &&
						norm.storage.hda.source === 'remote' &&
						norm.storage.hda.label === def.storage.hda.label &&
						(norm.id === 'vibedos-tiny10' ||
							norm.id === 'vibedos-tiny11' ||
							norm.id === 'vibedos-tiny81' ||
							norm.id === 'vibedos-tiny7' ||
							norm.id === 'vibedos-tinyvista' ||
							norm.id === 'vibedos-winxp' ||
							norm.id === 'vibedos-winxp-x64' ||
							norm.id === 'vibedos-win2k' ||
							norm.id === 'vibedos-win2k-smp' ||
							norm.id === 'vibedos-win95' ||
							norm.id === 'vibedos-win98' ||
							norm.id === 'vibedos-win203' ||
							norm.id === 'vibedos-win30' ||
							norm.id === 'vibedos-win31' ||
							norm.id === 'vibedos-winme' ||
							norm.id === 'vibedos-winnt31' ||
							norm.id === 'vibedos-winnt35' ||
							norm.id === 'vibedos-winnt4' ||
							norm.id === 'vibedos-reactos' ||
							norm.id === 'vibedos-msdos622' ||
							norm.id === 'vibedos-drdos' ||
							norm.id === 'vibedos-basiclinux' ||
							norm.id === 'vibedos-elks' ||
							norm.id === 'vibedos-openbsd' ||
							norm.id === 'vibedos-freebsd' ||
							norm.id === 'vibedos-netbsd') &&
						(norm.storage.hda.url !== def.storage.hda.url || norm.storage.hda.size !== def.storage.hda.size)
					) {
						norm.storage.hda = { ...def.storage.hda };
						migrated = true;
					}
					if (
						def?.storage.fda &&
						norm.storage.fda &&
						norm.storage.fda.source === 'remote' &&
						norm.storage.fda.label === def.storage.fda.label &&
						(norm.id === 'vibedos-86dos' || norm.id === 'vibedos-cpm386') &&
						(norm.storage.fda.url !== def.storage.fda.url || norm.storage.fda.size !== def.storage.fda.size)
					) {
						norm.storage.fda = { ...def.storage.fda };
						migrated = true;
					}
					loaded.push(norm);
				}
				for (const def of defaults) {
					if (!seenIds.has(def.id)) {
						seenIds.add(def.id);
						loaded.push(def);
						migrated = true;
					}
				}
				this.vms = loaded;
			} else {
				this.vms = defaults;
			}
			if (parsed && parsed.version === 1 && Array.isArray(parsed.networks) && parsed.networks.length > 0) {
				this.networks = parsed.networks.map((net) => cloneNetwork(net));
			} else {
				this.networks = defaultNets;
			}
			if (migrated) this.persist();
		} catch {
			this.vms = defaults;
			this.networks = defaultNets;
		}
	}

	private normalizeVm(vm: VmConfig): VmConfig {
		const copy = cloneVmConfig(vm);
		copy.engine = 'vibedos';
		copy.unrestrictedResources = copy.unrestrictedResources ?? true;
		copy.cpuCount = Math.max(1, Math.min(VIBEDOS_MAX_CPUS, Math.floor(copy.cpuCount ?? 1)));
		copy.memoryMb = Math.max(4, Math.min(VIBEDOS_MAX_MEMORY_MB, Math.round(copy.memoryMb || 128)));
		if (copy.vibeDosEngine !== undefined && !isVibeDosEngine(copy.vibeDosEngine)) {
			delete copy.vibeDosEngine;
		}
		delete (copy as { unkernelDistro?: unknown }).unkernelDistro;
		while (copy.adapters.length < 4) {
			const idx = copy.adapters.length;
			copy.adapters.push({
				index: idx,
				enabled: false,
				attachment: 'none',
				networkName: '',
				type: 'ne2k',
				mac: generateMac(),
				cableConnected: true,
				relayUrl: DEFAULT_WISP_RELAY,
				portForwarding: [],
			});
		}
		if (copy.serialPorts.length === 0) copy.serialPorts = createDefaultSerialPorts();
		const resolvedVram = Math.max(
			1,
			Math.min(
				VIBEDOS_MAX_VRAM_MB,
				typeof copy.vgaMemoryMb === 'number' && Number.isFinite(copy.vgaMemoryMb) && copy.vgaMemoryMb > 0
					? Math.round(copy.vgaMemoryMb)
					: typeof copy.vramMb === 'number' && Number.isFinite(copy.vramMb) && copy.vramMb > 0
						? Math.round(copy.vramMb)
						: 8
			)
		);
		copy.vgaMemoryMb = resolvedVram;
		copy.vramMb = resolvedVram;
		if (
			!copy.graphicsController ||
			!GRAPHICS_CONTROLLERS.includes(copy.graphicsController)
		) {
			copy.graphicsController = defaultGraphicsController(copy);
		}
		if (!is3dCapableController(copy.graphicsController)) {
			copy.enable3d = false;
		} else if (typeof copy.enable3d !== 'boolean') {
			copy.enable3d = defaultEnable3d(copy);
		}
		return copy;
	}

	private persist(): void {
		try {
			if (typeof localStorage === 'undefined') return;
			const payload: PersistedPayload = {
				version: 1,
				vms: this.vms,
				networks: this.networks,
			};
			localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
		} catch {
			// quota or private mode: keep state in memory
		}
	}

	private notify(): void {
		for (const listener of this.listeners) {
			try {
				listener();
			} catch (error) {
				console.error('vibeBoxStore listener error:', error);
			}
		}
	}

	subscribe(fn: () => void): () => void {
		this.listeners.add(fn);
		return () => {
			this.listeners.delete(fn);
		};
	}

	getVms(): VmConfig[] {
		if (this.sortMode === 'asc') {
			return this.vms.map((vm) => cloneVmConfig(vm)).sort((a, b) => a.name.localeCompare(b.name));
		}
		if (this.sortMode === 'desc') {
			return this.vms.map((vm) => cloneVmConfig(vm)).sort((a, b) => b.name.localeCompare(a.name));
		}
		const flagshipOrder = [
			'vibedos-tiny11',
			'vibedos-tiny10',
			'vibedos-tiny81',
			'vibedos-tiny7',
			'vibedos-tinyvista',
			'vibedos-winxp-x64',
			'vibedos-winxp',
			'vibedos-win2k-smp',
			'vibedos-win2k',
			'vibedos-winnt4',
			'vibedos-winnt35',
			'vibedos-winnt31',
			'vibedos-reactos',
			'vibedos-winme',
			'vibedos-win98',
			'vibedos-win95',
			'vibedos-win31',
			'vibedos-win30',
			'vibedos-win203',
			'vibedos-win101',
			'vibedos-wince800',
			'vibedos-wince700',
			'vibedos-wince600',
			'vibedos-wince500',
			'vibedos-wince420',
			'vibedos-wince3',
			'vibedos-wince211',
			'vibedos-wince200',
			'vibedos-wince100',
			'vibedos-freegem',
			'vibedos-freedos',
			'vibedos-msdos622',
			'vibedos-dos60',
			'vibedos-msdos',
			'vibedos-dos330',
			'vibedos-drdos',
		];
		const vibedos: VmConfig[] = [];
		const others: VmConfig[] = [];
		for (const vm of this.vms) {
			if (vm.engine === 'vibedos') vibedos.push(cloneVmConfig(vm));
			else others.push(cloneVmConfig(vm));
		}
		vibedos.sort((a, b) => {
			const ia = flagshipOrder.indexOf(a.id);
			const ib = flagshipOrder.indexOf(b.id);
			if (ia !== -1 && ib !== -1) return ia - ib;
			if (ia !== -1) return -1;
			if (ib !== -1) return 1;
			return a.name.localeCompare(b.name);
		});
		return [...vibedos, ...others];
	}

	getSortMode(): 'default' | 'asc' | 'desc' {
		return this.sortMode;
	}

	toggleSort(): 'default' | 'asc' | 'desc' {
		this.sortMode = this.sortMode === 'default' ? 'asc' : this.sortMode === 'asc' ? 'desc' : 'default';
		this.notify();
		return this.sortMode;
	}

	getVm(id: string): VmConfig | undefined {
		const found = this.vms.find((vm) => vm.id === id);
		return found ? cloneVmConfig(found) : undefined;
	}

	resolveVm(idOrKey: string): VmConfig | undefined {
		const key = idOrKey.trim();
		if (!key) return undefined;
		const lower = key.toLowerCase();
		const aliased = LEGACY_VM_ALIASES[lower];
		const candidates = aliased ? [key, aliased, `vibedos-${lower}`] : [key, `vibedos-${lower}`];
		for (const candidate of candidates) {
			const candLower = candidate.toLowerCase();
			const live =
				this.vms.find((vm) => vm.id === candidate || vm.presetKey === candidate) ??
				this.vms.find(
					(vm) => vm.id.toLowerCase() === candLower || vm.presetKey?.toLowerCase() === candLower
				);
			if (live) return cloneVmConfig(live);
		}
		const defaults = createDefaultVms();
		for (const candidate of candidates) {
			const candLower = candidate.toLowerCase();
			const fallback =
				defaults.find((vm) => vm.id === candidate || vm.presetKey === candidate) ??
				defaults.find(
					(vm) => vm.id.toLowerCase() === candLower || vm.presetKey?.toLowerCase() === candLower
				);
			if (fallback) return cloneVmConfig(fallback);
		}
		return undefined;
	}

	upsertVm(vm: VmConfig): void {
		const normalized = this.normalizeVm(vm);
		const idx = this.vms.findIndex((item) => item.id === normalized.id);
		if (idx >= 0) this.vms[idx] = normalized;
		else this.vms.push(normalized);
		this.persist();
		this.notify();
	}

	removeVm(id: string): void {
		const next = this.vms.filter((vm) => vm.id !== id);
		if (next.length === this.vms.length) return;
		this.vms = next;
		this.states.delete(id);
		this.snapshots.delete(id);
		this.previews.delete(id);
		const prefix = `${id}::`;
		for (const key of [...this.discardedSavedState]) {
			if (key.startsWith(prefix)) this.discardedSavedState.delete(key);
		}
		for (const key of [...this.suspendedStates.keys()]) {
			if (key.startsWith(prefix)) {
				this.suspendedStates.delete(key);
				this.deletePersistedSuspendedRecord(key);
			}
		}
		this.persist();
		this.notify();
		emitVmMountsChanged({ vmId: id, state: 'powered-off' });
	}

	cloneVm(id: string): VmConfig | undefined {
		const source = this.vms.find((vm) => vm.id === id);
		if (!source) return undefined;
		const existingIds = new Set(this.vms.map((vm) => vm.id));
		let suffix = 1;
		let newId = `${source.id}-clone`;
		while (existingIds.has(newId)) {
			suffix++;
			newId = `${source.id}-clone-${suffix}`;
		}
		const clone = cloneVmConfig(source);
		clone.id = newId;
		clone.name = suffix === 1 ? `${source.name} Clone` : `${source.name} Clone ${suffix}`;
		clone.adapters = clone.adapters.map((adapter) => ({ ...adapter, mac: generateMac() }));
		delete clone.presetKey;
		this.vms.push(clone);
		this.persist();
		this.notify();
		return cloneVmConfig(clone);
	}

	getNetworks(): VirtualNetwork[] {
		return this.networks.map((net) => cloneNetwork(net));
	}

	getNetwork(idOrName: string): VirtualNetwork | undefined {
		const found = this.networks.find((net) => net.id === idOrName || net.name === idOrName);
		return found ? cloneNetwork(found) : undefined;
	}

	upsertNetwork(net: VirtualNetwork): void {
		const copy = cloneNetwork(net);
		const idx = this.networks.findIndex((item) => item.id === copy.id);
		if (idx >= 0) this.networks[idx] = copy;
		else this.networks.push(copy);
		this.persist();
		this.notify();
	}

	removeNetwork(id: string): void {
		const next = this.networks.filter((net) => net.id !== id);
		if (next.length === this.networks.length) return;
		this.networks = next;
		this.persist();
		this.notify();
	}

	getState(vmId: string): VmState {
		const current = this.states.get(vmId);
		if (current && current !== 'powered-off') {
			return current;
		}
		const vm = this.getVm(vmId);
		const engine = vibeDosEngineOf(vm);
		if (this.suspendedStates.has(backendStateKey(vmId, engine))) {
			return 'saved';
		}
		if (!this.isSavedStateDiscarded(vmId, engine) && vm && vmBuiltInStateUrlForEngine(vm, engine)) {
			return 'saved';
		}
		return 'powered-off';
	}

	setState(vmId: string, state: VmState): void {
		if (this.states.get(vmId) === state) return;
		this.states.set(vmId, state);
		this.notify();
		emitVmMountsChanged({ vmId, state });
	}

	isSavedStateDiscarded(vmId: string, engine?: VibeDosEngine): boolean {
		return this.discardedSavedState.has(backendStateKey(vmId, this.engineFor(vmId, engine)));
	}

	discardSavedState(vmId: string, engine?: VibeDosEngine): void {
		const resolvedEngine = this.engineFor(vmId, engine);
		const key = backendStateKey(vmId, resolvedEngine);
		this.discardedSavedState.add(key);
		this.suspendedStates.delete(key);
		this.deletePersistedSuspendedRecord(key);
		const snaps = this.snapshots.get(vmId);
		if (snaps) {
			this.snapshots.set(
				vmId,
				snaps.filter((snap) => !(snap.savedState && (!snap.engine || snap.engine === resolvedEngine)))
			);
		}
		this.states.set(vmId, 'powered-off');
		this.notify();
		emitVmMountsChanged({ vmId, state: 'powered-off' });
	}

	clearDiscardedSavedState(vmId: string, engine?: VibeDosEngine): void {
		const key = backendStateKey(vmId, this.engineFor(vmId, engine));
		if (this.discardedSavedState.delete(key)) {
			this.notify();
		}
	}

	setSuspendedState(vmId: string, stateBytes: ArrayBuffer, previewDataUrl?: string, engine?: VibeDosEngine): void {
		const resolvedEngine = this.engineFor(vmId, engine);
		const key = backendStateKey(vmId, resolvedEngine);
		const savedAt = Date.now();
		this.discardedSavedState.delete(key);
		this.suspendedStates.set(key, { stateBytes, previewDataUrl, savedAt });
		this.persistSuspendedRecord({
			key,
			vmId,
			engine: resolvedEngine,
			stateBytes: stateBytes.slice(0),
			previewDataUrl,
			savedAt,
		});
		if (previewDataUrl) {
			this.previews.set(vmId, previewDataUrl);
		}
		this.states.set(vmId, 'saved');
		this.notify();
		emitVmMountsChanged({ vmId, state: 'saved' });
	}

	getSuspendedState(vmId: string, engine?: VibeDosEngine): { stateBytes: ArrayBuffer; previewDataUrl?: string; savedAt: number } | undefined {
		const key = backendStateKey(vmId, this.engineFor(vmId, engine));
		return this.suspendedStates.get(key);
	}

	clearSuspendedState(vmId: string, engine?: VibeDosEngine): void {
		const key = backendStateKey(vmId, this.engineFor(vmId, engine));
		const had = this.suspendedStates.delete(key);
		this.deletePersistedSuspendedRecord(key);
		if (had) {
			this.notify();
		}
	}

	getSnapshots(vmId: string): VmSnapshot[] {
		const out: VmSnapshot[] = [];
		const vm = this.getVm(vmId);
		const engine = vibeDosEngineOf(vm);
		const builtInUrl = vm ? vmBuiltInStateUrlForEngine(vm, engine) : undefined;
		if (vm && builtInUrl) {
			out.push({
				id: 'builtin-state',
				name: isV86BackendEngine(engine) ? `${VIBEDOS_ENGINE_LABELS[engine]} Snapshot (Built-in)` : 'Desktop Snapshot (Built-in)',
				description: builtInUrl,
				createdAt: Date.UTC(2026, 11, 10, 16, 0, 0),
				engine,
				stateUrl: builtInUrl,
				previewDataUrl: !isV86BackendEngine(engine) ? staticVibeDosPreviewUrl(vm.id) : undefined,
				builtIn: true,
			});
		}
		for (const snap of this.snapshots.get(vmId) ?? []) {
			out.push({ ...snap });
		}
		return out;
	}

	addSnapshot(vmId: string, snap: VmSnapshot): void {
		const list = this.snapshots.get(vmId) ?? [];
		list.push({ ...snap });
		this.snapshots.set(vmId, list);
		this.notify();
	}

	removeSnapshot(vmId: string, snapId: string): void {
		const list = this.snapshots.get(vmId);
		if (!list) return;
		const next = list.filter((snap) => snap.id !== snapId);
		if (next.length === list.length) return;
		this.snapshots.set(vmId, next);
		this.notify();
	}

	getPreview(vmId: string): string | undefined {
		return this.previews.get(vmId);
	}

	setPreview(vmId: string, dataUrl: string): void {
		this.previews.set(vmId, dataUrl);
		this.notify();
	}

	resetDefaults(): void {
		this.vms = createDefaultVms();
		this.networks = createDefaultNetworks();
		this.states.clear();
		this.snapshots.clear();
		this.previews.clear();
		this.discardedSavedState.clear();
		for (const key of this.suspendedStates.keys()) {
			this.deletePersistedSuspendedRecord(key);
		}
		this.suspendedStates.clear();
		this.sortMode = 'default';
		this.persist();
		this.notify();
		emitVmMountsChanged();
	}
}

export const VIBEBOX_VM_MOUNTS_EVENT = 'vibeos:vm-mounts-changed';
export const VIBEBOX_VM_MOUNTS_LEGACY_EVENT = 'vibebox-vm-mounts';

export interface VmMountsChangedDetail {
	vmId?: string;
	state?: VmState;
}

export function emitVmMountsChanged(detail: VmMountsChangedDetail = {}): void {
	if (typeof CustomEvent !== 'function') return;
	const target = typeof window !== 'undefined' ? window : globalThis;
	if (typeof target.dispatchEvent !== 'function') return;
	target.dispatchEvent(new CustomEvent<VmMountsChangedDetail>(VIBEBOX_VM_MOUNTS_EVENT, { detail }));
	target.dispatchEvent(new CustomEvent<VmMountsChangedDetail>(VIBEBOX_VM_MOUNTS_LEGACY_EVENT, { detail }));
}

// the VirtualBox OS type icon in public/vibebox-icons for a VM
export function vbOsIconFile(osFamily: VmOsFamily, vmId?: string): string {
	const id = (vmId ?? '').toLowerCase();
	if (id.includes('winxp')) return 'os_winxp.png';
	if (id.includes('winme')) return 'os_winme.png';
	if (id.includes('winnt')) return 'os_winnt4.png';
	switch (osFamily) {
		case 'dos':
			return 'os_dos.png';
		case 'win31':
			return 'os_win31.png';
		case 'win95':
			return 'os_win95.png';
		case 'win98':
			return 'os_win98.png';
		case 'win2k':
			return 'os_win2k.png';
		case 'win7':
			return 'os_win7.png';
		case 'win81':
			return 'os_win81.png';
		case 'win10':
			return 'os_win10.png';
		case 'win11':
			return 'os_win11.png';
		case 'reactos':
			return 'os_win_other.png';
		case 'archlinux':
			return 'os_archlinux.png';
		case 'debian':
			return 'os_debian.png';
		case 'freebsd':
			return 'os_freebsd.png';
		case 'linux':
			return 'os_linux.png';
		case 'kolibri':
			return 'os_other.png';
		default:
			return 'os_other.png';
	}
}

export function getDefaultVms(): VmConfig[] {
	return createDefaultVms();
}

export const vibeBoxStore = new VibeBoxStore();

const svgWrap = (size: number, body: string): string =>
	`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const ICON_BODIES: Record<string, string> = {
	// Toolbar & Manager actions
	new: '<rect x="3" y="4" width="18" height="16" rx="2" fill="#e6f2ff" stroke="#1e6bb8" stroke-width="1.8"/><path d="M12 8v8M8 12h8" stroke="#1e6bb8" stroke-width="2.2"/>',
	add: '<circle cx="12" cy="12" r="9" fill="#e8f7ec" stroke="#2d8a4e" stroke-width="1.8"/><path d="M12 7.5v9M7.5 12h9" stroke="#2d8a4e" stroke-width="2.2"/>',
	settings: '<circle cx="12" cy="12" r="3.2" fill="#fff7e0" stroke="#c77d12" stroke-width="1.8"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3h.1a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8v.1a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z" stroke="#c77d12" stroke-width="1.6"/>',
	discard: '<path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 13a1.5 1.5 0 0 0 1.5 1.4h7A1.5 1.5 0 0 0 17 20l1-13" stroke="#b83b3b" stroke-width="1.8" fill="#fdecec"/><path d="M10 11v6M14 11v6" stroke="#b83b3b" stroke-width="1.6"/>',
	start: '<polygon points="6,4 20,12 6,20" fill="#32a852" stroke="#1e7a36" stroke-width="1.8"/>',
	show: '<rect x="3" y="4" width="18" height="13" rx="1.8" fill="#e6f2ff" stroke="#1e6bb8" stroke-width="1.8"/><path d="M8 20h8M12 17v3" stroke="#1e6bb8" stroke-width="1.8"/><polygon points="10,8 16,10.5 10,13" fill="#32a852"/>',
	pause: '<rect x="6" y="4" width="4.5" height="16" rx="1" fill="#e69a1e" stroke="#a66b0c" stroke-width="1.6"/><rect x="13.5" y="4" width="4.5" height="16" rx="1" fill="#e69a1e" stroke="#a66b0c" stroke-width="1.6"/>',
	reset: '<path d="M20 12a8 8 0 1 1-2.3-5.7" stroke="#1e6bb8" stroke-width="2"/><polyline points="20 4 20 10 14 10" stroke="#1e6bb8" stroke-width="2"/>',
	stop: '<rect x="5" y="5" width="14" height="14" rx="2" fill="#d93838" stroke="#991f1f" stroke-width="1.8"/>',
	clone: '<rect x="8" y="8" width="12" height="12" rx="1.5" fill="#e6f2ff" stroke="#1e6bb8" stroke-width="1.7"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8" stroke="#5c7fa3" stroke-width="1.7"/>',
	delete: '<circle cx="12" cy="12" r="9" fill="#fdecec" stroke="#c93636" stroke-width="1.8"/><path d="M8.5 8.5l7 7M15.5 8.5l-7 7" stroke="#c93636" stroke-width="2"/>',
	refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" stroke="#2a72b5" stroke-width="1.9"/><polyline points="19.5 4.5 19.5 9.5 14.5 9.5" stroke="#2a72b5" stroke-width="1.9"/>',
	export: '<path d="M12 15V4M8 8l4-4 4 4" stroke="#1e6bb8" stroke-width="2"/><path d="M4 15v4a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-4" stroke="#1e6bb8" stroke-width="1.8"/>',
	import: '<path d="M12 4v11M8 11l4 4 4-4" stroke="#2d8a4e" stroke-width="2"/><path d="M4 15v4a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-4" stroke="#2d8a4e" stroke-width="1.8"/>',
	preferences: '<path d="M4 7h16M4 12h16M4 17h16" stroke="#4a607a" stroke-width="1.8"/><circle cx="9" cy="7" r="2.2" fill="#e6f2ff" stroke="#1e6bb8" stroke-width="1.6"/><circle cx="15" cy="12" r="2.2" fill="#e6f2ff" stroke="#1e6bb8" stroke-width="1.6"/><circle cx="10" cy="17" r="2.2" fill="#e6f2ff" stroke="#1e6bb8" stroke-width="1.6"/>',
	tools: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.2 2.2-2.2-2.2 2.2-2.2z" fill="#eef3f8" stroke="#4a607a" stroke-width="1.7"/>',
	welcome: '<path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6.5h-5V21H4a1 1 0 0 1-1-1v-9.5z" fill="#e6f2ff" stroke="#1e6bb8" stroke-width="1.8"/>',
	media: '<circle cx="12" cy="12" r="8.5" fill="#eaf1fa" stroke="#3c6ea8" stroke-width="1.8"/><circle cx="12" cy="12" r="2.8" fill="#ffffff" stroke="#3c6ea8" stroke-width="1.6"/>',
	network: '<rect x="9" y="3" width="6" height="4.5" rx="1" fill="#e6f2ff" stroke="#1e6bb8" stroke-width="1.6"/><rect x="3" y="16.5" width="6" height="4.5" rx="1" fill="#e8f7ec" stroke="#2d8a4e" stroke-width="1.6"/><rect x="15" y="16.5" width="6" height="4.5" rx="1" fill="#e8f7ec" stroke="#2d8a4e" stroke-width="1.6"/><path d="M12 7.5V12M6 16.5V12h12v4.5" stroke="#4a607a" stroke-width="1.7"/>',
	activity: '<rect x="3" y="4" width="18" height="16" rx="2" fill="#13202e" stroke="#4a607a" stroke-width="1.6"/><polyline points="5 14 8.5 14 10.5 8.5 13.5 16 15.5 11.5 19 11.5" stroke="#42d67c" stroke-width="1.8"/>',
	snapshots: '<rect x="3" y="6" width="18" height="13" rx="2" fill="#eef3f8" stroke="#3c6ea8" stroke-width="1.7"/><path d="M8 6l1.5-2h5L16 6" stroke="#3c6ea8" stroke-width="1.7"/><circle cx="12" cy="12.5" r="3.2" fill="#b8d6f5" stroke="#1e6bb8" stroke-width="1.6"/>',
	details: '<rect x="4" y="3" width="16" height="18" rx="2" fill="#f7f9fc" stroke="#4a607a" stroke-width="1.7"/><path d="M8 8h8M8 12h8M8 16h5" stroke="#1e6bb8" stroke-width="1.7"/>',
	logs: '<rect x="4" y="3" width="16" height="18" rx="1.5" fill="#fffdf5" stroke="#6c757d" stroke-width="1.6"/><path d="M7.5 8h9M7.5 11.5h9M7.5 15h6" stroke="#495057" stroke-width="1.5"/>',
	help: '<circle cx="12" cy="12" r="9" fill="#e6f2ff" stroke="#1e6bb8" stroke-width="1.8"/><path d="M9.5 9.3a2.7 2.7 0 0 1 5.1.9c0 1.8-2.6 2.2-2.6 3.8" stroke="#1e6bb8" stroke-width="1.8"/><circle cx="12" cy="17.2" r="0.9" fill="#1e6bb8"/>',

	// Settings categories
	general: '<rect x="3" y="4" width="18" height="16" rx="2" fill="#eef5fc" stroke="#1e6bb8" stroke-width="1.7"/><path d="M3 8.5h18" stroke="#1e6bb8" stroke-width="1.5"/><path d="M7 13h10M7 16.5h6" stroke="#4a607a" stroke-width="1.6"/>',
	system: '<rect x="6" y="6" width="12" height="12" rx="1.5" fill="#e8f5e9" stroke="#2d8a4e" stroke-width="1.7"/><rect x="9.5" y="9.5" width="5" height="5" fill="#2d8a4e"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" stroke="#2d8a4e" stroke-width="1.6"/>',
	display: '<rect x="2.5" y="4" width="19" height="13" rx="1.8" fill="#e6f2ff" stroke="#1e6bb8" stroke-width="1.7"/><path d="M8 20h8M12 17v3" stroke="#1e6bb8" stroke-width="1.8"/>',
	storage: '<rect x="3" y="5" width="18" height="14" rx="2" fill="#eef2f6" stroke="#4a607a" stroke-width="1.7"/><path d="M3 14h18" stroke="#4a607a" stroke-width="1.5"/><circle cx="17" cy="16.5" r="1.2" fill="#32a852"/>',
	audio: '<polygon points="4,9.5 8.5,9.5 13.5,5.5 13.5,18.5 8.5,14.5 4,14.5" fill="#e6f2ff" stroke="#1e6bb8" stroke-width="1.7"/><path d="M16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11" stroke="#1e6bb8" stroke-width="1.7"/>',
	serial: '<rect x="3" y="7" width="18" height="10" rx="2" fill="#eef2f6" stroke="#4a607a" stroke-width="1.7"/><circle cx="7.5" cy="10.5" r="0.9" fill="#4a607a"/><circle cx="10.5" cy="10.5" r="0.9" fill="#4a607a"/><circle cx="13.5" cy="10.5" r="0.9" fill="#4a607a"/><circle cx="16.5" cy="10.5" r="0.9" fill="#4a607a"/><circle cx="9" cy="13.5" r="0.9" fill="#4a607a"/><circle cx="12" cy="13.5" r="0.9" fill="#4a607a"/><circle cx="15" cy="13.5" r="0.9" fill="#4a607a"/>',
	usb: '<path d="M12 4v15M12 4l-2.5 3h5L12 4zM12 11l-4-2.5V7M12 13l4-2.5V9" stroke="#1e6bb8" stroke-width="1.7"/><circle cx="12" cy="19.5" r="1.8" fill="#1e6bb8"/><circle cx="8" cy="6.5" r="1.3" fill="#1e6bb8"/><rect x="14.7" y="7.5" width="2.6" height="2.6" fill="#1e6bb8"/>',
	'shared-folders': '<path d="M3 7a2 2 0 0 1 2-2h4.5l2 2H19a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" fill="#fff3cd" stroke="#b8860b" stroke-width="1.7"/>',
	'user-interface': '<rect x="3" y="4" width="18" height="16" rx="2" fill="#f7f9fc" stroke="#3c6ea8" stroke-width="1.7"/><path d="M3 8.5h18M3 16.5h18" stroke="#3c6ea8" stroke-width="1.5"/>',

	// OS badges (non-Windows fallbacks; Windows editions use real extracted PNGs in public/icons/windows-real/)
	os_dos: '<rect x="2.5" y="3.5" width="19" height="17" rx="2" fill="#1e1e1e" stroke="#555" stroke-width="1.5"/><text x="5" y="14.5" fill="#33ff66" font-family="monospace" font-size="8.5" font-weight="700">C:\\&gt;</text>',
	os_reactos: '<circle cx="12" cy="12" r="9" fill="#0e4a80" stroke="#082d4f" stroke-width="1.5"/><ellipse cx="12" cy="12" rx="6.5" ry="2.6" stroke="#66d9ff" stroke-width="1.3"/><ellipse cx="12" cy="12" rx="6.5" ry="2.6" transform="rotate(60 12 12)" stroke="#66d9ff" stroke-width="1.3"/><ellipse cx="12" cy="12" rx="6.5" ry="2.6" transform="rotate(-60 12 12)" stroke="#66d9ff" stroke-width="1.3"/><circle cx="12" cy="12" r="1.8" fill="#ffffff"/>',
	os_linux: '<circle cx="12" cy="12" r="9" fill="#263238" stroke="#102027" stroke-width="1.5"/><ellipse cx="12" cy="14.2" rx="4.6" ry="5" fill="#ffffff"/><circle cx="10.2" cy="8.5" r="1.1" fill="#ffffff"/><circle cx="13.8" cy="8.5" r="1.1" fill="#ffffff"/><polygon points="10.2,10.5 13.8,10.5 12,12.5" fill="#f5a623"/>',
	os_kolibri: '<circle cx="12" cy="12" r="9" fill="#1976d2" stroke="#0d47a1" stroke-width="1.5"/><path d="M6.5 14.5c3-5.5 7-7 11-7-2.2 3.2-4.2 5.2-6 8.5-1.6-0.5-3.3-0.9-5-1.5z" fill="#64d8ff"/><circle cx="14.5" cy="9.5" r="1" fill="#0d47a1"/>',
	os_other: '<rect x="3" y="4" width="18" height="16" rx="2.5" fill="#455a64" stroke="#263238" stroke-width="1.5"/><path d="M8 10h2.5v2.5H8zM13.5 10H16v2.5h-2.5zM8 14.5h8" stroke="#80deea" stroke-width="1.6"/>',

	// State badges
	'powered-off': '<circle cx="12" cy="12" r="8" fill="#e9ecef" stroke="#6c757d" stroke-width="1.8"/><path d="M12 7v5M9.2 8.8a4.5 4.5 0 1 0 5.6 0" stroke="#6c757d" stroke-width="1.8"/>',
	running: '<circle cx="12" cy="12" r="8.5" fill="#e6f7ec" stroke="#239648" stroke-width="1.8"/><polygon points="10,8 16.5,12 10,16" fill="#239648"/>',
	saved: '<rect x="4" y="4" width="16" height="16" rx="2" fill="#e6f2ff" stroke="#1e6bb8" stroke-width="1.8"/><rect x="7.5" y="4" width="9" height="6" fill="#ffffff" stroke="#1e6bb8" stroke-width="1.4"/><rect x="7.5" y="13" width="9" height="7" fill="#b8d6f5"/>',
	paused: '<circle cx="12" cy="12" r="8.5" fill="#fff6e0" stroke="#d48806" stroke-width="1.8"/><rect x="9" y="8.2" width="2.2" height="7.6" fill="#d48806"/><rect x="12.8" y="8.2" width="2.2" height="7.6" fill="#d48806"/>',
	aborted: '<circle cx="12" cy="12" r="8.5" fill="#fdecec" stroke="#cf2e2e" stroke-width="1.8"/><path d="M12 7.5v5.5" stroke="#cf2e2e" stroke-width="2.2"/><circle cx="12" cy="16.2" r="1.1" fill="#cf2e2e"/>',

	// Status bar LEDs
	hd: '<rect x="3" y="5" width="18" height="14" rx="2" fill="#dfe6ee" stroke="#52657a" stroke-width="1.7"/><path d="M3 14h18" stroke="#52657a" stroke-width="1.5"/><circle cx="17" cy="16.5" r="1.3" fill="currentColor"/>',
	cd: '<circle cx="12" cy="12" r="8.5" fill="#e4ecf5" stroke="#52657a" stroke-width="1.7"/><circle cx="12" cy="12" r="2.7" fill="#ffffff" stroke="#52657a" stroke-width="1.5"/>',
	fd: '<rect x="4" y="4" width="16" height="16" rx="1.5" fill="#dce5f0" stroke="#52657a" stroke-width="1.7"/><rect x="8" y="4" width="8" height="5.5" fill="#ffffff" stroke="#52657a" stroke-width="1.4"/><rect x="7" y="13" width="10" height="7" fill="#f7f9fc" stroke="#52657a" stroke-width="1.3"/>',
	nw: '<rect x="3" y="5" width="18" height="14" rx="2" fill="#e4ecf5" stroke="#52657a" stroke-width="1.7"/><path d="M7 10h10M7 14h6" stroke="currentColor" stroke-width="1.8"/>',
	sf: '<path d="M3 7a2 2 0 0 1 2-2h4.5l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" fill="#f3e5ab" stroke="#8a6d1d" stroke-width="1.6"/>',
	video: '<rect x="3" y="5" width="18" height="12" rx="1.5" fill="#e4ecf5" stroke="#52657a" stroke-width="1.7"/><path d="M8.5 20h7M12 17v3" stroke="#52657a" stroke-width="1.6"/>',
	mouse: '<rect x="7" y="3.5" width="10" height="17" rx="5" fill="#eef3f8" stroke="#52657a" stroke-width="1.7"/><path d="M12 3.5v6.5M7 10h10" stroke="#52657a" stroke-width="1.5"/>',
	hostkey: '<rect x="3" y="6" width="18" height="12" rx="2" fill="#eef3f8" stroke="#52657a" stroke-width="1.7"/><path d="M6.5 10h2M10.5 10h2M14.5 10h3M7 14h10" stroke="#52657a" stroke-width="1.6"/>',
};

export function vboxIcon(name: string, size = 16): string {
	const body = ICON_BODIES[name] ?? ICON_BODIES.os_other;
	return svgWrap(size, body);
}
