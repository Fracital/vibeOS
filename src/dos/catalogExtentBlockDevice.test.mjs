import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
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
	CatalogExtentBlockDevice,
	EXTENT_STRIDE,
	isVextBytes,
	parseCatalogExtentMap,
	serializeCatalogExtentMap,
} = await import('./catalogExtentBlockDevice.ts');

function makePatternSector(seed) {
	const buf = new Uint8Array(512);
	for (let i = 0; i < 512; i++) {
		buf[i] = (seed * 31 + i * 7 + (seed >>> 8)) & 0xff;
	}
	return buf;
}

test('1. Binary search lookup speed: 10,000 random reads across 50,000 extents', () => {
	const extentCount = 50_000;
	const extents = new Uint32Array(extentCount * EXTENT_STRIDE);
	const pack0 = new Uint8Array(512 * 16);
	for (let s = 0; s < 16; s++) {
		pack0.set(makePatternSector(s + 1), s * 512);
	}

	// Build 50,000 non-overlapping extents separated by 1-sector holes.
	for (let i = 0; i < extentCount; i++) {
		const base = i * EXTENT_STRIDE;
		extents[base] = i * 3; // lbaStart
		extents[base + 1] = 2; // lbaCount
		extents[base + 2] = 0; // packId
		extents[base + 3] = ((i % 15) * 512) >>> 0; // packByteOffset
	}

	const dev = new CatalogExtentBlockDevice(
		{
			totalSectors: extentCount * 3 + 100,
			packUrls: ['https://example.invalid/base.vpack.br'],
			extents,
		},
		{ packs: [pack0] }
	);

	// Deterministic PRNG for 10,000 random LBAs.
	const queryCount = 10_000;
	const queries = new Uint32Array(queryCount);
	let rng = 0x12345678;
	for (let i = 0; i < queryCount; i++) {
		rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
		queries[i] = rng % (extentCount * 3);
	}

	// Warmup V8 TurboFan.
	const scratch = new Uint8Array(512);
	for (let i = 0; i < 2000; i++) {
		dev.findExtentIndex(queries[i]);
		dev.readSectorsInto(queries[i], 1, scratch, 0);
	}

	const t0 = performance.now();
	let hits = 0;
	for (let i = 0; i < queryCount; i++) {
		if (dev.findExtentIndex(queries[i]) >= 0) hits++;
	}
	const lookupMs = performance.now() - t0;

	const t1 = performance.now();
	for (let i = 0; i < queryCount; i++) {
		dev.readSectorsInto(queries[i], 1, scratch, 0);
	}
	const readMs = performance.now() - t1;

	console.log(
		`[CatalogExtentBlockDevice] 10k lookups across 50k extents: findExtentIndex=${lookupMs.toFixed(3)}ms, readSectorsInto=${readMs.toFixed(3)}ms (hits=${hits})`
	);
	assert.ok(hits > 5000, `expected >5000 extent hits, got ${hits}`);
	if (process.env.VIBEOS_PERF_ASSERT === '1') {
		assert.ok(lookupMs < 2.0, `expected 10k binary search lookups < 2ms, got ${lookupMs.toFixed(3)}ms`);
		assert.ok(readMs < 10.0, `expected 10k sector reads < 10ms, got ${readMs.toFixed(3)}ms`);
	}
});

test('2. Cross-extent reads, unallocated zero holes, and partial pack tail zero-padding', () => {
	const packA = new Uint8Array(1024);
	packA.set(makePatternSector(10), 0);
	packA.set(makePatternSector(11), 512);

	// Pack B has 700 bytes (1 full sector + 188-byte tail).
	const packB = new Uint8Array(700);
	const sec20 = makePatternSector(20);
	const sec21 = makePatternSector(21);
	packB.set(sec20, 0);
	packB.set(sec21.subarray(0, 188), 512);

	// Layout:
	// LBA 0..1: hole
	// LBA 2..3: packA @ 0 (2 sectors)
	// LBA 4: hole
	// LBA 5..6: packB @ 0 (2 sectors, second sector has 188 valid bytes + 324 zero bytes)
	// LBA 7..9: hole
	const extents = new Uint32Array([
		2, 2, 0, 0,
		5, 2, 1, 0,
	]);

	const dev = new CatalogExtentBlockDevice(
		{
			totalSectors: 10,
			packUrls: ['packA.vpack.br', 'packB.vpack.br'],
			extents,
		},
		{ packs: [packA, packB] }
	);

	// Read all 10 sectors in one call.
	const all = dev.readSectors(0, 10);
	assert.equal(all.byteLength, 10 * 512);

	const zeros = new Uint8Array(512);
	assert.deepEqual(all.subarray(0, 512), zeros); // LBA 0 hole
	assert.deepEqual(all.subarray(512, 1024), zeros); // LBA 1 hole
	assert.deepEqual(all.subarray(1024, 1536), makePatternSector(10)); // LBA 2
	assert.deepEqual(all.subarray(1536, 2048), makePatternSector(11)); // LBA 3
	assert.deepEqual(all.subarray(2048, 2560), zeros); // LBA 4 hole
	assert.deepEqual(all.subarray(2560, 3072), sec20); // LBA 5

	const expectedLba6 = new Uint8Array(512);
	expectedLba6.set(sec21.subarray(0, 188), 0);
	assert.deepEqual(all.subarray(3072, 3584), expectedLba6); // LBA 6 partial tail
	assert.deepEqual(all.subarray(3584, 4096), zeros); // LBA 7 hole
	assert.deepEqual(all.subarray(4608, 5120), zeros); // LBA 9 hole

	// Single-sector read on partial tail and out-of-range LBA.
	assert.deepEqual(dev.readSectors(6, 1), expectedLba6);
	assert.deepEqual(dev.readSectors(999, 1), zeros);
});

test('3. COW dirty-sector writes, overwrites, partial writes, and snapshot export/import', () => {
	const pack0 = new Uint8Array(1024);
	pack0.set(makePatternSector(100), 0);
	pack0.set(makePatternSector(101), 512);

	const extents = new Uint32Array([0, 2, 0, 0]);
	const dev = new CatalogExtentBlockDevice(
		{
			totalSectors: 8,
			packUrls: ['base.vpack.br'],
			extents,
		},
		{ packs: [pack0] }
	);

	// Write to an allocated sector (LBA 1) and an unallocated hole (LBA 5).
	const mod1 = makePatternSector(201);
	const mod5 = makePatternSector(205);
	dev.writeSectors(1, mod1);
	dev.writeSectors(5, mod5);
	assert.equal(dev.dirtySectorCount, 2);

	// Backing pack buffer must remain untouched (true COW).
	assert.deepEqual(pack0.subarray(512, 1024), makePatternSector(101));

	// Single and multi-sector reads see the dirty overlay.
	assert.deepEqual(dev.readSectors(1, 1), mod1);
	assert.deepEqual(dev.readSectors(5, 1), mod5);
	const span = dev.readSectors(0, 6);
	assert.deepEqual(span.subarray(0, 512), makePatternSector(100));
	assert.deepEqual(span.subarray(512, 1024), mod1);
	assert.deepEqual(span.subarray(2560, 3072), mod5);

	// Partial-sector write preserves tail bytes of original sector.
	const partial = new Uint8Array(64).fill(0xaa);
	dev.writeSectors(0, partial);
	const read0 = dev.readSectors(0, 1);
	assert.deepEqual(read0.subarray(0, 64), partial);
	assert.deepEqual(read0.subarray(64, 512), makePatternSector(100).subarray(64, 512));

	// Export dirty sectors and import into a fresh device instance.
	const exported = dev.exportDirtySectors();
	assert.deepEqual(
		exported.map((e) => e.lba),
		[0, 1, 5]
	);

	const dev2 = new CatalogExtentBlockDevice(
		{
			totalSectors: 8,
			packUrls: ['base.vpack.br'],
			extents,
		},
		{ packs: [pack0] }
	);
	dev2.importDirtySectors(exported);
	assert.equal(dev2.dirtySectorCount, 3);
	assert.deepEqual(dev2.readSectors(0, 6), dev.readSectors(0, 6));

	dev2.clearDirtySectors();
	assert.equal(dev2.dirtySectorCount, 0);
	assert.deepEqual(dev2.readSectors(1, 1), makePatternSector(101));
	assert.deepEqual(dev2.readSectors(5, 1), new Uint8Array(512));
});

test('4. .vext and .vext.br round-trip serialization including 20 GiB disk scale', () => {
	const totalSectors = 41_943_040; // 20 GiB
	const packUrls = [
		'https://pages.eli.gift/vibedos/catalogs/extents/win11-base.vpack.br',
		'https://pages.eli.gift/vibedos/catalogs/programs/notepad.vpack.br',
		'https://pages.eli.gift/vibedos/catalogs/programs/explorer.vpack.br',
		'https://pages.eli.gift/vibedos/catalogs/win11/packs/registry-hives.vpack.br',
	];

	const extentCount = 2000;
	const extents = new Uint32Array(extentCount * EXTENT_STRIDE);
	let lba = 0;
	let baseOff = 0;
	for (let i = 0; i < extentCount; i++) {
		const len = (i % 8) + 1;
		const packId = i % 5 === 0 ? (i % 3) + 1 : 0;
		const packOff = packId === 0 ? baseOff : ((i % 10) * 4096);
		const b = i * EXTENT_STRIDE;
		extents[b] = lba;
		extents[b + 1] = len;
		extents[b + 2] = packId;
		extents[b + 3] = packOff;
		if (packId === 0) baseOff += len * 512;
		lba += len + (i % 4 === 0 ? 16 : 0);
	}

	const rawVext = serializeCatalogExtentMap({ totalSectors, packUrls, extents });
	assert.equal(isVextBytes(rawVext), true);

	// Round-trip raw .vext
	const parsedRaw = parseCatalogExtentMap(rawVext);
	assert.equal(parsedRaw.totalSectors, totalSectors);
	assert.equal(parsedRaw.sectorSize, 512);
	assert.deepEqual(parsedRaw.packUrls, packUrls);
	assert.deepEqual(parsedRaw.extents, extents);

	// Round-trip Brotli-compressed .vext.br via brotliDecode
	const compressed = new Uint8Array(zlib.brotliCompressSync(rawVext));
	assert.equal(isVextBytes(compressed), false);
	const parsedBr = parseCatalogExtentMap(compressed);
	assert.equal(parsedBr.totalSectors, totalSectors);
	assert.deepEqual(parsedBr.packUrls, packUrls);
	assert.deepEqual(parsedBr.extents, extents);

	console.log(
		`[VEXT] 20 GiB disk (${extentCount} extents): raw=${rawVext.byteLength} B -> .vext.br=${compressed.byteLength} B`
	);
	assert.ok(compressed.byteLength < 8192, `expected .vext.br < 8 KiB, got ${compressed.byteLength} B`);
});

test('5. preloadPacks (.vpack.br) and syncPackLoader lazy loading', async () => {
	const rawPack = new Uint8Array(1024);
	rawPack.set(makePatternSector(42), 0);
	rawPack.set(makePatternSector(43), 512);
	const compressedPack = new Uint8Array(zlib.brotliCompressSync(rawPack));

	const map = {
		totalSectors: 4,
		packUrls: ['https://example.invalid/test.vpack.br'],
		extents: new Uint32Array([0, 2, 0, 0]),
	};

	const devAsync = new CatalogExtentBlockDevice(map);
	assert.equal(devAsync.isPackLoaded(0), false);
	await devAsync.preloadPacks(async () => compressedPack);
	assert.equal(devAsync.isPackLoaded(0), true);
	assert.deepEqual(devAsync.readSectors(0, 1), makePatternSector(42));
	assert.deepEqual(devAsync.readSectors(1, 1), makePatternSector(43));

	let loaderCalls = 0;
	const devSync = new CatalogExtentBlockDevice(map, {
		syncPackLoader: () => {
			loaderCalls++;
			return compressedPack;
		},
	});
	assert.deepEqual(devSync.readSectors(1, 1), makePatternSector(43));
	assert.deepEqual(devSync.readSectors(0, 1), makePatternSector(42));
	assert.equal(loaderCalls, 1, 'syncPackLoader should cache decoded pack after first call');
});

test('PackReadAhead follows disk order, grows its window, and resets on a seek', async () => {
	const { PackReadAhead } = await import('./catalogExtentBlockDevice.ts');
	// 64 extents of 1,024 sectors; pack ids interleave against disk order (0, 5, 2, 7, 4, 1, ...)
	const extentCount = 64;
	const packCount = 8;
	const extents = new Uint32Array(extentCount * EXTENT_STRIDE);
	const order = [];
	for (let i = 0; i < extentCount; i++) {
		const packId = (i * 5) % packCount;
		order.push(packId);
		extents.set([i * 1024, 1024, packId, Math.floor(i / packCount) * 1024 * 512], i * EXTENT_STRIDE);
	}
	const dev = new CatalogExtentBlockDevice({
		totalSectors: extentCount * 1024,
		packUrls: Array.from({ length: packCount }, (_, i) => `p${i}.vpack`),
		extents,
	});
	const ra = new PackReadAhead(dev, { minWindowSectors: 1024, maxWindowSectors: 4096, maxPacks: 3 });
	// the first read starts no read-ahead; a run of two does, with the next pack on disk
	assert.deepEqual(ra.note(0, 512), []);
	assert.deepEqual(ra.note(512, 512), [order[1]]);
	// the window doubles: 2,048 sectors past sector 1,536 cover extents 1, 2 and 3
	assert.deepEqual(ra.note(1024, 512), [order[1], order[2], order[3]]);
	// loaded packs drop out of the answer, and maxPacks bounds it
	dev.setPackData(order[1], new Uint8Array(0));
	const ahead = ra.note(1536, 512);
	assert.ok(ahead.length <= 3);
	assert.ok(!ahead.includes(order[1]));
	assert.deepEqual(ahead, [order[2], order[3], order[4]].filter((p) => p !== order[1]).slice(0, 3));
	const epoch = ra.epoch;
	// a seek starts over and moves the epoch so the caller can cancel what is in flight
	assert.deepEqual(ra.note(40_000, 512), []);
	assert.equal(ra.epoch, epoch + 1);
	assert.deepEqual(ra.note(40_512, 512).length, 1);
	// a chunk read twice keeps the run going
	assert.equal(ra.note(40_512, 512).length > 0, true);
	assert.equal(ra.epoch, epoch + 1);
});

test('parseCatalogExtentMap falls back for prev-off delta VEXT maps', () => {
	const writeVarint = (out, v) => {
		let cur = v;
		while (cur >= 0x80) {
			out.push((cur & 0x7f) | 0x80);
			cur = Math.floor(cur / 128);
		}
		out.push(cur);
	};
	const zigzag = (d) => (d >= 0 ? d * 2 : -d * 2 - 1);
	const urls = ['https://example.invalid/p0.vpack.br', 'https://example.invalid/p1.vpack.br'];
	const out = [0x56, 0x45, 0x58, 0x54, 1, 0, 0, 0];
	const hdrRest = new Uint8Array(20);
	const dv = new DataView(hdrRest.buffer);
	dv.setBigUint64(0, 100n, true);
	dv.setUint32(8, 512, true);
	dv.setUint32(12, urls.length, true);
	dv.setUint32(16, 3, true);
	out.push(...hdrRest);
	for (const u of urls) {
		const b = Buffer.from(u, 'utf8');
		out.push(b.length & 0xff, (b.length >> 8) & 0xff, ...b);
	}
	const items = [
		[0, 2, 0, 0],
		[10, 3, 0, 1024],
		[20, 4, 1, 0],
	];
	let prevEnd = 0;
	let prevOff = 0;
	for (const [lba, n, pack, off] of items) {
		writeVarint(out, lba - prevEnd);
		writeVarint(out, n);
		writeVarint(out, pack);
		writeVarint(out, zigzag(off - prevOff));
		prevEnd = lba + n;
		prevOff = off;
	}
	const parsed = parseCatalogExtentMap(new Uint8Array(out));
	assert.deepEqual(
		Array.from(parsed.extents),
		[0, 2, 0, 0, 10, 3, 0, 1024, 20, 4, 1, 0]
	);
});
