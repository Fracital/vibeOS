// fastfetch 2.71.0 src/modules/processes/processes.c and option.h
import type { FF } from '../../common/ff';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectProcesses, type FFProcessesResult } from '../../detection/processes/processes_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFProcessesOptions { moduleArgs: FFModuleArgs; countKprocs: boolean }

async function ffPrintProcesses(ff: FF, options: FFProcessesOptions): Promise<boolean> {
	const result: FFProcessesResult = { processes: 0, threads: 0 };
	const error = await ffDetectProcesses(ff, options, result);
	const name = ffModuleDisplayName(ff, ffProcessesModuleInfo);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ff.out(sprintf('%u (%u threads)\n', result.processes, result.threads));
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.uint(result.processes, 'result'), FF_ARG.uint(result.threads, 'threads')]);
	}
	return true;
}

function ffParseProcessesJsonObject(ff: FF, options: FFProcessesOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'countKprocs')) { options.countKprocs = yyjson_get_bool(val); continue; }
		ffPrintError(ff, ffModuleDisplayName(ff, ffProcessesModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateProcessesJsonConfig(_ff: FF, options: FFProcessesOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_bool(doc, module, 'countKprocs', options.countKprocs);
}

async function ffGenerateProcessesJsonResult(ff: FF, options: FFProcessesOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFProcessesResult = { processes: 0, threads: 0 };
	const error = await ffDetectProcesses(ff, options, result);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_uint(doc, obj, 'processes', result.processes);
	yyjson_mut_obj_add_uint(doc, obj, 'threads', result.threads);
	return true;
}

export const ffProcessesModuleInfo = defineModule<FFProcessesOptions>('Processes', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Processes')), countKprocs: false }),
	destroyOptions: () => {},
	parseJsonObject: ffParseProcessesJsonObject,
	printModule: ffPrintProcesses,
	generateJsonResult: ffGenerateProcessesJsonResult,
	generateJsonConfig: ffGenerateProcessesJsonConfig,
});
