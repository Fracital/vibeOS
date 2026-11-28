// Regenerate tests/regex-oracle.json from host GLib. The wasm appfinder links
// GLib 2.86.0 with PCRE2 10.44, so run the oracle against a PCRE2 10.44
// shared library (glib/subprojects/pcre2-10.44 built with cmake):
//   gcc -O1 -o regex-oracle tests/regex-oracle.c $(pkg-config --cflags --libs glib-2.0)
//   LD_LIBRARY_PATH=<pcre2-10.44 build> node tests/regex-oracle.mjs ./regex-oracle
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { corpus, excluded } = require('./regex-corpus.cjs');
const cases = corpus().filter(([pattern, text]) => !excluded(pattern, text));
const input = Buffer.concat(cases.flatMap(c => c.map(f => Buffer.concat([Buffer.from(f, 'utf8'), Buffer.from([0])]))));
const run = spawnSync(process.argv[2], { input, maxBuffer: 1 << 28 });
if (run.status !== 0) throw Error('oracle failed: ' + run.stderr);
const lines = run.stdout.toString('utf8').trim().split('\n').map(line => JSON.parse(line));
if (lines.length !== cases.length) throw Error('oracle answered ' + lines.length + ' of ' + cases.length);
// 0: g_regex_new failed, 1: no match, else [fetch_pos groups, expansion or
// null when g_match_info_expand_references failed].
const results = lines.map(w => !w.compile ? 0 : !w.match ? 1 : [w.groups, w.eerr !== undefined ? null : w.expand]);
writeFileSync(new URL('./regex-oracle.json', import.meta.url), JSON.stringify({
	oracle: process.env.ORACLE_LABEL ?? 'host GLib 2.84.4 gregex.c with PCRE2 10.44',
	cases: cases.length,
	results,
}) + '\n');
console.log('wrote', cases.length, 'cases');
