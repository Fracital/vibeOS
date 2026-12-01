// fastfetch 2.71.0 src/modules/battery/battery.c and option.h.
// The temps helper (src/common/impl/temps.c / common/temps.h) is inlined here
// because the port cannot add files under common/; it is only reached when a
// battery is detected, which never happens in vibeOS.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS, ffStrbufClear, ffStrbufSetF, ffStrbufSetS, ffStrbufSubstrBefore } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, type FFPercentageModuleConfig, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { ffDurationAppendNum } from '../../common/impl/duration';
import { FASTFETCH_TEXT_MODIFIER_RESET } from '../../common/color';
import { FFSpaceBeforeUnitType, FFTemperatureUnit } from '../../common/instance';
import { u8 } from '../../common/libc';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_str, yyjson_is_bool, yyjson_get_bool, yyjson_is_null, yyjson_is_obj, yyjson_obj_get, yyjson_is_int, yyjson_get_int, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_int, yyjson_mut_obj_add_null, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_real, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_mut_arr_add_obj, yyjson_mut_arr_add_str, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import {
	ffDetectBattery, type FFBatteryResult, FF_BATTERY_TEMP_UNSET, FF_BATTERY_STATUS_AC_CONNECTED, FF_BATTERY_STATUS_CHARGING, FF_BATTERY_STATUS_CRITICAL,
	FF_BATTERY_STATUS_DISCHARGING, FF_BATTERY_STATUS_UNKNOWN, FF_BATTERY_STATUS_USB_CONNECTED, FF_BATTERY_STATUS_WIRELESS_CONNECTED,
} from '../../detection/battery/battery_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFColorRangeConfig { green: number; yellow: number }
export interface FFBatteryOptions { moduleArgs: FFModuleArgs; temp: boolean; tempConfig: FFColorRangeConfig; percent: FFPercentageModuleConfig }

// ffTempsAppendNum (common/impl/temps.c)
function ffTempsAppendNum(ff: FF, celsius: number, buffer: FFstrbuf, config: FFColorRangeConfig, module: FFModuleArgs): void {
	if (celsius === -Number.MAX_VALUE) return;
	const options = ff.instance.config.display;
	const colorGreen = options.tempColorGreen.chars, colorYellow = options.tempColorYellow.chars, colorRed = options.tempColorRed.chars;
	const green = config.green, yellow = config.yellow;
	if (!options.pipe) {
		if (green <= yellow) {
			if (celsius > yellow) ffStrbufAppendF(buffer, '\x1b[%sm', colorRed);
			else if (celsius > green) ffStrbufAppendF(buffer, '\x1b[%sm', colorYellow);
			else ffStrbufAppendF(buffer, '\x1b[%sm', colorGreen);
		} else {
			if (celsius < yellow) ffStrbufAppendF(buffer, '\x1b[%sm', colorRed);
			else if (celsius < green) ffStrbufAppendF(buffer, '\x1b[%sm', colorYellow);
			else ffStrbufAppendF(buffer, '\x1b[%sm', colorGreen);
		}
	}
	switch (options.tempUnit) {
		case FFTemperatureUnit.DEFAULT:
		case FFTemperatureUnit.CELSIUS:
			ffStrbufAppendF(buffer, '%.*f%s' + u8('°C'), options.tempNdigits, celsius, options.tempSpaceBeforeUnit === FFSpaceBeforeUnitType.ALWAYS ? ' ' : ''); break;
		case FFTemperatureUnit.FAHRENHEIT:
			ffStrbufAppendF(buffer, '%.*f%s' + u8('°F'), options.tempNdigits, celsius * 1.8 + 32, options.tempSpaceBeforeUnit === FFSpaceBeforeUnitType.ALWAYS ? ' ' : ''); break;
		case FFTemperatureUnit.KELVIN:
			ffStrbufAppendF(buffer, '%.*f%sK', options.tempNdigits, celsius + 273.15, options.tempSpaceBeforeUnit === FFSpaceBeforeUnitType.NEVER ? '' : ' '); break;
	}
	if (!options.pipe) {
		ffStrbufAppendS(buffer, FASTFETCH_TEXT_MODIFIER_RESET);
		if (module.outputColor.length) ffStrbufAppendF(buffer, '\x1b[%sm', module.outputColor.chars);
		else if (ff.instance.config.display.colorOutput.length) ffStrbufAppendF(buffer, '\x1b[%sm', ff.instance.config.display.colorOutput.chars);
	}
}
// ffTempsParseJsonObject: sets options.temp / options.tempConfig; true when matched
function tempsParseJson(ff: FF, key: YyjsonVal, value: YyjsonVal, options: FFBatteryOptions): boolean {
	if (!unsafe_yyjson_equals_str(key, 'temp')) return false;
	if (yyjson_is_bool(value)) { options.temp = yyjson_get_bool(value); return true; }
	if (yyjson_is_null(value)) { options.temp = false; return true; }
	if (!yyjson_is_obj(value)) { ff.err('Error: usage: ' + (yyjson_get_str(key) ?? '') + ' must be an object or a boolean\n'); ff.exit(480); }
	options.temp = true;
	const greenVal = yyjson_obj_get(value, 'green');
	if (greenVal) {
		if (!yyjson_is_int(greenVal)) { ff.err('Error: usage: temp.green must be an integer between 0 and 100\n'); ff.exit(480); }
		const num = yyjson_get_int(greenVal);
		if (num < 0 || num > 100) { ff.err('Error: usage: temp.green must be between 0 and 100\n'); ff.exit(480); }
		options.tempConfig.green = num & 0xff;
	}
	const yellowVal = yyjson_obj_get(value, 'yellow');
	if (yellowVal) {
		if (!yyjson_is_int(yellowVal)) { ff.err('Error: usage: temp.yellow must be an integer between 0 and 100\n'); ff.exit(480); }
		const num = yyjson_get_int(yellowVal);
		if (num < 0 || num > 100) { ff.err('Error: usage: temp.yellow must be between 0 and 100\n'); ff.exit(480); }
		options.tempConfig.yellow = num & 0xff;
	}
	return true;
}
function tempsGenerateJson(doc: YyjsonMutDoc, module: YyjsonVal, temp: boolean, config: FFColorRangeConfig): void {
	if (!temp) yyjson_mut_obj_add_bool(doc, module, 'temp', false);
	else {
		const t = yyjson_mut_obj_add_obj(doc, module, 'temp');
		yyjson_mut_obj_add_uint(doc, t, 'green', config.green);
		yyjson_mut_obj_add_uint(doc, t, 'yellow', config.yellow);
	}
}

function printBattery(ff: FF, options: FFBatteryOptions, result: FFBatteryResult, index: number): void {
	const name = ffModuleDisplayName(ff, ffBatteryModuleInfo);
	const key = new FFstrbuf();
	if (options.moduleArgs.key.length === 0) {
		if (result.modelName.length > 0) ffStrbufSetF(key, '%s (%s)', name, result.modelName.chars);
		else ffStrbufSetS(key, name);
	} else {
		ffStrbufClear(key);
		ffParseFormatString(ff, key, options.moduleArgs.key, [
			FF_ARG.uint8(index, 'index'), FF_ARG.sb(result.modelName, 'model-name'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
		]);
	}
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
		const str = new FFstrbuf();
		const showStatus = !(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT) && result.status;
		if (result.capacity >= 0) {
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, str, result.capacity, options.percent, options.moduleArgs);
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) {
				if (str.length > 0) ffStrbufAppendC(str, ' ');
				ffPercentAppendNum(ff, str, result.capacity, options.percent, str.length > 0, options.moduleArgs);
			}
			if (result.timeRemaining > 0) {
				if (str.length > 0) ffStrbufAppendS(str, ' (');
				ffDurationAppendNum(ff, result.timeRemaining >>> 0, str);
				ffStrbufAppendS(str, ' remaining)');
			}
		}
		if (showStatus) {
			const hasOtherInfo = str.length > 0;
			if (hasOtherInfo) ffStrbufAppendS(str, ' [');
			if (result.status & FF_BATTERY_STATUS_AC_CONNECTED) ffStrbufAppendS(str, 'AC Connected, ');
			if (result.status & FF_BATTERY_STATUS_USB_CONNECTED) ffStrbufAppendS(str, 'USB Connected, ');
			if (result.status & FF_BATTERY_STATUS_WIRELESS_CONNECTED) ffStrbufAppendS(str, 'Wireless Connected, ');
			if (result.status & FF_BATTERY_STATUS_CHARGING) ffStrbufAppendS(str, 'Charging, ');
			if (result.status & FF_BATTERY_STATUS_DISCHARGING) ffStrbufAppendS(str, 'Discharging, ');
			if (result.status & FF_BATTERY_STATUS_CRITICAL) ffStrbufAppendS(str, 'Critical, ');
			if (result.status & FF_BATTERY_STATUS_UNKNOWN) ffStrbufAppendS(str, 'Unknown, ');
			ffStrbufSubstrBefore(str, str.length - 2);
			if (hasOtherInfo) ffStrbufAppendC(str, ']');
		}
		if (result.temperature !== FF_BATTERY_TEMP_UNSET) {
			if (str.length > 0) ffStrbufAppendS(str, ' - ');
			ffTempsAppendNum(ff, result.temperature, str, options.tempConfig, options.moduleArgs);
		}
		ffStrbufPutTo(ff, str);
	} else {
		let timeRemaining = result.timeRemaining < 0 ? 0 : result.timeRemaining >>> 0;
		const seconds = timeRemaining % 60; timeRemaining = Math.floor(timeRemaining / 60);
		const minutes = timeRemaining % 60; timeRemaining = Math.floor(timeRemaining / 60);
		const hours = timeRemaining % 24; timeRemaining = Math.floor(timeRemaining / 24);
		const days = timeRemaining;
		const capacityNum = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, capacityNum, result.capacity, options.percent, false, options.moduleArgs);
		const capacityBar = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, capacityBar, result.capacity, options.percent, options.moduleArgs);
		const tempStr = new FFstrbuf();
		ffTempsAppendNum(ff, result.temperature, tempStr, options.tempConfig, options.moduleArgs);
		const timeStr = new FFstrbuf();
		if (result.timeRemaining > 0) ffDurationAppendNum(ff, result.timeRemaining >>> 0, timeStr);
		const status: FFstrbuf[] = [];
		if (result.status & FF_BATTERY_STATUS_AC_CONNECTED) status.push(new FFstrbuf('AC Connected'));
		if (result.status & FF_BATTERY_STATUS_USB_CONNECTED) status.push(new FFstrbuf('USB Connected'));
		if (result.status & FF_BATTERY_STATUS_WIRELESS_CONNECTED) status.push(new FFstrbuf('Wireless Connected'));
		if (result.status & FF_BATTERY_STATUS_CHARGING) status.push(new FFstrbuf('Charging'));
		if (result.status & FF_BATTERY_STATUS_DISCHARGING) status.push(new FFstrbuf('Discharging'));
		if (result.status & FF_BATTERY_STATUS_CRITICAL) status.push(new FFstrbuf('Critical'));
		if (result.status & FF_BATTERY_STATUS_UNKNOWN) status.push(new FFstrbuf('Unknown'));
		ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
			FF_ARG.sb(result.manufacturer, 'manufacturer'), FF_ARG.sb(result.modelName, 'model-name'), FF_ARG.sb(result.technology, 'technology'),
			FF_ARG.sb(capacityNum, 'capacity'), FF_ARG.list(status, 'status'), FF_ARG.sb(tempStr, 'temperature'), FF_ARG.uint(result.cycleCount, 'cycle-count'),
			FF_ARG.sb(result.serial, 'serial'), FF_ARG.sb(result.manufactureDate, 'manufacture-date'), FF_ARG.sb(capacityBar, 'capacity-bar'),
			FF_ARG.uint(days, 'time-days'), FF_ARG.uint(hours, 'time-hours'), FF_ARG.uint(minutes, 'time-minutes'), FF_ARG.uint(seconds, 'time-seconds'), FF_ARG.sb(timeStr, 'time-formatted'),
		]);
	}
}

async function ffPrintBattery(ff: FF, options: FFBatteryOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffBatteryModuleInfo);
	const results: FFBatteryResult[] = [];
	const error = await ffDetectBattery(ff, options, results);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (results.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', 'No batteries found'); return false; }
	for (let i = 0; i < results.length; i++) printBattery(ff, options, results[i], results.length === 1 ? 0 : (i + 1) & 0xff);
	return true;
}

function ffParseBatteryJsonObject(ff: FF, options: FFBatteryOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (tempsParseJson(ff, key, val, options)) continue;
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffBatteryModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateBatteryJsonConfig(_ff: FF, options: FFBatteryOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	tempsGenerateJson(doc, module, options.temp, options.tempConfig);
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}
async function ffGenerateBatteryJsonResult(ff: FF, options: FFBatteryOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const results: FFBatteryResult[] = [];
	const error = await ffDetectBattery(ff, options, results);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const battery of results) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_real(doc, obj, 'capacity', battery.capacity);
		yyjson_mut_obj_add_strbuf(doc, obj, 'manufacturer', battery.manufacturer);
		yyjson_mut_obj_add_strbuf(doc, obj, 'manufactureDate', battery.manufactureDate);
		yyjson_mut_obj_add_strbuf(doc, obj, 'modelName', battery.modelName);
		yyjson_mut_obj_add_strbuf(doc, obj, 'technology', battery.technology);
		yyjson_mut_obj_add_strbuf(doc, obj, 'serial', battery.serial);
		if (battery.temperature !== FF_BATTERY_TEMP_UNSET) yyjson_mut_obj_add_real(doc, obj, 'temperature', battery.temperature);
		else yyjson_mut_obj_add_null(doc, obj, 'temperature');
		yyjson_mut_obj_add_uint(doc, obj, 'cycleCount', battery.cycleCount);
		if (battery.timeRemaining > 0) yyjson_mut_obj_add_int(doc, obj, 'timeRemaining', battery.timeRemaining);
		else yyjson_mut_obj_add_null(doc, obj, 'timeRemaining');
		const status = yyjson_mut_obj_add_arr(doc, obj, 'status');
		if (battery.status & FF_BATTERY_STATUS_AC_CONNECTED) yyjson_mut_arr_add_str(doc, status, 'AC Connected');
		if (battery.status & FF_BATTERY_STATUS_USB_CONNECTED) yyjson_mut_arr_add_str(doc, status, 'USB Connected');
		if (battery.status & FF_BATTERY_STATUS_WIRELESS_CONNECTED) yyjson_mut_arr_add_str(doc, status, 'Wireless Connected');
		if (battery.status & FF_BATTERY_STATUS_CHARGING) yyjson_mut_arr_add_str(doc, status, 'Charging');
		if (battery.status & FF_BATTERY_STATUS_DISCHARGING) yyjson_mut_arr_add_str(doc, status, 'Discharging');
		if (battery.status & FF_BATTERY_STATUS_CRITICAL) yyjson_mut_arr_add_str(doc, status, 'Critical');
		if (battery.status & FF_BATTERY_STATUS_UNKNOWN) yyjson_mut_arr_add_str(doc, status, 'Unknown');
	}
	return true;
}

export const ffBatteryModuleInfo = defineModule<FFBatteryOptions>('Battery', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Battery')), temp: false, tempConfig: { green: 60, yellow: 80 }, percent: { green: 50, yellow: 20, type: 0 } }),
	destroyOptions: () => {},
	parseJsonObject: ffParseBatteryJsonObject,
	printModule: ffPrintBattery,
	generateJsonResult: ffGenerateBatteryJsonResult,
	generateJsonConfig: ffGenerateBatteryJsonConfig,
});
