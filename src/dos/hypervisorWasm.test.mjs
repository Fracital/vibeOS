import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { performance } from 'node:perf_hooks';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	buildHypervisorWasmBytes,
	createHypervisorWasm,
	detectWasmSimd128,
	DirtyTileTracker,
	HltIdleWarper,
	HyperVApicAssistPage,
	HyperVReferenceTscPage,
	HV_APIC_ASSIST_NO_EOI_BIT,
	HV_PAGE_SIZE,
	HV_REF_TSC_OFFSET_OFF,
	HV_REF_TSC_RESERVED1_OFF,
	HV_REF_TSC_SCALE_OFF,
	HV_REF_TSC_SEQ_OFF,
	HV_X64_MSR_APIC_ASSIST_PAGE,
	HV_X64_MSR_REFERENCE_TSC,
	TLB_BYTE_SIZE,
} = await import('./hypervisorWasm.ts');

function xorshift32(seed) {
	let s = seed >>> 0;
	return () => {
		s ^= s << 13;
		s ^= s >>> 17;
		s ^= s << 5;
		return s >>> 0;
	};
}

function fillPseudoRandom(u8, seed) {
	const rng = xorshift32(seed);
	for (let i = 0; i < u8.length; i++) {
		u8[i] = rng() & 0xFF;
	}
}

function jsCrc32c(bytes, seed = 0) {
	let crc = (seed ^ 0xFFFFFFFF) >>> 0;
	for (let i = 0; i < bytes.length; i++) {
		crc ^= bytes[i];
		for (let b = 0; b < 8; b++) {
			crc = (crc >>> 1) ^ (-(crc & 1) & 0x82F63B78);
		}
	}
	return (crc ^ 0xFFFFFFFF) >>> 0;
}

function jsAlphaBlendPixelStraight(dstPx, srcPx) {
	const sa = (srcPx >>> 24) & 0xFF;
	if (sa === 0) return dstPx >>> 0;
	if (sa === 255) return srcPx >>> 0;
	const invA = 255 - sa;
	const sr = srcPx & 0xFF;
	const sg = (srcPx >>> 8) & 0xFF;
	const sb = (srcPx >>> 16) & 0xFF;
	const dr = dstPx & 0xFF;
	const dg = (dstPx >>> 8) & 0xFF;
	const db = (dstPx >>> 16) & 0xFF;
	const da = (dstPx >>> 24) & 0xFF;
	const div255 = (x) => ((x + 128 + ((x + 128) >>> 8)) >>> 8);
	const outR = div255(sr * sa + dr * invA);
	const outG = div255(sg * sa + dg * invA);
	const outB = div255(sb * sa + db * invA);
	const outA = sa + div255(da * invA);
	return (outR | (outG << 8) | (outB << 16) | (outA << 24)) >>> 0;
}

function jsAlphaBlendPixelPremul(dstPx, srcPx) {
	const sa = (srcPx >>> 24) & 0xFF;
	if (sa === 0) return dstPx >>> 0;
	if (sa === 255) return srcPx >>> 0;
	const invA = 255 - sa;
	const sr = srcPx & 0xFF;
	const sg = (srcPx >>> 8) & 0xFF;
	const sb = (srcPx >>> 16) & 0xFF;
	const dr = dstPx & 0xFF;
	const dg = (dstPx >>> 8) & 0xFF;
	const db = (dstPx >>> 16) & 0xFF;
	const da = (dstPx >>> 24) & 0xFF;
	const div255 = (x) => ((x + 128 + ((x + 128) >>> 8)) >>> 8);
	const outR = Math.min(255, sr + div255(dr * invA));
	const outG = Math.min(255, sg + div255(dg * invA));
	const outB = Math.min(255, sb + div255(db * invA));
	const outA = sa + div255(da * invA);
	return (outR | (outG << 8) | (outB << 16) | (outA << 24)) >>> 0;
}

test('WASM32 module validates and compiles in both SIMD128 and i64 fallback modes', () => {
	const scalarBytes = buildHypervisorWasmBytes(false);
	assert.equal(WebAssembly.validate(scalarBytes), true);
	const scalar = createHypervisorWasm({ useSimd: false, initialPages: 4 });
	assert.ok(scalar);
	assert.equal(scalar.simdEnabled, false);

	if (detectWasmSimd128()) {
		const simdBytes = buildHypervisorWasmBytes(true);
		assert.equal(WebAssembly.validate(simdBytes), true);
		const simd = createHypervisorWasm({ useSimd: true, initialPages: 4 });
		assert.ok(simd);
		assert.equal(simd.simdEnabled, true);
	}

	// Verify binding directly onto an external shared WebAssembly.Memory
	const guestMemory = new WebAssembly.Memory({ initial: 4 });
	const attached = createHypervisorWasm({ memory: guestMemory });
	assert.ok(attached);
	assert.equal(attached.ownsMemory, false);
	assert.equal(attached.memory, guestMemory);
});

test('repMovsBulk handles non-overlapping, overlapping forward/backward, and unaligned copies', () => {
	const accel = createHypervisorWasm({ initialPages: 4 });
	assert.ok(accel);
	const base = accel.arenaBaseOff;
	const src = base + 256;
	const dst = base + 8192;
	const len = 4099;

	const sample = new Uint8Array(len);
	fillPseudoRandom(sample, 0x13579BDF);
	accel.bytes.set(sample, src);

	// Non-overlapping copy
	accel.repMovsBulk(dst, src, len);
	assert.deepEqual(accel.bytes.slice(dst, dst + len), sample);

	// Overlapping forward copy (dst > src)
	const fwdDst = src + 17;
	accel.repMovsBulk(fwdDst, src, len);
	assert.deepEqual(accel.bytes.slice(fwdDst, fwdDst + len), sample);

	// Overlapping backward copy (dst < src)
	accel.bytes.set(sample, src);
	const bwdDst = src - 19;
	accel.repMovsBulk(bwdDst, src, len);
	assert.deepEqual(accel.bytes.slice(bwdDst, bwdDst + len), sample);

	// Zero / negative count is a no-op
	accel.repMovsBulk(dst, src, 0);
	accel.repMovsBulk(dst, src, -5);
});

test('repStosBulk, repStosB, and repStosW match exact patterns in SIMD and i64 fallback modes', () => {
	const modes = detectWasmSimd128() ? [false, true] : [false];
	for (const useSimd of modes) {
		const accel = createHypervisorWasm({ useSimd, initialPages: 4 });
		assert.ok(accel);
		const base = accel.arenaBaseOff + 64;

		// Uniform-byte fast path (memory.fill)
		accel.repStosBulk(base, 0xA5A5A5A5, 257);
		for (let i = 0; i < 257; i++) {
			assert.equal(accel.dwords[(base >>> 2) + i], 0xA5A5A5A5);
		}

		// Arbitrary 32-bit pattern across edge counts
		for (const count of [0, 1, 2, 3, 7, 8, 9, 15, 16, 17, 63, 64, 65, 513]) {
			accel.repStosB(base, 0, (count + 4) * 4);
			accel.repStosBulk(base, 0xDEADBEEF, count);
			for (let i = 0; i < count; i++) {
				assert.equal(accel.dwords[(base >>> 2) + i], 0xDEADBEEF, `simd=${useSimd} count=${count} i=${i}`);
			}
			// Guard dword after end untouched
			assert.equal(accel.dwords[(base >>> 2) + count], 0);
		}

		// repStosW with odd word count
		accel.repStosB(base, 0, 64);
		accel.repStosW(base, 0xBEEF, 11);
		const u16 = new Uint16Array(accel.memory.buffer, base, 12);
		for (let i = 0; i < 11; i++) assert.equal(u16[i], 0xBEEF);
		assert.equal(u16[11], 0);
	}
});

test('repScasFind locates exact byte, word, and dword indices including SWAR edge cases', () => {
	const accel = createHypervisorWasm({ initialPages: 4 });
	assert.ok(accel);
	const base = accel.arenaBaseOff + 64;

	// Byte scans (elemSize = 1): test SWAR 8-byte chunks + high-bit bytes + tail
	const len = 103;
	accel.repStosB(base, 0x41, len);
	assert.equal(accel.repScasFind(base, 0x00, len, 1), -1);

	for (const targetVal of [0x00, 0x7F, 0x80, 0xFF, 0x42]) {
		for (const pos of [0, 1, 7, 8, 9, 15, 16, 63, 95, 102]) {
			accel.repStosB(base, 0x41, len);
			accel.bytes[base + pos] = targetVal;
			assert.equal(
				accel.repScasFind(base, targetVal, len, 1),
				pos,
				`byte val=0x${targetVal.toString(16)} pos=${pos}`,
			);
		}
	}

	// Word scans (elemSize = 2)
	const wBase = base + 256;
	const u16 = new Uint16Array(accel.memory.buffer, wBase, 37);
	u16.fill(0x1234);
	assert.equal(accel.repScasFind(wBase, 0x9ABC, 37, 2), -1);
	for (const pos of [0, 3, 4, 15, 36]) {
		u16.fill(0x1234);
		u16[pos] = 0x9ABC;
		assert.equal(accel.repScasFind(wBase, 0x9ABC, 37, 2), pos);
	}

	// Dword scans (elemSize = 4)
	const dBase = base + 512;
	const u32 = new Uint32Array(accel.memory.buffer, dBase, 29);
	u32.fill(0x11223344);
	assert.equal(accel.repScasFind(dBase, 0xCAFEBABE, 29, 4), -1);
	for (const pos of [0, 3, 4, 19, 28]) {
		u32.fill(0x11223344);
		u32[pos] = 0xCAFEBABE;
		assert.equal(accel.repScasFind(dBase, 0xCAFEBABE, 29, 4), pos);
	}

	// Count <= 0 returns -1
	assert.equal(accel.repScasFind(base, 0x41, 0, 1), -1);
});

test('repCmpsScan locates exact first mismatch index across byte, word, and dword elements', () => {
	const accel = createHypervisorWasm({ initialPages: 4 });
	assert.ok(accel);
	const a = accel.arenaBaseOff + 64;
	const b = accel.arenaBaseOff + 4096;

	const raw = new Uint8Array(257);
	fillPseudoRandom(raw, 0xCAFE1234);
	accel.bytes.set(raw, a);
	accel.bytes.set(raw, b);

	assert.equal(accel.repCmpsScan(a, b, 257, 1), -1);
	assert.equal(accel.repCmpsScan(a, b, 128, 2), -1);
	assert.equal(accel.repCmpsScan(a, b, 64, 4), -1);

	for (const pos of [0, 7, 8, 31, 32, 63, 64, 255, 256]) {
		accel.bytes.set(raw, b);
		accel.bytes[b + pos] ^= 0xFF;
		assert.equal(accel.repCmpsScan(a, b, 257, 1), pos);
	}

	// Word mismatch
	accel.bytes.set(raw, b);
	accel.bytes[b + 43 * 2 + 1] ^= 0x01;
	assert.equal(accel.repCmpsScan(a, b, 128, 2), 43);

	// Dword mismatch
	accel.bytes.set(raw, b);
	accel.bytes[b + 59 * 4 + 3] ^= 0x80;
	assert.equal(accel.repCmpsScan(a, b, 64, 4), 59);
});

test('scanDirtyTiles and DirtyTileTracker detect changed 64x64 tiles and return [] on idle frames', () => {
	const modes = detectWasmSimd128() ? [false, true] : [false];
	for (const useSimd of modes) {
		const accel = createHypervisorWasm({ useSimd, initialPages: 128 });
		assert.ok(accel);
		const tracker = new DirtyTileTracker({ accel });

		// Non-multiple-of-64 dimensions (800x600 -> 13x10 tiles)
		const width = 800;
		const height = 600;
		const fb = new Uint32Array(width * height);
		fb.fill(0xFF204060);

		// First frame marks entire screen dirty
		const first = tracker.updateFromRgba32(fb, width, height);
		assert.deepEqual(first, [{ x: 0, y: 0, w: width, h: height }]);

		// Unchanged second frame returns empty array
		const idle = tracker.updateFromRgba32(fb, width, height);
		assert.deepEqual(idle, []);

		// Modify a single pixel at (130, 70) -> tile (2, 1) -> rect (128, 64, 64, 64)
		fb[70 * width + 130] = 0xFFFFFFFF;
		const single = tracker.updateFromRgba32(fb, width, height);
		assert.deepEqual(single, [{ x: 128, y: 64, w: 64, h: 64 }]);

		// Immediately idle again
		assert.deepEqual(tracker.updateFromRgba32(fb, width, height), []);

		// Modify right-edge partial tile (799, 599) -> tile (12, 9) -> rect (768, 576, 32, 24)
		fb[599 * width + 799] = 0xFF00FF00;
		const edge = tracker.updateFromRgba32(fb, width, height);
		assert.deepEqual(edge, [{ x: 768, y: 576, w: 32, h: 24 }]);

		// Modify 2x2 block of tiles (0,0), (1,0), (0,1), (1,1) -> merges into one 128x128 rect
		fb[5 * width + 5] = 0xFF111111;
		fb[5 * width + 70] = 0xFF222222;
		fb[70 * width + 5] = 0xFF333333;
		fb[70 * width + 70] = 0xFF444444;
		const merged = tracker.updateFromRgba32(fb, width, height);
		assert.deepEqual(merged, [{ x: 0, y: 0, w: 128, h: 128 }]);
	}
});

test('alphaBlendRect32 and alphaBlendRect32Premul match JS reference pixel-for-pixel', () => {
	const accel = createHypervisorWasm({ initialPages: 8 });
	assert.ok(accel);

	const width = 64;
	const height = 32;
	const dstStride = (width + 8) * 4;
	const srcStride = (width + 4) * 4;
	const dstOff = accel.arenaBaseOff + 64;
	const srcOff = dstOff + dstStride * height + 64;

	const rng = xorshift32(0x51515151);
	const origDst = new Uint32Array((dstStride >>> 2) * height);
	const srcBuf = new Uint32Array((srcStride >>> 2) * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			origDst[y * (dstStride >>> 2) + x] = rng();
			let sa = rng() & 0xFF;
			if (x === 0) sa = 0;
			else if (x === 1) sa = 255;
			srcBuf[y * (srcStride >>> 2) + x] = ((rng() & 0x00FFFFFF) | (sa << 24)) >>> 0;
		}
	}

	// Straight-alpha src-over
	accel.dwords.set(origDst, dstOff >>> 2);
	accel.dwords.set(srcBuf, srcOff >>> 2);
	accel.alphaBlendRect32(dstOff, srcOff, width, height, dstStride, srcStride);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const idx = y * (dstStride >>> 2) + x;
			const expected = jsAlphaBlendPixelStraight(origDst[idx], srcBuf[y * (srcStride >>> 2) + x]);
			assert.equal(accel.dwords[(dstOff >>> 2) + idx], expected, `straight (${x},${y})`);
		}
	}

	// Pre-multiplied src-over
	accel.dwords.set(origDst, dstOff >>> 2);
	accel.alphaBlendRect32Premul(dstOff, srcOff, width, height, dstStride, srcStride);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const idx = y * (dstStride >>> 2) + x;
			const expected = jsAlphaBlendPixelPremul(origDst[idx], srcBuf[y * (srcStride >>> 2) + x]);
			assert.equal(accel.dwords[(dstOff >>> 2) + idx], expected, `premul (${x},${y})`);
		}
	}
});

test('tlbProbe32 performs branchless 4096-entry tag + permission lookup', () => {
	const accel = createHypervisorWasm({ initialPages: 4 });
	assert.ok(accel);
	const tlbBase = accel.arenaBaseOff + 64;
	accel.ensureCapacity(tlbBase + TLB_BYTE_SIZE);
	accel.tlbFlush32(tlbBase);

	// Empty TLB misses
	assert.equal(accel.tlbProbe32(tlbBase, 0x00401234, false, false), -1);

	// Insert kernel read-only page: VA 0xC0001000 -> PA 0x00123000
	accel.tlbInsert32(tlbBase, 0xC0001000, 0x00123000, false, false);
	assert.equal(accel.tlbProbe32(tlbBase, 0xC0001ABC, false, false), 0x00123ABC);
	assert.equal(accel.tlbProbe32(tlbBase, 0xC0001ABC, true, false), -1); // write denied
	assert.equal(accel.tlbProbe32(tlbBase, 0xC0001ABC, false, true), -1); // user denied

	// Different VPN aliasing same direct-mapped index (0x001) misses
	assert.equal(accel.tlbProbe32(tlbBase, 0xD0001ABC, false, false), -1);

	// Insert user read-write page with high PA >= 2 GiB
	accel.tlbInsert32(tlbBase, 0x7FFF2000, 0x90004000, true, true);
	assert.equal(accel.tlbProbe32(tlbBase, 0x7FFF2456, true, true), 0x90004456);
	assert.equal(accel.tlbProbe32(tlbBase, 0x7FFF2456, false, false), 0x90004456);

	// Flush invalidates all entries
	accel.tlbFlush32(tlbBase);
	assert.equal(accel.tlbProbe32(tlbBase, 0x7FFF2456, false, false), -1);
});

test('crc32cBulk matches Castagnoli standard vector and JS reference in table and fallback modes', () => {
	const accel = createHypervisorWasm({ initialPages: 4 });
	assert.ok(accel);
	const bufOff = accel.arenaBaseOff + 64;

	// Standard RFC 3720 / iSCSI Castagnoli vector: "123456789" -> 0xE3069283
	const vec = new TextEncoder().encode('123456789');
	accel.bytes.set(vec, bufOff);
	assert.equal(accel.crc32cBulk(bufOff, vec.length, 0), 0xE3069283);

	// Incremental chaining
	const part1 = accel.crc32cBulk(bufOff, 4, 0);
	const chained = accel.crc32cBulk(bufOff + 4, 5, part1);
	assert.equal(chained, 0xE3069283);

	// Random buffers across alignment and tail lengths
	const sample = new Uint8Array(4103);
	fillPseudoRandom(sample, 0xABCDEF01);
	accel.bytes.set(sample, bufOff);
	for (const len of [0, 1, 2, 3, 4, 5, 7, 15, 64, 4103]) {
		assert.equal(
			accel.crc32cBulk(bufOff, len, 0),
			jsCrc32c(sample.subarray(0, len), 0),
			`table len=${len}`,
		);
	}

	// Zero-memory bitwise fallback mode (crcTableOff = -1)
	const guestMem = new WebAssembly.Memory({ initial: 2 });
	const fallback = createHypervisorWasm({ memory: guestMem });
	assert.ok(fallback);
	fallback.bytes.set(vec, 128);
	assert.equal(fallback.crc32cBulk(128, vec.length, 0), 0xE3069283);
	fallback.bytes.set(sample, 256);
	assert.equal(fallback.crc32cBulk(256, 513, 0), jsCrc32c(sample.subarray(0, 513), 0));
});

test('HltIdleWarper selects nearest timer, respects IF/pendingIrq, and clamps for responsiveness', () => {
	const warper = new HltIdleWarper({
		cpuHz: 2_000_000_000,
		maxWarpNs: 8_000_000,
		minWarpNs: 1_000,
		inputCooldownNs: 2_000_000,
		inputMaxWarpNs: 1_000_000,
	});

	// Halted with IF=0 cannot warp
	assert.equal(warper.computeWarp(false, { pitNs: 500_000 }).canWarp, false);

	// Pending IRQ cannot warp
	assert.equal(warper.computeWarp(true, { pitNs: 500_000 }, true).canWarp, false);

	// Picks nearest timer (lapic at 250 us beats pit at 1 ms and hpet at 5 ms)
	const d1 = warper.computeWarp(true, { pitNs: 1_000_000, lapicNs: 250_000, hpetNs: 5_000_000 });
	assert.equal(d1.canWarp, true);
	assert.equal(d1.source, 'lapic');
	assert.equal(d1.warpNs, 250_000);
	assert.equal(d1.warpCycles, 500_000); // 250 us at 2 GHz
	assert.equal(d1.clamped, false);

	// Clamps distant RTC deadline (50 ms) to 8 ms maxWarpNs
	const d2 = warper.computeWarp(true, { rtcNs: 50_000_000 });
	assert.equal(d2.canWarp, true);
	assert.equal(d2.source, 'rtc');
	assert.equal(d2.warpNs, 8_000_000);
	assert.equal(d2.clamped, true);

	// Tightens clamp to 1 ms when interactive input just arrived
	warper.notifyInput(100_000_000);
	const d3 = warper.computeWarp(true, { pitNs: 5_000_000 }, false, 100_500_000);
	assert.equal(d3.canWarp, true);
	assert.equal(d3.warpNs, 1_000_000);
	assert.equal(d3.clamped, true);

	// Below minWarpNs does not warp
	const d4 = warper.computeWarp(true, { hpetNs: 500 });
	assert.equal(d4.canWarp, false);

	assert.equal(warper.totalWarps, 3);
	assert.equal(warper.clampedWarps, 2);
});

test('HyperVReferenceTscPage writes exact TLFS 0x40000021 layout and computes 100ns time', () => {
	assert.equal(HV_X64_MSR_REFERENCE_TSC, 0x40000021);
	const guestMem = new Uint8Array(65536);
	const gpa = 0x4000;
	const tscPage = new HyperVReferenceTscPage(2_000_000_000, 5_000n);

	// Enable MSR at GPA 0x4000 (bit 0 = enable)
	tscPage.writeMsr(gpa | 1, 0, guestMem);
	assert.equal(tscPage.enabled, true);
	assert.equal(tscPage.gpa, BigInt(gpa));

	// Verify exact 4 KiB page fields in guest memory
	const dv = new DataView(guestMem.buffer, gpa, HV_PAGE_SIZE);
	assert.equal(dv.getUint32(HV_REF_TSC_SEQ_OFF, true), 1);
	assert.equal(dv.getUint32(HV_REF_TSC_RESERVED1_OFF, true), 0);
	const scale = dv.getBigUint64(HV_REF_TSC_SCALE_OFF, true);
	const offset = dv.getBigInt64(HV_REF_TSC_OFFSET_OFF, true);
	assert.equal(offset, 5_000n);

	// Guest TLFS formula: after 1 second (2,000,000,000 cycles at 2 GHz) -> ~10,000,000 + 5,000 ticks
	const oneSecTsc = 2_000_000_000n;
	const guestRefTime = ((oneSecTsc * scale) >> 64n) + offset;
	assert.ok(guestRefTime >= 10_004_999n && guestRefTime <= 10_005_000n);
	assert.equal(tscPage.computeReferenceTime100ns(oneSecTsc), guestRefTime);

	// Recalibrate to 3.2 GHz increments TscSequence
	tscPage.recalibrate(3_200_000_000, 0n, guestMem);
	assert.equal(dv.getUint32(HV_REF_TSC_SEQ_OFF, true), 2);
	const threeTwoSec = tscPage.computeReferenceTime100ns(3_200_000_000n);
	assert.ok(threeTwoSec >= 9_999_999n && threeTwoSec <= 10_000_000n);

	// Invalidate sets sequence to 0
	tscPage.invalidate(guestMem);
	assert.equal(dv.getUint32(HV_REF_TSC_SEQ_OFF, true), 0);
});

test('HyperVApicAssistPage implements zero-trap EOI fast path at MSR 0x40000073', () => {
	assert.equal(HV_X64_MSR_APIC_ASSIST_PAGE, 0x40000073);
	const guestMem = new Uint8Array(65536);
	const gpa = 0x6000;
	const assist = new HyperVApicAssistPage();

	// Enable assist page
	assist.writeMsr(gpa | 1, 0, guestMem);
	assert.equal(assist.enabled, true);
	assert.equal(assist.gpa, BigInt(gpa));

	// Arm NoEOIRequired before interrupt injection
	assert.equal(assist.armNoEoi(guestMem), true);
	const dv = new DataView(guestMem.buffer, gpa, 4);
	assert.equal(dv.getUint32(0, true) & HV_APIC_ASSIST_NO_EOI_BIT, 1);

	// Before guest clears bit 0, EOI assist is not yet consumed
	assert.equal(assist.consumeEoiAssist(guestMem), false);

	// Guest atomically clears bit 0 (btr [apic_assist], 0) instead of trapping to APIC EOI
	dv.setUint32(0, 0, true);
	assert.equal(assist.consumeEoiAssist(guestMem), true);
	assert.equal(assist.fastEoiCount, 1);
	assert.equal(assist.armedCount, 1);

	// Second call without re-arming returns false
	assert.equal(assist.consumeEoiAssist(guestMem), false);
});

test('Throughput benchmarks: repMovsBulk, repStosBulk, scanDirtyTiles (1024x768), alphaBlendRect32, crc32cBulk', () => {
	const accel = createHypervisorWasm({ initialPages: 320 }); // 20 MiB arena
	assert.ok(accel);
	const base = accel.arenaBaseOff + 64;

	// 1. repMovsBulk (4 MiB)
	const copyBytes = 4 * 1024 * 1024;
	const copySrc = base;
	const copyDst = base + copyBytes + 64;
	accel.repStosB(copySrc, 0x5A, copyBytes);
	const copyIters = 100;
	const tCopy0 = performance.now();
	for (let i = 0; i < copyIters; i++) {
		accel.repMovsBulk(copyDst, copySrc, copyBytes);
	}
	const copyMs = Math.max(0.001, performance.now() - tCopy0);
	const copyMiBs = ((copyBytes * copyIters) / (1024 * 1024)) / (copyMs / 1000);

	// 2. repStosBulk (4 MiB arbitrary 32-bit pattern)
	const stosDwords = copyBytes >>> 2;
	const stosIters = 100;
	const tStos0 = performance.now();
	for (let i = 0; i < stosIters; i++) {
		accel.repStosBulk(copyDst, 0x12345678, stosDwords);
	}
	const stosMs = Math.max(0.001, performance.now() - tStos0);
	const stosMiBs = ((copyBytes * stosIters) / (1024 * 1024)) / (stosMs / 1000);

	// 3. scanDirtyTiles (1024x768 = 3 MiB 32bpp framebuffer)
	const w = 1024;
	const h = 768;
	const fbBytes = w * h * 4;
	const currOff = base;
	const prevOff = base + fbBytes + 64;
	const maskOff = prevOff + fbBytes + 64;
	accel.repStosBulk(currOff, 0xFF336699, w * h);
	accel.repMovsBulk(prevOff, currOff, fbBytes);
	const scanIters = 200;
	const tScan0 = performance.now();
	let dirtyTotal = 0;
	for (let i = 0; i < scanIters; i++) {
		dirtyTotal += accel.scanDirtyTiles(currOff, prevOff, w, h, maskOff);
	}
	const scanMs = Math.max(0.001, performance.now() - tScan0);
	const scanMiBs = ((fbBytes * scanIters) / (1024 * 1024)) / (scanMs / 1000);
	assert.equal(dirtyTotal, 0);

	// 4. alphaBlendRect32 (1024x768 translucent 50% alpha src-over)
	accel.repStosBulk(prevOff, 0x80224466, w * h);
	const blendIters = 50;
	const tBlend0 = performance.now();
	for (let i = 0; i < blendIters; i++) {
		accel.alphaBlendRect32(currOff, prevOff, w, h, w * 4, w * 4);
	}
	const blendMs = Math.max(0.001, performance.now() - tBlend0);
	const blendMiBs = ((fbBytes * blendIters) / (1024 * 1024)) / (blendMs / 1000);

	// 5. crc32cBulk (4 MiB slice-by-4)
	const crcIters = 40;
	const tCrc0 = performance.now();
	let crcAcc = 0;
	for (let i = 0; i < crcIters; i++) {
		crcAcc ^= accel.crc32cBulk(copySrc, copyBytes, 0);
	}
	const crcMs = Math.max(0.001, performance.now() - tCrc0);
	const crcMiBs = ((copyBytes * crcIters) / (1024 * 1024)) / (crcMs / 1000);
	assert.equal(typeof crcAcc, 'number');

	console.log(
		`[hypervisorWasm bench simd=${accel.simdEnabled}] ` +
			`repMovsBulk=${copyMiBs.toFixed(0)} MiB/s | ` +
			`repStosBulk=${stosMiBs.toFixed(0)} MiB/s | ` +
			`scanDirtyTiles(1024x768)=${scanMiBs.toFixed(0)} MiB/s | ` +
			`alphaBlendRect32(1024x768)=${blendMiBs.toFixed(0)} MiB/s | ` +
			`crc32cBulk=${crcMiBs.toFixed(0)} MiB/s`,
	);

	if (process.env.VIBEOS_PERF_ASSERT === '1') {
		assert.ok(copyMiBs > 500, `expected repMovsBulk > 500 MiB/s, got ${copyMiBs.toFixed(0)}`);
		assert.ok(stosMiBs > 500, `expected repStosBulk > 500 MiB/s, got ${stosMiBs.toFixed(0)}`);
		assert.ok(scanMiBs > 500, `expected scanDirtyTiles > 500 MiB/s, got ${scanMiBs.toFixed(0)}`);
		assert.ok(blendMiBs > 100, `expected alphaBlendRect32 > 100 MiB/s, got ${blendMiBs.toFixed(0)}`);
	}
});
