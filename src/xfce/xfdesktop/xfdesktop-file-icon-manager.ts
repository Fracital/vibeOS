// xfdesktop src/xfdesktop-file-icon-manager.c, 37729c47 with the wasm
// patches (deferred monitor updates, freeze counting).
// Copyright(c) 2006,2024 Brian Tarricone, <brian@tarricone.org>
// Copyright(c) 2006 Benedikt Meurer, <benny@xfce.org>
// Copyright(c) 2010-2011 Jannis Pohlmann, <jannis@xfce.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker side. GtkMenus are XfdesktopMenuShell descriptions, dialogs go to
// the injected dialog runner, and GIO calls that block in C are awaited.
// HAVE_THUNARX is absent: no ThunarX menu or property page providers.
import type { FileInfo, PlatformServices } from '../../vgtk/platform/index.ts';
import type { MonitorInfo } from '../../vgtk/display.ts';
import { XfdesktopIconViewManager, XfdesktopIconViewManagerSortFlags, type XfdesktopContextMenu } from './xfdesktop-icon-view-manager.ts';
import type { XfceDesktopHandle } from './xfce-desktop-handle.ts';
import { XfdesktopIconViewModelColumn, type GtkSortType, type GtkTargetEntry } from './xfdesktop-icon-view-handle.ts';
import { GtkAccelMap, xfceGtkAccelGroupConnectActionEntries, xfceGtkAccelGroupDisconnectActionEntries, type XfceGtkActionEntry } from './common/gtk-accel.ts';
import { getFileIconManagerActions, XfdesktopFileIconManagerActions } from './common/xfdesktop-keyboard-shortcuts.ts';
import { xfconfGPropertyBind, xfconfGPropertyUnbind } from './common/xfconf-binding.ts';
import { PositionLevel, newPositionConfig, getMonitorDisplayNames, type PositionConfig } from './icon-positions.ts';
import { fileListFromString, fileUri, localFilePath } from './file-utils.ts';
import { FileDragAction, fileInfoGetCanWrite, fileInfoHasCanWrite, fileInfoIsDirectory, iconIsWritableDirectory, selectDragAction as selectDragActionCore } from './file-icons/drop-action.ts';
import {
	XfdesktopMenuActions, XfdesktopMenuShell, addMenuItem, addMenuSeparator, gMarkupEscapeText,
	xfdesktopMenuCreateMenuItemWithMarkup, xfdesktopMenuCreateMenuItemWithMnemonic, type XfdesktopMenuItem,
} from './xfdesktop-file-icon-manager-menu.ts';
import {
	XFDESKTOP_FILE_ICON_MODEL_ERROR, XfdesktopFileIconModelErrorCode,
	type CreateDesktopFileCallback, type XfdesktopAppInfo, type XfdesktopCachedIconPosition, type XfdesktopClipboardManager,
	type XfdesktopDragContext, type XfdesktopFileIcon, type XfdesktopFileIconManagerDialogRunner, type XfdesktopFileIconManagerProperties,
	type XfdesktopFileIconModelFilterSource, type XfdesktopFileIconModelSource, type XfdesktopFileIconViewHandle,
	type XfdesktopFileIconViewHolder, type XfdesktopGError, type XfdesktopIconPositionStore, type XfdesktopMonitorChooserDialog,
	type XfdesktopMonitorChooserResponse, type XfdesktopPopupMenu, type XfdesktopSelectionData, type XfdesktopSelectionDataSink,
	type XfdesktopXfwMonitor, type XfceMessageDialogDescription, type XfdesktopTemplateFileInfo,
	type XfdesktopOutputStream as XfdesktopOutputStreamLike,
} from './xfdesktop-file-icon-manager-types.ts';

export * from './xfdesktop-file-icon-manager-types.ts';

// GIOErrorEnum values desktop_file_created tests.
export const enum GIoErrorCode {
	NotSupported = 15,
	Cancelled = 19,
}

const TEXT_URI_LIST_NAME = 'text/uri-list';
const XDND_DIRECT_SAVE0_NAME = 'XdndDirectSave0';
const APPLICATION_OCTET_STREAM_NAME = 'application/octet-stream';
const NETSCAPE_URL_NAME = '_NETSCAPE_URL';

// xfdesktop-common.h
const DESKTOP_MENU_DELETE = '/desktop-menu/show-delete';
const DESKTOP_ICONS_SHOW_HIDDEN_FILES = '/desktop-icons/show-hidden-files';
export const XFDESKTOP_FILE_INFO_NAMESPACE = 'access::*,id::*,mountable::*,preview::*,standard::*,time::*,thumbnail::*,trash::*,unix::*,metadata::*';

// meson BINDIR of the wasm build.
const BINDIR = '/usr/bin';

// xfdesktop-icon-view.c XFDESKTOP_ICON_NAME and TARGET_XFDESKTOP_ICON:
// xfdesktop_icon_view_get_icon_drag_target and _get_icon_drag_info.
export const XFDESKTOP_ICON_DRAG_TARGET = 'XFDESKTOP_ICON';
export const XFDESKTOP_ICON_DRAG_INFO = 9999;

export const enum XfdesktopFileIconManagerTarget {
	TextUriList = 1000,
	XdndDirectSave0 = 1001,
	ApplicationOctetStream = 1002,
	NetscapeUrl = 1003,
}

// GtkTargetFlags
const GTK_TARGET_SAME_APP = 1 << 0;
const GTK_TARGET_SAME_WIDGET = 1 << 1;
const GTK_TARGET_OTHER_APP = 1 << 2;
const GTK_TARGET_OTHER_WIDGET = 1 << 3;

// GdkModifierType masks for enable_drag_source.
const GDK_SHIFT_MASK = 1 << 0;
const GDK_CONTROL_MASK = 1 << 2;
const GDK_BUTTON1_MASK = 1 << 8;

// GtkResponseType
export const GTK_RESPONSE_ACCEPT = -3;
const GDK_CURRENT_TIME = 0;

// setting_bindings
const settingBindings = [
	{ setting: DESKTOP_MENU_DELETE, type: 'boolean', property: 'show-delete-menu' },
] as const;

export const dragTargets: readonly GtkTargetEntry[] = [
	{ target: TEXT_URI_LIST_NAME, flags: 0, info: XfdesktopFileIconManagerTarget.TextUriList },
];
export const dropTargets: readonly GtkTargetEntry[] = [
	{ target: TEXT_URI_LIST_NAME, flags: 0, info: XfdesktopFileIconManagerTarget.TextUriList },
	{ target: XDND_DIRECT_SAVE0_NAME, flags: 0, info: XfdesktopFileIconManagerTarget.XdndDirectSave0 },
	{ target: APPLICATION_OCTET_STREAM_NAME, flags: 0, info: XfdesktopFileIconManagerTarget.ApplicationOctetStream },
	{ target: NETSCAPE_URL_NAME, flags: 0, info: XfdesktopFileIconManagerTarget.NetscapeUrl },
];

// static XfdesktopClipboardManager *clipboard_manager, shared by every
// manager and dropped by the weak pointer when the last reference goes.
let clipboardManager: XfdesktopClipboardManager | null = null;
let clipboardManagerRefs = 0;

// GFile operations on the path-or-URI strings file icons carry.
export function gFileGetUri(file: string): string {
	return fileUri(file);
}

export function gFileEqual(a: string, b: string): boolean {
	return gFileGetUri(a) === gFileGetUri(b);
}

export function gFilePeekPath(file: string): string | null {
	return file.startsWith('/') ? file : localFilePath(file) ?? null;
}

export function gFileHasUriScheme(file: string, scheme: string): boolean {
	return gFileGetUri(file).toLowerCase().startsWith(scheme.toLowerCase() + ':');
}

export function gFileGetBasename(file: string): string | null {
	const path = gFilePeekPath(file);
	if (path !== null) {
		const trimmed = path.replace(/\/+$/, '');
		return trimmed ? trimmed.slice(trimmed.lastIndexOf('/') + 1) : '/';
	}
	const rest = /^[a-z][a-z0-9+.-]*:(?:\/\/[^/]*)?([^?#]*)/i.exec(file)?.[1];
	if (rest === undefined) return null;
	const leaf = rest.replace(/\/+$/, '').split('/').at(-1) ?? '';
	try { return leaf ? decodeURIComponent(leaf) : '/'; }
	catch { return leaf; }
}

export function gFileGetParent(file: string): string | null {
	const path = gFilePeekPath(file);
	if (path !== null) {
		const trimmed = path.replace(/\/+$/, '');
		if (!trimmed) return null;
		const slash = trimmed.lastIndexOf('/');
		return slash <= 0 ? '/' : trimmed.slice(0, slash);
	}
	const match = /^([a-z][a-z0-9+.-]*:(?:\/\/[^/]*)?)([^?#]*)/i.exec(file);
	if (!match) return null;
	const rest = match[2].replace(/\/+$/, '');
	if (!rest) return null;
	const slash = rest.lastIndexOf('/');
	return match[1] + (slash <= 0 ? '/' : rest.slice(0, slash));
}

export function gFileGetChild(file: string, name: string): string {
	const path = gFilePeekPath(file);
	if (path !== null) return path.endsWith('/') ? path + name : path + '/' + name;
	return (file.endsWith('/') ? file : file + '/') + encodeURIComponent(name);
}

// g_filename_display_basename on a URI string.
function gFilenameDisplayBasename(name: string): string {
	const trimmed = name.replace(/\/+$/, '');
	return trimmed ? trimmed.slice(trimmed.lastIndexOf('/') + 1) : '/';
}

// g_strcmp0 on UTF-8: code point order, not UTF-16 unit order.
function gStrcmp0(a: string | null, b: string | null): number {
	if (a === b) return 0;
	if (a === null) return -1;
	if (b === null) return 1;
	const ca = [...a].map(ch => ch.codePointAt(0)!);
	const cb = [...b].map(ch => ch.codePointAt(0)!);
	for (let i = 0; i < Math.min(ca.length, cb.length); i++) {
		if (ca[i] !== cb[i]) return ca[i] - cb[i];
	}
	return ca.length - cb.length;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// gtk_drag_dest_find_target (GTK 3.24 gtkdnd.c): the first destination
// target, in list order, that the source offers and whose flags allow it.
export function gtkDragDestFindTarget(widget: string, context: XfdesktopDragContext, targetList: readonly GtkTargetEntry[] | null): string | null {
	const sourceWidget = context.sourceWidget;
	if (targetList == null) return null;
	for (const pair of targetList) {
		if (context.targets.includes(pair.target)) {
			if ((!(pair.flags & GTK_TARGET_SAME_APP) || sourceWidget !== null)
				&& (!(pair.flags & GTK_TARGET_SAME_WIDGET) || sourceWidget === widget)
				&& (!(pair.flags & GTK_TARGET_OTHER_APP) || sourceWidget === null)
				&& (!(pair.flags & GTK_TARGET_OTHER_WIDGET) || sourceWidget !== widget)) {
				return pair.target;
			}
		}
	}
	return null;
}

interface MonitorData {
	fmanager: XfdesktopFileIconManager;
	holder: XfdesktopFileIconViewHolder;
	filter: XfdesktopFileIconModelFilterSource;
	positionConfig: PositionConfig | null;
	awaitingFirstModel: boolean;
	/** Icon view signal handlers, released with the holder. */
	signals: number[];
}

interface MonitorConfigurationResponseData {
	fmanager: XfdesktopFileIconManager;
	desktop: XfceDesktopHandle;
	dialog: { destroy(): void };
	candidates: PositionConfig[];
	monitorList: PositionConfig[];
	fallback: PositionConfig;
}

interface CreateDesktopFileWithPositionData {
	cancellable: AbortController;
	mdata: MonitorData | null;
	destRow: number;
	destCol: number;
}

interface XdsDropData {
	context: XfdesktopDragContext;
	newFile: string;
	fileData: Uint8Array;
}

/** The GtkMenu get_context_menu returns. */
export interface XfdesktopFileIconManagerMenu extends XfdesktopContextMenu, XfdesktopPopupMenu {
	items: XfdesktopMenuItem[];
}

/** Holder used when the integrator supplies none: Broadway has no menu parent. */
function defaultIconViewHolder(desktop: XfceDesktopHandle, iconView: XfdesktopFileIconViewHandle): XfdesktopFileIconViewHolder {
	return {
		getDesktop: () => desktop,
		getIconView: () => iconView,
		getMenuParent: () => null,
		destroy: () => iconView.destroy(),
	};
}

let nextMenuSerial = 0;

export class XfdesktopFileIconManager extends XfdesktopIconViewManager {
	private ready = false;
	private fmFreezeCount = 0;
	// Dirty work survives nested thaws; ordinary resize alone needs no update.
	private monitorUpdatePending = false;

	private model: XfdesktopFileIconModelSource | null = null;
	// XfwMonitor (owner) -> MonitorData (owner), keyed by monitor id.
	private monitorData: Map<string, MonitorData> | null = new Map();
	private readonly positionStore: XfdesktopIconPositionStore;
	private monitorConfigDatas: MonitorConfigurationResponseData[] = [];

	private readonly folder: string;
	private readonly desktopIcon: XfdesktopFileIcon;

	private dragDropped = false;
	private dragDataReceived = false;
	private iconOnDropDest: XfdesktopFileIcon | null = null;
	private draggedFiles: string[] | null = null;
	private xdndDirectSaveDestination: string | null = null;
	// drag-motion answers gdk_drag_status after awaited GIO queries; a newer
	// motion or a leave makes the older answer stale.
	private dragMotionSerial = 0;

	private pendingCreatedDesktopFiles: CreateDesktopFileWithPositionData[] = [];
	// Desktops whose begin_create_icon_view awaits the legacy migration.
	private readonly pendingMigrations = new Set<XfceDesktopHandle>();

	private showDeleteMenu = true;

	private readonly props: XfdesktopFileIconManagerProperties;
	private readonly fileDialogs: XfdesktopFileIconManagerDialogRunner;
	private readonly xfwMonitors = new Map<string, XfdesktopXfwMonitor>();
	private readonly fmBindings: number[] = [];
	private fmAccelMapSignal = 0;
	private clipboardSignal = 0;
	private readonly modelSignals: number[] = [];

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_class_init
	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_init
	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_set_property
	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_constructed
	constructor(properties: XfdesktopFileIconManagerProperties) {
		super(properties);
		this.props = properties;
		this.fileDialogs = properties.dialogs;
		this.folder = properties.folder;
		this.desktopIcon = properties.desktopIcon;
		this.positionStore = properties.positionStore;
		this.setProperty('show-delete-menu', true);

		// G_OBJECT_CLASS(parent_class)->constructed
		this.constructedBase();

		this.fileIconAccelMapChanged();
		// G_CONNECT_SWAPPED | G_CONNECT_AFTER
		this.fmAccelMapSignal = GtkAccelMap.get().connect('changed', () => this.fileIconAccelMapChanged(), { after: true });

		if (clipboardManager == null) {
			clipboardManager = properties.clipboardManagerGetForDisplay();
		}
		clipboardManagerRefs++;

		this.clipboardSignal = clipboardManager.connect('changed', () => this.clipboardChanged());

		if (!properties.fileUtils.dbusInit()) {
			console.warn('Unable to initialise D-Bus.  Some xfdesktop features may be unavailable.');
		}

		// HAVE_THUNARX: no provider factory.

		// The desktop icon and the loaded position configs come from
		// xfdesktopFileIconManagerNew, which awaits their GIO reads.

		const channel = this.getChannel();
		this.model = properties.newModel(channel, this.folder);
		const model = this.model;
		this.modelSignals.push(
			model.connect('ready', () => this.modelReady()),
			model.connect('error', (_model, error: XfdesktopGError) => this.modelError(error)),
			model.connect('icon-position-request', (_model, icon: XfdesktopFileIcon) => this.getCachedIconPosition(icon)),
			model.connect('icon-removed', (_model, icon: XfdesktopFileIcon) => this.modelIconRemoved(icon)),
		);

		for (const desktop of this.getDesktops()) {
			this.desktopAddedImpl(desktop);
		}

		for (const binding of settingBindings) {
			this.fmBindings.push(xfconfGPropertyBind(channel, binding.setting, binding.type, this, binding.property));
		}

		model.reload();
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_set_property
	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_get_property
	protected override propertyChanged(name: string, value: unknown): void {
		if (name === 'show-delete-menu') {
			this.showDeleteMenu = value === true;
		} else {
			super.propertyChanged(name, value);
		}
	}

	/** The "folder" property. */
	getFolder(): string {
		return this.folder;
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_dispose
	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_finalize
	override dispose(): void {
		void this.disposeAsync();
	}

	/** dispose and finalize; resolves once the position file is flushed. */
	async disposeAsync(): Promise<void> {
		if (this.monitorData === null) return;

		// Dialog destruction runs chooser cleanup; never complete a deferred
		// topology update while the manager itself is being disposed.
		this.freeze();

		while (this.monitorConfigDatas.length) {
			const mcrdata = this.monitorConfigDatas[0];
			// Remove the entry first so disposal cannot loop on that dialog.
			this.monitorConfigDatas.shift();
			mcrdata.dialog.destroy();
		}
		this.pendingMigrations.clear();

		GtkAccelMap.get().disconnect(this.fmAccelMapSignal);

		const actions = getFileIconManagerActions(fileIconManagerActionFixup);
		xfceGtkAccelGroupDisconnectActionEntries(this.getAccelGroup(), actions);

		for (const cdfwpdata of this.pendingCreatedDesktopFiles) {
			cdfwpdata.mdata = null;
			cdfwpdata.cancellable.abort();
		}
		this.pendingCreatedDesktopFiles = [];

		const monitorData = this.monitorData;
		this.monitorData = null;
		for (const mdata of monitorData.values()) this.monitorDataFree(mdata);

		for (const id of this.fmBindings.splice(0)) xfconfGPropertyUnbind(id);
		if (this.model) {
			for (const id of this.modelSignals.splice(0)) this.model.disconnect(id);
			this.model.dispose();
			this.model = null;
		}

		super.dispose();

		// finalize
		const flushed = this.positionStore.dispose();

		if (clipboardManager) {
			clipboardManager.disconnect(this.clipboardSignal);
			if (--clipboardManagerRefs === 0) clipboardManager = null;
		}

		// HAVE_THUNARX: no providers to release.

		this.props.fileUtils.dbusCleanup();

		await flushed;
	}

	private positionConfigs() {
		return this.positionStore.configs;
	}

	private reportError(error: unknown): void {
		if (this.props.reportError) this.props.reportError(error);
		else console.warn(errorMessage(error));
	}

	// The utilities show their own dialogs; anything they reject with is
	// routed to the error sink instead of being dropped.
	private run(operation: Promise<unknown>): void {
		const tracked = operation.then(() => {}, error => this.reportError(error));
		this.pendingOperations.add(tracked);
		void tracked.finally(() => this.pendingOperations.delete(tracked));
	}

	private readonly pendingOperations = new Set<Promise<void>>();

	/** Resolves once every operation started by a callback so far has settled. */
	async settled(): Promise<void> {
		while (this.pendingOperations.size) await Promise.all([...this.pendingOperations]);
	}

	private messageDialog(parent: XfceDesktopHandle | null, dialog: XfceMessageDialogDescription): void {
		this.run(this.fileDialogs.messageDialog(parent, dialog));
	}

	/** The XfwMonitor for a display monitor; one stable object per monitor. */
	xfwMonitor(info: MonitorInfo): XfdesktopXfwMonitor {
		const description = this.props.describeMonitor(info);
		// The persisted Broadway identity uses the initial GDK snapshot;
		// live layout and filtering continue to use info.
		const geometry = description.geometry ?? { x: info.x, y: info.y, width: info.width, height: info.height };
		let monitor = this.xfwMonitors.get(info.id);
		if (!monitor) {
			monitor = { id: description.id, displayName: description.displayName, geometry: { ...geometry }, info };
			this.xfwMonitors.set(info.id, monitor);
		} else {
			monitor.info = info;
			monitor.displayName = description.displayName;
			monitor.geometry = { ...geometry };
		}
		return monitor;
	}

	// xfw_screen_get_primary_monitor
	private primaryMonitor(): XfdesktopXfwMonitor | null {
		const primary = this.getScreen().display.monitors().find(monitor => monitor.primary);
		return primary ? this.xfwMonitor(primary) : null;
	}

	// xfdesktop-file-icon-manager.c monitor_data_for_icon_view
	private monitorDataForIconView(iconView: string): MonitorData | null {
		for (const mdata of this.monitorData?.values() ?? []) {
			if (mdata.holder.getIconView().monitorId === iconView) {
				return mdata;
			}
		}

		return null;
	}

	// xfdesktop-file-icon-manager.c monitor_data_free
	private monitorDataFree(mdata: MonitorData): void {
		if (mdata.positionConfig !== null) {
			const desktop = mdata.holder.getDesktop();
			const monitor = this.xfwMonitor(desktop.getMonitor());
			this.positionConfigs().unassignMonitor(monitor);
		}
		const iconView = mdata.holder.getIconView();
		for (const id of mdata.signals.splice(0)) iconView.disconnect(id);
		mdata.holder.destroy();
		mdata.filter.dispose();
	}

	// xfdesktop-file-icon-manager.c monitor_configuration_response_data_free
	private monitorConfigurationResponseDataFree(mcrdata: MonitorConfigurationResponseData): void {
		const index = this.monitorConfigDatas.indexOf(mcrdata);
		if (index >= 0) this.monitorConfigDatas.splice(index, 1);
		this.thaw();
	}

	// xfdesktop-file-icon-manager.c create_desktop_file_with_position_data_free
	private createDesktopFileWithPositionDataFree(cdfwpdata: CreateDesktopFileWithPositionData): void {
		if (cdfwpdata.mdata !== null) {
			const index = this.pendingCreatedDesktopFiles.indexOf(cdfwpdata);
			if (index >= 0) this.pendingCreatedDesktopFiles.splice(index, 1);
		}
	}

	// xfdesktop-file-icon-manager.c xds_drop_data_free: JS lifetime.

	// xfdesktop-file-icon-manager.c toplevel_window_for_monitor_data
	// The icon view's toplevel is the desktop window.
	private toplevelWindowForMonitorData(mdata: MonitorData | null): XfceDesktopHandle | null {
		return mdata ? mdata.holder.getDesktop() : null;
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_open_icon
	private openIcon(mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();
		const selected = this.getSelectedIcons(iconView);
		if (selected.length === 1) {
			const icon = selected[0];
			icon.activate?.(this.toplevelWindowForMonitorData(mdata));
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_executed
	private menuExecuted(mdata: MonitorData): void {
		this.openIcon(mdata);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_open_all
	private menuOpenAll(mdata: MonitorData): void {
		this.activateSelected(mdata);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_rename
	private rename(mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();
		const selected = this.getSelectedIcons(iconView);
		const files: string[] = [];
		for (const icon of selected) {
			// create a list of GFiles from selected icons that can be renamed
			if (icon.canRenameFile()) files.push(icon.peekFile()!);
		}

		const toplevel = this.toplevelWindowForMonitorData(mdata);
		if (files.length === 1) {
			// rename dialog for a single icon
			this.run(this.props.fileUtils.renameFile(files[0], toplevel));
		} else if (files.length > 1) {
			// Bulk rename for multiple icons selected
			const desktop = this.desktopIcon.peekFile();
			this.run(this.props.fileUtils.bulkRename(desktop, files, toplevel));
		} else {
			// Nothing valid to rename
			this.messageDialog(toplevel, {
				title: 'Rename Error', iconName: 'dialog-error',
				primary: 'The files could not be renamed',
				secondary: 'None of the icons selected support being renamed.',
				buttons: [{ iconName: 'window-close', label: '_Close', response: GTK_RESPONSE_ACCEPT }],
			});
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_rename
	private menuRename(mdata: MonitorData): void {
		this.rename(mdata);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_delete_selected
	private deleteSelected(mdata: MonitorData, forceDelete: boolean): void {
		const iconView = mdata.holder.getIconView();
		const selected = this.getSelectedIcons(iconView);

		const deletableFiles: string[] = [];
		for (const icon of selected) {
			if (icon.canDeleteFile() && icon.peekFile() != null) {
				const file = icon.peekFile()!;
				deletableFiles.unshift(file);
			}
		}

		if (deletableFiles.length) {
			const toplevel = this.toplevelWindowForMonitorData(mdata);
			if (!forceDelete) {
				this.run(this.props.fileUtils.trashFiles(deletableFiles, toplevel));
			} else {
				this.run(this.props.fileUtils.unlinkFiles(deletableFiles, toplevel));
			}
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_app_info_executed
	// The app info travels in the closure instead of widget qdata.
	private menuAppInfoExecuted(appInfo: XfdesktopAppInfo | null, mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();
		const selected = this.getSelectedIcons(iconView).map(icon => icon.peekFile()!);

		// get the app info related to this menu item
		if (appInfo != null) {
			// try to launch the application
			const launch = this.props.fileUtils.appInfoLaunch(appInfo, this.folder, selected);
			void launch.catch(error => {
				const toplevel = this.toplevelWindowForMonitorData(mdata);
				const primary = 'Unable to launch "' + gMarkupEscapeText(appInfo.name) + '":';
				this.messageDialog(toplevel, {
					title: 'Launch Error', iconName: 'dialog-error', primary, secondary: errorMessage(error),
					buttons: [{ iconName: 'window-close', label: '_Close', response: GTK_RESPONSE_ACCEPT }],
				});
			});
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_open_folder
	private menuOpenFolder(mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();
		const selected = this.getSelectedIcons(iconView).map(icon => icon.peekFile()!);

		if (selected.length) {
			this.run(this.props.fileUtils.openFolders(selected, this.toplevelWindowForMonitorData(mdata)));
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_open_desktop
	private menuOpenDesktop(mdata: MonitorData): void {
		const file = this.desktopIcon.peekFile();

		if (file != null) {
			this.run(this.props.fileUtils.openFolders([file], this.toplevelWindowForMonitorData(mdata)));
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_other_app
	private menuOtherApp(mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();
		const selected = this.getSelectedIcons(iconView);
		if (selected.length === 1) {
			const icon = selected[0];
			const file = icon.peekFile()!;
			const toplevel = this.toplevelWindowForMonitorData(mdata);
			this.run(this.props.fileUtils.displayAppChooserDialog(file, true, false, toplevel));
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_set_default_app
	private menuSetDefaultApp(mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();
		const selected = this.getSelectedIcons(iconView);
		if (selected.length === 1) {
			const icon = selected[0];
			const file = icon.peekFile()!;
			const toplevel = this.toplevelWindowForMonitorData(mdata);
			this.run(this.props.fileUtils.displayAppChooserDialog(file, true, true, toplevel));
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_cut_selected_files
	private cutSelectedFiles(mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();
		const selectedIcons = this.getSelectedIcons(iconView);
		if (selectedIcons.length) {
			clipboardManager!.cutFiles(selectedIcons);
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_cut
	private menuCut(mdata: MonitorData): void {
		this.cutSelectedFiles(mdata);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_copy_selected_files
	private copySelectedFiles(mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();
		const selected = this.getSelectedIcons(iconView);
		if (selected.length) {
			clipboardManager!.copyFiles(selected);
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_copy
	private menuCopy(mdata: MonitorData): void {
		this.copySelectedFiles(mdata);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_trash
	private menuTrash(mdata: MonitorData): void {
		this.deleteSelected(mdata, false);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_delete
	private menuDelete(mdata: MonitorData): void {
		this.deleteSelected(mdata, true);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_paste
	private menuPaste(mdata: MonitorData): void {
		clipboardManager!.pasteFiles(this.folder, this.toplevelWindowForMonitorData(mdata), null);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_paste_into_folder
	private pasteIntoFolder(mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();
		const selected = this.getSelectedIcons(iconView);
		if (selected.length === 1) {
			const icon = selected[0];
			const info = icon.peekFileInfo();
			if (info != null && fileInfoIsDirectory(info)) {
				const file = icon.peekFile()!;
				clipboardManager!.pasteFiles(file, this.toplevelWindowForMonitorData(mdata), null);
			}
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_paste_into_folder
	private menuPasteIntoFolder(mdata: MonitorData): void {
		this.pasteIntoFolder(mdata);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_arrange_icons
	private menuArrangeIcons(_mdata: MonitorData): void {
		this.run(this.sortIcons('ascending', XfdesktopIconViewManagerSortFlags.None));
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_next_background
	private menuNextBackground(mdata: MonitorData): void {
		// FIXME: need to handle spanning in a special way?
		const desktop = mdata.holder.getDesktop();
		desktop.cycleBackdrop();
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_show_selected_properties
	private showSelectedProperties(mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();
		const selected = this.getSelectedIcons(iconView).map(icon => icon.peekFile()!);

		if (selected.length) {
			const toplevel = this.toplevelWindowForMonitorData(mdata);
			this.run(this.props.fileUtils.showPropertiesDialog(selected, toplevel));
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_properties
	private menuProperties(mdata: MonitorData): void {
		this.showSelectedProperties(mdata);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_desktop_properties
	private desktopProperties(mdata: MonitorData): void {
		const file = this.desktopIcon.peekFile();
		this.run(this.props.fileUtils.showPropertiesDialog([file!], this.toplevelWindowForMonitorData(mdata)));
	}

	// xfdesktop-file-icon-manager.c xfdesktop_menu_item_from_app_info
	private menuItemFromAppInfo(mdata: MonitorData, _icon: XfdesktopFileIcon, appInfo: XfdesktopAppInfo, withMnemonic: boolean, withTitlePrefix: boolean): { item: XfdesktopMenuItem; activate: () => void } {
		let title: string;
		if (!withTitlePrefix) {
			title = appInfo.name;
		} else if (withMnemonic) {
			title = '_Open With "' + appInfo.name + '"';
		} else {
			title = 'Open With "' + appInfo.name + '"';
		}

		const gicon = appInfo.icon;

		let mi: XfdesktopMenuItem;
		if (withMnemonic) {
			mi = xfdesktopMenuCreateMenuItemWithMnemonic(title, gicon);
		} else {
			mi = xfdesktopMenuCreateMenuItemWithMarkup(title, gicon);
		}
		// gtk_image_set_pixel_size(img, 16)
		mi.pixelSize = 16;

		return { item: mi, activate: () => this.menuAppInfoExecuted(appInfo, mdata) };
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_free_icon_list_idled
	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_free_icon_list
	// The icon list and the activate table go at idle: GTK emits deactivate
	// before the chosen item's activate.
	private menuFreeIconList(selected: XfdesktopFileIcon[], actions: XfdesktopMenuActions): void {
		setTimeout(() => {
			selected.length = 0;
			actions.clear();
		}, 0);
	}

	// xfdesktop-file-icon-manager.c desktop_file_created
	private desktopFileCreated(desktopFile: string | null, error: XfdesktopGError | null, cdfwpdata: CreateDesktopFileWithPositionData): void {
		if (error != null) {
			if (!(error.domain === 'g-io-error-quark' && (error.code === GIoErrorCode.Cancelled || error.code === GIoErrorCode.NotSupported))) {
				this.messageDialog(this.toplevelWindowForMonitorData(cdfwpdata.mdata), {
					title: 'Launch Error', iconName: 'dialog-error',
					primary: 'Unable to launch "xfce-desktop-item-edit", which is required to create and edit launchers and links on the desktop.',
					secondary: error.message,
					buttons: [{ iconName: 'window-close', label: '_Close', response: GTK_RESPONSE_ACCEPT }],
				});
			}
		} else if (desktopFile != null && cdfwpdata.mdata !== null && this.model !== null) {
			// A NULL mdata is a monitor or manager that went away first; C
			// cancels those, so their callback reports G_IO_ERROR_CANCELLED.
			const icon = this.model.getIconForFile(desktopFile);
			if (icon != null) {
				this.updateIconPosition(cdfwpdata.mdata, icon, cdfwpdata.destRow, cdfwpdata.destCol);
			} else {
				this.positionConfigs().setIconPosition(cdfwpdata.mdata.positionConfig!,
					gFilePeekPath(desktopFile) ?? desktopFile, cdfwpdata.destRow, cdfwpdata.destCol, 0n);
			}
		}

		this.createDesktopFileWithPositionDataFree(cdfwpdata);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_edit_launcher
	private menuEditLauncher(file: string | null, mdata: MonitorData): void {
		if (file == null) return;

		const argv: string[] = ['xfce-desktop-item-edit'];

		// xfw_windowing_get() is Broadway here, never X11: no --display.

		const uri = gFileGetUri(file);
		argv.push(uri);

		void this.props.gio.spawnAsync(argv).catch(error => {
			this.messageDialog(this.toplevelWindowForMonitorData(mdata), {
				title: 'Launch Error', iconName: 'dialog-error',
				primary: 'Unable to launch "xfce-desktop-item-edit", which is required to create and edit launchers and links on the desktop.',
				secondary: errorMessage(error),
				buttons: [{ iconName: 'window-close', label: '_Close', response: GTK_RESPONSE_ACCEPT }],
			});
		});
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_create_launcher
	private menuCreateLauncher(type: 'Application' | 'Link', destRow: number, destCol: number, mdata: MonitorData): void {
		const cdfwpdata: CreateDesktopFileWithPositionData = {
			cancellable: new AbortController(),
			mdata,
			destRow,
			destCol,
		};
		this.pendingCreatedDesktopFiles.unshift(cdfwpdata);

		this.props.fileUtils.createDesktopFile(this.folder, type, null, null, cdfwpdata.cancellable.signal,
			(file, error) => this.desktopFileCreated(file, error, cdfwpdata));
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_create_folder
	private async createFolder(mdata: MonitorData, destRow: number, destCol: number, parent: XfceDesktopHandle | null): Promise<void> {
		const newFolder = await this.props.fileUtils.promptForNewFolderName(this.folder, parent);
		if (newFolder != null) {
			if (destRow !== -1 && destCol !== -1) {
				this.positionConfigs().setIconPosition(mdata.positionConfig!, gFilePeekPath(newFolder) ?? newFolder, destRow, destCol, 0n);
			}

			await this.props.fileUtils.createFolder(newFolder, parent);
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_create_folder
	private menuCreateFolder(destRow: number, destCol: number, mdata: MonitorData): void {
		const parent = this.toplevelWindowForMonitorData(mdata);
		this.run(this.createFolder(mdata, destRow, destCol, parent));
	}

	// xfdesktop-file-icon-manager.c create_from_template
	private async createFromTemplate(mdata: MonitorData, templateFile: string | null, destRow: number, destCol: number): Promise<void> {
		const parent = this.toplevelWindowForMonitorData(mdata);
		const destFile = await this.props.fileUtils.promptForTemplateFileName(this.folder, templateFile, parent);
		if (destFile != null) {
			if (destRow !== -1 && destCol !== -1) {
				this.positionConfigs().setIconPosition(mdata.positionConfig!, gFilePeekPath(destFile) ?? destFile, destRow, destCol, 0n);
			}

			await this.props.fileUtils.createFileFromTemplate(templateFile, destFile, parent);
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_template_item_activated
	private templateItemActivated(file: string | null, destRow: number, destCol: number, mdata: MonitorData): void {
		this.run(this.createFromTemplate(mdata, file, destRow, destCol));
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_fill_template_menu
	private fillTemplateMenu(menu: XfdesktopMenuShell, templateDir: string, mdata: MonitorData, destRow: number, destCol: number, recursive: boolean): void {
		const enumerator = this.props.templates.enumerateChildren(templateDir);

		if (enumerator == null) return;

		const files: TemplateFile[] = [];
		for (const info of enumerator) {
			// skip hidden & backup files
			if (info.isHidden || info.isBackup) {
				continue;
			}

			const file = gFileGetChild(templateDir, info.name);
			files.unshift({ file, info });
		}

		files.sort(compareTemplateFiles);

		for (const { file, info } of files) {
			// create and fill template submenu
			let submenu: XfdesktopMenuShell | null = null;
			if (info.directory) {
				submenu = new XfdesktopMenuShell(menu.actions);

				this.fillTemplateMenu(submenu, file, mdata, destRow, destCol, true);

				if (!submenu.getChildren().length) {
					continue;
				}
			}

			// generate a label by stripping off the extension
			let label = info.displayName;
			const dot = label.lastIndexOf('.');
			if (dot >= 0) label = label.slice(0, dot);

			// determine the icon to display
			const icon = info.icon;

			// allocate a new menu item
			const item = xfdesktopMenuCreateMenuItemWithMarkup(label, icon);

			// add the item to the menu
			if (submenu != null) {
				menu.append(item);
				item.kind = 'submenu';
				item.children = submenu.items;
			} else {
				menu.append(item, () => this.templateItemActivated(file, destRow, destCol, mdata));
			}
		}
		void recursive;
	}

	// xfdesktop-file-icon-manager.c xfdesktop_menu_create_menu_item_from_thunarx_menu_item:
	// HAVE_THUNARX is absent.

	// xfdesktop-file-icon-manager.c xfdesktop_settings_launch
	private async settingsLaunch(mdata: MonitorData): Promise<void> {
		let cmd = await this.props.gio.findProgramInPath('xfdesktop-settings');
		if (!cmd) cmd = BINDIR + '/xfdesktop-settings';

		try {
			await this.props.gio.spawnCommandLine(cmd);
		} catch (error) {
			// printf is to be translator-friendly
			const primary = 'Unable to launch "' + cmd + '":';
			this.messageDialog(this.toplevelWindowForMonitorData(mdata), {
				title: 'Launch Error', iconName: 'dialog-error', primary, secondary: errorMessage(error),
				buttons: [{ iconName: 'window-close', label: '_Close', response: GTK_RESPONSE_ACCEPT }],
			});
		}
	}

	// xfdesktop-file-icon-manager.c update_icon_monitors
	private updateIconMonitors(): void {
		const model = this.model!;
		for (const key of model.keys()) {
			const icon = model.getIcon(key);
			if (icon != null) {
				let changed = false;

				const identifier = icon.peekIdentifier();
				const found = this.positionConfigs().lookup(identifier);
				if (found) {
					changed = icon.setMonitor(found.monitor as XfdesktopXfwMonitor) || changed;
					changed = icon.setPosition(found.row, found.col) || changed;
				} else {
					const primary = this.primaryMonitor();
					changed = icon.setMonitor(primary) || changed;
				}

				if (changed) {
					model.rowChanged(key);
				}
			}
		}
	}

	// xfdesktop-file-icon-manager.c attach_monitor_model
	private attachMonitorModel(mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();

		mdata.awaitingFirstModel = false;
		iconView.setModel(mdata.filter);

		iconView.enableDragDest(dropTargets, FileDragAction.Link | FileDragAction.Copy | FileDragAction.Move);
	}

	// xfdesktop-file-icon-manager.c attach_monitor_models
	private attachMonitorModels(): void {
		if (!this.ready) {
			return;
		}

		for (const mdata of this.monitorData?.values() ?? []) {
			this.attachMonitorModel(mdata);
		}
	}

	// xfdesktop-file-icon-manager.c maybe_complete_monitor_update
	private maybeCompleteMonitorUpdate(): void {
		if (!this.monitorUpdatePending || this.fmFreezeCount > 0) {
			return;
		}

		this.monitorUpdatePending = false;

		// Resolve ownership against the complete assignment set before attaching
		// any new/deferred views, whose placement can persist icon coordinates.
		this.updateIconMonitors();
		this.attachMonitorModels();
	}

	// xfdesktop-file-icon-manager.c request_monitor_update
	private requestMonitorUpdate(): void {
		this.monitorUpdatePending = true;
		this.maybeCompleteMonitorUpdate();
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_freeze
	protected override freezeImpl(): void {
		++this.fmFreezeCount;
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_thaw
	protected override thawImpl(): void {
		if (this.fmFreezeCount <= 0) {
			console.error('xfdesktop_file_icon_manager_thaw: assertion \'fmanager->freeze_count > 0\' failed');
			return;
		}

		--this.fmFreezeCount;
		this.maybeCompleteMonitorUpdate();
	}

	// xfdesktop-file-icon-manager.c finish_create_icon_view
	private finishCreateIconView(desktop: XfceDesktopHandle, positionConfig: PositionConfig): void {
		const iconView = this.props.createIconView(desktop);
		const mdata: MonitorData = {
			// A NULL model also occurs during ordinary resize, so retain admission
			// separately until ownership is settled and the first model is attached.
			awaitingFirstModel: true,
			fmanager: this,
			positionConfig,
			holder: null as unknown as XfdesktopFileIconViewHolder,
			filter: null as unknown as XfdesktopFileIconModelFilterSource,
			signals: [],
		};

		const screen = this.getScreen();
		const channel = this.getChannel();
		// g_object_new construct properties, in their order.
		iconView.setPixbufColumn(XfdesktopIconViewModelColumn.Image);
		iconView.setIconOpacityColumn(XfdesktopIconViewModelColumn.ImageOpacity);
		iconView.setTextColumn(XfdesktopIconViewModelColumn.Label);
		iconView.setSearchColumn(XfdesktopIconViewModelColumn.Label);
		iconView.setSortPriorityColumn(XfdesktopIconViewModelColumn.SortPriority);
		iconView.setTooltipIconColumn(XfdesktopIconViewModelColumn.TooltipImage);
		iconView.setTooltipTextColumn(XfdesktopIconViewModelColumn.TooltipText);
		iconView.setRowColumn(XfdesktopIconViewModelColumn.Row);
		iconView.setColColumn(XfdesktopIconViewModelColumn.Col);
		iconView.setSelectionMode('multiple');
		iconView.enableDragSource(GDK_SHIFT_MASK | GDK_CONTROL_MASK | GDK_BUTTON1_MASK,
			dragTargets, FileDragAction.Link | FileDragAction.Copy | FileDragAction.Move);
		// The view enables internal drops at construction, too.  Do not use
		// unsetDragDest() here: that intentionally retains internal icon-move
		// drops, while a deferred view must reject all drops until its first
		// model is attached.
		iconView.gtkDragDestUnset();
		mdata.signals.push(
			iconView.connect('icon-moved', (_view, sourceIconView: XfdesktopFileIconViewHandle, sourceIter: string, destRow: number, destCol: number) =>
				this.iconMoved(iconView, sourceIconView, sourceIter, destRow, destCol, mdata)),
			iconView.connect('icon-activated', () => this.activateSelected(mdata)),

			// DnD src signals
			iconView.connect('drag-data-get', (_view, context: XfdesktopDragContext, data: XfdesktopSelectionDataSink, info: number, time: number) =>
				this.dragDataGet(iconView, context, data, info, time, mdata)),

			// DnD dest signals
			iconView.connect('drag-motion', (_view, context: XfdesktopDragContext, x: number, y: number, time: number) =>
				this.dragMotion(iconView, context, x, y, time, mdata)),
			iconView.connect('drag-data-received', (_view, context: XfdesktopDragContext, x: number, y: number, data: XfdesktopSelectionData, info: number, time: number) => {
				this.run(this.dragDataReceivedHandler(iconView, context, x, y, data, info, time, mdata));
			}),
			iconView.connect('drag-drop', (_view, context: XfdesktopDragContext, x: number, y: number, time: number) =>
				this.dragDrop(iconView, context, x, y, time, mdata)),
			iconView.connect('drag-leave', (_view, context: XfdesktopDragContext, time: number) =>
				this.dragLeave(iconView, context, time, mdata)),
		);

		mdata.holder = this.props.createIconViewHolder?.(screen, desktop, iconView) ?? defaultIconViewHolder(desktop, iconView);

		const monitor = this.xfwMonitor(desktop.getMonitor());

		mdata.filter = this.props.newModelFilter(channel, this.positionConfigs(), monitor, this.model!);
		if (this.ready && this.fmFreezeCount === 0) {
			this.attachMonitorModel(mdata);
		}

		this.monitorData!.set(monitor.info.id, mdata);

		// Below signals allow us to sort icons and replace them where they belong in the newly-sized view
		mdata.signals.push(
			iconView.connect('start-grid-resize', (_view, newRows: number, newCols: number) => this.startGridResize(iconView, newRows, newCols, mdata)),
			iconView.connect('end-grid-resize', () => this.endGridResize(iconView, mdata)),
		);

		this.requestMonitorUpdate();
	}

	// xfdesktop-file-icon-manager.c config_chooser_dialog_response
	private configChooserDialogResponse(response: XfdesktopMonitorChooserResponse, mcrdata: MonitorConfigurationResponseData): void {
		let positionConfig: PositionConfig | null = null;

		if (response.response === GTK_RESPONSE_ACCEPT) {
			if (response.selectMonitor) {
				if (response.selectedRow !== null) {
					positionConfig = mcrdata.monitorList[response.selectedRow] ?? null;
				}
			}
		}

		if (positionConfig == null) {
			// Either they selected auto-assign, didn't select anything, or
			// canceled the dialog, so we auto-assign for them.
			positionConfig = mcrdata.fallback;
		}

		const monitor = this.xfwMonitor(mcrdata.desktop.getMonitor());
		this.positionConfigs().assignMonitor(positionConfig, monitor);

		this.finishCreateIconView(mcrdata.desktop, positionConfig);

		mcrdata.dialog.destroy();
	}

	// xfdesktop-file-icon-manager.c monitor_configuration_response_data_free_closure
	private monitorConfigurationResponseDataFreeClosure(mcrdata: MonitorConfigurationResponseData): void {
		this.monitorConfigurationResponseDataFree(mcrdata);
	}

	// xfdesktop-file-icon-manager.c begin_create_icon_view
	private beginCreateIconView(desktop: XfceDesktopHandle): void {
		const screen = this.getScreen();
		const channel = this.getChannel();

		const monitor = this.xfwMonitor(desktop.getMonitor());
		const monitors = screen.display.monitors();
		let level: PositionLevel;
		if (monitor.info.primary) {
			level = PositionLevel.Primary;
		} else if (monitors.length === 2 || monitors[0]?.id === monitor.info.id || monitors[1]?.id === monitor.info.id) {
			level = PositionLevel.Secondary;
		} else {
			level = PositionLevel.Other;
		}

		const { config, candidates } = this.positionConfigs().addMonitor(monitor, level);
		let positionConfig = config;

		if (positionConfig == null) {
			if (!candidates.length) {
				// try_migrate reads the guest's legacy rc files; the C call is
				// synchronous, so a desktop removed meanwhile gets no view.
				this.pendingMigrations.add(desktop);
				this.run(this.props.tryMigrate(channel, screen, monitor, level).catch(error => {
					this.reportError(error);
					return null;
				}).then(migrated => {
					if (!this.pendingMigrations.delete(desktop)) return;
					positionConfig = migrated;
					if (positionConfig == null) {
						positionConfig = newPositionConfig(level);
					}
					this.positionConfigs().assignMonitor(positionConfig, monitor);
					this.finishCreateIconView(desktop, positionConfig);
				}));
			} else {
				const rows: string[] = [];
				const monitorList: PositionConfig[] = [];
				for (const candidate of candidates) {
					const names = getMonitorDisplayNames(candidate);
					for (const name of names) {
						rows.push(name);
						monitorList.push(candidate);
					}
				}

				const mcrdata: MonitorConfigurationResponseData = {
					fmanager: this,
					desktop,
					dialog: { destroy: () => {} },
					candidates,
					monitorList,
					fallback: candidates[0],
				};
				// Acquire before connecting callbacks or showing the dialog.
				this.freeze();
				this.monitorConfigDatas.push(mcrdata);

				// The response closure is finalized when the dialog is destroyed,
				// but only after an emission in progress returns.
				let handle: XfdesktopMonitorChooserDialog | null = null;
				let destroyed = false;
				let emitting = false;
				let finalizePending = false;
				const finalizeClosure = () => this.monitorConfigurationResponseDataFreeClosure(mcrdata);
				mcrdata.dialog = {
					destroy: () => {
						if (destroyed) return;
						destroyed = true;
						handle?.destroy();
						if (emitting) finalizePending = true;
						else finalizeClosure();
					},
				};

				handle = this.fileDialogs.showMonitorChooser({
					title: 'Choose Monitor Configuration',
					iconName: 'org.xfce.xfdesktop',
					modal: true,
					transientFor: desktop,
					questionMarkup: 'Would you like to assign an existing desktop icon layout to monitor <b>' + gMarkupEscapeText(monitor.displayName) + '</b>?',
					radioAutoAssignLabel: 'Allow Xfce to auto-assign the best match',
					radioSelectMonitorLabel: 'Select from existing monitor configurations:',
					radioSelectMonitorActive: true,
					columnTitle: 'Monitors',
					rows,
					chkAlwaysAutoAssignLabel: 'Always auto-assign',
					chkSensitiveFollowsAutoAssign: true,
					applyLabel: 'Apply',
					applyIconName: 'gtk-apply',
					applyResponse: GTK_RESPONSE_ACCEPT,
				}, response => {
					if (destroyed) return;
					emitting = true;
					try {
						this.configChooserDialogResponse(response, mcrdata);
					} finally {
						emitting = false;
						if (finalizePending) {
							finalizePending = false;
							finalizeClosure();
						}
					}
				});
				if (destroyed) handle.destroy();
			}
		} else {
			this.finishCreateIconView(desktop, positionConfig);
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_desktop_added
	protected override desktopAddedImpl(desktop: XfceDesktopHandle): void {
		this.beginCreateIconView(desktop);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_desktop_removed
	protected override desktopRemovedImpl(desktop: XfceDesktopHandle): void {
		const monitor = this.xfwMonitor(desktop.getMonitor());

		this.positionConfigs().unassignMonitor(monitor);
		this.requestMonitorUpdate();

		this.pendingMigrations.delete(desktop);

		const mdata = this.monitorData?.get(monitor.info.id);
		if (mdata != null) {
			for (const cdfwpdata of [...this.pendingCreatedDesktopFiles]) {
				if (cdfwpdata.mdata === mdata) {
					cdfwpdata.mdata = null;
					this.pendingCreatedDesktopFiles.splice(this.pendingCreatedDesktopFiles.indexOf(cdfwpdata), 1);
					cdfwpdata.cancellable.abort();
				}
			}

			this.monitorData!.delete(monitor.info.id);
			this.monitorDataFree(mdata);
		} else {
			for (const mcrdata of this.monitorConfigDatas) {
				if (mcrdata.desktop === desktop) {
					mcrdata.dialog.destroy();
					break;
				}
			}
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_get_focused_desktop
	protected override getFocusedDesktopImpl(): XfceDesktopHandle | null {
		for (const mdata of this.monitorData?.values() ?? []) {
			const toplevel = mdata.holder.getDesktop();
			if (toplevel.hasToplevelFocus()) {
				return mdata.holder.getDesktop();
			}
		}

		return null;
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_get_context_menu
	protected override getContextMenuImpl(desktop: XfceDesktopHandle, popupX: number, popupY: number): XfdesktopFileIconManagerMenu {
		const actions = new XfdesktopMenuActions('xfdesktop-file-icon-manager-' + nextMenuSerial++);
		const menu = new XfdesktopMenuShell(actions);
		menu.reserveToggleSize = false;
		let menuParent: string | null = null;
		const result: XfdesktopFileIconManagerMenu = {
			items: menu.items,
			get menuParent() { return menuParent; },
			activate: action => { actions.activate(action); },
			deactivate: () => {},
		};

		const mdata = this.monitorData?.get(desktop.getMonitor().id);
		if (mdata == null) {
			console.error('xfdesktop_file_icon_manager_get_context_menu: assertion \'mdata != NULL\' failed');
			return result;
		}
		const iconView = mdata.holder.getIconView();

		let destRow = -1, destCol = -1;
		const slot = iconView.widgetCoordsToSlotCoords(popupX, popupY);
		if (slot) {
			destRow = slot.row;
			destCol = slot.col;
		}

		let selected = this.getSelectedIcons(iconView);
		if (!selected.length) {
			// assume click on the desktop itself
			selected = [this.desktopIcon];
		}

		const fileIcon = selected[0];
		const info = fileIcon.peekFileInfo();

		const multiSel = selected.length > 1;

		let multiSelSpecial = false;
		if (multiSel) {
			// check if special icons are selected
			for (const icon of selected) {
				if (icon.kind === 'special' || icon.kind === 'volume') {
					multiSelSpecial = true;
					break;
				}
			}
		}

		let gotCustomMenu = false;
		if (!multiSel) {
			gotCustomMenu = selected[0].populateContextMenu?.(menu) ?? false;
		}

		// make sure icons don't get destroyed while menu is open
		result.deactivate = () => this.menuFreeIconList(selected, actions);

		if (!gotCustomMenu) {
			let sameAppInfos = false;
			const appInfos = this.props.appInfos;
			const contentType = info?.mimeType ?? null;

			if (!multiSel) {
				sameAppInfos = true;
			} else if (info != null && contentType != null) {
				const targetAppInfos = appInfos.getAllForType(contentType);

				sameAppInfos = true;
				for (const icon of selected.slice(1)) {
					const iconInfo = icon.peekFileInfo();

					if (iconInfo != null) {
						if (icon.kind !== 'regular') {
							sameAppInfos = false;
							break;
						} else if (iconInfo.mimeType != null) {
							const iconAppInfos = appInfos.getAllForType(iconInfo.mimeType);
							let i = 0;

							// TODO: This assumes that the app info entries are in the same order.
							for (; i < targetAppInfos.length && i < iconAppInfos.length; i++) {
								if (!appInfos.equal(targetAppInfos[i], iconAppInfos[i])) {
									sameAppInfos = false;
									break;
								}
							}

							if (!sameAppInfos || i < targetAppInfos.length || i < iconAppInfos.length) {
								sameAppInfos = false;
								break;
							}
						} else {
							sameAppInfos = false;
							break;
						}
					}
				}
			}

			if (!sameAppInfos) {
				addMenuItem(menu, '_Open all', 'document-open', () => this.menuOpenAll(mdata));
				addMenuSeparator(menu);
			} else if (info) {
				if (fileInfoIsDirectory(info)) {
					if (fileIcon === this.desktopIcon) {
						// Menu on the root desktop window

						// create launcher item
						addMenuItem(menu, 'Create _Launcher...', 'application-x-executable',
							() => this.menuCreateLauncher('Application', destRow, destCol, mdata));

						// create link item
						addMenuItem(menu, 'Create _URL Link...', 'insert-link',
							() => this.menuCreateLauncher('Link', destRow, destCol, mdata));

						// create folder item
						addMenuItem(menu, 'Create _Folder...', 'folder-new',
							() => this.menuCreateFolder(destRow, destCol, mdata));

						const tmplMi = addMenuItem(menu, 'Create _Document', 'document-new', null);

						const tmplMenu = menu.setSubmenu(tmplMi);
						tmplMenu.reserveToggleSize = false;

						// check if XDG_TEMPLATES_DIR="$HOME" and don't show
						// templates if so.
						const homeDir = this.props.homeDir;
						const templatesDirPath = this.props.templatesDir;
						let templatesDir: string | null = null;
						if (templatesDirPath) {
							templatesDir = templatesDirPath;
						}

						if (templatesDir && !gFileEqual(homeDir, templatesDir)) {
							this.fillTemplateMenu(tmplMenu, templatesDir, mdata, destRow, destCol, false);
						}

						const children = tmplMenu.getChildren();
						if (!children.length) {
							const noTmplMi = addMenuItem(tmplMenu, 'No templates installed', null, null);
							noTmplMi.sensitive = false;
						}

						addMenuSeparator(tmplMenu);

						// add the "Empty File" template option
						addMenuItem(tmplMenu, '_Empty File', 'text-x-generic',
							() => this.templateItemActivated(null, destRow, destCol, mdata));
					} else {
						// Menu on folder icons
						addMenuItem(menu, multiSel ? '_Open All' : '_Open', 'document-open', () => this.menuOpenFolder(mdata));
					}

					addMenuSeparator(menu);
				} else {
					// Menu on non-folder icons
					const fileUtils = this.props.fileUtils;

					if (fileUtils.fileIsExecutable(info)) {
						addMenuItem(menu, '_Execute', 'system-run', () => this.menuExecuted(mdata));

						addMenuSeparator(menu);

						if (contentType != null && appInfos.contentTypeEquals(contentType, 'application/x-desktop')) {
							const file = fileIcon.peekFile();

							addMenuItem(menu, 'Edit _Launcher', 'gtk-edit', () => this.menuEditLauncher(file, mdata));

							addMenuSeparator(menu);
						}
					}

					// g_app_info_get_all_for_type(NULL) fails its precondition: no apps.
					const appInfoList = contentType != null ? appInfos.getAllForType(contentType) : [];
					if (appInfoList.length) {
						// move any default application in front of the list
						const defaultApplication = appInfos.getDefaultForType(contentType!, false);
						if (defaultApplication != null) {
							const index = appInfoList.findIndex(appInfo => appInfos.equal(appInfo, defaultApplication));
							if (index >= 0) appInfoList.splice(index, 1);
							appInfoList.unshift(defaultApplication);
						}

						let appInfo = appInfoList[0];

						const first = this.menuItemFromAppInfo(mdata, fileIcon, appInfo, true, true);
						menu.append(first.item, first.activate);

						let appInfosMenu: XfdesktopMenuShell;
						if (appInfoList.length > 1) {
							const useSubmenu = appInfoList.length - 1 >= 3;

							if (useSubmenu || !fileUtils.fileIsExecutable(info)) {
								addMenuSeparator(menu);
							}

							if (useSubmenu) {
								const openWithMi = addMenuItem(menu, 'Ope_n With', null, null);

								appInfosMenu = menu.setSubmenu(openWithMi);
								appInfosMenu.reserveToggleSize = false;
							} else {
								appInfosMenu = menu;
							}

							for (appInfo of appInfoList.slice(1)) {
								const mi = this.menuItemFromAppInfo(mdata, fileIcon, appInfo, false, true);
								appInfosMenu.append(mi.item, mi.activate);
							}

							if (useSubmenu) {
								addMenuSeparator(appInfosMenu);
							}
						} else {
							appInfosMenu = menu;
						}

						if (!multiSel) {
							addMenuItem(appInfosMenu, 'Ope_n With Other Application...', null, () => this.menuOtherApp(mdata));

							addMenuSeparator(appInfosMenu);

							addMenuItem(appInfosMenu, 'Set Defa_ult Application...', null, () => this.menuSetDefaultApp(mdata));
						}
					} else {
						addMenuItem(menu, 'Ope_n With Other Application...', 'document-open', () => this.menuOtherApp(mdata));
					}

					addMenuSeparator(menu);
				}
			}

			if (fileIcon === this.desktopIcon) {
				// Menu on the root desktop window
				// Paste
				const pasteMi = addMenuItem(menu, '_Paste', 'edit-paste', () => this.menuPaste(mdata));
				pasteMi.sensitive = clipboardManager!.getCanPaste();

				addMenuSeparator(menu);
			} else if (!multiSelSpecial) {
				// Menu popup on an icon
				// Cut
				const cutMi = addMenuItem(menu, 'Cu_t', 'edit-cut', () => this.menuCut(mdata));
				cutMi.sensitive = multiSel || fileIcon.canDeleteFile();

				// Copy
				addMenuItem(menu, '_Copy', 'edit-copy', () => this.menuCopy(mdata));

				// Paste Into Folder
				if (!multiSel
					&& info != null
					&& fileInfoIsDirectory(info)
					&& fileInfoHasCanWrite(info) && fileInfoGetCanWrite(info)) {
					const pasteMi = addMenuItem(menu, 'Paste Into Folder', 'edit-paste', () => this.menuPasteIntoFolder(mdata));
					pasteMi.sensitive = clipboardManager!.getCanPaste();
				}

				addMenuSeparator(menu);

				// Trash
				const trashMi = addMenuItem(menu, 'Mo_ve to Trash', 'user-trash', () => this.menuTrash(mdata));
				trashMi.sensitive = multiSel || fileIcon.canDeleteFile();

				// Delete
				if (this.showDeleteMenu) {
					const deleteMi = addMenuItem(menu, '_Delete', 'edit-delete', () => this.menuDelete(mdata));
					deleteMi.sensitive = multiSel || fileIcon.canDeleteFile();
				}

				addMenuSeparator(menu);

				// Rename
				const renameMi = addMenuItem(menu, '_Rename...', null, () => this.menuRename(mdata));
				renameMi.sensitive = multiSel || fileIcon.canRenameFile();

				addMenuSeparator(menu);
			}

			// HAVE_THUNARX: no ThunarX menu provider items.

			if (fileIcon === this.desktopIcon) {
				// Menu on the root desktop window
				addMenuItem(menu, '_Open in New Window', 'document-open', () => this.menuOpenDesktop(mdata));

				// show arrange desktop icons option
				addMenuItem(menu, 'Arrange Desktop _Icons', 'view-sort-ascending', () => this.menuArrangeIcons(mdata));

				const xfwScreen = this.getScreen();
				const monitor = this.xfwMonitor(desktop.getMonitor());
				const workspace = xfdesktopFindActiveWorkspaceOnMonitor(xfwScreen, monitor);
				const backdropManager = this.getBackdropManager() as { canCycleBackdrop?(monitor: XfdesktopXfwMonitor, workspace: number): boolean };
				if (monitor != null
					&& workspace != null
					&& backdropManager.canCycleBackdrop?.(monitor, workspace)) {
					// show next background option
					addMenuItem(menu, '_Next Background', 'go-next', () => this.menuNextBackground(mdata));
				}

				addMenuSeparator(menu);

				// Desktop settings window
				addMenuItem(menu, 'Desktop _Settings...', 'preferences-desktop-wallpaper', () => this.run(this.settingsLaunch(mdata)));
			} else {
				// Properties - applies only to icons on the desktop
				const propertiesMi = addMenuItem(menu, '_Properties...', 'document-properties',
					fileIcon === this.desktopIcon ? () => this.desktopProperties(mdata) : () => this.menuProperties(mdata));
				propertiesMi.sensitive = info != null;
			}
		}

		// don't free |selected|.  the menu deactivated handler does that

		menuParent = mdata.holder.getMenuParent()?.monitorId ?? null;
		return result;
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_activate_icons
	override activateIcons(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			this.activateSelected(mdata);
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_toggle_cursor_icon
	override toggleCursorIcon(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			const iconView = mdata.holder.getIconView();
			iconView.toggleCursor();
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_select_all_icons
	override selectAllIcons(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			const iconView = mdata.holder.getIconView();
			iconView.selectAll();
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_unselect_all_icons
	override unselectAllIcons(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			const iconView = mdata.holder.getIconView();
			iconView.unselectAll();
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_sort_icons
	protected override sortIconsImpl(sortType: GtkSortType, flags: XfdesktopIconViewManagerSortFlags): void {
		const sortAll = (flags & XfdesktopIconViewManagerSortFlags.AllDesktops) !== 0;

		for (const mdata of this.monitorData?.values() ?? []) {
			const desktop = mdata.holder.getDesktop();
			if (sortAll || desktop.isActive()) {
				const iconView = mdata.holder.getIconView();
				iconView.sortIcons(sortType);
				if (!sortAll) {
					break;
				}
			}
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_reload
	protected override reloadImpl(): void {
		for (const mdata of this.monitorData?.values() ?? []) {
			const iconView = mdata.holder.getIconView();
			iconView.setModel(null);
		}

		this.ready = false;
		this.model!.reload();
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_get_cached_icon_position
	getCachedIconPosition(icon: XfdesktopFileIcon): XfdesktopCachedIconPosition {
		const identifier = icon.peekIdentifier();
		const found = this.positionConfigs().lookup(identifier);
		if (found) {
			return { monitor: found.monitor as XfdesktopXfwMonitor, row: found.row, col: found.col };
		} else {
			return { monitor: this.primaryMonitor(), row: -1, col: -1 };
		}
	}

	// xfdesktop-file-icon-manager.c update_icon_position
	private updateIconPosition(mdata: MonitorData, icon: XfdesktopFileIcon, row: number, col: number): boolean {
		const desktop = mdata.holder.getDesktop();
		const monitor = this.xfwMonitor(desktop.getMonitor());
		let changed = icon.setMonitor(monitor);
		changed = icon.setPosition(row, col) || changed;

		if (changed) {
			const identifier = icon.peekIdentifier();
			const lastSeen = icon.kind === 'volume' ? BigInt(Date.now()) * 1000n : 0n;
			this.positionConfigs().setIconPosition(mdata.positionConfig!, identifier, row, col, lastSeen);

			const iter = this.model!.getIconIter(icon);
			if (iter != null) {
				this.model!.rowChanged(iter);
			}
		}

		return changed;
	}

	// xfdesktop-file-icon-manager.c clear_icon_position
	private clearIconPosition(mdata: MonitorData, icon: XfdesktopFileIcon): void {
		icon.setPosition(-1, -1);

		const identifier = icon.peekIdentifier();
		this.positionConfigs().removeIcon(mdata.positionConfig!, identifier);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_start_grid_resize
	private startGridResize(iconView: XfdesktopFileIconViewHandle, newRows: number, newCols: number, mdata: MonitorData): void {
		// Completion may run from another start-grid-resize handler.  Do not
		// attach any models until the grid has been rebuilt and resize ends.
		this.freeze();

		if (!this.ready || mdata.awaitingFirstModel) {
			return;
		}

		const placedIcons = new Map<number, XfdesktopFileIcon>();
		const pendingIcons: XfdesktopFileIcon[] = [];

		// Remove the model from the icon view so the changes we make here won't affect the view.
		iconView.setModel(null);

		for (const key of mdata.filter.keys()) {
			const icon = mdata.filter.getIcon(key)!;

			// get_cached_icon_position returns the primary monitor, with
			// row and col -1, for an icon that has no cached position. The
			// test is on that monitor, so whenever a primary monitor exists
			// an uncached icon takes this branch and is cleared below
			// instead of being queued: upstream behavior, kept as is.
			const cached = this.getCachedIconPosition(icon);
			if (cached.monitor) {
				// If we have a cached position, we assume it's authoritative, unless it's invalid.
				const pos = linearPos(cached.row, newRows, cached.col, newCols);
				if (pos >= 0) {
					this.updateIconPosition(mdata, icon, cached.row, cached.col);
					placedIcons.set(pos, icon);
				} else {
					this.clearIconPosition(mdata, icon);
				}
			} else {
				// We'll try again after we've dealt with all the cached icons.
				pendingIcons.push(icon);
			}
		}

		let pendingIcon: XfdesktopFileIcon | undefined;
		while ((pendingIcon = pendingIcons.shift()) !== undefined) {
			const position = pendingIcon.getPosition();
			if (position) {
				// Positioned before the resize but without a cached position: its
				// old spot is fine unless an icon placed above already holds it.
				const pos = linearPos(position.row, newRows, position.col, newCols);

				if (pos >= 0 && !placedIcons.has(pos)) {
					this.updateIconPosition(mdata, pendingIcon, position.row, position.col);
					placedIcons.set(pos, pendingIcon);
				} else {
					this.clearIconPosition(mdata, pendingIcon);
				}
			}
		}

		// We leave the model unset until the grid resize ends (see below).
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_end_grid_resize
	private endGridResize(iconView: XfdesktopFileIconViewHandle, mdata: MonitorData): void {
		if (this.ready && !mdata.awaitingFirstModel) {
			// Reattach the model before thawing so existing icons occupy their cells
			// before pending monitor updates can place additional icons.
			iconView.setModel(mdata.filter);
		}
		this.thaw();
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_get_selected_icons
	// The view's model is the monitor's filter whenever icons are selectable.
	private getSelectedIcons(iconView: XfdesktopFileIconViewHandle): XfdesktopFileIcon[] {
		const selectedIcons: XfdesktopFileIcon[] = [];

		const filter = iconView.getModel() as XfdesktopFileIconModelFilterSource | null;
		const selected = iconView.getSelectedItems();
		for (const key of selected) {
			if (filter != null && filter.row(key) != null) {
				const icon = filter.getIcon(key);
				if (icon != null) {
					selectedIcons.unshift(icon);
				}
			}
		}

		return selectedIcons;
	}

	// xfdesktop-file-icon-manager.c find_active_monitor_data
	private findActiveMonitorData(): MonitorData | null {
		for (const mdata of this.monitorData?.values() ?? []) {
			const toplevel = this.toplevelWindowForMonitorData(mdata);
			if (toplevel?.hasToplevelFocus()) {
				return mdata;
			}
		}

		return null;
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_create_folder
	actionCreateFolder(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			this.run(this.createFolder(mdata, -1, -1, this.toplevelWindowForMonitorData(mdata)));
		}
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_create_document
	actionCreateDocument(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			this.run(this.createFromTemplate(mdata, null, -1, -1));
		}
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_open
	actionOpen(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			this.openIcon(mdata);
		}
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_open_with_other
	actionOpenWithOther(): void {
		// TODO
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_open_filesystem
	actionOpenFilesystem(): void {
		const file = 'file:///';
		const mdata = this.findActiveMonitorData();
		this.run(this.props.fileUtils.openFolders([file], mdata != null ? this.toplevelWindowForMonitorData(mdata) : null));
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_open_home
	actionOpenHome(): void {
		const file = this.props.homeDir;
		const mdata = this.findActiveMonitorData();
		this.run(this.props.fileUtils.openFolders([file], mdata != null ? this.toplevelWindowForMonitorData(mdata) : null));
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_open_trash
	actionOpenTrash(): void {
		const file = 'trash:///';
		const mdata = this.findActiveMonitorData();
		this.run(this.props.fileUtils.openFolders([file], mdata != null ? this.toplevelWindowForMonitorData(mdata) : null));
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_rename
	actionRename(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			this.rename(mdata);
		}
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_cut
	actionCut(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			this.cutSelectedFiles(mdata);
		}
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_copy
	actionCopy(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			this.copySelectedFiles(mdata);
		}
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_paste
	actionPaste(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			clipboardManager!.pasteFiles(this.folder, this.toplevelWindowForMonitorData(mdata), null);
		}
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_paste_into_folder
	actionPasteIntoFolder(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			this.pasteIntoFolder(mdata);
		}
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_trash
	actionTrash(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			this.deleteSelected(mdata, false);
		}
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_delete
	actionDelete(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			this.deleteSelected(mdata, true);
		}
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_empty_trash
	actionEmptyTrash(): void {
		const mdata = this.findActiveMonitorData();
		this.run(this.props.fileUtils.emptyTrash(mdata != null ? this.toplevelWindowForMonitorData(mdata) : null));
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_toggle_show_hidden
	actionToggleShowHidden(): void {
		const channel = this.getChannel();
		const value = channel.getCached<boolean>(DESKTOP_ICONS_SHOW_HIDDEN_FILES, false) === true;
		this.run(channel.setProperty(DESKTOP_ICONS_SHOW_HIDDEN_FILES, !value, 'b'));
	}

	// xfdesktop-file-icon-manager.c file_icon_manager_action_properties
	actionProperties(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata != null) {
			this.showSelectedProperties(mdata);
		}
	}

	// xfdesktop-file-icon-manager.c accel_map_changed
	private fileIconAccelMapChanged(): void {
		const actions = getFileIconManagerActions(fileIconManagerActionFixup);
		const accelGroup = this.getAccelGroup();

		xfceGtkAccelGroupDisconnectActionEntries(accelGroup, actions);
		xfceGtkAccelGroupConnectActionEntries(accelGroup, actions, this);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_clipboard_changed
	private clipboardChanged(): void {
		for (const mdata of this.monitorData?.values() ?? []) {
			const iconView = mdata.holder.getIconView();

			for (const key of mdata.filter.keys()) {
				const icon = mdata.filter.getIcon(key);
				if (icon != null) {
					const isCut = clipboardManager!.hasCuttedFile(icon);
					iconView.setItemSensitive(key, !isCut);
				}
			}
		}
	}

	// xfdesktop-file-icon-manager.c select_drag_action
	private async selectDragAction(mdata: MonitorData, context: XfdesktopDragContext, srcFiles: readonly string[] | null, time: number, doAsk: boolean): Promise<number> {
		const destFile = this.iconOnDropDest?.peekFile() ?? null;
		const destFileInfo = this.iconOnDropDest?.peekFileInfo() ?? null;
		const gio = this.props.gio;
		const { selected, actions } = await selectDragActionCore(destFile, destFileInfo, srcFiles,
			context.actions, context.suggestedAction, {
				getParent: gFileGetParent,
				queryCanWrite: file => gio.queryInfo(file, 'access::can-write'),
				queryFilesystem: file => gio.queryInfo(file, 'id::filesystem'),
				fileEqual: gFileEqual,
				getUri: gFileGetUri,
				fileIsExecutable: info => this.props.fileUtils.fileIsExecutable(info),
			});
		let selectedAction = selected;

		if (doAsk && selectedAction === FileDragAction.Ask) {
			const iconView = mdata.holder.getIconView();
			selectedAction = await this.dragDropAsk(iconView, actions, time);
		}

		return selectedAction;
	}

	// xfdesktop-file-icon-manager.c determine_icon_on_drop_dest
	private determineIconOnDropDest(mdata: MonitorData, x: number, y: number): XfdesktopFileIcon | null {
		const iconView = mdata.holder.getIconView();
		const iter = iconView.widgetCoordsToItem(x, y);
		if (iter != null) {
			return mdata.filter.getIcon(iter);
		} else if (iconView.widgetCoordsToSlotCoords(x, y) != null) {
			return this.desktopIcon;
		} else {
			return null;
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_drag_motion
	// The C status call after select_drag_action runs once its GIO queries
	// finish; a later motion or leave supersedes it.
	private dragMotion(iconView: XfdesktopFileIconViewHandle, context: XfdesktopDragContext, x: number, y: number, time: number, mdata: MonitorData): boolean {
		const serial = ++this.dragMotionSerial;
		this.iconOnDropDest = this.determineIconOnDropDest(mdata, x, y);

		const targets = iconView.getDragDestTargets();
		const target = gtkDragDestFindTarget(iconView.monitorId, context, targets);

		if (this.iconOnDropDest == null) {
			// Drag is outside any drop area (e.g. margin around the icon view).
			return false;
		} else if (target === XFDESKTOP_ICON_DRAG_TARGET && this.iconOnDropDest === this.desktopIcon) {
			// Dragging icons from the view to an empty spot; icon view will handle
			// this itself.
			return false;
		} else if (!this.dragDataReceived) {
			if (target === XFDESKTOP_ICON_DRAG_TARGET || target === TEXT_URI_LIST_NAME) {
				// We need drag data before we know what we can do.
				context.getData(target, time);
				context.status(0, time);
				return true;
			} else if (iconIsWritableDirectory(this.iconOnDropDest.peekFileInfo())) {
				let action: number;
				if (target === XDND_DIRECT_SAVE0_NAME || target === APPLICATION_OCTET_STREAM_NAME) {
					// Direct save is more or less a "copy" of the data.
					action = FileDragAction.Copy;
				} else if (target === NETSCAPE_URL_NAME) {
					// URLs can only create .desktop files of type "Link".
					action = FileDragAction.Link;
				} else {
					// Some other target; shouldn't happen, I don't think.
					action = 0;
				}

				if (action !== 0) {
					context.status(action, time);
					return true;
				} else {
					return false;
				}
			} else {
				// These types can only be dropped on the desktop or on folder icons.
				return false;
			}
		} else {
			// We have our drag data, so we can tell GDK which action we want.
			this.run(this.selectDragAction(mdata, context, this.draggedFiles, time, false).then(action => {
				if (serial !== this.dragMotionSerial) return;
				handleDragHighlight(iconView, x, y, action);
				context.status(action, time);
			}));
			return true;
		}
	}

	// xfdesktop-file-icon-manager.c handle_files_drop_data
	private async handleFilesDropData(mdata: MonitorData, context: XfdesktopDragContext, x: number, y: number, time: number): Promise<boolean> {
		if (this.iconOnDropDest == null || this.draggedFiles == null) {
			console.error('handle_files_drop_data: assertion failed');
			return false;
		}

		let dropOk = false;

		const dropDest = this.iconOnDropDest;
		const tfile = dropDest.peekFile();
		const tinfo = dropDest.peekFileInfo();
		if (tfile != null && tinfo != null) {
			const iconView = mdata.holder.getIconView();
			const toplevel = mdata.holder.getDesktop();
			const fileList = this.draggedFiles;
			const selectedAction = await this.selectDragAction(mdata, context, fileList, time, true);
			const fileUtils = this.props.fileUtils;

			if (selectedAction !== 0) {
				if (gFileHasUriScheme(tfile, 'trash')) {
					this.run(fileUtils.trashFiles(fileList, toplevel));
					dropOk = true;
				} else if (fileUtils.fileIsExecutable(tinfo)) {
					dropOk = await fileUtils.execute(this.folder, tfile, fileList, toplevel);
				} else if (iconIsWritableDirectory(dropDest.peekFileInfo())) {
					let curRow = -1, curCol = -1;
					if (dropDest === this.desktopIcon) {
						const slot = iconView.widgetCoordsToSlotCoords(x, y);
						if (slot) {
							curRow = slot.row;
							curCol = slot.col;
						}
					}

					const destFileList: string[] = [];
					for (const file of fileList) {
						const destBasename = gFileGetBasename(file);

						if (destBasename != null && destBasename !== '') {
							// A copy names the new file; a move or link names the
							// destination directory.
							if (selectedAction === FileDragAction.Copy) {
								const destFile = gFileGetChild(tfile, destBasename);
								destFileList.unshift(destFile);
							} else {
								destFileList.unshift(tfile);
							}

							if (curRow !== -1 && curCol !== -1) {
								const pendingFile = gFileGetChild(tfile, destBasename);
								this.positionConfigs().setIconPosition(mdata.positionConfig!,
									gFilePeekPath(pendingFile) ?? pendingFile, curRow, curCol, 0n);
							}
						}
					}

					if (destFileList.length) {
						destFileList.reverse();
						this.run(fileUtils.transferFiles(selectedAction, fileList, destFileList));
						dropOk = true;
					}
				}
			}
		}

		return dropOk;
	}

	// xfdesktop-file-icon-manager.c handle_xdnd_direct_save_drop_data
	private handleXdndDirectSaveDropData(_widget: XfdesktopFileIconViewHandle, context: XfdesktopDragContext, data: XfdesktopSelectionData, time: number, done: { value: boolean }): boolean {
		if (data.length === 1 && data.data != null) {
			switch (String.fromCharCode(data.data[0])) {
				case 'S':
					done.value = true;
					return true;

				case 'F': {
					// XDS source says they want us to save the file for them
					const sourceTargets = context.targets;
					for (const target of sourceTargets) {
						if (target === APPLICATION_OCTET_STREAM_NAME) {
							// Ok, they support application/octet-stream; requesting data
							context.getData(APPLICATION_OCTET_STREAM_NAME, time);
							done.value = false;
							return true;
						}
					}

					done.value = true;
					updateXdsProperty(context, 'text/plain', '');
					return false;
				}

				case 'E':
				default:
					done.value = true;
					updateXdsProperty(context, 'text/plain', '');
					return false;
			}
		} else {
			done.value = true;
			updateXdsProperty(context, 'text/plain', '');
			return false;
		}
	}

	// xfdesktop-file-icon-manager.c show_xds_drop_error
	private showXdsDropError(newFile: string, error: unknown): void {
		const primary = 'Failed to save dropped file to \'' + (gFilePeekPath(newFile) ?? newFile) + '\'';
		this.messageDialog(null, {
			title: 'Drop Failure', iconName: 'dialog-error', primary, secondary: errorMessage(error),
			buttons: [{ iconName: null, label: '_OK', response: GTK_RESPONSE_ACCEPT }],
		});
	}

	// xfdesktop-file-icon-manager.c close_xds_file_ready
	private async closeXdsFileReady(out: XfdesktopOutputStreamLike, xddata: XdsDropData): Promise<void> {
		try {
			await out.close();
		} catch (error) {
			xddata.context.finish(false, false, GDK_CURRENT_TIME);
			this.showXdsDropError(xddata.newFile, error);
			updateXdsProperty(xddata.context, 'text/plain', '');
			await this.props.gio.delete(xddata.newFile).catch(() => {});
			return;
		}
		xddata.context.finish(true, false, GDK_CURRENT_TIME);
	}

	// xfdesktop-file-icon-manager.c write_all_xds_data_ready
	private async writeAllXdsDataReady(out: XfdesktopOutputStreamLike, xddata: XdsDropData): Promise<void> {
		try {
			await out.writeAll(xddata.fileData);
		} catch (error) {
			xddata.context.finish(false, false, GDK_CURRENT_TIME);
			this.showXdsDropError(xddata.newFile, error);
			updateXdsProperty(xddata.context, 'text/plain', '');
			await out.close().catch(() => {});
			await this.props.gio.delete(xddata.newFile).catch(() => {});
			return;
		}
		await this.closeXdsFileReady(out, xddata);
	}

	// xfdesktop-file-icon-manager.c create_xds_file_ready
	private async createXdsFileReady(newFile: string, xddata: XdsDropData): Promise<void> {
		let out: XfdesktopOutputStreamLike;
		try {
			out = await this.props.gio.create(newFile);
		} catch (error) {
			xddata.context.finish(false, false, GDK_CURRENT_TIME);
			this.showXdsDropError(newFile, error);
			updateXdsProperty(xddata.context, 'text/plain', '');
			return;
		}
		await this.writeAllXdsDataReady(out, xddata);
	}

	// xfdesktop-file-icon-manager.c handle_application_octet_stream_drop_data
	private handleApplicationOctetStreamDropData(mdata: MonitorData, context: XfdesktopDragContext, data: XfdesktopSelectionData, done: { value: boolean }): boolean {
		let success = false;

		if (this.xdndDirectSaveDestination != null) {
			const newFile = this.xdndDirectSaveDestination;

			const fileData = data.data;
			const fileLen = data.length;

			if (fileData != null) {
				const xddata: XdsDropData = {
					context,
					newFile,
					fileData: fileData.slice(0, Math.max(0, fileLen)),
				};

				this.run(this.createXdsFileReady(newFile, xddata));
				success = true;
				done.value = false;
			}
		}

		if (!success) {
			updateXdsProperty(context, 'text/plain', '');
		}
		done.value = !success;

		if (!done.value) {
			// Even though we're not done, we don't need this data anymore, as
			// we've saved what we need in 'xddata'.
			const iconView = mdata.holder.getIconView();
			this.dragLeave(iconView, context, 0, mdata);
		}

		return success;
	}

	// xfdesktop-file-icon-manager.c handle_netscape_url_drop_data
	private async handleNetscapeUrlDropData(mdata: MonitorData, _context: XfdesktopDragContext, x: number, y: number, data: XfdesktopSelectionData, _time: number): Promise<boolean> {
		const dropDest = this.iconOnDropDest;
		if (dropDest == null || !iconIsWritableDirectory(dropDest.peekFileInfo())) {
			console.error('handle_netscape_url_drop_data: assertion failed');
			return false;
		}

		let dropOk = false;
		const sourceFile = dropDest.peekFile();
		const xfceDesktopItemEdit = await this.props.gio.findProgramInPath('xfce-desktop-item-edit');
		if (sourceFile != null && xfceDesktopItemEdit != null) {
			// data is "URL\nTITLE"; gtk_selection_data_get_data stops at the NUL terminator.
			const bytes = data.data ?? new Uint8Array();
			const nul = bytes.indexOf(0);
			const parts = new TextDecoder().decode(nul >= 0 ? bytes.subarray(0, nul) : bytes).split('\n');

			if (parts.length === 2) {
				const iconView = mdata.holder.getIconView();

				let cdfwpdata: CreateDesktopFileWithPositionData | null = null;
				if (dropDest === this.desktopIcon) {
					const slot = iconView.widgetCoordsToSlotCoords(x, y);
					if (slot) {
						cdfwpdata = {
							cancellable: new AbortController(),
							mdata,
							destRow: slot.row,
							destCol: slot.col,
						};
						this.pendingCreatedDesktopFiles.unshift(cdfwpdata);
					}
				}

				const callbackData = cdfwpdata;
				const callback: CreateDesktopFileCallback | null = callbackData != null
					? (file, error) => this.desktopFileCreated(file, error, callbackData) : null;
				this.props.fileUtils.createDesktopFile(sourceFile, 'Link', parts[1], parts[0],
					cdfwpdata != null ? cdfwpdata.cancellable.signal : null, callback);
				dropOk = true;
			}
		}

		return dropOk;
	}

	// xfdesktop-file-icon-manager.c get_dragged_files_for_icons
	private getDraggedFilesForIcons(mdata: MonitorData, _context: XfdesktopDragContext, data: XfdesktopSelectionData): string[] | null {
		const iconList = data.iconList;
		if (!iconList) throw Error('g_assert: XFDESKTOP_ICON selection data is not an XfdesktopDraggedIconList');

		const destIconView = mdata.holder.getIconView();
		const sourceMdata = iconList.sourceIconView === destIconView.monitorId
			? mdata
			: this.monitorDataForIconView(iconList.sourceIconView);
		if (sourceMdata == null) {
			console.error('get_dragged_files_for_icons: assertion \'source_mdata != NULL\' failed');
			return null;
		}

		const draggedFiles: string[] = [];
		for (const draggedIter of iconList.draggedIcons) {
			const draggedIcon = sourceMdata.filter.getIcon(draggedIter);
			if (draggedIcon != null) {
				const file = draggedIcon.peekFile();
				if (file != null) {
					draggedFiles.push(file);
				}
			}
		}

		return draggedFiles;
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_drag_data_received
	private async dragDataReceivedHandler(iconView: XfdesktopFileIconViewHandle, context: XfdesktopDragContext, x: number, y: number, data: XfdesktopSelectionData, info: number, time: number, mdata: MonitorData): Promise<void> {
		if (this.iconOnDropDest != null) {
			// Browser DataTransfer protects external URI bytes until drop.
			// Re-read the final selection instead of keeping the empty motion
			// preview. Native GTK supplies the same bytes on both requests.
			if (!this.dragDataReceived || (this.dragDropped && info === XfdesktopFileIconManagerTarget.TextUriList)) {
				if (info === XFDESKTOP_ICON_DRAG_INFO && this.iconOnDropDest !== this.desktopIcon) {
					this.draggedFiles = this.getDraggedFilesForIcons(mdata, context, data);
					this.dragDataReceived = true;
				} else if (info === XfdesktopFileIconManagerTarget.TextUriList) {
					const bytes = data.data ?? new Uint8Array();
					// g_strndup stops at the first NUL as well as at the length.
					const end = bytes.indexOf(0);
					const uriList = new TextDecoder().decode(bytes.subarray(0, end >= 0 ? Math.min(end, data.length) : Math.max(0, data.length)));
					this.draggedFiles = fileListFromString(uriList);
					this.dragDataReceived = true;
				}
			}

			if (this.dragDropped) {
				let success = false;
				const done = { value: true };

				if (info === XFDESKTOP_ICON_DRAG_INFO && this.iconOnDropDest !== this.desktopIcon) {
					success = await this.handleFilesDropData(mdata, context, x, y, time);
				} else if (info === XfdesktopFileIconManagerTarget.XdndDirectSave0) {
					success = this.handleXdndDirectSaveDropData(iconView, context, data, time, done);
				} else if (info === XfdesktopFileIconManagerTarget.ApplicationOctetStream) {
					success = this.handleApplicationOctetStreamDropData(mdata, context, data, done);
				} else if (info === XfdesktopFileIconManagerTarget.TextUriList) {
					success = await this.handleFilesDropData(mdata, context, x, y, time);
				} else if (info === XfdesktopFileIconManagerTarget.NetscapeUrl) {
					success = await this.handleNetscapeUrlDropData(mdata, context, x, y, data, time);
				}

				if (done.value) {
					context.finish(success, false, time);
					this.dragLeave(iconView, context, time, mdata);
				}
			}
		}
	}

	// xfdesktop-file-icon-manager.c handle_xdnd_direct_save_drop
	private async handleXdndDirectSaveDrop(mdata: MonitorData, context: XfdesktopDragContext, x: number, y: number): Promise<boolean> {
		const dropDest = this.iconOnDropDest;
		if (!iconIsWritableDirectory(dropDest?.peekFileInfo())) {
			return false;
		}
		let dropOk = false;

		const fetched = fetchXdsProperty(context);
		if (fetched != null) {
			const filename = fetched.value;
			// TODO: check charset

			if (!filename.includes('/')) {
				const file = dropDest!.peekFile()!;

				const saveFile = gFileGetChild(file, filename);
				this.xdndDirectSaveDestination = await this.props.fileUtils.nextNewFileName(saveFile);

				if (dropDest === this.desktopIcon) {
					const iconView = mdata.holder.getIconView();
					const slot = iconView.widgetCoordsToSlotCoords(x, y);
					if (slot) {
						this.positionConfigs().setIconPosition(mdata.positionConfig!,
							gFilePeekPath(this.xdndDirectSaveDestination) ?? this.xdndDirectSaveDestination, slot.row, slot.col, 0n);
					}
				}

				const uri = gFileGetUri(this.xdndDirectSaveDestination);
				updateXdsProperty(context, fetched.actualType, uri);

				dropOk = true;
			} else {
				updateXdsProperty(context, 'text/plain', '');
			}
		}

		return dropOk;
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_drag_drop
	// The XDS name is resolved before the data request, so for that target
	// the request goes out once the next free file name is known.
	private dragDrop(iconView: XfdesktopFileIconViewHandle, context: XfdesktopDragContext, x: number, y: number, time: number, mdata: MonitorData): boolean {
		// Re-check; drag-leave will have cleared this out.
		this.iconOnDropDest = this.determineIconOnDropDest(mdata, x, y);

		const targets = iconView.getDragDestTargets();
		const target = gtkDragDestFindTarget(iconView.monitorId, context, targets);

		if (target == null
			|| this.iconOnDropDest == null
			|| (target === XFDESKTOP_ICON_DRAG_TARGET && this.iconOnDropDest === this.desktopIcon)) {
			// Either:
			// 1. Unknown target.
			// 2. Drop destination isn't valid at all (e.g. outside the grid in the
			//    margin).
			// 3. Icons in the view are being dragged to an empty space and the
			//    icon view will handle it.
			return false;
		} else {
			this.dragDropped = true;

			if (target === XDND_DIRECT_SAVE0_NAME) {
				if (!iconIsWritableDirectory(this.iconOnDropDest.peekFileInfo()) || fetchXdsProperty(context) == null) {
					return false;
				}
				this.run(this.handleXdndDirectSaveDrop(mdata, context, x, y).then(ok => {
					if (ok) context.getData(target, time);
					else context.finish(false, false, time);
				}));
				return true;
			} else {
				context.getData(target, time);
				return true;
			}
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_drag_leave
	private dragLeave(iconView: XfdesktopFileIconViewHandle, _context: XfdesktopDragContext, _time: number, _mdata: MonitorData): void {
		++this.dragMotionSerial;
		this.dragDropped = false;
		this.dragDataReceived = false;
		this.iconOnDropDest = null;

		this.draggedFiles = null;

		this.xdndDirectSaveDestination = null;

		iconView.unsetHighlight();
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_drag_drop_ask
	// Portions of this code were copied from thunar-dnd.c
	// Copyright (c) 2005-2006 Benedikt Meurer <benny@xfce.org>
	// Copyright (c) 2009-2011 Jannis Pohlmann <jannis@xfce.org>
	// The nested main loop is the wait for the popup's deactivate.
	private dragDropAsk(parent: XfdesktopFileIconViewHandle, allowedActions: number, time: number): Promise<number> {
		const actions = [
			{ dragAction: FileDragAction.Copy, name: 'Copy _Here', iconName: 'stock_folder-copy' },
			{ dragAction: FileDragAction.Move, name: '_Move Here', iconName: 'stock_folder-move' },
			{ dragAction: FileDragAction.Link, name: '_Link Here', iconName: 'insert-link' },
		];

		const handlers = new XfdesktopMenuActions('xfdesktop-file-icon-manager-dnd-' + nextMenuSerial++);
		const menu = new XfdesktopMenuShell(handlers);
		menu.reserveToggleSize = false;

		// This adds the Copy, Move, & Link options
		let selectedAction = 0;
		for (const action of actions) {
			if ((action.dragAction & allowedActions) !== 0) {
				addMenuItem(menu, action.name, action.iconName, () => { selectedAction = xfdesktopDndItem(action.dragAction); });
			}
		}

		addMenuSeparator(menu);

		// Cancel option
		addMenuItem(menu, '_Cancel', 'gtk-cancel', () => { selectedAction = xfdesktopDndItem(0); });

		// Loop until we get a user selected action
		return new Promise<number>(resolve => {
			let quit = false;
			const popup: XfdesktopPopupMenu = {
				items: menu.items,
				menuParent: parent.monitorId,
				activate: action => { handlers.activate(action); },
				// g_main_loop_quit takes effect after the dispatch that also
				// delivers the item's activate.
				deactivate: () => {
					if (quit) return;
					quit = true;
					setTimeout(() => {
						handlers.clear();
						resolve(selectedAction);
					}, 0);
				},
			};
			this.fileDialogs.popupMenu(popup, 3, time);
		});
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_drag_data_get
	private dragDataGet(iconView: XfdesktopFileIconViewHandle, _context: XfdesktopDragContext, data: XfdesktopSelectionDataSink, info: number, _time: number, mdata: MonitorData): void {
		if (info === XfdesktopFileIconManagerTarget.TextUriList) {
			const selectedItems = iconView.getSelectedItems();

			if (selectedItems.length) {
				const uris: string[] = [];

				for (const path of selectedItems) {
					if (mdata.filter.row(path) != null) {
						const icon = mdata.filter.getIcon(path);

						if (icon != null) {
							const file = icon.peekFile();

							if (file != null) {
								uris.push(gFileGetUri(file));
							}
						}
					}
				}

				if (uris.length > 0) {
					data.setUris(uris);
				}
			}
		}
	}

	// xfdesktop-file-icon-manager.c model_ready
	private modelReady(): void {
		this.ready = true;

		if (this.fmFreezeCount > 0 || this.monitorUpdatePending) {
			this.requestMonitorUpdate();
			return;
		}

		for (const mdata of this.monitorData?.values() ?? []) {
			this.attachMonitorModel(mdata);
		}
	}

	// xfdesktop-file-icon-manager.c model_error
	private modelError(error: XfdesktopGError): void {
		let iconName: string;
		let primary: string;

		if (error.domain === XFDESKTOP_FILE_ICON_MODEL_ERROR) {
			switch (error.code) {
				case XfdesktopFileIconModelErrorCode.CantCreateDesktopFolder:
				case XfdesktopFileIconModelErrorCode.DesktopNotFolder: {
					iconName = 'dialog-warning';

					const uri = gFileGetUri(this.folder);
					const displayName = gFilenameDisplayBasename(uri);
					primary = 'Could not create the desktop folder "' + gMarkupEscapeText(displayName) + '"';
					break;
				}

				case XfdesktopFileIconModelErrorCode.FolderListFailed:
					iconName = 'dialog-warning';
					primary = 'Failed to load the desktop folder';
					break;

				default:
					throw Error('g_assert_not_reached: file icon model error ' + error.code);
			}
		} else {
			iconName = 'dialog-error';
			primary = 'A desktop file icon error occurred';
		}

		this.messageDialog(null, {
			title: 'Desktop Folder Error', iconName, primary, secondary: error.message,
			buttons: [{ iconName: 'window-close', label: '_Close', response: GTK_RESPONSE_ACCEPT }],
		});
	}

	// xfdesktop-file-icon-manager.c model_icon_removed
	private modelIconRemoved(icon: XfdesktopFileIcon): void {
		if (icon.kind !== 'volume') {
			const identifier = icon.peekIdentifier();
			this.positionConfigs().removeIconFromAll(identifier);
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_icon_moved
	private iconMoved(iconView: XfdesktopFileIconViewHandle, sourceIconView: XfdesktopFileIconViewHandle, sourceIter: string, destRow: number, destCol: number, mdata: MonitorData): void {
		const sourceMdata = sourceIconView === iconView
			? mdata
			: this.monitorDataForIconView(sourceIconView.monitorId);
		if (sourceMdata == null) {
			console.error('xfdesktop_file_icon_manager_icon_moved: assertion \'source_mdata != NULL\' failed');
			return;
		}

		const icon = sourceMdata.filter.getIcon(sourceIter);
		if (icon != null) {
			this.updateIconPosition(mdata, icon, destRow, destCol);
		}
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_activate_selected
	private activateSelected(mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();
		const selectedIcons = this.getSelectedIcons(iconView);

		for (const icon of selectedIcons) {
			icon.activate?.(this.toplevelWindowForMonitorData(mdata));
		}
	}
}

interface TemplateFile {
	file: string;
	info: XfdesktopTemplateFileInfo;
}

// xfdesktop-file-icon-manager.c compare_template_files
function compareTemplateFiles(a: TemplateFile, b: TemplateFile): number {
	const infoA = a.info;
	const infoB = b.info;

	if (!infoA || !infoB) return 0;

	if (infoA.directory === infoB.directory) {
		return gStrcmp0(infoA.displayName, infoB.displayName);
	} else if (infoA.directory) {
		return -1;
	} else {
		return 1;
	}
}

// xfdesktop-file-icon-manager.c linear_pos
export function linearPos(row: number, nrows: number, col: number, ncols: number): number {
	if (row < 0 || row >= nrows || col < 0 || col >= ncols) {
		return -1;
	} else {
		return col * nrows + row;
	}
}

// xfdesktop-file-icon-manager.c handle_drag_highlight
function handleDragHighlight(iconView: XfdesktopFileIconViewHandle, x: number, y: number, action: number): void {
	if (action !== 0) {
		const slot = iconView.widgetCoordsToSlotCoords(x, y);
		if (slot) {
			iconView.drawHighlight(slot.row, slot.col);
		} else {
			iconView.unsetHighlight();
		}
	} else {
		iconView.unsetHighlight();
	}
}

// xfdesktop-file-icon-manager.c fetch_xds_property
export function fetchXdsProperty(context: XfdesktopDragContext): { value: string; actualType: string } | null {
	const property = context.getSourceProperty(XDND_DIRECT_SAVE0_NAME);
	if (property) {
		const type = property.type;
		const value = type === 'text/plain' || type.startsWith('text/plain; charset=')
			? new TextDecoder().decode(property.data.subarray(0, property.data.indexOf(0) >= 0 ? property.data.indexOf(0) : property.data.length))
			: null;

		// The value is NULL for any other type, which the callers treat as no name.
		return value === null ? null : { value, actualType: type };
	} else {
		return null;
	}
}

// xfdesktop-file-icon-manager.c update_xds_property
function updateXdsProperty(context: XfdesktopDragContext, type: string, value: string): void {
	context.changeSourceProperty(XDND_DIRECT_SAVE0_NAME, type, value);
}

// xfdesktop-file-icon-manager.c xfdesktop_dnd_item
function xfdesktopDndItem(action: number): number {
	return action;
}

// xfdesktop-file-icon-manager.c file_icon_manager_action_fixup
export function fileIconManagerActionFixup(entry: XfceGtkActionEntry): void {
	const call = (method: (manager: XfdesktopFileIconManager) => void) => (data: unknown) => method(data as XfdesktopFileIconManager);
	switch (entry.id) {
		case XfdesktopFileIconManagerActions.CreateFolder:
			entry.callback = call(manager => manager.actionCreateFolder());
			break;
		case XfdesktopFileIconManagerActions.CreateDocument:
			entry.callback = call(manager => manager.actionCreateDocument());
			break;
		case XfdesktopFileIconManagerActions.Open:
			entry.callback = call(manager => manager.actionOpen());
			break;
		case XfdesktopFileIconManagerActions.OpenWithOther:
			entry.callback = call(manager => manager.actionOpenWithOther());
			break;
		case XfdesktopFileIconManagerActions.OpenFilesystem:
			entry.callback = call(manager => manager.actionOpenFilesystem());
			break;
		case XfdesktopFileIconManagerActions.OpenHome:
			entry.callback = call(manager => manager.actionOpenHome());
			break;
		case XfdesktopFileIconManagerActions.OpenTrash:
			entry.callback = call(manager => manager.actionOpenTrash());
			break;
		case XfdesktopFileIconManagerActions.Rename:
			entry.callback = call(manager => manager.actionRename());
			break;
		case XfdesktopFileIconManagerActions.Cut:
		case XfdesktopFileIconManagerActions.CutAlt1:
			entry.callback = call(manager => manager.actionCut());
			break;
		case XfdesktopFileIconManagerActions.Copy:
		case XfdesktopFileIconManagerActions.CopyAlt1:
			entry.callback = call(manager => manager.actionCopy());
			break;
		case XfdesktopFileIconManagerActions.Paste:
		case XfdesktopFileIconManagerActions.PasteAlt1:
			entry.callback = call(manager => manager.actionPaste());
			break;
		case XfdesktopFileIconManagerActions.PasteIntoFolder:
			entry.callback = call(manager => manager.actionPasteIntoFolder());
			break;
		case XfdesktopFileIconManagerActions.Trash:
		case XfdesktopFileIconManagerActions.TrashAlt1:
		case XfdesktopFileIconManagerActions.TrashAlt2:
			entry.callback = call(manager => manager.actionTrash());
			break;
		case XfdesktopFileIconManagerActions.EmptyTrash:
			entry.callback = call(manager => manager.actionEmptyTrash());
			break;
		case XfdesktopFileIconManagerActions.Delete:
		case XfdesktopFileIconManagerActions.DeleteAlt1:
		case XfdesktopFileIconManagerActions.DeleteAlt2:
			entry.callback = call(manager => manager.actionDelete());
			break;
		case XfdesktopFileIconManagerActions.ToggleShowHidden:
			entry.callback = call(manager => manager.actionToggleShowHidden());
			break;
		case XfdesktopFileIconManagerActions.Properties:
		case XfdesktopFileIconManagerActions.PropertiesAlt1:
		case XfdesktopFileIconManagerActions.PropertiesAlt2:
			entry.callback = call(manager => manager.actionProperties());
			break;
		default:
			throw Error('g_assert_not_reached: file icon manager action ' + entry.id);
	}
}

// xfdesktop-common.c xfdesktop_find_active_workspace_on_monitor
// The WorkspaceGroups provider lists no monitor membership; a group
// without a monitors list is the Broadway screen's only group, over every
// monitor. Without a provider, Xfw has no workspace manager: NULL.
export function xfdesktopFindActiveWorkspaceOnMonitor(screen: PlatformServices, monitor: XfdesktopXfwMonitor | null): number | null {
	if (monitor != null) {
		for (const group of screen.workspaceGroups?.listGroups() ?? []) {
			const monitors = (group as { monitors?: readonly string[] }).monitors;
			if (monitors === undefined || monitors.includes(monitor.info.id)) {
				return group.activeWorkspace;
			}
		}
	}

	return null;
}

export interface XfdesktopFileIconManagerNewProperties extends Omit<XfdesktopFileIconManagerProperties, 'desktopIcon'> {
	// xfdesktop_regular_file_icon_new(channel, gscreen, folder, desktop_info)
	regularFileIconNew(channel: XfdesktopFileIconManagerProperties['channel'], folder: string, info: FileInfo | null): XfdesktopFileIcon;
}

// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_new, with the
// constructed() steps that read the guest file system awaited first: the
// desktop folder's GFileInfo and the icon positions file. The position
// store backs up an unparsable file itself (icon-position-store.ts).
export async function xfdesktopFileIconManagerNew(properties: XfdesktopFileIconManagerNewProperties): Promise<XfdesktopFileIconManager> {
	const desktopInfo = await properties.gio.queryInfo(properties.folder, XFDESKTOP_FILE_INFO_NAMESPACE);
	const desktopIcon = properties.regularFileIconNew(properties.channel, properties.folder, desktopInfo);

	try {
		await properties.positionStore.load();
	} catch (error) {
		if ((error as { code?: string } | null)?.code !== 'ENOENT') {
			console.info('Unable to load icon positions: ' + errorMessage(error));
		}
	}

	return new XfdesktopFileIconManager({ ...properties, desktopIcon });
}
