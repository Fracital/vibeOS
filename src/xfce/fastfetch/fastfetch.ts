// fastfetch 2.71.0 src/fastfetch.c (main and its helpers). The process ends
// with ffRun's result: the bytes written to fds 1 and 2 in order, and the
// exit status. exit (n) is FFExit; the status is n & 0xff as waitpid sees it.
import { FF, FFExit, type OutChunk } from './common/ff';
import type { Guest } from './guest';
import { FFDataResultDocType, type FFdata } from './common/ffdata';
import { FFstrbuf, ffStrbufAppendS, ffStrbufLowerCase, ffStrbufSetF, ffStrbufSetS, ffStrbufIgnCaseEqualS, ffStrbufEndsWithIgnCaseS, ffStrbufEqualS, ffStrbufLastIndexC, ffStrbufSetNS, ffStrbufSubstrBefore, ffStrbufTrimRight, ffStrbufAppend, ffStrbufSet } from './common/FFstrbuf';
import { ffCharIsEnglishAlphabet, ffStrEndsWithIgnCase, ffStrEqualsIgnCase, ffStrStartsWithIgnCase } from './common/strutil';
import { isdigit, sprintf, toupper } from './common/libc';
import { FASTFETCH_DATATEXT_JSON_HELP, FASTFETCH_DATATEXT_STRUCTURE } from './datatext';
import { ffModuleInfos } from './modules/modules';
import { ffOptionParseBoolean, ffOptionParseEnum, ffOptionParseString, ffOptionParseUInt32 } from './common/option';
import { ffInitInstance, ffStart, ffFinish, ffListFeatures, ffSignal, ffSignalsInstalled } from './common/impl/init';
import { ffLogoPrint, ffLogoPrintRemaining, ffLogoBuiltinPrint, ffLogoBuiltinList, ffLogoBuiltinListAutocompletion } from './logo/logo';
import { ffSpinTick } from './logo/spin/spin';
import { ffOptionsParseLogoJsonConfig, ffOptionsParseLogoCommandLine, ffOptionsGenerateLogoJsonConfig, ffLogoPositionToString } from './options/logo';
import { ffOptionsParseGeneralJsonConfig, ffOptionsParseGeneralCommandLine, ffOptionsGenerateGeneralJsonConfig } from './options/general';
import { ffOptionsParseDisplayJsonConfig, ffOptionsParseDisplayCommandLine, ffOptionsGenerateDisplayJsonConfig } from './options/display';
import { ffParseModuleOptions, ffPrepareCommandOption, ffPrintCommandOption, ffMigrateCommandOptionToJsonc } from './common/impl/commandoption';
import { ffPrintJsonConfig } from './common/impl/jsonconfig';
import { ffAppendFileBuffer, ffIsTerminal, ffListFilesRecursively, ffPathExists, ffWriteFileData, FF_PATHTYPE_ANY, FF_PATHTYPE_FILE } from './common/impl/io_unix';
import { ffTimeSleep } from './common/impl/time';
import { ffCacheInvalidateAll } from './common/impl/FFcache';
import { ffGenConfigInteractive } from './common/impl/genconfig';
import { ffVersionResult } from './detection/version/version';
import { FFLogoPosition, FFLogoType } from './common/instance';
import {
	type YyjsonVal, yyjsonRead, yyjsonLocatePos, yyjsonMutWrite, YYJSON_READ_ALLOW_COMMENTS, YYJSON_READ_ALLOW_TRAILING_COMMAS, YYJSON_READ_JSON5,
	yyjson_obj_entries, yyjson_arr_items, yyjson_obj_get, yyjson_get_str, yyjson_get_bool, yyjson_is_arr, yyjson_is_bool, yyjson_is_num, yyjson_is_str, yyjson_get_int,
	yyjson_is_obj, yyjson_mut_doc_new, yyjson_mut_doc_set_root, yyjson_mut_arr, yyjson_mut_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_null, yyjson_mut_obj_add_val,
	yyjson_mut_obj_add, yyjson_mut_str, type YyjsonMutDoc,
} from './3rdparty/yyjson';

// code: the exit status, or -N when signal N killed the process
export interface InvocationResult { stdout: string; stderr: string; code: number; chunks: OutChunk[] }

function printCommandFormatHelpJson(ff: FF): void {
	const doc = yyjson_mut_doc_new();
	const root = yyjson_mut_obj();
	yyjson_mut_doc_set_root(doc, root);
	for (let i = 0; i <= 25; ++i) {
		for (const baseInfo of ffModuleInfos[i]) {
			if (!baseInfo.formatArgs.length) continue;
			const type = new FFstrbuf(baseInfo.name);
			ffStrbufLowerCase(type);
			ffStrbufAppendS(type, 'Format');
			const obj = yyjson_mut_obj();
			if (yyjson_mut_obj_add(root, yyjson_mut_str(type.chars), obj)) {
				const content = new FFstrbuf(sprintf('Output format for the `%s` module. See Wiki for formatting syntax\n', baseInfo.name));
				baseInfo.formatArgs.forEach((arg, i) => { content.chars += sprintf('    %u. {%s}: %s\n', i + 1, arg.name, arg.desc); });
				ffStrbufTrimRight(content, '\n');
				yyjson_mut_obj_add_str(doc, obj, 'description', content.chars);
				yyjson_mut_obj_add_str(doc, obj, 'type', 'string');
			}
		}
	}
	// YYJSON_WRITE_PRETTY: four spaces
	const text = yyjsonMutWrite(root, { spaces: 4 });
	if (text !== null) ff.out(text);
	ff.putchar('\n');
}

function printCommandFormatHelp(ff: FF, command: string): void {
	const type = new FFstrbuf(command.slice(0, command.length - '-format'.length));
	ffStrbufLowerCase(type);
	for (const baseInfo of ffModuleInfos[toupper(command[0]).charCodeAt(0) - 65]) {
		if (ffStrbufIgnCaseEqualS(type, baseInfo.name)) {
			if (baseInfo.formatArgs.length > 0) {
				ff.out(sprintf('-- In config file: { "type": "%s", "format": "{<format-variable>}" }\n', type.chars));
				ff.out(sprintf('Sets the format string for %s output.\n', baseInfo.name));
				ff.out('To see how a format string is constructed, take a look at https://github.com/fastfetch-cli/fastfetch/wiki/Format-String-Guide.\n');
				ff.out("Descriptions which end with a '*' are available in key format too.\n");
				ff.out('The following variables are passed:\n');
				let maxWidth = 20;
				for (const arg of baseInfo.formatArgs) maxWidth = Math.max(maxWidth, arg.name.length + 2);
				for (const arg of baseInfo.formatArgs) ff.out(sprintf('%*s: %s\n', maxWidth, '{' + arg.name + '}', arg.desc));
			} else ff.err(sprintf("Error: Module '%s' doesn't support output formatting\n", baseInfo.name));
			return;
		}
	}
	ff.err(sprintf("Error: Module '%s' is not supported\n", type.chars));
}

function helpDoc(): YyjsonVal {
	const r = yyjsonRead(FASTFETCH_DATATEXT_JSON_HELP, 0);
	if ('err' in r) throw Error('help.json');
	return r.doc;
}

function printFullHelp(ff: FF): void {
	const pipe = ff.instance.config.display.pipe;
	ff.out('Fastfetch is a neofetch-like tool for fetching system information and displaying them in a pretty way\n\n');
	ff.out(!pipe ? '\x1b[1;4mUsage:\x1b[m \x1b[1mfastfetch\x1b[m \x1b[3m<?options>\x1b[m\n\n' : 'Usage: fastfetch <?options>\n\n');
	for (const [groupKey, flagArr] of yyjson_obj_entries(helpDoc())) {
		if (!pipe) ff.out('\x1b[1;4m');
		ff.out(sprintf('%s options:', groupKey.v));
		if (!pipe) ff.out('\x1b[m');
		ff.putchar('\n');
		for (const flagObj of yyjson_arr_items(flagArr)) {
			const shortKey = yyjson_obj_get(flagObj, 'short');
			if (shortKey) {
				ff.out('  ');
				if (!pipe) ff.out('\x1b[1m');
				ff.out(sprintf('-%s', yyjson_get_str(shortKey)));
				if (!pipe) ff.out('\x1b[m');
				ff.out(', ');
			} else ff.out('      ');
			const longKey = yyjson_obj_get(flagObj, 'long');
			if (!pipe) ff.out('\x1b[1m');
			ff.out(sprintf('--%s', yyjson_get_str(longKey)));
			if (!pipe) ff.out('\x1b[m');
			const argObj = yyjson_obj_get(flagObj, 'arg');
			if (argObj) {
				const typeKey = yyjson_obj_get(argObj, 'type');
				const optionalKey = yyjson_obj_get(argObj, 'optional');
				const optional = !!optionalKey && yyjson_get_bool(optionalKey);
				ff.putchar(' ');
				if (!pipe) ff.out('\x1b[3m');
				ff.out(sprintf('<%s%s>', optional ? '?' : '', yyjson_get_str(typeKey)));
				if (!pipe) ff.out('\x1b[m');
			}
			const descKey = yyjson_obj_get(flagObj, 'desc');
			if (yyjson_is_arr(descKey)) {
				if (pipe) ff.putchar(':');
				for (const descStr of yyjson_arr_items(descKey)) {
					if (!pipe) ff.out(sprintf('\x1b[46G%s\n', yyjson_get_str(descStr)));
					else ff.out(sprintf(' %s', yyjson_get_str(descStr)));
				}
				if (pipe) ff.putchar('\n');
			} else {
				ff.out(!pipe ? '\x1b[46G' : ': ');
				ff.out(yyjson_get_str(descKey) + '\n');
			}
		}
		ff.putchar('\n');
	}
	ff.out('\nCommand flags are not case sensitive. E.g. `--print-logos` is equal to `--Print-Logos`\n' +
		'If a value starts with a ?, it is optional. An optional boolean value defaults to true if not specified.\n' +
		'More detailed help messages for each options can be printed with `-h <option_without_dash_prefix>`\n' +
		'For detailed information on logo options, module configuration, and formatting, visit:\n' +
		'      https://github.com/fastfetch-cli/fastfetch/wiki/Configuration\n');
}

function printSpecificCommandHelp(ff: FF, command: string): boolean {
	const pipe = ff.instance.config.display.pipe;
	for (const [, flagArr] of yyjson_obj_entries(helpDoc())) {
		for (const flagObj of yyjson_arr_items(flagArr)) {
			const pseudo = yyjson_obj_get(flagObj, 'pseudo');
			if (pseudo && yyjson_get_bool(pseudo)) continue;
			const longKey = yyjson_obj_get(flagObj, 'long');
			if (!ffStrEqualsIgnCase(command, yyjson_get_str(longKey)!)) continue;
			ff.out(yyjson_get_str(yyjson_obj_get(flagObj, 'desc')) + '\n');
			ff.out(sprintf('%10s: ', 'Usage'));
			const shortKey = yyjson_obj_get(flagObj, 'short');
			if (shortKey) {
				if (!pipe) ff.out('\x1b[1m');
				ff.out(sprintf('-%s', yyjson_get_str(shortKey)));
				if (!pipe) ff.out('\x1b[m');
				ff.out(', ');
			}
			if (!pipe) ff.out('\x1b[1m');
			ff.out(sprintf('--%s', yyjson_get_str(longKey)));
			if (!pipe) ff.out('\x1b[m');
			const argObj = yyjson_obj_get(flagObj, 'arg');
			if (argObj) {
				const typeKey = yyjson_obj_get(argObj, 'type');
				const optionalKey = yyjson_obj_get(argObj, 'optional');
				const optional = !!optionalKey && yyjson_get_bool(optionalKey);
				ff.putchar(' ');
				if (!pipe) ff.out('\x1b[3m');
				ff.out(sprintf('<%s%s>', optional ? '?' : '', yyjson_get_str(typeKey)));
				if (!pipe) ff.out('\x1b[m');
				ff.putchar('\n');
				const defaultKey = yyjson_obj_get(argObj, 'default');
				if (defaultKey) {
					if (ffStrEqualsIgnCase(yyjson_get_str(typeKey)!, 'structure')) ff.out(sprintf('%10s: %s\n', 'Default', FASTFETCH_DATATEXT_STRUCTURE));
					else if (yyjson_is_bool(defaultKey)) ff.out(sprintf('%10s: %s\n', 'Default', yyjson_get_bool(defaultKey) ? 'true' : 'false'));
					else if (yyjson_is_num(defaultKey)) ff.out(sprintf('%10s: %d\n', 'Default', yyjson_get_int(defaultKey)));
					else if (yyjson_is_str(defaultKey)) ff.out(sprintf('%10s: %s\n', 'Default', defaultKey.v));
					else ff.out(sprintf('%10s: Unknown\n', 'Default'));
				}
				const enumKey = yyjson_obj_get(argObj, 'enum');
				if (enumKey) {
					ff.out(sprintf('%10s:\n', 'Options'));
					for (const [optKey, optVal] of yyjson_obj_entries(enumKey)) ff.out(sprintf('%12s: %s\n', optKey.v, yyjson_get_str(optVal)));
				}
			} else ff.putchar('\n');
			const remarkKey = yyjson_obj_get(flagObj, 'remark');
			if (remarkKey) {
				if (yyjson_is_str(remarkKey)) ff.out(sprintf('%10s: %s\n', 'Remark', remarkKey.v));
				else if (yyjson_is_arr(remarkKey)) {
					yyjson_arr_items(remarkKey).forEach((remarkStr, idx) => {
						if (idx === 0) ff.out(sprintf('%10s: %s\n', 'Remark', yyjson_get_str(remarkStr)));
						else ff.out(sprintf('            %s\n', yyjson_get_str(remarkStr)));
					});
				}
			}
			return true;
		}
	}
	return false;
}

function printCommandHelp(ff: FF, command: string | null): void {
	if (command === null) printFullHelp(ff);
	else if (ffStrEqualsIgnCase(command, 'format-json')) printCommandFormatHelpJson(ff);
	else if (ffCharIsEnglishAlphabet(command[0]) && ffStrEndsWithIgnCase(command, '-format')) printCommandFormatHelp(ff, command);
	else if (!printSpecificCommandHelp(ff, command)) ff.err(sprintf("Error: No specific help for command '%s' provided\n", command));
}

async function listAvailablePresets(ff: FF, pretty: boolean): Promise<void> {
	const platform = ff.instance.state.platform;
	for (const path of platform.dataDirs) {
		ffStrbufAppendS(path, 'fastfetch/presets/');
		await ffListFilesRecursively(ff, path.chars, pretty);
	}
	if (platform.exePath.length) {
		const absolutePath = new FFstrbuf(platform.exePath.chars);
		absolutePath.chars = absolutePath.chars.slice(0, ffStrbufLastIndexC(absolutePath, '/') < absolutePath.length ? ffStrbufLastIndexC(absolutePath, '/') : absolutePath.length);
		ffStrbufAppendS(absolutePath, '/presets/');
		await ffListFilesRecursively(ff, absolutePath.chars, pretty);
	}
}
async function listAvailableLogos(ff: FF): Promise<void> {
	for (const path of ff.instance.state.platform.dataDirs) {
		ffStrbufAppendS(path, 'fastfetch/logos/');
		await ffListFilesRecursively(ff, path.chars, true);
	}
}
async function listConfigPaths(ff: FF): Promise<void> {
	for (const folder of ff.instance.state.platform.configDirs) {
		const length = folder.length + 'fastfetch'.length + 1;
		ffStrbufAppendS(folder, 'fastfetch/config.jsonc');
		const exists = await ffPathExists(ff, folder.chars, FF_PATHTYPE_FILE);
		ffStrbufSubstrBefore(folder, length);
		ff.out(sprintf('%s%s\n', folder.chars, exists ? ' (*)' : ''));
	}
}
function listDataPaths(ff: FF): void {
	for (const folder of ff.instance.state.platform.dataDirs) {
		ffStrbufAppendS(folder, 'fastfetch/');
		ff.out(folder.chars + '\n');
	}
}
function listModules(ff: FF, pretty: boolean): void {
	let count = 0;
	for (let i = 0; i <= 25; ++i) {
		for (const m of ffModuleInfos[i]) {
			++count;
			if (pretty) ff.out(sprintf('%d)%s%-14s: %s\n', count, count > 9 ? ' ' : '  ', m.name, m.description));
			else ff.out(sprintf('%s:%s\n', m.name, m.description));
		}
	}
}

// false when the file can not be opened (yyjson YYJSON_READ_ERROR_FILE_OPEN)
async function parseJsoncFile(ff: FF, data: FFdata, path: string | null, flg: number): Promise<boolean> {
	let text: string | null;
	if (path !== null) {
		text = await ff.guest.readFile(path);
		if (text === null) return false;
	} else text = await ff.guest.readStdin();
	const r = yyjsonRead(text, flg);
	if ('err' in r) {
		if (path !== null) {
			let row = 0, col = r.err.pos;
			const content = new FFstrbuf();
			if (await ffAppendFileBuffer(ff, path, content)) [row, col] = yyjsonLocatePos(content.chars, r.err.pos);
			ff.err(sprintf('Error: failed to parse JSON config file `%s` at (%u, %u): %s\n', path, row, col, r.err.msg));
		} else ff.err(sprintf('Error: failed to parse JSON from stdin at %u: %s\n', r.err.pos, r.err.msg));
		ff.exit(477);
	}
	data.configDoc = r.doc;
	const root = r.doc;
	if (!yyjson_is_obj(root)) {
		ff.err('JsonConfig Error: Invalid JSON config format. Root value must be an object');
		ff.exit(477);
	}
	const pkey: { key: YyjsonVal | null } = { key: null };
	let error: string | null = null, problematicModule: string | null = null;
	if ((error = ffOptionsParseLogoJsonConfig(ff, ff.instance.config.logo, root, pkey))) problematicModule = 'logo';
	else if ((error = ffOptionsParseGeneralJsonConfig(ff.instance.config.general, root, pkey))) problematicModule = 'general';
	else if ((error = await ffOptionsParseDisplayJsonConfig(ff, ff.instance.config.display, root, pkey))) problematicModule = 'display';
	if (error) {
		if (pkey.key) ff.err(sprintf('JsonConfig Error (%s.%s): %s\n', problematicModule, (pkey.key as { v: string }).v, error));
		else ff.err(sprintf('JsonConfig Error (%s): %s\n', problematicModule, error));
		ff.exit(477);
	}
	return true;
}

async function setupGenConfigPath(ff: FF, data: FFdata, filePath: string | null): Promise<void> {
	if (filePath === null) {
		const dirs = ff.instance.state.platform.configDirs;
		if (dirs.length === 0) {
			ff.err('Error: No config directory found to generate config file in. Use --gen-config <path> to specify a path\n');
			ff.exit(477);
		}
		ffStrbufSet(data.genConfigPath, dirs[0]);
		ffStrbufAppendS(data.genConfigPath, 'fastfetch/config.jsonc');
	} else ffStrbufSetS(data.genConfigPath, filePath);
}
async function generateConfigFile(ff: FF, data: FFdata, filePath: string | null): Promise<void> {
	if (data.resultDoc) {
		ff.err('Error: duplicated `--gen-config` or `--format json` flags found\n');
		ff.exit(477);
	}
	await setupGenConfigPath(ff, data, filePath);
	if (await ffPathExists(ff, data.genConfigPath.chars, FF_PATHTYPE_ANY)) {
		ff.err(sprintf('Error: file `%s` exists. Please remove it before generating a new one\n', data.genConfigPath.chars));
		ff.exit(477);
	}
	data.docType = FFDataResultDocType.CONFIG;
	data.resultDoc = yyjson_mut_doc_new();
}

async function optionParseConfigFile(ff: FF, data: FFdata, key: string, value: string | null): Promise<void> {
	if (data.configLoaded) {
		ff.err('Error: only one config file can be loaded\n');
		ff.exit(413);
	}
	data.configLoaded = true;
	if (value === null) {
		ff.err(sprintf('Error: usage: %s <config>\n', key));
		ff.exit(413);
	}
	if (value === '' || ffStrEqualsIgnCase(value, 'none')) return;
	if (value[0] === '-' && value.length === 1) { await parseJsoncFile(ff, data, null, 0); return; }
	const absolutePath = new FFstrbuf(value);
	const strictJson = ffStrbufEndsWithIgnCaseS(absolutePath, '.json');
	const jsonc = !strictJson && ffStrbufEndsWithIgnCaseS(absolutePath, '.jsonc');
	const json5 = !strictJson && !jsonc && ffStrbufEndsWithIgnCaseS(absolutePath, '.json5');
	const needExtension = !strictJson && !jsonc && !json5;
	if (needExtension) ffStrbufAppendS(absolutePath, '.jsonc');
	const flag = strictJson ? 0 : jsonc ? YYJSON_READ_ALLOW_COMMENTS | YYJSON_READ_ALLOW_TRAILING_COMMAS : YYJSON_READ_JSON5;
	if (await parseJsoncFile(ff, data, absolutePath.chars, flag)) return;
	const platform = ff.instance.state.platform;
	for (const path of platform.configDirs) {
		absolutePath.chars = path.chars + 'fastfetch/' + value + (needExtension ? '.jsonc' : '');
		if (await parseJsoncFile(ff, data, absolutePath.chars, flag)) return;
	}
	for (const path of platform.dataDirs) {
		absolutePath.chars = path.chars + 'fastfetch/presets/' + value + (needExtension ? '.jsonc' : '');
		if (await parseJsoncFile(ff, data, absolutePath.chars, flag)) return;
	}
	if (platform.exePath.length) {
		const lastSlash = ffStrbufLastIndexC(platform.exePath, '/') + 1;
		absolutePath.chars = platform.exePath.chars.slice(0, lastSlash) + value + (needExtension ? '.jsonc' : '');
		if (await parseJsoncFile(ff, data, absolutePath.chars, flag)) return;
		absolutePath.chars = platform.exePath.chars.slice(0, lastSlash) + 'presets/' + value + (needExtension ? '.jsonc' : '');
		if (await parseJsoncFile(ff, data, absolutePath.chars, flag)) return;
	}
	ff.err(sprintf("Error: couldn't find config: %s\n", value));
	ff.exit(414);
}

function printVersion(ff: FF): void {
	const r = ffVersionResult;
	ff.out(sprintf('%s %s%s%s (%s)\n', r.projectName, r.version, r.versionTweak, r.debugMode ? '-debug' : '', r.architecture));
}
function enableJsonOutput(ff: FF, data: FFdata): void {
	if (data.resultDoc) {
		ff.err('Error: duplicated `--gen-config` or `--format json` flags found\n');
		ff.exit(477);
	}
	data.resultDoc = yyjson_mut_doc_new();
	data.docType = FFDataResultDocType.JSON;
	yyjson_mut_doc_set_root(data.resultDoc, yyjson_mut_arr());
}
async function genConfigCommon(ff: FF, data: FFdata, value: string | null): Promise<void> {
	if (ff.guest.env.NO_COLOR === undefined && ffIsTerminal(ff, 1) && ffIsTerminal(ff, 0)) {
		data.genConfigInteractive = true;
		await setupGenConfigPath(ff, data, value);
	} else await generateConfigFile(ff, data, value);
}

// argv entries parseCommand consumed (key[0] = '\0', value[0] = '\0')
type Args = (string | null)[];

async function parseCommand(ff: FF, data: FFdata, args: Args, ki: number, vi: number): Promise<void> {
	const key = args[ki]!, value = vi >= 0 ? args[vi] : null;
	const eq = (s: string) => ffStrEqualsIgnCase(key, s);
	if (eq('-h') || eq('--help')) { printCommandHelp(ff, value); ff.exit(0); }
	else if (eq('--help-raw')) { ff.out(FASTFETCH_DATATEXT_JSON_HELP + '\n'); ff.exit(0); }
	else if (eq('-v') || eq('--version')) { printVersion(ff); ff.exit(0); }
	else if (eq('--version-raw')) { ff.out(ffVersionResult.version + '\n'); ff.exit(0); }
	else if (ffStrStartsWithIgnCase(key, '--print-')) {
		const subkey = key.slice('--print-'.length);
		if (ffStrEndsWithIgnCase(subkey, 'structure')) ff.out(FASTFETCH_DATATEXT_STRUCTURE + '\n');
		else if (ffStrEqualsIgnCase(subkey, 'logos')) await ffLogoBuiltinPrint(ff);
		else {
			ff.err(sprintf('Error: unsupported print option: %s\n', key));
			ff.exit(415);
		}
		ff.exit(0);
	} else if (ffStrStartsWithIgnCase(key, '--list-')) {
		const subkey = key.slice('--list-'.length);
		const sub = (s: string) => ffStrEqualsIgnCase(subkey, s);
		if (sub('modules')) listModules(ff, value === null || !ffStrEqualsIgnCase(value, 'autocompletion'));
		else if (sub('presets')) await listAvailablePresets(ff, value === null || !ffStrEqualsIgnCase(value, 'autocompletion'));
		else if (sub('config-paths')) await listConfigPaths(ff);
		else if (sub('data-paths')) listDataPaths(ff);
		else if (sub('features')) ffListFeatures(ff);
		else if (sub('logos')) {
			if (value !== null) {
				if (ffStrEqualsIgnCase(value, 'autocompletion')) ffLogoBuiltinListAutocompletion(ff);
				else if (ffStrEqualsIgnCase(value, 'builtin')) ffLogoBuiltinList(ff);
				else if (ffStrEqualsIgnCase(value, 'custom')) await listAvailableLogos(ff);
				else {
					ff.err(sprintf('Error: unsupported logo type: %s\n', value));
					ff.exit(415);
				}
			} else {
				ff.out('Builtin logos:\n');
				ffLogoBuiltinList(ff);
				ff.out('\nCustom logos:\n');
				await listAvailableLogos(ff);
			}
		} else {
			ff.err(sprintf('Error: unsupported list option: %s\n', key));
			ff.exit(415);
		}
		ff.exit(0);
	} else if (eq('--gen-config')) await genConfigCommon(ff, data, value);
	else if (eq('-c') || eq('--config')) await optionParseConfigFile(ff, data, key, value);
	else if (eq('-j') || eq('--json')) { if (ffOptionParseBoolean(value)) enableJsonOutput(ff, data); }
	else if (eq('--format')) { if (ffOptionParseEnum(ff, key, value, [['default', 0], ['json', 1]])) enableJsonOutput(ff, data); }
	else if (eq('--dynamic-interval')) ff.instance.state.dynamicInterval = ffOptionParseUInt32(ff, key, value);
	else if (eq('-w') || eq('--watch')) ff.instance.state.dynamicInterval = value === null ? 1000 : (ffOptionParseUInt32(ff, key, value) * 1000) >>> 0;
	else return;
	args[ki] = '';
	if (vi >= 0) args[vi] = '';
}

async function parseOption(ff: FF, data: FFdata, args: Args, ki: number, vi: number): Promise<void> {
	const key = args[ki]!, value = vi >= 0 ? args[vi] : null;
	if (ffStrEqualsIgnCase(key, '-s') || ffStrEqualsIgnCase(key, '--structure')) ffOptionParseString(ff, key, value, data.structure);
	else if (ffOptionsParseGeneralCommandLine(ff, ff.instance.config.general, key, value) || ffOptionsParseLogoCommandLine(ff, ff.instance.config.logo, key, value) ||
		await ffOptionsParseDisplayCommandLine(ff, ff.instance.config.display, key, value) || ffParseModuleOptions(ff, key, value)) { /* parsed */ }
	else if (ffStrEqualsIgnCase(key, '--structure-disabled')) ffOptionParseString(ff, key, value, data.structureDisabled);
	else {
		ff.err(sprintf('Error: unknown option: %s\n', key));
		ff.exit(400);
	}
}

async function parseConfigFiles(ff: FF, data: FFdata): Promise<void> {
	if (data.genConfigPath.length === 0) {
		for (const dir of ff.instance.state.platform.configDirs) {
			if (await parseJsoncFile(ff, data, dir.chars + 'fastfetch/config.jsonc', YYJSON_READ_ALLOW_COMMENTS | YYJSON_READ_ALLOW_TRAILING_COMMAS)) return;
			if (await parseJsoncFile(ff, data, dir.chars + 'fastfetch/config.json5', YYJSON_READ_JSON5)) return;
		}
	}
}

const isNegativeNumber = (s: string): boolean => s[0] === '-' && (isdigit(s[1]) || (s[1] === '.' && isdigit(s[2])));

async function parseArguments(ff: FF, data: FFdata, args: Args, parser: (ff: FF, data: FFdata, args: Args, ki: number, vi: number) => Promise<void>): Promise<void> {
	for (let i = 0; i < args.length; i++) {
		const key = args[i]!;
		if (key === '') continue;
		if (key[0] !== '-') {
			ff.err(sprintf('Error: invalid option: %s. An option must start with `-`\n', key));
			ff.exit(400);
		}
		const next = args[i + 1];
		if (i === args.length - 1 || (next![0] === '-' && next!.length > 1 && !ffStrEqualsIgnCase(key, '--separator-string') && !isNegativeNumber(next!))) {
			await parser(ff, data, args, i, -1);
		} else {
			await parser(ff, data, args, i, i + 1);
			++i;
		}
	}
}

async function run(ff: FF, data: FFdata): Promise<void> {
	const useJsonConfig = data.structure.length === 0 && data.configDoc !== null;
	if (useJsonConfig) await ffPrintJsonConfig(ff, data, true);
	else {
		if (data.structure.length === 0) ffStrbufAppendS(data.structure, FASTFETCH_DATATEXT_STRUCTURE);
		await ffPrepareCommandOption(ff, data);
	}
	ffStart(ff);
	if (!data.resultDoc) await ffLogoPrint(ff);
	for (;;) {
		if (useJsonConfig) await ffPrintJsonConfig(ff, data, false);
		else await ffPrintCommandOption(ff, data);
		const state = ff.instance.state;
		if (state.dynamicInterval > 0) {
			ffLogoPrintRemaining(ff);
			ff.out('\x1b[J');
			ff.fflush();
			await ffTimeSleep(ff, state.dynamicInterval);
			ff.out('\x1b[H');
			state.keysHeight = 0;
			ffCacheInvalidateAll(ff);
			if (await ffSpinTick(ff)) await ffLogoPrint(ff);
		} else break;
		if (useJsonConfig) await ffPrintJsonConfig(ff, data, true);
		else await ffPrepareCommandOption(ff, data);
	}
	if (data.resultDoc) {
		const text = yyjsonMutWrite(data.resultDoc.root, { spaces: 2, newline: true });
		if (text !== null) ff.out(text);
	} else {
		if (ff.instance.config.logo.printRemaining) ffLogoPrintRemaining(ff);
		ffFinish(ff);
	}
}

async function writeConfigFile(ff: FF, data: FFdata): Promise<void> {
	const filename = data.genConfigPath;
	const doc = data.resultDoc!;
	const root = yyjson_mut_obj();
	yyjson_mut_doc_set_root(doc, root);
	yyjson_mut_obj_add_str(doc, root, '$schema', 'https://github.com/fastfetch-cli/fastfetch/raw/master/doc/json_schema.json');
	const logo = ff.instance.config.logo;
	if (data.docType === FFDataResultDocType.CONFIG_FULL) {
		ffOptionsGenerateLogoJsonConfig(data, logo);
		ffOptionsGenerateDisplayJsonConfig(data, ff.instance.config.display);
		ffOptionsGenerateGeneralJsonConfig(data, ff.instance.config.general);
	} else if (data.genConfigInteractive) {
		if (logo.type === FFLogoType.NONE) yyjson_mut_obj_add_null(doc, root, 'logo');
		else if (logo.type === FFLogoType.SMALL && logo.position === FFLogoPosition.LEFT) yyjson_mut_obj_add_str(doc, root, 'logo', 'small');
		else if (logo.position !== FFLogoPosition.LEFT || logo.type === FFLogoType.SMALL) {
			const l = yyjson_mut_obj();
			if (logo.type === FFLogoType.SMALL) yyjson_mut_obj_add_str(doc, l, 'type', 'small');
			if (logo.position !== FFLogoPosition.LEFT) yyjson_mut_obj_add_str(doc, l, 'position', ffLogoPositionToString(logo.position));
			yyjson_mut_obj_add_val(doc, root, 'logo', l);
		}
	}
	await ffMigrateCommandOptionToJsonc(ff, data);
	const text = yyjsonMutWrite(root, { spaces: 2, newline: true });
	if (ffStrbufEqualS(filename, '-')) { if (text !== null) ff.out(text); }
	else {
		if (text === null) { ff.out('Error: failed to generate config file\n'); ff.exit(1); }
		if (await ffWriteFileData(ff, filename.chars, text)) {
			ff.out(sprintf('\xe2\x9c\x93 Configuration file generated: `%s`\n* Tip: Use a JSON schema-aware editor for better editing experience\n* Documentation: https://github.com/fastfetch-cli/fastfetch/wiki/Configuration\n', filename.chars));
		} else {
			ff.out(sprintf('Error: failed to write file in `%s`\n', filename.chars));
			ff.exit(1);
		}
	}
}

async function main(ff: FF, argv: readonly string[]): Promise<number> {
	await ffInitInstance(ff);
	const data: FFdata = { configDoc: null, resultDoc: null, structure: new FFstrbuf(), structureDisabled: new FFstrbuf(), genConfigPath: new FFstrbuf(), docType: FFDataResultDocType.DEFAULT, configLoaded: false, genConfigInteractive: false };
	const args: Args = [...argv];
	await parseArguments(ff, data, args, parseCommand);
	if (ff.instance.state.dynamicInterval && data.resultDoc) {
		ff.err('Error: --dynamic-interval cannot be used with --json\n');
		ff.exit(400);
	}
	if (!data.configLoaded && ff.guest.env.NO_CONFIG === undefined) await parseConfigFiles(ff, data);
	await parseArguments(ff, data, args, parseOption);
	if (data.genConfigPath.length === 0) await run(ff, data);
	else {
		if (data.structure.length === 0) ffStrbufSetS(data.structure, FASTFETCH_DATATEXT_STRUCTURE);
		if (data.genConfigInteractive && !(await ffGenConfigInteractive(ff, data))) return 0;
		await writeConfigFile(ff, data);
	}
	return 0;
}

// fastfetch ARGV (without argv[0]) as one process. INTERRUPT resolves with a
// signal number for SIGINT, SIGTERM or SIGQUIT: before ffStart installs
// exitSignalHandler the default action kills the process; after it, the
// handler resets the console and exits with 0 (stdio flushed by exit ()).
export async function ffRun(argv: readonly string[], guest: Guest, onChunk?: (chunk: OutChunk) => void, interrupt?: Promise<number>): Promise<InvocationResult> {
	const ff = new FF(guest);
	ff.onChunk = onChunk;
	let status: number;
	let killed = 0;
	const body = (async () => {
		try { return await main(ff, argv); } catch (error) {
			if (!(error instanceof FFExit)) throw error;
			return error.status;
		}
	})();
	const raced = interrupt ? await Promise.race([body.then(s => ({ s })), interrupt.then(n => ({ n }))]) : { s: await body };
	if ('n' in raced) {
		ff.onChunk = undefined;
		if (ff.statics.get(ffSignalsInstalled)) {
			ff.onChunk = onChunk;
			try { ffSignal(ff); } catch (error) { if (!(error instanceof FFExit)) throw error; }
			status = 0;
		} else { killed = raced.n; status = 0; }
		// the process is gone: nothing it still does is written
		const finished = ff.finish(status);
		ff.onChunk = undefined;
		return { stdout: ff.stdoutText(), stderr: ff.stderrText(), code: killed ? -killed : finished, chunks: ff.chunks };
	}
	status = raced.s;
	const code = ff.finish(status);
	return { stdout: ff.stdoutText(), stderr: ff.stderrText(), code, chunks: ff.chunks };
}
export { FF };
