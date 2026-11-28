// xfdesktop src/xfdesktop-cell-renderer-icon-label.c, 37729c47.
// Copyright (c) 2022 Brian Tarricone <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// DOM-free. PangoLayout is a mutable description whose extents come from a
// PangoMeasurer: the view measures with the DOM, tests with a fixed-pitch
// fake. render() returns what upstream paints (box, focus, layout origin) for
// the DOM renderer instead of drawing with cairo.
import { GObject } from '../../vgtk/object.ts';
import { getSize as getSizeForExtents, type Rectangle } from './icon-label-geometry.ts';

export const PANGO_SCALE = 1024;

export type PangoAlignment = 'left' | 'center' | 'right';
export type PangoEllipsizeMode = 'none' | 'start' | 'middle' | 'end';
export type PangoWrapMode = 'word' | 'char' | 'word-char';
export type GtkSizeRequestMode = 'height-for-width' | 'width-for-height' | 'constant-size';
export type GtkTextDirection = 'ltr' | 'rtl';

// GtkCellRendererState
export const enum GtkCellRendererState {
	Selected = 1 << 0,
	Prelit = 1 << 1,
	Insensitive = 1 << 2,
	Sorted = 1 << 3,
	Focused = 1 << 4,
	Expandable = 1 << 5,
	Expanded = 1 << 6,
}

/** The PangoAttrList entries xfdesktop sets, by attribute type. */
export interface PangoAttrList {
	insertHyphens?: boolean;
	/** PANGO_ATTR_FOREGROUND, 16-bit channels. */
	foreground?: readonly [number, number, number];
	/** PANGO_ATTR_FOREGROUND_ALPHA, 16-bit. */
	foregroundAlpha?: number;
	underline?: 'none' | 'single';
}

export interface PangoRectangle { x: number; y: number; width: number; height: number }

/** Everything a measurer needs to lay the text out as Pango would. */
export interface PangoLayoutSpec {
	text: string;
	alignment: PangoAlignment;
	ellipsize: PangoEllipsizeMode;
	/** Pango units, -1 for no wrap width. */
	width: number;
	/** Pango units; -1 for no limit (other negatives are line counts, as in Pango). */
	height: number;
	wrap: PangoWrapMode;
	/** pango_font_description_set_size in Pango units, or null for the widget font. */
	fontSize: number | null;
	attributes: PangoAttrList;
}

export interface PangoMeasurer {
	/** pango_layout_get_extents logical rectangle, Pango units. */
	logicalExtents(spec: Readonly<PangoLayoutSpec>): PangoRectangle;
	/** pango_font_metrics_get_approximate_char_width, Pango units. */
	approximateCharWidth(spec: Readonly<PangoLayoutSpec>): number;
}

// PANGO_PIXELS
export function pangoPixels(d: number): number {
	return (d + 512) >> 10;
}

// pango_extents_to_pixels on an inclusive (logical) rectangle.
function extentsToPixels(rect: PangoRectangle): PangoRectangle {
	const x = Math.floor(rect.x / PANGO_SCALE);
	const y = Math.floor(rect.y / PANGO_SCALE);
	return {
		x, y,
		width: Math.ceil((rect.x + rect.width) / PANGO_SCALE) - x,
		height: Math.ceil((rect.y + rect.height) / PANGO_SCALE) - y,
	};
}

/** The PangoLayout subset create_layout and the size functions use. */
export class PangoLayout {
	readonly spec: PangoLayoutSpec;

	constructor(private readonly measurer: PangoMeasurer, text: string | null, fontSize: number | null) {
		// pango_layout_new defaults: left, no ellipsis, no width or height
		// limit, PANGO_WRAP_WORD.
		this.spec = {
			text: text ?? '', alignment: 'left', ellipsize: 'none', width: -1, height: -1, wrap: 'word',
			fontSize, attributes: {},
		};
	}

	setAlignment(alignment: PangoAlignment): void { this.spec.alignment = alignment; }
	setEllipsize(ellipsize: PangoEllipsizeMode): void { this.spec.ellipsize = ellipsize; }
	setWidth(width: number): void { this.spec.width = width < 0 ? -1 : Math.trunc(width); }
	setHeight(height: number): void { this.spec.height = Math.trunc(height); }
	setWrap(wrap: PangoWrapMode): void { this.spec.wrap = wrap; }
	setFontSize(size: number): void { this.spec.fontSize = Math.trunc(size); }
	setAttributes(attributes: PangoAttrList): void { this.spec.attributes = { ...attributes }; }

	getExtents(): PangoRectangle {
		return { ...this.measurer.logicalExtents(this.spec) };
	}

	getPixelExtents(): PangoRectangle {
		return extentsToPixels(this.getExtents());
	}

	getPixelSize(): { width: number; height: number } {
		const { width, height } = this.getPixelExtents();
		return { width, height };
	}

	approximateCharWidth(): number {
		return this.measurer.approximateCharWidth(this.spec);
	}
}

/** The widget side create_layout and render consult. */
export interface XfdesktopCellRendererWidget {
	readonly measurer: PangoMeasurer;
	getDirection(): GtkTextDirection;
}

/** What xfdesktop_cell_renderer_icon_label_render paints, in widget coordinates. */
export interface XfdesktopIconLabelRender {
	/** gtk_render_background and gtk_render_frame area, style classes cell and label. */
	box: Rectangle;
	/** gtk_render_focus on the box when GTK_CELL_RENDERER_FOCUSED is set. */
	focus: boolean;
	/** gtk_render_layout origin. */
	layoutX: number;
	layoutY: number;
	layout: Readonly<PangoLayoutSpec>;
	flags: number;
}

const DEFAULT_ICON_FONT_SIZE = 12;
const DEFAULT_ALIGNMENT: PangoAlignment = 'left';
const DEFAULT_ALIGN_SET = false;
const DEFAULT_ELLIPSIZE: PangoEllipsizeMode = 'none';
const DEFAULT_ELLIPSIZE_SET = false;
const DEFAULT_SIZE_POINTS = DEFAULT_ICON_FONT_SIZE;
const DEFAULT_SIZE_POINTS_SET = false;
const DEFAULT_SIZE = DEFAULT_SIZE_POINTS * PANGO_SCALE;
const DEFAULT_SIZE_SET = false;
const DEFAULT_UNDERLINE_WHEN_PRELIT = false;
const DEFAULT_UNSELECTED_HEIGHT = -1;
const DEFAULT_UNSELECTED_WIDTH = -1;
const DEFAULT_WRAP_MODE: PangoWrapMode = 'word';
const DEFAULT_WRAP_WIDTH = -1;

// GtkCellRenderer base properties the icon view sets on this renderer
// (gtk_cell_renderer_init: xalign and yalign 0.5, no padding, no fixed size).
const cellRendererDefaults = {
	xalign: 0.5, yalign: 0.5, xpad: 0, ypad: 0, width: -1, height: -1, visible: true,
};

export class XfdesktopCellRendererIconLabel extends GObject {
	private alignment = DEFAULT_ALIGNMENT;
	private ellipsize = DEFAULT_ELLIPSIZE;
	private extraAttrs: PangoAttrList | null = null;
	private size = DEFAULT_SIZE;
	private sizePoints = DEFAULT_SIZE_POINTS;
	private text: string | null = null;
	private unselectedWidth = DEFAULT_UNSELECTED_WIDTH;
	private unselectedHeight = DEFAULT_UNSELECTED_HEIGHT;
	private wrapMode = DEFAULT_WRAP_MODE;
	private wrapWidth = DEFAULT_WRAP_WIDTH;
	private alignSet = DEFAULT_ALIGN_SET;
	private ellipsizeSet = DEFAULT_ELLIPSIZE_SET;
	private sizeSet = DEFAULT_SIZE_SET;
	private sizePointsSet = DEFAULT_SIZE_POINTS_SET;
	private underlineWhenPrelit = DEFAULT_UNDERLINE_WHEN_PRELIT;
	private xalign = cellRendererDefaults.xalign;
	private yalign = cellRendererDefaults.yalign;
	private xpad = cellRendererDefaults.xpad;
	private ypad = cellRendererDefaults.ypad;
	private fixedWidth = cellRendererDefaults.width;
	private fixedHeight = cellRendererDefaults.height;
	private visible = cellRendererDefaults.visible;

	// xfdesktop-cell-renderer-icon-label.c xfdesktop_cell_renderer_icon_label_class_init
	// xfdesktop-cell-renderer-icon-label.c xfdesktop_cell_renderer_icon_label_init
	// Property defaults as the pspecs and init set them. The accessible type
	// (GtkTextCellAccessible) has no counterpart; the DOM view labels cells.
	constructor() {
		super({
			alignment: DEFAULT_ALIGNMENT, 'align-set': DEFAULT_ALIGN_SET, attributes: null,
			ellipsize: DEFAULT_ELLIPSIZE, 'ellipsize-set': DEFAULT_ELLIPSIZE_SET, size: DEFAULT_SIZE,
			'size-set': DEFAULT_SIZE_SET, 'size-points': DEFAULT_SIZE_POINTS, 'size-points-set': DEFAULT_SIZE_POINTS_SET,
			text: null, 'underline-when-prelit': DEFAULT_UNDERLINE_WHEN_PRELIT, 'unselected-height': DEFAULT_UNSELECTED_HEIGHT,
			'unselected-width': DEFAULT_UNSELECTED_WIDTH, 'wrap-mode': DEFAULT_WRAP_MODE, 'wrap-width': DEFAULT_WRAP_WIDTH,
			...cellRendererDefaults,
		});
	}

	/** g_object_set with several properties, in argument order. */
	set(properties: Record<string, unknown>): void {
		for (const [name, value] of Object.entries(properties)) this.setProperty(name, value);
	}

	// xfdesktop-cell-renderer-icon-label.c xfdesktop_cell_renderer_icon_label_set_property
	protected override propertyChanged(name: string, value: unknown): void {
		switch (name) {
			case 'alignment': this.alignment = value as PangoAlignment; break;
			case 'align-set': this.alignSet = value === true; break;
			case 'attributes': this.extraAttrs = value == null ? null : { ...(value as PangoAttrList) }; break;
			case 'ellipsize': this.ellipsize = value as PangoEllipsizeMode; break;
			case 'ellipsize-set': this.ellipsizeSet = value === true; break;
			case 'size': this.size = Math.trunc(Number(value)); break;
			case 'size-set': this.sizeSet = value === true; break;
			case 'size-points': this.sizePoints = Number(value); break;
			case 'size-points-set': this.sizePointsSet = value === true; break;
			case 'text': this.text = value == null ? null : String(value); break;
			case 'underline-when-prelit': this.underlineWhenPrelit = value === true; break;
			case 'unselected-height': this.unselectedHeight = Math.trunc(Number(value)); break;
			case 'unselected-width': this.unselectedWidth = Math.trunc(Number(value)); break;
			case 'wrap-mode': this.wrapMode = value as PangoWrapMode; break;
			case 'wrap-width': this.wrapWidth = Math.trunc(Number(value)); break;
			// GtkCellRenderer properties.
			case 'xalign': this.xalign = Number(value); break;
			case 'yalign': this.yalign = Number(value); break;
			case 'xpad': this.xpad = Math.trunc(Number(value)); break;
			case 'ypad': this.ypad = Math.trunc(Number(value)); break;
			case 'width': this.fixedWidth = Math.trunc(Number(value)); break;
			case 'height': this.fixedHeight = Math.trunc(Number(value)); break;
			case 'visible': this.visible = value === true; break;
		}
	}

	// xfdesktop-cell-renderer-icon-label.c xfdesktop_cell_renderer_icon_label_get_property
	// The GObject property store answers reads; attributes come back as a
	// copy, as g_value_set_boxed hands the caller its own reference.
	getAttributes(): PangoAttrList | null {
		return this.extraAttrs ? { ...this.extraAttrs } : null;
	}

	// xfdesktop-cell-renderer-icon-label.c xfdesktop_cell_renderer_icon_label_finalize
	override dispose(): void {
		this.extraAttrs = null;
		this.text = null;
		super.dispose();
	}

	getVisible(): boolean { return this.visible; }
	getRequestMode(): GtkSizeRequestMode { return 'height-for-width'; }
	getPadding(): { xpad: number; ypad: number } { return { xpad: this.xpad, ypad: this.ypad }; }

	// xfdesktop-cell-renderer-icon-label.c xfdesktop_cell_renderer_icon_label_render
	render(widget: XfdesktopCellRendererWidget, _backgroundArea: Rectangle, cellArea: Rectangle, flags: number): XfdesktopIconLabelRender {
		const xpad = this.xpad, ypad = this.ypad;
		const layout = this.createLayout(widget, cellArea, flags);
		const boxArea = this.getSize(widget, cellArea, layout);
		const extents = layout.getPixelExtents();
		const rtlOffset = extents.x;
		boxArea.x += cellArea.x;
		boxArea.y += cellArea.y;
		return {
			box: boxArea,
			focus: (flags & GtkCellRendererState.Focused) !== 0,
			layoutX: boxArea.x - rtlOffset + xpad,
			layoutY: boxArea.y + ypad,
			layout: { ...layout.spec, attributes: { ...layout.spec.attributes } },
			flags,
		};
	}

	// xfdesktop-cell-renderer-icon-label.c xfdesktop_cell_renderer_icon_label_get_preferred_width
	getPreferredWidthImpl(widget: XfdesktopCellRendererWidget): { minimum: number; natural: number } {
		const layout = this.createLayout(widget, null, 0);
		const xpad = this.xpad;
		layout.setWidth(-1);
		const extents = layout.getPixelExtents();
		let minWidth: number;
		if (this.ellipsizeSet && this.ellipsize !== 'none') {
			const ellipsizeChars = 3;
			const charWidth = layout.approximateCharWidth();
			minWidth = Math.min(extents.width, pangoPixels(charWidth) * ellipsizeChars);
		} else if (this.wrapWidth > 0) {
			minWidth = extents.x + Math.min(extents.width, this.wrapWidth);
		} else {
			minWidth = extents.x + extents.width;
		}
		minWidth += xpad * 2;
		return { minimum: minWidth, natural: Math.max(minWidth, extents.width + xpad * 2) };
	}

	// xfdesktop-cell-renderer-icon-label.c xfdesktop_cell_renderer_icon_label_get_preferred_height
	// Upstream tests the targets of the output pointers, not the pointers;
	// both results are returned here and a caller reads what it needs.
	getPreferredHeightImpl(widget: XfdesktopCellRendererWidget): { minimum: number; natural: number } {
		const layout = this.createLayout(widget, null, 0);
		const ypad = this.ypad;
		let extents = layout.getPixelExtents();
		const natHeight = extents.height + ypad * 2;
		layout.setEllipsize('none');
		layout.setHeight(-1);
		// Upstream reads Pango units here, not pixels; kept.
		extents = layout.getExtents();
		const minHeight = extents.height + ypad * 2;
		return { minimum: minHeight, natural: Math.max(minHeight, natHeight) };
	}

	// xfdesktop-cell-renderer-icon-label.c xfdesktop_cell_renderer_icon_label_get_preferred_height_for_width
	getPreferredHeightForWidthImpl(widget: XfdesktopCellRendererWidget, width: number): { minimum: number; natural: number } {
		const xpad = this.xpad, ypad = this.ypad;
		const layout = this.createLayout(widget, null, 0);
		layout.setWidth((width - xpad * 2) * PANGO_SCALE);
		const minHeight = layout.getPixelSize().height;
		layout.setHeight(-1);
		layout.setEllipsize('none');
		const natHeight = layout.getPixelSize().height;
		return { minimum: minHeight + ypad * 2, natural: Math.max(natHeight, minHeight) + ypad * 2 };
	}

	// xfdesktop-cell-renderer-icon-label.c xfdesktop_cell_renderer_icon_label_get_preferred_width_for_height
	// Upstream adds ypad, not xpad, to both widths; kept.
	getPreferredWidthForHeightImpl(widget: XfdesktopCellRendererWidget, height: number): { minimum: number; natural: number } {
		const ypad = this.ypad;
		const layout = this.createLayout(widget, null, 0);
		layout.setHeight((height - ypad * 2) * PANGO_SCALE);
		const minWidth = layout.getPixelSize().width;
		layout.setWidth(-1);
		layout.setEllipsize('none');
		const natWidth = layout.getPixelSize().width;
		return { minimum: minWidth + ypad * 2, natural: Math.max(natWidth, minWidth) + ypad * 2 };
	}

	// gtk_cell_renderer_get_preferred_width: a fixed width answers both.
	getPreferredWidth(widget: XfdesktopCellRendererWidget): { minimum: number; natural: number } {
		if (this.fixedWidth < 0) return this.getPreferredWidthImpl(widget);
		return { minimum: this.fixedWidth, natural: this.fixedWidth };
	}

	// gtk_cell_renderer_get_preferred_height_for_width: a fixed height answers both.
	getPreferredHeightForWidth(widget: XfdesktopCellRendererWidget, width: number): { minimum: number; natural: number } {
		if (this.fixedHeight < 0) return this.getPreferredHeightForWidthImpl(widget, width);
		return { minimum: this.fixedHeight, natural: this.fixedHeight };
	}

	// gtk_cell_renderer_get_preferred_size for GTK_SIZE_REQUEST_HEIGHT_FOR_WIDTH.
	getPreferredSize(widget: XfdesktopCellRendererWidget): { minimum: { width: number; height: number }; natural: { width: number; height: number } } {
		const width = this.getPreferredWidth(widget);
		return {
			minimum: { width: width.minimum, height: this.getPreferredHeightForWidth(widget, width.minimum).minimum },
			natural: { width: width.natural, height: this.getPreferredHeightForWidth(widget, width.natural).natural },
		};
	}

	// xfdesktop-cell-renderer-icon-label.c xfdesktop_cell_renderer_icon_label_get_aligned_area
	getAlignedArea(widget: XfdesktopCellRendererWidget, flags: number, cellArea: Rectangle): Rectangle {
		const layout = this.createLayout(widget, cellArea, flags);
		return this.getSize(widget, cellArea, layout);
	}

	// xfdesktop-cell-renderer-icon-label.c get_size
	private getSize(widget: XfdesktopCellRendererWidget, cellArea: Rectangle | null, layout: PangoLayout): Rectangle {
		return getSizeForExtents(layout.getPixelExtents(), cellArea, this.xpad, this.ypad, this.xalign, this.yalign, widget.getDirection() === 'rtl');
	}

	// xfdesktop-cell-renderer-icon-label.c create_layout
	createLayout(widget: XfdesktopCellRendererWidget, cellArea: Rectangle | null, flags: number): PangoLayout {
		const isSelected = (flags & GtkCellRendererState.Selected) !== 0;
		const xpad = this.xpad, ypad = this.ypad;
		let fixedWidth = this.fixedWidth, fixedHeight = this.fixedHeight;
		const layout = new PangoLayout(widget.measurer, this.text, null);
		const attrList: PangoAttrList = this.extraAttrs !== null ? { ...this.extraAttrs } : {};
		if (this.underlineWhenPrelit && (flags & GtkCellRendererState.Prelit) !== 0) attrList.underline = 'single';
		if (this.alignSet) {
			layout.setAlignment(this.alignment);
		} else if (widget.getDirection() === 'rtl') {
			layout.setAlignment('right');
		} else {
			layout.setAlignment('left');
		}
		if (this.ellipsizeSet) layout.setEllipsize(this.ellipsize);
		if (this.sizeSet || this.sizePointsSet) {
			if (this.sizeSet) layout.setFontSize(this.size);
			else if (this.sizePointsSet) layout.setFontSize(this.sizePoints * PANGO_SCALE);
		}
		layout.setAttributes(attrList);
		if (this.wrapWidth === -1 || (isSelected && this.getRequestMode() === 'width-for-height')) {
			layout.setWidth(-1);
			layout.setWrap('char');
		} else {
			if (fixedWidth < 0) fixedWidth = this.unselectedWidth;
			if (fixedWidth > 0) layout.setWidth((fixedWidth - xpad * 2) * PANGO_SCALE);
			const extents = layout.getExtents();
			// Upstream scales wrap_width, already in Pango units, a second
			// time and adds pixel padding to Pango units; kept.
			const width = cellArea !== null
				? Math.min((cellArea.width - xpad * 2) * PANGO_SCALE, extents.width + xpad * 2)
				: Math.min(this.wrapWidth * PANGO_SCALE, extents.width + xpad * 2);
			layout.setWidth(Math.min(extents.width, width));
			layout.setWrap(this.wrapMode);
		}
		if (isSelected && this.getRequestMode() === 'height-for-width') {
			layout.setHeight(-1);
			layout.setEllipsize('none');
		} else {
			if (fixedHeight < 0) fixedHeight = this.unselectedHeight;
			if (fixedHeight > 0) layout.setHeight((fixedHeight - ypad * 2) * PANGO_SCALE);
			const extents = layout.getExtents();
			if (cellArea !== null) {
				const height = (cellArea.height - ypad * 2) * PANGO_SCALE;
				layout.setHeight(Math.min(extents.height, height));
			} else {
				layout.setHeight(extents.height);
			}
		}
		return layout;
	}
}

// xfdesktop-cell-renderer-icon-label.c xfdesktop_cell_renderer_icon_label_new
export function xfdesktopCellRendererIconLabelNew(): XfdesktopCellRendererIconLabel {
	return new XfdesktopCellRendererIconLabel();
}

/**
 * A fixed-pitch measurer: every character is charWidth wide and lines are
 * lineHeight tall, breaking after spaces in word modes and anywhere in char
 * mode. A height limit with ellipsis keeps at least one line, as Pango does.
 * Tests use it, and it is the fallback where no DOM is available.
 */
export function fixedPitchMeasurer(charWidth = 8, lineHeight = 16): PangoMeasurer {
	const lines = (spec: Readonly<PangoLayoutSpec>): string[] => {
		const result: string[] = [];
		const maxChars = spec.width < 0 ? Infinity : Math.max(1, Math.floor(spec.width / PANGO_SCALE / charWidth));
		for (const paragraph of spec.text.split('\n')) {
			let line = '';
			const words = spec.wrap === 'char' ? [...paragraph] : paragraph.split(/(?<= )/u);
			for (const word of words) {
				if ([...(line + word).trimEnd()].length <= maxChars) { line += word; continue; }
				if (line) result.push(line.trimEnd());
				let rest = [...word];
				while (rest.length > maxChars) {
					result.push(rest.slice(0, maxChars).join(''));
					rest = rest.slice(maxChars);
				}
				line = rest.join('');
			}
			result.push(line.trimEnd());
		}
		return result;
	};
	return {
		logicalExtents(spec) {
			let all = lines(spec);
			if (spec.ellipsize !== 'none' && spec.height >= 0) {
				all = all.slice(0, Math.max(1, Math.floor(spec.height / PANGO_SCALE / lineHeight)));
			} else if (spec.ellipsize !== 'none' && spec.height < -1) {
				all = all.slice(0, -spec.height);
			}
			const widest = Math.max(0, ...all.map(line => [...line].length)) * charWidth;
			const width = spec.width < 0 ? widest : Math.min(widest, spec.width / PANGO_SCALE);
			return { x: 0, y: 0, width: Math.round(width * PANGO_SCALE), height: all.length * lineHeight * PANGO_SCALE };
		},
		approximateCharWidth() {
			return charWidth * PANGO_SCALE;
		},
	};
}
