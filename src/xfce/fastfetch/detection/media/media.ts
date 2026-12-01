// fastfetch 2.71.0 src/detection/media/media.h and media.c. The run-wide cover
// file tracking is only used when saveCover is set; Media and Player pass
// false, so it is not modelled.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffCacheGet } from '../../common/impl/FFcache';
import { ffDetectMediaImpl } from './media_linux';

export interface FFMediaResult {
	error: FFstrbuf; playerId: FFstrbuf; player: FFstrbuf; song: FFstrbuf; artist: FFstrbuf; album: FFstrbuf; url: FFstrbuf; status: FFstrbuf; cover: FFstrbuf;
	length: number; position: number; removeCoverAfterUse: boolean;
}

export function ffDetectMedia(ff: FF, saveCover: boolean): Promise<FFMediaResult> {
	return ffCacheGet(ff, 'media', async () => {
		const s = () => new FFstrbuf();
		const result: FFMediaResult = {
			error: s(), playerId: s(), player: s(), song: s(), artist: s(), album: s(), url: s(), status: s(), cover: s(),
			length: 0, position: 0, removeCoverAfterUse: false,
		};
		await ffDetectMediaImpl(ff, result, saveCover);
		if (result.song.length === 0 && result.error.length === 0) ffStrbufAppendS(result.error, 'No media found');
		ffStrbufTrimRightSpace(result.song);
		ffStrbufTrimRightSpace(result.artist);
		ffStrbufTrimRightSpace(result.album);
		ffStrbufTrimRightSpace(result.player);
		return result;
	});
}
