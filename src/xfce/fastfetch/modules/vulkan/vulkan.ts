// fastfetch 2.71.0 src/modules/vulkan/vulkan.c and option.h
import type { FF } from '../../common/ff';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import {
	yyjson_mut_arr_add_obj, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_null, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf,
	yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal,
} from '../../3rdparty/yyjson';
import { ffDetectVulkan } from '../../detection/vulkan/vulkan';
import { FF_GPU_VMEM_SIZE_UNSET } from '../../detection/gpu/gpu';
import { FFGPUType } from '../gpu/option';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFVulkanOptions { moduleArgs: FFModuleArgs }

async function ffPrintVulkan(ff: FF, options: FFVulkanOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffVulkanModuleInfo);
	const vulkan = ffDetectVulkan(ff);
	if (vulkan.error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', vulkan.error);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		if (vulkan.apiVersion.length === 0 && vulkan.driver.length === 0) {
			ffStrbufWriteTo(ff, vulkan.instanceVersion);
			ff.out(' [Software only]\n');
		} else {
			if (vulkan.apiVersion.length > 0) {
				ffStrbufWriteTo(ff, vulkan.apiVersion);
				if (vulkan.driver.length > 0) ff.out(' - ');
			}
			if (vulkan.driver.length > 0) ffStrbufWriteTo(ff, vulkan.driver);
			ff.putchar('\n');
		}
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(vulkan.driver, 'driver'), FF_ARG.sb(vulkan.apiVersion, 'api-version'),
			FF_ARG.sb(vulkan.conformanceVersion, 'conformance-version'), FF_ARG.sb(vulkan.instanceVersion, 'instance-version'),
		]);
	}
	return true;
}

function ffParseVulkanJsonObject(ff: FF, options: FFVulkanOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffVulkanModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateVulkanJsonConfig(_ff: FF, options: FFVulkanOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}

async function ffGenerateVulkanJsonResult(ff: FF, _options: FFVulkanOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = ffDetectVulkan(ff);
	if (result.error) {
		yyjson_mut_obj_add_str(doc, module, 'error', result.error);
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'apiVersion', result.apiVersion);
	yyjson_mut_obj_add_strbuf(doc, obj, 'conformanceVersion', result.conformanceVersion);
	yyjson_mut_obj_add_strbuf(doc, obj, 'instanceVersion', result.instanceVersion);
	yyjson_mut_obj_add_strbuf(doc, obj, 'driver', result.driver);
	const gpus = yyjson_mut_obj_add_arr(doc, obj, 'gpus');
	for (const vulkanGpu of result.gpus) {
		const gpuObj = yyjson_mut_arr_add_obj(doc, gpus);
		yyjson_mut_obj_add_str(doc, gpuObj, 'type', vulkanGpu.type === FFGPUType.UNKNOWN ? 'Unknown' : vulkanGpu.type === FFGPUType.INTEGRATED ? 'Integrated' : 'Discrete');
		yyjson_mut_obj_add_strbuf(doc, gpuObj, 'vendor', vulkanGpu.vendor);
		yyjson_mut_obj_add_strbuf(doc, gpuObj, 'name', vulkanGpu.name);
		yyjson_mut_obj_add_strbuf(doc, gpuObj, 'driver', vulkanGpu.driver);
		yyjson_mut_obj_add_strbuf(doc, gpuObj, 'platformApi', vulkanGpu.platformApi);
		yyjson_mut_obj_add_uint(doc, gpuObj, 'deviceId', vulkanGpu.deviceId);
		const memoryObj = yyjson_mut_obj_add_obj(doc, gpuObj, 'memory');
		const dedicatedMemory = yyjson_mut_obj_add_obj(doc, memoryObj, 'dedicated');
		if (vulkanGpu.dedicated.total !== FF_GPU_VMEM_SIZE_UNSET) yyjson_mut_obj_add_uint(doc, dedicatedMemory, 'total', vulkanGpu.dedicated.total);
		else yyjson_mut_obj_add_null(doc, dedicatedMemory, 'total');
		if (vulkanGpu.dedicated.used !== FF_GPU_VMEM_SIZE_UNSET) yyjson_mut_obj_add_uint(doc, dedicatedMemory, 'used', vulkanGpu.dedicated.used);
		else yyjson_mut_obj_add_null(doc, dedicatedMemory, 'used');
		const sharedMemory = yyjson_mut_obj_add_obj(doc, memoryObj, 'shared');
		if (vulkanGpu.shared.total !== FF_GPU_VMEM_SIZE_UNSET) yyjson_mut_obj_add_uint(doc, sharedMemory, 'total', vulkanGpu.shared.total);
		else yyjson_mut_obj_add_null(doc, sharedMemory, 'total');
		if (vulkanGpu.shared.used !== FF_GPU_VMEM_SIZE_UNSET) yyjson_mut_obj_add_uint(doc, sharedMemory, 'used', vulkanGpu.shared.used);
		else yyjson_mut_obj_add_null(doc, sharedMemory, 'used');
	}
	return true;
}

export const ffVulkanModuleInfo = defineModule<FFVulkanOptions>('Vulkan', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Vulkan')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseVulkanJsonObject,
	printModule: ffPrintVulkan,
	generateJsonResult: ffGenerateVulkanJsonResult,
	generateJsonConfig: ffGenerateVulkanJsonConfig,
});
