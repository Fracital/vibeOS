// Fast regression tests for final-byte names, dependency rewrites and the
// previous-release guard. The production build separately tests estrogen
// and runs the leak gate on the real protected output.
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {comparePrevious, dependencyOrder, finalName, inventory, rewriteReferences, sha256, treeHash, verifyManifest, writeManifest} from './immutable-assets.mjs';

const raw = new Map([
	['entry.aaaaaaaa.js', Buffer.from('new Worker(new URL("/_astro/worker-bbbbbbbb.js", import.meta.url))')],
	['worker-bbbbbbbb.js', Buffer.from('postMessage("hello")')],
]);
assert.deepEqual(dependencyOrder(raw), ['worker-bbbbbbbb.js', 'entry.aaaaaaaa.js']);
const protectedWorker = Buffer.from('protected worker');
const name = finalName('worker-bbbbbbbb.js', protectedWorker);
assert.equal(name, 'worker.' + sha256(protectedWorker) + '.js');
const renamed = new Map([['worker-bbbbbbbb.js', name]]);
assert.ok(rewriteReferences('entry.aaaaaaaa.js', raw.get('entry.aaaaaaaa.js'), renamed).includes(name));
assert.ok(rewriteReferences('index.html', Buffer.from('<script src="/_astro/worker-bbbbbbbb.js"></script>'), renamed).includes(name));
assert.ok(rewriteReferences('manifest.json', Buffer.from('{"worker":"worker-bbbbbbbb.js"}'), renamed).includes(name));
assert.throws(() => rewriteReferences('data.wasm', Buffer.from('worker-bbbbbbbb.js'), renamed), /binary/);
assert.throws(() => dependencyOrder(new Map([
	['a.aaaaaaaa.js', Buffer.from('b.bbbbbbbb.js')],
	['b.bbbbbbbb.js', Buffer.from('a.aaaaaaaa.js')],
])), /Cyclic/);

const root = mkdtempSync(join(tmpdir(), 'vibeos-immutable-test-'));
try {
	const astro = join(root, '_astro');
	mkdirSync(astro);
	const worker = join(astro, name);
	writeFileSync(worker, protectedWorker);
	const session = join(root, 'native/session');
	mkdirSync(session, {recursive: true});
	const payload = Buffer.from('protected native');
	writeFileSync(join(session, 'loader.js'), payload);
	writeFileSync(join(session, 'manifest.json'), JSON.stringify({files: [{path: 'loader.js', bytes: payload.length, sha256: sha256(payload)}]}));
	const nativeDigest = treeHash(session);
	const version = nativeDigest.slice(0,16);
	const versioned = join(root, 'native/v', version);
	mkdirSync(versioned, {recursive: true});
	for(const file of ['loader.js','manifest.json'])writeFileSync(join(versioned,file),readFileSync(join(session,file)));
	writeFileSync(join(root, 'native/session.json'), JSON.stringify({base: '/native/v/' + version + '/'}));
	writeManifest(root);
	const first = verifyManifest(root);
	assert.equal(first.files['native/v/' + version + '/'], nativeDigest);
	assert.deepEqual(verifyManifest(root, first), first);
	assert.throws(() => comparePrevious(first, {version:1, files:{['_astro/' + name]:'0'.repeat(64)}}), /reused/);
	assert.throws(() => comparePrevious(first, {version:1, files:{['native/v/' + version + '/']:'0'.repeat(64)}}), /reused/);
	writeFileSync(worker, 'tampered');
	assert.throws(() => inventory(root), /Final bytes/);
	writeFileSync(worker, protectedWorker);
	writeFileSync(join(versioned, 'loader.js'), 'tampered');
	assert.throws(() => inventory(root), /Versioned native copy/);
	writeFileSync(join(versioned, 'loader.js'), payload);
	writeFileSync(join(root, 'native/session.json'), JSON.stringify({base: '/native/v/' + '0'.repeat(16) + '/'}));
	assert.throws(() => inventory(root), /Native pointer/);
} finally {
	rmSync(root, {recursive: true, force: true});
}
console.log('PASS immutable asset regression tests');
