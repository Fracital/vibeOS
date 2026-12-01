// fastfetch 2.71.0 src/modules/terminal/terminal.c and option.h
import type { FF } from '../../common/ff';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_strcpy, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectTerminal } from '../../detection/terminalshell/terminalshell';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFTerminalOptions { moduleArgs: FFModuleArgs }

async function ffPrintTerminal(ff: FF, options: FFTerminalOptions): Promise<boolean> {
	const result = await ffDetectTerminal(ff);
	const name = ffModuleDisplayName(ff, ffTerminalModuleInfo);
	if (result.processName.length === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, "Couldn't detect terminal");
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		if (result.version.length) ff.out(sprintf('%s %s\n', result.prettyName.chars, result.version.chars));
		else ffStrbufPutTo(ff, result.prettyName);
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(result.processName, 'process-name'), FF_ARG.sb(result.exe, 'exe'), FF_ARG.str(result.exeName, 'exe-name'), FF_ARG.uint(result.pid, 'pid'),
			FF_ARG.sb(result.prettyName, 'pretty-name'), FF_ARG.sb(result.version, 'version'), FF_ARG.sb(result.exePath, 'exe-path'), FF_ARG.sb(result.tty, 'tty'),
		]);
	}
	return true;
}

function ffParseTerminalJsonObject(ff: FF, options: FFTerminalOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffTerminalModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateTerminalJsonConfig(_ff: FF, options: FFTerminalOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}
async function ffGenerateTerminalJsonResult(ff: FF, _options: FFTerminalOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = await ffDetectTerminal(ff);
	if (result.processName.length === 0) {
		yyjson_mut_obj_add_str(doc, module, 'error', "Couldn't detect terminal");
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'processName', result.processName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'exe', result.exe);
	yyjson_mut_obj_add_strcpy(doc, obj, 'exeName', result.exeName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'exePath', result.exePath);
	yyjson_mut_obj_add_uint(doc, obj, 'pid', result.pid);
	yyjson_mut_obj_add_uint(doc, obj, 'ppid', result.ppid);
	yyjson_mut_obj_add_strbuf(doc, obj, 'prettyName', result.prettyName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', result.version);
	yyjson_mut_obj_add_strbuf(doc, obj, 'tty', result.tty);
	return true;
}

export const ffTerminalModuleInfo = defineModule<FFTerminalOptions>('Terminal', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Terminal')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseTerminalJsonObject,
	printModule: ffPrintTerminal,
	generateJsonResult: ffGenerateTerminalJsonResult,
	generateJsonConfig: ffGenerateTerminalJsonConfig,
});
