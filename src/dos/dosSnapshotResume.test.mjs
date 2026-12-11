import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VibeDosMachine } = await import('./vibeDos.ts');
const { DosMemory } = await import('./memory.ts');
const { repairSnapshotInterruptState } = await import('./snapshot.ts');
const { createApCpuOnSharedRam } = await import('./vibeDosApWorker.ts');

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// set 1 make codes for the characters typed below
const SCANCODES = { d: 0x20, i: 0x17, r: 0x13, '\r': 0x1c };

function restoreFloppyState(stateName, floppyName) {
	const fda = new Uint8Array(fs.readFileSync(path.join(repo, 'scripts/v86/images', floppyName)));
	const vm = new VibeDosMachine({ memoryMb: 16, cpuCount: 2 });
	vm.attachDiskImage(0x00, fda, false);
	assert.ok(vm.bootDiskImage(fda, 0x00));
	const br = fs.readFileSync(path.join(repo, 'public/vibedos-states', `${stateName}.vds.br`));
	vm.restoreState(new Uint8Array(zlib.brotliDecompressSync(br)));
	return vm;
}

function run(vm, frames) {
	for (let i = 0; i < frames; i++) vm.stepFrame(200_000);
}

function typeHardware(vm, text) {
	for (const ch of text) {
		vm.injectHardwareScancode(SCANCODES[ch]);
		run(vm, 3);
		vm.injectHardwareScancode(SCANCODES[ch] | 0x80);
		run(vm, 3);
	}
}

function textScreen(vm) {
	const ram = vm.memory.ram;
	let out = '';
	for (let i = 0; i < 80 * 25; i++) {
		const ch = ram[0xB8000 + i * 2];
		out += ch >= 0x20 && ch < 0x7F ? String.fromCharCode(ch) : ' ';
		if (i % 80 === 79) out += '\n';
	}
	return out;
}

for (const [stateName, floppyName, listed] of [
	['msdos', 'msdos4.img', /File\(s\)/i],
	['freedos', 'freedos722.img', /file\(s\)/i],
]) {
	test(`${stateName}.vds.br resumes, takes typed "dir" through the 8042 and marks the text screen dirty`, () => {
		const vm = restoreFloppyState(stateName, floppyName);
		run(vm, 10);
		// the worker publishes text frames only when vga.dirty is set (VibeDosMachine.renderDirtyFrame)
		vm.renderDirtyFrame(undefined, true);
		assert.equal(vm.vga.dirty, false);
		const before = textScreen(vm);
		typeHardware(vm, 'dir\r');
		run(vm, 60);
		const after = textScreen(vm);
		assert.notEqual(after, before);
		assert.match(after, listed);
		assert.equal(vm.vga.dirty, true, 'BIOS console output must mark the text screen dirty');
		const ram = vm.memory.ram;
		assert.equal(ram[0x41A] | (ram[0x41B] << 8), ram[0x41C] | (ram[0x41D] << 8), 'BIOS keyboard buffer drained');
		assert.equal(vm.memory.picMaster.isr, 0);
		assert.ok(vm.memory.isKeyboardControllerIdle());
	});
}

test('restore repair clears PIC in-service bits left by an idle guest and repoints default IRQ vectors', () => {
	const vm = restoreFloppyState('msdos', 'msdos4.img');
	vm.memory.picMaster.isr = 0x04;
	vm.memory.picSlave.isr = 0x40;
	vm.cpu.halted = true;
	vm.cpu.eflags |= 0x200;
	// pre-2026-12-11 BIOS default IRET on IRQ 14 (INT 76h)
	vm.memory.setInterruptVector(0x76, 0xF000, 0x1000 + 0x3F * 8);
	const res = repairSnapshotInterruptState(vm);
	assert.equal(res.clearedIsr, 0x4004);
	assert.equal(vm.memory.picMaster.isr, 0);
	assert.equal(vm.memory.picSlave.isr, 0);
	assert.deepEqual(vm.memory.getInterruptVector(0x76), { seg: 0xF000, off: 0xF400 + 14 * 16 });

	// a running CPU may be inside a handler: leave its in-service bit alone
	vm.cpu.halted = false;
	vm.memory.picMaster.isr = 0x08;
	assert.equal(repairSnapshotInterruptState(vm).clearedIsr, 0);
	assert.equal(vm.memory.picMaster.isr, 0x08);
});

test('fresh BIOS default handler for an unclaimed hardware IRQ sends EOI', () => {
	const vm = new VibeDosMachine({ memoryMb: 16 });
	const vec = vm.memory.getInterruptVector(0x76);
	assert.deepEqual(vec, { seg: 0xF000, off: 0xF400 + 14 * 16 });
	vm.memory.picSlave.isr = 0x40;
	vm.memory.picMaster.isr = 0x04;
	// run the stub at F000:F4E0 from a real-mode stack
	vm.cpu.cs = 0xF000;
	vm.cpu.ip = vec.off;
	vm.cpu.ss = 0x0000;
	vm.cpu.sp = 0x7000;
	vm.cpu.halted = false;
	for (let i = 0; i < 6; i++) vm.cpu.step();
	assert.equal(vm.memory.picSlave.isr, 0);
	assert.equal(vm.memory.picMaster.isr, 0);
});

test('an SMP AP attaching to shared RAM keeps the live BIOS data area', () => {
	const vm = new VibeDosMachine({ memoryMb: 16, cpuCount: 2, shared: true });
	const ram = vm.memory.ram;
	ram[0x41A] = 0x26;
	ram[0x41C] = 0x26;
	ram[0x413] = 0x80;
	ram[0x40E] = 0x00;
	ram[0x40F] = 0x00;
	const before = ram.slice(0x400, 0x500);
	createApCpuOnSharedRam(vm.memory.backingBuffer, 1, 2);
	assert.deepEqual(ram.slice(0x400, 0x500), before);
	// a standalone DosMemory still gets the power-on defaults
	const fresh = new DosMemory({ memoryMb: 1 });
	assert.equal(fresh.ram[0x41A], 0x1E);
});
