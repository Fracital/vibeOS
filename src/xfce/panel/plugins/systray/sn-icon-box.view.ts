// xfce4-panel e801d6e2, plugins/systray/sn-icon-box.c, widget half.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
import { GtkContainer, GtkImage, type GtkWidget } from '../../../../vgtk/index.ts';
import type { SnConfig } from './sn-config.ts';
import type { SnIconBoxState, SnIconImage } from './sn-icon-box.ts';

export class SnIconBoxView extends GtkContainer {
	private icon: GtkImage | null;
	private overlay: GtkImage | null;

	// sn_icon_box_init and sn_icon_box_new: no window, not focusable, both
	// images parented and shown
	constructor(private readonly config: SnConfig) {
		super({visible: true, name: 'sn-button-box', 'can-focus': false});
		Object.assign(this.element.style, {position: 'relative', boxSizing: 'border-box', flex: '1 1 auto', alignSelf: 'stretch'});
		this.icon = new GtkImage({visible: true});
		this.overlay = new GtkImage({visible: true});
		// z-order depends on forall order: the overlay is drawn first and
		// the icon on top of it
		for (const image of [this.overlay, this.icon]) {
			Object.assign(image.element.style, {position: 'absolute', inset: '0', margin: 'auto'});
			this.add(image);
		}
		this.updateSize();
	}

	// sn_icon_box_child_type is GTK_TYPE_WIDGET; sn_icon_box_forall
	forall(callback: (child: GtkWidget) => void): void {
		if (this.overlay !== null) callback(this.overlay);
		if (this.icon !== null) callback(this.icon);
	}

	override remove(child: GtkWidget): void {
		if (child === this.icon) {
			super.remove(child);
			this.icon = null;
		} else if (child === this.overlay) {
			super.remove(child);
			this.overlay = null;
		}
		this.queueResize();
	}

	private static apply(image: GtkImage | null, state: SnIconImage | null): void {
		if (image === null) return;
		// gtk_image_clear, then gtk_image_set_from_surface
		image.setProperty('src', state?.url ?? '');
		image.setProperty('pixel-size', state ? state.size : -1);
		image.setProperty('symbolic', state?.symbolic ?? false);
	}

	iconChanged(state: SnIconBoxState): void {
		SnIconBoxView.apply(this.icon, state.icon);
		SnIconBoxView.apply(this.overlay, state.overlay);
		this.updateSize();
	}

	// sn_icon_box_get_preferred_size: gtk_image_get_pixbuf returns NULL for
	// a surface image, so both minimum and natural size are the configured
	// icon size in each direction
	private updateSize(): void {
		const iconSize = this.config.getIconSize();
		this.element.style.minWidth = iconSize + 'px';
		this.element.style.minHeight = iconSize + 'px';
	}

	override getPreferredWidth() { return this.getPreferredSize(true); }
	override getPreferredHeight() { return this.getPreferredSize(false); }
	getPreferredSize(_horizontal: boolean): {minimum: number; natural: number} {
		const iconSize = this.config.getIconSize();
		return {minimum: iconSize, natural: iconSize};
	}

	// sn_icon_box_size_allocate: both images get the whole allocation,
	// which the absolutely positioned images fill
	override sizeAllocate(allocation: {x: number; y: number; width: number; height: number}): void {
		super.sizeAllocate(allocation);
	}
}
