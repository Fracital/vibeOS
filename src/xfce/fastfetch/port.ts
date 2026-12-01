// vibeOS native CLI descriptor for the fastfetch 2.71.0 port (fastfetch.ts and
// the upstream-shaped files beneath it). The session kernel owns the process:
// its PID, parent, descriptors and wait status (NativeCliInvocation, wire v1).
// This file answers the libc calls of a fastfetch.wasm process of the session
// (Guest) from that process's scope: the session file view of its PID,
// PlatformServices.system for uname () and statvfs (), the launcher's
// capture for posix_spawnp, the session's xfconfd for libxfconf.
import type { NativePortDescriptor, PlatformServices, NativeCliInvocation, NativeCliResult } from '../../vgtk/platform';
import type { Guest, GuestStat, GuestStatvfs } from './guest';
import { ffRun } from './fastfetch';
import { binaryToBytes, bytesToBinary } from './common/libc';

const SIGINT = 2, SIGQUIT = 3, SIGPIPE = 13, SIGTERM = 15;
// file names reach the services as UTF-8 text; the port holds them as bytes
const nameOut = (s: string): string => new TextDecoder().decode(binaryToBytes(s));
const nameIn = (s: string): string => bytesToBinary(new TextEncoder().encode(s));

function errnoOf(error: unknown): string {
	const e = error as { code?: string; errno?: number } | null;
	if (e && typeof e.code === 'string' && /^E[A-Z]+$/.test(e.code)) return e.code;
	// the vibeOS kernel's home and /tmp (Dusk) throw a plain Error whose
	// message starts with the errno name
	const named = /^(E[A-Z]+)\b/.exec(String((error as { message?: unknown } | null)?.message ?? ''));
	if (named) return named[1];
	const byNumber: Record<number, string> = { 44: 'ENOENT', 54: 'ENOTDIR', 2: 'EACCES', 63: 'EPERM', 31: 'EISDIR', 20: 'EEXIST' };
	return (e && typeof e.errno === 'number' && byNumber[e.errno]) || 'EIO';
}
function absolute(cwd: string, path: string): string {
	const parts = (path.startsWith('/') ? path : cwd + '/' + path).split('/');
	const out: string[] = [];
	for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
	return '/' + out.join('/');
}
// FS.statfsNode's placeholders for a node on no kernel mount (Emscripten
// src/lib/libfs.js); files and ffree are FS.nextInode of the wasm process,
// which no other process can know: the port reports 0 there.
const EMSCRIPTEN_STATFS: GuestStatvfs = { bsize: 4096, frsize: 4096, blocks: 1000000, bfree: 500000, bavail: 500000, files: 0, ffree: 0, fsid: 42, flags: 2, namelen: 255 };

export async function guestForInvocation(io: NativeCliInvocation, services: PlatformServices): Promise<Guest> {
	const system = services.system;
	if (!system) throw Error('fastfetch: the session kernel system service is not installed for this process');
	const fs = services.fs;
	const cwd = io.cwd;
	let lastErrno = 'EIO';
	const path = (p: string) => absolute(cwd, nameOut(p));
	const toStat = (info: Awaited<ReturnType<typeof fs.stat>>): GuestStat => ({
		mode: info.mode ?? (info.directory ? 0o040755 : 0o100644), size: info.size, ino: info.inode ?? 0, dev: 0, nlink: info.nlink ?? 1,
		uid: info.uid ?? 0, gid: info.gid ?? 0, mtimeMs: info.mtime ?? 0, ctimeMs: info.ctime ?? 0, atimeMs: info.atime ?? 0, blocks: Math.ceil(info.size / 512), rdev: 0,
	});
	const attempt = async <T>(work: () => Promise<T>): Promise<T | null> => {
		try { return await work(); } catch (error) { lastErrno = errnoOf(error); return null; }
	};
	// getuid (): vibeos-user.c answers 1000; the kernel states it in /proc/PID/status
	const status = await attempt(async () => new TextDecoder().decode(await fs.readFile('/proc/' + io.pid + '/status')));
	const uidMatch = /^Uid:\s+(\d+)/m.exec(status ?? '');
	const uid = uidMatch ? Number(uidMatch[1]) : 1000;
	return {
		argv0: io.argv[0] ?? 'fastfetch',
		env: Object.fromEntries(Object.entries(io.env).map(([k, v]) => [nameIn(k), nameIn(v)])),
		pid: io.pid,
		// a descriptor without the wire's ppid is an orphan to getppid (): 0, as
		// the oracle captures record for processes the page spawned directly
		ppid: io.ppid ?? 0,
		// fastfetch.wasm runs in a Worker of the same browser and asks
		// navigator.hardwareConcurrency (emscripten_num_logical_cores)
		nprocs: () => globalThis.navigator?.hardwareConcurrency ?? 1,
		// the session kernel's socket () has no AF_NETLINK family: the wasm
		// program reports getifaddrs () and if_nameindex () failing
		netlinkSocket: () => false,
		// Emscripten's TCP sockets in the session reach no network: connect ()
		// and send () succeed and recv () returns 0, which fastfetch.wasm
		// reports as "Empty server response received" (PublicIp, Weather)
		tcpExchange: async () => '',
		uid,
		pageSize: system.pageSize,
		cwd: () => nameIn(cwd),
		uname: async () => {
			const u = await attempt(() => system.uname());
			return u && { sysname: nameIn(u.sysname), nodename: nameIn(u.nodename), release: nameIn(u.release), version: nameIn(u.version), machine: nameIn(u.machine) };
		},
		isatty: fd => io.isatty(fd),
		winsize: async fd => {
			const size = io.terminalSize(fd);
			return size ? { rows: size.rows, cols: size.columns, xpixel: 0, ypixel: 0 } : null;
		},
		readFile: async p => { const b = await attempt(() => fs.readFile(path(p))); return b === null ? null : bytesToBinary(b); },
		stat: async p => { const s = await attempt(() => fs.stat(path(p))); return s && toStat(s); },
		lstat: async p => { const s = await attempt(() => (fs.lstat ? fs.lstat(path(p)) : fs.stat(path(p)))); return s && toStat(s); },
		readlink: async p => { if (!fs.readlink) return null; const t = await attempt(() => fs.readlink!(path(p))); return t === null ? null : nameIn(t); },
		readDir: async p => {
			const dir = path(p);
			const names = await attempt(() => fs.readDir(dir));
			if (!names) return null;
			const entries = names.filter(n => n !== '.' && n !== '..');
			// A wasm program's root image is Emscripten MEMFS built by
			// proc-worker.js: every directory of the image is made first, then
			// its files and links, and readdir keeps that insertion order. The
			// kernel mounts (home, /tmp, /proc, /sys, /dev) list in their own order.
			const mounted = ['/home', '/tmp', '/proc', '/sys', '/dev'].some(m => dir === m || dir.startsWith(m + '/'));
			if (mounted) return entries.map(n => ({ name: nameIn(n), type: 0 }));
			const isDir = await Promise.all(entries.map(async n => {
				const st = await (fs.lstat ? fs.lstat(dir.replace(/\/$/, '') + '/' + n) : fs.stat(dir.replace(/\/$/, '') + '/' + n)).catch(() => null);
				return !!st && (st.mode !== undefined ? (st.mode & 0o170000) === 0o040000 : !!st.directory);
			}));
			return [...entries.filter((_, i) => isDir[i]), ...entries.filter((_, i) => !isDir[i])].map(n => ({ name: nameIn(n), type: 0 }));
		},
		statvfs: async p => { const s = await attempt(() => system.statvfs(path(p))); return s ?? { ...EMSCRIPTEN_STATFS }; },
		access: async p => (await attempt(() => (fs.lstat ? fs.stat(path(p)) : fs.stat(path(p))))) !== null,
		writeFile: async (p, data) => (await attempt(async () => { await fs.writeFile(path(p), binaryToBytes(data)); return true; })) === true,
		mkdir: async p => (await attempt(async () => { await fs.mkdir(path(p)); return true; })) === true,
		unlink: async p => (await attempt(async () => { await fs.unlink(path(p)); return true; })) === true,
		lastErrno: () => lastErrno,
		spawnCapture: async (argv, options) => {
			const abort = new AbortController();
			const timer = options.timeoutMs >= 0 ? setTimeout(() => abort.abort(), options.timeoutMs) : undefined;
			try {
				const env = Object.fromEntries(Object.entries(options.env).map(([k, v]) => [nameOut(k), nameOut(v)]));
				const r = await services.launcher.spawnCapture(argv.map(nameOut), { cwd, env, signal: abort.signal });
				const out = options.capture === 'stdout' ? r.stdout : options.capture === 'stderr' ? r.stderr : new Uint8Array([...r.stdout, ...r.stderr]);
				return { output: bytesToBinary(out), status: r.status };
			} catch (error) {
				if (abort.signal.aborted) return 'timeout';
				return errnoOf(error) === 'ENOENT' ? 'ENOENT' : 'spawn';
			} finally { if (timer) clearTimeout(timer); }
		},
		readStdin: async () => {
			let s = '';
			for await (const chunk of io.stdin) s += bytesToBinary(chunk);
			return s;
		},
		// open ("/dev/tty") fails for a session process (no /dev/tty node in its
		// device mount); the oracle runs show no terminal query bytes
		openTerminal: async () => 'open',
		readTerminal: async () => null,
		writeTerminal: async () => {},
		realtimeMs: () => Date.now(),
		monotonicMs: () => performance.now(),
		localOffsetMinutes: ms => -new Date(ms).getTimezoneOffset(),
		tzName: ms => new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(new Date(ms)).find(p => p.type === 'timeZoneName')?.value ?? 'UTC',
		sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
		xfconf: async (channel, property) => {
			const ch = services.xfconf.channel(channel) as { getPropertyVariant?(p: string): Promise<{ signature: string; value: unknown } | undefined>; getProperty(p: string): Promise<unknown> };
			const v = ch.getPropertyVariant ? await attempt(() => ch.getPropertyVariant!(property)) : null;
			if (!v) return null;
			if (v.signature === 's') return { type: 'string', value: nameIn(String(v.value)) };
			if (v.signature === 'b') return { type: 'bool', value: Boolean(v.value) };
			if (v.signature === 'u') return { type: 'uint', value: Number(v.value) };
			if (v.signature === 'i') return { type: 'int', value: Number(v.value) };
			return null;
		},
		xfconfProperties: async (channel, prefix) => {
			const ch = services.xfconf.channel(channel) as { getPropertiesVariants?(base: string): Promise<Record<string, { signature: string; value: unknown }>> };
			const all = ch.getPropertiesVariants ? await attempt(() => ch.getPropertiesVariants!(prefix)) : null;
			if (!all) return null;
			const map = (v: { signature: string; value: unknown }) => v.signature === 's' ? { type: 'string' as const, value: nameIn(String(v.value)) } : v.signature === 'b' ? { type: 'bool' as const, value: Boolean(v.value) } : { type: v.signature === 'u' ? 'uint' as const : 'int' as const, value: Number(v.value) };
			return Object.entries(all).map(([k, v]) => [nameIn(k), map(v)]);
		},
	};
}

export async function runFastfetchCli(io: NativeCliInvocation, services: PlatformServices): Promise<NativeCliResult> {
	io.signal.throwIfAborted();
	const guest = await guestForInvocation(io, services);
	// write (2) in the order the process issued its writes; a failed write is
	// SIGPIPE (default disposition) for the process
	let writes: Promise<void> = Promise.resolve();
	let broken = false;
	const emit = (fd: 1 | 2, data: string) => {
		writes = writes.then(async () => {
			if (broken) return;
			try { await (fd === 1 ? io.stdout : io.stderr)(binaryToBytes(data)); } catch { broken = true; }
		});
	};
	let signalled: ((signal: number) => void) | undefined;
	const interrupt = new Promise<number>(resolve => { signalled = resolve; });
	const off = io.onSignal(n => { if (n === SIGINT || n === SIGTERM || n === SIGQUIT) signalled!(n); });
	try {
		const r = await ffRun(io.argv.slice(1), guest, chunk => emit(chunk.fd, chunk.data), interrupt);
		await writes;
		if (r.code < 0) return { signal: -r.code };
		if (broken) return { signal: SIGPIPE };
		return { code: r.code };
	} finally { off(); }
}

export const port: NativePortDescriptor = {
	id: 'fastfetch', replaces: ['fastfetch'], busNames: [], startup: 'on-demand',
	cli: { names: ['fastfetch'], run: runFastfetchCli },
	start() { throw Error('fastfetch requires a kernel CLI invocation'); },
};
export default port;
