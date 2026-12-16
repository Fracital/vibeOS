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

const { DosMemory } = await import('./memory.ts');
const { VibeDosMachine } = await import('./vibeDos.ts');
const { ChunkedRemoteIdeBlockDevice, VibeDosDedicatedWorker, supportsLegacyWindowScan } = await import('./vibeDosWorkerEntry.ts');
const {
	UHCI_CMD_CF,
	UHCI_CMD_EGSM,
	UHCI_CMD_FGR,
	UHCI_CMD_RS,
	UHCI_INTR_IOC,
	UHCI_INTR_RESUME,
	UHCI_PORT_PE,
	UHCI_PORT_PR,
	UHCI_PORT_RD,
	UHCI_PORT_SUSP,
	UHCI_REG_FRBASEADD,
	UHCI_REG_FRNUM,
	UHCI_REG_PORTSC1,
	UHCI_REG_PORTSC2,
	UHCI_REG_USBCMD,
	UHCI_REG_USBINTR,
	UHCI_REG_USBSTS,
	UHCI_STS_HCHALTED,
	UHCI_STS_RD,
	UHCI_STS_USBINT,
	UHCI_TD_CTRL_ACTIVE,
	UHCI_TD_CTRL_IOC,
	UHCI_TD_CTRL_NAK,
	USB_PID_IN,
	USB_UHCI_IO_BASE,
	UsbHidTablet,
} = await import('./usbTablet.ts');

function writePhys32(ram, addr, val) {
	const v = val >>> 0;
	ram[addr] = v & 0xFF;
	ram[addr + 1] = (v >>> 8) & 0xFF;
	ram[addr + 2] = (v >>> 16) & 0xFF;
	ram[addr + 3] = (v >>> 24) & 0xFF;
}

function readPhys32(ram, addr) {
	return (
		ram[addr] |
		(ram[addr + 1] << 8) |
		(ram[addr + 2] << 16) |
		(ram[addr + 3] << 24)
	) >>> 0;
}

function makeUhciToken(pid, devAddr, endpt, toggle, maxLen) {
	const rawMaxLen = maxLen === 0 ? 0x7FF : ((maxLen - 1) & 0x7FF);
	return (
		(pid & 0xFF) |
		((devAddr & 0x7F) << 8) |
		((endpt & 0x0F) << 15) |
		((toggle & 1) << 19) |
		(rawMaxLen << 21)
	) >>> 0;
}

function writeUhciTd(ram, tdAddr, linkPtr, ctrlStatus, token, bufPtr) {
	writePhys32(ram, tdAddr, linkPtr);
	writePhys32(ram, tdAddr + 4, ctrlStatus);
	writePhys32(ram, tdAddr + 8, token);
	writePhys32(ram, tdAddr + 12, bufPtr);
}

function setupConfiguredUsbKeyboard(uhci, mem, frameListBase, slotIndex = 6) {
	const ram = mem.ram;
	const qhAddr = frameListBase + 0x1000;
	const tdAddr = frameListBase + 0x1200;
	const bufAddr = frameListBase + 0x1A00;
	for (let i = 0; i < 1024; i++) {
		writePhys32(ram, frameListBase + i * 4, 0x00000001);
	}
	writePhys32(ram, frameListBase + slotIndex * 4, (qhAddr | 0x02) >>> 0);
	writePhys32(ram, qhAddr, 0x00000001);
	writePhys32(ram, qhAddr + 4, tdAddr);

	const ioBase = USB_UHCI_IO_BASE;
	mem.out32(ioBase + UHCI_REG_FRBASEADD, frameListBase);
	mem.out16(ioBase + UHCI_REG_USBINTR, UHCI_INTR_IOC);
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PR);
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PE);
	mem.out16(ioBase + UHCI_REG_USBCMD, UHCI_CMD_RS | UHCI_CMD_CF);

	const armTd = () => {
		ram.fill(0xAA, bufAddr, bufAddr + 8);
		writeUhciTd(
			ram,
			tdAddr,
			0x00000001,
			UHCI_TD_CTRL_ACTIVE | UHCI_TD_CTRL_IOC,
			makeUhciToken(USB_PID_IN, 2, 1, 0, 8),
			bufAddr,
		);
		writePhys32(ram, qhAddr + 4, tdAddr);
	};

	return { qhAddr, tdAddr, bufAddr, armTd };
}

test('1. USB keyboard 8-frame UHCI walk delivers Win+R and Ctrl+Esc without dropping keys', () => {
	const mem = new DosMemory(4);
	const uhci = new UsbHidTablet();
	uhci.attachToMemory(mem);

	const frameListBase = 0x20000;
	const { tdAddr, bufAddr, armTd } = setupConfiguredUsbKeyboard(uhci, mem, frameListBase, 6);

	// Configure Port 2 keyboard at address 2 via importState preserving UHCI registers.
	const state = uhci.exportState();
	state.kbDevAddress = 2;
	state.kbConfiguration = 1;
	uhci.importState(state, mem);
	assert.equal(uhci.isKeyboardActive(), true);

	// Helper to inject a scancode sequence from frame 0 while TD sits at frame 6 (8-frame schedule).
	const sendAndReadReport = (codes) => {
		armTd();
		mem.out16(USB_UHCI_IO_BASE + UHCI_REG_FRNUM, 0);
		mem.out16(USB_UHCI_IO_BASE + UHCI_REG_USBSTS, 0x001F);
		for (const sc of codes) {
			uhci.injectUsbKeyScancode(sc);
		}
		assert.equal((readPhys32(mem.ram, tdAddr + 4) & UHCI_TD_CTRL_ACTIVE) !== 0, false, 'TD at frame 6 completed within 8-frame walk');
		assert.equal((mem.in16(USB_UHCI_IO_BASE + UHCI_REG_USBSTS) & UHCI_STS_USBINT) !== 0, true);
		return Array.from(mem.ram.slice(bufAddr, bufAddr + 8));
	};

	// Win+R: Left GUI make (0xE0 0x5B), 'R' make (0x13), 'R' break (0x93), Left GUI break (0xE0 0xDB)
	assert.deepEqual(sendAndReadReport([0xE0, 0x5B]), [0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
	assert.deepEqual(sendAndReadReport([0x13]), [0x08, 0x00, 0x15, 0x00, 0x00, 0x00, 0x00, 0x00]);
	assert.deepEqual(sendAndReadReport([0x93]), [0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
	assert.deepEqual(sendAndReadReport([0xE0, 0xDB]), [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

	// Ctrl+Esc: Left Ctrl make (0x1D), Esc make (0x01), Esc break (0x81), Left Ctrl break (0x9D)
	assert.deepEqual(sendAndReadReport([0x1D]), [0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
	assert.deepEqual(sendAndReadReport([0x01]), [0x01, 0x00, 0x29, 0x00, 0x00, 0x00, 0x00, 0x00]);
	assert.deepEqual(sendAndReadReport([0x81]), [0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
	assert.deepEqual(sendAndReadReport([0x9D]), [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
});

test('2. Nested QH traversal updates nested QH element pointer without corrupting outer QH', () => {
	const mem = new DosMemory(4);
	const uhci = new UsbHidTablet();
	uhci.attachToMemory(mem);
	const ram = mem.ram;

	const frameListBase = 0x20000;
	const outerQh = 0x21000;
	const nestedQh = 0x21020;
	const td1 = 0x21100;
	const td2 = 0x21110;
	const buf1 = 0x21200;
	const buf2 = 0x21220;

	for (let i = 0; i < 1024; i++) {
		writePhys32(ram, frameListBase + i * 4, (outerQh | 0x02) >>> 0);
	}
	// Outer QH points horizontally to Terminate and vertically to nestedQh (QH bit 1 set)
	writePhys32(ram, outerQh, 0x00000001);
	writePhys32(ram, outerQh + 4, (nestedQh | 0x02) >>> 0);
	// Nested QH points horizontally to Terminate and vertically to td1 -> td2 -> Terminate
	writePhys32(ram, nestedQh, 0x00000001);
	writePhys32(ram, nestedQh + 4, td1);
	writeUhciTd(ram, td1, td2, UHCI_TD_CTRL_ACTIVE | UHCI_TD_CTRL_IOC, makeUhciToken(USB_PID_IN, 2, 1, 0, 8), buf1);
	writeUhciTd(ram, td2, 0x00000001, UHCI_TD_CTRL_ACTIVE | UHCI_TD_CTRL_IOC, makeUhciToken(USB_PID_IN, 2, 1, 1, 8), buf2);

	const ioBase = USB_UHCI_IO_BASE;
	mem.out32(ioBase + UHCI_REG_FRBASEADD, frameListBase);
	mem.out16(ioBase + UHCI_REG_USBINTR, UHCI_INTR_IOC);
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PR);
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PE);
	mem.out16(ioBase + UHCI_REG_USBCMD, UHCI_CMD_RS | UHCI_CMD_CF);

	const st = uhci.exportState();
	st.kbDevAddress = 2;
	st.kbConfiguration = 1;
	uhci.importState(st, mem);

	// Inject one key: td1 completes, td2 NAKs (so td2 stays active at nestedQh + 4).
	uhci.injectUsbKeyScancode(0x1E);

	assert.equal((readPhys32(ram, td1 + 4) & UHCI_TD_CTRL_ACTIVE) !== 0, false, 'td1 completed');
	assert.equal((readPhys32(ram, td2 + 4) & UHCI_TD_CTRL_ACTIVE) !== 0, true, 'td2 remains active after NAK');
	assert.equal((readPhys32(ram, td2 + 4) & UHCI_TD_CTRL_NAK) !== 0, true);
	assert.equal(readPhys32(ram, outerQh + 4), (nestedQh | 0x02) >>> 0, 'outer QH element pointer preserved');
	assert.equal(readPhys32(ram, nestedQh + 4), td2, 'nested QH element pointer advanced to td2');
});

test('3. Level-triggered IOAPIC IRQ10 tracks UHCI assertion and re-delivers on EOI when pending', () => {
	const vm = new VibeDosMachine({ memoryMb: 16 });
	const mem = vm.memory;
	const ram = mem.ram;

	// Enable Local APIC via SVR (0x0F0) and program IOAPIC GSI 10 as unmasked,
	// level-triggered (bit 15 = 1), vector 0x5A, dest 0.
	vm.apic.write32(0x0F0, 0x1FF);
	vm.ioApic.write32(0x00, 0x10 + 10 * 2);
	vm.ioApic.write32(0x10, (1 << 15) | 0x5A);
	vm.ioApic.write32(0x00, 0x10 + 10 * 2 + 1);
	vm.ioApic.write32(0x10, 0);

	const frameListBase = 0x20000;
	const qhAddr = 0x21000;
	const tdAddr = 0x21100;
	const bufAddr = 0x21200;
	for (let i = 0; i < 1024; i++) {
		writePhys32(ram, frameListBase + i * 4, (qhAddr | 0x02) >>> 0);
	}
	const armTabletTd = () => {
		writePhys32(ram, qhAddr, 0x00000001);
		writePhys32(ram, qhAddr + 4, tdAddr);
		writeUhciTd(ram, tdAddr, 0x00000001, UHCI_TD_CTRL_ACTIVE | UHCI_TD_CTRL_IOC, makeUhciToken(USB_PID_IN, 1, 1, 0, 6), bufAddr);
	};

	const ioBase = USB_UHCI_IO_BASE;
	mem.out32(ioBase + UHCI_REG_FRBASEADD, frameListBase);
	mem.out16(ioBase + UHCI_REG_USBINTR, UHCI_INTR_IOC);
	mem.out16(ioBase + UHCI_REG_PORTSC1, UHCI_PORT_PR);
	mem.out16(ioBase + UHCI_REG_PORTSC1, UHCI_PORT_PE);
	mem.out16(ioBase + UHCI_REG_USBCMD, UHCI_CMD_RS | UHCI_CMD_CF);
	const st = vm.usbTablet.exportState();
	st.devAddress = 1;
	st.configuration = 1;
	vm.usbTablet.importState(st, mem);

	// 1. Move #1 completes TD -> IRQ10 line stays asserted and remoteIrr is set.
	armTabletTd();
	vm.setMouseState(100, 100, 0);
	assert.notEqual(vm.ioApic.irqLineState & (1 << 10), 0, 'level-triggered IRQ10 line stays high while USBSTS pending');
	assert.notEqual(vm.ioApic.remoteIrr & (1 << 10), 0, 'remoteIrr set while ISR runs');

	// 2. Guest ISR clears USBSTS -> line lowers while remoteIrr is still set.
	mem.out16(ioBase + UHCI_REG_USBSTS, UHCI_STS_USBINT);
	assert.equal(vm.ioApic.irqLineState & (1 << 10), 0, 'IRQ10 line lowers once USBSTS cleared');

	// 3. Move #2 completes TD BEFORE EOI -> line rises again; EOI immediately re-delivers vector 0x5A!
	armTabletTd();
	vm.setMouseState(200, 150, 1);
	assert.notEqual(vm.ioApic.irqLineState & (1 << 10), 0);

	// Consume first vector 0x5A from LAPIC IRR/ISR and trigger EOI via LAPIC EOI register (0x0B0).
	const vec1 = vm.apic.takePendingVector();
	assert.equal(vec1, 0x5A);
	vm.apic.write32(0x0B0, 0);

	// After EOI, IOAPIC must have re-delivered 0x5A because move #2 left IRQ10 asserted.
	assert.equal(vm.apic.takePendingVector(), 0x5A);
});

test('4. Relative click without prior mouseMove keeps motion separate from button-down edge', () => {
	const vm = new VibeDosMachine({ memoryMb: 16 });
	vm.memory.enablePs2AuxMouse();
	vm.setMouseState(100, 100, 0);
	vm.memory.kbdQueue.length = 0;

	// Click directly at (200, 150) without prior mouseMove to (200, 150): motion packets must
	// carry buttons=0, followed by a zero-delta packet carrying buttons=1.
	vm.setMouseState(200, 150, 1);
	const bytes = vm.memory.kbdQueue.map((e) => e.byte);
	assert.ok(bytes.length >= 6 && bytes.length % 3 === 0, 'at least two 3-byte PS/2 packets emitted');
	for (let i = 0; i < bytes.length - 3; i += 3) {
		assert.equal(bytes[i] & 0x07, 0, 'motion packet must not assert mouse buttons');
	}
	const lastPkt = bytes.slice(-3);
	assert.equal(lastPkt[0] & 0x07, 1, 'final click packet asserts left button');
	assert.equal(lastPkt[1], 0, 'final click packet has dx=0');
	assert.equal(lastPkt[2], 0, 'final click packet has dy=0');
});

test('5. Worker applyMouseInput separates guestMouseSync nudge from button edge and skips 64-bit full-RAM scan', () => {
	const posted = [];
	const worker = new VibeDosDedicatedWorker((msg) => posted.push(msg));
	const machine = new VibeDosMachine({ memoryMb: 16 });
	const ram = machine.memory.ram;

	// Enable 640x480 SVGA and plant a Win16 USER.EXE ptCursor signature at 0x45737.
	const writeVbe = (idx, val) => {
		machine.memory.out16(0x01CE, idx);
		machine.memory.out16(0x01CF, val);
	};
	writeVbe(4, 0x00);
	writeVbe(1, 640);
	writeVbe(2, 480);
	writeVbe(3, 32);
	writeVbe(4, 0x41);
	const ptAddr = 0x45737;
	const prefix = [0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
	ram.set(prefix, ptAddr - 10);
	// x=320, y=240, px=320, py=240, clip=(0, 0, 640, 480)
	const w16 = (off, val) => {
		ram[off] = val & 0xFF;
		ram[off + 1] = (val >> 8) & 0xFF;
	};
	w16(ptAddr, 320);
	w16(ptAddr + 2, 240);
	w16(ptAddr + 4, 320);
	w16(ptAddr + 6, 240);
	w16(ptAddr + 8, 0);
	w16(ptAddr + 10, 0);
	w16(ptAddr + 12, 640);
	w16(ptAddr + 14, 480);

	const deltas = [];
	machine.moveMouseDelta = (dx, dy, buttons) => deltas.push({ dx, dy, buttons });
	worker.machine = machine;

	// First input is a direct click at (200, 150) without prior move: nudge dx=1 has buttons=0,
	// and button-down arrives as dx=0, buttons=1.
	worker.applyMouseInput(200, 150, 1, false);
	assert.deepEqual(deltas, [
		{ dx: 1, dy: 0, buttons: 0 },
		{ dx: 0, dy: 0, buttons: 1 },
	]);

	// In 64-bit long mode (tiny81/tiny11), guestMouseSync must be skipped even when USB tablet is inactive.
	let detectCalled = false;
	worker.guestMouseSync.reset();
	worker.guestMouseSync.apply = () => {
		detectCalled = true;
		return false;
	};
	machine.cpu.isLongMode64 = () => true;
	worker.applyMouseInput(210, 160, 0, false);
	assert.equal(detectCalled, false, '64-bit guests skip guestMouseSync full-RAM scan');
});

test('6. ChunkedRemoteIdeBlockDevice evicts oldest non-zero chunks even when chunk 0 is oldest', () => {
	const dev = new ChunkedRemoteIdeBlockDevice(
		{ url: 'https://example.test/tiny11.img', totalSize: 64 * 262_144, chunkSize: 262_144, useParts: true },
		() => {},
		8,
	);
	const chunk = new Uint8Array(262_144);
	// Seed chunk 0 first, then 20 more chunks: chunk 0 stays pinned while cache stays bounded at 8.
	for (let i = 0; i <= 20; i++) {
		dev.seedChunk(i, chunk);
	}
	assert.equal(dev.getCachedChunkCount(), 8);
});

test('7. Tablet and keyboard signal UHCI remote wakeup when suspended', () => {
	const vm = new VibeDosMachine({ memoryMb: 16 });
	const mem = vm.memory;
	const uhci = vm.usbTablet;

	// Enable Local APIC and level-triggered IOAPIC IRQ10 -> vector 0x5A.
	vm.apic.write32(0x0F0, 0x1FF);
	vm.ioApic.write32(0x00, 0x10 + 10 * 2);
	vm.ioApic.write32(0x10, (1 << 15) | 0x5A);
	vm.ioApic.write32(0x00, 0x10 + 10 * 2 + 1);
	vm.ioApic.write32(0x10, 0);

	const ioBase = USB_UHCI_IO_BASE;
	mem.out32(ioBase + UHCI_REG_FRBASEADD, 0x20000);
	mem.out16(ioBase + UHCI_REG_PORTSC1, UHCI_PORT_PR);
	mem.out16(ioBase + UHCI_REG_PORTSC1, UHCI_PORT_PE);
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PR);
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PE);

	const st = uhci.exportState();
	st.devAddress = 1;
	st.configuration = 1;
	st.kbDevAddress = 2;
	st.kbConfiguration = 1;
	uhci.importState(st, mem);

	// Guest puts controller in Global Suspend + Port 1 & Port 2 suspend with INTR_RESUME enabled.
	mem.out16(ioBase + UHCI_REG_USBINTR, UHCI_INTR_IOC | UHCI_INTR_RESUME);
	mem.out16(ioBase + UHCI_REG_PORTSC1, UHCI_PORT_PE | UHCI_PORT_SUSP);
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PE | UHCI_PORT_SUSP);
	mem.out16(ioBase + UHCI_REG_USBCMD, UHCI_CMD_EGSM);

	assert.equal(uhci.isRunning(), false);
	assert.notEqual(mem.in16(ioBase + UHCI_REG_USBSTS) & UHCI_STS_HCHALTED, 0);
	assert.equal(uhci.isActive(), true, 'configured tablet in UHCI suspend stays active for wakeup');
	assert.equal(uhci.isKeyboardActive(), true, 'configured keyboard in UHCI suspend stays active for wakeup');

	uhci.setAbsolutePosition(100, 200, 1024, 768, 1, 0);
	assert.notEqual(mem.in16(ioBase + UHCI_REG_USBSTS) & UHCI_STS_RD, 0);
	assert.notEqual(mem.in16(ioBase + UHCI_REG_PORTSC1) & UHCI_PORT_RD, 0);
	assert.equal(uhci.exportState().reportPending, true);
	assert.equal(uhci.isIrqAsserted(), true);
	assert.notEqual(vm.ioApic.irqLineState & (1 << 10), 0);
	assert.equal(vm.apic.takePendingVector(), 0x5A);

	// Clear STS_RD + port 1 RD and test keyboard wakeup on port 2.
	mem.out16(ioBase + UHCI_REG_USBSTS, UHCI_STS_RD);
	mem.out16(ioBase + UHCI_REG_PORTSC1, UHCI_PORT_PE);
	assert.equal(mem.in16(ioBase + UHCI_REG_PORTSC1) & UHCI_PORT_RD, 0);
	vm.apic.write32(0x0B0, 0);
	assert.equal(vm.ioApic.irqLineState & (1 << 10), 0);

	uhci.injectUsbKeyScancode(0x1E, false);
	assert.notEqual(mem.in16(ioBase + UHCI_REG_USBSTS) & UHCI_STS_RD, 0);
	assert.notEqual(mem.in16(ioBase + UHCI_REG_PORTSC2) & UHCI_PORT_RD, 0);
	assert.ok(uhci.exportState().kbReportQueue.length > 0);
	assert.equal(uhci.isIrqAsserted(), true);
	assert.notEqual(vm.ioApic.irqLineState & (1 << 10), 0);
	assert.equal(vm.apic.takePendingVector(), 0x5A);

	// Clearing USBSTS and driving Force Global Resume (CMD_FGR) asserts STS_RD and clears PORT_RD on resume.
	mem.out16(ioBase + UHCI_REG_USBSTS, UHCI_STS_RD);
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PE);
	assert.equal(mem.in16(ioBase + UHCI_REG_PORTSC2) & UHCI_PORT_RD, 0);
	vm.apic.write32(0x0B0, 0);
	mem.out16(ioBase + UHCI_REG_USBCMD, UHCI_CMD_FGR);
	assert.notEqual(mem.in16(ioBase + UHCI_REG_USBSTS) & UHCI_STS_RD, 0);
	assert.equal(vm.apic.takePendingVector(), 0x5A);
});

test('8. supportsLegacyWindowScan skips known-unsupported guests and keeps supported ones enabled', () => {
	const unsupportedUrls = [
		'https://pages.eli.gift/vibedos/extents/winnt351.vext.br',
		'https://pages.eli.gift/vibedos/extents/winnt31.vext.br',
		'https://pages.eli.gift/vibedos/extents/reactos.vext.br',
		'https://pages.eli.gift/vibedos/images/win101-extras.img',
		'https://pages.eli.gift/vibedos/extents/win2.vext.br',
		'https://pages.eli.gift/vibedos/images/windows2.img',
		'https://pages.eli.gift/vibedos/extents/win30.vext.br',
		'https://pages.eli.gift/vibedos/extents/msdos.vext.br',
		'https://pages.eli.gift/vibedos/extents/freedos.vext.br',
		'https://pages.eli.gift/vibedos/extents/drdos9.vext.br',
		'https://pages.eli.gift/vibedos/extents/bl3-5.vext.br',
		'https://pages.eli.gift/vibedos/images/TinyCore-11.0.iso',
		'https://pages.eli.gift/vibedos/extents/openbsd.vext.br',
		'https://pages.eli.gift/vibedos/extents/freebsd.vext.br',
		'https://pages.eli.gift/vibedos/extents/netbsd.vext.br',
	];
	for (const url of unsupportedUrls) {
		assert.equal(supportsLegacyWindowScan(url), false, `expected skip for ${url}`);
	}
	for (const splash of ['win1', 'win2', 'win30', 'winnt31', 'winnt35']) {
		assert.equal(supportsLegacyWindowScan(null, splash), false, `expected skip for splash ${splash}`);
	}

	const supportedUrls = [
		'https://pages.eli.gift/vibedos/extents/winxp.vext.br',
		'https://pages.eli.gift/vibedos/extents/win2k.vext.br',
		'https://pages.eli.gift/vibedos/extents/win2k-smp.vext.br',
		'https://pages.eli.gift/vibedos/extents/winnt4.vext.br',
		'https://pages.eli.gift/vibedos/extents/win95.vext.br',
		'https://pages.eli.gift/vibedos/extents/win98.vext.br',
		'https://pages.eli.gift/vibedos/extents/winme.vext.br',
		'https://pages.eli.gift/vibedos/extents/win31.vext.br',
		'https://pages.eli.gift/vibedos/extents/win7.vext.br',
		'https://pages.eli.gift/vibedos/tiny7-x86.img',
		'https://example.test/custom.img',
		null,
		undefined,
	];
	for (const url of supportedUrls) {
		assert.equal(supportsLegacyWindowScan(url), true, `expected enabled for ${String(url)}`);
	}
	assert.equal(supportsLegacyWindowScan(null, 'winxp'), true);
	assert.equal(supportsLegacyWindowScan(null, 'win7'), true);

	// Worker maybeReportGuestWindows must skip scanning guest RAM for unsupported guests.
	const worker = new VibeDosDedicatedWorker(() => {});
	const machine = new VibeDosMachine({ memoryMb: 16 });
	machine.cpu.mmu.cr0 = 0x80000001;
	machine.svga.isEnabled = () => true;
	let detectCalled = false;
	worker.machine = machine;
	worker.guestWindowsWatch = { children: false, hideCursor: false, intervalMs: 16 };
	worker.lastHdaRemote = { url: 'https://pages.eli.gift/vibedos/extents/winnt351.vext.br', totalSize: 0, chunkSize: 0, useParts: false };
	worker.guestWindowSync.detect = () => {
		detectCalled = true;
		return null;
	};
	worker.maybeReportGuestWindows();
	assert.equal(detectCalled, false, 'winnt351 skips GuestWindowSync.detect');

	worker.lastHdaRemote = { url: 'https://pages.eli.gift/vibedos/extents/winxp.vext.br', totalSize: 0, chunkSize: 0, useParts: false };
	worker.maybeReportGuestWindows();
	assert.equal(detectCalled, true, 'winxp runs GuestWindowSync.detect');
});
