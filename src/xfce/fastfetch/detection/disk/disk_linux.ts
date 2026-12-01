// fastfetch 2.71.0 src/detection/disk/disk.h, disk.c and disk_linux.c with
// the vibeOS patch (rootfs is never a disk, vkfs always is). setmntent and
// getmntent are Emscripten musl's (src/misc/mntent.c), hasmntopt too.
// SYS_statx is not defined in Emscripten's sysroot, so createTime stays 0.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufComp, ffStrbufDecodeHexEscapeSequences, ffStrbufEqual, ffStrbufEqualS, ffStrbufFirstIndexC, ffStrbufNextIndexC, ffStrbufSeparatedContainS, ffStrbufSetS, ffStrbufStartsWith, ffStrbufStartsWithS, ffStrbufSubstrBefore } from '../../common/FFstrbuf';
import { ffReadFileData, ffRealpath, S_ISBLK } from '../../common/impl/io_unix';
import { ffStrContains, ffStrEquals, ffStrStartsWith } from '../../common/strutil';
import { cstr, isspace, sprintf } from '../../common/libc';
import { qsort } from '../../common/musl_qsort';
import { fnmatch } from '../../common/musl_fnmatch';
import type { FFDiskOptions } from '../../modules/disk/disk';

export const FF_DISK_FOLDER_SEPARATOR = ':';
export const FF_DISK_VOLUME_TYPE_NONE = 0;
export const FF_DISK_VOLUME_TYPE_REGULAR_BIT = 1 << 0;
export const FF_DISK_VOLUME_TYPE_HIDDEN_BIT = 1 << 1;
export const FF_DISK_VOLUME_TYPE_EXTERNAL_BIT = 1 << 2;
export const FF_DISK_VOLUME_TYPE_SUBVOLUME_BIT = 1 << 3;
export const FF_DISK_VOLUME_TYPE_UNKNOWN_BIT = 1 << 4;
export const FF_DISK_VOLUME_TYPE_READONLY_BIT = 1 << 5;
export const FF_DISK_CALC_TYPE_FREE = 0;
export const FF_DISK_CALC_TYPE_AVAILABLE = 1;

export interface FFDisk {
	mountFrom: FFstrbuf; mountpoint: FFstrbuf; filesystem: FFstrbuf; name: FFstrbuf;
	type: number; bytesFree: bigint; bytesTotal: bigint; filesUsed: number; filesTotal: number; createTime: number;
}
interface Mntent { mnt_fsname: string; mnt_dir: string; mnt_type: string; mnt_opts: string }

// musl unescape_ent: \\ and up to three octal digits with a nonzero value
function unescape_ent(s: string): string {
	let out = '';
	let i = 0;
	while (i < s.length) {
		if (s[i] !== '\\') { out += s[i++]; continue; }
		if (s[i + 1] === '\\') { i++; out += s[i++]; continue; }
		let val = i + 1;
		let cval = 0;
		for (let j = 0; j < 3; ++j) {
			if (s[val] >= '0' && s[val] <= '7') { cval = ((cval << 3) + (s.charCodeAt(val++) - 48)) & 0xff; }
			else break;
		}
		if (cval) { out += String.fromCharCode(cval); i = val; }
		else out += s[i++];
	}
	return cstr(out);
}
// musl getmntent_r over the whole file: getline, then sscanf (linebuf,
// " %n%*[^ \t\n]%n %n%*[^ \t\n]%n %n%*[^ \t\n]%n %n%*[^ \t\n]%n %d %d", ...)
function* getmntent(text: string): Generator<Mntent> {
	let pos = 0;
	for (;;) {
		const nl = text.indexOf('\n', pos);
		// getline sets EOF on a last line without '\n', and getmntent then returns 0
		if (nl < 0) return;
		const linebuf = cstr(text.slice(pos, nl + 1));
		pos = nl + 1;
		if (!linebuf.includes('\n')) return;
		const len = linebuf.length;
		const n = new Array<number>(8).fill(len);
		let i = 0;
		for (let f = 0; f < 4; f++) {
			while (isspace(linebuf[i])) i++;
			n[2 * f] = i;
			const start = i;
			while (i < len && linebuf[i] !== ' ' && linebuf[i] !== '\t' && linebuf[i] !== '\n') i++;
			if (i === start) break;
			n[2 * f + 1] = i;
		}
		if (linebuf[n[0]] === '#' || n[1] === len) continue;
		const field = (a: number, b: number): string => unescape_ent(linebuf.slice(a, b));
		// each field ends at its own n[odd]; a missing field starts at len and is empty
		yield { mnt_fsname: field(n[0], n[1]), mnt_dir: field(n[2], Math.max(n[2], n[3])), mnt_type: field(n[4], Math.max(n[4], n[5])), mnt_opts: field(n[6], Math.max(n[6], n[7])) };
	}
}
function hasmntopt(mnt: Mntent, opt: string): boolean {
	const l = opt.length;
	let p = 0;
	const s = mnt.mnt_opts;
	for (;;) {
		if (s.startsWith(opt, p) && (p + l >= s.length || s[p + l] === ',' || s[p + l] === '=')) return true;
		const c = s.indexOf(',', p);
		if (c < 0) return false;
		p = c + 1;
	}
}

async function isPhysicalDevice(ff: FF, device: Mntent): Promise<boolean> {
	if (ffStrEquals(device.mnt_type, 'rootfs')) return false;
	if (ffStrEquals(device.mnt_type, 'vkfs')) return true;
	if (ffStrEquals(device.mnt_dir, '/')) return true;
	if (ffStrEquals(device.mnt_fsname, 'none')) return false;
	if (ffStrEquals(device.mnt_type, '9p')) return ffStrContains(device.mnt_opts, 'aname=drvfs');
	if (ffStrEquals(device.mnt_type, 'zfs')) return true;
	if (ffStrEquals(device.mnt_type, 'fuse.sshfs')) return true;
	if (!ffStrStartsWith(device.mnt_fsname, '/dev/')) return false;
	if (ffStrEquals(device.mnt_type, 'bcachefs')) return true;
	const dev = device.mnt_fsname.slice(5);
	if (ffStrStartsWith(dev, 'loop') || ffStrStartsWith(dev, 'ram') || ffStrStartsWith(dev, 'fd')) return false;
	if (ffStrStartsWith(device.mnt_dir, '/bedrock/')) return false;
	const deviceStat = await ff.guest.stat(device.mnt_fsname);
	if (deviceStat === null) return false;
	if (!S_ISBLK(deviceStat.mode)) return false;
	return true;
}

async function detectNameFromPath(ff: FF, disk: FFDisk, deviceIno: number, basePath: FFstrbuf): Promise<void> {
	const entries = await ff.guest.readDir(basePath.chars);
	if (entries === null) return;
	const basePathLength = basePath.length;
	for (const entry of entries) {
		if (entry.name[0] === '.') continue;
		ffStrbufAppendS(basePath, entry.name);
		const entryStat = await ff.guest.stat(basePath.chars);
		ffStrbufSubstrBefore(basePath, basePathLength);
		if (entryStat === null || deviceIno !== entryStat.ino) continue;
		ffStrbufAppendS(disk.name, entry.name);
		break;
	}
}

async function detectName(ff: FF, disk: FFDisk): Promise<void> {
	const deviceStat = await ff.guest.stat(disk.mountFrom.chars);
	if (deviceStat === null) return;
	const basePath = new FFstrbuf();
	ffStrbufSetS(basePath, '/dev/disk/by-label/');
	await detectNameFromPath(ff, disk, deviceStat.ino, basePath);
	if (disk.name.length === 0) {
		ffStrbufSetS(basePath, '/dev/disk/by-partlabel/');
		await detectNameFromPath(ff, disk, deviceStat.ino, basePath);
	}
	if (disk.name.length === 0) return;
	ffStrbufDecodeHexEscapeSequences(disk.name);
}

function isSubvolume(disks: FFDisk[], currentDisk: FFDisk): boolean {
	if (ffStrbufEqualS(currentDisk.mountFrom, 'drvfs')) return false;
	if (ffStrbufEqualS(currentDisk.filesystem, 'zfs')) {
		const index = ffStrbufFirstIndexC(currentDisk.mountFrom, '/');
		if (index === currentDisk.mountFrom.length) return false;
		const zpoolName = new FFstrbuf(currentDisk.mountFrom.chars.slice(0, index));
		for (let i = 0; i < disks.length - 1; i++) {
			const otherDevice = disks[i];
			if (ffStrbufEqualS(otherDevice.filesystem, 'zfs') && ffStrbufStartsWith(otherDevice.mountFrom, zpoolName)) return true;
		}
		return false;
	} else {
		for (let i = 0; i < disks.length - 1; i++) if (ffStrbufEqual(currentDisk.mountFrom, disks[i].mountFrom)) return true;
	}
	return false;
}

async function isRemovable(ff: FF, currentDisk: FFDisk): Promise<boolean> {
	if (!ffStrbufStartsWithS(currentDisk.mountFrom, '/dev/')) return false;
	// char sysBlockPartition[64]: snprintf truncates to 63 bytes
	const sysBlockPartition = sprintf('/sys/class/block/%s', currentDisk.mountFrom.chars.slice('/dev/'.length)).slice(0, 63);
	const sysBlockVolume = await ffRealpath(ff, sysBlockPartition);
	if (sysBlockVolume === null) return false;
	const lastSlash = sysBlockVolume.lastIndexOf('/');
	if (lastSlash < 0) return false;
	const removable = await ffReadFileData(ff, sysBlockVolume.slice(0, lastSlash + 1) + 'removable', 1);
	return removable !== null && removable.length > 0 && removable[0] === '1';
}

async function detectType(ff: FF, disks: FFDisk[], currentDisk: FFDisk, device: Mntent): Promise<void> {
	if (hasmntopt(device, 'x-gvfs-hide') || hasmntopt(device, 'hidden')) currentDisk.type = FF_DISK_VOLUME_TYPE_HIDDEN_BIT;
	else if (isSubvolume(disks, currentDisk)) currentDisk.type = FF_DISK_VOLUME_TYPE_SUBVOLUME_BIT;
	else if (await isRemovable(ff, currentDisk)) currentDisk.type = FF_DISK_VOLUME_TYPE_EXTERNAL_BIT;
	else currentDisk.type = FF_DISK_VOLUME_TYPE_REGULAR_BIT;
	if (hasmntopt(device, 'ro')) currentDisk.type |= FF_DISK_VOLUME_TYPE_READONLY_BIT;
}

async function detectStats(ff: FF, options: FFDiskOptions, disk: FFDisk): Promise<void> {
	const fs = await ff.guest.statvfs(disk.mountpoint.chars) ?? { bsize: 0, frsize: 0, blocks: 0, bfree: 0, bavail: 0, files: 0, ffree: 0, fsid: 0, flags: 0, namelen: 0 };
	const frsize = BigInt(fs.frsize);
	disk.bytesTotal = BigInt.asUintN(64, BigInt(fs.blocks) * frsize);
	disk.bytesFree = BigInt.asUintN(64, BigInt(options.calcType === FF_DISK_CALC_TYPE_FREE ? fs.bfree : fs.bavail) * frsize);
	if (fs.files >= fs.ffree) {
		disk.filesTotal = Number(BigInt.asUintN(32, BigInt(fs.files)));
		disk.filesUsed = (disk.filesTotal - Number(BigInt.asUintN(32, BigInt(fs.ffree)))) >>> 0;
	} else disk.filesTotal = disk.filesUsed = 0;
	disk.createTime = 0;
}

export async function ffDetectDisksImpl(ff: FF, options: FFDiskOptions, disks: FFDisk[]): Promise<string | null> {
	const mounts = await ff.guest.readFile('/proc/mounts');
	if (mounts === null) return 'setmntent("/proc/mounts", "r") == nullptr';
	for (const device of getmntent(mounts)) {
		if (options.folders.length > 0) {
			if (!ffStrbufSeparatedContainS(options.folders, device.mnt_dir, FF_DISK_FOLDER_SEPARATOR)) continue;
		} else if (!(await isPhysicalDevice(ff, device))) continue;
		if (options.hideFolders.length && ffDiskMatchesFolderPatterns(options.hideFolders, device.mnt_dir, FF_DISK_FOLDER_SEPARATOR)) continue;
		if (options.hideFS.length && ffStrbufSeparatedContainS(options.hideFS, device.mnt_type, ':')) continue;
		const disk: FFDisk = {
			type: FF_DISK_VOLUME_TYPE_NONE, mountFrom: new FFstrbuf(device.mnt_fsname), mountpoint: new FFstrbuf(device.mnt_dir),
			filesystem: new FFstrbuf(device.mnt_type), name: new FFstrbuf(), bytesFree: 0n, bytesTotal: 0n, filesUsed: 0, filesTotal: 0, createTime: 0,
		};
		disks.push(disk);
		await detectName(ff, disk);
		await detectType(ff, disks, disk, device);
		await detectStats(ff, options, disk);
	}
	return null;
}

export async function ffDetectDisks(ff: FF, options: FFDiskOptions, disks: FFDisk[]): Promise<string | null> {
	const error = await ffDetectDisksImpl(ff, options, disks);
	if (error) return error;
	if (disks.length === 0) return null;
	qsort(disks, (a, b) => ffStrbufComp(a.mountpoint, b.mountpoint));
	for (const disk of disks) if (disk.bytesTotal === 0n) disk.type |= FF_DISK_VOLUME_TYPE_UNKNOWN_BIT;
	return null;
}

export function ffDiskMatchesFolderPatterns(folders: FFstrbuf, path: string, separator: string): boolean {
	let startIndex = 0;
	while (startIndex < folders.length) {
		const sepIndex = ffStrbufNextIndexC(folders, startIndex, separator);
		const matched = fnmatch(folders.chars.slice(startIndex, sepIndex), path, 0) === 0;
		if (matched) return true;
		startIndex = sepIndex + 1;
	}
	return false;
}
