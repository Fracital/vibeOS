// xfce4-panel e801d6e2, panel/panel-window.c.
// Copyright (C) 2009-2010 Nick Schermer <nick@xfce.org>; GPL-2.0-or-later.
// Autohide enums, delays and the cubic ease-out. The autohide state machine
// itself (panel_window_autohide_*) lives in PanelWindow, panel-window.ts,
// because it shares the window's fields like the C struct does.

export enum AutohideBehavior {
	Never = 0, Intelligently, Always,
}

export enum AutohideState {
	// visible
	Visible,
	// visible, but hide timeout is running
	Popdown,
	// same as popdown, but timeout is 4x longer
	PopdownSlow,
	// invisible
	Hidden,
	// invisible, but show timeout is running
	Popup,
}

export const defaultPopupDelay = 225;
export const defaultPopdownDelay = 350;
export const minAutohideSize = 1;
export const defaultAutohideSize = 3;
export const defaultPopdownSpeed = 25;

// G_MAXINT, the "no progress yet" value of popdown_progress
export const gMaxint = 0x7fffffff;

// panel_window_cubic_ease_out: Robert Penner's cubic ease out in guint
// arithmetic, so p = 0 wraps to (2^32 - 1)^3 + 1 = 0 modulo 2^32
export function cubicEaseOut(p: number): number {
	const f = (p - 1) >>> 0;
	return (Math.imul(Math.imul(f, f), f) + 1) >>> 0;
}
