// fastfetch 2.71.0 src/modules/command/command.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufLines, ffStrbufSetJsonVal } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseEnum, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { FF_PROCESS_OUTPUT_BOTH, FF_PROCESS_OUTPUT_STDERR_BIT, FF_PROCESS_OUTPUT_STDOUT_BIT } from '../../common/impl/processing_linux';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_mut_obj_add_arr, yyjson_mut_arr_add_strncpy, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectCommand, ffPrepareCommand } from '../../detection/command/command';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFCommandOptions { moduleArgs: FFModuleArgs; shell: FFstrbuf; param: FFstrbuf; text: FFstrbuf; useOutput: number; parallel: boolean; splitLines: boolean }

async function ffPrintCommand(ff: FF, options: FFCommandOptions): Promise<boolean> {
	const result = new FFstrbuf();
	const error = await ffDetectCommand(ff, options, result);
	const name = ffModuleDisplayName(ff, ffCommandModuleInfo);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (!result.length) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No result generated');
		return false;
	}
	if (options.splitLines) {
		let index = 0;
		for (const line of ffStrbufLines(result)) {
			if (options.moduleArgs.outputFormat.length === 0) {
				ffPrintLogoAndKey(ff, name, ++index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
				// puts: the line ends at its first NUL
				ff.out(line.split('\0')[0] + '\n');
			} else ffPrintFormat(ff, name, ++index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.str(line, 'result')]);
		}
	} else {
		if (options.moduleArgs.outputFormat.length === 0) {
			ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
			ffStrbufPutTo(ff, result);
		} else ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(result, 'result')]);
	}
	return true;
}

function ffParseCommandJsonObject(ff: FF, options: FFCommandOptions, module: YyjsonVal): void {
	const name = (): string | null => ffModuleDisplayName(ff, ffCommandModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'shell')) { ffStrbufSetJsonVal(options.shell, val); continue; }
		if (unsafe_yyjson_equals_str(key, 'param')) { ffStrbufSetJsonVal(options.param, val); continue; }
		if (unsafe_yyjson_equals_str(key, 'text')) { ffStrbufSetJsonVal(options.text, val); continue; }
		if (unsafe_yyjson_equals_str(key, 'useStdErr')) {
			options.useOutput = yyjson_get_bool(val) ? FF_PROCESS_OUTPUT_STDERR_BIT : FF_PROCESS_OUTPUT_STDOUT_BIT;
			ffPrintError(ff, name(), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'useStdErr is deprecated, use useOutput instead');
			continue;
		}
		if (unsafe_yyjson_equals_str(key, 'useOutput')) {
			const [error, value] = ffJsonConfigParseEnum(val, [['stdout', FF_PROCESS_OUTPUT_STDOUT_BIT], ['stderr', FF_PROCESS_OUTPUT_STDERR_BIT], ['both', FF_PROCESS_OUTPUT_BOTH]]);
			if (error) ffPrintError(ff, name(), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid %s value: %s', key.v, error);
			else options.useOutput = value;
			continue;
		}
		if (unsafe_yyjson_equals_str(key, 'parallel')) { options.parallel = yyjson_get_bool(val); continue; }
		if (unsafe_yyjson_equals_str(key, 'splitLines')) { options.splitLines = yyjson_get_bool(val); continue; }
		ffPrintError(ff, name(), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateCommandJsonConfig(_ff: FF, options: FFCommandOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_strbuf(doc, module, 'shell', options.shell);
	yyjson_mut_obj_add_strbuf(doc, module, 'param', options.param);
	yyjson_mut_obj_add_strbuf(doc, module, 'text', options.text);
	switch (options.useOutput) {
		case FF_PROCESS_OUTPUT_STDOUT_BIT: yyjson_mut_obj_add_str(doc, module, 'useOutput', 'stdout'); break;
		case FF_PROCESS_OUTPUT_STDERR_BIT: yyjson_mut_obj_add_str(doc, module, 'useOutput', 'stderr'); break;
		case FF_PROCESS_OUTPUT_BOTH: yyjson_mut_obj_add_str(doc, module, 'useOutput', 'both'); break;
		default: break;
	}
	yyjson_mut_obj_add_bool(doc, module, 'parallel', options.parallel);
	yyjson_mut_obj_add_bool(doc, module, 'splitLines', options.splitLines);
}

async function ffGenerateCommandJsonResult(ff: FF, options: FFCommandOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = new FFstrbuf();
	const error = await ffDetectCommand(ff, options, result);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	if (!result.length) {
		yyjson_mut_obj_add_str(doc, module, 'error', 'No result generated');
		return false;
	}
	if (options.splitLines) {
		const jsonArray = yyjson_mut_obj_add_arr(doc, module, 'result');
		for (const line of ffStrbufLines(result)) yyjson_mut_arr_add_strncpy(doc, jsonArray, line, line.length);
	} else yyjson_mut_obj_add_strbuf(doc, module, 'result', result);
	return true;
}

export const ffCommandModuleInfo = defineModule<FFCommandOptions>('Command', {
	initOptions: () => ({
		moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Command')), shell: new FFstrbuf('/bin/sh'), param: new FFstrbuf('-c'), text: new FFstrbuf(),
		useOutput: FF_PROCESS_OUTPUT_BOTH, parallel: true, splitLines: false,
	}),
	destroyOptions: () => {},
	parseJsonObject: ffParseCommandJsonObject,
	printModule: ffPrintCommand,
	generateJsonResult: ffGenerateCommandJsonResult,
	generateJsonConfig: ffGenerateCommandJsonConfig,
	prepare: { parse: true, run: async (ff, options) => { await ffPrepareCommand(ff, options); } },
});
