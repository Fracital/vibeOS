// fastfetch 2.71.0 src/modules/de/de.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffConnectDisplayServer } from '../../detection/displayserver/displayserver';
import { ffDetectDEVersion } from '../../detection/de/de_linux';

export interface FFDEOptions { moduleArgs: FFModuleArgs }

async function ffPrintDE(ff: FF, options: FFDEOptions): Promise<boolean> {
	const result = await ffConnectDisplayServer(ff);
	const name = ffModuleDisplayName(ff, ffDEModuleInfo);
	if (result.dePrettyName.length === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No DE found');
		return false;
	}
	const version = new FFstrbuf();
	await ffDetectDEVersion(ff, result.dePrettyName, version);
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufWriteTo(ff, result.dePrettyName);
		if (version.length > 0) {
			ff.putchar(' ');
			ffStrbufWriteTo(ff, version);
		}
		ff.putchar('\n');
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(result.deProcessName, 'process-name'), FF_ARG.sb(result.dePrettyName, 'pretty-name'), FF_ARG.sb(version, 'version')]);
	}
	return true;
}

function ffParseDEJsonObject(ff: FF, options: FFDEOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'slowVersionDetection')) {
			ffPrintError(ff, ffModuleDisplayName(ff, ffDEModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, "Key `slowVersionDetection` is deprecated, it's always true");
			continue;
		}
		ffPrintError(ff, ffModuleDisplayName(ff, ffDEModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateDEJsonConfig(_ff: FF, options: FFDEOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}
async function ffGenerateDEJsonResult(ff: FF, _options: FFDEOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = await ffConnectDisplayServer(ff);
	if (result.dePrettyName.length === 0) {
		yyjson_mut_obj_add_str(doc, module, 'error', 'No DE found');
		return false;
	}
	const version = new FFstrbuf();
	await ffDetectDEVersion(ff, result.dePrettyName, version);
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'processName', result.deProcessName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'prettyName', result.dePrettyName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', version);
	return true;
}

export const ffDEModuleInfo = defineModule<FFDEOptions>('DE', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('DE')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseDEJsonObject,
	printModule: ffPrintDE,
	generateJsonResult: ffGenerateDEJsonResult,
	generateJsonConfig: ffGenerateDEJsonConfig,
});
