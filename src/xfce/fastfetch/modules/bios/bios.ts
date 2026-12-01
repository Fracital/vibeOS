// fastfetch 2.71.0 src/modules/bios/bios.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufClear, ffStrbufIgnCaseEqualS, ffStrbufSetF, ffStrbufSetStatic } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo as writeTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectBios, type FFBiosResult } from '../../detection/bios/bios_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFBiosOptions { moduleArgs: FFModuleArgs }

function newResult(): FFBiosResult { const s = () => new FFstrbuf(); return { date: s(), release: s(), vendor: s(), version: s(), type: s() }; }

async function ffPrintBios(ff: FF, options: FFBiosOptions): Promise<boolean> {
	const bios = newResult();
	const name = ffModuleDisplayName(ff, ffBiosModuleInfo);
	const error = await ffDetectBios(ff, bios);
	const key = new FFstrbuf();
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (bios.version.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'bios_version is not set.'); return false; }
	if (options.moduleArgs.key.length === 0) {
		if (bios.type.length === 0) ffStrbufSetStatic(bios.type, 'Unknown');
		else if (ffStrbufIgnCaseEqualS(bios.type, 'BIOS')) ffStrbufSetStatic(bios.type, 'Legacy');
		ffStrbufSetF(key, '%s (%s)', name, bios.type.chars);
	} else {
		ffStrbufClear(key);
		ffParseFormatString(ff, key, options.moduleArgs.key, [
			FF_ARG.sb(bios.type, 'type'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
		]);
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
		writeTo(ff, bios.version);
		if (bios.release.length) ff.out(sprintf(' (%s)\n', bios.release.chars));
		else ff.putchar('\n');
	} else {
		ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
			FF_ARG.sb(bios.date, 'date'), FF_ARG.sb(bios.release, 'release'), FF_ARG.sb(bios.vendor, 'vendor'), FF_ARG.sb(bios.version, 'version'), FF_ARG.sb(bios.type, 'type'),
		]);
	}
	return true;
}

function ffParseBiosJsonObject(ff: FF, options: FFBiosOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffBiosModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
async function ffGenerateBiosJsonResult(ff: FF, _options: FFBiosOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const bios = newResult();
	const error = await ffDetectBios(ff, bios);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'date', bios.date);
	yyjson_mut_obj_add_strbuf(doc, obj, 'release', bios.release);
	yyjson_mut_obj_add_strbuf(doc, obj, 'vendor', bios.vendor);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', bios.version);
	yyjson_mut_obj_add_strbuf(doc, obj, 'type', bios.type);
	return true;
}

export const ffBiosModuleInfo = defineModule<FFBiosOptions>('Bios', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Bios')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseBiosJsonObject,
	printModule: ffPrintBios,
	generateJsonResult: ffGenerateBiosJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
