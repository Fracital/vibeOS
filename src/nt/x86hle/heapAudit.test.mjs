import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');

test('Two heap allocations of different sizes never overlap and satisfy requested sizes', () => {
	const mem = new GuestMemory(16, 64);
	const a = mem.heapAlloc(37, true);
	const b = mem.heapAlloc(5000, true);
	assert.ok(a >= 0x1000 && b >= 0x1000);
	const sizeA = mem.heapSize(a);
	const sizeB = mem.heapSize(b);
	assert.ok(sizeA >= 37, `sizeA=${sizeA} must be >= 37`);
	assert.ok(sizeB >= 5000, `sizeB=${sizeB} must be >= 5000`);
	assert.ok(a + sizeA <= b || b + sizeB <= a, 'allocations must not overlap');
	const audit = mem.auditHeapConsistency();
	assert.equal(audit.ok, true, audit.violation?.message);
});

test('heapRealloc to a smaller size preserves the prefix and frees the tail on large blocks', () => {
	const mem = new GuestMemory(16, 64);
	const big = mem.heapAlloc(32768, false);
	for (let i = 0; i < 64; i++) {
		mem.writeU8(big + i, (i * 7 + 3) & 0xff);
	}
	const shrunk = mem.heapRealloc(big, 8192, false);
	assert.equal(shrunk, big, 'shrinking in place keeps the same base pointer');
	assert.equal(mem.heapSize(shrunk), 8192);
	for (let i = 0; i < 64; i++) {
		assert.equal(mem.readU8(shrunk + i), (i * 7 + 3) & 0xff, `prefix byte ${i} must be preserved`);
	}
	const audit = mem.auditHeapConsistency();
	assert.equal(audit.ok, true, audit.violation?.message);
	assert.equal(audit.freeBlocks, 1, 'freed tail must be returned to freeLargeHeapBlocks');
});

test('heapFree followed by heapAlloc of the same size returns a non-overlapping block with intact canaries', () => {
	const mem = new GuestMemory(16, 64);
	const a = mem.heapAlloc(128, true);
	const b = mem.heapAlloc(128, true);
	mem.writeU32(b, 0x1234_5678);
	assert.equal(mem.heapFree(a), true);
	const c = mem.heapAlloc(128, true);
	const sizeB = mem.heapSize(b);
	const sizeC = mem.heapSize(c);
	assert.ok(c + sizeC <= b || b + sizeB <= c, 'reallocated block must not overlap live neighbor');
	assert.equal(mem.readU32(b) >>> 0, 0x1234_5678, 'live neighbor data must remain intact');
	const audit = mem.auditHeapConsistency();
	assert.equal(audit.ok, true, audit.violation?.message);
});

test('1000 random-size allocations, freeing half, and reallocating never produces an overlap or canary violation', () => {
	const mem = new GuestMemory(16, 128);
	let seed = 0x1357_9bdf;
	const nextRand = () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed;
	};
	const live = [];
	for (let i = 0; i < 1000; i++) {
		const r = nextRand() % 10;
		const sz = r < 7 ? 1 + (nextRand() % 4096) : 4097 + (nextRand() % 12000);
		const ptr = mem.heapAlloc(sz, false);
		assert.ok(ptr >= 0x1000);
		assert.ok(mem.heapSize(ptr) >= sz);
		mem.writeU32(ptr, i);
		live.push({ ptr, sz, tag: i });
	}
	assert.equal(mem.auditHeapConsistency().ok, true);

	// Free half of the blocks.
	const kept = [];
	for (let i = 0; i < live.length; i++) {
		if ((i & 1) === 0) {
			assert.equal(mem.heapFree(live[i].ptr), true);
		} else {
			kept.push(live[i]);
		}
	}
	assert.equal(mem.auditHeapConsistency().ok, true);

	// Reallocate 500 new blocks of random sizes.
	for (let i = 0; i < 500; i++) {
		const r = nextRand() % 10;
		const sz = r < 7 ? 1 + (nextRand() % 4096) : 4097 + (nextRand() % 12000);
		const ptr = mem.heapAlloc(sz, false);
		assert.ok(ptr >= 0x1000);
		assert.ok(mem.heapSize(ptr) >= sz);
		mem.writeU32(ptr, 0x8000_0000 | i);
		kept.push({ ptr, sz, tag: 0x8000_0000 | i });
	}

	// Verify all kept blocks still hold their tags and zero overlaps exist.
	for (const item of kept) {
		assert.equal(mem.readU32(item.ptr) >>> 0, item.tag >>> 0);
	}
	const finalAudit = mem.auditHeapConsistency();
	assert.equal(finalAudit.ok, true, finalAudit.violation?.message);
	assert.equal(mem.getFirstBrokenCanary(), null);
});

test('Heap canary detects tail corruption on audit and on heapFree', () => {
	const diag = [];
	const mem = new GuestMemory(16, 64);
	mem.onHeapDiagnostic = (line) => diag.push(line);
	const ptr = mem.heapAlloc(64, true);
	const sz = mem.heapSize(ptr);
	// Corrupt tail canary 4 bytes past user region.
	mem.writeU32((ptr + sz) >>> 0, 0xbad0_beef);
	const audit = mem.auditHeapConsistency();
	assert.equal(audit.ok, false);
	assert.equal(audit.violation?.kind, 'canary-broken');
	assert.equal(audit.violation?.canary?.side, 'tail');
	assert.equal(audit.violation?.canary?.addr, ptr);
	assert.equal(mem.heapFree(ptr), true);
	assert.ok(diag.some((l) => l.includes('[x86hle] heap-canary-broken:')));
});

test('virtualFree over a live heap block detaches, logs, and quarantines the range against virtualAlloc reuse', () => {
	const diag = [];
	const mem = new GuestMemory(16, 64);
	mem.onHeapDiagnostic = (line) => diag.push(line);
	const ptr = mem.heapAlloc(256, true);
	const chunkBase = ptr & ~0xffff;
	assert.equal(mem.virtualFree(chunkBase, 0, 0x8000), true);
	assert.ok(diag.some((l) => l.includes('[x86hle] virtualFree-live-heap-overlap:')));
	// Quarantined range must not be handed back out by virtualAlloc.
	const v = mem.virtualAlloc(chunkBase, 0x10000);
	assert.notEqual(v, chunkBase);
	assert.equal(mem.auditHeapConsistency().ok, true);
});

test('VirtualFree(MEM_RELEASE) on a range holding a live heap block detaches it and prevents a later virtualAlloc from overlapping it', () => {
	const diag = [];
	const mem = new GuestMemory(16, 64);
	mem.onHeapDiagnostic = (line) => diag.push(line);
	const ptr = mem.heapAlloc(128, true);
	const vblk = mem.getVirtualBlock(ptr);
	assert.ok(vblk, 'heapAlloc must be backed by a virtualBlock');
	const oldBase = vblk.base;
	const oldSize = vblk.size;

	assert.equal(mem.virtualFree(oldBase, 0, 0x8000 /* MEM_RELEASE */), true);
	assert.equal(mem.heapSize(ptr), 0, 'live heap block must be detached on VirtualFree(MEM_RELEASE)');
	assert.ok(diag.some((l) => l.includes('[x86hle] virtualFree-live-heap-overlap:')));

	// A later virtualAlloc (explicit or automatic) must NOT overlap the quarantined range.
	assert.equal(mem.virtualAlloc(oldBase, 0x10000, 0x3000, 0x04), 0, 'explicit virtualAlloc on detached live heap range must fail');
	const next = mem.virtualAlloc(0, 0x10000, 0x3000, 0x04);
	assert.ok(next >= oldBase + oldSize || next + 0x10000 <= oldBase, 'auto virtualAlloc must not overlap detached live heap range');
	assert.equal(mem.auditHeapConsistency().ok, true);
});

test('virtualAlloc never overlaps a live heapBlock even after its virtualBlocks entry is deleted', () => {
	const mem = new GuestMemory(16, 64);
	const ptr = mem.heapAlloc(256, true);
	const vblk = mem.getVirtualBlock(ptr);
	assert.ok(vblk);
	const oldBase = vblk.base;
	// Simulate an external or legacy deletion of the virtualBlocks entry while heapBlock stays live.
	mem.virtualBlocks.delete(oldBase);

	assert.equal(mem.virtualAlloc(oldBase, 0x10000, 0x3000, 0x04), 0, 'overlapsVirtual must reject range overlapping live heapBlock');
	const fresh = mem.virtualAlloc(0, 0x10000, 0x3000, 0x04);
	assert.ok(fresh >= oldBase + vblk.size || fresh + 0x10000 <= oldBase, 'findFreeVirtualRange must skip live heapBlock');

	// Freeing the heapBlock whose virtualBlock is gone must dead-mark and detach it (not recycle).
	assert.equal(mem.heapFree(ptr), true);
	assert.equal(mem.heapSize(ptr), 0);
	assert.equal(mem.heapBlocks.has(ptr), false);
});

test('heapFree followed by virtualAlloc never overlaps live neighbors', () => {
	const mem = new GuestMemory(16, 64);
	const a = mem.heapAlloc(512, true);
	const b = mem.heapAlloc(512, true);
	mem.writeU32(b, 0x55aa_1234);
	assert.equal(mem.heapFree(a), true);
	const v = mem.virtualAlloc(0, 0x10000, 0x3000, 0x04);
	assert.ok(v >= b + mem.heapSize(b) || v + 0x10000 <= b, 'virtualAlloc must not overlap live heap block');
	assert.equal(mem.readU32(b) >>> 0, 0x55aa_1234);
	assert.equal(mem.auditHeapConsistency().ok, true);
});

test('Runaway monotonic write detector fires on a deliberate ascending write sweep across 1 MiB (single and dual-stream)', () => {
	const diag = [];
	const mem = new GuestMemory(16, 64);
	mem.onHeapDiagnostic = (line) => diag.push(line);
	mem.setRunawayWriteThresholdBytes(1024 * 1024); // 1 MiB

	const dest = mem.virtualAlloc(0, 2 * 1024 * 1024, 0x3000, 0x04);
	const src = mem.virtualAlloc(0, 2 * 1024 * 1024, 0x3000, 0x04);
	assert.ok(dest > 0 && src > 0);

	// Dual-stream interleaved write sweep matching 0x7c9d20 (writing both [esi] and [ecx]).
	let caught = null;
	try {
		for (let off = 0; off < 1500 * 1024; off += 4) {
			mem.writeU32((dest + off) >>> 0, 0);
			mem.writeU32((src + off) >>> 0, 0);
		}
	} catch (err) {
		caught = err;
	}
	assert.ok(caught, 'must abort runaway monotonic write sweep');
	assert.equal(caught.name, 'GuestMemoryError');
	assert.ok(diag.some((l) => l.includes('[x86hle] runaway-write-detected:')), 'must log runaway-write-detected diagnostic');
});
