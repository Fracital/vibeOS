import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { yamlParserInitialize, yamlParserParse, yamlParserSetInputString } from '../../libyaml/parser.ts';

// Event streams of the vendored libyaml 0.2.5 (yaml_parser_parse over a FILE,
// host build of .parity/xfdesktop-wasm/src/yaml-0.2.5), one line per event
// or the parser error with its marks.
const cases = JSON.parse(readFileSync('src/xfce/xfdesktop/fixtures/libyaml-parser-oracle.json', 'utf8'));

const hex = b => b === null ? ' NULL' : ' ' + (b.length ? Buffer.from(b).toString('hex') : '-');
const cstr = b => {
	if (b === null) return ' NULL';
	const n = b.indexOf(0);
	return hex(n < 0 ? b : b.subarray(0, n));
};
const mark = m => ` ${m.index}:${m.line}:${m.column}`;

function events(bytes) {
	const parser = yamlParserInitialize();
	yamlParserSetInputString(parser, bytes);
	const lines = [];
	for (let i = 0; i < 100000; i++) {
		const e = yamlParserParse(parser);
		if (!e) {
			lines.push(`ERROR ${parser.error} ${parser.problem ?? 'NULL'} ${parser.problemOffset} ${parser.problemValue}${mark(parser.problemMark)} ${parser.context ?? 'NULL'}${mark(parser.contextMark)}`);
			break;
		}
		let s = `${e.type}${mark(e.startMark)}${mark(e.endMark)}`;
		if (e.type === 1) s += ` ${e.encoding}`;
		else if (e.type === 3) {
			if (e.versionDirective) s += ` v${e.versionDirective.major}.${e.versionDirective.minor}`;
			for (const t of e.tagDirectives) s += cstr(t.handle) + cstr(t.prefix);
			s += ` i${e.implicit ? 1 : 0}`;
		} else if (e.type === 4) s += ` i${e.implicit ? 1 : 0}`;
		else if (e.type === 5) s += cstr(e.anchor);
		else if (e.type === 6) s += cstr(e.anchor) + cstr(e.tag) + hex(e.value) + ` ${e.plainImplicit ? 1 : 0} ${e.quotedImplicit ? 1 : 0} ${e.style}`;
		else if (e.type === 7 || e.type === 9) s += cstr(e.anchor) + cstr(e.tag) + ` ${e.implicit ? 1 : 0} ${e.style}`;
		lines.push(s);
		if (e.type === 2 || e.type === 0) break;
	}
	return lines.join('\n') + '\n';
}

for (const [i, { name, input, expected }] of cases.entries()) {
	const bytes = new Uint8Array(Buffer.from(input, 'base64'));
	test(`libyaml events match the C parser: ${name ?? JSON.stringify(Buffer.from(bytes).toString()).slice(0, 60)} (${i})`, () => {
		assert.equal(events(bytes), expected);
	});
}

test('a reader error past the first 16384-byte chunk surfaces after earlier events', () => {
	const text = Array.from({ length: 2000 }, (_, i) => `k${i}: v${i}\n`).join('');
	const bytes = new Uint8Array(Buffer.from(text));
	bytes[20000] = 0xff;
	const out = events(bytes).trim().split('\n');
	assert.ok(out.length > 100);
	assert.match(out.at(-1), /^ERROR 2 invalid leading UTF-8 octet 20000 255 /);
});
