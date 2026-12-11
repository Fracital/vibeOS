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

const { BootProfiler, BUCKET_IDLE, BUCKET_USER_ANON, BUCKET_REAL } = await import('./bootProfiler.ts');
const { GuestAddressSpace } = await import('./guestPe.ts');
const { NtfsExtentIndex, decodeRuns } = await import('./ntfsExtentMap.ts');

const w32 = (ram, o, v) => {
	ram[o] = v & 0xff;
	ram[o + 1] = (v >>> 8) & 0xff;
	ram[o + 2] = (v >>> 16) & 0xff;
	ram[o + 3] = (v >>> 24) & 0xff;
};

// a mapped PE image: MZ/PE headers in its first page, SizeOfImage, export name `name`
function writeImage(ram, pa, sizeOfImage, name, is64 = false) {
	ram[pa] = 0x4d;
	ram[pa + 1] = 0x5a;
	w32(ram, pa + 0x3c, 0x80);
	w32(ram, pa + 0x80, 0x4550);
	ram[pa + 0x84] = is64 ? 0x64 : 0x4c;
	ram[pa + 0x85] = is64 ? 0x86 : 0x01;
	// one section, optional header size
	ram[pa + 0x86] = 1;
	ram[pa + 0x94] = is64 ? 0xf0 : 0xe0;
	const opt = pa + 0x98;
	const sec = opt + (is64 ? 0xf0 : 0xe0);
	w32(ram, sec + 8, sizeOfImage);
	w32(ram, sec + 12, 0x1000);
	w32(ram, sec + 36, 0x60000020);
	ram[opt] = 0x0b;
	ram[opt + 1] = is64 ? 0x02 : 0x01;
	w32(ram, opt + 0x38, sizeOfImage);
	const dd = opt + (is64 ? 0x70 : 0x60);
	w32(ram, opt + (is64 ? 0x6c : 0x5c), 16);
	// export directory at rva 0x200, its name string at rva 0x300 (same page)
	w32(ram, dd, 0x200);
	w32(ram, dd + 4, 40);
	w32(ram, pa + 0x200 + 12, 0x300);
	for (let i = 0; i < name.length; i++) ram[pa + 0x300 + i] = name.charCodeAt(i);
}

function x86Cpu(ram, script) {
	let step = 0;
	const cpu = {
		eip: 0,
		cpl: 0,
		halted: false,
		segCache: [{ base: 0 }, { base: 0 }, { base: 0 }, { base: 0 }, { base: 0 }, { base: 0 }],
		mmu: { cr0: 0x80000011, cr3: 0x1000, cr4: 0 },
		isLongModeActive: () => false,
		isLongMode64: () => false,
		x64: { rip: 0n, cr3: 0n, cpl: 0, halted: false, msr: { fsBase: 0n, gsBase: 0n } },
		run(n) {
			const s = script[step++ % script.length];
			cpu.eip = s.eip;
			cpu.cpl = s.cpl;
			cpu.halted = Boolean(s.halted);
			cpu.mmu.cr0 = s.real ? 0x10 : 0x80000011;
			return s.ran ?? n;
		},
	};
	return cpu;
}

test('x86 paging: samples land in the image whose header covers EIP, kernel and user apart', () => {
	const ram = new Uint8Array(8 * 1024 * 1024);
	// page directory at 0x1000; one page table at 0x2000 for 0x10000000, one at 0x3000 for 0x80400000
	w32(ram, 0x1000 + (0x10000000 >>> 22) * 4, 0x2000 | 0x7);
	w32(ram, 0x1000 + (0x80400000 >>> 22) * 4, 0x3000 | 0x3);
	// user image fixture.dll: 4 pages at VA 0x10000000 -> PA 0x100000 (page 2 not present)
	for (const p of [0, 1, 3]) w32(ram, 0x2000 + p * 4, (0x100000 + p * 0x1000) | 0x7);
	writeImage(ram, 0x100000, 0x4000, 'fixture.dll');
	// kernel image ntoskrnl.exe: 2 pages at VA 0x80400000 -> PA 0x200000, 4 MiB page directory entry not used
	for (const p of [0, 1]) w32(ram, 0x3000 + p * 4, (0x200000 + p * 0x1000) | 0x3);
	writeImage(ram, 0x200000, 0x2000, 'ntoskrnl.exe');

	const space = new GuestAddressSpace({ ram, ramSize: ram.length }, { cr0: 0x80000011, cr3: 0x1000n, cr4: 0, longMode: false });
	assert.equal(space.translate(0x10003010n), 0x103010);
	assert.equal(space.translate(0x10002010n), -1);

	let t = 0;
	const profiler = new BootProfiler(ram, { now: () => (t += 1) });
	const cpu = x86Cpu(ram, [
		{ eip: 0x10003abc, cpl: 3 },
		{ eip: 0x10001000, cpl: 3 },
		{ eip: 0x80401234, cpl: 0 },
		{ eip: 0x20000000, cpl: 3 },
		{ eip: 0x80400010, cpl: 0, halted: true, ran: 0 },
		{ eip: 0x7c00, cpl: 0, real: true },
	]);
	profiler.attachCpu(cpu);
	for (let i = 0; i < 6; i++) cpu.run(1000);
	const report = profiler.report();
	const byName = Object.fromEntries(report.rows.map((r) => [r.module, r]));
	assert.equal(byName['fixture.dll'].insns, 2000);
	assert.equal(byName['fixture.dll'].kernel, false);
	assert.equal(byName['ntoskrnl.exe'].insns, 1000);
	assert.equal(byName['ntoskrnl.exe'].kernel, true);
	assert.equal(byName[BUCKET_USER_ANON].insns, 1000);
	assert.equal(byName[BUCKET_IDLE].samples, 1);
	assert.equal(byName[BUCKET_REAL].insns, 1000);
	assert.equal(report.totalInsns, 5000);
	assert.equal(report.rows[0].module, 'fixture.dll');
	assert.ok(Math.abs(byName['fixture.dll'].insnPct - 40) < 1e-9);
	// each run is one tick of the fake clock
	assert.equal(report.totalWallMs, 6);

	// cached spans: a second pass costs no new header scans
	const probes = profiler.resolver.probes;
	for (let i = 0; i < 6; i++) cpu.run(1000);
	assert.ok(profiler.resolver.probes - probes <= 1, 'only the unmapped address is rescanned');
	profiler.detach();
	assert.equal(typeof cpu.run, 'function');
});

test('long mode: 4-level walk with a 2 MiB page resolves a kernel image above the canonical hole', () => {
	const ram = new Uint8Array(8 * 1024 * 1024);
	const va = 0xfffff80000000000n;
	const idx = (shift) => Number((va >> shift) & 0x1ffn);
	// PML4 0x1000 -> PDPT 0x2000 -> PD 0x3000 with a 2 MiB page at PA 0x400000
	w32(ram, 0x1000 + idx(39n) * 8, 0x2003);
	w32(ram, 0x2000 + idx(30n) * 8, 0x3003);
	w32(ram, 0x3000 + idx(21n) * 8, 0x400000 | 0x83);
	writeImage(ram, 0x400000, 0x100000, 'ntoskrnl.exe', true);
	let rip = 0n;
	const cpu = {
		eip: 0,
		cpl: 0,
		halted: false,
		segCache: [],
		mmu: { cr0: 0x80000011, cr3: 0x1000, cr4: 0x20 },
		isLongModeActive: () => true,
		isLongMode64: () => true,
		x64: { rip: 0n, cr3: 0x1000n, cpl: 0, halted: false, msr: { fsBase: 0n, gsBase: 0n } },
		run(n) {
			cpu.x64.rip = rip;
			return n;
		},
	};
	const profiler = new BootProfiler(ram);
	profiler.attachCpu(cpu);
	rip = va + 0x54321n;
	cpu.run(700);
	const rows = profiler.report().rows;
	assert.equal(rows[0].module, 'ntoskrnl.exe');
	assert.equal(rows[0].insns, 700);
	assert.equal(rows[0].kernel, true);
});

test('disk reads are timed, kept and split across the NTFS files they touch', () => {
	let t = 0;
	const profiler = new BootProfiler(new Uint8Array(4096), { now: () => (t += 2) });
	const disk = { readSectors: (lba, count) => new Uint8Array(count * 512) };
	profiler.attachDisk(disk);
	disk.readSectors(100, 16);
	assert.equal(profiler.diskReads.length, 1);
	assert.equal(profiler.diskBytes, 16 * 512);
	assert.equal(profiler.diskMs, 2);

	// two files: record 40 owns clusters 10-11 (sectors 80-95), record 41 clusters 12-13
	const vol = {
		partitionLba: 0,
		bytesPerSector: 512,
		sectorsPerCluster: 8,
		clusterBytes: 4096,
		recordBytes: 1024,
		files: new Map([
			[40, { record: 40, parent: 5, name: 'a.dll', size: 8192, isDir: false, resident: false, compressed: false, runs: [[0, 10, 2]] }],
			[41, { record: 41, parent: 5, name: 'b.dll', size: 8192, isDir: false, resident: false, compressed: false, runs: [[0, 12, 2]] }],
		]),
	};
	const index = new NtfsExtentIndex(vol);
	const out = new Map();
	index.charge(88, 24, 12, out);
	assert.equal(out.get(40).bytes, 8 * 512);
	assert.equal(out.get(41).bytes, 16 * 512);
	assert.equal(out.get(-1), undefined);
	index.charge(70, 12, 6, out);
	assert.equal(out.get(-1).bytes, 10 * 512);
	assert.equal(out.get(40).bytes, 10 * 512);

	// data runs: 0x21 header = 1 length byte, 2 offset bytes; second run is relative and negative
	const runs = decodeRuns(new Uint8Array([0x21, 0x04, 0x00, 0x01, 0x21, 0x02, 0xf0, 0xff, 0x00]), 0, 9, 0);
	assert.deepEqual(runs, [
		[0, 256, 4],
		[4, 240, 2],
	]);
});
