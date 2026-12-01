// fastfetch 2.71.0 src/modules/host/host.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendF } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectHost, type FFHostResult } from '../../detection/host/host_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFHostOptions { moduleArgs: FFModuleArgs }

function newHost(): FFHostResult {
	const s = () => new FFstrbuf();
	return { family: s(), name: s(), version: s(), sku: s(), serial: s(), uuid: s(), vendor: s() };
}

async function ffPrintHost(ff: FF, options: FFHostOptions): Promise<boolean> {
	const host = newHost();
	const name = ffModuleDisplayName(ff, ffHostModuleInfo);
	const error = await ffDetectHost(ff, host);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (host.name.length === 0 && host.family.length === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'neither product_family nor product_name is set by O.E.M.');
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		const output = new FFstrbuf();
		if (host.name.length > 0) ffStrbufAppend(output, host.name);
		else ffStrbufAppend(output, host.family);
		if (host.version.length > 0) ffStrbufAppendF(output, ' (%s)', host.version.chars);
		ffStrbufPutTo(ff, output);
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(host.family, 'family'), FF_ARG.sb(host.name, 'name'), FF_ARG.sb(host.version, 'version'), FF_ARG.sb(host.sku, 'sku'),
			FF_ARG.sb(host.vendor, 'vendor'), FF_ARG.sb(host.serial, 'serial'), FF_ARG.sb(host.uuid, 'uuid'),
		]);
	}
	return true;
}

function ffParseHostJsonObject(ff: FF, options: FFHostOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffHostModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
async function ffGenerateHostJsonResult(ff: FF, _options: FFHostOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const host = newHost();
	const error = await ffDetectHost(ff, host);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	if (host.family.length === 0 && host.name.length === 0) { yyjson_mut_obj_add_str(doc, module, 'error', 'neither product_family nor product_name is set by O.E.M.'); return false; }
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'family', host.family);
	yyjson_mut_obj_add_strbuf(doc, obj, 'name', host.name);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', host.version);
	yyjson_mut_obj_add_strbuf(doc, obj, 'sku', host.sku);
	yyjson_mut_obj_add_strbuf(doc, obj, 'vendor', host.vendor);
	yyjson_mut_obj_add_strbuf(doc, obj, 'serial', host.serial);
	yyjson_mut_obj_add_strbuf(doc, obj, 'uuid', host.uuid);
	return true;
}

export const ffHostModuleInfo = defineModule<FFHostOptions>('Host', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Host')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseHostJsonObject,
	printModule: ffPrintHost,
	generateJsonResult: ffGenerateHostJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
