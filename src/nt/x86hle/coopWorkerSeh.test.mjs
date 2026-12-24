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
const { X86HleKernel } = await import('./runner.ts');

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

const pushU32 = (arr, v) => {
	arr.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
};

test('Cooperative worker out-of-bounds access violation is delivered to guest FS:[0] SEH handler and resumes cleanly', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\coop-seh.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});
	// Main thread just runs a few NOPs then halts.
	kernel.loadPe(buildMinimalPe32(new Uint8Array([0x90, 0x90, 0xf4])));

	const codeArea = kernel.mem.virtualAlloc(0, 0x2000, 0x3000, 0x40);
	const dataArea = kernel.mem.heapAlloc(0x100, true);
	const outCodePtr = (dataArea + 0x00) >>> 0;
	const outAddrPtr = (dataArea + 0x04) >>> 0;
	const outRecoveredPtr = (dataArea + 0x08) >>> 0;
	const handlerAddr = (codeArea + 0x200) >>> 0;
	const recoverAddr = (codeArea + 0x100) >>> 0;

	// SEH handler (cdecl): (pExceptRec=[esp+4], pFrame=[esp+8], pContext=[esp+12], pDispCtx=[esp+16])
	// Records ExceptionCode and ExceptionInformation[1] (faulting addr), sets CONTEXT.Eip = recoverAddr,
	// and returns 0 (ExceptionContinueExecution).
	const hb = [];
	hb.push(0x8b, 0x44, 0x24, 0x04); // mov eax, [esp+4]  (pExceptRec)
	hb.push(0x8b, 0x08);             // mov ecx, [eax]    (ExceptionCode)
	hb.push(0x89, 0x0d); pushU32(hb, outCodePtr); // mov [outCodePtr], ecx
	hb.push(0x8b, 0x48, 0x18);       // mov ecx, [eax+0x18] (ExceptionInformation[1] = faultAddr)
	hb.push(0x89, 0x0d); pushU32(hb, outAddrPtr); // mov [outAddrPtr], ecx
	hb.push(0x8b, 0x44, 0x24, 0x0c); // mov eax, [esp+12] (pContext)
	hb.push(0xc7, 0x80, 0xb8, 0x00, 0x00, 0x00); pushU32(hb, recoverAddr); // mov dword ptr [eax+0xb8], recoverAddr
	hb.push(0x31, 0xc0);             // xor eax, eax (ExceptionContinueExecution = 0)
	hb.push(0xc3);                   // ret
	for (let i = 0; i < hb.length; i++) kernel.mem.writeU8(handlerAddr + i, hb[i]);

	// Recovery block at recoverAddr: write sentinel to outRecoveredPtr, unlink FS:[0], return 0x42.
	const rb = [];
	rb.push(0xc7, 0x05); pushU32(rb, outRecoveredPtr); pushU32(rb, 0x5e41_0001);
	rb.push(0xb8); pushU32(rb, 0x42);
	rb.push(0x83, 0xc4, 0x08); // add esp, 8 (pop SEH registration node)
	rb.push(0xc2, 0x04, 0x00); // ret 4
	for (let i = 0; i < rb.length; i++) kernel.mem.writeU8(recoverAddr + i, rb[i]);

	// Worker entry at codeArea:
	// Push EXCEPTION_REGISTRATION_RECORD { next=0xffffffff, handler=handlerAddr } on stack,
	// install at fs:[0], then read 1 byte at 0xfffffffa (-6) to trigger GuestMemoryError.
	const wb = [];
	wb.push(0x68); pushU32(wb, handlerAddr); // push handlerAddr
	wb.push(0x68); pushU32(wb, 0xffff_ffff); // push 0xffffffff (next)
	wb.push(0x64, 0x89, 0x25); pushU32(wb, 0); // mov fs:[0], esp
	wb.push(0xb8); pushU32(wb, 0xffff_fffa); // mov eax, 0xfffffffa (-6)
	wb.push(0x8a, 0x00);                     // mov al, byte ptr [eax]  <-- faults!
	wb.push(0xb8); pushU32(wb, 0xdead);      // skipped because SEH redirects to recoverAddr
	wb.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < wb.length; i++) kernel.mem.writeU8(codeArea + i, wb[i]);

	const worker = kernel.threads.createThread(codeArea, 0, 0, false);
	await kernel.runFrame(50_000, 50);

	assert.equal(kernel.win32.exited, false, 'SEH-handled worker fault must not kill the guest');
	assert.equal(kernel.mem.readU32(outCodePtr) >>> 0, 0xc000_0005, 'SEH handler must receive EXCEPTION_ACCESS_VIOLATION');
	assert.equal(kernel.mem.readU32(outAddrPtr) >>> 0, 0xffff_fffa, 'SEH handler must receive faulting address 0xfffffffa');
	assert.equal(kernel.mem.readU32(outRecoveredPtr) >>> 0, 0x5e41_0001, 'worker must resume at SEH-updated CONTEXT.Eip');
	assert.equal(kernel.threads.getExitCodeThread(worker.handle).exitCode, 0x42, 'worker must exit cleanly after SEH recovery');
	kernel.dispose();
});

test('Cooperative worker with no SEH handler faults and terminates only that worker while main thread and sibling worker survive', async () => {
	const stderrLines = [];
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\coop-no-seh.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
		callbacks: {
			onStderr: (line) => stderrLines.push(line),
		},
	});
	const dataArea = kernel.mem.heapAlloc(0x100, true);
	const mainDonePtr = (dataArea + 0x00) >>> 0;
	const siblingDonePtr = (dataArea + 0x04) >>> 0;

	// Main thread: write mainDonePtr = 0x11112222 after a short loop, then halt.
	const mb = [];
	mb.push(0xb9); pushU32(mb, 20);
	mb.push(0x49); // dec ecx
	mb.push(0x75, 0xfd); // jnz -3
	mb.push(0xc7, 0x05); pushU32(mb, mainDonePtr); pushU32(mb, 0x1111_2222);
	mb.push(0xf4); // hlt
	kernel.loadPe(buildMinimalPe32(new Uint8Array(mb)));

	const codeArea = kernel.mem.virtualAlloc(0, 0x2000, 0x3000, 0x40);
	const badWorkerAddr = codeArea;
	const goodWorkerAddr = (codeArea + 0x100) >>> 0;

	// Bad worker (no SEH): read 1 byte at 0xfffffffa (-6).
	const bad = [];
	bad.push(0xb8); pushU32(bad, 0xffff_fffa);
	bad.push(0x8a, 0x00); // mov al, [eax]
	bad.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < bad.length; i++) kernel.mem.writeU8(badWorkerAddr + i, bad[i]);

	// Sibling worker: writes siblingDonePtr = 0x33334444 and exits 0x77.
	const good = [];
	good.push(0xc7, 0x05); pushU32(good, siblingDonePtr); pushU32(good, 0x3333_4444);
	good.push(0xb8); pushU32(good, 0x77);
	good.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < good.length; i++) kernel.mem.writeU8(goodWorkerAddr + i, good[i]);

	const badW = kernel.threads.createThread(badWorkerAddr, 0, 0, false);
	const goodW = kernel.threads.createThread(goodWorkerAddr, 0, 0, false);

	// Must NOT throw out of runFrame.
	await kernel.runFrame(50_000, 50);

	assert.equal(kernel.win32.exited, false, 'unhandled worker fault must not kill the whole guest');
	assert.equal(kernel.threads.getExitCodeThread(badW.handle).exitCode, 0xc000_0005, 'faulting worker must exit with STATUS_ACCESS_VIOLATION');
	assert.equal(kernel.threads.getExitCodeThread(goodW.handle).exitCode, 0x77, 'sibling worker must still run to completion');
	assert.equal(kernel.mem.readU32(siblingDonePtr) >>> 0, 0x3333_4444);
	assert.equal(kernel.mem.readU32(mainDonePtr) >>> 0, 0x1111_2222, 'main thread must still run to completion');
	assert.ok(stderrLines.some((l) => l.includes('terminated on unhandled access violation')));
	kernel.dispose();
});

test('Cooperative worker SEH handler returning ExceptionContinueSearch terminates only that worker without killing main thread', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\coop-seh-search.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});
	const dataArea = kernel.mem.heapAlloc(0x40, true);
	const sawHandlerPtr = (dataArea + 0x00) >>> 0;
	const mainAlivePtr = (dataArea + 0x04) >>> 0;

	const mb = [];
	mb.push(0xc7, 0x05); pushU32(mb, mainAlivePtr); pushU32(mb, 0xabcd_0001);
	mb.push(0xf4);
	kernel.loadPe(buildMinimalPe32(new Uint8Array(mb)));

	const codeArea = kernel.mem.virtualAlloc(0, 0x2000, 0x3000, 0x40);
	const handlerAddr = (codeArea + 0x200) >>> 0;

	// Handler marks sawHandlerPtr = 1 and returns 1 (ExceptionContinueSearch).
	const hb = [];
	hb.push(0xc7, 0x05); pushU32(hb, sawHandlerPtr); pushU32(hb, 1);
	hb.push(0xb8); pushU32(hb, 1); // ExceptionContinueSearch
	hb.push(0xc3);
	for (let i = 0; i < hb.length; i++) kernel.mem.writeU8(handlerAddr + i, hb[i]);

	const wb = [];
	wb.push(0x68); pushU32(wb, handlerAddr);
	wb.push(0x68); pushU32(wb, 0xffff_ffff);
	wb.push(0x64, 0x89, 0x25); pushU32(wb, 0);
	wb.push(0xb8); pushU32(wb, 0xffff_fffa);
	wb.push(0x8a, 0x00);
	wb.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < wb.length; i++) kernel.mem.writeU8(codeArea + i, wb[i]);

	const worker = kernel.threads.createThread(codeArea, 0, 0, false);
	await kernel.runFrame(50_000, 50);

	assert.equal(kernel.mem.readU32(sawHandlerPtr) >>> 0, 1, 'SEH handler must have been invoked');
	assert.equal(kernel.threads.getExitCodeThread(worker.handle).exitCode, 0xc000_0005, 'unhandled worker must terminate with 0xc0000005');
	assert.equal(kernel.mem.readU32(mainAlivePtr) >>> 0, 0xabcd_0001, 'main thread must survive');
	assert.equal(kernel.win32.exited, false);
	kernel.dispose();
});
