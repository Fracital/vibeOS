// Windows boot splash overlays shown over a vibeBox VM while it boots (Win3.0, Win3.1/3.11,
// Win95/98/ME, WinNT4, Win2000, WinXP, Win7, Win8.1, Win10, Win11), so the emulated boot's text
// mode loaders and slow stretches never show. The XP, 7, 8.1, 10 and 11 screens are
// drawn on a canvas at the guest's own boot resolution from bitmaps taken from the guest
// disks and match framebuffer captures of those guests pixel for pixel (see
// buildBootScreen). They run on the page clock, independent of VM worker load.

export type WindowsBootSplashKind =
	'win30' | 'win31' | 'win95' | 'win98' | 'winme' | 'winnt4' | 'win2k' | 'winxp' | 'win7' | 'win81' | 'win10' | 'win11';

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
	if (hay.includes('winme') || hay.includes('windows me')) return 'winme';
	if (hay.includes('win98') || hay.includes('windows 98')) return 'win98';
	if (hay.includes('win95') || hay.includes('windows 95')) return 'win95';
	if (hay.includes('win31') || hay.includes('3.11') || hay.includes('windows 3.1')) return 'win31';
	if (hay.includes('win30') || hay.includes('windows 3.0')) return 'win30';
	return null;
}

export type BootFrameClass = 'blank-or-cursor' | 'boot-splash' | 'bsod-or-error' | 'desktop-or-ui' | 'text-output';

// Classifies a raw RGBA guest framebuffer sample without touching the GPU worker canvas.
// Distinguishes idle blinking-cursor screens, Windows black-background boot splashes,
// BSOD / STOP code / Boot Manager error screens, text console output, and live desktop/logon UI.
export function classifyBootFrame(
	frame: { width: number; height: number; rgba: Uint8ClampedArray },
	isGraphical: boolean,
	kind?: WindowsBootSplashKind | null
): BootFrameClass {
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
				if (
					(rr <= 45 && gg <= 45 && bb >= 110) ||
					(rr <= 65 && gg >= 70 && gg <= 168 && bb >= 145 && bb >= gg + 25 && bb >= rr + 90)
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

	// Solid blue/cyan BSOD or red RSOD screen: reveal immediately so STOP codes are never hidden.
	if (bsodBlue / total >= 0.45 || rsodRed / total >= 0.45) {
		return 'bsod-or-error';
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

// ntoskrnl.exe BITMAP 1 on the 640x480 16-color mode, faded in over 19 palette steps of
// 80.1 ms (eight 10.01 ms clock ticks); BITMAP 1 carries an all-black palette and the
// kernel ends the fade at 15/16 of the target colors, which the captured strip holds.
// Two steps after the fade the rotation thread draws BITMAP 8 (three 6 px cells) in the
// box interior at (259, 354): one 80.1 ms step per position over 18 positions, the
// group sliding in from the left, 8 px per step, out to the right, then one empty step.
const WINXP_SCREEN: BootScreenSpec = {
	width: 640,
	height: 480,
	layers: [{ src: 'winxp-boot.png', x: 0, y: 0 }],
	fade: { src: 'winxp-fade.png', stepMs: 80.11 },
	sprite: {
		src: 'winxp-bar.png',
		x: 259,
		y: 354,
		w: 118,
		h: 9,
		cols: 18,
		startMs: 20 * 80.11,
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

	// fill the display area the way a monitor fills its screen with the boot mode: the window
	// is sized to the guest's desktop (800x600 for XP), and XP boots in 640x480, so an
	// integer-only upscale left a black border around the boot screen. Whole device pixels
	// only when the fit is within 1% of one, so a 2x fit stays exactly crisp.
	const fit = (): void => {
		const cw = stage.clientWidth;
		const ch = stage.clientHeight;
		if (cw <= 0 || ch <= 0) return;
		const dpr = window.devicePixelRatio || 1;
		const raw = Math.min(cw / spec.width, ch / spec.height) * dpr;
		const whole = Math.round(raw);
		const scale = (whole >= 1 && Math.abs(raw - whole) <= raw * 0.01 ? whole : raw) / dpr;
		canvas.style.width = `${spec.width * scale}px`;
		canvas.style.height = `${spec.height * scale}px`;
		canvas.classList.toggle('vb-splash-screen-down', raw < 1);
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
	};

	return {
		node: stage,
		startAnim(): void {
			stop();
			fit();
			const gen = generation;
			loadAssets()
				.then((loaded) => {
					if (gen === generation) run(loaded);
				})
				.catch(() => {
					// a missing asset leaves the screen black, as a guest that cannot read
					// bootres.dll shows it
				});
		},
		stopAnim: stop,
		dispose(): void {
			stop();
			observer?.disconnect();
		},
	};
}

// Real Windows NT 4.0 ntoskrnl.exe 640x480 VGA blue kernel boot screen (NT 4.0 has no boot bitmap).
function buildWinNt4Content(): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = 'vb-splash-stage vb-splash-winnt4';
	stage.style.background = '#0000aa';

	const width = 640;
	const height = 480;
	const canvas = document.createElement('canvas');
	canvas.className = 'vb-splash-screen';
	canvas.width = width;
	canvas.height = height;
	canvas.setAttribute('aria-hidden', 'true');
	stage.appendChild(canvas);

	const ctx = canvas.getContext('2d', { alpha: false });
	if (ctx) {
		ctx.fillStyle = '#0000aa';
		ctx.fillRect(0, 0, width, height);
		ctx.fillStyle = '#ffffff';
		ctx.font = '16px "DejaVu Sans Mono", "Liberation Mono", "Courier New", monospace';
		ctx.textBaseline = 'top';
		ctx.fillText('Microsoft (R) Windows NT (TM) Version 4.0 (Build 1381)', 16, 16);
		ctx.fillText('1 System Processor [256 MB Memory]', 16, 36);
	}

	const fit = (): void => {
		const cw = stage.clientWidth;
		const ch = stage.clientHeight;
		if (cw <= 0 || ch <= 0) return;
		const dpr = window.devicePixelRatio || 1;
		const raw = Math.min(cw / width, ch / height) * dpr;
		const whole = Math.round(raw);
		const scale = (whole >= 1 && Math.abs(raw - whole) <= raw * 0.01 ? whole : raw) / dpr;
		canvas.style.width = `${width * scale}px`;
		canvas.style.height = `${height * scale}px`;
		canvas.classList.toggle('vb-splash-screen-down', raw < 1);
	};
	const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
	observer?.observe(stage);

	return {
		node: stage,
		startAnim: fit,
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
	return { node: stage };
}

// Real Windows 95/98/ME 640x480 cloud splash + classic bottom palette-cycling blue wave bar.
function buildWin9xContent(kind: 'win95' | 'win98' | 'winme'): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = `vb-splash-stage vb-splash-${kind}`;

	const frame = document.createElement('div');
	frame.className = 'vb-splash-4x3-frame';

	const img = document.createElement('img');
	img.className = 'vb-splash-4x3-img';
	img.src = '/vibedos-boot/win95-logo.png';
	img.alt =
		kind === 'win95' ? 'Microsoft Windows 95' : kind === 'win98' ? 'Microsoft Windows 98' : 'Microsoft Windows ME';
	img.draggable = false;

	const wave = document.createElement('div');
	wave.className = 'vb-splash-win9x-wave';

	frame.append(img, wave);
	stage.appendChild(frame);
	return { node: stage };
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
	return { node: stage };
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
	return { node: stage };
}

export function createWindowsBootSplash(kind: WindowsBootSplashKind): WindowsBootSplashController {
	const element = document.createElement('div');
	element.className = `vb-os-boot-splash vb-os-boot-splash-${kind}`;
	element.hidden = true;

	let built: SplashBuildResult;
	if (kind === 'win11') built = buildBootScreen(kind, WIN11_SCREEN);
	else if (kind === 'win10' || kind === 'win81') built = buildBootScreen(kind, WIN81_SCREEN);
	else if (kind === 'win7') built = buildBootScreen(kind, WIN7_SCREEN);
	else if (kind === 'winxp') built = buildBootScreen(kind, WINXP_SCREEN);
	else if (kind === 'win2k') built = buildWin2kContent();
	else if (kind === 'winnt4') built = buildWinNt4Content();
	else if (kind === 'win95' || kind === 'win98' || kind === 'winme') built = buildWin9xContent(kind);
	else if (kind === 'win31') built = buildWin31Content();
	else built = buildWin30Content();

	const errorEl = document.createElement('div');
	errorEl.className = 'vb-os-boot-splash-error';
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
