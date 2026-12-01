// fastfetch 2.71.0 src/modules/diskio/diskio.c
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufClear, ffStrbufComp, ffStrbufSetF, ffStrbufSetJsonVal } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs, ffJsonConfigParseUInt32 } from '../../common/impl/jsonconfig';
import { ffSizeAppendNum } from '../../common/impl/size';
import { unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectDiskIO, ffPrepareDiskIO, type FFDiskIOResult } from '../../detection/diskio/diskio';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import type { FFDiskIOOptions } from './option';

function formatKey(ff: FF, options: FFDiskIOOptions, dev: FFDiskIOResult, index: number, key: FFstrbuf): void {
	const name = ffModuleDisplayName(ff, ffDiskIOModuleInfo);
	if (options.moduleArgs.key.length === 0) ffStrbufSetF(key, '%s (%s)', name, dev.name.length ? dev.name.chars : dev.devPath.chars);
	else {
		ffStrbufClear(key);
		ffParseFormatString(ff, key, options.moduleArgs.key, [
			FF_ARG.uint(index, 'index'), FF_ARG.sb(dev.name, 'name'), FF_ARG.sb(dev.devPath, 'dev-path'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
		]);
	}
}

async function ffPrintDiskIO(ff: FF, options: FFDiskIOOptions): Promise<boolean> {
	const result: FFDiskIOResult[] = [];
	const error = await ffDetectDiskIO(ff, result, options);
	if (error) { ffPrintError(ff, ffModuleDisplayName(ff, ffDiskIOModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, '%s', error); return false; }

	// ffListSort is qsort: not stable, but equal names print the same key
	result.sort((l, r) => ffStrbufComp(l.name, r.name));

	let index = 0;
	const key = new FFstrbuf(), buffer = new FFstrbuf(), buffer2 = new FFstrbuf();
	for (const dev of result) {
		formatKey(ff, options, dev, result.length === 1 ? 0 : index + 1, key);
		ffStrbufClear(buffer);
		if (options.moduleArgs.outputFormat.length === 0) {
			ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
			ffSizeAppendNum(ff, dev.bytesRead, buffer);
			if (!options.detectTotal) ffStrbufAppendS(buffer, '/s');
			ffStrbufAppendS(buffer, ' (R) - ');
			ffSizeAppendNum(ff, dev.bytesWritten, buffer);
			if (!options.detectTotal) ffStrbufAppendS(buffer, '/s');
			ffStrbufAppendS(buffer, ' (W)');
			ffStrbufPutTo(ff, buffer);
		} else {
			ffSizeAppendNum(ff, dev.bytesRead, buffer);
			if (!options.detectTotal) ffStrbufAppendS(buffer, '/s');
			ffStrbufClear(buffer2);
			ffSizeAppendNum(ff, dev.bytesWritten, buffer2);
			if (!options.detectTotal) ffStrbufAppendS(buffer2, '/s');
			ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
				FF_ARG.sb(buffer, 'size-read'), FF_ARG.sb(buffer2, 'size-written'), FF_ARG.sb(dev.name, 'name'), FF_ARG.sb(dev.devPath, 'dev-path'),
				FF_ARG.uint64(dev.bytesRead, 'bytes-read'), FF_ARG.uint64(dev.bytesWritten, 'bytes-written'), FF_ARG.uint64(dev.readCount, 'read-count'), FF_ARG.uint64(dev.writeCount, 'write-count'),
			]);
		}
		++index;
	}
	return true;
}

function ffParseDiskIOJsonObject(ff: FF, options: FFDiskIOOptions, module: YyjsonVal): void {
	const name = ffModuleDisplayName(ff, ffDiskIOModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'namePrefix')) { ffStrbufSetJsonVal(options.namePrefix, val); continue; }
		if (unsafe_yyjson_equals_str(key, 'detectTotal')) { options.detectTotal = yyjson_get_bool(val); continue; }
		if (unsafe_yyjson_equals_str(key, 'waitTime')) {
			const v = ffJsonConfigParseUInt32(val, 0xffffffff);
			if (v === null) {
				ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, "Property 'waitTime' must be a non-negative integer no greater than 4294967295");
				continue;
			}
			options.waitTime = v;
			if (options.waitTime === 0) options.waitTime = 1;
			continue;
		}
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateDiskIOJsonConfig(_ff: FF, options: FFDiskIOOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_strbuf(doc, module, 'namePrefix', options.namePrefix);
	yyjson_mut_obj_add_bool(doc, module, 'detectTotal', options.detectTotal);
	yyjson_mut_obj_add_uint(doc, module, 'waitTime', options.waitTime);
}
async function ffGenerateDiskIOJsonResult(ff: FF, options: FFDiskIOOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFDiskIOResult[] = [];
	const error = await ffDetectDiskIO(ff, result, options);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const dev of result) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', dev.name);
		yyjson_mut_obj_add_strbuf(doc, obj, 'devPath', dev.devPath);
		yyjson_mut_obj_add_uint(doc, obj, 'bytesRead', dev.bytesRead);
		yyjson_mut_obj_add_uint(doc, obj, 'bytesWritten', dev.bytesWritten);
		yyjson_mut_obj_add_uint(doc, obj, 'readCount', dev.readCount);
		yyjson_mut_obj_add_uint(doc, obj, 'writeCount', dev.writeCount);
	}
	return true;
}

export const ffDiskIOModuleInfo = defineModule<FFDiskIOOptions>('DiskIO', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('DiskIO')), namePrefix: new FFstrbuf(), detectTotal: false, waitTime: 250 }),
	destroyOptions: () => {},
	parseJsonObject: ffParseDiskIOJsonObject,
	printModule: ffPrintDiskIO,
	generateJsonResult: ffGenerateDiskIOJsonResult,
	generateJsonConfig: ffGenerateDiskIOJsonConfig,
	prepare: { parse: true, run: ffPrepareDiskIO },
});
