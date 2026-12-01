// fastfetch 2.71.0 src/modules/gpu/gpu.c. ffInitGPUOptions picks
// FF_GPU_DETECTION_METHOD_AUTO: wasm32 is neither __x86_64__ nor __i386__.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS, ffStrbufStartsWithIgnCase } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseEnum, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { ffSizeAppendNum } from '../../common/impl/size';
import { sprintf } from '../../common/libc';
import {
	unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_is_null, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_int,
	yyjson_mut_obj_add_null, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_real, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint,
	yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal,
} from '../../3rdparty/yyjson';
import {
	ffDetectGPU, ffGPUPcieSpeed, type FFGPUResult, FF_GPU_CORE_COUNT_UNSET, FF_GPU_CORE_USAGE_UNSET, FF_GPU_FREQUENCY_UNSET, FF_GPU_INDEX_UNSET,
	FF_GPU_PCIE_SPEED_UNSET, FF_GPU_TEMP_UNSET, FF_GPU_VMEM_SIZE_UNSET,
} from '../../detection/gpu/gpu';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { FFGPUDetectionMethod, FFGPUType, type FFGPUOptions } from './option';
import { ffFreqAppendNum, ffTempsAppendNum, ffTempsGenerateJsonConfig, ffTempsParseJsonObject } from './temps';

// hideType is a filter, and FF_GPU_TYPE_NONE means "hide nothing": the text
// and the JSON path must agree on which GPUs exist
function gpuIsHidden(options: FFGPUOptions, gpu: FFGPUResult): boolean {
	return options.hideType !== FFGPUType.NONE && gpu.type === options.hideType;
}
function selectGPUs(options: FFGPUOptions, gpus: FFGPUResult[], selectedGPUs: FFGPUResult[]): void {
	for (const gpu of gpus) if (!gpuIsHidden(options, gpu)) selectedGPUs.push(gpu);
}

// (double) used / (double) total * 100.0 on uint64_t values
const percentOf = (used: bigint, total: bigint): number => Number(used) / Number(total) * 100.0;

function printGPUResult(ff: FF, options: FFGPUOptions, index: number, gpu: FFGPUResult): void {
	let type: string;
	switch (gpu.type) {
		case FFGPUType.INTEGRATED: type = 'Integrated'; break;
		case FFGPUType.DISCRETE: type = 'Discrete'; break;
		default: type = 'Unknown'; break;
	}
	const name = ffModuleDisplayName(ff, ffGPUModuleInfo);
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;

	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		const output = new FFstrbuf();
		if (gpu.vendor.length > 0 && !ffStrbufStartsWithIgnCase(gpu.name, gpu.vendor)) {
			ffStrbufAppend(output, gpu.vendor);
			ffStrbufAppendC(output, ' ');
		}
		ffStrbufAppend(output, gpu.name);
		if (gpu.coreCount !== FF_GPU_CORE_COUNT_UNSET) ffStrbufAppendF(output, ' (%d)', gpu.coreCount);
		if (gpu.frequency > 0) {
			ffStrbufAppendS(output, ' @ ');
			ffFreqAppendNum(ff, gpu.frequency, output);
		}
		if (gpu.temperature !== FF_GPU_TEMP_UNSET) {
			ffStrbufAppendS(output, ' - ');
			ffTempsAppendNum(ff, gpu.temperature, output, options.tempConfig, options.moduleArgs);
		}
		if (gpu.dedicated.total !== FF_GPU_VMEM_SIZE_UNSET && gpu.dedicated.total !== 0n) {
			ffStrbufAppendS(output, ' (');
			if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) {
				if (gpu.dedicated.used !== FF_GPU_VMEM_SIZE_UNSET) {
					ffSizeAppendNum(ff, gpu.dedicated.used, output);
					ffStrbufAppendS(output, ' / ');
				}
				ffSizeAppendNum(ff, gpu.dedicated.total, output);
			}
			if (gpu.dedicated.used !== FF_GPU_VMEM_SIZE_UNSET) {
				const percent = percentOf(gpu.dedicated.used, gpu.dedicated.total);
				if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) {
					ffStrbufAppendS(output, ', ');
					ffPercentAppendNum(ff, output, percent, options.percent, false, options.moduleArgs);
				}
				if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) {
					ffStrbufAppendS(output, ' ');
					ffPercentAppendBar(ff, output, percent, options.percent, options.moduleArgs);
				}
			}
			ffStrbufAppendC(output, ')');
		}
		if (gpu.type !== FFGPUType.UNKNOWN) ffStrbufAppendF(output, ' [%s]', type);
		ffStrbufPutTo(ff, output);
	} else {
		const tempStr = new FFstrbuf();
		ffTempsAppendNum(ff, gpu.temperature, tempStr, options.tempConfig, options.moduleArgs);
		const dTotal = new FFstrbuf(), dUsed = new FFstrbuf(), dPercentNum = new FFstrbuf(), dPercentBar = new FFstrbuf();
		if (gpu.dedicated.total !== FF_GPU_VMEM_SIZE_UNSET) ffSizeAppendNum(ff, gpu.dedicated.total, dTotal);
		if (gpu.dedicated.used !== FF_GPU_VMEM_SIZE_UNSET) ffSizeAppendNum(ff, gpu.dedicated.used, dUsed);
		if (gpu.dedicated.total !== FF_GPU_VMEM_SIZE_UNSET && gpu.dedicated.used !== FF_GPU_VMEM_SIZE_UNSET) {
			const percent = percentOf(gpu.dedicated.used, gpu.dedicated.total);
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, dPercentNum, percent, options.percent, false, options.moduleArgs);
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, dPercentBar, percent, options.percent, options.moduleArgs);
		}
		const sTotal = new FFstrbuf(), sUsed = new FFstrbuf(), sPercentNum = new FFstrbuf(), sPercentBar = new FFstrbuf();
		if (gpu.shared.total !== FF_GPU_VMEM_SIZE_UNSET) ffSizeAppendNum(ff, gpu.shared.total, sTotal);
		if (gpu.shared.used !== FF_GPU_VMEM_SIZE_UNSET) ffSizeAppendNum(ff, gpu.shared.used, sUsed);
		if (gpu.shared.total !== FF_GPU_VMEM_SIZE_UNSET && gpu.shared.used !== FF_GPU_VMEM_SIZE_UNSET) {
			const percent = percentOf(gpu.shared.used, gpu.shared.total);
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, sPercentNum, percent, options.percent, false, options.moduleArgs);
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, sPercentBar, percent, options.percent, options.moduleArgs);
		}
		const frequency = new FFstrbuf();
		ffFreqAppendNum(ff, gpu.frequency, frequency);
		const coreUsageNum = new FFstrbuf(), coreUsageBar = new FFstrbuf();
		if (gpu.coreUsage !== FF_GPU_CORE_USAGE_UNSET) {
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, coreUsageNum, gpu.coreUsage, options.percent, false, options.moduleArgs);
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, coreUsageBar, gpu.coreUsage, options.percent, options.moduleArgs);
		}
		let maxSpeed = '', currSpeed = '';
		if (ffGPUPcieSpeed(gpu) !== FF_GPU_PCIE_SPEED_UNSET) {
			maxSpeed = sprintf('%d x%d', gpu.psMax.gen, gpu.psMax.lanes);
			currSpeed = sprintf('%d x%d', gpu.psCurr.gen, gpu.psCurr.lanes);
		}
		ffPrintFormat(ff, name, index, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(gpu.vendor, 'vendor'), FF_ARG.sb(gpu.name, 'name'), FF_ARG.sb(gpu.driver, 'driver'), FF_ARG.sb(tempStr, 'temperature'),
			FF_ARG.int(gpu.coreCount, 'core-count'), FF_ARG.str(type, 'type'), FF_ARG.sb(dTotal, 'dedicated-total'), FF_ARG.sb(dUsed, 'dedicated-used'),
			FF_ARG.sb(sTotal, 'shared-total'), FF_ARG.sb(sUsed, 'shared-used'), FF_ARG.sb(gpu.platformApi, 'platform-api'), FF_ARG.sb(frequency, 'frequency'),
			FF_ARG.uint8(index, 'index'), FF_ARG.sb(dPercentNum, 'dedicated-percentage-num'), FF_ARG.sb(dPercentBar, 'dedicated-percentage-bar'),
			FF_ARG.sb(sPercentNum, 'shared-percentage-num'), FF_ARG.sb(sPercentBar, 'shared-percentage-bar'), FF_ARG.sb(coreUsageNum, 'core-usage-num'),
			FF_ARG.sb(coreUsageBar, 'core-usage-bar'), FF_ARG.sb(gpu.memoryType, 'memory-type'), FF_ARG.str(maxSpeed, 'pcie-max-speed'), FF_ARG.str(currSpeed, 'pcie-curr-speed'),
		]);
	}
}

async function ffPrintGPU(ff: FF, options: FFGPUOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffGPUModuleInfo);
	const gpus: FFGPUResult[] = [];
	const error = await ffDetectGPU(ff, options, gpus);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	const selectedGPUs: FFGPUResult[] = [];
	selectGPUs(options, gpus, selectedGPUs);
	let i = 0;
	for (const gpu of selectedGPUs) {
		printGPUResult(ff, options, selectedGPUs.length === 1 ? 0 : (i + 1) & 0xff, gpu);
		++i;
	}
	if (selectedGPUs.length === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, gpus.length > 0 ? 'GPUs found but all hidden by hideType option' : 'No GPUs detected');
		return false;
	}
	return true;
}

function ffParseGPUJsonObject(ff: FF, options: FFGPUOptions, module: YyjsonVal): void {
	const name = ffModuleDisplayName(ff, ffGPUModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (ffTempsParseJsonObject(ff, key, val, options)) continue;
		if (unsafe_yyjson_equals_str(key, 'driverSpecific')) { options.driverSpecific = yyjson_get_bool(val); continue; }
		if (unsafe_yyjson_equals_str(key, 'detectionMethod')) {
			const [error, value] = ffJsonConfigParseEnum(val, [
				['auto', FFGPUDetectionMethod.AUTO], ['pci', FFGPUDetectionMethod.PCI], ['vulkan', FFGPUDetectionMethod.VULKAN],
				['opencl', FFGPUDetectionMethod.OPENCL], ['egl-ext', FFGPUDetectionMethod.EGL_EXT], ['opengl', FFGPUDetectionMethod.OPENGL],
			]);
			if (error) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid %s value: %s', key.v, error);
			else options.detectionMethod = value;
			continue;
		}
		if (unsafe_yyjson_equals_str(key, 'hideType')) {
			if (yyjson_is_null(val)) options.hideType = FFGPUType.NONE;
			else {
				const [error, value] = ffJsonConfigParseEnum(val, [['none', FFGPUType.NONE], ['unknown', FFGPUType.UNKNOWN], ['integrated', FFGPUType.INTEGRATED], ['discrete', FFGPUType.DISCRETE]]);
				if (error) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid %s value: %s', key.v, error);
				else options.hideType = value;
			}
			continue;
		}
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateGPUJsonConfig(_ff: FF, options: FFGPUOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_bool(doc, module, 'driverSpecific', options.driverSpecific);
	switch (options.detectionMethod) {
		case FFGPUDetectionMethod.AUTO: yyjson_mut_obj_add_str(doc, module, 'detectionMethod', 'auto'); break;
		case FFGPUDetectionMethod.PCI: yyjson_mut_obj_add_str(doc, module, 'detectionMethod', 'pci'); break;
		case FFGPUDetectionMethod.VULKAN: yyjson_mut_obj_add_str(doc, module, 'detectionMethod', 'vulkan'); break;
		case FFGPUDetectionMethod.OPENCL: yyjson_mut_obj_add_str(doc, module, 'detectionMethod', 'opencl'); break;
		case FFGPUDetectionMethod.EGL_EXT: yyjson_mut_obj_add_str(doc, module, 'detectionMethod', 'egl-ext'); break;
		case FFGPUDetectionMethod.OPENGL: yyjson_mut_obj_add_str(doc, module, 'detectionMethod', 'opengl'); break;
	}
	ffTempsGenerateJsonConfig(doc, module, options.temp, options.tempConfig);
	switch (options.hideType) {
		case FFGPUType.NONE: yyjson_mut_obj_add_str(doc, module, 'hideType', 'none'); break;
		case FFGPUType.UNKNOWN: yyjson_mut_obj_add_str(doc, module, 'hideType', 'unknown'); break;
		case FFGPUType.INTEGRATED: yyjson_mut_obj_add_str(doc, module, 'hideType', 'integrated'); break;
		case FFGPUType.DISCRETE: yyjson_mut_obj_add_str(doc, module, 'hideType', 'discrete'); break;
	}
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}

async function ffGenerateGPUJsonResult(ff: FF, options: FFGPUOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const gpus: FFGPUResult[] = [];
	const error = await ffDetectGPU(ff, options, gpus);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const selectedGPUs: FFGPUResult[] = [];
	selectGPUs(options, gpus, selectedGPUs);
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const gpu of selectedGPUs) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		if (gpu.index !== FF_GPU_INDEX_UNSET) yyjson_mut_obj_add_uint(doc, obj, 'index', gpu.index);
		else yyjson_mut_obj_add_null(doc, obj, 'index');
		if (gpu.coreCount !== FF_GPU_CORE_COUNT_UNSET) yyjson_mut_obj_add_int(doc, obj, 'coreCount', gpu.coreCount);
		else yyjson_mut_obj_add_null(doc, obj, 'coreCount');
		if (gpu.coreUsage !== FF_GPU_CORE_USAGE_UNSET) yyjson_mut_obj_add_real(doc, obj, 'coreUsage', gpu.coreUsage);
		else yyjson_mut_obj_add_null(doc, obj, 'coreUsage');

		const memoryObj = yyjson_mut_obj_add_obj(doc, obj, 'memory');
		const dedicatedObj = yyjson_mut_obj_add_obj(doc, memoryObj, 'dedicated');
		if (gpu.dedicated.total !== FF_GPU_VMEM_SIZE_UNSET) yyjson_mut_obj_add_uint(doc, dedicatedObj, 'total', gpu.dedicated.total);
		else yyjson_mut_obj_add_null(doc, dedicatedObj, 'total');
		if (gpu.dedicated.used !== FF_GPU_VMEM_SIZE_UNSET) yyjson_mut_obj_add_uint(doc, dedicatedObj, 'used', gpu.dedicated.used);
		else yyjson_mut_obj_add_null(doc, dedicatedObj, 'used');
		const sharedObj = yyjson_mut_obj_add_obj(doc, memoryObj, 'shared');
		if (gpu.shared.total !== FF_GPU_VMEM_SIZE_UNSET) yyjson_mut_obj_add_uint(doc, sharedObj, 'total', gpu.shared.total);
		else yyjson_mut_obj_add_null(doc, sharedObj, 'total');
		if (gpu.shared.used !== FF_GPU_VMEM_SIZE_UNSET) yyjson_mut_obj_add_uint(doc, sharedObj, 'used', gpu.shared.used);
		else yyjson_mut_obj_add_null(doc, sharedObj, 'used');
		if (gpu.memoryType.length) yyjson_mut_obj_add_strbuf(doc, memoryObj, 'type', gpu.memoryType);
		else yyjson_mut_obj_add_null(doc, memoryObj, 'type');

		yyjson_mut_obj_add_strbuf(doc, obj, 'driver', gpu.driver);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', gpu.name);
		if (gpu.temperature !== FF_GPU_TEMP_UNSET) yyjson_mut_obj_add_real(doc, obj, 'temperature', gpu.temperature);
		else yyjson_mut_obj_add_null(doc, obj, 'temperature');

		let type: string | null;
		switch (gpu.type) {
			case FFGPUType.INTEGRATED: type = 'Integrated'; break;
			case FFGPUType.DISCRETE: type = 'Discrete'; break;
			default: type = null; break;
		}
		if (type) yyjson_mut_obj_add_str(doc, obj, 'type', type);
		else yyjson_mut_obj_add_null(doc, obj, 'type');

		yyjson_mut_obj_add_strbuf(doc, obj, 'vendor', gpu.vendor);
		yyjson_mut_obj_add_strbuf(doc, obj, 'platformApi', gpu.platformApi);
		if (gpu.frequency !== FF_GPU_FREQUENCY_UNSET) yyjson_mut_obj_add_uint(doc, obj, 'frequency', gpu.frequency);
		else yyjson_mut_obj_add_null(doc, obj, 'frequency');
		yyjson_mut_obj_add_uint(doc, obj, 'deviceId', gpu.deviceId);

		if (ffGPUPcieSpeed(gpu) !== FF_GPU_PCIE_SPEED_UNSET) {
			const pcieSpeed = yyjson_mut_obj_add_obj(doc, obj, 'pcieSpeed');
			const maxSpeed = yyjson_mut_obj_add_obj(doc, pcieSpeed, 'max');
			yyjson_mut_obj_add_uint(doc, maxSpeed, 'gen', gpu.psMax.gen);
			yyjson_mut_obj_add_uint(doc, maxSpeed, 'lanes', gpu.psMax.lanes);
			const currSpeed = yyjson_mut_obj_add_obj(doc, pcieSpeed, 'current');
			yyjson_mut_obj_add_uint(doc, currSpeed, 'gen', gpu.psCurr.gen);
			yyjson_mut_obj_add_uint(doc, currSpeed, 'lanes', gpu.psCurr.lanes);
		} else yyjson_mut_obj_add_null(doc, obj, 'pcieSpeed');
	}
	return true;
}

export const ffGPUModuleInfo = defineModule<FFGPUOptions>('GPU', {
	initOptions: () => ({
		moduleArgs: ffOptionInitModuleArg(ffModuleIcon('GPU')), driverSpecific: false, detectionMethod: FFGPUDetectionMethod.AUTO, temp: false,
		hideType: FFGPUType.NONE, tempConfig: { green: 60, yellow: 80 }, percent: { green: 50, yellow: 80, type: 0 },
	}),
	destroyOptions: () => {},
	parseJsonObject: ffParseGPUJsonObject,
	printModule: ffPrintGPU,
	generateJsonResult: ffGenerateGPUJsonResult,
	generateJsonConfig: ffGenerateGPUJsonConfig,
});
