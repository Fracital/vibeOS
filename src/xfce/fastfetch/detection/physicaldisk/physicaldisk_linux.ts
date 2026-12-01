// fastfetch 2.71.0 src/detection/physicaldisk/physicaldisk.h and
// physicaldisk_linux.c. openat (dfd, NAME, O_PATH | O_DIRECTORY) is a stat of
// the full path; the relative reads are full-path reads.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendF, ffStrbufInitMove, ffStrbufSetS, ffStrbufSetStatic, ffStrbufStartsWith, ffStrbufTrimRightSpace, ffStrbufTrimSpace } from '../../common/FFstrbuf';
import { ffAppendFileBuffer, ffOpenDir, ffReadFileBuffer, ffReadFileData, ffRealpath, F_OK, S_ISDIR } from '../../common/impl/io_unix';
import { ffStrStartsWith } from '../../common/strutil';
import { cstr, sprintf, strtod, strtoull } from '../../common/libc';
import { DBL_MAX } from '../../common/percent';
import {
	FF_PHYSICALDISK_TYPE_FIXED, FF_PHYSICALDISK_TYPE_HDD, FF_PHYSICALDISK_TYPE_NONE, FF_PHYSICALDISK_TYPE_READONLY, FF_PHYSICALDISK_TYPE_READWRITE,
	FF_PHYSICALDISK_TYPE_REMOVABLE, FF_PHYSICALDISK_TYPE_SSD, FF_PHYSICALDISK_TYPE_UNUSED, FF_PHYSICALDISK_TYPE_VIRTUAL, type FFPhysicalDiskOptions,
} from '../../modules/physicaldisk/option';
import { scanDecimal } from '../diskio/diskio';

export const FF_PHYSICALDISK_TEMP_UNSET = -DBL_MAX;

export interface FFPhysicalDiskResult {
	name: FFstrbuf; interconnect: FFstrbuf; serial: FFstrbuf; devPath: FFstrbuf; revision: FFstrbuf;
	type: number; size: bigint; temperature: number;
}

async function isDir(ff: FF, path: string): Promise<boolean> {
	const st = await ff.guest.stat(path);
	return st !== null && S_ISDIR(st.mode);
}

async function detectNvmeTemp(ff: FF, devDir: string): Promise<number> {
	for (let c = 0; c <= 9; c++) { // hopefully there's only one digit
		const data = await ffReadFileData(ff, devDir + '/hwmon' + c + '/temp1_input', 64);
		if (data !== null && data.length > 0) {
			const temp = strtod(cstr(data))[0];
			return temp > 0 && temp < 10000000 /*VMware*/ ? temp / 1000 : FF_PHYSICALDISK_TEMP_UNSET;
		}
	}
	return FF_PHYSICALDISK_TEMP_UNSET;
}

async function parsePhysicalDisk(ff: FF, dir: string, devName: string, options: FFPhysicalDiskOptions, result: FFPhysicalDiskResult[]): Promise<void> {
	let size = 0n;
	{
		const blkSize = await ffReadFileData(ff, dir + '/size', 32 - 1);
		if (blkSize !== null && blkSize.length > 0) size = BigInt.asUintN(64, strtoull(cstr(blkSize), 0, 10)[0] * 512n);
	}

	let type = FF_PHYSICALDISK_TYPE_NONE;
	if (size === 0n) {
		if (options.hideType & FF_PHYSICALDISK_TYPE_UNUSED) return;
		type |= FF_PHYSICALDISK_TYPE_UNUSED;
	}

	const devDir = dir + '/device';
	const hasDev = await isDir(ff, devDir);
	if (!hasDev) {
		if (options.hideType & FF_PHYSICALDISK_TYPE_VIRTUAL) return;
		type |= FF_PHYSICALDISK_TYPE_VIRTUAL;
	}

	const name = new FFstrbuf();
	if (hasDev) {
		if (await ffAppendFileBuffer(ff, devDir + '/vendor', name)) {
			ffStrbufTrimRightSpace(name);
			if (name.length > 0) ffStrbufAppendC(name, ' ');
		}
		await ffAppendFileBuffer(ff, devDir + '/model', name);
		ffStrbufTrimRightSpace(name);
		if (name.length === 0) ffStrbufSetS(name, devName);
		if (ffStrStartsWith(devName, 'nvme')) {
			// sscanf (devName, "nvme%dn%d")
			const a = scanDecimal(devName, 4);
			const b = a && devName[a[1]] === 'n' ? scanDecimal(devName, a[1] + 1) : null;
			if (a && b) {
				const devid = Number(BigInt.asIntN(32, a[0])), nsid = Number(BigInt.asIntN(32, b[0]));
				let multiNs = nsid > 1;
				if (!multiNs) multiNs = await ff.guest.access(sprintf('/dev/nvme%dn2', devid).slice(0, 31), F_OK);
				// In Asahi Linux, there are multiple namespaces for the same NVMe drive.
				if (multiNs) ffStrbufAppendF(name, ' - %d', nsid);
			}
		}
		if (options.namePrefix.length && !ffStrbufStartsWith(name, options.namePrefix)) return;
	} else ffStrbufSetS(name, devName);

	const device: FFPhysicalDiskResult = {
		name: new FFstrbuf(), devPath: new FFstrbuf(sprintf('/dev/%s', devName)), serial: new FFstrbuf(), revision: new FFstrbuf(), interconnect: new FFstrbuf(),
		type, size, temperature: FF_PHYSICALDISK_TEMP_UNSET,
	};
	result.push(device);
	ffStrbufInitMove(device.name, name);

	let isVirtio = false;
	if (hasDev) {
		if (ffStrStartsWith(devName, 'nvme')) ffStrbufSetStatic(device.interconnect, 'NVMe');
		else if (ffStrStartsWith(devName, 'mmcblk')) ffStrbufSetStatic(device.interconnect, 'MMC');
		else {
			// snprintf into char[64]
			const pathSysDeviceLink = sprintf('/sys/block/%s/device', devName).slice(0, 63);
			const pathSysDeviceReal = await ffRealpath(ff, pathSysDeviceLink);
			if (pathSysDeviceReal !== null) {
				if (pathSysDeviceReal.includes('/usb')) ffStrbufSetStatic(device.interconnect, 'USB');
				else if (pathSysDeviceReal.includes('/ata')) ffStrbufSetStatic(device.interconnect, 'ATA');
				else if (pathSysDeviceReal.includes('/scsi')) ffStrbufSetStatic(device.interconnect, 'SCSI');
				else if (pathSysDeviceReal.includes('/nvme')) ffStrbufSetStatic(device.interconnect, 'NVMe');
				else if (pathSysDeviceReal.includes('/virtio')) {
					ffStrbufSetStatic(device.interconnect, 'VirtIO');
					isVirtio = true; // VirtIO devices are virtual, but we still want to report it
				} else if (await ffAppendFileBuffer(ff, devDir + '/transport', device.interconnect)) ffStrbufTrimRightSpace(device.interconnect);
			}
		}
	} else ffStrbufSetStatic(device.interconnect, 'Virtual');

	if (hasDev && !isVirtio) {
		const isRotationalChar = await ffReadFileData(ff, dir + '/queue/rotational', 1);
		if (isRotationalChar !== null && isRotationalChar.length > 0) device.type |= isRotationalChar === '1' ? FF_PHYSICALDISK_TYPE_HDD : FF_PHYSICALDISK_TYPE_SSD;
		if (await ffReadFileBuffer(ff, devDir + '/serial', device.serial)) ffStrbufTrimSpace(device.serial);
		if (await ffReadFileBuffer(ff, devDir + '/firmware_rev', device.revision) || await ffReadFileBuffer(ff, devDir + '/rev', device.revision)) ffStrbufTrimRightSpace(device.revision);
		if (options.temp) device.temperature = await detectNvmeTemp(ff, devDir);
	}
	{
		const removableChar = await ffReadFileData(ff, dir + '/removable', 1);
		if (removableChar !== null && removableChar.length > 0) device.type |= removableChar === '1' ? FF_PHYSICALDISK_TYPE_REMOVABLE : FF_PHYSICALDISK_TYPE_FIXED;
	}
	{
		const roChar = await ffReadFileData(ff, dir + '/ro', 1);
		if (roChar !== null && roChar.length > 0) device.type |= roChar === '1' ? FF_PHYSICALDISK_TYPE_READONLY : FF_PHYSICALDISK_TYPE_READWRITE;
	}
}

export async function ffDetectPhysicalDisk(ff: FF, result: FFPhysicalDiskResult[], options: FFPhysicalDiskOptions): Promise<string | null> {
	const entries = await ffOpenDir(ff, '/sys/block/');
	if (entries === null) return 'opendir("/sys/block/") == nullptr';
	for (const entry of entries) {
		const devName = entry.name;
		if (devName[0] === '.') continue;
		const dir = '/sys/block/' + devName;
		if (await isDir(ff, dir)) await parsePhysicalDisk(ff, dir, devName, options, result);
	}
	return null;
}
