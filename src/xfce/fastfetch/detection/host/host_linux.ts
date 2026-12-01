// fastfetch 2.71.0 src/detection/host/host.h and host_linux.c. The x86_64
// ffHostDetectMac and the aarch64 Asahi branch are not compiled on wasm32.
// ffGetSmbiosValue / ffIsSmbiosValueSet (src/common/impl/smbios.c, __linux__)
// are inlined here because the port cannot add files under common/.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendF, ffStrbufClear, ffStrbufPrependS, ffStrbufSetS, ffStrbufSetStatic, ffStrbufStartsWithIgnCaseS, ffStrbufStartsWithS, ffStrbufSubstrBeforeFirstC, ffStrbufIgnCaseEqualS, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffReadFileData } from '../../common/impl/io_unix';
import { ffProcessAppendStdOut } from '../../common/impl/processing_linux';

export interface FFHostResult {
	family: FFstrbuf; name: FFstrbuf; version: FFstrbuf; sku: FFstrbuf; serial: FFstrbuf; uuid: FFstrbuf; vendor: FFstrbuf;
}

// ffIsSmbiosValueSet: trims the value, then reports whether it is a real O.E.M. value
export function ffIsSmbiosValueSet(value: FFstrbuf): boolean {
	ffStrbufTrimRightSpace(value);
	if (value.length === 0) return false;
	for (const s of ['To be filled', 'To be set', 'OEM', 'O.E.M.', 'System Product', 'Unknown Product']) if (ffStrbufStartsWithIgnCaseS(value, s)) return false;
	for (const s of ['None', 'System Name', 'System Version', 'System SKU#', 'Default string', 'Undefined', 'Not Specified', 'Not Applicable', 'Not Defined', 'Not Available', 'INVALID', 'Type1ProductConfigId', 'TBD by OEM', 'No Enclosure', 'Chassis Version', 'All Series', 'N/A', 'Unknown', 'Standard']) if (ffStrbufIgnCaseEqualS(value, s)) return false;
	let zero = ffStrbufStartsWithS(value, '0x0');
	if (zero) for (let i = 2; i < value.length; i++) { if (value.chars[i] !== '0') { zero = false; break; } }
	return !zero;
}
// ffGetSmbiosValue (__linux__): the /sys/devices value, else the /sys/class value
export async function ffGetSmbiosValue(ff: FF, devicesPath: string, classPath: string, buffer: FFstrbuf): Promise<boolean> {
	let data = await ffReadFileData(ff, devicesPath, 127);
	if (data !== null && data.length > 0) { buffer.chars = data; ffStrbufTrimRightSpace(buffer); if (ffIsSmbiosValueSet(buffer)) return true; }
	data = await ffReadFileData(ff, classPath, 127);
	if (data !== null && data.length > 0) { buffer.chars = data; ffStrbufTrimRightSpace(buffer); if (ffIsSmbiosValueSet(buffer)) return true; }
	ffStrbufClear(buffer);
	return false;
}

export async function ffDetectHost(ff: FF, host: FFHostResult): Promise<string | null> {
	const productName = await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/product_name', '/sys/class/dmi/id/product_name', host.name);
	const productFamily = await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/product_family', '/sys/class/dmi/id/product_family', host.family);
	if (productName || productFamily) {
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/product_version', '/sys/class/dmi/id/product_version', host.version);
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/product_sku', '/sys/class/dmi/id/product_sku', host.sku);
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/product_serial', '/sys/class/dmi/id/product_serial', host.serial);
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/sys_vendor', '/sys/class/dmi/id/sys_vendor', host.vendor);
		// KVM/Qemu virtual machine
		if (ffStrbufStartsWithS(host.name, 'Standard PC')) ffStrbufPrependS(host.name, 'KVM/QEMU ');
	} else {
		await getHostProductFamily(ff, host.family);
		await getHostProductName(ff, host.name);
		await getHostSerialNumber(ff, host.serial);
		await getHostVendor(ff, host.vendor);
	}

	if (host.family.length === 0 && host.name.length === 0) {
		const wslDistroName = ff.guest.env.WSL_DISTRO_NAME;
		if (wslDistroName !== undefined || ff.guest.env.WSL_DISTRO !== undefined || ff.guest.env.WSL_INTEROP !== undefined) {
			ffStrbufSetStatic(host.name, 'Windows Subsystem for Linux');
			if (wslDistroName !== undefined) ffStrbufAppendF(host.name, ' - %s', wslDistroName);
			ffStrbufSetStatic(host.family, 'WSL');
			ffStrbufSetStatic(host.vendor, 'Microsoft Corporation');
			if (ff.instance.config.general.detectVersion) await ffProcessAppendStdOut(ff, host.version, ['wslinfo', '--wsl-version', '-n']);
		} else if (ffStrbufStartsWithS(ff.instance.state.platform.sysinfo.version, 'FreeBSD ')) {
			ffStrbufSetStatic(host.name, 'Linux Binary Compatibility on FreeBSD');
			ffStrbufSetStatic(host.family, 'FreeBSD');
			ffStrbufSetStatic(host.vendor, 'FreeBSD Foundation');
			if (ff.instance.config.general.detectVersion) {
				ffStrbufSetS(host.version, ff.instance.state.platform.sysinfo.version.chars.slice('FreeBSD '.length));
				ffStrbufSubstrBeforeFirstC(host.version, ' ');
			}
		}
	}
	return null;
}

// the devicetree fallbacks, used when no DMI product is set
async function readDeviceTree(ff: FF, path: string, out: FFstrbuf): Promise<boolean> {
	const data = await ff.guest.readFile(path);
	if (data === null) return false;
	out.chars = data;
	return true;
}
async function getHostProductName(ff: FF, name: FFstrbuf): Promise<boolean> {
	if (await readDeviceTree(ff, '/sys/firmware/devicetree/base/model', name) || await readDeviceTree(ff, '/sys/firmware/devicetree/base/banner-name', name)) {
		trimRightNul(name);
		return true;
	}
	if (await readDeviceTree(ff, '/tmp/sysinfo/model', name)) {
		ffStrbufTrimRightSpace(name);
		trimRightNul(name);
		if (ffIsSmbiosValueSet(name)) return true;
	}
	return false;
}
async function getHostSerialNumber(ff: FF, serial: FFstrbuf): Promise<boolean> {
	if (await readDeviceTree(ff, '/sys/firmware/devicetree/base/smbios/smbios/system/serial', serial) || await readDeviceTree(ff, '/sys/firmware/devicetree/base/serial-number', serial)) { trimRightNul(serial); return true; }
	return false;
}
async function getHostProductFamily(ff: FF, family: FFstrbuf): Promise<boolean> {
	if (await readDeviceTree(ff, '/sys/firmware/devicetree/base/smbios/smbios/system/family', family) || await readDeviceTree(ff, '/sys/firmware/devicetree/base/smbios/smbios/system/product', family)) { trimRightNul(family); return true; }
	return false;
}
async function getHostVendor(ff: FF, vendor: FFstrbuf): Promise<boolean> {
	if (await readDeviceTree(ff, '/sys/firmware/devicetree/base/smbios/smbios/system/manufacturer', vendor)) { trimRightNul(vendor); return true; }
	return false;
}
function trimRightNul(sb: FFstrbuf): void { let n = sb.length; while (n > 0 && sb.chars[n - 1] === '\0') n--; sb.chars = sb.chars.slice(0, n); }
