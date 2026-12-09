// xfce4-panel e801d6e2, plugins/systray/sn-plugin.c, worker half.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
// The XEmbed systray parts of sn-plugin.c (ENABLE_X11) belong to the
// systray.c port; this file owns the StatusNotifier side and the config.
import type { Bus, DesktopEntry, FileSystem, Garcon, IconLookup, Unsubscribe } from '../../../../vgtk/platform/types.ts';
import type { PanelProperties } from '../../panel-application.ts';
import { SnBackend, snBackendNew } from './sn-backend.ts';
import { SnBoxModel } from './sn-box.ts';
import { SnButtonModel, type SnButtonState } from './sn-button.ts';
import { SnItemType, snConfigNew, type SnConfig, type SnConfigProperty, type SnOrientation } from './sn-config.ts';
import { snDialogUpdateNames, type SnDialogRow } from './sn-dialog.ts';
import type { SnItem } from './sn-item.ts';
import { HAVE_DBUSMENU } from './sn-util.ts';

export interface SnPluginServices {
	bus: Bus;
	icons: IconLookup;
	fs?: FileSystem;
	garcon?: Pick<Garcon, 'listApplications' | 'subscribe'>;
}

// the xfconf side of panel_properties_bind for this plugin
export interface SnPluginChannel {
	setProperty(path: string, value: string[] | number | boolean): Promise<void>;
	resetProperty(path: string, recursive?: boolean): Promise<void>;
}

export interface SnState {
	haveDbusmenu: boolean;
	buttons: SnButtonState[];
	known: string[];
	hidden: string[];
	knownLegacy: string[];
	hiddenLegacy: string[];
	items: SnDialogRow[];
	legacyItems: SnDialogRow[];
}

export interface SnPluginOptions { haveDbusmenu?: boolean }

const persisted: SnConfigProperty[] = ['icon-size', 'single-row', 'square-icons', 'symbolic-icons', 'menu-is-primary', 'hide-new-items',
	'known-items', 'hidden-items', 'known-legacy-items', 'hidden-legacy-items'];

export class SnPlugin {
	readonly config: SnConfig;
	readonly box: SnBoxModel<SnButtonModel>;
	readonly haveDbusmenu: boolean;
	private backend: SnBackend | null = null;
	private readonly buttons = new Set<SnButtonModel>();
	private readonly stops: Unsubscribe[] = [];
	private binding = false;
	private scale = 1;
	private apps?: Promise<DesktopEntry[]>;
	private pending = false;
	private freed = false;

	// sn_plugin_init and sn_plugin_construct (the worker half)
	constructor(private readonly services: SnPluginServices, private readonly channel: SnPluginChannel, private readonly propertyBase: string,
		properties: PanelProperties, private readonly changed: () => void, options: SnPluginOptions = {}) {
		this.haveDbusmenu = options.haveDbusmenu ?? HAVE_DBUSMENU;
		// xfce_panel_plugin_menu_show_configure: the panel view always
		// offers Properties for this plugin
		this.binding = true;
		this.config = snConfigNew(properties);
		this.binding = false;
		for (const name of persisted) this.config.connect('notify::' + name, () => this.persist(name));
		// Add statusnotifier box
		this.box = new SnBoxModel<SnButtonModel>(this.config);
		this.box.connect('list-changed', () => this.queueChanged());
		this.config.connect('configuration-changed', () => this.queueChanged());
		this.config.connect('legacy-items-list-changed', () => this.queueChanged());
		if (this.services.garcon) this.stops.push(this.services.garcon.subscribe(() => { this.apps = undefined; this.queueChanged(); }));
		this.stops.push(this.services.icons.subscribe(() => { for (const button of this.buttons) button.themeChanged(this.scale); }));
		if (this.haveDbusmenu) {
			this.backend = snBackendNew(this.services.bus, {
				haveDbusmenu: true,
				menuIcons: async name => (await this.services.icons.lookup(name, 16, this.scale, {gicon: true}))?.url ?? '',
			});
			this.backend.connect('item-added', (item: SnItem) => this.itemAdded(item));
			this.backend.connect('item-removed', (item: SnItem) => this.itemRemoved(item));
			this.backend.start();
		}
	}

	// object to xfconf direction of panel_properties_bind; xfconf stores an
	// empty string array as a removed property
	private persist(name: SnConfigProperty): void {
		if (this.binding || this.freed) return;
		const value = this.config.getProperty(name);
		const path = this.propertyBase + '/' + name;
		const write = Array.isArray(value) && value.length === 0 ? this.channel.resetProperty(path, false) : this.channel.setProperty(path, value);
		void write.catch(error => console.error('StatusNotifier configuration write failed', error));
	}

	private queueChanged(): void {
		if (this.pending || this.freed) return;
		this.pending = true;
		queueMicrotask(() => {
			this.pending = false;
			if (!this.freed) this.changed();
		});
	}

	// xfconf property-changed, then size_changed and mode_changed
	configure(properties: PanelProperties, size: number, nrows: number, iconSize: number, mode: number, scale: number): void {
		this.binding = true;
		try { this.config.bindProperties(properties); } finally { this.binding = false; }
		if (scale !== this.scale) {
			this.scale = scale;
			for (const button of this.buttons) button.themeChanged(scale);
		}
		this.modeChanged(mode, size, nrows, iconSize);
	}

	sizeChanged(size: number, nrows: number, iconSize: number): boolean {
		this.config.setSize(size, nrows, iconSize);
		return true;
	}

	// XFCE_PANEL_PLUGIN_MODE_DESKBAR lays items out like a horizontal
	// plugin inside a vertical panel
	modeChanged(mode: number, size: number, nrows: number, iconSize: number): void {
		const panelOrientation: SnOrientation = mode === 0 ? 'horizontal' : 'vertical';
		const orientation: SnOrientation = mode === 1 ? 'vertical' : 'horizontal';
		this.config.setOrientation(panelOrientation, orientation);
		this.sizeChanged(size, nrows, iconSize);
	}

	private itemAdded(item: SnItem): void {
		const button = new SnButtonModel(item, this.config, this.services, this.scale);
		button.connect('changed', () => this.queueChanged());
		this.buttons.add(button);
		this.config.addKnownItem(SnItemType.Default, item.getName() ?? '');
		this.box.add(button);
	}

	legacyItemAdded(name: string): boolean {
		return this.config.addKnownItem(SnItemType.Legacy, name);
	}

	private itemRemoved(item: SnItem): void {
		const button = this.box.removeItem(item);
		if (button) {
			this.buttons.delete(button);
			button.unref();
		}
	}

	private button(id: unknown): SnButtonModel | undefined {
		for (const button of this.buttons) if (button.id === id) return button;
		return undefined;
	}

	// view intents: SnButton input, the menu and the properties dialog
	async event(name: string, value: string): Promise<void> {
		let args: unknown;
		try { args = JSON.parse(value); } catch { return; }
		if (!Array.isArray(args)) return;
		const num = (i: number) => typeof args[i] === 'number' ? args[i] as number : 0;
		const button = this.button(args[0]);
		switch (name) {
			case 'activate': button?.item.activate(num(1), num(2)); return;
			case 'secondary-activate': button?.item.secondaryActivate(num(1), num(2)); return;
			case 'scroll': button?.item.scroll(num(1), num(2)); return;
			case 'menu-event': if (typeof args[2] === 'string') await button?.menu?.event(num(1), args[2], num(3)); return;
			case 'menu-about-to-show': await button?.menu?.aboutToShow(num(1)); return;
		}
		const type = args[0] === SnItemType.Legacy ? SnItemType.Legacy : SnItemType.Default;
		if (name === 'hidden' && typeof args[1] === 'string' && typeof args[2] === 'boolean') this.config.setHidden(type, args[1], args[2]);
		else if (name === 'swap' && typeof args[1] === 'string' && typeof args[2] === 'string') this.config.swapKnownItems(type, args[1], args[2]);
		else if (name === 'clear') {
			this.config.itemsClear();
			this.config.legacyItemsClear();
		}
	}

	private applications(): Promise<DesktopEntry[]> {
		// a missing or failing application list leaves item names as titles
		const garcon = this.services.garcon;
		if (!this.apps) this.apps = Promise.resolve().then(() => garcon?.listApplications() ?? []).catch(() => []);
		return this.apps;
	}

	async snapshot(): Promise<SnState> {
		const buttons: SnButtonState[] = [];
		this.box.forall(button => buttons.push(button.snapshot()));
		const known = [...this.config.getKnownItems(SnItemType.Default)];
		const knownLegacy = [...this.config.getKnownItems(SnItemType.Legacy)];
		const apps = known.length > 0 || knownLegacy.length > 0 ? await this.applications() : [];
		const [items, legacyItems] = apps.length > 0 || known.length > 0 || knownLegacy.length > 0
			? await Promise.all([
				snDialogUpdateNames(this.config, SnItemType.Default, apps, this.services.icons, this.scale),
				snDialogUpdateNames(this.config, SnItemType.Legacy, apps, this.services.icons, this.scale),
			])
			: [[], []];
		return {
			haveDbusmenu: this.haveDbusmenu,
			buttons,
			known,
			hidden: this.config.getProperty('hidden-items') as string[],
			knownLegacy,
			hiddenLegacy: this.config.getProperty('hidden-legacy-items') as string[],
			items,
			legacyItems,
		};
	}

	// sn_plugin_free
	free(): void {
		if (this.freed) return;
		this.freed = true;
		for (const stop of this.stops.splice(0)) stop();
		// remove children so they won't use unrefed SnItems and SnConfig
		for (const button of this.buttons) button.unref();
		this.buttons.clear();
		this.box.unref();
		this.backend?.unref();
		this.backend = null;
		this.config.unref();
	}
}
