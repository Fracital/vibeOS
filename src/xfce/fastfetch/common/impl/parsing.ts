// fastfetch 2.71.0 src/common/parsing.h and src/common/impl/parsing.c
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendS, ffStrbufAppendUInt, ffStrbufIgnCaseEqual } from '../FFstrbuf';

export interface FFVersion { major: number; minor: number; patch: number }
export const FF_VERSION_INIT = (): FFVersion => ({ major: 0, minor: 0, patch: 0 });
export function ffParseSemver(buffer: FFstrbuf, major: FFstrbuf, minor: FFstrbuf, patch: FFstrbuf): void {
	if (major.length > 0) ffStrbufAppend(buffer, major);
	else if (minor.length > 0 || patch.length > 0) ffStrbufAppendC(buffer, '1');
	if (minor.length === 0 && patch.length === 0) return;
	ffStrbufAppendC(buffer, '.');
	if (minor.length > 0) ffStrbufAppend(buffer, minor);
	else if (patch.length > 0) ffStrbufAppendC(buffer, '0');
	if (patch.length === 0) return;
	ffStrbufAppendC(buffer, '.');
	ffStrbufAppend(buffer, patch);
}
export function ffVersionCompare(a: FFVersion, b: FFVersion): number {
	if (a.major !== b.major) return a.major > b.major ? 1 : -1;
	if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
	if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
	return 0;
}
export function ffVersionToPretty(v: FFVersion, pretty: FFstrbuf): void {
	if (v.major > 0 || v.minor > 0 || v.patch > 0) ffStrbufAppendUInt(pretty, v.major);
	if (v.minor > 0 || v.patch > 0) { ffStrbufAppendC(pretty, '.'); ffStrbufAppendUInt(pretty, v.minor); }
	if (v.patch > 0) { ffStrbufAppendC(pretty, '.'); ffStrbufAppendUInt(pretty, v.patch); }
}
export function ffParseGTK(buffer: FFstrbuf, gtk2: FFstrbuf, gtk3: FFstrbuf, gtk4: FFstrbuf): void {
	const eq = ffStrbufIgnCaseEqual;
	const a = (x: FFstrbuf, tag: string) => { ffStrbufAppend(buffer, x); ffStrbufAppendS(buffer, tag); };
	if (gtk2.length > 0 && gtk3.length > 0 && gtk4.length > 0) {
		if (eq(gtk2, gtk3) && eq(gtk2, gtk4)) a(gtk4, ' [GTK2/3/4]');
		else if (eq(gtk2, gtk3)) { a(gtk3, ' [GTK2/3], '); a(gtk4, ' [GTK4]'); }
		else if (eq(gtk3, gtk4)) { a(gtk2, ' [GTK2], '); a(gtk4, ' [GTK3/4]'); }
		else { a(gtk2, ' [GTK2], '); a(gtk3, ' [GTK3], '); a(gtk4, ' [GTK4]'); }
	} else if (gtk2.length > 0 && gtk3.length > 0) {
		if (eq(gtk2, gtk3)) a(gtk3, ' [GTK2/3]');
		else { a(gtk2, ' [GTK2], '); a(gtk3, ' [GTK3]'); }
	} else if (gtk2.length > 0 && gtk4.length > 0) {
		if (eq(gtk2, gtk4)) a(gtk4, ' [GTK2/4]');
		else { a(gtk2, ' [GTK2], '); a(gtk4, ' [GTK4]'); }
	} else if (gtk3.length > 0 && gtk4.length > 0) {
		if (eq(gtk3, gtk4)) a(gtk4, ' [GTK3/4]');
		else { a(gtk3, ' [GTK3], '); a(gtk4, ' [GTK4]'); }
	} else if (gtk2.length > 0) a(gtk2, ' [GTK2]');
	else if (gtk3.length > 0) a(gtk3, ' [GTK3]');
	else if (gtk4.length > 0) a(gtk4, ' [GTK4]');
}
