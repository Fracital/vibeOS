// kernel32 exports without another handler in the Win32 HLE: file times, temp
// and short names, environment expansion, disk and volume queries, process and
// memory calls on the current process, heap and lock helpers, NLS and calendar
// queries, profile sections, job objects, thread pools and the console extras.
//
// Calls that act on another process fail with ERROR_ACCESS_DENIED, as they do
// for a caller without PROCESS_VM_* rights. Serial port calls fail with
// ERROR_INVALID_HANDLE: CreateFile never opens a COM device here.

import { CoverageCall, def, defBoth, defConst, fileTimeToMs, msToFileTime } from './apiCoverageCore';
import type { Win32ThreadManager } from './threading';

const K32 = ['kernel32.dll', 'kernelbase.dll'];

const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PATH_NOT_FOUND = 3;
const ERROR_ACCESS_DENIED = 5;
const ERROR_INVALID_HANDLE = 6;
const ERROR_INVALID_FUNCTION = 1;
const ERROR_NOT_SUPPORTED = 50;
const ERROR_FILE_EXISTS = 80;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_BAD_EXE_FORMAT = 193;
const ERROR_MORE_DATA = 234;
const ERROR_NO_MORE_ITEMS = 259;
const ERROR_DIRECTORY = 267;
const ERROR_IO_INCOMPLETE = 996;
const ERROR_NOT_FOUND = 1168;
const ERROR_PRIVILEGE_NOT_HELD = 1314;
const ERROR_HANDLE_EOF = 38;
const ERROR_NO_MORE_FILES = 18;
const ERROR_SXS_KEY_NOT_FOUND = 14007;
const STATUS_PENDING = 0x103;
const STILL_ACTIVE = 259;
const HKEY_CURRENT_USER = 0x8000_0001;

// handles for objects that only need to be told apart (streams, boundary descriptors)
let nextPrivateHandle = 0x6a10_0000;
const privateHandle = (): number => (nextPrivateHandle += 4) >>> 0;

const isCurrentProcess = (c: CoverageCall, h: number): boolean => {
	if (h === 0xffff_ffff) return true;
	const pid = c.host.openProcessHandles.get(h);
	return pid !== undefined && pid === c.host.pid;
};

// ---------------------------------------------------------------------------
// file times

// SetFileTime has nowhere to go in the VFS (it keeps no timestamps of its own),
// so the values are kept per path and GetFileTime returns them
const fileTimes = new Map<string, { c?: bigint; a?: bigint; w?: bigint }>();

def(K32, 'GetFileTime', 4, async (c) => {
	const rec = c.host.fileHandles.get(c.arg(0));
	if (!rec) return c.fail(ERROR_INVALID_HANDLE);
	let ms = Date.now();
	try {
		const st = await c.host.kernel.fs.stat(rec.posixPath);
		if (st.mtimeMs) ms = st.mtimeMs;
	} catch {
		// a file created through the handle but not flushed yet has no stat
	}
	const set = fileTimes.get(rec.posixPath);
	const base = msToFileTime(ms);
	const put = (addr: number, v: bigint | undefined): void => {
		if (addr === 0) return;
		const t = v ?? base;
		c.mem.writeU32(addr, Number(t & 0xffff_ffffn) >>> 0);
		c.mem.writeU32(addr + 4, Number(t >> 32n) >>> 0);
	};
	put(c.arg(1), set?.c);
	put(c.arg(2), set?.a);
	put(c.arg(3), set?.w);
	c.ok();
});

def(K32, 'SetFileTime', 4, (c) => {
	const rec = c.host.fileHandles.get(c.arg(0));
	if (!rec) return c.fail(ERROR_INVALID_HANDLE);
	const cur = fileTimes.get(rec.posixPath) ?? {};
	const read = (addr: number): bigint | undefined => {
		if (addr === 0) return undefined;
		const v = c.readFileTime(addr);
		// 0 and 0xFFFFFFFF'FFFFFFFF leave the time unchanged
		return v === 0n || v === 0xffff_ffff_ffff_ffffn ? undefined : v;
	};
	cur.c = read(c.arg(1)) ?? cur.c;
	cur.a = read(c.arg(2)) ?? cur.a;
	cur.w = read(c.arg(3)) ?? cur.w;
	fileTimes.set(rec.posixPath, cur);
	c.ok();
});

def(K32, 'CompareFileTime', 2, (c) => {
	const a = c.readFileTime(c.arg(0));
	const b = c.readFileTime(c.arg(1));
	c.ret(a < b ? -1 : a > b ? 1 : 0);
});

def(K32, 'FileTimeToDosDateTime', 3, (c) => {
	const ft = c.readFileTime(c.arg(0));
	const d = new Date(fileTimeToMs(ft));
	const y = d.getUTCFullYear();
	if (y < 1980 || y > 2107) return c.fail(ERROR_INVALID_PARAMETER);
	const date = ((y - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
	const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
	if (c.arg(1) !== 0) c.mem.writeU16(c.arg(1), date);
	if (c.arg(2) !== 0) c.mem.writeU16(c.arg(2), time);
	c.ok();
});

def(K32, 'DosDateTimeToFileTime', 3, (c) => {
	const date = c.arg(0) & 0xffff;
	const time = c.arg(1) & 0xffff;
	const ms = Date.UTC(
		1980 + (date >> 9),
		((date >> 5) & 15) - 1,
		date & 31,
		time >> 11,
		(time >> 5) & 63,
		(time & 31) * 2
	);
	if (!Number.isFinite(ms)) return c.fail(ERROR_INVALID_PARAMETER);
	c.writeFileTime(c.arg(2), ms);
	c.ok();
});

// the inverse of the FileTimeToLocalFileTime handler, which uses the host offset
def(K32, 'LocalFileTimeToFileTime', 2, (c) => {
	const local = c.readFileTime(c.arg(0));
	const offsetMin = new Date().getTimezoneOffset();
	const ft = local + BigInt(offsetMin) * 60n * 10_000_000n;
	c.mem.writeU64(c.arg(1), ft);
	c.ok();
});

const readSystemTime = (c: CoverageCall, p: number): number =>
	Date.UTC(
		c.mem.readU16(p),
		c.mem.readU16(p + 2) - 1,
		c.mem.readU16(p + 6),
		c.mem.readU16(p + 8),
		c.mem.readU16(p + 10),
		c.mem.readU16(p + 12),
		c.mem.readU16(p + 14)
	);

const writeSystemTime = (c: CoverageCall, p: number, ms: number): void => {
	const d = new Date(ms);
	c.mem.writeU16(p, d.getUTCFullYear());
	c.mem.writeU16(p + 2, d.getUTCMonth() + 1);
	c.mem.writeU16(p + 4, d.getUTCDay());
	c.mem.writeU16(p + 6, d.getUTCDate());
	c.mem.writeU16(p + 8, d.getUTCHours());
	c.mem.writeU16(p + 10, d.getUTCMinutes());
	c.mem.writeU16(p + 12, d.getUTCSeconds());
	c.mem.writeU16(p + 14, d.getUTCMilliseconds());
};

// TIME_ZONE_INFORMATION.Bias (minutes, UTC = local + bias); NULL means the current zone
const tzBias = (c: CoverageCall, tz: number): number => (tz !== 0 ? c.mem.readI32(tz) : new Date().getTimezoneOffset());

def(K32, 'SystemTimeToTzSpecificLocalTime', 3, (c) => {
	if (c.arg(1) === 0 || c.arg(2) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	writeSystemTime(c, c.arg(2), readSystemTime(c, c.arg(1)) - tzBias(c, c.arg(0)) * 60_000);
	c.ok();
});

def(K32, 'TzSpecificLocalTimeToSystemTime', 3, (c) => {
	if (c.arg(1) === 0 || c.arg(2) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	writeSystemTime(c, c.arg(2), readSystemTime(c, c.arg(1)) + tzBias(c, c.arg(0)) * 60_000);
	c.ok();
});

// the host clock is not ours to set; an administrator caller succeeds on real Windows
def(K32, ['SetLocalTime', 'SetSystemTime'], 1, (c) => (c.arg(0) === 0 ? c.fail(ERROR_INVALID_PARAMETER) : c.ok()));
def(K32, ['SetTimeZoneInformation', 'SetDynamicTimeZoneInformation'], 1, (c) => c.ok());
defConst(K32, 'IsTimeZoneRedirectionEnabled', 0, 0);

// DYNAMIC_TIME_ZONE_INFORMATION: TIME_ZONE_INFORMATION (172 bytes), TimeZoneKeyName[128], DynamicDaylightTimeDisabled
def(K32, 'GetDynamicTimeZoneInformation', 1, async (c) => {
	const p = c.arg(0);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER, 0xffff_ffff);
	const r = await c.callHle('kernel32.dll', 'GetTimeZoneInformation', [p]);
	const std = c.mem.readWString(p + 4, 32);
	c.mem.zero(p + 172, 260);
	c.mem.writeWString(p + 172, std, 128);
	c.ret(r);
});

// ---------------------------------------------------------------------------
// paths and names

let tempUnique = Date.now() & 0xffff || 1;

def(K32, ['GetTempFileNameA', 'GetTempFileNameW'], 4, async (c) => {
	const dir = c.argStr(0);
	const prefix = c.argStr(1).slice(0, 3);
	const unique = c.arg(2) & 0xffff;
	const out = c.arg(3);
	if (out === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const base = c.fullPath(dir || '.').replace(/\\$/, '');
	const posixDir = c.winToPosix(base);
	let isDir = false;
	try {
		isDir = (await c.host.kernel.fs.exists(posixDir)) && (await c.host.kernel.fs.stat(posixDir)).isDirectory;
	} catch {
		isDir = false;
	}
	if (!isDir) return c.fail(ERROR_DIRECTORY);
	const name = (n: number): string => `${base}\\${prefix}${n.toString(16).toUpperCase()}.TMP`;
	if (unique !== 0) {
		c.putStr(out, name(unique), 260);
		return c.ret(unique);
	}
	for (let tries = 0; tries < 0x10000; tries++) {
		tempUnique = (tempUnique + 1) & 0xffff || 1;
		const path = name(tempUnique);
		const posix = c.winToPosix(path);
		if (await c.host.kernel.fs.exists(posix)) continue;
		await c.host.kernel.fs.writeFileBytes(posix, new Uint8Array(0));
		c.putStr(out, path, 260);
		return c.ret(tempUnique);
	}
	c.fail(ERROR_FILE_EXISTS);
});

const DOS_INVALID = /[^A-Za-z0-9!#$%&'()\-@^_`{}~\u0080-￿]/g;

// 8.3 alias as FAT and NTFS generate it for the first name of a kind (~1)
export function shortNameOf(component: string): string {
	if (component === '.' || component === '..') return component;
	const dot = component.lastIndexOf('.');
	const stem = dot > 0 ? component.slice(0, dot) : component;
	const ext = dot > 0 ? component.slice(dot + 1) : '';
	const fits =
		stem.length >= 1 &&
		stem.length <= 8 &&
		ext.length <= 3 &&
		!/[ .+,;=[\]]/.test(stem) &&
		!/[ .+,;=[\]]/.test(ext);
	if (fits) return component;
	const s = stem.replace(/[ .]/g, '').replace(DOS_INVALID, '_').toUpperCase();
	const e = ext.replace(/ /g, '').replace(DOS_INVALID, '_').toUpperCase().slice(0, 3);
	return `${s.slice(0, 6)}~1${e ? `.${e}` : ''}`;
}

def(K32, ['GetShortPathNameA', 'GetShortPathNameW'], 3, async (c) => {
	const long = c.argStr(0);
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (!(await c.exists(long))) return c.fail(ERROR_FILE_NOT_FOUND);
	const parts = long.replace(/\//g, '\\').split('\\');
	const short = parts.map((p, i) => ((i === 0 && /^[a-zA-Z]:$/.test(p)) || p === '' ? p : shortNameOf(p))).join('\\');
	c.retBufStr(c.arg(1), c.arg(2), short);
});

export function expandEnvironment(env: Map<string, string>, src: string): string {
	return src.replace(/%([^%]+)%/g, (m, name: string) => env.get(name.toUpperCase()) ?? m);
}

// returns the size in characters (bytes for the A form) including the NUL
def(K32, ['ExpandEnvironmentStringsA', 'ExpandEnvironmentStringsW'], 3, (c) => {
	const out = expandEnvironment(c.host.env, c.argStr(0));
	const need = out.length + 1;
	const dst = c.arg(1);
	const size = c.arg(2);
	if (dst !== 0 && size > 0) c.putStr(dst, out, size);
	c.ret(need);
});

def(K32, ['SetFileAttributesA', 'SetFileAttributesW'], 2, async (c) => {
	const path = c.argStr(0);
	if (!(await c.exists(path))) return c.fail(ERROR_FILE_NOT_FOUND);
	c.ok();
});

def(K32, ['GetCompressedFileSizeA', 'GetCompressedFileSizeW'], 2, async (c) => {
	const posix = c.winToPosix(c.argStr(0));
	try {
		if (await c.host.kernel.fs.exists(posix)) {
			const size = (await c.host.kernel.fs.stat(posix)).size ?? 0;
			if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), Math.floor(size / 0x1_0000_0000) >>> 0);
			return c.ret(size >>> 0);
		}
	} catch {
		// reported as not found below
	}
	c.fail(ERROR_FILE_NOT_FOUND, 0xffff_ffff);
});

def(K32, 'CopyFileExW', 6, async (c) => {
	// COPY_FILE_FAIL_IF_EXISTS = 1
	c.ret(await c.callHle('kernel32.dll', 'CopyFileW', [c.arg(0), c.arg(1), c.arg(5) & 1]));
});
def(K32, 'CopyFileExA', 6, async (c) => {
	c.ret(await c.callHle('kernel32.dll', 'CopyFileA', [c.arg(0), c.arg(1), c.arg(5) & 1]));
});
def(K32, 'MoveFileWithProgressW', 5, async (c) => {
	c.ret(await c.callHle('kernel32.dll', 'MoveFileExW', [c.arg(0), c.arg(1), c.arg(4)]));
});
def(K32, 'MoveFileWithProgressA', 5, async (c) => {
	c.ret(await c.callHle('kernel32.dll', 'MoveFileExA', [c.arg(0), c.arg(1), c.arg(4)]));
});
def(K32, 'CreateDirectoryExA', 3, async (c) => {
	c.ret(await c.callHle('kernel32.dll', 'CreateDirectoryA', [c.arg(1), c.arg(2)]));
});
def(K32, 'CreateDirectoryExW', 3, async (c) => {
	c.ret(await c.callHle('kernel32.dll', 'CreateDirectoryW', [c.arg(1), c.arg(2)]));
});
def(K32, ['CreateHardLinkA', 'CreateHardLinkW'], 3, async (c) => {
	// the VFS has no links; a copy gives the same contents under the new name
	const fn = c.wide ? 'CopyFileW' : 'CopyFileA';
	c.ret(await c.callHle('kernel32.dll', fn, [c.arg(1), c.arg(0), 1]));
});
def(K32, ['CreateSymbolicLinkA', 'CreateSymbolicLinkW'], 3, (c) => c.fail(ERROR_PRIVILEGE_NOT_HELD));
def(K32, 'GetSystemWindowsDirectoryA', 2, async (c) => {
	c.ret(await c.callHle('kernel32.dll', 'GetWindowsDirectoryA', [c.arg(0), c.arg(1)]));
});
def(K32, 'GetSystemWindowsDirectoryW', 2, async (c) => {
	c.ret(await c.callHle('kernel32.dll', 'GetWindowsDirectoryW', [c.arg(0), c.arg(1)]));
});

def(K32, 'NeedCurrentDirectoryForExePathW', 1, (c) =>
	c.ret(c.host.env.has('NODEFAULTCURRENTDIRECTORYINEXEPATH') ? 0 : 1)
);
def(K32, 'NeedCurrentDirectoryForExePathA', 1, (c) =>
	c.ret(c.host.env.has('NODEFAULTCURRENTDIRECTORYINEXEPATH') ? 0 : 1)
);

const driveLetters = (c: CoverageCall): string[] => {
	const set = new Set(['C', 'Z']);
	for (const d of c.host.kernel.objectManager.listDrives()) {
		const ch = d.letter.trim().toUpperCase()[0];
		if (ch && ch >= 'A' && ch <= 'Z') set.add(ch);
	}
	return [...set].sort();
};

// MULTI_SZ result: returns characters stored including both NULs
def(K32, ['QueryDosDeviceA', 'QueryDosDeviceW'], 3, (c) => {
	const name = c.arg(0) !== 0 ? c.argStr(0).toUpperCase() : null;
	const letters = driveLetters(c);
	let items: string[];
	if (name === null) items = [...letters.map((l) => `${l}:`), 'NUL', 'PRN', 'AUX', 'CON'];
	else if (/^[A-Z]:$/.test(name) && letters.includes(name[0]))
		items = [`\\Device\\HarddiskVolume${letters.indexOf(name[0]) + 1}`];
	else if (name === 'NUL') items = ['\\Device\\Null'];
	else return c.fail(ERROR_FILE_NOT_FOUND);
	const need = items.reduce((n, s) => n + s.length + 1, 0) + 1;
	const buf = c.arg(1);
	const max = c.arg(2);
	if (buf === 0 || max < need) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	let pos = 0;
	const unit = c.wide ? 2 : 1;
	for (const s of items) {
		c.putStr(buf + pos * unit, s, s.length + 1);
		pos += s.length + 1;
	}
	if (c.wide) c.mem.writeU16(buf + pos * 2, 0);
	else c.mem.writeU8(buf + pos, 0);
	c.ret(need);
});

def(K32, ['GetDiskFreeSpaceA', 'GetDiskFreeSpaceW'], 5, (c) => {
	// 4 KB clusters; both counts stay under 2 GB so 32-bit products of Windows 9x
	// era callers (sectors * bytes * clusters) do not overflow
	const put = (i: number, v: number): void => {
		if (c.arg(i) !== 0) c.mem.writeU32(c.arg(i), v >>> 0);
	};
	put(1, 8);
	put(2, 512);
	put(3, 0x6_0000);
	put(4, 0x7_fff0);
	c.ok();
});

def(K32, 'GetVolumeNameForVolumeMountPointW', 3, (c) => {
	const mount = c.argStr(0).toUpperCase();
	const letters = driveLetters(c);
	if (!/^[A-Z]:\\$/.test(mount) || !letters.includes(mount[0])) return c.fail(ERROR_INVALID_PARAMETER);
	const idx = letters.indexOf(mount[0]);
	const name = `\\\\?\\Volume{6b2e9d3c-0000-0000-0000-${(0x100000 + idx).toString(16).padStart(12, '0')}}\\`;
	if (c.arg(2) <= name.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.putStr(c.arg(1), name, c.arg(2));
	c.ok();
});

def(K32, ['GetVolumePathNameA', 'GetVolumePathNameW'], 3, (c) => {
	const full = c.fullPath(c.argStr(0));
	const root = full.startsWith('\\\\')
		? full.split('\\').slice(0, 4).join('\\') + '\\'
		: `${full.slice(0, 2).toUpperCase()}\\`;
	if (c.arg(2) <= root.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.putStr(c.arg(1), root, c.arg(2));
	c.ok();
});

def(K32, 'GetVolumePathNamesForVolumeNameW', 4, (c) => {
	const vol = c.argStr(0);
	const m = /-([0-9a-f]{12})\}\\$/i.exec(vol);
	const letters = driveLetters(c);
	const idx = m ? parseInt(m[1], 16) - 0x100000 : -1;
	if (idx < 0 || idx >= letters.length) return c.fail(ERROR_INVALID_PARAMETER);
	const root = `${letters[idx]}:\\`;
	const need = root.length + 2;
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), need);
	if (c.arg(1) === 0 || c.arg(2) < need) return c.fail(ERROR_MORE_DATA);
	c.putStr(c.arg(1), root, root.length + 1);
	c.mem.writeU16(c.arg(1) + (root.length + 1) * 2, 0);
	c.ok();
});

def(K32, ['SetVolumeLabelA', 'SetVolumeLabelW'], 2, (c) => c.ok());

// SCS_32BIT_BINARY 0, SCS_DOS_BINARY 1, SCS_WOW_BINARY 2, SCS_64BIT_BINARY 6
def(K32, ['GetBinaryTypeA', 'GetBinaryTypeW', 'GetBinaryType'], 2, async (c) => {
	const wide = c.fn === 'GetBinaryTypeW';
	const path = c.str(c.arg(0), wide);
	const posix = c.winToPosix(c.fullPath(path));
	let bytes: Uint8Array;
	try {
		bytes = await c.host.kernel.fs.readFileBytes(posix);
	} catch {
		return c.fail(ERROR_FILE_NOT_FOUND);
	}
	const put = (t: number): void => {
		if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), t);
		c.ok();
	};
	if (bytes.length < 2 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) {
		if (/\.com$/i.test(path)) return put(1);
		return c.fail(ERROR_BAD_EXE_FORMAT);
	}
	const lfanew =
		bytes.length >= 0x40 ? bytes[0x3c] | (bytes[0x3d] << 8) | (bytes[0x3e] << 16) | (bytes[0x3f] << 24) : 0;
	if (lfanew > 0 && lfanew + 0x1a < bytes.length) {
		const sig = String.fromCharCode(bytes[lfanew], bytes[lfanew + 1]);
		if (sig === 'PE') {
			const magic = bytes[lfanew + 0x18] | (bytes[lfanew + 0x19] << 8);
			return put(magic === 0x20b ? 6 : 0);
		}
		if (sig === 'NE') return put(2);
	}
	put(1);
});

// ---------------------------------------------------------------------------
// processes, threads and memory

def(K32, 'GetExitCodeProcess', 2, (c) => {
	const h = c.arg(0);
	const out = c.arg(1);
	if (out === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (isCurrentProcess(c, h)) {
		c.mem.writeU32(out, STILL_ACTIVE);
		return c.ok();
	}
	const pid = c.host.openProcessHandles.get(h);
	if (pid !== undefined) {
		const alive = c.host.kernel.listProcesses().some((p) => p.pid === pid);
		c.mem.writeU32(out, alive ? STILL_ACTIVE : 0);
		return c.ok();
	}
	// CreateProcess hands the child to the shell and returns 0x5000; the child runs
	// as its own session, so its handle reads as an exited process with code 0
	if (h === 0x5000) {
		c.mem.writeU32(out, 0);
		return c.ok();
	}
	c.fail(ERROR_INVALID_HANDLE);
});

def(K32, 'FreeLibraryAndExitThread', 2, async (c) => {
	await c.callHle('kernel32.dll', 'FreeLibrary', [c.arg(0)]);
	// ExitThread(code) does not return: drop hModule so the frame reads [ret][code]
	const retAddr = c.mem.readU32(c.cpu.esp);
	c.cpu.esp = (c.cpu.esp + 4) >>> 0;
	c.mem.writeU32(c.cpu.esp, retAddr);
	c.returned = true;
	await c.host.dispatch(c.cpu, c.host.imports.register('kernel32.dll', 'ExitThread').thunkAddr);
});

const forwardSelf = (fn: string, target: string, argc: number, skip = 1): void => {
	def(K32, fn, argc, async (c) => {
		if (!isCurrentProcess(c, c.arg(0))) return c.fail(ERROR_ACCESS_DENIED);
		const args: number[] = [];
		for (let i = skip; i < argc; i++) args.push(c.arg(i));
		c.ret(await c.callHle('kernel32.dll', target, args));
	});
};
forwardSelf('VirtualAllocEx', 'VirtualAlloc', 5);
forwardSelf('VirtualFreeEx', 'VirtualFree', 4);
forwardSelf('VirtualProtectEx', 'VirtualProtect', 5);
forwardSelf('VirtualQueryEx', 'VirtualQuery', 4);
forwardSelf('CreateRemoteThread', 'CreateThread', 7);

def(K32, ['ReadProcessMemory', 'WriteProcessMemory'], 5, (c) => {
	if (!isCurrentProcess(c, c.arg(0))) return c.fail(ERROR_ACCESS_DENIED);
	const [base, buf, size, done] = [c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const [src, dst] = c.fn === 'ReadProcessMemory' ? [base, buf] : [buf, base];
	if (src < 0x10000 || !c.mem.isMapped(src, size) || !c.mem.isMapped(dst, size)) {
		if (done !== 0) c.mem.writeU32(done, 0);
		return c.fail(299); // ERROR_PARTIAL_COPY
	}
	c.mem.copyBlock(dst, src, size);
	if (c.fn === 'WriteProcessMemory') c.mem.notifyCodeWrite(dst, size);
	if (done !== 0) c.mem.writeU32(done, size);
	c.ok();
});

// JIT-compiled code over a patched range must be dropped, as on a real CPU the
// instruction cache must be flushed
def(K32, 'FlushInstructionCache', 3, (c) => {
	if (c.arg(1) !== 0 && c.arg(2) !== 0) c.mem.notifyCodeWrite(c.arg(1), c.arg(2));
	c.ok();
});

def(K32, 'SetProcessWorkingSetSize', 3, (c) => c.ok());
def(K32, 'SetProcessWorkingSetSizeEx', 4, (c) => c.ok());
def(K32, 'GetProcessWorkingSetSize', 3, (c) => {
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 204800);
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 1413120);
	c.ok();
});
def(K32, 'GetProcessWorkingSetSizeEx', 4, (c) => {
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 204800);
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 1413120);
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), 0);
	c.ok();
});
def(K32, ['VirtualLock', 'VirtualUnlock', 'FlushViewOfFile'], 2, (c) => c.ok());
def(K32, 'MapViewOfFileEx', 6, async (c) => {
	c.ret(await c.callHle('kernel32.dll', 'MapViewOfFile', [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)]));
});

const badRange = (c: CoverageCall, p: number, n: number): boolean => n !== 0 && (p < 0x10000 || !c.mem.isMapped(p, n));
def(K32, ['IsBadReadPtr', 'IsBadWritePtr', 'IsBadHugeReadPtr', 'IsBadHugeWritePtr'], 2, (c) =>
	c.ret(badRange(c, c.arg(0), c.arg(1)) ? 1 : 0)
);
def(K32, 'IsBadCodePtr', 1, (c) => c.ret(badRange(c, c.arg(0), 1) ? 1 : 0));
def(K32, ['IsBadStringPtrA', 'IsBadStringPtrW'], 2, (c) => {
	const p = c.arg(0);
	const max = c.arg(1);
	if (max === 0) return c.ret(0);
	if (p < 0x10000) return c.ret(1);
	const unit = c.wide ? 2 : 1;
	for (let i = 0; i < max && i < 0x100000; i++) {
		const a = (p + i * unit) >>> 0;
		if (!c.mem.isMapped(a, unit)) return c.ret(1);
		if ((unit === 2 ? c.mem.readU16(a) : c.mem.readU8(a)) === 0) break;
	}
	c.ret(0);
});

// with no debugger attached the breakpoint would end the process; continuing is
// what a debugger that ignores int 3 does
defConst(K32, 'DebugBreak', 0, 0);

def(K32, ['FatalAppExitA', 'FatalAppExitW'], 2, async (c) => {
	const caption = c.allocStr('Fatal Application Exit');
	await c.callHle('user32.dll', c.wide ? 'MessageBoxW' : 'MessageBoxA', [0, c.arg(1), caption, 0x10]);
	// ExitProcess(code) does not return: the frame becomes [ret][code]
	const retAddr = c.mem.readU32(c.cpu.esp);
	c.cpu.esp = (c.cpu.esp + 4) >>> 0;
	c.mem.writeU32(c.cpu.esp, retAddr);
	c.mem.writeU32(c.cpu.esp + 4, 0xff);
	c.returned = true;
	await c.host.dispatch(c.cpu, c.host.imports.register('kernel32.dll', 'ExitProcess').thunkAddr);
});

let executionState = 0x8000_0000; // ES_CONTINUOUS
def(K32, 'SetThreadExecutionState', 1, (c) => {
	const prev = executionState;
	const flags = c.arg(0);
	if (flags & 0x8000_0000) executionState = flags;
	c.ret(prev);
});

def(K32, 'RegisterApplicationRestart', 2, (c) => c.ret(0));
def(K32, 'UnregisterApplicationRestart', 0, (c) => c.ret(0));
def(K32, 'RegisterApplicationRecoveryCallback', 4, (c) => c.ret(0));
defConst(K32, 'UnregisterApplicationRecoveryCallback', 0, 0);
def(K32, 'ApplicationRecoveryInProgress', 1, (c) => {
	if (c.arg(0) === 0) return c.ret(0x8007_0057);
	c.mem.writeU32(c.arg(0), 0);
	c.ret(0);
});
def(K32, 'ApplicationRecoveryFinished', 1, (c) => c.ret(0));

def(K32, 'DisableThreadLibraryCalls', 1, (c) => c.ok());
def(K32, 'RegisterServiceProcess', 2, (c) => c.ok());
defConst(K32, 'TermsrvAppInstallMode', 0, 0);
def(K32, 'SetTermsrvAppInstallMode', 1, (c) => c.ret(0));
const BASE_SEARCH_PATH_ENABLE_SAFE_SEARCHMODE = 0x0000_0001;
const BASE_SEARCH_PATH_PERMANENT = 0x0000_8000;
const BASE_SEARCH_PATH_DISABLE_SAFE_SEARCHMODE = 0x0001_0000;
const BASE_SEARCH_PATH_VALID =
	BASE_SEARCH_PATH_ENABLE_SAFE_SEARCHMODE |
	BASE_SEARCH_PATH_PERMANENT |
	BASE_SEARCH_PATH_DISABLE_SAFE_SEARCHMODE;
let searchPathMode = 0;

defBoth(K32, ['SetDllDirectoryA', 'SetDllDirectoryW'], 1, (c) => c.ok());
defBoth(K32, 'SetDefaultDllDirectories', 1, (c) => c.ok());
defBoth(K32, 'SetSearchPathMode', 1, (c) => {
	const flags = c.arg(0) >>> 0;
	if ((flags & ~BASE_SEARCH_PATH_VALID) !== 0) return c.fail(ERROR_INVALID_PARAMETER);
	const en = (flags & BASE_SEARCH_PATH_ENABLE_SAFE_SEARCHMODE) !== 0;
	const dis = (flags & BASE_SEARCH_PATH_DISABLE_SAFE_SEARCHMODE) !== 0;
	if (en && dis) return c.fail(ERROR_INVALID_PARAMETER);
	const perm = (flags & BASE_SEARCH_PATH_PERMANENT) !== 0;
	if (perm && !en && !dis) return c.fail(ERROR_INVALID_PARAMETER);
	const curMode = searchPathMode & (BASE_SEARCH_PATH_ENABLE_SAFE_SEARCHMODE | BASE_SEARCH_PATH_DISABLE_SAFE_SEARCHMODE);
	const nextMode = flags & (BASE_SEARCH_PATH_ENABLE_SAFE_SEARCHMODE | BASE_SEARCH_PATH_DISABLE_SAFE_SEARCHMODE);
	if ((searchPathMode & BASE_SEARCH_PATH_PERMANENT) !== 0 && nextMode !== curMode) {
		return c.fail(ERROR_ACCESS_DENIED);
	}
	searchPathMode = (searchPathMode & BASE_SEARCH_PATH_PERMANENT) | flags;
	c.ok();
});
def(K32, 'GetHandleInformation', 2, (c) => {
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0);
	c.ok();
});
def(K32, 'SetHandleInformation', 3, (c) => c.ok());
def(K32, 'SwitchToThread', 0, async (c) => {
	await c.callHle('kernel32.dll', 'Sleep', [0]);
	c.ret(1);
});
def(K32, 'InterlockedCompareExchange64', 5, (c) => {
	const p = c.arg(0);
	const exch = c.arg64(1);
	const comp = c.arg64(3);
	const old = c.mem.readU64(p);
	if (old === comp) c.mem.writeU64(p, exch);
	c.ret64(old);
});

// Windows 9x flat thunk set up for a 16-bit DLL: there is no 16-bit side to connect to
def(K32, 'ThunkConnect32', 6, (c) => c.ret(0));
def(K32, 'ConvertToGlobalHandle', 1, (c) => c.ret(c.arg(0)));

def(K32, 'GetThreadSelectorEntry', 3, (c) => c.fail(ERROR_NOT_SUPPORTED));
def(K32, 'GetThreadIOPendingFlag', 2, (c) => {
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0);
	c.ok();
});

// THREADENTRY32: one thread per snapshot, the caller's own
const threadSnapshots = new Map<number, number>();
def(K32, ['Thread32First', 'Thread32Next'], 2, async (c) => {
	const h = c.arg(0);
	const te = c.arg(1);
	if (te === 0 || c.mem.readU32(te) < 28) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	const idx = c.fn === 'Thread32First' ? 0 : (threadSnapshots.get(h) ?? 1);
	if (idx > 0) return c.fail(ERROR_NO_MORE_FILES);
	threadSnapshots.set(h, idx + 1);
	const tid = await c.callHle('kernel32.dll', 'GetCurrentThreadId', []);
	c.mem.writeU32(te + 4, 0);
	c.mem.writeU32(te + 8, tid);
	c.mem.writeU32(te + 12, c.host.pid);
	c.mem.writeU32(te + 16, 8);
	c.mem.writeU32(te + 20, 0);
	c.mem.writeU32(te + 24, 0);
	c.ok();
});

// ---------------------------------------------------------------------------
// heaps and synchronization

def(K32, 'HeapValidate', 3, (c) => c.ok());
def(K32, 'HeapCompact', 2, (c) => c.ret(0x10_0000));
def(K32, 'HeapWalk', 2, (c) => c.fail(ERROR_NO_MORE_ITEMS));
def(K32, ['HeapLock', 'HeapUnlock'], 1, (c) => c.ok());
def(K32, 'GetProcessHeaps', 2, async (c) => {
	const heap = await c.callHle('kernel32.dll', 'GetProcessHeap', []);
	if (c.arg(0) >= 1 && c.arg(1) !== 0) c.mem.writeU32(c.arg(1), heap);
	c.ret(1);
});
def(K32, 'HeapQueryInformation', 5, (c) => {
	const [cls, info, len, ret] = [c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (cls !== 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (ret !== 0) c.mem.writeU32(ret, 4);
	if (info === 0 || len < 4) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	// HEAP_LFH (2) is the default heap front end from Windows Vista on
	c.mem.writeU32(info, /^win(7|81|10|11)$/.test(c.host.compatProfile) ? 2 : 0);
	c.ok();
});
def(K32, 'LocalHandle', 1, (c) => c.ret(c.arg(0)));
def(K32, 'LocalCompact', 1, (c) => c.ret(0x10_0000));

def(K32, 'PulseEvent', 1, async (c) => {
	const ok = await c.callHle('kernel32.dll', 'SetEvent', [c.arg(0)]);
	if (ok) {
		const threads = (c.host as unknown as { threads?: Win32ThreadManager }).threads;
		if (threads) {
			const curTid = threads.getCurrentTid();
			const coop = threads.getRunnableCooperativeThreads(curTid, performance.now());
			for (const ct of coop) {
				await threads.runThreadCooperative(ct);
			}
		}
		await c.callHle('kernel32.dll', 'ResetEvent', [c.arg(0)]);
	}
	c.ret(ok);
});
def(K32, 'SignalObjectAndWait', 4, async (c) => {
	const hToSignal = c.arg(0) >>> 0;
	const threads = (c.host as unknown as { threads?: Win32ThreadManager }).threads;
	const kind = threads?.getSyncObjectKind(hToSignal) ?? null;
	let ok = 0;
	if (kind === 'event') {
		ok = await c.callHle('kernel32.dll', 'SetEvent', [hToSignal]);
	} else if (kind === 'semaphore') {
		ok = await c.callHle('kernel32.dll', 'ReleaseSemaphore', [hToSignal, 1, 0]);
	} else if (kind === 'mutex') {
		ok = await c.callHle('kernel32.dll', 'ReleaseMutex', [hToSignal]);
	} else {
		c.mem.setLastError(ERROR_INVALID_HANDLE);
		c.ret(0xffff_ffff);
		return;
	}
	if (!ok) {
		c.ret(0xffff_ffff);
		return;
	}
	c.ret(await c.callHle('kernel32.dll', 'WaitForSingleObjectEx', [c.arg(1), c.arg(2), c.arg(3)]));
});
def(K32, 'ReinitializeCriticalSection', 1, async (c) => {
	await c.callHle('kernel32.dll', 'InitializeCriticalSection', [c.arg(0)]);
	c.ret(0);
});
def(K32, 'UninitializeCriticalSection', 1, async (c) => {
	await c.callHle('kernel32.dll', 'DeleteCriticalSection', [c.arg(0)]);
	c.ret(0);
});

// a closable kernel handle for objects that never signal here (jobs, private namespaces, change notifications)
const quietHandle = (c: CoverageCall): Promise<number> => c.callHle('kernel32.dll', 'CreateEventW', [0, 1, 0, 0]);

def(K32, ['FindFirstChangeNotificationA', 'FindFirstChangeNotificationW'], 3, async (c) => {
	if (!(await c.exists(c.fullPath(c.argStr(0))))) return c.fail(ERROR_PATH_NOT_FOUND, 0xffff_ffff);
	c.ret(await quietHandle(c));
});
def(K32, 'FindNextChangeNotification', 1, (c) => c.ok());
def(K32, 'FindCloseChangeNotification', 1, async (c) => {
	c.ret(await c.callHle('kernel32.dll', 'CloseHandle', [c.arg(0)]));
});
// nothing in the VFS reports changes: an overlapped request stays pending, a
// synchronous one would block forever and is refused instead
def(K32, 'ReadDirectoryChangesW', 8, (c) => {
	if (c.arg(6) === 0) return c.fail(ERROR_INVALID_FUNCTION);
	if (c.arg(5) !== 0) c.mem.writeU32(c.arg(5), 0);
	c.ok();
});

def(K32, ['CreateJobObjectA', 'CreateJobObjectW'], 2, async (c) => c.ret(await quietHandle(c)));
def(K32, ['OpenJobObjectA', 'OpenJobObjectW'], 3, (c) => c.fail(ERROR_FILE_NOT_FOUND));
def(K32, 'AssignProcessToJobObject', 2, (c) => c.ok());
def(K32, 'SetInformationJobObject', 4, (c) => c.ok());
def(K32, 'TerminateJobObject', 2, (c) => c.ok());
def(K32, 'QueryInformationJobObject', 5, (c) => {
	if (c.arg(2) !== 0 && c.arg(3) > 0) c.mem.zero(c.arg(2), c.arg(3));
	if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), c.arg(3));
	c.ok();
});
def(K32, 'IsProcessInJob', 3, (c) => {
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 0);
	c.ok();
});

def(K32, 'CreateBoundaryDescriptorW', 2, (c) => c.ret(privateHandle()));
def(K32, 'CreateBoundaryDescriptorA', 2, (c) => c.ret(privateHandle()));
def(K32, 'DeleteBoundaryDescriptor', 1, (c) => c.ret(0));
def(K32, 'AddSIDToBoundaryDescriptor', 2, (c) => c.ok());
def(K32, ['CreatePrivateNamespaceW', 'CreatePrivateNamespaceA'], 3, async (c) => c.ret(await quietHandle(c)));
def(K32, ['OpenPrivateNamespaceW', 'OpenPrivateNamespaceA'], 2, (c) => c.fail(ERROR_PATH_NOT_FOUND));
def(K32, 'ClosePrivateNamespace', 2, async (c) => {
	c.ret(await c.callHle('kernel32.dll', 'CloseHandle', [c.arg(0)]));
});

// pools and cleanup groups are containers; the work, wait and timer objects that
// run callbacks have their own handlers
def(K32, 'CreateThreadpool', 1, (c) => c.ret(c.scratch(64)));
def(K32, 'CloseThreadpool', 1, (c) => c.ret(0));
def(K32, 'SetThreadpoolThreadMaximum', 2, (c) => c.ret(0));
def(K32, 'SetThreadpoolThreadMinimum', 2, (c) => c.ok());
def(K32, 'CreateThreadpoolCleanupGroup', 0, (c) => c.ret(c.scratch(64)));
def(K32, 'CloseThreadpoolCleanupGroup', 1, (c) => c.ret(0));
def(K32, 'CloseThreadpoolCleanupGroupMembers', 3, (c) => c.ret(0));
def(K32, 'CallbackMayRunLong', 1, (c) => c.ok());

def(K32, 'InitializeProcThreadAttributeList', 4, (c) => {
	const need = 8 + c.arg(1) * 24;
	const pSize = c.arg(3);
	if (pSize === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const have = c.mem.readU32(pSize);
	c.mem.writeU32(pSize, need);
	if (c.arg(0) === 0 || have < need) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.mem.zero(c.arg(0), need);
	c.ok();
});
def(K32, 'UpdateProcThreadAttribute', 7, (c) => c.ok());
def(K32, 'DeleteProcThreadAttributeList', 1, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// overlapped I/O and locks (every request here completes before it returns)

def(K32, 'GetOverlappedResult', 4, (c) => {
	const ov = c.arg(1);
	if (ov === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const status = c.mem.readU32(ov);
	if (status === STATUS_PENDING && c.arg(3) === 0) return c.fail(ERROR_IO_INCOMPLETE);
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), c.mem.readU32(ov + 4));
	if (status !== 0 && status !== STATUS_PENDING) {
		// STATUS_END_OF_FILE
		return c.fail(status === 0xc000_0011 ? ERROR_HANDLE_EOF : 31);
	}
	c.ok();
});
def(K32, 'CancelIo', 1, (c) => c.ok());
def(K32, 'CancelIoEx', 2, (c) => c.fail(ERROR_NOT_FOUND));
def(K32, 'CancelSynchronousIo', 1, (c) => c.fail(ERROR_NOT_FOUND));
def(K32, 'LockFile', 5, (c) => (c.host.fileHandles.has(c.arg(0)) ? c.ok() : c.fail(ERROR_INVALID_HANDLE)));
def(K32, 'UnlockFile', 5, (c) => (c.host.fileHandles.has(c.arg(0)) ? c.ok() : c.fail(ERROR_INVALID_HANDLE)));
def(K32, 'LockFileEx', 6, (c) => (c.host.fileHandles.has(c.arg(0)) ? c.ok() : c.fail(ERROR_INVALID_HANDLE)));
def(K32, 'UnlockFileEx', 5, (c) => (c.host.fileHandles.has(c.arg(0)) ? c.ok() : c.fail(ERROR_INVALID_HANDLE)));

defBoth(K32, 'SetFilePointerEx', 5, async (c) => {
	const rec = c.host.fileHandles.get(c.arg(0));
	if (!rec) return c.fail(ERROR_INVALID_HANDLE);
	const move = c.x64
		? BigInt.asIntN(64, c.arg64(1))
		: (BigInt(c.arg(2) | 0) << 32n) | BigInt(c.arg(1) >>> 0);
	const pNewPos = c.x64 ? c.arg(2) : c.arg(3);
	const method = c.x64 ? c.arg(3) : c.arg(4);
	let origin = 0n;
	if (method === 1) {
		origin = BigInt(rec.position);
	} else if (method === 2) {
		try {
			const s = await c.host.kernel.fs.stat(rec.posixPath);
			origin = BigInt(s.size ?? 0);
		} catch {
			origin = 0n;
		}
	}
	const nextPos = origin + move;
	if (nextPos < 0n) return c.fail(131); // ERROR_NEGATIVE_SEEK
	rec.position = Number(nextPos);
	if (pNewPos !== 0) {
		c.mem.writeU32(pNewPos, Number(nextPos & 0xffff_ffffn) >>> 0);
		c.mem.writeU32(pNewPos + 4, Number((nextPos >> 32n) & 0xffff_ffffn) >>> 0);
	}
	c.ok();
});

defBoth(K32, 'GetCurrentProcessorNumber', 0, (c) => c.ret(0));

defBoth(K32, 'GetFileInformationByName', 4, async (c) => {
	const [pName, cls, buf, size] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pName === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const winPath = c.mem.readWString(pName);
	if (!winPath) return c.fail(ERROR_INVALID_PARAMETER);
	const posix = c.host.kernel.objectManager.windowsToPosix(winPath);
	let st: { size: number; isDirectory: boolean; mtimeMs: number } | null = null;
	try {
		const s = await c.host.kernel.fs.stat(posix);
		st = { size: s.size ?? 0, isDirectory: !!s.isDirectory, mtimeMs: s.mtimeMs || Date.now() };
	} catch {
		return c.fail(ERROR_FILE_NOT_FOUND);
	}
	if (cls === 0) {
		// FileStatByNameInfo / FILE_STAT_INFORMATION (72 bytes)
		if (size < 72) return c.fail(ERROR_INSUFFICIENT_BUFFER);
		for (let i = 0; i < 72; i += 4) c.mem.writeU32(buf + i, 0);
		for (let i = 0; i < 4; i++) c.writeFileTime(buf + 8 + i * 8, st.mtimeMs);
		c.mem.writeU64(buf + 40, BigInt(st.size));
		c.mem.writeU64(buf + 48, BigInt(st.size));
		c.mem.writeU32(buf + 56, st.isDirectory ? 0x10 : 0x80);
		return c.ok();
	}
	if (cls === 1) {
		// FileStatLxByNameInfo (96 bytes)
		if (size < 96) return c.fail(ERROR_INSUFFICIENT_BUFFER);
		for (let i = 0; i < 96; i += 4) c.mem.writeU32(buf + i, 0);
		for (let i = 0; i < 4; i++) c.writeFileTime(buf + 8 + i * 8, st.mtimeMs);
		c.mem.writeU64(buf + 40, BigInt(st.size));
		c.mem.writeU64(buf + 48, BigInt(st.size));
		c.mem.writeU32(buf + 56, st.isDirectory ? 0x10 : 0x80);
		return c.ok();
	}
	return c.fail(ERROR_NOT_SUPPORTED);
});

def(K32, 'GetFinalPathNameByHandleW', 4, (c) => {
	const rec = c.host.fileHandles.get(c.arg(0));
	if (!rec) return c.fail(ERROR_INVALID_HANDLE);
	const win = c.host.kernel.objectManager.posixToWindows(rec.posixPath);
	const flags = c.arg(3);
	// VOLUME_NAME_NONE 4: the path without the drive; VOLUME_NAME_DOS 0: \\?\C:\...
	const text = flags & 4 ? win.replace(/^[a-zA-Z]:/, '') : `\\\\?\\${win}`;
	if (c.arg(2) <= text.length) return c.ret(text.length + 1);
	c.putStr(c.arg(1), text, c.arg(2), true);
	c.ret(text.length);
});

def(K32, 'GetFileInformationByHandleEx', 4, async (c) => {
	const rec = c.host.fileHandles.get(c.arg(0));
	if (!rec) return c.fail(ERROR_INVALID_HANDLE);
	const [cls, buf, size] = [c.arg(1), c.arg(2), c.arg(3)];
	let st = { size: 0, isDirectory: false, mtimeMs: Date.now() };
	try {
		const s = await c.host.kernel.fs.stat(rec.posixPath);
		st = { size: s.size ?? 0, isDirectory: !!s.isDirectory, mtimeMs: s.mtimeMs || Date.now() };
	} catch {
		// a new file with no stat yet reads as empty
	}
	if (cls === 0) {
		// FILE_BASIC_INFO: four LARGE_INTEGER times then FileAttributes
		if (size < 40) return c.fail(ERROR_INSUFFICIENT_BUFFER);
		for (let i = 0; i < 4; i++) c.writeFileTime(buf + i * 8, st.mtimeMs);
		c.mem.writeU32(buf + 32, st.isDirectory ? 0x10 : 0x80);
		c.mem.writeU32(buf + 36, 0);
		return c.ok();
	}
	if (cls === 1) {
		// FILE_STANDARD_INFO
		if (size < 24) return c.fail(ERROR_INSUFFICIENT_BUFFER);
		const alloc = Math.ceil(st.size / 4096) * 4096;
		c.mem.writeU64(buf, BigInt(alloc));
		c.mem.writeU64(buf + 8, BigInt(st.size));
		c.mem.writeU32(buf + 16, 1);
		c.mem.writeU8(buf + 20, 0);
		c.mem.writeU8(buf + 21, st.isDirectory ? 1 : 0);
		return c.ok();
	}
	if (cls === 2) {
		// FILE_NAME_INFO: FileNameLength in bytes, then the path without the drive
		const name = c.host.kernel.objectManager.posixToWindows(rec.posixPath).replace(/^[a-zA-Z]:/, '');
		if (size < 4) return c.fail(ERROR_INSUFFICIENT_BUFFER);
		c.mem.writeU32(buf, name.length * 2);
		const room = Math.floor((size - 4) / 2);
		for (let i = 0; i < Math.min(room, name.length); i++) c.mem.writeU16(buf + 4 + i * 2, name.charCodeAt(i));
		return room >= name.length ? c.ok() : c.fail(ERROR_MORE_DATA);
	}
	c.fail(ERROR_INVALID_PARAMETER);
});

// alternate data streams: every file has its unnamed ::$DATA stream only
const streamFinds = new Set<number>();
def(K32, 'FindFirstStreamW', 4, async (c) => {
	const posix = c.winToPosix(c.fullPath(c.argStr(0)));
	let size = 0;
	try {
		const st = await c.host.kernel.fs.stat(posix);
		if (st.isDirectory) return c.fail(ERROR_HANDLE_EOF, 0xffff_ffff);
		size = st.size ?? 0;
	} catch {
		return c.fail(ERROR_FILE_NOT_FOUND, 0xffff_ffff);
	}
	const data = c.arg(2);
	c.mem.writeU64(data, BigInt(size));
	c.mem.writeWString(data + 8, '::$DATA', 296);
	const h = privateHandle();
	streamFinds.add(h);
	c.ret(h);
});
def(K32, 'FindNextStreamW', 2, (c) => c.fail(streamFinds.has(c.arg(0)) ? ERROR_HANDLE_EOF : ERROR_INVALID_HANDLE));

// ---------------------------------------------------------------------------
// activation contexts: no manifests are loaded, so lookups miss

def(K32, ['FindActCtxSectionStringA', 'FindActCtxSectionStringW'], 5, (c) => c.fail(ERROR_SXS_KEY_NOT_FOUND));
def(K32, 'FindActCtxSectionGuid', 5, (c) => c.fail(ERROR_SXS_KEY_NOT_FOUND));
def(K32, 'QueryActCtxW', 7, (c) => {
	const [hCtx, cls, buf, len, pRet] = [c.arg(1), c.arg(3), c.arg(4), c.arg(5), c.arg(6)];
	// ActivationContextBasicInformation 1, RunlevelInformationInActivationContext 5
	const need = cls === 1 ? 8 : cls === 5 ? 12 : 0;
	if (need === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (pRet !== 0) c.mem.writeU32(pRet, need);
	if (buf === 0 || len < need) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	if (cls === 1) {
		c.mem.writeU32(buf, hCtx);
		c.mem.writeU32(buf + 4, 0);
	} else {
		c.mem.writeU32(buf, 0);
		c.mem.writeU32(buf + 4, 1); // ACTCTX_RUN_LEVEL_AS_INVOKER
		c.mem.writeU32(buf + 8, 0);
	}
	c.ok();
});

// ---------------------------------------------------------------------------
// devices: no IOCTL reaches a driver here

def(K32, 'DeviceIoControl', 8, (c) => {
	if (c.arg(6) !== 0) c.mem.writeU32(c.arg(6), 0);
	c.fail(ERROR_INVALID_FUNCTION);
});

for (const fn of [
	'SetCommTimeouts',
	'GetCommTimeouts',
	'ClearCommError',
	'SetupComm',
	'GetCommState',
	'SetCommState',
	'GetCommModemStatus',
	'SetCommMask',
	'GetCommMask',
	'SetCommBreak',
	'ClearCommBreak',
	'GetCommProperties',
]) {
	def(
		K32,
		fn,
		fn === 'ClearCommError' || fn === 'SetupComm' ? 3 : fn === 'SetCommBreak' || fn === 'ClearCommBreak' ? 1 : 2,
		(c) => c.fail(ERROR_INVALID_HANDLE)
	);
}
def(K32, 'PurgeComm', 2, (c) => c.fail(ERROR_INVALID_HANDLE));
def(K32, 'EscapeCommFunction', 2, (c) => c.fail(ERROR_INVALID_HANDLE));
def(K32, 'WaitCommEvent', 3, (c) => c.fail(ERROR_INVALID_HANDLE));
def(K32, ['GetCommConfig', 'SetCommConfig'], 3, (c) => c.fail(ERROR_INVALID_HANDLE));
def(K32, ['CommConfigDialogA', 'CommConfigDialogW'], 3, (c) => c.fail(ERROR_FILE_NOT_FOUND));
def(K32, ['GetDefaultCommConfigA', 'GetDefaultCommConfigW', 'SetDefaultCommConfigA', 'SetDefaultCommConfigW'], 3, (c) =>
	c.fail(ERROR_FILE_NOT_FOUND)
);
def(K32, 'GetTapeStatus', 1, (c) => c.ret(ERROR_INVALID_FUNCTION));

// "baud=1200 parity=N data=8 stop=1" or the MODE form "COM1:96,n,8,1"
def(K32, ['BuildCommDCBA', 'BuildCommDCBW'], 2, (c) => {
	const s = c
		.argStr(0)
		.trim()
		.replace(/^COM\d+:\s*/i, '');
	const dcb = c.arg(1);
	if (dcb === 0) return c.fail(ERROR_INVALID_PARAMETER);
	let baud = c.mem.readU32(dcb + 4) || 9600;
	let parity = 0;
	let data = 8;
	let stop = 0;
	const parityOf = (p: string): number => ({ n: 0, o: 1, e: 2, m: 3, s: 4 })[p.toLowerCase() as 'n'] ?? -1;
	if (/=/.test(s)) {
		for (const m of s.matchAll(/(\w+)\s*=\s*([\w.]+)/g)) {
			const k = m[1].toLowerCase();
			if (k === 'baud') baud = Number(m[2]);
			else if (k === 'parity') parity = parityOf(m[2]);
			else if (k === 'data') data = Number(m[2]);
			else if (k === 'stop') stop = m[2] === '1.5' ? 1 : Number(m[2]) === 2 ? 2 : 0;
		}
	} else {
		const f = s.split(',').map((x) => x.trim());
		const b = Number(f[0]);
		// two-digit MODE speeds name the first digits of the rate
		baud =
			b === 11
				? 110
				: b === 15
					? 150
					: b === 30
						? 300
						: b === 60
							? 600
							: b === 12
								? 1200
								: b === 24
									? 2400
									: b === 48
										? 4800
										: b === 96
											? 9600
											: b === 19
												? 19200
												: b;
		if (f[1]) parity = parityOf(f[1]);
		if (f[2]) data = Number(f[2]);
		if (f[3]) stop = f[3] === '1.5' ? 1 : f[3] === '2' ? 2 : 0;
	}
	if (!Number.isFinite(baud) || baud <= 0 || parity < 0 || data < 5 || data > 8)
		return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(dcb, 28);
	c.mem.writeU32(dcb + 4, baud);
	const bits = c.mem.readU32(dcb + 8);
	c.mem.writeU32(dcb + 8, (bits | 1 | (parity !== 0 ? 2 : 0)) >>> 0); // fBinary, fParity
	c.mem.writeU8(dcb + 18, data);
	c.mem.writeU8(dcb + 19, parity);
	c.mem.writeU8(dcb + 20, stop);
	c.ok();
});

// ---------------------------------------------------------------------------
// national language support (the HLE runs as en-US, LCID 0x0409)

const LOCALES: ReadonlyArray<[number, string, string]> = [
	[0x0409, 'en-US', 'English (United States)'],
	[0x0809, 'en-GB', 'English (United Kingdom)'],
	[0x0c09, 'en-AU', 'English (Australia)'],
	[0x1009, 'en-CA', 'English (Canada)'],
	[0x0407, 'de-DE', 'German (Germany)'],
	[0x040c, 'fr-FR', 'French (France)'],
	[0x0c0a, 'es-ES', 'Spanish (Spain)'],
	[0x0410, 'it-IT', 'Italian (Italy)'],
	[0x0413, 'nl-NL', 'Dutch (Netherlands)'],
	[0x0416, 'pt-BR', 'Portuguese (Brazil)'],
	[0x0816, 'pt-PT', 'Portuguese (Portugal)'],
	[0x041d, 'sv-SE', 'Swedish (Sweden)'],
	[0x0406, 'da-DK', 'Danish (Denmark)'],
	[0x0414, 'nb-NO', 'Norwegian, Bokmal (Norway)'],
	[0x040b, 'fi-FI', 'Finnish (Finland)'],
	[0x0415, 'pl-PL', 'Polish (Poland)'],
	[0x0405, 'cs-CZ', 'Czech (Czech Republic)'],
	[0x040e, 'hu-HU', 'Hungarian (Hungary)'],
	[0x0419, 'ru-RU', 'Russian (Russia)'],
	[0x041f, 'tr-TR', 'Turkish (Turkey)'],
	[0x0408, 'el-GR', 'Greek (Greece)'],
	[0x0411, 'ja-JP', 'Japanese (Japan)'],
	[0x0412, 'ko-KR', 'Korean (Korea)'],
	[0x0804, 'zh-CN', 'Chinese (PRC)'],
	[0x0404, 'zh-TW', 'Chinese (Taiwan)'],
];
export const localeByLcid = (lcid: number): [number, string, string] | undefined => {
	const id = lcid === 0 || lcid === 0x400 || lcid === 0x800 || lcid === 0x7f ? 0x0409 : lcid & 0xffff;
	return LOCALES.find((l) => l[0] === id);
};
export const localeByName = (name: string): [number, string, string] | undefined => {
	if (name === '' || name === '!x-sys-default-locale') return LOCALES[0];
	return LOCALES.find((l) => l[1].toLowerCase() === name.toLowerCase());
};

defConst(K32, ['GetSystemDefaultLangID', 'GetThreadUILanguage'], 0, 0x0409);
def(K32, 'IsValidLanguageGroup', 2, (c) => c.ret(c.arg(0) >= 1 && c.arg(0) <= 17 ? 1 : 0));
def(K32, 'IsValidUILanguage', 1, (c) => c.ret(localeByLcid(c.arg(0)) ? 1 : 0));
def(K32, 'IsValidLocaleName', 1, (c) => c.ret(localeByName(c.argStr(0, true)) ? 1 : 0));
def(K32, 'LocaleNameToLCID', 2, (c) => {
	const l = localeByName(c.arg(0) === 0 ? '' : c.argStr(0, true));
	if (!l) return c.fail(ERROR_INVALID_PARAMETER);
	c.ret(l[0]);
});
def(K32, ['GetSystemDefaultLocaleName', 'GetUserDefaultLocaleName'], 2, (c) => {
	if (c.arg(1) < 6) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.putStr(c.arg(0), 'en-US', c.arg(1), true);
	c.ret(6);
});
def(K32, 'ResolveLocaleName', 3, (c) => {
	const l = localeByName(c.arg(0) === 0 ? '' : c.argStr(0, true).split('-').slice(0, 2).join('-')) ?? LOCALES[0];
	if (c.arg(1) === 0) return c.ret(l[1].length + 1);
	if (c.arg(2) <= l[1].length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.putStr(c.arg(1), l[1], c.arg(2), true);
	c.ret(l[1].length + 1);
});
def(K32, ['VerLanguageNameA', 'VerLanguageNameW'], 3, (c) => {
	const name = localeByLcid(c.arg(0))?.[2] ?? 'Language Neutral';
	if (c.arg(1) === 0) return c.ret(name.length);
	c.ret(c.putStr(c.arg(1), name, c.arg(2)));
});
def(K32, ['SetLocaleInfoA', 'SetLocaleInfoW'], 3, (c) => c.ok());

// stdcall callback(text): stop when it returns FALSE
const enumStrings = async (
	c: CoverageCall,
	cb: number,
	items: readonly string[],
	wide: boolean,
	extra: readonly number[] = []
): Promise<void> => {
	if (cb === 0) return c.fail(ERROR_INVALID_PARAMETER);
	for (const s of items) {
		const p = c.allocStr(s, wide);
		const r = await c.cpu.callGuestStdcallAsync(cb, [p, ...extra], async (addr) => {
			if (!c.host.tryDispatchSync(c.cpu, addr)) await c.host.dispatch(c.cpu, addr);
		});
		c.mem.heapFree(p);
		if (r === 0) break;
	}
	c.ok();
};

def(K32, ['EnumSystemLocalesA', 'EnumSystemLocalesW'], 2, async (c) => {
	await enumStrings(
		c,
		c.arg(0),
		LOCALES.map((l) => l[0].toString(16).toUpperCase().padStart(8, '0')),
		c.wide
	);
});
def(K32, 'EnumSystemLocalesEx', 4, async (c) => {
	// callback(name, LOCALE_WINDOWS 1, lParam)
	await enumStrings(
		c,
		c.arg(0),
		LOCALES.map((l) => l[1]),
		true,
		[1, c.arg(2)]
	);
});
def(K32, ['EnumUILanguagesA', 'EnumUILanguagesW'], 3, async (c) => {
	// MUI_LANGUAGE_NAME 8 asks for "en-US" instead of "0409"
	await enumStrings(c, c.arg(0), [c.arg(1) & 8 ? 'en-US' : '0409'], c.wide, [c.arg(2)]);
});

const GEO_US = 244;
let userGeo = GEO_US;
def(K32, 'GetUserGeoID', 1, (c) => c.ret(userGeo));
def(K32, 'SetUserGeoID', 1, (c) => {
	userGeo = c.arg(0);
	c.ok();
});
def(K32, 'EnumSystemGeoID', 3, async (c) => {
	if (c.arg(2) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	await c.cpu.callGuestStdcallAsync(c.arg(2), [GEO_US], async (addr) => {
		if (!c.host.tryDispatchSync(c.cpu, addr)) await c.host.dispatch(c.cpu, addr);
	});
	c.ok();
});
def(K32, ['GetGeoInfoA', 'GetGeoInfoW'], 5, (c) => {
	if (c.arg(0) !== GEO_US) return c.fail(ERROR_INVALID_PARAMETER);
	// GEO_NATION 1, LATITUDE 2, LONGITUDE 3, ISO2 4, ISO3 5, RFC1766 6, LCID 7, FRIENDLYNAME 8, OFFICIALNAME 9
	const v: Record<number, string> = {
		1: '244',
		2: '39.45',
		3: '-98.908',
		4: 'US',
		5: 'USA',
		6: 'en-us',
		7: '00000409',
		8: 'United States',
		9: 'United States of America',
	};
	const text = v[c.arg(1)];
	if (text === undefined) return c.fail(ERROR_INVALID_PARAMETER);
	if (c.arg(3) === 0) return c.ret(text.length + 1);
	if (c.arg(3) <= text.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.putStr(c.arg(2), text, c.arg(3));
	c.ret(text.length + 1);
});

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
];

// CALTYPE values of the Gregorian calendar (CAL_GREGORIAN 1)
const calendarValue = (type: number): string | null => {
	const t = type & 0xffff;
	if (t === 1) return '1';
	if (t === 2) return 'Gregorian Calendar';
	if (t === 3 || t === 4) return '';
	if (t === 5) return 'M/d/yyyy';
	if (t === 6) return 'dddd, MMMM d, yyyy';
	if (t >= 0x07 && t <= 0x0d) return DAYS[t - 0x07];
	if (t >= 0x0e && t <= 0x14) return DAYS[t - 0x0e].slice(0, 3);
	if (t >= 0x15 && t <= 0x20) return MONTHS[t - 0x15];
	if (t === 0x21 || t === 0x2e) return '';
	if (t >= 0x22 && t <= 0x2d) return MONTHS[t - 0x22].slice(0, 3);
	if (t === 0x2f) return 'MMMM yyyy';
	if (t === 0x30) return '2029';
	if (t >= 0x31 && t <= 0x37) return DAYS[t - 0x31].slice(0, 2);
	if (t === 0x38) return 'MMMM d';
	return null;
};

const getCalendarInfo = (
	c: CoverageCall,
	cal: number,
	type: number,
	buf: number,
	len: number,
	pValue: number
): void => {
	if (cal !== 1 && cal !== 0xffff_ffff) return c.fail(ERROR_INVALID_PARAMETER);
	const text = calendarValue(type);
	if (text === null) return c.fail(ERROR_INVALID_PARAMETER);
	// CAL_RETURN_NUMBER 0x20000000
	if (type & 0x2000_0000) {
		if (pValue === 0 || !/^\d+$/.test(text)) return c.fail(ERROR_INVALID_PARAMETER);
		c.mem.writeU32(pValue, Number(text));
		return c.ret(c.wide ? 2 : 4);
	}
	if (len === 0) return c.ret(text.length + 1);
	if (len <= text.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.putStr(buf, text, len);
	c.ret(text.length + 1);
};
def(K32, ['GetCalendarInfoA', 'GetCalendarInfoW'], 6, (c) =>
	getCalendarInfo(c, c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5))
);
def(K32, 'GetCalendarInfoEx', 7, (c) => getCalendarInfo(c, c.arg(1), c.arg(3), c.arg(4), c.arg(5), c.arg(6)));
def(K32, ['SetCalendarInfoA', 'SetCalendarInfoW'], 4, (c) => c.ok());
def(K32, ['EnumCalendarInfoA', 'EnumCalendarInfoW'], 4, async (c) => {
	const text = calendarValue(c.arg(3));
	await enumStrings(c, c.arg(0), text === null ? [] : [text], c.wide);
});
def(K32, 'EnumCalendarInfoExEx', 6, async (c) => {
	const text = calendarValue(c.arg(4));
	// callback(info, CALID, reserved, lParam)
	await enumStrings(c, c.arg(0), text === null ? [] : [text], true, [1, 0, c.arg(5)]);
});
def(K32, 'EnumTimeFormatsEx', 4, async (c) => {
	// TIME_NOSECONDS 2
	const fmts =
		c.arg(2) & 2 ? ['h:mm tt', 'hh:mm tt', 'H:mm', 'HH:mm'] : ['h:mm:ss tt', 'hh:mm:ss tt', 'H:mm:ss', 'HH:mm:ss'];
	await enumStrings(c, c.arg(0), fmts, true, [c.arg(3)]);
});

def(K32, 'CompareStringEx', 9, async (c) => {
	c.ret(
		await c.callHle('kernel32.dll', 'CompareStringW', [0x0409, c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)])
	);
});
def(K32, 'GetNumberFormatEx', 6, async (c) => {
	c.ret(
		await c.callHle('kernel32.dll', 'GetNumberFormatW', [0x0409, c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)])
	);
});

// "1234.5" -> "$1,234.50", negatives in parentheses (en-US LOCALE_INEGCURR 0)
export function formatCurrencyEnUs(value: string): string | null {
	const m = /^\s*(-?)(\d*)(?:\.(\d*))?\s*$/.exec(value);
	if (!m || (m[2] === '' && (m[3] ?? '') === '')) return null;
	const cents = Math.round(Number(`0.${m[3] ?? '0'}`) * 100);
	let whole = BigInt(m[2] || '0');
	let frac = cents;
	if (frac >= 100) {
		whole += 1n;
		frac -= 100;
	}
	const digits = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	const body = `$${digits}.${frac.toString().padStart(2, '0')}`;
	return m[1] === '-' && (whole !== 0n || frac !== 0) ? `(${body})` : body;
}
const currency = (c: CoverageCall, wide: boolean, valuePtr: number, buf: number, len: number): void => {
	const text = formatCurrencyEnUs(c.str(valuePtr, wide));
	if (text === null) return c.fail(ERROR_INVALID_PARAMETER);
	if (len === 0) return c.ret(text.length + 1);
	if (len <= text.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.putStr(buf, text, len, wide);
	c.ret(text.length + 1);
};
def(K32, ['GetCurrencyFormatA', 'GetCurrencyFormatW'], 6, (c) => currency(c, c.wide, c.arg(2), c.arg(4), c.arg(5)));
def(K32, 'GetCurrencyFormatEx', 6, (c) => currency(c, true, c.arg(2), c.arg(4), c.arg(5)));

// FIND_STARTSWITH 0x100000, FIND_ENDSWITH 0x200000, FIND_FROMSTART 0x400000,
// FIND_FROMEND 0x800000; NORM_IGNORECASE 1, LINGUISTIC_IGNORECASE 0x10
const findString = (src: string, val: string, flags: number, ignoreCase: boolean): number => {
	const s = ignoreCase ? src.toLowerCase() : src;
	const v = ignoreCase ? val.toLowerCase() : val;
	if (flags & 0x10_0000) return s.startsWith(v) ? 0 : -1;
	if (flags & 0x20_0000) return s.endsWith(v) ? s.length - v.length : -1;
	if (flags & 0x80_0000) return s.lastIndexOf(v);
	return s.indexOf(v);
};
const counted = (c: CoverageCall, p: number, n: number): string => {
	const len = n === 0xffff_ffff ? c.mem.wcslenFast(p) : n;
	let out = '';
	for (let i = 0; i < len; i++) out += String.fromCharCode(c.mem.readU16(p + i * 2));
	return out;
};
def(K32, 'FindNLSString', 7, (c) => {
	const flags = c.arg(1);
	const src = counted(c, c.arg(2), c.arg(3));
	const val = counted(c, c.arg(4), c.arg(5));
	const idx = findString(src, val, flags, (flags & 0x11) !== 0);
	const pFound = c.arg(6);
	if (pFound !== 0 && idx >= 0) c.mem.writeU32(pFound, val.length);
	c.ret(idx);
});
def(K32, 'FindStringOrdinal', 6, (c) => {
	const src = counted(c, c.arg(1), c.arg(2));
	const val = counted(c, c.arg(3), c.arg(4));
	c.mem.setLastError(0);
	c.ret(findString(src, val, c.arg(0), c.arg(5) !== 0));
});

// ---------------------------------------------------------------------------
// environment, computer and machine information

const readMultiSz = (c: CoverageCall, p: number, wide: boolean): string[] => {
	const out: string[] = [];
	let cur = p;
	for (let guard = 0; guard < 4096; guard++) {
		const s = c.str(cur, wide);
		if (s === '') break;
		out.push(s);
		cur += (s.length + 1) * (wide ? 2 : 1);
	}
	return out;
};

def(K32, 'SetEnvironmentStringsW', 1, (c) => {
	const items = readMultiSz(c, c.arg(0), true);
	c.host.env.clear();
	for (const s of items) {
		const eq = s.indexOf('=', 1);
		if (eq > 0) c.host.env.set(s.slice(0, eq).toUpperCase(), s.slice(eq + 1));
	}
	c.ok();
});

def(K32, ['GetComputerNameExA', 'GetComputerNameExW'], 3, async (c) => {
	const type = c.arg(0);
	const pSize = c.arg(2);
	if (pSize === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const tmp = c.scratch(64 * 2);
	const tmpSize = c.scratch(4);
	c.mem.writeU32(tmpSize, 64);
	await c.callHle('kernel32.dll', 'GetComputerNameW', [tmp, tmpSize]);
	const name = c.mem.readWString(tmp, 64);
	c.mem.heapFree(tmp);
	c.mem.heapFree(tmpSize);
	// ComputerNameDnsDomain 2 and PhysicalDnsDomain 6 are empty off a domain; the
	// DNS host names are lower case
	const text =
		type === 2 || type === 6
			? ''
			: type === 0 || type === 4
				? name
				: type === 1 || type === 3 || type === 5 || type === 7
					? name.toLowerCase()
					: null;
	if (text === null) return c.fail(ERROR_INVALID_PARAMETER);
	const have = c.mem.readU32(pSize);
	if (c.arg(1) === 0 || have <= text.length) {
		c.mem.writeU32(pSize, text.length + 1);
		return c.fail(ERROR_MORE_DATA);
	}
	c.putStr(c.arg(1), text, have);
	c.mem.writeU32(pSize, text.length);
	c.ok();
});

def(K32, 'GetSystemPowerStatus', 1, (c) => {
	const p = c.arg(0);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.writeU8(p, 1); // AC online
	c.mem.writeU8(p + 1, 128); // no system battery
	c.mem.writeU8(p + 2, 255);
	c.mem.writeU8(p + 3, 0);
	c.mem.writeU32(p + 4, 0xffff_ffff);
	c.mem.writeU32(p + 8, 0xffff_ffff);
	c.ok();
});
def(K32, 'SetSystemPowerState', 2, (c) => c.fail(ERROR_PRIVILEGE_NOT_HELD));

// 32-bit Windows: IsWow64Process reports FALSE, so the redirection calls fail as there
def(K32, ['Wow64DisableWow64FsRedirection', 'Wow64RevertWow64FsRedirection'], 1, (c) => c.fail(ERROR_INVALID_FUNCTION));
def(K32, 'Wow64EnableWow64FsRedirection', 1, (c) => c.ret(0));

def(K32, 'GetNumaHighestNodeNumber', 1, (c) => {
	if (c.arg(0) !== 0) c.mem.writeU32(c.arg(0), 0);
	c.ok();
});
defConst(K32, ['GetActiveProcessorGroupCount', 'GetMaximumProcessorGroupCount'], 0, 1);
def(K32, ['GetActiveProcessorCount', 'GetMaximumProcessorCount'], 1, async (c) => {
	const si = c.scratch(36);
	await c.callHle('kernel32.dll', 'GetSystemInfo', [si]);
	const n = c.mem.readU32(si + 20);
	c.mem.heapFree(si);
	c.ret(c.arg(0) === 0 || c.arg(0) === 0xffff ? n : 0);
});
def(K32, 'GetPhysicallyInstalledSystemMemory', 1, async (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const ms = c.scratch(64);
	c.mem.writeU32(ms, 64);
	await c.callHle('kernel32.dll', 'GlobalMemoryStatusEx', [ms]);
	c.mem.writeU64(c.arg(0), c.mem.readU64(ms + 8) / 1024n);
	c.mem.heapFree(ms);
	c.ok();
});
def(K32, 'GetFirmwareType', 1, (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(c.arg(0), 1); // FirmwareTypeBios
	c.ok();
});
def(K32, 'CheckElevationEnabled', 1, (c) => {
	if (c.arg(0) !== 0) c.mem.writeU32(c.arg(0), 0);
	c.ret(0);
});

// x86 VerSetConditionMask(ULONGLONG mask, DWORD typeMask, BYTE condition): three
// bits per VER_* type bit, in bit order
defBoth(K32, 'VerSetConditionMask', 4, (c) => {
	let mask = c.arg64(0);
	const typeMask = c.x64 ? c.arg(1) : c.arg(2);
	const cond = BigInt((c.x64 ? c.arg(2) : c.arg(3)) & 7);
	if (cond !== 0n) {
		for (let bit = 0; bit < 8; bit++) {
			if (typeMask & (1 << bit)) mask |= cond << BigInt(bit * 3);
		}
	}
	c.ret64(mask);
});

def(K32, 'LoadModule', 2, async (c) => {
	// LOADPARMS32.lpCmdShow points at {2, nCmdShow}
	const parms = c.arg(1);
	const show = parms !== 0 && c.mem.readU32(parms + 8) !== 0 ? c.mem.readU16(c.mem.readU32(parms + 8) + 2) : 1;
	c.ret(await c.callHle('kernel32.dll', 'WinExec', [c.arg(0), show]));
});

def(K32, 'GetPackageFullName', 3, (c) => c.ret(15700)); // APPMODEL_ERROR_NO_PACKAGE
def(K32, 'GetCurrentPackageFullName', 2, (c) => c.ret(15700));
def(K32, 'GetCurrentPackageId', 2, (c) => c.ret(15700));
def(K32, 'PackageFamilyNameFromFullName', 3, (c) => c.ret(ERROR_INVALID_PARAMETER));
def(K32, 'ParseApplicationUserModelId', 5, (c) => c.ret(ERROR_INVALID_PARAMETER));

// ---------------------------------------------------------------------------
// console extras

def(K32, 'GetLargestConsoleWindowSize', 1, (c) => c.ret((60 << 16) | 160));
def(K32, 'SetConsoleScreenBufferSize', 2, (c) => c.ok());
def(K32, 'SetConsoleActiveScreenBuffer', 1, (c) => c.ok());
def(K32, 'SetConsoleWindowInfo', 3, (c) => c.ok());
def(K32, 'GenerateConsoleCtrlEvent', 2, (c) => c.ok());
def(K32, 'CreateConsoleScreenBuffer', 5, async (c) => {
	c.ret(await c.callHle('kernel32.dll', 'GetStdHandle', [0xffff_fff5]));
});
def(K32, ['WriteConsoleInputA', 'WriteConsoleInputW'], 4, (c) => {
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), c.arg(2));
	c.ok();
});
def(K32, 'SetFileApisToOEM', 0, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// registry exports that Windows 7 and later kernel32 forwards to advapi32

for (const [fn, argc] of [
	['RegDeleteValueW', 2],
	['RegDeleteValueA', 2],
	['RegSetValueExW', 6],
	['RegSetValueExA', 6],
	['RegCreateKeyExW', 9],
	['RegCreateKeyExA', 9],
	['RegEnumKeyExW', 8],
	['RegEnumKeyExA', 8],
	['RegQueryInfoKeyW', 12],
	['RegQueryInfoKeyA', 12],
	['RegGetValueW', 7],
	['RegEnumValueW', 8],
	['RegEnumValueA', 8],
] as const) {
	def(K32, fn, argc, async (c) => {
		const args: number[] = [];
		for (let i = 0; i < argc; i++) args.push(c.arg(i));
		c.ret(await c.callHle('advapi32.dll', fn, args));
	});
}
def(K32, 'RegOpenCurrentUser', 2, (c) => {
	if (c.arg(1) === 0) return c.ret(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(c.arg(1), HKEY_CURRENT_USER);
	c.ret(0);
});
def(K32, ['RegDeleteKeyExW', 'RegDeleteKeyExA'], 4, async (c) => {
	c.ret(await c.callHle('advapi32.dll', c.wide ? 'RegDeleteKeyW' : 'RegDeleteKeyA', [c.arg(0), c.arg(1)]));
});
