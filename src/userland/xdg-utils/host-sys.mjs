// An XdgSys over the host (devbox) for the differential tests: the port
// reads the same files and runs the same commands as the upstream script
// run by /bin/sh, so their stdout, stderr and status can be compared.
import {spawn} from 'node:child_process';
import {constants, promises as fs, readFileSync} from 'node:fs';

const toStat = s => ({
	kind: s.isFile() ? 'file' : s.isDirectory() ? 'directory' : s.isSymbolicLink() ? 'symlink' : 'other',
	mode: Number(s.mode), uid: Number(s.uid), gid: Number(s.gid), size: Number(s.size), ino: Number(s.ino), nlink: Number(s.nlink),
	mtime: Number(s.mtimeNs / 1000000000n), atime: Number(s.atimeNs / 1000000000n), ctime: Number(s.ctimeNs / 1000000000n),
	mtimeNsec: Number(s.mtimeNs % 1000000000n), atimeNsec: Number(s.atimeNs % 1000000000n), ctimeNsec: Number(s.ctimeNs % 1000000000n),
});
const missing = e => e.code === 'ENOENT' || e.code === 'ENOTDIR';
const names = (file, id) => {
	try {
		for (const line of readFileSync(file, 'utf8').split('\n')) {
			const f = line.split(':');
			if (f.length > 2 && Number(f[2]) === id) return f[0];
		}
	} catch {}
	return null;
};

// argv0, cwd and env as the script would see them; systemRoot is where
// systemData reads (the host's own /usr/share/mime by default)
export function hostSys({argv0, cwd, env, systemRoot = ''}) {
	const stdout = [], stderr = [];
	const bytes = v => typeof v === 'string' ? Buffer.from(v) : Buffer.from(v);
	// relative paths name files under the script's cwd, as in the guest
	const at = p => p.startsWith('/') ? p : sys.cwd.replace(/\/$/, '') + '/' + p;
	const sys = {
		argv0, cwd, env: {...env},
		uid: process.getuid(), gid: process.getgid(),
		stdout, stderr,
		async out(v) { stdout.push(bytes(v)); },
		async err(v) { stderr.push(bytes(v)); },
		async stat(p) { try { return toStat(await fs.stat(at(p), {bigint: true})); } catch (e) { if (missing(e)) return null; throw e; } },
		async lstat(p) {
			try {
				const s = toStat(await fs.lstat(at(p), {bigint: true}));
				if (s.kind === 'symlink') s.target = await fs.readlink(at(p));
				return s;
			} catch (e) { if (missing(e)) return null; throw e; }
		},
		async access(p, m) {
			try { await fs.access(at(p), m === 'r' ? constants.R_OK : m === 'w' ? constants.W_OK : constants.X_OK); return true; }
			catch { return false; }
		},
		readFile: p => fs.readFile(at(p)).then(b => new Uint8Array(b)),
		async writeFile(p, b, mode) { await fs.writeFile(at(p), b, mode === undefined ? undefined : {mode}); },
		rename: (a, b) => fs.rename(at(a), at(b)),
		unlink: p => fs.unlink(at(p)),
		async mkdirp(p) { await fs.mkdir(at(p), {recursive: true}); },
		chmod: (p, m) => fs.chmod(at(p), m),
		async readdir(p) { try { return await fs.readdir(at(p)); } catch { return null; } },
		async readlink(p) { try { return await fs.readlink(at(p)); } catch { return null; } },
		async which(name) {
			if (name.includes('/')) {
				try { const s = await fs.stat(at(name)); if (s.isFile() && (s.mode & 0o111)) return name; } catch {}
				return null;
			}
			for (const dir of (sys.env.PATH ?? '/usr/bin:/bin').split(':')) {
				const p = (dir || '.') + '/' + name;
				try { const s = await fs.stat(at(p)); if (s.isFile()) { await fs.access(at(p), constants.X_OK); return p; } } catch {}
			}
			return null;
		},
		run(argv, options = {}) {
			return new Promise(resolve => {
				const env = options.env ?? sys.env;
				const child = spawn(argv[0], argv.slice(1), {cwd: sys.cwd, env, stdio: ['ignore', 'pipe', 'pipe']});
				const out = [], err = [];
				const route = (mode, chunk, own, other) => {
					if (mode === 'capture') own.push(chunk);
					else if (mode === 'inherit') (own === out ? stdout : stderr).push(chunk);
					else if (mode === 'stderr') stderr.push(chunk);
					else if (mode === 'stdout') stdout.push(chunk);
				};
				child.stdout.on('data', c => route(options.stdout ?? 'inherit', c, out, err));
				child.stderr.on('data', c => route(options.stderr ?? 'inherit', c, err, out));
				child.on('error', () => resolve({status: 127, stdout: new Uint8Array(), stderr: new Uint8Array()}));
				child.on('close', (code, signal) => resolve({
					status: code ?? 128 + ({SIGTERM: 15, SIGKILL: 9, SIGINT: 2}[signal] ?? 1),
					stdout: new Uint8Array(Buffer.concat(out)), stderr: new Uint8Array(Buffer.concat(err)),
				}));
			});
		},
		async systemData(p) { try { return new Uint8Array(await fs.readFile(systemRoot + p)); } catch { return null; } },
		async userName(id) { return names('/etc/passwd', id); },
		async groupName(id) { return names('/etc/group', id); },
	};
	return sys;
}
