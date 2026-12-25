import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { brotliCompressSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url.endsWith('.css')) {
			return { format: 'module', shortCircuit: true, source: 'export default "";' };
		}
		return next(url, context);
	},
});

const { VibeDosMachine } = await import('./vibeDos.ts');
const { VibeDosWorkerRuntime } = await import('./worker.ts');
const { CatalogExtentBlockDevice } = await import('./catalogExtentBlockDevice.ts');
const { trackXfwmInput, lastPointer } = await import('../dom/xfwmBehavior.ts');

test('1. VGA text mode renderDirtyFrame skips identical frames and reports narrow dirty scanline bands', (t) => {
	const vm = new VibeDosMachine();
	let now = 532;
	t.mock.method(performance, 'now', () => now);
	const target = new Uint8ClampedArray(720 * 400 * 4);

	// First frame renders the full 720x400 screen.
	const first = vm.renderDirtyFrame(target, true);
	assert.ok(first !== null);
	assert.equal(first.frame.width, 720);
	assert.equal(first.frame.height, 400);
	assert.equal(first.dirtyY0, 0);
	assert.equal(first.dirtyY1, 400);

	// Idle frame with no VRAM changes returns null (0 GPU uploads).
	const idle = vm.renderDirtyFrame(target, false, false);
	assert.equal(idle, null);

	// Writing the exact same byte to text VRAM marks vga.dirty=true,
	// but cell diffing detects 0 changed cells and skips the upload.
	const prevByte = vm.memory.ram[0xB8000];
	vm.memory.ram[0xB8000] = prevByte;
	vm.vga.dirty = true;
	const identical = vm.renderDirtyFrame(target, false, false);
	assert.ok(identical === null, 'identical VRAM should not redraw within a blink phase');

	// Changing a single character on row 5 produces only a 16px dirty band [80, 96).
	const row5Cell = 5 * 80 + 10;
	vm.memory.ram[0xB8000 + row5Cell * 2] = 0x41; // 'A'
	vm.memory.ram[0xB8000 + row5Cell * 2 + 1] = 0x1F; // bright white on blue
	vm.vga.dirty = true;
	const singleRow = vm.renderDirtyFrame(target, false, false);
	assert.ok(singleRow !== null);
	assert.equal(singleRow.dirtyY0, 80);
	assert.equal(singleRow.dirtyY1, 96);

	// Hide hardware cursor (CRTC reg 0x0A bit 5 = 0x20) and verify blink check returns null.
	vm.vga.out8(0x3D4, 0x0A);
	vm.vga.out8(0x3D5, 0x20);
	// Flush cursor hide once.
	vm.renderDirtyFrame(target, false, true);
	// Next blink check with hidden cursor and no blinking cells produces 0 uploads.
	now = 1065;
	const hiddenBlink = vm.renderDirtyFrame(target, false, true);
	assert.equal(hiddenBlink, null);
});

test('2. VGA planar mode 12h (640x480) propagates narrow dirty band and skips idle frames', () => {
	const vm = new VibeDosMachine();
	vm.vga.setMode(0x12);
	const target = new Uint8ClampedArray(640 * 480 * 4);

	const first = vm.renderDirtyFrame(target, true);
	assert.ok(first !== null);
	assert.equal(first.frame.width, 640);
	assert.equal(first.frame.height, 480);
	assert.equal(first.dirtyY0, 0);
	assert.equal(first.dirtyY1, 480);

	// Idle frame returns null.
	assert.equal(vm.renderDirtyFrame(target, false), null);

	// Write a single byte on scanline 100 (stride 80 bytes/row -> offset 8000).
	vm.vga.writeMem(0xA0000 + 8000, 0xFF);
	const partial = vm.renderDirtyFrame(target, false);
	assert.ok(partial !== null);
	assert.equal(partial.dirtyY0, 100);
	assert.equal(partial.dirtyY1, 101);
});

test('3. VibeDosWorkerRuntime transfers RGBA buffer zero-copy and skips redundant frames when idle', async () => {
	const posted = [];
	const runtime = new VibeDosWorkerRuntime((ev, transfer) => {
		posted.push({ ev, transfer });
	});

	// Non-shared ArrayBuffer buffers force the transferable RGBA path.
	const ramBuffer = new ArrayBuffer(2 * 1024 * 1024);
	const controlBuffer = new ArrayBuffer(4096);
	const videoBuffer = new ArrayBuffer(720 * 400 * 4);
	runtime.handleCommand({ type: 'init', ramBuffer, controlBuffer, videoBuffer });

	// Mount a tiny .COM that executes HLT in a tight loop (0xF4, 0xEB, 0xFD).
	runtime.handleCommand({
		type: 'mountFiles',
		drive: 'C',
		files: [{ path: 'IDLE.COM', data: new Uint8Array([0xF4, 0xEB, 0xFD]) }],
	});
	runtime.handleCommand({ type: 'runProgram', path: 'C:\\IDLE.COM' });

	// Explicit step publishes a frame and transfers its underlying ArrayBuffer.
	runtime.handleCommand({ type: 'step', cycles: 1000 });
	const frameMsgs = posted.filter((p) => p.ev.type === 'frame');
	assert.equal(frameMsgs.length, 1);
	assert.ok(frameMsgs[0].ev.rgba instanceof Uint8ClampedArray);
	assert.ok(Array.isArray(frameMsgs[0].transfer));
	assert.equal(frameMsgs[0].transfer.length, 1);
	assert.equal(frameMsgs[0].transfer[0], frameMsgs[0].ev.rgba.buffer);

	// Running start interval on an idle halted machine publishes 0 redundant frames.
	runtime.handleCommand({ type: 'start', cyclesPerTick: 1000 });
	await new Promise((r) => setTimeout(r, 65));
	runtime.handleCommand({ type: 'stop' });

	const frameMsgsAfterIdle = posted.filter((p) => p.ev.type === 'frame');
	assert.equal(frameMsgsAfterIdle.length, 1);
});

test('4. CatalogExtentBlockDevice deduplicates concurrent preloadPacks fetches and handles sparse dirty overlays', async () => {
	const pack0Raw = new Uint8Array(4096);
	pack0Raw.fill(0x5A);
	const pack1Raw = new Uint8Array(4096);
	pack1Raw.fill(0xA5);
	const pack0Br = new Uint8Array(brotliCompressSync(pack0Raw));
	const pack1Br = new Uint8Array(brotliCompressSync(pack1Raw));

	const dev = new CatalogExtentBlockDevice({
		totalSectors: 100,
		sectorSize: 512,
		packUrls: ['https://example.invalid/p0.vpack.br', 'https://example.invalid/p1.vpack.br'],
		extents: new Uint32Array([
			0, 8, 0, 0,
			8, 8, 1, 0,
		]),
	});

	const fetchCounts = new Map();
	const fetcher = async (url) => {
		fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1);
		await new Promise((r) => setTimeout(r, 15));
		return url.includes('p0') ? pack0Br : pack1Br;
	};

	// Launch three overlapping concurrent preloadPacks calls including duplicate IDs.
	await Promise.all([
		dev.preloadPacks(fetcher, [0, 0, 1]),
		dev.preloadPacks(fetcher, [0, 1]),
		dev.preloadPacks(fetcher, [1, 0]),
	]);

	assert.equal(fetchCounts.get('https://example.invalid/p0.vpack.br'), 1);
	assert.equal(fetchCounts.get('https://example.invalid/p1.vpack.br'), 1);
	assert.equal(dev.isPackLoaded(0), true);
	assert.equal(dev.isPackLoaded(1), true);

	// Sparse dirty sector overlay: write sector 10, then verify both clean and dirty ranges.
	const dirtySector = new Uint8Array(512).fill(0xCC);
	dev.writeSectors(10, dirtySector);

	const cleanBuf = dev.readSectors(0, 8);
	assert.equal(cleanBuf[0], 0x5A);
	assert.equal(cleanBuf[4095], 0x5A);

	const mixedBuf = dev.readSectors(8, 8);
	assert.equal(mixedBuf[0], 0xA5);
	assert.equal(mixedBuf[2 * 512], 0xCC);
	assert.equal(mixedBuf[3 * 512], 0xA5);

	// collectPackIdsForRange returns deduplicated pack IDs in disk order.
	assert.deepEqual(dev.collectPackIdsForRange(0, 16), [0, 1]);
});

test('5. trackXfwmInput updates pointer coordinates in-place with zero per-event allocations', () => {
	const listeners = new Map();
	const prevWindow = globalThis.window;
	const prevDocument = globalThis.document;
	globalThis.window = { innerWidth: 1280, innerHeight: 720 };
	globalThis.document = {
		addEventListener(type, fn) {
			listeners.set(type, fn);
		},
	};
	try {
		trackXfwmInput();
		const ref0 = lastPointer();
		assert.equal(ref0.x, 640);
		assert.equal(ref0.y, 360);

		const onMove = listeners.get('pointermove');
		assert.equal(typeof onMove, 'function');
		onMove({ clientX: 123, clientY: 456 });
		const ref1 = lastPointer();
		assert.strictEqual(ref1, ref0);
		assert.equal(ref1.x, 123);
		assert.equal(ref1.y, 456);
	} finally {
		globalThis.window = prevWindow;
		globalThis.document = prevDocument;
	}
});
