// fastfetch 2.71.0 src/detection/poweradapter/poweradapter.h and
// poweradapter_linux.c. The openat/dfd reads are expressed as full-path reads;
// in vibeOS /sys/class/power_supply does not exist, so only the opendir error
// path runs.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufEqualS, ffStrbufSetStatic, ffStrbufToDouble, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffOpenDir, ffReadFileBuffer, ffReadFileData } from '../../common/impl/io_unix';
import { ffStrEquals } from '../../common/strutil';

export interface FFPowerAdapterResult { name: FFstrbuf; description: FFstrbuf; watts: number; manufacturer: FFstrbuf; modelName: FFstrbuf; serial: FFstrbuf }

async function parsePowerAdapter(ff: FF, base: string, id: string, results: FFPowerAdapterResult[]): Promise<void> {
	const tmp = new FFstrbuf();
	const present = await ffReadFileData(ff, base + '/present', 1);
	if (present !== null && present[0] === '0') return;
	if (await ffReadFileBuffer(ff, base + '/type', tmp)) ffStrbufTrimRightSpace(tmp);
	if (!ffStrbufEqualS(tmp, 'Mains')) return;
	if (await ffReadFileBuffer(ff, base + '/scope', tmp)) { ffStrbufTrimRightSpace(tmp); if (ffStrbufEqualS(tmp, 'Device')) return; }
	const online = await ffReadFileData(ff, base + '/online', 1);
	if (!(online !== null && online[0] === '1')) return;
	if (!(await ffReadFileBuffer(ff, base + '/input_power_limit', tmp)) || tmp.length === 0) return;
	const result: FFPowerAdapterResult = { name: new FFstrbuf(), description: new FFstrbuf(), watts: Math.trunc(ffStrbufToDouble(tmp, 0) / 1e6 + 0.5), manufacturer: new FFstrbuf(), modelName: new FFstrbuf(), serial: new FFstrbuf() };
	results.push(result);
	if (await ffReadFileBuffer(ff, base + '/manufacturer', result.manufacturer)) ffStrbufTrimRightSpace(result.manufacturer);
	else if (ffStrEquals(id, 'macsmc-ac')) ffStrbufSetStatic(result.manufacturer, 'Apple Inc.');
	if (await ffReadFileBuffer(ff, base + '/model_name', result.modelName)) ffStrbufTrimRightSpace(result.modelName);
	if (await ffReadFileBuffer(ff, base + '/serial_number', result.serial)) ffStrbufTrimRightSpace(result.serial);
}

export async function ffDetectPowerAdapter(ff: FF, results: FFPowerAdapterResult[]): Promise<string | null> {
	const entries = await ffOpenDir(ff, '/sys/class/power_supply/');
	if (entries === null) return 'opendir("/sys/class/power_supply/") == nullptr';
	for (const entry of entries) {
		if (entry.name[0] === '.') continue;
		await parsePowerAdapter(ff, '/sys/class/power_supply/' + entry.name, entry.name, results);
	}
	return null;
}
