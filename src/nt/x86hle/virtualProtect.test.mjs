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

const { NtKernel } = await import('../ntoskrnl.ts');
const { GuestMemory, PAGE_READWRITE, PAGE_SIZE } = await import('./memory.ts');
const { X86HleKernel } = await import('./runner.ts');
const { saveX86HleSnapshotBytes, restoreX86HleSnapshot } = await import('./hleSnapshot.ts');

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(path) {
			const b = files.get(path);
			if (!b) throw enoent(path);
			return dec.decode(b);
		},
		async writeFile(path, data) {
			files.set(path, enc.encode(data));
		},
		async readFileBytes(path) {
			const b = files.get(path);
			if (!b) throw enoent(path);
			return new Uint8Array(b);
		},
		async writeFileBytes(path, data) {
			files.set(path, new Uint8Array(data));
		},
		async readdir(path) {
			if (!dirs.has(path)) throw enoent(path);
			return [];
		},
		async mkdir(path) {
			dirs.add(path);
		},
		async stat(path) {
			if (dirs.has(path)) return { size: 0, isDirectory: true, isFile: false, mtime: Date.now() };
			const b = files.get(path);
			if (b) return { size: b.byteLength, isDirectory: false, isFile: true, mtime: Date.now() };
			throw enoent(path);
		},
		async exists(path) {
			return files.has(path) || dirs.has(path);
		},
		async unlink(path) {
			files.delete(path);
		},
	};
}

function buildMinimalPe32(codeBytes) {
	const buf = new Uint8Array(0x600);
	const dv = new DataView(buf.buffer);
	buf[0] = 0x4d;
	buf[1] = 0x5a;
	dv.setUint32(0x3c, 0x80, true);
	buf[0x80] = 0x50;
	buf[0x81] = 0x45;
	dv.setUint16(0x84, 0x014c, true);
	dv.setUint16(0x86, 1, true);
	dv.setUint16(0x94, 0xe0, true);
	dv.setUint16(0x96, 0x0102, true);
	dv.setUint16(0x98, 0x010b, true);
	dv.setUint32(0xa8, 0x1000, true);
	dv.setUint32(0xb4, 0x0040_0000, true);
	dv.setUint32(0xb8, 0x1000, true);
	dv.setUint32(0xbc, 0x200, true);
	dv.setUint32(0xd0, 0x2000, true);
	dv.setUint32(0xd4, 0x200, true);
	dv.setUint16(0xdc, 2, true);
	dv.setUint32(0x178, 0x7478652e, true);
	dv.setUint32(0x180, 0x1000, true);
	dv.setUint32(0x184, 0x1000, true);
	dv.setUint32(0x188, 0x200, true);
	dv.setUint32(0x18c, 0x200, true);
	dv.setUint32(0x19c, 0x60000020, true);
	buf.set(codeBytes, 0x200);
	return buf;
}

test('virtualProtect flips PAGE_READWRITE to executable protections and back while returning exact oldProtect', () => {
	const mem = new GuestMemory(16, 64);
	const base = mem.virtualAlloc(0, 0x2000, 0x3000, PAGE_READWRITE);
	assert.ok(base >= PAGE_SIZE);
	assert.equal(mem.isExecutableAddress(base), false, 'initial PAGE_READWRITE must not be executable');

	// All four Windows execute protections must make isExecutableAddress true.
	let expectedOld = PAGE_READWRITE;
	for (const execProt of [0x10 /* PAGE_EXECUTE */, 0x20 /* PAGE_EXECUTE_READ */, 0x40 /* PAGE_EXECUTE_READWRITE */, 0x80 /* PAGE_EXECUTE_WRITECOPY */]) {
		const res = mem.virtualProtect(base, 0x2000, execProt);
		assert.notEqual(res, false);
		assert.equal(res.oldProtect, expectedOld);
		assert.equal(res.oldProtects.length, 1);
		assert.equal(res.oldProtects[0].base, base);
		assert.equal(res.oldProtects[0].size, 0x2000);
		assert.equal(res.oldProtects[0].oldProtect, expectedOld);
		assert.equal(mem.isExecutableAddress(base + 0x100), true, `protect=0x${execProt.toString(16)} must be executable`);
		expectedOld = execProt;
	}

	// Non-executable protections must make isExecutableAddress false.
	for (const nonExecProt of [0x01 /* PAGE_NOACCESS */, 0x02 /* PAGE_READONLY */, 0x04 /* PAGE_READWRITE */]) {
		const res = mem.virtualProtect(base, 0x2000, nonExecProt);
		assert.notEqual(res, false);
		assert.equal(res.oldProtect, expectedOld);
		assert.equal(mem.isExecutableAddress(base + 0x100), false, `protect=0x${nonExecProt.toString(16)} must not be executable`);
		expectedOld = nonExecProt;
	}
});

test('virtualProtect refuses page 0 and leaves page 0 non-executable RW data', () => {
	const mem = new GuestMemory(16, 64);
	assert.equal(mem.virtualProtect(0, 0x1000, 0x40), false);
	assert.equal(mem.virtualProtect(0x3c0, 0x100, 0x20), false);
	assert.equal(mem.virtualProtect(0xfff, 0x2000, 0x40), false);

	const p0 = mem.getVirtualBlock(0x3c0);
	assert.ok(p0);
	assert.equal(p0.base, 0);
	assert.equal(p0.size, PAGE_SIZE);
	assert.equal(p0.protect, PAGE_READWRITE);
	assert.equal(mem.isExecutableAddress(0x3c0), false);
});

test('virtualProtect over a multi-block range updates every overlapping block and preserves each base and size', () => {
	const mem = new GuestMemory(16, 64);
	const b1 = mem.virtualAlloc(0, 0x2000, 0x3000, 0x04 /* PAGE_READWRITE */);
	const b2 = mem.virtualAlloc(0, 0x3000, 0x3000, 0x02 /* PAGE_READONLY */);
	const b3 = mem.virtualAlloc(0, 0x1000, 0x3000, 0x04 /* PAGE_READWRITE */);
	assert.ok(b2 > b1 && b3 > b2);

	// Span from middle of b1 through middle of b2 (does not overlap b3).
	const rangeStart = (b1 + 0x1000) >>> 0;
	const rangeSize = ((b2 + 0x1000) - rangeStart) >>> 0;
	const res = mem.virtualProtect(rangeStart, rangeSize, 0x20 /* PAGE_EXECUTE_READ */);
	assert.notEqual(res, false);
	assert.equal(res.oldProtect, 0x04);
	assert.equal(res.oldProtects.length, 2);
	assert.deepEqual(res.oldProtects, [
		{ base: b1, size: 0x2000, oldProtect: 0x04 },
		{ base: b2, size: 0x3000, oldProtect: 0x02 },
	]);

	// Both b1 and b2 updated and preserved base/size; b3 untouched.
	const blk1 = mem.getVirtualBlock(b1);
	const blk2 = mem.getVirtualBlock(b2);
	const blk3 = mem.getVirtualBlock(b3);
	assert.equal(blk1.base, b1);
	assert.equal(blk1.size, 0x2000);
	assert.equal(blk1.protect, 0x20);
	assert.equal(blk2.base, b2);
	assert.equal(blk2.size, 0x3000);
	assert.equal(blk2.protect, 0x20);
	assert.equal(blk3.protect, 0x04);
	assert.equal(mem.isExecutableAddress(b1), true);
	assert.equal(mem.isExecutableAddress(b2), true);
	assert.equal(mem.isExecutableAddress(b3), false);
});

test('virtualProtect changes survive HLE1 snapshot save and restore into a fresh kernel', async () => {
	const nt1 = new NtKernel(createMemoryFs());
	await nt1.init();
	const k1 = new X86HleKernel({
		kernel: nt1,
		commandLine: 'C:\\Apps\\Test\\vprot-snap.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});
	k1.loadPe(buildMinimalPe32(new Uint8Array([0xf4])));

	const jitBuf = k1.mem.virtualAlloc(0, 0x2000, 0x3000, PAGE_READWRITE);
	const dataBuf = k1.mem.virtualAlloc(0, 0x1000, 0x3000, PAGE_READWRITE);
	const vp = k1.mem.virtualProtect(jitBuf, 0x2000, 0x20 /* PAGE_EXECUTE_READ */);
	assert.notEqual(vp, false);
	assert.equal(k1.mem.isExecutableAddress(jitBuf), true);
	assert.equal(k1.mem.isExecutableAddress(dataBuf), false);

	const snapBytes = saveX86HleSnapshotBytes(k1, { appId: 'vprot-snap', codec: 'none' });
	k1.dispose();

	const nt2 = new NtKernel(createMemoryFs());
	await nt2.init();
	const k2 = new X86HleKernel({
		kernel: nt2,
		commandLine: 'C:\\Apps\\Test\\vprot-snap.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});
	restoreX86HleSnapshot(k2, snapBytes);

	assert.equal(k2.mem.getVirtualBlock(jitBuf)?.protect, 0x20, 'PAGE_EXECUTE_READ must survive snapshot restore');
	assert.equal(k2.mem.isExecutableAddress(jitBuf), true);
	assert.equal(k2.mem.getVirtualBlock(dataBuf)?.protect, 0x04, 'PAGE_READWRITE must survive snapshot restore');
	assert.equal(k2.mem.isExecutableAddress(dataBuf), false);
	assert.equal(k2.mem.getVirtualBlock(0x3c0)?.protect, 0x04, 'page 0 must stay non-executable after restore');
	assert.equal(k2.mem.isExecutableAddress(0x3c0), false);
	k2.dispose();
});
