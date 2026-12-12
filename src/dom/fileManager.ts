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
	lookupVmPeStubAsync,
	registerAllWindowsVmDisks,
	onMountedVmDisksChanged,
	openVmDiskFile,
	parseVmMountPath,
	type MountedVmDisk,
} from './vmDiskMount';
import { extractPePrimaryIconDataUrl } from '../nt/x86hle/peIconExtractor';
import {
	getCachedVmExeIcon,
	resolveInitialVmExeIcon,
	setCachedVmExeIcon,
} from './win32Runner';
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

const MAX_VM_PE_ICON_READ_BYTES = 4 * 1024 * 1024;
// PE icon reads for the rows in view run in parallel; the cap only keeps a folder like
// System32 from reading hundreds of executables at once while scrolling
const MAX_CONCURRENT_PE_ICON_READS = Math.max(4, Math.min(8, (globalThis.navigator?.hardwareConcurrency ?? 4) >> 1));
const vmPeIconInFlight = new Map<string, Promise<string | null>>();
const vmPeIconQueue: Array<() => void> = [];
let vmPeIconActiveReads = 0;

const scheduleVmPeIconRead = <T>(task: () => Promise<T>): Promise<T> =>
	new Promise<T>((resolve, reject) => {
		const runNext = (): void => {
			vmPeIconActiveReads++;
			task()
				.then(resolve, reject)
				.finally(() => {
					vmPeIconActiveReads--;
					const next = vmPeIconQueue.shift();
					if (next) next();
				});
		};
		if (vmPeIconActiveReads < MAX_CONCURRENT_PE_ICON_READS) runNext();
		else vmPeIconQueue.push(runNext);
	});

const loadVmExePeIconAsync = (
	mount: MountedVmDisk,
	relPath: string,
	size: number,
): Promise<string | null> => {
	const cached = getCachedVmExeIcon(mount.vmId, relPath);
	if (cached !== undefined) return Promise.resolve(cached);
	const key = `${mount.vmId.toLowerCase()}:${relPath.toLowerCase()}`;
	const existing = vmPeIconInFlight.get(key);
	if (existing) return existing;
	const pending = (async (): Promise<string | null> => {
		try {
			const stub = await lookupVmPeStubAsync(mount, relPath);
			if (stub?.iconDataUrl) {
				setCachedVmExeIcon(mount.vmId, relPath, stub.iconDataUrl);
				return stub.iconDataUrl;
			}
		} catch {
			// Fall through to binary extraction.
		}
		if (size <= 0 || size > MAX_VM_PE_ICON_READ_BYTES) {
			setCachedVmExeIcon(mount.vmId, relPath, null);
			return null;
		}
		try {
			const extracted = await scheduleVmPeIconRead(async () => {
				const bytes = await mount.readFile(relPath);
				return extractPePrimaryIconDataUrl(bytes, { size: 32 });
			});
			setCachedVmExeIcon(mount.vmId, relPath, extracted);
			return extracted;
		} catch {
			setCachedVmExeIcon(mount.vmId, relPath, null);
			return null;
		}
	})().finally(() => {
		vmPeIconInFlight.delete(key);
	});
	vmPeIconInFlight.set(key, pending);
	return pending;
};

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
			let peIconObserver: IntersectionObserver | null = null;
			win.content.classList.add('vo-files-window');
			const root = node('div', 'vo-files');
			root.tabIndex = -1;
			const menubar = node('nav', 'vo-files-menubar');
			menubar.setAttribute('aria-label', 'File Manager menus');
			const toolbar = node('div', 'vo-files-toolbar');
			const goBack = button('‹', () => void goHistory(-1), 'vo-files-tool');
			const goForward = button('›', () => void goHistory(1), 'vo-files-tool');
			const goUp = button('↑', () => void navigate(parentOf(location)), 'vo-files-tool');
			const goHome = button('Home', () => void navigate(home), 'vo-files-tool');
			const refreshButton = button('⟳', () => void refresh(), 'vo-files-tool');
			for (const [control, tooltip] of [
				[goBack, 'Back'],
				[goForward, 'Forward'],
				[goUp, 'Up one directory'],
				[goHome, 'Home directory'],
				[refreshButton, 'Refresh directory'],
			] as const)
				control.title = tooltip;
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
			const renderDevicesSidebar = (disks: MountedVmDisk[]): void => {
				devicesWrap.replaceChildren();
				if (disks.length === 0) return;
				devicesWrap.append(node('div', 'vo-files-sidebar-section', 'Devices'));
				for (const disk of disks) {
					const devBtn = button(
						disk.displayLabel,
						() => void navigate(disk.mountPath),
						'vo-files-place vo-files-device',
					);
					devBtn.title = `${disk.displayLabel} (${disk.mountPath})`;
					const img = node('img');
					img.src = iconUrl(disk.icon);
					img.alt = '';
					img.style.imageRendering = 'pixelated';
					devBtn.prepend(img);
					devBtn.dataset.path = disk.mountPath;
					if (location === disk.mountPath || location.startsWith(`${disk.mountPath}/`)) {
						devBtn.classList.add('vo-selected');
					}
					devicesWrap.append(devBtn);
				}
			};
			renderDevicesSidebar(listMountedVmDisks());
			const unsubscribeVmDisks = onMountedVmDisksChanged((disks) => {
				if (disposed) return;
				renderDevicesSidebar(disks);
				if (location === VM_MOUNT_ROOT) {
					void refresh();
				} else {
					const parsed = parseVmMountPath(location);
					if (parsed && !parsed.mount) {
						void navigate(home);
					} else if (parsed?.mount) {
						void refresh();
					}
				}
			});
			const panel = node('div', 'vo-files-panel');
			const header = node('div', 'vo-files-list-header');
			const headerName = button('Name', () => sortBy('name'));
			const headerSize = button('Size', () => sortBy('size'));
			const headerModified = button('Modified', () => sortBy('modified'));
			header.append(headerName, headerSize, headerModified);
			const list = node('div', 'vo-files-list');
			list.setAttribute('role', 'listbox');
			list.setAttribute('aria-label', 'Files and folders');
			list.setAttribute('aria-multiselectable', 'true');
			const status = node('div', 'vo-files-status');
			status.setAttribute('role', 'status');
			panel.append(crumbs, header, list);
			main.append(sidebar, panel);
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
				if (!isGuestDrag(event) || isInsideTrash(directory)) return;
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
					if (!directory || isInsideTrash(directory) || !isGuestDrag(event)) return;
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
						const vmEntries = await vmLoc.mount.listDir(vmLoc.relPath);
						if (disposed || current !== generation) return;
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
						const parsed = parseVmMountPath(resolved);
						if (!parsed?.mount) throw Error('VM disk not mounted: ' + resolved);
						const info = await parsed.mount.stat(parsed.relPath);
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
					if (!inTrash) {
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
					} else actions.push({ label: 'Empty Trash...', run: emptyTrashEntry });
					actions.push({ label: '', run: () => {}, separator: true });
					actions.push({ label: 'Refresh', run: refresh });
					actions.push({ label: 'Properties...', run: () => properties(location) });
				}
				return actions;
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
				peIconObserver?.disconnect();
				peIconObserver = null;
				const pendingPeIcons = new Map<Element, () => void>();
				const observeVmExeIcon = (rowEl: Element, trigger: () => void): void => {
					if (typeof IntersectionObserver === 'undefined') {
						trigger();
						return;
					}
					if (!peIconObserver) {
						peIconObserver = new IntersectionObserver(
							(records) => {
								for (const rec of records) {
									if (!rec.isIntersecting) continue;
									const fn = pendingPeIcons.get(rec.target);
									if (!fn) continue;
									pendingPeIcons.delete(rec.target);
									peIconObserver?.unobserve(rec.target);
									fn();
								}
							},
							{ root: list, rootMargin: '120px 0px' },
						);
					}
					pendingPeIcons.set(rowEl, trigger);
					peIconObserver.observe(rowEl);
				};
				list.replaceChildren();
				const visible = visibleEntries();
				const displayedPaths = new Set(visible.map((entry) => entry.path));
				selectedPaths = new Set([...selectedPaths].filter((path) => displayedPaths.has(path)));
				if (!selected || !selectedPaths.has(selected)) selected = [...selectedPaths][0] ?? null;
				if (selectionAnchor && !displayedPaths.has(selectionAnchor)) selectionAnchor = selected;
				for (const file of visible) {
					const row = node('button', 'vo-files-row');
					row.type = 'button';
					row.setAttribute('role', 'option');
					row.dataset.path = file.path;
						if (file.directory) row.dataset.directory = 'true';
					row.draggable = !isInsideTrash(location);
					row.setAttribute('aria-selected', String(selectedPaths.has(file.path)));
					if (selectedPaths.has(file.path)) row.classList.add('vo-selected');
					const first = node('span', 'vo-files-row-name');
					// a fixed 22x22 slot (the .vo-files-row-name img size) holds the type icon from
					// the first paint; rows below the fold fetch theirs only once scrolled near
					const icon = node('img');
					icon.width = 22;
					icon.height = 22;
					icon.decoding = 'async';
					icon.loading = 'lazy';
					icon.draggable = false;
					const desktopIcon = file.desktopEntry?.icon?.trim();
					const vmFile = !file.directory ? parseVmMountPath(file.path) : null;
					if (desktopIcon) {
						if (/^(?:https?:|data:|blob:)/i.test(desktopIcon)) icon.src = desktopIcon;
						else if (desktopIcon.startsWith('/')) icon.src = assetUrl(desktopIcon);
						else setIconImage(icon, desktopIcon);
					} else if (vmFile?.mount && isWin32ExecutableName(file.name)) {
						const mount = vmFile.mount;
						const relPath = vmFile.relPath;
						const resolved = resolveInitialVmExeIcon(mount, relPath);
						icon.src = iconUrl(resolved.icon);
						if (
							!resolved.isRealPeIcon &&
							getCachedVmExeIcon(mount.vmId, relPath) === undefined &&
							/\.exe$/i.test(file.name)
						) {
							observeVmExeIcon(row, () => {
								void loadVmExePeIconAsync(mount, relPath, file.size).then((peIcon) => {
									if (peIcon && !disposed && icon.isConnected) {
										icon.src = peIcon;
									}
								});
							});
						}
					} else {
						icon.src = iconUrl(iconFor(file));
					}
					icon.alt = '';
					first.append(icon, node('span', '', file.originalPath ? basename(file.originalPath) : file.name));
					row.append(
						first,
						node('span', '', file.directory ? 'Folder' : displaySize(file.size)),
						node('span', '', Number.isFinite(file.modified) ? new Date(file.modified).toLocaleString() : '')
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
					list.append(row);
				}
				updateSelectionDisplay();
			};
			list.addEventListener('click', (event) => {
				if (event.target === list) setSelection([], null);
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
							list.querySelectorAll<HTMLButtonElement>('.vo-files-row').forEach((row) => {
								if (row.dataset.path === destination) row.focus({ preventScroll: false });
							});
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
				peIconObserver?.disconnect();
				peIconObserver = null;
				dismiss();
				menuCleanup();
				unsubscribeFiles();
				unsubscribeVmDisks();
				window.removeEventListener('vibeos:files-changed', onExternalChange);
				window.removeEventListener('focus', onExternalChange);
				document.removeEventListener('visibilitychange', onVisible);
			};
		},
	});
};
