import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {LineInput, LineEditor, sizeFromHistfilesize} from '../libbb/lineedit.ts';

const enc = new TextEncoder(), dec = new TextDecoder();
const bytes = s => enc.encode(s);
const fixture = JSON.parse(readFileSync(new URL('./wasm-lineedit-reference.json', import.meta.url), 'utf8'));
function run(state, keys, width = 80) {
	const chunks = [];
	const editor = new LineEditor(state, width, bytes('~ $ '), bytes('~ $ '), 4,
		(fd, b) => chunks.push([fd, ...b]));
	editor.putPromptCustom(true);
	let result;
	for (const key of keys) result = editor.key(key);
	return {editor, result, output: dec.decode(Uint8Array.from(chunks.flatMap(c => c.slice(1))))};
}
const chars = s => [...bytes(s)];

test('decoded history and cursor keys reproduce captured BusyBox wasm editor bytes', () => {
	const state = new LineInput();
	const cases = [
		[[...chars('echo one'), 13], 'echo one\n'],
		[[...chars('echo two'), 13], 'echo two\n'],
		[['up', 'up', 13], 'echo one\n'],
		[[...chars('echo ac'), 'left', 98, 'right', 'home', 'end', 13], 'echo abc\n'],
		[[18, ...chars('echo two'), 13], 'echo two\n'],
	];
	let output = '';
	for (const [keys, command] of cases) {
		const r = run(state, keys);
		assert.equal(dec.decode(r.result), command);
		// Terminal ONLCR maps LF to CRLF. Command output is from echo,
		// not claimed to be provided by the editor.
		output += r.output.replace(/(?<!\r)\n/g, '\r\n');
		output += command.slice(5).replace('\n', '\r\n');
	}
	output += '~ $ ';
	assert.equal(output, fixture.pty.output);
});

test('draft survives previous/next history navigation and consecutive duplicates are suppressed', () => {
	const state = new LineInput();
	run(state, [...chars('one'), 13]);
	run(state, [...chars('two'), 13]);
	run(state, [...chars('two'), 13]);
	assert.equal(state.cntHistory, 2);
	const r = run(state, [...chars('draft'), 'up', 'down', 13]);
	assert.equal(dec.decode(r.result), 'draft\n');
});

test('history size clamp and eviction follow upstream', () => {
	assert.equal(sizeFromHistfilesize(), 255);
	assert.equal(sizeFromHistfilesize('0'), 1);
	assert.equal(sizeFromHistfilesize('300'), 255);
	const state = new LineInput();
	state.maxHistory = sizeFromHistfilesize('2');
	for (const s of ['one','two','three']) run(state, [...chars(s),13]);
	assert.deepEqual(state.history.map(b => dec.decode(b)), ['two','three']);
});

test('cursor wraps backwards and emits terminal motion', () => {
	const r = run(new LineInput(), [...chars('abcde'), 'home'], 8);
	assert.equal(r.editor.cursor, 0);
	assert.equal(r.editor.x, 4);
	assert.equal(r.editor.y, 0);
	assert.equal(r.output, '~ $ abcd\r\ne\r\x1b[1A\x1b[4C');
});

import {ReadKeyBuffer, KEYCODE} from '../libbb/read_key.ts';
test('actual captured raw PTY input passes through read_key and line editor', async () => {
	const data = bytes(fixture.pty.input);
	let at = 0;
	const read = async () => at < data.length ? {byte: data[at++]} : {eof: true};
	const reader = new ReadKeyBuffer();
	const state = new LineInput();
	const commands = [];
	while (at < data.length) {
		const editor = new LineEditor(state, 80, bytes('~ $ '), bytes('~ $ '), 4, () => {});
		editor.putPromptCustom(true);
		for (;;) {
			const {key} = await reader.readKey(read, -1);
			assert.notEqual(key, -1);
			const line = editor.key(key);
			if (line) { commands.push(dec.decode(line)); break; }
		}
	}
	assert.deepEqual(commands, ['echo one\n','echo two\n','echo one\n','echo abc\n','echo two\n']);
});

test('read_key handles SS3, CSI and one-byte continuation; does not read past Enter', async () => {
	const reader = new ReadKeyBuffer();
	const data = bytes('\x1bOA\x1b[D\x1b[1~\x1bOF\nchild input\n');
	let at = 0;
	const timeouts = [];
	const read = async timeout => {timeouts.push(timeout); return {byte: data[at++]};};
	const keys = [];
	for (let i = 0; i < 5; i++) keys.push((await reader.readKey(read,-1)).key);
	assert.deepEqual(keys,[KEYCODE.up,KEYCODE.left,KEYCODE.home,KEYCODE.end,10]);
	assert.equal(dec.decode(data.subarray(at)), 'child input\n');
	assert.ok(timeouts.includes(50));
});

test('read_key timeout preserves single unknown Alt byte for next call', async () => {
	const reader = new ReadKeyBuffer();
	const data = [27,120];
	const read = async () => data.length ? {byte:data.shift()} : {errno:11};
	assert.equal((await reader.readKey(read,-1)).key,27);
	assert.equal((await reader.readKey(read,-1)).key,120);
	assert.deepEqual(await reader.readKey(read,0),{key:-1,errno:11});
});
