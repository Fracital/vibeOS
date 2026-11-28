// xfce4-panel e801d6e2, libxfce4panel/xfce-arrow-button.c.
// Copyright (C) 2006-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. DOM-free part of XfceArrowButton: arrow geometry from
// draw, get_preferred_width/height and size_allocate, and the blinking
// state machine. The vgtk widget is in xfce-arrow-button.view.ts.
import { GtkArrowType } from './libxfce4panel-enums.ts';

export const ARROW_WIDTH = 8;
export const MAX_BLINKING_COUNT = 16;
// gtk/gtkstylecontext.h GTK_STYLE_CLASS_SUGGESTED_ACTION
export const STYLE_CLASS_SUGGESTED_ACTION = 'suggested-action';

export interface Border { top: number; right: number; bottom: number; left: number }
export interface Size { width: number; height: number }
export interface Allocation { x: number; y: number; width: number; height: number }

// the arrow rectangle and gtk_render_arrow angle of xfce_arrow_button_draw,
// relative to the button allocation; undefined when nothing is drawn
export function arrowButtonArrow(arrowType: GtkArrowType, alloc: Size, padding: Border, border: Border, childVisible: boolean): { x: number; y: number; width: number; angle: number } | undefined {
	if (arrowType === GtkArrowType.None) return undefined;
	let x: number, y: number, width: number;
	if (childVisible) {
		if (arrowType === GtkArrowType.Up || arrowType === GtkArrowType.Down) {
			width = ARROW_WIDTH;
			x = padding.left + border.left;
			y = (alloc.height - width) / 2.0;
		} else {
			width = ARROW_WIDTH;
			x = (alloc.width - width) / 2.0;
			y = padding.top + border.top;
		}
	} else {
		width = Math.min(alloc.height - padding.top - padding.bottom - border.top - border.bottom,
			alloc.width - padding.left - padding.right - border.left - border.right);
		width = Math.min(Math.max(width, 0.0), ARROW_WIDTH);

		x = (alloc.width - width) / 2.0;
		y = (alloc.height - width) / 2.0;
	}

	let angle: number;
	switch (arrowType) {
		case GtkArrowType.Down: angle = Math.PI; break;
		case GtkArrowType.Left: angle = Math.PI / 2.0 + Math.PI; break;
		case GtkArrowType.Right: angle = Math.PI / 2.0; break;
		default: angle = 0.0; break;
	}
	if (width > 0) return { x, y, width, angle };
	return undefined;
}

// xfce_arrow_button_get_preferred_width; child is the GtkToggleButton
// requisition of the visible child, or undefined without one
export function arrowButtonPreferredWidth(arrowType: GtkArrowType, child: { minimum: number; natural: number } | undefined, padding: Border, border: Border): { minimum: number; natural: number } {
	let minimum = 0, natural = 0;
	if (child) {
		// use gtk for the widget size
		minimum = child.minimum;
		natural = child.natural;

		// reserve space for the arrow
		if (arrowType === GtkArrowType.Up || arrowType === GtkArrowType.Down) natural += ARROW_WIDTH;
	} else if (arrowType !== GtkArrowType.None) {
		// style thickness
		minimum = natural = ARROW_WIDTH + padding.left + padding.right + border.left + border.right;
	}
	return { minimum, natural };
}

// xfce_arrow_button_get_preferred_height
export function arrowButtonPreferredHeight(arrowType: GtkArrowType, child: { minimum: number; natural: number } | undefined, padding: Border, border: Border): { minimum: number; natural: number } {
	let minimum = 0, natural = 0;
	if (child) {
		// use gtk for the widget size
		minimum = child.minimum;
		natural = child.natural;

		// reserve space for the arrow
		if (arrowType === GtkArrowType.Left || arrowType === GtkArrowType.Right) natural += ARROW_WIDTH;
	} else if (arrowType !== GtkArrowType.None) {
		// style thickness
		minimum = natural = ARROW_WIDTH + padding.top + padding.bottom + border.top + border.bottom;
	}
	return { minimum, natural };
}

// xfce_arrow_button_size_allocate: the child allocation after GtkButton
// allocated it, moved to make space for the arrow
export function arrowButtonChildAllocation(arrowType: GtkArrowType, child: Allocation): Allocation {
	if (arrowType === GtkArrowType.None) return child;
	const result = { ...child };

	// update the allocation to make space for the arrow
	switch (arrowType) {
		case GtkArrowType.Left:
		case GtkArrowType.Right:
			result.height -= ARROW_WIDTH;
			result.y += ARROW_WIDTH;
			break;
		default:
			result.width -= ARROW_WIDTH;
			result.x += ARROW_WIDTH;
			break;
	}
	return result;
}

// What the blinking code needs from the GtkButton and its ancestor plugin
// (gtk_widget_get_ancestor (button, XFCE_TYPE_PANEL_PLUGIN)).
export interface ArrowButtonBlinkHost {
	hasClass(name: string): boolean;
	addClass(name: string): void;
	removeClass(name: string): void;
	getRelief(): string;
	setRelief(relief: string): void;
	plugin?: { blockAutohide(blocked: boolean): void };
}

// XfceArrowButtonPrivate blinking fields with the timeout functions.
// gdk_threads_add_timeout_full (G_PRIORITY_DEFAULT_IDLE, 500, ...) becomes
// setInterval; removing the source runs the destroy notify, as in GLib.
export class ArrowButtonBlink {
	private timeoutId: ReturnType<typeof setInterval> | undefined;
	private counter = 0;
	// button style overridden when blinking
	private style = 'normal';

	constructor(private readonly host: ArrowButtonBlinkHost) {}

	// xfce_arrow_button_blinking_timeout
	private timeout(): boolean {
		if (this.host.hasClass(STYLE_CLASS_SUGGESTED_ACTION)) this.host.removeClass(STYLE_CLASS_SUGGESTED_ACTION);
		else this.host.addClass(STYLE_CLASS_SUGGESTED_ACTION);

		return this.counter++ < MAX_BLINKING_COUNT;
	}

	// xfce_arrow_button_blinking_timeout_destroyed
	private timeoutDestroyed(): void {
		this.timeoutId = undefined;
		this.counter = 0;

		// release our lock
		this.host.plugin?.blockAutohide(false);
	}

	private removeSource(): void {
		if (this.timeoutId === undefined) return;
		clearInterval(this.timeoutId);
		this.timeoutDestroyed();
	}

	// xfce_arrow_button_get_blinking
	getBlinking(): boolean {
		return this.timeoutId !== undefined || this.host.hasClass(STYLE_CLASS_SUGGESTED_ACTION);
	}

	// xfce_arrow_button_set_blinking
	setBlinking(blinking: boolean): void {
		if (blinking) {
			if (!this.getBlinking()) {
				// raise the panel if needed, or keep it raised
				this.host.plugin?.blockAutohide(true);

				// override button style so blinking is visible
				this.style = this.host.getRelief();
				this.host.setRelief('normal');

				// start blinking timeout
				this.timeoutId = setInterval(() => {
					if (!this.timeout()) this.removeSource();
				}, 500);
				this.timeout();
			}
		} else {
			// stop the blinking timeout
			this.removeSource();

			// remove css class
			if (this.host.hasClass(STYLE_CLASS_SUGGESTED_ACTION)) this.host.removeClass(STYLE_CLASS_SUGGESTED_ACTION);

			// restore button style
			this.host.setRelief(this.style);
		}
	}

	// xfce_arrow_button_dispose: g_clear_handle_id (&blinking_timeout_id, g_source_remove)
	dispose(): void {
		this.removeSource();
	}
}
