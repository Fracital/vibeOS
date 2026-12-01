// fastfetch 2.71.0 src/modules/wifi/wifi.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { DBL_MAX, ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, type FFPercentageModuleConfig, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { FFSpaceBeforeUnitType } from '../../common/instance';
import { yyjson_mut_arr_add_obj, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_null, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_real, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectWifi, type FFWifiResult } from '../../detection/wifi/wifi_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFWifiOptions { moduleArgs: FFModuleArgs; percent: FFPercentageModuleConfig }

async function ffPrintWifi(ff: FF, options: FFWifiOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffWifiModuleInfo);
	const result: FFWifiResult[] = [];
	const error = await ffDetectWifi(ff, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (!result.length) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No Wifi interfaces found'); return false; }
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;
	for (let index = 0; index < result.length; ++index) {
		const item = result[index];
		const moduleIndex = result.length === 1 ? 0 : (index + 1) & 0xff;
		// https://en.wikipedia.org/wiki/List_of_WLAN_channels
		const f = item.conn.frequency;
		const bandStr = f > 58000 ? '60' : f > 40000 ? '45' : f > 5900 ? '6' : f > 5100 ? '5' : f > 4900 ? '4.9' : f > 3600 ? '3.65' : f > 2000 ? '2.4' : f > 800 ? '0.9' : '';
		if (options.moduleArgs.outputFormat.length === 0) {
			ffPrintLogoAndKey(ff, name, moduleIndex, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
			const buffer = new FFstrbuf();
			if (item.conn.ssid.length) {
				if (item.conn.signalQuality !== -DBL_MAX && (percentType & FF_PERCENTAGE_TYPE_BAR_BIT)) {
					ffPercentAppendBar(ff, buffer, item.conn.signalQuality, options.percent, options.moduleArgs);
					ffStrbufAppendC(buffer, ' ');
				}
				if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) {
					ffStrbufAppend(buffer, item.conn.ssid);
					if (item.conn.protocol.length) { ffStrbufAppendS(buffer, ' - '); ffStrbufAppend(buffer, item.conn.protocol); }
					if (bandStr) ffStrbufAppendF(buffer, ' - %s%sGHz', bandStr, ff.instance.config.display.freqSpaceBeforeUnit === FFSpaceBeforeUnitType.NEVER ? '' : ' ');
					if (item.conn.security.length) { ffStrbufAppendS(buffer, ' - '); ffStrbufAppend(buffer, item.conn.security); }
					ffStrbufAppendC(buffer, ' ');
				}
				if (item.conn.signalQuality !== -DBL_MAX && (percentType & FF_PERCENTAGE_TYPE_NUM_BIT)) ffPercentAppendNum(ff, buffer, item.conn.signalQuality, options.percent, buffer.length > 0, options.moduleArgs);
				ffStrbufTrimRight(buffer, ' ');
			} else ffStrbufAppend(buffer, item.inf.status);
			ffStrbufPutTo(ff, buffer);
		} else {
			const percentNum = new FFstrbuf();
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, percentNum, item.conn.signalQuality, options.percent, false, options.moduleArgs);
			const percentBar = new FFstrbuf();
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, percentBar, item.conn.signalQuality, options.percent, options.moduleArgs);
			ffPrintFormat(ff, name, moduleIndex, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
				FF_ARG.sb(item.inf.description, 'inf-desc'), FF_ARG.sb(item.inf.status, 'inf-status'), FF_ARG.sb(item.conn.status, 'status'),
				FF_ARG.sb(item.conn.ssid, 'ssid'), FF_ARG.sb(item.conn.bssid, 'bssid'), FF_ARG.sb(item.conn.protocol, 'protocol'),
				FF_ARG.sb(percentNum, 'signal-quality'), FF_ARG.double(item.conn.rxRate, 'rx-rate'), FF_ARG.double(item.conn.txRate, 'tx-rate'),
				FF_ARG.sb(item.conn.security, 'security'), FF_ARG.sb(percentBar, 'signal-quality-bar'), FF_ARG.uint16(item.conn.channel, 'channel'),
				FF_ARG.uint16(item.conn.channelWidth, 'channel-width'), FF_ARG.str(bandStr, 'band'),
			]);
		}
	}
	return true;
}
function ffParseWifiJsonObject(ff: FF, options: FFWifiOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffWifiModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateWifiJsonConfig(_ff: FF, options: FFWifiOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}
async function ffGenerateWifiJsonResult(ff: FF, _options: FFWifiOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFWifiResult[] = [];
	const error = await ffDetectWifi(ff, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const wifi of result) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		const inf = yyjson_mut_obj_add_obj(doc, obj, 'inf');
		yyjson_mut_obj_add_strbuf(doc, inf, 'description', wifi.inf.description);
		yyjson_mut_obj_add_strbuf(doc, inf, 'status', wifi.inf.status);
		const conn = yyjson_mut_obj_add_obj(doc, obj, 'conn');
		yyjson_mut_obj_add_strbuf(doc, conn, 'status', wifi.conn.status);
		yyjson_mut_obj_add_strbuf(doc, conn, 'ssid', wifi.conn.ssid);
		yyjson_mut_obj_add_strbuf(doc, conn, 'bssid', wifi.conn.bssid);
		yyjson_mut_obj_add_strbuf(doc, conn, 'protocol', wifi.conn.protocol);
		yyjson_mut_obj_add_strbuf(doc, conn, 'security', wifi.conn.security);
		if (wifi.conn.signalQuality !== -DBL_MAX) yyjson_mut_obj_add_real(doc, conn, 'signalQuality', wifi.conn.signalQuality);
		else yyjson_mut_obj_add_null(doc, conn, 'signalQuality');
		if (wifi.conn.rxRate !== -DBL_MAX) yyjson_mut_obj_add_real(doc, conn, 'rxRate', wifi.conn.rxRate);
		else yyjson_mut_obj_add_null(doc, conn, 'rxRate');
		if (wifi.conn.txRate !== -DBL_MAX) yyjson_mut_obj_add_real(doc, conn, 'txRate', wifi.conn.txRate);
		else yyjson_mut_obj_add_null(doc, conn, 'txRate');
		yyjson_mut_obj_add_uint(doc, conn, 'channel', wifi.conn.channel);
		yyjson_mut_obj_add_uint(doc, conn, 'channelWidth', wifi.conn.channelWidth);
		yyjson_mut_obj_add_uint(doc, conn, 'frequency', wifi.conn.frequency);
	}
	return true;
}

export const ffWifiModuleInfo = defineModule<FFWifiOptions>('Wifi', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Wifi')), percent: { green: 75, yellow: 50, type: 0 } }),
	destroyOptions: () => {},
	parseJsonObject: ffParseWifiJsonObject,
	printModule: ffPrintWifi,
	generateJsonResult: ffGenerateWifiJsonResult,
	generateJsonConfig: ffGenerateWifiJsonConfig,
});
