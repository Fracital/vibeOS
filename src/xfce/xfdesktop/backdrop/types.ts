// xfdesktop common/xfdesktop-common.h, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright (c) 2004 Brian Tarricone, <brian@tarricone.org>
// Copyright (c) 2010 Jannis Pohlmann, <jannis@xfce.org>
// Copyright (C) 2002-2003 Jasper Huijsmans (huysmans@users.sourceforge.net)
// Copyright (C) 2003 Benedikt Meurer <benedikt.meurer@unix-ag.uni-siegen.de>
// SPDX-License-Identifier: GPL-2.0-or-later
export enum ColorStyle {
	Invalid = -1,
	Solid = 0,
	HorizGradient = 1,
	VertGradient = 2,
	Transparent = 3,
}
export enum ImageStyle {
	Invalid = -1,
	None = 0,
	Centered = 1,
	Tiled = 2,
	Stretched = 3,
	Scaled = 4,
	Zoomed = 5,
	SpanningScreens = 6,
}
export enum CyclePeriod {
	Invalid = -1,
	Seconds = 0,
	Minutes = 1,
	Hours = 2,
	Startup = 3,
	Hourly = 4,
	Daily = 5,
	Chronological = 6,
}
export type Rgba = [number, number, number, number];

// meson.build default_backdrop_filename, the -DDEFAULT_BACKDROP of the wasm build.
export const DEFAULT_BACKDROP = "/usr/share/backgrounds/xfce/darcy/darcy's room.jpeg";
export const SINGLE_WORKSPACE_MODE = '/backdrop/single-workspace-mode';
export const SINGLE_WORKSPACE_NUMBER = '/backdrop/single-workspace-number';

// GError subset for the backdrop code paths. The guest file system tags its
// errors with gioDomain/gioCode (src/vgtk/platform/guestFs.ts).
export const G_IO_ERROR = 'g-io-error-quark';
export const G_IO_ERROR_FAILED = 0;
export const G_IO_ERROR_NOT_FOUND = 1;
export const G_IO_ERROR_CANCELLED = 19;

export class GError extends Error {
	constructor(readonly domain: string, readonly code: number, message: string) {
		super(message);
		this.name = 'GError';
	}

	// g_error_matches
	matches(domain: string, code: number): boolean {
		return this.domain === domain && this.code === code;
	}

	// a rejected platform call becomes the GError GIO would have returned
	static from(error: unknown): GError {
		if (error instanceof GError) return error;
		const tagged = error as { gioDomain?: string; gioCode?: number; message?: string } | null;
		const message = error instanceof Error ? error.message : String(error);
		if (tagged && typeof tagged.gioDomain === 'string' && typeof tagged.gioCode === 'number') {
			return new GError(tagged.gioDomain, tagged.gioCode, message);
		}
		if (error instanceof Error && error.name === 'AbortError') return new GError(G_IO_ERROR, G_IO_ERROR_CANCELLED, 'Operation was cancelled');
		return new GError(G_IO_ERROR, G_IO_ERROR_FAILED, message);
	}
}

// g_return_if_fail and g_return_val_if_fail print this critical and return.
export function gReturnIfFailWarning(func: string, expression: string): void {
	console.error('CRITICAL: ' + func + ': assertion \'' + expression + '\' failed');
}
