import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../ntoskrnl.ts');
const { X86HleKernel } = await import('./runner.ts');

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	const enc = new TextEncoder();
	const norm = (p) => '/' + p.replace(/\\/g, '/').split('/').filter(Boolean).join('/');
	return {
		async readFile(p) {
			const v = files.get(norm(p));
			if (!v) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
			return v;
		},
		async readFileText(p) {
			return new TextDecoder().decode(await this.readFile(p));
		},
		async writeFile(p, d) {
			files.set(norm(p), typeof d === 'string' ? enc.encode(d) : new Uint8Array(d));
		},
		async mkdir(p) {
			dirs.add(norm(p));
		},
		async exists(p) {
			return files.has(norm(p)) || dirs.has(norm(p));
		},
		async isDirectory(p) {
			return dirs.has(norm(p));
		},
		async readdir() {
			return [];
		},
		async unlink(p) {
			files.delete(norm(p));
		},
		async stat(p) {
			const k = norm(p);
			if (!files.has(k) && !dirs.has(k)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
			return { size: files.get(k)?.length ?? 0, isDirectory: dirs.has(k), mtimeMs: Date.now() };
		},
	};
}

async function callWin32(kernel, dll, fn, args) {
	const { cpu, mem, win32 } = kernel;
	const thunk = win32.imports.register(dll, fn).thunkAddr >>> 0;
	const sp = cpu.regs[4];
	const newSp = sp - 4 * (args.length + 1);
	cpu.regs[4] = newSp;
	mem.writeU32(newSp, 0x0040_1000);
	for (let i = 0; i < args.length; i++) {
		mem.writeU32(newSp + 4 + i * 4, args[i] >>> 0);
	}
	await win32.dispatch(cpu, thunk);
	cpu.regs[4] = sp;
	return cpu.regs[0] >>> 0;
}

test('DuplicateHandle propagates unnamed event signaling across sibling X86HleKernel processes', async () => {
	const ntKernel = new NtKernel(createMemoryFs());
	const procA = new X86HleKernel({
		kernel: ntKernel,
		commandLine: 'a.exe',
		compatProfile: 'win95',
		jitTiering: 'interp-only',
		memoryMb: 16,
		maxMemoryMb: 32,
		pid: 1201,
	});
	const procB = new X86HleKernel({
		kernel: ntKernel,
		commandLine: 'b.exe',
		compatProfile: 'win95',
		jitTiering: 'interp-only',
		memoryMb: 16,
		maxMemoryMb: 32,
		pid: 1202,
	});

	try {
		// Create unnamed manual-reset event (unsignaled) in procA.
		const hSrcEvent = await callWin32(procA, 'kernel32.dll', 'CreateEventW', [0, 1, 0, 0]);
		assert.notEqual(hSrcEvent, 0);

		// Open procB from procA and duplicate the unnamed event into procB.
		const hProcB = await callWin32(procA, 'kernel32.dll', 'OpenProcess', [0x001f_0fff, 0, 1202]);
		assert.equal(hProcB, 0x0009_0000 | 1202);

		const outPtr = procA.mem.heapAlloc(4);
		const dupOk = await callWin32(procA, 'kernel32.dll', 'DuplicateHandle', [
			0xffff_ffff,
			hSrcEvent,
			hProcB,
			outPtr,
			0,
			0,
			2, // DUPLICATE_SAME_ACCESS
		]);
		assert.equal(dupOk, 1);
		const hDstEvent = procA.mem.readU32(outPtr) >>> 0;
		assert.notEqual(hDstEvent, 0);

		// Before SetEvent, procB's duplicated handle is unsignaled (WAIT_TIMEOUT = 0x102).
		const waitBefore = await callWin32(procB, 'kernel32.dll', 'WaitForSingleObject', [hDstEvent, 0]);
		assert.equal(waitBefore, 0x102);

		// Signaling procA's handle must wake/signal procB's duplicated handle (WAIT_OBJECT_0 = 0).
		const setOk = await callWin32(procA, 'kernel32.dll', 'SetEvent', [hSrcEvent]);
		assert.equal(setOk, 1);
		const waitAfter = await callWin32(procB, 'kernel32.dll', 'WaitForSingleObject', [hDstEvent, 0]);
		assert.equal(waitAfter, 0);
	} finally {
		procA.dispose();
		procB.dispose();
	}
});
