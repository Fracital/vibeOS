import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../ntoskrnl.ts');
const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');
const { HleImportRegistry } = await import('./peLoader.ts');

const HWND_DESKTOP = 0x0001_0000;
const WS_CHILD = 0x4000_0000;
const WS_POPUP = 0x8000_0000;
const WS_VISIBLE = 0x1000_0000;
const GWL_STYLE = -16;
const GA_PARENT = 1;

async function makeHarness() {
	const nt = new NtKernel({
		async exists() { return false; },
		async isDirectory() { return false; },
		async stat() { throw new Error('ENOENT'); },
		async mkdir() {},
		async readdir() { return []; },
		async readFileBytes() { throw new Error('ENOENT'); },
		async readFile() { throw new Error('ENOENT'); },
		async writeFileBytes() {},
		async writeFile() {},
		async unlink() {},
		async rmdir() {},
		async rename() {},
	});
	await nt.init();
	const mem = new GuestMemory(8);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(nt, mem, imports, { commandLine: 'test.exe' });

	async function callStdcall(dll, fn, args) {
		const { thunkAddr } = imports.register(dll, fn);
		cpu.esp = 0x0018_0000;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.push32(args[i] >>> 0);
		}
		cpu.push32(0x1234_5678);
		await win32.dispatch(cpu, thunkAddr);
		return cpu.eax >>> 0;
	}

	async function callCdecl(dll, fn, args) {
		return callStdcall(dll, fn, args);
	}

	function writeWStr(addr, s) {
		for (let i = 0; i < s.length; i++) mem.writeU16(addr + i * 2, s.charCodeAt(i));
		mem.writeU16(addr + s.length * 2, 0);
		return addr;
	}

	return { mem, cpu, win32, callStdcall, callCdecl, writeWStr };
}

test('SetParent returns desktop HWND for top-level windows and preserves exact parent-relative geometry', async () => {
	const { mem, callStdcall, writeWStr } = await makeHarness();
	const clsPtr = writeWStr(0x0002_0000, 'Qt5159QWindowIcon');
	const titlePtr = writeWStr(0x0002_0100, 'RobloxStudio');

	// Create top-level main window at (0, 0) and child container at (1, 1), mirroring 0x10024 -> 0x10058.
	const mainHwnd = await callStdcall('user32.dll', 'CreateWindowExW', [
		0, clsPtr, titlePtr, WS_POPUP | WS_VISIBLE, 0, 0, 1024, 708, 0, 0, 0, 0,
	]);
	assert.ok(mainHwnd > 0, 'main window created');

	const containerHwnd = await callStdcall('user32.dll', 'CreateWindowExW', [
		0, clsPtr, titlePtr, WS_CHILD | WS_VISIBLE, 1, 1, 1022, 706, mainHwnd, 0, 0, 0,
	]);
	assert.ok(containerHwnd > 0, 'container window created');

	// Create QQuickView-style window initially top-level, then reparent into containerHwnd.
	const quickHwnd = await callStdcall('user32.dll', 'CreateWindowExW', [
		0, clsPtr, titlePtr, WS_POPUP | WS_VISIBLE, 0, 0, 1022, 706, 0, 0, 0, 0,
	]);
	assert.ok(quickHwnd > 0, 'QQuickView window created');

	const prevParent = await callStdcall('user32.dll', 'SetParent', [quickHwnd, containerHwnd]);
	assert.equal(
		prevParent,
		HWND_DESKTOP,
		'SetParent on a top-level window must return HWND_DESKTOP (non-NULL) so Qt setParent_sys succeeds',
	);

	const parentAfter = await callStdcall('user32.dll', 'GetParent', [quickHwnd]);
	assert.equal(parentAfter, containerHwnd);
	const gaParent = await callStdcall('user32.dll', 'GetAncestor', [quickHwnd, GA_PARENT]);
	assert.equal(gaParent, containerHwnd);
	const styleAfter = await callStdcall('user32.dll', 'GetWindowLongW', [quickHwnd, GWL_STYLE]);
	assert.notEqual(styleAfter & WS_CHILD, 0, 'WS_CHILD set after SetParent');

	// Qt QWindowsWindow::setGeometry calls MoveWindow(hwnd, 0, 0, 1022, 706, TRUE),
	// then GetWindowRect(hwnd) + ScreenToClient(GetParent(hwnd), &topLeft).
	await callStdcall('user32.dll', 'MoveWindow', [quickHwnd, 0, 0, 1022, 706, 1]);

	const rectPtr = 0x0002_0200;
	assert.equal(await callStdcall('user32.dll', 'GetWindowRect', [quickHwnd, rectPtr]), 1);
	const scrLeft = mem.readI32(rectPtr + 0);
	const scrTop = mem.readI32(rectPtr + 4);
	const scrRight = mem.readI32(rectPtr + 8);
	const scrBottom = mem.readI32(rectPtr + 12);
	assert.deepEqual([scrLeft, scrTop, scrRight - scrLeft, scrBottom - scrTop], [1, 1, 1022, 706]);

	const ptPtr = 0x0002_0220;
	mem.writeU32(ptPtr + 0, scrLeft >>> 0);
	mem.writeU32(ptPtr + 4, scrTop >>> 0);
	assert.equal(await callStdcall('user32.dll', 'ScreenToClient', [parentAfter, ptPtr]), 1);
	assert.equal(mem.readI32(ptPtr + 0), 0, 'parent-relative x must be 0 (no +1px drift)');
	assert.equal(mem.readI32(ptPtr + 4), 0, 'parent-relative y must be 0 (no +1px drift)');

	// Reparent back to desktop via HWND_DESKTOP clears WS_CHILD and returns containerHwnd.
	const prevBack = await callStdcall('user32.dll', 'SetParent', [quickHwnd, HWND_DESKTOP]);
	assert.equal(prevBack, containerHwnd);
	assert.equal(await callStdcall('user32.dll', 'GetParent', [quickHwnd]), 0);
	const styleTop = await callStdcall('user32.dll', 'GetWindowLongW', [quickHwnd, GWL_STYLE]);
	assert.equal(styleTop & WS_CHILD, 0, 'WS_CHILD cleared when reparented to desktop');

	// Invalid HWND returns NULL (0) and sets ERROR_INVALID_WINDOW_HANDLE (1400).
	const bad = await callStdcall('user32.dll', 'SetParent', [0xdead_beef, containerHwnd]);
	assert.equal(bad, 0);
	assert.equal(mem.getLastError(), 1400);
});

test('CRT realloc(ptr, 0) frees block and returns 0, matching GuestMemory.heapRealloc', async () => {
	const { mem, callCdecl } = await makeHarness();
	const ptr = await callCdecl('api-ms-win-crt-heap-l1-1-0.dll', 'malloc', [64]);
	assert.ok(ptr > 0, 'malloc returned non-zero guest address');
	mem.writeU32(ptr, 0x1234_5678);

	// Grow preserves bytes.
	const grown = await callCdecl('api-ms-win-crt-heap-l1-1-0.dll', 'realloc', [ptr, 128]);
	assert.ok(grown > 0, 'realloc grow returned non-zero guest address');
	assert.equal(mem.readU32(grown), 0x1234_5678);

	// realloc(ptr, 0) frees block and returns 0 (NULL).
	const freed = await callCdecl('api-ms-win-crt-heap-l1-1-0.dll', 'realloc', [grown, 0]);
	assert.equal(freed, 0, 'realloc(ptr, 0) must return 0');
	assert.equal(
		await callCdecl('api-ms-win-crt-heap-l1-1-0.dll', '_msize', [grown]),
		0,
		'realloc(ptr, 0) must free the old block',
	);

	// realloc(0, n) allocates a new block.
	const fresh = await callCdecl('api-ms-win-crt-heap-l1-1-0.dll', 'realloc', [0, 32]);
	assert.ok(fresh > 0, 'realloc(0, 32) allocates a new block');
});
