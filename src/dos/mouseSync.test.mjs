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
	HostVirtualCursor,
	MAX_UNACCEL_MOUSE_STEP,
	SubpixelDeltaAccumulator,
	applyPointerAcceleration,
	buildCornerHomingSteps,
	computePaintedVideoRect,
	getPointerSpeedMultiplier,
	mapClientToGuestCoords,
	splitMouseDelta,
} = await import('./mouseSync.ts');
const { VibeDosMachine } = await import('./vibeDos.ts');
const { VibeDosDedicatedWorker } = await import('./vibeDosWorkerEntry.ts');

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
	assert.ok(relPs2.every((p) => Math.abs(p.dx) <= 127 && Math.abs(p.dy) <= 127));
	assert.ok(relPs2.length <= 10);
});

test('6. hostDomCursorActive suppresses INT 33h and SVGA guest cursor drawing while preserving live coordinates and restoring on capture', () => {
	const vm = new VibeDosMachine();
	assert.equal(vm.isHostDomCursorActive(), true);
	assert.equal(vm.bios.isHostDomCursorActive(), true);
	assert.equal(vm.svga.isHostDomCursorActive(), true);

	// Initialize VGA text mode cell at col=10, row=5 (x=80, y=40) with known attribute 0x07
	const cell = 5 * 80 + 10;
	const attrAddr = 0xB8000 + cell * 2 + 1;
	vm.memory.ram[attrAddr] = 0x07;

	// Guest enables INT 33h cursor (cursorVisible = 0) and host moves pointer to (80, 40) with left button down
	vm.bios.mouse.cursorVisible = 0;
	vm.setMouseState(80, 40, 1);

	// Coordinates and buttons must remain 100% live, while text-mode XOR cursor drawing is suppressed
	assert.equal(vm.bios.mouse.x, 80);
	assert.equal(vm.bios.mouse.y, 40);
	assert.equal(vm.bios.mouse.buttons, 1);
	assert.equal(vm.bios.isCursorDrawnByGuest(), false);
	assert.equal(vm.memory.ram[attrAddr], 0x07);

	// Switching to guest raw capture (hostDomCursorActive = false) immediately draws the INT 33h text cursor
	vm.setHostDomCursorActive(false);
	assert.equal(vm.bios.isCursorDrawnByGuest(), true);
	assert.equal(vm.memory.ram[attrAddr], 0x07 ^ 0x77);

	// Returning ownership to the host DOM cursor immediately erases the guest cursor without corrupting VRAM
	vm.setHostDomCursorActive(true);
	assert.equal(vm.bios.isCursorDrawnByGuest(), false);
	assert.equal(vm.memory.ram[attrAddr], 0x07);

	// Verify BochsSvga hardware cursor overlay is suppressed while hostDomCursorActive is true
	// and composited immediately when hostDomCursorActive becomes false
	const writeVbe = (idx, val) => {
		vm.memory.out16(0x01CE, idx);
		vm.memory.out16(0x01CF, val);
	};
	writeVbe(4, 0x00);
	writeVbe(1, 64);
	writeVbe(2, 64);
	writeVbe(3, 32);
	writeVbe(4, 0x41);
	const cursorRgba = new Uint8Array([255, 0, 0, 255]); // 1x1 solid red cursor
	vm.svga.setHardwareCursor(true, 1, 1, 0, 0, cursorRgba);
	vm.svga.moveHardwareCursor(12, 10);

	const suppressedFrame = vm.svga.renderRgba();
	const pxOff = (10 * 64 + 12) * 4;
	assert.equal(suppressedFrame.rgba[pxOff], 0);
	assert.equal(vm.svga.getHardwareCursorState().suppressed, true);

	vm.setHostDomCursorActive(false);
	const guestCursorFrame = vm.svga.renderRgba();
	assert.equal(guestCursorFrame.rgba[pxOff], 255);
	assert.equal(guestCursorFrame.rgba[pxOff + 1], 0);
	assert.equal(guestCursorFrame.rgba[pxOff + 2], 0);
	assert.equal(vm.svga.getHardwareCursorState().suppressed, false);
});

test('7. HostVirtualCursor and applyPointerAcceleration obey Windows pointerSpeed and Enhance Pointer Precision', () => {
	assert.equal(getPointerSpeedMultiplier(10), 1.0);
	assert.equal(getPointerSpeedMultiplier(6), 0.5);
	assert.equal(getPointerSpeedMultiplier(14), 2.0);

	// Linear mode at default speed 10 preserves 1:1 delta
	const lin = applyPointerAcceleration(5, -3, { pointerSpeed: 10, enhancePointerPrecision: false });
	assert.deepEqual(lin, { dx: 5, dy: -3 });

	// Speed slider 14 (2.0x) doubles delta linearly when EPP is off
	const fastLin = applyPointerAcceleration(5, -3, { pointerSpeed: 14, enhancePointerPrecision: false });
	assert.deepEqual(fastLin, { dx: 10, dy: -6 });

	// Enhance Pointer Precision applies ballistic acceleration above threshold1/threshold2
	const slowEpp = applyPointerAcceleration(2, 0, {
		pointerSpeed: 10,
		enhancePointerPrecision: true,
		mouseSpeed: 2,
		threshold1: 6,
		threshold2: 10,
	}, 8);
	const fastEpp = applyPointerAcceleration(16, 0, {
		pointerSpeed: 10,
		enhancePointerPrecision: true,
		mouseSpeed: 2,
		threshold1: 6,
		threshold2: 10,
	}, 8);
	assert.ok(slowEpp.dx < 2, `below threshold1 should damp fine motion, got ${slowEpp.dx}`);
	assert.ok(fastEpp.dx > 20 && fastEpp.dx < 28, `above threshold2 with mouseSpeed=2 should accelerate gently (1.25x-1.65x), got ${fastEpp.dx}`);

	// HostVirtualCursor clamps to guest bounds and maps to painted CSS coordinates
	const vc = new HostVirtualCursor(800, 600, { pointerSpeed: 10, enhancePointerPrecision: false });
	vc.setPosition(400, 300);
	const step = vc.applyDelta(50, -25, 100);
	assert.deepEqual(step, { x: 450, y: 275, dx: 50, dy: -25 });
	const clamped = vc.applyDelta(2000, -2000, 108);
	assert.equal(clamped.x, 799);
	assert.equal(clamped.y, 0);

	const css = vc.mapToDisplayCoords({ left: 100, top: 50, width: 800, height: 600 }, 'contain');
	assert.equal(Math.round(css.left), 900);
	assert.equal(Math.round(css.top), 50);
});

test('8. Clicking with forceSync=true and forceSync=false in VibeDosDedicatedWorker delivers immediate button edges without homing flood', () => {
	const posted = [];
	const worker = new VibeDosDedicatedWorker((msg) => posted.push(msg));
	const vm = new VibeDosMachine();
	// Configure 640x480x32 SVGA graphical mode and enable PS/2 mouse reporting
	const writeVbe = (idx, val) => {
		vm.memory.out16(0x01CE, idx);
		vm.memory.out16(0x01CF, val);
	};
	writeVbe(4, 0x00);
	writeVbe(1, 640);
	writeVbe(2, 480);
	writeVbe(3, 32);
	writeVbe(4, 0x41);
	enablePs2Mouse(vm.memory);

	// Attach live machine to worker without spawning timers
	worker['machine'] = vm;
	worker['running'] = false;

	// Case A: First-ever input is a pointerdown click with sync=true
	worker.handleMessage({ type: 'mouse', x: 120, y: 80, buttons: 1, sync: true });
	const firstDownPackets = drainPs2Packets(vm.memory);
	assert.ok(firstDownPackets.length > 0);
	// Last packet must carry left button down (1); earlier homing packets must have buttons=0
	assert.equal(firstDownPackets[firstDownPackets.length - 1].buttons, 1);
	assert.equal(firstDownPackets[0].buttons, 0);

	worker.handleMessage({ type: 'mouse', x: 120, y: 80, buttons: 0, sync: false });
	const firstUpPackets = drainPs2Packets(vm.memory);
	assert.equal(firstUpPackets.length, 1);
	assert.equal(firstUpPackets[0].buttons, 0);

	// Case B: Subsequent click with sync=true (e.g. pointerdown without prior pointerenter)
	// Must NOT flood the 8042 queue with corner-homing packets; must deliver button-down immediately.
	worker.handleMessage({ type: 'mouse', x: 125, y: 82, buttons: 1, sync: true });
	const secondDownPackets = drainPs2Packets(vm.memory);
	assert.ok(
		secondDownPackets.length <= 4,
		`click with sync=true must not trigger corner-homing flood, got ${secondDownPackets.length} packets`
	);
	assert.equal(secondDownPackets[secondDownPackets.length - 1].buttons, 1);

	worker.handleMessage({ type: 'mouse', x: 125, y: 82, buttons: 0, sync: true });
	const secondUpPackets = drainPs2Packets(vm.memory);
	assert.ok(secondUpPackets.length >= 1);
	assert.equal(secondUpPackets[secondUpPackets.length - 1].buttons, 0);

	// Verify mouse-status reported softwareCursor=true and hasHardwareCursor=false in graphical PS/2 mode
	const statusMsgs = posted.filter((m) => m.type === 'mouse-status');
	assert.ok(statusMsgs.length > 0);
	const lastStatus = statusMsgs[statusMsgs.length - 1];
	assert.equal(lastStatus.active, true);
	assert.equal(lastStatus.hasHardwareCursor, false);
	assert.equal(lastStatus.softwareCursor, true);

	// Case C: Guest sets a 2x2 hardware cursor bitmap -> worker emits mouse-cursor with exact RGBA + hotspot
	// and mouse-status flips to hasHardwareCursor=true, softwareCursor=false
	const hwRgba = new Uint8Array([
		0, 0, 0, 255,       255, 255, 255, 255,
		255, 255, 255, 255, 0, 0, 0, 0,
	]);
	vm.svga.setHardwareCursor(true, 2, 2, 1, 0, hwRgba);
	worker.handleMessage({ type: 'mouse', x: 130, y: 84, buttons: 0, sync: false });

	const cursorMsgs = posted.filter((m) => m.type === 'mouse-cursor');
	assert.equal(cursorMsgs.length, 1);
	assert.equal(cursorMsgs[0].visible, true);
	assert.equal(cursorMsgs[0].width, 2);
	assert.equal(cursorMsgs[0].height, 2);
	assert.equal(cursorMsgs[0].hotX, 1);
	assert.equal(cursorMsgs[0].hotY, 0);
	assert.deepEqual(Array.from(cursorMsgs[0].rgba), Array.from(hwRgba));

	const hwStatus = posted.filter((m) => m.type === 'mouse-status').at(-1);
	assert.equal(hwStatus.hasHardwareCursor, true);
	assert.equal(hwStatus.softwareCursor, false);
});

test('9. PS/2 mouse packets (IRQ 12) are not starved behind unread keyboard bytes when IRQ 1 is disabled/masked', () => {
	const vm = new VibeDosMachine();
	enablePs2Mouse(vm.memory);
	// Disable IRQ 1 in 8042 command byte (bit 0 = 0) and mask IRQ 1 in master PIC (bit 1 = 1),
	// matching the WinXP snapshot state where keyboard bytes sit unread in kbdQueue.
	vm.memory.out8(0x64, 0x60);
	vm.memory.out8(0x60, 0x46);
	vm.memory.picMaster.imr |= 0x02;
	vm.memory.picMaster.imr &= ~0x04;
	vm.memory.picSlave.imr &= ~0x10;

	vm.injectHardwareScancode(0x1c);
	vm.injectHardwareScancode(0x9c);
	vm.moveMouseDelta(3, -2, 0);

	// Port 0x64 status must present the aux (mouse) byte at the head (AUXB bit 5 = 0x20)
	// and IRQ 12 must be raised on the slave PIC (bit 4 = 0x10).
	assert.equal(vm.memory.in8(0x64) & 0x21, 0x21);
	assert.equal(vm.memory.picSlave.irr & 0x10, 0x10);

	const b0 = vm.memory.in8(0x60);
	assert.equal(vm.memory.in8(0x64) & 0x21, 0x21);
	const b1 = vm.memory.in8(0x60);
	assert.equal(vm.memory.in8(0x64) & 0x21, 0x21);
	const b2 = vm.memory.in8(0x60);

	assert.equal(b0 & 0x08, 0x08);
	const dx = b0 & 0x10 ? b1 - 256 : b1;
	const dy = b0 & 0x20 ? b2 - 256 : b2;
	assert.equal(dx, 3);
	assert.equal(dy, 2);
});

test('10. SerialMouse with serialMouseEnabled=false suppresses COM1 PnP identification (no M byte, MSR=0, loopback intact)', () => {
	const vm = new VibeDosMachine({ serialMouseEnabled: false });
	assert.equal(vm.serialMouse.isMouseAttached(), false);

	// MSR reports no modem/mouse lines (CTS/DSR = 0) when detached
	assert.equal(vm.memory.in8(0x3FE), 0x00);

	// Toggling RTS/DTR must NOT enqueue 'M' (0x4D) or raise RDA
	const prevEpoch = vm.serialMouse.getInitEpoch();
	vm.memory.out8(0x3F9, 0x01); // enable RDA interrupt
	vm.memory.out8(0x3FC, 0x0B); // DTR | RTS | OUT2
	assert.equal(vm.serialMouse.getInitEpoch(), prevEpoch);
	assert.equal(vm.memory.in8(0x3FD) & 0x01, 0); // LSR Data Ready clear
	assert.equal(vm.serialMouse.isListening(), false);
	assert.equal(vm.serialMouse.hasPendingPacket(), false);

	// Pointer moves must not enqueue serial packets
	vm.serialMouse.onPointerMove(12, -8, 1);
	assert.equal(vm.serialMouse.hasPendingPacket(), false);

	// UART loopback mode still works as a normal 16550A COM1 port
	vm.memory.out8(0x3FC, 0x10); // MCR loopback
	vm.memory.out8(0x3F8, 0xA5);
	assert.equal(vm.memory.in8(0x3FD) & 0x01, 1);
	assert.equal(vm.memory.in8(0x3F8), 0xA5);

	// InPort Bus Mouse (0x23C..0x23F) is also detached (no 0xDE/0x12 ID signature)
	assert.equal(vm.inPortMouse.isMouseAttached(), false);
	assert.equal(vm.memory.in8(0x23E), 0xFF);
	assert.equal(vm.memory.in8(0x23E), 0xFF);
});
