// xfce4-panel e801d6e2, plugins/applicationsmenu/applicationsmenu.c.
// Copyright (C) 2010 Nick Schermer <nick@xfce.org>. GPL-2.0-or-later.
// The worker owns the plugin properties, the garcon menu and the menu
// editor; applicationsmenu.view.ts owns the button, the label orientation
// and the GarconGtkMenu widgets built from the converted tree.
import type { DesktopEntry, MenuNode, PlatformServices } from '../../../../vgtk/platform/index.ts';
import type { PanelProperties, PanelConfigValue } from '../../panel-application.ts';

export const DEFAULT_TITLE = 'Applications';
export const DEFAULT_ICON_NAME = 'org.xfce.panel.applicationsmenu';
export const DEFAULT_ICON_SIZE = 16;
export const DIALOG_ICON_SIZE = 48;
export const DEFAULT_EDITOR = 'menulibre';
export const WINE_MENU_ICON = 'preferences-desktop-remote-desktop';
export const VIBEDOS_SUITE_MENU_NAME = 'vibeDOS Suite';

const VIBEDOS_SUITE_SUBCATEGORIES = [
	{ name: 'Accessories', icon: 'applications-accessories' },
	{ name: 'Games', icon: 'applications-games' },
	{ name: 'Multimedia', icon: 'applications-multimedia' },
	{ name: 'System Tools', icon: 'applications-system' },
] as const;

type VibeDosSubcategoryName = (typeof VIBEDOS_SUITE_SUBCATEGORIES)[number]['name'];

const isWineEntry = (entry: DesktopEntry): boolean => entry.categories.includes('Wine');

const vibeDosSubcategoryFor = (entry: DesktopEntry): VibeDosSubcategoryName => {
	if (entry.categories.includes('Game')) return 'Games';
	if (entry.categories.includes('AudioVideo')) return 'Multimedia';
	if (entry.categories.includes('System')) return 'System Tools';
	return 'Accessories';
};

const cleanSeparators = (nodes: MenuNode[]): MenuNode[] =>
	nodes.filter((node, i) =>
		node.kind !== 'separator' ||
		(i > 0 && nodes[i - 1].kind !== 'separator' && nodes.slice(i + 1).some(m => m.kind !== 'separator'))
	);

// Guarantees Windows applications appear only in a dedicated top-level
// vibeDOS Suite submenu organized into subcategories and never leak into
// Accessories, Games, System, Multimedia, Graphics, Office, or Other (even if
// Garcon read the stock rootfs menu before the user overlay menu was synced).
export function isolateWineMenu(nodes: MenuNode[]): MenuNode[] {
	const wineItems = new Map<string, DesktopEntry>();
	let existingWineMenu: Extract<MenuNode, { kind: 'menu' }> | undefined;

	const collectWine = (list: MenuNode[]): void => {
		for (const node of list) {
			if (node.kind === 'item') wineItems.set(node.entry.id, node.entry);
			else if (node.kind === 'menu') collectWine(node.children);
		}
	};

	const stripWine = (list: MenuNode[], topLevel: boolean): MenuNode[] => {
		const out: MenuNode[] = [];
		for (const node of list) {
			if (node.kind === 'separator') {
				out.push(node);
			} else if (node.kind === 'item') {
				if (isWineEntry(node.entry)) wineItems.set(node.entry.id, node.entry);
				else out.push(node);
			} else if (topLevel && (node.name === 'Wine' || node.name === VIBEDOS_SUITE_MENU_NAME)) {
				existingWineMenu = node;
				collectWine(node.children);
			} else {
				const children = cleanSeparators(stripWine(node.children, false));
				if (children.some(child => child.kind !== 'separator')) {
					out.push({ ...node, children });
				}
			}
		}
		return cleanSeparators(out);
	};

	const filtered = stripWine(nodes, true);
	if (!wineItems.size) return nodes;

	const grouped = new Map<VibeDosSubcategoryName, DesktopEntry[]>();
	for (const entry of wineItems.values()) {
		const sub = vibeDosSubcategoryFor(entry);
		const bucket = grouped.get(sub);
		if (bucket) bucket.push(entry);
		else grouped.set(sub, [entry]);
	}

	const menuId = existingWineMenu?.id || '/Xfce/vibeDOS Suite';
	const wineChildren: MenuNode[] = [];
	for (const sub of VIBEDOS_SUITE_SUBCATEGORIES) {
		const entries = grouped.get(sub.name);
		if (!entries?.length) continue;
		entries.sort((a, b) => a.name.localeCompare(b.name));
		wineChildren.push({
			kind: 'menu',
			id: `${menuId}/${sub.name}`,
			name: sub.name,
			icon: sub.icon,
			directory: null,
			children: entries.map(entry => ({ kind: 'item' as const, entry })),
		});
	}

	const wineMenu: MenuNode = {
		kind: 'menu',
		id: menuId,
		name: VIBEDOS_SUITE_MENU_NAME,
		icon: existingWineMenu?.icon || WINE_MENU_ICON,
		directory: existingWineMenu?.directory ?? null,
		children: wineChildren,
	};

	let insertAt = -1;
	let lastCategoryIndex = -1;
	for (let i = 0; i < filtered.length; i++) {
		const node = filtered[i];
		if (node.kind !== 'menu' || node.name === 'Settings') continue;
		if (node.name.localeCompare(VIBEDOS_SUITE_MENU_NAME) > 0 && insertAt === -1) {
			insertAt = i;
		}
		lastCategoryIndex = i;
	}
	if (insertAt !== -1) filtered.splice(insertAt, 0, wineMenu);
	else if (lastCategoryIndex !== -1) filtered.splice(lastCategoryIndex + 1, 0, wineMenu);
	else filtered.push(wineMenu);
	return cleanSeparators(filtered);
}

export type ApplicationsMenuNode =
	| { kind: 'separator' }
	| { kind: 'menu'; name: string; icon: string; symbolic?: boolean; children: ApplicationsMenuNode[] }
	| { kind: 'item'; id: string; label: string; icon: string; symbolic?: boolean; tooltip: string };

// what applications_menu_plugin_size_changed and the label need
export interface ApplicationsMenuState {
	title: string;
	// gtk_widget_set_tooltip_text: NULL for an empty title
	tooltip: string;
	showButtonTitle: boolean;
	small: boolean;
	icon: string;
	iconSize: number;
	// g_find_program_in_path (menu_editor) for the dialog's Edit Menu button
	editorFound: boolean;
	nodes: ApplicationsMenuNode[];
}

export type ApplicationsMenuServices = Pick<PlatformServices, 'garcon' | 'icons' | 'launcher' | 'fs' | 'env'>;

// g_find_program_in_path over the guest filesystem; a name with a slash is
// checked as given, like GLib
export async function findProgramInPath(name: string, services: Pick<PlatformServices, 'env' | 'fs'>): Promise<string | undefined> {
	if (!name) return undefined;
	const candidates = name.includes('/') ? [name] : (services.env.PATH ?? '/usr/local/bin:/usr/bin:/bin').split(':').map(dir => (dir || '.').replace(/\/$/, '') + '/' + name);
	const results = await Promise.all(candidates.map(async path => {
		try {
			const info = await services.fs.stat(path);
			return !info.directory && info.executable !== false ? path : undefined;
		} catch {
			return undefined;
		}
	}));
	return results.find(path => path !== undefined);
}

// g_shell_parse_argv: blanks separate words, single quotes are literal,
// double quotes and backslashes escape
export function shellParseArgv(command: string): string[] {
	const argv: string[] = [];
	let word = '', inWord = false, quote: '' | "'" | '"' = '';
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (quote === "'") {
			if (c === "'") quote = ''; else word += c;
		} else if (quote === '"') {
			if (c === '"') quote = '';
			else if (c === '\\' && i + 1 < command.length && '$`"\\\n'.includes(command[i + 1])) word += command[++i];
			else word += c;
		} else if (c === "'" || c === '"') {
			quote = c;
			inWord = true;
		} else if (c === '\\' && i + 1 < command.length) {
			word += command[++i];
			inWord = true;
		} else if (c === ' ' || c === '\t' || c === '\n') {
			if (inWord) argv.push(word);
			word = '';
			inWord = false;
		} else {
			word += c;
			inWord = true;
		}
	}
	if (quote) throw Error('Text ended before matching quote was found for ' + quote + '. (The text was "' + command + '")');
	if (inWord) argv.push(word);
	if (!argv.length) throw Error('Text was empty (or contained only whitespace)');
	return argv;
}

export class ApplicationsMenuPlugin {
	// applications_menu_plugin_init and the class_init defaults
	private showGenericNames = false;
	private showMenuIcons = true;
	private showTooltips = false;
	private showButtonTitle = true;
	private small = false;
	private buttonTitle: string | undefined;
	private buttonIcon = DEFAULT_ICON_NAME;
	private customMenu = false;
	private customMenuFile: string | undefined;
	private menuEditor: string | undefined;
	private isConstructed = false;
	private readonly entries = new Map<string, DesktopEntry>();
	private readonly urls: string[] = [];
	private nodes: ApplicationsMenuNode[] = [];

	constructor(private readonly services: ApplicationsMenuServices, properties: PanelProperties,
		private readonly scale = 1, private readonly panelIconSize = DEFAULT_ICON_SIZE, private readonly nrows = 1) {
		// panel_properties_bind in applications_menu_plugin_construct
		for (const key of ['show-generic-names', 'show-menu-icons', 'show-button-title', 'show-tooltips', 'small', 'button-title', 'button-icon', 'custom-menu', 'custom-menu-file', 'menu-editor'])
			if (properties[key] !== undefined) this.setProperty(key, properties[key]);
	}

	// applications_menu_plugin_get_property
	getProperty(key: string): PanelConfigValue | undefined {
		switch (key) {
			case 'show-generic-names': return this.showGenericNames;
			case 'show-menu-icons': return this.showMenuIcons;
			case 'show-tooltips': return this.showTooltips;
			case 'show-button-title': return this.showButtonTitle;
			case 'small': return this.small;
			case 'button-title': return this.buttonTitle ?? DEFAULT_TITLE;
			case 'button-icon': return this.buttonIcon;
			case 'custom-menu': return this.customMenu;
			case 'custom-menu-file': return this.customMenuFile;
			case 'menu-editor': return this.menuEditor;
		}
		return undefined;
	}

	// applications_menu_plugin_set_property. The resize and menu reload it
	// triggers happen when the worker rebuilds the state after a change.
	setProperty(key: string, value: PanelConfigValue): void {
		switch (key) {
			case 'show-generic-names': this.showGenericNames = value === true; break;
			case 'show-menu-icons': this.showMenuIcons = value !== false; break;
			case 'show-tooltips': this.showTooltips = value === true; break;
			case 'show-button-title': this.showButtonTitle = value !== false; break;
			case 'small': this.small = value === true; break;
			case 'button-title': this.buttonTitle = typeof value === 'string' ? value : undefined; break;
			case 'button-icon': this.buttonIcon = typeof value === 'string' && value !== '' ? value : DEFAULT_ICON_NAME; break;
			case 'custom-menu': this.customMenu = value === true; break;
			case 'custom-menu-file': this.customMenuFile = typeof value === 'string' ? value : undefined; break;
			case 'menu-editor': this.menuEditor = typeof value === 'string' ? value : undefined; break;
		}
	}

	// applications_menu_plugin_construct: load the menu, default the editor
	async construct(): Promise<ApplicationsMenuState> {
		if (!this.menuEditor) this.menuEditor = DEFAULT_EDITOR;
		const [nodes, state] = await Promise.all([this.setGarconMenu(), this.state(false)]);
		state.nodes = nodes;
		this.isConstructed = true;
		return state;
	}

	// Fast initial shell construct for boot: resolves only the panel button icon
	// and title so the panel paints immediately, then populateMenu() fills the
	// garcon menu tree, editor availability, and menu icons asynchronously.
	async constructShell(): Promise<ApplicationsMenuState> {
		if (!this.menuEditor) this.menuEditor = DEFAULT_EDITOR;
		const state = await this.state(false, false);
		this.isConstructed = true;
		return state;
	}

	async populateMenu(): Promise<ApplicationsMenuState> {
		const [nodes, state] = await Promise.all([this.setGarconMenu(), this.state(false, true)]);
		state.nodes = nodes;
		return state;
	}

	get constructed(): boolean { return this.isConstructed; }

	// applications_menu_plugin_free_data
	dispose(): void {
		for (const id of this.urls.splice(0)) this.services.fs.releaseUrl(id);
		this.entries.clear();
	}

	// xfce_panel_set_image_from_source: an absolute path is a file, anything
	// else an icon name
	private async imageFromSourceInfo(source: string, size: number): Promise<{ url: string; symbolic: boolean }> {
		if (source.startsWith('/')) {
			try {
				const file = await this.services.fs.openUrl(source);
				this.urls.push(file.releaseId);
				return { url: file.url, symbolic: false };
			} catch {
				return { url: '', symbolic: false };
			}
		}
		const found = await this.services.icons.lookup(source, size, this.scale, { gicon: true });
		return { url: found?.url ?? '', symbolic: Boolean(found?.symbolic) };
	}

	private async imageFromSource(source: string, size: number): Promise<string> {
		return (await this.imageFromSourceInfo(source, size)).url;
	}

	// the worker half of applications_menu_plugin_size_changed: the icon
	// size is the panel icon size times nrows unless "small"
	private async state(includeNodes = true, checkEditor = true): Promise<ApplicationsMenuState> {
		const iconSize = this.small ? this.panelIconSize : this.panelIconSize * this.nrows;
		// applications_menu_plugin_init labels the button DEFAULT_TITLE until
		// a bound "button-title" replaces it; an empty title has no tooltip
		const title = this.buttonTitle ?? DEFAULT_TITLE;
		const [icon, editorPath] = await Promise.all([
			this.imageFromSource(this.buttonIcon, iconSize),
			checkEditor ? findProgramInPath(this.menuEditor ?? DEFAULT_EDITOR, this.services) : Promise.resolve(undefined),
		]);
		return {
			title, tooltip: title,
			showButtonTitle: this.showButtonTitle, small: this.small,
			icon, iconSize,
			editorFound: editorPath !== undefined,
			nodes: includeNodes ? this.nodes : [],
		};
	}

	// applications_menu_plugin_set_garcon_menu with garcon_gtk_menu's item
	// options: a custom menu file when enabled and set, else the default
	// applications menu (garcon honors XDG_MENU_PREFIX).
	async setGarconMenu(): Promise<ApplicationsMenuNode[]> {
		let tree;
		if (this.customMenu && this.customMenuFile) {
			try { tree = await this.services.garcon.load(this.customMenuFile); } catch (error) { console.warn('applicationsmenu: ' + this.customMenuFile, error); }
		}
		tree ??= await this.services.garcon.load();
		const entries = new Map<string, DesktopEntry>();
		const iconCache = new Map<string, Promise<{ url: string; symbolic: boolean }>>();
		const lookup = (name?: string) => {
			if (!this.showMenuIcons || !name) return Promise.resolve({ url: '', symbolic: false });
			let pending = iconCache.get(name);
			if (!pending) {
				pending = this.imageFromSourceInfo(name, Math.max(32, DEFAULT_ICON_SIZE * Math.max(2, this.scale)));
				iconCache.set(name, pending);
			}
			return pending;
		};
		const convert = async (node: MenuNode): Promise<ApplicationsMenuNode> => {
			switch (node.kind) {
				case 'separator': return { kind: 'separator' };
				case 'menu': {
					const [icon, children] = await Promise.all([lookup(node.icon), Promise.all(node.children.map(convert))]);
					return { kind: 'menu', name: node.name, icon: icon.url, ...(icon.symbolic ? { symbolic: true } : {}), children };
				}
				case 'item': {
					const entry = node.entry;
					entries.set(entry.id, entry);
					const label = this.showGenericNames && entry.genericName ? entry.genericName : entry.name;
					const icon = await lookup(entry.icon);
					return { kind: 'item', id: entry.id, label, icon: icon.url, ...(icon.symbolic ? { symbolic: true } : {}), tooltip: this.showTooltips ? entry.comment ?? '' : '' };
				}
			}
		};
		const rootChildren = this.customMenu && this.customMenuFile ? tree.children : isolateWineMenu(tree.children);
		const nodes = await Promise.all(rootChildren.map(convert));
		this.entries.clear();
		for (const [id, entry] of entries) this.entries.set(id, entry);
		this.nodes = nodes;
		return nodes;
	}

	// garcon_gtk_menu item activation
	async activate(id: string): Promise<void> {
		const entry = this.entries.get(id);
		if (!entry) throw Error('Unknown applications menu item: ' + id);
		await this.services.launcher.launch(entry);
	}

	// applications_menu_plugin_configure_plugin_edit: xfce_spawn_command_line
	// without terminal or startup notification; failures return the
	// xfce_dialog_show_error text
	async configureEdit(): Promise<{ primary: string; secondary: string } | undefined> {
		const command = this.menuEditor ?? DEFAULT_EDITOR;
		try {
			await this.services.launcher.spawn(shellParseArgv(command));
			return undefined;
		} catch (error) {
			return { primary: 'Failed to execute command "' + command + '".', secondary: error instanceof Error ? error.message : String(error) };
		}
	}

	snapshot(): Promise<ApplicationsMenuState> { return this.state(); }
}

// applications_menu_plugin_remote_event: only "popup" is handled; a true
// boolean value pops up at the pointer
export function applicationsMenuRemoteEvent(name: string, value: unknown): { handled: boolean; atPointer: boolean } {
	if (name !== 'popup') return { handled: false, atPointer: false };
	return { handled: true, atPointer: value === true };
}
