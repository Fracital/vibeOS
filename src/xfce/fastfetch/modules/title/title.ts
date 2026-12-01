// fastfetch 2.71.0 src/modules/title/title.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendNS, ffStrbufAppendS, ffStrbufSet, ffStrbufSetStatic, ffStrbufStartsWith, ffStrbufSubstrBeforeFirstC, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, ffOptionParseColor, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { FASTFETCH_TEXT_MODIFIER_BOLT, FASTFETCH_TEXT_MODIFIER_RESET } from '../../common/color';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_is_obj, yyjson_obj_get, yyjson_get_str, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFTitleOptions { moduleArgs: FFModuleArgs; colorUser: FFstrbuf; colorAt: FFstrbuf; colorHost: FFstrbuf; fqdn: boolean }

function appendText(ff: FF, output: FFstrbuf, text: FFstrbuf, color: FFstrbuf): void {
	const display = ff.instance.config.display;
	if (!display.pipe) {
		if (display.brightColor) ffStrbufAppendS(output, FASTFETCH_TEXT_MODIFIER_BOLT);
		if (color.length > 0) ffStrbufAppendF(output, '\x1b[%sm', color.chars);
		else if (display.colorTitle.length > 0) ffStrbufAppendF(output, '\x1b[%sm', display.colorTitle.chars);
	}
	ffStrbufAppend(output, text);
	if (!display.pipe) ffStrbufAppendS(output, FASTFETCH_TEXT_MODIFIER_RESET);
}

async function ffPrintTitle(ff: FF, options: FFTitleOptions): Promise<boolean> {
	const platform = ff.instance.state.platform;
	const display = ff.instance.config.display;
	const userNameColored = new FFstrbuf();
	appendText(ff, userNameColored, platform.userName, options.colorUser);

	const hostName = new FFstrbuf(platform.hostName.chars);
	if (!options.fqdn) ffStrbufSubstrBeforeFirstC(hostName, '.');
	ff.instance.state.titleFqdn = options.fqdn;

	const hostNameColored = new FFstrbuf();
	appendText(ff, hostNameColored, hostName, options.colorHost);

	const atColored = new FFstrbuf();
	if (!display.pipe && options.colorAt.length > 0) {
		ffStrbufAppendF(atColored, '\x1b[%sm', options.colorAt.chars);
		ffStrbufAppendC(atColored, '@');
		ffStrbufAppendS(atColored, FASTFETCH_TEXT_MODIFIER_RESET);
	} else ffStrbufAppendC(atColored, '@');

	const name = ffModuleDisplayName(ff, ffTitleModuleInfo);
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufWriteTo(ff, userNameColored);
		ffStrbufWriteTo(ff, atColored);
		ffStrbufPutTo(ff, hostNameColored);
	} else {
		const cwdTilde = new FFstrbuf();
		if (ffStrbufStartsWith(platform.cwd, platform.homeDir)) {
			ffStrbufAppendS(cwdTilde, '~/');
			ffStrbufAppendNS(cwdTilde, platform.cwd.length - platform.homeDir.length, platform.cwd.chars.slice(platform.homeDir.length));
		} else ffStrbufSet(cwdTilde, platform.cwd);
		if (cwdTilde.length > 1) ffStrbufTrimRight(cwdTilde, '/');

		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(platform.userName, 'user-name'),
			FF_ARG.sb(hostName, 'host-name'),
			FF_ARG.sb(platform.homeDir, 'home-dir'),
			FF_ARG.sb(platform.exePath, 'exe-path'),
			FF_ARG.sb(platform.userShell, 'user-shell'),
			FF_ARG.sb(userNameColored, 'user-name-colored'),
			FF_ARG.sb(atColored, 'at-symbol-colored'),
			FF_ARG.sb(hostNameColored, 'host-name-colored'),
			FF_ARG.sb(platform.fullUserName, 'full-user-name'),
			FF_ARG.uint(platform.uid, 'user-id'),
			FF_ARG.uint(platform.pid, 'pid'),
			FF_ARG.sb(cwdTilde, 'cwd'),
		]);
	}
	return true;
}

function ffParseTitleJsonObject(ff: FF, options: FFTitleOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'fqdn')) { options.fqdn = yyjson_get_bool(val); continue; }
		if (unsafe_yyjson_equals_str(key, 'color')) {
			if (!yyjson_is_obj(val)) continue;
			let color = yyjson_obj_get(val, 'user');
			if (color) ffOptionParseColor(ff, yyjson_get_str(color), options.colorUser);
			color = yyjson_obj_get(val, 'at');
			if (color) ffOptionParseColor(ff, yyjson_get_str(color), options.colorAt);
			color = yyjson_obj_get(val, 'host');
			if (color) ffOptionParseColor(ff, yyjson_get_str(color), options.colorHost);
			continue;
		}
		ffPrintError(ff, ffModuleDisplayName(ff, ffTitleModuleInfo), 0, null, FF_PRINT_TYPE_NO_CUSTOM_KEY, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateTitleJsonConfig(_ff: FF, options: FFTitleOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_bool(doc, module, 'fqdn', options.fqdn);
	const color = yyjson_mut_obj_add_obj(doc, module, 'color');
	yyjson_mut_obj_add_strbuf(doc, color, 'user', options.colorUser);
	yyjson_mut_obj_add_strbuf(doc, color, 'at', options.colorAt);
	yyjson_mut_obj_add_strbuf(doc, color, 'host', options.colorHost);
}

async function ffGenerateTitleJsonResult(ff: FF, _options: FFTitleOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const platform = ff.instance.state.platform;
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_uint(doc, obj, 'userId', platform.uid);
	yyjson_mut_obj_add_strbuf(doc, obj, 'userName', platform.userName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'fullUserName', platform.fullUserName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'hostName', platform.hostName);
	yyjson_mut_obj_add_strbuf(doc, obj, 'homeDir', platform.homeDir);
	yyjson_mut_obj_add_strbuf(doc, obj, 'exePath', platform.exePath);
	yyjson_mut_obj_add_strbuf(doc, obj, 'userShell', platform.userShell);
	yyjson_mut_obj_add_uint(doc, obj, 'pid', platform.pid);
	yyjson_mut_obj_add_strbuf(doc, obj, 'cwd', platform.cwd);
	return true;
}

function ffInitTitleOptions(): FFTitleOptions {
	const moduleArgs = ffOptionInitModuleArg(ffModuleIcon('Title'));
	ffStrbufSetStatic(moduleArgs.key, ' ');
	return { moduleArgs, fqdn: false, colorUser: new FFstrbuf(), colorAt: new FFstrbuf(), colorHost: new FFstrbuf() };
}

export const ffTitleModuleInfo = defineModule<FFTitleOptions>('Title', {
	initOptions: ffInitTitleOptions,
	destroyOptions: () => {},
	parseJsonObject: ffParseTitleJsonObject,
	printModule: ffPrintTitle,
	generateJsonResult: ffGenerateTitleJsonResult,
	generateJsonConfig: ffGenerateTitleJsonConfig,
});
