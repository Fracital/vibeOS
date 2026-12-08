import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_LS_COLORS, DSH_CLI_PRELUDE, evaluateDshCli } from './dshCli.ts';

const ESC = '\x1b';
const RESET = '\x1b[0m';
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

function makeMockFs(entries) {
	// entries: Map<path, { isDirectory?, isFile?, isSymbolicLink?, mode?, rawMode?, size?, mtime?, uid?, gid?, nlink?, ino?, target? }>
	const map = new Map(entries);
	const normalize = (p) => {
		const parts = [];
		for (const part of p.split('/')) {
			if (!part || part === '.') continue;
			if (part === '..') parts.pop();
			else parts.push(part);
		}
		return '/' + parts.join('/');
	};
	const resolvePath = (cwd, p) => normalize(p.startsWith('/') ? p : cwd + '/' + p);
	const getRaw = (p) => {
		const np = normalize(p);
		const e = map.get(np);
		if (!e) throw Object.assign(new Error('ENOENT: ' + np), { code: 'ENOENT' });
		return e;
	};
	const toStat = (e) => ({
		isFile: Boolean(e.isFile ?? (!e.isDirectory && !e.isSymbolicLink && !e.rawMode)),
		isDirectory: Boolean(e.isDirectory),
		isSymbolicLink: Boolean(e.isSymbolicLink),
		mode: (e.mode ?? (e.isDirectory ? 0o755 : 0o644)) & 0o7777,
		rawMode: e.rawMode ?? ((e.isSymbolicLink ? 0o120000 : e.isDirectory ? 0o040000 : 0o100000) | ((e.mode ?? (e.isDirectory ? 0o755 : 0o644)) & 0o7777)),
		size: e.size ?? 0,
		mtime: e.mtime ?? new Date(),
		uid: e.uid ?? 1000,
		gid: e.gid ?? 1000,
		nlink: e.nlink ?? (e.isDirectory ? 2 : 1),
		ino: e.ino ?? 100,
	});
	return {
		resolvePath,
		async lstat(p) {
			return toStat(getRaw(p));
		},
		async stat(p) {
			let cur = normalize(p);
			for (let depth = 0; depth < 10; depth++) {
				const e = getRaw(cur);
				if (!e.isSymbolicLink) return toStat(e);
				const dir = cur.slice(0, cur.lastIndexOf('/')) || '/';
				cur = resolvePath(dir, e.target);
			}
			throw Object.assign(new Error('ELOOP'), { code: 'ELOOP' });
		},
		async readlink(p) {
			const e = getRaw(p);
			if (!e.isSymbolicLink) throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
			return e.target;
		},
		async readdirWithFileTypes(p) {
			const dir = normalize(p);
			const prefix = dir === '/' ? '/' : dir + '/';
			const out = [];
			for (const [k, v] of map.entries()) {
				if (!k.startsWith(prefix) || k === dir) continue;
				const rest = k.slice(prefix.length);
				if (rest.includes('/')) continue;
				out.push({ name: rest, isDirectory: Boolean(v.isDirectory), isFile: Boolean(v.isFile), isSymbolicLink: Boolean(v.isSymbolicLink) });
			}
			return out;
		},
	};
}

function makeCtx(fs, opts = {}) {
	const env = new Map(Object.entries({ TERM: 'xterm-256color', ...(opts.env || {}) }));
	return {
		cwd: opts.cwd || '/home/user',
		env,
		fs,
		vibeStdoutTty: opts.tty ?? true,
		vibeWinCols: () => opts.cols ?? 80,
		__vibeGrepBase: opts.grepBase,
		__vibeDiffBase: opts.diffBase,
	};
}

const cli = evaluateDshCli();

test('DEFAULT_LS_COLORS contains standard GNU dircolors entries', () => {
	assert.ok(DEFAULT_LS_COLORS.includes('di=01;34:'));
	assert.ok(DEFAULT_LS_COLORS.includes('ln=01;36:'));
	assert.ok(DEFAULT_LS_COLORS.includes('or=40;31;01:'));
	assert.ok(DEFAULT_LS_COLORS.includes('ex=01;32:'));
	assert.ok(DEFAULT_LS_COLORS.includes('*.tar=01;31:'));
	assert.ok(DEFAULT_LS_COLORS.includes('*.mp4=01;35:'));
	assert.ok(DEFAULT_LS_COLORS.includes('*.opus=00;36:'));
	assert.ok(DEFAULT_LS_COLORS.includes('*.asar=01;31:'));
});

test('ls matches Screenshot_2026-12-08_16-54-02.png ordering, quoting, leading-space alignment, and colors', async () => {
	const base = '/home/user';
	const fs = makeMockFs([
		[base, { isDirectory: true }],
		[base + '/cliproxyapi', { isDirectory: true }],
		[base + '/Chat-On-Steroids-Linux-x64.AppImage', { isFile: true, mode: 0o755 }],
		[base + '/chat.md', { isFile: true, mode: 0o644 }],
		[base + '/chatLanguageModels.json', { isFile: true, mode: 0o644 }],
		[base + '/calm down (feat. kirakira) [XRMVru0id0w].opus', { isFile: true, mode: 0o644 }],
		[base + '/bin', { isDirectory: true }],
		[base + '/backups', { isDirectory: true }],
		[base + '/Applications', { isDirectory: true }],
		[base + '/android-sdk', { isDirectory: true }],
		[base + '/AMBIENTPOP [XrCU1vek0-8].f399.mp4', { isFile: true, mode: 0o644 }],
		[base + '/aihubkeys.txt', { isFile: true, mode: 0o644 }],
		[base + '/accessories', { isDirectory: true }],
		[base + '/8 google one accounts.txt', { isFile: true, mode: 0o644 }],
		[base + '/2 openai pro.txt', { isFile: true, mode: 0o644 }],
		[base + '/2026-07-13-005420-make-a-reusable-bash-script-to-run-as-root-on-a-p.txt', { isFile: true, mode: 0o644 }],
		[base + '/127.0.0.1:9050', { isFile: true, mode: 0o644 }],
		[base + '/~', { isDirectory: true }],
	]);

	const res = await cli.ls.execute([], makeCtx(fs, { tty: true, cols: 80 }));
	assert.equal(res.exitCode, 0);
	const plainLines = stripAnsi(res.stdout).trimEnd().split('\n');
	assert.deepEqual(plainLines, [
		"'~'",
		' 127.0.0.1:9050',
		' 2026-07-13-005420-make-a-reusable-bash-script-to-run-as-root-on-a-p.txt',
		"'2 openai pro.txt'",
		"'8 google one accounts.txt'",
		' accessories',
		' aihubkeys.txt',
		"'AMBIENTPOP [XrCU1vek0-8].f399.mp4'",
		' android-sdk',
		' Applications',
		' backups',
		' bin',
		"'calm down (feat. kirakira) [XRMVru0id0w].opus'",
		' chatLanguageModels.json',
		' chat.md',
		' Chat-On-Steroids-Linux-x64.AppImage',
		' cliproxyapi',
	]);

	const rawLines = res.stdout.trimEnd().split('\n');
	assert.equal(rawLines[0], `${ESC}[01;34m'~'${RESET}`);
	assert.equal(rawLines[5], ` ${ESC}[01;34maccessories${RESET}`);
	assert.equal(rawLines[7], `${ESC}[01;35m'AMBIENTPOP [XrCU1vek0-8].f399.mp4'${RESET}`);
	assert.equal(rawLines[12], `${ESC}[00;36m'calm down (feat. kirakira) [XRMVru0id0w].opus'${RESET}`);
	assert.equal(rawLines[15], ` ${ESC}[01;32mChat-On-Steroids-Linux-x64.AppImage${RESET}`);
	assert.equal(rawLines[1], ' 127.0.0.1:9050');
});

test('ls colors all GNU file types and respects LS_COLORS, NO_COLOR, and --color', async () => {
	const d = '/t';
	const fs = makeMockFs([
		[d, { isDirectory: true }],
		[d + '/dir', { isDirectory: true }],
		[d + '/exec.sh', { isFile: true, mode: 0o755 }],
		[d + '/arch.tar.gz', { isFile: true }],
		[d + '/pkg.asar', { isFile: true }],
		[d + '/pic.png', { isFile: true }],
		[d + '/song.mp3', { isFile: true }],
		[d + '/plain.txt', { isFile: true }],
		[d + '/goodlink', { isSymbolicLink: true, target: 'plain.txt' }],
		[d + '/badlink', { isSymbolicLink: true, target: 'missing.txt' }],
		[d + '/pipe', { rawMode: 0o010644 }],
		[d + '/sock', { rawMode: 0o140755 }],
		[d + '/blk', { rawMode: 0o060660 }],
		[d + '/chr', { rawMode: 0o020666 }],
	]);

	const res = await cli.ls.execute(['-1'], makeCtx(fs, { cwd: d, tty: true }));
	assert.ok(res.stdout.includes(`${ESC}[01;34mdir${RESET}`));
	assert.ok(res.stdout.includes(`${ESC}[01;32mexec.sh${RESET}`));
	assert.ok(res.stdout.includes(`${ESC}[01;31march.tar.gz${RESET}`));
	assert.ok(res.stdout.includes(`${ESC}[01;31mpkg.asar${RESET}`));
	assert.ok(res.stdout.includes(`${ESC}[01;35mpic.png${RESET}`));
	assert.ok(res.stdout.includes(`${ESC}[00;36msong.mp3${RESET}`));
	assert.ok(res.stdout.includes(`${ESC}[01;36mgoodlink${RESET}`));
	assert.ok(res.stdout.includes(`${ESC}[40;31;01mbadlink${RESET}`));
	assert.ok(res.stdout.includes(`${ESC}[40;33mpipe${RESET}`));
	assert.ok(res.stdout.includes(`${ESC}[01;35msock${RESET}`));
	assert.ok(res.stdout.includes(`${ESC}[40;33;01mblk${RESET}`));
	assert.ok(res.stdout.includes(`${ESC}[40;33;01mchr${RESET}`));

	// Custom LS_COLORS
	const custom = await cli.ls.execute(['-1'], makeCtx(fs, { cwd: d, tty: true, env: { LS_COLORS: 'di=01;33:*.txt=01;36' } }));
	assert.ok(custom.stdout.includes(`${ESC}[01;33mdir${RESET}`));
	assert.ok(custom.stdout.includes(`${ESC}[01;36mplain.txt${RESET}`));

	// NO_COLOR disables auto color
	const noColor = await cli.ls.execute(['-1'], makeCtx(fs, { cwd: d, tty: true, env: { NO_COLOR: '1' } }));
	assert.equal(noColor.stdout.includes(ESC), false);

	// --color=never disables color on TTY
	const never = await cli.ls.execute(['-1', '--color=never'], makeCtx(fs, { cwd: d, tty: true }));
	assert.equal(never.stdout.includes(ESC), false);

	// Piped (non-TTY) disables color and uses 1-per-line
	const piped = await cli.ls.execute([], makeCtx(fs, { cwd: d, tty: false }));
	assert.equal(piped.stdout.includes(ESC), false);
	assert.equal(piped.stdout.trimEnd().split('\n').length, 13);

	// --color=always forces color even when piped
	const forced = await cli.ls.execute(['--color=always'], makeCtx(fs, { cwd: d, tty: false }));
	assert.ok(forced.stdout.includes(`${ESC}[01;34mdir${RESET}`));
});

test('ls multi-column layout sorts down columns and respects width', async () => {
	const d = '/cols';
	const fs = makeMockFs([
		[d, { isDirectory: true }],
		[d + '/a1', { isFile: true }],
		[d + '/a2', { isFile: true }],
		[d + '/a3', { isFile: true }],
		[d + '/b1', { isFile: true }],
		[d + '/b2', { isFile: true }],
		[d + '/b3', { isFile: true }],
	]);
	// Width 12 fits 3 columns of width 2 + 2-space gaps (2+2+2+2+2 = 10 <= 12):
	// Column-major (down columns):
	// a1  a3  b2
	// a2  b1  b3
	const res = await cli.ls.execute(['--color=never'], makeCtx(fs, { cwd: d, tty: true, cols: 12 }));
	assert.equal(res.stdout, 'a1  a3  b2\na2  b1  b3\n');

	// -x horizontal across rows:
	// a1  a2  a3
	// b1  b2  b3
	const horiz = await cli.ls.execute(['-x', '--color=never'], makeCtx(fs, { cwd: d, tty: true, cols: 12 }));
	assert.equal(horiz.stdout, 'a1  a2  a3\nb1  b2  b3\n');
});

test('ls -lh formats aligned long listing with symlinks and human sizes', async () => {
	const d = '/long';
	const now = new Date();
	const fs = makeMockFs([
		[d, { isDirectory: true }],
		[d + '/big.bin', { isFile: true, size: 2048, mtime: now, uid: 0, gid: 0 }],
		[d + '/small.txt', { isFile: true, size: 42, mtime: now, uid: 1000, gid: 1000 }],
		[d + '/link', { isSymbolicLink: true, target: 'small.txt', size: 9, mtime: now }],
		[d + '/broken', { isSymbolicLink: true, target: 'nope', size: 4, mtime: now }],
	]);
	const res = await cli.ls.execute(['-lh'], makeCtx(fs, { cwd: d, tty: true }));
	assert.equal(res.exitCode, 0);
	const plain = stripAnsi(res.stdout);
	assert.ok(plain.startsWith('total '));
	assert.ok(plain.includes('2.0K'));
	assert.ok(plain.includes('root root'));
	assert.ok(plain.includes('user user'));
	assert.ok(plain.includes('link -> small.txt'));
	assert.ok(plain.includes('broken -> nope'));
	// Broken symlink target is also colored with `or`
	assert.ok(res.stdout.includes(`${ESC}[40;31;01mbroken${RESET} -> ${ESC}[40;31;01mnope${RESET}`));
});

test('grep highlights matches, filenames, and line numbers on TTY and stays plain when piped', async () => {
	const grepBase = async (args) => {
		if (args.includes('-l')) return { stdout: 'a.txt\nb.txt\n', stderr: '', exitCode: 0 };
		if (args.includes('-n') && args.filter((a) => !a.startsWith('-')).length > 2) {
			return { stdout: 'a.txt:3:hello world\nb.txt:7:say hello\n', stderr: '', exitCode: 0 };
		}
		if (args.includes('-n')) {
			return { stdout: '3:hello world\n', stderr: '', exitCode: 0 };
		}
		return { stdout: 'hello world\n', stderr: '', exitCode: 0 };
	};

	// Single file with -n on TTY
	const r1 = await cli.grep.execute(['-n', 'hello', 'a.txt'], makeCtx(null, { tty: true, grepBase }));
	assert.equal(r1.stdout, `${ESC}[32m3${RESET}${ESC}[36m:${RESET}${ESC}[01;31mhello${RESET} world\n`);

	// Multiple files with -n on TTY
	const r2 = await cli.grep.execute(['-n', 'hello', 'a.txt', 'b.txt'], makeCtx(null, { tty: true, grepBase }));
	assert.equal(
		r2.stdout,
		`${ESC}[35ma.txt${RESET}${ESC}[36m:${RESET}${ESC}[32m3${RESET}${ESC}[36m:${RESET}${ESC}[01;31mhello${RESET} world\n` +
		`${ESC}[35mb.txt${RESET}${ESC}[36m:${RESET}${ESC}[32m7${RESET}${ESC}[36m:${RESET}say ${ESC}[01;31mhello${RESET}\n`
	);

	// -l colors filenames magenta
	const r3 = await cli.grep.execute(['-l', 'hello', 'a.txt', 'b.txt'], makeCtx(null, { tty: true, grepBase }));
	assert.equal(r3.stdout, `${ESC}[35ma.txt${RESET}\n${ESC}[35mb.txt${RESET}\n`);

	// Piped (non-TTY) produces plain output
	const r4 = await cli.grep.execute(['-n', 'hello', 'a.txt'], makeCtx(null, { tty: false, grepBase }));
	assert.equal(r4.stdout, '3:hello world\n');

	// --color=always forces color even when piped
	const r5 = await cli.grep.execute(['--color=always', 'hello', 'a.txt'], makeCtx(null, { tty: false, grepBase }));
	assert.equal(r5.stdout, `${ESC}[01;31mhello${RESET} world\n`);

	// egrep / fgrep forward -E / -F and colorize
	const r6 = await cli.egrep.execute(['hello|world', 'a.txt'], makeCtx(null, { tty: true, grepBase }));
	assert.equal(r6.stdout, `${ESC}[01;31mhello${RESET} ${ESC}[01;31mworld${RESET}\n`);
});

test('diff colors unified diff headers, hunks, removals, and additions on TTY', async () => {
	const sampleDiff = [
		'--- a.txt',
		'+++ b.txt',
		'@@ -1,3 +1,3 @@',
		' line1',
		'-old line',
		'+new line',
		' line3',
		'',
	].join('\n');
	const diffBase = async () => ({ stdout: sampleDiff, stderr: '', exitCode: 1 });

	const colored = await cli.diff.execute(['-u', 'a.txt', 'b.txt'], makeCtx(null, { tty: true, diffBase }));
	assert.equal(colored.exitCode, 1);
	assert.equal(
		colored.stdout,
		[
			`${ESC}[1m--- a.txt${RESET}`,
			`${ESC}[1m+++ b.txt${RESET}`,
			`${ESC}[36m@@ -1,3 +1,3 @@${RESET}`,
			' line1',
			`${ESC}[31m-old line${RESET}`,
			`${ESC}[32m+new line${RESET}`,
			' line3',
			'',
		].join('\n')
	);

	const plain = await cli.diff.execute(['-u', 'a.txt', 'b.txt'], makeCtx(null, { tty: false, diffBase }));
	assert.equal(plain.stdout, sampleDiff);

	const forced = await cli.diff.execute(['-u', '--color=always', 'a.txt', 'b.txt'], makeCtx(null, { tty: false, diffBase }));
	assert.equal(forced.stdout, colored.stdout);

	const never = await cli.diff.execute(['-u', '--color=never', 'a.txt', 'b.txt'], makeCtx(null, { tty: true, diffBase }));
	assert.equal(never.stdout, sampleDiff);
});

test('DSH_CLI_PRELUDE has valid JS syntax', () => {
	assert.doesNotThrow(() => new Function(DSH_CLI_PRELUDE));
});
