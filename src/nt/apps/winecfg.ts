// Faithful TypeScript port of Wine Configuration (winecfg) matching Wine 10.0 UI.
import type { DesktopAPI, DesktopWindow } from '../../dom/types';
import { NtObjectManager } from '../objectManager';
import { NtRegistry } from '../registry';
import { VENDORED_UNKERNEL_VERSION } from '../ntoskrnl';
import { RegValueType, type NtFsLike, type WindowsVersionKey } from '../types';
import {
	WIN32_ICONS,
	loadNtRuntime,
	saveNtRegistry,
	showWin32Dialog,
	showWin32MessageBox,
} from './win32Chrome';

type WinecfgTab = 'applications' | 'libraries' | 'graphics' | 'drives' | 'about';

interface DriveRow {
	letter: string;
	path: string;
}

const VERSION_OPTIONS: Array<{ key: WindowsVersionKey; label: string }> = [
	{ key: 'win11', label: 'Windows 11' },
	{ key: 'win10', label: 'Windows 10' },
	{ key: 'win7', label: 'Windows 7' },
	{ key: 'winxp', label: 'Windows XP' },
];

export function openWinecfg(desktop: DesktopAPI): DesktopWindow {
	let fsRef: NtFsLike | null = null;
	let objectManager = new NtObjectManager();
	let registry = new NtRegistry();

	let activeTab: WinecfgTab = 'applications';
	let dirty = false;

	// Editable working state
	let appsList: string[] = ['Default Settings'];
	let selectedApp = 'Default Settings';
	let winVersion: WindowsVersionKey = 'win11';

	let drives: DriveRow[] = [
		{ letter: 'C:', path: '/home/user/.wine/drive_c' },
		{ letter: 'Z:', path: '/' },
	];
	let selectedDriveIndex = 0;

	let captureMouse = true;
	let wmDecorate = true;
	let wmControl = true;
	let virtualDesktop = false;
	let screenDpi = 96;

	let regOwner = 'user';
	let regOrg = 'vibeOS / LiberNT';

	return desktop.openWindow({
		title: 'Wine configuration',
		appId: 'wine-winecfg',
		icon: WIN32_ICONS.winecfg,
		width: 430,
		height: 465,
		minWidth: 380,
		minHeight: 400,
		render: (w) => {
			const root = document.createElement('div');
			root.className = 'w32-root w32-winecfg';

			const tabBar = document.createElement('div');
			tabBar.className = 'w32-tabs';

			const panel = document.createElement('div');
			panel.className = 'w32-tab-panel';

			const footer = document.createElement('div');
			footer.className = 'w32-winecfg-footer';

			const okBtn = document.createElement('button');
			okBtn.type = 'button';
			okBtn.className = 'w32-btn default';
			okBtn.textContent = 'OK';

			const cancelBtn = document.createElement('button');
			cancelBtn.type = 'button';
			cancelBtn.className = 'w32-btn';
			cancelBtn.textContent = 'Cancel';

			const applyBtn = document.createElement('button');
			applyBtn.type = 'button';
			applyBtn.className = 'w32-btn';
			applyBtn.textContent = 'Apply';
			applyBtn.disabled = true;

			footer.append(okBtn, cancelBtn, applyBtn);

			const markDirty = (): void => {
				dirty = true;
				applyBtn.disabled = false;
			};

			const applyChanges = async (): Promise<void> => {
				registry.setWindowsVersion(winVersion);

				// Persist drives
				const drivesKey = 'HKLM\\Software\\LiberNT\\Drives';
				const existingDrives = registry.enumValues(drivesKey) ?? [];
				for (const entry of existingDrives) {
					registry.deleteValue(drivesKey, entry.name);
				}
				for (const d of drives) {
					const letter = d.letter.replace(/:$/, '').toUpperCase();
					if (/^[A-Z]$/.test(letter)) {
						registry.setValue(drivesKey, `${letter}:`, { type: RegValueType.REG_SZ, data: d.path });
						objectManager.setDrive(letter, d.path);
					}
				}

				// Persist Graphics settings
				const x11Key = 'HKCU\\Software\\Wine\\X11 Driver';
				registry.setValue(x11Key, 'GrabFullscreen', { type: RegValueType.REG_SZ, data: captureMouse ? 'Y' : 'N' });
				registry.setValue(x11Key, 'Decorated', { type: RegValueType.REG_SZ, data: wmDecorate ? 'Y' : 'N' });
				registry.setValue(x11Key, 'Managed', { type: RegValueType.REG_SZ, data: wmControl ? 'Y' : 'N' });
				registry.setValue('HKCU\\Software\\Wine\\Explorer', 'Desktop', {
					type: RegValueType.REG_SZ,
					data: virtualDesktop ? 'Default' : '',
				});
				registry.setValue('HKCU\\Control Panel\\Desktop', 'LogPixels', {
					type: RegValueType.REG_DWORD,
					data: screenDpi,
				});

				// Persist Registration info
				const cvKey = 'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion';
				registry.setValue(cvKey, 'RegisteredOwner', { type: RegValueType.REG_SZ, data: regOwner });
				registry.setValue(cvKey, 'RegisteredOrganization', { type: RegValueType.REG_SZ, data: regOrg });

				await saveNtRegistry(registry, fsRef);
				dirty = false;
				applyBtn.disabled = true;
			};

			const renderTabs = (): void => {
				tabBar.innerHTML = '';
				const specs: Array<{ id: WinecfgTab; label: string }> = [
					{ id: 'applications', label: 'Applications' },
					{ id: 'libraries', label: 'Libraries' },
					{ id: 'graphics', label: 'Graphics' },
					{ id: 'drives', label: 'Drives' },
					{ id: 'about', label: 'About' },
				];
				for (const spec of specs) {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.className = activeTab === spec.id ? 'w32-tab active' : 'w32-tab';
					btn.textContent = spec.label;
					btn.addEventListener('click', () => {
						activeTab = spec.id;
						renderTabs();
						renderPanel();
					});
					tabBar.appendChild(btn);
				}
			};

			const renderApplicationsTab = (): void => {
				const group = document.createElement('fieldset');
				group.className = 'w32-groupbox';
				group.style.flex = '1';
				group.style.display = 'flex';
				group.style.flexDirection = 'column';
				group.style.gap = '8px';

				const legend = document.createElement('legend');
				legend.textContent = 'Application settings';
				group.appendChild(legend);

				const desc = document.createElement('div');
				desc.textContent =
					'Wine can mimic different Windows versions for each application. ' +
					'This tab is linked to the Libraries and Graphics tabs to allow you ' +
					'to change system-wide or per-application settings in those tabs as well.';
				group.appendChild(desc);

				const list = document.createElement('div');
				list.className = 'w32-listbox w32-sunken';
				list.style.flex = '1';

				const refreshList = (): void => {
					list.innerHTML = '';
					for (const appName of appsList) {
						const row = document.createElement('div');
						row.className = appName === selectedApp ? 'w32-list-row selected' : 'w32-list-row';
						row.textContent = appName;
						row.addEventListener('click', () => {
							selectedApp = appName;
							removeBtn.disabled = selectedApp === 'Default Settings';
							refreshList();
						});
						list.appendChild(row);
					}
				};

				const btnRow = document.createElement('div');
				btnRow.className = 'w32-row';
				const addBtn = document.createElement('button');
				addBtn.type = 'button';
				addBtn.className = 'w32-btn';
				addBtn.style.flex = '1';
				addBtn.textContent = 'Add application...';
				addBtn.addEventListener('click', () => {
					const dlgBody = document.createElement('div');
					const lbl = document.createElement('div');
					lbl.textContent = 'Executable filename (e.g. notepad.exe):';
					const inp = document.createElement('input');
					inp.type = 'text';
					inp.className = 'w32-input';
					dlgBody.append(lbl, inp);
					showWin32Dialog(root, {
						title: 'Add Application',
						width: 300,
						body: dlgBody,
						buttons: [
							{
								label: 'OK',
								isDefault: true,
								action: (close) => {
									const name = inp.value.trim();
									if (name && !appsList.includes(name)) {
										appsList.push(name);
										selectedApp = name;
										removeBtn.disabled = false;
										markDirty();
										refreshList();
									}
									close();
								},
							},
							{ label: 'Cancel', action: (close) => close() },
						],
					});
				});

				const removeBtn = document.createElement('button');
				removeBtn.type = 'button';
				removeBtn.className = 'w32-btn';
				removeBtn.style.flex = '1';
				removeBtn.textContent = 'Remove application';
				removeBtn.disabled = selectedApp === 'Default Settings';
				removeBtn.addEventListener('click', () => {
					if (selectedApp === 'Default Settings') return;
					appsList = appsList.filter((a) => a !== selectedApp);
					selectedApp = 'Default Settings';
					removeBtn.disabled = true;
					markDirty();
					refreshList();
				});
				btnRow.append(addBtn, removeBtn);

				const verRow = document.createElement('div');
				verRow.className = 'w32-row';
				const verLbl = document.createElement('label');
				verLbl.innerHTML = '<u>W</u>indows Version:';
				verLbl.style.minWidth = '110px';
				const verSel = document.createElement('select');
				verSel.className = 'w32-select';
				verSel.style.flex = '1';
				for (const opt of VERSION_OPTIONS) {
					const el = document.createElement('option');
					el.value = opt.key;
					el.textContent = opt.label;
					verSel.appendChild(el);
				}
				verSel.value = winVersion;
				verSel.addEventListener('change', () => {
					winVersion = verSel.value as WindowsVersionKey;
					markDirty();
				});
				verRow.append(verLbl, verSel);

				group.append(list, btnRow, verRow);
				panel.appendChild(group);
				refreshList();
			};

			const renderDrivesTab = (): void => {
				const group = document.createElement('fieldset');
				group.className = 'w32-groupbox';
				group.style.flex = '1';
				group.style.display = 'flex';
				group.style.flexDirection = 'column';
				group.style.gap = '8px';

				const legend = document.createElement('legend');
				legend.textContent = 'Drive mappings';
				group.appendChild(legend);

				const list = document.createElement('div');
				list.className = 'w32-listbox w32-sunken';
				list.style.flex = '1';

				const pathRow = document.createElement('div');
				pathRow.className = 'w32-row';
				const pathLbl = document.createElement('label');
				pathLbl.textContent = 'Path:';
				const pathInp = document.createElement('input');
				pathInp.type = 'text';
				pathInp.className = 'w32-input';
				pathInp.style.flex = '1';
				pathRow.append(pathLbl, pathInp);

				const refreshDrives = (): void => {
					list.innerHTML = '';
					if (selectedDriveIndex >= drives.length) selectedDriveIndex = Math.max(0, drives.length - 1);
					drives.forEach((d, idx) => {
						const row = document.createElement('div');
						row.className = idx === selectedDriveIndex ? 'w32-list-row selected' : 'w32-list-row';
						const left = document.createElement('span');
						left.style.fontWeight = 'bold';
						left.textContent = d.letter;
						const right = document.createElement('span');
						right.style.flex = '1';
						right.textContent = d.path;
						row.append(left, right);
						row.addEventListener('click', () => {
							selectedDriveIndex = idx;
							refreshDrives();
						});
						list.appendChild(row);
					});
					const cur = drives[selectedDriveIndex];
					pathInp.value = cur ? cur.path : '';
					pathInp.disabled = !cur;
					removeBtn.disabled = !cur || cur.letter === 'C:';
				};

				pathInp.addEventListener('input', () => {
					const cur = drives[selectedDriveIndex];
					if (cur) {
						cur.path = pathInp.value;
						markDirty();
						const rowSpan = list.children[selectedDriveIndex]?.children[1];
						if (rowSpan) rowSpan.textContent = cur.path;
					}
				});

				const btnRow = document.createElement('div');
				btnRow.className = 'w32-row';
				const addBtn = document.createElement('button');
				addBtn.type = 'button';
				addBtn.className = 'w32-btn';
				addBtn.textContent = 'Add...';
				addBtn.addEventListener('click', () => {
					const used = new Set(drives.map((d) => d.letter[0]));
					let nextLetter = 'D';
					for (let code = 68; code <= 90; code++) {
						const ch = String.fromCharCode(code);
						if (!used.has(ch)) {
							nextLetter = ch;
							break;
						}
					}
					const dlgBody = document.createElement('div');
					dlgBody.style.display = 'flex';
					dlgBody.style.flexDirection = 'column';
					dlgBody.style.gap = '6px';
					const lInp = document.createElement('input');
					lInp.type = 'text';
					lInp.className = 'w32-input';
					lInp.maxLength = 2;
					lInp.value = `${nextLetter}:`;
					const pInp = document.createElement('input');
					pInp.type = 'text';
					pInp.className = 'w32-input';
					pInp.value = '/home/user';
					dlgBody.append('Drive letter:', lInp, 'Target POSIX path:', pInp);

					showWin32Dialog(root, {
						title: 'Select Drive Letter',
						width: 300,
						body: dlgBody,
						buttons: [
							{
								label: 'OK',
								isDefault: true,
								action: (close) => {
									const letter = lInp.value.trim().toUpperCase().replace(/:$/, '');
									if (!/^[A-Z]$/.test(letter)) {
										showWin32MessageBox(root, 'Wine configuration', 'Enter a single drive letter A-Z.');
										return;
									}
									const key = `${letter}:`;
									const idx = drives.findIndex((d) => d.letter === key);
									if (idx >= 0) {
										drives[idx].path = pInp.value.trim() || '/';
										selectedDriveIndex = idx;
									} else {
										drives.push({ letter: key, path: pInp.value.trim() || '/' });
										drives.sort((a, b) => a.letter.localeCompare(b.letter));
										selectedDriveIndex = drives.findIndex((d) => d.letter === key);
									}
									markDirty();
									close();
									refreshDrives();
								},
							},
							{ label: 'Cancel', action: (close) => close() },
						],
					});
				});

				const removeBtn = document.createElement('button');
				removeBtn.type = 'button';
				removeBtn.className = 'w32-btn';
				removeBtn.textContent = 'Remove';
				removeBtn.addEventListener('click', () => {
					const cur = drives[selectedDriveIndex];
					if (!cur || cur.letter === 'C:') return;
					drives.splice(selectedDriveIndex, 1);
					markDirty();
					refreshDrives();
				});

				const autoBtn = document.createElement('button');
				autoBtn.type = 'button';
				autoBtn.className = 'w32-btn';
				autoBtn.textContent = 'Autodetect';
				autoBtn.addEventListener('click', () => {
					if (!drives.some((d) => d.letter === 'C:')) {
						drives.push({ letter: 'C:', path: `${objectManager.prefix}/drive_c` });
					}
					if (!drives.some((d) => d.letter === 'Z:')) {
						drives.push({ letter: 'Z:', path: '/' });
					}
					drives.sort((a, b) => a.letter.localeCompare(b.letter));
					markDirty();
					refreshDrives();
				});

				btnRow.append(addBtn, removeBtn, autoBtn);
				group.append(list, btnRow, pathRow);
				panel.appendChild(group);
				refreshDrives();
			};

			const renderGraphicsTab = (): void => {
				const winGroup = document.createElement('fieldset');
				winGroup.className = 'w32-groupbox';
				winGroup.style.display = 'flex';
				winGroup.style.flexDirection = 'column';
				winGroup.style.gap = '6px';
				const winLegend = document.createElement('legend');
				winLegend.textContent = 'Window settings';
				winGroup.appendChild(winLegend);

				const addCheck = (label: string, checked: boolean, onChange: (v: boolean) => void): void => {
					const lbl = document.createElement('label');
					lbl.style.display = 'flex';
					lbl.style.alignItems = 'center';
					lbl.style.gap = '6px';
					const cb = document.createElement('input');
					cb.type = 'checkbox';
					cb.checked = checked;
					cb.addEventListener('change', () => {
						onChange(cb.checked);
						markDirty();
					});
					lbl.append(cb, label);
					winGroup.appendChild(lbl);
				};

				addCheck('Automatically capture the mouse in full-screen windows', captureMouse, (v) => {
					captureMouse = v;
				});
				addCheck('Allow the window manager to decorate the windows', wmDecorate, (v) => {
					wmDecorate = v;
				});
				addCheck('Allow the window manager to control the windows', wmControl, (v) => {
					wmControl = v;
				});
				addCheck('Emulate a virtual desktop', virtualDesktop, (v) => {
					virtualDesktop = v;
				});

				const dpiGroup = document.createElement('fieldset');
				dpiGroup.className = 'w32-groupbox';
				dpiGroup.style.display = 'flex';
				dpiGroup.style.flexDirection = 'column';
				dpiGroup.style.gap = '8px';
				const dpiLegend = document.createElement('legend');
				dpiLegend.textContent = 'Screen resolution';
				dpiGroup.appendChild(dpiLegend);

				const dpiRow = document.createElement('div');
				dpiRow.className = 'w32-row';
				const slider = document.createElement('input');
				slider.type = 'range';
				slider.min = '96';
				slider.max = '192';
				slider.step = '12';
				slider.value = String(screenDpi);
				slider.style.flex = '1';
				const dpiVal = document.createElement('span');
				dpiVal.style.minWidth = '54px';
				dpiVal.textContent = `${screenDpi} dpi`;

				const sample = document.createElement('div');
				sample.textContent = 'This is a sample text using 10 point Tahoma';
				sample.style.fontSize = `${Math.round((11 * screenDpi) / 96)}px`;
				sample.style.padding = '4px 0';

				slider.addEventListener('input', () => {
					screenDpi = parseInt(slider.value, 10) || 96;
					dpiVal.textContent = `${screenDpi} dpi`;
					sample.style.fontSize = `${Math.round((11 * screenDpi) / 96)}px`;
					markDirty();
				});

				dpiRow.append(slider, dpiVal);
				dpiGroup.append(dpiRow, sample);

				panel.append(winGroup, dpiGroup);
			};

			const renderLibrariesTab = (): void => {
				const group = document.createElement('fieldset');
				group.className = 'w32-groupbox';
				group.style.flex = '1';
				group.style.display = 'flex';
				group.style.flexDirection = 'column';
				group.style.gap = '6px';
				const legend = document.createElement('legend');
				legend.textContent = 'DLL overrides';
				group.appendChild(legend);

				const desc = document.createElement('div');
				desc.textContent =
					'Builtin Win32 / NT subsystem libraries provided by vibeOS LiberNT compatibility layer:';
				const list = document.createElement('div');
				list.className = 'w32-listbox w32-sunken';
				list.style.flex = '1';
				const builtins = [
					'ntdll (builtin)',
					'kernel32 (builtin)',
					'kernelbase (builtin)',
					'user32 (builtin)',
					'gdi32 (builtin)',
					'advapi32 (builtin)',
					'shell32 (builtin)',
					'msvcrt (builtin)',
				];
				for (const item of builtins) {
					const row = document.createElement('div');
					row.className = 'w32-list-row';
					row.textContent = item;
					list.appendChild(row);
				}
				group.append(desc, list);
				panel.appendChild(group);
			};

			const renderAboutTab = (): void => {
				const banner = document.createElement('div');
				banner.className = 'w32-row';
				banner.style.padding = '6px 4px';
				const icon = document.createElement('img');
				icon.src = WIN32_ICONS.winecfg;
				icon.width = 40;
				icon.height = 40;
				const info = document.createElement('div');
				info.innerHTML =
					'<strong>Wine 10.0 / vibeOS LiberNT</strong><br/>' +
					`NT Compatibility Layer (unkernel ${VENDORED_UNKERNEL_VERSION} staged)<br/>` +
					'Prefix: <code>/home/user/.wine</code>';
				banner.append(icon, info);

				const regGroup = document.createElement('fieldset');
				regGroup.className = 'w32-groupbox';
				regGroup.style.display = 'flex';
				regGroup.style.flexDirection = 'column';
				regGroup.style.gap = '8px';
				const regLegend = document.createElement('legend');
				regLegend.textContent = 'Windows Registration Information';
				regGroup.appendChild(regLegend);

				const ownerRow = document.createElement('div');
				ownerRow.className = 'w32-row';
				const ownerLbl = document.createElement('label');
				ownerLbl.className = 'w32-field-label';
				ownerLbl.textContent = 'Owner:';
				const ownerInp = document.createElement('input');
				ownerInp.type = 'text';
				ownerInp.className = 'w32-input';
				ownerInp.style.flex = '1';
				ownerInp.value = regOwner;
				ownerInp.addEventListener('input', () => {
					regOwner = ownerInp.value;
					markDirty();
				});
				ownerRow.append(ownerLbl, ownerInp);

				const orgRow = document.createElement('div');
				orgRow.className = 'w32-row';
				const orgLbl = document.createElement('label');
				orgLbl.className = 'w32-field-label';
				orgLbl.textContent = 'Organization:';
				const orgInp = document.createElement('input');
				orgInp.type = 'text';
				orgInp.className = 'w32-input';
				orgInp.style.flex = '1';
				orgInp.value = regOrg;
				orgInp.addEventListener('input', () => {
					regOrg = orgInp.value;
					markDirty();
				});
				orgRow.append(orgLbl, orgInp);

				regGroup.append(ownerRow, orgRow);
				panel.append(banner, regGroup);
			};

			const renderPanel = (): void => {
				panel.innerHTML = '';
				if (activeTab === 'applications') renderApplicationsTab();
				else if (activeTab === 'drives') renderDrivesTab();
				else if (activeTab === 'graphics') renderGraphicsTab();
				else if (activeTab === 'libraries') renderLibrariesTab();
				else renderAboutTab();
			};

			okBtn.addEventListener('click', () => {
				void (dirty ? applyChanges() : Promise.resolve()).then(() => w.close());
			});
			cancelBtn.addEventListener('click', () => w.close());
			applyBtn.addEventListener('click', () => {
				void applyChanges();
			});

			root.append(tabBar, panel, footer);
			w.content.appendChild(root);

			renderTabs();
			renderPanel();

			void loadNtRuntime().then((rt) => {
				fsRef = rt.fs;
				objectManager = rt.objectManager;
				registry = rt.registry;
				winVersion = registry.getWindowsVersionKey();
				drives = objectManager.listDrives().map((d) => ({ letter: d.letter, path: d.target }));

				const x11Key = 'HKCU\\Software\\Wine\\X11 Driver';
				captureMouse = registry.queryString(x11Key, 'GrabFullscreen', 'Y') !== 'N';
				wmDecorate = registry.queryString(x11Key, 'Decorated', 'Y') !== 'N';
				wmControl = registry.queryString(x11Key, 'Managed', 'Y') !== 'N';
				virtualDesktop = registry.queryString('HKCU\\Software\\Wine\\Explorer', 'Desktop', '') !== '';
				const dpiVal = registry.queryValue('HKCU\\Control Panel\\Desktop', 'LogPixels');
				if (dpiVal && dpiVal.type === RegValueType.REG_DWORD && dpiVal.data >= 96 && dpiVal.data <= 192) {
					screenDpi = dpiVal.data;
				}
				const cvKey = 'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion';
				regOwner = registry.queryString(cvKey, 'RegisteredOwner', 'user');
				regOrg = registry.queryString(cvKey, 'RegisteredOrganization', 'vibeOS / LiberNT');

				dirty = false;
				applyBtn.disabled = true;
				renderPanel();
			});
		},
	});
}
