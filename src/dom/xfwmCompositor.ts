// xfwm4 4.20 src/compositor.c, gaussian through make_shadow (282-619).
// XRender uses an 8-bit alpha picture. Keep the integer truncations, the
// 26 opacity levels and the independent horizontal/vertical deltas.
const radius = 12;
export const gaussianSize = (Math.ceil(radius * 3) + 1) & ~1;
const center = gaussianSize / 2;
const stride = gaussianSize + 1;
let integral: Float64Array | null = null;
let topTable: Uint8Array | null = null;
let cornerTable: Uint8Array | null = null;
const cornerIndex = (opacity: number, x: number, y: number) => opacity * stride * stride + y * stride + x;

const sumGaussian = (opacity: number, x: number, y: number, width: number, height: number): number => {
	const fxStart = Math.max(0, center - x);
	const fxEnd = Math.min(gaussianSize, width + center - x);
	const fyStart = Math.max(0, center - y);
	const fyEnd = Math.min(gaussianSize, height + center - y);
	if (fxStart >= fxEnd || fyStart >= fyEnd) return 0;
	const p = integral!;
	const v =
		p[fyEnd * stride + fxEnd] -
		p[fyStart * stride + fxEnd] -
		p[fyEnd * stride + fxStart] +
		p[fyStart * stride + fxStart];
	return Math.trunc(Math.min(1, v) * opacity * 255);
};

// Build the Gaussian kernel, 2D prefix sum, and shadow lookup tables lazily on
// first shadow render rather than synchronously during initial module evaluation.
const ensureShadowTables = (): { top: Uint8Array; corner: Uint8Array } => {
	if (topTable && cornerTable) return { top: topTable, corner: cornerTable };
	const map = new Float64Array(gaussianSize * gaussianSize);
	let sum = 0;
	for (let y = 0; y < gaussianSize; y++) {
		for (let x = 0; x < gaussianSize; x++) {
			const g = (1 / Math.sqrt(2 * Math.PI * radius)) * Math.exp(-((x - center) ** 2 + (y - center) ** 2) / (2 * radius * radius));
			map[y * gaussianSize + x] = g;
			sum += g;
		}
	}
	const pref = new Float64Array(stride * stride);
	for (let y = 0; y < gaussianSize; y++) {
		let rowSum = 0;
		for (let x = 0; x < gaussianSize; x++) {
			rowSum += map[y * gaussianSize + x] / sum;
			pref[(y + 1) * stride + (x + 1)] = pref[y * stride + (x + 1)] + rowSum;
		}
	}
	integral = pref;
	const top = new Uint8Array(stride * 26);
	const corner = new Uint8Array(stride * stride * 26);
	for (let x = 0; x <= gaussianSize; x++) {
		top[25 * stride + x] = sumGaussian(1, x - center, center, gaussianSize * 2, gaussianSize * 2);
		for (let o = 0; o < 25; o++) top[o * stride + x] = Math.trunc(top[25 * stride + x] * o / 25);
		for (let y = 0; y <= x; y++) {
			const value = sumGaussian(1, x - center, y - center, gaussianSize * 2, gaussianSize * 2);
			corner[cornerIndex(25, x, y)] = corner[cornerIndex(25, y, x)] = value;
			for (let o = 0; o < 25; o++) {
				corner[cornerIndex(o, x, y)] = corner[cornerIndex(o, y, x)] = Math.trunc(value * o / 25);
			}
		}
	}
	topTable = top;
	cornerTable = corner;
	return { top, corner };
};

export interface ShadowDeltas {
	x: number;
	y: number;
	width: number;
	height: number;
}
export interface ShadowMask {
	x: number;
	y: number;
	width: number;
	height: number;
	alpha: Uint8Array;
}
export const shadowGeometry = (width: number, height: number, delta: ShadowDeltas) => ({
	x: -3 * radius / 2 + delta.x,
	y: -3 * radius / 2 + delta.y,
	width: width + gaussianSize - delta.width - delta.x,
	height: height + gaussianSize - delta.height - delta.y,
});

export const makeShadow = (width: number, height: number, opacity: number, delta: ShadowDeltas): ShadowMask | null => {
	const { top, corner } = ensureShadowTables();
	const geometry = shadowGeometry(width, height, delta);
	const sw = geometry.width;
	const sh = geometry.height;
	if (sw < 1 || sh < 1) return null;
	opacity = Math.max(0, Math.min(1, opacity));
	const opacityInt = Math.trunc(opacity * 25);
	const alpha = new Uint8Array(sw * sh);
	alpha.fill(top[opacityInt * stride + gaussianSize]);
	const xl = Math.min(gaussianSize, Math.ceil(sw / 2));
	const yl = Math.min(gaussianSize, Math.ceil(sh / 2));
	for (let y = 0; y < yl; y++) {
		for (let x = 0; x < xl; x++) {
			const d = xl === gaussianSize && yl === gaussianSize
				? corner[cornerIndex(opacityInt, x, y)]
				: sumGaussian(opacity, x - center, y - center, width, height);
			alpha[y * sw + x] = alpha[(sh - y - 1) * sw + x] = alpha[(sh - y - 1) * sw + sw - x - 1] = alpha[y * sw + sw - x - 1] = d;
		}
	}
	const diff = sw - 2 * gaussianSize;
	if (diff > 0 && yl > 0) {
		for (let y = 0; y < yl; y++) {
			const d = yl === gaussianSize ? top[opacityInt * stride + y] : sumGaussian(opacity, center, y - center, width, height);
			alpha.fill(d, y * sw + gaussianSize, y * sw + gaussianSize + diff);
			alpha.fill(d, (sh - y - 1) * sw + gaussianSize, (sh - y - 1) * sw + gaussianSize + diff);
		}
	}
	for (let x = 0; x < xl; x++) {
		const d = xl === gaussianSize ? top[opacityInt * stride + x] : sumGaussian(opacity, x - center, center, width, height);
		for (let y = gaussianSize; y < sh - gaussianSize; y++) alpha[y * sw + x] = alpha[y * sw + sw - x - 1] = d;
	}
	return { ...geometry, alpha };
};

// shadow_picture and win_extents: the browser's retained image is the A8
// picture converted to black RGBA. Large masks share a nine-slice texture,
// whose constant center and straight edges are stretched, never blurred.
// This keeps moving and resizing a window from rebuilding its shadow.
const images = new Map<string, string>();
const maskImage = (width: number, height: number, opacity: number, delta: ShadowDeltas, sliced: boolean, padX = 0, padY = 0, padRight = 0, padBottom = 0): string | null => {
	const key = sliced ? 'tile:' + Math.trunc(opacity * 25) : [width, height, opacity, delta.x, delta.y, delta.width, delta.height, padX, padY, padRight, padBottom].join(':');
	const cached = images.get(key);
	if (cached) return cached;
	const mask = sliced
		? makeShadow(gaussianSize + 1, gaussianSize + 1, opacity, { x: 0, y: 0, width: 0, height: 0 })
		: makeShadow(width, height, opacity, delta);
	if (!mask) return null;
	const canvas = document.createElement('canvas');
	canvas.width = mask.width + padX + padRight;
	canvas.height = mask.height + padY + padBottom;
	const ctx = canvas.getContext('2d');
	if (!ctx) return null;
	const pixels = ctx.createImageData(canvas.width, canvas.height);
	const left = Math.max(0, -mask.x);
	const top = Math.max(0, -mask.y);
	const right = Math.min(mask.width, width - mask.x);
	const bottom = Math.min(mask.height, height - mask.y);
	for (let y = 0; y < mask.height; y++) {
		for (let x = 0; x < mask.width; x++) {
			const i = y * mask.width + x;
			if (sliced || x < left || x >= right || y < top || y >= bottom) pixels.data[((y + padY) * canvas.width + x + padX) * 4 + 3] = mask.alpha[i];
		}
	}
	ctx.putImageData(pixels, 0, 0);
	const url = canvas.toDataURL('image/png');
	// cap the cache for short-lived/small tooltips and custom settings
	if (images.size >= 128) images.delete(images.keys().next().value!);
	images.set(key, url);
	return url;
};

export interface ShadowStyle {
	opacity: number;
	delta: ShadowDeltas;
	scale: number;
}

// Paint the shadow as a separate stacking sibling, not as part of the
// translucent window. XRender subtracts the window border region before
// compositing (compositor.c:2558-2566). The polygon is the same rectangular
// subtraction, with a second contour of opposite winding.
const shadowStyles = new WeakMap<HTMLElement, string>();
export const styleShadow = (
	shadow: HTMLElement, x: number, y: number, width: number, height: number, options: ShadowStyle,
): void => {
	const { opacity, delta, scale } = options;
	const w = Math.round(width * scale);
	const h = Math.round(height * scale);
	const geometry = shadowGeometry(w, h, delta);
	const sw = geometry.width;
	const sh = geometry.height;
	if (sw < 1 || sh < 1 || opacity <= 0) {
		shadow.hidden = true;
		return;
	}
	const sx = x + geometry.x / scale;
	const sy = y + geometry.y / scale;
	shadow.style.left = Math.floor(sx) + 'px';
	shadow.style.top = Math.floor(sy) + 'px';
	const integralScale = Number.isInteger(scale);
	const padX = integralScale ? Math.round((sx - Math.floor(sx)) * scale) : 0;
	const padY = integralScale ? Math.round((sy - Math.floor(sy)) * scale) : 0;
	const padRight = integralScale ? (scale - (sw + padX) % scale) % scale : 0;
	const padBottom = integralScale ? (scale - (sh + padY) % scale) % scale : 0;
	shadow.style.transform = integralScale ? 'none' : `translate(${sx - Math.floor(sx)}px,${sy - Math.floor(sy)}px)`;
	const signature = [w, h, opacity, delta.x, delta.y, delta.width, delta.height, scale, padX, padY, padRight, padBottom].join(':');
	if (shadowStyles.get(shadow) === signature) {
		shadow.hidden = false;
		return;
	}
	// CSS border-image snaps fractional CSS-pixel edges differently in the
	// browsers. At higher DPR retain the exact device-pixel mask instead.
	const sliced = scale === 1 && sw >= gaussianSize * 2 + 1 && sh >= gaussianSize * 2 + 1;
	const url = maskImage(w, h, opacity, delta, sliced, padX, padY, padRight, padBottom);
	if (!url) {
		shadow.hidden = true;
		return;
	}
	const left = Math.max(0, -geometry.x);
	const top = Math.max(0, -geometry.y);
	const right = Math.min(sw, w - geometry.x);
	const bottom = Math.min(sh, h - geometry.y);
	const p = (a: number, b: number) => (a / scale) + 'px ' + (b / scale) + 'px';
	const points = [p(0, 0), p(sw, 0), p(sw, sh), p(0, sh), p(0, 0)];
	if (right > left && bottom > top) points.push(p(left, top), p(left, bottom), p(right, bottom), p(right, top), p(left, top), p(0, 0));
	Object.assign(shadow.style, {
		width: (sw + padX + padRight) / scale + 'px',
		height: (sh + padY + padBottom) / scale + 'px',
		clipPath: sliced ? 'polygon(evenodd,' + points.join(',') + ')' : 'none',
		borderImage: sliced ? 'url("' + url + '") ' + gaussianSize + ' fill / ' + (gaussianSize / scale) + 'px / 0 stretch' : 'none',
		backgroundImage: sliced ? 'none' : 'url("' + url + '")',
		backgroundSize: '100% 100%',
	});
	shadowStyles.set(shadow, signature);
	shadow.hidden = false;
};

interface CompositorSettings {
	enabled: boolean;
	frame: boolean;
	popup: boolean;
	dock: boolean;
	frameOpacity: number;
	shadowOpacity: number;
	delta: ShadowDeltas;
}
const selector = [
	'.vo-windows > .vo-window',
	'.vo-gtk-overlay:not(.vo-gtk-underlay) > .vo-gtk-surface',
	'.vo-panel',
	'[data-wm-kind="dock"] > *',
	'.vo-application-menu',
	'.vo-panel-popup',
	'.vo-directory-menu-popup',
	'.vo-desktop-popup',
	'.vo-xfwm-tabwin',
].join(',');

const outsidePopupSelector = '.vgtk-menu-surface';

// Track only WM surfaces and their geometry, not the contents of windows.
// A drag repositions its retained image; neither GTK damage nor an HTML
// application's DOM changes regenerate any alpha picture.
export const installCompositorShadows = (root: HTMLElement, settings: () => CompositorSettings): { refresh: () => void; dispose: () => void } => {
	const targets = new Map<HTMLElement, { shadow: HTMLElement; observer: MutationObserver }>();
	let options = settings();
	let frame = 0;
	const pending = new Set<HTMLElement>();
	type ShadowMeasurement =
		| { shadow: HTMLElement; hidden: true }
		| { shadow: HTMLElement; hidden: false; zIndex: string; x: number; y: number; width: number; height: number; opacity: number };
	const measure = (target: HTMLElement): ShadowMeasurement | null => {
		const entry = targets.get(target);
		if (!entry) return null;
		const { shadow } = entry;
		const isFrame = target.classList.contains('vo-window');
		const dock = target.classList.contains('vo-panel') || target.dataset.gtkShell === 'panel' || target.dataset.gtkCompositor === 'dock' || target.parentElement?.dataset.wmKind === 'dock';
		const popup = target.dataset.gtkTemp != null || target.dataset.gtkCompositor === 'popup' || !isFrame && !dock && !target.classList.contains('vo-gtk-surface');
		const regular = isFrame || target.dataset.gtkCompositor === 'frame';
		const allowed = target.dataset.gtkCompositor !== 'none' && (dock ? options.dock : popup ? options.popup : regular && options.frame);
		if (!options.enabled || !allowed || target.hidden || target.classList.contains('vo-workspace-hidden') ||
			target.classList.contains('vo-maximized') || target.classList.contains('vo-xfwm-fullscreen')) {
			return { shadow, hidden: true };
		}
		const css = getComputedStyle(target);
		if (css.display === 'none' || css.visibility !== 'visible') {
			return { shadow, hidden: true };
		}
		// left and top are relative to the same containing block as the shadow.
		// offsetLeft rounds half-pixel centered positions, so use computed values
		// for the usual absolute frames and Broadway canvases.
		const x = css.left.endsWith('px') ? parseFloat(css.left) : target.offsetLeft;
		const y = css.top.endsWith('px') ? parseFloat(css.top) : target.offsetTop;
		const width = css.width.endsWith('px') && css.boxSizing === 'border-box' ? parseFloat(css.width) : target.offsetWidth;
		const height = css.height.endsWith('px') && css.boxSizing === 'border-box' ? parseFloat(css.height) : target.offsetHeight;
		if (width < 1 || height < 1 || popup && width >= innerWidth && height >= innerHeight) {
			return { shadow, hidden: true };
		}
		// compositor.c:2009-2014 uses the applied client opacity, also for
		// shadows on popup and dock windows; frame_opacity applies to all.
		const opacity = options.frameOpacity * options.shadowOpacity * Number(css.opacity);
		return { shadow, hidden: false, zIndex: css.zIndex, x, y, width, height, opacity };
	};
	const flush = (): void => {
		frame = 0;
		const measurements: ShadowMeasurement[] = [];
		for (const target of pending) {
			const m = measure(target);
			if (m) measurements.push(m);
		}
		pending.clear();
		const scale = window.devicePixelRatio || 1;
		for (const m of measurements) {
			if (m.hidden) {
				m.shadow.hidden = true;
				continue;
			}
			m.shadow.style.zIndex = m.zIndex;
			styleShadow(m.shadow, m.x, m.y, m.width, m.height, { opacity: m.opacity, delta: options.delta, scale });
		}
	};
	const queue = (target: HTMLElement): void => {
		pending.add(target);
		if (!frame) frame = requestAnimationFrame(flush);
	};
	const sizes = new ResizeObserver(entries => {
		for (const entry of entries) queue(entry.target as HTMLElement);
	});
	const add = (target: HTMLElement): void => {
		if (targets.has(target) || !target.parentElement) return;
		const shadow = document.createElement('div');
		shadow.className = 'vo-xfwm-shadow';
		shadow.setAttribute('aria-hidden', 'true');
		shadow.hidden = true;
		target.before(shadow);
		const observer = new MutationObserver(() => queue(target));
		observer.observe(target, { attributes: true, attributeFilter: ['style', 'class', 'hidden', 'data-gtk-shell', 'data-gtk-temp', 'data-gtk-compositor'] });
		targets.set(target, { shadow, observer });
		sizes.observe(target);
		queue(target);
	};
	const remove = (target: HTMLElement): void => {
		const entry = targets.get(target);
		if (!entry) return;
		entry.observer.disconnect();
		entry.shadow.remove();
		sizes.unobserve(target);
		targets.delete(target);
		pending.delete(target);
	};
	const discover = (node: Element): void => {
		if (node instanceof HTMLElement && node.matches(selector)) add(node);
		for (const target of node.querySelectorAll<HTMLElement>(selector)) add(target);
	};
	const children = new MutationObserver(records => {
		let changed = false;
		for (const record of records) {
			if (record.target instanceof Element && record.target.closest('.vo-window, .vo-gtk-surface')) continue;
			changed = true;
			for (const node of record.addedNodes) {
				if (node instanceof Element && !node.classList.contains('vo-xfwm-shadow')) discover(node);
			}
		}
		if (!changed) return;
		for (const [target, entry] of targets) {
			if (!root.contains(target) ? !isOutsidePopup(target) : !target.matches(selector)) remove(target);
			else if (entry.shadow.nextElementSibling !== target) {
				target.before(entry.shadow);
				queue(target);
			}
		}
	});
	children.observe(root, { childList: true, subtree: true });
	discover(root);
	// A JS port's GtkMenu maps its surface on document.body, outside ROOT,
	// like an override-redirect window; xfwm4 composites it as a popup.
	const body = root.ownerDocument.body;
	const isOutsidePopup = (target: HTMLElement): boolean => target.parentElement === body && target.matches(outsidePopupSelector);
	const popups = new MutationObserver(() => {
		for (const node of body.children) if (node instanceof HTMLElement && isOutsidePopup(node)) add(node);
		for (const [target, entry] of [...targets]) {
			if (root.contains(target)) continue;
			if (!isOutsidePopup(target)) remove(target);
			else if (entry.shadow.nextElementSibling !== target) {
				target.before(entry.shadow);
				queue(target);
			}
		}
	});
	popups.observe(body, { childList: true });
	for (const node of body.children) if (node instanceof HTMLElement && isOutsidePopup(node)) add(node);
	const refresh = (): void => {
		options = settings();
		for (const target of targets.keys()) queue(target);
	};
	const shell = new MutationObserver(refresh);
	shell.observe(root, { attributes: true, attributeFilter: ['data-native-shell'] });
	let lastDpr = window.devicePixelRatio || 1;
	const onResize = (): void => {
		const dpr = window.devicePixelRatio || 1;
		if (dpr === lastDpr) return;
		lastDpr = dpr;
		refresh();
	};
	window.addEventListener('resize', onResize);
	return {
		refresh,
		dispose: () => {
			children.disconnect();
			popups.disconnect();
			shell.disconnect();
			sizes.disconnect();
			window.removeEventListener('resize', onResize);
			if (frame) cancelAnimationFrame(frame);
			for (const target of targets.keys()) remove(target);
		},
	};
};
