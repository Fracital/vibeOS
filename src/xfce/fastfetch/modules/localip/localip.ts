// fastfetch 2.71.0 src/modules/localip/localip.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendDouble, ffStrbufAppendF, ffStrbufAppendS, ffStrbufClear, ffStrbufComp, ffStrbufSetF, ffStrbufSetJsonVal } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { FFFractionTrailingZerosType } from '../../common/instance';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseEnum, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { qsort } from '../../common/musl_qsort';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_is_bool, yyjson_is_str, yyjson_mut_obj_add_arr, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_int, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectLocalIps, type FFLocalIpResult } from '../../detection/localip/localip_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export const FF_LOCALIP_TYPE_NONE = 0;
export const FF_LOCALIP_TYPE_LOOP_BIT = 1 << 0;
export const FF_LOCALIP_TYPE_IPV4_BIT = 1 << 1;
export const FF_LOCALIP_TYPE_IPV6_BIT = 1 << 2;
export const FF_LOCALIP_TYPE_MAC_BIT = 1 << 3;
export const FF_LOCALIP_TYPE_PREFIX_LEN_BIT = 1 << 4;
export const FF_LOCALIP_TYPE_MTU_BIT = 1 << 5;
export const FF_LOCALIP_TYPE_SPEED_BIT = 1 << 6;
export const FF_LOCALIP_TYPE_FLAGS_BIT = 1 << 7;
export const FF_LOCALIP_TYPE_COMPACT_BIT = 1 << 10;
export const FF_LOCALIP_TYPE_DEFAULT_ROUTE_ONLY_BIT = 1 << 11;
export const FF_LOCALIP_TYPE_ALL_IPS_BIT = 1 << 12;
export const FF_LOCALIP_IPV6_TYPE_NONE = 0b00000000;
export const FF_LOCALIP_IPV6_TYPE_GUA_BIT = 0b00000001;
export const FF_LOCALIP_IPV6_TYPE_ULA_BIT = 0b00000010;
export const FF_LOCALIP_IPV6_TYPE_LLA_BIT = 0b00000100;
export const FF_LOCALIP_IPV6_TYPE_UNKNOWN_BIT = 0b00001000;
export const FF_LOCALIP_IPV6_TYPE_SECONDARY_BIT = 0b01000000;
export const FF_LOCALIP_IPV6_TYPE_PREFERRED_BIT = 0b10000000;
export const FF_LOCALIP_IPV6_TYPE_TYPE_MASK = 0b00011111;
export const FF_LOCALIP_IPV6_TYPE_AUTO = 0b11111111;

export interface FFLocalIpOptions { moduleArgs: FFModuleArgs; showType: number; ipv6Type: number; namePrefix: FFstrbuf }

const moduleName = (ff: FF): string | null => ffModuleDisplayName(ff, ffLocalIPModuleInfo);

function formatKey(ff: FF, options: FFLocalIpOptions, ip: FFLocalIpResult, index: number, key: FFstrbuf): void {
	if (options.moduleArgs.key.length === 0) {
		if (!ip.name.length) ffStrbufSetF(ip.name, 'unknown %u', index);
		ffStrbufSetF(key, '%s (%s)', moduleName(ff), ip.name.chars);
	} else {
		ffStrbufClear(key);
		ffParseFormatString(ff, key, options.moduleArgs.key, [
			FF_ARG.uint(index, 'index'), FF_ARG.sb(ip.name, 'ifname'), FF_ARG.sb(ip.mac, 'mac'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(moduleName(ff), 'module-name'),
		]);
	}
}

function appendSpeed(ff: FF, ip: FFLocalIpResult, strbuf: FFstrbuf): void {
	const display = ff.instance.config.display;
	const trailing = display.fractionTrailingZeros === FFFractionTrailingZerosType.ALWAYS;
	if (ip.speed >= 1000000) {
		ffStrbufAppendDouble(strbuf, ip.speed / 1e6, display.fractionNdigits, trailing);
		ffStrbufAppendS(strbuf, ' Tbps');
	} else if (ip.speed >= 1000) {
		ffStrbufAppendDouble(strbuf, ip.speed / 1e3, display.fractionNdigits, trailing);
		ffStrbufAppendS(strbuf, ' Gbps');
	} else ffStrbufAppendF(strbuf, '%u Mbps', ip.speed);
}

function printIp(ff: FF, ip: FFLocalIpResult, markDefaultRoute: boolean, buffer: FFstrbuf): void {
	if (ip.ipv4.length) ffStrbufAppend(buffer, ip.ipv4);
	if (ip.ipv6.length) {
		if (buffer.length) ffStrbufAppendC(buffer, ' ');
		ffStrbufAppend(buffer, ip.ipv6);
	}
	if (ip.mac.length) {
		if (buffer.length) ffStrbufAppendF(buffer, ' (%s)', ip.mac.chars);
		else ffStrbufAppend(buffer, ip.mac);
	}
	if (ip.mtu > 0 || ip.speed > 0) {
		const flag = buffer.length > 0;
		if (flag) ffStrbufAppendS(buffer, ' [');
		if (ip.speed > 0) {
			if (ip.mtu > 0) ffStrbufAppendS(buffer, 'Speed ');
			appendSpeed(ff, ip, buffer);
			if (ip.mtu > 0) ffStrbufAppendS(buffer, ' / MTU ');
		}
		if (ip.mtu > 0) ffStrbufAppendF(buffer, '%u', ip.mtu);
		if (flag) ffStrbufAppendC(buffer, ']');
	}
	if (ip.flags.length) {
		const flag = buffer.length > 0;
		if (flag) ffStrbufAppendS(buffer, ' <');
		ffStrbufAppend(buffer, ip.flags);
		if (flag) ffStrbufAppendC(buffer, '>');
	}
	if (markDefaultRoute && ip.defaultRoute) ffStrbufAppendS(buffer, ' *');
}

async function ffPrintLocalIp(ff: FF, options: FFLocalIpOptions): Promise<boolean> {
	const results: FFLocalIpResult[] = [];
	const error = await ffDetectLocalIps(ff, options, results);
	if (error) {
		ffPrintError(ff, moduleName(ff), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (results.length === 0) {
		ffPrintError(ff, moduleName(ff), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Failed to detect any IPs');
		return false;
	}
	qsort(results, (left, right) => ffStrbufComp(left.name, right.name));
	const buffer = new FFstrbuf();
	const defaultRoute = new FFstrbuf();
	if (options.showType & FF_LOCALIP_TYPE_COMPACT_BIT) {
		ffPrintLogoAndKey(ff, moduleName(ff), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		for (const ip of results) {
			if (buffer.length) ffStrbufAppendS(buffer, ' - ');
			printIp(ff, ip, false, buffer);
		}
		ffStrbufPutTo(ff, buffer);
		ffStrbufClear(buffer);
	} else {
		const key = new FFstrbuf();
		let index = 0;
		for (const ip of results) {
			formatKey(ff, options, ip, results.length === 1 ? 0 : index + 1, key);
			if (options.moduleArgs.outputFormat.length === 0) {
				ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
				printIp(ff, ip, !(options.showType & FF_LOCALIP_TYPE_DEFAULT_ROUTE_ONLY_BIT), buffer);
				ffStrbufPutTo(ff, buffer);
			} else {
				if (ip.speed > 0) appendSpeed(ff, ip, buffer);
				ffStrbufClear(defaultRoute);
				if (ip.defaultRoute & FF_LOCALIP_TYPE_IPV4_BIT) ffStrbufAppendS(defaultRoute, 'ipv4');
				if (ip.defaultRoute & FF_LOCALIP_TYPE_IPV6_BIT) {
					if (defaultRoute.length > 0) ffStrbufAppendC(defaultRoute, ',');
					ffStrbufAppendS(defaultRoute, 'ipv6');
				}
				ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
					FF_ARG.sb(ip.ipv4, 'ipv4'), FF_ARG.sb(ip.ipv6, 'ipv6'), FF_ARG.sb(ip.mac, 'mac'), FF_ARG.sb(ip.name, 'ifname'),
					FF_ARG.sb(defaultRoute, 'is-default-route'), FF_ARG.int(ip.mtu, 'mtu'), FF_ARG.sb(buffer, 'speed'), FF_ARG.sb(ip.flags, 'flags'),
				]);
			}
			++index;
			ffStrbufClear(buffer);
			ffStrbufClear(defaultRoute);
		}
	}
	return true;
}

function ffParseLocalIpJsonObject(ff: FF, options: FFLocalIpOptions, module: YyjsonVal): void {
	const bit = (val: YyjsonVal, b: number): void => {
		if (yyjson_get_bool(val)) options.showType |= b;
		else options.showType &= ~b & 0xffff;
	};
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'showIpv4')) { bit(val, FF_LOCALIP_TYPE_IPV4_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'showIpv6')) {
			if (yyjson_is_bool(val)) {
				options.ipv6Type = FF_LOCALIP_IPV6_TYPE_AUTO;
				bit(val, FF_LOCALIP_TYPE_IPV6_BIT);
			} else if (yyjson_is_str(val)) {
				const [error, value] = ffJsonConfigParseEnum(val, [
					['auto', FF_LOCALIP_IPV6_TYPE_AUTO], ['gua', FF_LOCALIP_IPV6_TYPE_GUA_BIT], ['ula', FF_LOCALIP_IPV6_TYPE_ULA_BIT],
					['lla', FF_LOCALIP_IPV6_TYPE_LLA_BIT], ['unknown', FF_LOCALIP_IPV6_TYPE_UNKNOWN_BIT],
				]);
				if (error) ffPrintError(ff, moduleName(ff), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid %s value: %s', key.v, error);
				else {
					options.showType |= FF_LOCALIP_TYPE_IPV6_BIT;
					options.ipv6Type = value & 0xff;
				}
			}
			continue;
		}
		if (unsafe_yyjson_equals_str(key, 'showMac')) { bit(val, FF_LOCALIP_TYPE_MAC_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'showLoop')) { bit(val, FF_LOCALIP_TYPE_LOOP_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'showPrefixLen')) { bit(val, FF_LOCALIP_TYPE_PREFIX_LEN_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'showMtu')) { bit(val, FF_LOCALIP_TYPE_MTU_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'showSpeed')) { bit(val, FF_LOCALIP_TYPE_SPEED_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'showFlags')) { bit(val, FF_LOCALIP_TYPE_FLAGS_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'compact')) { bit(val, FF_LOCALIP_TYPE_COMPACT_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'defaultRouteOnly')) { bit(val, FF_LOCALIP_TYPE_DEFAULT_ROUTE_ONLY_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'showAllIps')) { bit(val, FF_LOCALIP_TYPE_ALL_IPS_BIT); continue; }
		if (unsafe_yyjson_equals_str(key, 'namePrefix')) { ffStrbufSetJsonVal(options.namePrefix, val); continue; }
		ffPrintError(ff, moduleName(ff), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateLocalIpJsonConfig(_ff: FF, options: FFLocalIpOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	const has = (b: number): boolean => !!(options.showType & b);
	yyjson_mut_obj_add_bool(doc, module, 'showIpv4', has(FF_LOCALIP_TYPE_IPV4_BIT));
	if (options.ipv6Type === FF_LOCALIP_IPV6_TYPE_AUTO) yyjson_mut_obj_add_bool(doc, module, 'showIpv6', has(FF_LOCALIP_TYPE_IPV6_BIT));
	else {
		let str: string;
		switch (options.ipv6Type) {
			case FF_LOCALIP_IPV6_TYPE_GUA_BIT: str = 'gua'; break;
			case FF_LOCALIP_IPV6_TYPE_ULA_BIT: str = 'ula'; break;
			case FF_LOCALIP_IPV6_TYPE_LLA_BIT: str = 'lla'; break;
			case FF_LOCALIP_IPV6_TYPE_UNKNOWN_BIT: str = 'unknown'; break;
			default: str = 'auto'; break;
		}
		yyjson_mut_obj_add_str(doc, module, 'showIpv6', str);
	}
	yyjson_mut_obj_add_bool(doc, module, 'showMac', has(FF_LOCALIP_TYPE_MAC_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'showLoop', has(FF_LOCALIP_TYPE_LOOP_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'showPrefixLen', has(FF_LOCALIP_TYPE_PREFIX_LEN_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'showMtu', has(FF_LOCALIP_TYPE_MTU_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'showSpeed', has(FF_LOCALIP_TYPE_SPEED_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'showFlags', has(FF_LOCALIP_TYPE_FLAGS_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'compact', has(FF_LOCALIP_TYPE_COMPACT_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'defaultRouteOnly', has(FF_LOCALIP_TYPE_DEFAULT_ROUTE_ONLY_BIT));
	yyjson_mut_obj_add_bool(doc, module, 'showAllIps', has(FF_LOCALIP_TYPE_ALL_IPS_BIT));
	yyjson_mut_obj_add_strbuf(doc, module, 'namePrefix', options.namePrefix);
}

async function ffGenerateLocalIpJsonResult(ff: FF, options: FFLocalIpOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const results: FFLocalIpResult[] = [];
	const error = await ffDetectLocalIps(ff, options, results);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const ip of results) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', ip.name);
		if (options.showType & (FF_LOCALIP_TYPE_IPV4_BIT | FF_LOCALIP_TYPE_IPV6_BIT)) {
			const defaultRoute = yyjson_mut_obj_add_obj(doc, obj, 'defaultRoute');
			if (options.showType & FF_LOCALIP_TYPE_IPV4_BIT) yyjson_mut_obj_add_bool(doc, defaultRoute, 'ipv4', !!(ip.defaultRoute & FF_LOCALIP_TYPE_IPV4_BIT));
			if (options.showType & FF_LOCALIP_TYPE_IPV6_BIT) yyjson_mut_obj_add_bool(doc, defaultRoute, 'ipv6', !!(ip.defaultRoute & FF_LOCALIP_TYPE_IPV6_BIT));
		}
		if (options.showType & FF_LOCALIP_TYPE_IPV4_BIT) yyjson_mut_obj_add_strbuf(doc, obj, 'ipv4', ip.ipv4);
		if (options.showType & FF_LOCALIP_TYPE_IPV6_BIT) yyjson_mut_obj_add_strbuf(doc, obj, 'ipv6', ip.ipv6);
		if (options.showType & FF_LOCALIP_TYPE_MAC_BIT) yyjson_mut_obj_add_strbuf(doc, obj, 'mac', ip.mac);
		if (options.showType & FF_LOCALIP_TYPE_MTU_BIT) yyjson_mut_obj_add_int(doc, obj, 'mtu', ip.mtu);
		if (options.showType & FF_LOCALIP_TYPE_SPEED_BIT) yyjson_mut_obj_add_int(doc, obj, 'speed', ip.speed);
		if (options.showType & FF_LOCALIP_TYPE_FLAGS_BIT) yyjson_mut_obj_add_strbuf(doc, obj, 'flags', ip.flags);
	}
	return true;
}

export const ffLocalIPModuleInfo = defineModule<FFLocalIpOptions>('LocalIP', {
	initOptions: () => ({
		moduleArgs: ffOptionInitModuleArg(ffModuleIcon('LocalIP')),
		showType: FF_LOCALIP_TYPE_IPV4_BIT | FF_LOCALIP_TYPE_PREFIX_LEN_BIT | FF_LOCALIP_TYPE_DEFAULT_ROUTE_ONLY_BIT,
		ipv6Type: FF_LOCALIP_IPV6_TYPE_AUTO, namePrefix: new FFstrbuf(),
	}),
	destroyOptions: () => {},
	parseJsonObject: ffParseLocalIpJsonObject,
	printModule: ffPrintLocalIp,
	generateJsonResult: ffGenerateLocalIpJsonResult,
	generateJsonConfig: ffGenerateLocalIpJsonConfig,
});
