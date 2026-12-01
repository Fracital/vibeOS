// fastfetch 2.71.0 src/modules/separator/separator.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufFirstIndexC, ffStrbufSetJsonVal } from '../../common/FFstrbuf';
import { ffOptionParseColor } from '../../common/option';
import { ffPrintCharTimes, ffPrintColor, ffPrintError, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { ffJsonConfigParseUInt32 } from '../../common/impl/jsonconfig';
import { ffUtf8CharLenWidth, ffUtf8StrWidth } from '../../common/strutil';
import { FASTFETCH_TEXT_MODIFIER_RESET } from '../../common/color';
import { ffLogoPrintLine } from '../../logo/logo';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_is_str, yyjson_get_len, yyjson_get_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { defineModule } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFSeparatorOptions { string: FFstrbuf; outputColor: FFstrbuf; times: number }

async function ffPrintSeparator(ff: FF, options: FFSeparatorOptions): Promise<boolean> {
	ffLogoPrintLine(ff);
	const pipe = ff.instance.config.display.pipe;
	if (options.outputColor.length && !pipe) ffPrintColor(ff, options.outputColor);
	const str = options.string;
	if (options.times > 0) {
		if (str.length === 1) ffPrintCharTimes(ff, str.chars[0], options.times);
		else for (let i = 0; i < options.times; i++) ff.out(str.chars.split('\0')[0]);
	} else {
		const platform = ff.instance.state.platform;
		const titleLength = 1 + ffUtf8StrWidth(platform.userName.chars, platform.userName.length)
			+ (ff.instance.state.titleFqdn ? platform.hostName.length : ffStrbufFirstIndexC(platform.hostName, '.'));
		if (str.length === 1) ffPrintCharTimes(ff, str.chars[0], titleLength);
		else {
			const wcsLength = ffUtf8StrWidth(str.chars, str.length);
			let remaining = titleLength;
			for (; remaining >= wcsLength; remaining -= wcsLength) ff.out(str.chars);
			if (remaining > 0) {
				if (wcsLength !== str.length) {
					let p = 0, remainBytes = str.length;
					while (remaining > 0 && remainBytes > 0 && str.chars[p] !== '\0') {
						const [bytes, charWidth] = ffUtf8CharLenWidth(str.chars, p, remainBytes);
						if (bytes === 0) break;
						remaining -= charWidth;
						p += bytes;
						remainBytes -= bytes;
					}
					ff.out(str.chars.slice(0, p));
				} else ff.out(str.chars.slice(0, remaining));
			}
		}
	}
	if (options.outputColor.length && !pipe) ff.out(FASTFETCH_TEXT_MODIFIER_RESET);
	ff.putchar('\n');
	return true;
}

function ffParseSeparatorJsonObject(ff: FF, options: FFSeparatorOptions, module: YyjsonVal): void {
	const err = (msg: string, ...a: string[]) => ffPrintError(ff, ffModuleDisplayName(ff, ffSeparatorModuleInfo), 0, null, FF_PRINT_TYPE_NO_CUSTOM_KEY, msg, ...a);
	for (const [key, val] of yyjson_obj_entries(module)) {
		const is = (s: string) => unsafe_yyjson_equals_str(key, s);
		if (is('type') || is('condition')) continue;
		if (is('string')) {
			if (!yyjson_is_str(val)) { err("Property 'string' must be a string"); continue; }
			if (yyjson_get_len(val) === 0) { err("Property 'string' must not be empty"); continue; }
			ffStrbufSetJsonVal(options.string, val);
			continue;
		}
		if (is('outputColor')) { ffOptionParseColor(ff, yyjson_get_str(val), options.outputColor); continue; }
		if (is('times')) {
			const v = ffJsonConfigParseUInt32(val, 0xffffffff);
			if (v === null) err("Property 'times' must be a non-negative integer no greater than 4294967295");
			else options.times = v;
			continue;
		}
		if (is('length')) { err('The option length has been renamed to times.'); continue; }
		err('Unknown JSON key %s', key.v);
	}
}
function ffGenerateSeparatorJsonConfig(_ff: FF, options: FFSeparatorOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	yyjson_mut_obj_add_strbuf(doc, module, 'string', options.string);
	yyjson_mut_obj_add_strbuf(doc, module, 'outputColor', options.outputColor);
	yyjson_mut_obj_add_uint(doc, module, 'times', options.times);
}
export const ffSeparatorModuleInfo = defineModule<FFSeparatorOptions>('Separator', {
	initOptions: () => ({ string: new FFstrbuf('-'), outputColor: new FFstrbuf(), times: 0 }),
	destroyOptions: () => {},
	parseJsonObject: ffParseSeparatorJsonObject,
	printModule: ffPrintSeparator,
	generateJsonResult: null,
	generateJsonConfig: ffGenerateSeparatorJsonConfig,
});
