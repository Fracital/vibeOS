// fastfetch 2.71.0 src/detection/mouse/mouse.h and mouse_linux.c. In vibeOS
// /sys/class/input does not exist, so only the opendir error runs.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufInitMove, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffAppendFileBuffer, ffOpenDir } from '../../common/impl/io_unix';
import { ffCharIsDigit, ffStrStartsWith } from '../../common/strutil';

export interface FFMouseDevice { name: FFstrbuf; serial: FFstrbuf }

export async function ffDetectMouse(ff: FF, devices: FFMouseDevice[]): Promise<string | null> {
	const entries = await ffOpenDir(ff, '/sys/class/input/');
	if (entries === null) return 'opendir("/sys/class/input/") == nullptr';
	for (const entry of entries) {
		if (!ffStrStartsWith(entry.name, 'mouse')) continue;
		if (!ffCharIsDigit(entry.name['mouse'.length] ?? '\0')) continue;
		const name = new FFstrbuf();
		if (await ffAppendFileBuffer(ff, '/sys/class/input/' + entry.name + '/device/name', name)) {
			ffStrbufTrimRightSpace(name);
			const device: FFMouseDevice = { name: new FFstrbuf(), serial: new FFstrbuf() };
			ffStrbufInitMove(device.name, name);
			devices.push(device);
			if (await ffAppendFileBuffer(ff, '/sys/class/input/' + entry.name + '/device/uniq', device.serial)) ffStrbufTrimRightSpace(device.serial);
		}
	}
	return null;
}
