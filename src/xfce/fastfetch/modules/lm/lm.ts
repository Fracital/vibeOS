// fastfetch 2.71.0 src/modules/lm/lm.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { ffDetectLM, type FFLMResult } from '../../detection/lm/lm_linux';

export interface FFLMOptions { moduleArgs: FFModuleArgs }

const resultInit = (): FFLMResult => ({ service: new FFstrbuf(), prettyName: new FFstrbuf(), version: new FFstrbuf() });

async function ffPrintLM(ff: FF, options: FFLMOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffLMModuleInfo);
	const result = resultInit();
	const error = await ffDetectLM(ff, result);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (result.service.length === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No LM service found');
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufWriteTo(ff, result.prettyName);
		if (result.version.length) ff.out(sprintf(' %s', result.version.chars));
		ff.putchar('\n');
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(result.service, 'service'), FF_ARG.sb(result.prettyName, 'pretty-name'), FF_ARG.sb(result.version, 'version')]);
	}
	return true;
}
async function ffGenerateLMJsonResult(ff: FF, _options: FFLMOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = resultInit();
	const error = await ffDetectLM(ff, result);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	if (result.service.length === 0) {
		yyjson_mut_obj_add_str(doc, module, 'error', 'No LM service found');
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'service', result.service);
	yyjson_mut_obj_add_strbuf(doc, obj, 'prettyName', result.prettyName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', result.version);
	return true;
}

function ffParseLMJsonObject(ff: FF, options: FFLMOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffLMModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateLMJsonConfig(_ff: FF, options: FFLMOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}

export const ffLMModuleInfo = defineModule<FFLMOptions>('LM', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('LM')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseLMJsonObject,
	printModule: ffPrintLM,
	generateJsonResult: ffGenerateLMJsonResult,
	generateJsonConfig: ffGenerateLMJsonConfig,
});
