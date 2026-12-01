// fastfetch 2.71.0 src/detection/os/os.h and os.c
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffCacheGet } from '../../common/impl/FFcache';
import { ffDetectOSImpl } from './os_linux';

export interface FFOSResult {
	name: FFstrbuf; prettyName: FFstrbuf; id: FFstrbuf; idLike: FFstrbuf; variant: FFstrbuf; variantID: FFstrbuf;
	version: FFstrbuf; versionID: FFstrbuf; codename: FFstrbuf; buildID: FFstrbuf;
}
export function ffDetectOS(ff: FF): Promise<FFOSResult> {
	return ffCacheGet(ff, 'os', async () => {
		const s = () => new FFstrbuf();
		const os: FFOSResult = { name: s(), prettyName: s(), id: s(), idLike: s(), variant: s(), variantID: s(), version: s(), versionID: s(), codename: s(), buildID: s() };
		await ffDetectOSImpl(ff, os);
		return os;
	});
}
