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
const U = await import('./coverageUcrt.ts');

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
	return { kernel, mem, cpu, win32, imports, call, callThunk, comCall, strA, strW };
}



test('ucrt: lround rounding and the C-locale forms', async () => {
	assert.equal(U.lroundOf(2.5), 3);
	assert.equal(U.lroundOf(-2.5), -3);
	assert.equal(U.lroundOf(1e20), -0x80000000);
	assert.equal(U.lroundOf(NaN), -0x80000000);
	const { mem, call, strA } = await createSubsystem();
	const f = new DataView(new ArrayBuffer(4));
	f.setFloat32(0, -1.5, true);
	assert.equal((await call('api-ms-win-crt-math-l1-1-0.dll', 'lroundf', [f.getUint32(0, true)])).eax | 0, -2);
	const d = new DataView(new ArrayBuffer(8));
	d.setFloat64(0, -Infinity, true);
	assert.equal((await call('ucrtbase.dll', '_ldclass', [d.getUint32(0, true), d.getUint32(4, true)])).eax, 1);
	assert.equal((await call('ucrtbase.dll', '_ldsign', [d.getUint32(0, true), d.getUint32(4, true)])).eax, 0x8000);
	d.setFloat64(0, 0, true);
	assert.equal((await call('ucrtbase.dll', '_ldclass', [0, 0])).eax, 0);
	assert.equal((await call('api-ms-win-crt-runtime-l1-1-0.dll', '_seh_filter_exe', [0xc0000005, 0])).eax, 0);
	// _isctype_l passes through to _isctype: 'A' is _UPPER (1)
	assert.equal((await call('api-ms-win-crt-string-l1-1-0.dll', '_isctype_l', [0x41, 1, 0])).eax & 1, 1);
	void mem; void strA;
});

test('ucrt: the private set reaches msvcrt coverage through the _o_ alias', async () => {
	const { mem, call, strW } = await createSubsystem();
	const drive = mem.heapAlloc(16, true);
	const dir = mem.heapAlloc(512, true);
	const name = mem.heapAlloc(512, true);
	const ext = mem.heapAlloc(64, true);
	const r = await call('api-ms-win-crt-private-l1-1-0.dll', '_o__wsplitpath_s', [strW('C:\\a\\b.txt'), drive, 8, dir, 256, name, 256, ext, 32]);
	assert.equal(r.eax, 0);
	assert.equal(mem.readWString(name), 'b');
	assert.equal(mem.readWString(ext), '.txt');
	const pp = mem.heapAlloc(16, true);
	const f = (await call('ucrtbase.dll', '__acrt_iob_func', [1])).eax;
	assert.equal((await call('ucrtbase.dll', '_get_stream_buffer_pointers', [f, pp, pp + 4, pp + 8])).eax, 0);
	assert.equal(mem.readU32(pp), f + 8);
	assert.equal(mem.readU32(pp + 4), f);
	assert.equal(mem.readU32(pp + 8), f + 4);
	assert.equal((await call('ucrtbase.dll', '_lock_file', [f])).eax, 0);
	assert.equal((await call('ucrtbase.dll', '_unlock_file', [f])).eax, 0);
});
