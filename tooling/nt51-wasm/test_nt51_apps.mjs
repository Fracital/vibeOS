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
});
