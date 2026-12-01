// fastfetch 2.71.0 src/modules/physicalmemory/physicalmemory.c
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufClear } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffSizeAppendNum } from '../../common/impl/size';
import { sprintf } from '../../common/libc';
import { unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectPhysicalMemory, type FFPhysicalMemoryResult } from '../../detection/physicalmemory/physicalmemory_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import type { FFPhysicalMemoryOptions } from './option';

async function ffPrintPhysicalMemory(ff: FF, options: FFPhysicalMemoryOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffPhysicalMemoryModuleInfo);
	const result: FFPhysicalMemoryResult[] = [];
	const error = await ffDetectPhysicalMemory(ff, options, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (result.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No physical memory devices detected'); return false; }
	const prettySize = new FFstrbuf();
	let i = 0;
	for (const device of result) {
		ffStrbufClear(prettySize);
		if (device.installed) ffSizeAppendNum(ff, device.size, prettySize);
		if (options.moduleArgs.outputFormat.length === 0) {
			ffPrintLogoAndKey(ff, name, result.length === 1 ? 0 : (i + 1) & 0xff, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
			if (device.installed) {
				ff.out(prettySize.chars);
				ff.out(' - ');
				ffStrbufWriteTo(ff, device.type);
				if (device.maxSpeed > 0) ff.out(sprintf('-%u', device.maxSpeed));
				if (device.runningSpeed > 0 && device.runningSpeed !== device.maxSpeed) ff.out(sprintf(' @ %u MT/s', device.runningSpeed));
				if (device.vendor.length > 0) ff.out(sprintf(' (%s)', device.vendor.chars));
				if (device.ecc) ff.out(' - ECC');
			} else {
				ff.out('Empty');
				if (device.formFactor.length > 0) ff.out(sprintf(' - %s', device.formFactor.chars));
				if (device.locator.length > 0) ff.out(sprintf(' (%s)', device.locator.chars));
			}
			ff.putchar('\n');
		} else {
			ffPrintFormat(ff, name, (i + 1) & 0xff, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
				FF_ARG.uint64(device.size, 'bytes'), FF_ARG.sb(prettySize, 'size'), FF_ARG.uint(device.maxSpeed, 'max-speed'), FF_ARG.uint(device.runningSpeed, 'running-speed'),
				FF_ARG.sb(device.type, 'type'), FF_ARG.sb(device.formFactor, 'form-factor'), FF_ARG.sb(device.locator, 'locator'), FF_ARG.sb(device.vendor, 'vendor'),
				FF_ARG.sb(device.serial, 'serial'), FF_ARG.sb(device.partNumber, 'part-number'), FF_ARG.bool(device.ecc, 'is-ecc-enabled'), FF_ARG.bool(device.installed, 'is-installed'),
			]);
		}
		i++;
	}
	return true;
}
function ffParsePhysicalMemoryJsonObject(ff: FF, options: FFPhysicalMemoryOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'showEmptySlots')) { options.showEmptySlots = yyjson_get_bool(val); continue; }
		ffPrintError(ff, ffModuleDisplayName(ff, ffPhysicalMemoryModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGeneratePhysicalMemoryJsonConfig(_ff: FF, options: FFPhysicalMemoryOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_bool(doc, module, 'showEmptySlots', options.showEmptySlots);
}
async function ffGeneratePhysicalMemoryJsonResult(ff: FF, options: FFPhysicalMemoryOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFPhysicalMemoryResult[] = [];
	const error = await ffDetectPhysicalMemory(ff, options, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const device of result) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_uint(doc, obj, 'size', device.size);
		yyjson_mut_obj_add_bool(doc, obj, 'installed', device.installed);
		yyjson_mut_obj_add_uint(doc, obj, 'maxSpeed', device.maxSpeed);
		yyjson_mut_obj_add_uint(doc, obj, 'runningSpeed', device.runningSpeed);
		yyjson_mut_obj_add_strbuf(doc, obj, 'type', device.type);
		yyjson_mut_obj_add_strbuf(doc, obj, 'locator', device.locator);
		yyjson_mut_obj_add_strbuf(doc, obj, 'formFactor', device.formFactor);
		yyjson_mut_obj_add_strbuf(doc, obj, 'vendor', device.vendor);
		yyjson_mut_obj_add_strbuf(doc, obj, 'serial', device.serial);
		yyjson_mut_obj_add_strbuf(doc, obj, 'partNumber', device.partNumber);
		yyjson_mut_obj_add_bool(doc, obj, 'ecc', device.ecc);
	}
	return true;
}

export const ffPhysicalMemoryModuleInfo = defineModule<FFPhysicalMemoryOptions>('PhysicalMemory', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('PhysicalMemory')), showEmptySlots: false }),
	destroyOptions: () => {},
	parseJsonObject: ffParsePhysicalMemoryJsonObject,
	printModule: ffPrintPhysicalMemory,
	generateJsonResult: ffGeneratePhysicalMemoryJsonResult,
	generateJsonConfig: ffGeneratePhysicalMemoryJsonConfig,
});
