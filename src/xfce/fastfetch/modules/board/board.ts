// fastfetch 2.71.0 src/modules/board/board.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectBoard, type FFBoardResult } from '../../detection/board/board_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { ffStrbufWriteTo as writeTo } from '../../common/impl/printing';

export interface FFBoardOptions { moduleArgs: FFModuleArgs }

function newResult(): FFBoardResult { const s = () => new FFstrbuf(); return { name: s(), vendor: s(), version: s(), serial: s() }; }

async function ffPrintBoard(ff: FF, options: FFBoardOptions): Promise<boolean> {
	const result = newResult();
	const name = ffModuleDisplayName(ff, ffBoardModuleInfo);
	const error = await ffDetectBoard(ff, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (result.name.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'board_name is not set.'); return false; }
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		writeTo(ff, result.name);
		if (result.version.length) ff.out(sprintf(' (%s)', result.version.chars));
		ff.putchar('\n');
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(result.name, 'name'), FF_ARG.sb(result.vendor, 'vendor'), FF_ARG.sb(result.version, 'version'), FF_ARG.sb(result.serial, 'serial'),
		]);
	}
	return true;
}

function ffParseBoardJsonObject(ff: FF, options: FFBoardOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffBoardModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
async function ffGenerateBoardJsonResult(ff: FF, _options: FFBoardOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const board = newResult();
	const error = await ffDetectBoard(ff, board);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	if (board.name.length === 0) { yyjson_mut_obj_add_str(doc, module, 'error', 'board_name is not set.'); return false; }
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'name', board.name);
	yyjson_mut_obj_add_strbuf(doc, obj, 'vendor', board.vendor);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', board.version);
	yyjson_mut_obj_add_strbuf(doc, obj, 'serial', board.serial);
	return true;
}

export const ffBoardModuleInfo = defineModule<FFBoardOptions>('Board', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Board')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseBoardJsonObject,
	printModule: ffPrintBoard,
	generateJsonResult: ffGenerateBoardJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
