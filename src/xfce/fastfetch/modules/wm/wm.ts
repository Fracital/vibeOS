// fastfetch 2.71.0 src/modules/wm/wm.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffConnectDisplayServer } from '../../detection/displayserver/displayserver';
import { ffDetectWMPlugin, ffDetectWMVersion } from '../../detection/wm/wm_linux';

export interface FFWMOptions { moduleArgs: FFModuleArgs; detectPlugin: boolean }

async function ffPrintWM(ff: FF, options: FFWMOptions): Promise<boolean> {
	const result = await ffConnectDisplayServer(ff);
	const name = ffModuleDisplayName(ff, ffWMModuleInfo);
	if (result.wmPrettyName.length === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No WM found');
		return false;
	}
	const pluginName = new FFstrbuf();
	if (options.detectPlugin) ffDetectWMPlugin(pluginName);
	const version = new FFstrbuf();
	if (ff.instance.config.general.detectVersion) await ffDetectWMVersion(ff, result.wmProcessName, version);
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufWriteTo(ff, result.wmPrettyName);
		if (version.length > 0) {
			ff.putchar(' ');
			ffStrbufWriteTo(ff, version);
		}
		if (result.wmProtocolName.length > 0) {
			ff.out(' (');
			ffStrbufWriteTo(ff, result.wmProtocolName);
			ff.putchar(')');
		}
		if (pluginName.length > 0) {
			ff.out(' (with ');
			ffStrbufWriteTo(ff, pluginName);
			ff.putchar(')');
		}
		ff.putchar('\n');
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(result.wmProcessName, 'process-name'), FF_ARG.sb(result.wmPrettyName, 'pretty-name'), FF_ARG.sb(result.wmProtocolName, 'protocol-name'),
			FF_ARG.sb(pluginName, 'plugin-name'), FF_ARG.sb(version, 'version'),
		]);
	}
	return true;
}

function ffParseWMJsonObject(ff: FF, options: FFWMOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'detectPlugin')) {
			options.detectPlugin = yyjson_get_bool(val);
			continue;
		}
		ffPrintError(ff, ffModuleDisplayName(ff, ffWMModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateWMJsonConfig(_ff: FF, options: FFWMOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_bool(doc, module, 'detectPlugin', options.detectPlugin);
}
async function ffGenerateWMJsonResult(ff: FF, options: FFWMOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = await ffConnectDisplayServer(ff);
	if (result.wmPrettyName.length === 0) {
		yyjson_mut_obj_add_str(doc, module, 'error', 'No WM found');
		return false;
	}
	const pluginName = new FFstrbuf();
	if (options.detectPlugin) ffDetectWMPlugin(pluginName);
	const version = new FFstrbuf();
	if (ff.instance.config.general.detectVersion) await ffDetectWMVersion(ff, result.wmProcessName, version);
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'processName', result.wmProcessName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'prettyName', result.wmPrettyName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'protocolName', result.wmProtocolName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'pluginName', pluginName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'version', version);
	return true;
}

export const ffWMModuleInfo = defineModule<FFWMOptions>('WM', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('WM')), detectPlugin: true }),
	destroyOptions: () => {},
	parseJsonObject: ffParseWMJsonObject,
	printModule: ffPrintWM,
	generateJsonResult: ffGenerateWMJsonResult,
	generateJsonConfig: ffGenerateWMJsonConfig,
});
