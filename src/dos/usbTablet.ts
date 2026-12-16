// Minimal PCI USB 1.1 UHCI Controller (Intel 82371SB PIIX3, 8086:7020, BAR4 I/O 0xC200, IRQ 10)
// with an attached QEMU-compatible USB HID Absolute Tablet on Port 1 (VID:PID 0627:0001, 0..32767)
// and a USB HID Boot Keyboard on Port 2 (VID:PID 0627:0002, 8-byte boot report).
// Windows 98 SE, ME, 2000, XP, 7, 10, and 11 recognize both natively via uhcd.sys/usbuhci.sys + hidusb.sys + mouhid.sys/kbdhid.sys.

import type { DosMemory, IoPortHandler } from './memory';
import type { UsbMassStorageDevice } from './usbMassStorage';

export const USB_UHCI_VENDOR_ID = 0x8086;
export const USB_UHCI_DEVICE_ID = 0x7020;
export const USB_UHCI_IO_BASE = 0xC200;
export const USB_UHCI_IO_SIZE = 0x20;
export const USB_UHCI_DEFAULT_IRQ = 10;

export const USB_TABLET_VENDOR_ID = 0x0627;
export const USB_TABLET_PRODUCT_ID = 0x0001;
export const USB_TABLET_MAX_COORD = 32767;

export const USB_KEYBOARD_VENDOR_ID = 0x0627;
export const USB_KEYBOARD_PRODUCT_ID = 0x0002;
const USB_KEYBOARD_MAX_QUEUE = 64;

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
export const UHCI_PORT_RD = 0x0040;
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
const USB_STRING_KEYBOARD_PRODUCT = encodeUsbStringDescriptor('vibeDOS USB Keyboard');
const USB_STRING_KEYBOARD_SERIAL = encodeUsbStringDescriptor('43');

// Standard USB HID 1.11 Appendix B.1 Boot Keyboard Report Descriptor (63 bytes):
// 8-byte IN report: [modifierBits, 0x00, key0, key1, key2, key3, key4, key5]
// 1-byte OUT report: [leds(5 bits) + pad(3 bits)]
export const USB_KEYBOARD_HID_REPORT_DESC = new Uint8Array([
	0x05, 0x01, // Usage Page (Generic Desktop)
	0x09, 0x06, // Usage (Keyboard)
	0xA1, 0x01, // Collection (Application)
	0x05, 0x07, //   Usage Page (Keyboard/Keypad)
	0x19, 0xE0, //   Usage Minimum (224, Left Control)
	0x29, 0xE7, //   Usage Maximum (231, Right GUI)
	0x15, 0x00, //   Logical Minimum (0)
	0x25, 0x01, //   Logical Maximum (1)
	0x75, 0x01, //   Report Size (1)
	0x95, 0x08, //   Report Count (8)
	0x81, 0x02, //   Input (Data, Var, Abs)
	0x95, 0x01, //   Report Count (1)
	0x75, 0x08, //   Report Size (8)
	0x81, 0x01, //   Input (Const)
	0x95, 0x05, //   Report Count (5)
	0x75, 0x01, //   Report Size (1)
	0x05, 0x08, //   Usage Page (LEDs)
	0x19, 0x01, //   Usage Minimum (1, Num Lock)
	0x29, 0x05, //   Usage Maximum (5, Kana)
	0x91, 0x02, //   Output (Data, Var, Abs)
	0x95, 0x01, //   Report Count (1)
	0x75, 0x03, //   Report Size (3)
	0x91, 0x01, //   Output (Const)
	0x95, 0x06, //   Report Count (6)
	0x75, 0x08, //   Report Size (8)
	0x15, 0x00, //   Logical Minimum (0)
	0x25, 0x65, //   Logical Maximum (101)
	0x05, 0x07, //   Usage Page (Keyboard/Keypad)
	0x19, 0x00, //   Usage Minimum (0)
	0x29, 0x65, //   Usage Maximum (101)
	0x81, 0x00, //   Input (Data, Array)
	0xC0,       // End Collection
]);

export const USB_KEYBOARD_DEVICE_DESC = new Uint8Array([
	18,                             // bLength
	0x01,                           // bDescriptorType (Device)
	0x10, 0x01,                     // bcdUSB 1.10
	0x00,                           // bDeviceClass (per interface)
	0x00,                           // bDeviceSubClass
	0x00,                           // bDeviceProtocol
	0x08,                           // bMaxPacketSize0 (8 bytes)
	USB_KEYBOARD_VENDOR_ID & 0xFF,
	(USB_KEYBOARD_VENDOR_ID >>> 8) & 0xFF,
	USB_KEYBOARD_PRODUCT_ID & 0xFF,
	(USB_KEYBOARD_PRODUCT_ID >>> 8) & 0xFF,
	0x00, 0x00,                     // bcdDevice 0.00
	0x01,                           // iManufacturer
	0x02,                           // iProduct
	0x03,                           // iSerialNumber
	0x01,                           // bNumConfigurations
]);

export const USB_KEYBOARD_HID_DESC = new Uint8Array([
	9,                                                  // bLength
	0x21,                                               // bDescriptorType (HID)
	0x11, 0x01,                                         // bcdHID 1.11
	0x00,                                               // bCountryCode
	0x01,                                               // bNumDescriptors
	0x22,                                               // bDescriptorType (Report)
	USB_KEYBOARD_HID_REPORT_DESC.length & 0xFF,
	(USB_KEYBOARD_HID_REPORT_DESC.length >>> 8) & 0xFF, // wDescriptorLength
]);

export const USB_KEYBOARD_CONFIG_DESC = new Uint8Array([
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
	0x01,       // bInterfaceSubClass (Boot Interface)
	0x01,       // bInterfaceProtocol (Keyboard)
	0,          // iInterface

	// HID Descriptor (9 bytes)
	...USB_KEYBOARD_HID_DESC,

	// Endpoint Descriptor (7 bytes)
	7,          // bLength
	0x05,       // bDescriptorType (Endpoint)
	0x81,       // bEndpointAddress (EP 1 IN)
	0x03,       // bmAttributes (Interrupt)
	8, 0,       // wMaxPacketSize (8 bytes)
	10,         // bInterval (10 ms)
]);

// PS/2 Set-1 make scancode (0x00..0x7F) to USB HID Usage Page 0x07 (Keyboard/Keypad)
const PS2_SET1_TO_HID_NORMAL = new Uint8Array(128);
PS2_SET1_TO_HID_NORMAL[0x01] = 0x29; // Escape
PS2_SET1_TO_HID_NORMAL[0x02] = 0x1E; // 1
PS2_SET1_TO_HID_NORMAL[0x03] = 0x1F; // 2
PS2_SET1_TO_HID_NORMAL[0x04] = 0x20; // 3
PS2_SET1_TO_HID_NORMAL[0x05] = 0x21; // 4
PS2_SET1_TO_HID_NORMAL[0x06] = 0x22; // 5
PS2_SET1_TO_HID_NORMAL[0x07] = 0x23; // 6
PS2_SET1_TO_HID_NORMAL[0x08] = 0x24; // 7
PS2_SET1_TO_HID_NORMAL[0x09] = 0x25; // 8
PS2_SET1_TO_HID_NORMAL[0x0A] = 0x26; // 9
PS2_SET1_TO_HID_NORMAL[0x0B] = 0x27; // 0
PS2_SET1_TO_HID_NORMAL[0x0C] = 0x2D; // -
PS2_SET1_TO_HID_NORMAL[0x0D] = 0x2E; // =
PS2_SET1_TO_HID_NORMAL[0x0E] = 0x2A; // Backspace
PS2_SET1_TO_HID_NORMAL[0x0F] = 0x2B; // Tab
PS2_SET1_TO_HID_NORMAL[0x10] = 0x14; // Q
PS2_SET1_TO_HID_NORMAL[0x11] = 0x1A; // W
PS2_SET1_TO_HID_NORMAL[0x12] = 0x08; // E
PS2_SET1_TO_HID_NORMAL[0x13] = 0x15; // R
PS2_SET1_TO_HID_NORMAL[0x14] = 0x17; // T
PS2_SET1_TO_HID_NORMAL[0x15] = 0x1C; // Y
PS2_SET1_TO_HID_NORMAL[0x16] = 0x18; // U
PS2_SET1_TO_HID_NORMAL[0x17] = 0x0C; // I
PS2_SET1_TO_HID_NORMAL[0x18] = 0x12; // O
PS2_SET1_TO_HID_NORMAL[0x19] = 0x13; // P
PS2_SET1_TO_HID_NORMAL[0x1A] = 0x2F; // [
PS2_SET1_TO_HID_NORMAL[0x1B] = 0x30; // ]
PS2_SET1_TO_HID_NORMAL[0x1C] = 0x28; // Enter
PS2_SET1_TO_HID_NORMAL[0x1D] = 0xE0; // Left Ctrl
PS2_SET1_TO_HID_NORMAL[0x1E] = 0x04; // A
PS2_SET1_TO_HID_NORMAL[0x1F] = 0x16; // S
PS2_SET1_TO_HID_NORMAL[0x20] = 0x07; // D
PS2_SET1_TO_HID_NORMAL[0x21] = 0x09; // F
PS2_SET1_TO_HID_NORMAL[0x22] = 0x0A; // G
PS2_SET1_TO_HID_NORMAL[0x23] = 0x0B; // H
PS2_SET1_TO_HID_NORMAL[0x24] = 0x0D; // J
PS2_SET1_TO_HID_NORMAL[0x25] = 0x0E; // K
PS2_SET1_TO_HID_NORMAL[0x26] = 0x0F; // L
PS2_SET1_TO_HID_NORMAL[0x27] = 0x33; // ;
PS2_SET1_TO_HID_NORMAL[0x28] = 0x34; // '
PS2_SET1_TO_HID_NORMAL[0x29] = 0x35; // `
PS2_SET1_TO_HID_NORMAL[0x2A] = 0xE1; // Left Shift
PS2_SET1_TO_HID_NORMAL[0x2B] = 0x31; // \
PS2_SET1_TO_HID_NORMAL[0x2C] = 0x1D; // Z
PS2_SET1_TO_HID_NORMAL[0x2D] = 0x1B; // X
PS2_SET1_TO_HID_NORMAL[0x2E] = 0x06; // C
PS2_SET1_TO_HID_NORMAL[0x2F] = 0x19; // V
PS2_SET1_TO_HID_NORMAL[0x30] = 0x05; // B
PS2_SET1_TO_HID_NORMAL[0x31] = 0x11; // N
PS2_SET1_TO_HID_NORMAL[0x32] = 0x10; // M
PS2_SET1_TO_HID_NORMAL[0x33] = 0x36; // ,
PS2_SET1_TO_HID_NORMAL[0x34] = 0x37; // .
PS2_SET1_TO_HID_NORMAL[0x35] = 0x38; // /
PS2_SET1_TO_HID_NORMAL[0x36] = 0xE5; // Right Shift
PS2_SET1_TO_HID_NORMAL[0x37] = 0x55; // Keypad *
PS2_SET1_TO_HID_NORMAL[0x38] = 0xE2; // Left Alt
PS2_SET1_TO_HID_NORMAL[0x39] = 0x2C; // Space
PS2_SET1_TO_HID_NORMAL[0x3A] = 0x39; // Caps Lock
PS2_SET1_TO_HID_NORMAL[0x3B] = 0x3A; // F1
PS2_SET1_TO_HID_NORMAL[0x3C] = 0x3B; // F2
PS2_SET1_TO_HID_NORMAL[0x3D] = 0x3C; // F3
PS2_SET1_TO_HID_NORMAL[0x3E] = 0x3D; // F4
PS2_SET1_TO_HID_NORMAL[0x3F] = 0x3E; // F5
PS2_SET1_TO_HID_NORMAL[0x40] = 0x3F; // F6
PS2_SET1_TO_HID_NORMAL[0x41] = 0x40; // F7
PS2_SET1_TO_HID_NORMAL[0x42] = 0x41; // F8
PS2_SET1_TO_HID_NORMAL[0x43] = 0x42; // F9
PS2_SET1_TO_HID_NORMAL[0x44] = 0x43; // F10
PS2_SET1_TO_HID_NORMAL[0x45] = 0x53; // Num Lock
PS2_SET1_TO_HID_NORMAL[0x46] = 0x47; // Scroll Lock
PS2_SET1_TO_HID_NORMAL[0x47] = 0x5F; // Keypad 7
PS2_SET1_TO_HID_NORMAL[0x48] = 0x60; // Keypad 8
PS2_SET1_TO_HID_NORMAL[0x49] = 0x61; // Keypad 9
PS2_SET1_TO_HID_NORMAL[0x4A] = 0x56; // Keypad -
PS2_SET1_TO_HID_NORMAL[0x4B] = 0x5C; // Keypad 4
PS2_SET1_TO_HID_NORMAL[0x4C] = 0x5D; // Keypad 5
PS2_SET1_TO_HID_NORMAL[0x4D] = 0x5E; // Keypad 6
PS2_SET1_TO_HID_NORMAL[0x4E] = 0x57; // Keypad +
PS2_SET1_TO_HID_NORMAL[0x4F] = 0x59; // Keypad 1
PS2_SET1_TO_HID_NORMAL[0x50] = 0x5A; // Keypad 2
PS2_SET1_TO_HID_NORMAL[0x51] = 0x5B; // Keypad 3
PS2_SET1_TO_HID_NORMAL[0x52] = 0x62; // Keypad 0
PS2_SET1_TO_HID_NORMAL[0x53] = 0x63; // Keypad .
PS2_SET1_TO_HID_NORMAL[0x54] = 0x46; // SysRq
PS2_SET1_TO_HID_NORMAL[0x56] = 0x64; // Non-US \ and |
PS2_SET1_TO_HID_NORMAL[0x57] = 0x44; // F11
PS2_SET1_TO_HID_NORMAL[0x58] = 0x45; // F12

// PS/2 Set-1 0xE0-extended make scancode (0x00..0x7F) to USB HID Usage Page 0x07
const PS2_SET1_TO_HID_EXTENDED = new Uint8Array(128);
PS2_SET1_TO_HID_EXTENDED[0x1C] = 0x58; // Keypad Enter
PS2_SET1_TO_HID_EXTENDED[0x1D] = 0xE4; // Right Ctrl
PS2_SET1_TO_HID_EXTENDED[0x35] = 0x54; // Keypad /
PS2_SET1_TO_HID_EXTENDED[0x37] = 0x46; // Print Screen
PS2_SET1_TO_HID_EXTENDED[0x38] = 0xE6; // Right Alt
PS2_SET1_TO_HID_EXTENDED[0x46] = 0x48; // Pause / Break
PS2_SET1_TO_HID_EXTENDED[0x47] = 0x4A; // Home
PS2_SET1_TO_HID_EXTENDED[0x48] = 0x52; // Up Arrow
PS2_SET1_TO_HID_EXTENDED[0x49] = 0x4B; // Page Up
PS2_SET1_TO_HID_EXTENDED[0x4B] = 0x50; // Left Arrow
PS2_SET1_TO_HID_EXTENDED[0x4D] = 0x4F; // Right Arrow
PS2_SET1_TO_HID_EXTENDED[0x4F] = 0x4D; // End
PS2_SET1_TO_HID_EXTENDED[0x50] = 0x51; // Down Arrow
PS2_SET1_TO_HID_EXTENDED[0x51] = 0x4E; // Page Down
PS2_SET1_TO_HID_EXTENDED[0x52] = 0x49; // Insert
PS2_SET1_TO_HID_EXTENDED[0x53] = 0x4C; // Delete
PS2_SET1_TO_HID_EXTENDED[0x5B] = 0xE3; // Left GUI
PS2_SET1_TO_HID_EXTENDED[0x5C] = 0xE7; // Right GUI
PS2_SET1_TO_HID_EXTENDED[0x5D] = 0x65; // Application (Menu)

export function ps2Set1ToUsbHidUsage(scancode: number, extended = false): number {
	const makeCode = scancode & 0x7F;
	return extended ? PS2_SET1_TO_HID_EXTENDED[makeCode] : PS2_SET1_TO_HID_NORMAL[makeCode];
}

// Windows normalizes the HID value to 0..65535 and takes floor(n * size / 65536) as the pixel, so
// a value at the pixel's center is the only one that survives both truncations: the old
// pixel * MAX / (size - 1) mapping put y = 2 on y = 1 at 768 lines (Tiny 7 and Tiny 10).
export function scaleToUsbTabletCoord(coord: number, screenSize: number): number {
	const size = Math.trunc(screenSize);
	if (size <= 1) return 0;
	const clamped = Math.max(0, Math.min(size - 1, Math.round(coord)));
	return Math.max(0, Math.min(USB_TABLET_MAX_COORD, Math.round(((clamped + 0.5) * USB_TABLET_MAX_COORD) / size)));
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
	keyboardEnabled?: boolean;
	portSc2?: number;
	kbDevAddress?: number;
	kbPendingAddress?: number;
	kbConfiguration?: number;
	kbIdleRate?: number;
	kbProtocol?: number;
	kbLeds?: number;
	kbModifiers?: number;
	kbPressedKeys?: number[];
	kbReportQueue?: number[][];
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
	private keyboardEnabled = true;
	private portSc2 = UHCI_PORT_CCS | UHCI_PORT_CSC | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE;

	// Attached USB HID Tablet state (Port 1)
	private devAddress = 0;
	private pendingAddress = -1;
	private configuration = 0;
	private idleRate = 0;
	private protocol = 1; // 1 = Report Protocol

	// Control transfer staging buffer (Port 1)
	private ctrlData: Uint8Array = new Uint8Array(0);
	private ctrlOffset = 0;

	// Attached USB HID Boot Keyboard state (Port 2)
	private kbDevAddress = 0;
	private kbPendingAddress = -1;
	private kbConfiguration = 0;
	private kbIdleRate = 0;
	private kbProtocol = 1; // 1 = Report Protocol, 0 = Boot Protocol
	private kbLeds = 0;
	private kbModifiers = 0;
	private kbPressedKeys: number[] = [];
	private kbReportQueue: Uint8Array[] = [];
	private kbPendingE0 = false;
	private kbPendingSetReport = false;
	private kbCtrlData: Uint8Array = new Uint8Array(0);
	private kbCtrlOffset = 0;

	// USB mass storage on root port 2 (replaces the keyboard there while attached; UHCI has two
	// root ports and no hub is emulated)
	private storage: UsbMassStorageDevice | null = null;

	// Absolute pointer state (0..32767)
	private absX = 0;
	private absY = 0;
	private buttons = 0;
	private wheel = 0;
	private reportPending = false;
	private readonly reportQueue: Array<{ x: number; y: number; buttons: number; wheel: number }> = [];
	// the position a restored state carries is often not where the guest cursor is (Tiny 7 saved
	// 0, 0 with its cursor at 400, 300), so the first host move after a reset or restore always
	// sends a report, even to the same coordinates
	private resyncPending = true;
	private irqAsserted = false;
	onIrqLower: ((irq: number) => void) | null = null;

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
		// Never shadow legacy PIC/PIT/8042/CMOS I/O ports (< 0x100).
		if (aligned < 0x100 || aligned === this._ioBase) return;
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
		this.reportQueue.length = 0;
		this.resyncPending = true;
	}

	resetKeyboardDevice(): void {
		this.kbDevAddress = 0;
		this.kbPendingAddress = -1;
		this.kbConfiguration = 0;
		this.kbIdleRate = 0;
		this.kbProtocol = 1;
		this.kbLeds = 0;
		this.kbModifiers = 0;
		this.kbPressedKeys = [];
		this.kbReportQueue = [];
		this.kbPendingE0 = false;
		this.kbPendingSetReport = false;
		this.kbCtrlData = new Uint8Array(0);
		this.kbCtrlOffset = 0;
	}

	reset(): void {
		this.usbCmd = 0x0000;
		this.usbSts = UHCI_STS_HCHALTED;
		this.usbIntr = 0x0000;
		this.frNum = 0x0000;
		this.frBaseAdd = 0x00000000;
		this.sofMod = 0x40;
		this.portSc1 = UHCI_PORT_CCS | UHCI_PORT_CSC | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE;
		this.portSc2 = this.port2Present()
			? (UHCI_PORT_CCS | UHCI_PORT_CSC | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE)
			: UHCI_PORT_ALWAYS_ONE;
		const wasAsserted = this.irqAsserted;
		this.irqAsserted = false;
		if (wasAsserted) {
			this.onIrqLower?.(this.irq);
		}
		this.resetDevice();
		this.resetKeyboardDevice();
		this.storage?.reset();
	}

	// plugs a USB drive into root port 2, or unplugs it with null; the connect status change bit
	// makes the guest hub driver enumerate it
	attachMassStorage(device: UsbMassStorageDevice | null): void {
		this.storage = device;
		device?.reset();
		this.resetKeyboardDevice();
		this.portSc2 = this.port2Present()
			? (UHCI_PORT_CCS | UHCI_PORT_CSC | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE)
			: (UHCI_PORT_CSC | UHCI_PORT_ALWAYS_ONE);
	}

	getMassStorage(): UsbMassStorageDevice | null {
		return this.storage;
	}

	private port2Present(): boolean {
		return this.storage !== null || this.keyboardEnabled;
	}

	setKeyboardEnabled(enabled: boolean): void {
		const next = Boolean(enabled);
		if (next === this.keyboardEnabled) return;
		this.keyboardEnabled = next;
		this.resetKeyboardDevice();
		if (next) {
			this.portSc2 = UHCI_PORT_CCS | UHCI_PORT_CSC | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE;
		} else {
			this.portSc2 = UHCI_PORT_CSC | UHCI_PORT_ALWAYS_ONE;
		}
	}

	isKeyboardEnabled(): boolean {
		return this.keyboardEnabled;
	}

	isKeyboardConfigured(): boolean {
		return this.keyboardEnabled && this.kbConfiguration !== 0 && (this.portSc2 & UHCI_PORT_PE) !== 0;
	}

	// True once the guest OS has enumerated and configured the USB HID Boot Keyboard and UHCI is running (or suspended).
	isKeyboardActive(): boolean {
		const suspended = this.frBaseAdd !== 0 && ((this.usbCmd & UHCI_CMD_EGSM) !== 0 || (this.portSc2 & UHCI_PORT_SUSP) !== 0);
		return (this.isRunning() || suspended) && this.isKeyboardConfigured();
	}

	// Raises UHCI Resume Detect (UHCI_STS_RD + UHCI_PORT_RD) when host input arrives while the guest
	// placed the controller in global suspend or suspended the target root port.
	private wakeFromSuspend(port: 1 | 2): void {
		if (this.frBaseAdd === 0) return;
		const portSuspended = port === 1
			? (this.portSc1 & UHCI_PORT_SUSP) !== 0
			: (this.portSc2 & UHCI_PORT_SUSP) !== 0;
		const hostSuspended = (this.usbCmd & UHCI_CMD_EGSM) !== 0 || (this.usbCmd & UHCI_CMD_RS) === 0;
		if (!portSuspended && !hostSuspended) return;
		if (port === 1 && (this.portSc1 & UHCI_PORT_SUSP) !== 0) {
			this.portSc1 = (this.portSc1 | UHCI_PORT_RD) & 0xFFFF;
		} else if (port === 2 && (this.portSc2 & UHCI_PORT_SUSP) !== 0) {
			this.portSc2 = (this.portSc2 | UHCI_PORT_RD) & 0xFFFF;
		}
		this.usbSts = (this.usbSts | UHCI_STS_RD) & 0xFFFF;
		this.updateIrq(true);
	}

	getKeyboardDeviceAddress(): number {
		return this.kbDevAddress;
	}

	getKeyboardLeds(): number {
		return this.kbLeds & 0x1F;
	}

	getKeyboardReportBytes(): Uint8Array {
		const out = new Uint8Array(8);
		out[0] = this.kbModifiers & 0xFF;
		out[1] = 0x00;
		if (this.kbPressedKeys.length > 6) {
			// USB HID Boot Keyboard spec: fill key slots with ErrorRollOver (0x01) on >6 keys.
			out.fill(0x01, 2, 8);
		} else {
			for (let i = 0; i < this.kbPressedKeys.length; i++) {
				out[2 + i] = this.kbPressedKeys[i] & 0xFF;
			}
		}
		return out;
	}

	/** Clears any held USB HID modifiers/keys and emits a clean zeroed release report. */
	releaseKeyboardKeys(): void {
		this.kbPendingE0 = false;
		if (this.kbModifiers === 0 && this.kbPressedKeys.length === 0) return;
		this.kbModifiers = 0;
		this.kbPressedKeys = [];
		this.enqueueKeyboardReport();
	}

	private enqueueKeyboardReport(): void {
		if (this.kbReportQueue.length >= USB_KEYBOARD_MAX_QUEUE) {
			this.kbReportQueue.shift();
		}
		this.kbReportQueue.push(this.getKeyboardReportBytes());
		if (this.isRunning() && this.frBaseAdd !== 0 && (this.portSc2 & UHCI_PORT_SUSP) === 0) {
			// Windows usbuhci.sys schedules the keyboard interrupt IN endpoint every 8 frames;
			// walk up to 8 frames so the report lands in the active TD immediately.
			for (let f = 0; f < 8; f++) {
				this.processFrame();
				if (this.kbReportQueue.length === 0) break;
			}
		} else if (this.isKeyboardConfigured()) {
			this.wakeFromSuspend(2);
		}
	}

	injectUsbKeyScancode(scancode: number, extended = false): void {
		if (!this.keyboardEnabled) return;
		const code = scancode & 0xFF;
		if (!extended && code === 0xE0) {
			this.kbPendingE0 = true;
			return;
		}
		const isExtended = extended || this.kbPendingE0;
		this.kbPendingE0 = false;
		if (code === 0xE1) return;

		const isBreak = (code & 0x80) !== 0;
		const usage = ps2Set1ToUsbHidUsage(code, isExtended);
		if (usage === 0) return;

		let changed = false;
		if (usage >= 0xE0 && usage <= 0xE7) {
			const bit = 1 << (usage - 0xE0);
			const nextMods = isBreak ? (this.kbModifiers & ~bit) : (this.kbModifiers | bit);
			if (nextMods !== this.kbModifiers) {
				this.kbModifiers = nextMods & 0xFF;
				changed = true;
			}
		} else if (isBreak) {
			const idx = this.kbPressedKeys.indexOf(usage);
			if (idx >= 0) {
				this.kbPressedKeys.splice(idx, 1);
				changed = true;
			}
		} else {
			if (!this.kbPressedKeys.includes(usage)) {
				this.kbPressedKeys.push(usage);
				changed = true;
			}
		}

		if (changed) {
			this.enqueueKeyboardReport();
		}
	}

	isRunning(): boolean {
		return (this.usbCmd & UHCI_CMD_RS) !== 0 && (this.usbCmd & UHCI_CMD_EGSM) === 0;
	}

	isConfigured(): boolean {
		return this.configuration !== 0 && (this.portSc1 & UHCI_PORT_PE) !== 0;
	}

	// True once the guest OS has enumerated and configured the USB HID Tablet and UHCI is running (or suspended).
	isActive(): boolean {
		const suspended = this.frBaseAdd !== 0 && ((this.usbCmd & UHCI_CMD_EGSM) !== 0 || (this.portSc1 & UHCI_PORT_SUSP) !== 0);
		return (this.isRunning() || suspended) && this.isConfigured();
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
		const last = this.reportQueue.length > 0 ? this.reportQueue[this.reportQueue.length - 1] : null;
		const prevX = last ? last.x : this.absX;
		const prevY = last ? last.y : this.absY;
		const prevBtn = last ? last.buttons : this.buttons;
		const changed = this.resyncPending || nx !== prevX || ny !== prevY || btn !== prevBtn || wh !== 0;
		this.resyncPending = false;
		if (!changed) return;

		if (!this.reportPending) {
			this.absX = nx;
			this.absY = ny;
			this.buttons = btn;
			this.wheel = wh;
			this.reportPending = true;
		} else if (this.reportQueue.length === 0 && btn === this.buttons && wh === 0) {
			// Coalesce pure motion into the in-flight report when button state has not changed.
			this.absX = nx;
			this.absY = ny;
		} else if (last && btn === last.buttons && wh === 0 && last.wheel === 0) {
			// Coalesce pure motion into the tail queued report.
			last.x = nx;
			last.y = ny;
		} else {
			// Preserve every button edge and wheel tick in FIFO order so button-up never overwrites button-down.
			if (this.reportQueue.length >= 32) {
				this.reportQueue.shift();
			}
			this.reportQueue.push({ x: nx, y: ny, buttons: btn, wheel: wh });
		}

		if (this.isRunning() && this.frBaseAdd !== 0 && (this.portSc1 & UHCI_PORT_SUSP) === 0) {
			for (let f = 0; f < 8; f++) {
				this.processFrame();
				if (!this.reportPending) break;
			}
		} else if (this.isConfigured()) {
			this.wakeFromSuspend(1);
		}
	}

	isIrqAsserted(): boolean {
		return this.irqAsserted;
	}

	private updateIrq(reassert = false): void {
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
		if (want) {
			if (reassert || !this.irqAsserted) {
				this.irqAsserted = true;
				this.memory?.raiseIrq(this.irq);
			}
		} else {
			const wasAsserted = this.irqAsserted;
			this.irqAsserted = false;
			this.memory?.lowerIrq(this.irq);
			if (wasAsserted) {
				this.onIrqLower?.(this.irq);
			}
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

	private handleKeyboardSetupPacket(bufAddr: number): boolean {
		const ram = this.memory?.ram;
		if (!ram || bufAddr < 0 || bufAddr + 8 > ram.byteLength) return false;

		const bmRequestType = ram[bufAddr];
		const bRequest = ram[bufAddr + 1];
		const wValue = ram[bufAddr + 2] | (ram[bufAddr + 3] << 8);
		const _wIndex = ram[bufAddr + 4] | (ram[bufAddr + 5] << 8);
		const wLength = ram[bufAddr + 6] | (ram[bufAddr + 7] << 8);

		this.kbCtrlData = new Uint8Array(0);
		this.kbCtrlOffset = 0;
		this.kbPendingSetReport = false;

		const reqType = (bmRequestType >>> 5) & 0x03;

		// Standard USB requests (type 0)
		if (reqType === 0) {
			switch (bRequest) {
				case 0x00: { // GET_STATUS
					this.kbCtrlData = new Uint8Array([0x00, 0x00]).subarray(0, Math.min(2, wLength));
					return true;
				}
				case 0x01: // CLEAR_FEATURE
				case 0x03: // SET_FEATURE
					return true;
				case 0x05: { // SET_ADDRESS
					this.kbPendingAddress = wValue & 0x7F;
					return true;
				}
				case 0x06: { // GET_DESCRIPTOR
					const descType = (wValue >>> 8) & 0xFF;
					const descIndex = wValue & 0xFF;
					let src: Uint8Array | null = null;
					if (descType === 0x01) {
						src = USB_KEYBOARD_DEVICE_DESC;
					} else if (descType === 0x02) {
						src = USB_KEYBOARD_CONFIG_DESC;
					} else if (descType === 0x03) {
						if (descIndex === 0) src = USB_STRING_LANG;
						else if (descIndex === 1) src = USB_STRING_MANUFACTURER;
						else if (descIndex === 2) src = USB_STRING_KEYBOARD_PRODUCT;
						else if (descIndex === 3) src = USB_STRING_KEYBOARD_SERIAL;
					} else if (descType === 0x21) {
						src = USB_KEYBOARD_HID_DESC;
					} else if (descType === 0x22) {
						src = USB_KEYBOARD_HID_REPORT_DESC;
					}
					if (!src) return false;
					const len = Math.min(src.length, wLength);
					this.kbCtrlData = src.subarray(0, len);
					return true;
				}
				case 0x08: { // GET_CONFIGURATION
					this.kbCtrlData = new Uint8Array([this.kbConfiguration & 0xFF]).subarray(0, Math.min(1, wLength));
					return true;
				}
				case 0x09: { // SET_CONFIGURATION
					this.kbConfiguration = wValue & 0xFF;
					return true;
				}
				case 0x0A: { // GET_INTERFACE
					this.kbCtrlData = new Uint8Array([0x00]).subarray(0, Math.min(1, wLength));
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
					const report = this.getKeyboardReportBytes();
					this.kbCtrlData = report.subarray(0, Math.min(report.length, wLength));
					return true;
				}
				case 0x02: { // GET_IDLE
					this.kbCtrlData = new Uint8Array([this.kbIdleRate & 0xFF]).subarray(0, Math.min(1, wLength));
					return true;
				}
				case 0x03: { // GET_PROTOCOL
					this.kbCtrlData = new Uint8Array([this.kbProtocol & 0xFF]).subarray(0, Math.min(1, wLength));
					return true;
				}
				case 0x09: { // SET_REPORT (LED output report)
					this.kbPendingSetReport = true;
					return true;
				}
				case 0x0A: { // SET_IDLE
					this.kbIdleRate = (wValue >>> 8) & 0xFF;
					return true;
				}
				case 0x0B: { // SET_PROTOCOL
					this.kbProtocol = wValue & 0xFF;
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

		const port1Enabled = (this.portSc1 & UHCI_PORT_PE) !== 0;
		const port2On = (this.portSc2 & UHCI_PORT_PE) !== 0;
		const port2Enabled = this.keyboardEnabled && this.storage === null && port2On;
		let target: 'tablet' | 'keyboard' | 'storage' | null = null;
		if (port1Enabled && devAddr === this.devAddress) {
			target = 'tablet';
		} else if (this.storage !== null && port2On && devAddr === this.storage.address) {
			target = 'storage';
		} else if (port2Enabled && devAddr === this.kbDevAddress) {
			target = 'keyboard';
		}

		if (!target) {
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

		if (target === 'storage') {
			const dev = this.storage!;
			const inRam = (len: number): boolean => !!ram && bufPtr >= 0 && bufPtr + len <= ram.byteLength;
			if (pid === USB_PID_SETUP) {
				if (endpt === 0 && inRam(8) && dev.setup(ram!.subarray(bufPtr, bufPtr + 8))) actLen = Math.min(8, maxLen);
				else stalled = true;
			} else if (pid === USB_PID_IN) {
				const res = endpt === 0 ? dev.controlIn(maxLen) : dev.bulkIn(endpt, maxLen);
				if (res === 'nak') nak = true;
				else if (res === 'stall') stalled = true;
				else {
					if (res.length > 0 && inRam(res.length)) ram!.set(res, bufPtr);
					actLen = res.length;
				}
			} else if (pid === USB_PID_OUT) {
				if (endpt === 0) {
					actLen = maxLen;
				} else {
					const data = maxLen > 0 && inRam(maxLen) ? ram!.slice(bufPtr, bufPtr + maxLen) : new Uint8Array(0);
					if (dev.bulkOut(endpt, data) === 'stall') stalled = true;
					else actLen = maxLen;
				}
			} else {
				stalled = true;
			}
		} else if (target === 'tablet') {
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
					const next = this.reportQueue.shift();
					if (next) {
						this.absX = next.x;
						this.absY = next.y;
						this.buttons = next.buttons;
						this.wheel = next.wheel;
						this.reportPending = true;
					} else {
						this.reportPending = false;
					}
					actLen = copyLen;
				}
			} else {
				stalled = true;
			}
		} else {
			// Port 2: USB HID Boot Keyboard
			if (endpt === 0) {
				if (pid === USB_PID_SETUP) {
					if (this.handleKeyboardSetupPacket(bufPtr)) {
						actLen = Math.min(8, maxLen);
					} else {
						stalled = true;
					}
				} else if (pid === USB_PID_IN) {
					if (this.kbPendingAddress >= 0 && maxLen === 0) {
						// Status stage of SET_ADDRESS completes here.
						this.kbDevAddress = this.kbPendingAddress;
						this.kbPendingAddress = -1;
						actLen = 0;
					} else {
						const avail = Math.max(0, this.kbCtrlData.length - this.kbCtrlOffset);
						const copyLen = Math.min(avail, maxLen);
						if (copyLen > 0 && ram && bufPtr >= 0 && bufPtr + copyLen <= ram.byteLength) {
							ram.set(this.kbCtrlData.subarray(this.kbCtrlOffset, this.kbCtrlOffset + copyLen), bufPtr);
						}
						this.kbCtrlOffset += copyLen;
						actLen = copyLen;
					}
				} else if (pid === USB_PID_OUT) {
					if (this.kbPendingSetReport && maxLen > 0 && ram && bufPtr >= 0 && bufPtr < ram.byteLength) {
						this.kbLeds = ram[bufPtr] & 0x1F;
						this.kbPendingSetReport = false;
					}
					actLen = maxLen;
				} else {
					stalled = true;
				}
			} else if (endpt === 1 && pid === USB_PID_IN) {
				if (this.kbConfiguration === 0 || this.kbReportQueue.length === 0) {
					nak = true;
				} else {
					const report = this.kbReportQueue.shift()!;
					const copyLen = Math.min(report.length, maxLen);
					if (copyLen > 0 && ram && bufPtr >= 0 && bufPtr + copyLen <= ram.byteLength) {
						ram.set(report.subarray(0, copyLen), bufPtr);
					}
					actLen = copyLen;
				}
			} else {
				stalled = true;
			}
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
			const addr = (ptr & 0xFFFFFFF0) >>> 0;
			if ((ptr & 0x02) !== 0) {
				// Queue Head (QH)
				const horizLink = this.readPhys32(addr);
				let qhAddr = addr;
				let elemPtr = this.readPhys32(qhAddr + 4);
				let qhSteps = 0;
				while ((elemPtr & 0x01) === 0 && qhSteps < 64) {
					qhSteps++;
					if ((elemPtr & 0x02) !== 0) {
						// Nested QH: advance qhAddr so completed TDs update this QH's element pointer.
						qhAddr = (elemPtr & 0xFFFFFFF0) >>> 0;
						elemPtr = this.readPhys32(qhAddr + 4);
						continue;
					}
					const res = this.executeTd((elemPtr & 0xFFFFFFF0) >>> 0);
					if (!res.completed) {
						break;
					}
					elemPtr = res.linkPtr;
					this.writePhys32(qhAddr + 4, elemPtr);
				}
				ptr = horizLink;
			} else {
				// Direct Transfer Descriptor (TD)
				const res = this.executeTd(addr);
				ptr = res.linkPtr;
			}
		}

		this.frNum = (this.frNum + 1) & 0x7FF;
		this.updateIrq(true);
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
				return (this.portSc2 | UHCI_PORT_ALWAYS_ONE) & 0xFFFF;
			default:
				return 0xFFFF;
		}
	}

	// PORTSC write: CSC/PEC are write-one-to-clear, PE/PR/SUSP read-write, and the falling
	// edge of PR resets the attached function to address 0.
	private static portWrite(cur: number, v: number): { next: number; resetEdge: boolean } {
		const prevReset = (cur & UHCI_PORT_PR) !== 0;
		const nextReset = (v & UHCI_PORT_PR) !== 0;
		// Clear W1C change bits (CSC, PEC)
		let next = cur & ~(v & (UHCI_PORT_CSC | UHCI_PORT_PEC));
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
		if ((v & UHCI_PORT_SUSP) !== 0) {
			next |= UHCI_PORT_SUSP;
		} else {
			next &= ~(UHCI_PORT_SUSP | UHCI_PORT_RD);
		}
		return {
			next: (next | UHCI_PORT_CCS | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE) & 0xFFFF,
			resetEdge: prevReset && !nextReset,
		};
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
					this.resetKeyboardDevice();
					this.storage?.reset();
					this.portSc1 = UHCI_PORT_CCS | UHCI_PORT_CSC | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE;
					this.portSc2 = this.port2Present()
						? (UHCI_PORT_CCS | UHCI_PORT_CSC | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE)
						: UHCI_PORT_ALWAYS_ONE;
				}
				this.usbCmd = v & ~UHCI_CMD_HCRESET;
				if ((this.usbCmd & UHCI_CMD_RS) !== 0 && (this.usbCmd & UHCI_CMD_EGSM) === 0) {
					this.usbSts &= ~UHCI_STS_HCHALTED;
				} else {
					this.usbSts |= UHCI_STS_HCHALTED;
				}
				if ((this.usbCmd & UHCI_CMD_FGR) !== 0) {
					this.usbSts |= UHCI_STS_RD;
					this.updateIrq();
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
				const { next, resetEdge } = UsbHidTablet.portWrite(this.portSc1, v);
				// Falling edge of Port Reset resets the attached USB HID Tablet to address 0.
				if (resetEdge) {
					this.resetDevice();
				}
				this.portSc1 = next;
				break;
			}
			case UHCI_REG_PORTSC2: {
				if (!this.port2Present()) {
					// Port 2 has no attached device; only allow clearing W1C change bits.
					this.portSc2 = ((this.portSc2 & ~(v & (UHCI_PORT_CSC | UHCI_PORT_PEC))) | UHCI_PORT_ALWAYS_ONE) & 0xFFFF;
					break;
				}
				const { next, resetEdge } = UsbHidTablet.portWrite(this.portSc2, v);
				// Falling edge of Port Reset resets the device on port 2 to address 0.
				if (resetEdge) {
					this.resetKeyboardDevice();
					this.storage?.reset();
				}
				this.portSc2 = next;
				break;
			}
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
			keyboardEnabled: this.keyboardEnabled,
			portSc2: this.portSc2 & 0xFFFF,
			kbDevAddress: this.kbDevAddress & 0x7F,
			kbPendingAddress: this.kbPendingAddress,
			kbConfiguration: this.kbConfiguration & 0xFF,
			kbIdleRate: this.kbIdleRate & 0xFF,
			kbProtocol: this.kbProtocol & 0xFF,
			kbLeds: this.kbLeds & 0x1F,
			kbModifiers: this.kbModifiers & 0xFF,
			kbPressedKeys: [...this.kbPressedKeys],
			kbReportQueue: this.kbReportQueue.map((r) => Array.from(r)),
		};
	}

	importState(state: Partial<UsbHidTabletState> | null | undefined, memory?: DosMemory): void {
		if (!state) {
			this.reset();
			return;
		}
		const targetBase = ((state.ioBase ?? USB_UHCI_IO_BASE) & 0xFFE0);
		if (targetBase >= 0x100) {
			if (memory) {
				this.relocateIoBase(memory, targetBase);
			} else {
				this._ioBase = targetBase;
			}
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
		this.resyncPending = true;
		this.ctrlData = new Uint8Array(0);
		this.ctrlOffset = 0;

		this.keyboardEnabled = state.keyboardEnabled ?? true;
		const defaultPortSc2 = this.keyboardEnabled
			? (UHCI_PORT_CCS | UHCI_PORT_CSC | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE)
			: UHCI_PORT_ALWAYS_ONE;
		this.portSc2 = (state.portSc2 ?? defaultPortSc2) & 0xFFFF;
		this.kbDevAddress = (state.kbDevAddress ?? 0) & 0x7F;
		this.kbPendingAddress = typeof state.kbPendingAddress === 'number' ? state.kbPendingAddress : -1;
		this.kbConfiguration = (state.kbConfiguration ?? 0) & 0xFF;
		this.kbIdleRate = (state.kbIdleRate ?? 0) & 0xFF;
		this.kbProtocol = (state.kbProtocol ?? 1) & 0xFF;
		this.kbLeds = (state.kbLeds ?? 0) & 0x1F;
		this.kbModifiers = (state.kbModifiers ?? 0) & 0xFF;
		this.kbPressedKeys = Array.isArray(state.kbPressedKeys)
			? state.kbPressedKeys.map((k) => k & 0xFF)
			: [];
		this.kbReportQueue = Array.isArray(state.kbReportQueue)
			? state.kbReportQueue.slice(-USB_KEYBOARD_MAX_QUEUE).map((r) => {
				const buf = new Uint8Array(8);
				if (Array.isArray(r)) {
					for (let i = 0; i < Math.min(8, r.length); i++) buf[i] = r[i] & 0xFF;
				}
				return buf;
			})
			: [];
		this.kbPendingE0 = false;
		this.kbPendingSetReport = false;
		this.kbCtrlData = new Uint8Array(0);
		this.kbCtrlOffset = 0;
		this.irqAsserted = false;
	}
}
