// fastfetch 2.71.0 src/modules/bluetooth/bluetooth.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendS, ffStrbufSetStatic } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseEnum, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, DBL_MAX, type FFPercentageModuleConfig, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_get_str, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_null, yyjson_mut_obj_add_real, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_mut_arr_add_obj, yyjson_mut_arr_add_str, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectBluetooth, type FFBluetoothResult } from '../../detection/bluetooth/bluetooth_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export const FF_BLUETOOTH_DEVICE_TYPE_NONE = 0;
export const FF_BLUETOOTH_DEVICE_TYPE_CLASSIC_BIT = 1 << 0;
export const FF_BLUETOOTH_DEVICE_TYPE_LE_BIT = 1 << 1;
export const FF_BLUETOOTH_DEVICE_TYPE_BOTH = FF_BLUETOOTH_DEVICE_TYPE_CLASSIC_BIT | FF_BLUETOOTH_DEVICE_TYPE_LE_BIT;

export interface FFBluetoothOptions { moduleArgs: FFModuleArgs; showDisconnected: boolean; showType: number; percent: FFPercentageModuleConfig }

function printDevice(ff: FF, options: FFBluetoothOptions, device: FFBluetoothResult, index: number): void {
	const name = ffModuleDisplayName(ff, ffBluetoothModuleInfo);
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		const buffer = new FFstrbuf();
		const showBatteryLevel = device.battery > 0 && device.battery <= 100;
		if (showBatteryLevel && (percentType & FF_PERCENTAGE_TYPE_BAR_BIT)) { ffPercentAppendBar(ff, buffer, device.battery, options.percent, options.moduleArgs); ffStrbufAppendC(buffer, ' '); }
		if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) ffStrbufAppend(buffer, device.name);
		if (showBatteryLevel && (percentType & FF_PERCENTAGE_TYPE_NUM_BIT)) { if (buffer.length) ffStrbufAppendC(buffer, ' '); ffPercentAppendNum(ff, buffer, device.battery, options.percent, buffer.length > 0, options.moduleArgs); }
		if (!device.connected) ffStrbufAppendS(buffer, ' [disconnected]');
		ffStrbufPutTo(ff, buffer);
	} else {
		const batteryNum = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, batteryNum, device.battery, options.percent, false, options.moduleArgs);
		const batteryBar = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, batteryBar, device.battery, options.percent, options.moduleArgs);
		const signalNum = new FFstrbuf(), signalBar = new FFstrbuf();
		if (device.signalQuality !== -DBL_MAX) {
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, signalNum, device.signalQuality, options.percent, false, options.moduleArgs);
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, signalBar, device.signalQuality, options.percent, options.moduleArgs);
		}
		const deviceTypes: FFstrbuf[] = [];
		if (device.deviceType & FF_BLUETOOTH_DEVICE_TYPE_CLASSIC_BIT) deviceTypes.push(new FFstrbuf('Classic'));
		if (device.deviceType & FF_BLUETOOTH_DEVICE_TYPE_LE_BIT) deviceTypes.push(new FFstrbuf('Low Energy'));
		ffPrintFormat(ff, name, index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(device.name, 'name'), FF_ARG.sb(device.address, 'address'), FF_ARG.sb(device.type, 'type'), FF_ARG.list(deviceTypes, 'device-type'),
			FF_ARG.sb(batteryNum, 'battery-percentage'), FF_ARG.sb(batteryBar, 'battery-percentage-bar'), FF_ARG.sb(signalNum, 'signal-quality'), FF_ARG.sb(signalBar, 'signal-quality-bar'),
			FF_ARG.bool(device.connected, 'connected'),
		]);
	}
}

async function ffPrintBluetooth(ff: FF, options: FFBluetoothOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffBluetoothModuleInfo);
	const devices: FFBluetoothResult[] = [];
	const error = await ffDetectBluetooth(ff, options, devices);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (devices.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No bluetooth devices found'); return false; }
	let i = 1;
	for (const device of devices) { printDevice(ff, options, device, devices.length === 1 ? 0 : i); ++i; }
	return true;
}

function ffParseBluetoothJsonObject(ff: FF, options: FFBluetoothOptions, module: YyjsonVal): void {
	const name = ffModuleDisplayName(ff, ffBluetoothModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'showDisconnected')) { options.showDisconnected = yyjson_get_bool(val); continue; }
		if (unsafe_yyjson_equals_str(key, 'showType')) {
			const [error, value] = ffJsonConfigParseEnum(val, [['classic', FF_BLUETOOTH_DEVICE_TYPE_CLASSIC_BIT], ['le', FF_BLUETOOTH_DEVICE_TYPE_LE_BIT], ['both', FF_BLUETOOTH_DEVICE_TYPE_BOTH]]);
			if (error) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid %s value: %s', yyjson_get_str(key), error);
			else options.showType = value;
			continue;
		}
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateBluetoothJsonConfig(_ff: FF, options: FFBluetoothOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_bool(doc, module, 'showDisconnected', options.showDisconnected);
	if (options.showType === FF_BLUETOOTH_DEVICE_TYPE_CLASSIC_BIT) yyjson_mut_obj_add_str(doc, module, 'showType', 'classic');
	else if (options.showType === FF_BLUETOOTH_DEVICE_TYPE_LE_BIT) yyjson_mut_obj_add_str(doc, module, 'showType', 'le');
	else if (options.showType === FF_BLUETOOTH_DEVICE_TYPE_BOTH) yyjson_mut_obj_add_str(doc, module, 'showType', 'both');
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}
async function ffGenerateBluetoothJsonResult(ff: FF, options: FFBluetoothOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const results: FFBluetoothResult[] = [];
	const error = await ffDetectBluetooth(ff, options, results);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const item of results) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'address', item.address);
		yyjson_mut_obj_add_uint(doc, obj, 'battery', item.battery);
		yyjson_mut_obj_add_bool(doc, obj, 'connected', item.connected);
		const deviceTypes = yyjson_mut_obj_add_arr(doc, obj, 'deviceType');
		if (item.deviceType & FF_BLUETOOTH_DEVICE_TYPE_CLASSIC_BIT) yyjson_mut_arr_add_str(doc, deviceTypes, 'Classic');
		if (item.deviceType & FF_BLUETOOTH_DEVICE_TYPE_LE_BIT) yyjson_mut_arr_add_str(doc, deviceTypes, 'Low Energy');
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', item.name);
		if (item.signalQuality !== -DBL_MAX) yyjson_mut_obj_add_real(doc, obj, 'signalQuality', item.signalQuality);
		else yyjson_mut_obj_add_null(doc, obj, 'signalQuality');
		yyjson_mut_obj_add_strbuf(doc, obj, 'type', item.type);
	}
	return true;
}

export const ffBluetoothModuleInfo = defineModule<FFBluetoothOptions>('Bluetooth', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Bluetooth')), showDisconnected: false, showType: FF_BLUETOOTH_DEVICE_TYPE_BOTH, percent: { green: 50, yellow: 20, type: 0 } }),
	destroyOptions: () => {},
	parseJsonObject: ffParseBluetoothJsonObject,
	printModule: ffPrintBluetooth,
	generateJsonResult: ffGenerateBluetoothJsonResult,
	generateJsonConfig: ffGenerateBluetoothJsonConfig,
});
