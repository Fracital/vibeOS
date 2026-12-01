// fastfetch 2.71.0 src/modules/physicaldisk/physicaldisk.c
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendS, ffStrbufClear, ffStrbufComp, ffStrbufSetF, ffStrbufSetJsonVal } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffSizeAppendNum } from '../../common/impl/size';
import {
	unsafe_yyjson_equals_str, yyjson_is_bool, yyjson_is_true, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_null,
	yyjson_mut_obj_add_real, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal,
} from '../../3rdparty/yyjson';
import { ffDetectPhysicalDisk, FF_PHYSICALDISK_TEMP_UNSET, type FFPhysicalDiskResult } from '../../detection/physicaldisk/physicaldisk_linux';
import { ffTempsAppendNum, ffTempsGenerateJsonConfig, ffTempsParseJsonObject } from '../gpu/temps';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import {
	FF_PHYSICALDISK_TYPE_FIXED, FF_PHYSICALDISK_TYPE_HDD, FF_PHYSICALDISK_TYPE_READONLY, FF_PHYSICALDISK_TYPE_READWRITE, FF_PHYSICALDISK_TYPE_REMOVABLE,
	FF_PHYSICALDISK_TYPE_SSD, FF_PHYSICALDISK_TYPE_UNUSED, FF_PHYSICALDISK_TYPE_VIRTUAL, type FFPhysicalDiskOptions,
} from './option';

function formatKey(ff: FF, options: FFPhysicalDiskOptions, dev: FFPhysicalDiskResult, index: number, key: FFstrbuf): void {
	const name = ffModuleDisplayName(ff, ffPhysicalDiskModuleInfo);
	if (options.moduleArgs.key.length === 0) ffStrbufSetF(key, '%s (%s)', name, dev.name.length ? dev.name.chars : dev.devPath.chars);
	else {
		ffStrbufClear(key);
		ffParseFormatString(ff, key, options.moduleArgs.key, [
			FF_ARG.uint(index, 'index'), FF_ARG.sb(dev.name, 'name'), FF_ARG.sb(dev.devPath, 'dev-path'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
		]);
	}
}

async function ffPrintPhysicalDisk(ff: FF, options: FFPhysicalDiskOptions): Promise<boolean> {
	const result: FFPhysicalDiskResult[] = [];
	const error = await ffDetectPhysicalDisk(ff, result, options);
	if (error) { ffPrintError(ff, ffModuleDisplayName(ff, ffPhysicalDiskModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }

	result.sort((l, r) => ffStrbufComp(l.name, r.name));

	let index = 0;
	const key = new FFstrbuf(), buffer = new FFstrbuf();
	for (const dev of result) {
		formatKey(ff, options, dev, result.length === 1 ? 0 : index + 1, key);
		ffStrbufClear(buffer);
		ffSizeAppendNum(ff, dev.size, buffer);

		const physicalType = dev.type & FF_PHYSICALDISK_TYPE_VIRTUAL ? 'Virtual' : dev.type & FF_PHYSICALDISK_TYPE_HDD ? 'HDD' : dev.type & FF_PHYSICALDISK_TYPE_SSD ? 'SSD' : '';
		const removableType = dev.type & FF_PHYSICALDISK_TYPE_REMOVABLE ? 'Removable' : dev.type & FF_PHYSICALDISK_TYPE_FIXED ? 'Fixed' : '';
		let readOnlyType = dev.type & FF_PHYSICALDISK_TYPE_READONLY ? 'Read-only' : '';

		if (options.moduleArgs.outputFormat.length === 0) {
			ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
			if (physicalType || removableType || readOnlyType) {
				ffStrbufAppendS(buffer, ' [');
				if (physicalType) ffStrbufAppendS(buffer, physicalType);
				if (removableType) {
					if (buffer.chars[buffer.length - 1] !== '[') ffStrbufAppendS(buffer, ', ');
					ffStrbufAppendS(buffer, removableType);
				}
				if (readOnlyType) {
					if (buffer.chars[buffer.length - 1] !== '[') ffStrbufAppendS(buffer, ', ');
					ffStrbufAppendS(buffer, readOnlyType);
				}
				ffStrbufAppendC(buffer, ']');
			}
			if (dev.temperature !== FF_PHYSICALDISK_TEMP_UNSET) {
				if (buffer.length > 0) ffStrbufAppendS(buffer, ' - ');
				ffTempsAppendNum(ff, dev.temperature, buffer, options.tempConfig, options.moduleArgs);
			}
			ffStrbufPutTo(ff, buffer);
		} else {
			const tempStr = new FFstrbuf();
			ffTempsAppendNum(ff, dev.temperature, tempStr, options.tempConfig, options.moduleArgs);
			if (dev.type & FF_PHYSICALDISK_TYPE_READWRITE) readOnlyType = 'Read-write';
			ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
				FF_ARG.sb(buffer, 'size'), FF_ARG.sb(dev.name, 'name'), FF_ARG.sb(dev.interconnect, 'interconnect'), FF_ARG.sb(dev.devPath, 'dev-path'),
				FF_ARG.sb(dev.serial, 'serial'), FF_ARG.str(physicalType, 'physical-type'), FF_ARG.str(removableType, 'removable-type'),
				FF_ARG.str(readOnlyType, 'readonly-type'), FF_ARG.sb(dev.revision, 'revision'), FF_ARG.sb(tempStr, 'temperature'),
			]);
		}
		++index;
	}
	return true;
}

function ffParsePhysicalDiskJsonObject(ff: FF, options: FFPhysicalDiskOptions, module: YyjsonVal): void {
	const name = ffModuleDisplayName(ff, ffPhysicalDiskModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'namePrefix')) { ffStrbufSetJsonVal(options.namePrefix, val); continue; }
		if (unsafe_yyjson_equals_str(key, 'hideVirtual')) {
			if (!yyjson_is_bool(val)) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'hideVirtual must be a boolean');
			else if (yyjson_is_true(val)) options.hideType |= FF_PHYSICALDISK_TYPE_VIRTUAL;
			else options.hideType &= ~FF_PHYSICALDISK_TYPE_VIRTUAL & 0xff;
			continue;
		}
		if (unsafe_yyjson_equals_str(key, 'hideUnused')) {
			if (!yyjson_is_bool(val)) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'hideUnused must be a boolean');
			else if (yyjson_is_true(val)) options.hideType |= FF_PHYSICALDISK_TYPE_UNUSED;
			else options.hideType &= ~FF_PHYSICALDISK_TYPE_UNUSED & 0xff;
			continue;
		}
		if (ffTempsParseJsonObject(ff, key, val, options)) continue;
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGeneratePhysicalDiskJsonConfig(_ff: FF, options: FFPhysicalDiskOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_strbuf(doc, module, 'namePrefix', options.namePrefix);
	ffTempsGenerateJsonConfig(doc, module, options.temp, options.tempConfig);
	yyjson_mut_obj_add_bool(doc, module, 'hideVirtual', !!(options.hideType & FF_PHYSICALDISK_TYPE_VIRTUAL));
	yyjson_mut_obj_add_bool(doc, module, 'hideUnused', !!(options.hideType & FF_PHYSICALDISK_TYPE_UNUSED));
}
async function ffGeneratePhysicalDiskJsonResult(ff: FF, options: FFPhysicalDiskOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFPhysicalDiskResult[] = [];
	const error = await ffDetectPhysicalDisk(ff, result, options);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const dev of result) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', dev.name);
		yyjson_mut_obj_add_strbuf(doc, obj, 'devPath', dev.devPath);
		yyjson_mut_obj_add_strbuf(doc, obj, 'interconnect', dev.interconnect);
		if (dev.type & FF_PHYSICALDISK_TYPE_VIRTUAL) yyjson_mut_obj_add_str(doc, obj, 'kind', 'Virtual');
		else if (dev.type & FF_PHYSICALDISK_TYPE_HDD) yyjson_mut_obj_add_str(doc, obj, 'kind', 'HDD');
		else if (dev.type & FF_PHYSICALDISK_TYPE_SSD) yyjson_mut_obj_add_str(doc, obj, 'kind', 'SSD');
		else yyjson_mut_obj_add_null(doc, obj, 'kind');
		yyjson_mut_obj_add_uint(doc, obj, 'size', dev.size);
		yyjson_mut_obj_add_strbuf(doc, obj, 'serial', dev.serial);
		if (dev.type & FF_PHYSICALDISK_TYPE_REMOVABLE) yyjson_mut_obj_add_bool(doc, obj, 'removable', true);
		else if (dev.type & FF_PHYSICALDISK_TYPE_FIXED) yyjson_mut_obj_add_bool(doc, obj, 'removable', false);
		else yyjson_mut_obj_add_null(doc, obj, 'removable');
		if (dev.type & FF_PHYSICALDISK_TYPE_READONLY) yyjson_mut_obj_add_bool(doc, obj, 'readOnly', true);
		else if (dev.type & FF_PHYSICALDISK_TYPE_READWRITE) yyjson_mut_obj_add_bool(doc, obj, 'readOnly', false);
		else yyjson_mut_obj_add_null(doc, obj, 'readOnly');
		yyjson_mut_obj_add_bool(doc, obj, 'unknown', !!(dev.type & FF_PHYSICALDISK_TYPE_UNUSED));
		yyjson_mut_obj_add_strbuf(doc, obj, 'revision', dev.revision);
		if (dev.temperature !== FF_PHYSICALDISK_TEMP_UNSET) yyjson_mut_obj_add_real(doc, obj, 'temperature', dev.temperature);
		else yyjson_mut_obj_add_null(doc, obj, 'temperature');
	}
	return true;
}

export const ffPhysicalDiskModuleInfo = defineModule<FFPhysicalDiskOptions>('PhysicalDisk', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('PhysicalDisk')), namePrefix: new FFstrbuf(), temp: false, tempConfig: { green: 50, yellow: 70 }, hideType: FF_PHYSICALDISK_TYPE_UNUSED }),
	destroyOptions: () => {},
	parseJsonObject: ffParsePhysicalDiskJsonObject,
	printModule: ffPrintPhysicalDisk,
	generateJsonResult: ffGeneratePhysicalDiskJsonResult,
	generateJsonConfig: ffGeneratePhysicalDiskJsonConfig,
});
