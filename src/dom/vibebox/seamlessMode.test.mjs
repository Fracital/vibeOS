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
	HOST_EXEC_PREFIX,
	HOST_WINDOW_FLAG_FOCUSED,
	HOST_WINDOW_FLAG_LINUX_HOST,
	HOST_WINDOW_FLAG_MAXIMIZED,
	HOST_WINDOW_FLAG_MINIMIZED,
	HOST_WINDOW_FLAG_VISIBLE,
	SEAMLESS_SKIP_CONFIRM_KEY,
	SeamlessBootGuard,
	SeamlessCompositor,
	alignGuestDisplaySize,
	buildHostSeamlessPayload,
	clientPointToGuestPixel,
	computeFullBleedSeamlessGeometry,
	computeSeamlessDisplayGeometry,
	computeVirtualMonitorBounds,
	detectWallpaperColor,
	filterSeamlessGuestWindows,
	formatHostExecTarget,
	formatHostShortcutPayload,
	formatHostWindowPayload,
	getSeamlessTaskbarHeightPx,
	isGuestDesktopShellWindow,
	isGuestTaskbarWindow,
	isSeamlessConfirmSkipped,
	parseHostExecTarget,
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
	assert.deepEqual(alignGuestDisplaySize(1366, 743), { width: 1360, height: 742 });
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

	// Classic 28-30px taskbar eras (matches electronWindowsBridge.ts metrics)
	assert.equal(getSeamlessTaskbarHeightPx('win95', 'vibedos-win95 Windows 95'), 28);
	assert.equal(getSeamlessTaskbarHeightPx('win98', 'vibedos-win98 Windows 98'), 28);
	assert.equal(getSeamlessTaskbarHeightPx('win98', 'vibedos-winme Windows ME'), 28);
	assert.equal(getSeamlessTaskbarHeightPx('win2k', 'vibedos-winnt4 Windows NT 4.0'), 28);
	assert.equal(getSeamlessTaskbarHeightPx('win2k', 'vibedos-win2k Windows 2000'), 28);
	assert.equal(getSeamlessTaskbarHeightPx('win2k', 'vibedos-winxp Windows XP'), 28);
	assert.equal(getSeamlessTaskbarHeightPx('reactos', 'vibedos-reactos ReactOS'), 28);

	// Modern 40px+ taskbar eras (Win Vista 30px, Win 7 40px, Win 8.1/10, Win 11 48px)
	assert.equal(getSeamlessTaskbarHeightPx('winvista', 'vibedos-tinyvista Windows Vista'), 30);
	assert.equal(getSeamlessTaskbarHeightPx('win7', 'vibedos-tiny7 Windows 7'), 40);
	assert.equal(getSeamlessTaskbarHeightPx('win81', 'vibedos-tiny81 Windows 8.1'), 44);
	assert.equal(getSeamlessTaskbarHeightPx('win10', 'vibedos-tiny10 Windows 10'), 44);
	assert.equal(getSeamlessTaskbarHeightPx('win11', 'vibedos-tiny11 Windows 11'), 48);
});

function createTiny10DesktopFrame(width, height, withWindow = false) {
	// Tiny 10 has a pure black (#000000) desktop wallpaper with a dark taskbar,
	// a lit Start button at bottom-left, and a lit clock/tray at bottom-right.
	const fb = createFramebuffer(width, height, 0, 0, 0);
	const barH = 44;
	fillRect(fb, width, height, 0, height - barH, width, barH, 16, 16, 16);
	// Bottom-left Windows 10 Start icon (white)
	fillRect(fb, width, height, 12, height - barH + 12, 20, 20, 235, 235, 235);
	// Bottom-right system tray & clock (light gray)
	fillRect(fb, width, height, width - 96, height - barH + 14, 72, 16, 220, 220, 220);
	if (withWindow) {
		// Dark-mode Win10 app window (#1e1e1e) with white title text
		fillRect(fb, width, height, 120, 80, 320, 220, 30, 30, 30);
		fillRect(fb, width, height, 132, 90, 90, 12, 240, 240, 240);
	}
	return fb;
}

test('SeamlessBootGuard defers during boot, engages on stable desktop, and auto-suspends on reboot or BSOD', () => {
	const guard = new SeamlessBootGuard({ splashKind: 'win10', confirmFrames: 2, suspendFrames: 2 });

	// User toggles Seamless Mode while VM is still booting
	assert.equal(guard.requestEnable(), 'waiting-for-desktop');
	assert.equal(guard.isCompositingActive(), false);
	assert.equal(guard.getStatusHint(), 'Seamless mode waiting for desktop...');

	// Pure black BIOS/boot frame: stays waiting-for-desktop
	const blackBoot = createFramebuffer(800, 600, 0, 0, 0);
	let upd = guard.updateFrame({ width: 800, height: 600, rgba: blackBoot }, { isGraphical: false });
	assert.equal(upd.phase, 'waiting-for-desktop');
	assert.equal(upd.shouldComposite, false);

	// Centered Windows 10 boot logo on black screen: stays waiting-for-desktop
	const win10Splash = createFramebuffer(1024, 768, 0, 0, 0);
	fillRect(win10Splash, 1024, 768, 464, 240, 96, 96, 0, 164, 239);
	upd = guard.updateFrame(
		{ width: 1024, height: 768, rgba: win10Splash },
		{ isGraphical: true, bootSplashVisible: false }
	);
	assert.equal(upd.frameClass, 'boot-splash');
	assert.equal(upd.phase, 'waiting-for-desktop');
	assert.equal(upd.shouldComposite, false);

	// Even if desktop pixels appear while the HTML boot splash overlay is still visible, stay deferred
	const tiny10Desktop = createTiny10DesktopFrame(800, 600, true);
	upd = guard.updateFrame(
		{ width: 800, height: 600, rgba: tiny10Desktop },
		{ isGraphical: true, bootSplashVisible: true }
	);
	assert.equal(upd.phase, 'waiting-for-desktop');
	assert.equal(upd.shouldComposite, false);

	// Once boot splash hides, require confirmFrames (2) consecutive desktop-or-ui frames
	upd = guard.updateFrame(
		{ width: 800, height: 600, rgba: tiny10Desktop },
		{ isGraphical: true, bootSplashVisible: false }
	);
	assert.equal(upd.frameClass, 'desktop-or-ui');
	assert.equal(upd.phase, 'waiting-for-desktop');
	assert.equal(upd.shouldComposite, false);

	upd = guard.updateFrame(
		{ width: 800, height: 600, rgba: tiny10Desktop },
		{ isGraphical: true, bootSplashVisible: false }
	);
	assert.equal(upd.phase, 'active');
	assert.equal(upd.changed, true);
	assert.equal(upd.shouldComposite, true);
	assert.equal(upd.statusHint, null);

	// Guest reboots into text mode: suspends immediately so boot progress is visible
	upd = guard.updateFrame({ width: 720, height: 400, rgba: createFramebuffer(720, 400, 0, 0, 0) }, { isGraphical: false });
	assert.equal(upd.phase, 'suspended-reboot');
	assert.equal(upd.changed, true);
	assert.equal(upd.shouldComposite, false);
	assert.equal(upd.statusHint, 'Seamless mode paused during guest boot...');

	// Guest finishes reboot and returns to desktop: re-engages automatically after 2 stable frames
	guard.updateFrame({ width: 800, height: 600, rgba: tiny10Desktop }, { isGraphical: true });
	upd = guard.updateFrame({ width: 800, height: 600, rgba: tiny10Desktop }, { isGraphical: true });
	assert.equal(upd.phase, 'active');
	assert.equal(upd.shouldComposite, true);

	// Fatal BSOD suspends immediately in 1 frame
	const bsod = createFramebuffer(800, 600, 0, 120, 215);
	upd = guard.updateFrame(
		{ width: 800, height: 600, rgba: bsod },
		{ isGraphical: true, screenText: 'Your PC ran into a problem\nStop code: CRITICAL_PROCESS_DIED' }
	);
	assert.equal(upd.frameClass, 'bsod-or-error');
	assert.equal(upd.phase, 'suspended-reboot');
	assert.equal(upd.shouldComposite, false);

	// Disabling returns cleanly to inactive
	assert.equal(guard.requestDisable(), 'inactive');
	assert.equal(guard.isRequested(), false);
});

test('SeamlessCompositor visibility safety valve protects Tiny 10 black wallpaper and blank boot frames', () => {
	// 1. Blank black boot frame (no visible taskbar UI) must NEVER punch out to an invisible void
	const bootFb = createFramebuffer(640, 480, 0, 0, 0);
	const compositor = new SeamlessCompositor({ tolerance: 30, taskbarHeightPx: 44, mode: 'mask' });
	const bootRes = compositor.compositeFrame(bootFb, 640, 480);
	assert.equal(bootRes.safetyFallbackApplied, true);
	assert.equal(bootRes.transparentPixelCount, 0);
	assert.equal(bootRes.opaquePixelCount, 640 * 480);
	assert.equal(bootFb[3], 255);
	assert.equal(compositor.isOpaqueAt(100, 100), true);

	// 2. Tiny 10 black wallpaper with dark-mode app window (#1e1e1e) + live taskbar:
	// punches out #000000 wallpaper, preserves dark-mode window and bottom taskbar!
	const tiny10Fb = createTiny10DesktopFrame(800, 600, true);
	const tiny10Res = compositor.compositeFrame(tiny10Fb, 800, 600);
	assert.equal(tiny10Res.safetyFallbackApplied, false);
	assert.equal(tiny10Fb[(10 * 800 + 10) * 4 + 3], 0); // pure black wallpaper punched out
	assert.equal(compositor.isOpaqueAt(10, 10), false);
	assert.equal(tiny10Fb[(150 * 800 + 200) * 4 + 3], 255); // #1e1e1e dark-mode window stays opaque!
	assert.equal(compositor.isOpaqueAt(200, 150), true);
	assert.equal(tiny10Fb[(580 * 800 + 20) * 4 + 3], 255); // bottom taskbar stays opaque!
	assert.equal(compositor.isOpaqueAt(20, 580), true);

	// 3. Window-rect mode with 0 detected windows on Tiny 10 desktop preserves live taskbar instead of empty void
	const tiny10NoWin = createTiny10DesktopFrame(800, 600, false);
	const emptyRectsRes = compositor.processFrame(tiny10NoWin, 800, 600, []);
	assert.equal(emptyRectsRes.safetyFallbackApplied, true);
	assert.equal(emptyRectsRes.opaquePixelCount, 800 * 44);
	assert.equal(compositor.isOpaqueAt(20, 580), true);
	assert.equal(compositor.isOpaqueAt(20, 20), false);

	// 4. Window-rect mode with 0 detected windows on blank black frame falls back to raw opaque frame
	const blankForRects = createFramebuffer(640, 480, 0, 0, 0);
	const blankRectsRes = compositor.processFrame(blankForRects, 640, 480, []);
	assert.equal(blankRectsRes.safetyFallbackApplied, true);
	assert.equal(blankRectsRes.opaquePixelCount, 640 * 480);
	assert.equal(compositor.isOpaqueAt(100, 100), true);
});

test('SeamlessCompositor survives 0x0, NaN, and resolution-change transient frames without stalling', () => {
	const compositor = new SeamlessCompositor({ tolerance: 24, taskbarHeightPx: 36, mode: 'mask' });

	// Start with a valid 640x480 frame
	const fb1 = createFramebuffer(640, 480, 0, 128, 128);
	fillRect(fb1, 640, 480, 100, 80, 240, 160, 255, 255, 255);
	const res1 = compositor.processFrame(fb1, 640, 480);
	assert.equal(res1.width, 640);
	assert.equal(res1.height, 480);
	assert.equal(compositor.isOpaqueAt(150, 120), true);

	// Transient 0x0 and NaN frames during resolution change must not throw or leave stale hit-test state
	const resZero = compositor.processFrame(new Uint8ClampedArray(0), 0, 0);
	assert.equal(resZero.width, 0);
	assert.equal(resZero.height, 0);
	assert.equal(resZero.opaquePixelCount, 0);
	assert.equal(compositor.isOpaqueAt(150, 120), false);

	const resNaN = compositor.processFrame(new Uint8ClampedArray(0), Number.NaN, -10);
	assert.equal(resNaN.width, 0);
	assert.equal(resNaN.height, 0);

	// Recover cleanly at a new 1024x768 resolution
	const fb2 = createFramebuffer(1024, 768, 58, 110, 165);
	fillRect(fb2, 1024, 768, 200, 120, 400, 300, 240, 240, 240);
	const res2 = compositor.processFrame(fb2, 1024, 768);
	assert.equal(res2.width, 1024);
	assert.equal(res2.height, 768);
	assert.equal(res2.safetyFallbackApplied, false);
	assert.equal(compositor.isOpaqueAt(300, 200), true);
	assert.equal(compositor.isOpaqueAt(10, 10), false);
});

test('computeVirtualMonitorBounds and computeFullBleedSeamlessGeometry handle multi-monitor native resolution without chroma-key', () => {
	const dual = computeVirtualMonitorBounds([
		{ x: -1920, y: 0, width: 1920, height: 1080, name: 'HDMI-1' },
		{ x: 0, y: -120, width: 2560, height: 1440, primary: true, name: 'DP-1' },
		{ x: 0, y: 0, width: 0, height: 0 }, // invalid entry ignored
	]);
	assert.deepEqual(dual, {
		x: -1920,
		y: -120,
		width: 4480,
		height: 1440,
		alignedWidth: 4480,
		alignedHeight: 1440,
		monitorCount: 2,
		primaryIndex: 1,
	});

	const fallback = computeVirtualMonitorBounds([], 1774, 948);
	assert.equal(fallback.width, 1774);
	assert.equal(fallback.height, 948);
	assert.equal(fallback.alignedWidth, 1776);
	assert.equal(fallback.alignedHeight, 948);
	assert.equal(fallback.monitorCount, 1);

	const fullBleed = computeFullBleedSeamlessGeometry([
		{ x: 0, y: 0, width: 1774, height: 948, primary: true },
	]);
	assert.equal(fullBleed.scale, 1);
	assert.equal(fullBleed.chromaKeyEnabled, false);
	assert.equal(fullBleed.wallpaperPreserved, true);
	assert.equal(fullBleed.guestWidth, 1776);
	assert.equal(fullBleed.guestHeight, 948);
	assert.equal(fullBleed.offsetX, 0);
	assert.equal(fullBleed.offsetY, 0);
});

test('host window and shortcut payload helpers format cleanly and validate host-exec targets', () => {
	const win = formatHostWindowPayload({
		wid: 0x3200007,
		title: 'Firefox',
		x: 100,
		y: 80,
		w: 1200,
		h: 800,
		visible: true,
		maximized: true,
		focused: true,
	});
	assert.equal(win.hostWid, 0x3200007);
	assert.equal(win.title, 'Firefox');
	assert.ok((win.flags & HOST_WINDOW_FLAG_VISIBLE) !== 0);
	assert.ok((win.flags & HOST_WINDOW_FLAG_MAXIMIZED) !== 0);
	assert.ok((win.flags & HOST_WINDOW_FLAG_FOCUSED) !== 0);
	assert.ok((win.flags & HOST_WINDOW_FLAG_LINUX_HOST) !== 0);
	assert.equal(win.flags & HOST_WINDOW_FLAG_MINIMIZED, 0);

	const sc = formatHostShortcutPayload({
		id: 'xfce4-terminal',
		name: 'Terminal',
		exec: 'xfce4-terminal',
		icon: 'utilities-terminal',
	});
	assert.equal(formatHostExecTarget(sc.id), `${HOST_EXEC_PREFIX}xfce4-terminal`);
	assert.equal(parseHostExecTarget('host-exec:xfce4-terminal'), 'xfce4-terminal');
	assert.equal(parseHostExecTarget('xfce4-terminal'), null);
	assert.equal(parseHostExecTarget('host-exec:../etc/passwd'), null);
	assert.equal(parseHostExecTarget('host-exec:term;rm -rf /'), null);

	const payload = buildHostSeamlessPayload({
		seq: 7,
		enabled: true,
		monitors: [{ x: 0, y: 0, width: 1920, height: 1080, primary: true }],
		windows: [win],
		shortcuts: [sc],
	});
	assert.equal(payload.version, 1);
	assert.equal(payload.seq, 7);
	assert.equal(payload.enabled, true);
	assert.equal(payload.virtualBounds.width, 1920);
	assert.equal(payload.windows.length, 1);
	assert.equal(payload.shortcuts.length, 1);
});
