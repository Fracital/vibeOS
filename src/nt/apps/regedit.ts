// Faithful TypeScript port of ReactOS / Wine Registry Editor (base/applications/regedit/).
import type { DesktopAPI, DesktopWindow } from '../../dom/types';
import { NtRegistry, regTypeName } from '../registry';
import { RegValueType, type NtFsLike, type RegValue } from '../types';
import {
	WIN32_ICONS,
	createWin32MenuBar,
	loadNtRuntime,
	saveNtRegistry,
	showWin32Dialog,
	showWin32MessageBox,
} from './win32Chrome';

interface HiveRootSpec {
	display: string;
	hivePath: string;
	virtual?: boolean;
}

// Matches real Wine 10.0 regedit hive order under My Computer
const HIVE_ROOTS: HiveRootSpec[] = [
	{ display: 'HKEY_CLASSES_ROOT', hivePath: 'HKCR' },
	{ display: 'HKEY_CURRENT_USER', hivePath: 'HKCU' },
	{ display: 'HKEY_LOCAL_MACHINE', hivePath: 'HKLM' },
	{ display: 'HKEY_USERS', hivePath: 'HKU' },
	{ display: 'HKEY_CURRENT_CONFIG', hivePath: 'HKLM\\System\\CurrentControlSet\\Hardware Profiles\\Current', virtual: true },
	{ display: 'HKEY_DYN_DATA', hivePath: 'HKLM\\System\\CurrentControlSet\\Control\\PerfStats', virtual: true },
];

const COMPUTER_ICON =
	'<svg width="14" height="14" viewBox="0 0 16 16" style="flex-shrink:0" xmlns="http://www.w3.org/2000/svg">' +
	'<rect x="2" y="2" width="12" height="9" fill="#d8e8f8" stroke="#4a6b8a" stroke-width="1.2"/>' +
	'<rect x="3.5" y="3.5" width="9" height="6" fill="#5aa0e0"/>' +
	'<rect x="5" y="12" width="6" height="2" fill="#808080"/>' +
	'</svg>';

const FOLDER_CLOSED_ICON =
	'<svg width="14" height="14" viewBox="0 0 16 16" style="flex-shrink:0" xmlns="http://www.w3.org/2000/svg">' +
	'<path d="M1.5 4h4.5l1.5 1.5h7v8h-13z" fill="#c7d8e8" stroke="#5b738a" stroke-width="1.1"/>' +
	'</svg>';

const FOLDER_OPEN_ICON =
	'<svg width="14" height="14" viewBox="0 0 16 16" style="flex-shrink:0" xmlns="http://www.w3.org/2000/svg">' +
	'<path d="M1.5 4h4.5l1.5 1.5h6.5v2h-12.5z" fill="#b4cce2" stroke="#5b738a" stroke-width="1"/>' +
	'<path d="M1.5 7h13l-1.5 6.5h-10z" fill="#dce9f5" stroke="#5b738a" stroke-width="1.1"/>' +
	'</svg>';

function formatDisplayData(val: RegValue): string {
	switch (val.type) {
		case RegValueType.REG_SZ:
		case RegValueType.REG_EXPAND_SZ:
			return val.data;
		case RegValueType.REG_DWORD:
			return `0x${(val.data >>> 0).toString(16).padStart(8, '0')} (${val.data >>> 0})`;
		case RegValueType.REG_QWORD:
			return `0x${val.data.toString(16).padStart(16, '0')} (${val.data.toString()})`;
		case RegValueType.REG_MULTI_SZ:
			return val.data.join(' ');
		case RegValueType.REG_BINARY:
		case RegValueType.REG_NONE:
			return val.data.length === 0
				? '(zero-length binary value)'
				: Array.from(val.data, (b) => b.toString(16).padStart(2, '0')).join(' ');
	}
}

function toFullDisplayPath(internalPath: string | null): string {
	if (!internalPath) return 'VIBEOS';
	const parts = internalPath.split('\\');
	const map: Record<string, string> = {
		HKCR: 'HKEY_CLASSES_ROOT',
		HKCU: 'HKEY_CURRENT_USER',
		HKLM: 'HKEY_LOCAL_MACHINE',
		HKU: 'HKEY_USERS',
	};
	const first = map[parts[0]] ?? parts[0];
	return ['My Computer', first, ...parts.slice(1)].join('\\');
}

export function openRegedit(desktop: DesktopAPI): DesktopWindow {
	let fsRef: NtFsLike | null = null;
	let registry = new NtRegistry();
	let selectedKey: string | null = null; // null = My Computer
	let selectedValueName: string | null = null;
	let showStatusBar = true;
	const expanded = new Set<string>(['__ROOT__']);

	return desktop.openWindow({
		title: 'Registry Editor',
		appId: 'wine-regedit',
		icon: WIN32_ICONS.regedit,
		width: 720,
		height: 480,
		minWidth: 420,
		minHeight: 280,
		render: (w) => {
			const root = document.createElement('div');
			root.className = 'w32-root w32-regedit';

			const split = document.createElement('div');
			split.className = 'w32-regedit-split';

			const treePane = document.createElement('div');
			treePane.className = 'w32-regedit-tree w32-sunken';

			const splitter = document.createElement('div');
			splitter.className = 'w32-regedit-splitter';

			const valuePane = document.createElement('div');
			valuePane.className = 'w32-regedit-values w32-sunken';

			const statusBar = document.createElement('div');
			statusBar.className = 'w32-statusbar';
			const statusPath = document.createElement('div');
			statusPath.className = 'w32-status-pane grow';
			statusPath.textContent = 'VIBEOS';
			statusBar.appendChild(statusPath);

			split.append(treePane, splitter, valuePane);

			// Draggable vertical splitter
			splitter.addEventListener('mousedown', (ev) => {
				ev.preventDefault();
				const startX = ev.clientX;
				const startWidth = treePane.offsetWidth;
				const onMove = (moveEv: MouseEvent): void => {
					const next = Math.max(145, Math.min(split.clientWidth - 180, startWidth + (moveEv.clientX - startX)));
					treePane.style.width = `${next}px`;
				};
				const onUp = (): void => {
					window.removeEventListener('mousemove', onMove);
					window.removeEventListener('mouseup', onUp);
				};
				window.addEventListener('mousemove', onMove);
				window.addEventListener('mouseup', onUp);
			});

			const persist = async (): Promise<void> => {
				await saveNtRegistry(registry, fsRef);
			};

			const renderValues = (): void => {
				statusPath.textContent = toFullDisplayPath(selectedKey);
				valuePane.innerHTML = '';

				const table = document.createElement('table');
				table.className = 'w32-reg-table';
				const thead = document.createElement('thead');
				thead.innerHTML =
					'<tr><th style="width:32%">Name</th><th style="width:22%">Type</th><th>Data</th></tr>';
				const tbody = document.createElement('tbody');

				if (selectedKey !== null) {
					const vals = registry.enumValues(selectedKey) ?? [];
					const hasDefault = vals.some((v) => v.name === '');
					const rows: Array<{ name: string; displayName: string; typeText: string; dataText: string; value: RegValue | null }> = [];
					if (!hasDefault) {
						rows.push({
							name: '',
							displayName: '(Default)',
							typeText: 'REG_SZ',
							dataText: '(value not set)',
							value: null,
						});
					}
					for (const item of vals) {
						rows.push({
							name: item.name,
							displayName: item.name === '' ? '(Default)' : item.name,
							typeText: regTypeName(item.value.type),
							dataText: formatDisplayData(item.value),
							value: item.value,
						});
					}

					for (const rowData of rows) {
						const tr = document.createElement('tr');
						if (selectedValueName === rowData.name) {
							tr.classList.add('selected');
						}
						const tdName = document.createElement('td');
						tdName.textContent = rowData.displayName;
						const tdType = document.createElement('td');
						tdType.textContent = rowData.typeText;
						const tdData = document.createElement('td');
						tdData.textContent = rowData.dataText;
						tr.append(tdName, tdType, tdData);

						tr.addEventListener('click', () => {
							selectedValueName = rowData.name;
							renderValues();
						});
						tr.addEventListener('dblclick', () => {
							selectedValueName = rowData.name;
							openModifyValueDialog(rowData.name, rowData.value);
						});
						tbody.appendChild(tr);
					}
				}

				table.append(thead, tbody);
				valuePane.appendChild(table);
			};

			const appendKeyNode = (
				container: HTMLElement,
				keyPath: string,
				displayName: string,
				depth: number,
			): void => {
				const subkeys = registry.enumSubKeys(keyPath) ?? [];
				const isExpanded = expanded.has(keyPath);
				const isSelected = selectedKey === keyPath;

				const row = document.createElement('div');
				row.className = isSelected ? 'w32-tree-row selected' : 'w32-tree-row';
				row.style.paddingLeft = `${depth * 16}px`;

				const toggle = document.createElement('span');
				toggle.className = subkeys.length > 0 ? 'w32-tree-toggle' : 'w32-tree-toggle empty';
				toggle.textContent = isExpanded ? '-' : '+';
				toggle.addEventListener('click', (ev) => {
					ev.stopPropagation();
					if (subkeys.length === 0) return;
					if (expanded.has(keyPath)) expanded.delete(keyPath);
					else expanded.add(keyPath);
					renderTree();
				});

				const icon = document.createElement('span');
				icon.innerHTML = isExpanded ? FOLDER_OPEN_ICON : FOLDER_CLOSED_ICON;

				const label = document.createElement('span');
				label.className = 'w32-tree-label';
				label.textContent = displayName;

				row.append(toggle, icon, label);
				row.addEventListener('click', () => {
					selectedKey = keyPath;
					selectedValueName = null;
					renderTree();
					renderValues();
				});
				row.addEventListener('dblclick', () => {
					if (subkeys.length > 0) {
						if (expanded.has(keyPath)) expanded.delete(keyPath);
						else expanded.add(keyPath);
						renderTree();
					}
				});

				container.appendChild(row);

				if (isExpanded) {
					for (const sub of subkeys) {
						appendKeyNode(container, `${keyPath}\\${sub}`, sub, depth + 1);
					}
				}
			};

			const renderTree = (): void => {
				treePane.innerHTML = '';

				// My Computer root
				const rootExpanded = expanded.has('__ROOT__');
				const rootRow = document.createElement('div');
				rootRow.className = selectedKey === null ? 'w32-tree-row selected' : 'w32-tree-row';
				const rootToggle = document.createElement('span');
				rootToggle.className = 'w32-tree-toggle';
				rootToggle.textContent = rootExpanded ? '-' : '+';
				rootToggle.addEventListener('click', (ev) => {
					ev.stopPropagation();
					if (expanded.has('__ROOT__')) expanded.delete('__ROOT__');
					else expanded.add('__ROOT__');
					renderTree();
				});
				const rootIcon = document.createElement('span');
				rootIcon.innerHTML = COMPUTER_ICON;
				const rootLabel = document.createElement('span');
				rootLabel.className = 'w32-tree-label';
				rootLabel.textContent = 'My Computer';
				rootRow.append(rootToggle, rootIcon, rootLabel);
				rootRow.addEventListener('click', () => {
					selectedKey = null;
					selectedValueName = null;
					renderTree();
					renderValues();
				});
				treePane.appendChild(rootRow);

				if (rootExpanded) {
					for (const hive of HIVE_ROOTS) {
						appendKeyNode(treePane, hive.hivePath, hive.display, 1);
					}
				}
			};

			const openModifyValueDialog = (valueName: string, existing: RegValue | null): void => {
				if (!selectedKey) return;
				const currentKey = selectedKey;
				const valType = existing ? existing.type : RegValueType.REG_SZ;
				const dlgBody = document.createElement('div');
				dlgBody.style.display = 'flex';
				dlgBody.style.flexDirection = 'column';
				dlgBody.style.gap = '8px';

				const nameLbl = document.createElement('div');
				nameLbl.textContent = 'Value name:';
				const nameInp = document.createElement('input');
				nameInp.type = 'text';
				nameInp.className = 'w32-input';
				nameInp.value = valueName === '' ? '(Default)' : valueName;
				nameInp.readOnly = true;

				const dataLbl = document.createElement('div');
				dataLbl.textContent =
					valType === RegValueType.REG_DWORD
						? 'Value data (decimal or 0x hex):'
						: valType === RegValueType.REG_BINARY
							? 'Value data (hex bytes, e.g. 01 ff 2a):'
							: 'Value data:';
				const dataInp = document.createElement('input');
				dataInp.type = 'text';
				dataInp.className = 'w32-input';
				if (existing) {
					if (existing.type === RegValueType.REG_SZ || existing.type === RegValueType.REG_EXPAND_SZ) {
						dataInp.value = existing.data;
					} else if (existing.type === RegValueType.REG_DWORD) {
						dataInp.value = `0x${(existing.data >>> 0).toString(16)}`;
					} else if (existing.type === RegValueType.REG_BINARY || existing.type === RegValueType.REG_NONE) {
						dataInp.value = Array.from(existing.data, (b) => b.toString(16).padStart(2, '0')).join(' ');
					} else if (existing.type === RegValueType.REG_MULTI_SZ) {
						dataInp.value = existing.data.join(';');
					} else {
						dataInp.value = existing.data.toString();
					}
				}

				dlgBody.append(nameLbl, nameInp, dataLbl, dataInp);

				showWin32Dialog(root, {
					title: `Edit ${regTypeName(valType)}`,
					width: 340,
					body: dlgBody,
					buttons: [
						{
							label: 'OK',
							isDefault: true,
							action: async (close) => {
								const raw = dataInp.value;
								let nextVal: RegValue;
								if (valType === RegValueType.REG_DWORD) {
									const num = raw.trim().toLowerCase().startsWith('0x')
										? parseInt(raw.trim().slice(2), 16)
										: parseInt(raw.trim(), 10);
									nextVal = { type: RegValueType.REG_DWORD, data: Number.isFinite(num) ? num >>> 0 : 0 };
								} else if (valType === RegValueType.REG_EXPAND_SZ) {
									nextVal = { type: RegValueType.REG_EXPAND_SZ, data: raw };
								} else if (valType === RegValueType.REG_BINARY) {
									const parts = raw
										.trim()
										.split(/[\s,]+/)
										.filter(Boolean);
									const bytes = new Uint8Array(parts.length);
									for (let i = 0; i < parts.length; i++) {
										bytes[i] = parseInt(parts[i], 16) & 0xff;
									}
									nextVal = { type: RegValueType.REG_BINARY, data: bytes };
								} else {
									nextVal = { type: RegValueType.REG_SZ, data: raw };
								}
								registry.setValue(currentKey, valueName, nextVal);
								await persist();
								close();
								renderValues();
							},
						},
						{ label: 'Cancel', action: (close) => close() },
					],
				});
			};

			const openNewKeyDialog = (): void => {
				if (!selectedKey) {
					showWin32MessageBox(root, 'Registry Editor', 'Select a hive or key first.');
					return;
				}
				const parentKey = selectedKey;
				const dlgBody = document.createElement('div');
				const lbl = document.createElement('div');
				lbl.textContent = `New subkey under ${toFullDisplayPath(parentKey)}:`;
				const inp = document.createElement('input');
				inp.type = 'text';
				inp.className = 'w32-input';
				inp.value = 'New Key #1';
				dlgBody.append(lbl, inp);

				showWin32Dialog(root, {
					title: 'New Key',
					width: 340,
					body: dlgBody,
					buttons: [
						{
							label: 'OK',
							isDefault: true,
							action: async (close) => {
								const name = inp.value.trim().replace(/[\\/]/g, '');
								if (!name) return;
								const nextPath = `${parentKey}\\${name}`;
								registry.createKey(nextPath);
								expanded.add(parentKey);
								selectedKey = nextPath;
								selectedValueName = null;
								await persist();
								close();
								renderTree();
								renderValues();
							},
						},
						{ label: 'Cancel', action: (close) => close() },
					],
				});
			};

			const openNewValueDialog = (type: typeof RegValueType.REG_SZ | typeof RegValueType.REG_DWORD | typeof RegValueType.REG_EXPAND_SZ | typeof RegValueType.REG_BINARY): void => {
				if (!selectedKey) {
					showWin32MessageBox(root, 'Registry Editor', 'Select a registry key first.');
					return;
				}
				const currentKey = selectedKey;
				const dlgBody = document.createElement('div');
				dlgBody.style.display = 'flex';
				dlgBody.style.flexDirection = 'column';
				dlgBody.style.gap = '6px';

				const nLbl = document.createElement('div');
				nLbl.textContent = 'Value name:';
				const nInp = document.createElement('input');
				nInp.type = 'text';
				nInp.className = 'w32-input';
				nInp.value = 'New Value #1';

				const dLbl = document.createElement('div');
				dLbl.textContent = type === RegValueType.REG_DWORD ? 'DWORD value (dec or 0x hex):' : 'Value data:';
				const dInp = document.createElement('input');
				dInp.type = 'text';
				dInp.className = 'w32-input';
				dInp.value = type === RegValueType.REG_DWORD ? '0' : '';

				dlgBody.append(nLbl, nInp, dLbl, dInp);

				showWin32Dialog(root, {
					title: `New ${regTypeName(type)}`,
					width: 340,
					body: dlgBody,
					buttons: [
						{
							label: 'OK',
							isDefault: true,
							action: async (close) => {
								const name = nInp.value.trim();
								if (!name) return;
								let val: RegValue;
								if (type === RegValueType.REG_DWORD) {
									const raw = dInp.value.trim();
									const num = raw.toLowerCase().startsWith('0x') ? parseInt(raw.slice(2), 16) : parseInt(raw, 10);
									val = { type: RegValueType.REG_DWORD, data: Number.isFinite(num) ? num >>> 0 : 0 };
								} else if (type === RegValueType.REG_EXPAND_SZ) {
									val = { type: RegValueType.REG_EXPAND_SZ, data: dInp.value };
								} else if (type === RegValueType.REG_BINARY) {
									const parts = dInp.value.trim().split(/[\s,]+/).filter(Boolean);
									const bytes = new Uint8Array(parts.length);
									for (let i = 0; i < parts.length; i++) bytes[i] = parseInt(parts[i], 16) & 0xff;
									val = { type: RegValueType.REG_BINARY, data: bytes };
								} else {
									val = { type: RegValueType.REG_SZ, data: dInp.value };
								}
								registry.setValue(currentKey, name, val);
								selectedValueName = name;
								await persist();
								close();
								renderValues();
							},
						},
						{ label: 'Cancel', action: (close) => close() },
					],
				});
			};

			const deleteSelected = async (): Promise<void> => {
				if (!selectedKey) return;
				if (selectedValueName !== null) {
					registry.deleteValue(selectedKey, selectedValueName);
					selectedValueName = null;
					await persist();
					renderValues();
					return;
				}
				const segments = selectedKey.split('\\');
				if (segments.length <= 1) {
					showWin32MessageBox(root, 'Registry Editor', 'Cannot delete a root registry hive.');
					return;
				}
				const parentPath = segments.slice(0, -1).join('\\');
				registry.deleteKey(selectedKey);
				selectedKey = parentPath;
				await persist();
				renderTree();
				renderValues();
			};

			const showExportDialog = (): void => {
				const regText = registry.exportRegText(selectedKey ?? undefined);
				const dlgBody = document.createElement('div');
				dlgBody.style.display = 'flex';
				dlgBody.style.flexDirection = 'column';
				dlgBody.style.gap = '6px';

				const pathRow = document.createElement('div');
				pathRow.className = 'w32-row';
				const lbl = document.createElement('span');
				lbl.textContent = 'Save to VFS:';
				const pathInp = document.createElement('input');
				pathInp.type = 'text';
				pathInp.className = 'w32-input';
				pathInp.style.flex = '1';
				pathInp.value = '/home/user/.wine/drive_c/Users/user/Documents/export.reg';
				pathRow.append(lbl, pathInp);

				const preview = document.createElement('textarea');
				preview.className = 'w32-textarea';
				preview.style.height = '180px';
				preview.style.fontFamily = 'monospace';
				preview.value = regText;
				preview.readOnly = true;

				dlgBody.append(pathRow, preview);

				showWin32Dialog(root, {
					title: 'Export Registry File',
					width: 460,
					body: dlgBody,
					buttons: [
						{
							label: 'Save .reg',
							isDefault: true,
							action: async (close) => {
								if (fsRef) {
									try {
										await fsRef.writeFile(pathInp.value.trim(), regText);
										close();
										showWin32MessageBox(root, 'Registry Editor', `Exported registry to ${pathInp.value.trim()}`);
										return;
									} catch (err) {
										showWin32MessageBox(
											root,
											'Registry Editor',
											`Export failed: ${err instanceof Error ? err.message : String(err)}`,
										);
										return;
									}
								}
								close();
							},
						},
						{ label: 'Close', action: (close) => close() },
					],
				});
			};

			const showImportDialog = (): void => {
				const dlgBody = document.createElement('div');
				dlgBody.style.display = 'flex';
				dlgBody.style.flexDirection = 'column';
				dlgBody.style.gap = '6px';
				const lbl = document.createElement('div');
				lbl.textContent = 'Paste Windows Registry Editor Version 5.00 (.reg) text:';
				const ta = document.createElement('textarea');
				ta.className = 'w32-textarea';
				ta.style.height = '160px';
				ta.style.fontFamily = 'monospace';
				ta.placeholder = 'Windows Registry Editor Version 5.00\n\n[HKEY_CURRENT_USER\\Software\\MyApp]\n"Setting"="Value"';
				dlgBody.append(lbl, ta);

				showWin32Dialog(root, {
					title: 'Import Registry File',
					width: 440,
					body: dlgBody,
					buttons: [
						{
							label: 'Import',
							isDefault: true,
							action: async (close) => {
								const count = registry.importRegText(ta.value);
								await persist();
								close();
								renderTree();
								renderValues();
								showWin32MessageBox(root, 'Registry Editor', `Imported ${count} registry value(s).`);
							},
						},
						{ label: 'Cancel', action: (close) => close() },
					],
				});
			};

			const reloadFromDisk = async (): Promise<void> => {
				const rt = await loadNtRuntime();
				fsRef = rt.fs;
				registry = rt.registry;
				renderTree();
				renderValues();
			};

			const menuBar = createWin32MenuBar(
				[
					{
						label: '&Registry',
						items: [
							{ label: '&Import Registry File...', action: showImportDialog },
							{ label: '&Export Registry File...', action: showExportDialog },
							{ separator: true },
							{ label: 'E&xit', action: () => w.close() },
						],
					},
					{
						label: '&Edit',
						items: [
							{
								label: '&Modify...',
								disabled: () => selectedKey === null || selectedValueName === null,
								action: () => {
									if (selectedKey && selectedValueName !== null) {
										openModifyValueDialog(
											selectedValueName,
											registry.queryValue(selectedKey, selectedValueName),
										);
									}
								},
							},
							{ separator: true },
							{ label: 'New &Key', disabled: () => selectedKey === null, action: openNewKeyDialog },
							{
								label: 'New &String Value',
								disabled: () => selectedKey === null,
								action: () => openNewValueDialog(RegValueType.REG_SZ),
							},
							{
								label: 'New &DWORD Value',
								disabled: () => selectedKey === null,
								action: () => openNewValueDialog(RegValueType.REG_DWORD),
							},
							{
								label: 'New &Expandable String Value',
								disabled: () => selectedKey === null,
								action: () => openNewValueDialog(RegValueType.REG_EXPAND_SZ),
							},
							{
								label: 'New &Binary Value',
								disabled: () => selectedKey === null,
								action: () => openNewValueDialog(RegValueType.REG_BINARY),
							},
							{ separator: true },
							{
								label: '&Delete',
								accel: 'Del',
								disabled: () => selectedKey === null,
								action: () => void deleteSelected(),
							},
							{
								label: '&Copy Key Name',
								disabled: () => selectedKey === null,
								action: () => {
									if (selectedKey && navigator.clipboard) {
										void navigator.clipboard.writeText(toFullDisplayPath(selectedKey)).catch(() => {});
									}
								},
							},
						],
					},
					{
						label: '&View',
						items: [
							{
								label: 'Status &Bar',
								checked: () => showStatusBar,
								action: () => {
									showStatusBar = !showStatusBar;
									statusBar.style.display = showStatusBar ? 'flex' : 'none';
								},
							},
							{ separator: true },
							{ label: '&Refresh', accel: 'F5', action: () => void reloadFromDisk() },
						],
					},
					{
						label: '&Favorites',
						items: [
							{
								label: 'CurrentVersion (Windows NT)',
								action: () => {
									const target = 'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion';
									expanded.add('HKLM');
									expanded.add('HKLM\\Software');
									expanded.add('HKLM\\Software\\Microsoft');
									expanded.add('HKLM\\Software\\Microsoft\\Windows NT');
									selectedKey = target;
									selectedValueName = null;
									renderTree();
									renderValues();
								},
							},
							{
								label: 'Wine Settings (HKCU\\Software\\Wine)',
								action: () => {
									const target = 'HKCU\\Software\\Wine';
									expanded.add('HKCU');
									expanded.add('HKCU\\Software');
									selectedKey = target;
									selectedValueName = null;
									renderTree();
									renderValues();
								},
							},
						],
					},
					{
						label: '&Help',
						items: [
							{
								label: '&About Registry Editor',
								action: () => {
									showWin32MessageBox(
										root,
										'About Registry Editor',
										'LiberNT / Wine Registry Editor (regedit)\nPorted to TypeScript for vibeOS\n\nReads and writes /home/user/.wine/system.reg and user.reg.',
									);
								},
							},
						],
					},
				],
				root,
			);

			const onKeyDown = (ev: KeyboardEvent): void => {
				if (ev.key === 'F5') {
					ev.preventDefault();
					void reloadFromDisk();
				} else if (ev.key === 'Delete' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
					ev.preventDefault();
					void deleteSelected();
				}
			};
			root.addEventListener('keydown', onKeyDown);

			root.append(menuBar.element, split, statusBar);
			w.content.appendChild(root);

			renderTree();
			renderValues();
			void reloadFromDisk();

			return () => {
				menuBar.destroy();
				root.removeEventListener('keydown', onKeyDown);
			};
		},
	});
}
