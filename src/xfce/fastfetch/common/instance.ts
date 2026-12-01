// fastfetch 2.71.0 src/fastfetch.h, options/*.h and common/FFPlatform.h:
// the per-process instance (config and state).
import type { FFstrbuf } from './FFstrbuf';
import type { FFPercentageTypeFlags } from './percent';

export enum FFLogoType {
	AUTO, BUILTIN, SMALL, FILE, FILE_RAW, DATA, DATA_RAW, COMMAND_RAW, IMAGE_SIXEL, IMAGE_KITTY, IMAGE_KITTY_DIRECT,
	IMAGE_KITTY_ICAT, IMAGE_ITERM, IMAGE_CHAFA, IMAGE_RAW, SPIN, NONE,
}
export enum FFLogoPosition { LEFT, TOP, RIGHT, AUTO }
export enum FFLogoCacheStrategy { ON, OFF, REGEN }
export const FASTFETCH_LOGO_MAX_NAMES = 9;
export const FASTFETCH_LOGO_MAX_COLORS = 9;
export const FF_LOGO_ANIMATION_FRAME_FIRST = 1;
export const FF_LOGO_ANIMATION_FRAME_ANIMATE = 0;

export interface FFOptionsLogoSpin { speedPerFrame: number; speedPerRound: number; tilt: number; angle: number }
export interface FFOptionsLogo {
	source: FFstrbuf;
	type: FFLogoType;
	position: FFLogoPosition;
	spin: FFOptionsLogoSpin;
	colors: FFstrbuf[];
	width: number;
	height: number;
	paddingTop: number;
	paddingLeft: number;
	paddingRight: number;
	paddingBottom: number;
	printRemaining: boolean;
	preserveAspectRatio: boolean;
	cache: FFLogoCacheStrategy;
	animationFrame: number;
}

export enum FFSizeBinaryPrefixType { IEC, SI, JEDEC }
export enum FFTemperatureUnit { DEFAULT, CELSIUS, FAHRENHEIT, KELVIN }
export enum FFSpaceBeforeUnitType { DEFAULT, ALWAYS, NEVER }
export enum FFFractionTrailingZerosType { DEFAULT, ALWAYS, NEVER }
export enum FFModuleKeyType {
	NONE = 0, STRING = 1, ICON = 2, SPACE_SHIFT = 4,
	BOTH_0 = 3, BOTH_1 = 3 | (1 << 4), BOTH = 3 | (1 << 4), BOTH_2 = 3 | (2 << 4), BOTH_3 = 3 | (3 << 4), BOTH_4 = 3 | (4 << 4),
}

export interface FFOptionsDisplay {
	colorKeys: FFstrbuf;
	colorTitle: FFstrbuf;
	colorOutput: FFstrbuf;
	colorSeparator: FFstrbuf;
	brightColor: boolean;
	keyValueSeparator: FFstrbuf;
	stat: number;
	pipe: boolean;
	showErrors: boolean;
	disableLinewrap: boolean;
	durationAbbreviation: boolean;
	durationSpaceBeforeUnit: FFSpaceBeforeUnitType;
	hideCursor: boolean;
	sizeBinaryPrefix: FFSizeBinaryPrefixType;
	sizeNdigits: number;
	sizeMaxPrefix: number;
	sizeSpaceBeforeUnit: FFSpaceBeforeUnitType;
	tempUnit: FFTemperatureUnit;
	tempNdigits: number;
	tempColorGreen: FFstrbuf;
	tempColorYellow: FFstrbuf;
	tempColorRed: FFstrbuf;
	tempSpaceBeforeUnit: FFSpaceBeforeUnitType;
	barCharElapsed: FFstrbuf;
	barCharTotal: FFstrbuf;
	barBorderLeft: FFstrbuf;
	barBorderRight: FFstrbuf;
	barBorderLeftElapsed: FFstrbuf;
	barBorderRightElapsed: FFstrbuf;
	barColorElapsed: FFstrbuf;
	barColorTotal: FFstrbuf;
	barColorBorder: FFstrbuf;
	barWidth: number;
	percentType: FFPercentageTypeFlags;
	percentNdigits: number;
	percentColorGreen: FFstrbuf;
	percentColorYellow: FFstrbuf;
	percentColorRed: FFstrbuf;
	percentSpaceBeforeUnit: FFSpaceBeforeUnitType;
	percentWidth: number;
	noBuffer: boolean;
	keyType: number;
	// the FFModuleDisplayName member: 'en', 'de', 'zh_CN', ...
	keyLanguage: string;
	keyWidth: number;
	keyPaddingLeft: number;
	freqNdigits: number;
	freqSpaceBeforeUnit: FFSpaceBeforeUnitType;
	fractionNdigits: number;
	fractionTrailingZeros: FFFractionTrailingZerosType;
	constants: FFstrbuf[];
}

export enum FFDsForceDrmType { FALSE = 0, TRUE = 1, SYSFS_ONLY = 2 }
export interface FFOptionsGeneral {
	multithreading: boolean;
	processingTimeout: number;
	detectVersion: boolean;
	playerName: FFstrbuf;
	dsForceDrm: FFDsForceDrmType;
}

export interface FFPlatformSysinfo { name: FFstrbuf; release: FFstrbuf; version: FFstrbuf; architecture: FFstrbuf; pageSizeShift: number }
export interface FFPlatform {
	homeDir: FFstrbuf;
	cacheDir: FFstrbuf;
	configDirs: FFstrbuf[];
	dataDirs: FFstrbuf[];
	exePath: FFstrbuf;
	cwd: FFstrbuf;
	pid: number;
	uid: number;
	userName: FFstrbuf;
	fullUserName: FFstrbuf;
	hostName: FFstrbuf;
	userShell: FFstrbuf;
	sysinfo: FFPlatformSysinfo;
}

export interface FFLogoCachedLine { chars: FFstrbuf; width: number }
export interface FFLogoLineCacheState { lines: FFLogoCachedLine[]; nextLine: number; rightOffset: number }
export interface FFLogoSpinState { degrees: number; lastDrawMs: number; started: boolean; printed: boolean; printedWidth: number; printedHeight: number }
export interface FFstate {
	logoWidth: number;
	logoHeight: number;
	keysHeight: number;
	titleFqdn: boolean;
	dynamicInterval: number;
	platform: FFPlatform;
	logoLineCache: FFLogoLineCacheState;
	logoSpin: FFLogoSpinState;
}
export interface FFconfig { logo: FFOptionsLogo; display: FFOptionsDisplay; general: FFOptionsGeneral }
export interface FFinstance { config: FFconfig; state: FFstate }
