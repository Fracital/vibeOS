// fastfetch 2.71.0 src/modules/bluetoothradio/bluetoothradio.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendF, ffStrbufClear } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_int, yyjson_mut_obj_add_null, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_arr_add_obj, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectBluetoothRadio, type FFBluetoothRadioResult } from '../../detection/bluetoothradio/bluetoothradio_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFBluetoothRadioOptions { moduleArgs: FFModuleArgs }

const INT_MIN = -2147483648;
const VERSIONS = ['1.0b', '1.1', '1.2', '2.0', '2.1', '3.0', '4.0', '4.1', '4.2', '5.0', '5.1', '5.2', '5.3', '5.4', '6.0', '6.1', '6.2', '6.3'];

function printDevice(ff: FF, options: FFBluetoothRadioOptions, radio: FFBluetoothRadioResult, index: number): void {
	const name = ffModuleDisplayName(ff, ffBluetoothRadioModuleInfo);
	const key = new FFstrbuf();
	if (options.moduleArgs.key.length === 0) ffStrbufAppendF(key, '%s (%s)', name, radio.name.chars);
	else {
		ffStrbufClear(key);
		ffParseFormatString(ff, key, options.moduleArgs.key, [
			FF_ARG.uint8(index, 'index'), FF_ARG.sb(radio.name, 'name'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
		]);
	}
	const abs = radio.lmpVersion < 0 ? -radio.lmpVersion : radio.lmpVersion;
	const version: string | null = abs >= 0 && abs < VERSIONS.length ? VERSIONS[abs] : null;
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
		if (version) ff.out(sprintf('Bluetooth %s%s (%s)\n', version, radio.lmpVersion < 0 ? '+' : '', radio.vendor.chars));
		else ffStrbufPutTo(ff, radio.vendor);
	} else {
		ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
			FF_ARG.sb(radio.name, 'name'), FF_ARG.sb(radio.address, 'address'), FF_ARG.int(radio.lmpVersion, 'lmp-version'), FF_ARG.int(radio.lmpSubversion, 'lmp-subversion'),
			FF_ARG.str(version, 'version'), FF_ARG.sb(radio.vendor, 'vendor'), FF_ARG.bool(radio.discoverable, 'discoverable'), FF_ARG.bool(radio.connectable, 'connectable'),
		]);
	}
}

async function ffPrintBluetoothRadio(ff: FF, options: FFBluetoothRadioOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffBluetoothRadioModuleInfo);
	const radios: FFBluetoothRadioResult[] = [];
	const error = await ffDetectBluetoothRadio(ff, radios);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	let index = 0;
	for (const radio of radios) { if (!radio.enabled) continue; index++; printDevice(ff, options, radio, index); }
	if (index === 0) {
		if (radios.length > 0) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Bluetooth radios found but none enabled');
		else ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No devices detected');
		return false;
	}
	return true;
}

function ffParseBluetoothRadioJsonObject(ff: FF, options: FFBluetoothRadioOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffBluetoothRadioModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
async function ffGenerateBluetoothRadioJsonResult(ff: FF, _options: FFBluetoothRadioOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const results: FFBluetoothRadioResult[] = [];
	const error = await ffDetectBluetoothRadio(ff, results);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const item of results) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', item.name);
		yyjson_mut_obj_add_strbuf(doc, obj, 'address', item.address);
		if (item.lmpVersion === INT_MIN) yyjson_mut_obj_add_null(doc, obj, 'lmpVersion'); else yyjson_mut_obj_add_int(doc, obj, 'lmpVersion', item.lmpVersion);
		if (item.lmpSubversion === INT_MIN) yyjson_mut_obj_add_null(doc, obj, 'lmpSubversion'); else yyjson_mut_obj_add_int(doc, obj, 'lmpSubversion', item.lmpSubversion);
		yyjson_mut_obj_add_strbuf(doc, obj, 'vendor', item.vendor);
		yyjson_mut_obj_add_bool(doc, obj, 'enabled', item.enabled);
		yyjson_mut_obj_add_bool(doc, obj, 'discoverable', item.discoverable);
		yyjson_mut_obj_add_bool(doc, obj, 'connectable', item.connectable);
	}
	return true;
}

export const ffBluetoothRadioModuleInfo = defineModule<FFBluetoothRadioOptions>('BluetoothRadio', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('BluetoothRadio')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseBluetoothRadioJsonObject,
	printModule: ffPrintBluetoothRadio,
	generateJsonResult: ffGenerateBluetoothRadioJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
