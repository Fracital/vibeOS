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
const {
	UHCI_CMD_CF,
	UHCI_CMD_RS,
	UHCI_INTR_IOC,
	UHCI_PORT_CCS,
	UHCI_PORT_PE,
	UHCI_PORT_PR,
	UHCI_REG_FRBASEADD,
	UHCI_REG_PORTSC1,
	UHCI_REG_PORTSC2,
	UHCI_REG_USBCMD,
	UHCI_REG_USBINTR,
	UHCI_REG_USBSTS,
	UHCI_STS_USBINT,
	UHCI_TD_CTRL_ACTIVE,
	UHCI_TD_CTRL_IOC,
	UHCI_TD_CTRL_NAK,
	USB_KEYBOARD_CONFIG_DESC,
	USB_KEYBOARD_DEVICE_DESC,
	USB_KEYBOARD_HID_DESC,
	USB_KEYBOARD_HID_REPORT_DESC,
	USB_KEYBOARD_PRODUCT_ID,
	USB_KEYBOARD_VENDOR_ID,
	USB_PID_IN,
	USB_PID_OUT,
	USB_PID_SETUP,
	USB_TABLET_PRODUCT_ID,
	USB_TABLET_VENDOR_ID,
	USB_UHCI_IO_BASE,
	UsbHidTablet,
	ps2Set1ToUsbHidUsage,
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

function runUhciControlTransfer(uhci, mem, ioBase, frameListBase, devAddr, setupBytes, dataInLen, dataOutBytes = null) {
	const ram = mem.ram;
	const qhAddr = frameListBase + 0x1000;
	const tdBase = frameListBase + 0x1100;
	const setupBuf = frameListBase + 0x1800;
	const dataBuf = frameListBase + 0x1900;

	ram.set(setupBytes, setupBuf);
	if (dataInLen > 0) {
		ram.fill(0, dataBuf, dataBuf + dataInLen);
	}
	if (dataOutBytes && dataOutBytes.length > 0) {
		ram.set(dataOutBytes, dataBuf);
	}

	const tds = [];
	tds.push({
		ctrl: UHCI_TD_CTRL_ACTIVE,
		token: makeUhciToken(USB_PID_SETUP, devAddr, 0, 0, 8),
		buf: setupBuf,
	});

	if (dataInLen > 0) {
		let offset = 0;
		let toggle = 1;
		while (offset < dataInLen) {
			const chunk = Math.min(8, dataInLen - offset);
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
	} else if (dataOutBytes && dataOutBytes.length > 0) {
		let offset = 0;
		let toggle = 1;
		while (offset < dataOutBytes.length) {
			const chunk = Math.min(8, dataOutBytes.length - offset);
			tds.push({
				ctrl: UHCI_TD_CTRL_ACTIVE,
				token: makeUhciToken(USB_PID_OUT, devAddr, 0, toggle, chunk),
				buf: dataBuf + offset,
			});
			offset += chunk;
			toggle ^= 1;
		}
		tds.push({
			ctrl: UHCI_TD_CTRL_ACTIVE | UHCI_TD_CTRL_IOC,
			token: makeUhciToken(USB_PID_IN, devAddr, 0, 1, 0),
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
		const tdAddr = tdBase + i * 16;
		const nextLink = i + 1 < tds.length ? (tdBase + (i + 1) * 16) : 0x00000001;
		writeUhciTd(ram, tdAddr, nextLink, tds[i].ctrl, tds[i].token, tds[i].buf);
	}

	writePhys32(ram, qhAddr, 0x00000001);
	writePhys32(ram, qhAddr + 4, tdBase);
	for (let i = 0; i < 1024; i++) {
		writePhys32(ram, frameListBase + i * 4, (qhAddr | 0x02) >>> 0);
	}

	mem.out16(ioBase + UHCI_REG_USBSTS, 0x001F);
	uhci.processFrame();

	const lastTdCtrl = readPhys32(ram, tdBase + (tds.length - 1) * 16 + 4);
	assert.equal((lastTdCtrl & UHCI_TD_CTRL_ACTIVE) !== 0, false, 'control transfer final TD completed');
	assert.equal((mem.in16(ioBase + UHCI_REG_USBSTS) & UHCI_STS_USBINT) !== 0, true, 'USBINT raised');
	return ram.slice(dataBuf, dataBuf + dataInLen);
}

test('1. UHCI Port 2 USB HID Boot Keyboard enumeration alongside Port 1 Tablet', () => {
	const mem = new DosMemory(4);
	const uhci = new UsbHidTablet();
	uhci.attachToMemory(mem);

	const ioBase = USB_UHCI_IO_BASE;
	const frameListBase = 0x20000;

	// Both ports show connected devices on boot
	assert.equal((mem.in16(ioBase + UHCI_REG_PORTSC1) & UHCI_PORT_CCS) !== 0, true);
	assert.equal((mem.in16(ioBase + UHCI_REG_PORTSC2) & UHCI_PORT_CCS) !== 0, true);
	assert.equal(uhci.isKeyboardEnabled(), true);
	assert.equal(uhci.isKeyboardConfigured(), false);

	// Configure UHCI and start controller
	mem.out32(ioBase + UHCI_REG_FRBASEADD, frameListBase);
	mem.out16(ioBase + UHCI_REG_USBINTR, UHCI_INTR_IOC);
	mem.out16(ioBase + UHCI_REG_USBCMD, UHCI_CMD_RS | UHCI_CMD_CF);

	// Enumerate Port 1 (Tablet) first -> assign address 1
	mem.out16(ioBase + UHCI_REG_PORTSC1, UHCI_PORT_PR);
	mem.out16(ioBase + UHCI_REG_PORTSC1, UHCI_PORT_PE);
	const tabDevDesc = runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 0, [0x80, 0x06, 0x00, 0x01, 0x00, 0x00, 18, 0], 18);
	assert.equal(tabDevDesc[8] | (tabDevDesc[9] << 8), USB_TABLET_VENDOR_ID);
	assert.equal(tabDevDesc[10] | (tabDevDesc[11] << 8), USB_TABLET_PRODUCT_ID);
	runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 0, [0x00, 0x05, 0x01, 0x00, 0x00, 0x00, 0, 0], 0);
	assert.equal(uhci.getDeviceAddress(), 1);

	// Now reset and enable Port 2 (Boot Keyboard) -> responds at address 0
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PR);
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PE);
	assert.equal((mem.in16(ioBase + UHCI_REG_PORTSC2) & UHCI_PORT_PE) !== 0, true);

	// GET_DESCRIPTOR (Device, 18 bytes) at address 0
	const kbDevDesc = runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 0, [0x80, 0x06, 0x00, 0x01, 0x00, 0x00, 18, 0], 18);
	assert.deepEqual(kbDevDesc, USB_KEYBOARD_DEVICE_DESC);
	assert.equal(kbDevDesc[8] | (kbDevDesc[9] << 8), USB_KEYBOARD_VENDOR_ID);
	assert.equal(kbDevDesc[10] | (kbDevDesc[11] << 8), USB_KEYBOARD_PRODUCT_ID);

	// SET_ADDRESS = 2 for Port 2 keyboard
	runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 0, [0x00, 0x05, 0x02, 0x00, 0x00, 0x00, 0, 0], 0);
	assert.equal(uhci.getKeyboardDeviceAddress(), 2);
	assert.equal(uhci.getDeviceAddress(), 1);

	// GET_DESCRIPTOR (Configuration, 34 bytes) at address 2
	const kbCfgDesc = runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 2, [0x80, 0x06, 0x00, 0x02, 0x00, 0x00, 34, 0], 34);
	assert.deepEqual(kbCfgDesc, USB_KEYBOARD_CONFIG_DESC);
	assert.equal(kbCfgDesc[9 + 5], 0x03); // bInterfaceClass = HID
	assert.equal(kbCfgDesc[9 + 6], 0x01); // bInterfaceSubClass = Boot Interface
	assert.equal(kbCfgDesc[9 + 7], 0x01); // bInterfaceProtocol = Keyboard
	assert.equal(kbCfgDesc[9 + 9 + 9 + 2], 0x81); // EP 1 IN

	// GET_DESCRIPTOR (HID Descriptor, 9 bytes)
	const kbHidDesc = runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 2, [0x81, 0x06, 0x00, 0x21, 0x00, 0x00, 9, 0], 9);
	assert.deepEqual(kbHidDesc, USB_KEYBOARD_HID_DESC);

	// GET_DESCRIPTOR (HID Report Descriptor, 63 bytes)
	assert.equal(USB_KEYBOARD_HID_REPORT_DESC.length, 63);
	const kbRepDesc = runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 2, [0x81, 0x06, 0x00, 0x22, 0x00, 0x00, 63, 0], 63);
	assert.deepEqual(kbRepDesc, USB_KEYBOARD_HID_REPORT_DESC);

	// SET_CONFIGURATION = 1 activates the keyboard
	runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 2, [0x00, 0x09, 0x01, 0x00, 0x00, 0x00, 0, 0], 0);
	assert.equal(uhci.isKeyboardConfigured(), true);
	assert.equal(uhci.isKeyboardActive(), true);

	// SET_IDLE / GET_IDLE and SET_PROTOCOL / GET_PROTOCOL
	runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 2, [0x21, 0x0A, 0x00, 0x05, 0x00, 0x00, 0, 0], 0);
	const idleResp = runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 2, [0xA1, 0x02, 0x00, 0x00, 0x00, 0x00, 1, 0], 1);
	assert.equal(idleResp[0], 0x05);

	runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 2, [0x21, 0x0B, 0x00, 0x00, 0x00, 0x00, 0, 0], 0);
	const protoResp = runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 2, [0xA1, 0x03, 0x00, 0x00, 0x00, 0x00, 1, 0], 1);
	assert.equal(protoResp[0], 0x00);

	// SET_REPORT (LED output report: NumLock + CapsLock = 0x03)
	runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 2, [0x21, 0x09, 0x00, 0x02, 0x00, 0x00, 1, 0], 0, new Uint8Array([0x03]));
	assert.equal(uhci.getKeyboardLeds(), 0x03);
});

test('2. PS/2 Set-1 to USB HID Usage Page 0x07 translation table', () => {
	// Letters
	assert.equal(ps2Set1ToUsbHidUsage(0x1E), 0x04); // A
	assert.equal(ps2Set1ToUsbHidUsage(0x30), 0x05); // B
	assert.equal(ps2Set1ToUsbHidUsage(0x2E), 0x06); // C
	assert.equal(ps2Set1ToUsbHidUsage(0x2C), 0x1D); // Z
	// Break bit is masked off
	assert.equal(ps2Set1ToUsbHidUsage(0x9E), 0x04); // A break

	// Numbers 1..0
	assert.equal(ps2Set1ToUsbHidUsage(0x02), 0x1E); // 1
	assert.equal(ps2Set1ToUsbHidUsage(0x0B), 0x27); // 0

	// Core editing / whitespace keys
	assert.equal(ps2Set1ToUsbHidUsage(0x1C), 0x28); // Enter
	assert.equal(ps2Set1ToUsbHidUsage(0x01), 0x29); // Escape
	assert.equal(ps2Set1ToUsbHidUsage(0x0E), 0x2A); // Backspace
	assert.equal(ps2Set1ToUsbHidUsage(0x0F), 0x2B); // Tab
	assert.equal(ps2Set1ToUsbHidUsage(0x39), 0x2C); // Space

	// Modifiers (normal + extended)
	assert.equal(ps2Set1ToUsbHidUsage(0x1D, false), 0xE0); // Left Ctrl
	assert.equal(ps2Set1ToUsbHidUsage(0x2A, false), 0xE1); // Left Shift
	assert.equal(ps2Set1ToUsbHidUsage(0x38, false), 0xE2); // Left Alt
	assert.equal(ps2Set1ToUsbHidUsage(0x5B, true), 0xE3);  // Left GUI
	assert.equal(ps2Set1ToUsbHidUsage(0x1D, true), 0xE4);  // Right Ctrl
	assert.equal(ps2Set1ToUsbHidUsage(0x36, false), 0xE5); // Right Shift
	assert.equal(ps2Set1ToUsbHidUsage(0x38, true), 0xE6);  // Right Alt
	assert.equal(ps2Set1ToUsbHidUsage(0x5C, true), 0xE7);  // Right GUI

	// Arrows (0xE0 extended)
	assert.equal(ps2Set1ToUsbHidUsage(0x48, true), 0x52); // Up
	assert.equal(ps2Set1ToUsbHidUsage(0x50, true), 0x51); // Down
	assert.equal(ps2Set1ToUsbHidUsage(0x4B, true), 0x50); // Left
	assert.equal(ps2Set1ToUsbHidUsage(0x4D, true), 0x4F); // Right

	// Navigation keys (0xE0 extended)
	assert.equal(ps2Set1ToUsbHidUsage(0x52, true), 0x49); // Insert
	assert.equal(ps2Set1ToUsbHidUsage(0x47, true), 0x4A); // Home
	assert.equal(ps2Set1ToUsbHidUsage(0x49, true), 0x4B); // Page Up
	assert.equal(ps2Set1ToUsbHidUsage(0x53, true), 0x4C); // Delete
	assert.equal(ps2Set1ToUsbHidUsage(0x4F, true), 0x4D); // End
	assert.equal(ps2Set1ToUsbHidUsage(0x51, true), 0x4E); // Page Down

	// F1..F12
	const fCodes = [0x3B, 0x3C, 0x3D, 0x3E, 0x3F, 0x40, 0x41, 0x42, 0x43, 0x44, 0x57, 0x58];
	for (let i = 0; i < fCodes.length; i++) {
		assert.equal(ps2Set1ToUsbHidUsage(fCodes[i]), 0x3A + i, `F${i + 1}`);
	}
});

test('3. 8-byte Interrupt-IN boot keyboard reports, FIFO queue, modifiers, E0 stream, and 6KRO rollover', () => {
	const mem = new DosMemory(4);
	const uhci = new UsbHidTablet();
	uhci.attachToMemory(mem);

	const ioBase = USB_UHCI_IO_BASE;
	const frameListBase = 0x20000;
	const ram = mem.ram;

	mem.out32(ioBase + UHCI_REG_FRBASEADD, frameListBase);
	mem.out16(ioBase + UHCI_REG_USBINTR, UHCI_INTR_IOC);
	mem.out16(ioBase + UHCI_REG_USBCMD, UHCI_CMD_RS | UHCI_CMD_CF);

	// Reset, enable, address = 3, configure Port 2 keyboard
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PR);
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PE);
	runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 0, [0x00, 0x05, 0x03, 0x00, 0x00, 0x00, 0, 0], 0);
	runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 3, [0x00, 0x09, 0x01, 0x00, 0x00, 0x00, 0, 0], 0);

	const qhAddr = frameListBase + 0x1000;
	const intTdAddr = frameListBase + 0x1200;
	const intBuf = frameListBase + 0x1A00;

	const armKbInterruptTd = () => {
		ram.fill(0xAA, intBuf, intBuf + 8);
		writeUhciTd(
			ram,
			intTdAddr,
			0x00000001,
			UHCI_TD_CTRL_ACTIVE | UHCI_TD_CTRL_IOC,
			makeUhciToken(USB_PID_IN, 3, 1, 0, 8),
			intBuf,
		);
		writePhys32(ram, qhAddr, 0x00000001);
		writePhys32(ram, qhAddr + 4, intTdAddr);
		for (let i = 0; i < 1024; i++) {
			writePhys32(ram, frameListBase + i * 4, (qhAddr | 0x02) >>> 0);
		}
	};

	// Idle keyboard returns NAK
	armKbInterruptTd();
	uhci.processFrame();
	const idleCtrl = readPhys32(ram, intTdAddr + 4);
	assert.equal((idleCtrl & UHCI_TD_CTRL_ACTIVE) !== 0, true);
	assert.equal((idleCtrl & UHCI_TD_CTRL_NAK) !== 0, true);

	// Press Left Shift (0x2A) -> immediate Interrupt-IN completion
	uhci.injectUsbKeyScancode(0x2A);
	assert.equal((readPhys32(ram, intTdAddr + 4) & UHCI_TD_CTRL_ACTIVE) !== 0, false);
	assert.equal((readPhys32(ram, intTdAddr + 4) & 0x7FF) + 1, 8);
	assert.deepEqual(Array.from(ram.slice(intBuf, intBuf + 8)), [0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

	// Press 'A' (0x1E) while Left Shift is still held
	armKbInterruptTd();
	uhci.injectUsbKeyScancode(0x1E);
	assert.deepEqual(Array.from(ram.slice(intBuf, intBuf + 8)), [0x02, 0x00, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00]);

	// Rapid release 'A' (0x9E) and release Left Shift (0xAA) before next poll: both reports queued in FIFO
	uhci.injectUsbKeyScancode(0x9E);
	uhci.injectUsbKeyScancode(0xAA);

	armKbInterruptTd();
	uhci.processFrame();
	assert.deepEqual(Array.from(ram.slice(intBuf, intBuf + 8)), [0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

	armKbInterruptTd();
	uhci.processFrame();
	assert.deepEqual(Array.from(ram.slice(intBuf, intBuf + 8)), [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

	// Raw 0xE0 byte prefix followed by Up Arrow (0x48)
	armKbInterruptTd();
	uhci.injectUsbKeyScancode(0xE0);
	uhci.injectUsbKeyScancode(0x48);
	assert.deepEqual(Array.from(ram.slice(intBuf, intBuf + 8)), [0x00, 0x00, 0x52, 0x00, 0x00, 0x00, 0x00, 0x00]);

	// Release Up Arrow with explicit extended=true
	armKbInterruptTd();
	uhci.injectUsbKeyScancode(0xC8, true);
	assert.deepEqual(Array.from(ram.slice(intBuf, intBuf + 8)), [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

	// 7 simultaneous keys trigger USB HID Boot Keyboard ErrorRollOver (0x01 x 6)
	const sevenKeys = [0x1E, 0x30, 0x2E, 0x20, 0x12, 0x21, 0x22]; // A B C D E F G
	for (const sc of sevenKeys) {
		uhci.injectUsbKeyScancode(sc);
	}
	assert.deepEqual(Array.from(uhci.getKeyboardReportBytes()), [0x00, 0x00, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01]);
});

test('4. setKeyboardEnabled toggle and snapshot exportState/importState round-trip + legacy compatibility', () => {
	const mem = new DosMemory(4);
	const uhci = new UsbHidTablet();
	uhci.attachToMemory(mem);

	const ioBase = USB_UHCI_IO_BASE;
	const frameListBase = 0x20000;

	mem.out32(ioBase + UHCI_REG_FRBASEADD, frameListBase);
	mem.out16(ioBase + UHCI_REG_USBCMD, UHCI_CMD_RS | UHCI_CMD_CF);
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PR);
	mem.out16(ioBase + UHCI_REG_PORTSC2, UHCI_PORT_PE);
	runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 0, [0x00, 0x05, 0x04, 0x00, 0x00, 0x00, 0, 0], 0);
	runUhciControlTransfer(uhci, mem, ioBase, frameListBase, 4, [0x00, 0x09, 0x01, 0x00, 0x00, 0x00, 0, 0], 0);

	// Hold Left Ctrl + 'C'
	uhci.injectUsbKeyScancode(0x1D);
	uhci.injectUsbKeyScancode(0x2E);

	const exported = JSON.parse(JSON.stringify(uhci.exportState()));
	const restored = new UsbHidTablet();
	restored.importState(exported);

	assert.equal(restored.isKeyboardEnabled(), true);
	assert.equal(restored.isKeyboardConfigured(), true);
	assert.equal(restored.getKeyboardDeviceAddress(), 4);
	assert.deepEqual(Array.from(restored.getKeyboardReportBytes()), [0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00]);

	// Legacy snapshot without keyboard fields imports cleanly with keyboard connected on Port 2
	const legacyState = {
		ioBase: USB_UHCI_IO_BASE,
		usbCmd: UHCI_CMD_RS,
		usbSts: 0,
		usbIntr: 0,
		frNum: 10,
		frBaseAdd: frameListBase,
		sofMod: 0x40,
		portSc1: UHCI_PORT_CCS | UHCI_PORT_PE,
		devAddress: 2,
		pendingAddress: -1,
		configuration: 1,
		idleRate: 0,
		protocol: 1,
		absX: 100,
		absY: 200,
		buttons: 0,
		wheel: 0,
		reportPending: false,
	};
	const fromLegacy = new UsbHidTablet();
	fromLegacy.importState(legacyState);
	assert.equal(fromLegacy.isConfigured(), true);
	assert.equal(fromLegacy.getDeviceAddress(), 2);
	assert.equal(fromLegacy.isKeyboardEnabled(), true);
	assert.equal(fromLegacy.isKeyboardConfigured(), false);
	assert.equal((fromLegacy.in16(USB_UHCI_IO_BASE + UHCI_REG_PORTSC2) & UHCI_PORT_CCS) !== 0, true);

	// Disabling keyboard disconnects Port 2 and clears configuration
	restored.setKeyboardEnabled(false);
	assert.equal(restored.isKeyboardEnabled(), false);
	assert.equal(restored.isKeyboardConfigured(), false);
	assert.equal((restored.in16(USB_UHCI_IO_BASE + UHCI_REG_PORTSC2) & UHCI_PORT_CCS) !== 0, false);

	restored.setKeyboardEnabled(true);
	assert.equal(restored.isKeyboardEnabled(), true);
	assert.equal((restored.in16(USB_UHCI_IO_BASE + UHCI_REG_PORTSC2) & UHCI_PORT_CCS) !== 0, true);
});
