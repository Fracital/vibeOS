// xfdesktop common/xfdesktop-common.c, 37729c47.
// Copyright (C) 2002 Jasper Huijsmans (huysmans@users.sourceforge.net)
// Copyright (C) 2003 Benedikt Meurer (benedikt.meurer@unix-ag.uni-siegen.de)
// Copyright (c) 2004-2007,2024 Brian Tarricone <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// Either side. The menu helpers build the MenuItem descriptions the view
// renders (messages.ts); the monitor and workspace helpers read the
// PlatformServices display, workspace groups and window list; the backdrop
// settings migration runs on the xfconf channel. XfwScreen is the
// PlatformServices bundle, as in xfdesktop-icon-view-manager.ts.
import type { DisplayInfo, MonitorInfo } from '../../../vgtk/display.ts';
import type { PlatformServices, Variant, WorkspaceGroupInfo, XfconfChannel } from '../../../vgtk/platform/index.ts';
import type { MenuIcon, MenuItem } from '../messages.ts';
import { GStrHashTable } from './ghash.ts';

export const XFDESKTOP_CHANNEL = 'xfce4-desktop';

// meson.build: -DBACKGROUNDS_DIR="/usr/share/backgrounds/xfce"
export const BACKGROUNDS_DIR = '/usr/share/backgrounds/xfce';

// xfdesktop-common.h XfceBackdropImageStyle
export const enum XfceBackdropImageStyle {
	Invalid = -1,
	None = 0,
	Centered,
	Tiled,
	Stretched,
	Scaled,
	Zoomed,
	SpanningScreens,
}

// __FILE__ of the wasm build (meson compiles from
// .parity/xfdesktop-wasm/build with sources under ../src/xfdesktop-37729c47).
export const XF_DEBUG_SOURCE_PREFIX = '../src/xfdesktop-37729c47/';

// musl strcmp: the difference of the first differing bytes.
function strcmp(a: string, b: string): number {
	const x = new TextEncoder().encode(a);
	const y = new TextEncoder().encode(b);
	let i = 0;
	while (i < x.length && i < y.length && x[i] === y[i]) i++;
	return (x[i] ?? 0) - (y[i] ?? 0);
}

// gtestutils.c g_strcmp0
export function gStrcmp0(str1: string | null, str2: string | null): number {
	if (str1 == null) return -(str1 !== str2 ? 1 : 0);
	if (str2 == null) return str1 !== str2 ? 1 : 0;
	return strcmp(str1, str2);
}

// xfdesktop-common.c xfdesktop_compare_paths. A GFile is its local path
// here; a file with no local path (g_file_get_path NULL) is null.
export function xfdesktopComparePaths(a: string | null, b: string | null): number {
	const pathA = a;
	const pathB = b;
	XF_DEBUG('xfdesktop_compare_paths', 115, 'a %s, b %s', pathA, pathB);
	return gStrcmp0(pathA, pathB);
}

// The image styles changed from versions prior to 4.11. Auto isn't an
// option anymore, and invalid values become the default of stretched.
// xfdesktop-common.c xfce_translate_image_styles
export function xfceTranslateImageStyles(input: number): number {
	let style = input;
	if (style <= 0 || style > XfceBackdropImageStyle.SpanningScreens) style = XfceBackdropImageStyle.Stretched;
	return style;
}

// removes every space and tab of the string, inner ones too
// xfdesktop-common.c xfdesktop_remove_whitspaces
export function xfdesktopRemoveWhitspaces(str: string | null): string | null {
	if (str == null) {
		console.error('xfdesktop_remove_whitspaces: assertion \'str\' failed');
		return null;
	}
	let dest = '';
	for (const ch of str) if (ch !== ' ' && ch !== '\t') dest += ch;
	return dest;
}

/**
 * A menu item as xfdesktop's helpers make it. `useMarkup` is
 * gtk_label_set_markup on the label, `useUnderline` is
 * gtk_menu_item_set_use_underline. The image is left out when GtkSettings
 * gtk-menu-images hides it.
 */
export interface XfdesktopMenuItem extends MenuItem {
	useMarkup?: boolean;
	useUnderline?: boolean;
}

/** The GtkSettings value create_menu_item reads. */
export interface GtkMenuSettings {
	gtkMenuImages: boolean;
}

// GTK 3.24 gtksettings.c: gtk-menu-images defaults to FALSE, and the wasm
// guest's /etc/xdg/gtk-3.0/settings.ini does not set it, so xfdesktop's
// menu item images are hidden there.
export const defaultMenuSettings: GtkMenuSettings = { gtkMenuImages: false };

// xfdesktop-common.c create_menu_item
function createMenuItem(name: string, image: MenuIcon | string | null, settings: GtkMenuSettings): XfdesktopMenuItem {
	let mi: XfdesktopMenuItem;
	if (image == null) {
		mi = { kind: 'item', label: name };
	} else {
		mi = { kind: 'item', label: name };
		// gtk_widget_show (image), then gtk_widget_set_visible (image, show_icons)
		const showIcons = settings.gtkMenuImages;
		if (showIcons) {
			if (typeof image === 'string') mi.url = image;
			else {
				mi.url = image.url;
				mi.symbolic = image.symbolic;
			}
		}
	}
	return mi;
}

// Adapted from garcon_gtk_menu_create_menu_item.
// xfdesktop-common.c xfdesktop_menu_create_menu_item_with_markup
export function xfdesktopMenuCreateMenuItemWithMarkup(name: string, image: MenuIcon | string | null, settings: GtkMenuSettings = defaultMenuSettings): XfdesktopMenuItem {
	const mi = createMenuItem(name, image, settings);
	mi.useMarkup = true;
	return mi;
}

// xfdesktop-common.c xfdesktop_menu_create_menu_item_with_mnemonic
export function xfdesktopMenuCreateMenuItemWithMnemonic(name: string, image: MenuIcon | string | null, settings: GtkMenuSettings = defaultMenuSettings): XfdesktopMenuItem {
	const mi = createMenuItem(name, image, settings);
	mi.useUnderline = true;
	return mi;
}

// xfdesktop-common.c xfdesktop_get_monitor_num
export function xfdesktopGetMonitorNum(display: Pick<DisplayInfo, 'monitors'>, monitor: MonitorInfo | string): number {
	const id = typeof monitor === 'string' ? monitor : monitor.id;
	const monitors = display.monitors();
	for (let i = 0; i < monitors.length; i++) {
		if (id === monitors[i].id) return i;
	}
	console.warn('unable to get the monitor number');
	return 0;
}

// gdkdisplay.c gdk_display_get_monitor_at_point: the monitor holding the
// point, else the nearest one.
export function gdkDisplayGetMonitorAtPoint(display: Pick<DisplayInfo, 'monitors'>, x: number, y: number): MonitorInfo | null {
	let nearest: MonitorInfo | null = null;
	let nearestDist = 2147483647;
	for (const monitor of display.monitors()) {
		let distX: number;
		let distY: number;
		if (x < monitor.x) distX = monitor.x - x;
		else if (monitor.x + monitor.width <= x) distX = x - (monitor.x + monitor.width) + 1;
		else distX = 0;
		if (y < monitor.y) distY = monitor.y - y;
		else if (monitor.y + monitor.height <= y) distY = y - (monitor.y + monitor.height) + 1;
		else distY = 0;
		const dist = distX + distY;
		if (dist < nearestDist) {
			nearestDist = dist;
			nearest = monitor;
		}
		if (nearestDist === 0) break;
	}
	return nearest;
}

// xfdesktop-common.c xfdesktop_get_current_monitor_num. The pointer
// position (gdk_device_get_position of the default seat's pointer) is the
// last one the view reported.
export function xfdesktopGetCurrentMonitorNum(display: Pick<DisplayInfo, 'monitors'>, pointer: { x: number; y: number }): number {
	const monitor = gdkDisplayGetMonitorAtPoint(display, pointer.x, pointer.y);
	if (!monitor) {
		console.error('xfdesktop_get_monitor_num: assertion \'GDK_IS_MONITOR (monitor)\' failed');
		return 0;
	}
	return xfdesktopGetMonitorNum(display, monitor);
}

/** A workspace group with the monitors xfw_workspace_group_get_monitors answers. */
export interface XfdesktopWorkspaceGroup extends WorkspaceGroupInfo {
	readonly monitors?: readonly string[];
}

type XfwScreen = Pick<PlatformServices, 'windows' | 'display'> & { workspaceGroups?: { listGroups(): readonly XfdesktopWorkspaceGroup[] } };

// xfw_workspace_manager_list_workspace_groups. Without the WM's groups the
// window list's workspaces are libxfce4windowing's one dummy group, which
// spans every monitor (xfw-workspace-group-dummy.c get_monitors).
function listWorkspaceGroups(screen: XfwScreen): readonly XfdesktopWorkspaceGroup[] {
	const groups = screen.workspaceGroups?.listGroups();
	if (groups) return groups;
	const workspaces = screen.windows.listWorkspaces();
	return [{
		id: 'dummy', workspaceIds: workspaces.map(workspace => workspace.id), activeWorkspace: screen.windows.getWorkspace(),
		canCreate: false, removableWorkspaceIds: [],
	}];
}

/** xfw_workspace_manager_list_workspaces: every group's workspaces in order. */
export function xfwWorkspaceManagerListWorkspaces(screen: XfwScreen): number[] {
	return listWorkspaceGroups(screen).flatMap(group => [...group.workspaceIds]);
}

// Gets the workspace number across all workspace groups, and also returns
// the total number of workspaces.
// xfdesktop-common.c xfdesktop_workspace_get_number_and_total
export function xfdesktopWorkspaceGetNumberAndTotal(screen: XfwScreen, workspace: number): { ok: boolean; workspaceNumber: number; totalWorkspaceCount: number } {
	const groups = listWorkspaceGroups(screen);
	const group = groups.find(item => item.workspaceIds.includes(workspace)) ?? null;
	let workspaceNumber = -1;
	let totalWorkspaceCount = 0;
	for (const g of groups) {
		if (g === group) workspaceNumber = totalWorkspaceCount + g.workspaceIds.indexOf(workspace);
		totalWorkspaceCount += g.workspaceIds.length;
	}
	return { ok: workspaceNumber >= 0, workspaceNumber, totalWorkspaceCount };
}

/** The widget tree xfdesktop_find_toplevel walks. */
export interface XfdesktopToplevelWidget<W> {
	parent?: W | null;
}

export interface XfdesktopToplevelTypes<W> {
	isMenu(widget: W): boolean;
	isWindow(widget: W): boolean;
	/** gtk_menu_get_attach_widget */
	getAttachWidget(menu: W): W | null;
}

// xfdesktop-common.c xfdesktop_find_toplevel
export function xfdesktopFindToplevel<W extends XfdesktopToplevelWidget<W>>(widget: W | null, types: XfdesktopToplevelTypes<W>): W | null {
	let toplevel: W | null = null;
	let cur: W | null = widget;
	while (cur != null && toplevel == null) {
		if (types.isMenu(cur)) {
			toplevel = types.getAttachWidget(cur);
			if (toplevel != null && !types.isWindow(toplevel)) toplevel = null;
		}
		if (toplevel == null && types.isWindow(cur)) toplevel = cur;
		cur = cur.parent ?? null;
	}
	return toplevel != null && types.isWindow(toplevel) ? toplevel : null;
}

// xfdesktop-common.c xfdesktop_widget_unrealize
export function xfdesktopWidgetUnrealize(widget: { unrealize?(): void }, _data?: unknown): void {
	widget.unrealize?.();
}

// xfdesktop-common.c xfdesktop_object_ref: JS references keep objects
// alive, so taking one more has no effect.
export function xfdesktopObjectRef(_data: unknown, _userData?: unknown): void {}

// xfdesktop-common.c xfdesktop_object_unref: the closure's reference ends
// with the closure.
export function xfdesktopObjectUnref(_data: unknown, _closure?: unknown): void {}

// xfdesktop-common.c xfdesktop_find_xfw_seat_for_gdk_seat: seats pair up
// by position when both lists have the same length.
export function xfdesktopFindXfwSeatForGdkSeat<G, X>(gdkSeats: readonly G[], xfwSeats: readonly X[], gdkSeat: G | null, defaultSeat: G): X | null {
	if (gdkSeat == null) gdkSeat = defaultSeat;
	let xseat: X | null = null;
	if (gdkSeats.length === xfwSeats.length) {
		for (let i = 0; i < gdkSeats.length && i < xfwSeats.length; i++) {
			if (gdkSeat === gdkSeats[i]) {
				xseat = xfwSeats[i];
				break;
			}
		}
	}
	return xseat;
}

// xfdesktop-common.c xfdesktop_find_active_workspace_on_monitor. Returns
// the workspace id, or null.
export function xfdesktopFindActiveWorkspaceOnMonitor(screen: XfwScreen, monitor: MonitorInfo | string | null): number | null {
	if (monitor != null) {
		const id = typeof monitor === 'string' ? monitor : monitor.id;
		for (const group of listWorkspaceGroups(screen)) {
			const monitors = group.monitors ?? screen.display.monitors().map(item => item.id);
			if (monitors.includes(id)) return group.activeWorkspace;
		}
	}
	return null;
}

// G_ENABLE_DEBUG is not defined in the wasm build: debugging starts off.
let enableDebug = false;

/** Where fprintf (stdout, ...) goes; the worker can point it at the guest's stdout. */
let debugSink: (line: string) => void = line => console.log(line);

export function setXfdesktopDebugSink(sink: (line: string) => void): void {
	debugSink = sink;
}

// glib/gprintf.c through musl vfprintf, for the conversions XF_DEBUG
// callers use: %s (NULL is "(null)"), %d %i %u %ld %lu %x %p %c %f %g %%.
export function gStrdupPrintf(format: string, ...args: unknown[]): string {
	let next = 0;
	return format.replace(/%([-+ 0#]*)(\d*)(?:\.(\d+))?(hh|h|ll|l|z|j|t)?([diouxXeEfgGcsp%])/g, (_all, flags: string, width: string, precision: string | undefined, _length, conversion: string) => {
		if (conversion === '%') return '%';
		const arg = args[next++];
		let text: string;
		switch (conversion) {
			case 's': text = arg == null ? '(null)' : String(arg); if (precision !== undefined) text = text.slice(0, Number(precision)); break;
			case 'd': case 'i': text = String(Math.trunc(Number(arg))); break;
			case 'u': text = String(Math.trunc(Number(arg)) >>> 0); break;
			case 'x': text = (Math.trunc(Number(arg)) >>> 0).toString(16); break;
			case 'X': text = (Math.trunc(Number(arg)) >>> 0).toString(16).toUpperCase(); break;
			case 'o': text = (Math.trunc(Number(arg)) >>> 0).toString(8); break;
			case 'c': text = typeof arg === 'number' ? String.fromCharCode(arg) : String(arg); break;
			case 'p': text = arg == null ? '(nil)' : '0x1'; break;
			case 'f': case 'F': text = Number(arg).toFixed(precision === undefined ? 6 : Number(precision)); break;
			case 'e': case 'E': text = Number(arg).toExponential(precision === undefined ? 6 : Number(precision)).replace(/e([+-])(\d)$/, 'e$10$2'); break;
			default: text = String(Number(arg)); break;
		}
		const w = Number(width || 0);
		if (text.length < w) text = flags.includes('-') ? text.padEnd(w) : flags.includes('0') && conversion !== 's' ? text.padStart(w, '0') : text.padStart(w);
		return text;
	});
}

// xfdesktop-common.c xfdesktop_debug
export function xfdesktopDebug(func: string, file: string, line: number, format: string, ...args: unknown[]): void {
	if (!enableDebug) return;
	debugSink('DBG[' + file + ':' + line + '] ' + func + '(): ' + gStrdupPrintf(format, ...args));
}

/** XF_DEBUG (...) in xfdesktop-common.c. */
function XF_DEBUG(func: string, line: number, format: string, ...args: unknown[]): void {
	xfdesktopDebug(func, XF_DEBUG_SOURCE_PREFIX + 'common/xfdesktop-common.c', line, format, ...args);
}

/** Whether XF_DEBUG prints, for callers that build costly arguments. */
export function xfdesktopDebugEnabled(): boolean {
	return enableDebug;
}

// xfdesktop-common.c xfdesktop_debug_set: TRUE to turn on the XF_DEBUG messages.
export function xfdesktopDebugSet(debug: boolean): void {
	enableDebug = debug;
	if (enableDebug) XF_DEBUG('xfdesktop_debug_set', 421, 'debugging enabled');
}

const LAST_SETTINGS_MIGRATION_PROP = '/last-settings-migration-version';
const CUR_SETTINGS_MIGRATION_VERSION = 1;
const G_MAXUINT16 = 65535;

const clamp = (value: number, low: number, high: number) => value > high ? high : value < low ? low : value;

// xfdesktop-common.c maybe_migrate_gdkcolor
async function maybeMigrateGdkcolor(channel: XfconfChannel, name: string, value: Variant, screenNum: number, monitorName: string, settingName: string, nWorkspaces: number): Promise<boolean> {
	let ok = false;
	const isColor1 = settingName === 'color1';
	const isColor2 = !isColor1 && settingName === 'color2';
	if (isColor1 || isColor2) {
		// G_VALUE_HOLDS (value, G_TYPE_PTR_ARRAY)
		if (value.signature === 'av') {
			const array = value.value as Variant[];
			if (array.length === 4) {
				const [redv, greenv, bluev, alphav] = array;
				// XFCONF_TYPE_UINT16 is the D-Bus q
				if (redv.signature === 'q' && greenv.signature === 'q' && bluev.signature === 'q' && alphav.signature === 'q') {
					const newSettingName = isColor1 ? 'rgba1' : 'rgba2';
					const red = clamp(Number(redv.value) / G_MAXUINT16, 0.0, 1.0);
					const green = clamp(Number(greenv.value) / G_MAXUINT16, 0.0, 1.0);
					const blue = clamp(Number(bluev.value) / G_MAXUINT16, 0.0, 1.0);
					const alpha = clamp(Number(alphav.value) / G_MAXUINT16, 0.0, 1.0);
					for (let i = 0; i < nWorkspaces; ++i) {
						const newName = '/backdrop/screen' + screenNum + '/monitor' + monitorName + '/workspace' + i + '/' + newSettingName;
						if (!await channel.hasProperty(newName)) {
							await channel.setProperty(newName, [red, green, blue, alpha], 'av', 'd');
						} else {
							console.info('New property ' + newName + ' already exists; not migrating');
						}
					}
					await channel.resetProperty(name, false);
					ok = true;
				}
			}
		}
		if (!ok) console.info('Unable to migrate ' + name + ' to RGBA as it contains invalid data');
	}
	return ok;
}

// xfdesktop-common.c maybe_migrate_image_show
async function maybeMigrateImageShow(channel: XfconfChannel, name: string, value: Variant, screenNum: number, monitorName: string, settingName: string, nWorkspaces: number): Promise<boolean> {
	if (gStrcmp0(settingName, 'image-show') === 0) {
		if (value.signature === 'b' && !value.value) {
			for (let i = 0; i < nWorkspaces; ++i) {
				const newName = '/backdrop/screen' + screenNum + '/monitor' + monitorName + '/workspace' + i + '/image-style';
				if (!await channel.hasProperty(newName)) {
					await channel.setProperty(newName, XfceBackdropImageStyle.None, 'i');
				} else {
					console.info('New property ' + newName + ' already exists; not migrating');
				}
			}
		}
		await channel.resetProperty(name, false);
		return true;
	}
	return false;
}

// xfdesktop-common.c fixup_image_filename
async function fixupImageFilename(channel: XfconfChannel, propertyName: string, value: Variant): Promise<void> {
	const toSvg = [
		BACKGROUNDS_DIR + '/xfce-stripes.png',
		BACKGROUNDS_DIR + '/xfce-teal.png',
		BACKGROUNDS_DIR + '/xfce-verticals.png',
	];
	if (propertyName.endsWith('/last-image') && value.signature === 's') {
		const filename = value.value as string;
		for (const candidate of toSvg) {
			if (gStrcmp0(filename, candidate) === 0) {
				const newFilename = filename.slice(0, filename.length - 3) + 'svg';
				await channel.setProperty(propertyName, newFilename, 's');
				break;
			}
		}
	}
}

// musl sscanf (name, "/backdrop/screen%d/monitor%d/%ms", ...): the number
// of conversions made before the input stops matching.
function scanBackdropName(name: string): { count: number; screenNum: number; monitorNum: number; settingName: string | null } {
	const result = { count: 0, screenNum: -1, monitorNum: -1, settingName: null as string | null };
	let at = 0;
	const literal = (text: string) => {
		if (!name.startsWith(text, at)) return false;
		at += text.length;
		return true;
	};
	const isSpace = (ch: string | undefined) => ch !== undefined && /^[ \t\n\v\f\r]$/.test(ch);
	const int = (): number | null => {
		while (isSpace(name[at])) at++;
		const match = /^[+-]?\d+/.exec(name.slice(at));
		if (!match) return null;
		at += match[0].length;
		return Number(match[0]) | 0;
	};
	if (!literal('/backdrop/screen')) return result;
	const screen = int();
	if (screen === null) return result;
	result.screenNum = screen;
	result.count++;
	if (!literal('/monitor')) return result;
	const monitor = int();
	if (monitor === null) return result;
	result.monitorNum = monitor;
	result.count++;
	if (!literal('/')) return result;
	while (isSpace(name[at])) at++;
	const match = /^[^ \t\n\v\f\r]+/.exec(name.slice(at));
	if (!match) return result;
	result.settingName = match[0];
	result.count++;
	return result;
}

/** gdk_monitor_get_model. GDK Broadway names its one monitor "0" (gdkdisplay-broadway.c). */
function gdkMonitorGetModel(monitor: MonitorInfo): string {
	return (monitor as MonitorInfo & { model?: string }).model ?? '0';
}

// xfconf_channel_get_properties: the reply's dictionary in a GHashTable,
// walked with g_hash_table_iter in bucket order.
async function xfconfChannelGetProperties(channel: XfconfChannel, base: string): Promise<[string, Variant][]> {
	const table = new GStrHashTable<Variant>();
	for (const [name, value] of Object.entries(await channel.getPropertiesVariants(base))) table.insert(name, value);
	const entries: [string, Variant][] = [];
	table.foreach((name, value) => entries.push([name, value]));
	return entries;
}

// xfdesktop-common.c xfdesktop_migrate_backdrop_settings. NB: this can
// only successfully migrate for monitors that are currently plugged in.
export async function xfdesktopMigrateBackdropSettings(screen: XfwScreen, channel: XfconfChannel): Promise<void> {
	const display = screen.display;
	let migrationVersion = 0;
	const stored = await channel.getPropertyVariant(LAST_SETTINGS_MIGRATION_PROP);
	if (stored !== undefined) {
		if (stored.signature === 'u') migrationVersion = Number(stored.value);
		else console.warn('Type guint does not match type ' + variantTypeName(stored.signature) + ' of property ' + LAST_SETTINGS_MIGRATION_PROP);
	}

	if (migrationVersion < 1) {
		const nWorkspaces = xfwWorkspaceManagerListWorkspaces(screen).length;
		const monitors = display.monitors();
		const nMonitors = monitors.length;
		let backdropProperties = await xfconfChannelGetProperties(channel, '/backdrop');

		for (const [name, value] of backdropProperties) {
			if (name.lastIndexOf('/workspace') < 0) {
				const scanned = scanBackdropName(name);
				let settingName = scanned.settingName;
				if (scanned.count === 3 && scanned.screenNum >= 0 && scanned.monitorNum >= 0 && settingName != null) {
					if (scanned.monitorNum < nMonitors) {
						const monitorName = gdkMonitorGetModel(monitors[scanned.monitorNum]);
						if (!await maybeMigrateGdkcolor(channel, name, value, scanned.screenNum, monitorName, settingName, nWorkspaces)
							&& !await maybeMigrateImageShow(channel, name, value, scanned.screenNum, monitorName, settingName, nWorkspaces)) {
							if (gStrcmp0(settingName, 'image-path') === 0) settingName = 'last-image';
							for (let i = 0; i < nWorkspaces; ++i) {
								const newName = '/backdrop/screen' + scanned.screenNum + '/monitor' + monitorName + '/workspace' + i + '/' + settingName;
								if (!await channel.hasProperty(newName)) {
									await channel.setPropertyVariant(newName, value);
								} else {
									console.info('New property ' + newName + ' already exists; not migrating');
								}
							}
						}
					} else {
						console.info('Unable to migrate old setting ' + name + '; monitor ' + scanned.monitorNum + ' is not currently attached');
					}
					await channel.resetProperty(name, false);
				}
			}
		}

		// Fetch them again because the names of properties may have changed
		backdropProperties = await xfconfChannelGetProperties(channel, '/backdrop');
		for (const [name, value] of backdropProperties) await fixupImageFilename(channel, name, value);
	}

	await channel.setProperty(LAST_SETTINGS_MIGRATION_PROP, CUR_SETTINGS_MIGRATION_VERSION, 'u');
}

function variantTypeName(signature: string): string {
	const names: Record<string, string> = { b: 'gboolean', i: 'gint', u: 'guint', x: 'gint64', t: 'guint64', d: 'gdouble', s: 'gchararray', as: 'GStrv', av: 'GPtrArray', n: 'gint16', q: 'guint16', y: 'guchar' };
	return names[signature] ?? signature;
}
