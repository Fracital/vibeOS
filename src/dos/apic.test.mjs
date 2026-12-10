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
const { LOCAL_APIC_BASE, IO_APIC_BASE } = await import('./apic.ts');
const {
	ACPI_MADT_ROM_PHYS,
	ACPI_RSDP_ROM_PHYS,
	ACPI_RSDT_ROM_PHYS,
	MP_CONFIG_ROM_PHYS,
	MP_FLOATING_ROM_PHYS,
} = await import('./bios.ts');

function readRomAscii(mem, addr, len) {
	let out = '';
	for (let i = 0; i < len; i++) {
		out += String.fromCharCode(mem.read8(addr + i));
	}
	return out;
}

test('CPUID leaf 1 reports logical CPU count, APIC ID, APIC and HTT bits', () => {
	// Single-core machine: APIC=1, HTT=0, logical count=1
	const single = new VibeDosMachine({ cpuCount: 1 });
	const codeAddr = 0x1000;
	// B8 01 00 00 00  mov eax, 1 (with 66 prefix in 16-bit real mode -> 66 B8 01 00 00 00)
	// 0F A2           cpuid
	// F4              hlt
	const cpuidCode = [0x66, 0xB8, 0x01, 0x00, 0x00, 0x00, 0x0F, 0xA2, 0xF4];
	for (let i = 0; i < cpuidCode.length; i++) single.memory.write8(codeAddr + i, cpuidCode[i]);
	single.cpu.cs = 0x0000;
	single.cpu.ip = codeAddr;
	single.cpu.run(10);

	assert.equal((single.cpu.ebx >>> 24) & 0xFF, 0, 'BSP APIC ID should be 0');
	assert.equal((single.cpu.ebx >>> 16) & 0xFF, 1, 'Single-core logical count should be 1');
	assert.notEqual(single.cpu.edx & (1 << 9), 0, 'EDX.APIC (bit 9) must be set');
	assert.equal(single.cpu.edx & (1 << 28), 0, 'EDX.HTT (bit 28) must be clear for 1 CPU');

	// Dual-core machine: APIC=1, HTT=1, logical count=2
	const dual = new VibeDosMachine({ cpuCount: 2 });
	for (let i = 0; i < cpuidCode.length; i++) dual.memory.write8(codeAddr + i, cpuidCode[i]);
	dual.cpu.cs = 0x0000;
	dual.cpu.ip = codeAddr;
	dual.cpu.run(10);

	assert.equal((dual.cpu.ebx >>> 24) & 0xFF, 0, 'BSP APIC ID should be 0');
	assert.equal((dual.cpu.ebx >>> 16) & 0xFF, 2, 'Dual-core logical count should be 2');
	assert.notEqual(dual.cpu.edx & (1 << 9), 0, 'EDX.APIC (bit 9) must be set');
	assert.notEqual(dual.cpu.edx & (1 << 28), 0, 'EDX.HTT (bit 28) must be set for 2 CPUs');

	// Verify AP1 CPUID reports APIC ID 1 and logical count 2
	const ap1 = dual.apCpus[0];
	ap1.halted = false;
	ap1.cs = 0x0000;
	ap1.ip = codeAddr;
	ap1.run(10);
	assert.equal((ap1.ebx >>> 24) & 0xFF, 1, 'AP1 APIC ID should be 1');
	assert.equal((ap1.ebx >>> 16) & 0xFF, 2, 'AP1 logical count should be 2');
});

test('Intel MP Spec v1.4 _MP_ and PCMP tables have valid checksums and processor entries', () => {
	const vm = new VibeDosMachine({ cpuCount: 4 });
	const mem = vm.memory;

	// Verify _MP_ floating pointer at F000:E600
	assert.equal(readRomAscii(mem, MP_FLOATING_ROM_PHYS, 4), '_MP_');
	let mpSum = 0;
	for (let i = 0; i < 16; i++) {
		mpSum = (mpSum + mem.read8(MP_FLOATING_ROM_PHYS + i)) & 0xFF;
	}
	assert.equal(mpSum, 0, '_MP_ checksum must sum to 0 mod 256');
	assert.equal(mem.read8(MP_FLOATING_ROM_PHYS + 8), 1, '_MP_ length must be 1 paragraph');
	assert.equal(mem.read8(MP_FLOATING_ROM_PHYS + 9), 4, '_MP_ spec rev must be 1.4');

	const pcmpAddr = mem.read32(MP_FLOATING_ROM_PHYS + 4);
	assert.equal(pcmpAddr, MP_CONFIG_ROM_PHYS);
	assert.equal(readRomAscii(mem, pcmpAddr, 4), 'PCMP');

	const totalLen = mem.read16(pcmpAddr + 4);
	assert.ok(totalLen > 44 && pcmpAddr + totalLen <= MP_FLOATING_ROM_PHYS, 'PCMP must fit before _MP_');
	let pcmpSum = 0;
	for (let i = 0; i < totalLen; i++) {
		pcmpSum = (pcmpSum + mem.read8(pcmpAddr + i)) & 0xFF;
	}
	assert.equal(pcmpSum, 0, 'PCMP checksum must sum to 0 mod 256');
	assert.equal(mem.read32(pcmpAddr + 36), LOCAL_APIC_BASE, 'PCMP Local APIC base must be 0xFEE00000');

	const entryCount = mem.read16(pcmpAddr + 34);
	let pos = pcmpAddr + 44;
	let procCount = 0;
	let bspCount = 0;
	let busCount = 0;
	let ioApicCount = 0;
	let irqCount = 0;

	for (let i = 0; i < entryCount; i++) {
		const type = mem.read8(pos);
		if (type === 0) {
			const apicId = mem.read8(pos + 1);
			const flags = mem.read8(pos + 3);
			assert.equal(apicId, procCount);
			assert.notEqual(flags & 1, 0, `CPU ${apicId} must be enabled`);
			if (apicId === 0) {
				assert.notEqual(flags & 2, 0, 'CPU 0 must be marked BSP');
				bspCount++;
			} else {
				assert.equal(flags & 2, 0, `AP ${apicId} must not be marked BSP`);
			}
			procCount++;
			pos += 20;
		} else if (type === 1) {
			busCount++;
			pos += 8;
		} else if (type === 2) {
			assert.equal(mem.read8(pos + 1), 4, 'I/O APIC ID should equal cpuCount');
			assert.equal(mem.read32(pos + 4), IO_APIC_BASE, 'I/O APIC addr should be 0xFEC00000');
			ioApicCount++;
			pos += 8;
		} else if (type === 3) {
			irqCount++;
			pos += 8;
		} else {
			assert.fail(`Unexpected MP entry type ${type}`);
		}
	}

	assert.equal(pos, pcmpAddr + totalLen);
	assert.equal(procCount, 4);
	assert.equal(bspCount, 1);
	assert.equal(busCount, 2);
	assert.equal(ioApicCount, 1);
	assert.equal(irqCount, 20); // 16 ISA + 4 PCI

	// Ensure BIOS ROM landmarks were not clobbered
	assert.equal(readRomAscii(mem, 0xFE000, 4), 'PCI ');
	assert.equal(mem.read8(0xFE6F5), 0x08);
});

test('IA32_APIC_BASE MSR (0x1B) returns BSP/AP defaults and supports WRMSR', () => {
	const vm = new VibeDosMachine({ cpuCount: 2 });
	const codeAddr = 0x1200;
	// 66 B9 1B 00 00 00  mov ecx, 0x1B
	// 0F 32              rdmsr
	// F4                 hlt
	const rdmsrCode = [0x66, 0xB9, 0x1B, 0x00, 0x00, 0x00, 0x0F, 0x32, 0xF4];
	for (let i = 0; i < rdmsrCode.length; i++) vm.memory.write8(codeAddr + i, rdmsrCode[i]);

	vm.cpu.cs = 0x0000;
	vm.cpu.ip = codeAddr;
	vm.cpu.run(10);
	assert.equal(vm.cpu.eax, 0xFEE00900, 'BSP IA32_APIC_BASE default should be 0xFEE00900');
	assert.equal(vm.cpu.edx, 0);

	const ap1 = vm.apCpus[0];
	ap1.halted = false;
	ap1.cs = 0x0000;
	ap1.ip = codeAddr;
	ap1.run(10);
	assert.equal(ap1.eax, 0xFEE00800, 'AP IA32_APIC_BASE default should be 0xFEE00800');
	assert.equal(ap1.edx, 0);

	// Test WRMSR -> RDMSR round-trip on BSP
	const wrAddr = 0x1220;
	// 66 B9 1B 00 00 00        mov ecx, 0x1B
	// 66 B8 00 09 E0 FE        mov eax, 0xFEE00900
	// 66 BA 00 00 00 00        mov edx, 0
	// 66 0D 00 08 00 00        or eax, 0x800 (still 0xFEE00900; let's use 0xFEE00D00)
	// Instead just load 0xFEE00D00 directly
	const wrmsrCode = [
		0x66, 0xB9, 0x1B, 0x00, 0x00, 0x00,
		0x66, 0xB8, 0x00, 0x0D, 0xE0, 0xFE,
		0x66, 0xBA, 0x00, 0x00, 0x00, 0x00,
		0x0F, 0x30, // wrmsr
		0x66, 0x31, 0xC0, // xor eax, eax
		0x0F, 0x32, // rdmsr
		0xF4, // hlt
	];
	for (let i = 0; i < wrmsrCode.length; i++) vm.memory.write8(wrAddr + i, wrmsrCode[i]);
	vm.cpu.halted = false;
	vm.cpu.cs = 0x0000;
	vm.cpu.ip = wrAddr;
	vm.cpu.run(20);
	assert.equal(vm.cpu.eax, 0xFEE00D00);
});

test('Local APIC and I/O APIC MMIO registers read and write properly', () => {
	const vm = new VibeDosMachine({ cpuCount: 2 });
	const mem = vm.memory;

	// Local APIC at 0xFEE00000
	assert.equal(mem.readPhys32(LOCAL_APIC_BASE + 0x020), 0x00000000, 'BSP Local APIC ID');
	assert.equal(mem.readPhys32(LOCAL_APIC_BASE + 0x030), 0x00050014, 'Local APIC Version');
	assert.equal(mem.readPhys32(LOCAL_APIC_BASE + 0x0F0), 0x000000FF, 'Local APIC SVR default');

	mem.writePhys32(LOCAL_APIC_BASE + 0x080, 0x00000040); // TPR
	assert.equal(mem.readPhys32(LOCAL_APIC_BASE + 0x080), 0x00000040);

	mem.writePhys32(LOCAL_APIC_BASE + 0x0F0, 0x000001FF); // SVR enable APIC
	assert.equal(mem.readPhys32(LOCAL_APIC_BASE + 0x0F0), 0x000001FF);

	mem.writePhys32(LOCAL_APIC_BASE + 0x320, 0x00020040); // LVT Timer periodic vec 0x40
	assert.equal(mem.readPhys32(LOCAL_APIC_BASE + 0x320), 0x00020040);

	mem.writePhys32(LOCAL_APIC_BASE + 0x3E0, 0x00000003); // Divide by 16
	assert.equal(mem.readPhys32(LOCAL_APIC_BASE + 0x3E0), 0x00000003);

	mem.writePhys32(LOCAL_APIC_BASE + 0x380, 100000); // Initial Count
	assert.equal(mem.readPhys32(LOCAL_APIC_BASE + 0x380), 100000);
	assert.equal(mem.readPhys32(LOCAL_APIC_BASE + 0x390), 100000);

	// Test EOI clearing highest ISR bit
	vm.apic.isr[1] = 0x00000080;
	assert.equal(mem.readPhys32(LOCAL_APIC_BASE + 0x110), 0x00000080);
	mem.writePhys32(LOCAL_APIC_BASE + 0x0B0, 0);
	assert.equal(mem.readPhys32(LOCAL_APIC_BASE + 0x110), 0);

	// I/O APIC at 0xFEC00000
	mem.writePhys32(IO_APIC_BASE + 0x00, 0x00); // ID
	assert.equal(mem.readPhys32(IO_APIC_BASE + 0x10), 0x02000000); // cpuCount = 2 -> ID 2
	mem.writePhys32(IO_APIC_BASE + 0x00, 0x01); // Version
	assert.equal(mem.readPhys32(IO_APIC_BASE + 0x10), 0x00170011);
	mem.writePhys32(IO_APIC_BASE + 0x00, 0x02); // Arb ID
	assert.equal(mem.readPhys32(IO_APIC_BASE + 0x10), 0x02000000);

	// Write & read redirection entry 5 (regs 0x1A / 0x1B)
	mem.writePhys32(IO_APIC_BASE + 0x00, 0x1A);
	mem.writePhys32(IO_APIC_BASE + 0x10, 0x00000035);
	mem.writePhys32(IO_APIC_BASE + 0x00, 0x1B);
	mem.writePhys32(IO_APIC_BASE + 0x10, 0x01000000);

	mem.writePhys32(IO_APIC_BASE + 0x00, 0x1A);
	assert.equal(mem.readPhys32(IO_APIC_BASE + 0x10), 0x00000035);
	mem.writePhys32(IO_APIC_BASE + 0x00, 0x1B);
	assert.equal(mem.readPhys32(IO_APIC_BASE + 0x10), 0x01000000);
});

test('BSP INIT+SIPI wakes AP core 1 to execute trampoline and write sentinel to shared RAM', () => {
	const vm = new VibeDosMachine({ cpuCount: 2 });
	const mem = vm.memory;

	assert.equal(vm.apCpus.length, 1);
	assert.equal(vm.apCpus[0].halted, true, 'AP1 must start halted');

	// Place AP trampoline at physical 0x8000 (SIPI vector 0x08 -> CS=0x0800, IP=0x0000).
	// Trampoline writes 0xCAFEBABE to physical 0x0500 and APIC ID byte to 0x0504, then halts.
	// 31 C0                    xor ax, ax
	// 8E D8                    mov ds, ax
	// 66 C7 06 00 05 BE BA FE CA  mov dword ptr [0x0500], 0xCAFEBABE
	// 66 B8 01 00 00 00        mov eax, 1
	// 0F A2                    cpuid
	// 66 C1 EB 18              shr ebx, 24
	// 88 1E 04 05              mov byte ptr [0x0504], bl
	// F4                       hlt
	const trampoline = [
		0x31, 0xC0,
		0x8E, 0xD8,
		0x66, 0xC7, 0x06, 0x00, 0x05, 0xBE, 0xBA, 0xFE, 0xCA,
		0x66, 0xB8, 0x01, 0x00, 0x00, 0x00,
		0x0F, 0xA2,
		0x66, 0xC1, 0xEB, 0x18,
		0x88, 0x1E, 0x04, 0x05,
		0xF4,
	];
	for (let i = 0; i < trampoline.length; i++) {
		mem.write8(0x8000 + i, trampoline[i]);
	}

	// Halt BSP so only AP runs during stepFrame
	vm.cpu.halted = true;

	// Send INIT IPI to APIC ID 1
	mem.writePhys32(LOCAL_APIC_BASE + 0x310, 0x01000000); // ICR_HI: dest = 1
	mem.writePhys32(LOCAL_APIC_BASE + 0x300, 0x00004500); // ICR_LO: INIT assert
	assert.equal(vm.apCpus[0].halted, true, 'AP1 remains halted after INIT');

	// Send Startup IPI (SIPI) with vector 0x08 (0x8000) to APIC ID 1
	mem.writePhys32(LOCAL_APIC_BASE + 0x310, 0x01000000); // ICR_HI: dest = 1
	mem.writePhys32(LOCAL_APIC_BASE + 0x300, 0x00004608); // ICR_LO: SIPI vector 0x08
	assert.equal(vm.apCpus[0].halted, false, 'AP1 must be woken by SIPI');
	assert.equal(vm.apCpus[0].cs, 0x0800);
	assert.equal(vm.apCpus[0].ip, 0x0000);

	// Step machine frame so AP executes its trampoline
	vm.stepFrame(1000);

	assert.equal(mem.read32(0x0500), 0xCAFEBABE, 'AP1 must write sentinel to shared guest RAM');
	assert.equal(mem.read8(0x0504), 1, 'AP1 must report APIC ID 1');
	assert.equal(vm.apCpus[0].halted, true, 'AP1 should halt after trampoline finishes');
});

test('Snapshot round-trip preserves Local APIC, I/O APIC, and AP CPU state', () => {
	const vm1 = new VibeDosMachine({ cpuCount: 2 });
	vm1.memory.writePhys32(LOCAL_APIC_BASE + 0x080, 0x20);
	vm1.memory.writePhys32(LOCAL_APIC_BASE + 0x380, 54321);
	vm1.memory.writePhys32(IO_APIC_BASE + 0x00, 0x10);
	vm1.memory.writePhys32(IO_APIC_BASE + 0x10, 0x00000021);
	vm1.apCpus[0].eax = 0x12345678;

	const snap = vm1.saveState();
	const vm2 = new VibeDosMachine({ cpuCount: 2 });
	vm2.restoreState(snap);

	assert.equal(vm2.memory.readPhys32(LOCAL_APIC_BASE + 0x080), 0x20);
	assert.equal(vm2.memory.readPhys32(LOCAL_APIC_BASE + 0x380), 54321);
	vm2.memory.writePhys32(IO_APIC_BASE + 0x00, 0x10);
	assert.equal(vm2.memory.readPhys32(IO_APIC_BASE + 0x10), 0x00000021);
	assert.equal(vm2.apCpus[0].eax, 0x12345678);
});

test('ACPI 1.0 RSDP, RSDT, and MADT (APIC) tables have valid checksums and CPU/IOAPIC entries', () => {
	const vm = new VibeDosMachine({ cpuCount: 4 });
	const mem = vm.memory;

	// Verify RSDP ("RSD PTR ") at F000:E100 (16-byte aligned)
	assert.equal(ACPI_RSDP_ROM_PHYS & 0x0F, 0, 'RSDP must be 16-byte aligned');
	assert.equal(readRomAscii(mem, ACPI_RSDP_ROM_PHYS, 8), 'RSD PTR ');
	let rsdpSum = 0;
	for (let i = 0; i < 20; i++) {
		rsdpSum = (rsdpSum + mem.read8(ACPI_RSDP_ROM_PHYS + i)) & 0xFF;
	}
	assert.equal(rsdpSum, 0, 'RSDP checksum must sum to 0 mod 256');
	assert.equal(mem.read8(ACPI_RSDP_ROM_PHYS + 15), 0, 'RSDP revision should be 0 (ACPI 1.0)');

	const rsdtAddr = mem.read32(ACPI_RSDP_ROM_PHYS + 16);
	assert.equal(rsdtAddr, ACPI_RSDT_ROM_PHYS);
	assert.equal(readRomAscii(mem, rsdtAddr, 4), 'RSDT');
	const rsdtLen = mem.read32(rsdtAddr + 4);
	assert.equal(rsdtLen, 40);
	let rsdtSum = 0;
	for (let i = 0; i < rsdtLen; i++) {
		rsdtSum = (rsdtSum + mem.read8(rsdtAddr + i)) & 0xFF;
	}
	assert.equal(rsdtSum, 0, 'RSDT checksum must sum to 0 mod 256');

	const madtAddr = mem.read32(rsdtAddr + 36);
	assert.equal(madtAddr, ACPI_MADT_ROM_PHYS);
	assert.equal(readRomAscii(mem, madtAddr, 4), 'APIC');
	const madtLen = mem.read32(madtAddr + 4);
	assert.ok(madtAddr + madtLen <= MP_CONFIG_ROM_PHYS, 'MADT must fit before PCMP');
	let madtSum = 0;
	for (let i = 0; i < madtLen; i++) {
		madtSum = (madtSum + mem.read8(madtAddr + i)) & 0xFF;
	}
	assert.equal(madtSum, 0, 'MADT checksum must sum to 0 mod 256');
	assert.equal(mem.read32(madtAddr + 36), LOCAL_APIC_BASE, 'MADT Local APIC base must be 0xFEE00000');
	assert.equal(mem.read32(madtAddr + 40), 1, 'MADT PCAT_COMPAT flag must be set');

	let pos = madtAddr + 44;
	let lapicCount = 0;
	let ioApicCount = 0;
	while (pos < madtAddr + madtLen) {
		const type = mem.read8(pos);
		const len = mem.read8(pos + 1);
		if (type === 0) {
			assert.equal(len, 8);
			assert.equal(mem.read8(pos + 2), lapicCount);
			assert.equal(mem.read8(pos + 3), lapicCount);
			assert.equal(mem.read32(pos + 4), 1);
			lapicCount++;
		} else if (type === 1) {
			assert.equal(len, 12);
			assert.equal(mem.read8(pos + 2), 4, 'MADT I/O APIC ID should equal cpuCount');
			assert.equal(mem.read32(pos + 4), IO_APIC_BASE);
			assert.equal(mem.read32(pos + 8), 0);
			ioApicCount++;
		} else {
			assert.fail(`Unexpected MADT entry type ${type}`);
		}
		pos += len;
	}
	assert.equal(pos, madtAddr + madtLen);
	assert.equal(lapicCount, 4);
	assert.equal(ioApicCount, 1);
});
