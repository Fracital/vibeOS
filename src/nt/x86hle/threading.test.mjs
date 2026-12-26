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
const {
	CACHE_DATA,
	CACHE_INSTRUCTION,
	CACHE_UNIFIED,
	CONDITION_VARIABLE_LOCKMODE_SHARED,
	CRITICAL_SECTION_SIZE,
	RELATION_CACHE,
	RELATION_NUMA_NODE,
	RELATION_PROCESSOR_CORE,
	RELATION_PROCESSOR_PACKAGE,
	SYSTEM_LOGICAL_PROCESSOR_INFORMATION_SIZE,
	SharedGuestMemory,
	SyscallMailbox,
	WAIT_OBJECT_0,
	Win32ThreadManager,
	Win32ThreadPool,
	defaultProcessorCount,
	isCrossOriginSharedArrayBufferAvailable,
} = await import('./threading.ts');
const { ThreadPoolWorkerHost } = await import('./threadPoolWorker.ts');

for (const shared of [true, false]) {
	const label = shared ? 'SharedArrayBuffer (Atomics)' : 'ArrayBuffer (fallback)';

	test(`Interlocked operations on guest memory [${label}]`, () => {
		const mem = shared ? new SharedGuestMemory(16, 32) : new GuestMemory(16, 32);
		const pool = new Win32ThreadPool(mem, { processorCount: 4 });
		assert.equal(pool.isSharedMemory, shared);

		const addr = mem.heapAlloc(16, true);
		mem.writeU32(addr, 10);

		assert.equal(pool.interlockedIncrement(addr), 11);
		assert.equal(mem.readI32(addr), 11);

		assert.equal(pool.interlockedDecrement(addr), 10);
		assert.equal(mem.readI32(addr), 10);

		// Exchange returns previous value
		assert.equal(pool.interlockedExchange(addr, 42), 10);
		assert.equal(mem.readI32(addr), 42);

		// CompareExchange: mismatch leaves memory unchanged, returns previous
		assert.equal(pool.interlockedCompareExchange(addr, 99, 10), 42);
		assert.equal(mem.readI32(addr), 42);

		// CompareExchange: match swaps in exchange, returns previous
		assert.equal(pool.interlockedCompareExchange(addr, 99, 42), 42);
		assert.equal(mem.readI32(addr), 99);

		// ExchangeAdd returns previous value
		assert.equal(pool.interlockedExchangeAdd(addr, -9), 99);
		assert.equal(mem.readI32(addr), 90);

		// Bitwise And / Or / Xor return previous value
		mem.writeU32(addr, 0b1100);
		assert.equal(pool.interlockedAnd(addr, 0b1010), 0b1100);
		assert.equal(mem.readI32(addr), 0b1000);

		assert.equal(pool.interlockedOr(addr, 0b0011), 0b1000);
		assert.equal(mem.readI32(addr), 0b1011);

		assert.equal(pool.interlockedXor(addr, 0b1111), 0b1011);
		assert.equal(mem.readI32(addr), 0b0100);

		pool.dispose();
	});

	test(`CRITICAL_SECTION re-entrancy, spin count, and contended wake [${label}]`, async () => {
		const mem = shared ? new SharedGuestMemory(16, 32) : new GuestMemory(16, 32);
		const pool = new Win32ThreadPool(mem, { processorCount: 4 });
		const csAddr = mem.heapAlloc(CRITICAL_SECTION_SIZE, true);

		assert.equal(pool.initializeCriticalSectionAndSpinCount(csAddr, 500), true);
		assert.equal(mem.readI32(csAddr + 0x04), -1); // LockCount unlocked
		assert.equal(pool.setCriticalSectionSpinCount(csAddr, 1000), 500);

		// Thread 100 acquires and re-enters
		assert.equal(pool.tryEnterCriticalSection(csAddr, 100), true);
		assert.equal(pool.tryEnterCriticalSection(csAddr, 100), true);
		assert.equal(mem.readI32(csAddr + 0x08), 2); // RecursionCount
		assert.equal(mem.readU32(csAddr + 0x0c), 100); // OwningThread

		// Thread 200 cannot acquire while owned by 100
		assert.equal(pool.tryEnterCriticalSection(csAddr, 200), false);

		// First leave drops recursion to 1, still owned by 100
		pool.leaveCriticalSection(csAddr, 100);
		assert.equal(mem.readI32(csAddr + 0x08), 1);
		assert.equal(pool.tryEnterCriticalSection(csAddr, 200), false);

		// Thread 200 waits asynchronously while 100 releases shortly after
		let acquiredBy200 = false;
		const waiter = pool.enterCriticalSectionAsync(csAddr, 200, 1000).then((ok) => {
			acquiredBy200 = ok;
		});

		await new Promise((r) => setTimeout(r, 15));
		assert.equal(acquiredBy200, false);

		pool.leaveCriticalSection(csAddr, 100);
		await waiter;
		assert.equal(acquiredBy200, true);
		assert.equal(mem.readU32(csAddr + 0x0c), 200);

		pool.leaveCriticalSection(csAddr, 200);
		assert.equal(mem.readU32(csAddr + 0x0c), 0);
		assert.equal(mem.readI32(csAddr + 0x04), -1);

		pool.deleteCriticalSection(csAddr);
		assert.equal(mem.readU32(csAddr + 0x14), 0);
		pool.dispose();
	});

	test(`SRWLOCK shared readers and exclusive writer exclusion [${label}]`, async () => {
		const mem = shared ? new SharedGuestMemory(16, 32) : new GuestMemory(16, 32);
		const pool = new Win32ThreadPool(mem, { processorCount: 4 });
		const srwAddr = mem.heapAlloc(4, true);

		pool.initializeSRWLock(srwAddr);
		assert.equal(mem.readU32(srwAddr), 0);

		// Multiple shared readers can hold simultaneously
		assert.equal(pool.tryAcquireSRWLockShared(srwAddr), true);
		assert.equal(pool.tryAcquireSRWLockShared(srwAddr), true);
		// Exclusive writer cannot acquire while readers hold
		assert.equal(pool.tryAcquireSRWLockExclusive(srwAddr), false);

		let writerAcquired = false;
		const writerWait = pool.acquireSRWLockExclusiveAsync(srwAddr, 1000).then((ok) => {
			writerAcquired = ok;
		});

		await new Promise((r) => setTimeout(r, 10));
		pool.releaseSRWLockShared(srwAddr);
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(writerAcquired, false);

		// Releasing the last reader wakes the waiting exclusive writer
		pool.releaseSRWLockShared(srwAddr);
		await writerWait;
		assert.equal(writerAcquired, true);

		// Neither shared nor exclusive can acquire while writer holds
		assert.equal(pool.tryAcquireSRWLockShared(srwAddr), false);
		assert.equal(pool.tryAcquireSRWLockExclusive(srwAddr), false);

		// Waiting reader wakes when writer releases
		let readerAcquired = false;
		const readerWait = pool.acquireSRWLockSharedAsync(srwAddr, 1000).then((ok) => {
			readerAcquired = ok;
		});
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(readerAcquired, false);

		pool.releaseSRWLockExclusive(srwAddr);
		await readerWait;
		assert.equal(readerAcquired, true);

		pool.releaseSRWLockShared(srwAddr);
		assert.equal(mem.readU32(srwAddr), 0);
		pool.dispose();
	});

	test(`CONDITION_VARIABLE sleep/wake with CS and SRW [${label}]`, async () => {
		const mem = shared ? new SharedGuestMemory(16, 32) : new GuestMemory(16, 32);
		const pool = new Win32ThreadPool(mem, { processorCount: 4 });
		const csAddr = mem.heapAlloc(CRITICAL_SECTION_SIZE, true);
		const cvAddr = mem.heapAlloc(4, true);
		const srwAddr = mem.heapAlloc(4, true);

		pool.initializeCriticalSection(csAddr);
		pool.initializeConditionVariable(cvAddr);
		pool.initializeSRWLock(srwAddr);

		// Timeout case: returns false and re-acquires CS
		assert.equal(pool.tryEnterCriticalSection(csAddr, 100), true);
		const timedOut = await pool.sleepConditionVariableCS(cvAddr, csAddr, 20, 100);
		assert.equal(timedOut, false);
		assert.equal(mem.readU32(csAddr + 0x0c), 100);

		// Wake single waiter with CS
		const sleepPromise = pool.sleepConditionVariableCS(cvAddr, csAddr, 1000, 100);
		await new Promise((r) => setTimeout(r, 15));
		// While sleeping, CS is released so another thread can enter and wake
		assert.equal(pool.tryEnterCriticalSection(csAddr, 200), true);
		pool.wakeConditionVariable(cvAddr);
		pool.leaveCriticalSection(csAddr, 200);

		const woken = await sleepPromise;
		assert.equal(woken, true);
		assert.equal(mem.readU32(csAddr + 0x0c), 100);
		pool.leaveCriticalSection(csAddr, 100);

		// WakeAll with SRWLOCK (shared mode)
		assert.equal(pool.tryAcquireSRWLockShared(srwAddr), true);
		assert.equal(pool.tryAcquireSRWLockShared(srwAddr), true);
		const w1 = pool.sleepConditionVariableSRW(cvAddr, srwAddr, 1000, CONDITION_VARIABLE_LOCKMODE_SHARED);
		const w2 = pool.sleepConditionVariableSRW(cvAddr, srwAddr, 1000, CONDITION_VARIABLE_LOCKMODE_SHARED);
		await new Promise((r) => setTimeout(r, 15));
		pool.wakeAllConditionVariable(cvAddr);
		const [r1, r2] = await Promise.all([w1, w2]);
		assert.equal(r1, true);
		assert.equal(r2, true);
		pool.releaseSRWLockShared(srwAddr);
		pool.releaseSRWLockShared(srwAddr);
		assert.equal(mem.readU32(srwAddr), 0);

		pool.dispose();
	});

	test(`WaitOnAddress / WakeByAddressSingle / WakeByAddressAll [${label}]`, async () => {
		const mem = shared ? new SharedGuestMemory(16, 32) : new GuestMemory(16, 32);
		const pool = new Win32ThreadPool(mem, { processorCount: 4 });
		const valAddr = mem.heapAlloc(16, true);
		const cmpAddr = mem.heapAlloc(16, true);

		// Immediate return when values differ (1, 2, 4, 8 bytes)
		mem.writeU8(valAddr, 5);
		mem.writeU8(cmpAddr, 6);
		assert.equal(await pool.waitOnAddress(valAddr, cmpAddr, 1, 50), true);

		mem.writeU16(valAddr, 0x1234);
		mem.writeU16(cmpAddr, 0x1235);
		assert.equal(await pool.waitOnAddress(valAddr, cmpAddr, 2, 50), true);

		mem.writeU32(valAddr, 0x11223344);
		mem.writeU32(cmpAddr, 0x55667788);
		assert.equal(await pool.waitOnAddress(valAddr, cmpAddr, 4, 50), true);

		mem.writeU64(valAddr, 0x1122334455667788n);
		mem.writeU64(cmpAddr, 0x1122334455667789n);
		assert.equal(await pool.waitOnAddress(valAddr, cmpAddr, 8, 50), true);

		// Invalid size returns false
		assert.equal(await pool.waitOnAddress(valAddr, cmpAddr, 3, 50), false);

		// Equal values time out
		mem.writeU32(valAddr, 77);
		mem.writeU32(cmpAddr, 77);
		assert.equal(await pool.waitOnAddress(valAddr, cmpAddr, 4, 20), false);

		// WakeByAddressSingle wakes waiting caller
		const singleWait = pool.waitOnAddress(valAddr, cmpAddr, 4, 1000);
		await new Promise((r) => setTimeout(r, 15));
		mem.writeU32(valAddr, 88);
		pool.wakeByAddressSingle(valAddr);
		assert.equal(await singleWait, true);

		// WakeByAddressAll wakes multiple callers
		mem.writeU32(valAddr, 100);
		mem.writeU32(cmpAddr, 100);
		const wa1 = pool.waitOnAddress(valAddr, cmpAddr, 4, 1000);
		const wa2 = pool.waitOnAddress(valAddr, cmpAddr, 4, 1000);
		await new Promise((r) => setTimeout(r, 15));
		mem.writeU32(valAddr, 101);
		pool.wakeByAddressAll(valAddr);
		assert.deepEqual(await Promise.all([wa1, wa2]), [true, true]);

		pool.dispose();
	});
}

test('Win32ThreadPool cooperative work submission, QueueUserWorkItem, and cancellation', async () => {
	const mem = new GuestMemory(16, 32);
	const executed = [];
	const pool = new Win32ThreadPool(mem, {
		processorCount: 4,
		workRunner: async (req) => {
			executed.push({ callbackAddr: req.callbackAddr, context: req.context, core: req.processorNumber });
			return 0;
		},
	});

	assert.equal(pool.sharedWorkersEnabled, false);

	const tpHandle = pool.createThreadpool(0);
	assert.ok(tpHandle > 0);

	const workHandle = pool.createThreadpoolWork(0x0040_1000, 0x1234, tpHandle);
	assert.ok(workHandle > 0);

	assert.equal(pool.submitThreadpoolWork(workHandle), true);
	assert.equal(pool.submitThreadpoolWork(workHandle), true);
	assert.equal(pool.submitThreadpoolWork(workHandle), true);

	await pool.waitForThreadpoolWorkCallbacks(workHandle, false);
	const stats = pool.getWorkStats(workHandle);
	assert.deepEqual(stats, { pendingCount: 0, completedCount: 3 });
	assert.equal(executed.length, 3);
	assert.equal(executed[0].callbackAddr, 0x0040_1000);
	assert.equal(executed[0].context, 0x1234);

	// Test QueueUserWorkItem
	assert.equal(pool.queueUserWorkItem(0x0040_2000, 0x5678), true);
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(executed.length, 4);
	assert.equal(executed[3].callbackAddr, 0x0040_2000);
	assert.equal(executed[3].context, 0x5678);

	// Test cancelling queued pending callbacks
	const slowWork = pool.createThreadpoolWork(0x0040_3000, 0x9999, tpHandle);
	pool.submitThreadpoolWork(slowWork);
	pool.submitThreadpoolWork(slowWork);
	await pool.waitForThreadpoolWorkCallbacks(slowWork, true);
	assert.equal(pool.getWorkStats(slowWork)?.pendingCount, 0);

	assert.equal(pool.closeThreadpoolWork(workHandle), true);
	assert.equal(pool.closeThreadpoolWork(slowWork), true);
	assert.equal(pool.closeThreadpool(tpHandle), true);
	pool.dispose();
});

test('Win32ThreadPool Web Worker pool dispatches work over SharedGuestMemory with ThreadPoolWorkerHost', async () => {
	const mem = new SharedGuestMemory(16, 32);
	const sharedCounterAddr = mem.heapAlloc(4, true);
	mem.writeU32(sharedCounterAddr, 0);

	let workersCreated = 0;
	const pool = new Win32ThreadPool(mem, {
		processorCount: 2,
		workerScriptUrl: 'threadPoolWorker.ts',
		workerFactory: () => {
			workersCreated++;
			const listeners = [];
			const host = new ThreadPoolWorkerHost(
				(outbound) => {
					queueMicrotask(() => {
						for (const fn of listeners) fn({ data: outbound });
					});
				},
				(msg, ctx) => {
					// Worker atomically increments guest RAM counter using its own Win32ThreadPool view
					return ctx.pool.interlockedIncrement(msg.context);
				},
			);
			return {
				postMessage(message) {
					queueMicrotask(() => {
						void host.handleMessage(message);
					});
				},
				addEventListener(type, listener) {
					if (type === 'message') listeners.push(listener);
				},
				terminate() {},
			};
		},
	});

	assert.equal(pool.sharedWorkersEnabled, true);

	const workHandle = pool.createThreadpoolWork(0x0040_5000, sharedCounterAddr);
	for (let i = 0; i < 6; i++) {
		assert.equal(pool.submitThreadpoolWork(workHandle), true);
	}

	await pool.waitForThreadpoolWorkCallbacks(workHandle, false);

	assert.equal(mem.readI32(sharedCounterAddr), 6);
	assert.equal(workersCreated, 2); // Capped at processorCount
	assert.equal(pool.activeWorkerCount, 2);
	assert.deepEqual(pool.getWorkStats(workHandle), { pendingCount: 0, completedCount: 6 });

	pool.dispose();
	assert.equal(pool.activeWorkerCount, 0);
});

test('processorCount reporting, affinity masks, and GetLogicalProcessorInformation', () => {
	const mem = new SharedGuestMemory(16, 32);
	const pool = new Win32ThreadPool(mem, { processorCount: 4 });

	assert.equal(pool.processorCount, 4);
	assert.equal(defaultProcessorCount(6), 6);
	assert.equal(defaultProcessorCount(64), 32);
	assert.equal(defaultProcessorCount(0) >= 1, true);
	// In Node (without browser crossOriginIsolated=true), cross-origin helper returns false
	assert.equal(isCrossOriginSharedArrayBufferAvailable(), false);

	// Process & thread affinity masks
	assert.deepEqual(pool.getProcessAffinityMask(), {
		processAffinityMask: 0b1111,
		systemAffinityMask: 0b1111,
	});
	// Rejects out-of-range mask bits
	assert.equal(pool.setProcessAffinityMask(0b1_0000), false);
	assert.equal(pool.setProcessAffinityMask(0b0111), true);
	assert.deepEqual(pool.getProcessAffinityMask(), {
		processAffinityMask: 0b0111,
		systemAffinityMask: 0b1111,
	});

	const threadHandle = 0x0007_0004;
	// Setting thread affinity outside process mask fails with 0
	assert.equal(pool.setThreadAffinityMask(threadHandle, 0b1000), 0);
	// Setting valid affinity returns previous mask and pins processor number
	assert.equal(pool.setThreadAffinityMask(threadHandle, 0b0100), 0b0111);
	assert.equal(pool.getThreadAffinityMask(threadHandle), 0b0100);
	assert.equal(pool.getCurrentProcessorNumber(threadHandle), 2);

	// GetLogicalProcessorInformation structure & guest RAM serialization
	const info = pool.getLogicalProcessorInformation();
	const cores = info.filter((e) => e.relationship === RELATION_PROCESSOR_CORE);
	const caches = info.filter((e) => e.relationship === RELATION_CACHE);
	const numas = info.filter((e) => e.relationship === RELATION_NUMA_NODE);
	const pkgs = info.filter((e) => e.relationship === RELATION_PROCESSOR_PACKAGE);

	assert.equal(cores.length, 4);
	assert.equal(numas.length, 1);
	assert.equal(pkgs.length, 1);
	assert.equal(caches.length, 4 * 3 + 1); // L1D, L1I, L2 per core + shared L3

	// Probe required size first
	const probe = pool.writeLogicalProcessorInformation(0, 0);
	assert.equal(probe.ok, false);
	assert.equal(probe.requiredBytes, info.length * SYSTEM_LOGICAL_PROCESSOR_INFORMATION_SIZE);

	const bufAddr = mem.heapAlloc(probe.requiredBytes, true);
	const written = pool.writeLogicalProcessorInformation(bufAddr, probe.requiredBytes);
	assert.equal(written.ok, true);
	assert.equal(written.count, info.length);

	// Verify first entry (core 0) and second entry (L1D cache for core 0) in guest memory
	assert.equal(mem.readU32(bufAddr + 0x00), 0x1);
	assert.equal(mem.readU32(bufAddr + 0x04), RELATION_PROCESSOR_CORE);

	const l1dOffset = bufAddr + SYSTEM_LOGICAL_PROCESSOR_INFORMATION_SIZE;
	assert.equal(mem.readU32(l1dOffset + 0x00), 0x1);
	assert.equal(mem.readU32(l1dOffset + 0x04), RELATION_CACHE);
	assert.equal(mem.readU8(l1dOffset + 0x08), 1); // Level 1
	assert.equal(mem.readU16(l1dOffset + 0x0a), 64); // LineSize
	assert.equal(mem.readU32(l1dOffset + 0x0c), 32 * 1024); // Size
	assert.equal(mem.readU32(l1dOffset + 0x10), CACHE_DATA);

	const l1iOffset = l1dOffset + SYSTEM_LOGICAL_PROCESSOR_INFORMATION_SIZE;
	assert.equal(mem.readU32(l1iOffset + 0x10), CACHE_INSTRUCTION);

	const l2Offset = l1iOffset + SYSTEM_LOGICAL_PROCESSOR_INFORMATION_SIZE;
	assert.equal(mem.readU32(l2Offset + 0x10), CACHE_UNIFIED);

	pool.dispose();
});

test('Backwards compatibility with Win32ThreadManager and SyscallMailbox', async () => {
	const mem = new SharedGuestMemory(16, 32);
	const mgr = new Win32ThreadManager(mem);
	const ev = mgr.createEvent(true, false, 'CompatEvent');
	assert.equal(mgr.setEvent(ev), true);
	assert.equal(await mgr.waitForSingleObject(ev, 0), WAIT_OBJECT_0);

	const mailbox = new SyscallMailbox();
	mailbox.postSyscallRequest(7, 0x001f_e000, 1204);
	assert.equal(
		mailbox.servicePendingSyscall((req) => ({ eax: req.thunkId * 10, esp: req.esp })),
		true,
	);
	const res = mailbox.readCompletedResult();
	assert.equal(res?.ok, true);
	assert.equal(res?.eax, 70);
	mgr.disposeWorkers();
});

test('wakeCooperativeThreadsForHandle marks matching waiting thread as recentlySignaled', () => {
	const mem = new GuestMemory(16, 32);
	const mgr = new Win32ThreadManager(mem);
	const ev = mgr.createEvent(true, false, null);
	const th = mgr.createThread(0x0040_1000, 0, true);
	const thread = mgr.getThreadByHandle(th.handle);
	assert.ok(thread);
	thread.waitBlockedHandle = ev;
	thread.waitBlockedUntilMs = performance.now() + 10_000;
	thread.recentlySignaled = false;
	mgr.wakeCooperativeThreadsForHandle(ev);
	assert.equal(thread.waitBlockedUntilMs, 0);
	assert.equal(thread.waitBlockedHandle, undefined);
	assert.equal(thread.recentlySignaled, true);
	mgr.disposeWorkers();
});

test('X86HleKernel forwards optional cpuCount to win32 subsystem', async () => {
	const { NtKernel } = await import('../ntoskrnl.ts');
	const { X86HleKernel } = await import('./runner.ts');
	const memFs = {
		readFile: async () => '',
		writeFile: async () => {},
		readFileBytes: async () => new Uint8Array(0),
		writeFileBytes: async () => {},
		readdir: async () => [],
		mkdir: async () => {},
		rm: async () => {},
		exists: async () => false,
		stat: async () => { throw new Error('ENOENT'); },
		rename: async () => {},
	};
	const nt = new NtKernel(memFs);
	await nt.init();
	const kernel = new X86HleKernel({ kernel: nt, cpuCount: 4, memoryMb: 16, maxMemoryMb: 32 });
	assert.equal(kernel.win32.cpuCount, 4);
	kernel.threads.disposeWorkers();
});

test('wakeCooperativeThreads marks wait-blocked CV threads as recentlySignaled', () => {
	const mem = new GuestMemory(16, 32);
	const mgr = new Win32ThreadManager(mem);
	const ev = mgr.createEvent(true, false, null);
	const thCv = mgr.createThread(0x0040_1000, 0, true);
	const thEv = mgr.createThread(0x0040_2000, 0, true);
	const thIdle = mgr.createThread(0x0040_3000, 0, true);
	const cvThread = mgr.getThreadByHandle(thCv.handle);
	const evThread = mgr.getThreadByHandle(thEv.handle);
	const idleThread = mgr.getThreadByHandle(thIdle.handle);
	assert.ok(cvThread && evThread && idleThread);

	cvThread.waitBlockedUntilMs = performance.now() + 10_000;
	cvThread.waitBlockedHandle = undefined;
	cvThread.recentlySignaled = false;

	evThread.waitBlockedUntilMs = performance.now() + 10_000;
	evThread.waitBlockedHandle = ev;
	evThread.recentlySignaled = false;

	idleThread.waitBlockedUntilMs = 0;
	idleThread.recentlySignaled = false;

	mgr.wakeCooperativeThreads();

	assert.equal(cvThread.waitBlockedUntilMs, 0);
	assert.equal(cvThread.recentlySignaled, true);
	assert.equal(evThread.waitBlockedUntilMs, 0);
	assert.equal(evThread.recentlySignaled, false);
	assert.equal(idleThread.recentlySignaled, false);
	mgr.disposeWorkers();
});

test('win32 tracks active WGL context owner thread for cooperative priority scheduling', async () => {
	const { NtKernel } = await import('../ntoskrnl.ts');
	const { X86HleKernel } = await import('./runner.ts');
	const memFs = {
		readFile: async () => '',
		writeFile: async () => {},
		readFileBytes: async () => new Uint8Array(0),
		writeFileBytes: async () => {},
		readdir: async () => [],
		mkdir: async () => {},
		rm: async () => {},
		exists: async () => false,
		stat: async () => { throw new Error('ENOENT'); },
		rename: async () => {},
	};
	const nt = new NtKernel(memFs);
	await nt.init();
	const kernel = new X86HleKernel({ kernel: nt, cpuCount: 4, memoryMb: 16, maxMemoryMb: 32 });
	const tid = kernel.threads.getCurrentTid();
	assert.equal(kernel.win32.hasActiveWglContext(tid), false);

	const makeCurrentThunk = kernel.win32.imports.register('opengl32.dll', 'wglMakeCurrent').thunkAddr;
	const deleteCtxThunk = kernel.win32.imports.register('opengl32.dll', 'wglDeleteContext').thunkAddr;
	const pushArgs = (args) => {
		for (let i = args.length - 1; i >= 0; i--) {
			kernel.cpu.esp = (kernel.cpu.esp - 4) >>> 0;
			kernel.mem.writeU32(kernel.cpu.esp, args[i] >>> 0);
		}
		kernel.cpu.esp = (kernel.cpu.esp - 4) >>> 0;
		kernel.mem.writeU32(kernel.cpu.esp, 0x0040_9999);
	};

	pushArgs([0x0001_0070, 0x5000_0002]);
	assert.equal(kernel.win32.tryDispatchSync(kernel.cpu, makeCurrentThunk), true);
	assert.equal(kernel.win32.hasActiveWglContext(tid), true);

	pushArgs([0x5000_0002]);
	assert.equal(kernel.win32.tryDispatchSync(kernel.cpu, deleteCtxThunk), true);
	assert.equal(kernel.win32.hasActiveWglContext(tid), false);

	pushArgs([0x0001_0070, 0x5000_0003]);
	assert.equal(kernel.win32.tryDispatchSync(kernel.cpu, makeCurrentThunk), true);
	assert.equal(kernel.win32.hasActiveWglContext(tid), true);

	pushArgs([0, 0]);
	assert.equal(kernel.win32.tryDispatchSync(kernel.cpu, makeCurrentThunk), true);
	assert.equal(kernel.win32.hasActiveWglContext(tid), false);

	kernel.threads.disposeWorkers();
});

test('runThreadCooperative clears expired finite waitBlocked metadata on resume', async () => {
	const mem = new GuestMemory(16, 32);
	const mgr = new Win32ThreadManager(mem);
	let seenUntil = -1;
	let seenHandle = -1;
	let seenHandles = -1;
	mgr.setCooperativeRunner(async (thread) => {
		seenUntil = thread.waitBlockedUntilMs;
		seenHandle = thread.waitBlockedHandle;
		seenHandles = thread.waitBlockedHandles;
		return 259; // STILL_ACTIVE
	});
	const th = mgr.createThread(0x0040_1000, 0, true);
	const thread = mgr.getThreadByHandle(th.handle);
	assert.ok(thread);
	const pastMs = performance.now() - 31;
	thread.waitBlockedUntilMs = pastMs;
	thread.waitBlockedHandles = [0x70e54, 0x70e3c];
	assert.equal(mgr.isCooperativeWaitExpired(thread, performance.now()), true);

	await mgr.runThreadCooperative(thread);
	assert.equal(seenUntil, 0);
	assert.equal(seenHandle, undefined);
	assert.equal(seenHandles, undefined);
	assert.equal(thread.waitBlockedUntilMs, 0);
	assert.equal(thread.waitBlockedHandles, undefined);
	assert.equal(mgr.isCooperativeWaitExpired(thread, performance.now()), false);
	mgr.disposeWorkers();
});

test('pumpRunnableCooperativeThreads prioritizes expired waits and round-robins priority threads', async () => {
	const { NtKernel } = await import('../ntoskrnl.ts');
	const { X86HleKernel } = await import('./runner.ts');
	const memFs = {
		readFile: async () => '',
		writeFile: async () => {},
		readFileBytes: async () => new Uint8Array(0),
		writeFileBytes: async () => {},
		readdir: async () => [],
		mkdir: async () => {},
		rm: async () => {},
		exists: async () => false,
		stat: async () => { throw new Error('ENOENT'); },
		rename: async () => {},
	};
	const nt = new NtKernel(memFs);
	await nt.init();
	const kernel = new X86HleKernel({ kernel: nt, cpuCount: 4, memoryMb: 16, maxMemoryMb: 32 });

	const runOrder = [];
	kernel.threads.setCooperativeRunner(async (thread) => {
		runOrder.push(thread.tid);
		return 259; // STILL_ACTIVE
	});

	const nowMs = performance.now();
	const signaledTids = [];
	for (let i = 0; i < 6; i++) {
		const th = kernel.threads.createThread(0x0040_1000 + i * 0x100, 0, true);
		const t = kernel.threads.getThreadByHandle(th.handle);
		t.recentlySignaled = true;
		signaledTids.push(t.tid);
	}
	const expTh = kernel.threads.createThread(0x0040_2000, 0, true);
	const expThread = kernel.threads.getThreadByHandle(expTh.handle);
	expThread.waitBlockedUntilMs = nowMs - 31;
	expThread.waitBlockedHandles = [0x70e54, 0x70e3c];

	await kernel.pumpRunnableCooperativeThreads(true, true);
	// Expired waiter runs FIRST even with 6 recentlySignaled threads ahead of it.
	assert.equal(runOrder[0], expThread.tid);
	// With mainBusy=true, priority threads are capped at 4 per frame instead of running all 6.
	const ranSignaled = runOrder.slice(1);
	assert.equal(ranSignaled.length, 4);
	assert.deepEqual(ranSignaled, signaledTids.slice(0, 4));
	// Next frame rotates to the remaining 2 priority threads (no starvation).
	runOrder.length = 0;
	for (const tid of signaledTids) {
		const t = kernel.threads.getThreadByTid(tid);
		if (t) t.recentlySignaled = true;
	}
	await kernel.pumpRunnableCooperativeThreads(true, true);
	assert.deepEqual(runOrder.slice(0, 2), signaledTids.slice(4, 6));

	kernel.threads.disposeWorkers();
});
