// Per-edition pixel-parity window chrome for vibeBox in-VM app overlay windows.
// Supports all 16 Windows eras from Windows 1.01 through Windows 11 with inline
// pixel-art SVG button glyphs and authentic pre-Win95 system menu behavior.

export type OverlayChromeEra =
	| 'win101'
	| 'win203'
	| 'win30'
	| 'win31'
	| 'winnt31'
	| 'winnt35'
	| 'win95'
	| 'winnt4'
	| 'win98'
	| 'winme'
	| 'win2k'
	| 'winxp'
	| 'win7'
	| 'win81'
	| 'win10'
	| 'win11';

export const OVERLAY_CHROME_ERAS: readonly OverlayChromeEra[] = [
	'win101',
	'win203',
	'win30',
	'win31',
	'winnt31',
	'winnt35',
	'win95',
	'winnt4',
	'win98',
	'winme',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
];

export interface OverlayChromeSpec {
	readonly era: OverlayChromeEra;
	readonly hasAppIcon: boolean;
	readonly hasSystemMenuBox: boolean;
	readonly hasCloseButton: boolean;
	readonly centerTitle: boolean;
	readonly titlebarHeight: number;
	readonly borderWidth: number;
	readonly systemMenuGlyph: string;
	readonly minGlyph: string;
	readonly maxGlyph: string;
	readonly restoreGlyph: string;
	readonly closeGlyph: string;
}

function svgDataUri(body: string, width: number, height: number): string {
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges">${body}</svg>`;
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

// Pre-Win95 system menu box glyph: horizontal bar with 1px black outline and 1px shadow.
const GLYPH_SYS_MENU_FLAT = svgDataUri(
	'<rect x="2" y="7" width="12" height="3" fill="#000000"/>' +
		'<rect x="2" y="6" width="11" height="3" fill="#ffffff" stroke="#000000" stroke-width="1"/>' +
		'<rect x="3" y="7" width="9" height="1" fill="#ffffff"/>',
	16,
	16,
);

const GLYPH_SYS_MENU_3X = svgDataUri(
	'<rect x="3" y="7" width="11" height="3" fill="#000000"/>' +
		'<rect x="2" y="6" width="11" height="3" fill="#c0c0c0" stroke="#000000" stroke-width="1"/>' +
		'<rect x="3" y="7" width="9" height="1" fill="#c0c0c0"/>',
	16,
	16,
);

// Win 1.01 / 2.03 vertical arrow glyphs matching the flat white [down] and [up] boxes.
const GLYPH_WIN2_MIN = svgDataUri(
	'<rect x="7" y="2" width="2" height="6" fill="#000000"/>' +
		'<rect x="4" y="8" width="8" height="1" fill="#000000"/>' +
		'<rect x="5" y="9" width="6" height="1" fill="#000000"/>' +
		'<rect x="6" y="10" width="4" height="1" fill="#000000"/>' +
		'<rect x="7" y="11" width="2" height="1" fill="#000000"/>',
	16,
	16,
);

const GLYPH_WIN2_MAX = svgDataUri(
	'<rect x="7" y="3" width="2" height="1" fill="#000000"/>' +
		'<rect x="6" y="4" width="4" height="1" fill="#000000"/>' +
		'<rect x="5" y="5" width="6" height="1" fill="#000000"/>' +
		'<rect x="4" y="6" width="8" height="1" fill="#000000"/>' +
		'<rect x="7" y="7" width="2" height="6" fill="#000000"/>',
	16,
	16,
);

const GLYPH_WIN2_RESTORE = svgDataUri(
	'<rect x="7" y="1" width="2" height="1" fill="#000000"/>' +
		'<rect x="6" y="2" width="4" height="1" fill="#000000"/>' +
		'<rect x="5" y="3" width="6" height="1" fill="#000000"/>' +
		'<rect x="4" y="4" width="8" height="1" fill="#000000"/>' +
		'<rect x="7" y="5" width="2" height="5" fill="#000000"/>' +
		'<rect x="4" y="10" width="8" height="1" fill="#000000"/>' +
		'<rect x="5" y="11" width="6" height="1" fill="#000000"/>' +
		'<rect x="6" y="12" width="4" height="1" fill="#000000"/>' +
		'<rect x="7" y="13" width="2" height="1" fill="#000000"/>',
	16,
	16,
);

// Win 3.x / NT 3.x solid triangle caption buttons.
const GLYPH_WIN3_MIN = svgDataUri(
	'<rect x="4" y="6" width="8" height="1" fill="#000000"/>' +
		'<rect x="5" y="7" width="6" height="1" fill="#000000"/>' +
		'<rect x="6" y="8" width="4" height="1" fill="#000000"/>' +
		'<rect x="7" y="9" width="2" height="1" fill="#000000"/>',
	16,
	16,
);

const GLYPH_WIN3_MAX = svgDataUri(
	'<rect x="7" y="5" width="2" height="1" fill="#000000"/>' +
		'<rect x="6" y="6" width="4" height="1" fill="#000000"/>' +
		'<rect x="5" y="7" width="6" height="1" fill="#000000"/>' +
		'<rect x="4" y="8" width="8" height="1" fill="#000000"/>',
	16,
	16,
);

const GLYPH_WIN3_RESTORE = svgDataUri(
	'<rect x="7" y="2" width="2" height="1" fill="#000000"/>' +
		'<rect x="6" y="3" width="4" height="1" fill="#000000"/>' +
		'<rect x="5" y="4" width="6" height="1" fill="#000000"/>' +
		'<rect x="4" y="5" width="8" height="1" fill="#000000"/>' +
		'<rect x="4" y="9" width="8" height="1" fill="#000000"/>' +
		'<rect x="5" y="10" width="6" height="1" fill="#000000"/>' +
		'<rect x="6" y="11" width="4" height="1" fill="#000000"/>' +
		'<rect x="7" y="12" width="2" height="1" fill="#000000"/>',
	16,
	16,
);

// Win 95/98/ME/NT4/2000 classic pixel glyphs (12x10).
const GLYPH_WIN9X_MIN = svgDataUri('<rect x="2" y="7" width="6" height="2" fill="#000000"/>', 12, 10);

const GLYPH_WIN9X_MAX = svgDataUri(
	'<rect x="1" y="1" width="9" height="2" fill="#000000"/>' +
		'<rect x="1" y="3" width="1" height="5" fill="#000000"/>' +
		'<rect x="9" y="3" width="1" height="5" fill="#000000"/>' +
		'<rect x="1" y="8" width="9" height="1" fill="#000000"/>',
	12,
	10,
);

const GLYPH_WIN9X_RESTORE = svgDataUri(
	'<rect x="4" y="1" width="6" height="2" fill="#000000"/>' +
		'<rect x="9" y="3" width="1" height="3" fill="#000000"/>' +
		'<rect x="7" y="5" width="2" height="1" fill="#000000"/>' +
		'<rect x="1" y="3" width="6" height="2" fill="#000000"/>' +
		'<rect x="1" y="5" width="1" height="3" fill="#000000"/>' +
		'<rect x="6" y="5" width="1" height="3" fill="#000000"/>' +
		'<rect x="1" y="8" width="6" height="1" fill="#000000"/>',
	12,
	10,
);

const GLYPH_WIN9X_CLOSE = svgDataUri(
	'<rect x="2" y="1" width="2" height="1" fill="#000000"/>' +
		'<rect x="3" y="2" width="2" height="1" fill="#000000"/>' +
		'<rect x="4" y="3" width="2" height="1" fill="#000000"/>' +
		'<rect x="5" y="4" width="2" height="1" fill="#000000"/>' +
		'<rect x="6" y="5" width="2" height="1" fill="#000000"/>' +
		'<rect x="7" y="6" width="2" height="1" fill="#000000"/>' +
		'<rect x="8" y="7" width="2" height="1" fill="#000000"/>' +
		'<rect x="8" y="1" width="2" height="1" fill="#000000"/>' +
		'<rect x="7" y="2" width="2" height="1" fill="#000000"/>' +
		'<rect x="6" y="3" width="2" height="1" fill="#000000"/>' +
		'<rect x="4" y="5" width="2" height="1" fill="#000000"/>' +
		'<rect x="3" y="6" width="2" height="1" fill="#000000"/>' +
		'<rect x="2" y="7" width="2" height="1" fill="#000000"/>',
	12,
	10,
);

// WinXP Luna Blue white caption glyphs (13x13).
const GLYPH_XP_MIN = svgDataUri('<rect x="2" y="8" width="7" height="3" fill="#ffffff"/>', 13, 13);

const GLYPH_XP_MAX = svgDataUri(
	'<rect x="2" y="2" width="9" height="3" fill="#ffffff"/>' +
		'<rect x="2" y="5" width="2" height="5" fill="#ffffff"/>' +
		'<rect x="9" y="5" width="2" height="5" fill="#ffffff"/>' +
		'<rect x="2" y="10" width="9" height="1" fill="#ffffff"/>',
	13,
	13,
);

const GLYPH_XP_RESTORE = svgDataUri(
	'<rect x="4" y="1" width="7" height="2" fill="#ffffff"/>' +
		'<rect x="10" y="3" width="1" height="5" fill="#ffffff"/>' +
		'<rect x="8" y="7" width="2" height="1" fill="#ffffff"/>' +
		'<rect x="2" y="4" width="6" height="2" fill="#ffffff"/>' +
		'<rect x="2" y="6" width="1" height="4" fill="#ffffff"/>' +
		'<rect x="7" y="6" width="1" height="4" fill="#ffffff"/>' +
		'<rect x="2" y="10" width="6" height="1" fill="#ffffff"/>',
	13,
	13,
);

const GLYPH_XP_CLOSE = svgDataUri(
	'<path d="M2.5 2.5L10.5 10.5M10.5 2.5L2.5 10.5" stroke="#ffffff" stroke-width="2.2" stroke-linecap="square"/>',
	13,
	13,
);

// Win7 Aero Glass glyphs with subtle dark edge for contrast on translucent chrome.
const GLYPH_WIN7_MIN = svgDataUri(
	'<rect x="2" y="7" width="9" height="4" fill="rgba(0,0,0,0.45)"/>' +
		'<rect x="3" y="8" width="7" height="2" fill="#ffffff"/>',
	13,
	13,
);

const GLYPH_WIN7_MAX = svgDataUri(
	'<rect x="1" y="1" width="11" height="10" fill="rgba(0,0,0,0.42)"/>' +
		'<rect x="2" y="2" width="9" height="2" fill="#ffffff"/>' +
		'<rect x="2" y="4" width="1" height="5" fill="#ffffff"/>' +
		'<rect x="10" y="4" width="1" height="5" fill="#ffffff"/>' +
		'<rect x="2" y="9" width="9" height="1" fill="#ffffff"/>' +
		'<rect x="3" y="4" width="7" height="5" fill="rgba(0,0,0,0.18)"/>',
	13,
	13,
);

const GLYPH_WIN7_RESTORE = svgDataUri(
	'<rect x="4" y="1" width="7" height="2" fill="#ffffff" stroke="rgba(0,0,0,0.42)" stroke-width="0.6"/>' +
		'<rect x="10" y="3" width="1" height="5" fill="#ffffff"/>' +
		'<rect x="2" y="4" width="7" height="2" fill="#ffffff" stroke="rgba(0,0,0,0.42)" stroke-width="0.6"/>' +
		'<rect x="2" y="6" width="1" height="4" fill="#ffffff"/>' +
		'<rect x="8" y="6" width="1" height="4" fill="#ffffff"/>' +
		'<rect x="2" y="10" width="7" height="1" fill="#ffffff"/>',
	13,
	13,
);

const GLYPH_WIN7_CLOSE = svgDataUri(
	'<path d="M2.5 2.5L10.5 10.5M10.5 2.5L2.5 10.5" stroke="rgba(0,0,0,0.45)" stroke-width="3" stroke-linecap="square"/>' +
		'<path d="M2.5 2.5L10.5 10.5M10.5 2.5L2.5 10.5" stroke="#ffffff" stroke-width="1.8" stroke-linecap="square"/>',
	13,
	13,
);

// Win8.1 / Win10 / Win11 flat thin geometric glyphs (12x12).
const GLYPH_MODERN_MIN = svgDataUri('<rect x="1" y="6" width="10" height="1" fill="#000000"/>', 12, 12);

const GLYPH_MODERN_MAX = svgDataUri(
	'<rect x="1" y="1" width="10" height="1" fill="#000000"/>' +
		'<rect x="1" y="2" width="1" height="8" fill="#000000"/>' +
		'<rect x="10" y="2" width="1" height="8" fill="#000000"/>' +
		'<rect x="1" y="10" width="10" height="1" fill="#000000"/>',
	12,
	12,
);

const GLYPH_MODERN_RESTORE = svgDataUri(
	'<rect x="3" y="1" width="8" height="1" fill="#000000"/>' +
		'<rect x="10" y="2" width="1" height="7" fill="#000000"/>' +
		'<rect x="9" y="8" width="1" height="1" fill="#000000"/>' +
		'<rect x="1" y="3" width="8" height="1" fill="#000000"/>' +
		'<rect x="1" y="4" width="1" height="6" fill="#000000"/>' +
		'<rect x="8" y="4" width="1" height="6" fill="#000000"/>' +
		'<rect x="1" y="10" width="8" height="1" fill="#000000"/>',
	12,
	12,
);

const GLYPH_MODERN_CLOSE = svgDataUri(
	'<path d="M1.5 1.5L10.5 10.5M10.5 1.5L1.5 10.5" stroke="#000000" stroke-width="1.2"/>',
	12,
	12,
);

const GLYPH_WIN81_CLOSE = svgDataUri(
	'<path d="M1.5 1.5L10.5 10.5M10.5 1.5L1.5 10.5" stroke="#ffffff" stroke-width="1.4"/>',
	12,
	12,
);

const CHROME_SPECS: Readonly<Record<OverlayChromeEra, OverlayChromeSpec>> = {
	win101: {
		era: 'win101',
		hasAppIcon: false,
		hasSystemMenuBox: true,
		hasCloseButton: false,
		centerTitle: true,
		titlebarHeight: 18,
		borderWidth: 1,
		systemMenuGlyph: GLYPH_SYS_MENU_FLAT,
		minGlyph: GLYPH_WIN2_MIN,
		maxGlyph: GLYPH_WIN2_MAX,
		restoreGlyph: GLYPH_WIN2_RESTORE,
		closeGlyph: '',
	},
	win203: {
		era: 'win203',
		hasAppIcon: false,
		hasSystemMenuBox: true,
		hasCloseButton: false,
		centerTitle: true,
		titlebarHeight: 19,
		borderWidth: 4,
		systemMenuGlyph: GLYPH_SYS_MENU_FLAT,
		minGlyph: GLYPH_WIN2_MIN,
		maxGlyph: GLYPH_WIN2_MAX,
		restoreGlyph: GLYPH_WIN2_RESTORE,
		closeGlyph: '',
	},
	win30: {
		era: 'win30',
		hasAppIcon: false,
		hasSystemMenuBox: true,
		hasCloseButton: false,
		centerTitle: true,
		titlebarHeight: 19,
		borderWidth: 3,
		systemMenuGlyph: GLYPH_SYS_MENU_3X,
		minGlyph: GLYPH_WIN3_MIN,
		maxGlyph: GLYPH_WIN3_MAX,
		restoreGlyph: GLYPH_WIN3_RESTORE,
		closeGlyph: '',
	},
	win31: {
		era: 'win31',
		hasAppIcon: false,
		hasSystemMenuBox: true,
		hasCloseButton: false,
		centerTitle: true,
		titlebarHeight: 19,
		borderWidth: 3,
		systemMenuGlyph: GLYPH_SYS_MENU_3X,
		minGlyph: GLYPH_WIN3_MIN,
		maxGlyph: GLYPH_WIN3_MAX,
		restoreGlyph: GLYPH_WIN3_RESTORE,
		closeGlyph: '',
	},
	winnt31: {
		era: 'winnt31',
		hasAppIcon: false,
		hasSystemMenuBox: true,
		hasCloseButton: false,
		centerTitle: true,
		titlebarHeight: 19,
		borderWidth: 3,
		systemMenuGlyph: GLYPH_SYS_MENU_3X,
		minGlyph: GLYPH_WIN3_MIN,
		maxGlyph: GLYPH_WIN3_MAX,
		restoreGlyph: GLYPH_WIN3_RESTORE,
		closeGlyph: '',
	},
	winnt35: {
		era: 'winnt35',
		hasAppIcon: false,
		hasSystemMenuBox: true,
		hasCloseButton: false,
		centerTitle: true,
		titlebarHeight: 19,
		borderWidth: 3,
		systemMenuGlyph: GLYPH_SYS_MENU_3X,
		minGlyph: GLYPH_WIN3_MIN,
		maxGlyph: GLYPH_WIN3_MAX,
		restoreGlyph: GLYPH_WIN3_RESTORE,
		closeGlyph: '',
	},
	win95: {
		era: 'win95',
		hasAppIcon: true,
		hasSystemMenuBox: false,
		hasCloseButton: true,
		centerTitle: false,
		titlebarHeight: 18,
		borderWidth: 3,
		systemMenuGlyph: '',
		minGlyph: GLYPH_WIN9X_MIN,
		maxGlyph: GLYPH_WIN9X_MAX,
		restoreGlyph: GLYPH_WIN9X_RESTORE,
		closeGlyph: GLYPH_WIN9X_CLOSE,
	},
	winnt4: {
		era: 'winnt4',
		hasAppIcon: true,
		hasSystemMenuBox: false,
		hasCloseButton: true,
		centerTitle: false,
		titlebarHeight: 18,
		borderWidth: 3,
		systemMenuGlyph: '',
		minGlyph: GLYPH_WIN9X_MIN,
		maxGlyph: GLYPH_WIN9X_MAX,
		restoreGlyph: GLYPH_WIN9X_RESTORE,
		closeGlyph: GLYPH_WIN9X_CLOSE,
	},
	win98: {
		era: 'win98',
		hasAppIcon: true,
		hasSystemMenuBox: false,
		hasCloseButton: true,
		centerTitle: false,
		titlebarHeight: 18,
		borderWidth: 3,
		systemMenuGlyph: '',
		minGlyph: GLYPH_WIN9X_MIN,
		maxGlyph: GLYPH_WIN9X_MAX,
		restoreGlyph: GLYPH_WIN9X_RESTORE,
		closeGlyph: GLYPH_WIN9X_CLOSE,
	},
	winme: {
		era: 'winme',
		hasAppIcon: true,
		hasSystemMenuBox: false,
		hasCloseButton: true,
		centerTitle: false,
		titlebarHeight: 18,
		borderWidth: 3,
		systemMenuGlyph: '',
		minGlyph: GLYPH_WIN9X_MIN,
		maxGlyph: GLYPH_WIN9X_MAX,
		restoreGlyph: GLYPH_WIN9X_RESTORE,
		closeGlyph: GLYPH_WIN9X_CLOSE,
	},
	win2k: {
		era: 'win2k',
		hasAppIcon: true,
		hasSystemMenuBox: false,
		hasCloseButton: true,
		centerTitle: false,
		titlebarHeight: 18,
		borderWidth: 3,
		systemMenuGlyph: '',
		minGlyph: GLYPH_WIN9X_MIN,
		maxGlyph: GLYPH_WIN9X_MAX,
		restoreGlyph: GLYPH_WIN9X_RESTORE,
		closeGlyph: GLYPH_WIN9X_CLOSE,
	},
	winxp: {
		era: 'winxp',
		hasAppIcon: true,
		hasSystemMenuBox: false,
		hasCloseButton: true,
		centerTitle: false,
		titlebarHeight: 26,
		borderWidth: 3,
		systemMenuGlyph: '',
		minGlyph: GLYPH_XP_MIN,
		maxGlyph: GLYPH_XP_MAX,
		restoreGlyph: GLYPH_XP_RESTORE,
		closeGlyph: GLYPH_XP_CLOSE,
	},
	win7: {
		era: 'win7',
		hasAppIcon: true,
		hasSystemMenuBox: false,
		hasCloseButton: true,
		centerTitle: false,
		titlebarHeight: 28,
		borderWidth: 5,
		systemMenuGlyph: '',
		minGlyph: GLYPH_WIN7_MIN,
		maxGlyph: GLYPH_WIN7_MAX,
		restoreGlyph: GLYPH_WIN7_RESTORE,
		closeGlyph: GLYPH_WIN7_CLOSE,
	},
	win81: {
		era: 'win81',
		hasAppIcon: true,
		hasSystemMenuBox: false,
		hasCloseButton: true,
		centerTitle: true,
		titlebarHeight: 26,
		borderWidth: 4,
		systemMenuGlyph: '',
		minGlyph: GLYPH_MODERN_MIN,
		maxGlyph: GLYPH_MODERN_MAX,
		restoreGlyph: GLYPH_MODERN_RESTORE,
		closeGlyph: GLYPH_WIN81_CLOSE,
	},
	win10: {
		era: 'win10',
		hasAppIcon: true,
		hasSystemMenuBox: false,
		hasCloseButton: true,
		centerTitle: false,
		titlebarHeight: 30,
		borderWidth: 1,
		systemMenuGlyph: '',
		minGlyph: GLYPH_MODERN_MIN,
		maxGlyph: GLYPH_MODERN_MAX,
		restoreGlyph: GLYPH_MODERN_RESTORE,
		closeGlyph: GLYPH_MODERN_CLOSE,
	},
	win11: {
		era: 'win11',
		hasAppIcon: true,
		hasSystemMenuBox: false,
		hasCloseButton: true,
		centerTitle: false,
		titlebarHeight: 32,
		borderWidth: 1,
		systemMenuGlyph: '',
		minGlyph: GLYPH_MODERN_MIN,
		maxGlyph: GLYPH_MODERN_MAX,
		restoreGlyph: GLYPH_MODERN_RESTORE,
		closeGlyph: GLYPH_MODERN_CLOSE,
	},
};

export function resolveOverlayEra(presetKey: string | undefined): OverlayChromeEra {
	if (!presetKey) return 'winxp';
	const raw = presetKey.trim().toLowerCase().replace(/_/g, '-');
	if (!raw) return 'winxp';

	// Check specific multi-digit and NT releases before shorter family prefixes so
	// win101 never collides with win10 and winnt351 never collides with win31.
	if (raw.includes('win101') || /\bwin1\.0\d?\b/.test(raw) || /\bwin1(?!\d)/.test(raw) || /windows\s*1(?:\.0\d?)?(?!\d)/.test(raw)) {
		return 'win101';
	}
	if (raw.includes('win203') || /\bwin2\.0\d?\b/.test(raw) || /\bwin2(?!\d|k)/.test(raw) || /windows\s*2(?:\.0\d?)?(?!\d)/.test(raw)) {
		return 'win203';
	}
	if (
		raw.includes('winnt351') ||
		raw.includes('winnt35') ||
		raw.includes('nt351') ||
		raw.includes('nt35') ||
		/windows\s*nt\s*3\.5/.test(raw) ||
		/\bnt\s*3\.5/.test(raw)
	) {
		return 'winnt35';
	}
	if (
		raw.includes('winnt31') ||
		raw.includes('nt31') ||
		/windows\s*nt\s*3\.1/.test(raw) ||
		/\bnt\s*3\.1/.test(raw)
	) {
		return 'winnt31';
	}
	if (
		raw.includes('winnt4') ||
		raw.includes('nt40') ||
		/\bnt4\b/.test(raw) ||
		/windows\s*nt\s*4/.test(raw) ||
		/\bnt\s*4\.0/.test(raw)
	) {
		return 'winnt4';
	}
	if (raw.includes('win311') || raw.includes('win31') || raw.includes('3.11') || /windows\s*3\.1/.test(raw)) {
		return 'win31';
	}
	if (raw.includes('win30') || /windows\s*3\.0/.test(raw)) {
		return 'win30';
	}
	if (raw.includes('win11') || raw.includes('tiny11') || /windows\s*11(?!\d)/.test(raw)) {
		return 'win11';
	}
	if (/win10(?!\d)/.test(raw) || raw.includes('tiny10') || /windows\s*10(?!\d)/.test(raw)) {
		return 'win10';
	}
	if (
		raw.includes('win81') ||
		raw.includes('win8.1') ||
		raw.includes('tiny81') ||
		/windows\s*8\.1/.test(raw) ||
		/windows\s*8(?!\d)/.test(raw) ||
		/\bwin8(?!\d)/.test(raw)
	) {
		return 'win81';
	}
	if (raw.includes('win7') || raw.includes('tiny7') || /windows\s*7(?!\d)/.test(raw)) {
		return 'win7';
	}
	if (raw.includes('win2k') || raw.includes('win2000') || /windows\s*2000/.test(raw)) {
		return 'win2k';
	}
	if (raw.includes('winme') || /windows\s*me\b/.test(raw)) {
		return 'winme';
	}
	if (raw.includes('win98') || /windows\s*98/.test(raw)) {
		return 'win98';
	}
	if (raw.includes('win95') || /windows\s*95/.test(raw)) {
		return 'win95';
	}
	if (raw.includes('winxp') || raw.includes('sandboxp') || raw.includes('reactos') || /windows\s*xp/.test(raw)) {
		return 'winxp';
	}

	return 'winxp';
}

export function getOverlayChromeSpec(era: OverlayChromeEra): OverlayChromeSpec {
	return CHROME_SPECS[era];
}

export const OVERLAY_ERA_CHROME_CSS = `
/* Shared glyph and system menu layout */
.vibebox-invm-ctrl-glyph {
	display: block;
	width: 100%;
	height: 100%;
	object-fit: contain;
	pointer-events: none;
	image-rendering: pixelated;
}
.vibebox-invm-sysmenu-btn {
	flex: 0 0 auto;
	padding: 0;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	border: 0;
	background: transparent;
}
.vibebox-invm-sysmenu {
	position: absolute;
	z-index: 40;
	min-width: 132px;
	padding: 2px 0;
	display: flex;
	flex-direction: column;
	background: #ffffff;
	border: 1px solid #000000;
	color: #000000;
	font-family: "MS Sans Serif", "Microsoft Sans Serif", "Tahoma", sans-serif;
	font-size: 11px;
	line-height: 16px;
	-webkit-font-smoothing: none;
	font-smooth: never;
	user-select: none;
}
.vibebox-invm-sysmenu-item {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 16px;
	width: 100%;
	padding: 1px 10px 1px 14px;
	border: 0;
	background: transparent;
	color: #000000;
	font: inherit;
	text-align: left;
	white-space: nowrap;
}
.vibebox-invm-sysmenu-item:hover:not(:disabled),
.vibebox-invm-sysmenu-item:focus-visible:not(:disabled) {
	background: #0000aa;
	color: #ffffff;
	outline: none;
}
.vibebox-invm-sysmenu-item:disabled {
	color: #808080;
}
.vibebox-invm-sysmenu-sep {
	height: 1px;
	margin: 2px 0;
	background: #000000;
}
.vibebox-invm-sysmenu-shortcut {
	font-size: 10px;
}

/* Windows 1.01: flat 1px black border, #0000aa active / #ffffff inactive, no icon, no close */
.vibebox-invm-window[data-era="win101"] {
	background: #ffffff;
	border: 1px solid #000000;
	border-radius: 0;
	box-shadow: none;
	padding: 0;
	font-family: "MS Sans Serif", "Microsoft Sans Serif", "Tahoma", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.vibebox-invm-window[data-era="win101"] .vibebox-invm-titlebar {
	position: relative;
	height: 18px;
	padding: 0;
	gap: 0;
	background: #0000aa;
	color: #ffffff;
	border-bottom: 1px solid #000000;
	font-weight: 700;
	font-size: 11px;
	line-height: 18px;
}
.vibebox-invm-window[data-era="win101"][data-active="false"] .vibebox-invm-titlebar {
	background: #ffffff;
	color: #000000;
}
.vibebox-invm-window[data-era="win101"] .vibebox-invm-titlebar-icon {
	display: none;
}
.vibebox-invm-window[data-era="win101"] .vibebox-invm-sysmenu-btn {
	width: 22px;
	height: 100%;
	background: #ffffff;
	border-right: 1px solid #000000;
	box-shadow: none;
	border-radius: 0;
}
.vibebox-invm-window[data-era="win101"] .vibebox-invm-sysmenu-btn .vibebox-invm-ctrl-glyph {
	width: 16px;
	height: 16px;
}
.vibebox-invm-window[data-era="win101"] .vibebox-invm-titlebar-text {
	position: absolute;
	left: 24px;
	right: 42px;
	top: 0;
	bottom: 0;
	text-align: center;
	line-height: 18px;
	pointer-events: none;
}
.vibebox-invm-window[data-era="win101"] .vibebox-invm-titlebar-controls {
	margin-left: auto;
	height: 100%;
	gap: 0;
}
.vibebox-invm-window[data-era="win101"] .vibebox-invm-ctrl-btn {
	width: 19px;
	height: 100%;
	border: 0;
	border-left: 1px solid #000000;
	border-radius: 0;
	background: #ffffff;
	box-shadow: none;
	color: #000000;
}
.vibebox-invm-window[data-era="win101"] .vibebox-invm-ctrl-btn:active {
	background: #000000;
	box-shadow: none;
}
.vibebox-invm-window[data-era="win101"] .vibebox-invm-ctrl-btn:active .vibebox-invm-ctrl-glyph {
	filter: invert(1);
}
.vibebox-invm-window[data-era="win101"] .vibebox-invm-ctrl-close {
	display: none;
}
.vibebox-invm-window[data-era="win101"] .vibebox-invm-body {
	margin: 0;
	border: 0;
	background: #ffffff;
}
.vibebox-invm-window[data-era="win101"] .vibebox-invm-resize-handle {
	background: none;
}
.vibebox-invm-sysmenu[data-era="win101"] {
	border: 1px solid #000000;
	box-shadow: none;
	background: #ffffff;
}

/* Windows 2.03: 4px #00ffff sizing frame with 1px black corner ticks, #5555ff active bar with black title pill */
.vibebox-invm-window[data-era="win203"] {
	background: #00ffff;
	background-image:
		linear-gradient(#000000, #000000),
		linear-gradient(#000000, #000000),
		linear-gradient(#000000, #000000),
		linear-gradient(#000000, #000000),
		linear-gradient(#000000, #000000),
		linear-gradient(#000000, #000000),
		linear-gradient(#000000, #000000),
		linear-gradient(#000000, #000000);
	background-repeat: no-repeat;
	background-size:
		1px 4px,
		1px 4px,
		1px 4px,
		1px 4px,
		4px 1px,
		4px 1px,
		4px 1px,
		4px 1px;
	background-position:
		20px 0,
		calc(100% - 20px) 0,
		20px 100%,
		calc(100% - 20px) 100%,
		0 20px,
		100% 20px,
		0 calc(100% - 20px),
		100% calc(100% - 20px);
	border: 1px solid #000000;
	border-radius: 0;
	box-shadow: none;
	padding: 4px;
	font-family: "MS Sans Serif", "Microsoft Sans Serif", "Tahoma", sans-serif;
	font-size: 12px;
	font-weight: 700;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-titlebar {
	position: relative;
	height: 19px;
	padding: 0;
	gap: 0;
	background: #5555ff;
	color: #ffffff;
	border: 1px solid #000000;
	font-family: "MS Sans Serif", "Microsoft Sans Serif", "Tahoma", sans-serif;
	font-weight: 700;
	font-size: 12px;
	line-height: 17px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.vibebox-invm-window[data-era="win203"][data-active="false"] .vibebox-invm-titlebar {
	background: #ffffff;
	color: #000000;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-titlebar-icon {
	display: none;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-sysmenu-btn {
	width: 24px;
	height: 100%;
	background: #ffffff;
	border-right: 1px solid #000000;
	box-shadow: none;
	border-radius: 0;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-sysmenu-btn .vibebox-invm-ctrl-glyph {
	width: 16px;
	height: 16px;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-sysmenu-btn:active {
	background: #000000;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-sysmenu-btn:active .vibebox-invm-ctrl-glyph {
	filter: invert(1);
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-titlebar-text {
	flex: 0 1 auto;
	margin: 0 auto;
	padding: 0 4px;
	max-width: calc(100% - 68px);
	height: 100%;
	background: #000000;
	color: #ffffff;
	text-align: center;
	line-height: 17px;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	pointer-events: none;
}
.vibebox-invm-window[data-era="win203"][data-active="false"] .vibebox-invm-titlebar-text {
	background: transparent;
	color: #000000;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-titlebar-controls {
	margin-left: 0;
	height: 100%;
	gap: 0;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-ctrl-btn {
	width: 20px;
	height: 100%;
	border: 0;
	border-left: 1px solid #000000;
	border-radius: 0;
	background: #ffffff;
	box-shadow: none;
	color: #000000;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph {
	width: 16px;
	height: 16px;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-ctrl-btn:active {
	background: #000000;
	box-shadow: none;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-ctrl-btn:active .vibebox-invm-ctrl-glyph {
	filter: invert(1);
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-ctrl-close {
	display: none;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-body {
	margin: 0;
	border: 1px solid #000000;
	border-top: 0;
	background: #ffffff;
}
.vibebox-invm-window[data-era="win203"] .vibebox-invm-resize-handle {
	background: none;
}
.vibebox-invm-sysmenu[data-era="win203"] {
	border: 1px solid #000000;
	box-shadow: none;
	background: #ffffff;
}

/* Windows 3.0 / 3.1 / NT 3.1 / NT 3.5: 3px #c0c0c0 border with crisp 1px black outer/inner rules */
.vibebox-invm-window[data-era="win30"],
.vibebox-invm-window[data-era="win31"],
.vibebox-invm-window[data-era="winnt31"],
.vibebox-invm-window[data-era="winnt35"] {
	background: #c0c0c0;
	border: 1px solid #000000;
	border-radius: 0;
	box-shadow: none;
	padding: 3px;
	font-family: "MS Sans Serif", "Microsoft Sans Serif", "Tahoma", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-titlebar,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-titlebar,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-titlebar,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-titlebar {
	position: relative;
	height: 19px;
	padding: 0;
	gap: 0;
	background: #000080;
	color: #ffffff;
	border: 1px solid #000000;
	font-weight: 700;
	font-size: 11px;
	line-height: 17px;
}
.vibebox-invm-window[data-era="win30"][data-active="false"] .vibebox-invm-titlebar,
.vibebox-invm-window[data-era="win31"][data-active="false"] .vibebox-invm-titlebar,
.vibebox-invm-window[data-era="winnt31"][data-active="false"] .vibebox-invm-titlebar,
.vibebox-invm-window[data-era="winnt35"][data-active="false"] .vibebox-invm-titlebar {
	background: #ffffff;
	color: #000000;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-titlebar-icon,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-titlebar-icon,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-titlebar-icon,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-titlebar-icon {
	display: none;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-sysmenu-btn,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-sysmenu-btn,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-sysmenu-btn,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-sysmenu-btn {
	width: 19px;
	height: 100%;
	background: #c0c0c0;
	border-right: 1px solid #000000;
	border-radius: 0;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-sysmenu-btn .vibebox-invm-ctrl-glyph,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-sysmenu-btn .vibebox-invm-ctrl-glyph,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-sysmenu-btn .vibebox-invm-ctrl-glyph,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-sysmenu-btn .vibebox-invm-ctrl-glyph {
	width: 16px;
	height: 16px;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-sysmenu-btn:active,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-sysmenu-btn:active,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-sysmenu-btn:active,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-sysmenu-btn:active {
	box-shadow: inset 1px 1px 0 #808080;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-titlebar-text,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-titlebar-text,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-titlebar-text,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-titlebar-text {
	position: absolute;
	left: 22px;
	right: 40px;
	top: 0;
	bottom: 0;
	text-align: center;
	line-height: 17px;
	pointer-events: none;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-titlebar-controls,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-titlebar-controls,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-titlebar-controls,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-titlebar-controls {
	margin-left: auto;
	height: 100%;
	gap: 0;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-ctrl-btn,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-ctrl-btn,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-ctrl-btn,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-ctrl-btn {
	width: 18px;
	height: 100%;
	border: 0;
	border-left: 1px solid #000000;
	border-radius: 0;
	background: #c0c0c0;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
	color: #000000;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph {
	width: 16px;
	height: 16px;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-ctrl-btn:active,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-ctrl-btn:active,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-ctrl-btn:active,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-ctrl-btn:active {
	box-shadow: inset 1px 1px 0 #808080;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-ctrl-close,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-ctrl-close,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-ctrl-close,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-ctrl-close {
	display: none;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-body,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-body,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-body,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-body {
	margin: 0;
	border: 1px solid #000000;
	border-top: 0;
	background: #ffffff;
}
.vibebox-invm-window[data-era="win30"] .vibebox-invm-resize-handle,
.vibebox-invm-window[data-era="win31"] .vibebox-invm-resize-handle,
.vibebox-invm-window[data-era="winnt31"] .vibebox-invm-resize-handle,
.vibebox-invm-window[data-era="winnt35"] .vibebox-invm-resize-handle {
	background: none;
}
.vibebox-invm-sysmenu[data-era="win30"],
.vibebox-invm-sysmenu[data-era="win31"],
.vibebox-invm-sysmenu[data-era="winnt31"],
.vibebox-invm-sysmenu[data-era="winnt35"] {
	border: 1px solid #000000;
	background: #ffffff;
}
.vibebox-invm-sysmenu[data-era="win30"] .vibebox-invm-sysmenu-item:hover:not(:disabled),
.vibebox-invm-sysmenu[data-era="win31"] .vibebox-invm-sysmenu-item:hover:not(:disabled),
.vibebox-invm-sysmenu[data-era="winnt31"] .vibebox-invm-sysmenu-item:hover:not(:disabled),
.vibebox-invm-sysmenu[data-era="winnt35"] .vibebox-invm-sysmenu-item:hover:not(:disabled) {
	background: #000080;
	color: #ffffff;
}

/* Windows 95 and NT 4.0: solid flat #000080 active / #808080 inactive, 3D #c0c0c0 bevel */
.vibebox-invm-window[data-era="win95"],
.vibebox-invm-window[data-era="winnt4"] {
	background: #c0c0c0;
	border: 1px solid #000000;
	border-top-color: #dfdfdf;
	border-left-color: #dfdfdf;
	border-radius: 0;
	padding: 2px;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
	font-family: "MS Sans Serif", "Microsoft Sans Serif", "Tahoma", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.vibebox-invm-window[data-era="win95"] .vibebox-invm-titlebar,
.vibebox-invm-window[data-era="winnt4"] .vibebox-invm-titlebar {
	height: 18px;
	padding: 0 2px;
	gap: 3px;
	background: #000080;
	color: #ffffff;
	border-bottom: 0;
	font-weight: 700;
	font-size: 11px;
	line-height: 18px;
}
.vibebox-invm-window[data-era="win95"][data-active="false"] .vibebox-invm-titlebar,
.vibebox-invm-window[data-era="winnt4"][data-active="false"] .vibebox-invm-titlebar {
	background: #808080;
	color: #c0c0c0;
}
.vibebox-invm-window[data-era="win95"] .vibebox-invm-sysmenu-btn,
.vibebox-invm-window[data-era="winnt4"] .vibebox-invm-sysmenu-btn {
	display: none;
}
.vibebox-invm-window[data-era="win95"] .vibebox-invm-titlebar-icon,
.vibebox-invm-window[data-era="winnt4"] .vibebox-invm-titlebar-icon {
	width: 14px;
	height: 14px;
}
.vibebox-invm-window[data-era="win95"] .vibebox-invm-ctrl-btn,
.vibebox-invm-window[data-era="winnt4"] .vibebox-invm-ctrl-btn {
	width: 16px;
	height: 14px;
	border: 1px solid #000000;
	border-top-color: #ffffff;
	border-left-color: #ffffff;
	border-radius: 0;
	background: #c0c0c0;
	box-shadow: inset -1px -1px 0 #808080;
}
.vibebox-invm-window[data-era="win95"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph,
.vibebox-invm-window[data-era="winnt4"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph {
	width: 12px;
	height: 10px;
}
.vibebox-invm-window[data-era="win95"] .vibebox-invm-ctrl-btn:active,
.vibebox-invm-window[data-era="winnt4"] .vibebox-invm-ctrl-btn:active {
	border-top-color: #000000;
	border-left-color: #000000;
	border-right-color: #ffffff;
	border-bottom-color: #ffffff;
	box-shadow: inset 1px 1px 0 #808080;
}
.vibebox-invm-window[data-era="win95"] .vibebox-invm-body,
.vibebox-invm-window[data-era="winnt4"] .vibebox-invm-body {
	margin: 2px 0 0 0;
	border: 1px solid #808080;
	border-right-color: #ffffff;
	border-bottom-color: #ffffff;
	box-shadow: inset 1px 1px 0 #404040;
}

/* Windows 98: gradient #000080 -> #1084d0 active / #808080 -> #b5b5b5 inactive */
.vibebox-invm-window[data-era="win98"] {
	background: #c0c0c0;
	border: 1px solid #000000;
	border-top-color: #dfdfdf;
	border-left-color: #dfdfdf;
	border-radius: 0;
	padding: 2px;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
	font-family: "MS Sans Serif", "Microsoft Sans Serif", "Tahoma", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.vibebox-invm-window[data-era="win98"] .vibebox-invm-titlebar {
	height: 18px;
	padding: 0 2px;
	gap: 3px;
	background: linear-gradient(90deg, #000080 0%, #1084d0 100%);
	color: #ffffff;
	border-bottom: 0;
	font-weight: 700;
	font-size: 11px;
	line-height: 18px;
}
.vibebox-invm-window[data-era="win98"][data-active="false"] .vibebox-invm-titlebar {
	background: linear-gradient(90deg, #808080 0%, #b5b5b5 100%);
	color: #d4d0c8;
}
.vibebox-invm-window[data-era="win98"] .vibebox-invm-sysmenu-btn {
	display: none;
}
.vibebox-invm-window[data-era="win98"] .vibebox-invm-titlebar-icon {
	width: 14px;
	height: 14px;
}
.vibebox-invm-window[data-era="win98"] .vibebox-invm-ctrl-btn {
	width: 16px;
	height: 14px;
	border: 1px solid #000000;
	border-top-color: #ffffff;
	border-left-color: #ffffff;
	border-radius: 0;
	background: #c0c0c0;
	box-shadow: inset -1px -1px 0 #808080;
}
.vibebox-invm-window[data-era="win98"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph {
	width: 12px;
	height: 10px;
}
.vibebox-invm-window[data-era="win98"] .vibebox-invm-ctrl-btn:active {
	border-top-color: #000000;
	border-left-color: #000000;
	border-right-color: #ffffff;
	border-bottom-color: #ffffff;
	box-shadow: inset 1px 1px 0 #808080;
}
.vibebox-invm-window[data-era="win98"] .vibebox-invm-body {
	margin: 2px 0 0 0;
	border: 1px solid #808080;
	border-right-color: #ffffff;
	border-bottom-color: #ffffff;
	box-shadow: inset 1px 1px 0 #404040;
}

/* Windows ME and 2000: gradient #0a246a -> #a6caf0 active, #d4d0c8 bevel */
.vibebox-invm-window[data-era="winme"],
.vibebox-invm-window[data-era="win2k"] {
	background: #d4d0c8;
	border: 1px solid #404040;
	border-top-color: #d4d0c8;
	border-left-color: #d4d0c8;
	border-radius: 0;
	padding: 2px;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
	font-family: "Tahoma", "MS Sans Serif", "Microsoft Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.vibebox-invm-window[data-era="winme"] .vibebox-invm-titlebar,
.vibebox-invm-window[data-era="win2k"] .vibebox-invm-titlebar {
	height: 18px;
	padding: 0 2px;
	gap: 3px;
	background: linear-gradient(90deg, #0a246a 0%, #a6caf0 100%);
	color: #ffffff;
	border-bottom: 0;
	font-weight: 700;
	font-size: 11px;
	line-height: 18px;
}
.vibebox-invm-window[data-era="winme"][data-active="false"] .vibebox-invm-titlebar,
.vibebox-invm-window[data-era="win2k"][data-active="false"] .vibebox-invm-titlebar {
	background: linear-gradient(90deg, #808080 0%, #c0c0c0 100%);
	color: #d4d0c8;
}
.vibebox-invm-window[data-era="winme"] .vibebox-invm-sysmenu-btn,
.vibebox-invm-window[data-era="win2k"] .vibebox-invm-sysmenu-btn {
	display: none;
}
.vibebox-invm-window[data-era="winme"] .vibebox-invm-titlebar-icon,
.vibebox-invm-window[data-era="win2k"] .vibebox-invm-titlebar-icon {
	width: 14px;
	height: 14px;
}
.vibebox-invm-window[data-era="winme"] .vibebox-invm-ctrl-btn,
.vibebox-invm-window[data-era="win2k"] .vibebox-invm-ctrl-btn {
	width: 16px;
	height: 14px;
	border: 1px solid #404040;
	border-top-color: #ffffff;
	border-left-color: #ffffff;
	border-radius: 0;
	background: #d4d0c8;
	box-shadow: inset -1px -1px 0 #808080;
}
.vibebox-invm-window[data-era="winme"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph,
.vibebox-invm-window[data-era="win2k"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph {
	width: 12px;
	height: 10px;
}
.vibebox-invm-window[data-era="winme"] .vibebox-invm-ctrl-btn:active,
.vibebox-invm-window[data-era="win2k"] .vibebox-invm-ctrl-btn:active {
	border-top-color: #404040;
	border-left-color: #404040;
	border-right-color: #ffffff;
	border-bottom-color: #ffffff;
	box-shadow: inset 1px 1px 0 #808080;
}
.vibebox-invm-window[data-era="winme"] .vibebox-invm-body,
.vibebox-invm-window[data-era="win2k"] .vibebox-invm-body {
	margin: 2px 0 0 0;
	border: 1px solid #808080;
	border-right-color: #ffffff;
	border-bottom-color: #ffffff;
	box-shadow: inset 1px 1px 0 #404040;
}

/* Windows XP: Luna Blue */
.vibebox-invm-window[data-era="winxp"] {
	background: #ece9d8;
	border: 3px solid #0054e3;
	border-top: 0;
	border-radius: 8px 8px 0 0;
	box-shadow: 0 3px 10px rgba(0, 0, 0, 0.35), inset 1px 0 0 #0831d9, inset -1px 0 0 #0831d9;
	font-family: "Trebuchet MS", Tahoma, sans-serif;
	font-size: 11px;
}
.vibebox-invm-window[data-era="winxp"][data-active="false"] {
	border-color: #7a96df;
	box-shadow: 0 2px 6px rgba(0, 0, 0, 0.2);
}
.vibebox-invm-window[data-era="winxp"] .vibebox-invm-titlebar {
	height: 26px;
	margin: 0 -3px;
	padding: 0 6px;
	gap: 5px;
	border-radius: 8px 8px 0 0;
	border-bottom: 0;
	background: linear-gradient(
		180deg,
		#0058ee 0%,
		#3593ff 8%,
		#288eff 18%,
		#127dff 32%,
		#036ffc 55%,
		#0262ee 78%,
		#0057e5 90%,
		#003dd7 100%
	);
	color: #ffffff;
	font-family: "Trebuchet MS", Tahoma, sans-serif;
	font-size: 13px;
	font-weight: 700;
	line-height: 26px;
	text-shadow: 1px 1px 0 #0a1883;
}
.vibebox-invm-window[data-era="winxp"][data-active="false"] .vibebox-invm-titlebar {
	background: linear-gradient(180deg, #7a96df 0%, #a5bae9 12%, #7d99df 60%, #738fd7 100%);
	color: #e4ecff;
	text-shadow: none;
}
.vibebox-invm-window[data-era="winxp"] .vibebox-invm-sysmenu-btn {
	display: none;
}
.vibebox-invm-window[data-era="winxp"] .vibebox-invm-titlebar-icon {
	width: 16px;
	height: 16px;
}
.vibebox-invm-window[data-era="winxp"] .vibebox-invm-ctrl-btn {
	width: 21px;
	height: 21px;
	border: 1px solid #ffffff;
	border-radius: 3px;
	background: linear-gradient(180deg, #7cb4ff 0%, #3a85f7 38%, #0e5ce6 62%, #0949c9 100%);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.5), 0 0 0 1px #0635a0;
}
.vibebox-invm-window[data-era="winxp"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph {
	width: 13px;
	height: 13px;
}
.vibebox-invm-window[data-era="winxp"] .vibebox-invm-ctrl-btn:hover {
	filter: brightness(1.12);
}
.vibebox-invm-window[data-era="winxp"] .vibebox-invm-ctrl-close {
	background: linear-gradient(180deg, #f3a18f 0%, #e45c3c 38%, #cf2c13 62%, #b5210c 100%);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55), 0 0 0 1px #7d1908;
}
.vibebox-invm-window[data-era="winxp"] .vibebox-invm-body {
	margin: 0;
	border: 0;
	background: #ffffff;
}
.vibebox-invm-window[data-era="winxp"] .vibebox-invm-resize-handle {
	background: none;
}

/* Windows 7: Aero Glass */
.vibebox-invm-window[data-era="win7"] {
	background: rgba(185, 209, 234, 0.88);
	backdrop-filter: blur(8px);
	-webkit-backdrop-filter: blur(8px);
	border: 1px solid rgba(40, 62, 86, 0.65);
	border-radius: 7px;
	padding: 0 5px 5px 5px;
	box-shadow:
		inset 0 0 0 1px rgba(255, 255, 255, 0.72),
		0 8px 24px rgba(0, 0, 0, 0.35);
	font-family: "Segoe UI", Tahoma, sans-serif;
	font-size: 12px;
}
.vibebox-invm-window[data-era="win7"][data-active="false"] {
	background: rgba(215, 228, 242, 0.78);
	box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.5), 0 4px 12px rgba(0, 0, 0, 0.2);
}
.vibebox-invm-window[data-era="win7"] .vibebox-invm-titlebar {
	height: 28px;
	padding: 0 2px 0 4px;
	gap: 5px;
	border-radius: 6px 6px 0 0;
	border-bottom: 0;
	background: linear-gradient(
		180deg,
		rgba(255, 255, 255, 0.55) 0%,
		rgba(185, 209, 234, 0.45) 48%,
		rgba(160, 194, 228, 0.58) 100%
	);
	color: #000000;
	font-family: "Segoe UI", Tahoma, sans-serif;
	font-size: 12px;
	font-weight: 400;
	line-height: 28px;
	text-shadow: 0 0 6px #ffffff, 0 0 3px #ffffff;
}
.vibebox-invm-window[data-era="win7"][data-active="false"] .vibebox-invm-titlebar {
	color: #404040;
	text-shadow: 0 0 4px rgba(255, 255, 255, 0.8);
}
.vibebox-invm-window[data-era="win7"] .vibebox-invm-sysmenu-btn {
	display: none;
}
.vibebox-invm-window[data-era="win7"] .vibebox-invm-titlebar-icon {
	width: 16px;
	height: 16px;
}
.vibebox-invm-window[data-era="win7"] .vibebox-invm-titlebar-controls {
	align-self: flex-start;
	margin-top: -1px;
	gap: 0;
	border: 1px solid rgba(40, 62, 86, 0.65);
	border-top: 0;
	border-radius: 0 0 4px 4px;
	overflow: hidden;
	box-shadow: 0 1px 0 rgba(255, 255, 255, 0.65);
}
.vibebox-invm-window[data-era="win7"] .vibebox-invm-ctrl-btn {
	width: 29px;
	height: 20px;
	border: 0;
	border-right: 1px solid rgba(40, 62, 86, 0.5);
	border-radius: 0;
	background: linear-gradient(
		180deg,
		rgba(255, 255, 255, 0.58) 0%,
		rgba(198, 218, 238, 0.48) 49%,
		rgba(130, 168, 206, 0.52) 51%,
		rgba(182, 209, 236, 0.56) 100%
	);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7);
}
.vibebox-invm-window[data-era="win7"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph {
	width: 13px;
	height: 13px;
}
.vibebox-invm-window[data-era="win7"] .vibebox-invm-ctrl-close {
	width: 49px;
	border-right: 0;
	background: linear-gradient(180deg, #e9a19a 0%, #d46559 48%, #bc3c2d 50%, #cc5446 100%);
}
.vibebox-invm-window[data-era="win7"] .vibebox-invm-ctrl-close:hover {
	background: linear-gradient(180deg, #f5b3aa 0%, #e55846 48%, #d2230f 50%, #df422c 100%);
}
.vibebox-invm-window[data-era="win7"] .vibebox-invm-body {
	margin: 0;
	border: 1px solid rgba(40, 62, 86, 0.65);
	background: #ffffff;
}
.vibebox-invm-window[data-era="win7"] .vibebox-invm-resize-handle {
	background: none;
}

/* Windows 8.1: flat sharp 0px Metro chrome with 4px #6bb3e8 border and centered title */
.vibebox-invm-window[data-era="win81"] {
	background: #6bb3e8;
	border: 1px solid #4a8ec2;
	border-radius: 0;
	padding: 0 4px 4px 4px;
	box-shadow: 0 4px 14px rgba(0, 0, 0, 0.22);
	font-family: "Segoe UI", Tahoma, sans-serif;
	font-size: 12px;
}
.vibebox-invm-window[data-era="win81"][data-active="false"] {
	background: #ebebeb;
	border-color: #c8c8c8;
}
.vibebox-invm-window[data-era="win81"] .vibebox-invm-titlebar {
	position: relative;
	height: 26px;
	padding: 0;
	gap: 4px;
	background: transparent;
	color: #000000;
	border-bottom: 0;
	font-family: "Segoe UI", Tahoma, sans-serif;
	font-size: 12px;
	font-weight: 400;
	line-height: 26px;
}
.vibebox-invm-window[data-era="win81"][data-active="false"] .vibebox-invm-titlebar {
	background: transparent;
	color: #707070;
}
.vibebox-invm-window[data-era="win81"] .vibebox-invm-sysmenu-btn {
	display: none;
}
.vibebox-invm-window[data-era="win81"] .vibebox-invm-titlebar-icon {
	width: 16px;
	height: 16px;
	margin-left: 2px;
}
.vibebox-invm-window[data-era="win81"] .vibebox-invm-titlebar-text {
	position: absolute;
	left: 98px;
	right: 98px;
	top: 0;
	bottom: 0;
	text-align: center;
	line-height: 26px;
	pointer-events: none;
}
.vibebox-invm-window[data-era="win81"] .vibebox-invm-titlebar-controls {
	margin-left: auto;
	align-self: flex-start;
	gap: 1px;
}
.vibebox-invm-window[data-era="win81"] .vibebox-invm-ctrl-btn {
	width: 26px;
	height: 20px;
	border: 0;
	border-radius: 0;
	background: transparent;
	box-shadow: none;
}
.vibebox-invm-window[data-era="win81"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph {
	width: 11px;
	height: 11px;
}
.vibebox-invm-window[data-era="win81"] .vibebox-invm-ctrl-btn:hover {
	background: rgba(255, 255, 255, 0.45);
}
.vibebox-invm-window[data-era="win81"] .vibebox-invm-ctrl-close {
	width: 44px;
	background: #c75050;
}
.vibebox-invm-window[data-era="win81"] .vibebox-invm-ctrl-close:hover {
	background: #e04343;
}
.vibebox-invm-window[data-era="win81"] .vibebox-invm-body {
	margin: 0;
	border: 1px solid rgba(0, 0, 0, 0.14);
	background: #ffffff;
}
.vibebox-invm-window[data-era="win81"] .vibebox-invm-resize-handle {
	background: none;
}

/* Windows 10: crisp 1px #1883d7 border, 0px corners, 30px #ffffff titlebar, 46x30 buttons */
.vibebox-invm-window[data-era="win10"] {
	background: #ffffff;
	border: 1px solid #1883d7;
	border-radius: 0;
	padding: 0;
	box-shadow: 0 8px 28px rgba(0, 0, 0, 0.28);
	font-family: "Segoe UI", Tahoma, sans-serif;
	font-size: 12px;
}
.vibebox-invm-window[data-era="win10"][data-active="false"] {
	border-color: #aaaaaa;
	box-shadow: 0 4px 14px rgba(0, 0, 0, 0.14);
}
.vibebox-invm-window[data-era="win10"] .vibebox-invm-titlebar {
	height: 30px;
	padding: 0 0 0 8px;
	gap: 6px;
	background: #ffffff;
	color: #000000;
	border-bottom: 0;
	font-family: "Segoe UI", Tahoma, sans-serif;
	font-size: 12px;
	font-weight: 400;
	line-height: 30px;
}
.vibebox-invm-window[data-era="win10"][data-active="false"] .vibebox-invm-titlebar {
	background: #ffffff;
	color: #999999;
}
.vibebox-invm-window[data-era="win10"] .vibebox-invm-sysmenu-btn {
	display: none;
}
.vibebox-invm-window[data-era="win10"] .vibebox-invm-titlebar-icon {
	width: 16px;
	height: 16px;
}
.vibebox-invm-window[data-era="win10"] .vibebox-invm-titlebar-controls {
	height: 100%;
	gap: 0;
}
.vibebox-invm-window[data-era="win10"] .vibebox-invm-ctrl-btn {
	width: 46px;
	height: 30px;
	border: 0;
	border-radius: 0;
	background: transparent;
	box-shadow: none;
}
.vibebox-invm-window[data-era="win10"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph {
	width: 10px;
	height: 10px;
}
.vibebox-invm-window[data-era="win10"] .vibebox-invm-ctrl-btn:hover {
	background: #e5e5e5;
}
.vibebox-invm-window[data-era="win10"] .vibebox-invm-ctrl-close:hover {
	background: #e81123;
}
.vibebox-invm-window[data-era="win10"] .vibebox-invm-ctrl-close:hover .vibebox-invm-ctrl-glyph {
	filter: invert(1);
}
.vibebox-invm-window[data-era="win10"] .vibebox-invm-body {
	margin: 0;
	border: 0;
	background: #ffffff;
}
.vibebox-invm-window[data-era="win10"] .vibebox-invm-resize-handle {
	background: none;
}

/* Windows 11: 8px rounded corners, 32px #f3f3f3 Mica titlebar, 46x32 buttons */
.vibebox-invm-window[data-era="win11"] {
	background: #f3f3f3;
	border: 1px solid rgba(0, 0, 0, 0.14);
	border-radius: 8px;
	padding: 0;
	overflow: hidden;
	box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22), 0 0 0 1px rgba(0, 0, 0, 0.06);
	font-family: "Segoe UI Variable", "Segoe UI", Tahoma, sans-serif;
	font-size: 12px;
}
.vibebox-invm-window[data-era="win11"][data-active="false"] {
	box-shadow: 0 6px 18px rgba(0, 0, 0, 0.12);
}
.vibebox-invm-window[data-era="win11"] .vibebox-invm-titlebar {
	height: 32px;
	padding: 0 0 0 10px;
	gap: 8px;
	background: #f3f3f3;
	color: #1a1a1a;
	border-bottom: 0;
	font-family: "Segoe UI Variable", "Segoe UI", Tahoma, sans-serif;
	font-size: 12px;
	font-weight: 400;
	line-height: 32px;
}
.vibebox-invm-window[data-era="win11"][data-active="false"] .vibebox-invm-titlebar {
	background: #f9f9f9;
	color: #777777;
}
.vibebox-invm-window[data-era="win11"] .vibebox-invm-sysmenu-btn {
	display: none;
}
.vibebox-invm-window[data-era="win11"] .vibebox-invm-titlebar-icon {
	width: 16px;
	height: 16px;
}
.vibebox-invm-window[data-era="win11"] .vibebox-invm-titlebar-controls {
	height: 100%;
	gap: 0;
}
.vibebox-invm-window[data-era="win11"] .vibebox-invm-ctrl-btn {
	width: 46px;
	height: 32px;
	border: 0;
	border-radius: 0;
	background: transparent;
	box-shadow: none;
}
.vibebox-invm-window[data-era="win11"] .vibebox-invm-ctrl-btn .vibebox-invm-ctrl-glyph {
	width: 10px;
	height: 10px;
}
.vibebox-invm-window[data-era="win11"] .vibebox-invm-ctrl-btn:hover {
	background: rgba(0, 0, 0, 0.06);
}
.vibebox-invm-window[data-era="win11"] .vibebox-invm-ctrl-close:hover {
	background: #c42b1c;
}
.vibebox-invm-window[data-era="win11"] .vibebox-invm-ctrl-close:hover .vibebox-invm-ctrl-glyph {
	filter: invert(1);
}
.vibebox-invm-window[data-era="win11"] .vibebox-invm-body {
	margin: 0;
	border: 0;
	background: #ffffff;
}
.vibebox-invm-window[data-era="win11"] .vibebox-invm-resize-handle {
	background: none;
}
`;

export interface OverlaySystemMenuCallbacks {
	onRestore?: () => void;
	onMove?: () => void;
	onSize?: () => void;
	onMinimize?: () => void;
	onMaximize?: () => void;
	onClose: () => void;
}

export interface MountOverlaySystemMenuOptions {
	era: OverlayChromeEra;
	windowEl: HTMLElement;
	anchorEl: HTMLElement;
	isMaximized?: () => boolean;
	isMinimized?: () => boolean;
	isResizable?: boolean;
	callbacks: OverlaySystemMenuCallbacks;
	doubleClickMs?: number;
}

export interface OverlaySystemMenuHandle {
	open(): void;
	close(): void;
	toggle(): void;
	isOpen(): boolean;
	dispose(): void;
}

interface SystemMenuItemDef {
	label: string;
	shortcut?: string;
	enabled: boolean;
	action?: () => void;
}

export function mountOverlaySystemMenu(opts: MountOverlaySystemMenuOptions): OverlaySystemMenuHandle {
	const { era, windowEl, anchorEl, callbacks } = opts;
	const doc = windowEl.ownerDocument ?? document;
	const doubleClickMs = opts.doubleClickMs ?? 350;
	let menuEl: HTMLElement | null = null;
	let lastClickAt = 0;
	let closeFiredByClick = false;
	let disposed = false;

	const close = (): void => {
		if (!menuEl) return;
		menuEl.remove();
		menuEl = null;
		anchorEl.setAttribute?.('aria-expanded', 'false');
	};

	const open = (): void => {
		if (disposed) return;
		close();

		const maximized = opts.isMaximized?.() ?? false;
		const minimized = opts.isMinimized?.() ?? false;
		const resizable = opts.isResizable !== false;

		const items: Array<SystemMenuItemDef | 'separator'> = [
			{ label: 'Restore', enabled: maximized || minimized, action: callbacks.onRestore },
			{ label: 'Move', enabled: !maximized && typeof callbacks.onMove === 'function', action: callbacks.onMove },
			{
				label: 'Size',
				enabled: resizable && !maximized && typeof callbacks.onSize === 'function',
				action: callbacks.onSize,
			},
			{ label: 'Minimize', enabled: !minimized && typeof callbacks.onMinimize === 'function', action: callbacks.onMinimize },
			{ label: 'Maximize', enabled: !maximized && typeof callbacks.onMaximize === 'function', action: callbacks.onMaximize },
			'separator',
			{ label: 'Close', shortcut: 'Alt+F4', enabled: true, action: callbacks.onClose },
		];

		const menu = doc.createElement('div');
		menu.className = 'vibebox-invm-sysmenu';
		menu.dataset.era = era;
		menu.setAttribute?.('role', 'menu');

		const spec = getOverlayChromeSpec(era);
		menu.style.left = `${spec.borderWidth}px`;
		menu.style.top = `${spec.borderWidth + spec.titlebarHeight}px`;

		for (const entry of items) {
			if (entry === 'separator') {
				const sep = doc.createElement('div');
				sep.className = 'vibebox-invm-sysmenu-sep';
				sep.setAttribute?.('role', 'separator');
				menu.appendChild(sep);
				continue;
			}
			const btn = doc.createElement('button');
			btn.type = 'button';
			btn.className = 'vibebox-invm-sysmenu-item';
			btn.setAttribute?.('role', 'menuitem');
			btn.disabled = !entry.enabled;

			const labelSpan = doc.createElement('span');
			labelSpan.textContent = entry.label;
			btn.appendChild(labelSpan);

			if (entry.shortcut) {
				const shortcutSpan = doc.createElement('span');
				shortcutSpan.className = 'vibebox-invm-sysmenu-shortcut';
				shortcutSpan.textContent = entry.shortcut;
				btn.appendChild(shortcutSpan);
			}

			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				if (!entry.enabled) return;
				close();
				entry.action?.();
			});
			menu.appendChild(btn);
		}

		windowEl.appendChild(menu);
		menuEl = menu;
		anchorEl.setAttribute?.('aria-expanded', 'true');
	};

	const toggle = (): void => {
		if (menuEl) {
			close();
		} else {
			open();
		}
	};

	const onAnchorPointerDown = (ev: Event): void => {
		ev.stopPropagation();
	};

	const onAnchorClick = (ev: Event): void => {
		ev.stopPropagation();
		if (disposed) return;
		const mouseEv = ev as MouseEvent;
		const now = Date.now();
		if (mouseEv.detail >= 2 || (lastClickAt > 0 && now - lastClickAt <= doubleClickMs)) {
			lastClickAt = 0;
			closeFiredByClick = true;
			close();
			callbacks.onClose();
			return;
		}
		closeFiredByClick = false;
		lastClickAt = now;
		toggle();
	};

	const onAnchorDblClick = (ev: Event): void => {
		ev.stopPropagation();
		if (disposed) return;
		lastClickAt = 0;
		if (closeFiredByClick) {
			closeFiredByClick = false;
			return;
		}
		close();
		callbacks.onClose();
	};

	const onDocPointerDown = (ev: Event): void => {
		if (!menuEl) return;
		const target = ev.target as Node | null;
		if (!target) {
			close();
			return;
		}
		if (menuEl.contains?.(target) || anchorEl.contains?.(target) || target === menuEl || target === anchorEl) {
			return;
		}
		close();
	};

	const onDocKeyDown = (ev: Event): void => {
		if (!menuEl) return;
		const keyEv = ev as KeyboardEvent;
		if (keyEv.key === 'Escape') {
			keyEv.preventDefault?.();
			keyEv.stopPropagation?.();
			close();
			anchorEl.focus?.();
		} else if (keyEv.key === 'F4' && keyEv.altKey) {
			keyEv.preventDefault?.();
			keyEv.stopPropagation?.();
			close();
			callbacks.onClose();
		}
	};

	anchorEl.addEventListener('pointerdown', onAnchorPointerDown);
	anchorEl.addEventListener('click', onAnchorClick);
	anchorEl.addEventListener('dblclick', onAnchorDblClick);
	doc.addEventListener('pointerdown', onDocPointerDown, true);
	doc.addEventListener('keydown', onDocKeyDown, true);

	return {
		open,
		close,
		toggle,
		isOpen: () => menuEl !== null,
		dispose() {
			disposed = true;
			close();
			anchorEl.removeEventListener('pointerdown', onAnchorPointerDown);
			anchorEl.removeEventListener('click', onAnchorClick);
			anchorEl.removeEventListener('dblclick', onAnchorDblClick);
			doc.removeEventListener('pointerdown', onDocPointerDown, true);
			doc.removeEventListener('keydown', onDocKeyDown, true);
		},
	};
}
