/**
 * Modular OS Host-Offload Suite.
 *
 * Moves ambient shell polling, cursor animation, DOM-backed scrolling,
 * cryptographic/decompression primitives, and Explorer thumbnail caching
 * off guest Windows threads onto the host browser and Rust WASM runtime.
 */

import {
	hotCryptoAes256CbcDecrypt,
	hotCryptoAes256CbcEncrypt,
	hotCryptoDpapiProtect,
	hotCryptoDpapiUnprotect,
	hotCryptoHmacSha256,
	hotCryptoSha256,
	hotIoNtfsLznt1Decompress,
	type HotDpapiUnprotected,
} from './vibeHotBridges';

// ---------------------------------------------------------------------------
// 1. HostCursorOffload
// ---------------------------------------------------------------------------

export type HostCursorEra =
	| 'win31'
	| 'classic'
	| 'luna'
	| 'aero'
	| 'metro'
	| 'fluent'
	| 'mica';

export type HostCursorKind =
	| 'arrow'
	| 'ibeam'
	| 'wait'
	| 'cross'
	| 'uparrow'
	| 'sizenwse'
	| 'sizenesw'
	| 'sizewe'
	| 'sizens'
	| 'sizeall'
	| 'no'
	| 'hand'
	| 'appstarting'
	| 'help';

export const IDC_CURSOR = {
	ARROW: 32512,
	IBEAM: 32513,
	WAIT: 32514,
	CROSS: 32515,
	UPARROW: 32516,
	SIZENWSE: 32642,
	SIZENESW: 32643,
	SIZEWE: 32644,
	SIZENS: 32645,
	SIZEALL: 32646,
	NO: 32648,
	HAND: 32649,
	APPSTARTING: 32650,
	HELP: 32651,
} as const;

const IDC_TO_KIND: Readonly<Record<number, HostCursorKind>> = {
	[IDC_CURSOR.ARROW]: 'arrow',
	[IDC_CURSOR.IBEAM]: 'ibeam',
	[IDC_CURSOR.WAIT]: 'wait',
	[IDC_CURSOR.CROSS]: 'cross',
	[IDC_CURSOR.UPARROW]: 'uparrow',
	[IDC_CURSOR.SIZENWSE]: 'sizenwse',
	[IDC_CURSOR.SIZENESW]: 'sizenesw',
	[IDC_CURSOR.SIZEWE]: 'sizewe',
	[IDC_CURSOR.SIZENS]: 'sizens',
	[IDC_CURSOR.SIZEALL]: 'sizeall',
	[IDC_CURSOR.NO]: 'no',
	[IDC_CURSOR.HAND]: 'hand',
	[IDC_CURSOR.APPSTARTING]: 'appstarting',
	[IDC_CURSOR.HELP]: 'help',
};

const CSS_FALLBACK_CURSOR: Readonly<Record<HostCursorKind, string>> = {
	arrow: 'default',
	ibeam: 'text',
	wait: 'wait',
	cross: 'crosshair',
	uparrow: 'default',
	sizenwse: 'nwse-resize',
	sizenesw: 'nesw-resize',
	sizewe: 'ew-resize',
	sizens: 'ns-resize',
	sizeall: 'move',
	no: 'not-allowed',
	hand: 'pointer',
	appstarting: 'progress',
	help: 'help',
};

export interface AniCursorRegistration {
	id: string;
	frames: string[];
	frameDurationMs: number;
	hotspotX: number;
	hotspotY: number;
	fallback: string;
}

export interface CursorCssRule {
	era: HostCursorEra;
	kind: string;
	animated: boolean;
	cursorValue: string;
	cssRule: string;
	keyframesCss: string;
	frameCount: number;
	guestTimerTicks: 0;
}

export interface CursorDomTarget {
	style?: { cursor?: string };
	setAttribute?: (name: string, value: string) => void;
}

export interface HostCursorTelemetry {
	era: HostCursorEra;
	activeCursor: string;
	guestCursorBlitsAvoided: number;
	guestTimerWakeupsAvoided: number;
	guestTimerTicks: 0;
	registeredAniCursors: number;
}

interface EraCursorPalette {
	fill: string;
	stroke: string;
	accent: string;
	ringStyle: 'hourglass' | 'ring';
}

const ERA_PALETTES: Readonly<Record<HostCursorEra, EraCursorPalette>> = {
	win31: { fill: '#ffffff', stroke: '#000000', accent: '#000080', ringStyle: 'hourglass' },
	classic: { fill: '#ffffff', stroke: '#000000', accent: '#008080', ringStyle: 'hourglass' },
	luna: { fill: '#ffffff', stroke: '#000000', accent: '#245edb', ringStyle: 'hourglass' },
	aero: { fill: '#ffffff', stroke: '#102030', accent: '#1e90ff', ringStyle: 'ring' },
	metro: { fill: '#ffffff', stroke: '#111111', accent: '#0078d7', ringStyle: 'ring' },
	fluent: { fill: '#ffffff', stroke: '#181818', accent: '#0067c0', ringStyle: 'ring' },
	mica: { fill: '#fafafa', stroke: '#1a1a1a', accent: '#4cc2ff', ringStyle: 'ring' },
};

function encodeSvgDataUri(svg: string): string {
	return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function buildStaticCursorSvg(kind: HostCursorKind, era: HostCursorEra): { svg: string; hx: number; hy: number } {
	const p = ERA_PALETTES[era];
	switch (kind) {
		case 'ibeam':
			return {
				hx: 8,
				hy: 12,
				svg: `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="24" viewBox="0 0 16 24"><path d="M4 3h8M8 3v18M4 21h8" fill="none" stroke="${p.stroke}" stroke-width="2" stroke-linecap="square"/></svg>`,
			};
		case 'hand':
			return {
				hx: 6,
				hy: 1,
				svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M7 2v11l-2-2-2 2 6 8h8l2-8V8h-3V7h-3V6h-3V2z" fill="${p.fill}" stroke="${p.stroke}" stroke-width="1.5" stroke-linejoin="round"/></svg>`,
			};
		case 'sizewe':
			return {
				hx: 12,
				hy: 12,
				svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M2 12l5-5v3h10V7l5 5-5 5v-3H7v3z" fill="${p.fill}" stroke="${p.stroke}" stroke-width="1.4"/></svg>`,
			};
		case 'sizens':
			return {
				hx: 12,
				hy: 12,
				svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M12 2l5 5h-3v10h3l-5 5-5-5h3V7H7z" fill="${p.fill}" stroke="${p.stroke}" stroke-width="1.4"/></svg>`,
			};
		case 'sizenwse':
			return {
				hx: 12,
				hy: 12,
				svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M4 4h7l-2.5 2.5 9 9L20 13v7h-7l2.5-2.5-9-9L4 11z" fill="${p.fill}" stroke="${p.stroke}" stroke-width="1.3"/></svg>`,
			};
		case 'sizenesw':
			return {
				hx: 12,
				hy: 12,
				svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M20 4h-7l2.5 2.5-9 9L4 13v7h7l-2.5-2.5 9-9L20 11z" fill="${p.fill}" stroke="${p.stroke}" stroke-width="1.3"/></svg>`,
			};
		case 'sizeall':
			return {
				hx: 12,
				hy: 12,
				svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M12 2l3 3h-2v5h5V8l3 4-3 4v-2h-5v5h2l-3 3-3-3h2v-5H6v2l-3-4 3-4v2h5V5H9z" fill="${p.fill}" stroke="${p.stroke}" stroke-width="1.2"/></svg>`,
			};
		case 'no':
			return {
				hx: 12,
				hy: 12,
				svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="none" stroke="${p.stroke}" stroke-width="2.5"/><path d="M6.5 6.5l11 11" stroke="${p.stroke}" stroke-width="2.5"/></svg>`,
			};
		case 'cross':
			return {
				hx: 12,
				hy: 12,
				svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M12 3v18M3 12h18" stroke="${p.stroke}" stroke-width="2"/></svg>`,
			};
		case 'help':
			return {
				hx: 1,
				hy: 1,
				svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M2 2v14l4-4 3 6 2-1-3-6h5z" fill="${p.fill}" stroke="${p.stroke}" stroke-width="1.3"/><text x="15" y="21" font-family="sans-serif" font-size="11" font-weight="bold" fill="${p.accent}">?</text></svg>`,
			};
		case 'uparrow':
			return {
				hx: 12,
				hy: 2,
				svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M12 2l6 7h-4v12h-4V9H6z" fill="${p.fill}" stroke="${p.stroke}" stroke-width="1.4"/></svg>`,
			};
		default:
			return {
				hx: 1,
				hy: 1,
				svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M2 2v17l4.5-4.5 3.2 6.5 2.4-1.2-3.2-6.3H15z" fill="${p.fill}" stroke="${p.stroke}" stroke-width="1.4" stroke-linejoin="round"/></svg>`,
			};
	}
}

function buildAnimatedCursorFrames(
	kind: 'wait' | 'appstarting',
	era: HostCursorEra,
): { frames: string[]; hx: number; hy: number; durationMs: number } {
	const p = ERA_PALETTES[era];
	const frames: string[] = [];
	const steps = 8;

	if (p.ringStyle === 'hourglass') {
		for (let i = 0; i < steps; i++) {
			const topSand = Math.max(0, 5 - Math.floor((i * 5) / steps));
			const botSand = Math.min(5, Math.floor(((i + 1) * 5) / steps));
			const arrow =
				kind === 'appstarting'
					? `<path d="M1 1v12l3-3 2 4 1.5-.8-2-4H10z" fill="${p.fill}" stroke="${p.stroke}" stroke-width="1.1"/>`
					: '';
			const ox = kind === 'appstarting' ? 10 : 4;
			const oy = kind === 'appstarting' ? 6 : 2;
			const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${arrow}<g transform="translate(${ox},${oy})"><path d="M1 1h12M1 17h12M2 2l5 7 5-7M2 16l5-7 5 7" fill="${p.fill}" stroke="${p.stroke}" stroke-width="1.3"/><rect x="4" y="${3 + (5 - topSand)}" width="6" height="${topSand}" fill="${p.accent}"/><rect x="4" y="${15 - botSand}" width="6" height="${botSand}" fill="${p.accent}"/></g></svg>`;
			frames.push(encodeSvgDataUri(svg));
		}
		return {
			frames,
			hx: kind === 'appstarting' ? 1 : 12,
			hy: kind === 'appstarting' ? 1 : 12,
			durationMs: 960,
		};
	}

	// Aero / Metro / Fluent / Mica spinning ring
	for (let i = 0; i < steps; i++) {
		const angle = i * 45;
		const arrow =
			kind === 'appstarting'
				? `<path d="M1 1v13l3.2-3.2 2.2 4.5 1.6-.8-2.2-4.5H10.5z" fill="${p.fill}" stroke="${p.stroke}" stroke-width="1.1"/>`
				: '';
		const cx = kind === 'appstarting' ? 16 : 12;
		const cy = kind === 'appstarting' ? 15 : 12;
		const r = kind === 'appstarting' ? 6 : 8;
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${arrow}<g transform="rotate(${angle} ${cx} ${cy})"><circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${p.fill}" stroke-opacity="0.35" stroke-width="2.4"/><path d="M ${cx} ${cy - r} A ${r} ${r} 0 0 1 ${cx + r} ${cy}" fill="none" stroke="${p.accent}" stroke-width="2.6" stroke-linecap="round"/></g></svg>`;
		frames.push(encodeSvgDataUri(svg));
	}
	return {
		frames,
		hx: kind === 'appstarting' ? 1 : 12,
		hy: kind === 'appstarting' ? 1 : 12,
		durationMs: 720,
	};
}

export class HostCursorOffload {
	private era: HostCursorEra;
	private activeCursor = 'arrow';
	private guestCursorBlitsAvoided = 0;
	private guestTimerWakeupsAvoided = 0;
	private readonly aniRegistry = new Map<string, AniCursorRegistration>();
	private readonly ruleCache = new Map<string, CursorCssRule>();

	constructor(era: HostCursorEra = 'aero') {
		this.era = era;
	}

	getEra(): HostCursorEra {
		return this.era;
	}

	setEra(era: HostCursorEra): void {
		if (this.era !== era) {
			this.era = era;
			this.ruleCache.clear();
		}
	}

	resolveCursorKind(kindOrIdc: HostCursorKind | number | string): string {
		if (typeof kindOrIdc === 'number') {
			return IDC_TO_KIND[kindOrIdc] ?? 'arrow';
		}
		return kindOrIdc;
	}

	registerAniCursor(reg: AniCursorRegistration): void {
		if (reg.frames.length === 0) {
			throw new Error('registerAniCursor requires at least one frame');
		}
		this.aniRegistry.set(reg.id, {
			...reg,
			frames: reg.frames.slice(),
		});
		this.ruleCache.delete(`${this.era}:${reg.id}`);
	}

	getCursorCssRule(kindOrIdc: HostCursorKind | number | string, era: HostCursorEra = this.era): CursorCssRule {
		const kind = this.resolveCursorKind(kindOrIdc);
		const cacheKey = `${era}:${kind}`;
		const cached = this.ruleCache.get(cacheKey);
		if (cached) return cached;

		const customAni = this.aniRegistry.get(kind);
		if (customAni) {
			const animName = `vibe-cur-ani-${kind.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
			const stops = customAni.frames.map((uri, idx) => {
				const pct = Math.round((idx / customAni.frames.length) * 100);
				return `${pct}% { cursor: url("${uri}") ${customAni.hotspotX} ${customAni.hotspotY}, ${customAni.fallback}; }`;
			});
			const totalMs = Math.max(60, customAni.frameDurationMs * customAni.frames.length);
			const keyframesCss = `@keyframes ${animName} { ${stops.join(' ')} 100% { cursor: url("${customAni.frames[0]}") ${customAni.hotspotX} ${customAni.hotspotY}, ${customAni.fallback}; } }`;
			const cursorValue = `url("${customAni.frames[0]}") ${customAni.hotspotX} ${customAni.hotspotY}, ${customAni.fallback}`;
			const cssRule = `[data-vibe-cursor="${kind}"] { cursor: ${cursorValue}; animation: ${animName} ${totalMs}ms steps(1, end) infinite; }`;
			const rule: CursorCssRule = {
				era,
				kind,
				animated: true,
				cursorValue,
				cssRule,
				keyframesCss,
				frameCount: customAni.frames.length,
				guestTimerTicks: 0,
			};
			this.ruleCache.set(cacheKey, rule);
			return rule;
		}

		const stdKind = (kind in CSS_FALLBACK_CURSOR ? kind : 'arrow') as HostCursorKind;
		const fallback = CSS_FALLBACK_CURSOR[stdKind];

		if (stdKind === 'wait' || stdKind === 'appstarting') {
			const built = buildAnimatedCursorFrames(stdKind, era);
			const animName = `vibe-cur-${era}-${stdKind}`;
			const stops = built.frames.map((uri, idx) => {
				const pct = Math.round((idx / built.frames.length) * 100);
				return `${pct}% { cursor: url("${uri}") ${built.hx} ${built.hy}, ${fallback}; }`;
			});
			const keyframesCss = `@keyframes ${animName} { ${stops.join(' ')} 100% { cursor: url("${built.frames[0]}") ${built.hx} ${built.hy}, ${fallback}; } }`;
			const cursorValue = `url("${built.frames[0]}") ${built.hx} ${built.hy}, ${fallback}`;
			const cssRule = `[data-vibe-era="${era}"][data-vibe-cursor="${stdKind}"] { cursor: ${cursorValue}; animation: ${animName} ${built.durationMs}ms steps(1, end) infinite; }`;
			const rule: CursorCssRule = {
				era,
				kind: stdKind,
				animated: true,
				cursorValue,
				cssRule,
				keyframesCss,
				frameCount: built.frames.length,
				guestTimerTicks: 0,
			};
			this.ruleCache.set(cacheKey, rule);
			return rule;
		}

		const { svg, hx, hy } = buildStaticCursorSvg(stdKind, era);
		const uri = encodeSvgDataUri(svg);
		const cursorValue = `url("${uri}") ${hx} ${hy}, ${fallback}`;
		const cssRule = `[data-vibe-era="${era}"][data-vibe-cursor="${stdKind}"] { cursor: ${cursorValue}; }`;
		const rule: CursorCssRule = {
			era,
			kind: stdKind,
			animated: false,
			cursorValue,
			cssRule,
			keyframesCss: '',
			frameCount: 1,
			guestTimerTicks: 0,
		};
		this.ruleCache.set(cacheKey, rule);
		return rule;
	}

	generateEraStylesheet(era: HostCursorEra = this.era): string {
		const kinds: HostCursorKind[] = [
			'arrow',
			'ibeam',
			'wait',
			'cross',
			'uparrow',
			'sizenwse',
			'sizenesw',
			'sizewe',
			'sizens',
			'sizeall',
			'no',
			'hand',
			'appstarting',
			'help',
		];
		const lines: string[] = [];
		for (const k of kinds) {
			const r = this.getCursorCssRule(k, era);
			if (r.keyframesCss) lines.push(r.keyframesCss);
			lines.push(r.cssRule);
		}
		for (const customId of this.aniRegistry.keys()) {
			const r = this.getCursorCssRule(customId, era);
			if (r.keyframesCss) lines.push(r.keyframesCss);
			lines.push(r.cssRule);
		}
		return lines.join('\n');
	}

	/**
	 * Offloads a Win32 SetCursor / GDI XOR+AND cursor blit to pure CSS.
	 * Uses zero guest timers and zero guest GDI blits.
	 */
	setCursor(kindOrIdc: HostCursorKind | number | string, target?: CursorDomTarget): CursorCssRule {
		const rule = this.getCursorCssRule(kindOrIdc, this.era);
		this.activeCursor = rule.kind;
		this.guestCursorBlitsAvoided++;
		if (rule.animated) {
			this.guestTimerWakeupsAvoided++;
		}
		if (target) {
			if (target.style) {
				target.style.cursor = rule.cursorValue;
			}
			if (target.setAttribute) {
				target.setAttribute('data-vibe-era', this.era);
				target.setAttribute('data-vibe-cursor', rule.kind);
			}
		}
		return rule;
	}

	suppressGuestCursorBlit(kindOrIdc: HostCursorKind | number | string = this.activeCursor): boolean {
		const rule = this.getCursorCssRule(kindOrIdc, this.era);
		this.guestCursorBlitsAvoided++;
		if (rule.animated) {
			this.guestTimerWakeupsAvoided++;
		}
		return true;
	}

	getTelemetry(): HostCursorTelemetry {
		return {
			era: this.era,
			activeCursor: this.activeCursor,
			guestCursorBlitsAvoided: this.guestCursorBlitsAvoided,
			guestTimerWakeupsAvoided: this.guestTimerWakeupsAvoided,
			guestTimerTicks: 0,
			registeredAniCursors: this.aniRegistry.size,
		};
	}

	resetTelemetry(): void {
		this.guestCursorBlitsAvoided = 0;
		this.guestTimerWakeupsAvoided = 0;
	}
}

// ---------------------------------------------------------------------------
// 2. HostScrollOffload
// ---------------------------------------------------------------------------

export const SB_HORZ = 0;
export const SB_VERT = 1;
export const SB_CTL = 2;
export const SB_BOTH = 3;

export const WM_HSCROLL = 0x0114;
export const WM_VSCROLL = 0x0115;

export const SB_LINEUP = 0;
export const SB_LINELEFT = 0;
export const SB_LINEDOWN = 1;
export const SB_LINERIGHT = 1;
export const SB_PAGEUP = 2;
export const SB_PAGELEFT = 2;
export const SB_PAGEDOWN = 3;
export const SB_PAGERIGHT = 3;
export const SB_THUMBPOSITION = 4;
export const SB_THUMBTRACK = 5;
export const SB_TOP = 6;
export const SB_LEFT = 6;
export const SB_BOTTOM = 7;
export const SB_RIGHT = 7;
export const SB_ENDSCROLL = 8;

export const SIF_RANGE = 0x0001;
export const SIF_PAGE = 0x0002;
export const SIF_POS = 0x0004;
export const SIF_DISABLENOSCROLL = 0x0008;
export const SIF_TRACKPOS = 0x0010;
export const SIF_ALL = SIF_RANGE | SIF_PAGE | SIF_POS | SIF_TRACKPOS;

const DEFAULT_SCROLLABLE_CLASSES = new Set([
	'listbox',
	'edit',
	'syslistview32',
	'systreeview32',
]);

export interface ScrollableDomElement {
	scrollTop: number;
	scrollLeft: number;
	clientHeight?: number;
	clientWidth?: number;
	scrollHeight?: number;
	scrollWidth?: number;
	style?: {
		overflow?: string;
		overscrollBehavior?: string;
		[key: string]: string | undefined;
	};
}

export interface Win32ScrollInfo {
	fMask: number;
	nMin: number;
	nMax: number;
	nPage: number;
	nPos: number;
	nTrackPos: number;
}

export interface ScrollOffloadOptions {
	lineHeightPx?: number;
	lineWidthPx?: number;
	force?: boolean;
}

export interface ScrollOffloadResult {
	handled: boolean;
	scrollTop: number;
	scrollLeft: number;
	guestBitBlts: 0;
	guestWmPaints: 0;
}

export interface HostScrollTelemetry {
	registeredHwnds: number;
	scrollBlitsAvoided: number;
	guestPaintsAvoided: number;
	scrollInfoUpdates: number;
	guestBitBlts: 0;
	guestWmPaints: 0;
}

interface RegisteredScrollable {
	hwnd: number;
	className: string;
	element: ScrollableDomElement;
	lineHeightPx: number;
	lineWidthPx: number;
	vert: Win32ScrollInfo;
	horz: Win32ScrollInfo;
}

function clamp(v: number, min: number, max: number): number {
	if (v < min) return min;
	if (v > max) return max;
	return v;
}

export class HostScrollOffload {
	private readonly hwnds = new Map<number, RegisteredScrollable>();
	private readonly eligibleClasses = new Set<string>(DEFAULT_SCROLLABLE_CLASSES);
	private scrollBlitsAvoided = 0;
	private guestPaintsAvoided = 0;
	private scrollInfoUpdates = 0;

	isClassEligible(className: string): boolean {
		return this.eligibleClasses.has(className.trim().toLowerCase());
	}

	registerScrollableHwnd(
		hwnd: number,
		className: string,
		element: ScrollableDomElement,
		options: ScrollOffloadOptions = {},
	): boolean {
		if (!options.force && !this.isClassEligible(className)) {
			return false;
		}
		if (element.style) {
			element.style.overflow = 'auto';
			element.style.overscrollBehavior = 'contain';
		}
		const maxV = Math.max(0, (element.scrollHeight ?? 0) - (element.clientHeight ?? 0));
		const maxH = Math.max(0, (element.scrollWidth ?? 0) - (element.clientWidth ?? 0));
		this.hwnds.set(hwnd >>> 0, {
			hwnd: hwnd >>> 0,
			className,
			element,
			lineHeightPx: options.lineHeightPx ?? 20,
			lineWidthPx: options.lineWidthPx ?? 20,
			vert: {
				fMask: SIF_ALL,
				nMin: 0,
				nMax: maxV > 0 ? Math.max(0, (element.scrollHeight ?? maxV) - 1) : 0,
				nPage: element.clientHeight ?? 0,
				nPos: element.scrollTop,
				nTrackPos: element.scrollTop,
			},
			horz: {
				fMask: SIF_ALL,
				nMin: 0,
				nMax: maxH > 0 ? Math.max(0, (element.scrollWidth ?? maxH) - 1) : 0,
				nPage: element.clientWidth ?? 0,
				nPos: element.scrollLeft,
				nTrackPos: element.scrollLeft,
			},
		});
		return true;
	}

	unregisterHwnd(hwnd: number): boolean {
		return this.hwnds.delete(hwnd >>> 0);
	}

	hasHwnd(hwnd: number): boolean {
		return this.hwnds.has(hwnd >>> 0);
	}

	private computeMaxScroll(entry: RegisteredScrollable, bar: 'vert' | 'horz'): number {
		const info = entry[bar];
		const domMax =
			bar === 'vert'
				? typeof entry.element.scrollHeight === 'number' && typeof entry.element.clientHeight === 'number'
					? Math.max(0, entry.element.scrollHeight - entry.element.clientHeight)
					: -1
				: typeof entry.element.scrollWidth === 'number' && typeof entry.element.clientWidth === 'number'
					? Math.max(0, entry.element.scrollWidth - entry.element.clientWidth)
					: -1;
		const infoMax = Math.max(0, info.nMax - Math.max(0, info.nPage > 0 ? info.nPage - 1 : 0) - info.nMin);
		if (domMax >= 0 && infoMax > 0) return Math.max(domMax, infoMax);
		if (domMax >= 0) return domMax;
		return infoMax;
	}

	setScrollInfo(hwnd: number, nBar: number, info: Partial<Win32ScrollInfo>): number | null {
		const entry = this.hwnds.get(hwnd >>> 0);
		if (!entry) return null;

		const bar: 'vert' | 'horz' = nBar === SB_HORZ ? 'horz' : 'vert';
		const target = entry[bar];
		const mask = info.fMask ?? SIF_ALL;

		if ((mask & SIF_RANGE) !== 0) {
			if (typeof info.nMin === 'number') target.nMin = info.nMin;
			if (typeof info.nMax === 'number') target.nMax = info.nMax;
		}
		if ((mask & SIF_PAGE) !== 0 && typeof info.nPage === 'number') {
			target.nPage = Math.max(0, info.nPage);
		}
		if ((mask & SIF_POS) !== 0 && typeof info.nPos === 'number') {
			const maxPos = Math.max(target.nMin, target.nMax - Math.max(0, target.nPage > 0 ? target.nPage - 1 : 0));
			target.nPos = clamp(info.nPos, target.nMin, maxPos);
			target.nTrackPos = target.nPos;
			if (bar === 'vert') {
				entry.element.scrollTop = Math.max(0, target.nPos - target.nMin);
			} else {
				entry.element.scrollLeft = Math.max(0, target.nPos - target.nMin);
			}
		}

		this.scrollInfoUpdates++;
		this.guestPaintsAvoided++;
		return target.nPos;
	}

	getScrollInfo(hwnd: number, nBar: number): Win32ScrollInfo | null {
		const entry = this.hwnds.get(hwnd >>> 0);
		if (!entry) return null;
		const bar: 'vert' | 'horz' = nBar === SB_HORZ ? 'horz' : 'vert';
		return { ...entry[bar] };
	}

	/**
	 * Offloads Win32 ScrollWindowEx(hwnd, dx, dy, ...) directly to DOM scrollLeft/scrollTop.
	 * In Win32, negative dy scrolls content upward (increasing scrollTop by -dy).
	 */
	scrollWindowEx(hwnd: number, dx: number, dy: number): ScrollOffloadResult {
		const entry = this.hwnds.get(hwnd >>> 0);
		if (!entry) {
			return { handled: false, scrollTop: 0, scrollLeft: 0, guestBitBlts: 0, guestWmPaints: 0 };
		}

		const maxV = this.computeMaxScroll(entry, 'vert');
		const maxH = this.computeMaxScroll(entry, 'horz');
		const nextTop = clamp(entry.element.scrollTop - dy, 0, maxV > 0 ? maxV : Number.MAX_SAFE_INTEGER);
		const nextLeft = clamp(entry.element.scrollLeft - dx, 0, maxH > 0 ? maxH : Number.MAX_SAFE_INTEGER);

		entry.element.scrollTop = nextTop;
		entry.element.scrollLeft = nextLeft;
		entry.vert.nPos = entry.vert.nMin + nextTop;
		entry.vert.nTrackPos = entry.vert.nPos;
		entry.horz.nPos = entry.horz.nMin + nextLeft;
		entry.horz.nTrackPos = entry.horz.nPos;

		this.scrollBlitsAvoided++;
		this.guestPaintsAvoided++;

		return {
			handled: true,
			scrollTop: nextTop,
			scrollLeft: nextLeft,
			guestBitBlts: 0,
			guestWmPaints: 0,
		};
	}

	/**
	 * Offloads WM_VSCROLL / WM_HSCROLL directly to DOM scrollTop / scrollLeft.
	 */
	handleScrollMessage(hwnd: number, msg: number, wParam: number): ScrollOffloadResult {
		const entry = this.hwnds.get(hwnd >>> 0);
		if (!entry || (msg !== WM_VSCROLL && msg !== WM_HSCROLL)) {
			return { handled: false, scrollTop: 0, scrollLeft: 0, guestBitBlts: 0, guestWmPaints: 0 };
		}

		const isVert = msg === WM_VSCROLL;
		const bar: 'vert' | 'horz' = isVert ? 'vert' : 'horz';
		const info = entry[bar];
		const code = wParam & 0xffff;
		const thumbPos = (wParam >>> 16) & 0xffff;
		const lineStep = isVert ? entry.lineHeightPx : entry.lineWidthPx;
		const pageStep = info.nPage > 0 ? info.nPage : (isVert ? entry.element.clientHeight : entry.element.clientWidth) ?? lineStep * 5;
		const maxScroll = this.computeMaxScroll(entry, bar);
		const upperBound = maxScroll > 0 ? maxScroll : Number.MAX_SAFE_INTEGER;

		let pos = isVert ? entry.element.scrollTop : entry.element.scrollLeft;

		switch (code) {
			case SB_LINEUP:
				pos -= lineStep;
				break;
			case SB_LINEDOWN:
				pos += lineStep;
				break;
			case SB_PAGEUP:
				pos -= pageStep;
				break;
			case SB_PAGEDOWN:
				pos += pageStep;
				break;
			case SB_THUMBPOSITION:
			case SB_THUMBTRACK:
				pos = thumbPos;
				break;
			case SB_TOP:
				pos = 0;
				break;
			case SB_BOTTOM:
				pos = maxScroll;
				break;
			case SB_ENDSCROLL:
				break;
			default:
				break;
		}

		pos = clamp(pos, 0, upperBound);
		if (isVert) {
			entry.element.scrollTop = pos;
		} else {
			entry.element.scrollLeft = pos;
		}
		info.nPos = info.nMin + pos;
		info.nTrackPos = info.nPos;

		this.scrollBlitsAvoided++;
		this.guestPaintsAvoided++;

		return {
			handled: true,
			scrollTop: entry.element.scrollTop,
			scrollLeft: entry.element.scrollLeft,
			guestBitBlts: 0,
			guestWmPaints: 0,
		};
	}

	getTelemetry(): HostScrollTelemetry {
		return {
			registeredHwnds: this.hwnds.size,
			scrollBlitsAvoided: this.scrollBlitsAvoided,
			guestPaintsAvoided: this.guestPaintsAvoided,
			scrollInfoUpdates: this.scrollInfoUpdates,
			guestBitBlts: 0,
			guestWmPaints: 0,
		};
	}

	resetTelemetry(): void {
		this.scrollBlitsAvoided = 0;
		this.guestPaintsAvoided = 0;
		this.scrollInfoUpdates = 0;
	}
}

// ---------------------------------------------------------------------------
// 3. HostCryptoZipOffload (vibe-hot.wasm primary + pure-JS fallback)
// ---------------------------------------------------------------------------

const cryptoEncoder = new TextEncoder();
const cryptoDecoder = new TextDecoder();

// Pure-JS SHA-256 (FIPS 180-4) fallback
const SHA256_K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(x: number, n: number): number {
	return (x >>> n) | (x << (32 - n));
}

function jsSha256(data: Uint8Array): Uint8Array {
	const bitLen = data.byteLength * 8;
	const padLen = ((56 - ((data.byteLength + 1) % 64)) + 64) % 64;
	const totalLen = data.byteLength + 1 + padLen + 8;
	const buf = new Uint8Array(totalLen);
	buf.set(data, 0);
	buf[data.byteLength] = 0x80;
	const dv = new DataView(buf.buffer);
	dv.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
	dv.setUint32(totalLen - 4, bitLen >>> 0, false);

	let h0 = 0x6a09e667;
	let h1 = 0xbb67ae85;
	let h2 = 0x3c6ef372;
	let h3 = 0xa54ff53a;
	let h4 = 0x510e527f;
	let h5 = 0x9b05688c;
	let h6 = 0x1f83d9ab;
	let h7 = 0x5be0cd19;

	const w = new Uint32Array(64);
	for (let off = 0; off < totalLen; off += 64) {
		for (let i = 0; i < 16; i++) {
			w[i] = dv.getUint32(off + i * 4, false);
		}
		for (let i = 16; i < 64; i++) {
			const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
			const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
		}

		let a = h0;
		let b = h1;
		let c = h2;
		let d = h3;
		let e = h4;
		let f = h5;
		let g = h6;
		let h = h7;

		for (let i = 0; i < 64; i++) {
			const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
			const ch = (e & f) ^ (~e & g);
			const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
			const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
			const maj = (a & b) ^ (a & c) ^ (b & c);
			const temp2 = (S0 + maj) >>> 0;

			h = g;
			g = f;
			f = e;
			e = (d + temp1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (temp1 + temp2) >>> 0;
		}

		h0 = (h0 + a) >>> 0;
		h1 = (h1 + b) >>> 0;
		h2 = (h2 + c) >>> 0;
		h3 = (h3 + d) >>> 0;
		h4 = (h4 + e) >>> 0;
		h5 = (h5 + f) >>> 0;
		h6 = (h6 + g) >>> 0;
		h7 = (h7 + h) >>> 0;
	}

	const out = new Uint8Array(32);
	const outDv = new DataView(out.buffer);
	outDv.setUint32(0, h0, false);
	outDv.setUint32(4, h1, false);
	outDv.setUint32(8, h2, false);
	outDv.setUint32(12, h3, false);
	outDv.setUint32(16, h4, false);
	outDv.setUint32(20, h5, false);
	outDv.setUint32(24, h6, false);
	outDv.setUint32(28, h7, false);
	return out;
}

function jsHmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
	const blockSize = 64;
	const k = new Uint8Array(blockSize);
	if (key.byteLength > blockSize) {
		k.set(jsSha256(key), 0);
	} else {
		k.set(key, 0);
	}

	const ipad = new Uint8Array(blockSize + data.byteLength);
	const opad = new Uint8Array(blockSize + 32);
	for (let i = 0; i < blockSize; i++) {
		ipad[i] = k[i] ^ 0x36;
		opad[i] = k[i] ^ 0x5c;
	}
	ipad.set(data, blockSize);
	const inner = jsSha256(ipad);
	opad.set(inner, blockSize);
	return jsSha256(opad);
}

// Pure-JS AES-256-CBC (FIPS 197 + PKCS#7) fallback
const AES_SBOX = new Uint8Array([
	0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
	0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
	0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
	0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
	0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
	0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
	0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
	0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
	0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
	0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
	0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
	0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
	0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
	0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
	0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
	0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

const AES_INV_SBOX = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
	AES_INV_SBOX[AES_SBOX[i]] = i;
}

const AES_RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

function gfMul(a: number, b: number): number {
	let p = 0;
	for (let i = 0; i < 8; i++) {
		if ((b & 1) !== 0) p ^= a;
		const hi = a & 0x80;
		a = (a << 1) & 0xff;
		if (hi !== 0) a ^= 0x1b;
		b >>>= 1;
	}
	return p;
}

function aes256ExpandKey(key: Uint8Array): Uint8Array {
	const w = new Uint8Array(240);
	w.set(key, 0);
	let rconIdx = 0;
	for (let i = 32; i < 240; i += 4) {
		let t0 = w[i - 4];
		let t1 = w[i - 3];
		let t2 = w[i - 2];
		let t3 = w[i - 1];
		if (i % 32 === 0) {
			const tmp = t0;
			t0 = AES_SBOX[t1] ^ AES_RCON[rconIdx++];
			t1 = AES_SBOX[t2];
			t2 = AES_SBOX[t3];
			t3 = AES_SBOX[tmp];
		} else if (i % 32 === 16) {
			t0 = AES_SBOX[t0];
			t1 = AES_SBOX[t1];
			t2 = AES_SBOX[t2];
			t3 = AES_SBOX[t3];
		}
		w[i] = w[i - 32] ^ t0;
		w[i + 1] = w[i - 31] ^ t1;
		w[i + 2] = w[i - 30] ^ t2;
		w[i + 3] = w[i - 29] ^ t3;
	}
	return w;
}

function aesAddRoundKey(s: Uint8Array, rk: Uint8Array, off: number): void {
	for (let i = 0; i < 16; i++) s[i] ^= rk[off + i];
}

function aesEncryptBlock(block: Uint8Array, rk: Uint8Array): Uint8Array {
	const s = block.slice();
	aesAddRoundKey(s, rk, 0);
	for (let round = 1; round <= 14; round++) {
		for (let i = 0; i < 16; i++) s[i] = AES_SBOX[s[i]];
		// ShiftRows
		let t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;
		t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;
		t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;
		if (round < 14) {
			for (let c = 0; c < 4; c++) {
				const o = c * 4;
				const a0 = s[o], a1 = s[o + 1], a2 = s[o + 2], a3 = s[o + 3];
				s[o] = gfMul(a0, 2) ^ gfMul(a1, 3) ^ a2 ^ a3;
				s[o + 1] = a0 ^ gfMul(a1, 2) ^ gfMul(a2, 3) ^ a3;
				s[o + 2] = a0 ^ a1 ^ gfMul(a2, 2) ^ gfMul(a3, 3);
				s[o + 3] = gfMul(a0, 3) ^ a1 ^ a2 ^ gfMul(a3, 2);
			}
		}
		aesAddRoundKey(s, rk, round * 16);
	}
	return s;
}

function aesDecryptBlock(block: Uint8Array, rk: Uint8Array): Uint8Array {
	const s = block.slice();
	aesAddRoundKey(s, rk, 14 * 16);
	for (let round = 13; round >= 0; round--) {
		// InvShiftRows
		let t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
		t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;
		t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;
		for (let i = 0; i < 16; i++) s[i] = AES_INV_SBOX[s[i]];
		aesAddRoundKey(s, rk, round * 16);
		if (round > 0) {
			for (let c = 0; c < 4; c++) {
				const o = c * 4;
				const a0 = s[o], a1 = s[o + 1], a2 = s[o + 2], a3 = s[o + 3];
				s[o] = gfMul(a0, 14) ^ gfMul(a1, 11) ^ gfMul(a2, 13) ^ gfMul(a3, 9);
				s[o + 1] = gfMul(a0, 9) ^ gfMul(a1, 14) ^ gfMul(a2, 11) ^ gfMul(a3, 13);
				s[o + 2] = gfMul(a0, 13) ^ gfMul(a1, 9) ^ gfMul(a2, 14) ^ gfMul(a3, 11);
				s[o + 3] = gfMul(a0, 11) ^ gfMul(a1, 13) ^ gfMul(a2, 9) ^ gfMul(a3, 14);
			}
		}
	}
	return s;
}

function jsAes256CbcEncrypt(key: Uint8Array, iv: Uint8Array, plaintext: Uint8Array): Uint8Array | null {
	if (key.byteLength !== 32 || iv.byteLength !== 16) return null;
	const rk = aes256ExpandKey(key);
	const padLen = 16 - (plaintext.byteLength % 16);
	const padded = new Uint8Array(plaintext.byteLength + padLen);
	padded.set(plaintext, 0);
	padded.fill(padLen, plaintext.byteLength);

	const out = new Uint8Array(padded.byteLength);
	let prev = iv;
	const xored = new Uint8Array(16);
	for (let off = 0; off < padded.byteLength; off += 16) {
		for (let i = 0; i < 16; i++) xored[i] = padded[off + i] ^ prev[i];
		const enc = aesEncryptBlock(xored, rk);
		out.set(enc, off);
		prev = enc;
	}
	return out;
}

function jsAes256CbcDecrypt(key: Uint8Array, iv: Uint8Array, ciphertext: Uint8Array): Uint8Array | null {
	if (key.byteLength !== 32 || iv.byteLength !== 16) return null;
	if (ciphertext.byteLength === 0 || (ciphertext.byteLength % 16) !== 0) return null;
	const rk = aes256ExpandKey(key);
	const out = new Uint8Array(ciphertext.byteLength);
	let prev = iv;
	for (let off = 0; off < ciphertext.byteLength; off += 16) {
		const blk = ciphertext.subarray(off, off + 16);
		const dec = aesDecryptBlock(blk, rk);
		for (let i = 0; i < 16; i++) out[off + i] = dec[i] ^ prev[i];
		prev = blk;
	}
	const padLen = out[out.byteLength - 1];
	if (padLen < 1 || padLen > 16) return null;
	for (let i = out.byteLength - padLen; i < out.byteLength; i++) {
		if (out[i] !== padLen) return null;
	}
	return out.slice(0, out.byteLength - padLen);
}

// Pure-JS DPAPI fallback envelope: magic "VDP1" + flags(u32) + descLen(u32) + desc + iv(16) + ctLen(u32) + ct + hmac(32)
const DPAPI_JS_MAGIC = 0x31504456; // "VDP1" LE
const DPAPI_JS_MASTER = cryptoEncoder.encode('vibeos-host-dpapi-fallback-master-v1');

function jsDpapiDeriveKeys(entropy: Uint8Array | null, flags: number): { encKey: Uint8Array; macKey: Uint8Array } {
	const ent = entropy ?? new Uint8Array(0);
	const scope = new Uint8Array(4);
	new DataView(scope.buffer).setUint32(0, flags & 0x04, true);
	const mat = new Uint8Array(ent.byteLength + 4);
	mat.set(scope, 0);
	mat.set(ent, 4);
	const encKey = jsHmacSha256(DPAPI_JS_MASTER, mat);
	const macMat = new Uint8Array(mat.byteLength + 3);
	macMat.set(mat, 0);
	macMat.set([0x4d, 0x41, 0x43], mat.byteLength);
	const macKey = jsHmacSha256(DPAPI_JS_MASTER, macMat);
	return { encKey, macKey };
}

function jsDpapiProtect(
	data: Uint8Array,
	description = '',
	entropy: Uint8Array | null = null,
	flags = 0,
): Uint8Array | null {
	const descBytes = cryptoEncoder.encode(description);
	const { encKey, macKey } = jsDpapiDeriveKeys(entropy, flags);
	const iv = jsSha256(new Uint8Array([...descBytes, ...data, flags & 0xff])).subarray(0, 16);
	const ct = jsAes256CbcEncrypt(encKey, iv, data);
	if (!ct) return null;

	const headerLen = 12 + descBytes.byteLength + 16 + 4 + ct.byteLength;
	const blob = new Uint8Array(headerLen + 32);
	const dv = new DataView(blob.buffer);
	dv.setUint32(0, DPAPI_JS_MAGIC, true);
	dv.setUint32(4, flags >>> 0, true);
	dv.setUint32(8, descBytes.byteLength, true);
	blob.set(descBytes, 12);
	let off = 12 + descBytes.byteLength;
	blob.set(iv, off);
	off += 16;
	dv.setUint32(off, ct.byteLength, true);
	off += 4;
	blob.set(ct, off);
	const tag = jsHmacSha256(macKey, blob.subarray(0, headerLen));
	blob.set(tag, headerLen);
	return blob;
}

function jsDpapiUnprotect(
	blob: Uint8Array,
	entropy: Uint8Array | null = null,
): HotDpapiUnprotected | null {
	if (blob.byteLength < 12 + 16 + 4 + 32) return null;
	const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
	if (dv.getUint32(0, true) !== DPAPI_JS_MAGIC) return null;
	const flags = dv.getUint32(4, true);
	const descLen = dv.getUint32(8, true);
	if (12 + descLen + 16 + 4 + 32 > blob.byteLength) return null;
	const description = cryptoDecoder.decode(blob.subarray(12, 12 + descLen));
	let off = 12 + descLen;
	const iv = blob.subarray(off, off + 16);
	off += 16;
	const ctLen = dv.getUint32(off, true);
	off += 4;
	if (off + ctLen + 32 !== blob.byteLength) return null;
	const ct = blob.subarray(off, off + ctLen);
	const bodyLen = off + ctLen;
	const expectedTag = blob.subarray(bodyLen, bodyLen + 32);
	const { encKey, macKey } = jsDpapiDeriveKeys(entropy, flags);
	const computedTag = jsHmacSha256(macKey, blob.subarray(0, bodyLen));
	let diff = 0;
	for (let i = 0; i < 32; i++) diff |= expectedTag[i] ^ computedTag[i];
	if (diff !== 0) return null;
	const data = jsAes256CbcDecrypt(encKey, iv, ct);
	if (!data) return null;
	return { data, description, flags };
}

// Pure-JS NTFS LZNT1 decompression fallback
function jsNtfsLznt1Decompress(input: Uint8Array): Uint8Array | null {
	const out: number[] = [];
	let pos = 0;
	const dv = new DataView(input.buffer, input.byteOffset, input.byteLength);

	while (pos + 2 <= input.byteLength) {
		const header = dv.getUint16(pos, true);
		pos += 2;
		if (header === 0) break;

		const chunkSize = (header & 0x0fff) + 1;
		if (pos + chunkSize > input.byteLength) return null;
		const chunkEnd = pos + chunkSize;
		const isCompressed = (header & 0x8000) !== 0;

		if (!isCompressed) {
			for (let i = pos; i < chunkEnd; i++) out.push(input[i]);
			pos = chunkEnd;
			continue;
		}

		const chunkStartOut = out.length;
		while (pos < chunkEnd) {
			const flags = input[pos++];
			for (let bit = 0; bit < 8 && pos < chunkEnd; bit++) {
				if ((flags & (1 << bit)) === 0) {
					out.push(input[pos++]);
				} else {
					if (pos + 2 > chunkEnd) return null;
					const token = dv.getUint16(pos, true);
					pos += 2;
					const written = out.length - chunkStartOut;
					let shift = 12;
					let lenMask = 0x0fff;
					for (let k = written - 1; k >= 0x10; k >>= 1) {
						shift--;
						lenMask >>= 1;
					}
					const length = (token & lenMask) + 3;
					const disp = (token >>> shift) + 1;
					if (disp > out.length - chunkStartOut) return null;
					for (let j = 0; j < length; j++) {
						out.push(out[out.length - disp]);
					}
				}
			}
		}
	}

	return new Uint8Array(out);
}

export type CryptoOffloadBackend = 'wasm' | 'js-fallback';

export interface HostCryptoZipTelemetry {
	offloadedOps: number;
	offloadedBytes: number;
	wasmOps: number;
	fallbackOps: number;
	lastBackend: CryptoOffloadBackend | null;
	byOp: {
		sha256: number;
		hmacSha256: number;
		aes256CbcEncrypt: number;
		aes256CbcDecrypt: number;
		dpapiProtect: number;
		dpapiUnprotect: number;
		lznt1Decompress: number;
	};
}

export interface HostCryptoZipOptions {
	forceFallback?: boolean;
}

export class HostCryptoZipOffload {
	private forceFallback: boolean;
	private offloadedOps = 0;
	private offloadedBytes = 0;
	private wasmOps = 0;
	private fallbackOps = 0;
	private lastBackend: CryptoOffloadBackend | null = null;
	private byOp = {
		sha256: 0,
		hmacSha256: 0,
		aes256CbcEncrypt: 0,
		aes256CbcDecrypt: 0,
		dpapiProtect: 0,
		dpapiUnprotect: 0,
		lznt1Decompress: 0,
	};

	constructor(options: HostCryptoZipOptions = {}) {
		this.forceFallback = options.forceFallback ?? false;
	}

	setForceFallback(force: boolean): void {
		this.forceFallback = force;
	}

	private record(
		op: keyof HostCryptoZipTelemetry['byOp'],
		backend: CryptoOffloadBackend,
		bytes: number,
	): void {
		this.offloadedOps++;
		this.offloadedBytes += bytes;
		this.byOp[op]++;
		this.lastBackend = backend;
		if (backend === 'wasm') this.wasmOps++;
		else this.fallbackOps++;
	}

	sha256(data: Uint8Array): Uint8Array {
		if (!this.forceFallback) {
			const wasmRes = hotCryptoSha256(data);
			if (wasmRes) {
				this.record('sha256', 'wasm', data.byteLength + wasmRes.byteLength);
				return wasmRes;
			}
		}
		const out = jsSha256(data);
		this.record('sha256', 'js-fallback', data.byteLength + out.byteLength);
		return out;
	}

	hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
		if (!this.forceFallback) {
			const wasmRes = hotCryptoHmacSha256(key, data);
			if (wasmRes) {
				this.record('hmacSha256', 'wasm', key.byteLength + data.byteLength + wasmRes.byteLength);
				return wasmRes;
			}
		}
		const out = jsHmacSha256(key, data);
		this.record('hmacSha256', 'js-fallback', key.byteLength + data.byteLength + out.byteLength);
		return out;
	}

	aes256CbcEncrypt(key: Uint8Array, iv: Uint8Array, plaintext: Uint8Array): Uint8Array | null {
		if (key.byteLength !== 32 || iv.byteLength !== 16) return null;
		if (!this.forceFallback) {
			const wasmRes = hotCryptoAes256CbcEncrypt(key, iv, plaintext);
			if (wasmRes) {
				this.record('aes256CbcEncrypt', 'wasm', plaintext.byteLength + wasmRes.byteLength);
				return wasmRes;
			}
		}
		const out = jsAes256CbcEncrypt(key, iv, plaintext);
		if (out) {
			this.record('aes256CbcEncrypt', 'js-fallback', plaintext.byteLength + out.byteLength);
		}
		return out;
	}

	aes256CbcDecrypt(key: Uint8Array, iv: Uint8Array, ciphertext: Uint8Array): Uint8Array | null {
		if (key.byteLength !== 32 || iv.byteLength !== 16) return null;
		if (!this.forceFallback) {
			const wasmRes = hotCryptoAes256CbcDecrypt(key, iv, ciphertext);
			if (wasmRes) {
				this.record('aes256CbcDecrypt', 'wasm', ciphertext.byteLength + wasmRes.byteLength);
				return wasmRes;
			}
		}
		const out = jsAes256CbcDecrypt(key, iv, ciphertext);
		if (out) {
			this.record('aes256CbcDecrypt', 'js-fallback', ciphertext.byteLength + out.byteLength);
		}
		return out;
	}

	dpapiProtect(
		data: Uint8Array,
		description = '',
		entropy: Uint8Array | null = null,
		flags = 0,
	): Uint8Array | null {
		if (!this.forceFallback) {
			const wasmRes = hotCryptoDpapiProtect(data, description, entropy, flags);
			if (wasmRes) {
				this.record('dpapiProtect', 'wasm', data.byteLength + wasmRes.byteLength);
				return wasmRes;
			}
		}
		const out = jsDpapiProtect(data, description, entropy, flags);
		if (out) {
			this.record('dpapiProtect', 'js-fallback', data.byteLength + out.byteLength);
		}
		return out;
	}

	dpapiUnprotect(
		blob: Uint8Array,
		entropy: Uint8Array | null = null,
		flags = 0,
	): HotDpapiUnprotected | null {
		if (!this.forceFallback) {
			const wasmRes = hotCryptoDpapiUnprotect(blob, entropy, flags);
			if (wasmRes) {
				this.record('dpapiUnprotect', 'wasm', blob.byteLength + wasmRes.data.byteLength);
				return wasmRes;
			}
		}
		const out = jsDpapiUnprotect(blob, entropy);
		if (out) {
			this.record('dpapiUnprotect', 'js-fallback', blob.byteLength + out.data.byteLength);
		}
		return out;
	}

	lznt1Decompress(compressed: Uint8Array): Uint8Array | null {
		if (!this.forceFallback) {
			const wasmRes = hotIoNtfsLznt1Decompress(compressed);
			if (wasmRes) {
				this.record('lznt1Decompress', 'wasm', compressed.byteLength + wasmRes.byteLength);
				return wasmRes;
			}
		}
		const out = jsNtfsLznt1Decompress(compressed);
		if (out) {
			this.record('lznt1Decompress', 'js-fallback', compressed.byteLength + out.byteLength);
		}
		return out;
	}

	getTelemetry(): HostCryptoZipTelemetry {
		return {
			offloadedOps: this.offloadedOps,
			offloadedBytes: this.offloadedBytes,
			wasmOps: this.wasmOps,
			fallbackOps: this.fallbackOps,
			lastBackend: this.lastBackend,
			byOp: { ...this.byOp },
		};
	}

	resetTelemetry(): void {
		this.offloadedOps = 0;
		this.offloadedBytes = 0;
		this.wasmOps = 0;
		this.fallbackOps = 0;
		this.lastBackend = null;
		this.byOp = {
			sha256: 0,
			hmacSha256: 0,
			aes256CbcEncrypt: 0,
			aes256CbcDecrypt: 0,
			dpapiProtect: 0,
			dpapiUnprotect: 0,
			lznt1Decompress: 0,
		};
	}
}

// ---------------------------------------------------------------------------
// 4. HostThumbnailCache (LRU keyed by path, width, height, mtime)
// ---------------------------------------------------------------------------

export interface ThumbnailCacheKey {
	path: string;
	width: number;
	height: number;
	mtime: number;
}

export interface ThumbnailPayload {
	rgba?: Uint8Array;
	dataUrl?: string;
	byteLength?: number;
}

export interface ThumbnailCacheEntry {
	key: string;
	path: string;
	width: number;
	height: number;
	mtime: number;
	rgba?: Uint8Array;
	dataUrl?: string;
	byteLength: number;
	cachedAtMs: number;
}

export interface HostThumbnailCacheOptions {
	maxEntries?: number;
	maxBytes?: number;
}

export interface HostThumbnailCacheTelemetry {
	cacheHits: number;
	cacheMisses: number;
	evictions: number;
	entries: number;
	maxEntries: number;
	totalBytes: number;
	maxBytes: number;
	hitRate: number;
}

function normalizeWinPath(path: string): string {
	return path.trim().replace(/\//g, '\\').toLowerCase();
}

function formatThumbnailKey(k: ThumbnailCacheKey): string {
	return `${normalizeWinPath(k.path)}|${k.width | 0}x${k.height | 0}|${k.mtime}`;
}

export class HostThumbnailCache {
	private readonly maxEntries: number;
	private readonly maxBytes: number;
	private readonly map = new Map<string, ThumbnailCacheEntry>();
	private totalBytes = 0;
	private cacheHits = 0;
	private cacheMisses = 0;
	private evictions = 0;

	constructor(options: HostThumbnailCacheOptions = {}) {
		this.maxEntries = Math.max(1, options.maxEntries ?? 256);
		this.maxBytes = Math.max(1024, options.maxBytes ?? 32 * 1024 * 1024);
	}

	get size(): number {
		return this.map.size;
	}

	get bytesUsed(): number {
		return this.totalBytes;
	}

	get(key: ThumbnailCacheKey): ThumbnailCacheEntry | null {
		const id = formatThumbnailKey(key);
		const entry = this.map.get(id);
		if (!entry) {
			this.cacheMisses++;
			return null;
		}
		// Refresh recency in O(1) by moving to Map tail
		this.map.delete(id);
		this.map.set(id, entry);
		this.cacheHits++;
		return entry;
	}

	set(key: ThumbnailCacheKey, payload: ThumbnailPayload): ThumbnailCacheEntry {
		const id = formatThumbnailKey(key);
		const existing = this.map.get(id);
		if (existing) {
			this.totalBytes -= existing.byteLength;
			this.map.delete(id);
		}

		const computedBytes =
			payload.byteLength ??
			(payload.rgba ? payload.rgba.byteLength : 0) + (payload.dataUrl ? payload.dataUrl.length * 2 : 0);
		const byteLength = Math.max(1, computedBytes);

		const entry: ThumbnailCacheEntry = {
			key: id,
			path: normalizeWinPath(key.path),
			width: key.width | 0,
			height: key.height | 0,
			mtime: key.mtime,
			rgba: payload.rgba,
			dataUrl: payload.dataUrl,
			byteLength,
			cachedAtMs: Date.now(),
		};

		this.map.set(id, entry);
		this.totalBytes += byteLength;
		this.evictIfNeeded();
		return entry;
	}

	getOrDecode(key: ThumbnailCacheKey, decode: () => ThumbnailPayload): ThumbnailCacheEntry {
		const hit = this.get(key);
		if (hit) return hit;
		return this.set(key, decode());
	}

	invalidatePath(path: string): number {
		const norm = normalizeWinPath(path);
		let removed = 0;
		for (const [k, v] of this.map.entries()) {
			if (v.path === norm) {
				this.totalBytes -= v.byteLength;
				this.map.delete(k);
				removed++;
			}
		}
		return removed;
	}

	clear(): void {
		this.map.clear();
		this.totalBytes = 0;
	}

	private evictIfNeeded(): void {
		while (this.map.size > this.maxEntries || (this.map.size > 1 && this.totalBytes > this.maxBytes)) {
			const oldestKey = this.map.keys().next().value;
			if (oldestKey === undefined) break;
			const oldest = this.map.get(oldestKey);
			this.map.delete(oldestKey);
			if (oldest) {
				this.totalBytes -= oldest.byteLength;
			}
			this.evictions++;
		}
	}

	getTelemetry(): HostThumbnailCacheTelemetry {
		const totalLookups = this.cacheHits + this.cacheMisses;
		return {
			cacheHits: this.cacheHits,
			cacheMisses: this.cacheMisses,
			evictions: this.evictions,
			entries: this.map.size,
			maxEntries: this.maxEntries,
			totalBytes: this.totalBytes,
			maxBytes: this.maxBytes,
			hitRate: totalLookups > 0 ? this.cacheHits / totalLookups : 0,
		};
	}

	resetTelemetry(): void {
		this.cacheHits = 0;
		this.cacheMisses = 0;
		this.evictions = 0;
	}
}

// ---------------------------------------------------------------------------
// 5. HostAmbientOffload (tray clock, battery/AC, volume/mute, network status)
// ---------------------------------------------------------------------------

export interface TrayClockOptions {
	use24Hour?: boolean;
	showSeconds?: boolean;
	includeDate?: boolean;
}

export interface HostTrayClockState {
	timeText: string;
	dateText: string;
	fullText: string;
	minuteKey: string;
}

export interface HostPowerStatus {
	acLineStatus: 0 | 1 | 255;
	batteryFlag: number;
	batteryLifePercent: number;
	batteryLifeTimeSec: number;
	charging: boolean;
	powerSaver: boolean;
}

export interface HostAudioStatus {
	volume: number;
	muted: boolean;
	masterScalar: number;
	deviceName: string;
}

export interface HostNetworkStatus {
	connected: boolean;
	kind: 'ethernet' | 'wifi' | 'offline';
	signalStrength: number;
	ssid: string;
	ipAddress: string;
}

export interface HostAmbientSnapshot {
	clock: HostTrayClockState;
	power: HostPowerStatus;
	audio: HostAudioStatus;
	network: HostNetworkStatus;
	idleWakeupsAvoided: number;
	suppressedBySource: Record<string, number>;
}

export interface HostAmbientTelemetry {
	idleWakeupsAvoided: number;
	suppressedBySource: Record<string, number>;
	subscribers: number;
	guestTrayPollTimersActive: 0;
}

export interface HostAmbientInitOptions {
	clock?: TrayClockOptions;
	power?: Partial<HostPowerStatus>;
	audio?: Partial<HostAudioStatus>;
	network?: Partial<HostNetworkStatus>;
}

export type HostAmbientListener = (snapshot: HostAmbientSnapshot) => void;

function pad2(n: number): string {
	return n < 10 ? `0${n}` : `${n}`;
}

export class HostAmbientOffload {
	private clockOptions: Required<TrayClockOptions>;
	private power: HostPowerStatus;
	private audio: HostAudioStatus;
	private network: HostNetworkStatus;
	private idleWakeupsAvoided = 0;
	private readonly suppressedBySource: Record<string, number> = {};
	private readonly listeners = new Set<HostAmbientListener>();

	constructor(options: HostAmbientInitOptions = {}) {
		this.clockOptions = {
			use24Hour: options.clock?.use24Hour ?? false,
			showSeconds: options.clock?.showSeconds ?? false,
			includeDate: options.clock?.includeDate ?? true,
		};
		this.power = {
			acLineStatus: options.power?.acLineStatus ?? 1,
			batteryFlag: options.power?.batteryFlag ?? 1,
			batteryLifePercent: options.power?.batteryLifePercent ?? 100,
			batteryLifeTimeSec: options.power?.batteryLifeTimeSec ?? -1,
			charging: options.power?.charging ?? false,
			powerSaver: options.power?.powerSaver ?? false,
		};
		const vol = clamp(options.audio?.volume ?? 75, 0, 100);
		this.audio = {
			volume: vol,
			muted: options.audio?.muted ?? false,
			masterScalar: vol / 100,
			deviceName: options.audio?.deviceName ?? 'Speakers (vibeOS Host Audio)',
		};
		this.network = {
			connected: options.network?.connected ?? true,
			kind: options.network?.kind ?? 'ethernet',
			signalStrength: clamp(options.network?.signalStrength ?? 100, 0, 100),
			ssid: options.network?.ssid ?? '',
			ipAddress: options.network?.ipAddress ?? '10.0.2.15',
		};
	}

	formatTrayClock(date: Date = new Date(), override?: TrayClockOptions): HostTrayClockState {
		const opts: Required<TrayClockOptions> = {
			use24Hour: override?.use24Hour ?? this.clockOptions.use24Hour,
			showSeconds: override?.showSeconds ?? this.clockOptions.showSeconds,
			includeDate: override?.includeDate ?? this.clockOptions.includeDate,
		};

		const h24 = date.getHours();
		const m = pad2(date.getMinutes());
		const s = pad2(date.getSeconds());
		let timeText: string;

		if (opts.use24Hour) {
			timeText = opts.showSeconds ? `${pad2(h24)}:${m}:${s}` : `${pad2(h24)}:${m}`;
		} else {
			const suffix = h24 >= 12 ? 'PM' : 'AM';
			const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
			timeText = opts.showSeconds ? `${h12}:${m}:${s} ${suffix}` : `${h12}:${m} ${suffix}`;
		}

		const year = date.getFullYear();
		const month = date.getMonth() + 1;
		const day = date.getDate();
		const dateText = `${month}/${day}/${year}`;
		const fullText = opts.includeDate ? `${timeText}\n${dateText}` : timeText;
		const minuteKey = `${year}-${pad2(month)}-${pad2(day)}T${pad2(h24)}:${m}`;

		return { timeText, dateText, fullText, minuteKey };
	}

	getPowerStatus(): HostPowerStatus {
		return { ...this.power };
	}

	setPowerStatus(update: Partial<HostPowerStatus>): HostPowerStatus {
		this.power = {
			...this.power,
			...update,
			batteryLifePercent: clamp(update.batteryLifePercent ?? this.power.batteryLifePercent, 0, 100),
		};
		this.notifyListeners();
		return this.getPowerStatus();
	}

	getAudioStatus(): HostAudioStatus {
		return { ...this.audio };
	}

	setAudioStatus(update: Partial<HostAudioStatus>): HostAudioStatus {
		const volume = clamp(update.volume ?? this.audio.volume, 0, 100);
		this.audio = {
			...this.audio,
			...update,
			volume,
			masterScalar: volume / 100,
		};
		this.notifyListeners();
		return this.getAudioStatus();
	}

	getNetworkStatus(): HostNetworkStatus {
		return { ...this.network };
	}

	setNetworkStatus(update: Partial<HostNetworkStatus>): HostNetworkStatus {
		const connected = update.connected ?? this.network.connected;
		const kind = connected ? (update.kind ?? (this.network.kind === 'offline' ? 'ethernet' : this.network.kind)) : 'offline';
		this.network = {
			...this.network,
			...update,
			connected,
			kind,
			signalStrength: connected ? clamp(update.signalStrength ?? this.network.signalStrength, 0, 100) : 0,
		};
		this.notifyListeners();
		return this.getNetworkStatus();
	}

	/**
	 * Records a suppressed guest tray poll (clock, battery, volume, network)
	 * so explorer.exe / systray.exe / stobject.dll stay idle.
	 */
	recordSuppressedPoll(source: string, count = 1): number {
		const inc = Math.max(1, count | 0);
		this.idleWakeupsAvoided += inc;
		this.suppressedBySource[source] = (this.suppressedBySource[source] ?? 0) + inc;
		return this.idleWakeupsAvoided;
	}

	subscribe(listener: HostAmbientListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private notifyListeners(): void {
		if (this.listeners.size === 0) return;
		const snap = this.getSnapshot();
		for (const fn of this.listeners) {
			fn(snap);
		}
	}

	getSnapshot(now: Date = new Date()): HostAmbientSnapshot {
		return {
			clock: this.formatTrayClock(now),
			power: this.getPowerStatus(),
			audio: this.getAudioStatus(),
			network: this.getNetworkStatus(),
			idleWakeupsAvoided: this.idleWakeupsAvoided,
			suppressedBySource: { ...this.suppressedBySource },
		};
	}

	getTelemetry(): HostAmbientTelemetry {
		return {
			idleWakeupsAvoided: this.idleWakeupsAvoided,
			suppressedBySource: { ...this.suppressedBySource },
			subscribers: this.listeners.size,
			guestTrayPollTimersActive: 0,
		};
	}

	resetTelemetry(): void {
		this.idleWakeupsAvoided = 0;
		for (const k of Object.keys(this.suppressedBySource)) {
			delete this.suppressedBySource[k];
		}
	}
}

// ---------------------------------------------------------------------------
// 6. Unified HostOffloadManager
// ---------------------------------------------------------------------------

export interface HostOffloadManagerOptions {
	era?: HostCursorEra;
	crypto?: HostCryptoZipOptions;
	thumbnails?: HostThumbnailCacheOptions;
	ambient?: HostAmbientInitOptions;
}

export interface HostOffloadTelemetry {
	cursor: HostCursorTelemetry;
	scroll: HostScrollTelemetry;
	cryptoZip: HostCryptoZipTelemetry;
	thumbnails: HostThumbnailCacheTelemetry;
	ambient: HostAmbientTelemetry;
	totals: {
		guestCursorBlitsAvoided: number;
		scrollBlitsAvoided: number;
		offloadedCryptoOps: number;
		offloadedCryptoBytes: number;
		thumbnailCacheHits: number;
		thumbnailCacheMisses: number;
		idleWakeupsAvoided: number;
		totalGuestOpsAvoided: number;
	};
}

export class HostOffloadManager {
	readonly cursor: HostCursorOffload;
	readonly scroll: HostScrollOffload;
	readonly cryptoZip: HostCryptoZipOffload;
	readonly thumbnails: HostThumbnailCache;
	readonly ambient: HostAmbientOffload;

	constructor(options: HostOffloadManagerOptions = {}) {
		this.cursor = new HostCursorOffload(options.era ?? 'aero');
		this.scroll = new HostScrollOffload();
		this.cryptoZip = new HostCryptoZipOffload(options.crypto);
		this.thumbnails = new HostThumbnailCache(options.thumbnails);
		this.ambient = new HostAmbientOffload(options.ambient);
	}

	setEra(era: HostCursorEra): void {
		this.cursor.setEra(era);
	}

	getTelemetry(): HostOffloadTelemetry {
		const cursor = this.cursor.getTelemetry();
		const scroll = this.scroll.getTelemetry();
		const cryptoZip = this.cryptoZip.getTelemetry();
		const thumbnails = this.thumbnails.getTelemetry();
		const ambient = this.ambient.getTelemetry();

		const totalGuestOpsAvoided =
			cursor.guestCursorBlitsAvoided +
			scroll.scrollBlitsAvoided +
			scroll.guestPaintsAvoided +
			cryptoZip.offloadedOps +
			thumbnails.cacheHits +
			ambient.idleWakeupsAvoided;

		return {
			cursor,
			scroll,
			cryptoZip,
			thumbnails,
			ambient,
			totals: {
				guestCursorBlitsAvoided: cursor.guestCursorBlitsAvoided,
				scrollBlitsAvoided: scroll.scrollBlitsAvoided,
				offloadedCryptoOps: cryptoZip.offloadedOps,
				offloadedCryptoBytes: cryptoZip.offloadedBytes,
				thumbnailCacheHits: thumbnails.cacheHits,
				thumbnailCacheMisses: thumbnails.cacheMisses,
				idleWakeupsAvoided: ambient.idleWakeupsAvoided,
				totalGuestOpsAvoided,
			},
		};
	}

	resetTelemetry(): void {
		this.cursor.resetTelemetry();
		this.scroll.resetTelemetry();
		this.cryptoZip.resetTelemetry();
		this.thumbnails.resetTelemetry();
		this.ambient.resetTelemetry();
	}
}
