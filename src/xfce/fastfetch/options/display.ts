// fastfetch 2.71.0 src/options/display.c. keyLanguage holds the language
// member name instead of offsetof (FFModuleDisplayName, member).
import type { FF } from '../common/ff';
import type { FFdata } from '../common/ffdata';
import { FFstrbuf, ffStrbufSet, ffStrbufSetJsonVal, ffStrbufClear, ffStrbufSetStatic, ffStrbufSubstrBeforeFirstC, ffStrbufLowerCase, ffStrbufEqualS, ffStrbufInitJsonVal } from '../common/FFstrbuf';
import { ffOptionParseColor, ffOptionParseBoolean, ffOptionParseString, ffOptionParseUInt32, ffOptionParseInt32, ffOptionParseEnum, type FFKeyValuePair } from '../common/option';
import { ffJsonConfigParseEnum } from '../common/impl/jsonconfig';
import { ffPercentParseTypeJsonConfig, FF_PERCENTAGE_TYPE_NUM_BIT, FF_PERCENTAGE_TYPE_NUM_COLOR_BIT, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_BAR_MONOCHROME_BIT } from '../common/percent';
import { ffStrEqualsIgnCase, ffStrStartsWithIgnCase } from '../common/strutil';
import { FFFractionTrailingZerosType, FFModuleKeyType, FFSizeBinaryPrefixType, FFSpaceBeforeUnitType, FFTemperatureUnit, type FFOptionsDisplay } from '../common/instance';
import * as C from '../common/color';
import { sprintf, strtoul, u8 } from '../common/libc';
import { ffDetectLocale } from '../detection/locale/locale';
import { ffDetectTerminalTheme } from '../detection/terminaltheme/terminaltheme';
import {
	type YyjsonVal, yyjson_obj_get, yyjson_is_obj, yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_is_bool, yyjson_get_bool, yyjson_is_uint, yyjson_get_uint,
	yyjson_is_str, yyjson_get_str, yyjson_is_null, yyjson_is_int, yyjson_get_int, yyjson_is_arr, yyjson_arr_items,
	yyjson_mut_obj_add_obj, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_int, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_str, yyjson_mut_obj_add_uint,
	yyjson_mut_obj_add_arr, yyjson_mut_arr_add_str, yyjson_mut_obj_add_null, yyjson_mut_arr_add_strbuf, type YyjsonMutDoc,
} from '../3rdparty/yyjson';

const LANGS = ['en', 'ar', 'cs', 'de', 'es', 'fi', 'fr', 'gl', 'he', 'id', 'it', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'uk', 'vi'];
const SPACE_BEFORE_UNIT: readonly FFKeyValuePair[] = [['default', FFSpaceBeforeUnitType.DEFAULT], ['always', FFSpaceBeforeUnitType.ALWAYS], ['never', FFSpaceBeforeUnitType.NEVER]];
const KEY_TYPES: readonly FFKeyValuePair[] = [['none', FFModuleKeyType.NONE], ['string', FFModuleKeyType.STRING], ['icon', FFModuleKeyType.ICON], ['both', FFModuleKeyType.BOTH], ['both-0', FFModuleKeyType.BOTH_0], ['both-1', FFModuleKeyType.BOTH_1], ['both-2', FFModuleKeyType.BOTH_2], ['both-3', FFModuleKeyType.BOTH_3], ['both-4', FFModuleKeyType.BOTH_4]];
const MAX_PREFIX: readonly FFKeyValuePair[] = [['B', 0], ['kB', 1], ['MB', 2], ['GB', 3], ['TB', 4], ['PB', 5], ['EB', 6], ['ZB', 7], ['YB', 8]];
const BINARY_PREFIX: readonly FFKeyValuePair[] = [['iec', FFSizeBinaryPrefixType.IEC], ['si', FFSizeBinaryPrefixType.SI], ['jedec', FFSizeBinaryPrefixType.JEDEC]];
const TEMP_UNIT: readonly FFKeyValuePair[] = [['DEFAULT', FFTemperatureUnit.DEFAULT], ['D', FFTemperatureUnit.DEFAULT], ['CELSIUS', FFTemperatureUnit.CELSIUS], ['C', FFTemperatureUnit.CELSIUS], ['FAHRENHEIT', FFTemperatureUnit.FAHRENHEIT], ['F', FFTemperatureUnit.FAHRENHEIT], ['KELVIN', FFTemperatureUnit.KELVIN], ['K', FFTemperatureUnit.KELVIN]];
const TRAILING_ZEROS: readonly FFKeyValuePair[] = [['default', FFFractionTrailingZerosType.DEFAULT], ['always', FFFractionTrailingZerosType.ALWAYS], ['never', FFFractionTrailingZerosType.NEVER]];

// the FFModuleDisplayName member for LANGUAGE (detected from the locale when empty)
async function optionParseLanguageString(ff: FF, language: FFstrbuf): Promise<string> {
	const detected = language.length === 0;
	if (detected) {
		const error = await ffDetectLocale(ff, language);
		if (error !== null) {
			ff.err(sprintf('ffDetectLocale: %s\n', error));
			ff.exit(477);
		}
	}
	ffStrbufSubstrBeforeFirstC(language, '.');
	ffStrbufSubstrBeforeFirstC(language, '@');
	ffStrbufLowerCase(language);
	const fail = (): string => {
		if (detected) return 'en';
		ff.err(sprintf("Error: Language '%s' is not supported\n", language.chars));
		ff.exit(477);
	};
	if (language.length <= 1) {
		if (language.chars[0] === 'c') return 'en';
		return fail();
	} else if (language.length > 2) {
		if (language.chars[2] === '-') language.chars = language.chars.slice(0, 2) + '_' + language.chars.slice(3);
		else if (language.chars[2] !== '_') return fail();
	}
	const two = language.chars.slice(0, 2);
	if (LANGS.includes(two)) return two;
	if (two === 'zh') {
		if (ffStrbufEqualS(language, 'zh_cn')) return 'zh_CN';
		if (ffStrbufEqualS(language, 'zh_tw')) return 'zh_TW';
	}
	return fail();
}

export async function ffOptionsParseDisplayJsonConfig(ff: FF, options: FFOptionsDisplay, root: YyjsonVal, pkey: { key: YyjsonVal | null }): Promise<string | null> {
	const object = yyjson_obj_get(root, 'display');
	if (!object) return null;
	if (!yyjson_is_obj(object)) return "Property 'display' must be an object";
	for (const [key, val] of yyjson_obj_entries(object)) {
		pkey.key = key;
		const is = (s: string) => unsafe_yyjson_equals_str(key, s);
		const sbu = (v: YyjsonVal): [string | null, number] => ffJsonConfigParseEnum(v, SPACE_BEFORE_UNIT);
		if (is('stat')) {
			if (yyjson_is_bool(val)) {
				if (yyjson_get_bool(val)) { options.stat = 0; options.showErrors = true; }
				else options.stat = -1;
			} else if (yyjson_is_uint(val)) {
				options.stat = Number(BigInt.asIntN(32, yyjson_get_uint(val)));
				options.showErrors = true;
			} else return 'display.stat must be a boolean or a positive integer';
		} else if (is('pipe')) options.pipe = yyjson_get_bool(val);
		else if (is('showErrors')) options.showErrors = yyjson_get_bool(val);
		else if (is('disableLinewrap')) options.disableLinewrap = yyjson_get_bool(val);
		else if (is('hideCursor')) options.hideCursor = yyjson_get_bool(val);
		else if (is('separator')) ffStrbufSetJsonVal(options.keyValueSeparator, val);
		else if (is('color')) {
			if (yyjson_is_str(val)) {
				ffOptionParseColor(ff, val.v, options.colorKeys);
				ffStrbufSet(options.colorTitle, options.colorKeys);
			} else if (yyjson_is_obj(val)) {
				const colorKeys = yyjson_obj_get(val, 'keys');
				if (colorKeys) ffOptionParseColor(ff, yyjson_get_str(colorKeys), options.colorKeys);
				const colorTitle = yyjson_obj_get(val, 'title');
				if (colorTitle) ffOptionParseColor(ff, yyjson_get_str(colorTitle), options.colorTitle);
				const colorOutput = yyjson_obj_get(val, 'output');
				if (colorOutput) ffOptionParseColor(ff, yyjson_get_str(colorOutput), options.colorOutput);
				const colorSeparator = yyjson_obj_get(val, 'separator');
				if (colorSeparator) ffOptionParseColor(ff, yyjson_get_str(colorSeparator), options.colorSeparator);
			} else return 'display.color must be either a string or an object';
		} else if (is('brightColor')) options.brightColor = yyjson_get_bool(val);
		else if (is('duration')) {
			if (!yyjson_is_obj(val)) return 'display.duration must be an object';
			const abbreviation = yyjson_obj_get(val, 'abbreviation');
			if (abbreviation) options.durationAbbreviation = yyjson_get_bool(abbreviation);
			const spaceBeforeUnit = yyjson_obj_get(val, 'spaceBeforeUnit');
			if (spaceBeforeUnit) { const [e, v] = sbu(spaceBeforeUnit); if (e) return e; options.durationSpaceBeforeUnit = v; }
		} else if (is('size')) {
			if (!yyjson_is_obj(val)) return 'display.size must be an object';
			const maxPrefix = yyjson_obj_get(val, 'maxPrefix');
			if (maxPrefix) { const [e, v] = ffJsonConfigParseEnum(maxPrefix, MAX_PREFIX); if (e) return e; options.sizeMaxPrefix = v; }
			const binaryPrefix = yyjson_obj_get(val, 'binaryPrefix');
			if (binaryPrefix) { const [e, v] = ffJsonConfigParseEnum(binaryPrefix, BINARY_PREFIX); if (e) return e; options.sizeBinaryPrefix = v; }
			const ndigits = yyjson_obj_get(val, 'ndigits');
			if (ndigits) {
				if (!yyjson_is_uint(ndigits)) return 'display.size.ndigits must be an unsigned integer';
				const n = yyjson_get_uint(ndigits);
				if (n > 9n) return 'display.size.ndigits must be between 0 and 9';
				options.sizeNdigits = Number(n);
			}
			const spaceBeforeUnit = yyjson_obj_get(val, 'spaceBeforeUnit');
			if (spaceBeforeUnit) { const [e, v] = sbu(spaceBeforeUnit); if (e) return e; options.sizeSpaceBeforeUnit = v; }
		} else if (is('temp')) {
			if (!yyjson_is_obj(val)) return 'display.temp must be an object';
			const unit = yyjson_obj_get(val, 'unit');
			if (unit) { const [e, v] = ffJsonConfigParseEnum(unit, TEMP_UNIT); if (e) return e; options.tempUnit = v; }
			const ndigits = yyjson_obj_get(val, 'ndigits');
			if (ndigits) {
				if (!yyjson_is_uint(ndigits)) return 'display.temp.ndigits must be an unsigned integer';
				const n = yyjson_get_uint(ndigits);
				if (n > 9n) return 'display.temp.ndigits must be between 0 and 9';
				options.tempNdigits = Number(n);
			}
			const color = yyjson_obj_get(val, 'color');
			if (color) {
				if (!yyjson_is_obj(color)) return 'display.temp.color must be an object';
				const green = yyjson_obj_get(color, 'green');
				if (green) ffOptionParseColor(ff, yyjson_get_str(green), options.tempColorGreen);
				const yellow = yyjson_obj_get(color, 'yellow');
				if (yellow) ffOptionParseColor(ff, yyjson_get_str(yellow), options.tempColorYellow);
				const red = yyjson_obj_get(color, 'red');
				if (red) ffOptionParseColor(ff, yyjson_get_str(red), options.tempColorRed);
			}
			const spaceBeforeUnit = yyjson_obj_get(val, 'spaceBeforeUnit');
			if (spaceBeforeUnit) { const [e, v] = sbu(spaceBeforeUnit); if (e) return e; options.tempSpaceBeforeUnit = v; }
		} else if (is('percent')) {
			if (!yyjson_is_obj(val)) return 'display.percent must be an object';
			const type = yyjson_obj_get(val, 'type');
			if (type) {
				const r = { type: options.percentType };
				const error = ffPercentParseTypeJsonConfig(type, r);
				if (error) return error;
				options.percentType = r.type;
			}
			const ndigits = yyjson_obj_get(val, 'ndigits');
			if (ndigits) {
				if (!yyjson_is_uint(ndigits)) return 'display.percent.ndigits must be an unsigned integer';
				const n = yyjson_get_uint(ndigits);
				if (n > 9n) return 'display.percent.ndigits must be between 0 and 9';
				options.percentNdigits = Number(n);
			}
			const color = yyjson_obj_get(val, 'color');
			if (color) {
				if (!yyjson_is_obj(color)) return 'display.percent.color must be an object';
				const green = yyjson_obj_get(color, 'green');
				if (green) ffOptionParseColor(ff, yyjson_get_str(green), options.percentColorGreen);
				const yellow = yyjson_obj_get(color, 'yellow');
				if (yellow) ffOptionParseColor(ff, yyjson_get_str(yellow), options.percentColorYellow);
				const red = yyjson_obj_get(color, 'red');
				if (red) ffOptionParseColor(ff, yyjson_get_str(red), options.percentColorRed);
			}
			const spaceBeforeUnit = yyjson_obj_get(val, 'spaceBeforeUnit');
			if (spaceBeforeUnit) { const [e, v] = sbu(spaceBeforeUnit); if (e) return e; options.percentSpaceBeforeUnit = v; }
			const width = yyjson_obj_get(val, 'width');
			if (width) options.percentWidth = Number(yyjson_get_uint(width) & 0xffn);
		} else if (is('bar')) {
			if (!yyjson_is_obj(val)) return 'display.bar must be an object';
			const char_ = yyjson_obj_get(val, 'char');
			if (char_) {
				if (!yyjson_is_obj(char_)) return 'display.bar.char must be an object';
				const charElapsed = yyjson_obj_get(char_, 'elapsed');
				if (charElapsed) ffStrbufSetJsonVal(options.barCharElapsed, charElapsed);
				const charTotal = yyjson_obj_get(char_, 'total');
				if (charTotal) ffStrbufSetJsonVal(options.barCharTotal, charTotal);
			} else {
				if (yyjson_obj_get(val, 'charElapsed')) return 'display.bar.charElapsed has been renamed to display.bar.char.elapsed.';
				if (yyjson_obj_get(val, 'charTotal')) return 'display.bar.charTotal has been renamed to display.bar.char.total.';
			}
			const border = yyjson_obj_get(val, 'border');
			if (border) {
				if (yyjson_is_null(border)) {
					ffStrbufClear(options.barBorderLeft); ffStrbufClear(options.barBorderRight);
					ffStrbufClear(options.barBorderLeftElapsed); ffStrbufClear(options.barBorderRightElapsed);
				} else {
					if (!yyjson_is_obj(border)) return 'display.bar.border must be an object';
					const l = yyjson_obj_get(border, 'left'); if (l) ffStrbufSetJsonVal(options.barBorderLeft, l);
					const r = yyjson_obj_get(border, 'right'); if (r) ffStrbufSetJsonVal(options.barBorderRight, r);
					const le = yyjson_obj_get(border, 'leftElapsed'); if (le) ffStrbufSetJsonVal(options.barBorderLeftElapsed, le);
					const re = yyjson_obj_get(border, 'rightElapsed'); if (re) ffStrbufSetJsonVal(options.barBorderRightElapsed, re);
				}
			} else {
				if (yyjson_obj_get(val, 'borderLeft')) return 'display.bar.borderLeft has been renamed to display.bar.border.left.';
				if (yyjson_obj_get(val, 'borderRight')) return 'display.bar.borderRight has been renamed to display.bar.border.right.';
			}
			const color = yyjson_obj_get(val, 'color');
			if (color) {
				if (yyjson_is_null(color)) {
					ffStrbufClear(options.barColorElapsed); ffStrbufClear(options.barColorTotal); ffStrbufClear(options.barColorBorder);
				} else {
					if (!yyjson_is_obj(color)) return 'display.bar.color must be an object';
					const colorElapsed = yyjson_obj_get(color, 'elapsed');
					if (colorElapsed) {
						const value = yyjson_get_str(colorElapsed);
						if (value === null) ffStrbufClear(options.barColorElapsed);
						else if (ffStrEqualsIgnCase(value, 'auto')) ffStrbufSetStatic(options.barColorElapsed, 'auto');
						else ffOptionParseColor(ff, value, options.barColorElapsed);
					}
					const colorTotal = yyjson_obj_get(color, 'total');
					if (colorTotal) ffOptionParseColor(ff, yyjson_get_str(colorTotal), options.barColorTotal);
					const colorBorder = yyjson_obj_get(color, 'border');
					if (colorBorder) ffOptionParseColor(ff, yyjson_get_str(colorBorder), options.barColorBorder);
				}
			}
			const width = yyjson_obj_get(val, 'width');
			if (width) options.barWidth = Number(yyjson_get_uint(width) & 0xffn);
		} else if (is('fraction')) {
			if (!yyjson_is_obj(val)) return 'display.fraction must be an object';
			const ndigits = yyjson_obj_get(val, 'ndigits');
			if (ndigits) {
				if (yyjson_is_null(ndigits)) options.fractionNdigits = -1;
				else {
					if (!yyjson_is_int(ndigits)) return 'display.fraction.ndigits must be an integer';
					const n = yyjson_get_int(ndigits);
					if (n < -1 || n > 9) return 'display.fraction.ndigits must be between -1 and 9';
					options.fractionNdigits = n;
				}
			}
			const trailingZeros = yyjson_obj_get(val, 'trailingZeros');
			if (trailingZeros) {
				if (yyjson_is_null(trailingZeros)) options.fractionTrailingZeros = FFFractionTrailingZerosType.DEFAULT;
				else { const [e, v] = ffJsonConfigParseEnum(trailingZeros, TRAILING_ZEROS); if (e) return e; options.fractionTrailingZeros = v; }
			}
		} else if (is('noBuffer')) options.noBuffer = yyjson_get_bool(val);
		else if (is('key')) {
			if (!yyjson_is_obj(val)) return 'display.key must be an object';
			const width = yyjson_obj_get(val, 'width');
			if (width) options.keyWidth = Number(yyjson_get_uint(width) & 0xffffn);
			const type = yyjson_obj_get(val, 'type');
			if (type) { const [e, v] = ffJsonConfigParseEnum(type, KEY_TYPES); if (e) return e; options.keyType = v & 0xff; }
			const paddingLeft = yyjson_obj_get(val, 'paddingLeft');
			if (paddingLeft) options.keyPaddingLeft = Number(yyjson_get_uint(paddingLeft) & 0xffffn);
			const language = yyjson_obj_get(val, 'language');
			if (language) {
				const languageBuffer = new FFstrbuf();
				if (yyjson_is_str(language)) ffStrbufSetJsonVal(languageBuffer, language);
				else if (!yyjson_is_null(language)) return 'display.key.language must be a string or null';
				options.keyLanguage = await optionParseLanguageString(ff, languageBuffer);
			}
		} else if (is('constants')) {
			if (!yyjson_is_arr(val)) return 'display.constants must be an array';
			for (const item of yyjson_arr_items(val)) {
				const buffer = new FFstrbuf();
				ffStrbufInitJsonVal(buffer, item);
				options.constants.push(buffer);
			}
		} else if (is('freq')) {
			if (!yyjson_is_obj(val)) return 'display.freq must be an object';
			const ndigits = yyjson_obj_get(val, 'ndigits');
			if (ndigits) {
				if (yyjson_is_null(ndigits)) options.freqNdigits = -1;
				else {
					if (!yyjson_is_int(ndigits)) return 'display.freq.ndigits must be an integer';
					const n = yyjson_get_int(ndigits);
					if (n < -1 || n > 9) return 'display.freq.ndigits must be between -1 and 9';
					options.freqNdigits = n;
				}
			}
			const spaceBeforeUnit = yyjson_obj_get(val, 'spaceBeforeUnit');
			if (spaceBeforeUnit) { const [e, v] = sbu(spaceBeforeUnit); if (e) return e; options.freqSpaceBeforeUnit = v; }
		} else if (is('common')) {
			if (!yyjson_is_obj(val)) return 'display.common must be an object';
			const ndigits = yyjson_obj_get(val, 'ndigits');
			if (ndigits) {
				if (!yyjson_is_uint(ndigits)) return 'display.common.ndigits must be an unsigned integer';
				const n = yyjson_get_uint(ndigits);
				if (n > 9n) return 'display.common.ndigits must be between 0 and 9';
				options.fractionNdigits = options.freqNdigits = options.percentNdigits = options.sizeNdigits = options.tempNdigits = Number(n);
			}
			const spaceBeforeUnit = yyjson_obj_get(val, 'spaceBeforeUnit');
			if (spaceBeforeUnit) {
				const [e, v] = sbu(spaceBeforeUnit);
				if (e) return e;
				options.durationSpaceBeforeUnit = options.freqSpaceBeforeUnit = options.percentSpaceBeforeUnit = options.sizeSpaceBeforeUnit = options.tempSpaceBeforeUnit = v;
			}
		} else return 'Unknown display property';
	}
	return null;
}

function optionCheckString(ff: FF, key: string, value: string | null): void {
	if (value === null) {
		ff.err(sprintf('Error: usage: %s <str>\n', key));
		ff.exit(477);
	}
}

export async function ffOptionsParseDisplayCommandLine(ff: FF, options: FFOptionsDisplay, key: string, value: string | null): Promise<boolean> {
	const eq = (s: string) => ffStrEqualsIgnCase(key, s);
	if (eq('--stat')) {
		if (ffOptionParseBoolean(value)) { options.stat = 0; options.showErrors = true; }
		else if (value !== null) {
			const [num, end] = strtoul(value, 0, 10);
			if (end === value.length) { options.stat = num | 0; options.showErrors = true; }
			else options.stat = -1;
		} else options.stat = -1;
	} else if (eq('--pipe')) options.pipe = ffOptionParseBoolean(value);
	else if (eq('--show-errors')) options.showErrors = ffOptionParseBoolean(value);
	else if (eq('--debug')) {
		ff.err('--debug is only available in debug builds\n');
		ff.exit(477);
	} else if (eq('--disable-linewrap')) options.disableLinewrap = ffOptionParseBoolean(value);
	else if (eq('--hide-cursor')) options.hideCursor = ffOptionParseBoolean(value);
	else if (eq('--separator')) ffOptionParseString(ff, key, value, options.keyValueSeparator);
	else if (eq('--color')) {
		optionCheckString(ff, key, value);
		ffOptionParseColor(ff, value, options.colorKeys);
		ffStrbufSet(options.colorTitle, options.colorKeys);
	} else if (ffStrStartsWithIgnCase(key, '--color-')) {
		const subkey = key.slice('--color-'.length);
		const target = ffStrEqualsIgnCase(subkey, 'keys') ? options.colorKeys : ffStrEqualsIgnCase(subkey, 'title') ? options.colorTitle
			: ffStrEqualsIgnCase(subkey, 'output') ? options.colorOutput : ffStrEqualsIgnCase(subkey, 'separator') ? options.colorSeparator : null;
		if (!target) return false;
		optionCheckString(ff, key, value);
		ffOptionParseColor(ff, value, target);
	} else if (ffStrStartsWithIgnCase(key, '--key-')) {
		const subkey = key.slice('--key-'.length);
		if (ffStrEqualsIgnCase(subkey, 'width')) options.keyWidth = ffOptionParseUInt32(ff, key, value) & 0xffff;
		else if (ffStrEqualsIgnCase(subkey, 'type')) options.keyType = ffOptionParseEnum(ff, key, value, KEY_TYPES) & 0xff;
		else if (ffStrEqualsIgnCase(subkey, 'padding-left')) options.keyPaddingLeft = ffOptionParseUInt32(ff, key, value) & 0xffff;
		else if (ffStrEqualsIgnCase(subkey, 'language')) {
			// ffStrbufCreateS (nullptr) is an empty buffer: detect from the locale
			const language = new FFstrbuf(value ?? '');
			options.keyLanguage = await optionParseLanguageString(ff, language);
		} else return false;
	} else if (eq('--bright-color')) options.brightColor = ffOptionParseBoolean(value);
	else if (eq('--binary-prefix')) {
		ff.err('--binary-prefix has been renamed to --size-binary-prefix\n');
		ff.exit(477);
	} else if (ffStrStartsWithIgnCase(key, '--duration-')) {
		const subkey = key.slice('--duration-'.length);
		if (ffStrEqualsIgnCase(subkey, 'abbreviation')) options.durationAbbreviation = ffOptionParseBoolean(value);
		else if (ffStrEqualsIgnCase(subkey, 'space-before-unit')) options.durationSpaceBeforeUnit = ffOptionParseEnum(ff, key, value, SPACE_BEFORE_UNIT);
		else return false;
	} else if (ffStrStartsWithIgnCase(key, '--size-')) {
		const subkey = key.slice('--size-'.length);
		if (ffStrEqualsIgnCase(subkey, 'binary-prefix')) options.sizeBinaryPrefix = ffOptionParseEnum(ff, key, value, BINARY_PREFIX);
		else if (ffStrEqualsIgnCase(subkey, 'ndigits')) {
			const num = ffOptionParseUInt32(ff, key, value);
			if (num > 9) {
				ff.err(sprintf('Error: %s must be between 0 and 9\n', key));
				ff.exit(479);
			}
			options.sizeNdigits = num;
		} else if (ffStrEqualsIgnCase(subkey, 'max-prefix')) options.sizeMaxPrefix = ffOptionParseEnum(ff, key, value, MAX_PREFIX) & 0xff;
		else if (ffStrEqualsIgnCase(subkey, 'space-before-unit')) options.sizeSpaceBeforeUnit = ffOptionParseEnum(ff, key, value, SPACE_BEFORE_UNIT);
		else return false;
	} else if (ffStrStartsWithIgnCase(key, '--temp-')) {
		const subkey = key.slice('--temp-'.length);
		if (ffStrEqualsIgnCase(subkey, 'unit')) options.tempUnit = ffOptionParseEnum(ff, key, value, TEMP_UNIT);
		else if (ffStrEqualsIgnCase(subkey, 'ndigits')) options.tempNdigits = ffOptionParseUInt32(ff, key, value) & 0xff;
		else if (ffStrEqualsIgnCase(subkey, 'color-green')) ffOptionParseColor(ff, value, options.tempColorGreen);
		else if (ffStrEqualsIgnCase(subkey, 'color-yellow')) ffOptionParseColor(ff, value, options.tempColorYellow);
		else if (ffStrEqualsIgnCase(subkey, 'color-red')) ffOptionParseColor(ff, value, options.tempColorRed);
		else if (ffStrEqualsIgnCase(subkey, 'space-before-unit')) options.tempSpaceBeforeUnit = ffOptionParseEnum(ff, key, value, SPACE_BEFORE_UNIT);
		else return false;
	} else if (ffStrStartsWithIgnCase(key, '--percent-')) {
		const subkey = key.slice('--percent-'.length);
		if (ffStrEqualsIgnCase(subkey, 'type')) options.percentType = ffOptionParseUInt32(ff, key, value) & 0xff;
		else if (ffStrEqualsIgnCase(subkey, 'ndigits')) options.percentNdigits = ffOptionParseUInt32(ff, key, value) & 0xff;
		else if (ffStrEqualsIgnCase(subkey, 'color-green')) ffOptionParseColor(ff, value, options.percentColorGreen);
		else if (ffStrEqualsIgnCase(subkey, 'color-yellow')) ffOptionParseColor(ff, value, options.percentColorYellow);
		else if (ffStrEqualsIgnCase(subkey, 'color-red')) ffOptionParseColor(ff, value, options.percentColorRed);
		else if (ffStrEqualsIgnCase(subkey, 'space-before-unit')) options.percentSpaceBeforeUnit = ffOptionParseEnum(ff, key, value, SPACE_BEFORE_UNIT);
		else if (ffStrEqualsIgnCase(subkey, 'width')) options.percentWidth = ffOptionParseUInt32(ff, key, value) & 0xff;
		else return false;
	} else if (eq('--fraction-ndigits')) options.fractionNdigits = (ffOptionParseInt32(ff, key, value) << 24) >> 24;
	else if (eq('--fraction-trailing-zeros')) options.fractionTrailingZeros = ffOptionParseEnum(ff, key, value, TRAILING_ZEROS);
	else if (eq('--no-buffer')) options.noBuffer = ffOptionParseBoolean(value);
	else if (ffStrStartsWithIgnCase(key, '--bar-')) {
		const subkey = key.slice('--bar-'.length);
		const s = (n: string) => ffStrEqualsIgnCase(subkey, n);
		if (s('char-elapsed')) ffOptionParseString(ff, key, value, options.barCharElapsed);
		else if (s('char-total')) ffOptionParseString(ff, key, value, options.barCharTotal);
		else if (s('width')) options.barWidth = ffOptionParseUInt32(ff, key, value) & 0xff;
		else if (s('border-left')) ffOptionParseString(ff, key, value, options.barBorderLeft);
		else if (s('border-right')) ffOptionParseString(ff, key, value, options.barBorderRight);
		else if (s('border-left-elapsed')) ffOptionParseString(ff, key, value, options.barBorderLeftElapsed);
		else if (s('border-right-elapsed')) ffOptionParseString(ff, key, value, options.barBorderRightElapsed);
		else if (s('color-elapsed')) {
			if (value === null) ffStrbufClear(options.barColorElapsed);
			else if (ffStrEqualsIgnCase(value, 'auto')) ffStrbufSetStatic(options.barColorElapsed, 'auto');
			else ffOptionParseColor(ff, value, options.barColorElapsed);
		} else if (s('color-total')) ffOptionParseColor(ff, value, options.barColorTotal);
		else if (s('color-border')) ffOptionParseColor(ff, value, options.barColorBorder);
		else return false;
	} else if (ffStrStartsWithIgnCase(key, '--freq-')) {
		const subkey = key.slice('--freq-'.length);
		if (ffStrEqualsIgnCase(subkey, 'ndigits')) options.freqNdigits = (ffOptionParseInt32(ff, key, value) << 24) >> 24;
		else if (ffStrEqualsIgnCase(subkey, 'space-before-unit')) options.freqSpaceBeforeUnit = ffOptionParseEnum(ff, key, value, SPACE_BEFORE_UNIT);
		else return false;
	} else return false;
	return true;
}

export async function ffOptionsInitDisplay(ff: FF): Promise<FFOptionsDisplay> {
	let terminalLightTheme = false;
	{
		const result = await ffDetectTerminalTheme(ff, true);
		if (result && !result.bg.dark) terminalLightTheme = true;
	}
	const s = (v: string) => new FFstrbuf(v);
	return {
		colorKeys: s(''), colorTitle: s(''), colorOutput: s(''), colorSeparator: s(''),
		brightColor: !terminalLightTheme,
		keyValueSeparator: s(': '),
		showErrors: false,
		pipe: !ff.guest.isatty(1) || ff.guest.env.NO_COLOR !== undefined,
		// vibeOS patch (fastfetch-2.71.0-vibeos.patch): line wrap off by default under Emscripten
		disableLinewrap: true,
		durationSpaceBeforeUnit: FFSpaceBeforeUnitType.DEFAULT,
		hideCursor: false,
		sizeBinaryPrefix: FFSizeBinaryPrefixType.IEC,
		sizeNdigits: 2,
		sizeMaxPrefix: 8,
		sizeSpaceBeforeUnit: FFSpaceBeforeUnitType.DEFAULT,
		stat: -1,
		noBuffer: false,
		keyWidth: 0,
		keyPaddingLeft: 0,
		keyType: FFModuleKeyType.STRING,
		keyLanguage: 'en',
		tempUnit: FFTemperatureUnit.DEFAULT,
		tempNdigits: 1,
		tempColorGreen: s(C.FF_COLOR_FG_GREEN),
		tempColorYellow: s(terminalLightTheme ? C.FF_COLOR_FG_YELLOW : C.FF_COLOR_FG_LIGHT_YELLOW),
		tempColorRed: s(terminalLightTheme ? C.FF_COLOR_FG_RED : C.FF_COLOR_FG_LIGHT_RED),
		tempSpaceBeforeUnit: FFSpaceBeforeUnitType.DEFAULT,
		barCharElapsed: s(u8('■')),
		barCharTotal: s('-'),
		barBorderLeft: s('[ '),
		barBorderRight: s(' ]'),
		barBorderLeftElapsed: s(''),
		barBorderRightElapsed: s(''),
		barColorElapsed: s('auto'),
		barColorTotal: s(terminalLightTheme ? C.FF_COLOR_FG_WHITE : C.FF_COLOR_FG_LIGHT_WHITE),
		barColorBorder: s(terminalLightTheme ? C.FF_COLOR_FG_WHITE : C.FF_COLOR_FG_LIGHT_WHITE),
		barWidth: 10,
		durationAbbreviation: false,
		percentType: FF_PERCENTAGE_TYPE_NUM_BIT | FF_PERCENTAGE_TYPE_NUM_COLOR_BIT,
		percentNdigits: 0,
		percentColorGreen: s(C.FF_COLOR_FG_GREEN),
		percentColorYellow: s(terminalLightTheme ? C.FF_COLOR_FG_YELLOW : C.FF_COLOR_FG_LIGHT_YELLOW),
		percentColorRed: s(terminalLightTheme ? C.FF_COLOR_FG_RED : C.FF_COLOR_FG_LIGHT_RED),
		percentSpaceBeforeUnit: FFSpaceBeforeUnitType.DEFAULT,
		percentWidth: 0,
		freqNdigits: 2,
		freqSpaceBeforeUnit: FFSpaceBeforeUnitType.DEFAULT,
		fractionNdigits: 2,
		fractionTrailingZeros: FFFractionTrailingZerosType.DEFAULT,
		constants: [],
	};
}

function optionAddSpaceBeforeUnit(doc: YyjsonMutDoc, obj: YyjsonVal, type: number): void {
	const names = ['default', 'always', 'never'];
	if (type < names.length) yyjson_mut_obj_add_str(doc, obj, 'spaceBeforeUnit', names[type]);
}
const optionAddEnumString = (doc: YyjsonMutDoc, obj: YyjsonVal, key: string, names: readonly string[], value: number): void => { if (value < names.length) yyjson_mut_obj_add_str(doc, obj, key, names[value]); };

export function ffOptionsGenerateDisplayJsonConfig(data: FFdata, options: FFOptionsDisplay): void {
	const doc = data.resultDoc!;
	const obj = yyjson_mut_obj_add_obj(doc, doc.root!, 'display');
	if (options.stat <= 0) yyjson_mut_obj_add_bool(doc, obj, 'stat', options.stat === 0);
	else yyjson_mut_obj_add_int(doc, obj, 'stat', options.stat);
	yyjson_mut_obj_add_bool(doc, obj, 'pipe', options.pipe);
	yyjson_mut_obj_add_bool(doc, obj, 'showErrors', options.showErrors);
	yyjson_mut_obj_add_bool(doc, obj, 'disableLinewrap', options.disableLinewrap);
	yyjson_mut_obj_add_bool(doc, obj, 'hideCursor', options.hideCursor);
	yyjson_mut_obj_add_strbuf(doc, obj, 'separator', options.keyValueSeparator);
	{
		const color = yyjson_mut_obj_add_obj(doc, obj, 'color');
		yyjson_mut_obj_add_strbuf(doc, color, 'keys', options.colorKeys);
		yyjson_mut_obj_add_strbuf(doc, color, 'title', options.colorTitle);
		yyjson_mut_obj_add_strbuf(doc, color, 'output', options.colorOutput);
		yyjson_mut_obj_add_strbuf(doc, color, 'separator', options.colorSeparator);
	}
	yyjson_mut_obj_add_bool(doc, obj, 'brightColor', options.brightColor);
	{
		const duration = yyjson_mut_obj_add_obj(doc, obj, 'duration');
		yyjson_mut_obj_add_bool(doc, duration, 'abbreviation', options.durationAbbreviation);
		optionAddSpaceBeforeUnit(doc, duration, options.durationSpaceBeforeUnit);
	}
	{
		const size = yyjson_mut_obj_add_obj(doc, obj, 'size');
		yyjson_mut_obj_add_str(doc, size, 'maxPrefix', ['B', 'kB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'][options.sizeMaxPrefix]);
		optionAddEnumString(doc, size, 'binaryPrefix', ['iec', 'si', 'jedec'], options.sizeBinaryPrefix);
		yyjson_mut_obj_add_uint(doc, size, 'ndigits', options.sizeNdigits);
		optionAddSpaceBeforeUnit(doc, size, options.sizeSpaceBeforeUnit);
	}
	{
		const temperature = yyjson_mut_obj_add_obj(doc, obj, 'temp');
		optionAddEnumString(doc, temperature, 'unit', ['D', 'C', 'F', 'K'], options.tempUnit);
		yyjson_mut_obj_add_uint(doc, temperature, 'ndigits', options.tempNdigits);
		const color = yyjson_mut_obj_add_obj(doc, temperature, 'color');
		yyjson_mut_obj_add_strbuf(doc, color, 'green', options.tempColorGreen);
		yyjson_mut_obj_add_strbuf(doc, color, 'yellow', options.tempColorYellow);
		yyjson_mut_obj_add_strbuf(doc, color, 'red', options.tempColorRed);
		optionAddSpaceBeforeUnit(doc, temperature, options.tempSpaceBeforeUnit);
	}
	{
		const percent = yyjson_mut_obj_add_obj(doc, obj, 'percent');
		const type = yyjson_mut_obj_add_arr(doc, percent, 'type');
		if (options.percentType & FF_PERCENTAGE_TYPE_NUM_BIT) yyjson_mut_arr_add_str(doc, type, 'num');
		if (options.percentType & FF_PERCENTAGE_TYPE_BAR_BIT) yyjson_mut_arr_add_str(doc, type, 'bar');
		if (options.percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT) yyjson_mut_arr_add_str(doc, type, 'hide-others');
		if (options.percentType & FF_PERCENTAGE_TYPE_NUM_COLOR_BIT) yyjson_mut_arr_add_str(doc, type, 'num-color');
		if (options.percentType & FF_PERCENTAGE_TYPE_BAR_MONOCHROME_BIT) yyjson_mut_arr_add_str(doc, type, 'bar-monochrome');
		yyjson_mut_obj_add_uint(doc, percent, 'ndigits', options.percentNdigits);
		const color = yyjson_mut_obj_add_obj(doc, percent, 'color');
		yyjson_mut_obj_add_strbuf(doc, color, 'green', options.percentColorGreen);
		yyjson_mut_obj_add_strbuf(doc, color, 'yellow', options.percentColorYellow);
		yyjson_mut_obj_add_strbuf(doc, color, 'red', options.percentColorRed);
		optionAddSpaceBeforeUnit(doc, percent, options.percentSpaceBeforeUnit);
		yyjson_mut_obj_add_uint(doc, percent, 'width', options.percentWidth);
	}
	{
		const bar = yyjson_mut_obj_add_obj(doc, obj, 'bar');
		const char_ = yyjson_mut_obj_add_obj(doc, bar, 'char');
		yyjson_mut_obj_add_strbuf(doc, char_, 'elapsed', options.barCharElapsed);
		yyjson_mut_obj_add_strbuf(doc, char_, 'total', options.barCharTotal);
		const border = yyjson_mut_obj_add_obj(doc, bar, 'border');
		yyjson_mut_obj_add_strbuf(doc, border, 'left', options.barBorderLeft);
		yyjson_mut_obj_add_strbuf(doc, border, 'right', options.barBorderRight);
		yyjson_mut_obj_add_strbuf(doc, border, 'leftElapsed', options.barBorderLeftElapsed);
		yyjson_mut_obj_add_strbuf(doc, border, 'rightElapsed', options.barBorderRightElapsed);
		const color = yyjson_mut_obj_add_obj(doc, bar, 'color');
		yyjson_mut_obj_add_strbuf(doc, color, 'elapsed', options.barColorElapsed);
		yyjson_mut_obj_add_strbuf(doc, color, 'total', options.barColorTotal);
		yyjson_mut_obj_add_strbuf(doc, color, 'border', options.barColorBorder);
		yyjson_mut_obj_add_uint(doc, bar, 'width', options.barWidth);
	}
	{
		const fraction = yyjson_mut_obj_add_obj(doc, obj, 'fraction');
		if (options.fractionNdigits < 0) yyjson_mut_obj_add_null(doc, fraction, 'ndigits');
		else yyjson_mut_obj_add_uint(doc, fraction, 'ndigits', options.fractionNdigits);
		optionAddEnumString(doc, fraction, 'trailingZeros', ['default', 'always', 'never'], options.fractionTrailingZeros);
	}
	yyjson_mut_obj_add_bool(doc, obj, 'noBuffer', options.noBuffer);
	{
		const key = yyjson_mut_obj_add_obj(doc, obj, 'key');
		yyjson_mut_obj_add_uint(doc, key, 'width', options.keyWidth);
		const typeNames: Record<number, string> = { [FFModuleKeyType.NONE]: 'none', [FFModuleKeyType.STRING]: 'string', [FFModuleKeyType.ICON]: 'icon', [FFModuleKeyType.BOTH_0]: 'both-0', [FFModuleKeyType.BOTH_1]: 'both', [FFModuleKeyType.BOTH_2]: 'both-2', [FFModuleKeyType.BOTH_3]: 'both-3', [FFModuleKeyType.BOTH_4]: 'both-4' };
		if (typeNames[options.keyType] !== undefined) yyjson_mut_obj_add_str(doc, key, 'type', typeNames[options.keyType]);
		yyjson_mut_obj_add_uint(doc, key, 'paddingLeft', options.keyPaddingLeft);
		yyjson_mut_obj_add_str(doc, key, 'language', options.keyLanguage);
	}
	{
		const freq = yyjson_mut_obj_add_obj(doc, obj, 'freq');
		yyjson_mut_obj_add_int(doc, freq, 'ndigits', options.freqNdigits);
		optionAddSpaceBeforeUnit(doc, freq, options.freqSpaceBeforeUnit);
	}
	{
		const constants = yyjson_mut_obj_add_arr(doc, obj, 'constants');
		for (const item of options.constants) yyjson_mut_arr_add_strbuf(doc, constants, item);
	}
}
