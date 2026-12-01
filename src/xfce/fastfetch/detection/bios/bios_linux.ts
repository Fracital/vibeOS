// fastfetch 2.71.0 src/detection/bios/bios.h and bios_linux.c.
// ffGetSmbiosValue comes from the inlined smbios helper in detection/host.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufSetStatic, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffPathExists, ffReadFileBuffer, FF_PATHTYPE_DIRECTORY, FF_PATHTYPE_FILE } from '../../common/impl/io_unix';
import { ffGetSmbiosValue } from '../host/host_linux';

export interface FFBiosResult { date: FFstrbuf; release: FFstrbuf; vendor: FFstrbuf; version: FFstrbuf; type: FFstrbuf }

export async function ffDetectBios(ff: FF, bios: FFBiosResult): Promise<string | null> {
	if (await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/bios_date', '/sys/class/dmi/id/bios_date', bios.date)) {
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/bios_release', '/sys/class/dmi/id/bios_release', bios.release);
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/bios_vendor', '/sys/class/dmi/id/bios_vendor', bios.vendor);
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/bios_version', '/sys/class/dmi/id/bios_version', bios.version);
	} else if (await ffReadFileBuffer(ff, '/proc/device-tree/chosen/u-boot,version', bios.version)) {
		ffStrbufTrimRight(bios.version, '\0');
		ffStrbufSetStatic(bios.vendor, 'U-Boot');
	}

	if (await ffPathExists(ff, '/sys/firmware/efi/', FF_PATHTYPE_DIRECTORY) || await ffPathExists(ff, '/sys/firmware/acpi/tables/UEFI', FF_PATHTYPE_FILE)) ffStrbufSetStatic(bios.type, 'UEFI');
	else ffStrbufSetStatic(bios.type, 'BIOS');
	return null;
}
