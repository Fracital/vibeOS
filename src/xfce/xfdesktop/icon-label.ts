// xfdesktop src/xfdesktop-cell-renderer-icon-label.c and
// src/xfdesktop-icon-view.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright (c) 2022 Brian Tarricone <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// DOM allocation for the manually drawn label; text metrics come from vgtk.
// Pango-exact glyph layout and theme style properties remain in the toolkit gate.
import { GtkLabel } from '../../vgtk/widgets/label.ts';
import type { Rgba } from './backdrop/types.ts';

import { iconCellMetrics, defaultIconCellStyle, type IconCellStyle, type LabelColors } from './icon-label-geometry.ts';

function rgba(color: Rgba, foreground: boolean): string {
	const max = foreground ? 65535 : 255;
	const values = color.map(value => Math.round(Math.max(0, Math.min(1, value)) * max) / max);
	return 'rgba(' + values.slice(0, 3).map(value => value * 255).join(',') + ',' + values[3] + ')';
}

export class XfdesktopIconLabel extends GtkLabel {
	private style: IconCellStyle = { ...defaultIconCellStyle };
	private iconSize = 48;
	private selected = false;
	private colors: LabelColors = { foreground: null, background: null };

	constructor(label: string) {
		super({ label, visible: true, wrap: true, ellipsize: 'end' });
		this.element.classList.add('xfdesktop-icon-label', 'g-XfdesktopIconView', 'view', 'label');
	}

	configure(iconSize: number, style: IconCellStyle, fontSize: number | null, colors: LabelColors): void {
		this.iconSize = iconSize;
		this.style = style;
		this.colors = colors;
		this.element.style.fontSize = fontSize === null ? '' : fontSize + 'pt';
		this.applyLayout();
	}

	setSelected(selected: boolean): void {
		this.selected = selected;
		this.element.classList.toggle('selected', selected);
		this.applyLayout();
	}

	private applyLayout(): void {
		const { labelWidth, labelY, unselectedHeight, padding, slotSize } = iconCellMetrics(this.iconSize, this.style);
		const node = this.element;
		const content = node.firstElementChild as HTMLElement | null;
		node.style.position = 'absolute';
		node.style.left = '50%';
		node.style.transform = 'translateX(-50%)';
		node.style.top = labelY + 'px';
		node.style.width = 'max-content';
		node.style.maxWidth = Math.min(slotSize, labelWidth) + 'px';
		node.style.padding = padding + 'px';
		node.style.borderRadius = this.style.labelRadius + 'px';
		node.style.boxSizing = 'border-box';
		node.style.maxHeight = this.selected || !this.style.ellipsize ? '' : Math.max(padding * 2, unselectedHeight) + 'px';
		node.style.overflow = this.selected ? 'visible' : 'hidden';
		// Pango foreground attributes apply in every state. The custom CSS
		// provider sets the label background, including the selected state.
		node.style.color = this.colors.foreground ? rgba(this.colors.foreground, true) : '';
		node.style.backgroundColor = this.colors.background ? rgba(this.colors.background, false) : '';
		this.setProperty('ellipsize', this.selected || !this.style.ellipsize ? 'none' : 'end');
		if (content) {
			content.style.whiteSpace = 'pre-wrap';
			content.style.overflowWrap = 'anywhere';
			content.style.display = '-webkit-box';
			content.style.setProperty('-webkit-box-orient', 'vertical');
			const lineHeight = parseFloat(getComputedStyle(content).lineHeight);
			const fontSize = parseFloat(getComputedStyle(content).fontSize) || 16;
			const line = Number.isFinite(lineHeight) ? lineHeight : fontSize * 1.2;
			content.style.setProperty('-webkit-line-clamp', this.selected || !this.style.ellipsize ? 'unset' : String(Math.max(1, Math.floor((unselectedHeight - padding * 2) / line))));
		}
	}
}
