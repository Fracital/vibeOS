// Packed Xcursor theme loader and live CSS cursor applier for vibeOS.
// Reads /themes/cursors.pack.gz (built by tooling/pack-cursors.mjs) using
// DecompressionStream('gzip') and deduplicated Blob URLs, then injects
// <style id="vibeos-cursor-theme"> scaled to xsettings /Gtk/CursorThemeSize.
import { assetUrl } from './types';
import { xfconf } from './xfconf';

export type CursorThemeId =
	| 'Default'
	| 'Adwaita'
	| 'Kittydog-Crystal-cursors'
	| 'Lily-Nekosenin'
	| 'Sweet-cursors'
	| 'WhiteSur-cursors';

export interface CursorThemeMeta {
	id: CursorThemeId;
	name: string;
}

export const cursorThemeCatalog: readonly CursorThemeMeta[] = [
	{ id: 'Default', name: 'Default' },
	{ id: 'Adwaita', name: 'Adwaita' },
	{ id: 'Kittydog-Crystal-cursors', name: 'Kittydog Crystal' },
	{ id: 'Lily-Nekosenin', name: 'Lily Nekosenin' },
	{ id: 'Sweet-cursors', name: 'Sweet-cursors' },
	{ id: 'WhiteSur-cursors', name: 'WhiteSur Cursors' },
];

export const normalizeCursorThemeId = (value: string | null | undefined): CursorThemeId => {
	if (!value || value === 'default' || value === 'Default' || value === 'system') return 'Default';
	if (value === 'kittydog' || value === 'Kittydog-Crystal-cursors') return 'Kittydog-Crystal-cursors';
	if (value === 'Adwaita') return 'Adwaita';
	if (value === 'Lily-Nekosenin') return 'Lily-Nekosenin';
	if (value === 'Sweet-cursors') return 'Sweet-cursors';
	if (value === 'WhiteSur-cursors') return 'WhiteSur-cursors';
	return 'Kittydog-Crystal-cursors';
};

// [offset, length, width, height, xhot, yhot]
type CursorSlot = [number, number, number, number, number, number];

interface PackedCursorThemeEntry {
	id: string;
	name: string;
	comment: string;
	roles: Record<string, CursorSlot>;
	preview: string[];
	previewCursors: Record<string, CursorSlot>;
}

interface LoadedCursorPack {
	themes: Record<string, PackedCursorThemeEntry>;
	payload: Uint8Array;
	blobUrls: Map<string, string>;
}

export interface CursorPreviewItem {
	name: string;
	url: string;
	width: number;
	height: number;
	xhot: number;
	yhot: number;
}

const packedBundleUrl = '/themes/cursors.pack.gz';
const styleElementId = 'vibeos-cursor-theme';

let packPromise: Promise<LoadedCursorPack> | null = null;

export const loadCursorPack = (): Promise<LoadedCursorPack> => {
	if (!packPromise) {
		packPromise = (async () => {
			const response = await fetch(assetUrl(packedBundleUrl));
			if (!response.ok) throw new Error('Cursor pack HTTP ' + response.status);
			const compressed = await response.arrayBuffer();
			if (typeof DecompressionStream !== 'function') {
				throw new Error('DecompressionStream is required to load cursor themes');
			}
			const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
			const raw = new Uint8Array(await new Response(stream).arrayBuffer());
			const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
			const headerLen = view.getUint32(0, true);
			const headerText = new TextDecoder().decode(raw.subarray(4, 4 + headerLen));
			const header = JSON.parse(headerText) as { version: number; themes: Record<string, PackedCursorThemeEntry> };
			const payload = raw.subarray(4 + headerLen);
			return { themes: header.themes, payload, blobUrls: new Map<string, string>() };
		})().catch((error) => {
			packPromise = null;
			throw error;
		});
	}
	return packPromise;
};

const getSlotBlobUrl = (pack: LoadedCursorPack, slot: CursorSlot): string => {
	const [offset, length] = slot;
	const key = `${offset}:${length}`;
	let url = pack.blobUrls.get(key);
	if (!url) {
		const slice = pack.payload.subarray(offset, offset + length);
		url = URL.createObjectURL(new Blob([new Uint8Array(slice)], { type: 'image/png' }));
		pack.blobUrls.set(key, url);
	}
	return url;
};

export const getCursorThemeIconUrl = async (themeId: string): Promise<string | null> => {
	const id = normalizeCursorThemeId(themeId);
	if (id === 'Default') return null;
	try {
		const pack = await loadCursorPack();
		const theme = pack.themes[id];
		if (!theme) return null;
		const slot = theme.previewCursors['left_ptr'] ?? theme.roles['default'];
		return slot ? getSlotBlobUrl(pack, slot) : null;
	} catch {
		return null;
	}
};

export const getCursorThemePreviewItems = async (themeId: string): Promise<CursorPreviewItem[]> => {
	const id = normalizeCursorThemeId(themeId);
	if (id === 'Default') return [];
	try {
		const pack = await loadCursorPack();
		const theme = pack.themes[id];
		if (!theme) return [];
		const items: CursorPreviewItem[] = [];
		for (const name of theme.preview) {
			const slot = theme.previewCursors[name];
			if (!slot) continue;
			items.push({
				name,
				url: getSlotBlobUrl(pack, slot),
				width: slot[2],
				height: slot[3],
				xhot: slot[4],
				yhot: slot[5],
			});
		}
		return items;
	} catch {
		return [];
	}
};

interface ScaledCursor {
	url: string;
	xhot: number;
	yhot: number;
	ownedBlob: boolean;
}

const MAX_SCALED_CACHE = 64;
const scaledCache = new Map<string, Promise<ScaledCursor>>();
let activeScaledKeys = new Set<string>();
let appliedCursorSpec = '';

const scaledCacheKey = (slot: CursorSlot, clampedSize: number): string => `${slot[0]}:${slot[1]}:${clampedSize}`;

const revokeScaledEntry = (entry: Promise<ScaledCursor>): void => {
	void entry.then(
		(scaled) => {
			if (scaled.ownedBlob && scaled.url.startsWith('blob:')) {
				URL.revokeObjectURL(scaled.url);
			}
		},
		() => {},
	);
};

const evictScaledCacheToCap = (): void => {
	if (scaledCache.size <= MAX_SCALED_CACHE) return;
	for (const [key, entry] of scaledCache) {
		if (scaledCache.size <= MAX_SCALED_CACHE) break;
		if (activeScaledKeys.has(key)) continue;
		scaledCache.delete(key);
		revokeScaledEntry(entry);
	}
};

const pruneScaledCacheForActive = (nextActiveKeys: Set<string>): void => {
	activeScaledKeys = nextActiveKeys;
	for (const [key, entry] of scaledCache) {
		if (activeScaledKeys.has(key)) continue;
		scaledCache.delete(key);
		revokeScaledEntry(entry);
	}
};

const loadHtmlImage = (url: string): Promise<HTMLImageElement> =>
	new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => reject(new Error('Failed to decode cursor PNG'));
		img.src = url;
	});

const canvasToBlobUrl = (canvas: HTMLCanvasElement): Promise<string> =>
	new Promise((resolve) => {
		if (typeof canvas.toBlob === 'function') {
			canvas.toBlob((blob) => {
				if (blob) {
					resolve(URL.createObjectURL(blob));
				} else {
					resolve(canvas.toDataURL('image/png'));
				}
			}, 'image/png');
		} else {
			resolve(canvas.toDataURL('image/png'));
		}
	});

const getCursorDpr = (): number =>
	typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1;

const formatCursorValue = (scaled: ScaledCursor, dpr: number, fallback: string): string => {
	if (dpr > 1) {
		const cssXhot = Math.max(0, Math.round(scaled.xhot / dpr));
		const cssYhot = Math.max(0, Math.round(scaled.yhot / dpr));
		return `image-set(url("${scaled.url}") ${dpr}x) ${cssXhot} ${cssYhot}, url("${scaled.url}") ${cssXhot} ${cssYhot}, ${fallback}`;
	}
	return `url("${scaled.url}") ${scaled.xhot} ${scaled.yhot}, ${fallback}`;
};

const getScaledCursor = (
	pack: LoadedCursorPack,
	slot: CursorSlot,
	size: number,
	dpr = 1,
): Promise<ScaledCursor> => {
	const [offset, length, width, height, xhot, yhot] = slot;
	const nativeMax = Math.max(width, height);
	const clampedSize = Math.min(64, Math.max(16, Math.round(size)));
	const safeDpr = Math.min(2, Math.max(1, dpr));
	const pixelSize = Math.min(64, Math.round(clampedSize * safeDpr));
	if (pixelSize === nativeMax) {
		return Promise.resolve({
			url: getSlotBlobUrl(pack, slot),
			xhot: Math.min(width - 1, Math.max(0, xhot)),
			yhot: Math.min(height - 1, Math.max(0, yhot)),
			ownedBlob: false,
		});
	}
	const key = scaledCacheKey(slot, pixelSize);
	let pending = scaledCache.get(key);
	if (pending) {
		// refresh insertion order for LRU eviction
		scaledCache.delete(key);
		scaledCache.set(key, pending);
		return pending;
	}
	pending = (async (): Promise<ScaledCursor> => {
		const srcUrl = getSlotBlobUrl(pack, slot);
		const img = await loadHtmlImage(srcUrl);
		const factor = pixelSize / nativeMax;
		const targetW = Math.max(1, Math.round(width * factor));
		const targetH = Math.max(1, Math.round(height * factor));
		const canvas = document.createElement('canvas');
		canvas.width = targetW;
		canvas.height = targetH;
		const ctx = canvas.getContext('2d');
		if (!ctx) {
			return {
				url: srcUrl,
				xhot: Math.min(width - 1, Math.max(0, xhot)),
				yhot: Math.min(height - 1, Math.max(0, yhot)),
				ownedBlob: false,
			};
		}
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = 'high';
		ctx.drawImage(img, 0, 0, targetW, targetH);
		const url = await canvasToBlobUrl(canvas);
		return {
			url,
			xhot: Math.min(targetW - 1, Math.max(0, Math.round((xhot * targetW) / width))),
			yhot: Math.min(targetH - 1, Math.max(0, Math.round((yhot * targetH) / height))),
			ownedBlob: url.startsWith('blob:'),
		};
	})().catch((err) => {
		if (scaledCache.get(key) === pending) scaledCache.delete(key);
		throw err;
	});
	scaledCache.set(key, pending);
	evictScaledCacheToCap();
	return pending;
};

export const getPackedCursorStyle = async (
	themeName: string,
	role: string,
	size: number,
	fallback: string,
): Promise<string> => {
	const id = normalizeCursorThemeId(themeName);
	if (id === 'Default') return fallback;
	try {
		const pack = await loadCursorPack();
		const theme = pack.themes[id];
		if (!theme) return fallback;
		const slot = theme.roles[role] ?? theme.previewCursors[role];
		if (!slot) return fallback;
		const dpr = getCursorDpr();
		const scaled = await getScaledCursor(pack, slot, size, dpr);
		return formatCursorValue(scaled, dpr, fallback);
	} catch {
		return fallback;
	}
};

const cssRoles = [
	'default',
	'pointer',
	'text',
	'wait',
	'progress',
	'help',
	'crosshair',
	'move',
	'all-scroll',
	'grab',
	'grabbing',
	'not-allowed',
	'no-drop',
	'copy',
	'ew-resize',
	'ns-resize',
	'nwse-resize',
	'nesw-resize',
	'col-resize',
	'row-resize',
	'zoom-in',
	'zoom-out',
] as const;

type CssRole = (typeof cssRoles)[number];

const legacyVarMap: Readonly<Record<string, CssRole>> = {
	default: 'default',
	pointer: 'pointer',
	text: 'text',
	wait: 'wait',
	progress: 'progress',
	help: 'help',
	crosshair: 'crosshair',
	move: 'move',
	grab: 'grab',
	grabbing: 'grabbing',
	'not-allowed': 'not-allowed',
	ew: 'ew-resize',
	ns: 'ns-resize',
	nwse: 'nwse-resize',
	nesw: 'nesw-resize',
};

const ensureStyleElement = (): HTMLStyleElement => {
	let el = document.getElementById(styleElementId) as HTMLStyleElement | null;
	if (!el) {
		el = document.createElement('style');
		el.id = styleElementId;
		document.head.append(el);
	}
	return el;
};

const getCursorTargets = (): HTMLElement[] => {
	const targets: HTMLElement[] = [document.documentElement];
	const root = document.getElementById('vibeos-root');
	if (root) targets.push(root);
	return targets;
};

let applyGeneration = 0;

export const applyCursorTheme = async (themeName: string, size: number): Promise<void> => {
	const generation = ++applyGeneration;
	const id = normalizeCursorThemeId(themeName);
	const clampedSize = Math.min(64, Math.max(16, Math.round(size || 24)));
	const targets = getCursorTargets();

	for (const target of targets) {
		target.dataset.cursorTheme = id;
		target.style.setProperty('--vo-cursor-size', String(clampedSize));
	}

	if (id === 'Default') {
		const el = document.getElementById(styleElementId);
		if (el) el.textContent = '';
		for (const target of targets) {
			for (const varName of Object.keys(legacyVarMap)) {
				target.style.removeProperty('--vo-cursor-' + varName);
			}
			for (const role of cssRoles) {
				target.style.removeProperty('--vo-cursor-' + role);
			}
		}
		if (appliedCursorSpec !== 'Default') {
			appliedCursorSpec = 'Default';
			pruneScaledCacheForActive(new Set());
		}
		return;
	}

	try {
		const pack = await loadCursorPack();
		if (generation !== applyGeneration) return;
		const theme = pack.themes[id];
		if (!theme) return;

		const dpr = getCursorDpr();
		const pixelSize = Math.min(64, Math.round(clampedSize * dpr));
		const resolved = new Map<CssRole, string>();
		const nextActiveKeys = new Set<string>();
		await Promise.all(
			cssRoles.map(async (role) => {
				const slot = theme.roles[role];
				if (!slot) return;
				const scaled = await getScaledCursor(pack, slot, clampedSize, dpr);
				if (scaled.ownedBlob) nextActiveKeys.add(scaledCacheKey(slot, pixelSize));
				resolved.set(role, formatCursorValue(scaled, dpr, role));
			}),
		);
		if (generation !== applyGeneration) return;

		for (const target of targets) {
			for (const [role, value] of resolved) {
				target.style.setProperty('--vo-cursor-' + role, value);
			}
			for (const [legacyKey, role] of Object.entries(legacyVarMap)) {
				const value = resolved.get(role);
				if (value) target.style.setProperty('--vo-cursor-' + legacyKey, value);
				else target.style.removeProperty('--vo-cursor-' + legacyKey);
			}
		}

		const c = (role: CssRole): string => resolved.get(role) ?? role;
		const rules: string[] = [
			`html, body, #vibeos-root, #vibeos-root .vo-window, #vibeos-root .vo-titlebar, #vibeos-root .vo-window-controls button { cursor: ${c('default')}; }`,
			`#vibeos-root a, #vibeos-root a * { cursor: ${c('pointer')}; }`,
			`#vibeos-root textarea, #vibeos-root input:not([type='range']):not([type='checkbox']):not([type='radio']):not([type='button']):not([type='submit']), #vibeos-root [contenteditable='true'] { cursor: ${c('text')}; }`,
			`#vibeos-root .vo-clock { cursor: ${c('help')}; }`,
			`#vibeos-root .vo-resize-left, #vibeos-root .vo-resize-right { cursor: ${c('ew-resize')}; }`,
			`#vibeos-root .vo-resize-top, #vibeos-root .vo-resize-bottom { cursor: ${c('ns-resize')}; }`,
			`#vibeos-root .vo-resize-top-left, #vibeos-root .vo-resize-bottom-right { cursor: ${c('nwse-resize')}; }`,
			`#vibeos-root .vo-resize-top-right, #vibeos-root .vo-resize-bottom-left { cursor: ${c('nesw-resize')}; }`,
		];
		ensureStyleElement().textContent = rules.join('\n');
		const nextSpec = `${id}:${clampedSize}:${dpr}`;
		if (appliedCursorSpec !== nextSpec) {
			appliedCursorSpec = nextSpec;
			pruneScaledCacheForActive(nextActiveKeys);
		} else {
			activeScaledKeys = nextActiveKeys;
		}
	} catch (error) {
		console.error('Failed to apply cursor theme ' + id, error);
	}
};

export const initCursorTheme = (): (() => void) => {
	const sync = (): void => {
		const theme = xfconf.getProperty('xsettings', '/Gtk/CursorThemeName');
		const size = xfconf.getProperty('xsettings', '/Gtk/CursorThemeSize');
		void applyCursorTheme(theme, size);
	};
	sync();
	return xfconf.subscribe((change) => {
		if (
			change.channel === 'xsettings' &&
			(change.path === '/Gtk/CursorThemeName' || change.path === '/Gtk/CursorThemeSize')
		) {
			sync();
		}
	});
};
