// fastfetch 2.71.0 src/modules/display/display.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendDouble, ffStrbufAppendF, ffStrbufAppendS, ffStrbufAppendSInt, ffStrbufClear, ffStrbufComp, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { FFFractionTrailingZerosType, FFSpaceBeforeUnitType } from '../../common/instance';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseEnum, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { qsort } from '../../common/musl_qsort';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_is_null, yyjson_mut_obj_add_arr, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_null, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_real, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import {
	ffConnectDisplayServer, type FFDisplayResult, FF_DISPLAY_DRR_STATUS_DISABLED, FF_DISPLAY_DRR_STATUS_ENABLED, FF_DISPLAY_DRR_STATUS_UNKNOWN, FF_DISPLAY_HDR_STATUS_ENABLED,
	FF_DISPLAY_HDR_STATUS_SUPPORTED, FF_DISPLAY_HDR_STATUS_UNKNOWN, FF_DISPLAY_HDR_STATUS_UNSUPPORTED, FF_DISPLAY_TYPE_BUILTIN, FF_DISPLAY_TYPE_EXTERNAL, FF_DISPLAY_TYPE_UNKNOWN,
} from '../../detection/displayserver/displayserver';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export const FF_DISPLAY_COMPACT_TYPE_NONE = 0;
export const FF_DISPLAY_COMPACT_TYPE_ORIGINAL_BIT = 1 << 0;
export const FF_DISPLAY_COMPACT_TYPE_SCALED_BIT = 1 << 1;
export const FF_DISPLAY_COMPACT_TYPE_REFRESH_RATE_BIT = 1 << 2;
export const FF_DISPLAY_ORDER_NONE = 0, FF_DISPLAY_ORDER_ASC = 1, FF_DISPLAY_ORDER_DESC = 2;
export interface FFDisplayOptions { moduleArgs: FFModuleArgs; compactType: number; preciseRefreshRate: boolean; order: number }

// uint32_t arithmetic of (width * 96 + dpi / 2) / dpi
const scaled = (v: number, dpi: number): number => Math.floor(((Math.imul(v, 96) >>> 0) + Math.floor(dpi / 2)) % 0x100000000 / dpi) >>> 0;
// sqrt over the uint32_t sum of uint32_t squares
const diag = (w: number, h: number): number => Math.sqrt(((Math.imul(w, w) >>> 0) + (Math.imul(h, h) >>> 0)) >>> 0);

// a shallow copy, sorted when asked: the cached result keeps its order for Monitor and Brightness
async function getOrderedDisplays(ff: FF, options: FFDisplayOptions): Promise<FFDisplayResult[]> {
	const result = (await ffConnectDisplayServer(ff)).displays.slice();
	if (options.order !== FF_DISPLAY_ORDER_NONE) {
		qsort(result, options.order === FF_DISPLAY_ORDER_ASC ? (a, b) => ffStrbufComp(a.name, b.name) : (a, b) => -ffStrbufComp(a.name, b.name));
	}
	return result;
}

async function ffPrintDisplay(ff: FF, options: FFDisplayOptions): Promise<boolean> {
	const displays = await getOrderedDisplays(ff, options);
	const name = ffModuleDisplayName(ff, ffDisplayModuleInfo);
	const display = ff.instance.config.display;
	if (displays.length === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, "Couldn't detect display");
		return false;
	}
	if (options.compactType !== FF_DISPLAY_COMPACT_TYPE_NONE) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		const buffer = new FFstrbuf();
		for (const result of displays) {
			if (options.compactType & FF_DISPLAY_COMPACT_TYPE_ORIGINAL_BIT) ffStrbufAppendF(buffer, '%ix%i', result.width, result.height);
			else ffStrbufAppendF(buffer, '%ix%i', scaled(result.width, result.dpi), scaled(result.height, result.dpi));
			if (options.compactType & FF_DISPLAY_COMPACT_TYPE_REFRESH_RATE_BIT) {
				if (result.refreshRate > 0) {
					const space = display.freqSpaceBeforeUnit !== FFSpaceBeforeUnitType.NEVER ? ' ' : '';
					if (options.preciseRefreshRate) ffStrbufAppendF(buffer, ' @ %g%sHz', result.refreshRate, space);
					else ffStrbufAppendF(buffer, ' @ %i%sHz', Math.trunc(result.refreshRate + 0.5) >>> 0, space);
				}
				ffStrbufAppendS(buffer, ', ');
			} else ffStrbufAppendC(buffer, ' ');
		}
		ffStrbufTrimRight(buffer, ' ');
		ffStrbufTrimRight(buffer, ',');
		ffStrbufPutTo(ff, buffer);
		return true;
	}

	const key = new FFstrbuf();
	for (let i = 0; i < displays.length; i++) {
		const result = displays[i];
		const moduleIndex = displays.length === 1 ? 0 : i + 1;
		const displayType = result.type === FF_DISPLAY_TYPE_UNKNOWN ? null : result.type === FF_DISPLAY_TYPE_BUILTIN ? 'Built-in' : 'External';
		ffStrbufClear(key);
		if (options.moduleArgs.key.length === 0) {
			if (result.name.length) ffStrbufAppendF(key, '%s (%s)', name, result.name.chars);
			else if (moduleIndex > 0) ffStrbufAppendF(key, '%s (%d)', name, moduleIndex);
			else ffStrbufAppendS(key, name);
		} else {
			ffParseFormatString(ff, key, options.moduleArgs.key, [
				FF_ARG.uint(moduleIndex, 'index'), FF_ARG.sb(result.name, 'name'), FF_ARG.str(displayType, 'type'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
			]);
		}
		const buffer = new FFstrbuf();
		const inch = diag(result.physicalWidth, result.physicalHeight) / 25.4;
		const scaledWidth = scaled(result.width, result.dpi);
		const scaledHeight = scaled(result.height, result.dpi);
		const scaleFactor = result.dpi / 96;
		if (options.moduleArgs.outputFormat.length === 0) {
			ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
			ffStrbufAppendF(buffer, '%ix%i', result.width, result.height);
			if (result.dpi !== 96) {
				ffStrbufAppendS(buffer, ' @ ');
				ffStrbufAppendDouble(buffer, scaleFactor, display.fractionNdigits, display.fractionTrailingZeros === FFFractionTrailingZerosType.ALWAYS);
				ffStrbufAppendC(buffer, 'x');
			}
			if (inch > 1) ffStrbufAppendF(buffer, ' in %i"', Math.trunc(inch + 0.5) >>> 0);
			if (result.refreshRate > 0) {
				ffStrbufAppendS(buffer, ', ');
				if (options.preciseRefreshRate) ffStrbufAppendDouble(buffer, result.refreshRate, 3, false);
				else ffStrbufAppendSInt(buffer, Math.trunc(result.refreshRate + 0.5) | 0);
				ffStrbufAppendS(buffer, display.freqSpaceBeforeUnit === FFSpaceBeforeUnitType.NEVER ? 'Hz' : ' Hz');
			}
			let flag = false;
			if (result.type !== FF_DISPLAY_TYPE_UNKNOWN) {
				ffStrbufAppendS(buffer, result.type === FF_DISPLAY_TYPE_BUILTIN ? ' [Built-in' : ' [External');
				flag = true;
			}
			if (result.hdrStatus === FF_DISPLAY_HDR_STATUS_ENABLED) {
				ffStrbufAppendS(buffer, flag ? ', HDR' : ' [HDR');
				flag = true;
			}
			if (flag) ffStrbufAppendS(buffer, ']');
			if (moduleIndex > 0 && result.primary) ffStrbufAppendS(buffer, ' *');
			ffStrbufPutTo(ff, buffer);
			ffStrbufClear(buffer);
		} else {
			const ppi = inch === 0 ? 0 : diag(result.width, result.height) / inch;
			const hdrEnabled = result.hdrStatus === FF_DISPLAY_HDR_STATUS_ENABLED;
			const hdrCompatible = result.hdrStatus === FF_DISPLAY_HDR_STATUS_SUPPORTED || result.hdrStatus === FF_DISPLAY_HDR_STATUS_ENABLED;
			const iInch = Math.trunc(inch + 0.5) >>> 0, iPpi = Math.trunc(ppi + 0.5) >>> 0;
			// char refreshRate[16] / preferredRefreshRate[16]: snprintf keeps 15 bytes
			const rate = (v: number): string => v > 0
				? (options.preciseRefreshRate ? sprintf('%g', (Math.trunc(v * 1000 + 0.5) | 0) / 1000) : sprintf('%i', Math.trunc(v + 0.5) >>> 0)).slice(0, 15)
				: '';
			ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
				FF_ARG.uint(result.width, 'width'), FF_ARG.uint(result.height, 'height'), FF_ARG.str(rate(result.refreshRate), 'refresh-rate'),
				FF_ARG.uint(scaledWidth, 'scaled-width'), FF_ARG.uint(scaledHeight, 'scaled-height'), FF_ARG.sb(result.name, 'name'), FF_ARG.str(displayType, 'type'),
				FF_ARG.uint(result.rotation, 'rotation'), FF_ARG.bool(result.primary, 'is-primary'), FF_ARG.uint(result.physicalWidth, 'physical-width'),
				FF_ARG.uint(result.physicalHeight, 'physical-height'), FF_ARG.uint(iInch, 'inch'), FF_ARG.uint(iPpi, 'ppi'), FF_ARG.uint8(result.bitDepth, 'bit-depth'),
				FF_ARG.bool(hdrEnabled, 'hdr-enabled'), FF_ARG.uint16(result.manufactureYear, 'manufacture-year'), FF_ARG.uint16(result.manufactureWeek, 'manufacture-week'),
				FF_ARG.sb(result.serial, 'serial'), FF_ARG.str(result.platformApi, 'platform-api'), FF_ARG.bool(hdrCompatible, 'hdr-compatible'),
				FF_ARG.double(scaleFactor, 'scale-factor'), FF_ARG.uint(result.preferredWidth, 'preferred-width'), FF_ARG.uint(result.preferredHeight, 'preferred-height'),
				FF_ARG.str(rate(result.preferredRefreshRate), 'preferred-refresh-rate'), FF_ARG.uint(result.dpi, 'dpi'),
			]);
		}
	}
	return true;
}

function ffParseDisplayJsonObject(ff: FF, options: FFDisplayOptions, module: YyjsonVal): void {
	const name = (): string | null => ffModuleDisplayName(ff, ffDisplayModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'compactType')) {
			if (yyjson_is_null(val)) options.compactType = FF_DISPLAY_COMPACT_TYPE_NONE;
			else {
				const [error, value] = ffJsonConfigParseEnum(val, [
					['none', FF_DISPLAY_COMPACT_TYPE_NONE], ['original', FF_DISPLAY_COMPACT_TYPE_ORIGINAL_BIT], ['scaled', FF_DISPLAY_COMPACT_TYPE_SCALED_BIT],
					['original-with-refresh-rate', FF_DISPLAY_COMPACT_TYPE_ORIGINAL_BIT | FF_DISPLAY_COMPACT_TYPE_REFRESH_RATE_BIT],
					['scaled-with-refresh-rate', FF_DISPLAY_COMPACT_TYPE_SCALED_BIT | FF_DISPLAY_COMPACT_TYPE_REFRESH_RATE_BIT],
				]);
				if (error) ffPrintError(ff, name(), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid %s value: %s', key.v, error);
				else options.compactType = value & 0xff;
			}
			continue;
		}
		if (unsafe_yyjson_equals_str(key, 'preciseRefreshRate')) { options.preciseRefreshRate = yyjson_get_bool(val); continue; }
		if (unsafe_yyjson_equals_str(key, 'order')) {
			if (yyjson_is_null(val)) options.order = FF_DISPLAY_ORDER_NONE;
			else {
				const [error, value] = ffJsonConfigParseEnum(val, [['asc', FF_DISPLAY_ORDER_ASC], ['desc', FF_DISPLAY_ORDER_DESC], ['none', FF_DISPLAY_ORDER_NONE]]);
				if (error) ffPrintError(ff, name(), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid %s value: %s', key.v, error);
				else options.order = value & 0xff;
			}
			continue;
		}
		ffPrintError(ff, name(), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateDisplayJsonConfig(_ff: FF, options: FFDisplayOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	switch (options.compactType) {
		case FF_DISPLAY_COMPACT_TYPE_NONE: yyjson_mut_obj_add_str(doc, module, 'compactType', 'none'); break;
		case FF_DISPLAY_COMPACT_TYPE_ORIGINAL_BIT: yyjson_mut_obj_add_str(doc, module, 'compactType', 'original'); break;
		case FF_DISPLAY_COMPACT_TYPE_SCALED_BIT: yyjson_mut_obj_add_str(doc, module, 'compactType', 'scaled'); break;
		case FF_DISPLAY_COMPACT_TYPE_ORIGINAL_BIT | FF_DISPLAY_COMPACT_TYPE_REFRESH_RATE_BIT: yyjson_mut_obj_add_str(doc, module, 'compactType', 'original-with-refresh-rate'); break;
		case FF_DISPLAY_COMPACT_TYPE_SCALED_BIT | FF_DISPLAY_COMPACT_TYPE_REFRESH_RATE_BIT: yyjson_mut_obj_add_str(doc, module, 'compactType', 'scaled-with-refresh-rate'); break;
	}
	yyjson_mut_obj_add_bool(doc, module, 'preciseRefreshRate', options.preciseRefreshRate);
	switch (options.order) {
		case FF_DISPLAY_ORDER_NONE: yyjson_mut_obj_add_null(doc, module, 'order'); break;
		case FF_DISPLAY_ORDER_ASC: yyjson_mut_obj_add_str(doc, module, 'order', 'asc'); break;
		case FF_DISPLAY_ORDER_DESC: yyjson_mut_obj_add_str(doc, module, 'order', 'desc'); break;
	}
}

async function ffGenerateDisplayJsonResult(ff: FF, options: FFDisplayOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const displays = await getOrderedDisplays(ff, options);
	if (displays.length === 0) {
		yyjson_mut_obj_add_str(doc, module, 'error', "Couldn't detect display");
		return false;
	}
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const item of displays) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_uint(doc, obj, 'id', item.id);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', item.name);
		yyjson_mut_obj_add_bool(doc, obj, 'primary', item.primary);
		const output = yyjson_mut_obj_add_obj(doc, obj, 'output');
		yyjson_mut_obj_add_uint(doc, output, 'width', item.width);
		yyjson_mut_obj_add_uint(doc, output, 'height', item.height);
		yyjson_mut_obj_add_real(doc, output, 'refreshRate', item.refreshRate);
		if (item.drrStatus === FF_DISPLAY_DRR_STATUS_UNKNOWN) yyjson_mut_obj_add_null(doc, output, 'drrStatus');
		else {
			switch (item.drrStatus) {
				case FF_DISPLAY_DRR_STATUS_DISABLED: yyjson_mut_obj_add_str(doc, output, 'drrStatus', 'Disabled'); break;
				case FF_DISPLAY_DRR_STATUS_ENABLED: yyjson_mut_obj_add_str(doc, output, 'drrStatus', 'Enabled'); break;
				default: yyjson_mut_obj_add_str(doc, output, 'drrStatus', 'Unknown'); break;
			}
		}
		yyjson_mut_obj_add_uint(doc, output, 'dpi', item.dpi);
		const scaledObj = yyjson_mut_obj_add_obj(doc, obj, 'scaled');
		yyjson_mut_obj_add_uint(doc, scaledObj, 'width', scaled(item.width, item.dpi));
		yyjson_mut_obj_add_uint(doc, scaledObj, 'height', scaled(item.height, item.dpi));
		const preferred = yyjson_mut_obj_add_obj(doc, obj, 'preferred');
		yyjson_mut_obj_add_uint(doc, preferred, 'width', item.preferredWidth);
		yyjson_mut_obj_add_uint(doc, preferred, 'height', item.preferredHeight);
		yyjson_mut_obj_add_real(doc, preferred, 'refreshRate', item.preferredRefreshRate);
		const physical = yyjson_mut_obj_add_obj(doc, obj, 'physical');
		yyjson_mut_obj_add_uint(doc, physical, 'width', item.physicalWidth);
		yyjson_mut_obj_add_uint(doc, physical, 'height', item.physicalHeight);
		yyjson_mut_obj_add_uint(doc, obj, 'rotation', item.rotation);
		yyjson_mut_obj_add_uint(doc, obj, 'bitDepth', item.bitDepth);
		if (item.hdrStatus === FF_DISPLAY_HDR_STATUS_UNKNOWN) yyjson_mut_obj_add_null(doc, obj, 'hdrStatus');
		else {
			switch (item.hdrStatus) {
				case FF_DISPLAY_HDR_STATUS_UNSUPPORTED: yyjson_mut_obj_add_str(doc, obj, 'hdrStatus', 'Unsupported'); break;
				case FF_DISPLAY_HDR_STATUS_SUPPORTED: yyjson_mut_obj_add_str(doc, obj, 'hdrStatus', 'Supported'); break;
				case FF_DISPLAY_HDR_STATUS_ENABLED: yyjson_mut_obj_add_str(doc, obj, 'hdrStatus', 'Enabled'); break;
				default: yyjson_mut_obj_add_str(doc, obj, 'hdrStatus', 'Unknown'); break;
			}
		}
		switch (item.type) {
			case FF_DISPLAY_TYPE_BUILTIN: yyjson_mut_obj_add_str(doc, obj, 'type', 'Builtin'); break;
			case FF_DISPLAY_TYPE_EXTERNAL: yyjson_mut_obj_add_str(doc, obj, 'type', 'External'); break;
			default: yyjson_mut_obj_add_str(doc, obj, 'type', 'Unknown'); break;
		}
		if (item.manufactureYear) {
			const manufactureDate = yyjson_mut_obj_add_obj(doc, obj, 'manufactureDate');
			yyjson_mut_obj_add_uint(doc, manufactureDate, 'year', item.manufactureYear);
			yyjson_mut_obj_add_uint(doc, manufactureDate, 'week', item.manufactureWeek);
		} else yyjson_mut_obj_add_null(doc, obj, 'manufactureDate');
		if (item.serial.length) yyjson_mut_obj_add_strbuf(doc, obj, 'serial', item.serial);
		else yyjson_mut_obj_add_null(doc, obj, 'serial');
		yyjson_mut_obj_add_str(doc, obj, 'platformApi', item.platformApi);
	}
	return true;
}

export const ffDisplayModuleInfo = defineModule<FFDisplayOptions>('Display', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Display')), compactType: FF_DISPLAY_COMPACT_TYPE_NONE, preciseRefreshRate: false, order: FF_DISPLAY_ORDER_NONE }),
	destroyOptions: () => {},
	parseJsonObject: ffParseDisplayJsonObject,
	printModule: ffPrintDisplay,
	generateJsonResult: ffGenerateDisplayJsonResult,
	generateJsonConfig: ffGenerateDisplayJsonConfig,
});
