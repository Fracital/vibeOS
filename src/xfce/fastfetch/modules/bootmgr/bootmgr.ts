// fastfetch 2.71.0 src/modules/bootmgr/bootmgr.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufSubstrAfterLastC } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectBootmgr } from '../../detection/bootmgr/bootmgr_linux';
import type { FFBootmgrResult } from '../../detection/bootmgr/bootmgr';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFBootmgrOptions { moduleArgs: FFModuleArgs }

function newResult(): FFBootmgrResult { return { name: new FFstrbuf(), firmware: new FFstrbuf(), order: 0, secureBoot: false }; }

async function ffPrintBootmgr(ff: FF, options: FFBootmgrOptions): Promise<boolean> {
	const bootmgr = newResult();
	const name = ffModuleDisplayName(ff, ffBootmgrModuleInfo);
	const error = await ffDetectBootmgr(ff, bootmgr);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	const firmwareName = new FFstrbuf(bootmgr.firmware.chars);
	ffStrbufSubstrAfterLastC(firmwareName, '\\');
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufWriteTo(ff, bootmgr.name);
		if (firmwareName.length > 0) ff.out(sprintf(' - %s\n', firmwareName.chars));
		else ff.putchar('\n');
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(bootmgr.name, 'name'), FF_ARG.sb(bootmgr.firmware, 'firmware-path'), FF_ARG.sb(firmwareName, 'firmware-name'),
			FF_ARG.bool(bootmgr.secureBoot, 'secure-boot'), FF_ARG.uint16(bootmgr.order, 'order'),
		]);
	}
	return true;
}

function ffParseBootmgrJsonObject(ff: FF, options: FFBootmgrOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffBootmgrModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
async function ffGenerateBootmgrJsonResult(ff: FF, _options: FFBootmgrOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const bootmgr = newResult();
	const error = await ffDetectBootmgr(ff, bootmgr);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'name', bootmgr.name);
	yyjson_mut_obj_add_strbuf(doc, obj, 'firmware', bootmgr.firmware);
	yyjson_mut_obj_add_uint(doc, obj, 'order', bootmgr.order);
	yyjson_mut_obj_add_bool(doc, obj, 'secureBoot', bootmgr.secureBoot);
	return true;
}

export const ffBootmgrModuleInfo = defineModule<FFBootmgrOptions>('Bootmgr', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Bootmgr')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseBootmgrJsonObject,
	printModule: ffPrintBootmgr,
	generateJsonResult: ffGenerateBootmgrJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
