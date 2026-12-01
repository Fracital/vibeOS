// fastfetch 2.71.0 src/modules/mouse/mouse.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufInitJsonVal, ffStrbufStartsWithIgnCase } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_arr_items, yyjson_is_str, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_bool, yyjson_mut_arr_add_obj, yyjson_mut_arr_add_strncpy, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectMouse, type FFMouseDevice } from '../../detection/mouse/mouse_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFMouseOptions { moduleArgs: FFModuleArgs; ignores: FFstrbuf[] }

function printDevice(ff: FF, options: FFMouseOptions, device: FFMouseDevice, index: number): void {
	const name = ffModuleDisplayName(ff, ffMouseModuleInfo);
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufPutTo(ff, device.name);
	} else {
		ffPrintFormat(ff, name, index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(device.name, 'name'), FF_ARG.sb(device.serial, 'serial')]);
	}
}

async function ffPrintMouse(ff: FF, options: FFMouseOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffMouseModuleInfo);
	const result: FFMouseDevice[] = [];
	const error = await ffDetectMouse(ff, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (!result.length) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No devices detected'); return false; }
	const filtered = result.filter(device => !options.ignores.some(ig => ffStrbufStartsWithIgnCase(device.name, ig)));
	if (!filtered.length) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'All devices are ignored'); return false; }
	let index = 0;
	for (const device of filtered) printDevice(ff, options, device, filtered.length > 1 ? ++index : 0);
	return true;
}

function ffParseMouseJsonObject(ff: FF, options: FFMouseOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'ignores')) {
			for (const elem of yyjson_arr_items(val)) if (yyjson_is_str(elem)) { const sb = new FFstrbuf(); ffStrbufInitJsonVal(sb, elem); options.ignores.push(sb); }
			continue;
		}
		ffPrintError(ff, ffModuleDisplayName(ff, ffMouseModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateMouseJsonConfig(_ff: FF, options: FFMouseOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	if (options.ignores.length > 0) { const ignores = yyjson_mut_obj_add_arr(doc, module, 'ignores'); for (const sb of options.ignores) yyjson_mut_arr_add_strncpy(doc, ignores, sb.chars, sb.length); }
}
async function ffGenerateMouseJsonResult(ff: FF, options: FFMouseOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFMouseDevice[] = [];
	const error = await ffDetectMouse(ff, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const device of result) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'serial', device.serial);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', device.name);
		yyjson_mut_obj_add_bool(doc, obj, 'ignored', options.ignores.some(ig => ffStrbufStartsWithIgnCase(device.name, ig)));
	}
	return true;
}

export const ffMouseModuleInfo = defineModule<FFMouseOptions>('Mouse', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Mouse')), ignores: [] }),
	destroyOptions: () => {},
	parseJsonObject: ffParseMouseJsonObject,
	printModule: ffPrintMouse,
	generateJsonResult: ffGenerateMouseJsonResult,
	generateJsonConfig: ffGenerateMouseJsonConfig,
});
