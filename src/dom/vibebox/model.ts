// vibeBox data model, preset catalog, persistent store and inline SVG icon set.

export type VmState = 'powered-off' | 'running' | 'paused' | 'saved' | 'aborted';

export type VmEngine = 'v86' | 'unkernel' | 'doswasmx' | 'vibedos';

export type UnkernelDistro = 'alpine' | 'debian' | 'ubuntu';

export type VmOsFamily = 'dos' | 'win31' | 'win95' | 'win98' | 'win2k' | 'linux' | 'archlinux' | 'debian' | 'freebsd' | 'kolibri' | 'other';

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

export type NetworkAdapterType = 'ne2k' | 'virtio';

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
		vm.engine === 'unkernel' ||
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
		vm.osFamily === 'win31' ||
		vm.osFamily === 'dos' ||
		vm.engine === 'doswasmx'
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
	stateBytes?: ArrayBuffer;
	stateUrl?: string;
	sizeBytes?: number;
	previewDataUrl?: string;
	builtIn?: boolean;
	savedState?: boolean;
}

export const STATIC_VIBEDOS_PREVIEWS = new Set([
	'vibedos-msdos',
	'vibedos-msdos622',
	'vibedos-freedos',
	'vibedos-freegem',
	'vibedos-drdos',
	'vibedos-win101',
	'vibedos-win203',
	'vibedos-win30',
	'vibedos-win31',
	'vibedos-win95',
	'vibedos-win98',
	'vibedos-winme',
	'vibedos-winnt4',
	'vibedos-win2k',
	'vibedos-winxp',
]);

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
	cpuCount?: number;
	cpuExecutionCap?: number;
	paeNx?: boolean;
	nestedVirt?: boolean;
	unkernelDistro?: UnkernelDistro;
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

export const DEFAULT_WISP_RELAY = 'wss://holywisp.fracit.al/';
export const VIBEDOS_NET_TOOLS_SLOT: VmStorageSlot = {
	kind: 'cdrom',
	source: 'remote',
	label: 'vibeBox Guest Additions (D:)',
	url: '/vibedos-extras/vibeos-net-tools.img',
	size: 2_621_440,
};
export const VIBEDOS_MAX_MEMORY_MB = 3584;
export const V86_MAX_MEMORY_MB = 2048;
const STORAGE_KEY = 'vibebox.v1';
const remoteUrl = (name: string): string => `https://i.copy.sh/${name}`;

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
	unkernelDistro?: UnkernelDistro;
	memoryMb?: number;
	vgaMemoryMb?: number;
	graphicsController?: GraphicsControllerType;
	enable3d?: boolean;
	acpi?: boolean;
	bootOrder?: ('fda' | 'cdrom' | 'hda')[];
	storage: VmConfig['storage'];
	stateImageUrl?: string;
	preserveMacFromState?: boolean;
	needsClockSync?: boolean;
	netDeviceType?: NetworkAdapterType;
	filesystemBaseUrl?: string;
}

const PRESET_SEEDS: PresetSeed[] = [
	{
		key: 'unkernel-alpine',
		name: 'Alpine Linux 3.24 (SMP)',
		group: 'Linux',
		osFamily: 'linux',
		osLabel: 'Alpine Linux 3.24 (aarch64 SMP)',
		description: 'Real Linux 7.x WASM kernel (unkernel) with multi-core SMP Web Workers, aarch64 JIT, Wisp networking, and sub-second boot.',
		engine: 'unkernel',
		unkernelDistro: 'alpine',
		cpuCount: 4,
		memoryMb: 128,
		vgaMemoryMb: 16,
		acpi: true,
		bootOrder: ['hda', 'cdrom', 'fda'],
		storage: {
			hda: { kind: 'hda', source: 'preset', label: 'alpine.erofs', url: '/unkernel/alpine.erofs', size: 4046848 },
		},
	},
	{
		key: 'unkernel-debian',
		name: 'Debian 13 (SMP + GPU)',
		group: 'Linux',
		osFamily: 'debian',
		osLabel: 'Debian 13 Trixie (aarch64 SMP)',
		description: 'Full Debian 13 aarch64 on unkernel Linux 7.x WASM with apt, WebGL2 virtio-gpu, and Wisp networking.',
		engine: 'unkernel',
		unkernelDistro: 'debian',
		cpuCount: 4,
		memoryMb: 512,
		vgaMemoryMb: 16,
		acpi: true,
		bootOrder: ['hda', 'cdrom', 'fda'],
		storage: {},
	},
	{
		key: 'unkernel-ubuntu',
		name: 'Ubuntu 26.10 (SMP)',
		group: 'Linux',
		osFamily: 'debian',
		osLabel: 'Ubuntu 26.10 (aarch64 SMP)',
		description: 'Ubuntu userland on unkernel Linux 7.x WASM kernel with systemd support and Wisp networking.',
		engine: 'unkernel',
		unkernelDistro: 'ubuntu',
		cpuCount: 4,
		memoryMb: 512,
		vgaMemoryMb: 16,
		acpi: true,
		bootOrder: ['hda', 'cdrom', 'fda'],
		storage: {},
	},
	{
		key: 'vibedos-win101',
		name: 'Windows 1.01',
		group: 'Windows',
		osFamily: 'win31',
		osLabel: 'Windows 1.01 (16-bit)',
		description: 'Original 1985 Microsoft Windows 1.01 floppy booted natively on vibeDOS with Clock, Calendar, Cardfile, Notepad, Paint, Reversi, Write, Calculator, Terminal, Control Panel, and an attached C: extras disk (README, notes, Paint .MSP art, launcher).',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 16,
		vgaMemoryMb: 2,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		stateImageUrl: '/vibedos-states/win101.vds.br',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'windows101.img', image: 'windows101.img', size: 1474560 },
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
		cpuCount: 2,
		memoryMb: 16,
		vgaMemoryMb: 4,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		stateImageUrl: '/vibedos-states/win203.vds.br',
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'windows2.img',
				url: remoteUrl('windows2.img'),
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
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 8,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		stateImageUrl: '/vibedos-states/win30.vds.br',
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'windows30.img',
				url: remoteUrl('windows30.img'),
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
		cpuCount: 2,
		memoryMb: 64,
		vgaMemoryMb: 8,
		stateImageUrl: '/vibedos-states/win31.vds.br',
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win31.img',
				url: remoteUrl('win31.img'),
				size: 34463744,
				async: false,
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
		cpuCount: 2,
		memoryMb: 128,
		vgaMemoryMb: 8,
		stateImageUrl: '/vibedos-states/win95.vds.br',
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'windows95-v3/.img',
				url: remoteUrl('windows95-v3/.img'),
				size: 471859200,
				async: true,
				fixedChunkSize: 262144,
				useParts: true,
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
		cpuCount: 2,
		memoryMb: 256,
		vgaMemoryMb: 16,
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/win98.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'windows98/.img',
				url: remoteUrl('windows98/.img'),
				size: 314572800,
				async: true,
				fixedChunkSize: 262144,
				useParts: true,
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
		cpuCount: 2,
		memoryMb: 256,
		vgaMemoryMb: 16,
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/winme.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'windowsme-v3/.img',
				url: remoteUrl('windowsme-v3/.img'),
				size: 1073741824,
				async: true,
				fixedChunkSize: 262144,
				useParts: true,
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
		cpuCount: 2,
		memoryMb: 256,
		vgaMemoryMb: 16,
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/winnt4.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'winnt4_noacpi/.img',
				url: remoteUrl('winnt4_noacpi/.img'),
				size: 523837440,
				async: true,
				fixedChunkSize: 262144,
				useParts: true,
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
		cpuCount: 2,
		memoryMb: 256,
		vgaMemoryMb: 8,
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/win2k.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'windows2k-v2/.img',
				url: remoteUrl('windows2k-v2/.img'),
				size: 2147483648,
				async: true,
				fixedChunkSize: 262144,
				useParts: true,
			},
		},
	},
	{
		key: 'vibedos-winxp',
		name: 'Windows XP',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows XP (32-bit)',
		description: 'Streamed Windows XP (SandboXP) hard disk image booted natively on vibeDOS over Wisp chunk streaming with 256 MB RAM.',
		engine: 'vibedos',
		cpuCount: 2,
		memoryMb: 256,
		vgaMemoryMb: 16,
		acpi: false,
		bootOrder: ['hda', 'cdrom', 'fda'],
		stateImageUrl: '/vibedos-states/winxp.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'xp_out/xp.img',
				url: 'https://pixelsuft.github.io/SandboXP/xp_out/xp.img',
				size: 2684215296,
				async: true,
				fixedChunkSize: 134211,
				useParts: true,
				partfileFormat: 'start',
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
		cpuCount: 2,
		memoryMb: 16,
		vgaMemoryMb: 2,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/msdos622.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'msdos.img',
				url: remoteUrl('msdos.img'),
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
		cpuCount: 2,
		memoryMb: 16,
		vgaMemoryMb: 2,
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
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 8,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/freegem.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'freegem/.bin',
				url: remoteUrl('freegem/.bin'),
				size: 209715200,
				async: true,
				fixedChunkSize: 262144,
				useParts: true,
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
		cpuCount: 2,
		memoryMb: 16,
		vgaMemoryMb: 2,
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
		cpuCount: 2,
		memoryMb: 32,
		vgaMemoryMb: 4,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		bootOrder: ['hda', 'fda', 'cdrom'],
		stateImageUrl: '/vibedos-states/drdos.vds.br',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'drdos9_boot16_en.img',
				url: remoteUrl('drdos9_boot16_en.img'),
				size: 125829120,
				async: true,
				fixedChunkSize: 262144,
				useParts: false,
			},
		},
	},
	{
		key: 'doswasmx-win95',
		name: 'Windows 95 (DosWasmX)',
		group: 'Windows',
		osFamily: 'win95',
		osLabel: 'Windows 95 (DOSBox-X)',
		description: 'Windows 95 booted on DosWasmX (DOSBox-X WASM) with Sound Blaster 16 and S3 Trio64 SVGA from a single bootable disk image.',
		engine: 'doswasmx',
		memoryMb: 64,
		vgaMemoryMb: 8,
		bootOrder: ['hda', 'cdrom', 'fda'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win95-package.zip',
				url: 'https://archive.org/download/win95_in_dosbox/package.zip',
				size: 47310594,
				async: false,
			},
		},
	},
	{
		key: 'doswasmx-win31',
		name: 'Windows 3.1 (DosWasmX)',
		group: 'Windows',
		osFamily: 'win31',
		osLabel: 'Windows 3.1 (DOSBox-X)',
		description: 'Windows 3.1 booted on DosWasmX (DOSBox-X WASM) with Sound Blaster 16 and S3 Trio64 SVGA in an isolated runner.',
		engine: 'doswasmx',
		memoryMb: 32,
		vgaMemoryMb: 4,
		bootOrder: ['hda', 'cdrom', 'fda'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win31.img',
				url: remoteUrl('win31.img'),
				size: 34463744,
				async: false,
			},
		},
	},
	{
		key: 'doswasmx-win101',
		name: 'Windows 1.01 (DosWasmX)',
		group: 'Windows',
		osFamily: 'win31',
		osLabel: 'Windows 1.01 (DOSBox-X)',
		description: 'Original 1985 Microsoft Windows 1.01 floppy booted on DosWasmX (DOSBox-X WASM).',
		engine: 'doswasmx',
		memoryMb: 16,
		vgaMemoryMb: 4,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'windows101.img', image: 'windows101.img', size: 1474560 },
		},
	},
	{
		key: 'doswasmx-msdos',
		name: 'MS-DOS 4 (DosWasmX)',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'MS-DOS 4.01 (DOSBox-X)',
		description: 'MS-DOS 4.01 floppy booted on DosWasmX (DOSBox-X WASM) with Sound Blaster 16 and SVGA.',
		engine: 'doswasmx',
		memoryMb: 16,
		vgaMemoryMb: 4,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'msdos4.img', image: 'msdos4.img', size: 1474560 },
		},
	},
	{
		key: 'doswasmx-freedos',
		name: 'FreeDOS (DosWasmX)',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'FreeDOS (DOSBox-X)',
		description: 'FreeDOS booted on DosWasmX (DOSBox-X WASM) with Sound Blaster 16 and instant DOS compatibility.',
		engine: 'doswasmx',
		memoryMb: 32,
		vgaMemoryMb: 4,
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'freedos722.img', image: 'freedos722.img', size: 737280 },
		},
	},
	{
		key: 'doswasmx-dos',
		name: 'DOSBox-X Prompt (DosWasmX)',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'MS-DOS 6.22 (DOSBox-X)',
		description: 'Instant DOSBox-X command prompt with Sound Blaster 16, SVGA, and mountable floppy/CD/HDD images.',
		engine: 'doswasmx',
		memoryMb: 32,
		vgaMemoryMb: 4,
		bootOrder: ['hda', 'cdrom', 'fda'],
		storage: {},
	},
	{
		key: 'freedos',
		name: 'FreeDOS',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'FreeDOS (32-bit)',
		description: 'Open-source DOS-compatible operating system on a 720 KB floppy image.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'freedos722.img', image: 'freedos722.img', size: 737280 },
		},
		preserveMacFromState: true,
		needsClockSync: true,
	},
	{
		key: 'msdos4',
		name: 'MS-DOS 4',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'MS-DOS 4.01',
		description: 'Classic MS-DOS 4 boot floppy with shell and standard utilities.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'msdos4.img', image: 'msdos4.img', size: 1474560 },
		},
		preserveMacFromState: true,
		needsClockSync: true,
	},
	{
		key: 'windows1',
		name: 'Windows 1.01',
		group: 'Windows',
		osFamily: 'win31',
		osLabel: 'Windows 1.01',
		description: 'Original 1985 Microsoft Windows 1.01 tiled desktop environment.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'windows101.img', image: 'windows101.img', size: 1474560 },
		},
		preserveMacFromState: true,
		needsClockSync: true,
	},
	{
		key: 'kolibri',
		name: 'KolibriOS',
		group: 'Hobby & Retro OS',
		osFamily: 'kolibri',
		osLabel: 'KolibriOS',
		description: 'Fast assembly-written graphical operating system fitting on a 1.44 MB floppy.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'kolibri.img', image: 'kolibri.img', size: 1474560 },
		},
		preserveMacFromState: true,
		needsClockSync: true,
	},
	{
		key: 'linux',
		name: 'Linux 2.6',
		group: 'Linux',
		osFamily: 'linux',
		osLabel: 'Linux 2.6 (32-bit)',
		description: 'Compact Buildroot Linux 2.6 live CD image with BusyBox shell.',
		bootOrder: ['cdrom', 'hda', 'fda'],
		storage: {
			cdrom: { kind: 'cdrom', source: 'preset', label: 'linux.iso', image: 'linux.iso', size: 5666816 },
		},
		preserveMacFromState: true,
		needsClockSync: true,
	},
	{
		key: 'linux3',
		name: 'Linux 3',
		group: 'Linux',
		osFamily: 'linux',
		osLabel: 'Linux 3.x (32-bit)',
		description: 'Linux 3.x live CD image with networking tools and BusyBox.',
		bootOrder: ['cdrom', 'hda', 'fda'],
		storage: {
			cdrom: { kind: 'cdrom', source: 'preset', label: 'linux3.iso', image: 'linux3.iso', size: 8638464 },
		},
		preserveMacFromState: true,
		needsClockSync: true,
	},
	{
		key: 'msdos622',
		name: 'MS-DOS 6.22',
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'MS-DOS 6.22',
		description: 'Streamed 64 MB MS-DOS 6.22 hard disk image via copy.sh.',
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'msdos622/.img',
				url: remoteUrl('msdos622/.img'),
				size: 67108864,
				async: true,
				fixedChunkSize: 262144,
				useParts: true,
			},
		},
	},
	{
		key: 'windows31',
		name: 'Windows 3.1',
		group: 'Windows',
		osFamily: 'win31',
		osLabel: 'Windows 3.1',
		description: 'Streamed Windows 3.1 hard disk image with Program Manager.',
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win31.img',
				url: remoteUrl('win31.img'),
				size: 34463744,
				async: false,
			},
		},
	},
	{
		key: 'windows95',
		name: 'Windows 95',
		group: 'Windows',
		osFamily: 'win95',
		osLabel: 'Windows 95',
		description: 'Streamed Windows 95 hard disk image with saved desktop state.',
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'windows95-v3/.img',
				url: remoteUrl('windows95-v3/.img'),
				size: 471859200,
				async: true,
				fixedChunkSize: 262144,
				useParts: true,
			},
		},
		preserveMacFromState: true,
	},
	{
		key: 'windows98',
		name: 'Windows 98',
		group: 'Windows',
		osFamily: 'win98',
		osLabel: 'Windows 98',
		description: 'Streamed Windows 98 SE hard disk image with 128 MB RAM and saved state.',
		memoryMb: 128,
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'windows98/.img',
				url: remoteUrl('windows98/.img'),
				size: 314572800,
				async: true,
				fixedChunkSize: 262144,
				useParts: true,
			},
		},
		stateImageUrl: remoteUrl('windows98_state-v2.bin.zst'),
		preserveMacFromState: true,
	},
	{
		key: 'windows2000',
		name: 'Windows 2000',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows 2000',
		description: 'Streamed Windows 2000 Professional hard disk image with 512 MB RAM and saved state.',
		memoryMb: 512,
		bootOrder: ['hda', 'fda', 'cdrom'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'windows2k-v2/.img',
				url: remoteUrl('windows2k-v2/.img'),
				size: 2147483648,
				async: true,
				fixedChunkSize: 262144,
				useParts: true,
			},
		},
		stateImageUrl: remoteUrl('windows2k_state-v4.bin.zst'),
		preserveMacFromState: true,
	},
	{
		key: 'windowsxp',
		name: 'Windows XP (SandboXP)',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows XP (32-bit)',
		description: 'Streamed Windows XP (SandboXP) hard disk image with pre-booted Zstd state snapshot over Wisp.',
		memoryMb: 128,
		vgaMemoryMb: 4,
		acpi: false,
		bootOrder: ['hda', 'cdrom', 'fda'],
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'xp_out/xp.img',
				url: 'https://pixelsuft.github.io/SandboXP/xp_out/xp.img',
				size: 2684215296,
				async: true,
				fixedChunkSize: 134211,
				useParts: true,
				partfileFormat: 'start',
			},
		},
		stateImageUrl: 'https://pixelsuft.github.io/SandboXP/xp_state.bin.zst',
		preserveMacFromState: true,
	},
	{
		key: 'floppybird',
		name: 'Floppy Bird',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Bootable Floppy Game',
		description: 'x86 assembly Floppy Bird game booting directly from floppy.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'floppybird.img', image: 'floppybird.img', size: 1474560 },
		},
		preserveMacFromState: true,
	},
	{
		key: 'tetros',
		name: 'TetrOS',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Boot Sector Game (512 B)',
		description: 'Tetris clone fitting inside a single 512-byte x86 boot sector.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'tetros.img', image: 'tetros.img', size: 512 },
		},
		preserveMacFromState: true,
	},
	{
		key: 'invaders',
		name: 'Invaders',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Boot Sector Game (512 B)',
		description: 'Space Invaders written in 512 bytes of x86 boot sector assembly.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'invaders.img', image: 'invaders.img', size: 512 },
		},
		preserveMacFromState: true,
	},
	{
		key: 'pillman',
		name: 'Pillman',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Boot Sector Game (512 B)',
		description: 'Pac-Man inspired maze game in a 512-byte boot sector.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'pillman.img', image: 'pillman.img', size: 512 },
		},
		preserveMacFromState: true,
	},
	{
		key: 'bootrogue',
		name: 'bootRogue',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Boot Sector Game (512 B)',
		description: 'Roguelike dungeon crawler in a 512-byte x86 boot sector.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'bootrogue.img', image: 'bootrogue.img', size: 512 },
		},
		preserveMacFromState: true,
	},
	{
		key: 'dino',
		name: 'dino',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Boot Sector Game (512 B)',
		description: 'Endless runner dinosaur game in a 512-byte x86 boot sector.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'bootdino.img', image: 'bootdino.img', size: 512 },
		},
		preserveMacFromState: true,
	},
	{
		key: 'bootchess',
		name: 'BootChess',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Bootable Floppy Game',
		description: 'Compact x86 chess engine booting directly from floppy.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'bootchess.img', image: 'bootchess.img', size: 1474560 },
		},
		preserveMacFromState: true,
	},
	{
		key: 'doof',
		name: 'DOOF',
		group: 'Boot Games',
		osFamily: 'other',
		osLabel: 'Bootable Floppy Game',
		description: 'First-person raycaster game booting from a 1.44 MB floppy.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'doof-1440.img', image: 'doof-1440.img', size: 1474560 },
		},
		preserveMacFromState: true,
	},
	// Official copy.sh/v86 catalog profiles
	{"key":"archlinux","name":"Arch Linux","group":"Linux","osFamily":"archlinux","osLabel":"Arch Linux","description":"Official copy.sh/v86 profile: Arch Linux","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{},"stateImageUrl":"https://i.copy.sh/arch_state-v3.bin.zst","netDeviceType":"virtio","filesystemBaseUrl":"https://i.copy.sh/arch/"},
	{"key":"copy-skiffos","name":"SkiffOS","group":"Linux","osFamily":"linux","osLabel":"SkiffOS","description":"Official copy.sh/v86 profile: SkiffOS","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"skiffos/.iso","url":"https://i.copy.sh/skiffos/.iso","size":124672000,"async":true,"fixedChunkSize":1048576,"useParts":true}}},
	{"key":"serenity","name":"SerenityOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"SerenityOS","description":"Official copy.sh/v86 profile: SerenityOS (https://serenityos.org/)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"serenity-v3/.img.zst","url":"https://i.copy.sh/serenity-v3/.img.zst","size":734003200,"async":true,"fixedChunkSize":1048576,"useParts":true}},"stateImageUrl":"https://i.copy.sh/serenity_state-v4.bin.zst"},
	{"key":"redox","name":"Redox","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Redox","description":"Official copy.sh/v86 profile: Redox (https://www.redox-os.org/)","memoryMb":1024,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"redox_demo_i686_2024-09-07_1225_harddrive/.img","url":"https://i.copy.sh/redox_demo_i686_2024-09-07_1225_harddrive/.img","size":671088640,"async":true,"fixedChunkSize":1048576,"useParts":true}},"acpi":true,"stateImageUrl":"https://i.copy.sh/redox_state-v2.bin.zst"},
	{"key":"helenos","name":"HelenOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"HelenOS","description":"Official copy.sh/v86 profile: HelenOS (http://www.helenos.org/)","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"HelenOS-0.14.1-ia32.iso","url":"https://i.copy.sh/HelenOS-0.14.1-ia32.iso","size":25792512,"async":false}}},
	{"key":"fiwix","name":"FiwixOS","group":"Linux","osFamily":"linux","osLabel":"FiwixOS","description":"Official copy.sh/v86 profile: FiwixOS (https://www.fiwix.org/)","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"FiwixOS-3.4-i386/.img","url":"https://i.copy.sh/FiwixOS-3.4-i386/.img","size":1073741824,"async":true,"fixedChunkSize":1048576,"useParts":true}}},
	{"key":"haiku","name":"Haiku","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Haiku","description":"Official copy.sh/v86 profile: Haiku (https://www.haiku-os.org/)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"haiku-v5/.img","url":"https://i.copy.sh/haiku-v5/.img","size":1342177280,"async":true,"fixedChunkSize":1048576,"useParts":true}},"acpi":true,"stateImageUrl":"https://i.copy.sh/haiku_state-v5.bin.zst"},
	{"key":"beos","name":"BeOS 5","group":"Hobby & Retro OS","osFamily":"other","osLabel":"BeOS 5","description":"Official copy.sh/v86 profile: BeOS 5","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"beos5/.img","url":"https://i.copy.sh/beos5/.img","size":536870912,"async":true,"fixedChunkSize":1048576,"useParts":true}}},
	{"key":"drdos","name":"DR DOS 9.0","group":"DOS","osFamily":"dos","osLabel":"DR DOS 9.0","description":"Official copy.sh/v86 profile: DR DOS 9.0 (https://www.dr-dos.com/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"drdos9_boot16_en.img","url":"https://i.copy.sh/drdos9_boot16_en.img","size":125829120,"async":false}}},
	{"key":"quantixos","name":"QuantixOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"QuantixOS","description":"Official copy.sh/v86 profile: QuantixOS (https://github.com/MrGilli/QuantixOS)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"quantixos.iso","url":"https://i.copy.sh/quantixos.iso","size":11784192,"async":false}}},
	{"key":"chip4504","name":"Chip4504","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Chip4504","description":"Official copy.sh/v86 profile: Chip4504 (https://github.com/RelativisticMechanic/chip4504)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"chip4504.img","url":"https://i.copy.sh/chip4504.img","size":1474560}}},
	{"key":"forthos","name":"ForthOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"ForthOS","description":"Official copy.sh/v86 profile: ForthOS (http://sources.vsta.org/forthos/)","memoryMb":128,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"forthos20.img.zst","url":"https://i.copy.sh/forthos20.img.zst","size":95420416,"async":false}}},
	{"key":"chimaeraos","name":"Chimaera OS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Chimaera OS","description":"Official copy.sh/v86 profile: Chimaera OS (https://chimaeraos.org/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"chimaeraos.img","url":"https://i.copy.sh/chimaeraos.img","size":34120704,"async":false}}},
	{"key":"freegem","name":"Freedos with FreeGEM","group":"DOS","osFamily":"dos","osLabel":"Freedos with FreeGEM","description":"Official copy.sh/v86 profile: Freedos with FreeGEM","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"freegem/.bin","url":"https://i.copy.sh/freegem/.bin","size":209715200,"async":true,"fixedChunkSize":262144,"useParts":true}}},
	{"key":"xcom","name":"Freedos with Xcom","group":"DOS","osFamily":"dos","osLabel":"Freedos with Xcom","description":"Official copy.sh/v86 profile: Freedos with Xcom (http://xcom.infora.hu/index.html)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"xcom144.img","url":"https://i.copy.sh/xcom144.img","size":1474560}}},
	{"key":"psychdos","name":"PsychDOS","group":"DOS","osFamily":"dos","osLabel":"PsychDOS","description":"Official copy.sh/v86 profile: PsychDOS (https://psychoslinux.gitlab.io/DOS/INDEX.HTM)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"psychdos/.img","url":"https://i.copy.sh/psychdos/.img","size":549453824,"async":true,"fixedChunkSize":262144,"useParts":true}}},
	{"key":"86dos","name":"86-DOS","group":"DOS","osFamily":"dos","osLabel":"86-DOS","description":"Official copy.sh/v86 profile: 86-DOS (https://www.os2museum.com/wp/pc-86-dos/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"pc86dos.img","url":"https://i.copy.sh/pc86dos.img","size":163840}}},
	{"key":"oberon","name":"Oberon","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Oberon","description":"Official copy.sh/v86 profile: Oberon","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"oberon.img","url":"https://i.copy.sh/oberon.img","size":25165824,"async":false}}},
	{"key":"gentleos16","name":"GentleOS/16","group":"Hobby & Retro OS","osFamily":"other","osLabel":"GentleOS/16","description":"Official copy.sh/v86 profile: GentleOS/16 (https://github.com/luke8086/gentleos)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"gentleos16-fd1440.img","url":"https://i.copy.sh/gentleos16-fd1440.img","size":1474560}}},
	{"key":"gentleos32","name":"GentleOS/32","group":"Hobby & Retro OS","osFamily":"other","osLabel":"GentleOS/32","description":"Official copy.sh/v86 profile: GentleOS/32 (https://github.com/luke8086/gentleos32)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"gentleos32-disk.img","url":"https://i.copy.sh/gentleos32-disk.img","size":8388608,"async":false}}},
	{"key":"windows2","name":"Windows 2.03","group":"Windows","osFamily":"win2k","osLabel":"Windows 2.03","description":"Official copy.sh/v86 profile: Windows 2.03","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"windows2.img","url":"https://i.copy.sh/windows2.img","size":4177920,"async":false}}},
	{"key":"linux4","name":"Linux 4","group":"Linux","osFamily":"linux","osLabel":"Linux 4","description":"Official copy.sh/v86 profile: Linux 4","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"linux4.iso","url":"https://i.copy.sh/linux4.iso","size":7731200,"async":false}}},
	{"key":"basiclinux","name":"BasicLinux","group":"Linux","osFamily":"linux","osLabel":"BasicLinux","description":"Official copy.sh/v86 profile: BasicLinux","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"bl3-5.img","url":"https://i.copy.sh/bl3-5.img","size":104857600,"async":false}}},
	{"key":"xpud","name":"xPUD","group":"Linux","osFamily":"linux","osLabel":"xPUD","description":"Official copy.sh/v86 profile: xPUD","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"xpud-0.9.2.iso","url":"https://i.copy.sh/xpud-0.9.2.iso","size":67108864,"async":false}}},
	{"key":"elks","name":"ELKS","group":"Linux","osFamily":"linux","osLabel":"ELKS","description":"Official copy.sh/v86 profile: ELKS (https://github.com/ghaerr/elks)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"elks-hd32-fat.img","url":"https://i.copy.sh/elks-hd32-fat.img","size":32514048,"async":false}}},
	{"key":"dsl","name":"Damn Small Linux","group":"Linux","osFamily":"linux","osLabel":"Damn Small Linux","description":"Official copy.sh/v86 profile: Damn Small Linux (http://www.damnsmalllinux.org/)","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"dsl-4.11.rc2.iso","url":"https://i.copy.sh/dsl-4.11.rc2.iso","size":52824064,"async":false}}},
	{"key":"xwoaf","name":"xwoaf","group":"Linux","osFamily":"linux","osLabel":"xwoaf","description":"Official copy.sh/v86 profile: xwoaf (https://pupngo.dk/xwinflpy/xwoaf_rebuild.html)","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"xwoaf_rebuild4.iso","url":"https://i.copy.sh/xwoaf_rebuild4.iso","size":2205696,"async":false}}},
	{"key":"minix","name":"Minix","group":"BSD & Unix","osFamily":"freebsd","osLabel":"Minix","description":"Official copy.sh/v86 profile: Minix (https://www.minix3.org/)","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"minix-3.3.0/.iso","url":"https://i.copy.sh/minix-3.3.0/.iso","size":605581312,"async":true,"fixedChunkSize":1048576,"useParts":true}}},
	{"key":"unix-v7","name":"Unix V7","group":"BSD & Unix","osFamily":"freebsd","osLabel":"Unix V7","description":"Official copy.sh/v86 profile: Unix V7","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"unix-v7x86-0.8a/.img","url":"https://i.copy.sh/unix-v7x86-0.8a/.img","size":152764416,"async":true,"fixedChunkSize":262144,"useParts":true}}},
	{"key":"mu","name":"Mu","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Mu","description":"Official copy.sh/v86 profile: Mu (https://github.com/akkartik/mu)","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"mu-shell.img","url":"https://i.copy.sh/mu-shell.img","size":10321920,"async":false}}},
	{"key":"openbsd","name":"OpenBSD","group":"BSD & Unix","osFamily":"freebsd","osLabel":"OpenBSD","description":"Official copy.sh/v86 profile: OpenBSD","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"openbsd/.img","url":"https://i.copy.sh/openbsd/.img","size":1073741824,"async":true,"fixedChunkSize":1048576,"useParts":true}},"stateImageUrl":"https://i.copy.sh/openbsd_state-v2.bin.zst"},
	{"key":"netbsd","name":"NetBSD","group":"BSD & Unix","osFamily":"freebsd","osLabel":"NetBSD","description":"Official copy.sh/v86 profile: NetBSD","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"netbsd/.img","url":"https://i.copy.sh/netbsd/.img","size":511000064,"async":true,"fixedChunkSize":1048576,"useParts":true}}},
	{"key":"sortix","name":"Sortix","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Sortix","description":"Official copy.sh/v86 profile: Sortix","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"sortix-1.0-i686.iso","url":"https://i.copy.sh/sortix-1.0-i686.iso","size":71075840,"async":false}}},
	{"key":"solos","name":"Sol OS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Sol OS","description":"Official copy.sh/v86 profile: Sol OS (http://oby.ro/os/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"os8.img","url":"https://i.copy.sh/os8.img","size":1474560}}},
	{"key":"bootbasic","name":"bootBASIC","group":"Boot Games","osFamily":"other","osLabel":"bootBASIC","description":"Official copy.sh/v86 profile: bootBASIC (https://github.com/nanochess/bootBASIC)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"bootbasic.img","url":"https://i.copy.sh/bootbasic.img","size":512}}},
	{"key":"bootlogo","name":"bootLogo","group":"Boot Games","osFamily":"other","osLabel":"bootLogo","description":"Official copy.sh/v86 profile: bootLogo (https://github.com/nanochess/bootLogo)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"bootlogo.img","url":"https://i.copy.sh/bootlogo.img","size":512}}},
	{"key":"bootos","name":"bootOS","group":"Boot Games","osFamily":"other","osLabel":"bootOS","description":"Official copy.sh/v86 profile: bootOS (https://github.com/nanochess/bootOS)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"bootos-all.img","url":"https://i.copy.sh/bootos-all.img","size":368640}}},
	{"key":"sectorlisp","name":"SectorLISP","group":"Boot Games","osFamily":"other","osLabel":"SectorLISP","description":"Official copy.sh/v86 profile: SectorLISP (https://justine.lol/sectorlisp2/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"sectorlisp-friendly.bin","url":"https://i.copy.sh/sectorlisp-friendly.bin","size":512}}},
	{"key":"sectorforth","name":"sectorforth","group":"Boot Games","osFamily":"other","osLabel":"sectorforth","description":"Official copy.sh/v86 profile: sectorforth (https://github.com/cesarblum/sectorforth)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"sectorforth.img","url":"https://i.copy.sh/sectorforth.img","size":512}}},
	{"key":"stillalive","name":"Still Alive","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Still Alive","description":"Official copy.sh/v86 profile: Still Alive (https://github.com/maniekx86/stillalive-os)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"stillalive-os.img","url":"https://i.copy.sh/stillalive-os.img","size":368640}}},
	{"key":"hello-v86","name":"Hello v86","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Hello v86","description":"Official copy.sh/v86 profile: Hello v86","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"hello-v86.img","url":"https://i.copy.sh/hello-v86.img","size":512}}},
	{"key":"duskos","name":"Dusk OS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Dusk OS","description":"Official copy.sh/v86 profile: Dusk OS (http://duskos.org/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"duskos.img","url":"https://i.copy.sh/duskos.img","size":8388608,"async":false}}},
	{"key":"windows-me","name":"Windows ME","group":"Windows","osFamily":"win2k","osLabel":"Windows ME","description":"Official copy.sh/v86 profile: Windows ME","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"windowsme-v3/.img","url":"https://i.copy.sh/windowsme-v3/.img","size":1073741824,"async":true,"fixedChunkSize":262144,"useParts":true}},"stateImageUrl":"https://i.copy.sh/windows-me_state-v3.bin.zst"},
	{"key":"windowsnt4","name":"Windows NT 4.0","group":"Windows","osFamily":"win2k","osLabel":"Windows NT 4.0","description":"Official copy.sh/v86 profile: Windows NT 4.0","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"winnt4_noacpi/.img","url":"https://i.copy.sh/winnt4_noacpi/.img","size":523837440,"async":true,"fixedChunkSize":262144,"useParts":true}}},
	{"key":"windowsnt35","name":"Windows NT 3.51","group":"Windows","osFamily":"win2k","osLabel":"Windows NT 3.51","description":"Official copy.sh/v86 profile: Windows NT 3.51","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"windowsnt351-v2/.img","url":"https://i.copy.sh/windowsnt351-v2/.img","size":163577856,"async":true,"fixedChunkSize":262144,"useParts":true}}},
	{"key":"windowsnt3","name":"Windows NT 3.1","group":"Windows","osFamily":"win2k","osLabel":"Windows NT 3.1","description":"Official copy.sh/v86 profile: Windows NT 3.1","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"winnt31/.img","url":"https://i.copy.sh/winnt31/.img","size":91226112,"async":true,"fixedChunkSize":262144,"useParts":true}}},
	{"key":"windows30","name":"Windows 3.0","group":"Windows","osFamily":"win2k","osLabel":"Windows 3.0","description":"Official copy.sh/v86 profile: Windows 3.0","memoryMb":128,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"windows30.img","url":"https://i.copy.sh/windows30.img","size":25165824,"async":false}}},
	{"key":"tilck","name":"Tilck","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Tilck","description":"Official copy.sh/v86 profile: Tilck (https://github.com/vvaltchev/tilck)","memoryMb":128,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"tilck.img","url":"https://i.copy.sh/tilck.img","size":37748736,"async":false}}},
	{"key":"sanos","name":"Sanos","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Sanos","description":"Official copy.sh/v86 profile: Sanos (http://www.jbox.dk/sanos/)","memoryMb":128,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"sanos-flp.img","url":"https://i.copy.sh/sanos-flp.img","size":1474560,"async":false}}},
	{"key":"386bsd","name":"386BSD","group":"BSD & Unix","osFamily":"freebsd","osLabel":"386BSD","description":"Official copy.sh/v86 profile: 386BSD (https://en.wikipedia.org/wiki/386BSD)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"386bsd/.img","url":"https://i.copy.sh/386bsd/.img","size":536870912,"async":true,"fixedChunkSize":1048576,"useParts":true}}},
	{"key":"freebsd","name":"FreeBSD","group":"BSD & Unix","osFamily":"freebsd","osLabel":"FreeBSD","description":"Official copy.sh/v86 profile: FreeBSD","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"freebsd/.img","url":"https://i.copy.sh/freebsd/.img","size":2147483648,"async":true,"fixedChunkSize":1048576,"useParts":true}},"stateImageUrl":"https://i.copy.sh/freebsd_state-v2.bin.zst"},
	{"key":"reactos","name":"ReactOS","group":"Windows","osFamily":"win2k","osLabel":"ReactOS","description":"Official copy.sh/v86 profile: ReactOS (https://reactos.org/)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"reactos-v3/.img","url":"https://i.copy.sh/reactos-v3/.img","size":734003200,"async":true,"fixedChunkSize":1048576,"useParts":true}},"acpi":true,"stateImageUrl":"https://i.copy.sh/reactos_state-v3.bin.zst","netDeviceType":"virtio"},
	{"key":"skift","name":"Skift","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Skift","description":"Official copy.sh/v86 profile: Skift (https://skiftos.org/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"skift-20200910.iso","url":"https://i.copy.sh/skift-20200910.iso","size":64452608,"async":false}}},
	{"key":"snowdrop","name":"Snowdrop","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Snowdrop","description":"Official copy.sh/v86 profile: Snowdrop (http://www.sebastianmihai.com/snowdrop/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"snowdrop.img","url":"https://i.copy.sh/snowdrop.img","size":1474560}}},
	{"key":"cpm386","name":"CP/M-386","group":"DOS","osFamily":"dos","osLabel":"CP/M-386","description":"Official copy.sh/v86 profile: CP/M-386 (https://github.com/johnsonjh/cpm386)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"cpm386.img","url":"https://i.copy.sh/cpm386.img","size":1474560}}},
	{"key":"openwrt","name":"OpenWrt","group":"Linux","osFamily":"linux","osLabel":"OpenWrt","description":"Official copy.sh/v86 profile: OpenWrt","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"openwrt-18.06.1-x86-legacy-combined-squashfs.img","url":"https://i.copy.sh/openwrt-18.06.1-x86-legacy-combined-squashfs.img","size":19846474,"async":false}}},
	{"key":"qnx","name":"QNX 4.05","group":"BSD & Unix","osFamily":"freebsd","osLabel":"QNX 4.05","description":"Official copy.sh/v86 profile: QNX 4.05","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"qnx-demo-network-4.05.img","url":"https://i.copy.sh/qnx-demo-network-4.05.img","size":1474560}}},
	{"key":"qnx6","name":"QNX 6.2.1","group":"BSD & Unix","osFamily":"freebsd","osLabel":"QNX 6.2.1","description":"Official copy.sh/v86 profile: QNX 6.2.1 (https://en.wikipedia.org/wiki/QNX)","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"qnx6-hd/.img","url":"https://i.copy.sh/qnx6-hd/.img","size":1073741824,"async":true,"fixedChunkSize":1048576,"useParts":true}}},
	{"key":"9front","name":"9front","group":"BSD & Unix","osFamily":"freebsd","osLabel":"9front","description":"Official copy.sh/v86 profile: 9front (https://9front.org/)","memoryMb":128,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"9front-10931.386/.iso","url":"https://i.copy.sh/9front-10931.386/.iso","size":489453568,"async":true,"fixedChunkSize":1048576,"useParts":true}},"acpi":true,"stateImageUrl":"https://i.copy.sh/9front_state-v3.bin.zst"},
	{"key":"9legacy","name":"9legacy","group":"BSD & Unix","osFamily":"freebsd","osLabel":"9legacy","description":"Official copy.sh/v86 profile: 9legacy (http://www.9legacy.org/)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"9legacy.img","url":"https://i.copy.sh/9legacy.img","size":16000000,"async":false}}},
	{"key":"plan9","name":"Plan 9","group":"BSD & Unix","osFamily":"freebsd","osLabel":"Plan 9","description":"Official copy.sh/v86 profile: Plan 9 (https://9p.io/plan9/)","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"plan9-4th-edition/.img","url":"https://i.copy.sh/plan9-4th-edition/.img","size":2147483648,"async":true,"fixedChunkSize":524288,"useParts":true}}},
	{"key":"mobius","name":"Mobius","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Mobius","description":"Official copy.sh/v86 profile: Mobius","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"mobius-fd-release5.img","url":"https://i.copy.sh/mobius-fd-release5.img","size":1474560}}},
	{"key":"android","name":"Android","group":"Linux","osFamily":"linux","osLabel":"Android","description":"Official copy.sh/v86 profile: Android","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"android-x86-1.6-r2/.iso","url":"https://i.copy.sh/android-x86-1.6-r2/.iso","size":54661120,"async":true,"fixedChunkSize":1048576,"useParts":true}}},
	{"key":"android4","name":"Android 4","group":"Linux","osFamily":"linux","osLabel":"Android 4","description":"Official copy.sh/v86 profile: Android 4","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"android_x86_nonsse3_4.4r1_20140904/.iso","url":"https://i.copy.sh/android_x86_nonsse3_4.4r1_20140904/.iso","size":247463936,"async":true,"fixedChunkSize":1048576,"useParts":true}}},
	{"key":"tinycore","name":"Tinycore","group":"Linux","osFamily":"linux","osLabel":"Tinycore","description":"Official copy.sh/v86 profile: Tinycore (http://www.tinycorelinux.net/)","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"TinyCore-11.0.iso","url":"https://i.copy.sh/TinyCore-11.0.iso","size":19922944,"async":false}}},
	{"key":"slitaz","name":"SliTaz","group":"Linux","osFamily":"linux","osLabel":"SliTaz","description":"Official copy.sh/v86 profile: SliTaz (https://slitaz.org/)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"slitaz-rolling-2024.iso","url":"https://i.copy.sh/slitaz-rolling-2024.iso","size":56573952,"async":false}}},
	{"key":"freenos","name":"FreeNOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"FreeNOS","description":"Official copy.sh/v86 profile: FreeNOS (http://www.freenos.org/)","memoryMb":256,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"FreeNOS-1.0.3.iso","url":"https://i.copy.sh/FreeNOS-1.0.3.iso","size":11014144,"async":false}},"acpi":true},
	{"key":"syllable","name":"Syllable","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Syllable","description":"Official copy.sh/v86 profile: Syllable (http://syllable.metaproject.frl/)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"syllable-destop-0.6.7/.img","url":"https://i.copy.sh/syllable-destop-0.6.7/.img","size":524288000,"async":true,"fixedChunkSize":524288,"useParts":true}}},
	{"key":"toaruos","name":"ToaruOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"ToaruOS","description":"Official copy.sh/v86 profile: ToaruOS (https://toaruos.org/)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"toaruos-1.6.1-core.iso","url":"https://i.copy.sh/toaruos-1.6.1-core.iso","size":67567616,"async":false}},"acpi":true},
	{"key":"nopeos","name":"Nope OS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Nope OS","description":"Official copy.sh/v86 profile: Nope OS (https://github.com/d99kris/nopeos)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"nopeos-0.1.iso","url":"https://i.copy.sh/nopeos-0.1.iso","size":532480,"async":false}}},
	{"key":"soso","name":"Soso","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Soso","description":"Official copy.sh/v86 profile: Soso (https://github.com/ozkl/soso)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"soso.iso","url":"https://i.copy.sh/soso.iso","size":22546432,"async":false}}},
	{"key":"pcmos","name":"PC-MOS/386","group":"Hobby & Retro OS","osFamily":"other","osLabel":"PC-MOS/386","description":"Official copy.sh/v86 profile: PC-MOS/386 (https://github.com/roelandjansen/pcmos386v501)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"PCMOS386-9-user-patched.img","url":"https://i.copy.sh/PCMOS386-9-user-patched.img","size":1474560}}},
	{"key":"jx","name":"JX","group":"Hobby & Retro OS","osFamily":"other","osLabel":"JX","description":"Official copy.sh/v86 profile: JX (https://www4.cs.fau.de/Projects/JX/index.html)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"jx-demo.img","url":"https://i.copy.sh/jx-demo.img","size":1474560}}},
	{"key":"house","name":"House","group":"Hobby & Retro OS","osFamily":"other","osLabel":"House","description":"Official copy.sh/v86 profile: House (https://programatica.cs.pdx.edu/House/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"hOp-0.8.img","url":"https://i.copy.sh/hOp-0.8.img","size":1474560}}},
	{"key":"bleskos","name":"BleskOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"BleskOS","description":"Official copy.sh/v86 profile: BleskOS (https://github.com/VendelinSlezak/BleskOS)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"bleskos_2024u32.iso","url":"https://i.copy.sh/bleskos_2024u32.iso","size":1835008,"async":false}}},
	{"key":"boneos","name":"BoneOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"BoneOS","description":"Official copy.sh/v86 profile: BoneOS (https://amanuel.io/projects/BoneOS/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"BoneOS.iso","url":"https://i.copy.sh/BoneOS.iso","size":11429888,"async":false}}},
	{"key":"mikeos","name":"MikeOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"MikeOS","description":"Official copy.sh/v86 profile: MikeOS (https://mikeos.sourceforge.net/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"mikeos.iso","url":"https://i.copy.sh/mikeos.iso","size":3311616,"async":false}}},
	{"key":"bluejay","name":"Blue Jay","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Blue Jay","description":"Official copy.sh/v86 profile: Blue Jay (https://archiveos.org/blue-jay/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"bj050.img","url":"https://i.copy.sh/bj050.img","size":1474560}}},
	{"key":"t3xforth","name":"T3XFORTH","group":"Hobby & Retro OS","osFamily":"other","osLabel":"T3XFORTH","description":"Official copy.sh/v86 profile: T3XFORTH (https://t3x.org/t3xforth/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"t3xforth.img","url":"https://i.copy.sh/t3xforth.img","size":1474560}}},
	{"key":"nanoshell","name":"NanoShell","group":"Hobby & Retro OS","osFamily":"other","osLabel":"NanoShell","description":"Official copy.sh/v86 profile: NanoShell (https://github.com/iProgramMC/NanoShellOS)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"nanoshell.iso","url":"https://i.copy.sh/nanoshell.iso","size":6785024,"async":false}}},
	{"key":"catk","name":"CatK","group":"Hobby & Retro OS","osFamily":"other","osLabel":"CatK","description":"Official copy.sh/v86 profile: CatK (https://catk.neocities.org/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"catkernel.iso","url":"https://i.copy.sh/catkernel.iso","size":11968512,"async":false}}},
	{"key":"mcp","name":"M/CP","group":"Hobby & Retro OS","osFamily":"other","osLabel":"M/CP","description":"Official copy.sh/v86 profile: M/CP (https://github.com/ybuzoku/MCP)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"mcp2.img","url":"https://i.copy.sh/mcp2.img","size":512}}},
	{"key":"ibm-exploring","name":"Exploring The IBM Personal Computer","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Exploring The IBM Personal Computer","description":"Official copy.sh/v86 profile: Exploring The IBM Personal Computer","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"ibm-exploring.img","url":"https://i.copy.sh/ibm-exploring.img","size":368640}}},
	{"key":"leetos","name":"lEEt/OS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"lEEt/OS","description":"Official copy.sh/v86 profile: lEEt/OS (http://sininenankka.dy.fi/leetos/index.php)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"leetos.img","url":"https://i.copy.sh/leetos.img","size":1474560}}},
	{"key":"newos","name":"NewOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"NewOS","description":"Official copy.sh/v86 profile: NewOS (https://newos.org/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"newos-flp.img","url":"https://i.copy.sh/newos-flp.img","size":1474560,"async":false}}},
	{"key":"newos-notion","name":"NewOS Notion","group":"Hobby & Retro OS","osFamily":"other","osLabel":"NewOS Notion","description":"Official copy.sh/v86 profile: NewOS Notion (http://notion.muelln-kommune.net/newos.html)","memoryMb":128,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"newos-notion.img","url":"https://i.copy.sh/newos-notion.img","size":4128768,"async":false}}},
	{"key":"aros-broadway","name":"AROS Broadway","group":"Hobby & Retro OS","osFamily":"other","osLabel":"AROS Broadway","description":"Official copy.sh/v86 profile: AROS Broadway (https://web.archive.org/web/20231109224346/http://www.aros-broadway.de/)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"broadway10/.iso","url":"https://i.copy.sh/broadway10/.iso","size":742051840,"async":true,"fixedChunkSize":524288,"useParts":true}}},
	{"key":"icaros","name":"Icaros Desktop","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Icaros Desktop","description":"Official copy.sh/v86 profile: Icaros Desktop (http://vmwaros.blogspot.com/)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"icaros-pc-i386-2.3/.iso","url":"https://i.copy.sh/icaros-pc-i386-2.3/.iso","size":726511616,"async":true,"fixedChunkSize":524288,"useParts":true}}},
	{"key":"tinyaros","name":"Tiny Aros","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Tiny Aros","description":"Official copy.sh/v86 profile: Tiny Aros (https://www.tinyaros.it/)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"tinyaros-pc-i386/.iso","url":"https://i.copy.sh/tinyaros-pc-i386/.iso","size":111175680,"async":true,"fixedChunkSize":524288,"useParts":true}}},
	{"key":"dancy","name":"Dancy","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Dancy","description":"Official copy.sh/v86 profile: Dancy (https://github.com/Tiihala/Dancy)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"dancy.iso","url":"https://i.copy.sh/dancy.iso","size":10485760,"async":false}}},
	{"key":"curios","name":"CuriOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"CuriOS","description":"Official copy.sh/v86 profile: CuriOS (https://github.com/h5n1xp/CuriOS)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"curios.img","url":"https://i.copy.sh/curios.img","size":83886080,"async":false}}},
	{"key":"os64","name":"OS64","group":"Hobby & Retro OS","osFamily":"other","osLabel":"OS64","description":"Official copy.sh/v86 profile: OS64 (https://os64.blogspot.com/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"os64boot.iso","url":"https://i.copy.sh/os64boot.iso","size":5580800,"async":false}}},
	{"key":"ipxe","name":"iPXE","group":"Hobby & Retro OS","osFamily":"other","osLabel":"iPXE","description":"Official copy.sh/v86 profile: iPXE (https://ipxe.org/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"ipxe.iso","url":"https://i.copy.sh/ipxe.iso","size":4194304,"async":false}}},
	{"key":"netboot.xyz","name":"netboot.xyz","group":"Hobby & Retro OS","osFamily":"other","osLabel":"netboot.xyz","description":"Official copy.sh/v86 profile: netboot.xyz (https://netboot.xyz/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"netboot.xyz.iso","url":"https://i.copy.sh/netboot.xyz.iso","size":2398208,"async":false}},"netDeviceType":"virtio"},
	{"key":"squeaknos","name":"SqueakNOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"SqueakNOS","description":"Official copy.sh/v86 profile: SqueakNOS (https://squeaknos.blogspot.com/)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"SqueakNOS.iso","url":"https://i.copy.sh/SqueakNOS.iso","size":61171712,"async":false}}},
	{"key":"chokanji4","name":"Chokanji 4","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Chokanji 4","description":"Official copy.sh/v86 profile: Chokanji 4 (https://archive.org/details/brightv4000)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"chokanji4/.img.zst","url":"https://i.copy.sh/chokanji4/.img.zst","size":10737418240,"async":true,"fixedChunkSize":262144,"useParts":true}}},
	{"key":"archhurd","name":"Arch Hurd","group":"Linux","osFamily":"archlinux","osLabel":"Arch Hurd","description":"Official copy.sh/v86 profile: Arch Hurd (https://archhurd.org/)","memoryMb":512,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"archhurd-2018.09.28/.img.zst","url":"https://i.copy.sh/archhurd-2018.09.28/.img.zst","size":4294967296,"async":true,"fixedChunkSize":1048576,"useParts":true}}},
	{"key":"prettyos","name":"PrettyOS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"PrettyOS","description":"Official copy.sh/v86 profile: PrettyOS (https://www.prettyos.de/Image.html)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["fda","hda","cdrom"],"storage":{"fda":{"kind":"fda","source":"remote","label":"prettyos.img","url":"https://i.copy.sh/prettyos.img","size":1474560,"async":false}}},
	{"key":"vanadium","name":"Vanadium OS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Vanadium OS","description":"Official copy.sh/v86 profile: Vanadium OS (https://www.durlej.net/software.html)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"vanadiumos.iso","url":"https://i.copy.sh/vanadiumos.iso","size":8388608,"async":false}}},
	{"key":"xenus","name":"XENUS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"XENUS","description":"Official copy.sh/v86 profile: XENUS (https://www.durlej.net/xenus/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"xenushdd.img","url":"https://i.copy.sh/xenushdd.img","size":52428800,"async":false}}},
	{"key":"mojo","name":"Mojo OS","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Mojo OS","description":"Official copy.sh/v86 profile: Mojo OS (https://archiveos.org/mojoos/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"mojo-0.2.2.iso","url":"https://i.copy.sh/mojo-0.2.2.iso","size":4048896,"async":false}}},
	{"key":"bsdos","name":"BSD/OS","group":"BSD & Unix","osFamily":"freebsd","osLabel":"BSD/OS","description":"Official copy.sh/v86 profile: BSD/OS (https://en.wikipedia.org/wiki/BSD/OS)","memoryMb":128,"vgaMemoryMb":8,"bootOrder":["hda","cdrom","fda"],"storage":{"hda":{"kind":"hda","source":"remote","label":"bsdos43/.img.zst","url":"https://i.copy.sh/bsdos43/.img.zst","size":1073741824,"async":true,"fixedChunkSize":1048576,"useParts":true}},"stateImageUrl":"https://i.copy.sh/bsdos43_state.bin"},
	{"key":"asuro","name":"Asuro","group":"Hobby & Retro OS","osFamily":"other","osLabel":"Asuro","description":"Official copy.sh/v86 profile: Asuro (https://asuro.xyz/)","memoryMb":64,"vgaMemoryMb":8,"bootOrder":["cdrom","hda","fda"],"storage":{"cdrom":{"kind":"cdrom","source":"remote","label":"asuro.iso","url":"https://i.copy.sh/asuro.iso","size":5361664,"async":false}}},
];

export function createDefaultVms(): VmConfig[] {
	return PRESET_SEEDS.map((seed, index) => {
		const adapters = createDefaultAdapters(index + 1);
		if (seed.netDeviceType) adapters[0].type = seed.netDeviceType;
		const vgaMemoryMb = seed.vgaMemoryMb ?? 8;
		const graphicsController =
			seed.graphicsController ??
			defaultGraphicsController({ engine: seed.engine, osFamily: seed.osFamily });
		const enable3d =
			is3dCapableController(graphicsController) &&
			(seed.enable3d ?? defaultEnable3d({ engine: seed.engine, graphicsController }));
		return {
		id: seed.key,
		name: seed.name,
		group: seed.group,
		osFamily: seed.osFamily,
		osLabel: seed.osLabel,
		description: seed.description,
		...(seed.engine ? { engine: seed.engine } : {}),
		...(seed.cpuCount ? { cpuCount: seed.cpuCount } : {}),
		...(seed.unkernelDistro ? { unkernelDistro: seed.unkernelDistro } : {}),
		memoryMb: seed.memoryMb ?? 64,
		vgaMemoryMb,
		vramMb: vgaMemoryMb,
		graphicsController,
		enable3d,
		bootOrder: seed.bootOrder ? [...seed.bootOrder] : ['fda', 'hda', 'cdrom'],
		acpi: seed.acpi ?? (seed.osFamily === 'win98' || seed.osFamily === 'win2k' || seed.osFamily === 'linux' || seed.osFamily === 'archlinux' || seed.osFamily === 'debian'),
		fastBoot: false,
		bootMenu: false,
		scalePercent: 100,
		audioEnabled: true,
		audioController: 'sb16',
		storage: {
			...(seed.storage.fda ? { fda: { ...seed.storage.fda } } : {}),
			...(seed.storage.hda ? { hda: { ...seed.storage.hda } } : {}),
			...(seed.storage.cdrom
				? { cdrom: { ...seed.storage.cdrom } }
				: seed.engine === 'vibedos' && seed.group === 'Windows'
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
			if (parsed && parsed.version === 1 && Array.isArray(parsed.vms) && parsed.vms.length > 0) {
				const defaultById = new Map(defaults.map((d) => [d.id, d]));
				const seenIds = new Set<string>();
				const loaded: VmConfig[] = [];
				for (const vm of parsed.vms) {
					const norm = this.normalizeVm(vm);
					if (norm.id === 'windows30-old' || seenIds.has(norm.id)) continue;
					seenIds.add(norm.id);
					const def = defaultById.get(norm.id);
					if (def && (norm.group === 'Systems' || norm.group === 'Games' || (norm.id === 'bsdos' && norm.group === 'DOS'))) {
						norm.group = def.group;
					}
					if (def && norm.id === 'linux4' && norm.name === 'Linux') {
						norm.name = def.name;
					}
					if (def && norm.cpuCount === undefined && def.cpuCount !== undefined) {
						norm.cpuCount = def.cpuCount;
					}
					if (def && norm.stateImageUrl === undefined && def.stateImageUrl !== undefined) {
						norm.stateImageUrl = def.stateImageUrl;
					}
					if (def && norm.id === 'vibedos-win101' && !norm.storage.hda && def.storage.hda) {
						norm.storage.hda = { ...def.storage.hda };
					}
					if (
						def &&
						!norm.storage.cdrom &&
						def.storage.cdrom &&
						def.storage.cdrom.url === VIBEDOS_NET_TOOLS_SLOT.url
					) {
						norm.storage.cdrom = { ...def.storage.cdrom };
					}
					loaded.push(norm);
				}
				for (const def of defaults) {
					if (!seenIds.has(def.id)) {
						seenIds.add(def.id);
						loaded.push(def);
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
		} catch {
			this.vms = defaults;
			this.networks = defaultNets;
		}
	}

	private normalizeVm(vm: VmConfig): VmConfig {
		const copy = cloneVmConfig(vm);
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
		const resolvedVram =
			typeof copy.vgaMemoryMb === 'number' && Number.isFinite(copy.vgaMemoryMb) && copy.vgaMemoryMb > 0
				? Math.round(copy.vgaMemoryMb)
				: typeof copy.vramMb === 'number' && Number.isFinite(copy.vramMb) && copy.vramMb > 0
					? Math.round(copy.vramMb)
					: 8;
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
			'vibedos-winxp',
			'vibedos-win2k',
			'vibedos-winnt4',
			'vibedos-winme',
			'vibedos-win98',
			'vibedos-win95',
			'vibedos-win31',
			'vibedos-win30',
			'vibedos-win203',
			'vibedos-win101',
			'vibedos-freegem',
			'vibedos-freedos',
			'vibedos-msdos622',
			'vibedos-msdos',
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
		const live =
			this.vms.find((vm) => vm.id === key || vm.presetKey === key) ??
			this.vms.find(
				(vm) => vm.id.toLowerCase() === lower || vm.presetKey?.toLowerCase() === lower
			);
		if (live) return cloneVmConfig(live);
		const defaults = createDefaultVms();
		const fallback =
			defaults.find((vm) => vm.id === key || vm.presetKey === key) ??
			defaults.find(
				(vm) => vm.id.toLowerCase() === lower || vm.presetKey?.toLowerCase() === lower
			);
		return fallback ? cloneVmConfig(fallback) : undefined;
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
		this.discardedSavedState.delete(id);
		this.suspendedStates.delete(id);
		this.persist();
		this.notify();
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
		if (this.suspendedStates.has(vmId)) {
			return 'saved';
		}
		if (!this.discardedSavedState.has(vmId) && this.getVm(vmId)?.stateImageUrl) {
			return 'saved';
		}
		return 'powered-off';
	}

	setState(vmId: string, state: VmState): void {
		if (this.states.get(vmId) === state) return;
		this.states.set(vmId, state);
		this.notify();
	}

	isSavedStateDiscarded(vmId: string): boolean {
		return this.discardedSavedState.has(vmId);
	}

	discardSavedState(vmId: string): void {
		this.discardedSavedState.add(vmId);
		this.suspendedStates.delete(vmId);
		const snaps = this.snapshots.get(vmId);
		if (snaps) {
			this.snapshots.set(
				vmId,
				snaps.filter((snap) => !snap.savedState)
			);
		}
		this.states.set(vmId, 'powered-off');
		this.notify();
	}

	clearDiscardedSavedState(vmId: string): void {
		if (this.discardedSavedState.delete(vmId)) {
			this.notify();
		}
	}

	setSuspendedState(vmId: string, stateBytes: ArrayBuffer, previewDataUrl?: string): void {
		this.discardedSavedState.delete(vmId);
		this.suspendedStates.set(vmId, { stateBytes, previewDataUrl, savedAt: Date.now() });
		if (previewDataUrl) {
			this.previews.set(vmId, previewDataUrl);
		}
		this.states.set(vmId, 'saved');
		this.notify();
	}

	getSuspendedState(vmId: string): { stateBytes: ArrayBuffer; previewDataUrl?: string; savedAt: number } | undefined {
		return this.suspendedStates.get(vmId);
	}

	clearSuspendedState(vmId: string): void {
		if (this.suspendedStates.delete(vmId)) {
			this.notify();
		}
	}

	getSnapshots(vmId: string): VmSnapshot[] {
		const out: VmSnapshot[] = [];
		const vm = this.getVm(vmId);
		if (vm?.stateImageUrl) {
			out.push({
				id: 'builtin-state',
				name: vm.engine === 'vibedos' ? 'Desktop Snapshot (Built-in)' : 'Saved State (Built-in)',
				description: vm.stateImageUrl,
				createdAt: Date.UTC(2026, 11, 10, 16, 0, 0),
				stateUrl: vm.stateImageUrl,
				previewDataUrl:
					vm.engine === 'vibedos' && STATIC_VIBEDOS_PREVIEWS.has(vm.id)
						? `/vibedos-previews/${vm.id}.png`
						: undefined,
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
		this.suspendedStates.clear();
		this.sortMode = 'default';
		this.persist();
		this.notify();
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

	// OS badges
	os_dos: '<rect x="2.5" y="3.5" width="19" height="17" rx="2" fill="#1e1e1e" stroke="#555" stroke-width="1.5"/><text x="5" y="14.5" fill="#33ff66" font-family="monospace" font-size="8.5" font-weight="700">C:\\&gt;</text>',
	os_win31: '<rect x="2.5" y="3.5" width="19" height="17" rx="2" fill="#1f4e8c" stroke="#143563" stroke-width="1.5"/><rect x="6" y="6.5" width="5.2" height="5" fill="#e74c3c"/><rect x="12.8" y="6.5" width="5.2" height="5" fill="#2ecc71"/><rect x="6" y="12.8" width="5.2" height="5" fill="#3498db"/><rect x="12.8" y="12.8" width="5.2" height="5" fill="#f1c40f"/>',
	os_win95: '<rect x="2.5" y="3.5" width="19" height="17" rx="2" fill="#008080" stroke="#005757" stroke-width="1.5"/><path d="M6 7.5l5.5-1v5H6v-4zm6.5-1.1L18 5.5v6h-5.5V6.4zM6 12.5h5.5v5l-5.5-1v-4zm6.5 0H18v6l-5.5-0.9V12.5z" fill="#ffffff" fill-opacity="0.9"/>',
	os_win98: '<rect x="2.5" y="3.5" width="19" height="17" rx="2" fill="#1d6fa5" stroke="#144f78" stroke-width="1.5"/><rect x="6" y="6.5" width="5.2" height="5" rx="0.5" fill="#ff5a36"/><rect x="12.8" y="6.5" width="5.2" height="5" rx="0.5" fill="#4cd964"/><rect x="6" y="12.8" width="5.2" height="5" rx="0.5" fill="#5ac8fa"/><rect x="12.8" y="12.8" width="5.2" height="5" rx="0.5" fill="#ffcc00"/>',
	os_win2k: '<rect x="2.5" y="3.5" width="19" height="17" rx="2" fill="#2a579a" stroke="#1b3a6b" stroke-width="1.5"/><rect x="5.5" y="6.5" width="5.5" height="5" fill="#e85d3f"/><rect x="13" y="6.5" width="5.5" height="5" fill="#6cc24a"/><rect x="5.5" y="13" width="5.5" height="5" fill="#4fa8e0"/><rect x="13" y="13" width="5.5" height="5" fill="#f5c542"/>',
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
