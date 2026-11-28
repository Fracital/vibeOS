// xfce4-panel e801d6e2, libxfce4panel/xfce-panel-image.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. XfcePanelImage (deprecated since 4.18.1, kept for
// external plugins) as a DOM-free model. A GdkPixbuf is a PanelPixbuf
// descriptor; gdk_pixbuf_scale_simple yields the target dimensions and the
// view resamples the same URL. The source loader is injected because icon
// lookup is a worker service (xfce_panel_pixbuf_from_source_at_size).
import { GObject } from '../../../vgtk/object.ts';

// design limit for the panel, to reduce the uncached pixbuf size
export const MAX_PIXBUF_SIZE = 128;

export interface PanelPixbuf {
	width: number;
	height: number;
	url?: string;
}

export type PanelImageSourceLoader = (source: string, width: number, height: number) => PanelPixbuf | null;

// gtk_widget_style_get (focus-line-width, focus-padding) of the parent
// GtkButton; GTK 3.24 defaults are 1 and 1
export interface PanelImageParent {
	isButton: boolean;
	canFocus: boolean;
	focusLineWidth?: number;
	focusPadding?: number;
}

// xfce_panel_image_scale_pixbuf
export function xfcePanelImageScalePixbuf(source: PanelPixbuf, destWidth: number, destHeight: number): PanelPixbuf | null {
	// we fail on invalid sizes
	if (destWidth <= 0 || destHeight <= 0) return null;

	const sourceWidth = source.width;
	const sourceHeight = source.height;

	// check if we need to scale
	if (sourceWidth <= destWidth && sourceHeight <= destHeight) return source;

	// calculate the new dimensions
	const ratio = Math.min(destWidth / sourceWidth, destHeight / sourceHeight);

	// rint rounds half to even
	const rint = (value: number) => {
		const floor = Math.floor(value), diff = value - floor;
		if (diff !== 0.5) return Math.round(value);
		return floor % 2 === 0 ? floor : floor + 1;
	};
	return { ...source, width: Math.max(rint(sourceWidth * ratio), 1), height: Math.max(rint(sourceHeight * ratio), 1) };
}

export class XfcePanelImage extends GObject {
	// struct _XfcePanelImagePrivate, as set by xfce_panel_image_init
	private readonly priv = {
		// pixbuf set by the user
		pixbuf: null as PanelPixbuf | null,
		// internal cached pixbuf (resized)
		cache: null as PanelPixbuf | null,
		// source name
		source: null as string | null,
		// fixed size
		size: -1,
		// whether we round to fixed icon sizes
		forceIconSizes: false,
		// cached width and height
		width: -1,
		height: -1,
		// idle load timeout
		idleLoadId: undefined as ReturnType<typeof setTimeout> | undefined,
	};

	allocation = { x: 0, y: 0, width: 0, height: 0 };
	sensitive = true;
	parentWidget?: PanelImageParent;
	sourceLoader?: PanelImageSourceLoader;
	// gtk_widget_queue_resize and gtk_widget_queue_draw
	queueResize: () => void = () => {};
	queueDraw: () => void = () => {};

	// xfce_panel_image_new, _new_from_pixbuf and _new_from_source
	constructor(properties: { source?: string | null; pixbuf?: PanelPixbuf | null; size?: number } = {}) {
		super({});
		if (properties.pixbuf !== undefined) this.setFromPixbuf(properties.pixbuf);
		if (properties.source !== undefined) {
			if (properties.source === '') throw Error('xfce_panel_image_new_from_source: empty source');
			this.setFromSource(properties.source);
		}
		if (properties.size !== undefined) this.setSize(properties.size);
	}

	// xfce_panel_image_get_property
	override getProperty<T>(name: string): T {
		switch (name) {
			case 'source': return this.priv.source as T;
			case 'pixbuf': return this.priv.pixbuf as T;
			case 'size': return this.priv.size as T;
		}
		return super.getProperty<T>(name);
	}

	// xfce_panel_image_set_property
	override setProperty(name: string, value: unknown): void {
		switch (name) {
			case 'source': this.setFromSource(value == null ? null : String(value)); return;
			case 'pixbuf': this.setFromPixbuf((value ?? null) as PanelPixbuf | null); return;
			case 'size': this.setSize(Number(value)); return;
		}
		super.setProperty(name, value);
	}

	// xfce_panel_image_finalize
	override dispose(): void {
		this.clear();
		super.dispose();
	}

	// xfce_panel_image_padding_correction (GTK_BUTTON_SIZING_FIX): when
	// can_focus is false, GtkButton allocates more than requested
	private paddingCorrection(): number {
		const parent = this.parentWidget;
		if (parent && parent.isButton && !parent.canFocus) return ((parent.focusLineWidth ?? 1) + (parent.focusPadding ?? 1)) * 2;
		return 0;
	}

	// xfce_panel_image_get_preferred_width
	getPreferredWidth(): { minimum: number; natural: number } {
		const priv = this.priv;
		let width: number;
		if (priv.size > 0) width = priv.size;
		else if (priv.pixbuf !== null) width = priv.pixbuf.width;
		else width = this.allocation.width;

		width -= this.paddingCorrection();
		width = Math.max(width, 0);

		return { minimum: priv.size > 0 ? width : 0, natural: width };
	}

	// xfce_panel_image_get_preferred_height
	getPreferredHeight(): { minimum: number; natural: number } {
		const priv = this.priv;
		let height: number;
		if (priv.size > 0) height = priv.size;
		else if (priv.pixbuf !== null) height = priv.pixbuf.height;
		else height = this.allocation.height;

		height -= this.paddingCorrection();
		height = Math.max(height, 0);

		return { minimum: priv.size > 0 ? height : 0, natural: height };
	}

	// xfce_panel_image_size_allocate
	sizeAllocate(allocation: { x: number; y: number; width: number; height: number }): void {
		const priv = this.priv;
		this.allocation = { ...allocation };

		// check if the available size changed
		if ((priv.pixbuf !== null || priv.source !== null)
			&& allocation.width > 0 && allocation.height > 0
			&& (allocation.width !== priv.width || allocation.height !== priv.height)) {
			// store the new size
			priv.width = allocation.width;
			priv.height = allocation.height;

			// free cache
			priv.cache = null;

			if (priv.pixbuf === null) {
				// delay icon loading
				clearTimeout(priv.idleLoadId);
				priv.idleLoadId = setTimeout(() => {
					this.load();
					this.loadDestroy();
				}, 0);
			} else {
				// directly render pixbufs
				this.load();
			}
		}
	}

	// xfce_panel_image_draw: the cached pixbuf centered in the allocation;
	// insensitive images go through gtk_icon_info_load_icon of the theme
	draw(): { x: number; y: number; pixbuf: PanelPixbuf; insensitive: boolean } | null {
		const priv = this.priv;
		const pixbuf = priv.cache;
		if (pixbuf === null) return null;

		// position
		const destX = Math.trunc((priv.width - pixbuf.width) / 2);
		const destY = Math.trunc((priv.height - pixbuf.height) / 2);
		return { x: destX, y: destY, pixbuf, insensitive: !this.sensitive };
	}

	// xfce_panel_image_style_updated; force is the force-gtk-icon-sizes style property
	styleUpdated(force = false): void {
		const priv = this.priv;

		// update if needed
		if (priv.forceIconSizes !== force) {
			priv.forceIconSizes = force;
			if (priv.size > 0) this.queueResize();
		}

		// update the icon if we have an icon-name source and size is not set
		if (priv.source !== null && !priv.source.startsWith('/') && priv.size <= 0) {
			// unset the size to force an update
			priv.width = priv.height = -1;
			this.queueResize();
		}
	}

	// xfce_panel_image_load
	private load(): boolean {
		const priv = this.priv;
		let destW = priv.width;
		let destH = priv.height;

		if (priv.forceIconSizes && destW < 32 && destW === destH) {
			// hardcoded values for convienence, above 32 pixels svg icons will kick in
			if (destW > 16 && destW < 22) destW = 16;
			else if (destW > 22 && destW < 24) destW = 22;
			else if (destW > 24) destW = 24;

			destH = destW;
		}

		if (priv.pixbuf !== null) {
			// use the pixbuf set by the user, scale the icon to the correct size
			priv.cache = xfcePanelImageScalePixbuf(priv.pixbuf, destW, destH);
		} else if (priv.source !== null) {
			priv.cache = this.sourceLoader?.(priv.source, destW, destH) ?? null;
		}

		if (priv.cache !== null) this.queueDraw();

		return false;
	}

	// xfce_panel_image_load_destroy
	private loadDestroy(): void {
		this.priv.idleLoadId = undefined;
	}

	// xfce_panel_image_set_from_pixbuf
	setFromPixbuf(pixbuf: PanelPixbuf | null): void {
		this.clear();

		// set the new pixbuf, scale it to the maximum size if needed
		this.priv.pixbuf = pixbuf === null ? null : xfcePanelImageScalePixbuf(pixbuf, MAX_PIXBUF_SIZE, MAX_PIXBUF_SIZE);

		this.queueResize();
	}

	// xfce_panel_image_set_from_source
	setFromSource(source: string | null): void {
		if (source === '') return;

		this.clear();

		this.priv.source = source;

		this.queueResize();
	}

	// xfce_panel_image_set_size
	setSize(size: number): void {
		if (this.priv.size !== size) {
			this.priv.size = size;
			this.queueResize();
		}
	}

	// xfce_panel_image_get_size
	getSize(): number {
		return this.priv.size;
	}

	// xfce_panel_image_clear
	clear(): void {
		const priv = this.priv;
		clearTimeout(priv.idleLoadId);
		priv.idleLoadId = undefined;
		priv.source = null;

		priv.pixbuf = null;
		priv.cache = null;

		// reset values
		priv.width = -1;
		priv.height = -1;
	}
}
