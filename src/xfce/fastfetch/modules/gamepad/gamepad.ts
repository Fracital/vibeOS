// fastfetch 2.71.0 src/modules/gamepad/gamepad.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufInitJsonVal, ffStrbufStartsWithIgnCase } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, type FFPercentageModuleConfig, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_arr_items, yyjson_is_str, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_uint, yyjson_mut_arr_add_obj, yyjson_mut_arr_add_strncpy, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectGamepad, type FFGamepadDevice } from '../../detection/gamepad/gamepad_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFGamepadOptions { moduleArgs: FFModuleArgs; ignores: FFstrbuf[]; percent: FFPercentageModuleConfig }

function printDevice(ff: FF, options: FFGamepadOptions, device: FFGamepadDevice, index: number): void {
	const name = ffModuleDisplayName(ff, ffGamepadModuleInfo);
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		const buffer = new FFstrbuf();
		const showBatteryLevel = device.battery > 0 && device.battery <= 100;
		if (showBatteryLevel && (percentType & FF_PERCENTAGE_TYPE_BAR_BIT)) { ffPercentAppendBar(ff, buffer, device.battery, options.percent, options.moduleArgs); ffStrbufAppendC(buffer, ' '); }
		if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) ffStrbufAppend(buffer, device.name);
		if (showBatteryLevel && (percentType & FF_PERCENTAGE_TYPE_NUM_BIT)) {
			if (buffer.length) ffStrbufAppendC(buffer, ' ');
			ffPercentAppendNum(ff, buffer, device.battery, options.percent, buffer.length > 0, options.moduleArgs);
		}
		ffStrbufPutTo(ff, buffer);
	} else {
		const percentageNum = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, percentageNum, device.battery, options.percent, false, options.moduleArgs);
		const percentageBar = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, percentageBar, device.battery, options.percent, options.moduleArgs);
		ffPrintFormat(ff, name, index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(device.name, 'name'), FF_ARG.sb(device.serial, 'serial'), FF_ARG.sb(percentageNum, 'battery-percentage'), FF_ARG.sb(percentageBar, 'battery-percentage-bar'),
		]);
	}
}

async function ffPrintGamepad(ff: FF, options: FFGamepadOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffGamepadModuleInfo);
	const result: FFGamepadDevice[] = [];
	const error = await ffDetectGamepad(ff, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (!result.length) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No devices detected'); return false; }
	const filtered = result.filter(device => !options.ignores.some(ig => ffStrbufStartsWithIgnCase(device.name, ig)));
	if (!filtered.length) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'All devices are ignored'); return false; }
	let index = 0;
	for (const device of filtered) printDevice(ff, options, device, filtered.length > 1 ? ++index : 0);
	return true;
}

function ffParseGamepadJsonObject(ff: FF, options: FFGamepadOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'ignores')) {
			for (const elem of yyjson_arr_items(val)) if (yyjson_is_str(elem)) { const sb = new FFstrbuf(); ffStrbufInitJsonVal(sb, elem); options.ignores.push(sb); }
			continue;
		}
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffGamepadModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateGamepadJsonConfig(_ff: FF, options: FFGamepadOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	if (options.ignores.length > 0) { const ignores = yyjson_mut_obj_add_arr(doc, module, 'ignores'); for (const sb of options.ignores) yyjson_mut_arr_add_strncpy(doc, ignores, sb.chars, sb.length); }
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}
async function ffGenerateGamepadJsonResult(ff: FF, options: FFGamepadOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFGamepadDevice[] = [];
	const error = await ffDetectGamepad(ff, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const device of result) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'serial', device.serial);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', device.name);
		yyjson_mut_obj_add_uint(doc, obj, 'battery', device.battery);
		yyjson_mut_obj_add_bool(doc, obj, 'ignored', options.ignores.some(ig => ffStrbufStartsWithIgnCase(device.name, ig)));
	}
	return true;
}

export const ffGamepadModuleInfo = defineModule<FFGamepadOptions>('Gamepad', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Gamepad')), ignores: [], percent: { green: 50, yellow: 20, type: 0 } }),
	destroyOptions: () => {},
	parseJsonObject: ffParseGamepadJsonObject,
	printModule: ffPrintGamepad,
	generateJsonResult: ffGenerateGamepadJsonResult,
	generateJsonConfig: ffGenerateGamepadJsonConfig,
});
