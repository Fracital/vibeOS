// Windows boot splash overlays shown over a vibeBox VM while it boots or resumes (Win1.01,
// Win2.03, Win3.0, Win3.1/3.11, Win95/98/ME, WinNT 3.1/3.51/4.0, Win2000, WinXP, Win7,
// Win8.1, Win10, Win11), so text mode loaders and slow stretches never show. The XP, 7,
// 8.1, 10 and 11 screens are drawn on a canvas at the guest's own boot resolution from
// bitmaps taken from the guest disks and match framebuffer captures of those guests pixel
// for pixel (see buildBootScreen). They run on the page clock, independent of VM worker load.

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
	| 'win7'
	| 'win81'
	| 'win10'
	| 'win11';

export interface WindowsBootSplashController {
	readonly kind: WindowsBootSplashKind;
	readonly element: HTMLDivElement;
	show(statusText?: string): void;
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
	osType?: string;
}): WindowsBootSplashKind | null {
	const hay = `${vm.id ?? ''} ${vm.name ?? ''} ${vm.osType ?? ''}`.toLowerCase();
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
	return null;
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

	return nonBlack >= Math.ceil(total * 0.35) && colorful >= Math.ceil(total * 0.25);
}

interface SplashBuildResult {
	node: HTMLDivElement;
	startAnim?: () => void;
	stopAnim?: () => void;
	dispose?: () => void;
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
}

interface BootScreenSpec {
	width: number;
	height: number;
	layers: readonly BootScreenLayer[];
	fade?: BootScreenFade;
	sprite?: BootScreenSprite;
}

const BOOT_ASSET_BASE = '/vibedos-boot/';

// ntoskrnl.exe BITMAP 1 on the 640x480 mode, drawn untouched so the bright orange "xp",
// flag shading and rounded progress bar track stay crisp without palette-index corruption.
// BITMAP 8 (three glowing blue blocks) sweeps across the box interior at (259, 354) from
// frame 0 at 80.11 ms per step over 18 positions.
const WINXP_SCREEN: BootScreenSpec = {
	width: 640,
	height: 480,
	layers: [{ src: 'winxp-boot.png', x: 0, y: 0 }],
	sprite: {
		src: 'winxp-bar.png',
		x: 259,
		y: 354,
		w: 118,
		h: 9,
		cols: 18,
		startMs: 0,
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

// Shared DPR-aware aspect-ratio-preserving fitter for all boot splashes (canvas or 4:3 frame).
// Uses whole device pixels when within 1% of an integer multiple so 1x/2x fits stay razor-sharp,
// and switches to smooth scaling (never jagged pixelated resampling) at any fractional scale.
function fitSplashBox(stage: HTMLElement, box: HTMLElement, width: number, height: number): boolean {
	const cw = stage.clientWidth;
	const ch = stage.clientHeight;
	if (cw <= 0 || ch <= 0) return false;
	const dpr = window.devicePixelRatio || 1;
	const raw = Math.min(cw / width, ch / height) * dpr;
	const whole = Math.round(raw);
	const isIntegerScale = whole >= 1 && Math.abs(raw - whole) <= raw * 0.01;
	const scale = (isIntegerScale ? whole : raw) / dpr;
	box.style.width = `${Math.round(width * scale)}px`;
	box.style.height = `${Math.round(height * scale)}px`;
	box.classList.toggle('vb-splash-screen-down', !isIntegerScale);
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

// Draws an immediate synchronous fallback boot screen for XP/7/8.1/10/11 on frame 0 so the
// splash is never pitch-black while PNG assets download over a busy connection.
function drawBootScreenFallback(
	ctx: CanvasRenderingContext2D,
	kind: WindowsBootSplashKind,
	width: number,
	height: number,
	step: number
): void {
	ctx.fillStyle = '#000000';
	ctx.fillRect(0, 0, width, height);

	if (kind === 'win10' || kind === 'win81') {
		// Exact Windows 8.1/10 perspective 4-pane cyan logo (#00adef) centered at (463, 236, 98x115)
		ctx.fillStyle = '#00adef';
		// Top-left pane
		ctx.beginPath();
		ctx.moveTo(463, 250);
		ctx.lineTo(506, 244);
		ctx.lineTo(506, 290);
		ctx.lineTo(463, 290);
		ctx.closePath();
		ctx.fill();
		// Top-right pane
		ctx.beginPath();
		ctx.moveTo(512, 243);
		ctx.lineTo(561, 236);
		ctx.lineTo(561, 290);
		ctx.lineTo(512, 290);
		ctx.closePath();
		ctx.fill();
		// Bottom-left pane
		ctx.beginPath();
		ctx.moveTo(463, 296);
		ctx.lineTo(506, 296);
		ctx.lineTo(506, 342);
		ctx.lineTo(463, 336);
		ctx.closePath();
		ctx.fill();
		// Bottom-right pane
		ctx.beginPath();
		ctx.moveTo(512, 296);
		ctx.lineTo(561, 296);
		ctx.lineTo(561, 351);
		ctx.lineTo(512, 343);
		ctx.closePath();
		ctx.fill();

		// 5-dot circular white spinner at (512, 602)
		const cx = 512;
		const cy = 602;
		const radius = 14;
		ctx.fillStyle = '#ffffff';
		for (let i = 0; i < 5; i++) {
			const angle = ((step * 0.22 - i * 0.42) % (Math.PI * 2)) - Math.PI / 2;
			const dx = cx + Math.cos(angle) * radius;
			const dy = cy + Math.sin(angle) * radius;
			ctx.beginPath();
			ctx.arc(dx, dy, 2.3, 0, Math.PI * 2);
			ctx.fill();
		}
		return;
	}

	if (kind === 'win11') {
		// Windows 11 flat 4-square blue logo (#0078d4) centered at (468, 236)
		ctx.fillStyle = '#0078d4';
		const sz = 41;
		const gap = 5;
		const x0 = 468;
		const y0 = 250;
		ctx.fillRect(x0, y0, sz, sz);
		ctx.fillRect(x0 + sz + gap, y0, sz, sz);
		ctx.fillRect(x0, y0 + sz + gap, sz, sz);
		ctx.fillRect(x0 + sz + gap, y0 + sz + gap, sz, sz);

		// Smooth white ring spinner at (512, 602)
		const cx = 512;
		const cy = 602;
		const a0 = (step * 0.24) % (Math.PI * 2);
		ctx.strokeStyle = '#ffffff';
		ctx.lineWidth = 3;
		ctx.lineCap = 'round';
		ctx.beginPath();
		ctx.arc(cx, cy, 13, a0, a0 + Math.PI * 1.35);
		ctx.stroke();
		return;
	}

	if (kind === 'win7') {
		// Windows 7 glowing 4-pane flag + "Starting Windows" + copyright on 1024x768
		drawClassicWindowsFlag(ctx, 456, 336, 1.15);
		ctx.textBaseline = 'top';
		ctx.fillStyle = '#e8e8e8';
		ctx.font = '24px "Segoe UI", "Liberation Sans", Arial, sans-serif';
		const msg = 'Starting Windows';
		ctx.fillText(msg, Math.round((width - ctx.measureText(msg).width) / 2), 525);
		ctx.fillStyle = '#8c8c8c';
		ctx.font = '13px "Segoe UI", "Liberation Sans", Arial, sans-serif';
		const copy = '© Microsoft Corporation';
		ctx.fillText(copy, Math.round((width - ctx.measureText(copy).width) / 2), 720);
		return;
	}

	if (kind === 'winxp') {
		// Clean Windows XP fallback while winxp-boot.png decodes
		drawClassicWindowsFlag(ctx, 294, 118, 1.15);
		ctx.textBaseline = 'top';
		ctx.fillStyle = '#ffffff';
		ctx.font = '18px "Liberation Sans", Arial, sans-serif';
		ctx.fillText('Microsoft®', 208, 208);
		ctx.font = 'bold 48px "Liberation Sans", Arial, sans-serif';
		ctx.fillText('Windows', 208, 228);
		const ww = ctx.measureText('Windows').width;
		ctx.fillStyle = '#f26522';
		ctx.font = 'bold 34px "Liberation Sans", Arial, sans-serif';
		ctx.fillText('xp', 214 + ww, 224);

		// Clean unbroken rounded progress bar track
		ctx.strokeStyle = '#9e9e9e';
		ctx.lineWidth = 1.5;
		ctx.strokeRect(256, 351, 124, 15);
		const pos = step % 18;
		ctx.fillStyle = '#3366ee';
		for (let i = 0; i < 3; i++) {
			const bx = 259 + (pos - 2 + i) * 8;
			if (bx >= 259 && bx + 6 <= 377) {
				ctx.fillRect(bx, 354, 6, 9);
			}
		}
		ctx.fillStyle = '#d0d0d0';
		ctx.font = '12px "Liberation Sans", Arial, sans-serif';
		ctx.fillText('Copyright © Microsoft Corporation', 24, 444);
		ctx.font = 'bold italic 16px "Liberation Sans", Arial, sans-serif';
		ctx.fillText('Microsoft', 542, 442);
	}
}

// Draws the classic 4-color waving Windows flag with trailing black-outlined pixel squares
// used on Windows NT 3.1/3.51/4.0, Windows 98 and Windows Me.
function drawClassicWindowsFlag(ctx: CanvasRenderingContext2D, x: number, y: number, scale = 1): void {
	ctx.save();
	ctx.translate(x, y);
	ctx.scale(scale, scale);

	// Trailing motion squares on the left side of the flag
	const trail: Array<[number, number, number, string]> = [
		[0, 14, 6, '#1a1a1a'],
		[9, 10, 7, '#e52b20'],
		[3, 28, 6, '#1a1a1a'],
		[11, 25, 7, '#0072c6'],
		[1, 42, 6, '#1a1a1a'],
		[10, 40, 7, '#0072c6'],
		[19, 8, 8, '#e52b20'],
		[19, 20, 8, '#e52b20'],
		[19, 34, 8, '#0072c6'],
		[19, 46, 8, '#0072c6'],
	];
	for (const [tx, ty, sz, color] of trail) {
		ctx.fillStyle = color;
		ctx.fillRect(tx, ty, sz, sz);
		ctx.strokeStyle = '#111111';
		ctx.lineWidth = 1.5;
		ctx.strokeRect(tx, ty, sz, sz);
	}

	// Four waving panes inside black frame
	const drawPane = (
		p0: [number, number],
		c1: [number, number],
		p1: [number, number],
		p2: [number, number],
		c2: [number, number],
		p3: [number, number],
		fill: string
	): void => {
		ctx.beginPath();
		ctx.moveTo(p0[0], p0[1]);
		ctx.quadraticCurveTo(c1[0], c1[1], p1[0], p1[1]);
		ctx.lineTo(p2[0], p2[1]);
		ctx.quadraticCurveTo(c2[0], c2[1], p3[0], p3[1]);
		ctx.closePath();
		ctx.fillStyle = fill;
		ctx.fill();
		ctx.strokeStyle = '#111111';
		ctx.lineWidth = 2.5;
		ctx.stroke();
	};

	// Top-left red pane
	drawPane([31, 9], [46, 3], [61, 8], [58, 30], [43, 25], [29, 31], '#e52b20');
	// Top-right green pane
	drawPane([64, 9], [79, 14], [94, 9], [91, 31], [76, 36], [61, 31], '#4ca929');
	// Bottom-left blue pane
	drawPane([28, 35], [43, 29], [57, 34], [54, 56], [39, 51], [25, 57], '#0072c6');
	// Bottom-right yellow pane
	drawPane([60, 35], [75, 40], [90, 35], [87, 57], [72, 62], [57, 57], '#f9c513');

	ctx.restore();
}

// Draws a classic 3D sunken Win95/NT4 beveled progress trough with marching navy blocks.
function drawClassicProgressBar(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	w: number,
	h: number,
	step: number,
	blockColor = '#000080'
): void {
	// Outer sunken bevel
	ctx.fillStyle = '#808080';
	ctx.fillRect(x, y, w, 1);
	ctx.fillRect(x, y, 1, h);
	ctx.fillStyle = '#ffffff';
	ctx.fillRect(x, y + h - 1, w, 1);
	ctx.fillRect(x + w - 1, y, 1, h);

	// Inner sunken bevel
	ctx.fillStyle = '#404040';
	ctx.fillRect(x + 1, y + 1, w - 2, 1);
	ctx.fillRect(x + 1, y + 1, 1, h - 2);
	ctx.fillStyle = '#d4d0c8';
	ctx.fillRect(x + 1, y + h - 2, w - 2, 1);
	ctx.fillRect(x + w - 2, y + 1, 1, h - 2);

	// Trough interior
	const ix = x + 3;
	const iy = y + 3;
	const iw = w - 6;
	const ih = h - 6;
	ctx.fillStyle = '#e8e8e8';
	ctx.fillRect(ix, iy, iw, ih);

	const blockW = 10;
	const gap = 3;
	const stride = blockW + gap;
	const totalSlots = Math.max(1, Math.floor((iw + gap) / stride));
	const filled = (step % (totalSlots + 2)) + 1;
	ctx.fillStyle = blockColor;
	for (let i = 0; i < Math.min(filled, totalSlots); i++) {
		const bx = ix + i * stride;
		const bw = Math.min(blockW, ix + iw - bx);
		if (bw > 0) ctx.fillRect(bx, iy, bw, ih);
	}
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
		]).then(([layers, sheet, fade]) => ({ layers, sheet, fade }));
		return assets;
	};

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
		for (let i = 15; i >= 0; i--) {
			lookup.set((pal[last + i * 4] << 16) | (pal[last + i * 4 + 1] << 8) | pal[last + i * 4 + 2], i);
		}
		fadeFrame = ctx.getImageData(0, 0, spec.width, spec.height);
		const px = fadeFrame.data;
		fadeIndex = new Uint8Array(spec.width * spec.height);
		for (let i = 0, p = 0; i < fadeIndex.length; i++, p += 4) {
			fadeIndex[i] = lookup.get((px[p] << 16) | (px[p + 1] << 8) | px[p + 2]) ?? 0;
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
		const fadeDone = (): boolean => !fadeIndex || !fadeSpec || lastFade >= fadeSteps - 1;
		const frame = (now: number): void => {
			const elapsed = now - startMs;
			if (fadeIndex && fadeSpec && lastFade < fadeSteps - 1) {
				const step = Math.min(fadeSteps - 1, Math.floor(elapsed / fadeSpec.stepMs));
				if (step !== lastFade) {
					lastFade = step;
					drawFadeStep(step);
				}
			}
			if (sprite && loaded.sheet && elapsed >= sprite.startMs) {
				const cell = sprite.cellAt(Math.floor((elapsed - sprite.startMs) / sprite.stepMs));
				if (cell !== lastCell) {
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
			if (!fadeDone() && fadeSpec) due = (Math.floor(elapsed / fadeSpec.stepMs) + 1) * fadeSpec.stepMs;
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

	const startFallbackAnim = (gen: number): void => {
		if (!ctx) return;
		let fbStep = 0;
		drawBootScreenFallback(ctx, kind, spec.width, spec.height, fbStep);
		const fbTick = (): void => {
			if (gen !== generation) return;
			fbStep++;
			drawBootScreenFallback(ctx, kind, spec.width, spec.height, fbStep);
			timerId = window.setTimeout(fbTick, 60);
		};
		timerId = window.setTimeout(fbTick, 60);
	};

	return {
		node: stage,
		startAnim(): void {
			stop();
			fit();
			const gen = generation;
			// Render synchronous era fallback immediately so the screen is never pitch-black
			// while PNG assets download over a busy connection.
			startFallbackAnim(gen);
			loadAssets()
				.then((loaded) => {
					if (gen !== generation) return;
					if (timerId) {
						window.clearTimeout(timerId);
						timerId = 0;
					}
					run(loaded);
				})
				.catch(() => {
					// Keep the synchronous fallback + spinner running if a PNG asset fails to load.
				});
		},
		stopAnim: stop,
		dispose(): void {
			stop();
			observer?.disconnect();
		},
	};
}

// Authentic graphical Windows NT Workstation splash screen (NT 4.0, NT 3.51, NT 3.1):
// crisp white/silver Workstation banner with classic Windows flag, era header band,
// 4-color accent stripe and animated sunken navy progress bar (never a blue text screen).
function buildWinNtContent(kind: 'winnt31' | 'winnt35' | 'winnt4'): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = `vb-splash-stage vb-splash-${kind}`;

	const width = 640;
	const height = 480;
	const canvas = document.createElement('canvas');
	canvas.className = 'vb-splash-screen';
	canvas.width = width;
	canvas.height = height;
	canvas.setAttribute('aria-hidden', 'true');
	stage.appendChild(canvas);

	const ctx = canvas.getContext('2d', { alpha: false });
	const editionLabel =
		kind === 'winnt4' ? 'Workstation 4.0' : kind === 'winnt35' ? 'Workstation 3.51' : 'Version 3.1';
	const subtitle =
		kind === 'winnt4'
			? 'Built on NT Technology'
			: kind === 'winnt35'
				? '32-Bit Operating System'
				: '32-Bit Operating System';
	const copyright =
		kind === 'winnt4'
			? 'Copyright (C) 1985-1996 Microsoft Corporation.'
			: kind === 'winnt35'
				? 'Copyright (C) 1985-1995 Microsoft Corporation.'
				: 'Copyright (C) 1985-1993 Microsoft Corporation.';
	const headerTop = kind === 'winnt4' ? '#1c5a9c' : kind === 'winnt35' ? '#1b6478' : '#007575';
	const headerBottom = kind === 'winnt4' ? '#8abae6' : kind === 'winnt35' ? '#7ab2c2' : '#58a8a8';
	const accentBlue = kind === 'winnt4' ? '#003399' : kind === 'winnt35' ? '#004d66' : '#005e5e';

	const drawStatic = (): void => {
		if (!ctx) return;
		// Crisp white Workstation card
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, width, height);

		// Era sky/teal top banner band
		const grad = ctx.createLinearGradient(0, 0, width, 108);
		grad.addColorStop(0, headerTop);
		grad.addColorStop(0.65, headerBottom);
		grad.addColorStop(1, '#dcebf7');
		ctx.fillStyle = grad;
		ctx.fillRect(0, 0, width, 104);

		// Soft cloud silhouettes in the NT 4.0 / 3.51 sky header
		ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
		ctx.beginPath();
		ctx.ellipse(110, 82, 95, 26, 0, 0, Math.PI * 2);
		ctx.ellipse(240, 74, 110, 30, 0, 0, Math.PI * 2);
		ctx.ellipse(420, 86, 125, 24, 0, 0, Math.PI * 2);
		ctx.ellipse(560, 68, 90, 28, 0, 0, Math.PI * 2);
		ctx.fill();

		// 4-color Windows horizontal accent bar under header
		const stripeY = 104;
		ctx.fillStyle = '#e52b20';
		ctx.fillRect(0, stripeY, 160, 5);
		ctx.fillStyle = '#4ca929';
		ctx.fillRect(160, stripeY, 160, 5);
		ctx.fillStyle = '#0072c6';
		ctx.fillRect(320, stripeY, 160, 5);
		ctx.fillStyle = '#f9c513';
		ctx.fillRect(480, stripeY, 160, 5);

		// Subtle cool light-gray lower panel band
		ctx.fillStyle = '#f0f3f7';
		ctx.fillRect(0, 344, width, height - 344);
		ctx.fillStyle = '#c8d2de';
		ctx.fillRect(0, 344, width, 1);

		// Classic Windows flag on the left of the logo lockup
		drawClassicWindowsFlag(ctx, 88, 174, 1.32);

		// Crisp Workstation typography
		ctx.textBaseline = 'top';
		ctx.fillStyle = '#333b48';
		ctx.font = 'bold 21px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		ctx.fillText('Microsoft', 238, 166);

		ctx.fillStyle = '#111111';
		ctx.font = 'bold 48px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		ctx.fillText('Windows', 236, 190);
		const winWidth = ctx.measureText('Windows').width;
		ctx.fillStyle = accentBlue;
		ctx.fillText('NT', 244 + winWidth, 190);

		ctx.fillStyle = '#444444';
		ctx.font = 'bold 12px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		ctx.fillText('TM', 246 + winWidth + ctx.measureText('NT').width, 196);

		ctx.fillStyle = accentBlue;
		ctx.font = 'bold 25px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		ctx.fillText(editionLabel, 238, 248);

		ctx.fillStyle = '#526072';
		ctx.font = '14px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		ctx.fillText(subtitle, 238, 282);

		// Starting status & copyright
		ctx.fillStyle = '#2c3440';
		ctx.font = '13px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		ctx.fillText('Starting Windows NT...', 190, 368);

		ctx.fillStyle = '#555d68';
		ctx.font = '11px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		const copyW = ctx.measureText(copyright).width;
		ctx.fillText(copyright, Math.round((width - copyW) / 2), 446);

		// Outer 1px crisp border
		ctx.strokeStyle = '#9aa6b4';
		ctx.lineWidth = 2;
		ctx.strokeRect(1, 1, width - 2, height - 2);
	};

	let timerId = 0;
	let step = 0;
	drawStatic();
	if (ctx) drawClassicProgressBar(ctx, 190, 392, 260, 18, 2, accentBlue);

	const fit = (): void => {
		fitSplashCanvas(stage, canvas, width, height);
	};
	const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
	observer?.observe(stage);

	const stop = (): void => {
		if (timerId) {
			window.clearTimeout(timerId);
			timerId = 0;
		}
	};

	const tick = (): void => {
		timerId = 0;
		step++;
		if (ctx) drawClassicProgressBar(ctx, 190, 392, 260, 18, step, accentBlue);
		timerId = window.setTimeout(tick, 140);
	};

	return {
		node: stage,
		startAnim(): void {
			stop();
			step = 1;
			drawStatic();
			if (ctx) drawClassicProgressBar(ctx, 190, 392, 260, 18, step, accentBlue);
			fit();
			timerId = window.setTimeout(tick, 140);
		},
		stopAnim: stop,
		dispose(): void {
			stop();
			observer?.disconnect();
		},
	};
}

// Authentic Windows 98 cloud splash (640x480) + bottom animated blue wave bar.
function buildWin98Content(): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = 'vb-splash-stage vb-splash-win98';

	const width = 640;
	const height = 480;
	const canvas = document.createElement('canvas');
	canvas.className = 'vb-splash-screen';
	canvas.width = width;
	canvas.height = height;
	canvas.setAttribute('aria-hidden', 'true');
	stage.appendChild(canvas);

	const ctx = canvas.getContext('2d', { alpha: false });
	const waveH = 18;

	const drawStatic = (): void => {
		if (!ctx) return;
		const sky = ctx.createLinearGradient(0, 0, 0, height - waveH);
		sky.addColorStop(0, '#5a9be0');
		sky.addColorStop(0.55, '#9bc8f5');
		sky.addColorStop(1, '#d8ecfc');
		ctx.fillStyle = sky;
		ctx.fillRect(0, 0, width, height - waveH);

		// Soft cloud banks
		ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
		ctx.beginPath();
		ctx.ellipse(90, 110, 120, 42, 0, 0, Math.PI * 2);
		ctx.ellipse(260, 80, 150, 48, 0, 0, Math.PI * 2);
		ctx.ellipse(510, 120, 140, 45, 0, 0, Math.PI * 2);
		ctx.ellipse(160, 350, 170, 52, 0, 0, Math.PI * 2);
		ctx.ellipse(470, 360, 180, 56, 0, 0, Math.PI * 2);
		ctx.fill();

		// Centered Windows 98 logo lockup
		drawClassicWindowsFlag(ctx, 250, 124, 1.4);

		ctx.textBaseline = 'top';
		ctx.fillStyle = '#1c2b3a';
		ctx.font = 'bold 22px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		ctx.fillText('Microsoft', 176, 240);

		ctx.fillStyle = '#000000';
		ctx.font = 'bold 54px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		ctx.fillText('Windows', 174, 264);
		const winW = ctx.measureText('Windows').width;
		ctx.fillStyle = '#144c9e';
		ctx.font = 'bold 54px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		ctx.fillText('98', 184 + winW, 264);

		ctx.fillStyle = '#2c3d4f';
		ctx.font = '12px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		const copy = 'Copyright (C) 1981-1999 Microsoft Corp.';
		ctx.fillText(copy, Math.round((width - ctx.measureText(copy).width) / 2), 426);
	};

	const drawWave = (phase: number): void => {
		if (!ctx) return;
		const offset = (phase * 16) % width;
		const g = ctx.createLinearGradient(-offset, 0, width * 2 - offset, 0);
		g.addColorStop(0, '#4b8fe8');
		g.addColorStop(0.125, '#8bc6ff');
		g.addColorStop(0.25, '#d6eeff');
		g.addColorStop(0.375, '#8bc6ff');
		g.addColorStop(0.5, '#4b8fe8');
		g.addColorStop(0.625, '#8bc6ff');
		g.addColorStop(0.75, '#d6eeff');
		g.addColorStop(0.875, '#8bc6ff');
		g.addColorStop(1, '#4b8fe8');
		ctx.fillStyle = g;
		ctx.fillRect(0, height - waveH, width, waveH);
	};

	let timerId = 0;
	let phase = 0;
	drawStatic();
	drawWave(0);

	const fit = (): void => {
		fitSplashCanvas(stage, canvas, width, height);
	};
	const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
	observer?.observe(stage);

	const stop = (): void => {
		if (timerId) {
			window.clearTimeout(timerId);
			timerId = 0;
		}
	};

	const tick = (): void => {
		timerId = 0;
		phase++;
		drawWave(phase);
		timerId = window.setTimeout(tick, 50);
	};

	return {
		node: stage,
		startAnim(): void {
			stop();
			phase = 0;
			drawStatic();
			drawWave(0);
			fit();
			timerId = window.setTimeout(tick, 50);
		},
		stopAnim: stop,
		dispose(): void {
			stop();
			observer?.disconnect();
		},
	};
}

// Authentic Windows Millennium Edition (2000) crisp white 640x480 splash + bottom blue wave bar.
function buildWinMeContent(): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = 'vb-splash-stage vb-splash-winme';

	const width = 640;
	const height = 480;
	const canvas = document.createElement('canvas');
	canvas.className = 'vb-splash-screen';
	canvas.width = width;
	canvas.height = height;
	canvas.setAttribute('aria-hidden', 'true');
	stage.appendChild(canvas);

	const ctx = canvas.getContext('2d', { alpha: false });
	const waveH = 18;

	const drawStatic = (): void => {
		if (!ctx) return;
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, width, height - waveH);

		// Subtle pale blue-gray diagonal wash in top-right
		const wash = ctx.createLinearGradient(340, 0, width, 200);
		wash.addColorStop(0, 'rgba(180, 212, 246, 0)');
		wash.addColorStop(1, 'rgba(180, 212, 246, 0.35)');
		ctx.fillStyle = wash;
		ctx.fillRect(340, 0, width - 340, 220);

		drawClassicWindowsFlag(ctx, 254, 120, 1.38);

		ctx.textBaseline = 'top';
		ctx.fillStyle = '#333b48';
		ctx.font = 'bold 21px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		ctx.fillText('Microsoft', 174, 238);

		ctx.fillStyle = '#000000';
		ctx.font = 'bold 52px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		ctx.fillText('Windows', 172, 262);
		const winW = ctx.measureText('Windows').width;
		ctx.fillStyle = '#0054a6';
		ctx.fillText('Me', 182 + winW, 262);

		ctx.fillStyle = '#4e5d6e';
		ctx.font = '19px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		ctx.fillText('Millennium Edition', 174, 326);

		ctx.fillStyle = '#666f7a';
		ctx.font = '11px "Liberation Sans", "DejaVu Sans", Arial, sans-serif';
		const copy = 'Copyright (C) 1981-2000 Microsoft Corporation.';
		ctx.fillText(copy, Math.round((width - ctx.measureText(copy).width) / 2), 426);
	};

	const drawWave = (phase: number): void => {
		if (!ctx) return;
		const offset = (phase * 16) % width;
		const g = ctx.createLinearGradient(-offset, 0, width * 2 - offset, 0);
		g.addColorStop(0, '#1e6bd6');
		g.addColorStop(0.125, '#68b0ff');
		g.addColorStop(0.25, '#d0e8ff');
		g.addColorStop(0.375, '#68b0ff');
		g.addColorStop(0.5, '#1e6bd6');
		g.addColorStop(0.625, '#68b0ff');
		g.addColorStop(0.75, '#d0e8ff');
		g.addColorStop(0.875, '#68b0ff');
		g.addColorStop(1, '#1e6bd6');
		ctx.fillStyle = g;
		ctx.fillRect(0, height - waveH, width, waveH);
	};

	let timerId = 0;
	let phase = 0;
	drawStatic();
	drawWave(0);

	const fit = (): void => {
		fitSplashCanvas(stage, canvas, width, height);
	};
	const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
	observer?.observe(stage);

	const stop = (): void => {
		if (timerId) {
			window.clearTimeout(timerId);
			timerId = 0;
		}
	};

	const tick = (): void => {
		timerId = 0;
		phase++;
		drawWave(phase);
		timerId = window.setTimeout(tick, 50);
	};

	return {
		node: stage,
		startAnim(): void {
			stop();
			phase = 0;
			drawStatic();
			drawWave(0);
			fit();
			timerId = window.setTimeout(tick, 50);
		},
		stopAnim: stop,
		dispose(): void {
			stop();
			observer?.disconnect();
		},
	};
}

// Authentic early Windows 1.01 (1985) and Windows 2.03 (1987) 640x480 startup splash:
// classic 4-pane rectangular window logo on deep teal-slate backdrop (never a BSOD blue screen).
function buildWin1x2xContent(kind: 'win1' | 'win2'): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = `vb-splash-stage vb-splash-${kind}`;

	const width = 640;
	const height = 480;
	const canvas = document.createElement('canvas');
	canvas.className = 'vb-splash-screen';
	canvas.width = width;
	canvas.height = height;
	canvas.setAttribute('aria-hidden', 'true');
	stage.appendChild(canvas);

	const ctx = canvas.getContext('2d', { alpha: false });
	const bg = kind === 'win1' ? '#004f6e' : '#005a78';
	const versionLabel = kind === 'win1' ? 'Version 1.01' : 'Version 2.03';
	const copyright =
		kind === 'win1'
			? 'Copyright (C) Microsoft Corp. 1985'
			: 'Copyright (C) 1985-1987 Microsoft Corp.';

	const draw = (): void => {
		if (!ctx) return;
		ctx.fillStyle = bg;
		ctx.fillRect(0, 0, width, height);

		// Classic 1985/1987 4-pane rectangular Windows frame emblem
		const lx = 266;
		const ly = 114;
		const lw = 108;
		const lh = 84;
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(lx, ly, lw, lh);
		ctx.strokeStyle = '#111111';
		ctx.lineWidth = 3;
		ctx.strokeRect(lx, ly, lw, lh);

		// Inner 4 window panes
		ctx.fillStyle = '#7ad4e6';
		ctx.fillRect(lx + 8, ly + 8, 42, 30);
		ctx.fillRect(lx + 58, ly + 8, 42, 30);
		ctx.fillRect(lx + 8, ly + 46, 42, 30);
		ctx.fillRect(lx + 58, ly + 46, 42, 30);
		ctx.strokeStyle = '#111111';
		ctx.lineWidth = 2;
		ctx.strokeRect(lx + 8, ly + 8, 42, 30);
		ctx.strokeRect(lx + 58, ly + 8, 42, 30);
		ctx.strokeRect(lx + 8, ly + 46, 42, 30);
		ctx.strokeRect(lx + 58, ly + 46, 42, 30);

		ctx.textBaseline = 'top';
		ctx.fillStyle = '#e0f4fa';
		ctx.font = 'bold 20px "DejaVu Sans", Arial, sans-serif';
		const ms = 'Microsoft';
		ctx.fillText(ms, Math.round((width - ctx.measureText(ms).width) / 2), 224);

		ctx.fillStyle = '#ffffff';
		ctx.font = 'bold 46px "DejaVu Sans", Arial, sans-serif';
		const title = 'Windows';
		ctx.fillText(title, Math.round((width - ctx.measureText(title).width) / 2), 252);

		ctx.fillStyle = '#bfe8f2';
		ctx.font = '18px "DejaVu Sans", Arial, sans-serif';
		ctx.fillText(versionLabel, Math.round((width - ctx.measureText(versionLabel).width) / 2), 312);

		ctx.fillStyle = '#a4d4e0';
		ctx.font = '12px "DejaVu Sans Mono", "Courier New", monospace';
		ctx.fillText(copyright, Math.round((width - ctx.measureText(copyright).width) / 2), 426);
	};

	draw();

	const fit = (): void => {
		fitSplashCanvas(stage, canvas, width, height);
	};
	const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
	observer?.observe(stage);

	return {
		node: stage,
		startAnim(): void {
			draw();
			fit();
		},
		dispose(): void {
			observer?.disconnect();
		},
	};
}

// Real Windows 2000 ntoskrnl.exe BITMAP #1 (640x480) + animated shimmer & progress bar at (262, 438).
function buildWin2kContent(): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = 'vb-splash-stage vb-splash-win2k';

	const frame = document.createElement('div');
	frame.className = 'vb-splash-4x3-frame';

	const img = document.createElement('img');
	img.className = 'vb-splash-4x3-img';
	img.src = '/vibedos-boot/win2k-logo.png';
	img.alt = 'Microsoft Windows 2000 Professional';
	img.draggable = false;

	const ribbon = document.createElement('div');
	ribbon.className = 'vb-splash-win2k-ribbon';

	const progress = document.createElement('div');
	progress.className = 'vb-splash-win2k-progress';
	const fill = document.createElement('div');
	fill.className = 'vb-splash-win2k-progress-fill';
	progress.appendChild(fill);

	frame.append(img, ribbon, progress);
	stage.appendChild(frame);
	const fitter = attachResponsiveSplashFit(stage, frame, 640, 480);
	return {
		node: stage,
		startAnim: fitter.fit,
		dispose: fitter.dispose,
	};
}

// Real Windows 95 640x480 cloud splash + classic bottom palette-cycling blue wave bar.
function buildWin95Content(): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = 'vb-splash-stage vb-splash-win95';

	const frame = document.createElement('div');
	frame.className = 'vb-splash-4x3-frame';

	const img = document.createElement('img');
	img.className = 'vb-splash-4x3-img';
	img.src = '/vibedos-boot/win95-logo.png';
	img.alt = 'Microsoft Windows 95';
	img.draggable = false;

	const wave = document.createElement('div');
	wave.className = 'vb-splash-win9x-wave';

	frame.append(img, wave);
	stage.appendChild(frame);
	const fitter = attachResponsiveSplashFit(stage, frame, 640, 480);
	return {
		node: stage,
		startAnim: fitter.fit,
		dispose: fitter.dispose,
	};
}

// Real Windows 3.1 / 3.11 VGALOGO.RLE (355x425) centered on authentic 1992 Windows 3.1 teal backdrop.
function buildWin31Content(): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = 'vb-splash-stage vb-splash-win31';

	const img = document.createElement('img');
	img.className = 'vb-splash-win31-img';
	img.src = '/vibedos-boot/win31-logo.png';
	img.alt = 'Microsoft Windows 3.1';
	img.draggable = false;

	stage.appendChild(img);
	const fitter = attachResponsiveSplashFit(stage, img, 355, 425);
	return {
		node: stage,
		startAnim: fitter.fit,
		dispose: fitter.dispose,
	};
}

// Real Windows 3.0 VGALOGO.RLE (640x480) on authentic 1990 navy backdrop.
function buildWin30Content(): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = 'vb-splash-stage vb-splash-win30';

	const frame = document.createElement('div');
	frame.className = 'vb-splash-4x3-frame';

	const img = document.createElement('img');
	img.className = 'vb-splash-4x3-img';
	img.src = '/vibedos-boot/win30-logo.png';
	img.alt = 'Microsoft Windows 3.0';
	img.draggable = false;

	frame.appendChild(img);
	stage.appendChild(frame);
	const fitter = attachResponsiveSplashFit(stage, frame, 640, 480);
	return {
		node: stage,
		startAnim: fitter.fit,
		dispose: fitter.dispose,
	};
}

export function createWindowsBootSplash(kind: WindowsBootSplashKind): WindowsBootSplashController {
	const element = document.createElement('div');
	element.className = `vb-os-boot-splash vb-os-boot-splash-${kind}`;
	// Never intercept click/mouse events or override the guest Windows era cursor.
	element.style.pointerEvents = 'none';
	element.style.cursor = 'inherit';
	element.hidden = true;

	let built: SplashBuildResult;
	if (kind === 'win11') built = buildBootScreen(kind, WIN11_SCREEN);
	else if (kind === 'win10' || kind === 'win81') built = buildBootScreen(kind, WIN81_SCREEN);
	else if (kind === 'win7') built = buildBootScreen(kind, WIN7_SCREEN);
	else if (kind === 'winxp') built = buildBootScreen(kind, WINXP_SCREEN);
	else if (kind === 'win2k') built = buildWin2kContent();
	else if (kind === 'winnt4' || kind === 'winnt35' || kind === 'winnt31') built = buildWinNtContent(kind);
	else if (kind === 'winme') built = buildWinMeContent();
	else if (kind === 'win98') built = buildWin98Content();
	else if (kind === 'win95') built = buildWin95Content();
	else if (kind === 'win31') built = buildWin31Content();
	else if (kind === 'win30') built = buildWin30Content();
	else built = buildWin1x2xContent(kind);

	built.node.style.pointerEvents = 'none';
	built.node.style.cursor = 'inherit';

	const errorEl = document.createElement('div');
	errorEl.className = 'vb-os-boot-splash-error';
	errorEl.style.pointerEvents = 'none';
	errorEl.style.cursor = 'inherit';
	errorEl.hidden = true;

	element.append(built.node, errorEl);

	let visible = false;

	const hideNow = (): void => {
		built.stopAnim?.();
		visible = false;
		element.hidden = true;
	};

	return {
		kind,
		element,
		show(_statusText?: string): void {
			visible = true;
			errorEl.hidden = true;
			errorEl.textContent = '';
			element.hidden = false;
			built.startAnim?.();
		},
		setStatus(_statusText: string): void {
			// Keep splash 1:1 with real Windows (no CLI status text).
		},
		setError(errorText: string): void {
			errorEl.textContent = errorText;
			errorEl.hidden = !errorText;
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
