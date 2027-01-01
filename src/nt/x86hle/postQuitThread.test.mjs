import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../ntoskrnl.ts');
const { X86Cpu } = await import('./cpu.ts');
const { GuestMemory } = await import('./memory.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { Win32HleSubsystem, WM_QUIT } = await import('./win32Hle.ts');

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return dec.decode(b);
		},
		async writeFile(p, d) {
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			if (!dirs.has(p)) throw enoent(p);
			return [];
		},
		async mkdir(p) {
			dirs.add(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 1_700_000_000_000 };
			throw enoent(p);
		},
		async exists(p) {
			return dirs.has(p) || files.has(p);
		},
		async unlink(p) {
			files.delete(p);
		},
	};
}

async function createHarness() {
	const exits = [];
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, {
		callbacks: {
			onExit(exitCode, reason) {
				exits.push({ exitCode, reason });
			},
		},
	});
	const stackBase = mem.heapAlloc(1 << 16, true);
	const stackTop = (stackBase + (1 << 16) - 0x100) >>> 0;
	cpu.esp = stackTop;

	async function dispatchCall(dll, fn, args = [], retAddr = 0x0040_1000) {
		const thunk = imports.register(dll, fn).thunkAddr;
		cpu.eip = thunk;
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, retAddr >>> 0);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((cpu.esp + 4 + i * 4) >>> 0, args[i] >>> 0);
		}
		await win32.dispatch(cpu, thunk);
		return { eax: cpu.eax >>> 0, eip: cpu.eip >>> 0 };
	}

	return { mem, win32, exits, dispatchCall };
}

test('PostQuitMessage on a worker thread exits only that thread, not the process', async () => {
	const { mem, win32, exits, dispatchCall } = await createHarness();
	const mainTid = win32.threads.mainTid;
	const worker = win32.threads.createThread({
		startAddr: 0x0040_2000,
		param: 0,
		stackSize: 0x10000,
	});
	assert.notEqual(worker.tid, mainTid);

	const msgBuf = mem.heapAlloc(28, true);

	// Worker thread posts quit(7).
	win32.threads.setCurrentTid(worker.tid);
	await dispatchCall('user32.dll', 'PostQuitMessage', [7]);

	assert.equal(win32.quitPosted, false, 'worker PostQuitMessage must not set global quitPosted');
	assert.equal(win32.exitCode, 0, 'worker PostQuitMessage must not overwrite process exitCode');
	assert.equal(exits.length, 0, 'worker PostQuitMessage must not fire onExit');

	// Main thread must not see the worker's WM_QUIT via PeekMessageA.
	win32.threads.setCurrentTid(mainTid);
	const mainPeek = await dispatchCall('user32.dll', 'PeekMessageA', [msgBuf, 0, 0, 0, 1]);
	assert.equal(mainPeek.eax, 0, 'main thread must not receive worker WM_QUIT');

	// Main-thread modal dialog pump must also skip the worker's WM_QUIT.
	win32.activeModalDialog = { hwnd: 0x1234, dlgProc: 0, ownerHwnd: 0 };
	win32.activeDialogResult = null;
	await win32.pumpModalDialogMessages();
	assert.equal(win32.activeDialogResult, null, 'modal dialog on main thread must ignore worker WM_QUIT');
	win32.activeModalDialog = null;

	// Worker thread receives its own WM_QUIT(7) and GetMessageA returns 0.
	win32.threads.setCurrentTid(worker.tid);
	const workerGet = await dispatchCall('user32.dll', 'GetMessageA', [msgBuf, 0, 0, 0]);
	assert.equal(workerGet.eax, 0, 'worker GetMessageA must return 0 for WM_QUIT');
	assert.equal(mem.readU32(msgBuf + 4), WM_QUIT);
	assert.equal(mem.readU32(msgBuf + 8), 7);
	assert.equal(exits.length, 0, 'process must remain alive after worker receives WM_QUIT');

	// Main thread PostQuitMessage(0) exits the process normally.
	win32.threads.setCurrentTid(mainTid);
	await dispatchCall('user32.dll', 'PostQuitMessage', [0]);
	assert.equal(win32.quitPosted, true);
	assert.equal(win32.exitCode, 0);
	assert.deepEqual(exits, [{ exitCode: 0, reason: 'post-quit' }]);

	const mainGet = await dispatchCall('user32.dll', 'GetMessageA', [msgBuf, 0, 0, 0]);
	assert.equal(mainGet.eax, 0);
	assert.equal(mem.readU32(msgBuf + 4), WM_QUIT);
	assert.equal(mem.readU32(msgBuf + 8), 0);
});
