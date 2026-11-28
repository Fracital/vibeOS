// xfce4-panel e801d6e2, libxfce4panel/libxfce4panel-enums.h.
// Copyright (C) 2006-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. Enum values keep the C ordinals: the panel stores them
// in xfconf and passes them through the provider interface as integers.

export enum XfcePanelPluginMode {
	Horizontal,
	Vertical,
	Deskbar,
}

export enum XfceScreenPosition {
	None,

	// top
	NwH,
	N,
	NeH,

	// left
	NwV,
	W,
	SwV,

	// right
	NeV,
	E,
	SeV,

	// bottom
	SwH,
	S,
	SeH,

	// floating
	FloatingH,
	FloatingV,
}

// gtk/gtkenums.h GtkArrowType, used by xfce_panel_plugin_arrow_type and
// XfceArrowButton; vgtk has no arrow type enum of its own.
export enum GtkArrowType {
	Up,
	Down,
	Left,
	Right,
	None,
}

export type GtkOrientation = 'horizontal' | 'vertical';

export function xfceScreenPositionIsHorizontal(position: XfceScreenPosition): boolean {
	return position <= XfceScreenPosition.NeH
		|| (position >= XfceScreenPosition.SwH && position <= XfceScreenPosition.FloatingH);
}

export function xfceScreenPositionGetOrientation(position: XfceScreenPosition): GtkOrientation {
	return xfceScreenPositionIsHorizontal(position) ? 'horizontal' : 'vertical';
}

export function xfceScreenPositionIsFloating(position: XfceScreenPosition): boolean {
	return position >= XfceScreenPosition.FloatingH || position === XfceScreenPosition.None;
}

export function xfceScreenPositionIsTop(position: XfceScreenPosition): boolean {
	return position >= XfceScreenPosition.NwH && position <= XfceScreenPosition.NeH;
}

export function xfceScreenPositionIsLeft(position: XfceScreenPosition): boolean {
	return position >= XfceScreenPosition.NwV && position <= XfceScreenPosition.SwV;
}

export function xfceScreenPositionIsRight(position: XfceScreenPosition): boolean {
	return position >= XfceScreenPosition.NeV && position <= XfceScreenPosition.SeV;
}

export function xfceScreenPositionIsBottom(position: XfceScreenPosition): boolean {
	return position >= XfceScreenPosition.SwH && position <= XfceScreenPosition.SeH;
}
