// vte.cc behaviors the app uses that the VteTerminal oracle cannot drive
// (clipboard formats, the PTY, the keyboard), checked against the upstream
// source semantics. Run like terminal-oracle.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const ts = process.execArgv.includes('--experimental-transform-types');
const src = ts ? new URL('./', import.meta.url).href : new URL('../../../../.parity/terminal-oracle/js/', import.meta.url).href;
const ext = ts ? '.ts' : '.js';
const { Terminal } = await import(src + 'vte' + ext);
const { Command } = await import(src + 'parser-seq' + ext);
const { TerminalKeyboard } = await import(src + 'keyboard' + ext);
const { vteRegexNewForMatch, vteRegexNewForSearch, pcre2Compile, pcre2Match } = await import(src + 'regex' + ext);
const enc = new TextEncoder(), dec = new TextDecoder();

test('every active parser-cmd.hh command has a vteseq.cc handler, so pendingCommands stays empty', () => {
	const t = new Terminal(10, 3);
	for (let c = 0; c < Command.ACK; c++)
		assert.equal(typeof t.sequences[Command[c]], 'function', Command[c]);
	t.feed(enc.encode('\x1b[?1049h\x1b[1;2r\x1b[5n\x1b]2;x\x07\x1bP$qm\x1b\\\x1b[>c\x1b[4h\x1b#8\x1b[3 q\x1b[18t'));
	assert.equal(t.pendingCommands.size, 0);
});
test('widget_copy and vte_terminal_copy_clipboard_format give text or HTML of the selection', () => {
	const t = new Terminal(20, 3);
	t.feed(enc.encode('\x1b[1;31mred\x1b[0m <b>\r\nnext'));
	t.selectAll();
	// select_all ends at (next, 0): the last row keeps its newline
	assert.equal(t.copyClipboardFormat('text'), 'red <b>\nnext\n');
	assert.equal(t.copyClipboardFormat('html'), '<pre><font color="#C00000"><b>red</b></font> &lt;b&gt;\nnext\n</pre>');
	assert.equal(t.getHasSelection(), true);
	t.unselectAll();
	assert.equal(t.getHasSelection(), false);
	assert.equal(t.getTextSelected('html'), '<pre></pre>');
});
test('feed_child sends text even without a PTY; feed_child_binary needs one; input-enabled gates both', () => {
	const sent = [];
	const t = new Terminal(10, 3, 10, { send: b => sent.push(dec.decode(b)) });
	t.feedChild('ls\r');
	t.feedChildBinary(enc.encode('\x00x'));
	t.hasPty = true;
	t.feedChildBinary(enc.encode('\x00y'));
	t.setInputEnabled(false);
	t.feedChild('no');
	t.feedChildBinary(enc.encode('no'));
	assert.deepEqual(sent, ['ls\r', '\x00y']);
});
test('backspace and delete bindings follow vte_terminal_set_backspace_binding and set_delete_binding', () => {
	const sent = [];
	const t = new Terminal(10, 3, 10, { send: b => sent.push(dec.decode(b)) });
	const k = new TerminalKeyboard(t, { clipboard: { readText: async () => '', writeText: async () => {} }, ttyErase: () => 0x7f });
	const key = (key, extra = {}) => k.keyPress({ key, code: '', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, isComposing: false, location: 0, ...extra });
	for (const b of [0, 1, 2, 3, 4]) { t.setBackspaceBinding(b); key('Backspace'); }
	for (const b of [0, 1, 2, 3, 4]) { t.setDeleteBinding(b); key('Delete'); }
	t.setBackspaceBinding(1); key('Backspace', { ctrlKey: true });
	assert.deepEqual(sent, ['\x7f', '\x08', '\x7f', '\x1b[3~', '\x7f', '\x1b[3~', '\x08', '\x7f', '\x1b[3~', '\x7f', '\x7f']);
});
test('scroll_to_previous_prompt and scroll_to_next_prompt stop at OSC 133 prompt rows', () => {
	const t = new Terminal(10, 3, 50);
	t.realized = true;
	for (let i = 0; i < 6; i++) t.feed(enc.encode(`\x1b]133;A\x07$ \x1b]133;B\x07cmd${i}\r\nout\r\n`));
	const bottom = t.screen.insertDelta;
	t.scrollToPreviousPrompt();
	assert.ok(t.screen.scrollDelta < bottom);
	assert.ok(t.screen.rowData.containsPromptBeginning(t.screen.scrollDelta));
	t.scrollToNextPrompt();
	assert.equal(t.screen.scrollDelta, bottom);
});
test('set_encoding switches TextDecoder and rejects unknown charsets; enable-sixel does nothing in VTE 0.76.6', () => {
	let changes = 0;
	const t = new Terminal(20, 4, 10, { encodingChanged: () => changes++ });
	assert.equal(t.getEncoding(), 'UTF-8');
	assert.deepEqual(t.setEncoding('UTF-8'), { ok: true });
	assert.equal(changes, 1);

	// ISO-8859-1: 0xE9 = 'é', 0xDF = 'ß'
	assert.deepEqual(t.setEncoding('ISO-8859-1'), { ok: true });
	assert.equal(t.getEncoding(), 'ISO-8859-1');
	t.feed(new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x20, 0xdf]));
	assert.equal(t.getText(0, 0, 0, 10, false, false).trim(), 'café ß');

	// CP866: 0x8F 0xE0 0xA8 0xA2 0xA5 0xE2 = "Привет"
	assert.deepEqual(t.setEncoding('CP866'), { ok: true });
	assert.equal(t.getEncoding(), 'CP866');
	t.feed(new Uint8Array([0x0d, 0x0a, 0x8f, 0xe0, 0xa8, 0xa2, 0xa5, 0xe2]));
	assert.equal(t.getText(1, 0, 1, 10, false, false).trim(), 'Привет');

	// SHIFT_JIS multi-byte split across chunks: 0x82 0xA0 = 'あ'
	assert.deepEqual(t.setEncoding('SHIFT_JIS'), { ok: true });
	assert.equal(t.getEncoding(), 'SHIFT_JIS');
	t.feed(new Uint8Array([0x0d, 0x0a, 0x82]));
	t.feed(new Uint8Array([0xa0]));
	assert.equal(t.getText(2, 0, 2, 10, false, false).trim(), 'あ');

	// Unknown charset fails and keeps previous encoding
	const bad = t.setEncoding('X-NO-SUCH-CHARSET');
	assert.equal(bad.ok, false);
	assert.equal(t.getEncoding(), 'SHIFT_JIS');

	// Null resets to UTF-8
	assert.deepEqual(t.setEncoding(null), { ok: true });
	assert.equal(t.getEncoding(), 'UTF-8');
	t.feed(enc.encode('\r\ncafé'));
	assert.equal(t.getText(3, 0, 3, 10, false, false).trim(), 'café');

	t.setEnableSixel(true);
	assert.equal(t.getEnableSixel(), false);
});
test('vte_regex_new_for_match/search purposes and the raw pcre2 API terminal-widget.c uses for OSC 8 URIs', () => {
	const t = new Terminal();
	assert.throws(() => t.matchAddRegex(vteRegexNewForSearch('a', 0)), /purpose/);
	assert.throws(() => t.searchSetRegex(vteRegexNewForMatch('a', 0x400)), /purpose/);
	assert.throws(() => vteRegexNewForSearch('(', 0), /^Error: Failed to compile pattern to regex at offset 1:missing closing parenthesis$/);
	const code = pcre2Compile('(?i:https?)://\\S+', 0);
	const subject = Array.from('see HTTP://x.org/a b', c => c.codePointAt(0));
	assert.deepEqual(pcre2Match(code, subject, subject.length, 0, 0).ovector.slice(0, 2), [4, 18]);
	assert.equal(vteRegexNewForMatch('x', 0x400).jit(1).ok, true);
});
