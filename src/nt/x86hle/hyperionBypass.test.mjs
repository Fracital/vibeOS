import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			const parentDir = context.parentURL ? path.dirname(fileURLToPath(context.parentURL)) : process.cwd();
			const candidate = path.resolve(parentDir, specifier);
			if (fs.existsSync(candidate + '.ts')) return next(specifier + '.ts', context);
			if (fs.existsSync(path.join(candidate, 'index.ts'))) return next(specifier + '/index.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory, PEB_ADDR } = await import('./memory.ts');
const { HleImportRegistry, ModuleLoader } = await import('./peLoader.ts');
const { X64HleCpu } = await import('./x64Hle.ts');
const {
	BLOCKED_VM_VENDOR_STRINGS,
	GUEST_FILETIME_BASE,
	GUEST_QPC_FREQUENCY,
	SPOOFED_CPU_VENDOR,
	StableClockSpoofer,
	getSpoofedSmbiosTable,
	guestQpcTicks,
	guestTscTicks,
	isSuspiciousProcessName,
	sanitizeRegistryString,
	spoofedCpuid,
} = await import('./antiVm.ts');
const {
	HYPERION_COMPANION_DLLS,
	HYPERION_CRASH_RVA,
	HYPERION_KERNEL32_HASH,
	HYPERION_NTDLL_HASH,
	dispatchDirectSyscall64,
	extractPe64ExportNames,
	fnv1aHyperion,
	installCompanionSystemModules64,
	installSyntheticSystemModules64,
	neutralizeHyperionCrashSite,
} = await import('./hyperionBypass.ts');

test('1. Hyperion 64-bit FNV-1a matches kernel32.dll and ntdll.dll targets', () => {
	assert.equal(fnv1aHyperion('kernel32.dll'), HYPERION_KERNEL32_HASH);
	assert.equal(fnv1aHyperion('KERNEL32.DLL'), HYPERION_KERNEL32_HASH);
	assert.equal(fnv1aHyperion('ntdll.dll'), HYPERION_NTDLL_HASH);
});

test('2. In-memory PE32+ ntdll.dll and kernel32.dll synthesize valid exports and Zw* syscall stubs', () => {
	const mem = new GuestMemory(32, 128);
	const imports = new HleImportRegistry();
	const loader = new ModuleLoader(mem, imports);
	const paths = new Map();

	const sys = installSyntheticSystemModules64(loader, imports, paths);
	assert.ok(sys.ntdllBase > 0, 'ntdll.dll should load in memory');
	assert.ok(sys.kernel32Base > 0, 'kernel32.dll should load in memory');
	assert.equal(paths.get(sys.ntdllBase), 'C:\\Windows\\System32\\ntdll.dll');
	assert.equal(paths.get(sys.kernel32Base), 'C:\\Windows\\System32\\kernel32.dll');

	// Verify ZwQuerySystemInformation has a real Windows x64 syscall stub:
	// 4c 8b d1 b8 <ssn:u32> 0f 05 c3
	const ssn = sys.zwNameToSsn.get('ZwQuerySystemInformation');
	assert.ok(ssn !== undefined && ssn >= 0, 'ZwQuerySystemInformation should have an SSN');
	const ntdllMod = loader.modulesByName.get('ntdll.dll');
	assert.ok(ntdllMod, 'ntdll.dll should be registered in ModuleLoader');
	const fnAddr = ntdllMod.exports.byName.get('ZwQuerySystemInformation');
	assert.ok(fnAddr !== undefined && fnAddr > sys.ntdllBase, 'ZwQuerySystemInformation export should resolve');
	assert.equal(mem.readU8(fnAddr + 0), 0x4c);
	assert.equal(mem.readU8(fnAddr + 1), 0x8b);
	assert.equal(mem.readU8(fnAddr + 2), 0xd1);
	assert.equal(mem.readU8(fnAddr + 3), 0xb8);
	assert.equal(mem.readU32(fnAddr + 4), ssn);
	assert.equal(mem.readU8(fnAddr + 8), 0x0f);
	assert.equal(mem.readU8(fnAddr + 9), 0x05);
	assert.equal(mem.readU8(fnAddr + 10), 0xc3);
});

test('3. neutralizeHyperionCrashSite patches null-call trap in RAM without disturbing other bytes', () => {
	const mem = new GuestMemory(32, 64);
	const fakeDllBase = 0x0020_0000;
	const site = fakeDllBase + HYPERION_CRASH_RVA;
	mem.writeBytes(site - 2, new Uint8Array([0xaa, 0xbb, 0x41, 0xff, 0xd7, 0xcc]));
	assert.equal(neutralizeHyperionCrashSite(mem, fakeDllBase), true);
	assert.equal(mem.readU8(site - 2), 0xaa);
	assert.equal(mem.readU8(site - 1), 0xbb);
	assert.equal(mem.readU8(site + 0), 0x90);
	assert.equal(mem.readU8(site + 1), 0x90);
	assert.equal(mem.readU8(site + 2), 0x90);
	assert.equal(mem.readU8(site + 3), 0xcc);
});

test('4. Direct x64 SYSCALL dispatch handles ZwQuerySystemInformation, ZwAllocateVirtualMemory, ZwQueryInformationProcess, and ZwTerminateProcess', () => {
	const mem = new GuestMemory(32, 128);
	const imports = new HleImportRegistry();
	const loader = new ModuleLoader(mem, imports);
	const sys = installSyntheticSystemModules64(loader, imports, new Map());
	const x64 = new X64HleCpu(mem);
	const clock = new StableClockSpoofer();
	const log = [];

	// Write SYSCALL (0F 05) at 0x10000
	mem.writeBytes(0x10000, new Uint8Array([0x0f, 0x05]));

	// 4a. ZwQuerySystemInformation(0x67 = SystemCodeIntegrityInformation)
	const ciBuf = mem.heapAlloc(16, true);
	const retLenBuf = mem.heapAlloc(8, true);
	x64.rip = 0x10000n;
	x64.rax = BigInt(sys.zwNameToSsn.get('ZwQuerySystemInformation'));
	x64.r10 = 0x67n;
	x64.rdx = BigInt(ciBuf);
	x64.r8 = 8n;
	x64.r9 = BigInt(retLenBuf);
	assert.equal(dispatchDirectSyscall64(x64, mem, sys.ssnToZwName, clock, log), true);
	assert.equal(x64.rax, 0n);
	assert.equal(x64.rip, 0x10002n);
	assert.equal(mem.readU32(ciBuf + 4), 1);
	assert.equal(mem.readU32(retLenBuf), 8);

	// 4b. ZwAllocateVirtualMemory
	const pBase = mem.heapAlloc(8, true);
	const pSize = mem.heapAlloc(8, true);
	mem.writeU64(pBase, 0n);
	mem.writeU64(pSize, 0x2000n);
	x64.rip = 0x10000n;
	x64.rax = BigInt(sys.zwNameToSsn.get('ZwAllocateVirtualMemory'));
	x64.r10 = 0xffff_ffff_ffff_ffffn;
	x64.rdx = BigInt(pBase);
	x64.r8 = 0n;
	x64.r9 = BigInt(pSize);
	assert.equal(dispatchDirectSyscall64(x64, mem, sys.ssnToZwName, clock, log), true);
	assert.equal(x64.rax, 0n);
	assert.ok(mem.readU64(pBase) > 0n, 'Allocated virtual memory base should be non-zero');

	// 4c. ZwQueryInformationProcess(ProcessDebugObjectHandle = 0x1e) -> STATUS_PORT_NOT_SET
	const dbgBuf = mem.heapAlloc(8, true);
	x64.rip = 0x10000n;
	x64.rax = BigInt(sys.zwNameToSsn.get('ZwQueryInformationProcess'));
	x64.r10 = 0xffff_ffff_ffff_ffffn;
	x64.rdx = 0x1en;
	x64.r8 = BigInt(dbgBuf);
	x64.r9 = 8n;
	assert.equal(dispatchDirectSyscall64(x64, mem, sys.ssnToZwName, clock, log), true);
	assert.equal(x64.rax, 0xc000_0353n);

	// 4d. ZwTerminateProcess neutralized
	x64.rip = 0x10000n;
	x64.rax = BigInt(sys.zwNameToSsn.get('ZwTerminateProcess'));
	x64.r10 = 0xffff_ffff_ffff_ffffn;
	x64.rdx = 0xc000_00bbn;
	assert.equal(dispatchDirectSyscall64(x64, mem, sys.ssnToZwName, clock, log), true);
	assert.equal(x64.rax, 0n);
	assert.equal(x64.halted, false);
});

test('5. Anti-VM CPUID, SMBIOS, clock, registry, and process probes are boring and stable', () => {
	const leaf0a = spoofedCpuid(0, 0);
	const leaf0b = spoofedCpuid(0, 0);
	assert.deepEqual(leaf0a, leaf0b, 'CPUID leaf 0 must be stable across consecutive calls');
	const vendor = Buffer.alloc(12);
	vendor.writeUInt32LE(leaf0a.ebx, 0);
	vendor.writeUInt32LE(leaf0a.edx, 4);
	vendor.writeUInt32LE(leaf0a.ecx, 8);
	assert.equal(vendor.toString('ascii'), SPOOFED_CPU_VENDOR);

	const leaf1 = spoofedCpuid(1, 0);
	assert.equal((leaf1.ecx >>> 31) & 1, 0, 'Hypervisor present bit (ECX[31]) must be 0');

	const hvLeaf = spoofedCpuid(0x4000_0000, 0);
	assert.deepEqual(hvLeaf, { eax: 0, ebx: 0, ecx: 0, edx: 0 }, 'Hypervisor leaf 0x40000000 must be zeroed');

	const smbios = getSpoofedSmbiosTable();
	const smbiosAscii = Buffer.from(smbios).toString('latin1');
	assert.ok(smbiosAscii.includes('American Megatrends Inc.'));
	assert.ok(smbiosAscii.includes('PRIME Z690-A'));
	for (const bad of BLOCKED_VM_VENDOR_STRINGS) {
		assert.ok(!smbiosAscii.includes(bad), `SMBIOS must not contain ${bad}`);
	}

	const clock = new StableClockSpoofer();
	const t1 = clock.nextTsc();
	const t2 = clock.nextTsc();
	assert.ok(t2 > t1 && t2 - t1 < 1000n, 'TSC delta must be positive and bare-metal small');

	assert.equal(isSuspiciousProcessName('vboxservice.exe'), true);
	assert.equal(isSuspiciousProcessName('x64dbg.exe'), true);
	assert.equal(isSuspiciousProcessName('explorer.exe'), false);
	assert.equal(sanitizeRegistryString('VMware Virtual SATA'), 'ASUS Virtual SATA');
});

test('6. X64HleCpu enables X64WasmJit by default and achieves exact parity on hot loop', () => {
	const mem = new GuestMemory(16, 64);
	const cpu = new X64HleCpu(mem);
	assert.equal(cpu.jitEnabled, true);
	// dec rcx; jnz -5; int3
	mem.writeBytes(0x10000, new Uint8Array([0x48, 0xff, 0xc9, 0x75, 0xfb, 0xcc]));
	cpu.rip = 0x10000n;
	cpu.rcx = 50_000n;
	let steps = 0;
	while (steps < 200_000) {
		const b = cpu.runBurst(50_000);
		if (b > 0) {
			steps += b;
			continue;
		}
		const res = cpu.step();
		steps++;
		if (res.kind !== 'ok') break;
	}
	assert.equal(cpu.rcx, 0n);
	assert.ok(cpu.engine.jit.getStats().jitInstructions > 90_000, 'Hot loop should execute inside X64WasmJit');
});

test('7. SMSW reports CR0.PG=1 in Long Mode so conditional stack-align branch stays 16-byte aligned across call + movdqa', () => {
	const mem = new GuestMemory(16, 64);
	const cpu = new X64HleCpu(mem);
	// Reproduces the Hyperion SMSW/CR0.PG check at 0xac1a3d2 -> 0xac1a4f4 -> 0xab75161:
	//   0x10000: smsw rdx                    ; 48 0f 01 e2
	//   0x10004: mov r8d, 0x80000000         ; 41 b8 00 00 00 80
	//   0x1000a: test edx, r8d               ; 44 85 c2
	//   0x1000d: jnz +2                      ; 75 02 (skips pop r8 when CR0.PG == 1)
	//   0x1000f: pop r8                      ; 41 58 (stack-corrupting trap if CR0.PG == 0)
	//   0x10011: call callee (+1)            ; e8 01 00 00 00
	//   0x10016: int3                        ; cc
	//   callee (0x10017):
	//   0x10017: push rbp                    ; 55
	//   0x10018: mov rbp, rsp                ; 48 89 e5
	//   0x1001b: sub rsp, 0x20               ; 48 83 ec 20
	//   0x1001f: movdqa [rbp - 0x10], xmm0   ; 66 0f 7f 45 f0 (faults #GP(0) if misaligned!)
	//   0x10024: add rsp, 0x20               ; 48 83 c4 20
	//   0x10028: pop rbp                     ; 5d
	//   0x10029: ret                         ; c3
	const code = new Uint8Array([
		0x48, 0x0f, 0x01, 0xe2,
		0x41, 0xb8, 0x00, 0x00, 0x00, 0x80,
		0x44, 0x85, 0xc2,
		0x75, 0x02,
		0x41, 0x58,
		0xe8, 0x01, 0x00, 0x00, 0x00,
		0xcc,
		// callee:
		0x55,
		0x48, 0x89, 0xe5,
		0x48, 0x83, 0xec, 0x20,
		0x66, 0x0f, 0x7f, 0x45, 0xf0,
		0x48, 0x83, 0xc4, 0x20,
		0x5d,
		0xc3,
	]);
	mem.writeBytes(0x10000, code);
	cpu.rip = 0x10000n;
	cpu.rsp = 0x1f_0000n; // 16-byte aligned before call
	let steps = 0;
	let hitInt3 = false;
	while (steps < 100) {
		const res = cpu.step();
		steps++;
		if (res.kind === 'int3') {
			hitInt3 = true;
			break;
		}
		assert.equal(res.kind, 'ok');
	}
	assert.equal(hitInt3, true, 'Should execute aligned movdqa without #GP(0) and reach int3');
	assert.equal(cpu.rdx, 0x8005_0033n, 'SMSW rdx must report CR0.PG (bit 31) set');
	assert.equal(cpu.rsp, 0x1f_0000n, 'RSP must remain 16-byte aligned');
});

test('8. Companion system DLLs synthesize valid export tables and ZwCreateSection/ZwMapViewOfSection map writable views', () => {
	const mem = new GuestMemory(64, 256);
	const imports = new HleImportRegistry();
	const loader = new ModuleLoader(mem, imports);
	const paths = new Map();
	const sys = installSyntheticSystemModules64(loader, imports, paths);
	const reports = installCompanionSystemModules64(loader, imports, paths);
	assert.equal(reports.length, HYPERION_COMPANION_DLLS.length);
	for (const dll of HYPERION_COMPANION_DLLS) {
		assert.ok(loader.modulesByName.has(dll), `${dll} should be loaded in memory`);
	}
	// Verify RtlGetExtendedContextLength is exported from ntdll.dll
	const ntdllMod = loader.modulesByName.get('ntdll.dll');
	assert.ok(ntdllMod?.exports.byName.has('RtlGetExtendedContextLength'), 'ntdll.dll must export RtlGetExtendedContextLength');

	// Verify ZwCreateSection + ZwMapViewOfSection allocate a valid mapped view
	const x64 = new X64HleCpu(mem);
	const clock = new StableClockSpoofer();
	mem.writeBytes(0x10000, new Uint8Array([0x0f, 0x05]));
	const pSecHandle = mem.heapAlloc(8, true);
	const pMaxSize = mem.heapAlloc(8, true);
	mem.writeU64(pMaxSize, 0x30000n);
	x64.rip = 0x10000n;
	x64.rax = BigInt(sys.zwNameToSsn.get('ZwCreateSection'));
	x64.r10 = BigInt(pSecHandle);
	x64.rdx = 0xf001fn;
	x64.r8 = 0n;
	x64.r9 = BigInt(pMaxSize);
	assert.equal(dispatchDirectSyscall64(x64, mem, sys.ssnToZwName, clock), true);
	assert.equal(x64.rax, 0n);
	assert.ok(mem.readU64(pSecHandle) > 0n, 'ZwCreateSection must return non-zero handle');

	const pViewBase = mem.heapAlloc(8, true);
	x64.rip = 0x10000n;
	x64.rax = BigInt(sys.zwNameToSsn.get('ZwMapViewOfSection'));
	x64.r10 = mem.readU64(pSecHandle);
	x64.rdx = 0xffff_ffff_ffff_ffffn;
	x64.r8 = BigInt(pViewBase);
	x64.r9 = 0n;
	assert.equal(dispatchDirectSyscall64(x64, mem, sys.ssnToZwName, clock), true);
	assert.equal(x64.rax, 0n);
	const mappedBase = Number(mem.readU64(pViewBase) & 0xffff_ffffn) >>> 0;
	assert.ok(mappedBase >= 0x0080_0000, 'ZwMapViewOfSection must write non-zero mapped base');
	mem.writeU8(mappedBase + 0x2fffe, 0xa2);
	assert.equal(mem.readU8(mappedBase + 0x2fffe), 0xa2);
});

test('9. X64HleCpu GDT validates 0x08/0x10/0x23/0x2B segment loads, faults #GP on out-of-range selector, and round-trips TR', () => {
	const mem = new GuestMemory(16, 64);
	const cpu = new X64HleCpu(mem);
	assert.ok(cpu.engine.gdtr.base > 0n, 'GDTR base must be initialized');
	assert.equal(cpu.engine.gdtr.limit, 95, 'GDTR limit must cover 12 entries (96 - 1)');
	assert.equal(cpu.engine.tr.selector, 0x40, 'TR selector must be initialized to 0x40 (KGDT64_SYS_TSS)');

	// Program at 0x10000:
	//   mov ax, 0x10          ; 66 b8 10 00
	//   mov ds, ax            ; 8e d8
	//   mov es, ax            ; 8e c0
	//   str bx                ; 66 0f 00 cb (reads TR selector into BX)
	//   int3                  ; cc
	mem.writeBytes(0x10000, new Uint8Array([
		0x66, 0xb8, 0x10, 0x00,
		0x8e, 0xd8,
		0x8e, 0xc0,
		0x66, 0x0f, 0x00, 0xcb,
		0xcc,
	]));
	cpu.rip = 0x10000n;
	cpu.jitEnabled = false;
	for (let i = 0; i < 10; i++) {
		const r = cpu.step();
		if (r.kind === 'int3') break;
	}
	assert.equal(cpu.engine.ds, 0x10, 'DS should load flat data selector 0x10 without faulting');
	assert.equal(cpu.engine.es, 0x10, 'ES should load flat data selector 0x10 without faulting');
	assert.equal(Number(cpu.rbx & 0xffffn), 0x40, 'STR must round-trip TR selector 0x40');

	// Verify code segment 0x08 descriptor has L=1, D=0, Present=1
	const csDesc = mem.readU64(Number(cpu.engine.gdtr.base) + 0x08);
	assert.equal((csDesc >> 53n) & 1n, 1n, 'CS 0x08 must have L=1 (64-bit long mode)');
	assert.equal((csDesc >> 54n) & 1n, 0n, 'CS 0x08 must have D=0');
	assert.equal((csDesc >> 47n) & 1n, 1n, 'CS 0x08 must be Present');

	// Verify Windows x64 user 32-bit compat code segment 0x20/0x23 has D=1, L=0, Present=1, DPL=3, code=1
	const cmDesc = mem.readU64(Number(cpu.engine.gdtr.base) + 0x20);
	assert.equal((cmDesc >> 43n) & 1n, 1n, 'CS 0x20 must be executable code');
	assert.equal((cmDesc >> 44n) & 1n, 1n, 'CS 0x20 must be non-system descriptor');
	assert.equal((cmDesc >> 45n) & 3n, 3n, 'CS 0x20 must have DPL=3');
	assert.equal((cmDesc >> 47n) & 1n, 1n, 'CS 0x20 must be Present');
	assert.equal((cmDesc >> 53n) & 1n, 0n, 'CS 0x20 must have L=0 (compat mode)');
	assert.equal((cmDesc >> 54n) & 1n, 1n, 'CS 0x20 must have D=1 (32-bit default)');

	// Verify far jump to selector 0x23 (67 ff 2a = jmp far fword ptr [edx]) succeeds
	mem.writeU32(0x10200, 0x10210);
	mem.writeU16(0x10204, 0x23);
	mem.writeBytes(0x10210, new Uint8Array([0xcc]));
	mem.writeBytes(0x10180, new Uint8Array([0x67, 0xff, 0x2a]));
	cpu.rdx = 0x10200n;
	cpu.rip = 0x10180n;
	cpu.step();
	assert.equal(cpu.engine.cs, 0x23, 'far jmp to 0x23 must load CS=0x23');
	assert.equal(cpu.rip, 0x10210n, 'far jmp to 0x23 must transfer RIP to target');

	// Out-of-range selector 0x80 (past gdtr.limit=95) must raise #GP(0x80)
	mem.writeBytes(0x10100, new Uint8Array([0x66, 0xb8, 0x80, 0x00, 0x8e, 0xd8]));
	cpu.rip = 0x10100n;
	cpu.step(); // mov ax, 0x80
	assert.throws(() => cpu.step(), /x64 fault #13 \(err=128\)/, 'Out-of-range selector must raise #GP(0x80)');
});

test('10. ZwQuerySystemInformation(0x4c) serves SMBIOS RSMB table and ZwRaiseHardError never returns to caller', () => {
	const mem = new GuestMemory(32, 128);
	const imports = new HleImportRegistry();
	const loader = new ModuleLoader(mem, imports);
	const sys = installSyntheticSystemModules64(loader, imports, new Map());
	const x64 = new X64HleCpu(mem);
	const clock = new StableClockSpoofer();
	mem.writeBytes(0x10000, new Uint8Array([0x0f, 0x05]));

	// Probe size with 16-byte SYSTEM_FIRMWARE_TABLE_INFORMATION header ('RSMB', Action=1)
	const reqBuf = mem.heapAlloc(512, true);
	const retLen = mem.heapAlloc(8, true);
	mem.writeU32(reqBuf + 0, 0x5253_4d42); // 'RSMB'
	mem.writeU32(reqBuf + 4, 1); // SystemFirmwareTable_Get
	x64.rip = 0x10000n;
	x64.rax = BigInt(sys.zwNameToSsn.get('ZwQuerySystemInformation'));
	x64.r10 = 0x4cn;
	x64.rdx = BigInt(reqBuf);
	x64.r8 = 16n;
	x64.r9 = BigInt(retLen);
	assert.equal(dispatchDirectSyscall64(x64, mem, sys.ssnToZwName, clock), true);
	assert.equal(x64.rax, 0xc000_0023n, 'Small buffer must return STATUS_BUFFER_TOO_SMALL');
	const needed = mem.readU32(retLen);
	assert.ok(needed > 16 && needed <= 512, 'ReturnLength must include 16-byte header + SMBIOS payload');

	// Second call with full buffer succeeds and copies SMBIOS payload
	x64.rip = 0x10000n;
	x64.rax = BigInt(sys.zwNameToSsn.get('ZwQuerySystemInformation'));
	x64.r10 = 0x4cn;
	x64.rdx = BigInt(reqBuf);
	x64.r8 = BigInt(needed);
	x64.r9 = BigInt(retLen);
	assert.equal(dispatchDirectSyscall64(x64, mem, sys.ssnToZwName, clock), true);
	assert.equal(x64.rax, 0n);
	const smbiosStr = Buffer.from(mem.readBytes(reqBuf + 16, needed - 16)).toString('latin1');
	assert.ok(smbiosStr.includes('American Megatrends Inc.'));

	// ZwRaiseHardError must halt and throw instead of returning to caller
	x64.rip = 0x10000n;
	x64.rax = BigInt(sys.zwNameToSsn.get('ZwRaiseHardError'));
	x64.r10 = 0x5000_0018n;
	x64.rdx = 0n;
	x64.r8 = 0n;
	x64.r9 = 0n;
	assert.throws(
		() => dispatchDirectSyscall64(x64, mem, sys.ssnToZwName, clock),
		/Guest ZwRaiseHardError\(0x50000018\)/,
	);
	assert.equal(x64.halted, true);
});

test('11. Shared GuestTimeline unifies ZwQueryPerformanceCounter, ZwQuerySystemTime, and x64 RDTSC/RDTSCP', () => {
	const mem = new GuestMemory(32, 128);
	const imports = new HleImportRegistry();
	const loader = new ModuleLoader(mem, imports);
	const sys = installSyntheticSystemModules64(loader, imports, new Map());
	const x64 = new X64HleCpu(mem);
	x64.jitEnabled = false;
	const clock = new StableClockSpoofer();

	// Execute RDTSC (0F 31) and verify it reads guestTscTicks() = guestQpcTicks() * 240n
	mem.writeBytes(0x10000, new Uint8Array([0x0f, 0x31, 0x0f, 0x01, 0xf9, 0x0f, 0x05]));
	x64.rip = 0x10000n;
	assert.equal(x64.step().kind, 'ok');
	const tsc1 = (x64.rdx << 32n) | (x64.rax & 0xffff_ffffn);
	assert.equal(tsc1, guestTscTicks());
	assert.equal(tsc1, guestQpcTicks() * 240n);

	// Execute RDTSCP (0F 01 F9) and verify monotonic advance and RCX=0
	x64.rcx = 0xdeadbeefn;
	assert.equal(x64.step().kind, 'ok');
	const tsc2 = (x64.rdx << 32n) | (x64.rax & 0xffff_ffffn);
	assert.ok(tsc2 > tsc1, 'consecutive RDTSCP must advance monotonically');
	assert.equal(tsc2, guestTscTicks());
	assert.equal(x64.rcx, 0n);

	// ZwQueryPerformanceCounter returns shared guestQpcTicks() and 10 MHz GUEST_QPC_FREQUENCY
	const pCnt = mem.heapAlloc(16, true);
	const pFreq = mem.heapAlloc(16, true);
	x64.rip = 0x10005n;
	x64.rax = BigInt(sys.zwNameToSsn.get('ZwQueryPerformanceCounter'));
	x64.r10 = BigInt(pCnt);
	x64.rdx = BigInt(pFreq);
	assert.equal(dispatchDirectSyscall64(x64, mem, sys.ssnToZwName, clock), true);
	const qpcVal = mem.readU64(pCnt);
	const freqVal = mem.readU64(pFreq);
	assert.equal(freqVal, GUEST_QPC_FREQUENCY);
	assert.equal(freqVal, 10_000_000n);
	assert.equal(qpcVal, guestQpcTicks());
	assert.ok(qpcVal * 240n > tsc2, 'ZwQueryPerformanceCounter must advance the same timeline as RDTSC');

	// ZwQuerySystemTime uses GUEST_FILETIME_BASE + guestQpcTicks() * 100n
	const pTime = mem.heapAlloc(16, true);
	x64.rip = 0x10005n;
	x64.rax = BigInt(sys.zwNameToSsn.get('ZwQuerySystemTime'));
	x64.r10 = BigInt(pTime);
	assert.equal(dispatchDirectSyscall64(x64, mem, sys.ssnToZwName, clock), true);
	assert.equal(mem.readU64(pTime), GUEST_FILETIME_BASE + guestQpcTicks() * 100n);
});
