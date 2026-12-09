// Pointer lock toggle helpers and smooth canvas virtual cursor overlay.
// Tracks the real cursor position before locking so the virtual cursor appears
// at the exact same pixel, renders custom cursor themes or crisp vector shapes
// at display refresh rate, and forwards synthetic pointer/mouse/wheel events
// to the element under the virtual cursor.

const SVG_NS = 'http://www.w3.org/2000/svg';

export const createMouseLockIconSvg = (size = 16): SVGSVGElement => {
	const svg = document.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.4');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');

	const body = document.createElementNS(SVG_NS, 'rect');
	body.setAttribute('x', '4');
	body.setAttribute('y', '1.75');
	body.setAttribute('width', '8');
	body.setAttribute('height', '12.5');
	body.setAttribute('rx', '4');

	const wheel = document.createElementNS(SVG_NS, 'line');
	wheel.setAttribute('x1', '8');
	wheel.setAttribute('y1', '4.25');
	wheel.setAttribute('x2', '8');
	wheel.setAttribute('y2', '6.75');

	svg.append(body, wheel);
	return svg;
};

export const isPointerLocked = (): boolean =>
	typeof document !== 'undefined' && document.pointerLockElement != null;

export const pointerLockTooltip = (locked: boolean): string =>
	locked ? 'Unlock mouse pointer (Esc)' : 'Lock mouse pointer';

export const togglePointerLock = (): void => {
	if (typeof document === 'undefined') return;
	if (document.pointerLockElement != null) {
		try {
			document.exitPointerLock();
		} catch { /* ignore exit failure */ }
		return;
	}
	try {
		const result = document.documentElement.requestPointerLock() as unknown;
		if (result && typeof (result as Promise<void>).catch === 'function') {
			void (result as Promise<void>).catch(() => { /* user or browser declined lock */ });
		}
	} catch { /* pointer lock unsupported or blocked */ }
};

export const onPointerLockChange = (listener: (locked: boolean) => void): (() => void) => {
	if (typeof document === 'undefined') return () => {};
	const handle = () => listener(isPointerLocked());
	document.addEventListener('pointerlockchange', handle);
	document.addEventListener('pointerlockerror', handle);
	return () => {
		document.removeEventListener('pointerlockchange', handle);
		document.removeEventListener('pointerlockerror', handle);
	};
};

export const createMouseLockDomButton = (): { element: HTMLButtonElement; destroy: () => void } => {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'vo-pointer-lock-btn';
	button.setAttribute('aria-label', pointerLockTooltip(isPointerLocked()));
	button.append(createMouseLockIconSvg(16));

	const sync = (locked: boolean): void => {
		const tip = pointerLockTooltip(locked);
		button.title = tip;
		button.setAttribute('aria-label', tip);
		button.setAttribute('aria-pressed', locked ? 'true' : 'false');
		button.classList.toggle('active', locked);
		button.classList.toggle('checked', locked);
	};
	sync(isPointerLocked());

	const onClick = (event: MouseEvent): void => {
		event.stopPropagation();
		togglePointerLock();
	};
	button.addEventListener('click', onClick);
	const offLock = onPointerLockChange(sync);

	return {
		element: button,
		destroy: () => {
			button.removeEventListener('click', onClick);
			offLock();
			button.remove();
		},
	};
};

type CursorSpec =
	| { kind: 'image'; url: string; xhot: number; yhot: number }
	| { kind: 'vector'; role: string };

const urlCursorPattern = /url\(\s*["']?([^"')]+)["']?\s*\)(?:\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?))?/;

const parseUrlCursor = (value: string): CursorSpec | null => {
	const match = urlCursorPattern.exec(value);
	if (!match) return null;
	return {
		kind: 'image',
		url: match[1],
		xhot: match[2] ? Number(match[2]) : 0,
		yhot: match[3] ? Number(match[3]) : 0,
	};
};

const normalizeRole = (keyword: string): string => {
	switch (keyword) {
		case 'pointer':
		case 'text':
		case 'ew-resize':
		case 'ns-resize':
		case 'nwse-resize':
		case 'nesw-resize':
		case 'move':
		case 'grab':
		case 'grabbing':
		case 'crosshair':
		case 'help':
		case 'not-allowed':
			return keyword;
		case 'col-resize':
			return 'ew-resize';
		case 'row-resize':
			return 'ns-resize';
		case 'all-scroll':
			return 'move';
		default:
			return 'default';
	}
};

const resolveCursorSpec = (target: Element | null): CursorSpec => {
	if (target) {
		try {
			const computed = getComputedStyle(target).cursor || '';
			const direct = parseUrlCursor(computed);
			if (direct) return direct;
			const keyword = computed.split(',').pop()?.trim() || 'default';
			const role = normalizeRole(keyword);
			const themeVal = document.documentElement.style.getPropertyValue('--vo-cursor-' + role);
			if (themeVal) {
				const themed = parseUrlCursor(themeVal);
				if (themed) return themed;
			}
			return { kind: 'vector', role };
		} catch { /* detached element */ }
	}
	const defaultVal = document.documentElement.style.getPropertyValue('--vo-cursor-default');
	if (defaultVal) {
		const themed = parseUrlCursor(defaultVal);
		if (themed) return themed;
	}
	return { kind: 'vector', role: 'default' };
};

const drawArrowCursor = (ctx: CanvasRenderingContext2D, x: number, y: number): void => {
	ctx.save();
	ctx.translate(x, y);
	ctx.beginPath();
	ctx.moveTo(0, 0);
	ctx.lineTo(0, 17);
	ctx.lineTo(4.2, 13.2);
	ctx.lineTo(7.4, 19.6);
	ctx.lineTo(10.1, 18.2);
	ctx.lineTo(6.9, 12.1);
	ctx.lineTo(12.4, 12.1);
	ctx.closePath();
	ctx.fillStyle = '#ffffff';
	ctx.strokeStyle = '#111111';
	ctx.lineWidth = 1.4;
	ctx.lineJoin = 'round';
	ctx.stroke();
	ctx.fill();
	ctx.restore();
};

const drawPointerCursor = (ctx: CanvasRenderingContext2D, x: number, y: number): void => {
	ctx.save();
	ctx.translate(x, y);
	ctx.beginPath();
	ctx.moveTo(0, 0);
	ctx.lineTo(0, 15.5);
	ctx.lineTo(3.8, 12.2);
	ctx.lineTo(6.6, 17.8);
	ctx.lineTo(9.1, 16.5);
	ctx.lineTo(6.3, 11.1);
	ctx.lineTo(11.4, 11.1);
	ctx.closePath();
	ctx.fillStyle = '#eaf2ff';
	ctx.strokeStyle = '#143866';
	ctx.lineWidth = 1.45;
	ctx.lineJoin = 'round';
	ctx.stroke();
	ctx.fill();
	ctx.restore();
};

const drawTextCursor = (ctx: CanvasRenderingContext2D, x: number, y: number): void => {
	ctx.save();
	ctx.translate(x, y);
	ctx.strokeStyle = '#111111';
	ctx.lineWidth = 3;
	ctx.lineCap = 'round';
	ctx.beginPath();
	ctx.moveTo(-3.5, -8);
	ctx.lineTo(3.5, -8);
	ctx.moveTo(0, -8);
	ctx.lineTo(0, 8);
	ctx.moveTo(-3.5, 8);
	ctx.lineTo(3.5, 8);
	ctx.stroke();

	ctx.strokeStyle = '#ffffff';
	ctx.lineWidth = 1.3;
	ctx.beginPath();
	ctx.moveTo(-3.5, -8);
	ctx.lineTo(3.5, -8);
	ctx.moveTo(0, -8);
	ctx.lineTo(0, 8);
	ctx.moveTo(-3.5, 8);
	ctx.lineTo(3.5, 8);
	ctx.stroke();
	ctx.restore();
};

const drawDoubleArrow = (ctx: CanvasRenderingContext2D, x: number, y: number, angleRad: number): void => {
	ctx.save();
	ctx.translate(x, y);
	ctx.rotate(angleRad);
	ctx.beginPath();
	ctx.moveTo(-9, 0);
	ctx.lineTo(-4.5, -4);
	ctx.lineTo(-4.5, -1.5);
	ctx.lineTo(4.5, -1.5);
	ctx.lineTo(4.5, -4);
	ctx.lineTo(9, 0);
	ctx.lineTo(4.5, 4);
	ctx.lineTo(4.5, 1.5);
	ctx.lineTo(-4.5, 1.5);
	ctx.lineTo(-4.5, 4);
	ctx.closePath();
	ctx.fillStyle = '#ffffff';
	ctx.strokeStyle = '#111111';
	ctx.lineWidth = 1.3;
	ctx.lineJoin = 'round';
	ctx.stroke();
	ctx.fill();
	ctx.restore();
};

const drawCrosshairCursor = (ctx: CanvasRenderingContext2D, x: number, y: number): void => {
	ctx.save();
	ctx.translate(x, y);
	ctx.strokeStyle = '#111111';
	ctx.lineWidth = 3;
	ctx.beginPath();
	ctx.moveTo(-8, 0);
	ctx.lineTo(8, 0);
	ctx.moveTo(0, -8);
	ctx.lineTo(0, 8);
	ctx.stroke();

	ctx.strokeStyle = '#ffffff';
	ctx.lineWidth = 1.2;
	ctx.beginPath();
	ctx.moveTo(-8, 0);
	ctx.lineTo(8, 0);
	ctx.moveTo(0, -8);
	ctx.lineTo(0, 8);
	ctx.stroke();
	ctx.restore();
};

const drawVectorCursor = (ctx: CanvasRenderingContext2D, role: string, x: number, y: number): void => {
	switch (role) {
		case 'pointer':
			drawPointerCursor(ctx, x, y);
			return;
		case 'text':
			drawTextCursor(ctx, x, y);
			return;
		case 'ew-resize':
			drawDoubleArrow(ctx, x, y, 0);
			return;
		case 'ns-resize':
			drawDoubleArrow(ctx, x, y, Math.PI / 2);
			return;
		case 'nwse-resize':
			drawDoubleArrow(ctx, x, y, Math.PI / 4);
			return;
		case 'nesw-resize':
			drawDoubleArrow(ctx, x, y, -Math.PI / 4);
			return;
		case 'crosshair':
			drawCrosshairCursor(ctx, x, y);
			return;
		case 'move':
		case 'grab':
		case 'grabbing':
			drawDoubleArrow(ctx, x, y, 0);
			drawDoubleArrow(ctx, x, y, Math.PI / 2);
			return;
		default:
			drawArrowCursor(ctx, x, y);
	}
};

const clamp = (value: number, min: number, max: number): number =>
	Math.max(min, Math.min(max, value));

const findCommonAncestor = (a: Element | null, b: Element | null): Element | null => {
	if (!a) return b;
	if (!b) return a;
	if (a === b || a.contains(b)) return a;
	if (b.contains(a)) return b;
	let cur: Element | null = a.parentElement;
	while (cur) {
		if (cur.contains(b)) return cur;
		cur = cur.parentElement;
	}
	return b;
};

const scrollNearestContainer = (target: Element | null, dx: number, dy: number): void => {
	let node: Element | null = target;
	while (node && node !== document.documentElement) {
		if (node instanceof HTMLElement) {
			const style = getComputedStyle(node);
			const canY = dy !== 0 && (style.overflowY === 'auto' || style.overflowY === 'scroll') && node.scrollHeight > node.clientHeight;
			const canX = dx !== 0 && (style.overflowX === 'auto' || style.overflowX === 'scroll') && node.scrollWidth > node.clientWidth;
			if (canY || canX) {
				if (canY) node.scrollTop += dy;
				if (canX) node.scrollLeft += dx;
				return;
			}
		}
		node = node.parentElement;
	}
};

let installedCleanup: (() => void) | null = null;

export const installPointerLockCursor = (): (() => void) => {
	if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
	if (installedCleanup) return installedCleanup;

	let lastX = Math.round(window.innerWidth / 2);
	let lastY = Math.round(window.innerHeight / 2);
	let hasLastPos = false;

	let locked = false;
	let vx = lastX;
	let vy = lastY;
	let activePointerId = 1;
	let dispatching = false;

	let hovered: Element | null = null;
	let downTarget: Element | null = null;
	let downX = 0;
	let downY = 0;
	let lastClickAt = 0;
	let lastClickX = 0;
	let lastClickY = 0;

	let canvas: HTMLCanvasElement | null = null;
	let ctx: CanvasRenderingContext2D | null = null;
	let rafId = 0;
	let dirty = false;
	let currentCursor: CursorSpec = { kind: 'vector', role: 'default' };
	const imageCache = new Map<string, HTMLImageElement | null>();

	const getCachedImage = (url: string): HTMLImageElement | null => {
		const cached = imageCache.get(url);
		if (cached !== undefined) return cached;
		imageCache.set(url, null);
		const img = new Image();
		img.onload = () => {
			imageCache.set(url, img);
			if (locked) scheduleDraw();
		};
		img.onerror = () => {
			imageCache.delete(url);
		};
		img.src = url;
		return null;
	};

	const sizeCanvas = (): void => {
		if (!canvas || !ctx) return;
		const dpr = window.devicePixelRatio || 1;
		const w = Math.max(1, window.innerWidth);
		const h = Math.max(1, window.innerHeight);
		const targetW = Math.round(w * dpr);
		const targetH = Math.round(h * dpr);
		if (canvas.width !== targetW || canvas.height !== targetH) {
			canvas.width = targetW;
			canvas.height = targetH;
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		vx = clamp(vx, 0, Math.max(0, w - 1));
		vy = clamp(vy, 0, Math.max(0, h - 1));
		scheduleDraw();
	};

	const renderFrame = (): void => {
		rafId = 0;
		if (!locked || !ctx || !canvas) return;
		dirty = false;
		const w = window.innerWidth;
		const h = window.innerHeight;
		ctx.clearRect(0, 0, w, h);
		if (currentCursor.kind === 'image') {
			const img = getCachedImage(currentCursor.url);
			if (img && img.complete && img.naturalWidth > 0) {
				ctx.drawImage(img, Math.round(vx - currentCursor.xhot), Math.round(vy - currentCursor.yhot));
				return;
			}
		}
		drawVectorCursor(ctx, currentCursor.kind === 'vector' ? currentCursor.role : 'default', vx, vy);
	};

	const scheduleDraw = (): void => {
		dirty = true;
		if (!rafId && locked) {
			rafId = requestAnimationFrame(renderFrame);
		}
	};

	const hitTest = (): Element => {
		const el = document.elementFromPoint(vx, vy);
		if (el && el !== canvas) return el;
		return document.body ?? document.documentElement;
	};

	const mouseInitFrom = (source: MouseEvent, overrides?: Partial<MouseEventInit>): MouseEventInit => ({
		bubbles: true,
		cancelable: true,
		composed: true,
		view: window,
		screenX: Math.round(window.screenX + vx),
		screenY: Math.round(window.screenY + vy),
		clientX: vx,
		clientY: vy,
		ctrlKey: source.ctrlKey,
		shiftKey: source.shiftKey,
		altKey: source.altKey,
		metaKey: source.metaKey,
		button: source.button,
		buttons: source.buttons,
		...overrides,
	});

	const pointerInitFrom = (source: MouseEvent, overrides?: Partial<PointerEventInit>): PointerEventInit => ({
		...mouseInitFrom(source, overrides),
		pointerId: source instanceof PointerEvent ? source.pointerId : activePointerId,
		pointerType: 'mouse',
		isPrimary: true,
		width: 1,
		height: 1,
		pressure: source.buttons ? 0.5 : 0,
		...overrides,
	});

	const dispatchSafe = (target: EventTarget, event: Event): boolean => {
		dispatching = true;
		try {
			return target.dispatchEvent(event);
		} finally {
			dispatching = false;
		}
	};

	const updateHover = (nextTarget: Element, source: MouseEvent): void => {
		if (hovered !== nextTarget) {
			const prev = hovered;
			hovered = nextTarget;
			if (prev && prev.isConnected) {
				dispatchSafe(prev, new PointerEvent('pointerout', pointerInitFrom(source, { relatedTarget: nextTarget })));
				dispatchSafe(prev, new MouseEvent('mouseout', mouseInitFrom(source, { relatedTarget: nextTarget })));
				if (!prev.contains(nextTarget)) {
					dispatchSafe(prev, new PointerEvent('pointerleave', pointerInitFrom(source, { bubbles: false, relatedTarget: nextTarget })));
					dispatchSafe(prev, new MouseEvent('mouseleave', mouseInitFrom(source, { bubbles: false, relatedTarget: nextTarget })));
				}
			}
			dispatchSafe(nextTarget, new PointerEvent('pointerover', pointerInitFrom(source, { relatedTarget: prev })));
			dispatchSafe(nextTarget, new MouseEvent('mouseover', mouseInitFrom(source, { relatedTarget: prev })));
			if (!prev || !nextTarget.contains(prev)) {
				dispatchSafe(nextTarget, new PointerEvent('pointerenter', pointerInitFrom(source, { bubbles: false, relatedTarget: prev })));
				dispatchSafe(nextTarget, new MouseEvent('mouseenter', mouseInitFrom(source, { bubbles: false, relatedTarget: prev })));
			}
		}
		const spec = resolveCursorSpec(nextTarget);
		if (
			spec.kind !== currentCursor.kind ||
			(spec.kind === 'image' && currentCursor.kind === 'image' && (spec.url !== currentCursor.url || spec.xhot !== currentCursor.xhot || spec.yhot !== currentCursor.yhot)) ||
			(spec.kind === 'vector' && currentCursor.kind === 'vector' && spec.role !== currentCursor.role)
		) {
			currentCursor = spec;
			scheduleDraw();
		}
	};

	const trackUnlockedPointer = (event: MouseEvent): void => {
		if (locked || dispatching || !event.isTrusted) return;
		lastX = event.clientX;
		lastY = event.clientY;
		hasLastPos = true;
	};

	const onLockedPointerMove = (event: PointerEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		activePointerId = event.pointerId;
		event.stopImmediatePropagation();
	};

	const onLockedMouseMove = (event: MouseEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		event.stopImmediatePropagation();
		const maxX = Math.max(0, window.innerWidth - 1);
		const maxY = Math.max(0, window.innerHeight - 1);
		vx = clamp(vx + event.movementX, 0, maxX);
		vy = clamp(vy + event.movementY, 0, maxY);
		lastX = vx;
		lastY = vy;
		hasLastPos = true;
		scheduleDraw();
		const target = hitTest();
		updateHover(target, event);
		dispatchSafe(target, new PointerEvent('pointermove', pointerInitFrom(event)));
		dispatchSafe(target, new MouseEvent('mousemove', mouseInitFrom(event)));
	};

	const onLockedPointerDown = (event: PointerEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		activePointerId = event.pointerId;
		event.stopImmediatePropagation();
		const target = hitTest();
		updateHover(target, event);
		dispatchSafe(target, new PointerEvent('pointerdown', pointerInitFrom(event)));
	};

	const onLockedMouseDown = (event: MouseEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		event.stopImmediatePropagation();
		const target = hitTest();
		downTarget = target;
		downX = vx;
		downY = vy;
		const notCancelled = dispatchSafe(target, new MouseEvent('mousedown', mouseInitFrom(event)));
		if (notCancelled && event.button === 0) {
			const focusable = target.closest<HTMLElement>('input, textarea, select, button, [tabindex]');
			if (focusable) {
				try { focusable.focus({ preventScroll: true }); } catch { /* ignore */ }
			}
		}
	};

	const onLockedPointerUp = (event: PointerEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		activePointerId = event.pointerId;
		event.stopImmediatePropagation();
		const target = hitTest();
		dispatchSafe(target, new PointerEvent('pointerup', pointerInitFrom(event)));
	};

	const onLockedMouseUp = (event: MouseEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		event.stopImmediatePropagation();
		const target = hitTest();
		dispatchSafe(target, new MouseEvent('mouseup', mouseInitFrom(event)));
		const origin = downTarget;
		downTarget = null;
		if (event.button === 0) {
			const moved = Math.hypot(vx - downX, vy - downY);
			const clickTarget = origin && moved < 10 ? findCommonAncestor(origin, target) : null;
			if (clickTarget) {
				dispatchSafe(clickTarget, new MouseEvent('click', mouseInitFrom(event, { detail: 1 })));
				const now = performance.now();
				if (now - lastClickAt < 400 && Math.hypot(vx - lastClickX, vy - lastClickY) < 8) {
					dispatchSafe(clickTarget, new MouseEvent('dblclick', mouseInitFrom(event, { detail: 2 })));
					lastClickAt = 0;
				} else {
					lastClickAt = now;
					lastClickX = vx;
					lastClickY = vy;
				}
			}
		}
	};

	const onLockedClick = (event: MouseEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		event.stopImmediatePropagation();
		event.preventDefault();
	};

	const onLockedContextMenu = (event: MouseEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		event.stopImmediatePropagation();
		event.preventDefault();
		const target = hitTest();
		dispatchSafe(target, new MouseEvent('contextmenu', mouseInitFrom(event, { button: 2 })));
	};

	const onLockedWheel = (event: WheelEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		event.stopImmediatePropagation();
		event.preventDefault();
		const target = hitTest();
		const synthetic = new WheelEvent('wheel', {
			...mouseInitFrom(event),
			deltaX: event.deltaX,
			deltaY: event.deltaY,
			deltaZ: event.deltaZ,
			deltaMode: event.deltaMode,
		});
		const notCancelled = dispatchSafe(target, synthetic);
		if (notCancelled) scrollNearestContainer(target, event.deltaX, event.deltaY);
	};

	const attachLockedListeners = (): void => {
		window.addEventListener('pointermove', onLockedPointerMove, true);
		window.addEventListener('mousemove', onLockedMouseMove, true);
		window.addEventListener('pointerdown', onLockedPointerDown, true);
		window.addEventListener('mousedown', onLockedMouseDown, true);
		window.addEventListener('pointerup', onLockedPointerUp, true);
		window.addEventListener('mouseup', onLockedMouseUp, true);
		window.addEventListener('click', onLockedClick, true);
		window.addEventListener('dblclick', onLockedClick, true);
		window.addEventListener('contextmenu', onLockedContextMenu, true);
		window.addEventListener('wheel', onLockedWheel, { capture: true, passive: false });
		window.addEventListener('resize', sizeCanvas);
	};

	const detachLockedListeners = (): void => {
		window.removeEventListener('pointermove', onLockedPointerMove, true);
		window.removeEventListener('mousemove', onLockedMouseMove, true);
		window.removeEventListener('pointerdown', onLockedPointerDown, true);
		window.removeEventListener('mousedown', onLockedMouseDown, true);
		window.removeEventListener('pointerup', onLockedPointerUp, true);
		window.removeEventListener('mouseup', onLockedMouseUp, true);
		window.removeEventListener('click', onLockedClick, true);
		window.removeEventListener('dblclick', onLockedClick, true);
		window.removeEventListener('contextmenu', onLockedContextMenu, true);
		window.removeEventListener('wheel', onLockedWheel, true);
		window.removeEventListener('resize', sizeCanvas);
	};

	const enterLock = (): void => {
		if (locked) return;
		locked = true;
		const maxX = Math.max(0, window.innerWidth - 1);
		const maxY = Math.max(0, window.innerHeight - 1);
		vx = hasLastPos ? clamp(lastX, 0, maxX) : Math.round(maxX / 2);
		vy = hasLastPos ? clamp(lastY, 0, maxY) : Math.round(maxY / 2);

		canvas = document.createElement('canvas');
		canvas.className = 'vo-pointer-lock-canvas';
		canvas.setAttribute('aria-hidden', 'true');
		Object.assign(canvas.style, {
			position: 'fixed',
			inset: '0',
			width: '100vw',
			height: '100vh',
			pointerEvents: 'none',
			zIndex: '2147483647',
		});
		ctx = canvas.getContext('2d');
		document.documentElement.append(canvas);
		sizeCanvas();

		const initialTarget = hitTest();
		hovered = initialTarget;
		currentCursor = resolveCursorSpec(initialTarget);
		attachLockedListeners();
		renderFrame();
	};

	const exitLock = (): void => {
		if (!locked) return;
		locked = false;
		if (rafId) {
			cancelAnimationFrame(rafId);
			rafId = 0;
		}
		dirty = false;
		detachLockedListeners();
		canvas?.remove();
		canvas = null;
		ctx = null;
		hovered = null;
		downTarget = null;
	};

	const handleLockChange = (): void => {
		if (document.pointerLockElement === document.documentElement) {
			enterLock();
		} else {
			exitLock();
		}
	};

	window.addEventListener('pointermove', trackUnlockedPointer, { capture: true, passive: true });
	window.addEventListener('mousemove', trackUnlockedPointer, { capture: true, passive: true });
	window.addEventListener('pointerdown', trackUnlockedPointer, { capture: true, passive: true });
	document.addEventListener('pointerlockchange', handleLockChange);

	// sync in case pointer lock was already active when booting
	handleLockChange();

	const cleanup = (): void => {
		exitLock();
		window.removeEventListener('pointermove', trackUnlockedPointer, true);
		window.removeEventListener('mousemove', trackUnlockedPointer, true);
		window.removeEventListener('pointerdown', trackUnlockedPointer, true);
		document.removeEventListener('pointerlockchange', handleLockChange);
		if (installedCleanup === cleanup) installedCleanup = null;
	};
	installedCleanup = cleanup;
	return cleanup;
};
