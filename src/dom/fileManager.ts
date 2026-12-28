// vibeOS file manager. Navigation and file actions follow the Thunar model.
// Browser-backed Dusk storage is not a native GVfs or GIO filesystem.
import type { DesktopAPI, DesktopWindow } from './types';
import { assetUrl, iconUrl } from './types';
import * as fs from './fsPromises';
import { getKernel } from './kernel';
import type { DesktopEntry } from './desktopEntry';
import { desktopEntryFromText } from './desktopEntry';
import { launchEntry, setIconImage } from './appRegistry';
import {
	openFilePropertiesDialog,
	openLauncherEditorDialog,
	openWithDialog,
} from './xfceLauncherDialog';
import {
	guestClipboardGet,
	guestClipboardSet,
	guestClipboardPasteMany,
	guestClipboardRemapPath,
} from './guestClipboard';
import { beginGuestDrag, endGuestDrag, isGuestDrag, guestDragEffect, dropGuestFiles } from './guestDrag';
import {
	ensureTrash,
	trashFiles,
	isInsideTrash,
	isTrashedEntry,
	moveToTrash,
	restoreFromTrash,
	permanentlyDeleteTrashed,
	emptyTrash,
	trashOriginalPath,
} from './trash';
import {
	VM_MOUNT_ROOT,
	isVmMountPath,
	isWin32ExecutableName,
	listMountedVmDisks,
	listVmDeviceEntries,
	registerAllWindowsVmDisks,
	registerPresetVmDisk,
	onMountedVmDisksChanged,
	openVmDiskFile,
	parseVmMountPath,
	type MountedVmDisk,
	type VmDiskDirEntry,
} from './vmDiskMount';
import { inferWindowsEraForVmMount, resolveInitialVmExeIcon } from './win32RunnerMeta';
import { loadExeIcon, peekExeIcon, type ExeIconRequest } from './vmExeIcons';
import { vibeBoxStore } from './vibebox/model';
import './fileManager.css';

type FileAction = {
	label: string;
	run: () => void | Promise<void>;
	disabled?: boolean;
	separator?: boolean;
	bold?: boolean;
};
type FileEntry = {
	name: string;
	path: string;
	directory: boolean;
	size: number;
	modified: number;
	originalPath?: string | null;
	desktopEntry?: DesktopEntry | null;
};
type SortBy = 'name' | 'size' | 'modified';

const home = '/home/user';
const workspace = home + '/workspace';
const folderIcon = 'places/24/folder.png';
const documentIcon = 'mimetypes/24/text-x-generic.png';
const binaryIcon = 'mimetypes/24/package-x-generic.png';
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', label = ''): HTMLElementTagNameMap[K] => {
	const result = document.createElement(tag);
	if (className) result.className = className;
	if (label) result.textContent = label;
	return result;
};
const button = (label: string, callback: () => void, className = ''): HTMLButtonElement => {
	const item = node('button', className, label);
	item.type = 'button';
	item.addEventListener('click', callback);
	return item;
};
const basename = (path: string): string => (path === '/' ? '/' : path.slice(path.lastIndexOf('/') + 1));
const parentOf = (path: string): string => fs.resolvePath('..', path);
const displaySize = (bytes: number): string =>
	bytes < 1024
		? bytes + ' B'
		: bytes < 1024 * 1024
			? (bytes / 1024).toFixed(1) + ' KiB'
			: (bytes / (1024 * 1024)).toFixed(1) + ' MiB';
const validateName = (value: string | null): string | null => {
	if (value === null) return null;
	const name = value.trim();
	if (
		!name ||
		name === '.' ||
		name === '..' ||
		name.length > 255 ||
		name.includes('/') ||
		name.includes('\\') ||
		/[\u0000-\u001f\u007f]/.test(name)
	)
		throw Error('The name must not contain slashes or control characters');
	return name;
};
const iconFor = (file: FileEntry): string =>
	file.directory
		? folderIcon
		: file.name.endsWith('.desktop') || isWin32ExecutableName(file.name)
			? 'mimetypes/24/application-x-executable.png'
			: /\.(txt|md|json|js|mjs|ts|css|html|xml|yml|yaml|sh|log|ini|cfg|inf)$/i.test(file.name)
				? documentIcon
				: binaryIcon;
const showError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// every row is this tall (.vo-files-row in fileManager.css); the list renders only the rows
// in view plus ROW_MARGIN on each side, so System32 (2,600 entries on Tiny 7) builds about
// 60 rows instead of all of them
const ROW_HEIGHT = 30;
const ROW_MARGIN = 12;
const LIST_PAD_TOP = 2;
const PE_ICON_RE = /\.(exe|scr|cpl)$/i;

// the drive icon a volume's own Windows shows: shell32 or imageres images copied from the VM
// disks into public/icons/windows-real (drive-sources.json); the desktop theme's for others
const vmDriveIcon = (mount: MountedVmDisk): string => {
	const kind = mount.volume.slotKind;
	const era = inferWindowsEraForVmMount(mount);
	const family = mount.osFamily;
	const windows = family !== 'linux' && family !== 'archlinux' && family !== 'debian' && family !== 'freebsd' && family !== 'kolibri' && family !== 'other' && family !== 'dos';
	const theme = kind === 'fda' ? 'devices/16/media-floppy.png' : kind === 'cdrom' ? 'devices/16/drive-optical.png' : 'devices/16/drive-harddisk.png';
	if (!windows) return iconUrl(theme);
	const real = (set: string, name: string): string => assetUrl(`/icons/windows-real/${set}/${name}.png`);
	switch (era) {
		case 'win31':
			return kind === 'hda' ? real('win31', 'hard-disk') : iconUrl(theme);
		case 'win95':
		case 'win98':
		case 'winme':
		case 'winnt4':
		case 'win2k':
		case 'winxp':
		case 'win10':
			// Windows 10: the shell32.dll images; its imageres.dll on the Tiny 10 disk is
			// CompactOS-compressed, which this NTFS reader does not decode
			return real(era, kind === 'fda' ? 'floppy-16' : kind === 'cdrom' ? 'cd-drive-16' : 'hard-disk-16');
		case 'win7':
		case 'win81':
		case 'win11':
			return real(
				era,
				kind === 'fda' ? 'floppy-16' : kind === 'cdrom' ? 'cd-drive-16' : mount.volume.primary ? 'system-drive-16' : 'hard-disk-16'
			);
		default:
			return iconUrl(theme);
	}
};

const listingSignature = (items: ReadonlyArray<Pick<VmDiskDirEntry, 'name' | 'size' | 'modified' | 'directory'>>): string =>
	items
		.map((e) => `${e.name}\u0000${e.directory ? 'd' : e.size}\u0000${Math.floor(e.modified / 1000)}`)
		.sort()
		.join('\u0001');

export const openFileManager = (api: DesktopAPI, startDirectory = workspace, previewFile?: string): DesktopWindow => {
	let disposed = false;
	let generation = 0;
	let location = fs.resolvePath(startDirectory);
	let pathHistory = [location];
	let historyCursor = 0;
	let selected: string | null = null;
	let selectedPaths = new Set<string>();
	let selectionAnchor: string | null = null;
	let entries: FileEntry[] = [];
	let sort: SortBy = 'name';
	let descending = false;
	let showHidden = false;
	let activeMenu: HTMLElement | null = null;
	let menuCleanup = () => {};
	return api.openWindow({
		title: 'File Manager',
		appId: 'file-manager',
		icon: iconUrl('apps/24/system-file-manager.png'),
		width: 820,
		height: 590,
		minWidth: 470,
		minHeight: 310,
		position: 'center',
		render(win) {
			let unsubscribeFiles = () => {};
			let batchMutations = 0;
			// the rows of the current listing in display order, and the ones in the DOM by index
			let shownRows: FileEntry[] = [];
			const renderedRows = new Map<number, HTMLButtonElement>();
			let drawnLocation = '';
			let windowFrame = 0;
			win.content.classList.add('vo-files-window');
			const root = node('div', 'vo-files');
			root.tabIndex = -1;
			const menubar = node('nav', 'vo-files-menubar');
			menubar.setAttribute('aria-label', 'File Manager menus');
			const toolbar = node('div', 'vo-files-toolbar');
			const toolIconButton = (icon: string, label: string, onClick: () => void): HTMLButtonElement => {
				const btn = button('', onClick, 'vo-files-tool');
				const img = node('img', 'vo-files-tool-icon');
				img.src = iconUrl(icon);
				img.alt = '';
				img.width = 16;
				img.height = 16;
				img.draggable = false;
				btn.appendChild(img);
				btn.title = label;
				btn.setAttribute('aria-label', label);
				return btn;
			};
			const goBack = toolIconButton('actions/16/go-previous.png', 'Back', () => void goHistory(-1));
			const goForward = toolIconButton('actions/16/go-next.png', 'Forward', () => void goHistory(1));
			const goUp = toolIconButton('actions/16/go-up.png', 'Up one directory', () => void navigate(parentOf(location)));
			const goHome = button('Home', () => void navigate(home), 'vo-files-tool');
			goHome.title = 'Home directory';
			const refreshButton = toolIconButton('actions/16/view-refresh.png', 'Refresh directory', () => void refresh());
			const address = node('input', 'vo-files-address');
			address.type = 'text';
			address.spellcheck = false;
			address.setAttribute('aria-label', 'Location');
			address.addEventListener('keydown', (event) => {
				if (event.key === 'Enter') {
					event.preventDefault();
					void navigate(address.value);
				}
			});
			const crumbs = node('div', 'vo-files-crumbs');
			toolbar.append(goBack, goForward, goUp, goHome, refreshButton, address);
			const main = node('div', 'vo-files-main');
			const sidebar = node('nav', 'vo-files-sidebar');
			sidebar.setAttribute('aria-label', 'Places');
			for (const [title, path, icon] of [
				['Home', home, 'places/16/folder-home.png'],
				['Desktop', home + '/Desktop', 'places/16/user-desktop.png'],
				['Workspace', workspace, 'places/16/folder-documents.png'],
				['Trash', trashFiles, 'places/16/user-trash.png'],
				['Root Filesystem', '/', 'places/16/folder-system.png'],
				['Temporary Files', '/tmp', 'places/16/folder.png'],
			] as const) {
				const place = button(
					title,
					() =>
						void run(async () => {
							if (path === trashFiles) await ensureTrash();
							await navigate(path);
						}),
					'vo-files-place'
				);
				const image = node('img');
				image.src = iconUrl(icon);
				image.alt = '';
				place.prepend(image);
				place.dataset.path = path;
				sidebar.append(place);
			}
			const devicesWrap = node('div', 'vo-files-devices');
			sidebar.append(devicesWrap);
			// Always list ALL VMs immediately under Devices (starting with all 17 Windows + ReactOS
			// editions in newest-to-oldest order) with distinct per-edition icons.
			const renderDevicesSidebar = (disks: MountedVmDisk[]): void => {
				devicesWrap.replaceChildren();
				const entries = listVmDeviceEntries(undefined, disks);
				if (entries.length === 0) return;
				devicesWrap.append(node('div', 'vo-files-sidebar-section', 'Devices'));
				for (const entry of entries) {
					const openDevice = (): void => {
						if (!entry.mounted && entry.vm) {
							registerPresetVmDisk(entry.vm);
						}
						void navigate(entry.mountPath);
					};
					const header = button('', openDevice, 'vo-files-place vo-files-device vo-files-vm');
					header.append(node('span', 'vo-files-place-label', entry.name));
					header.title = `${entry.name} (${entry.mountPath})`;
					const vmImg = node('img');
					vmImg.src = entry.iconUrl;
					vmImg.alt = '';
					vmImg.style.width = '16px';
					vmImg.style.height = '16px';
					vmImg.style.objectFit = 'contain';
					vmImg.style.imageRendering = 'pixelated';
					header.prepend(vmImg);
					header.dataset.vm = entry.vmId;
					header.dataset.path = entry.mountPath;
					if (location === entry.mountPath || location.startsWith(`${entry.mountPath}/`)) {
						header.classList.add('vo-selected');
					}
					const primary = entry.volumes.find((v) => v.volume.primary) ?? entry.volumes[0];
					if (primary?.isOpen && entry.volumes.length <= 1) {
						const eject = node('span', 'vo-files-eject', '⏏');
						eject.title = 'Eject ' + entry.name;
						eject.setAttribute('role', 'button');
						eject.addEventListener('click', (event) => {
							event.stopPropagation();
							const inside = location === primary.mountPath || location.startsWith(`${primary.mountPath}/`);
							primary.eject();
							if (inside) void navigate(VM_MOUNT_ROOT);
							report('Ejected ' + entry.name);
						});
						header.append(eject);
					}
					devicesWrap.append(header);
					if (entry.volumes.length > 1) {
						for (const disk of entry.volumes) {
							const devBtn = button('', () => void navigate(disk.mountPath), 'vo-files-place vo-files-device vo-files-volume');
							devBtn.append(node('span', 'vo-files-place-label', disk.volume.label));
							devBtn.title = `${disk.name}: ${disk.volume.label} (${disk.mountPath}), read-only`;
							const img = node('img');
							img.src = vmDriveIcon(disk);
							img.alt = '';
							img.style.width = '16px';
							img.style.height = '16px';
							img.style.objectFit = 'contain';
							devBtn.prepend(img);
							devBtn.dataset.path = disk.mountPath;
							if (location === disk.mountPath || location.startsWith(`${disk.mountPath}/`)) {
								devBtn.classList.add('vo-selected');
							}
							if (disk.isOpen) {
								const eject = node('span', 'vo-files-eject', '⏏');
								eject.title = 'Eject ' + disk.volume.label;
								eject.setAttribute('role', 'button');
								eject.addEventListener('click', (event) => {
									event.stopPropagation();
									const inside = location === disk.mountPath || location.startsWith(`${disk.mountPath}/`);
									disk.eject();
									if (inside) void navigate(VM_MOUNT_ROOT);
									report('Ejected ' + disk.name + ' ' + disk.volume.label);
								});
								devBtn.append(eject);
							}
							devicesWrap.append(devBtn);
						}
					}
				}
			};
			registerAllWindowsVmDisks();
			renderDevicesSidebar(listMountedVmDisks());
			const unsubscribeVmStore = vibeBoxStore.subscribe(() => {
				if (disposed) return;
				renderDevicesSidebar(listMountedVmDisks());
			});
			let shownMount: MountedVmDisk | undefined;
			const unsubscribeVmDisks = onMountedVmDisksChanged((disks) => {
				if (disposed) return;
				renderDevicesSidebar(disks);
				if (location === VM_MOUNT_ROOT) {
					void refresh();
					return;
				}
				const parsed = parseVmMountPath(location);
				if (!parsed) return;
				if (!parsed.mount) void navigate(VM_MOUNT_ROOT);
				// a disk opening or another volume joining changes nothing here; a new mount
				// object for this path (the VM started or stopped) does
				else if (parsed.mount !== shownMount) void refresh();
			});
			const panel = node('div', 'vo-files-panel');
			const header = node('div', 'vo-files-list-header');
			const headerName = button('Name', () => sortBy('name'));
			const headerSize = button('Size', () => sortBy('size'));
			const headerModified = button('Modified', () => sortBy('modified'));
			header.append(headerName, headerSize, headerModified);
			const list = node('div', 'vo-files-list');
			const spacer = node('div', 'vo-files-spacer');
			list.append(spacer);
			list.setAttribute('role', 'listbox');
			list.setAttribute('aria-label', 'Files and folders');
			list.setAttribute('aria-multiselectable', 'true');
			const status = node('div', 'vo-files-status');
			status.setAttribute('role', 'status');
			panel.append(crumbs, header, list);
			// the side pane and the list share a GtkPaned in Thunar: labels ellipsize at the end
			// (thunar-shortcuts-view.c) and dragging the handle widens the pane for long names
			const paneHandle = node('div', 'vo-files-pane-handle');
			paneHandle.setAttribute('role', 'separator');
			paneHandle.setAttribute('aria-orientation', 'vertical');
			const PANE_KEY = 'vibeos.fileManager.sidePaneWidth';
			const setPaneWidth = (width: number): void => {
				sidebar.style.flexBasis = Math.max(110, Math.min(420, Math.round(width))) + 'px';
			};
			try {
				const saved = Number(localStorage.getItem(PANE_KEY));
				if (saved > 0) setPaneWidth(saved);
			} catch {
				// no storage: the default width
			}
			paneHandle.addEventListener('pointerdown', (event) => {
				event.preventDefault();
				paneHandle.setPointerCapture(event.pointerId);
				const startX = event.clientX;
				const startWidth = sidebar.getBoundingClientRect().width;
				const move = (ev: PointerEvent): void => setPaneWidth(startWidth + ev.clientX - startX);
				const up = (): void => {
					paneHandle.removeEventListener('pointermove', move);
					try {
						localStorage.setItem(PANE_KEY, String(Math.round(sidebar.getBoundingClientRect().width)));
					} catch {
						// the width lasts for this window only
					}
				};
				paneHandle.addEventListener('pointermove', move);
				paneHandle.addEventListener('pointerup', up, { once: true });
				paneHandle.addEventListener('pointercancel', up, { once: true });
			});
			main.append(sidebar, paneHandle, panel);
			root.append(menubar, toolbar, main, status);
			win.content.append(root);

			const report = (text: string): void => {
				if (!disposed) status.textContent = text;
			};
			const run = async (action: () => void | Promise<void>): Promise<void> => {
				try {
					await action();
				} catch (error) {
					report(showError(error));
				}
			};
			const dropInto = async (event: DragEvent, directory: string): Promise<void> => {
				if (!isGuestDrag(event) || isInsideTrash(directory) || isVmMountPath(directory)) return;
				event.preventDefault();
				event.stopPropagation();
				const effect = guestDragEffect(event);
				batchMutations++;
				try {
					const paths = await dropGuestFiles(event, directory);
					await refresh();
					report(
						(effect === 'copy' ? 'Copied ' : 'Moved ') + paths.length + ' guest item(s) into ' + directory
					);
				} catch (error) {
					report(showError(error));
				} finally {
					batchMutations--;
				}
			};
			const installDropTarget = (element: HTMLElement, getDirectory: () => string | null): void => {
				element.addEventListener('dragover', (event) => {
					const directory = getDirectory();
					// VM disks are read-only (vmDiskMount.ts): no drop cursor over them
					if (!directory || isInsideTrash(directory) || isVmMountPath(directory) || !isGuestDrag(event)) return;
					event.preventDefault();
					event.stopPropagation();
					if (event.dataTransfer) event.dataTransfer.dropEffect = guestDragEffect(event);
					element.classList.add('vo-files-drop-target');
				});
				element.addEventListener('dragleave', (event) => {
					if (!(event.relatedTarget instanceof Node) || !element.contains(event.relatedTarget))
						element.classList.remove('vo-files-drop-target');
				});
				element.addEventListener('drop', (event) => {
					element.classList.remove('vo-files-drop-target');
					const directory = getDirectory();
					if (directory) void dropInto(event, directory);
				});
			};
			const changed = (): void => {
				window.dispatchEvent(new Event('vibeos:files-changed'));
			};
			const dismiss = (): void => {
				activeMenu?.remove();
				activeMenu = null;
			};
			const closeMenusOnClick = (event: PointerEvent): void => {
				if (!activeMenu || !(event.target instanceof Node)) return;
				if (!activeMenu.contains(event.target) && !menubar.contains(event.target)) dismiss();
			};
			menuCleanup = () => document.removeEventListener('pointerdown', closeMenusOnClick, true);
			document.addEventListener('pointerdown', closeMenusOnClick, true);
			const menuAt = (actions: FileAction[], x: number, y: number): void => {
				dismiss();
				const popup = node('div', 'vo-files-popup');
				popup.setAttribute('role', 'menu');
				for (const item of actions) {
					if (item.separator) {
						popup.append(node('div', 'vo-files-separator'));
						continue;
					}
					const control = button(
						item.label,
						() => {
							dismiss();
							void run(item.run);
						},
						item.bold ? 'vo-files-menu-item vo-bold' : 'vo-files-menu-item'
					);
					control.disabled = item.disabled === true;
					control.setAttribute('role', 'menuitem');
					popup.append(control);
				}
				root.append(popup);
				const bounds = root.getBoundingClientRect();
				const width = popup.offsetWidth;
				const height = popup.offsetHeight;
				popup.style.left = Math.max(0, Math.min(x - bounds.left, bounds.width - width)) + 'px';
				popup.style.top = Math.max(0, Math.min(y - bounds.top, bounds.height - height)) + 'px';
				activeMenu = popup;
			};
			installDropTarget(list, () => location);
			sidebar.querySelectorAll<HTMLElement>('.vo-files-place').forEach((place) => {
				installDropTarget(place, () => place.dataset.path ?? null);
			});
			const visibleEntries = (): FileEntry[] =>
				entries
					.filter((item) => showHidden || !item.name.startsWith('.'))
					.sort((left, right) => {
						if (left.directory !== right.directory) return left.directory ? -1 : 1;
						const cmp =
							sort === 'name'
								? left.name.localeCompare(right.name, undefined, { numeric: true })
								: sort === 'size'
									? left.size - right.size
									: left.modified - right.modified;
						return descending ? -cmp : cmp;
					});
			const selection = (): FileEntry[] => visibleEntries().filter((entry) => selectedPaths.has(entry.path));
			const updateSelectionDisplay = (): void => {
				list.querySelectorAll<HTMLButtonElement>('.vo-files-row').forEach((row) => {
					const active = selectedPaths.has(row.dataset.path ?? '');
					row.classList.toggle('vo-selected', active);
					row.setAttribute('aria-selected', String(active));
				});
				const count = selectedPaths.size;
				report((count ? count + ' selected, ' : '') + visibleEntries().length + ' items in ' + location);
			};
			const setSelection = (paths: Iterable<string>, lead: string | null, anchor = lead): void => {
				selectedPaths = new Set(paths);
				selected = lead && selectedPaths.has(lead) ? lead : ([...selectedPaths][0] ?? null);
				selectionAnchor = anchor;
				updateSelectionDisplay();
			};
			const selectEntry = (path: string, add: boolean, range: boolean): void => {
				if (range) {
					const visible = visibleEntries().map((entry) => entry.path);
					const from = visible.indexOf(selectionAnchor ?? selected ?? path);
					const to = visible.indexOf(path);
					if (from >= 0 && to >= 0) {
						const paths = add ? new Set(selectedPaths) : new Set<string>();
						for (const next of visible.slice(Math.min(from, to), Math.max(from, to) + 1)) paths.add(next);
						setSelection(paths, path, selectionAnchor ?? visible[from]);
						return;
					}
				}
				if (add) {
					const paths = new Set(selectedPaths);
					if (paths.has(path)) paths.delete(path);
					else paths.add(path);
					setSelection(paths, paths.has(path) ? path : ([...paths][0] ?? null), path);
					return;
				}
				setSelection([path], path);
			};
			const selectAll = (): void => {
				const visible = visibleEntries().map((entry) => entry.path);
				setSelection(visible, selected && visible.includes(selected) ? selected : (visible[0] ?? null));
			};
			const invertSelection = (): void => {
				const inverse = visibleEntries()
					.map((entry) => entry.path)
					.filter((path) => !selectedPaths.has(path));
				setSelection(inverse, inverse[0] ?? null);
			};
			const refresh = async (): Promise<void> => {
				const current = ++generation;
				try {
					if (location === VM_MOUNT_ROOT) {
						// stopped VMs list too, read from their disk images
						registerAllWindowsVmDisks();
						const disks = listMountedVmDisks();
						if (disposed || current !== generation) return;
						entries = disks.map((disk) => ({
							name: disk.vmId,
							path: disk.mountPath,
							directory: true,
							size: 0,
							modified: 0,
						}));
						selectedPaths = new Set(
							entries.filter((entry) => selectedPaths.has(entry.path)).map((entry) => entry.path)
						);
						if (!selected || !selectedPaths.has(selected)) selected = [...selectedPaths][0] ?? null;
						if (selectionAnchor && !entries.some((entry) => entry.path === selectionAnchor))
							selectionAnchor = selected;
						draw();
						return;
					}
					const vmLoc = parseVmMountPath(location);
					if (vmLoc) {
						if (!vmLoc.mount) {
							// the VM went away (deleted while open): back to the VM list
							void navigate(VM_MOUNT_ROOT);
							return;
						}
						const mount = vmLoc.mount;
						shownMount = mount;
						const apply = (vmEntries: VmDiskDirEntry[]): void => {
							entries = vmEntries.map((item) => ({
								name: item.name,
								path: item.path,
								directory: item.directory,
								size: item.size,
								modified: item.modified,
							}));
							selectedPaths = new Set(
								entries.filter((entry) => selectedPaths.has(entry.path)).map((entry) => entry.path)
							);
							if (!selected || !selectedPaths.has(selected)) selected = [...selectedPaths][0] ?? null;
							if (selectionAnchor && !entries.some((entry) => entry.path === selectionAnchor))
								selectionAnchor = selected;
							draw();
						};
						// the pre-baked index of the base image paints at once; the exact listing,
						// with what the guest wrote, replaces it when it differs
						const quick = await mount.listDir(vmLoc.relPath, { fast: true });
						if (disposed || current !== generation) return;
						apply(quick);
						if (mount.mayDifferFromIndex) {
							const exact = await mount.listDir(vmLoc.relPath);
							if (disposed || current !== generation) return;
							if (listingSignature(exact) !== listingSignature(quick)) apply(exact);
						}
						return;
					}
					const items = await fs.readdir(location, { withFileTypes: true });
					const files = new Array<FileEntry | null>(items.length).fill(null);
					let next = 0;
					await Promise.all(
						Array.from({ length: Math.min(4, items.length) }, async () => {
							while (next < items.length) {
								const index = next++;
								if (disposed || current !== generation) return;
								const item = items[index];
								const path = fs.resolvePath(item.name, location);
								try {
									const info = await fs.stat(path);
									let desktopEntry: DesktopEntry | null = null;
									if (!info.isDirectory() && item.name.endsWith('.desktop')) {
										try {
											const bytes = await fs.readFile(path);
											desktopEntry = desktopEntryFromText(
												item.name,
												path,
												new TextDecoder().decode(bytes),
												navigator.language || 'en'
											);
										} catch {}
									}
									files[index] = {
										name: item.name,
										path,
										directory: info.isDirectory(),
										size: info.size,
										modified: info.mtimeMs,
										originalPath: isTrashedEntry(path) ? await trashOriginalPath(path) : null,
										desktopEntry,
									};
								} catch (error) {
									// An entry may disappear between readdir and stat when a
									// terminal or another File Manager window moves it.
									const code = (error as { code?: unknown })?.code;
									if (code !== 'ENOENT' && !showError(error).includes('ENOENT')) throw error;
								}
							}
						})
					);
					if (disposed || current !== generation) return;
					entries = files.filter((entry): entry is FileEntry => entry !== null);
					selectedPaths = new Set(
						entries.filter((entry) => selectedPaths.has(entry.path)).map((entry) => entry.path)
					);
					if (!selected || !selectedPaths.has(selected)) selected = [...selectedPaths][0] ?? null;
					if (selectionAnchor && !entries.some((entry) => entry.path === selectionAnchor))
						selectionAnchor = selected;
					draw();
				} catch (error) {
					if (!disposed && current === generation) {
						// Keep the last good listing if OPFS is temporarily busy.
						report(showError(error));
					}
				}
			};
			const navigate = async (next: string, useHistory = false): Promise<void> => {
				try {
					const resolved = fs.resolvePath(next, location);
					if (resolved === VM_MOUNT_ROOT) {
						// Virtual directory listing all running VM disk mounts.
					} else if (isVmMountPath(resolved)) {
						let parsed = parseVmMountPath(resolved);
						if (parsed && !parsed.mount) {
							registerAllWindowsVmDisks();
							parsed = parseVmMountPath(resolved);
						}
						if (!parsed?.mount) throw Error('VM disk not mounted: ' + resolved);
						const info = await parsed.mount.stat(parsed.relPath, { fast: true });
						if (!info.isDirectory) throw Error('Not a directory: ' + resolved);
					} else {
						const info = await fs.stat(resolved);
						if (!info.isDirectory()) throw Error('Not a directory: ' + resolved);
					}
					location = resolved;
					selected = null;
					selectedPaths.clear();
					selectionAnchor = null;
					if (!useHistory) {
						pathHistory = pathHistory.slice(0, historyCursor + 1);
						pathHistory.push(location);
						historyCursor = pathHistory.length - 1;
					}
					await refresh();
				} catch (error) {
					report(showError(error));
				}
			};
			const goHistory = async (delta: number): Promise<void> => {
				const index = historyCursor + delta;
				if (index < 0 || index >= pathHistory.length) return;
				historyCursor = index;
				await navigate(pathHistory[index], true);
			};
			const sortBy = (field: SortBy): void => {
				if (sort === field) descending = !descending;
				else {
					sort = field;
					descending = false;
				}
				draw();
			};
			const uniquePath = async (base: string): Promise<string> => {
				const name = basename(base);
				const parent = parentOf(base);
				for (let suffix = 1; suffix < 1000; suffix++) {
					const candidate = fs.resolvePath(
						'Copy ' + (suffix === 1 ? '' : suffix + ' ') + 'of ' + name,
						parent
					);
					if (!(await fsExists(candidate))) return candidate;
				}
				throw Error('Cannot find an unused duplicate filename');
			};
			const newEntry = async (directory: boolean): Promise<void> => {
				if (isInsideTrash(location)) throw Error('Restore a folder before creating files inside Trash');
				const name = validateName(
					prompt(
						directory ? 'Name of new folder' : 'Name of new empty file',
						directory ? 'New Folder' : 'New File'
					)
				);
				if (!name) return;
				const path = fs.resolvePath(name, location);
				if (await fsExists(path)) throw Error('Already exists: ' + name);
				if (directory) await fs.mkdir(path);
				else await fs.writeFile(path, '', { flag: 'wx' });
				await refresh();
				changed();
				setSelection([path], path);
			};
			const fsExists = async (path: string): Promise<boolean> => {
				return (await getKernel()).fs.exists(path);
			};
			const renameEntry = async (): Promise<void> => {
				if (!selected || selectedPaths.size !== 1) return;
				if (isInsideTrash(location)) throw Error('Restore an item before renaming it');
				const from = selected;
				const name = validateName(prompt('Rename file or folder', basename(from)));
				if (!name || name === basename(from)) return;
				const to = fs.resolvePath(name, parentOf(from));
				if (await fsExists(to)) throw Error('Already exists: ' + name);
				await fs.rename(from, to);
				guestClipboardRemapPath(from, to);
				selected = to;
				selectedPaths = new Set([to]);
				selectionAnchor = to;
				await refresh();
				changed();
			};
			const applyToSelection = async (
				paths: string[],
				action: (path: string) => Promise<unknown>,
				removeCompleted = true
			): Promise<number> => {
				let count = 0;
				batchMutations++;
				try {
					for (const path of paths) {
						await action(path);
						count++;
					}
				} finally {
					batchMutations--;
					if (count) {
						if (removeCompleted) {
							for (const path of paths.slice(0, count)) selectedPaths.delete(path);
							if (!selected || !selectedPaths.has(selected)) selected = [...selectedPaths][0] ?? null;
						}
						await refresh();
						changed();
					}
				}
				return count;
			};
			const deleteEntry = async (): Promise<void> => {
				const paths = selection().map((entry) => entry.path);
				if (!paths.length) return;
				const label = paths.length === 1 ? basename(paths[0]) : paths.length + ' selected items';
				if (!confirm('Permanently delete ' + label + '? This cannot be undone.')) return;
				const count = await applyToSelection(paths, async (path) => {
					if (isTrashedEntry(path)) await permanentlyDeleteTrashed(path);
					else await fs.rm(path, { recursive: true });
					guestClipboardRemapPath(path, null);
				});
				report('Permanently deleted ' + count + ' item' + (count === 1 ? '' : 's'));
			};
			const trashEntry = async (): Promise<void> => {
				const paths = selection().map((entry) => entry.path);
				if (!paths.length || isInsideTrash(location)) return;
				const count = await applyToSelection(paths, async (path) => {
					await moveToTrash(path);
					guestClipboardRemapPath(path, null);
				});
				report('Moved ' + count + ' item' + (count === 1 ? '' : 's') + ' to Trash');
			};
			const restoreEntry = async (): Promise<void> => {
				const files = selection();
				if (!files.length || files.some((entry) => !isTrashedEntry(entry.path) || !entry.originalPath)) return;
				const count = await applyToSelection(
					files.map((entry) => entry.path),
					async (path) => {
						const restored = await restoreFromTrash(path);
						guestClipboardRemapPath(path, restored);
					}
				);
				report('Restored ' + count + ' item' + (count === 1 ? '' : 's'));
			};
			const emptyTrashEntry = async (): Promise<void> => {
				await ensureTrash();
				if (!(await fs.readdir(trashFiles)).length) {
					report('Trash is already empty');
					return;
				}
				if (!confirm('Permanently delete all files in Trash? This cannot be undone.')) return;
				const removed = await emptyTrash();
				guestClipboardRemapPath(trashFiles, null);
				selected = null;
				selectedPaths.clear();
				await refresh();
				changed();
				report('Permanently deleted ' + removed + ' Trash item' + (removed === 1 ? '' : 's'));
			};
			const copyOrCut = (cut: boolean): void => {
				const paths = selection().map((entry) => entry.path);
				if (!paths.length) return;
				if (cut && isInsideTrash(location)) {
					report('Use Restore to move an item out of Trash');
					return;
				}
				guestClipboardSet({ path: paths[0], paths, cut });
				report((cut ? 'Cut ' : 'Copied ') + paths.length + ' item' + (paths.length === 1 ? '' : 's'));
			};
			const paste = async (): Promise<void> => {
				if (isInsideTrash(location)) throw Error('Cannot paste files into Trash');
				if (!guestClipboardGet()) return;
				const pasted = await guestClipboardPasteMany(location);
				selectedPaths = new Set(pasted);
				selected = pasted[0] ?? null;
				selectionAnchor = selected;
				await refresh();
				changed();
				report('Pasted ' + pasted.length + ' item' + (pasted.length === 1 ? '' : 's'));
			};
			const duplicate = async (): Promise<void> => {
				const paths = selection().map((entry) => entry.path);
				if (!paths.length) return;
				if (isInsideTrash(location)) throw Error('Restore an item before duplicating it');
				const created: string[] = [];
				try {
					for (const path of paths) {
						const to = await uniquePath(path);
						await fs.cp(path, to, { recursive: true, force: false, errorOnExist: true });
						created.push(to);
					}
				} finally {
					if (created.length) {
						selectedPaths = new Set(created);
						selected = created[0];
						selectionAnchor = selected;
						await refresh();
						changed();
					}
				}
				report('Duplicated ' + created.length + ' item' + (created.length === 1 ? '' : 's'));
			};
			const properties = async (path = selected ?? location): Promise<void> => {
				await openFilePropertiesDialog(api, path, () => void refresh());
			};
			const selectionProperties = async (): Promise<void> => {
				const files = selection();
				if (files.length <= 1) {
					await properties(files[0]?.path ?? location);
					return;
				}
				const box = node('div', 'vo-files-properties');
				const panel = node('section', 'vo-files-properties-dialog');
				panel.append(node('h3', '', 'Properties'));
				for (const [label, value] of [
					['Selected items', String(files.length)],
					['Folders', String(files.filter((file) => file.directory).length)],
					['Files', String(files.filter((file) => !file.directory).length)],
					['Size of selected files', displaySize(files.reduce((total, file) => total + file.size, 0))],
					['Location', location],
				] as const) {
					const row = node('p');
					row.append(node('strong', '', label + ': '), document.createTextNode(value));
					panel.append(row);
				}
				panel.append(button('Close', () => box.remove(), 'vo-files-dialog-close'));
				box.append(panel);
				root.append(box);
			};
			const openEntry = async (file = entries.find((entry) => entry.path === selected)): Promise<void> => {
				if (!file) return;
				if (file.directory) {
					await navigate(file.path);
					return;
				}
				const vmParsed = parseVmMountPath(file.path);
				if (vmParsed?.mount) {
					await openVmDiskFile(api, vmParsed.mount, vmParsed.relPath);
					return;
				}
				if (file.desktopEntry) {
					await launchEntry(file.desktopEntry);
					return;
				}
				if (file.size > 1024 * 1024) throw Error('Preview limited to files under 1 MiB');
				const data = await fs.readFile(file.path);
				if (data.some((byte) => byte === 0)) {
					await properties(file.path);
					return;
				}
				const viewer = node('div', 'vo-files-properties');
				const panel = node('section', 'vo-files-file-preview');
				panel.append(node('h3', '', file.name));
				const content = node('pre', '', new TextDecoder().decode(data));
				panel.append(
					content,
					button('Close', () => viewer.remove(), 'vo-files-dialog-close')
				);
				viewer.append(panel);
				root.append(viewer);
			};
			const menuActions = (path: string | null): FileAction[] => {
				if (path && !selectedPaths.has(path)) setSelection([path], path);
				const files = selection();
				const multiple = files.length > 1;
				const file = entries.find((entry) => entry.path === selected);
				const inTrash = isInsideTrash(location);
				const inVmDisk = isVmMountPath(location);
				const actions: FileAction[] = [];
				if (file) {
					const vmFile = parseVmMountPath(file.path);
					if (vmFile?.mount && !file.directory) {
						const mount = vmFile.mount;
						const relPath = vmFile.relPath;
						const stageAndOpenWith = async (): Promise<void> => {
							const stageDir = `/tmp/vm-open/${mount.vmId}`;
							await fs.mkdir(stageDir, { recursive: true });
							const stagedPath = `${stageDir}/${file.name}`;
							const bytes = await mount.readFile(relPath);
							await fs.writeFile(stagedPath, bytes);
							await openWithDialog(api, stagedPath);
						};
						if (!multiple && isWin32ExecutableName(file.name)) {
							actions.push({
								label: 'Run with vibeDOS',
								bold: true,
								run: () => void openVmDiskFile(api, mount, relPath),
							});
							actions.push({ label: 'Open With...', run: stageAndOpenWith });
						} else if (!multiple) {
							actions.push({
								label: 'Open',
								bold: true,
								run: () => void openVmDiskFile(api, mount, relPath),
							});
							actions.push({ label: 'Open With...', run: stageAndOpenWith });
						}
						return actions;
					}
					if (!multiple) actions.push({ label: 'Open', run: () => openEntry(file) });
					if (!multiple && !file.directory)
						actions.push({ label: 'Open With...', run: () => openWithDialog(api, file.path) });
					if (!multiple && !file.directory && file.name.endsWith('.desktop') && !inTrash)
						actions.push({
							label: 'Edit Launcher...',
							run: () =>
								void openLauncherEditorDialog({
									api,
									mode: 'edit',
									filePath: file.path,
									onSaved: () => void refresh(),
								}),
						});
					if (file.directory && !multiple)
						actions.push({
							label: 'Open in New Window',
							run: () => {
								openFileManager(api, file.path);
							},
						});
					if (inVmDisk) return actions;
					actions.push({ label: '', run: () => {}, separator: true });
					actions.push({ label: 'Cut', run: () => copyOrCut(true), disabled: inTrash });
					actions.push({ label: 'Copy', run: () => copyOrCut(false) });
					actions.push({ label: 'Rename...', run: renameEntry, disabled: inTrash || multiple });
					actions.push({ label: 'Duplicate', run: duplicate, disabled: inTrash });
					if (inTrash)
						actions.push({
							label: 'Restore',
							run: restoreEntry,
							disabled: files.some((entry) => !isTrashedEntry(entry.path) || !entry.originalPath),
						});
					else if (!inTrash) actions.push({ label: 'Move to Trash', run: trashEntry });
					actions.push({ label: 'Delete Permanently', run: deleteEntry });
					actions.push({ label: 'Properties...', run: selectionProperties });
				} else {
					if (!inTrash && !inVmDisk) {
						actions.push({
							label: 'Create Launcher...',
							run: () =>
								void openLauncherEditorDialog({
									api,
									mode: 'create-launcher',
									directory: location,
									onSaved: () => void refresh(),
								}),
						});
						actions.push({
							label: 'Create URL Link...',
							run: () =>
								void openLauncherEditorDialog({
									api,
									mode: 'create-link',
									directory: location,
									onSaved: () => void refresh(),
								}),
						});
						actions.push({ label: 'Create Folder...', run: () => newEntry(true) });
						actions.push({ label: 'Create Empty File...', run: () => newEntry(false) });
						actions.push({ label: 'Paste', run: paste, disabled: !guestClipboardGet() });
					} else if (inTrash) actions.push({ label: 'Empty Trash...', run: emptyTrashEntry });
					actions.push({ label: '', run: () => {}, separator: true });
					actions.push({ label: 'Refresh', run: refresh });
					actions.push({ label: 'Properties...', run: () => properties(location) });
				}
				return actions;
			};
			const rowSignature = (file: FileEntry): string =>
				`${file.path}\u0000${file.directory ? 'd' : file.size}\u0000${Math.floor(file.modified / 1000)}\u0000${file.originalPath ?? ''}\u0000${isInsideTrash(location) ? 't' : ''}`;
			const rowIcon = (file: FileEntry, row: HTMLElement): HTMLImageElement => {
				// a fixed 22x22 slot (the .vo-files-row-name img size) holds the type icon from
				// the first paint; program icons replace it when their read finishes
				const icon = node('img');
				icon.width = 22;
				icon.height = 22;
				icon.decoding = 'async';
				icon.draggable = false;
				icon.alt = '';
				const desktopIcon = file.desktopEntry?.icon?.trim();
				const vmFile = !file.directory ? parseVmMountPath(file.path) : null;
				if (desktopIcon) {
					if (/^(?:https?:|data:|blob:)/i.test(desktopIcon)) icon.src = desktopIcon;
					else if (desktopIcon.startsWith('/')) icon.src = assetUrl(desktopIcon);
					else setIconImage(icon, desktopIcon);
				} else if (vmFile?.mount && (isWin32ExecutableName(file.name) || PE_ICON_RE.test(file.name))) {
					const mount = vmFile.mount;
					const relPath = vmFile.relPath;
					const resolved = resolveInitialVmExeIcon(mount, relPath);
					if (resolved.isRealPeIcon || !PE_ICON_RE.test(file.name)) {
						icon.src = iconUrl(resolved.icon);
					} else {
						const request: ExeIconRequest = {
							diskId: mount.diskId,
							relPath,
							size: file.size,
							mtimeMs: file.modified,
							source: { size: file.size, readRange: (offset, length) => mount.readFileRange(relPath, offset, length) },
							wanted: () => row.isConnected,
							prebuilt: mount.prebuiltIcon ? () => mount.prebuiltIcon!(relPath) : undefined,
						};
						const known = peekExeIcon(request);
						icon.src = known ?? iconUrl(resolved.icon);
						if (known === undefined) {
							void loadExeIcon(request).then((url) => {
								if (url && !disposed && icon.isConnected) icon.src = url;
							});
						}
					}
				} else {
					icon.src = iconUrl(iconFor(file));
				}
				return icon;
			};
			const createRow = (file: FileEntry, index: number): HTMLButtonElement => {
				const row = node('button', 'vo-files-row');
				row.type = 'button';
				row.setAttribute('role', 'option');
				row.dataset.path = file.path;
				row.dataset.index = String(index);
				row.dataset.sig = rowSignature(file);
				if (index % 2 === 1) row.classList.add('vo-alt');
				row.style.transform = `translateY(${index * ROW_HEIGHT}px)`;
				if (file.directory) row.dataset.directory = 'true';
				row.draggable = !isInsideTrash(location);
				row.setAttribute('aria-selected', String(selectedPaths.has(file.path)));
				if (selectedPaths.has(file.path)) row.classList.add('vo-selected');
				const first = node('span', 'vo-files-row-name');
				first.append(rowIcon(file, row), node('span', '', file.originalPath ? basename(file.originalPath) : file.name));
				row.append(
					first,
					node('span', '', file.directory ? 'Folder' : displaySize(file.size)),
					node('span', '', Number.isFinite(file.modified) && file.modified > 0 ? new Date(file.modified).toLocaleString() : '')
				);
				row.addEventListener('click', (event) => {
					selectEntry(file.path, event.ctrlKey || event.metaKey, event.shiftKey);
				});
				row.addEventListener('dblclick', () => void run(() => openEntry(file)));
				row.addEventListener('dragstart', (event) => {
					if (isInsideTrash(location)) {
						event.preventDefault();
						return;
					}
					if (!selectedPaths.has(file.path)) setSelection([file.path], file.path);
					beginGuestDrag(
						event,
						selection().map((entry) => entry.path)
					);
				});
				row.addEventListener('dragend', () => {
					endGuestDrag();
					root.querySelectorAll('.vo-files-drop-target').forEach((target) =>
						target.classList.remove('vo-files-drop-target')
					);
				});
				if (file.directory) installDropTarget(row, () => file.path);
				row.addEventListener('contextmenu', (event) => {
					event.preventDefault();
					event.stopPropagation();
					if (!selectedPaths.has(file.path)) setSelection([file.path], file.path);
					menuAt(menuActions(file.path), event.clientX, event.clientY);
				});
				return row;
			};
			// keeps the DOM to the rows in view plus ROW_MARGIN above and below
			const renderWindow = (): void => {
				windowFrame = 0;
				const top = Math.max(0, list.scrollTop - LIST_PAD_TOP);
				const height = list.clientHeight || 600;
				const first = Math.max(0, Math.floor(top / ROW_HEIGHT) - ROW_MARGIN);
				const last = Math.min(shownRows.length - 1, Math.ceil((top + height) / ROW_HEIGHT) + ROW_MARGIN);
				for (const [index, row] of renderedRows) {
					// a redraw keeps the rows whose entry did not change, and their loaded icons
					const entry = shownRows[index];
					if (index < first || index > last || !entry || rowSignature(entry) !== row.dataset.sig) {
						row.remove();
						renderedRows.delete(index);
					}
				}
				const fragment = document.createDocumentFragment();
				for (let index = first; index <= last; index++) {
					if (renderedRows.has(index)) continue;
					const row = createRow(shownRows[index], index);
					renderedRows.set(index, row);
					fragment.append(row);
				}
				spacer.append(fragment);
			};
			const scheduleWindow = (): void => {
				if (!windowFrame) windowFrame = requestAnimationFrame(renderWindow);
			};
			list.addEventListener('scroll', scheduleWindow, { passive: true });
			const resizeWatch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(scheduleWindow);
			resizeWatch?.observe(list);
			// the row of a path, rendered on demand when it is scrolled out of the window
			const rowFor = (path: string): HTMLButtonElement | null => {
				const index = shownRows.findIndex((entry) => entry.path === path);
				if (index < 0) return null;
				const rowTop = LIST_PAD_TOP + index * ROW_HEIGHT;
				if (rowTop < list.scrollTop) list.scrollTop = rowTop;
				else if (rowTop + ROW_HEIGHT > list.scrollTop + list.clientHeight)
					list.scrollTop = rowTop + ROW_HEIGHT - list.clientHeight;
				renderWindow();
				return renderedRows.get(index) ?? null;
			};
			const draw = (): void => {
				win.setTitle((location === trashFiles ? 'Trash' : basename(location)) + ' - File Manager');
				address.value = location;
				goBack.disabled = historyCursor === 0;
				goForward.disabled = historyCursor >= pathHistory.length - 1;
				goUp.disabled = location === '/';
				crumbs.replaceChildren();
				let crumbPath = '/';
				for (const [index, name] of ['', ...location.split('/').filter(Boolean)].entries()) {
					if (index) crumbPath = fs.resolvePath(name, crumbPath);
					const path = crumbPath;
					const crumb = button(index ? name : 'Filesystem', () => void navigate(path), 'vo-files-crumb');
					if (path === location) crumb.classList.add('vo-selected');
					crumbs.append(crumb);
				}
				sidebar
					.querySelectorAll<HTMLButtonElement>('button')
					.forEach((place) => {
						const p = place.dataset.path ?? '';
						const active = place.classList.contains('vo-files-device')
							? location === p || location.startsWith(`${p}/`)
							: p === location;
						place.classList.toggle('vo-selected', active);
					});
				const visible = visibleEntries();
				const displayedPaths = new Set(visible.map((entry) => entry.path));
				selectedPaths = new Set([...selectedPaths].filter((path) => displayedPaths.has(path)));
				if (!selected || !selectedPaths.has(selected)) selected = [...selectedPaths][0] ?? null;
				if (selectionAnchor && !displayedPaths.has(selectionAnchor)) selectionAnchor = selected;
				shownRows = visible;
				spacer.style.height = visible.length * ROW_HEIGHT + 'px';
				if (drawnLocation !== location) {
					drawnLocation = location;
					list.scrollTop = 0;
				}
				renderWindow();
				updateSelectionDisplay();
			};
			list.addEventListener('click', (event) => {
				if (event.target === list || event.target === spacer) setSelection([], null);
			});
			list.addEventListener('contextmenu', (event) => {
				if (event.target instanceof Element && event.target.closest('.vo-files-row')) return;
				event.preventDefault();
				setSelection([], null);
				menuAt(menuActions(null), event.clientX, event.clientY);
			});
			const openMenubar = (event: MouseEvent, kind: string): void => {
				const anchor = event.currentTarget as HTMLElement;
				const bounds = anchor.getBoundingClientRect();
				const target = entries.find((entry) => entry.path === selected);
				const menus: Record<string, FileAction[]> = {
					File: [
						{
							label: 'New Window',
							run: () => {
								openFileManager(api, location);
							},
						},
						{
							label: 'Create Launcher...',
							run: () =>
								void openLauncherEditorDialog({
									api,
									mode: 'create-launcher',
									directory: location,
									onSaved: () => void refresh(),
								}),
							disabled: isInsideTrash(location),
						},
						{
							label: 'Create URL Link...',
							run: () =>
								void openLauncherEditorDialog({
									api,
									mode: 'create-link',
									directory: location,
									onSaved: () => void refresh(),
								}),
							disabled: isInsideTrash(location),
						},
						{ label: 'Create Folder...', run: () => newEntry(true), disabled: isInsideTrash(location) },
						{
							label: 'Create Empty File...',
							run: () => newEntry(false),
							disabled: isInsideTrash(location),
						},
						{ label: 'Empty Trash...', run: emptyTrashEntry },
						{ label: '', run: () => {}, separator: true },
						{ label: 'Properties...', run: () => properties(location) },
						{ label: 'Close Window', run: () => win.close() },
					],
					Edit: [
						{ label: 'Select All', run: selectAll },
						{ label: 'Invert Selection', run: invertSelection },
						{
							label: 'Unselect All',
							run: () => setSelection([], null),
							disabled: selectedPaths.size === 0,
						},
						{ label: '', run: () => {}, separator: true },
						{
							label: 'Cut',
							run: () => copyOrCut(true),
							disabled: !selection().length || isInsideTrash(location),
						},
						{ label: 'Copy', run: () => copyOrCut(false), disabled: !selection().length },
						{ label: 'Paste', run: paste, disabled: !guestClipboardGet() || isInsideTrash(location) },
						{
							label: 'Rename...',
							run: renameEntry,
							disabled: selectedPaths.size !== 1 || isInsideTrash(location),
						},
						{
							label: 'Duplicate',
							run: duplicate,
							disabled: !selection().length || isInsideTrash(location),
						},
						{
							label: 'Move to Trash',
							run: trashEntry,
							disabled: !selection().length || isInsideTrash(location),
						},
						{
							label: 'Restore',
							run: restoreEntry,
							disabled:
								!selection().length ||
								selection().some((entry) => !isTrashedEntry(entry.path) || !entry.originalPath),
						},
						{ label: 'Delete Permanently', run: deleteEntry, disabled: !selection().length },
						{ label: 'Properties...', run: selectionProperties },
					],
					View: [
						{
							label: showHidden ? 'Hide Hidden Files' : 'Show Hidden Files',
							run: () => {
								showHidden = !showHidden;
								draw();
							},
						},
						{ label: 'Sort by Name', run: () => sortBy('name') },
						{ label: 'Sort by Size', run: () => sortBy('size') },
						{ label: 'Sort by Modification Date', run: () => sortBy('modified') },
						{ label: 'Refresh', run: refresh },
					],
					Go: [
						{ label: 'Back', run: () => goHistory(-1), disabled: historyCursor === 0 },
						{
							label: 'Forward',
							run: () => goHistory(1),
							disabled: historyCursor === pathHistory.length - 1,
						},
						{ label: 'Open Parent', run: () => navigate(parentOf(location)), disabled: location === '/' },
						{ label: 'Home', run: () => navigate(home) },
						{ label: 'Workspace', run: () => navigate(workspace) },
						{
							label: 'Trash',
							run: async () => {
								await ensureTrash();
								await navigate(trashFiles);
							},
						},
						{ label: 'Filesystem', run: () => navigate('/') },
					],
					Help: [
						{
							label: 'About File Manager',
							run: () =>
								alert(
									'vibeOS File Manager\nBrowser-backed guest files.\nInspired by Thunar file navigation and context menus.'
								),
						},
					],
				};
				menuAt(menus[kind] ?? [], bounds.left, bounds.bottom);
			};
			for (const kind of ['File', 'Edit', 'View', 'Go', 'Help']) {
				const trigger = button(kind, () => {}, 'vo-files-menubar-button');
				trigger.addEventListener('click', (event) => openMenubar(event, kind));
				menubar.append(trigger);
			}
			root.addEventListener('keydown', (event) => {
				if (event.key === 'Escape') {
					if (activeMenu) dismiss();
					else if (selectedPaths.size) setSelection([], null);
					return;
				}
				if (event.target instanceof HTMLInputElement) return;
				if (event.key === 'F5') {
					event.preventDefault();
					void refresh();
				}
				if (event.key === 'F2') {
					event.preventDefault();
					void run(renameEntry);
				}
				if (event.target instanceof HTMLElement && event.target.closest('.vo-files-row')) {
					const path = event.target.closest<HTMLElement>('.vo-files-row')?.dataset.path;
					const visible = visibleEntries().map((entry) => entry.path);
					if (path && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
						event.preventDefault();
						const current = visible.indexOf(path);
						const next =
							event.key === 'Home'
								? 0
								: event.key === 'End'
									? visible.length - 1
									: Math.max(
											0,
											Math.min(visible.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1))
										);
						const destination = visible[next];
						if (destination) {
							if (!event.ctrlKey && !event.metaKey) selectEntry(destination, false, event.shiftKey);
							rowFor(destination)?.focus({ preventScroll: true });
						}
					}
					if (path && event.key === ' ' && (event.ctrlKey || event.metaKey)) {
						event.preventDefault();
						selectEntry(path, true, false);
					}
					if (path && event.key === 'Enter' && !event.ctrlKey && !event.shiftKey && !event.altKey) {
						event.preventDefault();
						const file = entries.find((entry) => entry.path === path);
						if (file) void run(() => openEntry(file));
					}
				}
				if (event.key === 'Delete') {
					event.preventDefault();
					void run(event.shiftKey || isInsideTrash(location) ? deleteEntry : trashEntry);
				}
				if (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowUp')) {
					event.preventDefault();
					void navigate(parentOf(location));
				}
				if (event.altKey && event.key === 'ArrowLeft') {
					event.preventDefault();
					void goHistory(-1);
				}
				if (event.altKey && event.key === 'ArrowRight') {
					event.preventDefault();
					void goHistory(1);
				}
				if (event.ctrlKey && !event.altKey && !event.metaKey) {
					const action = event.key.toLowerCase();
					if (action === 'a') {
						event.preventDefault();
						if (event.shiftKey) setSelection([], null);
						else selectAll();
					}
					if (action === 'i') {
						event.preventDefault();
						invertSelection();
					}
					if (action === 'c') {
						event.preventDefault();
						copyOrCut(false);
					}
					if (action === 'x') {
						event.preventDefault();
						copyOrCut(true);
					}
					if (action === 'v') {
						event.preventDefault();
						void run(paste);
					}
					if (action === 'n') {
						event.preventDefault();
						void run(() => newEntry(true));
					}
				}
				if (event.shiftKey && event.key === 'F10') {
					event.preventDefault();
					const bounds = list.getBoundingClientRect();
					menuAt(menuActions(selected), bounds.left + 30, bounds.top + 25);
				}
			});
			const onExternalChange = (): void => {
				if (batchMutations) return;
				void refresh();
			};
			const onVisible = (): void => {
				if (!document.hidden) void refresh();
			};
			window.addEventListener('vibeos:files-changed', onExternalChange);
			window.addEventListener('focus', onExternalChange);
			document.addEventListener('visibilitychange', onVisible);
			void (async () => {
				try {
					const kernel = await getKernel();
					if (disposed) return;
					unsubscribeFiles = kernel.fs.subscribe((event) => {
						if (batchMutations) return;
						const affectsLocation = (path?: string): boolean =>
							typeof path === 'string' && (path === location || path.startsWith(location + '/'));
						if (affectsLocation(event.path) || affectsLocation(event.previousPath)) void refresh();
					});
				} catch {
					// File Manager can still refresh through explicit actions.
				}
			})();
			void refresh().then(() => {
				if (!previewFile || disposed) return;
				const target = fs.resolvePath(previewFile);
				if (parentOf(target) !== location) return;
				const match = entries.find((entry) => entry.path === target && !entry.directory);
				if (!match) return;
				selected = target;
				selectedPaths = new Set([target]);
				selectionAnchor = target;
				draw();
				void run(() => openEntry(match));
			});
			return () => {
				disposed = true;
				generation++;
				if (windowFrame) cancelAnimationFrame(windowFrame);
				resizeWatch?.disconnect();
				dismiss();
				menuCleanup();
				unsubscribeFiles();
				unsubscribeVmDisks();
				unsubscribeVmStore();
				window.removeEventListener('vibeos:files-changed', onExternalChange);
				window.removeEventListener('focus', onExternalChange);
				document.removeEventListener('visibilitychange', onVisible);
			};
		},
	});
};
