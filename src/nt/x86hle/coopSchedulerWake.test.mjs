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
const { X86HleKernel } = await import('./runner.ts');

const WAIT_OBJECT_0 = 0x0000_0000;
const WAIT_TIMEOUT = 0x0000_0102;
const WAIT_FAILED = 0xffff_ffff;
const INFINITE = 0xffff_ffff;
const STILL_ACTIVE = 259;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_TIMEOUT = 1460;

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

	async function dispatchCall(dll, fn, args = [], retAddr = 0x02d5_8b5c) {
		const thunk = imports.register(dll, fn).thunkAddr;
		cpu.eip = thunk;
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, retAddr >>> 0);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((cpu.esp + 4 + i * 4) >>> 0, args[i] >>> 0);
		}
		await win32.dispatch(cpu, thunk);
		return { eax: cpu.eax >>> 0, eip: cpu.eip >>> 0, thunk: thunk >>> 0 };
	}

	function allocAnsi(str) {
		const ptr = mem.heapAlloc(str.length + 1, true);
		for (let i = 0; i < str.length; i++) mem.writeU8(ptr + i, str.charCodeAt(i));
		mem.writeU8(ptr + str.length, 0);
		return ptr;
	}

	function allocWide(str) {
		const ptr = mem.heapAlloc((str.length + 1) * 2, true);
		for (let i = 0; i < str.length; i++) mem.writeU16(ptr + i * 2, str.charCodeAt(i));
		mem.writeU16(ptr + str.length * 2, 0);
		return ptr;
	}

	return { mem, cpu, imports, win32, dispatchCall, allocAnsi, allocWide };
}

// CASE A: main-thread INFINITE wait at callbackDepth > 0 pumps cooperative threads across multiple slices
test('Case A: INFINITE WaitForSingleObject and WaitForMultipleObjects at callbackDepth > 0 pump cooperative thread until signaled', async () => {
	const { mem, win32, dispatchCall } = await createHarness();
	win32.interactiveMode = true;
	win32.callbackDepth = 1;

	const hSem = win32.threads.createSemaphore(0, 10, null);
	let slices = 0;
	win32.threads.setCooperativeRunner(async () => {
		slices++;
		if (slices >= 5) {
			win32.threads.releaseSemaphore(hSem, 1);
		}
		return STILL_ACTIVE;
	});
	win32.threads.createThread(0x0040_1000, 0, 0, 0);

	const rSingle = await dispatchCall('kernel32.dll', 'WaitForSingleObject', [hSem, INFINITE]);
	assert.equal(rSingle.eax, WAIT_OBJECT_0, 'WaitForSingleObject(INFINITE) at callbackDepth > 0 must succeed instead of WAIT_TIMEOUT');
	assert.equal(slices, 5);

	// Now test WaitForMultipleObjects at callbackDepth > 0 requiring 4 more slices
	slices = 0;
	const lpHandles = mem.heapAlloc(4, true);
	mem.writeU32(lpHandles, hSem);
	win32.threads.setCooperativeRunner(async () => {
		slices++;
		if (slices >= 4) {
			win32.threads.releaseSemaphore(hSem, 1);
		}
		return STILL_ACTIVE;
	});
	const rMulti = await dispatchCall('kernel32.dll', 'WaitForMultipleObjects', [1, lpHandles, 0, INFINITE]);
	assert.equal(rMulti.eax, WAIT_OBJECT_0, 'WaitForMultipleObjects(INFINITE) at callbackDepth > 0 must succeed instead of WAIT_TIMEOUT');
	assert.equal(slices, 4);
});

// CASE B1: msvcp140!_Cnd_signal / _Cnd_broadcast wakes a parked cooperative waiter
test('Case B: msvcp140!_Cnd_signal wakes a wait-blocked cooperative waiter and yields main thread', async () => {
	const { mem, win32, dispatchCall } = await createHarness();
	const condPtr = mem.heapAlloc(64, true);
	const mtxPtr = mem.heapAlloc(64, true);
	const created = win32.threads.createThread(0x0040_2000, 0, 0, 0);

	// Park the cooperative thread inside _Cnd_wait
	const prevTid = win32.threads.getCurrentTid();
	win32.threads.setCurrentTid(created.tid);
	win32.inCooperativeThread = true;
	win32.yieldCooperativeThread = false;
	await dispatchCall('msvcp140.dll', '_Cnd_wait', [condPtr, mtxPtr]);
	assert.equal(win32.yieldCooperativeThread, true);

	// Confirm the cooperative thread is wait-blocked
	win32.inCooperativeThread = false;
	win32.threads.setCurrentTid(prevTid);
	assert.equal(win32.threads.getRunnableCooperativeThreads(prevTid, performance.now()).length, 0);

	// Main thread calls _Cnd_signal: sequence bumps, cooperative waiter becomes immediately runnable, main thread yields
	win32.yieldMainThread = false;
	const seqBefore = mem.readU32(condPtr);
	await dispatchCall('msvcp140.dll', '_Cnd_signal', [condPtr]);
	assert.notEqual(mem.readU32(condPtr), seqBefore, '_Cnd_signal bumps condition variable sequence word');
	assert.equal(win32.threads.getRunnableCooperativeThreads(prevTid, performance.now()).length, 1, 'parked cooperative waiter must become runnable after _Cnd_signal');
	assert.equal(win32.yieldMainThread, true, '_Cnd_signal sets yieldMainThread when a cooperative thread was wait-blocked');
});

// CASE B2: SleepConditionVariableCS parks cooperative thread until WakeConditionVariable bumps sequence
test('Case B: SleepConditionVariableCS parks cooperative waiter and WakeConditionVariable wakes it', async () => {
	const { mem, win32, dispatchCall } = await createHarness();
	const cvPtr = mem.heapAlloc(8, true);
	const csPtr = mem.heapAlloc(24, true);
	await dispatchCall('kernel32.dll', 'InitializeConditionVariable', [cvPtr]);
	const created = win32.threads.createThread(0x0040_2100, 0, 0, 0);
	const mainTid = win32.threads.getCurrentTid();

	// Cooperative thread enters SleepConditionVariableCS: must park with EIP still on thunk and yield
	win32.threads.setCurrentTid(created.tid);
	win32.inCooperativeThread = true;
	win32.yieldCooperativeThread = false;
	const r1 = await dispatchCall('kernel32.dll', 'SleepConditionVariableCS', [cvPtr, csPtr, INFINITE]);
	assert.equal(r1.eip, r1.thunk, 'SleepConditionVariableCS must park cooperative waiter with EIP on thunk');
	assert.equal(win32.yieldCooperativeThread, true, 'SleepConditionVariableCS must set yieldCooperativeThread');
	assert.equal(win32.threads.getRunnableCooperativeThreads(mainTid, performance.now()).length, 0, 'parked cooperative waiter is wait-blocked');

	// Re-entering before WakeConditionVariable stays parked
	win32.yieldCooperativeThread = false;
	const r2 = await dispatchCall('kernel32.dll', 'SleepConditionVariableCS', [cvPtr, csPtr, INFINITE]);
	assert.equal(r2.eip, r2.thunk, 'SleepConditionVariableCS must stay parked until signaled');
	assert.equal(win32.yieldCooperativeThread, true);

	// Main thread calls WakeConditionVariable: sequence word bumps and waiter is woken
	win32.inCooperativeThread = false;
	win32.threads.setCurrentTid(mainTid);
	win32.yieldMainThread = false;
	const seqBefore = mem.readU32(cvPtr);
	await dispatchCall('kernel32.dll', 'WakeConditionVariable', [cvPtr]);
	assert.equal(mem.readU32(cvPtr), (seqBefore + 1) >>> 0, 'WakeConditionVariable bumps guest CV sequence word');
	assert.equal(win32.threads.getRunnableCooperativeThreads(mainTid, performance.now()).length, 1, 'WakeConditionVariable wakes parked cooperative waiter');
	assert.equal(win32.yieldMainThread, true);

	// Cooperative thread resumes SleepConditionVariableCS and returns TRUE (1)
	win32.threads.setCurrentTid(created.tid);
	win32.inCooperativeThread = true;
	win32.yieldCooperativeThread = false;
	const r3 = await dispatchCall('kernel32.dll', 'SleepConditionVariableCS', [cvPtr, csPtr, INFINITE]);
	assert.equal(r3.eip, 0x02d5_8b5c, 'SleepConditionVariableCS returns after WakeConditionVariable');
	assert.equal(r3.eax, 1);
	assert.equal(win32.yieldCooperativeThread, false);

	// Finite timeout expires cleanly with ERROR_TIMEOUT
	win32.yieldCooperativeThread = false;
	const r4 = await dispatchCall('kernel32.dll', 'SleepConditionVariableCS', [cvPtr, csPtr, 10]);
	assert.equal(r4.eip, r4.thunk);
	win32.virtualTimeOffsetMs += 20;
	win32.yieldCooperativeThread = false;
	const r5 = await dispatchCall('kernel32.dll', 'SleepConditionVariableCS', [cvPtr, csPtr, 10]);
	assert.equal(r5.eip, 0x02d5_8b5c);
	assert.equal(r5.eax, 0);
	assert.equal(mem.getLastError(), ERROR_TIMEOUT);
});

// CASE C: main-thread INFINITE wait does not return WAIT_TIMEOUT when all cooperative threads are wait-blocked
test('Case C: main-thread INFINITE wait yields instead of WAIT_TIMEOUT when all cooperative threads are temporarily wait-blocked', async () => {
	const { mem, win32, dispatchCall } = await createHarness();
	win32.interactiveMode = true;

	const hEv = win32.threads.createEvent(true, false, null);
	const created = win32.threads.createThread(0x0040_3000, 0, 0, 0);
	win32.threads.markCooperativeWaitBlocked(created.tid, 80, performance.now());

	// Confirm no immediately runnable cooperative threads, no timers, no active streams
	assert.equal(win32.threads.getRunnableCooperativeThreads(win32.threads.getCurrentTid(), performance.now()).length, 0);
	assert.equal(win32.timers.size, 0);

	const rSingle = await dispatchCall('kernel32.dll', 'WaitForSingleObject', [hEv, INFINITE]);
	assert.equal(rSingle.eip, rSingle.thunk, 'WaitForSingleObject(INFINITE) must stay parked while a wait-blocked cooperative thread exists');
	assert.equal(win32.waitingForMessage, true);

	win32.waitingForMessage = false;
	const lpHandles = mem.heapAlloc(4, true);
	mem.writeU32(lpHandles, hEv);
	const rMulti = await dispatchCall('kernel32.dll', 'WaitForMultipleObjects', [1, lpHandles, 0, INFINITE]);
	assert.equal(rMulti.eip, rMulti.thunk, 'WaitForMultipleObjects(INFINITE) must stay parked while a wait-blocked cooperative thread exists');
	assert.equal(win32.waitingForMessage, true);
});

// CASE D: PulseEvent pumps cooperative threads between SetEvent and ResetEvent; same-frame SetEvent then ResetEvent yields main thread
test('Case D: PulseEvent and same-frame SetEvent/ResetEvent do not lose the wake', async () => {
	const { win32, dispatchCall } = await createHarness();
	const hEv = win32.threads.createEvent(true, false, null);
	const created = win32.threads.createThread(0x0040_4000, 0, 0, 0);
	const mainTid = win32.threads.getCurrentTid();

	// Part 1: PulseEvent pumps cooperative thread between SetEvent and ResetEvent
	let observedSignaled = false;
	win32.threads.setCooperativeRunner(async () => {
		const res = await win32.threads.waitForSingleObject(hEv, 0, created.tid);
		if (res === WAIT_OBJECT_0) observedSignaled = true;
		return STILL_ACTIVE;
	});
	win32.threads.markCooperativeWaitBlocked(created.tid, 80, performance.now(), hEv);

	const rPulse = await dispatchCall('kernel32.dll', 'PulseEvent', [hEv]);
	assert.equal(rPulse.eax, 1);
	assert.equal(observedSignaled, true, 'cooperative thread must observe signaled event during PulseEvent');
	assert.equal(await win32.threads.waitForSingleObject(hEv, 0, mainTid), WAIT_TIMEOUT, 'PulseEvent resets the event after waking waiters');

	// Part 2: SetEvent when a cooperative thread is wait-blocked on hEv yields main thread before a same-frame ResetEvent
	win32.threads.markCooperativeWaitBlocked(created.tid, 80, performance.now(), hEv);
	win32.yieldMainThread = false;
	const rSet = await dispatchCall('kernel32.dll', 'SetEvent', [hEv]);
	assert.equal(rSet.eax, 1);
	assert.equal(win32.yieldMainThread, true, 'SetEvent must set yieldMainThread when a cooperative waiter was blocked on that event');

	// Part 3: ReleaseSemaphore when a cooperative thread is wait-blocked on hSem yields main thread
	const hSem = win32.threads.createSemaphore(0, 4, null);
	win32.threads.markCooperativeWaitBlocked(created.tid, 80, performance.now(), hSem);
	win32.yieldMainThread = false;
	const rRel = await dispatchCall('kernel32.dll', 'ReleaseSemaphore', [hSem, 1, 0]);
	assert.equal(rRel.eax, 1);
	assert.equal(win32.yieldMainThread, true, 'ReleaseSemaphore must set yieldMainThread when a cooperative waiter was blocked on that semaphore');
});

// CASE E: batch-mode runLoaded schedules cooperative threads periodically without main thread blocking
test('Case E: runLoadedInternal pumps cooperative threads even when main thread spins without blocking', async () => {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({ kernel, maxSteps: 250_000, enableJit: false });

	// Set up a tiny x86 main loop that spins reading [flagAddr] until it becomes non-zero, then HLT (0xF4).
	// Code at 0x0040_1000:
	//   A1 <flagAddr>    mov eax, [flagAddr]
	//   85 C0            test eax, eax
	//   74 F7            jz -9 (back to mov eax)
	//   F4               hlt
	const codeAddr = 0x0040_1000;
	const flagAddr = runner.mem.heapAlloc(4, true);
	runner.mem.writeU32(flagAddr, 0);
	const code = new Uint8Array([
		0xa1,
		flagAddr & 0xff,
		(flagAddr >>> 8) & 0xff,
		(flagAddr >>> 16) & 0xff,
		(flagAddr >>> 24) & 0xff,
		0x85, 0xc0,
		0x74, 0xf7,
		0xf4,
	]);
	runner.mem.writeBytes(codeAddr, code);
	runner.loadedImage = { entryPoint: codeAddr, imageBase: 0x0040_0000, sizeOfImage: 0x10000 };
	runner.cpu.eip = codeAddr;
	runner.cpu.halted = false;

	let coopRan = false;
	runner.threads.setCooperativeRunner(async () => {
		coopRan = true;
		runner.mem.writeU32(flagAddr, 1);
		return 0;
	});
	runner.threads.createThread(0x0040_2000, 0, 0, 0);

	const res = await runner.runLoaded(250_000);
	assert.equal(coopRan, true, 'runLoadedInternal must periodically pump cooperative threads');
	assert.equal(runner.cpu.halted, true, 'main thread must observe flag set by cooperative thread and halt');
	assert.ok(res.steps < 250_000, 'main thread should halt well before maxSteps once cooperative thread sets flag');
});

// CASE F: Sleep, SleepEx, and SwitchToThread yield cooperative threads and Sleep(0) yields main thread
test('Case F: Sleep, SleepEx, and SwitchToThread yield cooperative threads and Sleep(0) yields main thread', async () => {
	const { win32, dispatchCall } = await createHarness();
	const created = win32.threads.createThread(0x0040_5000, 0, 0, 0);
	const mainTid = win32.threads.getCurrentTid();

	// Cooperative thread calling Sleep(25): wait-blocked and yields immediately
	win32.threads.setCurrentTid(created.tid);
	win32.inCooperativeThread = true;
	win32.yieldCooperativeThread = false;
	await dispatchCall('kernel32.dll', 'Sleep', [25]);
	assert.equal(win32.yieldCooperativeThread, true, 'Sleep(25) inside cooperative thread must set yieldCooperativeThread');
	assert.equal(win32.threads.getRunnableCooperativeThreads(mainTid, performance.now()).length, 0, 'Sleep(25) marks cooperative thread wait-blocked');

	// Cooperative thread calling Sleep(0): yields immediately without wait-blocking
	win32.threads.wakeCooperativeThreads(created.tid);
	win32.yieldCooperativeThread = false;
	await dispatchCall('kernel32.dll', 'Sleep', [0]);
	assert.equal(win32.yieldCooperativeThread, true, 'Sleep(0) inside cooperative thread must yield immediately');
	assert.equal(win32.threads.getRunnableCooperativeThreads(mainTid, performance.now()).length, 1, 'Sleep(0) does not wait-block');

	// Cooperative thread calling SleepEx(15, 0): wait-blocked and yields
	win32.yieldCooperativeThread = false;
	await dispatchCall('kernel32.dll', 'SleepEx', [15, 0]);
	assert.equal(win32.yieldCooperativeThread, true, 'SleepEx(15, 0) inside cooperative thread must yield');
	assert.equal(win32.threads.getRunnableCooperativeThreads(mainTid, performance.now()).length, 0);

	// Cooperative thread calling SwitchToThread: yields immediately
	win32.threads.wakeCooperativeThreads(created.tid);
	win32.yieldCooperativeThread = false;
	const rSwitchCoop = await dispatchCall('kernel32.dll', 'SwitchToThread', []);
	assert.equal(rSwitchCoop.eax, 1);
	assert.equal(win32.yieldCooperativeThread, true, 'SwitchToThread inside cooperative thread must yield');

	// Main thread calling Sleep(0) and SwitchToThread: yields main thread
	win32.inCooperativeThread = false;
	win32.threads.setCurrentTid(mainTid);
	win32.yieldMainThread = false;
	await dispatchCall('kernel32.dll', 'Sleep', [0]);
	assert.equal(win32.yieldMainThread, true, 'Sleep(0) on main thread must set yieldMainThread');

	win32.yieldMainThread = false;
	await dispatchCall('kernel32.dll', 'SwitchToThread', []);
	assert.equal(win32.yieldMainThread, true, 'SwitchToThread on main thread must set yieldMainThread');
});

// CASE G: mutex wait pumps cooperative threads; SignalObjectAndWait handles event/semaphore/mutex; OpenEvent/OpenMutex find named objects
test('Case G: mutex WaitForSingleObject pumps cooperative threads, SignalObjectAndWait dispatches by kind, OpenEvent/OpenMutex find named objects', async () => {
	const { mem, win32, dispatchCall, allocAnsi, allocWide } = await createHarness();
	const mainTid = win32.threads.getCurrentTid();
	const created = win32.threads.createThread(0x0040_6000, 0, 0, 0);

	// 1. Mutex wait pumps cooperative thread that owns and releases the mutex
	const hMtx = win32.threads.createMutex(true, null, created.tid);
	let releasedByCoop = false;
	win32.threads.setCooperativeRunner(async () => {
		releasedByCoop = win32.threads.releaseMutex(hMtx, created.tid);
		return STILL_ACTIVE;
	});
	const rMtxWait = await win32.threads.waitForSingleObject(hMtx, INFINITE, mainTid);
	assert.equal(releasedByCoop, true);
	assert.equal(rMtxWait, WAIT_OBJECT_0, 'waitForSingleObject on owned mutex must pump cooperative threads');

	// 2. SignalObjectAndWait supports semaphore, mutex, and event
	const hSem = win32.threads.createSemaphore(0, 2, null);
	const hWaitEv = win32.threads.createEvent(true, true, null);
	const rSigSem = await dispatchCall('kernel32.dll', 'SignalObjectAndWait', [hSem, hWaitEv, 0, 0]);
	assert.equal(rSigSem.eax, WAIT_OBJECT_0);
	assert.equal(await win32.threads.waitForSingleObject(hSem, 0, mainTid), WAIT_OBJECT_0, 'SignalObjectAndWait must release semaphore');

	// Main thread currently owns hMtx from step 1; SignalObjectAndWait should release it
	const rSigMtx = await dispatchCall('kernel32.dll', 'SignalObjectAndWait', [hMtx, hWaitEv, 0, 0]);
	assert.equal(rSigMtx.eax, WAIT_OBJECT_0);
	assert.equal(await win32.threads.waitForSingleObject(hMtx, 0, created.tid), WAIT_OBJECT_0, 'SignalObjectAndWait must release mutex');

	// Invalid handle returns WAIT_FAILED
	const rSigBad = await dispatchCall('kernel32.dll', 'SignalObjectAndWait', [0xdead_beef, hWaitEv, 0, 0]);
	assert.equal(rSigBad.eax, WAIT_FAILED);

	// 3. OpenEventA / OpenEventW and OpenMutexA / OpenMutexW
	const evNameW = allocWide('Global\\VibeTestEvent');
	const evNameLowerA = allocAnsi('global\\vibetestevent');
	const evMissingW = allocWide('Global\\DoesNotExistEvent');
	const rCreateEv = await dispatchCall('kernel32.dll', 'CreateEventW', [0, 1, 0, evNameW]);
	assert.notEqual(rCreateEv.eax, 0);

	const rOpenEvA = await dispatchCall('kernel32.dll', 'OpenEventA', [0x001f_0003, 0, evNameLowerA]);
	assert.equal(rOpenEvA.eax, rCreateEv.eax, 'OpenEventA must find existing named event case-insensitively');
	assert.equal(mem.getLastError(), 0);

	const rOpenEvMiss = await dispatchCall('kernel32.dll', 'OpenEventW', [0x001f_0003, 0, evMissingW]);
	assert.equal(rOpenEvMiss.eax, 0);
	assert.equal(mem.getLastError(), ERROR_FILE_NOT_FOUND);

	const mtxNameW = allocWide('Global\\VibeTestMutex');
	const mtxNameLowerA = allocAnsi('global\\vibetestmutex');
	const mtxMissingA = allocAnsi('Global\\DoesNotExistMutex');
	const rCreateMtx = await dispatchCall('kernel32.dll', 'CreateMutexW', [0, 0, mtxNameW]);
	assert.notEqual(rCreateMtx.eax, 0);

	const rOpenMtxA = await dispatchCall('kernel32.dll', 'OpenMutexA', [0x001f_0001, 0, mtxNameLowerA]);
	assert.equal(rOpenMtxA.eax, rCreateMtx.eax, 'OpenMutexA must find existing named mutex case-insensitively');
	assert.equal(mem.getLastError(), 0);

	const rOpenMtxMiss = await dispatchCall('kernel32.dll', 'OpenMutexA', [0x001f_0001, 0, mtxMissingA]);
	assert.equal(rOpenMtxMiss.eax, 0);
	assert.equal(mem.getLastError(), ERROR_FILE_NOT_FOUND);
});
