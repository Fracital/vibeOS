import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { GdiEngine, SRCCOPY, createSurface } = await import('./gdi.ts');
const { Win32ThreadManager } = await import('./threading.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { X86HleKernel } = await import('./runner.ts');

function createMemFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	return {
		async exists(p) { return dirs.has(p) || files.has(p); },
		async isDirectory(p) { return dirs.has(p); },
		async stat(p) {
			if (dirs.has(p)) return { size: 0, mtime: 0, isDirectory: () => true, isFile: () => false };
			const b = files.get(p);
			if (b) return { size: b.byteLength, mtime: 0, isDirectory: () => false, isFile: () => true };
			throw new Error(`ENOENT: ${p}`);
		},
		async mkdir(p) { dirs.add(p); },
		async readdir() { return []; },
		async readFileBytes(p) { return files.get(p); },
		async readFile(p) { return new TextDecoder().decode(files.get(p)); },
		async writeFileBytes(p, d) { files.set(p, new Uint8Array(d)); },
		async writeFile(p, s) { files.set(p, new TextEncoder().encode(s)); },
		async rm(p) { files.delete(p); dirs.delete(p); },
		async rename(a, b) { files.set(b, files.get(a)); files.delete(a); },
	};
}

test('bitBltFromDibDirect matches syncDibSection+bitBlt pixel-for-pixel (top-down, bottom-up, sub-rect) and meets 1440x900 budget', () => {
	const mem = new GuestMemory(32, 64);
	const gdi = new GdiEngine();
	const w = 64;
	const h = 48;

	for (const topDown of [true, false]) {
		const dibBits = mem.heapAlloc(w * h * 4, true);
		// Fill BGRX test pattern with alpha=0x00 to verify opaque 0xFF forcing on window DC
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				const off = dibBits + (y * w + x) * 4;
				mem.u8[off + 0] = (x * 3) & 0xff; // B
				mem.u8[off + 1] = (y * 5) & 0xff; // G
				mem.u8[off + 2] = ((x + y) * 2) & 0xff; // R
				mem.u8[off + 3] = 0x00; // X
			}
		}

		const srcDc = gdi.createCompatibleDc(0);
		const hbm = gdi.createBitmapFromSurface(createSurface(w, h, 0), 32, dibBits, undefined, topDown);
		gdi.selectObject(srcDc, hbm);

		const winSurfDirect = createSurface(w, h, 0x00112233);
		const winDcDirect = gdi.createWindowDc(0x1000, winSurfDirect);

		const winSurfRef = createSurface(w, h, 0x00112233);
		const winDcRef = gdi.createWindowDc(0x1004, winSurfRef);

		// Sub-rect blit (10, 8, 30x24) from (6, 4)
		const directRes = gdi.bitBltFromDibDirect(winDcDirect, 10, 8, 30, 24, srcDc, 6, 4, SRCCOPY, mem);
		assert.equal(directRes, true);
		assert.equal(winSurfDirect.dirty, true);

		gdi.syncDibSection(srcDc, mem);
		gdi.bitBlt(winDcRef, 10, 8, 30, 24, srcDc, 6, 4, SRCCOPY);

		assert.deepEqual(winSurfDirect.rgba, winSurfRef.rgba, `pixel parity failed for topDown=${topDown}`);
		gdi.deleteDc(winDcDirect);
		gdi.deleteDc(winDcRef);
		gdi.deleteDc(srcDc);
		gdi.deleteObject(hbm);
		mem.heapFree(dibBits);
	}

	// Throughput guard: 15 full 1440x900 blits must stay well under 150ms (was 124ms before 1-pass direct blit)
	const bw = 1440;
	const bh = 900;
	const bigBits = mem.heapAlloc(bw * bh * 4, false);
	const srcDc = gdi.createCompatibleDc(0);
	const hbm = gdi.createBitmapFromSurface(createSurface(bw, bh, 0), 32, bigBits, undefined, true);
	gdi.selectObject(srcDc, hbm);
	const dstSurf = createSurface(bw, bh, 0);
	const dstDc = gdi.createWindowDc(0x2000, dstSurf);

	// Warmup
	gdi.bitBltFromDibDirect(dstDc, 0, 0, bw, bh, srcDc, 0, 0, SRCCOPY, mem);

	const t0 = performance.now();
	for (let i = 0; i < 15; i++) {
		const ok = gdi.bitBltFromDibDirect(dstDc, 0, 0, bw, bh, srcDc, 0, 0, SRCCOPY, mem);
		assert.equal(ok, true);
	}
	const elapsedMs = performance.now() - t0;
	assert.ok(elapsedMs < 150, `15x 1440x900 bitBltFromDibDirect took ${elapsedMs.toFixed(1)}ms (budget < 150ms)`);
});

test('syncDibSection sub-rect decodes only the requested region', () => {
	const mem = new GuestMemory(16, 32);
	const gdi = new GdiEngine();
	const w = 64;
	const h = 64;
	const dibBits = mem.heapAlloc(w * h * 4, true);
	// Fill entire DIB with red (BGRX: 00 00 FF FF)
	for (let i = 0; i < w * h; i++) {
		mem.u32[(dibBits >>> 2) + i] = 0xffff0000;
	}
	const srcDc = gdi.createCompatibleDc(0);
	const hbm = gdi.createBitmapFromSurface(createSurface(w, h, 0), 32, dibBits, undefined, true);
	gdi.selectObject(srcDc, hbm);

	// Decode only (16, 16, 8, 8)
	gdi.syncDibSection(srcDc, mem, 16, 16, 8, 8);
	const obj = gdi.getObject(hbm);
	assert.ok(obj && obj.kind === 'bitmap');
	const u32 = new Uint32Array(obj.surface.rgba.buffer);
	// Inside sub-rect: RGBA red = 0xff0000ff
	assert.equal(u32[16 * w + 16], 0xff0000ff);
	// Outside sub-rect: still untouched opaque black (0xff000000)
	assert.equal(u32[0], 0xff000000);
	assert.equal(u32[15 * w + 15], 0xff000000);
});

test('InvalidateRect coalesces WM_PAINT without flooding messageQueue or emitting unpainted framebuffers', async () => {
	const nt = new NtKernel(createMemFs());
	await nt.init();
	let fbEmits = 0;
	const k = new X86HleKernel({
		kernel: nt,
		jitTiering: 'interp-only',
		memoryMb: 16,
		maxMemoryMb: 32,
		callbacks: {
			onFramebufferUpdate() {
				fbEmits++;
			},
		},
	});

	// Create a visible top-level window via CreateWindowExA
	const createThunk = k.imports.register('user32.dll', 'CreateWindowExA').thunkAddr;
	const clsPtr = k.mem.allocStaticStringA('STATIC');
	const titlePtr = k.mem.allocStaticStringA('Test');
	const callStdcall = async (thunk, args) => {
		const sp = (k.cpu.esp - (args.length + 1) * 4) >>> 0;
		k.cpu.esp = sp;
		k.mem.writeU32(sp, 0xdeadbeef);
		for (let i = 0; i < args.length; i++) {
			k.mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		}
		await k.win32.dispatch(k.cpu, thunk);
		return k.cpu.eax >>> 0;
	};
	const hwnd = await callStdcall(createThunk, [0, clsPtr, titlePtr, 0x10cf0000, 0, 0, 100, 100, 0, 0, 0, 0]);
	const win = k.win32.getWindow(hwnd);
	assert.ok(win);
	win.dirty = false;
	win.surface.dirty = false;
	win.needsPaint = false;
	fbEmits = 0;

	const invThunk = k.imports.register('user32.dll', 'InvalidateRect').thunkAddr;
	const qBefore = k.win32.messageQueue.length;
	for (let i = 0; i < 20; i++) {
		await callStdcall(invThunk, [hwnd, 0, 1]);
	}
	assert.equal(k.win32.messageQueue.length, qBefore, 'InvalidateRect must not push duplicate WM_PAINT onto messageQueue');
	assert.equal(win.needsPaint, true, 'InvalidateRect must set needsPaint=true');
	assert.equal(win.dirty, false, 'InvalidateRect must not mark framebuffer dirty before pixels are painted');
	assert.equal(fbEmits, 0, 'InvalidateRect must not emit unchanged framebuffers');
});

test('cooperative thread wait-backoff allows idle sleep and wakes immediately on sync signals', () => {
	const mem = new GuestMemory(8, 16);
	const tm = new Win32ThreadManager(mem);
	const mainTid = tm.getCurrentTid();
	const created = tm.createThread(0x401000, 0, 0, 0);
	assert.ok(created);

	const now = 1000;
	assert.equal(tm.getNextCooperativeWakeDelayMs(mainTid, null, now), -1);
	assert.equal(tm.getRunnableCooperativeThreads(mainTid, now).length, 1);

	tm.markCooperativeWaitBlocked(created.tid, 80, now);
	assert.equal(tm.getRunnableCooperativeThreads(mainTid, now + 10).length, 0);
	const delay = tm.getNextCooperativeWakeDelayMs(mainTid, null, now + 10);
	assert.equal(delay, 70, 'blocked cooperative thread should yield positive idle sleep delay');

	// Signaling an event must wake cooperative threads immediately with zero latency
	const hEvent = tm.createEvent(true, false, null);
	tm.setEvent(hEvent);
	assert.equal(tm.getNextCooperativeWakeDelayMs(mainTid, null, now + 10), -1);
	assert.equal(tm.getRunnableCooperativeThreads(mainTid, now + 10).length, 1);
});
