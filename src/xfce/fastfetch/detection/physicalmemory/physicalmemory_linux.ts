// fastfetch 2.71.0 src/detection/physicalmemory/physicalmemory.h,
// physicalmemory.c and physicalmemory_linux.c (SMBIOS type 17, 7.18). Field
// offsets are those of the packed FFSmbiosMemoryDevice.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufClear, ffStrbufEqualS, ffStrbufSetF, ffStrbufSetS, ffStrbufSetStatic, ffStrbufStartsWithS } from '../../common/FFstrbuf';
import { strtoul } from '../../common/libc';
import type { FFPhysicalMemoryOptions } from '../../modules/physicalmemory/option';
import { ffCleanUpSmbiosValue, ffGetSmbiosHeaderTable, ffSmbiosLocateString, ffSmbiosNextEntry, smbiosByte, smbiosLe16, smbiosLe32, FF_SMBIOS_TYPE_END_OF_TABLE, FF_SMBIOS_TYPE_MEMORY_DEVICE } from './smbios';

export interface FFPhysicalMemoryResult {
	size: bigint; maxSpeed: number; runningSpeed: number; installed: boolean;
	type: FFstrbuf; formFactor: FFstrbuf; locator: FFstrbuf; partNumber: FFstrbuf; vendor: FFstrbuf; serial: FFstrbuf; ecc: boolean;
}

const O = {
	TotalWidth: 0x08, DataWidth: 0x0a, Size: 0x0c, FormFactor: 0x0e, DeviceLocator: 0x10, BankLocator: 0x11, MemoryType: 0x12,
	Speed: 0x15, Manufacturer: 0x17, SerialNumber: 0x18, PartNumber: 0x1a, ExtendedSize: 0x1c, ConfiguredMemorySpeed: 0x20,
	ExtendedSpeed: 0x54, ExtendedConfiguredSpeed: 0x58,
};

function getVendorString(vendorId: number): string | null {
	switch (vendorId) {
		case 0x017A: return 'Apacer';
		case 0x0198: return 'Kingston';
		case 0x029E: return 'Corsair';
		case 0x04CB: return 'A-DATA';
		case 0x04CD: return 'G-Skill';
		case 0x059B: case 0x859B: return 'Crucial';
		case 0x00CE: case 0x80CE: case 0xCE00: return 'Samsung';
		case 0x014F: return 'Transcend';
		case 0x2C00: case 0x802C: return 'Micron';
		case 0xAD00: case 0x80AD: return 'SK Hynix';
		case 0x5105: case 0x8551: return 'Qimonda';
		case 0x02FE: return 'Elpida';
		case 0x0467: return 'Ramaxel';
		default: return null;
	}
}

export function FFPhysicalMemoryUpdateVendorString(device: FFPhysicalMemoryResult): void {
	if (device.vendor.length === 0) return;
	if (ffStrbufEqualS(device.vendor, 'Unknown')) { ffStrbufClear(device.vendor); return; }
	let vendorIdStr: string;
	if (ffStrbufStartsWithS(device.vendor, '0x')) {
		if (device.vendor.length < 6) return;
		vendorIdStr = device.vendor.chars.slice(2, 6);
	} else {
		if (device.vendor.length < 4) return;
		vendorIdStr = device.vendor.chars.slice(0, 4);
	}
	// strtoul stops at a NUL too: *pEnd must be the terminator
	const nul = vendorIdStr.indexOf('\0');
	const s = nul >= 0 ? vendorIdStr.slice(0, nul) : vendorIdStr;
	const [vendorId, pEnd] = strtoul(s, 0, 16);
	if (pEnd !== s.length) return;
	const vendorStr = getVendorString(vendorId);
	if (vendorStr) ffStrbufSetStatic(device.vendor, vendorStr);
}

const formFactorNames = [null, 'Other', 'Unknown', 'SIMM', 'SIP', 'Chip', 'DIP', 'ZIP', 'Proprietary Card', 'DIMM', 'TSOP', 'Row of chips', 'RIMM', 'SODIMM', 'SRIMM', 'FBDIMM', 'Die', 'CAMM', 'CUDIMM', 'CSODIMM'];
const memoryTypeNames = [
	null, 'Other', 'Unknown', 'DRAM', 'EDRAM', 'VRAM', 'SRAM', 'RAM', 'ROM', 'FLASH', 'EEPROM', 'FEPROM', 'EPROM', 'CDRAM', '3DRAM', 'SDRAM', 'SGRAM', 'RDRAM',
	'DDR', 'DDR2', 'DDR2 FB-DIMM', 'Reserved', 'Reserved', 'Reserved', 'DDR3', 'FBD2', 'DDR4', 'LPDDR', 'LPDDR2', 'LPDDR3', 'LPDDR4',
	'Logical non-volatile device', 'HBM', 'HBM2', 'DDR5', 'LPDDR5', 'HBM3', 'MRDIMM',
];

export async function ffDetectPhysicalMemory(ff: FF, options: FFPhysicalMemoryOptions, result: FFPhysicalMemoryResult[]): Promise<string | null> {
	const t = await ffGetSmbiosHeaderTable(ff);
	if (!t) return 'Failed to get SMBIOS data';
	let data = t.headers[FF_SMBIOS_TYPE_MEMORY_DEVICE];
	if (data === null) return 'Memory device is not found in SMBIOS data';
	const endOfTable = t.headers[FF_SMBIOS_TYPE_END_OF_TABLE];
	for (; data !== endOfTable; data = ffSmbiosNextEntry(t, data)) {
		if (smbiosByte(t, data) !== FF_SMBIOS_TYPE_MEMORY_DEVICE) continue;
		const length = smbiosByte(t, data + 1);
		const strings = data + length;
		const size = smbiosLe16(t, data + O.Size);
		const installed = size !== 0;
		if (!installed && !options.showEmptySlots) continue;

		const device: FFPhysicalMemoryResult = {
			type: new FFstrbuf(), formFactor: new FFstrbuf(), locator: new FFstrbuf(), vendor: new FFstrbuf(), serial: new FFstrbuf(), partNumber: new FFstrbuf(),
			size: 0n, maxSpeed: 0, runningSpeed: 0, installed, ecc: false,
		};
		result.push(device);

		const totalWidth = smbiosLe16(t, data + O.TotalWidth), dataWidth = smbiosLe16(t, data + O.DataWidth);
		if (installed && totalWidth !== 0xffff && dataWidth !== 0xffff) device.ecc = totalWidth > dataWidth;

		if (installed && size !== 0xffff) {
			if (size === 0x7fff) device.size = BigInt(smbiosLe32(t, data + O.ExtendedSize) & 0x7fffffff) * 1024n * 1024n;
			else if (size & (1 << 15)) device.size = BigInt(size & 0x7fff) * 1024n; // in kB
			else device.size = BigInt(size) * 1024n * 1024n; // in MB
		}

		// https://github.com/fastfetch-cli/fastfetch/issues/1051#issuecomment-2206687345
		const lbank = ffSmbiosLocateString(t, strings, smbiosByte(t, data + O.BankLocator));
		const ldevice = ffSmbiosLocateString(t, strings, smbiosByte(t, data + O.DeviceLocator));
		if (lbank !== null && ldevice !== null) ffStrbufSetF(device.locator, '%s/%s', lbank, ldevice);
		else if (lbank !== null) ffStrbufSetS(device.locator, lbank);
		else if (ldevice !== null) ffStrbufSetS(device.locator, ldevice);

		const formFactor = smbiosByte(t, data + O.FormFactor);
		if (formFactor > 0 && formFactor < formFactorNames.length) ffStrbufSetS(device.formFactor, formFactorNames[formFactor]);
		else ffStrbufSetF(device.formFactor, 'Unknown (%d)', formFactor);

		const memoryType = smbiosByte(t, data + O.MemoryType);
		if (!installed) ffStrbufSetStatic(device.type, 'Empty');
		else if (memoryType > 0 && memoryType < memoryTypeNames.length) ffStrbufSetStatic(device.type, memoryTypeNames[memoryType]);
		else ffStrbufSetF(device.type, 'Unknown (%d)', memoryType);

		if (installed && length > O.Speed) { // 2.3+
			const speed = smbiosLe16(t, data + O.Speed);
			if (speed) device.maxSpeed = speed === 0xffff ? smbiosLe32(t, data + O.ExtendedSpeed) : speed;
			ffStrbufSetStatic(device.vendor, ffSmbiosLocateString(t, strings, smbiosByte(t, data + O.Manufacturer)));
			ffCleanUpSmbiosValue(device.vendor);
			FFPhysicalMemoryUpdateVendorString(device);
			ffStrbufSetStatic(device.serial, ffSmbiosLocateString(t, strings, smbiosByte(t, data + O.SerialNumber)));
			ffCleanUpSmbiosValue(device.serial);
			ffStrbufSetStatic(device.partNumber, ffSmbiosLocateString(t, strings, smbiosByte(t, data + O.PartNumber)));
			ffCleanUpSmbiosValue(device.partNumber);
		}
		if (installed && length > O.ConfiguredMemorySpeed) { // 2.7+
			const configuredSpeed = smbiosLe16(t, data + O.ConfiguredMemorySpeed);
			if (configuredSpeed) device.runningSpeed = configuredSpeed === 0xffff ? smbiosLe32(t, data + O.ExtendedConfiguredSpeed) : configuredSpeed;
		}
	}
	return null;
}
