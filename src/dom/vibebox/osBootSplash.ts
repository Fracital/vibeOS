// Authentic 1:1 GPU-composited Windows boot splash overlays using REAL extracted
// Microsoft boot bitmaps, sprite sheets, and Segoe Boot spinner fonts
// (Win3.0, Win3.1/3.11, Win95/98/ME, Win2000, WinXP, Win7, Win8.1, Win10, Win11).
// Decoupled from VM worker CPU/disk load so animations play smoothly at 1:1 timing
// with zero blinking cursor or CLI loader flicker between power-on and desktop reveal.

export type WindowsBootSplashKind =
	| 'win30'
	| 'win31'
	| 'win95'
	| 'win98'
	| 'winme'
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
	if (hay.includes('winme') || hay.includes('windows me')) return 'winme';
	if (hay.includes('win98') || hay.includes('windows 98')) return 'win98';
	if (hay.includes('win95') || hay.includes('windows 95')) return 'win95';
	if (hay.includes('win31') || hay.includes('3.11') || hay.includes('windows 3.1')) return 'win31';
	if (hay.includes('win30') || hay.includes('windows 3.0')) return 'win30';
	return null;
}

export type BootFrameClass =
	| 'blank-or-cursor'
	| 'boot-splash'
	| 'bsod-or-error'
	| 'desktop-or-ui'
	| 'text-output';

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
	if (
		(nonBlackRatio >= 0.35 && edgeNonBlackRatio >= 0.20) ||
		(nonBlackRatio >= 0.30 && colorfulRatio >= 0.20)
	) {
		return 'desktop-or-ui';
	}

	return 'boot-splash';
}

// Inspects the live VM canvas to decide whether the guest has moved past BIOS/NTLDR/bootmgr
// text mode and black-screen boot splash frames into a visible graphical desktop or logon UI.
export function isCanvasShowingGraphicalDesktop(
	canvas: HTMLCanvasElement,
	isTextMode: boolean
): boolean {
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
}

// Real Microsoft segoe_slboot.ttf glyph frame animator:
// Win8.1/Win10 uses U+E052..U+E0CB (122 frames); Win11 uses U+E100..U+E176 (119 frames).
// Driven by requestAnimationFrame + performance.now() so wall-clock cadence never drifts
// or stalls under VM worker/IPC load, and only mutates textContent when the frame advances.
function buildRealGlyphSpinner(
	fontClass: string,
	startCode: number,
	frameCount: number,
	fps: number
): { el: HTMLDivElement; start: () => void; stop: () => void } {
	const el = document.createElement('div');
	el.className = `vb-splash-slboot-glyph ${fontClass}`;
	el.setAttribute('aria-hidden', 'true');
	el.textContent = String.fromCharCode(startCode);

	let rafId = 0;
	let startMs = 0;
	let lastFrame = -1;
	const frameMs = 1000 / fps;

	const tick = (now: number): void => {
		rafId = window.requestAnimationFrame(tick);
		const frame = Math.floor((now - startMs) / frameMs) % frameCount;
		if (frame !== lastFrame) {
			lastFrame = frame;
			el.textContent = String.fromCharCode(startCode + frame);
		}
	};

	return {
		el,
		start(): void {
			if (rafId) window.cancelAnimationFrame(rafId);
			startMs = performance.now();
			lastFrame = 0;
			el.textContent = String.fromCharCode(startCode);
			rafId = window.requestAnimationFrame(tick);
		},
		stop(): void {
			if (rafId) {
				window.cancelAnimationFrame(rafId);
				rafId = 0;
			}
		},
	};
}

function buildWin11Content(): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = 'vb-splash-stage vb-splash-win11';

	const logo = document.createElement('img');
	logo.className = 'vb-splash-real-logo vb-splash-win11-logo';
	logo.src = '/vibedos-boot/win11-logo.png';
	logo.alt = 'Windows 11';
	logo.draggable = false;

	const spinnerSlot = document.createElement('div');
	spinnerSlot.className = 'vb-splash-spinner-slot';
	const spinner = buildRealGlyphSpinner('vb-slboot-win11', 0xe100, 119, 30);
	spinnerSlot.appendChild(spinner.el);

	stage.append(logo, spinnerSlot);
	return { node: stage, startAnim: spinner.start, stopAnim: spinner.stop };
}

function buildWin10Or81Content(kind: 'win10' | 'win81'): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = `vb-splash-stage vb-splash-${kind}`;

	const logo = document.createElement('img');
	logo.className = 'vb-splash-real-logo vb-splash-metro-logo';
	logo.src = '/vibedos-boot/win81-logo.png';
	logo.alt = kind === 'win10' ? 'Windows 10' : 'Windows 8.1';
	logo.draggable = false;

	const spinnerSlot = document.createElement('div');
	spinnerSlot.className = 'vb-splash-spinner-slot';
	const spinner = buildRealGlyphSpinner('vb-slboot-win81', 0xe052, 122, 30);
	spinnerSlot.appendChild(spinner.el);

	stage.append(logo, spinnerSlot);
	return { node: stage, startAnim: spinner.start, stopAnim: spinner.stop };
}

// Real Windows 7 bootres.dll/activity.bmp (105 frames of 200x200 packed into 15x7 WebP).
// Plays intro frames 0..104 at 15fps, then loops frames 45..104 seamlessly just like winload.exe.
// Uses an <img> inside a clipped 200x200 viewport animated via GPU translate3d() on rAF
// instead of background-position repaints so the orb stays silky smooth during heavy VM boot.
function buildWin7Content(): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = 'vb-splash-stage vb-splash-win7';

	const sprite = document.createElement('div');
	sprite.className = 'vb-splash-win7-sprite';
	sprite.setAttribute('aria-hidden', 'true');

	const sheet = document.createElement('img');
	sheet.className = 'vb-splash-win7-sheet';
	sheet.src = '/vibedos-boot/win7-activity.webp';
	sheet.alt = '';
	sheet.draggable = false;
	sheet.decoding = 'async';
	sprite.appendChild(sheet);

	const label = document.createElement('div');
	label.className = 'vb-splash-win7-label';
	label.textContent = 'Starting Windows';

	const copy = document.createElement('div');
	copy.className = 'vb-splash-win7-copy';
	copy.textContent = '\u00a9 Microsoft Corporation';

	stage.append(sprite, label, copy);

	const TOTAL_FRAMES = 105;
	const LOOP_START = 45;
	const LOOP_LEN = TOTAL_FRAMES - LOOP_START;
	const COLS = 15;
	const FRAME_SIZE = 200;
	const FRAME_MS = 1000 / 15; // 66.67ms (exact Win7 15fps bootres rate)

	let rafId = 0;
	let startMs = 0;
	let lastFrame = -1;

	const tick = (now: number): void => {
		rafId = window.requestAnimationFrame(tick);
		const elapsedFrames = Math.floor((now - startMs) / FRAME_MS);
		const frame =
			elapsedFrames < TOTAL_FRAMES
				? elapsedFrames
				: LOOP_START + ((elapsedFrames - TOTAL_FRAMES) % LOOP_LEN);
		if (frame !== lastFrame) {
			lastFrame = frame;
			const col = frame % COLS;
			const row = Math.floor(frame / COLS);
			sheet.style.transform = `translate3d(${-col * FRAME_SIZE}px, ${-row * FRAME_SIZE}px, 0)`;
		}
	};

	return {
		node: stage,
		startAnim(): void {
			if (rafId) window.cancelAnimationFrame(rafId);
			startMs = performance.now();
			lastFrame = 0;
			sheet.style.transform = 'translate3d(0px, 0px, 0)';
			rafId = window.requestAnimationFrame(tick);
		},
		stopAnim(): void {
			if (rafId) {
				window.cancelAnimationFrame(rafId);
				rafId = 0;
			}
		},
	};
}

// Real Windows XP ntoskrnl.exe BITMAP #1 (640x480) + BITMAP #8 (22x9) at exact (258, 354)
// stepping 8px every 80ms for 18 ticks (1440ms cycle, exact InbvRotationThread RB_SQUARE_CELLS).
function buildWinXpContent(): SplashBuildResult {
	const stage = document.createElement('div');
	stage.className = 'vb-splash-stage vb-splash-winxp';

	const frame = document.createElement('div');
	frame.className = 'vb-splash-4x3-frame';

	const img = document.createElement('img');
	img.className = 'vb-splash-4x3-img';
	img.src = '/vibedos-boot/winxp-logo.png';
	img.alt = 'Microsoft Windows XP';
	img.draggable = false;

	const track = document.createElement('div');
	track.className = 'vb-splash-xp-real-track';

	const strip = document.createElement('img');
	strip.className = 'vb-splash-xp-real-strip';
	strip.src = '/vibedos-boot/winxp-bar-cell.png';
	strip.alt = '';
	strip.draggable = false;

	track.appendChild(strip);
	frame.append(img, track);
	stage.appendChild(frame);
	return { node: stage };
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
	img.alt = kind === 'win95' ? 'Microsoft Windows 95' : kind === 'win98' ? 'Microsoft Windows 98' : 'Microsoft Windows ME';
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
	if (kind === 'win11') built = buildWin11Content();
	else if (kind === 'win10' || kind === 'win81') built = buildWin10Or81Content(kind);
	else if (kind === 'win7') built = buildWin7Content();
	else if (kind === 'winxp') built = buildWinXpContent();
	else if (kind === 'win2k') built = buildWin2kContent();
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
			element.remove();
		},
	};
}
