// fastfetch 2.71.0 src/detection/media/media_linux.c. FF_HAVE_DBUS is 0, so the
// MPRIS/DBus path is compiled out (#else) and the detector records the
// "compiled without DBus" error.
import type { FF } from '../../common/ff';
import { ffStrbufAppendS } from '../../common/FFstrbuf';
import type { FFMediaResult } from './media';

export function ffDetectMediaImpl(_ff: FF, media: FFMediaResult, _saveCover: boolean): Promise<void> {
	ffStrbufAppendS(media.error, 'Fastfetch was compiled without DBus support');
	return Promise.resolve();
}
