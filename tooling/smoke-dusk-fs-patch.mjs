// Validate the pinned Dusk staging patch that injects the vibeOS guest
// filesystem backend, and that it fails closed on unknown upstream code.
// Node only: no browser storage or guest files are touched.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { patchDuskBackend } from './patch-dusk-backend.mjs';
import { patchDuskShell } from './patch-dusk-shell.mjs';

const original = readFileSync('node_modules/@nightnetwork/dusk/lib/duskjs.js', 'utf8');
const staged = readFileSync('public/dusk/duskjs.js', 'utf8');
const expected = patchDuskBackend(original);
assert.equal(staged, patchDuskShell(expected.patched).patched, 'Staged Dusk differs from the pinned backend and shell patches');
assert.notEqual(expected.upstreamSha256, expected.patchedSha256);
console.log('PASS staged duskjs.js matches the pinned backend and shell patches');

const syntax = spawnSync(process.execPath, ['--check', 'public/dusk/duskjs.js'], { encoding: 'utf8' });
assert.equal(syntax.status, 0, 'Staged Dusk entry module syntax is invalid: ' + syntax.stderr);
console.log('PASS staged duskjs.js parses');

assert.throws(() => patchDuskBackend(original + ' '), /fingerprint mismatch/);
console.log('PASS unknown upstream bundle is refused');

const line = expected.patched.split('\n').find((text) => text.includes('const persistent = '));
assert.ok(line, 'Persistent backend selection is missing');
const select = new Function(
	'options',
	'createMemoryBackend',
	'createTfsBackend',
	'return (async () => {' + line + ' return persistent; })();'
);
const memory = { kind: 'memory' };
const tfs = { kind: 'tfs' };
const custom = { kind: 'custom' };
const pick = (options) =>
	select(
		options,
		() => memory,
		async () => tfs
	);
assert.equal(await pick({ fs: custom }), custom);
assert.equal(await pick({ fs: 'memory' }), memory);
assert.equal(await pick({ fs: 'tfs' }), tfs);
assert.equal(await pick(undefined), tfs);
assert.equal(await pick({ fs: null }), tfs);
console.log('PASS injected backend object wins and string choices are unchanged');
