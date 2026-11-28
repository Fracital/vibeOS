// xfce4-panel e801d6e2, plugins/windowmenu/windowmenu.c and
// libxfce4panel/xfce-arrow-button.c (blinking). The XfceArrowButton is a
// relief-none GtkToggleButton; its arrow is a glyph, as in launcher.view.ts.
import { GtkToggleButton, GtkImage, GtkLabel, GtkMenu, GtkMenuItem, GtkImageMenuItem, GtkSeparator, type MenuAnchor } from '../../../../vgtk/index.ts';
import { WindowMenuButtonStyle, DEFAULT_MAX_WIDTH_CHARS, type WindowMenuItem, type WindowMenuState } from './windowmenu.ts';

// xfce-arrow-button.c MAX_BLINKING_COUNT and the 500 ms timeout
const MAX_BLINKING_COUNT = 16;
const BLINK_INTERVAL = 500;

export interface WindowMenuViewOptions {
	mode: number;
	size: number;
	nrows: number;
	iconSize: number;
	widgetAnchor: MenuAnchor;
	menuAnchor: MenuAnchor;
	// xfce_panel_plugin_block_autohide
	blockAutohide(block: boolean): void;
}

function escapeMarkup(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;').replace(/"/g, '&quot;');
}

export class WindowMenuView extends GtkToggleButton {
	private state: WindowMenuState;
	private menu?: GtkMenu;
	private atPointer?: { clientX: number; clientY: number };
	private blinkTimer: ReturnType<typeof setInterval> | undefined;
	private blinkCounter = 0;
	private blinkingRequested = false;
	// modifiers of the key that activated a menu item
	private keyModifiers = { shift: false, ctrl: false };

	constructor(state: WindowMenuState, private readonly options: WindowMenuViewOptions, private readonly send: (event: string, value?: string | number) => void) {
		super({ visible: true, relief: 'none', name: 'windowmenu-button' });
		this.addCssClass('panel-arrow-button');
		this.state = state;
		this.buildChild();
		this.setBlinking(state.blinking);
		this.connect('toggled', () => this.menuToggled());
	}

	// window_menu_plugin_set_property PROP_STYLE and
	// window_menu_plugin_screen_position_changed (arrow only for ARROW)
	private buildChild(): void {
		for (const child of this.getChildren()) child.destroy();
		const style = this.state.style;
		if (style === WindowMenuButtonStyle.Icon) {
			this.add(new GtkImage({ visible: true, src: this.state.icon, 'icon-name': this.state.iconName, 'pixel-size': this.options.iconSize, 'tooltip-text': this.state.tooltip }));
		} else if (style === WindowMenuButtonStyle.Text) {
			// window_menu_plugin_mode_changed: rotated in vertical mode,
			// ellipsized at the end in deskbar mode
			this.add(new GtkLabel({ visible: true, label: 'Windows', angle: this.options.mode === 1 ? 270 : 0, ellipsize: this.options.mode === 2 ? 'end' : 'none' }));
		} else {
			// xfce_panel_plugin_arrow_type: the arrow points where the menu opens
			const a = this.options.widgetAnchor;
			this.add(new GtkLabel({ visible: true, label: a.startsWith('north') ? '\u25b4' : a.startsWith('south') ? '\u25be' : a.includes('east') ? '\u25b8' : '\u25c2' }));
		}
		// window_menu_plugin_size_changed: the icon style squares the plugin
		if (style === WindowMenuButtonStyle.Icon) {
			const size = Math.trunc(this.options.size / this.options.nrows);
			this.setSizeRequest(size, size);
		} else this.setSizeRequest(-1, -1);
	}

	update(state: WindowMenuState): void {
		const rebuild = state.style !== this.state.style || state.icon !== this.state.icon || state.iconName !== this.state.iconName || state.tooltip !== this.state.tooltip;
		this.state = state;
		if (rebuild) this.buildChild();
		this.setBlinking(state.blinking);
	}

	// xfce_arrow_button_set_blinking: the counter starts it, ending at 0
	// stops it; a finished timeout leaves suggested-action and relief normal
	private setBlinking(blinking: boolean): void {
		if (blinking === this.blinkingRequested) return;
		this.blinkingRequested = blinking;
		if (blinking) {
			if (this.blinkTimer !== undefined || this.element.classList.contains('suggested-action')) return;
			this.options.blockAutohide(true);
			this.setProperty('relief', 'normal');
			this.blinkCounter = 0;
			this.blinkTimeout();
			this.blinkTimer = setInterval(() => {
				if (!this.blinkTimeout()) this.blinkDestroyed();
			}, BLINK_INTERVAL);
			return;
		}
		if (this.blinkTimer !== undefined) this.blinkDestroyed();
		this.removeCssClass('suggested-action');
		this.setProperty('relief', 'none');
	}

	// xfce_arrow_button_blinking_timeout
	private blinkTimeout(): boolean {
		if (this.element.classList.contains('suggested-action')) this.removeCssClass('suggested-action');
		else this.addCssClass('suggested-action');
		return this.blinkCounter++ < MAX_BLINKING_COUNT;
	}

	// xfce_arrow_button_blinking_timeout_destroyed releases the autohide lock
	private blinkDestroyed(): void {
		clearInterval(this.blinkTimer);
		this.blinkTimer = undefined;
		this.blinkCounter = 0;
		this.options.blockAutohide(false);
	}

	// window_menu_plugin_remote_event "popup": no second menu while one is
	// shown; at the pointer without the button, else by activating it
	remotePopup(pointer?: { clientX: number; clientY: number }): void {
		if (this.getActive() || this.menu?.getProperty<boolean>('visible')) return;
		if (pointer) {
			this.atPointer = pointer;
			this.popup(undefined);
		} else this.setActive(true);
	}

	// window_menu_plugin_menu
	private menuToggled(): void {
		if (!this.getActive()) return;
		this.popup(this);
	}

	private popup(button: GtkToggleButton | undefined): void {
		this.menu?.destroy();
		const menu = this.menuNew(this.state.items);
		this.menu = menu;
		// window_menu_plugin_menu_deactivate, destroyed later so the item
		// activate runs first
		menu.connect('deactivate', () => {
			if (button) {
				this.setActive(false);
				this.options.blockAutohide(false);
			}
			queueMicrotask(() => { if (this.menu === menu) this.menu = undefined; menu.destroy(); });
		});
		// a popup command at the pointer does not block panel autohide
		if (!button) {
			menu.popupAtPointer(this.atPointer ?? { clientX: 0, clientY: 0 });
			this.atPointer = undefined;
			return;
		}
		this.options.blockAutohide(true);
		menu.popupAtWidget(this, this.options.widgetAnchor, this.options.menuAnchor);
	}

	// window_menu_plugin_menu_new, from the worker's item list
	private menuNew(items: WindowMenuItem[]): GtkMenu {
		const menu = new GtkMenu();
		// window_menu_plugin_menu_key_press_event: Shift turns the fake
		// button 1 into 2, Control into 3
		menu.element.addEventListener('keydown', (event) => {
			this.keyModifiers = { shift: event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey, ctrl: event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey };
		}, { capture: true });
		menu.element.addEventListener('pointerdown', () => { this.keyModifiers = { shift: false, ctrl: false }; }, { capture: true });
		for (const item of items) {
			if (item.kind === 'separator') { menu.append(new GtkSeparator({ visible: true })); continue; }
			if (item.kind === 'workspace') {
				const mi = new GtkMenuItem({ visible: true, label: item.label });
				const label = mi.getChild() as GtkLabel | undefined;
				label?.setProperty('xalign', 0.5);
				label?.setProperty('ellipsize', 'middle');
				label?.setProperty('max-width-chars', DEFAULT_MAX_WIDTH_CHARS);
				label?.setMarkup(item.bold ? '<b>' + escapeMarkup(item.label) + '</b>' : '<i>' + escapeMarkup(item.label) + '</i>');
				mi.connect('activate', () => this.send('workspace', item.workspace));
				menu.append(mi);
				continue;
			}
			if (item.kind === 'item') {
				const mi = new GtkImageMenuItem({ visible: true, label: item.label, src: item.icon, sensitive: item.sensitive });
				if (item.action) mi.connect('activate', () => this.send(item.action!));
				menu.append(mi);
				continue;
			}
			const mi = new GtkImageMenuItem({ visible: true, label: item.label, src: item.icon, 'tooltip-text': item.tooltip, 'pixel-size': 16 });
			mi.getImage()?.element.style.setProperty('opacity', String(item.lucency / 100));
			const label = mi.getChild() as GtkLabel | undefined;
			label?.setProperty('ellipsize', 'middle');
			label?.setProperty('max-width-chars', DEFAULT_MAX_WIDTH_CHARS);
			const text = escapeMarkup(item.label);
			if (item.bold && item.italic) label?.setMarkup('<b><i>' + text + '</i></b>');
			else if (item.bold) label?.setMarkup('<b>' + text + '</b>');
			// a primary click and Return or space reach activate; the
			// middle button only sends button-release-event
			mi.connect('activate', () => {
				const button = this.keyModifiers.shift ? 2 : this.keyModifiers.ctrl ? 3 : 1;
				this.keyModifiers = { shift: false, ctrl: false };
				this.send('window', JSON.stringify([item.window, button]));
			});
			mi.connect('button-release-event', (_, event: PointerEvent) => {
				if (event.button !== 1) return false;
				this.send('window', JSON.stringify([item.window, 2]));
				menu.popdown();
				return true;
			});
			menu.append(mi);
		}
		return menu;
	}

	override destroy(): void {
		this.menu?.popdown();
		this.menu?.destroy();
		if (this.blinkTimer !== undefined) this.blinkDestroyed();
		super.destroy();
	}
}
