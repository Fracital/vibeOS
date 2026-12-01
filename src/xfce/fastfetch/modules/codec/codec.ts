// fastfetch 2.71.0 src/modules/codec/codec.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufClear, ffStrbufSetF } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseEnum, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_get_str, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_arr_add_obj, yyjson_mut_arr_add_str, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import {
	ffDetectCodec, type FFCodecResult, FF_CODEC_TYPE_H261, FF_CODEC_TYPE_H263, FF_CODEC_TYPE_MJPEG, FF_CODEC_TYPE_MPEG1, FF_CODEC_TYPE_MPEG2, FF_CODEC_TYPE_DIVX_XVID,
	FF_CODEC_TYPE_H264, FF_CODEC_TYPE_WMV8, FF_CODEC_TYPE_WMV9, FF_CODEC_TYPE_VC1, FF_CODEC_TYPE_VP8, FF_CODEC_TYPE_HEVC, FF_CODEC_TYPE_VP9, FF_CODEC_TYPE_AV1,
	FF_CODEC_TYPE_VVC, FF_CODEC_TYPE_DOLBY_VISION_HEVC, FF_CODEC_TYPE_PRORES, FF_CODEC_TYPE_PRORES_RAW, FF_CODEC_TYPE_UNKNOWN, FF_CODEC_TYPE_NONE, FF_CODEC_TYPE_MAX,
} from '../../detection/codec/codec';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export const FF_CODEC_SHOW_TYPE_NONE = 0;
export const FF_CODEC_SHOW_TYPE_ENCODER = 1 << 0;
export const FF_CODEC_SHOW_TYPE_DECODER = 1 << 1;
export const FF_CODEC_SHOW_TYPE_BOTH = FF_CODEC_SHOW_TYPE_ENCODER | FF_CODEC_SHOW_TYPE_DECODER;

export interface FFCodecOptions { moduleArgs: FFModuleArgs; splitGPU: boolean; useVulkan: boolean; showType: number }

function ffCodecTypeToString(type: number): string {
	switch (type) {
		case FF_CODEC_TYPE_H261: return 'H.261';
		case FF_CODEC_TYPE_H263: return 'H.263';
		case FF_CODEC_TYPE_MJPEG: return 'MJPEG';
		case FF_CODEC_TYPE_MPEG1: return 'MPEG-1';
		case FF_CODEC_TYPE_MPEG2: return 'MPEG-2';
		case FF_CODEC_TYPE_DIVX_XVID: return 'DivX / Xvid';
		case FF_CODEC_TYPE_H264: return 'H.264';
		case FF_CODEC_TYPE_WMV8: return 'WMV-8';
		case FF_CODEC_TYPE_WMV9: return 'WMV-9';
		case FF_CODEC_TYPE_VC1: return 'VC-1';
		case FF_CODEC_TYPE_VP8: return 'VP8';
		case FF_CODEC_TYPE_HEVC: return 'HEVC / H.265';
		case FF_CODEC_TYPE_VP9: return 'VP9';
		case FF_CODEC_TYPE_AV1: return 'AV1';
		case FF_CODEC_TYPE_VVC: return 'VVC / H.266';
		case FF_CODEC_TYPE_DOLBY_VISION_HEVC: return 'Dolby Vision (HEVC)';
		case FF_CODEC_TYPE_PRORES: return 'Apple ProRes';
		case FF_CODEC_TYPE_PRORES_RAW: return 'Apple ProRes RAW';
		default: return 'Unknown';
	}
}

function printCodecLine(ff: FF, options: FFCodecOptions, index: number, gpu: FFstrbuf, direction: string, types: number, platformApi: string): void {
	const name = ffModuleDisplayName(ff, ffCodecModuleInfo);
	const key = new FFstrbuf();
	if (options.moduleArgs.key.length === 0) {
		if (gpu.length > 0) ffStrbufSetF(key, '%s (%s - %s)', name, direction, gpu.chars);
		else ffStrbufSetF(key, '%s (%s)', name, direction);
	} else {
		ffParseFormatString(ff, key, options.moduleArgs.key, [
			FF_ARG.uint8(index, 'index'), FF_ARG.sb(gpu, 'gpu'), FF_ARG.str(direction, 'direction'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
		]);
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		const typesJoined = new FFstrbuf();
		for (let type = FF_CODEC_TYPE_H261; type <= FF_CODEC_TYPE_MAX; type <<= 1) {
			if ((types & type) === 0) continue;
			if (typesJoined.length > 0) ffStrbufAppendS(typesJoined, ', ');
			ffStrbufAppendS(typesJoined, ffCodecTypeToString(type));
		}
		ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
		ff.out((typesJoined.length ? typesJoined.chars : 'None') + '\n');
	} else {
		const typeList: FFstrbuf[] = [];
		for (let type = FF_CODEC_TYPE_H261; type <= FF_CODEC_TYPE_MAX; type <<= 1) { if ((types & type) === 0) continue; typeList.push(new FFstrbuf(ffCodecTypeToString(type))); }
		ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
			FF_ARG.sb(gpu, 'gpu'), FF_ARG.str(direction, 'direction'), FF_ARG.list(typeList, 'types'), FF_ARG.str(platformApi, 'platform-api'),
		]);
	}
}

async function ffPrintCodec(ff: FF, options: FFCodecOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffCodecModuleInfo);
	const result: FFCodecResult[] = [];
	const error = await ffDetectCodec(ff, options, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (result.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No hardware video acceleration found'); return false; }
	if (options.splitGPU) {
		for (let i = 0; i < result.length; ++i) {
			const item = result[i];
			const index = (result.length === 1 ? 0 : i + 1) & 0xff;
			if (options.showType & FF_CODEC_SHOW_TYPE_ENCODER) printCodecLine(ff, options, index, item.gpu, 'Encoder', item.encoders, item.platformApi);
			if (options.showType & FF_CODEC_SHOW_TYPE_DECODER) printCodecLine(ff, options, index, item.gpu, 'Decoder', item.decoders, item.platformApi);
		}
	} else {
		const merged: FFCodecResult = { gpu: new FFstrbuf(), decoders: FF_CODEC_TYPE_NONE, encoders: FF_CODEC_TYPE_NONE, platformApi: '' };
		for (const item of result) { merged.decoders |= item.decoders; merged.encoders |= item.encoders; merged.platformApi = item.platformApi; }
		if (options.showType & FF_CODEC_SHOW_TYPE_ENCODER) printCodecLine(ff, options, 0, merged.gpu, 'Encoder', merged.encoders, merged.platformApi);
		if (options.showType & FF_CODEC_SHOW_TYPE_DECODER) printCodecLine(ff, options, 0, merged.gpu, 'Decoder', merged.decoders, merged.platformApi);
	}
	return true;
}

function ffParseCodecJsonObject(ff: FF, options: FFCodecOptions, module: YyjsonVal): void {
	const name = ffModuleDisplayName(ff, ffCodecModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'splitGPU')) { options.splitGPU = yyjson_get_bool(val); continue; }
		if (unsafe_yyjson_equals_str(key, 'useVulkan')) { options.useVulkan = yyjson_get_bool(val); continue; }
		if (unsafe_yyjson_equals_str(key, 'showType')) {
			const [error, value] = ffJsonConfigParseEnum(val, [['encoder', FF_CODEC_SHOW_TYPE_ENCODER], ['decoder', FF_CODEC_SHOW_TYPE_DECODER], ['both', FF_CODEC_SHOW_TYPE_BOTH]]);
			if (error) ffPrintError(ff, name, 0, null, FF_PRINT_TYPE_NO_CUSTOM_KEY, 'Invalid %s value: %s', yyjson_get_str(key), error);
			else options.showType = value;
			continue;
		}
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateCodecJsonConfig(_ff: FF, options: FFCodecOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_bool(doc, module, 'splitGPU', options.splitGPU);
	yyjson_mut_obj_add_bool(doc, module, 'useVulkan', options.useVulkan);
	if (options.showType === FF_CODEC_SHOW_TYPE_ENCODER) yyjson_mut_obj_add_str(doc, module, 'showType', 'encoder');
	else if (options.showType === FF_CODEC_SHOW_TYPE_DECODER) yyjson_mut_obj_add_str(doc, module, 'showType', 'decoder');
	else if (options.showType === FF_CODEC_SHOW_TYPE_BOTH) yyjson_mut_obj_add_str(doc, module, 'showType', 'both');
}
async function ffGenerateCodecJsonResult(ff: FF, options: FFCodecOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFCodecResult[] = [];
	const error = await ffDetectCodec(ff, options, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const item of result) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'gpu', item.gpu);
		const encoders = yyjson_mut_obj_add_arr(doc, obj, 'encoders');
		const decoders = yyjson_mut_obj_add_arr(doc, obj, 'decoders');
		for (let type = FF_CODEC_TYPE_UNKNOWN; type <= FF_CODEC_TYPE_MAX; type <<= 1) {
			if (item.encoders & type) yyjson_mut_arr_add_str(doc, encoders, ffCodecTypeToString(type));
			if (item.decoders & type) yyjson_mut_arr_add_str(doc, decoders, ffCodecTypeToString(type));
		}
		yyjson_mut_obj_add_str(doc, obj, 'platformApi', item.platformApi);
	}
	return true;
}

export const ffCodecModuleInfo = defineModule<FFCodecOptions>('Codec', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Codec')), splitGPU: false, useVulkan: false, showType: FF_CODEC_SHOW_TYPE_BOTH }),
	destroyOptions: () => {},
	parseJsonObject: ffParseCodecJsonObject,
	printModule: ffPrintCodec,
	generateJsonResult: ffGenerateCodecJsonResult,
	generateJsonConfig: ffGenerateCodecJsonConfig,
});
