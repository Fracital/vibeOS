import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../ntoskrnl.ts');
const { X86HleKernel } = await import('./runner.ts');
const { TEB_ADDR } = await import('./memory.ts');
const {
	APP_SNAPSHOT_MAGIC,
	APP_SNAPSHOT_VERSION,
	captureAppSnapshot,
	decodeAppSnapshot,
	restoreAppSnapshot,
} = await import('./appSnapshot.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);

	function ensureParents(p) {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	}

	return {
		async readFile(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(path, data) {
			ensureParents(path);
			files.set(path, enc.encode(data));
		},
		async readFileBytes(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async writeFileBytes(path, data) {
			ensureParents(path);
			files.set(path, new Uint8Array(data));
		},
		async readdir(path) {
			if (!dirs.has(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			const prefix = path === '/' ? '/' : path + '/';
			const names = new Set();
			for (const d of dirs) {
				if (d !== path && d.startsWith(prefix)) {
					const seg = d.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const seg = f.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			return [...names];
		},
		async mkdir(path, opts) {
			if (opts?.recursive) ensureParents(path);
			dirs.add(path);
		},
		async rm(path) {
			files.delete(path);
			dirs.delete(path);
		},
		async unlink(path) {
			files.delete(path);
		},
		async stat(path) {
			if (dirs.has(path)) return { size: 0, isDirectory: true, isFile: false, mtime: Date.now() };
			const b = files.get(path);
			if (b) return { size: b.byteLength, isDirectory: false, isFile: true, mtime: Date.now() };
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
		},
		async exists(path) {
			return files.has(path) || dirs.has(path);
		},
	};
}

test('captureAppSnapshot and restoreAppSnapshot preserve CPU, sparse memory, heap, TLS, HWND tree, and bitmaps', async () => {
	const fs1 = createMemoryFs();
	const nt1 = new NtKernel(fs1);
	await nt1.init();

	const hle1 = new X86HleKernel({
		kernel: nt1,
		commandLine: 'C:\\Apps\\Demo\\demo.exe',
		compatProfile: 'win2k',
		memoryMb: 16,
		maxMemoryMb: 64,
	});

	// Populate CPU registers, x87, MMX, XMM, and flags.
	hle1.cpu.regs[0] = 0x11223344; // EAX
	hle1.cpu.regs[1] = 0x55667788; // ECX
	hle1.cpu.regs[4] = 0x001f_e800; // ESP
	hle1.cpu.eip = 0x0040_1234;
	hle1.cpu.eflags = 0x0000_0246;
	hle1.cpu.st[0] = 3.141592653589793;
	hle1.cpu.fpuTop = 2;
	hle1.cpu.mmU8[0] = 0xaa;
	hle1.cpu.mmU8[63] = 0x55;
	hle1.cpu.xmmU8[0] = 0xde;
	hle1.cpu.xmmU8[127] = 0xad;
	hle1.cpu.instructionCount = 42_000;

	// Write a tiny x86 code sequence (INC EAX; ADD EAX, ECX; HLT) at EIP so we can resume after restore.
	hle1.mem.writeBytes(0x0040_1234, new Uint8Array([0x40, 0x01, 0xc8, 0xf4]));

	// Allocate heap block and write payload + TEB lastError.
	const heapPtr = hle1.mem.heapAlloc(256, true);
	assert.ok(heapPtr > 0);
	hle1.mem.writeBytes(heapPtr, enc.encode('warm-snapshot-heap-payload'));
	hle1.mem.writeU32(TEB_ADDR + 0x34, 87); // ERROR_INVALID_PARAMETER

	// Populate Win32 window + RGBA surface + TLS + GDI bitmap.
	const w32 = hle1.win32;
	w32.tlsSlots.set(3, 0xdeadbeef);
	const surfacePixels = new Uint8ClampedArray(4 * 4 * 4);
	surfacePixels[0] = 0x12;
	surfacePixels[1] = 0x34;
	surfacePixels[2] = 0x56;
	surfacePixels[3] = 0xff;
	w32.windows.set(0x0001_0010, {
		hwnd: 0x0001_0010,
		parentHwnd: 0,
		ownerHwnd: 0,
		className: 'DemoMainClass',
		text: 'Demo Warm App',
		style: 0x10cf_0000,
		exStyle: 0,
		x: 40,
		y: 50,
		width: 640,
		height: 480,
		rect: { left: 40, top: 50, right: 680, bottom: 530 },
		clientRect: { left: 0, top: 0, right: 640, bottom: 480 },
		visible: true,
		enabled: true,
		wndProc: 0x0040_2000,
		menuHandle: 0,
		controlId: 0,
		children: [],
		surface: { width: 4, height: 4, rgba: surfacePixels, dirty: true },
		framebuffer: surfacePixels,
	});
	w32.activeHwnd = 0x0001_0010;
	w32.focusHwnd = 0x0001_0010;
	w32.waitingForMessage = true;

	const gdiBmpPixels = new Uint8ClampedArray(2 * 2 * 4);
	gdiBmpPixels.fill(0x7f);
	w32.gdi.objects.set(0x0003_0105, {
		handle: 0x0003_0105,
		kind: 'bitmap',
		bpp: 32,
		surface: { width: 2, height: 2, rgba: gdiBmpPixels, dirty: false },
		stock: false,
	});

	// Capture, Brotli compress, then decode.
	const captured = captureAppSnapshot(hle1, {
		appId: 'demo-app',
		osId: 'win2k',
		versionId: 'win2k-1.0',
		previewUrl: 'https://pages.eli.gift/vibedos/catalogs/apps/previews/demo-app.png',
	});

	assert.equal(dec.decode(captured.bytes.subarray(0, 8)), APP_SNAPSHOT_MAGIC);
	assert.equal(captured.header.version, APP_SNAPSHOT_VERSION);
	assert.equal(captured.header.windowTitle, 'Demo Warm App');
	assert.equal(captured.header.width, 640);
	assert.equal(captured.header.height, 480);
	assert.equal(captured.header.hwndCount, 1);
	assert.equal(captured.header.surfaceCount, 1);
	assert.equal(captured.header.bitmaps.length, 2);

	const compressed = new Uint8Array(brotliCompressSync(captured.bytes));
	assert.ok(compressed.byteLength < captured.bytes.byteLength);

	const decoded = decodeAppSnapshot(compressed, (b) => new Uint8Array(brotliDecompressSync(b)));
	assert.equal(decoded.header.appId, 'demo-app');
	assert.equal(decoded.header.windowTitle, 'Demo Warm App');

	// Restore into a fresh X86HleKernel instance and verify callbacks fire.
	const fs2 = createMemoryFs();
	const nt2 = new NtKernel(fs2);
	await nt2.init();

	let emittedTree = null;
	const emittedFramebuffers = [];
	const hle2 = new X86HleKernel({
		kernel: nt2,
		commandLine: 'C:\\Apps\\Demo\\demo.exe',
		compatProfile: 'win2k',
		memoryMb: 16,
		maxMemoryMb: 64,
		callbacks: {
			onWindowTreeUpdate: (tree) => {
				emittedTree = tree;
			},
			onFramebufferUpdate: (hwnd, width, height, rgba) => {
				emittedFramebuffers.push({ hwnd, width, height, firstByte: rgba[0], secondByte: rgba[1] });
			},
		},
	});

	restoreAppSnapshot(hle2, decoded);

	// Verify CPU state.
	assert.equal(hle2.cpu.regs[0], 0x11223344);
	assert.equal(hle2.cpu.regs[1], 0x55667788);
	assert.equal(hle2.cpu.regs[4], 0x001f_e800);
	assert.equal(hle2.cpu.eip, 0x0040_1234);
	assert.equal(hle2.cpu.eflags, 0x0000_0246);
	assert.equal(hle2.cpu.st[0], 3.141592653589793);
	assert.equal(hle2.cpu.fpuTop, 2);
	assert.equal(hle2.cpu.mmU8[0], 0xaa);
	assert.equal(hle2.cpu.mmU8[63], 0x55);
	assert.equal(hle2.cpu.xmmU8[0], 0xde);
	assert.equal(hle2.cpu.xmmU8[127], 0xad);

	// Verify memory, heap, and TEB lastError.
	const restoredStr = dec.decode(hle2.mem.readBytes(heapPtr, 26));
	assert.equal(restoredStr, 'warm-snapshot-heap-payload');
	assert.equal(hle2.mem.readU32(TEB_ADDR + 0x34), 87);

	// Verify Win32 state, TLS, window tree, and bitmaps.
	assert.equal(hle2.win32.tlsSlots.get(3), 0xdeadbeef);
	assert.ok(emittedTree);
	assert.equal(emittedTree.windows.length, 1);
	assert.equal(emittedTree.windows[0].text, 'Demo Warm App');
	assert.equal(emittedTree.windows[0].rect.right - emittedTree.windows[0].rect.left, 640);
	assert.equal(emittedTree.windows[0].rect.bottom - emittedTree.windows[0].rect.top, 480);
	assert.equal(emittedFramebuffers.length, 1);
	assert.equal(emittedFramebuffers[0].hwnd, 0x0001_0010);
	assert.equal(emittedFramebuffers[0].firstByte, 0x12);
	assert.equal(emittedFramebuffers[0].secondByte, 0x34);

	const restoredGdiBmp = hle2.win32.gdi.objects.get(0x0003_0105);
	assert.ok(restoredGdiBmp);
	assert.equal(restoredGdiBmp.surface.rgba[0], 0x7f);
	const restoredWin = hle2.win32.windows.get(0x0001_0010);
	assert.ok(restoredWin);
	assert.equal(restoredWin.surface.rgba[0], 0x12);
	assert.equal(restoredWin.framebuffer[1], 0x34);

	// Verify CPU can resume execution cleanly from restored EIP!
	hle2.cpu.step(); // INC EAX
	hle2.cpu.step(); // ADD EAX, ECX
	hle2.cpu.step(); // HLT
	assert.equal(hle2.cpu.regs[0], (0x11223344 + 1 + 0x55667788) >>> 0);
	assert.equal(hle2.cpu.halted, true);
});
