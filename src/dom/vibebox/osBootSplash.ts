// Windows boot splash overlays shown over a vibeBox VM while it boots or resumes (Win1.01,
// Win2.03, Win3.0, Win3.1/3.11, Win95/98/ME, WinNT 3.1/3.51/4.0, Win2000, WinXP, Vista,
// Win7, Win8.1, Win10, Win11, and Windows CE / Embedded Compact 3.0 through 2013), so text
// mode loaders and slow stretches never show. The XP, 7, 8.1, 10 and 11 screens are drawn
// on a canvas at the guest's own boot resolution from bitmaps taken from the guest disks and
// match framebuffer captures of those guests pixel for pixel (see buildBootScreen). They run
// on the page clock, independent of VM worker load.

import { renderWindowsBugcheck } from './windowsBugcheck';

export type WindowsBootSplashKind =
	| 'win1'
	| 'win2'
	| 'win30'
	| 'win31'
	| 'win95'
	| 'win98'
	| 'winme'
	| 'winnt31'
	| 'winnt35'
	| 'winnt4'
	| 'win2k'
	| 'winxp'
	| 'vista'
	| 'win7'
	| 'win81'
	| 'win10'
	| 'win11'
	| 'wince3'
	| 'wince420'
	| 'wince500'
	| 'wince600'
	| 'wince700'
	| 'wince800';

export interface WindowsBootSplashController {
	readonly kind: WindowsBootSplashKind;
	readonly element: HTMLDivElement;
	show(statusText?: string): void;
	setResumeMode(resuming?: boolean): void;
	setSuspendMode(suspending?: boolean): void;
	setStatus(statusText: string): void;
	setError(errorText: string): void;
	fadeOutAndHide(): void;
	hideImmediate(): void;
	isVisible(): boolean;
	dispose(): void;
}

export function detectWindowsBootSplashKind(vm: {
	id?: string;
	name?: string;
	presetKey?: string;
	osLabel?: string;
	osFamily?: string;
	osType?: string;
}): WindowsBootSplashKind | null {
	const hay = `${vm.id ?? ''} ${vm.name ?? ''} ${vm.presetKey ?? ''} ${vm.osLabel ?? ''} ${vm.osType ?? ''}`.toLowerCase();
	if (hay.includes('wince800') || /\bwince8\b/.test(hay) || hay.includes('compact 2013') || /\bce\s*8(?:\.0+)?\b/.test(hay)) {
		return 'wince800';
	}
	if (hay.includes('wince700') || /\bwince7\b/.test(hay) || hay.includes('compact 7') || /\bce\s*7(?:\.0+)?\b/.test(hay)) {
		return 'wince700';
	}
	if (hay.includes('wince600') || /\bwince6\b/.test(hay) || /\bce\s*6(?:\.0+)?\b/.test(hay)) {
		return 'wince600';
	}
	if (hay.includes('wince500') || /\bwince5\b/.test(hay) || /\bce\s*5(?:\.0+)?\b/.test(hay)) {
		return 'wince500';
	}
	if (
		hay.includes('wince420') ||
		/\bwince4\b/.test(hay) ||
		hay.includes('ce .net') ||
		/\bce\s*4(?:\.\d+)?\b/.test(hay)
	) {
		return 'wince420';
	}
	if (
		hay.includes('wince300') ||
		/\bwince3\b/.test(hay) ||
		/\bce\s*3(?:\.0+)?\b/.test(hay) ||
		hay.includes('wince') ||
		hay.includes('windows ce') ||
		hay.includes('embedded compact')
	) {
		return 'wince3';
	}
	if (hay.includes('tinyvista') || hay.includes('windows vista') || hay.includes('vista')) {
		return 'vista';
	}
	if (hay.includes('win11') || hay.includes('tiny11') || hay.includes('windows 11')) return 'win11';
	if (/win10(?!\d)/.test(hay) || hay.includes('tiny10') || /windows\s*10(?!\d)/.test(hay)) return 'win10';
	if (hay.includes('win81') || hay.includes('tiny81') || hay.includes('windows 8.1') || hay.includes('windows 8')) {
		return 'win81';
	}
	if (hay.includes('win7') || hay.includes('tiny7') || hay.includes('windows 7')) return 'win7';
	if (hay.includes('winxp') || hay.includes('windows xp') || hay.includes('sandboxp')) return 'winxp';
	if (hay.includes('win2k') || hay.includes('win2000') || hay.includes('windows 2000')) return 'win2k';
	if (hay.includes('winnt4') || hay.includes('windows nt 4') || hay.includes('nt 4.0') || /\bnt4\b/.test(hay)) {
		return 'winnt4';
	}
	if (
		hay.includes('winnt35') ||
		hay.includes('winnt351') ||
		hay.includes('windows nt 3.5') ||
		hay.includes('nt 3.5') ||
		/\bnt351?\b/.test(hay)
	) {
		return 'winnt35';
	}
	if (hay.includes('winnt31') || hay.includes('windows nt 3.1') || hay.includes('nt 3.1') || /\bnt31\b/.test(hay)) {
		return 'winnt31';
	}
	if (hay.includes('winme') || hay.includes('windows me')) return 'winme';
	if (hay.includes('win98') || hay.includes('windows 98')) return 'win98';
	if (hay.includes('win95') || hay.includes('windows 95')) return 'win95';
	if (hay.includes('win31') || hay.includes('3.11') || hay.includes('windows 3.1')) return 'win31';
	if (hay.includes('win30') || hay.includes('windows 3.0')) return 'win30';
	if (hay.includes('win203') || /\bwin2(?!\d|k)/.test(hay) || /windows\s*2(?:\.0\d?)?(?!\d)/.test(hay)) {
		return 'win2';
	}
	if (hay.includes('win101') || /\bwin1(?!\d)/.test(hay) || /windows\s*1(?:\.0\d?)?(?!\d)/.test(hay)) {
		return 'win1';
	}
	switch (vm.osFamily) {
		case 'win11':
			return 'win11';
		case 'win10':
			return 'win10';
		case 'win81':
			return 'win81';
		case 'win7':
			return 'win7';
		case 'vista':
			return 'vista';
		case 'wince':
			return 'wince3';
		case 'win98':
			return 'win98';
		case 'win95':
			return 'win95';
		case 'win2k':
			return 'win2k';
		case 'win31':
			return 'win31';
		default:
			return null;
	}
}

export type BootFrameClass = 'blank-or-cursor' | 'boot-splash' | 'bsod-or-error' | 'desktop-or-ui' | 'text-output';

const FATAL_BSOD_TEXT_PATTERNS: readonly RegExp[] = [
	/\*\*\*\s*STOP:/i,
	/\bSTOP:\s*0x[0-9a-f]+/i,
	/\b(IRQL_NOT_LESS_OR_EQUAL|INACCESSIBLE_BOOT_DEVICE|PAGE_FAULT_IN_NONPAGED_AREA|KMODE_EXCEPTION_NOT_HANDLED|UNMOUNTABLE_BOOT_VOLUME|KERNEL_DATA_INPAGE_ERROR|SYSTEM_THREAD_EXCEPTION_NOT_HANDLED|CRITICAL_PROCESS_DIED|BAD_POOL_HEADER|BAD_POOL_CALLER|DRIVER_IRQL_NOT_LESS_OR_EQUAL|MEMORY_MANAGEMENT|NTFS_FILE_SYSTEM|FAT_FILE_SYSTEM|UNEXPECTED_KERNEL_MODE_TRAP|MACHINE_CHECK_EXCEPTION|CLOCK_WATCHDOG_TIMEOUT|WHEA_UNCORRECTABLE_ERROR|STATUS_SYSTEM_PROCESS_TERMINATED|SESSION3_INITIALIZATION_FAILED|SESSION5_INITIALIZATION_FAILED)\b/i,
	/A problem has been detected and Windows has been shut down/i,
	/A fatal exception [0-9a-f]{2} has occurred/i,
	/Your (?:PC|device) ran into a problem/i,
	/\bStop code:/i,
	/Windows Boot Manager[\s\S]*Windows failed to start/i,
];

const NORMAL_NT_BOOT_TEXT_PATTERNS: readonly RegExp[] = [
	/Microsoft\s*\(R\)\s*Windows\s+NT\s*\(TM\)/i,
	/\bOS Loader\s+V\d/i,
	/\bNTDETECT\b/i,
	/\bSystem Processor\b.*\[\s*\d+\s*MB\s+Memory\s*\]/i,
	/Starting Windows NT/i,
];

// Matches real fatal STOP / BugCheck / Boot Manager error text, never normal NT loader banners.
export function isFatalBsodText(text: string): boolean {
	if (!text) return false;
	return FATAL_BSOD_TEXT_PATTERNS.some((re) => re.test(text));
}

// Matches normal Windows NT text-mode loader and blue kernel init banner text.
export function isNormalNtBootText(text: string): boolean {
	if (!text) return false;
	return NORMAL_NT_BOOT_TEXT_PATTERNS.some((re) => re.test(text));
}

// Scans the middle and lower body of a solid blue frame (22%..88% height) for foreground
// white/light-gray text rows. Normal NT 3.1/3.51/4.0 blue kernel boot screens only print
// 2 to 4 lines at the very top of an otherwise empty #0000AA screen, whereas a real STOP
// BugCheck or modern BSOD fills multiple rows across the body of the screen.
function countBsodBodyText(frame: { width: number; height: number; rgba: Uint8ClampedArray }): {
	bodyTextBands: number;
	bodyTextPixels: number;
} {
	const w = frame.width | 0;
	const h = frame.height | 0;
	const rgba = frame.rgba;
	const xStart = Math.max(0, Math.floor(w * 0.03));
	const xEnd = Math.min(w, Math.ceil(w * 0.97));
	const yStart = Math.max(0, Math.floor(h * 0.22));
	const yEnd = Math.min(h, Math.ceil(h * 0.88));
	const bodyH = yEnd - yStart;
	if (bodyH < 16 || xEnd - xStart < 16) {
		return { bodyTextBands: 0, bodyTextPixels: 0 };
	}

	const bands = 24;
	const stepX = Math.max(1, Math.floor((xEnd - xStart) / 160));
	const stepY = Math.max(1, Math.floor(bodyH / 96));
	let bodyTextBands = 0;
	let bodyTextPixels = 0;

	for (let b = 0; b < bands; b++) {
		const by0 = yStart + Math.floor((b * bodyH) / bands);
		const by1 = Math.max(by0 + 1, yStart + Math.floor(((b + 1) * bodyH) / bands));
		let bandPixels = 0;
		for (let y = by0; y < by1; y += stepY) {
			const rowOff = y * w;
			for (let x = xStart; x < xEnd; x += stepX) {
				const idx = (rowOff + x) * 4;
				const rr = rgba[idx];
				const gg = rgba[idx + 1];
				const bb = rgba[idx + 2];
				// Bright white or light-gray foreground text on a blue BSOD background.
				if (rr >= 135 && gg >= 135 && bb >= 135) {
					bandPixels++;
				}
			}
		}
		if (bandPixels >= 3) {
			bodyTextBands++;
		}
		bodyTextPixels += bandPixels;
	}

	return { bodyTextBands, bodyTextPixels };
}

// Detects a live bottom taskbar on dark-wallpaper desktops (e.g. Tiny 10's solid black desktop)
// by checking for lit UI pixels in both the bottom-left Start region and the bottom-right clock region.
export function hasBottomTaskbarUi(frame: { width: number; height: number; rgba: Uint8ClampedArray }): boolean {
	const w = frame.width | 0;
	const h = frame.height | 0;
	const rgba = frame.rgba;
	if (w < 64 || h < 64 || rgba.length < w * h * 4) return false;
	const barTop = Math.max(0, h - 48);
	const leftEnd = Math.min(w, 64);
	const rightStart = Math.max(leftEnd, w - 120);
	let leftLit = 0;
	let rightLit = 0;

	for (let y = barTop; y < h; y += 2) {
		const rowOff = y * w;
		for (let x = 0; x < leftEnd; x += 2) {
			const idx = (rowOff + x) * 4;
			if (rgba[idx] > 40 || rgba[idx + 1] > 40 || rgba[idx + 2] > 40) {
				leftLit++;
			}
		}
		for (let x = rightStart; x < w; x += 2) {
			const idx = (rowOff + x) * 4;
			if (rgba[idx] > 40 || rgba[idx + 1] > 40 || rgba[idx + 2] > 40) {
				rightLit++;
			}
		}
	}

	return leftLit >= 6 && rightLit >= 6;
}

// Classifies a raw RGBA guest framebuffer sample without touching the GPU worker canvas.
// Distinguishes idle blinking-cursor screens, Windows black-background boot splashes,
// BSOD / STOP code / Boot Manager error screens, text console output, and live desktop/logon UI.
export function classifyBootFrame(
	frame: { width: number; height: number; rgba: Uint8ClampedArray },
	isGraphical: boolean,
	kind?: WindowsBootSplashKind | null,
	screenText?: string
): BootFrameClass {
	if (screenText) {
		if (isFatalBsodText(screenText)) return 'bsod-or-error';
		if (isNormalNtBootText(screenText)) return 'boot-splash';
	}

	const w = frame.width | 0;
	const h = frame.height | 0;
	const rgba = frame.rgba;
	if (w < 16 || h < 16 || rgba.length < w * h * 4) {
		return 'blank-or-cursor';
	}

	const cols = 24;
	const rows = 16;
	const total = cols * rows;
	let nonBlack = 0;
	let nonBlackOutsideCursor = 0;
	let edgeTotal = 0;
	let edgeNonBlack = 0;
	let colorful = 0;
	let bsodBlue = 0;
	let rsodRed = 0;
	let brightWhite = 0;
	let win2kDesktopBlue = 0;

	for (let r = 0; r < rows; r++) {
		const y = Math.min(h - 1, Math.floor(((r + 0.5) / rows) * h));
		const isEdgeRow = r === 0 || r === rows - 1;
		for (let c = 0; c < cols; c++) {
			const x = Math.min(w - 1, Math.floor(((c + 0.5) / cols) * w));
			const isEdge = isEdgeRow || c === 0 || c === cols - 1;
			if (isEdge) edgeTotal++;

			const idx = (y * w + x) * 4;
			const rr = rgba[idx];
			const gg = rgba[idx + 1];
			const bb = rgba[idx + 2];

			if (rr > 16 || gg > 16 || bb > 16) {
				nonBlack++;
				if (isEdge) edgeNonBlack++;
				if (x >= 32 || y >= 32) nonBlackOutsideCursor++;

				const maxC = Math.max(rr, gg, bb);
				const minC = Math.min(rr, gg, bb);
				if (maxC - minC >= 20 || (rr > 180 && gg > 180 && bb > 180)) {
					colorful++;
				}
				if (rr >= 230 && gg >= 230 && bb >= 230) {
					brightWhite++;
				}
				// Classic Windows 2000 logon/desktop teal-blue (#3A6EA5) or NT4/9x teal (#008080).
				if (
					(rr >= 40 && rr <= 78 && gg >= 90 && gg <= 130 && bb >= 140 && bb <= 185) ||
					(rr <= 25 && gg >= 110 && gg <= 145 && bb >= 110 && bb <= 145)
				) {
					win2kDesktopBlue++;
				}

				// Classic NT/XP/7 BSOD (#0000AA / #000080) and Win8/10/11 BSOD (#1071B0 / #2067B2 / #0078D7).
				// Exclude Win2k desktop #3A6EA5 (rr=58, gg=110, bb=165) by requiring rr <= 40 for modern BSOD cyan-blue.
				if (
					(rr <= 45 && gg <= 45 && bb >= 110) ||
					(rr <= 40 && gg >= 70 && gg <= 168 && bb >= 155 && bb >= gg + 35 && bb >= rr + 115)
				) {
					bsodBlue++;
				} else if (rr >= 130 && gg <= 45 && bb <= 45) {
					rsodRed++;
				}
			}
		}
	}

	const nonBlackRatio = nonBlack / total;
	const edgeNonBlackRatio = edgeTotal > 0 ? edgeNonBlack / edgeTotal : 0;
	const colorfulRatio = colorful / total;

	// Red RSOD screen: reveal immediately.
	if (rsodRed / total >= 0.45) {
		return 'bsod-or-error';
	}

	// Solid blue screen: distinguish real fatal STOP / BSOD dumps from Windows NT's normal
	// blue kernel init screen (which only prints 2 to 4 lines at the top of a blank #0000AA
	// screen) and from 16-bit Windows 1.x/2.x/3.x startup graphics or blue desktops.
	if (bsodBlue / total >= 0.45) {
		const isWin16 = kind === 'win1' || kind === 'win2' || kind === 'win30' || kind === 'win31';
		if (!isWin16) {
			const { bodyTextBands, bodyTextPixels } = countBsodBodyText(frame);
			const isClassicNt = kind === 'winnt31' || kind === 'winnt35' || kind === 'winnt4';
			if (isClassicNt) {
				if (bodyTextBands >= 5 && bodyTextPixels >= 40) {
					return 'bsod-or-error';
				}
				return 'boot-splash';
			}
			if (bodyTextBands >= 3 && bodyTextPixels >= 20) {
				return 'bsod-or-error';
			}
			if (!isGraphical) {
				return 'boot-splash';
			}
		}
	}

	// Windows Boot Manager (bootmgr) error/recovery screen: light grey/white top banner over a dark body.
	const bannerY = Math.min(h - 1, Math.max(2, Math.floor(h * 0.025)));
	const bannerSamples = 16;
	let bannerLight = 0;
	for (let i = 0; i < bannerSamples; i++) {
		const bx = Math.min(w - 1, Math.floor(w * (0.1 + (0.8 * i) / (bannerSamples - 1))));
		const idx = (bannerY * w + bx) * 4;
		const rr = rgba[idx];
		const gg = rgba[idx + 1];
		const bb = rgba[idx + 2];
		if (rr >= 140 && gg >= 140 && bb >= 140 && Math.abs(rr - gg) <= 24 && Math.abs(gg - bb) <= 24) {
			bannerLight++;
		}
	}
	if (bannerLight >= 12 && nonBlackRatio < 0.35) {
		return 'bsod-or-error';
	}

	// Pure black screen or single top-left blinking cursor cell.
	if (nonBlack === 0 || (nonBlackOutsideCursor === 0 && nonBlack <= 3)) {
		return 'blank-or-cursor';
	}

	if (!isGraphical) {
		// Ignore a lone 1-cell blinking cursor anywhere on an otherwise blank text screen.
		if (nonBlack <= 2) return 'blank-or-cursor';
		return 'text-output';
	}

	// Windows 95/98/ME LOGO.SYS boot splash runs in 320x200 / 320x400 Mode 13h;
	// keep our 1:1 splash up until the 640x480+ desktop appears.
	if ((kind === 'win95' || kind === 'win98' || kind === 'winme') && w <= 320) {
		return 'boot-splash';
	}

	// Windows 2000 ntoskrnl.exe graphical splash is 640x480 with a predominantly white background.
	// Keep our 1:1 HTML Win2K splash visible until the classic Win2K blue logon/desktop appears.
	if (kind === 'win2k' && w === 640 && h === 480 && brightWhite / total >= 0.32 && win2kDesktopBlue / total < 0.15) {
		return 'boot-splash';
	}

	// Black-background graphical boot splash (Windows XP/7/8/8.1/10/11 logo + spinner in center).
	// Dark-wallpaper desktops (such as Tiny 10 with a solid black wallpaper and black taskbar)
	// have low overall non-black pixel ratio, but draw a Start button/icon in the bottom-left
	// corner and a tray/clock in the bottom-right corner; real boot splashes keep both corners black.
	if (w >= 640 && h >= 480 && hasBottomTaskbarUi(frame)) {
		return 'desktop-or-ui';
	}

	if (edgeNonBlackRatio < 0.15 && nonBlackRatio < 0.25) {
		return 'boot-splash';
	}

	// Live logon screen, lock screen, OOBE, desktop, or full-screen graphical UI.
	if ((nonBlackRatio >= 0.35 && edgeNonBlackRatio >= 0.2) || (nonBlackRatio >= 0.3 && colorfulRatio >= 0.2)) {
		return 'desktop-or-ui';
	}

	return 'boot-splash';
}

// Inspects the live VM canvas to decide whether the guest has moved past BIOS/NTLDR/bootmgr
// text mode and black-screen boot splash frames into a visible graphical desktop or logon UI.
export function isCanvasShowingGraphicalDesktop(canvas: HTMLCanvasElement, isTextMode: boolean): boolean {
	if (isTextMode) return false;
	const w = canvas.width | 0;
	const h = canvas.height | 0;
	if (w < 640 || h < 400) return false;

	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (!ctx) return false;

	let nonBlack = 0;
	let colorful = 0;
	const cols = 8;
	const rows = 6;
	const total = cols * rows;
	try {
		for (let r = 0; r < rows; r++) {
			const y = Math.min(h - 1, Math.floor(((r + 0.5) / rows) * h));
			for (let c = 0; c < cols; c++) {
				const x = Math.min(w - 1, Math.floor(((c + 0.5) / cols) * w));
				const px = ctx.getImageData(x, y, 1, 1).data;
				const rr = px[0];
				const gg = px[1];
				const bb = px[2];
				if (rr > 14 || gg > 14 || bb > 14) {
					nonBlack++;
					const maxC = Math.max(rr, gg, bb);
					const minC = Math.min(rr, gg, bb);
					if (maxC - minC >= 20 || (rr > 180 && gg > 180 && bb > 180)) {
						colorful++;
					}
				}
			}
		}
	} catch {
		return false;
	}

	if (nonBlack >= Math.ceil(total * 0.35) && colorful >= Math.ceil(total * 0.25)) {
		return true;
	}

	// Dark-wallpaper desktops (such as Tiny 10) may have a solid black background and taskbar;
	// check both bottom taskbar corners (Start button + clock) so the boot splash releases cleanly.
	if (w >= 640 && h >= 480) {
		try {
			const barH = Math.min(48, h);
			const barY = h - barH;
			const leftW = Math.min(64, w);
			const rightW = Math.min(120, w - leftW);
			if (leftW > 0 && rightW > 0) {
				const leftData = ctx.getImageData(0, barY, leftW, barH).data;
				const rightData = ctx.getImageData(w - rightW, barY, rightW, barH).data;
				let leftLit = 0;
				let rightLit = 0;
				for (let i = 0; i < leftData.length; i += 8) {
					if (leftData[i] > 40 || leftData[i + 1] > 40 || leftData[i + 2] > 40) leftLit++;
				}
				for (let i = 0; i < rightData.length; i += 8) {
					if (rightData[i] > 40 || rightData[i + 1] > 40 || rightData[i + 2] > 40) rightLit++;
				}
				if (leftLit >= 6 && rightLit >= 6) return true;
			}
		} catch {
			return false;
		}
	}

	return false;
}

interface SplashBuildResult {
	node: HTMLDivElement;
	startAnim?: () => void;
	stopAnim?: () => void;
	dispose?: () => void;
	setMode?: (mode: 'boot' | 'resume' | 'suspend') => void;
}

// A boot screen as the guest draws it: a black framebuffer of the resolution the OS
// boots in, static bitmaps at fixed pixel positions, an optional palette fade and one
// sprite animation. Every bitmap comes from the guest's own files (bootres.dll,
// ntoskrnl.exe) or, for pixels the boot code rasterizes itself (winload text, the
// segoe_slboot spinner glyphs, the XP palette fade), from a framebuffer capture of a
// cold boot of the same vibeBox disk image. tooling/extract-windows-boot-assets.mjs
// extracts and captures both; positions, sequences and step times below were measured
// on those captures with the guest clock.
interface BootScreenLayer {
	src: string;
	x: number;
	y: number;
}

interface BootScreenSprite {
	src: string;
	x: number;
	y: number;
	w: number;
	h: number;
	cols: number;
	// time after the screen appears at which step 0 is drawn
	startMs: number;
	stepMs: number;
	// sheet cell drawn at animation step n, or -1 for a black cell
	cellAt(step: number): number;
}

interface BootScreenFade {
	// one row of 16 palette colors per fade step, the last row being the colors the
	// layers are stored in
	src: string;
	stepMs: number;
	// optional per-step durations (ms) for rough, non-linear hardware DAC fade stutter
	stepDurationsMs?: readonly number[];
}

interface BootScreenSpec {
	width: number;
	height: number;
	layers: readonly BootScreenLayer[];
	fade?: BootScreenFade;
	sprite?: BootScreenSprite;
}

const BOOT_ASSET_BASE = '/vibedos-boot/';

// ntoskrnl.exe BITMAP 1 on the 640x480 16-color VGA mode, stepped in with an authentic
// rough, non-linear VGA DAC palette fade (winxp-fade.png) that stutters like real XP IDE boot.
// BITMAP 8 (three glowing blue blocks) sweeps across the box interior at (259, 354) from
// 320 ms at 80.11 ms per step over 18 positions.
const WINXP_SCREEN: BootScreenSpec = {
	width: 640,
	height: 480,
	layers: [{ src: 'winxp-boot.png', x: 0, y: 0 }],
	fade: {
		src: 'winxp-fade.png',
		stepMs: 68,
		stepDurationsMs: [55, 115, 45, 130, 50, 95, 140, 45, 85, 120, 55, 95, 50, 115, 65, 80],
	},
	sprite: {
		src: 'winxp-bar.png',
		x: 259,
		y: 354,
		w: 118,
		h: 9,
		cols: 18,
		startMs: 320,
		stepMs: 80.11,
		cellAt: (step) => step % 18,
	},
};

// winload.exe draws "Starting Windows" and the copyright line, then the kernel plays
// bootres.dll activity.bmp at (412, 284) on the 1024x768 VBE mode, one frame per
// 78 ms (five 15.6 ms clock ticks): frames 1..58 once, then 60..104 forever. Frame 59
// is never drawn by the real loop, so the wrap from 104 back to 60 is seamless.
const WIN7_SCREEN: BootScreenSpec = {
	width: 1024,
	height: 768,
	layers: [
		{ src: 'win7-starting-windows.png', x: 419, y: 525 },
		{ src: 'win7-copyright.png', x: 431, y: 720 },
	],
	sprite: {
		src: 'win7-activity.png',
		x: 412,
		y: 284,
		w: 200,
		h: 200,
		cols: 15,
		startMs: 0,
		stepMs: 78,
		cellAt: (step) => (step < 58 ? step + 1 : 60 + ((step - 58) % 45)),
	},
};

// Windows 8.1 and Tiny 10 (Windows 10 LTSC 2019) draw the same 1024x768 boot screen,
// pixel for pixel: bootres.dll winlogo3n.bmp at (463, 236) and 117 segoe_slboot.ttf
// spinner frames as the guest rasterizes them at (501, 587), one per 20.75 ms, then
// 13 blank steps before the next revolution.
const WIN81_SCREEN: BootScreenSpec = {
	width: 1024,
	height: 768,
	layers: [{ src: 'win81-winlogo3n.png', x: 463, y: 236 }],
	sprite: {
		src: 'win81-spinner.png',
		x: 501,
		y: 587,
		w: 23,
		h: 30,
		cols: 117,
		startMs: 0,
		stepMs: 20.75,
		cellAt: (step) => {
			const s = step % 130;
			return s < 117 ? s : -1;
		},
	},
};

// Windows 11 draws its own bootres.dll winlogo3n.bmp (87x115, 32 bpp, fully opaque) at
// (468, 236) on the 1024x768 mode and loops its 119 segoe_slboot.ttf spinner frames at
// (501, 587) with no blank step, one frame per 13.36 ms (a 1590 ms revolution; the
// revolutions the guest draws while it is busiest early in the boot run slower).
const WIN11_SCREEN: BootScreenSpec = {
	width: 1024,
	height: 768,
	layers: [{ src: 'win11-winlogo3n.png', x: 468, y: 236 }],
	sprite: {
		src: 'win11-spinner.png',
		x: 501,
		y: 587,
		w: 23,
		h: 30,
		cols: 119,
		startMs: 0,
		stepMs: 13.36,
		cellAt: (step) => step % 119,
	},
};

const loadBootImage = (src: string): Promise<HTMLImageElement> => {
	const img = new Image();
	img.decoding = 'async';
	img.src = BOOT_ASSET_BASE + src;
	return img.decode().then(() => img);
};

const readImagePixels = (img: HTMLImageElement): Uint8ClampedArray | null => {
	const c = document.createElement('canvas');
	c.width = img.naturalWidth;
	c.height = img.naturalHeight;
	const cx = c.getContext('2d');
	if (!cx) return null;
	cx.drawImage(img, 0, 0);
	return cx.getImageData(0, 0, c.width, c.height).data;
};

// Shared DPR-aware viewport fitter for all boot splashes (canvas, 4:3 frame, or centered card).
// Always fills 100% of the vibeBox viewport with no black borders or clipping, and switches to
// smooth scaling (never jagged pixelated resampling) when downscaling below 75% of native pixels.
function fitSplashBox(stage: HTMLElement, box: HTMLElement, width: number, height: number): boolean {
	box.style.width = '100%';
	box.style.height = '100%';
	const cw = stage.clientWidth;
	const ch = stage.clientHeight;
	if (cw <= 0 || ch <= 0) return false;
	const dpr = window.devicePixelRatio || 1;
	const raw = Math.min(cw / width, ch / height) * dpr;
	box.classList.toggle('vb-splash-screen-down', raw < 0.75);
	return true;
}

function fitSplashCanvas(stage: HTMLElement, canvas: HTMLCanvasElement, width: number, height: number): boolean {
	return fitSplashBox(stage, canvas, width, height);
}

function attachResponsiveSplashFit(stage: HTMLElement, box: HTMLElement, width: number, height: number): {
	fit: () => void;
	dispose: () => void;
} {
	let raf = 0;
	const fit = (): void => {
		if (!fitSplashBox(stage, box, width, height) && !raf && typeof requestAnimationFrame === 'function') {
			raf = requestAnimationFrame(() => {
				raf = 0;
				fitSplashBox(stage, box, width, height);
			});
		}
	};
	const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
	observer?.observe(stage);
	return {
		fit,
		dispose(): void {
			if (raf && typeof cancelAnimationFrame === 'function') {
				cancelAnimationFrame(raf);
				raf = 0;
			}
			observer?.disconnect();
		},
	};
}

function buildBootScreen(kind: WindowsBootSplashKind, spec: BootScreenSpec): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = `vb-splash-stage vb-splash-${kind}`;

	const canvas = document.createElement('canvas');
	canvas.className = 'vb-splash-screen';
	canvas.width = spec.width;
	canvas.height = spec.height;
	canvas.setAttribute('aria-hidden', 'true');
	stage.appendChild(canvas);
	const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: spec.fade != null });
	const clear = (): void => {
		if (!ctx) return;
		ctx.fillStyle = '#000000';
		ctx.fillRect(0, 0, spec.width, spec.height);
	};
	if (ctx) ctx.imageSmoothingEnabled = false;
	clear();

	let fitRaf = 0;
	const fit = (): void => {
		if (!fitSplashCanvas(stage, canvas, spec.width, spec.height) && !fitRaf && typeof requestAnimationFrame === 'function') {
			fitRaf = requestAnimationFrame(() => {
				fitRaf = 0;
				fitSplashCanvas(stage, canvas, spec.width, spec.height);
			});
		}
	};
	const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
	observer?.observe(stage);

	const sprite = spec.sprite;
	const fadeSpec = spec.fade;
	let assets: Promise<{
		layers: HTMLImageElement[];
		sheet: HTMLImageElement | null;
		fade: HTMLImageElement | null;
	}> | null = null;
	const loadAssets = (): NonNullable<typeof assets> => {
		assets ??= Promise.all([
			Promise.all(spec.layers.map((l) => loadBootImage(l.src))),
			sprite ? loadBootImage(sprite.src) : Promise.resolve(null),
			fadeSpec ? loadBootImage(fadeSpec.src) : Promise.resolve(null),
		])
			.then(([layers, sheet, fade]) => ({ layers, sheet, fade }))
			.catch((err) => {
				assets = null;
				throw err;
			});
		return assets;
	};
	// Preload real Microsoft boot bitmaps immediately on construction so they are ready
	// before .show() is called, avoiding any color jump or blank delay.
	if (typeof Image === 'function') {
		void loadAssets().catch(() => {});
	}

	// palette index of every screen pixel plus the per-step palettes, so a fade step
	// repaints the screen the way a VGA DAC write does
	let fadeIndex: Uint8Array | null = null;
	let fadePalettes: Uint8ClampedArray | null = null;
	let fadeSteps = 0;
	let fadeFrame: ImageData | null = null;
	const prepareFade = (fade: HTMLImageElement): void => {
		if (!ctx) return;
		const pal = readImagePixels(fade);
		if (!pal) return;
		fadeSteps = fade.naturalHeight;
		fadePalettes = pal;
		const last = (fadeSteps - 1) * 16 * 4;
		const lookup = new Map<number, number>();
		const finalRgb = new Uint8Array(16 * 3);
		for (let i = 15; i >= 0; i--) {
			const r = pal[last + i * 4];
			const g = pal[last + i * 4 + 1];
			const b = pal[last + i * 4 + 2];
			finalRgb[i * 3] = r;
			finalRgb[i * 3 + 1] = g;
			finalRgb[i * 3 + 2] = b;
			lookup.set((r << 16) | (g << 8) | b, i);
		}
		fadeFrame = ctx.getImageData(0, 0, spec.width, spec.height);
		const px = fadeFrame.data;
		fadeIndex = new Uint8Array(spec.width * spec.height);
		for (let i = 0, p = 0; i < fadeIndex.length; i++, p += 4) {
			const r = px[p];
			const g = px[p + 1];
			const b = px[p + 2];
			const exact = lookup.get((r << 16) | (g << 8) | b);
			if (exact !== undefined) {
				fadeIndex[i] = exact;
			} else {
				let best = 0;
				let bestDist = Infinity;
				for (let k = 0; k < 16; k++) {
					const dr = r - finalRgb[k * 3];
					const dg = g - finalRgb[k * 3 + 1];
					const db = b - finalRgb[k * 3 + 2];
					const d = dr * dr + dg * dg + db * db;
					if (d < bestDist) {
						bestDist = d;
						best = k;
					}
				}
				fadeIndex[i] = best;
			}
		}
	};
	const drawFadeStep = (step: number): void => {
		if (!ctx || !fadeIndex || !fadePalettes || !fadeFrame) return;
		const px = fadeFrame.data;
		const row = step * 16 * 4;
		for (let i = 0, p = 0; i < fadeIndex.length; i++, p += 4) {
			const c = row + fadeIndex[i] * 4;
			px[p] = fadePalettes[c];
			px[p + 1] = fadePalettes[c + 1];
			px[p + 2] = fadePalettes[c + 2];
			px[p + 3] = 255;
		}
		ctx.putImageData(fadeFrame, 0, 0);
	};

	const drawCell = (sheet: HTMLImageElement, cell: number): void => {
		if (!ctx || !sprite) return;
		if (cell < 0) {
			ctx.fillStyle = '#000000';
			ctx.fillRect(sprite.x, sprite.y, sprite.w, sprite.h);
			return;
		}
		const sx = (cell % sprite.cols) * sprite.w;
		const sy = Math.floor(cell / sprite.cols) * sprite.h;
		ctx.drawImage(sheet, sx, sy, sprite.w, sprite.h, sprite.x, sprite.y, sprite.w, sprite.h);
	};

	let timerId = 0;
	let generation = 0;

	const run = (loaded: Awaited<NonNullable<typeof assets>>): void => {
		if (!ctx) return;
		clear();
		loaded.layers.forEach((img, i) => ctx.drawImage(img, spec.layers[i].x, spec.layers[i].y));
		if (loaded.fade && !fadeIndex) prepareFade(loaded.fade);
		const startMs = performance.now();
		let lastFade = -1;
		let lastCell = -2;
		const fadeStepAt = (elapsed: number): number => {
			if (!fadeSpec) return fadeSteps - 1;
			const durs = fadeSpec.stepDurationsMs;
			if (!durs || durs.length === 0) {
				return Math.min(fadeSteps - 1, Math.floor(elapsed / fadeSpec.stepMs));
			}
			let acc = 0;
			for (let s = 0; s < fadeSteps - 1; s++) {
				acc += durs[s % durs.length];
				if (elapsed < acc) return s;
			}
			return fadeSteps - 1;
		};
		const nextFadeDueMs = (elapsed: number): number => {
			if (!fadeSpec) return Infinity;
			const durs = fadeSpec.stepDurationsMs;
			if (!durs || durs.length === 0) {
				return (Math.floor(elapsed / fadeSpec.stepMs) + 1) * fadeSpec.stepMs;
			}
			let acc = 0;
			for (let s = 0; s < fadeSteps - 1; s++) {
				acc += durs[s % durs.length];
				if (elapsed < acc) return acc;
			}
			return Infinity;
		};
		const fadeDone = (): boolean => !fadeIndex || !fadeSpec || lastFade >= fadeSteps - 1;
		const frame = (now: number): void => {
			const elapsed = now - startMs;
			let fadeDrew = false;
			if (fadeIndex && fadeSpec && lastFade < fadeSteps - 1) {
				const step = fadeStepAt(elapsed);
				if (step !== lastFade) {
					lastFade = step;
					// putImageData repaints the full 640x480 frame, so redraw the bar on the same tick.
					drawFadeStep(step);
					fadeDrew = true;
				}
			}
			if (sprite && loaded.sheet && elapsed >= sprite.startMs) {
				const cell = sprite.cellAt(Math.floor((elapsed - sprite.startMs) / sprite.stepMs));
				if (cell !== lastCell || fadeDrew) {
					lastCell = cell;
					drawCell(loaded.sheet, cell);
				}
			}
		};
		// wake only when the next fade step or sprite cell is due (every 13 to 80 ms), not on
		// every display frame: the page keeps idle time for the VM worker while the guest boots
		const nextDueMs = (now: number): number => {
			const elapsed = now - startMs;
			let due = Infinity;
			if (!fadeDone() && fadeSpec) due = nextFadeDueMs(elapsed);
			if (sprite && loaded.sheet) {
				const at =
					elapsed < sprite.startMs
						? sprite.startMs
						: sprite.startMs + (Math.floor((elapsed - sprite.startMs) / sprite.stepMs) + 1) * sprite.stepMs;
				due = Math.min(due, at);
			}
			return due;
		};
		const tick = (): void => {
			timerId = 0;
			const now = performance.now();
			frame(now);
			const due = nextDueMs(now);
			if (Number.isFinite(due)) timerId = window.setTimeout(tick, Math.max(1, startMs + due - performance.now()));
		};
		tick();
	};

	const stop = (): void => {
		generation++;
		if (timerId) {
			window.clearTimeout(timerId);
			timerId = 0;
		}
		if (fitRaf && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(fitRaf);
			fitRaf = 0;
		}
	};

	return {
		node: stage,
		startAnim(): void {
			stop();
			clear();
			fit();
			const gen = generation;
			if (typeof Image !== 'function') return;
			loadAssets()
				.then((loaded) => {
					if (gen !== generation) return;
					run(loaded);
				})
				.catch(() => {
					// Stay solid #000000 CRT black if an asset fails to load.
				});
		},
		stopAnim: stop,
		dispose(): void {
			stop();
			observer?.disconnect();
		},
	};
}

// Real 4:3 640x480 Microsoft bitmap splash (Win 1.01, Win 2.03, Win 3.0, Win 95, Win 98, Win ME)
// with a 640x480 canvas overlay for the Windows 9x bottom palette-cycling wave bar.
const WIN9X_WAVE_BARS: Partial<Record<WindowsBootSplashKind, { y: number; h: number }>> = {
	// Rows sampled from the extracted 640x480 LOGO.SYS PNGs so only the uniform wave band shifts.
	win95: { y: 467, h: 13 },
	win98: { y: 473, h: 7 },
	winme: { y: 473, h: 7 },
};

function createSplashOverlayCanvas(width: number, height: number): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	canvas.className = 'vb-splash-screen vb-splash-overlay-canvas';
	canvas.width = width;
	canvas.height = height;
	canvas.setAttribute('aria-hidden', 'true');
	return canvas;
}

function captureImageStrip(
	img: HTMLImageElement,
	srcX: number,
	srcY: number,
	w: number,
	h: number
): HTMLCanvasElement | null {
	if (!img.complete || img.naturalWidth < srcX + w || img.naturalHeight < srcY + h) return null;
	const strip = document.createElement('canvas');
	strip.width = w;
	strip.height = h;
	const sctx = strip.getContext('2d', { alpha: false });
	if (!sctx) return null;
	sctx.imageSmoothingEnabled = false;
	sctx.drawImage(img, srcX, srcY, w, h, 0, 0, w, h);
	return strip;
}

function blitWrappedStrip(
	ctx: CanvasRenderingContext2D,
	strip: HTMLCanvasElement,
	dstY: number,
	shiftPx: number
): void {
	const w = strip.width;
	const h = strip.height;
	const sx = ((shiftPx % w) + w) % w;
	const rightW = w - sx;
	ctx.drawImage(strip, 0, 0, rightW, h, sx, dstY, rightW, h);
	if (sx > 0) {
		ctx.drawImage(strip, rightW, 0, sx, h, 0, dstY, sx, h);
	}
}

function buildFullFrameSplash(
	kind: WindowsBootSplashKind,
	src: string,
	alt: string,
	withWin9xWave = false
): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = `vb-splash-stage vb-splash-${kind}`;

	const frame = document.createElement('div');
	frame.className = 'vb-splash-4x3-frame';

	const img = document.createElement('img');
	img.className = 'vb-splash-4x3-img';
	img.loading = 'eager';
	img.decoding = 'sync';
	img.src = BOOT_ASSET_BASE + src;
	img.alt = alt;
	img.draggable = false;

	frame.appendChild(img);

	const waveBar = withWin9xWave ? WIN9X_WAVE_BARS[kind] : undefined;
	let overlay: HTMLCanvasElement | null = null;
	let ctx: CanvasRenderingContext2D | null = null;
	let strip: HTMLCanvasElement | null = null;
	let timerId = 0;
	let running = false;
	let startMs = 0;
	let lastShift = -1;
	let loadListener: (() => void) | null = null;

	if (waveBar) {
		overlay = createSplashOverlayCanvas(640, 480);
		ctx = overlay.getContext('2d', { alpha: true });
		if (ctx) ctx.imageSmoothingEnabled = false;
		frame.appendChild(overlay);
	}

	const clearLoadListener = (): void => {
		if (loadListener && typeof img.removeEventListener === 'function') {
			img.removeEventListener('load', loadListener);
		}
		loadListener = null;
	};

	const stopAnim = (): void => {
		running = false;
		if (timerId) {
			window.clearTimeout(timerId);
			timerId = 0;
		}
		clearLoadListener();
	};

	const drawWaveTick = (): void => {
		if (!running || !waveBar || !ctx) return;
		if (!strip) {
			strip = captureImageStrip(img, 0, waveBar.y, 640, waveBar.h);
			if (!strip) return;
		}
		const elapsed = performance.now() - startMs;
		const shift = (Math.floor(elapsed / 45) * 8) % 640;
		if (shift !== lastShift) {
			lastShift = shift;
			blitWrappedStrip(ctx, strip, waveBar.y, shift);
		}
		const nextAt = (Math.floor(elapsed / 45) + 1) * 45;
		timerId = window.setTimeout(drawWaveTick, Math.max(1, startMs + nextAt - performance.now()));
	};

	stage.appendChild(frame);
	const fitter = attachResponsiveSplashFit(stage, frame, 640, 480);
	return {
		node: stage,
		startAnim(): void {
			stopAnim();
			fitter.fit();
			if (!waveBar || !ctx) return;
			running = true;
			startMs = performance.now();
			lastShift = -1;
			ctx.clearRect(0, 0, 640, 480);
			strip ??= captureImageStrip(img, 0, waveBar.y, 640, waveBar.h);
			if (strip) {
				drawWaveTick();
			} else if (typeof img.addEventListener === 'function') {
				loadListener = () => {
					clearLoadListener();
					if (!running) return;
					startMs = performance.now();
					drawWaveTick();
				};
				img.addEventListener('load', loadListener);
			}
		},
		stopAnim,
		dispose(): void {
			stopAnim();
			fitter.dispose();
		},
	};
}

// Real centered Microsoft logo bitmap splash (Win 3.1 VGALOGO.RLE, Win NT 3.1 WINNT.BMP,
// Win NT 3.51 LANMA256.BMP, Win NT 4.0 WINNT256.BMP) at its exact native aspect ratio.
function buildCenteredBitmapSplash(
	kind: WindowsBootSplashKind,
	src: string,
	alt: string,
	width: number,
	height: number,
	imgClass = 'vb-splash-card-img'
): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = `vb-splash-stage vb-splash-${kind}`;

	const img = document.createElement('img');
	img.className = imgClass;
	img.loading = 'eager';
	img.decoding = 'sync';
	img.src = BOOT_ASSET_BASE + src;
	img.alt = alt;
	img.draggable = false;

	stage.appendChild(img);
	const fitter = attachResponsiveSplashFit(stage, img, width, height);
	return {
		node: stage,
		startAnim: fitter.fit,
		dispose: fitter.dispose,
	};
}

// Exact recessed trough and ribbon coordinates inside 640x480 win2k-logo.png:
// ribbon y=416..425 (10px tall), bevel border x=273..437 y=436..445,
// trough interior x=274..436 (163px) y=437..444 (8px).
const WIN2K_RIBBON_Y = 416;
const WIN2K_RIBBON_H = 10;
const WIN2K_TROUGH_X = 274;
const WIN2K_TROUGH_Y = 437;
const WIN2K_TROUGH_W = 163;
const WIN2K_TROUGH_H = 8;
const WIN2K_BLOCK_X = 275;
const WIN2K_BLOCK_Y = 438;
const WIN2K_BLOCK_W = 6;
const WIN2K_BLOCK_H = 6;
const WIN2K_BLOCK_PITCH = 8;
const WIN2K_BLOCK_COUNT = 20;
const WIN2K_RIBBON_STEP_MS = 50;
const WIN2K_BLOCK_STEP_MS = 300;

// Real Windows 2000 ntoskrnl.exe BITMAP #1 (640x480) + 640x480 canvas overlay for the
// scrolling blue shimmer ribbon and discrete integer-pixel progress blocks.
function buildWin2kContent(): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = 'vb-splash-stage vb-splash-win2k';

	const frame = document.createElement('div');
	frame.className = 'vb-splash-4x3-frame';

	const img = document.createElement('img');
	img.className = 'vb-splash-4x3-img';
	img.loading = 'eager';
	img.decoding = 'sync';
	img.src = BOOT_ASSET_BASE + 'win2k-logo.png';
	img.alt = 'Microsoft Windows 2000 Professional';
	img.draggable = false;

	const overlay = createSplashOverlayCanvas(640, 480);
	const ctx = overlay.getContext('2d', { alpha: true });
	if (ctx) ctx.imageSmoothingEnabled = false;

	frame.append(img, overlay);
	stage.appendChild(frame);

	let ribbonStrip: HTMLCanvasElement | null = null;
	let timerId = 0;
	let running = false;
	let startMs = 0;
	let lastRibbonShift = -1;
	let lastBlocks = -1;
	let loadListener: (() => void) | null = null;

	const clearLoadListener = (): void => {
		if (loadListener && typeof img.removeEventListener === 'function') {
			img.removeEventListener('load', loadListener);
		}
		loadListener = null;
	};

	const drawProgressBlocks = (blocks: number): void => {
		if (!ctx) return;
		if (blocks <= lastBlocks || lastBlocks < 0) {
			ctx.fillStyle = '#c0c0c0';
			ctx.fillRect(WIN2K_TROUGH_X, WIN2K_TROUGH_Y, WIN2K_TROUGH_W, WIN2K_TROUGH_H);
		}
		ctx.fillStyle = '#000080';
		const startIdx = blocks > lastBlocks && lastBlocks >= 0 ? lastBlocks : 0;
		for (let i = startIdx; i < blocks; i++) {
			ctx.fillRect(WIN2K_BLOCK_X + i * WIN2K_BLOCK_PITCH, WIN2K_BLOCK_Y, WIN2K_BLOCK_W, WIN2K_BLOCK_H);
		}
		lastBlocks = blocks;
	};

	const stopAnim = (): void => {
		running = false;
		if (timerId) {
			window.clearTimeout(timerId);
			timerId = 0;
		}
		clearLoadListener();
	};

	const tick = (): void => {
		if (!running || !ctx) return;
		const elapsed = performance.now() - startMs;

		if (!ribbonStrip) {
			ribbonStrip = captureImageStrip(img, 0, WIN2K_RIBBON_Y, 640, WIN2K_RIBBON_H);
		}
		if (ribbonStrip) {
			const shift = (Math.floor(elapsed / WIN2K_RIBBON_STEP_MS) * 8) % 640;
			if (shift !== lastRibbonShift) {
				lastRibbonShift = shift;
				blitWrappedStrip(ctx, ribbonStrip, WIN2K_RIBBON_Y, shift);
			}
		}

		const blocks = (Math.floor(elapsed / WIN2K_BLOCK_STEP_MS) % WIN2K_BLOCK_COUNT) + 1;
		if (blocks !== lastBlocks) {
			drawProgressBlocks(blocks);
		}

		const nextRibbon = (Math.floor(elapsed / WIN2K_RIBBON_STEP_MS) + 1) * WIN2K_RIBBON_STEP_MS;
		const nextBlock = (Math.floor(elapsed / WIN2K_BLOCK_STEP_MS) + 1) * WIN2K_BLOCK_STEP_MS;
		const nextAt = ribbonStrip ? Math.min(nextRibbon, nextBlock) : nextBlock;
		timerId = window.setTimeout(tick, Math.max(1, startMs + nextAt - performance.now()));
	};

	const fitter = attachResponsiveSplashFit(stage, frame, 640, 480);
	return {
		node: stage,
		startAnim(): void {
			stopAnim();
			fitter.fit();
			if (!ctx) return;
			running = true;
			startMs = performance.now();
			lastRibbonShift = -1;
			lastBlocks = -1;
			ctx.clearRect(0, 0, 640, 480);
			ribbonStrip ??= captureImageStrip(img, 0, WIN2K_RIBBON_Y, 640, WIN2K_RIBBON_H);
			if (!ribbonStrip && typeof img.addEventListener === 'function') {
				loadListener = () => {
					clearLoadListener();
					if (!running) return;
					ribbonStrip = captureImageStrip(img, 0, WIN2K_RIBBON_Y, 640, WIN2K_RIBBON_H);
					lastRibbonShift = -1;
				};
				img.addEventListener('load', loadListener);
			}
			tick();
		},
		stopAnim,
		dispose(): void {
			stopAnim();
			fitter.dispose();
		},
	};
}

function createWindowsFlagMark(className: string): HTMLDivElement {
	const flag = document.createElement('div');
	flag.className = className;
	flag.setAttribute('aria-hidden', 'true');
	const panes = ['tl', 'tr', 'bl', 'br'];
	for (const pane of panes) {
		const cell = document.createElement('span');
		cell.className = `${className}-pane ${className}-pane-${pane}`;
		flag.appendChild(cell);
	}
	return flag;
}

function buildVistaContent(): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = 'vb-splash-stage vb-splash-vista';

	const surface = document.createElement('div');
	surface.className = 'vb-splash-css-surface vb-splash-vista-surface';

	const center = document.createElement('div');
	center.className = 'vb-splash-vista-center';

	const track = document.createElement('div');
	track.className = 'vb-splash-vista-track';
	track.setAttribute('role', 'progressbar');
	track.setAttribute('aria-label', 'Windows Vista starting');

	const pill = document.createElement('div');
	pill.className = 'vb-splash-vista-pill';
	for (let i = 0; i < 3; i++) {
		const block = document.createElement('span');
		block.className = 'vb-splash-vista-block';
		pill.appendChild(block);
	}
	track.appendChild(pill);

	const modeLabel = document.createElement('div');
	modeLabel.className = 'vb-splash-vista-status';
	modeLabel.textContent = '';

	const footer = document.createElement('div');
	footer.className = 'vb-splash-vista-footer';
	footer.textContent = 'Microsoft Corporation';

	center.append(track, modeLabel);
	surface.append(center, footer);
	stage.appendChild(surface);

	const fitter = attachResponsiveSplashFit(stage, surface, 1024, 768);
	const setMode = (mode: 'boot' | 'resume' | 'suspend'): void => {
		if (mode === 'resume') {
			modeLabel.textContent = 'Resuming Windows...';
			track.setAttribute('aria-label', 'Resuming Windows');
		} else if (mode === 'suspend') {
			modeLabel.textContent = 'Saving machine state...';
			track.setAttribute('aria-label', 'Saving machine state');
		} else {
			modeLabel.textContent = '';
			track.setAttribute('aria-label', 'Windows Vista starting');
		}
	};

	return {
		node: stage,
		startAnim: fitter.fit,
		dispose: fitter.dispose,
		setMode,
	};
}

interface WinceSplashSpec {
	readonly title: string;
	readonly subtitle: string;
	readonly resumeLabel: string;
	readonly suspendLabel: string;
	readonly trackClass: string;
	readonly mode: 'segmented' | 'xp-blocks' | 'marquee' | 'pulse-bar' | 'metro-ring';
	readonly blockCount: number;
	readonly flagStyle: 'classic' | 'orb' | 'metro';
}

const WINCE_SPECS: Record<
	'wince3' | 'wince420' | 'wince500' | 'wince600' | 'wince700' | 'wince800',
	WinceSplashSpec
> = {
	wince3: {
		title: 'Microsoft Windows CE 3.0',
		subtitle: 'Powered by Windows CE',
		resumeLabel: 'Resuming Windows CE...',
		suspendLabel: 'Saving machine state...',
		trackClass: 'vb-splash-wince-bar-classic',
		mode: 'segmented',
		blockCount: 6,
		flagStyle: 'classic',
	},
	wince420: {
		title: 'Microsoft Windows CE .NET 4.2',
		subtitle: 'Powered by Windows CE .NET',
		resumeLabel: 'Resuming Windows CE .NET...',
		suspendLabel: 'Saving machine state...',
		trackClass: 'vb-splash-wince-bar-xp',
		mode: 'xp-blocks',
		blockCount: 3,
		flagStyle: 'classic',
	},
	wince500: {
		title: 'Microsoft Windows CE 5.0',
		subtitle: 'Embedded Operating System',
		resumeLabel: 'Resuming Windows CE...',
		suspendLabel: 'Saving machine state...',
		trackClass: 'vb-splash-wince-bar-ce5',
		mode: 'xp-blocks',
		blockCount: 3,
		flagStyle: 'classic',
	},
	wince600: {
		title: 'Windows Embedded CE 6.0',
		subtitle: 'Microsoft Corporation',
		resumeLabel: 'Resuming Windows Embedded CE...',
		suspendLabel: 'Saving machine state...',
		trackClass: 'vb-splash-wince-bar-ce6',
		mode: 'marquee',
		blockCount: 3,
		flagStyle: 'classic',
	},
	wince700: {
		title: 'Windows Embedded Compact 7',
		subtitle: 'Microsoft Corporation',
		resumeLabel: 'Resuming Windows...',
		suspendLabel: 'Saving machine state...',
		trackClass: 'vb-splash-wince-bar-ce7',
		mode: 'pulse-bar',
		blockCount: 3,
		flagStyle: 'orb',
	},
	wince800: {
		title: 'Windows Embedded Compact 2013',
		subtitle: 'Microsoft Corporation',
		resumeLabel: 'Resuming Windows...',
		suspendLabel: 'Saving machine state...',
		trackClass: 'vb-splash-wince-ring',
		mode: 'metro-ring',
		blockCount: 5,
		flagStyle: 'metro',
	},
};

function buildWinceContent(
	kind: 'wince3' | 'wince420' | 'wince500' | 'wince600' | 'wince700' | 'wince800'
): SplashBuildResult {
	const spec = WINCE_SPECS[kind];
	const stage = document.createElement('div');
	stage.className = `vb-splash-stage vb-splash-${kind} vb-splash-wince`;

	const surface = document.createElement('div');
	surface.className = `vb-splash-css-surface vb-splash-wince-surface vb-splash-${kind}-surface`;

	const card = document.createElement('div');
	card.className = 'vb-splash-wince-center';

	const logo =
		spec.flagStyle === 'orb'
			? createWindowsFlagMark('vb-splash-wince-orb')
			: spec.flagStyle === 'metro'
				? createWindowsFlagMark('vb-splash-wince-metro-flag')
				: createWindowsFlagMark('vb-splash-wince-flag');

	const title = document.createElement('div');
	title.className = 'vb-splash-wince-title';
	title.textContent = spec.title;

	const subtitle = document.createElement('div');
	subtitle.className = 'vb-splash-wince-subtitle';
	subtitle.textContent = spec.subtitle;

	const progress = document.createElement('div');
	progress.className = `vb-splash-wince-progress ${spec.trackClass}`;
	progress.setAttribute('role', 'progressbar');
	progress.setAttribute('aria-label', spec.title);

	if (spec.mode === 'metro-ring') {
		for (let i = 0; i < spec.blockCount; i++) {
			const dot = document.createElement('span');
			dot.className = `vb-splash-wince-ring-dot vb-splash-wince-ring-dot-${i}`;
			progress.appendChild(dot);
		}
	} else {
		const runner = document.createElement('div');
		runner.className = 'vb-splash-wince-runner';
		for (let i = 0; i < spec.blockCount; i++) {
			const block = document.createElement('span');
			block.className = 'vb-splash-wince-block';
			runner.appendChild(block);
		}
		progress.appendChild(runner);
	}

	const statusEl = document.createElement('div');
	statusEl.className = 'vb-splash-wince-status';
	statusEl.textContent = '';

	const footer = document.createElement('div');
	footer.className = 'vb-splash-wince-footer';
	footer.textContent = spec.flagStyle === 'classic' ? 'Microsoft Corporation' : '';

	card.append(logo, title, subtitle, progress, statusEl);
	surface.append(card);
	if (footer.textContent) surface.appendChild(footer);
	stage.appendChild(surface);

	const fitter = attachResponsiveSplashFit(stage, surface, 640, 480);
	const setMode = (mode: 'boot' | 'resume' | 'suspend'): void => {
		if (mode === 'resume') {
			statusEl.textContent = spec.resumeLabel;
		} else if (mode === 'suspend') {
			statusEl.textContent = spec.suspendLabel;
		} else {
			statusEl.textContent = '';
		}
	};

	return {
		node: stage,
		startAnim: fitter.fit,
		dispose: fitter.dispose,
		setMode,
	};
}

export function createWindowsBootSplash(kind: WindowsBootSplashKind): WindowsBootSplashController {
	const element = document.createElement('div');
	element.className = `vb-os-boot-splash vb-os-boot-splash-${kind}`;
	// Never intercept pointer events or override the guest Windows era cursor.
	element.style.pointerEvents = 'none';
	element.style.cursor = 'inherit';
	element.style.display = 'none';
	element.hidden = true;

	let built: SplashBuildResult;
	if (kind === 'win11') built = buildBootScreen(kind, WIN11_SCREEN);
	else if (kind === 'win10' || kind === 'win81') built = buildBootScreen(kind, WIN81_SCREEN);
	else if (kind === 'win7') built = buildBootScreen(kind, WIN7_SCREEN);
	else if (kind === 'vista') built = buildVistaContent();
	else if (
		kind === 'wince3' ||
		kind === 'wince420' ||
		kind === 'wince500' ||
		kind === 'wince600' ||
		kind === 'wince700' ||
		kind === 'wince800'
	) {
		built = buildWinceContent(kind);
	} else if (kind === 'winxp') built = buildBootScreen(kind, WINXP_SCREEN);
	else if (kind === 'win2k') built = buildWin2kContent();
	else if (kind === 'winnt4') {
		built = buildCenteredBitmapSplash(kind, 'winnt4-logo.png', 'Microsoft Windows NT Workstation 4.0', 489, 317);
	} else if (kind === 'winnt35') {
		built = buildCenteredBitmapSplash(kind, 'winnt35-logo.png', 'Microsoft Windows NT Server 3.51', 425, 337);
	} else if (kind === 'winnt31') {
		built = buildCenteredBitmapSplash(kind, 'winnt31-logo.png', 'Microsoft Windows NT 3.1', 355, 425);
	} else if (kind === 'winme') {
		built = buildFullFrameSplash(kind, 'winme-logo.png', 'Microsoft Windows Millennium Edition', true);
	} else if (kind === 'win98') {
		built = buildFullFrameSplash(kind, 'win98-logo.png', 'Microsoft Windows 98', true);
	} else if (kind === 'win95') {
		built = buildFullFrameSplash(kind, 'win95-logo.png', 'Microsoft Windows 95', true);
	} else if (kind === 'win31') {
		built = buildCenteredBitmapSplash(kind, 'win31-logo.png', 'Microsoft Windows 3.1', 355, 425, 'vb-splash-win31-img');
	} else if (kind === 'win30') {
		built = buildFullFrameSplash(kind, 'win30-logo.png', 'Microsoft Windows 3.0', false);
	} else if (kind === 'win2') {
		built = buildFullFrameSplash(kind, 'win203-logo.png', 'Microsoft Windows 2.03', false);
	} else {
		built = buildFullFrameSplash(kind, 'win101-logo.png', 'Microsoft Windows 1.01', false);
	}

	built.node.style.pointerEvents = 'none';
	built.node.style.cursor = 'inherit';
	built.node.style.display = 'none';
	built.node.hidden = true;

	const errorEl = document.createElement('div');
	errorEl.className = 'vb-os-boot-splash-error';
	errorEl.style.pointerEvents = 'none';
	errorEl.style.cursor = 'inherit';
	errorEl.hidden = true;

	element.append(built.node, errorEl);

	let visible = false;
	let splashMode: 'boot' | 'resume' | 'suspend' = 'boot';
	const setElementMode = (mode: 'boot' | 'resume' | 'suspend'): void => {
		splashMode = mode;
		if (element.dataset) {
			element.dataset.mode = mode;
		}
		if (typeof element.setAttribute === 'function') {
			element.setAttribute('data-mode', mode);
		}
		built.setMode?.(mode);
	};
	setElementMode('boot');

	const clearErrorNode = (): void => {
		if (typeof errorEl.replaceChildren === 'function') {
			errorEl.replaceChildren();
		} else {
			errorEl.textContent = '';
			const kids = (errorEl as unknown as { children?: unknown[] }).children;
			if (Array.isArray(kids)) {
				kids.length = 0;
			}
		}
	};

	const hideNow = (): void => {
		built.stopAnim?.();
		visible = false;
		built.node.hidden = true;
		built.node.style.display = 'none';
		errorEl.hidden = true;
		element.hidden = true;
		element.style.display = 'none';
	};

	return {
		kind,
		element,
		show(_statusText?: string): void {
			clearErrorNode();
			errorEl.hidden = true;
			built.node.hidden = false;
			built.node.style.display = '';
			element.hidden = false;
			element.style.display = '';
			visible = true;
			built.startAnim?.();
		},
		setResumeMode(resuming = true): void {
			setElementMode(resuming ? 'resume' : splashMode === 'suspend' ? 'suspend' : 'boot');
		},
		setSuspendMode(suspending = true): void {
			setElementMode(suspending ? 'suspend' : splashMode === 'resume' ? 'resume' : 'boot');
		},
		setStatus(_statusText: string): void {
			// Keep splash 1:1 with real Windows (no CLI status text).
		},
		setError(errorText: string): void {
			clearErrorNode();
			if (!errorText) {
				if (visible) {
					errorEl.hidden = true;
					built.node.hidden = false;
					built.node.style.display = '';
					element.hidden = false;
					element.style.display = '';
					built.startAnim?.();
				} else {
					hideNow();
				}
				return;
			}
			built.stopAnim?.();
			built.node.hidden = true;
			built.node.style.display = 'none';
			errorEl.appendChild(renderWindowsBugcheck(kind, errorText));
			errorEl.hidden = false;
			element.hidden = false;
			element.style.display = '';
			visible = true;
		},
		fadeOutAndHide(): void {
			// Crisp instant cut like real hardware, no invented fade transition.
			if (!visible) return;
			hideNow();
		},
		hideImmediate(): void {
			hideNow();
		},
		isVisible(): boolean {
			return visible;
		},
		dispose(): void {
			hideNow();
			built.dispose?.();
			element.remove();
		},
	};
}
