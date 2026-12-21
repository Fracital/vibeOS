import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { Nt51WasmHost, WM_CLOSE, WM_SIZE } from './nt51WasmHost.ts';
import { Nt51RatpakEngine } from './nt51DomBridge.ts';

const notepadWasmPath = new URL('../../public/vibedos-wasm/nt51-notepad.wasm', import.meta.url);
const notepadWasmBytes = fs.readFileSync(notepadWasmPath);

test('Nt51WasmHost runs real compiled NT5.1 Notepad IsTextUTF8 on linear memory buffers', async () => {
	const host = new Nt51WasmHost();
	await host.instantiate(notepadWasmBytes);
	const isTextUTF8 = host.exports.IsTextUTF8;
	assert.equal(typeof isTextUTF8, 'function');

	// Valid multi-byte UTF-8 ("café — vibeOS" encoded as UTF-8).
	const utf8Bytes = new TextEncoder().encode('caf\u00e9 \u2603 vibeOS');
	const utf8Ptr = host.writeBytes(utf8Bytes);
	assert.equal(isTextUTF8(utf8Ptr, utf8Bytes.length), 1);

	// Invalid UTF-8 byte sequence.
	const badBytes = new Uint8Array([0x80, 0x81, 0xff, 0xfe, 0x41]);
	const badPtr = host.writeBytes(badBytes);
	assert.equal(isTextUTF8(badPtr, badBytes.length), 0);
});

test('Nt51WasmHost runs real compiled NT5.1 Notepad WinMain -> RegisterClassExW -> CreateWindowExW -> WM_SIZE -> WM_CLOSE', async () => {
	const host = new Nt51WasmHost();
	await host.instantiate(notepadWasmBytes);

	const winMain = host.exports.WinMain;
	assert.equal(typeof winMain, 'function');

	const cmdPtr = host.writeUtf16('');
	// Queue WM_SIZE (800x600) followed by WM_CLOSE so WinMain runs a real message pump and exits cleanly.
	host.postMessage({ hwnd: 0, message: WM_SIZE, wParam: Nt51WasmHost.sizeRestored, lParam: host.packLParam(800, 600) });
	host.postMessage({ hwnd: 0, message: WM_CLOSE, wParam: 0, lParam: 0 });

	const exitCode = winMain(0x00400000, 0, cmdPtr, 5);
	assert.equal(exitCode, 0);

	const notepadClass = host.classes.get('notepad');
	assert.ok(notepadClass, 'expected Notepad window class to be registered');
	assert.ok(notepadClass.wndProc > 0, 'expected non-zero NPWndProc table index');

	const mainWin = host.findWindowByClass('Notepad');
	const editWin = host.findWindowByClass('Edit');
	assert.ok(mainWin, 'expected main Notepad HWND to be created');
	assert.ok(editWin, 'expected child Edit HWND to be created');

	// Verify real compiled NPWndProc processed WM_SIZE and called MoveWindow on the Edit child control.
	assert.ok(
		host.dispatchedMessages.some((m) => m.hwnd === mainWin.hwnd && m.message === WM_SIZE),
		'expected WM_SIZE to be dispatched to real NPWndProc'
	);
	assert.ok(
		host.moveHistory.some((mv) => mv.hwnd === editWin.hwnd && mv.w === 800 && mv.h === 600),
		`expected NPWndProc WM_SIZE handler to MoveWindow(Edit, 800, 600), got ${JSON.stringify(host.moveHistory)}`
	);
});

test('Nt51WasmHost instantiates real compiled NT5.1 Calc linked directly with ratpak and runs WinMain', async () => {
	const calcBytes = fs.readFileSync(new URL('../../public/vibedos-wasm/nt51-calc.wasm', import.meta.url));
	const mod = new WebAssembly.Module(calcBytes);
	const mangledImports = WebAssembly.Module.imports(mod).filter((i) => i.name.startsWith('_Z'));
	assert.equal(mangledImports.length, 0, `expected 0 mangled _Z imports, got ${mangledImports.map((i) => i.name).join(', ')}`);

	const host = new Nt51WasmHost();
	await host.instantiate(calcBytes);

	// Verify linked ratpak math inside nt51-calc.wasm executes cleanly.
	host.exports.ChangeConstants(10, 32);
	const ra = host.exports.longtorat(6);
	const rb = host.exports.longtorat(7);
	const pra = host.alloc(4, true);
	new DataView(host.memory.buffer).setUint32(pra, ra, true);
	host.exports.mulrat(pra, rb);
	const product = host.exports.rattolong(new DataView(host.memory.buffer).getUint32(pra, true), 10);
	assert.equal(product, 42);

	// Run real Calc WinMain with a queued WM_CLOSE and confirm zero traps.
	host.postMessage({ hwnd: 0, message: WM_CLOSE, wParam: 0, lParam: 0 });
	const exitCode = host.exports.WinMain(0x00400000, 0, host.writeUtf16(''), 5);
	assert.equal(exitCode, 0);
	assert.ok(host.classes.size > 0, 'expected Calc to register its window class');
});

test('Nt51WasmHost supports async interactive dispatchMessage and DOM lifecycle hooks', async () => {
	const created = [];
	const moved = [];
	let quitCode = null;
	const host = new Nt51WasmHost({
		onCreateWindow: (w) => created.push(w.className.toLowerCase()),
		onMoveWindow: (w) => moved.push({ cls: w.className.toLowerCase(), w: w.width, h: w.height }),
		onQuit: (code) => {
			quitCode = code;
		},
	});
	await host.instantiate(notepadWasmBytes);
	host.exports.WinMain(0x00400000, 0, host.writeUtf16(''), 5);

	const mainWin = host.findWindowByClass('Notepad');
	assert.ok(mainWin);
	assert.ok(created.includes('notepad'));
	assert.ok(created.includes('edit'));

	host.dispatchMessage(mainWin.hwnd, WM_SIZE, Nt51WasmHost.sizeRestored, host.packLParam(640, 480));
	assert.ok(moved.some((m) => m.cls === 'edit' && m.w === 640 && m.h === 480));

	host.dispatchMessage(mainWin.hwnd, WM_CLOSE, 0, 0);
	assert.equal(quitCode, 0);
});

test('Nt51RatpakEngine executes real NT5.1 arbitrary-precision arithmetic and trig', async () => {
	const bytes = fs.readFileSync(new URL('../../public/vibedos-wasm/nt51-ratpak.wasm', import.meta.url));
	const engine = await new Nt51RatpakEngine().instantiate(bytes);
	assert.equal(engine.binary('add', '12345678901234567890', '98765432109876543210'), '111111111011111111100');
	assert.equal(engine.binary('mul', '6', '7'), '42');
	assert.equal(engine.unary('fact', '10'), '3628800');
	assert.equal(engine.unary('sin', '30', 'deg'), '0.5');
	assert.equal(engine.unary('sqrt', '2').slice(0, 10), '1.41421356');
	assert.ok(engine.unary('pi', '0').startsWith('3.141592653589793238462643383279'));
});
