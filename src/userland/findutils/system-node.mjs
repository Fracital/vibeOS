// Test-only System over the host's Node fs and child_process, so the
// translated find and xargs run against the same fixture tree as devbox's
// GNU findutils 4.10.0 and the bytes can be compared. Never bundled: only
// the *.test.mjs files import it.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';

// Resolve the extensionless relative imports of the .ts sources.
registerHooks({ resolve(specifier, context, next) {
	if (/^\.\.?\/[^.]*$/.test(specifier) && context.parentURL?.includes('/findutils/')) return next(specifier + '.ts', context);
	return next(specifier, context);
} });

const { makeTimeZone } = await import('./parse-datetime.ts');

const B = s => Buffer.from(s, 'latin1');
const S = b => Buffer.from(b).toString('latin1');
const fail = e => { throw Object.assign(new Error(e.code ?? 'EIO'), { code: e.code ?? 'EIO' }); };
const ts = ns => ({ sec: Number(ns / 1000000000n), nsec: Number(ns % 1000000000n) });
const statOf = st => ({
	dev: Number(st.dev), ino: Number(st.ino), mode: Number(st.mode), nlink: Number(st.nlink),
	uid: Number(st.uid), gid: Number(st.gid), rdev: Number(st.rdev), size: Number(st.size),
	blksize: Number(st.blksize), blocks: Number(st.blocks),
	atime: ts(st.atimeNs), mtime: ts(st.mtimeNs), ctime: ts(st.ctimeNs),
	birthtime: st.birthtimeNs ? ts(st.birthtimeNs) : null,
});
const typeOf = d => d.isFile() ? 0o100000 : d.isDirectory() ? 0o040000 : d.isSymbolicLink() ? 0o120000
	: d.isFIFO() ? 0o010000 : d.isSocket() ? 0o140000 : d.isCharacterDevice() ? 0o020000 : d.isBlockDevice() ? 0o060000 : 0;

function table(path) {
	try { return fs.readFileSync(path, 'latin1').split('\n').filter(Boolean).map(l => l.split(':')); }
	catch { return []; }
}

function localtime(sec) {
	const d = new Date(sec * 1000);
	const off = -d.getTimezoneOffset() * 60;
	const start = new Date(d.getFullYear(), 0, 1);
	const jan = new Date(d.getFullYear(), 0, 1).getTimezoneOffset(), jul = new Date(d.getFullYear(), 6, 1).getTimezoneOffset();
	const isdst = jan !== jul && d.getTimezoneOffset() === Math.min(jan, jul) ? 1 : 0;
	const zone = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(d).find(p => p.type === 'timeZoneName')?.value ?? 'UTC';
	return {
		sec: d.getSeconds(), min: d.getMinutes(), hour: d.getHours(), mday: d.getDate(), mon: d.getMonth(),
		year: d.getFullYear() - 1900, wday: d.getDay(), yday: Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - start) / 86400000),
		isdst, gmtoff: off, zone: zone === 'GMT' ? 'UTC' : zone,
	};
}

// The ports read TZ from their own environment, as glibc does.
const zones = new Map();
function tzOf(tz) {
	if (!zones.has(tz)) zones.set(tz, makeTimeZone(tz));
	return zones.get(tz);
}

// opts: {cwd, stdin (Buffer|string), env, tty: {0,1,2}}
// Returns {sys, result()} where result() gives {stdout, stderr} Buffers.
export function nodeSystem(opts = {}) {
	const out = [], err = [];
	const cwd = opts.cwd ?? process.cwd();
	const env = opts.env ?? { LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' };
	let stdinBuf = Buffer.from(opts.stdin ?? '', typeof opts.stdin === 'string' ? 'latin1' : undefined), stdinPos = 0;
	// Relative paths resolve against the port's cwd, not the test runner's.
	const R = p => B(p.startsWith('/') ? p : S(Buffer.from(cwd)) + '/' + p);
	const mounts = () => table('/proc/self/mounts').map(f => f[0].split(' ')).map(f => ({ dir: f[1], type: f[2] }));
	const sys = {
		cwd: S(Buffer.from(cwd)), env: Object.fromEntries(Object.entries(env).map(([k, v]) => [S(Buffer.from(k)), S(Buffer.from(v))])),
		pid: process.pid,
		stdout: { async write(data) { out.push(B(data)); } },
		stderr: { async write(data) { err.push(B(data)); } },
		stdin: {
			async read(size) { const chunk = stdinBuf.subarray(stdinPos, stdinPos + size); stdinPos += chunk.length; return S(chunk); },
			async close() {},
		},
		async isatty(fd) { return !!opts.tty?.[fd]; },
		async lstat(p) { try { return statOf(await fsp.lstat(R(p), { bigint: true })); } catch (e) { fail(e); } },
		async stat(p) { try { return statOf(await fsp.stat(R(p), { bigint: true })); } catch (e) { fail(e); } },
		async readdir(p) {
			// opendir keeps the kernel's readdir order; fs.readdir sorts.
			let dir;
			try { dir = await fsp.opendir(R(p), { encoding: 'buffer' }); } catch (e) { fail(e); }
			const list = [];
			try { for await (const d of dir) list.push({ name: S(d.name), type: typeOf(d), ino: 0 }); }
			catch (e) { fail(e); }
			// d_ino: Node's Dirent lacks it, so lstat each entry; in a
			// directory without search permission ask Python's scandir.
			let blocked = false;
			for (const d of list) {
				try { d.ino = Number((await fsp.lstat(Buffer.concat([R(p), Buffer.from('/'), B(d.name)]), { bigint: true })).ino); }
				catch { blocked = true; }
			}
			if (blocked) {
				const r = spawnSync('python3', ['-I', '-c', 'import os,sys\nfor e in os.scandir(os.fsencode(sys.argv[1])): sys.stdout.buffer.write(e.name + b"\\0" + str(e.inode()).encode() + b"\\0")', R(p).toString('latin1')], { encoding: 'latin1' });
				const f = r.stdout.split('\0');
				const inos = new Map();
				for (let i = 0; i + 1 < f.length; i += 2) inos.set(f[i], Number(f[i + 1]));
				for (const d of list) d.ino = inos.get(d.name) ?? d.ino;
			}
			return list;
		},
		async readlink(p) { try { return S(await fsp.readlink(R(p), { encoding: 'buffer' })); } catch (e) { fail(e); } },
		async unlink(p) { try { await fsp.unlink(R(p)); } catch (e) { fail(e); } },
		async rmdir(p) { try { await fsp.rmdir(R(p)); } catch (e) { fail(e); } },
		async access(p, mode) { try { await fsp.access(R(p), mode); } catch (e) { fail(e); } },
		async openRead(p) {
			let fh;
			try { fh = await fsp.open(R(p), 'r'); } catch (e) { fail(e); }
			return {
				async read(size) { const buf = Buffer.alloc(size); try { const { bytesRead } = await fh.read(buf, 0, size, null); return S(buf.subarray(0, bytesRead)); } catch (e) { fail(e); } },
				async close() { await fh.close(); },
			};
		},
		async openWrite(p) {
			let fh;
			try { fh = await fsp.open(R(p), 'w'); } catch (e) { fail(e); }
			const st = await fh.stat();
			return {
				dev: st.dev, ino: st.ino,
				async write(data) { await fh.write(B(data)); },
				async close() { await fh.close(); },
			};
		},
		async spawn(argv, o) {
			const stdin = o.stdin === 'inherit' ? 'pipe' : 'ignore';
			let file = Buffer.from(argv[0], 'latin1').toString(), args = argv.slice(1).map(a => Buffer.from(a, 'latin1').toString());
			if (o.stdin === 'closed') {
				// Node cannot leave fd 0 closed; a shell can. Resolve the
				// program first so a missing one still fails as an exec error.
				const dirs = argv[0].includes('/') ? [''] : (o.env.PATH ?? '/usr/bin:/bin').split(':');
				const found = dirs.map(d => (d ? d + '/' : '') + argv[0]).find(c => { try { fs.accessSync(c.startsWith('/') ? c : Buffer.from(o.cwd, 'latin1').toString() + '/' + c, fs.constants.X_OK); return fs.statSync(c.startsWith('/') ? c : Buffer.from(o.cwd, 'latin1').toString() + '/' + c).isFile(); } catch { return false; } });
				if (!found) return { pid: 0, wait: Promise.resolve({ errno: 'ENOENT' }) };
				args = ['-c', 'exec "$@" <&-', 'sh', file, ...args];
				file = '/bin/sh';
			}
			const child = nodeSpawn(file, args, {
				cwd: Buffer.from(o.cwd, 'latin1').toString(),
				env: Object.fromEntries(Object.entries(o.env).map(([k, v]) => [Buffer.from(k, 'latin1').toString(), Buffer.from(v, 'latin1').toString()])),
				stdio: [stdin, 'pipe', 'pipe'],
			});
			if (stdin === 'pipe') {
				// The child shares our stdin: hand it what we have not read.
				child.stdin.on('error', () => {});
				child.stdin.end(stdinBuf.subarray(stdinPos));
			}
			const wait = new Promise(resolve => {
				let spawnError = null;
				child.on('error', e => { spawnError = e; });
				child.stdout.on('data', d => out.push(d));
				child.stderr.on('data', d => err.push(d));
				child.on('close', (code, signal) => {
					if (spawnError) resolve({ errno: spawnError.code ?? 'EIO' });
					else if (signal) resolve({ signal: { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGUSR1: 10, SIGSEGV: 11, SIGUSR2: 12, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15 }[signal] ?? 15 });
					else resolve({ status: code });
				});
			});
			return { pid: child.pid ?? 0, wait };
		},
		now() { const us = Math.floor((performance.timeOrigin + performance.now()) * 1000); return { sec: Math.floor(us / 1e6), nsec: (us % 1e6) * 1000 }; },
		localtime: sec => tzOf(env.TZ).localtime(sec),
		async getpwuid(uid) { return table('/etc/passwd').find(f => Number(f[2]) === uid)?.[0] ?? null; },
		async getgrgid(gid) { return table('/etc/group').find(f => Number(f[2]) === gid)?.[0] ?? null; },
		async getpwnam(name) { const f = table('/etc/passwd').find(f => f[0] === name); return f ? { uid: Number(f[2]), gid: Number(f[3]) } : null; },
		async getgrnam(name) { const f = table('/etc/group').find(f => f[0] === name); return f ? { gid: Number(f[2]) } : null; },
		async fstype(p, st) {
			let type = 'unknown';
			for (const m of mounts()) {
				try { if (Number(fs.statSync(m.dir).dev) === st.dev) type = m.type; } catch {}
			}
			return type;
		},
		async mountedTypes() { return mounts().map(m => m.type); },
		umask() { return process.umask(); },
		argMax: 2097152,
		onSignal() { return () => {}; },
		aborted() { return false; },
	};
	return { sys, result: () => ({ stdout: Buffer.concat(out), stderr: Buffer.concat(err) }) };
}

// Runs a translated main(argv, sys) the way a process would.
export async function runPort(main, argv, opts = {}) {
	const { sys, result } = nodeSystem(opts);
	const status = await main(argv.map(a => S(Buffer.from(a))), sys);
	return { ...result(), status };
}
