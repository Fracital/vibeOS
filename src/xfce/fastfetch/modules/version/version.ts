// fastfetch 2.71.0 src/modules/version/version.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendS, ffStrbufSetS } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_null, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffVersionResult } from '../../detection/version/version';
import { ffDetectLibc, type FFLibcResult } from '../../detection/libc/libc_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFVersionOptions { moduleArgs: FFModuleArgs }

async function ffPrintVersion(ff: FF, options: FFVersionOptions): Promise<boolean> {
	const result = ffVersionResult;
	const name = ffModuleDisplayName(ff, ffVersionModuleInfo);
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ff.out(sprintf('%s %s%s%s (%s)\n', result.projectName, result.version, result.versionTweak, result.debugMode ? '-debug' : '', result.architecture));
	} else {
		const libcResult: FFLibcResult = { name: '', version: null };
		const buf = new FFstrbuf();
		if (!ffDetectLibc(libcResult)) {
			ffStrbufSetS(buf, libcResult.name);
			if (libcResult.version) {
				ffStrbufAppendC(buf, ' ');
				ffStrbufAppendS(buf, libcResult.version);
			}
		}
		const buildType = result.debugMode ? 'debug' : 'release';
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.str(result.projectName, 'project-name'), FF_ARG.str(result.version, 'version'), FF_ARG.str(result.versionTweak, 'version-tweak'),
			FF_ARG.str(buildType, 'build-type'), FF_ARG.str(result.sysName, 'sysname'), FF_ARG.str(result.architecture, 'arch'),
			FF_ARG.str(result.cmakeBuiltType, 'cmake-built-type'), FF_ARG.str(result.compileTime, 'compile-time'), FF_ARG.str(result.compiler, 'compiler'),
			FF_ARG.sb(buf, 'libc'),
		]);
	}
	return true;
}

function ffParseVersionJsonObject(ff: FF, options: FFVersionOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffVersionModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

async function ffGenerateVersionJsonResult(_ff: FF, _options: FFVersionOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = ffVersionResult;
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_str(doc, obj, 'projectName', result.projectName);
	yyjson_mut_obj_add_str(doc, obj, 'sysName', result.sysName);
	yyjson_mut_obj_add_str(doc, obj, 'architecture', result.architecture);
	yyjson_mut_obj_add_str(doc, obj, 'version', result.version);
	yyjson_mut_obj_add_str(doc, obj, 'versionGit', result.versionGit);
	yyjson_mut_obj_add_str(doc, obj, 'cmakeBuiltType', result.cmakeBuiltType);
	yyjson_mut_obj_add_str(doc, obj, 'compileTime', result.compileTime);
	yyjson_mut_obj_add_str(doc, obj, 'compiler', result.compiler);
	yyjson_mut_obj_add_bool(doc, obj, 'debugMode', result.debugMode);
	const libcResult: FFLibcResult = { name: '', version: null };
	if (ffDetectLibc(libcResult)) yyjson_mut_obj_add_null(doc, obj, 'libc');
	else {
		const buf = new FFstrbuf(libcResult.name);
		if (libcResult.version) {
			ffStrbufAppendC(buf, ' ');
			ffStrbufAppendS(buf, libcResult.version);
		}
		yyjson_mut_obj_add_strbuf(doc, obj, 'libc', buf);
	}
	return true;
}

export const ffVersionModuleInfo = defineModule<FFVersionOptions>('Version', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Version')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseVersionJsonObject,
	printModule: ffPrintVersion,
	generateJsonResult: ffGenerateVersionJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
