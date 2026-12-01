// fastfetch 2.71.0 src/common/temps.h, src/common/impl/temps.c and
// src/common/impl/frequency.c. They live with GPU, their first translated
// user here, because the port adds no files under common/ (Battery keeps its
// own copy for the same reason); PhysicalDisk imports them from this file.
// ffTempsParseCommandOptions is left out: module command options were
// removed in 2.71.0 (ffParseModuleOptions exits 477 before any module parser).
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendDouble, ffStrbufAppendF, ffStrbufAppendS, ffStrbufAppendUInt } from '../../common/FFstrbuf';
import type { FFModuleArgs } from '../../common/option';
import { FASTFETCH_TEXT_MODIFIER_RESET } from '../../common/color';
import { FFSpaceBeforeUnitType, FFTemperatureUnit } from '../../common/instance';
import { u8 } from '../../common/libc';
import { unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_get_int, yyjson_is_bool, yyjson_is_int, yyjson_is_null, yyjson_is_obj, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_uint, yyjson_obj_get, type YyjsonMutDoc, type YyjsonStr, type YyjsonVal } from '../../3rdparty/yyjson';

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
		else if (ff.instance.config.display.colorOutput.length) ffStrbufAppendF(buffer, '\x1b[%sm', ff.instance.config.display.colorOutput.chars);
	}
}

// *useTemp and *config are written through STATE
export function ffTempsParseJsonObject(ff: FF, key: YyjsonVal, value: YyjsonVal, state: { temp: boolean; tempConfig: FFColorRangeConfig }): boolean {
	if (!unsafe_yyjson_equals_str(key, 'temp')) return false;
	if (yyjson_is_bool(value)) { state.temp = yyjson_get_bool(value); return true; }
	if (yyjson_is_null(value)) { state.temp = false; return true; }
	if (!yyjson_is_obj(value)) { ff.err('Error: usage: ' + (key as YyjsonStr).v + ' must be an object or a boolean\n'); ff.exit(480); }
	state.temp = true;
	const greenVal = yyjson_obj_get(value, 'green');
	if (greenVal) {
		if (!yyjson_is_int(greenVal)) { ff.err('Error: usage: temp.green must be an integer between 0 and 100\n'); ff.exit(480); }
		const num = yyjson_get_int(greenVal);
		if (num < 0 || num > 100) { ff.err('Error: usage: temp.green must be between 0 and 100\n'); ff.exit(480); }
		state.tempConfig.green = num & 0xff;
	}
	const yellowVal = yyjson_obj_get(value, 'yellow');
	if (yellowVal) {
		if (!yyjson_is_int(yellowVal)) { ff.err('Error: usage: temp.yellow must be an integer between 0 and 100\n'); ff.exit(480); }
		const num = yyjson_get_int(yellowVal);
		if (num < 0 || num > 100) { ff.err('Error: usage: temp.yellow must be between 0 and 100\n'); ff.exit(480); }
		state.tempConfig.yellow = num & 0xff;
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

// common/impl/frequency.c
export function ffFreqAppendNum(ff: FF, mhz: number, result: FFstrbuf): boolean {
	if (mhz === 0) return false;
	const options = ff.instance.config.display;
	const spaceBeforeUnit = options.freqSpaceBeforeUnit !== FFSpaceBeforeUnitType.NEVER;
	const ndigits = options.freqNdigits;
	if (ndigits >= 0) {
		ffStrbufAppendDouble(result, mhz / 1000, ndigits, true);
		if (spaceBeforeUnit) ffStrbufAppendC(result, ' ');
		ffStrbufAppendS(result, 'GHz');
	} else {
		ffStrbufAppendUInt(result, mhz);
		if (spaceBeforeUnit) ffStrbufAppendC(result, ' ');
		ffStrbufAppendS(result, 'MHz');
	}
	return true;
}
