// Clean-room, GPU-accelerated Native DOM Desktop Window Manager (DWM) and
// UxTheme Visual Style Engine for kernel-less Win32 desktop sessions.
// Replaces slow software dwm.exe + uxtheme.dll chrome compositing with the
// browser's 60 Hz GPU compositor while keeping a software RGBA fallback for
// Win32 apps calling uxtheme!DrawThemeBackground into a GdiSurface.

import type { GdiRect, GdiSurface } from './gdi';
import {
	wasmDwmDrawAeroGlossRect,
	wasmDwmDrawBevel3D,
	wasmDwmFillHorizontalGradient,
	wasmDwmFillRect,
	wasmDwmFillVerticalGradient,
	wasmDwmStrokeRect,
} from './dwmWasm';

export type DwmStyleProfile =
	| 'classic95'
	| 'classic98'
	| 'classic2k'
	| 'luna-blue'
	| 'luna-olive'
	| 'luna-silver'
	| 'aero-glass'
	| 'metro-81'
	| 'fluent-10'
	| 'mica-11';

export const DWM_STYLE_PROFILES: readonly DwmStyleProfile[] = [
	'classic95',
	'classic98',
	'classic2k',
	'luna-blue',
	'luna-olive',
	'luna-silver',
	'aero-glass',
	'metro-81',
	'fluent-10',
	'mica-11',
];

export type UxThemeClass =
	| 'BUTTON'
	| 'EDIT'
	| 'TAB'
	| 'TRACKBAR'
	| 'PROGRESS'
	| 'SCROLLBAR'
	| 'LISTVIEW'
	| 'TREEVIEW'
	| 'TOOLBAR'
	| 'HEADER'
	| 'STATUS'
	| 'WINDOW';

export const UXTHEME_CLASSES: readonly UxThemeClass[] = [
	'BUTTON',
	'EDIT',
	'TAB',
	'TRACKBAR',
	'PROGRESS',
	'SCROLLBAR',
	'LISTVIEW',
	'TREEVIEW',
	'TOOLBAR',
	'HEADER',
	'STATUS',
	'WINDOW',
];

// Win32 HRESULT codes returned by dwmapi.dll entry points
export const S_OK = 0x0000_0000;
export const E_HANDLE = 0x8007_0006;
export const E_INVALIDARG = 0x8007_0057;
export const DWM_E_COMPOSITIONDISABLED = 0x8026_3001;

// DwmSetWindowAttribute / DwmGetWindowAttribute identifiers
export const DWMWA_NCRENDERING_ENABLED = 1;
export const DWMWA_NCRENDERING_POLICY = 2;
export const DWMWA_TRANSITIONS_FORCEDISABLED = 3;
export const DWMWA_ALLOW_NCPAINT = 4;
export const DWMWA_CAPTION_BUTTON_BOUNDS = 5;
export const DWMWA_NONCLIENT_RTL_LAYOUT = 6;
export const DWMWA_FORCE_ICONIC_REPRESENTATION = 7;
export const DWMWA_FLIP3D_POLICY = 8;
export const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
export const DWMWA_HAS_ICONIC_BITMAP = 10;
export const DWMWA_DISALLOW_PEEK = 11;
export const DWMWA_EXCLUDED_FROM_PEEK = 12;
export const DWMWA_CLOAK = 13;
export const DWMWA_CLOAKED = 14;
export const DWMWA_FREEZE_REPRESENTATION = 15;
export const DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 = 19;
export const DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
export const DWMWA_WINDOW_CORNER_PREFERENCE = 33;
export const DWMWA_BORDER_COLOR = 34;
export const DWMWA_CAPTION_COLOR = 35;
export const DWMWA_TEXT_COLOR = 36;
export const DWMWA_VISIBLE_FRAME_BORDER_THICKNESS = 37;
export const DWMWA_SYSTEMBACKDROP_TYPE = 38;
export const DWMWA_MICA_EFFECT = 1029;

// DWMWA_WINDOW_CORNER_PREFERENCE values
export const DWMWCP_DEFAULT = 0;
export const DWMWCP_DONOTROUND = 1;
export const DWMWCP_ROUND = 2;
export const DWMWCP_ROUNDSMALL = 3;

export type DwmWindowCornerPreference = 0 | 1 | 2 | 3;

// DWMWA_SYSTEMBACKDROP_TYPE values
export const DWMSBT_AUTO = 0;
export const DWMSBT_NONE = 1;
export const DWMSBT_MAINWINDOW = 2;
export const DWMSBT_TRANSIENTWINDOW = 3;
export const DWMSBT_TABBEDWINDOW = 4;

export type DwmSystemBackdropType = 0 | 1 | 2 | 3 | 4;

// DWM_BLURBEHIND flags
export const DWM_BB_ENABLE = 0x0000_0001;
export const DWM_BB_BLURREGION = 0x0000_0002;
export const DWM_BB_TRANSITIONONMAXIMIZED = 0x0000_0004;

// DWM_THUMBNAIL_PROPERTIES flags
export const DWM_TNP_RECTDESTINATION = 0x0000_0001;
export const DWM_TNP_RECTSOURCE = 0x0000_0002;
export const DWM_TNP_OPACITY = 0x0000_0004;
export const DWM_TNP_VISIBLE = 0x0000_0008;
export const DWM_TNP_SOURCECLIENTAREAONLY = 0x0000_0010;

// Common UxTheme part and state IDs (vssym32.h)
export const BP_PUSHBUTTON = 1;
export const BP_RADIOBUTTON = 2;
export const BP_CHECKBOX = 3;
export const BP_GROUPBOX = 4;

export const PBS_NORMAL = 1;
export const PBS_HOT = 2;
export const PBS_PRESSED = 3;
export const PBS_DISABLED = 4;
export const PBS_DEFAULTED = 5;

export const CBS_UNCHECKEDNORMAL = 1;
export const CBS_UNCHECKEDHOT = 2;
export const CBS_UNCHECKEDPRESSED = 3;
export const CBS_UNCHECKEDDISABLED = 4;
export const CBS_CHECKEDNORMAL = 5;
export const CBS_CHECKEDHOT = 6;
export const CBS_CHECKEDPRESSED = 7;
export const CBS_CHECKEDDISABLED = 8;

export const EP_EDITTEXT = 1;
export const ETS_NORMAL = 1;
export const ETS_HOT = 2;
export const ETS_SELECTED = 3;
export const ETS_DISABLED = 4;
export const ETS_FOCUSED = 5;
export const ETS_READONLY = 6;

export const TABP_TABITEM = 1;
export const TABP_TABITEMLEFTEDGE = 2;
export const TABP_TABITEMRIGHTEDGE = 3;
export const TABP_PANE = 9;
export const TIS_NORMAL = 1;
export const TIS_HOT = 2;
export const TIS_SELECTED = 3;
export const TIS_DISABLED = 4;

export const TKP_TRACK = 1;
export const TKP_TRACKVERT = 2;
export const TKP_THUMB = 3;
export const TKP_THUMBBOTTOM = 4;

export const PP_BAR = 1;
export const PP_BARVERT = 2;
export const PP_CHUNK = 3;
export const PP_CHUNKVERT = 4;
export const PP_FILL = 5;
export const PP_TRANSPARENTBAR = 11;

export const SBP_ARROWBTN = 1;
export const SBP_THUMBBTNHORZ = 2;
export const SBP_THUMBBTNVERT = 3;
export const SBP_LOWERTRACKHORZ = 4;
export const SBP_UPPERTRACKHORZ = 5;
export const SBP_LOWERTRACKVERT = 6;
export const SBP_UPPERTRACKVERT = 7;

export const LVP_LISTITEM = 1;
export const LVP_LISTGROUP = 6;
export const LISS_NORMAL = 1;
export const LISS_HOT = 2;
export const LISS_SELECTED = 3;
export const LISS_DISABLED = 4;
export const LISS_SELECTEDNOTFOCUS = 5;

export const TVP_TREEITEM = 1;
export const TVP_GLYPH = 2;
export const TREIS_NORMAL = 1;
export const TREIS_HOT = 2;
export const TREIS_SELECTED = 3;
export const GLPS_CLOSED = 1;
export const GLPS_OPENED = 2;

export const TP_BUTTON = 1;
export const TP_DROPDOWNBUTTON = 2;
export const TP_SEPARATOR = 5;
export const TS_NORMAL = 1;
export const TS_HOT = 2;
export const TS_PRESSED = 3;
export const TS_DISABLED = 4;
export const TS_CHECKED = 5;

export const HP_HEADERITEM = 1;
export const HIS_NORMAL = 1;
export const HIS_HOT = 2;
export const HIS_PRESSED = 3;

export const SP_PANE = 1;
export const SP_GRIPPERPANE = 2;
export const SP_GRIPPER = 3;

export const WP_CAPTION = 1;
export const WP_SMALLCAPTION = 2;
export const WP_FRAMELEFT = 7;
export const WP_FRAMERIGHT = 8;
export const WP_FRAMEBOTTOM = 9;
export const WP_MINBUTTON = 15;
export const WP_MAXBUTTON = 17;
export const WP_CLOSEBUTTON = 18;

export interface DwmMargins {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export interface DwmBlurBehind {
	flags: number;
	enable: boolean;
	hRgnBlur?: number;
	transitionOnMaximized?: boolean;
}

export interface DwmThumbnailProperties {
	flags: number;
	rcDestination?: GdiRect;
	rcSource?: GdiRect;
	opacity?: number;
	visible?: boolean;
	sourceClientAreaOnly?: boolean;
}

export interface DwmThumbnailRecord {
	handle: number;
	hwndDestination: number;
	hwndSource: number;
	destination: GdiRect;
	source: GdiRect | null;
	opacity: number;
	visible: boolean;
	sourceClientAreaOnly: boolean;
	element: HTMLElement | null;
}

export interface DwmUnsignedRatio {
	uiNumerator: number;
	uiDenominator: number;
}

export interface DwmTimingInfo {
	cbSize: number;
	rateRefresh: DwmUnsignedRatio;
	qpcRefreshPeriod: bigint;
	rateCompose: DwmUnsignedRatio;
	qpcVBlank: bigint;
	cRefresh: bigint;
	cDXRefresh: number;
	qpcCompose: bigint;
	cFrame: bigint;
	cDXPresent: number;
	cRefreshFrame: bigint;
	cFrameSubmitted: bigint;
	cDXPresentSubmitted: number;
	cFrameConfirmed: bigint;
	cDXPresentConfirmed: number;
	cRefreshConfirmed: bigint;
	cDXRefreshConfirmed: number;
	cFramesLate: bigint;
	cFramesOutstanding: number;
	cFrameDisplayed: bigint;
	qpcFrameDisplayed: bigint;
	cRefreshFrameDisplayed: bigint;
	cFrameComplete: bigint;
	qpcFrameComplete: bigint;
	cFramePending: bigint;
	qpcFramePending: bigint;
	cFramesDisplayed: bigint;
	cFramesComplete: bigint;
	cFramesPending: bigint;
	cFramesAvailable: bigint;
	cFramesDropped: bigint;
	cFramesMissed: bigint;
	cRefreshNextDisplayed: bigint;
	cRefreshNextPresented: bigint;
	cRefreshesDisplayed: bigint;
	cRefreshesPresented: bigint;
	cRefreshStarted: bigint;
	cPixelsReceived: bigint;
	cPixelsDrawn: bigint;
	cBuffersEmpty: bigint;
}

export type DwmWindowAction = 'minimize' | 'maximize' | 'restore' | 'close';

export type DwmSnapZone =
	| 'left'
	| 'right'
	| 'maximize'
	| 'top-left'
	| 'top-right'
	| 'bottom-left'
	| 'bottom-right'
	| 'left-two-thirds'
	| 'right-one-third'
	| 'col-left'
	| 'col-center'
	| 'col-right';

export interface DwmRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export function detectDwmSnapZone(
	x: number,
	y: number,
	containerW: number,
	containerH: number,
): DwmSnapZone | null {
	if (containerW <= 0 || containerH <= 0) {
		return null;
	}
	const cornerThreshold = 28;
	const edgeX = 12;
	const edgeTop = 10;

	if (x <= cornerThreshold && y <= cornerThreshold) {
		return 'top-left';
	}
	if (x >= containerW - cornerThreshold && y <= cornerThreshold) {
		return 'top-right';
	}
	if (x <= cornerThreshold && y >= containerH - cornerThreshold) {
		return 'bottom-left';
	}
	if (x >= containerW - cornerThreshold && y >= containerH - cornerThreshold) {
		return 'bottom-right';
	}
	if (y <= edgeTop) {
		return 'maximize';
	}
	if (x <= edgeX) {
		return 'left';
	}
	if (x >= containerW - edgeX) {
		return 'right';
	}
	return null;
}

export function computeDwmSnapRect(
	zone: DwmSnapZone,
	containerW: number,
	containerH: number,
): DwmRect {
	const w = Math.max(0, Math.round(containerW));
	const h = Math.max(0, Math.round(containerH));
	const halfW = Math.round(w / 2);
	const halfH = Math.round(h / 2);
	const twoThirdsW = Math.round((w * 2) / 3);
	const oneThirdW = Math.round(w / 3);

	switch (zone) {
		case 'left':
			return { x: 0, y: 0, width: halfW, height: h };
		case 'right':
			return { x: halfW, y: 0, width: w - halfW, height: h };
		case 'maximize':
			return { x: 0, y: 0, width: w, height: h };
		case 'top-left':
			return { x: 0, y: 0, width: halfW, height: halfH };
		case 'top-right':
			return { x: halfW, y: 0, width: w - halfW, height: halfH };
		case 'bottom-left':
			return { x: 0, y: halfH, width: halfW, height: h - halfH };
		case 'bottom-right':
			return { x: halfW, y: halfH, width: w - halfW, height: h - halfH };
		case 'left-two-thirds':
			return { x: 0, y: 0, width: twoThirdsW, height: h };
		case 'right-one-third':
			return { x: twoThirdsW, y: 0, width: w - twoThirdsW, height: h };
		case 'col-left':
			return { x: 0, y: 0, width: oneThirdW, height: h };
		case 'col-center':
			return { x: oneThirdW, y: 0, width: oneThirdW, height: h };
		case 'col-right':
			return { x: oneThirdW * 2, y: 0, width: w - oneThirdW * 2, height: h };
	}
}

export interface DwmWindowSurface {
	hwnd: number;
	title: string;
	iconUrl: string;
	x: number;
	y: number;
	width: number;
	height: number;
	zIndex: number;
	active: boolean;
	minimized: boolean;
	maximized: boolean;
	snapZone?: DwmSnapZone | null;
	preSnapBounds?: DwmRect | null;
	glassMargins: DwmMargins;
	blurBehind: boolean;
	blurTransitionOnMaximized: boolean;
	cornerPreference: DwmWindowCornerPreference;
	darkMode: boolean;
	ncRenderingEnabled: boolean;
	cloak: boolean;
	backdropType: DwmSystemBackdropType;
	borderColor: number | null;
	captionColor: number | null;
	textColor: number | null;
	resizable: boolean;
	minimizable: boolean;
	maximizable: boolean;
	styleProfile?: DwmStyleProfile;
	clientCanvas?: HTMLCanvasElement | null;
	clientSlot?: HTMLElement | null;
	frameElement?: HTMLElement | null;
}

export interface DwmCompositorOptions {
	container?: HTMLElement | null;
	documentRef?: Document | null;
	profile?: DwmStyleProfile;
	refreshHz?: number;
	colorizationColor?: number;
	opaqueBlend?: boolean;
	onWindowAction?: (hwnd: number, action: DwmWindowAction) => void;
	onWindowMove?: (hwnd: number, x: number, y: number) => void;
	onWindowResize?: (hwnd: number, x: number, y: number, width: number, height: number) => void;
	onWindowFocus?: (hwnd: number) => void;
}

export interface UxThemePalette {
	COLOR_ACTIVECAPTION: string;
	COLOR_GRADIENTACTIVECAPTION: string;
	COLOR_INACTIVECAPTION: string;
	COLOR_GRADIENTINACTIVECAPTION: string;
	COLOR_CAPTIONTEXT: string;
	COLOR_INACTIVECAPTIONTEXT: string;
	COLOR_3DFACE: string;
	COLOR_3DHILIGHT: string;
	COLOR_3DSHADOW: string;
	COLOR_3DDKSHADOW: string;
	COLOR_3DLIGHT: string;
	COLOR_BTNTEXT: string;
	COLOR_WINDOW: string;
	COLOR_WINDOWTEXT: string;
	COLOR_WINDOWFRAME: string;
	COLOR_HIGHLIGHT: string;
	COLOR_HIGHLIGHTTEXT: string;
	COLOR_GRAYTEXT: string;
	COLOR_DESKTOP: string;
	accent: string;
	accentLight: string;
	accentDark: string;
	closeButtonBg: string;
	closeButtonHoverBg: string;
	progressTrack: string;
	progressFill: string;
	progressFillTop: string;
	buttonTop: string;
	buttonBottom: string;
	buttonHotTop: string;
	buttonHotBottom: string;
	buttonPressedTop: string;
	buttonPressedBottom: string;
	buttonBorder: string;
	buttonHotBorder: string;
}

export interface UxThemeMetrics {
	profile: DwmStyleProfile;
	displayName: string;
	compositionEnabled: boolean;
	titlebarHeight: number;
	borderWidth: number;
	captionButtonWidth: number;
	captionButtonHeight: number;
	closeButtonWidth: number;
	cornerRadius: number;
	controlCornerRadius: number;
	fontFamily: string;
	fontSizePx: number;
	fontWeight: number;
	backdropBlurPx: number;
	defaultColorizationArgb: number;
	palette: UxThemePalette;
}

const QPC_FREQUENCY = 10_000_000n;

// Map kernel-less Windows session identifiers to their authentic visual style.
export function getDefaultDwmProfileForOs(osProfile: string): DwmStyleProfile {
	switch (osProfile.toLowerCase()) {
		case 'win31':
		case 'win95':
		case 'winnt4':
			return 'classic95';
		case 'win98':
			return 'classic98';
		case 'winme':
		case 'win2k':
			return 'classic2k';
		case 'winxp':
			return 'luna-blue';
		case 'winvista':
		case 'win7':
		case 'tiny7':
			return 'aero-glass';
		case 'win8':
		case 'win81':
			return 'metro-81';
		case 'win10':
		case 'tiny10':
			return 'fluent-10';
		case 'win11':
		case 'tiny11':
			return 'mica-11';
		default:
			return 'classic95';
	}
}

export interface DwmTaskbarMetrics {
	heightPx: number;
	backdropBlurPx: number;
	alignment: 'left' | 'center';
	surface: 'classic' | 'luna' | 'aero' | 'metro81' | 'fluent10' | 'mica11';
}

export function getDwmTaskbarMetrics(osProfile: string): DwmTaskbarMetrics {
	switch (osProfile.toLowerCase()) {
		case 'win11':
		case 'tiny11':
			return { heightPx: 48, backdropBlurPx: 28, alignment: 'center', surface: 'mica11' };
		case 'win10':
		case 'tiny10':
			return { heightPx: 40, backdropBlurPx: 22, alignment: 'left', surface: 'fluent10' };
		case 'win8':
		case 'win81':
			return { heightPx: 40, backdropBlurPx: 10, alignment: 'left', surface: 'metro81' };
		case 'win7':
		case 'tiny7':
			return { heightPx: 40, backdropBlurPx: 14, alignment: 'left', surface: 'aero' };
		case 'winvista':
			return { heightPx: 30, backdropBlurPx: 14, alignment: 'left', surface: 'aero' };
		case 'winxp':
			return { heightPx: 30, backdropBlurPx: 0, alignment: 'left', surface: 'luna' };
		case 'win31':
			return { heightPx: 0, backdropBlurPx: 0, alignment: 'left', surface: 'classic' };
		default:
			return { heightPx: 28, backdropBlurPx: 0, alignment: 'left', surface: 'classic' };
	}
}

const THEME_METRICS_TABLE: Record<DwmStyleProfile, UxThemeMetrics> = {
	classic95: {
		profile: 'classic95',
		displayName: 'Windows 95 Classic',
		compositionEnabled: false,
		titlebarHeight: 18,
		borderWidth: 3,
		captionButtonWidth: 16,
		captionButtonHeight: 14,
		closeButtonWidth: 16,
		cornerRadius: 0,
		controlCornerRadius: 0,
		fontFamily: "'MS Sans Serif', 'Open Sans', Tahoma, sans-serif",
		fontSizePx: 11,
		fontWeight: 700,
		backdropBlurPx: 0,
		defaultColorizationArgb: 0xff00_0080,
		palette: {
			COLOR_ACTIVECAPTION: '#000080',
			COLOR_GRADIENTACTIVECAPTION: '#000080',
			COLOR_INACTIVECAPTION: '#808080',
			COLOR_GRADIENTINACTIVECAPTION: '#808080',
			COLOR_CAPTIONTEXT: '#FFFFFF',
			COLOR_INACTIVECAPTIONTEXT: '#C0C0C0',
			COLOR_3DFACE: '#C0C0C0',
			COLOR_3DHILIGHT: '#FFFFFF',
			COLOR_3DSHADOW: '#808080',
			COLOR_3DDKSHADOW: '#000000',
			COLOR_3DLIGHT: '#DFDFDF',
			COLOR_BTNTEXT: '#000000',
			COLOR_WINDOW: '#FFFFFF',
			COLOR_WINDOWTEXT: '#000000',
			COLOR_WINDOWFRAME: '#000000',
			COLOR_HIGHLIGHT: '#000080',
			COLOR_HIGHLIGHTTEXT: '#FFFFFF',
			COLOR_GRAYTEXT: '#808080',
			COLOR_DESKTOP: '#008080',
			accent: '#000080',
			accentLight: '#1084D0',
			accentDark: '#000055',
			closeButtonBg: '#C0C0C0',
			closeButtonHoverBg: '#C0C0C0',
			progressTrack: '#C0C0C0',
			progressFill: '#000080',
			progressFillTop: '#000080',
			buttonTop: '#C0C0C0',
			buttonBottom: '#C0C0C0',
			buttonHotTop: '#C8C8C8',
			buttonHotBottom: '#C8C8C8',
			buttonPressedTop: '#B8B8B8',
			buttonPressedBottom: '#B8B8B8',
			buttonBorder: '#000000',
			buttonHotBorder: '#000000',
		},
	},
	classic98: {
		profile: 'classic98',
		displayName: 'Windows 98 Classic',
		compositionEnabled: false,
		titlebarHeight: 19,
		borderWidth: 3,
		captionButtonWidth: 16,
		captionButtonHeight: 14,
		closeButtonWidth: 16,
		cornerRadius: 0,
		controlCornerRadius: 0,
		fontFamily: "'MS Sans Serif', 'Open Sans', Tahoma, sans-serif",
		fontSizePx: 11,
		fontWeight: 700,
		backdropBlurPx: 0,
		defaultColorizationArgb: 0xff10_84d0,
		palette: {
			COLOR_ACTIVECAPTION: '#000080',
			COLOR_GRADIENTACTIVECAPTION: '#1084D0',
			COLOR_INACTIVECAPTION: '#808080',
			COLOR_GRADIENTINACTIVECAPTION: '#B5B5B5',
			COLOR_CAPTIONTEXT: '#FFFFFF',
			COLOR_INACTIVECAPTIONTEXT: '#D4D0C8',
			COLOR_3DFACE: '#C0C0C0',
			COLOR_3DHILIGHT: '#FFFFFF',
			COLOR_3DSHADOW: '#808080',
			COLOR_3DDKSHADOW: '#000000',
			COLOR_3DLIGHT: '#DFDFDF',
			COLOR_BTNTEXT: '#000000',
			COLOR_WINDOW: '#FFFFFF',
			COLOR_WINDOWTEXT: '#000000',
			COLOR_WINDOWFRAME: '#000000',
			COLOR_HIGHLIGHT: '#000080',
			COLOR_HIGHLIGHTTEXT: '#FFFFFF',
			COLOR_GRAYTEXT: '#808080',
			COLOR_DESKTOP: '#008080',
			accent: '#1084D0',
			accentLight: '#3AA0E0',
			accentDark: '#000080',
			closeButtonBg: '#C0C0C0',
			closeButtonHoverBg: '#C0C0C0',
			progressTrack: '#C0C0C0',
			progressFill: '#000080',
			progressFillTop: '#1084D0',
			buttonTop: '#C0C0C0',
			buttonBottom: '#C0C0C0',
			buttonHotTop: '#CCCCCC',
			buttonHotBottom: '#CCCCCC',
			buttonPressedTop: '#B4B4B4',
			buttonPressedBottom: '#B4B4B4',
			buttonBorder: '#000000',
			buttonHotBorder: '#000000',
		},
	},
	classic2k: {
		profile: 'classic2k',
		displayName: 'Windows 2000 Classic',
		compositionEnabled: false,
		titlebarHeight: 20,
		borderWidth: 3,
		captionButtonWidth: 16,
		captionButtonHeight: 14,
		closeButtonWidth: 16,
		cornerRadius: 0,
		controlCornerRadius: 0,
		fontFamily: "Tahoma, 'Open Sans', 'MS Sans Serif', sans-serif",
		fontSizePx: 11,
		fontWeight: 700,
		backdropBlurPx: 0,
		defaultColorizationArgb: 0xff0a_246a,
		palette: {
			COLOR_ACTIVECAPTION: '#0A246A',
			COLOR_GRADIENTACTIVECAPTION: '#A6CAF0',
			COLOR_INACTIVECAPTION: '#808080',
			COLOR_GRADIENTINACTIVECAPTION: '#C0C0C0',
			COLOR_CAPTIONTEXT: '#FFFFFF',
			COLOR_INACTIVECAPTIONTEXT: '#D4D0C8',
			COLOR_3DFACE: '#D4D0C8',
			COLOR_3DHILIGHT: '#FFFFFF',
			COLOR_3DSHADOW: '#808080',
			COLOR_3DDKSHADOW: '#404040',
			COLOR_3DLIGHT: '#EAE6DD',
			COLOR_BTNTEXT: '#000000',
			COLOR_WINDOW: '#FFFFFF',
			COLOR_WINDOWTEXT: '#000000',
			COLOR_WINDOWFRAME: '#000000',
			COLOR_HIGHLIGHT: '#0A246A',
			COLOR_HIGHLIGHTTEXT: '#FFFFFF',
			COLOR_GRAYTEXT: '#808080',
			COLOR_DESKTOP: '#3A6EA5',
			accent: '#0A246A',
			accentLight: '#A6CAF0',
			accentDark: '#06184A',
			closeButtonBg: '#D4D0C8',
			closeButtonHoverBg: '#D4D0C8',
			progressTrack: '#D4D0C8',
			progressFill: '#0A246A',
			progressFillTop: '#1A44A0',
			buttonTop: '#D4D0C8',
			buttonBottom: '#D4D0C8',
			buttonHotTop: '#DCD8D0',
			buttonHotBottom: '#DCD8D0',
			buttonPressedTop: '#C8C4BC',
			buttonPressedBottom: '#C8C4BC',
			buttonBorder: '#404040',
			buttonHotBorder: '#000000',
		},
	},
	'luna-blue': {
		profile: 'luna-blue',
		displayName: 'Windows XP Luna Blue',
		compositionEnabled: false,
		titlebarHeight: 28,
		borderWidth: 3,
		captionButtonWidth: 21,
		captionButtonHeight: 21,
		closeButtonWidth: 21,
		cornerRadius: 8,
		controlCornerRadius: 3,
		fontFamily: "Tahoma, 'Open Sans', sans-serif",
		fontSizePx: 12,
		fontWeight: 700,
		backdropBlurPx: 0,
		defaultColorizationArgb: 0xff00_54e3,
		palette: {
			COLOR_ACTIVECAPTION: '#0054E3',
			COLOR_GRADIENTACTIVECAPTION: '#3D95FF',
			COLOR_INACTIVECAPTION: '#7A96DF',
			COLOR_GRADIENTINACTIVECAPTION: '#9DB9EB',
			COLOR_CAPTIONTEXT: '#FFFFFF',
			COLOR_INACTIVECAPTIONTEXT: '#D8E4F8',
			COLOR_3DFACE: '#ECE9D8',
			COLOR_3DHILIGHT: '#FFFFFF',
			COLOR_3DSHADOW: '#ACA899',
			COLOR_3DDKSHADOW: '#716F64',
			COLOR_3DLIGHT: '#F1EFE2',
			COLOR_BTNTEXT: '#000000',
			COLOR_WINDOW: '#FFFFFF',
			COLOR_WINDOWTEXT: '#000000',
			COLOR_WINDOWFRAME: '#003C74',
			COLOR_HIGHLIGHT: '#316AC5',
			COLOR_HIGHLIGHTTEXT: '#FFFFFF',
			COLOR_GRAYTEXT: '#ACA899',
			COLOR_DESKTOP: '#3B6EA5',
			accent: '#0054E3',
			accentLight: '#3D95FF',
			accentDark: '#003C74',
			closeButtonBg: '#E1522B',
			closeButtonHoverBg: '#F46A41',
			progressTrack: '#FFFFFF',
			progressFill: '#28B428',
			progressFillTop: '#6CE36C',
			buttonTop: '#FFFFFF',
			buttonBottom: '#D6D0C5',
			buttonHotTop: '#FFFBF0',
			buttonHotBottom: '#F5E4C3',
			buttonPressedTop: '#D4CFC2',
			buttonPressedBottom: '#EAE6DC',
			buttonBorder: '#003C74',
			buttonHotBorder: '#E59700',
		},
	},
	'luna-olive': {
		profile: 'luna-olive',
		displayName: 'Windows XP Luna Olive Green',
		compositionEnabled: false,
		titlebarHeight: 28,
		borderWidth: 3,
		captionButtonWidth: 21,
		captionButtonHeight: 21,
		closeButtonWidth: 21,
		cornerRadius: 8,
		controlCornerRadius: 3,
		fontFamily: "Tahoma, 'Open Sans', sans-serif",
		fontSizePx: 12,
		fontWeight: 700,
		backdropBlurPx: 0,
		defaultColorizationArgb: 0xff8b_a169,
		palette: {
			COLOR_ACTIVECAPTION: '#8BA169',
			COLOR_GRADIENTACTIVECAPTION: '#B7C794',
			COLOR_INACTIVECAPTION: '#C4CEA8',
			COLOR_GRADIENTINACTIVECAPTION: '#D9DFC5',
			COLOR_CAPTIONTEXT: '#FFFFFF',
			COLOR_INACTIVECAPTIONTEXT: '#F2F5E8',
			COLOR_3DFACE: '#ECE9D8',
			COLOR_3DHILIGHT: '#FFFFFF',
			COLOR_3DSHADOW: '#ACA899',
			COLOR_3DDKSHADOW: '#6B7258',
			COLOR_3DLIGHT: '#F4F2E6',
			COLOR_BTNTEXT: '#000000',
			COLOR_WINDOW: '#FFFFFF',
			COLOR_WINDOWTEXT: '#000000',
			COLOR_WINDOWFRAME: '#566440',
			COLOR_HIGHLIGHT: '#93A070',
			COLOR_HIGHLIGHTTEXT: '#FFFFFF',
			COLOR_GRAYTEXT: '#9B9A8C',
			COLOR_DESKTOP: '#5A6D44',
			accent: '#8BA169',
			accentLight: '#B7C794',
			accentDark: '#566440',
			closeButtonBg: '#D8723E',
			closeButtonHoverBg: '#EB8851',
			progressTrack: '#FFFFFF',
			progressFill: '#D48A28',
			progressFillTop: '#F7BE63',
			buttonTop: '#FFFFFC',
			buttonBottom: '#E0DEC9',
			buttonHotTop: '#FFFDF2',
			buttonHotBottom: '#F5E5B8',
			buttonPressedTop: '#D6D4BD',
			buttonPressedBottom: '#ECEAD7',
			buttonBorder: '#376206',
			buttonHotBorder: '#CF7225',
		},
	},
	'luna-silver': {
		profile: 'luna-silver',
		displayName: 'Windows XP Luna Silver',
		compositionEnabled: false,
		titlebarHeight: 28,
		borderWidth: 3,
		captionButtonWidth: 21,
		captionButtonHeight: 21,
		closeButtonWidth: 21,
		cornerRadius: 8,
		controlCornerRadius: 3,
		fontFamily: "Tahoma, 'Open Sans', sans-serif",
		fontSizePx: 12,
		fontWeight: 700,
		backdropBlurPx: 0,
		defaultColorizationArgb: 0xffa6_a8bc,
		palette: {
			COLOR_ACTIVECAPTION: '#A6A8BC',
			COLOR_GRADIENTACTIVECAPTION: '#DCDEE8',
			COLOR_INACTIVECAPTION: '#CFD1DC',
			COLOR_GRADIENTINACTIVECAPTION: '#E9EAF0',
			COLOR_CAPTIONTEXT: '#222430',
			COLOR_INACTIVECAPTIONTEXT: '#686B78',
			COLOR_3DFACE: '#E0DFE3',
			COLOR_3DHILIGHT: '#FFFFFF',
			COLOR_3DSHADOW: '#9D9DA1',
			COLOR_3DDKSHADOW: '#69696E',
			COLOR_3DLIGHT: '#ECECF0',
			COLOR_BTNTEXT: '#000000',
			COLOR_WINDOW: '#FFFFFF',
			COLOR_WINDOWTEXT: '#000000',
			COLOR_WINDOWFRAME: '#6E7080',
			COLOR_HIGHLIGHT: '#B2B4BF',
			COLOR_HIGHLIGHTTEXT: '#000000',
			COLOR_GRAYTEXT: '#8E8E94',
			COLOR_DESKTOP: '#6A7185',
			accent: '#7D8096',
			accentLight: '#D4D6E2',
			accentDark: '#595B6E',
			closeButtonBg: '#D95838',
			closeButtonHoverBg: '#ED6F4F',
			progressTrack: '#FFFFFF',
			progressFill: '#45B845',
			progressFillTop: '#8BE88B',
			buttonTop: '#FFFFFF',
			buttonBottom: '#C8CAD6',
			buttonHotTop: '#FFFBF2',
			buttonHotBottom: '#EFE2C5',
			buttonPressedTop: '#BFC1CE',
			buttonPressedBottom: '#DFE0E8',
			buttonBorder: '#585A6C',
			buttonHotBorder: '#E59700',
		},
	},
	'aero-glass': {
		profile: 'aero-glass',
		displayName: 'Windows 7 Aero Glass',
		compositionEnabled: true,
		titlebarHeight: 28,
		borderWidth: 8,
		captionButtonWidth: 29,
		captionButtonHeight: 18,
		closeButtonWidth: 47,
		cornerRadius: 6,
		controlCornerRadius: 3,
		fontFamily: "'Segoe UI', 'Open Sans', Tahoma, sans-serif",
		fontSizePx: 12,
		fontWeight: 400,
		backdropBlurPx: 14,
		defaultColorizationArgb: 0xcc74_b8fc,
		palette: {
			COLOR_ACTIVECAPTION: '#74B8FC',
			COLOR_GRADIENTACTIVECAPTION: '#B9DCFF',
			COLOR_INACTIVECAPTION: '#BDD4E8',
			COLOR_GRADIENTINACTIVECAPTION: '#DCE9F5',
			COLOR_CAPTIONTEXT: '#000000',
			COLOR_INACTIVECAPTIONTEXT: '#3A4A5A',
			COLOR_3DFACE: '#F0F0F0',
			COLOR_3DHILIGHT: '#FFFFFF',
			COLOR_3DSHADOW: '#A0A0A0',
			COLOR_3DDKSHADOW: '#696969',
			COLOR_3DLIGHT: '#E3E3E3',
			COLOR_BTNTEXT: '#000000',
			COLOR_WINDOW: '#FFFFFF',
			COLOR_WINDOWTEXT: '#000000',
			COLOR_WINDOWFRAME: '#456A8A',
			COLOR_HIGHLIGHT: '#3399FF',
			COLOR_HIGHLIGHTTEXT: '#FFFFFF',
			COLOR_GRAYTEXT: '#838383',
			COLOR_DESKTOP: '#1D5E96',
			accent: '#458FD6',
			accentLight: '#A8D8FF',
			accentDark: '#1F5B94',
			closeButtonBg: '#C73832',
			closeButtonHoverBg: '#E04343',
			progressTrack: '#E6E6E6',
			progressFill: '#06B025',
			progressFillTop: '#6AF27C',
			buttonTop: '#F2F2F2',
			buttonBottom: '#CFCFCF',
			buttonHotTop: '#EAF6FD',
			buttonHotBottom: '#A7D9F5',
			buttonPressedTop: '#C4E5F6',
			buttonPressedBottom: '#68B3DB',
			buttonBorder: '#707070',
			buttonHotBorder: '#3C7FB1',
		},
	},
	'metro-81': {
		profile: 'metro-81',
		displayName: 'Windows 8.1 Metro',
		compositionEnabled: true,
		titlebarHeight: 30,
		borderWidth: 8,
		captionButtonWidth: 28,
		captionButtonHeight: 20,
		closeButtonWidth: 45,
		cornerRadius: 0,
		controlCornerRadius: 0,
		fontFamily: "'Segoe UI', 'Open Sans', sans-serif",
		fontSizePx: 12,
		fontWeight: 400,
		backdropBlurPx: 0,
		defaultColorizationArgb: 0xff5b_a5e5,
		palette: {
			COLOR_ACTIVECAPTION: '#5BA5E5',
			COLOR_GRADIENTACTIVECAPTION: '#5BA5E5',
			COLOR_INACTIVECAPTION: '#EBEBEB',
			COLOR_GRADIENTINACTIVECAPTION: '#EBEBEB',
			COLOR_CAPTIONTEXT: '#000000',
			COLOR_INACTIVECAPTIONTEXT: '#666666',
			COLOR_3DFACE: '#F0F0F0',
			COLOR_3DHILIGHT: '#FFFFFF',
			COLOR_3DSHADOW: '#ADADAD',
			COLOR_3DDKSHADOW: '#7A7A7A',
			COLOR_3DLIGHT: '#E5E5E5',
			COLOR_BTNTEXT: '#000000',
			COLOR_WINDOW: '#FFFFFF',
			COLOR_WINDOWTEXT: '#000000',
			COLOR_WINDOWFRAME: '#5BA5E5',
			COLOR_HIGHLIGHT: '#3399FF',
			COLOR_HIGHLIGHTTEXT: '#FFFFFF',
			COLOR_GRAYTEXT: '#838383',
			COLOR_DESKTOP: '#185C9E',
			accent: '#5BA5E5',
			accentLight: '#8CC4F2',
			accentDark: '#2E78BA',
			closeButtonBg: '#C75050',
			closeButtonHoverBg: '#E04343',
			progressTrack: '#E6E6E6',
			progressFill: '#06B025',
			progressFillTop: '#06B025',
			buttonTop: '#E1E1E1',
			buttonBottom: '#E1E1E1',
			buttonHotTop: '#E5F1FB',
			buttonHotBottom: '#E5F1FB',
			buttonPressedTop: '#CCE4F7',
			buttonPressedBottom: '#CCE4F7',
			buttonBorder: '#ADADAD',
			buttonHotBorder: '#0078D7',
		},
	},
	'fluent-10': {
		profile: 'fluent-10',
		displayName: 'Windows 10 Fluent Acrylic',
		compositionEnabled: true,
		titlebarHeight: 31,
		borderWidth: 1,
		captionButtonWidth: 46,
		captionButtonHeight: 31,
		closeButtonWidth: 46,
		cornerRadius: 0,
		controlCornerRadius: 2,
		fontFamily: "'Segoe UI', 'Open Sans', sans-serif",
		fontSizePx: 12,
		fontWeight: 400,
		backdropBlurPx: 20,
		defaultColorizationArgb: 0xff00_78d7,
		palette: {
			COLOR_ACTIVECAPTION: '#FFFFFF',
			COLOR_GRADIENTACTIVECAPTION: '#FFFFFF',
			COLOR_INACTIVECAPTION: '#F5F5F5',
			COLOR_GRADIENTINACTIVECAPTION: '#F5F5F5',
			COLOR_CAPTIONTEXT: '#000000',
			COLOR_INACTIVECAPTIONTEXT: '#777777',
			COLOR_3DFACE: '#F0F0F0',
			COLOR_3DHILIGHT: '#FFFFFF',
			COLOR_3DSHADOW: '#B0B0B0',
			COLOR_3DDKSHADOW: '#767676',
			COLOR_3DLIGHT: '#E6E6E6',
			COLOR_BTNTEXT: '#000000',
			COLOR_WINDOW: '#FFFFFF',
			COLOR_WINDOWTEXT: '#000000',
			COLOR_WINDOWFRAME: '#0078D7',
			COLOR_HIGHLIGHT: '#0078D7',
			COLOR_HIGHLIGHTTEXT: '#FFFFFF',
			COLOR_GRAYTEXT: '#838383',
			COLOR_DESKTOP: '#004275',
			accent: '#0078D7',
			accentLight: '#4CA3EA',
			accentDark: '#005A9E',
			closeButtonBg: 'transparent',
			closeButtonHoverBg: '#E81123',
			progressTrack: '#E6E6E6',
			progressFill: '#0078D7',
			progressFillTop: '#0078D7',
			buttonTop: '#E1E1E1',
			buttonBottom: '#E1E1E1',
			buttonHotTop: '#E5F1FB',
			buttonHotBottom: '#E5F1FB',
			buttonPressedTop: '#CCE4F7',
			buttonPressedBottom: '#CCE4F7',
			buttonBorder: '#ADADAD',
			buttonHotBorder: '#0078D7',
		},
	},
	'mica-11': {
		profile: 'mica-11',
		displayName: 'Windows 11 Mica',
		compositionEnabled: true,
		titlebarHeight: 32,
		borderWidth: 1,
		captionButtonWidth: 46,
		captionButtonHeight: 32,
		closeButtonWidth: 46,
		cornerRadius: 8,
		controlCornerRadius: 4,
		fontFamily: "'Segoe UI Variable', 'Segoe UI', 'Open Sans', sans-serif",
		fontSizePx: 12,
		fontWeight: 400,
		backdropBlurPx: 24,
		defaultColorizationArgb: 0xff00_67c0,
		palette: {
			COLOR_ACTIVECAPTION: '#F3F3F3',
			COLOR_GRADIENTACTIVECAPTION: '#F3F3F3',
			COLOR_INACTIVECAPTION: '#F9F9F9',
			COLOR_GRADIENTINACTIVECAPTION: '#F9F9F9',
			COLOR_CAPTIONTEXT: '#1A1A1A',
			COLOR_INACTIVECAPTIONTEXT: '#707070',
			COLOR_3DFACE: '#F3F3F3',
			COLOR_3DHILIGHT: '#FFFFFF',
			COLOR_3DSHADOW: '#CCCCCC',
			COLOR_3DDKSHADOW: '#8A8A8A',
			COLOR_3DLIGHT: '#FAFAFA',
			COLOR_BTNTEXT: '#1A1A1A',
			COLOR_WINDOW: '#FFFFFF',
			COLOR_WINDOWTEXT: '#1A1A1A',
			COLOR_WINDOWFRAME: '#D6D6D6',
			COLOR_HIGHLIGHT: '#0067C0',
			COLOR_HIGHLIGHTTEXT: '#FFFFFF',
			COLOR_GRAYTEXT: '#9A9A9A',
			COLOR_DESKTOP: '#103B66',
			accent: '#0067C0',
			accentLight: '#4CC2FF',
			accentDark: '#003E92',
			closeButtonBg: 'transparent',
			closeButtonHoverBg: '#C42B1C',
			progressTrack: '#E0E0E0',
			progressFill: '#0067C0',
			progressFillTop: '#1A7FD4',
			buttonTop: '#FDFDFD',
			buttonBottom: '#F6F6F6',
			buttonHotTop: '#F9F9F9',
			buttonHotBottom: '#F1F1F1',
			buttonPressedTop: '#F0F0F0',
			buttonPressedBottom: '#EAEAEA',
			buttonBorder: '#CCCCCC',
			buttonHotBorder: '#B4B4B4',
		},
	},
};

interface RgbaColor {
	r: number;
	g: number;
	b: number;
	a: number;
}

function parseHexColor(hex: string, alpha = 255): RgbaColor {
	if (!hex || hex === 'transparent') {
		return { r: 0, g: 0, b: 0, a: 0 };
	}
	const clean = hex.startsWith('#') ? hex.slice(1) : hex;
	if (clean.length === 6) {
		return {
			r: parseInt(clean.slice(0, 2), 16) & 0xff,
			g: parseInt(clean.slice(2, 4), 16) & 0xff,
			b: parseInt(clean.slice(4, 6), 16) & 0xff,
			a: alpha,
		};
	}
	if (clean.length === 8) {
		return {
			r: parseInt(clean.slice(0, 2), 16) & 0xff,
			g: parseInt(clean.slice(2, 4), 16) & 0xff,
			b: parseInt(clean.slice(4, 6), 16) & 0xff,
			a: parseInt(clean.slice(6, 8), 16) & 0xff,
		};
	}
	return { r: 192, g: 192, b: 192, a: alpha };
}

function lerpColor(a: RgbaColor, b: RgbaColor, t: number): RgbaColor {
	const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
	return {
		r: Math.round(a.r + (b.r - a.r) * clamped),
		g: Math.round(a.g + (b.g - a.g) * clamped),
		b: Math.round(a.b + (b.b - a.b) * clamped),
		a: Math.round(a.a + (b.a - a.a) * clamped),
	};
}

function argbToCssRgba(argb: number): string {
	const a = ((argb >>> 24) & 0xff) / 255;
	const r = (argb >>> 16) & 0xff;
	const g = (argb >>> 8) & 0xff;
	const b = argb & 0xff;
	return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

function colorRefToHex(colorRef: number): string {
	const r = colorRef & 0xff;
	const g = (colorRef >>> 8) & 0xff;
	const b = (colorRef >>> 16) & 0xff;
	const toHex = (n: number): string => n.toString(16).padStart(2, '0');
	return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function blendPixel(surface: GdiSurface, x: number, y: number, color: RgbaColor): void {
	if (x < 0 || y < 0 || x >= surface.width || y >= surface.height || color.a <= 0) {
		return;
	}
	const idx = (y * surface.width + x) * 4;
	const buf = surface.rgba;
	if (color.a >= 255) {
		buf[idx] = color.r;
		buf[idx + 1] = color.g;
		buf[idx + 2] = color.b;
		buf[idx + 3] = 255;
		return;
	}
	const sa = color.a / 255;
	const inv = 1 - sa;
	buf[idx] = Math.round(color.r * sa + buf[idx] * inv);
	buf[idx + 1] = Math.round(color.g * sa + buf[idx + 1] * inv);
	buf[idx + 2] = Math.round(color.b * sa + buf[idx + 2] * inv);
	buf[idx + 3] = Math.min(255, Math.round(color.a + buf[idx + 3] * inv));
}

function fillRect(
	surface: GdiSurface,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	color: RgbaColor,
): void {
	if (wasmDwmFillRect(surface, x0, y0, x1, y1, color)) {
		return;
	}
	const left = Math.max(0, Math.floor(x0));
	const top = Math.max(0, Math.floor(y0));
	const right = Math.min(surface.width, Math.floor(x1));
	const bottom = Math.min(surface.height, Math.floor(y1));
	if (right <= left || bottom <= top || color.a <= 0) {
		return;
	}
	for (let y = top; y < bottom; y++) {
		for (let x = left; x < right; x++) {
			blendPixel(surface, x, y, color);
		}
	}
}

function fillVerticalGradient(
	surface: GdiSurface,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	topColor: RgbaColor,
	bottomColor: RgbaColor,
	cornerRadius = 0,
): void {
	if (wasmDwmFillVerticalGradient(surface, x0, y0, x1, y1, topColor, bottomColor, cornerRadius)) {
		return;
	}
	const left = Math.floor(x0);
	const top = Math.floor(y0);
	const right = Math.floor(x1);
	const bottom = Math.floor(y1);
	const height = bottom - top;
	const width = right - left;
	if (width <= 0 || height <= 0) {
		return;
	}
	const r = Math.min(cornerRadius, Math.floor(width / 2), Math.floor(height / 2));
	const denom = Math.max(1, height - 1);
	for (let y = top; y < bottom; y++) {
		if (y < 0 || y >= surface.height) {
			continue;
		}
		const c = lerpColor(topColor, bottomColor, (y - top) / denom);
		let inset = 0;
		if (r > 0) {
			const dyTop = top + r - 1 - y;
			const dyBot = y - (bottom - r);
			const dy = Math.max(dyTop, dyBot);
			if (dy > 0) {
				inset = Math.max(0, r - Math.floor(Math.sqrt(r * r - dy * dy)));
			}
		}
		const sx = Math.max(0, left + inset);
		const ex = Math.min(surface.width, right - inset);
		for (let x = sx; x < ex; x++) {
			blendPixel(surface, x, y, c);
		}
	}
}

function fillHorizontalGradient(
	surface: GdiSurface,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	leftColor: RgbaColor,
	rightColor: RgbaColor,
): void {
	if (wasmDwmFillHorizontalGradient(surface, x0, y0, x1, y1, leftColor, rightColor)) {
		return;
	}
	const left = Math.floor(x0);
	const top = Math.floor(y0);
	const right = Math.floor(x1);
	const bottom = Math.floor(y1);
	const width = right - left;
	if (width <= 0 || bottom <= top) {
		return;
	}
	const denom = Math.max(1, width - 1);
	const sy = Math.max(0, top);
	const ey = Math.min(surface.height, bottom);
	for (let x = Math.max(0, left); x < Math.min(surface.width, right); x++) {
		const c = lerpColor(leftColor, rightColor, (x - left) / denom);
		for (let y = sy; y < ey; y++) {
			blendPixel(surface, x, y, c);
		}
	}
}

function strokeRect(
	surface: GdiSurface,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	color: RgbaColor,
): void {
	if (wasmDwmStrokeRect(surface, x0, y0, x1, y1, color)) {
		return;
	}
	const left = Math.floor(x0);
	const top = Math.floor(y0);
	const right = Math.floor(x1);
	const bottom = Math.floor(y1);
	if (right <= left || bottom <= top) {
		return;
	}
	fillRect(surface, left, top, right, top + 1, color);
	fillRect(surface, left, bottom - 1, right, bottom, color);
	fillRect(surface, left, top, left + 1, bottom, color);
	fillRect(surface, right - 1, top, right, bottom, color);
}

function drawBevel3D(
	surface: GdiSurface,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	palette: UxThemePalette,
	sunken: boolean,
): void {
	const outerTL = parseHexColor(sunken ? palette.COLOR_3DSHADOW : palette.COLOR_3DHILIGHT);
	const innerTL = parseHexColor(sunken ? palette.COLOR_3DDKSHADOW : palette.COLOR_3DLIGHT);
	const outerBR = parseHexColor(sunken ? palette.COLOR_3DHILIGHT : palette.COLOR_3DDKSHADOW);
	const innerBR = parseHexColor(sunken ? palette.COLOR_3DLIGHT : palette.COLOR_3DSHADOW);

	if (wasmDwmDrawBevel3D(surface, x0, y0, x1, y1, outerTL, innerTL, outerBR, innerBR)) {
		return;
	}

	fillRect(surface, x0, y0, x1 - 1, y0 + 1, outerTL);
	fillRect(surface, x0, y0, x0 + 1, y1 - 1, outerTL);
	fillRect(surface, x0, y1 - 1, x1, y1, outerBR);
	fillRect(surface, x1 - 1, y0, x1, y1, outerBR);

	if (x1 - x0 > 3 && y1 - y0 > 3) {
		fillRect(surface, x0 + 1, y0 + 1, x1 - 2, y0 + 2, innerTL);
		fillRect(surface, x0 + 1, y0 + 1, x0 + 2, y1 - 2, innerTL);
		fillRect(surface, x0 + 1, y1 - 2, x1 - 1, y1 - 1, innerBR);
		fillRect(surface, x1 - 2, y0 + 1, x1 - 1, y1 - 1, innerBR);
	}
}

function drawAeroGlossRect(
	surface: GdiSurface,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	topColor: RgbaColor,
	bottomColor: RgbaColor,
	borderColor: RgbaColor,
	cornerRadius: number,
): void {
	if (
		wasmDwmDrawAeroGlossRect(
			surface,
			x0,
			y0,
			x1,
			y1,
			topColor,
			bottomColor,
			borderColor,
			cornerRadius,
		)
	) {
		return;
	}
	const midY = Math.floor((y0 + y1) / 2);
	const upperShine = lerpColor(topColor, { r: 255, g: 255, b: 255, a: 255 }, 0.35);
	const lowerBase = lerpColor(bottomColor, { r: 255, g: 255, b: 255, a: 255 }, 0.12);
	fillVerticalGradient(surface, x0 + 1, y0 + 1, x1 - 1, midY, upperShine, topColor, cornerRadius);
	fillVerticalGradient(surface, x0 + 1, midY, x1 - 1, y1 - 1, bottomColor, lowerBase, 0);
	strokeRect(surface, x0, y0, x1, y1, borderColor);
	// Subtle inner top specular line
	fillRect(surface, x0 + 2, y0 + 1, x1 - 2, y0 + 2, { r: 255, g: 255, b: 255, a: 165 });
}

function isClassicProfile(profile: DwmStyleProfile): boolean {
	return profile === 'classic95' || profile === 'classic98' || profile === 'classic2k';
}

function isLunaProfile(profile: DwmStyleProfile): boolean {
	return profile === 'luna-blue' || profile === 'luna-olive' || profile === 'luna-silver';
}

export class UxThemeRenderer {
	private defaultProfile: DwmStyleProfile;

	constructor(profile: DwmStyleProfile = 'aero-glass') {
		this.defaultProfile = profile;
	}

	public setProfile(profile: DwmStyleProfile): void {
		this.defaultProfile = profile;
	}

	public getProfile(): DwmStyleProfile {
		return this.defaultProfile;
	}

	public static getThemeMetrics(profile: DwmStyleProfile): UxThemeMetrics {
		const metrics = THEME_METRICS_TABLE[profile];
		return {
			...metrics,
			palette: { ...metrics.palette },
		};
	}

	public getThemeMetrics(profile?: DwmStyleProfile): UxThemeMetrics {
		return UxThemeRenderer.getThemeMetrics(profile ?? this.defaultProfile);
	}

	public static drawThemeBackgroundToRgba(
		surface: GdiSurface,
		themeClass: UxThemeClass | string,
		partId: number,
		stateId: number,
		rect: GdiRect,
		profile: DwmStyleProfile,
	): boolean {
		const left = Math.floor(rect.left);
		const top = Math.floor(rect.top);
		const right = Math.floor(rect.right);
		const bottom = Math.floor(rect.bottom);
		if (right <= left || bottom <= top || surface.width <= 0 || surface.height <= 0) {
			return false;
		}

		const metrics = THEME_METRICS_TABLE[profile];
		const palette = metrics.palette;
		const cls = themeClass.toUpperCase() as UxThemeClass;

		switch (cls) {
			case 'BUTTON':
				this.drawButton(surface, left, top, right, bottom, partId, stateId, metrics);
				break;
			case 'EDIT':
				this.drawEdit(surface, left, top, right, bottom, stateId, metrics);
				break;
			case 'TAB':
				this.drawTab(surface, left, top, right, bottom, partId, stateId, metrics);
				break;
			case 'TRACKBAR':
				this.drawTrackbar(surface, left, top, right, bottom, partId, stateId, metrics);
				break;
			case 'PROGRESS':
				this.drawProgress(surface, left, top, right, bottom, partId, stateId, metrics);
				break;
			case 'SCROLLBAR':
				this.drawScrollbar(surface, left, top, right, bottom, partId, stateId, metrics);
				break;
			case 'LISTVIEW':
				this.drawListOrTreeItem(surface, left, top, right, bottom, stateId, metrics, false);
				break;
			case 'TREEVIEW':
				this.drawTreeView(surface, left, top, right, bottom, partId, stateId, metrics);
				break;
			case 'TOOLBAR':
				this.drawToolbar(surface, left, top, right, bottom, partId, stateId, metrics);
				break;
			case 'HEADER':
				this.drawHeader(surface, left, top, right, bottom, stateId, metrics);
				break;
			case 'STATUS':
				this.drawStatus(surface, left, top, right, bottom, partId, metrics);
				break;
			case 'WINDOW':
				this.drawWindowPart(surface, left, top, right, bottom, partId, stateId, metrics);
				break;
			default:
				fillRect(surface, left, top, right, bottom, parseHexColor(palette.COLOR_3DFACE));
				strokeRect(surface, left, top, right, bottom, parseHexColor(palette.COLOR_3DSHADOW));
				break;
		}

		surface.dirty = true;
		return true;
	}

	public drawThemeBackgroundToRgba(
		surface: GdiSurface,
		themeClass: UxThemeClass | string,
		partId: number,
		stateId: number,
		rect: GdiRect,
		profile?: DwmStyleProfile,
	): boolean {
		return UxThemeRenderer.drawThemeBackgroundToRgba(
			surface,
			themeClass,
			partId,
			stateId,
			rect,
			profile ?? this.defaultProfile,
		);
	}

	private static drawButton(
		surface: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		partId: number,
		stateId: number,
		metrics: UxThemeMetrics,
	): void {
		const p = metrics.palette;
		if (partId === BP_CHECKBOX || partId === BP_RADIOBUTTON) {
			const boxBg = parseHexColor(p.COLOR_WINDOW);
			const border = parseHexColor(p.buttonBorder);
			fillRect(surface, x0, y0, x1, y1, boxBg);
			if (isClassicProfile(metrics.profile)) {
				drawBevel3D(surface, x0, y0, x1, y1, p, true);
			} else {
				strokeRect(surface, x0, y0, x1, y1, border);
			}
			const isChecked = stateId >= CBS_CHECKEDNORMAL && stateId <= CBS_CHECKEDDISABLED;
			if (isChecked) {
				const markColor = parseHexColor(isClassicProfile(metrics.profile) ? p.COLOR_BTNTEXT : p.accent);
				const cx = Math.floor((x0 + x1) / 2);
				const cy = Math.floor((y0 + y1) / 2);
				if (partId === BP_RADIOBUTTON) {
					fillRect(surface, cx - 2, cy - 2, cx + 3, cy + 3, markColor);
				} else {
					for (let i = -2; i <= 3; i++) {
						const px = cx + i;
						const py = i <= 0 ? cy + i + 2 : cy - i + 2;
						fillRect(surface, px, py - 1, px + 1, py + 1, markColor);
					}
				}
			}
			return;
		}

		if (partId === BP_GROUPBOX) {
			strokeRect(surface, x0, y0 + 4, x1, y1, parseHexColor(p.COLOR_3DSHADOW));
			return;
		}

		const isPressed = stateId === PBS_PRESSED;
		const isHot = stateId === PBS_HOT;
		const isDisabled = stateId === PBS_DISABLED;
		const isDefaulted = stateId === PBS_DEFAULTED;

		if (isClassicProfile(metrics.profile)) {
			const face = parseHexColor(isPressed ? p.buttonPressedTop : isHot ? p.buttonHotTop : p.COLOR_3DFACE);
			fillRect(surface, x0, y0, x1, y1, face);
			drawBevel3D(surface, x0, y0, x1, y1, p, isPressed);
			if (isDefaulted) {
				strokeRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_WINDOWFRAME));
			}
			return;
		}

		const topHex = isPressed ? p.buttonPressedTop : isHot ? p.buttonHotTop : p.buttonTop;
		const botHex = isPressed ? p.buttonPressedBottom : isHot ? p.buttonHotBottom : p.buttonBottom;
		const borderHex = isHot || isDefaulted ? p.buttonHotBorder : p.buttonBorder;
		const topColor = parseHexColor(isDisabled ? p.COLOR_3DFACE : topHex);
		const botColor = parseHexColor(isDisabled ? p.COLOR_3DLIGHT : botHex);
		const borderColor = parseHexColor(isDisabled ? p.COLOR_3DSHADOW : borderHex);

		if (metrics.profile === 'aero-glass') {
			drawAeroGlossRect(
				surface,
				x0,
				y0,
				x1,
				y1,
				topColor,
				botColor,
				borderColor,
				metrics.controlCornerRadius,
			);
			return;
		}

		if (isLunaProfile(metrics.profile)) {
			fillVerticalGradient(surface, x0 + 1, y0 + 1, x1 - 1, y1 - 1, topColor, botColor, metrics.controlCornerRadius);
			strokeRect(surface, x0, y0, x1, y1, borderColor);
			if (isHot || isDefaulted) {
				const glowColor = parseHexColor(isHot ? '#F9B119' : p.accentLight, 180);
				strokeRect(surface, x0 + 1, y0 + 1, x1 - 1, y1 - 1, glowColor);
			}
			return;
		}

		// Metro 8.1, Fluent 10, Mica 11
		fillVerticalGradient(surface, x0 + 1, y0 + 1, x1 - 1, y1 - 1, topColor, botColor, metrics.controlCornerRadius);
		strokeRect(surface, x0, y0, x1, y1, borderColor);
		if (metrics.profile === 'mica-11' && !isPressed) {
			// Win11 subtle bottom elevation border
			fillRect(surface, x0 + 2, y1 - 1, x1 - 2, y1, parseHexColor(p.COLOR_3DDKSHADOW, 180));
		}
		if (isDefaulted) {
			strokeRect(surface, x0 + 1, y0 + 1, x1 - 1, y1 - 1, parseHexColor(p.accent));
		}
	}

	private static drawEdit(
		surface: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		stateId: number,
		metrics: UxThemeMetrics,
	): void {
		const p = metrics.palette;
		const bg = parseHexColor(stateId === ETS_DISABLED || stateId === ETS_READONLY ? p.COLOR_3DFACE : p.COLOR_WINDOW);
		fillRect(surface, x0, y0, x1, y1, bg);
		if (isClassicProfile(metrics.profile)) {
			drawBevel3D(surface, x0, y0, x1, y1, p, true);
			return;
		}
		const border = parseHexColor(stateId === ETS_FOCUSED || stateId === ETS_HOT ? p.accent : p.buttonBorder);
		strokeRect(surface, x0, y0, x1, y1, border);
		if (metrics.profile === 'mica-11' && stateId === ETS_FOCUSED) {
			fillRect(surface, x0 + 1, y1 - 2, x1 - 1, y1, parseHexColor(p.accent));
		}
	}

	private static drawTab(
		surface: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		partId: number,
		stateId: number,
		metrics: UxThemeMetrics,
	): void {
		const p = metrics.palette;
		if (partId === TABP_PANE) {
			fillRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_3DFACE));
			if (isClassicProfile(metrics.profile)) {
				drawBevel3D(surface, x0, y0, x1, y1, p, false);
			} else {
				strokeRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_3DSHADOW));
			}
			return;
		}

		const isSelected = stateId === TIS_SELECTED;
		const isHot = stateId === TIS_HOT;
		if (isClassicProfile(metrics.profile)) {
			fillRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_3DFACE));
			drawBevel3D(surface, x0, y0, x1, y1, p, false);
			return;
		}

		const topC = parseHexColor(isSelected ? p.COLOR_WINDOW : isHot ? p.buttonHotTop : p.buttonTop);
		const botC = parseHexColor(isSelected ? p.COLOR_3DLIGHT : isHot ? p.buttonHotBottom : p.buttonBottom);
		fillVerticalGradient(surface, x0 + 1, y0 + 1, x1 - 1, y1, topC, botC, metrics.controlCornerRadius);
		strokeRect(surface, x0, y0, x1, y1, parseHexColor(isSelected ? p.accent : p.COLOR_3DSHADOW));
		if (isSelected && (isLunaProfile(metrics.profile) || metrics.profile === 'mica-11')) {
			fillRect(surface, x0 + 1, y0 + 1, x1 - 1, y0 + 3, parseHexColor(p.accent));
		}
	}

	private static drawTrackbar(
		surface: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		partId: number,
		stateId: number,
		metrics: UxThemeMetrics,
	): void {
		const p = metrics.palette;
		if (partId === TKP_TRACK || partId === TKP_TRACKVERT) {
			const cy = Math.floor((y0 + y1) / 2);
			const trackTop = Math.max(y0, cy - 2);
			const trackBot = Math.min(y1, cy + 2);
			fillRect(surface, x0, trackTop, x1, trackBot, parseHexColor(p.COLOR_3DSHADOW));
			if (isClassicProfile(metrics.profile)) {
				drawBevel3D(surface, x0, trackTop, x1, trackBot, p, true);
			}
			return;
		}
		// Thumb
		const isHot = stateId === 2;
		const isPressed = stateId === 3;
		const thumbColor = parseHexColor(
			isPressed ? p.accentDark : isHot ? p.accentLight : isClassicProfile(metrics.profile) ? p.COLOR_3DFACE : p.accent,
		);
		fillRect(surface, x0 + 1, y0 + 1, x1 - 1, y1 - 1, thumbColor);
		if (isClassicProfile(metrics.profile)) {
			drawBevel3D(surface, x0, y0, x1, y1, p, false);
		} else {
			strokeRect(surface, x0, y0, x1, y1, parseHexColor(p.buttonBorder));
		}
	}

	private static drawProgress(
		surface: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		partId: number,
		_stateId: number,
		metrics: UxThemeMetrics,
	): void {
		const p = metrics.palette;
		if (partId === PP_BAR || partId === PP_BARVERT || partId === PP_TRANSPARENTBAR) {
			fillRect(surface, x0, y0, x1, y1, parseHexColor(p.progressTrack));
			if (isClassicProfile(metrics.profile)) {
				drawBevel3D(surface, x0, y0, x1, y1, p, true);
			} else {
				strokeRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_3DSHADOW));
			}
			return;
		}

		// PP_CHUNK / PP_FILL
		const fillMain = parseHexColor(p.progressFill);
		const fillTop = parseHexColor(p.progressFillTop);

		if (isClassicProfile(metrics.profile)) {
			// Classic segmented navy blocks
			const segW = 8;
			const gap = 2;
			for (let sx = x0; sx < x1; sx += segW + gap) {
				const ex = Math.min(x1, sx + segW);
				fillRect(surface, sx, y0, ex, y1, fillMain);
			}
			return;
		}

		if (isLunaProfile(metrics.profile)) {
			// Luna segmented glossy green (or olive amber) pill blocks
			const segW = 8;
			const gap = 2;
			for (let sx = x0; sx < x1; sx += segW + gap) {
				const ex = Math.min(x1, sx + segW);
				fillVerticalGradient(surface, sx, y0, ex, y1, fillTop, fillMain, 1);
			}
			return;
		}

		if (metrics.profile === 'aero-glass') {
			drawAeroGlossRect(
				surface,
				x0,
				y0,
				x1,
				y1,
				fillTop,
				fillMain,
				parseHexColor('#058A1D'),
				1,
			);
			return;
		}

		// Metro, Fluent, Mica continuous modern bar
		fillVerticalGradient(surface, x0, y0, x1, y1, fillTop, fillMain, metrics.controlCornerRadius);
	}

	private static drawScrollbar(
		surface: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		partId: number,
		stateId: number,
		metrics: UxThemeMetrics,
	): void {
		const p = metrics.palette;
		const isTrack =
			partId === SBP_LOWERTRACKHORZ ||
			partId === SBP_UPPERTRACKHORZ ||
			partId === SBP_LOWERTRACKVERT ||
			partId === SBP_UPPERTRACKVERT;
		if (isTrack) {
			fillRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_3DLIGHT));
			return;
		}

		const isHot = stateId === 2;
		const isPressed = stateId === 3;
		if (isClassicProfile(metrics.profile)) {
			fillRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_3DFACE));
			drawBevel3D(surface, x0, y0, x1, y1, p, isPressed);
			return;
		}
		const topC = parseHexColor(isPressed ? p.accent : isHot ? p.buttonHotTop : p.buttonTop);
		const botC = parseHexColor(isPressed ? p.accentDark : isHot ? p.buttonHotBottom : p.buttonBottom);
		fillVerticalGradient(surface, x0 + 1, y0 + 1, x1 - 1, y1 - 1, topC, botC, metrics.controlCornerRadius);
		strokeRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_3DSHADOW));
	}

	private static drawListOrTreeItem(
		surface: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		stateId: number,
		metrics: UxThemeMetrics,
		isTree: boolean,
	): void {
		const p = metrics.palette;
		const isSelected = stateId === LISS_SELECTED || stateId === TREIS_SELECTED;
		const isHot = stateId === LISS_HOT || stateId === TREIS_HOT;
		if (isSelected) {
			if (metrics.profile === 'aero-glass') {
				drawAeroGlossRect(
					surface,
					x0,
					y0,
					x1,
					y1,
					parseHexColor('#DCEBFC'),
					parseHexColor('#C1DBFC'),
					parseHexColor('#7DA2CE'),
					2,
				);
			} else {
				fillRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_HIGHLIGHT));
			}
			return;
		}
		if (isHot) {
			const tint = isTree ? p.buttonHotTop : p.accentLight;
			fillRect(surface, x0, y0, x1, y1, parseHexColor(tint, 96));
			strokeRect(surface, x0, y0, x1, y1, parseHexColor(p.accent, 140));
			return;
		}
		fillRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_WINDOW));
	}

	private static drawTreeView(
		surface: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		partId: number,
		stateId: number,
		metrics: UxThemeMetrics,
	): void {
		const p = metrics.palette;
		if (partId === TVP_GLYPH) {
			const cx = Math.floor((x0 + x1) / 2);
			const cy = Math.floor((y0 + y1) / 2);
			const fg = parseHexColor(p.COLOR_WINDOWTEXT);
			if (isClassicProfile(metrics.profile) || isLunaProfile(metrics.profile)) {
				fillRect(surface, cx - 4, cy - 4, cx + 5, cy + 5, parseHexColor(p.COLOR_WINDOW));
				strokeRect(surface, cx - 4, cy - 4, cx + 5, cy + 5, parseHexColor(p.COLOR_3DSHADOW));
				fillRect(surface, cx - 2, cy, cx + 3, cy + 1, fg);
				if (stateId !== GLPS_OPENED) {
					fillRect(surface, cx, cy - 2, cx + 1, cy + 3, fg);
				}
			} else {
				// Aero / Fluent / Mica chevron glyph
				if (stateId === GLPS_OPENED) {
					fillRect(surface, cx - 2, cy - 1, cx + 3, cy, fg);
					fillRect(surface, cx - 1, cy, cx + 2, cy + 1, fg);
					fillRect(surface, cx, cy + 1, cx + 1, cy + 2, fg);
				} else {
					fillRect(surface, cx - 1, cy - 2, cx, cy + 3, fg);
					fillRect(surface, cx, cy - 1, cx + 1, cy + 2, fg);
					fillRect(surface, cx + 1, cy, cx + 2, cy + 1, fg);
				}
			}
			return;
		}
		this.drawListOrTreeItem(surface, x0, y0, x1, y1, stateId, metrics, true);
	}

	private static drawToolbar(
		surface: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		partId: number,
		stateId: number,
		metrics: UxThemeMetrics,
	): void {
		const p = metrics.palette;
		if (partId === TP_SEPARATOR) {
			const cx = Math.floor((x0 + x1) / 2);
			fillRect(surface, cx, y0 + 2, cx + 1, y1 - 2, parseHexColor(p.COLOR_3DSHADOW));
			fillRect(surface, cx + 1, y0 + 2, cx + 2, y1 - 2, parseHexColor(p.COLOR_3DHILIGHT));
			return;
		}
		if (stateId === TS_HOT || stateId === TS_PRESSED || stateId === TS_CHECKED) {
			const mapped = stateId === TS_PRESSED || stateId === TS_CHECKED ? PBS_PRESSED : PBS_HOT;
			this.drawButton(surface, x0, y0, x1, y1, BP_PUSHBUTTON, mapped, metrics);
			return;
		}
		fillRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_3DFACE));
	}

	private static drawHeader(
		surface: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		stateId: number,
		metrics: UxThemeMetrics,
	): void {
		const p = metrics.palette;
		if (isClassicProfile(metrics.profile)) {
			fillRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_3DFACE));
			drawBevel3D(surface, x0, y0, x1, y1, p, stateId === HIS_PRESSED);
			return;
		}
		const topC = parseHexColor(stateId === HIS_HOT ? p.buttonHotTop : p.buttonTop);
		const botC = parseHexColor(stateId === HIS_HOT ? p.buttonHotBottom : p.buttonBottom);
		fillVerticalGradient(surface, x0, y0, x1, y1, topC, botC, 0);
		fillRect(surface, x0, y1 - 1, x1, y1, parseHexColor(p.COLOR_3DSHADOW));
		fillRect(surface, x1 - 1, y0 + 2, x1, y1 - 2, parseHexColor(p.COLOR_3DSHADOW));
	}

	private static drawStatus(
		surface: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		partId: number,
		metrics: UxThemeMetrics,
	): void {
		const p = metrics.palette;
		fillRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_3DFACE));
		if (partId === SP_GRIPPER || partId === SP_GRIPPERPANE) {
			const dotDark = parseHexColor(p.COLOR_3DSHADOW);
			const dotLight = parseHexColor(p.COLOR_3DHILIGHT);
			for (let row = 0; row < 3; row++) {
				for (let col = 0; col <= row; col++) {
					const gx = x1 - 4 - col * 4;
					const gy = y1 - 4 - (2 - row) * 4;
					fillRect(surface, gx, gy, gx + 2, gy + 2, dotDark);
					fillRect(surface, gx + 1, gy + 1, gx + 2, gy + 2, dotLight);
				}
			}
			return;
		}
		strokeRect(surface, x0, y0, x1, y1, parseHexColor(p.COLOR_3DSHADOW));
	}

	private static drawWindowPart(
		surface: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		partId: number,
		stateId: number,
		metrics: UxThemeMetrics,
	): void {
		const p = metrics.palette;
		const active = stateId !== 2;
		if (partId === WP_CAPTION || partId === WP_SMALLCAPTION) {
			const c1 = parseHexColor(active ? p.COLOR_ACTIVECAPTION : p.COLOR_INACTIVECAPTION);
			const c2 = parseHexColor(active ? p.COLOR_GRADIENTACTIVECAPTION : p.COLOR_GRADIENTINACTIVECAPTION);
			if (metrics.profile === 'classic98' || metrics.profile === 'classic2k') {
				fillHorizontalGradient(surface, x0, y0, x1, y1, c1, c2);
			} else if (metrics.profile === 'aero-glass') {
				drawAeroGlossRect(surface, x0, y0, x1, y1, c2, c1, parseHexColor(p.COLOR_WINDOWFRAME), 4);
			} else {
				fillVerticalGradient(surface, x0, y0, x1, y1, c2, c1, isLunaProfile(metrics.profile) ? 4 : 0);
			}
			return;
		}

		if (partId === WP_CLOSEBUTTON) {
			const bg = parseHexColor(stateId === 2 ? p.closeButtonHoverBg : p.closeButtonBg);
			fillRect(surface, x0, y0, x1, y1, bg.a > 0 ? bg : parseHexColor(p.COLOR_3DFACE));
			if (isClassicProfile(metrics.profile)) {
				drawBevel3D(surface, x0, y0, x1, y1, p, stateId === 3);
			}
			return;
		}

		if (partId === WP_MINBUTTON || partId === WP_MAXBUTTON) {
			this.drawButton(surface, x0, y0, x1, y1, BP_PUSHBUTTON, stateId, metrics);
			return;
		}

		// Frame borders
		fillRect(surface, x0, y0, x1, y1, parseHexColor(active ? p.COLOR_ACTIVECAPTION : p.COLOR_INACTIVECAPTION));
	}
}

export class DwmCompositor {
	private container: HTMLElement | null;
	private documentRef: Document | null;
	private profile: DwmStyleProfile;
	private refreshHz: number;
	private colorizationColor: number;
	private opaqueBlend: boolean;
	private windows = new Map<number, DwmWindowSurface>();
	private thumbnails = new Map<number, DwmThumbnailRecord>();
	private nextThumbnailHandle = 0x5000_0001;
	private nextZIndex = 10;
	private activeHwnd: number | null = null;
	private dragOutlineEl: HTMLDivElement | null = null;

	// 60 Hz QPC timing state
	private startTimeMs: number;
	private frameCount = 0n;
	private refreshCount = 0n;
	private lastFrameMs: number;
	private rafId: number | null = null;
	private flushWaiters: Array<() => void> = [];

	private onWindowAction?: (hwnd: number, action: DwmWindowAction) => void;
	private onWindowMove?: (hwnd: number, x: number, y: number) => void;
	private onWindowResize?: (hwnd: number, x: number, y: number, width: number, height: number) => void;
	private onWindowFocus?: (hwnd: number) => void;

	private snapPreviewEl: HTMLElement | null = null;
	private snapLayoutsEl: HTMLElement | null = null;
	private snapLayoutsHwnd: number | null = null;
	private snapLayoutsHoverTimer: ReturnType<typeof setTimeout> | null = null;
	private snapLayoutsHideTimer: ReturnType<typeof setTimeout> | null = null;
	private activePointerHwnd: number | null = null;
	private activePointerCleanup: (() => void) | null = null;

	public readonly uxTheme: UxThemeRenderer;

	constructor(options: DwmCompositorOptions = {}) {
		this.container = options.container ?? null;
		this.documentRef =
			options.documentRef ?? (typeof document !== 'undefined' ? document : null);
		this.profile = options.profile ?? 'aero-glass';
		// A compositor built straight into Aero never went through setProfile, so its caption
		// sprites were only fetched when the CSS first asked for each state.
		if (this.profile === 'aero-glass') DwmCompositor.preloadAeroSprites();
		this.refreshHz = Math.max(24, Math.min(240, Math.round(options.refreshHz ?? 60)));
		const metrics = UxThemeRenderer.getThemeMetrics(this.profile);
		this.colorizationColor = options.colorizationColor ?? metrics.defaultColorizationArgb;
		this.opaqueBlend = options.opaqueBlend ?? !metrics.compositionEnabled;
		this.onWindowAction = options.onWindowAction;
		this.onWindowMove = options.onWindowMove;
		this.onWindowResize = options.onWindowResize;
		this.onWindowFocus = options.onWindowFocus;
		this.uxTheme = new UxThemeRenderer(this.profile);

		const now = this.nowMs();
		this.startTimeMs = now;
		this.lastFrameMs = now;
	}

	private nowMs(): number {
		if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
			return performance.now();
		}
		return Date.now();
	}

	public setContainer(container: HTMLElement | null): void {
		if (this.container !== container) {
			this.hideSnapPreview();
			this.hideSnapLayouts();
			if (this.snapPreviewEl && this.snapPreviewEl.parentNode) {
				this.snapPreviewEl.parentNode.removeChild(this.snapPreviewEl);
			}
			this.snapPreviewEl = null;
			if (this.snapLayoutsEl && this.snapLayoutsEl.parentNode) {
				this.snapLayoutsEl.parentNode.removeChild(this.snapLayoutsEl);
			}
			this.snapLayoutsEl = null;
		}
		this.container = container;
		if (container && !this.documentRef && container.ownerDocument) {
			this.documentRef = container.ownerDocument;
		}
	}

	public getProfile(): DwmStyleProfile {
		return this.profile;
	}

	private static aeroSpritesPreloaded = false;

	private static preloadAeroSprites(): void {
		if (DwmCompositor.aeroSpritesPreloaded || typeof Image === 'undefined') return;
		DwmCompositor.aeroSpritesPreloaded = true;
		const base = '/icons/windows-real/win7-aero';
		const files = [
			'aero-reflection.png',
			'start-orb-normal.png',
			'start-orb-hover.png',
			'start-orb-pressed.png',
			'caption-min-normal.png',
			'caption-min-hover.png',
			'caption-min-pressed.png',
			'caption-min-inactive.png',
			'caption-max-normal.png',
			'caption-max-hover.png',
			'caption-max-pressed.png',
			'caption-max-inactive.png',
			'caption-restore-normal.png',
			'caption-restore-hover.png',
			'caption-restore-pressed.png',
			'caption-restore-inactive.png',
			'caption-close-normal.png',
			'caption-close-hover.png',
			'caption-close-pressed.png',
			'caption-close-inactive.png',
		];
		// Held and decoded so the hover and pressed states paint on the first hover; an unreferenced
		// Image can be collected before the CSS state switch asks for the same URL, which left the
		// caption button blank for a frame or two.
		for (const file of files) {
			const img = new Image();
			img.decoding = 'async';
			img.src = `${base}/${file}`;
			DwmCompositor.aeroSpriteImages.push(img);
			void img.decode().catch(() => undefined);
		}
	}

	private static readonly aeroSpriteImages: HTMLImageElement[] = [];

	public setProfile(profile: DwmStyleProfile): void {
		this.profile = profile;
		if (profile === 'aero-glass') {
			DwmCompositor.preloadAeroSprites();
		}
		this.uxTheme.setProfile(profile);
		const metrics = UxThemeRenderer.getThemeMetrics(profile);
		this.colorizationColor = metrics.defaultColorizationArgb;
		this.opaqueBlend = !metrics.compositionEnabled;
		for (const surface of this.windows.values()) {
			if (surface.frameElement) {
				this.renderWindowFrame(surface, surface.styleProfile ?? profile);
			}
		}
	}

	public createWindow(
		init: Partial<DwmWindowSurface> & { hwnd: number },
	): DwmWindowSurface {
		const zIndex = init.zIndex ?? this.nextZIndex++;
		if (zIndex >= this.nextZIndex) {
			this.nextZIndex = zIndex + 1;
		}
		const surface: DwmWindowSurface = {
			hwnd: init.hwnd,
			title: init.title ?? 'Window',
			iconUrl: init.iconUrl ?? '',
			x: init.x ?? 64,
			y: init.y ?? 48,
			width: Math.max(120, init.width ?? 640),
			height: Math.max(80, init.height ?? 420),
			zIndex,
			active: init.active ?? true,
			minimized: init.minimized ?? false,
			maximized: init.maximized ?? false,
			snapZone: init.snapZone ?? null,
			preSnapBounds: init.preSnapBounds ? { ...init.preSnapBounds } : null,
			glassMargins: init.glassMargins
				? { ...init.glassMargins }
				: { left: 0, right: 0, top: 0, bottom: 0 },
			blurBehind: init.blurBehind ?? false,
			blurTransitionOnMaximized: init.blurTransitionOnMaximized ?? false,
			cornerPreference: init.cornerPreference ?? DWMWCP_DEFAULT,
			darkMode: init.darkMode ?? false,
			ncRenderingEnabled: init.ncRenderingEnabled ?? true,
			cloak: init.cloak ?? false,
			backdropType: init.backdropType ?? DWMSBT_AUTO,
			borderColor: init.borderColor ?? null,
			captionColor: init.captionColor ?? null,
			textColor: init.textColor ?? null,
			resizable: init.resizable ?? true,
			minimizable: init.minimizable ?? true,
			maximizable: init.maximizable ?? true,
			styleProfile: init.styleProfile,
			clientCanvas: init.clientCanvas ?? null,
			clientSlot: init.clientSlot ?? null,
			frameElement: init.frameElement ?? null,
		};

		if (surface.active) {
			if (this.activeHwnd !== null && this.activeHwnd !== surface.hwnd) {
				const prev = this.windows.get(this.activeHwnd);
				if (prev) {
					prev.active = false;
					if (prev.frameElement) {
						prev.frameElement.dataset.active = 'false';
					}
				}
			}
			this.activeHwnd = surface.hwnd;
		}

		this.windows.set(surface.hwnd, surface);
		if (this.container) {
			this.renderWindowFrame(surface, surface.styleProfile ?? this.profile);
		}
		return surface;
	}

	public getWindow(hwnd: number): DwmWindowSurface | undefined {
		return this.windows.get(hwnd);
	}

	public listWindows(): DwmWindowSurface[] {
		return Array.from(this.windows.values()).sort((a, b) => a.zIndex - b.zIndex);
	}

	public updateWindow(
		hwnd: number,
		patch: Partial<DwmWindowSurface>,
	): DwmWindowSurface | undefined {
		const surface = this.windows.get(hwnd);
		if (!surface) {
			return undefined;
		}
		Object.assign(surface, patch);
		if (patch.active === true) {
			if (this.activeHwnd !== null && this.activeHwnd !== hwnd) {
				const prev = this.windows.get(this.activeHwnd);
				if (prev) {
					prev.active = false;
					if (prev.frameElement) {
						prev.frameElement.dataset.active = 'false';
					}
				}
			}
			this.activeHwnd = hwnd;
		} else if (patch.active === false && this.activeHwnd === hwnd) {
			this.activeHwnd = null;
		}
		if (patch.glassMargins) {
			surface.glassMargins = { ...patch.glassMargins };
		}
		if (surface.frameElement || this.container) {
			this.renderWindowFrame(surface, surface.styleProfile ?? this.profile);
		}
		return surface;
	}

	public focusWindow(hwnd: number): void {
		const target = this.windows.get(hwnd);
		if (!target) {
			return;
		}
		if (this.activeHwnd === hwnd && target.active) {
			this.onWindowFocus?.(hwnd);
			return;
		}
		if (this.activeHwnd !== null && this.activeHwnd !== hwnd) {
			const prev = this.windows.get(this.activeHwnd);
			if (prev) {
				prev.active = false;
				if (prev.frameElement) {
					prev.frameElement.dataset.active = 'false';
				}
			}
		}
		target.active = true;
		target.zIndex = this.nextZIndex++;
		this.activeHwnd = hwnd;
		if (target.frameElement) {
			target.frameElement.dataset.active = 'true';
			target.frameElement.style.zIndex = String(target.zIndex);
		}
		this.onWindowFocus?.(hwnd);
	}

	public destroyWindow(hwnd: number): boolean {
		const surface = this.windows.get(hwnd);
		if (!surface) {
			return false;
		}
		if (this.activePointerHwnd === hwnd && this.activePointerCleanup) {
			this.activePointerCleanup();
		}
		this.hideClassicDragOutline();
		if (this.snapLayoutsHoverTimer) {
			clearTimeout(this.snapLayoutsHoverTimer);
			this.snapLayoutsHoverTimer = null;
		}
		if (this.snapLayoutsHwnd === hwnd) {
			this.hideSnapLayouts();
		}
		const frame = surface.frameElement;
		surface.frameElement = null;
		this.windows.delete(hwnd);
		if (this.activeHwnd === hwnd) {
			this.activeHwnd = null;
		}

		for (const [handle, thumb] of this.thumbnails.entries()) {
			if (thumb.hwndSource === hwnd || thumb.hwndDestination === hwnd) {
				this.DwmUnregisterThumbnail(handle);
			}
		}

		if (frame && frame.parentNode) {
			const canAnimateClose =
				typeof window !== 'undefined' &&
				typeof requestAnimationFrame === 'function' &&
				Boolean(frame.isConnected);
			if (canAnimateClose) {
				let removed = false;
				let closeTimer: ReturnType<typeof setTimeout> | null = null;
				const removeNow = (): void => {
					if (removed) return;
					removed = true;
					if (closeTimer) {
						clearTimeout(closeTimer);
						closeTimer = null;
					}
					if (frame.parentNode) {
						frame.parentNode.removeChild(frame);
					}
				};
				frame.dataset.anim = 'closing';
				frame.style.pointerEvents = 'none';
				frame.addEventListener('animationend', removeNow, { once: true });
				closeTimer = setTimeout(removeNow, 130);
			} else {
				frame.parentNode.removeChild(frame);
			}
		}
		return true;
	}

	private getContainerBounds(): { left: number; top: number; width: number; height: number } {
		const el = this.container;
		if (!el) {
			return { left: 0, top: 0, width: 0, height: 0 };
		}
		if (typeof el.getBoundingClientRect === 'function') {
			const rect = el.getBoundingClientRect();
			if (rect.width > 0 && rect.height > 0) {
				return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
			}
		}
		return {
			left: 0,
			top: 0,
			width: el.clientWidth || el.offsetWidth || 0,
			height: el.clientHeight || el.offsetHeight || 0,
		};
	}

	public snapWindow(hwnd: number, zone: DwmSnapZone): boolean {
		const win = this.windows.get(hwnd);
		if (!win) {
			return false;
		}
		if (zone === 'maximize') {
			if (!win.maximizable) {
				return false;
			}
		} else if (!win.resizable) {
			return false;
		}

		const bounds = this.getContainerBounds();
		if (zone !== 'maximize' && (bounds.width <= 0 || bounds.height <= 0)) {
			return false;
		}

		if (!win.preSnapBounds && !win.maximized && !win.snapZone) {
			win.preSnapBounds = { x: win.x, y: win.y, width: win.width, height: win.height };
		}

		const wasMaximized = win.maximized;
		if (zone === 'maximize') {
			win.maximized = true;
			win.snapZone = 'maximize';
			this.renderWindowFrame(win);
			this.onWindowAction?.(hwnd, 'maximize');
			return true;
		}

		const rect = computeDwmSnapRect(zone, bounds.width, bounds.height);
		win.maximized = false;
		win.snapZone = zone;
		win.x = rect.x;
		win.y = rect.y;
		win.width = rect.width;
		win.height = rect.height;
		this.renderWindowFrame(win);
		this.onWindowResize?.(hwnd, win.x, win.y, win.width, win.height);
		if (wasMaximized) {
			this.onWindowAction?.(hwnd, 'restore');
		}
		return true;
	}

	public restoreWindowBounds(hwnd: number): boolean {
		const win = this.windows.get(hwnd);
		if (!win) {
			return false;
		}
		const saved = win.preSnapBounds;
		win.maximized = false;
		win.snapZone = null;
		win.preSnapBounds = null;
		if (saved) {
			win.x = saved.x;
			win.y = saved.y;
			win.width = saved.width;
			win.height = saved.height;
		}
		this.renderWindowFrame(win);
		this.onWindowResize?.(hwnd, win.x, win.y, win.width, win.height);
		this.onWindowAction?.(hwnd, 'restore');
		return true;
	}

	private ensureSnapPreviewElement(): HTMLElement | null {
		if (!this.container || !this.documentRef) {
			return null;
		}
		if (!this.snapPreviewEl) {
			const el = this.documentRef.createElement('div');
			el.className = 'w32-dwm-snap-preview';
			el.dataset.visible = 'false';
			this.container.appendChild(el);
			this.snapPreviewEl = el;
		} else if (this.snapPreviewEl.parentNode !== this.container) {
			this.container.appendChild(this.snapPreviewEl);
		}
		return this.snapPreviewEl;
	}

	private showSnapPreview(
		zone: DwmSnapZone,
		originX?: number,
		originY?: number,
		surface?: DwmWindowSurface,
	): void {
		const el = this.ensureSnapPreviewElement();
		if (!el) {
			return;
		}
		const bounds = this.getContainerBounds();
		if (bounds.width <= 0 || bounds.height <= 0) {
			return;
		}
		const activeProfile = surface?.styleProfile ?? this.profile;
		const inset =
			activeProfile === 'mica-11' || activeProfile === 'fluent-10'
				? 6
				: activeProfile === 'aero-glass'
					? 4
					: 2;
		const rect = computeDwmSnapRect(zone, bounds.width, bounds.height);
		const tx = Math.round(rect.x + inset);
		const ty = Math.round(rect.y + inset);
		const tw = Math.max(24, Math.round(rect.width - inset * 2));
		const th = Math.max(24, Math.round(rect.height - inset * 2));

		el.dataset.dwmStyle = activeProfile;
		el.dataset.darkMode = surface?.darkMode ? 'true' : 'false';
		el.style.zIndex = String(this.nextZIndex + 40);

		const wasVisible = el.dataset.visible === 'true';
		if (!wasVisible && originX != null && originY != null) {
			const startW = 56;
			const startH = 40;
			const sx = Math.max(0, Math.min(bounds.width - startW, Math.round(originX - startW / 2)));
			const sy = Math.max(0, Math.min(bounds.height - startH, Math.round(originY - startH / 2)));
			el.dataset.instant = 'true';
			el.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;
			el.style.width = `${startW}px`;
			el.style.height = `${startH}px`;
			void el.offsetWidth;
			delete el.dataset.instant;
		}

		el.dataset.zone = zone;
		el.dataset.visible = 'true';
		el.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
		el.style.width = `${tw}px`;
		el.style.height = `${th}px`;
	}

	private hideSnapPreview(): void {
		if (!this.snapPreviewEl) {
			return;
		}
		this.snapPreviewEl.dataset.visible = 'false';
		this.snapPreviewEl.dataset.zone = '';
	}

	private clearSnapLayoutsTimers(): void {
		if (this.snapLayoutsHoverTimer !== null) {
			clearTimeout(this.snapLayoutsHoverTimer);
			this.snapLayoutsHoverTimer = null;
		}
		if (this.snapLayoutsHideTimer !== null) {
			clearTimeout(this.snapLayoutsHideTimer);
			this.snapLayoutsHideTimer = null;
		}
	}

	private scheduleHideSnapLayouts(): void {
		if (this.snapLayoutsHideTimer !== null) {
			clearTimeout(this.snapLayoutsHideTimer);
		}
		this.snapLayoutsHideTimer = setTimeout(() => {
			this.snapLayoutsHideTimer = null;
			this.hideSnapLayouts();
		}, 180);
	}

	private ensureSnapLayoutsElement(): HTMLElement | null {
		if (!this.container || !this.documentRef) {
			return null;
		}
		if (this.snapLayoutsEl) {
			if (this.snapLayoutsEl.parentNode !== this.container) {
				this.container.appendChild(this.snapLayoutsEl);
			}
			return this.snapLayoutsEl;
		}

		const doc = this.documentRef;
		const flyout = doc.createElement('div');
		flyout.className = 'w32-dwm-snap-layouts';
		flyout.dataset.visible = 'false';
		flyout.setAttribute('role', 'menu');
		flyout.setAttribute('aria-label', 'Snap layouts');

		const layouts: Array<{
			id: string;
			className: string;
			zones: Array<{ zone: DwmSnapZone; label: string }>;
		}> = [
			{
				id: '50-50',
				className: 'w32-dwm-snap-grid-50-50',
				zones: [
					{ zone: 'left', label: 'Left half' },
					{ zone: 'right', label: 'Right half' },
				],
			},
			{
				id: '66-33',
				className: 'w32-dwm-snap-grid-66-33',
				zones: [
					{ zone: 'left-two-thirds', label: 'Left two-thirds' },
					{ zone: 'right-one-third', label: 'Right one-third' },
				],
			},
			{
				id: '3-col',
				className: 'w32-dwm-snap-grid-3col',
				zones: [
					{ zone: 'col-left', label: 'Left third' },
					{ zone: 'col-center', label: 'Center third' },
					{ zone: 'col-right', label: 'Right third' },
				],
			},
			{
				id: '4-quad',
				className: 'w32-dwm-snap-grid-quad',
				zones: [
					{ zone: 'top-left', label: 'Top left' },
					{ zone: 'top-right', label: 'Top right' },
					{ zone: 'bottom-left', label: 'Bottom left' },
					{ zone: 'bottom-right', label: 'Bottom right' },
				],
			},
		];

		for (const layout of layouts) {
			const group = doc.createElement('div');
			group.className = `w32-dwm-snap-layout-group ${layout.className}`;
			group.dataset.layoutId = layout.id;
			for (const z of layout.zones) {
				const btn = doc.createElement('button');
				btn.type = 'button';
				btn.className = 'w32-dwm-snap-zone';
				btn.dataset.snapZone = z.zone;
				btn.setAttribute('aria-label', z.label);
				btn.title = z.label;
				btn.addEventListener('pointerdown', (ev) => {
					ev.stopPropagation();
				});
				btn.addEventListener('pointerenter', () => {
					const targetWin = this.snapLayoutsHwnd != null ? this.windows.get(this.snapLayoutsHwnd) : undefined;
					if (targetWin) {
						this.showSnapPreview(z.zone, undefined, undefined, targetWin);
					}
				});
				btn.addEventListener('pointerleave', () => {
					this.hideSnapPreview();
				});
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					const targetHwnd = this.snapLayoutsHwnd;
					this.hideSnapPreview();
					this.hideSnapLayouts();
					if (targetHwnd != null) {
						this.snapWindow(targetHwnd, z.zone);
					}
				});
				group.appendChild(btn);
			}
			flyout.appendChild(group);
		}

		flyout.addEventListener('pointerenter', () => {
			if (this.snapLayoutsHideTimer !== null) {
				clearTimeout(this.snapLayoutsHideTimer);
				this.snapLayoutsHideTimer = null;
			}
		});
		flyout.addEventListener('pointerleave', () => {
			this.hideSnapPreview();
			this.scheduleHideSnapLayouts();
		});

		this.container.appendChild(flyout);
		this.snapLayoutsEl = flyout;
		return flyout;
	}

	public showSnapLayoutsForWindow(hwnd: number, anchorBtn?: HTMLElement | null): boolean {
		const win = this.windows.get(hwnd);
		if (!win || !win.maximizable || !win.resizable) {
			return false;
		}
		const activeProfile = win.styleProfile ?? this.profile;
		if (activeProfile !== 'mica-11') {
			return false;
		}
		const flyout = this.ensureSnapLayoutsElement();
		if (!flyout) {
			return false;
		}
		this.clearSnapLayoutsTimers();
		this.snapLayoutsHwnd = hwnd;
		flyout.dataset.darkMode = win.darkMode ? 'true' : 'false';
		flyout.style.zIndex = String(this.nextZIndex + 60);

		const bounds = this.getContainerBounds();
		const flyoutW = 248;
		const flyoutH = 148;
		let left = Math.round(win.x + win.width - flyoutW - 8);
		let top = Math.round(win.y + 36);

		if (anchorBtn && typeof anchorBtn.getBoundingClientRect === 'function') {
			const btnRect = anchorBtn.getBoundingClientRect();
			if (btnRect.width > 0 && btnRect.height > 0) {
				left = Math.round(btnRect.right - bounds.left - flyoutW + 24);
				top = Math.round(btnRect.bottom - bounds.top + 6);
			}
		}

		if (bounds.width > 0) {
			left = Math.max(8, Math.min(bounds.width - flyoutW - 8, left));
		}
		if (bounds.height > 0) {
			top = Math.max(8, Math.min(bounds.height - flyoutH - 8, top));
		}

		flyout.style.transform = `translate3d(${left}px, ${top}px, 0)`;
		flyout.dataset.visible = 'true';
		return true;
	}

	public hideSnapLayouts(): void {
		this.clearSnapLayoutsTimers();
		this.snapLayoutsHwnd = null;
		if (this.snapLayoutsEl) {
			this.snapLayoutsEl.dataset.visible = 'false';
		}
		this.hideSnapPreview();
	}

	// --- Win32 dwmapi.dll entry points ---

	public DwmIsCompositionEnabled(): boolean {
		return UxThemeRenderer.getThemeMetrics(this.profile).compositionEnabled;
	}

	public DwmExtendFrameIntoClientArea(hwnd: number, margins: DwmMargins): number {
		const surface = this.windows.get(hwnd);
		if (!surface) {
			return E_HANDLE;
		}
		// A negative margin on any side signals the classic Win32 "sheet of glass" mode.
		const sheetOfGlass =
			margins.left < 0 || margins.right < 0 || margins.top < 0 || margins.bottom < 0;
		surface.glassMargins = sheetOfGlass
			? { left: -1, right: -1, top: -1, bottom: -1 }
			: {
					left: Math.max(0, Math.floor(margins.left)),
					right: Math.max(0, Math.floor(margins.right)),
					top: Math.max(0, Math.floor(margins.top)),
					bottom: Math.max(0, Math.floor(margins.bottom)),
				};
		if (surface.frameElement) {
			this.renderWindowFrame(surface, surface.styleProfile ?? this.profile);
		}
		return S_OK;
	}

	public DwmEnableBlurBehindWindow(
		hwnd: number,
		blurBehind: DwmBlurBehind | boolean,
	): number {
		const surface = this.windows.get(hwnd);
		if (!surface) {
			return E_HANDLE;
		}
		if (typeof blurBehind === 'boolean') {
			surface.blurBehind = blurBehind;
		} else {
			if (blurBehind.flags & DWM_BB_ENABLE) {
				surface.blurBehind = Boolean(blurBehind.enable);
			}
			if (blurBehind.flags & DWM_BB_TRANSITIONONMAXIMIZED) {
				surface.blurTransitionOnMaximized = Boolean(blurBehind.transitionOnMaximized);
			}
		}
		if (surface.frameElement) {
			this.renderWindowFrame(surface, surface.styleProfile ?? this.profile);
		}
		return S_OK;
	}

	public DwmSetWindowAttribute(
		hwnd: number,
		attribute: number,
		value: number | boolean,
	): number {
		const surface = this.windows.get(hwnd);
		if (!surface) {
			return E_HANDLE;
		}
		const numVal = typeof value === 'boolean' ? (value ? 1 : 0) : value;
		const boolVal = Boolean(numVal);

		switch (attribute) {
			case DWMWA_NCRENDERING_ENABLED:
				surface.ncRenderingEnabled = boolVal;
				break;
			case DWMWA_CLOAK:
				surface.cloak = boolVal;
				break;
			case DWMWA_USE_IMMERSIVE_DARK_MODE:
			case DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1:
				surface.darkMode = boolVal;
				break;
			case DWMWA_WINDOW_CORNER_PREFERENCE:
				if (numVal < DWMWCP_DEFAULT || numVal > DWMWCP_ROUNDSMALL) {
					return E_INVALIDARG;
				}
				surface.cornerPreference = numVal as DwmWindowCornerPreference;
				break;
			case DWMWA_SYSTEMBACKDROP_TYPE:
				if (numVal < DWMSBT_AUTO || numVal > DWMSBT_TABBEDWINDOW) {
					return E_INVALIDARG;
				}
				surface.backdropType = numVal as DwmSystemBackdropType;
				break;
			case DWMWA_MICA_EFFECT:
				surface.backdropType = boolVal ? DWMSBT_MAINWINDOW : DWMSBT_NONE;
				break;
			case DWMWA_BORDER_COLOR:
				surface.borderColor = numVal === 0xffff_ffff ? null : numVal;
				break;
			case DWMWA_CAPTION_COLOR:
				surface.captionColor = numVal === 0xffff_ffff ? null : numVal;
				break;
			case DWMWA_TEXT_COLOR:
				surface.textColor = numVal === 0xffff_ffff ? null : numVal;
				break;
			default:
				return E_INVALIDARG;
		}

		if (surface.frameElement) {
			this.renderWindowFrame(surface, surface.styleProfile ?? this.profile);
		}
		return S_OK;
	}

	public DwmGetWindowAttribute(
		hwnd: number,
		attribute: number,
	): { hr: number; value: number | boolean | GdiRect | null } {
		const surface = this.windows.get(hwnd);
		if (!surface) {
			return { hr: E_HANDLE, value: null };
		}
		switch (attribute) {
			case DWMWA_NCRENDERING_ENABLED:
				return { hr: S_OK, value: surface.ncRenderingEnabled };
			case DWMWA_CLOAK:
			case DWMWA_CLOAKED:
				return { hr: S_OK, value: surface.cloak };
			case DWMWA_USE_IMMERSIVE_DARK_MODE:
			case DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1:
				return { hr: S_OK, value: surface.darkMode };
			case DWMWA_WINDOW_CORNER_PREFERENCE:
				return { hr: S_OK, value: surface.cornerPreference };
			case DWMWA_SYSTEMBACKDROP_TYPE:
				return { hr: S_OK, value: surface.backdropType };
			case DWMWA_EXTENDED_FRAME_BOUNDS:
				return {
					hr: S_OK,
					value: {
						left: surface.x,
						top: surface.y,
						right: surface.x + surface.width,
						bottom: surface.y + surface.height,
					},
				};
			default:
				return { hr: E_INVALIDARG, value: null };
		}
	}

	public DwmRegisterThumbnail(
		hwndDestination: number,
		hwndSource: number,
	): { hr: number; handle: number } {
		if (!this.windows.has(hwndSource)) {
			return { hr: E_HANDLE, handle: 0 };
		}
		const sourceWin = this.windows.get(hwndSource)!;
		const handle = this.nextThumbnailHandle++;
		const record: DwmThumbnailRecord = {
			handle,
			hwndDestination,
			hwndSource,
			destination: { left: 0, top: 0, right: Math.min(200, sourceWin.width), bottom: Math.min(140, sourceWin.height) },
			source: null,
			opacity: 255,
			visible: true,
			sourceClientAreaOnly: false,
			element: null,
		};
		this.thumbnails.set(handle, record);
		return { hr: S_OK, handle };
	}

	public DwmUpdateThumbnailProperties(
		handle: number,
		props: DwmThumbnailProperties,
	): number {
		const record = this.thumbnails.get(handle);
		if (!record) {
			return E_HANDLE;
		}
		if ((props.flags & DWM_TNP_RECTDESTINATION) && props.rcDestination) {
			record.destination = { ...props.rcDestination };
		}
		if ((props.flags & DWM_TNP_RECTSOURCE) && props.rcSource) {
			record.source = { ...props.rcSource };
		}
		if ((props.flags & DWM_TNP_OPACITY) && props.opacity != null) {
			record.opacity = Math.max(0, Math.min(255, Math.round(props.opacity)));
		}
		if ((props.flags & DWM_TNP_VISIBLE) && props.visible != null) {
			record.visible = Boolean(props.visible);
		}
		if ((props.flags & DWM_TNP_SOURCECLIENTAREAONLY) && props.sourceClientAreaOnly != null) {
			record.sourceClientAreaOnly = Boolean(props.sourceClientAreaOnly);
		}
		if (record.element) {
			this.syncThumbnailElement(record);
		}
		return S_OK;
	}

	public DwmQueryThumbnailSourceSize(
		handle: number,
	): { hr: number; width: number; height: number } {
		const record = this.thumbnails.get(handle);
		if (!record) {
			return { hr: E_HANDLE, width: 0, height: 0 };
		}
		const source = this.windows.get(record.hwndSource);
		if (!source) {
			return { hr: E_HANDLE, width: 0, height: 0 };
		}
		const metrics = UxThemeRenderer.getThemeMetrics(source.styleProfile ?? this.profile);
		const width = record.sourceClientAreaOnly
			? Math.max(1, source.width - metrics.borderWidth * 2)
			: source.width;
		const height = record.sourceClientAreaOnly
			? Math.max(1, source.height - metrics.titlebarHeight - metrics.borderWidth)
			: source.height;
		return { hr: S_OK, width, height };
	}

	public DwmUnregisterThumbnail(handle: number): number {
		const record = this.thumbnails.get(handle);
		if (!record) {
			return E_HANDLE;
		}
		if (record.element && record.element.parentNode) {
			record.element.parentNode.removeChild(record.element);
		}
		record.element = null;
		this.thumbnails.delete(handle);
		return S_OK;
	}

	public getThumbnail(handle: number): DwmThumbnailRecord | undefined {
		return this.thumbnails.get(handle);
	}

	public listThumbnails(): DwmThumbnailRecord[] {
		return Array.from(this.thumbnails.values());
	}

	private drawThumbnailMipDownscaled(
		targetCtx: CanvasRenderingContext2D,
		source: HTMLCanvasElement,
		sx: number,
		sy: number,
		sw: number,
		sh: number,
		destW: number,
		destH: number,
	): void {
		targetCtx.imageSmoothingEnabled = true;
		targetCtx.imageSmoothingQuality = 'high';

		if (sw <= destW * 2 && sh <= destH * 2) {
			targetCtx.drawImage(source, sx, sy, sw, sh, 0, 0, destW, destH);
			return;
		}

		let curSrc: CanvasImageSource = source;
		let curSx = sx;
		let curSy = sy;
		let curW = sw;
		let curH = sh;

		while (curW > destW * 2 || curH > destH * 2) {
			const nextW = curW > destW * 2 ? Math.max(destW, Math.ceil(curW / 2)) : curW;
			const nextH = curH > destH * 2 ? Math.max(destH, Math.ceil(curH / 2)) : curH;
			let stepCanvas: HTMLCanvasElement | OffscreenCanvas | null = null;
			if (typeof OffscreenCanvas !== 'undefined') {
				stepCanvas = new OffscreenCanvas(nextW, nextH);
			} else if (this.documentRef) {
				const c = this.documentRef.createElement('canvas');
				c.width = nextW;
				c.height = nextH;
				stepCanvas = c;
			}
			if (!stepCanvas || typeof stepCanvas.getContext !== 'function') {
				break;
			}
			const stepCtx = stepCanvas.getContext('2d') as
				| CanvasRenderingContext2D
				| OffscreenCanvasRenderingContext2D
				| null;
			if (!stepCtx) {
				break;
			}
			stepCtx.imageSmoothingEnabled = true;
			stepCtx.imageSmoothingQuality = 'high';
			stepCtx.drawImage(curSrc, curSx, curSy, curW, curH, 0, 0, nextW, nextH);
			curSrc = stepCanvas;
			curSx = 0;
			curSy = 0;
			curW = nextW;
			curH = nextH;
		}

		targetCtx.drawImage(curSrc, curSx, curSy, curW, curH, 0, 0, destW, destH);
	}

	public renderThumbnailPreview(
		handle: number,
		targetCanvas?: HTMLCanvasElement | null,
	): HTMLCanvasElement | null {
		const record = this.thumbnails.get(handle);
		if (!record || !record.visible) {
			return null;
		}
		const source = this.windows.get(record.hwndSource);
		if (!source) {
			return null;
		}
		const destW = Math.max(1, Math.floor(record.destination.right - record.destination.left));
		const destH = Math.max(1, Math.floor(record.destination.bottom - record.destination.top));
		const dpr =
			typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
				? Math.min(Math.max(window.devicePixelRatio, 1), 3)
				: 1;
		const backingW = Math.max(1, Math.round(destW * dpr));
		const backingH = Math.max(1, Math.round(destH * dpr));
		const canvas =
			targetCanvas ??
			(this.documentRef ? this.documentRef.createElement('canvas') : null);
		if (!canvas) {
			return null;
		}
		canvas.width = backingW;
		canvas.height = backingH;
		if (canvas.style) {
			canvas.style.width = `${destW}px`;
			canvas.style.height = `${destH}px`;
			canvas.style.imageRendering = 'auto';
		}
		const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
		if (!ctx) {
			return canvas;
		}

		ctx.save();
		ctx.globalAlpha = record.opacity / 255;
		ctx.clearRect(0, 0, backingW, backingH);
		if (source.clientCanvas) {
			const sx = record.source ? record.source.left : 0;
			const sy = record.source ? record.source.top : 0;
			const sw = record.source
				? Math.max(1, record.source.right - record.source.left)
				: source.clientCanvas.width || source.width;
			const sh = record.source
				? Math.max(1, record.source.bottom - record.source.top)
				: source.clientCanvas.height || source.height;
			// A thumbnail shrinks the window several times over; DPR-aware backing resolution
			// plus iterative 2x mip downscaling preserves thin strokes of 8pt UI fonts.
			this.drawThumbnailMipDownscaled(ctx, source.clientCanvas, sx, sy, sw, sh, backingW, backingH);
		} else {
			const metrics = UxThemeRenderer.getThemeMetrics(source.styleProfile ?? this.profile);
			ctx.fillStyle = metrics.palette.COLOR_WINDOW;
			ctx.fillRect(0, 0, backingW, backingH);
			if (!record.sourceClientAreaOnly) {
				ctx.fillStyle = metrics.palette.COLOR_ACTIVECAPTION;
				ctx.fillRect(0, 0, backingW, Math.max(Math.round(8 * dpr), Math.round(backingH * 0.14)));
			}
		}
		ctx.restore();
		return canvas;
	}

	private syncThumbnailElement(record: DwmThumbnailRecord): void {
		const el = record.element;
		if (!el) {
			return;
		}
		const w = Math.max(0, record.destination.right - record.destination.left);
		const h = Math.max(0, record.destination.bottom - record.destination.top);
		el.style.display = record.visible ? '' : 'none';
		el.style.opacity = String(record.opacity / 255);
		el.style.transform = `translate3d(${record.destination.left}px, ${record.destination.top}px, 0)`;
		el.style.width = `${w}px`;
		el.style.height = `${h}px`;
		el.style.imageRendering = 'auto';
	}

	public DwmGetColorizationColor(): { colorization: number; opaqueBlend: boolean } {
		return {
			colorization: this.colorizationColor >>> 0,
			opaqueBlend: this.opaqueBlend,
		};
	}

	public setColorizationColor(argb: number, opaqueBlend?: boolean): void {
		this.colorizationColor = argb >>> 0;
		if (opaqueBlend != null) {
			this.opaqueBlend = opaqueBlend;
		}
		for (const surface of this.windows.values()) {
			if (surface.frameElement) {
				surface.frameElement.style.setProperty('--dwm-colorization', argbToCssRgba(this.colorizationColor));
			}
		}
	}

	public DwmGetCompositionTimingInfo(_hwnd?: number): DwmTimingInfo {
		const now = this.nowMs();
		const elapsedMs = Math.max(0, now - this.startTimeMs);
		const qpcPeriod = QPC_FREQUENCY / BigInt(this.refreshHz);
		const qpcNow = BigInt(Math.round(elapsedMs * 10_000));
		const derivedRefresh = qpcPeriod > 0n ? qpcNow / qpcPeriod : 0n;
		const cRefresh = derivedRefresh > this.refreshCount ? derivedRefresh : this.refreshCount;
		const cFrame = this.frameCount > 0n ? this.frameCount : cRefresh;
		const qpcVBlank = cRefresh * qpcPeriod;

		return {
			cbSize: 292,
			rateRefresh: { uiNumerator: this.refreshHz, uiDenominator: 1 },
			qpcRefreshPeriod: qpcPeriod,
			rateCompose: { uiNumerator: this.refreshHz, uiDenominator: 1 },
			qpcVBlank,
			cRefresh,
			cDXRefresh: Number(cRefresh & 0xffff_ffffn),
			qpcCompose: qpcVBlank,
			cFrame,
			cDXPresent: Number(cFrame & 0xffff_ffffn),
			cRefreshFrame: cRefresh,
			cFrameSubmitted: cFrame,
			cDXPresentSubmitted: Number(cFrame & 0xffff_ffffn),
			cFrameConfirmed: cFrame,
			cDXPresentConfirmed: Number(cFrame & 0xffff_ffffn),
			cRefreshConfirmed: cRefresh,
			cDXRefreshConfirmed: Number(cRefresh & 0xffff_ffffn),
			cFramesLate: 0n,
			cFramesOutstanding: 0,
			cFrameDisplayed: cFrame,
			qpcFrameDisplayed: qpcVBlank,
			cRefreshFrameDisplayed: cRefresh,
			cFrameComplete: cFrame,
			qpcFrameComplete: qpcVBlank,
			cFramePending: 0n,
			qpcFramePending: 0n,
			cFramesDisplayed: cFrame,
			cFramesComplete: cFrame,
			cFramesPending: 0n,
			cFramesAvailable: 1n,
			cFramesDropped: 0n,
			cFramesMissed: 0n,
			cRefreshNextDisplayed: cRefresh + 1n,
			cRefreshNextPresented: cRefresh + 1n,
			cRefreshesDisplayed: cRefresh,
			cRefreshesPresented: cRefresh,
			cRefreshStarted: cRefresh,
			cPixelsReceived: 0n,
			cPixelsDrawn: 0n,
			cBuffersEmpty: 0n,
		};
	}

	public tickFrame(nowMs?: number): void {
		const t = nowMs ?? this.nowMs();
		this.lastFrameMs = t;
		this.frameCount += 1n;
		this.refreshCount += 1n;

		if (this.flushWaiters.length > 0) {
			const waiters = this.flushWaiters.splice(0, this.flushWaiters.length);
			for (const resolve of waiters) {
				resolve();
			}
		}
	}

	public startCompositorLoop(): void {
		if (this.rafId != null || typeof requestAnimationFrame !== 'function') {
			return;
		}
		const step = (ts: number): void => {
			this.tickFrame(ts);
			this.rafId = requestAnimationFrame(step);
		};
		this.rafId = requestAnimationFrame(step);
	}

	public stopCompositorLoop(): void {
		if (this.rafId != null && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(this.rafId);
		}
		this.rafId = null;
	}

	public DwmFlush(): Promise<void> {
		if (this.rafId != null) {
			return new Promise((resolve) => {
				this.flushWaiters.push(resolve);
			});
		}
		if (typeof requestAnimationFrame === 'function') {
			return new Promise((resolve) => {
				requestAnimationFrame((ts) => {
					this.tickFrame(ts);
					resolve();
				});
			});
		}
		return new Promise((resolve) => {
			setTimeout(() => {
				this.tickFrame();
				resolve();
			}, Math.max(1, Math.round(1000 / this.refreshHz)));
		});
	}

	// --- Hardware-composited Native DOM window chrome ---

	public renderWindowFrame(
		surface: DwmWindowSurface,
		profile?: DwmStyleProfile,
	): HTMLElement | null {
		const doc = this.documentRef;
		if (!doc) {
			return null;
		}
		const activeProfile = profile ?? surface.styleProfile ?? this.profile;
		const metrics = UxThemeRenderer.getThemeMetrics(activeProfile);

		let frame = surface.frameElement ?? null;
		if (!frame) {
			frame = this.createWindowFrameElement(doc, surface);
			surface.frameElement = frame;
			if (this.container && frame.parentNode !== this.container) {
				this.container.appendChild(frame);
			}
		}

		frame.className = 'w32-dwm-win';
		frame.dataset.dwmStyle = activeProfile;
		frame.dataset.hwnd = String(surface.hwnd);
		frame.dataset.active = surface.active ? 'true' : 'false';
		frame.dataset.minimized = surface.minimized ? 'true' : 'false';
		frame.dataset.maximized = surface.maximized ? 'true' : 'false';
		frame.dataset.snapped = surface.snapZone ? surface.snapZone : 'false';
		frame.dataset.darkMode = surface.darkMode ? 'true' : 'false';
		frame.dataset.cloaked = surface.cloak ? 'true' : 'false';
		frame.dataset.blurBehind = surface.blurBehind ? 'true' : 'false';
		frame.dataset.ncRendering = surface.ncRenderingEnabled ? 'true' : 'false';
		frame.dataset.cornerPref = String(surface.cornerPreference);
		frame.dataset.backdrop = String(surface.backdropType);

		const hasGlassMargins =
			surface.glassMargins.left !== 0 ||
			surface.glassMargins.right !== 0 ||
			surface.glassMargins.top !== 0 ||
			surface.glassMargins.bottom !== 0;
		const sheetOfGlass =
			surface.glassMargins.left < 0 ||
			surface.glassMargins.right < 0 ||
			surface.glassMargins.top < 0 ||
			surface.glassMargins.bottom < 0;
		frame.dataset.glassSheet = sheetOfGlass ? 'full' : hasGlassMargins ? 'margins' : 'none';

		frame.style.transform = surface.maximized
			? 'translate3d(0px, 0px, 0)'
			: `translate3d(${Math.round(surface.x)}px, ${Math.round(surface.y)}px, 0)`;
		frame.style.width = surface.maximized ? '100%' : `${Math.round(surface.width)}px`;
		frame.style.height = surface.maximized ? '100%' : `${Math.round(surface.height)}px`;
		frame.style.zIndex = String(surface.zIndex);

		frame.style.setProperty('--dwm-titlebar-h', `${metrics.titlebarHeight}px`);
		frame.style.setProperty('--dwm-border-w', `${metrics.borderWidth}px`);
		frame.style.setProperty('--dwm-colorization', argbToCssRgba(this.colorizationColor));
		frame.style.setProperty('--dwm-glass-left', `${Math.max(0, surface.glassMargins.left)}px`);
		frame.style.setProperty('--dwm-glass-right', `${Math.max(0, surface.glassMargins.right)}px`);
		frame.style.setProperty('--dwm-glass-top', `${Math.max(0, surface.glassMargins.top)}px`);
		frame.style.setProperty('--dwm-glass-bottom', `${Math.max(0, surface.glassMargins.bottom)}px`);

		if (surface.borderColor != null) {
			frame.style.setProperty('--dwm-custom-border', colorRefToHex(surface.borderColor));
		} else {
			frame.style.removeProperty('--dwm-custom-border');
		}
		if (surface.captionColor != null) {
			frame.style.setProperty('--dwm-custom-caption', colorRefToHex(surface.captionColor));
		} else {
			frame.style.removeProperty('--dwm-custom-caption');
		}
		if (surface.textColor != null) {
			frame.style.setProperty('--dwm-custom-text', colorRefToHex(surface.textColor));
		} else {
			frame.style.removeProperty('--dwm-custom-text');
		}

		// Sync titlebar text and icon
		const titleEl = frame.querySelector('.w32-dwm-title');
		if (titleEl) {
			titleEl.textContent = surface.title;
		}
		const iconEl = frame.querySelector('.w32-dwm-icon') as HTMLImageElement | null;
		if (iconEl) {
			if (surface.iconUrl) {
				iconEl.src = surface.iconUrl;
				iconEl.style.display = '';
			} else {
				iconEl.style.display = 'none';
			}
		}

		// Sync caption button glyphs (Classic pixel Marlett vs modern vector)
		const minBtn = frame.querySelector('.w32-dwm-btn-min') as HTMLElement | null;
		if (minBtn) {
			this.setCaptionButtonGlyph(doc, minBtn, 'minimize', this.profile);
		}
		const maxBtn = frame.querySelector('.w32-dwm-btn-max') as HTMLElement | null;
		if (maxBtn) {
			maxBtn.setAttribute('aria-label', surface.maximized ? 'Restore' : 'Maximize');
			this.setCaptionButtonGlyph(doc, maxBtn, surface.maximized ? 'restore' : 'maximize', this.profile);
		}
		const closeBtn = frame.querySelector('.w32-dwm-btn-close') as HTMLElement | null;
		if (closeBtn) {
			this.setCaptionButtonGlyph(doc, closeBtn, 'close', this.profile);
		}

		// Mount client canvas if provided and not yet attached
		const clientSlot = surface.clientSlot ?? (frame.querySelector('.w32-dwm-client') as HTMLElement | null);
		if (clientSlot && surface.clientCanvas && surface.clientCanvas.parentNode !== clientSlot) {
			clientSlot.appendChild(surface.clientCanvas);
		}

		return frame;
	}

	private setCaptionButtonGlyph(
		doc: Document,
		btn: HTMLElement,
		kind: 'minimize' | 'maximize' | 'restore' | 'close',
		styleProfile: DwmStyleProfile = this.profile,
	): void {
		const isClassic =
			styleProfile === 'classic95' || styleProfile === 'classic98' || styleProfile === 'classic2k';
		const glyphKey = `${isClassic ? 'classic' : 'modern'}:${kind}`;
		if (btn.dataset.glyphKey === glyphKey) {
			return;
		}
		btn.dataset.glyphKey = glyphKey;

		if (typeof doc.createElementNS !== 'function') {
			btn.textContent =
				kind === 'minimize'
					? '\u2015'
					: kind === 'maximize'
						? '\u25A1'
						: kind === 'restore'
							? '\u2750'
							: '\u00D7';
			return;
		}
		const svgNs = 'http://www.w3.org/2000/svg';
		const svg = doc.createElementNS(svgNs, 'svg');
		svg.setAttribute('class', 'w32-dwm-btn-glyph');
		svg.setAttribute('aria-hidden', 'true');

		const addEl = (tag: string, attrs: Record<string, string>): void => {
			const el = doc.createElementNS(svgNs, tag);
			for (const [k, v] of Object.entries(attrs)) {
				el.setAttribute(k, v);
			}
			svg.appendChild(el);
		};

		if (isClassic) {
			// Exact 9x9 pixel-bitmap Marlett glyphs used by Windows 95/98/NT4/2000
			// caption buttons (16x14 px), rendered with crispEdges and zero antialiasing.
			svg.setAttribute('viewBox', '0 0 9 9');
			svg.setAttribute('width', '9');
			svg.setAttribute('height', '9');
			svg.setAttribute('fill', 'currentColor');
			svg.setAttribute('stroke', 'none');
			svg.setAttribute('shape-rendering', 'crispEdges');

			if (kind === 'minimize') {
				addEl('rect', { x: '1', y: '7', width: '6', height: '2' });
			} else if (kind === 'maximize') {
				addEl('rect', { x: '0', y: '0', width: '9', height: '2' });
				addEl('rect', { x: '0', y: '2', width: '1', height: '7' });
				addEl('rect', { x: '8', y: '2', width: '1', height: '7' });
				addEl('rect', { x: '1', y: '8', width: '7', height: '1' });
			} else if (kind === 'restore') {
				// Rear window box
				addEl('rect', { x: '2', y: '0', width: '6', height: '2' });
				addEl('rect', { x: '2', y: '2', width: '1', height: '1' });
				addEl('rect', { x: '7', y: '2', width: '1', height: '4' });
				addEl('rect', { x: '6', y: '5', width: '1', height: '1' });
				// Front window box
				addEl('rect', { x: '0', y: '3', width: '6', height: '2' });
				addEl('rect', { x: '0', y: '5', width: '1', height: '4' });
				addEl('rect', { x: '5', y: '5', width: '1', height: '4' });
				addEl('rect', { x: '1', y: '8', width: '4', height: '1' });
			} else {
				// 8x7 stepped 2px-wide Marlett 'r' close glyph
				addEl('rect', { x: '0', y: '1', width: '2', height: '1' });
				addEl('rect', { x: '6', y: '1', width: '2', height: '1' });
				addEl('rect', { x: '1', y: '2', width: '2', height: '1' });
				addEl('rect', { x: '5', y: '2', width: '2', height: '1' });
				addEl('rect', { x: '2', y: '3', width: '2', height: '1' });
				addEl('rect', { x: '4', y: '3', width: '2', height: '1' });
				addEl('rect', { x: '3', y: '4', width: '2', height: '1' });
				addEl('rect', { x: '2', y: '5', width: '2', height: '1' });
				addEl('rect', { x: '4', y: '5', width: '2', height: '1' });
				addEl('rect', { x: '1', y: '6', width: '2', height: '1' });
				addEl('rect', { x: '5', y: '6', width: '2', height: '1' });
				addEl('rect', { x: '0', y: '7', width: '2', height: '1' });
				addEl('rect', { x: '6', y: '7', width: '2', height: '1' });
			}
		} else {
			svg.setAttribute('viewBox', '0 0 11 11');
			svg.setAttribute('width', '11');
			svg.setAttribute('height', '11');
			svg.setAttribute('fill', 'none');
			svg.setAttribute('stroke', 'currentColor');
			svg.setAttribute('stroke-width', '1.2');
			svg.setAttribute('stroke-linecap', 'square');

			if (kind === 'minimize') {
				addEl('line', { x1: '0.5', y1: '5.5', x2: '10.5', y2: '5.5' });
			} else if (kind === 'maximize') {
				addEl('rect', { x: '1', y: '1', width: '9', height: '9' });
			} else if (kind === 'restore') {
				addEl('rect', { x: '1', y: '3', width: '7', height: '7' });
				addEl('path', { d: 'M3 3V1H10V8H8' });
			} else {
				addEl('line', { x1: '1', y1: '1', x2: '10', y2: '10' });
				addEl('line', { x1: '10', y1: '1', x2: '1', y2: '10' });
			}
		}

		btn.textContent = '';
		btn.appendChild(svg);
	}

	private createWindowFrameElement(doc: Document, surface: DwmWindowSurface): HTMLElement {
		const frame = doc.createElement('div');
		frame.className = 'w32-dwm-win';
		frame.setAttribute('role', 'dialog');
		frame.dataset.anim = 'open';
		if (typeof frame.addEventListener === 'function') {
			frame.addEventListener(
				'animationend',
				() => {
					if (frame.dataset.anim === 'open') {
						delete frame.dataset.anim;
					}
				},
				{ once: true },
			);
		}

		const glassSheet = doc.createElement('div');
		glassSheet.className = 'w32-dwm-glass-sheet';
		frame.appendChild(glassSheet);

		const titlebar = doc.createElement('div');
		titlebar.className = 'w32-dwm-titlebar';

		const icon = doc.createElement('img');
		icon.className = 'w32-dwm-icon';
		icon.alt = '';
		icon.width = 16;
		icon.height = 16;
		titlebar.appendChild(icon);

		const title = doc.createElement('span');
		title.className = 'w32-dwm-title';
		title.textContent = surface.title;
		titlebar.appendChild(title);

		const controls = doc.createElement('div');
		controls.className = 'w32-dwm-controls';

		const minBtn = doc.createElement('button');
		minBtn.type = 'button';
		minBtn.className = 'w32-dwm-btn w32-dwm-btn-min';
		minBtn.dataset.action = 'minimize';
		minBtn.setAttribute('aria-label', 'Minimize');
		this.setCaptionButtonGlyph(doc, minBtn, 'minimize');
		controls.appendChild(minBtn);

		const maxBtn = doc.createElement('button');
		maxBtn.type = 'button';
		maxBtn.className = 'w32-dwm-btn w32-dwm-btn-max';
		maxBtn.dataset.action = 'maximize';
		maxBtn.setAttribute('aria-label', 'Maximize');
		this.setCaptionButtonGlyph(doc, maxBtn, 'maximize');
		controls.appendChild(maxBtn);

		const closeBtn = doc.createElement('button');
		closeBtn.type = 'button';
		closeBtn.className = 'w32-dwm-btn w32-dwm-btn-close';
		closeBtn.dataset.action = 'close';
		closeBtn.setAttribute('aria-label', 'Close');
		this.setCaptionButtonGlyph(doc, closeBtn, 'close');
		controls.appendChild(closeBtn);

		titlebar.appendChild(controls);
		frame.appendChild(titlebar);

		const clientSlot = doc.createElement('div');
		clientSlot.className = 'w32-dwm-client';
		frame.appendChild(clientSlot);
		surface.clientSlot = clientSlot;

		const dirs = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;
		for (const dir of dirs) {
			const handle = doc.createElement('div');
			handle.className = `w32-dwm-resize-handle w32-dwm-resize-${dir}`;
			handle.dataset.resizeDir = dir;
			frame.appendChild(handle);
		}

		this.bindFrameInteractions(frame, titlebar, minBtn, maxBtn, closeBtn, surface.hwnd);
		return frame;
	}

	private bindFrameInteractions(
		frame: HTMLElement,
		titlebar: HTMLElement,
		minBtn: HTMLElement,
		maxBtn: HTMLElement,
		closeBtn: HTMLElement,
		hwnd: number,
	): void {
		if (typeof frame.addEventListener !== 'function') {
			return;
		}
		frame.addEventListener('pointerdown', () => {
			this.focusWindow(hwnd);
		});

		const stopCaptionDrag = (ev: Event): void => {
			ev.stopPropagation();
		};
		for (const btn of [minBtn, maxBtn, closeBtn]) {
			btn.addEventListener('pointerdown', stopCaptionDrag);
			btn.addEventListener('mousedown', stopCaptionDrag);
		}

		minBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			const win = this.windows.get(hwnd);
			if (!win || !win.minimizable) {
				return;
			}
			win.minimized = true;
			this.renderWindowFrame(win);
			this.onWindowAction?.(hwnd, 'minimize');
		});

		maxBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.hideSnapLayouts();
			const win = this.windows.get(hwnd);
			if (!win || !win.maximizable) {
				return;
			}
			if (win.maximized) {
				this.restoreWindowBounds(hwnd);
			} else {
				this.snapWindow(hwnd, 'maximize');
			}
		});

		// Windows 11 Snap Layouts flyout on maximize button hover (mica-11)
		maxBtn.addEventListener('pointerenter', () => {
			const win = this.windows.get(hwnd);
			if (!win || !win.maximizable || !win.resizable) {
				return;
			}
			const activeProfile = win.styleProfile ?? this.profile;
			if (activeProfile !== 'mica-11') {
				return;
			}
			if (this.snapLayoutsHideTimer !== null) {
				clearTimeout(this.snapLayoutsHideTimer);
				this.snapLayoutsHideTimer = null;
			}
			if (this.snapLayoutsHoverTimer !== null) {
				clearTimeout(this.snapLayoutsHoverTimer);
			}
			this.snapLayoutsHoverTimer = setTimeout(() => {
				this.snapLayoutsHoverTimer = null;
				this.showSnapLayoutsForWindow(hwnd, maxBtn);
			}, 350);
		});

		maxBtn.addEventListener('pointerleave', () => {
			if (this.snapLayoutsHoverTimer !== null) {
				clearTimeout(this.snapLayoutsHoverTimer);
				this.snapLayoutsHoverTimer = null;
			}
			if (this.snapLayoutsHwnd === hwnd) {
				this.scheduleHideSnapLayouts();
			}
		});

		closeBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.hideSnapLayouts();
			this.onWindowAction?.(hwnd, 'close');
		});

		// Double-click titlebar to toggle maximize / restore
		titlebar.addEventListener('dblclick', (ev) => {
			const target = ev.target as HTMLElement | null;
			if (target && typeof target.closest === 'function' && target.closest('.w32-dwm-btn')) {
				return;
			}
			const win = this.windows.get(hwnd);
			if (!win || !win.maximizable) {
				return;
			}
			this.hideSnapLayouts();
			if (win.maximized) {
				this.restoreWindowBounds(hwnd);
			} else {
				this.snapWindow(hwnd, 'maximize');
			}
		});

		// Titlebar pointer drag with Aero Snap & Windows 11 edge/corner snapping
		titlebar.addEventListener('pointerdown', (ev) => {
			const pe = ev as PointerEvent;
			const target = pe.target as HTMLElement | null;
			if (target && typeof target.closest === 'function' && target.closest('.w32-dwm-btn')) {
				return;
			}
			const win = this.windows.get(hwnd);
			if (!win) {
				return;
			}
			this.hideSnapLayouts();
			const useOutline = this.isClassicOutlineProfile(win.styleProfile ?? this.profile);
			let startX = pe.clientX;
			let startY = pe.clientY;
			let origX = win.x;
			let origY = win.y;
			let pendingX = win.x;
			let pendingY = win.y;
			const preDragBounds: DwmRect = win.preSnapBounds
				? { ...win.preSnapBounds }
				: { x: win.x, y: win.y, width: win.width, height: win.height };
			const wasSnapped = Boolean(win.maximized || win.snapZone);
			let didDrag = false;
			let activeSnapZone: DwmSnapZone | null = null;

			const frameRect =
				typeof frame.getBoundingClientRect === 'function'
					? frame.getBoundingClientRect()
					: { left: win.x, top: win.y, width: win.width, height: win.height };
			const bounds = this.getContainerBounds();

			const onMove = (moveEv: Event): void => {
				const me = moveEv as PointerEvent;
				const dx = me.clientX - startX;
				const dy = me.clientY - startY;
				if (!didDrag && Math.hypot(dx, dy) < 4) {
					return;
				}

				if (!didDrag) {
					didDrag = true;
					frame.dataset.dragging = 'true';
					if (wasSnapped) {
						const restoreW = preDragBounds.width || Math.min(640, Math.max(320, bounds.width * 0.65));
						const restoreH = preDragBounds.height || Math.min(420, Math.max(240, bounds.height * 0.65));
						const rawRatioX = frameRect.width > 0 ? (startX - frameRect.left) / frameRect.width : 0.5;
						const ratioX = Math.max(0.15, Math.min(0.85, rawRatioX));
						const offsetY = Math.max(4, Math.min(28, startY - frameRect.top));

						win.maximized = false;
						win.snapZone = null;
						win.preSnapBounds = null;
						win.width = restoreW;
						win.height = restoreH;
						origX = me.clientX - bounds.left - restoreW * ratioX;
						origY = Math.max(0, me.clientY - bounds.top - offsetY);
						startX = me.clientX;
						startY = me.clientY;
						win.x = origX;
						win.y = origY;
						frame.dataset.maximized = 'false';
						frame.dataset.snapped = 'false';
						frame.style.width = `${Math.round(win.width)}px`;
						frame.style.height = `${Math.round(win.height)}px`;
						if (this.documentRef) {
							maxBtn.setAttribute('aria-label', 'Maximize');
							this.setCaptionButtonGlyph(this.documentRef, maxBtn, 'maximize', win.styleProfile ?? this.profile);
						}
						this.onWindowAction?.(hwnd, 'restore');
						this.onWindowResize?.(hwnd, win.x, win.y, win.width, win.height);
					}
				}

				pendingX = origX + (me.clientX - startX);
				pendingY = origY + (me.clientY - startY);
				if (useOutline) {
					const outlineLeft = frameRect.left + (pendingX - origX);
					const outlineTop = frameRect.top + (pendingY - origY);
					this.showClassicDragOutline(outlineLeft, outlineTop, frameRect.width || win.width, frameRect.height || win.height);
				} else {
					win.x = pendingX;
					win.y = pendingY;
					frame.style.transform = `translate3d(${Math.round(win.x)}px, ${Math.round(win.y)}px, 0)`;
					this.onWindowMove?.(hwnd, win.x, win.y);
				}

				if (win.resizable && bounds.width > 0 && bounds.height > 0) {
					const relX = me.clientX - bounds.left;
					const relY = me.clientY - bounds.top;
					const zone = detectDwmSnapZone(relX, relY, bounds.width, bounds.height);
					if (zone && (zone !== 'maximize' || win.maximizable)) {
						activeSnapZone = zone;
						this.showSnapPreview(zone, relX, relY, win);
					} else if (activeSnapZone !== null) {
						activeSnapZone = null;
						this.hideSnapPreview();
					}
				}
			};
			const onUp = (): void => {
				this.documentRef?.removeEventListener('pointermove', onMove);
				this.documentRef?.removeEventListener('pointerup', onUp);
				this.documentRef?.removeEventListener('pointercancel', onUp);
				this.documentRef?.defaultView?.removeEventListener('blur', onUp);
				if (this.activePointerCleanup === onUp) {
					this.activePointerCleanup = null;
					this.activePointerHwnd = null;
				}
				delete frame.dataset.dragging;
				this.hideClassicDragOutline();
				this.hideSnapPreview();
				if (didDrag && useOutline && this.windows.has(hwnd)) {
					win.x = pendingX;
					win.y = pendingY;
					frame.style.transform = `translate3d(${Math.round(win.x)}px, ${Math.round(win.y)}px, 0)`;
					this.onWindowMove?.(hwnd, win.x, win.y);
				}
				if (didDrag && activeSnapZone && this.windows.has(hwnd)) {
					if (!win.preSnapBounds) {
						win.preSnapBounds = preDragBounds;
					}
					this.snapWindow(hwnd, activeSnapZone);
				}
			};
			this.activePointerCleanup?.();
			this.activePointerHwnd = hwnd;
			this.activePointerCleanup = onUp;
			this.documentRef?.addEventListener('pointermove', onMove);
			this.documentRef?.addEventListener('pointerup', onUp);
			this.documentRef?.addEventListener('pointercancel', onUp);
			this.documentRef?.defaultView?.addEventListener('blur', onUp);
		});

		// 8-direction resize handles
		frame.addEventListener('pointerdown', (ev) => {
			const pe = ev as PointerEvent;
			const target = pe.target as HTMLElement | null;
			const dir = target?.dataset?.resizeDir;
			if (!dir) {
				return;
			}
			const win = this.windows.get(hwnd);
			if (!win || !win.resizable || win.maximized) {
				return;
			}
			ev.stopPropagation();
			this.hideSnapLayouts();
			const useOutline = this.isClassicOutlineProfile(win.styleProfile ?? this.profile);
			frame.dataset.resizing = 'true';
			const startX = pe.clientX;
			const startY = pe.clientY;
			const origX = win.x;
			const origY = win.y;
			const origW = win.width;
			const origH = win.height;
			const frameRect =
				typeof frame.getBoundingClientRect === 'function'
					? frame.getBoundingClientRect()
					: { left: origX, top: origY, width: origW, height: origH };
			let pendingX = origX;
			let pendingY = origY;
			let pendingW = origW;
			let pendingH = origH;
			let didResize = false;
			const minW = 160;
			const minH = 100;

			const onMove = (moveEv: Event): void => {
				const me = moveEv as PointerEvent;
				const dx = me.clientX - startX;
				const dy = me.clientY - startY;
				let nx = origX;
				let ny = origY;
				let nw = origW;
				let nh = origH;
				if (dir.includes('e')) {
					nw = Math.max(minW, origW + dx);
				}
				if (dir.includes('s')) {
					nh = Math.max(minH, origH + dy);
				}
				if (dir.includes('w')) {
					nw = Math.max(minW, origW - dx);
					nx = origX + (origW - nw);
				}
				if (dir.includes('n')) {
					nh = Math.max(minH, origH - dy);
					ny = origY + (origH - nh);
				}
				if (win.snapZone) {
					win.snapZone = null;
					win.preSnapBounds = null;
					frame.dataset.snapped = 'false';
				}
				didResize = true;
				pendingX = nx;
				pendingY = ny;
				pendingW = nw;
				pendingH = nh;
				if (useOutline) {
					this.showClassicDragOutline(
						frameRect.left + (nx - origX),
						frameRect.top + (ny - origY),
						nw,
						nh,
					);
				} else {
					win.x = nx;
					win.y = ny;
					win.width = nw;
					win.height = nh;
					frame.style.transform = `translate3d(${Math.round(nx)}px, ${Math.round(ny)}px, 0)`;
					frame.style.width = `${Math.round(nw)}px`;
					frame.style.height = `${Math.round(nh)}px`;
					this.onWindowResize?.(hwnd, nx, ny, nw, nh);
				}
			};
			const onUp = (): void => {
				delete frame.dataset.resizing;
				this.hideClassicDragOutline();
				if (didResize && useOutline && this.windows.has(hwnd)) {
					win.x = pendingX;
					win.y = pendingY;
					win.width = pendingW;
					win.height = pendingH;
					frame.style.transform = `translate3d(${Math.round(pendingX)}px, ${Math.round(pendingY)}px, 0)`;
					frame.style.width = `${Math.round(pendingW)}px`;
					frame.style.height = `${Math.round(pendingH)}px`;
					this.onWindowResize?.(hwnd, pendingX, pendingY, pendingW, pendingH);
				}
				this.documentRef?.removeEventListener('pointermove', onMove);
				this.documentRef?.removeEventListener('pointerup', onUp);
				this.documentRef?.removeEventListener('pointercancel', onUp);
				this.documentRef?.defaultView?.removeEventListener('blur', onUp);
				if (this.activePointerCleanup === onUp) {
					this.activePointerCleanup = null;
					this.activePointerHwnd = null;
				}
			};
			this.activePointerCleanup?.();
			this.activePointerHwnd = hwnd;
			this.activePointerCleanup = onUp;
			this.documentRef?.addEventListener('pointermove', onMove);
			this.documentRef?.addEventListener('pointerup', onUp);
			this.documentRef?.addEventListener('pointercancel', onUp);
			this.documentRef?.defaultView?.addEventListener('blur', onUp);
		});
	}

	private isClassicOutlineProfile(profile: DwmStyleProfile): boolean {
		return profile === 'classic95' || profile === 'classic98' || profile === 'classic2k';
	}

	private showClassicDragOutline(left: number, top: number, width: number, height: number): void {
		const doc = this.documentRef;
		if (!doc || !doc.body) return;
		if (!this.dragOutlineEl) {
			const outline = doc.createElement('div');
			outline.className = 'w32-dwm-classic-drag-outline';
			outline.style.position = 'fixed';
			outline.style.zIndex = '2147483000';
			outline.style.pointerEvents = 'none';
			outline.style.boxSizing = 'border-box';
			outline.style.border = '3px dotted rgba(255, 255, 255, 0.95)';
			outline.style.outline = '1px solid rgba(0, 0, 0, 0.85)';
			outline.style.mixBlendMode = 'difference';
			doc.body.appendChild(outline);
			this.dragOutlineEl = outline;
		}
		this.dragOutlineEl.style.left = `${Math.round(left)}px`;
		this.dragOutlineEl.style.top = `${Math.round(top)}px`;
		this.dragOutlineEl.style.width = `${Math.max(40, Math.round(width))}px`;
		this.dragOutlineEl.style.height = `${Math.max(24, Math.round(height))}px`;
	}

	private hideClassicDragOutline(): void {
		if (this.dragOutlineEl) {
			this.dragOutlineEl.remove();
			this.dragOutlineEl = null;
		}
	}
}
