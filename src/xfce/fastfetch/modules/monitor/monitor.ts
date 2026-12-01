// fastfetch 2.71.0 src/modules/monitor/monitor.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendF, ffStrbufAppendS, ffStrbufClear } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_str, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffConnectDisplayServer, FF_DISPLAY_HDR_STATUS_ENABLED, FF_DISPLAY_HDR_STATUS_SUPPORTED } from '../../detection/displayserver/displayserver';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFMonitorOptions { moduleArgs: FFModuleArgs }

// sqrt over the uint32_t sum of uint32_t squares
const diag = (w: number, h: number): number => Math.sqrt(((Math.imul(w, w) >>> 0) + (Math.imul(h, h) >>> 0)) >>> 0);

async function ffPrintMonitor(ff: FF, options: FFMonitorOptions): Promise<boolean> {
	const result = await ffConnectDisplayServer(ff);
	const name = ffModuleDisplayName(ff, ffMonitorModuleInfo);
	if (!result.displays.length) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No display detected');
		return false;
	}
	const key = new FFstrbuf();
	let index = 0;
	for (const display of result.displays) {
		const inch = diag(display.physicalWidth, display.physicalHeight) / 25.4;
		const ppi = diag(display.width, display.height) / inch;
		const hdrCompatible = display.hdrStatus === FF_DISPLAY_HDR_STATUS_SUPPORTED || display.hdrStatus === FF_DISPLAY_HDR_STATUS_ENABLED;
		ffStrbufClear(key);
		if (options.moduleArgs.key.length === 0) {
			ffStrbufAppendS(key, name);
			if (display.name.length > 0) ffStrbufAppendF(key, ' (%s)', display.name.chars);
		} else {
			const moduleIndex = result.displays.length === 1 ? 0 : index + 1;
			ffParseFormatString(ff, key, options.moduleArgs.key, [
				FF_ARG.uint(moduleIndex, 'index'), FF_ARG.sb(display.name, 'name'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
			]);
		}
		if (options.moduleArgs.outputFormat.length === 0) {
			ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
			ff.out(sprintf('%ux%u px', display.width, display.height));
			if (display.refreshRate > 0) ff.out(sprintf(' @ %g Hz', (Math.trunc(display.refreshRate * 1000 + 0.5) | 0) / 1000));
			if (inch > 0) ff.out(sprintf(' - %ux%u mm (%.2f inches, %.2f ppi)', display.physicalWidth, display.physicalHeight, inch, ppi));
			if (hdrCompatible) ff.out(' [HDR Compatible]');
			ff.putchar('\n');
		} else {
			ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
				FF_ARG.sb(display.name, 'name'), FF_ARG.uint(display.width, 'width'), FF_ARG.uint(display.height, 'height'),
				FF_ARG.uint(display.physicalWidth, 'physical-width'), FF_ARG.uint(display.physicalHeight, 'physical-height'),
				FF_ARG.double(inch, 'inch'), FF_ARG.double(ppi, 'ppi'), FF_ARG.uint16(display.manufactureYear, 'manufacture-year'),
				FF_ARG.uint16(display.manufactureWeek, 'manufacture-week'), FF_ARG.sb(display.serial, 'serial'), FF_ARG.double(display.refreshRate, 'refresh-rate'),
				FF_ARG.bool(hdrCompatible, 'hdr-compatible'),
			]);
		}
		++index;
	}
	return true;
}

function ffParseMonitorJsonObject(ff: FF, options: FFMonitorOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffMonitorModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

async function ffGenerateMonitorJsonResult(_ff: FF, _options: FFMonitorOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	yyjson_mut_obj_add_str(doc, module, 'error', 'Monitor module is an alias of Display module');
	return false;
}

export const ffMonitorModuleInfo = defineModule<FFMonitorOptions>('Monitor', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Monitor')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseMonitorJsonObject,
	printModule: ffPrintMonitor,
	generateJsonResult: ffGenerateMonitorJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
