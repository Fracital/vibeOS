// fastfetch 2.71.0 src/modules/logo/logo.c and option.h (the module, not the
// logo printer in logo/logo.ts)
import type { FF } from '../../common/ff';
import { FFLogoType } from '../../common/instance';
import { ffPrintError, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_obj, yyjson_mut_arr_add_str, yyjson_mut_obj_add_str, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { FASTFETCH_LOGO_MAX_COLORS, FASTFETCH_LOGO_MAX_NAMES } from '../../common/instance';
import { FFLogoSize, FF_LOGO_LINE_TYPE_ALTER_BIT, FF_LOGO_LINE_TYPE_NORMAL, FF_LOGO_LINE_TYPE_SMALL_BIT, ffLogoGetBuiltinDetected, ffLogoGetBuiltinForName } from '../../logo/logo';
import { defineModule } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export type FFLogoOptions = Record<string, never>;

async function ffPrintLogo(ff: FF, _options: FFLogoOptions): Promise<boolean> {
	ffPrintError(ff, ffModuleDisplayName(ff, ffLogoModuleInfo), 0, null, FF_PRINT_TYPE_DEFAULT, 'Supported in JSON format only');
	return false;
}

function ffParseLogoJsonObject(ff: FF, _options: FFLogoOptions, module: YyjsonVal): void {
	for (const [key] of yyjson_obj_entries(module)) {
		if (unsafe_yyjson_equals_str(key, 'type') || unsafe_yyjson_equals_str(key, 'condition')) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffLogoModuleInfo), 0, null, FF_PRINT_TYPE_NO_CUSTOM_KEY, 'Unknown JSON key %s', key.v);
	}
}

async function ffGenerateLogoJsonResult(ff: FF, _options: FFLogoOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	let size = FFLogoSize.UNKNOWN;
	const logoOptions = ff.instance.config.logo;
	if (logoOptions.type === FFLogoType.SMALL) size = FFLogoSize.SMALL;
	else if (logoOptions.type !== FFLogoType.BUILTIN && logoOptions.type !== FFLogoType.AUTO) {
		yyjson_mut_obj_add_str(doc, module, 'error', "Only 'builtin' and 'small' logo types are supported");
		return false;
	}
	const logo = logoOptions.source.length > 0 ? ffLogoGetBuiltinForName(logoOptions.source, size) : await ffLogoGetBuiltinDetected(ff, size);
	if (!logo) {
		yyjson_mut_obj_add_str(doc, module, 'error', 'No built-in logo found for the specified name/size');
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_str(doc, obj, 'lines', logo.lines);
	const namesArr = yyjson_mut_obj_add_arr(doc, obj, 'names');
	for (let i = 0; i < FASTFETCH_LOGO_MAX_NAMES && logo.names[i]; i++) yyjson_mut_arr_add_str(doc, namesArr, logo.names[i]);
	const colorsArr = yyjson_mut_obj_add_arr(doc, obj, 'colors');
	for (let i = 0; i < FASTFETCH_LOGO_MAX_COLORS && logo.colors[i]; i++) yyjson_mut_arr_add_str(doc, colorsArr, logo.colors[i]);
	yyjson_mut_obj_add_str(doc, obj, 'colorKeys', logo.colorKeys);
	yyjson_mut_obj_add_str(doc, obj, 'colorTitle', logo.colorTitle);
	const typeArr = yyjson_mut_obj_add_arr(doc, obj, 'type');
	if (logo.type === FF_LOGO_LINE_TYPE_NORMAL) yyjson_mut_arr_add_str(doc, typeArr, 'normal');
	if (logo.type & FF_LOGO_LINE_TYPE_SMALL_BIT) yyjson_mut_arr_add_str(doc, typeArr, 'small');
	if (logo.type & FF_LOGO_LINE_TYPE_ALTER_BIT) yyjson_mut_arr_add_str(doc, typeArr, 'alter');
	return true;
}

export const ffLogoModuleInfo = defineModule<FFLogoOptions>('Logo', {
	initOptions: () => ({}),
	destroyOptions: () => {},
	parseJsonObject: ffParseLogoJsonObject,
	printModule: ffPrintLogo,
	generateJsonResult: ffGenerateLogoJsonResult,
	generateJsonConfig: null,
});
