// xfce4-panel e801d6e2, plugins/systray/sn-config.c and sn-config.h.
// Copyright (c) 2013 Andrzej Radecki <andrzejr@xfce.org>.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
// The same class runs in the worker (bound to xfconf) and in the view (a
// read-only copy built from the plugin properties and the worker state).
import type { PanelConfigValue, PanelProperties } from '../../panel-application.ts';
import { SnObject } from './sn-util.ts';

export const DEFAULT_ICON_SIZE = 22;
export const DEFAULT_SINGLE_ROW = false;
export const DEFAULT_SQUARE_ICONS = false;
export const DEFAULT_SYMBOLIC_ICONS = false;
export const DEFAULT_MENU_IS_PRIMARY = false;
export const DEFAULT_ORIENTATION = 'horizontal';
export const DEFAULT_PANEL_ORIENTATION = 'horizontal';
export const DEFAULT_PANEL_SIZE = 28;
export const DEFAULT_HIDE_NEW_ITEMS = false;

export type SnOrientation = 'horizontal' | 'vertical';
export enum SnItemType { Default, Legacy }

export const snConfigProperties = [
	'icon-size', 'single-row', 'square-icons', 'symbolic-icons', 'menu-is-primary', 'hide-new-items',
	'known-items', 'hidden-items', 'known-legacy-items', 'hidden-legacy-items',
] as const;
export type SnConfigProperty = typeof snConfigProperties[number];
export type SnConfigValue = number | boolean | string[];

export interface SnDimensions { iconSize: number; nrows: number; rowSize: number; padding: number }

export class SnConfig extends SnObject {
	private iconSize = DEFAULT_ICON_SIZE;
	private singleRow = DEFAULT_SINGLE_ROW;
	private squareIcons = DEFAULT_SQUARE_ICONS;
	private symbolicIcons = DEFAULT_SYMBOLIC_ICONS;
	// sn_config_init leaves menu_is_primary at its GObject zero value
	private menuIsPrimary = false;
	private hideNewItems = DEFAULT_HIDE_NEW_ITEMS;
	private readonly knownItems: string[][] = [[], []];
	// GHashTable iteration order is unspecified; insertion order is used
	private readonly hiddenItems: Set<string>[] = [new Set(), new Set()];

	// not xfconf properties but it is still convenient to have them here
	private orientation: SnOrientation = DEFAULT_ORIENTATION;
	private panelOrientation: SnOrientation = DEFAULT_PANEL_ORIENTATION;
	private nrows = 1;
	private panelSize = DEFAULT_PANEL_SIZE;
	private panelIconSize = 0;

	// sn_config_class_init registers the properties above and the signals
	// configuration-changed, icons-changed, items-list-changed,
	// collect-known-items and legacy-items-list-changed on SnObject.

	protected override finalize(): void {
		for (let n = 0; n < 2; n++) {
			this.knownItems[n] = [];
			this.hiddenItems[n].clear();
		}
	}

	getProperty(name: SnConfigProperty): SnConfigValue {
		switch (name) {
			case 'icon-size': return this.iconSize;
			case 'single-row': return this.singleRow;
			case 'square-icons': return this.squareIcons;
			case 'symbolic-icons': return this.symbolicIcons;
			case 'menu-is-primary': return this.menuIsPrimary;
			case 'hide-new-items': return this.hideNewItems;
			case 'known-items': return [...this.knownItems[SnItemType.Default]];
			// sn_config_collect_keys over the hash table
			case 'hidden-items': return [...this.hiddenItems[SnItemType.Default]];
			case 'known-legacy-items': return [...this.knownItems[SnItemType.Legacy]];
			case 'hidden-legacy-items': return [...this.hiddenItems[SnItemType.Legacy]];
		}
	}

	// g_object_set validates against the GParamSpec first: a value of the
	// wrong type or out of the 0..64 icon-size range is rejected unchanged.
	setProperty(name: SnConfigProperty, value: unknown): void {
		const bool = (current: boolean, apply: (value: boolean) => void, signals: string[]) => {
			if (typeof value !== 'boolean') return;
			if (current !== value) {
				apply(value);
				for (const signal of signals) this.emit(signal);
			}
			this.notify(name);
		};
		const list = (type: SnItemType, hidden: boolean) => {
			if (!Array.isArray(value)) return;
			const names = value.filter((v): v is string => typeof v === 'string');
			if (hidden) {
				this.hiddenItems[type].clear();
				for (const item of names) this.hiddenItems[type].add(item);
			} else this.knownItems[type] = [...names];
			this.emit(type === SnItemType.Default ? 'items-list-changed' : 'legacy-items-list-changed');
			this.notify(name);
		};
		switch (name) {
			case 'icon-size':
				if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 64) return;
				if (this.iconSize !== value) {
					this.iconSize = value;
					this.emit('icons-changed');
					this.emit('configuration-changed');
				}
				this.notify(name);
				return;
			case 'single-row': return bool(this.singleRow, v => { this.singleRow = v; }, ['configuration-changed']);
			case 'square-icons': return bool(this.squareIcons, v => { this.squareIcons = v; }, ['configuration-changed']);
			case 'symbolic-icons': return bool(this.symbolicIcons, v => { this.symbolicIcons = v; }, ['configuration-changed']);
			case 'menu-is-primary': return bool(this.menuIsPrimary, v => { this.menuIsPrimary = v; }, ['configuration-changed']);
			case 'hide-new-items': return bool(this.hideNewItems, v => { this.hideNewItems = v; }, ['items-list-changed', 'legacy-items-list-changed']);
			case 'known-items': return list(SnItemType.Default, false);
			case 'hidden-items': return list(SnItemType.Default, true);
			case 'known-legacy-items': return list(SnItemType.Legacy, false);
			case 'hidden-legacy-items': return list(SnItemType.Legacy, true);
		}
	}

	getIconSize(): number {
		if (this.iconSize > 0) return this.iconSize;
		return this.panelIconSize;
	}

	getIconSizeIsAutomatic(): boolean {
		return this.iconSize === 0;
	}

	getDimensions(): SnDimensions {
		const panelSize = this.getPanelSize();
		const configNrows = this.getNrows();
		let iconSize = this.getIconSize();
		const singleRow = this.getSingleRow();
		const squareIcons = this.getSquareIcons();
		let nrows: number, hxSize: number, hySize: number;
		if (squareIcons) {
			nrows = singleRow ? 1 : Math.max(1, configNrows);
			hxSize = hySize = Math.trunc(panelSize / nrows);
		} else {
			hxSize = Math.min(iconSize + 2, panelSize);
			nrows = singleRow ? 1 : Math.max(1, Math.trunc(panelSize / hxSize));
			hySize = Math.trunc(panelSize / nrows);
		}
		iconSize = Math.min(iconSize, Math.min(hxSize, hySize));
		if (iconSize % 2 !== 0) iconSize--;
		const rowSize = hySize;
		let padding = Math.trunc((hySize - iconSize) / 2);
		if (squareIcons) padding = 0;
		return {iconSize, nrows, rowSize, padding};
	}

	getSingleRow(): boolean { return this.singleRow; }
	getSquareIcons(): boolean { return this.squareIcons; }
	getSymbolicIcons(): boolean { return this.symbolicIcons; }
	getMenuIsPrimary(): boolean { return this.menuIsPrimary; }
	getHideNewItems(): boolean { return this.hideNewItems; }

	setOrientation(panelOrientation: SnOrientation, orientation: SnOrientation): void {
		let needsUpdate = false;
		if (this.orientation !== orientation) {
			this.orientation = orientation;
			needsUpdate = true;
		}
		if (this.panelOrientation !== panelOrientation) {
			this.panelOrientation = panelOrientation;
			needsUpdate = true;
		}
		if (needsUpdate) this.emit('configuration-changed');
	}

	getOrientation(): SnOrientation { return this.orientation; }
	getPanelOrientation(): SnOrientation { return this.panelOrientation; }

	setSize(panelSize: number, nrows: number, iconSize: number): void {
		let needsUpdate = false;
		if (this.nrows !== nrows) {
			this.nrows = nrows;
			needsUpdate = true;
		}
		if (this.panelSize !== panelSize) {
			this.panelSize = panelSize;
			needsUpdate = true;
		}
		if (this.panelIconSize !== iconSize) {
			this.panelIconSize = iconSize;
			needsUpdate = true;
			this.emit('icons-changed');
		}
		if (needsUpdate) this.emit('configuration-changed');
	}

	getNrows(): number { return this.nrows; }
	getPanelSize(): number { return this.panelSize; }

	isHidden(type: SnItemType, name: string): boolean {
		return this.hiddenItems[type].has(name);
	}

	setHidden(type: SnItemType, name: string, hidden: boolean): void {
		if (hidden) this.hiddenItems[type].add(name);
		else this.hiddenItems[type].delete(name);
		if (type === SnItemType.Default) {
			this.notify('hidden-items');
			this.emit('items-list-changed');
		} else {
			this.notify('hidden-legacy-items');
			this.emit('legacy-items-list-changed');
		}
	}

	getKnownItems(type: SnItemType): readonly string[] {
		return this.knownItems[type];
	}

	getHiddenLegacyItems(): string[] {
		return [...this.hiddenItems[SnItemType.Legacy]];
	}

	addKnownItem(type: SnItemType, name: string): boolean {
		// check if item is already known
		for (const known of this.knownItems[type])
			if (known === name) return this.hiddenItems[type].has(name);
		this.knownItems[type] = [name, ...this.knownItems[type]];
		if (this.hideNewItems) {
			this.hiddenItems[type].add(name);
			this.notify(type === SnItemType.Default ? 'hidden-items' : 'hidden-legacy-items');
		}
		if (type === SnItemType.Default) {
			this.notify('known-items');
			this.emit('items-list-changed');
		} else {
			this.notify('known-legacy-items');
			this.emit('legacy-items-list-changed');
		}
		return this.hideNewItems;
	}

	swapKnownItems(type: SnItemType, name1: string, name2: string): void {
		const list = this.knownItems[type];
		const index = list.indexOf(name1);
		// make sure that the list contains name1 followed by name2
		if (index < 0 || index + 1 >= list.length || list[index + 1] !== name2) return;
		// panel_debug "Couldn't swap items" is a debug message only
		const swapped = [...list];
		swapped.splice(index + 1, 1);
		swapped.splice(swapped.indexOf(name1), 0, name2);
		this.knownItems[type] = swapped;
		if (type === SnItemType.Default) {
			this.notify('known-items');
			this.emit('items-list-changed');
		} else {
			this.notify('known-legacy-items');
			this.emit('legacy-items-list-changed');
		}
	}

	itemsClear(): boolean {
		const collectedKnownItems = new Set<string>();
		this.emit('collect-known-items', collectedKnownItems);
		const initialSize = this.knownItems[SnItemType.Default].length;
		this.knownItems[SnItemType.Default] = this.knownItems[SnItemType.Default].filter(name => collectedKnownItems.has(name));
		for (const name of [...this.hiddenItems[SnItemType.Default]])
			if (snConfigItemsClearCallback(name, collectedKnownItems)) this.hiddenItems[SnItemType.Default].delete(name);
		if (initialSize !== this.knownItems[SnItemType.Default].length) {
			this.notify('known-items');
			this.notify('hidden-items');
			this.emit('items-list-changed');
			return true;
		}
		return false;
	}

	legacyItemsClear(): boolean {
		this.knownItems[SnItemType.Legacy] = [];
		this.hiddenItems[SnItemType.Legacy].clear();
		this.notify('known-legacy-items');
		this.notify('hidden-legacy-items');
		this.emit('legacy-items-list-changed');
		return true;
	}

	// panel_properties_bind (save_properties FALSE) direction xfconf to
	// object: each property present in the channel sets the object property.
	// A property absent from the channel resets to its default, which is
	// how xfconf stores an empty string array.
	bindProperties(properties: PanelProperties): void {
		for (const name of snConfigProperties) {
			const value = snConfigXfconfValue(name, properties[name]);
			const current = this.getProperty(name);
			if (JSON.stringify(current) !== JSON.stringify(value)) this.setProperty(name, value);
		}
	}
}

export function snConfigItemsClearCallback(key: string, collectedKnownItems: ReadonlySet<string>): boolean {
	return !collectedKnownItems.has(key);
}

function snConfigXfconfValue(name: SnConfigProperty, value: PanelConfigValue | undefined): SnConfigValue {
	switch (name) {
		case 'icon-size': return typeof value === 'number' ? value : DEFAULT_ICON_SIZE;
		case 'single-row': return typeof value === 'boolean' ? value : DEFAULT_SINGLE_ROW;
		case 'square-icons': return typeof value === 'boolean' ? value : DEFAULT_SQUARE_ICONS;
		case 'symbolic-icons': return typeof value === 'boolean' ? value : DEFAULT_SYMBOLIC_ICONS;
		case 'menu-is-primary': return typeof value === 'boolean' ? value : DEFAULT_MENU_IS_PRIMARY;
		case 'hide-new-items': return typeof value === 'boolean' ? value : DEFAULT_HIDE_NEW_ITEMS;
		default: return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
	}
}

export function snConfigNew(properties: PanelProperties): SnConfig {
	const config = new SnConfig();
	config.bindProperties(properties);
	config.emit('configuration-changed');
	return config;
}
