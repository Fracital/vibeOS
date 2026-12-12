import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	SEAMLESS_SKIP_CONFIRM_KEY,
	SeamlessCompositor,
	alignGuestDisplaySize,
	clientPointToGuestPixel,
	computeSeamlessDisplayGeometry,
	detectWallpaperColor,
	filterSeamlessGuestWindows,
	getSeamlessTaskbarHeightPx,
	isGuestDesktopShellWindow,
	isGuestTaskbarWindow,
	isSeamlessConfirmSkipped,
	setSeamlessConfirmSkipped,
} = await import('./seamlessMode.ts');

function createFramebuffer(width, height, r, g, b, a = 255) {
	const buf = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		const off = i * 4;
		buf[off] = r;
		buf[off + 1] = g;
		buf[off + 2] = b;
		buf[off + 3] = a;
	}
	return buf;
}

function fillRect(buf, width, height, x0, y0, w, h, r, g, b, a = 255) {
	const x1 = Math.min(width, x0 + w);
	const y1 = Math.min(height, y0 + h);
	for (let y = Math.max(0, y0); y < y1; y++) {
		for (let x = Math.max(0, x0); x < x1; x++) {
			const off = (y * width + x) * 4;
			buf[off] = r;
			buf[off + 1] = g;
			buf[off + 2] = b;
			buf[off + 3] = a;
		}
	}
}

test('detectWallpaperColor finds dominant desktop wallpaper color while ignoring taskbar and windows', () => {
	const width = 160;
	const height = 120;
	// Classic Windows 95/98 teal wallpaper (#008080)
	const fb = createFramebuffer(width, height, 0, 128, 128);
	// Draw a centered guest window (white client + blue titlebar)
	fillRect(fb, width, height, 40, 20, 70, 50, 255, 255, 255);
	fillRect(fb, width, height, 40, 20, 70, 10, 0, 0, 128);
	// Draw classic grey taskbar at the bottom 24px
	fillRect(fb, width, height, 0, height - 24, width, 24, 192, 192, 192);

	const sample = detectWallpaperColor(fb, width, height, 24);
	assert.equal(sample.r, 0);
	assert.equal(sample.g, 128);
	assert.equal(sample.b, 128);
	assert.ok(sample.confidence > 0.5, `expected high confidence, got ${sample.confidence}`);
	assert.ok(sample.sampleCount > 0);
});

test('SeamlessCompositor punches out wallpaper, preserves guest windows and bottom taskbar strip', () => {
	const width = 160;
	const height = 120;
	const taskbarHeightPx = 30;
	// Windows XP blue desktop (#3a6ea5)
	const fb = createFramebuffer(width, height, 58, 110, 165);
	// Draw an opaque guest window with a border and an interior that even contains a teal/blue patch
	fillRect(fb, width, height, 30, 18, 64, 48, 240, 240, 240);
	fillRect(fb, width, height, 30, 18, 64, 12, 10, 36, 106);
	// Put a patch of exact wallpaper color INSIDE the closed guest window to verify flood-fill protects it
	fillRect(fb, width, height, 45, 36, 20, 16, 58, 110, 165);
	// Draw a taskbar strip at bottom that happens to have wallpaper-like blue pixels (e.g. Luna XP blue taskbar)
	fillRect(fb, width, height, 0, height - taskbarHeightPx, width, taskbarHeightPx, 58, 110, 165);
	// Green Start button on the taskbar
	fillRect(fb, width, height, 0, height - taskbarHeightPx, 32, taskbarHeightPx, 60, 155, 60);

	const compositor = new SeamlessCompositor({
		tolerance: 24,
		taskbarHeightPx,
		mode: 'mask',
		useFloodFill: true,
	});

	const res = compositor.processFrame(fb, width, height);
	assert.equal(res.width, width);
	assert.equal(res.height, height);
	assert.equal(res.taskbarTopY, height - taskbarHeightPx);
	assert.ok(res.transparentPixelCount > 0);
	assert.ok(res.opaquePixelCount > 0);

	// Punched-out wallpaper corners and margins must have alpha === 0 and click-through
	assert.equal(fb[(2 * width + 2) * 4 + 3], 0);
	assert.equal(compositor.isOpaqueAt(2, 2), false);
	assert.equal(compositor.isOpaqueAt(150, 10), false);
	assert.equal(compositor.isOpaqueAt(10, 80), false);

	// Guest window titlebar, body, and enclosed interior patch must stay opaque (alpha === 255)
	assert.equal(fb[(22 * width + 50) * 4 + 3], 255);
	assert.equal(compositor.isOpaqueAt(50, 22), true);
	assert.equal(compositor.isOpaqueAt(50, 42), true); // Enclosed wallpaper-colored patch stays opaque!

	// Bottom taskbar strip MUST NEVER be punched out, even where its color matches the wallpaper
	assert.equal(fb[((height - 10) * width + 100) * 4 + 3], 255);
	assert.equal(compositor.isOpaqueAt(100, height - 10), true);
	assert.equal(compositor.isOpaqueAt(10, height - 10), true);
});

test('SeamlessCompositor supports Full Overlay mode and client-point hit-testing', () => {
	const width = 100;
	const height = 80;
	const fb = createFramebuffer(width, height, 20, 90, 140);
	fillRect(fb, width, height, 25, 20, 40, 30, 250, 250, 250);

	const compositor = new SeamlessCompositor({
		tolerance: 20,
		taskbarHeightPx: 20,
		mode: 'mask',
	});

	compositor.processFrame(fb, width, height);
	const rect = { left: 100, top: 50, width: 200, height: 160 };

	// Top-left corner in host coords -> guest (5, 5) -> transparent background -> click-through
	assert.equal(compositor.isOpaqueAtClientPoint(110, 60, rect), false);
	// Center of guest window in host coords -> guest (45, 35) -> opaque -> capture input
	assert.equal(compositor.isOpaqueAtClientPoint(190, 120, rect), true);
	// Bottom taskbar in host coords -> guest (50, 70) -> opaque -> capture input
	assert.equal(compositor.isOpaqueAtClientPoint(200, 190, rect), true);
	// Outside rect -> false
	assert.equal(compositor.isOpaqueAtClientPoint(50, 50, rect), false);

	// Switch to Full Overlay mode: every in-bounds pixel becomes opaque
	compositor.setMode('full');
	const fullRes = compositor.processFrame(fb, width, height);
	assert.equal(fullRes.transparentPixelCount, 0);
	assert.equal(fullRes.opaquePixelCount, width * height);
	assert.equal(compositor.isOpaqueAt(5, 5), true);
	assert.equal(compositor.isOpaqueAtClientPoint(110, 60, rect), true);
});

test('vibebox.seamless.skipConfirm storage helpers persist and clear cleanly', () => {
	const mem = new Map();
	const fakeStorage = {
		getItem: (k) => (mem.has(k) ? mem.get(k) : null),
		setItem: (k, v) => mem.set(k, String(v)),
		removeItem: (k) => mem.delete(k),
	};

	assert.equal(SEAMLESS_SKIP_CONFIRM_KEY, 'vibebox.seamless.skipConfirm');
	assert.equal(isSeamlessConfirmSkipped(fakeStorage), false);

	setSeamlessConfirmSkipped(true, fakeStorage);
	assert.equal(isSeamlessConfirmSkipped(fakeStorage), true);
	assert.equal(mem.get(SEAMLESS_SKIP_CONFIRM_KEY), '1');

	setSeamlessConfirmSkipped(false, fakeStorage);
	assert.equal(isSeamlessConfirmSkipped(fakeStorage), false);
});

test('SeamlessCompositor preserves Windows Start Menu popup above bottom-left Start button', () => {
	const width = 200;
	const height = 150;
	const taskbarHeightPx = 28;
	// Classic Windows 98 teal wallpaper (#008080)
	const fb = createFramebuffer(width, height, 0, 128, 128);
	// Classic grey taskbar along the bottom
	fillRect(fb, width, height, 0, height - taskbarHeightPx, width, taskbarHeightPx, 192, 192, 192);
	// Start button at bottom-left
	fillRect(fb, width, height, 2, height - taskbarHeightPx + 3, 46, taskbarHeightPx - 6, 192, 192, 192);
	// Open Start Menu popup anchored at x=0 directly above the taskbar (classic grey + dark blue sidebar)
	const startMenuW = 84;
	const startMenuH = 92;
	const startMenuTop = height - taskbarHeightPx - startMenuH;
	fillRect(fb, width, height, 0, startMenuTop, startMenuW, startMenuH, 192, 192, 192);
	fillRect(fb, width, height, 2, startMenuTop + 2, 14, startMenuH - 4, 0, 0, 128);

	const compositor = new SeamlessCompositor({
		tolerance: 30,
		taskbarHeightPx,
		mode: 'mask',
		useFloodFill: true,
	});

	compositor.processFrame(fb, width, height);

	// Desktop wallpaper right of and above the Start Menu is punched out and click-through
	assert.equal(fb[(10 * width + 10) * 4 + 3], 0);
	assert.equal(compositor.isOpaqueAt(10, 10), false);
	assert.equal(fb[((startMenuTop + 20) * width + 140) * 4 + 3], 0);
	assert.equal(compositor.isOpaqueAt(140, startMenuTop + 20), false);

	// Start button on taskbar is 100% opaque and clickable
	assert.equal(fb[((height - 10) * width + 18) * 4 + 3], 255);
	assert.equal(compositor.isOpaqueAt(18, height - 10), true);

	// Open Start Menu popup (both sidebar and menu item rows) is 100% opaque and clickable
	assert.equal(fb[((startMenuTop + 16) * width + 6) * 4 + 3], 255);
	assert.equal(compositor.isOpaqueAt(6, startMenuTop + 16), true);
	assert.equal(fb[((startMenuTop + 40) * width + 48) * 4 + 3], 255);
	assert.equal(compositor.isOpaqueAt(48, startMenuTop + 40), true);

	const rect = { left: 0, top: 26, width: 400, height: 300 };
	assert.equal(compositor.isOpaqueAtClientPoint(96, 26 + (startMenuTop + 40) * 2, rect), true);
	assert.equal(compositor.isOpaqueAtClientPoint(280, 26 + (startMenuTop + 20) * 2, rect), false);
});

test('alignGuestDisplaySize clamps, aligns width to 8px and height to 2px, and rejects invalid sizes', () => {
	assert.equal(alignGuestDisplaySize(0, 480), null);
	assert.equal(alignGuestDisplaySize(640, -10), null);
	assert.equal(alignGuestDisplaySize(Number.NaN, 600), null);
	assert.equal(alignGuestDisplaySize(Number.POSITIVE_INFINITY, 600), null);

	assert.deepEqual(alignGuestDisplaySize(100, 100), { width: 320, height: 200 });
	assert.deepEqual(alignGuestDisplaySize(1366, 743), { width: 1368, height: 744 });
	assert.deepEqual(alignGuestDisplaySize(1920, 1054), { width: 1920, height: 1054 });
	assert.deepEqual(alignGuestDisplaySize(4096, 2160), { width: 2560, height: 1600 });
});

test('computeSeamlessDisplayGeometry keeps 1:1 native pixels and never upscales smaller guests', () => {
	// Dynamically resized guest matching host desktop (within 8px/16px alignment tolerance)
	const dyn = computeSeamlessDisplayGeometry(1920, 1054, 1920, 1048);
	assert.equal(dyn.mode, 'dynamic-1to1');
	assert.equal(dyn.isDynamicMatch, true);
	assert.equal(dyn.letterboxed, false);
	assert.equal(dyn.scale, 1);
	assert.deepEqual(dyn.renderedRect, { left: 0, top: 0, width: 1920, height: 1048 });

	// Fixed-resolution 4:3 guest (640x480, e.g. Windows 3.1 / 95 / NT VGA) inside 1920x1054 widescreen host
	// MUST stay 1:1 native pixels (640x480), NEVER upscaled/stretched to 1405x1054!
	const fixed = computeSeamlessDisplayGeometry(1920, 1054, 640, 480);
	assert.equal(fixed.mode, 'fixed-centered');
	assert.equal(fixed.isDynamicMatch, false);
	assert.equal(fixed.letterboxed, true);
	assert.equal(fixed.scale, 1);
	assert.equal(fixed.renderedRect.width, 640);
	assert.equal(fixed.renderedRect.height, 480);
	assert.equal(fixed.renderedRect.left, Math.floor((1920 - 640) / 2));
	assert.equal(fixed.renderedRect.top, Math.floor((1054 - 480) / 2));

	// Fixed-resolution landscape guest (800x600) inside smaller/narrow viewport (600x900)
	// Downscales uniformly preserving aspect ratio.
	const tall = computeSeamlessDisplayGeometry(600, 900, 800, 600);
	assert.equal(tall.mode, 'fixed-centered');
	assert.equal(tall.isDynamicMatch, false);
	assert.equal(tall.letterboxed, true);
	assert.equal(tall.scale, 0.75);
	assert.equal(tall.renderedRect.width, 600);
	assert.equal(tall.renderedRect.height, 450);
	assert.equal(tall.renderedRect.left, 0);
	assert.equal(tall.renderedRect.top, 225);
});

test('filterSeamlessGuestWindows excludes desktop shell and icon hosts while keeping real windows and Win3.1 Progman', () => {
	const mk = (overrides) => ({
		hwnd: 1,
		parent: 0,
		owner: 0,
		x: 0,
		y: 0,
		width: 100,
		height: 100,
		clientX: 0,
		clientY: 0,
		clientWidth: 100,
		clientHeight: 100,
		zOrder: 0,
		depth: 0,
		visible: true,
		minimized: false,
		maximized: false,
		popup: false,
		child: false,
		active: false,
		style: 0,
		exStyle: 0,
		title: '',
		className: '',
		...overrides,
	});

	// Windows NT 4.0 desktop: numeric atom classes, Program Manager covers 800x600, taskbar at bottom,
	// plus two real dialogs ("Insert Disk" and "New Hardware Found").
	const nt4Windows = [
		mk({ hwnd: 0x101, x: 200, y: 240, width: 400, height: 150, zOrder: 0, title: 'Insert Disk', className: '#32770', active: true }),
		mk({ hwnd: 0x102, x: 240, y: 180, width: 320, height: 180, zOrder: 1, title: 'New Hardware Found', className: '#32770' }),
		mk({ hwnd: 0x103, x: -2, y: 572, width: 804, height: 30, zOrder: 2, title: '', className: '#49155' }),
		mk({ hwnd: 0x104, x: 0, y: 0, width: 800, height: 600, zOrder: 3, title: 'Program Manager', className: '#49152' }),
		mk({ hwnd: 0x105, x: 0, y: 0, width: 800, height: 572, zOrder: 4, title: '', className: 'SHELLDLL_DefView' }),
		mk({ hwnd: 0x106, x: 0, y: 0, width: 800, height: 572, zOrder: 5, title: 'FolderView', className: 'SysListView32' }),
		mk({ hwnd: 0x107, x: 0, y: 0, width: 800, height: 600, zOrder: 6, title: '', className: 'WorkerW' }),
		mk({ hwnd: 0x108, x: 50, y: 50, width: 200, height: 200, zOrder: 7, title: 'Minimized App', minimized: true }),
	];

	assert.equal(isGuestDesktopShellWindow(nt4Windows[3], 800, 600), true);
	assert.equal(isGuestTaskbarWindow(nt4Windows[2], 800, 600), true);

	const rects = filterSeamlessGuestWindows(nt4Windows, 800, 600);
	assert.deepEqual(
		rects.map((r) => r.hwnd),
		[0x101, 0x102, 0x103]
	);
	// Taskbar rect is clipped to [0..800, 0..600]
	assert.deepEqual([rects[2].x, rects[2].y, rects[2].width, rects[2].height, rects[2].isTaskbar], [0, 572, 800, 28, true]);

	// Optionally exclude taskbar
	const noTaskbar = filterSeamlessGuestWindows(nt4Windows, 800, 600, { includeTaskbar: false });
	assert.deepEqual(
		noTaskbar.map((r) => r.hwnd),
		[0x101, 0x102]
	);

	// Windows 3.1 Program Manager is a non-fullscreen app window and must NOT be excluded
	const win31Progman = mk({ hwnd: 0x201, x: 68, y: 48, width: 512, height: 336, title: 'Program Manager', className: 'Progman' });
	assert.equal(isGuestDesktopShellWindow(win31Progman, 1024, 768), false);
	const win31Rects = filterSeamlessGuestWindows([win31Progman], 1024, 768);
	assert.equal(win31Rects.length, 1);
	assert.equal(win31Rects[0].hwnd, 0x201);
});

test('SeamlessCompositor window-rect mode excludes guest desktop icons and wallpaper graphics and maps 1:1 clicks', () => {
	const width = 200;
	const height = 150;
	// Guest teal desktop with a non-teal desktop icon at (10, 10) and a wallpaper logo at (70, 50)
	const fb = createFramebuffer(width, height, 0, 128, 128);
	fillRect(fb, width, height, 10, 10, 24, 24, 255, 220, 0); // "My Computer" icon
	fillRect(fb, width, height, 70, 50, 60, 40, 240, 240, 255); // Centered NT wallpaper logo
	// Actual guest app dialog at (90, 30, 80, 50) + taskbar at bottom (0, 130, 200, 20)
	fillRect(fb, width, height, 90, 30, 80, 50, 192, 192, 192);
	fillRect(fb, width, height, 0, 130, 200, 20, 192, 192, 192);

	const rects = [
		{ hwnd: 1, x: 90, y: 30, width: 80, height: 50, zOrder: 0, title: 'Insert Disk', className: '#32770', active: true, isTaskbar: false },
		{ hwnd: 2, x: 0, y: 130, width: 200, height: 20, zOrder: 1, title: '', className: 'Shell_TrayWnd', active: false, isTaskbar: true },
	];

	const compositor = new SeamlessCompositor({ tolerance: 30, taskbarHeightPx: 20, mode: 'mask' });
	const res = compositor.processFrame(fb, width, height, rects);
	assert.equal(res.usedWindowRects, true);
	assert.equal(res.windowRectCount, 2);
	assert.equal(compositor.isUsingWindowRects(), true);

	// Desktop icon ("My Computer") and centered wallpaper logo outside window rects MUST be transparent & click-through!
	assert.equal(fb[(15 * width + 15) * 4 + 3], 0);
	assert.equal(compositor.isOpaqueAt(15, 15), false);
	assert.equal(fb[(60 * width + 75) * 4 + 3], 0);
	assert.equal(compositor.isOpaqueAt(75, 60), false);

	// Guest dialog and taskbar MUST be opaque and clickable
	assert.equal(fb[(40 * width + 100) * 4 + 3], 255);
	assert.equal(compositor.isOpaqueAt(100, 40), true);
	assert.equal(fb[(140 * width + 20) * 4 + 3], 255);
	assert.equal(compositor.isOpaqueAt(20, 140), true);

	// Exact 1:1 host-to-guest coordinate mapping (centered at left=560, top=227)
	const rect = { left: 560, top: 227, width: 200, height: 150 };
	assert.deepEqual(clientPointToGuestPixel(560 + 100, 227 + 40, rect, width, height), { x: 100, y: 40 });
	assert.equal(clientPointToGuestPixel(559, 227 + 40, rect, width, height), null);
	assert.equal(compositor.isOpaqueAtClientPoint(560 + 15, 227 + 15, rect), false);
	assert.equal(compositor.isOpaqueAtClientPoint(560 + 100, 227 + 40, rect), true);
	assert.equal(compositor.isOpaqueAtClientPoint(560 + 20, 227 + 140, rect), true);
});

test('SeamlessCompositor.getDisplayGeometry reports live guest vs host geometry after processFrame', () => {
	const compositor = new SeamlessCompositor({ tolerance: 24, taskbarHeightPx: 28 });
	const fb = createFramebuffer(800, 600, 0, 128, 128);
	compositor.processFrame(fb, 800, 600);

	const fixedGeom = compositor.getDisplayGeometry(1920, 1054);
	assert.equal(fixedGeom.guestWidth, 800);
	assert.equal(fixedGeom.guestHeight, 600);
	assert.equal(fixedGeom.hostWidth, 1920);
	assert.equal(fixedGeom.hostHeight, 1054);
	assert.equal(fixedGeom.mode, 'fixed-centered');
	assert.equal(fixedGeom.letterboxed, true);

	const exactGeom = compositor.getDisplayGeometry(800, 600);
	assert.equal(exactGeom.mode, 'dynamic-1to1');
	assert.equal(exactGeom.isDynamicMatch, true);
	assert.equal(exactGeom.letterboxed, false);
});

test('getSeamlessTaskbarHeightPx returns era-accurate taskbar heights across Windows and ReactOS', () => {
	// Pre-taskbar shells
	assert.equal(getSeamlessTaskbarHeightPx('win31', 'vibedos-win101 Windows 1.01'), 0);
	assert.equal(getSeamlessTaskbarHeightPx('win31', 'vibedos-win31 Windows 3.1'), 0);
	assert.equal(getSeamlessTaskbarHeightPx('win2k', 'vibedos-winnt31 Windows NT 3.1'), 0);
	assert.equal(getSeamlessTaskbarHeightPx('win2k', 'vibedos-winnt35 Windows NT 3.51'), 0);

	// Classic 28-30px taskbar eras
	assert.equal(getSeamlessTaskbarHeightPx('win95', 'vibedos-win95 Windows 95'), 36);
	assert.equal(getSeamlessTaskbarHeightPx('win98', 'vibedos-win98 Windows 98'), 36);
	assert.equal(getSeamlessTaskbarHeightPx('win98', 'vibedos-winme Windows ME'), 36);
	assert.equal(getSeamlessTaskbarHeightPx('win2k', 'vibedos-winnt4 Windows NT 4.0'), 36);
	assert.equal(getSeamlessTaskbarHeightPx('win2k', 'vibedos-win2k Windows 2000'), 36);
	assert.equal(getSeamlessTaskbarHeightPx('win2k', 'vibedos-winxp Windows XP'), 36);
	assert.equal(getSeamlessTaskbarHeightPx('reactos', 'vibedos-reactos ReactOS'), 36);

	// Modern 40px+ taskbar eras (Win 7 Aero orb, Win 8.1/10, Win 11 48px)
	assert.equal(getSeamlessTaskbarHeightPx('win7', 'vibedos-tiny7 Windows 7'), 44);
	assert.equal(getSeamlessTaskbarHeightPx('win81', 'vibedos-tiny81 Windows 8.1'), 44);
	assert.equal(getSeamlessTaskbarHeightPx('win10', 'vibedos-tiny10 Windows 10'), 44);
	assert.equal(getSeamlessTaskbarHeightPx('win11', 'vibedos-tiny11 Windows 11'), 52);
});
