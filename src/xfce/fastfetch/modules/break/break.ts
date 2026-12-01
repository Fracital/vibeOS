// fastfetch 2.71.0 src/modules/break/break.c and option.h
import type { FF } from '../../common/ff';
import { ffPrintError, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { ffLogoPrintLine } from '../../logo/logo';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, type YyjsonVal } from '../../3rdparty/yyjson';
import { defineModule } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export type FFBreakOptions = Record<string, never>;

async function ffPrintBreak(ff: FF): Promise<boolean> {
	ffLogoPrintLine(ff);
	ff.putchar('\n');
	return true;
}
function ffParseBreakJsonObject(ff: FF, _options: FFBreakOptions, module: YyjsonVal): void {
	for (const [key] of yyjson_obj_entries(module)) {
		if (unsafe_yyjson_equals_str(key, 'type') || unsafe_yyjson_equals_str(key, 'condition')) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffBreakModuleInfo), 0, null, FF_PRINT_TYPE_NO_CUSTOM_KEY, 'Unknown JSON key %s', key.v);
	}
}
export const ffBreakModuleInfo = defineModule<FFBreakOptions>('Break', {
	initOptions: () => ({}),
	destroyOptions: () => {},
	parseJsonObject: ffParseBreakJsonObject,
	printModule: ffPrintBreak,
	generateJsonResult: null,
	generateJsonConfig: null,
});
