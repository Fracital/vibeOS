import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');
const PACK_PATH = path.join(ROOT, 'public/catalogs/pe-stubs.json.br');

const {
	PeStubRegistry,
	materializeVirtualPeBytes,
	readVirtualPeRange,
	setPeStubRegistry,
	resetPeStubRegistry,
} = await import('./peStubPack.ts');
const { isPeBinary, parsePeImage } = await import('./pe.ts');

const CORE_DLLS = [
	'ntdll.dll',
	'kernel32.dll',
	'kernelbase.dll',
	'user32.dll',
	'gdi32.dll',
	'advapi32.dll',
	'shell32.dll',
	'ole32.dll',
	'oleaut32.dll',
	'comctl32.dll',
	'comdlg32.dll',
	'msvcrt.dll',
	'ucrtbase.dll',
	'ws2_32.dll',
	'winmm.dll',
	'opengl32.dll',
	'd3d9.dll',
	'd3d11.dll',
	'dwmapi.dll',
	'uxtheme.dll',
];

const CORE_EXES = [
	'smss.exe',
	'csrss.exe',
	'wininit.exe',
	'services.exe',
	'lsass.exe',
	'svchost.exe',
	'winlogon.exe',
	'userinit.exe',
	'explorer.exe',
	'taskmgr.exe',
	'notepad.exe',
	'calc.exe',
	'cmd.exe',
	'control.exe',
	'regedit.exe',
	'rundll32.exe',
	'msiexec.exe',
	'mmc.exe',
];

const packBytes = new Uint8Array(fs.readFileSync(PACK_PATH));
const registry = PeStubRegistry.fromBytes(packBytes);

test('1. pe-stubs.json.br loads via brotliDecode, stays under 5 MiB, and includes all 38 core binaries', () => {
	assert.ok(packBytes.byteLength > 0, 'pe-stubs.json.br must be non-empty');
	assert.ok(
		packBytes.byteLength < 5 * 1024 * 1024,
		`pe-stubs.json.br (${packBytes.byteLength} B) must be under 5 MiB`,
	);
	assert.ok(registry.size >= 38, `expected >= 38 stubs, got ${registry.size}`);

	for (const dll of CORE_DLLS) {
		const entry = registry.getEntry(dll);
		assert.ok(entry, `missing core DLL: ${dll}`);
		assert.ok(entry.exports.length > 0, `core DLL ${dll} must have exports`);
		assert.ok(entry.headersB64.length > 0, `core DLL ${dll} must have headersB64`);
		assert.ok(entry.fileSize > 0, `core DLL ${dll} must have positive fileSize`);
	}

	for (const exe of CORE_EXES) {
		const entry = registry.getEntry(exe);
		assert.ok(entry, `missing core EXE: ${exe}`);
		assert.ok(entry.headersB64.length > 0, `core EXE ${exe} must have headersB64`);
		assert.ok(entry.fileSize > 0, `core EXE ${exe} must have positive fileSize`);
	}
});

test('2. resolveExport() resolves exact, case-insensitive, stem-only, and ordinal lookups', () => {
	const cf = registry.resolveExport('kernel32.dll', 'CreateFileW');
	assert.ok(cf, 'kernel32.dll!CreateFileW should resolve');
	assert.equal(cf.dllName, 'kernel32.dll');
	assert.equal(cf.name, 'CreateFileW');
	assert.ok(cf.ordinal >= 1);
	assert.ok(cf.rva >= 0x1000);

	// Case-insensitive + without .dll suffix
	const cfLower = registry.resolveExport('KERNEL32', 'createfilew');
	assert.ok(cfLower, 'KERNEL32!createfilew should resolve');
	assert.equal(cfLower.rva, cf.rva);

	// Ordinal lookup (numeric, #N, Ordinal#N)
	const byNum = registry.resolveExport('kernel32.dll', cf.ordinal);
	assert.ok(byNum);
	assert.equal(byNum.name, 'CreateFileW');
	assert.equal(registry.resolveExport('kernel32.dll', `#${cf.ordinal}`)?.name, 'CreateFileW');
	assert.equal(registry.resolveExport('kernel32.dll', `Ordinal#${cf.ordinal}`)?.name, 'CreateFileW');

	// Other core DLLs
	assert.ok(registry.resolveExport('ntdll.dll', 'NtCreateFile'));
	assert.ok(registry.resolveExport('kernelbase.dll', 'CreateFileW'));
	assert.ok(registry.resolveExport('user32.dll', 'MessageBoxW'));
	assert.ok(registry.resolveExport('gdi32.dll', 'BitBlt'));
	assert.ok(registry.resolveExport('advapi32.dll', 'RegOpenKeyExW'));
	assert.ok(registry.resolveExport('msvcrt.dll', 'malloc'));
	assert.ok(registry.resolveExport('ucrtbase.dll', 'malloc'));
	assert.ok(registry.resolveExport('d3d11.dll', 'D3D11CreateDevice'));
	assert.ok(registry.resolveExport('dwmapi.dll', 'DwmIsCompositionEnabled'));
	assert.ok(registry.resolveExport('uxtheme.dll', 'OpenThemeData'));
	assert.equal(registry.resolveExport('kernel32.dll', 'DefinitelyNotARealExportXYZ'), null);
});

test('3. getImports() returns instant import maps for core EXEs and local real PEs', () => {
	const notepadImports = registry.getImports('notepad.exe');
	assert.ok(Array.isArray(notepadImports['kernel32.dll']));
	assert.ok(notepadImports['kernel32.dll'].includes('CreateFileW'));
	assert.ok(Array.isArray(notepadImports['user32.dll']));

	const cmdImports = registry.getImports('cmd.exe');
	assert.ok(Array.isArray(cmdImports['kernel32.dll']));

	// Local real PE parsed from public/win32-games/doom/doom.exe
	const doom = registry.getEntry('doom.exe');
	assert.ok(doom, 'local doom.exe should be in stub pack');
	const doomImports = registry.getImports('doom.exe');
	assert.ok(Array.isArray(doomImports['kernel32.dll']));
	assert.ok(doomImports['kernel32.dll'].includes('GetProcAddress'));
});

test('4. materializeVirtualPeBytes() produces valid PE binaries parseable by parsePeImage() with .edata', () => {
	const kernel32 = registry.getEntry('kernel32.dll');
	assert.ok(kernel32);

	const fullBytes = materializeVirtualPeBytes(kernel32);
	assert.equal(fullBytes.byteLength, kernel32.fileSize);
	assert.equal(isPeBinary(fullBytes), true);

	const parsed = parsePeImage(fullBytes);
	assert.equal(parsed.machine, kernel32.machine);
	assert.equal(parsed.entryPointRva, kernel32.entryPointRva);
	assert.equal(parsed.isDll, true);
	assert.equal(parsed.sections.length, kernel32.sections.length);

	// Verify synthetic .edata IMAGE_EXPORT_DIRECTORY at Export Data Directory
	const expDir = parsed.dataDirectories[0];
	assert.ok(expDir && expDir.virtualAddress > 0 && expDir.size >= 40);
	const edataSec = kernel32.sections.find((s) => s[0].toLowerCase() === '.edata');
	assert.ok(edataSec, 'kernel32.dll stub should contain .edata section');
	const view = new DataView(fullBytes.buffer, fullBytes.byteOffset, fullBytes.byteLength);
	const rawOff = edataSec[3];
	const numFuncs = view.getUint32(rawOff + 20, true);
	const numNames = view.getUint32(rawOff + 24, true);
	assert.ok(numFuncs >= kernel32.exports.length);
	assert.equal(numNames, kernel32.exports.length);

	// Bounded maxBytes materialization
	const slice = materializeVirtualPeBytes(kernel32, 2048);
	assert.equal(slice.byteLength, 2048);
	assert.equal(isPeBinary(slice), true);
});

test('5. readVirtualPeRange() returns exact MZ+PE headers and tail zero padding without full allocation', () => {
	const shell32 = registry.getEntry('shell32.dll');
	assert.ok(shell32);
	assert.ok(shell32.fileSize > 1_000_000, 'shell32.dll should be multi-MB');

	// Header read [0, 1024)
	const head = readVirtualPeRange(shell32, 0, 1024);
	assert.equal(head.byteLength, 1024);
	assert.equal(head[0], 0x4d); // 'M'
	assert.equal(head[1], 0x5a); // 'Z'
	const headView = new DataView(head.buffer, head.byteOffset, head.byteLength);
	const lfanew = headView.getUint32(0x3c, true);
	assert.equal(headView.getUint32(lfanew, true), 0x00004550); // 'PE\0\0'
	assert.equal(isPeBinary(head), true);

	// Tail read near exact fileSize (only allocates 64 bytes, not 8+ MB)
	const tail = readVirtualPeRange(shell32, shell32.fileSize - 64, 128);
	assert.equal(tail.byteLength, 64, 'must clamp at exact fileSize');
	assert.ok(tail.every((b) => b === 0), 'tail padding outside headers/.edata should be deterministic zero bytes');

	// Past EOF returns empty Uint8Array
	assert.equal(readVirtualPeRange(shell32, shell32.fileSize, 64).byteLength, 0);

	// Overlapping .edata read matches materializeVirtualPeBytes byte-for-byte
	const notepad = registry.getEntry('notepad.exe');
	assert.ok(notepad);
	const fullNotepad = materializeVirtualPeBytes(notepad);
	const partialNotepad = readVirtualPeRange(notepad, 64, 512);
	assert.deepEqual(partialNotepad, fullNotepad.subarray(64, 64 + 512));
});

test('6. O(1) lookup performance is well under 1 ms per lookup', () => {
	// Warm up JIT
	for (let i = 0; i < 100; i++) {
		registry.resolveExport('kernel32.dll', 'CreateFileW');
		registry.getImports('notepad.exe');
		registry.getEntry('WINDOWS/system32/calc.exe', 'winxp');
	}

	const iterations = 2000;
	const t0 = performance.now();
	for (let i = 0; i < iterations; i++) {
		const exp = registry.resolveExport('kernel32.dll', 'GetProcAddress');
		if (!exp) throw new Error('missing export');
		registry.getImports('notepad.exe');
		registry.getEntry('WINDOWS/system32/notepad.exe', 'winxp');
	}
	const elapsedMs = performance.now() - t0;
	const avgMs = elapsedMs / (iterations * 3);
	assert.ok(
		avgMs < 1.0,
		`expected < 1 ms per lookup, got ${avgMs.toFixed(5)} ms (${elapsedMs.toFixed(2)} ms total)`,
	);
});

test('7. Singleton registry helpers set/get/reset cleanly', () => {
	resetPeStubRegistry();
	setPeStubRegistry(registry);
	const winxpNotepad = registry.getByOsPath('winxp', 'WINDOWS/system32/notepad.exe');
	assert.ok(winxpNotepad, 'winxp notepad.exe should be indexed by osId:path');
	assert.equal(winxpNotepad.osId, 'winxp');
	assert.ok(winxpNotepad.versionInfo?.fileVersion);
	resetPeStubRegistry();
});
