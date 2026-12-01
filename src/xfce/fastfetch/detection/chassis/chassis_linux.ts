// fastfetch 2.71.0 src/detection/chassis/chassis_linux.c.
// ffGetSmbiosValue comes from the inlined smbios helper in detection/host.
import type { FF } from '../../common/ff';
import { ffStrbufSetStatic, ffStrbufToUInt, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffReadFileBuffer, ffReadFileData } from '../../common/impl/io_unix';
import { toupper } from '../../common/libc';
import { binaryToBytes } from '../../common/libc';
import { ffGetSmbiosValue } from '../host/host_linux';
import { ffChassisTypeToString, type FFChassisResult } from './chassis';

export async function ffDetectChassis(ff: FF, result: FFChassisResult): Promise<string | null> {
	if (await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/chassis_type', '/sys/class/dmi/id/chassis_type', result.type)) {
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/chassis_serial', '/sys/class/dmi/id/chassis_serial', result.serial);
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/chassis_vendor', '/sys/class/dmi/id/chassis_vendor', result.vendor);
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/chassis_version', '/sys/class/dmi/id/chassis_version', result.version);
		if (result.type.length) {
			const typeStr = ffChassisTypeToString(Number(ffStrbufToUInt(result.type, 9999)) >>> 0);
			if (typeStr) ffStrbufSetStatic(result.type, typeStr);
		}
	} else {
		// Available on Asahi Linux (big endian 32 bit chassis-type)
		const data = await ffReadFileData(ff, '/sys/firmware/devicetree/base/smbios/smbios/chassis/chassis-type', 4);
		if (data !== null && data.length >= 4) {
			const b = binaryToBytes(data);
			const chassisType = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
			const typeStr = ffChassisTypeToString(chassisType);
			if (typeStr) ffStrbufSetStatic(result.type, typeStr);
			if (await ffReadFileBuffer(ff, '/sys/firmware/devicetree/base/smbios/smbios/chassis/manufacturer', result.vendor) && result.vendor.length > 0) ffStrbufTrimRight(result.vendor, '\0');
		} else if (await ffReadFileBuffer(ff, '/sys/firmware/devicetree/base/chassis-type', result.type) && result.type.length > 0) {
			ffStrbufTrimRight(result.type, '\0');
			result.type.chars = toupper(result.type.chars[0]) + result.type.chars.slice(1);
		}
	}
	return null;
}
