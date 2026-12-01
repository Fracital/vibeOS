// fastfetch 2.71.0 src/modules/sound/sound.c
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendS } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseEnum, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { unsafe_yyjson_equals_str, yyjson_mut_arr_add_obj, yyjson_mut_arr_add_str, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_null, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectSound, FF_SOUND_VOLUME_UNKNOWN, type FFSoundDevice } from '../../detection/sound/sound_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { FF_SOUND_TYPE_ACTIVE, FF_SOUND_TYPE_MAIN, FF_SOUND_TYPE_NONE, type FFSoundOptions } from './option';

function printDevice(ff: FF, options: FFSoundOptions, device: FFSoundDevice, index: number): void {
	const name = ffModuleDisplayName(ff, ffSoundModuleInfo);
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		const str = new FFstrbuf();
		if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) ffStrbufAppend(str, device.name);
		if (device.volume !== FF_SOUND_VOLUME_UNKNOWN) {
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) {
				if (str.length) ffStrbufAppendC(str, ' ');
				ffPercentAppendBar(ff, str, device.volume, options.percent, options.moduleArgs);
			}
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) {
				if (str.length) ffStrbufAppendC(str, ' ');
				ffPercentAppendNum(ff, str, device.volume, options.percent, str.length > 0, options.moduleArgs);
			}
		}
		if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT) && (device.type & FF_SOUND_TYPE_MAIN) && index > 0) ffStrbufAppendS(str, ' (*)');
		ffStrbufPutTo(ff, str);
	} else {
		const percentageNum = new FFstrbuf(), percentageBar = new FFstrbuf();
		if (device.volume !== FF_SOUND_VOLUME_UNKNOWN) {
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, percentageNum, device.volume, options.percent, false, options.moduleArgs);
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, percentageBar, device.volume, options.percent, options.moduleArgs);
		}
		ffPrintFormat(ff, name, index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.bool(!!(device.type & FF_SOUND_TYPE_MAIN), 'is-main'), FF_ARG.bool(!!(device.type & FF_SOUND_TYPE_ACTIVE), 'is-active'),
			FF_ARG.sb(device.name, 'name'), FF_ARG.sb(percentageNum, 'volume-percentage'), FF_ARG.sb(device.identifier, 'identifier'),
			FF_ARG.sb(percentageBar, 'volume-percentage-bar'), FF_ARG.sb(device.platformApi, 'platform-api'),
		]);
	}
}

async function ffPrintSound(ff: FF, options: FFSoundOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffSoundModuleInfo);
	const result: FFSoundDevice[] = [];
	const error = await ffDetectSound(ff, options, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (result.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No matched sound devices found'); return false; }
	let index = 1;
	for (const device of result) printDevice(ff, options, device, result.length === 1 ? 0 : index++ & 0xff);
	return true;
}
function ffParseSoundJsonObject(ff: FF, options: FFSoundOptions, module: YyjsonVal): void {
	const name = ffModuleDisplayName(ff, ffSoundModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'soundType')) {
			const [error, value] = ffJsonConfigParseEnum(val, [['main', FF_SOUND_TYPE_MAIN], ['active', FF_SOUND_TYPE_ACTIVE], ['all', FF_SOUND_TYPE_NONE]]);
			if (error) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid %s value: %s', key.v, error);
			else options.soundType = value & 0xff;
			continue;
		}
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateSoundJsonConfig(_ff: FF, options: FFSoundOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	switch (options.soundType) {
		case FF_SOUND_TYPE_MAIN: yyjson_mut_obj_add_str(doc, module, 'soundType', 'main'); break;
		case FF_SOUND_TYPE_ACTIVE: yyjson_mut_obj_add_str(doc, module, 'soundType', 'active'); break;
		case FF_SOUND_TYPE_NONE: yyjson_mut_obj_add_str(doc, module, 'soundType', 'all'); break;
	}
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}
async function ffGenerateSoundJsonResult(ff: FF, options: FFSoundOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFSoundDevice[] = [];
	const error = await ffDetectSound(ff, options, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const item of result) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', item.name);
		yyjson_mut_obj_add_strbuf(doc, obj, 'identifier', item.identifier);
		yyjson_mut_obj_add_strbuf(doc, obj, 'platformApi', item.platformApi);
		const type = yyjson_mut_obj_add_arr(doc, obj, 'type');
		if (item.type & FF_SOUND_TYPE_MAIN) yyjson_mut_arr_add_str(doc, type, 'main');
		if (item.type & FF_SOUND_TYPE_ACTIVE) yyjson_mut_arr_add_str(doc, type, 'active');
		if (item.volume !== FF_SOUND_VOLUME_UNKNOWN) yyjson_mut_obj_add_uint(doc, obj, 'volume', item.volume);
		else yyjson_mut_obj_add_null(doc, obj, 'volume');
	}
	return true;
}

export const ffSoundModuleInfo = defineModule<FFSoundOptions>('Sound', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Sound')), soundType: FF_SOUND_TYPE_MAIN, percent: { green: 80, yellow: 90, type: 0 } }),
	destroyOptions: () => {},
	parseJsonObject: ffParseSoundJsonObject,
	printModule: ffPrintSound,
	generateJsonResult: ffGenerateSoundJsonResult,
	generateJsonConfig: ffGenerateSoundJsonConfig,
});
