// fastfetch 2.71.0 src/modules/netio/netio.c. defaultRouteOnly defaults to
// true: the wasm build is not __ANDROID__.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufClear, ffStrbufComp, ffStrbufSetF, ffStrbufSetJsonVal } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs, ffJsonConfigParseUInt32 } from '../../common/impl/jsonconfig';
import { ffSizeAppendNum } from '../../common/impl/size';
import { unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectNetIO, ffPrepareNetIO, type FFNetIOResult } from '../../detection/netio/netio';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import type { FFNetIOOptions } from './option';

function formatKey(ff: FF, options: FFNetIOOptions, inf: FFNetIOResult, index: number, key: FFstrbuf): void {
	const name = ffModuleDisplayName(ff, ffNetIOModuleInfo);
	if (options.moduleArgs.key.length === 0) {
		if (!inf.name.length) ffStrbufSetF(inf.name, 'unknown %u', index);
		ffStrbufSetF(key, '%s (%s)', name, inf.name.chars);
	} else {
		ffStrbufClear(key);
		ffParseFormatString(ff, key, options.moduleArgs.key, [
			FF_ARG.uint(index, 'index'), FF_ARG.sb(inf.name, 'ifname'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
		]);
	}
}

async function ffPrintNetIO(ff: FF, options: FFNetIOOptions): Promise<boolean> {
	const result: FFNetIOResult[] = [];
	const error = await ffDetectNetIO(ff, result, options);
	if (error) { ffPrintError(ff, ffModuleDisplayName(ff, ffNetIOModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }

	result.sort((l, r) => ffStrbufComp(l.name, r.name));

	let index = 0;
	const key = new FFstrbuf(), buffer = new FFstrbuf(), buffer2 = new FFstrbuf();
	for (const inf of result) {
		formatKey(ff, options, inf, result.length === 1 ? 0 : index + 1, key);
		ffStrbufClear(buffer);
		if (options.moduleArgs.outputFormat.length === 0) {
			ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
			ffSizeAppendNum(ff, inf.rxBytes, buffer);
			if (!options.detectTotal) ffStrbufAppendS(buffer, '/s');
			ffStrbufAppendS(buffer, ' (IN) - ');
			ffSizeAppendNum(ff, inf.txBytes, buffer);
			if (!options.detectTotal) ffStrbufAppendS(buffer, '/s');
			ffStrbufAppendS(buffer, ' (OUT)');
			if (inf.defaultRoute && !options.defaultRouteOnly) ffStrbufAppendS(buffer, ' *');
			ffStrbufPutTo(ff, buffer);
		} else {
			ffStrbufClear(buffer2);
			ffSizeAppendNum(ff, inf.rxBytes, buffer);
			if (!options.detectTotal) ffStrbufAppendS(buffer, '/s');
			ffSizeAppendNum(ff, inf.txBytes, buffer2);
			if (!options.detectTotal) ffStrbufAppendS(buffer2, '/s');
			ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
				FF_ARG.sb(buffer, 'rx-size'), FF_ARG.sb(buffer2, 'tx-size'), FF_ARG.sb(inf.name, 'ifname'), FF_ARG.bool(inf.defaultRoute, 'is-default-route'),
				FF_ARG.uint64(inf.txBytes, 'tx-bytes'), FF_ARG.uint64(inf.rxBytes, 'rx-bytes'), FF_ARG.uint64(inf.txPackets, 'tx-packets'), FF_ARG.uint64(inf.rxPackets, 'rx-packets'),
				FF_ARG.uint64(inf.rxErrors, 'rx-errors'), FF_ARG.uint64(inf.txErrors, 'tx-errors'), FF_ARG.uint64(inf.rxDrops, 'rx-drops'), FF_ARG.uint64(inf.txDrops, 'tx-drops'),
			]);
		}
		++index;
	}
	return true;
}

function ffParseNetIOJsonObject(ff: FF, options: FFNetIOOptions, module: YyjsonVal): void {
	const name = ffModuleDisplayName(ff, ffNetIOModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'namePrefix')) { ffStrbufSetJsonVal(options.namePrefix, val); continue; }
		if (unsafe_yyjson_equals_str(key, 'defaultRouteOnly')) { options.defaultRouteOnly = yyjson_get_bool(val); continue; }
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
function ffGenerateNetIOJsonConfig(_ff: FF, options: FFNetIOOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_strbuf(doc, module, 'namePrefix', options.namePrefix);
	yyjson_mut_obj_add_bool(doc, module, 'defaultRouteOnly', options.defaultRouteOnly);
	yyjson_mut_obj_add_bool(doc, module, 'detectTotal', options.detectTotal);
	yyjson_mut_obj_add_uint(doc, module, 'waitTime', options.waitTime);
}
async function ffGenerateNetIOJsonResult(ff: FF, options: FFNetIOOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFNetIOResult[] = [];
	const error = await ffDetectNetIO(ff, result, options);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const counter of result) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', counter.name);
		yyjson_mut_obj_add_bool(doc, obj, 'defaultRoute', counter.defaultRoute);
		yyjson_mut_obj_add_uint(doc, obj, 'txBytes', counter.txBytes);
		yyjson_mut_obj_add_uint(doc, obj, 'rxBytes', counter.rxBytes);
		yyjson_mut_obj_add_uint(doc, obj, 'txPackets', counter.txPackets);
		yyjson_mut_obj_add_uint(doc, obj, 'rxPackets', counter.rxPackets);
		yyjson_mut_obj_add_uint(doc, obj, 'rxErrors', counter.rxErrors);
		yyjson_mut_obj_add_uint(doc, obj, 'txErrors', counter.txErrors);
		yyjson_mut_obj_add_uint(doc, obj, 'rxDrops', counter.rxDrops);
		yyjson_mut_obj_add_uint(doc, obj, 'txDrops', counter.txDrops);
	}
	return true;
}

export const ffNetIOModuleInfo = defineModule<FFNetIOOptions>('NetIO', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('NetIO')), namePrefix: new FFstrbuf(), defaultRouteOnly: true, detectTotal: false, waitTime: 250 }),
	destroyOptions: () => {},
	parseJsonObject: ffParseNetIOJsonObject,
	printModule: ffPrintNetIO,
	generateJsonResult: ffGenerateNetIOJsonResult,
	generateJsonConfig: ffGenerateNetIOJsonConfig,
	prepare: { parse: true, run: ffPrepareNetIO },
});
