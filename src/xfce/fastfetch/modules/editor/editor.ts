// fastfetch 2.71.0 src/modules/editor/editor.c and option.h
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
import { ffDetectEditor, type FFEditorResult } from '../../detection/editor/editor';

export interface FFEditorOptions { moduleArgs: FFModuleArgs }

async function ffPrintEditor(ff: FF, options: FFEditorOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffEditorModuleInfo);
	const result: FFEditorResult = { type: 'Unknown', name: new FFstrbuf(), path: new FFstrbuf(), exe: new FFstrbuf(), version: new FFstrbuf() };
	const error = await ffDetectEditor(ff, result);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		if (result.exe.length) {
			ffStrbufWriteTo(ff, result.exe);
			if (result.version.length) ff.out(sprintf(' %s', result.version.chars));
		} else ffStrbufWriteTo(ff, result.name);
		ff.putchar('\n');
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.str(result.type, 'type'), FF_ARG.sb(result.name, 'name'), FF_ARG.sb(result.exe, 'exe-name'), FF_ARG.sb(result.path, 'path'), FF_ARG.sb(result.version, 'version'),
		]);
	}
	return true;
}
async function ffGenerateEditorJsonResult(ff: FF, _options: FFEditorOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	// the JSON path leaves `type` unset until detection names it
	const result: FFEditorResult = { type: null, name: new FFstrbuf(), path: new FFstrbuf(), exe: new FFstrbuf(), version: new FFstrbuf() };
	const error = await ffDetectEditor(ff, result);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_str(doc, obj, 'type', result.type);
	yyjson_mut_obj_add_strbuf(doc, obj, 'name', result.name);
	yyjson_mut_obj_add_strbuf(doc, obj, 'path', result.path);
	yyjson_mut_obj_add_strbuf(doc, obj, 'exe', result.exe);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', result.version);
	return true;
}

function ffParseEditorJsonObject(ff: FF, options: FFEditorOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffEditorModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateEditorJsonConfig(_ff: FF, options: FFEditorOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}

export const ffEditorModuleInfo = defineModule<FFEditorOptions>('Editor', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Editor')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseEditorJsonObject,
	printModule: ffPrintEditor,
	generateJsonResult: ffGenerateEditorJsonResult,
	generateJsonConfig: ffGenerateEditorJsonConfig,
});
