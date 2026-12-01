// fastfetch 2.71.0 src/detection/displayserver/linux/drm.c. ENABLE_DRM is off,
// but the build's uapi headers have <drm/drm.h>, so drm.c defines
// FF_HAVE_DRM itself and compiles drmConnectLibdrm (ioctl on /dev/dri/card*)
// before the sysfs fallback.
import type { FF } from '../../../common/ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufSubstrBefore } from '../../../common/FFstrbuf';
import { ffReadFileData } from '../../../common/impl/io_unix';
import { FFDsForceDrmType } from '../../../common/instance';
import { ffStrStartsWith } from '../../../common/strutil';
import { isspace, sprintf, strtoul } from '../../../common/libc';
import { ffEdidGetHdrCompatible, ffEdidGetManufactureDate, ffEdidGetName, ffEdidGetPhysicalSize, ffEdidGetPreferredResolutionAndRefreshRate, ffEdidGetSerial, ffEdidIsValid } from '../../../common/edidHelper';
import { ffdsAppendDisplay, type FFDisplayServerResult, FF_DISPLAY_HDR_STATUS_SUPPORTED, FF_DISPLAY_HDR_STATUS_UNSUPPORTED } from '../displayserver';
import { ffdsGetDisplayType } from './displayserver_linux';

// sscanf (modes, "%ux%u", &width, &height): the values assigned before the first mismatch
function scanModes(s: string, out: { width: number; height: number }): void {
	let i = 0;
	const num = (): number | null => {
		while (isspace(s[i])) i++;
		let j = i;
		if (s[j] === '+' || s[j] === '-') j++;
		if (!(s[j] >= '0' && s[j] <= '9')) return null;
		const [v, end] = strtoul(s, i, 10);
		i = end;
		return v;
	};
	const w = num();
	if (w === null) return;
	out.width = w;
	if (s[i] !== 'x') return;
	i++;
	const h = num();
	if (h === null) return;
	out.height = h;
}

async function drmParseSysfs(ff: FF, result: FFDisplayServerResult): Promise<string | null> {
	const drmDirPath = '/sys/class/drm/';
	const entries = await ff.guest.readDir(drmDirPath);
	if (entries === null) return 'opendir(drmDirPath) failed';
	const drmDir = new FFstrbuf();
	ffStrbufAppendS(drmDir, drmDirPath);
	const drmDirLength = drmDir.length;
	for (const entry of entries) {
		if (entry.name[0] === '.') continue;
		ffStrbufAppendS(drmDir, entry.name);
		const drmDirWithDnameLength = drmDir.length;
		ffStrbufAppendS(drmDir, '/enabled');
		const enabled = await ffReadFileData(ff, drmDir.chars, 1);
		if (enabled === null || enabled.length <= 0 || enabled[0] !== 'e') {
			ffStrbufSubstrBefore(drmDir, drmDirWithDnameLength);
			ffStrbufAppendS(drmDir, '/status');
			let buf = 'd';
			const status = await ffReadFileData(ff, drmDir.chars, 1);
			if (status !== null && status.length > 0) buf = status[0];
			if (buf !== 'c') {
				ffStrbufSubstrBefore(drmDir, drmDirLength);
				continue;
			}
		}
		const size = { width: 0, height: 0 };
		let physicalWidth = 0, physicalHeight = 0, preferredWidth = 0, preferredHeight = 0;
		let preferredRefreshRate = 0;
		const name = new FFstrbuf();
		ffStrbufSubstrBefore(drmDir, drmDirWithDnameLength);
		ffStrbufAppendS(drmDir, '/edid');
		let plainName = entry.name;
		if (ffStrStartsWith(plainName, 'card')) {
			const tmp = plainName.indexOf('-', 'card'.length);
			if (tmp >= 0) plainName = plainName.slice(tmp + 1);
		}
		ffStrbufSubstrBefore(drmDir, drmDirWithDnameLength);
		ffStrbufAppendS(drmDir, '/modes');
		// char modes[32]
		const modes = await ffReadFileData(ff, drmDir.chars, 32);
		if (modes !== null && modes.length >= 3) {
			scanModes(modes, size);
			ffStrbufAppendS(name, plainName);
		}
		// drmDir still names ".../modes" here, as in the C code, so the "EDID" is the modes file
		const edidRead = await ffReadFileData(ff, drmDir.chars, 1024);
		const edidData = edidRead ?? '';
		let edidLength = edidRead === null ? -1 : edidRead.length;
		if (edidLength > 0 && ffEdidIsValid(edidData, edidLength)) {
			ffEdidGetName(edidData, name);
			const pref = ffEdidGetPreferredResolutionAndRefreshRate(edidData);
			if (pref) [preferredWidth, preferredHeight, preferredRefreshRate] = pref;
			[physicalWidth, physicalHeight] = ffEdidGetPhysicalSize(edidData);
		} else edidLength = 0;
		const item = ffdsAppendDisplay(result, size.width, size.height, 0, 0, preferredWidth, preferredHeight, preferredRefreshRate, 0, name,
			ffdsGetDisplayType(plainName), false, 0n, physicalWidth, physicalHeight, 'sysfs-drm');
		if (item && edidLength) {
			item.hdrStatus = ffEdidGetHdrCompatible(edidData, edidLength) ? FF_DISPLAY_HDR_STATUS_SUPPORTED : FF_DISPLAY_HDR_STATUS_UNSUPPORTED;
			[item.manufactureYear, item.manufactureWeek] = ffEdidGetManufactureDate(edidData);
			ffEdidGetSerial(edidData, item.serial);
		}
		ffStrbufSubstrBefore(drmDir, drmDirLength);
	}
	return null;
}

async function drmConnectLibdrm(ff: FF, _result: FFDisplayServerResult): Promise<string | null> {
	const entries = await ff.guest.readDir('/dev/dri/');
	if (entries === null) return 'opendir(/dev/dri/) failed';
	const nSuccess = 0;
	for (const entry of entries) {
		if (entry.name[0] === '.' || !ffStrStartsWith(entry.name, 'card')) continue;
		// char powerStatusBuf[512]
		const powerStatusBuf = sprintf('/sys/class/drm/%s/device/power/runtime_status', entry.name).slice(0, 511);
		const buffer = await ffReadFileData(ff, powerStatusBuf, 'suspend'.length);
		if (buffer !== null && buffer.length > 0 && ffStrStartsWith(buffer, 'suspend')) continue;
		// openat (O_RDWR) and DRM_IOCTL_MODE_GETRESOURCES / GETCONNECTOR / GETENCODER / GETCRTC / GETFB / GETPROPBLOB
		throw Error('PENDING Guest gap: open (O_RDWR) and ioctl (DRM_IOCTL_MODE_*) on /dev/dri/' + entry.name);
	}
	return nSuccess > 0 ? null : 'No connectors found using libdrm';
}

export async function ffdsConnectDrm(ff: FF, result: FFDisplayServerResult): Promise<string | null> {
	if (ff.instance.config.general.dsForceDrm !== FFDsForceDrmType.SYSFS_ONLY) {
		if ((await drmConnectLibdrm(ff, result)) === null) return null;
	}
	return await drmParseSysfs(ff, result);
}
