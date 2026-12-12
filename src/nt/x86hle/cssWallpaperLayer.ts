// 100% CSS Wallpaper Offload Engine for Windows desktop backgrounds.
// Maps all Windows Settings appearance modes (Fill, Fit, Stretch, Tile, Center,
// Span, Solid, Slideshow) and HKCU\Control Panel\Desktop registry values to
// GPU-promoted CSS layers with zero canvas/GDI blitting and zero rAF loops.

export type WindowsWallpaperFitMode =
	| 'fill'
	| 'fit'
	| 'stretch'
	| 'tile'
	| 'center'
	| 'span';

export type WindowsWallpaperMode =
	| WindowsWallpaperFitMode
	| 'solid'
	| 'slideshow';

export const WINDOWS_WALLPAPER_FIT_MODES: readonly WindowsWallpaperFitMode[] = [
	'fill',
	'fit',
	'stretch',
	'tile',
	'center',
	'span',
];

export const WINDOWS_WALLPAPER_MODES: readonly WindowsWallpaperMode[] = [
	...WINDOWS_WALLPAPER_FIT_MODES,
	'solid',
	'slideshow',
];

export interface WallpaperRegistryValues {
	wallpaperStyle: string;
	tileWallpaper: string;
}

export interface WallpaperCssProperties {
	mode: WindowsWallpaperMode;
	backgroundColor: string;
	backgroundImage: string;
	backgroundSize: string;
	backgroundPosition: string;
	backgroundRepeat: string;
	width?: string;
	height?: string;
	transform?: string;
}

export interface CssWallpaperConfig {
	mode?: WindowsWallpaperMode;
	fitMode?: WindowsWallpaperFitMode;
	imageUrl?: string | null;
	backgroundColor?: string | null;
	slideshowUrls?: readonly string[];
	slideshowIntervalMs?: number;
	slideshowTransitionMs?: number;
	shuffle?: boolean;
	virtualWidthPx?: number;
	virtualHeightPx?: number;
	monitorOffsetXPx?: number;
	monitorOffsetYPx?: number;
}

export interface WallpaperRegistryInput {
	wallpaperPath?: string | null;
	wallpaperStyle?: string | number | null;
	tileWallpaper?: string | number | null;
	backgroundRgb?: string | null;
	virtualWidthPx?: number;
	virtualHeightPx?: number;
	monitorOffsetXPx?: number;
	monitorOffsetYPx?: number;
}

const DEFAULT_BACKGROUND_COLOR = '#008080';
const DEFAULT_SLIDESHOW_INTERVAL_MS = 30_000;
const DEFAULT_SLIDESHOW_TRANSITION_MS = 600;

function clampByte(n: number): number {
	if (!Number.isFinite(n)) return 0;
	return Math.max(0, Math.min(255, Math.round(n)));
}

function byteToHex(n: number): string {
	return clampByte(n).toString(16).padStart(2, '0');
}

/**
 * Parses a Windows registry color string from HKCU\Control Panel\Colors\Background
 * (for example "58 110 165") into a lowercase CSS hex color ("#3a6ea5").
 * Also accepts existing CSS hex/rgb/rgba colors as pass-through.
 */
export function parseWindowsRgbColor(
	rgbStr: string | null | undefined,
	fallback: string = DEFAULT_BACKGROUND_COLOR,
): string {
	if (typeof rgbStr !== 'string') return fallback;
	const trimmed = rgbStr.trim();
	if (!trimmed) return fallback;

	if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
		return trimmed.toLowerCase();
	}
	if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
		const r = trimmed[1];
		const g = trimmed[2];
		const b = trimmed[3];
		return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
	}
	if (/^rgba?\(/i.test(trimmed)) {
		return trimmed;
	}

	const parts = trimmed.split(/[\s,]+/).filter(Boolean);
	if (parts.length === 3) {
		const r = Number(parts[0]);
		const g = Number(parts[1]);
		const b = Number(parts[2]);
		if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
			return `#${byteToHex(r)}${byteToHex(g)}${byteToHex(b)}`;
		}
	}

	return fallback;
}

/**
 * Resolves HKCU\Control Panel\Desktop WallpaperStyle and TileWallpaper values
 * to the corresponding Windows wallpaper fit mode.
 *
 * Exact Windows registry table:
 *   Fill:    WallpaperStyle="10", TileWallpaper="0"
 *   Fit:     WallpaperStyle="6",  TileWallpaper="0"
 *   Stretch: WallpaperStyle="2",  TileWallpaper="0"
 *   Tile:    WallpaperStyle="0",  TileWallpaper="1"
 *   Center:  WallpaperStyle="0",  TileWallpaper="0"
 *   Span:    WallpaperStyle="22", TileWallpaper="0"
 */
export function resolveWallpaperModeFromRegistry(
	wallpaperStyle: string | number | null | undefined,
	tileWallpaper: string | number | null | undefined,
): WindowsWallpaperFitMode {
	const style = wallpaperStyle === null || wallpaperStyle === undefined
		? ''
		: String(wallpaperStyle).trim();
	const tile = tileWallpaper === null || tileWallpaper === undefined
		? '0'
		: String(tileWallpaper).trim();

	if (tile === '1') {
		return 'tile';
	}

	switch (style) {
		case '10':
			return 'fill';
		case '6':
			return 'fit';
		case '2':
			return 'stretch';
		case '22':
			return 'span';
		case '0':
			return 'center';
		default:
			return 'fill';
	}
}

/**
 * Converts a Windows wallpaper mode to its exact HKCU\Control Panel\Desktop
 * WallpaperStyle and TileWallpaper registry string pair.
 */
export function wallpaperModeToRegistry(mode: WindowsWallpaperMode): WallpaperRegistryValues {
	switch (mode) {
		case 'fill':
			return { wallpaperStyle: '10', tileWallpaper: '0' };
		case 'fit':
			return { wallpaperStyle: '6', tileWallpaper: '0' };
		case 'stretch':
			return { wallpaperStyle: '2', tileWallpaper: '0' };
		case 'tile':
			return { wallpaperStyle: '0', tileWallpaper: '1' };
		case 'center':
			return { wallpaperStyle: '0', tileWallpaper: '0' };
		case 'span':
			return { wallpaperStyle: '22', tileWallpaper: '0' };
		case 'solid':
			return { wallpaperStyle: '0', tileWallpaper: '0' };
		case 'slideshow':
			return { wallpaperStyle: '10', tileWallpaper: '0' };
	}
}

/**
 * Formats an image URL or CSS image expression for CSS background-image.
 * Empty values yield "none". Existing url(...) or gradient(...) values are
 * preserved as-is.
 */
export function formatCssBackgroundImage(imageUrl: string | null | undefined): string {
	if (typeof imageUrl !== 'string') return 'none';
	const trimmed = imageUrl.trim();
	if (!trimmed || trimmed.toLowerCase() === 'none') return 'none';
	if (
		/^url\(/i.test(trimmed) ||
		/^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.test(trimmed)
	) {
		return trimmed;
	}
	const escaped = trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
	return `url("${escaped}")`;
}

function isCssColorLiteral(value: string): boolean {
	const trimmed = value.trim();
	return (
		/^#[0-9a-fA-F]{3,8}$/.test(trimmed) ||
		/^rgba?\(/i.test(trimmed) ||
		/^hsla?\(/i.test(trimmed)
	);
}

/**
 * Computes pure CSS background properties for any Windows wallpaper mode.
 */
export function wallpaperModeToCss(config: CssWallpaperConfig): WallpaperCssProperties {
	const backgroundColor = parseWindowsRgbColor(
		config.backgroundColor,
		DEFAULT_BACKGROUND_COLOR,
	);

	const rawUrl = config.mode === 'slideshow'
		? (config.imageUrl || config.slideshowUrls?.[0] || '')
		: (config.imageUrl || '');
	const trimmedUrl = typeof rawUrl === 'string' ? rawUrl.trim() : '';

	// A hex/rgb literal passed in imageUrl (for example classic desktop themes)
	// renders as a pure solid color with no image layer.
	const effectiveColor = trimmedUrl && isCssColorLiteral(trimmedUrl)
		? parseWindowsRgbColor(trimmedUrl, backgroundColor)
		: backgroundColor;
	const hasImage = trimmedUrl.length > 0 && !isCssColorLiteral(trimmedUrl) && trimmedUrl.toLowerCase() !== 'none';

	let effectiveMode: WindowsWallpaperMode;
	if (config.mode) {
		effectiveMode = config.mode;
	} else if (config.slideshowUrls && config.slideshowUrls.length > 0) {
		effectiveMode = 'slideshow';
	} else if (hasImage) {
		effectiveMode = 'fill';
	} else {
		effectiveMode = 'solid';
	}

	if (effectiveMode === 'solid' || (!hasImage && effectiveMode !== 'slideshow')) {
		return {
			mode: 'solid',
			backgroundColor: effectiveColor,
			backgroundImage: 'none',
			backgroundSize: 'auto',
			backgroundPosition: '0 0',
			backgroundRepeat: 'no-repeat',
		};
	}

	const fitMode: WindowsWallpaperFitMode =
		effectiveMode === 'slideshow' ? (config.fitMode ?? 'fill') : effectiveMode;
	const backgroundImage = hasImage ? formatCssBackgroundImage(trimmedUrl) : 'none';

	switch (fitMode) {
		case 'fill':
			return {
				mode: effectiveMode,
				backgroundColor: effectiveColor,
				backgroundImage,
				backgroundSize: 'cover',
				backgroundPosition: 'center',
				backgroundRepeat: 'no-repeat',
			};
		case 'fit':
			return {
				mode: effectiveMode,
				backgroundColor: effectiveColor,
				backgroundImage,
				backgroundSize: 'contain',
				backgroundPosition: 'center',
				backgroundRepeat: 'no-repeat',
			};
		case 'stretch':
			return {
				mode: effectiveMode,
				backgroundColor: effectiveColor,
				backgroundImage,
				backgroundSize: '100% 100%',
				backgroundPosition: '0 0',
				backgroundRepeat: 'no-repeat',
			};
		case 'tile':
			return {
				mode: effectiveMode,
				backgroundColor: effectiveColor,
				backgroundImage,
				backgroundSize: 'auto',
				backgroundPosition: '0 0',
				backgroundRepeat: 'repeat',
			};
		case 'center':
			return {
				mode: effectiveMode,
				backgroundColor: effectiveColor,
				backgroundImage,
				backgroundSize: 'auto',
				backgroundPosition: 'center',
				backgroundRepeat: 'no-repeat',
			};
		case 'span': {
			const props: WallpaperCssProperties = {
				mode: effectiveMode,
				backgroundColor: effectiveColor,
				backgroundImage,
				backgroundSize: 'cover',
				backgroundPosition: 'center',
				backgroundRepeat: 'no-repeat',
			};
			if (typeof config.virtualWidthPx === 'number' && config.virtualWidthPx > 0) {
				props.width = `${Math.round(config.virtualWidthPx)}px`;
			}
			if (typeof config.virtualHeightPx === 'number' && config.virtualHeightPx > 0) {
				props.height = `${Math.round(config.virtualHeightPx)}px`;
			}
			if (
				(typeof config.monitorOffsetXPx === 'number' && config.monitorOffsetXPx !== 0) ||
				(typeof config.monitorOffsetYPx === 'number' && config.monitorOffsetYPx !== 0)
			) {
				const ox = Math.round(config.monitorOffsetXPx ?? 0);
				const oy = Math.round(config.monitorOffsetYPx ?? 0);
				props.transform = `translate3d(${-ox}px, ${-oy}px, 0)`;
			}
			return props;
		}
	}
}

function applySlotCss(slot: HTMLElement, props: WallpaperCssProperties): void {
	slot.style.setProperty('background-color', props.backgroundColor);
	slot.style.setProperty('background-image', props.backgroundImage);
	slot.style.setProperty('background-size', props.backgroundSize);
	slot.style.setProperty('background-position', props.backgroundPosition);
	slot.style.setProperty('background-repeat', props.backgroundRepeat);

	if (props.width) {
		slot.style.setProperty('width', props.width);
	} else {
		slot.style.removeProperty('width');
	}
	if (props.height) {
		slot.style.setProperty('height', props.height);
	} else {
		slot.style.removeProperty('height');
	}
	if (props.transform) {
		slot.style.setProperty('transform', props.transform);
	} else {
		slot.style.removeProperty('transform');
	}
}

/**
 * Pure CSS desktop wallpaper layer controller.
 * Uses two GPU-promoted child layers (opacity transitions only, zero rAF,
 * zero layout thrash, zero guest CPU painting) inside a strict containment root.
 */
export class CssWallpaperLayer {
	private readonly rootEl: HTMLDivElement;
	private readonly slotEls: [HTMLDivElement, HTMLDivElement];
	private activeSlot: 0 | 1 = 0;
	private _config: CssWallpaperConfig = { mode: 'solid', backgroundColor: DEFAULT_BACKGROUND_COLOR };
	private _lastCss: WallpaperCssProperties = wallpaperModeToCss(this._config);
	private slideshowUrls: string[] = [];
	private _slideIndex = 0;
	private slideshowTimer: ReturnType<typeof setInterval> | null = null;
	private disposed = false;

	constructor(initialConfig?: CssWallpaperConfig) {
		const root = document.createElement('div');
		root.className = 'w32-kdesk-wallpaper';
		root.setAttribute('aria-hidden', 'true');
		root.dataset.wallpaperMode = 'solid';
		root.style.setProperty('contain', 'strict');
		root.style.setProperty('pointer-events', 'none');
		root.style.setProperty('will-change', 'opacity');

		const slotA = document.createElement('div');
		slotA.className = 'w32-kdesk-wallpaper-slot is-active';
		slotA.dataset.slot = '0';
		slotA.style.setProperty('contain', 'strict');
		slotA.style.setProperty('pointer-events', 'none');
		slotA.style.setProperty('will-change', 'opacity');
		slotA.style.setProperty('opacity', '1');

		const slotB = document.createElement('div');
		slotB.className = 'w32-kdesk-wallpaper-slot';
		slotB.dataset.slot = '1';
		slotB.style.setProperty('contain', 'strict');
		slotB.style.setProperty('pointer-events', 'none');
		slotB.style.setProperty('will-change', 'opacity');
		slotB.style.setProperty('opacity', '0');

		root.append(slotA, slotB);
		this.rootEl = root;
		this.slotEls = [slotA, slotB];

		if (initialConfig) {
			this.setWallpaper(initialConfig);
		} else {
			applySlotCss(slotA, this._lastCss);
		}
	}

	get element(): HTMLDivElement {
		return this.rootEl;
	}

	get activeSlotElement(): HTMLDivElement {
		return this.slotEls[this.activeSlot];
	}

	get inactiveSlotElement(): HTMLDivElement {
		return this.slotEls[this.activeSlot === 0 ? 1 : 0];
	}

	get config(): Readonly<CssWallpaperConfig> {
		return this._config;
	}

	get currentCss(): Readonly<WallpaperCssProperties> {
		return this._lastCss;
	}

	get currentMode(): WindowsWallpaperMode {
		return this._lastCss.mode;
	}

	get slideIndex(): number {
		return this._slideIndex;
	}

	mount(parent: HTMLElement): HTMLDivElement {
		if (this.rootEl.parentNode !== parent) {
			parent.appendChild(this.rootEl);
		}
		return this.rootEl;
	}

	setWallpaper(config: CssWallpaperConfig): WallpaperCssProperties {
		if (this.disposed) return this._lastCss;
		this.stopSlideshow();

		const nextConfig: CssWallpaperConfig = { ...config };
		this._config = nextConfig;

		const transitionMs = Math.max(
			0,
			Math.round(nextConfig.slideshowTransitionMs ?? DEFAULT_SLIDESHOW_TRANSITION_MS),
		);
		this.rootEl.style.setProperty('--kdesk-wallpaper-fade-ms', `${transitionMs}ms`);

		const css = wallpaperModeToCss(nextConfig);
		this._lastCss = css;

		this.rootEl.dataset.wallpaperMode = css.mode;
		this.rootEl.classList.toggle('w32-kdesk-wallpaper--span', css.mode === 'span');
		this.rootEl.style.setProperty('background-color', css.backgroundColor);

		const activeEl = this.slotEls[this.activeSlot];
		const inactiveEl = this.slotEls[this.activeSlot === 0 ? 1 : 0];

		applySlotCss(activeEl, css);
		activeEl.classList.add('is-active');
		activeEl.style.setProperty('opacity', '1');

		inactiveEl.classList.remove('is-active');
		inactiveEl.style.setProperty('opacity', '0');

		if (css.mode === 'slideshow') {
			const urls = (nextConfig.slideshowUrls ?? []).filter(
				(u): u is string => typeof u === 'string' && u.trim().length > 0,
			);
			this.slideshowUrls = urls;
			this._slideIndex = 0;

			if (urls.length > 1) {
				const intervalMs = Math.max(
					250,
					Math.round(nextConfig.slideshowIntervalMs ?? DEFAULT_SLIDESHOW_INTERVAL_MS),
				);
				this.slideshowTimer = setInterval(() => {
					this.advanceSlide();
				}, intervalMs);
				const timerHandle = this.slideshowTimer as unknown as { unref?: () => void };
				if (typeof timerHandle.unref === 'function') {
					timerHandle.unref();
				}
			}
		} else {
			this.slideshowUrls = [];
			this._slideIndex = 0;
		}

		return css;
	}

	setFromRegistry(input: WallpaperRegistryInput): WallpaperCssProperties {
		const path = typeof input.wallpaperPath === 'string' ? input.wallpaperPath.trim() : '';
		const backgroundColor = parseWindowsRgbColor(
			input.backgroundRgb,
			this._lastCss.backgroundColor || DEFAULT_BACKGROUND_COLOR,
		);
		const fitMode = resolveWallpaperModeFromRegistry(
			input.wallpaperStyle,
			input.tileWallpaper,
		);
		const mode: WindowsWallpaperMode = path ? fitMode : 'solid';

		return this.setWallpaper({
			mode,
			imageUrl: path || null,
			backgroundColor,
			virtualWidthPx: input.virtualWidthPx,
			virtualHeightPx: input.virtualHeightPx,
			monitorOffsetXPx: input.monitorOffsetXPx,
			monitorOffsetYPx: input.monitorOffsetYPx,
		});
	}

	/**
	 * Crossfades to the next slideshow image by toggling opacity on the two
	 * GPU-promoted slot layers. Zero rAF, zero layout thrash.
	 */
	advanceSlide(): boolean {
		if (this.disposed || this.slideshowUrls.length < 2) return false;

		let nextIndex: number;
		if (this._config.shuffle && this.slideshowUrls.length > 2) {
			nextIndex = this._slideIndex;
			while (nextIndex === this._slideIndex) {
				nextIndex = Math.floor(Math.random() * this.slideshowUrls.length);
			}
		} else {
			nextIndex = (this._slideIndex + 1) % this.slideshowUrls.length;
		}
		this._slideIndex = nextIndex;

		const nextUrl = this.slideshowUrls[nextIndex];
		const css = wallpaperModeToCss({
			...this._config,
			mode: 'slideshow',
			imageUrl: nextUrl,
		});
		this._lastCss = css;

		const prevSlot = this.activeSlot;
		const nextSlot: 0 | 1 = prevSlot === 0 ? 1 : 0;
		const prevEl = this.slotEls[prevSlot];
		const nextEl = this.slotEls[nextSlot];

		applySlotCss(nextEl, css);
		nextEl.classList.add('is-active');
		nextEl.style.setProperty('opacity', '1');

		prevEl.classList.remove('is-active');
		prevEl.style.setProperty('opacity', '0');

		this.activeSlot = nextSlot;
		return true;
	}

	stopSlideshow(): void {
		if (this.slideshowTimer !== null) {
			clearInterval(this.slideshowTimer);
			this.slideshowTimer = null;
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.stopSlideshow();
		this.slideshowUrls = [];
		this.rootEl.remove();
	}
}
