// Guest view of the filesystem: POSIX modes and ownership, symbolic links,
// umask and synthetic /proc, /dev and /sys nodes, layered in place over
// Dusk's mount table. This is a JavaScript emulation for browser workers.
// There is no Linux VFS, no real uid switching and no device drivers.
import { blockInfo, blockSnapshot, blockPath, blockRdev, openBlock, type BlockLease } from './nativeBlock';
import {
	getHostProcess,
	getHostProcessCpuTotals,
	getHostProcessRssBytes,
	listHostProcesses,
} from './hostProcessRegistry';
import { GDRIVE_MOUNT_PATH, type DriveMountProvider } from './googleDriveSync';
import type { GVfsManager } from '../gvfs/manager';
import type { GVfsMount } from '../gvfs/types';
import {
	WALLPAPER_GUEST_DIR,
	WALLPAPER_USER_PARENT,
	getBuiltinWallpaperFile,
	isBuiltinWallpaperSubdir,
	listBuiltinWallpaperDir,
	prefetchDefaultWallpaper,
	readBuiltinWallpaperBytes,
} from './builtinWallpapers.mjs';
import { getNetworkState } from './networkState';
import { procNetFiles, sysClassNet } from '../userland/net-tools/netinfo';
import type { FSBackend, ProcessManager } from '@nightnetwork/dusk';
import {
	fsError,
	GUEST_GID,
	GUEST_UID,
	normalizePath,
	S_IFCHR,
	S_IFDIR,
	S_IFLNK,
	S_IFMT,
	S_IFREG,
	type FSCaller,
	type GuestFsBackend,
	type GuestStat,
} from './guestFs';

// The desktop user acting through host APIs: uid 1000, no /proc/self.
export const DESKTOP_USER: FSCaller = { pid: 0 };

export type IpcReply = { value?: unknown; error?: string };
export type IpcFunc = (message: Record<string, unknown>, send: (reply: IpcReply) => void) => void;
export type IpcTable = Record<string, IpcFunc>;
export type ProcessState = 'R' | 'S' | 'T';
// The layout's openHandle after installGuestVfs: mode is open(2)'s third
// argument, applied less the caller's umask when O_CREAT creates the file.
// Dusk's FSBackend type has no such parameter.
export type OpenHandleWithMode = (
	path: string,
	flags: number,
	caller?: FSCaller,
	mode?: number
) => Promise<{ handle: number; size: number; appendOnly: boolean }>;

export interface GuestStatFs {
	type: string;
	totalBytes: number | null;
	freeBytes: number | null;
	availableBytes: number | null;
	usedBytes?: number;
	filesystemId: string;
	maxNameLength?: number;
	capacityScope?: 'origin' | 'mount' | 'shared-kernel';
}
export interface GuestVfs {
	statfs(path: string, caller?: FSCaller): Promise<GuestStatFs>;
	stat(path: string, caller?: FSCaller): Promise<GuestStat>;
	lstat(path: string, caller?: FSCaller): Promise<GuestStat>;
	chmod(path: string, mode: number, caller?: FSCaller): Promise<void>;
	chown(path: string, uid: number, gid: number, caller?: FSCaller, follow?: boolean): Promise<void>;
	utimes(path: string, atimeMs: number, mtimeMs: number, caller?: FSCaller): Promise<void>;
	symlink(target: string, path: string, caller?: FSCaller): Promise<void>;
	renameNoReplace(from: string, to: string, caller?: FSCaller): Promise<void>;
	readlink(path: string, caller?: FSCaller): Promise<string>;
	realpath(path: string, caller?: FSCaller): Promise<string>;
	access(path: string, mode: number, caller?: FSCaller): Promise<void>;
	umask(pid: number, mask?: number): number;
	// Job control reports stopped processes through /proc/<pid>/status.
	processState: (pid: number) => ProcessState;
	// Batch write UTF-8 files, coalescing persistent OPFS paths into one journal publish.
	writeTextBatch?(entries: ReadonlyArray<readonly [path: string, text: string]>): Promise<void>;
	// Register or clear the /mnt/gdrive DriveFS provider.
	mountDrive?(provider: DriveMountProvider | null): void;
	// Attach or clear the GVfs mount manager (/run/user/1000/gvfs and /mnt/*).
	attachGVfs?(manager: GVfsManager | null): void;
}

const HOME = '/home/user';
const PROJECT = '/project';
const MAX_LINK_HOPS = 40;
const DEFAULT_UMASK = 0o022;
const O_ACCMODE = 3;
const O_CREAT = 64;
const O_EXCL = 128;
const O_NOFOLLOW = 0o400000;
const O_TRUNC = 512;
const O_APPEND = 1024;

type Area = 'persistent' | 'memory' | 'home' | 'proc' | 'dev' | 'sys' | 'bin' | 'gdrive' | 'gvfs';
interface Meta {
	mode?: number;
	uid?: number;
	gid?: number;
	target?: string;
	atimeMs?: number;
	mtimeMs?: number;
	ctimeMs?: number;
}
interface Owner {
	mode: number;
	uid: number;
	gid: number;
}
interface VirtualHandle {
	path: string;
	bytes: Uint8Array;
	device?: string;
	block?: BlockLease;
	driveRelPath?: string;
	gvfsTarget?: { mount: GVfsMount; relPath: string };
	dirty?: boolean;
	flags?: number;
	closed: boolean;
}

const encoder = new TextEncoder();
const under = (path: string, prefix: string): boolean => path === prefix || path.startsWith(prefix + '/');
const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';
const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const join = (parent: string, name: string): string => (parent === '/' ? '/' + name : parent + '/' + name);
const hashPath = (path: string): number => {
	let hash = 0x811c9dc5;
	for (let index = 0; index < path.length; index++) hash = Math.imul(hash ^ path.charCodeAt(index), 0x01000193) >>> 0;
	return hash || 1;
};
const latin = (bytes: Uint8Array): string => {
	let text = '';
	for (let index = 0; index < bytes.length; index += 8192)
		text += String.fromCharCode(...bytes.subarray(index, Math.min(bytes.length, index + 8192)));
	return text;
};
const errorText = (error: unknown): string => {
	if (error instanceof Error)
		return (error as Error & { code?: string }).code ? error.message : error.name + ': ' + error.message;
	return String(error);
};

// Minor/major numbers follow Linux conventions so tools that inspect rdev
// see familiar values. Reads and writes are emulated in JavaScript.
const devices: Record<string, { rdev: number; read: () => Uint8Array; write: 'discard' | 'ENOSPC' }> = {
	null: { rdev: (1 << 8) | 3, read: () => new Uint8Array(0), write: 'discard' },
	zero: { rdev: (1 << 8) | 5, read: () => new Uint8Array(65536), write: 'discard' },
	full: { rdev: (1 << 8) | 7, read: () => new Uint8Array(65536), write: 'ENOSPC' },
	random: { rdev: (1 << 8) | 8, read: () => crypto.getRandomValues(new Uint8Array(4096)), write: 'discard' },
	urandom: { rdev: (1 << 8) | 9, read: () => crypto.getRandomValues(new Uint8Array(4096)), write: 'discard' },
	tty: { rdev: 5 << 8, read: () => new Uint8Array(0), write: 'discard' },
	stdin: { rdev: 136 << 8, read: () => new Uint8Array(0), write: 'discard' },
	stdout: { rdev: 136 << 8, read: () => new Uint8Array(0), write: 'discard' },
	stderr: { rdev: 136 << 8, read: () => new Uint8Array(0), write: 'discard' },
};

const sysTree = (): Record<string, string | null> => {
	const cpus = Math.max(1, navigator.hardwareConcurrency || 1);
	const range = cpus === 1 ? '0\n' : '0-' + (cpus - 1) + '\n';
	const tree: Record<string, string | null> = {
		'/sys': null,
		'/sys/block': null,
		'/sys/bus': null,
		'/sys/class': null,
		'/sys/class/net': null,
		'/sys/class/net/lo': null,
		'/sys/class/net/lo/address': '00:00:00:00:00:00\n',
		'/sys/class/net/lo/mtu': '65536\n',
		'/sys/class/net/lo/operstate': 'unknown\n',
		'/sys/devices': null,
		'/sys/devices/system': null,
		'/sys/devices/system/cpu': null,
		'/sys/devices/system/cpu/online': range,
		'/sys/devices/system/cpu/possible': range,
		'/sys/devices/system/cpu/present': range,
		'/sys/firmware': null,
		'/sys/fs': null,
		'/sys/kernel': null,
		'/sys/kernel/vibeos_runtime': 'browser-worker\n',
		'/sys/power': null,
	};
	return {...tree,...sysClassNet(getNetworkState()),...blockSnapshot().sys};
};

export const installGuestVfs = (manager: ProcessManager, layout: FSBackend, persistent: GuestFsBackend): GuestVfs => {
	prefetchDefaultWallpaper();
	const base = { ...layout } as FSBackend & {renameNoReplace(from:string,to:string,caller?:FSCaller):Promise<void>};
	const meta = new Map<string, Meta>([['/etc/mtab',{target:'/proc/self/mounts',mode:0o777,uid:0,gid:0}]]);
	const umasks = new Map<number, number>();
	const handles = new Map<number, VirtualHandle>();
	let nextHandle = 0x40000000;
	const bootTime = performance.timeOrigin;
	let driveMount: DriveMountProvider | null = null;
	let stopDriveSub: (() => void) | null = null;
	let gvfs: GVfsManager | null = null;
	let stopGvfsSub: (() => void) | null = null;
	const extraSubscribers = new Set<(event: { type: string; path: string }) => void>();

	const callerPid = (caller?: FSCaller): number => (caller && Number.isSafeInteger(caller.pid) ? caller.pid : 0);
	// Calls without a caller come from the kernel itself and are privileged.
	// Guest IPC and DESKTOP_USER act as uid 1000.
	const uidOf = (caller?: FSCaller): number => (caller ? GUEST_UID : 0);
	const areaOf = (path: string): Area => {
		if (under(path, HOME + '/.local/share/vibeos')) return 'memory';
		if (under(path, HOME) || under(path, PROJECT)) return 'persistent';
		if (driveMount?.isMounted() && under(path, GDRIVE_MOUNT_PATH)) return 'gdrive';
		if (gvfs && (gvfs.resolvePosixPath(path) !== null || gvfs.isVirtualAncestorDir(path))) return 'gvfs';
		if (under(path, '/proc')) return 'proc';
		if (under(path, '/dev')) return 'dev';
		if (under(path, '/sys')) return 'sys';
		if (under(path, '/bin')) return 'bin';
		if (path === '/home') return 'home';
		return 'memory';
	};
	const driveRel = (path: string): string => path.slice(GDRIVE_MOUNT_PATH.length) || '/';
	const backendPath = (path: string): string => (under(path, PROJECT) ? path : path.slice(HOME.length) || '/');
	// Errors from the persistent store name store paths; report guest paths.
	const guestPathOf = (path: string): string => (under(path, PROJECT) ? path : path === '/' ? HOME : HOME + path);
	const retarget = (error: unknown): never => {
		const e = error as { path?: unknown; code?: unknown; message?: unknown };
		if (e && typeof e.path === 'string' && typeof e.code === 'string' && typeof e.message === 'string') {
			const guest = guestPathOf(e.path);
			(error as Error).message = e.message.replace("'" + e.path + "'", "'" + guest + "'");
			e.path = guest;
		}
		throw error;
	};
	for (const key of Object.keys(persistent) as Array<keyof GuestFsBackend>) {
		const method = persistent[key];
		if (typeof method !== 'function' || key === 'subscribe' || key === 'cachedInodes') continue;
		(persistent as unknown as Record<string, unknown>)[key] = (...args: unknown[]): Promise<unknown> =>
			(method as (...values: unknown[]) => Promise<unknown>).apply(persistent, args).catch(retarget);
	}
	const umaskOf = (pid: number): number => {
		for (let current = pid, depth = 0; current > 0 && depth < 64; depth++) {
			const mask = umasks.get(current);
			if (mask !== undefined) return mask;
			const record = manager.getProcessRecord(current);
			if (!record || record.ppid === current) break;
			current = record.ppid;
		}
		return DEFAULT_UMASK;
	};

	// Symbolic link lookup never awaits: persistent links come from the
	// journal generation this tab loaded last, memory links from `meta`.
	const linkTarget = (path: string, caller?: FSCaller): string | undefined => {
		switch (areaOf(path)) {
			case 'persistent':
				return persistent.cachedInodes().get(backendPath(path))?.target;
			case 'memory':
				return meta.get(path)?.target;
			case 'proc': {
				if (path === '/proc/self') return callerPid(caller) > 0 ? String(callerPid(caller)) : undefined;
				if (path === '/proc/mounts') return 'self/mounts';
				const match = /^\/proc\/(\d+)\/(cwd|exe)$/.exec(path);
				if (!match) return undefined;
				const pid = Number(match[1]);
				const record = manager.getProcessRecord(pid);
				if (record) return match[2] === 'cwd' ? record.cwd : record.execPath;
				const host = getHostProcess(pid);
				if (!host) return undefined;
				return match[2] === 'cwd' ? host.cwd : host.execPath;
			}
			default:
				return undefined;
		}
	};
	const resolve = (path: string, follow: boolean, caller?: FSCaller, syscall = 'stat'): string => {
		normalizePath(path);
		let pending = path.split('/').filter((part) => part && part !== '.');
		let current = '';
		let hops = 0;
		while (pending.length) {
			const part = pending.shift()!;
			if (part === '..') {
				current = current.slice(0, current.lastIndexOf('/'));
				continue;
			}
			const next = current + '/' + part;
			if (!pending.length && !follow) {
				current = next;
				break;
			}
			const target = linkTarget(next, caller);
			if (target === undefined) {
				current = next;
				continue;
			}
			if (++hops > MAX_LINK_HOPS) throw fsError('ELOOP', syscall, path);
			if (target.startsWith('/')) current = '';
			pending = [...target.split('/').filter((piece) => piece && piece !== '.'), ...pending];
		}
		return current || '/';
	};
	const resolveEntry = (path: string, caller?: FSCaller, syscall = 'lstat'): string => {
		const normalized = normalizePath(path);
		if (normalized === '/') return '/';
		return join(resolve(parentOf(normalized), true, caller, syscall), baseOf(normalized));
	};

	const memoryDefaults = (path: string, directory: boolean): Owner => {
		if (path === '/tmp' || path === '/var/tmp') return { mode: 0o1777, uid: 0, gid: 0 };
		if (path === '/root') return { mode: 0o700, uid: 0, gid: 0 };
		return { mode: directory ? 0o755 : 0o644, uid: 0, gid: 0 };
	};
	const ownerOf = (path: string, directory: boolean): Owner => {
		switch (areaOf(path)) {
			case 'persistent': {
				const inode = persistent.cachedInodes().get(backendPath(path));
				return {
					mode: inode?.mode ?? (directory ? 0o755 : 0o644),
					uid: inode?.uid ?? GUEST_UID,
					gid: inode?.gid ?? GUEST_GID,
				};
			}
			case 'memory': {
				const defaults = memoryDefaults(path, directory);
				const entry = meta.get(path);
				return {
					mode: entry?.mode ?? defaults.mode,
					uid: entry?.uid ?? defaults.uid,
					gid: entry?.gid ?? defaults.gid,
				};
			}
			case 'dev':
				return path === '/dev' ? { mode: 0o755, uid: 0, gid: 0 } : { mode: 0o666, uid: 0, gid: 0 };
			case 'home':
				return { mode: 0o755, uid: 0, gid: 0 };
			case 'gdrive':
				return { mode: directory ? 0o755 : 0o644, uid: GUEST_UID, gid: GUEST_GID };
			case 'gvfs': {
				const resolved = gvfs?.resolvePosixPath(path);
				const ro = !resolved || resolved.mount.readOnly;
				return { mode: directory ? (ro ? 0o555 : 0o755) : ro ? 0o444 : 0o644, uid: GUEST_UID, gid: GUEST_GID };
			}
			default:
				return { mode: directory ? 0o555 : 0o444, uid: 0, gid: 0 };
		}
	};
	const permits = (owner: Owner, want: number, uid: number): boolean => {
		if (uid === 0) return true;
		const bits =
			owner.uid === uid
				? (owner.mode >> 6) & 7
				: owner.gid === GUEST_GID
					? (owner.mode >> 3) & 7
					: owner.mode & 7;
		return (bits & want) === want;
	};
	const demand = (
		path: string,
		want: number,
		caller: FSCaller | undefined,
		syscall: string,
		directory = false
	): void => {
		if (!permits(ownerOf(path, directory), want, uidOf(caller))) throw fsError('EACCES', syscall, path);
	};
	const demandParent = (path: string, caller: FSCaller | undefined, syscall: string): void =>
		demand(parentOf(path), 3, caller, syscall, true);
	const demandSticky = (path: string, caller: FSCaller | undefined, syscall: string): void => {
		const uid = uidOf(caller);
		if (uid === 0) return;
		const parent = ownerOf(parentOf(path), true);
		if (!(parent.mode & 0o1000) || parent.uid === uid) return;
		if (ownerOf(path, false).uid !== uid) throw fsError('EPERM', syscall, path);
	};
	const demandOwner = (path: string, caller: FSCaller | undefined, syscall: string, directory = false): void => {
		const uid = uidOf(caller);
		if (uid !== 0 && ownerOf(path, directory).uid !== uid) throw fsError('EPERM', syscall, path);
	};
	const readOnly = (path: string, syscall: string): never => {
		throw fsError(areaOf(path) === 'bin' ? 'EROFS' : 'EACCES', syscall, path);
	};

	const synthetic = (path: string, type: number, permissions: number, size = 0, rdev = 0, owner = 0): GuestStat => ({
		isFile: type === S_IFREG,
		isDirectory: type === S_IFDIR,
		isSymlink: type === S_IFLNK,
		size,
		mtimeMs: bootTime,
		atimeMs: bootTime,
		ctimeMs: bootTime,
		birthtimeMs: bootTime,
		mode: type | permissions,
		uid: owner,
		gid: owner,
		nlink: type === S_IFDIR ? 2 : 1,
		ino: hashPath(path),
		dev: areaOf(path) === 'proc' ? 4 : areaOf(path) === 'sys' ? 5 : 6,
		rdev,
		blksize: 4096,
		blocks: 0,
	});

	// /proc
	const processName = (pid: number): string => {
		const record = manager.getProcessRecord(pid);
		if (record) {
			const name = record.title || record.argv0 || 'unknown';
			return (name.split('/').pop() || name).slice(0, 15);
		}
		const host = getHostProcess(pid);
		if (host) return host.comm.slice(0, 15);
		return 'unknown';
	};
	const state = (pid: number, caller?: FSCaller): ProcessState => {
		if (pid === callerPid(caller)) return 'R';
		const host = getHostProcess(pid);
		if (host) return host.state;
		return vfs.processState(pid);
	};
	const stateLabel: Record<ProcessState, string> = { R: 'R (running)', S: 'S (sleeping)', T: 'T (stopped)' };
	const procTop = (): Record<string, () => string> => ({
		cpuinfo: () => {
			const cpus = Math.max(1, navigator.hardwareConcurrency || 1);
			let text = '';
			for (let index = 0; index < cpus; index++)
				text +=
					'processor\t: ' +
					index +
					'\nvendor_id\t: browser\nmodel name\t: vibeOS browser worker CPU (no host CPU details)\n' +
					'cpu cores\t: ' +
					cpus +
					'\nflags\t\t:\n\n';
			return text;
		},
		partitions: () => blockSnapshot().partitions,
		filesystems: () => 'nodev\tproc\nnodev\tsysfs\nnodev\tdevtmpfs\nnodev\ttmpfs\nnodev\topfs\n',
		loadavg: () => {
			const pids = manager.activePids();
			const hosts = listHostProcesses();
			const allPids = [...pids, ...hosts.map((h) => h.pid)];
			const running = 1 + hosts.filter((h) => h.state === 'R').length;
			return '0.00 0.00 0.00 ' + running + '/' + allPids.length + ' ' + Math.max(0, ...allPids) + '\n';
		},
		meminfo: () => {
			const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
			const heap =
				(performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0;
			const hostRss = getHostProcessRssBytes();
			const total = Math.round(memory * 1024 * 1024);
			const available = Math.max(0, total - Math.round((heap + hostRss) / 1024));
			const row = (name: string, value: number): string =>
				(name + ':').padEnd(16) + String(value).padStart(10) + ' kB\n';
			return (
				row('MemTotal', total) +
				row('MemFree', available) +
				row('MemAvailable', available) +
				row('SwapTotal', 0) +
				row('SwapFree', 0)
			);
		},
		mounts: () =>
			[
				'memfs / memfs rw 0 0',
				'proc /proc proc rw,nosuid,nodev,noexec 0 0',
				'sysfs /sys sysfs ro,nosuid,nodev,noexec 0 0',
				'devtmpfs /dev devtmpfs rw,nosuid 0 0',
				'dusk-bin /bin dusk-bin ro 0 0',
				'opfs ' + HOME + ' opfs rw 0 0',
				'opfs ' + PROJECT + ' opfs rw 0 0',
				...(driveMount?.isMounted() ? ['gdrive ' + GDRIVE_MOUNT_PATH + ' fuse.drivefs rw,nosuid,nodev 0 0'] : []),
				...(gvfs ? gvfs.formatProcMounts() : []),
			].join('\n') + '\n' + blockSnapshot().mounts,
		stat: () => {
			const cores = Math.max(1, navigator.hardwareConcurrency || 1);
			const hostCpu = getHostProcessCpuTotals();
			const user = Math.floor(hostCpu.userMicros / 10000);
			const system = Math.floor(hostCpu.systemMicros / 10000);
			const capacity = Math.floor(((Date.now() - bootTime) * cores) / 10);
			const idle = Math.max(0, capacity - user - system);
			const totalProcs = manager.activePids().length + listHostProcesses().length;
			return (
				'cpu  ' +
				user +
				' 0 ' +
				system +
				' ' +
				idle +
				' 0 0 0 0 0 0\nbtime ' +
				Math.floor(bootTime / 1000) +
				'\nprocesses ' +
				totalProcs +
				'\nprocs_running ' +
				(1 + hostCpu.runningCount) +
				'\n'
			);
		},
		uptime: () => ((Date.now() - bootTime) / 1000).toFixed(2) + ' 0.00\n',
		version: () => 'vibeOS version 0.1.0 (browser worker userspace, not a Linux kernel) #1\n',
	});
	const procSys: Record<string, () => string> = {
		'/proc/sys/kernel/hostname': () => getNetworkState().hostname + '\n',
		'/proc/sys/kernel/ostype': () => 'vibeOS\n',
		'/proc/sys/kernel/osrelease': () => '0.1.0\n',
		'/proc/sys/kernel/pid_max': () => '4194304\n',
	};
	const procDirs = new Set(['/proc', '/proc/sys', '/proc/sys/kernel', '/proc/net']);
	// /proc/net/{dev,route,if_inet6,arp,tcp,udp,...} from the page network state (src/dom/networkState.ts)
	const procNet = procNetFiles(getNetworkState);
	const procNetOf = (path: string): (() => string) | undefined =>
		path.startsWith('/proc/net/') && Object.hasOwn(procNet, path.slice('/proc/net/'.length)) ? procNet[path.slice('/proc/net/'.length)] : undefined;
	const pidFiles: Record<string, (pid: number, caller?: FSCaller) => string> = {
		cmdline: (pid) => {
			const record = manager.getProcessRecord(pid);
			if (record) return (record.argv ?? []).join('\0') + '\0';
			const host = getHostProcess(pid);
			return (host?.cmdline ?? []).join('\0') + '\0';
		},
		comm: (pid) => processName(pid) + '\n',
		environ: (pid, caller) => {
			if (callerPid(caller) !== pid) throw fsError('EACCES', 'open', '/proc/' + pid + '/environ');
			return (
				Object.entries(manager.getProcessRecord(pid)?.env ?? {})
					.map(([key, value]) => key + '=' + value)
					.join('\0') + '\0'
			);
		},
		stat: (pid, caller) => {
			const clock = (us?: number) => Math.floor((us ?? 0) / 10000);
			const record = manager.getProcessRecord(pid) as
				| (NonNullable<ReturnType<ProcessManager['getProcessRecord']>> & {
						nice?: number;
						threadCount?: number;
						userMicros?: number;
						systemMicros?: number;
						childUserMicros?: number;
						childSystemMicros?: number;
				  })
				| undefined;
			if (record) {
				const ticks = Math.max(0, Math.floor((record.startTime - bootTime) / 10));
				const nice = record.nice ?? 0;
				return (
					[
						pid,
						'(' + processName(pid) + ')',
						state(pid, caller),
						record.ppid,
						record.pgid,
						record.pgid,
						0,
						-1,
						0,
						0,
						0,
						0,
						0,
						clock(record.userMicros),
						clock(record.systemMicros),
						clock(record.childUserMicros),
						clock(record.childSystemMicros),
						20 + nice,
						nice,
						record.threadCount ?? 0,
						0,
						ticks,
						0,
						0,
					].join(' ') + '\n'
				);
			}
			const host = getHostProcess(pid)!;
			const ticks = Math.max(0, Math.floor((host.startTime - bootTime) / 10));
			return (
				[
					pid,
					'(' + host.comm.slice(0, 15) + ')',
					host.state,
					host.ppid,
					host.pgid,
					host.pgid,
					0,
					-1,
					0,
					0,
					0,
					0,
					0,
					clock(host.userMicros),
					clock(host.systemMicros),
					0,
					0,
					20 + host.nice,
					host.nice,
					host.threadCount,
					0,
					ticks,
					host.vsizeBytes,
					Math.floor(host.rssBytes / 65536),
				].join(' ') + '\n'
			);
		},
		statm: (pid) => {
			const host = getHostProcess(pid);
			if (host) return Math.ceil(host.vsizeBytes / 65536) + ' ' + Math.floor(host.rssBytes / 65536) + ' 0 0 0 0 0\n';
			return '0 0 0 0 0 0 0\n';
		},
		status: (pid, caller) => {
			const record = manager.getProcessRecord(pid);
			if (record) {
				return (
					[
						'Name:\t' + processName(pid),
						'Umask:\t' + umaskOf(pid).toString(8).padStart(4, '0'),
						'State:\t' + stateLabel[state(pid, caller)],
						'Tgid:\t' + pid,
						'Pid:\t' + pid,
						'PPid:\t' + record.ppid,
						'TracerPid:\t0',
						'Uid:\t1000\t1000\t1000\t1000',
						'Gid:\t1000\t1000\t1000\t1000',
						'Groups:\t1000',
						'Threads:\t1',
					].join('\n') + '\n'
				);
			}
			const host = getHostProcess(pid)!;
			return (
				[
					'Name:\t' + host.comm.slice(0, 15),
					'Umask:\t0022',
					'State:\t' + stateLabel[host.state],
					'Tgid:\t' + pid,
					'Pid:\t' + pid,
					'PPid:\t' + host.ppid,
					'TracerPid:\t0',
					'Uid:\t1000\t1000\t1000\t1000',
					'Gid:\t1000\t1000\t1000\t1000',
					'Groups:\t1000',
					'VmSize:\t' + Math.round(host.vsizeBytes / 1024) + ' kB',
					'VmRSS:\t' + Math.round(host.rssBytes / 1024) + ' kB',
					'Threads:\t' + host.threadCount,
					'VibeosRuntime:\t' + host.runtime,
				].join('\n') + '\n'
			);
		},
	};
	const procPid = (path: string): { pid: number; rest: string } | null => {
		const match = /^\/proc\/(\d+)(?:\/(.*))?$/.exec(path);
		if (!match) return null;
		const pid = Number(match[1]);
		return manager.getProcessRecord(pid) || getHostProcess(pid) ? { pid, rest: match[2] ?? '' } : null;
	};
	const procRead = (path: string, caller?: FSCaller): string => {
		if(/^\/proc\/(?:self|\d+)\/mounts$/.test(path))return procTop().mounts();
		const top = procTop()[path.slice('/proc/'.length)];
		if (top) return top();
		if (procSys[path]) return procSys[path]();
		const net = procNetOf(path);
		if (net) return net();
		const entry = procPid(path);
		const file = entry && pidFiles[entry.rest];
		if (file) return file(entry.pid, caller);
		if (procDirs.has(path) || (entry && entry.rest === '')) throw fsError('EISDIR', 'read', path);
		throw fsError('ENOENT', 'open', path);
	};
	const procStat = (path: string, caller?: FSCaller): GuestStat => {
		if(/^\/proc\/(?:self|\d+)\/mounts$/.test(path))return synthetic(path,S_IFREG,0o444);
		if (procDirs.has(path)) return synthetic(path, S_IFDIR, 0o555);
		if (path === '/proc/self' && callerPid(caller) > 0)
			return synthetic(path, S_IFLNK, 0o777, String(callerPid(caller)).length);
		if (path === '/proc/mounts') return synthetic(path, S_IFLNK, 0o777, 11);
		if (procTop()[path.slice('/proc/'.length)] || procSys[path] || procNetOf(path)) return synthetic(path, S_IFREG, 0o444);
		const entry = procPid(path);
		if (entry && entry.rest === '') return synthetic(path, S_IFDIR, 0o555, 0, 0, GUEST_UID);
		if (entry && (entry.rest === 'cwd' || entry.rest === 'exe'))
			return synthetic(path, S_IFLNK, 0o777, 0, 0, GUEST_UID);
		if (entry && pidFiles[entry.rest])
			return synthetic(path, S_IFREG, entry.rest === 'environ' ? 0o400 : 0o444, 0, 0, GUEST_UID);
		throw fsError('ENOENT', 'stat', path);
	};
	const procList = (path: string): string[] => {
		if (path === '/proc') {
			const pids = new Set<string>([
				...manager.activePids().map(String),
				...listHostProcesses().map((host) => String(host.pid)),
			]);
			return [...Object.keys(procTop()), 'net', 'self', 'sys', ...pids].sort((a, b) =>
				a.localeCompare(b, 'en', { numeric: true })
			);
		}
		if (path === '/proc/sys') return ['kernel'];
		if (path === '/proc/net') return Object.keys(procNet).sort();
		if (path === '/proc/sys/kernel') return Object.keys(procSys).map(baseOf).sort();
		const entry = procPid(path);
		if (entry && entry.rest === '') return [...Object.keys(pidFiles), 'cwd', 'exe'].sort();
		procStat(path);
		throw fsError('ENOTDIR', 'scandir', path);
	};

	// /dev and /sys
	const deviceOf = (path: string): string | undefined => {
		const name = path.slice('/dev/'.length);
		return Object.hasOwn(devices, name) ? name : undefined;
	};
	const devStat = (path: string): GuestStat => {
		if (path === '/dev') return synthetic(path, S_IFDIR, 0o755);
		const info=blockInfo(path);
		if(info)return synthetic(path,0o060000,info.readOnly?0o440:0o660,0,blockRdev(info));
		const name = deviceOf(path);
		if (!name) throw fsError('ENOENT', 'stat', path);
		return synthetic(
			path,
			S_IFCHR,
			name === 'stdin' || name === 'stdout' || name === 'stderr' ? 0o620 : 0o666,
			0,
			devices[name].rdev
		);
	};
	const sysStat = (path: string): GuestStat => {
		const tree = sysTree();
		if (!Object.hasOwn(tree, path)) throw fsError('ENOENT', 'stat', path);
		const content = tree[path];
		return content === null
			? synthetic(path, S_IFDIR, 0o555)
			: synthetic(path, S_IFREG, 0o444, encoder.encode(content).length);
	};
	const sysRead = (path: string): string => {
		const content = sysTree()[path];
		if (content === undefined) throw fsError('ENOENT', 'open', path);
		if (content === null) throw fsError('EISDIR', 'read', path);
		return content;
	};
	const sysList = (path: string): string[] => {
		if (sysStat(path).isFile) throw fsError('ENOTDIR', 'scandir', path);
		return Object.keys(sysTree())
			.filter((key) => key !== path && parentOf(key) === path)
			.map(baseOf)
			.sort();
	};
	const syntheticBytes = (path: string, caller?: FSCaller): Uint8Array | null => {
		const area = areaOf(path);
		if (area === 'proc') return encoder.encode(procRead(path, caller));
		if (area === 'sys') return encoder.encode(sysRead(path));
		if (area === 'dev' && path !== '/dev') {
			const name = deviceOf(path);
			if (!name) throw fsError('ENOENT', 'open', path);
			return devices[name].read();
		}
		return null;
	};

	// Memory-backed (ephemeral) metadata bookkeeping.
	const forgetMemory = (path: string): void => {
		for (const key of [...meta.keys()]) if (under(key, path)) meta.delete(key);
	};
	const moveMemory = (from: string, to: string): void => {
		forgetMemory(to);
		for (const [key, value] of [...meta]) {
			if (!under(key, from)) continue;
			meta.delete(key);
			meta.set(to + key.slice(from.length), value);
		}
	};
	const modeFor = (caller: FSCaller | undefined, directory: boolean, requested?: number): number => {
		const pid = callerPid(caller);
		const mask = pid > 0 ? umaskOf(pid) : DEFAULT_UMASK;
		return (requested ?? (directory ? 0o777 : 0o666)) & ~mask & 0o7777;
	};
	const created = async (
		path: string,
		caller: FSCaller | undefined,
		directory: boolean,
		requested?: number
	): Promise<void> => {
		const mode = modeFor(caller, directory, requested);
		const area = areaOf(path);
		if (area === 'memory') {
			// Seeded system files have no record and stay root-owned. Anything
			// created afterwards belongs to the desktop user, host or guest.
			meta.set(path, { mode, uid: GUEST_UID, gid: GUEST_GID });
		} else if (area === 'persistent' && mode !== (directory ? 0o755 : 0o644)) {
			await persistent.chmod(backendPath(path), mode);
		}
	};
	const statAt = async (path: string, caller: FSCaller | undefined, syscall: string): Promise<GuestStat> => {
		switch (areaOf(path)) {
			case 'persistent': {
				const wpFile = getBuiltinWallpaperFile(path);
				if (wpFile) return synthetic(path, S_IFREG, 0o644, wpFile.size);
				if (isBuiltinWallpaperSubdir(path)) return synthetic(path, S_IFDIR, 0o755);
				return persistent.lstat(backendPath(path));
			}
			case 'gdrive':
				return driveMount!.stat(driveRel(path));
			case 'gvfs': {
				if (gvfs?.isVirtualAncestorDir(path)) return synthetic(path, S_IFDIR, 0o755);
				const resolved = gvfs?.resolvePosixPath(path);
				if (!resolved) throw fsError('ENOENT', syscall, path);
				const st = await resolved.mount.backend.stat(resolved.relPath);
				return {
					...st,
					dev: st.dev ?? 0,
					birthtimeMs: st.birthtimeMs ?? st.mtimeMs,
				};
			}
			case 'proc':
				return procStat(path, caller);
			case 'dev':
				return devStat(path);
			case 'sys':
				return sysStat(path);
			case 'home':
				return synthetic(path, S_IFDIR, 0o755);
			case 'bin': {
				const raw = await base.stat(path, caller);
				return synthetic(path, raw.isDirectory ? S_IFDIR : S_IFREG, 0o755, raw.size);
			}
			default: {
				if(path==='/etc/mtab')return synthetic(path,S_IFLNK,0o777,17);
				const wpFile = getBuiltinWallpaperFile(path);
				if (wpFile) return synthetic(path, S_IFREG, 0o644, wpFile.size);
				if (isBuiltinWallpaperSubdir(path)) return synthetic(path, S_IFDIR, 0o755);
				let raw;
				try {
					raw = await base.stat(path, caller);
				} catch (error) {
					if (path === WALLPAPER_GUEST_DIR) return synthetic(path, S_IFDIR, 0o755);
					throw (error as { code?: string }).code ? error : fsError('ENOENT', syscall, path);
				}
				const entry = meta.get(path) ?? {};
				const owner = ownerOf(path, raw.isDirectory);
				const link = entry.target !== undefined;
				const type = link ? S_IFLNK : raw.isDirectory ? S_IFDIR : S_IFREG;
				const size = link ? encoder.encode(entry.target!).length : raw.size;
				const mtimeMs = entry.mtimeMs ?? raw.mtimeMs;
				return {
					...raw,
					isFile: type === S_IFREG,
					isDirectory: type === S_IFDIR,
					isSymlink: link,
					size,
					mtimeMs,
					atimeMs: entry.atimeMs ?? raw.atimeMs,
					ctimeMs: Math.max(entry.ctimeMs ?? 0, raw.ctimeMs),
					mode: type | (link ? 0o777 : owner.mode),
					uid: owner.uid,
					gid: owner.gid,
					nlink: raw.isDirectory ? 2 : 1,
					ino: hashPath(path),
					dev: 3,
					rdev: 0,
					blksize: 4096,
					blocks: Math.ceil(size / 512),
				};
			}
		}
	};
	const existsAt = async (path: string, caller?: FSCaller): Promise<boolean> => {
		try {
			await statAt(path, caller, 'access');
			return true;
		} catch {
			return false;
		}
	};
	const prepareWrite = async (path: string, caller: FSCaller | undefined, syscall: string): Promise<boolean> => {
		const area = areaOf(path);
		if (area === 'proc' || area === 'sys' || area === 'bin' || area === 'home') readOnly(path, syscall);
		if (area === 'persistent') {
			// Fast path: the cached journal already proves the write is
			// allowed and the default umask needs no explicit mode record.
			const pid = callerPid(caller);
			if (pid <= 0) return false;
			const allowed =
				permits(ownerOf(path, false), 2, GUEST_UID) && permits(ownerOf(parentOf(path), true), 3, GUEST_UID);
			if (allowed && umaskOf(pid) === DEFAULT_UMASK) return false;
		}
		const exists = await existsAt(path, caller);
		if (exists) demand(path, 2, caller, syscall);
		else demandParent(path, caller, syscall);
		return !exists;
	};

	const vfs: GuestVfs = {
		processState: () => 'S',
		mountDrive: (provider) => {
			stopDriveSub?.();
			stopDriveSub = null;
			driveMount = provider;
			if (provider) {
				stopDriveSub = provider.subscribe((mutation) => {
					const guestPath = mutation.path === '/' ? GDRIVE_MOUNT_PATH : GDRIVE_MOUNT_PATH + mutation.path;
					for (const listener of extraSubscribers) {
						try {
							listener({ type: mutation.type, path: guestPath });
						} catch {
							// isolate subscriber failures
						}
					}
				});
			}
		},
		attachGVfs: (gvfsMgr) => {
			stopGvfsSub?.();
			stopGvfsSub = null;
			gvfs = gvfsMgr;
			if (gvfsMgr) {
				stopGvfsSub = gvfsMgr.subscribeChanges((event) => {
					for (const listener of extraSubscribers) {
						try {
							listener({ type: event.type, path: event.path });
						} catch {
							// isolate subscriber failures
						}
					}
				});
			}
		},
		writeTextBatch: async (entries) => {
			if (!entries.length) return;
			const opfs: Array<readonly [string, string]> = [];
			const other: Array<readonly [string, string]> = [];
			for (const [rawPath, text] of entries) {
				const target = normalizePath(rawPath);
				if (areaOf(target) === 'persistent') opfs.push([backendPath(target), text]);
				else other.push([target, text]);
			}
			await Promise.all([
				opfs.length ? persistent.writeTextBatch(opfs) : Promise.resolve(),
				...other.map(([target, text]) => layout.writeFile(target, text)),
			]);
		},
		statfs: async (path, caller) => {
			const target=resolve(path,true,caller,'statfs');
			await statAt(target,caller,'statfs');
			const area=areaOf(target);
			const id=area==='persistent'?'opfs':area==='memory'?'tmpfs':area==='home'?'rootfs':area;
			const unknown={type:id,filesystemId:id,totalBytes:null,freeBytes:null,availableBytes:null,maxNameLength:255};
			if(area==='persistent'){
				const estimate=await navigator.storage.estimate();
				if(typeof estimate.quota!=='number'||typeof estimate.usage!=='number')return unknown;
				const total=estimate.quota,free=Math.max(0,total-estimate.usage);
				return {...unknown,totalBytes:total,freeBytes:free,availableBytes:free,usedBytes:estimate.usage,capacityScope:'origin'};
			}
			if(area==='gdrive'&&driveMount)return driveMount.statfs();
			if(area==='gvfs'&&gvfs){
				const resolved=gvfs.resolvePosixPath(target);
				if(resolved?.mount.backend.statfs)return resolved.mount.backend.statfs();
				return {...unknown,type:'gvfs',filesystemId:resolved?'gvfs:'+resolved.mount.key:'gvfs',capacityScope:'mount'};
			}
			if(area==='proc'||area==='sys'||area==='dev')return {...unknown,totalBytes:0,freeBytes:0,availableBytes:0,usedBytes:0,capacityScope:'mount'};
			// Dusk's ephemeral memory backend has no defined volume capacity.
			return unknown;
		},
		stat: async (path, caller) => statAt(resolve(path, true, caller, 'stat'), caller, 'stat'),
		lstat: async (path, caller) => statAt(resolveEntry(path, caller, 'lstat'), caller, 'lstat'),
		chmod: async (path, mode, caller) => {
			if (!Number.isInteger(mode) || mode < 0) throw fsError('EINVAL', 'chmod', path);
			const target = resolve(path, true, caller, 'chmod');
			const current = await statAt(target, caller, 'chmod');
			demandOwner(target, caller, 'chmod', current.isDirectory);
			const area = areaOf(target);
			if (area === 'persistent') return persistent.chmod(backendPath(target), mode & 0o7777);
			if (area !== 'memory') throw fsError('EPERM', 'chmod', target);
			meta.set(target, { ...meta.get(target), mode: mode & 0o7777, ctimeMs: Date.now() });
		},
		chown: async (path, uid, gid, caller, follow = true) => {
			const target = follow ? resolve(path, true, caller, 'chown') : resolveEntry(path, caller, 'lchown');
			const current = await statAt(target, caller, 'chown');
			const nextUid = uid === -1 ? current.uid : uid;
			const nextGid = gid === -1 ? current.gid : gid;
			if (!Number.isInteger(nextUid) || !Number.isInteger(nextGid) || nextUid < 0 || nextGid < 0)
				throw fsError('EINVAL', 'chown', path);
			if (
				uidOf(caller) !== 0 &&
				(nextUid !== current.uid || current.uid !== uidOf(caller) || nextGid !== GUEST_GID)
			)
				throw fsError('EPERM', 'chown', target);
			const area = areaOf(target);
			if (area === 'persistent') return persistent.chown(backendPath(target), nextUid, nextGid);
			if (area !== 'memory') throw fsError('EPERM', 'chown', target);
			meta.set(target, { ...meta.get(target), uid: nextUid, gid: nextGid, ctimeMs: Date.now() });
		},
		utimes: async (path, atimeMs, mtimeMs, caller) => {
			const target = resolve(path, true, caller, 'utime');
			const current = await statAt(target, caller, 'utime');
			if (uidOf(caller) !== 0 && current.uid !== uidOf(caller)) throw fsError('EPERM', 'utime', target);
			const area = areaOf(target);
			if (area === 'persistent') return persistent.utimes(backendPath(target), atimeMs, mtimeMs);
			if (area !== 'memory') throw fsError('EPERM', 'utime', target);
			meta.set(target, { ...meta.get(target), atimeMs, mtimeMs, ctimeMs: Date.now() });
		},
		symlink: async (target, path, caller) => {
			if (typeof target !== 'string' || !target || target.includes('\0'))
				throw fsError('ENOENT', 'symlink', path);
			const link = resolveEntry(path, caller, 'symlink');
			const area = areaOf(link);
			if (area !== 'persistent' && area !== 'memory') readOnly(link, 'symlink');
			if (await existsAt(link, caller)) throw fsError('EEXIST', 'symlink', link);
			demandParent(link, caller, 'symlink');
			if (area === 'persistent') {
				return persistent.symlink(target, backendPath(link));
			}
			if (!(await existsAt(parentOf(link), caller))) throw fsError('ENOENT', 'symlink', link);
			const opened = await base.openHandle(link, O_CREAT | O_EXCL | 1, caller);
			await base.closeHandle(opened.handle, caller);
			meta.set(link, { target, mode: 0o777, uid: GUEST_UID, gid: GUEST_GID });
		},
		renameNoReplace: async (from, to, caller) => {
			const source = resolveEntry(from, caller, 'rename');
			const destination = resolveEntry(to, caller, 'rename');
			if (areaOf(source) === 'gdrive' && areaOf(destination) === 'gdrive') {
				await driveMount!.rename(driveRel(source), driveRel(destination), true);
				return;
			}
			if (areaOf(source) === 'gvfs' && areaOf(destination) === 'gvfs' && gvfs) {
				const fromTarget = gvfs.resolvePosixPath(source);
				const toTarget = gvfs.resolvePosixPath(destination);
				if (!fromTarget || !toTarget || fromTarget.mount.key !== toTarget.mount.key) {
					throw fsError('EXDEV', 'rename', source);
				}
				if (fromTarget.mount.readOnly || !fromTarget.mount.backend.rename) {
					readOnly(source, 'rename');
				}
				await fromTarget.mount.backend.rename!(fromTarget.relPath, toTarget.relPath, true);
				return;
			}
			for (const path of [source, destination]) {
				const area = areaOf(path);
				if (area !== 'persistent' && area !== 'memory') readOnly(path, 'rename');
				demandParent(path, caller, 'rename');
			}
			demandSticky(source, caller, 'rename');
			if (!base.renameNoReplace) throw fsError('ENOSYS','rename',source);
			await base.renameNoReplace(source, destination, caller);
			if (areaOf(source) === 'memory') moveMemory(source, destination);
		},
		readlink: async (path, caller) => {
			const link = resolveEntry(path, caller, 'readlink');
			const area = areaOf(link);
			if (area === 'persistent') return persistent.readlink(backendPath(link));
			const current = await statAt(link, caller, 'readlink');
			const target = linkTarget(link, caller);
			if (!current.isSymlink || target === undefined) throw fsError('EINVAL', 'readlink', link);
			return target;
		},
		realpath: async (path, caller) => {
			const target = resolve(path, true, caller, 'realpath');
			await statAt(target, caller, 'realpath');
			return target;
		},
		access: async (path, mode, caller) => {
			const target = resolve(path, true, caller, 'access');
			const current = await statAt(target, caller, 'access');
			const want = mode & 7;
			if (!want) return;
			const uid = uidOf(caller);
			if (uid === 0) {
				if (want & 1 && !(current.mode & 0o111) && !current.isDirectory)
					throw fsError('EACCES', 'access', target);
				return;
			}
			if (!permits({ mode: current.mode, uid: current.uid, gid: current.gid }, want, uid))
				throw fsError('EACCES', 'access', target);
		},
		umask: (pid, mask) => {
			const previous = umaskOf(pid);
			if (mask !== undefined) umasks.set(pid, mask & 0o777);
			return previous;
		},
	};

	// Replace the layout's methods in place so every holder of the Dusk
	// filesystem (IPC handlers, host binaries, vibeOS apps) sees one view.
	layout.readFile = async (path, caller) => {
		const target = resolve(path, true, caller, 'open');
		if (areaOf(target) === 'gdrive') {
			return new TextDecoder().decode(await driveMount!.readFileBytes(driveRel(target)));
		}
		if (areaOf(target) === 'gvfs' && gvfs) {
			const resolved = gvfs.resolvePosixPath(target);
			if (!resolved) throw fsError('EISDIR', 'open', target);
			return new TextDecoder().decode(await resolved.mount.backend.readFile(resolved.relPath));
		}
		if (getBuiltinWallpaperFile(target)) {
			return new TextDecoder().decode(await readBuiltinWallpaperBytes(target));
		}
		const bytes = syntheticBytes(target, caller);
		if (bytes) return areaOf(target) === 'dev' ? latin(bytes) : new TextDecoder().decode(bytes);
		demand(target, 4, caller, 'open');
		return base.readFile(target, caller);
	};
	layout.readFileBytes = async (path, caller) => {
		const target = resolve(path, true, caller, 'open');
		if (areaOf(target) === 'gdrive') {
			return driveMount!.readFileBytes(driveRel(target));
		}
		if (areaOf(target) === 'gvfs' && gvfs) {
			const resolved = gvfs.resolvePosixPath(target);
			if (!resolved) throw fsError('EISDIR', 'open', target);
			return resolved.mount.backend.readFile(resolved.relPath);
		}
		if (getBuiltinWallpaperFile(target)) {
			return readBuiltinWallpaperBytes(target);
		}
		const bytes = syntheticBytes(target, caller);
		if (bytes) return bytes;
		demand(target, 4, caller, 'open');
		return base.readFileBytes(target, caller);
	};
	const writeWith = async (
		path: string,
		caller: FSCaller | undefined,
		write: (target: string) => Promise<void>
	): Promise<void> => {
		const target = resolve(path, true, caller, 'open');
		if (areaOf(target) === 'dev' && target !== '/dev') {
			const name = deviceOf(target);
			if (!name) throw fsError('EACCES', 'open', target);
			if (devices[name].write === 'ENOSPC') throw fsError('ENOSPC', 'write', target);
			return;
		}
		// Both stores create missing parents implicitly. Guests get the
		// POSIX answer instead; host callers keep the old convenience.
		if (callerPid(caller) > 0 && target !== '/') {
			let parent: GuestStat;
			try {
				parent = await statAt(parentOf(target), caller, 'open');
			} catch {
				throw fsError('ENOENT', 'open', target);
			}
			if (!parent.isDirectory) throw fsError('ENOTDIR', 'open', target);
		}
		const fresh = await prepareWrite(target, caller, 'open');
		await write(target);
		// times set by utimes describe the old contents; the persistent store
		// drops them through its stamp, the memory store here
		if (areaOf(target) === 'memory') {
			const entry = meta.get(target);
			if (entry && (entry.atimeMs !== undefined || entry.mtimeMs !== undefined)) {
				const rest = { ...entry };
				delete rest.atimeMs;
				delete rest.mtimeMs;
				meta.set(target, rest);
			}
		}
		if (fresh) await created(target, caller, false);
	};
	const writeGvfsBytes = async (target: string, data: Uint8Array): Promise<void> => {
		const resolved = gvfs?.resolvePosixPath(target);
		if (!resolved || resolved.mount.readOnly || !resolved.mount.backend.writeFile) {
			readOnly(target, 'open');
		}
		await resolved!.mount.backend.writeFile!(resolved!.relPath, data);
	};
	layout.writeFile = (path, data, caller) =>
		writeWith(path, caller, (target) =>
			areaOf(target) === 'gdrive'
				? driveMount!.writeFileBytes(driveRel(target), encoder.encode(data))
				: areaOf(target) === 'gvfs'
					? writeGvfsBytes(target, encoder.encode(data))
					: base.writeFile(target, data, caller)
		);
	layout.writeFileBytes = (path, data, caller) =>
		writeWith(path, caller, (target) =>
			areaOf(target) === 'gdrive'
				? driveMount!.writeFileBytes(driveRel(target), data)
				: areaOf(target) === 'gvfs'
					? writeGvfsBytes(target, data)
					: base.writeFileBytes(target, data, caller)
		);
	// O_APPEND semantics: concurrent appenders never lose each other's data.
	// The persistent store appends under its exclusive lock; memory files
	// are serialized per path on this thread.
	const appendQueues = new Map<string, Promise<void>>();
	const appendFile = (path: string, data: Uint8Array, caller: FSCaller | undefined): Promise<void> =>
		writeWith(path, caller, async (target) => {
			if (areaOf(target) === 'persistent') return persistent.appendFileBytes(backendPath(target), data);
			const next = (appendQueues.get(target) ?? Promise.resolve())
				.catch(() => undefined)
				.then(async () => {
					let previous: Uint8Array = new Uint8Array(0);
					try {
						previous = await base.readFileBytes(target, caller);
					} catch (error) {
						// The memory store throws plain Errors with the errno in the message.
						const code =
							(error as { code?: string }).code ??
							/^ENOENT\b/.exec(String((error as Error).message))?.[0];
						if (code !== 'ENOENT') throw error;
					}
					const joined = new Uint8Array(previous.length + data.length);
					joined.set(previous);
					joined.set(data, previous.length);
					await base.writeFileBytes(target, joined, caller);
				});
			appendQueues.set(target, next);
			try {
				await next;
			} finally {
				if (appendQueues.get(target) === next) appendQueues.delete(target);
			}
		});
	layout.readdir = async (path, caller) => {
		const target = resolve(path, true, caller, 'scandir');
		switch (areaOf(target)) {
			case 'gdrive':
				return driveMount!.readdir(driveRel(target));
			case 'gvfs': {
				if (gvfs?.isVirtualAncestorDir(target)) return gvfs.getVirtualSubdirs(target);
				const resolved = gvfs?.resolvePosixPath(target);
				if (!resolved) throw fsError('ENOENT', 'scandir', target);
				return resolved.mount.backend.readdir(resolved.relPath);
			}
			case 'proc':
				return procList(target);
			case 'sys':
				return sysList(target);
			case 'dev':
				if (target !== '/dev') throw fsError(deviceOf(target) ? 'ENOTDIR' : 'ENOENT', 'scandir', target);
				return [...Object.keys(devices),...blockSnapshot().devices.map(d=>d.name)].sort();
			case 'bin': {
				demand(target, 4, caller, 'scandir', true);
				// Dusk lists /bin from every process manager key: a native
				// program is registered both as NAME and as the alias
				// /bin/NAME, so ls printed it twice, and keys outside /bin
				// (/usr/bin/env) showed up as entries with slashes.
				const names = await base.readdir(target, caller);
				if (target !== '/bin') return names;
				return [...new Set(names.filter((name) => !name.includes('/')))].sort();
			}
			default: {
				if (isBuiltinWallpaperSubdir(target)) return listBuiltinWallpaperDir(target)!;
				if (target === WALLPAPER_GUEST_DIR) {
					let names: string[] = [];
					try {
						names = await base.readdir(target, caller);
					} catch {
						// /usr/share/backgrounds/xfce may only exist in the native rootfs
					}
					const extra = listBuiltinWallpaperDir(target) ?? [];
					return [...new Set([...names, ...extra])].sort();
				}
				demand(target, 4, caller, 'scandir', true);
				const names = await base.readdir(target, caller);
				if(target==='/etc')return [...new Set([...names,'mtab'])].sort();
				if(target==='/usr/share')return [...new Set([...names,'wallpapers'])].sort();
				if(target===WALLPAPER_USER_PARENT)return [...new Set([...names,'wallpapers'])].sort();
				if (target === '/mnt') {
					const extra: string[] = [];
					if (driveMount?.isMounted()) extra.push('gdrive');
					if (gvfs) extra.push(...gvfs.getFriendlyMntEntries());
					return extra.length ? [...new Set([...names, ...extra])].sort() : names;
				}
				if (target !== '/') return names;
				return [...new Set([...names, 'bin', 'dev', 'home', 'proc', 'project', 'run', 'sys', 'tmp'])].sort();
			}
		}
	};
	layout.mkdir = async (path, options, caller) => {
		const target = resolveEntry(path, caller, 'mkdir');
		const area = areaOf(target);
		if (area === 'gdrive') {
			await driveMount!.mkdir(driveRel(target), Boolean(options?.recursive));
			return;
		}
		if (area === 'gvfs' && gvfs) {
			const resolved = gvfs.resolvePosixPath(target);
			if (!resolved || resolved.mount.readOnly || !resolved.mount.backend.mkdir) {
				if (await existsAt(target, caller)) {
					if (options?.recursive) return;
					throw fsError('EEXIST', 'mkdir', target);
				}
				readOnly(target, 'mkdir');
			}
			await resolved!.mount.backend.mkdir!(resolved!.relPath, Boolean(options?.recursive));
			return;
		}
		if (area !== 'persistent' && area !== 'memory') {
			// mkdir(2) reports an existing name as EEXIST before any
			// permission or read-only check (mkdir -p walks /home this way)
			if (await existsAt(target, caller)) {
				if (options?.recursive) return;
				throw fsError('EEXIST', 'mkdir', target);
			}
			readOnly(target, 'mkdir');
		}
		if (await existsAt(target, caller)) {
			if (options?.recursive && (await statAt(resolve(target, true, caller), caller, 'mkdir')).isDirectory)
				return;
			throw fsError('EEXIST', 'mkdir', target);
		}
		const missing = [target];
		if (options?.recursive)
			for (
				let parent = parentOf(target);
				parent !== '/' && !(await existsAt(parent, caller));
				parent = parentOf(parent)
			)
				missing.unshift(parent);
		demandParent(missing[0], caller, 'mkdir');
		await base.mkdir(target, options, caller);
		for (const directory of missing)
			await created(directory, caller, true, (options as { mode?: number } | undefined)?.mode);
	};
	layout.rm = async (path, options, caller) => {
		const target = resolveEntry(path, caller, 'rm');
		const area = areaOf(target);
		if (area === 'gdrive') {
			await driveMount!.rm(driveRel(target), Boolean(options?.recursive));
			return;
		}
		if (area === 'gvfs' && gvfs) {
			const resolved = gvfs.resolvePosixPath(target);
			if (!resolved || resolved.mount.readOnly) readOnly(target, 'rm');
			if (resolved!.mount.backend.rm) {
				await resolved!.mount.backend.rm(resolved!.relPath, Boolean(options?.recursive));
				return;
			}
			if (resolved!.mount.backend.unlink) {
				await resolved!.mount.backend.unlink(resolved!.relPath);
				return;
			}
			readOnly(target, 'rm');
		}
		if (area !== 'persistent' && area !== 'memory') readOnly(target, 'rm');
		demandParent(target, caller, 'rm');
		demandSticky(target, caller, 'rm');
		await base.rm(target, options, caller);
		if (area === 'memory') forgetMemory(target);
	};
	layout.exists = async (path, caller) => {
		try {
			return await existsAt(resolve(path, true, caller, 'access'), caller);
		} catch {
			return false;
		}
	};
	layout.stat = (path, caller) => vfs.stat(path, caller);
	layout.lstat = (path, caller) => vfs.lstat(path, caller);
	layout.symlink = (target, path, caller) => vfs.symlink(target, path, caller);
	layout.readlink = (path, caller) => vfs.readlink(path, caller);
	layout.rename = async (from, to, caller) => {
		const source = resolveEntry(from, caller, 'rename');
		const destination = resolveEntry(to, caller, 'rename');
		if (areaOf(source) === 'gdrive' && areaOf(destination) === 'gdrive') {
			await driveMount!.rename(driveRel(source), driveRel(destination), false);
			return;
		}
		if (areaOf(source) === 'gvfs' && areaOf(destination) === 'gvfs' && gvfs) {
			const fromTarget = gvfs.resolvePosixPath(source);
			const toTarget = gvfs.resolvePosixPath(destination);
			if (!fromTarget || !toTarget || fromTarget.mount.key !== toTarget.mount.key) {
				throw fsError('EXDEV', 'rename', source);
			}
			if (fromTarget.mount.readOnly || !fromTarget.mount.backend.rename) {
				readOnly(source, 'rename');
			}
			await fromTarget.mount.backend.rename!(fromTarget.relPath, toTarget.relPath, false);
			return;
		}
		for (const path of [source, destination]) {
			const area = areaOf(path);
			if (area !== 'persistent' && area !== 'memory') readOnly(path, 'rename');
			demandParent(path, caller, 'rename');
		}
		demandSticky(source, caller, 'rename');
		if (areaOf(source) === 'memory' && areaOf(destination) === 'memory' && source !== destination) {
			// Dusk's memory store replaces whatever the destination is; rename(2)
			// keeps a directory from being replaced by a file and the reverse
			const moving = await statAt(source, caller, 'rename');
			const replaced = await statAt(destination, caller, 'rename').catch(() => undefined);
			if (replaced?.isDirectory && !moving.isDirectory) throw fsError('EISDIR', 'rename', destination);
			if (replaced && !replaced.isDirectory && moving.isDirectory) throw fsError('ENOTDIR', 'rename', destination);
			if (replaced?.isDirectory && (await base.readdir(destination, caller)).length)
				throw fsError('ENOTEMPTY', 'rename', destination);
		}
		await base.rename(source, destination, caller);
		if (areaOf(source) === 'memory') moveMemory(source, destination);
	};
	// Dusk's mount table hands the persistent store only (path, flags, caller),
	// so the create mode of an open(2) travels beside the call. Dusk reaches
	// the store's openHandle synchronously from base.openHandle, and the store
	// reads its arguments before its first await.
	let pendingCreate: { path: string; mode: number } | undefined;
	const persistentOpen = persistent.openHandle;
	persistent.openHandle = (path, flags, caller, mode) => {
		const pending = pendingCreate;
		pendingCreate = undefined;
		return persistentOpen(path, flags, caller, mode ?? (pending?.path === path ? pending.mode : undefined));
	};
	layout.openHandle = async (path: string, flags: number, caller?: FSCaller, mode?: number) => {
		if (mode !== undefined && (!Number.isInteger(mode) || mode < 0)) throw fsError('EINVAL', 'open', path);
		const exclusive = (flags & (O_CREAT | O_EXCL)) === (O_CREAT | O_EXCL);
		const target = exclusive || flags & O_NOFOLLOW ? resolveEntry(path, caller, 'open') : resolve(path, true, caller, 'open');
		if(!exclusive && flags & O_NOFOLLOW && (await statAt(target,caller,'open')).isSymlink)throw fsError('ELOOP','open',target);
		const writing = (flags & O_ACCMODE) !== 0 || (flags & (O_CREAT | O_TRUNC | O_APPEND)) !== 0;
		const area = areaOf(target);
		if (area === 'gdrive') {
			const rel = driveRel(target);
			let bytes: Uint8Array = new Uint8Array(0);
			const exists = await existsAt(target, caller);
			if (exclusive && exists) throw fsError('EEXIST', 'open', target);
			if (!exists && !writing) throw fsError('ENOENT', 'open', target);
			if (!exists && !(flags & O_CREAT)) throw fsError('ENOENT', 'open', target);
			if (exists && !(flags & O_TRUNC)) {
				bytes = await driveMount!.readFileBytes(rel);
			}
			const handle = nextHandle++;
			handles.set(handle, {
				path: target,
				driveRelPath: rel,
				bytes,
				flags,
				dirty: Boolean(writing && (!exists || (flags & O_TRUNC))),
				closed: false,
			});
			return { handle, size: bytes.length, appendOnly: Boolean(flags & O_APPEND) };
		}
		if (area === 'gvfs' && gvfs) {
			const resolved = gvfs.resolvePosixPath(target);
			if (!resolved) throw fsError('EISDIR', 'open', target);
			if (writing && (resolved.mount.readOnly || !resolved.mount.backend.writeFile)) {
				readOnly(target, 'open');
			}
			let bytes: Uint8Array = new Uint8Array(0);
			const exists = await existsAt(target, caller);
			if (exclusive && exists) throw fsError('EEXIST', 'open', target);
			if (!exists && !writing) throw fsError('ENOENT', 'open', target);
			if (!exists && !(flags & O_CREAT)) throw fsError('ENOENT', 'open', target);
			if (exists && !(flags & O_TRUNC)) {
				bytes = await resolved.mount.backend.readFile(resolved.relPath);
			}
			const handle = nextHandle++;
			handles.set(handle, {
				path: target,
				gvfsTarget: resolved,
				bytes,
				flags,
				dirty: Boolean(writing && (!exists || (flags & O_TRUNC))),
				closed: false,
			});
			return { handle, size: bytes.length, appendOnly: Boolean(flags & O_APPEND) };
		}
		if (getBuiltinWallpaperFile(target)) {
			if (writing) throw fsError('EROFS', 'open', target);
			const bytes = await readBuiltinWallpaperBytes(target);
			const handle = nextHandle++;
			handles.set(handle, { path: target, bytes, closed: false });
			return { handle, size: bytes.length, appendOnly: false };
		}
		if (exclusive && area !== 'persistent' && area !== 'memory') {
			if (await existsAt(target,caller)) throw fsError('EEXIST','open',target);
			readOnly(target,'open');
		}
		if (area === 'proc' || area === 'sys' || area === 'dev') {
			if (target !== '/dev' && area === 'dev') {
				if(blockPath(target)){
					if(flags&O_TRUNC)throw fsError('EINVAL','open',target);
					const block=openBlock(target,flags,callerPid(caller));
					const handle=nextHandle++;handles.set(handle,{path:target,bytes:new Uint8Array(0),block,flags,closed:false});
					return {handle,size:block.device.info.size,appendOnly:false};
				}
				const name = deviceOf(target);
				if (!name) throw fsError(flags & O_CREAT ? 'EACCES' : 'ENOENT', 'open', target);
				const handle = nextHandle++;
				handles.set(handle, { path: target, bytes: new Uint8Array(0), device: name, closed: false });
				return { handle, size: 0, appendOnly: false };
			}
			if (writing) readOnly(target, 'open');
			const bytes = syntheticBytes(target, caller)!;
			const handle = nextHandle++;
			handles.set(handle, { path: target, bytes, closed: false });
			return { handle, size: bytes.length, appendOnly: false };
		}
		let fresh = false;
		if (exclusive) {
			if (await existsAt(target, caller)) throw fsError('EEXIST', 'open', target);
			demandParent(target, caller, 'open');
			fresh = true;
		} else if (writing) {
			fresh = await prepareWrite(target, caller, 'open');
			if (fresh && !(flags & O_CREAT)) throw fsError('ENOENT', 'open', target);
		}
		if ((flags & O_ACCMODE) !== 1) demand(target, 4, caller, 'open');
		// open(2) applies the requested mode, less the caller's umask, only to
		// a file this call creates, and the new name never shows another mode
		// (mkstemp's 0600). The access check above ran first, as Linux skips
		// it for the creator.
		const createMode = mode !== undefined && flags & O_CREAT ? modeFor(caller, false, mode) : undefined;
		if (createMode === undefined) {
			const opened = await base.openHandle(target, flags, caller);
			if (fresh) await created(target, caller, false);
			return opened;
		}
		if (area === 'persistent') {
			pendingCreate = { path: backendPath(target), mode: createMode };
			const opening = base.openHandle(target, flags, caller);
			const unclaimed = pendingCreate !== undefined;
			pendingCreate = undefined;
			const opened = await opening;
			// a Dusk change that defers the store call loses atomicity, never the mode
			if (unclaimed && fresh) await created(target, caller, false, mode);
			return opened;
		}
		const record = fresh ? { mode: createMode, uid: GUEST_UID, gid: GUEST_GID } : undefined;
		if (record) meta.set(target, record);
		try {
			return await base.openHandle(target, flags, caller);
		} catch (error) {
			if (record && meta.get(target) === record) meta.delete(target);
			throw error;
		}
	};
	const virtual = (handle: number): VirtualHandle | undefined => {
		const record = handles.get(handle);
		if (record?.closed) throw fsError('EBADF', 'read');
		return record;
	};
	layout.readHandle = async (handle, length, position, caller) => {
		const record = virtual(handle);
		if (!record) return base.readHandle(handle, length, position, caller);
		if(record.block){
			if((record.flags!&3)===1)throw fsError('EBADF','read',record.path);
			if(!Number.isSafeInteger(position)||position<0)throw fsError('EINVAL','read',record.path);
			const bytes=position>=record.block.device.info.size?new Uint8Array(0):await record.block.device.read(position,Math.max(0,Math.min(length,record.block.device.info.size-position)));
			return {bytes,bytesRead:bytes.length};
		}
		const source = record.device ? devices[record.device].read() : record.bytes;
		const start = record.device ? 0 : Math.max(0, Math.min(position, source.length));
		const bytes = source.slice(start, Math.min(source.length, start + length));
		return { bytes, bytesRead: bytes.length };
	};
	layout.writeHandle = async (handle, data, position, caller) => {
		const record = virtual(handle);
		if (!record) return base.writeHandle(handle, data, position, caller);
		if(record.block){
			if(!(record.flags!&3))throw fsError('EBADF','write',record.path);
			if(position<0||position+data.length>record.block.device.info.size)throw fsError('ENOSPC','write',record.path);
			await record.block.device.write(position,data);return {bytesWritten:data.length};
		}
		if (record.driveRelPath || record.gvfsTarget) {
			const offset = record.flags && (record.flags & O_APPEND) ? record.bytes.length : Math.max(0, position);
			const needed = offset + data.length;
			if (needed > record.bytes.length) {
				const grown = new Uint8Array(needed);
				grown.set(record.bytes);
				record.bytes = grown;
			}
			record.bytes.set(data, offset);
			record.dirty = true;
			return { bytesWritten: data.length };
		}
		if (!record.device) throw fsError('EBADF', 'write', record.path);
		if (devices[record.device].write === 'ENOSPC') throw fsError('ENOSPC', 'write', record.path);
		return { bytesWritten: data.length };
	};
	layout.closeHandle = async (handle, caller) => {
		const record = handles.get(handle);
		if (!record) return base.closeHandle(handle, caller);
		handles.delete(handle);
		if (record.driveRelPath && record.dirty && driveMount?.isMounted()) {
			record.dirty = false;
			await driveMount.writeFileBytes(record.driveRelPath, record.bytes);
		}
		if (record.gvfsTarget && record.dirty && record.gvfsTarget.mount.backend.writeFile) {
			record.dirty = false;
			await record.gvfsTarget.mount.backend.writeFile(record.gvfsTarget.relPath, record.bytes);
		}
		if(record.block)await record.block.release();
	};
	layout.fstatHandle = async (handle, caller) => {
		const record = virtual(handle);
		if (!record) return base.fstatHandle(handle, caller);
		const current = await statAt(record.path, caller, 'fstat');
		return { ...current, size: record.device||record.block ? 0 : record.bytes.length };
	};
	layout.ftruncateHandle = async (handle, length, caller) => {
		const record = virtual(handle);
		if (!record) return base.ftruncateHandle(handle, length, caller);
		if (record.driveRelPath || record.gvfsTarget) {
			const next = new Uint8Array(Math.max(0, length));
			next.set(record.bytes.subarray(0, Math.min(record.bytes.length, next.length)));
			record.bytes = next;
			record.dirty = true;
			return;
		}
		if (!record.device) throw fsError('EINVAL', 'ftruncate', record.path);
	};
	layout.fsyncHandle = async (handle, caller) => {
		const record=virtual(handle);
		if (!record) return base.fsyncHandle(handle, caller);
		if (record.driveRelPath && record.dirty && driveMount?.isMounted()) {
			record.dirty = false;
			await driveMount.writeFileBytes(record.driveRelPath, record.bytes);
		}
		if (record.gvfsTarget && record.dirty && record.gvfsTarget.mount.backend.writeFile) {
			record.dirty = false;
			await record.gvfsTarget.mount.backend.writeFile(record.gvfsTarget.relPath, record.bytes);
		}
		if(record.block)await record.block.device.flush();
	};
	const baseSubscribe = base.subscribe.bind(layout);
	layout.subscribe = (listener) => {
		const unsubBase = baseSubscribe(listener);
		const wrapped = (event: { type: string; path: string }): void => {
			listener(event as never);
		};
		extraSubscribers.add(wrapped);
		return () => {
			unsubBase();
			extraSubscribers.delete(wrapped);
		};
	};

	// Guest IPC: bind the caller PID to every path operation. Dusk's own
	// handlers pass no caller for most path calls, which loses /proc/self,
	// permission checks and umask.
	extendGuestIpc(manager, (pid, table) => {
		const caller = { pid };
		const reply = (send: (reply: IpcReply) => void, task: () => Promise<unknown>): void => {
			// Wrappers such as the /proc environ guard may throw synchronously.
			Promise.resolve()
				.then(task)
				.then(
					(value) => send({ value: value === undefined ? true : value }),
					(error: unknown) => send({ error: errorText(error) })
				);
		};
		const path = (message: Record<string, unknown>, key = 'path'): string => String(message[key]);
		Object.assign(table, {
			'fs.readFile': (m, send) => reply(send, () => layout.readFile(path(m), caller)),
			'fs.readFileBytes': (m, send) =>
				reply(send, async () => Array.from(await layout.readFileBytes(path(m), caller))),
			'fs.writeFile': (m, send) => reply(send, () => layout.writeFile(path(m), String(m['data']), caller)),
			'fs.writeFileBytes': (m, send) =>
				reply(send, () => layout.writeFileBytes(path(m), Uint8Array.from(m['data'] as number[]), caller)),
			'fs.readdir': (m, send) => reply(send, () => layout.readdir(path(m), caller)),
			'fs.mkdir': (m, send) =>
				reply(send, () => layout.mkdir(path(m), { recursive: Boolean(m['recursive']) }, caller)),
			'fs.rm': (m, send) => reply(send, () => layout.rm(path(m), { recursive: Boolean(m['recursive']) }, caller)),
			'fs.exists': (m, send) => reply(send, async () => layout.exists(path(m), caller)),
			'fs.stat': (m, send) => reply(send, () => vfs.stat(path(m), caller)),
			'fs.lstat': (m, send) => reply(send, () => vfs.lstat(path(m), caller)),
			'fs.rename': (m, send) => reply(send, () => layout.rename(path(m, 'from'), path(m, 'to'), caller)),
			'fs.symlink': (m, send) => reply(send, () => vfs.symlink(String(m['target']), path(m), caller)),
			'fs.readlink': (m, send) => reply(send, () => vfs.readlink(path(m), caller)),
			'vibe.fs.chmod': (m, send) => reply(send, () => vfs.chmod(path(m), Number(m['mode']), caller)),
			'vibe.fs.chown': (m, send) =>
				reply(send, () =>
					vfs.chown(path(m), Number(m['uid']), Number(m['gid']), caller, m['follow'] !== false)
				),
			'vibe.fs.utimes': (m, send) =>
				reply(send, () => vfs.utimes(path(m), Number(m['atime']), Number(m['mtime']), caller)),
			'vibe.fs.realpath': (m, send) => reply(send, () => vfs.realpath(path(m), caller)),
			'vibe.fs.appendFile': (m, send) =>
				reply(send, () =>
					appendFile(
						path(m),
						Array.isArray(m['bytes'])
							? Uint8Array.from(m['bytes'] as number[])
							: new TextEncoder().encode(String(m['text'] ?? '')),
						caller
					)
				),
			'vibe.fs.access': (m, send) => reply(send, () => vfs.access(path(m), Number(m['mode'] ?? 0), caller)),
			'vibe.fs.readdirTypes': (m, send) =>
				reply(send, async () => {
					const directory = resolve(path(m), true, caller, 'scandir');
					const names = await layout.readdir(directory, caller);
					return Promise.all(
						names.map(async (name) => {
							const entry = await statAt(join(directory, name), caller, 'lstat').catch(() => null);
							const type = entry ? entry.mode & S_IFMT : 0;
							return {
								name,
								isFile: type === S_IFREG,
								isDirectory: type === S_IFDIR,
								isSymbolicLink: type === S_IFLNK,
							};
						})
					);
				}),
			'vibe.fs.statfs': (m,send)=>reply(send,()=>vfs.statfs(String(m['path']),caller)),
			'vibe.umask': (m, send) =>
				send({
					value: vfs.umask(
						pid,
						m['mask'] === undefined || m['mask'] === null ? undefined : Number(m['mask'])
					),
				}),
		} satisfies IpcTable);
	});
	return vfs;
};

// Dusk builds one IPC function table per guest process. Extenders may add
// or replace entries for that PID; PID 0 (the host REPL) is left alone.
type Extender = (pid: number, table: IpcTable) => void;
const extenders = new WeakMap<object, Extender[]>();
export const extendGuestIpc = (manager: ProcessManager, extender: Extender): void => {
	const internal = manager as unknown as { buildFuncs(forPid?: number): IpcTable };
	let list = extenders.get(manager);
	if (!list) {
		list = [];
		extenders.set(manager, list);
		const original = internal.buildFuncs.bind(manager);
		internal.buildFuncs = (forPid?: number): IpcTable => {
			const table = original(forPid);
			if (forPid !== undefined && forPid > 0) for (const extend of list!) extend(forPid, table);
			return table;
		};
	}
	list.push(extender);
};
