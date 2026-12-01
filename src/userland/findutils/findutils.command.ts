// GNU findutils 4.10.0 find and xargs as guest userland commands: the
// System the translated programs run against, over the guest's VFS, process
// manager and the command context's byte streams.
import type { CommandContext, RegisterCommand } from '../registry';
import { type Bytes, type Child, type Input, type OutputFile, type SpawnOptions, type SpawnResult, type Stat, type System, type Tm, SysError, errnoOf, S_IFDIR } from './system';
import { bstr, bytesOf, decodeUtf8, encodeUtf8 } from './lib';
import { makeTimeZone } from './parse-datetime';
import { main as findMain } from './ftsfind';
import { main as xargsMain } from './xargs';

const O_WRONLY = 1, O_CREAT = 64, O_TRUNC = 512;
// Output is coalesced for at most this long before it reaches the terminal
// or pipe, so a long walk shows its first lines at once without paying an
// IPC round trip per line.
const FLUSH_MS = 15, FLUSH_BYTES = 16384;

const ts = (ms: number) => {
	const sec = Math.floor(ms / 1000);
	return { sec, nsec: Math.round((ms - sec * 1000) * 1e6) };
};

function guestSystem(ctx: CommandContext): System & { flush(): Promise<void> } {
	const env: Record<Bytes, Bytes> = {};
	for (const [k, v] of Object.entries(ctx.env)) env[encodeUtf8(k)] = encodeUtf8(v);
	const cwd = encodeUtf8(ctx.cwd);
	const abs = (p: Bytes): string => {
		const path = decodeUtf8(p);
		if (!path) throw new SysError('ENOENT');
		return path.startsWith('/') ? path : ctx.cwd.replace(/\/$/, '') + '/' + path;
	};
	const caller = ctx.caller;
	let broken = false;
	let pending = '';
	let timer: ReturnType<typeof setTimeout> | null = null;
	let flushing: Promise<void> = Promise.resolve();
	const doFlush = (): Promise<void> => {
		if (timer) { clearTimeout(timer); timer = null; }
		const data = pending;
		pending = '';
		if (!data) return flushing;
		flushing = flushing.then(async () => {
			if (broken) return;
			try { await ctx.write(bytesOf(data)); } catch { broken = true; }
		});
		return flushing;
	};
	const statOf = (s: Awaited<ReturnType<typeof ctx.vfs.stat>>): Stat => ({
		dev: s.dev, ino: s.ino, mode: s.mode, nlink: s.nlink, uid: s.uid, gid: s.gid, rdev: s.rdev, size: s.size,
		blksize: s.blksize, blocks: s.blocks, atime: ts(s.atimeMs), mtime: ts(s.mtimeMs), ctime: ts(s.ctimeMs),
		birthtime: s.birthtimeMs ? ts(s.birthtimeMs) : null,
	});
	const table = async (path: string): Promise<string[][]> => {
		try { return decodeUtf8(bstr(await ctx.fs.readFileBytes(path, caller))).split('\n').filter(Boolean).map(l => l.split(':')); }
		catch { return []; }
	};
	const tz = makeTimeZone(ctx.env.TZ);
	const reader = (read: (n: number) => Promise<Uint8Array>, close: () => Promise<void>): Input => ({
		async read(size: number) { return bstr(await read(size)); },
		close,
	});
	// PATH search as execvp does it: registered launchers, then executable
	// files. Node scripts run through the node binary.
	const resolve = async (name: string, dir: string, path: string): Promise<{ command: string; args: string[]; shell?: boolean } | string> => {
		const candidates = name.includes('/') ? [name.startsWith('/') ? name : dir.replace(/\/$/, '') + '/' + name]
			: path.split(':').map(d => (d.startsWith('/') ? d : dir.replace(/\/$/, '') + '/' + (d || '.')).replace(/\/$/, '') + '/' + name);
		let denied = false;
		for (const c of candidates) {
			if (ctx.manager.hasBinary(c)) {
				// A dsh built-in runs through the shell: spawned directly, the
				// cat and ls built-ins resolve relative names against / instead
				// of the cwd (env cat has the same fault).
				const wrapper = (ctx.manager as unknown as { isShellWrapper?(path: string): boolean }).isShellWrapper?.(c);
				return wrapper ? { command: '/bin/sh', args: [], shell: true } : { command: c, args: [] };
			}
			try {
				const st = await ctx.vfs.stat(c, caller);
				if ((st.mode & 0o170000) === S_IFDIR || !(st.mode & 0o111)) { denied = true; continue; }
				const text = decodeUtf8(bstr((await ctx.fs.readFileBytes(c, caller)).subarray(0, 256)));
				const head = text.split('\n', 1)[0];
				if (/^#![ \t]*(\/usr\/bin\/env[ \t]+node|\/bin\/node)[ \t]*$/.test(head)) return { command: '/bin/node', args: [c] };
				// A dsh built-in's stub, made executable by hand.
				if (text.startsWith('#!/bin/bash\n# Built-in command: ')) return { command: '/bin/sh', args: [], shell: true };
				return { command: c, args: [] };
			} catch (e) {
				const code = errnoOf(e);
				if (code === 'EACCES') denied = true;
			}
		}
		return denied ? 'EACCES' : 'ENOENT';
	};
	const sys: System & { flush(): Promise<void> } = {
		cwd, env, pid: ctx.pid,
		stdout: {
			async write(data: Bytes) {
				if (broken) throw new SysError('EPIPE');
				pending += data;
				if (pending.length >= FLUSH_BYTES) await doFlush();
				else if (!timer) timer = setTimeout(() => { void doFlush(); }, FLUSH_MS);
			},
		},
		stderr: {
			async write(data: Bytes) {
				// Keep the order the two streams were written in.
				await doFlush();
				await ctx.error(bytesOf(data));
			},
		},
		stdin: reader(n => ctx.read(n), async () => {}),
		async isatty(fd: number) {
			try { return await ctx.kernelCall('tty.isatty', { fd }) === true; } catch { return false; }
		},
		async lstat(p) { return statOf(await ctx.vfs.lstat(abs(p), caller)); },
		async stat(p) { return statOf(await ctx.vfs.stat(abs(p), caller)); },
		async readdir(p) {
			// The guest has no d_type or d_ino: every entry gets a stat.
			return (await ctx.fs.readdir(abs(p), caller)).map(name => ({ name: encodeUtf8(name), type: 0, ino: 0 }));
		},
		async readlink(p) { return encodeUtf8(await ctx.vfs.readlink(abs(p), caller)); },
		async unlink(p) {
			const path = abs(p);
			if ((await ctx.vfs.lstat(path, caller)).isDirectory) throw new SysError('EISDIR');
			await ctx.fs.rm(path, { recursive: false }, caller);
		},
		async rmdir(p) {
			const path = abs(p);
			const st = await ctx.vfs.lstat(path, caller);
			if (!st.isDirectory) throw new SysError('ENOTDIR');
			if (/(^|\/)\.\/?$/.test(decodeUtf8(p))) throw new SysError('EINVAL');
			if ((await ctx.fs.readdir(path, caller)).length) throw new SysError('ENOTEMPTY');
			await ctx.fs.rm(path, { recursive: false }, caller);
		},
		async access(p, mode) { await ctx.vfs.access(abs(p), mode, caller); },
		async openRead(p) {
			const path = abs(p);
			const { handle } = await ctx.fs.openHandle(path, 0, caller);
			let position = 0;
			return reader(async n => {
				const { bytes, bytesRead } = await ctx.fs.readHandle(handle, n, position, caller);
				position += bytesRead;
				return bytes.subarray(0, bytesRead);
			}, () => ctx.fs.closeHandle(handle, caller));
		},
		async openWrite(p): Promise<OutputFile> {
			const path = abs(p);
			const { handle } = await ctx.fs.openHandle(path, O_WRONLY | O_CREAT | O_TRUNC, caller);
			const st = await ctx.vfs.stat(path, caller);
			let position = 0;
			return {
				dev: st.dev, ino: st.ino,
				async write(data: Bytes) {
					const { bytesWritten } = await ctx.fs.writeHandle(handle, bytesOf(data), position, caller);
					position += bytesWritten;
				},
				close: () => ctx.fs.closeHandle(handle, caller),
			};
		},
		async spawn(argv: Bytes[], o: SpawnOptions): Promise<Child> {
			await doFlush();
			await flushing;
			const childEnv: Record<string, string> = {};
			for (const [k, v] of Object.entries(o.env)) childEnv[decodeUtf8(k)] = decodeUtf8(v);
			const dir = decodeUtf8(o.cwd);
			const found = await resolve(decodeUtf8(argv[0]), dir, childEnv.PATH ?? '/usr/bin:/bin');
			if (typeof found === 'string') return { pid: 0, wait: Promise.resolve({ errno: found }) };
			const args = argv.map(decodeUtf8);
			const quoted = (a: string) => "'" + a.replace(/'/g, "'\\''") + "'";
			const childArgs = found.shell ? ['-c', args.map(quoted).join(' ')] : [...found.args, ...args.slice(1)];
			const child = await ctx.manager.spawn(found.command, childArgs, { cwd: dir, env: childEnv });
			// The guest cannot share a descriptor with the child: it reads EOF.
			void child.stdin.close().catch(() => undefined);
			const abort = () => child.kill();
			ctx.signal.addEventListener('abort', abort, { once: true });
			const wait = (async (): Promise<SpawnResult> => {
				const pump = async (stream: ReadableStream<Uint8Array>, write: (b: Uint8Array) => Promise<void>) => {
					const r = stream.getReader();
					for (;;) {
						const { value, done } = await r.read();
						if (done) return;
						try { await write(value); } catch { /* reader gone */ }
					}
				};
				const [status] = await Promise.all([
					child.exit,
					pump(child.stdout, b => ctx.write(b)),
					pump(child.stderr, b => ctx.error(b)),
				]);
				ctx.signal.removeEventListener('abort', abort);
				// Dusk reports a signal death as 128 + the signal number.
				return status > 128 && status < 160 ? { signal: status - 128 } : { status: status & 0xff };
			})();
			return { pid: child.pid, wait };
		},
		now() {
			const ms = Date.now();
			return { sec: Math.floor(ms / 1000), nsec: (ms % 1000) * 1e6 };
		},
		localtime(sec: number): Tm { return tz.localtime(sec); },
		async getpwuid(uid) { const f = (await table('/etc/passwd')).find(f => Number(f[2]) === uid); return f ? encodeUtf8(f[0]) : null; },
		async getgrgid(gid) { const f = (await table('/etc/group')).find(f => Number(f[2]) === gid); return f ? encodeUtf8(f[0]) : null; },
		async getpwnam(name) { const f = (await table('/etc/passwd')).find(f => f[0] === decodeUtf8(name)); return f ? { uid: Number(f[2]), gid: Number(f[3]) } : null; },
		async getgrnam(name) { const f = (await table('/etc/group')).find(f => f[0] === decodeUtf8(name)); return f ? { gid: Number(f[2]) } : null; },
		async fstype(p) { return encodeUtf8((await ctx.vfs.statfs(abs(p), caller)).type); },
		async mountedTypes() {
			const mounts = await table('/proc/self/mounts');
			if (mounts.length) return mounts.map(m => encodeUtf8(m.join(':').split(' ')[2] ?? ''));
			return [encodeUtf8((await ctx.vfs.statfs('/', caller)).type)];
		},
		umask() { return ctx.vfs.umask(ctx.pid); },
		argMax: 2097152,
		onSignal(callback) { return ctx.onSignal(callback); },
		aborted() { return broken || ctx.signal.aborted; },
		async flush() {
			await doFlush();
			await flushing;
		},
	};
	return sys;
}

async function run(ctx: CommandContext, main: (argv: Bytes[], sys: System) => Promise<number>): Promise<number> {
	const sys = guestSystem(ctx);
	let status: number;
	try {
		status = await main(ctx.argv.map(encodeUtf8), sys);
	} finally {
		await sys.flush();
	}
	// A reader that went away ends the writer as SIGPIPE would.
	return sys.aborted() && !ctx.signal.aborted ? 141 : status;
}

export function registerCommands(register: RegisterCommand): void {
	register('find', { run: ctx => run(ctx, findMain) },
		{ upstream: 'GNU findutils 4.10.0 find/ftsfind.c', description: 'Search for files in a directory hierarchy' });
	register('xargs', { run: ctx => run(ctx, xargsMain) },
		{ upstream: 'GNU findutils 4.10.0 xargs/xargs.c', description: 'Build and execute command lines from standard input', signals: ['SIGUSR1', 'SIGUSR2'] });
}
