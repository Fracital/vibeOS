import assert from 'node:assert/strict';
import { test } from 'node:test';

const {
	STUDIO_DND_INPUT_VAS,
	STUDIO_MIME_TYPE,
	ROBLOX_BINARY_MAGIC,
	ROBLOX_BINARY_EXTENDED_SIGNATURE,
	QT_MOUSE_BUTTON,
	QT_MODIFIER,
	hasRobloxBinaryMagic,
	buildStudioMimePayload,
	mapCanvasPointerToQogre,
	translatePointerEvent,
	translateWheelEvent,
	translateKeyEvent,
	ToolboxDragController,
} = await import('./robloxToolboxDnd.ts');

function makeBinaryHeader(withExtendedSignature = true, trailing = [0x00, 0x00]) {
	const parts = [ROBLOX_BINARY_MAGIC];
	if (withExtendedSignature) {
		parts.push(ROBLOX_BINARY_EXTENDED_SIGNATURE);
	}
	parts.push(Uint8Array.from(trailing));
	const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.byteLength;
	}
	return out;
}

test('STUDIO_DND_INPUT_VAS exports verified schema 1.2.0 addresses', () => {
	assert.deepEqual(STUDIO_DND_INPUT_VAS, {
		DROP_HANDLER: 0xc9b7f0,
		SERIALIZER_BINARY_DESERIALIZE: 0x15874b0,
		DATAMODEL_INSERT: 0x1bca980,
		QOGRE_MOUSE_PRESS: 0xbf4270,
		QOGRE_MOUSE_MOVE: 0xbf41a0,
		QOGRE_MOUSE_RELEASE: 0xbf43d0,
		QOGRE_WHEEL: 0xbf4ab0,
		QOGRE_KEY: 0xbf3bb0,
	});
});

test('buildStudioMimePayload accepts valid <roblox! rbxm and rbxl headers', () => {
	const rbxmBytes = makeBinaryHeader(true, [0x00, 0x00, 0x01, 0x00]);
	const rbxm = buildStudioMimePayload(rbxmBytes, 'rbxm', 123456);
	assert.equal(rbxm.mimeType, STUDIO_MIME_TYPE);
	assert.equal(rbxm.kind, 'rbxm');
	assert.equal(rbxm.assetId, 123456);
	assert.equal(rbxm.byteLength, rbxmBytes.byteLength);
	assert.equal(rbxm.headerMagic, '<roblox!');
	assert.equal(rbxm.hasExtendedSignature, true);
	assert.equal(rbxm.dropHandlerVa, STUDIO_DND_INPUT_VAS.DROP_HANDLER);
	assert.equal(rbxm.deserializeVa, STUDIO_DND_INPUT_VAS.SERIALIZER_BINARY_DESERIALIZE);
	assert.equal(rbxm.insertVa, STUDIO_DND_INPUT_VAS.DATAMODEL_INSERT);

	// Source mutation must not corrupt the envelope copy.
	rbxmBytes[0] = 0x00;
	assert.equal(hasRobloxBinaryMagic(rbxm.bytes), true);

	const minimalRbxl = makeBinaryHeader(false, []);
	const rbxl = buildStudioMimePayload(minimalRbxl, 'rbxl');
	assert.equal(rbxl.kind, 'rbxl');
	assert.equal(rbxl.assetId, undefined);
	assert.equal(rbxl.hasExtendedSignature, false);
	assert.equal(rbxl.byteLength, 8);
});

test('buildStudioMimePayload rejects empty, truncated, and invalid payloads', () => {
	assert.throws(() => buildStudioMimePayload(new Uint8Array(0), 'rbxm'), /non-empty/);
	assert.throws(
		() => buildStudioMimePayload(new TextEncoder().encode('<roblo'), 'rbxm'),
		/Invalid Roblox binary header/,
	);
	assert.throws(
		() => buildStudioMimePayload(new TextEncoder().encode('<roblox xmlns="">'), 'rbxl'),
		/Invalid Roblox binary header/,
	);
	assert.throws(
		() => buildStudioMimePayload(makeBinaryHeader(true), 'rbxmx'),
		/Invalid Studio asset kind/,
	);
	assert.throws(
		() => buildStudioMimePayload(makeBinaryHeader(true), 'rbxm', -1),
		/Invalid assetId/,
	);
	assert.throws(
		() => buildStudioMimePayload(makeBinaryHeader(true), 'rbxm', 1.5),
		/Invalid assetId/,
	);
	assert.equal(hasRobloxBinaryMagic(new Uint8Array([0x01, 0x02])), false);
});

test('mapCanvasPointerToQogre performs 1:1 mapping, DPI scaling, and bounds clamping', () => {
	const rect = { left: 100, top: 50, width: 400, height: 300 };
	const qogre = { width: 400, height: 300 };

	const exact = mapCanvasPointerToQogre({ x: 250, y: 150 }, rect, qogre, 1);
	assert.deepEqual(exact, {
		x: 150,
		y: 100,
		logicalX: 150,
		logicalY: 100,
		clamped: false,
		dpr: 1,
	});

	const hidpi = mapCanvasPointerToQogre({ x: 250, y: 150 }, rect, qogre, 2);
	assert.deepEqual(hidpi, {
		x: 300,
		y: 200,
		logicalX: 150,
		logicalY: 100,
		clamped: false,
		dpr: 2,
	});

	const rescaled = mapCanvasPointerToQogre(
		{ x: 300, y: 200 },
		rect,
		{ width: 800, height: 600 },
		1.5,
	);
	assert.equal(rescaled.logicalX, 400);
	assert.equal(rescaled.logicalY, 300);
	assert.equal(rescaled.x, 600);
	assert.equal(rescaled.y, 450);
	assert.equal(rescaled.clamped, false);

	const clampedLow = mapCanvasPointerToQogre({ x: 10, y: -20 }, rect, qogre, 2);
	assert.deepEqual(clampedLow, {
		x: 0,
		y: 0,
		logicalX: 0,
		logicalY: 0,
		clamped: true,
		dpr: 2,
	});

	const clampedHigh = mapCanvasPointerToQogre({ x: 999, y: 999 }, rect, qogre, 2);
	assert.deepEqual(clampedHigh, {
		x: 799,
		y: 599,
		logicalX: 399,
		logicalY: 299,
		clamped: true,
		dpr: 2,
	});

	assert.throws(() => mapCanvasPointerToQogre({ x: 0, y: 0 }, { ...rect, width: 0 }, qogre, 1));
	assert.throws(() => mapCanvasPointerToQogre({ x: 0, y: 0 }, rect, { ...qogre, height: -1 }, 1));
	assert.throws(() => mapCanvasPointerToQogre({ x: 0, y: 0 }, rect, qogre, 0));
});

test('translatePointerEvent maps press, move, release to QOgreWidget VAs and Qt masks', () => {
	const rect = { left: 0, top: 0, width: 640, height: 480 };
	const qogre = { width: 640, height: 480 };

	const press = translatePointerEvent(
		{
			kind: 'press',
			clientX: 100,
			clientY: 200,
			button: 0,
			buttons: 0x1,
			shiftKey: true,
			ctrlKey: true,
		},
		rect,
		qogre,
		2,
	);
	assert.equal(press.targetVa, STUDIO_DND_INPUT_VAS.QOGRE_MOUSE_PRESS);
	assert.equal(press.qtButton, QT_MOUSE_BUTTON.LEFT);
	assert.equal(press.qtButtons, QT_MOUSE_BUTTON.LEFT);
	assert.equal(press.qtModifiers, QT_MODIFIER.SHIFT | QT_MODIFIER.CTRL);
	assert.equal(press.position.x, 200);
	assert.equal(press.position.y, 400);

	const move = translatePointerEvent(
		{ kind: 'move', clientX: 120, clientY: 210, button: 1, buttons: 0x6, altKey: true },
		rect,
		qogre,
		1,
	);
	assert.equal(move.targetVa, STUDIO_DND_INPUT_VAS.QOGRE_MOUSE_MOVE);
	assert.equal(move.qtButton, QT_MOUSE_BUTTON.MIDDLE);
	assert.equal(move.qtButtons, QT_MOUSE_BUTTON.RIGHT | QT_MOUSE_BUTTON.MIDDLE);
	assert.equal(move.qtModifiers, QT_MODIFIER.ALT);

	const release = translatePointerEvent(
		{ kind: 'release', clientX: 120, clientY: 210, button: 2, buttons: 0x0, metaKey: true },
		rect,
		qogre,
		1,
	);
	assert.equal(release.targetVa, STUDIO_DND_INPUT_VAS.QOGRE_MOUSE_RELEASE);
	assert.equal(release.qtButton, QT_MOUSE_BUTTON.RIGHT);
	assert.equal(release.qtButtons, QT_MOUSE_BUTTON.NONE);
	assert.equal(release.qtModifiers, QT_MODIFIER.META);
});

test('translateWheelEvent inverts sign and scales pixel, line, and page deltas', () => {
	const rect = { left: 0, top: 0, width: 800, height: 600 };
	const qogre = { width: 800, height: 600 };

	const pixel = translateWheelEvent(
		{ clientX: 400, clientY: 300, deltaX: 10, deltaY: -120, deltaMode: 0 },
		rect,
		qogre,
	);
	assert.equal(pixel.targetVa, STUDIO_DND_INPUT_VAS.QOGRE_WHEEL);
	assert.equal(pixel.angleDeltaX, -10);
	assert.equal(pixel.angleDeltaY, 120);

	const line = translateWheelEvent(
		{ clientX: 400, clientY: 300, deltaX: 0, deltaY: 3, deltaMode: 1, ctrlKey: true },
		rect,
		qogre,
	);
	assert.equal(line.angleDeltaY, -120);
	assert.equal(line.qtModifiers, QT_MODIFIER.CTRL);

	const page = translateWheelEvent(
		{ clientX: 400, clientY: 300, deltaX: -1, deltaY: 1, deltaMode: 2 },
		rect,
		qogre,
	);
	assert.equal(page.angleDeltaX, 120);
	assert.equal(page.angleDeltaY, -120);
});

test('translateKeyEvent maps printable, special, and modifier keys', () => {
	const press = translateKeyEvent({
		kind: 'press',
		key: 'w',
		code: 'KeyW',
		shiftKey: true,
		repeat: true,
	});
	assert.equal(press.targetVa, STUDIO_DND_INPUT_VAS.QOGRE_KEY);
	assert.equal(press.qtKey, 'W'.charCodeAt(0));
	assert.equal(press.qtModifiers, QT_MODIFIER.SHIFT);
	assert.equal(press.isAutoRepeat, true);
	assert.equal(press.text, 'w');

	const release = translateKeyEvent({
		kind: 'release',
		key: 'w',
		code: 'KeyW',
	});
	assert.equal(release.text, '');
	assert.equal(release.isAutoRepeat, false);

	const esc = translateKeyEvent({ kind: 'press', key: 'Escape', code: 'Escape' });
	assert.equal(esc.qtKey, 0x01000000);
	assert.equal(esc.text, '');

	const f5 = translateKeyEvent({ kind: 'press', key: 'F5', code: 'F5' });
	assert.equal(f5.qtKey, 0x01000034);
});

test('ToolboxDragController enforces idle -> dragging -> dropped | cancelled lifecycle', () => {
	const controller = new ToolboxDragController();
	const payload = buildStudioMimePayload(makeBinaryHeader(true), 'rbxm', 99);
	const rect = { left: 0, top: 0, width: 500, height: 400 };
	const qogre = { width: 500, height: 400 };
	const p0 = mapCanvasPointerToQogre({ x: 10, y: 20 }, rect, qogre);
	const p1 = mapCanvasPointerToQogre({ x: 120, y: 240 }, rect, qogre);
	const p2 = mapCanvasPointerToQogre({ x: 300, y: 260 }, rect, qogre);

	assert.equal(controller.getState(), 'idle');
	assert.throws(() => controller.updateDrag(p1), /idle/);
	assert.throws(() => controller.commitDrop(p1), /idle/);
	assert.throws(() => controller.cancelDrag(), /idle/);

	const started = controller.beginDrag(payload, p0);
	assert.equal(started.state, 'dragging');
	assert.deepEqual(started.origin, p0);
	assert.throws(() => controller.beginDrag(payload, p1), /already active/);

	const moved = controller.updateDrag(p1);
	assert.equal(moved.state, 'dragging');
	assert.deepEqual(moved.current, p1);

	const drop = controller.commitDrop(p2);
	assert.equal(drop.state, 'dropped');
	assert.equal(drop.payload, payload);
	assert.deepEqual(drop.dropPoint, p2);
	assert.equal(drop.dropHandlerVa, STUDIO_DND_INPUT_VAS.DROP_HANDLER);
	assert.equal(drop.deserializeVa, STUDIO_DND_INPUT_VAS.SERIALIZER_BINARY_DESERIALIZE);
	assert.equal(drop.insertVa, STUDIO_DND_INPUT_VAS.DATAMODEL_INSERT);
	assert.equal(controller.getState(), 'dropped');
	assert.throws(() => controller.updateDrag(p1), /dropped/);
	assert.throws(() => controller.commitDrop(p1), /dropped/);
	assert.throws(() => controller.cancelDrag(), /dropped/);

	// Re-arm after dropped -> cancelled transition.
	controller.beginDrag(payload, p0);
	const cancelled = controller.cancelDrag('escape-key');
	assert.equal(cancelled.state, 'cancelled');
	assert.equal(cancelled.cancelReason, 'escape-key');
	assert.equal(controller.getState(), 'cancelled');
	assert.throws(() => controller.commitDrop(), /cancelled/);
});

test('mapCanvasPointerToQogre and translateWheelEvent avoid -0 and accurately flag right-edge clamping', () => {
	const rect = { left: 100, top: 50, width: 400, height: 300 };
	const qogre = { width: 400, height: 300 };

	// Slightly outside left/top edge by < 0.5px must clamp to positive 0, never -0.
	const nearLow = mapCanvasPointerToQogre({ x: 99.9, y: 49.9 }, rect, qogre, 2);
	assert.equal(Object.is(nearLow.x, 0), true);
	assert.equal(Object.is(nearLow.y, 0), true);
	assert.equal(Object.is(nearLow.logicalX, 0), true);
	assert.equal(Object.is(nearLow.logicalY, 0), true);
	assert.equal(nearLow.clamped, true);

	// Sub-pixel inside the last valid pixel (399.4 -> rounds to 399) is not clamped at DPR 1.
	const insideEdge = mapCanvasPointerToQogre({ x: 499.4, y: 349.4 }, rect, qogre, 1);
	assert.equal(insideEdge.logicalX, 399);
	assert.equal(insideEdge.logicalY, 299);
	assert.equal(insideEdge.clamped, false);

	// Exact right/bottom boundary (relX=400 -> rounds to 400 > 399) is clamped.
	const pastEdge = mapCanvasPointerToQogre({ x: 500, y: 350 }, rect, qogre, 1);
	assert.equal(pastEdge.logicalX, 399);
	assert.equal(pastEdge.logicalY, 299);
	assert.equal(pastEdge.clamped, true);

	// Wheel delta of 0 must yield +0, never -0 after sign inversion.
	const wheel = translateWheelEvent(
		{ clientX: 150, clientY: 100, deltaX: 0, deltaY: 0, deltaMode: 0 },
		rect,
		qogre,
	);
	assert.equal(Object.is(wheel.angleDeltaX, 0), true);
	assert.equal(Object.is(wheel.angleDeltaY, 0), true);

	// Negative zero assetId normalizes to +0.
	const payload = buildStudioMimePayload(makeBinaryHeader(true), 'rbxm', -0);
	assert.equal(Object.is(payload.assetId, 0), true);
});
