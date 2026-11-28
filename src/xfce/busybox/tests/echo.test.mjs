// echo's escape handling (libbb/process_escape_sequence.c) in isolation.
// echo itself runs in the differential corpus (tests/differential/corpus/
// dispatch.json) under the real kernel; the 12 cases captured from the
// ref-aefc3ef busybox.wasm in Chromium (wasm-echo-reference.json) are part
// of that corpus, which this test checks.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { bb_process_escape_sequence, strcpy_and_process_escape_sequences } from '../libbb/process_escape_sequence.ts';

test('an invalid escape leaves the pointer where it was', () => {
	assert.deepEqual(bb_process_escape_sequence('x!', 0), { c: 92, ptr: 0 });
	assert.deepEqual(bb_process_escape_sequence('q', 0), { c: 92, ptr: 0 });
	assert.deepEqual(bb_process_escape_sequence('', 0), { c: 92, ptr: 0 });
});

test('octal, hex and one-letter escapes', () => {
	assert.deepEqual(bb_process_escape_sequence('101x', 0), { c: 65, ptr: 3 });
	assert.deepEqual(bb_process_escape_sequence('400', 0), { c: 32, ptr: 2 });
	assert.deepEqual(bb_process_escape_sequence('xFFz', 0), { c: 255, ptr: 3 });
	assert.deepEqual(bb_process_escape_sequence('x4G', 0), { c: 4, ptr: 2 });
	assert.deepEqual(bb_process_escape_sequence('e', 0), { c: 27, ptr: 1 });
	assert.deepEqual(bb_process_escape_sequence('\\', 0), { c: 92, ptr: 1 });
	assert.equal(strcpy_and_process_escape_sequences('a\\tb\\101\\'), 'a\tbA\\');
});

test('the browser-captured echo cases are in the differential corpus', async () => {
	const fixture = JSON.parse(await readFile(new URL('wasm-echo-reference.json', import.meta.url), 'utf8'));
	const corpus = JSON.parse(await readFile(new URL('differential/corpus/dispatch.json', import.meta.url), 'utf8'));
	const have = new Set(corpus.cases.map((c) => JSON.stringify(c.argv)));
	for (const row of fixture.cases) assert.ok(have.has(JSON.stringify(['echo', ...row.args])), JSON.stringify(row.args));
});
