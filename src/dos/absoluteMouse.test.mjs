import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VibeDosMachine, inspectVibeDosSnapshot } = await import('./vibeDos.ts');
const {
	VMMOUSE_CMD_ABSPOINTER_COMMAND,
	VMMOUSE_CMD_ABSPOINTER_DATA,
	VMMOUSE_CMD_ABSPOINTER_STATUS,
	VMMOUSE_CMD_GETVERSION,
	VMMOUSE_ERROR_STATUS,
	VMMOUSE_LEFT_BUTTON,
	VMMOUSE_MAGIC,
	VMMOUSE_MIDDLE_BUTTON,
	VMMOUSE_RIGHT_BUTTON,
	VMMOUSE_SUBCMD_DISABLE,
	VMMOUSE_SUBCMD_ENABLE,
	VMMOUSE_SUBCMD_REQUEST_ABSOLUTE,
	VMMOUSE_SUBCMD_REQUEST_RELATIVE,
	VMMOUSE_VERSION,
	VMMOUSE_VERSION_ID,
	VMPORT_PORT,
	scaleToVmMouseCoord,
} = await import('./vmmouse.ts');
const {
	UHCI_CMD_CF,
	UHCI_CMD_RS,
	UHCI_INTR_IOC,
	UHCI_PORT_CCS,
	UHCI_PORT_PE,
	UHCI_PORT_PR,
	UHCI_REG_FRBASEADD,
	UHCI_REG_PORTSC1,
	UHCI_REG_USBCMD,
	UHCI_REG_USBINTR,
	UHCI_REG_USBSTS,
	UHCI_STS_HCHALTED,
	UHCI_STS_USBINT,
	UHCI_TD_CTRL_ACTIVE,
	UHCI_TD_CTRL_IOC,
	UHCI_TD_CTRL_NAK,
	USB_PID_IN,
	USB_PID_OUT,
	USB_PID_SETUP,
	USB_TABLET_HID_REPORT_DESC,
	USB_TABLET_MAX_COORD,
	USB_TABLET_PRODUCT_ID,
	USB_TABLET_VENDOR_ID,
	USB_UHCI_DEFAULT_IRQ,
	USB_UHCI_DEVICE_ID,
	USB_UHCI_IO_BASE,
	USB_UHCI_VENDOR_ID,
	scaleToUsbTabletCoord,
} = await import('./usbTablet.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATES_DIR = path.resolve(__dirname, '../../public/vibedos-states');

function setSvgaResolution(vm, width, height, bpp = 32) {
	const writeVbe = (idx, val) => {
		vm.memory.out16(0x01CE, idx);
		vm.memory.out16(0x01CF, val);
	};
	writeVbe(4, 0x00);
	writeVbe(1, width);
	writeVbe(2, height);
	writeVbe(3, bpp);
	writeVbe(4, 0x41);
}

// Execute a real 32-bit `IN EAX, DX` (0x66 0xED) instruction on Cpu16 in real mode.
function runVmportIn(vm, cmd, ebx = 0) {
	const codePhys = 0x0500;
	vm.memory.write8(codePhys, 0x66); // operand-size override -> IN EAX, DX
	vm.memory.write8(codePhys + 1, 0xED);
	vm.cpu.cs = 0x0000;
	vm.cpu.ip = codePhys;
	vm.cpu.eax = VMMOUSE_MAGIC;
	vm.cpu.ebx = ebx >>> 0;
	vm.cpu.ecx = cmd >>> 0;
	vm.cpu.edx = VMPORT_PORT;
	vm.cpu.halted = false;
	vm.cpu.terminated = false;
	const executed = vm.cpu.run(1);
	assert.equal(executed, 1);
	return {
		eax: vm.cpu.eax >>> 0,
		ebx: vm.cpu.ebx >>> 0,
		ecx: vm.cpu.ecx >>> 0,
		edx: vm.cpu.edx >>> 0,
	};
}

function readPci32(mem, bus, slot, func, offset) {
	const addr = (0x80000000 | ((bus & 0xFF) << 16) | ((slot & 0x1F) << 11) | ((func & 0x07) << 8) | (offset & 0xFC)) >>> 0;
	mem.out32(0xCF8, addr);
	return mem.in32(0xCFC) >>> 0;
}

function writePhys32(ram, addr, val) {
	const v = val >>> 0;
	ram[addr] = v & 0xFF;
	ram[addr + 1] = (v >>> 8) & 0xFF;
	ram[addr + 2] = (v >>> 16) & 0xFF;
	ram[addr + 3] = (v >>> 24) & 0xFF;
}

function readPhys32(ram, addr) {
	return (ram[addr] | (ram[addr + 1] << 8) | (ram[addr + 2] << 16) | (ram[addr + 3] << 24)) >>> 0;
}

function makeUhciToken(pid, devAddr, endpt, toggle, maxBytes) {
	const maxLenField = maxBytes <= 0 ? 0x7FF : ((maxBytes - 1) & 0x7FF);
	return (
		(pid & 0xFF) |
		((devAddr & 0x7F) << 8) |
		((endpt & 0x0F) << 15) |
		((toggle & 0x01) << 19) |
		(maxLenField << 21)
	) >>> 0;
}

function writeUhciTd(ram, addr, linkPtr, ctrlStatus, token, bufPtr) {
	writePhys32(ram, addr, linkPtr);
	writePhys32(ram, addr + 4, ctrlStatus);
	writePhys32(ram, addr + 8, token);
	writePhys32(ram, addr + 12, bufPtr);
}

// Run a USB control transfer (SETUP + optional IN data chunks + status stage) through UHCI DMA.
function runUhciControlTransfer(vm, ioBase, frameListBase, devAddr, setupBytes, inLength) {
	const ram = vm.memory.ram;
	const qhAddr = frameListBase + 0x1000;
	const tdBase = frameListBase + 0x1100;
	const setupBuf = frameListBase + 0x1800;
	const dataBuf = frameListBase + 0x1900;

	for (let i = 0; i < 8; i++) ram[setupBuf + i] = setupBytes[i] & 0xFF;
	ram.fill(0, dataBuf, dataBuf + Math.max(8, inLength));

	let tdIndex = 0;
	const tdAddr = (i) => tdBase + i * 16;

	// Build chain of TDs: SETUP -> IN* -> OUT (status) or SETUP -> IN (0-len status)
	const tds = [];
	tds.push({
		ctrl: UHCI_TD_CTRL_ACTIVE,
		token: makeUhciToken(USB_PID_SETUP, devAddr, 0, 0, 8),
		buf: setupBuf,
	});

	if (inLength > 0) {
		let offset = 0;
		let toggle = 1;
		while (offset < inLength) {
			const chunk = Math.min(8, inLength - offset);
			tds.push({
				ctrl: UHCI_TD_CTRL_ACTIVE,
				token: makeUhciToken(USB_PID_IN, devAddr, 0, toggle, chunk),
				buf: dataBuf + offset,
			});
			offset += chunk;
			toggle ^= 1;
		}
		tds.push({
			ctrl: UHCI_TD_CTRL_ACTIVE | UHCI_TD_CTRL_IOC,
			token: makeUhciToken(USB_PID_OUT, devAddr, 0, 1, 0),
			buf: 0,
		});
	} else {
		tds.push({
			ctrl: UHCI_TD_CTRL_ACTIVE | UHCI_TD_CTRL_IOC,
			token: makeUhciToken(USB_PID_IN, devAddr, 0, 1, 0),
			buf: 0,
		});
	}

	for (let i = 0; i < tds.length; i++) {
		const nextLink = i + 1 < tds.length ? tdAddr(i + 1) : 0x00000001;
		writeUhciTd(ram, tdAddr(i), nextLink, tds[i].ctrl, tds[i].token, tds[i].buf);
		tdIndex++;
	}

	// QH points horizontally to Terminate (1), vertically to tdAddr(0)
	writePhys32(ram, qhAddr, 0x00000001);
	writePhys32(ram, qhAddr + 4, tdAddr(0));

	// Point all 1024 frame list entries at the QH (bit 1 = QH)
	for (let i = 0; i < 1024; i++) {
		writePhys32(ram, frameListBase + i * 4, (qhAddr | 0x02) >>> 0);
	}

	vm.usbTablet.processFrame();

	for (let i = 0; i < tdIndex; i++) {
		const ctrl = readPhys32(ram, tdAddr(i) + 4);
		assert.equal((ctrl & UHCI_TD_CTRL_ACTIVE) !== 0, false, `TD ${i} must complete`);
	}

	// Clear USBINT after verifying it fired
	assert.equal((vm.memory.in16(ioBase + UHCI_REG_USBSTS) & UHCI_STS_USBINT) !== 0, true);
	vm.memory.out16(ioBase + UHCI_REG_USBSTS, UHCI_STS_USBINT);

	return ram.slice(dataBuf, dataBuf + inLength);
}

test('1. VMMouse backdoor handshake and exact 0..65535 scaling across 640x480, 800x600, and 1024x768', () => {
	const vm = new VibeDosMachine();

	// GETVERSION returns version 6 and magic 'VMXh' in EBX
	const ver = runVmportIn(vm, VMMOUSE_CMD_GETVERSION, 0);
	assert.equal(ver.eax, VMMOUSE_VERSION);
	assert.equal(ver.ebx, VMMOUSE_MAGIC);

	// Disabled status returns 0xFFFF0000
	const beforeEnable = runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_STATUS, 0);
	assert.equal(beforeEnable.eax, VMMOUSE_ERROR_STATUS);

	// ENABLE pushes VMMOUSE_VERSION_ID ('JUB4') into the queue
	runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_COMMAND, VMMOUSE_SUBCMD_ENABLE);
	const stId = runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_STATUS, 0);
	assert.equal(stId.eax & 0xFFFF, 1);

	const idRead = runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_DATA, 1);
	assert.equal(idRead.eax, VMMOUSE_VERSION_ID);

	// REQUEST_ABSOLUTE switches VMMouse into absolute mode
	runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_COMMAND, VMMOUSE_SUBCMD_REQUEST_ABSOLUTE);
	assert.equal(vm.vmmouse.isAbsoluteActive(), true);
	assert.equal(vm.isAbsoluteMouseActive(), true);
	assert.equal(vm.isGuestMouseActive(), true);

	// Verify exact 0..65535 coordinates and button bitmask across 640x480, 800x600, and 1024x768
	const modes = [
		{ w: 640, h: 480, points: [[0, 0, 0], [320, 240, 1], [639, 479, 2]] },
		{ w: 800, h: 600, points: [[0, 0, 0], [400, 300, 4], [799, 599, 3]] },
		{ w: 1024, h: 768, points: [[0, 0, 0], [512, 384, 5], [1023, 767, 7]] },
	];

	for (const mode of modes) {
		setSvgaResolution(vm, mode.w, mode.h, 32);
		for (const [px, py, btn] of mode.points) {
			vm.setMouseState(px, py, btn);
			const st = runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_STATUS, 0);
			assert.equal(st.eax & 0xFFFF, 4);

			const data = runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_DATA, 4);
			const expectedFlags =
				((btn & 1) ? VMMOUSE_LEFT_BUTTON : 0) |
				((btn & 2) ? VMMOUSE_RIGHT_BUTTON : 0) |
				((btn & 4) ? VMMOUSE_MIDDLE_BUTTON : 0);
			assert.equal(data.eax, expectedFlags);
			assert.equal(data.ebx, scaleToVmMouseCoord(px, mode.w));
			assert.equal(data.ecx, scaleToVmMouseCoord(py, mode.h));
			assert.equal(data.edx, 0);
			if (px === 0) assert.equal(data.ebx, 0);
			if (px === mode.w - 1) assert.equal(data.ebx, 65535);
			if (py === 0) assert.equal(data.ecx, 0);
			if (py === mode.h - 1) assert.equal(data.ecx, 65535);
		}
	}

	// REQUEST_RELATIVE and DISABLE cleanly turn off absolute mode
	runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_COMMAND, VMMOUSE_SUBCMD_REQUEST_RELATIVE);
	assert.equal(vm.vmmouse.isAbsoluteActive(), false);
	runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_COMMAND, VMMOUSE_SUBCMD_DISABLE);
	assert.equal(vm.vmmouse.isEnabled(), false);
	assert.equal(runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_STATUS, 0).eax, VMMOUSE_ERROR_STATUS);
});

test('2. USB UHCI PCI enumeration, descriptor enumeration, and live interrupt-IN absolute tablet transfers', () => {
	const vm = new VibeDosMachine();
	const mem = vm.memory;

	// Verify PCI 00:01.2 is Intel 82371SB PIIX3 UHCI (8086:7020, class 0x0C0300, BAR4 I/O 0xC200, IRQ 10)
	const idReg = readPci32(mem, 0, 1, 2, 0x00);
	assert.equal(idReg & 0xFFFF, USB_UHCI_VENDOR_ID);
	assert.equal((idReg >>> 16) & 0xFFFF, USB_UHCI_DEVICE_ID);

	const classReg = readPci32(mem, 0, 1, 2, 0x08);
	assert.equal((classReg >>> 8) & 0xFFFFFF, 0x0C0300);

	const bar4 = readPci32(mem, 0, 1, 2, 0x20);
	assert.equal(bar4 & 0x01, 0x01); // I/O BAR
	assert.equal(bar4 & 0xFFE0, USB_UHCI_IO_BASE);

	const irqReg = readPci32(mem, 0, 1, 2, 0x3C);
	assert.equal(irqReg & 0xFF, USB_UHCI_DEFAULT_IRQ);

	// SBRN at 0x60 = 0x10 (USB 1.0/1.1)
	assert.equal(readPci32(mem, 0, 1, 2, 0x60) & 0xFF, 0x10);

	const ioBase = USB_UHCI_IO_BASE;
	const frameListBase = 0x20000;

	// Initially halted with Port 1 device connected
	assert.equal((mem.in16(ioBase + UHCI_REG_USBSTS) & UHCI_STS_HCHALTED) !== 0, true);
	assert.equal((mem.in16(ioBase + UHCI_REG_PORTSC1) & UHCI_PORT_CCS) !== 0, true);

	// Reset and enable Root Hub Port 1
	mem.out16(ioBase + UHCI_REG_PORTSC1, UHCI_PORT_PR);
	mem.out16(ioBase + UHCI_REG_PORTSC1, UHCI_PORT_PE);
	assert.equal((mem.in16(ioBase + UHCI_REG_PORTSC1) & UHCI_PORT_PE) !== 0, true);

	// Configure Frame List base, enable IOC interrupts, and start UHCI controller
	mem.out32(ioBase + UHCI_REG_FRBASEADD, frameListBase);
	mem.out16(ioBase + UHCI_REG_USBINTR, UHCI_INTR_IOC);
	mem.out16(ioBase + UHCI_REG_USBCMD, UHCI_CMD_RS | UHCI_CMD_CF);
	assert.equal((mem.in16(ioBase + UHCI_REG_USBSTS) & UHCI_STS_HCHALTED) !== 0, false);

	// 1. GET_DESCRIPTOR (Device, 18 bytes) at address 0
	const devDesc = runUhciControlTransfer(vm, ioBase, frameListBase, 0, [0x80, 0x06, 0x00, 0x01, 0x00, 0x00, 18, 0], 18);
	assert.equal(devDesc[0], 18);
	assert.equal(devDesc[1], 0x01);
	assert.equal(devDesc[8] | (devDesc[9] << 8), USB_TABLET_VENDOR_ID);
	assert.equal(devDesc[10] | (devDesc[11] << 8), USB_TABLET_PRODUCT_ID);

	// 2. SET_ADDRESS = 2
	runUhciControlTransfer(vm, ioBase, frameListBase, 0, [0x00, 0x05, 0x02, 0x00, 0x00, 0x00, 0, 0], 0);
	assert.equal(vm.usbTablet.getDeviceAddress(), 2);

	// 3. GET_DESCRIPTOR (Configuration, 34 bytes) at address 2
	const cfgDesc = runUhciControlTransfer(vm, ioBase, frameListBase, 2, [0x80, 0x06, 0x00, 0x02, 0x00, 0x00, 34, 0], 34);
	assert.equal(cfgDesc[0], 9);
	assert.equal(cfgDesc[1], 0x02);
	assert.equal(cfgDesc[2] | (cfgDesc[3] << 8), 34);
	assert.equal(cfgDesc[9 + 5], 0x03); // HID interface class
	assert.equal(cfgDesc[9 + 9 + 9 + 2], 0x81); // EP 1 IN

	// 4. GET_DESCRIPTOR (HID Report Descriptor, 74 bytes)
	const repLen = USB_TABLET_HID_REPORT_DESC.length;
	const reportDesc = runUhciControlTransfer(vm, ioBase, frameListBase, 2, [0x81, 0x06, 0x00, 0x22, 0x00, 0x00, repLen, 0], repLen);
	assert.deepEqual(reportDesc, USB_TABLET_HID_REPORT_DESC);
	// Verify required HID items: Usage Page (Generic Desktop), Usage (Pointer), Logical Max 32767, Input (Data, Var, Abs)
	const hasSeq = (hay, needle) => {
		for (let i = 0; i <= hay.length - needle.length; i++) {
			if (needle.every((b, j) => hay[i + j] === b)) return true;
		}
		return false;
	};
	assert.equal(hasSeq(reportDesc, [0x05, 0x01]), true, 'Usage Page (Generic Desktop)');
	assert.equal(hasSeq(reportDesc, [0x09, 0x01]), true, 'Usage (Pointer)');
	assert.equal(hasSeq(reportDesc, [0x26, 0xFF, 0x7F]), true, 'Logical Max 32767');
	assert.equal(hasSeq(reportDesc, [0x81, 0x02]), true, 'Input (Data, Var, Abs)');

	// 5. SET_CONFIGURATION = 1 activates the USB HID Tablet
	runUhciControlTransfer(vm, ioBase, frameListBase, 2, [0x00, 0x09, 0x01, 0x00, 0x00, 0x00, 0, 0], 0);
	assert.equal(vm.usbTablet.isActive(), true);
	assert.equal(vm.isAbsoluteMouseActive(), true);

	// 6. Live Interrupt-IN TD on EP 1 receives exact 6-byte absolute report on pointer move
	setSvgaResolution(vm, 800, 600, 32);
	const ram = mem.ram;
	const qhAddr = frameListBase + 0x1000;
	const intTdAddr = frameListBase + 0x1200;
	const intBuf = frameListBase + 0x1A00;
	ram.fill(0, intBuf, intBuf + 8);

	// Arm an interrupt-IN TD for EP 1 at address 2
	const armInterruptTd = () => {
		writeUhciTd(
			ram,
			intTdAddr,
			0x00000001,
			UHCI_TD_CTRL_ACTIVE | UHCI_TD_CTRL_IOC,
			makeUhciToken(USB_PID_IN, 2, 1, 0, 6),
			intBuf,
		);
		writePhys32(ram, qhAddr, 0x00000001);
		writePhys32(ram, qhAddr + 4, intTdAddr);
		for (let i = 0; i < 1024; i++) {
			writePhys32(ram, frameListBase + i * 4, (qhAddr | 0x02) >>> 0);
		}
	};

	// Drain initial configuration report, then confirm idle TD stays Active+NAK
	armInterruptTd();
	vm.usbTablet.processFrame();
	assert.equal((readPhys32(ram, intTdAddr + 4) & UHCI_TD_CTRL_ACTIVE) !== 0, false);

	armInterruptTd();
	vm.usbTablet.processFrame();
	const idleCtrl = readPhys32(ram, intTdAddr + 4);
	assert.equal((idleCtrl & UHCI_TD_CTRL_ACTIVE) !== 0, true);
	assert.equal((idleCtrl & UHCI_TD_CTRL_NAK) !== 0, true);

	// Move mouse via VibeDosMachine.setMouseState -> immediately completes Interrupt-IN TD with exact 0..32767 coords
	vm.setMouseState(600, 450, 0x05); // left + middle buttons
	const doneCtrl = readPhys32(ram, intTdAddr + 4);
	assert.equal((doneCtrl & UHCI_TD_CTRL_ACTIVE) !== 0, false);
	assert.equal((doneCtrl & 0x7FF) + 1, 6);
	assert.equal(ram[intBuf], 0x05);
	const rx = ram[intBuf + 1] | (ram[intBuf + 2] << 8);
	const ry = ram[intBuf + 3] | (ram[intBuf + 4] << 8);
	assert.equal(rx, scaleToUsbTabletCoord(600, 800));
	assert.equal(ry, scaleToUsbTabletCoord(450, 600));
	assert.equal(ram[intBuf + 5], 0);

	// every pixel, corners included, comes back exact through the Windows HID mapping
	// (normalize to 0..65535, then floor(n * size / 65536))
	const windowsPixel = (v, size) => Math.floor((Math.floor((v * 65535) / USB_TABLET_MAX_COORD) * size) / 65536);
	for (const size of [600, 768, 800, 1024]) {
		for (let p = 0; p < size; p++) assert.equal(windowsPixel(scaleToUsbTabletCoord(p, size), size), p, `${p} of ${size}`);
	}
	armInterruptTd();
	vm.setMouseState(799, 599, 0x02);
	assert.equal(ram[intBuf], 0x02);
	assert.equal(windowsPixel(ram[intBuf + 1] | (ram[intBuf + 2] << 8), 800), 799);
	assert.equal(windowsPixel(ram[intBuf + 3] | (ram[intBuf + 4] << 8), 600), 599);

	// Verify VMMouse takes priority over USB Tablet when both are enabled
	runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_COMMAND, VMMOUSE_SUBCMD_ENABLE);
	runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_DATA, 1);
	runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_COMMAND, VMMOUSE_SUBCMD_REQUEST_ABSOLUTE);
	armInterruptTd();
	vm.setMouseState(100, 200, 0x01);
	// USB TD stays active (not fed duplicate events) while VMMouse received the 4-word packet
	assert.equal((readPhys32(ram, intTdAddr + 4) & UHCI_TD_CTRL_ACTIVE) !== 0, true);
	assert.equal(runVmportIn(vm, VMMOUSE_CMD_ABSPOINTER_STATUS, 0).eax & 0xFFFF, 4);

	// Verify snapshot save/restore preserves both VMMouse and UsbHidTablet states
	const snap = vm.saveState();
	const vm2 = new VibeDosMachine();
	vm2.restoreState(snap);
	assert.equal(vm2.vmmouse.isAbsoluteActive(), true);
	assert.equal(vm2.usbTablet.isActive(), true);
	assert.equal(vm2.usbTablet.getDeviceAddress(), 2);
	const restoredData = runVmportIn(vm2, VMMOUSE_CMD_ABSPOINTER_DATA, 4);
	assert.equal(restoredData.eax, VMMOUSE_LEFT_BUTTON);
	assert.equal(restoredData.ebx, scaleToVmMouseCoord(100, 800));
	assert.equal(restoredData.ecx, scaleToVmMouseCoord(200, 600));
});

test('3. Live snapshot compatibility: every available Windows .vds.br snapshot loads and accepts absolute mouse coordinates', () => {
	const snapshots = ['win101', 'win31', 'win98', 'winme', 'winnt4', 'win2k', 'winxp'];
	let testedCount = 0;

	for (const name of snapshots) {
		const filePath = path.join(STATES_DIR, `${name}.vds.br`);
		if (!fs.existsSync(filePath)) continue;

		const compressed = fs.readFileSync(filePath);
		const raw = zlib.brotliDecompressSync(compressed);
		const summary = inspectVibeDosSnapshot(raw);
		const memMb = Math.max(16, Math.ceil(summary.ramSize / (1024 * 1024)));

		const vm = new VibeDosMachine({ memoryMb: memMb });
		vm.restoreState(raw);

		// Existing snapshots without vmmouse/usbTablet metadata must load cleanly with devices reset
		assert.equal(vm.vmmouse.isAbsoluteActive(), false, `${name}: vmmouse starts disabled`);
		assert.equal(vm.usbTablet.isActive(), false, `${name}: usbTablet starts unconfigured`);

		// PCI UHCI controller 00:01.2 is present and ready for Win98/ME/2K/XP PnP
		assert.equal(readPci32(vm.memory, 0, 1, 2, 0x00), ((USB_UHCI_DEVICE_ID << 16) | USB_UHCI_VENDOR_ID) >>> 0);

		// Screen size is valid and machine accepts homeAndSyncMouse + setMouseState without errors
		const screen = vm.getScreenSize();
		assert.ok(screen.width > 0 && screen.height > 0, `${name}: valid screen size`);

		const cx = Math.floor(screen.width / 2);
		const cy = Math.floor(screen.height / 2);
		vm.homeAndSyncMouse(cx, cy, 0);
		vm.setMouseState(Math.min(screen.width - 1, cx + 25), Math.min(screen.height - 1, cy + 15), 1);
		vm.setMouseState(Math.min(screen.width - 1, cx + 25), Math.min(screen.height - 1, cy + 15), 0);
		assert.equal(vm.bios.mouse.x, Math.min(screen.width - 1, cx + 25));
		assert.equal(vm.bios.mouse.y, Math.min(screen.height - 1, cy + 15));

		// Step a brief slice to verify execution stays healthy after mouse injection
		const step = vm.stepFrame(1000);
		assert.equal(step.terminated, false, `${name}: did not terminate`);
		testedCount++;
	}

	// win2k moved to the edge host (model.ts stateImageUrl), so only local snapshots count.
	const local = snapshots.filter((name) => fs.existsSync(path.join(STATES_DIR, `${name}.vds.br`)));
	assert.ok(local.length >= 6, `expected at least 6 local Windows snapshots, found ${local.length}`);
	assert.equal(testedCount, local.length, 'every local Windows snapshot must be tested');
});

test('4. PS/2 IntelliMouse: the 200, 100, 80 rate knock switches to ID 3 and 4-byte packets with the wheel', async () => {
	const { DosMemory } = await import('./memory.ts');
	const m = new DosMemory({ memoryMb: 16 });
	const aux = (b) => m['handlePs2AuxByte'](b);
	const take = () => m.kbdQueue.splice(0).map((e) => e.byte);
	m.enablePs2AuxMouse();
	take();
	aux(0xf2);
	assert.deepEqual(take(), [0xfa, 0x00], 'a plain PS/2 mouse until the knock');
	assert.equal(m.pushPs2WheelPacket(-1, 0), false, 'no wheel byte for a 3-byte mouse');
	for (const rate of [200, 100, 80]) {
		aux(0xf3);
		aux(rate);
	}
	take();
	aux(0xf2);
	assert.deepEqual(take(), [0xfa, 0x03]);
	assert.equal(m.pushPs2WheelPacket(-2, 0), true);
	assert.deepEqual(take(), [0x08, 0, 0, 0xfe], 'scroll up two notches: Z = -2');
	m.pushPs2MousePacket(1, 0, 0);
	assert.equal(take().length % 4, 0, 'motion packets carry the fourth byte too');
	const restored = new DosMemory({ memoryMb: 16 });
	restored.importState(m.exportState());
	assert.equal(restored.isPs2WheelMouse(), true, 'the wheel protocol survives a snapshot');
	aux(0xff);
	assert.equal(m.isPs2WheelMouse(), false, 'reset returns to a standard mouse');
});
