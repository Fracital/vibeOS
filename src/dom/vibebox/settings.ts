// vibeBox VM Settings dialog (1:1 10-category VirtualBox settings built on vqt with real VirtualBox icons).
import type { DesktopAPI, DesktopWindow } from '../types';
import { VBOX_WINDOW_ICON } from './dialogs';
import {
	QCheckBox,
	QComboBox,
	QFormLayout,
	QGroupBox,
	QHBoxLayout,
	QLabel,
	QLineEdit,
	QPushButton,
	QSpinBox,
	QSplitter,
	QStackedWidget,
	QTabWidget,
	QTextEdit,
	QVBoxLayout,
	QWidget,
	Qt,
} from '../../vqt';
import {
	DEFAULT_WISP_RELAY,
	GRAPHICS_CONTROLLERS,
	VIBEDOS_MAX_CPUS,
	VIBEDOS_MAX_MEMORY_MB,
	VIBEDOS_MAX_VRAM_MB,
	VM_GROUPS,
	createDefaultVms,
	defaultEnable3d,
	defaultGraphicsController,
	generateMac,
	getHostCpuCount,
	is3dCapableController,
	vibeBoxStore,
	type GraphicsControllerType,
	type NetworkAdapterType,
	type NetworkAttachment,
	type PortForwardRule,
	type VmConfig,
	type VmGroup,
	type VmNetworkAdapter,
	type VmOsFamily,
	type VmStorageSlot,
} from './model';
import { runningSessions } from './session';
import { bindDialogEscape } from './dialogs';
import { vbIconEl } from './wizard';

interface CategoryDef {
	id: string;
	label: string;
	iconFile: string;
}

const CATEGORIES: CategoryDef[] = [
	{ id: 'general', label: 'General', iconFile: 'machine_24px.png' },
	{ id: 'system', label: 'System', iconFile: 'chipset_24px.png' },
	{ id: 'display', label: 'Display', iconFile: 'vrdp_24px.png' },
	{ id: 'storage', label: 'Storage', iconFile: 'hd_24px.png' },
	{ id: 'audio', label: 'Audio', iconFile: 'sound_24px.png' },
	{ id: 'network', label: 'Network', iconFile: 'nw_24px.png' },
	{ id: 'serial', label: 'Serial Ports', iconFile: 'serial_port_24px.png' },
	{ id: 'usb', label: 'USB', iconFile: 'usb_24px.png' },
	{ id: 'shared-folders', label: 'Shared Folders', iconFile: 'sf_24px.png' },
	{ id: 'user-interface', label: 'User Interface', iconFile: 'interface_24px.png' },
];

const CATEGORY_ALIASES: Record<string, string> = {
	machine: 'general',
	chipset: 'system',
	vrdp: 'display',
	hd: 'storage',
	sound: 'audio',
	nw: 'network',
	serial_port: 'serial',
	sf: 'shared-folders',
	interface: 'user-interface',
};

const OS_FAMILY_OPTIONS: Array<{ value: VmOsFamily; label: string }> = [
	{ value: 'dos', label: 'DOS' },
	{ value: 'win31', label: 'Windows 1.x / 3.1' },
	{ value: 'win95', label: 'Windows 95' },
	{ value: 'win98', label: 'Windows 98' },
	{ value: 'win2k', label: 'Windows 2000 / NT / XP' },
	{ value: 'win7', label: 'Windows 7' },
	{ value: 'win81', label: 'Windows 8.1' },
	{ value: 'win10', label: 'Windows 10' },
	{ value: 'win11', label: 'Windows 11' },
	{ value: 'reactos', label: 'ReactOS' },
	{ value: 'linux', label: 'Linux' },
	{ value: 'archlinux', label: 'Arch Linux' },
	{ value: 'debian', label: 'Debian' },
	{ value: 'freebsd', label: 'BSD / Unix' },
	{ value: 'kolibri', label: 'KolibriOS' },
	{ value: 'other', label: 'Other / Boot Sector' },
];

const ATTACHMENT_OPTIONS: Array<{ value: NetworkAttachment; label: string }> = [
	{ value: 'wisp-nat', label: 'Wisp NAT' },
	{ value: 'wisp-nat-network', label: 'Wisp NAT Network (LAN)' },
	{ value: 'internal', label: 'Internal Network (LAN)' },
	{ value: 'none', label: 'Not attached' },
];

const ADAPTER_TYPE_OPTIONS: Array<{ value: NetworkAdapterType; label: string }> = [
	{ value: 'ne2k', label: 'NE2000 (ne2k)' },
	{ value: 'virtio', label: 'VirtIO-Net (virtio)' },
];

function cleanVmDisplayName(name: string): string {
	return name.replace(/\s*\(vibeDOS\)\s*$/i, '').trim() || name;
}

function formatBytes(size?: number): string {
	if (!size || size <= 0) return 'Unknown size';
	if (size < 1024) return `${size} B`;
	if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
	if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
	return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function createRangeSpinRow(
	min: number,
	max: number,
	step: number,
	initial: number,
	unit: string,
	onChange: (val: number) => void
): HTMLElement {
	const wrap = document.createElement('div');
	wrap.className = 'vibebox-slider-row';

	const slider = document.createElement('input');
	slider.type = 'range';
	slider.min = String(min);
	slider.max = String(max);
	slider.step = String(step);
	slider.value = String(initial);

	const spin = new QSpinBox(min, max, initial);
	spin.setFixedWidth(74);

	const unitLabel = new QLabel(unit);

	const clamp = (v: number): number => Math.max(min, Math.min(max, Math.round(v)));

	slider.addEventListener('input', () => {
		const next = clamp(Number(slider.value));
		spin.setValue(next);
		onChange(next);
	});
	spin.valueChanged.connect((v) => {
		const next = clamp(v);
		slider.value = String(next);
		spin.setValue(next);
		onChange(next);
	});

	wrap.append(slider, spin.element, unitLabel.element);
	return wrap;
}

interface ColorScaleSegment {
	from: number;
	to: number;
	tone: 'optimal' | 'warning' | 'error';
}

interface ColorScaleSliderOptions {
	min: number;
	max: number;
	step?: number;
	value: number;
	minLabel: string;
	maxLabel: string;
	suffix?: string;
	toolTip?: string;
	segments: ColorScaleSegment[];
	onChange: (val: number) => void;
}

interface ColorScaleSliderControl {
	element: HTMLElement;
	setValue: (val: number) => void;
	setEnabled: (enabled: boolean) => void;
}

function createColorScaleSliderRow(opts: ColorScaleSliderOptions): ColorScaleSliderControl {
	const { min, max, step = 1, minLabel, maxLabel, suffix, toolTip, segments, onChange } = opts;
	const clamp = (v: number): number => Math.max(min, Math.min(max, Math.round(v)));
	const initial = clamp(opts.value);

	const row = document.createElement('div');
	row.className = 'vibebox-color-slider-row';

	const sliderCol = document.createElement('div');
	sliderCol.className = 'vibebox-color-slider-col';

	const slider = document.createElement('input');
	slider.type = 'range';
	slider.className = 'vibebox-color-slider-input';
	slider.min = String(min);
	slider.max = String(max);
	slider.step = String(step);
	slider.value = String(initial);
	if (toolTip) slider.title = toolTip;

	const bar = document.createElement('div');
	bar.className = 'vibebox-color-slider-bar';
	const span = Math.max(1, max - min);
	const toneColor: Record<ColorScaleSegment['tone'], string> = {
		optimal: '#53b644',
		warning: '#e69f28',
		error: '#d94238',
	};
	const stops: string[] = [];
	for (const seg of segments) {
		const startPct = Math.max(0, Math.min(100, ((seg.from - min) / span) * 100));
		const endPct = Math.max(startPct, Math.min(100, ((seg.to - min) / span) * 100));
		const color = toneColor[seg.tone];
		stops.push(`${color} ${startPct.toFixed(2)}%`, `${color} ${endPct.toFixed(2)}%`);
	}
	if (stops.length > 0) {
		bar.style.background = `linear-gradient(to right, ${stops.join(', ')})`;
	}

	const ticks = document.createElement('div');
	ticks.className = 'vibebox-color-slider-ticks';
	const leftTick = document.createElement('span');
	leftTick.textContent = minLabel;
	const rightTick = document.createElement('span');
	rightTick.textContent = maxLabel;
	ticks.append(leftTick, rightTick);

	sliderCol.append(slider, bar, ticks);

	const spinWrap = document.createElement('div');
	spinWrap.className = 'vibebox-color-slider-spin-wrap';
	const spin = new QSpinBox(min, max, initial);
	spin.setFixedWidth(suffix ? 62 : 74);
	if (toolTip) spin.setToolTip(toolTip);
	spinWrap.appendChild(spin.element);

	if (suffix) {
		const suffixEl = document.createElement('span');
		suffixEl.className = 'vibebox-color-slider-suffix';
		suffixEl.textContent = suffix;
		spinWrap.appendChild(suffixEl);
	}

	const applyValue = (raw: number, emit: boolean): void => {
		const next = clamp(raw);
		slider.value = String(next);
		spin.setValue(next);
		if (emit) onChange(next);
	};

	slider.addEventListener('input', () => {
		applyValue(Number(slider.value), true);
	});
	spin.valueChanged.connect((v) => {
		if (!Number.isFinite(v)) return;
		applyValue(v, true);
	});
	spin.element.addEventListener('input', () => {
		const raw = (spin.element as HTMLInputElement).value.trim();
		if (raw === '') return;
		const parsed = Number(raw);
		if (!Number.isFinite(parsed)) return;
		const next = clamp(parsed);
		slider.value = String(next);
		onChange(next);
	});

	row.append(sliderCol, spinWrap);

	return {
		element: row,
		setValue: (val: number) => applyValue(val, false),
		setEnabled: (enabled: boolean) => {
			slider.disabled = !enabled;
			spin.setEnabled(enabled);
			row.classList.toggle('vqt-disabled', !enabled);
		},
	};
}

function buildPageContainer(title: string, iconFile: string): { root: HTMLElement; body: HTMLElement } {
	const root = document.createElement('div');
	root.className = 'vibebox-settings-page-wrap';

	const header = document.createElement('div');
	header.className = 'vibebox-settings-page-header';
	const titleSpan = document.createElement('span');
	titleSpan.textContent = title;
	const iconSpan = document.createElement('span');
	iconSpan.className = 'vibebox-settings-cat-icon';
	iconSpan.appendChild(vbIconEl(iconFile, 24));
	header.append(titleSpan, iconSpan);

	const body = document.createElement('div');
	body.className = 'vibebox-settings-page-body';
	root.append(header, body);
	return { root, body };
}

function buildGeneralPage(draft: VmConfig, onNameChange: (name: string) => void): HTMLElement {
	const { root, body } = buildPageContainer('General', 'machine_24px.png');
	const tabs = new QTabWidget();

	// Basic tab
	const basicPane = new QWidget();
	const basicForm = new QFormLayout();
	basicPane.setLayout(basicForm);

	const nameInput = new QLineEdit(cleanVmDisplayName(draft.name));
	nameInput.textChanged.connect((text) => {
		draft.name = text;
		onNameChange(text);
	});
	basicForm.addRow('Name:', nameInput);

	const folderInput = new QLineEdit(`/vibeBox VMs/${draft.id}`);
	folderInput.setEnabled(false);
	basicForm.addRow('Folder:', folderInput);

	const groupCombo = new QComboBox();
	for (const g of VM_GROUPS) groupCombo.addItem(g, g);
	if (!VM_GROUPS.includes(draft.group as (typeof VM_GROUPS)[number])) {
		groupCombo.addItem(draft.group, draft.group);
	}
	groupCombo.setCurrentData(draft.group);
	groupCombo.currentDataChanged.connect((val) => {
		draft.group = val as VmGroup;
	});
	basicForm.addRow('Group:', groupCombo);

	const osFamilyCombo = new QComboBox();
	for (const opt of OS_FAMILY_OPTIONS) osFamilyCombo.addItem(opt.label, opt.value);
	osFamilyCombo.setCurrentData(draft.osFamily);
	osFamilyCombo.currentDataChanged.connect((val) => {
		draft.osFamily = val as VmOsFamily;
	});
	basicForm.addRow('Type:', osFamilyCombo);

	const osLabelInput = new QLineEdit(cleanVmDisplayName(draft.osLabel));
	osLabelInput.textChanged.connect((text) => {
		draft.osLabel = text;
	});
	basicForm.addRow('Version:', osLabelInput);

	tabs.addTab(basicPane, 'Basic');

	// Advanced tab
	const advPane = new QWidget();
	const advForm = new QFormLayout();
	advPane.setLayout(advForm);

	const snapFolder = new QLineEdit('Browser Session Memory');
	snapFolder.setEnabled(false);
	advForm.addRow('Snapshot Folder:', snapFolder);

	const clipCombo = new QComboBox();
	clipCombo.addItem('Disabled', 'disabled');
	clipCombo.addItem('Host to Guest (Keyboard Paste)', 'host-to-guest');
	clipCombo.setCurrentData('host-to-guest');
	advForm.addRow('Shared Clipboard:', clipCombo);

	const dndCombo = new QComboBox();
	dndCombo.addItem('Disabled', 'disabled');
	dndCombo.setEnabled(false);
	advForm.addRow("Drag'n'Drop:", dndCombo);

	tabs.addTab(advPane, 'Advanced');

	// Description tab
	const descPane = new QWidget();
	descPane.element.classList.add('vibebox-settings-desc-pane');

	const descHint = new QLabel('Description:');
	const descEdit = new QTextEdit(draft.description);
	descEdit.setMinimumHeight(200);
	descEdit.textChanged.connect((text) => {
		draft.description = text;
	});
	descPane.element.append(descHint.element, descEdit.element);

	tabs.addTab(descPane, 'Description');

	// Disk Encryption tab (authentic VirtualBox layout)
	const encPane = new QWidget();
	const encLayout = new QVBoxLayout();
	encLayout.setSpacing(6);
	encPane.setLayout(encLayout);

	const encCheck = new QCheckBox('Enable Encryption', false);
	const encFormHost = document.createElement('div');
	encFormHost.className = 'vibebox-indent-form';
	const encForm = new QFormLayout();
	encForm.attachTo(encFormHost);

	const cipherCombo = new QComboBox();
	cipherCombo.addItem('AES-XTS256-PLAIN64', 'aes256');
	cipherCombo.addItem('AES-XTS128-PLAIN64', 'aes128');
	cipherCombo.setEnabled(false);
	encForm.addRow('Encryption Cipher:', cipherCombo);

	const pass1 = new QLineEdit();
	(pass1.element as HTMLInputElement).type = 'password';
	pass1.setEnabled(false);
	encForm.addRow('Enter New Password:', pass1);

	const pass2 = new QLineEdit();
	(pass2.element as HTMLInputElement).type = 'password';
	pass2.setEnabled(false);
	encForm.addRow('Confirm New Password:', pass2);

	encCheck.toggled.connect((checked) => {
		cipherCombo.setEnabled(checked);
		pass1.setEnabled(checked);
		pass2.setEnabled(checked);
	});

	const encNote = new QLabel('Disk encryption is not required for in-browser vibeDOS disk images.');
	encNote.element.className = 'vibebox-note';
	encNote.setWordWrap(true);

	encLayout.addWidget(encCheck);
	encLayout.addElement(encFormHost);
	encLayout.addWidget(encNote);
	tabs.addTab(encPane, 'Disk Encryption');

	body.appendChild(tabs.element);
	return root;
}

function buildSystemPage(draft: VmConfig): HTMLElement {
	const { root, body } = buildPageContainer('System', 'chipset_24px.png');
	const tabs = new QTabWidget();

	// Motherboard tab
	const mbPane = new QWidget();
	const form = new QFormLayout();
	mbPane.setLayout(form);

	draft.engine = 'vibedos';
	delete draft.vibeDosEngine;
	draft.unrestrictedResources = draft.unrestrictedResources ?? true;

	const maxMem = VIBEDOS_MAX_MEMORY_MB;
	const recommendedMem = (() => {
		if (draft.osFamily === 'dos') return 16;
		if (draft.osFamily === 'win31') return draft.id === 'vibedos-win101' ? 16 : 64;
		if (draft.osFamily === 'win95') return 128;
		if (draft.osFamily === 'win98' || draft.osFamily === 'win2k' || draft.osFamily === 'reactos') return 256;
		if (draft.osFamily === 'win7' || draft.osFamily === 'win81' || draft.osFamily === 'win10') return 512;
		if (draft.osFamily === 'win11') return 1024;
		return 256;
	})();
	const memOptimalMax = 16384;
	const memWarningMax = 32768;
	const memNote = document.createElement('div');
	memNote.className = 'vibebox-note';
	const updateMemNote = (val: number): void => {
		if (draft.unrestrictedResources !== false) {
			memNote.textContent = `Sparse on-demand RAM enabled (${val} MB configured, up to 64 GB; 4 MiB chunks allocate only when touched). Recommended: ${recommendedMem} MB.`;
			memNote.style.color = '';
		} else if (val > memWarningMax) {
			memNote.textContent = `High guest RAM (${val} MB). Ensure your host system has sufficient free RAM (recommended: ${recommendedMem} MB).`;
			memNote.style.color = '#d94238';
		} else if (val > memOptimalMax) {
			memNote.textContent = `Large guest memory (${val} MB). Ensure your host system has sufficient free RAM (recommended: ${recommendedMem} MB).`;
			memNote.style.color = '#e69f28';
		} else if (val < recommendedMem) {
			memNote.textContent = `Recommended memory size for ${cleanVmDisplayName(draft.osLabel) || 'this OS'} is ${recommendedMem} MB.`;
			memNote.style.color = '';
		} else {
			memNote.textContent = `Recommended memory size: ${recommendedMem} MB.`;
			memNote.style.color = '';
		}
	};
	const memControl = createColorScaleSliderRow({
		min: 4,
		max: maxMem,
		step: 4,
		value: Math.min(maxMem, draft.memoryMb),
		minLabel: '4 MB',
		maxLabel: `${maxMem} MB (64 GB)`,
		suffix: 'MB',
		toolTip: 'Controls the amount of RAM (in megabytes) allocated to the virtual machine. Sparse ChunkedRam allocates 4 MiB blocks on demand.',
		segments: [
			{ from: 4, to: memOptimalMax, tone: 'optimal' },
			{ from: memOptimalMax, to: memWarningMax, tone: 'warning' },
			{ from: memWarningMax, to: maxMem, tone: 'error' },
		],
		onChange: (val) => {
			draft.memoryMb = val;
			updateMemNote(val);
		},
	});
	updateMemNote(Math.min(maxMem, draft.memoryMb));
	const memWrap = document.createElement('div');
	memWrap.style.display = 'flex';
	memWrap.style.flexDirection = 'column';
	memWrap.style.gap = '4px';
	memWrap.style.width = '100%';
	memWrap.append(memControl.element, memNote);
	form.addRow('Base Memory:', memWrap);

	// Reorderable Boot Order list
	const bootWrap = document.createElement('div');
	bootWrap.style.display = 'flex';
	bootWrap.style.gap = '8px';
	bootWrap.style.alignItems = 'flex-start';

	const bootListEl = document.createElement('div');
	bootListEl.className = 'vibebox-boot-list';

	const bootLabels: Record<'fda' | 'cdrom' | 'hda', { label: string; iconFile: string }> = {
		fda: { label: 'Floppy', iconFile: 'fd_16px.png' },
		cdrom: { label: 'Optical', iconFile: 'cd_16px.png' },
		hda: { label: 'Hard Disk', iconFile: 'hd_16px.png' },
	};

	const canonical: ('fda' | 'cdrom' | 'hda')[] = ['hda', 'cdrom', 'fda'];
	const bootEnabled = new Set<'fda' | 'cdrom' | 'hda'>(
		draft.bootOrder.length > 0 ? draft.bootOrder : ['hda', 'cdrom', 'fda']
	);
	const bootSlots: ('fda' | 'cdrom' | 'hda')[] = [...draft.bootOrder];
	for (const dev of canonical) {
		if (!bootSlots.includes(dev)) bootSlots.push(dev);
	}
	const syncDraftBootOrder = (): void => {
		draft.bootOrder = bootSlots.filter((dev) => bootEnabled.has(dev));
	};
	syncDraftBootOrder();
	let selectedIdx = 0;

	const upBtn = new QPushButton('Up');
	const downBtn = new QPushButton('Down');

	const renderBootOrder = (): void => {
		bootListEl.replaceChildren();
		let activeRank = 0;
		bootSlots.forEach((dev, idx) => {
			const enabled = bootEnabled.has(dev);
			if (enabled) activeRank++;
			const row = document.createElement('div');
			row.className = 'vibebox-boot-row';
			if (idx === selectedIdx) row.classList.add('vqt-selected');
			if (!enabled) row.style.opacity = '0.6';

			const cb = document.createElement('input');
			cb.type = 'checkbox';
			cb.checked = enabled;
			cb.title = `Include ${bootLabels[dev].label} in boot order`;
			cb.addEventListener('click', (ev) => ev.stopPropagation());
			cb.addEventListener('change', () => {
				if (cb.checked) {
					bootEnabled.add(dev);
				} else if (bootEnabled.size > 1) {
					bootEnabled.delete(dev);
				} else {
					// Keep at least one boot device enabled.
					cb.checked = true;
					return;
				}
				syncDraftBootOrder();
				renderBootOrder();
			});

			const icon = document.createElement('span');
			icon.className = 'vibebox-settings-cat-icon';
			icon.appendChild(vbIconEl(bootLabels[dev].iconFile, 16));
			const text = document.createElement('span');
			text.textContent = enabled
				? `${activeRank}. ${bootLabels[dev].label}`
				: `${bootLabels[dev].label} (disabled)`;
			row.append(cb, icon, text);
			row.addEventListener('click', () => {
				selectedIdx = idx;
				renderBootOrder();
			});
			bootListEl.appendChild(row);
		});
		upBtn.setEnabled(selectedIdx > 0);
		downBtn.setEnabled(selectedIdx < bootSlots.length - 1);
	};

	upBtn.clicked.connect(() => {
		if (selectedIdx <= 0) return;
		const tmp = bootSlots[selectedIdx - 1];
		bootSlots[selectedIdx - 1] = bootSlots[selectedIdx];
		bootSlots[selectedIdx] = tmp;
		selectedIdx--;
		syncDraftBootOrder();
		renderBootOrder();
	});

	downBtn.clicked.connect(() => {
		if (selectedIdx >= bootSlots.length - 1) return;
		const tmp = bootSlots[selectedIdx + 1];
		bootSlots[selectedIdx + 1] = bootSlots[selectedIdx];
		bootSlots[selectedIdx] = tmp;
		selectedIdx++;
		syncDraftBootOrder();
		renderBootOrder();
	});

	const btnCol = new QWidget();
	const btnLayout = new QVBoxLayout();
	btnLayout.setSpacing(4);
	btnLayout.addWidget(upBtn);
	btnLayout.addWidget(downBtn);
	btnCol.setLayout(btnLayout);

	bootWrap.append(bootListEl, btnCol.element);
	renderBootOrder();
	form.addRow('Boot Order:', bootWrap);

	const flagsWrap = new QWidget();
	const flagsLayout = new QVBoxLayout();
	flagsLayout.setSpacing(4);
	flagsWrap.setLayout(flagsLayout);

	const acpiCheck = new QCheckBox('Enable ACPI', draft.acpi);
	acpiCheck.toggled.connect((v) => {
		draft.acpi = v;
	});
	const fastBootCheck = new QCheckBox('Fast Boot', draft.fastBoot);
	fastBootCheck.toggled.connect((v) => {
		draft.fastBoot = v;
	});
	const bootMenuCheck = new QCheckBox('Show F12 Boot Menu', draft.bootMenu);
	bootMenuCheck.toggled.connect((v) => {
		draft.bootMenu = v;
	});
	const unrestrictedCheck = new QCheckBox(
		'Unrestricted Host Resources (Full CPU Pool & Sparse RAM/VRAM)',
		draft.unrestrictedResources !== false
	);
	unrestrictedCheck.setToolTip(
		'Ignores artificial CPU, RAM, and VRAM caps, using the full host CPU pool and on-demand sparse memory.'
	);
	unrestrictedCheck.toggled.connect((v) => {
		draft.unrestrictedResources = v;
		updateMemNote(Math.min(maxMem, draft.memoryMb));
	});

	flagsLayout.addWidget(acpiCheck);
	flagsLayout.addWidget(fastBootCheck);
	flagsLayout.addWidget(bootMenuCheck);
	flagsLayout.addWidget(unrestrictedCheck);
	form.addRow('Extended Features:', flagsWrap);

	tabs.addTab(mbPane, 'Motherboard');

	// Processor tab (UIMachineSettingsSystem.ui -> m_pTabProcessor)
	const cpuPane = new QWidget();
	cpuPane.element.classList.add('vibebox-processor-form');
	const cpuForm = new QFormLayout();
	cpuPane.setLayout(cpuForm);

	const hostCores = getHostCpuCount();
	const maxCpus = Math.min(VIBEDOS_MAX_CPUS, Math.max(VIBEDOS_MAX_CPUS, Math.max(32, hostCores)));
	const defaultCpuCount = Math.min(maxCpus, 2);

	const cpuOptimalEnd = Math.max(1, Math.min(maxCpus - 2, hostCores));
	const cpuWarningEnd = Math.max(cpuOptimalEnd + 1, Math.min(maxCpus - 1, Math.max(hostCores * 2, 32)));
	const initialCpus = Math.max(1, Math.min(maxCpus, draft.cpuCount ?? defaultCpuCount));
	draft.cpuCount = initialCpus;
	const cpuSlider = createColorScaleSliderRow({
		min: 1,
		max: maxCpus,
		step: 1,
		value: initialCpus,
		minLabel: '1 CPU',
		maxLabel: `${maxCpus} CPUs`,
		toolTip: 'Controls the number of virtual CPUs in the virtual machine (up to 64 vCPUs; host workers multiplex runnable vCPUs across available host cores).',
		segments: [
			{ from: 1, to: cpuOptimalEnd, tone: 'optimal' },
			{ from: cpuOptimalEnd, to: cpuWarningEnd, tone: 'warning' },
			{ from: cpuWarningEnd, to: maxCpus, tone: 'error' },
		],
		onChange: (val) => {
			draft.cpuCount = val;
		},
	});
	const cpuRowWrap = document.createElement('div');
	cpuRowWrap.style.display = 'flex';
	cpuRowWrap.style.flexDirection = 'column';
	cpuRowWrap.style.gap = '4px';
	cpuRowWrap.style.width = '100%';
	const cpuHostBar = document.createElement('div');
	cpuHostBar.style.display = 'flex';
	cpuHostBar.style.alignItems = 'center';
	cpuHostBar.style.justifyContent = 'space-between';
	cpuHostBar.style.gap = '8px';
	const cpuHostNote = document.createElement('span');
	cpuHostNote.className = 'vibebox-note';
	cpuHostNote.textContent = `Host OS CPU pool: ${hostCores} logical CPUs (max ${maxCpus} vCPUs).`;
	const matchHostBtn = new QPushButton(`Match Host CPUs (${hostCores})`);
	matchHostBtn.setToolTip(`Set virtual CPUs to match the host OS pool (${hostCores} CPUs).`);
	matchHostBtn.clicked.connect(() => {
		draft.cpuCount = hostCores;
		cpuSlider.setValue(hostCores);
	});
	cpuHostBar.append(cpuHostNote, matchHostBtn.element);
	cpuRowWrap.append(cpuSlider.element, cpuHostBar);
	cpuForm.addRow('Processor(s):', cpuRowWrap);

	const initialCap = Math.max(1, Math.min(100, draft.cpuExecutionCap ?? 100));
	draft.cpuExecutionCap = initialCap;
	const capSlider = createColorScaleSliderRow({
		min: 1,
		max: 100,
		step: 1,
		value: initialCap,
		minLabel: '1%',
		maxLabel: '100%',
		suffix: '%',
		toolTip: 'Limits the amount of time that each virtual CPU is allowed to run for. Each virtual CPU will be allowed to use up to this percentage of the processing time available on one physical CPU. The execution cap can be disabled by setting it to 100%. Setting the cap too low can make the machine feel slow to respond.',
		segments: [
			{ from: 1, to: 40, tone: 'error' },
			{ from: 40, to: 75, tone: 'warning' },
			{ from: 75, to: 100, tone: 'optimal' },
		],
		onChange: (val) => {
			draft.cpuExecutionCap = val;
		},
	});
	cpuForm.addRow('Execution Cap:', capSlider.element);

	const cpuExtWrap = new QWidget();
	const cpuExtLayout = new QVBoxLayout();
	cpuExtLayout.setSpacing(4);
	cpuExtWrap.setLayout(cpuExtLayout);

	const initialPaeNx = draft.paeNx ?? true;
	draft.paeNx = initialPaeNx;
	draft.nestedVirt = draft.nestedVirt ?? false;
	const paeNxCheck = new QCheckBox('Enable PAE/NX', initialPaeNx);
	paeNxCheck.setToolTip('Enables the Physical Address Extension (PAE) feature of the host CPU to be exposed to the virtual machine.');
	paeNxCheck.toggled.connect((v) => {
		draft.paeNx = v;
	});

	const nestedVirtCheck = new QCheckBox('Enable Nested VT-x/AMD-V', draft.nestedVirt ?? false);
	nestedVirtCheck.setToolTip('Enables nested virtualization, with support for Intel VT-x and AMD-V.');
	nestedVirtCheck.toggled.connect((v) => {
		draft.nestedVirt = v;
	});

	cpuExtLayout.addWidget(paeNxCheck);
	cpuExtLayout.addWidget(nestedVirtCheck);
	cpuForm.addRow('Extended Features:', cpuExtWrap);

	tabs.addTab(cpuPane, 'Processor');

	// Acceleration tab
	const accelPane = new QWidget();
	const accelForm = new QFormLayout();
	accelPane.setLayout(accelForm);

	const accelBackendLabel = new QLabel('');
	accelForm.addRow('Emulation Backend:', accelBackendLabel);

	const paravirtCombo = new QComboBox();
	paravirtCombo.addItem('Hyper-V (TLFS + APIC Assist + Ref TSC)', 'hyperv');
	paravirtCombo.setCurrentData('hyperv');
	paravirtCombo.setEnabled(false);
	accelForm.addRow('Paravirtualization Interface:', paravirtCombo);

	const jitCheck = new QCheckBox(
		'Enable Hardware Virtualization / WASM32 JIT (Nested Paging)',
		true
	);
	jitCheck.setEnabled(false);
	accelForm.addRow('Hardware Virtualization:', jitCheck);

	const accelStatusLabel = new QLabel('');
	accelStatusLabel.element.className = 'vibebox-note';
	accelStatusLabel.setWordWrap(true);
	accelForm.addRow('Acceleration State:', accelStatusLabel);

	accelBackendLabel.setText('vibeDOS Native');
	accelStatusLabel.setText('Active: vibeDOS Native runtime');
	jitCheck.setChecked(true);

	tabs.addTab(accelPane, 'Acceleration');

	body.appendChild(tabs.element);
	return root;
}

function buildDisplayPage(draft: VmConfig): HTMLElement {
	const { root, body } = buildPageContainer('Display', 'vrdp_24px.png');
	const tabs = new QTabWidget();

	// Screen tab
	const screenPane = new QWidget();
	const form = new QFormLayout();
	screenPane.setLayout(form);

	const maxVram = VIBEDOS_MAX_VRAM_MB;
	const vramOptimalMax = 2048;
	const vramWarningMax = 4096;
	const initialVram = Math.max(2, Math.min(maxVram, draft.vramMb ?? draft.vgaMemoryMb ?? 8));
	draft.vgaMemoryMb = initialVram;
	draft.vramMb = initialVram;
	const vramControl = createColorScaleSliderRow({
		min: 2,
		max: maxVram,
		step: 1,
		value: initialVram,
		minLabel: '2 MB',
		maxLabel: `${maxVram} MB (8 GB)`,
		suffix: 'MB',
		toolTip: 'Controls the amount of video memory (VRAM) allocated to the virtual graphics adapter (sparse on-demand up to 8 GB).',
		segments: [
			{ from: 2, to: vramOptimalMax, tone: 'optimal' },
			{ from: vramOptimalMax, to: vramWarningMax, tone: 'warning' },
			{ from: vramWarningMax, to: maxVram, tone: 'error' },
		],
		onChange: (val) => {
			draft.vgaMemoryMb = val;
			draft.vramMb = val;
		},
	});
	const vramWrap = document.createElement('div');
	vramWrap.style.display = 'flex';
	vramWrap.style.flexDirection = 'column';
	vramWrap.style.gap = '4px';
	vramWrap.style.width = '100%';
	const vramNote = document.createElement('div');
	vramNote.className = 'vibebox-note';
	vramNote.textContent = `Sparse on-demand VRAM up to ${maxVram} MB (8 GB); memory allocates only when touched.`;
	vramWrap.append(vramControl.element, vramNote);
	form.addRow('Video Memory:', vramWrap);

	const monSpin = new QSpinBox(1, 1, 1);
	monSpin.setEnabled(false);
	monSpin.setFixedWidth(74);
	form.addRow('Monitor Count:', monSpin);

	const scaleRow = createRangeSpinRow(100, 200, 10, draft.scalePercent, '%', (val) => {
		draft.scalePercent = val;
	});
	form.addRow('Scale Factor:', scaleRow);

	const initialController: GraphicsControllerType =
		draft.graphicsController && GRAPHICS_CONTROLLERS.includes(draft.graphicsController)
			? draft.graphicsController
			: defaultGraphicsController(draft);
	draft.graphicsController = initialController;

	const initialEnable3d =
		is3dCapableController(initialController) &&
		(typeof draft.enable3d === 'boolean' ? draft.enable3d : defaultEnable3d(draft));
	draft.enable3d = initialEnable3d;

	const gfxCombo = new QComboBox();
	for (const ctrl of GRAPHICS_CONTROLLERS) {
		gfxCombo.addItem(ctrl, ctrl);
	}
	gfxCombo.setCurrentData(initialController);
	gfxCombo.setToolTip(
		'Selects the virtual graphics controller type exposed to the guest operating system.'
	);
	form.addRow('Graphics Controller:', gfxCombo);

	const accelWrap = new QWidget();
	const accelLayout = new QVBoxLayout();
	accelLayout.setSpacing(4);
	accelWrap.setLayout(accelLayout);

	const enable3dCheck = new QCheckBox('Enable 3D Acceleration', initialEnable3d);
	enable3dCheck.setEnabled(is3dCapableController(initialController));
	enable3dCheck.setToolTip(
		'When enabled, vibeDOS uses the hardware-accelerated WebGPU / WebGL2 OffscreenCanvas render worker. When disabled, it falls back to 2D Canvas rendering.'
	);

	const accelNote = document.createElement('div');
	accelNote.className = 'vibebox-note';
	const updateAccelNote = (): void => {
		const ctrl = draft.graphicsController ?? initialController;
		if (!is3dCapableController(ctrl)) {
			accelNote.textContent = '3D acceleration requires VBoxSVGA, VMSVGA, or VBoxVGA.';
		} else if (draft.enable3d) {
			accelNote.textContent = `Hardware-accelerated WebGPU / WebGL2 GPU render pipeline active (${ctrl}).`;
		} else {
			accelNote.textContent = `Running in 2D Canvas fallback mode (${ctrl}).`;
		}
	};
	updateAccelNote();

	enable3dCheck.toggled.connect((checked) => {
		draft.enable3d = is3dCapableController(draft.graphicsController ?? initialController) && checked;
		updateAccelNote();
	});

	gfxCombo.currentDataChanged.connect((val) => {
		const nextCtrl = val as GraphicsControllerType;
		draft.graphicsController = nextCtrl;
		const can3d = is3dCapableController(nextCtrl);
		enable3dCheck.setEnabled(can3d);
		if (!can3d) {
			enable3dCheck.setChecked(false);
			draft.enable3d = false;
		}
		updateAccelNote();
	});

	accelLayout.addWidget(enable3dCheck);
	accelLayout.addElement(accelNote);
	form.addRow('Acceleration:', accelWrap);

	tabs.addTab(screenPane, 'Screen');

	// Remote Display tab
	const rdpPane = new QWidget();
	const rdpLayout = new QVBoxLayout();
	rdpPane.setLayout(rdpLayout);
	const rdpCheck = new QCheckBox('Enable Server', false);
	rdpCheck.setEnabled(false);
	const rdpNote = new QLabel('Remote Display (VRDE) is not enabled in browser sessions.');
	rdpNote.element.className = 'vibebox-note';
	rdpLayout.addWidget(rdpCheck);
	rdpLayout.addWidget(rdpNote);
	tabs.addTab(rdpPane, 'Remote Display');

	// Recording tab
	const recPane = new QWidget();
	const recLayout = new QVBoxLayout();
	recPane.setLayout(recLayout);
	const recCheck = new QCheckBox('Enable Recording', false);
	recCheck.setEnabled(false);
	const recNote = new QLabel('Use View -> Take Screenshot in the runtime window to capture VM frames.');
	recNote.element.className = 'vibebox-note';
	recLayout.addWidget(recCheck);
	recLayout.addWidget(recNote);
	tabs.addTab(recPane, 'Recording');

	body.appendChild(tabs.element);
	return root;
}

function buildStoragePage(vmId: string, draft: VmConfig): HTMLElement {
	const { root, body } = buildPageContainer('Storage', 'hd_24px.png');
	const splitter = new QSplitter(Qt.Horizontal);
	splitter.element.style.flex = '1 1 auto';
	splitter.element.style.minHeight = '280px';

	type SlotKey = 'hda' | 'cdrom' | 'fda';
	let selectedSlot: SlotKey = 'hda';

	const treePanel = document.createElement('div');
	treePanel.className = 'vibebox-storage-tree';

	const attrGroup = new QGroupBox('Attributes');
	attrGroup.element.style.margin = '0';
	attrGroup.element.style.height = '100%';
	const attrBody = attrGroup.contentElement();
	attrBody.style.display = 'flex';
	attrBody.style.flexDirection = 'column';
	attrBody.style.gap = '8px';

	const presetCatalog = createDefaultVms();

	const slotMeta: Record<SlotKey, { title: string; iconFile: string }> = {
		hda: { title: 'IDE Primary Master (Hard Disk)', iconFile: 'hd_16px.png' },
		cdrom: { title: 'IDE Secondary Master (Optical)', iconFile: 'cd_16px.png' },
		fda: { title: 'Floppy Device 0', iconFile: 'fd_16px.png' },
	};

	const renderTree = (): void => {
		treePanel.replaceChildren();

		const addController = (title: string): void => {
			const h = document.createElement('div');
			h.className = 'vibebox-storage-ctrl';
			h.textContent = title;
			treePanel.appendChild(h);
		};

		const addSlotBtn = (key: SlotKey): void => {
			const slot = draft.storage[key];
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'vibebox-storage-slot';
			if (selectedSlot === key) btn.classList.add('vqt-selected');

			const ic = document.createElement('span');
			ic.className = 'vibebox-settings-cat-icon';
			ic.appendChild(vbIconEl(slotMeta[key].iconFile, 16));

			const lbl = document.createElement('span');
			lbl.className = 'vibebox-storage-slot-label';
			lbl.textContent = slot && slot.source !== 'none' ? slot.label : 'Empty';
			btn.title = `${slotMeta[key].title}: ${lbl.textContent}`;

			btn.append(ic, lbl);
			btn.addEventListener('click', () => {
				selectedSlot = key;
				renderTree();
				renderAttributes();
			});
			treePanel.appendChild(btn);
		};

		addController('Controller: IDE');
		addSlotBtn('hda');
		addSlotBtn('cdrom');
		addController('Controller: Floppy');
		addSlotBtn('fda');
	};

	const renderAttributes = (): void => {
		attrBody.replaceChildren();
		const slot = draft.storage[selectedSlot];

		const slotTitle = new QLabel(slotMeta[selectedSlot].title);
		slotTitle.element.style.fontWeight = '600';
		attrBody.appendChild(slotTitle.element);

		const form = new QFormLayout();
		const formHost = document.createElement('div');
		form.attachTo(formHost);

		const currentLabel = new QLabel(
			slot && slot.source !== 'none'
				? `${slot.label} (${slot.source}, ${formatBytes(slot.size)})`
				: 'Empty'
		);
		form.addRow('Current Medium:', currentLabel);

		if (slot && slot.source !== 'none') {
			const locationText =
				slot.source === 'remote'
					? slot.url || slot.label
					: slot.source === 'preset'
						? slot.url || `/scripts/v86/images/${slot.image || slot.label}`
						: `Browser session memory (${slot.uploadId ?? 'upload'})`;
			const modeText =
				slot.source === 'remote' && slot.url && /\.vext(\.br)?$/i.test(slot.url)
					? 'Streamed Catalog Extent (.vext)'
					: slot.useParts
						? `Streamed Partfiles (${formatBytes(slot.fixedChunkSize ?? 262144)} chunks)`
						: slot.async
							? 'HTTP Range Streamed'
							: 'Full Disk Image';
			const infoLabel = new QLabel(`${modeText} | ${locationText}`);
			infoLabel.element.className = 'vibebox-note';
			infoLabel.setWordWrap(true);
			form.addRow('Disk Information:', infoLabel);
		}

		// Preset image picker
		const presetCombo = new QComboBox();
		presetCombo.addItem('Select preset image...', '');
		const presetSlots: Array<{ id: string; label: string; slot: VmStorageSlot }> = [];
		for (const pvm of presetCatalog) {
			const pslot = pvm.storage[selectedSlot];
			if (pslot) {
				const id = `${pvm.id}:${selectedSlot}`;
				const cleanPresetName = cleanVmDisplayName(pvm.name);
				presetSlots.push({ id, label: `${cleanPresetName} (${pslot.label})`, slot: pslot });
				presetCombo.addItem(`${cleanPresetName} (${pslot.label})`, id);
			}
		}
		const applyPresetBtn = new QPushButton('Attach');
		applyPresetBtn.clicked.connect(() => {
			const chosen = presetSlots.find((item) => item.id === presetCombo.currentData());
			if (!chosen) return;
			draft.storage[selectedSlot] = { ...chosen.slot };
			renderTree();
			renderAttributes();
		});
		const presetRow = document.createElement('div');
		presetRow.className = 'vibebox-inline-row';
		presetRow.append(presetCombo.element, applyPresetBtn.element);
		form.addRow('Preset Image:', presetRow);

		// Remote URL input
		const remoteInput = new QLineEdit(slot?.source === 'remote' ? slot.url ?? '' : '');
		remoteInput.setPlaceholderText('https://... (.img, .iso, .vext.br)');
		const applyRemoteUrl = (): void => {
			const url = remoteInput.text().trim();
			if (!url) return;
			const parts = url.split('/');
			const label = parts[parts.length - 1] || url;
			const isSandboXp = /pixelsuft\.github\.io\/SandboXP\/xp_out\/xp\.img$/i.test(url);
			const isPartDir = /\/\.(img|iso|bin)$/i.test(url);
			const isVext = /\.vext(\.br)?$/i.test(url);
			draft.storage[selectedSlot] = {
				kind: selectedSlot,
				source: 'remote',
				label,
				url,
				...(isVext
					? { async: true }
					: isSandboXp
						? {
								size: 2684215296,
								async: true,
								fixedChunkSize: 134211,
								useParts: true,
								partfileFormat: 'start' as const,
							}
						: isPartDir
							? {
									async: true,
									fixedChunkSize: 262144,
									useParts: true,
									partfileFormat: 'range' as const,
								}
							: {}),
			};
			renderTree();
			renderAttributes();
		};
		const applyRemoteBtn = new QPushButton('Set URL');
		applyRemoteBtn.clicked.connect(applyRemoteUrl);
		remoteInput.element.addEventListener('keydown', (ev: KeyboardEvent) => {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				applyRemoteUrl();
			}
		});
		const remoteRow = document.createElement('div');
		remoteRow.className = 'vibebox-inline-row';
		remoteRow.append(remoteInput.element, applyRemoteBtn.element);
		form.addRow('Remote URL:', remoteRow);

		// Local File Upload
		const fileInput = document.createElement('input');
		fileInput.type = 'file';
		fileInput.accept = '.img,.iso,.bin,.ima,.dsk,.raw';
		fileInput.style.display = 'none';
		fileInput.addEventListener('change', () => {
			const file = fileInput.files?.[0];
			if (!file) return;
			void (async () => {
				try {
					const buffer = await file.arrayBuffer();
					const uploadId = `upload-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
					vibeBoxStore.uploadedFiles.set(uploadId, { name: file.name, buffer });
					draft.storage[selectedSlot] = {
						kind: selectedSlot,
						source: 'upload',
						label: file.name,
						size: buffer.byteLength,
						uploadId,
					};
					renderTree();
					renderAttributes();
				} catch (error) {
					console.error('Failed to read uploaded disk image:', error);
				}
			})();
		});

		const uploadBtn = new QPushButton('Choose Disk File...');
		uploadBtn.clicked.connect(() => fileInput.click());

		const ejectBtn = new QPushButton('Eject');
		ejectBtn.setEnabled(Boolean(slot && slot.source !== 'none'));
		ejectBtn.clicked.connect(() => {
			delete draft.storage[selectedSlot];
			renderTree();
			renderAttributes();
		});

		const actionRow = document.createElement('div');
		actionRow.className = 'vibebox-inline-row';
		actionRow.append(uploadBtn.element, ejectBtn.element, fileInput);
		form.addRow('Local Media:', actionRow);

		attrBody.appendChild(formHost);

		const hintText = runningSessions.has(vmId)
			? 'Optical drive changes apply immediately on OK; hard disk and floppy changes apply on next boot.'
			: 'Uploaded images are stored in memory for this browser session.';
		const hint = new QLabel(hintText);
		hint.element.className = 'vibebox-note';
		hint.setWordWrap(true);
		attrBody.appendChild(hint.element);
	};

	renderTree();
	renderAttributes();

	splitter.addWidget(treePanel, 215);
	splitter.addWidget(attrGroup);
	body.appendChild(splitter.element);
	return root;
}

function buildAudioPage(draft: VmConfig): HTMLElement {
	const { root, body } = buildPageContainer('Audio', 'sound_24px.png');
	const group = new QGroupBox('Audio');
	const layout = new QVBoxLayout();
	layout.setSpacing(8);
	group.setLayout(layout);

	const enableCheck = new QCheckBox('Enable Audio', draft.audioEnabled);
	const formHost = document.createElement('div');
	const form = new QFormLayout();
	form.attachTo(formHost);

	const driverCombo = new QComboBox();
	driverCombo.addItem('Web Audio API', 'webaudio');
	driverCombo.setEnabled(false);
	form.addRow('Host Audio Driver:', driverCombo);

	const ctrlCombo = new QComboBox();
	ctrlCombo.addItem('SoundBlaster 16', 'sb16');
	ctrlCombo.addItem('PC Speaker', 'pcspkr');
	ctrlCombo.setCurrentData(draft.audioController);
	ctrlCombo.setEnabled(draft.audioEnabled);
	ctrlCombo.currentDataChanged.connect((val) => {
		if (val === 'sb16' || val === 'pcspkr') draft.audioController = val;
	});
	form.addRow('Audio Controller:', ctrlCombo);

	const outputCheck = new QCheckBox('Enable Audio Output', draft.audioEnabled);
	outputCheck.setEnabled(draft.audioEnabled);
	outputCheck.toggled.connect((checked) => {
		draft.audioEnabled = checked;
		enableCheck.setChecked(checked);
		ctrlCombo.setEnabled(checked);
	});
	form.addRow('Extended Features:', outputCheck);

	enableCheck.toggled.connect((checked) => {
		draft.audioEnabled = checked;
		ctrlCombo.setEnabled(checked);
		outputCheck.setEnabled(checked);
		outputCheck.setChecked(checked);
	});

	layout.addWidget(enableCheck);
	layout.addElement(formHost);

	body.appendChild(group.element);
	return root;
}

function buildPortForwardEditor(rules: PortForwardRule[]): HTMLElement {
	const wrap = document.createElement('div');
	wrap.style.display = 'flex';
	wrap.style.flexDirection = 'column';
	wrap.style.gap = '6px';
	wrap.style.marginTop = '6px';

	const headerRow = document.createElement('div');
	headerRow.className = 'vibebox-inline-row';
	headerRow.style.justifyContent = 'space-between';

	const title = new QLabel('Port Forwarding Rules');
	title.element.style.fontWeight = '600';

	const addBtn = new QPushButton('Add Rule');
	headerRow.append(title.element, addBtn.element);

	const tableWrap = document.createElement('div');
	tableWrap.className = 'vibebox-table-wrap';

	const table = document.createElement('table');
	table.className = 'vqt-table';
	table.innerHTML =
		'<thead><tr><th>Name</th><th>Protocol</th><th>Host IP</th><th>Host Port</th><th>Guest IP</th><th>Guest Port</th><th></th></tr></thead>';
	const tbody = document.createElement('tbody');
	table.appendChild(tbody);
	tableWrap.appendChild(table);

	const renderRules = (): void => {
		tbody.replaceChildren();
		if (rules.length === 0) {
			const emptyRow = document.createElement('tr');
			const td = document.createElement('td');
			td.colSpan = 7;
			td.className = 'vibebox-note';
			td.textContent = 'No port forwarding rules configured.';
			emptyRow.appendChild(td);
			tbody.appendChild(emptyRow);
			return;
		}
		rules.forEach((rule, index) => {
			const tr = document.createElement('tr');

			const makeInput = (value: string, type: 'text' | 'number', onInput: (v: string) => void): HTMLTableCellElement => {
				const td = document.createElement('td');
				const inp = document.createElement('input');
				inp.type = type;
				inp.className = 'vibebox-table-input';
				inp.value = value;
				inp.addEventListener('input', () => onInput(inp.value));
				td.appendChild(inp);
				return td;
			};

			tr.appendChild(
				makeInput(rule.name, 'text', (v) => {
					rule.name = v;
				})
			);

			const protoTd = document.createElement('td');
			const protoSel = document.createElement('select');
			protoSel.className = 'vibebox-table-input';
			for (const p of ['tcp', 'udp'] as const) {
				const opt = document.createElement('option');
				opt.value = p;
				opt.textContent = p.toUpperCase();
				protoSel.appendChild(opt);
			}
			protoSel.value = rule.protocol;
			protoSel.addEventListener('change', () => {
				rule.protocol = protoSel.value === 'udp' ? 'udp' : 'tcp';
			});
			protoTd.appendChild(protoSel);
			tr.appendChild(protoTd);

			tr.appendChild(
				makeInput(rule.hostIp, 'text', (v) => {
					rule.hostIp = v;
				})
			);
			tr.appendChild(
				makeInput(String(rule.hostPort), 'number', (v) => {
					rule.hostPort = Math.max(1, Math.min(65535, Number(v) || 0));
				})
			);
			tr.appendChild(
				makeInput(rule.guestIp, 'text', (v) => {
					rule.guestIp = v;
				})
			);
			tr.appendChild(
				makeInput(String(rule.guestPort), 'number', (v) => {
					rule.guestPort = Math.max(1, Math.min(65535, Number(v) || 0));
				})
			);

			const delTd = document.createElement('td');
			const delBtn = new QPushButton('Remove');
			delBtn.clicked.connect(() => {
				rules.splice(index, 1);
				renderRules();
			});
			delTd.appendChild(delBtn.element);
			tr.appendChild(delTd);

			tbody.appendChild(tr);
		});
	};

	addBtn.clicked.connect(() => {
		rules.push({
			id: `pf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
			name: `Rule ${rules.length + 1}`,
			protocol: 'tcp',
			hostIp: '127.0.0.1',
			hostPort: 8080 + rules.length,
			guestIp: '',
			guestPort: 80,
		});
		renderRules();
	});

	renderRules();
	wrap.append(headerRow, tableWrap);
	return wrap;
}

function buildAdapterTab(vmId: string, adapter: VmNetworkAdapter): HTMLElement {
	const pane = new QWidget();
	const layout = new QVBoxLayout();
	layout.setSpacing(8);
	pane.setLayout(layout);

	const enableCheck = new QCheckBox('Enable Network Adapter', adapter.enabled);
	layout.addWidget(enableCheck);

	const formHost = document.createElement('div');
	const form = new QFormLayout();
	form.attachTo(formHost);

	const attachCombo = new QComboBox();
	for (const opt of ATTACHMENT_OPTIONS) attachCombo.addItem(opt.label, opt.value);
	attachCombo.setCurrentData(adapter.attachment);
	form.addRow('Attached to:', attachCombo);

	const nameHost = document.createElement('div');
	nameHost.className = 'vibebox-inline-row';

	const netSelect = new QComboBox();
	const netInput = new QLineEdit(adapter.networkName);
	const datalistId = `vibebox-intnet-list-${vmId}-${adapter.index}`;
	const datalist = document.createElement('datalist');
	datalist.id = datalistId;
	(netInput.element as HTMLInputElement).setAttribute('list', datalistId);

	const populateNetworks = (): void => {
		const allNets = vibeBoxStore.getNetworks();
		netSelect.clear();
		const natNets = allNets.filter((n) => n.kind === 'wisp-nat-network');
		for (const net of natNets) netSelect.addItem(net.name, net.name);
		if (adapter.networkName && !natNets.some((n) => n.name === adapter.networkName)) {
			netSelect.addItem(adapter.networkName, adapter.networkName);
		}
		if (adapter.networkName) netSelect.setCurrentData(adapter.networkName);
		else if (natNets.length > 0) {
			adapter.networkName = natNets[0].name;
			netSelect.setCurrentData(adapter.networkName);
		}

		datalist.replaceChildren();
		for (const net of allNets.filter((n) => n.kind === 'internal')) {
			const opt = document.createElement('option');
			opt.value = net.name;
			datalist.appendChild(opt);
		}
	};
	populateNetworks();

	netSelect.currentDataChanged.connect((val) => {
		adapter.networkName = val;
	});
	netInput.textChanged.connect((val) => {
		adapter.networkName = val;
	});

	nameHost.append(netSelect.element, netInput.element, datalist);
	form.addRow('Name:', nameHost);

	const relayInput = new QLineEdit(adapter.relayUrl || DEFAULT_WISP_RELAY);
	relayInput.setPlaceholderText(DEFAULT_WISP_RELAY);
	relayInput.textChanged.connect((val) => {
		adapter.relayUrl = val;
	});
	form.addRow('Wisp Relay URL:', relayInput);

	layout.addElement(formHost);

	const advDetails = document.createElement('details');
	advDetails.className = 'vibebox-details-box';
	const advSummary = document.createElement('summary');
	advSummary.textContent = 'Advanced';
	advDetails.appendChild(advSummary);

	const advFormHost = document.createElement('div');
	advFormHost.style.marginTop = '8px';
	const advForm = new QFormLayout();
	advForm.attachTo(advFormHost);

	const typeCombo = new QComboBox();
	for (const opt of ADAPTER_TYPE_OPTIONS) typeCombo.addItem(opt.label, opt.value);
	typeCombo.setCurrentData(adapter.type);
	typeCombo.currentDataChanged.connect((val) => {
		adapter.type = val as NetworkAdapterType;
	});
	advForm.addRow('Adapter Type:', typeCombo);

	const macRow = document.createElement('div');
	macRow.className = 'vibebox-inline-row';
	const macInput = new QLineEdit(adapter.mac);
	macInput.textChanged.connect((val) => {
		adapter.mac = val;
	});
	const regenBtn = new QPushButton('Regenerate');
	regenBtn.clicked.connect(() => {
		const nextMac = generateMac();
		adapter.mac = nextMac;
		macInput.setText(nextMac);
	});
	macRow.append(macInput.element, regenBtn.element);
	advForm.addRow('MAC Address:', macRow);

	const cableCheck = new QCheckBox('Cable Connected', adapter.cableConnected);
	cableCheck.toggled.connect((checked) => {
		adapter.cableConnected = checked;
	});
	advForm.addRow('Link Status:', cableCheck);

	advDetails.appendChild(advFormHost);
	advDetails.appendChild(buildPortForwardEditor(adapter.portForwarding));
	layout.addElement(advDetails);

	const syncState = (): void => {
		const en = adapter.enabled;
		const att = adapter.attachment;
		attachCombo.setEnabled(en);
		typeCombo.setEnabled(en);
		macInput.setEnabled(en);
		regenBtn.setEnabled(en);
		cableCheck.setEnabled(en);

		const isNatNet = att === 'wisp-nat-network';
		const isInternal = att === 'internal';
		netSelect.setVisible(isNatNet);
		netSelect.setEnabled(en && isNatNet);
		netInput.setVisible(!isNatNet);
		netInput.setEnabled(en && isInternal);
		if (isInternal && !adapter.networkName) {
			adapter.networkName = 'intnet';
			netInput.setText(adapter.networkName);
		}
		if (isNatNet && !adapter.networkName) {
			const firstNat = vibeBoxStore.getNetworks().find((n) => n.kind === 'wisp-nat-network');
			if (firstNat) {
				adapter.networkName = firstNat.name;
				netSelect.setCurrentData(firstNat.name);
			}
		}

		const usesRelay = att === 'wisp-nat' || att === 'wisp-nat-network';
		relayInput.setEnabled(en && usesRelay);
	};

	enableCheck.toggled.connect((checked) => {
		adapter.enabled = checked;
		syncState();
	});

	attachCombo.currentDataChanged.connect((val) => {
		adapter.attachment = val as NetworkAttachment;
		syncState();
	});

	syncState();
	return pane.element;
}

function buildNetworkPage(vmId: string, draft: VmConfig): HTMLElement {
	const { root, body } = buildPageContainer('Network', 'nw_24px.png');
	const tabs = new QTabWidget();

	for (let i = 0; i < 4; i++) {
		const adapter = draft.adapters[i];
		if (!adapter) continue;
		tabs.addTab(buildAdapterTab(vmId, adapter), `Adapter ${i + 1}`);
	}

	body.appendChild(tabs.element);
	return root;
}

function buildSerialPage(draft: VmConfig): HTMLElement {
	const { root, body } = buildPageContainer('Serial Ports', 'serial_port_24px.png');
	const tabs = new QTabWidget();

	const portSpecs = [
		{ port: 1, com: 'COM1', irq: '4', io: '0x3F8' },
		{ port: 2, com: 'COM2', irq: '3', io: '0x2F8' },
		{ port: 3, com: 'COM3', irq: '4', io: '0x3E8' },
		{ port: 4, com: 'COM4', irq: '3', io: '0x2E8' },
	];

	for (const spec of portSpecs) {
		let entry = draft.serialPorts.find((p) => p.port === spec.port);
		if (!entry) {
			entry = { port: spec.port, enabled: false };
			draft.serialPorts.push(entry);
		}
		const target = entry;

		const pane = new QWidget();
		const layout = new QVBoxLayout();
		layout.setSpacing(8);
		pane.setLayout(layout);

		const chk = new QCheckBox('Enable Serial Port', target.enabled);
		const formHost = document.createElement('div');
		const form = new QFormLayout();
		form.attachTo(formHost);

		const comCombo = new QComboBox();
		comCombo.addItem(`${spec.com} (IRQ ${spec.irq}, I/O ${spec.io})`, spec.com);
		comCombo.setEnabled(false);
		form.addRow('Port Number:', comCombo);

		const modeCombo = new QComboBox();
		modeCombo.addItem('Raw UART Console (vibeBox)', 'console');
		modeCombo.setEnabled(target.enabled);
		form.addRow('Port Mode:', modeCombo);

		chk.toggled.connect((checked) => {
			target.enabled = checked;
			modeCombo.setEnabled(checked);
		});

		const note = new QLabel('Enabled UART ports emit guest serial output to the runtime serial console.');
		note.element.className = 'vibebox-note';

		layout.addWidget(chk);
		layout.addElement(formHost);
		layout.addWidget(note);
		tabs.addTab(pane, `Port ${spec.port}`);
	}

	body.appendChild(tabs.element);
	return root;
}

function buildUsbPage(draft: VmConfig): HTMLElement {
	const { root, body } = buildPageContainer('USB', 'usb_24px.png');
	const group = new QGroupBox('USB Controller');
	const layout = new QVBoxLayout();
	layout.setSpacing(6);
	group.setLayout(layout);

	const usbCheck = new QCheckBox('Enable USB Controller', draft.usbEnabled);
	usbCheck.toggled.connect((checked) => {
		draft.usbEnabled = checked;
	});
	layout.addWidget(usbCheck);

	const note = new QLabel('USB passthrough is emulated at the controller metadata level in browser sessions.');
	note.element.className = 'vibebox-note';
	layout.addWidget(note);

	body.appendChild(group.element);
	return root;
}

function buildSharedFoldersPage(draft: VmConfig): HTMLElement {
	const { root, body } = buildPageContainer('Shared Folders', 'sf_24px.png');

	const tableWrap = document.createElement('div');
	tableWrap.className = 'vibebox-table-wrap';
	tableWrap.style.maxHeight = '210px';

	const table = document.createElement('table');
	table.className = 'vqt-table';
	table.innerHTML = '<thead><tr><th>Name</th><th>Path</th><th>Access</th><th></th></tr></thead>';
	const tbody = document.createElement('tbody');
	table.appendChild(tbody);
	tableWrap.appendChild(table);

	const renderFolders = (): void => {
		tbody.replaceChildren();
		if (draft.sharedFolders.length === 0) {
			const tr = document.createElement('tr');
			const td = document.createElement('td');
			td.colSpan = 4;
			td.className = 'vibebox-note';
			td.textContent = 'No machine folders configured.';
			tr.appendChild(td);
			tbody.appendChild(tr);
			return;
		}
		draft.sharedFolders.forEach((folder, idx) => {
			const tr = document.createElement('tr');
			const tdName = document.createElement('td');
			tdName.textContent = folder.name;
			const tdPath = document.createElement('td');
			tdPath.textContent = folder.path;
			const tdAccess = document.createElement('td');
			tdAccess.textContent = folder.readOnly ? 'Read-only' : 'Full';
			const tdAct = document.createElement('td');
			const rmBtn = new QPushButton('Remove');
			rmBtn.clicked.connect(() => {
				draft.sharedFolders.splice(idx, 1);
				renderFolders();
			});
			tdAct.appendChild(rmBtn.element);
			tr.append(tdName, tdPath, tdAccess, tdAct);
			tbody.appendChild(tr);
		});
	};

	const addGroup = new QGroupBox('Add Share');
	const addForm = new QFormLayout();
	addGroup.setLayout(addForm);

	const nameInput = new QLineEdit();
	nameInput.setPlaceholderText('shared');
	const pathInput = new QLineEdit();
	pathInput.setPlaceholderText('/mnt/shared');
	const roCheck = new QCheckBox('Read-only', false);

	const addBtn = new QPushButton('Add Folder');
	addBtn.clicked.connect(() => {
		const name = nameInput.text().trim();
		const path = pathInput.text().trim();
		if (!name || !path) return;
		draft.sharedFolders.push({ name, path, readOnly: roCheck.isChecked() });
		nameInput.setText('');
		pathInput.setText('');
		roCheck.setChecked(false);
		renderFolders();
	});

	addForm.addRow('Folder Name:', nameInput);
	addForm.addRow('Folder Path:', pathInput);
	addForm.addRow('Permissions:', roCheck);
	addForm.addRow('', addBtn);

	renderFolders();
	body.append(tableWrap, addGroup.element);
	return root;
}

function buildUserInterfacePage(draft: VmConfig): HTMLElement {
	const { root, body } = buildPageContainer('User Interface', 'interface_24px.png');
	const group = new QGroupBox('Runtime Window');
	const layout = new QVBoxLayout();
	layout.setSpacing(6);
	group.setLayout(layout);

	const menubarCheck = new QCheckBox('Show Menu Bar', draft.showMenubar);
	menubarCheck.toggled.connect((checked) => {
		draft.showMenubar = checked;
	});
	const statusbarCheck = new QCheckBox('Show Status Bar', draft.showStatusbar);
	statusbarCheck.toggled.connect((checked) => {
		draft.showStatusbar = checked;
	});

	const formHost = document.createElement('div');
	const form = new QFormLayout();
	form.attachTo(formHost);

	const hostKeyCombo = new QComboBox();
	hostKeyCombo.addItem('Right Ctrl', 'ControlRight');
	hostKeyCombo.addItem('Right Alt', 'AltRight');
	hostKeyCombo.setCurrentData(draft.hostKey);
	hostKeyCombo.currentDataChanged.connect((val) => {
		if (val === 'ControlRight' || val === 'AltRight') draft.hostKey = val;
	});
	form.addRow('Host Key Combination:', hostKeyCombo);

	layout.addWidget(menubarCheck);
	layout.addWidget(statusbarCheck);
	layout.addElement(formHost);

	body.appendChild(group.element);
	return root;
}

export function openVmSettings(
	api: DesktopAPI,
	vmId: string,
	initialCategory?: string,
	parentWindow?: DesktopWindow
): void {
	const existing = vibeBoxStore.getVm(vmId);
	if (!existing) return;

	const draft = existing;
	const initialCdromKey = JSON.stringify(draft.storage.cdrom ?? null);
	const normalizedInitial = initialCategory
		? CATEGORY_ALIASES[initialCategory.toLowerCase()] ?? initialCategory.toLowerCase()
		: 'general';
	let activeIndex = Math.max(
		0,
		CATEGORIES.findIndex((cat) => cat.id === normalizedInitial)
	);

	const win = api.openWindow({
		title: `${cleanVmDisplayName(draft.name)} - Settings`,
		icon: VBOX_WINDOW_ICON,
		width: 660,
		height: 480,
		minWidth: 500,
		minHeight: 360,
		resizable: true,
		position: 'center',
		render: (w) => {
			const root = document.createElement('div');
			root.className = 'vibebox-settings';

			const bodyFrame = document.createElement('div');
			bodyFrame.className = 'vibebox-settings-body-frame';

			const sidebar = document.createElement('div');
			sidebar.className = 'vibebox-settings-sidebar';

			const stack = new QStackedWidget();
			const pages: HTMLElement[] = [
				buildGeneralPage(draft, (name) => {
					w.setTitle(`${cleanVmDisplayName(name.trim()) || 'VM'} - Settings`);
				}),
				buildSystemPage(draft),
				buildDisplayPage(draft),
				buildStoragePage(vmId, draft),
				buildAudioPage(draft),
				buildNetworkPage(vmId, draft),
				buildSerialPage(draft),
				buildUsbPage(draft),
				buildSharedFoldersPage(draft),
				buildUserInterfacePage(draft),
			];
			for (const page of pages) stack.addWidget(page);

			const catButtons: HTMLButtonElement[] = [];
			const selectCategory = (idx: number): void => {
				activeIndex = idx;
				stack.setCurrentIndex(idx);
				pages.forEach((page, i) => {
					const active = i === idx;
					page.hidden = !active;
					page.style.display = active ? 'flex' : 'none';
				});
				catButtons.forEach((btn, i) => btn.classList.toggle('vqt-selected', i === idx));
			};

			CATEGORIES.forEach((cat, idx) => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'vibebox-settings-cat';
				const ic = document.createElement('span');
				ic.className = 'vibebox-settings-cat-icon';
				ic.appendChild(vbIconEl(cat.iconFile, 24));
				const lbl = document.createElement('span');
				lbl.textContent = cat.label;
				btn.append(ic, lbl);
				btn.addEventListener('click', () => selectCategory(idx));
				catButtons.push(btn);
				sidebar.appendChild(btn);
			});

			selectCategory(activeIndex);

			bodyFrame.append(sidebar, stack.element);

			// Footer with OK / Cancel
			const footer = document.createElement('div');
			footer.className = 'vqt-dialog-footer';
			const footerLayout = new QHBoxLayout();
			footerLayout.setSpacing(8);
			footerLayout.addStretch();

			const okBtn = new QPushButton('OK');
			okBtn.setDefault(true);
			okBtn.clicked.connect(() => {
				if (!draft.name.trim()) draft.name = 'Unnamed VM';
				vibeBoxStore.upsertVm(draft);
				const liveSession = runningSessions.get(vmId);
				if (liveSession) {
					const primary = draft.adapters[0];
					if (primary) {
						liveSession.setCableConnected(primary.enabled && primary.cableConnected);
					}
					liveSession.setAudioMuted(!draft.audioEnabled);
					const nextCdromKey = JSON.stringify(draft.storage.cdrom ?? null);
					if (nextCdromKey !== initialCdromKey) {
						void liveSession.attachSecondaryDisk?.(draft.storage.cdrom ?? null);
					}
				}
				w.close();
			});

			const cancelBtn = new QPushButton('Cancel');
			cancelBtn.clicked.connect(() => w.close());

			footerLayout.addWidget(okBtn);
			footerLayout.addWidget(cancelBtn);
			footerLayout.attachTo(footer);

			root.append(bodyFrame, footer);
			w.content.replaceChildren(root);
			const unbindEscape = bindDialogEscape(w);
			return () => {
				unbindEscape();
			};
		},
	});

	if (parentWindow) win.setTransientFor(parentWindow);
	win.setModal(true);
}
