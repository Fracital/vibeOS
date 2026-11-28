// /usr/bin/xdg-open, /usr/bin/xdg-mime (xdg-utils 1.2.1) and /usr/bin/gio
// (the help, version and info commands of GLib 2.86.0's gio, which
// xdg-mime's info_gnome runs under XFCE). The scripts reach the session's
// programs as upstream does: xdg-open runs exo-open, the vibeOS host command
// of src/dom/nativeHost.ts, and every command through the guest's PATH.
import type {CommandContext, RegisterCommand} from '../registry';
import {guestPath} from '../input';
import {executablePath} from '../../dom/guestExec';
import {GUEST_GID, GUEST_UID} from '../../dom/guestFs';
import type {RunOptions, RunResult, XdgStat, XdgSys} from './sys';
import {main as xdgOpen} from './xdg-open';
import {main as xdgMime} from './xdg-mime';
import {gioMain} from './gio';

const decoder = new TextDecoder();
const missing = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as {code?: string}).code ?? '');

const names = async (ctx: CommandContext, file: string, id: number): Promise<string | null> => {
	try {
		for (const line of decoder.decode(await ctx.fs.readFileBytes(file, ctx.caller)).split('\n')) {
			const fields = line.split(':');
			if (fields.length > 2 && Number(fields[2]) === id) return fields[0];
		}
	} catch { /* no such file: no name */ }
	return null;
};

export function guestSys(ctx: CommandContext, argv0: string): XdgSys {
	const env = {...ctx.env};
	const path = (p: string) => guestPath(ctx, p);
	const manager = ctx.manager as unknown as {hasBinary(path: string): boolean};
	const stat = async (p: string, follow: boolean): Promise<XdgStat | null> => {
		try {
			const s = follow ? await ctx.vfs.stat(path(p), ctx.caller) : await ctx.vfs.lstat(path(p), ctx.caller);
			const seconds = (ms: number) => Math.floor(ms / 1000);
			const nsec = (ms: number) => Math.round((ms - Math.floor(ms / 1000) * 1000) * 1e6);
			const result: XdgStat = {
				kind: s.isSymlink && !follow ? 'symlink' : s.isFile ? 'file' : s.isDirectory ? 'directory' : 'other',
				mode: s.mode, uid: s.uid, gid: s.gid, size: s.size, ino: s.ino, nlink: s.nlink,
				mtime: seconds(s.mtimeMs), atime: seconds(s.atimeMs), ctime: seconds(s.ctimeMs),
				mtimeNsec: nsec(s.mtimeMs), atimeNsec: nsec(s.atimeMs), ctimeNsec: nsec(s.ctimeMs),
			};
			if (result.kind === 'symlink') result.target = await ctx.vfs.readlink(path(p), ctx.caller);
			return result;
		} catch (error) {
			if (missing(error)) return null;
			throw error;
		}
	};
	const which = (name: string) => executablePath(ctx.fs, manager, name, ctx.cwd, env).catch(() => null);
	const sink = (mode: RunOptions['stdout'] | RunOptions['stderr'], fd: 1 | 2, parts: Uint8Array[]) => async (bytes: Uint8Array) => {
		if (mode === 'capture') parts.push(bytes);
		else if (mode === 'null') return;
		else if (mode === 'stderr' || (fd === 2 && mode !== 'stdout')) await ctx.error(bytes);
		else await ctx.write(bytes);
	};
	const join = (parts: Uint8Array[]) => {
		const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
		let at = 0;
		for (const p of parts) { out.set(p, at); at += p.length; }
		return out;
	};
	const sys: XdgSys = {
		argv0, cwd: ctx.cwd, env, uid: GUEST_UID, gid: GUEST_GID,
		out: async v => { if (v.length) await ctx.write(v); },
		err: async v => { if (v.length) await ctx.error(v); },
		stat: p => stat(p, true),
		lstat: p => stat(p, false),
		async access(p, mode) {
			try {
				await ctx.vfs.access(path(p), mode === 'r' ? 4 : mode === 'w' ? 2 : 1, ctx.caller);
				return true;
			} catch {
				// a registered program (/bin/exo-open) has no file mode to test
				return mode === 'x' && manager.hasBinary(path(p));
			}
		},
		readFile: p => ctx.fs.readFileBytes(path(p), ctx.caller),
		async writeFile(p, bytes, mode) {
			await ctx.fs.writeFileBytes(path(p), bytes, ctx.caller);
			if (mode !== undefined) await ctx.vfs.chmod(path(p), mode, ctx.caller);
		},
		rename: (a, b) => ctx.fs.rename(path(a), path(b), ctx.caller),
		unlink: p => ctx.fs.rm(path(p), {}, ctx.caller),
		async mkdirp(p) { await ctx.fs.mkdir(path(p), {recursive: true}, ctx.caller); },
		chmod: (p, mode) => ctx.vfs.chmod(path(p), mode, ctx.caller),
		async readdir(p) { try { return await ctx.fs.readdir(path(p), ctx.caller); } catch { return null; } },
		async readlink(p) { try { return await ctx.vfs.readlink(path(p), ctx.caller); } catch { return null; } },
		which,
		async run(argv, options = {}): Promise<RunResult> {
			const out: Uint8Array[] = [], err: Uint8Array[] = [];
			const command = await which(argv[0]);
			if (!command) return {status: 127, stdout: new Uint8Array(), stderr: new Uint8Array()};
			const child = await ctx.manager.spawn(command, argv.slice(1), {cwd: ctx.cwd, env: options.env ?? env});
			const kill = () => child.kill();
			ctx.signal.addEventListener('abort', kill, {once: true});
			try {
				await child.stdin.close();
				const drain = async (stream: ReadableStream<Uint8Array>, write: (b: Uint8Array) => Promise<void>) => {
					const reader = stream.getReader();
					for (;;) {
						const {done, value} = await reader.read();
						if (done) return;
						await write(value);
					}
				};
				const [status] = await Promise.all([
					child.exit,
					drain(child.stdout, sink(options.stdout ?? 'inherit', 1, out)),
					drain(child.stderr, sink(options.stderr ?? 'inherit', 2, err)),
				]);
				return {status, stdout: join(out), stderr: join(err)};
			} finally {
				ctx.signal.removeEventListener('abort', kill);
			}
		},
		async systemData(p) {
			try {
				const value = await ctx.kernelCall('vibe.sysdata.read', {path: p});
				// the bytes come from the session frame's realm, where
				// instanceof Uint8Array of this realm is false
				if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
				return Array.isArray(value) ? Uint8Array.from(value as number[]) : null;
			} catch {
				return null;
			}
		},
		userName: id => names(ctx, '/etc/passwd', id),
		groupName: id => names(ctx, '/etc/group', id),
	};
	return sys;
}

export function registerCommands(register: RegisterCommand): void {
	register('xdg-open', {run: ctx => xdgOpen(guestSys(ctx, '/usr/bin/xdg-open'), ctx.argv)},
		{upstream: 'xdg-utils 1.2.1 scripts/xdg-open.in', description: 'Open a file or URL in the preferred application', signals: ['SIGINT', 'SIGTERM', 'SIGHUP']});
	register('xdg-mime', {run: ctx => xdgMime(guestSys(ctx, '/usr/bin/xdg-mime'), ctx.argv)},
		{upstream: 'xdg-utils 1.2.1 scripts/xdg-mime.in', description: 'Query and set file types and default applications', signals: ['SIGINT', 'SIGTERM', 'SIGHUP']});
	register('gio', {run: ctx => gioMain(guestSys(ctx, '/usr/bin/gio'), ctx.argv)},
		{upstream: 'GLib 2.86.0 gio/gio-tool.c, gio/gio-tool-info.c', description: 'GIO command line tool (help, version, info)', signals: ['SIGINT', 'SIGTERM', 'SIGHUP']});
}
