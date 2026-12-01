// fastfetch 2.71.0 src/detection/packages/packages.h, packages.c (with the
// vibeOS patch: getdents () instead of syscall (SYS_getdents64)),
// packages_linux.c and packages_nix.c. ENABLE_SQLITE3 and ENABLE_RPM are OFF:
// the SQLite counts are 0 and librpm is never tried.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS, ffStrbufEndsWithS, ffStrbufEnsureEndsWithC, ffStrbufEqual, ffStrbufFirstIndexC, ffStrbufIgnCaseEqualS, ffStrbufSet, ffStrbufSetF, ffStrbufSetNS, ffStrbufSetS, ffStrbufStartsWithS, ffStrbufSubstrAfterLastC, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffAppendFileBuffer, ffPathExists, ffPathGetMtime, ffReadFileBuffer, ffWriteFileData, DT_DIR, DT_LNK, DT_REG, DT_UNKNOWN, FF_PATHTYPE_ANY, FF_PATHTYPE_DIRECTORY, FF_PATHTYPE_FILE, S_ISDIR, S_ISREG } from '../../common/impl/io_unix';
import { ffParsePropFileValue, ffParsePropFileValues } from '../../common/impl/properties';
import { ffProcessAppendStdOut } from '../../common/impl/processing_linux';
import { ffSettingsGetSQLite3Int } from '../../common/impl/settings';
import { ffCharIsDigit, ffStrEndsWithIgnCase, ffStrEquals, ffStrSet, ffStrStartsWithIgnCase } from '../../common/strutil';
import { atoi } from '../../common/libc';
import { yyjsonRead, yyjson_is_obj, yyjson_obj_size, YYJSON_READ_NOFLAG } from '../../3rdparty/yyjson';
import { ffDetectOS } from '../os/os';

const FASTFETCH_TARGET_DIR_ROOT = '';
const FASTFETCH_TARGET_DIR_ETC = '/etc';

// FFPackagesFlags (modules/packages/option.h), as bigint bits
export const FF_PACKAGES_FLAGS = [
	'APK', 'BREW', 'CHOCO', 'DPKG', 'EMERGE', 'EOPKG', 'FLATPAK', 'NIX', 'OPKG', 'PACMAN', 'PALUDIS', 'PKG', 'PKGTOOL', 'MACPORTS', 'RPM', 'SCOOP', 'SNAP', 'WINGET', 'XBPS',
	'AM', 'SORCERY', 'LPKG', 'LPKGBUILD', 'GUIX', 'LINGLONG', 'PACSTALL', 'MPORT', 'PKGSRC', 'HPKG', 'PISI', 'SOAR', 'KISS', 'MOSS', 'APPIMAGE', 'CARDS', 'PORG',
	'INSTALLRELEASE', 'CRUX', 'RUM',
] as const;
export type FFPackagesFlagName = typeof FF_PACKAGES_FLAGS[number];
export const ffPackagesFlagBit = (name: FFPackagesFlagName): bigint => 1n << BigInt(FF_PACKAGES_FLAGS.indexOf(name));
// FF_PACKAGES_DISABLE_LIST of the wasm build (configure.log: "Disabled package managers: WINGET")
export const FF_PACKAGES_DISABLE_LIST = ffPackagesFlagBit('WINGET');

export interface FFPackagesOptionsLike { disabled: bigint }

// the uint32_t counters of FFPackagesResult before `all`, in struct order
export const FF_PACKAGES_COUNTERS = [
	'amSystem', 'amUser', 'apk', 'appimage', 'brew', 'brewCask', 'cards', 'choco', 'crux', 'dpkg', 'emerge', 'eopkg', 'flatpakSystem', 'flatpakUser', 'guixHome', 'guixSystem',
	'guixUser', 'hpkgSystem', 'hpkgUser', 'installrelease', 'kiss', 'linglong', 'lpkg', 'lpkgbuild', 'macports', 'moss', 'mport', 'nixDefault', 'nixSystem', 'nixUser', 'opkg',
	'pacman', 'pacstall', 'paludis', 'pisi', 'pkg', 'pkgsrc', 'pkgtool', 'porg', 'rpm', 'rum', 'scoopGlobal', 'scoopUser', 'snap', 'soar', 'sorcery', 'winget', 'xbps',
] as const;
export type FFPackagesCounter = typeof FF_PACKAGES_COUNTERS[number];
export type FFPackagesResult = Record<FFPackagesCounter | 'all', number> & { pacmanBranch: FFstrbuf };
export function ffPackagesResultInit(): FFPackagesResult {
	const r = { all: 0, pacmanBranch: new FFstrbuf() } as FFPackagesResult;
	for (const k of FF_PACKAGES_COUNTERS) r[k] = 0;
	return r;
}

const enabled = (options: FFPackagesOptionsLike, name: FFPackagesFlagName): boolean => (options.disabled & ffPackagesFlagBit(name)) === 0n;

export async function ffDetectPackages(ff: FF, result: FFPackagesResult, options: FFPackagesOptionsLike): Promise<string | null> {
	await ffDetectPackagesImpl(ff, result, options);
	for (const k of FF_PACKAGES_COUNTERS) result.all = (result.all + result[k]) >>> 0;
	return null;
}

// ---- packages.c ----

// cacheContent is the cache line under construction; an empty one is not written
interface Cache { cacheDir: FFstrbuf; cacheContent: FFstrbuf }

async function ffPackagesReadCacheKey(ff: FF, cache: Cache, cacheKey: number, packageId: string): Promise<number | null> {
	// no key: nothing may be cached under it, and 0 would be a lie
	if (cacheKey === 0) return null;
	ffStrbufSet(cache.cacheDir, ff.instance.state.platform.cacheDir);
	ffStrbufEnsureEndsWithC(cache.cacheDir, '/');
	ffStrbufAppendF(cache.cacheDir, 'fastfetch/packages/%s.txt', packageId);
	if (await ffReadFileBuffer(ff, cache.cacheDir.chars, cache.cacheContent)) {
		// sscanf ("%" SCNu64 " %" SCNu32)
		const m = /^\s*(\d+)\s+(\d+)/.exec(cache.cacheContent.chars);
		if (m && BigInt(m[1]) === BigInt(cacheKey) && (Number(BigInt.asUintN(32, BigInt(m[2])))) > 0) return Number(BigInt.asUintN(32, BigInt(m[2])));
	}
	ffStrbufSetF(cache.cacheContent, '%llu ', BigInt(cacheKey));
	return null;
}

async function ffPackagesReadCache(ff: FF, cache: Cache, filePath: string, packageId: string): Promise<number | null> {
	const mtimeCurrent = await ffPathGetMtime(ff, filePath);
	if (mtimeCurrent === 0) {
		// a missing database is "no packages"; one without an mtime must not be cached
		if (await ffPathExists(ff, filePath, FF_PATHTYPE_FILE)) return null;
		return 0;
	}
	return ffPackagesReadCacheKey(ff, cache, mtimeCurrent, packageId);
}

async function ffPackagesWriteCache(ff: FF, cache: Cache, numElements: number): Promise<boolean> {
	if (cache.cacheContent.length === 0) return false;
	ffStrbufAppendF(cache.cacheContent, '%u', numElements);
	return ffWriteFileData(ff, cache.cacheDir.chars, cache.cacheContent.chars);
}

// getdents () over DIRNAME: entries of the wanted kind, without dot files;
// DT_UNKNOWN and DT_LNK entries are classified by fstatat
export async function ffPackagesGetNumElements(ff: FF, dirname: string, isdir: boolean): Promise<number> {
	const entries = await ff.guest.readDir(dirname);
	if (entries === null) return 0;
	let numElements = 0;
	for (const entry of entries) {
		let ok = false;
		if (entry.name[0] !== '.') {
			if (entry.type !== DT_UNKNOWN && entry.type !== DT_LNK) ok = entry.type === (isdir ? DT_DIR : DT_REG);
			else {
				const st = await ff.guest.stat(dirname + '/' + entry.name);
				if (st) ok = isdir ? S_ISDIR(st.mode) : S_ISREG(st.mode);
			}
		}
		if (ok) numElements++;
	}
	return numElements;
}

// ---- packages_nix.c ----

async function isValidNixPkg(ff: FF, pkg: FFstrbuf): Promise<boolean> {
	if (!(await ffPathExists(ff, pkg.chars, FF_PATHTYPE_DIRECTORY))) return false;
	ffStrbufSubstrAfterLastC(pkg, '/');
	if (ffStrbufStartsWithS(pkg, 'nixos-system-nixos-') || ffStrbufEndsWithS(pkg, '-doc') || ffStrbufEndsWithS(pkg, '-man') || ffStrbufEndsWithS(pkg, '-info') || ffStrbufEndsWithS(pkg, '-dev') || ffStrbufEndsWithS(pkg, '-bin')) return false;
	const START = 0, DIGIT = 1, DOT = 2, MATCH = 3;
	let state = START;
	for (const c of pkg.chars) {
		switch (state) {
			case START: if (ffCharIsDigit(c)) state = DIGIT; break;
			case DIGIT:
				if (ffCharIsDigit(c)) continue;
				state = c === '.' ? DOT : START;
				break;
			case DOT: state = ffCharIsDigit(c) ? MATCH : START; break;
			case MATCH: break;
		}
	}
	return state === MATCH;
}

async function checkNixCache(ff: FF, cacheDir: FFstrbuf, hash: FFstrbuf): Promise<number | null> {
	if (!(await ffPathExists(ff, cacheDir.chars, FF_PATHTYPE_FILE))) return null;
	const cacheContent = new FFstrbuf();
	if (!(await ffReadFileBuffer(ff, cacheDir.chars, cacheContent))) return null;
	// <hash>\n<count>
	const split = ffStrbufFirstIndexC(cacheContent, '\n');
	if (split === cacheContent.length) return null;
	ffStrbufSetNS(hash, split, cacheContent.chars);
	return atoi(cacheContent.chars.slice(split + 1)) >>> 0;
}

async function getNixPackagesImpl(ff: FF, path: string): Promise<number> {
	// slow: only when the profile exists
	if (!(await ffPathExists(ff, path, FF_PATHTYPE_DIRECTORY))) return 0;
	const cacheDir = new FFstrbuf(ff.instance.state.platform.cacheDir.chars);
	ffStrbufEnsureEndsWithC(cacheDir, '/');
	ffStrbufAppendS(cacheDir, 'fastfetch/packages/nix');
	ffStrbufAppendS(cacheDir, path);
	const hash = new FFstrbuf(), cacheHash = new FFstrbuf();
	await ffProcessAppendStdOut(ff, hash, ['nix-store', '--query', '--hash', path]);
	const cached = await checkNixCache(ff, cacheDir, cacheHash);
	if (cached !== null && ffStrbufEqual(hash, cacheHash)) return cached;
	let count = 0;
	// fastfetch issue #195
	const output = new FFstrbuf();
	await ffProcessAppendStdOut(ff, output, ['nix-store', '--query', '--requisites', path]);
	let lineStart = 0;
	for (let i = 0; i < output.length; i++) {
		if (output.chars[i] !== '\n') continue;
		if (await isValidNixPkg(ff, new FFstrbuf(output.chars.slice(lineStart, i)))) count++;
		lineStart = i + 1;
	}
	const cacheContent = new FFstrbuf(hash.chars);
	ffStrbufAppendF(cacheContent, '\n%u', count);
	await ffWriteFileData(ff, cacheDir.chars, cacheContent.chars);
	return count;
}

export async function ffPackagesGetNix(ff: FF, baseDir: FFstrbuf, dirname: string): Promise<number> {
	return getNixPackagesImpl(ff, baseDir.chars + dirname);
}

// ---- packages_linux.c ----

const getNumElements = (ff: FF, baseDir: FFstrbuf, dirname: string, isdir: boolean): Promise<number> => ffPackagesGetNumElements(ff, baseDir.chars + dirname, isdir);

async function getNumStringsImpl(ff: FF, filename: string, needle: string): Promise<number> {
	const content = new FFstrbuf();
	if (!(await ffReadFileBuffer(ff, filename, content))) return 0;
	let count = 0;
	for (let iter = content.chars.indexOf(needle); iter >= 0; iter = content.chars.indexOf(needle, iter + needle.length)) ++count;
	return count;
}

async function getNumStrings(ff: FF, baseDir: FFstrbuf, filename: string, needle: string, packageId: string): Promise<number> {
	const path = baseDir.chars + filename;
	const cache: Cache = { cacheDir: new FFstrbuf(), cacheContent: new FFstrbuf() };
	const cached = await ffPackagesReadCache(ff, cache, path, packageId);
	if (cached !== null) return cached;
	const numElements = await getNumStringsImpl(ff, path, needle);
	await ffPackagesWriteCache(ff, cache, numElements);
	return numElements;
}

async function getSQLite3Int(ff: FF, baseDir: FFstrbuf, dbPath: string, query: string, packageId: string): Promise<number> {
	const path = baseDir.chars + dbPath;
	const cache: Cache = { cacheDir: new FFstrbuf(), cacheContent: new FFstrbuf() };
	const cached = await ffPackagesReadCache(ff, cache, path, packageId);
	if (cached !== null) return cached;
	const numElements = (await ffSettingsGetSQLite3Int(ff, path, query)) >>> 0;
	await ffPackagesWriteCache(ff, cache, numElements);
	return numElements;
}

async function countFilesRecursiveImpl(ff: FF, baseDirPath: string, filename: string): Promise<number> {
	if (await ffPathExists(ff, baseDirPath + '/' + filename, FF_PATHTYPE_FILE)) return 1;
	const entries = await ff.guest.readDir(baseDirPath);
	if (entries === null) return 0;
	let sum = 0;
	for (const entry of entries) {
		// PMS: neither category nor package name starts with '.'
		if (entry.type !== DT_DIR || entry.name[0] === '.') continue;
		sum += await countFilesRecursiveImpl(ff, baseDirPath + '/' + entry.name, filename);
	}
	return sum;
}

const countFilesRecursive = (ff: FF, baseDir: FFstrbuf, dirname: string, filename: string): Promise<number> => countFilesRecursiveImpl(ff, baseDir.chars + dirname, filename);

async function getNumElementsBySuffix(ff: FF, baseDir: FFstrbuf, dirname: string, suffix: string): Promise<number> {
	const entries = await ff.guest.readDir(baseDir.chars + dirname);
	if (entries === null) return 0;
	let count = 0;
	for (const entry of entries) if (entry.name[0] !== '.' && ffStrEndsWithIgnCase(entry.name, suffix)) ++count;
	return count;
}

async function getXBPS(ff: FF, baseDir: FFstrbuf, dirname: string): Promise<number> {
	const dir = baseDir.chars + dirname;
	const entries = await ff.guest.readDir(dir);
	if (entries === null) return 0;
	for (const entry of entries) {
		if (entry.type !== DT_REG || !ffStrStartsWithIgnCase(entry.name, 'pkgdb-')) continue;
		return getNumStringsImpl(ff, dir + '/' + entry.name, '<string>installed</string>');
	}
	return 0;
}

async function getSnap(ff: FF, baseDir: FFstrbuf): Promise<number> {
	let result = await getNumElements(ff, baseDir, '/snap', true);
	if (result === 0) result = await getNumElements(ff, baseDir, '/var/lib/snapd/snap', true);
	// the /snap/bin folder
	return result > 0 ? result - 1 : 0;
}

async function getAMPackages(ff: FF, baseDir: string): Promise<number> {
	const entries = await ff.guest.readDir(baseDir);
	if (!entries) return 0;
	let result = 0;
	for (const entry of entries) {
		if (entry.name[0] === '.') continue;
		if (entry.type === DT_DIR && await ffPathExists(ff, baseDir + '/' + entry.name + '/remove', FF_PATHTYPE_FILE)) ++result;
	}
	return result;
}

async function getAMSystem(ff: FF, baseDir: FFstrbuf): Promise<number> {
	// fastfetch #771
	let result = 0;
	if (await ffPathExists(ff, baseDir.chars + '/opt/am/APP-MANAGER', FF_PATHTYPE_FILE)) {
		++result; // `am` itself counts as a package, then the count below replaces it
		result = await getAMPackages(ff, baseDir.chars + '/opt');
	}
	return result;
}

async function getAMUser(ff: FF): Promise<number> {
	const configDirs = ff.instance.state.platform.configDirs;
	if (configDirs.length === 0) return 0;
	// $XDG_CONFIG_HOME/appman/appman-config
	const packagesPath = new FFstrbuf();
	if (await ffReadFileBuffer(ff, configDirs[0].chars + 'appman/appman-config', packagesPath)) ffStrbufTrimRightSpace(packagesPath);
	return packagesPath.length > 0 ? getAMPackages(ff, packagesPath.chars) : 0;
}

async function getGuixPackagesImpl(ff: FF, filename: string): Promise<number> {
	const content = new FFstrbuf();
	if (!(await ffAppendFileBuffer(ff, filename, content))) return 0;
	// unique /gnu/store/ paths of PROFILE/manifest by their 32-byte hash
	const hashes: string[] = [];
	const c = content.chars.split('\0')[0];
	for (let pattern = c.indexOf('/gnu/store/'); pattern >= 0; pattern = c.indexOf('/gnu/store/', pattern + 32)) {
		pattern += '/gnu/store/'.length;
		hashes.push(content.chars.slice(pattern, pattern + 32).padEnd(32, '\0'));
	}
	if (hashes.length === 0) return 0;
	hashes.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	let count = 1;
	for (let i = 1; i < hashes.length; i++) if (hashes[i - 1] !== hashes[i]) count++;
	return count;
}

const getGuixPackages = (ff: FF, baseDir: FFstrbuf, dirname: string): Promise<number> => getGuixPackagesImpl(ff, baseDir.chars + dirname + '/manifest');

async function getFlatpakRuntimePackagesArch(ff: FF, baseDir: FFstrbuf): Promise<number> {
	const entries = await ff.guest.readDir(baseDir.chars);
	if (entries === null) return 0;
	let numElements = 0;
	for (const entry of entries) if (entry.type === DT_DIR && entry.name[0] !== '.') numElements += await getNumElements(ff, baseDir, entry.name, true);
	return numElements;
}

async function getFlatpakRuntimePackages(ff: FF, flatpakDir: string): Promise<number> {
	const runtimeDir = flatpakDir + 'runtime/';
	const entries = await ff.guest.readDir(runtimeDir);
	if (entries === null) return 0;
	let numElements = 0;
	for (const entry of entries) {
		if (entry.type === DT_DIR && entry.name[0] !== '.') {
			// `flatpak list` leaves out .Locale and .Debug
			const dot = entry.name.lastIndexOf('.');
			if (dot < 0) continue;
			const ext = entry.name.slice(dot + 1);
			if (ffStrEquals(ext, 'Locale') || ffStrEquals(ext, 'Debug')) continue;
			numElements += await getFlatpakRuntimePackagesArch(ff, new FFstrbuf(runtimeDir + entry.name + '/'));
		}
	}
	return numElements;
}

async function getFlatpakAppPackages(ff: FF, flatpakDir: string): Promise<number> {
	const appDir = flatpakDir + 'app/';
	const entries = await ff.guest.readDir(appDir);
	if (entries === null) return 0;
	let numElements = 0;
	for (const entry of entries) {
		// deleted apps have no `current` (fastfetch #1856)
		if (entry.type === DT_DIR && entry.name[0] !== '.' && await ffPathExists(ff, appDir + entry.name + '/current', FF_PATHTYPE_ANY)) ++numElements;
	}
	return numElements;
}

async function getFlatpakPackages(ff: FF, baseDir: FFstrbuf, dirname: string): Promise<number> {
	const flatpakDir = baseDir.chars + dirname + '/flatpak/';
	let numElements = await getFlatpakAppPackages(ff, flatpakDir);
	numElements += await getFlatpakRuntimePackages(ff, flatpakDir);
	return numElements;
}

async function getPacmanPackages(ff: FF, baseDir: FFstrbuf): Promise<number> {
	let dbPath = new FFstrbuf();
	const rootDir = new FFstrbuf();
	const confFound = await ffParsePropFileValues(ff, baseDir.chars + '/etc/pacman.conf', [{ start: 'DBPath =', buffer: dbPath }, { start: 'RootDir =', buffer: rootDir }]);
	if (confFound) {
		if (dbPath.length > 0) {
			ffStrbufEnsureEndsWithC(dbPath, '/');
			ffStrbufAppendS(dbPath, 'local');
		} else if (rootDir.length > 0) {
			dbPath = new FFstrbuf(rootDir.chars);
			ffStrbufEnsureEndsWithC(dbPath, '/');
			ffStrbufAppendS(dbPath, 'var/lib/pacman/local');
		}
	}
	if (dbPath.length === 0) ffStrbufSetS(dbPath, '/var/lib/pacman/local');
	return getNumElements(ff, baseDir, dbPath.chars, true);
}

async function getEmergePackages(ff: FF, baseDir: FFstrbuf, dirname: string): Promise<number> {
	const dir = new FFstrbuf(baseDir.chars + dirname);
	ffStrbufAppendC(dir, '/');
	const entries = await ff.guest.readDir(dir.chars);
	if (entries === null) return 0;
	let result = 0;
	for (const entry of entries) {
		if (entry.type !== DT_DIR || entry.name[0] === '.') continue;
		result += await getNumElements(ff, dir, entry.name, true);
	}
	return result;
}

async function getPackageCounts(ff: FF, baseDir: FFstrbuf, c: FFPackagesResult, options: FFPackagesOptionsLike): Promise<void> {
	const on = (n: FFPackagesFlagName) => enabled(options, n);
	const add = (k: FFPackagesCounter, v: number) => { c[k] = (c[k] + v) >>> 0; };
	if (on('APK')) add('apk', await getNumStrings(ff, baseDir, '/lib/apk/db/installed', 'C:Q', 'apk'));
	if (on('CRUX')) add('crux', await getNumStrings(ff, baseDir, '/var/lib/pkg/db', '\n\n', 'crux'));
	if (on('DPKG')) add('dpkg', await getNumStrings(ff, baseDir, '/var/lib/dpkg/status', 'Status: install ok installed', 'dpkg'));
	if (on('LPKG')) add('lpkg', await getNumStrings(ff, baseDir, '/opt/Loc-OS-LPKG/installed-lpkg/Listinstalled-lpkg.list', '\n', 'lpkg'));
	if (on('EMERGE')) add('emerge', await getEmergePackages(ff, baseDir, '/var/db/pkg'));
	if (on('EOPKG')) add('eopkg', await getNumElements(ff, baseDir, '/var/lib/eopkg/package', true));
	if (on('FLATPAK')) add('flatpakSystem', await getFlatpakPackages(ff, baseDir, '/var/lib'));
	if (on('KISS')) add('kiss', await getNumElements(ff, baseDir, '/var/db/kiss/installed', true));
	if (on('NIX')) {
		add('nixDefault', await ffPackagesGetNix(ff, baseDir, '/nix/var/nix/profiles/default'));
		add('nixSystem', await ffPackagesGetNix(ff, baseDir, '/run/current-system'));
	}
	if (on('PACMAN')) add('pacman', await getPacmanPackages(ff, baseDir));
	if (on('LPKGBUILD')) add('lpkgbuild', await getNumElements(ff, baseDir, '/opt/Loc-OS-LPKG/lpkgbuild/remove', false));
	if (on('PKGTOOL')) add('pkgtool', await getNumElements(ff, baseDir, '/var/log/packages', false));
	if (on('PORG')) add('porg', await getNumElements(ff, baseDir, '/var/log/porg', false));
	// `Sigmd5` is the one table without the virtual `gpg-pubkey` package
	if (on('RPM')) add('rpm', await getSQLite3Int(ff, baseDir, '/var/lib/rpm/rpmdb.sqlite', 'SELECT count(*) FROM Sigmd5', 'rpm'));
	if (on('RUM')) add('rum', await getSQLite3Int(ff, baseDir, '/var/lib/rakuos/rum-rpmdb/rpmdb.sqlite', 'SELECT count(*) FROM Sigmd5', 'rum'));
	if (on('SNAP')) add('snap', await getSnap(ff, baseDir));
	if (on('XBPS')) add('xbps', await getXBPS(ff, baseDir, '/var/db/xbps'));
	if (on('BREW')) {
		add('brewCask', await getNumElements(ff, baseDir, '/home/linuxbrew/.linuxbrew/Caskroom', true));
		add('brew', await getNumElements(ff, baseDir, '/home/linuxbrew/.linuxbrew/Cellar', true));
	}
	if (on('PALUDIS')) add('paludis', await countFilesRecursive(ff, baseDir, '/var/db/paludis/repositories', 'environment.bz2'));
	if (on('OPKG')) add('opkg', await getNumStrings(ff, baseDir, '/usr/lib/opkg/status', 'Package:', 'opkg')); // openwrt
	if (on('AM')) c.amSystem = await getAMSystem(ff, baseDir);
	if (on('SORCERY')) add('sorcery', await getNumStrings(ff, baseDir, '/var/state/sorcery/packages', ':installed:', 'sorcery'));
	if (on('GUIX')) add('guixSystem', await getGuixPackages(ff, baseDir, '/run/current-system/profile'));
	if (on('LINGLONG')) add('linglong', await getNumElements(ff, baseDir, '/var/lib/linglong/layers', true));
	if (on('PACSTALL')) add('pacstall', await getNumElements(ff, baseDir, '/var/lib/pacstall/metadata', false));
	if (on('PISI')) add('pisi', await getNumElements(ff, baseDir, '/var/lib/pisi/package', true));
	// packages_linux.c passes DT_DIR (4) as the bool: true
	if (on('PKGSRC')) add('pkgsrc', await getNumElements(ff, baseDir, '/usr/pkg/pkgdb', true));
	if (on('MOSS')) add('moss', await getSQLite3Int(ff, baseDir, '/.moss/db/state', 'SELECT COUNT(*) FROM state_selections WHERE state_id = (SELECT MAX(id) FROM state)', 'moss'));
	if (on('CARDS')) add('cards', await getNumElements(ff, baseDir, '/var/lib/pkg/DB', true));
}

async function getPackageCountsRegular(ff: FF, baseDir: FFstrbuf, c: FFPackagesResult, options: FFPackagesOptionsLike): Promise<void> {
	await getPackageCounts(ff, baseDir, c, options);
	if (enabled(options, 'PACMAN')) {
		if (await ffParsePropFileValue(ff, baseDir.chars + FASTFETCH_TARGET_DIR_ETC + '/pacman-mirrors.conf', 'Branch =', c.pacmanBranch) && c.pacmanBranch.length === 0) ffStrbufAppendS(c.pacmanBranch, 'stable');
	}
}

async function getPackageCountsBedrock(ff: FF, baseDir: FFstrbuf, c: FFPackagesResult, options: FFPackagesOptionsLike): Promise<void> {
	const strata = baseDir.chars + '/bedrock/strata';
	const entries = await ff.guest.readDir(strata);
	if (entries === null) return;
	for (const entry of entries) {
		if (entry.type !== DT_DIR) continue;
		if (entry.name[0] === '.') continue;
		await getPackageCounts(ff, new FFstrbuf(strata + '/' + entry.name), c, options);
	}
}

async function getInstallReleasePackages(ff: FF, baseDir: FFstrbuf): Promise<number> {
	let result = 0;
	const path = baseDir.chars + '.config/install_release/state.json';
	if (await ffPathExists(ff, path, FF_PATHTYPE_ANY)) {
		const text = await ff.guest.readFile(path);
		if (text !== null) {
			const r = yyjsonRead(text, YYJSON_READ_NOFLAG);
			if ('doc' in r && yyjson_is_obj(r.doc)) result = yyjson_obj_size(r.doc) >>> 0;
		}
	}
	return result;
}

async function ffDetectPackagesImpl(ff: FF, result: FFPackagesResult, options: FFPackagesOptionsLike): Promise<void> {
	const baseDir = new FFstrbuf(FASTFETCH_TARGET_DIR_ROOT);
	if (ffStrbufIgnCaseEqualS((await ffDetectOS(ff)).id, 'bedrock')) await getPackageCountsBedrock(ff, baseDir, result, options);
	else await getPackageCountsRegular(ff, baseDir, result, options);

	ffStrbufSet(baseDir, ff.instance.state.platform.homeDir);
	const add = (k: FFPackagesCounter, v: number) => { result[k] = (result[k] + v) >>> 0; };
	if (enabled(options, 'NIX')) {
		// $HOME/.nix-profile
		add('nixUser', await ffPackagesGetNix(ff, baseDir, '.nix-profile'));
		// $XDG_STATE_HOME/nix/profile
		const stateHome = new FFstrbuf();
		const stateHomeEnv = ff.guest.env.XDG_STATE_HOME;
		if (ffStrSet(stateHomeEnv)) {
			ffStrbufSetS(stateHome, stateHomeEnv);
			ffStrbufEnsureEndsWithC(stateHome, '/');
		} else {
			ffStrbufSet(stateHome, ff.instance.state.platform.homeDir);
			ffStrbufAppendS(stateHome, '.local/state/');
		}
		add('nixUser', await ffPackagesGetNix(ff, stateHome, 'nix/profile'));
		// /etc/profiles/per-user/$USER
		add('nixUser', await ffPackagesGetNix(ff, new FFstrbuf('/etc/profiles/per-user/'), ff.instance.state.platform.userName.chars));
	}
	if (enabled(options, 'GUIX')) {
		add('guixUser', await getGuixPackages(ff, baseDir, '.guix-profile'));
		add('guixHome', await getGuixPackages(ff, baseDir, '.guix-home/profile'));
	}
	if (enabled(options, 'FLATPAK')) result.flatpakUser = await getFlatpakPackages(ff, baseDir, '/.local/share');
	if (enabled(options, 'AM')) result.amUser = await getAMUser(ff);
	if (enabled(options, 'SOAR')) add('soar', await getSQLite3Int(ff, baseDir, '.local/share/soar/db/soar.db', 'SELECT COUNT(DISTINCT pkg_id || pkg_name) FROM packages WHERE is_installed = true', 'soar'));
	if (enabled(options, 'APPIMAGE')) {
		add('appimage', await getNumElementsBySuffix(ff, baseDir, '/AppImages', '.appimage'));
		add('appimage', await getNumElementsBySuffix(ff, baseDir, '/Applications', '.appimage'));
	}
	if (enabled(options, 'INSTALLRELEASE')) result.installrelease = await getInstallReleasePackages(ff, baseDir);
}
