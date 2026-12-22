import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import {
	VBIN_FRAME_FLAGS,
	VBIN_HEADER_SIZE,
	VBIN_MAGIC,
	VBIN_MSG_TYPE,
	VBIN_POPUP_RECORD_SIZE,
	VBIN_VERSION,
	VBIN_WINDOW_FLAGS,
	VBIN_WINDOW_RECORD_SIZE,
	VbinFrameEncoder,
	VbinFrameView,
	VbinRingChannel,
} from "./vbinIpc.ts";

function fnv1a32(bytes) {
	let hash = 0x811c9dc5;
	for (let i = 0; i < bytes.length; i++) {
		hash ^= bytes[i];
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash >>> 0;
}

test("VBIN v1 exact wire layout matches specification and Rust vbin_ipc.rs", () => {
	const enc = new VbinFrameEncoder(512);
	const bytes = enc.encodeFrame(
		{
			msgType: VBIN_MSG_TYPE.FrameState,
			frameSeq: 42,
			flags:
				VBIN_FRAME_FLAGS.DIRTY |
				VBIN_FRAME_FLAGS.START_OPEN |
				VBIN_FRAME_FLAGS.HAS_DIRTY_RECT,
			dirtyRect: { x: 10, y: 20, w: 320, h: 240 },
			nextHwnd: 0x1005,
			renderUs: 850,
			editionId: 7,
			cursorId: 3,
			volumePct: 75,
			soundEventId: 2,
		},
		[
			{
				hwnd: 0x1001,
				x: -16,
				y: 48,
				w: 640,
				h: 480,
				zIndex: 10,
				flags: VBIN_WINDOW_FLAGS.FOCUSED | VBIN_WINDOW_FLAGS.TOPMOST,
				appKind: 4,
				title: "Notepad",
			},
			{
				hwnd: 0x1002,
				x: 120,
				y: 90,
				w: 800,
				h: 600,
				zIndex: 5,
				flags: VBIN_WINDOW_FLAGS.MAXIMIZED | VBIN_WINDOW_FLAGS.IFRAME,
				appKind: 9,
				title: "Calc \u03C0",
			},
		],
		[{ x: -4, y: 700, w: 220, h: 340 }],
	);

	// 64 header + 2*24 windows + 1*8 popup + 14 UTF-8 title bytes = 134 bytes
	assert.equal(bytes.byteLength, 134);
	assert.equal(
		String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]),
		"VBIN",
	);

	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	assert.equal(dv.getUint32(0, true), VBIN_MAGIC);
	assert.equal(dv.getUint16(4, true), VBIN_VERSION);
	assert.equal(dv.getUint16(6, true), VBIN_MSG_TYPE.FrameState);
	assert.equal(dv.getUint32(8, true), 42);
	assert.equal(
		dv.getUint32(12, true),
		VBIN_FRAME_FLAGS.DIRTY |
			VBIN_FRAME_FLAGS.START_OPEN |
			VBIN_FRAME_FLAGS.HAS_DIRTY_RECT,
	);
	assert.equal(dv.getUint16(16, true), 10);
	assert.equal(dv.getUint16(18, true), 20);
	assert.equal(dv.getUint16(20, true), 320);
	assert.equal(dv.getUint16(22, true), 240);
	assert.equal(dv.getUint32(24, true), 0x1005);
	assert.equal(dv.getUint32(28, true), 850);
	assert.equal(dv.getUint16(32, true), 2);
	assert.equal(dv.getUint16(34, true), 1);
	assert.equal(bytes[36], 7);
	assert.equal(bytes[37], 3);
	assert.equal(bytes[38], 75);
	assert.equal(bytes[39], 2);
	assert.equal(dv.getUint32(40, true), 120);
	assert.equal(dv.getUint32(44, true), 14);
	for (let i = 48; i < 64; i++) {
		assert.equal(bytes[i], 0, `reserved byte ${i} must be 0`);
	}

	const view = VbinFrameView.parse(bytes);
	const hdr = view.readHeader();
	assert.equal(hdr.version, 1);
	assert.equal(hdr.msgType, VBIN_MSG_TYPE.FrameState);
	assert.equal(hdr.frameSeq, 42);
	assert.deepEqual(hdr.dirtyRect, { x: 10, y: 20, w: 320, h: 240 });
	assert.equal(hdr.nextHwnd, 0x1005);
	assert.equal(hdr.renderUs, 850);
	assert.equal(hdr.windowCount, 2);
	assert.equal(hdr.popupCount, 1);
	assert.equal(hdr.editionId, 7);
	assert.equal(hdr.cursorId, 3);
	assert.equal(hdr.volumePct, 75);
	assert.equal(hdr.soundEventId, 2);
	assert.equal(hdr.stringTableOffset, 120);
	assert.equal(hdr.stringTableBytes, 14);

	const w0 = view.readWindow(0);
	assert.deepEqual(w0, {
		hwnd: 0x1001,
		x: -16,
		y: 48,
		w: 640,
		h: 480,
		zIndex: 10,
		flags: VBIN_WINDOW_FLAGS.FOCUSED | VBIN_WINDOW_FLAGS.TOPMOST,
		appKind: 4,
		titleOff: 0,
		titleLen: 7,
		pad: 0,
	});
	assert.equal(view.windowTitle(0), "Notepad");

	const w1 = view.readWindow(1);
	assert.equal(w1.hwnd, 0x1002);
	assert.equal(w1.titleOff, 7);
	assert.equal(w1.titleLen, 7);
	assert.equal(view.windowTitle(1), "Calc \u03C0");

	const p0 = view.readPopup(0);
	assert.deepEqual(p0, { x: -4, y: 700, w: 220, h: 340 });
});

test("VBIN lazy string table does not decode UTF-8 until windowTitle() is requested", () => {
	const enc = new VbinFrameEncoder(256);
	const encoded = enc.encodeFrame(
		{
			msgType: VBIN_MSG_TYPE.FrameState,
			frameSeq: 9,
			flags: VBIN_FRAME_FLAGS.DIRTY,
			nextHwnd: 10,
			renderUs: 100,
			editionId: 1,
			cursorId: 0,
			volumePct: 50,
			soundEventId: 0,
		},
		[
			{
				hwnd: 7,
				x: 1,
				y: 2,
				w: 300,
				h: 200,
				zIndex: 1,
				flags: VBIN_WINDOW_FLAGS.FOCUSED,
				appKind: 2,
				title: "AB",
			},
			{
				hwnd: 8,
				x: 10,
				y: 20,
				w: 100,
				h: 100,
				zIndex: 2,
				flags: 0,
				appKind: 3,
				title: "",
			},
		],
		[],
	);

	const corrupted = new Uint8Array(encoded);
	const strOff = VBIN_HEADER_SIZE + 2 * VBIN_WINDOW_RECORD_SIZE;
	corrupted[strOff] = 0xff;
	corrupted[strOff + 1] = 0xfe;

	// Parsing and reading fixed fields must succeed without touching string bytes.
	const view = VbinFrameView.parse(corrupted);
	assert.equal(view.windowHwnd(0), 7);
	assert.equal(view.windowHwnd(1), 8);
	assert.equal(view.windowTitle(1), "");
	// Only decoding window 0's corrupted title throws.
	assert.throws(() => view.windowTitle(0));
});

test("VbinFrameEncoder reuses pre-allocated buffer with zero reallocations", () => {
	const enc = new VbinFrameEncoder(2048);
	const initialCap = enc.capacity;
	const firstSlice = enc.encodeFrame(
		{
			msgType: VBIN_MSG_TYPE.HotResumeDelta,
			frameSeq: 1,
			flags: VBIN_FRAME_FLAGS.MUTED,
			nextHwnd: 50,
			renderUs: 320,
			editionId: 3,
			cursorId: 1,
			volumePct: 0,
			soundEventId: 0,
		},
		[
			{
				hwnd: 1,
				x: 0,
				y: 0,
				w: 640,
				h: 480,
				zIndex: 0,
				flags: VBIN_WINDOW_FLAGS.MINIMIZED,
				appKind: 1,
				title: "cmd.exe",
			},
		],
	);
	const firstBuf = firstSlice.buffer;

	for (let seq = 2; seq <= 1000; seq++) {
		const slice = enc.encodeFrame(
			{
				msgType: VBIN_MSG_TYPE.HotResumeDelta,
				frameSeq: seq,
				flags: VBIN_FRAME_FLAGS.MUTED,
				nextHwnd: 50,
				renderUs: 320,
				editionId: 3,
				cursorId: 1,
				volumePct: 0,
				soundEventId: 0,
			},
			[
				{
					hwnd: 1,
					x: 0,
					y: 0,
					w: 640,
					h: 480,
					zIndex: 0,
					flags: VBIN_WINDOW_FLAGS.MINIMIZED,
					appKind: 1,
					title: "cmd.exe",
				},
			],
		);
		assert.equal(slice.buffer, firstBuf);
	}
	assert.equal(enc.capacity, initialCap);
});

test("VbinRingChannel SharedArrayBuffer SPSC ring buffer round-trip and wrap-around", () => {
	// Intentionally small ring (1024 bytes) to exercise wrap-around and backpressure.
	const producer = VbinRingChannel.createShared(1024);
	assert.equal(producer.mode, "sab");
	assert.ok(producer.sharedBuffer instanceof SharedArrayBuffer);

	const consumer = VbinRingChannel.fromSharedBuffer(producer.sharedBuffer);
	const enc = new VbinFrameEncoder(1024);
	const view = new VbinFrameView();

	// Push and pop 200 variable-size frames across many ring wrap-arounds.
	for (let seq = 0; seq < 200; seq++) {
		const title = `Win-${seq}-${"x".repeat(seq % 23)}`;
		const frame = enc.encodeFrame(
			{
				msgType: VBIN_MSG_TYPE.FrameState,
				frameSeq: seq,
				flags: VBIN_FRAME_FLAGS.DIRTY,
				dirtyRect: { x: seq & 0xff, y: 12, w: 400, h: 300 },
				nextHwnd: 100 + seq,
				renderUs: 500 + seq,
				editionId: 10,
				cursorId: seq & 7,
				volumePct: 80,
				soundEventId: 0,
			},
			[
				{
					hwnd: 1000 + seq,
					x: -50 + seq,
					y: 30,
					w: 800,
					h: 600,
					zIndex: 1,
					flags: VBIN_WINDOW_FLAGS.FOCUSED,
					appKind: 5,
					title,
				},
			],
			[{ x: 10, y: 20, w: 120, h: 40 }],
		);
		const expectedHash = fnv1a32(frame);
		assert.equal(producer.push(frame), true, `push failed at seq ${seq}`);

		const popped = consumer.pop();
		assert.ok(popped !== null, `pop returned null at seq ${seq}`);
		assert.equal(fnv1a32(popped), expectedHash);

		view.bind(popped);
		assert.equal(view.frameSeq, seq);
		assert.equal(view.windowHwnd(0), 1000 + seq);
		assert.equal(view.windowTitle(0), title);
		assert.deepEqual(view.readPopup(0), { x: 10, y: 20, w: 120, h: 40 });
	}
	assert.equal(consumer.pop(), null);

	// Backpressure check: fill ring without draining until push returns false.
	const sample = enc.encodeFrame(
		{
			msgType: VBIN_MSG_TYPE.AudioEvent,
			frameSeq: 999,
			flags: 0,
			nextHwnd: 1,
			renderUs: 10,
			editionId: 1,
			cursorId: 0,
			volumePct: 100,
			soundEventId: 4,
		},
		[],
	);
	let pushed = 0;
	while (producer.push(sample)) {
		pushed++;
		if (pushed > 100) {
			break;
		}
	}
	assert.ok(pushed > 0 && pushed < 100);
	assert.equal(producer.droppedCount, 1);

	let drained = 0;
	const n = consumer.drain((buf) => {
		view.bind(buf);
		assert.equal(view.msgType, VBIN_MSG_TYPE.AudioEvent);
		assert.equal(view.soundEventId, 4);
		drained++;
	});
	assert.equal(n, pushed);
	assert.equal(drained, pushed);
});

test("VbinRingChannel Transferable ArrayBuffer fallback mode", () => {
	const received = [];
	const mockPort = {
		postMessage(msg, transfer) {
			assert.ok(msg instanceof ArrayBuffer);
			assert.equal(transfer.length, 1);
			assert.equal(transfer[0], msg);
			received.push(msg);
		},
	};

	const tx = VbinRingChannel.createTransfer(mockPort);
	const rx = VbinRingChannel.createTransfer();
	const enc = new VbinFrameEncoder(1024);
	const view = new VbinFrameView();

	const owned = enc.encodeFrameToOwnedBuffer(
		{
			msgType: VBIN_MSG_TYPE.ShellCommand,
			frameSeq: 77,
			flags: VBIN_FRAME_FLAGS.SEARCH_OPEN,
			nextHwnd: 4096,
			renderUs: 250,
			editionId: 11,
			cursorId: 4,
			volumePct: 65,
			soundEventId: 1,
		},
		[
			{
				hwnd: 0x2001,
				x: 100,
				y: 100,
				w: 1024,
				h: 768,
				zIndex: 8,
				flags: VBIN_WINDOW_FLAGS.FOCUSED,
				appKind: 7,
				title: "Task Manager",
			},
		],
	);
	assert.equal(tx.pushTransfer(owned), true);
	assert.equal(received.length, 1);

	assert.equal(rx.receiveTransfer(received[0]), true);
	assert.equal(rx.popView(view), true);
	assert.equal(view.msgType, VBIN_MSG_TYPE.ShellCommand);
	assert.equal(view.frameSeq, 77);
	assert.equal(view.windowTitle(0), "Task Manager");
	assert.equal(rx.popView(view), false);
});

test("Head-to-head microbenchmark: 10,000 frames (8 windows + 2 popups) VBIN vs JSON", () => {
	const ITERATIONS = 10_000;
	const meta = {
		msgType: VBIN_MSG_TYPE.FrameState,
		frameSeq: 1,
		flags:
			VBIN_FRAME_FLAGS.DIRTY |
			VBIN_FRAME_FLAGS.HAS_DIRTY_RECT |
			VBIN_FRAME_FLAGS.TRAY_OPEN,
		dirtyRect: { x: 40, y: 28, w: 1024, h: 720 },
		nextHwnd: 0x1020,
		renderUs: 640,
		editionId: 11,
		cursorId: 1,
		volumePct: 85,
		soundEventId: 0,
	};

	const windows = [
		{
			hwnd: 0x1001,
			x: 40,
			y: 28,
			w: 960,
			h: 640,
			zIndex: 8,
			flags: VBIN_WINDOW_FLAGS.FOCUSED,
			appKind: 1,
			title: "File Explorer - C:\\Users\\Admin\\Desktop",
		},
		{
			hwnd: 0x1002,
			x: 120,
			y: 80,
			w: 720,
			h: 480,
			zIndex: 7,
			flags: 0,
			appKind: 2,
			title: "Untitled - Notepad",
		},
		{
			hwnd: 0x1003,
			x: 240,
			y: 110,
			w: 640,
			h: 400,
			zIndex: 6,
			flags: VBIN_WINDOW_FLAGS.IFRAME,
			appKind: 3,
			title: "Command Prompt - cmd.exe",
		},
		{
			hwnd: 0x1004,
			x: 310,
			y: 140,
			w: 360,
			h: 480,
			zIndex: 5,
			flags: VBIN_WINDOW_FLAGS.TOPMOST,
			appKind: 4,
			title: "Calculator",
		},
		{
			hwnd: 0x1005,
			x: 80,
			y: 60,
			w: 840,
			h: 580,
			zIndex: 4,
			flags: VBIN_WINDOW_FLAGS.MINIMIZED,
			appKind: 5,
			title: "Task Manager",
		},
		{
			hwnd: 0x1006,
			x: 160,
			y: 95,
			w: 780,
			h: 520,
			zIndex: 3,
			flags: VBIN_WINDOW_FLAGS.MAXIMIZED,
			appKind: 6,
			title: "Control Panel\\System and Security",
		},
		{
			hwnd: 0x1007,
			x: 200,
			y: 130,
			w: 680,
			h: 460,
			zIndex: 2,
			flags: 0,
			appKind: 7,
			title: "Paint - screenshot.png",
		},
		{
			hwnd: 0x1008,
			x: 280,
			y: 160,
			w: 520,
			h: 360,
			zIndex: 1,
			flags: 0,
			appKind: 8,
			title: "Registry Editor",
		},
	];

	const popups = [
		{ x: 0, y: 420, w: 380, h: 480 },
		{ x: 1080, y: 690, w: 200, h: 180 },
	];

	const jsonPayload = {
		version: VBIN_VERSION,
		msgType: meta.msgType,
		frameSeq: meta.frameSeq,
		flags: meta.flags,
		dirtyRect: meta.dirtyRect,
		nextHwnd: meta.nextHwnd,
		renderUs: meta.renderUs,
		editionId: meta.editionId,
		cursorId: meta.cursorId,
		volumePct: meta.volumePct,
		soundEventId: meta.soundEventId,
		windows,
		popups,
	};

	const encoder = new VbinFrameEncoder(4096);
	const view = new VbinFrameView();
	const popupScratch = { x: 0, y: 0, w: 0, h: 0 };

	// Verify wire byte sizes.
	const vbinSample = encoder.encodeFrame(meta, windows, popups);
	const jsonSample = JSON.stringify(jsonPayload);
	const vbinBytes = vbinSample.byteLength;
	const jsonBytes = Buffer.byteLength(jsonSample, "utf8");
	const sizeReductionPct = ((jsonBytes - vbinBytes) / jsonBytes) * 100;

	assert.equal(
		vbinBytes,
		VBIN_HEADER_SIZE +
			windows.length * VBIN_WINDOW_RECORD_SIZE +
			popups.length * VBIN_POPUP_RECORD_SIZE +
			view.bind(vbinSample).stringTableBytes,
	);
	assert.ok(vbinBytes < jsonBytes);

	// Warmup JIT for both paths.
	for (let i = 0; i < 1000; i++) {
		meta.frameSeq = i;
		const b = encoder.encodeFrame(meta, windows, popups);
		view.bind(b);
		jsonPayload.frameSeq = i;
		JSON.parse(JSON.stringify(jsonPayload));
	}

	// Benchmark VBIN encode + zero-copy decode (steady-state frame: header + 8 windows + 2 popups).
	let vbinChecksum = 0;
	const tVbinStart = performance.now();
	for (let i = 0; i < ITERATIONS; i++) {
		meta.frameSeq = i;
		const b = encoder.encodeFrame(meta, windows, popups);
		view.bind(b);
		let acc = view.frameSeq + view.flags + view.dirtyRectW;
		const wc = view.windowCount;
		for (let w = 0; w < wc; w++) {
			acc +=
				view.windowHwnd(w) +
				view.windowX(w) +
				view.windowY(w) +
				view.windowW(w) +
				view.windowH(w) +
				view.windowFlags(w);
		}
		const pc = view.popupCount;
		for (let p = 0; p < pc; p++) {
			view.readPopup(p, popupScratch);
			acc += popupScratch.x + popupScratch.w;
		}
		vbinChecksum = (vbinChecksum + acc) | 0;
	}
	const vbinMs = performance.now() - tVbinStart;

	// Benchmark JSON.stringify + JSON.parse.
	let jsonChecksum = 0;
	const tJsonStart = performance.now();
	for (let i = 0; i < ITERATIONS; i++) {
		jsonPayload.frameSeq = i;
		const parsed = JSON.parse(JSON.stringify(jsonPayload));
		let acc = parsed.frameSeq + parsed.flags + parsed.dirtyRect.w;
		const ws = parsed.windows;
		for (let w = 0; w < ws.length; w++) {
			const win = ws[w];
			acc += win.hwnd + win.x + win.y + win.w + win.h + win.flags;
		}
		const ps = parsed.popups;
		for (let p = 0; p < ps.length; p++) {
			acc += ps[p].x + ps[p].w;
		}
		jsonChecksum = (jsonChecksum + acc) | 0;
	}
	const jsonMs = performance.now() - tJsonStart;

	assert.equal(vbinChecksum, jsonChecksum);
	const speedup = jsonMs / vbinMs;

	console.log(
		`[VBIN v1 Benchmark] ${ITERATIONS} frames (8 windows + 2 popups): ` +
			`VBIN=${vbinMs.toFixed(2)}ms, JSON=${jsonMs.toFixed(2)}ms ` +
			`(${speedup.toFixed(2)}x faster) | ` +
			`wire size: VBIN=${vbinBytes}B vs JSON=${jsonBytes}B ` +
			`(${sizeReductionPct.toFixed(1)}% smaller)`,
	);

	if (process.env.VIBEOS_PERF_ASSERT === '1') {
		assert.ok(speedup > 1, `Expected VBIN to be faster than JSON, got ${speedup}x`);
	}
});
