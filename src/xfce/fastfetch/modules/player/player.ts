// fastfetch 2.71.0 src/modules/player/player.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendS, ffStrbufFirstIndexC, ffStrbufIgnCaseEqualS, ffStrbufStartsWithS, ffStrbufSubstrBeforeFirstC, ffStrbufSubstrBeforeLastC } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { toupper } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_str, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectMedia } from '../../detection/media/media';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFPlayerOptions { moduleArgs: FFModuleArgs }

async function ffPrintPlayer(ff: FF, options: FFPlayerOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffPlayerModuleInfo);
	const media = await ffDetectMedia(ff, false);
	if (media.error.length > 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', media.error.chars); return false; }
	if (media.player.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No media player detected'); return false; }
	const playerPretty = new FFstrbuf();
	if (media.url.length > 0) {
		if (ffStrbufIgnCaseEqualS(media.playerId, 'spotify') || ffStrbufIgnCaseEqualS(media.playerId, 'vlc')) { /* not a website */ }
		else if (ffStrbufStartsWithS(media.url, 'https://www.')) ffStrbufAppendS(playerPretty, media.url.chars.slice(12));
		else if (ffStrbufStartsWithS(media.url, 'http://www.')) ffStrbufAppendS(playerPretty, media.url.chars.slice(11));
		else if (ffStrbufStartsWithS(media.url, 'https://')) ffStrbufAppendS(playerPretty, media.url.chars.slice(8));
		else if (ffStrbufStartsWithS(media.url, 'http://')) ffStrbufAppendS(playerPretty, media.url.chars.slice(7));
	}
	if (playerPretty.length > 0) { ffStrbufSubstrBeforeFirstC(playerPretty, '/'); ffStrbufSubstrBeforeLastC(playerPretty, '.'); }
	const playerPrettyIsCustom = playerPretty.length > 0;
	if (playerPrettyIsCustom && ffStrbufFirstIndexC(playerPretty, '.') === playerPretty.length) playerPretty.chars = toupper(playerPretty.chars[0]) + playerPretty.chars.slice(1);
	if (playerPrettyIsCustom) ffStrbufAppendS(playerPretty, ' (');
	ffStrbufAppend(playerPretty, media.player);
	if (playerPrettyIsCustom) ffStrbufAppendC(playerPretty, ')');
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufPutTo(ff, playerPretty);
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(playerPretty, 'player'), FF_ARG.sb(media.player, 'name'), FF_ARG.sb(media.playerId, 'id'), FF_ARG.sb(media.url, 'url'),
		]);
	}
	return true;
}

function ffParsePlayerJsonObject(ff: FF, options: FFPlayerOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffPlayerModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGeneratePlayerJsonResult(_ff: FF, _options: FFPlayerOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	yyjson_mut_obj_add_str(doc, module, 'error', 'Player module is an alias of Media module');
	return Promise.resolve(false);
}

export const ffPlayerModuleInfo = defineModule<FFPlayerOptions>('Player', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Player')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParsePlayerJsonObject,
	printModule: ffPrintPlayer,
	generateJsonResult: ffGeneratePlayerJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
