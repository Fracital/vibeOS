// fastfetch 2.71.0 src/modules/top/top.c. showTypes defaults include
// FF_TOP_TYPE_DISK: the wasm build is neither __GNU__ nor __HAIKU__.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendF, ffStrbufAppendS } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseEnum, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { ffSizeAppendNum } from '../../common/impl/size';
import {
	unsafe_yyjson_equals_str, yyjson_arr_items, yyjson_get_bool, yyjson_get_uint, yyjson_is_arr, yyjson_mut_arr, yyjson_mut_arr_add_obj, yyjson_mut_arr_add_str,
	yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_real, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint,
	yyjson_mut_obj_add_val, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal,
} from '../../3rdparty/yyjson';
import { ffDetectTopProcesses, ffPrepareTopProcesses, type FFTopProcessResult } from '../../detection/top/top';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import {
	FF_TOP_TYPE_CPU, FF_TOP_TYPE_DISK, FF_TOP_TYPE_DISK_READ, FF_TOP_TYPE_DISK_WRITE, FF_TOP_TYPE_MEMORY, FF_TOP_TYPE_START_TIME, FF_TOP_TYPE_THREADS, type FFTopOptions,
} from './option';

function printTopResult(ff: FF, options: FFTopOptions, index: number, total: number, process: FFTopProcessResult): void {
	const name = ffModuleDisplayName(ff, ffTopModuleInfo);
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;
	const keyIndex = total === 1 ? 0 : (index + 1) & 0xff;
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, keyIndex, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		const output = new FFstrbuf();
		if (process.name.length === 0) ffStrbufAppendS(output, '<unknown>');
		else ffStrbufAppend(output, process.name);
		ffStrbufAppendF(output, ' (%u)', process.pid);
		if ((options.showTypes & FF_TOP_TYPE_CPU) && (percentType & FF_PERCENTAGE_TYPE_NUM_BIT)) {
			ffStrbufAppendS(output, ' - CPU ');
			ffPercentAppendNum(ff, output, process.cpuPercent, options.percent, false, options.moduleArgs);
		}
		if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) {
			if (options.showTypes & FF_TOP_TYPE_MEMORY) {
				ffStrbufAppendS(output, ' - MEM ');
				ffSizeAppendNum(ff, process.memBytes, output);
			}
			if (options.showTypes & FF_TOP_TYPE_DISK) {
				ffStrbufAppendS(output, ' - DSK ');
				ffSizeAppendNum(ff, process.bytesRead, output);
				ffStrbufAppendS(output, '/s / ');
				ffSizeAppendNum(ff, process.bytesWritten, output);
				ffStrbufAppendS(output, '/s');
			}
			if (options.showTypes & FF_TOP_TYPE_THREADS) ffStrbufAppendF(output, ' - THR %u', process.threads);
		}
		ffStrbufPutTo(ff, output);
	} else {
		const cpuFormatted = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, cpuFormatted, process.cpuPercent, options.percent, false, options.moduleArgs);
		const memFormatted = new FFstrbuf();
		ffSizeAppendNum(ff, process.memBytes, memFormatted);
		const diskReadFormatted = new FFstrbuf();
		ffSizeAppendNum(ff, process.bytesRead, diskReadFormatted);
		ffStrbufAppendS(diskReadFormatted, '/s');
		const diskWriteFormatted = new FFstrbuf();
		ffSizeAppendNum(ff, process.bytesWritten, diskWriteFormatted);
		ffStrbufAppendS(diskWriteFormatted, '/s');
		ffPrintFormat(ff, name, keyIndex, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(process.name, 'name'), FF_ARG.uint(process.pid, 'pid'), FF_ARG.double(process.cpuPercent, 'cpu'), FF_ARG.uint64(process.memBytes, 'mem'),
			FF_ARG.uint64(process.bytesRead, 'disk-read'), FF_ARG.uint64(process.bytesWritten, 'disk-write'), FF_ARG.uint(process.threads, 'threads'),
			FF_ARG.sb(cpuFormatted, 'cpu-percentage'), FF_ARG.sb(memFormatted, 'mem-formatted'), FF_ARG.sb(diskReadFormatted, 'disk-read-formatted'),
			FF_ARG.sb(diskWriteFormatted, 'disk-write-formatted'),
		]);
	}
}

async function ffPrintTop(ff: FF, options: FFTopOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffTopModuleInfo);
	const results: FFTopProcessResult[] = [];
	const error = await ffDetectTopProcesses(ff, options, results);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (!options.compact) {
		for (let i = 0; i < results.length; i++) printTopResult(ff, options, i, results.length, results[i]);
	} else {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		for (let i = 0; i < results.length; i++) {
			if (i !== 0) ff.putchar(' ');
			ffStrbufWriteTo(ff, results[i].name);
		}
		ff.putchar('\n');
	}
	return true;
}

const SORT_PAIRS: readonly [string, number][] = [['cpu', FF_TOP_TYPE_CPU], ['memory', FF_TOP_TYPE_MEMORY], ['disk-read', FF_TOP_TYPE_DISK_READ], ['disk-write', FF_TOP_TYPE_DISK_WRITE], ['start-time', FF_TOP_TYPE_START_TIME], ['threads', FF_TOP_TYPE_THREADS]];
const SHOW_PAIRS: readonly [string, number][] = [['cpu', FF_TOP_TYPE_CPU], ['memory', FF_TOP_TYPE_MEMORY], ['disk', FF_TOP_TYPE_DISK], ['threads', FF_TOP_TYPE_THREADS]];

function ffParseTopJsonObject(ff: FF, options: FFTopOptions, module: YyjsonVal): void {
	const name = ffModuleDisplayName(ff, ffTopModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'sort')) {
			const [error, value] = ffJsonConfigParseEnum(val, SORT_PAIRS);
			if (error) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid %s value: %s', key.v, error);
			else options.sort = value & 0xff;
			continue;
		} else if (unsafe_yyjson_equals_str(key, 'showTypes')) {
			if (yyjson_is_arr(val)) {
				options.showTypes = 0;
				for (const item of yyjson_arr_items(val)) {
					const [error, value] = ffJsonConfigParseEnum(item, SHOW_PAIRS);
					if (error === null) options.showTypes |= value & 0xff;
					if (error) {
						options.showTypes = FF_TOP_TYPE_CPU | FF_TOP_TYPE_MEMORY | FF_TOP_TYPE_DISK;
						ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid %s value: %s', key.v, error);
						break;
					}
				}
			} else {
				const [error, value] = ffJsonConfigParseEnum(val, SHOW_PAIRS);
				if (error === null) options.showTypes = value & 0xff;
				if (error) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid %s value: %s', key.v, error);
			}
			continue;
		} else if (unsafe_yyjson_equals_str(key, 'processes')) options.nProcesses = Number(BigInt.asUintN(32, yyjson_get_uint(val)));
		else if (unsafe_yyjson_equals_str(key, 'waitTime')) options.waitTime = Number(BigInt.asUintN(32, yyjson_get_uint(val)));
		else if (unsafe_yyjson_equals_str(key, 'compact')) options.compact = yyjson_get_bool(val);
		else if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		else ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateTopJsonConfig(_ff: FF, options: FFTopOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_str(doc, module, 'type', 'top');
	const showTypes = yyjson_mut_arr();
	if (options.showTypes & FF_TOP_TYPE_CPU) yyjson_mut_arr_add_str(doc, showTypes, 'cpu');
	if (options.showTypes & FF_TOP_TYPE_MEMORY) yyjson_mut_arr_add_str(doc, showTypes, 'memory');
	if (options.showTypes & FF_TOP_TYPE_DISK) yyjson_mut_arr_add_str(doc, showTypes, 'disk');
	if (options.showTypes & FF_TOP_TYPE_THREADS) yyjson_mut_arr_add_str(doc, showTypes, 'threads');
	yyjson_mut_obj_add_val(doc, module, 'showTypes', showTypes);
	if (options.sort === FF_TOP_TYPE_CPU) yyjson_mut_obj_add_str(doc, module, 'sort', 'cpu');
	else if (options.sort === FF_TOP_TYPE_MEMORY) yyjson_mut_obj_add_str(doc, module, 'sort', 'memory');
	else if (options.sort === FF_TOP_TYPE_DISK_READ) yyjson_mut_obj_add_str(doc, module, 'sort', 'disk-read');
	else if (options.sort === FF_TOP_TYPE_DISK_WRITE) yyjson_mut_obj_add_str(doc, module, 'sort', 'disk-write');
	else if (options.sort === FF_TOP_TYPE_START_TIME) yyjson_mut_obj_add_str(doc, module, 'sort', 'start-time');
	else if (options.sort === FF_TOP_TYPE_THREADS) yyjson_mut_obj_add_str(doc, module, 'sort', 'threads');
	yyjson_mut_obj_add_uint(doc, module, 'processes', options.nProcesses);
	yyjson_mut_obj_add_uint(doc, module, 'waitTime', options.waitTime);
	yyjson_mut_obj_add_bool(doc, module, 'compact', options.compact);
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}

async function ffGenerateTopJsonResult(ff: FF, options: FFTopOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const results: FFTopProcessResult[] = [];
	const error = await ffDetectTopProcesses(ff, options, results);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const array = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const process of results) {
		const item = yyjson_mut_arr_add_obj(doc, array);
		yyjson_mut_obj_add_strbuf(doc, item, 'name', process.name);
		yyjson_mut_obj_add_uint(doc, item, 'pid', process.pid);
		if (options.showTypes & FF_TOP_TYPE_CPU) yyjson_mut_obj_add_real(doc, item, 'cpuPercent', process.cpuPercent);
		if (options.showTypes & FF_TOP_TYPE_MEMORY) yyjson_mut_obj_add_uint(doc, item, 'mem', process.memBytes);
		if (options.showTypes & FF_TOP_TYPE_DISK) {
			yyjson_mut_obj_add_uint(doc, item, 'bytesRead', process.bytesRead);
			yyjson_mut_obj_add_uint(doc, item, 'bytesWritten', process.bytesWritten);
		}
		if (options.showTypes & FF_TOP_TYPE_THREADS) yyjson_mut_obj_add_uint(doc, item, 'threads', process.threads);
		yyjson_mut_obj_add_uint(doc, item, 'startTime', process.startTime);
	}
	return true;
}

export const ffTopModuleInfo = defineModule<FFTopOptions>('Top', {
	initOptions: () => ({
		moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Top')), sort: FF_TOP_TYPE_CPU, showTypes: FF_TOP_TYPE_CPU | FF_TOP_TYPE_MEMORY | FF_TOP_TYPE_DISK,
		nProcesses: 5, waitTime: 250, compact: false, percent: { green: 50, yellow: 80, type: 0 },
	}),
	destroyOptions: () => {},
	parseJsonObject: ffParseTopJsonObject,
	printModule: ffPrintTop,
	generateJsonResult: ffGenerateTopJsonResult,
	generateJsonConfig: ffGenerateTopJsonConfig,
	prepare: { parse: true, run: (ff, options) => ffPrepareTopProcesses(ff, options.showTypes) },
});
