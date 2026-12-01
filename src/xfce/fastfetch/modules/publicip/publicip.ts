// fastfetch 2.71.0 src/modules/publicip/publicip.c
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufSetJsonVal } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_get_uint, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectPublicIp, ffPreparePublicIp, type FFPublicIpResult } from '../../detection/publicip/publicip';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import type { FFPublicIPOptions } from './option';

async function ffPrintPublicIp(ff: FF, options: FFPublicIPOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffPublicIPModuleInfo);
	const result: FFPublicIpResult = { ip: new FFstrbuf(), location: new FFstrbuf() };
	const error = await ffDetectPublicIp(ff, options, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		if (result.location.length) ff.out(sprintf('%s (%s)\n', result.ip.chars, result.location.chars));
		else ffStrbufPutTo(ff, result.ip);
	} else ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(result.ip, 'ip'), FF_ARG.sb(result.location, 'location')]);
	return true;
}
function ffParsePublicIpJsonObject(ff: FF, options: FFPublicIPOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'url')) { ffStrbufSetJsonVal(options.url, val); continue; }
		if (unsafe_yyjson_equals_str(key, 'timeout')) { options.timeout = Number(BigInt.asUintN(32, yyjson_get_uint(val))); continue; }
		if (unsafe_yyjson_equals_str(key, 'ipv6')) { options.ipv6 = yyjson_get_bool(val); continue; }
		ffPrintError(ff, ffModuleDisplayName(ff, ffPublicIPModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGeneratePublicIpJsonConfig(_ff: FF, options: FFPublicIPOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_strbuf(doc, module, 'url', options.url);
	yyjson_mut_obj_add_uint(doc, module, 'timeout', options.timeout);
	yyjson_mut_obj_add_bool(doc, module, 'ipv6', options.ipv6);
}
async function ffGeneratePublicIpJsonResult(ff: FF, options: FFPublicIPOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFPublicIpResult = { ip: new FFstrbuf(), location: new FFstrbuf() };
	const error = await ffDetectPublicIp(ff, options, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'ip', result.ip);
	yyjson_mut_obj_add_strbuf(doc, obj, 'location', result.location);
	return true;
}

export const ffPublicIPModuleInfo = defineModule<FFPublicIPOptions>('PublicIP', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('PublicIP')), url: new FFstrbuf(), timeout: 0, ipv6: false }),
	destroyOptions: () => {},
	parseJsonObject: ffParsePublicIpJsonObject,
	printModule: ffPrintPublicIp,
	generateJsonResult: ffGeneratePublicIpJsonResult,
	generateJsonConfig: ffGeneratePublicIpJsonConfig,
	prepare: { parse: true, run: ffPreparePublicIp },
});
