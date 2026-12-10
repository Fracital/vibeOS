// Windows Input, HID, USB, and Audio kernel driver suite for vibeOS LiberNT.
// Implements 35 drivers spanning Windows 1.0 through Windows 11:
// - Input & HID (14): i8042prt.sys, kbdclass.sys, mouclass.sys, kbdhid.sys, mouhid.sys,
//   hidclass.sys, hidparse.sys, hidusb.sys, vmmouse.sys, vboxmouse.sys, vmouse.vxd,
//   vkd.vxd, keyboard.drv, mouse.drv
// - USB Host, Hub & Class (9): usbuhci.sys, usbohci.sys, usbehci.sys, usbxhci.sys,
//   usbhub.sys, usbhub3.sys, usbport.sys, usbstor.sys, usbccgp.sys
// - Audio & Kernel Streaming (12): portcls.sys, ks.sys, ksthunk.sys, drmk.sys,
//   hdaudbus.sys, hdaudio.sys, ac97intc.sys, sb16.sys, es1371.sys, sndblst.drv,
//   wdmaud.sys, sysaudio.sys

import { NtStatus } from '../types';

// ---------------------------------------------------------------------------
// Core NT Driver / IRP Primitives
// ---------------------------------------------------------------------------

export type DriverCategory = 'input' | 'hid' | 'usb' | 'audio';

export type DriverArchitecture =
	| 'wdm'
	| 'wdf'
	| 'vxd'
	| 'win16-drv'
	| 'port-miniport'
	| 'ks';

export type DriverIrpMajor =
	| 'IRP_MJ_CREATE'
	| 'IRP_MJ_CLOSE'
	| 'IRP_MJ_READ'
	| 'IRP_MJ_WRITE'
	| 'IRP_MJ_DEVICE_CONTROL'
	| 'IRP_MJ_INTERNAL_DEVICE_CONTROL'
	| 'IRP_MJ_PNP'
	| 'IRP_MJ_POWER';

export interface DriverIrp {
	majorFunction: DriverIrpMajor;
	ioctl?: number;
	inputBuffer?: unknown;
	outputLength?: number;
	deviceName?: string;
}

export interface DriverIrpResult {
	status: number;
	information: number;
	output?: unknown;
}

export interface WindowsDriverDescriptor {
	name: string;
	serviceName: string;
	displayName: string;
	category: DriverCategory;
	architecture: DriverArchitecture;
	minWindows: string;
	maxWindows: string;
	devicePaths: string[];
	hardwareIds: string[];
	description: string;
}

export interface WindowsDriverInstance {
	readonly descriptor: WindowsDriverDescriptor;
	loaded: boolean;
	started: boolean;
	start(): number;
	stop(): number;
	dispatchIrp(irp: DriverIrp): DriverIrpResult;
}

// Compute authentic WDK CTL_CODE(DeviceType, Function, Method, Access).
export function ctlCode(
	deviceType: number,
	func: number,
	method: number,
	access: number,
): number {
	return (((deviceType & 0xffff) << 16) |
		((access & 0x3) << 14) |
		((func & 0xfff) << 2) |
		(method & 0x3)) >>> 0;
}

const FILE_DEVICE_KEYBOARD = 0x0000000b;
const FILE_DEVICE_MOUSE = 0x0000000f;
const FILE_DEVICE_KS = 0x0000002f;
const FILE_DEVICE_USB = 0x00000022;

const METHOD_BUFFERED = 0;
const METHOD_IN_DIRECT = 1;
const METHOD_OUT_DIRECT = 2;
const METHOD_NEITHER = 3;

const FILE_ANY_ACCESS = 0;

export const InputIoctl = {
	IOCTL_KEYBOARD_QUERY_ATTRIBUTES: ctlCode(FILE_DEVICE_KEYBOARD, 0x000, METHOD_BUFFERED, FILE_ANY_ACCESS),
	IOCTL_KEYBOARD_SET_TYPEMATIC: ctlCode(FILE_DEVICE_KEYBOARD, 0x001, METHOD_BUFFERED, FILE_ANY_ACCESS),
	IOCTL_KEYBOARD_SET_INDICATORS: ctlCode(FILE_DEVICE_KEYBOARD, 0x002, METHOD_BUFFERED, FILE_ANY_ACCESS),
	IOCTL_KEYBOARD_QUERY_TYPEMATIC: ctlCode(FILE_DEVICE_KEYBOARD, 0x008, METHOD_BUFFERED, FILE_ANY_ACCESS),
	IOCTL_KEYBOARD_QUERY_INDICATORS: ctlCode(FILE_DEVICE_KEYBOARD, 0x010, METHOD_BUFFERED, FILE_ANY_ACCESS),
	IOCTL_MOUSE_QUERY_ATTRIBUTES: ctlCode(FILE_DEVICE_MOUSE, 0x000, METHOD_BUFFERED, FILE_ANY_ACCESS),
	IOCTL_HID_GET_DEVICE_DESCRIPTOR: ctlCode(FILE_DEVICE_KEYBOARD, 0x000, METHOD_NEITHER, FILE_ANY_ACCESS),
	IOCTL_HID_GET_REPORT_DESCRIPTOR: ctlCode(FILE_DEVICE_KEYBOARD, 0x001, METHOD_NEITHER, FILE_ANY_ACCESS),
	IOCTL_HID_GET_DEVICE_ATTRIBUTES: ctlCode(FILE_DEVICE_KEYBOARD, 0x009, METHOD_NEITHER, FILE_ANY_ACCESS),
	IOCTL_HID_GET_COLLECTION_DESCRIPTOR: ctlCode(FILE_DEVICE_KEYBOARD, 100, METHOD_NEITHER, FILE_ANY_ACCESS),
	IOCTL_HID_GET_FEATURE: ctlCode(FILE_DEVICE_KEYBOARD, 100, METHOD_OUT_DIRECT, FILE_ANY_ACCESS),
	IOCTL_HID_SET_FEATURE: ctlCode(FILE_DEVICE_KEYBOARD, 100, METHOD_IN_DIRECT, FILE_ANY_ACCESS),
	IOCTL_HID_GET_INPUT_REPORT: ctlCode(FILE_DEVICE_KEYBOARD, 104, METHOD_OUT_DIRECT, FILE_ANY_ACCESS),
	IOCTL_HID_SET_OUTPUT_REPORT: ctlCode(FILE_DEVICE_KEYBOARD, 101, METHOD_IN_DIRECT, FILE_ANY_ACCESS),
	IOCTL_HID_GET_COLLECTION_INFORMATION: ctlCode(FILE_DEVICE_KEYBOARD, 106, METHOD_BUFFERED, FILE_ANY_ACCESS),
	IOCTL_HID_GET_MANUFACTURER_STRING: ctlCode(FILE_DEVICE_KEYBOARD, 110, METHOD_OUT_DIRECT, FILE_ANY_ACCESS),
	IOCTL_HID_GET_PRODUCT_STRING: ctlCode(FILE_DEVICE_KEYBOARD, 111, METHOD_OUT_DIRECT, FILE_ANY_ACCESS),
	IOCTL_HID_GET_SERIALNUMBER_STRING: ctlCode(FILE_DEVICE_KEYBOARD, 112, METHOD_OUT_DIRECT, FILE_ANY_ACCESS),
} as const;

export const UsbIoctl = {
	IOCTL_INTERNAL_USB_SUBMIT_URB: ctlCode(FILE_DEVICE_USB, 0x000, METHOD_NEITHER, FILE_ANY_ACCESS),
	IOCTL_USB_GET_NODE_INFORMATION: ctlCode(FILE_DEVICE_USB, 258, METHOD_BUFFERED, FILE_ANY_ACCESS),
	IOCTL_USB_GET_NODE_CONNECTION_INFORMATION: ctlCode(FILE_DEVICE_USB, 259, METHOD_BUFFERED, FILE_ANY_ACCESS),
	IOCTL_USB_GET_DESCRIPTOR_FROM_NODE_CONNECTION: ctlCode(FILE_DEVICE_USB, 260, METHOD_BUFFERED, FILE_ANY_ACCESS),
	IOCTL_USB_HUB_CYCLE_PORT: ctlCode(FILE_DEVICE_USB, 273, METHOD_BUFFERED, FILE_ANY_ACCESS),
} as const;

export const KsIoctl = {
	IOCTL_KS_PROPERTY: ctlCode(FILE_DEVICE_KS, 0x000, METHOD_NEITHER, FILE_ANY_ACCESS),
	IOCTL_KS_ENABLE_EVENT: ctlCode(FILE_DEVICE_KS, 0x001, METHOD_NEITHER, FILE_ANY_ACCESS),
	IOCTL_KS_DISABLE_EVENT: ctlCode(FILE_DEVICE_KS, 0x002, METHOD_NEITHER, FILE_ANY_ACCESS),
	IOCTL_KS_METHOD: ctlCode(FILE_DEVICE_KS, 0x003, METHOD_NEITHER, FILE_ANY_ACCESS),
	IOCTL_KS_WRITE_STREAM: ctlCode(FILE_DEVICE_KS, 0x004, METHOD_NEITHER, FILE_ANY_ACCESS),
	IOCTL_KS_READ_STREAM: ctlCode(FILE_DEVICE_KS, 0x005, METHOD_NEITHER, FILE_ANY_ACCESS),
	IOCTL_KS_RESET_STATE: ctlCode(FILE_DEVICE_KS, 0x006, METHOD_NEITHER, FILE_ANY_ACCESS),
} as const;

// ---------------------------------------------------------------------------
// Generic Ring Buffer
// ---------------------------------------------------------------------------

export class RingBuffer<T> {
	readonly capacity: number;
	private readonly buffer: Array<T | undefined>;
	private head = 0;
	private tail = 0;
	private count = 0;
	private overflows = 0;

	constructor(capacity = 256) {
		this.capacity = Math.max(1, capacity | 0);
		this.buffer = new Array<T | undefined>(this.capacity);
	}

	get length(): number {
		return this.count;
	}

	get overflowCount(): number {
		return this.overflows;
	}

	push(item: T): boolean {
		if (this.count >= this.capacity) {
			this.overflows++;
			return false;
		}
		this.buffer[this.tail] = item;
		this.tail = (this.tail + 1) % this.capacity;
		this.count++;
		return true;
	}

	pushOverwrite(item: T): void {
		if (this.count >= this.capacity) {
			this.overflows++;
			this.head = (this.head + 1) % this.capacity;
			this.count--;
		}
		this.buffer[this.tail] = item;
		this.tail = (this.tail + 1) % this.capacity;
		this.count++;
	}

	pop(): T | undefined {
		if (this.count === 0) return undefined;
		const item = this.buffer[this.head];
		this.buffer[this.head] = undefined;
		this.head = (this.head + 1) % this.capacity;
		this.count--;
		return item;
	}

	peek(): T | undefined {
		if (this.count === 0) return undefined;
		return this.buffer[this.head];
	}

	drain(maxItems = this.count): T[] {
		const n = Math.min(this.count, Math.max(0, maxItems));
		const out: T[] = [];
		for (let i = 0; i < n; i++) {
			const item = this.pop();
			if (item !== undefined) out.push(item);
		}
		return out;
	}

	clear(): void {
		this.buffer.fill(undefined);
		this.head = 0;
		this.tail = 0;
		this.count = 0;
	}
}

// ---------------------------------------------------------------------------
// Section 1: Input & HID Structures and Helpers
// ---------------------------------------------------------------------------

export const KeyFlags = {
	KEY_MAKE: 0x0000,
	KEY_BREAK: 0x0001,
	KEY_E0: 0x0002,
	KEY_E1: 0x0004,
} as const;

export const KeyboardLedFlags = {
	KEYBOARD_SCROLL_LOCK_ON: 0x0001,
	KEYBOARD_NUM_LOCK_ON: 0x0002,
	KEYBOARD_CAPS_LOCK_ON: 0x0004,
} as const;

export interface KeyboardInputData {
	unitId: number;
	makeCode: number;
	flags: number;
	reserved: number;
	extraInformation: number;
}

export interface KeyboardTypematicParameters {
	unitId: number;
	rate: number;
	delay: number;
}

export interface KeyboardIndicatorParameters {
	unitId: number;
	ledFlags: number;
}

export interface KeyboardAttributes {
	keyboardIdentifier: { type: number; subtype: number };
	keyboardMode: number;
	numberOfFunctionKeys: number;
	numberOfIndicators: number;
	numberOfKeysTotal: number;
	inputDataQueueLength: number;
	keyRepeatMinimum: KeyboardTypematicParameters;
	keyRepeatMaximum: KeyboardTypematicParameters;
}

export const MouseFlags = {
	MOUSE_MOVE_RELATIVE: 0x0000,
	MOUSE_MOVE_ABSOLUTE: 0x0001,
	MOUSE_VIRTUAL_DESKTOP: 0x0002,
	MOUSE_ATTRIBUTES_CHANGED: 0x0004,
} as const;

export const MouseButtonFlags = {
	MOUSE_LEFT_BUTTON_DOWN: 0x0001,
	MOUSE_LEFT_BUTTON_UP: 0x0002,
	MOUSE_RIGHT_BUTTON_DOWN: 0x0004,
	MOUSE_RIGHT_BUTTON_UP: 0x0008,
	MOUSE_MIDDLE_BUTTON_DOWN: 0x0010,
	MOUSE_MIDDLE_BUTTON_UP: 0x0020,
	MOUSE_BUTTON_4_DOWN: 0x0040,
	MOUSE_BUTTON_4_UP: 0x0080,
	MOUSE_BUTTON_5_DOWN: 0x0100,
	MOUSE_BUTTON_5_UP: 0x0200,
	MOUSE_WHEEL: 0x0400,
	MOUSE_HWHEEL: 0x0800,
} as const;

export interface MouseInputData {
	unitId: number;
	flags: number;
	buttonFlags: number;
	buttonData: number;
	rawButtons: number;
	lastX: number;
	lastY: number;
	extraInformation: number;
}

export interface MouseAttributes {
	mouseIdentifier: number;
	numberOfButtons: number;
	sampleRate: number;
	inputDataQueueLength: number;
}

export const ABSOLUTE_COORD_MAX = 65535;

// Convert pixel coordinate in [0, span - 1] to 1:1 kernel-synced 0..65535 absolute space.
export function normalizeAbsoluteCoordinate(pixel: number, span: number): number {
	if (!Number.isFinite(pixel) || !Number.isFinite(span) || span <= 1) {
		return 0;
	}
	const clamped = Math.max(0, Math.min(span - 1, pixel));
	return Math.round((clamped / (span - 1)) * ABSOLUTE_COORD_MAX);
}

// Convert kernel 0..65535 absolute coordinate back to pixel space [0, span - 1].
export function denormalizeAbsoluteCoordinate(absCoord: number, span: number): number {
	if (!Number.isFinite(absCoord) || !Number.isFinite(span) || span <= 1) {
		return 0;
	}
	const clamped = Math.max(0, Math.min(ABSOLUTE_COORD_MAX, absCoord));
	return Math.round((clamped / ABSOLUTE_COORD_MAX) * (span - 1));
}

// Clamp a raw absolute coordinate directly into 0..65535 integer range.
export function clampAbsoluteCoordinate(absCoord: number): number {
	if (!Number.isFinite(absCoord)) return 0;
	return Math.max(0, Math.min(ABSOLUTE_COORD_MAX, Math.round(absCoord)));
}

// ---------------------------------------------------------------------------
// HID Report Descriptor Parser (hidparse.sys)
// ---------------------------------------------------------------------------

export type HidpReportType = 'input' | 'output' | 'feature';

export interface HidpButtonCaps {
	usagePage: number;
	reportId: number;
	bitOffset: number;
	bitSize: number;
	reportCount: number;
	isArray: boolean;
	isRange: boolean;
	usageMin: number;
	usageMax: number;
	isAbsolute: boolean;
}

export interface HidpValueCaps {
	usagePage: number;
	reportId: number;
	bitOffset: number;
	bitSize: number;
	reportCount: number;
	usageMin: number;
	usageMax: number;
	logicalMin: number;
	logicalMax: number;
	physicalMin: number;
	physicalMax: number;
	isAbsolute: boolean;
}

export interface HidpCaps {
	usage: number;
	usagePage: number;
	inputReportByteLength: number;
	outputReportByteLength: number;
	featureReportByteLength: number;
	numberLinkCollectionNodes: number;
	numberInputButtonCaps: number;
	numberInputValueCaps: number;
	numberOutputButtonCaps: number;
	numberOutputValueCaps: number;
	numberFeatureButtonCaps: number;
	numberFeatureValueCaps: number;
}

export interface HidpPreparsedData {
	rawDescriptor: Uint8Array;
	caps: HidpCaps;
	usesReportIds: boolean;
	inputButtonCaps: HidpButtonCaps[];
	inputValueCaps: HidpValueCaps[];
	outputButtonCaps: HidpButtonCaps[];
	outputValueCaps: HidpValueCaps[];
	featureButtonCaps: HidpButtonCaps[];
	featureValueCaps: HidpValueCaps[];
}

interface HidGlobalState {
	usagePage: number;
	logicalMin: number;
	logicalMax: number;
	physicalMin: number;
	physicalMax: number;
	reportSize: number;
	reportId: number;
	reportCount: number;
}

interface HidLocalState {
	usages: number[];
	usageMin: number | null;
	usageMax: number | null;
}

function readSignedHidInt(bytes: Uint8Array, offset: number, size: number): number {
	if (size === 0) return 0;
	if (size === 1) {
		const v = bytes[offset];
		return v & 0x80 ? v - 0x100 : v;
	}
	if (size === 2) {
		const v = bytes[offset] | (bytes[offset + 1] << 8);
		return v & 0x8000 ? v - 0x10000 : v;
	}
	const v =
		(bytes[offset] |
			(bytes[offset + 1] << 8) |
			(bytes[offset + 2] << 16) |
			(bytes[offset + 3] << 24)) |
		0;
	return v;
}

function readUnsignedHidInt(bytes: Uint8Array, offset: number, size: number): number {
	if (size === 0) return 0;
	if (size === 1) return bytes[offset];
	if (size === 2) return bytes[offset] | (bytes[offset + 1] << 8);
	return (
		(bytes[offset] |
			(bytes[offset + 1] << 8) |
			(bytes[offset + 2] << 16) |
			(bytes[offset + 3] << 24)) >>>
		0
	);
}

// Parse a binary USB HID 1.11 Report Descriptor into HIDP_PREPARSED_DATA.
export function parseHidReportDescriptor(descriptor: Uint8Array): HidpPreparsedData {
	let global: HidGlobalState = {
		usagePage: 0,
		logicalMin: 0,
		logicalMax: 0,
		physicalMin: 0,
		physicalMax: 0,
		reportSize: 0,
		reportId: 0,
		reportCount: 0,
	};
	const globalStack: HidGlobalState[] = [];
	const local: HidLocalState = { usages: [], usageMin: null, usageMax: null };

	let topUsagePage = 0;
	let topUsage = 0;
	let collectionCount = 0;
	let usesReportIds = false;

	const inputBitOffsets = new Map<number, number>();
	const outputBitOffsets = new Map<number, number>();
	const featureBitOffsets = new Map<number, number>();

	const inputButtonCaps: HidpButtonCaps[] = [];
	const inputValueCaps: HidpValueCaps[] = [];
	const outputButtonCaps: HidpButtonCaps[] = [];
	const outputValueCaps: HidpValueCaps[] = [];
	const featureButtonCaps: HidpButtonCaps[] = [];
	const featureValueCaps: HidpValueCaps[] = [];

	const resetLocal = (): void => {
		local.usages = [];
		local.usageMin = null;
		local.usageMax = null;
	};

	let pos = 0;
	while (pos < descriptor.length) {
		const prefix = descriptor[pos++];
		if (prefix === 0xfe) {
			// Long item: bDataSize, bLongItemTag, data...
			if (pos + 1 >= descriptor.length) break;
			const dataSize = descriptor[pos];
			pos += 2 + dataSize;
			continue;
		}
		const sizeCode = prefix & 0x03;
		const dataSize = sizeCode === 3 ? 4 : sizeCode;
		const itemType = (prefix >> 2) & 0x03;
		const itemTag = (prefix >> 4) & 0x0f;
		if (pos + dataSize > descriptor.length) break;

		const uval = readUnsignedHidInt(descriptor, pos, dataSize);
		const sval = readSignedHidInt(descriptor, pos, dataSize);
		pos += dataSize;

		if (itemType === 1) {
			// Global items
			switch (itemTag) {
				case 0x0:
					global.usagePage = uval;
					break;
				case 0x1:
					global.logicalMin = sval;
					break;
				case 0x2:
					global.logicalMax = sval < 0 && global.logicalMin >= 0 ? uval : sval;
					break;
				case 0x3:
					global.physicalMin = sval;
					break;
				case 0x4:
					global.physicalMax = sval;
					break;
				case 0x7:
					global.reportSize = uval;
					break;
				case 0x8:
					global.reportId = uval;
					usesReportIds = true;
					break;
				case 0x9:
					global.reportCount = uval;
					break;
				case 0xa:
					globalStack.push({ ...global });
					break;
				case 0xb:
					if (globalStack.length > 0) {
						global = globalStack.pop()!;
					}
					break;
				default:
					break;
			}
		} else if (itemType === 2) {
			// Local items
			switch (itemTag) {
				case 0x0:
					local.usages.push(uval);
					break;
				case 0x1:
					local.usageMin = uval;
					break;
				case 0x2:
					local.usageMax = uval;
					break;
				default:
					break;
			}
		} else if (itemType === 0) {
			// Main items
			if (itemTag === 0xa) {
				// Collection
				if (collectionCount === 0) {
					topUsagePage = global.usagePage;
					topUsage = local.usages[0] ?? local.usageMin ?? 0;
				}
				collectionCount++;
				resetLocal();
			} else if (itemTag === 0xc) {
				// End Collection
				resetLocal();
			} else if (itemTag === 0x8 || itemTag === 0x9 || itemTag === 0xb) {
				const isInput = itemTag === 0x8;
				const isOutput = itemTag === 0x9;
				const offsetMap = isInput
					? inputBitOffsets
					: isOutput
						? outputBitOffsets
						: featureBitOffsets;
				const btnList = isInput
					? inputButtonCaps
					: isOutput
						? outputButtonCaps
						: featureButtonCaps;
				const valList = isInput
					? inputValueCaps
					: isOutput
						? outputValueCaps
						: featureValueCaps;

				const rid = global.reportId;
				const startBit = offsetMap.get(rid) ?? (usesReportIds ? 8 : 0);
				const totalBits = global.reportSize * global.reportCount;
				const isConstant = (uval & 0x01) !== 0;
				const isVariable = (uval & 0x02) !== 0;
				const isRelative = (uval & 0x04) !== 0;

				if (!isConstant && global.reportCount > 0 && global.reportSize > 0) {
					const isButtonBitmap = isVariable && global.reportSize === 1;
					const isSelectorArray = !isVariable;
					if (isButtonBitmap || isSelectorArray) {
						const uMin = local.usageMin ?? local.usages[0] ?? 0;
						const uMax =
							local.usageMax ??
							(local.usages.length > 0
								? local.usages[local.usages.length - 1]
								: uMin + Math.max(0, global.reportCount - 1));
						btnList.push({
							usagePage: global.usagePage,
							reportId: rid,
							bitOffset: startBit,
							bitSize: global.reportSize,
							reportCount: global.reportCount,
							isArray: isSelectorArray,
							isRange: local.usageMin !== null && local.usageMax !== null,
							usageMin: uMin,
							usageMax: uMax,
							isAbsolute: !isRelative,
						});
					} else {
						// Variable multi-bit values (e.g. X, Y, Wheel)
						for (let i = 0; i < global.reportCount; i++) {
							const usage =
								local.usages[i] ??
								(local.usageMin !== null ? local.usageMin + i : local.usages[0] ?? 0);
							valList.push({
								usagePage: global.usagePage,
								reportId: rid,
								bitOffset: startBit + i * global.reportSize,
								bitSize: global.reportSize,
								reportCount: 1,
								usageMin: usage,
								usageMax: usage,
								logicalMin: global.logicalMin,
								logicalMax: global.logicalMax,
								physicalMin: global.physicalMin,
								physicalMax: global.physicalMax,
								isAbsolute: !isRelative,
							});
						}
					}
				}
				offsetMap.set(rid, startBit + totalBits);
				resetLocal();
			}
		}
	}

	const maxBytes = (map: Map<number, number>): number => {
		let maxBits = 0;
		for (const bits of map.values()) {
			if (bits > maxBits) maxBits = bits;
		}
		return Math.ceil(maxBits / 8);
	};

	const caps: HidpCaps = {
		usage: topUsage,
		usagePage: topUsagePage,
		inputReportByteLength: maxBytes(inputBitOffsets),
		outputReportByteLength: maxBytes(outputBitOffsets),
		featureReportByteLength: maxBytes(featureBitOffsets),
		numberLinkCollectionNodes: collectionCount,
		numberInputButtonCaps: inputButtonCaps.length,
		numberInputValueCaps: inputValueCaps.length,
		numberOutputButtonCaps: outputButtonCaps.length,
		numberOutputValueCaps: outputValueCaps.length,
		numberFeatureButtonCaps: featureButtonCaps.length,
		numberFeatureValueCaps: featureValueCaps.length,
	};

	return {
		rawDescriptor: new Uint8Array(descriptor),
		caps,
		usesReportIds,
		inputButtonCaps,
		inputValueCaps,
		outputButtonCaps,
		outputValueCaps,
		featureButtonCaps,
		featureValueCaps,
	};
}

function readBitField(
	report: Uint8Array,
	bitOffset: number,
	bitSize: number,
	signed: boolean,
): number {
	let raw = 0;
	for (let i = 0; i < bitSize; i++) {
		const bitIndex = bitOffset + i;
		const byteIndex = bitIndex >> 3;
		if (byteIndex >= report.length) break;
		const bit = (report[byteIndex] >> (bitIndex & 7)) & 1;
		raw |= bit << i;
	}
	if (signed && bitSize > 0 && bitSize < 32) {
		const signBit = 1 << (bitSize - 1);
		if (raw & signBit) {
			raw -= 1 << bitSize;
		}
	}
	return raw;
}

export function hidpGetUsageValue(
	preparsed: HidpPreparsedData,
	reportType: HidpReportType,
	usagePage: number,
	usage: number,
	report: Uint8Array,
): number | null {
	const list =
		reportType === 'input'
			? preparsed.inputValueCaps
			: reportType === 'output'
				? preparsed.outputValueCaps
				: preparsed.featureValueCaps;
	const reportId = preparsed.usesReportIds ? (report[0] ?? 0) : 0;
	for (const cap of list) {
		if (
			cap.reportId === reportId &&
			cap.usagePage === usagePage &&
			usage >= cap.usageMin &&
			usage <= cap.usageMax
		) {
			return readBitField(report, cap.bitOffset, cap.bitSize, cap.logicalMin < 0);
		}
	}
	return null;
}

export function hidpGetUsages(
	preparsed: HidpPreparsedData,
	reportType: HidpReportType,
	usagePage: number,
	report: Uint8Array,
): number[] {
	const list =
		reportType === 'input'
			? preparsed.inputButtonCaps
			: reportType === 'output'
				? preparsed.outputButtonCaps
				: preparsed.featureButtonCaps;
	const reportId = preparsed.usesReportIds ? (report[0] ?? 0) : 0;
	const active: number[] = [];
	for (const cap of list) {
		if (cap.reportId !== reportId || cap.usagePage !== usagePage) continue;
		if (cap.isArray) {
			for (let i = 0; i < cap.reportCount; i++) {
				const code = readBitField(report, cap.bitOffset + i * cap.bitSize, cap.bitSize, false);
				if (code > 0 && code >= cap.usageMin && code <= cap.usageMax) {
					active.push(code);
				}
			}
		} else {
			for (let i = 0; i < cap.reportCount; i++) {
				const bit = readBitField(report, cap.bitOffset + i * cap.bitSize, cap.bitSize, false);
				if (bit !== 0) {
					active.push(cap.usageMin + i);
				}
			}
		}
	}
	return active;
}

// Standard 6-byte USB HID Absolute Tablet Report Descriptor (0..65535 X/Y + 5 Buttons + Wheel).
export const USB_HID_TABLET_REPORT_DESCRIPTOR = new Uint8Array([
	0x05, 0x01, // Usage Page (Generic Desktop)
	0x09, 0x02, // Usage (Mouse)
	0xa1, 0x01, // Collection (Application)
	0x09, 0x01, //   Usage (Pointer)
	0xa1, 0x00, //   Collection (Physical)
	0x05, 0x09, //     Usage Page (Button)
	0x19, 0x01, //     Usage Minimum (Button 1)
	0x29, 0x05, //     Usage Maximum (Button 5)
	0x15, 0x00, //     Logical Minimum (0)
	0x25, 0x01, //     Logical Maximum (1)
	0x95, 0x05, //     Report Count (5)
	0x75, 0x01, //     Report Size (1)
	0x81, 0x02, //     Input (Data, Variable, Absolute)
	0x95, 0x01, //     Report Count (1)
	0x75, 0x03, //     Report Size (3)
	0x81, 0x03, //     Input (Constant)
	0x05, 0x01, //     Usage Page (Generic Desktop)
	0x09, 0x30, //     Usage (X)
	0x09, 0x31, //     Usage (Y)
	0x15, 0x00, //     Logical Minimum (0)
	0x26, 0xff, 0xff, // Logical Maximum (65535)
	0x75, 0x10, //     Report Size (16)
	0x95, 0x02, //     Report Count (2)
	0x81, 0x02, //     Input (Data, Variable, Absolute)
	0x09, 0x38, //     Usage (Wheel)
	0x15, 0x81, //     Logical Minimum (-127)
	0x25, 0x7f, //     Logical Maximum (127)
	0x75, 0x08, //     Report Size (8)
	0x95, 0x01, //     Report Count (1)
	0x81, 0x06, //     Input (Data, Variable, Relative)
	0xc0, //   End Collection
	0xc0, // End Collection
]);

// Standard 8-byte USB HID Boot Keyboard Report Descriptor.
export const USB_HID_KEYBOARD_REPORT_DESCRIPTOR = new Uint8Array([
	0x05, 0x01, // Usage Page (Generic Desktop)
	0x09, 0x06, // Usage (Keyboard)
	0xa1, 0x01, // Collection (Application)
	0x05, 0x07, //   Usage Page (Keyboard/Keypad)
	0x19, 0xe0, //   Usage Minimum (Left Control)
	0x29, 0xe7, //   Usage Maximum (Right GUI)
	0x15, 0x00, //   Logical Minimum (0)
	0x25, 0x01, //   Logical Maximum (1)
	0x75, 0x01, //   Report Size (1)
	0x95, 0x08, //   Report Count (8)
	0x81, 0x02, //   Input (Data, Variable, Absolute)
	0x95, 0x01, //   Report Count (1)
	0x75, 0x08, //   Report Size (8)
	0x81, 0x01, //   Input (Constant)
	0x95, 0x05, //   Report Count (5)
	0x75, 0x01, //   Report Size (1)
	0x05, 0x08, //   Usage Page (LEDs)
	0x19, 0x01, //   Usage Minimum (Num Lock)
	0x29, 0x05, //   Usage Maximum (Kana)
	0x91, 0x02, //   Output (Data, Variable, Absolute)
	0x95, 0x01, //   Report Count (1)
	0x75, 0x03, //   Report Size (3)
	0x91, 0x01, //   Output (Constant)
	0x95, 0x06, //   Report Count (6)
	0x75, 0x08, //   Report Size (8)
	0x15, 0x00, //   Logical Minimum (0)
	0x25, 0x65, //   Logical Maximum (101)
	0x05, 0x07, //   Usage Page (Keyboard/Keypad)
	0x19, 0x00, //   Usage Minimum (0)
	0x29, 0x65, //   Usage Maximum (101)
	0x81, 0x00, //   Input (Data, Array)
	0xc0, // End Collection
]);

// USB HID Usage ID (Page 0x07) to PS/2 Set 1 make code mapping.
const HID_USAGE_TO_PS2_SET1: Record<number, { makeCode: number; e0?: boolean }> = {
	0x04: { makeCode: 0x1e }, // A
	0x05: { makeCode: 0x30 }, // B
	0x06: { makeCode: 0x2e }, // C
	0x07: { makeCode: 0x20 }, // D
	0x08: { makeCode: 0x12 }, // E
	0x09: { makeCode: 0x21 }, // F
	0x0a: { makeCode: 0x22 }, // G
	0x0b: { makeCode: 0x23 }, // H
	0x0c: { makeCode: 0x17 }, // I
	0x0d: { makeCode: 0x24 }, // J
	0x0e: { makeCode: 0x25 }, // K
	0x0f: { makeCode: 0x26 }, // L
	0x10: { makeCode: 0x32 }, // M
	0x11: { makeCode: 0x31 }, // N
	0x12: { makeCode: 0x18 }, // O
	0x13: { makeCode: 0x19 }, // P
	0x14: { makeCode: 0x10 }, // Q
	0x15: { makeCode: 0x13 }, // R
	0x16: { makeCode: 0x1f }, // S
	0x17: { makeCode: 0x14 }, // T
	0x18: { makeCode: 0x16 }, // U
	0x19: { makeCode: 0x2f }, // V
	0x1a: { makeCode: 0x11 }, // W
	0x1b: { makeCode: 0x2d }, // X
	0x1c: { makeCode: 0x15 }, // Y
	0x1d: { makeCode: 0x2c }, // Z
	0x1e: { makeCode: 0x02 }, // 1
	0x1f: { makeCode: 0x03 }, // 2
	0x20: { makeCode: 0x04 }, // 3
	0x21: { makeCode: 0x05 }, // 4
	0x22: { makeCode: 0x06 }, // 5
	0x23: { makeCode: 0x07 }, // 6
	0x24: { makeCode: 0x08 }, // 7
	0x25: { makeCode: 0x09 }, // 8
	0x26: { makeCode: 0x0a }, // 9
	0x27: { makeCode: 0x0b }, // 0
	0x28: { makeCode: 0x1c }, // Enter
	0x29: { makeCode: 0x01 }, // Escape
	0x2a: { makeCode: 0x0e }, // Backspace
	0x2b: { makeCode: 0x0f }, // Tab
	0x2c: { makeCode: 0x39 }, // Space
	0x39: { makeCode: 0x3a }, // Caps Lock
	0x3a: { makeCode: 0x3b }, // F1
	0x3b: { makeCode: 0x3c }, // F2
	0x3c: { makeCode: 0x3d }, // F3
	0x3d: { makeCode: 0x3e }, // F4
	0x4f: { makeCode: 0x4d, e0: true }, // Right Arrow
	0x50: { makeCode: 0x4b, e0: true }, // Left Arrow
	0x51: { makeCode: 0x50, e0: true }, // Down Arrow
	0x52: { makeCode: 0x48, e0: true }, // Up Arrow
	0xe0: { makeCode: 0x1d }, // Left Ctrl
	0xe1: { makeCode: 0x2a }, // Left Shift
	0xe2: { makeCode: 0x38 }, // Left Alt
	0xe3: { makeCode: 0x5b, e0: true }, // Left GUI
	0xe4: { makeCode: 0x1d, e0: true }, // Right Ctrl
	0xe5: { makeCode: 0x36 }, // Right Shift
	0xe6: { makeCode: 0x38, e0: true }, // Right Alt
};

// ---------------------------------------------------------------------------
// Base Driver Class
// ---------------------------------------------------------------------------

export abstract class BaseWindowsDriver implements WindowsDriverInstance {
	readonly descriptor: WindowsDriverDescriptor;
	loaded = true;
	started = false;

	constructor(descriptor: WindowsDriverDescriptor) {
		this.descriptor = descriptor;
	}

	start(): number {
		this.started = true;
		return NtStatus.STATUS_SUCCESS;
	}

	stop(): number {
		this.started = false;
		return NtStatus.STATUS_SUCCESS;
	}

	dispatchIrp(irp: DriverIrp): DriverIrpResult {
		if (!this.started && irp.majorFunction !== 'IRP_MJ_PNP') {
			return { status: NtStatus.STATUS_UNSUCCESSFUL, information: 0 };
		}
		switch (irp.majorFunction) {
			case 'IRP_MJ_CREATE':
			case 'IRP_MJ_CLOSE':
			case 'IRP_MJ_PNP':
			case 'IRP_MJ_POWER':
				return { status: NtStatus.STATUS_SUCCESS, information: 0 };
			default:
				return { status: NtStatus.STATUS_NOT_IMPLEMENTED, information: 0 };
		}
	}
}

// ---------------------------------------------------------------------------
// Input & HID Drivers (14 Drivers)
// ---------------------------------------------------------------------------

export class KbdClassDriver extends BaseWindowsDriver {
	readonly queue: RingBuffer<KeyboardInputData>;
	readonly attributes: KeyboardAttributes;
	indicators: KeyboardIndicatorParameters = { unitId: 0, ledFlags: 0 };
	typematic: KeyboardTypematicParameters = { unitId: 0, rate: 30, delay: 250 };

	constructor(descriptor: WindowsDriverDescriptor, queueCapacity = 256) {
		super(descriptor);
		this.queue = new RingBuffer<KeyboardInputData>(queueCapacity);
		this.attributes = {
			keyboardIdentifier: { type: 4, subtype: 0 },
			keyboardMode: 1,
			numberOfFunctionKeys: 12,
			numberOfIndicators: 3,
			numberOfKeysTotal: 104,
			inputDataQueueLength: queueCapacity,
			keyRepeatMinimum: { unitId: 0, rate: 2, delay: 250 },
			keyRepeatMaximum: { unitId: 0, rate: 30, delay: 1000 },
		};
	}

	serviceCallback(packet: KeyboardInputData): void {
		this.queue.pushOverwrite({ ...packet });
	}

	readPackets(maxPackets = 32): KeyboardInputData[] {
		return this.queue.drain(maxPackets);
	}

	override dispatchIrp(irp: DriverIrp): DriverIrpResult {
		if (irp.majorFunction === 'IRP_MJ_READ') {
			const maxPackets = Math.max(1, Math.floor((irp.outputLength ?? 12 * 32) / 12));
			const packets = this.readPackets(maxPackets);
			return {
				status: NtStatus.STATUS_SUCCESS,
				information: packets.length * 12,
				output: packets,
			};
		}
		if (irp.majorFunction === 'IRP_MJ_DEVICE_CONTROL') {
			switch (irp.ioctl) {
				case InputIoctl.IOCTL_KEYBOARD_QUERY_ATTRIBUTES:
					return {
						status: NtStatus.STATUS_SUCCESS,
						information: 36,
						output: { ...this.attributes },
					};
				case InputIoctl.IOCTL_KEYBOARD_QUERY_INDICATORS:
					return {
						status: NtStatus.STATUS_SUCCESS,
						information: 4,
						output: { ...this.indicators },
					};
				case InputIoctl.IOCTL_KEYBOARD_SET_INDICATORS: {
					const input = irp.inputBuffer as Partial<KeyboardIndicatorParameters> | undefined;
					if (!input || typeof input.ledFlags !== 'number') {
						return { status: NtStatus.STATUS_INVALID_PARAMETER, information: 0 };
					}
					this.indicators = {
						unitId: input.unitId ?? 0,
						ledFlags: input.ledFlags & 0x07,
					};
					return { status: NtStatus.STATUS_SUCCESS, information: 4 };
				}
				case InputIoctl.IOCTL_KEYBOARD_QUERY_TYPEMATIC:
					return {
						status: NtStatus.STATUS_SUCCESS,
						information: 6,
						output: { ...this.typematic },
					};
				case InputIoctl.IOCTL_KEYBOARD_SET_TYPEMATIC: {
					const input = irp.inputBuffer as Partial<KeyboardTypematicParameters> | undefined;
					if (!input || typeof input.rate !== 'number' || typeof input.delay !== 'number') {
						return { status: NtStatus.STATUS_INVALID_PARAMETER, information: 0 };
					}
					this.typematic = {
						unitId: input.unitId ?? 0,
						rate: Math.max(2, Math.min(30, input.rate)),
						delay: Math.max(250, Math.min(1000, input.delay)),
					};
					return { status: NtStatus.STATUS_SUCCESS, information: 6 };
				}
				default:
					return { status: NtStatus.STATUS_NOT_IMPLEMENTED, information: 0 };
			}
		}
		return super.dispatchIrp(irp);
	}
}

export class MouClassDriver extends BaseWindowsDriver {
	readonly queue: RingBuffer<MouseInputData>;
	readonly attributes: MouseAttributes;
	lastAbsoluteX = 0;
	lastAbsoluteY = 0;
	currentButtons = 0;

	constructor(descriptor: WindowsDriverDescriptor, queueCapacity = 256) {
		super(descriptor);
		this.queue = new RingBuffer<MouseInputData>(queueCapacity);
		this.attributes = {
			mouseIdentifier: 0x0080, // WHEELMOUSE_HID_HARDWARE
			numberOfButtons: 5,
			sampleRate: 1000,
			inputDataQueueLength: queueCapacity,
		};
	}

	serviceCallback(packet: MouseInputData): void {
		const copy = { ...packet };
		if ((copy.flags & MouseFlags.MOUSE_MOVE_ABSOLUTE) !== 0) {
			copy.lastX = clampAbsoluteCoordinate(copy.lastX);
			copy.lastY = clampAbsoluteCoordinate(copy.lastY);
			this.lastAbsoluteX = copy.lastX;
			this.lastAbsoluteY = copy.lastY;
		}
		this.updateButtonState(copy.buttonFlags);
		this.queue.pushOverwrite(copy);
	}

	injectAbsoluteMove(
		absX: number,
		absY: number,
		buttonFlags = 0,
		buttonData = 0,
		unitId = 0,
	): MouseInputData {
		const packet: MouseInputData = {
			unitId,
			flags: MouseFlags.MOUSE_MOVE_ABSOLUTE | MouseFlags.MOUSE_VIRTUAL_DESKTOP,
			buttonFlags,
			buttonData,
			rawButtons: this.currentButtons,
			lastX: clampAbsoluteCoordinate(absX),
			lastY: clampAbsoluteCoordinate(absY),
			extraInformation: 0,
		};
		this.serviceCallback(packet);
		return packet;
	}

	readPackets(maxPackets = 32): MouseInputData[] {
		return this.queue.drain(maxPackets);
	}

	private updateButtonState(buttonFlags: number): void {
		if (buttonFlags & MouseButtonFlags.MOUSE_LEFT_BUTTON_DOWN) this.currentButtons |= 0x01;
		if (buttonFlags & MouseButtonFlags.MOUSE_LEFT_BUTTON_UP) this.currentButtons &= ~0x01;
		if (buttonFlags & MouseButtonFlags.MOUSE_RIGHT_BUTTON_DOWN) this.currentButtons |= 0x02;
		if (buttonFlags & MouseButtonFlags.MOUSE_RIGHT_BUTTON_UP) this.currentButtons &= ~0x02;
		if (buttonFlags & MouseButtonFlags.MOUSE_MIDDLE_BUTTON_DOWN) this.currentButtons |= 0x04;
		if (buttonFlags & MouseButtonFlags.MOUSE_MIDDLE_BUTTON_UP) this.currentButtons &= ~0x04;
		if (buttonFlags & MouseButtonFlags.MOUSE_BUTTON_4_DOWN) this.currentButtons |= 0x08;
		if (buttonFlags & MouseButtonFlags.MOUSE_BUTTON_4_UP) this.currentButtons &= ~0x08;
		if (buttonFlags & MouseButtonFlags.MOUSE_BUTTON_5_DOWN) this.currentButtons |= 0x10;
		if (buttonFlags & MouseButtonFlags.MOUSE_BUTTON_5_UP) this.currentButtons &= ~0x10;
	}

	override dispatchIrp(irp: DriverIrp): DriverIrpResult {
		if (irp.majorFunction === 'IRP_MJ_READ') {
			const maxPackets = Math.max(1, Math.floor((irp.outputLength ?? 24 * 32) / 24));
			const packets = this.readPackets(maxPackets);
			return {
				status: NtStatus.STATUS_SUCCESS,
				information: packets.length * 24,
				output: packets,
			};
		}
		if (irp.majorFunction === 'IRP_MJ_DEVICE_CONTROL') {
			if (irp.ioctl === InputIoctl.IOCTL_MOUSE_QUERY_ATTRIBUTES) {
				return {
					status: NtStatus.STATUS_SUCCESS,
					information: 12,
					output: { ...this.attributes },
				};
			}
			return { status: NtStatus.STATUS_NOT_IMPLEMENTED, information: 0 };
		}
		return super.dispatchIrp(irp);
	}
}

export class I8042PrtDriver extends BaseWindowsDriver {
	private readonly kbdClass: KbdClassDriver;
	private readonly mouClass: MouClassDriver;
	statusRegister = 0x14;
	commandByte = 0x47;
	private pendingE0 = false;
	private prevPs2Buttons = 0;

	constructor(
		descriptor: WindowsDriverDescriptor,
		kbdClass: KbdClassDriver,
		mouClass: MouClassDriver,
	) {
		super(descriptor);
		this.kbdClass = kbdClass;
		this.mouClass = mouClass;
	}

	// Process a raw PS/2 Set 1 byte from port 0x60.
	handleKeyboardPortByte(byte: number): KeyboardInputData | null {
		const b = byte & 0xff;
		if (b === 0xe0) {
			this.pendingE0 = true;
			return null;
		}
		const isBreak = (b & 0x80) !== 0;
		const makeCode = b & 0x7f;
		let flags = isBreak ? KeyFlags.KEY_BREAK : KeyFlags.KEY_MAKE;
		if (this.pendingE0) {
			flags |= KeyFlags.KEY_E0;
			this.pendingE0 = false;
		}
		const packet: KeyboardInputData = {
			unitId: 0,
			makeCode,
			flags,
			reserved: 0,
			extraInformation: 0,
		};
		this.kbdClass.serviceCallback(packet);
		return packet;
	}

	// Process a 3-byte PS/2 auxiliary mouse packet (relative fallback).
	handleAuxMousePacket(b0: number, dxByte: number, dyByte: number): MouseInputData {
		const dx = dxByte & 0x80 ? dxByte - 0x100 : dxByte;
		const dy = -(dyByte & 0x80 ? dyByte - 0x100 : dyByte);
		const buttons = b0 & 0x07;
		let buttonFlags = 0;
		if ((buttons & 1) && !(this.prevPs2Buttons & 1)) buttonFlags |= MouseButtonFlags.MOUSE_LEFT_BUTTON_DOWN;
		if (!(buttons & 1) && (this.prevPs2Buttons & 1)) buttonFlags |= MouseButtonFlags.MOUSE_LEFT_BUTTON_UP;
		if ((buttons & 2) && !(this.prevPs2Buttons & 2)) buttonFlags |= MouseButtonFlags.MOUSE_RIGHT_BUTTON_DOWN;
		if (!(buttons & 2) && (this.prevPs2Buttons & 2)) buttonFlags |= MouseButtonFlags.MOUSE_RIGHT_BUTTON_UP;
		if ((buttons & 4) && !(this.prevPs2Buttons & 4)) buttonFlags |= MouseButtonFlags.MOUSE_MIDDLE_BUTTON_DOWN;
		if (!(buttons & 4) && (this.prevPs2Buttons & 4)) buttonFlags |= MouseButtonFlags.MOUSE_MIDDLE_BUTTON_UP;
		this.prevPs2Buttons = buttons;

		const packet: MouseInputData = {
			unitId: 0,
			flags: MouseFlags.MOUSE_MOVE_RELATIVE,
			buttonFlags,
			buttonData: 0,
			rawButtons: buttons,
			lastX: dx,
			lastY: dy,
			extraInformation: 0,
		};
		this.mouClass.serviceCallback(packet);
		return packet;
	}

	override dispatchIrp(irp: DriverIrp): DriverIrpResult {
		if (irp.majorFunction === 'IRP_MJ_DEVICE_CONTROL') {
			if (
				irp.ioctl === InputIoctl.IOCTL_KEYBOARD_QUERY_ATTRIBUTES ||
				irp.ioctl === InputIoctl.IOCTL_KEYBOARD_QUERY_INDICATORS ||
				irp.ioctl === InputIoctl.IOCTL_KEYBOARD_SET_INDICATORS
			) {
				return this.kbdClass.dispatchIrp(irp);
			}
			if (irp.ioctl === InputIoctl.IOCTL_MOUSE_QUERY_ATTRIBUTES) {
				return this.mouClass.dispatchIrp(irp);
			}
		}
		return super.dispatchIrp(irp);
	}
}

export class HidParseDriver extends BaseWindowsDriver {
	parseReportDescriptor(descriptor: Uint8Array): HidpPreparsedData {
		return parseHidReportDescriptor(descriptor);
	}

	getCaps(preparsed: HidpPreparsedData): HidpCaps {
		return { ...preparsed.caps };
	}

	getUsageValue(
		preparsed: HidpPreparsedData,
		reportType: HidpReportType,
		usagePage: number,
		usage: number,
		report: Uint8Array,
	): number | null {
		return hidpGetUsageValue(preparsed, reportType, usagePage, usage, report);
	}

	getUsages(
		preparsed: HidpPreparsedData,
		reportType: HidpReportType,
		usagePage: number,
		report: Uint8Array,
	): number[] {
		return hidpGetUsages(preparsed, reportType, usagePage, report);
	}
}

export interface HidCollectionRecord {
	id: string;
	vendorId: number;
	productId: number;
	versionNumber: number;
	manufacturer: string;
	product: string;
	serialNumber: string;
	reportDescriptor: Uint8Array;
	preparsed: HidpPreparsedData;
	inputQueue: RingBuffer<Uint8Array>;
	featureReports: Map<number, Uint8Array>;
	listeners: Array<(report: Uint8Array, preparsed: HidpPreparsedData) => void>;
}

export class HidClassDriver extends BaseWindowsDriver {
	private readonly hidParse: HidParseDriver;
	readonly collections = new Map<string, HidCollectionRecord>();
	private defaultCollectionId: string | null = null;

	constructor(descriptor: WindowsDriverDescriptor, hidParse: HidParseDriver) {
		super(descriptor);
		this.hidParse = hidParse;
	}

	registerCollection(config: {
		id: string;
		vendorId: number;
		productId: number;
		versionNumber?: number;
		manufacturer: string;
		product: string;
		serialNumber: string;
		reportDescriptor: Uint8Array;
	}): HidCollectionRecord {
		const preparsed = this.hidParse.parseReportDescriptor(config.reportDescriptor);
		const record: HidCollectionRecord = {
			id: config.id,
			vendorId: config.vendorId,
			productId: config.productId,
			versionNumber: config.versionNumber ?? 0x0100,
			manufacturer: config.manufacturer,
			product: config.product,
			serialNumber: config.serialNumber,
			reportDescriptor: new Uint8Array(config.reportDescriptor),
			preparsed,
			inputQueue: new RingBuffer<Uint8Array>(128),
			featureReports: new Map<number, Uint8Array>(),
			listeners: [],
		};
		this.collections.set(config.id, record);
		if (this.defaultCollectionId === null) {
			this.defaultCollectionId = config.id;
		}
		return record;
	}

	subscribe(
		collectionId: string,
		listener: (report: Uint8Array, preparsed: HidpPreparsedData) => void,
	): boolean {
		const rec = this.collections.get(collectionId);
		if (!rec) return false;
		rec.listeners.push(listener);
		return true;
	}

	submitInputReport(collectionId: string, report: Uint8Array): boolean {
		const rec = this.collections.get(collectionId);
		if (!rec) return false;
		const copy = new Uint8Array(report);
		rec.inputQueue.pushOverwrite(copy);
		for (const listener of rec.listeners) {
			listener(copy, rec.preparsed);
		}
		return true;
	}

	private resolveCollection(deviceName?: string): HidCollectionRecord | undefined {
		if (deviceName && this.collections.has(deviceName)) {
			return this.collections.get(deviceName);
		}
		if (this.defaultCollectionId) {
			return this.collections.get(this.defaultCollectionId);
		}
		return undefined;
	}

	override dispatchIrp(irp: DriverIrp): DriverIrpResult {
		const rec = this.resolveCollection(irp.deviceName);
		if (irp.majorFunction === 'IRP_MJ_READ') {
			if (!rec) return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND, information: 0 };
			const report = rec.inputQueue.pop();
			if (!report) return { status: NtStatus.STATUS_END_OF_FILE, information: 0 };
			return { status: NtStatus.STATUS_SUCCESS, information: report.length, output: report };
		}
		if (
			irp.majorFunction === 'IRP_MJ_DEVICE_CONTROL' ||
			irp.majorFunction === 'IRP_MJ_INTERNAL_DEVICE_CONTROL'
		) {
			if (!rec) return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND, information: 0 };
			switch (irp.ioctl) {
				case InputIoctl.IOCTL_HID_GET_COLLECTION_DESCRIPTOR:
					return {
						status: NtStatus.STATUS_SUCCESS,
						information: rec.reportDescriptor.length,
						output: rec.preparsed,
					};
				case InputIoctl.IOCTL_HID_GET_COLLECTION_INFORMATION:
					return {
						status: NtStatus.STATUS_SUCCESS,
						information: 12,
						output: {
							descriptorSize: rec.reportDescriptor.length,
							polled: false,
							vendorId: rec.vendorId,
							productId: rec.productId,
							versionNumber: rec.versionNumber,
						},
					};
				case InputIoctl.IOCTL_HID_GET_REPORT_DESCRIPTOR:
					return {
						status: NtStatus.STATUS_SUCCESS,
						information: rec.reportDescriptor.length,
						output: new Uint8Array(rec.reportDescriptor),
					};
				case InputIoctl.IOCTL_HID_GET_DEVICE_ATTRIBUTES:
					return {
						status: NtStatus.STATUS_SUCCESS,
						information: 16,
						output: {
							size: 16,
							vendorId: rec.vendorId,
							productId: rec.productId,
							versionNumber: rec.versionNumber,
						},
					};
				case InputIoctl.IOCTL_HID_GET_MANUFACTURER_STRING:
					return {
						status: NtStatus.STATUS_SUCCESS,
						information: rec.manufacturer.length * 2,
						output: rec.manufacturer,
					};
				case InputIoctl.IOCTL_HID_GET_PRODUCT_STRING:
					return {
						status: NtStatus.STATUS_SUCCESS,
						information: rec.product.length * 2,
						output: rec.product,
					};
				case InputIoctl.IOCTL_HID_GET_SERIALNUMBER_STRING:
					return {
						status: NtStatus.STATUS_SUCCESS,
						information: rec.serialNumber.length * 2,
						output: rec.serialNumber,
					};
				case InputIoctl.IOCTL_HID_SET_FEATURE: {
					const buf = irp.inputBuffer;
					if (!(buf instanceof Uint8Array) || buf.length === 0) {
						return { status: NtStatus.STATUS_INVALID_PARAMETER, information: 0 };
					}
					rec.featureReports.set(buf[0], new Uint8Array(buf));
					return { status: NtStatus.STATUS_SUCCESS, information: buf.length };
				}
				case InputIoctl.IOCTL_HID_GET_FEATURE: {
					const reportId = typeof irp.inputBuffer === 'number' ? irp.inputBuffer : 0;
					const data = rec.featureReports.get(reportId);
					if (!data) return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND, information: 0 };
					return { status: NtStatus.STATUS_SUCCESS, information: data.length, output: new Uint8Array(data) };
				}
				default:
					return { status: NtStatus.STATUS_NOT_IMPLEMENTED, information: 0 };
			}
		}
		return super.dispatchIrp(irp);
	}
}

export class KbdHidDriver extends BaseWindowsDriver {
	private readonly kbdClass: KbdClassDriver;
	private pressedUsages = new Set<number>();

	constructor(descriptor: WindowsDriverDescriptor, kbdClass: KbdClassDriver) {
		super(descriptor);
		this.kbdClass = kbdClass;
	}

	processHidKeyboardReport(report: Uint8Array, preparsed: HidpPreparsedData): KeyboardInputData[] {
		const active = new Set<number>(hidpGetUsages(preparsed, 'input', 0x07, report));
		const emitted: KeyboardInputData[] = [];

		// Release keys that are no longer pressed
		for (const prev of this.pressedUsages) {
			if (!active.has(prev)) {
				const mapped = HID_USAGE_TO_PS2_SET1[prev];
				if (mapped) {
					const pkt: KeyboardInputData = {
						unitId: 1,
						makeCode: mapped.makeCode,
						flags: KeyFlags.KEY_BREAK | (mapped.e0 ? KeyFlags.KEY_E0 : 0),
						reserved: 0,
						extraInformation: prev,
					};
					this.kbdClass.serviceCallback(pkt);
					emitted.push(pkt);
				}
			}
		}
		// Press newly active keys
		for (const cur of active) {
			if (!this.pressedUsages.has(cur)) {
				const mapped = HID_USAGE_TO_PS2_SET1[cur];
				if (mapped) {
					const pkt: KeyboardInputData = {
						unitId: 1,
						makeCode: mapped.makeCode,
						flags: KeyFlags.KEY_MAKE | (mapped.e0 ? KeyFlags.KEY_E0 : 0),
						reserved: 0,
						extraInformation: cur,
					};
					this.kbdClass.serviceCallback(pkt);
					emitted.push(pkt);
				}
			}
		}
		this.pressedUsages = active;
		return emitted;
	}
}

export class MouHidDriver extends BaseWindowsDriver {
	private readonly mouClass: MouClassDriver;
	private prevButtons = 0;

	constructor(descriptor: WindowsDriverDescriptor, mouClass: MouClassDriver) {
		super(descriptor);
		this.mouClass = mouClass;
	}

	processHidPointerReport(report: Uint8Array, preparsed: HidpPreparsedData): MouseInputData {
		const x = hidpGetUsageValue(preparsed, 'input', 0x01, 0x30, report) ?? 0;
		const y = hidpGetUsageValue(preparsed, 'input', 0x01, 0x31, report) ?? 0;
		const wheel = hidpGetUsageValue(preparsed, 'input', 0x01, 0x38, report) ?? 0;
		const buttons = hidpGetUsages(preparsed, 'input', 0x09, report);
		let btnMask = 0;
		for (const b of buttons) {
			if (b >= 1 && b <= 5) btnMask |= 1 << (b - 1);
		}

		let buttonFlags = 0;
		const pairs: Array<[number, number, number]> = [
			[0x01, MouseButtonFlags.MOUSE_LEFT_BUTTON_DOWN, MouseButtonFlags.MOUSE_LEFT_BUTTON_UP],
			[0x02, MouseButtonFlags.MOUSE_RIGHT_BUTTON_DOWN, MouseButtonFlags.MOUSE_RIGHT_BUTTON_UP],
			[0x04, MouseButtonFlags.MOUSE_MIDDLE_BUTTON_DOWN, MouseButtonFlags.MOUSE_MIDDLE_BUTTON_UP],
			[0x08, MouseButtonFlags.MOUSE_BUTTON_4_DOWN, MouseButtonFlags.MOUSE_BUTTON_4_UP],
			[0x10, MouseButtonFlags.MOUSE_BUTTON_5_DOWN, MouseButtonFlags.MOUSE_BUTTON_5_UP],
		];
		for (const [bit, downFlag, upFlag] of pairs) {
			if ((btnMask & bit) && !(this.prevButtons & bit)) buttonFlags |= downFlag;
			if (!(btnMask & bit) && (this.prevButtons & bit)) buttonFlags |= upFlag;
		}
		let buttonData = 0;
		if (wheel !== 0) {
			buttonFlags |= MouseButtonFlags.MOUSE_WHEEL;
			buttonData = (wheel * 120) & 0xffff;
		}
		this.prevButtons = btnMask;

		const xCap = preparsed.inputValueCaps.find((c) => c.usagePage === 0x01 && c.usageMin === 0x30);
		const isAbsolute = xCap ? xCap.isAbsolute : true;
		let finalX = x;
		let finalY = y;
		if (isAbsolute && xCap && xCap.logicalMax > 0 && xCap.logicalMax !== ABSOLUTE_COORD_MAX) {
			finalX = Math.round(((x - xCap.logicalMin) / (xCap.logicalMax - xCap.logicalMin)) * ABSOLUTE_COORD_MAX);
			const yCap = preparsed.inputValueCaps.find((c) => c.usagePage === 0x01 && c.usageMin === 0x31);
			if (yCap && yCap.logicalMax > yCap.logicalMin) {
				finalY = Math.round(((y - yCap.logicalMin) / (yCap.logicalMax - yCap.logicalMin)) * ABSOLUTE_COORD_MAX);
			}
		}

		const packet: MouseInputData = {
			unitId: 1,
			flags: isAbsolute
				? MouseFlags.MOUSE_MOVE_ABSOLUTE | MouseFlags.MOUSE_VIRTUAL_DESKTOP
				: MouseFlags.MOUSE_MOVE_RELATIVE,
			buttonFlags,
			buttonData,
			rawButtons: btnMask,
			lastX: isAbsolute ? clampAbsoluteCoordinate(finalX) : finalX,
			lastY: isAbsolute ? clampAbsoluteCoordinate(finalY) : finalY,
			extraInformation: 0,
		};
		this.mouClass.serviceCallback(packet);
		return packet;
	}
}

export class HidUsbDriver extends BaseWindowsDriver {
	private readonly hidClass: HidClassDriver;
	private readonly bindings = new Map<string, { controller: UsbHostControllerDriver; deviceAddress: number; endpoint: number }>();

	constructor(descriptor: WindowsDriverDescriptor, hidClass: HidClassDriver) {
		super(descriptor);
		this.hidClass = hidClass;
	}

	attachUsbHidDevice(
		collectionId: string,
		controller: UsbHostControllerDriver,
		deviceAddress: number,
		interruptInEndpoint = 0x81,
	): HidCollectionRecord | null {
		const devDescUrb = controller.submitUrb({
			function: UrbFunction.URB_FUNCTION_GET_DESCRIPTOR_FROM_DEVICE,
			deviceAddress,
			descriptorType: UsbDescriptorType.DEVICE,
			descriptorIndex: 0,
		});
		const reportDescUrb = controller.submitUrb({
			function: UrbFunction.URB_FUNCTION_GET_DESCRIPTOR_FROM_INTERFACE,
			deviceAddress,
			descriptorType: UsbDescriptorType.HID_REPORT,
			descriptorIndex: 0,
		});
		if (
			devDescUrb.status !== UsbStatus.USBD_STATUS_SUCCESS ||
			reportDescUrb.status !== UsbStatus.USBD_STATUS_SUCCESS ||
			!(reportDescUrb.transferBuffer instanceof Uint8Array)
		) {
			return null;
		}
		const devDesc = devDescUrb.descriptor as UsbDeviceDescriptor;
		const rec = this.hidClass.registerCollection({
			id: collectionId,
			vendorId: devDesc.idVendor,
			productId: devDesc.idProduct,
			versionNumber: devDesc.bcdDevice,
			manufacturer: devDesc.manufacturerName,
			product: devDesc.productName,
			serialNumber: devDesc.serialNumber,
			reportDescriptor: reportDescUrb.transferBuffer,
		});
		this.bindings.set(collectionId, {
			controller,
			deviceAddress,
			endpoint: interruptInEndpoint,
		});
		return rec;
	}

	// Poll one interrupt IN report over USB and deliver it to hidclass.sys.
	pollInterruptIn(collectionId: string): Uint8Array | null {
		const binding = this.bindings.get(collectionId);
		if (!binding) return null;
		const urb = binding.controller.submitUrb({
			function: UrbFunction.URB_FUNCTION_BULK_OR_INTERRUPT_TRANSFER,
			deviceAddress: binding.deviceAddress,
			endpointAddress: binding.endpoint,
			direction: 'in',
			transferBufferLength: 64,
		});
		if (
			urb.status !== UsbStatus.USBD_STATUS_SUCCESS ||
			!(urb.transferBuffer instanceof Uint8Array) ||
			urb.transferBuffer.length === 0
		) {
			return null;
		}
		this.hidClass.submitInputReport(collectionId, urb.transferBuffer);
		return urb.transferBuffer;
	}
}

export class VmMouseDriver extends BaseWindowsDriver {
	private readonly mouClass: MouClassDriver;
	protocolVersion = 0x3442554a;
	absoluteEnabled = true;

	constructor(descriptor: WindowsDriverDescriptor, mouClass: MouClassDriver) {
		super(descriptor);
		this.mouClass = mouClass;
	}

	injectBackdoorAbsolute(
		absX: number,
		absY: number,
		buttonFlags = 0,
		wheelDelta = 0,
	): MouseInputData {
		const flags = buttonFlags | (wheelDelta !== 0 ? MouseButtonFlags.MOUSE_WHEEL : 0);
		return this.mouClass.injectAbsoluteMove(absX, absY, flags, wheelDelta & 0xffff, 2);
	}
}

export class VBoxMouseDriver extends BaseWindowsDriver {
	private readonly mouClass: MouClassDriver;
	hostIntegrationEnabled = true;

	constructor(descriptor: WindowsDriverDescriptor, mouClass: MouClassDriver) {
		super(descriptor);
		this.mouClass = mouClass;
	}

	setHostAbsolutePointer(
		absX: number,
		absY: number,
		buttonFlags = 0,
	): MouseInputData {
		return this.mouClass.injectAbsoluteMove(absX, absY, buttonFlags, 0, 3);
	}
}

export class VMouseVxdDriver extends BaseWindowsDriver {
	private readonly mouClass: MouClassDriver;
	readonly vxdVersion = 0x0400;

	constructor(descriptor: WindowsDriverDescriptor, mouClass: MouClassDriver) {
		super(descriptor);
		this.mouClass = mouClass;
	}

	setCursorPosAbsolute(absX: number, absY: number, buttonFlags = 0): MouseInputData {
		return this.mouClass.injectAbsoluteMove(absX, absY, buttonFlags, 0, 4);
	}
}

export class VkdVxdDriver extends BaseWindowsDriver {
	private readonly kbdClass: KbdClassDriver;
	readonly vxdVersion = 0x0400;

	constructor(descriptor: WindowsDriverDescriptor, kbdClass: KbdClassDriver) {
		super(descriptor);
		this.kbdClass = kbdClass;
	}

	forceKey(makeCode: number, isBreak = false): KeyboardInputData {
		const packet: KeyboardInputData = {
			unitId: 2,
			makeCode: makeCode & 0x7f,
			flags: isBreak ? KeyFlags.KEY_BREAK : KeyFlags.KEY_MAKE,
			reserved: 0,
			extraInformation: 0,
		};
		this.kbdClass.serviceCallback(packet);
		return packet;
	}
}

export class KeyboardWin16Driver extends BaseWindowsDriver {
	private readonly kbdClass: KbdClassDriver;
	enabled = false;

	constructor(descriptor: WindowsDriverDescriptor, kbdClass: KbdClassDriver) {
		super(descriptor);
		this.kbdClass = kbdClass;
	}

	inquire(): { kbType: number; kbSubType: number; numFuncKeys: number } {
		return { kbType: 4, kbSubType: 0, numFuncKeys: 12 };
	}

	enable(): void {
		this.enabled = true;
	}

	disable(): void {
		this.enabled = false;
	}

	pushKeyEvent(makeCode: number, isBreak = false): KeyboardInputData {
		const packet: KeyboardInputData = {
			unitId: 3,
			makeCode: makeCode & 0x7f,
			flags: isBreak ? KeyFlags.KEY_BREAK : KeyFlags.KEY_MAKE,
			reserved: 0,
			extraInformation: 0,
		};
		this.kbdClass.serviceCallback(packet);
		return packet;
	}
}

export class MouseWin16Driver extends BaseWindowsDriver {
	private readonly mouClass: MouClassDriver;
	enabled = false;

	constructor(descriptor: WindowsDriverDescriptor, mouClass: MouClassDriver) {
		super(descriptor);
		this.mouClass = mouClass;
	}

	inquire(): { exists: boolean; relative: boolean; numButtons: number; sampleRate: number } {
		return { exists: true, relative: false, numButtons: 3, sampleRate: 100 };
	}

	enable(): void {
		this.enabled = true;
	}

	disable(): void {
		this.enabled = false;
	}

	pushAbsoluteEvent(absX: number, absY: number, buttonFlags = 0): MouseInputData {
		return this.mouClass.injectAbsoluteMove(absX, absY, buttonFlags, 0, 5);
	}
}

// ---------------------------------------------------------------------------
// Section 2: USB Host Controller, Hub, Port, URB, and Class Drivers (9 Drivers)
// ---------------------------------------------------------------------------

export const UrbFunction = {
	URB_FUNCTION_SELECT_CONFIGURATION: 0x0000,
	URB_FUNCTION_SELECT_INTERFACE: 0x0001,
	URB_FUNCTION_ABORT_PIPE: 0x0002,
	URB_FUNCTION_CONTROL_TRANSFER: 0x0008,
	URB_FUNCTION_BULK_OR_INTERRUPT_TRANSFER: 0x0009,
	URB_FUNCTION_GET_DESCRIPTOR_FROM_DEVICE: 0x000b,
	URB_FUNCTION_GET_DESCRIPTOR_FROM_INTERFACE: 0x0028,
} as const;

export const UsbDescriptorType = {
	DEVICE: 0x01,
	CONFIGURATION: 0x02,
	STRING: 0x03,
	INTERFACE: 0x04,
	ENDPOINT: 0x05,
	HID: 0x21,
	HID_REPORT: 0x22,
} as const;

export const UsbStatus = {
	USBD_STATUS_SUCCESS: 0x00000000,
	USBD_STATUS_STALL_PID: 0xc0000004,
	USBD_STATUS_INVALID_PARAMETER: 0x80000300,
	USBD_STATUS_DEVICE_GONE: 0xc0007000,
	USBD_STATUS_NOT_SUPPORTED: 0xc0000e00,
} as const;

export type UsbSpeed = 'low' | 'full' | 'high' | 'super';

export interface UsbEndpointDescriptor {
	bEndpointAddress: number;
	bmAttributes: number;
	wMaxPacketSize: number;
	bInterval: number;
}

export interface UsbInterfaceDescriptor {
	bInterfaceNumber: number;
	bAlternateSetting: number;
	bInterfaceClass: number;
	bInterfaceSubClass: number;
	bInterfaceProtocol: number;
	endpoints: UsbEndpointDescriptor[];
}

export interface UsbDeviceDescriptor {
	bcdUSB: number;
	bDeviceClass: number;
	bDeviceSubClass: number;
	bDeviceProtocol: number;
	bMaxPacketSize0: number;
	idVendor: number;
	idProduct: number;
	bcdDevice: number;
	manufacturerName: string;
	productName: string;
	serialNumber: string;
	bNumConfigurations: number;
}

export interface UsbSetupPacket {
	bmRequestType: number;
	bRequest: number;
	wValue: number;
	wIndex: number;
	wLength: number;
}

export interface UsbUrbRequest {
	function: number;
	deviceAddress: number;
	endpointAddress?: number;
	direction?: 'in' | 'out';
	setupPacket?: UsbSetupPacket;
	descriptorType?: number;
	descriptorIndex?: number;
	configurationValue?: number;
	transferBuffer?: Uint8Array;
	transferBufferLength?: number;
}

export interface UsbUrbResult {
	status: number;
	transferBufferLength: number;
	transferBuffer?: Uint8Array;
	descriptor?: unknown;
}

export interface UsbVirtualDevice {
	readonly deviceDescriptor: UsbDeviceDescriptor;
	readonly interfaces: UsbInterfaceDescriptor[];
	readonly speed: UsbSpeed;
	configurationValue: number;
	getHidReportDescriptor?(interfaceNumber: number): Uint8Array | null;
	handleControlTransfer(setup: UsbSetupPacket, data?: Uint8Array): UsbUrbResult;
	handleBulkOrInterruptTransfer(
		endpointAddress: number,
		direction: 'in' | 'out',
		data?: Uint8Array,
		maxLength?: number,
	): UsbUrbResult;
}

// Virtual USB HID Absolute Tablet (0..65535 X/Y + 5 buttons + wheel).
export class VirtualUsbHidTablet implements UsbVirtualDevice {
	readonly speed: UsbSpeed = 'full';
	configurationValue = 1;
	readonly deviceDescriptor: UsbDeviceDescriptor = {
		bcdUSB: 0x0200,
		bDeviceClass: 0x00,
		bDeviceSubClass: 0x00,
		bDeviceProtocol: 0x00,
		bMaxPacketSize0: 64,
		idVendor: 0x0627,
		idProduct: 0x0001,
		bcdDevice: 0x0100,
		manufacturerName: 'vibeOS',
		productName: 'vibeOS USB HID Absolute Tablet',
		serialNumber: 'VIBE-HID-TAB-0001',
		bNumConfigurations: 1,
	};
	readonly interfaces: UsbInterfaceDescriptor[] = [
		{
			bInterfaceNumber: 0,
			bAlternateSetting: 0,
			bInterfaceClass: 0x03, // HID
			bInterfaceSubClass: 0x00,
			bInterfaceProtocol: 0x02,
			endpoints: [
				{
					bEndpointAddress: 0x81,
					bmAttributes: 0x03, // Interrupt
					wMaxPacketSize: 8,
					bInterval: 1,
				},
			],
		},
	];
	private readonly reportQueue = new RingBuffer<Uint8Array>(128);
	private idleRate = 0;

	enqueueAbsoluteReport(
		absX: number,
		absY: number,
		buttonMask = 0,
		wheelDelta = 0,
	): Uint8Array {
		const cx = clampAbsoluteCoordinate(absX);
		const cy = clampAbsoluteCoordinate(absY);
		const wheel = Math.max(-127, Math.min(127, Math.round(wheelDelta))) & 0xff;
		const report = new Uint8Array([
			buttonMask & 0x1f,
			cx & 0xff,
			(cx >> 8) & 0xff,
			cy & 0xff,
			(cy >> 8) & 0xff,
			wheel,
		]);
		this.reportQueue.pushOverwrite(report);
		return report;
	}

	getHidReportDescriptor(_interfaceNumber: number): Uint8Array {
		return new Uint8Array(USB_HID_TABLET_REPORT_DESCRIPTOR);
	}

	handleControlTransfer(setup: UsbSetupPacket, _data?: Uint8Array): UsbUrbResult {
		// HID SET_IDLE (0x0A) or GET_IDLE (0x02)
		if (setup.bRequest === 0x0a) {
			this.idleRate = (setup.wValue >> 8) & 0xff;
			return { status: UsbStatus.USBD_STATUS_SUCCESS, transferBufferLength: 0 };
		}
		if (setup.bRequest === 0x02) {
			const buf = new Uint8Array([this.idleRate]);
			return { status: UsbStatus.USBD_STATUS_SUCCESS, transferBufferLength: 1, transferBuffer: buf };
		}
		return { status: UsbStatus.USBD_STATUS_SUCCESS, transferBufferLength: 0 };
	}

	handleBulkOrInterruptTransfer(
		endpointAddress: number,
		direction: 'in' | 'out',
		_data?: Uint8Array,
	): UsbUrbResult {
		if (endpointAddress === 0x81 && direction === 'in') {
			const report = this.reportQueue.pop();
			if (!report) {
				return { status: UsbStatus.USBD_STATUS_SUCCESS, transferBufferLength: 0, transferBuffer: new Uint8Array(0) };
			}
			return {
				status: UsbStatus.USBD_STATUS_SUCCESS,
				transferBufferLength: report.length,
				transferBuffer: report,
			};
		}
		return { status: UsbStatus.USBD_STATUS_STALL_PID, transferBufferLength: 0 };
	}
}

// Virtual USB HID Boot Keyboard.
export class VirtualUsbHidKeyboard implements UsbVirtualDevice {
	readonly speed: UsbSpeed = 'full';
	configurationValue = 1;
	readonly deviceDescriptor: UsbDeviceDescriptor = {
		bcdUSB: 0x0200,
		bDeviceClass: 0x00,
		bDeviceSubClass: 0x00,
		bDeviceProtocol: 0x00,
		bMaxPacketSize0: 64,
		idVendor: 0x0627,
		idProduct: 0x0002,
		bcdDevice: 0x0100,
		manufacturerName: 'vibeOS',
		productName: 'vibeOS USB HID Keyboard',
		serialNumber: 'VIBE-HID-KBD-0001',
		bNumConfigurations: 1,
	};
	readonly interfaces: UsbInterfaceDescriptor[] = [
		{
			bInterfaceNumber: 0,
			bAlternateSetting: 0,
			bInterfaceClass: 0x03,
			bInterfaceSubClass: 0x01,
			bInterfaceProtocol: 0x01,
			endpoints: [
				{ bEndpointAddress: 0x81, bmAttributes: 0x03, wMaxPacketSize: 8, bInterval: 1 },
			],
		},
	];
	private readonly reportQueue = new RingBuffer<Uint8Array>(128);

	enqueueKeyReport(modifiers: number, keycodes: number[]): Uint8Array {
		const report = new Uint8Array(8);
		report[0] = modifiers & 0xff;
		for (let i = 0; i < Math.min(6, keycodes.length); i++) {
			report[2 + i] = keycodes[i] & 0xff;
		}
		this.reportQueue.pushOverwrite(report);
		return report;
	}

	getHidReportDescriptor(_interfaceNumber: number): Uint8Array {
		return new Uint8Array(USB_HID_KEYBOARD_REPORT_DESCRIPTOR);
	}

	handleControlTransfer(_setup: UsbSetupPacket): UsbUrbResult {
		return { status: UsbStatus.USBD_STATUS_SUCCESS, transferBufferLength: 0 };
	}

	handleBulkOrInterruptTransfer(
		endpointAddress: number,
		direction: 'in' | 'out',
	): UsbUrbResult {
		if (endpointAddress === 0x81 && direction === 'in') {
			const report = this.reportQueue.pop();
			if (!report) {
				return { status: UsbStatus.USBD_STATUS_SUCCESS, transferBufferLength: 0, transferBuffer: new Uint8Array(0) };
			}
			return { status: UsbStatus.USBD_STATUS_SUCCESS, transferBufferLength: report.length, transferBuffer: report };
		}
		return { status: UsbStatus.USBD_STATUS_STALL_PID, transferBufferLength: 0 };
	}
}

// Virtual USB Mass Storage Bulk-Only Transport (BOT) device with in-memory 512-byte sectors.
export class VirtualUsbMassStorage implements UsbVirtualDevice {
	readonly speed: UsbSpeed = 'super';
	configurationValue = 1;
	readonly sectorSize = 512;
	readonly sectorCount: number;
	readonly storage: Uint8Array;
	readonly deviceDescriptor: UsbDeviceDescriptor = {
		bcdUSB: 0x0300,
		bDeviceClass: 0x00,
		bDeviceSubClass: 0x00,
		bDeviceProtocol: 0x00,
		bMaxPacketSize0: 9,
		idVendor: 0x0951,
		idProduct: 0x1666,
		bcdDevice: 0x0100,
		manufacturerName: 'vibeOS',
		productName: 'vibeOS Virtual USB Flash Drive',
		serialNumber: 'VIBE-USB-MSC-0001',
		bNumConfigurations: 1,
	};
	readonly interfaces: UsbInterfaceDescriptor[] = [
		{
			bInterfaceNumber: 0,
			bAlternateSetting: 0,
			bInterfaceClass: 0x08, // Mass Storage
			bInterfaceSubClass: 0x06, // SCSI transparent
			bInterfaceProtocol: 0x50, // Bulk-Only Transport
			endpoints: [
				{ bEndpointAddress: 0x81, bmAttributes: 0x02, wMaxPacketSize: 1024, bInterval: 0 },
				{ bEndpointAddress: 0x02, bmAttributes: 0x02, wMaxPacketSize: 1024, bInterval: 0 },
			],
		},
	];

	private pendingInData: Uint8Array | null = null;
	private pendingCsw: Uint8Array | null = null;
	private pendingWriteLba = 0;
	private pendingWriteBytes = 0;
	private pendingWriteTag = 0;

	constructor(sectorCount = 256) {
		this.sectorCount = Math.max(16, sectorCount);
		this.storage = new Uint8Array(this.sectorCount * this.sectorSize);
	}

	private makeCsw(tag: number, residue: number, status: number): Uint8Array {
		const csw = new Uint8Array(13);
		const view = new DataView(csw.buffer);
		view.setUint32(0, 0x53425355, true); // 'USBS'
		view.setUint32(4, tag >>> 0, true);
		view.setUint32(8, residue >>> 0, true);
		csw[12] = status & 0xff;
		return csw;
	}

	handleControlTransfer(setup: UsbSetupPacket): UsbUrbResult {
		// GET_MAX_LUN (0xFE)
		if (setup.bRequest === 0xfe) {
			return {
				status: UsbStatus.USBD_STATUS_SUCCESS,
				transferBufferLength: 1,
				transferBuffer: new Uint8Array([0]),
			};
		}
		return { status: UsbStatus.USBD_STATUS_SUCCESS, transferBufferLength: 0 };
	}

	handleBulkOrInterruptTransfer(
		endpointAddress: number,
		direction: 'in' | 'out',
		data?: Uint8Array,
	): UsbUrbResult {
		if (endpointAddress === 0x02 && direction === 'out') {
			if (!data) return { status: UsbStatus.USBD_STATUS_INVALID_PARAMETER, transferBufferLength: 0 };
			if (this.pendingWriteBytes > 0) {
				const offset = this.pendingWriteLba * this.sectorSize;
				const len = Math.min(data.length, this.pendingWriteBytes, this.storage.length - offset);
				this.storage.set(data.subarray(0, len), offset);
				this.pendingWriteBytes = 0;
				this.pendingCsw = this.makeCsw(this.pendingWriteTag, 0, 0);
				return { status: UsbStatus.USBD_STATUS_SUCCESS, transferBufferLength: len };
			}
			if (data.length < 31) {
				return { status: UsbStatus.USBD_STATUS_STALL_PID, transferBufferLength: 0 };
			}
			const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
			const sig = view.getUint32(0, true);
			if (sig !== 0x43425355) {
				return { status: UsbStatus.USBD_STATUS_STALL_PID, transferBufferLength: 0 };
			}
			const tag = view.getUint32(4, true);
			const opcode = data[15];

			if (opcode === 0x00) {
				// TEST UNIT READY
				this.pendingInData = null;
				this.pendingCsw = this.makeCsw(tag, 0, 0);
			} else if (opcode === 0x12) {
				// INQUIRY (36 bytes)
				const inq = new Uint8Array(36);
				inq[0] = 0x00; // Direct-access block device
				inq[1] = 0x80; // Removable
				inq[2] = 0x06; // SPC-4
				inq[3] = 0x02;
				inq[4] = 31;
				const vendor = 'vibeOS  ';
				const prod = 'USB Flash Drive ';
				const rev = '1.00';
				for (let i = 0; i < 8; i++) inq[8 + i] = vendor.charCodeAt(i);
				for (let i = 0; i < 16; i++) inq[16 + i] = prod.charCodeAt(i);
				for (let i = 0; i < 4; i++) inq[32 + i] = rev.charCodeAt(i);
				this.pendingInData = inq;
				this.pendingCsw = this.makeCsw(tag, 0, 0);
			} else if (opcode === 0x25) {
				// READ CAPACITY (10)
				const cap = new Uint8Array(8);
				const cv = new DataView(cap.buffer);
				cv.setUint32(0, this.sectorCount - 1, false);
				cv.setUint32(4, this.sectorSize, false);
				this.pendingInData = cap;
				this.pendingCsw = this.makeCsw(tag, 0, 0);
			} else if (opcode === 0x28) {
				// READ (10)
				const lba = view.getUint32(17, false);
				const blocks = view.getUint16(22, false);
				const byteOffset = lba * this.sectorSize;
				const byteLen = blocks * this.sectorSize;
				if (byteOffset + byteLen > this.storage.length) {
					this.pendingInData = new Uint8Array(0);
					this.pendingCsw = this.makeCsw(tag, byteLen, 1);
				} else {
					this.pendingInData = new Uint8Array(this.storage.subarray(byteOffset, byteOffset + byteLen));
					this.pendingCsw = this.makeCsw(tag, 0, 0);
				}
			} else if (opcode === 0x2a) {
				// WRITE (10)
				const lba = view.getUint32(17, false);
				const blocks = view.getUint16(22, false);
				this.pendingWriteLba = lba;
				this.pendingWriteBytes = blocks * this.sectorSize;
				this.pendingWriteTag = tag;
				this.pendingInData = null;
				this.pendingCsw = null;
			} else {
				this.pendingInData = null;
				this.pendingCsw = this.makeCsw(tag, 0, 1);
			}
			return { status: UsbStatus.USBD_STATUS_SUCCESS, transferBufferLength: data.length };
		}

		if (endpointAddress === 0x81 && direction === 'in') {
			if (this.pendingInData !== null) {
				const out = this.pendingInData;
				this.pendingInData = null;
				return {
					status: UsbStatus.USBD_STATUS_SUCCESS,
					transferBufferLength: out.length,
					transferBuffer: out,
				};
			}
			if (this.pendingCsw !== null) {
				const csw = this.pendingCsw;
				this.pendingCsw = null;
				return {
					status: UsbStatus.USBD_STATUS_SUCCESS,
					transferBufferLength: csw.length,
					transferBuffer: csw,
				};
			}
			return { status: UsbStatus.USBD_STATUS_SUCCESS, transferBufferLength: 0, transferBuffer: new Uint8Array(0) };
		}

		return { status: UsbStatus.USBD_STATUS_STALL_PID, transferBufferLength: 0 };
	}
}

export interface UsbHubPort {
	portNumber: number;
	powered: boolean;
	connected: boolean;
	enabled: boolean;
	resetCount: number;
	speed: UsbSpeed | null;
	deviceAddress: number;
	device: UsbVirtualDevice | null;
}

export class UsbHostControllerDriver extends BaseWindowsDriver {
	readonly controllerType: 'UHCI' | 'OHCI' | 'EHCI' | 'xHCI';
	readonly maxSpeed: UsbSpeed;
	readonly rootHubPorts: UsbHubPort[];
	private readonly devicesByAddress = new Map<number, UsbVirtualDevice>();
	private nextAddress = 1;
	urbCount = 0;

	constructor(
		descriptor: WindowsDriverDescriptor,
		controllerType: 'UHCI' | 'OHCI' | 'EHCI' | 'xHCI',
		maxSpeed: UsbSpeed,
		portCount: number,
	) {
		super(descriptor);
		this.controllerType = controllerType;
		this.maxSpeed = maxSpeed;
		this.rootHubPorts = [];
		for (let i = 1; i <= portCount; i++) {
			this.rootHubPorts.push({
				portNumber: i,
				powered: true,
				connected: false,
				enabled: false,
				resetCount: 0,
				speed: null,
				deviceAddress: 0,
				device: null,
			});
		}
	}

	attachDeviceToPort(portNumber: number, device: UsbVirtualDevice): number {
		const port = this.rootHubPorts.find((p) => p.portNumber === portNumber);
		if (!port) return 0;
		const address = this.nextAddress++;
		port.connected = true;
		port.enabled = true;
		port.resetCount++;
		port.speed = device.speed;
		port.deviceAddress = address;
		port.device = device;
		this.devicesByAddress.set(address, device);
		return address;
	}

	detachPort(portNumber: number): boolean {
		const port = this.rootHubPorts.find((p) => p.portNumber === portNumber);
		if (!port || !port.connected) return false;
		this.devicesByAddress.delete(port.deviceAddress);
		port.connected = false;
		port.enabled = false;
		port.speed = null;
		port.deviceAddress = 0;
		port.device = null;
		return true;
	}

	resetPort(portNumber: number): boolean {
		const port = this.rootHubPorts.find((p) => p.portNumber === portNumber);
		if (!port || !port.connected) return false;
		port.resetCount++;
		port.enabled = true;
		return true;
	}

	getDeviceByAddress(address: number): UsbVirtualDevice | undefined {
		return this.devicesByAddress.get(address);
	}

	submitUrb(urb: UsbUrbRequest): UsbUrbResult {
		this.urbCount++;
		const device = this.devicesByAddress.get(urb.deviceAddress);
		if (!device) {
			return { status: UsbStatus.USBD_STATUS_DEVICE_GONE, transferBufferLength: 0 };
		}
		switch (urb.function) {
			case UrbFunction.URB_FUNCTION_GET_DESCRIPTOR_FROM_DEVICE: {
				if (urb.descriptorType === UsbDescriptorType.DEVICE) {
					return {
						status: UsbStatus.USBD_STATUS_SUCCESS,
						transferBufferLength: 18,
						descriptor: { ...device.deviceDescriptor },
					};
				}
				if (urb.descriptorType === UsbDescriptorType.CONFIGURATION) {
					return {
						status: UsbStatus.USBD_STATUS_SUCCESS,
						transferBufferLength: 9 + device.interfaces.length * 9,
						descriptor: {
							bConfigurationValue: device.configurationValue,
							interfaces: device.interfaces,
						},
					};
				}
				if (urb.descriptorType === UsbDescriptorType.STRING) {
					const idx = urb.descriptorIndex ?? 0;
					const text =
						idx === 1
							? device.deviceDescriptor.manufacturerName
							: idx === 2
								? device.deviceDescriptor.productName
								: device.deviceDescriptor.serialNumber;
					return {
						status: UsbStatus.USBD_STATUS_SUCCESS,
						transferBufferLength: text.length * 2,
						descriptor: text,
					};
				}
				return { status: UsbStatus.USBD_STATUS_STALL_PID, transferBufferLength: 0 };
			}
			case UrbFunction.URB_FUNCTION_GET_DESCRIPTOR_FROM_INTERFACE: {
				if (urb.descriptorType === UsbDescriptorType.HID_REPORT && device.getHidReportDescriptor) {
					const desc = device.getHidReportDescriptor(urb.descriptorIndex ?? 0);
					if (!desc) return { status: UsbStatus.USBD_STATUS_STALL_PID, transferBufferLength: 0 };
					return {
						status: UsbStatus.USBD_STATUS_SUCCESS,
						transferBufferLength: desc.length,
						transferBuffer: desc,
					};
				}
				return { status: UsbStatus.USBD_STATUS_STALL_PID, transferBufferLength: 0 };
			}
			case UrbFunction.URB_FUNCTION_SELECT_CONFIGURATION: {
				device.configurationValue = urb.configurationValue ?? 1;
				return { status: UsbStatus.USBD_STATUS_SUCCESS, transferBufferLength: 0 };
			}
			case UrbFunction.URB_FUNCTION_CONTROL_TRANSFER: {
				if (!urb.setupPacket) {
					return { status: UsbStatus.USBD_STATUS_INVALID_PARAMETER, transferBufferLength: 0 };
				}
				return device.handleControlTransfer(urb.setupPacket, urb.transferBuffer);
			}
			case UrbFunction.URB_FUNCTION_BULK_OR_INTERRUPT_TRANSFER: {
				const ep = urb.endpointAddress ?? 0x81;
				const dir = urb.direction ?? ((ep & 0x80) !== 0 ? 'in' : 'out');
				return device.handleBulkOrInterruptTransfer(
					ep,
					dir,
					urb.transferBuffer,
					urb.transferBufferLength,
				);
			}
			default:
				return { status: UsbStatus.USBD_STATUS_NOT_SUPPORTED, transferBufferLength: 0 };
		}
	}

	override dispatchIrp(irp: DriverIrp): DriverIrpResult {
		if (
			irp.majorFunction === 'IRP_MJ_INTERNAL_DEVICE_CONTROL' &&
			irp.ioctl === UsbIoctl.IOCTL_INTERNAL_USB_SUBMIT_URB &&
			irp.inputBuffer
		) {
			const result = this.submitUrb(irp.inputBuffer as UsbUrbRequest);
			return {
				status:
					result.status === UsbStatus.USBD_STATUS_SUCCESS
						? NtStatus.STATUS_SUCCESS
						: NtStatus.STATUS_UNSUCCESSFUL,
				information: result.transferBufferLength,
				output: result,
			};
		}
		return super.dispatchIrp(irp);
	}
}

export class UsbPortDriver extends BaseWindowsDriver {
	readonly miniports = new Map<string, UsbHostControllerDriver>();

	registerMiniport(controller: UsbHostControllerDriver): void {
		this.miniports.set(controller.descriptor.name, controller);
	}

	submitUrb(controllerName: string, urb: UsbUrbRequest): UsbUrbResult {
		const hc = this.miniports.get(controllerName);
		if (!hc) return { status: UsbStatus.USBD_STATUS_DEVICE_GONE, transferBufferLength: 0 };
		return hc.submitUrb(urb);
	}
}

export class UsbHubDriver extends BaseWindowsDriver {
	private readonly controllers: UsbHostControllerDriver[];

	constructor(descriptor: WindowsDriverDescriptor, controllers: UsbHostControllerDriver[]) {
		super(descriptor);
		this.controllers = controllers;
	}

	enumeratePorts(): Array<{
		controller: string;
		portNumber: number;
		connected: boolean;
		enabled: boolean;
		speed: UsbSpeed | null;
		deviceAddress: number;
		productName: string | null;
	}> {
		const result: Array<{
			controller: string;
			portNumber: number;
			connected: boolean;
			enabled: boolean;
			speed: UsbSpeed | null;
			deviceAddress: number;
			productName: string | null;
		}> = [];
		for (const hc of this.controllers) {
			for (const p of hc.rootHubPorts) {
				result.push({
					controller: hc.descriptor.name,
					portNumber: p.portNumber,
					connected: p.connected,
					enabled: p.enabled,
					speed: p.speed,
					deviceAddress: p.deviceAddress,
					productName: p.device ? p.device.deviceDescriptor.productName : null,
				});
			}
		}
		return result;
	}

	override dispatchIrp(irp: DriverIrp): DriverIrpResult {
		if (irp.majorFunction === 'IRP_MJ_DEVICE_CONTROL') {
			if (irp.ioctl === UsbIoctl.IOCTL_USB_GET_NODE_INFORMATION) {
				const ports = this.enumeratePorts();
				return {
					status: NtStatus.STATUS_SUCCESS,
					information: ports.length,
					output: { numberOfPorts: ports.length, ports },
				};
			}
			if (irp.ioctl === UsbIoctl.IOCTL_USB_HUB_CYCLE_PORT) {
				const portNumber = typeof irp.inputBuffer === 'number' ? irp.inputBuffer : 1;
				const ok = this.controllers[0]?.resetPort(portNumber) ?? false;
				return {
					status: ok ? NtStatus.STATUS_SUCCESS : NtStatus.STATUS_INVALID_PARAMETER,
					information: 0,
				};
			}
		}
		return super.dispatchIrp(irp);
	}
}

export class UsbStorDriver extends BaseWindowsDriver {
	private controller: UsbHostControllerDriver | null = null;
	private deviceAddress = 0;
	private nextTag = 1;

	bindDevice(controller: UsbHostControllerDriver, deviceAddress: number): void {
		this.controller = controller;
		this.deviceAddress = deviceAddress;
	}

	private buildCbw(
		dataTransferLength: number,
		flags: number,
		cdb: number[],
	): { tag: number; cbw: Uint8Array } {
		const tag = this.nextTag++;
		const cbw = new Uint8Array(31);
		const view = new DataView(cbw.buffer);
		view.setUint32(0, 0x43425355, true); // 'USBC'
		view.setUint32(4, tag >>> 0, true);
		view.setUint32(8, dataTransferLength >>> 0, true);
		cbw[12] = flags & 0xff;
		cbw[13] = 0; // LUN 0
		cbw[14] = cdb.length & 0x1f;
		for (let i = 0; i < cdb.length && i < 16; i++) {
			cbw[15 + i] = cdb[i] & 0xff;
		}
		return { tag, cbw };
	}

	private submitBotCommand(
		cdb: number[],
		direction: 'in' | 'out' | 'none',
		dataLen: number,
		writeData?: Uint8Array,
	): { ok: boolean; data: Uint8Array; cswStatus: number } {
		if (!this.controller || this.deviceAddress === 0) {
			return { ok: false, data: new Uint8Array(0), cswStatus: 0xff };
		}
		const flags = direction === 'in' ? 0x80 : 0x00;
		const { cbw } = this.buildCbw(dataLen, flags, cdb);
		const cmdRes = this.controller.submitUrb({
			function: UrbFunction.URB_FUNCTION_BULK_OR_INTERRUPT_TRANSFER,
			deviceAddress: this.deviceAddress,
			endpointAddress: 0x02,
			direction: 'out',
			transferBuffer: cbw,
			transferBufferLength: cbw.length,
		});
		if (cmdRes.status !== UsbStatus.USBD_STATUS_SUCCESS) {
			return { ok: false, data: new Uint8Array(0), cswStatus: 0xff };
		}

		let outData: Uint8Array = new Uint8Array(0);
		if (direction === 'in' && dataLen > 0) {
			const dataRes = this.controller.submitUrb({
				function: UrbFunction.URB_FUNCTION_BULK_OR_INTERRUPT_TRANSFER,
				deviceAddress: this.deviceAddress,
				endpointAddress: 0x81,
				direction: 'in',
				transferBufferLength: dataLen,
			});
			outData = dataRes.transferBuffer ?? new Uint8Array(0);
		} else if (direction === 'out' && writeData) {
			this.controller.submitUrb({
				function: UrbFunction.URB_FUNCTION_BULK_OR_INTERRUPT_TRANSFER,
				deviceAddress: this.deviceAddress,
				endpointAddress: 0x02,
				direction: 'out',
				transferBuffer: writeData,
				transferBufferLength: writeData.length,
			});
		}

		const cswRes = this.controller.submitUrb({
			function: UrbFunction.URB_FUNCTION_BULK_OR_INTERRUPT_TRANSFER,
			deviceAddress: this.deviceAddress,
			endpointAddress: 0x81,
			direction: 'in',
			transferBufferLength: 13,
		});
		const csw = cswRes.transferBuffer;
		const cswStatus = csw && csw.length >= 13 ? csw[12] : 0xff;
		return { ok: cswStatus === 0, data: outData, cswStatus };
	}

	inquiry(): { vendor: string; product: string; revision: string; removable: boolean } | null {
		const res = this.submitBotCommand([0x12, 0, 0, 0, 36, 0], 'in', 36);
		if (!res.ok || res.data.length < 36) return null;
		const dec = new TextDecoder();
		return {
			vendor: dec.decode(res.data.subarray(8, 16)).trim(),
			product: dec.decode(res.data.subarray(16, 32)).trim(),
			revision: dec.decode(res.data.subarray(32, 36)).trim(),
			removable: (res.data[1] & 0x80) !== 0,
		};
	}

	readCapacity(): { lastLba: number; blockSize: number; totalBytes: number } | null {
		const res = this.submitBotCommand([0x25, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'in', 8);
		if (!res.ok || res.data.length < 8) return null;
		const view = new DataView(res.data.buffer, res.data.byteOffset, 8);
		const lastLba = view.getUint32(0, false);
		const blockSize = view.getUint32(4, false);
		return { lastLba, blockSize, totalBytes: (lastLba + 1) * blockSize };
	}

	readSectors(lba: number, count: number): Uint8Array | null {
		const cdb = [
			0x28,
			0,
			(lba >>> 24) & 0xff,
			(lba >>> 16) & 0xff,
			(lba >>> 8) & 0xff,
			lba & 0xff,
			0,
			(count >>> 8) & 0xff,
			count & 0xff,
			0,
		];
		const res = this.submitBotCommand(cdb, 'in', count * 512);
		return res.ok ? res.data : null;
	}

	writeSectors(lba: number, data: Uint8Array): boolean {
		const count = Math.ceil(data.length / 512);
		const padded = new Uint8Array(count * 512);
		padded.set(data);
		const cdb = [
			0x2a,
			0,
			(lba >>> 24) & 0xff,
			(lba >>> 16) & 0xff,
			(lba >>> 8) & 0xff,
			lba & 0xff,
			0,
			(count >>> 8) & 0xff,
			count & 0xff,
			0,
		];
		const res = this.submitBotCommand(cdb, 'out', padded.length, padded);
		return res.ok;
	}
}

export class UsbCcgpDriver extends BaseWindowsDriver {
	enumerateChildInterfaces(device: UsbVirtualDevice): Array<{
		interfaceNumber: number;
		classCode: number;
		subClass: number;
		protocol: number;
		pdoName: string;
	}> {
		return device.interfaces.map((iface) => ({
			interfaceNumber: iface.bInterfaceNumber,
			classCode: iface.bInterfaceClass,
			subClass: iface.bInterfaceSubClass,
			protocol: iface.bInterfaceProtocol,
			pdoName: `\\Device\\USB\\VID_${device.deviceDescriptor.idVendor.toString(16).padStart(4, '0')}&PID_${device.deviceDescriptor.idProduct.toString(16).padStart(4, '0')}&MI_${iface.bInterfaceNumber.toString(16).padStart(2, '0')}`,
		}));
	}
}

// ---------------------------------------------------------------------------
// Section 3: Audio & Kernel Streaming Drivers (12 Drivers)
// ---------------------------------------------------------------------------

export const KsPropertyAudio = {
	KSPROPERTY_AUDIO_LATENCY: 1,
	KSPROPERTY_AUDIO_COPY_PROTECTION: 2,
	KSPROPERTY_AUDIO_CHANNEL_CONFIG: 3,
	KSPROPERTY_AUDIO_VOLUMELEVEL: 4,
	KSPROPERTY_AUDIO_POSITION: 5,
	KSPROPERTY_AUDIO_SAMPLING_RATE: 8,
	KSPROPERTY_AUDIO_MUTE: 13,
	KSPROPERTY_AUDIO_BASS: 14,
	KSPROPERTY_AUDIO_MID: 15,
	KSPROPERTY_AUDIO_TREBLE: 16,
} as const;

export const KsState = {
	KSSTATE_STOP: 0,
	KSSTATE_ACQUIRE: 1,
	KSSTATE_PAUSE: 2,
	KSSTATE_RUN: 3,
} as const;

export type AudioSampleRate = 44100 | 48000;
export type AudioSampleFormat = 'pcm16' | 'float32';

export interface KsPropertyRequest {
	propertySet: string;
	propertyId: number;
	flags: 'get' | 'set';
	channel?: number;
	value?: unknown;
}

export class PcmAudioRingBuffer {
	sampleRate: AudioSampleRate;
	readonly channels = 2;
	format: AudioSampleFormat;
	readonly capacityFrames: number;
	private readonly buffer: Float32Array;
	private readFrame = 0;
	private writeFrame = 0;
	private bufferedFrames = 0;
	framesWritten = 0;
	framesRead = 0;
	underrunCount = 0;
	overrunCount = 0;

	constructor(
		sampleRate: AudioSampleRate = 48000,
		format: AudioSampleFormat = 'float32',
		capacityFrames = 16384,
	) {
		this.sampleRate = sampleRate;
		this.format = format;
		this.capacityFrames = Math.max(128, capacityFrames | 0);
		this.buffer = new Float32Array(this.capacityFrames * this.channels);
	}

	get availableFrames(): number {
		return this.bufferedFrames;
	}

	get freeFrames(): number {
		return this.capacityFrames - this.bufferedFrames;
	}

	writeFloat32Interleaved(samples: Float32Array): number {
		const frameCount = Math.floor(samples.length / 2);
		let written = 0;
		for (let i = 0; i < frameCount; i++) {
			if (this.bufferedFrames >= this.capacityFrames) {
				this.overrunCount++;
				break;
			}
			const dst = this.writeFrame * 2;
			this.buffer[dst] = Math.max(-1, Math.min(1, samples[i * 2]));
			this.buffer[dst + 1] = Math.max(-1, Math.min(1, samples[i * 2 + 1]));
			this.writeFrame = (this.writeFrame + 1) % this.capacityFrames;
			this.bufferedFrames++;
			this.framesWritten++;
			written++;
		}
		return written;
	}

	writePcm16Interleaved(samples: Int16Array): number {
		const frameCount = Math.floor(samples.length / 2);
		let written = 0;
		for (let i = 0; i < frameCount; i++) {
			if (this.bufferedFrames >= this.capacityFrames) {
				this.overrunCount++;
				break;
			}
			const dst = this.writeFrame * 2;
			this.buffer[dst] = Math.max(-1, Math.min(1, samples[i * 2] / 32768));
			this.buffer[dst + 1] = Math.max(-1, Math.min(1, samples[i * 2 + 1] / 32768));
			this.writeFrame = (this.writeFrame + 1) % this.capacityFrames;
			this.bufferedFrames++;
			this.framesWritten++;
			written++;
		}
		return written;
	}

	readFloat32Interleaved(out: Float32Array, gain = 1, muted = false): number {
		const frameCount = Math.floor(out.length / 2);
		let read = 0;
		const effGain = muted ? 0 : gain;
		for (let i = 0; i < frameCount; i++) {
			if (this.bufferedFrames === 0) {
				out[i * 2] = 0;
				out[i * 2 + 1] = 0;
				this.underrunCount++;
				continue;
			}
			const src = this.readFrame * 2;
			out[i * 2] = muted ? 0 : this.buffer[src] * effGain;
			out[i * 2 + 1] = muted ? 0 : this.buffer[src + 1] * effGain;
			this.readFrame = (this.readFrame + 1) % this.capacityFrames;
			this.bufferedFrames--;
			this.framesRead++;
			read++;
		}
		return read;
	}

	pullStereoWebAudio(
		leftOut: Float32Array,
		rightOut: Float32Array,
		leftGain = 1,
		rightGain = 1,
		muted = false,
	): number {
		const frameCount = Math.min(leftOut.length, rightOut.length);
		let read = 0;
		const lg = muted ? 0 : leftGain;
		const rg = muted ? 0 : rightGain;
		for (let i = 0; i < frameCount; i++) {
			if (this.bufferedFrames === 0) {
				leftOut[i] = 0;
				rightOut[i] = 0;
				this.underrunCount++;
				continue;
			}
			const src = this.readFrame * 2;
			leftOut[i] = muted ? 0 : this.buffer[src] * lg;
			rightOut[i] = muted ? 0 : this.buffer[src + 1] * rg;
			this.readFrame = (this.readFrame + 1) % this.capacityFrames;
			this.bufferedFrames--;
			this.framesRead++;
			read++;
		}
		return read;
	}

	clear(): void {
		this.readFrame = 0;
		this.writeFrame = 0;
		this.bufferedFrames = 0;
	}
}

export class PortClsDriver extends BaseWindowsDriver {
	readonly pcmBuffer: PcmAudioRingBuffer;
	readonly registeredMiniports = new Set<string>();
	volumeLinear: [number, number] = [1.0, 1.0];
	muted = false;
	state: number = KsState.KSSTATE_RUN;

	constructor(
		descriptor: WindowsDriverDescriptor,
		sampleRate: AudioSampleRate = 48000,
		format: AudioSampleFormat = 'float32',
	) {
		super(descriptor);
		this.pcmBuffer = new PcmAudioRingBuffer(sampleRate, format);
	}

	registerMiniport(name: string): void {
		this.registeredMiniports.add(name);
	}

	// Convert linear [0..1] gain to KSPROPERTY_AUDIO_VOLUMELEVEL (16.16 fixed-point dB).
	getVolumeFixedPointDb(channel = 0): number {
		const lin = this.volumeLinear[channel === 1 ? 1 : 0];
		if (lin <= 0.0000158) return Math.round(-96 * 65536);
		const db = 20 * Math.log10(lin);
		return Math.round(db * 65536);
	}

	setVolumeFixedPointDb(fixedDb: number, channel?: number): void {
		const db = Math.max(-96, Math.min(0, fixedDb / 65536));
		const lin = db <= -96 ? 0 : Math.pow(10, db / 20);
		if (channel === 0 || channel === 1) {
			this.volumeLinear[channel] = lin;
		} else {
			this.volumeLinear[0] = lin;
			this.volumeLinear[1] = lin;
		}
	}

	setVolumeLinear(volume: number, channel?: number): void {
		const clamped = Math.max(0, Math.min(1, volume));
		if (channel === 0 || channel === 1) {
			this.volumeLinear[channel] = clamped;
		} else {
			this.volumeLinear[0] = clamped;
			this.volumeLinear[1] = clamped;
		}
	}

	writePcm(samples: Float32Array | Int16Array): number {
		if (samples instanceof Int16Array) {
			return this.pcmBuffer.writePcm16Interleaved(samples);
		}
		return this.pcmBuffer.writeFloat32Interleaved(samples);
	}

	pullAudioFrames(leftOut: Float32Array, rightOut: Float32Array): number {
		if (this.state !== KsState.KSSTATE_RUN) {
			leftOut.fill(0);
			rightOut.fill(0);
			return 0;
		}
		return this.pcmBuffer.pullStereoWebAudio(
			leftOut,
			rightOut,
			this.volumeLinear[0],
			this.volumeLinear[1],
			this.muted,
		);
	}

	createWebAudioPullCallback(): (leftOut: Float32Array, rightOut: Float32Array) => number {
		return (leftOut: Float32Array, rightOut: Float32Array) =>
			this.pullAudioFrames(leftOut, rightOut);
	}

	handleKsAudioProperty(req: KsPropertyRequest): DriverIrpResult {
		switch (req.propertyId) {
			case KsPropertyAudio.KSPROPERTY_AUDIO_VOLUMELEVEL: {
				if (req.flags === 'get') {
					return {
						status: NtStatus.STATUS_SUCCESS,
						information: 4,
						output: this.getVolumeFixedPointDb(req.channel ?? 0),
					};
				}
				if (typeof req.value !== 'number') {
					return { status: NtStatus.STATUS_INVALID_PARAMETER, information: 0 };
				}
				this.setVolumeFixedPointDb(req.value, req.channel);
				return { status: NtStatus.STATUS_SUCCESS, information: 4 };
			}
			case KsPropertyAudio.KSPROPERTY_AUDIO_MUTE: {
				if (req.flags === 'get') {
					return { status: NtStatus.STATUS_SUCCESS, information: 4, output: this.muted };
				}
				this.muted = Boolean(req.value);
				return { status: NtStatus.STATUS_SUCCESS, information: 4 };
			}
			case KsPropertyAudio.KSPROPERTY_AUDIO_SAMPLING_RATE: {
				if (req.flags === 'get') {
					return {
						status: NtStatus.STATUS_SUCCESS,
						information: 4,
						output: this.pcmBuffer.sampleRate,
					};
				}
				if (req.value !== 44100 && req.value !== 48000) {
					return { status: NtStatus.STATUS_INVALID_PARAMETER, information: 0 };
				}
				this.pcmBuffer.sampleRate = req.value;
				return { status: NtStatus.STATUS_SUCCESS, information: 4 };
			}
			case KsPropertyAudio.KSPROPERTY_AUDIO_POSITION: {
				const bytesPerFrame = this.pcmBuffer.format === 'pcm16' ? 4 : 8;
				return {
					status: NtStatus.STATUS_SUCCESS,
					information: 16,
					output: {
						playOffset: this.pcmBuffer.framesRead * bytesPerFrame,
						writeOffset: this.pcmBuffer.framesWritten * bytesPerFrame,
					},
				};
			}
			case KsPropertyAudio.KSPROPERTY_AUDIO_LATENCY: {
				return {
					status: NtStatus.STATUS_SUCCESS,
					information: 8,
					output: {
						fifoSizeFrames: this.pcmBuffer.capacityFrames,
						latencyMs: (this.pcmBuffer.availableFrames / this.pcmBuffer.sampleRate) * 1000,
					},
				};
			}
			default:
				return { status: NtStatus.STATUS_NOT_IMPLEMENTED, information: 0 };
		}
	}

	override dispatchIrp(irp: DriverIrp): DriverIrpResult {
		if (irp.majorFunction === 'IRP_MJ_DEVICE_CONTROL') {
			if (irp.ioctl === KsIoctl.IOCTL_KS_PROPERTY && irp.inputBuffer) {
				return this.handleKsAudioProperty(irp.inputBuffer as KsPropertyRequest);
			}
			if (irp.ioctl === KsIoctl.IOCTL_KS_WRITE_STREAM) {
				const buf = irp.inputBuffer;
				if (buf instanceof Float32Array || buf instanceof Int16Array) {
					const frames = this.writePcm(buf);
					return { status: NtStatus.STATUS_SUCCESS, information: frames };
				}
				return { status: NtStatus.STATUS_INVALID_PARAMETER, information: 0 };
			}
		}
		return super.dispatchIrp(irp);
	}
}

export class KsDriver extends BaseWindowsDriver {
	private readonly portCls: PortClsDriver;

	constructor(descriptor: WindowsDriverDescriptor, portCls: PortClsDriver) {
		super(descriptor);
		this.portCls = portCls;
	}

	override dispatchIrp(irp: DriverIrp): DriverIrpResult {
		if (irp.majorFunction === 'IRP_MJ_DEVICE_CONTROL') {
			if (
				irp.ioctl === KsIoctl.IOCTL_KS_PROPERTY ||
				irp.ioctl === KsIoctl.IOCTL_KS_WRITE_STREAM
			) {
				return this.portCls.dispatchIrp(irp);
			}
		}
		return super.dispatchIrp(irp);
	}
}

export class KsThunkDriver extends BaseWindowsDriver {
	private readonly ks: KsDriver;
	thunkedCount = 0;

	constructor(descriptor: WindowsDriverDescriptor, ks: KsDriver) {
		super(descriptor);
		this.ks = ks;
	}

	override dispatchIrp(irp: DriverIrp): DriverIrpResult {
		if (irp.majorFunction === 'IRP_MJ_DEVICE_CONTROL') {
			this.thunkedCount++;
			return this.ks.dispatchIrp(irp);
		}
		return super.dispatchIrp(irp);
	}
}

export interface DrmRights {
	copyProtect: boolean;
	digitalOutputDisable: boolean;
}

export class DrmkDriver extends BaseWindowsDriver {
	private nextContentId = 1;
	readonly contentRights = new Map<number, DrmRights>();

	createContentMixed(contentIds: number[]): { contentId: number; rights: DrmRights } {
		const merged: DrmRights = { copyProtect: false, digitalOutputDisable: false };
		for (const id of contentIds) {
			const r = this.contentRights.get(id);
			if (r) {
				merged.copyProtect = merged.copyProtect || r.copyProtect;
				merged.digitalOutputDisable = merged.digitalOutputDisable || r.digitalOutputDisable;
			}
		}
		const contentId = this.nextContentId++;
		this.contentRights.set(contentId, merged);
		return { contentId, rights: merged };
	}

	destroyContent(contentId: number): boolean {
		return this.contentRights.delete(contentId);
	}
}

export class HdAudBusDriver extends BaseWindowsDriver {
	readonly codecs = [
		{ address: 0, vendorId: 0x10ec0892, name: 'vibeOS HD Audio Codec (ALC892-compat)', powerState: 0 },
	];

	sendVerb(codecAddress: number, nodeId: number, verb: number, payload: number): number {
		const codec = this.codecs.find((c) => c.address === codecAddress);
		if (!codec) return 0xffffffff;
		if (verb === 0xf00 && payload === 0x00) {
			return codec.vendorId;
		}
		if (verb === 0x705) {
			codec.powerState = payload & 0x03;
			return 0;
		}
		return ((nodeId & 0xff) << 16) | (payload & 0xffff);
	}
}

export class HdAudioDriver extends BaseWindowsDriver {
	private readonly portCls: PortClsDriver;
	private readonly hdaBus: HdAudBusDriver;

	constructor(
		descriptor: WindowsDriverDescriptor,
		portCls: PortClsDriver,
		hdaBus: HdAudBusDriver,
	) {
		super(descriptor);
		this.portCls = portCls;
		this.hdaBus = hdaBus;
		this.portCls.registerMiniport(descriptor.name);
	}

	getCodecVendorId(): number {
		return this.hdaBus.sendVerb(0, 0, 0xf00, 0x00);
	}

	override dispatchIrp(irp: DriverIrp): DriverIrpResult {
		if (irp.majorFunction === 'IRP_MJ_DEVICE_CONTROL') {
			return this.portCls.dispatchIrp(irp);
		}
		return super.dispatchIrp(irp);
	}
}

export class Ac97IntcDriver extends BaseWindowsDriver {
	private readonly portCls: PortClsDriver;
	readonly mixerRegisters = new Map<number, number>([
		[0x02, 0x0000], // Master Volume
		[0x18, 0x0808], // PCM Out Volume
		[0x2c, 48000], // PCM Front DAC Rate
	]);

	constructor(descriptor: WindowsDriverDescriptor, portCls: PortClsDriver) {
		super(descriptor);
		this.portCls = portCls;
		this.portCls.registerMiniport(descriptor.name);
	}

	writeMixerRegister(reg: number, value: number): void {
		this.mixerRegisters.set(reg, value & 0xffff);
		if (reg === 0x02) {
			this.portCls.muted = (value & 0x8000) !== 0;
		}
		if (reg === 0x2c && (value === 44100 || value === 48000)) {
			this.portCls.pcmBuffer.sampleRate = value;
		}
	}
}

export class Sb16Driver extends BaseWindowsDriver {
	private readonly portCls: PortClsDriver;
	readonly dspVersion = 0x0405;

	constructor(descriptor: WindowsDriverDescriptor, portCls: PortClsDriver) {
		super(descriptor);
		this.portCls = portCls;
		this.portCls.registerMiniport(descriptor.name);
	}

	writeDmaPcm16(samples: Int16Array): number {
		return this.portCls.writePcm(samples);
	}
}

export class Es1371Driver extends BaseWindowsDriver {
	private readonly portCls: PortClsDriver;

	constructor(descriptor: WindowsDriverDescriptor, portCls: PortClsDriver) {
		super(descriptor);
		this.portCls = portCls;
		this.portCls.registerMiniport(descriptor.name);
	}

	submitPcm(samples: Int16Array | Float32Array): number {
		return this.portCls.writePcm(samples);
	}
}

export class SndBlstWin16Driver extends BaseWindowsDriver {
	private readonly portCls: PortClsDriver;

	constructor(descriptor: WindowsDriverDescriptor, portCls: PortClsDriver) {
		super(descriptor);
		this.portCls = portCls;
	}

	waveOutWritePcm16(samples: Int16Array): number {
		return this.portCls.writePcm(samples);
	}
}

export class WdmAudDriver extends BaseWindowsDriver {
	private readonly ks: KsDriver;

	constructor(descriptor: WindowsDriverDescriptor, ks: KsDriver) {
		super(descriptor);
		this.ks = ks;
	}

	getWaveOutDeviceCaps(): { name: string; channels: number; formats: string[] } {
		return {
			name: 'vibeOS WDM Audio WaveOut',
			channels: 2,
			formats: ['44100Hz-16bit-stereo', '48000Hz-16bit-stereo', '48000Hz-float32-stereo'],
		};
	}

	override dispatchIrp(irp: DriverIrp): DriverIrpResult {
		if (irp.majorFunction === 'IRP_MJ_DEVICE_CONTROL') {
			return this.ks.dispatchIrp(irp);
		}
		return super.dispatchIrp(irp);
	}
}

export class SysAudioDriver extends BaseWindowsDriver {
	private readonly portCls: PortClsDriver;

	constructor(descriptor: WindowsDriverDescriptor, portCls: PortClsDriver) {
		super(descriptor);
		this.portCls = portCls;
	}

	getAudioGraph(): { virtualDevice: string; miniports: string[]; sampleRate: AudioSampleRate } {
		return {
			virtualDevice: '\\Device\\sysaudio\\MIXER\\0',
			miniports: Array.from(this.portCls.registeredMiniports),
			sampleRate: this.portCls.pcmBuffer.sampleRate,
		};
	}
}

// ---------------------------------------------------------------------------
// Driver Catalog (35 Drivers: 14 Input/HID + 9 USB + 12 Audio)
// ---------------------------------------------------------------------------

export const INPUT_USB_AUDIO_DRIVERS: readonly WindowsDriverDescriptor[] = [
	// 1. Input & HID Drivers (14)
	{
		name: 'i8042prt.sys',
		serviceName: 'i8042prt',
		displayName: 'i8042 Keyboard and PS/2 Mouse Port Driver',
		category: 'input',
		architecture: 'wdm',
		minWindows: 'Windows NT 3.1',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\KeyboardPort0', '\\Device\\PointerPort0'],
		hardwareIds: ['ACPI\\PNP0303', 'ACPI\\PNP0F13'],
		description: 'PS/2 i8042 controller port driver for keyboard scan codes and auxiliary mouse packets.',
	},
	{
		name: 'kbdclass.sys',
		serviceName: 'kbdclass',
		displayName: 'Keyboard Class Driver',
		category: 'input',
		architecture: 'wdm',
		minWindows: 'Windows NT 3.1',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\KeyboardClass0'],
		hardwareIds: ['*PNP0300'],
		description: 'NT keyboard class driver owning the KEYBOARD_INPUT_DATA ring buffer and keyboard IOCTLs.',
	},
	{
		name: 'mouclass.sys',
		serviceName: 'mouclass',
		displayName: 'Mouse Class Driver',
		category: 'input',
		architecture: 'wdm',
		minWindows: 'Windows NT 3.1',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\PointerClass0'],
		hardwareIds: ['*PNP0F00'],
		description: 'NT mouse class driver owning the MOUSE_INPUT_DATA ring buffer with 0..65535 absolute sync.',
	},
	{
		name: 'kbdhid.sys',
		serviceName: 'kbdhid',
		displayName: 'Keyboard HID Driver',
		category: 'hid',
		architecture: 'wdm',
		minWindows: 'Windows 98',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\KeyboardClass1'],
		hardwareIds: ['HID_DEVICE_SYSTEM_KEYBOARD'],
		description: 'Translates HID keyboard usage reports into KEYBOARD_INPUT_DATA packets for kbdclass.sys.',
	},
	{
		name: 'mouhid.sys',
		serviceName: 'mouhid',
		displayName: 'Mouse HID Driver',
		category: 'hid',
		architecture: 'wdm',
		minWindows: 'Windows 98',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\PointerClass1'],
		hardwareIds: ['HID_DEVICE_SYSTEM_MOUSE'],
		description: 'Translates HID pointer and absolute tablet reports into MOUSE_INPUT_DATA for mouclass.sys.',
	},
	{
		name: 'hidclass.sys',
		serviceName: 'HidClass',
		displayName: 'HID Class Driver',
		category: 'hid',
		architecture: 'wdm',
		minWindows: 'Windows 98',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\HID\\0'],
		hardwareIds: ['HID_DEVICE'],
		description: 'Manages HID top-level collections, report queues, and IOCTL_HID_* requests.',
	},
	{
		name: 'hidparse.sys',
		serviceName: 'HidParse',
		displayName: 'HID Parsing Library',
		category: 'hid',
		architecture: 'wdm',
		minWindows: 'Windows 98',
		maxWindows: 'Windows 11',
		devicePaths: [],
		hardwareIds: [],
		description: 'Parses binary USB HID report descriptors into preparsed capabilities and extracts report fields.',
	},
	{
		name: 'hidusb.sys',
		serviceName: 'HidUsb',
		displayName: 'Microsoft HID Class Driver for USB',
		category: 'hid',
		architecture: 'wdm',
		minWindows: 'Windows 98',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\USBPDO-HID'],
		hardwareIds: ['USB\\Class_03'],
		description: 'USB HID minidriver submitting URBs to fetch HID descriptors and interrupt IN reports.',
	},
	{
		name: 'vmmouse.sys',
		serviceName: 'vmmouse',
		displayName: 'VMware Pointing Device Driver',
		category: 'input',
		architecture: 'wdm',
		minWindows: 'Windows NT 4.0',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\VMMouse0'],
		hardwareIds: ['ACPI\\VMW0003'],
		description: 'VMware absolute pointing device driver delivering 0..65535 kernel-synced coordinates.',
	},
	{
		name: 'vboxmouse.sys',
		serviceName: 'VBoxMouse',
		displayName: 'VirtualBox Guest Mouse Driver',
		category: 'input',
		architecture: 'wdm',
		minWindows: 'Windows 2000',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\VBoxMouse0'],
		hardwareIds: ['PCI\\VEN_80EE&DEV_CAFE'],
		description: 'VirtualBox guest mouse integration driver delivering 0..65535 absolute coordinates.',
	},
	{
		name: 'vmouse.vxd',
		serviceName: 'vmouse',
		displayName: 'Virtual Mouse Device (VxD)',
		category: 'input',
		architecture: 'vxd',
		minWindows: 'Windows 3.1',
		maxWindows: 'Windows Me',
		devicePaths: ['\\\\.\\VMOUSE'],
		hardwareIds: ['*PNP0F03'],
		description: 'Windows 3.1/9x virtual mouse VxD bridging legacy pointer calls into mouclass.sys.',
	},
	{
		name: 'vkd.vxd',
		serviceName: 'vkd',
		displayName: 'Virtual Keyboard Device (VxD)',
		category: 'input',
		architecture: 'vxd',
		minWindows: 'Windows 3.1',
		maxWindows: 'Windows Me',
		devicePaths: ['\\\\.\\VKD'],
		hardwareIds: ['*PNP0303'],
		description: 'Windows 3.1/9x virtual keyboard VxD routing scan codes into kbdclass.sys.',
	},
	{
		name: 'keyboard.drv',
		serviceName: 'keyboard',
		displayName: 'Windows 16-bit Keyboard Driver',
		category: 'input',
		architecture: 'win16-drv',
		minWindows: 'Windows 1.0',
		maxWindows: 'Windows Me',
		devicePaths: [],
		hardwareIds: ['WIN16\\KEYBOARD'],
		description: 'Win16 keyboard driver implementing Inquire/Enable/Disable and key event delivery.',
	},
	{
		name: 'mouse.drv',
		serviceName: 'mouse',
		displayName: 'Windows 16-bit Mouse Driver',
		category: 'input',
		architecture: 'win16-drv',
		minWindows: 'Windows 1.0',
		maxWindows: 'Windows Me',
		devicePaths: [],
		hardwareIds: ['WIN16\\MOUSE'],
		description: 'Win16 mouse driver implementing Inquire/Enable/Disable and absolute pointer delivery.',
	},

	// 2. USB Host Controller & Hub Drivers (9)
	{
		name: 'usbuhci.sys',
		serviceName: 'usbuhci',
		displayName: 'Microsoft USB Universal Host Controller Miniport',
		category: 'usb',
		architecture: 'port-miniport',
		minWindows: 'Windows 98',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\USBFDO-0'],
		hardwareIds: ['PCI\\CC_0C0300'],
		description: 'USB 1.1 UHCI host controller miniport driver.',
	},
	{
		name: 'usbohci.sys',
		serviceName: 'usbohci',
		displayName: 'Microsoft USB Open Host Controller Miniport',
		category: 'usb',
		architecture: 'port-miniport',
		minWindows: 'Windows 98',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\USBFDO-1'],
		hardwareIds: ['PCI\\CC_0C0310'],
		description: 'USB 1.1 OHCI host controller miniport driver.',
	},
	{
		name: 'usbehci.sys',
		serviceName: 'usbehci',
		displayName: 'Microsoft USB 2.0 Enhanced Host Controller Miniport',
		category: 'usb',
		architecture: 'port-miniport',
		minWindows: 'Windows 2000',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\USBFDO-2'],
		hardwareIds: ['PCI\\CC_0C0320'],
		description: 'USB 2.0 EHCI high-speed host controller miniport driver.',
	},
	{
		name: 'usbxhci.sys',
		serviceName: 'USBXHCI',
		displayName: 'USB xHCI Compliant Host Controller',
		category: 'usb',
		architecture: 'wdf',
		minWindows: 'Windows 8',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\USBXHCI-0'],
		hardwareIds: ['PCI\\CC_0C0330'],
		description: 'USB 3.x xHCI SuperSpeed host controller driver.',
	},
	{
		name: 'usbhub.sys',
		serviceName: 'usbhub',
		displayName: 'Microsoft USB Standard Hub Driver',
		category: 'usb',
		architecture: 'wdm',
		minWindows: 'Windows 98',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\USBPDO-0'],
		hardwareIds: ['USB\\ROOT_HUB', 'USB\\ROOT_HUB20'],
		description: 'USB 1.1 and USB 2.0 root and external hub driver.',
	},
	{
		name: 'usbhub3.sys',
		serviceName: 'USBHUB3',
		displayName: 'SuperSpeed Hub Driver',
		category: 'usb',
		architecture: 'wdf',
		minWindows: 'Windows 8',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\USBHUB3-0'],
		hardwareIds: ['USB\\ROOT_HUB30'],
		description: 'USB 3.x SuperSpeed root and external hub driver.',
	},
	{
		name: 'usbport.sys',
		serviceName: 'usbport',
		displayName: 'USB 1.1 & 2.0 Port Driver',
		category: 'usb',
		architecture: 'port-miniport',
		minWindows: 'Windows XP',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\USBPORT0'],
		hardwareIds: [],
		description: 'USB port library dispatching URBs across UHCI, OHCI, and EHCI miniports.',
	},
	{
		name: 'usbstor.sys',
		serviceName: 'USBSTOR',
		displayName: 'USB Mass Storage Driver',
		category: 'usb',
		architecture: 'wdm',
		minWindows: 'Windows 2000',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\00000001'],
		hardwareIds: ['USB\\Class_08&SubClass_06&Prot_50'],
		description: 'USB Mass Storage Bulk-Only Transport SCSI driver.',
	},
	{
		name: 'usbccgp.sys',
		serviceName: 'usbccgp',
		displayName: 'Microsoft USB Generic Parent Driver',
		category: 'usb',
		architecture: 'wdm',
		minWindows: 'Windows XP',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\USBCCGP0'],
		hardwareIds: ['USB\\COMPOSITE'],
		description: 'Composite USB parent driver enumerating individual interface PDOs.',
	},

	// 3. Audio & Kernel Streaming Drivers (12)
	{
		name: 'portcls.sys',
		serviceName: 'portcls',
		displayName: 'Port Class (Class Driver for Port/Miniport Devices)',
		category: 'audio',
		architecture: 'port-miniport',
		minWindows: 'Windows 98',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\PortCls0'],
		hardwareIds: [],
		description: 'WDM audio port class driver owning PCM ring buffers, mixer controls, and Web Audio pull.',
	},
	{
		name: 'ks.sys',
		serviceName: 'ks',
		displayName: 'Kernel CSA Library',
		category: 'audio',
		architecture: 'ks',
		minWindows: 'Windows 98',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\KS0'],
		hardwareIds: [],
		description: 'Kernel Streaming filter, pin, and KSPROPERTY_AUDIO_* dispatch library.',
	},
	{
		name: 'ksthunk.sys',
		serviceName: 'ksthunk',
		displayName: 'Kernel Streaming Thunks',
		category: 'audio',
		architecture: 'ks',
		minWindows: 'Windows XP x64',
		maxWindows: 'Windows 11',
		devicePaths: [],
		hardwareIds: [],
		description: 'WOW64 32-to-64-bit Kernel Streaming IOCTL thunk filter driver.',
	},
	{
		name: 'drmk.sys',
		serviceName: 'drmk',
		displayName: 'Microsoft Trusted Audio Drivers',
		category: 'audio',
		architecture: 'ks',
		minWindows: 'Windows Me',
		maxWindows: 'Windows 11',
		devicePaths: [],
		hardwareIds: [],
		description: 'Digital Rights Management kernel audio content rights tracker.',
	},
	{
		name: 'hdaudbus.sys',
		serviceName: 'HDAudBus',
		displayName: 'Microsoft UAA Bus Driver for High Definition Audio',
		category: 'audio',
		architecture: 'wdm',
		minWindows: 'Windows XP SP2',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\HDAudBus0'],
		hardwareIds: ['PCI\\CC_0403'],
		description: 'Intel HD Audio (Azalia) bus driver with CORB/RIRB codec verb transport.',
	},
	{
		name: 'hdaudio.sys',
		serviceName: 'HdAudAddService',
		displayName: 'Microsoft UAA Function Driver for High Definition Audio',
		category: 'audio',
		architecture: 'port-miniport',
		minWindows: 'Windows Vista',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\HDAudio0'],
		hardwareIds: ['HDAUDIO\\FUNC_01'],
		description: 'HD Audio codec function driver bound to portcls.sys and hdaudbus.sys.',
	},
	{
		name: 'ac97intc.sys',
		serviceName: 'ac97intc',
		displayName: 'Intel ICH AC97 Audio Controller Driver',
		category: 'audio',
		architecture: 'port-miniport',
		minWindows: 'Windows 98 SE',
		maxWindows: 'Windows Vista',
		devicePaths: ['\\Device\\AC97Audio0'],
		hardwareIds: ['PCI\\VEN_8086&DEV_2415'],
		description: 'Intel ICH AC97 audio miniport with mixer register emulation.',
	},
	{
		name: 'sb16.sys',
		serviceName: 'sb16',
		displayName: 'Creative Sound Blaster 16 NT Audio Driver',
		category: 'audio',
		architecture: 'wdm',
		minWindows: 'Windows NT 3.51',
		maxWindows: 'Windows 2000',
		devicePaths: ['\\Device\\SNDBLST0'],
		hardwareIds: ['ISAPNP\\CTL0001'],
		description: 'Sound Blaster 16 DSP 4.x kernel driver bridged to portcls.sys.',
	},
	{
		name: 'es1371.sys',
		serviceName: 'es1371',
		displayName: 'Ensoniq AudioPCI (ES1371) Driver',
		category: 'audio',
		architecture: 'port-miniport',
		minWindows: 'Windows 98',
		maxWindows: 'Windows XP',
		devicePaths: ['\\Device\\ES1371_0'],
		hardwareIds: ['PCI\\VEN_1274&DEV_1371'],
		description: 'Ensoniq ES1371 PCI audio miniport driver.',
	},
	{
		name: 'sndblst.drv',
		serviceName: 'sndblst',
		displayName: 'Windows 16-bit Sound Blaster Multimedia Driver',
		category: 'audio',
		architecture: 'win16-drv',
		minWindows: 'Windows 3.1',
		maxWindows: 'Windows 98',
		devicePaths: [],
		hardwareIds: ['WIN16\\SNDBLST'],
		description: 'Win16 multimedia waveOut Sound Blaster driver bridged to portcls.sys.',
	},
	{
		name: 'wdmaud.sys',
		serviceName: 'wdmaud',
		displayName: 'Microsoft WINMM WDM Audio Compatibility Driver',
		category: 'audio',
		architecture: 'ks',
		minWindows: 'Windows 98',
		maxWindows: 'Windows 11',
		devicePaths: ['\\Device\\wdmaud'],
		hardwareIds: ['SW\\{CD171DE3-69E5-11D2-B56D-0000F8754380}'],
		description: 'Maps WinMM waveOut/waveIn/mixer calls onto Kernel Streaming pins.',
	},
	{
		name: 'sysaudio.sys',
		serviceName: 'sysaudio',
		displayName: 'Microsoft Kernel System Audio Device',
		category: 'audio',
		architecture: 'ks',
		minWindows: 'Windows 98',
		maxWindows: 'Windows Server 2003',
		devicePaths: ['\\Device\\sysaudio'],
		hardwareIds: ['SW\\{A7C7A5B0-5AF3-11D1-9CED-00A024BF0407}'],
		description: 'System audio virtual graph builder connecting audio miniports to wdmaud.sys.',
	},
] as const;

// ---------------------------------------------------------------------------
// Suite Factory
// ---------------------------------------------------------------------------

export interface InputUsbAudioSuiteOptions {
	sampleRate?: AudioSampleRate;
	audioFormat?: AudioSampleFormat;
	autoStart?: boolean;
}

export interface InputUsbAudioDriverSuite {
	readonly catalog: readonly WindowsDriverDescriptor[];
	readonly drivers: Map<string, WindowsDriverInstance>;
	readonly usbTablet: VirtualUsbHidTablet;
	readonly usbKeyboard: VirtualUsbHidKeyboard;
	readonly usbMassStorage: VirtualUsbMassStorage;
	readonly usbTabletAddress: number;
	readonly usbKeyboardAddress: number;
	readonly usbMassStorageAddress: number;

	// Typed driver handles
	readonly i8042prt: I8042PrtDriver;
	readonly kbdclass: KbdClassDriver;
	readonly mouclass: MouClassDriver;
	readonly kbdhid: KbdHidDriver;
	readonly mouhid: MouHidDriver;
	readonly hidclass: HidClassDriver;
	readonly hidparse: HidParseDriver;
	readonly hidusb: HidUsbDriver;
	readonly vmmouse: VmMouseDriver;
	readonly vboxmouse: VBoxMouseDriver;
	readonly vmouse: VMouseVxdDriver;
	readonly vkd: VkdVxdDriver;
	readonly keyboardDrv: KeyboardWin16Driver;
	readonly mouseDrv: MouseWin16Driver;

	readonly usbuhci: UsbHostControllerDriver;
	readonly usbohci: UsbHostControllerDriver;
	readonly usbehci: UsbHostControllerDriver;
	readonly usbxhci: UsbHostControllerDriver;
	readonly usbhub: UsbHubDriver;
	readonly usbhub3: UsbHubDriver;
	readonly usbport: UsbPortDriver;
	readonly usbstor: UsbStorDriver;
	readonly usbccgp: UsbCcgpDriver;

	readonly portcls: PortClsDriver;
	readonly ks: KsDriver;
	readonly ksthunk: KsThunkDriver;
	readonly drmk: DrmkDriver;
	readonly hdaudbus: HdAudBusDriver;
	readonly hdaudio: HdAudioDriver;
	readonly ac97intc: Ac97IntcDriver;
	readonly sb16: Sb16Driver;
	readonly es1371: Es1371Driver;
	readonly sndblst: SndBlstWin16Driver;
	readonly wdmaud: WdmAudDriver;
	readonly sysaudio: SysAudioDriver;

	startAll(): void;
	stopAll(): void;
	getDriver(name: string): WindowsDriverInstance | undefined;
	listLoadedDrivers(): string[];
	dispatchIrp(driverName: string, irp: DriverIrp): DriverIrpResult;
	injectAbsoluteMouse(
		pixelX: number,
		pixelY: number,
		screenWidth: number,
		screenHeight: number,
		buttonMask?: number,
		wheelDelta?: number,
	): MouseInputData;
	injectKeyScanCode(makeCode: number, isBreak?: boolean, isE0?: boolean): KeyboardInputData;
	pullAudioFrames(leftOut: Float32Array, rightOut: Float32Array): number;
}

function descByName(name: string): WindowsDriverDescriptor {
	const found = INPUT_USB_AUDIO_DRIVERS.find((d) => d.name === name);
	if (!found) {
		throw new Error(`Missing driver descriptor: ${name}`);
	}
	return found;
}

export function createInputUsbAudioDriverSuite(
	options: InputUsbAudioSuiteOptions = {},
): InputUsbAudioDriverSuite {
	const sampleRate = options.sampleRate ?? 48000;
	const audioFormat = options.audioFormat ?? 'float32';

	// 1. Input & HID drivers
	const kbdclass = new KbdClassDriver(descByName('kbdclass.sys'));
	const mouclass = new MouClassDriver(descByName('mouclass.sys'));
	const i8042prt = new I8042PrtDriver(descByName('i8042prt.sys'), kbdclass, mouclass);
	const hidparse = new HidParseDriver(descByName('hidparse.sys'));
	const hidclass = new HidClassDriver(descByName('hidclass.sys'), hidparse);
	const kbdhid = new KbdHidDriver(descByName('kbdhid.sys'), kbdclass);
	const mouhid = new MouHidDriver(descByName('mouhid.sys'), mouclass);
	const hidusb = new HidUsbDriver(descByName('hidusb.sys'), hidclass);
	const vmmouse = new VmMouseDriver(descByName('vmmouse.sys'), mouclass);
	const vboxmouse = new VBoxMouseDriver(descByName('vboxmouse.sys'), mouclass);
	const vmouse = new VMouseVxdDriver(descByName('vmouse.vxd'), mouclass);
	const vkd = new VkdVxdDriver(descByName('vkd.vxd'), kbdclass);
	const keyboardDrv = new KeyboardWin16Driver(descByName('keyboard.drv'), kbdclass);
	const mouseDrv = new MouseWin16Driver(descByName('mouse.drv'), mouclass);

	// 2. USB Host Controllers, Hubs, Port, and Class drivers
	const usbuhci = new UsbHostControllerDriver(descByName('usbuhci.sys'), 'UHCI', 'full', 2);
	const usbohci = new UsbHostControllerDriver(descByName('usbohci.sys'), 'OHCI', 'full', 2);
	const usbehci = new UsbHostControllerDriver(descByName('usbehci.sys'), 'EHCI', 'high', 6);
	const usbxhci = new UsbHostControllerDriver(descByName('usbxhci.sys'), 'xHCI', 'super', 8);
	const usbport = new UsbPortDriver(descByName('usbport.sys'));
	usbport.registerMiniport(usbuhci);
	usbport.registerMiniport(usbohci);
	usbport.registerMiniport(usbehci);

	const usbhub = new UsbHubDriver(descByName('usbhub.sys'), [usbuhci, usbohci, usbehci]);
	const usbhub3 = new UsbHubDriver(descByName('usbhub3.sys'), [usbxhci]);
	const usbstor = new UsbStorDriver(descByName('usbstor.sys'));
	const usbccgp = new UsbCcgpDriver(descByName('usbccgp.sys'));

	// Attach default virtual USB devices to xHCI root hub ports
	const usbTablet = new VirtualUsbHidTablet();
	const usbKeyboard = new VirtualUsbHidKeyboard();
	const usbMassStorage = new VirtualUsbMassStorage(256);

	const usbTabletAddress = usbxhci.attachDeviceToPort(1, usbTablet);
	const usbKeyboardAddress = usbxhci.attachDeviceToPort(2, usbKeyboard);
	const usbMassStorageAddress = usbxhci.attachDeviceToPort(3, usbMassStorage);

	// Wire USB HID devices through hidusb -> hidclass -> mouhid/kbdhid -> mouclass/kbdclass
	hidusb.attachUsbHidDevice('usb-hid-tablet', usbxhci, usbTabletAddress, 0x81);
	hidusb.attachUsbHidDevice('usb-hid-keyboard', usbxhci, usbKeyboardAddress, 0x81);
	hidclass.subscribe('usb-hid-tablet', (report, preparsed) => {
		mouhid.processHidPointerReport(report, preparsed);
	});
	hidclass.subscribe('usb-hid-keyboard', (report, preparsed) => {
		kbdhid.processHidKeyboardReport(report, preparsed);
	});

	// Wire USB Mass Storage device to usbstor.sys
	usbstor.bindDevice(usbxhci, usbMassStorageAddress);

	// 3. Audio & Kernel Streaming drivers
	const portcls = new PortClsDriver(descByName('portcls.sys'), sampleRate, audioFormat);
	const ks = new KsDriver(descByName('ks.sys'), portcls);
	const ksthunk = new KsThunkDriver(descByName('ksthunk.sys'), ks);
	const drmk = new DrmkDriver(descByName('drmk.sys'));
	const hdaudbus = new HdAudBusDriver(descByName('hdaudbus.sys'));
	const hdaudio = new HdAudioDriver(descByName('hdaudio.sys'), portcls, hdaudbus);
	const ac97intc = new Ac97IntcDriver(descByName('ac97intc.sys'), portcls);
	const sb16 = new Sb16Driver(descByName('sb16.sys'), portcls);
	const es1371 = new Es1371Driver(descByName('es1371.sys'), portcls);
	const sndblst = new SndBlstWin16Driver(descByName('sndblst.drv'), portcls);
	const wdmaud = new WdmAudDriver(descByName('wdmaud.sys'), ks);
	const sysaudio = new SysAudioDriver(descByName('sysaudio.sys'), portcls);

	const allDrivers: WindowsDriverInstance[] = [
		i8042prt,
		kbdclass,
		mouclass,
		kbdhid,
		mouhid,
		hidclass,
		hidparse,
		hidusb,
		vmmouse,
		vboxmouse,
		vmouse,
		vkd,
		keyboardDrv,
		mouseDrv,
		usbuhci,
		usbohci,
		usbehci,
		usbxhci,
		usbhub,
		usbhub3,
		usbport,
		usbstor,
		usbccgp,
		portcls,
		ks,
		ksthunk,
		drmk,
		hdaudbus,
		hdaudio,
		ac97intc,
		sb16,
		es1371,
		sndblst,
		wdmaud,
		sysaudio,
	];

	const drivers = new Map<string, WindowsDriverInstance>();
	for (const drv of allDrivers) {
		drivers.set(drv.descriptor.name.toLowerCase(), drv);
	}

	const startAll = (): void => {
		for (const drv of allDrivers) {
			drv.start();
		}
	};

	const stopAll = (): void => {
		for (const drv of allDrivers) {
			drv.stop();
		}
	};

	if (options.autoStart !== false) {
		startAll();
	}

	return {
		catalog: INPUT_USB_AUDIO_DRIVERS,
		drivers,
		usbTablet,
		usbKeyboard,
		usbMassStorage,
		usbTabletAddress,
		usbKeyboardAddress,
		usbMassStorageAddress,

		i8042prt,
		kbdclass,
		mouclass,
		kbdhid,
		mouhid,
		hidclass,
		hidparse,
		hidusb,
		vmmouse,
		vboxmouse,
		vmouse,
		vkd,
		keyboardDrv,
		mouseDrv,

		usbuhci,
		usbohci,
		usbehci,
		usbxhci,
		usbhub,
		usbhub3,
		usbport,
		usbstor,
		usbccgp,

		portcls,
		ks,
		ksthunk,
		drmk,
		hdaudbus,
		hdaudio,
		ac97intc,
		sb16,
		es1371,
		sndblst,
		wdmaud,
		sysaudio,

		startAll,
		stopAll,
		getDriver(name: string): WindowsDriverInstance | undefined {
			return drivers.get(name.toLowerCase());
		},
		listLoadedDrivers(): string[] {
			return allDrivers.filter((d) => d.loaded).map((d) => d.descriptor.name);
		},
		dispatchIrp(driverName: string, irp: DriverIrp): DriverIrpResult {
			const drv = drivers.get(driverName.toLowerCase());
			if (!drv) {
				return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND, information: 0 };
			}
			return drv.dispatchIrp(irp);
		},
		injectAbsoluteMouse(
			pixelX: number,
			pixelY: number,
			screenWidth: number,
			screenHeight: number,
			buttonMask = 0,
			wheelDelta = 0,
		): MouseInputData {
			const absX = normalizeAbsoluteCoordinate(pixelX, screenWidth);
			const absY = normalizeAbsoluteCoordinate(pixelY, screenHeight);
			usbTablet.enqueueAbsoluteReport(absX, absY, buttonMask, wheelDelta);
			hidusb.pollInterruptIn('usb-hid-tablet');
			const latest = mouclass.readPackets(1)[0];
			if (latest) return latest;
			return mouclass.injectAbsoluteMove(absX, absY, 0, 0, 1);
		},
		injectKeyScanCode(makeCode: number, isBreak = false, isE0 = false): KeyboardInputData {
			if (isE0) {
				i8042prt.handleKeyboardPortByte(0xe0);
			}
			const byte = (makeCode & 0x7f) | (isBreak ? 0x80 : 0x00);
			const pkt = i8042prt.handleKeyboardPortByte(byte);
			return (
				pkt ?? {
					unitId: 0,
					makeCode: makeCode & 0x7f,
					flags: (isBreak ? KeyFlags.KEY_BREAK : KeyFlags.KEY_MAKE) | (isE0 ? KeyFlags.KEY_E0 : 0),
					reserved: 0,
					extraInformation: 0,
				}
			);
		},
		pullAudioFrames(leftOut: Float32Array, rightOut: Float32Array): number {
			return portcls.pullAudioFrames(leftOut, rightOut);
		},
	};
}
