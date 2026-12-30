// The Move and Resize entries of xfwm4's window menu (events.c menu_callback () ->
// clientMove () and clientResize (c, CORNER_BOTTOM_RIGHT)). xfwm4 grabs the pointer and the
// keyboard: the window follows the pointer with no button held, the arrow keys move it by 16
// px or resize it by 10 px (moveresize.c), a click or Return ends the operation and Escape puts
// the window back. A page cannot warp the pointer to the window, so the window follows the
// pointer's motion from where it was when the operation started.

import {tryGrabKeyboard} from './xfwmKeyboardGrab';
import {keyboardResizeIncrement} from './xfwmGeometry';

export type MoveResizeHandle =
	| 'bottom-right'
	| 'bottom-left'
	| 'top-right'
	| 'top-left'
	| 'left'
	| 'right'
	| 'top'
	| 'bottom';
export type ResizeEdge = MoveResizeHandle;

// edgeGetPart() in xfwm4 events.c: corners occupy a third of each side
// (at least 50 pixels); elsewhere use the nearest normalized side.
export const easyResizeEdge = (width: number, height: number, x: number, y: number): ResizeEdge => {
	const cx = Math.max(Math.trunc(width / 3), 50);
	const cy = Math.max(Math.trunc(height / 3), 50);
	const dx = Math.max(0, Math.min(x, width - x));
	const dy = Math.max(0, Math.min(y, height - y));
	const horizontal = x < width / 2 ? 'left' : 'right';
	const vertical = y < height / 2 ? 'top' : 'bottom';
	if(dx < cx && dy < cy)return `${vertical}-${horizontal}`;
	return Math.trunc(dx / cx) < Math.trunc(dy / cy) ? horizontal : vertical;
};


export interface Bounds {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface MoveResizeTarget {
	element: HTMLElement;
	bounds(): Bounds;
	apply(bounds: Bounds): void;
	minWidth: number;
	minHeight: number;
	constrainWidth?(width: number): number;
	constrainHeight?(height: number): number;
	widthInc?: number;
	heightInc?: number;
	finish(): void;
}

// moveresize.c: key_move is 16, and a resize steps by 10 for windows without size increments.
const moveStep = 16;
const cursors: Record<MoveResizeHandle, string> = {
	'bottom-right': 'se-resize',
	'bottom-left': 'sw-resize',
	'top-right': 'ne-resize',
	'top-left': 'nw-resize',
	left: 'w-resize',
	right: 'e-resize',
	top: 'n-resize',
	bottom: 's-resize',
};
const arrows: Record<string, [number, number]> = {
	ArrowLeft: [-1, 0],
	ArrowRight: [1, 0],
	ArrowUp: [0, -1],
	ArrowDown: [0, 1],
};

let cancelCurrent: (() => void) | null = null;

export const startMoveResize = (target: MoveResizeTarget, mode: 'move' | 'resize'): void => {
	cancelCurrent?.();
	const unlock = tryGrabKeyboard('move-resize');
	if(!unlock)return;
	const original = target.bounds();
	let handle: MoveResizeHandle = 'bottom-right';
	let start = original;
	let anchor: { x: number; y: number } | null = null;
	let pendingPoint: { x: number; y: number } | null = null;
	let moveRaf = 0;
	// The shield takes every click while the operation runs, as xfwm4's pointer grab does, so
	// the click that ends it never reaches a window below. It exists only during the operation.
	const shield = document.createElement('div');
	shield.className = 'vo-moveresize-shield';
	shield.dataset.mode = mode;
	shield.style.cursor = mode === 'move' ? 'move' : cursors[handle];
	document.body.append(shield);

	const resized = (base: Bounds, dx: number, dy: number): Bounds => {
		let { left, top, width, height } = base;
		const cw = (size: number) => target.constrainWidth?.(size) ?? Math.max(target.minWidth, size);
		const ch = (size: number) => target.constrainHeight?.(size) ?? Math.max(target.minHeight, size);
		if (handle.includes('right')) width = cw(width + dx);
		if (handle.includes('bottom')) height = ch(height + dy);
		if (handle.includes('left')) {
			const next = cw(width - dx);
			left += width - next;
			width = next;
		}
		if (handle.includes('top')) {
			const next = ch(height - dy);
			top += height - next;
			height = next;
		}
		return { left, top, width, height };
	};
	const cancelPendingMove = (): void => {
		if (moveRaf) {
			window.cancelAnimationFrame(moveRaf);
			moveRaf = 0;
		}
		pendingPoint = null;
	};
	const flushPendingMove = (): void => {
		if (moveRaf) {
			window.cancelAnimationFrame(moveRaf);
			moveRaf = 0;
		}
		if (!pendingPoint || !anchor || !target.element.isConnected) {
			pendingPoint = null;
			return;
		}
		const dx = pendingPoint.x - anchor.x;
		const dy = pendingPoint.y - anchor.y;
		pendingPoint = null;
		if (mode === 'move') target.apply({ ...start, left: start.left + dx, top: start.top + dy });
		else target.apply(resized(start, dx, dy));
	};
	const rebase = (): void => {
		cancelPendingMove();
		start = target.bounds();
		anchor = null;
	};
	const swallow = (event: Event): void => {
		event.preventDefault();
		event.stopPropagation();
	};
	const end = (restore: boolean): void => {
		if (cancelCurrent !== cancel) return;
		cancelCurrent = null;
		if (restore) cancelPendingMove();
		else flushPendingMove();
		unlock();
		shield.remove();
		window.removeEventListener('keydown', keydown, true);
		window.removeEventListener('keyup', swallow, true);
		window.removeEventListener('blur', blur);
		window.removeEventListener('pointercancel', cancelOp, true);
		document.removeEventListener('visibilitychange', onVisibilityChange);
		if (!target.element.isConnected) return;
		if (restore) target.apply(original);
		target.finish();
	};
	const cancel = (): void => end(true);
	const cancelOp = (): void => end(false);
	const onVisibilityChange = (): void => {
		if (document.hidden) end(false);
	};
	const keydown = (event: KeyboardEvent): void => {
		swallow(event);
		if (!target.element.isConnected) return end(false);
		const arrow = arrows[event.key];
		if (arrow) {
			const [x, y] = arrow;
			const now = target.bounds();
			if (mode === 'move') {
				target.apply({ ...now, left: now.left + x * moveStep, top: now.top + y * moveStep });
			} else {
				// moveresize.c: an arrow along the axis of the side being resized moves that side;
				// any other arrow first switches the resize to the side it points to.
				const sameAxis = x !== 0 ? handle === 'left' || handle === 'right' : handle === 'top' || handle === 'bottom';
				if (sameAxis) target.apply(resized(now, x * keyboardResizeIncrement(target.widthInc ?? 1), y * keyboardResizeIncrement(target.heightInc ?? 1)));
				else {
					handle = x < 0 ? 'left' : x > 0 ? 'right' : y < 0 ? 'top' : 'bottom';
					shield.style.cursor = cursors[handle];
				}
			}
			rebase();
			return;
		}
		if (event.key === 'Escape') end(true);
		else if (event.key === 'Enter' || event.key === ' ') end(false);
	};
	const blur = (): void => end(false);
	shield.addEventListener('pointermove', (event) => {
		if (!target.element.isConnected) return end(false);
		if (!anchor) {
			anchor = { x: event.clientX, y: event.clientY };
			return;
		}
		pendingPoint = { x: event.clientX, y: event.clientY };
		if (!moveRaf) {
			moveRaf = window.requestAnimationFrame(flushPendingMove);
		}
	});
	shield.addEventListener('pointerdown', (event) => {
		swallow(event);
		end(false);
	});
	shield.addEventListener('contextmenu', swallow);
	window.addEventListener('keydown', keydown, true);
	window.addEventListener('keyup', swallow, true);
	window.addEventListener('blur', blur);
	window.addEventListener('pointercancel', cancelOp, true);
	document.addEventListener('visibilitychange', onVisibilityChange);
	cancelCurrent = cancel;
};
