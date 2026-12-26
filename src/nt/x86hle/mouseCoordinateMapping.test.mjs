import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const {
	Win32HleSubsystem,
	WM_CHAR,
	WM_KEYDOWN,
	WM_KEYUP,
	WM_LBUTTONDOWN,
	WM_LBUTTONUP,
	WM_MOUSEMOVE,
	WM_MOUSEWHEEL,
} = await import('./win32Hle.ts');

function createDummyFs() {
	return {
		async readFile() {
			throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
		},
		async writeFile() {},
		async readFileBytes() {
			throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
		},
		async writeFileBytes() {},
		async readdir() {
			return [];
		},
		async mkdir() {},
		async stat() {
			return null;
		},
		async rm() {},
		async exists() {
			return false;
		},
		async rename() {},
	};
}

function makeSubsystem() {
	const kernel = new NtKernel(createDummyFs());
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, {
		compatProfile: 'win10',
	});
	const stackBase = mem.heapAlloc(65536, true);
	cpu.esp = (stackBase + 65536 - 0x100) >>> 0;

	async function callApi(dll, fn, args = []) {
		const retAddr = 0xdead_beef;
		cpu.esp = (cpu.esp - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, retAddr);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		}
		const stub = imports.register(dll, fn).thunkAddr;
		await win32.dispatch(cpu, stub);
		return cpu.eax >>> 0;
	}

	return { mem, cpu, win32, callApi };
}

function packLParam(x, y) {
	return (((y & 0xffff) << 16) | (x & 0xffff)) >>> 0;
}

function addWindow(win32, { hwnd, parentHwnd, style, x, y, width, height }) {
	const fb = new Uint8ClampedArray(Math.max(1, width * height) * 4);
	win32['windows'].set(hwnd, {
		hwnd,
		parentHwnd,
		className: 'Qt5159QWindowIcon',
		text: 'Roblox Studio',
		style,
		exStyle: 0,
		x,
		y,
		width,
		height,
		visible: true,
		enabled: true,
		minimized: false,
		maximized: false,
		wndProc: 0x0040_1000,
		hMenu: 0,
		controlId: 0,
		framebuffer: fb,
		surface: { width, height, dirty: false, pixels: fb, rgba: fb },
		needsPaint: false,
		hasUpdateRegion: false,
		children: [],
	});
}

function createWindowHierarchy(win32, mainW, mainH) {
	const WS_OVERLAPPEDWINDOW = 0x00cf_0000;
	const WS_VISIBLE = 0x1000_0000;
	const WS_CHILD = 0x4000_0000;
	const WS_POPUP = 0x8000_0000;
	const WS_CAPTION = 0x00c0_0000;

	const mainHwnd = 0x10024;
	const containerHwnd = 0x10058;
	const quickViewHwnd = 0x10074;
	const loginHwnd = 0x10078;

	addWindow(win32, {
		hwnd: mainHwnd,
		parentHwnd: 0,
		style: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
		x: 0,
		y: 0,
		width: mainW,
		height: mainH,
	});
	addWindow(win32, {
		hwnd: containerHwnd,
		parentHwnd: mainHwnd,
		style: WS_CHILD | WS_VISIBLE,
		x: 1,
		y: 1,
		width: mainW - 2,
		height: mainH - 5,
	});
	addWindow(win32, {
		hwnd: quickViewHwnd,
		parentHwnd: containerHwnd,
		style: WS_CHILD | WS_VISIBLE,
		x: 0,
		y: 0,
		width: mainW - 2,
		height: mainH - 5,
	});
	addWindow(win32, {
		hwnd: loginHwnd,
		parentHwnd: mainHwnd,
		style: WS_POPUP | WS_CAPTION | WS_VISIBLE,
		x: Math.max(0, Math.round((mainW - 480) / 2)),
		y: Math.max(0, Math.round((mainH - 173) / 2)),
		width: 480,
		height: 173,
	});

	return { mainHwnd, containerHwnd, quickViewHwnd, loginHwnd };
}

test('Win32HleSubsystem maps mouse coordinates 1:1 with zero offset at 1280x760 and 1440x900', async () => {
	for (const [mainW, mainH] of [
		[1280, 760],
		[1440, 900],
	]) {
		const { mem, win32, callApi } = makeSubsystem();
		const { quickViewHwnd, loginHwnd } = createWindowHierarchy(win32, mainW, mainH);

		const state0 = win32.getMouseInputState();
		const qvOrigin = state0.windowOrigins.find((w) => w.hwnd === quickViewHwnd);
		const loginOrigin = state0.windowOrigins.find((w) => w.hwnd === loginHwnd);
		assert.ok(qvOrigin, `quickView origin present at ${mainW}x${mainH}`);
		assert.ok(loginOrigin, `login dialog origin present at ${mainW}x${mainH}`);
		assert.equal(qvOrigin.width, mainW - 2);
		assert.equal(qvOrigin.height, mainH - 5);
		assert.equal(loginOrigin.width, 480);
		assert.equal(loginOrigin.height, 173);

		const ptBuf = mem.heapAlloc(16, true);

		// Child QQuickView points including top-left, FILE tab, and far edges.
		const childPoints = [
			[0, 0],
			[28, 12],
			[mainW - 3, 50],
			[mainW - 3, mainH - 6],
		];
		for (const [cx, cy] of childPoints) {
			win32.postMessage({
				hwnd: quickViewHwnd,
				message: WM_MOUSEMOVE,
				wParam: 0,
				lParam: packLParam(cx, cy),
				time: 100,
				ptX: cx,
				ptY: cy,
			});
			const st = win32.getMouseInputState();
			assert.equal(st.lastPostedMouseMsg.hwnd, quickViewHwnd);
			assert.equal(st.lastPostedMouseMsg.clientX, cx);
			assert.equal(st.lastPostedMouseMsg.clientY, cy);
			assert.equal(st.cursorX, qvOrigin.clientOriginX + cx);
			assert.equal(st.cursorY, qvOrigin.clientOriginY + cy);

			// Verify GetCursorPos + ScreenToClient round-trip to exact (cx, cy) with 0 delta.
			await callApi('user32.dll', 'GetCursorPos', [ptBuf]);
			assert.equal(mem.readI32(ptBuf), qvOrigin.clientOriginX + cx);
			assert.equal(mem.readI32(ptBuf + 4), qvOrigin.clientOriginY + cy);
			await callApi('user32.dll', 'ScreenToClient', [quickViewHwnd, ptBuf]);
			assert.equal(mem.readI32(ptBuf), cx);
			assert.equal(mem.readI32(ptBuf + 4), cy);
		}

		// Owned top-level login dialog points including Login via Browser button (183, 121).
		const loginPoints = [
			[0, 0],
			[183, 121],
			[361, 121],
			[479, 172],
		];
		for (const [lx, ly] of loginPoints) {
			win32.postMessage({
				hwnd: loginHwnd,
				message: WM_LBUTTONDOWN,
				wParam: 0x0001,
				lParam: packLParam(lx, ly),
				time: 200,
				ptX: lx,
				ptY: ly,
			});
			const st = win32.getMouseInputState();
			assert.equal(st.lastPostedMouseMsg.hwnd, loginHwnd);
			assert.equal(st.lastPostedMouseMsg.clientX, lx);
			assert.equal(st.lastPostedMouseMsg.clientY, ly);
			assert.equal(st.cursorX, loginOrigin.clientOriginX + lx);
			assert.equal(st.cursorY, loginOrigin.clientOriginY + ly);

			await callApi('user32.dll', 'GetCursorPos', [ptBuf]);
			await callApi('user32.dll', 'ScreenToClient', [loginHwnd, ptBuf]);
			assert.equal(mem.readI32(ptBuf), lx);
			assert.equal(mem.readI32(ptBuf + 4), ly);

			win32.postMessage({
				hwnd: loginHwnd,
				message: WM_LBUTTONUP,
				wParam: 0,
				lParam: packLParam(lx, ly),
				time: 210,
				ptX: lx,
				ptY: ly,
			});
		}

		// WM_MOUSEWHEEL must pack screen coordinates (not client) in lParam.
		win32.postMessage({
			hwnd: quickViewHwnd,
			message: WM_MOUSEWHEEL,
			wParam: (120 << 16) >>> 0,
			lParam: packLParam(100, 80),
			time: 300,
			ptX: 100,
			ptY: 80,
		});
		const wheelSt = win32.getMouseInputState();
		const wheelScreenX = (wheelSt.lastPostedMouseMsg.lParam << 16) >> 16;
		const wheelScreenY = wheelSt.lastPostedMouseMsg.lParam >> 16;
		assert.equal(wheelScreenX, qvOrigin.clientOriginX + 100);
		assert.equal(wheelScreenY, qvOrigin.clientOriginY + 80);
	}
});

test('Background child captureHwnd does not hijack pointer events targeting owned modal dialog', () => {
	const { win32 } = makeSubsystem();
	const { quickViewHwnd, loginHwnd } = createWindowHierarchy(win32, 1440, 900);

	// Simulate background child QQuickView holding SetCapture while no button is held.
	win32['captureHwnd'] = quickViewHwnd;

	// Moving over the modal login dialog 0x10078 must release stale cross-window capture
	// and deliver exact client (183, 121) to loginHwnd, NOT hijack it to quickViewHwnd.
	win32.postMessage({
		hwnd: loginHwnd,
		message: WM_MOUSEMOVE,
		wParam: 0,
		lParam: packLParam(183, 121),
		time: 400,
		ptX: 183,
		ptY: 121,
	});
	const st = win32.getMouseInputState();
	assert.equal(st.captureHwnd, 0, 'cross-top-level hover with no button held releases stale capture');
	assert.equal(st.lastPostedMouseMsg.hwnd, loginHwnd);
	assert.equal(st.lastPostedMouseMsg.clientX, 183);
	assert.equal(st.lastPostedMouseMsg.clientY, 121);

	// Active drag capture (button held) inside quickViewHwnd still routes move/up to captureHwnd.
	win32.postMessage({
		hwnd: quickViewHwnd,
		message: WM_LBUTTONDOWN,
		wParam: 0x0001,
		lParam: packLParam(120, 250),
		time: 500,
		ptX: 120,
		ptY: 250,
	});
	win32['captureHwnd'] = quickViewHwnd;
	win32.postMessage({
		hwnd: loginHwnd,
		message: WM_MOUSEMOVE,
		wParam: 0x0001,
		lParam: packLParam(10, 10),
		time: 510,
		ptX: 10,
		ptY: 10,
	});
	assert.equal(
		win32.getMouseInputState().lastPostedMouseMsg.hwnd,
		quickViewHwnd,
		'active button-down drag keeps routing to captureHwnd',
	);
	win32.postMessage({
		hwnd: loginHwnd,
		message: WM_LBUTTONUP,
		wParam: 0,
		lParam: packLParam(10, 10),
		time: 520,
		ptX: 10,
		ptY: 10,
	});
	assert.equal(
		win32.getMouseInputState().lastPostedMouseMsg.hwnd,
		quickViewHwnd,
		'drag release delivers WM_LBUTTONUP to captureHwnd',
	);
});

test('resizeWindowFromHost dispatches WM_WINDOWPOSCHANGED and WM_MOVE to re-centered owned dialogs', async () => {
	const { win32 } = makeSubsystem();
	const { mainHwnd, loginHwnd } = createWindowHierarchy(win32, 1024, 708);
	const invoked = [];
	win32['callbacks'].onInvokeWndProc = async (_wndProc, hwnd, msg, wParam, lParam) => {
		invoked.push({ hwnd, msg, wParam, lParam });
		return 0;
	};

	await win32.resizeWindowFromHost(mainHwnd, 1440, 900);

	const loginOrigin = win32.getMouseInputState().windowOrigins.find((w) => w.hwnd === loginHwnd);
	assert.ok(loginOrigin);
	const expectedMoveLParam = (((loginOrigin.clientOriginY & 0xffff) << 16) | (loginOrigin.clientOriginX & 0xffff)) >>> 0;
	const moveCall = invoked.find((c) => c.hwnd === loginHwnd && c.msg === 0x0003);
	const wpCall = invoked.find((c) => c.hwnd === loginHwnd && c.msg === 0x0047);
	assert.ok(wpCall, 're-centered owned dialog must receive WM_WINDOWPOSCHANGED');
	assert.ok(moveCall, 're-centered owned dialog must receive WM_MOVE');
	assert.equal(moveCall.lParam >>> 0, expectedMoveLParam, 'WM_MOVE lParam must match new client screen origin');
});

test('htmlRenderer keeps native OS cursor (never passes a DOM target to setHostCursorTarget for SVG url() or uses cursor: none)', () => {
	const src = fs.readFileSync(new URL('./htmlRenderer.ts', import.meta.url), 'utf8');
	assert.doesNotMatch(
		src,
		/setHostCursorTarget\s*\(\s*this\.desktopEl/,
		'htmlRenderer must not pass this.desktopEl to setHostCursorTarget (which applies custom SVG url() cursors)',
	);
	assert.match(
		src,
		/setHostCursorTarget\s*\(\s*null\s*,\s*\(ev\)\s*=>[\s\S]*?nativeKw/,
		'htmlRenderer must forward guest SetCursor as native OS CSS cursor keywords only',
	);
	assert.doesNotMatch(
		src,
		/cursor\s*:\s*none/,
		'htmlRenderer must not hide the native OS cursor with cursor: none',
	);
	assert.doesNotMatch(
		src,
		/cursor\s*:\s*url\(/,
		'htmlRenderer must not apply custom url() cursors',
	);
});

test('shifted key through WM_KEYDOWN(VK_SHIFT) + WM_KEYDOWN(vk) + WM_CHAR delivers exactly one WM_CHAR', async () => {
	const { mem, win32, callApi } = makeSubsystem();
	const { mainHwnd } = createWindowHierarchy(win32, 1024, 708);
	const msgBuf = mem.heapAlloc(32, true);

	const drainChars = async () => {
		const chars = [];
		for (let i = 0; i < 16; i++) {
			const has = await callApi('user32.dll', 'PeekMessageW', [msgBuf, 0, 0, 0, 1]);
			if (!has) break;
			const msg = mem.readU32(msgBuf + 4);
			const wParam = mem.readU32(msgBuf + 8);
			await callApi('user32.dll', 'TranslateMessage', [msgBuf]);
			if (msg === WM_CHAR) chars.push(String.fromCharCode(wParam & 0xffff));
		}
		return chars.join('');
	};

	// Case 1: Intervening message (e.g. WM_USER) between WM_KEYDOWN and host-posted WM_CHAR.
	win32.postMessage({ hwnd: mainHwnd, message: WM_KEYDOWN, wParam: 0x10, lParam: 0x002a_0001, time: 1, ptX: 0, ptY: 0 });
	win32.postMessage({ hwnd: mainHwnd, message: WM_KEYDOWN, wParam: 0x43, lParam: 0x002e_0001, time: 2, ptX: 0, ptY: 0 });
	win32.postMessage({ hwnd: mainHwnd, message: 0x0400 /* WM_USER */, wParam: 0, lParam: 0, time: 3, ptX: 0, ptY: 0 });
	win32.postMessage({ hwnd: mainHwnd, message: WM_CHAR, wParam: 'C'.charCodeAt(0), lParam: 0x002e_0001, time: 4, ptX: 0, ptY: 0 });
	win32.postMessage({ hwnd: mainHwnd, message: WM_KEYUP, wParam: 0x43, lParam: 0xc02e_0001, time: 5, ptX: 0, ptY: 0 });
	win32.postMessage({ hwnd: mainHwnd, message: WM_KEYUP, wParam: 0x10, lParam: 0xc02a_0001, time: 6, ptX: 0, ptY: 0 });
	assert.equal(await drainChars(), 'C', 'intervening WM_USER before host WM_CHAR must not double shifted C');

	// Case 2: Guest runs TranslateMessage on WM_KEYDOWN before host posts trailing WM_CHAR (shifted ':').
	win32.postMessage({ hwnd: mainHwnd, message: WM_KEYDOWN, wParam: 0x10, lParam: 0x002a_0001, time: 10, ptX: 0, ptY: 0 });
	win32.postMessage({ hwnd: mainHwnd, message: WM_KEYDOWN, wParam: 0xba, lParam: 0x0027_0001, time: 11, ptX: 0, ptY: 0 });
	// Guest pumps WM_KEYDOWN(VK_SHIFT) and WM_KEYDOWN(VK_OEM_1) before trailing WM_CHAR(':') arrives.
	const firstPass = [];
	for (let i = 0; i < 2; i++) {
		const has = await callApi('user32.dll', 'PeekMessageW', [msgBuf, 0, 0, 0, 1]);
		assert.equal(has, 1);
		await callApi('user32.dll', 'TranslateMessage', [msgBuf]);
	}
	// Host now posts trailing WM_CHAR(':') for the same keystroke.
	win32.postMessage({ hwnd: mainHwnd, message: WM_CHAR, wParam: ':'.charCodeAt(0), lParam: 0x0027_0001, time: 12, ptX: 0, ptY: 0 });
	win32.postMessage({ hwnd: mainHwnd, message: WM_KEYUP, wParam: 0xba, lParam: 0xc027_0001, time: 13, ptX: 0, ptY: 0 });
	win32.postMessage({ hwnd: mainHwnd, message: WM_KEYUP, wParam: 0x10, lParam: 0xc02a_0001, time: 14, ptX: 0, ptY: 0 });
	firstPass.push(await drainChars());
	assert.equal(firstPass.join(''), ':', 'trailing host WM_CHAR after TranslateMessage must not double shifted colon');

	// Case 3: Intentional repeated WM_CHAR-only typing ("oo") and repeated Shift+O ("OO") must not drop chars.
	win32.postMessage({ hwnd: mainHwnd, message: WM_CHAR, wParam: 'o'.charCodeAt(0), lParam: 0, time: 20, ptX: 0, ptY: 0 });
	win32.postMessage({ hwnd: mainHwnd, message: WM_CHAR, wParam: 'o'.charCodeAt(0), lParam: 0, time: 21, ptX: 0, ptY: 0 });
	assert.equal(await drainChars(), 'oo', 'direct WM_CHAR repeated characters must both arrive');

	for (let k = 0; k < 2; k++) {
		win32.postMessage({ hwnd: mainHwnd, message: WM_KEYDOWN, wParam: 0x10, lParam: 0x002a_0001, time: 30 + k * 10, ptX: 0, ptY: 0 });
		win32.postMessage({ hwnd: mainHwnd, message: WM_KEYDOWN, wParam: 0x4f, lParam: 0x0018_0001, time: 31 + k * 10, ptX: 0, ptY: 0 });
		win32.postMessage({ hwnd: mainHwnd, message: WM_CHAR, wParam: 'O'.charCodeAt(0), lParam: 0x0018_0001, time: 32 + k * 10, ptX: 0, ptY: 0 });
		win32.postMessage({ hwnd: mainHwnd, message: WM_KEYUP, wParam: 0x4f, lParam: 0xc018_0001, time: 33 + k * 10, ptX: 0, ptY: 0 });
		win32.postMessage({ hwnd: mainHwnd, message: WM_KEYUP, wParam: 0x10, lParam: 0xc02a_0001, time: 34 + k * 10, ptX: 0, ptY: 0 });
	}
	assert.equal(await drainChars(), 'OO', 'two consecutive shifted O keystrokes must yield exactly OO');
});

test('htmlRenderer top-level getClientCoords measures rec.canvas 1:1 without clientArea scaling', () => {
	const src = fs.readFileSync(new URL('./htmlRenderer.ts', import.meta.url), 'utf8');
	assert.match(
		src,
		/const\s+getClientCoords\s*=\s*\(ev:\s*MouseEvent\)[\s\S]*?const\s+rect\s*=\s*(?:this\.getCachedRect\(rec\.canvas\)|rec\.canvas\.getBoundingClientRect\(\));/,
		'getClientCoords must measure rec.canvas directly (via cached rect), never rec.clientArea',
	);
	assert.match(
		src,
		/if\s*\(isScaledCanvas\(\)\)\s*\{[\s\S]*?\}\s*else\s*\{\s*rawX\s*=\s*Math\.floor\(ev\.clientX\s*-\s*rect\.left\);\s*rawY\s*=\s*Math\.floor\(ev\.clientY\s*-\s*rect\.top\);/,
		'unscaled top-level canvases must map 1:1 without scaleX/scaleY',
	);
});

test('resizeWindowFromHost grows virtual screen bounds, sends outer WINDOWPOS, and preserves captionless WS_POPUP menu anchor', async () => {
	const { mem, win32, callApi } = makeSubsystem();
	const { mainHwnd, loginHwnd } = createWindowHierarchy(win32, 1024, 708);
	const WS_POPUP = 0x8000_0000;
	const WS_VISIBLE = 0x1000_0000;
	const filePopupHwnd = 0x1007c;
	addWindow(win32, {
		hwnd: filePopupHwnd,
		parentHwnd: mainHwnd,
		style: WS_POPUP | WS_VISIBLE,
		x: 4,
		y: 30,
		width: 565,
		height: 504,
	});

	let mainWpCx = 0;
	let mainWpCy = 0;
	win32['callbacks'].onInvokeWndProc = async (_wndProc, hwnd, msg, _wParam, lParam) => {
		if (hwnd === mainHwnd && msg === 0x0047 /* WM_WINDOWPOSCHANGED */ && lParam) {
			mainWpCx = mem.readU32(lParam + 16);
			mainWpCy = mem.readU32(lParam + 20);
		}
		return 0;
	};

	await win32.resizeWindowFromHost(mainHwnd, 1440, 900);

	// Virtual screen metrics must grow to at least 1440x900 so Qt5 does not clamp to 1024x768.
	assert.equal(await callApi('user32.dll', 'GetSystemMetrics', [0 /* SM_CXSCREEN */]), 1440);
	assert.equal(await callApi('user32.dll', 'GetSystemMetrics', [1 /* SM_CYSCREEN */]), 900);
	const rcPtr = mem.heapAlloc(16, true);
	await callApi('user32.dll', 'SystemParametersInfoW', [0x0030 /* SPI_GETWORKAREA */, 0, rcPtr, 0]);
	assert.equal(mem.readI32(rcPtr + 8), 1440);

	// Primary WM_WINDOWPOSCHANGED carries outer dimensions (>= client 1440x900).
	assert.ok(mainWpCx > 1440 && mainWpCy > 900, `expected outer WINDOWPOS > 1440x900, got ${mainWpCx}x${mainWpCy}`);

	// Captioned modal dialog (0x10078) re-centers; captionless popup menu (0x1007c) stays at (4, 30).
	const loginWin = win32.getWindow(loginHwnd);
	const popupWin = win32.getWindow(filePopupHwnd);
	assert.equal(loginWin.x, Math.round((1440 - 480) / 2));
	assert.equal(popupWin.x, 4, 'captionless WS_POPUP menu must keep its anchor X');
	assert.equal(popupWin.y, 30, 'captionless WS_POPUP menu must keep its anchor Y');
});

test('TranslateMessage respects shift state and OEM keys when synthesizing WM_CHAR', async () => {
	const { mem, win32, callApi } = makeSubsystem();
	const msgPtr = mem.heapAlloc(32, true);
	const hwnd = 0x10024;

	const translate = async (vk, shift) => {
		win32['messageQueue'].length = 0;
		win32['keyState'][0x10] = shift ? 0x80 : 0;
		win32['keyState'][0x14] = 0;
		mem.writeU32(msgPtr + 0, hwnd);
		mem.writeU32(msgPtr + 4, 0x0100 /* WM_KEYDOWN */);
		mem.writeU32(msgPtr + 8, vk);
		mem.writeU32(msgPtr + 12, 1);
		const ret = await callApi('user32.dll', 'TranslateMessage', [msgPtr]);
		assert.equal(ret, 1);
		const queued = win32['messageQueue'][0];
		assert.ok(queued && queued.message === 0x0102 /* WM_CHAR */);
		return String.fromCharCode(queued.wParam);
	};

	assert.equal(await translate(0x41 /* 'A' */, false), 'a');
	assert.equal(await translate(0x41 /* 'A' */, true), 'A');
	assert.equal(await translate(0x39 /* '9' */, true), '(');
	assert.equal(await translate(0xba /* VK_OEM_1 */, false), ';');
	assert.equal(await translate(0xba /* VK_OEM_1 */, true), ':');
	assert.equal(await translate(0xde /* VK_OEM_7 */, true), '"');
});

test('htmlRenderer keeps embedded borderless WS_POPUP menus chromeless, stacked above primary, and anchor-positioned, and focuses on child canvas click', () => {
	const src = fs.readFileSync(new URL('./htmlRenderer.ts', import.meta.url), 'utf8');
	assert.match(src, /function\s+isBorderlessPopup\s*\(/, 'htmlRenderer must classify captionless WS_POPUP menus');
	assert.match(
		src,
		/!isPrimaryEmbedded\s*&&\s*!isShellChromeless\s*&&\s*!borderlessPopup/,
		'embedded borderless popups must not receive a .w32-vo-titlebar',
	);
	assert.match(
		src,
		/else\s+if\s*\(rec\.isBorderlessPopup\)\s*\{[\s\S]*?zCounter\s*=\s*Math\.max\(this\.zCounter\s*\+\s*1,\s*9600\)/,
		'borderless popups must stack above .w32-embedded-primary (z-index: 1)',
	);
	assert.match(
		src,
		/bindChildCanvasMouseEvents[\s\S]*?canvas\.closest<HTMLElement>\('\.w32-window\[data-hwnd\]'\)[\s\S]*?this\.focusWindow\(topHwnd\)/,
		'clicking a child canvas must focus its owning top-level window for keyboard input',
	);
});

test('SetFocus dispatches WM_KILLFOCUS/WM_SETFOCUS and keyboard messages route to focused child HWND', async () => {
	const { win32, callApi } = makeSubsystem();
	const { mainHwnd, quickViewHwnd } = createWindowHierarchy(win32, 1280, 760);
	const invoked = [];
	win32['callbacks'].onInvokeWndProc = async (_wndProc, hwnd, msg, wParam, lParam) => {
		invoked.push({ hwnd, msg, wParam, lParam });
		return 0;
	};

	await callApi('user32.dll', 'SetFocus', [mainHwnd]);
	await callApi('user32.dll', 'SetFocus', [quickViewHwnd]);

	assert.ok(
		invoked.some((c) => c.hwnd === mainHwnd && c.msg === 0x0008 /* WM_KILLFOCUS */ && c.wParam === quickViewHwnd),
		'previous focus HWND must receive WM_KILLFOCUS',
	);
	assert.ok(
		invoked.some((c) => c.hwnd === quickViewHwnd && c.msg === 0x0007 /* WM_SETFOCUS */ && c.wParam === mainHwnd),
		'new focus HWND must receive WM_SETFOCUS',
	);

	// Key messages posted to top-level mainHwnd must route to focused child quickViewHwnd.
	win32['messageQueue'].length = 0;
	win32.postMessage({
		hwnd: mainHwnd,
		message: 0x0102 /* WM_CHAR */,
		wParam: 'x'.charCodeAt(0),
		lParam: 1,
		time: 100,
		ptX: 0,
		ptY: 0,
	});
	assert.equal(win32['messageQueue'].length, 1);
	assert.equal(win32['messageQueue'][0].hwnd, quickViewHwnd);
});
