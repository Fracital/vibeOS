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
	findXpBallisticsBlocks,
	hasSandboXpMouseBuffer,
	isXpBallisticsBlock,
	linearizeXpBallistics,
	readSandboXpMouseCoords,
	writeSandboXpMouseCoords,
	xpMouseSensitivityFactor,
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
		{ name: 'win30', kind: 'win16-user', addr: 0x0003403d },
		{ name: 'win31', kind: 'win16-user', addr: 0x00045737 },
		{ name: 'win95', kind: 'win16-user', addr: 0x011d00d4 },
		{ name: 'win98', kind: 'win16-user', addr: 0x004ae596 },
		{ name: 'winme', kind: 'win16-user', addr: 0x01e1a596 },
		{ name: 'win2k', kind: 'winnt-win32k', addr: 0x039c39e8 },
		{ name: 'winnt4', kind: 'winnt4-user', addr: 0x0193b660 },
		{ name: 'winxp', kind: 'winxp-win32k', addr: 0x041d3a38 },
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

test('5. Live snapshot verification: exact pixel cursor sync on win101, win203, win30, win31, win98, winnt4 and winxp', () => {
	const liveTargets = [
		{ name: 'win101', points: [[123, 234], [456, 300], [0, 0], [639, 349]] },
		{ name: 'win203', points: [[123, 234], [456, 321], [0, 0], [639, 479]] },
		{ name: 'win30', points: [[123, 234], [456, 321], [0, 0], [639, 479]], blankGuestCursor: true },
		{ name: 'win31', points: [[123, 234], [456, 321], [0, 0], [1023, 767]], blankGuestCursor: true },
		{ name: 'win98', points: [[123, 234], [456, 321], [25, 450], [639, 479]], stepCycles: 250_000, stepFrames: 40, blankGuestCursor: true },
		{ name: 'win2k', points: [[123, 234], [456, 321], [0, 0], [639, 479]] },
		{ name: 'winnt4', points: [[123, 234], [456, 321], [0, 0], [1023, 767]], stepCycles: 100_000, stepFrames: 60, blankGuestCursor: true },
		// The shipped XP snapshot uses blank system cursors on disk so only the host cursor draws.
		{ name: 'winxp', points: [[123, 234], [456, 321], [0, 0], [799, 599]], stepCycles: 100_000, stepFrames: 60, blankGuestCursor: true },
	];

	let verified = 0;
	for (const spec of liveTargets) {
		const vm = loadSnapshotMachine(spec.name);
		if (!vm) continue;
		// the frame check needs the guest's own cursor in the framebuffer: XP's display driver
		// uses the SVGA hardware cursor, which the machine composites only while the host does
		// not draw the cursor itself
		vm.setHostDomCursorActive(false);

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

			if (!spec.blankGuestCursor) {
				const afterFrame = vm.renderFrame();
				assert.ok(
					diffFrames(beforeFrame, afterFrame) > 0,
					`${spec.name}: framebuffer must redraw cursor after moving to (${tx}, ${ty})`,
				);
			}
		}
		verified++;
	}

	assert.ok(verified >= 4, `expected at least 4 live snapshots verified, got ${verified}`);
});

// Layouts below are copied from the stock snapshots (dumped 2026-12-11) and placed at
// addresses no known-offset table lists, so only the signature scans can find them.
function buildWinNt4UserRam(size, addr, x, y, variant = 'nt4') {
	const ram = new Uint8Array(size);
	writeI32(ram, addr - 44, 0x52);
	writeI32(ram, addr - 40, 1000);
	writeI32(ram, addr - 36, 1000);
	writeI32(ram, addr - 32, 500);
	writeI32(ram, addr - 12, 2);
	writeI32(ram, addr - 8, 300000);
	if (variant === 'nt351') {
		writeI32(ram, addr - 24, 0x003c0bd0);
		writeI32(ram, addr - 20, 0x11);
	} else {
		writeI32(ram, addr - 4, 0xe121f108 | 0);
		writeI32(ram, addr + 12, 0xa0250000 | 0);
		writeI32(ram, addr + 20, 0xa0000000 | 0);
	}
	writeI32(ram, addr, x);
	writeI32(ram, addr + 4, y);
	return ram;
}

function buildWinNt31GpsiRam(size, addr, w, h, x, y) {
	const ram = new Uint8Array(size);
	writeI32(ram, addr - 260, w);
	writeI32(ram, addr - 256, h);
	writeI32(ram, addr - 252, 17);
	writeI32(ram, addr - 248, 17);
	writeI32(ram, addr - 260 + 19 * 4, 1); // SM_MOUSEPRESENT
	writeI32(ram, addr - 260 + 43 * 4, 2); // SM_CMOUSEBUTTONS
	const colors = [0xc0c0c0, 0x808000, 0x800000, 0xc0c0c0, 0xffffff, 0xffffff, 0, 0, 0, 0xffffff, 0xc0c0c0];
	for (let i = 0; i < 21; i++) writeI32(ram, addr - 84 + i * 4, colors[i % colors.length]);
	writeI32(ram, addr, x);
	writeI32(ram, addr + 4, y);
	writeI32(ram, addr + 8, 0x006c000c);
	return ram;
}

function buildWinXpRam(size, addr, w, h, x, y) {
	const ram = new Uint8Array(size);
	writeI32(ram, addr, x);
	writeI32(ram, addr + 4, y);
	writeI32(ram, addr + 8, 0x8320);
	// live flag and queue pointer the 2026-12-11 snapshot holds; the old validator rejected them
	writeI32(ram, addr + 12, 1);
	writeI32(ram, addr + 16, 0xe137f9d8 | 0);
	writeI32(ram, addr + 48, w);
	writeI32(ram, addr + 52, h);
	return ram;
}

function writeXpBallistics(ram, off, speed = 1, t1 = 6, t2 = 10, sens = 10) {
	writeI32(ram, off, speed);
	writeI32(ram, off + 4, t1);
	writeI32(ram, off + 8, t2);
	writeI32(ram, off + 12, xpMouseSensitivityFactor(sens));
	writeI32(ram, off + 16, sens);
	writeI32(ram, off + 20, 3);
	writeI32(ram, off + 24, 7);
}

function fakeMachine(ram, w, h, onDelta) {
	const deltas = [];
	const machine = {
		memory: { ram },
		cpu: { halted: true },
		getScreenSize: () => ({ width: w, height: h }),
		moveMouseDelta: (dx, dy, buttons) => {
			deltas.push({ dx, dy, buttons });
			machine.cpu.halted = false;
			if (onDelta) onDelta(dx, dy, buttons);
		},
	};
	return { machine, deltas };
}

test('6. NT 3.51 and NT 4.0 gptCursorAsync signature survives relocation and one changed setting', () => {
	for (const variant of ['nt4', 'nt351']) {
		const addr = 0x00321a40;
		const ram = buildWinNt4UserRam(0x400000, addr, 512, 384, variant);
		assert.deepEqual(detectGuestKernelMouse(ram, 1024, 768), {
			kind: 'winnt4-user',
			addr,
			screenWidth: 1024,
			screenHeight: 768,
		});

		// a different double click time (one signature word) still matches
		writeI32(ram, addr - 32, 300);
		assert.equal(detectGuestKernelMouse(ram, 1024, 768)?.addr, addr, `${variant}: one mismatch tolerated`);

		// two changed words, a cursor outside the screen, or a nonzero +8 word reject it
		writeI32(ram, addr - 12, 3);
		assert.equal(detectGuestKernelMouse(ram, 1024, 768), null, `${variant}: two mismatches rejected`);
		writeI32(ram, addr - 12, 2);
		writeI32(ram, addr, 1024);
		assert.equal(detectGuestKernelMouse(ram, 1024, 768), null, `${variant}: x == width rejected`);
		writeI32(ram, addr, 10);
		writeI32(ram, addr + 8, 5);
		assert.equal(detectGuestKernelMouse(ram, 1024, 768), null, `${variant}: +8 must be zero`);
	}

	// the 300000 trigger alone finds it when the 1000,1000 pair was changed by the user
	const addr = 0x00123450;
	const ram = buildWinNt4UserRam(0x200000, addr, 100, 200);
	writeI32(ram, addr - 40, 900);
	assert.equal(detectGuestKernelMouse(ram, 800, 600)?.kind, 'winnt4-user');
});

test('7. NT 3.1 SERVERINFO ptCursor detection needs the screen metrics and COLORREF run', () => {
	const addr = 0x0045b5a0;
	const ram = buildWinNt31GpsiRam(0x800000, addr, 640, 480, 320, 240);
	assert.deepEqual(detectGuestKernelMouse(ram, 640, 480), {
		kind: 'winnt31-gpsi',
		addr,
		screenWidth: 640,
		screenHeight: 480,
	});
	assert.equal(detectGuestKernelMouse(ram, 800, 600), null, 'screen size must match aiSysMet');

	// a word with a nonzero top byte inside argbSystem is not a color table
	writeI32(ram, addr - 40, 0x7f000000);
	assert.equal(detectGuestKernelMouse(ram, 640, 480), null);
	writeI32(ram, addr - 40, 0xc0c0c0);
	assert.equal(detectGuestKernelMouse(ram, 640, 480)?.addr, addr);

	// XP's SERVERINFO shape (more metrics, so no mouse-button count 172 bytes in) is rejected
	writeI32(ram, addr - 260 + 43 * 4, 0x2a);
	assert.equal(detectGuestKernelMouse(ram, 640, 480), null);
});

test('8. XP gptCursorAsync with live +12..+28 words is detected; nonzero +32..+36 is not', () => {
	const addr = 0x00222a38;
	const ram = buildWinXpRam(0x400000, addr, 800, 600, 400, 300);
	assert.deepEqual(detectGuestKernelMouse(ram, 800, 600), {
		kind: 'winxp-win32k',
		addr,
		screenWidth: 800,
		screenHeight: 600,
	});
	// win32k writes a time stamp at +20 while it processes a move; validation must survive it
	const sync = new GuestKernelMouseSync({ scanIntervalMs: 0 });
	assert.equal(sync.detect(ram, 800, 600, true)?.addr, addr);
	writeI32(ram, addr + 20, 0x9b39);
	assert.equal(sync.detect(ram, 800, 600)?.addr, addr);
	// and the point and time stamp it leaves at +20..+28 (winxp.vds.br, 2026-12-11)
	writeI32(ram, addr + 20, 440);
	writeI32(ram, addr + 24, 372);
	writeI32(ram, addr + 28, 0x95fb);
	assert.equal(sync.detect(ram, 800, 600)?.addr, addr);
	assert.equal(detectGuestKernelMouse(ram, 800, 600)?.addr, addr);
	writeI32(ram, addr + 32, 9);
	assert.equal(detectGuestKernelMouse(ram, 800, 600), null);
});

test('9. XP ballistics blocks are found by the sensitivity table and made linear in RAM only', () => {
	assert.deepEqual(
		[1, 2, 3, 10, 11, 20].map((s) => xpMouseSensitivityFactor(s)),
		[8, 16, 32, 256, 320, 896],
	);

	const ram = new Uint8Array(0x200000);
	writeXpBallistics(ram, 0x0f2ba8);
	writeXpBallistics(ram, 0x118ba8);
	// near misses: factor not matching sensitivity, thresholds out of order, speed 5
	writeXpBallistics(ram, 0x040000);
	writeI32(ram, 0x040000 + 12, 250);
	writeXpBallistics(ram, 0x050000, 1, 10, 6);
	writeXpBallistics(ram, 0x060000, 5);

	const blocks = findXpBallisticsBlocks(ram);
	assert.deepEqual(blocks, [0x0f2ba8, 0x118ba8]);
	assert.equal(linearizeXpBallistics(ram, blocks), true);
	for (const off of blocks) {
		assert.equal(readI32(ram, off), 0, 'gMouseSpeed off');
		assert.equal(readI32(ram, off + 4), 6, 'thresholds untouched');
		assert.equal(readI32(ram, off + 12), 256, 'unity sensitivity factor');
		assert.equal(readI32(ram, off + 16), 10);
		assert.equal(isXpBallisticsBlock(ram, off), true);
	}

	// a user-chosen slow pointer (sensitivity 4) is linearized to unity too
	const ram2 = new Uint8Array(0x10000);
	writeXpBallistics(ram2, 0x2000, 1, 6, 10, 4);
	assert.deepEqual(findXpBallisticsBlocks(ram2), [0x2000]);
	linearizeXpBallistics(ram2, [0x2000]);
	assert.equal(readI32(ram2, 0x2000 + 12), 256);
});

test('10. XP apply uses the pre-offset nudge once ballistics are linear and re-linearizes after Control Panel', () => {
	const addr = 0x00222a38;
	const ram = buildWinXpRam(0x400000, addr, 800, 600, 400, 300);
	writeXpBallistics(ram, 0x1f2ba8);
	const { machine, deltas } = fakeMachine(ram, 800, 600);
	const sync = new GuestKernelMouseSync({ scanIntervalMs: 0 });

	assert.equal(sync.apply(machine, 123, 234, 0), true);
	assert.equal(sync.isXpBallisticsLinear(), true);
	assert.equal(readI32(ram, 0x1f2ba8), 0);
	assert.deepEqual(deltas, [{ dx: 1, dy: 0, buttons: 0 }]);
	assert.equal(readI32(ram, addr), 122, 'pre-offset by -1 like every other NT kind');

	// guest applies the nudge, then Control Panel turns Enhance pointer precision back on
	writeI32(ram, addr, 123);
	writeI32(ram, 0x1f2ba8, 1);
	writeI32(ram, 0x1f2ba8 + 12, xpMouseSensitivityFactor(10));
	assert.equal(sync.apply(machine, 300, 200, 0), true);
	assert.equal(readI32(ram, 0x1f2ba8), 0, 're-linearized on the next move');
	assert.equal(readI32(ram, addr), 299);
});

test('11. A nudge the ISR has read but the guest has not applied yet is never sent twice', () => {
	const addr = 0x00123450;
	const ram = buildWinNt4UserRam(0x200000, addr, 512, 384);
	const { machine, deltas } = fakeMachine(ram, 1024, 768);
	// the 8042 queue is already empty (ISR drained it) while RAM still holds the pre-offset
	machine.hasPendingMousePacket = () => false;
	const sync = new GuestKernelMouseSync({ scanIntervalMs: 0 });

	assert.equal(sync.apply(machine, 100, 100, 0), true);
	assert.equal(sync.apply(machine, 140, 120, 0), true);
	assert.equal(sync.apply(machine, 0, 50, 0), true);
	assert.equal(deltas.length, 1, 'one nudge for the whole burst');
	// the in-flight +1 nudge keeps its direction, so x = 0 is pre-offset to -1
	assert.equal(readI32(ram, addr), -1);
	assert.equal(readI32(ram, addr + 4), 50);

	// guest applies the single nudge and lands exactly on the last target
	writeI32(ram, addr, readI32(ram, addr) + deltas[0].dx);
	assert.deepEqual(sync.readCursor(ram), { x: 0, y: 50 });

	// with the nudge applied, the next move sends a fresh one
	assert.equal(sync.apply(machine, 600, 500, 0), true);
	assert.equal(deltas.length, 2);
	assert.equal(readI32(ram, addr), 599);

	// a button edge while a nudge is in flight keeps the pre-offset and adds a 0,0 packet
	assert.equal(sync.apply(machine, 600, 500, 1), true);
	assert.deepEqual(deltas[2], { dx: 0, dy: 0, buttons: 1 });
	assert.equal(readI32(ram, addr), 599);
});

test('12. Guests above 512 MiB are scanned only from apply(), and failed scans back off', () => {
	const sync = new GuestKernelMouseSync({ scanIntervalMs: 1000 });
	// a real 600 MiB buffer is too large for a unit test; the size gate reads ram.length, so a
	// 2 MiB buffer reporting 600 MiB stands in for it
	const ram = new Uint8Array(new ArrayBuffer(0x200000));
	Object.defineProperty(ram, 'length', { value: 600 * 1024 * 1024 });
	const addr = 0x00123450;
	const src = buildWinNt4UserRam(0x200000, addr, 512, 384);
	ram.set(src);
	assert.equal(sync.detect(ram, 1024, 768), null, 'passive polling does not scan a large guest');
	const { machine } = fakeMachine(ram, 1024, 768);
	assert.equal(sync.apply(machine, 10, 10, 0), true, 'apply() scans it');
	assert.equal(sync.getTarget()?.kind, 'winnt4-user');

	const empty = new Uint8Array(0x10000);
	const sync2 = new GuestKernelMouseSync({ scanIntervalMs: 1000 });
	assert.equal(sync2.detect(empty, 640, 480), null);
	// a second call inside the doubled interval does not rescan even after the target appears
	const ram16 = buildWin16UserRam(0x10000, 0x5235, 640, 480, 1, 1);
	assert.equal(sync2.detect(ram16, 640, 480), null);
	assert.equal(sync2.detect(ram16, 640, 480, true)?.kind, 'win16-user', 'forceScan still works');
});

test('13. XP kernel sync survives active ClipCursor() sub-rect without dropping into PS/2 fallback', () => {
	const ram = new Uint8Array(0x200000);
	const addr = 0x00110a38;
	const w = 800;
	const h = 600;
	writeI32(ram, addr, 400);
	writeI32(ram, addr + 4, 300);
	writeI32(ram, addr + 8, 12345);
	writeI32(ram, addr + 40, 0);
	writeI32(ram, addr + 44, 0);
	writeI32(ram, addr + 48, w);
	writeI32(ram, addr + 52, h);
	// Add XP ballistics block so sync linearizes it.
	const bOff = 0x00100000;
	writeI32(ram, bOff, 1);
	writeI32(ram, bOff + 4, 6);
	writeI32(ram, bOff + 8, 10);
	writeI32(ram, bOff + 12, 256);
	writeI32(ram, bOff + 16, 10);

	const sync = new GuestKernelMouseSync({ scanIntervalMs: 0 });
	const { machine } = fakeMachine(ram, w, h);
	assert.equal(sync.apply(machine, 200, 150, 0), true);
	assert.equal(sync.getTarget()?.kind, 'winxp-win32k');

	// Simulate an app calling ClipCursor({ left: 100, top: 80, right: 600, bottom: 500 }).
	writeI32(ram, addr + 40, 100);
	writeI32(ram, addr + 44, 80);
	writeI32(ram, addr + 48, 600);
	writeI32(ram, addr + 52, 500);
	assert.equal(sync.apply(machine, 250, 180, 0), true);
	assert.equal(sync.getTarget()?.addr, addr, 'XP target must remain active under ClipCursor()');
	assert.equal(readI32(ram, addr), 249);
	assert.equal(readI32(ram, addr + 4), 180);
});

test('14. Win2K kernel sync survives active ClipCursor() sub-rect and coordinate mapping locks 1:1 across letterbox/pillarbox/stretch', async () => {
	const { computePaintedVideoRect, mapClientToGuestCoords } = await import('./mouseSync.ts');
	const ram = new Uint8Array(0x200000);
	const addr = 0x00120020;
	const w = 1024;
	const h = 768;
	writeI32(ram, addr - 16, w);
	writeI32(ram, addr - 12, h);
	writeI32(ram, addr - 8, 0);
	writeI32(ram, addr - 4, 0);
	writeI32(ram, addr, 512);
	writeI32(ram, addr + 4, 384);
	writeI32(ram, addr + 24, 0xe0c08000 | 0);
	writeI32(ram, addr + 28, 0xfefcf8f0 | 0);

	const sync = new GuestKernelMouseSync({ scanIntervalMs: 0 });
	const { machine } = fakeMachine(ram, w, h);
	assert.equal(sync.apply(machine, 300, 200, 0), true);
	assert.equal(sync.getTarget()?.kind, 'winnt-win32k');

	// App calls ClipCursor({ left: 50, top: 50, right: 800, bottom: 600 }) on Win2K.
	writeI32(ram, addr - 16, 800);
	writeI32(ram, addr - 12, 600);
	writeI32(ram, addr - 8, 50);
	writeI32(ram, addr - 4, 50);
	assert.equal(sync.apply(machine, 320, 240, 0), true);
	assert.equal(sync.getTarget()?.addr, addr, 'Win2K target must remain active under ClipCursor()');
	assert.equal(readI32(ram, addr), 319);
	assert.equal(readI32(ram, addr + 4), 240);

	// Verify 1:1 coordinate lock across letterboxed, pillarboxed, and stretched canvases.
	const cases = [
		{ name: 'pillarboxed 4:3 in 16:9', rect: { left: 100, top: 50, width: 1280, height: 720 }, w: 800, h: 600, fit: 'contain' },
		{ name: 'letterboxed 16:9 in 4:3', rect: { left: 20, top: 40, width: 800, height: 600 }, w: 1280, h: 720, fit: 'contain' },
		{ name: 'stretched 4:3 in 16:9', rect: { left: 0, top: 0, width: 1280, height: 720 }, w: 800, h: 600, fit: 'fill' },
		{ name: 'EGA 640x350 in 1.5x DPR scaled rect', rect: { left: 10.5, top: 20.5, width: 960, height: 525 }, w: 640, h: 350, fit: 'contain' },
	];
	for (const c of cases) {
		const painted = computePaintedVideoRect(c.rect, c.w, c.h, c.fit);
		for (const [gx, gy] of [[0, 0], [Math.floor(c.w / 2), Math.floor(c.h / 2)], [c.w - 1, c.h - 1]]) {
			const cx = painted.left + ((gx + 0.5) / c.w) * painted.width;
			const cy = painted.top + ((gy + 0.5) / c.h) * painted.height;
			const mapped = mapClientToGuestCoords(cx, cy, c.rect, c.w, c.h, c.fit);
			assert.equal(mapped.inside, true, `${c.name} (${gx},${gy}) must be inside`);
			assert.equal(mapped.x, gx, `${c.name} X mismatch`);
			assert.equal(mapped.y, gy, `${c.name} Y mismatch`);
		}
	}
});
