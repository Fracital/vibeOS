import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm, stat, readlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
	if (/^\.\/(canonicalize|relpath|common)$/.test(specifier)) return next(specifier + '.ts', context);
	return next(specifier, context);
} });
const { main } = await import('./realpath.ts');

test('realpath GNU 9.7 C locale byte oracle', async t => {
	const cwd = await mkdtemp(join(tmpdir(), 'vibeos-realpath-'));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	await mkdir(join(cwd, 'a', 'b'), { recursive: true });
	await mkdir(join(cwd, 'c'));
	await writeFile(join(cwd, 'a', 'file'), 'x');
	await symlink('a/b', join(cwd, 'link'));
	await symlink('absent', join(cwd, 'dangling'));
	await symlink('loop2', join(cwd, 'loop1'));
	await symlink('loop1', join(cwd, 'loop2'));
	await symlink(join(cwd, 'a', 'file'), join(cwd, 'absolute'));
	const fs = { cwd, readlink, stat: async p => {
		const st = await stat(p);
		return { isDirectory: st.isDirectory(), dev: st.dev, ino: st.ino };
	} };
	const cases = [[], ['--help'], ['--version'], ['--bogus'], ['-Z'], ['--relative-to'], ['--relative'],
		['--quiet=x'], ['--'], [''], ['.'], ['..'], ['a/b/../file'], ['a/new'], ['missing/child'],
		['a/file/child'], ['a/file/'], ['a/file/..'], ['a/file/.'], ['a/new/'], ['-e', 'a/new'],
		['-m', 'missing/child'], ['-m', 'a/file/child'], ['link/..'], ['-L', 'link/..'], ['-s', 'link/..'],
		['-P', 'link/..'], ['-L', 'link'], ['-s', 'link'], ['dangling'], ['-e', 'dangling'],
		['loop1'], ['-m', 'loop1'], ['absolute'], ['-z', 'a', 'link', 'missing/child'],
		['-q', 'missing/child'], ['--relative-to=a', 'a/b', 'c', 'a'], ['--relative-base=a', 'a/b', 'c'],
		['--relative-to=c', '--relative-base=a', 'a/b', 'c'], ['--relative-to=a/b', '--relative-base=a', 'a', 'c'],
		['-e', '--relative-to=a/file', 'c'], ['-m', '--relative-to=not/real', 'a'], ['a', '-z'],
		['--canon', 'a'], ['--canonicalize-e', 'a'], ['-mPz', 'missing/child'], ['-Ls', 'link/..'],
		['--', '-foo'], ['-e', 'missing file'], ['-e', "missing'file"], ['//'], ['-e', '/']];
	for (const argv of cases) await t.test(JSON.stringify(argv), async () => {
		const oracle = spawnSync('realpath', argv, { cwd, env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' } });
		const actual = await main(argv, fs);
		assert.deepEqual({ stdout: Buffer.from(actual.stdout), stderr: Buffer.from(actual.stderr), status: actual.status },
			{ stdout: oracle.stdout, stderr: oracle.stderr, status: oracle.status });
	});
});
