// xfce4-panel e801d6e2, libxfce4panel/libxfce4panel-config.c and libxfce4panel-config.h.in.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. The version is meson.build project version
// '4.21.3-dev' split at '-dev' and '.' (meson.build:224).

export const LIBXFCE4PANEL_MAJOR_VERSION = 4;
export const LIBXFCE4PANEL_MINOR_VERSION = 21;
export const LIBXFCE4PANEL_MICRO_VERSION = 3;

export const libxfce4panelMajorVersion = LIBXFCE4PANEL_MAJOR_VERSION;
export const libxfce4panelMinorVersion = LIBXFCE4PANEL_MINOR_VERSION;
export const libxfce4panelMicroVersion = LIBXFCE4PANEL_MICRO_VERSION;

// LIBXFCE4PANEL_CHECK_VERSION (libxfce4panel-config.h.in:88)
export function libxfce4panelCheckVersionMacro(major: number, minor: number, micro: number): boolean {
	return LIBXFCE4PANEL_MAJOR_VERSION > major
		|| (LIBXFCE4PANEL_MAJOR_VERSION === major && LIBXFCE4PANEL_MINOR_VERSION > minor)
		|| (LIBXFCE4PANEL_MAJOR_VERSION === major && LIBXFCE4PANEL_MINOR_VERSION === minor && LIBXFCE4PANEL_MICRO_VERSION >= micro);
}

// libxfce4panel_check_version
export function libxfce4panelCheckVersion(requiredMajor: number, requiredMinor: number, requiredMicro: number): string | null {
	if (requiredMajor > LIBXFCE4PANEL_MAJOR_VERSION) return 'Xfce Panel version too old (major mismatch)';
	if (requiredMajor < LIBXFCE4PANEL_MAJOR_VERSION) return 'Xfce Panel version too new (major mismatch)';
	if (requiredMinor > LIBXFCE4PANEL_MINOR_VERSION) return 'Xfce Panel version too old (minor mismatch)';
	if (requiredMinor === LIBXFCE4PANEL_MINOR_VERSION && requiredMicro > LIBXFCE4PANEL_MICRO_VERSION) return 'Xfce Panel version too old (micro mismatch)';
	return null;
}
