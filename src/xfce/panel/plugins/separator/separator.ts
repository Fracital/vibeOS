// xfce4-panel e801d6e2, plugins/separator/separator.c.
// Copyright (c) 2005-2007 Jasper Huijsmans <jasper@xfce.org>.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. Geometry from draw/size_changed; CSS boxes replace
// cairo primitives. Configure dialog and common plugin menu remain pending.
export enum SeparatorStyle { Transparent, Separator, Handle, Dots, Wrap }

export interface SeparatorMark {
	x: number;
	y: number;
	width: number;
	height: number;
	round?: boolean;
	alpha?: number;
}

export class SeparatorPlugin {
	style = SeparatorStyle.Separator;
	expand = false;
	size = 8;

	setStyle(value: SeparatorStyle): void {
		this.style = value === SeparatorStyle.Wrap ? SeparatorStyle.Separator : value;
	}

	draw(width: number, height: number, horizontal: boolean): SeparatorMark[] {
		const marks: SeparatorMark[] = [];
		switch (this.style) {
			case SeparatorStyle.Transparent:
			case SeparatorStyle.Wrap:
				break;
			case SeparatorStyle.Separator:
				// gtk_do_render_line replaces the half-alpha source with the
				// full theme foreground and strokes a 1px square-capped line
				// from (x0+0.5,y0+0.5) to (x1+0.5,y1+0.5).
				marks.push(horizontal
					? { x: (width - 1) / 2, y: height * 0.15, width: 1, height: height * 0.7 + 1, alpha: 1 }
					: { x: width * 0.15, y: (height - 1) / 2, width: width * 0.7 + 1, height: 1, alpha: 1 });
				break;
			case SeparatorStyle.Handle: {
				const x = (width - 4) / 2;
				const y = (height - 4) / 2;
				for (let i = 0; i < 3; i++) {
					marks.push(horizontal
						? { x, y: y + i * 4 - 2 - 0.75, width: 4, height: 1.5 }
						: { x: x + i * 4 - 2 - 0.75, y, width: 1.5, height: 4 });
				}
				break;
			}
			case SeparatorStyle.Dots: {
				let x = (width - 3) / 2;
				let y = (height - 3) / 2;
				const dotcount = Math.max(Math.trunc((horizontal ? height : width) / 7), 1);
				if (horizontal) y = (height / dotcount - 3) / 2;
				else x = (width / dotcount - 3) / 2;
				for (let i = 0; i < dotcount; i++) {
					marks.push(horizontal
						? { x: x - 1.5, y: y + i * height / dotcount, width: 3, height: 3, round: true }
						: { x: x + i * width / dotcount, y: y - 1.5, width: 3, height: 3, round: true });
				}
				break;
			}
		}
		return marks;
	}

	sizeChanged(size: number, horizontal: boolean) {
		const length = this.expand ? 1 : this.size;
		return horizontal ? { width: length, height: size } : { width: size, height: length };
	}
}
