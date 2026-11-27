import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
registerHooks({ resolve(specifier, context, next) {
	if (/^\.\/(nproc-lib|common)$/.test(specifier)) return next(specifier + '.ts', context);
	return next(specifier, context);
} });
const { main } = await import('./nproc.ts');
const getconf = name => Number(spawnSync('getconf', [name], { encoding: 'utf8' }).stdout.trim());
const counts = { affinity: async () => availableParallelism(), online: async () => getconf('_NPROCESSORS_ONLN'), configured: async () => getconf('_NPROCESSORS_CONF') };

test('nproc GNU 9.7 C locale byte oracle', async t => {
	const cases = [[], ['--help'], ['--version'], ['--all'], ['--all', '--ignore=2'], ['--ignore', '2'], ['--i=2'],
		['--ignore=0'], ['--ignore=18446744073709551615'], ['--ignore=184467440737095516160'], ['--ignore=+2'], ['--ignore= 2'],
		['--ignore=2 '], ['--ignore=-0'], ['--ignore=-2'], ['--ignore=2k'], ['--ignore='], ['--ignore'], ['--all=1'],
		['-a'], ['--nope'], ['foo'], ['foo bar'], ['--', '--all'], ['foo', '--help'], ['--ignore=2', '--ignore=3']];
	for (const argv of cases) await t.test(JSON.stringify(argv), async () => {
		const env = { LC_ALL: 'C', PATH: '/usr/bin:/bin' };
		const oracle = spawnSync('nproc', argv, { env });
		const actual = await main(argv, counts, env);
		assert.deepEqual({ stdout: Buffer.from(actual.stdout), stderr: Buffer.from(actual.stderr), status: actual.status },
			{ stdout: oracle.stdout, stderr: oracle.stderr, status: oracle.status });
	});
	for (const env of [{ OMP_NUM_THREADS: '4' }, { OMP_NUM_THREADS: '2,3' }, { OMP_NUM_THREADS: ' 2 ' },
		{ OMP_NUM_THREADS: '0' }, { OMP_NUM_THREADS: '-2' }, { OMP_NUM_THREADS: '2x' }, { OMP_NUM_THREADS: '3,garbage' },
		{ OMP_NUM_THREADS: '18446744073709551616' }, { OMP_THREAD_LIMIT: '2' }, { OMP_THREAD_LIMIT: '1' },
		{ OMP_NUM_THREADS: '16', OMP_THREAD_LIMIT: '3' }, { OMP_NUM_THREADS: '1', OMP_THREAD_LIMIT: '4' },
		{ OMP_THREAD_LIMIT: '0' }, { OMP_THREAD_LIMIT: 'foo' }]) {
		for (const argv of [[], ['--all'], ['--ignore=2']]) await t.test(JSON.stringify([env, argv]), async () => {
			const oracle = spawnSync('nproc', argv, { env: { LC_ALL: 'C', PATH: '/usr/bin:/bin', ...env } });
			const actual = await main(argv, counts, env);
			assert.deepEqual({ stdout: Buffer.from(actual.stdout), stderr: Buffer.from(actual.stderr), status: actual.status },
				{ stdout: oracle.stdout, stderr: oracle.stderr, status: oracle.status });
		});
	}
});
