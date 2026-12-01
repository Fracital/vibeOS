// fastfetch 2.71.0 src/modules/opengl/opengl.c
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseEnum, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { unsafe_yyjson_equals_str, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectOpenGL, type FFOpenGLResult } from '../../detection/opengl/opengl_linux';
import { defineModule } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { ffDestroyOpenGLOptions, ffInitOpenGLOptions, FFOpenGLLibrary, type FFOpenGLOptions } from './option';

const newResult = (): FFOpenGLResult => ({ version: new FFstrbuf(), renderer: new FFstrbuf(), vendor: new FFstrbuf(), slv: new FFstrbuf(), library: new FFstrbuf() });

async function ffPrintOpenGL(ff: FF, options: FFOpenGLOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffOpenGLModuleInfo);
	let success = false;
	const result = newResult();
	const error = await ffDetectOpenGL(ff, options, result);
	if (error) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
	else {
		if (options.moduleArgs.outputFormat.length === 0) {
			ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
			// puts (result.version.chars)
			ffStrbufPutTo(ff, result.version);
		} else {
			ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
				FF_ARG.sb(result.version, 'version'), FF_ARG.sb(result.renderer, 'renderer'), FF_ARG.sb(result.vendor, 'vendor'),
				FF_ARG.sb(result.slv, 'slv'), FF_ARG.sb(result.library, 'library'),
			]);
		}
		success = true;
	}
	return success;
}

function ffParseOpenGLJsonObject(ff: FF, options: FFOpenGLOptions, module: YyjsonVal): void {
	const name = ffModuleDisplayName(ff, ffOpenGLModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'library')) {
			const [error, value] = ffJsonConfigParseEnum(val, [['auto', FFOpenGLLibrary.AUTO], ['egl', FFOpenGLLibrary.EGL], ['glx', FFOpenGLLibrary.GLX]]);
			if (error) ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid %s value: %s', key.v, error);
			else options.library = value;
			continue;
		}
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateOpenGLJsonConfig(_ff: FF, options: FFOpenGLOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	switch (options.library) {
		case FFOpenGLLibrary.AUTO: yyjson_mut_obj_add_str(doc, module, 'library', 'auto'); break;
		case FFOpenGLLibrary.EGL: yyjson_mut_obj_add_str(doc, module, 'library', 'egl'); break;
		case FFOpenGLLibrary.GLX: yyjson_mut_obj_add_str(doc, module, 'library', 'glx'); break;
	}
}

async function ffGenerateOpenGLJsonResult(ff: FF, options: FFOpenGLOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	let success = false;
	const result = newResult();
	const error = await ffDetectOpenGL(ff, options, result);
	if (error !== null) yyjson_mut_obj_add_str(doc, module, 'error', error);
	else {
		const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
		yyjson_mut_obj_add_strbuf(doc, obj, 'version', result.version);
		yyjson_mut_obj_add_strbuf(doc, obj, 'renderer', result.renderer);
		yyjson_mut_obj_add_strbuf(doc, obj, 'vendor', result.vendor);
		yyjson_mut_obj_add_strbuf(doc, obj, 'slv', result.slv);
		yyjson_mut_obj_add_strbuf(doc, obj, 'library', result.library);
		success = true;
	}
	return success;
}

export const ffOpenGLModuleInfo = defineModule<FFOpenGLOptions>('OpenGL', {
	initOptions: ffInitOpenGLOptions,
	destroyOptions: ffDestroyOpenGLOptions,
	parseJsonObject: ffParseOpenGLJsonObject,
	printModule: ffPrintOpenGL,
	generateJsonResult: ffGenerateOpenGLJsonResult,
	generateJsonConfig: ffGenerateOpenGLJsonConfig,
});
