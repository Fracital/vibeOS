// fastfetch 2.71.0 src/detection/displayserver/displayserver.h and
// displayserver.c. FFDisplayServerResult is cached per generation (FFcache).
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufInitMove } from '../../common/FFstrbuf';
import { ffCacheGet } from '../../common/impl/FFcache';
import { ffConnectDisplayServerImpl } from './linux/displayserver_linux';

export const FF_DE_PRETTY_PLASMA = 'KDE Plasma';
export const FF_DE_PRETTY_GNOME = 'GNOME';
export const FF_DE_PRETTY_GNOME_CLASSIC = 'GNOME Classic';
export const FF_DE_PRETTY_XFCE4 = 'Xfce4';
export const FF_DE_PRETTY_CINNAMON = 'Cinnamon';
export const FF_DE_PRETTY_MATE = 'Mate';
export const FF_DE_PRETTY_LXDE = 'LXDE';
export const FF_DE_PRETTY_LXQT = 'LXQt';
export const FF_DE_PRETTY_BUDGIE = 'Budgie';
export const FF_DE_PRETTY_CDE = 'CDE';
export const FF_DE_PRETTY_UNITY = 'Unity';
export const FF_DE_PRETTY_UKUI = 'UKUI';
export const FF_DE_PRETTY_NEBIDE = 'NebiDE';
export const FF_DE_PRETTY_ENLIGHTENMENT = 'Enlightenment';
export const FF_DE_PRETTY_COSMIC = 'COSMIC';

export const FF_WM_PRETTY_KWIN = 'KWin';
export const FF_WM_PRETTY_MUTTER = 'Mutter';
export const FF_WM_PRETTY_MUFFIN = 'Muffin';
export const FF_WM_PRETTY_MARCO = 'Marco';
export const FF_WM_PRETTY_XFWM4 = 'Xfwm4';
export const FF_WM_PRETTY_OPENBOX = 'Openbox';
export const FF_WM_PRETTY_I3 = 'i3';
export const FF_WM_PRETTY_HYPRLAND = 'Hyprland';
export const FF_WM_PRETTY_WAYFIRE = 'Wayfire';
export const FF_WM_PRETTY_SWAY = 'Sway';
export const FF_WM_PRETTY_BSPWM = 'bspwm';
export const FF_WM_PRETTY_DWM = 'dwm';
export const FF_WM_PRETTY_WESTON = 'Weston';
export const FF_WM_PRETTY_XMONAD = 'XMonad';
export const FF_WM_PRETTY_WSLG = 'WSLg';
export const FF_WM_PRETTY_TINYWM = 'TinyWM';
export const FF_WM_PRETTY_QTILE = 'Qtile';
export const FF_WM_PRETTY_HERBSTLUFTWM = 'herbstluftwm';
export const FF_WM_PRETTY_ICEWM = 'IceWM';
export const FF_WM_PRETTY_SPECTRWM = 'spectrwm';
export const FF_WM_PRETTY_DTWM = 'dtwm';
export const FF_WM_PRETTY_FVWM = 'fvwm';
export const FF_WM_PRETTY_CTWM = 'ctwm';
export const FF_WM_PRETTY_COSMIC_COMP = 'cosmic-comp';
export const FF_WM_PRETTY_RATPOISON = 'ratpoison';
export const FF_WM_PRETTY_ENLIGHTENMENT = 'Enlightenment';

export const FF_WM_PROTOCOL_TTY = 'TTY';
export const FF_WM_PROTOCOL_X11 = 'X11';
export const FF_WM_PROTOCOL_WAYLAND = 'Wayland';
export const FF_WM_PROTOCOL_SURFACEFLINGER = 'SurfaceFlinger';

export const FF_DISPLAY_TYPE_UNKNOWN = 0, FF_DISPLAY_TYPE_BUILTIN = 1, FF_DISPLAY_TYPE_EXTERNAL = 2;
export const FF_DISPLAY_HDR_STATUS_UNKNOWN = 0, FF_DISPLAY_HDR_STATUS_UNSUPPORTED = 1, FF_DISPLAY_HDR_STATUS_SUPPORTED = 2, FF_DISPLAY_HDR_STATUS_ENABLED = 3;
export const FF_DISPLAY_DRR_STATUS_UNKNOWN = 0, FF_DISPLAY_DRR_STATUS_DISABLED = 1, FF_DISPLAY_DRR_STATUS_ENABLED = 2;

export interface FFDisplayResult {
	width: number; height: number; refreshRate: number; dpi: number;
	preferredWidth: number; preferredHeight: number; preferredRefreshRate: number;
	name: FFstrbuf; type: number; rotation: number; id: bigint;
	physicalWidth: number; physicalHeight: number; primary: boolean; platformApi: string;
	bitDepth: number; hdrStatus: number; manufactureYear: number; manufactureWeek: number; serial: FFstrbuf; drrStatus: number;
}
export interface FFDisplayServerResult {
	wmProcessName: FFstrbuf; wmPrettyName: FFstrbuf; wmProtocolName: FFstrbuf; deProcessName: FFstrbuf; dePrettyName: FFstrbuf;
	displays: FFDisplayResult[];
}

export function ffdsAppendDisplay(
	result: FFDisplayServerResult, width: number, height: number, refreshRate: number, dpi: number,
	preferredWidth: number, preferredHeight: number, preferredRefreshRate: number, rotation: number,
	name: FFstrbuf | null, type: number, primary: boolean, id: bigint, physicalWidth: number, physicalHeight: number, platformApi: string,
): FFDisplayResult | null {
	if (width === 0 || height === 0) return null;
	const display: FFDisplayResult = {
		width, height, refreshRate, dpi: dpi || 96, preferredWidth, preferredHeight, preferredRefreshRate, rotation,
		name: new FFstrbuf(), type, id, physicalWidth, physicalHeight, primary, platformApi,
		bitDepth: 0, hdrStatus: FF_DISPLAY_HDR_STATUS_UNKNOWN, manufactureYear: 0, manufactureWeek: 0, serial: new FFstrbuf(), drrStatus: FF_DISPLAY_DRR_STATUS_UNKNOWN,
	};
	ffStrbufInitMove(display.name, name);
	result.displays.push(display);
	return display;
}

export function ffConnectDisplayServer(ff: FF): Promise<FFDisplayServerResult> {
	return ffCacheGet(ff, 'displayServer', async () => {
		const ds: FFDisplayServerResult = {
			wmProcessName: new FFstrbuf(), wmPrettyName: new FFstrbuf(), wmProtocolName: new FFstrbuf(), deProcessName: new FFstrbuf(), dePrettyName: new FFstrbuf(),
			displays: [],
		};
		await ffConnectDisplayServerImpl(ff, ds);
		return ds;
	});
}
