// xfce4-panel e801d6e2, libxfce4panel/xfce-panel-plugin.c and
// panel/panel-window.c. Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. Where xfce_panel_plugin_popup_window puts the clock's
// calendar window: the screen position from the snap position, the arrow
// type from that, and the window origin next to the plugin.
import { SnapPosition } from '../../panel-window.ts';

export type ArrowType = 'up' | 'down' | 'left' | 'right' | 'none';
export interface Rect { x: number; y: number; width: number; height: number }

// what the panel window gives the clock for its popup window
export interface ClockPopupHost {
	mount(element: HTMLElement): () => void;
	monitor(): Rect | undefined;
	snapPosition(): SnapPosition;
	horizontal(): boolean;
	// xfce_panel_plugin_block_autohide
	blockAutohide(block: boolean): void;
}

// panel_window_plugin_set_screen_position and xfce_panel_plugin_arrow_type
export function arrowType(snap: SnapPosition, horizontal: boolean, origin: { x: number; y: number }, monitor: Rect | undefined): ArrowType {
	type Edge = 'top' | 'bottom' | 'left' | 'right' | 'floating-h' | 'floating-v';
	let edge: Edge;
	switch (snap) {
		case SnapPosition.None: edge = horizontal ? 'floating-h' : 'floating-v'; break;
		case SnapPosition.NW: edge = horizontal ? 'top' : 'left'; break;
		case SnapPosition.NE: edge = horizontal ? 'top' : 'right'; break;
		case SnapPosition.SW: edge = horizontal ? 'bottom' : 'left'; break;
		case SnapPosition.SE: edge = horizontal ? 'bottom' : 'right'; break;
		case SnapPosition.W: case SnapPosition.WC: edge = horizontal ? 'floating-h' : 'left'; break;
		case SnapPosition.E: case SnapPosition.EC: edge = horizontal ? 'floating-h' : 'right'; break;
		case SnapPosition.S: case SnapPosition.SC: edge = horizontal ? 'bottom' : 'floating-v'; break;
		default: edge = horizontal ? 'top' : 'floating-v'; break;
	}
	if (edge === 'top') return 'down';
	if (edge === 'bottom') return 'up';
	if (edge === 'left') return 'right';
	if (edge === 'right') return 'left';
	if (!monitor) return 'none';
	if (edge === 'floating-h') return origin.y < monitor.y + Math.trunc(monitor.height / 2) ? 'down' : 'up';
	return origin.x < monitor.x + Math.trunc(monitor.width / 2) ? 'right' : 'left';
}

// xfce_panel_plugin_position_widget
export function positionWidget(arrow: ArrowType, alloc: Rect, requisition: { width: number; height: number }, monitor: Rect | undefined): { x: number; y: number } {
	let x = alloc.x, y = alloc.y;
	switch (arrow) {
		case 'up': y -= requisition.height; break;
		case 'down': y += alloc.height; break;
		case 'left': x -= requisition.width; break;
		default: x += alloc.width; break;
	}
	if (monitor) {
		// keep the menu inside the screen
		if (x > monitor.x + monitor.width - requisition.width) x = monitor.x + monitor.width - requisition.width;
		if (x < monitor.x) x = monitor.x;
		if (y > monitor.y + monitor.height - requisition.height) y = monitor.y + monitor.height - requisition.height;
		if (y < monitor.y) y = monitor.y;
	}
	return { x, y };
}
