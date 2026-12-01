// fastfetch 2.71.0 src/common/commandoption.h and src/common/impl/commandoption.c.
// ffPrepareCommandOption reaches each module's prepare hook; Command refuses
// --structure there as the C code does (exit 481).
import type { FF } from '../ff';
import { FFDataResultDocType, type FFdata } from '../ffdata';
import { FFstrbuf, ffStrbufLowerCase, ffStrbufSeparatedContainIgnCaseS, ffStrbufAppendC } from '../FFstrbuf';
import { ffOptionTestPrefix } from '../option';
import { ffCharIsEnglishAlphabet, ffStrEqualsIgnCase, ffStrStartsWith } from '../strutil';
import { isalpha, isdigit, sprintf, toupper } from '../libc';
import { ffModuleInfos } from '../../modules/modules';
import type { FFModuleBaseInfo } from '../../modules/module';
import { ffPrintError, FF_PRINT_TYPE_NO_CUSTOM_KEY } from './printing';
import { ffTimeGetTick } from './time';
import { ffPrintStatLine } from './jsonconfig';
import {
	type YyjsonVal, yyjson_obj_get, yyjson_is_arr, yyjson_arr_items, yyjson_is_obj, yyjson_get_str, yyjson_mut_obj_get, yyjson_mut_obj_add_arr,
	yyjson_mut_obj, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_size, yyjson_mut_arr_add_val, yyjson_mut_arr_add_strbuf, yyjson_mut_arr_add_obj,
	yyjson_mut_obj_add_str, yyjson_mut_arr_get_last, yyjson_mut_obj_add_real,
} from '../../3rdparty/yyjson';

export function ffParseModuleOptions(ff: FF, key: string, value: string | null): boolean {
	if (!ffStrStartsWith(key, '--') || !ffCharIsEnglishAlphabet(key[2])) return false;
	if (value !== null && value === '') value = null;
	for (const baseInfo of ffModuleInfos[toupper(key[2]).charCodeAt(0) - 65]) {
		const subKey = ffOptionTestPrefix(key, baseInfo.name);
		if (subKey !== null) {
			if (subKey === '' || subKey[0] === '-') {
				ff.err(sprintf('Error: unknown module key %s\n', key));
				ff.exit(477);
			}
			const moduleName = new FFstrbuf(baseInfo.name);
			ffStrbufLowerCase(moduleName);
			const jsonKey = new FFstrbuf();
			let flag = false;
			for (const p of subKey) {
				if (p === '-') {
					if (flag) {
						ff.err(sprintf('Error: invalid double `-` in module key %s\n', key));
						ff.exit(477);
					}
					flag = true;
				} else {
					if (!isalpha(p) && !isdigit(p)) {
						ff.err(sprintf('Error: invalid character `%c` in module key %s\n', p.charCodeAt(0), key));
						ff.exit(477);
					}
					if (flag) { flag = false; ffStrbufAppendC(jsonKey, toupper(p)); }
					else ffStrbufAppendC(jsonKey, p);
				}
			}
			ff.err(sprintf('Error: Unsupported module option: %s\n', key));
			ff.err('       Support of module options has been removed. Please add the flag to the JSON config instead.\n');
			ff.err(sprintf('       Example (demonstration only): `{ "modules": [ { "type": "%s", "%s": %s%s%s } ] }`\n', moduleName.chars, jsonKey.chars, value !== null ? '"' : '', value ?? 'true', value !== null ? '"' : ''));
			ff.err('       See <https://github.com/fastfetch-cli/fastfetch/wiki/Configuration> for more information.\n');
			ff.exit(477);
		}
	}
	return false;
}

function findStructureModuleConfig(data: FFdata, moduleType: string): YyjsonVal | null {
	if (data.configDoc === null) return null;
	const modules = yyjson_obj_get(data.configDoc, 'modules');
	if (!yyjson_is_arr(modules)) return null;
	for (const item of yyjson_arr_items(modules)) {
		if (yyjson_is_obj(item)) {
			const type = yyjson_get_str(yyjson_obj_get(item, 'type'));
			if (type !== null && ffStrEqualsIgnCase(type, moduleType)) return item;
		}
	}
	return null;
}

function initStructureModuleOptions(ff: FF, data: FFdata, baseInfo: FFModuleBaseInfo): unknown {
	const options = baseInfo.initOptions(ff);
	const configModule = findStructureModuleConfig(data, baseInfo.name);
	if (configModule !== null) baseInfo.parseJsonObject(ff, options, configModule);
	return options;
}

// the module types of DATA.structure, as ffStrbufGetdelim yields them
const structureTypes = (data: FFdata): string[] => {
	const s = data.structure.chars;
	if (s.length === 0) return [];
	const parts = s.split(':');
	if (parts[parts.length - 1] === '') parts.pop();
	return parts;
};

export async function ffPrepareCommandOption(ff: FF, data: FFdata): Promise<void> {
	for (const moduleType of structureTypes(data)) {
		if (!ffCharIsEnglishAlphabet(moduleType[0])) continue;
		for (const baseInfo of ffModuleInfos[toupper(moduleType[0]).charCodeAt(0) - 65]) {
			if (!baseInfo.prepare) continue;
			if (!(ffStrEqualsIgnCase(moduleType, baseInfo.name) && !ffStrbufSeparatedContainIgnCaseS(data.structureDisabled, baseInfo.name, ':'))) continue;
			if (baseInfo.name === 'Command') {
				ff.err('Error: module `command` is not supported with `--structure`\n');
				ff.err('       Its options can only be read from the JSON config, which `--structure` bypasses.\n');
				ff.err('       Add it to the config instead, e.g. `{ "modules": [ { "type": "command", "text": "uname -r" } ] }`\n');
				ff.exit(481);
			}
			const options = baseInfo.prepare.parse ? initStructureModuleOptions(ff, data, baseInfo) : baseInfo.initOptions(ff);
			await baseInfo.prepare.run(ff, options);
			baseInfo.destroyOptions(options);
		}
	}
}

function genJsonConfig(ff: FF, data: FFdata, baseInfo: FFModuleBaseInfo, options: unknown): void {
	const doc = data.resultDoc!;
	let modules = yyjson_mut_obj_get(doc.root, 'modules');
	if (!modules) modules = yyjson_mut_obj_add_arr(doc, doc.root!, 'modules');
	const type = new FFstrbuf(baseInfo.name);
	ffStrbufLowerCase(type);
	if (data.docType === FFDataResultDocType.CONFIG_FULL) {
		const module = yyjson_mut_obj();
		yyjson_mut_obj_add_strbuf(doc, module, 'type', type);
		if (baseInfo.generateJsonConfig) baseInfo.generateJsonConfig(ff, options, doc, module);
		if (yyjson_mut_obj_size(module) > 1) yyjson_mut_arr_add_val(modules, module);
		else yyjson_mut_arr_add_strbuf(doc, modules, type);
	} else yyjson_mut_arr_add_strbuf(doc, modules, type);
}

async function genJsonResult(ff: FF, data: FFdata, baseInfo: FFModuleBaseInfo, options: unknown): Promise<void> {
	const doc = data.resultDoc!;
	const module = yyjson_mut_arr_add_obj(doc, doc.root!);
	yyjson_mut_obj_add_str(doc, module, 'type', baseInfo.name);
	if (baseInfo.generateJsonResult) await baseInfo.generateJsonResult(ff, options, doc, module);
	else yyjson_mut_obj_add_str(doc, module, 'error', 'Unsupported for JSON format');
}

async function parseStructureCommand(ff: FF, data: FFdata, line: string, fn: (ff: FF, data: FFdata, info: FFModuleBaseInfo, options: unknown) => void | Promise<void>): Promise<boolean> {
	if (ffCharIsEnglishAlphabet(line[0])) {
		for (const baseInfo of ffModuleInfos[toupper(line[0]).charCodeAt(0) - 65]) {
			if (ffStrEqualsIgnCase(line, baseInfo.name)) {
				const options = initStructureModuleOptions(ff, data, baseInfo);
				if (data.resultDoc !== null) await fn(ff, data, baseInfo, options);
				else await baseInfo.printModule(ff, options);
				baseInfo.destroyOptions(options);
				return true;
			}
		}
	}
	if (data.resultDoc) {
		const doc = data.resultDoc;
		const module = yyjson_mut_arr_add_obj(doc, doc.root!);
		yyjson_mut_obj_add_str(doc, module, 'type', line);
		yyjson_mut_obj_add_str(doc, module, 'error', 'Unknown module type');
	} else ffPrintError(ff, line, 0, null, FF_PRINT_TYPE_NO_CUSTOM_KEY, '<no implementation provided>');
	return false;
}

export async function ffPrintCommandOption(ff: FF, data: FFdata): Promise<void> {
	const thres = ff.instance.config.display.stat;
	for (const moduleType of structureTypes(data)) {
		if (ffStrbufSeparatedContainIgnCaseS(data.structureDisabled, moduleType, ':')) continue;
		let ms = 0;
		if (thres >= 0) ms = ffTimeGetTick(ff);
		await parseStructureCommand(ff, data, moduleType, genJsonResult);
		if (thres >= 0) {
			ms = ffTimeGetTick(ff) - ms;
			if (data.resultDoc) yyjson_mut_obj_add_real(data.resultDoc, yyjson_mut_arr_get_last(data.resultDoc.root!)!, 'stat', ms);
			else ffPrintStatLine(ff, ms, thres);
		}
	}
}

export async function ffMigrateCommandOptionToJsonc(ff: FF, data: FFdata): Promise<void> {
	for (const moduleType of structureTypes(data)) {
		if (ffStrbufSeparatedContainIgnCaseS(data.structureDisabled, moduleType, ':')) continue;
		await parseStructureCommand(ff, data, moduleType, genJsonConfig);
	}
}
