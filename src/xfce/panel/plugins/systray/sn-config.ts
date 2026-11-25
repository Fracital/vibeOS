// xfce4-panel e801d6e2, plugins/systray/sn-config.c.
// GPL-2.0-or-later. Default StatusNotifier item configuration.
import type { PanelProperties } from '../../panel-application.ts';

export class SnConfig {
	iconSize: number;
	singleRow: boolean;
	squareIcons: boolean;
	symbolicIcons: boolean;
	menuIsPrimary: boolean;
	hideNewItems: boolean;
	knownItems: string[];
	hiddenItems: Set<string>;

	constructor(properties: PanelProperties, readonly panelSize: number, readonly nrows: number, readonly panelIconSize: number) {
		this.iconSize = Math.max(0, Math.min(64, Number(properties['icon-size'] ?? 22)));
		this.singleRow = properties['single-row'] === true;
		this.squareIcons = properties['square-icons'] === true;
		this.symbolicIcons = properties['symbolic-icons'] === true;
		this.menuIsPrimary = properties['menu-is-primary'] === true;
		this.hideNewItems = properties['hide-new-items'] === true;
		const names = (key: string) => Array.isArray(properties[key]) ? (properties[key] as unknown[]).filter((v): v is string => typeof v === 'string') : [];
		this.knownItems = names('known-items');
		this.hiddenItems = new Set(names('hidden-items'));
	}

	getIconSize(): number { return this.iconSize || this.panelIconSize; }
	getIconSizeIsAutomatic(): boolean { return this.iconSize === 0; }

	getDimensions() {
		const iconSize = this.getIconSize();
		const hx = this.squareIcons ? Math.trunc(this.panelSize / (this.singleRow ? 1 : Math.max(1, this.nrows))) : Math.max(1, Math.min(iconSize + 2, this.panelSize));
		const nrows = this.singleRow ? 1 : this.squareIcons ? Math.max(1, this.nrows) : Math.max(1, Math.trunc(this.panelSize / hx));
		const hy = Math.trunc(this.panelSize / nrows);
		const fitted = Math.min(iconSize, hx, hy) & ~1;
		return {iconSize:fitted,nrows,rowSize:hy,padding:this.squareIcons ? 0 : Math.trunc((hy - fitted) / 2)};
	}

	isHidden(name: string): boolean { return this.hiddenItems.has(name); }
	setHidden(name: string, hidden: boolean): void {
		if (hidden) this.hiddenItems.add(name); else this.hiddenItems.delete(name);
	}

	addKnownItem(name: string): boolean {
		if (this.knownItems.includes(name)) return this.isHidden(name);
		this.knownItems.unshift(name);
		if (this.hideNewItems) this.hiddenItems.add(name);
		return this.hideNewItems;
	}
}
