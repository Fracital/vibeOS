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
	locked ? 'Exit fullscreen and unlock mouse (Esc)' : 'Fullscreen and lock mouse pointer';

export const togglePointerLock = (): void => {
	if (typeof document === 'undefined') return;
	const el = document.documentElement;
	if (document.pointerLockElement != null) {
		try {
			document.exitPointerLock();
		} catch { /* ignore exit failure */ }
		if (document.fullscreenElement != null) {
			try {
				const exitFs = document.exitFullscreen() as unknown;
				if (exitFs && typeof (exitFs as Promise<void>).catch === 'function') {
					void (exitFs as Promise<void>).catch(() => { /* ignore fullscreen exit failure */ });
				}
			} catch { /* ignore */ }
		}
		return;
	}
	const requestLock = (): void => {
		try {
			const result = el.requestPointerLock() as unknown;
			if (result && typeof (result as Promise<void>).catch === 'function') {
				void (result as Promise<void>).catch(() => { /* user or browser declined lock */ });
			}
		} catch { /* pointer lock unsupported or blocked */ }
	};
	// Request pointer lock synchronously before fullscreen so Firefox does not
	// consume transient user activation on requestFullscreen() first.
	requestLock();
	if (document.fullscreenElement == null && typeof el.requestFullscreen === 'function') {
		try {
			const fsRes = el.requestFullscreen() as unknown;
			if (fsRes && typeof (fsRes as Promise<void>).then === 'function') {
				void (fsRes as Promise<void>).then(() => {
					if (document.fullscreenElement != null && document.pointerLockElement == null) {
						requestLock();
					}
				}, () => { /* fullscreen declined or unsupported */ });
			}
		} catch { /* ignore */ }
	}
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

const getCursorSize = (): number => {
	const raw = document.documentElement.style.getPropertyValue('--vo-cursor-size');
	const parsed = Number(raw);
	if (Number.isFinite(parsed) && parsed >= 16) {
		return Math.min(64, Math.max(20, Math.round(parsed)));
	}
	return 24;
};

const drawArrowCursor = (ctx: CanvasRenderingContext2D, x: number, y: number, scale: number): void => {
	ctx.save();
	ctx.translate(x, y);
	ctx.scale(scale, scale);
	ctx.shadowColor = 'rgba(0, 0, 0, 0.38)';
	ctx.shadowBlur = 2.2;
	ctx.shadowOffsetX = 0.8;
	ctx.shadowOffsetY = 1.4;
	ctx.beginPath();
	ctx.moveTo(0, 0);
	ctx.lineTo(0, 18.5);
	ctx.lineTo(4.6, 14.3);
	ctx.lineTo(8.1, 21.4);
	ctx.lineTo(11.0, 19.9);
	ctx.lineTo(7.5, 13.1);
	ctx.lineTo(13.6, 13.1);
	ctx.closePath();
	ctx.fillStyle = '#ffffff';
	ctx.strokeStyle = '#111111';
	ctx.lineWidth = 1.45;
	ctx.lineJoin = 'round';
	ctx.stroke();
	ctx.shadowColor = 'transparent';
	ctx.fill();
	ctx.restore();
};

const drawPointerCursor = (ctx: CanvasRenderingContext2D, x: number, y: number, scale: number): void => {
	ctx.save();
	ctx.translate(x, y);
	ctx.scale(scale, scale);
	ctx.shadowColor = 'rgba(0, 0, 0, 0.38)';
	ctx.shadowBlur = 2.2;
	ctx.shadowOffsetX = 0.8;
	ctx.shadowOffsetY = 1.4;
	// Classic pointing hand with hotspot near index fingertip (0, 0)
	ctx.beginPath();
	ctx.moveTo(0, 0);
	ctx.lineTo(2.4, 0);
	ctx.lineTo(2.4, 7.6);
	ctx.lineTo(5.0, 6.4);
	ctx.lineTo(7.5, 7.2);
	ctx.lineTo(9.8, 8.2);
	ctx.lineTo(10.2, 13.6);
	ctx.lineTo(8.4, 18.4);
	ctx.lineTo(1.2, 18.4);
	ctx.lineTo(-2.8, 12.2);
	ctx.lineTo(-4.4, 9.6);
	ctx.lineTo(-2.6, 8.0);
	ctx.lineTo(-0.4, 10.2);
	ctx.lineTo(-0.4, 0);
	ctx.closePath();
	ctx.fillStyle = '#ffffff';
	ctx.strokeStyle = '#111111';
	ctx.lineWidth = 1.35;
	ctx.lineJoin = 'round';
	ctx.stroke();
	ctx.shadowColor = 'transparent';
	ctx.fill();
	ctx.restore();
};

const drawTextCursor = (ctx: CanvasRenderingContext2D, x: number, y: number, scale: number): void => {
	ctx.save();
	ctx.translate(x, y);
	ctx.scale(scale, scale);
	ctx.strokeStyle = '#111111';
	ctx.lineWidth = 3.2;
	ctx.lineCap = 'round';
	ctx.beginPath();
	ctx.moveTo(-4, -9);
	ctx.lineTo(4, -9);
	ctx.moveTo(0, -9);
	ctx.lineTo(0, 9);
	ctx.moveTo(-4, 9);
	ctx.lineTo(4, 9);
	ctx.stroke();

	ctx.strokeStyle = '#ffffff';
	ctx.lineWidth = 1.4;
	ctx.beginPath();
	ctx.moveTo(-4, -9);
	ctx.lineTo(4, -9);
	ctx.moveTo(0, -9);
	ctx.lineTo(0, 9);
	ctx.moveTo(-4, 9);
	ctx.lineTo(4, 9);
	ctx.stroke();
	ctx.restore();
};

const drawDoubleArrow = (ctx: CanvasRenderingContext2D, x: number, y: number, angleRad: number, scale: number): void => {
	ctx.save();
	ctx.translate(x, y);
	ctx.scale(scale, scale);
	ctx.rotate(angleRad);
	ctx.beginPath();
	ctx.moveTo(-10, 0);
	ctx.lineTo(-5, -4.4);
	ctx.lineTo(-5, -1.7);
	ctx.lineTo(5, -1.7);
	ctx.lineTo(5, -4.4);
	ctx.lineTo(10, 0);
	ctx.lineTo(5, 4.4);
	ctx.lineTo(5, 1.7);
	ctx.lineTo(-5, 1.7);
	ctx.lineTo(-5, 4.4);
	ctx.closePath();
	ctx.fillStyle = '#ffffff';
	ctx.strokeStyle = '#111111';
	ctx.lineWidth = 1.35;
	ctx.lineJoin = 'round';
	ctx.stroke();
	ctx.fill();
	ctx.restore();
};

const drawCrosshairCursor = (ctx: CanvasRenderingContext2D, x: number, y: number, scale: number): void => {
	ctx.save();
	ctx.translate(x, y);
	ctx.scale(scale, scale);
	ctx.strokeStyle = '#111111';
	ctx.lineWidth = 3.2;
	ctx.beginPath();
	ctx.moveTo(-9, 0);
	ctx.lineTo(9, 0);
	ctx.moveTo(0, -9);
	ctx.lineTo(0, 9);
	ctx.stroke();

	ctx.strokeStyle = '#ffffff';
	ctx.lineWidth = 1.3;
	ctx.beginPath();
	ctx.moveTo(-9, 0);
	ctx.lineTo(9, 0);
	ctx.moveTo(0, -9);
	ctx.lineTo(0, 9);
	ctx.stroke();
	ctx.restore();
};

const drawVectorCursor = (ctx: CanvasRenderingContext2D, role: string, x: number, y: number, size: number): void => {
	const scale = size / 20;
	switch (role) {
		case 'pointer':
			drawPointerCursor(ctx, x, y, scale);
			return;
		case 'text':
			drawTextCursor(ctx, x, y, scale);
			return;
		case 'ew-resize':
			drawDoubleArrow(ctx, x, y, 0, scale);
			return;
		case 'ns-resize':
			drawDoubleArrow(ctx, x, y, Math.PI / 2, scale);
			return;
		case 'nwse-resize':
			drawDoubleArrow(ctx, x, y, Math.PI / 4, scale);
			return;
		case 'nesw-resize':
			drawDoubleArrow(ctx, x, y, -Math.PI / 4, scale);
			return;
		case 'crosshair':
			drawCrosshairCursor(ctx, x, y, scale);
			return;
		case 'move':
		case 'grab':
		case 'grabbing':
			drawDoubleArrow(ctx, x, y, 0, scale);
			drawDoubleArrow(ctx, x, y, Math.PI / 2, scale);
			return;
		default:
			drawArrowCursor(ctx, x, y, scale);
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

const HOVER_ATTR = 'data-vo-pl-hover';
const HOVER_STYLE_ID = 'vibeos-pointer-lock-hover';

const buildHoverMirrorCss = (): string => {
	const out: string[] = [];
	const collect = (rules: CSSRuleList): void => {
		for (let i = 0; i < rules.length; i++) {
			const rule = rules[i];
			if (rule instanceof CSSStyleRule) {
				const sel = rule.selectorText;
				if (!sel || !sel.includes(':hover')) continue;
				const body = rule.style.cssText;
				if (!body) continue;
				const rewritten = sel
					.split(',')
					.filter((part) => part.includes(':hover'))
					.map((part) => {
						const mapped = part.trim().replace(/:hover\b/g, `[${HOVER_ATTR}="1"]`);
						return mapped.startsWith('html') ? mapped.replace(/^html\b/, 'html.vo-pointer-locked') : `html.vo-pointer-locked ${mapped}`;
					})
					.join(', ');
				if (rewritten) out.push(`${rewritten} { ${body} }`);
			} else if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules) {
				try {
					collect((rule as CSSGroupingRule).cssRules);
				} catch { /* ignore cross-origin or empty */ }
			}
		}
	};
	for (let i = 0; i < document.styleSheets.length; i++) {
		const sheet = document.styleSheets[i];
		if ((sheet.ownerNode as HTMLElement | null)?.id === HOVER_STYLE_ID) continue;
		try {
			if (sheet.cssRules) collect(sheet.cssRules);
		} catch { /* cross-origin stylesheet */ }
	}
	return out.join('\n');
};

const ancestorChain = (el: Element | null): Element[] => {
	const chain: Element[] = [];
	let cur: Element | null = el;
	while (cur) {
		chain.push(cur);
		cur = cur.parentElement;
	}
	return chain;
};

type HitResult = {
	target: Element;
	win: Window;
	clientX: number;
	clientY: number;
	iframe: HTMLIFrameElement | null;
};

const resolveHit = (vx: number, vy: number, canvas: HTMLCanvasElement | null): HitResult => {
	let el = document.elementFromPoint(vx, vy);
	if (!el || el === canvas) {
		el = document.body ?? document.documentElement;
	}
	let win: Window = window;
	let clientX = vx;
	let clientY = vy;
	let iframe: HTMLIFrameElement | null = null;
	if (el instanceof HTMLIFrameElement) {
		try {
			const iDoc = el.contentDocument;
			const iWin = el.contentWindow;
			if (iDoc && iWin) {
				const rect = el.getBoundingClientRect();
				const ix = clientX - rect.left;
				const iy = clientY - rect.top;
				const inner = iDoc.elementFromPoint(ix, iy);
				if (inner) {
					iframe = el;
					el = inner;
					win = iWin;
					clientX = ix;
					clientY = iy;
				}
			}
		} catch { /* cross-origin iframe */ }
	}
	return { target: el, win, clientX, clientY, iframe };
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
	let suppressTrustedClickUntil = 0;

	let hovered: Element | null = null;
	let hoveredChain: Element[] = [];
	let downTarget: Element | null = null;
	let downWin: Window = window;
	let downClientX = 0;
	let downClientY = 0;
	let downX = 0;
	let downY = 0;
	let unlockedDownTarget: Element | null = null;
	let lastClickAt = 0;
	let lastClickX = 0;
	let lastClickY = 0;

	let canvas: HTMLCanvasElement | null = null;
	let ctx: CanvasRenderingContext2D | null = null;
	let hoverStyleEl: HTMLStyleElement | null = null;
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
		const cursorSize = getCursorSize();
		if (currentCursor.kind === 'image') {
			const img = getCachedImage(currentCursor.url);
			if (img && img.complete && img.naturalWidth > 0) {
				const maxDim = Math.max(img.naturalWidth, img.naturalHeight);
				const factor = maxDim < 18 ? cursorSize / maxDim : 1;
				const drawW = Math.round(img.naturalWidth * factor);
				const drawH = Math.round(img.naturalHeight * factor);
				const xhot = Math.round(currentCursor.xhot * factor);
				const yhot = Math.round(currentCursor.yhot * factor);
				ctx.drawImage(img, Math.round(vx - xhot), Math.round(vy - yhot), drawW, drawH);
				return;
			}
		}
		drawVectorCursor(ctx, currentCursor.kind === 'vector' ? currentCursor.role : 'default', vx, vy, cursorSize);
	};

	const scheduleDraw = (): void => {
		dirty = true;
		if (!rafId && locked) {
			rafId = requestAnimationFrame(renderFrame);
		}
	};

	const hitTest = (): HitResult => resolveHit(vx, vy, canvas);

	const mouseInitFrom = (
		source: MouseEvent,
		hit: { win: Window; clientX: number; clientY: number },
		overrides?: Partial<MouseEventInit>,
	): MouseEventInit => ({
		bubbles: true,
		cancelable: true,
		composed: true,
		view: hit.win,
		screenX: Math.round(window.screenX + vx),
		screenY: Math.round(window.screenY + vy),
		clientX: hit.clientX,
		clientY: hit.clientY,
		ctrlKey: source.ctrlKey,
		shiftKey: source.shiftKey,
		altKey: source.altKey,
		metaKey: source.metaKey,
		button: source.button,
		buttons: source.buttons,
		...overrides,
	});

	const pointerInitFrom = (
		source: MouseEvent,
		hit: { win: Window; clientX: number; clientY: number },
		overrides?: Partial<PointerEventInit>,
	): PointerEventInit => ({
		...mouseInitFrom(source, hit, overrides),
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

	const clearHoverState = (): void => {
		for (const el of hoveredChain) {
			try { el.removeAttribute(HOVER_ATTR); } catch { /* detached */ }
		}
		hoveredChain = [];
		hovered = null;
	};

	const updateHover = (hit: HitResult, source: MouseEvent): void => {
		const nextTarget = hit.target;
		if (hovered !== nextTarget) {
			const prev = hovered;
			const prevChain = hoveredChain;
			const nextChain = ancestorChain(nextTarget);
			const nextSet = new Set(nextChain);
			const prevSet = new Set(prevChain);
			hovered = nextTarget;
			hoveredChain = nextChain;

			const PointerCtor = (hit.win as unknown as typeof window).PointerEvent ?? PointerEvent;
			const MouseCtor = (hit.win as unknown as typeof window).MouseEvent ?? MouseEvent;

			if (prev && prev.isConnected) {
				const prevWin = prev.ownerDocument?.defaultView ?? window;
				const PrevPointerCtor = (prevWin as unknown as typeof window).PointerEvent ?? PointerEvent;
				const PrevMouseCtor = (prevWin as unknown as typeof window).MouseEvent ?? MouseEvent;
				const prevHit = { win: prevWin, clientX: hit.clientX, clientY: hit.clientY };
				dispatchSafe(prev, new PrevPointerCtor('pointerout', pointerInitFrom(source, prevHit, { relatedTarget: nextTarget })));
				dispatchSafe(prev, new PrevMouseCtor('mouseout', mouseInitFrom(source, prevHit, { relatedTarget: nextTarget })));
			}

			// Fire pointerleave/mouseleave and clear hover attr up the leaving chain
			for (const el of prevChain) {
				if (nextSet.has(el)) break;
				try { el.removeAttribute(HOVER_ATTR); } catch { /* detached */ }
				if (el.isConnected) {
					const elWin = el.ownerDocument?.defaultView ?? window;
					const ElPointerCtor = (elWin as unknown as typeof window).PointerEvent ?? PointerEvent;
					const ElMouseCtor = (elWin as unknown as typeof window).MouseEvent ?? MouseEvent;
					const elHit = { win: elWin, clientX: hit.clientX, clientY: hit.clientY };
					dispatchSafe(el, new ElPointerCtor('pointerleave', pointerInitFrom(source, elHit, { bubbles: false, relatedTarget: nextTarget })));
					dispatchSafe(el, new ElMouseCtor('mouseleave', mouseInitFrom(source, elHit, { bubbles: false, relatedTarget: nextTarget })));
				}
			}

			dispatchSafe(nextTarget, new PointerCtor('pointerover', pointerInitFrom(source, hit, { relatedTarget: prev })));
			dispatchSafe(nextTarget, new MouseCtor('mouseover', mouseInitFrom(source, hit, { relatedTarget: prev })));

			// Fire pointerenter/mouseenter and set hover attr down the entering chain (outermost -> innermost)
			const entering: Element[] = [];
			for (const el of nextChain) {
				if (prevSet.has(el)) break;
				entering.push(el);
			}
			for (let i = entering.length - 1; i >= 0; i--) {
				const el = entering[i];
				try { el.setAttribute(HOVER_ATTR, '1'); } catch { /* detached */ }
				if (el.isConnected) {
					dispatchSafe(el, new PointerCtor('pointerenter', pointerInitFrom(source, hit, { bubbles: false, relatedTarget: prev })));
					dispatchSafe(el, new MouseCtor('mouseenter', mouseInitFrom(source, hit, { bubbles: false, relatedTarget: prev })));
				}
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
		if (event.type === 'pointerdown' || event.type === 'mousedown') {
			unlockedDownTarget = event.target instanceof Element ? event.target : null;
		} else if (event.type === 'pointerup' || event.type === 'mouseup') {
			unlockedDownTarget = null;
		}
	};

	const suppressTrailingTrustedClick = (event: MouseEvent): void => {
		if (locked || dispatching || !event.isTrusted) return;
		if (performance.now() < suppressTrustedClickUntil) {
			event.stopImmediatePropagation();
			event.preventDefault();
		}
	};

	const onLockedPointerMove = (event: PointerEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		activePointerId = event.pointerId;
		event.stopImmediatePropagation();
		const dx = event.movementX || 0;
		const dy = event.movementY || 0;
		const maxX = Math.max(0, window.innerWidth - 1);
		const maxY = Math.max(0, window.innerHeight - 1);
		vx = clamp(vx + dx, 0, maxX);
		vy = clamp(vy + dy, 0, maxY);
		lastX = vx;
		lastY = vy;
		hasLastPos = true;
		scheduleDraw();
		const hit = hitTest();
		updateHover(hit, event);
		const PointerCtor = (hit.win as unknown as typeof window).PointerEvent ?? PointerEvent;
		const MouseCtor = (hit.win as unknown as typeof window).MouseEvent ?? MouseEvent;
		dispatchSafe(hit.target, new PointerCtor('pointermove', pointerInitFrom(event, hit)));
		dispatchSafe(hit.target, new MouseCtor('mousemove', mouseInitFrom(event, hit)));
	};

	const onLockedMouseMove = (event: MouseEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		event.stopImmediatePropagation();
	};

	const onLockedPointerDown = (event: PointerEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		activePointerId = event.pointerId;
		event.stopImmediatePropagation();
		const hit = hitTest();
		downTarget = hit.target;
		downWin = hit.win;
		downClientX = hit.clientX;
		downClientY = hit.clientY;
		downX = vx;
		downY = vy;
		updateHover(hit, event);
		const PointerCtor = (hit.win as unknown as typeof window).PointerEvent ?? PointerEvent;
		const MouseCtor = (hit.win as unknown as typeof window).MouseEvent ?? MouseEvent;
		dispatchSafe(hit.target, new PointerCtor('pointerdown', pointerInitFrom(event, hit)));
		const notCancelled = dispatchSafe(hit.target, new MouseCtor('mousedown', mouseInitFrom(event, hit)));
		if (notCancelled && event.button === 0) {
			const focusable = hit.target.closest<HTMLElement>('input, textarea, select, button, [contenteditable="true"], [tabindex]');
			if (focusable) {
				try { focusable.focus({ preventScroll: true }); } catch { /* ignore */ }
			}
		}
	};

	const onLockedMouseDown = (event: MouseEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		event.stopImmediatePropagation();
		event.preventDefault();
	};

	const onLockedPointerUp = (event: PointerEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		activePointerId = event.pointerId;
		event.stopImmediatePropagation();
		const hit = hitTest();
		const PointerCtor = (hit.win as unknown as typeof window).PointerEvent ?? PointerEvent;
		const MouseCtor = (hit.win as unknown as typeof window).MouseEvent ?? MouseEvent;
		const origin = downTarget;
		downTarget = null;
		dispatchSafe(hit.target, new PointerCtor('pointerup', pointerInitFrom(event, hit)));
		dispatchSafe(hit.target, new MouseCtor('mouseup', mouseInitFrom(event, hit)));
		if (event.button === 0) {
			const moved = Math.hypot(vx - downX, vy - downY);
			const clickTarget = origin && origin.ownerDocument === hit.target.ownerDocument && moved < 10
				? findCommonAncestor(origin, hit.target)
				: null;
			if (clickTarget) {
				dispatchSafe(clickTarget, new MouseCtor('click', mouseInitFrom(event, hit, { detail: 1 })));
				const now = performance.now();
				if (now - lastClickAt < 400 && Math.hypot(vx - lastClickX, vy - lastClickY) < 8) {
					dispatchSafe(clickTarget, new MouseCtor('dblclick', mouseInitFrom(event, hit, { detail: 2 })));
					lastClickAt = 0;
				} else {
					lastClickAt = now;
					lastClickX = vx;
					lastClickY = vy;
				}
			}
		} else if (event.button === 1 || event.button === 2) {
			const moved = Math.hypot(vx - downX, vy - downY);
			const auxTarget = origin && origin.ownerDocument === hit.target.ownerDocument && moved < 10
				? findCommonAncestor(origin, hit.target)
				: null;
			if (auxTarget) {
				dispatchSafe(auxTarget, new MouseCtor('auxclick', mouseInitFrom(event, hit, { detail: 1 })));
			}
		}
	};

	const onLockedMouseUp = (event: MouseEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		event.stopImmediatePropagation();
		event.preventDefault();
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
		const hit = hitTest();
		const MouseCtor = (hit.win as unknown as typeof window).MouseEvent ?? MouseEvent;
		dispatchSafe(hit.target, new MouseCtor('contextmenu', mouseInitFrom(event, hit, { button: 2 })));
	};

	const onLockedWheel = (event: WheelEvent): void => {
		if (!locked || dispatching || !event.isTrusted) return;
		event.stopImmediatePropagation();
		event.preventDefault();
		const hit = hitTest();
		const WheelCtor = (hit.win as unknown as typeof window).WheelEvent ?? WheelEvent;
		const synthetic = new WheelCtor('wheel', {
			...mouseInitFrom(event, hit),
			deltaX: event.deltaX,
			deltaY: event.deltaY,
			deltaZ: event.deltaZ,
			deltaMode: event.deltaMode,
		});
		const notCancelled = dispatchSafe(hit.target, synthetic);
		if (notCancelled) scrollNearestContainer(hit.target, event.deltaX, event.deltaY);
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
		window.addEventListener('auxclick', onLockedClick, true);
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
		window.removeEventListener('auxclick', onLockedClick, true);
		window.removeEventListener('contextmenu', onLockedContextMenu, true);
		window.removeEventListener('wheel', onLockedWheel, true);
		window.removeEventListener('resize', sizeCanvas);
	};

	const enterLock = (): void => {
		if (locked) return;
		// Flush any in-flight unlocked button press before intercepting pointer events
		if (unlockedDownTarget && unlockedDownTarget.isConnected) {
			const target = unlockedDownTarget;
			unlockedDownTarget = null;
			const init: MouseEventInit = { bubbles: true, cancelable: true, composed: true, view: window, clientX: lastX, clientY: lastY, button: 0, buttons: 0 };
			dispatchSafe(target, new PointerEvent('pointerup', { ...init, pointerId: activePointerId, pointerType: 'mouse', isPrimary: true }));
			dispatchSafe(target, new MouseEvent('mouseup', init));
		}
		unlockedDownTarget = null;
		locked = true;
		const maxX = Math.max(0, window.innerWidth - 1);
		const maxY = Math.max(0, window.innerHeight - 1);
		vx = hasLastPos ? clamp(lastX, 0, maxX) : Math.round(maxX / 2);
		vy = hasLastPos ? clamp(lastY, 0, maxY) : Math.round(maxY / 2);

		document.documentElement.classList.add('vo-pointer-locked');
		hoverStyleEl?.remove();
		hoverStyleEl = document.createElement('style');
		hoverStyleEl.id = HOVER_STYLE_ID;
		hoverStyleEl.textContent = buildHoverMirrorCss();
		document.head.append(hoverStyleEl);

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

		const initialHit = hitTest();
		hovered = initialHit.target;
		hoveredChain = ancestorChain(initialHit.target);
		for (const el of hoveredChain) {
			try { el.setAttribute(HOVER_ATTR, '1'); } catch { /* detached */ }
		}
		currentCursor = resolveCursorSpec(initialHit.target);
		attachLockedListeners();
		renderFrame();
	};

	const exitLock = (): void => {
		if (!locked) return;
		locked = false;
		// Suppress any trailing trusted click/mouseup from the browser on the frozen lock origin
		suppressTrustedClickUntil = performance.now() + 160;
		if (rafId) {
			cancelAnimationFrame(rafId);
			rafId = 0;
		}
		dirty = false;
		detachLockedListeners();
		// If a mouse button was held down when exiting lock (e.g. Esc during drag), release it cleanly
		if (downTarget && downTarget.isConnected) {
			const target = downTarget;
			const win = downWin;
			const cx = downClientX;
			const cy = downClientY;
			downTarget = null;
			const PointerCtor = (win as unknown as typeof window).PointerEvent ?? PointerEvent;
			const MouseCtor = (win as unknown as typeof window).MouseEvent ?? MouseEvent;
			const init: MouseEventInit = { bubbles: true, cancelable: true, composed: true, view: win, clientX: cx, clientY: cy, button: 0, buttons: 0 };
			dispatchSafe(target, new PointerCtor('pointerup', { ...init, pointerId: activePointerId, pointerType: 'mouse', isPrimary: true }));
			dispatchSafe(target, new MouseCtor('mouseup', init));
		}
		downTarget = null;
		unlockedDownTarget = null;
		clearHoverState();
		document.documentElement.classList.remove('vo-pointer-locked');
		hoverStyleEl?.remove();
		hoverStyleEl = null;
		canvas?.remove();
		canvas = null;
		ctx = null;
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
	window.addEventListener('mousedown', trackUnlockedPointer, { capture: true, passive: true });
	window.addEventListener('pointerup', trackUnlockedPointer, { capture: true, passive: true });
	window.addEventListener('mouseup', trackUnlockedPointer, { capture: true, passive: true });
	window.addEventListener('click', suppressTrailingTrustedClick, true);
	document.addEventListener('pointerlockchange', handleLockChange);

	// sync in case pointer lock was already active when booting
	handleLockChange();

	const cleanup = (): void => {
		exitLock();
		window.removeEventListener('pointermove', trackUnlockedPointer, true);
		window.removeEventListener('mousemove', trackUnlockedPointer, true);
		window.removeEventListener('pointerdown', trackUnlockedPointer, true);
		window.removeEventListener('mousedown', trackUnlockedPointer, true);
		window.removeEventListener('pointerup', trackUnlockedPointer, true);
		window.removeEventListener('mouseup', trackUnlockedPointer, true);
		window.removeEventListener('click', suppressTrailingTrustedClick, true);
		document.removeEventListener('pointerlockchange', handleLockChange);
		if (installedCleanup === cleanup) installedCleanup = null;
	};
	installedCleanup = cleanup;
	return cleanup;
};
