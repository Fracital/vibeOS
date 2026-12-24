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
const { Win32HleSubsystem } = await import('./win32Hle.ts');

const WAIT_OBJECT_0 = 0x0000_0000;
const WAIT_TIMEOUT = 0x0000_0102;
const WM_TIMER = 0x0113;
const WM_USER_PLUS_1 = 0x0401;
const NEAR_INFINITE = 0xffff_fffe;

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
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, {});
	const stackBase = mem.heapAlloc(1 << 16, true);
	const stackTop = (stackBase + (1 << 16) - 0x100) >>> 0;
	cpu.esp = stackTop;

	async function dispatchCall(dll, fn, args = []) {
		const thunk = imports.register(dll, fn).thunkAddr;
		cpu.eip = thunk;
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0x02d5_8b5c);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((cpu.esp + 4 + i * 4) >>> 0, args[i] >>> 0);
		}
		await win32.dispatch(cpu, thunk);
		return { eax: cpu.eax >>> 0, eip: cpu.eip >>> 0, thunk: thunk >>> 0 };
	}

	return { mem, cpu, imports, win32, dispatchCall };
}

test('WaitForMultipleObjectsEx with dwMilliseconds=0xfffffffe yields without draining WM_USER+1 or timers, then wakes when worker signals semaphore', async () => {
	const { mem, win32, dispatchCall } = await createHarness();
	win32.interactiveMode = true;

	const hwnd = 65564;
	win32.windows.set(hwnd, {
		hwnd,
		parentHwnd: 0,
		ownerHwnd: 0,
		tid: 1204,
		className: 'QEventDispatcherWin32_Internal_Widget121386800',
		text: '',
		style: 0,
		exStyle: 0,
		x: 0,
		y: 0,
		width: 0,
		height: 0,
		visible: false,
		needsPaint: false,
		domBacked: false,
		wndProc: 0x0050_0000,
		framebuffer: new Uint8ClampedArray(0),
		surface: { dirty: false },
		dirty: false,
	});

	// Queue WM_USER + 1 and install the two timers matching Studio's QEventDispatcherWin32 hwnd.
	win32.messageQueue.push({
		hwnd,
		message: WM_USER_PLUS_1,
		wParam: 0,
		lParam: 0,
		time: 0,
		ptX: 0,
		ptY: 0,
	});
	const now = Date.now();
	win32.timers.set(`${hwnd}:1`, {
		hwnd,
		idEvent: 1,
		elapseMs: 30000,
		timerProc: 0,
		nextFireMs: now + 30000,
	});
	win32.timers.set(`${hwnd}:4294967294`, {
		hwnd,
		idEvent: 4294967294,
		elapseMs: 10,
		timerProc: 0,
		nextFireMs: now - 1000, // already expired
	});

	const hSem = win32.threads.createSemaphore(0, 0x7fff_ffff, null);
	const lpHandles = mem.heapAlloc(4, true);
	mem.writeU32(lpHandles, hSem);

	let workerRuns = 0;
	let signalOnRun = false;
	win32.threads.setCooperativeRunner(async () => {
		workerRuns++;
		if (signalOnRun) {
			win32.threads.releaseSemaphore(hSem, 1);
		}
		return 259; // STILL_ACTIVE
	});
	win32.threads.createThread(0x02d5_9350, 0, 0, 0);

	// First call: worker has not signaled yet. Must yield without timing out or pumping messages/timers.
	const r1 = await dispatchCall('kernel32.dll', 'WaitForMultipleObjectsEx', [1, lpHandles, 0, NEAR_INFINITE, 0]);
	assert.equal(r1.eip, r1.thunk, 'EIP stays on WaitForMultipleObjectsEx thunk while blocked');
	assert.equal(win32.waitingForMessage, true);
	assert.equal(win32.waitHandleCount, 1);
	assert.ok(workerRuns >= 1, 'cooperative worker thread ran during wait');
	assert.equal(win32.messageQueue.length, 1, 'plain kernel wait must not drain WM_USER+1');
	assert.equal(win32.messageQueue[0].message, WM_USER_PLUS_1);
	assert.equal(win32.messageQueue.some((m) => m.message === WM_TIMER), false, 'plain kernel wait must not pump expired timers');
	assert.equal(win32.timers.size, 2);

	// Second call: worker signals the semaphore. Main thread wakes with WAIT_OBJECT_0 and queue remains intact.
	win32.waitingForMessage = false;
	win32.waitHandleCount = 0;
	signalOnRun = true;
	const r2 = await dispatchCall('kernel32.dll', 'WaitForMultipleObjectsEx', [1, lpHandles, 0, NEAR_INFINITE, 0]);
	assert.equal(r2.eip, 0x02d5_8b5c, 'EIP advances past thunk after semaphore is signaled');
	assert.equal(r2.eax, WAIT_OBJECT_0);
	assert.equal(win32.waitingForMessage, false);
	assert.equal(win32.messageQueue.length, 1);
	assert.equal(win32.messageQueue[0].message, WM_USER_PLUS_1);
	assert.equal(win32.messageQueue.some((m) => m.message === WM_TIMER), false);
});

test('cooperative thread treats dwMilliseconds=0xfffffffe as near-infinite without recording a finite deadline', async () => {
	const { mem, win32, dispatchCall } = await createHarness();
	const hSem = win32.threads.createSemaphore(0, 0x7fff_ffff, null);
	const lpHandles = mem.heapAlloc(4, true);
	mem.writeU32(lpHandles, hSem);

	win32.inCooperativeThread = true;
	win32.yieldCooperativeThread = false;

	const rSingle = await dispatchCall('kernel32.dll', 'WaitForSingleObjectEx', [hSem, NEAR_INFINITE, 0]);
	assert.equal(rSingle.eip, rSingle.thunk);
	assert.equal(win32.yieldCooperativeThread, true);
	assert.equal(win32.coopWaitDeadlines.size, 0, 'WaitForSingleObjectEx(0xfffffffe) must not record a coopWaitDeadlines entry');

	win32.yieldCooperativeThread = false;
	const rMulti = await dispatchCall('kernel32.dll', 'WaitForMultipleObjectsEx', [1, lpHandles, 0, NEAR_INFINITE, 0]);
	assert.equal(rMulti.eip, rMulti.thunk);
	assert.equal(win32.yieldCooperativeThread, true);
	assert.equal(win32.coopWaitDeadlines.size, 0, 'WaitForMultipleObjectsEx(0xfffffffe) must not record a coopWaitDeadlines entry');

	win32.threads.releaseSemaphore(hSem, 1);
	win32.yieldCooperativeThread = false;
	const rWake = await dispatchCall('kernel32.dll', 'WaitForMultipleObjectsEx', [1, lpHandles, 0, NEAR_INFINITE, 0]);
	assert.equal(rWake.eip, 0x02d5_8b5c);
	assert.equal(rWake.eax, WAIT_OBJECT_0);
});

test('MsgWaitForMultipleObjectsEx wakes on WM_USER+1, pumps expired timer, and treats 0xfffffffe as unbounded for hidden windows', async () => {
	const { mem, win32, dispatchCall } = await createHarness();
	win32.interactiveMode = true;

	const hwnd = 65564;
	win32.windows.set(hwnd, {
		hwnd,
		parentHwnd: 0,
		ownerHwnd: 0,
		tid: 1204,
		className: 'QEventDispatcherWin32_Internal_Widget121386800',
		text: '',
		style: 0,
		exStyle: 0,
		x: 0,
		y: 0,
		width: 0,
		height: 0,
		visible: false,
		needsPaint: false,
		domBacked: false,
		wndProc: 0x0050_0000,
		framebuffer: new Uint8ClampedArray(0),
		surface: { dirty: false },
		dirty: false,
	});
	const now = Date.now();
	win32.timers.set(`${hwnd}:1`, {
		hwnd,
		idEvent: 1,
		elapseMs: 30000,
		timerProc: 0,
		nextFireMs: now + 30000,
	});
	win32.timers.set(`${hwnd}:4294967294`, {
		hwnd,
		idEvent: 4294967294,
		elapseMs: 10,
		timerProc: 0,
		nextFireMs: now - 1000,
	});
	win32.messageQueue.push({
		hwnd,
		message: WM_USER_PLUS_1,
		wParam: 0,
		lParam: 0,
		time: 0,
		ptX: 0,
		ptY: 0,
	});

	const hSem = win32.threads.createSemaphore(0, 0x7fff_ffff, null);
	const lpHandles = mem.heapAlloc(4, true);
	mem.writeU32(lpHandles, hSem);

	// MsgWaitForMultipleObjectsEx pumps expired timers and wakes with WAIT_OBJECT_0 + nCount (1).
	const rMsg = await dispatchCall('user32.dll', 'MsgWaitForMultipleObjectsEx', [1, lpHandles, NEAR_INFINITE, 0x04ff, 0]);
	assert.equal(rMsg.eip, 0x02d5_8b5c);
	assert.equal(rMsg.eax, 1);
	assert.equal(win32.messageQueue.some((m) => m.message === WM_USER_PLUS_1), true);
	assert.equal(win32.messageQueue.some((m) => m.message === WM_TIMER && m.wParam === 4294967294), true);

	// Once drained and with future timers only, 0xfffffffe waits on the hidden top-level window without setting sleepUntilMs.
	win32.messageQueue.length = 0;
	win32.timers.get(`${hwnd}:4294967294`).nextFireMs = Date.now() + 60000;
	win32.timers.get(`${hwnd}:1`).nextFireMs = Date.now() + 60000;
	win32.sleepUntilMs = 0;
	const rWait = await dispatchCall('user32.dll', 'MsgWaitForMultipleObjectsEx', [1, lpHandles, NEAR_INFINITE, 0x04ff, 0]);
	assert.equal(rWait.eip, rWait.thunk);
	assert.equal(win32.waitingForMessage, true);
	assert.equal(win32.waitHandleCount, 1);
	assert.equal(win32.sleepUntilMs, 0);
});

test('WaitForMultipleObjectsEx with finite timeout returns WAIT_TIMEOUT when handle stays unsignaled', async () => {
	const { mem, win32, dispatchCall } = await createHarness();
	win32.interactiveMode = true;
	const hSem = win32.threads.createSemaphore(0, 0x7fff_ffff, null);
	const lpHandles = mem.heapAlloc(4, true);
	mem.writeU32(lpHandles, hSem);

	const r = await dispatchCall('kernel32.dll', 'WaitForMultipleObjectsEx', [1, lpHandles, 0, 16, 0]);
	assert.equal(r.eip, 0x02d5_8b5c);
	assert.equal(r.eax, WAIT_TIMEOUT);
	assert.equal(win32.waitingForMessage, false);
});

test('secondary guest thread gets 1 MiB stack with 64 KiB guard region that faults cleanly on overflow without corrupting heap', async () => {
	const { mem, win32 } = await createHarness();
	const sentinelAddr = mem.heapAlloc(64, true);
	mem.writeU32(sentinelAddr, 0xdead_beef);

	const second = win32.threads.createThread(0x0040_2000, 0, 0, 0x4 /* CREATE_SUSPENDED */);
	const usableBytes = (second.stackBase + 0x100 - second.stackLimit) >>> 0;
	assert.ok(usableBytes >= 1024 * 1024, `expected >= 1 MiB usable stack, got ${usableBytes}`);

	// Top and bottom of the usable stack are readable/writable.
	mem.writeU32(second.stackBase - 4, 0x1122_3344);
	assert.equal(mem.readU32(second.stackBase - 4), 0x1122_3344);
	mem.writeU32(second.stackLimit, 0x5566_7788);
	assert.equal(mem.readU32(second.stackLimit), 0x5566_7788);

	// Growing the stack past stackLimit into the 64 KiB guard region must take a clean fault.
	assert.throws(
		() => mem.writeU32((second.stackLimit - 4) >>> 0, 0x99aa_bbcc),
		/Stack guard page fault/,
		'overflowing past stackLimit must throw a clean Stack guard page fault',
	);
	assert.throws(
		() => mem.readU32((second.stackLimit - 0x1000) >>> 0),
		/Stack guard page fault/,
		'reading inside the stack guard region must throw a clean Stack guard page fault',
	);

	// Adjacent heap memory remains completely intact.
	assert.equal(mem.readU32(sentinelAddr), 0xdead_beef);
});
