// xfdesktop src/xfdesktop-cell-renderer-icon-label.c and
// src/xfdesktop-icon-view.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright (c) 2022 Brian Tarricone <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// DOM allocation for the manually drawn label; text metrics come from vgtk.
// Pango-exact glyph layout and theme style properties remain in the toolkit gate.
import type { Rgba } from './backdrop/types.ts';

export interface Rectangle { x: number; y: number; width: number; height: number }
export interface IconCellStyle {
	cellSpacing: number;
	slotPadding: number;
	textWidthProportion: number;
	labelRadius: number;
	ellipsize: boolean;
}
export const defaultIconCellStyle: Readonly<IconCellStyle> = {
	cellSpacing: 2, slotPadding: 6, textWidthProportion: 1.9, labelRadius: 4, ellipsize: true,
};

export interface LabelColors { foreground: Rgba | null; background: Rgba | null }

export function iconCellMetrics(iconSize: number, style: IconCellStyle) {
	const textWidth = style.textWidthProportion * iconSize;
	const slotSize = textWidth + style.slotPadding * 2;
	const textHeight = slotSize - iconSize - style.cellSpacing - style.slotPadding * 2 - style.labelRadius;
	return {
		textWidth, slotSize, textHeight,
		labelWidth: Math.trunc(textWidth + style.labelRadius * 2),
		unselectedHeight: Math.trunc(textHeight + style.labelRadius * 2),
		labelY: style.slotPadding + iconSize + style.slotPadding,
		padding: Math.trunc(style.labelRadius),
	};
}

// get_size: Pango pixel extents are the input, so the rectangle arithmetic
// stays independent of the eventual exact Pango measurement provider.
export function getSize(
	extents: Rectangle, cellArea: Rectangle | null,
	xpad: number, ypad: number, xalign: number, yalign: number, rtl: boolean,
): Rectangle {
	let { width, height } = extents;
	let x = 0, y = 0;
	if (cellArea) {
		width = Math.min(width, cellArea.width - xpad * 2);
		height = Math.min(height, cellArea.height - ypad * 2);
		x = Math.trunc((rtl ? 1 - xalign : xalign) * (cellArea.width - width - xpad * 2));
		y = Math.trunc(Math.max(0, yalign * (cellArea.height - height - ypad * 2)));
	}
	return { x, y, width: width + xpad * 2, height: height + ypad * 2 };
}

// xfdesktop_icon_view_update_item_extents. Keep the icon/label hit region
// separate from the entire slot; the empty margins do not select an icon.
export function itemExtents(
	iconSize: number, style: IconCellStyle, iconRequest: { width: number; height: number },
	textRequest: { width: number; height: number },
): { icon: Rectangle; text: Rectangle } {
	const metrics = iconCellMetrics(iconSize, style);
	const iw = Math.min(metrics.textWidth, iconRequest.width);
	const ih = Math.min(iconSize, iconRequest.height);
	const tw = Math.min(metrics.slotSize, textRequest.width);
	return {
		icon: { x: Math.trunc(Math.max(0, (metrics.slotSize - iw) / 2)), y: Math.trunc(style.slotPadding + Math.max(0, (iconSize - iconRequest.height) / 2)), width: Math.trunc(iw), height: Math.trunc(ih) },
		text: { x: Math.trunc(Math.max(0, (metrics.slotSize - tw) / 2)), y: metrics.labelY, width: Math.trunc(tw), height: Math.trunc(textRequest.height) },
	};
}

export function rectangleContains(rect: Rectangle, x: number, y: number): boolean {
	return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}

export function rectangleIntersects(a: Rectangle, b: Rectangle): boolean {
	return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0
		&& a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}
