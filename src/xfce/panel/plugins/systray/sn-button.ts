// xfce4-panel e801d6e2, plugins/systray/sn-button.c and sn-icon-box.c,
// worker half: the item, its menu and the icon box images of one button.
// Input handling and the GtkMenu live in sn-button.view.ts.
import type { SnConfig } from './sn-config.ts';
import type { DbusMenuClient, SnMenuNode } from './sn-dbusmenu.ts';
import { snIconBoxIconChanged, type SnIconBoxState, type SnIconServices } from './sn-icon-box.ts';
import type { SnItem } from './sn-item.ts';
import { snSignalConnectWeakSwapped, SnObject } from './sn-util.ts';

// one button as the view receives it
export interface SnButtonState {
	id: number;
	key: string;
	name: string;
	icon: SnIconBoxState;
	tooltipTitle: string | null;
	tooltipSubtitle: string | null;
	menuOnly: boolean;
	// button->menu != NULL: a menu object exists even before its layout
	hasMenu: boolean;
	menu: SnMenuNode | null;
}

let nextButtonId = 1;

export class SnButtonModel extends SnObject {
	readonly id = nextButtonId++;
	menu: DbusMenuClient | null = null;
	menuOnly = false;
	private menuHandler = 0;
	icon: SnIconBoxState = {icon: null, overlay: null};
	private iconGeneration = 0;

	constructor(readonly item: SnItem, readonly config: SnConfig, private readonly services: SnIconServices, private scale: number) {
		super();
		// sn_button_new: tooltip-changed triggers a tooltip query, which the
		// view does from the state this change produces
		snSignalConnectWeakSwapped(item, 'tooltip-changed', () => this.emit('changed'), this);
		snSignalConnectWeakSwapped(item, 'menu-changed', () => this.menuChanged(), this);
		this.menuChanged();
		// sn_icon_box_new
		snSignalConnectWeakSwapped(config, 'icons-changed', () => this.iconChanged(), this);
		snSignalConnectWeakSwapped(config, 'notify::icon-size', () => this.iconChanged(), this);
		snSignalConnectWeakSwapped(config, 'notify::symbolic-icons', () => this.iconChanged(), this);
		snSignalConnectWeakSwapped(item, 'icon-changed', () => this.iconChanged(), this);
		this.iconChanged();
	}

	getItem(): SnItem { return this.item; }
	getName(): string | null { return this.item.getName(); }

	// gtk-theme-name, gtk-icon-theme-name and scale-factor notifications
	themeChanged(scale: number): void {
		this.scale = scale;
		this.iconChanged();
	}

	iconChanged(): void {
		const generation = ++this.iconGeneration;
		void snIconBoxIconChanged(this.services, this.config, this.item, this.scale, this.icon).then(icon => {
			if (generation !== this.iconGeneration || this.isFinalized) return;
			this.icon = icon;
			this.emit('changed');
		}, () => {});
	}

	// sn_button_menu_changed, worker half: the old menu is detached and
	// popped down by the view when the state arrives
	menuChanged(): void {
		if (this.menu !== null && this.menuHandler) this.menu.disconnect(this.menuHandler);
		this.menuHandler = 0;
		this.menuOnly = this.item.isMenuOnly();
		this.menu = this.item.getMenu();
		// restore menu position to its corner if size was changed
		if (this.menu !== null) this.menuHandler = this.menu.connect('layout-updated', () => this.emit('changed'));
		this.emit('changed');
	}

	snapshot(): SnButtonState {
		const tooltip = this.item.getTooltip();
		return {
			id: this.id, key: this.item.key, name: this.getName() ?? '', icon: this.icon,
			tooltipTitle: tooltip.title, tooltipSubtitle: tooltip.subtitle,
			menuOnly: this.menuOnly, hasMenu: this.menu !== null, menu:this.menu?.root ? structuredClone(this.menu.root) : null,
		};
	}

	protected override finalize(): void {
		if (this.menu !== null && this.menuHandler) this.menu.disconnect(this.menuHandler);
		this.menu = null;
	}
}
