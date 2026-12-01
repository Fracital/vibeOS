// fastfetch 2.71.0 src/detection/brightness/brightness.h and
// brightness_linux.c, with ffEdidGetName / ffEdidGetVendorAndModel of
// src/common/impl/edidHelper.c. The backlight path is translated. The DDC/CI
// path asks ffConnectDisplayServer for the display count, then opens /dev/i2c-N
// O_RDWR and talks I2C_RDWR ioctls; the Guest has neither a plain open nor
// ioctl, so both stop with a PENDING error.
import type { FF } from '../../common/ff';
import { ffConnectDisplayServer } from '../displayserver/displayserver';
import {
	FFstrbuf, ffStrbufAppendF, ffStrbufAppendNS, ffStrbufAppendS, ffStrbufClear, ffStrbufEnsureEndsWithC, ffStrbufSetS, ffStrbufStartsWithS,
	ffStrbufSubstrAfterFirstC, ffStrbufSubstrAfterLastC, ffStrbufSubstrBefore, ffStrbufSubstrBeforeLastC, ffStrbufToDouble,
} from '../../common/FFstrbuf';
import { ffOpenDeviceErrno, ffOpenDir, ffReadFileBuffer, ffReadFileData, ffRealpath } from '../../common/impl/io_unix';
import { ffCharIsDigit } from '../../common/strutil';
import { isspace, strtol } from '../../common/libc';
import type { FFBrightnessOptions } from '../../modules/brightness/option';

export interface FFBrightnessResult { name: FFstrbuf; min: number; max: number; current: number; builtin: boolean }

export const FF_BRIGHTNESS_DDCCI_SLEEP_SKIP = 0xffffffff;
const FF_I2C_DEVICE_CACHE_MAX = 32;

// common/impl/edidHelper.c
function ffEdidGetVendorAndModel(edid: string, result: FFstrbuf): void {
	const e = (i: number): number => edid.charCodeAt(i);
	ffStrbufAppendF(result, '%c%c%c%04X', ((e(8) >> 2) & 0x1f) + 65 - 1, ((((e(8) & 0x3) << 3) | ((e(9) & 0xe0) >> 5)) + 65 - 1) & 0xff, ((e(9) & 0x1f) + 65 - 1), (e(10) + (e(11) << 8)) >>> 0);
}
function ffEdidGetName(edid: string, name: FFstrbuf): boolean {
	const e = (i: number): number => edid.charCodeAt(i);
	for (let i = 0x36; i < 0x7e; i += 0x12) { // read through descriptor blocks...
		if (e(i) === 0x00 && e(i + 3) === 0xfc) { // not a timing descriptor; Model Name tag
			for (let j = 0; j < 13; j++) {
				if (e(i + 5 + j) === 0x0a) { ffStrbufAppendNS(name, j, edid.slice(i + 5)); return true; }
			}
		}
	}
	// use manufacturer + model number as monitor name
	ffEdidGetVendorAndModel(edid, name);
	return false;
}

function ffBrightnessDdcCachePath(ff: FF): FFstrbuf {
	const path = new FFstrbuf(ff.instance.state.platform.cacheDir.chars);
	ffStrbufEnsureEndsWithC(path, '/');
	ffStrbufAppendS(path, 'fastfetch/brightness/i2c_cache.txt');
	return path;
}

// Try to load cache from file
async function loadCacheFromFile(ff: FF, cache: { devices: number[] }): Promise<boolean> {
	cache.devices = [];
	const cacheDir = ffBrightnessDdcCachePath(ff);
	const cacheContent = new FFstrbuf();
	const valid = false;
	if (await ffReadFileBuffer(ff, cacheDir.chars, cacheContent)) {
		// first number is the count, the rest are device numbers
		const s = cacheContent.chars, end = s.length;
		const [count, next] = strtol(s, 0, 10);
		let ptr = 0;
		if (next !== ptr && count > 0 && count <= FF_I2C_DEVICE_CACHE_MAX) {
			ptr = next;
			// reject truncated or trailing data
			const devices: number[] = [];
			for (; devices.length < count && ptr < end;) {
				const [dev, n] = strtol(s, ptr, 10);
				if (n === ptr || dev < 0 || dev >= 100) break;
				devices.push(dev);
				ptr = n;
			}
			while (ptr < end && isspace(s[ptr])) ++ptr;
			if (devices.length === count && ptr === end) {
				cache.devices = devices;
				// valid = true, then each cached bus must open O_RDWR
				throw Error('PENDING Guest gap: open ("/dev/i2c-N", O_RDWR) in loadCacheFromFile');
			}
		}
	}
	if (!valid) { cache.devices = []; return false; }
	return true;
}

async function scanI2cDevices(ff: FF, _options: FFBrightnessOptions, cache: { devices: number[] }): Promise<boolean> {
	cache.devices = [];
	// a bus whose open () fails is skipped; readDdcCiResponse on an open one
	// needs ioctl (I2C_RDWR) (ffOpenDeviceErrno stops there)
	for (let i = 0; i < 100 && cache.devices.length < FF_I2C_DEVICE_CACHE_MAX; i++) await ffOpenDeviceErrno(ff, '/dev/i2c-' + i);
	return cache.devices.length > 0;
}

async function detectWithDdcciNative(ff: FF, options: FFBrightnessOptions, _result: FFBrightnessResult[]): Promise<string | null> {
	const cache = { devices: [] as number[] };
	if (!(await loadCacheFromFile(ff, cache))) {
		if (!(await scanI2cDevices(ff, options, cache))) return 'No I2C devices found';
	}
	throw Error('PENDING Guest gap: open + ioctl (I2C_RDWR) in detectCachedDevices');
}

async function detectWithBacklight(ff: FF, result: FFBrightnessResult[]): Promise<string | null> {
	// https://www.kernel.org/doc/Documentation/ABI/stable/sysfs-class-backlight
	const backlightDirPath = '/sys/class/backlight/';
	const entries = await ffOpenDir(ff, backlightDirPath);
	if (entries === null) return 'Failed to open `/sys/class/backlight/`';
	const backlightDir = new FFstrbuf(backlightDirPath);
	const backlightDirLength = backlightDir.length;
	const buffer = new FFstrbuf();
	for (const entry of entries) {
		if (entry.name[0] === '.') continue;
		ffStrbufAppendS(backlightDir, entry.name);
		ffStrbufAppendS(backlightDir, '/brightness');
		if (await ffReadFileBuffer(ff, backlightDir.chars, buffer)) {
			const actualBrightness = ffStrbufToDouble(buffer, 0);
			ffStrbufSubstrBefore(backlightDir, backlightDirLength);
			ffStrbufAppendS(backlightDir, entry.name);
			ffStrbufAppendS(backlightDir, '/max_brightness');
			if (await ffReadFileBuffer(ff, backlightDir.chars, buffer)) {
				const brightness: FFBrightnessResult = { name: new FFstrbuf(), min: 0, max: 0, current: 0, builtin: false };
				result.push(brightness);
				ffStrbufSubstrBeforeLastC(backlightDir, '/');
				ffStrbufAppendS(backlightDir, '/device');
				const real = await ffRealpath(ff, backlightDir.chars);
				if (real !== null) {
					brightness.name.chars = real;
					// if we managed to get edid, use it
					ffStrbufAppendS(brightness.name, '/edid');
					const edidData = await ffReadFileData(ff, brightness.name.chars, 128);
					if (edidData !== null && edidData.length === 128) {
						ffStrbufClear(brightness.name);
						ffEdidGetName(edidData, brightness.name);
					} else {
						ffStrbufSubstrBeforeLastC(brightness.name, '/'); // remove "/edid"
						ffStrbufSubstrAfterLastC(brightness.name, '/'); // try getting DRM connector name
						if (ffCharIsDigit(brightness.name.chars[0] ?? '\0')) {
							// PCI address or some unknown path, give up
							ffStrbufSetS(brightness.name, entry.name);
						} else if (ffStrbufStartsWithS(brightness.name, 'card') && ffCharIsDigit(brightness.name.chars[4] ?? '\0')) {
							ffStrbufSubstrAfterFirstC(brightness.name, '-');
						}
					}
				} else ffStrbufSetS(brightness.name, entry.name);
				brightness.max = ffStrbufToDouble(buffer, 0);
				brightness.min = 0;
				brightness.current = actualBrightness;
				brightness.builtin = true;
			}
		}
		ffStrbufSubstrBefore(backlightDir, backlightDirLength);
	}
	return null;
}

export async function ffDetectBrightness(ff: FF, options: FFBrightnessOptions, result: FFBrightnessResult[]): Promise<string | null> {
	await detectWithBacklight(ff, result);
	if (options.ddcciSleep !== FF_BRIGHTNESS_DDCCI_SLEEP_SKIP) {
		const displayServer = await ffConnectDisplayServer(ff);
		if (result.length < displayServer.displays.length) await detectWithDdcciNative(ff, options, result);
	}
	return null;
}
