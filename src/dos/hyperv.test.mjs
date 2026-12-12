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

const { VibeDosMachine } = await import('./vibeDos.ts');
const { DosMemory, MAX_MEMORY_MB } = await import('./memory.ts');
const {
	DEFAULT_HV_APIC_FREQ_HZ,
	DEFAULT_HV_TSC_FREQ_HZ,
	HV_CPUID_ENLIGHTMENT_INFO,
	HV_CPUID_FEATURES,
	HV_CPUID_IMPLEMENT_LIMITS,
	HV_CPUID_INTERFACE,
	HV_CPUID_VENDOR_AND_MAX_FUNCTIONS,
	HV_CPUID_VERSION,
	HV_INTERFACE_EAX,
	HV_MISC_FREQUENCY_REGS_AVAILABLE,
	HV_MISC_GPUP_PARAVIRT,
	HV_PRIV_ACCESS_FREQUENCY_REGS,
	HV_PRIV_APIC_ACCESS,
	HV_PRIV_HYPERCALL,
	HV_PRIV_REFERENCE_TSC,
	HV_PRIV_SYNTHETIC_TIMERS,
	HV_PRIV_TIME_REF_COUNT,
	HV_PRIV_VP_INDEX,
	HV_REC_APIC_ACCESS_MSRS,
	HV_REC_EX_PROCESSOR_MASKS,
	HV_REC_NO_NONARCH_CORE_SHARING,
	HV_REC_RELAXED_TIMING,
	HV_VENDOR_EBX,
	HV_VENDOR_ECX,
	HV_VENDOR_EDX,
	HV_X64_MSR_APIC_ASSIST_PAGE,
	HV_X64_MSR_APIC_FREQUENCY,
	HV_X64_MSR_EOI,
	HV_X64_MSR_GUEST_OS_ID,
	HV_X64_MSR_HYPERCALL,
	HV_X64_MSR_ICR,
	HV_X64_MSR_REFERENCE_TSC,
	HV_X64_MSR_TIME_REF_COUNT,
	HV_X64_MSR_TPR,
	HV_X64_MSR_TSC_FREQUENCY,
	HV_X64_MSR_STIMER0_CONFIG,
	HV_X64_MSR_STIMER0_COUNT,
	HV_X64_MSR_VP_INDEX,
} = await import('./hyperv.ts');

function runCpuid(machine, cpu, leaf) {
	const codeAddr = 0x1000;
	const b0 = leaf & 0xFF;
	const b1 = (leaf >>> 8) & 0xFF;
	const b2 = (leaf >>> 16) & 0xFF;
	const b3 = (leaf >>> 24) & 0xFF;
	// 66 B8 imm32 (mov eax, leaf); 0F A2 (cpuid); F4 (hlt)
	const code = [0x66, 0xB8, b0, b1, b2, b3, 0x0F, 0xA2, 0xF4];
	for (let i = 0; i < code.length; i++) machine.memory.write8(codeAddr + i, code[i]);
	cpu.halted = false;
	cpu.cs = 0;
	cpu.ip = codeAddr;
	cpu.run(10);
	return { eax: cpu.eax >>> 0, ebx: cpu.ebx >>> 0, ecx: cpu.ecx >>> 0, edx: cpu.edx >>> 0 };
}

function runRdmsr(machine, cpu, msrId) {
	const codeAddr = 0x1020;
	// 0F 32 (rdmsr); F4 (hlt)
	machine.memory.write8(codeAddr + 0, 0x0F);
	machine.memory.write8(codeAddr + 1, 0x32);
	machine.memory.write8(codeAddr + 2, 0xF4);
	cpu.halted = false;
	cpu.ecx = msrId >>> 0;
	cpu.cs = 0;
	cpu.ip = codeAddr;
	cpu.run(10);
	return { lo: cpu.eax >>> 0, hi: cpu.edx >>> 0 };
}

function runWrmsr(machine, cpu, msrId, lo, hi) {
	const codeAddr = 0x1040;
	// 0F 30 (wrmsr); F4 (hlt)
	machine.memory.write8(codeAddr + 0, 0x0F);
	machine.memory.write8(codeAddr + 1, 0x30);
	machine.memory.write8(codeAddr + 2, 0xF4);
	cpu.halted = false;
	cpu.ecx = msrId >>> 0;
	cpu.eax = lo >>> 0;
	cpu.edx = hi >>> 0;
	cpu.cs = 0;
	cpu.ip = codeAddr;
	cpu.run(10);
}

function wordsToAscii(words) {
	let s = '';
	for (const w of words) {
		for (let i = 0; i < 4; i++) {
			const c = (w >>> (i * 8)) & 0xFF;
			if (c !== 0) s += String.fromCharCode(c);
		}
	}
	return s;
}

test('Hyper-V CPUID leaves 0x40000000..0x40000005 report TLFS enlightenments and GPU-P', () => {
	const vm = new VibeDosMachine({ cpuCount: 4 });

	// Leaf 0x40000000: max leaf + "Microsoft Hv"
	const l0 = runCpuid(vm, vm.cpu, HV_CPUID_VENDOR_AND_MAX_FUNCTIONS);
	assert.equal(l0.eax, HV_CPUID_IMPLEMENT_LIMITS);
	assert.equal(l0.ebx, HV_VENDOR_EBX);
	assert.equal(l0.ecx, HV_VENDOR_ECX);
	assert.equal(l0.edx, HV_VENDOR_EDX);
	assert.equal(wordsToAscii([l0.ebx, l0.ecx, l0.edx]), 'Microsoft Hv');

	// Leaf 0x40000001: "Hv#1"
	const l1 = runCpuid(vm, vm.cpu, HV_CPUID_INTERFACE);
	assert.equal(l1.eax, HV_INTERFACE_EAX);
	assert.equal(wordsToAscii([l1.eax]), 'Hv#1');

	// Leaf 0x40000002: Hypervisor version
	const l2 = runCpuid(vm, vm.cpu, HV_CPUID_VERSION);
	assert.equal(l2.eax, 2600);
	assert.equal(l2.ebx, 0x000A0000);

	// Leaf 0x40000003: Features + GPU-P paravirt capability
	const l3 = runCpuid(vm, vm.cpu, HV_CPUID_FEATURES);
	assert.notEqual(l3.eax & HV_PRIV_TIME_REF_COUNT, 0);
	assert.notEqual(l3.eax & HV_PRIV_APIC_ACCESS, 0);
	assert.notEqual(l3.eax & HV_PRIV_VP_INDEX, 0);
	assert.notEqual(l3.eax & HV_PRIV_REFERENCE_TSC, 0);
	assert.notEqual(l3.eax & HV_PRIV_HYPERCALL, 0);
	assert.notEqual(l3.eax & HV_PRIV_SYNTHETIC_TIMERS, 0);
	assert.notEqual(l3.eax & HV_PRIV_ACCESS_FREQUENCY_REGS, 0, 'EAX bit 11 AccessFrequencyRegs must be set');
	assert.notEqual(l3.edx & HV_MISC_FREQUENCY_REGS_AVAILABLE, 0, 'EDX bit 8 FrequencyRegsAvailable must be set');
	assert.notEqual(l3.edx & HV_MISC_GPUP_PARAVIRT, 0, 'GPU-P paravirt flag must be set');

	// Leaf 0x40000004: Enlightenment recommendations
	const l4 = runCpuid(vm, vm.cpu, HV_CPUID_ENLIGHTMENT_INFO);
	assert.notEqual(l4.eax & HV_REC_APIC_ACCESS_MSRS, 0);
	assert.notEqual(l4.eax & HV_REC_RELAXED_TIMING, 0);
	assert.notEqual(l4.eax & HV_REC_EX_PROCESSOR_MASKS, 0);
	assert.notEqual(l4.eax & HV_REC_NO_NONARCH_CORE_SHARING, 0);
	assert.ok(l4.ebx > 0, 'Spinlock retry count must be positive');

	// Leaf 0x40000005: Implementation limits
	const l5 = runCpuid(vm, vm.cpu, HV_CPUID_IMPLEMENT_LIMITS);
	assert.equal(l5.eax, 4);
	assert.equal(l5.ebx, 4);
});

test('Standard CPUID leaves stay stealthy real Intel hardware without VM giveaways', () => {
	const vm = new VibeDosMachine({ cpuCount: 2 });

	const std0 = runCpuid(vm, vm.cpu, 0);
	assert.equal(wordsToAscii([std0.ebx, std0.edx, std0.ecx]), 'GenuineIntel');

	const std1 = runCpuid(vm, vm.cpu, 1);
	assert.equal(std1.ecx & (1 << 31), 0, 'Leaf 1 ECX hypervisor-present bit must stay clear in stealth mode');

	const ext0 = runCpuid(vm, vm.cpu, 0x80000000);
	assert.ok(ext0.eax >= 0x80000004);

	const b2 = runCpuid(vm, vm.cpu, 0x80000002);
	const b3 = runCpuid(vm, vm.cpu, 0x80000003);
	const b4 = runCpuid(vm, vm.cpu, 0x80000004);
	const brand = wordsToAscii([
		b2.eax, b2.ebx, b2.ecx, b2.edx,
		b3.eax, b3.ebx, b3.ecx, b3.edx,
		b4.eax, b4.ebx, b4.ecx, b4.edx,
	]);
	assert.match(brand, /Intel\(R\)/);
	assert.doesNotMatch(brand, /QEMU|KVM|VirtualBox|VMware|Hyper-V|vibeDOS/i);
});

test('Hyper-V synthetic MSRs: TIME_REF_COUNT, VP_INDEX, EOI, TPR, GUEST_OS_ID, HYPERCALL', () => {
	const vm = new VibeDosMachine({ cpuCount: 2 });

	// GUEST_OS_ID and HYPERCALL read/write
	runWrmsr(vm, vm.cpu, HV_X64_MSR_GUEST_OS_ID, 0x12345678, 0x00010004);
	const osId = runRdmsr(vm, vm.cpu, HV_X64_MSR_GUEST_OS_ID);
	assert.equal(osId.lo, 0x12345678);
	assert.equal(osId.hi, 0x00010004);

	runWrmsr(vm, vm.cpu, HV_X64_MSR_HYPERCALL, 0x00100001, 0);
	const hc = runRdmsr(vm, vm.cpu, HV_X64_MSR_HYPERCALL);
	assert.equal(hc.lo, 0x00100001);
	assert.equal(hc.hi, 0);

	// VP_INDEX reports 0 on BSP and 1 on AP1
	const vp0 = runRdmsr(vm, vm.cpu, HV_X64_MSR_VP_INDEX);
	assert.equal(vp0.lo, 0);
	assert.equal(vp0.hi, 0);

	const vp1 = runRdmsr(vm, vm.apCpus[0], HV_X64_MSR_VP_INDEX);
	assert.equal(vp1.lo, 1);
	assert.equal(vp1.hi, 0);

	// TIME_REF_COUNT is strictly monotonic 100ns ticks
	const t1 = runRdmsr(vm, vm.cpu, HV_X64_MSR_TIME_REF_COUNT);
	const t2 = runRdmsr(vm, vm.cpu, HV_X64_MSR_TIME_REF_COUNT);
	const v1 = (BigInt(t1.hi) << 32n) | BigInt(t1.lo);
	const v2 = (BigInt(t2.hi) << 32n) | BigInt(t2.lo);
	assert.ok(v2 > v1, `Expected TIME_REF_COUNT to advance (${v1} -> ${v2})`);

	// HV_X64_MSR_EOI delivers EOI to Local APIC
	assert.equal(vm.hyperv.eoiCount, 0);
	runWrmsr(vm, vm.cpu, HV_X64_MSR_EOI, 0, 0);
	assert.equal(vm.hyperv.eoiCount, 1);

	// HV_X64_MSR_TPR updates and reads Local APIC TPR (0x080)
	runWrmsr(vm, vm.cpu, HV_X64_MSR_TPR, 0x40, 0);
	const tpr = runRdmsr(vm, vm.cpu, HV_X64_MSR_TPR);
	assert.equal(tpr.lo, 0x40);
	assert.equal(vm.apic.read32(0x080), 0x40);
});

test('Hyper-V frequency MSRs (TSC_FREQUENCY, APIC_FREQUENCY) and fast-path APIC/TSC pages', () => {
	const vm = new VibeDosMachine({ cpuCount: 2 });

	// HV_X64_MSR_TSC_FREQUENCY (0x40000022) and HV_X64_MSR_APIC_FREQUENCY (0x40000023)
	const tsc = runRdmsr(vm, vm.cpu, HV_X64_MSR_TSC_FREQUENCY);
	const apic = runRdmsr(vm, vm.cpu, HV_X64_MSR_APIC_FREQUENCY);
	assert.equal((BigInt(tsc.hi) << 32n) | BigInt(tsc.lo), DEFAULT_HV_TSC_FREQ_HZ);
	assert.equal((BigInt(apic.hi) << 32n) | BigInt(apic.lo), DEFAULT_HV_APIC_FREQ_HZ);

	// Writes to read-only frequency MSRs are ignored safely without faulting or mutating values
	runWrmsr(vm, vm.cpu, HV_X64_MSR_TSC_FREQUENCY, 0x11111111, 0x22222222);
	runWrmsr(vm, vm.cpu, HV_X64_MSR_APIC_FREQUENCY, 0x33333333, 0x44444444);
	assert.deepEqual(runRdmsr(vm, vm.cpu, HV_X64_MSR_TSC_FREQUENCY), tsc);
	assert.deepEqual(runRdmsr(vm, vm.cpu, HV_X64_MSR_APIC_FREQUENCY), apic);

	// HV_X64_MSR_ICR updates Local APIC ICR and echoes back on RDMSR
	runWrmsr(vm, vm.cpu, HV_X64_MSR_ICR, 0x00004041, 0x01000000);
	const icr = runRdmsr(vm, vm.cpu, HV_X64_MSR_ICR);
	assert.equal(icr.lo, 0x00004041);
	assert.equal(icr.hi, 0x01000000);

	// HV_X64_MSR_REFERENCE_TSC (0x40000021) populates guest TSC reference page
	const refTscGpa = 0x20000;
	runWrmsr(vm, vm.cpu, HV_X64_MSR_REFERENCE_TSC, refTscGpa | 1, 0);
	const refMsr = runRdmsr(vm, vm.cpu, HV_X64_MSR_REFERENCE_TSC);
	assert.equal(refMsr.lo, refTscGpa | 1);
	assert.equal(refMsr.hi, 0);
	assert.equal(vm.memory.readPhys32(refTscGpa), 1, 'TSC sequence must be non-zero when enabled');

	// HV_X64_MSR_APIC_ASSIST_PAGE (0x40000073) enables NoEOIRequired fast-path page
	const assistGpa = 0x21000;
	runWrmsr(vm, vm.cpu, HV_X64_MSR_APIC_ASSIST_PAGE, assistGpa | 1, 0);
	const assistMsr = runRdmsr(vm, vm.cpu, HV_X64_MSR_APIC_ASSIST_PAGE);
	assert.equal(assistMsr.lo, assistGpa | 1);
	assert.equal(assistMsr.hi, 0);
	assert.equal(vm.hvApicAssistPage.enabled, true);
	assert.equal(vm.hvApicAssistPage.armNoEoi(vm.memory.ram), true);
	assert.equal(vm.memory.readPhys32(assistGpa) & 1, 1);
	vm.memory.writePhys32(assistGpa, 0);
	assert.equal(vm.hvApicAssistPage.consumeEoiAssist(vm.memory.ram), true);
	assert.equal(vm.hvApicAssistPage.fastEoiCount, 1);

	// HV_X64_MSR_STIMER0_CONFIG (0x400000B0) and HV_X64_MSR_STIMER0_COUNT (0x400000B1)
	runWrmsr(vm, vm.cpu, HV_X64_MSR_STIMER0_CONFIG, 0x0001000B, 0);
	runWrmsr(vm, vm.cpu, HV_X64_MSR_STIMER0_COUNT, 0x00002710, 0);
	const stCfg = runRdmsr(vm, vm.cpu, HV_X64_MSR_STIMER0_CONFIG);
	const stCnt = runRdmsr(vm, vm.cpu, HV_X64_MSR_STIMER0_COUNT);
	assert.equal(stCfg.lo, 0x0001000B);
	assert.equal(stCfg.hi, 0);
	assert.equal(stCnt.lo, 0x00002710);
	assert.equal(stCnt.hi, 0);

	// ISA POST delay port 0x80 fast path
	vm.memory.out8(0x80, 0x55);
	assert.equal(vm.memory.in8(0x80), 0xFF);
});

test('DosMemory supports 512 MB / 1024 MB (up to 3584 MB) and BIOS INT 15h E820/E801/88h', () => {
	assert.equal(MAX_MEMORY_MB, 3584);

	for (const mb of [512, 1024]) {
		const vm = new VibeDosMachine({ memoryMb: mb });
		const expectedBytes = mb * 1024 * 1024;
		assert.equal(vm.memory.memoryMb, mb);
		assert.equal(vm.memory.ramSize, expectedBytes);

		// High physical RAM read/write and SMC JIT page tracking above 256 MB
		const highAddr = expectedBytes - 0x1000;
		vm.memory.writePhys32(highAddr, 0xCAFEBABE);
		assert.equal(vm.memory.readPhys32(highAddr), 0xCAFEBABE);
		vm.memory.markJitCodePage(highAddr, 64);
		assert.equal(vm.memory.jitCodePages[highAddr >>> 12], 1);

		// CMOS 0x34/0x35 (64 KiB blocks above 16 MiB)
		vm.memory.out8(0x70, 0x34);
		const cmosLo = vm.memory.in8(0x71);
		vm.memory.out8(0x70, 0x35);
		const cmosHi = vm.memory.in8(0x71);
		assert.equal((cmosHi << 8) | cmosLo, (mb - 16) * 16);

		// INT 15h AX=E801h
		const codeAddr = 0x2000;
		// CD 15 (int 15h); F4 (hlt)
		vm.memory.write8(codeAddr + 0, 0xCD);
		vm.memory.write8(codeAddr + 1, 0x15);
		vm.memory.write8(codeAddr + 2, 0xF4);

		vm.cpu.halted = false;
		vm.cpu.eax = 0xE801;
		vm.cpu.cs = 0;
		vm.cpu.ip = codeAddr;
		vm.cpu.run(20);
		assert.equal(vm.cpu.ax, 15 * 1024);
		assert.equal(vm.cpu.bx, (mb - 16) * 16);

		// INT 15h AH=88h (capped at 0xFC00)
		vm.cpu.halted = false;
		vm.cpu.eax = 0x8800;
		vm.cpu.cs = 0;
		vm.cpu.ip = codeAddr;
		vm.cpu.run(20);
		assert.equal(vm.cpu.ax, 0xFC00);

		// INT 15h AX=E820h walk all SMAP entries
		const smapBuf = 0x3000;
		const entries = [];
		let cont = 0;
		for (let i = 0; i < 8; i++) {
			vm.cpu.halted = false;
			vm.cpu.eax = 0xE820;
			vm.cpu.ebx = cont;
			vm.cpu.ecx = 20;
			vm.cpu.edx = 0x534D4150;
			vm.cpu.es = 0;
			vm.cpu.di = smapBuf;
			vm.cpu.cs = 0;
			vm.cpu.ip = codeAddr;
			vm.cpu.run(20);
			assert.equal(vm.cpu.eax >>> 0, 0x534D4150);
			const baseLo = vm.memory.readPhys32(smapBuf + 0);
			const baseHi = vm.memory.readPhys32(smapBuf + 4);
			const lenLo = vm.memory.readPhys32(smapBuf + 8);
			const lenHi = vm.memory.readPhys32(smapBuf + 12);
			const type = vm.memory.readPhys32(smapBuf + 16);
			entries.push({
				base: baseHi * 0x100000000 + baseLo,
				length: lenHi * 0x100000000 + lenLo,
				type,
			});
			cont = vm.cpu.ebx >>> 0;
			if (cont === 0) break;
		}
		assert.ok(entries.length >= 3);
		const highUsable = entries.find((e) => e.base === 0x100000 && e.type === 1);
		assert.ok(highUsable, 'Expected usable E820 region starting at 1 MiB');
		assert.equal(highUsable.length, expectedBytes - 0x100000);
		assert.ok(highUsable.base + highUsable.length <= 0xE0000000, 'Usable RAM must stay below 0xE0000000');
	}

	// requests above 3584 MB clamp (f8d37aa10); only non-positive sizes are rejected
	assert.throws(() => new DosMemory({ memoryMb: 0 }), /out of range/);
});

test('INT 15h E820h reports RAM remapped above 4 GiB as a usable entry at 0x100000000', () => {
	const vm = new VibeDosMachine({ memoryMb: 64 });
	const codeAddr = 0x2000;
	vm.memory.write8(codeAddr + 0, 0xCD);
	vm.memory.write8(codeAddr + 1, 0x15);
	vm.memory.write8(codeAddr + 2, 0xF4);
	const walk = () => {
		const out = [];
		let cont = 0;
		for (let i = 0; i < 16; i++) {
			vm.cpu.halted = false;
			vm.cpu.eax = 0xE820;
			vm.cpu.ebx = cont;
			vm.cpu.ecx = 20;
			vm.cpu.edx = 0x534D4150;
			vm.cpu.es = 0;
			vm.cpu.di = 0x3000;
			vm.cpu.cs = 0;
			vm.cpu.ip = codeAddr;
			vm.cpu.run(20);
			const r = (o) => vm.memory.readPhys32(0x3000 + o);
			out.push({ base: r(4) * 0x100000000 + r(0), length: r(12) * 0x100000000 + r(8), type: r(16) });
			cont = vm.cpu.ebx >>> 0;
			if (cont === 0) break;
		}
		return out;
	};
	assert.equal(walk().some((e) => e.base >= 0x100000000), false);

	vm.memory.highRamSize = 512 * 1024 * 1024;
	const entries = walk();
	const high = entries[entries.length - 1];
	assert.deepEqual(high, { base: 0x100000000, length: 512 * 1024 * 1024, type: 1 });

	// E801h and 88h stay below 4 GiB
	vm.cpu.halted = false;
	vm.cpu.eax = 0xE801;
	vm.cpu.cs = 0;
	vm.cpu.ip = codeAddr;
	vm.cpu.run(20);
	assert.equal(vm.cpu.ax, 15 * 1024);
	assert.equal(vm.cpu.bx, (64 - 16) * 16);
});
