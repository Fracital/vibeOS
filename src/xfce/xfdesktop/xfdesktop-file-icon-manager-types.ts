// xfdesktop src/xfdesktop-file-icon-manager.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// The minimal worker-side interfaces XfdesktopFileIconManager calls on
// modules other areas own, named after the upstream functions they stand
// for, plus the serialized drag-and-drop shapes the view sends through the
// icon view handle.
import type { GObject } from '../../vgtk/object.ts';
import type { FileInfo, PlatformServices, XfconfChannel } from '../../vgtk/platform/index.ts';
import type { MonitorInfo } from '../../vgtk/display.ts';
import type { XfceDesktopHandle } from './xfce-desktop-handle.ts';
import type { GtkTargetEntry, XfdesktopIconViewHandle, XfdesktopIconViewModelSource } from './xfdesktop-icon-view-handle.ts';
import type { XfdesktopDialogRunner } from './xfdesktop-icon-view-manager.ts';
import type { Monitor, PositionConfig, PositionLevel, XfdesktopIconPositionConfigs } from './icon-positions.ts';
import type { XfdesktopMenuShell, XfdesktopMenuItem } from './xfdesktop-file-icon-manager-menu.ts';

/** XfwMonitor: the position configs' monitor record plus the live display monitor. */
export interface XfdesktopXfwMonitor extends Monitor {
	info: MonitorInfo;
}

/** XfdesktopFileIcon and the XfdesktopIcon methods the manager calls. */
export interface XfdesktopFileIcon {
	/** XFDESKTOP_IS_REGULAR_FILE_ICON, _SPECIAL_FILE_ICON, _VOLUME_ICON */
	readonly kind: 'regular' | 'special' | 'volume';
	// xfdesktop_file_icon_peek_file: a local path or a URI.
	peekFile(): string | null;
	// xfdesktop_file_icon_peek_file_info
	peekFileInfo(): FileInfo | null;
	// xfdesktop_file_icon_can_rename_file
	canRenameFile(): boolean;
	// xfdesktop_file_icon_can_delete_file
	canDeleteFile(): boolean;
	// xfdesktop_icon_peek_identifier
	peekIdentifier(): string;
	// xfdesktop_icon_set_monitor
	setMonitor(monitor: XfdesktopXfwMonitor | null): boolean;
	// xfdesktop_icon_set_position
	setPosition(row: number, col: number): boolean;
	// xfdesktop_icon_get_position: null where upstream returns FALSE.
	getPosition(): { row: number; col: number } | null;
	// XfdesktopIconClass activate; xfdesktop_icon_activate returns FALSE without it.
	activate?(window: XfceDesktopHandle | null): boolean;
	// XfdesktopIconClass populate_context_menu
	populateContextMenu?(menu: XfdesktopMenuShell): boolean;
}

/** XFDESKTOP_FILE_ICON_MODEL_ERROR codes. */
export const enum XfdesktopFileIconModelErrorCode {
	CantCreateDesktopFolder,
	DesktopNotFolder,
	FolderListFailed,
}

export const XFDESKTOP_FILE_ICON_MODEL_ERROR = 'xfdesktop-file-icon-model-error-quark';

/** GError as the model's "error" signal carries it. */
export interface XfdesktopGError {
	domain: string;
	code: number;
	message: string;
}

/**
 * XfdesktopFileIconModel. Signals: `ready` (), `error` (error: XfdesktopGError),
 * `icon-position-request` (icon) returning XfdesktopCachedIconPosition,
 * `icon-removed` (icon). Keys are GtkTreeIters of the model.
 */
export interface XfdesktopFileIconModelSource extends GObject {
	// gtk_tree_model_get_iter_first and gtk_tree_model_iter_next
	keys(): string[];
	// xfdesktop_file_icon_model_get_icon
	getIcon(key: string): XfdesktopFileIcon | null;
	// xfdesktop_file_icon_model_get_icon_for_file
	getIconForFile(file: string): XfdesktopFileIcon | null;
	// xfdesktop_file_icon_model_get_icon_iter
	getIconIter(icon: XfdesktopFileIcon): string | null;
	// gtk_tree_model_row_changed
	rowChanged(key: string): void;
	// xfdesktop_file_icon_model_reload
	reload(): void;
	/** g_object_unref of the last reference. */
	dispose(): void;
}

/** XfdesktopFileIconModelFilter, the model each icon view displays. */
export interface XfdesktopFileIconModelFilterSource extends XfdesktopIconViewModelSource {
	// xfdesktop_file_icon_model_filter_get_icon
	getIcon(key: string): XfdesktopFileIcon | null;
	dispose(): void;
}

/** The answer to icon-position-request. */
export interface XfdesktopCachedIconPosition {
	monitor: XfdesktopXfwMonitor | null;
	row: number;
	col: number;
}

/** XfdesktopIconPositionConfigs with its file (icon-position-store.ts). */
export interface XfdesktopIconPositionStore {
	readonly configs: XfdesktopIconPositionConfigs;
	// xfdesktop_icon_position_configs_load
	load(): Promise<void>;
	// xfdesktop_icon_position_configs_free
	dispose(): Promise<void>;
}

/** XfdesktopClipboardManager (xfdesktop-clipboard-manager.ts). Signal: `changed`. */
export interface XfdesktopClipboardManager extends GObject {
	// xfdesktop_clipboard_manager_get_can_paste
	getCanPaste(): boolean;
	// xfdesktop_clipboard_manager_has_cutted_file
	hasCuttedFile(icon: XfdesktopFileIcon): boolean;
	// xfdesktop_clipboard_manager_copy_files
	copyFiles(icons: readonly XfdesktopFileIcon[]): void;
	// xfdesktop_clipboard_manager_cut_files
	cutFiles(icons: readonly XfdesktopFileIcon[]): void;
	// xfdesktop_clipboard_manager_paste_files; the widget only gives the
	// dialog parent, and new_files_closure is NULL at every call site here.
	pasteFiles(targetFile: string, parent: XfceDesktopHandle | null, newFilesClosure: null): void;
}

/** CreateDesktopFileCallback */
export type CreateDesktopFileCallback = (file: string | null, error: XfdesktopGError | null) => void;

/**
 * XfdesktopFileUtils calls. Upstream shows its own error dialogs and
 * returns void; a rejected promise is an error the utils left to the caller.
 * The GtkWindow parent is the desktop window of the icon view.
 */
export interface XfdesktopFileIconManagerFileUtils {
	// xfdesktop_file_utils_dbus_init
	dbusInit(): boolean;
	// xfdesktop_file_utils_dbus_cleanup
	dbusCleanup(): void;
	// xfdesktop_file_utils_file_is_executable
	fileIsExecutable(info: FileInfo | null): boolean;
	// xfdesktop_file_utils_next_new_file_name
	nextNewFileName(file: string): Promise<string>;
	// xfdesktop_file_utils_app_info_launch; rejects with the GError message.
	appInfoLaunch(appInfo: XfdesktopAppInfo, workingDirectory: string, files: readonly string[]): Promise<void>;
	openFolders(files: readonly string[], parent: XfceDesktopHandle | null): Promise<void>;
	renameFile(file: string, parent: XfceDesktopHandle | null): Promise<void>;
	bulkRename(workingDirectory: string | null, files: readonly string[], parent: XfceDesktopHandle | null): Promise<void>;
	trashFiles(files: readonly string[], parent: XfceDesktopHandle | null): Promise<void>;
	emptyTrash(parent: XfceDesktopHandle | null): Promise<void>;
	unlinkFiles(files: readonly string[], parent: XfceDesktopHandle | null): Promise<void>;
	// gtk_dialog_run inside; resolves with the chosen GFile or null.
	promptForTemplateFileName(parentFolder: string, templateFile: string | null, parent: XfceDesktopHandle | null): Promise<string | null>;
	promptForNewFolderName(parentFolder: string, parent: XfceDesktopHandle | null): Promise<string | null>;
	createFileFromTemplate(templateFile: string | null, destFile: string, parent: XfceDesktopHandle | null): Promise<void>;
	createFolder(folder: string, parent: XfceDesktopHandle | null): Promise<void>;
	showPropertiesDialog(files: readonly string[], parent: XfceDesktopHandle | null): Promise<void>;
	execute(workingDirectory: string | null, file: string, files: readonly string[], parent: XfceDesktopHandle | null): Promise<boolean>;
	displayAppChooserDialog(file: string, open: boolean, preselectDefaultCheckbox: boolean, parent: XfceDesktopHandle | null): Promise<void>;
	/** action is a GdkDragAction bit. */
	transferFiles(action: number, sourceFiles: readonly string[], targetFiles: readonly string[]): Promise<void>;
	// The AbortSignal is the GCancellable; callback NULL means no callback.
	createDesktopFile(
		folder: string, launcherType: 'Application' | 'Link', suggestedName: string | null,
		suggestedCommandOrUrl: string | null, cancellable: AbortSignal | null, callback: CreateDesktopFileCallback | null,
	): void;
}

/** GAppInfo, as far as the menus use it. */
export interface XfdesktopAppInfo {
	readonly id: string;
	// g_app_info_get_name
	readonly name: string;
	// g_app_info_get_icon: a themed icon name or an absolute path.
	readonly icon: string | null;
}

/** GIO's MIME association lookups, answered synchronously from a worker cache. */
export interface XfdesktopAppInfoSource {
	// g_app_info_get_all_for_type
	getAllForType(contentType: string): XfdesktopAppInfo[];
	// g_app_info_get_default_for_type
	getDefaultForType(contentType: string, mustSupportUris: boolean): XfdesktopAppInfo | null;
	// g_app_info_equal
	equal(a: XfdesktopAppInfo, b: XfdesktopAppInfo): boolean;
	// g_content_type_equals
	contentTypeEquals(a: string, b: string): boolean;
}

/** The GFileInfo fields fill_template_menu reads. */
export interface XfdesktopTemplateFileInfo {
	// g_file_info_get_name
	name: string;
	// g_file_info_get_display_name
	displayName: string;
	isHidden: boolean;
	isBackup: boolean;
	// g_file_info_get_file_type == G_FILE_TYPE_DIRECTORY
	directory: boolean;
	// g_file_info_get_icon: a themed icon name or an absolute path.
	icon: string | null;
}

/** g_file_enumerate_children over the templates tree, from a worker cache. */
export interface XfdesktopTemplateListing {
	/** Children of a directory in enumeration order, or null where the enumerator fails. */
	enumerateChildren(dir: string): XfdesktopTemplateFileInfo[] | null;
}

/** GOutputStream from g_file_create_async. */
export interface XfdesktopOutputStream {
	// g_output_stream_write_all_async
	writeAll(data: Uint8Array): Promise<void>;
	// g_output_stream_close_async
	close(): Promise<void>;
}

/** GIO and process calls the manager makes directly. */
export interface XfdesktopFileIconManagerGio {
	// g_file_query_info; null where upstream passes a NULL GError and gets NULL.
	queryInfo(file: string, attributes: string): Promise<FileInfo | null>;
	// g_file_create_async with G_FILE_CREATE_NONE; rejects with the GError message.
	create(file: string): Promise<XfdesktopOutputStream>;
	// g_file_delete, errors ignored by the caller
	delete(file: string): Promise<void>;
	// g_find_program_in_path
	findProgramInPath(program: string): Promise<string | null>;
	// g_spawn_async with G_SPAWN_SEARCH_PATH; rejects with the GError message.
	spawnAsync(argv: readonly string[]): Promise<void>;
	// xfce_spawn_command_line(screen, cmd, FALSE, TRUE, TRUE); rejects with the GError message.
	spawnCommandLine(commandLine: string): Promise<void>;
}

/** One xfce_message_dialog button. */
export interface XfceMessageDialogButton {
	/** XFCE_BUTTON_TYPE_MIXED icon, or null for a plain label button. */
	iconName: string | null;
	label: string;
	response: number;
}

/** xfce_message_dialog arguments. The primary text is markup. */
export interface XfceMessageDialogDescription {
	title: string;
	iconName: string;
	primary: string;
	secondary: string | null;
	buttons: XfceMessageDialogButton[];
}

/** xfdesktop-monitor-chooser-ui.glade as begin_create_icon_view fills it. */
export interface XfdesktopMonitorChooserDescription {
	title: string;
	iconName: string;
	modal: boolean;
	/** gtk_window_set_transient_for(dialog, desktop) */
	transientFor: XfceDesktopHandle;
	/** monitor_question_label, use-markup */
	questionMarkup: string;
	radioAutoAssignLabel: string;
	radioSelectMonitorLabel: string;
	/** Both radios are active in the glade; the group keeps the last. */
	radioSelectMonitorActive: boolean;
	/** gtk_tree_view_column_new_with_attributes title */
	columnTitle: string;
	/** monitor_list rows, column 0 */
	rows: string[];
	chkAlwaysAutoAssignLabel: string;
	/** g_object_bind_property(radio_auto_assign, "active", chk, "sensitive", SYNC_CREATE) */
	chkSensitiveFollowsAutoAssign: boolean;
	applyLabel: string;
	applyIconName: string;
	applyResponse: number;
}

/** What config_chooser_dialog_response reads from the dialog. */
export interface XfdesktopMonitorChooserResponse {
	response: number;
	/** gtk_toggle_button_get_active(radio_select_monitor) */
	selectMonitor: boolean;
	/** Selected row of monitor_list_view, or null. */
	selectedRow: number | null;
}

export interface XfdesktopMonitorChooserDialog {
	/** gtk_widget_destroy; no response is delivered after it. */
	destroy(): void;
}

/** A popup the view shows and answers through activate and deactivate. */
export interface XfdesktopPopupMenu {
	readonly items: XfdesktopMenuItem[];
	/** gtk_menu_attach_to_widget parent, as a monitor id; null for none. */
	menuParent: string | null;
	activate(action: string): void;
	/** GtkMenuShell "deactivate"; the view sends it after any item activation. */
	deactivate(): void;
}

/** Dialogs and popups built in the manager, shown by the view. */
export interface XfdesktopFileIconManagerDialogRunner extends XfdesktopDialogRunner {
	// xfce_message_dialog; resolves with the response id.
	messageDialog(parent: XfceDesktopHandle | null, dialog: XfceMessageDialogDescription): Promise<number>;
	// gtk_widget_show_all of the chooser; onResponse runs at most once.
	showMonitorChooser(description: XfdesktopMonitorChooserDescription, onResponse: (response: XfdesktopMonitorChooserResponse) => void): XfdesktopMonitorChooserDialog;
	// xfce_gtk_menu_popup_until_mapped(menu, ..., button, time)
	popupMenu(menu: XfdesktopPopupMenu, button: number, time: number): void;
}

/** The view's GdkDragContext, worker side. */
export interface XfdesktopDragContext {
	// gdk_drag_context_get_actions
	readonly actions: number;
	// gdk_drag_context_get_suggested_action
	readonly suggestedAction: number;
	// gdk_drag_context_list_targets, atom names
	readonly targets: readonly string[];
	/** gtk_drag_get_source_widget: monitor id of the source icon view in this program, or null. */
	readonly sourceWidget: string | null;
	// gdk_drag_status
	status(action: number, time: number): void;
	// gtk_drag_get_data; the data arrives as drag-data-received.
	getData(target: string, time: number): void;
	// gtk_drag_finish
	finish(success: boolean, del: boolean, time: number): void;
	// gdk_property_get on the source window, or null where it fails.
	getSourceProperty(property: string): { type: string; data: Uint8Array } | null;
	// gdk_property_change(source window, property, type, 8, REPLACE, value)
	changeSourceProperty(property: string, type: string, value: string): void;
}

/** Serialized GtkSelectionData of drag-data-received. */
export interface XfdesktopSelectionData {
	readonly target: string;
	readonly type: string;
	// gtk_selection_data_get_length: -1 when there is no data.
	readonly length: number;
	readonly data: Uint8Array | null;
	/** XfdesktopDraggedIconList for the XFDESKTOP_ICON target. */
	readonly iconList?: { sourceIconView: string; draggedIcons: string[] };
}

/** GtkSelectionData of drag-data-get, filled by the handler. */
export interface XfdesktopSelectionDataSink {
	// gtk_selection_data_set_uris
	setUris(uris: readonly string[]): boolean;
}

/**
 * The icon view handle with the calls this manager adds. Signals as in
 * xfdesktop-icon-view-handle.ts; drag signals carry
 * drag-motion (context, x, y, time) => boolean,
 * drag-drop (context, x, y, time) => boolean,
 * drag-data-received (context, x, y, data: XfdesktopSelectionData, info, time),
 * drag-data-get (context, data: XfdesktopSelectionDataSink, info, time),
 * drag-leave (context, time).
 */
export interface XfdesktopFileIconViewHandle extends XfdesktopIconViewHandle {
	// gtk_drag_dest_unset, which unlike unsetDragDest drops internal moves too.
	gtkDragDestUnset(): void;
	// xfdesktop_icon_view_get_drag_dest_targets
	getDragDestTargets(): readonly GtkTargetEntry[];
}

/** XfdesktopIconViewHolder */
export interface XfdesktopFileIconViewHolder {
	getDesktop(): XfceDesktopHandle;
	getIconView(): XfdesktopFileIconViewHandle;
	/** NULL except on Wayland. */
	getMenuParent(): XfdesktopFileIconViewHandle | null;
	/** g_object_unref: the finalizer destroys the container. */
	destroy(): void;
}

/** XfdesktopBackdropManager, as far as the menu uses it. */
export interface XfdesktopBackdropManagerLike {
	// xfdesktop_backdrop_manager_can_cycle_backdrop
	canCycleBackdrop(monitor: XfdesktopXfwMonitor, workspace: number): boolean;
}

export interface XfdesktopFileIconManagerProperties {
	screen: PlatformServices;
	desktops: XfceDesktopHandle[];
	channel: XfconfChannel;
	backdropManager: XfdesktopBackdropManagerLike;
	accelGroup: import('./common/gtk-accel.ts').GtkAccelGroup;
	dialogs: XfdesktopFileIconManagerDialogRunner;
	/** The "folder" property: the desktop folder path. */
	folder: string;
	/** The desktop_icon constructed() builds from the queried folder info. */
	desktopIcon: XfdesktopFileIcon;
	/** position_configs, already loaded (see xfdesktopFileIconManagerNew). */
	positionStore: XfdesktopIconPositionStore;
	// g_object_new(XFDESKTOP_TYPE_ICON_VIEW, "screen", "channel", ...)
	createIconView(desktop: XfceDesktopHandle): XfdesktopFileIconViewHandle;
	// xfdesktop_icon_view_holder_new; defaults to a holder without a menu parent.
	createIconViewHolder?(screen: PlatformServices, desktop: XfceDesktopHandle, iconView: XfdesktopFileIconViewHandle): XfdesktopFileIconViewHolder;
	// xfdesktop_file_icon_model_new
	newModel(channel: XfconfChannel, folder: string): XfdesktopFileIconModelSource;
	// xfdesktop_file_icon_model_filter_new
	newModelFilter(channel: XfconfChannel, positionConfigs: XfdesktopIconPositionConfigs, monitor: XfdesktopXfwMonitor, model: XfdesktopFileIconModelSource): XfdesktopFileIconModelFilterSource;
	// xfdesktop_icon_positions_try_migrate
	tryMigrate(channel: XfconfChannel, screen: PlatformServices, monitor: XfdesktopXfwMonitor, level: PositionLevel): Promise<PositionConfig | null>;
	/** Xfw monitor identity: connector id and xfw_monitor_get_description. */
	describeMonitor(info: MonitorInfo): Pick<Monitor, "id" | "displayName"> & Partial<Pick<Monitor, "geometry">>;
	fileUtils: XfdesktopFileIconManagerFileUtils;
	// xfdesktop_clipboard_manager_get_for_display
	clipboardManagerGetForDisplay(): XfdesktopClipboardManager;
	appInfos: XfdesktopAppInfoSource;
	templates: XfdesktopTemplateListing;
	gio: XfdesktopFileIconManagerGio;
	/** xfce_get_homedir and g_get_home_dir */
	homeDir: string;
	/** g_get_user_special_dir(G_USER_DIRECTORY_TEMPLATES) */
	templatesDir: string | null;
	/** Rejected file utility calls that showed no dialog of their own. */
	reportError?(error: unknown): void;
}
