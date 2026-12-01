// fastfetch 2.71.0 src/modules/wallpaper/wallpaper.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { ffStrbufLastIndexC } from '../../common/FFstrbuf';
import { yyjson_obj_entries, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectWallpaper } from '../../detection/wallpaper/wallpaper_linux';

export interface FFWallpaperOptions { moduleArgs: FFModuleArgs }

async function ffPrintWallpaper(ff: FF, options: FFWallpaperOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffWallpaperModuleInfo);
	const fullpath = new FFstrbuf();
	const error = await ffDetectWallpaper(ff, fullpath);
	const index = ffStrbufLastIndexC(fullpath, '/') + 1;
	const filename = index >= fullpath.length ? fullpath.chars : fullpath.chars.slice(index);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		// puts
		ff.out(filename);
		ff.putchar('\n');
	} else ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.str(filename, 'file-name'), FF_ARG.sb(fullpath, 'full-path')]);
	return true;
}
async function ffGenerateWallpaperJsonResult(ff: FF, _options: FFWallpaperOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const fullpath = new FFstrbuf();
	const error = await ffDetectWallpaper(ff, fullpath);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	yyjson_mut_obj_add_strbuf(doc, module, 'result', fullpath);
	return true;
}

function ffParseWallpaperJsonObject(ff: FF, options: FFWallpaperOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffWallpaperModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateWallpaperJsonConfig(_ff: FF, options: FFWallpaperOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}

export const ffWallpaperModuleInfo = defineModule<FFWallpaperOptions>('Wallpaper', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Wallpaper')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseWallpaperJsonObject,
	printModule: ffPrintWallpaper,
	generateJsonResult: ffGenerateWallpaperJsonResult,
	generateJsonConfig: ffGenerateWallpaperJsonConfig,
});
