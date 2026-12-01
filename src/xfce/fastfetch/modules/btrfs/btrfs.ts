// fastfetch 2.71.0 src/modules/btrfs/btrfs.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendF, ffStrbufAppendS, ffStrbufClear, ffStrbufSetF, ffStrbufSetS } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, type FFPercentageModuleConfig, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { ffSizeAppendNum } from '../../common/impl/size';
import { yyjson_mut_arr_add_obj, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectBtrfs, type FFBtrfsResult } from '../../detection/btrfs/btrfs_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFBtrfsOptions { moduleArgs: FFModuleArgs; percent: FFPercentageModuleConfig }

function printBtrfs(ff: FF, options: FFBtrfsOptions, result: FFBtrfsResult, index: number): void {
	const name = ffModuleDisplayName(ff, ffBtrfsModuleInfo);
	const buffer = new FFstrbuf();
	if (options.moduleArgs.key.length === 0) {
		if (result.name.length > 0) ffStrbufSetF(buffer, '%s (%s)', name, result.name.chars);
		else ffStrbufSetS(buffer, name);
	} else {
		ffStrbufClear(buffer);
		ffParseFormatString(ff, buffer, options.moduleArgs.key, [
			FF_ARG.uint8(index, 'index'), FF_ARG.sb(result.name, 'name'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
		]);
	}

	let used = 0n, allocated = 0n;
	const total = result.totalSize;
	for (const a of result.allocation) {
		const times = BigInt(a.copies);
		used = BigInt.asUintN(64, used + BigInt.asUintN(64, a.used * times));
		allocated = BigInt.asUintN(64, allocated + BigInt.asUintN(64, a.total * times));
	}
	const usedPretty = new FFstrbuf();
	ffSizeAppendNum(ff, used, usedPretty);
	const allocatedPretty = new FFstrbuf();
	ffSizeAppendNum(ff, allocated, allocatedPretty);
	const totalPretty = new FFstrbuf();
	ffSizeAppendNum(ff, total, totalPretty);

	const usedPercentage = total > 0n ? Number(used) / Number(total) * 100.0 : 0;
	const allocatedPercentage = total > 0n ? Number(allocated) / Number(total) * 100.0 : 0;
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;

	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, buffer.chars, index, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
		ffStrbufClear(buffer);
		ffStrbufSetF(buffer, '%s / %s (', usedPretty.chars, totalPretty.chars);
		ffPercentAppendNum(ff, buffer, usedPercentage, options.percent, false, options.moduleArgs);
		ffStrbufAppendS(buffer, ', ');
		ffPercentAppendNum(ff, buffer, allocatedPercentage, options.percent, false, options.moduleArgs);
		ffStrbufAppendF(buffer, ' allocated)');
		ffStrbufPutTo(ff, buffer);
	} else {
		const usedPercentageNum = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, usedPercentageNum, usedPercentage, options.percent, false, options.moduleArgs);
		const usedPercentageBar = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, usedPercentageBar, usedPercentage, options.percent, options.moduleArgs);
		const allocatedPercentageNum = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, allocatedPercentageNum, allocatedPercentage, options.percent, false, options.moduleArgs);
		const allocatedPercentageBar = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, allocatedPercentageBar, allocatedPercentage, options.percent, options.moduleArgs);
		const nodeSizePretty = new FFstrbuf();
		ffSizeAppendNum(ff, result.nodeSize, nodeSizePretty);
		const sectorSizePretty = new FFstrbuf();
		ffSizeAppendNum(ff, result.sectorSize, sectorSizePretty);
		ffPrintFormat(ff, buffer.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
			FF_ARG.sb(result.name, 'name'), FF_ARG.sb(result.uuid, 'uuid'), FF_ARG.sb(result.devices, 'devices'), FF_ARG.sb(result.features, 'features'),
			FF_ARG.sb(usedPretty, 'used'), FF_ARG.sb(allocatedPretty, 'allocated'), FF_ARG.sb(totalPretty, 'total'),
			FF_ARG.sb(usedPercentageNum, 'used-percentage'), FF_ARG.sb(allocatedPercentageNum, 'allocated-percentage'),
			FF_ARG.sb(usedPercentageBar, 'used-percentage-bar'), FF_ARG.sb(allocatedPercentageBar, 'allocated-percentage-bar'),
			FF_ARG.sb(nodeSizePretty, 'node-size'), FF_ARG.sb(sectorSizePretty, 'sector-size'),
		]);
	}
}

async function ffPrintBtrfs(ff: FF, options: FFBtrfsOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffBtrfsModuleInfo);
	const results: FFBtrfsResult[] = [];
	const error = await ffDetectBtrfs(ff, results);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (results.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', 'No btrfs drive found'); return false; }
	for (let i = 0; i < results.length; i++) printBtrfs(ff, options, results[i], results.length === 1 ? 0 : (i + 1) & 0xff);
	return true;
}

function ffParseBtrfsJsonObject(ff: FF, options: FFBtrfsOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffBtrfsModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateBtrfsJsonConfig(_ff: FF, options: FFBtrfsOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}
async function ffGenerateBtrfsJsonResult(ff: FF, _options: FFBtrfsOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const results: FFBtrfsResult[] = [];
	const error = await ffDetectBtrfs(ff, results);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const btrfs of results) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', btrfs.name);
		yyjson_mut_obj_add_strbuf(doc, obj, 'uuid', btrfs.uuid);
		yyjson_mut_obj_add_strbuf(doc, obj, 'devices', btrfs.devices);
		yyjson_mut_obj_add_strbuf(doc, obj, 'features', btrfs.features);
		yyjson_mut_obj_add_uint(doc, obj, 'generation', btrfs.generation);
		yyjson_mut_obj_add_uint(doc, obj, 'nodeSize', btrfs.nodeSize);
		yyjson_mut_obj_add_uint(doc, obj, 'sectorSize', btrfs.sectorSize);
		yyjson_mut_obj_add_uint(doc, obj, 'totalSize', btrfs.totalSize);
		const globalReservation = yyjson_mut_obj_add_obj(doc, obj, 'globalReservation');
		yyjson_mut_obj_add_uint(doc, globalReservation, 'used', btrfs.globalReservationUsed);
		yyjson_mut_obj_add_uint(doc, globalReservation, 'total', btrfs.globalReservationTotal);
		const allocation = yyjson_mut_obj_add_arr(doc, obj, 'allocation');
		for (const a of btrfs.allocation) {
			const item = yyjson_mut_arr_add_obj(doc, allocation);
			yyjson_mut_obj_add_str(doc, item, 'type', a.type);
			yyjson_mut_obj_add_str(doc, item, 'profile', a.profile);
			yyjson_mut_obj_add_uint(doc, item, 'copies', a.copies);
			yyjson_mut_obj_add_uint(doc, item, 'used', a.used);
			yyjson_mut_obj_add_uint(doc, item, 'total', a.total);
		}
	}
	return true;
}

export const ffBtrfsModuleInfo = defineModule<FFBtrfsOptions>('Btrfs', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Btrfs')), percent: { green: 50, yellow: 80, type: 0 } }),
	destroyOptions: () => {},
	parseJsonObject: ffParseBtrfsJsonObject,
	printModule: ffPrintBtrfs,
	generateJsonResult: ffGenerateBtrfsJsonResult,
	generateJsonConfig: ffGenerateBtrfsJsonConfig,
});
