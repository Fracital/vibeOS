// fastfetch 2.71.0 src/modules/kernel/kernel.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffSizeAppendNum } from '../../common/impl/size';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFKernelOptions { moduleArgs: FFModuleArgs }

async function ffPrintKernel(ff: FF, options: FFKernelOptions): Promise<boolean> {
	const info = ff.instance.state.platform.sysinfo;
	const name = ffModuleDisplayName(ff, ffKernelModuleInfo);
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ff.out(sprintf('%s %s\n', info.name.chars, info.release.chars));
	} else {
		const str = new FFstrbuf();
		ffSizeAppendNum(ff, 1n << BigInt(info.pageSizeShift), str);
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(info.name, 'sysname'), FF_ARG.sb(info.release, 'release'), FF_ARG.sb(info.version, 'version'),
			FF_ARG.sb(info.architecture, 'arch'), FF_ARG.sb(str, 'page-size'),
		]);
	}
	return true;
}
function ffParseKernelJsonObject(ff: FF, options: FFKernelOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffKernelModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
async function ffGenerateKernelJsonResult(ff: FF, _o: FFKernelOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const info = ff.instance.state.platform.sysinfo;
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'architecture', info.architecture);
	yyjson_mut_obj_add_strbuf(doc, obj, 'name', info.name);
	yyjson_mut_obj_add_strbuf(doc, obj, 'release', info.release);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', info.version);
	yyjson_mut_obj_add_uint(doc, obj, 'pageSize', 1n << BigInt(info.pageSizeShift));
	return true;
}
export const ffKernelModuleInfo = defineModule<FFKernelOptions>('Kernel', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Kernel')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseKernelJsonObject,
	printModule: ffPrintKernel,
	generateJsonResult: ffGenerateKernelJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
