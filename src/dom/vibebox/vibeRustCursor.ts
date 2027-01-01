// Maps guest cursor state (system cursor name from public/vibedos-boot/cursors-<set> or
// Win16/9x bitmap from guest memory) to CSS `cursor` at display scale for hardware compositing.
// Falls back to the era arrow (user32 IDC_ARROW or aero_arrow on Win7+) until known.

interface CursorBitmap {
	url: string;
	width: number;
	height: number;
	hotX: number;
	hotY: number;
	name?: string;
}

interface CursorEntry {
	width: number;
	height: number;
	hotX: number;
	hotY: number;
	file?: string;
	frames?: number;
}

// the same arrows vibeDosHost.ts falls back to (tooling/extract-windows-boot-assets.mjs writes them)
const CLASSIC_ARROW: CursorBitmap = { url: '/vibedos-boot/cursor-xp-arrow.png', width: 32, height: 32, hotX: 10, hotY: 10 };
const AERO_ARROW: CursorBitmap = { url: '/vibedos-boot/cursor-aero-arrow.png', width: 32, height: 32, hotX: 10, hotY: 10 };
// Chromium refuses cursor images above 128 CSS px
const CSS_CURSOR_MAX = 128;

// Cursor drop shadows are disabled globally to prevent alpha halo artifacting on CSS cursor: url().

export function cursorEraForPreset(id: string | null | undefined): string | null {
	if (!id) return null;
	const s = id.trim().toLowerCase();
	if (!s) return null;
	for (const nonWin of [
		'msdos', 'freedos', 'drdos', 'freegem', 'psychdos', 'cpm', 'reactos', 'elks',
		'openbsd', 'linux', 'ubuntu', 'debian', 'alpine', 'kolibri', 'haiku', 'serenity',
		'redox', 'bsd', 'minix', 'plan9',
	]) {
		if (s.includes(nonWin)) return null;
	}
	if (
		s.includes('win101') ||
		s.includes('windows 1.') ||
		s.includes('win203') ||
		s.includes('windows 2.') ||
		s.includes('win30') ||
		s.includes('win31') ||
		s.includes('windows 3')
	) {
		return 'win31';
	}
	if (
		s.includes('wince') ||
		s.includes('windows ce') ||
		s.includes('win95') ||
		s.includes('windows 95') ||
		s.includes('win98') ||
		s.includes('windows 98') ||
		s.includes('winme') ||
		s.includes('windows me')
	) {
		return 'win9x';
	}
	if (s.includes('winnt') || s.includes('windows nt')) return 'nt4';
	if (s.includes('win2k') || s.includes('windows 2000')) return 'win2k';
	if (s.includes('winxp') || s.includes('windows xp') || s.includes('sandboxp')) return 'xp';
	if (
		s.includes('winvista') ||
		s.includes('vista') ||
		s.includes('tiny7') ||
		s.includes('win7') ||
		s.includes('windows 7')
	) {
		return 'win7';
	}
	if (
		s.includes('tiny81') ||
		s.includes('win81') ||
		s.includes('windows 8.1') ||
		s.includes('win8') ||
		s.includes('windows 8')
	) {
		return 'win81';
	}
	if (s.includes('tiny11') || s.includes('win11') || s.includes('windows 11')) return 'win11';
	if (s.includes('tiny10') || s.includes('win10') || s.includes('windows 10')) return 'win10';
	return null;
}

// Synthesized cursor drop shadows are disabled: browser/compositor alpha quantization on
// cursor: url() produces halo artifacting. Keep cursor bitmaps crisp and unshadowed.
export function eraUsesCursorShadow(_era: string | null): boolean {
	return false;
}

// Windows XOR-inverts ibeam and cross over dark windows; CSS url() cannot XOR-invert,
// so composite a 1px white outer halo (#FFFFFF, alpha 220/255) around opaque dark pixels.
export function cursorNeedsWhiteHalo(name: string | null | undefined): boolean {
	if (!name) return false;
	const n = name.trim().toLowerCase();
	return n === 'ibeam' || n === 'cross';
}

export function applyWhiteCursorHalo(
	rgba: Uint8ClampedArray | Uint8Array,
	width: number,
	height: number
): Uint8ClampedArray<ArrayBuffer> {
	const pixelCount = width * height;
	const out = new Uint8ClampedArray(rgba);
	if (width <= 0 || height <= 0 || rgba.length !== pixelCount * 4) return out;

	const darkMask = new Uint8Array(pixelCount);
	for (let i = 0; i < pixelCount; i++) {
		const off = i * 4;
		if (rgba[off + 3] >= 128 && rgba[off] < 96 && rgba[off + 1] < 96 && rgba[off + 2] < 96) {
			darkMask[i] = 1;
		}
	}

	const HALO_ALPHA = 220;
	const haF = HALO_ALPHA / 255;

	for (let y = 0; y < height; y++) {
		const y0 = y > 0 ? y - 1 : 0;
		const y1 = y + 1 < height ? y + 1 : height - 1;
		for (let x = 0; x < width; x++) {
			const idx = y * width + x;
			const off = idx * 4;
			const fa = rgba[off + 3];
			if (fa === 255) continue;

			const x0 = x > 0 ? x - 1 : 0;
			const x1 = x + 1 < width ? x + 1 : width - 1;
			let nearDark = false;
			for (let ny = y0; ny <= y1 && !nearDark; ny++) {
				const row = ny * width;
				for (let nx = x0; nx <= x1; nx++) {
					if (darkMask[row + nx]) {
						nearDark = true;
						break;
					}
				}
			}
			if (!nearDark) continue;

			if (fa === 0) {
				out[off] = 255;
				out[off + 1] = 255;
				out[off + 2] = 255;
				out[off + 3] = HALO_ALPHA;
			} else {
				const faF = fa / 255;
				const backW = haF * (1 - faF);
				const outA = Math.min(1, Math.max(0, faF + backW));
				if (outA > 0) {
					out[off] = Math.round((rgba[off] * faF + 255 * backW) / outA);
					out[off + 1] = Math.round((rgba[off + 1] * faF + 255 * backW) / outA);
					out[off + 2] = Math.round((rgba[off + 2] * faF + 255 * backW) / outA);
					out[off + 3] = Math.round(outA * 255);
				}
			}
		}
	}

	return out;
}

export function hasBakedCursorShadow(rgba: Uint8ClampedArray | Uint8Array): boolean {
	let softDark = 0;
	for (let i = 0; i + 3 < rgba.length; i += 4) {
		const a = rgba[i + 3];
		if (a >= 8 && a <= 200 && rgba[i] < 64 && rgba[i + 1] < 64 && rgba[i + 2] < 64) {
			softDark++;
			if (softDark >= 4) return true;
		}
	}
	return false;
}

export function hasVisibleCursorPixels(rgba: Uint8ClampedArray | Uint8Array | null | undefined): boolean {
	if (!rgba || rgba.length < 4 || (rgba.length & 3) !== 0) return false;
	const pixelCount = rgba.length >>> 2;
	let visible = 0;
	let maxAlpha = 0;
	let flips = 0;
	let prevOpaque = false;
	let prevLight = false;
	const colors = pixelCount >= 256 ? new Set<number>() : null;
	for (let p = 0; p < pixelCount; p++) {
		const i = p << 2;
		const a = rgba[i + 3];
		if (a > maxAlpha) maxAlpha = a;
		const opaque = a >= 16;
		const light = opaque && (rgba[i] + rgba[i + 1] + rgba[i + 2]) >= 384;
		if (opaque) {
			visible++;
			if (colors && colors.size <= 64) {
				colors.add((rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2]);
			}
		}
		if (p > 0 && (opaque !== prevOpaque || (opaque && prevOpaque && light !== prevLight))) {
			flips++;
		}
		prevOpaque = opaque;
		prevLight = light;
	}
	if (visible === 0 || maxAlpha < 16) return false;
	// Reject uninitialized/corrupt RAM noise decoded as a filled or salt-and-pepper block.
	if (pixelCount >= 256 && (visible * 10 > pixelCount * 7 || flips * 10 > pixelCount * 4)) {
		return false;
	}
	if (colors && visible * 20 > pixelCount * 17 && colors.size > 48) {
		return false;
	}
	return true;
}

export type CursorScheme =
	| 'normal'
	| 'large'
	| 'extra_large'
	| 'inverted'
	| 'inverted_large'
	| 'inverted_extra_large'
	| 'black'
	| 'black_large'
	| 'black_extra_large'
	| 'standard_large'
	| 'standard_extra_large';

export const CURSOR_SCHEMES: readonly { id: CursorScheme; label: string }[] = Object.freeze([
	{ id: 'normal', label: 'Windows Aero (system scheme)' },
	{ id: 'large', label: 'Windows Aero (large)' },
	{ id: 'extra_large', label: 'Windows Aero (extra large)' },
	{ id: 'inverted', label: 'Windows Inverted' },
	{ id: 'inverted_large', label: 'Windows Inverted (large)' },
	{ id: 'inverted_extra_large', label: 'Windows Inverted (extra large)' },
	{ id: 'black', label: 'Windows Black' },
	{ id: 'black_large', label: 'Windows Black (large)' },
	{ id: 'black_extra_large', label: 'Windows Black (extra large)' },
	{ id: 'standard_large', label: 'Windows Standard (large)' },
	{ id: 'standard_extra_large', label: 'Windows Standard (extra large)' },
]);

const SCHEME_FILE_CANDIDATES: Readonly<Record<string, Readonly<Partial<Record<CursorScheme, readonly string[]>>>>> = {
	arrow: {
		normal: ['aero_arrow.cur'],
		large: ['aero_arrow_l.cur', 'larrow.cur', 'arrow_m.cur'],
		extra_large: ['aero_arrow_xl.cur', 'arrow_l.cur'],
		inverted: ['arrow_i.cur'],
		inverted_large: ['arrow_im.cur'],
		inverted_extra_large: ['arrow_il.cur'],
		black: ['arrow_r.cur'],
		black_large: ['arrow_rm.cur'],
		black_extra_large: ['arrow_rl.cur'],
		standard_large: ['larrow.cur', 'arrow_m.cur'],
		standard_extra_large: ['arrow_l.cur'],
	},
	ibeam: {
		large: ['libeam.cur', 'beam_m.cur'],
		extra_large: ['beam_l.cur', 'libeam.cur'],
		inverted: ['beam_i.cur'],
		inverted_large: ['beam_im.cur'],
		inverted_extra_large: ['beam_il.cur'],
		black: ['beam_r.cur'],
		black_large: ['beam_rm.cur'],
		black_extra_large: ['beam_rl.cur'],
		standard_large: ['libeam.cur', 'beam_m.cur'],
		standard_extra_large: ['beam_l.cur'],
	},
	wait: {
		normal: ['aero_busy.ani'],
		large: ['aero_busy_l.ani', 'lwait.cur', 'busy_m.cur'],
		extra_large: ['aero_busy_xl.ani', 'busy_l.cur'],
		inverted: ['busy_i.cur'],
		inverted_large: ['busy_im.cur'],
		inverted_extra_large: ['busy_il.cur'],
		black: ['busy_r.cur'],
		black_large: ['busy_rm.cur'],
		black_extra_large: ['busy_rl.cur'],
		standard_large: ['lwait.cur', 'busy_m.cur'],
		standard_extra_large: ['busy_l.cur'],
	},
	appstarting: {
		normal: ['aero_working.ani'],
		large: ['aero_working_l.ani', 'lappstrt.cur', 'wait_m.cur'],
		extra_large: ['aero_working_xl.ani', 'wait_l.cur'],
		inverted: ['wait_i.cur'],
		inverted_large: ['wait_im.cur'],
		inverted_extra_large: ['wait_il.cur'],
		black: ['wait_r.cur'],
		black_large: ['wait_rm.cur'],
		black_extra_large: ['wait_rl.cur'],
		standard_large: ['lappstrt.cur', 'wait_m.cur'],
		standard_extra_large: ['wait_l.cur'],
	},
	cross: {
		large: ['lcross.cur', 'cross_m.cur'],
		extra_large: ['cross_l.cur', 'lcross.cur'],
		inverted: ['cross_i.cur'],
		inverted_large: ['cross_im.cur'],
		inverted_extra_large: ['cross_il.cur'],
		black: ['cross_r.cur'],
		black_large: ['cross_rm.cur'],
		black_extra_large: ['cross_rl.cur'],
		standard_large: ['lcross.cur', 'cross_m.cur'],
		standard_extra_large: ['cross_l.cur'],
	},
	uparrow: {
		normal: ['aero_up.cur'],
		large: ['aero_up_l.cur', 'up_m.cur'],
		extra_large: ['aero_up_xl.cur', 'up_l.cur'],
		inverted: ['up_i.cur'],
		inverted_large: ['up_im.cur'],
		inverted_extra_large: ['up_il.cur'],
		black: ['up_r.cur'],
		black_large: ['up_rm.cur'],
		black_extra_large: ['up_rl.cur'],
		standard_large: ['up_m.cur'],
		standard_extra_large: ['up_l.cur'],
	},
	sizenwse: {
		normal: ['aero_nwse.cur'],
		large: ['aero_nwse_l.cur', 'lnwse.cur', 'size2_m.cur'],
		extra_large: ['aero_nwse_xl.cur', 'size2_l.cur'],
		inverted: ['size2_i.cur'],
		inverted_large: ['size2_im.cur'],
		inverted_extra_large: ['size2_il.cur'],
		black: ['size2_r.cur'],
		black_large: ['size2_rm.cur'],
		black_extra_large: ['size2_rl.cur'],
		standard_large: ['lnwse.cur', 'size2_m.cur'],
		standard_extra_large: ['size2_l.cur'],
	},
	sizenesw: {
		normal: ['aero_nesw.cur'],
		large: ['aero_nesw_l.cur', 'lnesw.cur', 'size1_m.cur'],
		extra_large: ['aero_nesw_xl.cur', 'size1_l.cur'],
		inverted: ['size1_i.cur'],
		inverted_large: ['size1_im.cur'],
		inverted_extra_large: ['size1_il.cur'],
		black: ['size1_r.cur'],
		black_large: ['size1_rm.cur'],
		black_extra_large: ['size1_rl.cur'],
		standard_large: ['lnesw.cur', 'size1_m.cur'],
		standard_extra_large: ['size1_l.cur'],
	},
	sizewe: {
		normal: ['aero_ew.cur'],
		large: ['aero_ew_l.cur', 'lwe.cur', 'size3_m.cur'],
		extra_large: ['aero_ew_xl.cur', 'size3_l.cur'],
		inverted: ['size3_i.cur'],
		inverted_large: ['size3_im.cur'],
		inverted_extra_large: ['size3_il.cur'],
		black: ['size3_r.cur'],
		black_large: ['size3_rm.cur'],
		black_extra_large: ['size3_rl.cur'],
		standard_large: ['lwe.cur', 'size3_m.cur'],
		standard_extra_large: ['size3_l.cur'],
	},
	sizens: {
		normal: ['aero_ns.cur'],
		large: ['aero_ns_l.cur', 'lns.cur', 'size4_m.cur'],
		extra_large: ['aero_ns_xl.cur', 'size4_l.cur'],
		inverted: ['size4_i.cur'],
		inverted_large: ['size4_im.cur'],
		inverted_extra_large: ['size4_il.cur'],
		black: ['size4_r.cur'],
		black_large: ['size4_rm.cur'],
		black_extra_large: ['size4_rl.cur'],
		standard_large: ['lns.cur', 'size4_m.cur'],
		standard_extra_large: ['size4_l.cur'],
	},
	sizeall: {
		normal: ['aero_move.cur'],
		large: ['aero_move_l.cur', 'lmove.cur', 'move_m.cur'],
		extra_large: ['aero_move_xl.cur', 'move_l.cur'],
		inverted: ['move_i.cur'],
		inverted_large: ['move_im.cur'],
		inverted_extra_large: ['move_il.cur'],
		black: ['move_r.cur'],
		black_large: ['move_rm.cur'],
		black_extra_large: ['move_rl.cur'],
		standard_large: ['lmove.cur', 'move_m.cur'],
		standard_extra_large: ['move_l.cur'],
	},
	no: {
		normal: ['aero_unavail.cur'],
		large: ['aero_unavail_l.cur', 'lnodrop.cur', 'no_m.cur'],
		extra_large: ['aero_unavail_xl.cur', 'no_l.cur'],
		inverted: ['no_i.cur'],
		inverted_large: ['no_im.cur'],
		inverted_extra_large: ['no_il.cur'],
		black: ['no_r.cur'],
		black_large: ['no_rm.cur'],
		black_extra_large: ['no_rl.cur'],
		standard_large: ['lnodrop.cur', 'no_m.cur'],
		standard_extra_large: ['no_l.cur'],
	},
	hand: {
		normal: ['aero_link.cur'],
		large: ['aero_link_l.cur'],
		extra_large: ['aero_link_xl.cur'],
		inverted: ['aero_link_i.cur'],
		inverted_large: ['aero_link_im.cur'],
		inverted_extra_large: ['aero_link_il.cur'],
	},
	help: {
		normal: ['aero_helpsel.cur'],
		large: ['aero_helpsel_l.cur', 'help_m.cur'],
		extra_large: ['aero_helpsel_xl.cur', 'help_l.cur'],
		inverted: ['help_i.cur'],
		inverted_large: ['help_im.cur'],
		inverted_extra_large: ['help_il.cur'],
		black: ['help_r.cur'],
		black_large: ['help_rm.cur'],
		black_extra_large: ['help_rl.cur'],
		standard_large: ['help_m.cur'],
		standard_extra_large: ['help_l.cur'],
	},
	nwpen: {
		normal: ['aero_pen.cur'],
		large: ['aero_pen_l.cur', 'pen_m.cur'],
		extra_large: ['aero_pen_xl.cur', 'pen_l.cur'],
		inverted: ['pen_i.cur'],
		inverted_large: ['pen_im.cur'],
		inverted_extra_large: ['pen_il.cur'],
		black: ['pen_r.cur'],
		black_large: ['pen_rm.cur'],
		black_extra_large: ['pen_rl.cur'],
		standard_large: ['pen_m.cur'],
		standard_extra_large: ['pen_l.cur'],
	},
	person: {
		normal: ['aero_person.cur'],
		large: ['aero_person_l.cur', 'lperson.cur', 'person_m.cur'],
		extra_large: ['aero_person_xl.cur', 'person_l.cur'],
		inverted: ['person_i.cur'],
		inverted_large: ['person_im.cur'],
		inverted_extra_large: ['person_il.cur'],
		black: ['person_r.cur'],
		black_large: ['person_rm.cur'],
		black_extra_large: ['person_rl.cur'],
		standard_large: ['lperson.cur', 'person_m.cur'],
		standard_extra_large: ['person_l.cur'],
	},
	pin: {
		normal: ['aero_pin.cur'],
		large: ['aero_pin_l.cur', 'lpin.cur', 'pin_m.cur'],
		extra_large: ['aero_pin_xl.cur', 'pin_l.cur'],
		inverted: ['pin_i.cur'],
		inverted_large: ['pin_im.cur'],
		inverted_extra_large: ['pin_il.cur'],
		black: ['pin_r.cur'],
		black_large: ['pin_rm.cur'],
		black_extra_large: ['pin_rl.cur'],
		standard_large: ['lpin.cur', 'pin_m.cur'],
		standard_extra_large: ['pin_l.cur'],
	},
};

const sets = new Map<string, Promise<Record<string, CursorEntry> | null>>();
const fileSets = new Map<string, Promise<Record<string, CursorEntry> | null>>();
const loadedSets = new Map<string, Record<string, CursorEntry> | null>();
const loadedFileSets = new Map<string, Record<string, CursorEntry> | null>();

function loadSet(set: string): Promise<Record<string, CursorEntry> | null> {
	let p = sets.get(set);
	if (!p) {
		if (typeof fetch !== 'function') {
			loadedSets.set(set, null);
			return Promise.resolve(null);
		}
		p = fetch(`/vibedos-boot/cursors-${encodeURIComponent(set)}/cursors.json`)
			.then((r) => (r.ok ? (r.json() as Promise<Record<string, CursorEntry>>) : null))
			.catch(() => null)
			.then((entries) => {
				loadedSets.set(set, entries);
				return entries;
			});
		sets.set(set, p);
	}
	return p;
}

export function loadCursorFiles(set: string): Promise<Record<string, CursorEntry> | null> {
	let p = fileSets.get(set);
	if (!p) {
		if (typeof fetch !== 'function') {
			loadedFileSets.set(set, null);
			return Promise.resolve(null);
		}
		p = fetch(`/vibedos-boot/cursors-${encodeURIComponent(set)}/files.json`)
			.then((r) => (r.ok ? (r.json() as Promise<Record<string, CursorEntry>>) : null))
			.catch(() => null)
			.then((entries) => {
				loadedFileSets.set(set, entries);
				return entries;
			});
		fileSets.set(set, p);
	}
	return p;
}

export function resolveCursorVariant(
	name: string,
	scheme: CursorScheme,
	baseEntries: Record<string, CursorEntry> | null,
	fileEntries: Record<string, CursorEntry> | null
): CursorEntry | null {
	const candidates = SCHEME_FILE_CANDIDATES[name]?.[scheme];
	if (scheme !== 'normal' && candidates && fileEntries) {
		for (const key of candidates) {
			const hit = fileEntries[key];
			if (hit) return hit;
		}
	}
	if (baseEntries?.[name]) return baseEntries[name];
	if (candidates && fileEntries) {
		for (const key of candidates) {
			const hit = fileEntries[key];
			if (hit) return hit;
		}
	}
	return null;
}

function rgbaToUrl(width: number, height: number, rgba: Uint8Array): string | null {
	if (width <= 0 || height <= 0 || rgba.byteLength !== width * height * 4) return null;
	// Reject transparent, near-invisible, or corrupt random-noise bitmaps so the pointer never vanishes.
	if (!hasVisibleCursorPixels(rgba)) return null;
	const c = document.createElement('canvas');
	c.width = width;
	c.height = height;
	const cx = c.getContext('2d');
	if (!cx) return null;
	cx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
	return c.toDataURL('image/png');
}

function hashCursorRgba(rgba: Uint8Array): number {
	let h = 2166136261;
	for (let i = 0; i < rgba.byteLength; i++) {
		h ^= rgba[i];
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

function setLruEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries = 64): void {
	if (map.has(key)) {
		map.delete(key);
	} else {
		while (map.size >= maxEntries) {
			const oldest = map.keys().next().value;
			if (oldest === undefined) break;
			map.delete(oldest);
		}
	}
	map.set(key, value);
}

const systemCursorCssCache = new Map<string, Promise<string>>();

function renderCursorBitmapToCss(
	bmp: CursorBitmap,
	_era: string | null,
	fallbackKeyword: string
): Promise<string> {
	const hx = Math.max(0, Math.min(CSS_CURSOR_MAX - 1, Math.round(bmp.hotX)));
	const hy = Math.max(0, Math.min(CSS_CURSOR_MAX - 1, Math.round(bmp.hotY)));
	const rawCss = `url("${bmp.url}") ${hx} ${hy}, ${fallbackKeyword}`;
	if (typeof Image === 'undefined' || typeof document === 'undefined') {
		return Promise.resolve(rawCss);
	}
	return new Promise<string>((resolve) => {
		const img = new Image();
		img.onload = () => {
			try {
				const w = Math.max(1, Math.min(CSS_CURSOR_MAX, Math.round(bmp.width)));
				const h = Math.max(1, Math.min(CSS_CURSOR_MAX, Math.round(bmp.height)));
				const wantsHalo = cursorNeedsWhiteHalo(bmp.name);
				if (!wantsHalo) {
					resolve(rawCss);
					return;
				}
				const c = document.createElement('canvas');
				c.width = w;
				c.height = h;
				const cx = c.getContext('2d');
				if (!cx) {
					resolve(rawCss);
					return;
				}
				cx.imageSmoothingEnabled = false;
				cx.drawImage(img, 0, 0, w, h);
				try {
					const imgData = cx.getImageData(0, 0, w, h);
					const haloed = applyWhiteCursorHalo(imgData.data, w, h);
					cx.putImageData(new ImageData(haloed, w, h), 0, 0);
				} catch {
					// Keep original image on read error.
				}
				resolve(`url("${c.toDataURL('image/png')}") ${hx} ${hy}, ${fallbackKeyword}`);
			} catch {
				resolve(rawCss);
			}
		};
		img.onerror = () => resolve(fallbackKeyword);
		img.src = bmp.url;
	});
}

export function resolveSystemCursorCss(
	set: string,
	name: string,
	fallbackKeyword = 'default',
	scheme: CursorScheme = 'normal'
): Promise<string> {
	const normSet = set.trim().toLowerCase();
	const normName = name.trim().toLowerCase();
	const key = `${normSet}|${scheme}|${normName}|${fallbackKeyword}`;
	let pending = systemCursorCssCache.get(key);
	if (!pending) {
		pending = Promise.all([
			loadSet(normSet),
			scheme === 'normal' ? Promise.resolve(null) : loadCursorFiles(normSet),
		])
			.then(([entries, files]) => {
				const entry = resolveCursorVariant(normName, scheme, entries, files);
				if (!entry) return fallbackKeyword;
				return renderCursorBitmapToCss(
					{
						url: `/vibedos-boot/cursors-${normSet}/${entry.file ?? `${normName}.png`}`,
						width: entry.width,
						height: entry.height,
						hotX: entry.hotX,
						hotY: entry.hotY,
						name: normName,
					},
					normSet,
					fallbackKeyword
				);
			})
			.catch(() => fallbackKeyword);
		systemCursorCssCache.set(key, pending);
	}
	return pending;
}

const ARROW_RESTORE_SELECTOR = [
	'.vo-titlebar',
	'.vo-window-header',
	'.vbe-titlebar',
	'.vbe-caption-buttons',
	'.vbe-titlebar-btn',
	'.vo-menu',
	'.vo-menubar',
	'.vo-gtk-menu',
	'.vo-gtk-menubar',
	'.vo-gtk-menuitem',
	'.vo-gtk-menubar-item',
	'.vo-gtk-menubar-grab',
	'.vibebox-ctx-menu',
	'.vibebox-runtime-menubar',
	'.vibebox-mini-menubar',
	'.vibebox-mini-menu-host',
	'.vibebox-bootmenu',
	'[role="menu"]',
	'[role="menubar"]',
	'[role="menuitem"]',
	'[role="menuitemcheckbox"]',
	'[role="menuitemradio"]',
	'[data-vibe-cursor-arrow]',
].join(', ');

const MENU_RESTORE_SELECTOR = [
	'.vo-menu',
	'.vo-menubar',
	'.vo-gtk-menu',
	'.vo-gtk-menubar',
	'.vo-gtk-menuitem',
	'.vo-gtk-menubar-item',
	'.vo-gtk-menubar-grab',
	'.vibebox-ctx-menu',
	'.vibebox-runtime-menubar',
	'.vibebox-mini-menubar',
	'.vibebox-mini-menu-host',
	'.vibebox-bootmenu',
	'[role="menu"]',
	'[role="menubar"]',
	'[role="menuitem"]',
	'[role="menuitemcheckbox"]',
	'[role="menuitemradio"]',
].join(', ');

const RESIZE_SHAPES = new Set(['sizenwse', 'sizenesw', 'sizewe', 'sizens', 'sizeall']);

function matchesClosest(target: EventTarget | null, selector: string): boolean {
	if (!target || typeof target !== 'object') return false;
	const el = target as Partial<HTMLElement>;
	if (typeof el.closest !== 'function') return false;
	try {
		return Boolean(el.closest(selector));
	} catch {
		return false;
	}
}

export function isArrowRestoreTarget(target: EventTarget | null): boolean {
	return matchesClosest(target, ARROW_RESTORE_SELECTOR);
}

export function isIframeTarget(target: EventTarget | null): boolean {
	if (!target || typeof target !== 'object') return false;
	const el = target as Partial<HTMLElement>;
	const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
	if (tag === 'IFRAME') return true;
	return matchesClosest(target, 'iframe, .vbe-iframe');
}

function isResizeHandleTarget(target: EventTarget | null): boolean {
	if (!target || typeof target !== 'object') return false;
	const el = target as Partial<HTMLElement>;
	if (el.dataset?.resizeDir) return true;
	return matchesClosest(target, '.vbe-resize, .vo-resize');
}

function fallbackKeywordForCursorName(name: string | null | undefined): string {
	switch (name?.trim().toLowerCase()) {
		case 'ibeam':
			return 'text';
		case 'hand':
			return 'pointer';
		case 'sizens':
			return 'ns-resize';
		case 'sizewe':
			return 'ew-resize';
		case 'sizenwse':
			return 'nwse-resize';
		case 'sizenesw':
			return 'nesw-resize';
		case 'sizeall':
			return 'move';
		case 'wait':
			return 'wait';
		case 'appstarting':
			return 'progress';
		case 'cross':
			return 'crosshair';
		case 'no':
			return 'not-allowed';
		case 'help':
			return 'help';
		default:
			return 'default';
	}
}

function clearStyleCursor(el: HTMLElement): void {
	if (!el.style) return;
	if (typeof el.style.removeProperty === 'function') {
		el.style.removeProperty('cursor');
	} else {
		el.style.cursor = '';
	}
}

interface DocumentCursorGuard {
	readonly cursors: Set<RustCursor>;
	readonly onPointerOver: (ev: Event) => void;
	readonly onPointerUp: (ev: Event) => void;
	readonly onPointerLeaveDoc: () => void;
	readonly onWindowBlur: () => void;
	readonly onVisibilityChange: () => void;
	readonly win: Window | null;
}

const documentGuards = new WeakMap<Document, DocumentCursorGuard>();

function attachDocumentGuard(el: HTMLElement, cursor: RustCursor): Document | null {
	const doc = (el as Partial<HTMLElement>).ownerDocument;
	if (!doc || typeof doc.addEventListener !== 'function') return null;
	let guard = documentGuards.get(doc);
	if (!guard) {
		const cursors = new Set<RustCursor>();
		const restoreAll = (onlyResize: boolean): void => {
			for (const c of cursors) {
				if (c.isDisposed()) {
					cursors.delete(c);
					continue;
				}
				c.restoreArrowIfStuck(onlyResize);
			}
		};
		const onPointerOver = (ev: Event): void => {
			const target = ev.target;
			const isMenu = matchesClosest(target, MENU_RESTORE_SELECTOR);
			const isArrowTarget = isMenu || isArrowRestoreTarget(target);
			const isIframe = !isArrowTarget && isIframeTarget(target);
			if (!isArrowTarget && !isIframe) return;
			const buttons = typeof (ev as PointerEvent).buttons === 'number' ? (ev as PointerEvent).buttons : 0;
			// Do not clobber an active resize drag mid-gesture unless the pointer enters a menu.
			if (!isMenu && (buttons & 1) !== 0) {
				for (const c of cursors) {
					if (c.isDisposed()) {
						cursors.delete(c);
						continue;
					}
					if (!c.isResizeShapeActive()) {
						c.restoreArrowIfStuck(false);
					}
				}
				return;
			}
			restoreAll(false);
		};
		const onPointerUp = (ev: Event): void => {
			const target = ev.target;
			if (isArrowRestoreTarget(target) || isIframeTarget(target)) {
				restoreAll(false);
				return;
			}
			if (!isResizeHandleTarget(target)) {
				restoreAll(true);
			}
		};
		const onPointerLeaveDoc = (): void => {
			restoreAll(false);
		};
		const onWindowBlur = (): void => {
			restoreAll(false);
		};
		const onVisibilityChange = (): void => {
			if (doc.hidden) restoreAll(false);
		};
		const win = doc.defaultView ?? null;
		doc.addEventListener('pointerover', onPointerOver, true);
		doc.addEventListener('pointerup', onPointerUp, true);
		doc.addEventListener('pointercancel', onPointerUp, true);
		doc.addEventListener('visibilitychange', onVisibilityChange);
		if (doc.documentElement && typeof doc.documentElement.addEventListener === 'function') {
			doc.documentElement.addEventListener('pointerleave', onPointerLeaveDoc);
		}
		if (win && typeof win.addEventListener === 'function') {
			win.addEventListener('blur', onWindowBlur);
		}
		guard = {
			cursors,
			onPointerOver,
			onPointerUp,
			onPointerLeaveDoc,
			onWindowBlur,
			onVisibilityChange,
			win,
		};
		documentGuards.set(doc, guard);
	}
	guard.cursors.add(cursor);
	return doc;
}

function detachDocumentGuard(doc: Document | null, cursor: RustCursor): void {
	if (!doc) return;
	const guard = documentGuards.get(doc);
	if (!guard) return;
	guard.cursors.delete(cursor);
	if (guard.cursors.size === 0) {
		doc.removeEventListener('pointerover', guard.onPointerOver, true);
		doc.removeEventListener('pointerup', guard.onPointerUp, true);
		doc.removeEventListener('pointercancel', guard.onPointerUp, true);
		doc.removeEventListener('visibilitychange', guard.onVisibilityChange);
		if (doc.documentElement && typeof doc.documentElement.removeEventListener === 'function') {
			doc.documentElement.removeEventListener('pointerleave', guard.onPointerLeaveDoc);
		}
		if (guard.win && typeof guard.win.removeEventListener === 'function') {
			guard.win.removeEventListener('blur', guard.onWindowBlur);
		}
		documentGuards.delete(doc);
	}
}

export class RustCursor {
	private current: CursorBitmap | null = null;
	private era: string | null = null;
	private scheme: CursorScheme = 'normal';
	private lastSet: string | null = null;
	private lastName: string | null = null;
	private hidden = false;
	private allowHidden = false;
	private known = false;
	private guestDrawsCursor = false;
	private disposed = false;
	private readonly target: () => HTMLElement | null;
	private readonly fallback: CursorBitmap | null;
	private readonly images = new Map<string, string>();
	private readonly css = new Map<string, string | null>();
	private seq = 0;
	private scale = 1;
	private lastAppliedCss = 'default';
	private appliedShapeKey: string | null = null;
	private pendingShapeKey: string | null = null;
	private lastTargetEl: HTMLElement | null = null;
	private lastCursorEls: HTMLElement[] = [];
	private guardedDoc: Document | null = null;

	// `windows`: the guest is a Windows that draws an arrow (DOS keeps the browser's own pointer
	// until the guest's cursor is known); `aero`: Windows 7 or later; `guestDrawsCursor`: the
	// guest draws an unsuppressed software cursor directly into VGA/SVGA VRAM, so the host DOM
	// cursor must stay `none` to avoid double cursors.
	constructor(
		target: () => HTMLElement | null,
		windows: boolean,
		aero: boolean,
		guestDrawsCursor = false,
		era?: string | null
	) {
		this.target = target;
		this.guestDrawsCursor = Boolean(guestDrawsCursor);
		this.fallback = windows ? (aero ? AERO_ARROW : CLASSIC_ARROW) : null;
		this.era = era ? era.trim().toLowerCase() : windows ? (aero ? 'win7' : 'xp') : null;
	}

	setGuestDrawsCursor(active: boolean): void {
		const next = Boolean(active);
		if (this.guestDrawsCursor === next) return;
		this.guestDrawsCursor = next;
		this.apply();
	}

	setAllowHidden(allow: boolean): void {
		const next = Boolean(allow);
		if (this.allowHidden === next) return;
		this.allowHidden = next;
		this.apply();
	}

	isHidden(): boolean {
		return this.hidden;
	}

	clearHidden(): void {
		if (!this.hidden) return;
		this.hidden = false;
		this.appliedShapeKey = null;
		this.apply();
	}

	isGuestDrawsCursor(): boolean {
		return this.guestDrawsCursor;
	}

	isDisposed(): boolean {
		return this.disposed;
	}

	dispose(): void {
		this.disposed = true;
		++this.seq;
		this.pendingShapeKey = null;
		this.appliedShapeKey = null;
		detachDocumentGuard(this.guardedDoc, this);
		this.guardedDoc = null;
		if (this.lastCursorEls.length > 0) {
			for (const prev of this.lastCursorEls) {
				clearStyleCursor(prev);
			}
			this.lastCursorEls = [];
		} else if (this.lastTargetEl) {
			clearStyleCursor(this.lastTargetEl);
		}
		this.lastTargetEl = null;
	}

	refresh(): void {
		if (this.disposed) return;
		this.apply();
	}

	// CSS pixels per guest pixel
	setScale(scale: number): void {
		if (!(scale > 0)) return;
		const quantized = Math.max(1 / 64, Math.round(scale * 64) / 64);
		if (Math.abs(quantized - this.scale) < 1 / 64) return;
		this.scale = quantized;
		this.apply();
	}

	setScheme(scheme: CursorScheme): void {
		if (this.scheme === scheme) return;
		this.scheme = scheme;
		this.appliedShapeKey = null;
		this.pendingShapeKey = null;
		if (this.lastSet && this.lastName) {
			this.shape(this.lastSet, this.lastName, this.hidden);
		}
	}

	getScheme(): CursorScheme {
		return this.scheme;
	}

	isResizeShapeActive(): boolean {
		return this.lastName !== null && RESIZE_SHAPES.has(this.lastName);
	}

	private isArrowActive(): boolean {
		if (this.hidden) return false;
		if (this.lastAppliedCss === 'none') return false;
		if (this.lastName === null) {
			return this.current === null;
		}
		return this.lastName === 'arrow';
	}

	private isPointerLockedOn(el: HTMLElement | null): boolean {
		const doc = el?.ownerDocument;
		return Boolean(el && doc && 'pointerLockElement' in doc && doc.pointerLockElement === el);
	}

	private shouldHideHostCursor(el: HTMLElement | null): boolean {
		// Outside explicit Pointer Lock, the host OS cursor always renders so the user never
		// sees a hidden page cursor or sluggish trailing guest framebuffer pointer.
		return this.isPointerLockedOn(el);
	}

	restoreArrow(): void {
		if (this.disposed || this.shouldHideHostCursor(this.target())) return;
		const set = this.lastSet ?? this.era;
		if (set) {
			this.shape(set, 'arrow', false);
			return;
		}
		++this.seq;
		this.hidden = false;
		this.known = false;
		this.current = null;
		this.lastName = null;
		this.appliedShapeKey = null;
		this.pendingShapeKey = null;
		this.apply();
	}

	restoreArrowIfStuck(onlyResize = false): void {
		if (this.disposed || this.guestDrawsCursor) return;
		const el = this.target();
		if (!el) return;
		if (this.shouldHideHostCursor(el)) return;
		if ('isConnected' in el && el.isConnected === false) return;
		if (onlyResize) {
			if (!this.isResizeShapeActive()) return;
		} else if (this.isArrowActive()) {
			return;
		}
		this.restoreArrow();
	}

	shape(set: string, name: string | null, hidden: boolean): void {
		if (this.disposed) return;
		const normSet = set.trim().toLowerCase();
		const normName = name ? name.trim().toLowerCase() : null;
		const activeScheme = this.scheme;
		const shapeKey = `${normSet}|${activeScheme}|${normName ?? ''}|${hidden ? 1 : 0}`;
		if (shapeKey === this.appliedShapeKey) {
			const el = this.target();
			if (el && (el !== this.lastTargetEl || this.shouldHideHostCursor(el) !== (this.lastAppliedCss === 'none'))) {
				this.apply();
			}
			return;
		}
		if (shapeKey === this.pendingShapeKey) {
			return;
		}
		const seq = ++this.seq;
		this.era = normSet || null;
		this.lastSet = set;
		this.lastName = normName;
		this.hidden = hidden;
		this.appliedShapeKey = null;
		this.pendingShapeKey = null;
		if (!normName) {
			// an application's own cursor the host has no image for: the era arrow stays
			this.known = false;
			this.current = null;
			this.appliedShapeKey = shapeKey;
			this.apply();
			return;
		}
		const hasSyncBase = loadedSets.has(normSet);
		const hasSyncFiles = activeScheme === 'normal' || loadedFileSets.has(normSet);
		if (hasSyncBase && hasSyncFiles) {
			const entries = loadedSets.get(normSet) ?? null;
			const files = activeScheme === 'normal' ? null : (loadedFileSets.get(normSet) ?? null);
			const e = resolveCursorVariant(normName, activeScheme, entries, files);
			this.known = Boolean(e);
			this.current = e
				? {
						url: `/vibedos-boot/cursors-${normSet}/${e.file ?? `${normName}.png`}`,
						width: e.width,
						height: e.height,
						hotX: e.hotX,
						hotY: e.hotY,
						name: normName,
					}
				: null;
			this.appliedShapeKey = shapeKey;
			this.apply();
			return;
		}
		this.pendingShapeKey = shapeKey;
		// Never leave a previous resize, ibeam, wait, or hidden cursor stuck while restoring arrow.
		if (!hidden && normName === 'arrow') {
			this.known = false;
			this.current = null;
			this.apply();
		}
		void Promise.all([loadSet(normSet), activeScheme === 'normal' ? Promise.resolve(null) : loadCursorFiles(normSet)])
			.then(([entries, files]) => {
				if (seq !== this.seq || this.disposed) return;
				this.pendingShapeKey = null;
				const e = resolveCursorVariant(normName, activeScheme, entries, files);
				this.known = Boolean(e);
				this.current = e
					? {
							url: `/vibedos-boot/cursors-${normSet}/${e.file ?? `${normName}.png`}`,
							width: e.width,
							height: e.height,
							hotX: e.hotX,
							hotY: e.hotY,
							name: normName,
						}
					: null;
				this.appliedShapeKey = shapeKey;
				this.apply();
			})
			.catch(() => {
				if (seq !== this.seq || this.disposed) return;
				this.pendingShapeKey = null;
				this.known = false;
				this.current = null;
				this.apply();
			});
	}

	image(id: number, width: number, height: number, hotX: number, hotY: number, rgba: Uint8Array | null): void {
		if (this.disposed) return;
		++this.seq;
		if (!(this.allowHidden && this.hidden) && !this.isPointerLockedOn(this.target())) {
			this.hidden = false;
		}
		this.lastName = null;
		this.appliedShapeKey = null;
		this.pendingShapeKey = null;
		if (
			!rgba ||
			width <= 0 ||
			height <= 0 ||
			rgba.byteLength !== width * height * 4 ||
			!hasVisibleCursorPixels(rgba)
		) {
			this.known = false;
			this.current = null;
			this.apply();
			return;
		}
		const imgKey = `${id}|${width}x${height}|${hashCursorRgba(rgba)}`;
		let url = this.images.get(imgKey);
		if (url) {
			this.images.delete(imgKey);
			this.images.set(imgKey, url);
		} else {
			url = rgbaToUrl(width, height, rgba) ?? undefined;
			if (url) {
				setLruEntry(this.images, imgKey, url, 64);
			}
		}
		this.known = Boolean(url);
		this.current = url ? { url, width, height, hotX, hotY } : null;
		this.apply();
	}

	// which cursor is on screen, for tests: 'none', 'default', or the image URL
	describe(): string {
		if (this.shouldHideHostCursor(this.target())) return 'none';
		return (this.current ?? this.fallback)?.url ?? 'default';
	}

	hasKnownCursor(): boolean {
		return this.known && this.current !== null;
	}

	getLastAppliedCss(): string {
		return this.lastAppliedCss;
	}

	private applyStyleCursor(el: HTMLElement, value: string): void {
		if (!el.style) return;
		if (typeof el.style.setProperty === 'function') {
			el.style.setProperty('cursor', value, 'important');
		} else {
			el.style.cursor = value;
		}
	}

	private setElementCursor(el: HTMLElement, value: string): void {
		if (value === this.lastAppliedCss && el === this.lastTargetEl && this.lastCursorEls.length > 0) {
			return;
		}
		this.lastAppliedCss = value;
		const nextEls: HTMLElement[] = [el];
		if (typeof el.closest === 'function') {
			const screen = el.closest<HTMLElement>('.vibebox-screen');
			if (screen && !nextEls.includes(screen)) nextEls.push(screen);
			const viewport = el.closest<HTMLElement>('.vibebox-viewport');
			if (viewport && !nextEls.includes(viewport)) nextEls.push(viewport);
			const central = el.closest<HTMLElement>('.vibebox-runtime-central');
			if (central && !nextEls.includes(central)) nextEls.push(central);
		}
		for (const prev of this.lastCursorEls) {
			if (!nextEls.includes(prev)) clearStyleCursor(prev);
		}
		if (this.lastTargetEl && !nextEls.includes(this.lastTargetEl)) {
			clearStyleCursor(this.lastTargetEl);
		}
		this.lastTargetEl = el;
		this.lastCursorEls = nextEls;
		const doc = attachDocumentGuard(el, this);
		if (doc && this.guardedDoc && this.guardedDoc !== doc) {
			detachDocumentGuard(this.guardedDoc, this);
		}
		if (doc) this.guardedDoc = doc;
		// Use inline !important on the canvas and enclosing VM viewport containers so
		// stylesheet rules or 1px bottom letterbox gaps never revert to the host vibeOS cursor.
		for (const node of nextEls) {
			this.applyStyleCursor(node, value);
		}
	}

	private apply(): void {
		if (this.disposed) return;
		const el = this.target();
		if (!el) return;
		if (this.shouldHideHostCursor(el)) {
			this.setElementCursor(el, 'none');
			return;
		}
		const bmp = this.current ?? this.fallback;
		if (!bmp) {
			this.setElementCursor(el, 'default');
			return;
		}
		// Never shrink below 1:1 native size when the VM viewport is smaller than guest resolution.
		const minNativeScale = Math.max(1, this.scale);
		const effScale = Math.min(
			minNativeScale,
			CSS_CURSOR_MAX / Math.max(1, bmp.width),
			CSS_CURSOR_MAX / Math.max(1, bmp.height)
		);
		const w = Math.max(1, Math.min(CSS_CURSOR_MAX, Math.round(bmp.width * effScale)));
		const h = Math.max(1, Math.min(CSS_CURSOR_MAX, Math.round(bmp.height * effScale)));
		const hx = Math.max(0, Math.min(w - 1, Math.round(bmp.hotX * effScale)));
		const hy = Math.max(0, Math.min(h - 1, Math.round(bmp.hotY * effScale)));
		const wantsHalo = cursorNeedsWhiteHalo(bmp.name);
		const haloKey = wantsHalo ? 'halo' : '';
		const key = `${w}x${h}|${hx},${hy}|${haloKey}|${bmp.url}`;
		const hit = this.css.get(key);
		if (hit !== undefined) {
			this.css.delete(key);
			this.css.set(key, hit);
			this.setElementCursor(el, hit ?? 'default');
			return;
		}
		// Fast synchronous path for unscaled non-halo bitmaps (data URLs and static PNGs) so
		// cursor switches avoid async Image decode, canvas allocation, and toDataURL overhead.
		if (!wantsHalo && w === bmp.width && h === bmp.height) {
			const fallback = bmp.url.startsWith('data:') ? 'default' : fallbackKeywordForCursorName(bmp.name);
			const value = `url("${bmp.url}") ${hx} ${hy}, ${fallback}`;
			setLruEntry(this.css, key, value, 64);
			this.setElementCursor(el, value);
			return;
		}
		const seq = this.seq;
		const appliedScale = this.scale;
		const rawHx = Math.max(0, Math.min(Math.max(1, bmp.width) - 1, Math.round(bmp.hotX)));
		const rawHy = Math.max(0, Math.min(Math.max(1, bmp.height) - 1, Math.round(bmp.hotY)));
		const immediateCss = `url("${bmp.url}") ${rawHx} ${rawHy}, ${fallbackKeywordForCursorName(bmp.name)}`;
		if (typeof Image === 'undefined') {
			const value = `url("${bmp.url}") ${hx} ${hy}, default`;
			setLruEntry(this.css, key, value, 64);
			this.setElementCursor(el, value);
			return;
		}
		// Apply the raw cursor immediately so the previous cursor never stays stuck during decode.
		this.setElementCursor(el, immediateCss);
		const img = new Image();
		img.onload = () => {
			let value: string | null = null;
			try {
				let source: CanvasImageSource = img;
				let readyCanvas: HTMLCanvasElement | null = null;
				if (wantsHalo) {
					const nw = Math.max(1, bmp.width);
					const nh = Math.max(1, bmp.height);
					const hc = document.createElement('canvas');
					hc.width = nw;
					hc.height = nh;
					const hcx = hc.getContext('2d');
					if (hcx) {
						hcx.drawImage(img, 0, 0, nw, nh);
						try {
							const imgData = hcx.getImageData(0, 0, nw, nh);
							const haloed = applyWhiteCursorHalo(imgData.data, nw, nh);
							hcx.putImageData(new ImageData(haloed, nw, nh), 0, 0);
							source = hc;
							if (w === nw && h === nh) {
								readyCanvas = hc;
							}
						} catch {
							// Ignore pixel read errors and fall back to the original image.
						}
					}
				}
				if (readyCanvas) {
					value = `url("${readyCanvas.toDataURL('image/png')}") ${hx} ${hy}, default`;
				} else {
					const c = document.createElement('canvas');
					c.width = w;
					c.height = h;
					const cx = c.getContext('2d');
					if (cx) {
						// Use high-quality smoothing when downscaling so 1px Win3.1 cursor outlines and
						// I-beam stems stay intact; keep square nearest-neighbor pixels when upscaling.
						cx.imageSmoothingEnabled = effScale < 1;
						if (effScale < 1 && 'imageSmoothingQuality' in cx) {
							cx.imageSmoothingQuality = 'high';
						}
						cx.drawImage(source, 0, 0, w, h);
						value = `url("${c.toDataURL('image/png')}") ${hx} ${hy}, default`;
					}
				}
			} catch {
				value = `url("${bmp.url}") ${hx} ${hy}, default`;
			}
			setLruEntry(this.css, key, value, 64);
			if (!this.disposed && seq === this.seq && appliedScale === this.scale) this.apply();
		};
		img.onerror = () => {
			setLruEntry(this.css, key, null, 64);
			if (!this.disposed && seq === this.seq && appliedScale === this.scale) this.apply();
		};
		img.src = bmp.url;
	}
}
