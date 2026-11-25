// xfce4-panel e801d6e2, panel/panel-window.c.
// Geometry subset. Copyright (C) 2009-2010 Nick Schermer <nick@xfce.org>; GPL-2.0-or-later.
// Pending: properties, lifecycle, sizing requests, autohide, plugin signals,
// input, menus and monitor updates. X11 filters and Wayland layer shell omitted.

export interface Rectangle {
	x: number;
	y: number;
	width: number;
	height: number;
}

export enum SnapPosition {
	None, E, NE, EC, SE, W, NW, WC, SW, NC, SC, N, S
}

export enum AutohideBehavior {
	Never, Intelligently, Always
}

export enum StrutsEdge {
	None, Left, Right, Top, Bottom
}

export enum PanelBorders {
	None = 0, Left = 1, Right = 2, Top = 4, Bottom = 8
}

enum EdgeGravity {
	None, Start, Center, End
}

const snapDistance = 10;
export const handleSizeTotal = 13;
const clamp = (value: number, low: number, high: number): number =>
	value > high ? high : value < low ? low : value;

export class PanelWindow {
	snapPosition = SnapPosition.None;
	baseX = -1;
	baseY = -1;
	area: Rectangle = { x: 0, y: 0, width: 0, height: 0 };
	alloc: Rectangle = { x: 0, y: 0, width: 0, height: 0 };
	mode = 0;
	length = 0.10;
	autohideBehavior = AutohideBehavior.Never;
	strutsEnabled = true;
	positionLocked = false;
	lengthAdjust = true;
	grabTime = 0;
	grabX = 0;
	grabY = 0;

	getPositionProperty(): string {
		return 'p=' + this.snapPosition + ';x=' + this.baseX + ';y=' + this.baseY;
	}

	// panel_window_motion_notify_event, Broadway seat-grab path (77ccfb0).
	motionNotifyEvent(pointerX: number, pointerY: number): boolean {
		if (this.grabTime === 0) return false;
		const windowX = clamp(pointerX - this.grabX, this.area.x, this.area.x + this.area.width - this.alloc.width);
		const windowY = clamp(pointerY - this.grabY, this.area.y, this.area.y + this.area.height - this.alloc.height);
		this.grabX = clamp(pointerX - windowX, 0, this.alloc.width);
		this.grabY = clamp(pointerY - windowY, 0, this.alloc.height);
		this.baseX = windowX + Math.trunc(this.alloc.width / 2);
		this.baseY = windowY + Math.trunc(this.alloc.height / 2);
		this.alloc.x = windowX;
		this.alloc.y = windowY;
		this.snapPosition = this.getSnapPosition();
		return true;
	}

	buttonPressEvent(button: number, modifiers: boolean, x: number, y: number, time: number): boolean {
		if (button !== 1 || modifiers || this.positionLocked || this.grabTime !== 0) return false;
		this.grabTime = time || 1;
		this.grabX = x;
		this.grabY = y;
		return true;
	}

	buttonReleaseEvent(): boolean {
		if (this.grabTime === 0) return false;
		this.grabTime = 0;
		return true;
	}

	getPreferredWidth(child: { minimum: number; natural: number }) {
		let extra = !this.positionLocked && this.horizontal ? 2 * handleSizeTotal : 0;
		const borders = this.screenUpdateBorders();
		if (borders & PanelBorders.Left) extra++;
		if (borders & PanelBorders.Right) extra++;
		let minimum = child.minimum + extra;
		let natural = child.natural + extra;
		if (this.horizontal) {
			if (!this.lengthAdjust) minimum = natural = extra;
			const length = Math.trunc(this.area.width * this.length);
			minimum = clamp(minimum, length, this.area.width);
			natural = clamp(natural, length, this.area.width);
		}
		return { minimum, natural };
	}

	getPreferredHeight(child: { minimum: number; natural: number }) {
		let extra = !this.positionLocked && !this.horizontal ? 2 * handleSizeTotal : 0;
		const borders = this.screenUpdateBorders();
		if (borders & PanelBorders.Top) extra++;
		if (borders & PanelBorders.Bottom) extra++;
		let minimum = child.minimum + extra;
		let natural = child.natural + extra;
		if (!this.horizontal) {
			if (!this.lengthAdjust) minimum = natural = extra;
			const length = Math.trunc(this.area.height * this.length);
			minimum = clamp(minimum, length, this.area.height);
			natural = clamp(natural, length, this.area.height);
		}
		return { minimum, natural };
	}

	childAllocation(): Rectangle {
		const child = { x: 0, y: 0, width: this.alloc.width, height: this.alloc.height };
		const borders = this.screenUpdateBorders();
		if (borders & PanelBorders.Left) { child.x++; child.width--; }
		if (borders & PanelBorders.Top) { child.y++; child.height--; }
		if (borders & PanelBorders.Right) child.width--;
		if (borders & PanelBorders.Bottom) child.height--;
		if (!this.positionLocked) {
			if (this.horizontal) { child.x += handleSizeTotal; child.width -= 2 * handleSizeTotal; }
			else { child.y += handleSizeTotal; child.height -= 2 * handleSizeTotal; }
		}
		return child;
	}

	get horizontal(): boolean {
		return this.mode === 0;
	}

	// PROP_POSITION in panel_window_set_property.
	setPosition(value: string): boolean {
		const match = /^p=\s*([+-]?\d+);x=\s*([+-]?\d+);y=\s*([+-]?\d+)/.exec(value);
		if (!match) return false;
		this.snapPosition = clamp(Number(match[1]), SnapPosition.None, SnapPosition.S);
		this.baseX = Math.max(Number(match[2]), 0);
		this.baseY = Math.max(Number(match[3]), 0);
		return true;
	}

	sizeAllocateSetXy(windowWidth: number, windowHeight: number): Rectangle {
		const area = this.area;
		let x = 0;
		let y = 0;
		switch (this.snapPosition) {
			case SnapPosition.None:
			case SnapPosition.N:
			case SnapPosition.S:
				x = clamp(this.baseX - Math.trunc(windowWidth / 2), area.x, area.x + area.width - windowWidth);
				break;
			case SnapPosition.W:
			case SnapPosition.NW:
			case SnapPosition.WC:
			case SnapPosition.SW:
				x = area.x;
				break;
			case SnapPosition.E:
			case SnapPosition.NE:
			case SnapPosition.EC:
			case SnapPosition.SE:
				x = area.x + area.width - windowWidth;
				break;
			case SnapPosition.NC:
			case SnapPosition.SC:
				x = area.x + Math.trunc((area.width - windowWidth) / 2);
				break;
		}
		switch (this.snapPosition) {
			case SnapPosition.None:
			case SnapPosition.E:
			case SnapPosition.W:
				y = clamp(this.baseY - Math.trunc(windowHeight / 2), area.y, area.y + area.height - windowHeight);
				break;
			case SnapPosition.NE:
			case SnapPosition.NW:
			case SnapPosition.NC:
			case SnapPosition.N:
				y = area.y;
				break;
			case SnapPosition.SE:
			case SnapPosition.SW:
			case SnapPosition.SC:
			case SnapPosition.S:
				y = area.y + area.height - windowHeight;
				break;
			case SnapPosition.EC:
			case SnapPosition.WC:
				y = area.y + Math.trunc((area.height - windowHeight) / 2);
				break;
		}
		return { x, y, width: windowWidth, height: windowHeight };
	}

	screenStrutsEdge(): StrutsEdge {
		if (this.autohideBehavior !== AutohideBehavior.Never || !this.strutsEnabled)
			return StrutsEdge.None;
		switch (this.snapPosition) {
			case SnapPosition.None: return StrutsEdge.None;
			case SnapPosition.E:
			case SnapPosition.EC: return this.horizontal ? StrutsEdge.None : StrutsEdge.Right;
			case SnapPosition.NE: return this.horizontal ? StrutsEdge.Top : StrutsEdge.Right;
			case SnapPosition.SE: return this.horizontal ? StrutsEdge.Bottom : StrutsEdge.Right;
			case SnapPosition.W:
			case SnapPosition.WC: return this.horizontal ? StrutsEdge.None : StrutsEdge.Left;
			case SnapPosition.NW: return this.horizontal ? StrutsEdge.Top : StrutsEdge.Left;
			case SnapPosition.SW: return this.horizontal ? StrutsEdge.Bottom : StrutsEdge.Left;
			case SnapPosition.NC:
			case SnapPosition.N: return this.horizontal ? StrutsEdge.Top : StrutsEdge.None;
			case SnapPosition.SC:
			case SnapPosition.S: return this.horizontal ? StrutsEdge.Bottom : StrutsEdge.None;
		}
		return StrutsEdge.None;
	}

	screenUpdateBorders(): PanelBorders {
		let borders = PanelBorders.None;
		const { Left, Right, Top, Bottom } = PanelBorders;
		switch (this.snapPosition) {
			case SnapPosition.None: borders = Top | Bottom | Left | Right; break;
			case SnapPosition.E:
			case SnapPosition.EC: borders = Top | Bottom | Left; break;
			case SnapPosition.W:
			case SnapPosition.WC: borders = Top | Bottom | Right; break;
			case SnapPosition.N:
			case SnapPosition.NC: borders = Bottom | Left | Right; break;
			case SnapPosition.S:
			case SnapPosition.SC: borders = Top | Left | Right; break;
			case SnapPosition.NE: borders = Bottom | Left; break;
			case SnapPosition.SE: borders = Left | Top; break;
			case SnapPosition.NW: borders = Right | Bottom; break;
			case SnapPosition.SW: borders = Right | Top; break;
		}
		if (this.length === 1)
			borders &= ~(this.horizontal ? Left | Right : Top | Bottom);
		return borders;
	}

	static snapEdgeGravity(value: number, start: number, end: number): EdgeGravity {
		if (value >= start && value <= start + snapDistance) return EdgeGravity.Start;
		if (value <= end && value >= end - snapDistance) return EdgeGravity.End;
		const center = start + Math.trunc((end - start) / 2);
		if (value >= center - 10 && value <= center + snapDistance) return EdgeGravity.Center;
		return EdgeGravity.None;
	}

	getSnapPosition(): SnapPosition {
		const alloc = { ...this.alloc };
		const borders = this.screenUpdateBorders();
		const { Left, Right, Top, Bottom } = PanelBorders;
		if (!(borders & Top) && borders & Bottom) alloc.height++;
		else if (borders & Top && !(borders & Bottom)) {
			alloc.y--;
			alloc.height++;
		}
		if (!(borders & Left) && borders & Right) alloc.width++;
		else if (borders & Left && !(borders & Right)) {
			alloc.x--;
			alloc.width++;
		}
		const horz = PanelWindow.snapEdgeGravity(alloc.x, this.area.x, this.area.x + this.area.width - alloc.width);
		const vert = PanelWindow.snapEdgeGravity(alloc.y, this.area.y, this.area.y + this.area.height - alloc.height);
		if (horz === EdgeGravity.Start) return SnapPosition.W + vert;
		if (horz === EdgeGravity.End) return SnapPosition.E + vert;
		if (horz === EdgeGravity.Center && vert === EdgeGravity.Start) return SnapPosition.NC;
		if (horz === EdgeGravity.Center && vert === EdgeGravity.End) return SnapPosition.SC;
		if (horz === EdgeGravity.None && vert === EdgeGravity.Start) return SnapPosition.N;
		if (horz === EdgeGravity.None && vert === EdgeGravity.End) return SnapPosition.S;
		return SnapPosition.None;
	}
}
