// fastfetch 2.71.0 src/modules/cpu/cpu.c and option.h (no __i386__ /
// __x86_64__ code-name and technology arguments in a wasm32 build)
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendF, ffStrbufAppendS, ffStrbufSetJsonVal } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffFreqAppendNum } from '../../common/frequency';
import { ffTempsAppendNum, ffTempsGenerateJsonConfig, ffTempsParseJsonObject, type FFColorRangeConfig } from '../../common/temps';
import { qsort } from '../../common/musl_qsort';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_null, yyjson_mut_obj_add_obj, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_real, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffCPUResultCreate, ffDetectCPU, FF_CPU_TEMP_UNSET, type FFCPUCore } from '../../detection/cpu/cpu_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFCPUOptions { moduleArgs: FFModuleArgs; tempSensor: FFstrbuf; temp: boolean; tempConfig: FFColorRangeConfig; showPeCoreCount: boolean }

// (int) b->freq - (int) a->freq
const sortCores = (a: FFCPUCore, b: FFCPUCore): number => ((b.freq | 0) - (a.freq | 0)) | 0;

async function ffPrintCPU(ff: FF, options: FFCPUOptions): Promise<boolean> {
	let success = false;
	const cpu = ffCPUResultCreate();
	const error = await ffDetectCPU(ff, options, cpu);
	const name = ffModuleDisplayName(ff, ffCPUModuleInfo);
	if (error) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
	else if (cpu.vendor.length === 0 && cpu.name.length === 0 && cpu.coresOnline <= 1) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No CPU detected');
	else {
		const coreTypes = new FFstrbuf();
		if (options.showPeCoreCount) {
			let typeCount = 0;
			while (typeCount < cpu.coreTypes.length && cpu.coreTypes[typeCount].count !== 0) typeCount++;
			if (typeCount > 0) {
				const head = cpu.coreTypes.slice(0, typeCount);
				qsort(head, sortCores);
				for (let i = 0; i < typeCount; i++) cpu.coreTypes[i] = head[i];
				for (let i = 0; i < typeCount; i++) ffStrbufAppendF(coreTypes, '%s%u', i === 0 ? '' : '+', cpu.coreTypes[i].count);
			}
		}
		if (options.moduleArgs.outputFormat.length === 0) {
			ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
			const str = new FFstrbuf();
			if (cpu.name.length > 0) ffStrbufAppend(str, cpu.name);
			else if (cpu.vendor.length > 0) { ffStrbufAppend(str, cpu.vendor); ffStrbufAppendS(str, ' CPU'); }
			else ffStrbufAppendS(str, 'Unknown');
			if (coreTypes.length > 0) ffStrbufAppendF(str, ' (%s)', coreTypes.chars);
			else if (cpu.coresOnline > 1) ffStrbufAppendF(str, ' (%u)', cpu.coresOnline);
			let freq = cpu.frequencyMax;
			if (freq === 0) freq = cpu.frequencyBase;
			if (freq > 0) {
				ffStrbufAppendS(str, ' @ ');
				ffFreqAppendNum(ff, freq, str);
			}
			if (cpu.temperature !== FF_CPU_TEMP_UNSET) {
				ffStrbufAppendS(str, ' - ');
				ffTempsAppendNum(ff, cpu.temperature, str, options.tempConfig, options.moduleArgs);
			}
			ffStrbufPutTo(ff, str);
		} else {
			const freqBase = new FFstrbuf();
			ffFreqAppendNum(ff, cpu.frequencyBase, freqBase);
			const freqMax = new FFstrbuf();
			ffFreqAppendNum(ff, cpu.frequencyMax, freqMax);
			const tempStr = new FFstrbuf();
			ffTempsAppendNum(ff, cpu.temperature, tempStr, options.tempConfig, options.moduleArgs);
			ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
				FF_ARG.sb(cpu.name, 'name'), FF_ARG.sb(cpu.vendor, 'vendor'), FF_ARG.uint16(cpu.coresPhysical, 'cores-physical'),
				FF_ARG.uint16(cpu.coresLogical, 'cores-logical'), FF_ARG.uint16(cpu.coresOnline, 'cores-online'), FF_ARG.sb(freqBase, 'freq-base'),
				FF_ARG.sb(freqMax, 'freq-max'), FF_ARG.sb(tempStr, 'temperature'), FF_ARG.sb(coreTypes, 'core-types'),
				FF_ARG.uint16(cpu.packages, 'packages'), FF_ARG.str(cpu.march, 'march'), FF_ARG.uint16(cpu.numaNodes, 'numa-nodes'),
			]);
		}
		success = true;
	}
	return success;
}

function ffParseCPUJsonObject(ff: FF, options: FFCPUOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		const temp = { value: options.temp };
		const matched = ffTempsParseJsonObject(ff, key, val, temp, options.tempConfig);
		options.temp = temp.value;
		if (matched) continue;
		if (unsafe_yyjson_equals_str(key, 'tempSensor')) { ffStrbufSetJsonVal(options.tempSensor, val); continue; }
		if (unsafe_yyjson_equals_str(key, 'freqNdigits')) {
			ffPrintError(ff, ffModuleDisplayName(ff, ffCPUModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'modules.CPU.freqNdigits has been moved to display.freq.ndigits');
			continue;
		}
		if (unsafe_yyjson_equals_str(key, 'showPeCoreCount')) { options.showPeCoreCount = yyjson_get_bool(val); continue; }
		ffPrintError(ff, ffModuleDisplayName(ff, ffCPUModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateCPUJsonConfig(_ff: FF, options: FFCPUOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	ffTempsGenerateJsonConfig(doc, module, options.temp, options.tempConfig);
	yyjson_mut_obj_add_bool(doc, module, 'showPeCoreCount', options.showPeCoreCount);
	yyjson_mut_obj_add_strbuf(doc, module, 'tempSensor', options.tempSensor);
}

async function ffGenerateCPUJsonResult(ff: FF, options: FFCPUOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	let success = false;
	const cpu = ffCPUResultCreate();
	const error = await ffDetectCPU(ff, options, cpu);
	if (error) yyjson_mut_obj_add_str(doc, module, 'error', error);
	else if (cpu.vendor.length === 0 && cpu.name.length === 0 && cpu.coresOnline <= 1) yyjson_mut_obj_add_str(doc, module, 'error', 'No CPU detected');
	else {
		const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
		yyjson_mut_obj_add_strbuf(doc, obj, 'cpu', cpu.name);
		yyjson_mut_obj_add_strbuf(doc, obj, 'vendor', cpu.vendor);
		if (cpu.packages === 0) yyjson_mut_obj_add_null(doc, obj, 'packages');
		else yyjson_mut_obj_add_uint(doc, obj, 'packages', cpu.packages);
		const cores = yyjson_mut_obj_add_obj(doc, obj, 'cores');
		yyjson_mut_obj_add_uint(doc, cores, 'physical', cpu.coresPhysical);
		yyjson_mut_obj_add_uint(doc, cores, 'logical', cpu.coresLogical);
		yyjson_mut_obj_add_uint(doc, cores, 'online', cpu.coresOnline);
		const frequency = yyjson_mut_obj_add_obj(doc, obj, 'frequency');
		yyjson_mut_obj_add_uint(doc, frequency, 'base', cpu.frequencyBase);
		yyjson_mut_obj_add_uint(doc, frequency, 'max', cpu.frequencyMax);
		const coreTypes = yyjson_mut_obj_add_arr(doc, obj, 'coreTypes');
		for (let i = 0; i < cpu.coreTypes.length && cpu.coreTypes[i].count > 0; i++) {
			const core = yyjson_mut_arr_add_obj(doc, coreTypes);
			yyjson_mut_obj_add_uint(doc, core, 'count', cpu.coreTypes[i].count);
			yyjson_mut_obj_add_uint(doc, core, 'freq', cpu.coreTypes[i].freq);
		}
		if (cpu.temperature !== FF_CPU_TEMP_UNSET) yyjson_mut_obj_add_real(doc, obj, 'temperature', cpu.temperature);
		else yyjson_mut_obj_add_null(doc, obj, 'temperature');
		if (cpu.march) yyjson_mut_obj_add_str(doc, obj, 'march', cpu.march);
		else yyjson_mut_obj_add_null(doc, obj, 'march');
		if (cpu.numaNodes > 0) yyjson_mut_obj_add_uint(doc, obj, 'numaNodes', cpu.numaNodes);
		else yyjson_mut_obj_add_null(doc, obj, 'numaNodes');
		success = true;
	}
	return success;
}

export const ffCPUModuleInfo = defineModule<FFCPUOptions>('CPU', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('CPU')), tempSensor: new FFstrbuf(), temp: false, tempConfig: { green: 60, yellow: 80 }, showPeCoreCount: true }),
	destroyOptions: () => {},
	parseJsonObject: ffParseCPUJsonObject,
	printModule: ffPrintCPU,
	generateJsonResult: ffGenerateCPUJsonResult,
	generateJsonConfig: ffGenerateCPUJsonConfig,
});
