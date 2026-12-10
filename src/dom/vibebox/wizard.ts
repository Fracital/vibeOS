// vibeBox New Virtual Machine wizard modal dialog built on vqt with real VirtualBox icons.
import type { DesktopAPI, DesktopWindow } from '../types';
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
	createDefaultAdapters,
	createDefaultSerialPorts,
	createDefaultVms,
	vibeBoxStore,
	type NetworkAttachment,
	type VmConfig,
	type VmEngine,
	type VmOsFamily,
	type VmState,
	type VmStorageSlot,
} from './model';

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

export function vbOsIconFile(osFamily: VmOsFamily): string {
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

const OS_FAMILIES: Array<{ value: VmOsFamily; label: string; defaultOsLabel: string; defaultRam: number }> = [
	{ value: 'dos', label: 'DOS', defaultOsLabel: 'DOS (32-bit)', defaultRam: 32 },
	{ value: 'win31', label: 'Windows 1.x / 3.1', defaultOsLabel: 'Windows 3.1', defaultRam: 32 },
	{ value: 'win95', label: 'Windows 95', defaultOsLabel: 'Windows 95', defaultRam: 64 },
	{ value: 'win98', label: 'Windows 98', defaultOsLabel: 'Windows 98', defaultRam: 128 },
	{ value: 'win2k', label: 'Windows 2000', defaultOsLabel: 'Windows 2000', defaultRam: 256 },
	{ value: 'linux', label: 'Linux', defaultOsLabel: 'Linux (32-bit)', defaultRam: 64 },
	{ value: 'archlinux', label: 'Arch Linux', defaultOsLabel: 'Arch Linux (32-bit)', defaultRam: 512 },
	{ value: 'debian', label: 'Debian', defaultOsLabel: 'Debian (32-bit)', defaultRam: 256 },
	{ value: 'freebsd', label: 'BSD / Unix', defaultOsLabel: 'FreeBSD (32-bit)', defaultRam: 256 },
	{ value: 'kolibri', label: 'KolibriOS', defaultOsLabel: 'KolibriOS', defaultRam: 64 },
	{ value: 'other', label: 'Other', defaultOsLabel: 'Other / Unknown', defaultRam: 64 },
];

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
	const presets = createDefaultVms();

	const win = api.openWindow({
		title: 'Create Virtual Machine',
		icon: 'apps/24/bash.png',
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

			const engineCombo = new QComboBox();
			engineCombo.addItem('v86 (x86-32 WASM JIT)', 'v86');
			engineCombo.addItem('vibeDOS (Native x86 16/32-bit)', 'vibedos');
			engineCombo.addItem('DosWasmX (DOSBox-X WASM)', 'doswasmx');
			engineCombo.addItem('unkernel (Linux 7.x SMP)', 'unkernel');
			engineCombo.setCurrentData('v86');
			idForm.addRow('Engine:', engineCombo);

			// Memory slider + spinbox
			const memRow = document.createElement('div');
			memRow.className = 'vibebox-wizard-row';
			const memSlider = document.createElement('input');
			memSlider.type = 'range';
			memSlider.min = '16';
			memSlider.max = '512';
			memSlider.step = '8';
			memSlider.value = '64';
			const memSpin = new QSpinBox(16, 512, 64);
			memSpin.setFixedWidth(74);
			const memUnit = new QLabel('MB');
			const setMemory = (mb: number): void => {
				const clamped = Math.max(16, Math.min(512, Math.round(mb)));
				memSlider.value = String(clamped);
				memSpin.setValue(clamped);
			};
			memSlider.addEventListener('input', () => setMemory(Number(memSlider.value)));
			memSpin.valueChanged.connect((v) => setMemory(v));
			memRow.append(memSlider, memSpin.element, memUnit.element);
			idForm.addRow('Base Memory:', memRow);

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
					bannerIcon.src = vbIconUrl(vbOsIconFile(selectedPreset.osFamily));
					osLabelInput.setText(cleanVmDisplayName(selectedPreset.osLabel));
					osLabelEdited = false;
					engineCombo.setCurrentData(selectedPreset.engine ?? 'v86');
					setMemory(selectedPreset.memoryMb);
				}
			});
			mediaForm.addRow('Preset Template:', presetCombo);

			// Optional ISO / Floppy upload
			const uploadRow = document.createElement('div');
			uploadRow.className = 'vibebox-wizard-row';
			const fileInput = document.createElement('input');
			fileInput.type = 'file';
			fileInput.accept = '.img,.iso,.bin,.ima';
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
				const osFamily = familyCombo.currentData() as VmOsFamily;
				const osLabel = osLabelInput.text().trim() || osFamily;
				const engine = engineCombo.currentData() as VmEngine;
				const memoryMb = Math.max(16, Math.min(512, Math.round(memSpin.value())));
				const netMode = netCombo.currentData() as NetworkAttachment;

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

				const storage: VmConfig['storage'] = selectedPreset
					? {
							...(selectedPreset.storage.fda ? { fda: { ...selectedPreset.storage.fda } } : {}),
							...(selectedPreset.storage.hda ? { hda: { ...selectedPreset.storage.hda } } : {}),
							...(selectedPreset.storage.cdrom ? { cdrom: { ...selectedPreset.storage.cdrom } } : {}),
						}
					: {};
				if (uploadedSlot) {
					storage[uploadedSlot.kind] = { ...uploadedSlot };
				}

				const bootOrder: ('fda' | 'cdrom' | 'hda')[] = uploadedSlot
					? uploadedSlot.kind === 'cdrom'
						? ['cdrom', 'hda', 'fda']
						: uploadedSlot.kind === 'hda'
							? ['hda', 'cdrom', 'fda']
							: ['fda', 'cdrom', 'hda']
					: selectedPreset
						? [...selectedPreset.bootOrder]
						: ['cdrom', 'hda', 'fda'];

				const newVm: VmConfig = {
					id,
					name: vmName,
					group: selectedPreset?.group ?? 'Linux',
					osFamily,
					osLabel,
					engine,
					description: selectedPreset
						? `Created from ${selectedPreset.name} template.`
						: `Custom ${osLabel} virtual machine.`,
					memoryMb,
					vgaMemoryMb: 8,
					vramMb: 8,
					graphicsController: engine === 'vibedos' ? 'VBoxSVGA' : engine === 'unkernel' ? 'VMSVGA' : 'VBoxVGA',
					enable3d: engine === 'vibedos' || engine === 'unkernel',
					bootOrder,
					acpi: osFamily === 'win98' || osFamily === 'win2k' || osFamily === 'linux',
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
					...(selectedPreset?.stateImageUrl && !uploadedSlot ? { stateImageUrl: selectedPreset.stateImageUrl } : {}),
				};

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
		},
	});

	if (parentWindow) win.setTransientFor(parentWindow);
	win.setModal(true);
}
