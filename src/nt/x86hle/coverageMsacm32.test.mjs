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

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');
await import('./apiCoverage.ts');
const { def } = await import('./apiCoverageCore.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user']);
	const ensureParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return dec.decode(b);
		},
		async writeFile(p, d) {
			ensureParents(p);
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			ensureParents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			const prefix = p === '/' ? '/' : p + '/';
			const names = new Set();
			for (const d of dirs) if (d !== p && d.startsWith(prefix)) names.add(d.slice(prefix.length).split('/')[0]);
			for (const f of files.keys()) if (f.startsWith(prefix)) names.add(f.slice(prefix.length).split('/')[0]);
			return [...names].filter(Boolean);
		},
		async mkdir(p, o) {
			if (o?.recursive) ensureParents(p + '/x');
			dirs.add(p);
		},
		async rename(a, b) {
			if (files.has(a)) {
				files.set(b, files.get(a));
				files.delete(a);
			}
		},
		async rm(p) {
			files.delete(p);
			dirs.delete(p);
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 1_700_000_000_000 };
			throw enoent(p);
		},
	};
}

async function createSubsystem() {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, {});
	const stackBase = mem.heapAlloc(1 << 18, true);
	const stackTop = (stackBase + (1 << 18) - 0x100) >>> 0;
	cpu.esp = stackTop;

	async function call(dll, fn, args = []) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		const espBefore = cpu.esp;
		await win32.dispatch(cpu, imports.register(dll, fn).thunkAddr);
		assert.equal(cpu.eip >>> 0, 0xdead_beef, `${fn} returns to caller`);
		return { eax: cpu.eax >>> 0, edx: cpu.edx >>> 0, popped: (cpu.esp - espBefore - 4) >>> 0 };
	}
	async function callThunk(thunk, args = []) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		await win32.dispatch(cpu, thunk);
		assert.equal(cpu.eip >>> 0, 0xdead_beef);
		return cpu.eax >>> 0;
	}
	// method `slot` of a COM object, `this` first
	const comCall = (obj, slot, args = []) => callThunk(mem.readU32(mem.readU32(obj) + slot * 4), [obj, ...args]);
	const strA = (s) => {
		const p = mem.heapAlloc(s.length + 1, true);
		mem.writeCString(p, s, s.length + 1);
		return p;
	};
	const strW = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s, s.length + 1);
		return p;
	};
	// UNICODE_STRING over a fresh copy of s
	const us = (s) => {
		const p = mem.heapAlloc(8, true);
		mem.writeU16(p, s.length * 2);
		mem.writeU16(p + 2, (s.length + 1) * 2);
		mem.writeU32(p + 4, strW(s));
		return p;
	};
	// x86 machine code in guest memory, for guest callbacks
	const code = (bytes) => {
		const p = mem.heapAlloc(bytes.length + 16, true);
		mem.writeBytes(p, new Uint8Array(bytes));
		return p;
	};
	return { kernel, mem, cpu, win32, imports, call, callThunk, comCall, strA, strW, us, code };
}

const ACM = 'msacm32.dll';

const wfx = (mem, f) => {
	const p = mem.heapAlloc(64, true);
	mem.writeU16(p, f.tag);
	mem.writeU16(p + 2, f.ch);
	mem.writeU32(p + 4, f.rate);
	mem.writeU32(p + 8, f.avg ?? f.rate * f.align);
	mem.writeU16(p + 12, f.align);
	mem.writeU16(p + 14, f.bits);
	mem.writeU16(p + 16, f.cb ?? 0);
	if (f.spb) mem.writeU16(p + 18, f.spb);
	return p;
};
const pcmFmt = (mem, rate, bits, ch) => wfx(mem, { tag: 1, ch, rate, bits, align: (ch * bits) / 8 });

// prepares a header over src bytes and a dst buffer, converts, returns the result
async function convert(call, mem, has, src, dstLen, flags = 0) {
	const h = mem.heapAlloc(84, true);
	const ps = mem.heapAlloc(Math.max(4, src.length), true);
	mem.writeBytes(ps, src);
	const pd = mem.heapAlloc(Math.max(4, dstLen), true);
	mem.writeU32(h, 84);
	mem.writeU32(h + 12, ps);
	mem.writeU32(h + 16, src.length);
	mem.writeU32(h + 28, pd);
	mem.writeU32(h + 32, dstLen);
	assert.equal((await call(ACM, 'acmStreamPrepareHeader', [has, h, 0])).eax, 0);
	const r = await call(ACM, 'acmStreamConvert', [has, h, flags]);
	assert.equal(r.popped, 12);
	assert.equal(r.eax, 0);
	assert.ok(mem.readU32(h + 4) & 0x10000, 'DONE');
	const out = mem.readBytes(pd, mem.readU32(h + 36)).slice();
	const used = mem.readU32(h + 20);
	assert.equal((await call(ACM, 'acmStreamUnprepareHeader', [has, h, 0])).eax, 0);
	return { out, used };
}

test('msacm32: drivers, metrics, format tags and formats', async () => {
	const { call, mem, imports } = await createSubsystem();
	const v = mem.heapAlloc(4, true);
	assert.equal((await call(ACM, 'acmMetrics', [0, 1, v])).eax, 0);
	assert.equal(mem.readU32(v), 4);
	assert.equal((await call(ACM, 'acmMetrics', [0, 50, v])).eax, 0);
	assert.equal(mem.readU32(v), 50, 'MAX_SIZE_FORMAT is the Microsoft ADPCM format');

	const ids = [];
	def('vibetest.dll', 'DrvEnum', 3, (c) => {
		ids.push([c.arg(0), c.arg(2)]);
		c.ret(1);
	});
	assert.equal((await call(ACM, 'acmDriverEnum', [imports.register('vibetest.dll', 'DrvEnum').thunkAddr, 7, 0])).eax, 0);
	assert.equal(ids.length, 4);
	const dd = mem.heapAlloc(920, true);
	mem.writeU32(dd, 920);
	assert.equal((await call(ACM, 'acmDriverDetailsA', [ids[1][0], dd, 0])).eax, 0);
	assert.equal(mem.readCString(dd + 72), 'Microsoft IMA ADPCM CODEC');
	assert.equal(mem.readU32(dd + 28), 2, 'PCM and IMA ADPCM tags');
	const had = mem.heapAlloc(4, true);
	assert.equal((await call(ACM, 'acmDriverOpen', [had, ids[1][0], 0])).eax, 0);
	assert.equal((await call(ACM, 'acmDriverClose', [mem.readU32(had), 0])).eax, 0);
	assert.equal((await call(ACM, 'acmDriverClose', [mem.readU32(had), 0])).eax, 5);

	const tags = [];
	def('vibetest.dll', 'TagEnum', 4, (c) => {
		tags.push([c.mem.readU32(c.arg(1) + 8), c.mem.readCString(c.arg(1) + 24)]);
		c.ret(1);
	});
	const tagd = mem.heapAlloc(72, true);
	mem.writeU32(tagd, 72);
	assert.equal((await call(ACM, 'acmFormatTagEnumA', [0, tagd, imports.register('vibetest.dll', 'TagEnum').thunkAddr, 0, 0])).eax, 0);
	assert.deepEqual(tags, [
		[1, 'PCM'],
		[0x11, 'IMA ADPCM'],
		[2, 'Microsoft ADPCM'],
		[6, 'CCITT A-Law'],
		[7, 'CCITT u-Law'],
	]);
	mem.writeU32(tagd + 8, 0x11);
	assert.equal((await call(ACM, 'acmFormatTagDetailsA', [0, tagd, 1])).eax, 0);
	assert.deepEqual([mem.readU32(tagd + 12), mem.readU32(tagd + 20)], [20, 8]);

	const fmts = [];
	def('vibetest.dll', 'FmtEnum', 4, (c) => {
		fmts.push(c.mem.readCString(c.arg(1) + 24));
		c.ret(1);
	});
	const fd = mem.heapAlloc(152, true);
	const fw = mem.heapAlloc(64, true);
	mem.writeU32(fd, 152);
	mem.writeU32(fd + 16, fw);
	mem.writeU32(fd + 20, 64);
	mem.writeU16(fw, 0x11);
	assert.equal((await call(ACM, 'acmFormatEnumA', [0, fd, imports.register('vibetest.dll', 'FmtEnum').thunkAddr, 0, 0x10000])).eax, 0);
	assert.equal(fmts.length, 8);
	assert.equal(fmts[0], '8.000 kHz, 4 Bit, Mono');
	assert.equal(fmts[7], '44.100 kHz, 4 Bit, Stereo');

	// a suggestion for IMA ADPCM is 16-bit PCM at the same rate and channel count
	const ima = wfx(mem, { tag: 0x11, ch: 2, rate: 22050, bits: 4, align: 1024, cb: 2, spb: 1017 });
	const dst = mem.heapAlloc(64, true);
	assert.equal((await call(ACM, 'acmFormatSuggest', [0, ima, dst, 64, 0])).eax, 0);
	assert.deepEqual([mem.readU16(dst), mem.readU16(dst + 2), mem.readU32(dst + 4), mem.readU16(dst + 14)], [1, 2, 22050, 16]);

	// no dialog: the chooser accepts the caller's format
	const ch = mem.heapAlloc(232, true);
	mem.writeU32(ch, 232);
	mem.writeU32(ch + 4, 0x40);
	mem.writeU32(ch + 12, ima);
	mem.writeU32(ch + 16, 64);
	assert.equal((await call(ACM, 'acmFormatChooseA', [ch])).eax, 0);
	assert.equal(mem.readCString(ch + 24), 'IMA ADPCM');
	assert.equal(mem.readCString(ch + 72), '22.050 kHz, 4 Bit, Stereo');
});

test('msacm32: IMA ADPCM encode and decode round trip', async () => {
	const { call, mem } = await createSubsystem();
	const pcm = pcmFmt(mem, 22050, 16, 1);
	const ima = wfx(mem, { tag: 0x11, ch: 1, rate: 22050, bits: 4, align: 512, cb: 2, spb: 1017 });
	const has = mem.heapAlloc(4, true);
	assert.equal((await call(ACM, 'acmStreamOpen', [has, 0, pcm, ima, 0, 0, 0, 0])).popped, 32);
	const enc = mem.readU32(has);
	const n = 1017 * 4;
	const src = new Uint8Array(n * 2);
	const dv = new DataView(src.buffer);
	for (let i = 0; i < n; i++) dv.setInt16(i * 2, Math.round(8000 * Math.sin(i / 10)), true);
	const size = mem.heapAlloc(4, true);
	assert.equal((await call(ACM, 'acmStreamSize', [enc, src.length, size, 0])).eax, 0);
	assert.equal(mem.readU32(size), 512 * 4);
	const e = await convert(call, mem, enc, src, 4096);
	assert.equal(e.out.length, 2048);
	assert.equal(e.used, src.length);

	assert.equal((await call(ACM, 'acmStreamOpen', [has, 0, ima, pcm, 0, 0, 0, 0])).eax, 0);
	const dec = mem.readU32(has);
	const d = await convert(call, mem, dec, e.out, n * 2);
	assert.equal(d.out.length, n * 2);
	const back = new DataView(d.out.buffer);
	// the step size starts at its smallest, so the first samples lag while it ramps up
	let err = 0;
	for (let i = 32; i < n; i++) err = Math.max(err, Math.abs(back.getInt16(i * 2, true) - dv.getInt16(i * 2, true)));
	assert.ok(err < 1200, `IMA ADPCM error ${err}`);
	assert.equal((await call(ACM, 'acmStreamClose', [dec, 0])).eax, 0);
	assert.equal((await call(ACM, 'acmStreamClose', [dec, 0])).eax, 5);

	// the codec does not resample
	const pcm11 = pcmFmt(mem, 11025, 16, 1);
	assert.equal((await call(ACM, 'acmStreamOpen', [0, 0, ima, pcm11, 0, 0, 0, 1])).eax, 512);
	assert.equal((await call(ACM, 'acmStreamOpen', [0, 0, ima, pcm, 0, 0, 0, 1])).eax, 0);
});

test('msacm32: Microsoft ADPCM block decode', async () => {
	const { call, mem } = await createSubsystem();
	const ms = mem.heapAlloc(64, true);
	mem.writeU16(ms, 2);
	mem.writeU16(ms + 2, 1);
	mem.writeU32(ms + 4, 8000);
	mem.writeU32(ms + 8, 4096);
	mem.writeU16(ms + 12, 256);
	mem.writeU16(ms + 14, 4);
	mem.writeU16(ms + 16, 32);
	mem.writeU16(ms + 18, 500);
	mem.writeU16(ms + 20, 7);
	[
		[256, 0],
		[512, -256],
		[0, 0],
		[192, 64],
		[240, 0],
		[460, -208],
		[392, -232],
	].forEach(([a, b], i) => {
		mem.writeU16(ms + 22 + i * 4, a & 0xffff);
		mem.writeU16(ms + 24 + i * 4, b & 0xffff);
	});
	const pcm = pcmFmt(mem, 8000, 16, 1);
	const has = mem.heapAlloc(4, true);
	assert.equal((await call(ACM, 'acmStreamOpen', [has, 0, ms, pcm, 0, 0, 0, 0])).eax, 0);
	// predictor 0 (256, 0), delta 16, sample1 100, sample2 50, all nibbles zero
	const blk = new Uint8Array(256);
	blk[0] = 0;
	blk[1] = 16;
	blk[3] = 100;
	blk[5] = 50;
	const d = await convert(call, mem, mem.readU32(has), blk, 2000);
	assert.equal(d.out.length, 1000);
	const v = new DataView(d.out.buffer);
	assert.deepEqual([v.getInt16(0, true), v.getInt16(2, true), v.getInt16(4, true), v.getInt16(998, true)], [50, 100, 100, 100]);
	// the codec only decodes
	assert.equal((await call(ACM, 'acmStreamOpen', [0, 0, pcm, ms, 0, 0, 0, 1])).eax, 512);
});

test('msacm32: PCM conversion, G.711 and header rules', async () => {
	const { call, mem } = await createSubsystem();
	const s8 = pcmFmt(mem, 11025, 8, 2);
	const m16 = pcmFmt(mem, 22050, 16, 1);
	const has = mem.heapAlloc(4, true);
	assert.equal((await call(ACM, 'acmStreamOpen', [has, 0, s8, m16, 0, 0, 0, 0])).eax, 0);
	const st = mem.readU32(has);
	const size = mem.heapAlloc(4, true);
	assert.equal((await call(ACM, 'acmStreamSize', [st, 200, size, 0])).eax, 0);
	assert.equal(mem.readU32(size), 400, '100 stereo bytes frames to 200 mono 16-bit frames');
	// left 128+64, right 128: mono is the average, 0x2000
	const src = new Uint8Array(200);
	for (let i = 0; i < 100; i++) {
		src[i * 2] = 192;
		src[i * 2 + 1] = 128;
	}
	const r = await convert(call, mem, st, src, 400, 0x30);
	assert.ok(r.out.length >= 396 && r.out.length <= 400, `got ${r.out.length}`);
	assert.equal(new DataView(r.out.buffer).getInt16(20, true), 0x2000);

	// unprepared header
	const h = mem.heapAlloc(84, true);
	mem.writeU32(h, 84);
	assert.equal((await call(ACM, 'acmStreamConvert', [st, h, 0])).eax, 514);
	assert.equal((await call(ACM, 'acmStreamUnprepareHeader', [st, h, 0])).eax, 514);
	assert.equal((await call(ACM, 'acmStreamMessage', [st, 0x4000, 0, 0])).eax, 8);

	// u-law round trip
	const p16 = pcmFmt(mem, 8000, 16, 1);
	const ulaw = wfx(mem, { tag: 7, ch: 1, rate: 8000, bits: 8, align: 1, cb: 0 });
	assert.equal((await call(ACM, 'acmStreamOpen', [has, 0, p16, ulaw, 0, 0, 0, 0])).eax, 0);
	const enc = mem.readU32(has);
	assert.equal((await call(ACM, 'acmStreamOpen', [has, 0, ulaw, p16, 0, 0, 0, 0])).eax, 0);
	const dec = mem.readU32(has);
	const samples = [0, 1000, -1000, 30000, -30000];
	const pcm = new Uint8Array(samples.length * 2);
	samples.forEach((s, i) => new DataView(pcm.buffer).setInt16(i * 2, s, true));
	const u = await convert(call, mem, enc, pcm, 16);
	assert.equal(u.out.length, samples.length);
	const back = await convert(call, mem, dec, u.out, 32);
	const bv = new DataView(back.out.buffer);
	samples.forEach((s, i) => assert.ok(Math.abs(bv.getInt16(i * 2, true) - s) <= Math.max(8, Math.abs(s) / 16), `u-law ${s}`));
});

test('msacm32: asynchronous streams notify their callback function', async () => {
	const { call, mem, imports } = await createSubsystem();
	const msgs = [];
	def('vibetest.dll', 'AcmCb', 5, (c) => {
		msgs.push(c.arg(1));
		c.ret(0);
	});
	const a = pcmFmt(mem, 22050, 16, 2);
	const b = pcmFmt(mem, 22050, 8, 2);
	const has = mem.heapAlloc(4, true);
	const cb = imports.register('vibetest.dll', 'AcmCb').thunkAddr;
	assert.equal((await call(ACM, 'acmStreamOpen', [has, 0, a, b, 0, cb, 9, 0x3_0002])).eax, 0);
	const st = mem.readU32(has);
	const r = await convert(call, mem, st, new Uint8Array(8), 4);
	assert.deepEqual([...r.out], [128, 128, 128, 128]);
	assert.equal((await call(ACM, 'acmStreamClose', [st, 0])).eax, 0);
	assert.deepEqual(msgs, [0x3d4, 0x3d6, 0x3d5]);
});
