// xfdesktop src/xfdesktop-backdrop-manager.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright (c) 2004-2007,2022-2024 Brian Tarricone, <brian@tarricone.org>
// Copyright (C) 2002-2003 Jasper Huijsmans (huysmans@users.sourceforge.net)
// Copyright (C) 2003 Benedikt Meurer <benedikt.meurer@unix-ag.uni-siegen.de>
// SPDX-License-Identifier: GPL-2.0-or-later
// Partial port: property prefixes and create_backdrop settings.
// Deferred: monitor lifecycle, render callbacks, cancellation, media and cache invalidation.
import { ColorStyle, ImageStyle, type Rgba } from './types.ts';

export interface BackdropSettingsReader {
	getCached<T>(path: string, fallback?: T): T | undefined;
}
export interface BackdropSettings {
	colorStyle: ColorStyle;
	color1: Rgba;
	color2: Rgba;
	imageStyle: ImageStyle;
	imageFilename: string | null;
}

export function buildPropertyPrefixPrefix(screen: number, monitor: string): string {
	return '/backdrop/screen' + screen + '/monitor' + monitor + '/';
}

export function buildPropertyPrefix(
	channel: BackdropSettingsReader,
	screen: number,
	monitor: string,
	firstMonitor: string,
	workspace: number,
): { prefix: string; isSpanning: boolean } {
	const workspaceNum = channel.getCached('/backdrop/single-workspace-mode', false)
		? channel.getCached('/backdrop/single-workspace-number', 0) ?? 0
		: workspace;
	const spanMonitorPropertyPrefix = buildPropertyPrefixPrefix(screen, firstMonitor) + 'workspace' + workspaceNum;
	const firstImageStyle = channel.getCached<ImageStyle>(spanMonitorPropertyPrefix + '/image-style', ImageStyle.None);
	if (firstImageStyle === ImageStyle.SpanningScreens) {
		return { prefix: spanMonitorPropertyPrefix, isSpanning: true };
	}
	return {
		prefix: buildPropertyPrefixPrefix(screen, monitor) + 'workspace' + workspaceNum,
		isSpanning: false,
	};
}

export function fetchColor(channel: BackdropSettingsReader, propertyName: string): Rgba {
	const color = channel.getCached<unknown>(propertyName);
	if (Array.isArray(color) && color.length === 4 && color.every((value) => typeof value === 'number')) {
		return [color[0], color[1], color[2], color[3]];
	}
	return [1, 1, 1, 1];
}

export function createBackdrop(channel: BackdropSettingsReader, propertyPrefix: string): BackdropSettings {
	return {
		colorStyle: channel.getCached(propertyPrefix + '/color-style', ColorStyle.Transparent) ?? ColorStyle.Transparent,
		color1: fetchColor(channel, propertyPrefix + '/rgba1'),
		color2: fetchColor(channel, propertyPrefix + '/rgba2'),
		imageStyle: channel.getCached(propertyPrefix + '/image-style', ImageStyle.Zoomed) ?? ImageStyle.Zoomed,
		imageFilename: channel.getCached<string>(propertyPrefix + '/last-image') ?? null,
	};
}
