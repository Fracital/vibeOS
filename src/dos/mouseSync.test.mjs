import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	HOMING_FAST_STEP,
	MAX_UNACCEL_MOUSE_STEP,
	SubpixelDeltaAccumulator,
	buildCornerHomingSteps,
	computePaintedVideoRect,
	mapClientToGuestCoords,
	splitMouseDelta,
} = await import('./mouseSync.ts');
const { VibeDosMachine } = await import('./vibeDos.ts');

function enablePs2Mouse(mem) {
	// Enable aux port (0xA8) and enable IRQ12 in command byte (bit 1, clear bit 5)
	mem.out8(0x64, 0xA8);
	mem.out8(0x64, 0x60);
	mem.out8(0x60, 0x47);
	// Send 0xF4 (Enable Data Reporting) to aux mouse and drain ACK (0xFA)
	mem.out8(0x64, 0xD4);
	mem.out8(0x60, 0xF4);
	const ack = mem.in8(0x60);
	assert.equal(ack, 0xFA);
}

function drainPs2Packets(mem) {
	const packets = [];
	while ((mem.in8(0x64) & 0x01) !== 0) {
		const b0 = mem.in8(0x60);
		const b1 = mem.in8(0x60);
		const b2 = mem.in8(0x60);
		const dx = (b0 & 0x10) !== 0 ? b1 - 256 : b1;
		const dy = (b0 & 0x20) !== 0 ? b2 - 256 : b2;
		packets.push({
			buttons: b0 & 0x07,
			dx,
			dy,
			xOverflow: (b0 & 0x40) !== 0,
			yOverflow: (b0 & 0x80) !== 0,
			alwaysOne: (b0 & 0x08) !== 0,
		});
	}
	return packets;
}

function enableSerialMouse(mem) {
	// Enable COM1 RDA interrupt (IER bit 0) and raise DTR+RTS to trigger 'M' ID
	mem.out8(0x3F9, 0x01);
	mem.out8(0x3FC, 0x03);
	const id = mem.in8(0x3F8);
	assert.equal(id, 0x4D);
}

function drainSerialPackets(mem) {
	const packets = [];
	while ((mem.in8(0x3FD) & 0x01) !== 0) {
		const b0 = mem.in8(0x3F8);
		const b1 = mem.in8(0x3F8);
		const b2 = mem.in8(0x3F8);
		assert.equal((b0 & 0x40) !== 0, true, 'serial packet byte0 must have sync bit 6 set');
		assert.equal((b1 & 0x40) === 0, true, 'serial packet byte1 must have bit 6 clear');
		assert.equal((b2 & 0x40) === 0, true, 'serial packet byte2 must have bit 6 clear');
		const rawX = (((b0 & 0x03) << 6) | (b1 & 0x3F)) & 0xFF;
		const rawY = ((((b0 >> 2) & 0x03) << 6) | (b2 & 0x3F)) & 0xFF;
		const dx = rawX >= 128 ? rawX - 256 : rawX;
		const dy = rawY >= 128 ? rawY - 256 : rawY;
		const buttons = ((b0 & 0x20) ? 1 : 0) | ((b0 & 0x10) ? 2 : 0);
		packets.push({ buttons, dx, dy });
	}
	return packets;
}

test('1. Letterbox and pillarbox coordinate mapping maps exact painted video sub-rect', () => {
	// Pillarboxed: 640x480 (4:3) inside 1600x900 (16:9) canvas at offset (100, 50)
	// Painted height = 900, painted width = 900 * (4/3) = 1200, left bar = (1600 - 1200) / 2 = 200
	const pillarRect = { left: 100, top: 50, width: 1600, height: 900 };
	const paintedPillar = computePaintedVideoRect(pillarRect, 640, 480, 'contain');
	assert.equal(paintedPillar.left, 300);
	assert.equal(paintedPillar.top, 50);
	assert.equal(paintedPillar.width, 1200);
	assert.equal(paintedPillar.height, 900);

	// Inside left pillarbox bar clamps to x = 0 and marks inside = false
	const leftBar = mapClientToGuestCoords(200, 500, pillarRect, 640, 480, 'contain');
	assert.equal(leftBar.x, 0);
	assert.equal(leftBar.y, 240);
	assert.equal(leftBar.inside, false);

	// Exact painted corners and center
	const topLeft = mapClientToGuestCoords(300, 50, pillarRect, 640, 480, 'contain');
	assert.deepEqual(topLeft, { x: 0, y: 0, inside: true });

	const center = mapClientToGuestCoords(900, 500, pillarRect, 640, 480, 'contain');
	assert.deepEqual(center, { x: 320, y: 240, inside: true });

	const bottomRight = mapClientToGuestCoords(1500, 950, pillarRect, 640, 480, 'contain');
	assert.deepEqual(bottomRight, { x: 639, y: 479, inside: true });

	// Letterboxed: 640x400 (16:10) inside 640x640 (1:1) canvas at (0, 0)
	// Painted width = 640, painted height = 400, top/bottom bars = 120px each
	const letterRect = { left: 0, top: 0, width: 640, height: 640 };
	const paintedLetter = computePaintedVideoRect(letterRect, 640, 400, 'contain');
	assert.deepEqual(paintedLetter, { left: 0, top: 120, width: 640, height: 400 });

	const topBar = mapClientToGuestCoords(320, 40, letterRect, 640, 400, 'contain');
	assert.deepEqual(topBar, { x: 320, y: 0, inside: false });

	// 1:1 pixel accuracy across the painted sub-rect (no off-by-one at right/bottom pixel)
	const pixel639 = mapClientToGuestCoords(639, 120 + 399, letterRect, 640, 400, 'contain');
	assert.deepEqual(pixel639, { x: 639, y: 399, inside: true });
});

test('2. Sub-pixel remainder accumulation produces zero drift over 1000 fractional moves', () => {
	// Exact dyadic fractions (3/8 and -1/4) over 1000 moves -> exact 375 and -250
	const exactAcc = new SubpixelDeltaAccumulator();
	let exactX = 0;
	let exactY = 0;
	for (let i = 0; i < 1000; i++) {
		const step = exactAcc.add(0.375, -0.25);
		exactX += step.dx;
		exactY += step.dy;
	}
	assert.equal(exactX, 375);
	assert.equal(exactY, -250);
	assert.equal(exactAcc.remX, 0);
	assert.equal(exactAcc.remY, 0);

	// Non-dyadic decimal fractions over 1000 moves -> total emitted + remainder has zero drift
	const acc = new SubpixelDeltaAccumulator();
	let totalX = 0;
	let totalY = 0;
	for (let i = 0; i < 1000; i++) {
		const step = acc.add(0.37, -0.23);
		totalX += step.dx;
		totalY += step.dy;
	}
	assert.ok(Math.abs(totalX + acc.remX - 370) < 1e-9);
	assert.ok(Math.abs(totalY + acc.remY - -230) < 1e-9);

	// End-to-end zero drift through PS/2 8042 and Serial Mouse over 1000 fractional moves
	const vm = new VibeDosMachine();
	enablePs2Mouse(vm.memory);
	enableSerialMouse(vm.memory);

	for (let i = 0; i < 1000; i++) {
		vm.memory.pushPs2MousePacket(0.375, -0.25, 0);
		vm.serialMouse.onPointerMove(0.375, 0.25, 0);
	}

	const ps2Packets = drainPs2Packets(vm.memory);
	const ps2SumX = ps2Packets.reduce((s, p) => s + p.dx, 0);
	const ps2SumY = ps2Packets.reduce((s, p) => s + p.dy, 0);
	assert.equal(ps2SumX, 375);
	assert.equal(ps2SumY, -250);

	const serialPackets = drainSerialPackets(vm.memory);
	const serialSumX = serialPackets.reduce((s, p) => s + p.dx, 0);
	const serialSumY = serialPackets.reduce((s, p) => s + p.dy, 0);
	assert.equal(serialSumX, 375);
	assert.equal(serialSumY, 250);
});

test('3. Large deltas split into acceleration-safe micro-packets (|dx|, |dy| <= 3) with exact sum', () => {
	const steps = splitMouseDelta(640, -480);
	assert.ok(steps.length > 0);
	let sumX = 0;
	let sumY = 0;
	for (const s of steps) {
		assert.ok(Math.abs(s.dx) <= MAX_UNACCEL_MOUSE_STEP);
		assert.ok(Math.abs(s.dy) <= MAX_UNACCEL_MOUSE_STEP);
		sumX += s.dx;
		sumY += s.dy;
	}
	assert.equal(sumX, 640);
	assert.equal(sumY, -480);

	// Verify PS/2 8042 splits a large move (> 255px) with zero overflow and button edge on final packet
	const vm = new VibeDosMachine();
	enablePs2Mouse(vm.memory);
	vm.memory.pushPs2MousePacket(500, -375, 1);

	const ps2Packets = drainPs2Packets(vm.memory);
	assert.ok(ps2Packets.length >= 167);
	let ps2X = 0;
	let ps2Y = 0;
	for (let i = 0; i < ps2Packets.length; i++) {
		const p = ps2Packets[i];
		assert.equal(p.alwaysOne, true);
		assert.equal(p.xOverflow, false);
		assert.equal(p.yOverflow, false);
		assert.ok(Math.abs(p.dx) <= MAX_UNACCEL_MOUSE_STEP);
		assert.ok(Math.abs(p.dy) <= MAX_UNACCEL_MOUSE_STEP);
		// Button press must only be asserted on the final micro-packet at the destination
		assert.equal(p.buttons, i === ps2Packets.length - 1 ? 1 : 0);
		ps2X += p.dx;
		ps2Y += p.dy;
	}
	assert.equal(ps2X, 500);
	assert.equal(ps2Y, -375);

	// Verify Serial Mouse splits a large move (> 127px) into <= 3px packets with exact sum
	enableSerialMouse(vm.memory);
	vm.serialMouse.onPointerMove(-412, 289, 2);

	const serialPackets = drainSerialPackets(vm.memory);
	assert.ok(serialPackets.length >= 138);
	let serX = 0;
	let serY = 0;
	for (let i = 0; i < serialPackets.length; i++) {
		const p = serialPackets[i];
		assert.ok(Math.abs(p.dx) <= MAX_UNACCEL_MOUSE_STEP);
		assert.ok(Math.abs(p.dy) <= MAX_UNACCEL_MOUSE_STEP);
		assert.equal(p.buttons, i === serialPackets.length - 1 ? 2 : 0);
		serX += p.dx;
		serY += p.dy;
	}
	assert.equal(serX, -412);
	assert.equal(serY, 289);
});

test('4. Corner-homing sync aligns drifted PS/2 guest cursor to exact target (tx, ty) without overshoot', () => {
	const vm = new VibeDosMachine();
	// Configure 800x600x32 SVGA framebuffer via Bochs VBE Dispi I/O ports (0x01CE / 0x01CF)
	const writeVbe = (idx, val) => {
		vm.memory.out16(0x01CE, idx);
		vm.memory.out16(0x01CF, val);
	};
	writeVbe(4, 0x00); // disable
	writeVbe(1, 800);  // XRES
	writeVbe(2, 600);  // YRES
	writeVbe(3, 32);   // BPP
	writeVbe(4, 0x41); // ENABLED | LFB_ENABLED
	assert.deepEqual(vm.getScreenSize(), { width: 800, height: 600 });

	const prevAuxEpoch = vm.memory.getAuxReportingEpoch();
	enablePs2Mouse(vm.memory);
	assert.equal(vm.memory.getAuxReportingEpoch(), prevAuxEpoch + 1);

	const prevSerEpoch = vm.serialMouse.getInitEpoch();
	enableSerialMouse(vm.memory);
	assert.equal(vm.serialMouse.getInitEpoch(), prevSerEpoch + 1);

	// Simulate a Windows PS/2 guest cursor sitting at an unknown drifted position (517, 412)
	// with standard 2x acceleration if |dx| > 4 or |dy| > 4.
	let guestX = 517;
	let guestY = 412;
	const targetX = 213;
	const targetY = 149;

	vm.homeAndSyncMouse(targetX, targetY, 0);
	const packets = drainPs2Packets(vm.memory);
	assert.ok(packets.length > 0);

	for (const p of packets) {
		// PS/2 +Y is up, screen +Y is down
		const screenDx = Math.abs(p.dx) > 4 ? p.dx * 2 : p.dx;
		const screenDy = Math.abs(-p.dy) > 4 ? -p.dy * 2 : -p.dy;
		guestX = Math.max(0, Math.min(799, guestX + screenDx));
		guestY = Math.max(0, Math.min(599, guestY + screenDy));
	}

	// After homing to (0, 0) and walking in <= 3px micro-steps, guest cursor lands on exact target!
	assert.equal(guestX, targetX);
	assert.equal(guestY, targetY);

	// INT 33h also tracks exact SVGA coordinates directly without clipping at 639x199
	assert.equal(vm.bios.mouse.x, targetX);
	assert.equal(vm.bios.mouse.y, targetY);
	vm.setMouseState(750, 580, 0);
	assert.equal(vm.bios.mouse.x, 750);
	assert.equal(vm.bios.mouse.y, 580);

	// Verify buildCornerHomingSteps helper invariants directly
	const plan = buildCornerHomingSteps(targetX, targetY, 800, 600);
	assert.ok(plan.homeSteps.every((s) => Math.abs(s.dx) <= HOMING_FAST_STEP && Math.abs(s.dy) <= HOMING_FAST_STEP));
	assert.ok(plan.targetSteps.every((s) => Math.abs(s.dx) <= MAX_UNACCEL_MOUSE_STEP && Math.abs(s.dy) <= MAX_UNACCEL_MOUSE_STEP));
	assert.equal(plan.targetSteps.reduce((s, p) => s + p.dx, 0), targetX);
	assert.equal(plan.targetSteps.reduce((s, p) => s + p.dy, 0), targetY);
});

test('5. PS/2 takes priority over Serial (no 2x duplicate motion), moveMouseDelta is unclamped, and isGuestMouseActive tracks drivers', () => {
	const vm = new VibeDosMachine();
	assert.equal(vm.isGuestMouseActive(), false);

	// Enable both PS/2 and Serial (simulating Windows PnP probing COM1 and PS/2)
	enablePs2Mouse(vm.memory);
	enableSerialMouse(vm.memory);
	assert.equal(vm.isGuestMouseActive(), true);

	// Moving 100px must emit exact 100px on PS/2 and 0 packets on Serial (no 2x speed)
	vm.setMouseState(100, 50, 0);
	drainPs2Packets(vm.memory);
	drainSerialPackets(vm.memory);

	vm.setMouseState(200, 120, 0);
	const ps2 = drainPs2Packets(vm.memory);
	const ser = drainSerialPackets(vm.memory);
	assert.equal(ps2.reduce((s, p) => s + p.dx, 0), 100);
	assert.equal(ps2.reduce((s, p) => s + p.dy, 0), -70);
	assert.equal(ser.length, 0);

	// Pure relative moveMouseDelta (Pointer Lock mode) delivers full unclamped delta even past screen edge
	vm.moveMouseDelta(1000, -500, 0);
	const relPs2 = drainPs2Packets(vm.memory);
	assert.equal(relPs2.reduce((s, p) => s + p.dx, 0), 1000);
	assert.equal(relPs2.reduce((s, p) => s + p.dy, 0), 500);
	assert.ok(relPs2.every((p) => Math.abs(p.dx) <= MAX_UNACCEL_MOUSE_STEP && Math.abs(p.dy) <= MAX_UNACCEL_MOUSE_STEP));
});
