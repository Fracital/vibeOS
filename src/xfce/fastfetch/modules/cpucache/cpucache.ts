// fastfetch 2.71.0 src/modules/cpucache/cpucache.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendF, ffStrbufAppendS, ffStrbufClear } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffSizeAppendNum } from '../../common/impl/size';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_obj, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectCPUCache, type FFCPUCacheResult, FF_CPU_CACHE_TYPE_DATA, FF_CPU_CACHE_TYPE_INSTRUCTION, FF_CPU_CACHE_TYPE_TRACE, FF_CPU_CACHE_TYPE_UNIFIED } from '../../detection/cpucache/cpucache_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFCPUCacheOptions { moduleArgs: FFModuleArgs; compact: boolean }

function printCPUCacheNormal(ff: FF, result: FFCPUCacheResult, options: FFCPUCacheOptions): void {
	const name = ffModuleDisplayName(ff, ffCPUCacheModuleInfo);
	const buffer = new FFstrbuf();
	const key = new FFstrbuf();
	for (let i = 0; i < result.caches.length && result.caches[i].length > 0; i++) {
		ffStrbufClear(key);
		const levelStr = 'L' + String.fromCharCode(49 + i);
		if (options.moduleArgs.key.length === 0) ffStrbufAppendF(key, '%s (%s)', name, levelStr);
		else {
			const index = i + 1;
			ffParseFormatString(ff, key, options.moduleArgs.key, [
				FF_ARG.uint(index, 'index'), FF_ARG.str(levelStr, 'level'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
			]);
		}
		ffStrbufClear(buffer);
		let sum = 0;
		for (const src of result.caches[i]) {
			let typeStr = '?';
			switch (src.type) {
				case FF_CPU_CACHE_TYPE_DATA: typeStr = 'D'; break;
				case FF_CPU_CACHE_TYPE_INSTRUCTION: typeStr = 'I'; break;
				case FF_CPU_CACHE_TYPE_UNIFIED: typeStr = 'U'; break;
				case FF_CPU_CACHE_TYPE_TRACE: typeStr = 'T'; break;
			}
			if (buffer.length) ffStrbufAppendS(buffer, ', ');
			if (src.num > 1) ffStrbufAppendF(buffer, '%ux', src.num);
			ffSizeAppendNum(ff, src.size, buffer);
			ffStrbufAppendF(buffer, ' (%c)', typeStr.charCodeAt(0));
			sum = (sum + Math.imul(src.size, src.num)) >>> 0;
		}
		if (options.moduleArgs.outputFormat.length === 0) {
			ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
			ffStrbufPutTo(ff, buffer);
		} else {
			const buffer2 = new FFstrbuf();
			ffSizeAppendNum(ff, sum, buffer2);
			ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [FF_ARG.sb(buffer, 'result'), FF_ARG.sb(buffer2, 'sum'), FF_ARG.str(levelStr, 'level')]);
		}
	}
}

function printCPUCacheCompact(ff: FF, result: FFCPUCacheResult, options: FFCPUCacheOptions): void {
	const buffer = new FFstrbuf();
	let sum = 0n;
	for (let i = 0; i < result.caches.length && result.caches[i].length > 0; i++) {
		if (buffer.length) ffStrbufAppendS(buffer, ', ');
		let value = 0;
		for (const src of result.caches[i]) value = (value + Math.imul(src.size, src.num)) >>> 0;
		ffSizeAppendNum(ff, value, buffer);
		ffStrbufAppendF(buffer, ' (L%u)', i + 1);
		sum += BigInt(value);
	}
	const name = ffModuleDisplayName(ff, ffCPUCacheModuleInfo);
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufPutTo(ff, buffer);
	} else {
		const buffer2 = new FFstrbuf();
		ffSizeAppendNum(ff, sum, buffer2);
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(buffer, 'result'), FF_ARG.sb(buffer2, 'sum')]);
	}
}

const createResult = (): FFCPUCacheResult => ({ caches: [[], [], [], []] });

async function ffPrintCPUCache(ff: FF, options: FFCPUCacheOptions): Promise<boolean> {
	const result = createResult();
	const error = await ffDetectCPUCache(ff, result);
	if (error) {
		ffPrintError(ff, ffModuleDisplayName(ff, ffCPUCacheModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (!options.compact) printCPUCacheNormal(ff, result, options);
	else printCPUCacheCompact(ff, result, options);
	return true;
}

function ffParseCPUCacheJsonObject(ff: FF, options: FFCPUCacheOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'compact')) { options.compact = yyjson_get_bool(val); continue; }
		ffPrintError(ff, ffModuleDisplayName(ff, ffCPUCacheModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateCPUCacheJsonConfig(_ff: FF, options: FFCPUCacheOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_bool(doc, module, 'compact', options.compact);
}

async function ffGenerateCPUCacheJsonResult(ff: FF, _options: FFCPUCacheOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = createResult();
	const error = await ffDetectCPUCache(ff, result);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const caches = yyjson_mut_obj_add_obj(doc, module, 'result');
	for (let i = 0; i < result.caches.length && result.caches[i].length > 0; i++) {
		const level = yyjson_mut_obj_add_arr(doc, caches, 'l' + (i + 1));
		for (const src of result.caches[i]) {
			const item = yyjson_mut_arr_add_obj(doc, level);
			yyjson_mut_obj_add_uint(doc, item, 'size', src.size);
			yyjson_mut_obj_add_uint(doc, item, 'num', src.num);
			let typeStr = 'unknown';
			switch (src.type) {
				case FF_CPU_CACHE_TYPE_DATA: typeStr = 'data'; break;
				case FF_CPU_CACHE_TYPE_INSTRUCTION: typeStr = 'instruction'; break;
				case FF_CPU_CACHE_TYPE_UNIFIED: typeStr = 'unified'; break;
				case FF_CPU_CACHE_TYPE_TRACE: typeStr = 'trace'; break;
			}
			yyjson_mut_obj_add_uint(doc, item, 'lineSize', src.lineSize);
			yyjson_mut_obj_add_str(doc, item, 'type', typeStr);
		}
	}
	return true;
}

export const ffCPUCacheModuleInfo = defineModule<FFCPUCacheOptions>('CPUCache', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('CPUCache')), compact: false }),
	destroyOptions: () => {},
	parseJsonObject: ffParseCPUCacheJsonObject,
	printModule: ffPrintCPUCache,
	generateJsonResult: ffGenerateCPUCacheJsonResult,
	generateJsonConfig: ffGenerateCPUCacheJsonConfig,
});
