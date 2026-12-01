// fastfetch 2.71.0 src/modules/tpm/tpm.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectTPM, type FFTPMResult } from '../../detection/tpm/tpm_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFTPMOptions { moduleArgs: FFModuleArgs }

function newResult(): FFTPMResult { return { version: new FFstrbuf(), description: new FFstrbuf() }; }

async function ffPrintTPM(ff: FF, options: FFTPMOptions): Promise<boolean> {
	const result = newResult();
	const name = ffModuleDisplayName(ff, ffTPMModuleInfo);
	const error = await ffDetectTPM(ff, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		if (result.description.length > 0) ffStrbufPutTo(ff, result.description);
		else ffStrbufPutTo(ff, result.version);
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(result.version, 'version'), FF_ARG.sb(result.description, 'description'),
		]);
	}
	return true;
}

function ffParseTPMJsonObject(ff: FF, options: FFTPMOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffTPMModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
async function ffGenerateTPMJsonResult(ff: FF, _options: FFTPMOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = newResult();
	const error = await ffDetectTPM(ff, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', result.version);
	yyjson_mut_obj_add_strbuf(doc, obj, 'description', result.description);
	return true;
}

export const ffTPMModuleInfo = defineModule<FFTPMOptions>('TPM', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('TPM')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseTPMJsonObject,
	printModule: ffPrintTPM,
	generateJsonResult: ffGenerateTPMJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
