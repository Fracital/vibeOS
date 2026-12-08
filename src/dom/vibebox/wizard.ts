// vibeBox New Virtual Machine wizard modal dialog built on vqt.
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
	vboxIcon,
	vibeBoxStore,
	type NetworkAttachment,
	type VmConfig,
	type VmOsFamily,
	type VmStorageSlot,
} from './model';

const WIZARD_STYLE_ID = 'vibebox-wizard-styles';

function ensureWizardStyles(): void {
	if (document.getElementById(WIZARD_STYLE_ID)) return;
	const style = document.createElement('style');
	style.id = WIZARD_STYLE_ID;
	style.textContent = `
.vibebox-wizard-root {
	display: flex;
	flex-direction: column;
	width: 100%;
	height: 100%;
	background: var(--gtk-bg, #f6f5f4);
	color: var(--gtk-fg, #2e3436);
	overflow: hidden;
}
.vibebox-wizard-banner {
	display: flex;
	align-items: center;
	gap: 12px;
	padding: 10px 14px;
	background: var(--gtk-base, #ffffff);
	border-bottom: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.28));
	flex-shrink: 0;
}
.vibebox-wizard-title {
	font-size: 14px;
	font-weight: 600;
}
.vibebox-wizard-sub {
	font-size: 11px;
	opacity: 0.78;
}
.vibebox-wizard-body {
	flex: 1 1 auto;
	min-height: 0;
	overflow-y: auto;
	padding: 10px 14px;
	display: flex;
	flex-direction: column;
	gap: 8px;
}
.vibebox-wizard-row {
	display: flex;
	align-items: center;
	gap: 8px;
}
.vibebox-wizard-row input[type="range"] {
	flex: 1 1 auto;
	min-width: 80px;
}
.vibebox-wizard-media-name {
	font-size: 11px;
	opacity: 0.8;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	flex: 1 1 auto;
}
`;
	document.head.appendChild(style);
}

const OS_FAMILIES: Array<{ value: VmOsFamily; label: string; defaultOsLabel: string; defaultRam: number }> = [
	{ value: 'dos', label: 'DOS', defaultOsLabel: 'DOS (32-bit)', defaultRam: 32 },
	{ value: 'win31', label: 'Windows 1.x / 3.1', defaultOsLabel: 'Windows 3.1', defaultRam: 32 },
	{ value: 'win95', label: 'Windows 95', defaultOsLabel: 'Windows 95', defaultRam: 64 },
	{ value: 'win98', label: 'Windows 98', defaultOsLabel: 'Windows 98', defaultRam: 128 },
	{ value: 'win2k', label: 'Windows 2000', defaultOsLabel: 'Windows 2000', defaultRam: 256 },
	{ value: 'linux', label: 'Linux', defaultOsLabel: 'Linux (32-bit)', defaultRam: 64 },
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
	ensureWizardStyles();
	const presets = createDefaultVms();

	const win = api.openWindow({
		title: 'Create Virtual Machine',
		icon: 'apps/24/bash.png',
		width: 560,
		height: 440,
		minWidth: 480,
		minHeight: 380,
		resizable: true,
		position: 'center',
		render: (w) => {
			const root = document.createElement('div');
			root.className = 'vibebox-wizard-root';

			// Header banner
			const banner = document.createElement('div');
			banner.className = 'vibebox-wizard-banner';
			const bannerIcon = document.createElement('span');
			bannerIcon.style.display = 'inline-flex';
			bannerIcon.innerHTML = vboxIcon('new', 32);
			const bannerText = document.createElement('div');
			const titleEl = document.createElement('div');
			titleEl.className = 'vibebox-wizard-title';
			titleEl.textContent = 'Name, Operating System, and Hardware';
			const subEl = document.createElement('div');
			subEl.className = 'vibebox-wizard-sub';
			subEl.textContent = 'Configure a new x86 virtual machine for vibeBox.';
			bannerText.append(titleEl, subEl);
			banner.append(bannerIcon, bannerText);

			const body = document.createElement('div');
			body.className = 'vibebox-wizard-body';

			// State
			let osLabelEdited = false;
			let uploadedSlot: VmStorageSlot | null = null;
			let selectedPreset: VmConfig | null = null;

			// Identity group
			const idGroup = new QGroupBox('Virtual Machine');
			const idForm = new QFormLayout();
			idGroup.setLayout(idForm);

			const nameInput = new QLineEdit('New Virtual Machine');
			idForm.addRow('Name:', nameInput);

			const familyCombo = new QComboBox();
			for (const fam of OS_FAMILIES) familyCombo.addItem(fam.label, fam.value);
			familyCombo.setCurrentData('linux');
			idForm.addRow('OS Family:', familyCombo);

			const osLabelInput = new QLineEdit('Linux (32-bit)');
			osLabelInput.textChanged.connect(() => {
				osLabelEdited = true;
			});
			idForm.addRow('OS Label:', osLabelInput);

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
				const info = OS_FAMILIES.find((f) => f.value === val);
				if (!info) return;
				if (!osLabelEdited) osLabelInput.setText(info.defaultOsLabel);
				setMemory(info.defaultRam);
			});

			// Boot media and networking group
			const mediaGroup = new QGroupBox('Boot Media & Network');
			const mediaForm = new QFormLayout();
			mediaGroup.setLayout(mediaForm);

			const presetCombo = new QComboBox();
			presetCombo.addItem('None (Empty VM)', '');
			for (const p of presets) {
				presetCombo.addItem(`${p.name} (${p.osLabel})`, p.id);
			}
			presetCombo.currentDataChanged.connect((val) => {
				selectedPreset = presets.find((p) => p.id === val) ?? null;
				if (selectedPreset) {
					familyCombo.setCurrentData(selectedPreset.osFamily);
					osLabelInput.setText(selectedPreset.osLabel);
					osLabelEdited = false;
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

			const uploadBtn = new QPushButton('Upload ISO / Floppy...');
			const clearUploadBtn = new QPushButton('Clear');
			clearUploadBtn.setEnabled(false);
			const mediaStatus = document.createElement('span');
			mediaStatus.className = 'vibebox-wizard-media-name';
			mediaStatus.textContent = 'No file selected';

			uploadBtn.clicked.connect(() => fileInput.click());
			clearUploadBtn.clicked.connect(() => {
				uploadedSlot = null;
				mediaStatus.textContent = 'No file selected';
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
			mediaForm.addRow('Disk Image:', uploadRow);

			const netCombo = new QComboBox();
			for (const mode of NETWORK_MODES) netCombo.addItem(mode.label, mode.value);
			netCombo.setCurrentData('wisp-nat');
			mediaForm.addRow('Network Mode:', netCombo);

			body.append(idGroup.element, mediaGroup.element);

			// Footer
			const footer = document.createElement('div');
			footer.className = 'vqt-dialog-footer';
			const footerLayout = new QHBoxLayout();
			footerLayout.setSpacing(8);
			footerLayout.addStretch();

			const createBtn = new QPushButton('Create');
			createBtn.setDefault(true);
			createBtn.clicked.connect(() => {
				const vmName = nameInput.text().trim() || 'New Virtual Machine';
				const id = uniqueVmId(vmName);
				const osFamily = familyCombo.currentData() as VmOsFamily;
				const osLabel = osLabelInput.text().trim() || osFamily;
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
					group: selectedPreset?.group ?? 'Systems',
					osFamily,
					osLabel,
					description: selectedPreset
						? `Created from ${selectedPreset.name} template.`
						: `Custom ${osLabel} virtual machine.`,
					memoryMb,
					vgaMemoryMb: 8,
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

			// Prevent unused QWidget/QVBoxLayout lint if any
			const container = new QWidget();
			const vLayout = new QVBoxLayout();
			vLayout.setSpacing(0);
			vLayout.addElement(banner);
			vLayout.addElement(body, 1);
			vLayout.addElement(footer);
			container.setLayout(vLayout);
			container.element.className = 'vibebox-wizard-root';

			w.content.replaceChildren(container.element);
		},
	});

	if (parentWindow) win.setTransientFor(parentWindow);
	win.setModal(true);
}
