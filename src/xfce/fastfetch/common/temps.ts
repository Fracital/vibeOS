// fastfetch 2.71.0 src/common/temps.h and src/common/impl/temps.c.
// modules/battery/battery.ts keeps its own inlined copy (written when no new
// file could go under common/); this is the shared one for CPU and later users.
import type { FF } from './ff';
import { FFstrbuf, ffStrbufAppendF, ffStrbufAppendS } from './FFstrbuf';
import type { FFModuleArgs } from './option';
import { FASTFETCH_TEXT_MODIFIER_RESET } from './color';
import { FFSpaceBeforeUnitType, FFTemperatureUnit } from './instance';
import { u8 } from './libc';
import { yyjson_get_str, yyjson_is_bool, yyjson_get_bool, yyjson_is_null, yyjson_is_obj, yyjson_obj_get, yyjson_is_int, yyjson_get_int, unsafe_yyjson_equals_str, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../3rdparty/yyjson';

export interface FFColorRangeConfig { green: number; yellow: number }

export function ffTempsAppendNum(ff: FF, celsius: number, buffer: FFstrbuf, config: FFColorRangeConfig, module: FFModuleArgs): void {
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
		else if (options.colorOutput.length) ffStrbufAppendF(buffer, '\x1b[%sm', options.colorOutput.chars);
	}
}

// ffTempsParseJsonObject: USETEMP is { value } because C writes through bool*
export function ffTempsParseJsonObject(ff: FF, key: YyjsonVal, value: YyjsonVal, useTemp: { value: boolean }, config: FFColorRangeConfig): boolean {
	if (!unsafe_yyjson_equals_str(key, 'temp')) return false;
	if (yyjson_is_bool(value)) { useTemp.value = yyjson_get_bool(value); return true; }
	if (yyjson_is_null(value)) { useTemp.value = false; return true; }
	if (!yyjson_is_obj(value)) { ff.err('Error: usage: ' + (yyjson_get_str(key) ?? '') + ' must be an object or a boolean\n'); ff.exit(480); }
	useTemp.value = true;
	const greenVal = yyjson_obj_get(value, 'green');
	if (greenVal) {
		if (!yyjson_is_int(greenVal)) { ff.err('Error: usage: temp.green must be an integer between 0 and 100\n'); ff.exit(480); }
		const num = yyjson_get_int(greenVal);
		if (num < 0 || num > 100) { ff.err('Error: usage: temp.green must be between 0 and 100\n'); ff.exit(480); }
		config.green = num & 0xff;
	}
	const yellowVal = yyjson_obj_get(value, 'yellow');
	if (yellowVal) {
		if (!yyjson_is_int(yellowVal)) { ff.err('Error: usage: temp.yellow must be an integer between 0 and 100\n'); ff.exit(480); }
		const num = yyjson_get_int(yellowVal);
		if (num < 0 || num > 100) { ff.err('Error: usage: temp.yellow must be between 0 and 100\n'); ff.exit(480); }
		config.yellow = num & 0xff;
	}
	return true;
}

export function ffTempsGenerateJsonConfig(doc: YyjsonMutDoc, module: YyjsonVal, temp: boolean, config: FFColorRangeConfig): void {
	if (!temp) yyjson_mut_obj_add_bool(doc, module, 'temp', false);
	else {
		const t = yyjson_mut_obj_add_obj(doc, module, 'temp');
		yyjson_mut_obj_add_uint(doc, t, 'green', config.green);
		yyjson_mut_obj_add_uint(doc, t, 'yellow', config.yellow);
	}
}
