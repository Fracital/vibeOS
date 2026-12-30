// Custom Windows .theme INI and .msstyles PE visual style parser/loader.
// Parses real Windows .theme files and .msstyles PE .rsrc directories (TEXTFILE/INI
// color schemes, [SysMetrics], and BITMAP/PNG/IMAGE sprites) and applies resolved
// CSS custom properties to a desktop root element.

import { isPeBinary, parsePeImage, rvaToFileOffset } from '../pe';
import type { PeImageInfo, PeSection } from '../types';
import type { DwmStyleProfile, UxThemeMetrics } from './dwmCompositor';
import type { GuestMemory } from './memory';
import {
	IMAGE_DIRECTORY_ENTRY_RESOURCE,
	RT_BITMAP,
	RT_RCDATA,
	ResourceTable,
	decodeDibToRgba,
} from './resources';

export type WallpaperStyleMode = 'center' | 'stretch' | 'fit' | 'fill' | 'span';

export interface ThemeColorValue {
	r: number;
	g: number;
	b: number;
	hex: string;
	// Win32 COLORREF layout: 0x00BBGGRR
	colorref: number;
}

export interface ThemeColorizationColor {
	raw: string;
	// 0xAARRGGBB as stored in Windows .theme [VisualStyles] ColorizationColor
	argb: number;
	alpha: number;
	r: number;
	g: number;
	b: number;
	hex: string;
	rgba: string;
	colorref: number;
}

export interface ParsedThemeDesktop {
	wallpaper: string;
	tileWallpaper: boolean;
	wallpaperStyleCode: number;
	wallpaperStyle: WallpaperStyleMode;
}

export interface ParsedThemeVisualStyles {
	path: string;
	colorStyle: string;
	size: string;
	colorizationColor: ThemeColorizationColor | null;
	autoColorization: boolean;
	transparency: boolean;
	visualStyleVersion: number | null;
	systemMode: string;
	appMode: string;
}

export interface ParsedThemeMetrics {
	nonclientMetrics: string;
	nonclientMetricsBytes: Uint8Array | null;
	iconMetrics: string;
	iconMetricsBytes: Uint8Array | null;
}

export interface ParsedWindowsTheme {
	displayName: string;
	themeId: string;
	desktop: ParsedThemeDesktop;
	// Canonical PascalCase keys from [Control Panel\Colors] (e.g. ActiveTitle, ButtonFace)
	colors: Record<string, ThemeColorValue>;
	// Win32 COLOR_* index (0..30) to COLORREF (0x00BBGGRR)
	sysColors: Partial<Record<number, number>>;
	visualStyles: ParsedThemeVisualStyles;
	metrics: ParsedThemeMetrics;
	masterThemeSelector: {
		mtsm: string;
	};
	detectedProfile: DwmStyleProfile;
	isDark: boolean;
	// Lowercased section -> lowercased key -> raw value
	sections: Record<string, Record<string, string>>;
}

export interface ParsedMsstylesFont {
	raw: string;
	family: string;
	sizePt: number | null;
	bold: boolean;
	italic: boolean;
}

export interface ParsedMsstylesSysMetrics {
	colors: Record<string, ThemeColorValue>;
	fonts: Record<string, ParsedMsstylesFont>;
	numbers: Record<string, number>;
	raw: Record<string, string>;
}

export interface ParsedMsstylesColorScheme {
	name: string;
	resourceType: string | number;
	rawText: string;
	sysMetrics: ParsedMsstylesSysMetrics;
	sections: Record<string, Record<string, string>>;
}

export interface ParsedMsstylesSprite {
	name: string;
	resourceType: string | number;
	format: 'png' | 'bitmap';
	width: number;
	height: number;
	byteLength: number;
	dataUrl: string | null;
}

export interface ParseMsstylesOptions {
	// Include base64 data URLs for extracted sprites (default true).
	includeDataUrls?: boolean;
	// Maximum sprite byte size to encode as a data URL (default 256 KiB).
	maxSpriteDataUrlBytes?: number;
	// Maximum number of sprites to decode from .rsrc (default 128).
	maxSprites?: number;
}

export interface ParsedMsstyles {
	isValidPe: boolean;
	resourceCount: number;
	detectedProfile: DwmStyleProfile;
	schemeNames: string[];
	colorSchemes: ParsedMsstylesColorScheme[];
	sysMetrics: ParsedMsstylesSysMetrics;
	sprites: ParsedMsstylesSprite[];
	baseMetricsHints: Partial<UxThemeMetrics>;
}

export interface CssStyleTarget {
	style: {
		setProperty(name: string, value: string): void;
	};
	setAttribute?: (name: string, value: string) => void;
}

// All 31 classic Win32 [Control Panel\Colors] keys mapped to canonical PascalCase
// and Win32 GetSysColor COLOR_* indices (0..30).
interface ClassicColorSpec {
	canonical: string;
	sysColorIndex: number;
}

const CLASSIC_COLOR_SPECS: Record<string, ClassicColorSpec> = {
	scrollbar: { canonical: 'Scrollbar', sysColorIndex: 0 },
	background: { canonical: 'Background', sysColorIndex: 1 },
	activetitle: { canonical: 'ActiveTitle', sysColorIndex: 2 },
	inactivetitle: { canonical: 'InactiveTitle', sysColorIndex: 3 },
	menu: { canonical: 'Menu', sysColorIndex: 4 },
	window: { canonical: 'Window', sysColorIndex: 5 },
	windowframe: { canonical: 'WindowFrame', sysColorIndex: 6 },
	menutext: { canonical: 'MenuText', sysColorIndex: 7 },
	windowtext: { canonical: 'WindowText', sysColorIndex: 8 },
	titletext: { canonical: 'TitleText', sysColorIndex: 9 },
	activeborder: { canonical: 'ActiveBorder', sysColorIndex: 10 },
	inactiveborder: { canonical: 'InactiveBorder', sysColorIndex: 11 },
	appworkspace: { canonical: 'AppWorkspace', sysColorIndex: 12 },
	hilight: { canonical: 'Hilight', sysColorIndex: 13 },
	highlight: { canonical: 'Hilight', sysColorIndex: 13 },
	hilighttext: { canonical: 'HilightText', sysColorIndex: 14 },
	highlighttext: { canonical: 'HilightText', sysColorIndex: 14 },
	buttonface: { canonical: 'ButtonFace', sysColorIndex: 15 },
	buttonshadow: { canonical: 'ButtonShadow', sysColorIndex: 16 },
	graytext: { canonical: 'GrayText', sysColorIndex: 17 },
	buttontext: { canonical: 'ButtonText', sysColorIndex: 18 },
	inactivetitletext: { canonical: 'InactiveTitleText', sysColorIndex: 19 },
	buttonhilight: { canonical: 'ButtonHilight', sysColorIndex: 20 },
	buttonhighlight: { canonical: 'ButtonHilight', sysColorIndex: 20 },
	buttondkshadow: { canonical: 'ButtonDkShadow', sysColorIndex: 21 },
	buttonlight: { canonical: 'ButtonLight', sysColorIndex: 22 },
	infotext: { canonical: 'InfoText', sysColorIndex: 23 },
	infowindow: { canonical: 'InfoWindow', sysColorIndex: 24 },
	buttonalternateface: { canonical: 'ButtonAlternateFace', sysColorIndex: 25 },
	hottrackingcolor: { canonical: 'HotTrackingColor', sysColorIndex: 26 },
	gradientactivetitle: { canonical: 'GradientActiveTitle', sysColorIndex: 27 },
	gradientinactivetitle: { canonical: 'GradientInactiveTitle', sysColorIndex: 28 },
	menuhilight: { canonical: 'MenuHilight', sysColorIndex: 29 },
	menuhighlight: { canonical: 'MenuHilight', sysColorIndex: 29 },
	menubar: { canonical: 'MenuBar', sysColorIndex: 30 },
};

// Maps [SysMetrics] color names in .msstyles INI resources to canonical names.
const SYSMETRICS_COLOR_KEYS: Record<string, string> = {
	scrollbar: 'Scrollbar',
	background: 'Background',
	activecaption: 'ActiveCaption',
	inactivecaption: 'InactiveCaption',
	menu: 'Menu',
	window: 'Window',
	windowframe: 'WindowFrame',
	menutext: 'MenuText',
	windowtext: 'WindowText',
	captiontext: 'CaptionText',
	activeborder: 'ActiveBorder',
	inactiveborder: 'InactiveBorder',
	appworkspace: 'AppWorkspace',
	highlight: 'Highlight',
	hilight: 'Highlight',
	highlighttext: 'HighlightText',
	hilighttext: 'HighlightText',
	btnface: 'BtnFace',
	btnshadow: 'BtnShadow',
	graytext: 'GrayText',
	btntext: 'BtnText',
	inactivecaptiontext: 'InactiveCaptionText',
	btnhighlight: 'BtnHighlight',
	dkshadow3d: 'DkShadow3d',
	light3d: 'Light3d',
	infotext: 'InfoText',
	infobk: 'InfoBk',
	buttonalternateface: 'ButtonAlternateFace',
	hottracking: 'HotTracking',
	gradientactivecaption: 'GradientActiveCaption',
	gradientinactivecaption: 'GradientInactiveCaption',
	menuhilight: 'MenuHilight',
	menubar: 'MenuBar',
};

const SYSMETRICS_FONT_KEYS: Record<string, string> = {
	captionfont: 'CaptionFont',
	smallcaptionfont: 'SmallCaptionFont',
	menufont: 'MenuFont',
	statusfont: 'StatusFont',
	msgfont: 'MsgFont',
	icontitlefont: 'IconTitleFont',
};

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function clampByte(n: number): number {
	if (!Number.isFinite(n)) return 0;
	if (n < 0) return 0;
	if (n > 255) return 255;
	return Math.round(n);
}

function toHexByte(n: number): string {
	return clampByte(n).toString(16).padStart(2, '0').toUpperCase();
}

export function rgbToThemeColor(r: number, g: number, b: number): ThemeColorValue {
	const cr = clampByte(r);
	const cg = clampByte(g);
	const cb = clampByte(b);
	return {
		r: cr,
		g: cg,
		b: cb,
		hex: `#${toHexByte(cr)}${toHexByte(cg)}${toHexByte(cb)}`,
		colorref: ((cb << 16) | (cg << 8) | cr) >>> 0,
	};
}

export function parseRgbTriplet(value: string): ThemeColorValue | null {
	const parts = value
		.trim()
		.split(/[\s,]+/)
		.filter((p) => p.length > 0);
	if (parts.length < 3) return null;
	const r = Number.parseInt(parts[0], 10);
	const g = Number.parseInt(parts[1], 10);
	const b = Number.parseInt(parts[2], 10);
	if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
	return rgbToThemeColor(r, g, b);
}

export function parseColorizationColor(raw: string): ThemeColorizationColor | null {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	const match = /^(?:0x)?([0-9a-fA-F]{6,8})$/i.exec(trimmed);
	if (!match) return null;
	const hexDigits = match[1];
	let argb: number;
	if (hexDigits.length === 6) {
		argb = (0xff00_0000 | Number.parseInt(hexDigits, 16)) >>> 0;
	} else {
		argb = Number.parseInt(hexDigits, 16) >>> 0;
	}
	const alpha = (argb >>> 24) & 0xff;
	const r = (argb >>> 16) & 0xff;
	const g = (argb >>> 8) & 0xff;
	const b = argb & 0xff;
	const hex = `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
	const alphaNorm = Number((alpha / 255).toFixed(3));
	return {
		raw: trimmed,
		argb,
		alpha,
		r,
		g,
		b,
		hex,
		rgba: `rgba(${r}, ${g}, ${b}, ${alphaNorm})`,
		colorref: ((b << 16) | (g << 8) | r) >>> 0,
	};
}

export function decodeWindowsIniText(input: string | Uint8Array): string {
	if (typeof input === 'string') {
		return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
	}
	if (input.byteLength === 0) return '';

	// UTF-16LE BOM
	if (input.byteLength >= 2 && input[0] === 0xff && input[1] === 0xfe) {
		return decodeUtf16Le(input.subarray(2));
	}
	// UTF-16BE BOM
	if (input.byteLength >= 2 && input[0] === 0xfe && input[1] === 0xff) {
		return decodeUtf16Be(input.subarray(2));
	}
	// UTF-8 BOM
	if (input.byteLength >= 3 && input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf) {
		return new TextDecoder('utf-8').decode(input.subarray(3));
	}

	// Heuristic for BOM-less UTF-16LE (common in Windows .msstyles TEXTFILE resources):
	// if even-length buffer has frequent NUL high bytes on odd indices, decode as UTF-16LE.
	if (input.byteLength >= 4 && (input.byteLength & 1) === 0) {
		const samplePairs = Math.min(32, input.byteLength >>> 1);
		let oddNulls = 0;
		let evenNulls = 0;
		for (let i = 0; i < samplePairs; i++) {
			if (input[i * 2] === 0) evenNulls++;
			if (input[i * 2 + 1] === 0) oddNulls++;
		}
		if (oddNulls > samplePairs * 0.5 && evenNulls < samplePairs * 0.2) {
			return decodeUtf16Le(input);
		}
		if (evenNulls > samplePairs * 0.5 && oddNulls < samplePairs * 0.2) {
			return decodeUtf16Be(input);
		}
	}

	return new TextDecoder('utf-8').decode(input);
}

function decodeUtf16Le(bytes: Uint8Array): string {
	const count = bytes.byteLength >>> 1;
	let out = '';
	for (let i = 0; i < count; i++) {
		const code = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
		if (code === 0) continue;
		out += String.fromCharCode(code);
	}
	return out;
}

function decodeUtf16Be(bytes: Uint8Array): string {
	const count = bytes.byteLength >>> 1;
	let out = '';
	for (let i = 0; i < count; i++) {
		const code = (bytes[i * 2] << 8) | bytes[i * 2 + 1];
		if (code === 0) continue;
		out += String.fromCharCode(code);
	}
	return out;
}

function parseIniSections(text: string): Record<string, Record<string, string>> {
	const sections: Record<string, Record<string, string>> = {};
	let currentSection = '';
	const lines = text.split(/\r?\n/);

	for (const rawLine of lines) {
		const trimmed = rawLine.trim();
		if (trimmed.length === 0 || trimmed.startsWith(';') || trimmed.startsWith('#')) {
			continue;
		}
		if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
			currentSection = trimmed.slice(1, -1).trim().toLowerCase();
			if (!sections[currentSection]) {
				sections[currentSection] = {};
			}
			continue;
		}
		const eqIdx = trimmed.indexOf('=');
		if (eqIdx === -1) continue;
		const key = trimmed.slice(0, eqIdx).trim().toLowerCase();
		const value = trimmed.slice(eqIdx + 1).trim();
		if (key.length === 0) continue;
		if (!sections[currentSection]) {
			sections[currentSection] = {};
		}
		sections[currentSection][key] = value;
	}

	return sections;
}

function mapWallpaperStyle(code: number): WallpaperStyleMode {
	switch (code) {
		case 0:
			return 'center';
		case 2:
			return 'stretch';
		case 6:
			return 'fit';
		case 10:
			return 'fill';
		case 22:
			return 'span';
		default:
			return 'stretch';
	}
}

function parseBoolFlag(value: string | undefined, defaultValue = false): boolean {
	if (value === undefined || value === '') return defaultValue;
	const lower = value.trim().toLowerCase();
	return lower === '1' || lower === 'true' || lower === 'yes';
}

function parseSpaceSeparatedBytes(raw: string): Uint8Array | null {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	const parts = trimmed.split(/\s+/);
	const out = new Uint8Array(parts.length);
	for (let i = 0; i < parts.length; i++) {
		const n = Number.parseInt(parts[i], 10);
		if (Number.isNaN(n)) return null;
		out[i] = n & 0xff;
	}
	return out;
}

function isDarkColor(color: ThemeColorValue | undefined): boolean {
	if (!color) return false;
	const luminance = 0.299 * color.r + 0.587 * color.g + 0.114 * color.b;
	return luminance < 96;
}

function detectProfileFromTheme(
	displayName: string,
	visualStyles: ParsedThemeVisualStyles,
	colors: Record<string, ThemeColorValue>,
): { profile: DwmStyleProfile; isDark: boolean } {
	const pathLower = visualStyles.path.toLowerCase();
	const styleLower = visualStyles.colorStyle.toLowerCase();
	const nameLower = displayName.toLowerCase();
	const sysModeLower = visualStyles.systemMode.toLowerCase();
	const appModeLower = visualStyles.appMode.toLowerCase();

	const isDark =
		sysModeLower === 'dark' ||
		appModeLower === 'dark' ||
		nameLower.includes('dark') ||
		(isDarkColor(colors.Window) && isDarkColor(colors.ButtonFace));

	if (pathLower.length === 0) {
		if (nameLower.includes('2000') || nameLower.includes('2k')) {
			return { profile: 'classic2k', isDark };
		}
		if (nameLower.includes('95')) {
			return { profile: 'classic95', isDark };
		}
		if (
			nameLower.includes('98') ||
			(colors.GradientActiveTitle &&
				colors.ActiveTitle &&
				colors.GradientActiveTitle.hex !== colors.ActiveTitle.hex)
		) {
			return { profile: 'classic98', isDark };
		}
		return { profile: 'classic95', isDark };
	}

	if (pathLower.includes('luna')) {
		if (styleLower.includes('homestead') || styleLower.includes('olive')) {
			return { profile: 'luna-olive', isDark };
		}
		if (styleLower.includes('metallic') || styleLower.includes('silver')) {
			return { profile: 'luna-silver', isDark };
		}
		return { profile: 'luna-blue', isDark };
	}

	if (pathLower.includes('royale') || pathLower.includes('zune') || pathLower.includes('embedded')) {
		return { profile: 'luna-blue', isDark };
	}

	if (pathLower.includes('aerolite')) {
		return { profile: 'metro-81', isDark };
	}

	if (pathLower.includes('aero')) {
		const hasModernMode = sysModeLower.length > 0 || appModeLower.length > 0;
		const isWin11 =
			nameLower.includes('windows 11') ||
			nameLower.includes('win11') ||
			nameLower.includes('mica') ||
			(hasModernMode && !nameLower.includes('windows 10') && !nameLower.includes('win10'));
		if (isWin11) {
			return { profile: 'mica-11', isDark };
		}
		if (
			nameLower.includes('windows 10') ||
			nameLower.includes('win10') ||
			nameLower.includes('fluent') ||
			visualStyles.visualStyleVersion === 10
		) {
			return { profile: 'fluent-10', isDark };
		}
		if (nameLower.includes('windows 8') || nameLower.includes('metro')) {
			return { profile: 'metro-81', isDark };
		}
		return { profile: 'aero-glass', isDark };
	}

	// Custom third-party .msstyles path
	if (visualStyles.visualStyleVersion !== null && visualStyles.visualStyleVersion >= 10) {
		return { profile: sysModeLower.length > 0 || appModeLower.length > 0 ? 'mica-11' : 'fluent-10', isDark };
	}
	if (visualStyles.colorizationColor) {
		return { profile: 'aero-glass', isDark };
	}
	return { profile: 'luna-blue', isDark };
}

export function parseWindowsThemeIni(iniText: string | Uint8Array): ParsedWindowsTheme {
	const decoded = decodeWindowsIniText(iniText);
	const sections = parseIniSections(decoded);

	const themeSec = sections['theme'] ?? {};
	const desktopSec = sections['control panel\\desktop'] ?? {};
	const colorsSec = sections['control panel\\colors'] ?? {};
	const visualSec = sections['visualstyles'] ?? {};
	const metricsSec = sections['metrics'] ?? {};
	const masterSec = sections['masterthemeselector'] ?? {};

	const displayName = themeSec['displayname'] ?? '';
	const themeId = themeSec['themeid'] ?? '';

	const wallpaperStyleCode = Number.parseInt(desktopSec['wallpaperstyle'] ?? '2', 10);
	const normalizedStyleCode = Number.isNaN(wallpaperStyleCode) ? 2 : wallpaperStyleCode;

	const desktop: ParsedThemeDesktop = {
		wallpaper: desktopSec['wallpaper'] ?? '',
		tileWallpaper: parseBoolFlag(desktopSec['tilewallpaper'], false),
		wallpaperStyleCode: normalizedStyleCode,
		wallpaperStyle: mapWallpaperStyle(normalizedStyleCode),
	};

	const colors: Record<string, ThemeColorValue> = {};
	const sysColors: Partial<Record<number, number>> = {};

	for (const [rawKey, rawVal] of Object.entries(colorsSec)) {
		const parsed = parseRgbTriplet(rawVal);
		if (!parsed) continue;
		const spec = CLASSIC_COLOR_SPECS[rawKey];
		if (spec) {
			colors[spec.canonical] = parsed;
			sysColors[spec.sysColorIndex] = parsed.colorref;
		} else {
			colors[rawKey] = parsed;
		}
	}

	const rawVsVersion = visualSec['visualstyleversion'];
	const parsedVsVersion =
		rawVsVersion !== undefined && rawVsVersion !== ''
			? Number.parseInt(rawVsVersion, 10)
			: null;

	const visualStyles: ParsedThemeVisualStyles = {
		path: visualSec['path'] ?? '',
		colorStyle: visualSec['colorstyle'] ?? '',
		size: visualSec['size'] ?? '',
		colorizationColor: visualSec['colorizationcolor']
			? parseColorizationColor(visualSec['colorizationcolor'])
			: null,
		autoColorization: parseBoolFlag(visualSec['autocolorization'], false),
		transparency: parseBoolFlag(visualSec['transparency'], false),
		visualStyleVersion:
			parsedVsVersion !== null && !Number.isNaN(parsedVsVersion) ? parsedVsVersion : null,
		systemMode: visualSec['systemmode'] ?? '',
		appMode: visualSec['appmode'] ?? '',
	};

	const nonclientMetrics = metricsSec['nonclientmetrics'] ?? '';
	const iconMetrics = metricsSec['iconmetrics'] ?? '';
	const metrics: ParsedThemeMetrics = {
		nonclientMetrics,
		nonclientMetricsBytes: parseSpaceSeparatedBytes(nonclientMetrics),
		iconMetrics,
		iconMetricsBytes: parseSpaceSeparatedBytes(iconMetrics),
	};

	const detected = detectProfileFromTheme(displayName, visualStyles, colors);

	return {
		displayName,
		themeId,
		desktop,
		colors,
		sysColors,
		visualStyles,
		metrics,
		masterThemeSelector: {
			mtsm: masterSec['mtsm'] ?? '',
		},
		detectedProfile: detected.profile,
		isDark: detected.isDark,
		sections,
	};
}

// Read-only PE byte adapter matching peIconExtractor.ts so ResourceTable can read .rsrc
// directly without allocating a 16 MiB GuestMemory WebAssembly arena.
class PeBufferMemory {
	readonly byteLength: number;
	private readonly bytes: Uint8Array;
	private readonly view: DataView;
	private readonly sections: readonly PeSection[];

	constructor(bytes: Uint8Array, info: PeImageInfo) {
		this.bytes = bytes;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.sections = info.sections;
		const rsrcDir = info.dataDirectories[IMAGE_DIRECTORY_ENTRY_RESOURCE];
		const rsrcEnd = rsrcDir ? (rsrcDir.virtualAddress + rsrcDir.size) >>> 0 : 0;
		this.byteLength = Math.max(info.sizeOfImage, rsrcEnd, bytes.byteLength);
	}

	// ResourceTable checks every directory and data entry with isMapped first; without
	// it the constructor throws and parseMsstylesPe returns isValidPe: false
	isMapped(rva: number, length: number): boolean {
		const off = rvaToFileOffset(rva >>> 0, this.sections);
		return off !== null && off + Math.max(0, length) <= this.bytes.byteLength;
	}

	readU16(rva: number): number {
		const off = rvaToFileOffset(rva >>> 0, this.sections);
		if (off === null || off + 2 > this.bytes.byteLength) return 0;
		return this.view.getUint16(off, true);
	}

	readU32(rva: number): number {
		const off = rvaToFileOffset(rva >>> 0, this.sections);
		if (off === null || off + 4 > this.bytes.byteLength) return 0;
		return this.view.getUint32(off, true);
	}

	readBytes(rva: number, length: number): Uint8Array {
		const off = rvaToFileOffset(rva >>> 0, this.sections);
		if (off === null || length <= 0 || off >= this.bytes.byteLength) {
			return new Uint8Array(0);
		}
		const end = Math.min(this.bytes.byteLength, off + length);
		return this.bytes.slice(off, end);
	}
}

function parsePeResourceTable(peBytes: Uint8Array): ResourceTable | null {
	if (!isPeBinary(peBytes)) return null;
	try {
		const info = parsePeImage(peBytes);
		const mem = new PeBufferMemory(peBytes, info) as unknown as GuestMemory;
		return ResourceTable.fromPeImage(mem, 0, info);
	} catch {
		return null;
	}
}

function isPngBytes(data: Uint8Array): boolean {
	if (data.byteLength < 24) return false;
	for (let i = 0; i < PNG_MAGIC.length; i++) {
		if (data[i] !== PNG_MAGIC[i]) return false;
	}
	return true;
}

function readPngDimensions(data: Uint8Array): { width: number; height: number } | null {
	if (!isPngBytes(data)) return null;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const width = view.getUint32(16, false);
	const height = view.getUint32(20, false);
	if (width === 0 || height === 0 || width > 16384 || height > 16384) return null;
	return { width, height };
}

function readDibDimensions(data: Uint8Array): { width: number; height: number } | null {
	if (data.byteLength < 12) return null;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const biSize = view.getUint32(0, true);
	if (biSize === 12) {
		const width = view.getUint16(4, true);
		const height = view.getUint16(6, true);
		if (width === 0 || height === 0) return null;
		return { width, height };
	}
	if (biSize >= 40 && data.byteLength >= 40) {
		const width = Math.abs(view.getInt32(4, true));
		const height = Math.abs(view.getInt32(8, true));
		if (width === 0 || height === 0 || width > 16384 || height > 16384) return null;
		return { width, height };
	}
	const decoded = decodeDibToRgba(data);
	return decoded ? { width: decoded.width, height: decoded.height } : null;
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.byteLength; i += chunkSize) {
		const slice = bytes.subarray(i, Math.min(bytes.byteLength, i + chunkSize));
		binary += String.fromCharCode(...slice);
	}
	return btoa(binary);
}

// Prepends a 14-byte BITMAPFILEHEADER to a raw RT_BITMAP DIB so it can be served
// as a valid image/bmp data URL in both Node and browser environments.
function dibToBmpDataUrl(dibBytes: Uint8Array): string | null {
	if (dibBytes.byteLength < 12) return null;
	const view = new DataView(dibBytes.buffer, dibBytes.byteOffset, dibBytes.byteLength);
	const biSize = view.getUint32(0, true);
	if (biSize < 12 || biSize > dibBytes.byteLength) return null;

	let bitCount = 24;
	let clrUsed = 0;
	let paletteEntrySize = 4;
	if (biSize === 12) {
		bitCount = view.getUint16(10, true);
		paletteEntrySize = 3;
	} else if (dibBytes.byteLength >= 40) {
		bitCount = view.getUint16(14, true);
		clrUsed = view.getUint32(32, true);
	}
	const paletteCount = bitCount <= 8 ? (clrUsed > 0 ? clrUsed : 1 << bitCount) : clrUsed;
	const pixelOffset = 14 + biSize + paletteCount * paletteEntrySize;
	const fileSize = 14 + dibBytes.byteLength;

	const bmp = new Uint8Array(fileSize);
	const bmpView = new DataView(bmp.buffer);
	bmp[0] = 0x42; // 'B'
	bmp[1] = 0x4d; // 'M'
	bmpView.setUint32(2, fileSize, true);
	bmpView.setUint32(6, 0, true);
	bmpView.setUint32(10, Math.min(pixelOffset, fileSize), true);
	bmp.set(dibBytes, 14);
	return `data:image/bmp;base64,${bytesToBase64(bmp)}`;
}

function parseMsstylesFont(raw: string): ParsedMsstylesFont {
	const parts = raw
		.split(',')
		.map((p) => p.trim())
		.filter((p) => p.length > 0);
	const family = parts[0] ?? raw.trim();
	const sizePt = parts[1] ? Number.parseFloat(parts[1]) : null;
	const styleTokens = parts.slice(2).join(' ').toLowerCase();
	return {
		raw: raw.trim(),
		family,
		sizePt: sizePt !== null && !Number.isNaN(sizePt) ? sizePt : null,
		bold: styleTokens.includes('bold'),
		italic: styleTokens.includes('italic'),
	};
}

function parseSysMetricsSection(sec: Record<string, string> | undefined): ParsedMsstylesSysMetrics {
	const colors: Record<string, ThemeColorValue> = {};
	const fonts: Record<string, ParsedMsstylesFont> = {};
	const numbers: Record<string, number> = {};
	const raw: Record<string, string> = {};

	if (!sec) {
		return { colors, fonts, numbers, raw };
	}

	for (const [key, value] of Object.entries(sec)) {
		raw[key] = value;
		const colorCanonical = SYSMETRICS_COLOR_KEYS[key];
		if (colorCanonical) {
			const parsed = parseRgbTriplet(value);
			if (parsed) {
				colors[colorCanonical] = parsed;
				continue;
			}
		}
		const fontCanonical = SYSMETRICS_FONT_KEYS[key];
		if (fontCanonical) {
			fonts[fontCanonical] = parseMsstylesFont(value);
			continue;
		}
		if (/^-?\d+$/.test(value)) {
			numbers[key] = Number.parseInt(value, 10);
		}
	}

	return { colors, fonts, numbers, raw };
}

function isTextIniResource(type: number | string, name: number | string): boolean {
	if (typeof type === 'string') {
		const upper = type.toUpperCase();
		if (
			upper === 'TEXTFILE' ||
			upper === 'INI' ||
			upper === 'THEMES_INI' ||
			upper === 'NORMALBLUE_INI' ||
			upper === 'HOMESTEAD_INI' ||
			upper === 'METALLIC_INI'
		) {
			return true;
		}
	}
	if (type === RT_RCDATA && typeof name === 'string') {
		const upperName = name.toUpperCase();
		return upperName.endsWith('_INI') || upperName.endsWith('.INI') || upperName.includes('THEME');
	}
	return false;
}

function isSpriteResource(type: number | string): 'bitmap' | 'image' | null {
	if (type === RT_BITMAP) return 'bitmap';
	if (typeof type === 'string') {
		const upper = type.toUpperCase();
		if (upper === 'BITMAP') return 'bitmap';
		if (upper === 'PNG' || upper === 'IMAGE' || upper === 'STREAM') return 'image';
	}
	return null;
}

function decodeUtf16StringList(bytes: Uint8Array): string[] {
	const text = decodeWindowsIniText(bytes);
	return text
		.split(/\0|\r?\n/)
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

function detectMsstylesProfile(
	schemeNames: string[],
	colorSchemes: ParsedMsstylesColorScheme[],
	sysMetrics: ParsedMsstylesSysMetrics,
	sprites: ParsedMsstylesSprite[],
): DwmStyleProfile {
	const joinedNames = [
		...schemeNames,
		...colorSchemes.map((s) => s.name),
		...colorSchemes.map((s) => s.sections['documentation']?.['displayname'] ?? ''),
	]
		.join(' ')
		.toLowerCase();

	const captionFont = sysMetrics.fonts.CaptionFont?.family.toLowerCase() ?? '';
	const hasPngSprites = sprites.some((s) => s.format === 'png');

	if (joinedNames.includes('homestead') || joinedNames.includes('olive')) {
		if (!joinedNames.includes('normalblue') && !joinedNames.includes('blue')) {
			return 'luna-olive';
		}
	}
	if (joinedNames.includes('metallic') || joinedNames.includes('silver')) {
		if (!joinedNames.includes('normalblue') && !joinedNames.includes('blue')) {
			return 'luna-silver';
		}
	}
	if (
		joinedNames.includes('mica') ||
		joinedNames.includes('windows 11') ||
		captionFont.includes('segoe ui variable')
	) {
		return 'mica-11';
	}
	if (joinedNames.includes('fluent') || joinedNames.includes('windows 10')) {
		return 'fluent-10';
	}
	if (joinedNames.includes('aero') || (hasPngSprites && captionFont.includes('segoe ui'))) {
		return 'aero-glass';
	}
	if (
		joinedNames.includes('normalblue') ||
		joinedNames.includes('luna') ||
		joinedNames.includes('royale') ||
		joinedNames.includes('zune') ||
		captionFont.includes('trebuchet')
	) {
		return 'luna-blue';
	}
	if (hasPngSprites) {
		return 'aero-glass';
	}
	if (colorSchemes.length > 0) {
		return 'luna-blue';
	}
	return 'classic95';
}

export function parseMsstylesPe(
	peBytes: Uint8Array,
	options?: ParseMsstylesOptions,
): ParsedMsstyles {
	const includeDataUrls = options?.includeDataUrls ?? true;
	const maxSpriteDataUrlBytes = options?.maxSpriteDataUrlBytes ?? 256 * 1024;
	const maxSprites = options?.maxSprites ?? 128;

	const emptySysMetrics: ParsedMsstylesSysMetrics = {
		colors: {},
		fonts: {},
		numbers: {},
		raw: {},
	};

	const table = parsePeResourceTable(peBytes);
	if (!table) {
		return {
			isValidPe: false,
			resourceCount: 0,
			detectedProfile: 'classic95',
			schemeNames: [],
			colorSchemes: [],
			sysMetrics: emptySysMetrics,
			sprites: [],
			baseMetricsHints: {},
		};
	}

	const listings = table.listResources();
	const schemeNamesSet = new Set<string>();
	const colorSchemes: ParsedMsstylesColorScheme[] = [];
	const sprites: ParsedMsstylesSprite[] = [];

	for (const entry of listings) {
		const typeUpper = typeof entry.type === 'string' ? entry.type.toUpperCase() : '';
		const nameStr = String(entry.name);

		if (typeUpper === 'COLORNAMES') {
			const res = table.findResource(entry.type, entry.name, entry.lang);
			if (res) {
				for (const item of decodeUtf16StringList(res.data)) {
					schemeNamesSet.add(item);
				}
			}
			continue;
		}

		if (isTextIniResource(entry.type, entry.name)) {
			const res = table.findResource(entry.type, entry.name, entry.lang);
			if (!res || res.data.byteLength === 0) continue;
			const rawText = decodeWindowsIniText(res.data);
			const sections = parseIniSections(rawText);
			const sysMetrics = parseSysMetricsSection(sections['sysmetrics']);
			colorSchemes.push({
				name: nameStr,
				resourceType: entry.type,
				rawText,
				sysMetrics,
				sections,
			});
			schemeNamesSet.add(nameStr);
			continue;
		}

		const spriteKind = isSpriteResource(entry.type);
		if (spriteKind && sprites.length < maxSprites) {
			const res = table.findResource(entry.type, entry.name, entry.lang);
			if (!res || res.data.byteLength === 0) continue;

			if (isPngBytes(res.data)) {
				const dims = readPngDimensions(res.data);
				if (!dims) continue;
				const dataUrl =
					includeDataUrls && res.data.byteLength <= maxSpriteDataUrlBytes
						? `data:image/png;base64,${bytesToBase64(res.data)}`
						: null;
				sprites.push({
					name: nameStr,
					resourceType: entry.type,
					format: 'png',
					width: dims.width,
					height: dims.height,
					byteLength: res.data.byteLength,
					dataUrl,
				});
			} else if (spriteKind === 'bitmap') {
				const dims = readDibDimensions(res.data);
				if (!dims) continue;
				const dataUrl =
					includeDataUrls && res.data.byteLength <= maxSpriteDataUrlBytes
						? dibToBmpDataUrl(res.data)
						: null;
				sprites.push({
					name: nameStr,
					resourceType: entry.type,
					format: 'bitmap',
					width: dims.width,
					height: dims.height,
					byteLength: res.data.byteLength,
					dataUrl,
				});
			}
		}
	}

	// Pick primary color scheme: prefer NORMALBLUE/NORMALCOLOR or the first scheme with [SysMetrics].
	const primaryScheme =
		colorSchemes.find((s) => /normalblue|normalcolor/i.test(s.name)) ??
		colorSchemes.find(
			(s) =>
				Object.keys(s.sysMetrics.colors).length > 0 ||
				Object.keys(s.sysMetrics.fonts).length > 0,
		) ??
		colorSchemes[0];

	const sysMetrics = primaryScheme ? primaryScheme.sysMetrics : emptySysMetrics;
	const schemeNames = Array.from(schemeNamesSet);
	const detectedProfile = detectMsstylesProfile(schemeNames, colorSchemes, sysMetrics, sprites);

	const baseMetricsHints: Partial<UxThemeMetrics> = {
		profile: detectedProfile,
	};
	if (sysMetrics.fonts.CaptionFont) {
		baseMetricsHints.fontFamily = sysMetrics.fonts.CaptionFont.family;
		if (sysMetrics.fonts.CaptionFont.sizePt !== null) {
			baseMetricsHints.fontSizePx = Math.round((sysMetrics.fonts.CaptionFont.sizePt * 96) / 72);
		}
		if (sysMetrics.fonts.CaptionFont.bold) {
			baseMetricsHints.fontWeight = 700;
		}
	}
	if (sysMetrics.numbers['captionbarheight'] !== undefined) {
		baseMetricsHints.titlebarHeight = sysMetrics.numbers['captionbarheight'];
	}

	return {
		isValidPe: true,
		resourceCount: listings.length,
		detectedProfile,
		schemeNames,
		colorSchemes,
		sysMetrics,
		sprites,
		baseMetricsHints,
	};
}

interface ProfileDefaultPalette {
	accent: string;
	titleBg: string;
	titleBg2: string;
	titleFg: string;
	inactiveTitleBg: string;
	inactiveTitleBg2: string;
	inactiveTitleFg: string;
	face: string;
	windowBg: string;
	windowFg: string;
	desktopBg: string;
	highlight: string;
	highlightFg: string;
	font: string;
}

const PROFILE_DEFAULTS: Record<DwmStyleProfile, ProfileDefaultPalette> = {
	classic95: {
		accent: '#000080',
		titleBg: '#000080',
		titleBg2: '#000080',
		titleFg: '#FFFFFF',
		inactiveTitleBg: '#808080',
		inactiveTitleBg2: '#808080',
		inactiveTitleFg: '#C0C0C0',
		face: '#C0C0C0',
		windowBg: '#FFFFFF',
		windowFg: '#000000',
		desktopBg: '#008080',
		highlight: '#000080',
		highlightFg: '#FFFFFF',
		font: '"MS Sans Serif", Tahoma, sans-serif',
	},
	classic98: {
		accent: '#000080',
		titleBg: '#000080',
		titleBg2: '#1084D0',
		titleFg: '#FFFFFF',
		inactiveTitleBg: '#808080',
		inactiveTitleBg2: '#B5B5B5',
		inactiveTitleFg: '#D4D0C8',
		face: '#D4D0C8',
		windowBg: '#FFFFFF',
		windowFg: '#000000',
		desktopBg: '#008080',
		highlight: '#000080',
		highlightFg: '#FFFFFF',
		font: '"MS Sans Serif", Tahoma, sans-serif',
	},
	classic2k: {
		accent: '#0A246A',
		titleBg: '#0A246A',
		titleBg2: '#A6CAF0',
		titleFg: '#FFFFFF',
		inactiveTitleBg: '#808080',
		inactiveTitleBg2: '#C0C0C0',
		inactiveTitleFg: '#D4D0C8',
		face: '#D4D0C8',
		windowBg: '#FFFFFF',
		windowFg: '#000000',
		desktopBg: '#3A6EA5',
		highlight: '#0A246A',
		highlightFg: '#FFFFFF',
		font: 'Tahoma, "MS Sans Serif", sans-serif',
	},
	'luna-blue': {
		accent: '#0054E3',
		titleBg: '#0054E3',
		titleBg2: '#3D95FF',
		titleFg: '#FFFFFF',
		inactiveTitleBg: '#7A96DF',
		inactiveTitleBg2: '#9DB9EB',
		inactiveTitleFg: '#D8E4F8',
		face: '#ECE9D8',
		windowBg: '#FFFFFF',
		windowFg: '#000000',
		desktopBg: '#004E98',
		highlight: '#316AC5',
		highlightFg: '#FFFFFF',
		font: '"Trebuchet MS", Tahoma, sans-serif',
	},
	'luna-olive': {
		accent: '#8BA169',
		titleBg: '#8BA169',
		titleBg2: '#B3C792',
		titleFg: '#FFFFFF',
		inactiveTitleBg: '#C6C8A9',
		inactiveTitleBg2: '#D8D9C1',
		inactiveTitleFg: '#F5F4EA',
		face: '#ECE9D8',
		windowBg: '#FFFFFF',
		windowFg: '#000000',
		desktopBg: '#3B5A28',
		highlight: '#93A070',
		highlightFg: '#FFFFFF',
		font: '"Trebuchet MS", Tahoma, sans-serif',
	},
	'luna-silver': {
		accent: '#B5B8C8',
		titleBg: '#A6A8B8',
		titleBg2: '#DCDDE6',
		titleFg: '#000000',
		inactiveTitleBg: '#D4D6E0',
		inactiveTitleBg2: '#EAEBF2',
		inactiveTitleFg: '#6E707C',
		face: '#E0DFE3',
		windowBg: '#FFFFFF',
		windowFg: '#000000',
		desktopBg: '#465468',
		highlight: '#B2B4BF',
		highlightFg: '#000000',
		font: '"Trebuchet MS", Tahoma, sans-serif',
	},
	'aero-glass': {
		accent: '#74B8FC',
		titleBg: '#74B8FC',
		titleBg2: '#B9D1EA',
		titleFg: '#000000',
		inactiveTitleBg: '#BFCDDB',
		inactiveTitleBg2: '#D7E4F2',
		inactiveTitleFg: '#434E54',
		face: '#F0F0F0',
		windowBg: '#FFFFFF',
		windowFg: '#000000',
		desktopBg: '#1C5B99',
		highlight: '#3399FF',
		highlightFg: '#FFFFFF',
		font: '"Segoe UI", Tahoma, sans-serif',
	},
	'metro-81': {
		accent: '#1BA1E2',
		titleBg: '#1BA1E2',
		titleBg2: '#1BA1E2',
		titleFg: '#FFFFFF',
		inactiveTitleBg: '#EBEBEB',
		inactiveTitleBg2: '#EBEBEB',
		inactiveTitleFg: '#666666',
		face: '#F0F0F0',
		windowBg: '#FFFFFF',
		windowFg: '#000000',
		desktopBg: '#1B58B8',
		highlight: '#3399FF',
		highlightFg: '#FFFFFF',
		font: '"Segoe UI", sans-serif',
	},
	'fluent-10': {
		accent: '#0078D7',
		titleBg: '#0078D7',
		titleBg2: '#0078D7',
		titleFg: '#FFFFFF',
		inactiveTitleBg: '#FFFFFF',
		inactiveTitleBg2: '#FFFFFF',
		inactiveTitleFg: '#767676',
		face: '#F0F0F0',
		windowBg: '#FFFFFF',
		windowFg: '#000000',
		desktopBg: '#004275',
		highlight: '#0078D7',
		highlightFg: '#FFFFFF',
		font: '"Segoe UI", sans-serif',
	},
	'mica-11': {
		accent: '#0067C0',
		titleBg: '#F3F3F3',
		titleBg2: '#F3F3F3',
		titleFg: '#1A1A1A',
		inactiveTitleBg: '#F9F9F9',
		inactiveTitleBg2: '#F9F9F9',
		inactiveTitleFg: '#6E6E6E',
		face: '#F3F3F3',
		windowBg: '#FFFFFF',
		windowFg: '#1A1A1A',
		desktopBg: '#0F3B6E',
		highlight: '#0067C0',
		highlightFg: '#FFFFFF',
		font: '"Segoe UI Variable", "Segoe UI", sans-serif',
	},
};

const DARK_MICA_DEFAULTS: ProfileDefaultPalette = {
	accent: '#60CDFF',
	titleBg: '#202020',
	titleBg2: '#202020',
	titleFg: '#FFFFFF',
	inactiveTitleBg: '#2C2C2C',
	inactiveTitleBg2: '#2C2C2C',
	inactiveTitleFg: '#A0A0A0',
	face: '#2B2B2B',
	windowBg: '#1F1F1F',
	windowFg: '#FFFFFF',
	desktopBg: '#0B192C',
	highlight: '#0078D4',
	highlightFg: '#FFFFFF',
	font: '"Segoe UI Variable", "Segoe UI", sans-serif',
};

function formatFontFamily(family: string): string {
	const trimmed = family.trim();
	if (trimmed.length === 0) return 'Tahoma, sans-serif';
	const quoted = /\s/.test(trimmed) && !trimmed.startsWith('"') ? `"${trimmed}"` : trimmed;
	return `${quoted}, sans-serif`;
}

export function applyCustomWindowsTheme(
	rootEl: HTMLElement | CssStyleTarget | null | undefined,
	theme: ParsedWindowsTheme,
	msstyles?: ParsedMsstyles,
): Record<string, string> {
	const profile =
		theme.visualStyles.path.length > 0
			? theme.detectedProfile
			: msstyles?.isValidPe
				? msstyles.detectedProfile
				: theme.detectedProfile;

	const base =
		theme.isDark && (profile === 'mica-11' || profile === 'fluent-10')
			? DARK_MICA_DEFAULTS
			: PROFILE_DEFAULTS[profile];

	const tc = theme.colors;
	const mc = msstyles?.sysMetrics.colors ?? {};
	const mf = msstyles?.sysMetrics.fonts ?? {};
	const colorizationHex = theme.visualStyles.colorizationColor?.hex;

	const accent =
		colorizationHex ??
		tc.ActiveTitle?.hex ??
		mc.ActiveCaption?.hex ??
		tc.Hilight?.hex ??
		mc.Highlight?.hex ??
		base.accent;

	const titleBg =
		tc.ActiveTitle?.hex ??
		mc.ActiveCaption?.hex ??
		(profile === 'aero-glass' || profile === 'fluent-10' ? colorizationHex : undefined) ??
		base.titleBg;

	const titleBg2 =
		tc.GradientActiveTitle?.hex ??
		mc.GradientActiveCaption?.hex ??
		(tc.ActiveTitle?.hex ? tc.ActiveTitle.hex : undefined) ??
		(mc.ActiveCaption?.hex ? mc.ActiveCaption.hex : undefined) ??
		(profile === 'aero-glass' || profile === 'fluent-10' ? colorizationHex : undefined) ??
		base.titleBg2;

	const titleFg = tc.TitleText?.hex ?? mc.CaptionText?.hex ?? base.titleFg;

	const inactiveTitleBg =
		tc.InactiveTitle?.hex ?? mc.InactiveCaption?.hex ?? base.inactiveTitleBg;
	const inactiveTitleBg2 =
		tc.GradientInactiveTitle?.hex ??
		mc.GradientInactiveCaption?.hex ??
		tc.InactiveTitle?.hex ??
		mc.InactiveCaption?.hex ??
		base.inactiveTitleBg2;
	const inactiveTitleFg =
		tc.InactiveTitleText?.hex ?? mc.InactiveCaptionText?.hex ?? base.inactiveTitleFg;

	const face = tc.ButtonFace?.hex ?? mc.BtnFace?.hex ?? base.face;
	const windowBg = tc.Window?.hex ?? mc.Window?.hex ?? base.windowBg;
	const windowFg = tc.WindowText?.hex ?? mc.WindowText?.hex ?? base.windowFg;
	const desktopBg = tc.Background?.hex ?? mc.Background?.hex ?? base.desktopBg;
	const highlight =
		tc.Hilight?.hex ?? mc.Highlight?.hex ?? colorizationHex ?? base.highlight;
	const highlightFg = tc.HilightText?.hex ?? mc.HighlightText?.hex ?? base.highlightFg;

	const font = mf.CaptionFont
		? formatFontFamily(mf.CaptionFont.family)
		: base.font;

	const vars: Record<string, string> = {
		'--w32-dwm-accent': accent,
		'--w32-dwm-title-bg': titleBg,
		'--w32-dwm-title-bg2': titleBg2,
		'--w32-dwm-title-fg': titleFg,
		'--w32-dwm-inactive-title-bg': inactiveTitleBg,
		'--w32-dwm-inactive-title-bg2': inactiveTitleBg2,
		'--w32-dwm-inactive-title-fg': inactiveTitleFg,
		'--w32-dwm-face': face,
		'--w32-dwm-window-bg': windowBg,
		'--w32-dwm-window-fg': windowFg,
		'--w32-dwm-desktop-bg': desktopBg,
		'--w32-dwm-highlight': highlight,
		'--w32-dwm-highlight-fg': highlightFg,
		'--w32-dwm-font': font,
		'--w32-dwm-profile': profile,
	};

	if (rootEl && rootEl.style && typeof rootEl.style.setProperty === 'function') {
		for (const [key, value] of Object.entries(vars)) {
			rootEl.style.setProperty(key, value);
		}
		if (typeof rootEl.setAttribute === 'function') {
			rootEl.setAttribute('data-dwm-profile', profile);
		}
	}

	return vars;
}

// ---------------------------------------------------------------------------
// Compiled Vista/7 visual styles (aero.msstyles): the CMAP class list, the
// VARIANT/NORMAL property records and the IMAGE resources, read straight from
// the real file so uxtheme parts draw with the shipped sprites and metrics.
// ---------------------------------------------------------------------------

// vssym32.h TMT_* property ids used by the uxtheme engine below
export const TMT = {
	TRANSPARENT: 2201,
	BORDERONLY: 2203,
	COMPOSITED: 2204,
	MIRRORIMAGE: 2209,
	IMAGECOUNT: 2401,
	ALPHALEVEL: 2402,
	BORDERSIZE: 2403,
	WIDTH: 2416,
	HEIGHT: 2417,
	IMAGEFILE: 3001,
	IMAGEFILE1: 3002,
	GLYPHIMAGEFILE: 3008,
	MINSIZE: 3403,
	NORMALSIZE: 3409,
	SIZINGMARGINS: 3601,
	CONTENTMARGINS: 3602,
	CAPTIONMARGINS: 3603,
	BORDERCOLOR: 3801,
	FILLCOLOR: 3802,
	TEXTCOLOR: 3803,
	BGTYPE: 4001,
	SIZINGTYPE: 4004,
	HALIGN: 4005,
	VALIGN: 4007,
	IMAGELAYOUT: 4011,
	GLYPHTYPE: 4012,
} as const;

// vssym32.h TMT type ids of the compiled records
export const TMT_TYPE = {
	ENUM: 200,
	STRING: 201,
	INT: 202,
	BOOL: 203,
	COLOR: 204,
	MARGINS: 205,
	FILENAME: 206,
	SIZE: 207,
	POSITION: 208,
	RECT: 209,
	FONT: 210,
	INTLIST: 211,
} as const;

export interface MsstylesProperty {
	classId: number;
	partId: number;
	stateId: number;
	propId: number;
	type: number;
	// numbers for ENUM/INT/BOOL/COLOR/FILENAME (image resource id), arrays for
	// MARGINS/RECT/SIZE/POSITION/INTLIST, text for STRING
	value: number | number[] | string;
}

export interface MsstylesImage {
	width: number;
	height: number;
	// straight (not premultiplied) RGBA
	rgba: Uint8Array;
}

export interface ThemeDrawTarget {
	width: number;
	height: number;
	rgba: Uint8Array | Uint8ClampedArray;
}

export interface ThemeRect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export type PngDecoder = (bytes: Uint8Array) => MsstylesImage | null;

interface RawPeResource {
	type: number | string;
	name: number | string;
	data: Uint8Array;
}

// walks .rsrc directly: the GuestMemory based ResourceTable needs a mapped image
function listRawPeResources(bytes: Uint8Array): RawPeResource[] {
	const out: RawPeResource[] = [];
	if (bytes.byteLength < 0x200 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return out;
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const pe = dv.getUint32(0x3c, true);
	if (pe + 24 > bytes.byteLength || dv.getUint32(pe, true) !== 0x4550) return out;
	const sectionCount = dv.getUint16(pe + 6, true);
	const optSize = dv.getUint16(pe + 20, true);
	const opt = pe + 24;
	const dataDirs = opt + (dv.getUint16(opt, true) === 0x20b ? 112 : 96);
	const rsrcRva = dv.getUint32(dataDirs + IMAGE_DIRECTORY_ENTRY_RESOURCE * 8, true);
	const sections: Array<{ va: number; size: number; raw: number }> = [];
	for (let i = 0; i < sectionCount; i++) {
		const s = opt + optSize + i * 40;
		sections.push({
			va: dv.getUint32(s + 12, true),
			size: Math.max(dv.getUint32(s + 8, true), dv.getUint32(s + 16, true)),
			raw: dv.getUint32(s + 20, true),
		});
	}
	const rvaToOff = (rva: number): number => {
		for (const s of sections) if (rva >= s.va && rva < s.va + s.size) return rva - s.va + s.raw;
		return -1;
	};
	const base = rvaToOff(rsrcRva);
	if (base < 0) return out;
	const readName = (raw: number): number | string => {
		if ((raw & 0x8000_0000) === 0) return raw;
		const p = base + (raw & 0x7fff_ffff);
		const len = dv.getUint16(p, true);
		let s = '';
		for (let i = 0; i < len; i++) s += String.fromCharCode(dv.getUint16(p + 2 + i * 2, true));
		return s;
	};
	const readDir = (off: number): Array<[number | string, number]> => {
		const p = base + off;
		if (p + 16 > bytes.byteLength) return [];
		const n = dv.getUint16(p + 12, true) + dv.getUint16(p + 14, true);
		const entries: Array<[number | string, number]> = [];
		for (let i = 0; i < n; i++) {
			entries.push([readName(dv.getUint32(p + 16 + i * 8, true)), dv.getUint32(p + 20 + i * 8, true)]);
		}
		return entries;
	};
	for (const [type, typeOff] of readDir(0)) {
		for (const [name, nameOff] of readDir(typeOff & 0x7fff_ffff)) {
			// the first language is enough: aero.msstyles carries 1033 only
			const langs = readDir(nameOff & 0x7fff_ffff);
			if (langs.length === 0) continue;
			const entry = base + langs[0][1];
			const off = rvaToOff(dv.getUint32(entry, true));
			const size = dv.getUint32(entry + 4, true);
			if (off < 0 || off + size > bytes.byteLength) continue;
			out.push({ type, name, data: bytes.subarray(off, off + size) });
		}
	}
	return out;
}

const propKey = (classId: number, partId: number, stateId: number, propId: number): number =>
	((classId * 256 + partId) * 256 + stateId) * 16384 + propId;

// uxtheme over a compiled .msstyles: property inheritance, part images and
// DrawThemeBackground with the real sizing margins, image strips and alpha.
export class MsstylesThemeDb {
	readonly classNames: string[];
	readonly variant: string;
	private readonly classIndex = new Map<string, number>();
	private readonly props = new Map<number, MsstylesProperty>();
	private readonly partsDefined = new Set<number>();
	private readonly images = new Map<number, Uint8Array>();
	private readonly decoded = new Map<number, MsstylesImage | null>();
	private readonly decodePng: PngDecoder;

	private constructor(classNames: string[], variant: string, decodePng: PngDecoder) {
		this.classNames = classNames;
		this.variant = variant;
		this.decodePng = decodePng;
		classNames.forEach((n, i) => {
			if (!this.classIndex.has(n.toLowerCase())) this.classIndex.set(n.toLowerCase(), i);
		});
	}

	static fromPe(bytes: Uint8Array, decodePng: PngDecoder, variant = 'NORMAL'): MsstylesThemeDb | null {
		const res = listRawPeResources(bytes);
		const cmap = res.find((r) => typeof r.type === 'string' && r.type.toUpperCase() === 'CMAP');
		const props = res.find(
			(r) =>
				typeof r.type === 'string' &&
				r.type.toUpperCase() === 'VARIANT' &&
				String(r.name).toUpperCase() === variant.toUpperCase(),
		);
		if (!cmap || !props) return null;
		// CMAP: NUL terminated UTF-16 names; the zero words between them are
		// alignment padding, not classes
		const names: string[] = [];
		let cur = '';
		for (let i = 0; i + 1 < cmap.data.length; i += 2) {
			const c = cmap.data[i] | (cmap.data[i + 1] << 8);
			if (c === 0) {
				if (cur.length > 0) names.push(cur);
				cur = '';
			} else cur += String.fromCharCode(c);
		}
		const db = new MsstylesThemeDb(names, variant, decodePng);
		db.parseVariant(props.data);
		for (const r of res) {
			if (typeof r.type === 'string' && r.type.toUpperCase() === 'IMAGE' && typeof r.name === 'number') {
				db.images.set(r.name, r.data);
			}
		}
		return db;
	}

	private parseVariant(v: Uint8Array): void {
		const dv = new DataView(v.buffer, v.byteOffset, v.byteLength);
		let off = 0;
		while (off + 32 <= v.byteLength) {
			const propId = dv.getInt32(off, true);
			const type = dv.getInt32(off + 4, true);
			const classId = dv.getInt32(off + 8, true);
			const partId = dv.getInt32(off + 12, true);
			const stateId = dv.getInt32(off + 16, true);
			const shortFlag = dv.getInt32(off + 20, true);
			const size = dv.getInt32(off + 28, true);
			if (
				type < 200 ||
				type > 250 ||
				propId <= 0 ||
				propId > 10000 ||
				classId < 0 ||
				classId >= this.classNames.length ||
				partId < 0 ||
				partId > 255 ||
				stateId < 0 ||
				stateId > 255 ||
				size < 0 ||
				size > 0x10000
			) {
				off += 4;
				continue;
			}
			const d = off + 32;
			let value: number | number[] | string = 0;
			// records with shortFlag set keep their value (an image or string
			// resource id) in the header and carry no data
			if (shortFlag !== 0) {
				value = shortFlag;
			} else if (d + size <= v.byteLength) {
				if (type === TMT_TYPE.STRING) {
					let s = '';
					for (let i = 0; i + 1 < size; i += 2) {
						const c = v[d + i] | (v[d + i + 1] << 8);
						if (c === 0) break;
						s += String.fromCharCode(c);
					}
					value = s;
				} else if (type === TMT_TYPE.MARGINS || type === TMT_TYPE.RECT) {
					value = [0, 1, 2, 3].map((i) => dv.getInt32(d + i * 4, true));
				} else if (type === TMT_TYPE.SIZE || type === TMT_TYPE.POSITION) {
					value = size >= 8 ? [dv.getInt32(d, true), dv.getInt32(d + 4, true)] : [dv.getInt32(d, true), 0];
				} else if (type === TMT_TYPE.INTLIST) {
					const n = Math.min(dv.getInt32(d, true), (size - 4) >> 2);
					const list: number[] = [];
					for (let i = 0; i < n; i++) list.push(dv.getInt32(d + 4 + i * 4, true));
					value = list;
				} else if (size >= 4) {
					value = dv.getInt32(d, true);
				}
			}
			this.props.set(propKey(classId, partId, stateId, propId), { classId, partId, stateId, propId, type, value });
			this.partsDefined.add(classId * 256 + partId);
			off = (d + (shortFlag !== 0 ? 0 : size) + 7) & ~7;
		}
	}

	get propertyCount(): number {
		return this.props.size;
	}

	get imageCount(): number {
		return this.images.size;
	}

	// OpenThemeData class list ("Window;Button") with an optional SetWindowTheme
	// sub-app name: "TaskBarComposited" + "TaskBar" picks TaskBarComposited::TaskBar
	resolveClass(classList: string, subAppName?: string | null): number {
		for (const raw of classList.split(';')) {
			const name = raw.trim();
			if (!name) continue;
			if (subAppName) {
				const id = this.classIndex.get(`${subAppName}::${name}`.toLowerCase());
				if (id !== undefined) return id;
			}
			const id = this.classIndex.get(name.toLowerCase());
			if (id !== undefined) return id;
		}
		return -1;
	}

	className(classId: number): string {
		return this.classNames[classId] ?? '';
	}

	private baseClassOf(classId: number): number {
		const name = this.classNames[classId] ?? '';
		const sep = name.indexOf('::');
		if (sep < 0) return -1;
		return this.classIndex.get(name.slice(sep + 2).toLowerCase()) ?? -1;
	}

	// uxtheme lookup order: the state, then state 0 of the part, then part 0,
	// then the same in the base class of an "App::Class" name
	getProp(classId: number, partId: number, stateId: number, propId: number): MsstylesProperty | undefined {
		let cls = classId;
		for (let depth = 0; cls >= 0 && depth < 4; depth++) {
			const hit =
				this.props.get(propKey(cls, partId, stateId, propId)) ??
				(stateId !== 0 ? this.props.get(propKey(cls, partId, 0, propId)) : undefined) ??
				(partId !== 0 ? this.props.get(propKey(cls, 0, 0, propId)) : undefined);
			if (hit) return hit;
			cls = this.baseClassOf(cls);
		}
		return undefined;
	}

	getInt(classId: number, partId: number, stateId: number, propId: number): number | undefined {
		const p = this.getProp(classId, partId, stateId, propId);
		return p && typeof p.value === 'number' ? p.value : undefined;
	}

	getArray(classId: number, partId: number, stateId: number, propId: number): number[] | undefined {
		const p = this.getProp(classId, partId, stateId, propId);
		return p && Array.isArray(p.value) ? p.value : undefined;
	}

	isPartDefined(classId: number, partId: number): boolean {
		let cls = classId;
		for (let depth = 0; cls >= 0 && depth < 4; depth++) {
			if (this.partsDefined.has(cls * 256 + partId)) return true;
			cls = this.baseClassOf(cls);
		}
		return false;
	}

	imageBytes(id: number): Uint8Array | null {
		return this.images.get(id) ?? null;
	}

	getImage(id: number): MsstylesImage | null {
		if (this.decoded.has(id)) return this.decoded.get(id) ?? null;
		const bytes = this.images.get(id);
		const img = bytes ? this.decodePng(bytes) : null;
		this.decoded.set(id, img);
		return img;
	}

	// the image strip and the frame of it that a part/state draws
	partImage(
		classId: number,
		partId: number,
		stateId: number,
	): { image: MsstylesImage; sx: number; sy: number; sw: number; sh: number } | null {
		const id =
			this.getInt(classId, partId, stateId, TMT.IMAGEFILE) ?? this.getInt(classId, partId, stateId, TMT.IMAGEFILE1);
		if (id === undefined) return null;
		const image = this.getImage(id);
		if (!image) return null;
		const count = Math.max(1, this.getInt(classId, partId, stateId, TMT.IMAGECOUNT) ?? 1);
		const horizontal = (this.getInt(classId, partId, stateId, TMT.IMAGELAYOUT) ?? 0) === 1;
		const frame = Math.min(count - 1, Math.max(0, stateId - 1));
		if (horizontal) {
			const sw = Math.floor(image.width / count);
			return { image, sx: sw * frame, sy: 0, sw, sh: image.height };
		}
		const sh = Math.floor(image.height / count);
		return { image, sx: 0, sy: sh * frame, sw: image.width, sh };
	}

	// GetThemePartSize(TS_TRUE): the frame size of the part's image
	partSize(classId: number, partId: number, stateId: number): { cx: number; cy: number } | null {
		const img = this.partImage(classId, partId, stateId);
		if (img) return { cx: img.sw, cy: img.sh };
		const w = this.getInt(classId, partId, stateId, TMT.WIDTH);
		const h = this.getInt(classId, partId, stateId, TMT.HEIGHT);
		if (w !== undefined || h !== undefined) return { cx: w ?? 0, cy: h ?? 0 };
		const size = this.getArray(classId, partId, stateId, TMT.NORMALSIZE) ?? this.getArray(classId, partId, stateId, TMT.MINSIZE);
		return size ? { cx: size[0], cy: size[1] } : null;
	}

	contentRect(classId: number, partId: number, stateId: number, r: ThemeRect): ThemeRect {
		const m = this.getArray(classId, partId, stateId, TMT.CONTENTMARGINS) ?? [0, 0, 0, 0];
		return { left: r.left + m[0], top: r.top + m[2], right: r.right - m[1], bottom: r.bottom - m[3] };
	}

	private readonly transparencyCache = new Map<number, boolean>();

	isPartiallyTransparent(classId: number, partId: number, stateId: number): boolean {
		const cacheKey = propKey(classId, partId, stateId, 0);
		const cached = this.transparencyCache.get(cacheKey);
		if (cached !== undefined) return cached;

		let result = false;
		if ((this.getInt(classId, partId, stateId, TMT.TRANSPARENT) ?? 0) !== 0) {
			result = true;
		} else {
			const img = this.partImage(classId, partId, stateId);
			if (img) {
				const { image, sx, sy, sw, sh } = img;
				const rgba = image.rgba;
				const width = image.width;
				outer: for (let y = sy; y < sy + sh; y++) {
					const row = y * width;
					for (let x = sx; x < sx + sw; x++) {
						if (rgba[(row + x) * 4 + 3] !== 255) {
							result = true;
							break outer;
						}
					}
				}
			}
		}
		this.transparencyCache.set(cacheKey, result);
		return result;
	}

	// DrawThemeBackground into a 32-bit target: nine-grid by SIZINGMARGINS with
	// stretch, tile or true size, BORDERONLY, and source-over alpha that keeps
	// the destination alpha so glass areas stay translucent for the compositor
	drawBackground(
		target: ThemeDrawTarget,
		classId: number,
		partId: number,
		stateId: number,
		rect: ThemeRect,
		clip?: ThemeRect | null,
	): boolean {
		const img = this.partImage(classId, partId, stateId);
		const bgType = this.getInt(classId, partId, stateId, TMT.BGTYPE) ?? (img ? 0 : 1);
		const cl = Math.max(0, rect.left, clip ? clip.left : 0);
		const ct = Math.max(0, rect.top, clip ? clip.top : 0);
		const cr = Math.min(target.width, rect.right, clip ? clip.right : target.width);
		const cb = Math.min(target.height, rect.bottom, clip ? clip.bottom : target.height);
		if (cr <= cl || cb <= ct) return true;
		const bounds: ThemeRect = { left: cl, top: ct, right: cr, bottom: cb };
		if (bgType === 2) return true;
		if (bgType === 1 || !img) {
			const fill = this.getInt(classId, partId, stateId, TMT.FILLCOLOR);
			const border = this.getInt(classId, partId, stateId, TMT.BORDERCOLOR);
			const borderSize = this.getInt(classId, partId, stateId, TMT.BORDERSIZE) ?? 1;
			if (fill !== undefined) fillColorref(target, bounds, rect, fill, 0);
			if (border !== undefined && borderSize > 0) fillColorref(target, bounds, rect, border, borderSize);
			return fill !== undefined || border !== undefined;
		}
		const { image, sx, sy, sw, sh } = img;
		const sizing = this.getInt(classId, partId, stateId, TMT.SIZINGTYPE) ?? 1;
		const borderOnly = (this.getInt(classId, partId, stateId, TMT.BORDERONLY) ?? 0) !== 0;
		const dw = rect.right - rect.left;
		const dh = rect.bottom - rect.top;
		if (sizing === 0) {
			// true size: centered by default (HALIGN/VALIGN 1), never scaled up
			const halign = this.getInt(classId, partId, stateId, TMT.HALIGN) ?? 1;
			const valign = this.getInt(classId, partId, stateId, TMT.VALIGN) ?? 1;
			const w = Math.min(sw, dw);
			const h = Math.min(sh, dh);
			const x = halign === 0 ? rect.left : halign === 2 ? rect.right - w : rect.left + ((dw - w) >> 1);
			const y = valign === 0 ? rect.top : valign === 2 ? rect.bottom - h : rect.top + ((dh - h) >> 1);
			blitScaled(target, bounds, image, sx, sy, sw, sh, x, y, w, h, false);
			return true;
		}
		const m = this.getArray(classId, partId, stateId, TMT.SIZINGMARGINS) ?? [0, 0, 0, 0];
		let [ml, mr, mt, mb] = m;
		// a destination smaller than the margins shrinks them proportionally
		if (ml + mr > dw && ml + mr > 0) {
			const k = dw / (ml + mr);
			ml = Math.floor(ml * k);
			mr = dw - ml;
		}
		if (mt + mb > dh && mt + mb > 0) {
			const k = dh / (mt + mb);
			mt = Math.floor(mt * k);
			mb = dh - mt;
		}
		const srcX = [sx, sx + m[0], sx + sw - m[1], sx + sw];
		const srcY = [sy, sy + m[2], sy + sh - m[3], sy + sh];
		const dstX = [rect.left, rect.left + ml, rect.right - mr, rect.right];
		const dstY = [rect.top, rect.top + mt, rect.bottom - mb, rect.bottom];
		const tile = sizing === 2;
		for (let row = 0; row < 3; row++) {
			for (let col = 0; col < 3; col++) {
				if (borderOnly && row === 1 && col === 1) continue;
				const ssw = srcX[col + 1] - srcX[col];
				const ssh = srcY[row + 1] - srcY[row];
				const ddw = dstX[col + 1] - dstX[col];
				const ddh = dstY[row + 1] - dstY[row];
				if (ssw <= 0 || ssh <= 0 || ddw <= 0 || ddh <= 0) continue;
				blitScaled(target, bounds, image, srcX[col], srcY[row], ssw, ssh, dstX[col], dstY[row], ddw, ddh, tile && (row === 1 || col === 1));
			}
		}
		return true;
	}
}

function fillColorref(target: ThemeDrawTarget, bounds: ThemeRect, rect: ThemeRect, colorref: number, border: number): void {
	const r = colorref & 0xff;
	const g = (colorref >>> 8) & 0xff;
	const b = (colorref >>> 16) & 0xff;
	for (let y = bounds.top; y < bounds.bottom; y++) {
		for (let x = bounds.left; x < bounds.right; x++) {
			if (
				border > 0 &&
				x >= rect.left + border &&
				x < rect.right - border &&
				y >= rect.top + border &&
				y < rect.bottom - border
			) {
				continue;
			}
			const o = (y * target.width + x) * 4;
			target.rgba[o] = r;
			target.rgba[o + 1] = g;
			target.rgba[o + 2] = b;
			target.rgba[o + 3] = 255;
		}
	}
}

// nearest-neighbour scale (or tile) of one source cell with source-over alpha
function blitScaled(
	target: ThemeDrawTarget,
	bounds: ThemeRect,
	image: MsstylesImage,
	sx: number,
	sy: number,
	sw: number,
	sh: number,
	dx: number,
	dy: number,
	dw: number,
	dh: number,
	tile: boolean,
): void {
	const x0 = Math.max(dx, bounds.left);
	const y0 = Math.max(dy, bounds.top);
	const x1 = Math.min(dx + dw, bounds.right);
	const y1 = Math.min(dy + dh, bounds.bottom);
	const src = image.rgba;
	const dst = target.rgba;
	for (let y = y0; y < y1; y++) {
		const ry = y - dy;
		const syy = sy + (tile ? ry % sh : Math.min(sh - 1, Math.floor((ry * sh) / dh)));
		for (let x = x0; x < x1; x++) {
			const rx = x - dx;
			const sxx = sx + (tile ? rx % sw : Math.min(sw - 1, Math.floor((rx * sw) / dw)));
			const s = (syy * image.width + sxx) * 4;
			const a = src[s + 3];
			if (a === 0) continue;
			const o = (y * target.width + x) * 4;
			if (a === 255) {
				dst[o] = src[s];
				dst[o + 1] = src[s + 1];
				dst[o + 2] = src[s + 2];
				dst[o + 3] = 255;
				continue;
			}
			const da = dst[o + 3];
			const outA = a + ((da * (255 - a) + 127) / 255);
			const k = a / outA;
			dst[o] = Math.round(src[s] * k + dst[o] * (1 - k));
			dst[o + 1] = Math.round(src[s + 1] * k + dst[o + 1] * (1 - k));
			dst[o + 2] = Math.round(src[s + 2] * k + dst[o + 2] * (1 - k));
			dst[o + 3] = Math.round(outA);
		}
	}
}
