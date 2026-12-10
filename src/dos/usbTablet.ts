// Minimal PCI USB 1.1 UHCI Controller (Intel 82371SB PIIX3, 8086:7020, BAR4 I/O 0xC200, IRQ 10)
// with an attached QEMU-compatible USB HID Absolute Tablet (VID:PID 0627:0001, 0..32767).
// Windows 98 SE, ME, 2000, and XP recognize this device natively via uhcd.sys/usbuhci.sys + hidusb.sys + mouhid.sys.

import type { DosMemory, IoPortHandler } from './memory';

export const USB_UHCI_VENDOR_ID = 0x8086;
export const USB_UHCI_DEVICE_ID = 0x7020;
export const USB_UHCI_IO_BASE = 0xC200;
export const USB_UHCI_IO_SIZE = 0x20;
export const USB_UHCI_DEFAULT_IRQ = 10;

export const USB_TABLET_VENDOR_ID = 0x0627;
export const USB_TABLET_PRODUCT_ID = 0x0001;
export const USB_TABLET_MAX_COORD = 32767;

// UHCI register offsets (relative to BAR4 I/O base)
export const UHCI_REG_USBCMD = 0x00;
export const UHCI_REG_USBSTS = 0x02;
export const UHCI_REG_USBINTR = 0x04;
export const UHCI_REG_FRNUM = 0x06;
export const UHCI_REG_FRBASEADD = 0x08;
export const UHCI_REG_SOFMOD = 0x0C;
export const UHCI_REG_PORTSC1 = 0x10;
export const UHCI_REG_PORTSC2 = 0x12;

// USBCMD bits
export const UHCI_CMD_RS = 0x0001;
export const UHCI_CMD_HCRESET = 0x0002;
export const UHCI_CMD_GRESET = 0x0004;
export const UHCI_CMD_EGSM = 0x0008;
export const UHCI_CMD_FGR = 0x0010;
export const UHCI_CMD_CF = 0x0040;
export const UHCI_CMD_MAXP = 0x0080;

// USBSTS bits
export const UHCI_STS_USBINT = 0x0001;
export const UHCI_STS_USBERRINT = 0x0002;
export const UHCI_STS_RD = 0x0004;
export const UHCI_STS_HSE = 0x0008;
export const UHCI_STS_HCPE = 0x0010;
export const UHCI_STS_HCHALTED = 0x0020;

// USBINTR bits
export const UHCI_INTR_TIMEOUT = 0x0001;
export const UHCI_INTR_RESUME = 0x0002;
export const UHCI_INTR_IOC = 0x0004;
export const UHCI_INTR_SP = 0x0008;

// PORTSC bits
export const UHCI_PORT_CCS = 0x0001;
export const UHCI_PORT_CSC = 0x0002;
export const UHCI_PORT_PE = 0x0004;
export const UHCI_PORT_PEC = 0x0008;
export const UHCI_PORT_LINE_DPLUS = 0x0010;
export const UHCI_PORT_ALWAYS_ONE = 0x0080;
export const UHCI_PORT_LSDA = 0x0100;
export const UHCI_PORT_PR = 0x0200;
export const UHCI_PORT_SUSP = 0x1000;

// UHCI TD bits
export const UHCI_TD_CTRL_CRC_TIMEOUT = 0x00040000;
export const UHCI_TD_CTRL_NAK = 0x00080000;
export const UHCI_TD_CTRL_STALLED = 0x00400000;
export const UHCI_TD_CTRL_ACTIVE = 0x00800000;
export const UHCI_TD_CTRL_IOC = 0x01000000;
export const UHCI_TD_CTRL_SPD = 0x20000000;

// USB PIDs
export const USB_PID_SETUP = 0x2D;
export const USB_PID_IN = 0x69;
export const USB_PID_OUT = 0xE1;

// Standard QEMU USB HID Absolute Tablet Report Descriptor (74 bytes):
// 6-byte report: [buttons(3 bits) + pad(5 bits), xLo, xHi (0..32767), yLo, yHi (0..32767), wheel(-127..127)]
export const USB_TABLET_HID_REPORT_DESC = new Uint8Array([
	0x05, 0x01,       // Usage Page (Generic Desktop)
	0x09, 0x02,       // Usage (Mouse)
	0xA1, 0x01,       // Collection (Application)
	0x09, 0x01,       //   Usage (Pointer)
	0xA1, 0x00,       //   Collection (Physical)
	0x05, 0x09,       //     Usage Page (Button)
	0x19, 0x01,       //     Usage Minimum (1)
	0x29, 0x03,       //     Usage Maximum (3)
	0x15, 0x00,       //     Logical Minimum (0)
	0x25, 0x01,       //     Logical Maximum (1)
	0x95, 0x03,       //     Report Count (3)
	0x75, 0x01,       //     Report Size (1)
	0x81, 0x02,       //     Input (Data, Var, Abs)
	0x95, 0x01,       //     Report Count (1)
	0x75, 0x05,       //     Report Size (5)
	0x81, 0x01,       //     Input (Const)
	0x05, 0x01,       //     Usage Page (Generic Desktop)
	0x09, 0x30,       //     Usage (X)
	0x09, 0x31,       //     Usage (Y)
	0x15, 0x00,       //     Logical Minimum (0)
	0x26, 0xFF, 0x7F, //     Logical Maximum (32767)
	0x35, 0x00,       //     Physical Minimum (0)
	0x46, 0xFF, 0x7F, //     Physical Maximum (32767)
	0x75, 0x10,       //     Report Size (16)
	0x95, 0x02,       //     Report Count (2)
	0x81, 0x02,       //     Input (Data, Var, Abs)
	0x05, 0x01,       //     Usage Page (Generic Desktop)
	0x09, 0x38,       //     Usage (Wheel)
	0x15, 0x81,       //     Logical Minimum (-127)
	0x25, 0x7F,       //     Logical Maximum (127)
	0x35, 0x00,       //     Physical Minimum (0)
	0x45, 0x00,       //     Physical Maximum (0)
	0x75, 0x08,       //     Report Size (8)
	0x95, 0x01,       //     Report Count (1)
	0x81, 0x06,       //     Input (Data, Var, Rel)
	0xC0,             //   End Collection
	0xC0,             // End Collection
]);

export const USB_TABLET_DEVICE_DESC = new Uint8Array([
	18,                           // bLength
	0x01,                         // bDescriptorType (Device)
	0x00, 0x01,                   // bcdUSB 1.00
	0x00,                         // bDeviceClass (per interface)
	0x00,                         // bDeviceSubClass
	0x00,                         // bDeviceProtocol
	0x08,                         // bMaxPacketSize0 (8 bytes)
	USB_TABLET_VENDOR_ID & 0xFF,
	(USB_TABLET_VENDOR_ID >>> 8) & 0xFF,
	USB_TABLET_PRODUCT_ID & 0xFF,
	(USB_TABLET_PRODUCT_ID >>> 8) & 0xFF,
	0x00, 0x00,                   // bcdDevice 0.00
	0x01,                         // iManufacturer
	0x02,                         // iProduct
	0x03,                         // iSerialNumber
	0x01,                         // bNumConfigurations
]);

export const USB_TABLET_HID_DESC = new Uint8Array([
	9,                                                // bLength
	0x21,                                             // bDescriptorType (HID)
	0x00, 0x01,                                       // bcdHID 1.00
	0x00,                                             // bCountryCode
	0x01,                                             // bNumDescriptors
	0x22,                                             // bDescriptorType (Report)
	USB_TABLET_HID_REPORT_DESC.length & 0xFF,
	(USB_TABLET_HID_REPORT_DESC.length >>> 8) & 0xFF, // wDescriptorLength
]);

export const USB_TABLET_CONFIG_DESC = new Uint8Array([
	// Configuration Descriptor (9 bytes)
	9,          // bLength
	0x02,       // bDescriptorType (Configuration)
	34, 0,      // wTotalLength (9 + 9 + 9 + 7 = 34)
	1,          // bNumInterfaces
	1,          // bConfigurationValue
	0,          // iConfiguration
	0xA0,       // bmAttributes (Bus Powered | Remote Wakeup)
	50,         // bMaxPower (100 mA)

	// Interface Descriptor (9 bytes)
	9,          // bLength
	0x04,       // bDescriptorType (Interface)
	0,          // bInterfaceNumber
	0,          // bAlternateSetting
	1,          // bNumEndpoints
	0x03,       // bInterfaceClass (HID)
	0x00,       // bInterfaceSubClass (None: prevents Boot-Mouse relative downgrade)
	0x00,       // bInterfaceProtocol (None)
	0,          // iInterface

	// HID Descriptor (9 bytes)
	...USB_TABLET_HID_DESC,

	// Endpoint Descriptor (7 bytes)
	7,          // bLength
	0x05,       // bDescriptorType (Endpoint)
	0x81,       // bEndpointAddress (EP 1 IN)
	0x03,       // bmAttributes (Interrupt)
	8, 0,       // wMaxPacketSize (8 bytes)
	10,         // bInterval (10 ms)
]);

function encodeUsbStringDescriptor(text: string): Uint8Array {
	const out = new Uint8Array(2 + text.length * 2);
	out[0] = out.length;
	out[1] = 0x03;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		out[2 + i * 2] = code & 0xFF;
		out[3 + i * 2] = (code >>> 8) & 0xFF;
	}
	return out;
}

const USB_STRING_LANG = new Uint8Array([4, 0x03, 0x09, 0x04]); // en-US
const USB_STRING_MANUFACTURER = encodeUsbStringDescriptor('vibeDOS');
const USB_STRING_PRODUCT = encodeUsbStringDescriptor('QEMU USB Tablet');
const USB_STRING_SERIAL = encodeUsbStringDescriptor('42');

export function scaleToUsbTabletCoord(coord: number, screenSize: number): number {
	const span = Math.trunc(screenSize) - 1;
	if (span <= 0) return 0;
	const clamped = Math.max(0, Math.min(span, Math.round(coord)));
	return Math.max(0, Math.min(USB_TABLET_MAX_COORD, Math.round((clamped * USB_TABLET_MAX_COORD) / span)));
}

export interface UsbHidTabletState {
	ioBase: number;
	usbCmd: number;
	usbSts: number;
	usbIntr: number;
	frNum: number;
	frBaseAdd: number;
	sofMod: number;
	portSc1: number;
	devAddress: number;
	pendingAddress: number;
	configuration: number;
	idleRate: number;
	protocol: number;
	absX: number;
	absY: number;
	buttons: number;
	wheel: number;
	reportPending: boolean;
}

export class UsbHidTablet implements IoPortHandler {
	readonly irq: number;

	private memory: DosMemory | null = null;
	private _ioBase: number;
	private attached = false;

	// UHCI host controller registers
	private usbCmd = 0x0000;
	private usbSts = UHCI_STS_HCHALTED;
	private usbIntr = 0x0000;
	private frNum = 0x0000;
	private frBaseAdd = 0x00000000;
	private sofMod = 0x40;
	private portSc1 = UHCI_PORT_CCS | UHCI_PORT_CSC | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE;

	// Attached USB HID Tablet state (Port 1)
	private devAddress = 0;
	private pendingAddress = -1;
	private configuration = 0;
	private idleRate = 0;
	private protocol = 1; // 1 = Report Protocol

	// Control transfer staging buffer
	private ctrlData: Uint8Array = new Uint8Array(0);
	private ctrlOffset = 0;

	// Absolute pointer state (0..32767)
	private absX = 0;
	private absY = 0;
	private buttons = 0;
	private wheel = 0;
	private reportPending = false;
	private irqAsserted = false;

	constructor(ioBase = USB_UHCI_IO_BASE, irq = USB_UHCI_DEFAULT_IRQ) {
		this._ioBase = ioBase & 0xFFE0;
		this.irq = irq;
	}

	get ioBase(): number {
		return this._ioBase;
	}

	attachToMemory(memory: DosMemory): void {
		this.memory = memory;
		if (this.attached) return;
		if (this._ioBase !== 0) {
			memory.registerIoPortRange(this._ioBase, this._ioBase + USB_UHCI_IO_SIZE - 1, this);
		}
		this.attached = true;
	}

	relocateIoBase(memory: DosMemory, newBase: number): void {
		const aligned = newBase & 0xFFE0;
		if (aligned === this._ioBase) return;
		if (this.attached && this._ioBase !== 0) {
			memory.unregisterIoPortRange(this._ioBase, this._ioBase + USB_UHCI_IO_SIZE - 1);
		}
		this._ioBase = aligned;
		if (this.attached && aligned !== 0) {
			memory.registerIoPortRange(aligned, aligned + USB_UHCI_IO_SIZE - 1, this);
		}
	}

	resetDevice(): void {
		this.devAddress = 0;
		this.pendingAddress = -1;
		this.configuration = 0;
		this.idleRate = 0;
		this.protocol = 1;
		this.ctrlData = new Uint8Array(0);
		this.ctrlOffset = 0;
		this.reportPending = false;
	}

	reset(): void {
		this.usbCmd = 0x0000;
		this.usbSts = UHCI_STS_HCHALTED;
		this.usbIntr = 0x0000;
		this.frNum = 0x0000;
		this.frBaseAdd = 0x00000000;
		this.sofMod = 0x40;
		this.portSc1 = UHCI_PORT_CCS | UHCI_PORT_CSC | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE;
		this.irqAsserted = false;
		this.resetDevice();
	}

	isRunning(): boolean {
		return (this.usbCmd & UHCI_CMD_RS) !== 0;
	}

	isConfigured(): boolean {
		return this.configuration !== 0 && (this.portSc1 & UHCI_PORT_PE) !== 0;
	}

	// True once the guest OS has enumerated and configured the USB HID Tablet and UHCI is running.
	isActive(): boolean {
		return this.isRunning() && this.isConfigured();
	}

	getDeviceAddress(): number {
		return this.devAddress;
	}

	getReportBytes(): Uint8Array {
		const out = new Uint8Array(6);
		out[0] = this.buttons & 0x07;
		out[1] = this.absX & 0xFF;
		out[2] = (this.absX >>> 8) & 0xFF;
		out[3] = this.absY & 0xFF;
		out[4] = (this.absY >>> 8) & 0xFF;
		out[5] = this.wheel & 0xFF;
		return out;
	}

	setAbsolutePosition(
		x: number,
		y: number,
		screenWidth: number,
		screenHeight: number,
		buttons: number,
		wheel = 0,
	): void {
		const nx = scaleToUsbTabletCoord(x, screenWidth);
		const ny = scaleToUsbTabletCoord(y, screenHeight);
		const btn = buttons & 0x07;
		const wh = Math.max(-127, Math.min(127, Math.trunc(wheel))) | 0;
		const changed = nx !== this.absX || ny !== this.absY || btn !== this.buttons || wh !== 0;
		this.absX = nx;
		this.absY = ny;
		this.buttons = btn;
		this.wheel = wh;
		if (changed) {
			this.reportPending = true;
			if (this.isRunning() && this.frBaseAdd !== 0) {
				this.processFrame();
			}
		}
	}

	private updateIrq(): void {
		let want = false;
		if ((this.usbSts & UHCI_STS_USBINT) !== 0 && (this.usbIntr & (UHCI_INTR_IOC | UHCI_INTR_SP)) !== 0) {
			want = true;
		}
		if ((this.usbSts & UHCI_STS_USBERRINT) !== 0 && (this.usbIntr & UHCI_INTR_TIMEOUT) !== 0) {
			want = true;
		}
		if ((this.usbSts & UHCI_STS_RD) !== 0 && (this.usbIntr & UHCI_INTR_RESUME) !== 0) {
			want = true;
		}
		if (want && !this.irqAsserted) {
			this.irqAsserted = true;
			this.memory?.raiseIrq(this.irq);
		} else if (!want) {
			this.irqAsserted = false;
		}
	}

	private readPhys32(addr: number): number {
		const ram = this.memory?.ram;
		if (!ram || addr < 0 || addr + 4 > ram.byteLength) return 0xFFFFFFFF;
		return (
			ram[addr] |
			(ram[addr + 1] << 8) |
			(ram[addr + 2] << 16) |
			(ram[addr + 3] << 24)
		) >>> 0;
	}

	private writePhys32(addr: number, val: number): void {
		const ram = this.memory?.ram;
		if (!ram || addr < 0 || addr + 4 > ram.byteLength) return;
		const v = val >>> 0;
		ram[addr] = v & 0xFF;
		ram[addr + 1] = (v >>> 8) & 0xFF;
		ram[addr + 2] = (v >>> 16) & 0xFF;
		ram[addr + 3] = (v >>> 24) & 0xFF;
	}

	private handleSetupPacket(bufAddr: number): boolean {
		const ram = this.memory?.ram;
		if (!ram || bufAddr < 0 || bufAddr + 8 > ram.byteLength) return false;

		const bmRequestType = ram[bufAddr];
		const bRequest = ram[bufAddr + 1];
		const wValue = ram[bufAddr + 2] | (ram[bufAddr + 3] << 8);
		const _wIndex = ram[bufAddr + 4] | (ram[bufAddr + 5] << 8);
		const wLength = ram[bufAddr + 6] | (ram[bufAddr + 7] << 8);

		this.ctrlData = new Uint8Array(0);
		this.ctrlOffset = 0;

		const reqType = (bmRequestType >>> 5) & 0x03;

		// Standard USB requests (type 0)
		if (reqType === 0) {
			switch (bRequest) {
				case 0x00: { // GET_STATUS
					this.ctrlData = new Uint8Array([0x00, 0x00]).subarray(0, Math.min(2, wLength));
					return true;
				}
				case 0x01: // CLEAR_FEATURE
				case 0x03: // SET_FEATURE
					return true;
				case 0x05: { // SET_ADDRESS
					this.pendingAddress = wValue & 0x7F;
					return true;
				}
				case 0x06: { // GET_DESCRIPTOR
					const descType = (wValue >>> 8) & 0xFF;
					const descIndex = wValue & 0xFF;
					let src: Uint8Array | null = null;
					if (descType === 0x01) {
						src = USB_TABLET_DEVICE_DESC;
					} else if (descType === 0x02) {
						src = USB_TABLET_CONFIG_DESC;
					} else if (descType === 0x03) {
						if (descIndex === 0) src = USB_STRING_LANG;
						else if (descIndex === 1) src = USB_STRING_MANUFACTURER;
						else if (descIndex === 2) src = USB_STRING_PRODUCT;
						else if (descIndex === 3) src = USB_STRING_SERIAL;
					} else if (descType === 0x21) {
						src = USB_TABLET_HID_DESC;
					} else if (descType === 0x22) {
						src = USB_TABLET_HID_REPORT_DESC;
					}
					if (!src) return false;
					const len = Math.min(src.length, wLength);
					this.ctrlData = src.subarray(0, len);
					return true;
				}
				case 0x08: { // GET_CONFIGURATION
					this.ctrlData = new Uint8Array([this.configuration & 0xFF]).subarray(0, Math.min(1, wLength));
					return true;
				}
				case 0x09: { // SET_CONFIGURATION
					this.configuration = wValue & 0xFF;
					if (this.configuration !== 0) {
						this.reportPending = true;
					}
					return true;
				}
				case 0x0A: { // GET_INTERFACE
					this.ctrlData = new Uint8Array([0x00]).subarray(0, Math.min(1, wLength));
					return true;
				}
				case 0x0B: // SET_INTERFACE
					return true;
				default:
					return false;
			}
		}

		// HID Class requests (type 1)
		if (reqType === 1) {
			switch (bRequest) {
				case 0x01: { // GET_REPORT
					const report = this.getReportBytes();
					this.ctrlData = report.subarray(0, Math.min(report.length, wLength));
					return true;
				}
				case 0x02: { // GET_IDLE
					this.ctrlData = new Uint8Array([this.idleRate & 0xFF]).subarray(0, Math.min(1, wLength));
					return true;
				}
				case 0x03: { // GET_PROTOCOL
					this.ctrlData = new Uint8Array([this.protocol & 0xFF]).subarray(0, Math.min(1, wLength));
					return true;
				}
				case 0x09: // SET_REPORT
					return true;
				case 0x0A: { // SET_IDLE
					this.idleRate = (wValue >>> 8) & 0xFF;
					return true;
				}
				case 0x0B: { // SET_PROTOCOL
					this.protocol = wValue & 0xFF;
					return true;
				}
				default:
					return false;
			}
		}

		return false;
	}

	// Execute a single Transfer Descriptor at tdAddr. Returns true if the TD completed (no longer Active).
	private executeTd(tdAddr: number): { completed: boolean; linkPtr: number } {
		const linkPtr = this.readPhys32(tdAddr);
		const ctrlStatus = this.readPhys32(tdAddr + 4);
		if ((ctrlStatus & UHCI_TD_CTRL_ACTIVE) === 0) {
			return { completed: true, linkPtr };
		}

		const token = this.readPhys32(tdAddr + 8);
		const bufPtr = this.readPhys32(tdAddr + 12);

		const pid = token & 0xFF;
		const devAddr = (token >>> 8) & 0x7F;
		const endpt = (token >>> 15) & 0x0F;
		const rawMaxLen = (token >>> 21) & 0x7FF;
		const maxLen = rawMaxLen === 0x7FF ? 0 : rawMaxLen + 1;

		const portEnabled = (this.portSc1 & UHCI_PORT_PE) !== 0;
		if (!portEnabled || devAddr !== this.devAddress) {
			const nextCtrl = ((ctrlStatus & ~(UHCI_TD_CTRL_ACTIVE | 0x7FF)) | UHCI_TD_CTRL_CRC_TIMEOUT | 0x7FF) >>> 0;
			this.writePhys32(tdAddr + 4, nextCtrl);
			this.usbSts |= UHCI_STS_USBERRINT;
			if ((ctrlStatus & UHCI_TD_CTRL_IOC) !== 0) {
				this.usbSts |= UHCI_STS_USBINT;
			}
			return { completed: true, linkPtr };
		}

		const ram = this.memory?.ram;
		let actLen = 0;
		let stalled = false;
		let nak = false;

		if (endpt === 0) {
			if (pid === USB_PID_SETUP) {
				if (this.handleSetupPacket(bufPtr)) {
					actLen = Math.min(8, maxLen);
				} else {
					stalled = true;
				}
			} else if (pid === USB_PID_IN) {
				if (this.pendingAddress >= 0 && maxLen === 0) {
					// Status stage of SET_ADDRESS completes here.
					this.devAddress = this.pendingAddress;
					this.pendingAddress = -1;
					actLen = 0;
				} else {
					const avail = Math.max(0, this.ctrlData.length - this.ctrlOffset);
					const copyLen = Math.min(avail, maxLen);
					if (copyLen > 0 && ram && bufPtr >= 0 && bufPtr + copyLen <= ram.byteLength) {
						ram.set(this.ctrlData.subarray(this.ctrlOffset, this.ctrlOffset + copyLen), bufPtr);
					}
					this.ctrlOffset += copyLen;
					actLen = copyLen;
				}
			} else if (pid === USB_PID_OUT) {
				actLen = maxLen;
			} else {
				stalled = true;
			}
		} else if (endpt === 1 && pid === USB_PID_IN) {
			if (this.configuration === 0 || !this.reportPending) {
				nak = true;
			} else {
				const report = this.getReportBytes();
				const copyLen = Math.min(report.length, maxLen);
				if (copyLen > 0 && ram && bufPtr >= 0 && bufPtr + copyLen <= ram.byteLength) {
					ram.set(report.subarray(0, copyLen), bufPtr);
				}
				this.wheel = 0;
				this.reportPending = false;
				actLen = copyLen;
			}
		} else {
			stalled = true;
		}

		if (nak) {
			const nextCtrl = (ctrlStatus | UHCI_TD_CTRL_NAK) >>> 0;
			this.writePhys32(tdAddr + 4, nextCtrl);
			return { completed: false, linkPtr };
		}

		const encodedActLen = actLen > 0 ? ((actLen - 1) & 0x7FF) : 0x7FF;
		let nextCtrl = (ctrlStatus & ~(UHCI_TD_CTRL_ACTIVE | UHCI_TD_CTRL_NAK | 0x7FF)) | encodedActLen;
		if (stalled) {
			nextCtrl |= UHCI_TD_CTRL_STALLED;
			this.usbSts |= UHCI_STS_USBERRINT;
		}
		this.writePhys32(tdAddr + 4, nextCtrl >>> 0);

		const isShortPacket = pid === USB_PID_IN && actLen < maxLen && (ctrlStatus & UHCI_TD_CTRL_SPD) !== 0;
		if ((ctrlStatus & UHCI_TD_CTRL_IOC) !== 0 || isShortPacket) {
			this.usbSts |= UHCI_STS_USBINT;
		}

		return { completed: true, linkPtr };
	}

	// Walk one UHCI 1ms frame list entry and advance FRNUM.
	processFrame(): void {
		if (!this.isRunning() || this.frBaseAdd === 0 || !this.memory) return;

		const listIndex = this.frNum & 0x3FF;
		let ptr = this.readPhys32(this.frBaseAdd + listIndex * 4);
		let steps = 0;
		const maxSteps = 256;

		while ((ptr & 0x01) === 0 && steps < maxSteps) {
			steps++;
			const addr = ptr & 0xFFFFFFF0;
			if ((ptr & 0x02) !== 0) {
				// Queue Head (QH)
				const horizLink = this.readPhys32(addr);
				let elemPtr = this.readPhys32(addr + 4);
				let qhSteps = 0;
				while ((elemPtr & 0x01) === 0 && qhSteps < 64) {
					qhSteps++;
					if ((elemPtr & 0x02) !== 0) {
						// Nested QH
						elemPtr = this.readPhys32((elemPtr & 0xFFFFFFF0) + 4);
						continue;
					}
					const res = this.executeTd(elemPtr & 0xFFFFFFF0);
					if (!res.completed) {
						break;
					}
					elemPtr = res.linkPtr;
					this.writePhys32(addr + 4, elemPtr);
				}
				ptr = horizLink;
			} else {
				// Direct Transfer Descriptor (TD)
				const res = this.executeTd(addr);
				ptr = res.linkPtr;
			}
		}

		this.frNum = (this.frNum + 1) & 0x7FF;
		this.updateIrq();
	}

	private regOffset(port: number): number {
		return (port - this._ioBase) & 0x1F;
	}

	in8(port: number): number {
		const off = this.regOffset(port);
		if (off === UHCI_REG_SOFMOD) return this.sofMod & 0xFF;
		const word = this.in16(port & ~1);
		return (off & 1) === 0 ? (word & 0xFF) : ((word >>> 8) & 0xFF);
	}

	out8(port: number, value: number): void {
		const off = this.regOffset(port);
		const v = value & 0xFF;
		if (off === UHCI_REG_SOFMOD) {
			this.sofMod = v;
			return;
		}
		const alignedPort = port & ~1;
		const cur = this.in16(alignedPort);
		const next = (off & 1) === 0 ? ((cur & 0xFF00) | v) : ((cur & 0x00FF) | (v << 8));
		this.out16(alignedPort, next);
	}

	in16(port: number): number {
		const off = this.regOffset(port);
		switch (off) {
			case UHCI_REG_USBCMD:
				return this.usbCmd & 0xFFFF;
			case UHCI_REG_USBSTS:
				return this.usbSts & 0xFFFF;
			case UHCI_REG_USBINTR:
				return this.usbIntr & 0xFFFF;
			case UHCI_REG_FRNUM:
				return this.frNum & 0x07FF;
			case UHCI_REG_FRBASEADD:
				return this.frBaseAdd & 0xFFFF;
			case UHCI_REG_FRBASEADD + 2:
				return (this.frBaseAdd >>> 16) & 0xFFFF;
			case UHCI_REG_SOFMOD:
				return this.sofMod & 0xFF;
			case UHCI_REG_PORTSC1:
				return (this.portSc1 | UHCI_PORT_ALWAYS_ONE) & 0xFFFF;
			case UHCI_REG_PORTSC2:
				return UHCI_PORT_ALWAYS_ONE;
			default:
				return 0xFFFF;
		}
	}

	out16(port: number, value: number): void {
		const off = this.regOffset(port);
		const v = value & 0xFFFF;
		switch (off) {
			case UHCI_REG_USBCMD: {
				if ((v & UHCI_CMD_HCRESET) !== 0) {
					this.reset();
					return;
				}
				if ((v & UHCI_CMD_GRESET) !== 0) {
					this.resetDevice();
					this.portSc1 = UHCI_PORT_CCS | UHCI_PORT_CSC | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE;
				}
				this.usbCmd = v & ~UHCI_CMD_HCRESET;
				if ((this.usbCmd & UHCI_CMD_RS) !== 0) {
					this.usbSts &= ~UHCI_STS_HCHALTED;
				} else {
					this.usbSts |= UHCI_STS_HCHALTED;
				}
				break;
			}
			case UHCI_REG_USBSTS: {
				// Bits 0..4 are write-1-to-clear.
				this.usbSts &= ~(v & 0x001F);
				this.updateIrq();
				break;
			}
			case UHCI_REG_USBINTR: {
				this.usbIntr = v & 0x000F;
				this.updateIrq();
				break;
			}
			case UHCI_REG_FRNUM: {
				this.frNum = v & 0x07FF;
				break;
			}
			case UHCI_REG_FRBASEADD: {
				this.frBaseAdd = ((this.frBaseAdd & 0xFFFF0000) | (v & 0xF000)) >>> 0;
				break;
			}
			case UHCI_REG_FRBASEADD + 2: {
				this.frBaseAdd = ((this.frBaseAdd & 0x0000F000) | (v << 16)) >>> 0;
				break;
			}
			case UHCI_REG_SOFMOD: {
				this.sofMod = v & 0xFF;
				break;
			}
			case UHCI_REG_PORTSC1: {
				const prevReset = (this.portSc1 & UHCI_PORT_PR) !== 0;
				const nextReset = (v & UHCI_PORT_PR) !== 0;
				// Clear W1C change bits (CSC, PEC)
				let next = this.portSc1 & ~(v & (UHCI_PORT_CSC | UHCI_PORT_PEC));
				// Update R/W control bits (PE, PR, SUSP)
				const prevPe = (next & UHCI_PORT_PE) !== 0;
				const wantPe = (v & UHCI_PORT_PE) !== 0 && !nextReset;
				if (wantPe) next |= UHCI_PORT_PE;
				else next &= ~UHCI_PORT_PE;
				if (prevPe !== wantPe) {
					next |= UHCI_PORT_PEC;
				}
				if (nextReset) {
					next |= UHCI_PORT_PR;
					next &= ~UHCI_PORT_PE;
				} else {
					next &= ~UHCI_PORT_PR;
				}
				if ((v & UHCI_PORT_SUSP) !== 0) next |= UHCI_PORT_SUSP;
				else next &= ~UHCI_PORT_SUSP;

				// Falling edge of Port Reset resets the attached USB HID Tablet to address 0.
				if (prevReset && !nextReset) {
					this.resetDevice();
				}
				this.portSc1 = (next | UHCI_PORT_CCS | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE) & 0xFFFF;
				break;
			}
			case UHCI_REG_PORTSC2:
				// Port 2 has no attached device.
				break;
			default:
				break;
		}
	}

	in32(port: number): number {
		const off = this.regOffset(port);
		if (off === UHCI_REG_FRBASEADD) {
			return this.frBaseAdd >>> 0;
		}
		return (this.in16(port) | (this.in16(port + 2) << 16)) >>> 0;
	}

	out32(port: number, value: number): void {
		const off = this.regOffset(port);
		const v = value >>> 0;
		if (off === UHCI_REG_FRBASEADD) {
			this.frBaseAdd = (v & 0xFFFFF000) >>> 0;
			return;
		}
		this.out16(port, v & 0xFFFF);
		this.out16(port + 2, (v >>> 16) & 0xFFFF);
	}

	exportState(): UsbHidTabletState {
		return {
			ioBase: this._ioBase,
			usbCmd: this.usbCmd & 0xFFFF,
			usbSts: this.usbSts & 0xFFFF,
			usbIntr: this.usbIntr & 0xFFFF,
			frNum: this.frNum & 0x07FF,
			frBaseAdd: this.frBaseAdd >>> 0,
			sofMod: this.sofMod & 0xFF,
			portSc1: this.portSc1 & 0xFFFF,
			devAddress: this.devAddress & 0x7F,
			pendingAddress: this.pendingAddress,
			configuration: this.configuration & 0xFF,
			idleRate: this.idleRate & 0xFF,
			protocol: this.protocol & 0xFF,
			absX: this.absX & 0x7FFF,
			absY: this.absY & 0x7FFF,
			buttons: this.buttons & 0x07,
			wheel: this.wheel | 0,
			reportPending: this.reportPending,
		};
	}

	importState(state: Partial<UsbHidTabletState> | null | undefined, memory?: DosMemory): void {
		if (!state) {
			this.reset();
			return;
		}
		const targetBase = ((state.ioBase ?? USB_UHCI_IO_BASE) & 0xFFE0);
		if (memory) {
			this.relocateIoBase(memory, targetBase);
		} else {
			this._ioBase = targetBase;
		}
		this.usbCmd = (state.usbCmd ?? 0) & 0xFFFF;
		this.usbSts = (state.usbSts ?? UHCI_STS_HCHALTED) & 0xFFFF;
		this.usbIntr = (state.usbIntr ?? 0) & 0xFFFF;
		this.frNum = (state.frNum ?? 0) & 0x07FF;
		this.frBaseAdd = (state.frBaseAdd ?? 0) >>> 0;
		this.sofMod = (state.sofMod ?? 0x40) & 0xFF;
		this.portSc1 = (state.portSc1 ?? (UHCI_PORT_CCS | UHCI_PORT_CSC | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE)) & 0xFFFF;
		this.devAddress = (state.devAddress ?? 0) & 0x7F;
		this.pendingAddress = typeof state.pendingAddress === 'number' ? state.pendingAddress : -1;
		this.configuration = (state.configuration ?? 0) & 0xFF;
		this.idleRate = (state.idleRate ?? 0) & 0xFF;
		this.protocol = (state.protocol ?? 1) & 0xFF;
		this.absX = (state.absX ?? 0) & 0x7FFF;
		this.absY = (state.absY ?? 0) & 0x7FFF;
		this.buttons = (state.buttons ?? 0) & 0x07;
		this.wheel = (state.wheel ?? 0) | 0;
		this.reportPending = Boolean(state.reportPending);
		this.ctrlData = new Uint8Array(0);
		this.ctrlOffset = 0;
		this.irqAsserted = false;
	}
}
