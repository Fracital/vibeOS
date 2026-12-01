// Byte comparisons of the find port (ftsfind.ts and the modules it uses)
// against GNU findutils 4.10.0 /usr/bin/find in the C locale: stdout,
// stderr and exit status for the same argv on the same fixture tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const { runPort } = await import('./system-node.mjs');
const { main } = await import('./ftsfind.ts');

const E = { LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' };
const latin1 = s => Buffer.from(s, 'latin1');

const { makeFixture, unlock, NOW, DAY } = await import('./find-fixture.mjs');

const base = fs.mkdtempSync(join(tmpdir(), 'vibeos-find-'));
const FIX = makeFixture(join(base, 'fix'));
const INODE = String(fs.lstatSync(join(FIX, 'a/b/three.c')).ino);

// Node passes argv as UTF-8, so byte arguments reach GNU through bash's
// $'\\xNN' quoting.
const ansiC = a => "$'" + [...latin1(a)].map(b => '\\x' + b.toString(16).padStart(2, '0')).join('') + "'";
function oracle(argv, o) {
	if (o.bytes) {
		const r = spawnSync('bash', ['-c', 'exec -a find /usr/bin/find ' + argv.map(ansiC).join(' ')], { cwd: o.cwd, env: o.env ?? E, input: '', timeout: 60000 });
		return { stdout: r.stdout, stderr: r.stderr, status: r.status };
	}
	const r = spawnSync('/usr/bin/find', argv.map(latin1), { argv0: 'find', cwd: o.cwd, env: o.env ?? E, input: latin1(o.stdin ?? ''), timeout: 60000 });
	return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}
async function port(argv, o) {
	const r = await runPort(main, argv.map(a => latin1(a).toString()), { cwd: o.cwd, env: o.env ?? E, stdin: o.stdin ?? '' });
	return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}
// runPort encodes argv as UTF-8; byte arguments go through latin1 instead.
async function portBytes(argv, o) {
	const { nodeSystem } = await import('./system-node.mjs');
	const { sys, result } = nodeSystem({ cwd: o.cwd, env: o.env ?? E, stdin: o.stdin ?? '' });
	const status = await main(argv, sys);
	return { ...result(), status };
}

export async function compare(t, argv, o = {}) {
	o = { cwd: FIX, ...o };
	const want = oracle(argv, o);
	const got = o.bytes ? await portBytes(argv, o) : await port(argv, o);
	const sort = b => o.sorted ? Buffer.from(b.toString('latin1').split('\n').sort().join('\n'), 'latin1') : b;
	assert.deepEqual(
		{ stdout: sort(got.stdout).toString('latin1'), stderr: got.stderr.toString('latin1'), status: got.status },
		{ stdout: sort(want.stdout).toString('latin1'), stderr: want.stderr.toString('latin1'), status: want.status },
	);
}



const cases = [];
const add = (...argvs) => { for (const a of argvs) cases.push({ argv: a }); };
const addo = (argv, o) => cases.push({ argv, o });

// Start points, defaults, traversal order.
add([], ['.'], ['a'], ['a/'], ['a//'], ['./a'], ['a', 'Mixed'], ['/nonexistent'], ['a', '/nonexistent', 'zero'], [''],
	['.', ''], ['-'], ['link-dir'], ['link-dir/'], ['dangling'], ['loop1'], ['fifo'], ['zero', '-print'], ['.', '-print', '-print']);
// Leading options.
add(['-P', '.'], ['-H', 'link-dir'], ['-L', 'link-dir'], ['-H', '.', '-maxdepth', '1'], ['-L', '.'], ['-L', 'a', '-type', 'd'],
	['-P', '-L', '-H', 'link-dir'], ['--', 'a'], ['-O0', 'a'], ['-O1', 'a'], ['-O2', 'a', '-name', 'x', '-o', '-type', 'f'],
	['-O3', 'a', '-type', 'f', '-o', '-name', '*.c'], ['-O', 'a'], ['-Ox', 'a'], ['-O2x', 'a'], ['-O99999', 'a'],
	['-O99999999999999999999999', 'a'], ['-D'], ['-D', 'help'], ['-D', 'bogus', 'a', '-maxdepth', '0'], ['-D', ',', 'a'],
	['-D', 'tree', 'a', '-name', '*.c', '-o', '-size', '+1k'], ['-D', 'opt', '-O3', 'a', '-type', 'f', '-name', '*.h'],
	['-D', 'search', 'a'], ['-D', 'stat', 'a', '-maxdepth', '1', '-type', 'f'], ['-D', 'rates', 'a', '-name', '*.c'],
	['-D', 'tree,search', 'a/b/c'], ['-L', '-D', 'stat', 'link-dir', '-maxdepth', '0']);
// Global options.
add(['a', '-maxdepth', '0'], ['a', '-maxdepth', '1'], ['a', '-maxdepth', '2'], ['a', '-mindepth', '2'], ['a', '-mindepth', '3', '-maxdepth', '3'],
	['a', '-maxdepth'], ['a', '-maxdepth', '-1'], ['a', '-maxdepth', '1x'], ['a', '-maxdepth', '99999999999'],
	['a', '-maxdepth', '9223372036854775807'], ['a', '-maxdepth', '99999999999999999999'], ['a', '-maxdepth', ''],
	['a', '-depth'], ['a', '-d'], ['a', '-name', 'b', '-maxdepth', '1'], ['.', '-xdev', '-maxdepth', '1'], ['.', '-mount', '-maxdepth', '1'],
	['a', '-noleaf'], ['a', '-ignore_readdir_race'], ['a', '-noignore_readdir_race'], ['a', '-follow'], ['a', '-warn', '-name', 'x/y'],
	['a', '-nowarn', '-name', 'x/y'], ['a', '-daystart', '-mtime', '1'], ['a', '-mtime', '1', '-daystart']);
// Names and paths.
for (const pat of ['*.txt', '*.TXT', 'one*', '?ne.txt', '[ot]*', '[!o]*', '[^o]*', '[a-c]*', '[[:alpha:]]*', '[[:digit:]]*',
	'[[:bogus:]]*', '*[[:space:]]*', 'b', '*', '.*', '\\*', 'star\\*q\\?\\[x]', 'star*', '*\\', '[', '[]', '[]a]*', '[!]]*',
	'f*e', '[[.a.]]*', '[[=a=]]*', '[[:upper:]]*', 'README', '-dash', 'back\\\\slash', 'new?line', '*[\xe9]*', '/', 'a/b'])
	cases.push({ argv: ['.', '-name', pat] }, { argv: ['.', '-iname', pat] });
for (const pat of ['./a/*', '*/b/*', './a', 'a', '*c*', './Mixed/*.*', '*/[cd]', '*/', './a/', '*.TXT', './A/*'])
	cases.push({ argv: ['.', '-path', pat] }, { argv: ['.', '-ipath', pat] }, { argv: ['.', '-wholename', pat] }, { argv: ['.', '-iwholename', pat] });
add(['./a/', '-path', './a/'], ['.', '-lname', '*one*'], ['.', '-lname', '*'], ['.', '-ilname', '*ONE*'], ['.', '-lname', 'nowhere']);
// Regular expressions.
for (const [type, rx] of [[null, '.*/a/.*'], [null, '.*\\.\\(c\\|h\\)'], [null, '.*\\.[ch]'], ['posix-extended', '.*\\.(c|h)'],
	['posix-basic', '.*/[a-c]'], ['posix-egrep', '.*o+.*'], ['findutils-default', '.*e.line'], [null, '.*e.line'], ['sed', '.*\\(one\\)'],
	['emacs', '.*\\<one.*'], ['awk', '.*[0-9]+.*'], [null, '*bad'], [null, '\\('], ['posix-extended', '(a'], ['bogus', 'x'], [null, '.*/[A-Z].*']]) {
	const pre = type ? ['-regextype', type] : [];
	cases.push({ argv: ['.', ...pre, '-regex', rx] }, { argv: ['.', ...pre, '-iregex', rx] });
}
// Types.
for (const t of ['f', 'd', 'l', 'p', 's', 'b', 'c', 'f,d', 'l,p', 'D', 'x', '', 'f,', 'ff', 'f,f', 'fd'])
	cases.push({ argv: ['.', '-type', t] }, { argv: ['.', '-xtype', t] });
add(['-L', '.', '-type', 'l'], ['-L', '.', '-xtype', 'l'], ['-H', 'link-dir', '-xtype', 'd']);
// Sizes.
for (const s of ['0', '-1', '+1', '1', '2', '1c', '-1024c', '1024c', '+1024c', '1k', '-1k', '+1k', '2k', '1M', '+1M', '1G', '-1G',
	'2w', '512w', '1b', '3b', '+3b', '9x', '', 'k', '-k', '+-1', '1.5k', ' 1', '+1kk', '18446744073709551615c', '18446744073709551616c'])
	cases.push({ argv: ['.', '-size', s] });
// Times.
for (const n of ['0', '1', '2', '+1', '-1', '+3', '-3', '3', '10', '+10', '400', '-0', '+0', '1.5', '-1.5', '0.1', 'x', '', '1e1',
	'+inf', 'nan', '-+1', '0x1', '1e400'])
	for (const k of ['-mtime', '-atime', '-ctime']) cases.push({ argv: ['.', k, n] });
for (const n of ['1', '+100', '-100', '-6000', '+6000', '30', 'x', '-0.5'])
	for (const k of ['-mmin', '-amin', '-cmin']) cases.push({ argv: ['.', k, n] });
for (const n of ['0', '1', '+0', '-1', 'x']) cases.push({ argv: ['.', '-used', n] });
add(['.', '-daystart', '-mtime', '0'], ['.', '-daystart', '-mtime', '-2'], ['.', '-daystart', '-daystart', '-mmin', '+1']);
add(['.', '-newer', 'a/b/three.c'], ['.', '-anewer', 'a/b/three.c'], ['.', '-cnewer', 'a/b/three.c'], ['.', '-newer', 'nonexistent'],
	['.', '-newer'], ['.', '-newermm', 'a/b/three.c'], ['.', '-newerma', 'a/two.TXT'], ['.', '-newerac', 'zero'], ['.', '-newercm', 'zero'],
	['.', '-newerBm', 'zero'], ['.', '-newermB', 'zero'], ['.', '-newertm', 'zero'], ['.', '-newerxy', 'zero'], ['.', '-newermm'],
	['.', '-newermt', '2001-01-01'], ['.', '-newermt', '@0'], ['.', '-newermt', 'yesterday'], ['.', '-newermt', '3 days ago'],
	['.', '-newerat', '1 week ago'], ['.', '-newermt', 'garbage date'], ['.', '-newermt', 'TZ="x\\y" 2024'], ['.', '-newermtx', 'zero'],
	['-L', '.', '-newer', 'link-file', '-maxdepth', '1'], ['-H', '.', '-newer', 'dangling']);
// Permissions.
for (const m of ['644', '-644', '/644', '755', '-u+x', '/u+x', 'u=rw,go=r', '-4000', '/6000', '/000', '-000', '000', 'g+s', '-g+s',
	'/o+t', '-1000', 'u+X', 'a+r', '+644', '+u+x', '8', 'z', '', '-', '/', '7777', '17777', 'u=rwx,g=rx,o=', 'ug=r', '-u=x', 'o-r', '=r',
	'u+g', 'g=u', 'go=u-w'])
	cases.push({ argv: ['.', '-perm', m] });
add(['.', '-readable'], ['.', '-writable'], ['.', '-executable'], ['.', '!', '-readable'], ['.', '-executable', '-type', 'f']);
// Ownership and numbers.
add(['.', '-user', 'dev'], ['.', '-user', 'root'], ['.', '-user', '1000'], ['.', '-user', 'nosuchuser'], ['.', '-user', ''],
	['.', '-group', 'dev'], ['.', '-group', '0'], ['.', '-group', 'nosuchgroup'], ['.', '-uid', '1000'], ['.', '-uid', '+999'],
	['.', '-uid', '-1000'], ['.', '-gid', '1000'], ['.', '-gid', 'x'], ['.', '-uid', ''], ['.', '-nouser'], ['.', '-nogroup'],
	['.', '-links', '1'], ['.', '-links', '2'], ['.', '-links', '+2'], ['.', '-links', '-2'], ['.', '-inum', INODE], ['.', '-inum', '+1'],
	['.', '-inum', 'x'], ['.', '-samefile', 'hard'], ['.', '-samefile', 'a/one.txt'], ['.', '-samefile', 'link-file'],
	['-L', '.', '-samefile', 'a/one.txt', '-maxdepth', '1'], ['.', '-samefile', 'missing'], ['.', '-empty'], ['.', '-empty', '-type', 'd'],
	['.', '-fstype', 'tmpfs'], ['.', '-fstype', 'ext4'], ['.', '-fstype', 'nosuchfs'], ['-O2', '.', '-fstype', 'nosuchfs'], ['.', '-context', 'x']);
// Operators.
add(['.', '-true'], ['.', '-false'], ['.', '!', '-name', '*.c'], ['.', '-not', '-type', 'd'], ['.', '-name', '*.c', '-o', '-name', '*.h'],
	['.', '-name', '*.c', '-or', '-name', '*.h'], ['.', '-name', '*.c', '-a', '-type', 'f'], ['.', '-name', '*.c', '-and', '-size', '+1'],
	['.', '(', '-name', '*.c', '-o', '-name', '*.h', ')', '-print'], ['.', '-name', '*.c', '-o', '-name', '*.h', '-print'],
	['.', '-name', '*.c', ',', '-name', '*.h'], ['.', '-print', ',', '-name', 'zero', '-print'], ['.', '('], ['.', ')'], ['.', '(', ')'],
	['.', '!'], ['.', '-a'], ['.', '-o'], ['.', '-true', '-o'], ['.', '-true', '-a'], ['.', '(', '-true'], ['.', '-true', ')'],
	['.', '(', '-true', ')', ')'], ['.', '(', '!', ')'], ['.', '(', '-true', '-a', ')'], ['.', '!', '!', '-name', 'zero'], ['.', ',', '-true'],
	['.', '-true', ','], ['.', 'zero'], ['.', '-name', 'x', 'zero'], ['.', '-name', 'x', 'nonexistentword'], ['.', '-bogus'], ['.', '-newerX'],
	['.', '-name'], ['.', '-type'], ['.', '-exec'], ['.', '-exec', 'echo'], ['.', '-printf'], ['.', '-fprintf', 'x']);
// Actions.
add(['a', '-print0'], ['a', '-print', '-print0'], ['a', '-ls'], ['.', '-ls'], ['a', '-prune'], ['.', '-name', 'a', '-prune', '-o', '-print'],
	['.', '-name', 'a', '-prune'], ['.', '-depth', '-name', 'a', '-prune', '-o', '-print'], ['.', '-type', 'd', '-prune'],
	['.', '-name', 'one.txt', '-quit'], ['.', '-print', '-quit'], ['.', '-quit'], ['.', '-name', 'zero', '-print', '-quit', '-print'],
	['-files0-from'], ['-files0-from', '/nonexistent'], ['.', '-files0-from', '-'], ['-files0-from', '-', '-ok', 'echo', ';']);
addo(['-files0-from', '-'], { stdin: 'a\0zero\0\0Mixed' });
addo(['-files0-from', '-', '-maxdepth', '0'], { stdin: 'a\0zero\0' });
addo(['-files0-from', '-', '-name', 'one*'], { stdin: '' });
// -exec family.
add(['a', '-exec', 'echo', '{}', ';'], ['a', '-exec', 'echo', 'x{}y', '{}', ';'], ['a', '-exec', 'echo', '{}', '+'],
	['a', '-exec', 'echo', 'pre', '{}', '+'], ['a', '-exec', 'echo', '{}', '{}', '+'], ['a', '-exec', 'echo', 'x{}', '+'],
	['a', '-exec', 'false', ';'], ['a', '-exec', 'false', '+'], ['a', '-exec', 'false', ';', '-o', '-print'],
	['a', '-exec', 'nosuchcmd', ';'], ['a', '-exec', 'nosuchcmd', '{}', '+'], ['a', '-exec', 'sh', '-c', 'kill -TERM $$', ';'],
	['a', '-exec', 'sh', '-c', 'kill -KILL $$', '{}', '+'], ['a', '-exec', 'sh', '-c', 'echo "$@"; exit 3', 'sh', '{}', '+'],
	['zero', '-exec', '{}', ';'], ['a', '-exec', ';'], ['a', '-exec', 'echo', '+'], ['a', '-exec', 'echo', '{}'],
	['a', '-print', '-exec', 'echo', 'E', '{}', ';'], ['a', '-exec', 'echo', '{}', ';', '-print'],
	['a', '-execdir', 'echo', '{}', ';'], ['a', '-execdir', 'pwd', ';'], ['a', '-execdir', 'echo', '{}', '+'], ['/', '-maxdepth', '0', '-execdir', 'echo', '{}', ';'],
	['.', '-maxdepth', '0', '-execdir', 'echo', '{}', ';'], ['zero', '-execdir', '{}', ';'], ['a', '-execdir', 'echo', '{}', '{}', '+'],
	['a', '-execdir', 'sh', '-c', 'pwd; echo "$@"', 'sh', '{}', '+'], ['a/b', '-depth', '-execdir', 'echo', '{}', '+']);
addo(['a', '-execdir', 'echo', '{}', ';'], { env: { ...E, PATH: '/usr/bin:.:/bin' } });
addo(['a', '-execdir', 'echo', '{}', ';'], { env: { ...E, PATH: 'bin:/usr/bin' } });
addo(['a', '-execdir', 'echo', '{}', ';'], { env: { ...E, PATH: '/usr/bin::/bin' } });
addo(['a', '-maxdepth', '1', '-ok', 'echo', '{}', ';'], { stdin: 'y\nn\nyes\n' });
addo(['a', '-maxdepth', '1', '-okdir', 'echo', '{}', ';'], { stdin: 'Y\nno\n' });
addo(['a', '-ok', 'echo', '{}', ';'], { stdin: '' });
addo(['a', '-ok', 'echo', '{}', '+'], { stdin: '' });
addo(['a', '-maxdepth', '1', '-ok', 'cat', ';'], { stdin: 'y\nsecret input\n' });
// -printf.
const DIRECTIVES = ['%%', '%a', '%b', '%c', '%d', '%D', '%f', '%F', '%g', '%G', '%h', '%H', '%i', '%k', '%l', '%m', '%M', '%n', '%p', '%P',
	'%s', '%S', '%t', '%u', '%U', '%y', '%Y', '%Z', '%B@', '%Bk', '%BT'];
// Reading a directory updates its atime (its ctime is newer), so %a and
// %A only look at files.
for (const d of DIRECTIVES) cases.push({ argv: ['.', ...(/^%a|^%A/.test(d) ? ['-type', 'f'] : []), '-printf', d + '\\n'] });
for (const k of 'ACT') for (const c of 'aAbBcCdDeFgGhHIjklmMnprRsStTuUVwWxXyYzZ+@%Qq')
	cases.push({ argv: ['a', ...(k === 'A' ? ['-type', 'f'] : []), '-printf', '%' + k + c + '|'] });
add(['.', '-printf', '[%-10p][%10p][%.3p][%-5.2f][%5d][%-5d][%05d][%+d][% d][%#o][%#m][%05m][%-6m][%10s][%-10s][%010s]\\n'],
	['a', '-printf', '%10M|%-12u|%8g|%5n|%#5k|%+5b|%.1S|%10.3S|%e|%+e|%-%|%5%\\n'], ['a', '-printf', '%'], ['a', '-printf', '%-'],
	['a', '-printf', '%5'], ['a', '-printf', '%{'], ['a', '-printf', '%[x'], ['a', '-printf', '%(x'], ['a', '-printf', '%A'],
	['a', '-printf', '%T'], ['a', '-printf', '%z %x %Q\\n'], ['a', '-printf', 'x\\'], ['a', '-printf', '\\a\\b\\f\\n\\r\\t\\v\\\\\\q\\0\\101\\1012\\7777|'],
	['a', '-printf', 'stop\\cnever'], ['a', '-printf', '\\c'], ['a', '-printf', '%p\\0'], ['a', '-printf', ''], ['a', '-printf', 'plain'],
	['.', '-printf', '%p %l %Y %y\\n'], ['-L', '.', '-maxdepth', '1', '-printf', '%p %l %Y %y\\n'], ['.', '-printf', '%H|%P|%d\\n'],
	['a/', '-printf', '%H|%P|%h|%f\\n'], ['a//', '-printf', '%H|%P|%h|%f\\n'], ['/', '-maxdepth', '0', '-printf', '%h|%f|%P\\n'],
	['.', '-maxdepth', '0', '-printf', '%h|%f\\n'], ['./', '-maxdepth', '1', '-printf', '%h|%f|%P\\n']);
// Errors and diagnostics.
add(['-version'], ['--version'], ['-help'], ['--help'], ['.', '-version'], ['.', '-maxdepth', '1', '-name', 'x', '-maxdepth', '2'],
	['locked'], ['noexec'], ['.', '-name', 'secret'], ['-depth', 'locked'], ['noexec', '-type', 'f'], ['locked', '-empty'],
	['-L', 'loop1'], ['-L', '.', '-maxdepth', '1', '-name', 'loop*'], ['-L', 'a/b'], ['-L', '.', '-name', 'up'], ['.', '-delete', '-prune']);
addo(['.', '-maxdepth', '1'], { env: { ...E, POSIXLY_CORRECT: '1' } });
addo(['.', '-ls', '-maxdepth', '0'], { env: { ...E, POSIXLY_CORRECT: '1' } });
addo(['a'], { env: { ...E, FIND_BLOCK_SIZE: '1k' } });
addo(['a', '-type', 'f', '-printf', '%t %a %c %TT\\n'], { env: { ...E, TZ: 'America/New_York' } });
addo(['a', '-type', 'f', '-printf', '%t %a %c %T+ %Tz %TZ\\n'], { env: { ...E, TZ: 'EST5EDT' } });
addo(['a', '-printf', '%T+ %Tz\\n'], { env: { ...E, TZ: 'Asia/Kolkata' } });
addo(['.', '-name', latin1('*\xe9*').toString('latin1')], { bytes: true });
addo(['.', '-iname', latin1('HIGH\xc9*').toString('latin1')], { bytes: true });

test('find GNU 4.10.0 C locale byte oracle', async t => {
	t.after(() => { unlock(FIX); fs.rmSync(base, { recursive: true, force: true }); });
	for (const { argv, o } of cases) await t.test(JSON.stringify(argv) + (o ? ' ' + JSON.stringify(o) : ''), () => compare(t, argv, o));
});

// Actions that change the tree run on fresh copies, one per side.
const mutating = [
	['.', '-name', '*.txt', '-delete'], ['.', '-delete'], ['a', '-delete'], ['.', '-type', 'f', '-delete', '-print'],
	['.', '-depth', '-name', 'a', '-prune', '-o', '-delete'], ['.', '-maxdepth', '0', '-delete'], ['./', '-maxdepth', '0', '-delete'],
	['locked', '-delete'], ['.', '-name', 'zero', '-fprint', 'out.txt'], ['a', '-fprint', 'o1', '-fprint0', 'o2', '-fls', 'o3'],
	['a', '-fprintf', 'o1', '%p %s\\n', '-fprintf', 'o1', '%f\\n'], ['a', '-fprint', '/dev/stdout', '-fprint', '/dev/stderr'],
	['a', '-fprint', 'nodir/x'], ['a', '-ignore_readdir_race', '-name', 'one.txt', '-delete', '-exec', 'echo', '{}', ';'],
];
const listing = root => spawnSync('/usr/bin/find', ['.', '-printf', '%p %y %s\\n'], { cwd: root, env: E }).stdout.toString('latin1').split('\n').sort().join('\n')
	+ ['out.txt', 'o1', 'o2', 'o3'].map(n => { try { return n + ':' + fs.readFileSync(join(root, n), 'latin1').replace(/^ *[0-9]+ /gm, ''); } catch { return ''; } }).join('|');

test('find GNU 4.10.0 actions that change files', async t => {
	t.after(() => fs.rmSync(base + '-m', { recursive: true, force: true }));
	for (const argv of mutating) await t.test(JSON.stringify(argv), async () => {
		const g = makeFixture(join(base + '-m', 'g')), p = makeFixture(join(base + '-m', 'p'));
		const want = oracle(argv, { cwd: g });
		const got = await port(argv, { cwd: p });
		unlock(g); unlock(p);
		assert.deepEqual(
			{ stdout: got.stdout.toString('latin1'), stderr: got.stderr.toString('latin1'), status: got.status, tree: listing(p) },
			{ stdout: want.stdout.toString('latin1'), stderr: want.stderr.toString('latin1'), status: want.status, tree: listing(g) });
	});
});
