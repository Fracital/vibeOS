// fastfetch 2.71.0 src/common/jsonconfig.h and src/common/impl/jsonconfig.c.
// The prepare pass reaches a module's prepare hook (FFModuleBaseInfo.prepare)
// instead of naming CPUUsage, Command, DiskIO, NetIO, PublicIp, Top and
// Weather here; the stat timing and the command/succeeded refusal are kept.
import type { FF } from '../ff';
import type { FFdata } from '../ffdata';
import { FFstrbuf, ffStrbufSetJsonVal, ffStrbufSeparatedContainIgnCaseS } from '../FFstrbuf';
import { ffOptionParseColor, ffOptionInitModuleArg, type FFModuleArgs, type FFKeyValuePair } from '../option';
import { ffCharIsEnglishAlphabet, ffStrEqualsIgnCase } from '../strutil';
import { ffPrintError, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from './printing';
import { ffTimeGetTick } from './time';
import { ffVersionResult } from '../../detection/version/version';
import { ffModuleInfos } from '../../modules/modules';
import { FF_COLOR_FG_GREEN, FF_COLOR_FG_RED, FF_COLOR_FG_YELLOW } from '../color';
import { sprintf } from '../libc';
import {
	type YyjsonVal, type YyjsonMutDoc, unsafe_yyjson_equals_str, yyjson_get_str, yyjson_get_uint, yyjson_is_int, yyjson_get_sint, yyjson_is_str,
	yyjson_get_int, yyjson_obj_get, yyjson_is_obj, yyjson_is_arr, yyjson_arr_items, yyjson_obj_size, yyjson_is_null, yyjson_is_bool, yyjson_get_bool,
	yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strcpy, yyjson_mut_arr_get_last,
	yyjson_mut_obj_add_real, yyjson_mut_obj, yyjson_mut_doc_set_root,
} from '../../3rdparty/yyjson';

export function ffJsonConfigParseModuleArgs(ff: FF, key: YyjsonVal, val: YyjsonVal, moduleArgs: FFModuleArgs): boolean {
	if (unsafe_yyjson_equals_str(key, 'type') || unsafe_yyjson_equals_str(key, 'condition')) return true;
	if (unsafe_yyjson_equals_str(key, 'key')) { ffStrbufSetJsonVal(moduleArgs.key, val); return true; }
	if (unsafe_yyjson_equals_str(key, 'format')) { ffStrbufSetJsonVal(moduleArgs.outputFormat, val); return true; }
	if (unsafe_yyjson_equals_str(key, 'outputColor')) { ffOptionParseColor(ff, yyjson_get_str(val), moduleArgs.outputColor); return true; }
	if (unsafe_yyjson_equals_str(key, 'keyColor')) { ffOptionParseColor(ff, yyjson_get_str(val), moduleArgs.keyColor); return true; }
	if (unsafe_yyjson_equals_str(key, 'keyWidth')) { moduleArgs.keyWidth = Number(BigInt.asUintN(32, yyjson_get_uint(val))); return true; }
	if (unsafe_yyjson_equals_str(key, 'keyIcon')) { ffStrbufSetJsonVal(moduleArgs.keyIcon, val); return true; }
	return false;
}

export function ffJsonConfigGenerateModuleArgsConfig(doc: YyjsonMutDoc, module: YyjsonVal, moduleArgs: FFModuleArgs): void {
	if (moduleArgs.key.length > 0) yyjson_mut_obj_add_strbuf(doc, module, 'key', moduleArgs.key);
	if (moduleArgs.outputFormat.length > 0) yyjson_mut_obj_add_strbuf(doc, module, 'format', moduleArgs.outputFormat);
	if (moduleArgs.outputColor.length > 0) yyjson_mut_obj_add_strbuf(doc, module, 'outputColor', moduleArgs.outputColor);
	if (moduleArgs.keyColor.length > 0) yyjson_mut_obj_add_strbuf(doc, module, 'keyColor', moduleArgs.keyColor);
	if (moduleArgs.keyWidth > 0) yyjson_mut_obj_add_uint(doc, module, 'keyWidth', moduleArgs.keyWidth);
	if (moduleArgs.keyIcon.length > 0) yyjson_mut_obj_add_strbuf(doc, module, 'keyIcon', moduleArgs.keyIcon);
}

// a value in [0, MAX] or null
export function ffJsonConfigParseUInt32(val: YyjsonVal | null, max: number): number | null {
	if (!yyjson_is_int(val)) return null;
	const num = yyjson_get_sint(val);
	if (num < 0n || num > BigInt(max)) return null;
	return Number(num);
}

// [error, value]
export function ffJsonConfigParseEnum(val: YyjsonVal | null, pairs: readonly FFKeyValuePair[]): [string | null, number] {
	if (yyjson_is_int(val)) {
		const intVal = yyjson_get_int(val);
		for (const [, v] of pairs) if (intVal === v) return [null, v];
		return ['Invalid enum integer', 0];
	}
	if (yyjson_is_str(val)) {
		const strVal = val.v;
		for (const [k, v] of pairs) if (ffStrEqualsIgnCase(strVal, k)) return [null, v];
		return ['Invalid enum string', 0];
	}
	return ['Invalid enum value type; must be a string or integer', 0];
}

async function parseModuleJsonObject(ff: FF, type: string, jsonVal: YyjsonVal | null, jsonDoc: YyjsonMutDoc | null): Promise<boolean> {
	if (!ffCharIsEnglishAlphabet(type[0])) return false;
	for (const baseInfo of ffModuleInfos[type[0].toUpperCase().charCodeAt(0) - 65]) {
		if (ffStrEqualsIgnCase(type, baseInfo.name)) {
			const options = baseInfo.initOptions(ff);
			if (jsonVal) baseInfo.parseJsonObject(ff, options, jsonVal);
			let succeeded: boolean;
			if (jsonDoc) {
				const module = yyjson_mut_arr_add_obj(jsonDoc, jsonDoc.root!);
				yyjson_mut_obj_add_str(jsonDoc, module, 'type', baseInfo.name);
				if (baseInfo.generateJsonResult) succeeded = await baseInfo.generateJsonResult(ff, options, jsonDoc, module);
				else { yyjson_mut_obj_add_str(jsonDoc, module, 'error', 'Unsupported for JSON format'); succeeded = false; }
			} else succeeded = await baseInfo.printModule(ff, options);
			baseInfo.destroyOptions(options);
			return succeeded;
		}
	}
	if (jsonDoc) {
		const module = yyjson_mut_arr_add_obj(jsonDoc, jsonDoc.root!);
		yyjson_mut_obj_add_strcpy(jsonDoc, module, 'type', type);
		yyjson_mut_obj_add_str(jsonDoc, module, 'error', 'Unknown module type');
	} else {
		const moduleArgs = ffOptionInitModuleArg('');
		ffPrintError(ff, type, 0, moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown module type');
	}
	return false;
}

async function prepareModuleJsonObject(ff: FF, type: string, module: YyjsonVal | null): Promise<void> {
	if (!ffCharIsEnglishAlphabet(type[0])) return;
	for (const baseInfo of ffModuleInfos[type[0].toUpperCase().charCodeAt(0) - 65]) {
		if (baseInfo.prepare && ffStrEqualsIgnCase(type, baseInfo.name)) {
			const options = baseInfo.initOptions(ff);
			if (baseInfo.prepare.parse && module) baseInfo.parseJsonObject(ff, options, module);
			await baseInfo.prepare.run(ff, options);
			baseInfo.destroyOptions(options);
			return;
		}
	}
}

function matchesJsonArray(str: string, val: YyjsonVal): boolean {
	if (val.t === 'str') return ffStrEqualsIgnCase(str, val.v);
	if (val.t !== 'arr') return false;
	return yyjson_arr_items(val).some(item => item.t === 'str' && ffStrEqualsIgnCase(str, item.v));
}

function statLine(ff: FF, ms: number, thres: number): void {
	const plain = sprintf('%.3fms', ms);
	let str = plain;
	if (thres > 0) str = sprintf('\x1b[%sm%.3fms\x1b[m', ms <= thres ? FF_COLOR_FG_GREEN : ms <= 2 * thres ? FF_COLOR_FG_YELLOW : FF_COLOR_FG_RED, ms);
	// snprintf into 64 bytes
	str = str.slice(0, 63);
	ff.out(sprintf('\x1b7\x1b[1A\x1b[9999999C\x1b[%dD%s\x1b8', plain.length - 1, str));
}

async function printJsonConfig(ff: FF, data: FFdata, prepare: boolean): Promise<string | null> {
	const jsonDoc = data.resultDoc;
	const root = data.configDoc!;
	if (!yyjson_is_obj(root)) return 'Invalid JSON config format. Root value must be an object';
	const modules = yyjson_obj_get(root, 'modules');
	if (!modules) return null;
	if (!yyjson_is_arr(modules)) return "Property 'modules' must be an array of strings or objects";
	let succeeded = true;
	const thres = ff.instance.config.display.stat;
	const items = yyjson_arr_items(modules);
	for (let idx = 0; idx < items.length; idx++) {
		let ms = 0;
		if (!prepare && thres >= 0) ms = ffTimeGetTick(ff);
		let module: YyjsonVal | null = items[idx];
		let type = yyjson_get_str(module);
		if (type !== null) module = null;
		else if (yyjson_is_obj(module)) {
			const conditions = yyjson_obj_get(module, 'condition');
			if (conditions) {
				if (!yyjson_is_obj(conditions)) return "Property 'condition' must be an object";
				let system = yyjson_obj_get(conditions, 'system');
				if (system && !matchesJsonArray(ffVersionResult.sysName, system)) continue;
				system = yyjson_obj_get(conditions, '!system');
				if (system && matchesJsonArray(ffVersionResult.sysName, system)) continue;
				let arch = yyjson_obj_get(conditions, 'arch');
				if (arch && !matchesJsonArray(ffVersionResult.architecture, arch)) continue;
				arch = yyjson_obj_get(conditions, '!arch');
				if (arch && matchesJsonArray(ffVersionResult.architecture, arch)) continue;
				const previousSucceeded = yyjson_obj_get(conditions, 'succeeded');
				if (previousSucceeded && !yyjson_is_null(previousSucceeded)) {
					if (!yyjson_is_bool(previousSucceeded)) return "Property 'succeeded' in 'condition' must be a boolean";
					if (prepare) continue;
					if (ffStrEqualsIgnCase(yyjson_get_str(yyjson_obj_get(module, 'type')) ?? '', 'Command')) {
						const parallel = yyjson_obj_get(module, 'parallel');
						if (parallel === null || yyjson_get_bool(parallel)) {
							return 'Module "command" cannot be combined with "condition.succeeded" while it runs in parallel: whether it is printed is only known in the print pass, so it cannot be prepared, and the prepared results are matched to modules by position. Set "parallel": false on it, or drop the condition.';
						}
					}
					if (succeeded !== yyjson_get_bool(previousSucceeded)) continue;
				}
			}
			type = yyjson_get_str(yyjson_obj_get(module, 'type'));
			if (type === null) return 'module object must contain a "type" key ( case sensitive )';
			if (yyjson_obj_size(module) === 1) module = null;
		} else return 'modules must be an array of strings or objects';

		if (ffStrbufSeparatedContainIgnCaseS(data.structureDisabled, type, ':')) continue;
		if (prepare) await prepareModuleJsonObject(ff, type, module);
		else succeeded = await parseModuleJsonObject(ff, type, module, jsonDoc);

		if (!prepare && thres >= 0) {
			ms = ffTimeGetTick(ff) - ms;
			if (jsonDoc) yyjson_mut_obj_add_real(jsonDoc, yyjson_mut_arr_get_last(jsonDoc.root!)!, 'stat', ms);
			else statLine(ff, ms, thres);
		}
	}
	return null;
}

export async function ffPrintJsonConfig(ff: FF, data: FFdata, prepare: boolean): Promise<void> {
	const jsonDoc = data.resultDoc;
	const error = await printJsonConfig(ff, data, prepare);
	if (error) {
		if (jsonDoc) {
			const obj = yyjson_mut_obj();
			yyjson_mut_obj_add_str(jsonDoc, obj, 'error', error);
			yyjson_mut_doc_set_root(jsonDoc, obj);
		} else ffPrintError(ff, 'JsonConfig', 0, null, FF_PRINT_TYPE_NO_CUSTOM_KEY, '%s', error);
	}
}
export { statLine as ffPrintStatLine };
export const ffStrbufForJson = (s: FFstrbuf): FFstrbuf => s;
