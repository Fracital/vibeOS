// fastfetch 2.71.0 src/modules/disk/disk.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendJsonVal, ffStrbufAppendS, ffStrbufClear, ffStrbufEqualS, ffStrbufSetF, ffStrbufSetJsonVal, ffStrbufStartsWithS, ffStrbufSubstrBefore, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffSizeAppendNum } from '../../common/impl/size';
import { ffTimeGetAge, ffTimeGetNow, ffTimeToFullStr, ffTimeToShortStr } from '../../common/impl/time';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, type FFPercentageModuleConfig, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_is_str, yyjson_is_arr, yyjson_arr_items, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_obj, yyjson_mut_arr_add_obj, yyjson_mut_arr_add_str, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_null, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_strcpy, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import {
	ffDetectDisks, type FFDisk, FF_DISK_FOLDER_SEPARATOR, FF_DISK_CALC_TYPE_AVAILABLE, FF_DISK_CALC_TYPE_FREE, FF_DISK_VOLUME_TYPE_EXTERNAL_BIT, FF_DISK_VOLUME_TYPE_HIDDEN_BIT,
	FF_DISK_VOLUME_TYPE_READONLY_BIT, FF_DISK_VOLUME_TYPE_REGULAR_BIT, FF_DISK_VOLUME_TYPE_SUBVOLUME_BIT, FF_DISK_VOLUME_TYPE_UNKNOWN_BIT,
} from '../../detection/disk/disk_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFDiskOptions {
	moduleArgs: FFModuleArgs; folders: FFstrbuf; hideFolders: FFstrbuf; hideFS: FFstrbuf;
	showTypes: number; calcType: number; percent: FFPercentageModuleConfig;
}

function printDisk(ff: FF, options: FFDiskOptions, disk: FFDisk, index: number): void {
	const name = ffModuleDisplayName(ff, ffDiskModuleInfo);
	const key = new FFstrbuf();
	const bytesUsed = BigInt.asUintN(64, disk.bytesTotal - disk.bytesFree);
	if (options.moduleArgs.key.length === 0) ffStrbufSetF(key, '%s (%s)', name, disk.mountpoint.chars);
	else {
		const mountpointLink = new FFstrbuf();
		const nameLink = new FFstrbuf();
		const env = ff.guest.env;
		if (env.WSL_DISTRO_NAME !== undefined && env.WT_SESSION !== undefined) {
			if (ffStrbufEqualS(disk.filesystem, '9p') && ffStrbufStartsWithS(disk.mountpoint, '/mnt/')) {
				ffStrbufSetF(mountpointLink, '\x1b]8;;file:///%c:/\x1b\\%s\x1b]8;;\x1b\\', disk.mountpoint.chars.charCodeAt(5), disk.mountpoint.chars);
				ffStrbufSetF(nameLink, '\x1b]8;;file:///%c:/\x1b\\%s\x1b]8;;\x1b\\', disk.mountpoint.chars.charCodeAt(5), disk.name.chars);
			} else {
				ffStrbufSetF(mountpointLink, '\x1b]8;;file:////wsl.localhost/%s%s\x1b\\%s\x1b]8;;\x1b\\', env.WSL_DISTRO_NAME, disk.mountpoint.chars, disk.mountpoint.chars);
				ffStrbufSetF(nameLink, '\x1b]8;;file:////wsl.localhost/%s%s\x1b\\%s\x1b]8;;\x1b\\', env.WSL_DISTRO_NAME, disk.mountpoint.chars, disk.name.chars);
			}
		} else {
			ffStrbufSetF(mountpointLink, '\x1b]8;;file://%s\x1b\\%s\x1b]8;;\x1b\\', disk.mountpoint.chars, disk.mountpoint.chars);
			ffStrbufSetF(nameLink, '\x1b]8;;file://%s\x1b\\%s\x1b]8;;\x1b\\', disk.mountpoint.chars, disk.name.chars);
		}
		ffParseFormatString(ff, key, options.moduleArgs.key, [
			FF_ARG.sb(disk.mountpoint, 'mountpoint'), FF_ARG.sb(disk.name, 'name'), FF_ARG.sb(disk.mountFrom, 'mount-from'),
			FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.uint(index, 'index'), FF_ARG.sb(disk.filesystem, 'filesystem'),
			FF_ARG.sb(mountpointLink, 'mountpoint-link'), FF_ARG.sb(nameLink, 'name-link'), FF_ARG.str(name, 'module-name'),
		]);
	}
	const usedPretty = new FFstrbuf();
	ffSizeAppendNum(ff, bytesUsed, usedPretty);
	const totalPretty = new FFstrbuf();
	ffSizeAppendNum(ff, disk.bytesTotal, totalPretty);
	const bytesPercentage = disk.bytesTotal > 0n ? Number(bytesUsed) / Number(disk.bytesTotal) * 100.0 : 0;
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;

	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
		const str = new FFstrbuf();
		if (disk.bytesTotal > 0n) {
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) {
				ffPercentAppendBar(ff, str, bytesPercentage, options.percent, options.moduleArgs);
				ffStrbufAppendC(str, ' ');
			}
			if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) ffStrbufAppendF(str, '%s / %s ', usedPretty.chars, totalPretty.chars);
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) {
				ffPercentAppendNum(ff, str, bytesPercentage, options.percent, str.length > 0, options.moduleArgs);
				ffStrbufAppendC(str, ' ');
			}
		} else ffStrbufAppendS(str, 'Unknown ');
		if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) {
			if (disk.filesystem.length) ffStrbufAppendF(str, '- %s ', disk.filesystem.chars);
			ffStrbufAppendC(str, '[');
			if (disk.type & FF_DISK_VOLUME_TYPE_EXTERNAL_BIT) ffStrbufAppendS(str, 'External, ');
			if (disk.type & FF_DISK_VOLUME_TYPE_SUBVOLUME_BIT) ffStrbufAppendS(str, 'Subvolume, ');
			if (disk.type & FF_DISK_VOLUME_TYPE_HIDDEN_BIT) ffStrbufAppendS(str, 'Hidden, ');
			if (disk.type & FF_DISK_VOLUME_TYPE_READONLY_BIT) ffStrbufAppendS(str, 'Read-only, ');
			if (str.chars[str.length - 1] === '[') ffStrbufSubstrBefore(str, str.length - 1);
			else {
				ffStrbufTrimRight(str, ' ');
				str.chars = str.chars.slice(0, -1) + ']';
			}
		}
		ffStrbufTrimRight(str, ' ');
		ffStrbufPutTo(ff, str);
	} else {
		const bytesPercentageNum = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, bytesPercentageNum, bytesPercentage, options.percent, false, options.moduleArgs);
		const bytesPercentageBar = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, bytesPercentageBar, bytesPercentage, options.percent, options.moduleArgs);
		const filesPercentage = disk.filesTotal > 0 ? (disk.filesUsed / disk.filesTotal) * 100.0 : 0;
		const filesPercentageNum = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, filesPercentageNum, filesPercentage, options.percent, false, options.moduleArgs);
		const filesPercentageBar = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, filesPercentageBar, filesPercentage, options.percent, options.moduleArgs);
		const isExternal = !!(disk.type & FF_DISK_VOLUME_TYPE_EXTERNAL_BIT);
		const isHidden = !!(disk.type & FF_DISK_VOLUME_TYPE_HIDDEN_BIT);
		const isReadOnly = !!(disk.type & FF_DISK_VOLUME_TYPE_READONLY_BIT);
		const freePretty = new FFstrbuf();
		ffSizeAppendNum(ff, disk.bytesFree, freePretty);

		const now = ffTimeGetNow(ff);
		let duration = now - disk.createTime;
		const milliseconds = duration % 1000;
		duration = Math.floor(duration / 1000);
		const seconds = duration % 60;
		duration = Math.floor(duration / 60);
		const minutes = duration % 60;
		duration = Math.floor(duration / 60);
		const hours = duration % 24;
		duration = Math.floor(duration / 24);
		const days = duration;
		const age = ffTimeGetAge(ff, disk.createTime, now);
		ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
			FF_ARG.sb(usedPretty, 'size-used'), FF_ARG.sb(totalPretty, 'size-total'), FF_ARG.sb(bytesPercentageNum, 'size-percentage'),
			FF_ARG.uint(disk.filesUsed, 'files-used'), FF_ARG.uint(disk.filesTotal, 'files-total'), FF_ARG.sb(filesPercentageNum, 'files-percentage'),
			FF_ARG.bool(isExternal, 'is-external'), FF_ARG.bool(isHidden, 'is-hidden'), FF_ARG.sb(disk.filesystem, 'filesystem'), FF_ARG.sb(disk.name, 'name'),
			FF_ARG.bool(isReadOnly, 'is-readonly'), FF_ARG.str(ffTimeToShortStr(ff, disk.createTime), 'create-time'),
			FF_ARG.sb(bytesPercentageBar, 'size-percentage-bar'), FF_ARG.sb(filesPercentageBar, 'files-percentage-bar'),
			FF_ARG.uint(days, 'days'), FF_ARG.uint(hours, 'hours'), FF_ARG.uint(minutes, 'minutes'), FF_ARG.uint(seconds, 'seconds'), FF_ARG.uint(milliseconds, 'milliseconds'),
			FF_ARG.sb(disk.mountpoint, 'mountpoint'), FF_ARG.sb(disk.mountFrom, 'mount-from'),
			FF_ARG.uint(age.years, 'years'), FF_ARG.uint(age.daysOfYear, 'days-of-year'), FF_ARG.double(age.yearsFraction, 'years-fraction'),
			FF_ARG.sb(freePretty, 'size-free'), FF_ARG.uint64(bytesUsed, 'bytes-used'), FF_ARG.uint64(disk.bytesTotal, 'bytes-total'),
		]);
	}
}

async function ffPrintDisk(ff: FF, options: FFDiskOptions): Promise<boolean> {
	const disks: FFDisk[] = [];
	const error = await ffDetectDisks(ff, options, disks);
	const name = ffModuleDisplayName(ff, ffDiskModuleInfo);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (disks.length === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No disks found');
		return false;
	}
	let index = 0;
	for (const disk of disks) {
		// showTypes is a uint8_t enum: ~showTypes keeps only the low 8 bits that matter
		if (options.folders.length === 0 && (disk.type & ~options.showTypes & 0xff)) continue;
		printDisk(ff, options, disk, ++index);
	}
	return true;
}

function setSeparatedList(strbuf: FFstrbuf, val: YyjsonVal, separator: string): boolean {
	if (yyjson_is_str(val)) { ffStrbufSetJsonVal(strbuf, val); return true; }
	if (yyjson_is_arr(val)) {
		ffStrbufClear(strbuf);
		for (const elem of yyjson_arr_items(val)) {
			if (yyjson_is_str(elem)) {
				if (strbuf.length > 0) ffStrbufAppendC(strbuf, separator);
				ffStrbufAppendJsonVal(strbuf, elem);
			}
		}
		return true;
	}
	return false;
}

function ffParseDiskJsonObject(ff: FF, options: FFDiskOptions, module: YyjsonVal): void {
	const flag = (val: YyjsonVal, bit: number): void => {
		if (yyjson_get_bool(val)) options.showTypes |= bit;
		else options.showTypes &= ~bit & 0xff;
	};
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'folders')) { setSeparatedList(options.folders, val, FF_DISK_FOLDER_SEPARATOR); continue; }
		if (unsafe_yyjson_equals_str(key, 'hideFolders')) { setSeparatedList(options.hideFolders, val, FF_DISK_FOLDER_SEPARATOR); continue; }
		if (unsafe_yyjson_equals_str(key, 'hideFS')) { setSeparatedList(options.hideFS, val, ':'); continue; }
		if (unsafe_yyjson_equals_str(key, 'showRegular')) { flag(val, FF_DISK_VOLUME_TYPE_REGULAR_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'showExternal')) { flag(val, FF_DISK_VOLUME_TYPE_EXTERNAL_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'showHidden')) { flag(val, FF_DISK_VOLUME_TYPE_HIDDEN_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'showSubvolumes')) { flag(val, FF_DISK_VOLUME_TYPE_SUBVOLUME_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'showReadOnly')) { flag(val, FF_DISK_VOLUME_TYPE_READONLY_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'showUnknown')) { flag(val, FF_DISK_VOLUME_TYPE_UNKNOWN_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'useAvailable')) {
			options.calcType = yyjson_get_bool(val) ? FF_DISK_CALC_TYPE_AVAILABLE : FF_DISK_CALC_TYPE_FREE;
			continue;
		}
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffDiskModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateDiskJsonConfig(_ff: FF, options: FFDiskOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_bool(doc, module, 'showRegular', !!(options.showTypes & FF_DISK_VOLUME_TYPE_REGULAR_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'showExternal', !!(options.showTypes & FF_DISK_VOLUME_TYPE_EXTERNAL_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'showHidden', !!(options.showTypes & FF_DISK_VOLUME_TYPE_HIDDEN_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'showSubvolumes', !!(options.showTypes & FF_DISK_VOLUME_TYPE_SUBVOLUME_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'showReadOnly', !!(options.showTypes & FF_DISK_VOLUME_TYPE_READONLY_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'showUnknown', !!(options.showTypes & FF_DISK_VOLUME_TYPE_UNKNOWN_BIT));
	yyjson_mut_obj_add_strbuf(doc, module, 'folders', options.folders);
	yyjson_mut_obj_add_strbuf(doc, module, 'hideFolders', options.hideFolders);
	yyjson_mut_obj_add_strbuf(doc, module, 'hideFS', options.hideFS);
	yyjson_mut_obj_add_bool(doc, module, 'useAvailable', options.calcType === FF_DISK_CALC_TYPE_AVAILABLE);
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}

async function ffGenerateDiskJsonResult(ff: FF, options: FFDiskOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const disks: FFDisk[] = [];
	const error = await ffDetectDisks(ff, options, disks);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const item of disks) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		const bytes = yyjson_mut_obj_add_obj(doc, obj, 'bytes');
		yyjson_mut_obj_add_uint(doc, bytes, 'free', item.bytesFree);
		yyjson_mut_obj_add_uint(doc, bytes, 'total', item.bytesTotal);
		const files = yyjson_mut_obj_add_obj(doc, obj, 'files');
		if (item.filesTotal === 0 && item.filesUsed === 0) {
			yyjson_mut_obj_add_null(doc, files, 'total');
			yyjson_mut_obj_add_null(doc, files, 'used');
		} else {
			yyjson_mut_obj_add_uint(doc, files, 'total', item.filesTotal);
			yyjson_mut_obj_add_uint(doc, files, 'used', item.filesUsed);
		}
		yyjson_mut_obj_add_strbuf(doc, obj, 'filesystem', item.filesystem);
		yyjson_mut_obj_add_strbuf(doc, obj, 'mountpoint', item.mountpoint);
		yyjson_mut_obj_add_strbuf(doc, obj, 'mountFrom', item.mountFrom);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', item.name);
		const typeArr = yyjson_mut_obj_add_arr(doc, obj, 'volumeType');
		if (item.type & FF_DISK_VOLUME_TYPE_REGULAR_BIT) yyjson_mut_arr_add_str(doc, typeArr, 'Regular');
		if (item.type & FF_DISK_VOLUME_TYPE_EXTERNAL_BIT) yyjson_mut_arr_add_str(doc, typeArr, 'External');
		if (item.type & FF_DISK_VOLUME_TYPE_SUBVOLUME_BIT) yyjson_mut_arr_add_str(doc, typeArr, 'Subvolume');
		if (item.type & FF_DISK_VOLUME_TYPE_HIDDEN_BIT) yyjson_mut_arr_add_str(doc, typeArr, 'Hidden');
		if (item.type & FF_DISK_VOLUME_TYPE_READONLY_BIT) yyjson_mut_arr_add_str(doc, typeArr, 'Read-only');
		if (item.type & FF_DISK_VOLUME_TYPE_UNKNOWN_BIT) yyjson_mut_arr_add_str(doc, typeArr, 'Unknown');
		const pstr = ffTimeToFullStr(ff, item.createTime);
		if (pstr) yyjson_mut_obj_add_strcpy(doc, obj, 'createTime', pstr);
		else yyjson_mut_obj_add_null(doc, obj, 'createTime');
	}
	return true;
}

export const ffDiskModuleInfo = defineModule<FFDiskOptions>('Disk', {
	initOptions: () => ({
		moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Disk')), folders: new FFstrbuf(), hideFolders: new FFstrbuf('/efi:/boot:/boot/*'), hideFS: new FFstrbuf(),
		showTypes: FF_DISK_VOLUME_TYPE_REGULAR_BIT | FF_DISK_VOLUME_TYPE_EXTERNAL_BIT | FF_DISK_VOLUME_TYPE_READONLY_BIT, calcType: FF_DISK_CALC_TYPE_FREE,
		percent: { green: 50, yellow: 80, type: 0 },
	}),
	destroyOptions: () => {},
	parseJsonObject: ffParseDiskJsonObject,
	printModule: ffPrintDisk,
	generateJsonResult: ffGenerateDiskJsonResult,
	generateJsonConfig: ffGenerateDiskJsonConfig,
});
