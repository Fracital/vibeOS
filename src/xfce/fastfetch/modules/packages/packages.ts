// fastfetch 2.71.0 src/modules/packages/packages.c and option.h
// (FF_PACKAGES_REMOVE_DISABLED is off in the wasm build).
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS, ffStrbufAppendUInt, ffStrbufLowerCase, ffStrbufSetS, ffStrbufSubstrBefore } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffStrEqualsIgnCase } from '../../common/strutil';
import { toupper } from '../../common/libc';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_arr_items, yyjson_get_bool, yyjson_get_str, yyjson_is_arr, yyjson_is_null, yyjson_is_str, yyjson_mut_arr_add_strbuf, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectPackages, ffPackagesFlagBit, ffPackagesResultInit, FF_PACKAGES_DISABLE_LIST, type FFPackagesCounter, type FFPackagesFlagName } from '../../detection/packages/packages';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFPackagesOptions { moduleArgs: FFModuleArgs; disabled: bigint; combined: boolean }

async function ffPrintPackages(ff: FF, options: FFPackagesOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffPackagesModuleInfo);
	const counts = ffPackagesResultInit();
	const error = await ffDetectPackages(ff, counts, options);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (counts.all === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No packages from known package managers found');
		return false;
	}
	const u = (n: number) => n >>> 0;
	const nixAll = u(counts.nixDefault + counts.nixSystem + counts.nixUser);
	const flatpakAll = u(counts.flatpakSystem + counts.flatpakUser);
	const brewAll = u(counts.brew + counts.brewCask);
	const guixAll = u(counts.guixSystem + counts.guixUser + counts.guixHome);
	const hpkgAll = u(counts.hpkgSystem + counts.hpkgUser);
	const amAll = u(counts.amSystem + counts.amUser);
	const scoopAll = u(counts.scoopUser + counts.scoopGlobal);

	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		const output = new FFstrbuf();
		const pkg = (n: number, label: string) => {
			if (n > 0) {
				ffStrbufAppendUInt(output, n);
				ffStrbufAppendS(output, ' (' + label + '), ');
			}
		};
		const named = (k: FFPackagesCounter, label: string = k) => pkg(counts[k], label);
		if (options.combined) pkg(amAll, 'am');
		else { named('amSystem', 'am'); named('amUser', 'appman'); }
		named('appimage');
		named('apk');
		if (options.combined) pkg(brewAll, 'brew');
		else { named('brew', 'brew'); named('brewCask', 'brew-cask'); }
		named('cards');
		named('choco');
		named('crux');
		named('dpkg');
		named('emerge');
		named('eopkg');
		if (options.combined) pkg(flatpakAll, 'flatpak');
		else if (counts.flatpakUser > 0) { named('flatpakSystem', 'flatpak-system'); named('flatpakUser', 'flatpak-user'); }
		else named('flatpakSystem', 'flatpak');
		if (options.combined) pkg(guixAll, 'guix');
		else { named('guixSystem', 'guix-system'); named('guixUser', 'guix-user'); named('guixHome', 'guix-home'); }
		if (options.combined) pkg(hpkgAll, 'hpkg');
		else if (counts.hpkgUser > 0) { named('hpkgSystem', 'hpkg-system'); named('hpkgUser', 'hpkg-user'); }
		else named('hpkgSystem', 'hpkg');
		named('installrelease', 'install-release');
		named('kiss');
		named('linglong');
		named('lpkg');
		named('lpkgbuild');
		named('macports');
		named('mport');
		named('moss');
		if (options.combined) pkg(nixAll, 'nix');
		else { named('nixSystem', 'nix-system'); named('nixUser', 'nix-user'); named('nixDefault', 'nix-default'); }
		named('opkg');
		if (counts.pacman > 0) {
			ffStrbufAppendF(output, '%u (pacman)', counts.pacman);
			if (counts.pacmanBranch.length > 0) {
				ffStrbufAppendC(output, '[');
				ffStrbufAppend(output, counts.pacmanBranch);
				ffStrbufAppendC(output, ']');
			}
			ffStrbufAppendS(output, ', ');
		}
		named('pacstall');
		named('paludis');
		named('pisi');
		named('pkg');
		named('pkgsrc');
		named('pkgtool');
		named('porg');
		named('rpm');
		named('rum');
		if (options.combined) pkg(scoopAll, 'scoop');
		else if (counts.scoopGlobal > 0) { named('scoopUser', 'scoop-user'); named('scoopGlobal', 'scoop-global'); }
		else named('scoopUser', 'scoop');
		named('snap');
		named('soar');
		named('sorcery');
		named('winget');
		named('xbps');
		// counts.all > 0: at least one ", " was appended
		ffStrbufSubstrBefore(output, output.length - 1);
		output.chars = output.chars.slice(0, -1) + '\n';
		ffStrbufWriteTo(ff, output);
	} else {
		const c = (k: FFPackagesCounter, n: string) => FF_ARG.uint(counts[k], n);
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			c('amSystem', 'am-system'), c('amUser', 'am-user'), c('appimage', 'appimage'), c('apk', 'apk'), c('brew', 'brew'), c('brewCask', 'brew-cask'), c('cards', 'cards'),
			c('choco', 'choco'), c('crux', 'crux'), c('dpkg', 'dpkg'), c('emerge', 'emerge'), c('eopkg', 'eopkg'), c('flatpakSystem', 'flatpak-system'), c('flatpakUser', 'flatpak-user'),
			c('guixHome', 'guix-home'), c('guixSystem', 'guix-system'), c('guixUser', 'guix-user'), c('hpkgSystem', 'hpkg-system'), c('hpkgUser', 'hpkg-user'),
			c('installrelease', 'install-release'), c('kiss', 'kiss'), c('linglong', 'linglong'), c('lpkg', 'lpkg'), c('lpkgbuild', 'lpkgbuild'), c('macports', 'macports'),
			c('mport', 'mport'), c('moss', 'moss'), c('nixDefault', 'nix-default'), c('nixSystem', 'nix-system'), c('nixUser', 'nix-user'), c('opkg', 'opkg'), c('pacman', 'pacman'),
			FF_ARG.sb(counts.pacmanBranch, 'pacman-branch'), c('pacstall', 'pacstall'), c('paludis', 'paludis'), c('pisi', 'pisi'), c('pkg', 'pkg'), c('pkgsrc', 'pkgsrc'),
			c('pkgtool', 'pkgtool'), c('porg', 'porg'), c('rpm', 'rpm'), c('rum', 'rum'), c('scoopGlobal', 'scoop-global'), c('scoopUser', 'scoop-user'), c('snap', 'snap'),
			c('soar', 'soar'), c('sorcery', 'sorcery'), c('winget', 'winget'), c('xbps', 'xbps'),
			FF_ARG.uint(brewAll, 'brew-all'), FF_ARG.uint(flatpakAll, 'flatpak-all'), FF_ARG.uint(guixAll, 'guix-all'), FF_ARG.uint(hpkgAll, 'hpkg-all'), FF_ARG.uint(nixAll, 'nix-all'),
			FF_ARG.uint(counts.all, 'all'),
		]);
	}
	return true;
}

// the names of the switch in ffParsePackagesJsonObject, by first letter
const PARSE_NAMES: Record<string, FFPackagesFlagName[]> = {
	A: ['AM', 'APK', 'APPIMAGE'], B: ['BREW'], C: ['CARDS', 'CHOCO', 'CRUX'], D: ['DPKG'], E: ['EMERGE', 'EOPKG'], F: ['FLATPAK'], G: ['GUIX'], H: ['HPKG'], I: ['INSTALLRELEASE'],
	K: ['KISS'], L: ['LINGLONG', 'LPKG', 'LPKGBUILD'], M: ['MACPORTS', 'MOSS', 'MPORT'], N: ['NIX'], O: ['OPKG'],
	P: ['PACMAN', 'PACSTALL', 'PALUDIS', 'PISI', 'PKG', 'PKGSRC', 'PKGTOOL', 'PORG'], R: ['RPM', 'RUM'], S: ['SCOOP', 'SNAP', 'SOAR', 'SORCERY'], W: ['WINGET'], X: ['XBPS'],
};

function ffParsePackagesJsonObject(ff: FF, options: FFPackagesOptions, module: YyjsonVal): void {
	const modName = () => ffModuleDisplayName(ff, ffPackagesModuleInfo);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'disabled')) {
			if (!yyjson_is_null(val) && !yyjson_is_arr(val)) {
				ffPrintError(ff, modName(), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid JSON value for %s', key.v);
				continue;
			}
			options.disabled = 0n;
			if (yyjson_is_arr(val)) {
				for (const flagObj of yyjson_arr_items(val)) {
					if (!yyjson_is_str(flagObj)) {
						ffPrintError(ff, modName(), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Invalid JSON value for %s', key.v);
						continue;
					}
					const flag = yyjson_get_str(flagObj)!;
					for (const n of PARSE_NAMES[toupper(flag[0] ?? '\0')] ?? []) {
						if (ffStrEqualsIgnCase(flag, n)) { options.disabled |= ffPackagesFlagBit(n); break; }
					}
				}
				continue;
			}
		}
		if (unsafe_yyjson_equals_str(key, 'combined')) {
			options.combined = yyjson_get_bool(val);
			continue;
		}
		ffPrintError(ff, modName(), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

// the `if (false); else if ...` chain of ffGeneratePackagesJsonConfig
const GENERATE_ORDER: FFPackagesFlagName[] = ['AM', 'APK', 'APPIMAGE', 'BREW', 'CARDS', 'CHOCO', 'CRUX', 'DPKG', 'EMERGE', 'EOPKG', 'FLATPAK', 'GUIX', 'HPKG', 'KISS', 'LINGLONG',
	'LPKG', 'LPKGBUILD', 'MACPORTS', 'MOSS', 'MPORT', 'NIX', 'OPKG', 'PACMAN', 'PACSTALL', 'PALUDIS', 'PISI', 'PKG', 'PKGSRC', 'PKGTOOL', 'PORG', 'RPM', 'RUM', 'SCOOP', 'SNAP',
	'SOAR', 'SORCERY', 'WINGET', 'XBPS'];

function ffGeneratePackagesJsonConfig(_ff: FF, options: FFPackagesOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	const buf = new FFstrbuf();
	const arr = yyjson_mut_obj_add_arr(doc, module, 'disabled');
	// an else-if chain: only the first disabled manager is written
	for (const n of GENERATE_ORDER) {
		if (options.disabled & ffPackagesFlagBit(n)) {
			ffStrbufSetS(buf, n);
			ffStrbufLowerCase(buf);
			yyjson_mut_arr_add_strbuf(doc, arr, buf);
			break;
		}
	}
	yyjson_mut_obj_add_bool(doc, module, 'combined', options.combined);
}

const JSON_ORDER: FFPackagesCounter[] = ['amSystem', 'amUser', 'appimage', 'apk', 'brew', 'brewCask', 'cards', 'choco', 'crux', 'dpkg', 'emerge', 'eopkg', 'flatpakSystem',
	'flatpakUser', 'guixHome', 'guixSystem', 'guixUser', 'hpkgSystem', 'hpkgUser', 'installrelease', 'kiss', 'linglong', 'lpkg', 'lpkgbuild', 'macports', 'mport', 'moss',
	'nixDefault', 'nixSystem', 'nixUser', 'opkg', 'pacman', 'pacstall', 'paludis', 'pisi', 'pkg', 'pkgsrc', 'pkgtool', 'porg', 'rpm', 'rum', 'scoopGlobal', 'scoopUser', 'snap',
	'soar', 'sorcery', 'winget', 'xbps'];

async function ffGeneratePackagesJsonResult(ff: FF, options: FFPackagesOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const counts = ffPackagesResultInit();
	const error = await ffDetectPackages(ff, counts, options);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_uint(doc, obj, 'all', counts.all);
	for (const k of JSON_ORDER) if (counts[k] > 0) yyjson_mut_obj_add_uint(doc, obj, k, counts[k]);
	if (counts.pacmanBranch.length > 0) yyjson_mut_obj_add_strbuf(doc, obj, 'pacmanBranch', counts.pacmanBranch);
	return true;
}

export const ffPackagesModuleInfo = defineModule<FFPackagesOptions>('Packages', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Packages')), disabled: FF_PACKAGES_DISABLE_LIST, combined: false }),
	destroyOptions: () => {},
	parseJsonObject: ffParsePackagesJsonObject,
	printModule: ffPrintPackages,
	generateJsonResult: ffGeneratePackagesJsonResult,
	generateJsonConfig: ffGeneratePackagesJsonConfig,
});
