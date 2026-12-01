// fastfetch 2.71.0 src/modules/media/media.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS, ffStrbufClear, ffStrbufRemoveIgnCaseEndS, ffStrbufRemoveStrings, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, type FFPercentageModuleConfig, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { tolower } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_null, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectMedia, type FFMediaResult } from '../../detection/media/media';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFMediaOptions { moduleArgs: FFModuleArgs; percent: FFPercentageModuleConfig }

function shouldIgnoreChar(c: string): boolean { return c === ' ' || c === '\t' || c === '-' || c === '.'; }
function artistInSongTitle(song: FFstrbuf, artist: FFstrbuf): boolean {
	let ai = 0, si = 0;
	for (;;) {
		while (si < song.length && shouldIgnoreChar(song.chars[si])) ++si;
		while (ai < artist.length && shouldIgnoreChar(artist.chars[ai])) ++ai;
		if (ai >= artist.length) return true;
		if (si >= song.length) return false;
		if (tolower(song.chars[si]) !== tolower(artist.chars[ai])) return false;
		++ai; ++si;
	}
}
function appendProgress(buffer: FFstrbuf, media: FFMediaResult): void {
	const sLen = Math.floor(media.length / 1000), sPos = Math.floor(media.position / 1000);
	if (sLen > 60 * 60) ffStrbufAppendF(buffer, '%02u:%02u:%02u / %02u:%02u:%02u', Math.floor(sPos / 3600), Math.floor((sPos % 3600) / 60), sPos % 60, Math.floor(sLen / 3600), Math.floor((sLen % 3600) / 60), sLen % 60);
	else ffStrbufAppendF(buffer, '%02u:%02u / %02u:%02u', Math.floor(sPos / 60), sPos % 60, Math.floor(sLen / 60), sLen % 60);
}
const REMOVE_STRINGS = ['(Official Music Video)', '(Official Video)', '(Music Video)', '(Official HD Video)', '[Official Music Video]', '[Official Video]', '[Music Video]', '[Official HD Video]', '| Official Music Video', '| Official Video', '| Music Video', '| Official HD Video', '[Official Audio]', '[Audio]', '(Audio)', '| Official Audio', '| Audio', '| OFFICIAL AUDIO', '(Lyric Video)', '(Official Lyric Video)', '(Lyrics)', '[Lyric Video]', '[Official Lyric Video]', '[Lyrics]', '| Lyric Video', '| Official Lyric Video', '| Lyrics'];

async function ffPrintMedia(ff: FF, options: FFMediaOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffMediaModuleInfo);
	const media = await ffDetectMedia(ff, false);
	if (media.error.length > 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', media.error.chars); return false; }
	const songPretty = new FFstrbuf(media.song.chars);
	ffStrbufRemoveStrings(songPretty, REMOVE_STRINGS);
	ffStrbufTrimRight(songPretty, ' ');
	if (songPretty.length === 0) ffStrbufAppend(songPretty, media.song);
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;
	if (options.moduleArgs.outputFormat.length === 0) {
		const artistPretty = new FFstrbuf(media.artist.chars);
		ffStrbufRemoveIgnCaseEndS(artistPretty, ' - Topic');
		ffStrbufRemoveIgnCaseEndS(artistPretty, 'VEVO');
		ffStrbufTrimRight(artistPretty, ' ');
		if (artistInSongTitle(songPretty, artistPretty)) ffStrbufClear(artistPretty);
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		if (artistPretty.length > 0) { ffStrbufWriteTo(ff, artistPretty); ff.out(' - '); }
		if (media.length > 0) {
			if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) { ffStrbufAppendS(songPretty, ' - '); appendProgress(songPretty, media); }
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) { ffStrbufAppendC(songPretty, ' '); ffPercentAppendNum(ff, songPretty, media.position * 100.0 / media.length, options.percent, true, options.moduleArgs); }
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) { ffStrbufAppendC(songPretty, ' '); ffPercentAppendBar(ff, songPretty, media.position * 100.0 / media.length, options.percent, options.moduleArgs); }
		}
		if (media.status.length > 0) ffStrbufAppendF(songPretty, ' [%s]', media.status.chars);
		ffStrbufPutTo(ff, songPretty);
	} else {
		const progress = new FFstrbuf(), percentageNum = new FFstrbuf(), percentageBar = new FFstrbuf();
		if (media.length > 0) {
			if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) appendProgress(progress, media);
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, percentageNum, media.position * 100.0 / media.length, options.percent, false, options.moduleArgs);
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, percentageBar, media.position * 100.0 / media.length, options.percent, options.moduleArgs);
		}
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(songPretty, 'combined'), FF_ARG.sb(media.song, 'title'), FF_ARG.sb(media.artist, 'artist'), FF_ARG.sb(media.album, 'album'), FF_ARG.sb(media.status, 'status'),
			FF_ARG.sb(progress, 'progress'), FF_ARG.sb(percentageNum, 'progress-num'), FF_ARG.sb(percentageBar, 'progress-bar'), FF_ARG.sb(media.player, 'player-name'), FF_ARG.sb(media.playerId, 'player-id'), FF_ARG.sb(media.url, 'url'),
		]);
	}
	return true;
}

function ffParseMediaJsonObject(ff: FF, options: FFMediaOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffMediaModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateMediaJsonConfig(_ff: FF, options: FFMediaOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}
async function ffGenerateMediaJsonResult(ff: FF, _options: FFMediaOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const media = await ffDetectMedia(ff, false);
	if (media.error.length > 0) { yyjson_mut_obj_add_strbuf(doc, module, 'error', media.error); return false; }
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	const song = yyjson_mut_obj_add_obj(doc, obj, 'song');
	yyjson_mut_obj_add_strbuf(doc, song, 'name', media.song);
	yyjson_mut_obj_add_strbuf(doc, song, 'artist', media.artist);
	yyjson_mut_obj_add_strbuf(doc, song, 'album', media.album);
	yyjson_mut_obj_add_strbuf(doc, song, 'status', media.status);
	yyjson_mut_obj_add_uint(doc, song, 'length', media.length);
	yyjson_mut_obj_add_uint(doc, song, 'position', media.position);
	if (media.cover.length > 0) yyjson_mut_obj_add_strbuf(doc, song, 'cover', media.cover); else yyjson_mut_obj_add_null(doc, song, 'cover');
	const player = yyjson_mut_obj_add_obj(doc, obj, 'player');
	yyjson_mut_obj_add_strbuf(doc, player, 'name', media.player);
	yyjson_mut_obj_add_strbuf(doc, player, 'id', media.playerId);
	yyjson_mut_obj_add_strbuf(doc, player, 'url', media.url);
	return true;
}

export const ffMediaModuleInfo = defineModule<FFMediaOptions>('Media', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Media')), percent: { green: 100, yellow: 100, type: 0 } }),
	destroyOptions: () => {},
	parseJsonObject: ffParseMediaJsonObject,
	printModule: ffPrintMedia,
	generateJsonResult: ffGenerateMediaJsonResult,
	generateJsonConfig: ffGenerateMediaJsonConfig,
});
