// xfce4-panel e801d6e2, plugins/systray/sn-button.c, widget half.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
// Input decisions run here; D-Bus calls are sent to the worker as intents.
import { GtkButton, GtkCheckMenuItem, GtkImageMenuItem, GtkMenu, GtkMenuItem, GtkRadioMenuItem, GtkSeparator, markupEscapeText, type GtkTooltip, type GtkWidget } from '../../../../vgtk/index.ts';
import type { SnButtonState } from './sn-button.ts';
import type { SnConfig } from './sn-config.ts';
import type { SnMenuNode } from './sn-dbusmenu.ts';
import { SnIconBoxView } from './sn-icon-box.view.ts';
import { snContainerHasChildren } from './sn-util.ts';

export interface SnButtonHost {
	send(event: string, value: string): void;
	// xfce_panel_plugin_popup_menu: blocks autohide while shown and places
	// the menu at the widget
	popupMenu(menu: GtkMenu, widget: GtkWidget): void;
	themeScope?: string;
}

// gdk smooth scroll deltas count about one per wheel notch; browsers
// report pixels (about 100 per notch), lines (3) or pages
export function snScrollDelta(delta: number, deltaMode: number): number {
	return deltaMode === 0 ? delta / 100 : deltaMode === 1 ? delta / 3 : delta;
}

// the delta transform of sn_button_scroll_event
export function snScrollSteps(delta: number): number {
	return Math.trunc((delta === 0 ? 0 : (delta > 0 ? 1 : -1)) * Math.max(Math.abs(delta) + 0.5, 1));
}

export class SnButtonView extends GtkButton {
	readonly box: SnIconBoxView;
	private state: SnButtonState;
	menu: GtkMenu | null = null;
	private menuOnly = false;
	private menuDeactivateHandler = 0;
	private menuKey = '';
	private contextHandled = false;
	private menuSizeAllocateIdle = false;

	// sn_button_init and sn_button_new
	constructor(state: SnButtonState, private readonly config: SnConfig, private readonly host: SnButtonHost) {
		super({visible: true, relief: 'none', name: 'sn-button', halign: 'fill', valign: 'fill'});
		// "#sn-button { padding: 0px; border-width: 0px; }"
		this.element.style.padding = '0';
		this.element.style.borderWidth = '0';
		this.element.style.display = 'flex';
		this.state = state;
		this.box = new SnIconBoxView(config);
		this.add(this.box);
		this.box.iconChanged(state.icon);
		this.setHasTooltip(true);
		this.connect('query-tooltip', (_: unknown, _x: number, _y: number, _keyboard: boolean, tooltip: GtkTooltip) => this.buttonQueryTooltip(tooltip));
		this.menuChanged();
		this.connect('button-press-event', (_: unknown, event: PointerEvent) => this.buttonPress(event));
		this.connect('button-release-event', (_: unknown, event: PointerEvent) => this.buttonRelease(event));
		this.connect('scroll-event', (_: unknown, event: WheelEvent) => this.scrollEvent(event));
		this.connect('popup-menu', () => {
			const handled = this.contextHandled;
			this.contextHandled = false;
			return handled;
		});
	}

	getItem(): string { return this.state.key; }
	getName(): string | null { return this.state.name; }

	update(state: SnButtonState): void {
		const tooltip = state.tooltipTitle !== this.state.tooltipTitle || state.tooltipSubtitle !== this.state.tooltipSubtitle;
		const menu = state.hasMenu !== this.state.hasMenu || state.menuOnly !== this.state.menuOnly || JSON.stringify(state.menu) !== this.menuKey;
		this.state = state;
		this.box.iconChanged(state.icon);
		// tooltip-changed: gtk_widget_trigger_tooltip_query
		if (tooltip) this.triggerTooltipQuery();
		if (menu) this.menuChanged();
	}

	private menuDeactivate(): void {
		if (this.menu && this.menuDeactivateHandler) this.menu.disconnect(this.menuDeactivateHandler);
		this.menuDeactivateHandler = 0;
		this.removeCssClass('active');
	}

	private buttonPress(event: PointerEvent): boolean {
		const button = event.button + 1;
		const menuIsPrimary = this.config.getMenuIsPrimary();
		// ctrl + right click is used to show plugin's menu
		if (button === 3 && event.ctrlKey) return false;
		// menu is available by left click, so show the panel menu instead
		if (button === 3 && menuIsPrimary) return false;
		if ((button === 1 && (this.menuOnly || menuIsPrimary)) || button === 3) {
			if (this.menu !== null && snContainerHasChildren({children: this.menu.getChildren()})) {
				this.menuDeactivateHandler = this.menu.connect('deactivate', () => this.menuDeactivate());
				this.host.popupMenu(this.menu, this);
				this.addCssClass('active');
				if (button === 3) this.contextHandled = true;
				return true;
			} else if (button === 3) {
				// dispay panel menu
				return false;
			}
		}
		// process animations
		return true;
	}

	private buttonRelease(event: PointerEvent): boolean {
		// leave if button release happens outside of systray item
		const rect = this.element.getBoundingClientRect();
		if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return false;
		const button = event.button + 1;
		const menuIsPrimary = this.config.getMenuIsPrimary();
		const root = JSON.stringify([this.state.id, Math.trunc(event.clientX), Math.trunc(event.clientY)]);
		if (button === 1) {
			// menu could be handled in button-press-event, check this
			if (this.menu === null || !(this.menuOnly || menuIsPrimary)) this.host.send('activate', root);
		} else if (button === 2) {
			if (menuIsPrimary && !this.menuOnly) this.host.send('activate', root);
			else this.host.send('secondary-activate', root);
		}
		// process animations
		return true;
	}

	private scrollEvent(event: WheelEvent): boolean {
		const deltaX = snScrollDelta(event.deltaX, event.deltaMode);
		const deltaY = snScrollDelta(event.deltaY, event.deltaMode);
		if (deltaX !== 0 || deltaY !== 0) this.host.send('scroll', JSON.stringify([this.state.id, snScrollSteps(deltaX), snScrollSteps(deltaY)]));
		return true;
	}

	// sn_button_unrealize: a hidden button must not keep its menu shown
	override setVisible(visible: boolean): void {
		if (!visible && this.menu !== null && this.menu.getProperty('visible')) this.menu.popdown();
		super.setVisible(visible);
	}

	// sn_button_menu_size_changed: defer gtk_menu_reposition to an idle,
	// since it may not work in the size event handler
	private menuSizeChanged(): void {
		if (this.menuSizeAllocateIdle) return;
		this.menuSizeAllocateIdle = true;
		setTimeout(() => this.menuSizeChangedIdle(), 0);
	}

	// sn_button_menu_size_changed_idle
	private menuSizeChangedIdle(): void {
		this.menuSizeAllocateIdle = false;
		this.menu?.reposition();
	}

	private buildMenu(menu: GtkMenu, nodes: readonly SnMenuNode[]): void {
		let group: GtkRadioMenuItem | undefined;
		for (const node of nodes) {
			if (node.type === 'separator') {
				menu.append(new GtkSeparator({visible: node.visible}));
				group = undefined;
				continue;
			}
			// libdbusmenu-gtk shows labels with use-underline
			const properties = {label: node.label, 'use-underline': true, visible: node.visible, sensitive: node.enabled, accelerator: node.shortcut};
			let item: GtkMenuItem;
			if (node.toggleType === 'checkmark') {
				item = new GtkCheckMenuItem({...properties, active: node.toggleState === 1});
				group = undefined;
			} else if (node.toggleType === 'radio') {
				item = new GtkRadioMenuItem({...properties, group, active: node.toggleState === 1});
				group = item as GtkRadioMenuItem;
			} else {
				item = node.iconUrl ? new GtkImageMenuItem({...properties, src: node.iconUrl}) : new GtkMenuItem(properties);
				group = undefined;
			}
			if (node.children.length || node.childrenDisplay === 'submenu') {
				const submenu = new GtkMenu({'theme-scope': this.host.themeScope});
				this.buildMenu(submenu, node.children);
				submenu.connect('notify::visible', () => {
					if (submenu.getProperty('visible')) this.host.send('menu-about-to-show', JSON.stringify([this.state.id, node.id]));
				});
				item.setSubmenu(submenu);
			} else item.connect('activate', () => this.host.send('menu-event', JSON.stringify([this.state.id, node.id, 'clicked', Math.trunc(performance.now())])));
			menu.append(item);
		}
	}

	private menuChanged(): void {
		const shown = this.menu !== null && this.menu.getProperty('visible');
		if (this.menu !== null) {
			if (this.menuDeactivateHandler !== 0) {
				this.menu.disconnect(this.menuDeactivateHandler);
				this.menuDeactivateHandler = 0;
				this.removeCssClass('active');
				if (!shown || !this.state.hasMenu) this.menu.popdown();
			}
		}
		this.menuOnly = this.state.menuOnly;
		this.menuKey = JSON.stringify(this.state.menu);
		if (!this.state.hasMenu) {
			this.menu?.popdown();
			this.menu?.destroy();
			this.menu = null;
			return;
		}
		// the dbusmenu GtkMenu is one object whose items follow the layout;
		// rebuild its items and keep an open menu open
		if (this.menu === null) {
			this.menu = new GtkMenu({'theme-scope': this.host.themeScope});
			this.menu.connect('notify::visible', () => {
				if (this.menu?.getProperty('visible')) this.host.send('menu-about-to-show', JSON.stringify([this.state.id, this.state.menu?.id ?? 0]));
			});
		}
		for (const child of [...this.menu.getChildren()]) child.destroy();
		this.buildMenu(this.menu, this.state.menu?.children ?? []);
		if (shown) {
			if (this.menuDeactivateHandler === 0) this.menuDeactivateHandler = this.menu.connect('deactivate', () => this.menuDeactivate());
			this.addCssClass('active');
			this.menuSizeChanged();
		}
	}

	// sn_button_query_tooltip: the subtitle is markup under a bold title
	private buttonQueryTooltip(tooltip: GtkTooltip): boolean {
		const title = this.state.tooltipTitle, subtitle = this.state.tooltipSubtitle;
		if (title === null) return false;
		if (subtitle !== null) tooltip.setMarkup('<b>' + markupEscapeText(title) + '</b>\n' + subtitle);
		else tooltip.setText(title);
		return true;
	}

	override destroy(): void {
		this.menu?.popdown();
		this.menu?.destroy();
		this.menu = null;
		super.destroy();
	}
}
