// Cross-check the uninstrumented and instrumented bridges or a rebuild.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const [expectedPath, actualPath] = process.argv.slice(2);
if (!expectedPath || !actualPath) throw Error('EXPECTED.json ACTUAL.json');
const expected = JSON.parse(readFileSync(expectedPath));
const actual = JSON.parse(readFileSync(actualPath));
const {wasmSha256: expectedWasm, ...expectedSource} = expected.provenance;
const {wasmSha256: actualWasm, ...actualSource} = actual.provenance;
assert.deepEqual(actualSource, expectedSource, 'bridge and guest font provenance');
assert.deepEqual(actual.records, expected.records, 'text inputs, metrics and draw hashes');
assert.deepEqual(actual.paths, expected.paths, 'Cairo path inputs and draw hashes');
console.log(actual.records.length + ' exact text cases and ' + actual.paths.length + ' exact path cases');
if (actualWasm !== expectedWasm) console.log('Different module SHA-256; all recorded outputs identical');
