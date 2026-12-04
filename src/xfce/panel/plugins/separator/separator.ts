// xfce4-panel e801d6e2, plugins/separator/separator.c.
// Copyright (c) 2005-2007 Jasper Huijsmans <jasper@xfce.org>.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. GObject properties map to fields and setProperty;
// draw returns the cairo primitives as filled boxes for the view.
export enum SeparatorStyle { Transparent, Separator, Handle, Dots, Wrap }

export const SEPARATOR_MIN_SIZE = 1;
export const SEPARATOR_DEFAULT_SIZE = 8;
export const SEPARATOR_MAX_SIZE = 0xffffffff;
const DOTS_OFFSET = 4;
const DOTS_SIZE = 3;
const HANDLE_SIZE = 4;

export interface SeparatorMark {
	x: number;
	y: number;
	width: number;
	height: number;
	round?: boolean;
	alpha?: number;
}

// one xfconf write produced by a bidirectional property binding
export interface PropertyWrite { key: string; value: boolean | number; type: 'b' | 'u' }

export class SeparatorPlugin {
	// separator_plugin_init
	style = SeparatorStyle.Separator;
	expand = false;
	size = SEPARATOR_DEFAULT_SIZE;

	constructor(private readonly queueDraw: () => void = () => {}, private readonly queueResize: () => void = () => {}) {}

	setStyle(value: SeparatorStyle): void {
		this.setProperty('style', value);
	}

	// separator_plugin_get_property
	getProperty(name: string): boolean | number | undefined {
		if (name === 'style') return this.style;
		if (name === 'expand') return this.expand;
		if (name === 'size') return this.size;
		return undefined;
	}

	// separator_plugin_set_property: the 4.8 wrap style maps to the
	// default style; expand and size re-run size_changed.
	setProperty(name: string, value: unknown): void {
		switch (name) {
			case 'style':
				this.style = Number(value) as SeparatorStyle;
				if (this.style === SeparatorStyle.Wrap) this.style = SeparatorStyle.Separator;
				this.queueDraw();
				break;
			case 'expand':
				this.expand = value === true;
				this.queueResize();
				break;
			case 'size':
				this.size = Number(value);
				this.queueResize();
				break;
		}
	}

	// separator_plugin_construct: panel_properties_bind copies each stored
	// property onto the object, and the object's notify writes its value
	// back. Only a changed value reaches xfconfd (xfconf-cache.c drops
	// equal writes), so a stored wrap style 4 is rewritten as 1.
	construct(properties: Record<string, unknown>): PropertyWrite[] {
		const writes: PropertyWrite[] = [];
		const bound: [string, 'b' | 'u'][] = [['style', 'u'], ['expand', 'b'], ['size', 'u']];
		for (const [key, type] of bound) {
			const stored = properties[key];
			// XfcePanelPlugin notifies its own "size" when the panel gives the
			// plugin its size (xfce_panel_plugin_provider_set_size), and the
			// binding reads the separator's "size", which shadows it: an
			// unset separator size is written as DEFAULT_SIZE at load
			if (key === 'size' && typeof stored !== 'number') { writes.push({ key, value: this.size, type }); continue; }
			if (type === 'b' ? typeof stored !== 'boolean' : typeof stored !== 'number') continue;
			this.setProperty(key, stored);
			const value = this.getProperty(key)!;
			if (value !== stored) writes.push({ key, value, type });
		}
		return writes;
	}

	// separator_plugin_draw. The C divides gint allocations by int macros,
	// which truncates before the double assignment.
	draw(width: number, height: number, horizontal: boolean): SeparatorMark[] {
		const marks: SeparatorMark[] = [];
		switch (this.style) {
			case SeparatorStyle.Transparent:
			case SeparatorStyle.Wrap:
				break;
			case SeparatorStyle.Separator:
				// gtk_do_render_line replaces the half-alpha source with the
				// full theme foreground and strokes a 1px square-capped line
				// from (x0+0.5,y0+0.5) to (x1+0.5,y1+0.5), SEPARATOR_OFFSET 0.15.
				marks.push(horizontal
					? { x: Math.trunc((width - 1) / 2), y: Math.trunc(height * 0.15), width: 1, height: Math.trunc(height * 0.7) + 1, alpha: 0.5 }
					: { x: Math.trunc(width * 0.15), y: Math.trunc((height - 1) / 2), width: Math.trunc(width * 0.7) + 1, height: 1, alpha: 0.5 });
				break;
			case SeparatorStyle.Handle: {
				const x = Math.trunc((width - HANDLE_SIZE) / 2);
				const y = Math.trunc((height - HANDLE_SIZE) / 2);
				const half = Math.trunc(HANDLE_SIZE / 2);
				// a 1.5 wide butt-capped stroke covers 0.75 on each side
				for (let i = 0; i < 3; i++) {
					marks.push(horizontal
						? { x, y: y + i * HANDLE_SIZE - half - 0.75, width: HANDLE_SIZE, height: 1.5 }
						: { x: x + i * HANDLE_SIZE - half - 0.75, y, width: 1.5, height: HANDLE_SIZE });
				}
				break;
			}
			case SeparatorStyle.Dots: {
				let x = Math.trunc((width - DOTS_SIZE) / 2);
				let y = Math.trunc((height - DOTS_SIZE) / 2);
				let dotcount: number;
				if (horizontal) {
					dotcount = Math.max(Math.trunc(height / (DOTS_SIZE + DOTS_OFFSET)), 1);
					y = (height / dotcount - DOTS_SIZE) / 2;
				} else {
					dotcount = Math.max(Math.trunc(width / (DOTS_SIZE + DOTS_OFFSET)), 1);
					x = (width / dotcount - DOTS_SIZE) / 2;
				}
				// cairo_arc gets DOTS_SIZE / 2 in int arithmetic: radius 1
				const radius = Math.trunc(DOTS_SIZE / 2);
				for (let i = 0; i < dotcount; i++) {
					const cx = horizontal ? x : x + i * (width / dotcount) + radius;
					const cy = horizontal ? y + i * (height / dotcount) + radius : y;
					marks.push({ x: cx - radius, y: cy - radius, width: 2 * radius, height: 2 * radius, round: true });
				}
				break;
			}
		}
		return marks;
	}

	// separator_plugin_size_changed, also run by orientation_changed
	sizeChanged(size: number, horizontal: boolean) {
		const length = this.expand ? SEPARATOR_MIN_SIZE : this.size;
		return horizontal ? { width: length, height: size } : { width: size, height: length };
	}
}
