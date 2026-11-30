// Cloneable worker/view contract for xfdesktop. No GObject, URLs leases or DOM
// objects cross the worker boundary.
import type { MonitorInfo } from '../../vgtk/display.ts';
import type { CairoImageSurface } from './backdrop/xfdesktop-backdrop-media.ts';
import type { GdkRectangle } from './backdrop/xfdesktop-backdrop-manager.ts';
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
export type MenuIcon = { url: string; symbolic: boolean };
export function menuIconProperties(icon?: MenuIcon | string): { url?: string; symbolic?: boolean } {
	return typeof icon === 'string' || !icon ? { url: icon } : { url: icon.url, symbolic: icon.symbolic };
}
export interface MenuItem {
	kind: 'item' | 'separator' | 'submenu';
	label?: string;
	/** Original GTK mnemonic text, when label is already stripped. */
	mnemonic?: string;
	useUnderline?: boolean;
	toggle?: 'check' | 'radio';
	active?: boolean;
	action?: string;
	url?: string;
	symbolic?: boolean;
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
	icons: Record<string, MenuIcon>;
}
/** What xfce_desktop_draw paints: the media's surface and bg_surface_region (device pixels). */
export interface DesktopBackdrop {
	monitorId: string;
	surface: CairoImageSurface;
	region: GdkRectangle;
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
