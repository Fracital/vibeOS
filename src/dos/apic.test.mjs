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
const { LOCAL_APIC_BASE, IO_APIC_BASE, LocalApic, IoApic } = await import('./apic.ts');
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
	let localIrqCount = 0;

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
		} else if (type === 4) {
			localIrqCount++;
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
	assert.equal(irqCount, 20); // 15 ISA (skip cascade 2) + 5 PCI (UHCI/NIC/AHCI/VMMDev/AC97)
	assert.equal(localIrqCount, 2); // ExtINT -> LINT0, NMI -> LINT1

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
	assert.equal(rsdtLen, 44);
	let rsdtSum = 0;
	for (let i = 0; i < rsdtLen; i++) {
		rsdtSum = (rsdtSum + mem.read8(rsdtAddr + i)) & 0xFF;
	}
	assert.equal(rsdtSum, 0, 'RSDT checksum must sum to 0 mod 256');

	const fadtAddr = mem.read32(rsdtAddr + 36);
	assert.equal(readRomAscii(mem, fadtAddr, 4), 'FACP');
	const fadtLen = mem.read32(fadtAddr + 4);
	let fadtSum = 0;
	for (let i = 0; i < fadtLen; i++) {
		fadtSum = (fadtSum + mem.read8(fadtAddr + i)) & 0xFF;
	}
	assert.equal(fadtSum, 0, 'FADT checksum must sum to 0 mod 256');

	const madtAddr = mem.read32(rsdtAddr + 40);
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

test('Local APIC timer decodes all divide configurations and handles one-shot countdown', () => {
	const lapic = new LocalApic(0);
	const expectedDivisors = [
		[0x00, 2],
		[0x01, 4],
		[0x02, 8],
		[0x03, 16],
		[0x08, 32],
		[0x09, 64],
		[0x0A, 128],
		[0x0B, 1],
	];
	for (const [dcr, expected] of expectedDivisors) {
		lapic.write32(0x3E0, dcr);
		assert.equal(lapic.getTimerDivisor(), expected, `DCR 0x${dcr.toString(16)} should divide by ${expected}`);
	}

	// Enable APIC (SVR bit 8), one-shot mode (bits 18:17 = 00), unmasked, vector 0x40, divide by 4.
	lapic.write32(0x0F0, 0x1FF);
	lapic.write32(0x320, 0x00000040);
	lapic.write32(0x3E0, 0x01); // divide by 4
	lapic.write32(0x380, 10); // initial count = 10 -> 40 cycles to expire

	// Fractional cycles accumulate across calls.
	lapic.tick(3);
	assert.equal(lapic.read32(0x390), 10);
	lapic.tick(5); // total 8 cycles -> 2 ticks
	assert.equal(lapic.read32(0x390), 8);
	assert.equal(lapic.hasPendingInterrupt(), false);

	// Advance 31 cycles (total 39 -> 9 ticks, 3 remainder): still 1 tick left.
	lapic.tick(31);
	assert.equal(lapic.read32(0x390), 1);
	assert.equal(lapic.getPendingVector(), -1);

	// 1 more cycle finishes the 10th tick and raises vector 0x40.
	lapic.tick(1);
	assert.equal(lapic.read32(0x390), 0);
	assert.equal(lapic.hasPendingInterrupt(), true);
	assert.equal(lapic.takePendingVector(), 0x40);
	lapic.write32(0x0B0, 0); // EOI

	// One-shot stays stopped at 0 on subsequent ticks.
	lapic.tick(100);
	assert.equal(lapic.read32(0x390), 0);
	assert.equal(lapic.getPendingVector(), -1);

	// Masked LVT timer still counts down to 0 but does not raise an interrupt.
	lapic.write32(0x320, 0x00010040); // masked
	lapic.write32(0x3E0, 0x0B); // divide by 1
	lapic.write32(0x380, 5);
	lapic.tick(5);
	assert.equal(lapic.read32(0x390), 0);
	assert.equal(lapic.getPendingVector(), -1);
});

test('Local APIC periodic timer reloads and fires repeatedly until stopped', () => {
	const lapic = new LocalApic(0);
	lapic.write32(0x0F0, 0x1FF); // enable APIC
	lapic.write32(0x320, 0x00020050); // periodic (bit 17), unmasked, vector 0x50
	lapic.write32(0x3E0, 0x00); // divide by 2
	lapic.write32(0x380, 10); // 20 cycles per period

	// First expiration with 6 extra cycles (3 ticks into next period).
	lapic.tick(26);
	assert.equal(lapic.read32(0x390), 7);
	assert.equal(lapic.takePendingVector(), 0x50);
	lapic.write32(0x0B0, 0);

	// Second expiration: 14 more cycles = 7 ticks -> exact reload to 10.
	lapic.tick(14);
	assert.equal(lapic.read32(0x390), 10);
	assert.equal(lapic.takePendingVector(), 0x50);
	lapic.write32(0x0B0, 0);

	// Writing 0 to initial count stops the periodic timer.
	lapic.write32(0x380, 0);
	lapic.tick(100);
	assert.equal(lapic.read32(0x390), 0);
	assert.equal(lapic.getPendingVector(), -1);
});

test('Local APIC SVR enable/disable and TPR/ISR/EOI priority arbitration', () => {
	const eoiVectors = [];
	const lapic = new LocalApic(0, undefined, (vec) => eoiVectors.push(vec));

	// APIC starts software-disabled (SVR = 0x0FF).
	assert.equal(lapic.isEnabled(), false);
	lapic.raiseVector(0x41);
	assert.equal(lapic.hasPendingInterrupt(), false);
	assert.equal(lapic.getPendingVector(), -1);

	// Vectors below 16 are ignored.
	lapic.raiseVector(0x08);
	assert.equal(lapic.irr[0] & (1 << 8), 0);

	// Enable APIC via SVR bit 8.
	lapic.write32(0x0F0, 0x1FF);
	assert.equal(lapic.isEnabled(), true);
	assert.equal(lapic.getPendingVector(), 0x41);

	// TPR class 4 (0x40) masks vectors in class <= 4 (0x41), allows class 5 (0x52).
	lapic.write32(0x080, 0x40);
	assert.equal(lapic.getPendingVector(), -1);
	assert.equal(lapic.read32(0x0A0), 0x40); // PPR reflects TPR

	lapic.raiseVector(0x52);
	assert.equal(lapic.getPendingVector(), 0x52);
	assert.equal(lapic.takePendingVector(), 0x52);
	assert.equal(lapic.read32(0x0A0), 0x50); // PPR reflects ISR class 5

	// Lower TPR to 0; 0x41 is still masked by 0x52 in ISR.
	lapic.write32(0x080, 0x00);
	assert.equal(lapic.getPendingVector(), -1);

	// Same-class vector 0x5F is also masked by 0x52 in ISR.
	lapic.raiseVector(0x5F);
	assert.equal(lapic.getPendingVector(), -1);

	// Higher-class vector 0x60 preempts 0x52 in ISR.
	lapic.raiseVector(0x60);
	assert.equal(lapic.getPendingVector(), 0x60);
	assert.equal(lapic.takePendingVector(), 0x60);
	assert.equal(lapic.read32(0x0A0), 0x60);

	// First EOI clears 0x60; 0x52 remains in ISR so 0x5F and 0x41 are still blocked.
	lapic.write32(0x0B0, 0);
	assert.deepEqual(eoiVectors, [0x60]);
	assert.equal(lapic.getPendingVector(), -1);
	assert.equal(lapic.read32(0x0A0), 0x50);

	// Second EOI clears 0x52; now 0x5F (higher than 0x41) becomes deliverable.
	lapic.write32(0x0B0, 0);
	assert.deepEqual(eoiVectors, [0x60, 0x52]);
	assert.equal(lapic.takePendingVector(), 0x5F);

	// Third EOI clears 0x5F; now 0x41 becomes deliverable.
	lapic.write32(0x0B0, 0);
	assert.deepEqual(eoiVectors, [0x60, 0x52, 0x5F]);
	assert.equal(lapic.takePendingVector(), 0x41);
	lapic.write32(0x0B0, 0);
	assert.deepEqual(eoiVectors, [0x60, 0x52, 0x5F, 0x41]);
	assert.equal(lapic.hasPendingInterrupt(), false);

	// Software-disabling SVR suppresses pending interrupts again.
	lapic.raiseVector(0x70);
	assert.equal(lapic.hasPendingInterrupt(), true);
	lapic.write32(0x0F0, 0x0FF);
	assert.equal(lapic.hasPendingInterrupt(), false);
});

test('Local APIC state save/restore preserves timer accumulator and remains backwards compatible', () => {
	const lapic1 = new LocalApic(0);
	lapic1.write32(0x0F0, 0x1FF);
	lapic1.write32(0x320, 0x00000044);
	lapic1.write32(0x3E0, 0x02); // divide by 8
	lapic1.write32(0x380, 2);
	lapic1.tick(7); // 7 cycles accumulated, count still 2

	const saved = lapic1.saveState();
	assert.equal(saved.timerCycleAccumulator, 7);

	const lapic2 = new LocalApic(0);
	lapic2.restoreState(saved);
	// 1 more cycle finishes the first tick (count -> 1), 8 more finishes the second tick and fires 0x44.
	lapic2.tick(1);
	assert.equal(lapic2.read32(0x390), 1);
	lapic2.tick(8);
	assert.equal(lapic2.read32(0x390), 0);
	assert.equal(lapic2.takePendingVector(), 0x44);

	// Backwards compatibility: restoring a snapshot without timerCycleAccumulator defaults cleanly to 0.
	const legacy = { ...saved };
	delete legacy.timerCycleAccumulator;
	const lapic3 = new LocalApic(0);
	lapic3.restoreState(legacy);
	assert.equal(lapic3.timerCycleAccumulator, 0);
});

test('I/O APIC edge-triggered and level-triggered GSI routing to Local APIC with EOI re-assertion', () => {
	const deliveries = [];
	const lapic = new LocalApic(0);
	const ioApic = new IoApic(1, (vector, dest, destMode, deliveryMode, levelTriggered) => {
		deliveries.push({ vector, dest, destMode, deliveryMode, levelTriggered });
		lapic.raiseVector(vector, levelTriggered);
	});
	lapic.onEoi = (vector) => ioApic.handleEoi(vector);
	lapic.write32(0x0F0, 0x1FF); // enable Local APIC

	// Helper to program a redirection entry via MMIO.
	const writeRedir = (gsi, lo, hi) => {
		ioApic.write32(0x00, 0x10 + gsi * 2);
		ioApic.write32(0x10, lo);
		ioApic.write32(0x00, 0x10 + gsi * 2 + 1);
		ioApic.write32(0x10, hi);
	};

	// GSI 1 starts masked: raising IRQ does not deliver.
	ioApic.raiseIrq(1);
	assert.equal(deliveries.length, 0);
	ioApic.lowerIrq(1);

	// Configure GSI 1 as edge-triggered (bit 15 = 0), unmasked, fixed mode, physical dest 0x02, vector 0x31.
	writeRedir(1, 0x00000031, 0x02000000);
	ioApic.raiseIrq(1);
	assert.equal(deliveries.length, 1);
	assert.deepEqual(deliveries[0], {
		vector: 0x31,
		dest: 0x02,
		destMode: 0,
		deliveryMode: 0,
		levelTriggered: false,
	});
	assert.equal(lapic.takePendingVector(), 0x31);
	lapic.write32(0x0B0, 0);

	// Re-raising while already high does not re-trigger an edge-triggered IRQ.
	ioApic.raiseIrq(1);
	assert.equal(deliveries.length, 1);

	// Lowering then raising creates a new rising edge and delivers again.
	ioApic.lowerIrq(1);
	ioApic.raiseIrq(1);
	assert.equal(deliveries.length, 2);
	assert.equal(lapic.takePendingVector(), 0x31);
	lapic.write32(0x0B0, 0);
	ioApic.lowerIrq(1);

	// Configure GSI 11 as level-triggered (bit 15 = 1), logical dest (bit 11 = 1), lowest-priority (mode 1), dest 0xFF, vector 0x62.
	writeRedir(11, 0x00008962, 0xFF000000);
	ioApic.setIrqLevel(11, true);
	assert.equal(deliveries.length, 3);
	assert.deepEqual(deliveries[2], {
		vector: 0x62,
		dest: 0xFF,
		destMode: 1,
		deliveryMode: 1,
		levelTriggered: true,
	});

	// Remote IRR bit (bit 14) must be set while in flight.
	ioApic.write32(0x00, 0x10 + 11 * 2);
	assert.notEqual(ioApic.read32(0x10) & (1 << 14), 0, 'Remote IRR must be set for active level IRQ');

	// Repeated assertion while Remote IRR is set must not re-deliver.
	ioApic.raiseIrq(11);
	assert.equal(deliveries.length, 3);

	// Take vector and send EOI while line 11 is STILL asserted -> must re-deliver immediately.
	assert.equal(lapic.takePendingVector(), 0x62);
	lapic.write32(0x0B0, 0);
	assert.equal(deliveries.length, 4);
	assert.equal(lapic.getPendingVector(), 0x62);

	// Now deassert line 11 before EOI -> Remote IRR clears and no further delivery occurs.
	assert.equal(lapic.takePendingVector(), 0x62);
	ioApic.setIrqLevel(11, false);
	lapic.write32(0x0B0, 0);
	assert.equal(deliveries.length, 4);
	assert.equal(lapic.getPendingVector(), -1);
	ioApic.write32(0x00, 0x10 + 11 * 2);
	assert.equal(ioApic.read32(0x10) & (1 << 14), 0, 'Remote IRR must clear after EOI when line is low');

	// Verify state round-trip preserves irqLineState and remoteIrr, and tolerates legacy snapshots.
	ioApic.raiseIrq(11);
	const savedIo = ioApic.saveState();
	assert.notEqual(savedIo.irqLineState & (1 << 11), 0);
	assert.notEqual(savedIo.remoteIrr & (1 << 11), 0);
	const restoredIo = new IoApic(1);
	restoredIo.restoreState(savedIo);
	assert.equal(restoredIo.irqLineState, savedIo.irqLineState);
	assert.equal(restoredIo.remoteIrr, savedIo.remoteIrr);

	const legacyIo = { ...savedIo };
	delete legacyIo.irqLineState;
	delete legacyIo.remoteIrr;
	const restoredLegacy = new IoApic(1);
	restoredLegacy.restoreState(legacyIo);
	assert.equal(restoredLegacy.irqLineState, 0);
	assert.equal(restoredLegacy.remoteIrr, 0);
});

test('LocalApic respects getCr8 callback and CR8/TPR conversion helpers', () => {
	let cr8 = 0;
	const lapic = new LocalApic(0);
	lapic.getCr8 = () => cr8;
	lapic.write32(0x0F0, 0x1FF); // Software enable APIC

	lapic.raiseVector(0x20, false); // priority class 2
	lapic.raiseVector(0x31, false); // priority class 3
	assert.equal(lapic.getPendingVector(), 0x31);

	// Raising CR8 to 2 (DISPATCH_LEVEL) masks vector 0x20 but allows 0x31
	cr8 = 2;
	assert.equal(lapic.getPendingVector(), 0x31);
	assert.equal(lapic.read32(0x0A0), 0x20); // PPR reflects CR8=2

	// Raising CR8 to 3 masks both 0x31 and 0x20
	cr8 = 3;
	assert.equal(lapic.getPendingVector(), -1);
	assert.equal(lapic.read32(0x0A0), 0x30);

	// Direct CR8 <-> TPR helpers
	cr8 = 0;
	lapic.setTprFromCr8(2);
	assert.equal(lapic.tpr, 0x20);
	assert.equal(lapic.getCr8FromTpr(), 2);
	assert.equal(lapic.getPendingVector(), 0x31);
});

test('IoApic.repairOrphanedRemoteIrr unblocks orphaned winxp-x64 USB mouse GSI 10 and keyboard GSI 1', async () => {
	const deliveries = [];
	const ioApic = new IoApic(1, (vector, dest, destMode, deliveryMode, level) => {
		deliveries.push({ vector, dest, destMode, deliveryMode, level });
	});
	// Exact winxp-x64 snapshot IOAPIC state: GSI 1 = keyboard (0x71), GSI 9 = ACPI (0xB1), GSI 10 = UHCI USB (0x51).
	ioApic.importState({
		ioApicId: 1,
		regSel: 0x24,
		redirLo: [
			0x100FF, 0x971, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF,
			0xD1, 0xA9B1, 0xA951, 0x100FF, 0x100FF, 0x100FF, 0x991, 0x981,
			0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF,
		],
		redirHi: [
			0, 0x01000000, 0, 0, 0, 0, 0, 0,
			0xFF000000, 0x01000000, 0x01000000, 0, 0, 0, 0x01000000, 0x01000000,
			0, 0, 0, 0, 0, 0, 0, 0,
		],
		irqLineState: 0,
		remoteIrr: ((1 << 9) | (1 << 10)) >>> 0,
	});

	// While remoteIrr bit 10 is stuck, raising GSI 10 (USB mouse) delivers nothing.
	ioApic.raiseIrq(10);
	assert.equal(deliveries.length, 0);
	ioApic.lowerIrq(10);

	// Keep vector 0xB1 (GSI 9) marked in-flight; vector 0x51 (GSI 10) is orphaned.
	const active = new Uint32Array(8);
	active[0xB1 >>> 5] |= 1 << (0xB1 & 31);
	const cleared = ioApic.repairOrphanedRemoteIrr(active);
	assert.equal(cleared, (1 << 10) >>> 0);
	assert.equal(ioApic.remoteIrr, (1 << 9) >>> 0);
	assert.equal(ioApic.redirLo[10] & (1 << 14), 0);

	// Now both USB mouse (GSI 10 -> vector 0x51) and PS/2 keyboard (GSI 1 -> vector 0x71) deliver immediately.
	ioApic.raiseIrq(10);
	ioApic.raiseIrq(1);
	assert.equal(deliveries.length, 2);
	assert.equal(deliveries[0].vector, 0x51);
	assert.equal(deliveries[1].vector, 0x71);

	// End-to-end VibeDosMachine + repairSnapshotInterruptState check
	const { VibeDosMachine } = await import('./vibeDos.ts');
	const { repairSnapshotInterruptState } = await import('./snapshot.ts');
	const vm = new VibeDosMachine({ ramBytes: 16 * 1024 * 1024, cpuCount: 2 });
	vm.apic.write32(0x0F0, 0x1FF);
	vm.ioApic.importState({
		ioApicId: 1,
		regSel: 0x24,
		redirLo: [
			0x100FF, 0x971, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF,
			0xD1, 0xA9B1, 0xA951, 0x100FF, 0x100FF, 0x100FF, 0x991, 0x981,
			0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF,
		],
		redirHi: [
			0, 0x01000000, 0, 0, 0, 0, 0, 0,
			0xFF000000, 0x01000000, 0x01000000, 0, 0, 0, 0x01000000, 0x01000000,
			0, 0, 0, 0, 0, 0, 0, 0,
		],
		irqLineState: 0,
		remoteIrr: (1 << 10) >>> 0,
	});
	const res = repairSnapshotInterruptState(vm);
	assert.equal(res.clearedRemoteIrr, (1 << 10) >>> 0);
	assert.equal(vm.ioApic.remoteIrr, 0);
	vm.ioApic.raiseIrq(10);
	vm.ioApic.raiseIrq(1);
	assert.equal(vm.apic.getPendingVector(), 0x71, 'keyboard vector 0x71 delivered');
	vm.apic.takePendingVector();
	vm.apic.write32(0x0B0, 0);
	assert.equal(vm.apic.getPendingVector(), 0x51, 'USB mouse vector 0x51 delivered after repair');
});
