// fastfetch 2.71.0 src/detection/users/users.h and users_linux.c with the
// vibeOS patch: Emscripten's libc has no utmp database, so detectByUtmp
// returns nullptr with no users and the systemd state files are read.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufAppendUInt, ffStrbufClear, ffStrbufEqualS, ffStrbufInitMove, ffStrbufLines, ffStrbufSetStatic, ffStrbufSubstrBefore, ffStrbufToUInt, ffStrbufTrimLeft, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffParsePropFileValues } from '../../common/impl/properties';
import { DT_REG } from '../../common/impl/io_unix';
import type { FFUsersOptions } from '../../modules/users/users';

export interface FFUserResult { name: FFstrbuf; hostName: FFstrbuf; clientIp: FFstrbuf; sessionName: FFstrbuf; loginTime: number }

// ffStrbufSubstrBefore (&loginTime, loginTime.length - 3): the uint32_t index wraps below 3
const dropMicros = (sb: FFstrbuf): void => { ffStrbufSubstrBefore(sb, (sb.length - 3) >>> 0); };

async function detectUserBySystemd(ff: FF, pathUsers: FFstrbuf, users: FFUserResult[]): Promise<boolean> {
	const state = new FFstrbuf(), userName = new FFstrbuf(), loginTime = new FFstrbuf(), sessions = new FFstrbuf();
	if (!(await ffParsePropFileValues(ff, pathUsers.chars, [
		{ start: 'NAME=', buffer: userName }, { start: 'STATE=', buffer: state }, { start: 'REALTIME=', buffer: loginTime }, { start: 'ONLINE_SESSIONS=', buffer: sessions },
	])) || !ffStrbufEqualS(state, 'active')) return false;
	const user: FFUserResult = { name: new FFstrbuf(), hostName: new FFstrbuf(), sessionName: new FFstrbuf(), clientIp: new FFstrbuf(), loginTime: 0 };
	users.push(user);
	ffStrbufInitMove(user.name, userName);
	dropMicros(loginTime);
	user.loginTime = Number(ffStrbufToUInt(loginTime, 0));
	const pathSessions = new FFstrbuf('/run/systemd/sessions/');
	const pathSessionsBaseLen = pathSessions.length;
	const tty = new FFstrbuf(), remoteHost = new FFstrbuf(), service = new FFstrbuf();
	for (const token of ffStrbufLines(sessions, ' ')) {
		ffStrbufSubstrBefore(pathSessions, pathSessionsBaseLen);
		ffStrbufAppendS(pathSessions, token);
		ffStrbufClear(remoteHost);
		ffStrbufClear(service);
		ffStrbufClear(tty);
		ffStrbufClear(loginTime);
		if (await ffParsePropFileValues(ff, pathSessions.chars, [
			{ start: 'REMOTE_HOST=', buffer: remoteHost }, { start: 'TTY=', buffer: tty }, { start: 'SERVICE=', buffer: service }, { start: 'REALTIME=', buffer: loginTime },
		]) && !ffStrbufEqualS(service, 'systemd-user')) {
			if (remoteHost.length) {
				ffStrbufTrimRight(remoteHost, ']');
				ffStrbufTrimLeft(remoteHost, '[');
				ffStrbufInitMove(user.hostName, remoteHost);
			} else ffStrbufSetStatic(user.hostName, 'localhost');
			ffStrbufInitMove(user.sessionName, tty.length ? tty : service);
			if (loginTime.length) {
				dropMicros(loginTime);
				user.loginTime = Number(ffStrbufToUInt(loginTime, 0));
			}
			break;
		}
	}
	return true;
}

async function detectBySystemd(ff: FF, options: FFUsersOptions, users: FFUserResult[]): Promise<string | null> {
	const pathUsers = new FFstrbuf('/run/systemd/users/');
	if (options.myselfOnly) {
		ffStrbufAppendUInt(pathUsers, ff.instance.state.platform.uid);
		await detectUserBySystemd(ff, pathUsers, users);
	} else {
		const pathUsersBaseLen = pathUsers.length;
		const entries = await ff.guest.readDir(pathUsers.chars);
		if (!entries) return 'opendir("/run/systemd/users/") failed';
		for (const entry of entries) {
			if (entry.type !== DT_REG) continue;
			ffStrbufAppendS(pathUsers, entry.name);
			await detectUserBySystemd(ff, pathUsers, users);
			ffStrbufSubstrBefore(pathUsers, pathUsersBaseLen);
		}
	}
	return null;
}

export async function ffDetectUsers(ff: FF, options: FFUsersOptions, users: FFUserResult[]): Promise<string | null> {
	// detectByUtmp: the patch returns nullptr before setutxent ()
	if (users.length === 0) await detectBySystemd(ff, options, users);
	return null;
}
