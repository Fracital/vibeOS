// Thunar 4.21.7 c5787ce8, thunar/thunar-preferences.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// GParamSpec definitions follow upstream order, enum values use upstream names.
// HAVE_VTE excluded: vibeOS wasm build has -Dterminal=disabled.
// GType registration replaced by TS; async property writes are explicit.
// Legacy RC migration uses a guest-file reader; full XfceRc escapes/locales and
// invalid GValue conversions require further upstream parity tests.
import { GObject } from '../../vgtk/object';
import type { XfconfChannel } from '../../vgtk/platform/xfconfChannel';
import type { XfconfValue } from '../../vgtk/platform/xfconfCache';
import type { FileSystem } from '../../vgtk/platform/types';

export interface Capabilities { trash: boolean; metadata: boolean }
type Value = XfconfValue | null;
type PropertySpec = {
	kind: 'boolean' | 'string' | 'enum' | 'boxed' | 'int' | 'uint' | 'uint64';
	nick: string | null; default: Value | ((caps: Capabilities) => Value);
	enumType?: string; min?: number | bigint; max?: number | bigint; readOnly?: boolean;
};
export const propertySpecs = {
	"default-view": { kind: "string", nick: "DefaultView", default: "void" },
	"hidden-bookmarks": { kind: "boxed", nick: null, default: null },
	"hidden-devices": { kind: "boxed", nick: null, default: null },
	"smart-sort": { kind: "boolean", nick: "SortingSmartFilenames", default: true },
	"last-restore-tabs": { kind: "boolean", nick: "LastRestoreTabs", default: false },
	"last-tabs-left": { kind: "boxed", nick: null, default: null },
	"last-tabs-right": { kind: "boxed", nick: null, default: null },
	"last-focused-tab-left": { kind: "int", nick: "LastFocusedTabLeft", min: 0, max: 2147483647, default: 0 },
	"last-focused-tab-right": { kind: "int", nick: "LastFocusedTabRight", min: 0, max: 2147483647, default: 0 },
	"last-compact-view-zoom-level": { kind: "enum", nick: "LastCompactViewZoomLevel", enumType: "THUNAR_TYPE_ZOOM_LEVEL", default: "THUNAR_ZOOM_LEVEL_25_PERCENT" },
	"last-details-view-column-order": { kind: "string", nick: "LastDetailsViewColumnOrder", default: "THUNAR_COLUMN_NAME,THUNAR_COLUMN_SIZE,THUNAR_COLUMN_SIZE_IN_BYTES,THUNAR_COLUMN_TYPE,THUNAR_COLUMN_DATE_MODIFIED" },
	"last-details-view-column-widths": { kind: "string", nick: "LastDetailsViewColumnWidths", default: "" },
	"last-details-view-fixed-columns": { kind: "boolean", nick: "LastDetailsViewFixedColumns", default: false },
	"last-details-view-visible-columns": { kind: "string", nick: "LastDetailsViewVisibleColumns", default: "THUNAR_COLUMN_DATE_MODIFIED,THUNAR_COLUMN_NAME,THUNAR_COLUMN_SIZE,THUNAR_COLUMN_TYPE" },
	"last-details-view-zoom-level": { kind: "enum", nick: "LastDetailsViewZoomLevel", enumType: "THUNAR_TYPE_ZOOM_LEVEL", default: "THUNAR_ZOOM_LEVEL_38_PERCENT" },
	"last-icon-view-zoom-level": { kind: "enum", nick: "LastIconViewZoomLevel", enumType: "THUNAR_TYPE_ZOOM_LEVEL", default: "THUNAR_ZOOM_LEVEL_100_PERCENT" },
	"last-location-bar": { kind: "string", nick: "LastLocationBar", default: "ThunarLocationEntry" },
	"last-menubar-visible": { kind: "boolean", nick: "LastMenubarVisible", default: true },
	"last-separator-position": { kind: "int", nick: "LastSeparatorPosition", min: 0, max: 2147483647, default: 170 },
	"last-splitview-separator-position": { kind: "int", nick: "LastSplitviewSeparatorPosition", min: -1, max: 2147483647, default: -1 },
	"last-show-hidden": { kind: "boolean", nick: "LastShowHidden", default: false },
	"last-toolbar-visible-buttons": { kind: "string", nick: "LastToolbarVisibleButtons", default: null, readOnly: true },
	"last-toolbar-item-order": { kind: "string", nick: "LastToolbarItemOrder", default: null, readOnly: true },
	"misc-directory-specific-settings": { kind: "boolean", nick: "MiscDirectorySpecificSettings", default: false },
	"last-side-pane": { kind: "enum", nick: "LastSidePane", enumType: "THUNAR_TYPE_SIDEPANE_TYPE", default: "THUNAR_SIDEPANE_TYPE_SHORTCUTS" },
	"last-sort-column": { kind: "enum", nick: "LastSortColumn", enumType: "THUNAR_TYPE_COLUMN", default: "THUNAR_COLUMN_NAME" },
	"last-sort-order": { kind: "enum", nick: "LastSortOrder", enumType: "GTK_TYPE_SORT_TYPE", default: "GTK_SORT_ASCENDING" },
	"last-statusbar-visible": { kind: "boolean", nick: "LastStatusbarVisible", default: true },
	"last-image-preview-visible": { kind: "boolean", nick: "LastImagePreviewVisible", default: false },
	"last-view": { kind: "string", nick: "LastView", default: "ThunarIconView" },
	"last-window-height": { kind: "int", nick: "LastWindowHeight", min: 1, max: 2147483647, default: 480 },
	"last-window-width": { kind: "int", nick: "LastWindowWidth", min: 1, max: 2147483647, default: 640 },
	"last-window-maximized": { kind: "boolean", nick: "LastWindowMaximized", default: false },
	"last-renamer-dialog-height": { kind: "int", nick: "LastRenamerDialogHeight", min: 1, max: 2147483647, default: 490 },
	"last-renamer-dialog-width": { kind: "int", nick: "LastRenamerDialogWidth", min: 1, max: 2147483647, default: 510 },
	"last-renamer-dialog-maximized": { kind: "boolean", nick: "LastRenamerDialogMaximized", default: false },
	"last-toolbar-items": { kind: "string", nick: "LastToolbarItems", default: "menu:0,back:1,forward:1,open-parent:1,open-home:1,new-tab:0,new-window:0,toggle-split-view:0,undo:0,redo:0,zoom-out:0,zoom-in:0,zoom-reset:0,view-as-icons:0,view-as-detailed-list:0,view-as-compact-list:0,view-switcher:0,show-hidden:0,location-bar:1,reload:0,search:1" },
	"misc-always-show-tabs": { kind: "boolean", nick: null, default: false },
	"misc-volume-management": { kind: "boolean", nick: "MiscVolumeManagement", default: true },
	"misc-case-sensitive": { kind: "boolean", nick: "MiscCaseSensitive", default: false },
	"misc-date-style": { kind: "enum", nick: "MiscDateStyle", enumType: "THUNAR_TYPE_DATE_STYLE", default: "THUNAR_DATE_STYLE_SIMPLE" },
	"misc-date-custom-style": { kind: "string", nick: "MiscDateCustomStyle", default: "%Y-%m-%d %H:%M:%S" },
	"misc-exec-shell-scripts-by-default": { kind: "enum", nick: "MiscExecShellScriptsByDefault", enumType: "THUNAR_TYPE_EXECUTE_SHELL_SCRIPT", default: "THUNAR_EXECUTE_SHELL_SCRIPT_NEVER" },
	"misc-folders-first": { kind: "boolean", nick: "MiscFoldersFirst", default: true },
	"misc-hidden-last": { kind: "boolean", nick: "MiscHiddenLast", default: false },
	"misc-folder-item-count": { kind: "enum", nick: "MiscFolderItemCount", enumType: "THUNAR_TYPE_FOLDER_ITEM_COUNT", default: "THUNAR_FOLDER_ITEM_COUNT_NEVER" },
	"misc-full-path-in-tab-title": { kind: "boolean", nick: "MiscFullPathInTabTitle", default: false },
	"misc-window-title-style": { kind: "enum", nick: "MiscWindowTitleStyle", enumType: "THUNAR_TYPE_WINDOW_TITLE_STYLE", default: "THUNAR_WINDOW_TITLE_STYLE_FOLDER_NAME_WITH_THUNAR_SUFFIX" },
	"misc-horizontal-wheel-navigates": { kind: "boolean", nick: "MiscHorizontalWheelNavigates", default: false },
	"misc-image-size-in-statusbar": { kind: "boolean", nick: "MiscImageSizeInStatusbar", default: false },
	"misc-middle-click-in-tab": { kind: "boolean", nick: null, default: false },
	"misc-open-new-window-as-tab": { kind: "boolean", nick: "MiscOpenNewWindowAsTab", default: false },
	"misc-recursive-permissions": { kind: "enum", nick: "MiscRecursivePermissions", enumType: "THUNAR_TYPE_RECURSIVE_PERMISSIONS", default: "THUNAR_RECURSIVE_PERMISSIONS_ASK" },
	"misc-recursive-search": { kind: "enum", nick: "MiscRecursiveSearch", enumType: "THUNAR_TYPE_RECURSIVE_SEARCH", default: "THUNAR_RECURSIVE_SEARCH_ALWAYS" },
	"misc-remember-geometry": { kind: "boolean", nick: "MiscRememberGeometry", default: true },
	"misc-resolve-links": { kind: "boolean", nick: "MiscResolveLinks", default: true },
	"misc-show-about-templates": { kind: "boolean", nick: "MiscShowAboutTemplates", default: true },
	"misc-show-delete-action": { kind: "boolean", nick: "MiscShowDeleteAction", default: (caps: Capabilities) => !caps.trash },
	"misc-single-click": { kind: "boolean", nick: "MiscSingleClick", default: false },
	"misc-single-click-timeout": { kind: "uint", nick: "MiscSingleClickTimeout", min: 0, max: 4294967295, default: 500 },
	"misc-small-toolbar-icons": { kind: "boolean", nick: null, default: false },
	"misc-tab-close-middle-click": { kind: "boolean", nick: null, default: true },
	"misc-text-beside-icons": { kind: "boolean", nick: "MiscTextBesideIcons", default: false },
	"misc-thumbnail-mode": { kind: "enum", nick: null, enumType: "THUNAR_TYPE_THUMBNAIL_MODE", default: "THUNAR_THUMBNAIL_MODE_ALWAYS" },
	"misc-thumbnail-draw-frames": { kind: "boolean", nick: null, default: false },
	"misc-thumbnail-max-file-size": { kind: "uint64", nick: null, min: 0n, max: 18446744073709551615n, default: 0n },
	"misc-file-size-binary": { kind: "boolean", nick: "MiscFileSizeBinary", default: true },
	"misc-parallel-copy-mode": { kind: "enum", nick: "MiscParallelCopyMode", enumType: "THUNAR_TYPE_PARALLEL_COPY_MODE", default: "THUNAR_PARALLEL_COPY_MODE_ONLY_LOCAL_IDLE_DEVICE" },
	"misc-change-window-icon": { kind: "boolean", nick: "MiscChangeWindowIcon", default: true },
	"misc-transfer-use-partial": { kind: "enum", nick: "MiscTransferUsePartial", enumType: "THUNAR_TYPE_USE_PARTIAL_MODE", default: "THUNAR_USE_PARTIAL_MODE_DISABLED" },
	"misc-transfer-verify-file": { kind: "enum", nick: "MiscTransferVerifyFile", enumType: "THUNAR_TYPE_VERIFY_FILE_MODE", default: "THUNAR_VERIFY_FILE_MODE_DISABLED" },
	"misc-image-preview-mode": { kind: "enum", nick: "MiscImagePreviewMode", enumType: "THUNAR_TYPE_IMAGE_PREVIEW_MODE", default: "THUNAR_IMAGE_PREVIEW_MODE_EMBEDDED" },
	"misc-confirm-close-multiple-tabs": { kind: "boolean", nick: "ConfirmCloseMultipleTabs", default: true },
	"misc-status-bar-active-info": { kind: "uint", nick: "MiscStatusBarActiveInfo", min: 0, max: 4294967295, default: 15 },
	"shortcuts-icon-emblems": { kind: "boolean", nick: "ShortcutsIconEmblems", default: true },
	"shortcuts-icon-size": { kind: "enum", nick: "ShortcutsIconSize", enumType: "THUNAR_TYPE_ICON_SIZE", default: "THUNAR_ICON_SIZE_24" },
	"shortcuts-disk-space-usage-bar": { kind: "boolean", nick: "ShortcutsDiskSpaceUsageBar", default: true },
	"shortcuts-disk-space-usage-warning-percent": { kind: "int", nick: "ShortcutsDiskSpaceUsageWarningPercent", min: 0, max: 100, default: 90 },
	"shortcuts-disk-space-usage-error-percent": { kind: "int", nick: "ShortcutsDiskSpaceUsageErrorPercent", min: 0, max: 100, default: 95 },
	"tree-icon-emblems": { kind: "boolean", nick: "TreeIconEmblems", default: true },
	"tree-icon-size": { kind: "enum", nick: "TreeIconSize", enumType: "THUNAR_TYPE_ICON_SIZE", default: "THUNAR_ICON_SIZE_16" },
	"misc-tree-lines-in-tree-sidepane": { kind: "boolean", nick: "TreeLines", default: false },
	"misc-switch-to-new-tab": { kind: "boolean", nick: "SwitchToNewTab", default: true },
	"misc-vertical-split-pane": { kind: "boolean", nick: "MiscVerticalSplitPane", default: false },
	"misc-open-new-windows-in-split-view": { kind: "boolean", nick: "MiscOpenNewWindowsInSplitView", default: false },
	"misc-always-enable-split-view": { kind: "boolean", nick: "MiscAlwaysEnableSplitView", default: false },
	"misc-compact-view-max-chars": { kind: "int", nick: "MiscCompactViewMaxChars", min: -2147483648, max: 2147483647, default: 100 },
	"misc-highlighting-enabled": { kind: "boolean", nick: "MiscHighlightingEnabled", default: (caps: Capabilities) => caps.metadata },
	"misc-undo-redo-history-size": { kind: "int", nick: "MiscUndoRedoHistorySize", min: -1, max: 2147483647, default: 10 },
	"misc-confirm-move-to-trash": { kind: "boolean", nick: "MiscConfirmMoveToTrash", default: false },
	"misc-max-number-of-templates": { kind: "uint", nick: "MiscMaxNumberOfTemplates", min: 0, max: 4294967295, default: 100 },
	"misc-expandable-folders": { kind: "boolean", nick: "MiscEnableExpandableFolders", default: false },
	"misc-display-launcher-name-as-filename": { kind: "boolean", nick: "MiscDisplayLauncherNameAsFilename", default: true },
	"misc-symbolic-icons-in-toolbar": { kind: "boolean", nick: "MiscSymbolicIconsInToolbar", default: true },
	"misc-symbolic-icons-in-sidepane": { kind: "boolean", nick: "MiscSymbolicIconsInSidepane", default: false },
	"misc-ctrl-scroll-wheel-to-zoom": { kind: "boolean", nick: "MiscCtrlScrollWheelToZoom", default: true },
	"misc-use-csd": { kind: "boolean", nick: "MiscUseCSD", default: false },
	"misc-support-overlay-scrolling": { kind: "boolean", nick: "miscSupportOverlayScrolling", default: false },
	"misc-file-drag-mode": { kind: "enum", nick: "misc-file-drag-mode", enumType: "THUNAR_TYPE_FILE_DRAG_MODE", default: "THUNAR_FILE_DRAG_MODE_MENU_ALWAYS" },
	"last-context-menu-items": { kind: "string", nick: "LastContextMenuItems", default: null },
} satisfies Record<string, PropertySpec>;
export type PreferenceName = keyof typeof propertySpecs;
type Channel = Pick<XfconfChannel, 'getProperty' | 'getCached' | 'setProperty' | 'resetProperty' | 'hasProperty' | 'prefetch' | 'connect' | 'disconnect'>;

function specFor(name: string): PropertySpec {
	if (!Object.hasOwn(propertySpecs, name)) throw Error('Unknown Thunar preference ' + name);
	return propertySpecs[name as PreferenceName];
}

export class ThunarPreferences extends GObject {
	private readonly channel: Channel | null;
	private readonly caps: Capabilities;
	private propertyChangedId = 0;
	private readonly blocked = new Set<string>();
	constructor(channel: Channel | null, caps: Capabilities) {
		super(); this.channel = channel; this.caps = caps;
	}

	// thunar_preferences_init
	async init(readLegacyRc?: () => Promise<ReadonlyMap<string, string> | null>): Promise<void> {
		const channel = this.channel;
		if (channel === null) return;
		if (!(await channel.hasProperty('/last-view'))) {
			if (readLegacyRc) {
				const rc = await readLegacyRc();
				if (rc) await this.loadRcFile(rc);
			}
			if (!(await channel.hasProperty('/last-view'))) await channel.setProperty('/last-view', 'ThunarIconView', 's');
		}
		this.propertyChangedId = channel.connect('property-changed', (_, path) => this.propChanged(path));
		await channel.prefetch('/');
	}

	override dispose(): void {
		if (this.propertyChangedId) this.channel?.disconnect(this.propertyChangedId);
		super.dispose();
	}

	override getProperty<T>(name: string): T {
		const spec = specFor(name);
		const fallback = typeof spec.default === 'function' ? spec.default(this.caps) : spec.default;
		const value = this.channel?.getCached<XfconfValue>('/' + name);
		if (value === undefined) return fallback as T;
		if (spec.kind === 'boxed') return (Array.isArray(value) && value.every(v => typeof v === 'string') ? [...value] : null) as T;
		if (spec.kind === 'enum' || spec.kind === 'string') return (typeof value === 'string' ? value : fallback) as T;
		if (spec.kind === 'boolean') return (typeof value === 'string' ? value !== 'FALSE' : typeof value === 'boolean' ? value : fallback) as T;
		if (spec.kind === 'uint64') return (typeof value === 'bigint' ? value : typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : fallback) as T;
		if (typeof value === 'string') {
			const parsed = parseInt(value, 10) || 0;
			return (spec.kind === 'uint' ? parsed >>> 0 : parsed | 0) as T;
		}
		return (typeof value === 'number' ? value : fallback) as T;
	}

	override setProperty(_name: string, _value: unknown): void {
		throw Error('Use async ThunarPreferences.set for guest xfconf');
	}

	async set(name: PreferenceName, value: Value): Promise<void> {
		const spec = specFor(name);
		if (spec.readOnly) throw Error('Read-only Thunar preference ' + name);
		if (!this.channel) return;
		await this.write(name, value, spec);
		this.notify(name);
	}

	private async write(name: string, value: Value, spec: PropertySpec): Promise<void> {
		const channel = this.channel;
		if (channel === null) return;
		const path = '/' + name;
		this.blocked.add(path);
		try {
			if (spec.kind === 'boxed') {
				if (value === null || (Array.isArray(value) && !value.length)) {
					await channel.resetProperty(path, false);
					await channel.getProperty(path); // reset can restore system defaults
				}
				else if (Array.isArray(value) && value.every(v => typeof v === 'string')) await channel.setProperty(path, value, 'av');
				else throw Error('Expected string list');
			} else if (spec.kind === 'enum' || spec.kind === 'string') {
				if (typeof value !== 'string') throw Error('Expected string');
				await channel.setProperty(path, value, 's');
			} else if (spec.kind === 'boolean') {
				if (typeof value !== 'boolean') throw Error('Expected boolean');
				await channel.setProperty(path, value, 'b');
			} else if (spec.kind === 'uint64') {
				if (typeof value !== 'bigint' || value < (spec.min as bigint) || value > (spec.max as bigint)) throw Error('Invalid uint64');
				await channel.setProperty(path, value, 't');
			} else {
				if (typeof value !== 'number' || !Number.isInteger(value) || value < (spec.min as number) || value > (spec.max as number)) throw Error('Invalid integer');
				await channel.setProperty(path, value, spec.kind === 'uint' ? 'u' : 'i');
			}
		} finally { this.blocked.delete(path); }
	}

	hasProperty(propName: string): Promise<boolean> {
		return this.channel?.hasProperty(propName) ?? Promise.resolve(false);
	}

	private propChanged(path: string): void {
		if (!this.blocked.has(path) && Object.hasOwn(propertySpecs, path.slice(1))) this.notify(path.slice(1));
	}

	private async loadRcFile(rc: ReadonlyMap<string, string>): Promise<void> {
		if (!this.channel) return;
		for (const [name, spec] of Object.entries<PropertySpec>(propertySpecs)) {
			if (spec.nick === null || !rc.has(spec.nick) || await this.channel.hasProperty('/' + name)) continue;
			const text = rc.get(spec.nick)!;
			if (spec.kind === 'enum' || spec.kind === 'string') await this.write(name, text, spec);
			else if (spec.kind === 'boolean') await this.write(name, text !== 'FALSE', spec);
			else if (spec.kind === 'int' || spec.kind === 'uint') {
				const parsed = parseInt(text, 10) || 0;
				await this.write(name, spec.kind === 'int' ? parsed | 0 : parsed >>> 0, spec);
			}
		}
		const thumbnails = rc.get('MiscShowThumbnails');
		if (thumbnails !== undefined && /^(false|no|0)$/i.test(thumbnails)) await this.channel.setProperty('/misc-thumbnail-mode', 'THUNAR_THUMBNAIL_MODE_NEVER', 's');
	}
}

// xfce_resource_lookup(XFCE_RESOURCE_CONFIG, "Thunar/thunarrc").
export async function readLegacyConfiguration(fs: FileSystem, configDirs: readonly string[]): Promise<ReadonlyMap<string, string> | null> {
	for (const dir of configDirs) {
		let bytes: Uint8Array;
		try { bytes = await fs.readFile(dir.replace(/\/$/, '') + '/Thunar/thunarrc'); }
		catch { continue; }
		const result = new Map<string, string>();
		let inConfiguration = false;
		for (const line of new TextDecoder().decode(bytes).split(/\r?\n/)) {
			const entry = line.trim();
			if (!entry || entry.startsWith('#') || entry.startsWith(';')) continue;
			if (entry.startsWith('[')) { inConfiguration = entry === '[Configuration]'; continue; }
			const equals = entry.indexOf('=');
			if (inConfiguration && equals !== -1) result.set(entry.slice(0, equals).trim(), entry.slice(equals + 1).trim());
		}
		return result;
	}
	return null;
}

// The staged wasm rootfs shipped /etc/xdg/xfce4/xfconf/xfce-perchannel-xml/thunar.xml
// with misc-thumbnail-mode=THUNAR_THUMBNAIL_MODE_NEVER before the in-browser
// thumbnailer existed. Promote that inherited system default to ALWAYS unless
// the user explicitly wrote misc-thumbnail-mode in their own thunar.xml.
export async function ensureDefaultThumbnailMode(
	preferences: Pick<ThunarPreferences, 'getProperty' | 'set'>,
	fs: Pick<FileSystem, 'readFile'>,
	configHome: string,
): Promise<void> {
	if (preferences.getProperty<string>('misc-thumbnail-mode') !== 'THUNAR_THUMBNAIL_MODE_NEVER') return;
	try {
		const bytes = await fs.readFile(configHome.replace(/\/$/, '') + '/xfce4/xfconf/xfce-perchannel-xml/thunar.xml');
		const xml = new TextDecoder().decode(bytes);
		if (/name=["']misc-thumbnail-mode["']/.test(xml)) return;
	} catch {
		// No user thunar.xml yet: the NEVER value came from the system default.
	}
	await preferences.set('misc-thumbnail-mode', 'THUNAR_THUMBNAIL_MODE_ALWAYS');
}
