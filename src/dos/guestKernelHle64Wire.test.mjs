import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	GuestKernelHle64,
	REG64,
	TRAP_OPCODE_INT3_NOP,
	TRAP_OPCODE_UD2,
} = await import('./guestKernelHle64.ts');
const {
	CR0_PE,
	CR0_PG,
	CR4_PAE,
	EFER_LMA,
	EFER_LME,
	EFER_SCE,
	SimplePhysMemory,
	X64Engine,
} = await import('./x64.ts');
const { VibeDosMachine } = await import('./vibeDos.ts');

const PTE_P = 0x1n;
const PTE_RW = 0x2n;
const PTE_US = 0x4n;
const PHYS_MASK_4K = 0x000FFFFFFFFFF000n;

function map4kRaw(ramBytes, ramView, cr3, nextPaRef, va, pa, flags = PTE_P | PTE_RW | PTE_US) {
	const ensureTable = (tablePa, idx) => {
		const entryOff = Number(tablePa + idx * 8n);
		const existing = ramView.getBigUint64(entryOff, true);
		if ((existing & PTE_P) !== 0n) {
			return existing & PHYS_MASK_4K;
		}
		const child = nextPaRef.pa;
		nextPaRef.pa += 0x1000n;
		ramBytes.fill(0, Number(child), Number(child + 0x1000n));
		ramView.setBigUint64(entryOff, child | PTE_P | PTE_RW | PTE_US, true);
		return child;
	};
	const pdpt = ensureTable(cr3, (va >> 39n) & 0x1FFn);
	const pd = ensureTable(pdpt, (va >> 30n) & 0x1FFn);
	const pt = ensureTable(pd, (va >> 21n) & 0x1FFn);
	const pteOff = Number(pt + ((va >> 12n) & 0x1FFn) * 8n);
	ramView.setBigUint64(pteOff, (pa & PHYS_MASK_4K) | flags, true);
}

function makePhysAdapter(phys) {
	return {
		size: phys.ram.byteLength,
		readPhysBytes(pa, out) {
			const start = Number(pa);
			if (pa < 0n || start + out.length > phys.ram.byteLength) return false;
			out.set(phys.ram.subarray(start, start + out.length));
			return true;
		},
		writePhysBytes(pa, data) {
			const start = Number(pa);
			if (pa < 0n || start + data.length > phys.ram.byteLength) return false;
			phys.ram.set(data, start);
			return true;
		},
	};
}

describe('GuestKernelHle64 live x64 wiring', () => {
	it('dispatches INT3 (0xCC) trampoline in X64Engine with Microsoft x64 ABI args and RAX return', () => {
		const phys = new SimplePhysMemory(0x100000);
		const cr3 = 0x10000n;
		const nextPa = { pa: 0x11000n };
		const codeVa = 0xFFFFF80001000000n;
		const stackVa = 0xFFFFF80002000000n;
		map4kRaw(phys.ram, phys.view, cr3, nextPa, codeVa, 0x30000n);
		map4kRaw(phys.ram, phys.view, cr3, nextPa, stackVa, 0x40000n);

		const cpu = new X64Engine(phys);
		cpu.cr0 = CR0_PE | CR0_PG;
		cpu.cr4 = CR4_PAE;
		cpu.cr3 = cr3;
		cpu.msr.efer = EFER_LME | EFER_LMA | EFER_SCE;
		cpu.cpl = 0;
		cpu.syncMmu();

		const hle64 = new GuestKernelHle64(makePhysAdapter(phys), {
			trapOpcode: TRAP_OPCODE_INT3_NOP,
		});
		cpu.hle64 = hle64;
		assert.equal(hle64.isActive(), false);

		const trapVa = codeVa + 0x100n;
		const retRip = codeVa + 0x200n;
		let captured = null;

		const installed = hle64.installTrapAtVa(trapVa, cr3, {
			moduleName: 'testmod.sys',
			exportName: 'SumFiveArgs',
			handler: (ctx) => {
				const a0 = ctx.readArg(0);
				const a1 = ctx.readArg(1);
				const a2 = ctx.readArg(2);
				const a3 = ctx.readArg(3);
				const a4 = ctx.readArg(4);
				captured = [a0, a1, a2, a3, a4];
				ctx.recordSavedUs(42);
				return { kind: 'return', value: a0 + a1 + a2 + a3 + a4 };
			},
		});
		assert.ok(installed);
		assert.equal(hle64.isActive(), true);

		// Caller frame: [RSP] = return RIP, [RSP + 0x28] = 5th argument.
		const rsp = stackVa + 0x800n;
		phys.writeU64(0x40800n, retRip);
		phys.writeU64(0x40828n, 0x5000n);

		cpu.regs[REG64.RSP] = rsp;
		cpu.regs[REG64.RCX] = 0x1000n;
		cpu.regs[REG64.RDX] = 0x2000n;
		cpu.regs[REG64.R8] = 0x3000n;
		cpu.regs[REG64.R9] = 0x4000n;
		cpu.rip = trapVa;

		cpu.step();

		assert.deepEqual(captured, [0x1000n, 0x2000n, 0x3000n, 0x4000n, 0x5000n]);
		assert.equal(cpu.regs[REG64.RAX], 0xF000n);
		assert.equal(cpu.rip, retRip);
		assert.equal(cpu.regs[REG64.RSP], rsp + 8n);

		const stats = hle64.getTelemetry();
		assert.equal(stats.totalHits, 1);
		assert.equal(stats.totalSavedUs, 42);
	});

	it('dispatches UD2 (0x0F 0x0B) and registered SYSCALL (0x0F 0x05) trampolines without breaking normal SYSCALL', () => {
		const phys = new SimplePhysMemory(0x100000);
		const cr3 = 0x10000n;
		const nextPa = { pa: 0x11000n };
		const codeVa = 0xFFFFF80001000000n;
		const stackVa = 0xFFFFF80002000000n;
		map4kRaw(phys.ram, phys.view, cr3, nextPa, codeVa, 0x30000n);
		map4kRaw(phys.ram, phys.view, cr3, nextPa, stackVa, 0x40000n);

		const cpu = new X64Engine(phys);
		cpu.cr0 = CR0_PE | CR0_PG;
		cpu.cr4 = CR4_PAE;
		cpu.cr3 = cr3;
		cpu.msr.efer = EFER_LME | EFER_LMA | EFER_SCE;
		cpu.msr.lstar = 0xFFFFF80009990000n;
		cpu.msr.star = 0x001B000800000000n;
		cpu.cpl = 0;
		cpu.syncMmu();

		const hle64 = new GuestKernelHle64(makePhysAdapter(phys), {
			trapOpcode: TRAP_OPCODE_UD2,
		});
		cpu.hle64 = hle64;

		const ud2Va = codeVa + 0x100n;
		const syscallTrapVa = codeVa + 0x140n;
		const normalSyscallVa = codeVa + 0x180n;
		const retRip = codeVa + 0x300n;

		assert.ok(hle64.installTrapAtVa(ud2Va, cr3, {
			moduleName: 'ntoskrnl.exe',
			exportName: 'Ud2Probe',
			handler: (ctx) => ({ kind: 'return', value: (ctx.readArg(0) ?? 0n) ^ 0xAA55n }),
		}));
		assert.ok(hle64.installTrapAtVa(
			syscallTrapVa,
			cr3,
			{
				moduleName: 'ntdll.dll',
				exportName: 'SyscallProbe',
				userMode: true,
				handler: (ctx) => ({ kind: 'return', value: (ctx.readArg(1) ?? 0n) + 7n }),
			},
			new Uint8Array([0x0F, 0x05]),
		));

		// Write an unregistered SYSCALL at normalSyscallVa.
		phys.ram[0x30180] = 0x0F;
		phys.ram[0x30181] = 0x05;

		const rsp = stackVa + 0x700n;
		phys.writeU64(0x40700n, retRip);

		// 1. UD2 trap
		cpu.regs[REG64.RSP] = rsp;
		cpu.regs[REG64.RCX] = 0x1234n;
		cpu.rip = ud2Va;
		cpu.step();
		assert.equal(cpu.regs[REG64.RAX], 0x1234n ^ 0xAA55n);
		assert.equal(cpu.rip, retRip);

		// 2. Registered SYSCALL trap at CPL 3
		phys.writeU64(0x40700n, retRip);
		cpu.cpl = 3;
		cpu.regs[REG64.RSP] = rsp;
		cpu.regs[REG64.RDX] = 99n;
		cpu.rip = syscallTrapVa;
		cpu.step();
		assert.equal(cpu.regs[REG64.RAX], 106n);
		assert.equal(cpu.rip, retRip);
		assert.equal(cpu.cpl, 3);

		// 3. Unregistered SYSCALL still vectors to LSTAR
		cpu.rip = normalSyscallVa;
		cpu.step();
		assert.equal(cpu.rip, cpu.msr.lstar);
		assert.equal(cpu.regs[REG64.RCX], normalSyscallVa + 2n);
		assert.equal(cpu.cpl, 0);
	});

	it('wires GuestKernelHle64 onto VibeDosMachine and exposes getHle64Stats()', () => {
		const vm = new VibeDosMachine({ memoryMb: 4 });
		assert.equal(vm.cpu.x64.hle64, vm.guestKernelHle64);
		assert.equal(vm.guestKernelHle64.isActive(), false);
		assert.equal(vm.getHle64Stats().totalHits, 0);

		const cr3 = 0x100000n;
		const nextPa = { pa: 0x101000n };
		const codeVa = 0xFFFFF80001000000n;
		const stackVa = 0xFFFFF80002000000n;
		map4kRaw(vm.memory.ram, vm.memory.ramView, cr3, nextPa, codeVa, 0x120000n);
		map4kRaw(vm.memory.ram, vm.memory.ramView, cr3, nextPa, stackVa, 0x130000n);

		const x64 = vm.cpu.x64;
		x64.cr0 = CR0_PE | CR0_PG;
		x64.cr4 = CR4_PAE;
		x64.cr3 = cr3;
		x64.msr.efer = EFER_LME | EFER_LMA | EFER_SCE;
		x64.cpl = 0;
		x64.syncMmu();

		const trapVa = codeVa + 0x80n;
		const retRip = codeVa + 0x400n;
		const stallSpec = vm.guestKernelHle64.getSpec('ntoskrnl.exe', 'KeStallExecutionProcessor');
		assert.ok(stallSpec);
		assert.ok(vm.guestKernelHle64.installTrapAtVa(trapVa, cr3, stallSpec, TRAP_OPCODE_INT3_NOP));

		const rsp = stackVa + 0x600n;
		vm.memory.ramView.setBigUint64(0x130600, retRip, true);
		x64.regs[REG64.RSP] = rsp;
		x64.regs[REG64.RCX] = 250n;
		x64.rip = trapVa;

		x64.step();

		assert.equal(x64.rip, retRip);
		assert.equal(x64.regs[REG64.RAX], 0n);
		assert.equal(x64.regs[REG64.RSP], rsp + 8n);

		const stats = vm.getHle64Stats();
		assert.equal(stats.totalHits, 1);
		assert.equal(stats.totalSavedUs, 250);
		assert.equal(stats.perTrap['ntoskrnl.exe!KeStallExecutionProcessor'].hits, 1);
	});
});
