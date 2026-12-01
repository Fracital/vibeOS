// fastfetch 2.71.0 src/detection/battery/battery.h and battery_linux.c. The
// openat/dfd reads are expressed as full-path reads (the Guest has no openat);
// in vibeOS /sys/class/power_supply does not exist, so only the opendir error
// path runs.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufEqualS, ffStrbufSetF, ffStrbufSetStatic, ffStrbufToDouble, ffStrbufToSInt, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffOpenDir, ffReadFileBuffer, ffReadFileData } from '../../common/impl/io_unix';
import { ffStrEquals } from '../../common/strutil';
import { sprintf } from '../../common/libc';
import { DBL_MAX } from '../../common/percent';
import type { FFBatteryOptions } from '../../modules/battery/battery';

export const FF_BATTERY_TEMP_UNSET = -DBL_MAX;
export const FF_BATTERY_STATUS_NONE = 0;
export const FF_BATTERY_STATUS_UNKNOWN = 1 << 0;
export const FF_BATTERY_STATUS_AC_CONNECTED = 1 << 1;
export const FF_BATTERY_STATUS_USB_CONNECTED = 1 << 2;
export const FF_BATTERY_STATUS_WIRELESS_CONNECTED = 1 << 3;
export const FF_BATTERY_STATUS_CHARGING = 1 << 4;
export const FF_BATTERY_STATUS_DISCHARGING = 1 << 5;
export const FF_BATTERY_STATUS_CRITICAL = 1 << 6;

export interface FFBatteryResult {
	manufacturer: FFstrbuf; manufactureDate: FFstrbuf; modelName: FFstrbuf; technology: FFstrbuf; serial: FFstrbuf;
	status: number; capacity: number; temperature: number; cycleCount: number; timeRemaining: number;
}

async function readRel(ff: FF, base: string, name: string, buffer: FFstrbuf): Promise<boolean> {
	return await ffReadFileBuffer(ff, base + '/' + name, buffer);
}

async function parseBattery(ff: FF, base: string, id: string, options: FFBatteryOptions, results: FFBatteryResult[], ac: { connected: boolean }): Promise<boolean> {
	const tmp = new FFstrbuf();
	const present = await ffReadFileData(ff, base + '/present', 1);
	if (present !== null && present[0] === '0') return false;
	if (!(await readRel(ff, base, 'type', tmp))) return false;
	ffStrbufTrimRightSpace(tmp);
	if (ffStrbufEqualS(tmp, 'Mains')) {
		if (ac.connected) return false;
		const online = await ffReadFileData(ff, base + '/online', 1);
		if (online !== null && online.length === 1 && online[0] === '1') ac.connected = true;
		return false;
	} else if (!ffStrbufEqualS(tmp, 'Battery')) return false;

	if (await readRel(ff, base, 'scope', tmp)) {
		ffStrbufTrimRightSpace(tmp);
		if (ffStrbufEqualS(tmp, 'Device')) return false;
	}
	if (!(await readRel(ff, base, 'capacity', tmp))) return false;

	const result: FFBatteryResult = {
		manufacturer: new FFstrbuf(), modelName: new FFstrbuf(), technology: new FFstrbuf(), serial: new FFstrbuf(), manufactureDate: new FFstrbuf(),
		status: FF_BATTERY_STATUS_NONE, capacity: ffStrbufToDouble(tmp, 0), cycleCount: 0, temperature: FF_BATTERY_TEMP_UNSET, timeRemaining: -1,
	};
	results.push(result);

	if (await readRel(ff, base, 'manufacturer', result.manufacturer)) ffStrbufTrimRightSpace(result.manufacturer);
	else if (ffStrEquals(id, 'macsmc-battery')) ffStrbufSetStatic(result.manufacturer, 'Apple Inc.');
	if (await readRel(ff, base, 'model_name', result.modelName)) ffStrbufTrimRightSpace(result.modelName);
	if (await readRel(ff, base, 'technology', result.technology)) ffStrbufTrimRightSpace(result.technology);
	if (await readRel(ff, base, 'status', tmp)) ffStrbufTrimRightSpace(tmp);

	if (ffStrbufEqualS(tmp, 'Discharging')) {
		result.status |= FF_BATTERY_STATUS_DISCHARGING;
		const now = new FFstrbuf();
		if (await readRel(ff, base, 'time_to_empty_now', now)) result.timeRemaining = Number(BigInt.asIntN(32, ffStrbufToSInt(now, 0)));
		else if (await readRel(ff, base, 'charge_now', now)) {
			const chargeNow = ffStrbufToSInt(now, 0);
			if (chargeNow > 0n && await readRel(ff, base, 'current_now', now)) {
				let currentNow = ffStrbufToSInt(now, -(1n << 63n));
				if (currentNow < 0n) currentNow = -currentNow;
				if (currentNow > 0n) result.timeRemaining = Number(BigInt.asIntN(32, (chargeNow * 3600n) / currentNow));
			}
		}
	} else if (ffStrbufEqualS(tmp, 'Charging')) result.status |= FF_BATTERY_STATUS_CHARGING;
	else if (ffStrbufEqualS(tmp, 'Unknown')) result.status |= FF_BATTERY_STATUS_UNKNOWN;

	if (await readRel(ff, base, 'capacity_level', tmp)) { ffStrbufTrimRightSpace(tmp); if (ffStrbufEqualS(tmp, 'Critical')) result.status |= FF_BATTERY_STATUS_CRITICAL; }
	if (await readRel(ff, base, 'serial_number', result.serial)) ffStrbufTrimRightSpace(result.serial);
	if (await readRel(ff, base, 'cycle_count', tmp)) { const c = ffStrbufToSInt(tmp, 0); result.cycleCount = c < 0n || c > 0xffffffffn ? 0 : Number(c); }
	if (await readRel(ff, base, 'manufacture_year', tmp)) {
		const year = Number(BigInt.asIntN(32, ffStrbufToSInt(tmp, 0)));
		if (year > 0 && await readRel(ff, base, 'manufacture_month', tmp)) {
			const month = Number(BigInt.asIntN(32, ffStrbufToSInt(tmp, 0)));
			if (month > 0 && await readRel(ff, base, 'manufacture_day', tmp)) {
				const day = Number(BigInt.asIntN(32, ffStrbufToSInt(tmp, 0)));
				if (day > 0) ffStrbufSetF(result.manufactureDate, '%.4d-%.2d-%.2d', year, month, day);
			}
		}
	}
	if (options.temp && await readRel(ff, base, 'temp', tmp)) {
		result.temperature = ffStrbufToDouble(tmp, FF_BATTERY_TEMP_UNSET);
		if (result.temperature !== FF_BATTERY_TEMP_UNSET) result.temperature /= 10;
	}
	return true;
}

export async function ffDetectBattery(ff: FF, options: FFBatteryOptions, results: FFBatteryResult[]): Promise<string | null> {
	const entries = await ffOpenDir(ff, '/sys/class/power_supply/');
	if (entries === null) return 'opendir("/sys/class/power_supply/") == nullptr';
	const ac = { connected: false };
	for (const entry of entries) {
		if (entry.name[0] === '.') continue;
		await parseBattery(ff, '/sys/class/power_supply/' + entry.name, entry.name, options, results, ac);
	}
	if (ac.connected) for (const batt of results) batt.status |= FF_BATTERY_STATUS_AC_CONNECTED;
	return null;
}
