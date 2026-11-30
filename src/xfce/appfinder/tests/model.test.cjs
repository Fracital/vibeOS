// Run against the isolated CommonJS compilation of the appfinder modules.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const output = process.env.APPFINDER_TEST_OUTPUT;
if (!output) throw new Error('Set APPFINDER_TEST_OUTPUT to the compiled directory.');
const { XfceAppfinderModel, casefold, collate } = require(path.join(output, 'appfinder-model.js'));
const { XfceAppfinderCategoryModel } = require(path.join(output, 'appfinder-category-model.js'));
const { XfceAppfinderActions } = require(path.join(output, 'appfinder-actions.js'));

const item = (id, name, exec, extra = {}) => ({ kind: 'item', entry: {
	id, name, exec, path: '/usr/share/applications/' + id, keywords: [], categories: [], ...extra,
} });
const menu = (id, name, children) => ({ kind: 'menu', id, name, children });

test('collect top-level categories, deduplicate entries and ignore hidden entries', () => {
	const model = new XfceAppfinderModel();
	const terminal = item('terminal.desktop', 'Terminal', 'xfce4-terminal %F', { genericName: 'Shell', keywords: ['command'] });
	model.collectMenu(menu('root', 'Applications', [
		menu('system', 'System', [menu('nested', 'Nested', [terminal])]),
		menu('utilities', 'Utilities', [terminal, item('editor.desktop', 'Editor', 'mousepad')]),
		menu('hidden', 'Hidden', [item('hidden.desktop', 'Hidden', 'hidden', { noDisplay: true })]),
	]));
	assert.equal(model.items.length, 3);
	assert.deepEqual(model.items.find(row => row.item?.id === 'terminal.desktop').categories, ['system', 'utilities']);
	assert.deepEqual(model.getCategories().map(category => category.id), ['utilities', 'system']);
	const categories = new XfceAppfinderCategoryModel();
	categories.setCategories(model.getCategories());
	assert.deepEqual(categories.categories.map(category => category?.name), [
		'All Applications', 'Favorites', 'Commands History', undefined, 'System', 'Utilities',
	]);
	assert.equal(categories.rowSeparatorFunc(3), true);
	assert.equal(categories.findCategory('Utilities'), 5);
	assert.equal(categories.findCategory('missing'), 0);
	assert.equal(model.items.filter(row => model.getVisible(row, undefined, 'shell', 'shell')).length, 1);
	assert.equal(model.items.filter(row => model.getVisible(row, undefined, undefined, undefined)).length, 2);
});

test('history and favorites keep upstream newline records and hide duplicate completions', () => {
	const model = new XfceAppfinderModel();
	model.collectMenu(menu('root', 'Applications', [item('about.desktop', 'About', 'xfce4-about %F')]));
	model.collectHistory('xfce4-about\necho test\npartial');
	assert.equal(model.items.length, 3);
	assert.equal(model.items.find(row => row.id === 'command:xfce4-about').notVisible, true);
	assert.equal(model.items.filter(row => model.getVisibleCommand(row, 'xfce4-about')).length, 1);
	assert.equal(model.saveCommand('echo test'), undefined);
	assert.equal(model.saveCommand('pwd'), 'echo test\npwd\nxfce4-about\n');
	assert.equal(model.favoriteToggle('about.desktop'), 'about.desktop\n');
	assert.equal(model.items.filter(row => model.getVisible(row, 'favorites', undefined, undefined)).length, 1);
	assert.equal(model.favoriteToggle('about.desktop'), '');
	// history_remove_items does nothing while history_mtime is zero.
	model.clearCommandHistory();
	assert.equal(model.items.length, 4);
	model.historyMtime = 1;
	model.clearCommandHistory();
	assert.equal(model.items.length, 1);
	assert.equal(model.historyMtime, 0);
});

test('search case and frequency follow the upstream matching and integer scoring', () => {
	assert.equal(casefold('Stra\u00dfe \u03a3'), 'strasse \u03c3');
	assert.equal(XfceAppfinderModel.fuzzyMatch('xfce4-terminal --help', 'xfcehelp'), true);
	assert.equal(XfceAppfinderModel.fuzzyMatch('echo HELLO', 'echo hello'), true);
	assert.equal(XfceAppfinderModel.fuzzyMatch('echo hello', 'echo HELLO'), false);
	assert.equal(XfceAppfinderModel.fuzzyMatch('anything', ''), true);
	// GLib 2.86 g_utf8_casefold: U+13A0 has no casefold_table entry and
	// lowercases to U+AB70, which folds back to U+13A0.
	assert.equal(casefold('\u13a0\uab70\u0345\u1c80'), '\uab70\u13a0\u03b9\u0432');
	assert.equal(casefold('\ua7ce\u{16ea0}'), '\ua7ce\u{16ea0}');
	assert.equal(collate('a', 'B'), 1);
	assert.equal(collate('\ufb00', 'ff'), 0);
	assert.equal(collate('\u00e9', 'e\u0301'), 0);
	assert.equal(collate('\ud83d\ude00', '\ue000'), 1);
	assert.equal(XfceAppfinderModel.regularMatch('abc', 'def', 'ef'), true);
	const now = 700000;
	for (const [diff, score] of [[0, 20], [3600, 10], [86400, 2], [604800, 1]]) {
		assert.equal(XfceAppfinderModel.calculateFrecency(5, now - diff, now), score);
	}
	const model = new XfceAppfinderModel();
	model.collectMenu(menu('root', 'Applications', [item('a.desktop', 'A', 'a'), item('b.desktop', 'B', 'b')]));
	model.frecencyCollect('b.desktop:4:699999\n');
	assert.equal(model.items.slice().sort((a, b) => model.itemCompareFrecency(a, b, now))[0].item.id, 'b.desktop');
	assert.match(model.updateFrecency('b.desktop', now), /b.desktop:5:700000\n/);
});

const { variantFor } = require(path.join(output, '../../vgtk/platform/xfconfChannel.js'));

class FakeChannel {
	constructor(values = {}) {
		this.values = new Map(Object.entries(values));
		this.handlers = new Map();
		this.signatures = new Map();
		this.id = 0;
	}
	async hasProperty(path) { return this.values.has(path); }
	async getProperty(path, fallback) { return this.values.get(path) ?? fallback; }
	async prefetch() {}
	getCached(path) { return this.values.get(path); }
	async getPropertyVariant(path) {
		if (!this.values.has(path)) return undefined;
		const [signature, elementSignature] = this.signatures.get(path) ?? [];
		return variantFor(this.values.get(path), signature, elementSignature);
	}
	async setProperty(path, value, signature, elementSignature) {
		this.values.set(path, value);
		this.signatures.set(path, [signature, elementSignature]);
		for (const [signal, handler] of this.handlers.values())
			handler(this, path, signal === 'property-changed-variant' ? await this.getPropertyVariant(path) : value);
	}
	connect(signal, handler) { this.handlers.set(++this.id, [signal, handler]); return this.id; }
	disconnect(id) { this.handlers.delete(id); }
}

test('custom actions use prefix precedence, GLib substitutions and persistence', async () => {
	const channel = new FakeChannel();
	const errors = [];
	const actions = new XfceAppfinderActions(channel, error => errors.push(error));
	await actions.init();
	assert.equal(actions.actions.length, 5);
	assert.equal(actions.getUniqueId(), 6);
	assert.deepEqual(actions.execute('$   echo test'), { command: 'xfce-open --launch TerminalEmulator echo test', save: true });
	assert.deepEqual(actions.execute('/home/user'), { command: 'xfce-open --launch FileManager /home/user', save: false });
	assert.deepEqual(actions.execute('https://example.com'), { command: 'xfce-open https://example.com', save: false });
	assert.equal(actions.execute('unmatched'), undefined);
	assert.equal(channel.values.get('/migrated-exo-open'), true);
	assert.equal(channel.values.get('/migrated-action-names'), true);
	await channel.setProperty('/actions/action-2/command', 'custom %s %S %% %x');
	assert.deepEqual(actions.execute('$ hi'), { command: 'custom hi $ hi % ', save: true });
	actions.dispose();
	assert.deepEqual(errors, []);
});

test('custom action migration preserves existing ids and longer prefixes win', async () => {
	const channel = new FakeChannel({
		'/actions': [1, 2],
		'/actions/action-1/pattern': '!',
		'/actions/action-1/command': 'exo-open %s',
		'/actions/action-2/pattern': '!w',
		'/actions/action-2/command': 'exo-open --wiki %s',
	});
	const actions = new XfceAppfinderActions(channel, error => { throw error; });
	await actions.init();
	assert.deepEqual(actions.execute('!w hello'), { command: 'xfce-open --wiki hello', save: false });
	assert.equal(channel.values.get('/actions/action-2/name'), 'Wikipedia search');
	actions.dispose();
});


test('actions sort reverse UTF-8 byte order and steal each old instance once', async () => {
	const channel = new FakeChannel({
		'/actions': [1, 2],
		'/migrated-exo-open': true,
		'/migrated-action-names': true,
		'/actions/action-1/pattern': '\ue000',
		'/actions/action-2/pattern': '\ud83d\ude00',
	});
	const actions = new XfceAppfinderActions(channel, error => { throw error; });
	await Promise.all([actions.init(), actions.init()]);
	assert.equal(channel.handlers.size, 1);
	assert.deepEqual(actions.actions.map(action => action.uniqueId), [2, 1]);
	const previous = actions.actions[0];
	channel.values.set('/actions', [2, 2, 1]);
	await actions.load(true);
	assert.equal(actions.actions.filter(action => action === previous).length, 1);
	assert.equal(actions.actions.filter(action => action.uniqueId === 2).length, 2);
	actions.dispose();
	assert.equal(channel.handlers.size, 0);
});

test('action loading and change signals reject non-integer action types and non-string fields', async () => {
	const channel = new FakeChannel({
		'/actions': [1, 2, 3],
		'/migrated-exo-open': true,
		'/migrated-action-names': true,
		'/actions/action-1/type': '1',
		'/actions/action-1/pattern': '!',
		'/actions/action-1/name': 123,
		'/actions/action-1/command': 'echo %s',
		'/actions/action-1/save': 'true',
		'/actions/action-2/type': 3,
		'/actions/action-3/type': 1.5,
		'/actions/action-3/pattern': 5,
	});
	const actions = new XfceAppfinderActions(channel, error => { throw error; });
	await actions.init();
	assert.deepEqual(actions.actions.map(action => action.uniqueId), [1, 3]);
	assert.deepEqual(actions.execute('! hi'), {command: 'echo hi', save: false});
	assert.equal(actions.actions[0].name, undefined);
	await channel.setProperty('/actions/action-1/type', 1.5);
	await channel.setProperty('/actions/action-1/command', 4);
	assert.deepEqual(actions.execute('! hi'), {command: 'echo hi', save: false});
	actions.dispose();
	const wrongArray = new XfceAppfinderActions(new FakeChannel({
		'/actions': 'bad', '/migrated-exo-open': true, '/migrated-action-names': true,
	}), error => { throw error; });
	await wrongArray.init();
	assert.equal(wrongArray.actions.length, 0);
	wrongArray.dispose();
});

test('action xfconf signedness matches G_VALUE_HOLDS_INT', async () => {
	const channel = new FakeChannel();
	const actions = new XfceAppfinderActions(channel, error => { throw error; });
	await actions.init();
	assert.deepEqual((await channel.getPropertyVariant('/actions')).value.map(v=>v.signature), ['i','i','i','i','i']);
	await channel.setProperty('/actions/action-2/type', 1, 'u');
	assert.equal(actions.actions.find(a=>a.uniqueId===2).type, 0);
	await channel.setProperty('/actions/action-2/type', 1, 'i');
	assert.equal(actions.actions.find(a=>a.uniqueId===2).type, 1);
	actions.dispose();
});

test('GLib replacement grammar: captures, octal, hex, casing and errors', () => {
	// Expected values checked against g_match_info_expand_references in
	// host GLib 2.84.4. The matcher itself is not a PCRE oracle.
	const { expandReferences } = require(path.join(output, 'appfinder-actions.js'));
	const match = /(?<foo>AbC)(x)?/.exec('AbC');
	const cases = [
		['\\0', 'AbC'], ['\\1', 'AbC'], ['\\12', ''],
		['\\123', 'S'], ['\\077', '?'], ['\\01', '\x01'], ['\\001', '\x01'],
		['\\08', '8'], ['\\99', ''], ['\\100', '@'], ['\\g<1>', 'AbC'],
		['\\g<001>', 'AbC'], ['\\g<foo>', 'AbC'], ['\\g<no>', ''],
		['\\x41', 'A'], ['\\x{1f600}', '\u{1f600}'], ['\\x{0}', ''],
		['\\u\\1', 'AbC'], ['\\l\\1', 'abC'],
		['\\U\\1x\\E-z', 'ABCX-z'], ['\\L\\1\\E\\ufoo', 'abcFoo'],
		['\\u\\2abc', 'Abc'], ['\\u\\Uxy', 'XY'], ['\\U\\lFooBAR', 'fooBAR'],
		['\\l\\Ufoo', 'FOO'], ['\\E', ''], ['\\u\\x00x', 'X'],
		['\\u\\nabc', '\nabc'], ['\\U\\l\\1abc', 'abCabc'],
		['\\u\\2\\2abc', 'Abc'], ['\\u\\g<no>abc', 'Abc'],
		['\\u\\Eabc', 'abc'], ['\\a\\b\\f\\n\\r\\t\\v', '\x07\b\f\n\r\t\v'],
		['\\Ustra\u00dfe\\E', 'STRA\u00dfE'], ['\\L\u0130\\E', 'i'],
		['\\0128', '\n8'], ['\\0129', '\n9'], ['\\01234', 'S4'],
		['\\888', '8'], ['\\128', '8'], ['\\129', '9'], ['\\118', '8'],
		['\\78', ''], ['\\789', '9'], ['\\777', '\u01ff'], ['\\400', '\u0100'],
		['\\378', '8'], ['\\0001', '\x01'], ['a\\08b', 'a8b'],
	];
	for (const [replacement, expected] of cases) {
		assert.equal(expandReferences(replacement, match), expected, replacement);
	}
	const malformed = [
		['\\g<>', 3, 'zero-length symbolic reference'],
		['\\g<-1>', 3, 'illegal symbolic reference'],
		['\\g<1a>', 4, 'digit expected'],
		['\\x4', 3, 'hexadecimal digit expected'],
		['\\xzz', 2, 'hexadecimal digit expected'],
		['\\x{}', 3, 'hexadecimal digit or \u201c}\u201d expected'],
		['\\q', 1, 'unknown escape sequence'],
		['\\x{z}', 3, 'hexadecimal digit or \u201c}\u201d expected'],
		['\\x{41', 5, 'hexadecimal digit or \u201c}\u201d expected'],
		['\\g', 2, 'missing \u201c<\u201d in symbolic reference'],
		['\\g1', 2, 'missing \u201c<\u201d in symbolic reference'],
		['\\g<abc', 6, 'unfinished symbolic reference'],
		['\\g<ab-c>', 5, 'illegal symbolic reference'],
		['\\g<ab_c>', 5, 'illegal symbolic reference'],
		['\\g<1.>', 4, 'digit expected'],
		['foo\\', 4, 'stray final \u201c\\\u201d'],
		['\u00e9\\q', 3, 'unknown escape sequence'],
	];
	for (const [replacement, offset, reason] of malformed) {
		assert.throws(() => expandReferences(replacement, match), {
			message: 'Error while parsing replacement text \u201c' + replacement + '\u201d at char ' + offset + ': ' + reason,
		});
	}
});

test('bad regex is diagnostic only and the next action can match', async () => {
	const channel = new FakeChannel({
		'/actions': [1, 2],
		'/migrated-exo-open': true,
		'/migrated-action-names': true,
		'/actions/action-1/type': 1,
		'/actions/action-1/pattern': '[',
		'/actions/action-1/command': 'bad',
		'/actions/action-2/type': 1,
		'/actions/action-2/pattern': '(.*)',
		'/actions/action-2/command': 'echo \\0',
	});
	const errors = [], diagnostics = [];
	const actions = new XfceAppfinderActions(channel, error => errors.push(error), (...args) => diagnostics.push(args));
	await actions.init();
	assert.deepEqual(actions.execute('AbC'), { command: 'echo AbC', save: false });
	assert.equal(errors.length, 0);
	assert.equal(diagnostics.length, 1);
	actions.dispose();
});

test('frecency file uses GLib base-zero uint64 parsing and guint arithmetic', () => {
	const { asciiStrtoull } = require(path.join(output, 'appfinder-model.js'));
	const max = 18446744073709551615n;
	for (const [input, value] of [
		['  +0x10tail', 16n], ['077', 63n], ['08', 0n], ['-1', max],
		['-0x10', max - 15n], ['18446744073709551616', max],
		['-18446744073709551616', max], ['12:garbage', 12n],
		['0x', 0n], ['invalid', 0n], ['\u00a012', 0n],
	]) assert.equal(asciiStrtoull(input), value, input);
	const model = new XfceAppfinderModel();
	model.collectMenu(menu('root', 'Applications', [
		item('a.desktop', 'A', 'a'), item('b.desktop', 'B', 'b'),
	]));
	model.frecencyCollect('a.desktop:0xffffffff:0xffffffffffffffff\nb.desktop:010:0x10\n');
	assert.deepEqual(model.frecenciesHash.get('a.desktop'), { frequency: 4294967295, recency: max });
	assert.deepEqual(model.frecenciesHash.get('b.desktop'), { frequency: 8, recency: 16n });
	assert.equal(XfceAppfinderModel.calculateFrecency(5, max, 100), 20);
	assert.equal(XfceAppfinderModel.calculateFrecency(5, 101n, 100), 1);
	assert.equal(XfceAppfinderModel.calculateFrecency(0xffffffff, 100, 100), 4294967292);
	assert.equal(model.updateFrecency('a.desktop', 100), 'a.desktop:0:100\nb.desktop:8:16\n');
});

test('menu reload preserves equal-file rows, history and favorites; replaces moved files', () => {
	const model = new XfceAppfinderModel();
	const tree = (children) => menu('root', 'Applications', [menu('cat', 'Category', children)]);
	model.collectMenu(tree([
		item('a.desktop', 'A', 'a'),
		item('b.desktop', 'B', 'b'),
		item('c.desktop', 'C', 'c'),
	]));
	model.collectHistory('a\nold command\n');
	model.favoritesCollect('a.desktop\n');
	const a = model.items.find(row => row.item?.id === 'a.desktop');
	const b = model.items.find(row => row.item?.id === 'b.desktop');
	const c = model.items.find(row => row.item?.id === 'c.desktop');
	const history = model.items.find(row => row.id === 'command:a');
	assert.equal(history.notVisible, true);
	model.menuChangedIdle(tree([
		item('a.desktop', 'A changed', 'new-a'),
		item('b.desktop', 'B', 'b', {path: '/home/user/.local/share/applications/b.desktop'}),
		item('d.desktop', 'D', 'd'),
	]));
	assert.equal(model.items.find(row => row.item?.id === 'a.desktop'), a);
	assert.equal(a.command, 'new-a');
	assert.equal(a.isFavorite, true);
	assert.ok(!model.items.includes(b));
	assert.ok(!model.items.includes(c));
	assert.ok(model.items.includes(history));
	assert.equal(history.notVisible, true);
	assert.equal(model.items.find(row => row.item?.id === 'b.desktop').item.path, '/home/user/.local/share/applications/b.desktop');
	assert.deepEqual(model.items.filter(row => row.item).map(row => row.item.id), ['a.desktop', 'b.desktop', 'd.desktop']);
});

test('list synchronization retains unchanged iterator identity and matches markup', () => {
	const { syncRows, itemAbstract } = require(path.join(output, 'appfinder-row-model.js'));
	const { GtkListStore } = require(path.join(output, '../../vgtk/widgets/treeStore.js'));
	const model = new GtkListStore(['string', 'string']);
	const iters = new Map();
	syncRows(model, iters, [['a', 'A'], ['b', 'B'], ['c', 'C']]);
	const a = iters.get('a'), c = iters.get('c');
	syncRows(model, iters, [['d', 'D'], ['a', 'A changed'], ['c', 'C']]);
	assert.equal(iters.get('a'), a);
	assert.equal(iters.get('c'), c);
	assert.equal(model.get(a, 1), 'A changed');
	assert.deepEqual(model.getRows().map(iter => model.get(iter, 0)), ['d', 'a', 'c']);
	const row = {desktop: true, title: 'A & B', comment: '<comment>', command: 'a'};
	assert.equal(itemAbstract(row, 1), '<b>A &amp; B</b> <span alpha="70%">&#8212; &lt;comment&gt;</span>');
	assert.equal(itemAbstract(row, 2), '<b>A &amp; B</b>\n<span alpha="70%">&lt;comment&gt;</span>');
	assert.equal(itemAbstract({...row, desktop: false, command: '<a>'}, 2), '&lt;a&gt;');
});

test('initial collected history retains duplicate records, while runtime insertion is strict', () => {
	const model = new XfceAppfinderModel();
	model.collectMenu(menu('root', 'Applications', [item('app.desktop', 'App', 'app')]));
	model.collectHistory('repeat\nrepeat\napp\n\0ignored\n', true);
	model.completeCollection();
	const repeats = model.items.filter(row => row.command === 'repeat');
	assert.equal(repeats.length, 2);
	assert.notEqual(repeats[0].id, repeats[1].id);
	assert.equal(repeats[0].notVisible, true);
	assert.equal(repeats[1].notVisible, false);
	assert.equal(model.getIconForCommand('repeat'), repeats[1]);
	assert.equal(model.getIconForCommand('app').item.id, 'app.desktop');
	assert.equal(model.saveCommand('repeat'), undefined);
	assert.equal(model.items.some(row => row.command === 'ignored'), false);
	model.historyMtime = 1;
	model.clearCommandHistory();
	assert.equal(model.getIconForCommand('app'), undefined);
	assert.equal(model.saveCommand('app'), 'app\n');
	assert.equal(model.getIconForCommand('app').notVisible, true);
});

test('desktop URI and tooltip columns use GFile paths and original localized values', () => {
	const { localFileUri, itemTooltip } = require(path.join(output, 'appfinder-model.js'));
	assert.equal(localFileUri("/home/user/a b#?&=+!:@;$,'()[]%\u00e4.desktop"), "file:///home/user/a%20b%23%3F&=+!:@%3B$,'()%5B%5D%25%C3%A4.desktop");
	assert.equal(localFileUri('/home/user/a/../a.desktop'), 'file:///home/user/a.desktop');
	assert.equal(itemTooltip(undefined), '');
	assert.equal(itemTooltip({ name: 'A & B', comment: '<comment>', exec: 'app "file" %F', categories: ['Utility','TextEditor'], path: '/usr/share/applications/a.desktop' }),
		'<b>Name:</b> A &amp; B\n<b>Comment:</b> &lt;comment&gt;\n<b>Command:</b> app &quot;file&quot; %F\n<b>Categories:</b> Utility; TextEditor\n<b>Filename:</b> /usr/share/applications/a.desktop');
});

// Sources, tokens and results from host GLib 2.84 g_regex_match_simple over
// the upstream fuzzy patterns (PCRE2 UTF, UCP, NEWLINE_ANY), code point splits.
const fuzzyOracle = [[".zz.", "zz.", true], [".", ".", true], ["aKcbBZ..éB", "bBZ.", true], ["X/kÉécß.K ", ".K", true],
	["X..ſaAB cc-kÉ", ".ſaA", true], ["b//B c", ".. ", true], ["xAéſy__ßZBK_a", ".", true],
	["KcBc/\nſA/z/", "^", true], ["", " +|", true], [" zſ K\u0085", "_.KX", false], [" \nxcz Azké\n/bZ", "\nK( ", false],
	["K//K-X\n", "}ß\u0085", false], ["é K A c_. Kſca", "]$.\u0085", false], ["ſKyX y", "ß.\u0085", false],
	["Xa_-  ék\nzK", "^^*$", false], ["/\u0085X.bA KÉ", "]x", false], ["éz", "\n|k", false], ["KÉX/a\né", "é", true],
	[" \u0085b_-k-é.", "Éa", false], ["X  -\u0085KK", "y}", false], ["/  /\u0085z", "/  ", true], ["ſbéÉ KZ_\u0085\nb", "z", false],
	["ZXA\u0085\n\u0085", "XA\u0085\n", true], [" É.Aay.b\u0085/é", "ſZ. ", false], ["axK ", "K", true], ["", "ßkßb", false],
	["BßKBZA\n", "{K\u0085z", false], ["Azzzy\u0085_K  .x", "K ", true], ["K\nbÉkB\u0085", "BÉk", false],
	["b xKAß", "É", false], [" x\u0085z/K-c_ k", "Kc}.", false],
	['gcc', 'c++', true], ['notepad', 'note(', false], ['ls | less', 'ls |', true], ['xfce4-terminal', 'term\n', false]];

test('fuzzy match agrees with GLib on metacharacters, newlines and caseless suffixes', () => {
	for (const [source, token, expected] of fuzzyOracle) {
		assert.equal(XfceAppfinderModel.fuzzyMatch(source, token), expected, JSON.stringify([source, token]));
	}
	// The command part stays case-sensitive; the suffix is caseless with
	// simple case folding, so K and the Kelvin sign match.
	assert.equal(XfceAppfinderModel.fuzzyMatch('Kelvin', 'kelvin'), false);
	assert.equal(XfceAppfinderModel.fuzzyMatch('xKelvin', 'xkelvin'), true);
	assert.equal(XfceAppfinderModel.fuzzyMatch('a\nb', 'ab'), false);
});

test('extended key keeps garcon keyword list order and exec-less entries are skipped', () => {
	const entry = { id: 'k.desktop', name: 'K', exec: 'k', path: '/k.desktop', comment: 'C', genericName: 'G', keywords: ['one', 'two'], categories: [] };
	assert.equal(XfceAppfinderModel.itemKey(entry, true), 'cgtwo one ');
	const model = new XfceAppfinderModel();
	model.collectMenu(menu('root', 'Applications', [menu('m', 'M', [item('noexec.desktop', 'No Exec', undefined), item('ok.desktop', 'Ok', 'ok')])]));
	assert.deepEqual(model.items.map(row => row.item.id), ['ok.desktop']);
});

test('item visibility follows garcon environment, TryExec and Exec PATH lookup', async () => {
	const files = new Map([['/usr/bin/ok', 0o755], ['/usr/bin/plain', 0o644], ['/opt/tool', 0o755]]);
	const fs = { stat: async path => {
		if (path === '/usr/bin') return { directory: true, size: 0, mtime: 0 };
		if (!files.has(path)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
		return { directory: false, size: 0, mtime: 0, mode: files.get(path), executable: (files.get(path) & 0o111) !== 0 };
	} };
	const tree = menu('root', 'Applications', [menu('m', 'M', [
		item('ok.desktop', 'Ok', 'ok %U'),
		item('plain.desktop', 'Plain', 'plain'),
		item('abs.desktop', 'Abs', '/opt/tool --x'),
		item('try.desktop', 'Try', 'ok', { tryExec: 'missing' }),
		item('quote.desktop', 'Quote', '"ok'),
		item('only.desktop', 'Only', 'ok', { onlyShowIn: ['GNOME'] }),
		item('not.desktop', 'Not', 'ok', { notShowIn: ['XFCE'] }),
	])]);
	const model = new XfceAppfinderModel();
	await model.resolvePrograms(tree, fs, { PATH: '/usr/bin' });
	model.collectMenu(tree);
	const hidden = id => model.items.find(row => row.item.id === id).notVisible;
	assert.deepEqual(['ok', 'plain', 'abs', 'try', 'quote', 'only', 'not'].map(id => hidden(id + '.desktop')),
		[false, true, false, true, true, true, true]);
	const all = new XfceAppfinderModel();
	await all.resolvePrograms(tree, fs, { PATH: '/usr/bin', XDG_CURRENT_DESKTOP: '' });
	all.collectMenu(tree);
	assert.equal(all.items.find(row => row.item.id === 'only.desktop').notVisible, false);
	assert.equal(all.items.find(row => row.item.id === 'not.desktop').notVisible, false);
});

test('desktop execution builds argv like xfce_appfinder_model_execute', async () => {
	const { modelExecute, expandDesktopEntryFieldCodes, unescapeDesktopEntryValue } = require(path.join(output, 'appfinder-model.js'));
	const spawned = [];
	const warnings = [];
	const exists = new Set(['/usr/bin/xfce-open', '/home/user']);
	const services = {
		env: { PATH: '/usr/bin' },
		fs: { stat: async p => { if (!exists.has(p)) throw new Error('ENOENT: ' + p); return { directory: p === '/home/user', size: 0, mtime: 0, executable: true }; } },
		launcher: { spawn: async (argv, options) => { spawned.push({ argv, options }); return 7; } },
	};
	const entry = { id: 'a.desktop', name: 'My App', icon: 'my-icon', path: '/usr/share/applications/a b.desktop', categories: [], keywords: [],
		exec: "sh -c 'echo %f' --file=%U %i %c %k 100%% %x", actions: [{ id: 'new', name: 'New', exec: 'app --new' }] };
	await modelExecute(entry, undefined, services, w => warnings.push(w));
	assert.deepEqual(spawned[0].argv, ['sh', '-c', 'echo ', '--file=', '--icon', 'my-icon', 'My App', 'file:///usr/share/applications/a%20b.desktop', '100%']);
	assert.equal(spawned[0].options, undefined);
	await modelExecute({ ...entry, exec: 'app', terminal: true, pathDirectory: '/home/user' }, undefined, services);
	assert.deepEqual(spawned[1], { argv: ['xfce-open', '--launch', 'TerminalEmulator', 'app'], options: { cwd: '/home/user' } });
	exists.delete('/usr/bin/xfce-open');
	await modelExecute({ ...entry, terminal: true, pathDirectory: '/missing' }, 'new', services, w => warnings.push(w));
	assert.deepEqual(spawned[2], { argv: ['exo-open', '--launch', 'TerminalEmulator', 'app', '--new'], options: undefined });
	assert.deepEqual(warnings, ['Working directory "/missing" does not exist. It won\'t be used when spawning "exo-open".']);
	await assert.rejects(modelExecute(entry, 'gone', services), /^Error: Application or action has no command$/);
	// garcon_menu_item_get_action matches the display Name, first action wins.
	await modelExecute({ ...entry, actions: [{ id: 'a', name: 'Same', exec: 'first' }, { id: 'b', name: 'Same', exec: 'second' }] }, 'b', services);
	assert.deepEqual(spawned[3].argv, ['first']);
	await assert.rejects(modelExecute({ ...entry, exec: '' }, undefined, services), /no command/);
	assert.equal(expandDesktopEntryFieldCodes("x %c", undefined, "it's", '', undefined), "x 'it'\\''s'");
	assert.equal(expandDesktopEntryFieldCodes('end %', undefined, 'n', '', undefined), 'end %');
	assert.equal(unescapeDesktopEntryValue('a\\sb\\\\c\;d\\'), 'a b\\c\;d\\');
});

test('favorite toggle flips only the first matching row and markup escapes controls', () => {
	const { markupEscape } = require(path.join(output, 'appfinder-row-model.js'));
	const model = new XfceAppfinderModel();
	model.collectMenu(menu('root', 'Applications', [item('a.desktop', 'A', 'a'), item('b.desktop', 'B', 'b')]));
	model.items.push({ ...model.items[0], id: 'desktop:a.desktop\0moved' });
	assert.equal(model.favoriteToggle('a.desktop'), 'a.desktop\n');
	assert.deepEqual(model.items.map(row => row.isFavorite), [true, false, false]);
	assert.equal(markupEscape('a\x01\t\x7f\u0085\u0086\'"'), 'a&#x1;\t&#x7f;\u0085&#x86;&apos;&quot;');
});

test('real directory visibility prunes subtrees and directory-less menus do not invent categories', () => {
	const model = new XfceAppfinderModel();
	const directory = (id, children, flags) => ({ ...menu(id, id, children), directory: flags });
	model.collectMenu(directory('root', [
		directory('no-directory', [
			item('uncategorized.desktop', 'Uncategorized', 'u'),
			directory('actual', [item('actual.desktop', 'Actual', 'a')], {}),
		], null),
		directory('no-display', [item('nodisplay.desktop', 'No Display', 'nd')], { noDisplay: true }),
		directory('hidden', [item('hidden.desktop', 'Hidden', 'h')], { hidden: true }),
		directory('only', [item('other.desktop', 'Other', 'o')], { onlyShowIn: ['KDE'] }),
		directory('not', [item('not.desktop', 'Not', 'n')], { notShowIn: ['XFCE'] }),
		directory('precedence', [item('visible.desktop', 'Visible', 'v')], { onlyShowIn: ['XFCE'], notShowIn: ['XFCE'] }),
	], null));
	assert.deepEqual(model.items.map(row => row.item.id).sort(), ['actual.desktop', 'uncategorized.desktop', 'visible.desktop']);
	assert.deepEqual(model.items.find(row => row.item.id === 'uncategorized.desktop').categories, []);
	assert.deepEqual(model.items.find(row => row.item.id === 'actual.desktop').categories, ['actual']);
	assert.deepEqual(model.getCategories().map(cat => cat.id).sort(), ['actual', 'precedence']);
	model.menuChangedIdle(directory('root', [directory('actual', [item('actual.desktop', 'Actual', 'a')], { noDisplay: true })], null));
	assert.equal(model.items.length, 0);
	assert.deepEqual(model.getCategories(), []);
});
