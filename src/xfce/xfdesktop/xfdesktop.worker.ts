// xfdesktop src/xfdesktop-application.c, xfdesktop-file-icon-manager.c,
// xfdesktop-icon-view-manager.c and xfce-desktop.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker program. main.ts runs XfdesktopApplication, which owns the
// desktops, backdrops, actions, menus and quit; XfdesktopWorker below is the
// existing icon code the icon view manager adapters
// (icon-view-manager-factory.ts) drive until the translated managers land.
// Deferred: legacy position migration, MIME application associations, ThunarX,
// desktop-item editor output pipe, multi-monitor spanning crop.
import type { CloneValue, ProgramMessage, WorkerContext, WorkerProgram } from '../../vgtk/shell.ts';
import type { MonitorInfo } from '../../vgtk/display.ts';
import type { DesktopEntry, PlatformServices, XfconfChannel } from '../../vgtk/platform/index.ts';
import { XfdesktopFileIconModel } from './file-icons/xfdesktop-file-icon-model.ts';
import { XfdesktopFileIconModelFilter, type FileIcon } from './file-icons/xfdesktop-file-icon-model-filter.ts';
import type { DesktopFileIcon } from './file-icons/xfdesktop-file-icon.ts';
import { readDesktopRc } from './file-icons/xfdesktop-regular-file-icon.ts';
import { XfdesktopWindowIconModel } from './xfdesktop-window-icon-model.ts';
import { XfdesktopWindowIconManager } from './xfdesktop-window-icon-manager.ts';
import { buildGridParams, XfdesktopIconView, type ViewItem } from './icon-view.ts';
import { newPositionConfig, PositionLevel, xfwBroadwayMonitor, type Monitor, type PositionConfig } from './icon-positions.ts';
import { IconPositionStore, tryMigrateIconPositions } from './icon-position-store.ts';
import { buildTransferFileLists, ContentTypeHierarchy, createFileFromTemplate, createFolder, desktopItemEditorArguments, launchDesktopItemEditor, captureDesktopItemEditor, FileOperationError, fileIsExecutable, isDesktopFile, fileUri, localFilePath, newEmptyFileName, nextNewFileName, XfdesktopFileUtils } from './file-utils.ts';
import { buildMenuCache, managerRootMenu, menuWidgetScale, DesktopMenu } from './menu.ts';
import { WindowListMenu, activateWindowListItem, workspaceGroupProvider, workspaceActionTarget, workspaceRemovalPrompt } from './windowlist.ts';
import { windowStateProvider } from './window-state.ts';
import type { Rgba } from './backdrop/types.ts';
import type { ActionIntent, DesktopIcon, DesktopFrame, DropIntent, MenuCache, MenuItem } from './messages.ts';
import type { LegacyIconBackend } from './icon-view-manager-factory.ts';
import type { XfceDesktopEvent, XfceDesktopHandle } from './xfce-desktop-handle.ts';
import type { XfceDesktop } from './xfce-desktop.ts';
import { XfdesktopApplication, XfdesktopExit, XFDESKTOP_CHANNEL, type DesktopDialogResponse } from './xfdesktop-application.ts';
import { main } from './main.ts';
import { XfdesktopIconViewProxy } from './xfdesktop-icon-view-proxy.ts';
import { ICON_VIEW_MESSAGE, type IconViewToWorker } from './icon-view-messages.ts';

function message<T>(value: T): CloneValue {
	return value as unknown as CloneValue;
}

// The XfwMonitor identity the position configs store: on Broadway,
// xfw_monitor_get_identifier is the SHA-1 of "browser|0|Broadway-<index>" and
// the description names the page with the GdkMonitor geometry the configs
// first read, which GDK starts at 0x0 (icon-positions.ts xfwBroadwayMonitor).
export function describeMonitor(monitors: readonly MonitorInfo[], monitor: MonitorInfo): { id: string; displayName: string } {
	const index = Math.max(0, monitors.findIndex(item => item.id === monitor.id));
	const { id, displayName } = xfwBroadwayMonitor(index, { x: 0, y: 0, width: 0, height: 0 });
	return { id, displayName };
}

function monitorForPosition(monitors: readonly MonitorInfo[], monitor: MonitorInfo): Monitor {
	return {
		...describeMonitor(monitors, monitor),
		geometry: { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height },
	};
}

function isNotFound(error: unknown): boolean {
	return error instanceof Error && ((error as Error & { code?: string }).code === 'ENOENT' || error.name === 'NotFoundError' || /ENOENT|no such file|not found/i.test(error.message));
}

export async function userDirectory(services: PlatformServices, home: string, configHome: string, kind: 'DESKTOP' | 'TEMPLATES'): Promise<string> {
	const key = 'XDG_' + kind + '_DIR';
	if (services.env[key]?.startsWith('/')) return services.env[key];
	try {
		const source = new TextDecoder().decode(await services.fs.readFile(configHome + '/user-dirs.dirs'));
		const match = source.split('\n').find(line => line.startsWith(key + '='))?.slice(key.length + 1).match(/^"((?:[^"\\]|\\.)*)"\s*$/m);
		if (match) {
			const value = match[1].replace(/^\$HOME(?=\/|$)/, home).replace(/\\(["\\$])/g, '$1');
			if (value.startsWith('/')) return value.replace(/\/$/, '') || '/';
		}
	} catch (error) {
		if (!isNotFound(error)) throw error;
	}
	return home + (kind === 'DESKTOP' ? '/Desktop' : '/Templates');
}

interface DesktopIconState {
	desktop: XfceDesktop;
	monitor: MonitorInfo;
	positionMonitor: Monitor;
	positions: PositionConfig;
	frame?: DesktopFrame;
}

/** The existing worker icon code, as the icon view manager adapters drive it. */
export class XfdesktopWorker implements LegacyIconBackend {
	private readonly services: PlatformServices;
	private readonly fileUtils: XfdesktopFileUtils;
	private readonly states = new Map<string, DesktopIconState>();
	private readonly cleanups: (() => void)[] = [];
	private readonly retired = new Map<number, DesktopFileIcon[]>();
	private fileModel?: XfdesktopFileIconModel;
	private windowModel: XfdesktopWindowIconModel;
	private windowManager: XfdesktopWindowIconManager;
	private positions?: IconPositionStore;
	private applications = new Map<string, DesktopEntry>();
	private templates = new Map<string, string>();
	private templatesDir = '';
	private templateWatches: (() => void)[] = [];
	private menuCache?: MenuCache;
	private menuScale?: number;
	private folder = '';
	private home = '';
	private revision = 0;
	private mime = new ContentTypeHierarchy();
	private disposed = false;
	private readonly pendingDesktopEditors = new Map<AbortController, string>();
	private ready = false;
	private queue = Promise.resolve();
	private refreshPending = false;
	private menuPending = false;

	constructor(
		private readonly context: WorkerContext,
		private readonly channel: XfconfChannel,
		private readonly desktopMenu: DesktopMenu,
		private readonly windowListMenu: WindowListMenu,
		private readonly getDesktops: () => readonly XfceDesktop[],
	) {
		this.services = context.services;
		this.fileUtils = new XfdesktopFileUtils(this.services.bus, this.services.launcher, 'Broadway',
			(monitorId, busy) => this.context.send('desktop-file-cursor', message({ monitorId, busy })));
		this.windowModel = new XfdesktopWindowIconModel(this.services.windows, () => {
			this.queueRefresh();
			this.queueMenu();
		});
		this.windowManager = new XfdesktopWindowIconManager(this.windowModel, this.services.windows, windowStateProvider(this.services));
	}

	reportError = (error: unknown): void => {
		if (this.disposed) return;
		if (error instanceof FileOperationError) {
			const payload = { title: error.title, primary: error.primary, secondary: error.secondary };
			void this.services.icons.lookup('dialog-error', 48).catch(() => undefined).then(icon => {
				if (!this.disposed) this.context.send('desktop-error', message({ ...payload, icon: icon?.url }));
			});
		} else this.context.send('desktop-error', error instanceof Error ? error.message : String(error));
	};

	private schedule(operation: () => Promise<void>): void {
		this.queue = this.queue.then(async () => {
			if (!this.disposed) await operation();
		}).catch(this.reportError);
	}

	private setting<T>(path: string, fallback: T): T {
		return this.channel.getCached<T>(path, fallback) ?? fallback;
	}

	getFolder(): string {
		return this.folder;
	}

	/** Everything that does not need the desktops. */
	async prepare(): Promise<void> {
		this.home = this.services.env.HOME;
		if (!this.home?.startsWith('/')) throw Error('xfdesktop requires guest HOME');
		const configHome = this.services.env.XDG_CONFIG_HOME || this.home + '/.config';
		await this.channel.prefetch('/');
		this.mime = await ContentTypeHierarchy.load(path => this.services.fs.readFile(path));
		void this.fileUtils.init();
		this.cleanups.push(() => this.fileUtils.cleanup());
		this.folder = await userDirectory(this.services, this.home, configHome, 'DESKTOP');
		this.templatesDir = await userDirectory(this.services, this.home, configHome, 'TEMPLATES');
		this.positions = new IconPositionStore(this.services.fs, configHome + '/xfce4/desktop/icons.screen0.yaml', this.reportError);
		await this.positions.load();
		if (!this.services.display.monitors().length) throw Error('xfdesktop requires a display monitor');
		this.windowModel.constructed();
		const signal = this.channel.connect('property-changed', (_channel, path) => {
			if (path.startsWith('/desktop-icons/') || path.startsWith('/desktop-menu/') || path.startsWith('/backdrop/')) {
				this.queueRefresh();
				this.queueMenu();
			}
		});
		this.cleanups.push(() => this.channel.disconnect(signal));
		this.cleanups.push(this.services.display.subscribe(() => {
			this.queueRefresh();
			if (menuWidgetScale(this.services.display) !== this.menuScale) this.queueMenu();
		}));
		const provider = windowStateProvider(this.services);
		if (provider) this.cleanups.push(provider.subscribe(() => { this.queueMenu(); this.queueRefresh(); }));
		const groups = workspaceGroupProvider(this.services);
		if (groups) this.cleanups.push(groups.subscribe(() => this.queueMenu()));
		this.cleanups.push(this.services.icons.subscribe(() => {
			this.fileModel?.scheduleReload();
			this.queueMenu();
		}));
		this.cleanups.push(this.services.bus.subscribe({
			sender: 'org.xfce.FileManager', path: '/org/xfce/FileManager', interfaceName: 'org.xfce.Trash', member: 'TrashChanged',
		}, () => this.fileModel?.scheduleReload()));
	}

	/** The application has its desktops: build the first frames and menus. */
	async start(): Promise<void> {
		await this.syncDesktops();
		await this.ensureFileModel();
		this.ready = true;
		this.publishIcons();
		await this.refreshMenus();
	}

	/** menu.c / windowlist.c change callbacks. */
	menuChanged = (): void => this.queueMenu();

	queueRefresh(): void {
		if (!this.ready || this.disposed || this.refreshPending) return;
		this.refreshPending = true;
		this.schedule(async () => {
			this.refreshPending = false;
			await this.syncDesktops();
			await this.ensureFileModel();
			this.publishIcons();
		});
	}

	private queueMenu(): void {
		if (!this.ready || this.disposed || this.menuPending) return;
		this.menuPending = true;
		this.schedule(async () => {
			this.menuPending = false;
			await this.refreshMenus();
		});
	}

	private async ensureFileModel(): Promise<void> {
		const fileMode = this.setting<number>('/desktop-icons/style', 2) === 2;
		if (!fileMode) {
			if (this.fileModel) {
				this.fileModel.dispose();
				this.fileModel = undefined;
			}
			return;
		}
		const size = this.iconSize();
		const scale = this.services.display.monitors().find(monitor => monitor.primary)?.scale ?? 1;
		const thumbnails = this.setting('/desktop-icons/show-thumbnails', true);
		if (!this.fileModel) {
			await this.services.fs.mkdir(this.folder, true);
			this.fileModel = new XfdesktopFileIconModel(this.services, this.folder, this.home, () => this.queueRefresh(), this.reportError);
			this.fileModel.setIconSettings(size, scale, thumbnails);
			await this.fileModel.start();
		} else {
			this.fileModel.setIconSettings(size, scale, thumbnails);
		}
		this.fileModel.sortFoldersBeforeFiles = this.setting('/desktop-icons/sort-folders-before-files', true);
	}

	private iconSize(): number {
		return Math.max(16, Math.min(192, this.setting('/desktop-icons/icon-size', 48)));
	}

	private monitorInfo(desktop: XfceDesktopHandle): MonitorInfo {
		return { ...desktop.getMonitor(), id: desktop.id };
	}

	// The application's desktops are the monitors that get icons.
	private async syncDesktops(): Promise<void> {
		const desktops = this.getDesktops();
		const ids = new Set(desktops.map(desktop => desktop.id));
		for (const [id, state] of this.states) {
			if (!ids.has(id)) {
				for (const [controller, monitorId] of this.pendingDesktopEditors) if (monitorId === id) controller.abort();
				this.windowManager.clearMonitorOverride(id);
				this.positions?.configs.unassignMonitor(state.positionMonitor);
				this.states.delete(id);
			}
		}
		const monitors = desktops.map(desktop => this.monitorInfo(desktop));
		for (const desktop of desktops) {
			const monitor = this.monitorInfo(desktop);
			let state = this.states.get(desktop.id);
			if (!state) {
				const positionMonitor = monitorForPosition(this.services.display.monitors(), monitor);
				const level = monitor.primary ? PositionLevel.Primary : PositionLevel.Secondary;
				const match = this.positions!.configs.addMonitor(positionMonitor, level);
				const configHome = this.services.env.XDG_CONFIG_HOME || this.home + '/.config';
				const migrated = !match.config && !match.candidates.length
					? await tryMigrateIconPositions(this.services.fs, this.channel,
						[configHome, ...(this.services.env.XDG_CONFIG_DIRS || '/etc/xdg').split(':')],
						monitor.id, monitor.workarea, monitors.map(m => m.workarea), level, this.iconSize() * 1.9 + 12)
					: null;
				if (this.disposed || !this.getDesktops().includes(desktop)) continue;
				const positions = match.config ?? migrated ?? newPositionConfig(level);
				if (!match.config) this.positions!.configs.assignMonitor(positions, positionMonitor);
				state = { desktop, monitor, positionMonitor, positions };
				this.states.set(desktop.id, state);
			}
			state.monitor = monitor;
		}
	}

	publishIcons(sortMonitor?: string): void {
		if (this.disposed) return;
		const style = this.setting<number>('/desktop-icons/style', 2);
		const iconSize = this.iconSize();
		const revision = ++this.revision;
		const frames: DesktopFrame[] = [];
		for (const state of this.states.values()) {
			const monitor = state.monitor;
			// xfdesktop-icon-view.c style defaults: width proportion 1.9,
			// cell padding 6. Theme style properties can override these.
			const grid = buildGridParams(monitor.workarea.width, monitor.workarea.height, iconSize * 1.9 + 12);
			const entries: DesktopIcon[] = [];
			const items: ViewItem[] = [];
			if (grid && !(this.setting('/desktop-icons/primary', false) && !monitor.primary)) {
				if (style === 2 && this.fileModel) {
					const filter = new XfdesktopFileIconModelFilter(state.positionMonitor.id, monitor.primary, id => this.positions!.configs.lookup(id)?.monitor.id);
					filter.showSpecialHome = this.setting('/desktop-icons/file-icons/show-home', true);
					filter.showSpecialFilesystem = this.setting('/desktop-icons/file-icons/show-filesystem', true);
					filter.showSpecialTrash = this.setting('/desktop-icons/file-icons/show-trash', true);
					filter.showHiddenFiles = this.setting('/desktop-icons/show-hidden-files', false);
					for (const icon of this.fileModel.getIcons()) {
						const filtered: FileIcon = icon.kind === 'special'
							? { id: icon.id, kind: 'special', iconType: icon.iconType! }
							: { id: icon.id, kind: 'regular', hidden: icon.hidden };
						if (!filter.visible(filtered)) continue;
						const position = this.positions!.configs.lookup(icon.id);
						items.push({ id: icon.id, row: sortMonitor === monitor.id ? -1 : position?.row ?? -1, col: sortMonitor === monitor.id ? -1 : position?.col ?? -1, placed: false });
						entries.push({
							id: icon.id, path: icon.path, label: icon.label, url: icon.url, tooltip: icon.tooltip,
							opacity: icon.opacity, kind: icon.kind, directory: icon.directory,
							executable: !!icon.info && fileIsExecutable({ name: icon.path, mimeType: icon.info.mimeType, executable: icon.info.executable }, (a, b) => this.mime.isA(a, b), type => this.mime.canonical(type)),
							row: -1, col: -1, x: 0, y: 0,
						});
					}
				} else if (style === 1) {
					for (const item of this.windowManager.getVisibleItems(monitor)) {
						const window = item.window;
						items.push({ id: window.id, row: sortMonitor === monitor.id ? -1 : item.row, col: sortMonitor === monitor.id ? -1 : item.col, placed: false });
						entries.push({
							id: window.id, path: '', label: window.title, url: window.icon ?? '', tooltip: window.title, opacity: 0.65,
							kind: 'window', directory: false, executable: false, row: -1, col: -1, x: 0, y: 0,
						});
					}
				}
				const view = new XfdesktopIconView(grid, this.setting('/desktop-icons/gravity', 0));
				if (sortMonitor === monitor.id) {
					const models = new Map(entries.map(entry => [entry.id, {
						label: entry.label,
						priority: entry.kind === 'window' ? 0 : entry.kind === 'special' ? 0
							: this.fileModel?.sortFoldersBeforeFiles && !entry.directory ? 3 : 2,
					}]));
					view.sortIcons(items, item => models.get(item.id) ?? null);
				} else view.placeItems(items);
				for (let i = items.length - 1; i >= 0; i--) {
					const item = items[i];
					const entry = entries[i];
					const coords = item.placed ? view.slotCoordsToWidgetCoords(item.row, item.col) : null;
					if (!coords) {
						entries.splice(i, 1);
						continue;
					}
					Object.assign(entry, { row: item.row, col: item.col, x: coords.x, y: coords.y });
					if (entry.kind === 'window') this.windowModel.setPosition(item.id, item.row, item.col);
					else {
						const old = this.positions!.configs.lookup(item.id);
						if (!old || old.row !== item.row || old.col !== item.col || old.monitor.id !== state.positionMonitor.id) {
							this.positions!.configs.setIconPosition(state.positions, item.id, item.row, item.col, 0n);
						}
					}
				}
			}
			const getColor = (name: string, fallback: Rgba): Rgba | null => {
				if (!this.setting('/desktop-icons/use-custom-label-' + name + '-color', false)) return null;
				const value = this.setting<unknown>('/desktop-icons/label-' + name + '-color', fallback);
				return Array.isArray(value) && value.length === 4 && value.every(channel => typeof channel === 'number' && Number.isFinite(channel))
					? value as Rgba : fallback;
			};
			const frame: DesktopFrame = {
				monitor, grid, icons: entries, iconSize, iconStyle: style,
				fontSize: this.setting('/desktop-icons/use-custom-font-size', false) ? this.setting('/desktop-icons/font-size', 12) : null,
				labelColors: { foreground: getColor('text', [1,1,1,1]), background: getColor('background', [0,0,0,0.5]) },
				singleClick: this.setting('/desktop-icons/single-click', false),
				underlineHover: this.setting('/desktop-icons/single-click-underline-hover', false),
				showTooltips: this.setting('/desktop-icons/show-tooltips', true),
				showDelete: this.setting('/desktop-menu/show-delete', true),
				canCycle: state.desktop.canCycleBackdrop(),
				revision,
			};
			state.frame = frame;
			frames.push(frame);
		}
		const retired = this.fileModel?.takeRetired() ?? [];
		if (retired.length) this.retired.set(revision, retired);
		this.context.send('desktop-frames', message(frames));
	}

	private async refreshMenus(): Promise<void> {
		const canCycle = [...this.states.values()].some(state => state.desktop.canCycleBackdrop());
		const scale = menuWidgetScale(this.services.display);
		const result = await buildMenuCache(this.services, {
			showApps: this.desktopMenu.show, showAppIcons: this.desktopMenu.showIcons, desktopMenu: this.desktopMenu,
			windowList: this.windowListMenu.settings(),
			canCycle, canPaste: false, templates: this.templatesDir !== this.home ? this.templatesDir : undefined,
		});
		if (this.disposed) return;
		this.applications = result.applications;
		this.templates = result.templates;
		for (const cleanup of this.templateWatches.splice(0)) cleanup();
		if (this.templatesDir !== this.home) {
			const directories = new Set([this.templatesDir, ...[...this.templates.values()].map(path => path.slice(0, path.lastIndexOf('/')))]);
			for (const directory of directories) {
				try { this.templateWatches.push(this.services.fs.watch(directory, () => this.queueMenu())); } catch { /* optional directory */ }
			}
		}
		this.menuCache = result.cache;
		this.menuScale = scale;
		this.context.send('desktop-menus', message(result.cache));
	}

	/** The menu items menu_populate and windowlist_populate add. */
	menuItems = {
		applications: (): MenuItem[] => structuredClone(this.menuCache?.applications ?? []),
		applicationsIcon: () => this.menuCache?.icons.applications,
		windows: (): MenuItem[] => structuredClone(this.menuCache?.windows ?? []),
	};

	resendMenus(): void {
		if (this.menuCache) this.context.send('desktop-menus', message(this.menuCache));
	}

	acknowledgeIcons(revision: number): void {
		for (const [retiredRevision, icons] of this.retired) {
			if (retiredRevision <= revision) {
				for (const icon of icons) icon.release?.();
				this.retired.delete(retiredRevision);
			}
		}
	}

	// LegacyIconBackend
	arrange(desktops: readonly XfceDesktopHandle[]): void {
		this.schedule(async () => {
			await this.syncDesktops();
			await this.ensureFileModel();
			for (const desktop of desktops) if (this.states.has(desktop.id)) this.publishIcons(desktop.id);
		});
	}

	reload(): void {
		this.fileModel?.scheduleReload();
		this.queueRefresh();
	}

	rootMenu(style: number): MenuItem[] | null {
		if (!this.menuCache) return null;
		const canCycle = [...this.states.values()].some(state => state.desktop.canCycleBackdrop());
		const menu = managerRootMenu(this.menuCache, style, canCycle);
		return menu ? structuredClone(menu) : null;
	}

	activateMenuItem(action: string, desktop: XfceDesktopHandle, time: number): void {
		if (!action) return;
		this.schedule(() => this.action({ action, ids: [], monitorId: desktop.id, time }));
	}

	private selectedFiles(ids: string[]): DesktopFileIcon[] {
		return ids.flatMap(id => {
			const icon = this.fileModel?.getIcon(id);
			return icon ? [icon] : [];
		});
	}

	private isExecutableIcon(icon: DesktopFileIcon): boolean {
		return !!icon.info && fileIsExecutable({ name: icon.path, mimeType: icon.info.mimeType, executable: icon.info.executable },
			(a, b) => this.mime.isA(a, b), type => this.mime.canonical(type));
	}

	private async executionFallback(icon: DesktopFileIcon): Promise<string> {
		// xfdesktop_file_utils_execute(NULL, file, ...): a desktop entry's
		// Path is a native path, not a URI. Otherwise use the guest desktop dir.
		if (icon.info && isDesktopFile({name: icon.path, mimeType: icon.info.mimeType}, type => this.mime.canonical(type))) {
			try {
				const env = this.services.env;
				const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C';
				const path = readDesktopRc(await this.services.fs.readFile(icon.path), locale, env.LANGUAGE).get('Path');
				if (path) return path;
			} catch { /* no readable Path; use the desktop directory */ }
		}
		return this.folder;
	}

	private async activate(ids: string[], time: number, monitorId?: string): Promise<void> {
		const files = this.selectedFiles(ids);
		const folders = files.filter(icon => icon.directory && icon.path !== 'trash:///').map(icon => icon.path);
		if (files.some(icon => icon.path === 'trash:///')) await this.fileUtils.displayTrash(time);
		if (folders.length) await this.fileUtils.openFolders(folders, time);
		for (const icon of files.filter(icon => !icon.directory)) {
			if (this.isExecutableIcon(icon)) {
				await this.fileUtils.execute(icon.path, null, [], time, await this.executionFallback(icon));
			} else await this.fileUtils.launch(icon.path, time, monitorId);
		}
		for (const id of ids) if (this.windowModel.getWindow(id)) await this.windowManager.activate(id);
	}

	private async createFile(intent: ActionIntent, directory: boolean, template?: string): Promise<void> {
		const name = intent.value;
		if (!name || name === '.' || name === '..' || /[\/\0]/.test(name)) throw Error('Invalid file name');
		const path = this.folder.replace(/\/$/, '') + '/' + name;
		if (directory) await createFolder(this.services.fs, path);
		else await createFileFromTemplate(this.services.fs, path, template);
		const state = this.states.get(intent.monitorId);
		if (state && intent.row !== undefined && intent.col !== undefined && intent.row >= 0 && intent.col >= 0) {
			this.positions!.configs.setIconPosition(state.positions, path, intent.row, intent.col, 0n);
		}
		this.fileModel?.scheduleReload();
	}

	// xfdesktop_file_utils_prompt_for_new_folder_name and
	// xfdesktop_file_utils_prompt_for_template_file_name.
	private async promptCreate(intent: ActionIntent, directory: boolean, template?: string): Promise<void> {
		const originalName = directory ? 'New Folder' : template ? template.slice(template.lastIndexOf('/') + 1) : 'New Empty File';
		const exists = async (path: string) => {
			try { await this.services.fs.stat(path); return true; }
			catch (error) { if (isNotFound(error)) return false; throw error; }
		};
		const suggested = !directory && !template
			? await newEmptyFileName(this.folder, exists)
			: await nextNewFileName(this.folder + '/' + originalName, exists);
		const name = suggested.slice(suggested.lastIndexOf('/') + 1);
		const title = directory ? 'Create New Folder' : 'Create Document from template "' + name + '"';
		let iconName = directory ? 'folder' : 'text-x-generic';
		if (template) {
			const info = await this.services.fs.stat(template);
			iconName = info.mimeType?.replace('/', '-') ?? iconName;
		}
		const icon = await this.services.icons.lookup(iconName, 48);
		this.context.send('desktop-prompt-template', message({ intent, name, title, icon: icon?.url }));
	}

	async action(intent: ActionIntent): Promise<void> {
		if (this.disposed) return;
		const files = this.selectedFiles(intent.ids);
		const paths = files.map(icon => icon.path);
		const time = intent.time;
		if (intent.action.startsWith('template:')) {
			const template = this.templates.get(intent.action);
			if (!template) throw Error('Template is no longer available');
			if (intent.value === undefined) await this.promptCreate(intent, false, template);
			else await this.createFile(intent, false, template);
			return;
		}
		if (intent.action.startsWith('application:')) {
			const entry = this.applications.get(intent.action.slice('application:'.length));
			if (entry) await this.services.launcher.launch(entry);
			return;
		}
		if (intent.action.startsWith('workspace-add:') || intent.action.startsWith('workspace-remove:')) {
			const groups = workspaceGroupProvider(this.services);
			const target = workspaceActionTarget(groups, intent.action);
			if (!groups || !target) return;
			if (target.workspaceId === undefined) await groups.createWorkspace(target.group.id);
			else if (intent.value === 'confirmed') await groups.removeWorkspace(target.group.id, target.workspaceId);
			else {
				const workspaces = this.services.windows.listWorkspaces();
				const workspace = workspaces.find(item => item.id === target.workspaceId);
				if (!workspace) return;
				const active = workspaces.find(item => item.id === target.group.activeWorkspace);
				this.context.send('desktop-confirm-workspace', message({ intent, ...workspaceRemovalPrompt(workspace, active) }));
			}
			return;
		}
		if (intent.action.startsWith('workspace:')) {
			const id = Number(intent.action.slice('workspace:'.length));
			if (this.services.windows.listWorkspaces().some(workspace => workspace.id === id)) await this.services.windows.activateWorkspace(id);
			return;
		}
		if (intent.action.startsWith('window:')) {
			await activateWindowListItem(this.services.windows, intent.action.slice('window:'.length), windowStateProvider(this.services));
			return;
		}
		const state = this.states.get(intent.monitorId) ?? [...this.states.values()][0];
		switch (intent.action) {
			case 'open': await this.activate(intent.ids, time, intent.monitorId); break;
			case 'close-window':
				for (const id of intent.ids) if (this.windowModel.getWindow(id)) await this.services.windows.close(id);
				break;
			case 'open-desktop': await this.fileUtils.openFolders([this.folder], time); break;
			case 'create-launcher':
			case 'create-link': {
				const controller = new AbortController();
				const monitorId = state?.monitor.id ?? intent.monitorId;
				this.pendingDesktopEditors.set(controller, monitorId);
				try {
					const uri = await captureDesktopItemEditor(this.services.launcher, desktopItemEditorArguments(this.folder, intent.action === 'create-link' ? 'Link' : 'Application'), controller.signal);
					if (!uri || this.disposed || controller.signal.aborted) break;
					const path = localFilePath(uri);
					const current = this.states.get(monitorId);
					if (path && current && intent.row !== undefined && intent.col !== undefined && intent.row >= 0 && intent.col >= 0) {
						this.positions!.configs.setIconPosition(current.positions, path, intent.row, intent.col, 0n);
						this.publishIcons();
					}
					this.fileModel?.scheduleReload();
				} finally {
					this.pendingDesktopEditors.delete(controller);
				}
				break;
			}
			case 'edit-launcher':
				if (paths[0]) await launchDesktopItemEditor(this.services.launcher, ['xfce-desktop-item-edit', fileUri(paths[0])]);
				break;
			case 'create-folder':
			case 'create-empty': {
				const directory = intent.action === 'create-folder';
				if (intent.value === undefined) await this.promptCreate(intent, directory);
				else await this.createFile(intent, directory);
				break;
			}
			case 'run': await this.services.launcher.spawn(['xfce4-appfinder', '--collapsed']); break;
			case 'settings': await this.services.launcher.spawn(['xfdesktop-settings']); break;
			case 'arrange':
				if (state) {
					this.publishIcons(state.monitor.id);
				}
				break;
			case 'next': state?.desktop.cycleBackdrop(); break;
			case 'reload': this.reload(); break;
			case 'rename': {
				const renameable = files.filter(icon => icon.kind === 'regular');
				if (renameable.length === 1) await this.fileUtils.renameFile(renameable[0].path, time, intent.monitorId);
				else if (renameable.length > 1) await this.fileUtils.bulkRename();
				else throw new FileOperationError('Rename Error', 'The files could not be renamed',
					'None of the icons selected support being renamed.');
				break;
			}
			case 'trash':
				await this.fileUtils.trashFiles(files.filter(icon => icon.kind === 'regular').map(icon => icon.path), time, intent.monitorId);
				break;
			case 'delete':
				await this.fileUtils.unlinkFiles(files.filter(icon => icon.kind === 'regular').map(icon => icon.path), time, intent.monitorId);
				break;
			case 'empty-trash': await this.fileUtils.emptyTrash(time, intent.monitorId); break;
			case 'properties': await this.fileUtils.showPropertiesDialog(paths, time, intent.monitorId); break;
			case 'open-with':
			case 'default-app':
				if (paths.length === 1) await this.fileUtils.displayAppChooserDialog(paths[0], true, time, intent.action === 'default-app', intent.monitorId);
				break;
			case 'cut':
			case 'copy':
			case 'paste':
			case 'paste-into':
				throw Error('Guest clipboard service is not connected to native ports');
		}
	}

	async drop(intent: DropIntent): Promise<void> {
		const state = this.states.get(intent.monitorId);
		if (!state?.frame?.grid) return;
		const target = intent.targetId ? this.fileModel?.getIcon(intent.targetId) : undefined;
		const files = this.selectedFiles(intent.ids);
		const sources = files.filter(icon => icon.kind === 'regular').map(icon => icon.path);
		const external = intent.uris.flatMap(uri => {
			const path = localFilePath(uri);
			return path === undefined ? [] : [path];
		});
		if (target?.path === 'trash:///') {
			await this.fileUtils.trashFiles(sources.length ? sources : external, intent.time, intent.monitorId);
			return;
		}
		if (target && !target.directory && this.isExecutableIcon(target)) {
			const droppedFiles = sources.length ? sources : external;
			if (droppedFiles.length && !droppedFiles.includes(target.path)) {
				await this.fileUtils.execute(target.path, this.folder, droppedFiles, intent.time);
				return;
			}
		}
		if (target?.directory && !sources.includes(target.path)) {
			const transfer = buildTransferFileLists(intent.action, sources.length ? sources : external, target.path);
			await this.fileUtils.transferFiles(intent.action, transfer.sourceFiles, transfer.destFiles, intent.time);
			return;
		}
		if (!intent.ids.length && external.length) {
			// External URI drop into the desktop directory is a file transfer.
			const transfer = buildTransferFileLists(intent.action, external, this.folder);
			await this.fileUtils.transferFiles(intent.action, transfer.sourceFiles, transfer.destFiles, intent.time);
			return;
		}
		if (intent.action !== 'move' || intent.row < 0 || intent.col < 0) return;
		const grid = state.frame.grid;
		const view = new XfdesktopIconView(grid, this.setting('/desktop-icons/gravity', 0));
		const selected = new Set(intent.ids);
		const existing = state.frame.icons.filter(icon => !selected.has(icon.id));
		view.placeItems(existing.map(icon => ({ id: icon.id, row: icon.row, col: icon.col, placed: false })));
		const sourceMonitors = new Map<string, string>();
		const moving = [...this.states.values()].flatMap(other =>
			(other.frame?.icons ?? []).filter(icon => selected.has(icon.id)).map(icon => {
				sourceMonitors.set(icon.id, other.monitor.id);
				return icon;
			}));
		const origin = moving.find(icon => icon.id === intent.ids[0]) ?? moving[0];
		if (!origin) return;
		for (const icon of [origin, ...moving.filter(icon => icon !== origin)]) {
			const item: ViewItem = { id: icon.id, row: -1, col: -1, placed: false };
			let row = intent.row + icon.row - origin.row;
			let col = intent.col + icon.col - origin.col;
			if (!view.placeItemInGridAt(item, row, col)) {
				const slot = view.getNextFreeGridPosition(-1, -1);
				if (!slot) continue;
				row = slot.row;
				col = slot.col;
				view.placeItemInGridAt(item, row, col);
			}
			if (icon.kind === 'window') this.windowManager.moveIcon(icon.id, state.monitor, row, col, sourceMonitors.get(icon.id));
			else this.positions!.configs.setIconPosition(state.positions, icon.id, row, col, 0n);
		}
		this.publishIcons();
	}

	async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;
		for (const controller of this.pendingDesktopEditors.keys()) controller.abort();
		for (const cleanup of this.cleanups.splice(0)) cleanup();
		for (const cleanup of this.templateWatches.splice(0)) cleanup();
		this.windowModel.finalize();
		this.fileModel?.dispose();
		for (const icons of this.retired.values()) for (const icon of icons) icon.release?.();
		this.retired.clear();
		this.states.clear();
		await this.queue;
		await this.positions?.dispose();
	}
}

/** What the native port does when the application's process ends. */
export interface XfdesktopLifecycle {
	exit(status: number): void | Promise<void>;
}

/** The worker program: one xfdesktop process. */
export class XfdesktopProgram implements WorkerProgram {
	private readonly channel: XfconfChannel;
	private readonly desktopMenu: DesktopMenu;
	private readonly windowListMenu: WindowListMenu;
	readonly backend: XfdesktopWorker;
	private app?: XfdesktopApplication;
	private debugEnabled = false;
	private disposed = false;

	constructor(private readonly context: WorkerContext, private readonly lifecycle?: XfdesktopLifecycle) {
		const services = context.services;
		this.channel = services.xfconf.channel(XFDESKTOP_CHANNEL);
		let backend: XfdesktopWorker | undefined;
		this.desktopMenu = new DesktopMenu(services.garcon, () => backend?.menuChanged());
		this.windowListMenu = new WindowListMenu(() => backend?.menuChanged());
		backend = new XfdesktopWorker(context, this.channel, this.desktopMenu, this.windowListMenu, () => this.app?.getDesktops() ?? []);
		this.backend = backend;
	}

	async start(argv: readonly string[] = ['xfdesktop']): Promise<void> {
		await this.backend.prepare();
		const app = new XfdesktopApplication({
			services: this.context.services, channel: this.channel,
			send: (type, payload) => { if (!this.disposed) this.context.send(type, payload); },
			exit: async status => { await this.lifecycle?.exit(status); },
			desktopMenu: this.desktopMenu, windowListMenu: this.windowListMenu,
			menuItems: this.backend.menuItems, desktopDirectory: this.backend.getFolder(),
			iconBackend: this.backend, reportError: this.backend.reportError,
			debugSet: enabled => {
				this.debugEnabled = enabled;
				if (this.debugEnabled) console.debug('DBG[xfdesktop-common.c:421] xfdesktop_debug_set(): debugging enabled');
			},
		});
		this.app = app;
		const status = main(app, argv);
		if (status >= 0) throw new XfdesktopExit(status);
		await this.backend.start();
	}

	getApplication(): XfdesktopApplication | undefined {
		return this.app;
	}

	async receive(programMessage: ProgramMessage): Promise<void> {
		const app = this.app;
		if (!app || this.disposed) return;
		try {
			const payload = programMessage.payload as unknown;
			switch (programMessage.type) {
				// The view-side XfdesktopIconView: mirrored state, signals and drags.
				case ICON_VIEW_MESSAGE: XfdesktopIconViewProxy.receive(payload as IconViewToWorker); break;
				case 'desktop-ack': this.backend.acknowledgeIcons(Number(payload)); break;
				case 'desktop-action': {
					const intent = payload as ActionIntent;
					// F5 in the icon view is the reload accelerator upstream, and
					// Arrange Desktop Icons is the manager's sort_icons with its
					// confirmation dialog.
					const desktop = app.getDesktop(intent.monitorId) ?? app.getDesktops()[0];
					if (intent.action === 'reload') app.desktopActionReload();
					else if (intent.action === 'arrange' && desktop) app.iconViewMenuArrange(desktop);
					else await this.backend.action(intent);
					break;
				}
				case 'desktop-drop': await this.backend.drop(payload as DropIntent); break;
				case 'desktop-ready':
					app.viewReady();
					this.backend.publishIcons();
					this.backend.resendMenus();
					break;
				case 'desktop-event': {
					const { id, event } = payload as { id: string; event: XfceDesktopEvent };
					app.getDesktop(id)?.handleEvent(event);
					break;
				}
				case 'desktop-popup-menu': app.getDesktop(String(payload))?.popupMenu(); break;
				case 'desktop-crossing': {
					const { id, enter } = payload as { id: string; enter: boolean };
					app.getDesktop(id)?.enterLeaveEvent(enter);
					break;
				}
				case 'desktop-focus': {
					const { id, focus } = payload as { id: string; focus: boolean };
					app.getDesktop(id)?.focusInOutEvent(focus);
					break;
				}
				case 'desktop-style-updated': app.getDesktop(String(payload))?.styleUpdated(); break;
				case 'desktop-menu-activate': {
					const { serial, action, time } = payload as { serial: number; action: string; time: number };
					app.menuActivated(serial, action, time);
					break;
				}
				case 'desktop-menu-deactivated': app.menuDeactivated(Number(payload)); break;
				case 'desktop-dialog-response': app.dialogResponse(payload as DesktopDialogResponse); break;
			}
		} catch (error) {
			this.backend.reportError(error);
		}
	}

	/**
	 * A command line from another invocation (org.gtk.Application
	 * CommandLine). Returns its exit status.
	 */
	async launch(argv: readonly string[]): Promise<number> {
		const app = this.app;
		if (!app || app.isQuitting()) throw Error('xfdesktop is not running');
		return app.commandLine(argv, true);
	}

	/** SIGTERM: xfdesktop_handle_quit_signals, then the process is gone. */
	async dispose(): Promise<void> {
		if (this.disposed) return;
		const app = this.app;
		if (app) {
			if (!app.isQuitting()) app.deliverSignal(15);
			if (!app.isQuitting()) app.quit();
			await app.whenFinished();
		}
		this.disposed = true;
		await this.backend.dispose();
	}
}

export async function createWorker(context: WorkerContext, lifecycle?: XfdesktopLifecycle, argv: readonly string[] = ['xfdesktop']): Promise<XfdesktopProgram> {
	const program = new XfdesktopProgram(context, lifecycle);
	try {
		await program.start(argv);
		return program;
	} catch (error) {
		await program.dispose();
		throw error;
	}
}
