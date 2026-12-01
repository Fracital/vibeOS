// fastfetch 2.71.0 src/detection/lm/lm.h and lm_linux.c (Linux; ENABLE_DBUS
// and ENABLE_ZLIB are OFF).
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufAppendUInt, ffStrbufClear, ffStrbufSet, ffStrbufSetS, ffStrbufSetStatic, ffStrbufStartsWithIgnCaseS, ffStrbufStartsWithS, ffStrbufSubstrAfterFirstC, ffStrbufSubstrAfterFirstS, ffStrbufSubstrBeforeFirstC, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffParsePropFileValue } from '../../common/impl/properties';
import { ffProcessAppendStdErr, ffProcessAppendStdOut } from '../../common/impl/processing_linux';
import { ffReadFileData, DT_DIR } from '../../common/impl/io_unix';
import { ffCharIsDigit, ffStrEqualsIgnCase } from '../../common/strutil';
import { strtol } from '../../common/libc';

export interface FFLMResult { service: FFstrbuf; prettyName: FFstrbuf; version: FFstrbuf }

async function getGdmVersion(ff: FF, version: FFstrbuf): Promise<string | null> {
	let error = await ffProcessAppendStdOut(ff, version, ['gdm3', '--version']);
	if (error || version.length === 0) {
		error = await ffProcessAppendStdOut(ff, version, ['gdm', '--version']);
		if (error || version.length === 0) return 'Failed to get GDM version';
	}
	// GDM 44.1
	ffStrbufSubstrAfterFirstC(version, ' ');
	return null;
}

async function getSshdVersion(ff: FF, version: FFstrbuf): Promise<string | null> {
	const error = await ffProcessAppendStdErr(ff, version, ['sshd', '-V']);
	if (error) return error;
	// OpenSSH_9.0p1, OpenSSL 3.0.9 30 May 2023...
	ffStrbufSubstrBeforeFirstC(version, ',');
	ffStrbufSubstrAfterFirstC(version, '_');
	return null;
}

const getSddmVersion = (_version: FFstrbuf): string => 'Fastfetch is built without libz support';

async function getXfwmVersion(ff: FF, version: FFstrbuf): Promise<string | null> {
	const error = await ffProcessAppendStdOut(ff, version, ['xfwm4', '--version']);
	if (error) return error;
	// This is xfwm4 version 4.18.0 (revision 7e7473c5b) for Xfce 4.18...
	ffStrbufSubstrAfterFirstS(version, 'version ');
	ffStrbufSubstrBeforeFirstC(version, ' ');
	return null;
}

async function getLightdmVersion(ff: FF, version: FFstrbuf): Promise<string | null> {
	const error = await ffProcessAppendStdErr(ff, version, ['lightdm', '--version']);
	if (error) return error;
	// lightdm 1.30.0
	ffStrbufSubstrAfterFirstC(version, ' ');
	ffStrbufTrimRight(version, '\n');
	return null;
}

const FF_SYSTEMD_SESSIONS_PATH = '/run/systemd/sessions/';
const FF_SYSTEMD_USERS_PATH = '/run/systemd/users/';

async function detectBySystemdPrivate(ff: FF, result: FFLMResult): Promise<string | null> {
	const path = new FFstrbuf();
	const sessionId = new FFstrbuf(ff.guest.env.XDG_SESSION_ID ?? '');
	if (sessionId.length === 0) {
		// $XDG_SESSION_ID unset on a misconfigured system: systemd's private user state
		ffStrbufAppendS(path, FF_SYSTEMD_USERS_PATH);
		ffStrbufAppendUInt(path, ff.instance.state.platform.uid);
		if (!(await ffParsePropFileValue(ff, path.chars, 'DISPLAY=', sessionId))) return 'Failed to get $XDG_SESSION_ID';
	}
	ffStrbufClear(path);
	ffStrbufAppendS(path, FF_SYSTEMD_SESSIONS_PATH + sessionId.chars);
	// private data of systemd
	if (!(await ffParsePropFileValue(ff, path.chars, 'SERVICE=', result.service))) return 'Failed to parse ' + FF_SYSTEMD_SESSIONS_PATH + '$XDG_SESSION_ID';
	return null;
}

const LMS: Record<string, string[]> = { a: ['atrium'], c: ['cdm'], e: ['entrance'], g: ['gdm', 'gdm3', 'greetd'], l: ['lemurs', 'lightdm', 'lxdm', 'ly'], p: ['plasmalogin'], s: ['sddm', 'slim'], t: ['tbsm'], x: ['xdm', 'xenodm'] };
function testLms(psName: string): string | null {
	for (const lm of LMS[psName[0]] ?? []) if (ffStrEqualsIgnCase(psName, lm)) return lm;
	return null;
}

async function detectByProcesses(ff: FF, result: FFLMResult): Promise<string | null> {
	const entries = await ff.guest.readDir('/proc');
	if (entries === null) return 'opendir("/proc") failed';
	for (const dirent of entries) {
		// pid folders only; this scan takes d_type DT_DIR alone, not DT_UNKNOWN
		if (dirent.type !== DT_DIR || !ffCharIsDigit(dirent.name[0])) continue;
		// login managers run as root: no loginuid
		const loginuid = await ffReadFileData(ff, '/proc/' + dirent.name + '/loginuid', 32 - 1);
		if (loginuid === null || loginuid.length <= 0) continue;
		// (long) (uint32_t) -1 on wasm32's 32-bit long is -1
		if (strtol(loginuid.split('\0')[0])[0] !== -1) continue;
		let comm = await ffReadFileData(ff, '/proc/' + dirent.name + '/comm', 256 - 1);
		if (comm === null || comm.length <= 0) continue;
		if (comm[comm.length - 1] === '\n') comm = comm.slice(0, -1);
		const lm = testLms(comm.split('\0')[0]);
		if (lm) {
			ffStrbufSetS(result.service, lm);
			break;
		}
	}
	if (result.service.length === 0) return 'Failed to detect login manager by processes';
	return null;
}

const PRETTY: Record<string, [string, string][]> = {
	a: [['atrium', 'Atrium']], c: [['cdm', 'CDM']], e: [['entrance', 'Entrance']], l: [['lemurs', 'Lemurs'], ['lightdm', 'LightDM'], ['lxdm', 'LXDM'], ['ly', 'Ly']],
	p: [['plasmalogin', 'Plasma Login']], s: [['sddm', 'SDDM'], ['slim', 'SLiM']], t: [['tbsm', 'TBSM']], x: [['xdm', 'XDM'], ['xenodm', 'Xenodm']],
};

export async function ffDetectLM(ff: FF, result: FFLMResult): Promise<string | null> {
	let error: string | null = await detectBySystemdPrivate(ff, result);
	if (error !== null) error = await detectByProcesses(ff, result);
	if (error !== null) return error;
	const first = result.service.chars[0] ?? '\0';
	if (first === 'g') {
		if (ffStrbufStartsWithIgnCaseS(result.service, 'gdm')) ffStrbufSetStatic(result.prettyName, 'GDM');
		else if (ffStrEqualsIgnCase(result.service.chars, 'greetd')) ffStrbufSetStatic(result.prettyName, 'greetd');
	} else {
		for (const [svc, pretty] of PRETTY[first] ?? []) if (ffStrEqualsIgnCase(result.service.chars, svc)) { ffStrbufSetStatic(result.prettyName, pretty); break; }
	}
	if (result.prettyName.length === 0) ffStrbufSet(result.prettyName, result.service);
	if (ff.instance.config.general.detectVersion) {
		if (ffStrbufStartsWithS(result.service, 'gdm')) await getGdmVersion(ff, result.version);
		else if (ffStrbufStartsWithS(result.service, 'sddm')) getSddmVersion(result.version);
		else if (ffStrbufStartsWithS(result.service, 'xfwm')) await getXfwmVersion(ff, result.version);
		else if (ffStrbufStartsWithS(result.service, 'lightdm')) await getLightdmVersion(ff, result.version);
		else if (ffStrbufStartsWithS(result.service, 'sshd')) await getSshdVersion(ff, result.version);
	}
	return null;
}
