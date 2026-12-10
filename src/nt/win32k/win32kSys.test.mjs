import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	Win32kKernel,
	WIN32K_SSDT_NT50,
	WIN32K_SSDT_NT51,
	WIN32K_SSDT_NT61,
	Win32Msg,
	Win32PeekFlags,
	Win32RgnMode,
	Win32RgnType,
	Win32Rop,
	Win32ShowCmd,
	Win32Spi,
	Win32SwpFlags,
	createGuestMemory,
	getShadowSyscallId,
	getShadowSyscallName,
} = await import('./win32kSys.ts');

test('Shadow SSDT tables for NT 5.0, NT 5.1, and NT 6.1 have complete, unique 0x1000+ entries', () => {
	const tables = [
		['nt50', WIN32K_SSDT_NT50],
		['nt51', WIN32K_SSDT_NT51],
		['nt61', WIN32K_SSDT_NT61],
	];

	const expectedNames = Object.values(WIN32K_SSDT_NT51).sort();
	assert.equal(expectedNames.length, 38);

	for (const [ver, table] of tables) {
		const ids = Object.keys(table).map(Number);
		const names = Object.values(table).sort();
		assert.deepEqual(names, expectedNames, `${ver} should cover the exact same syscall set`);
		for (const id of ids) {
			assert.ok(id >= 0x1000, `${ver} syscall 0x${id.toString(16)} must be >= 0x1000`);
			const name = getShadowSyscallName(ver, id);
			assert.equal(name, table[id]);
			assert.equal(getShadowSyscallId(ver, name), id);
		}
	}

	// Verify OS versions use distinct IDs for shifted entries.
	assert.notEqual(
		getShadowSyscallId('nt50', 'NtUserCreateWindowEx'),
		getShadowSyscallId('nt51', 'NtUserCreateWindowEx'),
	);
	assert.notEqual(
		getShadowSyscallId('nt51', 'NtUserCreateWindowEx'),
		getShadowSyscallId('nt61', 'NtUserCreateWindowEx'),
	);
});

test('dispatchShadowSyscall ignores non-shadow syscalls (< 0x1000) and unknown IDs', () => {
	const k = new Win32kKernel();
	const low = k.dispatchShadowSyscall('nt51', 0x0042, []);
	assert.equal(low.handled, false);
	assert.equal(low.syscallName, null);

	const unknown = k.dispatchShadowSyscall('nt51', 0x1fff, []);
	assert.equal(unknown.handled, false);
	assert.equal(unknown.syscallName, null);
});

test('1:1 kernel cursor, hover/leave, capture, and async key state', () => {
	const k = new Win32kKernel({ screenWidth: 800, screenHeight: 600 });
	const hwndA = k.NtUserCreateWindowEx({
		className: 'AppA',
		title: 'Window A',
		style: 0x10000000,
		x: 10,
		y: 10,
		width: 100,
		height: 100,
	});
	const hwndB = k.NtUserCreateWindowEx({
		className: 'AppB',
		title: 'Window B',
		style: 0x10000000,
		x: 200,
		y: 10,
		width: 100,
		height: 100,
	});

	// Drain initial WM_CREATE messages.
	while (k.NtUserPeekMessage(0, 0, 0, Win32PeekFlags.PM_REMOVE)?.message === Win32Msg.WM_CREATE) {
		// drain
	}

	// Move pointer into Window A.
	const hitA = k.updateHostPointer(50, 50, 1);
	assert.equal(hitA, hwndA);
	assert.deepEqual(k.gptCursorAsync, { x: 50, y: 50 });
	assert.deepEqual(k.NtUserGetCursorPos(), { x: 50, y: 50 });
	assert.equal(k.hwndMouseHover, hwndA);

	const msgsA = [];
	for (let m = k.NtUserPeekMessage(hwndA, 0, 0, Win32PeekFlags.PM_REMOVE); m && m.message !== Win32Msg.WM_PAINT; m = k.NtUserPeekMessage(hwndA, 0, 0, Win32PeekFlags.PM_REMOVE)) {
		msgsA.push(m.message);
	}
	assert.deepEqual(msgsA, [Win32Msg.WM_MOUSEHOVER, Win32Msg.WM_NCHITTEST, Win32Msg.WM_MOUSEMOVE]);

	// Capture pointer on Window A, then move over Window B's coordinates: still routes to A.
	assert.equal(k.NtUserSetCapture(hwndA), 0);
	assert.equal(k.updateHostPointer(250, 50, 1), hwndA);
	assert.equal(k.NtUserReleaseCapture(), true);

	// Now move to Window B: emits WM_MOUSELEAVE on A and WM_MOUSEHOVER on B.
	assert.equal(k.updateHostPointer(250, 50, 0), hwndB);
	assert.equal(k.hwndMouseHover, hwndB);
	const leaveMsg = k.NtUserPeekMessage(hwndA, Win32Msg.WM_MOUSELEAVE, Win32Msg.WM_MOUSELEAVE, Win32PeekFlags.PM_REMOVE);
	assert.ok(leaveMsg);
	assert.equal(leaveMsg.message, Win32Msg.WM_MOUSELEAVE);

	// Async key state sets 0x8001 on press and clears transient 0x0001 on subsequent read.
	k.setHostKeyState(0x41, true);
	assert.equal(k.NtUserGetAsyncKeyState(0x41), 0x8001);
	assert.equal(k.NtUserGetAsyncKeyState(0x41), 0x8000);
	k.setHostKeyState(0x41, false);
	assert.equal(k.NtUserGetAsyncKeyState(0x41), 0x0000);
});

test('NtUser* and NtGdi* full pipeline via Shadow SSDT dispatch across NT 5.0, NT 5.1, NT 6.1', () => {
	const flushed = [];
	const k = new Win32kKernel({
		screenWidth: 640,
		screenHeight: 480,
		onFlush: (_surface, hwnd) => flushed.push(hwnd),
	});
	const buf = new Uint8Array(4096);
	const mem = createGuestMemory(buf);

	// Write UTF-16 class name and window title into guest memory.
	mem.writeUtf16(0x100, 'VibeWindowClass');
	mem.writeUtf16(0x200, 'Hello Native Win32k');

	// NT 5.0: RegisterClassExWOW
	const regRes = k.dispatchShadowSyscall(
		'nt50',
		getShadowSyscallId('nt50', 'NtUserRegisterClassExWOW'),
		[0, 0x100],
		mem,
	);
	assert.equal(regRes.handled, true);
	assert.ok(regRes.status >= 0xc000);

	// NT 5.1: CreateWindowEx
	const createRes = k.dispatchShadowSyscall(
		'nt51',
		getShadowSyscallId('nt51', 'NtUserCreateWindowEx'),
		[0, regRes.status, 0x200, 0x10000000, 20, 30, 120, 80, 0],
		mem,
	);
	assert.equal(createRes.handled, true);
	const hwnd = createRes.status;
	assert.ok(hwnd > 0);
	assert.equal(k.getWindow(hwnd).title, 'Hello Native Win32k');

	// NT 6.1: GetForegroundWindow, MoveWindow, SetWindowPos, ShowWindow
	const fgRes = k.dispatchShadowSyscall('nt61', getShadowSyscallId('nt61', 'NtUserGetForegroundWindow'), []);
	assert.equal(fgRes.status, hwnd);

	k.dispatchShadowSyscall('nt61', getShadowSyscallId('nt61', 'NtUserMoveWindow'), [hwnd, 40, 50, 160, 100, 1]);
	assert.equal(k.getWindow(hwnd).x, 40);
	assert.equal(k.getWindow(hwnd).width, 160);

	k.dispatchShadowSyscall(
		'nt61',
		getShadowSyscallId('nt61', 'NtUserSetWindowPos'),
		[hwnd, 0, 0, 0, 200, 120, Win32SwpFlags.SWP_NOMOVE],
	);
	assert.equal(k.getWindow(hwnd).width, 200);

	k.dispatchShadowSyscall('nt51', getShadowSyscallId('nt51', 'NtUserShowWindow'), [hwnd, Win32ShowCmd.SW_SHOW]);

	// SystemParametersInfo(SPI_GETWORKAREA) writes RECT to guest memory.
	const spiRes = k.dispatchShadowSyscall(
		'nt51',
		getShadowSyscallId('nt51', 'NtUserSystemParametersInfo'),
		[Win32Spi.SPI_GETWORKAREA, 0, 0x300],
		mem,
	);
	assert.equal(spiRes.status, 1);
	assert.equal(mem.readI32(0x308), 640);
	assert.equal(mem.readI32(0x30c), 454);

	// BeginPaint writes PAINTSTRUCT and returns HDC.
	const bpRes = k.dispatchShadowSyscall(
		'nt51',
		getShadowSyscallId('nt51', 'NtUserBeginPaint'),
		[hwnd, 0x340],
		mem,
	);
	const winDc = bpRes.status;
	assert.ok(winDc > 0);
	assert.equal(mem.readU32(0x340), winDc);
	assert.equal(mem.readI32(0x340 + 16), 200);

	// Create memory DC + bitmap, paint with solid brush, BitBlt + StretchBlt into window DC.
	const memDc = k.dispatchShadowSyscall('nt51', getShadowSyscallId('nt51', 'NtGdiCreateCompatibleDC'), [winDc]).status;
	const bmp = k.dispatchShadowSyscall('nt51', getShadowSyscallId('nt51', 'NtGdiCreateCompatibleBitmap'), [winDc, 32, 32]).status;
	k.dispatchShadowSyscall('nt51', getShadowSyscallId('nt51', 'NtGdiSelectBitmap'), [memDc, bmp]);

	const redBrush = k.dispatchShadowSyscall('nt51', getShadowSyscallId('nt51', 'NtGdiCreateSolidBrush'), [0x000000ff]).status;
	k.dispatchShadowSyscall('nt51', getShadowSyscallId('nt51', 'NtGdiSelectBrush'), [memDc, redBrush]);
	k.dispatchShadowSyscall('nt51', getShadowSyscallId('nt51', 'NtGdiPatBlt'), [memDc, 0, 0, 32, 32, Win32Rop.PATCOPY]);
	assert.equal(k.NtGdiGetPixel(memDc, 5, 5), 0x000000ff);

	// Set a green pixel and BitBlt onto window DC.
	k.dispatchShadowSyscall('nt51', getShadowSyscallId('nt51', 'NtGdiSetPixel'), [memDc, 2, 3, 0x0000ff00]);
	k.dispatchShadowSyscall(
		'nt51',
		getShadowSyscallId('nt51', 'NtGdiBitBlt'),
		[winDc, 10, 10, 32, 32, memDc, 0, 0, Win32Rop.SRCCOPY],
	);
	assert.equal(k.dispatchShadowSyscall('nt51', getShadowSyscallId('nt51', 'NtGdiGetPixel'), [winDc, 12, 13]).status, 0x0000ff00);
	assert.equal(k.NtGdiGetPixel(winDc, 15, 15), 0x000000ff);

	// StretchBlt 2x into window DC.
	k.dispatchShadowSyscall(
		'nt61',
		getShadowSyscallId('nt61', 'NtGdiStretchBlt'),
		[winDc, 60, 10, 64, 64, memDc, 0, 0, 32, 32, Win32Rop.SRCCOPY],
	);
	assert.equal(k.NtGdiGetPixel(winDc, 64, 16), 0x0000ff00);

	// PolyPatBlt via guest memory struct array.
	const blueBrush = k.NtGdiCreateSolidBrush(0x00ff0000);
	mem.writeI32(0x400, 140);
	mem.writeI32(0x404, 10);
	mem.writeI32(0x408, 20);
	mem.writeI32(0x40c, 20);
	mem.writeU32(0x410, blueBrush);
	k.dispatchShadowSyscall(
		'nt51',
		getShadowSyscallId('nt51', 'NtGdiPolyPatBlt'),
		[winDc, Win32Rop.PATCOPY, 0x400, 1],
		mem,
	);
	assert.equal(k.NtGdiGetPixel(winDc, 145, 15), 0x00ff0000);

	// ExtTextOutW via guest memory.
	mem.writeUtf16(0x500, 'Native GDI');
	k.dispatchShadowSyscall(
		'nt51',
		getShadowSyscallId('nt51', 'NtGdiExtTextOutW'),
		[winDc, 8, 90, 0, 0, 0x500, 10],
		mem,
	);
	assert.equal(k.textDrawLog.length, 1);
	assert.equal(k.textDrawLog[0].text, 'Native GDI');

	// Region operations (CreateRectRgn + CombineRgn).
	const r1 = k.NtGdiCreateRectRgn(0, 0, 100, 100);
	const r2 = k.NtGdiCreateRectRgn(50, 50, 150, 150);
	const rOut = k.NtGdiCreateRectRgn(0, 0, 0, 0);
	assert.equal(k.NtGdiCombineRgn(rOut, r1, r2, Win32RgnMode.RGN_AND), Win32RgnType.SIMPLEREGION);
	assert.deepEqual(k.getGdiObject(rOut).rects, [{ left: 50, top: 50, right: 100, bottom: 100 }]);
	assert.equal(k.NtGdiCombineRgn(rOut, r1, r2, Win32RgnMode.RGN_DIFF), Win32RgnType.COMPLEXREGION);

	// EndPaint + Flush + DeleteObjectApp + DestroyWindow.
	k.dispatchShadowSyscall('nt51', getShadowSyscallId('nt51', 'NtUserEndPaint'), [hwnd, 0x340]);
	k.dispatchShadowSyscall('nt51', getShadowSyscallId('nt51', 'NtGdiFlush'), []);
	assert.equal(k.getFlushCount(), 1);
	assert.deepEqual(flushed, [hwnd, 0]);

	assert.equal(k.NtGdiDeleteObjectApp(redBrush), true);
	assert.equal(k.NtGdiDeleteObjectApp(bmp), true);
	assert.equal(k.NtGdiDeleteObjectApp(memDc), true);
	assert.equal(k.NtUserDestroyWindow(hwnd), true);
	assert.equal(k.getWindow(hwnd), null);
});
