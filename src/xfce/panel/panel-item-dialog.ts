// xfce4-panel e801d6e2, panel/panel-item-dialog.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later.
//
// The Add New Items dialog logic, DOM free. The module list is read through
// ItemDialogFactory, a small interface over PanelModuleFactory and
// PanelModule. Until the core area's factory provides it,
// readPanelItemModules reads the plugin .desktop files the way
// panel_module_factory_load_modules_dir and
// panel_module_new_from_desktop_file do, and DesktopItemDialogFactory
// keeps the use counts that panel_module_is_usable needs.
import { keyFileGroup, printf, readLauncherData, findProgramInPath, type PreferencesIcon } from './panel-preferences-dialog.ts';

// common/panel-private.h
export const LAUNCHER_PLUGIN_NAME = 'launcher';
export const SEPARATOR_PLUGIN_NAME = 'separator';

// gtk/gtkdialog.h response ids used by this dialog
export const GTK_RESPONSE_OK = -5;
export const GTK_RESPONSE_CLOSE = -7;
export const GTK_RESPONSE_HELP = -11;

// panel-module.c UNIQUE_FALSE, UNIQUE_TRUE, UNIQUE_SCREEN
export type UniqueMode = 'false' | 'true' | 'screen';

// The PanelModule getters this dialog uses
export interface PanelItemModule {
	name: string;
	displayName: string | null;
	comment: string | null;
	iconName: string | null;
	uniqueMode: UniqueMode;
}

// The PanelModuleFactory and PanelModule calls this dialog makes
export interface ItemDialogFactory {
	getModules(): readonly PanelItemModule[];
	hasLauncher(): boolean;
	// panel_module_is_valid
	isValid(module: PanelItemModule): boolean;
	// panel_module_is_usable (module, screen)
	isUsable(module: PanelItemModule): boolean;
	// "unique-changed" (module)
	connect(name: 'unique-changed', callback: (module: PanelItemModule) => void): number;
	disconnect(id: number): void;
}

export interface ItemDialogWindow {
	readonly id: number;
}

export interface ItemDialogApplication {
	takeDialog(): void;
	windowsBlocked(blocked: boolean): void;
	windowSelect(window: ItemDialogWindow | null): void;
	addNewItem(window: ItemDialogWindow | null, pluginName: string): void;
	showHelp(page: string): void;
	kioskWarning(): boolean;
	preferencesDialogVisible(): boolean;
	// xfce_panel_plugin_provider_ask_remove on the dragged plugin widget
	providerAskRemove(uniqueId: number): void;
}

// The widgets panel_item_dialog_init creates, as the logic uses them
export interface ItemDialogWidgets {
	setAddSensitive(sensitive: boolean): void;
	getSearchText(): string;
	// gtk_tree_model_filter_refilter and a redraw of the rows
	refilter(): void;
	// selected row of the filter model, mapped to the store row
	getSelectedRow(): ItemDialogRow | undefined;
	present(): void;
	destroy(): void;
	// gtk_drag_set_icon_name, or the default icon for null
	setDragIcon(iconName: string | null): void;
	hasIcon(iconName: string): boolean;
}

// COLUMN_ICON_NAME, COLUMN_MODULE, COLUMN_SENSITIVE, COLUMN_TOOLTIP
export interface ItemDialogRow {
	iconName: string | null;
	module: PanelItemModule | null;
	sensitive: boolean;
	tooltip: string | null;
}

// g_utf8_collate for the display names; Intl collation follows the locale
const collator = new Intl.Collator();

// g_utf8_normalize (G_NORMALIZE_ALL) and g_utf8_casefold; toLowerCase is
// the closest browser casefold (it keeps "ß", which GLib folds to "ss")
function normalizeCasefold(text: string): string {
	return text.normalize('NFKC').toLowerCase();
}

// G_DEFINE_FINAL_TYPE (PanelItemDialog, panel_item_dialog, XFCE_TYPE_TITLED_DIALOG);
// class_init installs finalize and the response handler.
export class PanelItemDialog {
	readonly application: ItemDialogApplication;
	readonly factory: ItemDialogFactory;
	active: ItemDialogWindow | null = null;
	// the GtkListStore, kept sorted by panel_item_dialog_compare_func
	store: ItemDialogRow[] = [];
	widgets!: ItemDialogWidgets;
	private uniqueChangedHandler = 0;
	private finalized = false;

	// panel_item_dialog_init; widgets are attached by the view right after
	constructor(application: ItemDialogApplication, factory: ItemDialogFactory) {
		this.application = application;

		// register the window in the application
		this.application.takeDialog();

		// make the application windows insensitive
		this.application.windowsBlocked(true);

		this.factory = factory;

		// monitor unique changes
		this.uniqueChangedHandler = this.factory.connect('unique-changed', module => this.uniqueChanged(module));
	}

	attach(widgets: ItemDialogWidgets): void {
		this.widgets = widgets;
	}

	isFinalized(): boolean { return this.finalized; }

	// panel_item_dialog_finalize
	finalize(): void {
		if (this.finalized) return;
		this.finalized = true;

		// disconnect unique-changed signal
		this.factory.disconnect(this.uniqueChangedHandler);

		// make the windows sensitive again
		this.application.windowsBlocked(false);

		if (dialogSingleton === this) dialogSingleton = null;
	}

	// panel_item_dialog_response
	response(responseId: number): void {
		if (responseId === GTK_RESPONSE_HELP) {
			this.application.showHelp('add-new-items');
		} else if (responseId === GTK_RESPONSE_OK) {
			const module = this.getSelectedModule();
			if (module !== null) this.application.addNewItem(this.active, module.name);
		} else {
			if (!this.application.preferencesDialogVisible()) this.application.windowSelect(null);
			this.widgets.destroy();
			this.finalize();
		}
	}

	// panel_item_dialog_unique_changed
	uniqueChanged(module: PanelItemModule): void {
		// search the module and update its sensitivity
		for (const row of this.store) if (this.uniqueChangedForeach(row, module)) break;

		this.widgets.refilter();

		// update button sensitivity
		this.selectionChanged();
	}

	// panel_item_dialog_unique_changed_foreach
	private uniqueChangedForeach(row: ItemDialogRow, module: PanelItemModule): boolean {
		// skip the separator
		if (row.module === null) return false;

		// check if this is the module we're looking for
		const result = row.module === module;

		// update the module unique status
		if (result) row.sensitive = this.factory.isUsable(module);

		// continue searching or break if the module was found
		return result;
	}

	// panel_item_dialog_separator_func
	static separatorFunc(row: ItemDialogRow): boolean {
		// it's a separator if the module is null
		return row.module === null;
	}

	// panel_item_dialog_selection_changed
	selectionChanged(): void {
		let sensitive = false;
		const module = this.getSelectedModule();
		if (module !== null) sensitive = this.factory.isUsable(module);
		this.widgets.setAddSensitive(sensitive);
	}

	// panel_item_dialog_get_selected_module
	getSelectedModule(): PanelItemModule | null {
		const row = this.widgets.getSelectedRow();
		let module = row?.module ?? null;

		// check if the module is still valid
		if (module !== null && !this.factory.isValid(module)) module = null;
		return module;
	}

	// panel_item_dialog_row_activated
	rowActivated(): void {
		this.response(GTK_RESPONSE_OK);
	}

	// panel_item_dialog_drag_begin
	dragBegin(): void {
		const module = this.getSelectedModule();
		if (module === null) return;
		if (this.factory.isUsable(module)) {
			// set the drag icon
			const iconName = module.iconName;
			if (iconName && this.widgets.hasIcon(iconName)) this.widgets.setDragIcon(iconName);
			else this.widgets.setDragIcon(null);
		} else {
			// plugin is not usable
			this.widgets.setDragIcon('window-close-symbolic');
		}
	}

	// panel_item_dialog_drag_data_get: the "xfce-panel/plugin-name" data
	dragDataGet(): string | undefined {
		const module = this.getSelectedModule();
		// set the internal module name as selection data
		return module !== null ? module.name : undefined;
	}

	// panel_item_dialog_drag_data_received: a plugin widget dropped back
	// on the list ("xfce-panel/plugin-widget", GTK_TARGET_SAME_APP)
	dragDataReceived(uniqueId: number): boolean {
		// ask the plugin to cleanup when we destroy a panel window
		this.application.providerAskRemove(uniqueId);
		return true;
	}

	// gtk_list_store_insert_with_values on a store sorted by COLUMN_MODULE:
	// the row goes to position, then g_sequence_sort_changed_iter keeps it
	// there when a neighbour compares equal and otherwise moves it after the
	// last row that does not compare greater.
	private insertWithValues(position: number, row: ItemDialogRow): void {
		const rows = this.store;
		if (position < 0 || position > rows.length) position = rows.length;
		rows.splice(position, 0, row);
		const prev = rows[position - 1], next = rows[position + 1];
		if (prev && panelItemDialogCompareFunc(prev, row) === 0) return;
		if (next && panelItemDialogCompareFunc(next, row) === 0) return;
		rows.splice(position, 1);
		let index = rows.findIndex(other => panelItemDialogCompareFunc(other, row) > 0);
		if (index < 0) index = rows.length;
		rows.splice(index, 0, row);
	}

	// panel_item_dialog_populate_store
	populateStore(): void {
		// clear previous entries if needed
		this.store = [];

		// add all known modules in the factory
		const modules = this.factory.getModules();
		for (let n = 0; n < modules.length; n++) {
			const module = modules[n];
			const tooltip = printf('Internal name: %s', module.name);
			this.insertWithValues(n, {
				module,
				iconName: module.iconName,
				sensitive: this.factory.isUsable(module),
				tooltip,
			});
		}

		// add an empty item for separator in 2nd position
		if (this.factory.hasLauncher()) this.insertWithValues(2, { module: null, iconName: null, sensitive: false, tooltip: null });
	}

	// panel_item_dialog_visible_func
	visibleFunc(row: ItemDialogRow): boolean {
		// search string from dialog
		const text = this.widgets.getSearchText();
		if (!text) return true;

		// hide separator when searching
		const module = row.module;
		if (module === null) return false;

		// casefold the search text
		const textCasefolded = normalizeCasefold(text);

		const moduleStrings = [module.name, module.displayName, module.comment];
		let visible = false;
		for (const string of moduleStrings) {
			if (string == null || visible) break;
			visible = searchTextInModuleString(textCasefolded, string);
		}
		return visible;
	}

	visibleRows(): ItemDialogRow[] {
		return this.store.filter(row => this.visibleFunc(row));
	}
}

// panel_item_dialog_compare_func
export function panelItemDialogCompareFunc(a: ItemDialogRow, b: ItemDialogRow): number {
	const moduleA = a.module, moduleB = b.module;
	if (moduleA === null || moduleB === null) {
		// don't move the separator
		return 0;
	}
	if (moduleA.name === LAUNCHER_PLUGIN_NAME) return -1; // move the launcher to the first position
	if (moduleB.name === LAUNCHER_PLUGIN_NAME) return 1;
	if (moduleA.name === SEPARATOR_PLUGIN_NAME) return -1; // move the separator to the second position
	if (moduleB.name === SEPARATOR_PLUGIN_NAME) return 1;

	// get the visible module names
	const nameA = moduleA.displayName, nameB = moduleB.displayName;

	// get sort order
	if (nameA != null && nameB != null) return collator.compare(nameA, nameB);
	if (nameA === nameB) return 0;
	return nameA == null ? 1 : -1;
}

// search_text_in_module_string
export function searchTextInModuleString(text: string, string: string | null): boolean {
	if (string == null) return false;
	return normalizeCasefold(string).includes(text);
}

// g_markup_printf_escaped
export function markupEscape(text: string): string {
	return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c]!);
}

// panel_item_dialog_text_renderer: the markup of a row, null for the separator
export function panelItemDialogTextRenderer(row: ItemDialogRow): string | null {
	const module = row.module;
	if (module === null) return null;

	// avoid (null) in markup string
	let comment = module.comment;
	if (!comment) comment = '';

	const name = module.displayName ?? '';
	return '<b>' + markupEscape(name) + '</b>\n' + markupEscape(comment);
}

let dialogSingleton: PanelItemDialog | null = null;

export type ItemDialogFactoryFn = (dialog: PanelItemDialog) => ItemDialogWidgets;

// panel_item_dialog_show
export function panelItemDialogShow(window: ItemDialogWindow | null, application: ItemDialogApplication, factory: ItemDialogFactory, createWidgets: ItemDialogFactoryFn): PanelItemDialog | null {
	// check if not the entire application is locked
	if (application.kioskWarning()) return null;

	if (dialogSingleton === null) {
		// create new dialog singleton
		const dialog = new PanelItemDialog(application, factory);
		dialog.attach(createWidgets(dialog));
		dialogSingleton = dialog;
	}
	const dialog = dialogSingleton;

	// show the dialog on the same screen as the panel
	if (window !== null) {
		// set the active panel
		application.windowSelect(window);
		dialog.active = window;
	}

	// populate store after setting the screen so that module usability is set correctly
	dialog.populateStore();
	dialog.widgets.refilter();
	dialog.selectionChanged();

	// focus the window
	dialog.widgets.present();
	return dialog;
}

// panel_item_dialog_show_from_id (D-Bus DisplayItemsDialog)
export function panelItemDialogShowFromId(panelId: number, getWindow: (id: number) => ItemDialogWindow | null, application: ItemDialogApplication, factory: ItemDialogFactory, createWidgets: ItemDialogFactoryFn): PanelItemDialog | null {
	return panelItemDialogShow(getWindow(panelId), application, factory, createWidgets);
}

// panel_item_dialog_visible
export function panelItemDialogVisible(): boolean {
	return dialogSingleton !== null;
}

export function panelItemDialogSingleton(): PanelItemDialog | null {
	return dialogSingleton;
}

// Module metadata from the plugin .desktop files, read in the worker.
// panel_module_new_from_desktop_file keeps a module only when its code is
// found (static lookup or library); the JS panel can only create the plugins
// it implements, so `found` is that list. X-XFCE-Unique=SCREEN only counts
// on X11, so on Broadway it reads as UNIQUE_FALSE (panel-module.c:384).
export interface ModuleFileServices {
	readDir(path: string): Promise<string[]>;
	readFile(path: string): Promise<Uint8Array>;
	env: Readonly<Record<string, string>>;
}

// panel_module_factory_load_modules: the user data dir comes first, then
// $XDG_DATA_DIRS in order, each with xfce4/panel/plugins appended
export function moduleDataDirs(env: Readonly<Record<string, string>>): string[] {
	const user = env.XDG_DATA_HOME || (env.HOME ? env.HOME.replace(/\/$/, '') + '/.local/share' : '');
	const system = (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean);
	const dirs: string[] = [];
	for (const dir of [user, ...system]) {
		if (!dir) continue;
		const path = dir.replace(/\/+$/, '') + '/xfce4/panel/plugins';
		if (!dirs.includes(path)) dirs.push(path);
	}
	return dirs;
}

// xfce_rc_read_entry for the C locale: Name[xx] entries are ignored
export function panelModuleFromDesktopFile(text: string, name: string, found: (moduleName: string) => boolean): PanelItemModule | null {
	const rc = keyFileGroup(text, 'Xfce Panel');
	if (rc === undefined) return null;
	if ((rc.get('X-XFCE-API') ?? '1.0') !== '2.0') return null;
	const moduleName = rc.get('X-XFCE-Module');
	if (moduleName === undefined || !found(moduleName)) return null;
	const unique = rc.get('X-XFCE-Unique');
	let uniqueMode: UniqueMode = 'false';
	if (unique !== undefined && unique.toLowerCase() === 'true') uniqueMode = 'true';
	return {
		name,
		displayName: rc.get('Name') ?? name,
		comment: rc.get('Comment') ?? null,
		iconName: rc.get('Icon') ?? null,
		uniqueMode,
	};
}

// panel_module_factory_load_modules_dir over every data dir; a module name
// already loaded from an earlier directory is skipped
export async function readPanelItemModules(services: ModuleFileServices, found: (moduleName: string) => boolean): Promise<PanelItemModule[]> {
	const modules = new Map<string, PanelItemModule>();
	for (const datadir of moduleDataDirs(services.env)) {
		let names: string[];
		try {
			names = await services.readDir(datadir);
		} catch {
			continue;
		}
		for (const file of names) {
			if (!file.endsWith('.desktop')) continue;
			const internalName = file.slice(0, file.lastIndexOf('.'));
			if (modules.has(internalName)) continue;
			let text: string;
			try {
				text = new TextDecoder().decode(await services.readFile(datadir + '/' + file));
			} catch {
				continue;
			}
			const module = panelModuleFromDesktopFile(text, internalName, found);
			if (module) modules.set(internalName, module);
		}
	}
	return [...modules.values()];
}

// What the worker sends the view for both dialogs ("dialog-data"): module
// metadata, get_launcher_data results, icon URLs for the item list (24px,
// GTK_ICON_SIZE_LARGE_TOOLBAR) and the Add New Items list (32px,
// GTK_ICON_SIZE_DND), g_find_program_in_path results and /force-all-external.
export interface PanelDialogData {
	modules: PanelItemModule[];
	launchers: Record<number, { displayName: string; icon: PreferencesIcon }>;
	iconUrls: Record<string, Record<number, string>>;
	programs: Record<string, boolean>;
	forceAllExternal: boolean;
}

export interface DialogDataServices extends ModuleFileServices {
	stat(path: string): Promise<{ directory: boolean; executable?: boolean }>;
	lookupIcon(name: string, size: number): Promise<string | undefined>;
	getProperty(path: string): Promise<unknown>;
	hasProperty(path: string): Promise<boolean>;
}

export const DIALOG_PROGRAMS = ['xfpanel-switch', 'xfce4-panel-profiles', 'xfwm4-tweaks-settings'] as const;

export async function loadPanelDialogData(services: DialogDataServices, plugins: readonly { id: number; name: string | null }[], found: (moduleName: string) => boolean): Promise<PanelDialogData> {
	const modules = await readPanelItemModules(services, found);
	const configHome = services.env.XDG_CONFIG_HOME || (services.env.HOME ? services.env.HOME.replace(/\/$/, '') + '/.config' : '/.config');
	const launchers: PanelDialogData['launchers'] = {};
	for (const plugin of plugins) {
		if (plugin.name !== 'launcher') continue;
		const module = modules.find(m => m.name === plugin.name);
		const data = await readLauncherData({ ...services, configHome }, plugin.id, plugin.name, module?.iconName ?? null);
		if (data) launchers[plugin.id] = data;
	}
	const names = new Set<string>();
	for (const module of modules) if (module.iconName) names.add(module.iconName);
	for (const data of Object.values(launchers)) if ('themed' in data.icon && data.icon.themed) names.add(data.icon.themed);
	const iconUrls: PanelDialogData['iconUrls'] = {};
	await Promise.all([...names].map(async name => {
		const bySize: Record<number, string> = {};
		await Promise.all([24, 32].map(async size => {
			try {
				const url = await services.lookupIcon(name, size);
				if (url) bySize[size] = url;
			} catch { /* missing icon falls back to empty */ }
		}));
		iconUrls[name] = bySize;
	}));
	const isExecutable = async (file: string): Promise<boolean> => {
		try {
			const info = await services.stat(file);
			return !info.directory && info.executable !== false;
		} catch {
			return false;
		}
	};
	const programs: Record<string, boolean> = {};
	for (const program of DIALOG_PROGRAMS) programs[program] = await findProgramInPath(program, services.env.PATH, isExecutable);
	let forceAllExternal = false;
	try {
		forceAllExternal = (await services.getProperty('/force-all-external')) === true;
	} catch { /* missing property defaults to false */ }
	return { modules, launchers, iconUrls, programs, forceAllExternal };
}

// The factory the view uses until the core area exports one: the modules
// come from readPanelItemModules and use counts from the panel snapshot.
export class DesktopItemDialogFactory implements ItemDialogFactory {
	private modules: PanelItemModule[] = [];
	private useCounts = new Map<string, number>();
	private next = 1;
	private readonly handlers = new Map<number, (module: PanelItemModule) => void>();
	setModules(modules: readonly PanelItemModule[]): void {
		const previous = new Map(this.modules.map(module => [module.name, module]));
		this.modules = modules.map(module => previous.get(module.name) ?? module);
	}
	// panel_module_plugin_destroyed / new_plugin: emit unique-changed for a
	// unique module whose use count changed
	setUseCounts(counts: ReadonlyMap<string, number>): void {
		const before = this.useCounts;
		this.useCounts = new Map(counts);
		for (const module of this.modules) {
			if (module.uniqueMode === 'false') continue;
			if ((before.get(module.name) ?? 0) !== (counts.get(module.name) ?? 0))
				for (const handler of [...this.handlers.values()]) handler(module);
		}
	}
	getModules(): readonly PanelItemModule[] { return this.modules; }
	hasLauncher(): boolean { return this.modules.some(module => module.name === LAUNCHER_PLUGIN_NAME); }
	isValid(module: PanelItemModule): boolean { return this.modules.includes(module); }
	// panel_module_is_usable; every panel shares the one screen
	isUsable(module: PanelItemModule): boolean {
		const useCount = this.useCounts.get(module.name) ?? 0;
		if (useCount > 0 && module.uniqueMode === 'true') return false;
		if (useCount > 0 && module.uniqueMode === 'screen') return false;
		return true;
	}
	connect(_name: 'unique-changed', callback: (module: PanelItemModule) => void): number {
		const id = this.next++;
		this.handlers.set(id, callback);
		return id;
	}
	disconnect(id: number): void { this.handlers.delete(id); }
}
