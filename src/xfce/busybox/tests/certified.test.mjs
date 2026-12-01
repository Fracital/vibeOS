// The applets certified.ts sends to the JS image: each has a ported main and
// cases in a differential corpus, and the session kernel's programImages
// routing (wasm/xfce/session-wasm/www/proc-kernel.mjs) runs exactly those
// applets with the JS image and every other applet, sh included, with
// busybox.wasm, under the worktree's kernel and native-current's programs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { certifiedApplets } from '../certified.ts';
import { applet_names } from '../applets/applet_tables.ts';
import { applet_main } from '../applets/applets.ts';
import { startKernel } from './oracle/node-kernel.mjs';
import { artifacts, HOME, ENV } from './differential/harness.mjs';

const here = new URL('./', import.meta.url).pathname;
const kernelDir = new URL('../../../../wasm/xfce/session-wasm/www/', import.meta.url).pathname;
const image = new URL('../busybox.ts', import.meta.url).pathname;

// the applet a corpus case runs, as appletlib.c finds it
const appletOf = (argv) => {
	const base = (s) => s.slice(s.lastIndexOf('/') + 1);
	const first = base(argv[0]);
	return first === 'busybox' ? (argv[1] == null || argv[1].startsWith('-') ? 'busybox' : base(argv[1])) : first;
};

test('every certified applet is ported and has corpus cases', () => {
	const corpora = readdirSync(join(here, 'differential/corpus')).filter((f) => f.endsWith('.json'));
	const covered = new Set();
	for (const f of corpora) {
		for (const c of JSON.parse(readFileSync(join(here, 'differential/corpus', f), 'utf8')).cases) covered.add(appletOf(c.argv));
	}
	assert.equal(new Set(certifiedApplets).size, certifiedApplets.length, 'duplicate certified applet');
	for (const name of certifiedApplets) {
		if (name !== 'busybox') {
			const i = applet_names.indexOf(name);
			assert.ok(i >= 0, `${name} is not a configured applet`);
			assert.ok(applet_main[i], `${name} has no ported main`);
		}
		assert.ok(covered.has(name), `${name} has no differential corpus case`);
	}
});

const current = artifacts.find((a) => a.name === 'native-current');
test('the kernel runs certified applets with the JS image and the rest with busybox.wasm', {
	skip: existsSync(join(current.root, 'busybox.wasm')) ? false : `${current.root} not present`, timeout: 120000,
}, async () => {
	const k = await startKernel(current.root, {
		home: HOME, kernelDir,
		programs: { 'busybox-js': { script: 'busybox-js.ts', factory: 'create_busybox_js', display: false, runtime: 'js' } },
		extra: { 'busybox-js.ts': image },
		programImages: { busybox: { program: 'busybox-js', applets: [...certifiedApplets] } },
	});
	const text = (b) => Buffer.from(b).toString('latin1');
	const runtimeOf = (out) => /VibeosRuntime:\t(\w+)/.exec(text(out))?.[1] ?? null;
	const run = (argv) => k.run({ argv, env: ENV, cwd: HOME, input: null, timeout: 20000 });
	try {
		const cases = [
			[['cat', '/proc/self/status'], 'js'],
			[['busybox', 'cat', '/proc/self/status'], 'js'],
			[['/bin/busybox', '/bin/cat', '/proc/self/status'], 'js'],
			[['-cat', '/proc/self/status'], 'js'],
			// sh is not ported: the shell itself reads its own status
			[['sh', '-c', 'while read -r l; do echo "$l"; done </proc/self/status'], 'wasm'],
			[['busybox', 'sh', '-c', 'while read -r l; do echo "$l"; done </proc/self/status'], 'wasm'],
			// a child of the wasm shell is routed again at its exec
			[['sh', '-c', 'cat /proc/self/status; true'], 'js'],
		];
		for (const [argv, want] of cases) {
			const r = await run(argv);
			assert.equal(r.status, 0, `${argv.join(' ')}: status ${r.status} ${text(r.stderr)}`);
			assert.match(text(r.stdout), /^Name:\tbusybox\n/, `${argv.join(' ')} keeps the program name`);
			assert.equal(runtimeOf(r.stdout), want, argv.join(' '));
		}
		// expr is ported but not certified: its ':' needs the regex the JS
		// image lacks, and busybox.wasm answers it
		const expr = await run(['busybox', 'expr', 'abc', ':', 'a.']);
		assert.deepEqual([expr.status, text(expr.stdout), text(expr.stderr)], [0, '2\n', '']);
	} finally {
		await k.stop();
	}
});
