// Cloneable worker/view contract for xfdesktop. No GObject, URLs leases or DOM
// objects cross the worker boundary.
import type { MonitorInfo } from '../../vgtk/display.ts';
import type { BackdropFrame } from './backdrop/runtime.ts';
import type { GridParams } from './icon-view.ts';
import type { LabelColors, IconCellStyle } from './icon-label-geometry.ts';

export interface DesktopIcon {
	id: string;
	path: string;
	label: string;
	url: string;
	tooltip: string;
	opacity: number;
	kind: 'regular' | 'special' | 'window';
	directory: boolean;
	executable: boolean;
	row: number;
	col: number;
	x: number;
	y: number;
}
export interface MenuItem {
	kind: 'item' | 'separator' | 'submenu';
	label?: string;
	action?: string;
	url?: string;
	windowIconSaturation?: number;
	sensitive?: boolean;
	bold?: boolean;
	italic?: boolean;
	center?: boolean;
	children?: MenuItem[];
}
export interface DesktopFrame {
	monitor: MonitorInfo;
	grid: GridParams | null;
	icons: DesktopIcon[];
	iconSize: number;
	iconStyle: number;
	fontSize: number | null;
	labelColors?: LabelColors;
	cellStyle?: IconCellStyle;
	singleClick: boolean;
	underlineHover: boolean;
	showTooltips: boolean;
	showDelete: boolean;
	canCycle: boolean;
	revision: number;
}
export interface MenuCache {
	showApplications?: boolean;
	root: MenuItem[];
	applications: MenuItem[];
	windows: MenuItem[];
	icons: Record<string, string>;
}
export interface DesktopBackdrop {
	monitorId: string;
	token: number;
	frame: BackdropFrame;
}
export interface ActionIntent {
	action: string;
	ids: string[];
	monitorId: string;
	row?: number;
	col?: number;
	time: number;
	value?: string;
}
export interface DropIntent {
	ids: string[];
	uris: string[];
	targetId?: string;
	monitorId: string;
	row: number;
	col: number;
	action: 'move' | 'copy' | 'link';
	time: number;
}
