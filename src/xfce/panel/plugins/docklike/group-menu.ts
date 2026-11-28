// xfce4-docklike-plugin 0.5.1, src/GroupMenu.cpp, the worker half (the
// box children) and the geometry the view's popup window uses:
// xfce_panel_plugin_position_widget (libxfce4panel e801d6e2
// xfce-panel-plugin.c), updatePosition and getPointerDistance. The popup
// GtkWindow, its hover state and timers are DockGroupMenuView in
// docklike.view.ts. GPL-3.0-or-later.
import type { GroupMenuItem } from './group-menu-item.ts';

export interface Rect { x: number; y: number; width: number; height: number }

// libxfce4panel-enums.h XfceScreenPosition
export enum ScreenPosition {
	None, NwH, N, NeH, NwV, W, SwV, NeV, E, SeV, SwH, S, SeH, FloatingH, FloatingV,
}
export const screenPositionIsTop = (p: number) => p >= ScreenPosition.NwH && p <= ScreenPosition.NeH;
export const screenPositionIsLeft = (p: number) => p >= ScreenPosition.NwV && p <= ScreenPosition.SwV;
export const screenPositionIsRight = (p: number) => p >= ScreenPosition.NeV && p <= ScreenPosition.SeV;
export const screenPositionIsBottom = (p: number) => p >= ScreenPosition.SwH && p <= ScreenPosition.SeH;

// panel_window_plugin_set_screen_position (panel-window.c) from the panel's
// SnapPosition (panel-window.ts order) and orientation
export function screenPositionFromSnap(snap: number, horizontal: boolean): number {
	switch (snap) {
		case 0: return horizontal ? ScreenPosition.FloatingH : ScreenPosition.FloatingV;
		case 6: return horizontal ? ScreenPosition.NwH : ScreenPosition.NwV;
		case 2: return horizontal ? ScreenPosition.NeH : ScreenPosition.NeV;
		case 8: return horizontal ? ScreenPosition.SwH : ScreenPosition.SwV;
		case 4: return horizontal ? ScreenPosition.SeH : ScreenPosition.SeV;
		case 5: case 7: return horizontal ? ScreenPosition.FloatingH : ScreenPosition.W;
		case 1: case 3: return horizontal ? ScreenPosition.FloatingH : ScreenPosition.E;
		case 12: case 10: return horizontal ? ScreenPosition.S : ScreenPosition.FloatingV;
		default: return horizontal ? ScreenPosition.N : ScreenPosition.FloatingV;
	}
}

// the snap position of the panel's "position" property (p=<snap>;x=;y=)
export function panelScreenPosition(position: unknown, mode: number): number {
	const match = typeof position === 'string' ? /^p=\s*([+-]?\d+);x=\s*([+-]?\d+);y=\s*([+-]?\d+)/.exec(position) : null;
	const snap = match ? Math.min(Math.max(Number(match[1]), 0), 12) : 0;
	return screenPositionFromSnap(snap, mode === 0);
}

export class GroupMenu {
	// the GtkBox children: every item is gtk_box_pack_end'ed, so the first
	// child is drawn last (bottom, or right in the horizontal preview box)
	readonly items: GroupMenuItem[] = [];

	add(menuItem: GroupMenuItem): void {
		this.items.push(menuItem);
	}

	remove(menuItem: GroupMenuItem): void {
		const i = this.items.indexOf(menuItem);
		if (i >= 0) this.items.splice(i, 1);
	}

	// the items in the order the box draws them
	drawOrder(): GroupMenuItem[] {
		return [...this.items].reverse();
	}
}

// popup () and remove (): the window list needs at least this many windows
export function menuThreshold(noWindowsListIfSingle: boolean): number {
	return noWindowsListIfSingle ? 2 : 1;
}

// updateOrientation; mode 0 is XFCE_PANEL_PLUGIN_MODE_HORIZONTAL
export function menuOrientation(showPreviews: boolean, mode: number): 'horizontal' | 'vertical' {
	return showPreviews && mode === 0 ? 'horizontal' : 'vertical';
}

// xfce_panel_plugin_arrow_type: the floating case compares the plugin
// window's root origin with the monitor's center
export function arrowType(screenPosition: number, plugin: { x: number; y: number }, monitor: Rect): 'up' | 'down' | 'left' | 'right' {
	if (screenPositionIsTop(screenPosition)) return 'down';
	if (screenPositionIsBottom(screenPosition)) return 'up';
	if (screenPositionIsLeft(screenPosition)) return 'right';
	if (screenPositionIsRight(screenPosition)) return 'left';
	if (screenPosition === ScreenPosition.FloatingH)
		return plugin.y < monitor.y + Math.trunc(monitor.height / 2) ? 'down' : 'up';
	return plugin.x < monitor.x + Math.trunc(monitor.width / 2) ? 'right' : 'left';
}

// xfce_panel_plugin_position_widget for the button allocation in root
// coordinates and the popup's requisition
export function positionWidget(attach: Rect, requisition: { width: number; height: number }, arrow: 'up' | 'down' | 'left' | 'right', monitor: Rect): { x: number; y: number } {
	let x = attach.x, y = attach.y;
	switch (arrow) {
		case 'up': y -= requisition.height; break;
		case 'down': y += attach.height; break;
		case 'left': x -= requisition.width; break;
		default: x += attach.width; break;
	}
	// keep the menu inside the screen
	if (x > monitor.x + monitor.width - requisition.width) x = monitor.x + monitor.width - requisition.width;
	if (x < monitor.x) x = monitor.x;
	if (y > monitor.y + monitor.height - requisition.height) y = monitor.y + monitor.height - requisition.height;
	if (y < monitor.y) y = monitor.y;
	return { x, y };
}

// updatePosition: center on the button unless position_widget pushed the
// window against the monitor's far edge; only the near edge is clamped
export function updatePosition(wx: number, wy: number, window: { width: number; height: number }, button: { width: number; height: number }, mode: number, geometry: Rect): { x: number; y: number } {
	if (mode === 0) {
		if (wx !== geometry.x + geometry.width - window.width) {
			wx -= Math.trunc(window.width / 2) - Math.trunc(button.width / 2);
			wx = wx < geometry.x ? geometry.x : wx;
		}
	} else if (wy !== geometry.y + geometry.height - window.height) {
		wy -= Math.trunc(window.height / 2) - Math.trunc(button.height / 2);
		wy = wy < geometry.y ? geometry.y : wy;
	}
	return { x: wx, y: wy };
}

// getPointerDistance: the larger axis distance from the pointer to the window
export function pointerDistance(window: Rect, px: number, py: number): number {
	let dx = 0, dy = 0;

	if (px < window.x)
		dx = window.x - px;
	else if (px > window.x + window.width)
		dx = px - (window.x + window.width);

	if (py < window.y)
		dy = window.y - py;
	else if (py > window.y + window.height)
		dy = py - (window.y + window.height);

	return Math.max(dx, dy);
}
