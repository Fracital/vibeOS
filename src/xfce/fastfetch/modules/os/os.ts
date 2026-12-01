// fastfetch 2.71.0 src/modules/os/os.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendS, ffStrbufContainIgnCase, ffStrbufSetStatic } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectOS, type FFOSResult } from '../../detection/os/os';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFOSOptions { moduleArgs: FFModuleArgs }

function buildOutputDefault(ff: FF, os: FFOSResult, result: FFstrbuf): void {
	if (os.name.length > 0) ffStrbufAppend(result, os.name);
	else if (os.prettyName.length > 0) ffStrbufAppend(result, os.prettyName);
	else if (os.id.length > 0) ffStrbufAppend(result, os.id);
	else ffStrbufAppend(result, ff.instance.state.platform.sysinfo.name);
	if (os.codename.length > 0 && !ffStrbufContainIgnCase(result, os.codename)) { ffStrbufAppendC(result, ' '); ffStrbufAppend(result, os.codename); }
	if (os.versionID.length > 0 && !ffStrbufContainIgnCase(result, os.versionID)) { ffStrbufAppendC(result, ' '); ffStrbufAppend(result, os.versionID); }
	else if (os.versionID.length === 0 && os.version.length > 0 && !ffStrbufContainIgnCase(result, os.version)) { ffStrbufAppendC(result, ' '); ffStrbufAppend(result, os.version); }
	if (os.variant.length > 0 && !ffStrbufContainIgnCase(result, os.variant)) { ffStrbufAppendS(result, ' ('); ffStrbufAppend(result, os.variant); ffStrbufAppendC(result, ')'); }
	else if (os.variant.length === 0 && os.variantID.length > 0 && !ffStrbufContainIgnCase(result, os.variantID)) { ffStrbufAppendS(result, ' ('); ffStrbufAppend(result, os.variantID); ffStrbufAppendC(result, ')'); }
}

async function ffPrintOS(ff: FF, options: FFOSOptions): Promise<boolean> {
	const os = await ffDetectOS(ff);
	const name = ffModuleDisplayName(ff, ffOSModuleInfo);
	const sysinfo = ff.instance.state.platform.sysinfo;
	if (os.name.length === 0 && os.prettyName.length === 0 && os.id.length === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Could not detect OS');
		return false;
	}
	const key = new FFstrbuf();
	if (options.moduleArgs.key.length === 0) ffStrbufSetStatic(key, name);
	else ffParseFormatString(ff, key, options.moduleArgs.key, [
		FF_ARG.sb(sysinfo.name, 'sysname'), FF_ARG.sb(os.name, 'name'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
	]);
	if (options.moduleArgs.outputFormat.length === 0) {
		const result = new FFstrbuf();
		if (os.prettyName.length > 0) ffStrbufAppend(result, os.prettyName);
		else buildOutputDefault(ff, os, result);
		if (!ffStrbufContainIgnCase(result, sysinfo.architecture)) { ffStrbufAppendC(result, ' '); ffStrbufAppend(result, sysinfo.architecture); }
		ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
		ffStrbufPutTo(ff, result);
	} else {
		ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
			FF_ARG.sb(sysinfo.name, 'sysname'), FF_ARG.sb(os.name, 'name'), FF_ARG.sb(os.prettyName, 'pretty-name'), FF_ARG.sb(os.id, 'id'),
			FF_ARG.sb(os.idLike, 'id-like'), FF_ARG.sb(os.variant, 'variant'), FF_ARG.sb(os.variantID, 'variant-id'), FF_ARG.sb(os.version, 'version'),
			FF_ARG.sb(os.versionID, 'version-id'), FF_ARG.sb(os.codename, 'codename'), FF_ARG.sb(os.buildID, 'build-id'),
			FF_ARG.sb(sysinfo.architecture, 'arch'), FF_ARG.sb(sysinfo.release, 'kernel-release'),
		]);
	}
	return true;
}

function ffParseOSJsonObject(ff: FF, options: FFOSOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffOSModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateOSJsonConfig(_ff: FF, options: FFOSOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}
async function ffGenerateOSJsonResult(ff: FF, _options: FFOSOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const os = await ffDetectOS(ff);
	if (os.name.length === 0 && os.prettyName.length === 0 && os.id.length === 0) {
		yyjson_mut_obj_add_str(doc, module, 'error', 'Could not detect OS');
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'buildID', os.buildID);
	yyjson_mut_obj_add_strbuf(doc, obj, 'codename', os.codename);
	yyjson_mut_obj_add_strbuf(doc, obj, 'id', os.id);
	yyjson_mut_obj_add_strbuf(doc, obj, 'idLike', os.idLike);
	yyjson_mut_obj_add_strbuf(doc, obj, 'name', os.name);
	yyjson_mut_obj_add_strbuf(doc, obj, 'prettyName', os.prettyName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'variant', os.variant);
	yyjson_mut_obj_add_strbuf(doc, obj, 'variantID', os.variantID);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', os.version);
	yyjson_mut_obj_add_strbuf(doc, obj, 'versionID', os.versionID);
	return true;
}

export const ffOSModuleInfo = defineModule<FFOSOptions>('OS', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('OS')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseOSJsonObject,
	printModule: ffPrintOS,
	generateJsonResult: ffGenerateOSJsonResult,
	generateJsonConfig: ffGenerateOSJsonConfig,
});
