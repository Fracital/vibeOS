// fastfetch 2.71.0 src/common/printing.h and src/common/impl/printing.c.
import type { FF } from '../ff';
import { FFstrbuf, ffStrbufEqualS } from '../FFstrbuf';
import { FASTFETCH_TEXT_MODIFIER_BOLT, FASTFETCH_TEXT_MODIFIER_ERROR, FASTFETCH_TEXT_MODIFIER_RESET } from '../color';
import { FFModuleKeyType } from '../instance';
import type { FFModuleArgs } from '../option';
import { FF_ARG, ffParseFormatString, type FFformatarg } from './format';
import { sprintf, type PrintfArg } from '../libc';
import { ffLogoPrintLine } from '../../logo/logo';

export const FF_PRINT_TYPE_DEFAULT = 0;
export const FF_PRINT_TYPE_NO_CUSTOM_KEY = 1 << 0;
export const FF_PRINT_TYPE_NO_CUSTOM_KEY_COLOR = 1 << 1;
export const FF_PRINT_TYPE_NO_CUSTOM_KEY_WIDTH = 1 << 2;
export const FF_PRINT_TYPE_NO_CUSTOM_OUTPUT_FORMAT = 1 << 3;

export function ffPrintLogoAndKey(ff: FF, moduleName: string | null, moduleIndex: number, moduleArgs: FFModuleArgs | null, printType: number): void {
	ffLogoPrintLine(ff);
	if (moduleName === null) return;
	const display = ff.instance.config.display;
	if (!(moduleArgs && ffStrbufEqualS(moduleArgs.key, ' ')) && display.keyType !== FFModuleKeyType.NONE) {
		ffPrintCharTimes(ff, ' ', display.keyPaddingLeft);
		if (!display.pipe) {
			ff.out(FASTFETCH_TEXT_MODIFIER_RESET);
			if (display.brightColor) ff.out(FASTFETCH_TEXT_MODIFIER_BOLT);
			if (moduleArgs && !(printType & FF_PRINT_TYPE_NO_CUSTOM_KEY_COLOR) && moduleArgs.keyColor.length > 0) ffPrintColor(ff, moduleArgs.keyColor);
			else ffPrintColor(ff, display.colorKeys);
		}
		if (display.keyType & FFModuleKeyType.ICON && moduleArgs && moduleArgs.keyIcon.length > 0) ff.out(moduleArgs.keyIcon.chars);
		if (display.keyType & FFModuleKeyType.STRING) {
			ffPrintCharTimes(ff, ' ', display.keyType >> FFModuleKeyType.SPACE_SHIFT);
			if ((printType & FF_PRINT_TYPE_NO_CUSTOM_KEY) || !moduleArgs || moduleArgs.key.length === 0) {
				ff.out(moduleName);
				if (moduleIndex > 0) ff.out(sprintf(' %u', moduleIndex));
			} else {
				const key = new FFstrbuf();
				ffParseFormatString(ff, key, moduleArgs.key, [
					FF_ARG.uint(moduleIndex, 'index'),
					FF_ARG.sb(moduleArgs.keyIcon, 'icon'),
					FF_ARG.str(moduleName, 'module-name'),
				]);
				ff.out(key.chars);
			}
		}
		if (!display.pipe) {
			ff.out(FASTFETCH_TEXT_MODIFIER_RESET);
			ffPrintColor(ff, display.colorSeparator);
		}
		ff.out(display.keyValueSeparator.chars);
		if (!display.pipe && display.colorSeparator.length) ff.out(FASTFETCH_TEXT_MODIFIER_RESET);
		if (!(printType & FF_PRINT_TYPE_NO_CUSTOM_KEY_WIDTH)) {
			const keyWidth = moduleArgs && moduleArgs.keyWidth > 0 ? moduleArgs.keyWidth : display.keyWidth;
			if (keyWidth > 0) ff.out(sprintf('\x1b[%uG', keyWidth + ff.instance.state.logoWidth));
		}
	}
	if (!display.pipe) {
		ff.out(FASTFETCH_TEXT_MODIFIER_RESET);
		if (moduleArgs && moduleArgs.outputColor.length) ffPrintColor(ff, moduleArgs.outputColor);
		else if (display.colorOutput.length) ffPrintColor(ff, display.colorOutput);
	}
}

export function ffPrintFormat(ff: FF, moduleName: string | null, moduleIndex: number, moduleArgs: FFModuleArgs | null, printType: number, args: readonly FFformatarg[]): boolean {
	const buffer = new FFstrbuf();
	let success: boolean;
	if (moduleArgs !== null) success = ffParseFormatString(ff, buffer, moduleArgs.outputFormat, args);
	else { buffer.chars = 'undefined format'; success = false; }
	if (success) {
		ffPrintLogoAndKey(ff, moduleName, moduleIndex, moduleArgs, printType);
		ffStrbufPutTo(ff, buffer);
	} else ffPrintError(ff, moduleName, moduleIndex, moduleArgs, printType, '%s', buffer.chars);
	return success;
}

export function ffPrintError(ff: FF, moduleName: string | null, moduleIndex: number, moduleArgs: FFModuleArgs | null, printType: number, message: string, ...args: PrintfArg[]): void {
	const display = ff.instance.config.display;
	if (!display.showErrors) return;
	ffPrintLogoAndKey(ff, moduleName, moduleIndex, moduleArgs, printType);
	if (!display.pipe) ff.out(FASTFETCH_TEXT_MODIFIER_ERROR);
	ff.out(sprintf(message, ...args));
	if (!display.pipe) ff.out(FASTFETCH_TEXT_MODIFIER_RESET);
	ff.putchar('\n');
}

export function ffPrintColor(ff: FF, colorValue: FFstrbuf): void {
	if (colorValue.length === 0) return;
	ff.out(sprintf('\x1b[%sm', colorValue.chars));
}

export function ffPrintCharTimes(ff: FF, c: string, times: number): void {
	if (times === 0) return;
	if (times === 1) { ff.putchar(c); return; }
	ff.out(c.repeat(times));
}

// ffStrbufPutTo (stdout): the buffer and '\n'
export const ffStrbufPutTo = (ff: FF, buffer: FFstrbuf): void => { ff.out(buffer.chars); ff.putchar('\n'); };
export const ffStrbufWriteTo = (ff: FF, buffer: FFstrbuf): void => { ff.out(buffer.chars); };
