// vibeBox data model, preset catalog, persistent store and inline SVG icon set.

export type VmState = 'powered-off' | 'running' | 'paused' | 'saved' | 'aborted';

export type VmOsFamily = 'dos' | 'win31' | 'win95' | 'win98' | 'win2k' | 'linux' | 'kolibri' | 'other';

export type NetworkAttachment = 'wisp-nat' | 'wisp-nat-network' | 'internal' | 'none';

export type NetworkAdapterType = 'ne2k' | 'virtio';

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
	uploadId?: string;
}

export interface VmSnapshot {
	id: string;
	name: string;
	description: string;
	createdAt: number;
	stateBytes?: ArrayBuffer;
	previewDataUrl?: string;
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
	group: 'Systems' | 'Games';
	osFamily: VmOsFamily;
	osLabel: string;
	description: string;
	memoryMb: number;
	vgaMemoryMb: number;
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
	group: 'Systems' | 'Games';
	osFamily: VmOsFamily;
	osLabel: string;
	description: string;
	memoryMb?: number;
	bootOrder?: ('fda' | 'cdrom' | 'hda')[];
	storage: VmConfig['storage'];
	stateImageUrl?: string;
	preserveMacFromState?: boolean;
	needsClockSync?: boolean;
}

const PRESET_SEEDS: PresetSeed[] = [
	{
		key: 'freedos',
		name: 'FreeDOS',
		group: 'Systems',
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
		group: 'Systems',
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
		group: 'Systems',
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
		group: 'Systems',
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
		group: 'Systems',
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
		group: 'Systems',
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
		group: 'Systems',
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
		group: 'Systems',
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
		group: 'Systems',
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
		group: 'Systems',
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
		group: 'Systems',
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
		key: 'floppybird',
		name: 'Floppy Bird',
		group: 'Games',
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
		group: 'Games',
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
		group: 'Games',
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
		group: 'Games',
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
		group: 'Games',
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
		group: 'Games',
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
		group: 'Games',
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
		group: 'Games',
		osFamily: 'other',
		osLabel: 'Bootable Floppy Game',
		description: 'First-person raycaster game booting from a 1.44 MB floppy.',
		bootOrder: ['fda', 'hda', 'cdrom'],
		storage: {
			fda: { kind: 'fda', source: 'preset', label: 'doof-1440.img', image: 'doof-1440.img', size: 1474560 },
		},
		preserveMacFromState: true,
	},
];

export function createDefaultVms(): VmConfig[] {
	return PRESET_SEEDS.map((seed, index) => ({
		id: seed.key,
		name: seed.name,
		group: seed.group,
		osFamily: seed.osFamily,
		osLabel: seed.osLabel,
		description: seed.description,
		memoryMb: seed.memoryMb ?? 64,
		vgaMemoryMb: 8,
		bootOrder: seed.bootOrder ? [...seed.bootOrder] : ['fda', 'hda', 'cdrom'],
		acpi: seed.osFamily === 'win98' || seed.osFamily === 'win2k' || seed.osFamily === 'linux',
		fastBoot: false,
		bootMenu: false,
		scalePercent: 100,
		audioEnabled: true,
		audioController: 'sb16',
		storage: {
			...(seed.storage.fda ? { fda: { ...seed.storage.fda } } : {}),
			...(seed.storage.hda ? { hda: { ...seed.storage.hda } } : {}),
			...(seed.storage.cdrom ? { cdrom: { ...seed.storage.cdrom } } : {}),
		},
		adapters: createDefaultAdapters(index + 1),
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
	}));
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
				this.vms = parsed.vms.map((vm) => this.normalizeVm(vm));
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
		return this.vms.map((vm) => cloneVmConfig(vm));
	}

	getVm(id: string): VmConfig | undefined {
		const found = this.vms.find((vm) => vm.id === id);
		return found ? cloneVmConfig(found) : undefined;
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
		return this.states.get(vmId) ?? 'powered-off';
	}

	setState(vmId: string, state: VmState): void {
		if (this.states.get(vmId) === state) return;
		this.states.set(vmId, state);
		this.notify();
	}

	getSnapshots(vmId: string): VmSnapshot[] {
		return (this.snapshots.get(vmId) ?? []).map((snap) => ({ ...snap }));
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
		this.persist();
		this.notify();
	}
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
