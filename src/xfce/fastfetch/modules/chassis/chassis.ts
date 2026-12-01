// fastfetch 2.71.0 src/modules/chassis/chassis.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectChassis } from '../../detection/chassis/chassis_linux';
import type { FFChassisResult } from '../../detection/chassis/chassis';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFChassisOptions { moduleArgs: FFModuleArgs }

function newResult(): FFChassisResult { const s = () => new FFstrbuf(); return { type: s(), serial: s(), vendor: s(), version: s() }; }

async function ffPrintChassis(ff: FF, options: FFChassisOptions): Promise<boolean> {
	const result = newResult();
	const name = ffModuleDisplayName(ff, ffChassisModuleInfo);
	const error = await ffDetectChassis(ff, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (result.type.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'chassis_type is not set by O.E.M.'); return false; }
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufWriteTo(ff, result.type);
		if (result.version.length) ff.out(sprintf(' (%s)', result.version.chars));
		ff.putchar('\n');
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(result.type, 'type'), FF_ARG.sb(result.vendor, 'vendor'), FF_ARG.sb(result.version, 'version'), FF_ARG.sb(result.serial, 'serial'),
		]);
	}
	return true;
}

function ffParseChassisJsonObject(ff: FF, options: FFChassisOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffChassisModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
async function ffGenerateChassisJsonResult(ff: FF, _options: FFChassisOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = newResult();
	const error = await ffDetectChassis(ff, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	if (result.type.length === 0) { yyjson_mut_obj_add_str(doc, module, 'error', 'chassis_type is not set by O.E.M.'); return false; }
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'type', result.type);
	yyjson_mut_obj_add_strbuf(doc, obj, 'vendor', result.vendor);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', result.version);
	yyjson_mut_obj_add_strbuf(doc, obj, 'serial', result.serial);
	return true;
}

export const ffChassisModuleInfo = defineModule<FFChassisOptions>('Chassis', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Chassis')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseChassisJsonObject,
	printModule: ffPrintChassis,
	generateJsonResult: ffGenerateChassisJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
