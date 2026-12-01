// fastfetch 2.71.0 src/modules/poweradapter/poweradapter.c and option.h
import type { FF } from '../../common/ff';
import { type FFModuleArgs, ffOptionInitModuleArg } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_int, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_arr_add_obj, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectPowerAdapter, type FFPowerAdapterResult } from '../../detection/poweradapter/poweradapter_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFPowerAdapterOptions { moduleArgs: FFModuleArgs }

async function ffPrintPowerAdapter(ff: FF, options: FFPowerAdapterOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffPowerAdapterModuleInfo);
	const results: FFPowerAdapterResult[] = [];
	const error = await ffDetectPowerAdapter(ff, results);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (results.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No power adapters found'); return false; }
	for (let i = 0; i < results.length; i++) {
		const result = results[i];
		if (options.moduleArgs.outputFormat.length === 0) {
			ffPrintLogoAndKey(ff, name, i & 0xff, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
			if (result.name.length > 0) ff.out(result.name.chars + '\n');
			else ff.out(sprintf('%dW\n', result.watts));
		} else {
			ffPrintFormat(ff, name, i & 0xff, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
				FF_ARG.int(result.watts, 'watts'), FF_ARG.sb(result.name, 'name'), FF_ARG.sb(result.manufacturer, 'manufacturer'),
				FF_ARG.sb(result.modelName, 'model-name'), FF_ARG.sb(result.description, 'description'), FF_ARG.sb(result.serial, 'serial'),
			]);
		}
	}
	return true;
}

function ffParsePowerAdapterJsonObject(ff: FF, options: FFPowerAdapterOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffPowerAdapterModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
async function ffGeneratePowerAdapterJsonResult(ff: FF, _options: FFPowerAdapterOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const results: FFPowerAdapterResult[] = [];
	const error = await ffDetectPowerAdapter(ff, results);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const item of results) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'description', item.description);
		yyjson_mut_obj_add_strbuf(doc, obj, 'manufacturer', item.manufacturer);
		yyjson_mut_obj_add_strbuf(doc, obj, 'modelName', item.modelName);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', item.name);
		yyjson_mut_obj_add_strbuf(doc, obj, 'serial', item.serial);
		yyjson_mut_obj_add_int(doc, obj, 'watts', item.watts);
	}
	return true;
}

export const ffPowerAdapterModuleInfo = defineModule<FFPowerAdapterOptions>('PowerAdapter', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('PowerAdapter')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParsePowerAdapterJsonObject,
	printModule: ffPrintPowerAdapter,
	generateJsonResult: ffGeneratePowerAdapterJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
