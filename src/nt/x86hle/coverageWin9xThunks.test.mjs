import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { X64HleCpu } = await import('./x64Hle.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');
const { mapLS, mapSL, unMapLS } = await import('./coverageWin9xThunks.ts');

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user']);
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) { const b = files.get(p); if (!b) throw enoent(p); return new TextDecoder().decode(b); },
		async writeFile(p, d) { files.set(p, new TextEncoder().encode(d)); },
		async readFileBytes(p) { const b = files.get(p); if (!b) throw enoent(p); return new Uint8Array(b); },
		async writeFileBytes(p, d) { files.set(p, new Uint8Array(d)); },
		async readdir() { return []; },
		async mkdir(p) { dirs.add(p); },
		async rm(p) { files.delete(p); },
		async exists(p) { return files.has(p) || dirs.has(p); },
		async stat(p) { if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 0 }; throw enoent(p); },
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
	const quiet = () => { console.log = console.warn = console.info = console.debug = () => {}; };
	quiet();
	async function call(dll, fn, args = [], regs = {}) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		for (const [k, v] of Object.entries(regs)) cpu[k] = v;
		const espBefore = cpu.esp;
		await win32.dispatch(cpu, imports.register(dll, fn).thunkAddr);
		assert.equal(cpu.eip >>> 0, 0xdead_beef, `${fn} returns to caller`);
		return { eax: cpu.eax >>> 0, edx: cpu.edx >>> 0, popped: (cpu.esp - espBefore - 4) >>> 0 };
	}
	return { mem, cpu, win32, imports, call };
}

test('MapLS hands out selectors that MapSL resolves and UnMapLS frees', () => {
	const a = mapLS(0x0012_3400);
	assert.notEqual(a, 0);
	assert.equal(a & 0xffff, 0);
	assert.equal((a >>> 16) & 7, 7, 'LDT selector with RPL 3');
	assert.equal(mapSL(a + 0x10), 0x0012_3410);
	assert.equal(mapLS(0x0012_3400), a, 'same base, same selector');
	unMapLS(a);
	assert.equal(mapSL(a), 0x0012_3400, 'still mapped once');
	unMapLS(a);
	assert.equal(mapSL(a), a, 'freed selector passes through');
	assert.equal(mapLS(0), 0);
});

test('SMapLS_IP_EBP_n maps [EBP+n] in place and SUnMapLS_IP_EBP_n clears it', async () => {
	const { mem, call } = await createSubsystem();
	const frame = mem.heapAlloc(64, true);
	mem.writeU32(frame + 12, 0x0055_0010);
	mem.writeU32(frame + 16, 0x1234);
	let r = await call('kernel32.dll', 'SMapLS_IP_EBP_12', [], { ebp: frame, eax: 77 });
	assert.equal(r.eax, 77, 'EAX preserved');
	assert.equal(r.popped, 0);
	const seg = mem.readU32(frame + 12);
	assert.equal(r.edx, seg);
	assert.equal(mapSL(seg), 0x0055_0010);
	r = await call('kernel32.dll', 'SMapLS_IP_EBP_16', [], { ebp: frame });
	assert.equal(mem.readU32(frame + 16), 0x1234, 'small values are not pointers');
	assert.equal(r.edx, 0);
	await call('kernel32.dll', 'SUnMapLS_IP_EBP_12', [], { ebp: frame });
	assert.equal(mem.readU32(frame + 12), 0);
	assert.equal(mapSL(seg), seg);
	r = await call('kernel32.dll', 'MapLS', [0x0066_0000]);
	assert.equal((await call('kernel32.dll', 'MapSL', [r.eax + 4])).eax, 0x0066_0004);
	assert.equal((await call('kernel32.dll', 'MapSLFix', [r.eax])).eax, 0x0066_0000);
	assert.equal((await call('kernel32.dll', 'UnMapSLFixArray', [1, frame])).popped, 8);
});

test('Windows 9x kernel32 ordinals', async () => {
	const { call } = await createSubsystem();
	const pid = (await call('kernel32.dll', 'GetCurrentProcessId')).eax;
	assert.equal((await call('kernel32.dll', 'Ordinal#18', [pid, -44 >>> 0])).eax, 0x0400, 'GPD_WINDOWS_VERSION');
	assert.equal((await call('kernel32.dll', 'Ordinal#18', [0, -36 >>> 0])).eax, 0x3000, 'GPD_PDB');
	assert.equal((await call('kernel32.dll', 'Ordinal#18', [pid + 4, 0])).eax, 0, 'other process');
	assert.equal((await call('kernel32.dll', 'GetLastError')).eax, 87);
	assert.equal((await call('comctl32.dll', 'Ordinal#389', [0, -44 >>> 0])).eax, 0x0400, 'SHGetProcessDword');
	assert.ok((await call('kernel32.dll', 'Ordinal#35', [0])).eax < 32, 'LoadLibrary16 fails');
	const q = await call('kernel32.dll', 'QT_Thunk', [], { edx: 0x1234_5678 });
	assert.equal(q.eax, 0);
	assert.equal(q.edx, 0);
	assert.equal(q.popped, 0);
	const k = await call('kernel32.dll', 'K32Thk1632Prolog', [], { eax: 5 });
	assert.equal(k.eax, 5);
	const h = await call('kernel32.dll', 'MapHInstLS', [], { eax: 0x1000_0000 });
	assert.ok(h.eax >= 32 && h.eax < 0x1_0000);
	assert.equal((await call('kernel32.dll', 'MapHInstLS', [], { eax: 0x1000_0000 })).eax, h.eax);
	assert.equal((await call('kernel32.dll', 'Ordinal#100', [0, 0, 0])).popped, 12);
	assert.equal((await call('kernel32.dll', 'NlsResetProcessLocale')).eax, 1);
	assert.equal((await call('kernel32.dll', 'OpenVxDHandle', [0x44])).eax, 0x44);
});

// a PE32+ image with one function: push rbx; sub rsp,0x20 (prolog of 5 bytes)
function buildImage(mem, base) {
	mem.writeU16(base, 0x5a4d);
	mem.writeU32(base + 0x3c, 0x80);
	const pe = base + 0x80;
	mem.writeU32(pe, 0x4550);
	mem.writeU16(pe + 24, 0x20b);
	mem.writeU32(pe + 24 + 56, 0x4000);
	mem.writeU32(pe + 24 + 112 + 24, 0x2000);
	mem.writeU32(pe + 24 + 112 + 28, 12);
	// RUNTIME_FUNCTION { 0x1000, 0x1100, 0x3000 }
	mem.writeU32(base + 0x2000, 0x1000);
	mem.writeU32(base + 0x2004, 0x1100);
	mem.writeU32(base + 0x2008, 0x3000);
	// UNWIND_INFO v1, EHANDLER|UHANDLER, prolog 5, 2 codes, no frame register
	mem.writeU8(base + 0x3000, 1 | (3 << 3));
	mem.writeU8(base + 0x3001, 5);
	mem.writeU8(base + 0x3002, 2);
	mem.writeU8(base + 0x3003, 0);
	mem.writeU8(base + 0x3004, 5);
	mem.writeU8(base + 0x3005, 2 | (3 << 4)); // UWOP_ALLOC_SMALL 0x20
	mem.writeU8(base + 0x3006, 1);
	mem.writeU8(base + 0x3007, 0 | (3 << 4)); // UWOP_PUSH_NONVOL rbx
	mem.writeU32(base + 0x3008, 0x1080); // handler rva
	// function body after the prolog: plain code, not an epilog
	mem.writeU8(base + 0x1050, 0x90);
}

test('x64 RtlLookupFunctionEntry and RtlVirtualUnwind walk .pdata and UNWIND_INFO', async () => {
	const { mem, win32, imports } = await createSubsystem();
	const cpu = new X64HleCpu(mem);
	const base = 0x0060_0000;
	buildImage(mem, base);
	const stack = mem.heapAlloc(0x4000, true);
	const top = (stack + 0x3000) >>> 0;
	const out = (stack + 0x3800) >>> 0;
	const call64 = async (dll, fn, args) => {
		cpu.rsp = BigInt(top - 0x60);
		const sp = top - 0x60;
		mem.writeU64(sp, 0xdead_beefn);
		const regs = ['rcx', 'rdx', 'r8', 'r9'];
		args.forEach((a, i) => {
			if (i < 4) cpu[regs[i]] = BigInt(a);
			else mem.writeU64(sp + 0x28 + (i - 4) * 8, BigInt(a));
		});
		await win32.dispatch(cpu, imports.register(dll, fn).thunkAddr);
		assert.equal(cpu.rip, 0xdead_beefn);
		return cpu.rax;
	};
	const entry = await call64('kernel32.dll', 'RtlLookupFunctionEntry', [base + 0x1050, out, 0]);
	assert.equal(Number(entry), base + 0x2000);
	assert.equal(mem.readU64(out), BigInt(base));
	assert.equal(await call64('ntdll.dll', 'RtlLookupFunctionEntry', [base + 0x1200, out, 0]), 0n, 'no entry past the table');

	// the frame: [S+0x20] saved rbx, [S+0x28] return address
	const ctx = mem.heapAlloc(0x4d0, true);
	const S = stack + 0x1000;
	mem.writeU64(S + 0x20, 0x1111_2222n);
	mem.writeU64(S + 0x28, 0x0070_1234n);
	mem.writeU64(ctx + 0x98, BigInt(S));
	mem.writeU64(ctx + 0xf8, BigInt(base + 0x1050));
	const handler = await call64('ntdll.dll', 'RtlVirtualUnwind', [2, base, base + 0x1050, base + 0x2000, ctx, out, out + 8, 0]);
	assert.equal(Number(handler), base + 0x1080);
	assert.equal(mem.readU64(ctx + 0x90), 0x1111_2222n, 'rbx restored');
	assert.equal(mem.readU64(ctx + 0xf8), 0x0070_1234n, 'rip is the return address');
	assert.equal(mem.readU64(ctx + 0x98), BigInt(S + 0x30), 'rsp above it');
	assert.equal(mem.readU64(out + 8), BigInt(S), 'establisher frame');
	assert.equal(mem.readU64(out), BigInt(base + 0x300c), 'handler data follows the handler rva');

	// inside the prolog after the push only: no handler, only the push undone
	mem.writeU64(S + 0x20 + 0, 0x3333n);
	mem.writeU64(S + 0x28, 0x0070_5678n);
	mem.writeU64(ctx + 0x98, BigInt(S + 0x20));
	const h2 = await call64('ntdll.dll', 'RtlVirtualUnwind', [2, base, base + 0x1001, base + 0x2000, ctx, out, out + 8, 0]);
	assert.equal(h2, 0n);
	assert.equal(mem.readU64(ctx + 0x90), 0x3333n);
	assert.equal(mem.readU64(ctx + 0xf8), 0x0070_5678n);
});

test('RtlCaptureContext records the caller frame on x86', async () => {
	const { mem, call } = await createSubsystem();
	const ctx = mem.heapAlloc(0x2cc, true);
	await call('ntdll.dll', 'RtlCaptureContext', [ctx], { ebx: 0x4242 });
	assert.equal(mem.readU32(ctx + 0xa4), 0x4242);
	assert.equal(mem.readU32(ctx + 0xb8), 0xdead_beef);
});

test('dispatchException64 walks .pdata SEH handlers and preserves/restores SegCs', async () => {
	const { mem, win32 } = await createSubsystem();
	const cpu = new X64HleCpu(mem);
	const base = 0x0070_0000;
	buildImage(mem, base);
	// Handler at base + 0x1080:
	//   checks ExceptionCode == 0xc0000005, ExceptionInformation[0] == 8,
	//   ExceptionInformation[1] == 0x0b140000, ContextRecord->SegCs == 0x23,
	//   sets ContextRecord->Rip = R10, ContextRecord->SegCs = 0x33,
	//   returns 0 (ExceptionContinueExecution); otherwise returns 1.
	const resumeAddr = (base + 0x10c0) >>> 0;
	mem.writeBytes(base + 0x1080, new Uint8Array([
		// cmp dword ptr [rcx], 0xc0000005; jne fail
		0x81, 0x39, 0x05, 0x00, 0x00, 0xc0,
		0x75, 0x30,
		// cmp qword ptr [rcx+0x20], 8; jne fail
		0x48, 0x83, 0x79, 0x20, 0x08,
		0x75, 0x29,
		// cmp dword ptr [rcx+0x28], 0x00600000; jne fail
		0x81, 0x79, 0x28, 0x00, 0x00, 0x60, 0x00,
		0x75, 0x20,
		// cmp word ptr [r8+0x38], 0x23; jne fail
		0x66, 0x41, 0x83, 0x78, 0x38, 0x23,
		0x75, 0x18,
		// mov rdx, [r8+0xc8] (R10); mov [r8+0xf8], rdx (Rip)
		0x49, 0x8b, 0x90, 0xc8, 0x00, 0x00, 0x00,
		0x49, 0x89, 0x90, 0xf8, 0x00, 0x00, 0x00,
		// mov word ptr [r8+0x38], 0x33
		0x66, 0x41, 0xc7, 0x40, 0x38, 0x33, 0x00,
		// xor eax, eax; ret
		0x31, 0xc0, 0xc3,
		// fail: mov eax, 1; ret
		0xb8, 0x01, 0x00, 0x00, 0x00, 0xc3,
	]));
	// Resume target returns 0x5a.
	mem.writeBytes(resumeAddr, new Uint8Array([0xb8, 0x5a, 0x00, 0x00, 0x00, 0xc3]));

	// Set up stack inside TEB64 [StackLimit..StackBase] with return address inside base+0x1050 (covered by RF)
	const stack = mem.heapAlloc(0x4000, true);
	const S = (stack + 0x2000) >>> 0;
	const gs = Number((cpu.gsBase ?? 0n) & 0xffff_ffffn) >>> 0;
	if (gs !== 0) {
		mem.writeU64(gs + 0x08, BigInt(stack + 0x4000));
		mem.writeU64(gs + 0x10, BigInt(stack));
	}
	mem.writeU64(S + 0x28, BigInt(base + 0x1050)); // caller frame inside RF
	mem.writeU64(S - 8, BigInt(base + 0x1050)); // leaf return address on top of RSP

	cpu.rsp = BigInt(S - 8);
	cpu.r10 = BigInt(resumeAddr);
	cpu.engine.cs = 0x23;
	cpu.rip = 0x0060_0000n;
	const handled = await win32.dispatchException64(cpu, 0xc000_0005, 0x0060_0000, 8n, 2, 0x0060_0000n);
	assert.equal(handled, true);
	assert.equal(cpu.rip, BigInt(resumeAddr));
	assert.equal(cpu.engine.cs, 0x33);
});
