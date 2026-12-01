// fastfetch 2.71.0 src/detection/os/os_linux.c (no FF_CUSTOM_OS_RELEASE_PATH).
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendSUntilC, ffStrbufClear, ffStrbufContainC, ffStrbufContainS, ffStrbufEndsWithS, ffStrbufEqualS, ffStrbufFirstIndexC, ffStrbufInitMove, ffStrbufNextIndexC, ffStrbufSet, ffStrbufSetF, ffStrbufSetNS, ffStrbufSetS, ffStrbufSetStatic, ffStrbufStartsWithS, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffParsePropFileValues, ffParsePropLines } from '../../common/impl/properties';
import { ffAppendFileBuffer, ffPathExists, FF_PATHTYPE_FILE, X_OK } from '../../common/impl/io_unix';
import { ffProcessAppendStdOut } from '../../common/impl/processing_linux';
import { ffStrContains, ffStrSet } from '../../common/strutil';
import { u8 } from '../../common/libc';
import type { FFOSResult } from './os';

const ETC = '/etc', USR = '/usr', ROOT = '';

const parseLsbRelease = (ff: FF, fileName: string, r: FFOSResult): Promise<boolean> => ffParsePropFileValues(ff, fileName, [
	{ start: 'DISTRIB_ID =', buffer: r.id }, { start: 'DISTRIB_DESCRIPTION =', buffer: r.prettyName },
	{ start: 'DISTRIB_RELEASE =', buffer: r.version }, { start: 'DISTRIB_CODENAME =', buffer: r.codename },
]);
const parseOsRelease = (ff: FF, fileName: string, r: FFOSResult): Promise<boolean> => ffParsePropFileValues(ff, fileName, [
	{ start: 'PRETTY_NAME =', buffer: r.prettyName }, { start: 'NAME =', buffer: r.name }, { start: 'ID =', buffer: r.id },
	{ start: 'ID_LIKE =', buffer: r.idLike }, { start: 'VARIANT =', buffer: r.variant }, { start: 'VARIANT_ID =', buffer: r.variantID },
	{ start: 'VERSION =', buffer: r.version }, { start: 'VERSION_ID =', buffer: r.versionID }, { start: 'VERSION_CODENAME =', buffer: r.codename },
	{ start: 'CODENAME =', buffer: r.codename }, { start: 'BUILD_ID =', buffer: r.buildID },
]);

function detectArmbianVersion(r: FFOSResult): boolean {
	if (ffStrbufStartsWithS(r.prettyName, 'Armbian')) ffStrbufSetStatic(r.name, 'Armbian');
	else return false;
	ffStrbufSet(r.idLike, r.id);
	ffStrbufSetS(r.id, 'armbian');
	ffStrbufClear(r.versionID);
	const versionStart = ffStrbufFirstIndexC(r.prettyName, ' ') + 1;
	const versionEnd = ffStrbufNextIndexC(r.prettyName, Math.min(versionStart, r.prettyName.length), ' ');
	ffStrbufSetNS(r.versionID, versionEnd - versionStart, r.prettyName.chars.slice(versionStart));
	return true;
}

async function getUbuntuFlavour(ff: FF, r: FFOSResult): Promise<boolean> {
	const set = (name: string | null, id: string, like = 'ubuntu') => { if (name !== null) ffStrbufSetStatic(r.name, name); ffStrbufSetStatic(r.id, id); ffStrbufSetStatic(r.idLike, like); };
	if (detectArmbianVersion(r)) return true;
	if (ffStrbufStartsWithS(r.prettyName, 'Linux Lite ')) { set('Linux Lite', 'linuxlite'); ffStrbufSetS(r.versionID, r.prettyName.chars.slice('Linux Lite '.length)); return true; }
	if (ffStrbufStartsWithS(r.prettyName, 'Rhino Linux ')) { set('Rhino Linux', 'rhinolinux'); ffStrbufSetS(r.versionID, r.prettyName.chars.slice('Rhino Linux '.length)); return true; }
	if (ffStrbufStartsWithS(r.prettyName, 'VanillaOS ')) { set(null, 'vanilla'); return true; }
	if (await ffPathExists(ff, '/usr/bin/lliurex-version', FF_PATHTYPE_FILE)) {
		ffStrbufSetStatic(r.name, 'LliureX');
		ffStrbufSetStatic(r.id, 'lliurex');
		ffStrbufClear(r.version);
		if (await ffProcessAppendStdOut(ff, r.version, ['/usr/bin/lliurex-version']) === null) ffStrbufTrimRightSpace(r.version);
		ffStrbufSetF(r.prettyName, 'LliureX %s', r.version.chars);
		ffStrbufSetStatic(r.idLike, 'ubuntu');
		return true;
	}
	if (await ffPathExists(ff, '/var/lib/dpkg/info/ubuntustudio-desktop-core.list', FF_PATHTYPE_FILE)) { set('Ubuntu Studio', 'ubuntu-studio'); return false; }
	const xdg = ff.guest.env.XDG_CONFIG_DIRS;
	if (!ffStrSet(xdg)) return false;
	const has = (s: string) => ffStrContains(xdg!, s);
	if (has('kde') || has('plasma') || has('kubuntu')) { set('Kubuntu', 'kubuntu'); return false; }
	if (has('xfce') || has('xubuntu')) { set('Xubuntu', 'xubuntu'); return false; }
	if (has('lxqt') || has('lubuntu')) { set('Lubuntu', 'lubuntu'); return false; }
	if (has('budgie')) { set('Ubuntu Budgie', 'ubuntu-budgie'); return false; }
	if (has('cinnamon')) { set('Ubuntu Cinnamon', 'ubuntu-cinnamon'); return false; }
	if (has('mate')) { set('Ubuntu MATE', 'ubuntu-mate'); return false; }
	if (has('ukui')) { set('Ubuntu Kylin', 'ubuntu-kylin'); return false; }
	if (has('sway')) { set('Ubuntu Sway', 'ubuntu-sway'); return false; }
	if (has('touch')) { set('Ubuntu Touch', 'ubuntu-touch'); return false; }
	if (has('unity')) { set('Ubuntu Unity', 'ubuntu-unity'); return false; }
	return false;
}

async function getDebianVersion(ff: FF, r: FFOSResult): Promise<void> {
	const debianVersion = new FFstrbuf();
	await ffAppendFileBuffer(ff, '/etc/debian_version', debianVersion);
	ffStrbufTrimRightSpace(debianVersion);
	if (!debianVersion.length) return;
	ffStrbufInitMove(r.versionID, debianVersion);
	ffStrbufSetF(r.prettyName, '%s %s (%s)', r.name.chars, r.versionID.chars, r.codename.chars);
}

async function detectDebianDerived(ff: FF, r: FFOSResult): Promise<boolean> {
	if (detectArmbianVersion(r)) return true;
	if (ffStrbufStartsWithS(r.name, 'Loc-OS')) { ffStrbufSetStatic(r.id, 'locos'); ffStrbufSetStatic(r.idLike, 'debian'); return true; }
	if (ffStrbufEqualS(r.name, 'Parrot Security')) { ffStrbufSetS(r.id, 'parrot'); ffStrbufSetS(r.idLike, 'debian'); return true; }
	if (ffStrbufStartsWithS(r.name, 'Lilidog GNU/Linux')) { ffStrbufSetStatic(r.id, 'lilidog'); ffStrbufSetStatic(r.idLike, 'debian'); return true; }
	for (const [path, name, pkg] of [['/usr/bin/pveversion', 'Proxmox VE', 'pve-manager'], ['/usr/sbin/proxmox-backup-manager', 'Proxmox Backup Server', 'proxmox-backup-server']] as const) {
		if (await ff.guest.access(path, X_OK)) {
			ffStrbufSetStatic(r.id, 'proxmox');
			ffStrbufSetStatic(r.idLike, 'debian');
			ffStrbufSetStatic(r.name, name);
			ffStrbufClear(r.versionID);
			if (await ffProcessAppendStdOut(ff, r.versionID, ['/usr/bin/dpkg-query', '--showformat=${version}', '--show', pkg]) === null) {
				ffStrbufTrimRightSpace(r.versionID);
				ffStrbufSetStatic(r.prettyName, name + ' ');
				ffStrbufAppend(r.prettyName, r.versionID);
			} else ffStrbufSetStatic(r.prettyName, name);
			return true;
		}
	}
	if (await ffPathExists(ff, '/etc/rpi-issue', FF_PATHTYPE_FILE)) {
		ffStrbufSetStatic(r.id, 'raspbian'); ffStrbufSetStatic(r.idLike, 'debian'); ffStrbufSetStatic(r.name, 'Raspberry Pi OS');
		await getDebianVersion(ff, r);
		return true;
	}
	if (await ffPathExists(ff, '/boot/dietpi/.version', FF_PATHTYPE_FILE)) {
		ffStrbufSetStatic(r.id, 'dietpi'); ffStrbufSetStatic(r.name, 'DietPi'); ffStrbufSetStatic(r.prettyName, 'DietPi'); ffStrbufSetStatic(r.idLike, 'debian');
		const core = new FFstrbuf(), sub = new FFstrbuf(), rc = new FFstrbuf();
		if (await ffParsePropFileValues(ff, '/boot/dietpi/.version', [{ start: 'G_DIETPI_VERSION_CORE=', buffer: core }, { start: 'G_DIETPI_VERSION_SUB=', buffer: sub }, { start: 'G_DIETPI_VERSION_RC=', buffer: rc }]))
			ffStrbufAppendF(r.prettyName, ' %s.%s.%s', core.chars, sub.chars, rc.chars);
		return true;
	}
	if (ffStrbufEndsWithS(ff.instance.state.platform.sysinfo.release, '+truenas')) {
		ffStrbufSetStatic(r.id, 'truenas-scale'); ffStrbufSetStatic(r.idLike, 'debian'); ffStrbufSetStatic(r.name, 'TrueNAS Scale'); ffStrbufSetStatic(r.prettyName, 'TrueNAS Scale');
		return true;
	}
	if (await ffPathExists(ff, '/usr/bin/emmabuntus_config.sh', FF_PATHTYPE_FILE)) {
		ffStrbufSetStatic(r.id, 'emmabuntus'); ffStrbufSetStatic(r.idLike, 'debian'); ffStrbufSetStatic(r.name, u8('Emmabuntüs'));
		await getDebianVersion(ff, r);
		return true;
	}
	const lsbRelease = new FFstrbuf();
	if (await ffAppendFileBuffer(ff, '/etc/lsb-release', lsbRelease) && ffStrbufContainS(lsbRelease, 'DISTRIB_ID=MX')) {
		ffStrbufSetStatic(r.id, 'mx'); ffStrbufSetStatic(r.idLike, 'debian'); ffStrbufSetStatic(r.name, 'MX');
		ffStrbufClear(r.version);
		ffParsePropLines(lsbRelease.chars, 'DISTRIB_RELEASE=', r.version);
		ffStrbufSet(r.versionID, r.version);
		ffStrbufClear(r.codename);
		ffParsePropLines(lsbRelease.chars, 'DISTRIB_CODENAME=', r.codename);
		ffStrbufClear(r.prettyName);
		ffParsePropLines(lsbRelease.chars, 'DISTRIB_DESCRIPTION=', r.prettyName);
		return true;
	}
	return false;
}

function detectFedoraVariant(r: FFOSResult): boolean {
	if (['coreos', 'kinoite', 'sericea', 'silverblue'].some(v => ffStrbufEqualS(r.variantID, v))) {
		ffStrbufAppendC(r.id, '-');
		ffStrbufAppend(r.id, r.variantID);
		ffStrbufSetStatic(r.idLike, 'fedora');
		return true;
	}
	return false;
}
async function detectBedrock(ff: FF, os: FFOSResult): Promise<boolean> {
	const restrict = ff.guest.env.BEDROCK_RESTRICT;
	if (restrict !== undefined && restrict[0] === '1') return false;
	return await parseOsRelease(ff, ROOT + '/bedrock/strata/bedrock/etc/os-release', os);
}
async function detectDeepinEnhancement(ff: FF, r: FFOSResult): Promise<void> {
	if (ffStrbufContainC(r.prettyName, '(')) return;
	const minor = new FFstrbuf(), edition = new FFstrbuf();
	if (!(await ffParsePropFileValues(ff, ETC + '/os-version', [{ start: 'MinorVersion=', buffer: minor }, { start: 'EditionName=', buffer: edition }])) || minor.length === 0) return;
	ffStrbufSet(r.versionID, minor);
	if (edition.length > 0) ffStrbufSetF(r.prettyName, '%s %s (%s)', r.name.chars, minor.chars, edition.chars);
	else ffStrbufSetF(r.prettyName, '%s %s', r.name.chars, minor.chars);
}
function detectAstraVersion(r: FFOSResult): void {
	if (r.version.length === 0) ffStrbufAppendSUntilC(r.version, r.versionID.chars, '_');
	if (r.version.length > 0) { ffStrbufAppendC(r.prettyName, ' '); ffStrbufAppend(r.prettyName, r.version); }
}

async function detectOS(ff: FF, os: FFOSResult): Promise<void> {
	if (await detectBedrock(ff, os)) return;
	await parseOsRelease(ff, ETC + '/os-release', os);
	if (os.id.length === 0 || os.version.length === 0 || os.prettyName.length === 0 || os.codename.length === 0) await parseLsbRelease(ff, ETC + '/lsb-release', os);
	if (os.id.length === 0 || os.name.length === 0 || os.prettyName.length === 0) await parseOsRelease(ff, USR + '/lib/os-release', os);
	if (os.id.length === 0 && os.name.length === 0 && os.prettyName.length === 0) {
		if (ffStrbufEqualS(ff.instance.state.platform.sysinfo.name, 'HarmonyOS')) {
			ffStrbufSetS(os.id, 'harmonyos'); ffStrbufSetS(os.idLike, 'harmonyos'); ffStrbufSetS(os.name, 'HarmonyOS'); ffStrbufSetS(os.prettyName, 'HarmonyOS');
		}
	}
}

export async function ffDetectOSImpl(ff: FF, os: FFOSResult): Promise<void> {
	await detectOS(ff, os);
	if (ffStrbufEqualS(os.id, 'ubuntu')) {
		if (!(await getUbuntuFlavour(ff, os))) {
			if (!ffStrbufEndsWithS(os.prettyName, ' (development branch)')) ffStrbufSetF(os.prettyName, '%s %s', os.name.chars, os.version.chars);
		}
	} else if (ffStrbufEqualS(os.id, 'debian')) {
		if (!(await detectDebianDerived(ff, os))) await getDebianVersion(ff, os);
	} else if (ffStrbufEqualS(os.id, 'fedora')) detectFedoraVariant(os);
	else if (ffStrbufEqualS(os.id, 'linuxmint')) {
		if (ffStrbufEqualS(os.name, 'LMDE')) { ffStrbufSetS(os.id, 'lmde'); ffStrbufSetS(os.idLike, 'linuxmint'); }
	} else if (ffStrbufEqualS(os.id, 'deepin')) await detectDeepinEnhancement(ff, os);
	else if (ffStrbufEqualS(os.id, 'astra')) detectAstraVersion(os);
}
