// Byte comparisons of the xargs port (xargs.ts, buildcmd.ts) against GNU
// findutils 4.10.0 /usr/bin/xargs in the C locale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const { nodeSystem } = await import('./system-node.mjs');
const { main } = await import('./xargs.ts');

const E = { LC_ALL: 'C', PATH: '/usr/bin:/bin' };
const latin1 = s => Buffer.from(s, 'latin1');

// Runs GNU xargs with stdin as a pty (python3 pty.fork gives the child a
// controlling terminal, so /dev/tty opens) after typing ANSWERS, with
// stdout and stderr captured in files.
const PTY = `
import os, pty, sys
out, err, answers = sys.argv[1], sys.argv[2], sys.argv[3]
pid, fd = pty.fork()
if pid == 0:
    os.dup2(os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC), 1)
    os.dup2(os.open(err, os.O_WRONLY | os.O_CREAT | os.O_TRUNC), 2)
    os.execvpe('xargs', ['xargs'] + sys.argv[4:], {'LC_ALL': 'C', 'PATH': '/usr/bin:/bin'})
os.write(fd, answers.encode('latin1'))
# ^D ends a partial line; a second one on an empty line reads as EOF.
if answers and not answers.endswith('\\n'):
    os.write(fd, b'\\x04')
if not answers.endswith('\\n'):
    os.write(fd, b'\\x04')
while True:
    try:
        if not os.read(fd, 4096): break
    except OSError:
        break
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;

function oracle(dir, argv, o) {
	const env = o.env ?? E;
	if (typeof o.tty === 'string') {
		const out = join(dir, 'pty.out'), err = join(dir, 'pty.err');
		const r = spawnSync('python3', ['-I', '-c', PTY, out, err, o.tty, ...argv], { cwd: o.cwd ?? dir, env: E, timeout: 20000 });
		return { stdout: readFileSync(out), stderr: readFileSync(err), status: r.status };
	}
	let cmd = 'xargs', args = argv;
	// setsid: no controlling terminal, so opening /dev/tty fails with ENXIO
	// even when the tests run from a terminal.
	if (o.tty === null) [cmd, args] = ['setsid', ['-w', 'xargs', ...argv]];
	// A 256 KiB stack makes sysconf (_SC_ARG_MAX) 131072. env -u drops the
	// PWD that sh exports.
	if (o.argMax) [cmd, args] = ['sh', ['-c', 'ulimit -s 256 && exec env -u PWD xargs "$@"', 'sh', ...argv]];
	const r = spawnSync(cmd, args, { cwd: o.cwd ?? dir, env, input: latin1(o.stdin ?? ''), timeout: 20000 });
	return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

async function port(dir, argv, o) {
	const { sys, result } = nodeSystem({ cwd: o.cwd ?? dir, stdin: o.stdin ?? '', env: o.env ?? E });
	if (o.argMax) sys.argMax = o.argMax;
	if (o.tty !== undefined) {
		const openRead = sys.openRead;
		sys.openRead = async p => {
			if (p !== '/dev/tty') return openRead(p);
			if (o.tty === null) throw Object.assign(new Error('ENXIO'), { code: 'ENXIO' });
			let data = o.tty;
			return { async read(n) { const chunk = data.slice(0, n); data = data.slice(n); return chunk; }, async close() {} };
		};
	}
	const status = await main(argv.map(a => latin1(a).toString('latin1')), sys);
	return { ...result(), status };
}

const sortLines = b => Buffer.from(b.toString('latin1').split('\n').sort().join('\n'), 'latin1');

test('xargs GNU findutils 4.10.0 C locale byte oracle', async t => {
	const dir = await mkdtemp(join(tmpdir(), 'vibeos-xargs-'));
	// system-node.mjs opens relative paths (-a FILE) against the process
	// working directory, not its cwd option.
	const home = process.cwd();
	process.chdir(dir);
	t.after(async () => {
		process.chdir(home);
		await rm(dir, { recursive: true, force: true });
	});
	await writeFile(join(dir, 'args.txt'), 'one two\nthree "four five"\n');
	await writeFile(join(dir, 'noexec'), 'echo never\n');
	await chmod(join(dir, 'noexec'), 0o644);
	await writeFile(join(dir, 'script'), '#!/bin/sh\necho "script:$#:$*"\n');
	await chmod(join(dir, 'script'), 0o755);
	await mkdir(join(dir, 'sub'));
	const big = Array.from({ length: 20000 }, (_, i) => String(i + 1)).join('\n') + '\n';
	const bigEnv = { ...E, BIG1: 'x'.repeat(64600), BIG2: 'y'.repeat(64600) };
	const pr = ['printf', '[%s]\\n'];

	// [argv, options]; options: stdin, env, tty (null: no terminal, string:
	// answers typed on a pty), argMax, sort (compare sorted stdout lines).
	const cases = [
		// Default command and splitting.
		[[], { stdin: 'a b c\n' }],
		[[], { stdin: '' }],
		[['echo'], { stdin: 'a  b\tc\n\n   d\n' }],
		[['echo', 'x', 'y'], { stdin: 'a b\n' }],
		[['-r', 'echo'], { stdin: '' }],
		[['-r', 'echo'], { stdin: 'a\n' }],
		[['--no-run-if-empty'], { stdin: '   \n\n\t\n' }],
		[['echo'], { stdin: 'no newline at end' }],
		[['echo'], { stdin: 'a\rb c\fd\ve\n' }],
		[['echo', '--', '-n'], { stdin: 'x\n' }],
		[pr, { stdin: 'a \'b c\' "d e" f\\ g h\\\\i\n' }],
		[pr, { stdin: '\'\' "" x\n' }],
		[pr, { stdin: '""\n' }],
		[pr, { stdin: 'a"b c"d e\'f"g\'h\n' }],
		[pr, { stdin: 'a\\\nb\n' }],
		[pr, { stdin: 'a\\' }],
		[['echo'], { stdin: 'a \'b\n' }],
		[['echo'], { stdin: 'a "b\nc"\n' }],
		[['echo'], { stdin: '\'abc' }],
		[['echo'], { stdin: 'a \'' }],
		[['-n1', 'echo'], { stdin: 'a b \'c\n' }],
		[['-n1', 'sh', '-c', 'exit 3', 'sh'], { stdin: 'x\n\'oops\n' }],
		[['echo'], { stdin: 'a\0b c\n' }],
		[['-I{}', 'echo', 'x{}y'], { stdin: 'a\0b c\n' }],
		[['echo'], { stdin: big }],
		[['-s', '1000', 'echo'], { stdin: big }],
		[['-0', 'echo'], { stdin: big.replace(/\n/g, '\0') }],
		// -0 and -d.
		[['-0', ...pr], { stdin: 'a b\0c\nd\0\0e' }],
		[['--null', ...pr], { stdin: '\'q\' "r"\0' }],
		[['-d', ',', ...pr], { stdin: 'a,b,,c\n' }],
		[['-d', '\\n', ...pr], { stdin: 'a b\nc \'d\n' }],
		[['--delimiter=\\t', ...pr], { stdin: 'a\tb c\t' }],
		[['-d', '\\x41', ...pr], { stdin: 'xAyAz' }],
		[['-d', '\\101', ...pr], { stdin: 'xAyAz' }],
		[['-d', '\\012', ...pr], { stdin: 'x\ny' }],
		[['-d', '\\\\', ...pr], { stdin: 'x\\y' }],
		[['-d', '\\a', ...pr], { stdin: 'x\x07y' }],
		[['-d', '\\x', ...pr], { stdin: 'x\0y' }],
		[['-d', '\\x0x41', ...pr], { stdin: 'xAy' }],
		[['-d', 'ab', 'echo'], { stdin: 'x' }],
		[['-d', '\\q', 'echo'], { stdin: 'x' }],
		[['-d', '\\x100', 'echo'], { stdin: 'x' }],
		[['-d', '\\400', 'echo'], { stdin: 'x' }],
		[['-d', '\\12z', 'echo'], { stdin: 'x' }],
		[['-d', '\\xg', 'echo'], { stdin: 'x' }],
		[['-d', '\\8', 'echo'], { stdin: 'x' }],
		[['-d', '', 'echo'], { stdin: 'x' }],
		[['-L1', '-0', 'echo'], { stdin: 'a\0b\0c' }],
		// Logical end of file.
		[['-E', 'STOP', 'echo'], { stdin: 'a b\nSTOP\nc\n' }],
		[['-E', 'STOP', 'echo'], { stdin: 'a STOP b\nc\n' }],
		[['-E', 'STOP', 'echo'], { stdin: 'STOP\nc\n' }],
		[['-E', 'STOP', 'echo'], { stdin: 'a\nSTOP' }],
		[['-eSTOP', 'echo'], { stdin: 'a\nSTOP\nb\n' }],
		[['--eof=STOP', 'echo'], { stdin: 'a\nSTOP\nb\n' }],
		[['-E', 'STOP', '-e', 'echo'], { stdin: 'a\nSTOP\nb\n' }],
		[['--eof', 'echo'], { stdin: 'a\nSTOP\nb\n' }],
		[['-E', '', 'echo'], { stdin: '\nb\n' }],
		[['-E', 'x', '-0', 'echo'], { stdin: 'a b\n' }],
		[['-E', 'x', '-d,', 'echo'], { stdin: 'a,x,b' }],
		[['-E', 'STOP', '-I{}', 'echo', '[{}]'], { stdin: 'a b\nSTOP x\nSTOP\nc\n' }],
		// -n, -L, -l.
		[['-n1', 'echo'], { stdin: 'a b c\n' }],
		[['-n', '2', 'echo'], { stdin: 'a b c d e\n' }],
		[['--max-args=2', 'echo', 'x'], { stdin: 'a b c\n' }],
		[['-n', ' 2', 'echo'], { stdin: 'a b c\n' }],
		[['-n', '+2', 'echo'], { stdin: 'a b c\n' }],
		[['-n', '99999999999999999999999', 'echo'], { stdin: 'a b\n' }],
		[['-n0', 'echo'], { stdin: 'a\n' }],
		[['-n', '-1', 'echo'], { stdin: 'a\n' }],
		[['-nabc', 'echo'], { stdin: 'a\n' }],
		[['-n', '2 ', 'echo'], { stdin: 'a\n' }],
		[['-n', '', 'echo'], { stdin: 'a\n' }],
		[['-L1', 'echo'], { stdin: 'a b\nc\n\nd e f\n' }],
		[['-L2', 'echo'], { stdin: 'a b \nc\nd e\nf\ng\n' }],
		[['-L', '1', '-t', 'echo'], { stdin: 'a \nb\nc\t\nd\n' }],
		[['--max-lines=2', 'echo'], { stdin: 'a\nb\nc\n' }],
		[['--max-lines', 'echo'], { stdin: 'a\nb\nc\n' }],
		[['-l', 'echo'], { stdin: 'a b\nc\n' }],
		[['-l2', 'echo'], { stdin: 'a\nb\nc\n' }],
		[['-L0', 'echo'], { stdin: 'a\n' }],
		[['-l0', 'echo'], { stdin: 'a\n' }],
		[['--max-lines=0', 'echo'], { stdin: 'a\n' }],
		[['-L2', '-n3', 'echo'], { stdin: 'a b\n' }],
		[['-n3', '-L2', 'echo'], { stdin: 'a b\n' }],
		[['-n3', '-l', 'echo'], { stdin: 'a b\nc\n' }],
		// -I and -i.
		[['-I{}', 'echo', '[{}]'], { stdin: '  a b  \n\nc\n' }],
		[['-I', 'XX', 'echo', 'XX-XX', 'pre', 'XXX'], { stdin: 'a\nb\n' }],
		[['-i', 'echo', '<{}>'], { stdin: 'a\n' }],
		[['-i%', 'echo', '<%>'], { stdin: 'a\n' }],
		[['--replace', 'echo', '<{}>'], { stdin: 'a\n' }],
		[['--replace=@', 'echo', '<@>', '{}'], { stdin: 'a\n' }],
		[['-I{}'], { stdin: 'a\nb\n' }],
		[['-I{}', '{}'], { stdin: 'a\n' }],
		[['-I{}', 'echo', '{}'], { stdin: '\'a b\' "c"\n' }],
		[['-I{}', 'echo', '{}'], { stdin: '' }],
		[['-I{}', '-n1', 'echo', '{}'], { stdin: 'a\n' }],
		[['-I{}', '-n2', 'echo', '{}'], { stdin: 'a b\n' }],
		[['-n2', '-I{}', 'echo', '{}'], { stdin: 'a b\n' }],
		[['-I{}', '-L2', 'echo', '{}'], { stdin: 'a b\n' }],
		[['-l', '-I{}', 'echo', '{}'], { stdin: 'a b\n' }],
		[['-L2', '-i', 'echo', '{}'], { stdin: 'a b\n' }],
		[['-I{}', '-s', '20', 'echo', '{}{}{}'], { stdin: 'abcdef\n' }],
		[['-I{}', '-s', '30', 'echo', '{}'], { stdin: 'abc\n0123456789012345678901234567890\n' }],
		[['-I{}', '-t', 'sh', '-c', 'echo "$1"', 'sh', '{} {}'], { stdin: 'a\nb c\n' }],
		[['-I'], { stdin: 'a\n' }],
		// -s and -x.
		[['-s', '20', 'echo'], { stdin: 'aaa bbb ccc ddd eee fff\n' }],
		[['--max-chars=30', '-t', 'echo'], { stdin: 'aaa bbb ccc ddd eee fff ggg\n' }],
		[['-s0', 'echo'], { stdin: 'a\n' }],
		[['-s', 'abc', 'echo'], { stdin: 'a\n' }],
		[['-s', '99999999', 'echo'], { stdin: 'a\n' }],
		[['-s', '2095076', 'echo'], { stdin: 'a\n' }],
		[['-s', '12', 'echo'], { stdin: 'aaaaaaaaaaaaaaaaaaaaaa\n' }],
		[['-s', '12', 'echo'], { stdin: 'a b aaaaaaaaaaaaaaaaaaaaaa\n' }],
		[['-s', '10', 'echo'], { stdin: 'a b\n' }],
		[['-s', '10', 'echo', '0123456789'], { stdin: 'a\n' }],
		[['-x', '-n', '2', '-s', '12', 'echo'], { stdin: 'aaa bbb ccc\n' }],
		[['-x', '-s', '12', 'echo'], { stdin: 'aaa bbb ccc\n' }],
		[['-L1', '-s', '20', 'echo'], { stdin: 'aaa bbb ccc ddd eee fff\n' }],
		[['-s', '20', '-0', 'echo'], { stdin: 'aaaaaaaaaaaaaaaaaaaaaaaaa\0b' }],
		// -t output.
		[['-t', 'echo'], { stdin: 'a b\n' }],
		[['--verbose', '-n1', 'echo'], { stdin: 'a b\n' }],
		[['-t', 'echo'], { stdin: '"a b" "c\'d" e$f \'g"h\' "" \\~ "x\ty"\n' }],
		[['-t', 'echo'], { stdin: '' }],
		[['-tn1', 'echo'], { stdin: 'a b\n' }],
		[['-0t', 'echo'], { stdin: 'line\nbreak\0' }],
		// Exit statuses.
		[['true'], { stdin: 'a\n' }],
		[['false'], { stdin: 'a\n' }],
		[['-n1', 'sh', '-c', 'echo $0; exit $0'], { stdin: '0 3 0\n' }],
		[['sh', '-c', 'exit 255'], { stdin: 'a\n' }],
		[['-n1', 'sh', '-c', 'echo $0; exit 255'], { stdin: 'a b\n' }],
		[['-n1', 'sh', '-c', 'echo $0; exit 3'], { stdin: 'a b\n' }],
		[['sh', '-c', 'kill -9 $$'], { stdin: 'a\n' }],
		[['sh', '-c', 'kill -TERM $$'], { stdin: 'a\n' }],
		[['-n1', 'sh', '-c', 'echo $0 >&2; kill -9 $$'], { stdin: 'a b\n' }],
		[['nosuchcommand'], { stdin: 'a\n' }],
		[['-t', 'nosuchcommand', 'x'], { stdin: 'a\n' }],
		[['./noexec'], { stdin: 'a\n' }],
		[['./sub'], { stdin: 'a\n' }],
		[['/nonexistent/dir/cmd'], { stdin: 'a\n' }],
		[[''], { stdin: 'a\n' }],
		[['./script', 'x'], { stdin: 'a b\n' }],
		[['-n1', 'sh', '-c', 'exit 3'], { stdin: 'a\n\'b\n' }],
		[['-n1', 'nosuchcommand'], { stdin: 'a b\n' }],
		// Standard input of the children.
		[['sh', '-c', 'cat; echo "$@"', 'sh'], { stdin: 'a b\n' }],
		[['-a', 'args.txt', 'sh', '-c', 'cat; echo "$@"', 'sh'], { stdin: 'STDIN\n' }],
		[['-a', 'args.txt', ...pr], {}],
		[['--arg-file=args.txt', '-n1', 'echo'], {}],
		[['-a', 'missing.txt', 'echo'], {}],
		[['-a', 'sub', 'echo'], {}],
		[['-a', '-', 'echo'], { stdin: 'from stdin\n' }],
		// getopt_long.
		[['-k'], { stdin: 'a\n' }],
		[['-tk', 'echo'], { stdin: 'a\n' }],
		[['--foo'], { stdin: 'a\n' }],
		[['--foo=bar'], { stdin: 'a\n' }],
		[['--max'], { stdin: 'a\n' }],
		[['--e'], { stdin: 'a\n' }],
		[['--n'], { stdin: 'a\n' }],
		[['--=foo'], { stdin: 'a\n' }],
		[['--null=3'], { stdin: 'a\n' }],
		[['--help=x'], { stdin: 'a\n' }],
		[['-n'], { stdin: 'a\n' }],
		[['--max-args'], { stdin: 'a\n' }],
		[['--arg-file'], { stdin: 'a\n' }],
		[['--', '-n'], { stdin: 'a\n' }],
		[['--'], { stdin: 'a\n' }],
		[['-', 'x'], { stdin: 'a\n' }],
		[['-0n1', 'echo'], { stdin: 'a\0b\0' }],
		[['-n1t', 'echo'], { stdin: 'a b\n' }],
		[['--ver'], {}],
		[['--he'], {}],
		[['--help'], {}],
		[['--version'], {}],
		[['--help', '-k'], {}],
		[['-k', '--help'], {}],
		[['--version', 'echo'], { stdin: 'a\n' }],
		[['--pro', 'echo'], { stdin: 'a\n' }],
		[['--max-p=2', '-n1', 'echo'], { stdin: 'a\n' }],
		// --show-limits.
		[['--show-limits'], { stdin: '' }],
		[['--show-limits', '-s', '1000', 'echo', 'x'], { stdin: 'a\n' }],
		[['--show-limits', '--process-slot-var=PATH', 'sh', '-c', 'echo $PATH'], { stdin: '' }],
		// --process-slot-var and -P.
		[['--process-slot-var=a=b', 'echo'], { stdin: 'a\n' }],
		[['--process-slot-var=', 'echo'], { stdin: 'a\n' }],
		[['--process-slot-var', 'SLOT', '-n1', 'sh', '-c', 'echo $SLOT $0'], { stdin: 'a b c\n' }],
		[['--process-slot-var=SLOT', '-P3', '-n1', 'sh', '-c', 'sleep 0.3; echo $SLOT'], { stdin: 'a b c\n', sort: true }],
		[['-P2', '-n1', 'echo'], { stdin: 'a b c d\n', sort: true }],
		[['-P0', '-n2', 'echo'], { stdin: 'a b c d e\n', sort: true }],
		[['--max-procs=3', '-n1', 'sh', '-c', 'exit $0'], { stdin: '0 3 0 0\n' }],
		[['-P2', 'sh', '-c', 'exit 255'], { stdin: 'a\n' }],
		[['-P2', '-n1', 'sh', '-c', 'sleep 0.$0; echo $0'], { stdin: '3 1\n' }],
		[['-P', '-1', 'echo'], { stdin: 'a\n' }],
		[['-P', '3000000000', 'echo'], { stdin: 'a\n' }],
		[['-Pabc', 'echo'], { stdin: 'a\n' }],
		[['-P2', '-t', '-n2', 'nosuchcommand'], { stdin: 'a b c\n' }],
		// The exec testing limits (checked in the C child after fork).
		[['-t', 'echo'], { stdin: 'a b c d e\n', env: { ...E, __GNU_FINDUTILS_EXEC_ARG_COUNT_LIMIT: '3' } }],
		[['echo'], { stdin: 'aaa bbb ccc ddd\n', env: { ...E, __GNU_FINDUTILS_EXEC_ARG_LENGTH_LIMIT: '10' } }],
		[['echo'], { stdin: big, env: { ...E, __GNU_FINDUTILS_EXEC_ARG_COUNT_LIMIT: '1000' } }],
		[['echo', 'x'], { stdin: 'a b\n', env: { ...E, __GNU_FINDUTILS_EXEC_ARG_COUNT_LIMIT: '2' } }],
		[['echo'], { stdin: 'a b c\n', env: { ...E, __GNU_FINDUTILS_EXEC_ARG_COUNT_LIMIT: '1' } }],
		[['echo'], { stdin: 'a b c\n', env: { ...E, __GNU_FINDUTILS_EXEC_ARG_COUNT_LIMIT: 'abc' } }],
		[['echo'], { stdin: 'a b c\n', env: { ...E, __GNU_FINDUTILS_EXEC_ARG_COUNT_LIMIT: '5x' } }],
		[['echo'], { stdin: 'a b c\n', env: { ...E, __GNU_FINDUTILS_EXEC_ARG_COUNT_LIMIT: '99999999999999999999999' } }],
		[['-I{}', 'echo', '{}', '{}'], { stdin: 'a\nb\n', env: { ...E, __GNU_FINDUTILS_EXEC_ARG_COUNT_LIMIT: '2' } }],
		// /dev/tty: none (setsid), or a pty with typed answers.
		[['-p', 'echo'], { stdin: 'a\n', tty: null }],
		[['-o', 'echo'], { stdin: 'a\n', tty: null }],
		[['--open-tty', '-n1', 'echo'], { stdin: 'a b\n', tty: null }],
		[['-a', 'args.txt', '-p', '-n1', 'echo'], { tty: 'y\nn\nY\nyes\n' }],
		[['-a', 'args.txt', '--interactive', 'echo'], { tty: 'n\nn\n' }],
		[['-a', 'args.txt', '-p', 'echo'], { tty: 'n\ny\n' }],
		[['-a', 'args.txt', '-p', '-n1', 'echo'], { tty: 'y\nn\nn\nn\n' }],
		[['-a', 'args.txt', '-p', '-n1', 'echo'], { tty: 'y\nn' }],
		[['-a', 'args.txt', '-p', 'echo'], { tty: '' }],
		[['-a', 'missing.txt', '-p', 'echo'], { tty: 'y\n' }],
		// sysconf (_SC_ARG_MAX) 131072, with and without room for the
		// environment.
		[['--show-limits', 'echo'], { stdin: 'a\n', argMax: 131072 }],
		[['echo'], { stdin: 'a\n', argMax: 131072, env: bigEnv }],
		[['--help'], { argMax: 131072, env: bigEnv }],
		[['-s', '100', 'echo'], { stdin: 'a\n', argMax: 131072, env: bigEnv }],
	];

	for (const [argv, o] of cases) {
		const name = JSON.stringify(argv) + (o.stdin !== undefined ? ' <' + JSON.stringify(o.stdin.slice(0, 40)) : '')
			+ (o.env && o.env !== E ? ' env' : '') + (o.tty !== undefined ? ' tty=' + JSON.stringify(o.tty) : '') + (o.argMax ? ' argMax' : '');
		await t.test(name, async () => {
			const expected = oracle(dir, argv, o);
			const actual = await port(dir, argv, o);
			if (o.sort) {
				expected.stdout = sortLines(expected.stdout);
				actual.stdout = sortLines(actual.stdout);
			}
			assert.deepEqual(
				{ stdout: actual.stdout.toString('latin1'), stderr: actual.stderr.toString('latin1'), status: actual.status },
				{ stdout: expected.stdout.toString('latin1'), stderr: expected.stderr.toString('latin1'), status: expected.status });
		});
	}
});

// No GNU oracle can observe these: the order of reads and spawns, and the
// SIGUSR1/SIGUSR2 handlers -P installs.
test('xargs runs commands before the input ends', async () => {
	const { sys, result } = nodeSystem({ env: E });
	let reads = 0, ranFirst = false;
	sys.stdin = {
		async read() {
			if (reads++ === 0) return 'a b\n';
			// The second read waits until the -n1 commands for the first
			// chunk ran; reading ahead first would never see them.
			for (let i = 0; i < 500 && !ranFirst; i++) {
				await new Promise(r => setTimeout(r, 10));
				ranFirst = result().stdout.toString() === 'a\nb\n';
			}
			return '';
		},
		async close() {},
	};
	const status = await main(['-n1', 'echo'], sys);
	assert.equal(ranFirst, true);
	assert.deepEqual({ ...result(), status }, { stdout: Buffer.from('a\nb\n'), stderr: Buffer.alloc(0), status: 0 });
});

test('xargs -P installs and removes the SIGUSR1 and SIGUSR2 handlers', async () => {
	for (const [argv, expected] of [[['-n1', 'echo'], 0], [['-P2', '-n1', 'echo'], 1]]) {
		const { sys } = nodeSystem({ env: E, stdin: 'a\n' });
		let installed = 0, removed = 0;
		sys.onSignal = callback => {
			installed++;
			callback('SIGUSR1');
			callback('SIGUSR2');
			return () => { removed++; };
		};
		assert.equal(await main(argv, sys), 0);
		assert.deepEqual([installed, removed], [expected, expected]);
	}
});

// GNU 4.10.0 with a directory as stdin (xargs echo < /tmp) prints this and
// exits 1 after running echo; Node cannot hand spawnSync a directory as
// stdin, so the expected bytes are spelled out.
test('xargs reports a read error on stdin when it exits', async () => {
	const { sys, result } = nodeSystem({ env: E });
	sys.stdin = { async read() { throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' }); }, async close() {} };
	const status = await main(['echo'], sys);
	assert.deepEqual({ ...result(), status }, { stdout: Buffer.from('\n'), stderr: Buffer.from('xargs: error closing file\n'), status: 1 });
});
