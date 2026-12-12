// The real Windows icon sets per era (public/icons/windows-real, public/icons/windows-modern) and
// the role-to-file tables the NT desktop and vibeBox's VM list take icons from. A module of its own
// so vibeBox (the page and vibebox native, rust/crates/vibe-box/ui-js) gets the icons without the
// NT desktop runtime.

// win32Hle.ts exports the same path for the Win32 HLE; importing it here would load that runtime
const WINXP_ICON_BASE_URL = '/icons/windows-xp';
export const WIN_MODERN_ICON_BASE_URL = '/icons/windows-modern';
export const WIN_REAL_ICON_BASE_URL = '/icons/windows-real';

export type RealWindowsIconSet = 'winxp' | 'win7' | 'win81' | 'win10' | 'win11';

export function xpIcon(name: string): string {
	return `${WINXP_ICON_BASE_URL}/${name}`;
}

export function realIcon(ver: RealWindowsIconSet, name: string): string {
	return `${WIN_REAL_ICON_BASE_URL}/${ver}/${name}.png`;
}

export function realCommonIcon(name: string): string {
	return `${WIN_REAL_ICON_BASE_URL}/common/${name}.png`;
}

export function realWallpaperUrl(fileName: string): string {
	return `url('${WIN_REAL_ICON_BASE_URL}/wallpapers/${fileName}')`;
}

export function modernColorIcon(name: string): string {
	return `${WIN_MODERN_ICON_BASE_URL}/color/${name}.svg`;
}

export function modernFluentIcon(name: string): string {
	return `${WIN_MODERN_ICON_BASE_URL}/fluent/${name}.svg`;
}

export function modernBrandIcon(name: string): string {
	return `${WIN_MODERN_ICON_BASE_URL}/brand/${name}.svg`;
}

export type WindowsIconEra =
	| 'win31'
	| 'win95'
	| 'win98'
	| 'winme'
	| 'winnt4'
	| 'win2k'
	| 'winxp'
	| 'win7'
	| 'win81'
	| 'win10'
	| 'win11';

export type WindowsEraIconRole =
	| 'computer'
	| 'network'
	| 'recycle-bin'
	| 'folder'
	| 'folder-open'
	| 'folder-documents'
	| 'file-manager'
	| 'progman'
	| 'progman-group'
	| 'control-panel'
	| 'printer'
	| 'clipboard'
	| 'terminal'
	| 'notepad'
	| 'write'
	| 'paint'
	| 'calc'
	| 'calendar'
	| 'cardfile'
	| 'clock'
	| 'charmap'
	| 'games'
	| 'solitaire'
	| 'minesweeper'
	| 'hearts'
	| 'skifree'
	| 'regedit'
	| 'taskmgr'
	| 'setup'
	| 'browser'
	| 'media'
	| 'volume'
	| 'help'
	| 'run'
	| 'shutdown'
	| 'info'
	| 'executable'
	| 'document'
	| 'drive'
	| 'start-flag'
	| 'accessories'
	| 'system-tools'
	| 'theme'
	| 'desktop';

// Classic era icons are the real RT_ICON images extracted from each VM disk by
// tooling/extract-windows-era-icons.mjs (sources.json beside them names the module
// and group index of every file). Win3.1 has 32x32 only; the 9x and NT sets have
// <name>-32.png and <name>-16.png. All are 16-color, like the VM desktops.
type ClassicIconSet = 'win31' | 'win95' | 'win98' | 'winme' | 'winnt4' | 'win2k';

export type WindowsEraIconSize = 16 | 32;

// Program Manager and the 3.1 applets; roles 3.1 has no counterpart for use the
// icon Program Manager gives a Windows program without one (PROGMAN.EXE index 2)
const WIN31_ICON_NAMES: Readonly<Record<WindowsEraIconRole, string>> = {
	computer: 'computer',
	network: 'network',
	'recycle-bin': 'windows-app',
	folder: 'folder',
	'folder-open': 'folder',
	'folder-documents': 'folder',
	'file-manager': 'file-manager',
	progman: 'progman',
	'progman-group': 'progman-group',
	'control-panel': 'control-panel',
	printer: 'printer',
	clipboard: 'clipboard',
	terminal: 'ms-dos',
	notepad: 'notepad',
	write: 'write',
	paint: 'paintbrush',
	calc: 'calc',
	calendar: 'calendar',
	cardfile: 'cardfile',
	clock: 'clock',
	charmap: 'charmap',
	games: 'progman-group',
	solitaire: 'solitaire',
	minesweeper: 'minesweeper',
	hearts: 'solitaire',
	skifree: 'skifree',
	regedit: 'regedit',
	taskmgr: 'windows-app',
	setup: 'setup',
	browser: 'international',
	media: 'mplayer',
	volume: 'sound',
	help: 'winhelp',
	run: 'windows-app',
	shutdown: 'exit-door',
	info: 'information',
	executable: 'windows-app',
	document: 'blank-page',
	drive: 'hard-disk',
	'start-flag': 'windows-logo',
	accessories: 'progman-group',
	'system-tools': 'progman-group',
	theme: 'color',
	desktop: 'desktop',
};

// Windows 95, 98, ME, NT 4.0 and 2000; names missing from a set are resolved by
// classicIconName below
const CLASSIC_ICON_NAMES: Readonly<Record<WindowsEraIconRole, string>> = {
	computer: 'computer',
	network: 'network',
	'recycle-bin': 'recycle-bin',
	folder: 'folder',
	'folder-open': 'folder-open',
	'folder-documents': 'my-documents',
	'file-manager': 'explorer',
	progman: 'progman',
	'progman-group': 'program-group',
	'control-panel': 'control-panel',
	printer: 'printer',
	clipboard: 'clipboard',
	terminal: 'ms-dos',
	notepad: 'notepad',
	write: 'wordpad',
	paint: 'paint',
	calc: 'calc',
	calendar: 'date-time',
	cardfile: 'text-document',
	clock: 'clock',
	charmap: 'charmap',
	games: 'program-group',
	solitaire: 'solitaire',
	minesweeper: 'minesweeper',
	hearts: 'hearts',
	skifree: 'skifree',
	regedit: 'regedit',
	taskmgr: 'taskmgr',
	setup: 'add-remove-programs',
	browser: 'iexplore',
	media: 'mplayer',
	volume: 'volume',
	help: 'help',
	run: 'run',
	shutdown: 'shut-down',
	info: 'information',
	executable: 'application',
	document: 'document',
	drive: 'hard-disk',
	'start-flag': 'start-flag',
	accessories: 'program-group',
	'system-tools': 'program-group',
	theme: 'display',
	desktop: 'desktop',
};

function classicIconName(set: Exclude<ClassicIconSet, 'win31'>, role: WindowsEraIconRole): string {
	const nt = set === 'winnt4' || set === 'win2k';
	switch (role) {
		// My Documents arrived with 98 and 2000; 95 and NT 4.0 only have the Start
		// menu Documents icon
		case 'folder-documents':
			return set === 'win95' || set === 'winnt4' ? 'documents-menu' : 'my-documents';
		case 'terminal':
			return nt ? 'command-prompt' : 'ms-dos';
		// Hearts is not installed on the NT 4.0 and 2000 disks
		case 'hearts':
			return nt ? 'freecell' : 'hearts';
		// only NT 4.0 still ships clock.exe
		case 'clock':
			return set === 'winnt4' ? 'clock' : 'date-time';
		// clipbrd.exe is not on the 95 disk
		case 'clipboard':
			return set === 'win95' ? 'text-document' : 'clipboard';
		default:
			return CLASSIC_ICON_NAMES[role];
	}
}

function classicIconUrl(set: ClassicIconSet, role: WindowsEraIconRole, size: WindowsEraIconSize): string {
	if (set === 'win31') return `${WIN_REAL_ICON_BASE_URL}/win31/${WIN31_ICON_NAMES[role]}.png`;
	const name = classicIconName(set, role);
	if (role === 'start-flag') return `${WIN_REAL_ICON_BASE_URL}/${set}/${name}.png`;
	return `${WIN_REAL_ICON_BASE_URL}/${set}/${name}-${size}.png`;
}

function realModernIcon(ver: 'win7' | 'win81' | 'win10' | 'win11', role: WindowsEraIconRole): string {
	switch (role) {
		case 'computer':
			return realIcon(ver, 'computer');
		case 'network':
			return realIcon(ver, 'network');
		case 'recycle-bin':
			return realIcon(ver, 'recycle-bin-empty');
		case 'folder':
		case 'folder-open':
		case 'accessories':
			return realIcon(ver, 'folder');
		case 'folder-documents':
			return realIcon(ver, 'user-folder');
		case 'file-manager':
			return realIcon(ver, 'explorer');
		case 'control-panel':
		case 'regedit':
		case 'taskmgr':
		case 'setup':
		case 'system-tools':
			return realIcon(ver, 'control-panel');
		case 'terminal':
			return realIcon(ver, 'cmd');
		case 'notepad':
		case 'write':
		case 'document':
			return realIcon(ver, 'notepad');
		case 'paint':
		case 'theme':
			return realIcon(ver, 'mspaint');
		case 'calc':
			return realIcon(ver, 'calc');
		case 'volume':
			return realIcon(ver, 'volume-tray');
		case 'browser':
			return modernColorIcon('globe');
		case 'games':
		case 'solitaire':
		case 'minesweeper':
		case 'hearts':
		case 'skifree':
			return modernFluentIcon('gamepad');
		case 'media':
			return modernColorIcon('video');
		case 'calendar':
			return modernColorIcon('calendar');
		case 'clock':
			return modernColorIcon('clock');
		case 'shutdown':
			return modernFluentIcon('power');
		case 'run':
		case 'executable':
		case 'progman':
		case 'progman-group':
			return modernFluentIcon('window');
		case 'help':
		case 'info':
			return modernColorIcon('shield');
		case 'desktop':
			return modernColorIcon('computer');
		case 'start-flag':
			return ver === 'win7'
				? modernBrandIcon('win7-orb')
				: ver === 'win81'
					? modernBrandIcon('win8-flag')
					: ver === 'win10'
						? modernBrandIcon('win10-flag')
						: modernBrandIcon('win11-logo');
		default:
			return modernColorIcon('apps');
	}
}

// `size` picks the 16x16 or 32x32 image for the classic sets (Win3.1 has 32x32 only);
// draw the result at that size, or an integer multiple, with image-rendering: pixelated.
export function getWindowsEraIcon(era: WindowsIconEra, role: WindowsEraIconRole, size: WindowsEraIconSize = 32): string {
	if (
		era === 'win31' ||
		era === 'win95' ||
		era === 'win98' ||
		era === 'winme' ||
		era === 'winnt4' ||
		era === 'win2k'
	) {
		return classicIconUrl(era, role, size);
	}
	if (era === 'win7' || era === 'win81' || era === 'win10' || era === 'win11') {
		return realModernIcon(era, role);
	}
	// Windows XP Luna icon set (real extracted XP icons + XP icon theme).
	switch (role) {
		case 'computer':
			return realIcon('winxp', 'computer');
		case 'network':
			return realIcon('winxp', 'network');
		case 'recycle-bin':
			return realIcon('winxp', 'recycle-bin-empty');
		case 'folder':
		case 'folder-open':
			return realIcon('winxp', 'folder');
		case 'folder-documents':
			return xpIcon('folder-documents.png');
		case 'file-manager':
			return xpIcon('system-file-manager.png');
		case 'control-panel':
		case 'regedit':
		case 'setup':
		case 'system-tools':
			return realIcon('winxp', 'control-panel');
		case 'terminal':
			return realIcon('winxp', 'cmd');
		case 'notepad':
			return realIcon('winxp', 'notepad');
		case 'write':
			return xpIcon('x-office-document.png');
		case 'paint':
			return realIcon('winxp', 'mspaint');
		case 'calc':
			return realIcon('winxp', 'calc');
		case 'taskmgr':
			return xpIcon('utilities-system-monitor.png');
		case 'browser':
			return xpIcon('web-browser.png');
		case 'games':
		case 'solitaire':
		case 'minesweeper':
		case 'hearts':
		case 'skifree':
			return xpIcon('applications-games.png');
		case 'media':
			return xpIcon('applications-multimedia.png');
		case 'volume':
			return xpIcon('audio-volume-high.png');
		case 'charmap':
			return xpIcon('accessories-character-map.png');
		case 'help':
			return xpIcon('help-browser.png');
		case 'run':
			return xpIcon('system-run.png');
		case 'shutdown':
			return xpIcon('system-shutdown.png');
		case 'info':
			return xpIcon('dialog-information.png');
		case 'start-flag':
			return xpIcon('start-here.png');
		case 'accessories':
			return xpIcon('applications-accessories.png');
		case 'theme':
			return xpIcon('preferences-desktop-theme.png');
		case 'desktop':
			return xpIcon('preferences-desktop.png');
		case 'printer':
			return xpIcon('printer.png');
		case 'clipboard':
			return xpIcon('edit-paste.png');
		case 'calendar':
			return xpIcon('office-calendar.png');
		case 'clock':
			return xpIcon('preferences-system-time.png');
		case 'document':
			return xpIcon('text-plain.png');
		case 'drive':
			return xpIcon('drive-harddisk.png');
		default:
			return xpIcon('application-x-executable.png');
	}
}
