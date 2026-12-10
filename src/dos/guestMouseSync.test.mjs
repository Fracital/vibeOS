import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	GuestKernelMouseSync,
	SANDBOXP_MOUSE_OFFSET,
	detectGuestKernelMouse,
	hasSandboXpMouseBuffer,
	readSandboXpMouseCoords,
	writeSandboXpMouseCoords,
} = await import('./guestMouseSync.ts');
const { VibeDosMachine, inspectVibeDosSnapshot } = await import('./vibeDos.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATES_DIR = path.resolve(__dirname, '../../public/vibedos-states');

function writeI16(ram, off, val) {
	const v = val & 0xffff;
	ram[off] = v & 0xff;
	ram[off + 1] = (v >> 8) & 0xff;
}

function readI16(ram, off) {
	const v = ram[off] | (ram[off + 1] << 8);
	return v >= 0x8000 ? v - 0x10000 : v;
}

function writeI32(ram, off, val) {
	const v = val | 0;
	ram[off] = v & 0xff;
	ram[off + 1] = (v >>> 8) & 0xff;
	ram[off + 2] = (v >>> 16) & 0xff;
	ram[off + 3] = (v >>> 24) & 0xff;
}

function readI32(ram, off) {
	return (ram[off] | (ram[off + 1] << 8) | (ram[off + 2] << 16) | (ram[off + 3] << 24)) | 0;
}

function buildWin16UserRam(size, addr, w, h, x, y) {
	const ram = new Uint8Array(size);
	const prefix = [0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
	for (let i = 0; i < prefix.length; i++) {
		ram[addr - 10 + i] = prefix[i];
	}
	writeI16(ram, addr, x);
	writeI16(ram, addr + 2, y);
	writeI16(ram, addr + 4, x);
	writeI16(ram, addr + 6, y);
	writeI16(ram, addr + 8, 0);
	writeI16(ram, addr + 10, 0);
	writeI16(ram, addr + 12, w);
	writeI16(ram, addr + 14, h);
	return ram;
}

function buildWinNt32kRam(size, addr, w, h, x, y) {
	const ram = new Uint8Array(size);
	writeI32(ram, addr - 16, w);
	writeI32(ram, addr - 12, h);
	writeI32(ram, addr - 8, 0);
	writeI32(ram, addr - 4, 0);
	writeI32(ram, addr, x);
	writeI32(ram, addr + 4, y);
	const mask = [0x00, 0x80, 0xc0, 0xe0, 0xf0, 0xf8, 0xfc, 0xfe];
	for (let i = 0; i < mask.length; i++) {
		ram[addr + 24 + i] = mask[i];
	}
	return ram;
}

function diffFrames(f1, f2) {
	let count = 0;
	for (let i = 0; i < f1.rgba.length; i += 4) {
		if (
			f1.rgba[i] !== f2.rgba[i] ||
			f1.rgba[i + 1] !== f2.rgba[i + 1] ||
			f1.rgba[i + 2] !== f2.rgba[i + 2]
		) {
			count++;
		}
	}
	return count;
}

function loadSnapshotMachine(name) {
	const filePath = path.join(STATES_DIR, `${name}.vds.br`);
	if (!fs.existsSync(filePath)) return null;
	const raw = new Uint8Array(zlib.brotliDecompressSync(fs.readFileSync(filePath)));
	const summary = inspectVibeDosSnapshot(raw);
	const memMb = Math.max(16, Math.ceil(summary.ramSize / (1024 * 1024)));
	const vm = new VibeDosMachine({ memoryMb: memMb });
	vm.restoreState(raw);
	return vm;
}

test('1. SandboXP direct-RAM detection, coordinate writes, and button edge packets', () => {
	const ram = new Uint8Array(SANDBOXP_MOUSE_OFFSET + 64);
	assert.equal(hasSandboXpMouseBuffer(ram), false);

	writeSandboXpMouseCoords(ram, 400, 300);
	assert.equal(hasSandboXpMouseBuffer(ram), true);
	assert.deepEqual(readSandboXpMouseCoords(ram), { x: 400, y: 300 });

	const deltas = [];
	const machine = {
		memory: { ram },
		cpu: { halted: false },
		getScreenSize: () => ({ width: 800, height: 600 }),
		moveMouseDelta: (dx, dy, buttons) => deltas.push({ dx, dy, buttons }),
	};

	const sync = new GuestKernelMouseSync({ scanIntervalMs: 0 });
	assert.equal(sync.apply(machine, 123, 234, 0), true);
	assert.equal(sync.getTarget()?.kind, 'sandboxp');
	assert.deepEqual(readSandboXpMouseCoords(ram), { x: 123, y: 234 });
	assert.equal(deltas.length, 0);

	assert.equal(sync.apply(machine, 456, 321, 1), true);
	assert.deepEqual(readSandboXpMouseCoords(ram), { x: 456, y: 321 });
	assert.deepEqual(deltas, [{ dx: 0, dy: 0, buttons: 1 }]);
});

test('2. Relocated Win16 USER.EXE and WinNT win32k detection, ClipCursor tolerance, and invalidation', () => {
	// Arbitrary odd address not in KNOWN_WIN16_USER_OFFSETS
	const win16Addr = 0x00051235;
	const ram16 = buildWin16UserRam(0x100000, win16Addr, 800, 600, 400, 300);
	const sync16 = new GuestKernelMouseSync({ scanIntervalMs: 0 });
	const found16 = sync16.detect(ram16, 800, 600, true);
	assert.deepEqual(found16, { kind: 'win16-user', addr: win16Addr, screenWidth: 800, screenHeight: 600 });

	// Narrowing rcCursorClip via ClipCursor() keeps existing lock valid
	writeI16(ram16, win16Addr + 8, 50);
	writeI16(ram16, win16Addr + 10, 40);
	writeI16(ram16, win16Addr + 12, 500);
	writeI16(ram16, win16Addr + 14, 400);
	assert.equal(sync16.detect(ram16, 800, 600)?.addr, win16Addr);

	// Corrupting the 10-byte prefix (e.g. guest reboot) invalidates lock immediately
	ram16[win16Addr - 10] = 0xff;
	assert.equal(sync16.detect(ram16, 800, 600, true), null);
	assert.equal(sync16.isActive(), false);

	// Arbitrary 4-byte-aligned address not in KNOWN_WINNT_WIN32K_OFFSETS
	const ntAddr = 0x00123450;
	const ramNt = buildWinNt32kRam(0x200000, ntAddr, 1024, 768, 512, 384);
	const foundNt = detectGuestKernelMouse(ramNt, 1024, 768);
	assert.deepEqual(foundNt, { kind: 'winnt-win32k', addr: ntAddr, screenWidth: 1024, screenHeight: 768 });

	// Resolution mismatch rejects stale NT target
	assert.equal(detectGuestKernelMouse(ramNt, 640, 480), null);
});

test('3. Rapid move coalescing avoids duplicate nudge overshoot and handles (0, 0) edge', () => {
	const addr = 0x00026995;
	const ram = buildWin16UserRam(0x40000, addr, 640, 480, 320, 240);
	const deltas = [];
	const machine = {
		memory: { ram },
		cpu: { halted: true },
		getScreenSize: () => ({ width: 640, height: 480 }),
		moveMouseDelta: (dx, dy, buttons) => {
			deltas.push({ dx, dy, buttons });
			machine.cpu.halted = false;
		},
	};

	const sync = new GuestKernelMouseSync({ scanIntervalMs: 0 });

	// Three rapid host moves before the guest ISR drains the first (+1, 0) packet
	assert.equal(sync.apply(machine, 100, 150, 0), true);
	assert.equal(sync.apply(machine, 120, 180, 0), true);
	assert.equal(sync.apply(machine, 123, 234, 0), true);
	assert.deepEqual(deltas, [{ dx: 1, dy: 0, buttons: 0 }]);
	assert.equal(readI16(ram, addr), 122);
	assert.equal(readI16(ram, addr + 2), 234);

	// Simulate guest ISR applying the single queued (+1, 0) packet -> exact (123, 234)
	writeI16(ram, addr, readI16(ram, addr) + deltas[0].dx);
	assert.deepEqual(sync.readCursor(ram), { x: 123, y: 234 });

	// Left edge (0, 0) uses (-1, 0) nudge from preX = 1
	deltas.length = 0;
	assert.equal(sync.apply(machine, 0, 0, 0), true);
	assert.deepEqual(deltas, [{ dx: -1, dy: 0, buttons: 0 }]);
	assert.equal(readI16(ram, addr), 1);
	assert.equal(readI16(ram, addr + 2), 0);
	writeI16(ram, addr, readI16(ram, addr) + deltas[0].dx);
	assert.deepEqual(sync.readCursor(ram), { x: 0, y: 0 });
});

test('4. Snapshot detection finds exact kernel cursor addresses across Windows snapshots with zero DOS false positives', () => {
	const expectedWindows = [
		{ name: 'win101', kind: 'win16-user', addr: 0x00026995 },
		{ name: 'win203', kind: 'win16-user', addr: 0x0002cb8d },
		{ name: 'win30', kind: 'win16-user', addr: 0x0003437d },
		{ name: 'win31', kind: 'win16-user', addr: 0x00045737 },
		{ name: 'win95', kind: 'win16-user', addr: 0x011d90d4 },
		{ name: 'win98', kind: 'win16-user', addr: 0x0044f596 },
		{ name: 'winme', kind: 'win16-user', addr: 0x01e1a596 },
		{ name: 'win2k', kind: 'winnt-win32k', addr: 0x039c39e8 },
	];

	let foundCount = 0;
	for (const entry of expectedWindows) {
		const vm = loadSnapshotMachine(entry.name);
		if (!vm) continue;
		const scr = vm.getScreenSize();
		const target = detectGuestKernelMouse(vm.memory.ram, scr.width, scr.height);
		assert.ok(target, `${entry.name}: must detect kernel cursor`);
		assert.equal(target.kind, entry.kind, `${entry.name}: expected kind ${entry.kind}`);
		assert.equal(target.addr, entry.addr, `${entry.name}: expected addr 0x${entry.addr.toString(16)}`);
		foundCount++;
	}
	assert.ok(foundCount >= 4, `expected at least 4 Windows snapshots, tested ${foundCount}`);

	for (const dosName of ['freedos', 'msdos', 'drdos']) {
		const vm = loadSnapshotMachine(dosName);
		if (!vm) continue;
		const scr = vm.getScreenSize();
		const target = detectGuestKernelMouse(vm.memory.ram, scr.width, scr.height);
		assert.equal(target, null, `${dosName}: must not produce a false positive`);
	}
});

test('5. Live snapshot verification: exact pixel cursor sync on win101, win203, win30, win31, win98, and win2k', () => {
	const liveTargets = [
		{ name: 'win101', points: [[123, 234], [456, 300], [0, 0], [639, 349]] },
		{ name: 'win203', points: [[123, 234], [456, 321], [0, 0], [639, 479]] },
		{ name: 'win30', points: [[123, 234], [456, 321], [0, 0], [639, 479]] },
		{ name: 'win31', points: [[123, 234], [456, 321], [0, 0], [1023, 767]] },
		{ name: 'win98', points: [[123, 234], [456, 321], [25, 450], [639, 479]], stepCycles: 250_000, stepFrames: 40 },
		{ name: 'win2k', points: [[123, 234], [456, 321], [0, 0], [639, 479]] },
	];

	let verified = 0;
	for (const spec of liveTargets) {
		const vm = loadSnapshotMachine(spec.name);
		if (!vm) continue;

		const cycles = spec.stepCycles ?? 50_000;
		const frames = spec.stepFrames ?? 25;
		const step = (n) => {
			for (let i = 0; i < n; i++) {
				vm.inPortMouse.tick();
				vm.stepFrame(cycles);
			}
		};

		step(10);
		const sync = new GuestKernelMouseSync({ scanIntervalMs: 0 });
		sync.detect(vm.memory.ram, vm.getScreenSize().width, vm.getScreenSize().height, true);

		// Verify relative mouse movement also moves the guest cursor
		const relBefore = sync.readCursor(vm.memory.ram);
		vm.moveMouseDelta(4, 4, 0);
		step(frames);
		const relAfter = sync.readCursor(vm.memory.ram);
		assert.ok(
			relBefore && relAfter && (relAfter.x !== relBefore.x || relAfter.y !== relBefore.y),
			`${spec.name}: relative moveMouseDelta must move guest cursor (${JSON.stringify(relBefore)} -> ${JSON.stringify(relAfter)})`,
		);

		for (const [tx, ty] of spec.points) {
			const beforeFrame = {
				width: vm.getScreenSize().width,
				height: vm.getScreenSize().height,
				rgba: new Uint8Array(vm.renderFrame().rgba),
			};

			assert.equal(sync.apply(vm, tx, ty, 0), true, `${spec.name}: apply(${tx}, ${ty}) must succeed`);
			step(frames);

			const pos = sync.readCursor(vm.memory.ram);
			assert.deepEqual(
				pos,
				{ x: tx, y: ty },
				`${spec.name}: kernel cursor must land on exact (${tx}, ${ty}), got ${JSON.stringify(pos)}`,
			);

			const afterFrame = vm.renderFrame();
			assert.ok(
				diffFrames(beforeFrame, afterFrame) > 0,
				`${spec.name}: framebuffer must redraw cursor after moving to (${tx}, ${ty})`,
			);
		}
		verified++;
	}

	assert.ok(verified >= 4, `expected at least 4 live snapshots verified, got ${verified}`);
});
