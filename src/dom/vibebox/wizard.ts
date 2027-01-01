// vibeBox New Virtual Machine wizard modal dialog built on vqt with real VirtualBox icons.
import type { DesktopAPI, DesktopWindow } from '../types';
import { VBOX_WINDOW_ICON } from './dialogs';
import { vbOsIconFile } from './model';
import {
	QComboBox,
	QFormLayout,
	QGroupBox,
	QHBoxLayout,
	QLabel,
	QLineEdit,
	QPushButton,
	QSpinBox,
	QVBoxLayout,
	QWidget,
} from '../../vqt';
import {
	VIBEDOS_MAX_MEMORY_MB,
	createDefaultAdapters,
	createDefaultSerialPorts,
	createDefaultVms,
	defaultEnable3d,
	defaultGraphicsController,
	vibeBoxStore,
	type NetworkAttachment,
	type VmConfig,
	type VmEngine,
	type VmGroup,
	type VmOsFamily,
	type VmState,
	type VmStorageSlot,
} from './model';
import { bindDialogEscape } from './dialogs';

export function vbIconUrl(filename: string): string {
	return `/vibebox-icons/${filename}`;
}

export function vbIconHtml(filename: string, size: number): string {
	return `<img class="vb-icon" src="/vibebox-icons/${filename}" width="${size}" height="${size}" alt="" draggable="false" />`;
}

export function vbIconEl(filename: string, size: number): HTMLImageElement {
	const img = document.createElement('img');
	img.className = 'vb-icon';
	img.src = vbIconUrl(filename);
	img.width = size;
	img.height = size;
	img.alt = '';
	img.draggable = false;
	return img;
}

// moved to model.ts so the file manager can name VM icons without loading the wizard UI
export { vbOsIconFile };

export function vbStateIconFile(state: VmState): string {
	switch (state) {
		case 'running':
			return 'state_running_16px.png';
		case 'paused':
			return 'state_paused_16px.png';
		case 'saved':
			return 'state_saved_16px.png';
		case 'aborted':
			return 'state_aborted_16px.png';
		default:
			return 'state_powered_off_16px.png';
	}
}

const OS_FAMILIES: Array<{
	value: VmOsFamily;
	label: string;
	defaultOsLabel: string;
	defaultRam: number;
	defaultVram: number;
	defaultGroup: VmGroup;
}> = [
	{ value: 'dos', label: 'DOS', defaultOsLabel: 'DOS (32-bit)', defaultRam: 32, defaultVram: 8, defaultGroup: 'DOS' },
	{ value: 'win31', label: 'Windows 1.x / 3.1', defaultOsLabel: 'Windows 3.1', defaultRam: 32, defaultVram: 8, defaultGroup: 'Windows' },
	{ value: 'win95', label: 'Windows 95', defaultOsLabel: 'Windows 95', defaultRam: 64, defaultVram: 8, defaultGroup: 'Windows' },
	{ value: 'win98', label: 'Windows 98', defaultOsLabel: 'Windows 98', defaultRam: 128, defaultVram: 8, defaultGroup: 'Windows' },
	{ value: 'win2k', label: 'Windows 2000 / NT / XP', defaultOsLabel: 'Windows 2000', defaultRam: 256, defaultVram: 16, defaultGroup: 'Windows' },
	{ value: 'win7', label: 'Windows 7', defaultOsLabel: 'Windows 7 (32-bit)', defaultRam: 512, defaultVram: 16, defaultGroup: 'Windows' },
	{ value: 'win81', label: 'Windows 8.1', defaultOsLabel: 'Windows 8.1 (64-bit)', defaultRam: 512, defaultVram: 16, defaultGroup: 'Windows' },
	{ value: 'win10', label: 'Windows 10', defaultOsLabel: 'Windows 10 (32-bit)', defaultRam: 512, defaultVram: 16, defaultGroup: 'Windows' },
	{ value: 'win11', label: 'Windows 11', defaultOsLabel: 'Windows 11 (64-bit)', defaultRam: 1024, defaultVram: 32, defaultGroup: 'Windows' },
	{ value: 'reactos', label: 'ReactOS', defaultOsLabel: 'ReactOS', defaultRam: 256, defaultVram: 16, defaultGroup: 'Hobby & Retro OS' },
	{ value: 'linux', label: 'Linux', defaultOsLabel: 'Linux (32-bit)', defaultRam: 128, defaultVram: 16, defaultGroup: 'Linux' },
	{ value: 'archlinux', label: 'Arch Linux', defaultOsLabel: 'Arch Linux (32-bit)', defaultRam: 512, defaultVram: 16, defaultGroup: 'Linux' },
	{ value: 'debian', label: 'Debian', defaultOsLabel: 'Debian (32-bit)', defaultRam: 256, defaultVram: 16, defaultGroup: 'Linux' },
	{ value: 'freebsd', label: 'BSD / Unix', defaultOsLabel: 'FreeBSD (32-bit)', defaultRam: 256, defaultVram: 16, defaultGroup: 'BSD & Unix' },
	{ value: 'kolibri', label: 'KolibriOS', defaultOsLabel: 'KolibriOS', defaultRam: 64, defaultVram: 8, defaultGroup: 'Hobby & Retro OS' },
	{ value: 'other', label: 'Other', defaultOsLabel: 'Other / Unknown', defaultRam: 64, defaultVram: 8, defaultGroup: 'Hobby & Retro OS' },
];

export interface WizardOsOptionSpec {
	readonly id: string;
	readonly name: string;
	readonly osLabel: string;
	readonly osFamily: VmOsFamily;
	readonly group: VmGroup;
	readonly memoryMb: number;
	readonly vramMb: number;
	readonly cpuCount: number;
	readonly wasmModule: string;
	readonly description: string;
}

export const SOURCE_OS_WIZARD_OPTIONS: readonly WizardOsOptionSpec[] = [
	{
		id: 'dos330',
		name: 'MS-DOS 3.30',
		osLabel: 'MS-DOS 3.30',
		osFamily: 'dos',
		group: 'DOS',
		memoryMb: 16,
		vramMb: 4,
		cpuCount: 1,
		wasmModule: '/vibedos-wasm/vibe-dos330.wasm',
		description: 'MS-DOS 3.30 kernel, FAT12/16, INT 21h/33h, and utilities (vibe-dos330.wasm).',
	},
	{
		id: 'dos60',
		name: 'MS-DOS 6.00',
		osLabel: 'MS-DOS 6.00',
		osFamily: 'dos',
		group: 'DOS',
		memoryMb: 32,
		vramMb: 4,
		cpuCount: 1,
		wasmModule: '/vibedos-wasm/vibe-dos60.wasm',
		description: 'MS-DOS 6.00 kernel, HIMEM/EMM386, DBLSPACE, DOSSHELL, and INT 33h mouse (vibe-dos60.wasm).',
	},
	{
		id: 'winnt35',
		name: 'Windows NT 3.5',
		osLabel: 'Windows NT 3.5 (Build 782)',
		osFamily: 'win2k',
		group: 'Windows',
		memoryMb: 64,
		vramMb: 8,
		cpuCount: 2,
		wasmModule: '/vibedos-wasm/vibe-nt35.wasm',
		description: 'Windows NT 3.5 build 782 (Daytona) kernel, i8042/mouclass, and applets (vibe-nt35.wasm).',
	},
	{
		id: 'win2k',
		name: 'Windows 2000',
		osLabel: 'Windows 2000 (NT 5.0.2195)',
		osFamily: 'win2k',
		group: 'Windows',
		memoryMb: 256,
		vramMb: 16,
		cpuCount: 2,
		wasmModule: '/vibedos-wasm/vibe-win2k.wasm',
		description: 'Windows 2000 NT 5.0.2195 kernel, win32k, mouclass, and admin tools (vibe-win2k.wasm).',
	},
	{
		id: 'wince10',
		name: 'Windows CE 1.0',
		osLabel: 'Windows CE 1.0',
		osFamily: 'win2k',
		group: 'Windows',
		memoryMb: 64,
		vramMb: 8,
		cpuCount: 1,
		wasmModule: '/vibedos-wasm/vibe-wince100.wasm',
		description: 'Real x86 Windows CE 1.0 PE32 binaries (shell32.exe, filesys.exe, coredll.dll, wceobstr.dat) launched via X86HleKernel.',
	},
	{
		id: 'wince20',
		name: 'Windows CE 2.0',
		osLabel: 'Windows CE 2.0',
		osFamily: 'win2k',
		group: 'Windows',
		memoryMb: 64,
		vramMb: 8,
		cpuCount: 1,
		wasmModule: '/vibedos-wasm/vibe-wince200.wasm',
		description: 'Real x86 Windows CE 2.0 (20xSTD.bin) CEPC snapshot booted at 640x480x8 on S3 Trio64.',
	},
	{
		id: 'wince211',
		name: 'Windows CE 2.11',
		osLabel: 'Windows CE 2.11',
		osFamily: 'win2k',
		group: 'Windows',
		memoryMb: 128,
		vramMb: 8,
		cpuCount: 1,
		wasmModule: '/vibedos-wasm/vibe-wince211.wasm',
		description: 'Real x86 Windows CE 2.11 CEPC (XIP desktop snapshot).',
	},
	{
		id: 'wince30',
		name: 'Windows CE 3.0',
		osLabel: 'Windows CE 3.0',
		osFamily: 'win2k',
		group: 'Windows',
		memoryMb: 64,
		vramMb: 8,
		cpuCount: 1,
		wasmModule: '/vibedos-wasm/vibe-wince3.wasm',
		description: 'Real x86 Windows CE 3.0 CEPC (800x600x16 XIP desktop snapshot).',
	},
	{
		id: 'wince42',
		name: 'Windows CE 4.20',
		osLabel: 'Windows CE 4.20',
		osFamily: 'win2k',
		group: 'Windows',
		memoryMb: 64,
		vramMb: 8,
		cpuCount: 1,
		wasmModule: '/vibedos-wasm/vibe-wince420.wasm',
		description: 'Real x86 Windows CE .NET 4.20 CEPC (800x600x16 XIP desktop snapshot).',
	},
	{
		id: 'wince50',
		name: 'Windows CE 5.0',
		osLabel: 'Windows CE 5.0',
		osFamily: 'win2k',
		group: 'Windows',
		memoryMb: 128,
		vramMb: 8,
		cpuCount: 1,
		wasmModule: '/vibedos-wasm/vibe-wince500.wasm',
		description: 'Real x86 Windows CE 5.00 CEPC (800x600x16 XIP desktop snapshot).',
	},
	{
		id: 'wince60',
		name: 'Windows CE 6.0',
		osLabel: 'Windows CE 6.0',
		osFamily: 'win2k',
		group: 'Windows',
		memoryMb: 128,
		vramMb: 16,
		cpuCount: 1,
		wasmModule: '/vibedos-wasm/vibe-wince600.wasm',
		description: 'Real x86 Windows Embedded CE 6.00 CEPC (800x600x16 XIP desktop snapshot).',
	},
	{
		id: 'wince70',
		name: 'Windows Embedded Compact 7',
		osLabel: 'Windows Embedded Compact 7 (CE 7.00)',
		osFamily: 'win2k',
		group: 'Windows',
		memoryMb: 256,
		vramMb: 16,
		cpuCount: 1,
		wasmModule: '/vibedos-wasm/vibe-wince700.wasm',
		description: 'Real x86 Windows Embedded Compact 7 CEPC (800x600x16 XIP desktop snapshot).',
	},
	{
		id: 'wince80',
		name: 'Windows Embedded Compact 2013',
		osLabel: 'Windows Embedded Compact 2013 (CE 8.0)',
		osFamily: 'win2k',
		group: 'Windows',
		memoryMb: 256,
		vramMb: 16,
		cpuCount: 1,
		wasmModule: '/vibedos-wasm/vibe-wince800.wasm',
		description: 'Real x86 Windows Embedded Compact 2013 CEPC (800x600x16 XIP desktop snapshot).',
	},
	{
		id: 'vibedos-tinyvista',
		name: 'Windows Vista (TinyVista Rev02)',
		osLabel: 'Windows Vista SP1 (Build 6001, 32-bit)',
		osFamily: 'win7',
		group: 'Windows',
		memoryMb: 1024,
		vramMb: 64,
		cpuCount: 2,
		wasmModule: '/vibedos-wasm/vibe-core.wasm',
		description: 'Windows Vista SP1 (TinyVista Rev02) hard disk image streamed over vibeDOS extent packs.',
	},
	{
		id: 'win10-14354',
		name: 'Windows 10 (Build 14354)',
		osLabel: 'Windows 10 Build 14354 (Shared Source)',
		osFamily: 'win10',
		group: 'Windows',
		memoryMb: 1024,
		vramMb: 32,
		cpuCount: 2,
		wasmModule: '/vibedos-wasm/vibe-win10.wasm',
		description: 'Windows 10 build 14354 Shared Source Kit kernel, DWM, and PTP helpers (vibe-win10.wasm).',
	},
];

export function createSourceOsPresetTemplates(): VmConfig[] {
	return SOURCE_OS_WIZARD_OPTIONS.map((spec) => {
		const vm = buildNewVmConfig({
			id: spec.id,
			name: spec.name,
			osFamily: spec.osFamily,
			osLabel: spec.osLabel,
			memoryMb: spec.memoryMb,
			cpuCount: spec.cpuCount,
		});
		vm.group = spec.group;
		vm.vgaMemoryMb = spec.vramMb;
		vm.vramMb = spec.vramMb;
		vm.presetKey = spec.id;
		vm.description = spec.description;
		return vm;
	});
}

export interface NewVmWizardInput {
	id: string;
	name: string;
	osFamily: VmOsFamily;
	osLabel?: string;
	memoryMb?: number;
	cpuCount?: number;
	netMode?: NetworkAttachment;
	selectedPreset?: VmConfig | null;
	uploadedSlot?: VmStorageSlot | null;
}

export function buildNewVmConfig(input: NewVmWizardInput): VmConfig {
	const info = OS_FAMILIES.find((f) => f.value === input.osFamily) ?? OS_FAMILIES[OS_FAMILIES.length - 1];
	const vmName = input.name.trim() || 'New Virtual Machine';
	const osLabel = input.osLabel?.trim() || info.defaultOsLabel;
	const engine: VmEngine = 'vibedos';
	const memoryMb = Math.max(
		16,
		Math.min(VIBEDOS_MAX_MEMORY_MB, Math.round(input.memoryMb ?? input.selectedPreset?.memoryMb ?? info.defaultRam))
	);
	const cpuCount = Math.max(1, Math.min(32, Math.floor(input.cpuCount ?? Math.max(2, input.selectedPreset?.cpuCount ?? 2))));
	const vramMb = Math.max(1, Math.min(128, Math.round(input.selectedPreset?.vramMb ?? input.selectedPreset?.vgaMemoryMb ?? info.defaultVram)));
	const graphicsController = input.selectedPreset?.graphicsController ?? defaultGraphicsController({ engine, osFamily: input.osFamily });
	const enable3d = input.selectedPreset?.enable3d ?? defaultEnable3d({ engine, graphicsController });
	const netMode: NetworkAttachment = input.netMode ?? 'wisp-nat';

	const adapters = createDefaultAdapters();
	adapters[0].enabled = netMode !== 'none';
	adapters[0].attachment = netMode;
	if (netMode === 'wisp-nat-network') {
		const firstNat = vibeBoxStore.getNetworks().find((n) => n.kind === 'wisp-nat-network');
		adapters[0].networkName = firstNat?.name ?? 'WispNet';
	} else if (netMode === 'internal') {
		const firstInt = vibeBoxStore.getNetworks().find((n) => n.kind === 'internal');
		adapters[0].networkName = firstInt?.name ?? 'intnet';
	} else {
		adapters[0].networkName = '';
	}

	const storage: VmConfig['storage'] = input.selectedPreset
		? {
				...(input.selectedPreset.storage.fda ? { fda: { ...input.selectedPreset.storage.fda } } : {}),
				...(input.selectedPreset.storage.hda ? { hda: { ...input.selectedPreset.storage.hda } } : {}),
				...(input.selectedPreset.storage.cdrom ? { cdrom: { ...input.selectedPreset.storage.cdrom } } : {}),
			}
		: {};
	if (input.uploadedSlot) {
		storage[input.uploadedSlot.kind] = { ...input.uploadedSlot };
	}

	const bootOrder: ('fda' | 'cdrom' | 'hda')[] = input.uploadedSlot
		? input.uploadedSlot.kind === 'cdrom'
			? ['cdrom', 'hda', 'fda']
			: input.uploadedSlot.kind === 'hda'
				? ['hda', 'cdrom', 'fda']
				: ['fda', 'cdrom', 'hda']
		: input.selectedPreset
			? [...input.selectedPreset.bootOrder]
			: ['cdrom', 'hda', 'fda'];

	const acpi =
		input.osFamily !== 'dos' &&
		input.osFamily !== 'win31' &&
		input.osFamily !== 'win95' &&
		input.osFamily !== 'kolibri';

	return {
		id: input.id,
		name: vmName,
		group: input.selectedPreset?.group ?? info.defaultGroup,
		osFamily: input.osFamily,
		osLabel,
		engine,
		description: input.selectedPreset
			? `Created from ${input.selectedPreset.name} template.`
			: `Custom ${osLabel} virtual machine.`,
		cpuCount,
		cpuExecutionCap: 100,
		paeNx: true,
		nestedVirt: false,
		memoryMb,
		vgaMemoryMb: vramMb,
		vramMb,
		graphicsController,
		enable3d,
		bootOrder,
		acpi,
		fastBoot: false,
		bootMenu: false,
		scalePercent: 100,
		audioEnabled: true,
		audioController: 'sb16',
		storage,
		adapters,
		serialPorts: createDefaultSerialPorts(),
		usbEnabled: false,
		sharedFolders: [],
		showMenubar: true,
		showStatusbar: true,
		hostKey: 'AltRight',
		...(input.selectedPreset?.stateImageUrl && !input.uploadedSlot
			? { stateImageUrl: input.selectedPreset.stateImageUrl }
			: {}),
	};
}

const NETWORK_MODES: Array<{ value: NetworkAttachment; label: string }> = [
	{ value: 'wisp-nat', label: 'Wisp NAT' },
	{ value: 'wisp-nat-network', label: 'Wisp NAT Network (LAN)' },
	{ value: 'internal', label: 'Internal Network (LAN)' },
	{ value: 'none', label: 'Not attached' },
];

function uniqueVmId(name: string): string {
	const existing = new Set(vibeBoxStore.getVms().map((vm) => vm.id));
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '') || 'custom-vm';
	let id = base;
	let n = 2;
	while (existing.has(id)) {
		id = `${base}-${n++}`;
	}
	return id;
}

export function openNewVmWizard(
	api: DesktopAPI,
	parentWindow?: DesktopWindow,
	onCreated?: (vmId: string) => void
): void {
	const defaultPresets = createDefaultVms();
	const defaultIds = new Set(defaultPresets.map((p) => p.id));
	const sourceAliasToPresetId: Readonly<Record<string, string>> = {
		dos330: 'vibedos-dos330',
		dos60: 'vibedos-dos60',
		wince10: 'vibedos-wince100',
		wince20: 'vibedos-wince200',
		wince211: 'vibedos-wince211',
		wince30: 'vibedos-wince3',
		wince42: 'vibedos-wince420',
		wince50: 'vibedos-wince500',
		wince60: 'vibedos-wince600',
		wince70: 'vibedos-wince700',
		wince80: 'vibedos-wince800',
	};
	const presets = [
		...defaultPresets,
		...createSourceOsPresetTemplates().filter((p) => {
			if (defaultIds.has(p.id)) return false;
			const mapped = sourceAliasToPresetId[p.id];
			return !mapped || !defaultIds.has(mapped);
		}),
	];

	const win = api.openWindow({
		title: 'Create Virtual Machine',
		icon: VBOX_WINDOW_ICON,
		width: 520,
		height: 430,
		minWidth: 420,
		minHeight: 340,
		resizable: true,
		position: 'center',
		render: (w) => {
			// Real VirtualBox wizard top banner: title + description on left, OS icon on right
			const banner = document.createElement('div');
			banner.className = 'vibebox-wizard-banner';

			const bannerText = document.createElement('div');
			const titleEl = document.createElement('div');
			titleEl.className = 'vibebox-wizard-title';
			titleEl.textContent = 'Name and Operating System';
			const subEl = document.createElement('div');
			subEl.className = 'vibebox-wizard-sub';
			subEl.textContent =
				'Choose a descriptive name, operating system type, memory size, and boot media for the new virtual machine.';
			bannerText.append(titleEl, subEl);

			const bannerIcon = vbIconEl('os_linux.png', 40);
			banner.append(bannerText, bannerIcon);

			const body = document.createElement('div');
			body.className = 'vibebox-wizard-body';

			// State
			let osLabelEdited = false;
			let uploadedSlot: VmStorageSlot | null = null;
			let selectedPreset: VmConfig | null = null;

			// Virtual Machine Name & OS group
			const idGroup = new QGroupBox('Virtual Machine');
			const idForm = new QFormLayout();
			idGroup.setLayout(idForm);

			const nameInput = new QLineEdit('New Virtual Machine');
			idForm.addRow('Name:', nameInput);

			const familyCombo = new QComboBox();
			for (const fam of OS_FAMILIES) familyCombo.addItem(fam.label, fam.value);
			familyCombo.setCurrentData('linux');
			idForm.addRow('Type:', familyCombo);

			const osLabelInput = new QLineEdit('Linux (32-bit)');
			osLabelInput.textChanged.connect(() => {
				osLabelEdited = true;
			});
			idForm.addRow('Version:', osLabelInput);

			const engineLabel = new QLabel('vibeDOS Native');
			idForm.addRow('Engine:', engineLabel);

			// Memory slider + spinbox
			const memRow = document.createElement('div');
			memRow.className = 'vibebox-wizard-row';
			const memSlider = document.createElement('input');
			memSlider.type = 'range';
			memSlider.min = '16';
			memSlider.max = String(VIBEDOS_MAX_MEMORY_MB);
			memSlider.step = '8';
			memSlider.value = '128';
			const memSpin = new QSpinBox(16, VIBEDOS_MAX_MEMORY_MB, 128);
			memSpin.setFixedWidth(74);
			const memUnit = new QLabel('MB');
			const setMemory = (mb: number): void => {
				const clamped = Math.max(16, Math.min(VIBEDOS_MAX_MEMORY_MB, Math.round(mb)));
				memSlider.value = String(clamped);
				memSpin.setValue(clamped);
			};
			memSlider.addEventListener('input', () => setMemory(Number(memSlider.value)));
			memSpin.valueChanged.connect((v) => setMemory(v));
			memRow.append(memSlider, memSpin.element, memUnit.element);
			idForm.addRow('Base Memory:', memRow);

			const cpuRow = document.createElement('div');
			cpuRow.className = 'vibebox-wizard-row';
			const cpuSpin = new QSpinBox(1, 16, 2);
			cpuSpin.setFixedWidth(74);
			const cpuUnit = new QLabel('vCPU(s)');
			cpuRow.append(cpuSpin.element, cpuUnit.element);
			idForm.addRow('Processors:', cpuRow);

			familyCombo.currentDataChanged.connect((val) => {
				const fam = val as VmOsFamily;
				bannerIcon.src = vbIconUrl(vbOsIconFile(fam));
				const info = OS_FAMILIES.find((f) => f.value === fam);
				if (!info) return;
				if (!osLabelEdited) osLabelInput.setText(info.defaultOsLabel);
				setMemory(info.defaultRam);
			});

			// Boot media and networking group
			const mediaGroup = new QGroupBox('Boot Media & Network');
			const mediaForm = new QFormLayout();
			mediaGroup.setLayout(mediaForm);

			const cleanVmDisplayName = (name: string): string =>
				name.replace(/\s*\(vibeDOS\)\s*$/i, '').trim() || name;

			const presetCombo = new QComboBox();
			presetCombo.addItem('None (Empty VM)', '');
			for (const p of presets) {
				const cleanName = cleanVmDisplayName(p.name);
				const cleanOs = cleanVmDisplayName(p.osLabel);
				presetCombo.addItem(cleanName === cleanOs ? cleanName : `${cleanName} (${cleanOs})`, p.id);
			}
			presetCombo.currentDataChanged.connect((val) => {
				selectedPreset = presets.find((p) => p.id === val) ?? null;
				if (selectedPreset) {
					familyCombo.setCurrentData(selectedPreset.osFamily);
					bannerIcon.src = vbIconUrl(vbOsIconFile(selectedPreset.osFamily, selectedPreset.id));
					osLabelInput.setText(cleanVmDisplayName(selectedPreset.osLabel));
					osLabelEdited = false;
					setMemory(selectedPreset.memoryMb);
					cpuSpin.setValue(Math.max(2, selectedPreset.cpuCount ?? 2));
				}
			});
			mediaForm.addRow('Preset Template:', presetCombo);

			// Optional ISO / Floppy upload
			const uploadRow = document.createElement('div');
			uploadRow.className = 'vibebox-wizard-row';
			const fileInput = document.createElement('input');
			fileInput.type = 'file';
			fileInput.accept = '.img,.iso,.bin,.ima,.dsk,.raw';
			fileInput.style.display = 'none';

			const uploadBtn = new QPushButton('ISO / Floppy Image...');
			const clearUploadBtn = new QPushButton('Clear');
			clearUploadBtn.setEnabled(false);
			const mediaStatus = document.createElement('span');
			mediaStatus.className = 'vibebox-wizard-media-name';
			mediaStatus.textContent = '<not selected>';

			uploadBtn.clicked.connect(() => fileInput.click());
			clearUploadBtn.clicked.connect(() => {
				uploadedSlot = null;
				mediaStatus.textContent = '<not selected>';
				clearUploadBtn.setEnabled(false);
				fileInput.value = '';
			});

			fileInput.addEventListener('change', () => {
				const file = fileInput.files?.[0];
				if (!file) return;
				void (async () => {
					try {
						const buffer = await file.arrayBuffer();
						const uploadId = `upload-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
						vibeBoxStore.uploadedFiles.set(uploadId, { name: file.name, buffer });
						const lower = file.name.toLowerCase();
						const kind: 'cdrom' | 'fda' | 'hda' = lower.endsWith('.iso')
							? 'cdrom'
							: buffer.byteLength > 2 * 1024 * 1024
								? 'hda'
								: 'fda';
						uploadedSlot = {
							kind,
							source: 'upload',
							label: file.name,
							size: buffer.byteLength,
							uploadId,
						};
						mediaStatus.textContent = `${file.name} (${kind.toUpperCase()})`;
						clearUploadBtn.setEnabled(true);
					} catch (error) {
						console.error('Failed to read uploaded image:', error);
					}
				})();
			});

			uploadRow.append(uploadBtn.element, clearUploadBtn.element, mediaStatus, fileInput);
			mediaForm.addRow('ISO Image:', uploadRow);

			const netCombo = new QComboBox();
			for (const mode of NETWORK_MODES) netCombo.addItem(mode.label, mode.value);
			netCombo.setCurrentData('wisp-nat');
			mediaForm.addRow('Network Adapter:', netCombo);

			body.append(idGroup.element, mediaGroup.element);

			// Footer (Qt DialogButtonBox: Finish / Cancel)
			const footer = document.createElement('div');
			footer.className = 'vqt-dialog-footer';
			const footerLayout = new QHBoxLayout();
			footerLayout.setSpacing(8);
			footerLayout.addStretch();

			const createBtn = new QPushButton('Finish');
			createBtn.setDefault(true);
			createBtn.clicked.connect(() => {
				const vmName = nameInput.text().trim() || 'New Virtual Machine';
				const id = uniqueVmId(vmName);
				const newVm = buildNewVmConfig({
					id,
					name: vmName,
					osFamily: familyCombo.currentData() as VmOsFamily,
					osLabel: osLabelInput.text(),
					memoryMb: memSpin.value(),
					cpuCount: cpuSpin.value(),
					netMode: netCombo.currentData() as NetworkAttachment,
					selectedPreset,
					uploadedSlot,
				});

				vibeBoxStore.upsertVm(newVm);
				w.close();
				onCreated?.(id);
			});

			const cancelBtn = new QPushButton('Cancel');
			cancelBtn.clicked.connect(() => w.close());

			footerLayout.addWidget(createBtn);
			footerLayout.addWidget(cancelBtn);
			footerLayout.attachTo(footer);

			const container = new QWidget();
			const vLayout = new QVBoxLayout();
			vLayout.setSpacing(0);
			vLayout.addElement(banner);
			vLayout.addElement(body, 1);
			vLayout.addElement(footer);
			container.setLayout(vLayout);
			container.element.className = 'vibebox-wizard';

			w.content.replaceChildren(container.element);
			const unbindEscape = bindDialogEscape(w);
			return () => {
				unbindEscape();
			};
		},
	});

	if (parentWindow) win.setTransientFor(parentWindow);
	win.setModal(true);
}
