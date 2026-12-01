// fastfetch 2.71.0 src/detection/gamepad/gamepad.h and gamepad_linux.c. In
// vibeOS /sys/class/input does not exist, so only the opendir error runs.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufInitMove, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffAppendFileBuffer, ffOpenDir, ffReadFileData, DT_DIR, DT_UNKNOWN } from '../../common/impl/io_unix';
import { ffCharIsDigit, ffStrStartsWith } from '../../common/strutil';
import { strtoul } from '../../common/libc';

export interface FFGamepadDevice { serial: FFstrbuf; name: FFstrbuf; battery: number }

async function detectGamepad(ff: FF, devices: FFGamepadDevice[], name: FFstrbuf, base: string): Promise<void> {
	const device: FFGamepadDevice = { serial: new FFstrbuf(), name: new FFstrbuf(), battery: 0 };
	ffStrbufInitMove(device.name, name);
	devices.push(device);
	if (await ffAppendFileBuffer(ff, base + 'uniq', device.serial)) ffStrbufTrimRightSpace(device.serial);
	const psPath = base + 'device/power_supply/';
	const entries = await ffOpenDir(ff, psPath);
	if (entries) {
		for (const entry of entries) {
			if (entry.name[0] === '.' || (entry.type !== DT_DIR && entry.type !== DT_UNKNOWN)) continue;
			const cap = await ffReadFileData(ff, psPath + entry.name + '/capacity', 31);
			if (cap !== null && cap.length > 0) { device.battery = strtoul(cap, 0, 10)[0] & 0xff; break; }
			const lvl = await ffReadFileData(ff, psPath + entry.name + '/capacity_level', 31);
			if (lvl !== null && lvl.length > 0) {
				switch (lvl[0]) {
					case 'C': device.battery = 1; break;
					case 'L': device.battery = 25; break;
					case 'N': device.battery = 50; break;
					case 'H': device.battery = 75; break;
					case 'F': device.battery = 100; break;
				}
			}
		}
	}
}

export async function ffDetectGamepad(ff: FF, devices: FFGamepadDevice[]): Promise<string | null> {
	const entries = await ffOpenDir(ff, '/sys/class/input/');
	if (entries === null) return 'opendir("/sys/class/input/") == nullptr';
	for (const entry of entries) {
		if (!ffStrStartsWith(entry.name, 'js')) continue;
		if (!ffCharIsDigit(entry.name['js'.length])) continue;
		const name = new FFstrbuf();
		if (await ffAppendFileBuffer(ff, '/sys/class/input/' + entry.name + '/device/name', name)) {
			ffStrbufTrimRightSpace(name);
			await detectGamepad(ff, devices, name, '/sys/class/input/' + entry.name + '/device/');
		}
	}
	return null;
}
