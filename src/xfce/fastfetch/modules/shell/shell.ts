// fastfetch 2.71.0 src/modules/shell/shell.c and option.h
import type { FF } from '../../common/ff';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, yyjson_mut_obj_add_int, yyjson_mut_obj_add_null, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_strcpy, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectShell } from '../../detection/terminalshell/terminalshell';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFShellOptions { moduleArgs: FFModuleArgs }

async function ffPrintShell(ff: FF, options: FFShellOptions): Promise<boolean> {
	const result = await ffDetectShell(ff);
	const name = ffModuleDisplayName(ff, ffShellModuleInfo);
	if (result.processName.length === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, "Couldn't detect shell");
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufWriteTo(ff, result.prettyName);
		if (result.version.length > 0) {
			ff.putchar(' ');
			ffStrbufWriteTo(ff, result.version);
		}
		ff.putchar('\n');
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(result.processName, 'process-name'), FF_ARG.sb(result.exe, 'exe'), FF_ARG.str(result.exeName, 'exe-name'), FF_ARG.sb(result.version, 'version'),
			FF_ARG.uint(result.pid, 'pid'), FF_ARG.sb(result.prettyName, 'pretty-name'), FF_ARG.sb(result.exePath, 'exe-path'), FF_ARG.int(result.tty, 'tty'),
		]);
	}
	return true;
}

function ffParseShellJsonObject(ff: FF, options: FFShellOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffShellModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateShellJsonConfig(_ff: FF, options: FFShellOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}
async function ffGenerateShellJsonResult(ff: FF, _options: FFShellOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = await ffDetectShell(ff);
	if (result.processName.length === 0) {
		yyjson_mut_obj_add_str(doc, module, 'error', "Couldn't detect shell");
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'exe', result.exe);
	yyjson_mut_obj_add_strcpy(doc, obj, 'exeName', result.exeName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'exePath', result.exePath);
	yyjson_mut_obj_add_uint(doc, obj, 'pid', result.pid);
	yyjson_mut_obj_add_uint(doc, obj, 'ppid', result.ppid);
	yyjson_mut_obj_add_strbuf(doc, obj, 'processName', result.processName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'prettyName', result.prettyName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', result.version);
	if (result.tty >= 0) yyjson_mut_obj_add_int(doc, obj, 'tty', result.tty);
	else yyjson_mut_obj_add_null(doc, obj, 'tty');
	return true;
}

export const ffShellModuleInfo = defineModule<FFShellOptions>('Shell', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Shell')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseShellJsonObject,
	printModule: ffPrintShell,
	generateJsonResult: ffGenerateShellJsonResult,
	generateJsonConfig: ffGenerateShellJsonConfig,
});
