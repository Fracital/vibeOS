// fastfetch 2.71.0 src/modules/camera/camera.c and option.h
import type { FF } from '../../common/ff';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_mut_arr_add_obj, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectCamera, type FFCameraResult } from '../../detection/camera/camera_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFCameraOptions { moduleArgs: FFModuleArgs }

function printDevice(ff: FF, options: FFCameraOptions, device: FFCameraResult, index: number): void {
	const name = ffModuleDisplayName(ff, ffCameraModuleInfo);
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufWriteTo(ff, device.name);
		if (device.colorspace.length > 0) {
			ff.out(' - ');
			ffStrbufWriteTo(ff, device.colorspace);
		}
		if (device.width > 0 && device.height > 0) ff.out(sprintf(' (%ux%u px)\n', device.width, device.height));
		else ff.putchar('\n');
	} else {
		ffPrintFormat(ff, name, index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(device.name, 'name'), FF_ARG.sb(device.vendor, 'vendor'), FF_ARG.sb(device.colorspace, 'colorspace'), FF_ARG.sb(device.id, 'id'),
			FF_ARG.uint(device.width, 'width'), FF_ARG.uint(device.height, 'height'),
		]);
	}
}

async function ffPrintCamera(ff: FF, options: FFCameraOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffCameraModuleInfo);
	const result: FFCameraResult[] = [];
	const error = await ffDetectCamera(ff, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (result.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No camera found'); return false; }
	for (let i = 0; i < result.length; i++) printDevice(ff, options, result[i], result.length === 1 ? 0 : (i + 1) & 0xff);
	return true;
}
function ffParseCameraJsonObject(ff: FF, options: FFCameraOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffCameraModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateCameraJsonConfig(_ff: FF, options: FFCameraOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}
async function ffGenerateCameraJsonResult(ff: FF, _options: FFCameraOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFCameraResult[] = [];
	const error = await ffDetectCamera(ff, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const dev of result) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', dev.name);
		yyjson_mut_obj_add_strbuf(doc, obj, 'vendor', dev.vendor);
		yyjson_mut_obj_add_strbuf(doc, obj, 'colorSpace', dev.colorspace);
		yyjson_mut_obj_add_strbuf(doc, obj, 'id', dev.id);
		yyjson_mut_obj_add_uint(doc, obj, 'width', dev.width);
		yyjson_mut_obj_add_uint(doc, obj, 'height', dev.height);
	}
	return true;
}

export const ffCameraModuleInfo = defineModule<FFCameraOptions>('Camera', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Camera')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseCameraJsonObject,
	printModule: ffPrintCamera,
	generateJsonResult: ffGenerateCameraJsonResult,
	generateJsonConfig: ffGenerateCameraJsonConfig,
});
