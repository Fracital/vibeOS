// fastfetch 2.71.0 src/modules/dns/dns.c
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufContainC } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseEnum, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { unsafe_yyjson_equals_str, yyjson_mut_arr_add_strbuf, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_str, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectDNS } from '../../detection/dns/dns_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { FF_DNS_TYPE_BOTH, FF_DNS_TYPE_IPV4_BIT, FF_DNS_TYPE_IPV6_BIT, type FFDNSOptions } from './option';

async function ffPrintDNS(ff: FF, options: FFDNSOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffDNSModuleInfo);
	const result: FFstrbuf[] = [];
	const error = await ffDetectDNS(ff, options, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (result.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'NO DNS servers detected'); return false; }

	const buf = new FFstrbuf();
	for (const item of result) {
		if (!ffStrbufContainC(item, '.')) continue; // IPv4
		if (buf.length) ffStrbufAppendC(buf, ' ');
		ffStrbufAppend(buf, item);
	}
	for (const item of result) {
		if (!ffStrbufContainC(item, ':')) continue; // IPv6
		if (buf.length) ffStrbufAppendC(buf, ' ');
		ffStrbufAppend(buf, item);
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufPutTo(ff, buf);
	} else ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(buf, 'result')]);
	return true;
}

function ffParseDNSJsonObject(ff: FF, options: FFDNSOptions, module: YyjsonVal): void {
	const name = ffModuleDisplayName(ff, ffDNSModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'showType')) {
			const [error, value] = ffJsonConfigParseEnum(val, [['both', FF_DNS_TYPE_BOTH], ['ipv4', FF_DNS_TYPE_IPV4_BIT], ['ipv6', FF_DNS_TYPE_IPV6_BIT]]);
			if (error) ffPrintError(ff, name, 0, null, FF_PRINT_TYPE_NO_CUSTOM_KEY, 'Invalid %s value: %s', key.v, error);
			else options.showType = value;
			continue;
		}
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateDNSJsonConfig(_ff: FF, options: FFDNSOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	switch (options.showType & 0xff) {
		case FF_DNS_TYPE_IPV4_BIT: yyjson_mut_obj_add_str(doc, module, 'showType', 'ipv4'); break;
		case FF_DNS_TYPE_IPV6_BIT: yyjson_mut_obj_add_str(doc, module, 'showType', 'ipv6'); break;
		case FF_DNS_TYPE_BOTH: yyjson_mut_obj_add_str(doc, module, 'showType', 'both'); break;
	}
}
async function ffGenerateDNSJsonResult(ff: FF, options: FFDNSOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFstrbuf[] = [];
	const error = await ffDetectDNS(ff, options, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const item of result) yyjson_mut_arr_add_strbuf(doc, arr, item);
	return true;
}

export const ffDNSModuleInfo = defineModule<FFDNSOptions>('DNS', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('DNS')), showType: FF_DNS_TYPE_BOTH }),
	destroyOptions: () => {},
	parseJsonObject: ffParseDNSJsonObject,
	printModule: ffPrintDNS,
	generateJsonResult: ffGenerateDNSJsonResult,
	generateJsonConfig: ffGenerateDNSJsonConfig,
});
