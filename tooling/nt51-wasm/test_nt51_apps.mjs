import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const wasmDir = new URL('../../public/vibedos-wasm/', import.meta.url);

test('public/vibedos-wasm/nt51-notepad.wasm is a valid NT5.1 Notepad WASM binary', () => {
	const bytes = fs.readFileSync(new URL('nt51-notepad.wasm', wasmDir));
	const mod = new WebAssembly.Module(bytes);
	const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
	const imports = WebAssembly.Module.imports(mod).map((i) => i.name);

	assert.ok(bytes.length > 20_000, `expected real binary > 20 KB, got ${bytes.length}`);
	assert.ok(exports.includes('WinMain'), 'missing WinMain export');
	assert.ok(exports.includes('NPWndProc'), 'missing NPWndProc export');
	assert.ok(exports.includes('fDetermineFileType'), 'missing fDetermineFileType export');
	assert.ok(imports.includes('CreateFileW'), 'expected CreateFileW Win32 import');
	assert.ok(imports.includes('SendMessageW'), 'expected SendMessageW Win32 import');
});

test('public/vibedos-wasm/nt51-calc.wasm is a valid NT5.1 Calc WASM binary linked with ratpak', () => {
	const bytes = fs.readFileSync(new URL('nt51-calc.wasm', wasmDir));
	const mod = new WebAssembly.Module(bytes);
	const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
	const imports = WebAssembly.Module.imports(mod).map((i) => i.name);

	assert.ok(bytes.length > 50_000, `expected real binary > 50 KB, got ${bytes.length}`);
	assert.ok(exports.includes('WinMain'), 'missing WinMain export');
	assert.ok(exports.some((n) => n.includes('CalcWndProc')), 'missing CalcWndProc export');
	assert.ok(exports.includes('addrat'), 'missing linked ratpak addrat export');
	assert.ok(exports.includes('mulrat'), 'missing linked ratpak mulrat export');
	assert.ok(exports.includes('putrat'), 'missing linked ratpak putrat export');
	assert.ok(imports.includes('CreateWindowExW'), 'expected CreateWindowExW Win32 import');
	assert.equal(imports.filter((n) => n.startsWith('_Z')).length, 0, 'unexpected mangled C++ ratpak import');
});

test('public/vibedos-wasm/nt51-clock.wasm is a valid NT5.1 Clock WASM binary', () => {
	const bytes = fs.readFileSync(new URL('nt51-clock.wasm', wasmDir));
	const mod = new WebAssembly.Module(bytes);
	const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
	assert.ok(bytes.length > 10_000, `expected real binary > 10 KB, got ${bytes.length}`);
	assert.ok(exports.includes('WinMain'), 'missing WinMain export');
	assert.ok(exports.includes('MainWndProc'), 'missing MainWndProc export');
	assert.ok(exports.includes('ClockPaint'), 'missing ClockPaint export');
});

test('public/vibedos-wasm/nt51-clipbrd.wasm is a valid NT5.1 ClipBook Viewer WASM binary', () => {
	const bytes = fs.readFileSync(new URL('nt51-clipbrd.wasm', wasmDir));
	const mod = new WebAssembly.Module(bytes);
	const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
	assert.ok(bytes.length > 10_000, `expected real binary > 10 KB, got ${bytes.length}`);
	assert.ok(exports.includes('WinMain'), 'missing WinMain export');
	assert.ok(exports.includes('MyOpenClipboard'), 'missing MyOpenClipboard export');
	assert.ok(exports.includes('ReadClipboardFromFile'), 'missing ReadClipboardFromFile export');
});

test('public/vibedos-wasm/nt51-explorer.wasm is a valid NT5.1 Explorer core WASM binary', () => {
	const bytes = fs.readFileSync(new URL('nt51-explorer.wasm', wasmDir));
	const mod = new WebAssembly.Module(bytes);
	const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
	assert.ok(bytes.length > 10_000, `expected real binary > 10 KB, got ${bytes.length}`);
	assert.ok(exports.some((n) => n.includes('ClassFactory_Start')), 'missing ClassFactory_Start export');
	assert.ok(exports.includes('UEMFireEvent'), 'missing UEMFireEvent export');
});

test('public/vibedos-wasm/nt51-reversi.wasm is a valid NT5.1 Reversi WASM binary', () => {
	const bytes = fs.readFileSync(new URL('nt51-reversi.wasm', wasmDir));
	const mod = new WebAssembly.Module(bytes);
	const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
	assert.ok(bytes.length > 10_000, `expected real binary > 10 KB, got ${bytes.length}`);
	assert.ok(exports.includes('WinMain'), 'missing WinMain export');
});

test('public/vibedos-wasm/nt51-winchat.wasm is a valid NT5.1 WinChat WASM binary', () => {
	const bytes = fs.readFileSync(new URL('nt51-winchat.wasm', wasmDir));
	const mod = new WebAssembly.Module(bytes);
	const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
	assert.ok(bytes.length > 20_000, `expected real binary > 20 KB, got ${bytes.length}`);
	assert.ok(exports.includes('WinMain'), 'missing WinMain export');
});
