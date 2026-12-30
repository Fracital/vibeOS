// xfdesktop src/xfce-desktop.c, 37729c47 with
// wasm/xfce/patches/xfdesktop-37729c47-broadway.patch.
// Copyright (c) 2004-2007,2024 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// View half of XfceDesktop: the toplevel's placement, drawing fallback and
// the events GtkWindow receives. The worker half (xfce-desktop.ts) owns the
// state; this side reports crossing, focus, keys and buttons back.
import type { DesktopPlaceMessage, DesktopWindowMessage } from './xfce-desktop.ts';
import { GDK_CONTROL_MASK, GDK_SHIFT_MASK, type XfceDesktopEvent } from './xfce-desktop-handle.ts';
import type { DesktopBackdrop } from './messages.ts';
import { clearBackdropSurface, paintBackdropSurface } from './backdrop/view.ts';
import { bootMark } from '../../vgtk/platform/bootTrace.ts';

// GdkModifierType Mod1 (Alt) and Super, as gtk-accel.ts uses them.
const GDK_MOD1_MASK = 1 << 3;
const GDK_SUPER_MASK = 1 << 26;

/** gdk_keyval_name for a DOM key, for the keys accelerators use. */
export function gdkKeyvalName(event: Pick<KeyboardEvent, 'key' | 'code' | 'location'>): string | null {
	const named: Record<string, string> = {
		' ': 'space', Enter: 'Return', Escape: 'Escape', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End',
		ContextMenu: 'Menu', BrowserRefresh: 'Reload', Tab: 'Tab', Backspace: 'BackSpace',
		ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', PageUp: 'Page_Up', PageDown: 'Page_Down',
	};
	// The numeric keypad reports its own keysyms.
	if (event.location === 3) {
		const keypad: Record<string, string> = { Enter: 'KP_Enter', Delete: 'KP_Delete', ' ': 'KP_Space' };
		if (keypad[event.key]) return keypad[event.key];
	}
	if (named[event.key]) return named[event.key];
	if (/^F([1-9]|1[0-9]|2[0-4])$/.test(event.key)) return event.key;
	if ([...event.key].length === 1) return event.key.toLowerCase();
	return null;
}

export function gdkModifierState(event: Pick<MouseEvent, 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>): number {
	return (event.shiftKey ? GDK_SHIFT_MASK : 0) | (event.ctrlKey ? GDK_CONTROL_MASK : 0)
		| (event.altKey ? GDK_MOD1_MASK : 0) | (event.metaKey ? GDK_SUPER_MASK : 0);
}

export type DesktopViewSend = (type: string, payload: unknown) => void;

/**
 * xfdesktop-application.c xfce_desktop_button_press_event's return value:
 * TRUE for the presses that pop up the root menu (button 3, Shift+button 1)
 * or the window list (button 2). GTK stops propagating a handled press.
 */
export function xfceDesktopButtonPressHandled(event: Pick<XfceDesktopEvent, 'type' | 'button' | 'state'>): boolean {
	if (event.type !== 'button-press') return false;
	const button = event.button ?? 0;
	const state = event.state ?? 0;
	return button === 3 || (button === 1 && (state & GDK_SHIFT_MASK) !== 0) || button === 2
		|| (button === 1 && (state & GDK_SHIFT_MASK) !== 0 && (state & GDK_CONTROL_MASK) !== 0);
}

export interface XfceDesktopWindowViewOptions {
	/**
	 * Report button presses to the worker's button-press-event handlers.
	 * Off while the icon view widget still pops its menus itself, so a
	 * press does not open two menus.
	 */
	forwardButtons?: boolean;
}

export class XfceDesktopWindowView {
	private readonly abort = new AbortController();
	private title = '';
	private hasFocus = false;
	private lastPointer?: { clientX: number; clientY: number };

	/**
	 * Client coordinates for a popup at desktop-relative (x, y); (-1, -1)
	 * means the current pointer, as gtk_menu_popup with no position does.
	 */
	// xfce_gtk_menu_popup_until_mapped pops at the pointer. The event x and
	// y can be relative to a child GdkWindow (a press the icon view
	// propagated), so they only place the menu when no pointer was seen.
	popupPoint(x: number, y: number): { clientX: number; clientY: number } {
		if (this.lastPointer) return this.lastPointer;
		const rect = this.element.getBoundingClientRect();
		if (x >= 0 && y >= 0) return { clientX: rect.left + x, clientY: rect.top + y };
		return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
	}

	constructor(readonly element: HTMLElement, readonly id: string, private readonly send: DesktopViewSend, readonly options: XfceDesktopWindowViewOptions = {}) {
		const on = <K extends keyof HTMLElementEventMap>(name: K, callback: (event: HTMLElementEventMap[K]) => void) => {
			element.addEventListener(name, callback, { signal: this.abort.signal });
		};
		// The pointer position menus popped without an event open at.
		on('pointermove', event => { this.lastPointer = { clientX: event.clientX, clientY: event.clientY }; });
		// A press without a move before it (touch, a synthetic click) still
		// sets the pointer its menu opens at.
		element.addEventListener('pointerdown', event => { this.lastPointer = { clientX: event.clientX, clientY: event.clientY }; }, { signal: this.abort.signal, capture: true });
		on('pointerenter', () => this.enterLeaveEvent(true));
		on('pointerleave', () => this.enterLeaveEvent(false));
		on('focusin', () => this.focusInOutEvent(true));
		on('focusout', event => {
			if (!element.contains(event.relatedTarget as Node | null)) this.focusInOutEvent(false);
		});
		// The icon view is the focus widget and handles its keys first; what
		// it leaves goes to the toplevel's accel groups in the worker.
		on('keydown', event => {
			if (event.defaultPrevented) return;
			const key = gdkKeyvalName(event);
			if (key === null) return;
			const message: XfceDesktopEvent = { type: 'key-press', key, state: gdkModifierState(event), time: Math.trunc(event.timeStamp) };
			this.send('desktop-event', { id: this.id, event: message });
		});
		// mousedown carries the click count GDK turns into 2BUTTON_PRESS.
		// The desktop pops its own menus (xfce_desktop_button_press_event).
		on('contextmenu', event => event.preventDefault());
		on('mousedown', event => this.buttonEvent(event, 'button-press'));
		on('mouseup', event => this.buttonEvent(event, 'button-release'));
		bootMark('xfdesktop:view-button-handler');
	}

	// GtkWindow property setters from xfce_desktop_constructed.
	configure(window: DesktopWindowMessage): void {
		this.title = window.title;
		this.element.setAttribute('aria-label', this.title);
		this.element.setAttribute('role', 'application');
		if (window.canFocus && this.element.tabIndex < 0) this.element.tabIndex = -1;
	}

	// xfce_desktop_place_on_monitor: set_size_request and gtk_window_move.
	// The mount's desktop layer keeps the window lowered (gdk_window_lower).
	place(place: DesktopPlaceMessage): void {
		Object.assign(this.element.style, { width: place.width + 'px', height: place.height + 'px' });
		if (place.move) Object.assign(this.element.style, { left: place.x + 'px', top: place.y + 'px' });
	}

	// xfce-desktop.c xfce_desktop_draw, when bmedia is NULL or has no
	// surface: paint opaque black.
	drawWithoutMedia(): void {
		delete this.element.dataset.backdropRaster;
		clearBackdropSurface(this.element);
		Object.assign(this.element.style, { backgroundImage: 'none', backgroundColor: 'rgb(0, 0, 0)' });
		this.signalWallpaperReady();
	}

	// xfce-desktop.c xfce_desktop_draw with media: draw_backdrop_media
	// (backdrop/view.ts) paints the surface region.
	draw(backdrop: DesktopBackdrop): void {
		paintBackdropSurface(this.element, backdrop.surface, backdrop.region);
		this.signalWallpaperReady();
	}

	// Non-cancelled backdrop load error: unblock boot splash so a missing or
	// corrupt custom wallpaper cannot stall startup.
	backdropFailed(): void {
		this.signalWallpaperReady();
	}

	private signalWallpaperReady(): void {
		const root = this.element.ownerDocument?.documentElement;
		if (!root || root.dataset.vibeosWallpaperReady === '1') return;
		root.dataset.vibeosWallpaperReady = '1';
		const win = this.element.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
		if (win && typeof CustomEvent === 'function') {
			win.dispatchEvent(new CustomEvent('vibeos:wallpaper-ready'));
		}
	}

	// xfce-desktop.c xfce_desktop_enter_leave_event, the view half: the
	// crossing goes to the worker, which owns has_pointer and active.
	private enterLeaveEvent(enter: boolean): void {
		this.send('desktop-crossing', { id: this.id, enter });
	}

	// xfce-desktop.c xfce_desktop_focus_in_out_event, the view half.
	private focusInOutEvent(focusIn: boolean): void {
		if (this.hasFocus === focusIn) return;
		this.hasFocus = focusIn;
		this.send('desktop-focus', { id: this.id, focus: focusIn });
	}

	// xfce-desktop.c xfce_desktop_style_updated, the view half: the theme
	// changed under this window.
	styleUpdated(): void {
		this.send('desktop-style-updated', this.id);
	}

	private buttonEvent(event: MouseEvent, type: 'button-press' | 'button-release'): void {
		if (!this.options.forwardButtons) return;
		// The icon view gets its own presses first and propagates the ones it
		// leaves (XfdesktopIconViewDomOwner.propagateButtonPress).
		if (event.target instanceof Element && event.target.closest('.xfdesktop-icon-view')) return;
		const rect = this.element.getBoundingClientRect();
		const message: XfceDesktopEvent = {
			type: type === 'button-press' && event.detail === 2 ? '2button-press' : type === 'button-press' && event.detail === 3 ? '3button-press' : type,
			// GDK numbers buttons from 1; DOM's middle is 1 and secondary is 2.
			button: event.button === 1 ? 2 : event.button === 2 ? 3 : event.button + 1,
			state: gdkModifierState(event), x: event.clientX - rect.left, y: event.clientY - rect.top, time: Math.trunc(event.timeStamp),
		};
		this.send('desktop-event', { id: this.id, event: message });
	}

	dispose(): void {
		this.abort.abort();
	}
}
