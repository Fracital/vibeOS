// fastfetch 2.71.0 src/detection/displayserver/linux/displayserver_linux.h,
// displayserver_linux.c and common.c. The wasm build has ENABLE_WAYLAND,
// ENABLE_XCB_RANDR and ENABLE_XRANDR off, so those connectors only return
// their "compiled without" errors.
import type { FF } from '../../../common/ff';
import { ffStrbufEqualS, ffStrbufSetS, ffStrbufSetStatic } from '../../../common/FFstrbuf';
import { FFDsForceDrmType } from '../../../common/instance';
import { ffStrEqualsIgnCase, ffStrSet, ffStrStartsWith } from '../../../common/strutil';
import { type FFDisplayServerResult, FF_DISPLAY_TYPE_BUILTIN, FF_DISPLAY_TYPE_EXTERNAL, FF_DISPLAY_TYPE_UNKNOWN, FF_WM_PROTOCOL_TTY, FF_WM_PROTOCOL_WAYLAND, FF_WM_PROTOCOL_X11 } from '../displayserver';
import { ffdsConnectDrm } from './drm';
import { ffdsDetectWMDE } from './wmde';

export function ffdsConnectWayland(_ff: FF, _result: FFDisplayServerResult): string | null { return 'Fastfetch was compiled without Wayland support'; }
export function ffdsConnectXcbRandr(_ff: FF, _result: FFDisplayServerResult): string | null { return 'Fastfetch was compiled without libxcb-randr support'; }
export function ffdsConnectXrandr(_ff: FF, _result: FFDisplayServerResult): string | null { return 'Fastfetch was compiled without libXrandr support'; }

export function ffdsGetDisplayType(name: string): number {
	if (ffStrStartsWith(name, 'eDP-') || ffStrStartsWith(name, 'LVDS-')) return FF_DISPLAY_TYPE_BUILTIN;
	else if (ffStrStartsWith(name, 'HDMI-') || ffStrStartsWith(name, 'DP-') || ffStrStartsWith(name, 'DisplayPort-') || ffStrStartsWith(name, 'DVI-') || ffStrStartsWith(name, 'VGA-')) return FF_DISPLAY_TYPE_EXTERNAL;
	return FF_DISPLAY_TYPE_UNKNOWN;
}

function getWMProtocolNameFromEnv(ff: FF, result: FFDisplayServerResult): void {
	const getenv = (name: string): string | undefined => ff.guest.env[name];
	let env = getenv('XDG_SESSION_TYPE');
	if (env !== undefined) {
		if (ffStrEqualsIgnCase(env, 'wayland')) ffStrbufSetS(result.wmProtocolName, FF_WM_PROTOCOL_WAYLAND);
		else if (ffStrEqualsIgnCase(env, 'x11') || ffStrEqualsIgnCase(env, 'xorg')) ffStrbufSetS(result.wmProtocolName, FF_WM_PROTOCOL_X11);
		else if (ffStrEqualsIgnCase(env, 'tty')) ffStrbufSetS(result.wmProtocolName, FF_WM_PROTOCOL_TTY);
		else ffStrbufSetS(result.wmProtocolName, env);
		return;
	}
	if (getenv('WAYLAND_DISPLAY') !== undefined || getenv('WAYLAND_SOCKET') !== undefined) { ffStrbufSetStatic(result.wmProtocolName, FF_WM_PROTOCOL_WAYLAND); return; }
	if (getenv('DISPLAY') !== undefined) { ffStrbufSetStatic(result.wmProtocolName, FF_WM_PROTOCOL_X11); return; }
	env = getenv('TERM');
	if (ffStrSet(env) && ffStrEqualsIgnCase(env!, 'linux')) { ffStrbufSetStatic(result.wmProtocolName, FF_WM_PROTOCOL_TTY); return; }
}

export async function ffConnectDisplayServerImpl(ff: FF, ds: FFDisplayServerResult): Promise<void> {
	if (ff.instance.config.general.dsForceDrm === FFDsForceDrmType.FALSE) {
		ffdsConnectWayland(ff, ds);
		if (ds.displays.length === 0) ffdsConnectXcbRandr(ff, ds);
		if (ds.displays.length === 0) ffdsConnectXrandr(ff, ds);
	}
	if (ds.displays.length === 0) await ffdsConnectDrm(ff, ds);
	if (ds.wmProtocolName.length === 0) getWMProtocolNameFromEnv(ff, ds);
	if (!ffStrbufEqualS(ds.wmProtocolName, FF_WM_PROTOCOL_TTY)) await ffdsDetectWMDE(ff, ds);
}
