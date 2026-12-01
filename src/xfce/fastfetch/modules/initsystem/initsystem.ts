// fastfetch 2.71.0 src/modules/initsystem/initsystem.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { ffDetectInitSystem, type FFInitSystemResult } from '../../detection/initsystem/initsystem_linux';

export interface FFInitSystemOptions { moduleArgs: FFModuleArgs }

const resultInit = (): FFInitSystemResult => ({ name: new FFstrbuf(), exe: new FFstrbuf(), version: new FFstrbuf(), pid: 1 });

async function ffPrintInitSystem(ff: FF, options: FFInitSystemOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffInitSystemModuleInfo);
	const result = resultInit();
	const error = await ffDetectInitSystem(ff, result);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufWriteTo(ff, result.name);
		if (result.version.length) ff.out(sprintf(' %s\n', result.version.chars));
		else ff.putchar('\n');
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(result.name, 'name'), FF_ARG.sb(result.exe, 'exe'), FF_ARG.sb(result.version, 'version'), FF_ARG.uint(result.pid, 'pid')]);
	}
	return true;
}
async function ffGenerateInitSystemJsonResult(ff: FF, _options: FFInitSystemOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = resultInit();
	const error = await ffDetectInitSystem(ff, result);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'name', result.name);
	yyjson_mut_obj_add_strbuf(doc, obj, 'exe', result.exe);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', result.version);
	yyjson_mut_obj_add_uint(doc, obj, 'pid', result.pid);
	return true;
}

function ffParseInitSystemJsonObject(ff: FF, options: FFInitSystemOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffInitSystemModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateInitSystemJsonConfig(_ff: FF, options: FFInitSystemOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}

export const ffInitSystemModuleInfo = defineModule<FFInitSystemOptions>('InitSystem', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('InitSystem')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseInitSystemJsonObject,
	printModule: ffPrintInitSystem,
	generateJsonResult: ffGenerateInitSystemJsonResult,
	generateJsonConfig: ffGenerateInitSystemJsonConfig,
});
