// Byte-for-byte differential of the JS BusyBox against busybox.wasm: every
// corpus in tests/differential/corpus runs under each artifact's own kernel
// with the JS image swapped in, and stdout, stderr and the wait status of
// each case must equal the reference recorded from busybox.wasm
// (tests/differential/ref/CORPUS.ARTIFACT.json). An artifact that is not
// on this host is skipped; a native-current whose busybox.wasm changed is
// skipped until re-recorded. BUSYBOX_DIFF_RECORD=1 records the references
// from two separate wasm runs and fails on any difference between them.
// BUSYBOX_DIFF_ONLY=name limits the run to one corpus.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { runCorpus, loadCorpus, artifacts, show } from './differential/harness.mjs';

const here = new URL('./differential/', import.meta.url).pathname;
const record = process.env.BUSYBOX_DIFF_RECORD === '1';
const only = process.env.BUSYBOX_DIFF_ONLY;
const corpora = readdirSync(join(here, 'corpus')).filter((f) => f.endsWith('.json')).sort()
	.filter((f) => !only || f === only + '.json');
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

for (const a of artifacts) {
	const present = existsSync(join(a.root, 'busybox.wasm'));
	for (const file of corpora) {
		const name = file.replace(/\.json$/, '');
		test(`differential ${name} on ${a.name}`, { skip: present ? false : `${a.root} not present`, timeout: 600000 }, async (t) => {
			const corpus = loadCorpus(join(here, 'corpus', file));
			const wasm = sha(join(a.root, 'busybox.wasm'));
			const refFile = join(here, 'ref', `${name}.${a.name}.json`);
			if (record) {
				const one = await runCorpus(a.root, 'wasm', corpus);
				const two = await runCorpus(a.root, 'wasm', corpus);
				one.forEach((r, i) => assert.deepEqual(two[i], r, `nondeterministic case ${i}: ${show(r)} vs ${show(two[i])}`));
				mkdirSync(join(here, 'ref'), { recursive: true });
				writeFileSync(refFile, JSON.stringify({ wasmSha256: wasm, results: one }) + '\n');
				return;
			}
			assert.ok(existsSync(refFile), `no reference ${refFile}; run with BUSYBOX_DIFF_RECORD=1`);
			const ref = JSON.parse(readFileSync(refFile, 'utf8'));
			if (ref.wasmSha256 !== wasm) {
				assert.equal(a.name, 'native-current', `${a.name} busybox.wasm changed: ${wasm}`);
				t.skip(`native-current busybox.wasm is ${wasm}, reference has ${ref.wasmSha256}`);
				return;
			}
			const got = await runCorpus(a.root, 'js', corpus);
			const bad = [];
			got.forEach((r, i) => {
				try {
					assert.deepEqual(r, ref.results[i]);
				} catch {
					bad.push(`case ${i}\n  want ${show(ref.results[i])}\n  got  ${show(r)}`);
				}
			});
			t.diagnostic(`${got.length - bad.length}/${got.length} cases equal`);
			assert.equal(bad.length, 0, bad.join('\n'));
		});
	}
}
