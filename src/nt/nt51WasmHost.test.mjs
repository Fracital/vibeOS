import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { Nt51WasmHost, WM_CLOSE, WM_SIZE } from './nt51WasmHost.ts';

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
