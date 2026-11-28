// GRegex matcher and custom actions against the host GLib oracle.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const output = process.env.APPFINDER_TEST_OUTPUT;
if (!output) throw new Error('Set APPFINDER_TEST_OUTPUT to the compiled directory.');
const { compileRegex, execRegex } = require(path.join(output, 'appfinder-regex.js'));
const { expandReferences, XfceAppfinderActions } = require(path.join(output, 'appfinder-actions.js'));
const { corpus, excluded } = require('./regex-corpus.cjs');
const oracle = require('./regex-oracle.json');

function run(pattern, text, replacement) {
	let program;
	try { program = compileRegex(pattern); } catch { return 0; }
	const match = execRegex(program, text);
	if (!match) return 1;
	let expanded;
	try { expanded = expandReferences(replacement, match.strings); } catch { expanded = null; }
	return [match.groups, expanded];
}

test('g_regex_new, g_regex_match and expand_references agree with GLib on the corpus', () => {
	const cases = corpus().filter(([pattern, text]) => !excluded(pattern, text));
	assert.equal(cases.length, oracle.cases);
	const failures = [];
	cases.forEach(([pattern, text, replacement], i) => {
		const got = run(pattern, text, replacement);
		if (JSON.stringify(got) !== JSON.stringify(oracle.results[i])) failures.push({ pattern, text, want: oracle.results[i], got });
	});
	assert.deepEqual(failures.slice(0, 10), []);
});

test('default Open URI action and a regex expansion error', () => {
	const actions = new XfceAppfinderActions({}, () => {});
	actions.actions = XfceAppfinderActions.loadDefaults().sort(XfceAppfinderActions.sort);
	assert.deepEqual(actions.execute('https://xfce.org/about'), { command: 'xfce-open https://xfce.org/about', save: false });
	assert.deepEqual(actions.execute('!w Xfce'), { command: 'xfce-open --launch WebBrowser http://en.wikipedia.org/wiki/Xfce', save: false });
	assert.deepEqual(actions.execute('#ls'), { command: 'xfce-open --launch TerminalEmulator man ls', save: false });
	assert.deepEqual(actions.execute('$ top'), { command: 'xfce-open --launch TerminalEmulator top', save: true });
	assert.deepEqual(actions.execute('/tmp'), { command: 'xfce-open --launch FileManager /tmp', save: false });
	assert.equal(actions.execute('mousepad'), undefined);
	// The C stops at the first matching action even when expansion fails.
	actions.actions = [
		{ type: 1, uniqueId: 7, pattern: '^(x)', name: 'bad', command: 'echo \\q', save: true },
		{ type: 1, uniqueId: 8, pattern: '.*', name: 'any', command: 'echo \\0', save: false },
	];
	assert.throws(() => actions.execute('xyz'), /unknown escape sequence/);
	assert.deepEqual(actions.execute('abc'), { command: 'echo abc', save: false });
});
