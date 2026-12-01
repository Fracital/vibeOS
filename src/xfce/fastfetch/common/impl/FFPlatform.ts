// fastfetch 2.71.0 src/common/impl/FFPlatform.c and FFPlatform_unix.c (the
// __linux__ branches). getpwuid is musl's: the first /etc/passwd line with
// the uid. FASTFETCH_TARGET_DIR_ETC is "/etc" and FASTFETCH_TARGET_DIR_USR
// "/usr" (TARGET_DIR_ROOT empty), CMAKE_INSTALL_SYSCONFDIR "/etc".
import type { FF } from '../ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendS, ffStrbufEnsureEndsWithC, ffStrbufSetS, ffStrbufSetStatic, ffStrbufSubstrBeforeLastC, ffStrbufTrimSpace } from '../FFstrbuf';
import { ffStrSet } from '../strutil';
import { ffPathExists, ffRealpath, FF_PATHTYPE_DIRECTORY } from './io_unix';
import { ffVersionResult } from '../../detection/version/version';
import type { FFPlatform } from '../instance';

const FASTFETCH_TARGET_DIR_ETC = '/etc';
const FASTFETCH_TARGET_DIR_USR = '/usr';
const FASTFETCH_TARGET_DIR_INSTALL_SYSCONF = '/etc';

export interface Passwd { pw_name: string; pw_uid: number; pw_gid: number; pw_gecos: string; pw_dir: string; pw_shell: string }
export async function getpwuid(ff: FF, uid: number): Promise<Passwd | null> {
	const text = await ff.guest.readFile('/etc/passwd');
	if (text === null) return null;
	for (const line of text.split('\n')) {
		const f = line.split(':');
		if (f.length < 7) continue;
		if (Number(f[2]) === uid && /^\d+$/.test(f[2])) return { pw_name: f[0], pw_uid: uid, pw_gid: Number(f[3]), pw_gecos: f[4], pw_dir: f[5], pw_shell: f[6] };
	}
	return null;
}

export async function ffPlatformPathAddAbsolute(ff: FF, dirs: FFstrbuf[], path: string): Promise<void> {
	if (!(await ffPathExists(ff, path, FF_PATHTYPE_DIRECTORY))) return;
	const buffer = new FFstrbuf(path);
	ffStrbufEnsureEndsWithC(buffer, '/');
	if (!dirs.some(d => d.chars === buffer.chars)) dirs.push(buffer);
}
export async function ffPlatformPathAddHome(ff: FF, dirs: FFstrbuf[], platform: FFPlatform, suffix: string): Promise<void> {
	const buffer = new FFstrbuf();
	ffStrbufAppend(buffer, platform.homeDir);
	ffStrbufAppendS(buffer, suffix);
	ffStrbufEnsureEndsWithC(buffer, '/');
	if (await ffPathExists(ff, buffer.chars, FF_PATHTYPE_DIRECTORY) && !dirs.some(d => d.chars === buffer.chars)) dirs.push(buffer);
}
async function platformPathAddEnv(ff: FF, dirs: FFstrbuf[], env: string): Promise<void> {
	const envValue = ff.guest.env[env];
	if (!ffStrSet(envValue)) return;
	for (const part of envValue!.split(':')) {
		if (!ffStrSet(part)) continue;
		await ffPlatformPathAddAbsolute(ff, dirs, part);
	}
}

export async function ffPlatformInit(ff: FF): Promise<FFPlatform> {
	const s = () => new FFstrbuf();
	const platform: FFPlatform = {
		homeDir: s(), cacheDir: s(), configDirs: [], dataDirs: [], exePath: s(), cwd: s(), pid: 0, uid: 0,
		userName: s(), fullUserName: s(), hostName: s(), userShell: s(),
		sysinfo: { name: s(), release: s(), version: s(), architecture: s(), pageSizeShift: 12 },
	};
	const g = ff.guest;
	platform.pid = g.pid;
	platform.uid = g.uid;
	const pwd = await getpwuid(ff, platform.uid);
	const uts = await g.uname() ?? { sysname: '', nodename: '', release: '', version: '', machine: '' };
	// getExePath: readlink ("/proc/self/exe") then realpath
	const exePath = await g.readlink('/proc/self/exe');
	if (exePath !== null && exePath.length > 0) {
		const real = await ffRealpath(ff, exePath);
		ffStrbufSetS(platform.exePath, real ?? exePath);
	}
	// getCwd
	const cwd = g.cwd();
	if (cwd) { ffStrbufSetS(platform.cwd, cwd); ffStrbufEnsureEndsWithC(platform.cwd, '/'); }
	// getHomeDir
	ffStrbufAppendS(platform.homeDir, pwd ? pwd.pw_dir : g.env.HOME);
	ffStrbufEnsureEndsWithC(platform.homeDir, '/');
	// getCacheDir
	const cache = g.env.XDG_CACHE_HOME;
	if (ffStrSet(cache)) { ffStrbufAppendS(platform.cacheDir, cache); ffStrbufEnsureEndsWithC(platform.cacheDir, '/'); }
	else { ffStrbufAppend(platform.cacheDir, platform.homeDir); ffStrbufAppendS(platform.cacheDir, '.cache/'); }
	// getConfigDirs
	await platformPathAddEnv(ff, platform.configDirs, 'XDG_CONFIG_HOME');
	await ffPlatformPathAddHome(ff, platform.configDirs, platform, '.config/');
	await ffPlatformPathAddHome(ff, platform.configDirs, platform, '');
	await platformPathAddEnv(ff, platform.configDirs, 'XDG_CONFIG_DIRS');
	await ffPlatformPathAddAbsolute(ff, platform.configDirs, FASTFETCH_TARGET_DIR_ETC + '/xdg/');
	await ffPlatformPathAddAbsolute(ff, platform.configDirs, FASTFETCH_TARGET_DIR_ETC + '/');
	await ffPlatformPathAddAbsolute(ff, platform.configDirs, FASTFETCH_TARGET_DIR_INSTALL_SYSCONF + '/');
	// getDataDirs
	await platformPathAddEnv(ff, platform.dataDirs, 'XDG_DATA_HOME');
	await ffPlatformPathAddHome(ff, platform.dataDirs, platform, '.local/share/');
	if (platform.exePath.length > 0) {
		const path = new FFstrbuf(platform.exePath.chars);
		ffStrbufSubstrBeforeLastC(path, '/');
		ffStrbufSubstrBeforeLastC(path, '/');
		ffStrbufAppendS(path, '/share');
		await ffPlatformPathAddAbsolute(ff, platform.dataDirs, path.chars);
	}
	await ffPlatformPathAddHome(ff, platform.dataDirs, platform, '');
	await platformPathAddEnv(ff, platform.dataDirs, 'XDG_DATA_DIRS');
	await ffPlatformPathAddAbsolute(ff, platform.dataDirs, FASTFETCH_TARGET_DIR_USR + '/local/share/');
	await ffPlatformPathAddAbsolute(ff, platform.dataDirs, FASTFETCH_TARGET_DIR_USR + '/share/');
	// getUserName
	if (pwd) {
		ffStrbufSetS(platform.userName, pwd.pw_name);
		ffStrbufSetS(platform.fullUserName, pwd.pw_gecos);
		ffStrbufTrimSpace(platform.fullUserName);
	} else ffStrbufSetS(platform.userName, g.env.USER);
	ffStrbufAppendS(platform.hostName, uts.nodename);
	ffStrbufAppendS(platform.userShell, pwd ? pwd.pw_shell : g.env.SHELL);
	// getSysinfo
	ffStrbufAppendS(platform.sysinfo.name, uts.sysname);
	ffStrbufAppendS(platform.sysinfo.release, uts.release);
	ffStrbufAppendS(platform.sysinfo.version, uts.version);
	ffStrbufAppendS(platform.sysinfo.architecture, uts.machine);
	platform.sysinfo.pageSizeShift = Math.log2(g.pageSize) >>> 0;
	if (platform.sysinfo.name.length === 0) ffStrbufSetStatic(platform.sysinfo.name, ffVersionResult.sysName);
	if (platform.sysinfo.architecture.length === 0) ffStrbufSetStatic(platform.sysinfo.architecture, ffVersionResult.architecture);
	return platform;
}
