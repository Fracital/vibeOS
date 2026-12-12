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

const { PciBus } = await import('./pci.ts');
const { VibeDosMachine } = await import('./vibeDos.ts');
const { PIR_ROM_PHYS } = await import('./bios.ts');

function entryFor(entries, slot) {
	for (let o = 0; o < entries.length; o += 16) {
		if (entries[o + 1] === slot << 3) return entries.subarray(o, o + 16);
	}
	return null;
}

test('$PIR table routes each PCI device to a link wired to its interrupt line', () => {
	const bus = new PciBus({ nicIrq: 10, ahciMmioBase: 0xFEB00000, ahciIrq: 11, enableVmmDev: true });
	const r = bus.buildIrqRouting();
	const t = r.table;
	assert.equal(String.fromCharCode(...t.subarray(0, 4)), '$PIR');
	assert.equal(t[4] | (t[5] << 8), 0x0100);
	assert.equal(t[6] | (t[7] << 8), t.length);
	assert.equal(t.length, 32 + r.entries.length);
	assert.equal(t.reduce((a, b) => a + b, 0) & 0xFF, 0);
	assert.equal(t[9], 0x08);

	const router = bus.getDevice(0, 1, 0);
	const check = (slot, pin, irq) => {
		const e = entryFor(r.entries, slot);
		assert.ok(e, `slot ${slot} listed`);
		const link = e[2 + (pin - 1) * 3];
		const bitmap = e[3 + (pin - 1) * 3] | (e[4 + (pin - 1) * 3] << 8);
		assert.ok(link >= 0x60 && link <= 0x63, `slot ${slot} link ${link}`);
		assert.equal(router.config[link], irq);
		assert.equal(bitmap, 1 << irq);
	};
	check(3, 1, 10); // RTL8029
	check(1, 4, 10); // UHCI shares IRQ 10 with the NIC, so the same link
	check(4, 1, 11); // AHCI
	check(5, 1, 9); // VMMDev
	assert.equal(entryFor(r.entries, 3)[2], entryFor(r.entries, 1)[2 + 9]);
	assert.equal(entryFor(r.entries, 2), null, 'VGA has no interrupt pin');
	assert.equal(r.pciIrqs, (1 << 9) | (1 << 10) | (1 << 11));
});

test('the machine ROM carries $PIR and the PIIX3 PIRQ registers match it', () => {
	const vm = new VibeDosMachine({ memoryMb: 16, cpuCount: 1 });
	const sig = [0, 1, 2, 3].map((i) => String.fromCharCode(vm.memory.read8(PIR_ROM_PHYS + i))).join('');
	assert.equal(sig, '$PIR');
	assert.equal(PIR_ROM_PHYS & 0xF, 0);
	const size = vm.memory.read8(PIR_ROM_PHYS + 6) | (vm.memory.read8(PIR_ROM_PHYS + 7) << 8);
	let sum = 0;
	for (let i = 0; i < size; i++) sum += vm.memory.read8(PIR_ROM_PHYS + i);
	assert.equal(sum & 0xFF, 0);
	// the router registers survive into the live config space
	vm.memory.out32(0xCF8, 0x80000860);
	const pirq = vm.memory.in32(0xCFC);
	assert.notEqual(pirq & 0xFF, 0x80);
});

test('VBoxVmmDev (80EE:CAFE) is hidden from PCI by default to avoid Found New Hardware popups', () => {
	const bus = new PciBus();
	assert.equal(bus.getDevice(0, 5, 0), null, 'slot 5 must be absent by default');

	const vm = new VibeDosMachine({ memoryMb: 8 });
	vm.memory.out32(0xCF8, 0x80002800); // Bus 0, Slot 5, Func 0, reg 0x00
	assert.equal(vm.memory.in32(0xCFC), 0xFFFFFFFF, 'PCI 00:05.0 must read all-ones by default');

	const optInBus = new PciBus({ enableVmmDev: true });
	assert.notEqual(optInBus.getDevice(0, 5, 0), null, 'slot 5 is present when enableVmmDev is true');
	assert.notEqual(optInBus.removeVmmDev(), null);
	assert.equal(optInBus.getDevice(0, 5, 0), null);
});
