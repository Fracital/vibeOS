import assert from 'node:assert/strict';
import test from 'node:test';
import {
	EOF, setupStringInStr, setupFileInStr, iGetch, iPeek, iPeek2,
	iGetchAndEatBkslashNl, iPeekAndEatBkslashNl,
	oAddchr, oAddstr, oAddstrWithNul, oResetToEmptyUnquoted, oFreeAndSetNull,
} from '../shell/hush.ts';

const bytes = (s) => new TextEncoder().encode(s);
const file = (s) => {
	const data = bytes(s);
	let at = 0;
	return setupFileInStr({ async getc() { return data[at++] ?? EOF; } });
};

test('string input returns NUL for peek and EOF for get; uses unsigned bytes', async () => {
	const i = setupStringInStr(bytes('a\xff\0tail'));
	assert.equal(await iPeek(i), 97);
	assert.equal(await iPeek2(i), 195);
	assert.equal(await iGetch(i), 97);
	assert.equal(await iGetch(i), 195);
	assert.equal(await iGetch(i), 191);
	assert.equal(await iPeek(i), 0);
	assert.equal(await iGetch(i), EOF);
	assert.equal(i.lastChar, 191);
});

test('file peek buffers two characters including EOF and skips NUL', async () => {
	const i = file('a\0b\0');
	assert.equal(await iPeek(i), 97);
	assert.equal(await iPeek(i), 97);
	assert.equal(await iPeek2(i), 98);
	assert.equal(await iGetch(i), 97);
	assert.equal(await iPeek(i), 98);
	assert.equal(await iPeek2(i), EOF);
	assert.equal(await iGetch(i), 98);
	assert.equal(await iGetch(i), EOF);
	assert.equal(i.lastChar, EOF);
});

test('backslash-newline removed repeatedly; literal backslash retained', async () => {
	for (const input of [setupStringInStr(bytes('\\\n\\\nx\\z')), file('\\\n\\\nx\\z')]) {
		assert.equal(await iPeekAndEatBkslashNl(input), 120);
		assert.equal(await iGetch(input), 120);
		assert.equal(await iGetchAndEatBkslashNl(input), 92);
		assert.equal(await iGetch(input), 122);
		assert.equal(await iGetch(input), EOF);
	}
});

test('getch continuation at EOF and literal final backslash', async () => {
	for (const input of [setupStringInStr(bytes('\\\n\\')), file('\\\n\\')]) {
		assert.equal(await iGetchAndEatBkslashNl(input), 92);
		assert.equal(await iGetchAndEatBkslashNl(input), EOF);
	}
});

test('o_string growth, embedded NUL, reset and free preserve lengths', () => {
	const o = { data: null, length: 0, maxlen: 0, hasQuotedPart: true };
	for (let n = 0; n < 130; n++) oAddchr(o, n);
	assert.equal(o.length, 130);
	assert.equal(o.data[129], 129);
	assert.equal(o.data[130], 0);
	oAddstr(o, bytes('a\0b'));
	oAddstrWithNul(o, bytes('xy'));
	assert.deepEqual([...o.data.slice(130, 135)], [97, 120, 121, 0, 0]);
	assert.equal(o.length, 134);
	oResetToEmptyUnquoted(o);
	assert.equal(o.length, 0);
	assert.equal(o.hasQuotedPart, false);
	assert.equal(o.data[0], 0);
	oFreeAndSetNull(o);
	assert.deepEqual(o, { data: null, length: 0, maxlen: 0, hasQuotedPart: false });
});

import { addTillSingleQuote, addTillSingleQuoteDquoted, addTillDoubleQuote, addTillBackquote } from '../shell/hush.ts';
const dest = () => ({ data: null, length: 0, maxlen: 0, hasQuotedPart: false });
const output = (o) => new TextDecoder().decode(o.data?.subarray(0, o.length));

test('single quote copy does not interpret escapes; quoted copy escapes glob metacharacters', async () => {
	const o = dest();
	assert.equal(await addTillSingleQuote(o, setupStringInStr(bytes("a\\*b'c")), assert.fail), true);
	assert.equal(output(o), 'a\\*b');
	const q = dest();
	assert.equal(await addTillSingleQuoteDquoted(q, setupStringInStr(bytes("a*-b'")), assert.fail), true);
	assert.equal(output(q), 'a\\*\\-b');
});

test('double quote copy and nested backquote preserve required escapes', async () => {
	const o = dest();
	assert.equal(await addTillDoubleQuote(o, setupStringInStr(bytes('a\\"b`echo \\$x`"z')), assert.fail), true);
	assert.equal(output(o), 'a\\"b`echo $x`');
	const q = dest();
	assert.equal(await addTillBackquote(q, setupStringInStr(bytes('a\\q\\"b`')), false, assert.fail), true);
	assert.equal(output(q), 'a\\q\\"b');
});

test('unterminated quote reports the upstream delimiter', async () => {
	for (const [parse, ch] of [[addTillSingleQuote, 39], [addTillDoubleQuote, 34]]) {
		const errors = [];
		assert.equal(await parse(dest(), setupStringInStr(bytes('x')), (c) => errors.push(c)), false);
		assert.deepEqual(errors, [ch]);
	}
});
