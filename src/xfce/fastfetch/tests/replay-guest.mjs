// Replays traced fastfetch.wasm invocations (oracle-page.mjs captures)
// against the JS port: a Guest answers from the trace's opened files,
// directories, links, statvfs replies and imported clock samples, and from
// the session's packed root image. No output normalization.
// usage (worktree root, after tests/build.mjs):
//   node src/xfce/fastfetch/tests/replay-guest.mjs SUFFIX [ID_FILTER]
// SUFFIX selects .parity/fastfetch-oracle/{Chromium,Firefox}SUFFIX.json.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const [suffix, filter] = process.argv.slice(2);
const buildDir = process.env.FF_BUILD ?? process.cwd() + '/.parity/ffbuild/xfce/fastfetch';
const oracleDir = process.env.FF_ORACLE ?? process.cwd() + '/.parity/fastfetch-oracle';
const require = createRequire(import.meta.url);
const { ffRun } = require(buildDir + '/fastfetch.js');
const index = JSON.parse(readFileSync(oracleDir + '/www/rootfs.json', 'utf8'));
const root = readFileSync(oracleDir + '/www/rootfs.data');
const bin = buf => { let s = ''; for (let i = 0; i < buf.length; i += 4096) s += String.fromCharCode(...buf.subarray(i, i + 4096)); return s; };
const u8 = s => bin(Buffer.from(s, 'utf8'));
const rootFiles = new Map(index.files.map(f => [f[0], f]));
const rootDirs = new Set();
for (const f of index.files) { const p = f[0].split('/'); for (let i = 1; i < p.length; i++) rootDirs.add(p.slice(0, i).join('/') || '/'); }
for (const d of index.dirs ?? []) rootDirs.add(Array.isArray(d) ? d[0] : d);
const rootLinks = new Map((index.links ?? []).map(l => [l[0], l[1]]));
const rootText = p => { const f = rootFiles.get(p); return f ? bin(root.subarray(f[2], f[3])) : null; };

let pass = 0, total = 0, skipped = 0;
for (const browser of ['Chromium', 'Firefox']) {
	let trace;
	try { trace = JSON.parse(readFileSync(oracleDir + '/' + browser + suffix + '.json', 'utf8')); } catch { continue; }
	for (const c of trace.results) {
		if (filter && !new RegExp(filter).test(c.id)) continue;
		total++;
		const input = c.inputs;
		let clockIndex = 0;
		const files = { ...(trace.extraFiles ?? {}) };
		for (const [k, v] of Object.entries(input.files)) files[k] = v;
		const readFile = p => files[p] !== undefined ? u8(files[p]) : rootText(p);
		// a file the run opened proves its parent directories exist (/proc/PID)
		const isDir = p => rootDirs.has(p) || input.dirs[p] !== undefined || p === '/proc' || p === '/sys' || p === '/home/user' || p === '/tmp' || Object.keys(input.files).some(k => k.startsWith(p + '/'));
		const st = (mode, size = 0) => ({ mode, size, ino: 1, dev: 1, nlink: 1, uid: 0, gid: 0, mtimeMs: 0, ctimeMs: 0, atimeMs: 0, blocks: 0, rdev: 0 });
		const stat = p => {
			p = p.replace(/\/+$/, '') || '/';
			if (input.links[p] !== undefined || rootLinks.has(p)) return st(0o120777);
			if (files[p] !== undefined || rootFiles.has(p)) return st(0o100644, (readFile(p) ?? '').length);
			if (isDir(p)) return st(0o040755);
			lastErrno = 'ENOENT';
			return null;
		};
		// errno of the last failed call: a path the run never saw does not exist
		let lastErrno = 'ENOENT';
		const env = { HOME: '/home/user', USER: 'user', LOGNAME: 'user', SHELL: '/bin/dsh', LANG: 'C.UTF-8', XDG_CURRENT_DESKTOP: 'XFCE', XDG_CONFIG_HOME: '/home/user/.config', TERM: 'xterm-256color', ...c.env };
		const guest = {
			argv0: 'fastfetch', env, pid: c.pid, ppid: c.identity?.ppid ?? 0, uid: 1000, pageSize: 65536,
			// the capture's navigator.hardwareConcurrency is the processor count
			// its /proc/cpuinfo lists
			nprocs: () => (Object.values(input.files).find((v, i) => Object.keys(input.files)[i] === '/proc/cpuinfo') ?? rootText('/proc/cpuinfo') ?? '').split('\n').filter(l => l.startsWith('processor')).length || 1,
			netlinkSocket: () => false, tcpExchange: async () => '',
			cwd: () => '/home/user', uname: async () => trace.uname,
			isatty: fd => (fd === 0 || fd === 1 || fd === 2) && !!c.tty,
			winsize: async fd => (c.tty && fd <= 2 ? { rows: 24, cols: 80, xpixel: 0, ypixel: 0 } : null),
			readFile: async p => readFile(p),
			stat: async p => stat(p), lstat: async p => stat(p),
			// the kernel resolves links in the leading components (/proc/self/exe is /proc/PID/exe)
			readlink: async p => {
				const link = q => input.links[q] ?? rootLinks.get(q);
				if (link(p) !== undefined) return link(p);
				const i = p.lastIndexOf('/'), dir = p.slice(0, i), up = link(dir);
				if (i <= 0 || up === undefined) return null;
				return link((up.startsWith('/') ? up : dir.slice(0, dir.lastIndexOf('/') + 1) + up) + p.slice(i)) ?? null;
			},
			// opendir ("/sys/class/drm/") names the directory the trace keys without its trailing slash
			// procfs and sysfs listings from the trace; a directory of the packed
			// root image lists its own entries in index order
			readDir: async p => {
				const e = input.dirs[p] ?? input.dirs[p.replace(/(.)\/+$/, '$1')];
				if (e) return e.map(name => ({ name, type: 0 }));
				const dir = p.replace(/(.)\/+$/, '$1');
				if (!rootDirs.has(dir)) return null;
				const prefix = dir === '/' ? '/' : dir + '/', seen = new Set();
				for (const f of [...index.files.map(f => f[0]), ...(index.dirs ?? []).map(d => Array.isArray(d) ? d[0] : d), ...(index.links ?? []).map(l => l[0])]) {
					if (!f.startsWith(prefix) || f === prefix) continue;
					seen.add(f.slice(prefix.length).split('/')[0]);
				}
				return [...seen].map(name => ({ name, type: 0 }));
			},
			statvfs: async p => input.stats[p] ?? null,
			access: async p => stat(p) !== null,
			writeFile: async () => false, mkdir: async () => false, unlink: async () => false, lastErrno: () => lastErrno,
			spawnCapture: async argv => {
				const cmd = argv.join(' ');
				if (cmd === 'xfce4-session --version' && trace.version) return { output: u8(trace.version.stdout ?? ''), status: (trace.version.code ?? 0) << 8 };
				if (argv[0].endsWith('xfce4-terminal') && argv[1] === '--version' && trace.terminalVersion) return { output: u8(trace.terminalVersion.stdout ?? ''), status: 0 };
				return 'ENOENT';
			},
			readStdin: async () => '', openTerminal: async () => 'open', readTerminal: async () => null, writeTerminal: async () => {},
			realtimeMs: () => { const s = input.clock?.[clockIndex++]; if (!s) throw Error('missing WASM clock sample ' + (clockIndex - 1)); return s.ms; },
			monotonicMs: () => 0,
			localOffsetMinutes: () => trace.offset, tzName: () => 'EST',
			sleep: async () => {},
			xfconf: async (channel, property) => { const v = trace.settings[channel + ':' + property]; return v === undefined ? null : { type: /^\d+$/.test(v) ? 'int' : 'string', value: /^\d+$/.test(v) ? Number(v) : u8(v) }; },
			xfconfProperties: async () => null,
		};
		let r;
		// on a terminal both streams are the one pty the capture read, in
		// write order
		const merged = [];
		try { r = await ffRun(c.args, guest, chunk => merged.push(chunk.data)); if (c.tty) r = { ...r, stdout: merged.join(''), stderr: '' }; } catch (error) {
			if (String(error.message).includes('PENDING')) { skipped++; total--; continue; }
			console.log('THROW', browser, c.id, error.stack.split('\n').slice(0, 3).join(' | '));
			continue;
		}
		const expOut = bin(Buffer.from(c.stdout)), expErr = bin(Buffer.from(c.stderr)), expCode = c.status >> 8;
		if (r.stdout === expOut && r.stderr === expErr && r.code === expCode) { pass++; continue; }
		const a = r.stdout === expOut ? r.stderr : r.stdout, e = r.stdout === expOut ? expErr : expOut;
		let at = 0; while (at < a.length && a[at] === e[at]) at++;
		console.log('FAIL', browser, c.id, r.stdout === expOut ? 'stderr' : 'stdout', 'code', r.code, expCode, 'at', at, '\n  exp', JSON.stringify(e.slice(Math.max(0, at - 30), at + 80)), '\n  got', JSON.stringify(a.slice(Math.max(0, at - 30), at + 80)));
	}
}
console.log(pass + ' / ' + total + ' exact (' + skipped + ' skipped: pending translation)');
