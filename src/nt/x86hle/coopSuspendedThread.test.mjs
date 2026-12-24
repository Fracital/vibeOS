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
const { X86HleKernel } = await import('./runner.ts');
const { saveX86HleSnapshotBytes, decodeHleSnapshot, encodeHleSnapshot, restoreX86HleSnapshot } =
	await import('./hleSnapshot.ts');

const STILL_ACTIVE = 259;
const STATUS_UNSUCCESSFUL = 0xc000_0001;

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });

	function ensureParents(p) {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	}

	return {
		async readFile(path) {
			const b = files.get(path);
			if (!b) throw enoent(path);
			return dec.decode(b);
		},
		async writeFile(path, data) {
			ensureParents(path);
			files.set(path, enc.encode(data));
		},
		async readFileBytes(path) {
			const b = files.get(path);
			if (!b) throw enoent(path);
			return new Uint8Array(b);
		},
		async writeFileBytes(path, data) {
			ensureParents(path);
			files.set(path, new Uint8Array(data));
		},
		async readdir(path) {
			if (!dirs.has(path)) throw enoent(path);
			return [];
		},
		async mkdir(path, opts) {
			if (opts?.recursive) ensureParents(path);
			dirs.add(path);
		},
		async rm(path) {
			files.delete(path);
			dirs.delete(path);
		},
		async unlink(path) {
			files.delete(path);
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
	};
}

// Build a minimal valid PE32 image with a single .text section containing the given x86-32 machine code.
function buildMinimalPe32(codeBytes) {
	const imageBase = 0x0040_0000;
	const fileAlignment = 0x200;
	const sectionAlignment = 0x1000;
	const rawSize = Math.max(fileAlignment, Math.ceil(codeBytes.length / fileAlignment) * fileAlignment);
	const buf = new Uint8Array(0x200 + rawSize);
	const dv = new DataView(buf.buffer);

	// DOS header
	buf[0] = 0x4d; // 'M'
	buf[1] = 0x5a; // 'Z'
	dv.setUint32(0x3c, 0x80, true);

	// PE signature
	buf[0x80] = 0x50;
	buf[0x81] = 0x45;
	buf[0x82] = 0x00;
	buf[0x83] = 0x00;

	// COFF header (20 bytes at 0x84)
	dv.setUint16(0x84, 0x014c, true); // IMAGE_FILE_MACHINE_I386
	dv.setUint16(0x86, 1, true); // NumberOfSections
	dv.setUint16(0x94, 0xe0, true); // SizeOfOptionalHeader
	dv.setUint16(0x96, 0x0102, true); // Characteristics: EXECUTABLE_IMAGE | 32BIT_MACHINE

	// Optional header (0x98..0x178)
	dv.setUint16(0x98, 0x010b, true); // PE32 magic
	dv.setUint32(0xa8, 0x1000, true); // AddressOfEntryPoint
	dv.setUint32(0xac, 0x1000, true); // BaseOfCode
	dv.setUint32(0xb4, imageBase, true); // ImageBase
	dv.setUint32(0xb8, sectionAlignment, true);
	dv.setUint32(0xbc, fileAlignment, true);
	dv.setUint16(0xc0, 6, true); // MajorOperatingSystemVersion
	dv.setUint16(0xc8, 6, true); // MajorSubsystemVersion
	dv.setUint32(0xd0, 0x2000, true); // SizeOfImage
	dv.setUint32(0xd4, 0x200, true); // SizeOfHeaders
	dv.setUint16(0xdc, 2, true); // Subsystem: WINDOWS_GUI
	dv.setUint32(0xe0, 0x0010_0000, true); // SizeOfStackReserve
	dv.setUint32(0xe4, 0x0001_0000, true); // SizeOfStackCommit
	dv.setUint32(0xe8, 0x0010_0000, true); // SizeOfHeapReserve
	dv.setUint32(0xec, 0x0001_0000, true); // SizeOfHeapCommit
	dv.setUint32(0xf4, 16, true); // NumberOfRvaAndSizes

	// Section header (.text at 0x178)
	const secName = '.text\0\0\0';
	for (let i = 0; i < 8; i++) buf[0x178 + i] = secName.charCodeAt(i);
	dv.setUint32(0x180, Math.max(codeBytes.length, 0x100), true); // VirtualSize
	dv.setUint32(0x184, 0x1000, true); // VirtualAddress
	dv.setUint32(0x188, rawSize, true); // SizeOfRawData
	dv.setUint32(0x18c, 0x200, true); // PointerToRawData
	dv.setUint32(0x19c, 0x6000_0020, true); // CODE | EXECUTE | READ

	buf.set(codeBytes, 0x200);
	return buf;
}

// Assemble a tiny x86-32 ThreadProc (stdcall, 1 arg):
//   mov dword ptr [beforeAddr], beforeVal
//   mov eax, waitMessageThunk
//   call eax
//   mov dword ptr [afterAddr], afterVal
//   mov eax, exitCode
//   ret 4
function emitWaitThenWriteThreadProc(mem, addr, waitMessageThunk, beforeAddr, beforeVal, afterAddr, afterVal, exitCode) {
	const bytes = [];
	const pushU32 = (v) => {
		bytes.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
	};
	// mov dword ptr [beforeAddr], beforeVal (C7 05 imm32 imm32)
	bytes.push(0xc7, 0x05);
	pushU32(beforeAddr >>> 0);
	pushU32(beforeVal >>> 0);
	// mov eax, waitMessageThunk (B8 imm32)
	bytes.push(0xb8);
	pushU32(waitMessageThunk >>> 0);
	// call eax (FF D0)
	bytes.push(0xff, 0xd0);
	// mov dword ptr [afterAddr], afterVal (C7 05 imm32 imm32)
	bytes.push(0xc7, 0x05);
	pushU32(afterAddr >>> 0);
	pushU32(afterVal >>> 0);
	// mov eax, exitCode (B8 imm32)
	bytes.push(0xb8);
	pushU32(exitCode >>> 0);
	// ret 4 (C2 04 00)
	bytes.push(0xc2, 0x04, 0x00);

	for (let i = 0; i < bytes.length; i++) {
		mem.writeU8(addr + i, bytes[i]);
	}
	return addr >>> 0;
}

// Assemble main thread loop:
//   mov eax, waitMessageThunk
//   call eax
//   jmp $-7 (infinite WaitMessage loop)
function emitMainWaitLoopCode(waitMessageThunk) {
	const bytes = [];
	bytes.push(
		0xb8,
		waitMessageThunk & 0xff,
		(waitMessageThunk >>> 8) & 0xff,
		(waitMessageThunk >>> 16) & 0xff,
		(waitMessageThunk >>> 24) & 0xff,
	);
	bytes.push(0xff, 0xd0); // call eax
	bytes.push(0xeb, 0xf7); // jmp -9 (back to mov eax, waitMessageThunk)
	return new Uint8Array(bytes);
}

async function createKernelWithMainWaitLoop(callbacks = {}) {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\test.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
		callbacks,
	});
	const waitMsgThunk = kernel.imports.register('user32.dll', 'WaitMessage').thunkAddr >>> 0;
	const pe = buildMinimalPe32(emitMainWaitLoopCode(waitMsgThunk));
	kernel.loadPe(pe);
	kernel.win32.interactiveMode = true;
	return { kernel, waitMsgThunk };
}

test('Part 1: two cooperative threads parking on waitingForMessage both keep their contexts and later run to completion', async () => {
	const { kernel, waitMsgThunk } = await createKernelWithMainWaitLoop();
	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	const dataArea = kernel.mem.heapAlloc(0x100, true);

	const beforeA = dataArea + 0x00;
	const afterA = dataArea + 0x04;
	const beforeB = dataArea + 0x08;
	const afterB = dataArea + 0x0c;

	const procA = emitWaitThenWriteThreadProc(
		kernel.mem,
		codeArea + 0x00,
		waitMsgThunk,
		beforeA,
		0xaaaa_0001,
		afterA,
		0xaaaa_0002,
		0x1111,
	);
	const procB = emitWaitThenWriteThreadProc(
		kernel.mem,
		codeArea + 0x80,
		waitMsgThunk,
		beforeB,
		0xbbbb_0001,
		afterB,
		0xbbbb_0002,
		0x2222,
	);

	const tA = kernel.threads.createThread(procA, 0, 0, false);
	const tB = kernel.threads.createThread(procB, 0, 0, false);

	// Run frame 1: both threads execute up to WaitMessage and park on waitingForMessage.
	await kernel.runFrame(50_000, 50);

	assert.equal(kernel.mem.readU32(beforeA), 0xaaaa_0001, 'thread A ran before parking');
	assert.equal(kernel.mem.readU32(beforeB), 0xbbbb_0001, 'thread B ran before parking');
	assert.equal(kernel.mem.readU32(afterA), 0, 'thread A is still parked in WaitMessage');
	assert.equal(kernel.mem.readU32(afterB), 0, 'thread B is still parked in WaitMessage');

	const parked = kernel.exportSuspendedGuiThreads();
	assert.equal(parked.length, 2, 'both parked threads must survive in per-TID suspension map');
	assert.deepEqual(
		parked.map((e) => e.tid).sort((a, b) => a - b),
		[tA.tid, tB.tid].sort((a, b) => a - b),
	);
	assert.equal(kernel.win32.hasSuspendedGuiThread, true);

	const threadObjA = kernel.threads.getThreadByTid(tA.tid);
	const threadObjB = kernel.threads.getThreadByTid(tB.tid);
	assert.ok(threadObjA?.savedContext, 'thread A must keep a restorable savedContext while parked');
	assert.ok(threadObjB?.savedContext, 'thread B must keep a restorable savedContext while parked');
	assert.equal(threadObjA?.contextInitialized, true);
	assert.equal(threadObjB?.contextInitialized, true);

	// Post a message so WaitMessage returns 1 on the next frame, waking both threads.
	kernel.win32.postMessage({ hwnd: 0, message: 0x0400, wParam: 1, lParam: 0, time: 0, ptX: 0, ptY: 0 });
	await kernel.runFrame(50_000, 50);

	assert.equal(kernel.mem.readU32(afterA), 0xaaaa_0002, 'thread A resumed and executed after WaitMessage');
	assert.equal(kernel.mem.readU32(afterB), 0xbbbb_0002, 'thread B resumed and executed after WaitMessage');
	assert.equal(kernel.threads.getExitCodeThread(tA.handle).exitCode, 0x1111);
	assert.equal(kernel.threads.getExitCodeThread(tB.handle).exitCode, 0x2222);
	assert.equal(kernel.exportSuspendedGuiThreads().length, 0);
	assert.equal(kernel.win32.hasSuspendedGuiThread, false);
	kernel.dispose();
});

test('Part 2: contextInitialized without savedContext does not deadlock at STILL_ACTIVE forever', async () => {
	const stderrLines = [];
	const { kernel } = await createKernelWithMainWaitLoop({
		onStderr: (text) => stderrLines.push(text),
	});
	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	// Simple ret 4 stub (should not be executed when savedContext was lost after init)
	kernel.mem.writeU8(codeArea, 0xc2);
	kernel.mem.writeU8(codeArea + 1, 0x04);
	kernel.mem.writeU8(codeArea + 2, 0x00);

	const created = kernel.threads.createThread(codeArea, 0, 0, false);
	const thread = kernel.threads.getThreadByTid(created.tid);
	assert.ok(thread);

	// Simulate the corrupted state: initialized, not terminated, no savedContext, not in suspended map.
	thread.contextInitialized = true;
	thread.savedContext = undefined;

	const exitCode = await kernel.threads.runThreadCooperative(thread);
	assert.notEqual(exitCode, STILL_ACTIVE, 'lost-context fallback must not silently return STILL_ACTIVE');
	assert.equal(exitCode, STATUS_UNSUCCESSFUL);
	assert.equal(thread.terminated, true, 'thread must be marked terminated so waiters unblock');
	assert.equal(kernel.threads.getExitCodeThread(created.handle).exitCode, STATUS_UNSUCCESSFUL);
	assert.ok(
		stderrLines.some((l) => l.includes('lost savedContext')),
		'lost-context fallback must emit a visible diagnostic',
	);
	kernel.dispose();
});

test('Part 3: suspended thread is pumped while the main thread enters waitingForMessage in the same frame', async () => {
	const { kernel, waitMsgThunk } = await createKernelWithMainWaitLoop();
	const postMsgThunk = kernel.imports.register('user32.dll', 'PostMessageW').thunkAddr >>> 0;
	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	const dataArea = kernel.mem.heapAlloc(0x100, true);
	const beforeAddr = dataArea + 0x00;
	const afterAddr = dataArea + 0x04;
	const mainPostedAddr = dataArea + 0x08;

	// Parked worker thread: writes beforeAddr, blocks on WaitMessage, then writes afterAddr and exits 0x3333.
	const workerProc = emitWaitThenWriteThreadProc(
		kernel.mem,
		codeArea + 0x00,
		waitMsgThunk,
		beforeAddr,
		0x5555_0001,
		afterAddr,
		0x5555_0002,
		0x3333,
	);
	const worker = kernel.threads.createThread(workerProc, 0, 0, false);

	// Frame 1: worker runs and parks in suspendedGuiThreads; main thread enters WaitMessage (waitingForMessage=true).
	await kernel.runFrame(50_000, 50);
	assert.equal(kernel.mem.readU32(beforeAddr), 0x5555_0001);
	assert.equal(kernel.mem.readU32(afterAddr), 0);
	assert.equal(kernel.win32.waitingForMessage, true);
	assert.equal(kernel.exportSuspendedGuiThreads().length, 1);

	// Idle check: when both main and parked thread are waiting for messages, getNextIdleDelayMs must not spin (-1).
	assert.equal(kernel.getNextIdleDelayMs(), Number.POSITIVE_INFINITY);

	// Now point main thread at code that calls PostMessageW(0, 0x0401, 0, 0), marks mainPostedAddr,
	// and then calls WaitMessage (entering waitingForMessage=true at the end of main's slice).
	// Wait: PostMessageW puts a message in the queue so main's WaitMessage returns 1 once,
	// so main calls WaitMessage only if queue is empty; instead, simulate main posting a message
	// and then entering waitingForMessage via a second main-thread slice:
	const mainCode = codeArea + 0x100;
	const mb = [];
	const pushU32 = (v) => mb.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
	// PostMessageW(0, 0x0401, 0, 0): stdcall pushes right-to-left
	mb.push(0x6a, 0x00); // push 0 (lParam)
	mb.push(0x6a, 0x00); // push 0 (wParam)
	mb.push(0x68); pushU32(0x0401); // push 0x0401 (msg)
	mb.push(0x6a, 0x00); // push 0 (hwnd)
	mb.push(0xb8); pushU32(postMsgThunk); // mov eax, PostMessageW
	mb.push(0xff, 0xd0); // call eax
	mb.push(0xc7, 0x05); pushU32(mainPostedAddr); pushU32(1); // mov [mainPostedAddr], 1
	// Now call GetMessageW? No, WaitMessage checks queue length === 0; so test the post-main-wait pump
	// by having main enter waitingForMessage via a modal dialog guard as well.
	// Jump to self (halt main via waitingForMessage triggered by WaitMessage after queue is consumed).
	mb.push(0xb8); pushU32(waitMsgThunk);
	mb.push(0xff, 0xd0);
	mb.push(0xeb, 0xf7);
	for (let i = 0; i < mb.length; i++) kernel.mem.writeU8(mainCode + i, mb[i]);

	// Also verify directly: even when win32.waitingForMessage is already true (e.g. active modal dialog),
	// pumpSuspendedGuiThread still runs the parked thread and preserves waitingForMessage=true.
	kernel.win32.postMessage({ hwnd: 0, message: 0x0401, wParam: 0, lParam: 0, time: 0, ptX: 0, ptY: 0 });
	kernel.win32.waitingForMessage = true;
	await kernel.pumpSuspendedGuiThread(50_000, performance.now() + 50);

	assert.equal(kernel.win32.waitingForMessage, true, 'main thread waitingForMessage state must be preserved');
	assert.equal(kernel.mem.readU32(afterAddr), 0x5555_0002, 'parked thread must run while waitingForMessage is true');
	assert.equal(kernel.threads.getExitCodeThread(worker.handle).exitCode, 0x3333);
	assert.equal(kernel.exportSuspendedGuiThreads().length, 0);
	kernel.dispose();
});

test('Part 4: snapshot round-trip preserves multiple parked suspendedGuiThreads and resumes them cleanly', async () => {
	const { kernel, waitMsgThunk } = await createKernelWithMainWaitLoop();
	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	const dataArea = kernel.mem.heapAlloc(0x100, true);

	const beforeA = dataArea + 0x00;
	const afterA = dataArea + 0x04;
	const beforeB = dataArea + 0x08;
	const afterB = dataArea + 0x0c;

	const procA = emitWaitThenWriteThreadProc(
		kernel.mem,
		codeArea + 0x00,
		waitMsgThunk,
		beforeA,
		0x1010_0001,
		afterA,
		0x1010_0002,
		0x4444,
	);
	const procB = emitWaitThenWriteThreadProc(
		kernel.mem,
		codeArea + 0x80,
		waitMsgThunk,
		beforeB,
		0x2020_0001,
		afterB,
		0x2020_0002,
		0x5555,
	);

	const tA = kernel.threads.createThread(procA, 0, 0, false);
	const tB = kernel.threads.createThread(procB, 0, 0, false);

	await kernel.runFrame(50_000, 50);
	assert.equal(kernel.exportSuspendedGuiThreads().length, 2);

	const snapBytes = saveX86HleSnapshotBytes(kernel, { appId: 'coop-test', codec: 'none' });
	const decoded = decodeHleSnapshot(snapBytes);
	assert.equal(decoded.header.threads.suspendedGuiThreads?.length, 2);
	for (const entry of decoded.header.threads.threads) {
		if (entry.tid === tA.tid || entry.tid === tB.tid) {
			assert.equal(entry.contextInitialized, true);
			assert.ok(entry.savedContext, 'thread snapshot entry must include savedContext');
		}
	}

	// Restore into a fresh kernel instance.
	const nt2 = new NtKernel(createMemoryFs());
	await nt2.init();
	const restored = new X86HleKernel({
		kernel: nt2,
		commandLine: 'C:\\Apps\\Test\\test.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});
	restoreX86HleSnapshot(restored, decoded);
	restored.win32.interactiveMode = true;

	assert.equal(restored.exportSuspendedGuiThreads().length, 2);
	assert.equal(restored.win32.hasSuspendedGuiThread, true);
	assert.equal(restored.mem.readU32(afterA), 0);
	assert.equal(restored.mem.readU32(afterB), 0);

	// Wake both restored parked threads by posting a message and running a frame.
	restored.win32.postMessage({ hwnd: 0, message: 0x0402, wParam: 0, lParam: 0, time: 0, ptX: 0, ptY: 0 });
	await restored.runFrame(50_000, 50);

	assert.equal(restored.mem.readU32(afterA), 0x1010_0002, 'restored thread A must resume from parked EIP');
	assert.equal(restored.mem.readU32(afterB), 0x2020_0002, 'restored thread B must resume from parked EIP');
	assert.equal(restored.threads.getExitCodeThread(tA.handle).exitCode, 0x4444);
	assert.equal(restored.threads.getExitCodeThread(tB.handle).exitCode, 0x5555);
	assert.equal(restored.exportSuspendedGuiThreads().length, 0);
	assert.equal(restored.win32.hasSuspendedGuiThread, false);

	// Backward compatibility: strip suspendedGuiThreads and contextInitialized to simulate an older v1 snapshot.
	const legacyHeader = structuredClone(decoded.header);
	delete legacyHeader.threads.suspendedGuiThreads;
	for (const th of legacyHeader.threads.threads) {
		delete th.contextInitialized;
	}
	const legacyBytes = encodeHleSnapshot({
		header: legacyHeader,
		pageBlob: decoded.pageBlob,
		bitmapBlob: decoded.bitmapBlob,
	});
	const legacyDecoded = decodeHleSnapshot(legacyBytes);
	const nt3 = new NtKernel(createMemoryFs());
	await nt3.init();
	const legacyRestored = new X86HleKernel({
		kernel: nt3,
		commandLine: 'C:\\Apps\\Test\\test.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});
	restoreX86HleSnapshot(legacyRestored, legacyDecoded);
	assert.equal(legacyRestored.threads.getThreadByTid(tA.tid)?.contextInitialized, true);
	assert.ok(legacyRestored.threads.getThreadByTid(tA.tid)?.savedContext);

	kernel.dispose();
	restored.dispose();
	legacyRestored.dispose();
});

test('Stall reproduction: two threads park on waitingForMessage then main INFINITE WaitForSingleObject completes promptly', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\stall-repro.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});

	const waitMsgThunk = kernel.imports.register('user32.dll', 'WaitMessage').thunkAddr >>> 0;
	const waitSingleThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObject').thunkAddr >>> 0;
	const setEventThunk = kernel.imports.register('kernel32.dll', 'SetEvent').thunkAddr >>> 0;

	const hEvent = kernel.threads.createEvent(true, false, null);
	const dataArea = kernel.mem.heapAlloc(0x100, true);
	const before1 = dataArea + 0x00;
	const after1 = dataArea + 0x04;
	const before2 = dataArea + 0x08;
	const after2 = dataArea + 0x0c;
	const mainDone = dataArea + 0x10;
	const mainWaitRet = dataArea + 0x14;

	// Main thread: WaitForSingleObject(hEvent, INFINITE); [mainWaitRet] = eax; [mainDone] = 0x99990001; hlt
	const mainBytes = [];
	const pushU32 = (arr, v) =>
		arr.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
	mainBytes.push(0x68); pushU32(mainBytes, 0xffff_ffff); // push INFINITE
	mainBytes.push(0x68); pushU32(mainBytes, hEvent >>> 0); // push hEvent
	mainBytes.push(0xb8); pushU32(mainBytes, waitSingleThunk); // mov eax, WaitForSingleObject
	mainBytes.push(0xff, 0xd0); // call eax
	mainBytes.push(0xa3); pushU32(mainBytes, mainWaitRet); // mov [mainWaitRet], eax
	mainBytes.push(0xc7, 0x05); pushU32(mainBytes, mainDone); pushU32(mainBytes, 0x9999_0001);
	mainBytes.push(0xf4); // hlt

	kernel.loadPe(buildMinimalPe32(new Uint8Array(mainBytes)));
	kernel.win32.interactiveMode = true;

	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);

	// Thread 1: [before1] = 0x11110001; WaitMessage(); SetEvent(hEvent); [after1] = 0x11110002; eax = 0x1001; ret 4
	const t1Bytes = [];
	t1Bytes.push(0xc7, 0x05); pushU32(t1Bytes, before1); pushU32(t1Bytes, 0x1111_0001);
	t1Bytes.push(0xb8); pushU32(t1Bytes, waitMsgThunk);
	t1Bytes.push(0xff, 0xd0);
	t1Bytes.push(0x68); pushU32(t1Bytes, hEvent >>> 0); // push hEvent
	t1Bytes.push(0xb8); pushU32(t1Bytes, setEventThunk);
	t1Bytes.push(0xff, 0xd0);
	t1Bytes.push(0xc7, 0x05); pushU32(t1Bytes, after1); pushU32(t1Bytes, 0x1111_0002);
	t1Bytes.push(0xb8); pushU32(t1Bytes, 0x1001);
	t1Bytes.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < t1Bytes.length; i++) kernel.mem.writeU8(codeArea + i, t1Bytes[i]);

	// Thread 2: [before2] = 0x22220001; WaitMessage(); [after2] = 0x22220002; eax = 0x2002; ret 4
	const proc2 = emitWaitThenWriteThreadProc(
		kernel.mem,
		codeArea + 0x80,
		waitMsgThunk,
		before2,
		0x2222_0001,
		after2,
		0x2222_0002,
		0x2002,
	);

	const t1 = kernel.threads.createThread(codeArea, 0, 0, false);
	const t2 = kernel.threads.createThread(proc2, 0, 0, false);

	// Frame 1: both worker threads yield on waitingForMessage, then main enters INFINITE WaitForSingleObject.
	await kernel.runFrame(50_000, 50);

	const liveCoopAfterYield = kernel.threads
		.listThreads()
		.filter((t) => t.tid !== kernel.threads.mainTid && !t.terminated);
	assert.equal(liveCoopAfterYield.length, 2, 'both cooperative threads must remain live after parking');
	assert.equal(kernel.exportSuspendedGuiThreads().length, 2, 'both threads must remain in per-TID suspension map');
	assert.equal(kernel.mem.readU32(before1), 0x1111_0001);
	assert.equal(kernel.mem.readU32(before2), 0x2222_0001);
	assert.equal(kernel.mem.readU32(mainDone), 0, 'main thread is blocked in WaitForSingleObject(INFINITE)');
	assert.equal(kernel.win32.waitingForMessage, true);

	// Wake the parked threads with a message; Thread 1 must resume, call SetEvent(hEvent), and unblock main.
	kernel.win32.postMessage({ hwnd: 0, message: 0x0403, wParam: 0, lParam: 0, time: 0, ptX: 0, ptY: 0 });
	let waitReturnedAtInsns = -1;
	for (let f = 0; f < 5 && kernel.mem.readU32(mainDone) === 0; f++) {
		await kernel.runFrame(50_000, 50);
		if (kernel.mem.readU32(mainDone) === 0x9999_0001) {
			waitReturnedAtInsns = kernel.cpu.instructionCount;
		}
	}

	assert.equal(kernel.mem.readU32(after1), 0x1111_0002, 'first parked thread must execute instructions after yield');
	assert.equal(kernel.mem.readU32(after2), 0x2222_0002, 'second parked thread must execute instructions after yield');
	assert.equal(kernel.mem.readU32(mainWaitRet), 0, 'WaitForSingleObject(INFINITE) must return WAIT_OBJECT_0');
	assert.equal(kernel.mem.readU32(mainDone), 0x9999_0001, 'main thread must resume past INFINITE wait');
	assert.ok(waitReturnedAtInsns > 0, `waitReturnedAtInsns=${waitReturnedAtInsns}`);
	assert.equal(kernel.threads.getExitCodeThread(t1.handle).exitCode, 0x1001);
	assert.equal(kernel.threads.getExitCodeThread(t2.handle).exitCode, 0x2002);
	console.log(
		`[stall-repro] liveCoopAfterYield=${liveCoopAfterYield.length} waitReturnedAtInsns=${waitReturnedAtInsns} t1AfterYield=0x${kernel.mem.readU32(after1).toString(16)}`,
	);
	kernel.dispose();
});

test('Commit F INFINITE WaitForSingleObjectEx: main parks without spinning while wait-blocked worker wakes, signals event, and unblocks main', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\infinite-wait-wake.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});

	const waitSingleExThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObjectEx').thunkAddr >>> 0;
	const sleepThunk = kernel.imports.register('kernel32.dll', 'Sleep').thunkAddr >>> 0;
	const setEventThunk = kernel.imports.register('kernel32.dll', 'SetEvent').thunkAddr >>> 0;

	const hEvent = kernel.threads.createEvent(true, false, null);
	const dataArea = kernel.mem.heapAlloc(0x100, true);
	const mainWaitRet = dataArea + 0x00;
	const mainDone = dataArea + 0x04;
	const workerDone = dataArea + 0x08;

	const pushU32 = (arr, v) =>
		arr.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);

	// Main thread: WaitForSingleObjectEx(hEvent, INFINITE, FALSE); [mainWaitRet]=eax; [mainDone]=0x77770001; hlt
	const mainBytes = [];
	mainBytes.push(0x6a, 0x00); // push FALSE (bAlertable)
	mainBytes.push(0x68); pushU32(mainBytes, 0xffff_ffff); // push INFINITE
	mainBytes.push(0x68); pushU32(mainBytes, hEvent >>> 0); // push hEvent
	mainBytes.push(0xb8); pushU32(mainBytes, waitSingleExThunk); // mov eax, WaitForSingleObjectEx
	mainBytes.push(0xff, 0xd0); // call eax
	mainBytes.push(0xa3); pushU32(mainBytes, mainWaitRet); // mov [mainWaitRet], eax
	mainBytes.push(0xc7, 0x05); pushU32(mainBytes, mainDone); pushU32(mainBytes, 0x7777_0001);
	mainBytes.push(0xf4); // hlt

	kernel.loadPe(buildMinimalPe32(new Uint8Array(mainBytes)));
	kernel.win32.interactiveMode = true;

	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	// Worker thread: Sleep(25); SetEvent(hEvent); [workerDone]=0x88880001; eax=0x42; ret 4
	const wBytes = [];
	wBytes.push(0x6a, 25); // push 25
	wBytes.push(0xb8); pushU32(wBytes, sleepThunk);
	wBytes.push(0xff, 0xd0); // call Sleep(25)
	wBytes.push(0x68); pushU32(wBytes, hEvent >>> 0);
	wBytes.push(0xb8); pushU32(wBytes, setEventThunk);
	wBytes.push(0xff, 0xd0); // call SetEvent(hEvent)
	wBytes.push(0xc7, 0x05); pushU32(wBytes, workerDone); pushU32(wBytes, 0x8888_0001);
	wBytes.push(0xb8); pushU32(wBytes, 0x42);
	wBytes.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < wBytes.length; i++) kernel.mem.writeU8(codeArea + i, wBytes[i]);

	const worker = kernel.threads.createThread(codeArea, 0, 0, false);

	// Frame 1: worker enters Sleep(25) (wait-blocked), main enters WaitForSingleObjectEx(INFINITE) and parks.
	await kernel.runFrame(50_000, 50);
	const insnsAfterPark = kernel.cpu.instructionCount;
	assert.equal(kernel.mem.readU32(mainDone), 0, 'main thread must be parked in WaitForSingleObjectEx');
	assert.equal(kernel.win32.waitingForMessage, true, 'main thread must yield instead of spinning');

	// Verify idle delay is finite (<= 50 ms) so stepLoop wakes when worker's Sleep(25) expires.
	const idleDelay = kernel.getNextIdleDelayMs();
	assert.ok(idleDelay >= 0 && idleDelay <= 50, `expected bounded idle delay, got ${idleDelay}`);

	// Wait for worker's Sleep(25) to expire, then run frames until main completes.
	await new Promise((r) => setTimeout(r, 35));
	let frames = 0;
	while (kernel.mem.readU32(mainDone) === 0 && frames < 5) {
		await kernel.runFrame(50_000, 50);
		frames++;
	}
	const insnsAtReturn = kernel.cpu.instructionCount;
	const insnsDuringWait = insnsAtReturn - insnsAfterPark;

	assert.equal(kernel.mem.readU32(workerDone), 0x8888_0001, 'worker must wake from Sleep and signal event');
	assert.equal(kernel.mem.readU32(mainWaitRet), 0, 'WaitForSingleObjectEx(INFINITE) must return WAIT_OBJECT_0');
	assert.equal(kernel.mem.readU32(mainDone), 0x7777_0001, 'main thread must resume past INFINITE wait');
	assert.equal(kernel.threads.getExitCodeThread(worker.handle).exitCode, 0x42);
	assert.ok(insnsDuringWait < 1000, `no spin burn during wait (spent ${insnsDuringWait} insns)`);
	console.log(
		`[infinite-wait-wake] insnsAfterPark=${insnsAfterPark} insnsAtReturn=${insnsAtReturn} insnsDuringWait=${insnsDuringWait} frames=${frames}`,
	);
	kernel.dispose();
});

test('Qt QWaitCondition pattern: main unlocks mutex and waits INFINITE on manual-reset event while worker acquires mutex, reads guest RAM, and signals wakeOne', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\qt-waitcond.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});

	const waitSingleThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObject').thunkAddr >>> 0;
	const waitSingleExThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObjectEx').thunkAddr >>> 0;
	const releaseMutexThunk = kernel.imports.register('kernel32.dll', 'ReleaseMutex').thunkAddr >>> 0;
	const setEventThunk = kernel.imports.register('kernel32.dll', 'SetEvent').thunkAddr >>> 0;
	const resetEventThunk = kernel.imports.register('kernel32.dll', 'ResetEvent').thunkAddr >>> 0;
	const sleepThunk = kernel.imports.register('kernel32.dll', 'Sleep').thunkAddr >>> 0;

	// Unnamed manual-reset event (matching QWaitCondition::wait event 0x00070218) and initially-owned mutex.
	const hEvent = kernel.threads.createEvent(true, false, null);
	const hMutex = kernel.threads.createMutex(true, null, kernel.threads.mainTid);

	const dataArea = kernel.mem.heapAlloc(0x100, true);
	const qrcDataAddr = dataArea + 0x00;
	const workerReadAddr = dataArea + 0x04;
	const mainWaitRetAddr = dataArea + 0x08;
	const mainRelockRetAddr = dataArea + 0x0c;
	const mainDoneAddr = dataArea + 0x10;
	// Simulated compiled-in QResource payload in shared guest RAM.
	kernel.mem.writeU32(qrcDataAddr, 0x514d_4c35); // "QML5"

	const pushU32 = (arr, v) =>
		arr.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);

	// Main thread (models QWaitCondition::wait(QMutex*, INFINITE)):
	//   ReleaseMutex(hMutex)
	//   eax = WaitForSingleObjectEx(hEvent, INFINITE, FALSE)
	//   [mainWaitRetAddr] = eax
	//   eax = WaitForSingleObject(hMutex, INFINITE)
	//   [mainRelockRetAddr] = eax
	//   ResetEvent(hEvent)
	//   [mainDoneAddr] = 0x600dcafe
	//   hlt
	const mainBytes = [];
	mainBytes.push(0x68); pushU32(mainBytes, hMutex >>> 0);
	mainBytes.push(0xb8); pushU32(mainBytes, releaseMutexThunk);
	mainBytes.push(0xff, 0xd0);
	mainBytes.push(0x6a, 0x00); // bAlertable = FALSE
	mainBytes.push(0x68); pushU32(mainBytes, 0xffff_ffff); // INFINITE
	mainBytes.push(0x68); pushU32(mainBytes, hEvent >>> 0);
	mainBytes.push(0xb8); pushU32(mainBytes, waitSingleExThunk);
	mainBytes.push(0xff, 0xd0);
	mainBytes.push(0xa3); pushU32(mainBytes, mainWaitRetAddr);
	mainBytes.push(0x68); pushU32(mainBytes, 0xffff_ffff);
	mainBytes.push(0x68); pushU32(mainBytes, hMutex >>> 0);
	mainBytes.push(0xb8); pushU32(mainBytes, waitSingleThunk);
	mainBytes.push(0xff, 0xd0);
	mainBytes.push(0xa3); pushU32(mainBytes, mainRelockRetAddr);
	mainBytes.push(0x68); pushU32(mainBytes, hEvent >>> 0);
	mainBytes.push(0xb8); pushU32(mainBytes, resetEventThunk);
	mainBytes.push(0xff, 0xd0);
	mainBytes.push(0xc7, 0x05); pushU32(mainBytes, mainDoneAddr); pushU32(mainBytes, 0x600d_cafe);
	mainBytes.push(0xf4);

	kernel.loadPe(buildMinimalPe32(new Uint8Array(mainBytes)));
	kernel.win32.interactiveMode = true;

	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	// Worker thread (models QQmlTypeLoaderThread):
	//   Sleep(20)
	//   WaitForSingleObject(hMutex, INFINITE)
	//   eax = [qrcDataAddr]; [workerReadAddr] = eax
	//   SetEvent(hEvent) (QWaitCondition::wakeOne)
	//   ReleaseMutex(hMutex)
	//   eax = 0x77; ret 4
	const wBytes = [];
	wBytes.push(0x6a, 20);
	wBytes.push(0xb8); pushU32(wBytes, sleepThunk);
	wBytes.push(0xff, 0xd0);
	wBytes.push(0x68); pushU32(wBytes, 0xffff_ffff);
	wBytes.push(0x68); pushU32(wBytes, hMutex >>> 0);
	wBytes.push(0xb8); pushU32(wBytes, waitSingleThunk);
	wBytes.push(0xff, 0xd0);
	wBytes.push(0xa1); pushU32(wBytes, qrcDataAddr); // mov eax, [qrcDataAddr]
	wBytes.push(0xa3); pushU32(wBytes, workerReadAddr); // mov [workerReadAddr], eax
	wBytes.push(0x68); pushU32(wBytes, hEvent >>> 0);
	wBytes.push(0xb8); pushU32(wBytes, setEventThunk);
	wBytes.push(0xff, 0xd0);
	wBytes.push(0x68); pushU32(wBytes, hMutex >>> 0);
	wBytes.push(0xb8); pushU32(wBytes, releaseMutexThunk);
	wBytes.push(0xff, 0xd0);
	wBytes.push(0xb8); pushU32(wBytes, 0x77);
	wBytes.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < wBytes.length; i++) kernel.mem.writeU8(codeArea + i, wBytes[i]);

	const worker = kernel.threads.createThread(codeArea, 0, 0, false);

	// Frame 1: worker sleeps 20ms, main calls ReleaseMutex(hMutex) (which wakes cooperative
	// waiters via threading.ts:releaseMutex -> wakeCooperativeThreads()) and then enters
	// WaitForSingleObjectEx(hEvent, INFINITE). Worker acquires hMutex, reads QRC RAM, signals
	// hEvent, and releases hMutex so main completes without stalling or spinning.
	const insnsBefore = kernel.cpu.instructionCount;
	let frames = 0;
	while (kernel.mem.readU32(mainDoneAddr) === 0 && frames < 5) {
		await kernel.runFrame(50_000, 50);
		frames++;
		if (kernel.mem.readU32(mainDoneAddr) === 0) {
			await new Promise((r) => setTimeout(r, 25));
		}
	}
	const insnsAtReturn = kernel.cpu.instructionCount;
	const insnsSpent = insnsAtReturn - insnsBefore;

	assert.equal(kernel.mem.readU32(workerReadAddr), 0x514d_4c35, 'worker must read shared QRC guest RAM');
	assert.equal(kernel.mem.readU32(mainWaitRetAddr), 0, 'QWaitCondition event wait must return WAIT_OBJECT_0');
	assert.equal(kernel.mem.readU32(mainRelockRetAddr), 0, 'QMutex relock must return WAIT_OBJECT_0');
	assert.equal(kernel.mem.readU32(mainDoneAddr), 0x600d_cafe, 'main thread must complete past QWaitCondition::wait');
	// Worker yielded via stopWhen immediately after ReleaseMutex; let it finish its final ret 4.
	const workerObj = kernel.threads.getThreadByTid(worker.tid);
	if (workerObj && !workerObj.terminated) {
		await kernel.threads.runThreadCooperative(workerObj);
	}
	assert.equal(kernel.threads.getExitCodeThread(worker.handle).exitCode, 0x77);
	assert.ok(insnsSpent < 1000, `no spin burn during QWaitCondition wait (spent ${insnsSpent} insns)`);
	console.log(
		`[qt-waitcond] insnsBefore=${insnsBefore} insnsAtReturn=${insnsAtReturn} insnsSpent=${insnsSpent} frames=${frames}`,
	);
	kernel.dispose();
});

test('Two-thread mutex handoff across QWaitCondition-style wait: mutex changes hands cleanly between two waiters without stranding', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\mutex-handoff.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});

	const waitSingleThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObject').thunkAddr >>> 0;
	const waitSingleExThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObjectEx').thunkAddr >>> 0;
	const releaseMutexThunk = kernel.imports.register('kernel32.dll', 'ReleaseMutex').thunkAddr >>> 0;
	const setEventThunk = kernel.imports.register('kernel32.dll', 'SetEvent').thunkAddr >>> 0;

	const hMutex = kernel.threads.createMutex(true, null, kernel.threads.mainTid);
	const hEvA = kernel.threads.createEvent(true, false, null);
	const hEvB = kernel.threads.createEvent(true, false, null);

	const dataArea = kernel.mem.heapAlloc(0x100, true);
	const stageAddr = dataArea + 0x00;
	const mainDoneAddr = dataArea + 0x04;
	const tADoneAddr = dataArea + 0x08;
	const tBDoneAddr = dataArea + 0x0c;

	const pushU32 = (arr, v) =>
		arr.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);

	// Main thread: holds hMutex initially, releases it, waits on hEvA (signaled by Thread A),
	// re-acquires hMutex, signals hEvB (waking Thread B), releases hMutex, waits on Thread B's completion via hMutex handoff.
	const mainBytes = [];
	mainBytes.push(0x68); pushU32(mainBytes, hMutex >>> 0);
	mainBytes.push(0xb8); pushU32(mainBytes, releaseMutexThunk);
	mainBytes.push(0xff, 0xd0);
	// WaitForSingleObjectEx(hEvA, INFINITE, FALSE)
	mainBytes.push(0x6a, 0x00);
	mainBytes.push(0x68); pushU32(mainBytes, 0xffff_ffff);
	mainBytes.push(0x68); pushU32(mainBytes, hEvA >>> 0);
	mainBytes.push(0xb8); pushU32(mainBytes, waitSingleExThunk);
	mainBytes.push(0xff, 0xd0);
	// Re-acquire hMutex
	mainBytes.push(0x68); pushU32(mainBytes, 0xffff_ffff);
	mainBytes.push(0x68); pushU32(mainBytes, hMutex >>> 0);
	mainBytes.push(0xb8); pushU32(mainBytes, waitSingleThunk);
	mainBytes.push(0xff, 0xd0);
	// Signal hEvB to wake Thread B and release hMutex so Thread B can acquire it
	mainBytes.push(0x68); pushU32(mainBytes, hEvB >>> 0);
	mainBytes.push(0xb8); pushU32(mainBytes, setEventThunk);
	mainBytes.push(0xff, 0xd0);
	mainBytes.push(0x68); pushU32(mainBytes, hMutex >>> 0);
	mainBytes.push(0xb8); pushU32(mainBytes, releaseMutexThunk);
	mainBytes.push(0xff, 0xd0);
	mainBytes.push(0xc7, 0x05); pushU32(mainBytes, mainDoneAddr); pushU32(mainBytes, 0x1234_5678);
	mainBytes.push(0xf4);

	kernel.loadPe(buildMinimalPe32(new Uint8Array(mainBytes)));
	kernel.win32.interactiveMode = true;

	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);

	// Thread A: acquires hMutex, increments [stageAddr], signals hEvA, releases hMutex, exits 0xa1
	const aBytes = [];
	aBytes.push(0x68); pushU32(aBytes, 0xffff_ffff);
	aBytes.push(0x68); pushU32(aBytes, hMutex >>> 0);
	aBytes.push(0xb8); pushU32(aBytes, waitSingleThunk);
	aBytes.push(0xff, 0xd0);
	aBytes.push(0xff, 0x05); pushU32(aBytes, stageAddr); // inc dword ptr [stageAddr]
	aBytes.push(0x68); pushU32(aBytes, hEvA >>> 0);
	aBytes.push(0xb8); pushU32(aBytes, setEventThunk);
	aBytes.push(0xff, 0xd0);
	aBytes.push(0x68); pushU32(aBytes, hMutex >>> 0);
	aBytes.push(0xb8); pushU32(aBytes, releaseMutexThunk);
	aBytes.push(0xff, 0xd0);
	aBytes.push(0xc7, 0x05); pushU32(aBytes, tADoneAddr); pushU32(aBytes, 0xaaaa_1111);
	aBytes.push(0xb8); pushU32(aBytes, 0xa1);
	aBytes.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < aBytes.length; i++) kernel.mem.writeU8(codeArea + i, aBytes[i]);

	// Thread B: waits on hEvB, acquires hMutex, increments [stageAddr], releases hMutex, exits 0xb2
	const bBytes = [];
	bBytes.push(0x6a, 0x00);
	bBytes.push(0x68); pushU32(bBytes, 0xffff_ffff);
	bBytes.push(0x68); pushU32(bBytes, hEvB >>> 0);
	bBytes.push(0xb8); pushU32(bBytes, waitSingleExThunk);
	bBytes.push(0xff, 0xd0);
	bBytes.push(0x68); pushU32(bBytes, 0xffff_ffff);
	bBytes.push(0x68); pushU32(bBytes, hMutex >>> 0);
	bBytes.push(0xb8); pushU32(bBytes, waitSingleThunk);
	bBytes.push(0xff, 0xd0);
	bBytes.push(0xff, 0x05); pushU32(bBytes, stageAddr); // inc dword ptr [stageAddr]
	bBytes.push(0x68); pushU32(bBytes, hMutex >>> 0);
	bBytes.push(0xb8); pushU32(bBytes, releaseMutexThunk);
	bBytes.push(0xff, 0xd0);
	bBytes.push(0xc7, 0x05); pushU32(bBytes, tBDoneAddr); pushU32(bBytes, 0xbbbb_2222);
	bBytes.push(0xb8); pushU32(bBytes, 0xb2);
	bBytes.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < bBytes.length; i++) kernel.mem.writeU8(codeArea + 0x100 + i, bBytes[i]);

	const tA = kernel.threads.createThread(codeArea, 0, 0, false);
	const tB = kernel.threads.createThread(codeArea + 0x100, 0, 0, false);

	const insnsBefore = kernel.cpu.instructionCount;
	let frames = 0;
	while (
		(kernel.mem.readU32(mainDoneAddr) === 0 ||
			kernel.mem.readU32(tADoneAddr) === 0 ||
			kernel.mem.readU32(tBDoneAddr) === 0) &&
		frames < 8
	) {
		await kernel.runFrame(50_000, 50);
		frames++;
	}
	const insnsAfter = kernel.cpu.instructionCount;
	const insnsSpent = insnsAfter - insnsBefore;

	assert.equal(kernel.mem.readU32(mainDoneAddr), 0x1234_5678, 'main thread must complete');
	assert.equal(kernel.mem.readU32(tADoneAddr), 0xaaaa_1111, 'thread A must acquire and hand off mutex');
	assert.equal(kernel.mem.readU32(tBDoneAddr), 0xbbbb_2222, 'thread B must wake and acquire mutex');
	assert.equal(kernel.mem.readU32(stageAddr), 2, 'both workers must have entered critical section');
	assert.equal(kernel.threads.getExitCodeThread(tA.handle).exitCode, 0xa1);
	assert.equal(kernel.threads.getExitCodeThread(tB.handle).exitCode, 0xb2);
	assert.ok(insnsSpent < 1000, `no spin burn during mutex handoff (spent ${insnsSpent} insns)`);
	console.log(`[mutex-handoff] insnsSpent=${insnsSpent} frames=${frames} stage=${kernel.mem.readU32(stageAddr)}`);
	kernel.dispose();
});

test('Manual-reset event: signal before waiter arrives wakes both waiters immediately with zero spin, and park-then-signal wakes on next poll', async () => {
	const diagLines = [];
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\manual-reset-event.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});
	kernel.threads.setDiagnosticSink((line) => diagLines.push(line));

	const waitSingleExThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObjectEx').thunkAddr >>> 0;
	const setEventThunk = kernel.imports.register('kernel32.dll', 'SetEvent').thunkAddr >>> 0;
	const resetEventThunk = kernel.imports.register('kernel32.dll', 'ResetEvent').thunkAddr >>> 0;

	const hEvPre = kernel.threads.createEvent(true, false, null);
	const hEvPost = kernel.threads.createEvent(true, false, null);

	// Order A: SetEvent fires BEFORE either waiter arrives.
	assert.equal(kernel.threads.setEvent(hEvPre), true);
	const dataArea = kernel.mem.heapAlloc(0x100, true);
	const w1Ret = dataArea + 0x00;
	const w2Ret = dataArea + 0x04;
	const mainRet = dataArea + 0x08;
	const mainPostRet = dataArea + 0x0c;
	const mainDone = dataArea + 0x10;

	const pushU32 = (arr, v) =>
		arr.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);

	// Main thread:
	//   1) WaitForSingleObjectEx(hEvPre, INFINITE, FALSE) -> must return 0 immediately (signal-before-waiter)
	//   2) WaitForSingleObjectEx(hEvPost, INFINITE, FALSE) -> parks first, then woken by SetEvent(hEvPost)
	//   3) ResetEvent(hEvPre)
	//   4) [mainDone] = 0xfeedface; hlt
	const mainBytes = [];
	mainBytes.push(0x6a, 0x00);
	mainBytes.push(0x68); pushU32(mainBytes, 0xffff_ffff);
	mainBytes.push(0x68); pushU32(mainBytes, hEvPre >>> 0);
	mainBytes.push(0xb8); pushU32(mainBytes, waitSingleExThunk);
	mainBytes.push(0xff, 0xd0);
	mainBytes.push(0xa3); pushU32(mainBytes, mainRet);

	mainBytes.push(0x6a, 0x00);
	mainBytes.push(0x68); pushU32(mainBytes, 0xffff_ffff);
	mainBytes.push(0x68); pushU32(mainBytes, hEvPost >>> 0);
	mainBytes.push(0xb8); pushU32(mainBytes, waitSingleExThunk);
	mainBytes.push(0xff, 0xd0);
	mainBytes.push(0xa3); pushU32(mainBytes, mainPostRet);

	mainBytes.push(0x68); pushU32(mainBytes, hEvPre >>> 0);
	mainBytes.push(0xb8); pushU32(mainBytes, resetEventThunk);
	mainBytes.push(0xff, 0xd0);
	mainBytes.push(0xc7, 0x05); pushU32(mainBytes, mainDone); pushU32(mainBytes, 0xfeed_face);
	mainBytes.push(0xf4);

	kernel.loadPe(buildMinimalPe32(new Uint8Array(mainBytes)));
	kernel.win32.interactiveMode = true;

	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	// Second waiter on the same pre-signaled manual-reset event hEvPre:
	const emitWaiter = (addr, outPtr, exitCode) => {
		const b = [];
		b.push(0x6a, 0x00);
		b.push(0x68); pushU32(b, 0xffff_ffff);
		b.push(0x68); pushU32(b, hEvPre >>> 0);
		b.push(0xb8); pushU32(b, waitSingleExThunk);
		b.push(0xff, 0xd0);
		b.push(0xa3); pushU32(b, outPtr);
		b.push(0xb8); pushU32(b, exitCode);
		b.push(0xc2, 0x04, 0x00);
		for (let i = 0; i < b.length; i++) kernel.mem.writeU8(addr + i, b[i]);
		return addr >>> 0;
	};
	const t1 = kernel.threads.createThread(emitWaiter(codeArea, w1Ret, 0xc1), 0, 0, false);
	const t2 = kernel.threads.createThread(emitWaiter(codeArea + 0x80, w2Ret, 0xc2), 0, 0, false);
	// Third cooperative thread parked on hEvPost so hasCoopThreads is true when main parks on hEvPost.
	const w3Ret = dataArea + 0x14;
	const b3 = [];
	b3.push(0x6a, 0x00);
	b3.push(0x68); pushU32(b3, 0xffff_ffff);
	b3.push(0x68); pushU32(b3, hEvPost >>> 0);
	b3.push(0xb8); pushU32(b3, waitSingleExThunk);
	b3.push(0xff, 0xd0);
	b3.push(0xa3); pushU32(b3, w3Ret);
	b3.push(0xb8); pushU32(b3, 0xc3);
	b3.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < b3.length; i++) kernel.mem.writeU8(codeArea + 0x100 + i, b3[i]);
	const t3 = kernel.threads.createThread(codeArea + 0x100, 0, 0, false);

	// Frame 1: both t1 and t2 AND main must observe hEvPre signaled immediately without consuming it,
	// then t3 and main park on hEvPost (unsignaled).
	await kernel.runFrame(50_000, 50);
	const insnsAfterPreAndPark = kernel.cpu.instructionCount;

	assert.equal(kernel.mem.readU32(w1Ret), 0, 'waiter 1 must observe pre-signaled manual-reset event');
	assert.equal(kernel.mem.readU32(w2Ret), 0, 'waiter 2 must also observe manual-reset event still signaled');
	assert.equal(kernel.mem.readU32(mainRet), 0, 'main must observe pre-signaled manual-reset event');
	assert.equal(kernel.threads.getExitCodeThread(t1.handle).exitCode, 0xc1);
	assert.equal(kernel.threads.getExitCodeThread(t2.handle).exitCode, 0xc2);
	assert.equal(kernel.mem.readU32(mainDone), 0, 'main must now be parked on unsignaled hEvPost');

	// Order B: waiter parked first, now SetEvent(hEvPost) fires -> both t3 and main wake on the next poll.
	assert.equal(kernel.threads.setEvent(hEvPost), true);
	await kernel.runFrame(50_000, 50);
	const insnsAfterPostWake = kernel.cpu.instructionCount;
	const insnsDuringPostWait = insnsAfterPostWake - insnsAfterPreAndPark;

	assert.equal(kernel.mem.readU32(w3Ret), 0, 'parked worker t3 must wake with WAIT_OBJECT_0 after SetEvent');
	assert.equal(kernel.threads.getExitCodeThread(t3.handle).exitCode, 0xc3);
	assert.equal(kernel.mem.readU32(mainPostRet), 0, 'parked main must wake with WAIT_OBJECT_0 after SetEvent');
	assert.equal(kernel.mem.readU32(mainDone), 0xfeed_face);
	assert.ok(insnsDuringPostWait < 100, `zero spin during post-park wake (spent ${insnsDuringPostWait} insns)`);

	// After ResetEvent(hEvPre), a 0ms poll must return WAIT_TIMEOUT (0x102).
	const afterResetPoll = await kernel.threads.waitForSingleObject(hEvPre, 0, kernel.threads.mainTid);
	assert.equal(afterResetPoll, 0x0000_0102, 'ResetEvent must clear manual-reset signaled state');

	// Verify SetEvent and ResetEvent diagnostics were emitted with handle, kind, signaled, and parkedTids.
	assert.ok(
		diagLines.some((l) => l.includes('[win32-event] SetEvent') && l.includes('kind=manual-reset') && l.includes('signaled=true') && l.includes('parkedTids=')),
		'SetEvent diagnostic must be emitted',
	);
	assert.ok(
		diagLines.some((l) => l.includes('[win32-event] ResetEvent') && l.includes('kind=manual-reset') && l.includes('signaled=false') && l.includes('parkedTids=')),
		'ResetEvent diagnostic must be emitted',
	);
	console.log(
		`[manual-reset-event] insnsAfterPreAndPark=${insnsAfterPreAndPark} insnsDuringPostWait=${insnsDuringPostWait}`,
	);
	kernel.dispose();
});

test('Auto-reset event: SetEvent wakes exactly one waiter and consumes the signal while second waiter gets WAIT_TIMEOUT', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\auto-reset-event.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});

	const hAuto = kernel.threads.createEvent(false, false, null);
	const insnsBefore = kernel.cpu.instructionCount;
	assert.equal(kernel.threads.setEvent(hAuto), true);

	// First waiter consumes the auto-reset signal immediately with 0 guest instructions spent.
	const firstRes = await kernel.threads.waitForSingleObject(hAuto, 0, kernel.threads.mainTid);
	const insnsAfterFirst = kernel.cpu.instructionCount;
	// Second waiter on the same auto-reset event must see WAIT_TIMEOUT (0x102).
	const secondRes = await kernel.threads.waitForSingleObject(hAuto, 0, kernel.threads.mainTid);
	const insnsAfterSecond = kernel.cpu.instructionCount;

	assert.equal(firstRes, 0, 'first waiter on signaled auto-reset event must get WAIT_OBJECT_0');
	assert.equal(secondRes, 0x0000_0102, 'second waiter on auto-reset event must get WAIT_TIMEOUT');
	assert.equal(insnsAfterFirst - insnsBefore, 0, 'immediate poll spends 0 guest instructions');
	assert.equal(insnsAfterSecond - insnsBefore, 0, 'second poll spends 0 guest instructions');
	console.log(
		`[auto-reset-event] firstRes=${firstRes} secondRes=0x${secondRes.toString(16)} insnsSpent=${insnsAfterSecond - insnsBefore}`,
	);
	kernel.dispose();
});

test('runGuestTimers yields to browser macrotasks every 16ms and enforces wall-clock cap without starving concurrent timers', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\guest-timers-yield.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});

	const hNever = kernel.threads.createEvent(true, false, null);
	// Simulate a periodic guest timer that always advances 1ms and burns ~5ms of CPU per poll,
	// reproducing the post-login 0x70218 wait that previously starved Chrome's macrotask queue.
	kernel.threads.setTimerHooks({
		advance(maxMs) {
			return Math.min(1, maxMs);
		},
		poll() {
			const end = performance.now() + 5;
			while (performance.now() < end) {
				// busy work simulating cooperative guest execution
			}
		},
	});

	const macrotaskTicks = [];
	const t0 = performance.now();
	const timerId = setInterval(() => {
		macrotaskTicks.push(Math.round(performance.now() - t0));
	}, 20);

	const warnLines = [];
	const origWarn = console.warn;
	console.warn = (...args) => warnLines.push(args.map(String).join(' '));
	let res;
	try {
		// 250ms timeout -> wall-clock cap is 250ms; without macrotask yields, 250 rounds * 5ms = 1250ms
		// synchronous freeze with 0 macrotaskTicks firing during the wait.
		res = await kernel.threads.waitForSingleObject(hNever, 250, kernel.threads.mainTid);
	} finally {
		console.warn = origWarn;
		clearInterval(timerId);
	}
	const elapsedMs = Math.round(performance.now() - t0);

	assert.equal(res, 0x0000_0102, 'never-signaled event must return WAIT_TIMEOUT');
	assert.ok(elapsedMs <= 400, `runGuestTimers wall-clock cap must bound wait near 250ms (got ${elapsedMs}ms)`);
	assert.ok(macrotaskTicks.length >= 3, `concurrent macrotasks must fire during runGuestTimers (got ${macrotaskTicks.length})`);
	const diag = warnLines.find((l) => l.includes('[runGuestTimers]'));
	assert.ok(diag, 'runGuestTimers diagnostic line must be emitted for waits >= 50ms');
	const yieldsMatch = diag.match(/yields=(\d+)/);
	assert.ok(yieldsMatch && Number(yieldsMatch[1]) > 0, `expected yields > 0 in ${diag}`);
	console.log(`[runGuestTimers-test] elapsedMs=${elapsedMs} macrotaskTicks=${macrotaskTicks.length} diag="${diag}"`);
	kernel.dispose();
});
