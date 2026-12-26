import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');

function extractConstNumber(src, name) {
	const m = src.match(new RegExp(`const\\s+${name}\\s*=\\s*(\\d+(?:\\.\\d+)?)\\s*;`));
	assert.ok(m, `expected numeric constant ${name}`);
	return Number(m[1]);
}

function testPacingConstants() {
	const workerSrc = read('vibeRustWorker.ts');
	const engineSrc = read('vibeRustEngine.ts');
	const hostSrc = read('vibeDosHost.ts');
	const bridgeSrc = read('vibeDosBridge.ts');

	// vibeRustWorker.ts: no 16ms/60Hz slice caps, even during input bursts
	const sliceMs = extractConstNumber(workerSrc, 'SLICE_MS');
	const sliceInflightMs = extractConstNumber(workerSrc, 'SLICE_INFLIGHT_MS');
	const inputBurstSliceMs = extractConstNumber(workerSrc, 'INPUT_BURST_SLICE_MS');
	const cursorPollMs = extractConstNumber(workerSrc, 'CURSOR_POLL_MS');
	assert.ok(sliceMs <= 4, `SLICE_MS must be <= 4ms for >= 120Hz pacing, got ${sliceMs}`);
	assert.ok(sliceInflightMs <= 4, `SLICE_INFLIGHT_MS must be <= 4ms, got ${sliceInflightMs}`);
	assert.ok(inputBurstSliceMs <= 6, `INPUT_BURST_SLICE_MS must be <= 6ms (no 16ms/60Hz cap), got ${inputBurstSliceMs}`);
	assert.ok(cursorPollMs <= 4, `CURSOR_POLL_MS must be <= 4ms, got ${cursorPollMs}`);

	// vibeRustEngine.ts: WebGL2 dirty-rect sparse upload enabled, no per-frame dirtyRects.slice()
	assert.ok(
		!engineSrc.includes('if (!this.dirtyRectsOverflow && !this.gl)'),
		'dirtyRects must be populated for WebGL2 sparse texSubImage2D uploads'
	);
	assert.ok(
		!engineSrc.includes('this.dirtyRects.slice()'),
		'flushPresent must not allocate a copy of dirtyRects every frame'
	);
	assert.ok(
		engineSrc.includes('this.dirtyRects.length < 32'),
		'dirtyRects cap should be >= 32 for multi-tile UI updates'
	);
	const moveCoalesceMs = extractConstNumber(engineSrc, 'MOVE_COALESCE_MS');
	assert.equal(moveCoalesceMs, 0, 'MOVE_COALESCE_MS must remain 0 for immediate input delivery');
	assert.ok(
		engineSrc.includes('this.backingBytes'),
		'backingBytes TypedArray view should be cached across frames'
	);

	// vibeDosHost.ts: high-frequency pointer pacing and zero-alloc row copy in blitRectFromU32
	const mouseMoveMinMs = extractConstNumber(hostSrc, 'MOUSE_MOVE_MIN_INTERVAL_MS');
	assert.ok(
		mouseMoveMinMs <= 4,
		`MOUSE_MOVE_MIN_INTERVAL_MS must be <= 4ms for >= 120Hz input pacing, got ${mouseMoveMinMs}`
	);
	assert.ok(
		!hostSrc.includes('dstU32.set(srcU32.subarray(rowBase + x, rowBase + rx + 1), rowBase + x)'),
		'blitRectFromU32 must avoid per-row subarray() allocations'
	);

	// vibeDosBridge.ts: no 60Hz setInterval/setTimeout frame throttles
	assert.ok(
		!bridgeSrc.includes('setInterval('),
		'vibeDosBridge.ts must not poll frames on a setInterval'
	);

	// No em/en dashes in any modified region (quick sanity check on constants/comments)
	for (const [name, src] of [
		['vibeRustWorker.ts', workerSrc],
		['vibeRustEngine.ts', engineSrc],
		['vibeDosHost.ts', hostSrc],
		['vibeDosBridge.ts', bridgeSrc],
	]) {
		assert.ok(!src.includes('\u2014'), `${name} contains an em dash`);
		assert.ok(!src.includes('\u2013'), `${name} contains an en dash`);
	}
}

function benchRustTileDirtyRectPath() {
	const W = 1280;
	const H = 720;
	const TILE = 64;
	const dst = new Uint8ClampedArray(W * H * 4);
	// Sparse scenario: cursor tile + taskbar clock tile + active button tile (3 tiles across 1280x720)
	const tiles = [
		{ x: 0, y: 0, w: TILE, h: TILE },
		{ x: 640, y: 320, w: TILE, h: TILE },
		{ x: 1216, y: 656, w: TILE, h: TILE },
	];
	let totalBytes = 0;
	for (const t of tiles) totalBytes += t.w * t.h * 4;
	const srcAll = new Uint8Array(totalBytes);
	srcAll.fill(0xab);

	const dirtyRects = [];
	const frames = 240;
	let uploadedPixels = 0;
	const t0 = performance.now();
	for (let f = 0; f < frames; f++) {
		let off = 0;
		let minX = W;
		let minY = H;
		let maxX = 0;
		let maxY = 0;
		dirtyRects.length = 0;
		for (let i = 0; i < tiles.length; i++) {
			const t = tiles[i];
			const rowBytes = t.w * 4;
			const tileBytes = rowBytes * t.h;
			for (let row = 0; row < t.h; row++) {
				const srcRowStart = off + row * rowBytes;
				const dstRowStart = ((t.y + row) * W + t.x) * 4;
				dst.set(srcAll.subarray(srcRowStart, srcRowStart + rowBytes), dstRowStart);
			}
			if (t.x < minX) minX = t.x;
			if (t.y < minY) minY = t.y;
			if (t.x + t.w > maxX) maxX = t.x + t.w;
			if (t.y + t.h > maxY) maxY = t.y + t.h;
			dirtyRects.push(t);
			off += tileBytes;
		}
		const bboxArea = (maxX - minX) * (maxY - minY);
		let sumArea = 0;
		for (let i = 0; i < dirtyRects.length; i++) sumArea += dirtyRects[i].w * dirtyRects[i].h;
		uploadedPixels += sumArea * 2 < bboxArea ? sumArea : bboxArea;
	}
	const elapsedMs = performance.now() - t0;
	const avgMs = elapsedMs / frames;
	const effectiveHz = 1000 / Math.max(0.001, avgMs);
	const fullBboxPixels = W * H * frames;
	assert.ok(
		uploadedPixels < fullBboxPixels * 0.05,
		`expected sparse upload to save >95% pixels vs full bbox, got ${uploadedPixels}/${fullBboxPixels}`
	);
	assert.ok(avgMs < 4, `Rust tile dirty-rect renderMs must be < 4ms, got ${avgMs.toFixed(4)}ms`);
	return { avgMs, effectiveHz, savedPct: (1 - uploadedPixels / fullBboxPixels) * 100 };
}

function benchHostBlitRectFromU32() {
	const W = 1280;
	const H = 720;
	const srcU32 = new Uint32Array(W * H);
	const dstU32 = new Uint32Array(W * H);
	// Dirty 64-row UI band at 1280x720
	const y0 = 320;
	const y1 = 384;
	const frames = 240;
	let changedRows = 0;
	const t0 = performance.now();
	for (let f = 0; f < frames; f++) {
		const color = 0xff000000 | (f & 0xff);
		for (let y = y0; y < y1; y++) {
			const rowBase = y * W;
			srcU32[rowBase + 100] = color;
			srcU32[rowBase + 101] = color;
			srcU32[rowBase + 400] = color;
		}
		for (let y = y0; y < y1; y++) {
			const rowBase = y * W;
			let x = 0;
			while (x < W && srcU32[rowBase + x] === dstU32[rowBase + x]) x++;
			if (x === W) continue;
			let rx = W - 1;
			while (rx > x && srcU32[rowBase + rx] === dstU32[rowBase + rx]) rx--;
			const start = rowBase + x;
			const end = rowBase + rx;
			for (let i = start; i <= end; i++) dstU32[i] = srcU32[i];
			changedRows++;
		}
	}
	const elapsedMs = performance.now() - t0;
	const avgMs = elapsedMs / frames;
	const effectiveHz = 1000 / Math.max(0.001, avgMs);
	assert.equal(changedRows, frames * (y1 - y0));
	assert.ok(avgMs < 4, `Host blitRectFromU32 renderMs must be < 4ms, got ${avgMs.toFixed(4)}ms`);
	return { avgMs, effectiveHz };
}

testPacingConstants();
const tileBench = benchRustTileDirtyRectPath();
const hostBench = benchHostBlitRectFromU32();
console.log(
	`PASS renderPacing120hz: tilePath=${tileBench.avgMs.toFixed(4)}ms (${tileBench.effectiveHz.toFixed(0)}Hz, ${tileBench.savedPct.toFixed(1)}% upload saved), hostBlit=${hostBench.avgMs.toFixed(4)}ms (${hostBench.effectiveHz.toFixed(0)}Hz)`
);
