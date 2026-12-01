// fastfetch 2.71.0 src/modules/opencl/opencl.c and option.h
import type { FF } from '../../common/ff';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import {
	yyjson_mut_arr_add_obj, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_int, yyjson_mut_obj_add_null, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str,
	yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal,
} from '../../3rdparty/yyjson';
import { ffDetectOpenCL } from '../../detection/opencl/opencl';
import { FF_GPU_CORE_COUNT_UNSET, FF_GPU_VMEM_SIZE_UNSET } from '../../detection/gpu/gpu';
import { FFGPUType } from '../gpu/option';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFOpenCLOptions { moduleArgs: FFModuleArgs }

async function ffPrintOpenCL(ff: FF, options: FFOpenCLOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffOpenCLModuleInfo);
	const result = ffDetectOpenCL(ff);
	if (result.error !== null) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', result.error);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufPutTo(ff, result.version);
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(result.version, 'version'), FF_ARG.sb(result.name, 'name'), FF_ARG.sb(result.vendor, 'vendor'),
		]);
	}
	return true;
}

function ffParseOpenCLJsonObject(ff: FF, options: FFOpenCLOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffOpenCLModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateOpenCLJsonConfig(_ff: FF, options: FFOpenCLOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}

async function ffGenerateOpenCLJsonResult(ff: FF, _options: FFOpenCLOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = ffDetectOpenCL(ff);
	if (result.error !== null) {
		yyjson_mut_obj_add_str(doc, module, 'error', result.error);
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', result.version);
	yyjson_mut_obj_add_strbuf(doc, obj, 'name', result.name);
	yyjson_mut_obj_add_strbuf(doc, obj, 'vendor', result.vendor);
	const gpus = yyjson_mut_obj_add_arr(doc, obj, 'gpus');
	for (const gpu of result.gpus) {
		const gpuObj = yyjson_mut_arr_add_obj(doc, gpus);
		yyjson_mut_obj_add_str(doc, gpuObj, 'type', gpu.type === FFGPUType.UNKNOWN ? 'Unknown' : gpu.type === FFGPUType.INTEGRATED ? 'Integrated' : 'Discrete');
		yyjson_mut_obj_add_strbuf(doc, gpuObj, 'vendor', gpu.vendor);
		yyjson_mut_obj_add_strbuf(doc, gpuObj, 'name', gpu.name);
		yyjson_mut_obj_add_strbuf(doc, gpuObj, 'driver', gpu.driver);
		yyjson_mut_obj_add_strbuf(doc, gpuObj, 'platformApi', gpu.platformApi);
		if (gpu.coreCount !== FF_GPU_CORE_COUNT_UNSET) yyjson_mut_obj_add_int(doc, gpuObj, 'coreCount', gpu.coreCount);
		else yyjson_mut_obj_add_null(doc, gpuObj, 'coreCount');
		yyjson_mut_obj_add_uint(doc, gpuObj, 'frequency', gpu.frequency);
		const memoryObj = yyjson_mut_obj_add_obj(doc, gpuObj, 'memory');
		const dedicatedMemory = yyjson_mut_obj_add_obj(doc, memoryObj, 'dedicated');
		if (gpu.dedicated.total !== FF_GPU_VMEM_SIZE_UNSET) yyjson_mut_obj_add_uint(doc, dedicatedMemory, 'total', gpu.dedicated.total);
		else yyjson_mut_obj_add_null(doc, dedicatedMemory, 'total');
		if (gpu.dedicated.used !== FF_GPU_VMEM_SIZE_UNSET) yyjson_mut_obj_add_uint(doc, dedicatedMemory, 'used', gpu.dedicated.used);
		else yyjson_mut_obj_add_null(doc, dedicatedMemory, 'used');
		const sharedMemory = yyjson_mut_obj_add_obj(doc, memoryObj, 'shared');
		if (gpu.shared.total !== FF_GPU_VMEM_SIZE_UNSET) yyjson_mut_obj_add_uint(doc, sharedMemory, 'total', gpu.shared.total);
		else yyjson_mut_obj_add_null(doc, sharedMemory, 'total');
		if (gpu.shared.used !== FF_GPU_VMEM_SIZE_UNSET) yyjson_mut_obj_add_uint(doc, sharedMemory, 'used', gpu.shared.used);
		else yyjson_mut_obj_add_null(doc, sharedMemory, 'used');
		yyjson_mut_obj_add_uint(doc, gpuObj, 'deviceId', gpu.deviceId);
	}
	return true;
}

export const ffOpenCLModuleInfo = defineModule<FFOpenCLOptions>('OpenCL', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('OpenCL')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseOpenCLJsonObject,
	printModule: ffPrintOpenCL,
	generateJsonResult: ffGenerateOpenCLJsonResult,
	generateJsonConfig: ffGenerateOpenCLJsonConfig,
});
