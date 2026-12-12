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

const SA = 'setupapi.dll';
const WS = 'winspool.drv';

function guid(mem, text) {
	const p = mem.heapAlloc(16, true);
	const h = text.replace(/[{}-]/g, '');
	mem.writeU32(p, parseInt(h.slice(0, 8), 16) >>> 0);
	mem.writeU16(p + 4, parseInt(h.slice(8, 12), 16));
	mem.writeU16(p + 6, parseInt(h.slice(12, 16), 16));
	for (let i = 0; i < 8; i++) mem.writeU8(p + 8 + i, parseInt(h.slice(16 + i * 2, 18 + i * 2), 16));
	return p;
}

test('setupapi ext: class image list, image indexes and class icons', async () => {
	const t = await createSubsystem();
	const { call, mem } = t;
	const data = mem.heapAlloc(12, true);
	assert.equal((await call(SA, 'SetupDiGetClassImageList', [data])).eax, 0, 'cbSize unset');
	mem.writeU32(data, 12);
	const r = await call(SA, 'SetupDiGetClassImageList', [data]);
	assert.equal(r.popped, 4);
	assert.equal(r.eax, 1);
	const il = mem.readU32(data + 4);
	assert.ok(il !== 0);
	const count = (await call('comctl32.dll', 'ImageList_GetImageCount', [il])).eax;
	const n = mem.heapAlloc(4, true);
	await call(SA, 'SetupDiBuildClassInfoListExW', [0, 0, 0, n, 0, 0]);
	assert.equal(count, mem.readU32(n) + 1, 'one image per class and the unknown one');
	const idx = mem.heapAlloc(4, true);
	const display = guid(mem, '{4D36E968-E325-11CE-BFC1-08002BE10318}');
	const keyboard = guid(mem, '{4D36E96B-E325-11CE-BFC1-08002BE10318}');
	const g = await call(SA, 'SetupDiGetClassImageIndex', [data, display, idx]);
	assert.equal(g.popped, 12);
	assert.equal(g.eax, 1);
	const di = mem.readU32(idx);
	await call(SA, 'SetupDiGetClassImageIndex', [data, keyboard, idx]);
	assert.notEqual(mem.readU32(idx), di);
	await call(SA, 'SetupDiGetClassImageIndex', [data, guid(mem, '{01234567-89AB-CDEF-0123-456789ABCDEF}'), idx]);
	assert.equal(mem.readU32(idx), count - 1, 'unknown class');
	assert.equal((await call(SA, 'SetupDiDestroyClassImageList', [data])).eax, 1);
	assert.equal((await call(SA, 'SetupDiDestroyClassImageList', [data])).eax, 0);
	mem.writeU32(data, 12);
	assert.equal((await call(SA, 'SetupDiGetClassImageListExW', [data, 0, 0])).popped, 12);
	assert.equal((await call(SA, 'SetupDiGetClassImageListExW', [data, 0, 1])).eax, 0, 'Reserved must be NULL');

	const large = mem.heapAlloc(4, true);
	const mini = mem.heapAlloc(4, true);
	const li = await call(SA, 'SetupDiLoadClassIcon', [display, large, mini]);
	assert.equal(li.popped, 12);
	assert.equal(li.eax, 1);
	assert.ok(mem.readU32(large) !== 0);
	assert.equal(mem.readU32(mini), 2, 'the display mini-icon');
	await call(SA, 'SetupDiLoadClassIcon', [guid(mem, '{01234567-89AB-CDEF-0123-456789ABCDEF}'), 0, mini]);
	assert.equal(mem.readU32(mini), 11);
});

test('setupapi ext: wizard page and duplicate device move validate like setupapi', async () => {
	const t = await createSubsystem();
	const { call, mem } = t;
	assert.equal((await call(SA, 'SetupDiGetWizardPage', [0x1234, 0, 0, 1, 0])).eax, 0);
	const set = (await call(SA, 'SetupDiCreateDeviceInfoList', [0, 0])).eax;
	assert.ok(set !== 0 && set !== 0xffffffff);
	const wiz = mem.heapAlloc(64, true);
	assert.equal((await call(SA, 'SetupDiGetWizardPage', [set, 0, wiz, 2, 0])).eax, 0);
	assert.equal((await call(SA, 'SetupDiMoveDuplicateDevice', [set, 0])).popped, 8);
});

test('winspool ext: monitors, empty driver list, no printer handles', async () => {
	const t = await createSubsystem();
	const { call, mem, strA } = t;
	const need = mem.heapAlloc(4, true);
	const got = mem.heapAlloc(4, true);
	const r = await call(WS, 'EnumMonitorsA', [0, 2, 0, 0, need, got]);
	assert.equal(r.popped, 24);
	assert.equal(r.eax, 0);
	const n = mem.readU32(need);
	const buf = mem.heapAlloc(n, true);
	assert.equal((await call(WS, 'EnumMonitorsA', [0, 2, buf, n, need, got])).eax, 1);
	assert.equal(mem.readU32(got), 2);
	assert.equal(mem.readCString(mem.readU32(buf)), 'Local Port');
	assert.equal(mem.readCString(mem.readU32(buf + 12)), 'Standard TCP/IP Port');
	assert.equal(mem.readCString(mem.readU32(buf + 20)), 'tcpmon.dll');
	assert.equal((await call(WS, 'EnumMonitorsA', [0, 3, buf, n, need, got])).eax, 0);
	const d = await call(WS, 'EnumPrinterDriversA', [0, strA('Windows NT x86'), 3, buf, n, need, got]);
	assert.equal(d.popped, 28);
	assert.equal(d.eax, 1);
	assert.equal(mem.readU32(got), 0);
	assert.equal((await call(WS, 'EnumPrinterDriversA', [0, strA('Windows CE'), 3, buf, n, need, got])).eax, 0);
	assert.equal((await call(WS, 'GetPrinterW', [0x1234, 2, buf, n, need])).popped, 20);
	assert.equal((await call(WS, 'GetPrinterA', [0x1234, 2, buf, n, need])).eax, 0);
	assert.equal((await call(WS, 'SetPrinterA', [0x1234, 2, buf, 0])).popped, 16);
	assert.equal((await call(WS, 'GetJobW', [0x1234, 1, 1, buf, n, need])).popped, 24);
});
