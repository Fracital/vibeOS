// xfdesktop common/xfdesktop-common.h, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright (c) 2004 Brian Tarricone, <brian@tarricone.org>
// Copyright (c) 2010 Jannis Pohlmann, <jannis@xfce.org>
// Copyright (C) 2002-2003 Jasper Huijsmans (huysmans@users.sourceforge.net)
// Copyright (C) 2003 Benedikt Meurer <benedikt.meurer@unix-ag.uni-siegen.de>
// SPDX-License-Identifier: GPL-2.0-or-later
export enum ColorStyle {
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
