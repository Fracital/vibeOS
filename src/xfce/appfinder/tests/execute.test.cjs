// xfce_appfinder_window_execute_command, parse_envp, spawn errors and the
// GtkTreeModelSort order emulation.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const output = process.env.APPFINDER_TEST_OUTPUT;
if (!output) throw new Error('Set APPFINDER_TEST_OUTPUT to the compiled directory.');
const { XfceAppfinderWindow, parseEnvp, spawnLikeXfce } = require(path.join(output, 'appfinder-window.js'));
const { XfceAppfinderModel } = require(path.join(output, 'appfinder-model.js'));

test('parse_envp restarts at the summed byte length of the assignment words', () => {
	assert.equal(parseEnvp('A=1 cmd x', {}).command, 'cmd x');
	// The spaces between assignment words are not counted.
	assert.equal(parseEnvp('A=1 B=2 cmd', {}).command, ' cmd');
	assert.equal(parseEnvp('A=1 B=2 C=3 cmd', {}).command, '3 cmd');
	// Byte offsets, so a multibyte value moves the cut like the C.
	assert.equal(parseEnvp('A=é cmd', {}).command, 'cmd');
	assert.deepEqual(parseEnvp('A=b=c cmd', { PATH: '/bin' }).env, { PATH: '/bin', 'A=b': 'c' });
	assert.equal(parseEnvp('A=1', {}).command, '');
	assert.equal(parseEnvp(' A=1 cmd', {}).command, ' A=1 cmd');
});

test('spawn failures read as GLib g_spawn errors with musl strerror', async () => {
	await assert.rejects(spawnLikeXfce('nope', async () => { throw new Error('spawn: no program nope'); }),
		{ message: 'Failed to execute child process \u201cnope\u201d (No such file or directory)' });
	await assert.rejects(spawnLikeXfce('/tmp/x', async () => { throw new Error('spawn /tmp/x: errno 13'); }),
		{ message: 'Failed to execute child process \u201c/tmp/x\u201d (Permission denied)' });
	await assert.rejects(spawnLikeXfce(undefined, async () => { throw new Error('spawn: no program mousepad'); }),
		{ message: 'Failed to execute child process \u201cmousepad\u201d (No such file or directory)' });
	await assert.rejects(spawnLikeXfce('nope', async () => { throw new Error('Error: spawn: no program nope'); }),
		{ message: 'Failed to execute child process \u201cnope\u201d (No such file or directory)' });
	assert.equal(await spawnLikeXfce('x', async () => 7), 7);
});

function windowFor(items, actions = []) {
	const model = new XfceAppfinderModel();
	model.items = items;
	const spawns = [];
	const saved = [];
	const window = new XfceAppfinderWindow(model, { categories: [] },
		{ values: { '/sort-by-frecency': false, '/generic-names': false, '/icon-view': false } },
		{ init: async () => {}, execute: text => actions.find(a => text.startsWith(a.prefix)) && { command: actions.find(a => text.startsWith(a.prefix)).command, save: actions.find(a => text.startsWith(a.prefix)).save } },
		{ saveCommand: async text => { saved.push(text); }, updateFrecency: async () => {} },
		{ env: { HOME: '/home/u', PATH: '/usr/bin' }, fs: { readFile: async () => new Uint8Array(), stat: async () => ({ executable: true }) },
			launcher: { spawn: async argv => { spawns.push(argv); return 1; } } });
	return { window, spawns, saved };
}

const command = text => ({ id: 'command:' + text, command: text, categories: [], isFavorite: false });

test('collapsed execute saves history, only-custom expanded mode leaves the icon alone', async () => {
	const { window, spawns, saved } = windowFor([command('ls')], [{ prefix: '#', command: 'man ls', save: false }]);
	window.expanded = false;
	window.text = 'echo "$HOME"';
	assert.deepEqual(await window.execute(true), { result: true, icon: { error: false, tooltip: undefined } });
	assert.deepEqual(spawns.at(-1), ['echo', '/home/u']);
	assert.deepEqual(saved, ['echo "$HOME"']);
	window.text = '#ls';
	assert.equal((await window.execute(true)).result, true);
	assert.deepEqual(saved, ['echo "$HOME"'], 'action save=false');
	window.text = 'echo "open';
	const failed = await window.execute(true);
	assert.equal(failed.result, false);
	assert.match(failed.icon.tooltip, /Text ended before matching quote was found/);
	// Expanded with nothing selected: Launch is insensitive, so only custom
	// actions run and the entry icon is not touched.
	window.expanded = true;
	window.text = 'plain';
	assert.deepEqual(await window.execute(false), { result: false, icon: undefined });
	window.text = '#ls';
	assert.deepEqual(await window.execute(false), { result: true, icon: undefined });
});

test('the sort model keeps GTK insertion order for ties across refilters', () => {
	const rows = ['Terminal B', 'Terminal A', 'Xterm'].map(name => ({ id: name, categories: [], isFavorite: false,
		item: { id: name, name, path: '/usr/share/applications/' + name, exec: 'x', keywords: [], categories: [] } }));
	const { window } = windowFor(rows);
	window.model.getVisible = (item, category, text, filter) => !filter || item.item.name.toLowerCase().includes(filter);
	window.resetView();
	assert.deepEqual(window.visibleItems().map(r => r.id), ['Terminal A', 'Terminal B', 'Xterm']);
	// "term": the Terminal rows match at offset 0, which the C comparator
	// never calls equal, and against Xterm (offset 1) it returns 0. The
	// refilter re-sorts rows in child order: B stays (equal to its neighbour
	// Xterm), then A moves behind every row that does not compare greater.
	window.entryChangedIdle('term');
	assert.deepEqual(window.visibleItems().map(r => r.id), ['Terminal B', 'Terminal A', 'Xterm']);
	assert.equal(window.selected, 'Terminal B');
	// "termi": Xterm stops matching but is removed only at its own turn, so
	// while it is still there it compares greater than both Terminal rows.
	window.entryChangedIdle('termi');
	assert.deepEqual(window.visibleItems().map(r => r.id), ['Terminal B', 'Terminal A']);
	assert.equal(window.selected, 'Terminal B');
});

test('main () paths that return before gtk_main run as a CLI process', async () => {
	const { port } = require(path.join(output, 'port.js'));
	assert.equal(port.cli.matches(['xfrun4']), false);
	assert.equal(port.cli.matches(['xfce4-appfinder', '-c']), false);
	assert.equal(port.cli.matches(['xfce4-appfinder', '--version']), true);
	assert.equal(port.cli.matches(['xfce4-appfinder', '--bogus']), true);
	assert.equal(port.cli.matches(['xfce4-appfinder', '-q']), true);
	const io = argv => {
		const written = { stdout: '', stderr: '' };
		return { written, io: { argv, stdout: async b => { written.stdout += new TextDecoder().decode(b); }, stderr: async b => { written.stderr += new TextDecoder().decode(b); } } };
	};
	const version = io(['xfce4-appfinder', '-V']);
	assert.deepEqual(await port.cli.run(version.io, {}), { code: 0 });
	assert.match(version.written.stdout, /^xfce4-appfinder 4\.21\.1 \(Xfce 4\.21\)\n/);
	const bad = io(['xfce4-appfinder', '--bogus']);
	assert.deepEqual(await port.cli.run(bad.io, {}), { code: 1 });
	assert.equal(bad.written.stderr, 'xfce4-appfinder: Unknown option --bogus.\nType "xfce4-appfinder --help" for usage.\n');
	const calls = [];
	const bus = owner => ({ call: async (...args) => { calls.push(args[3]); return args[3] === 'NameHasOwner' ? [owner] : []; } });
	assert.deepEqual(await port.cli.run(io(['xfce4-appfinder', '--quit']).io, { bus: bus(false) }), { code: 1 });
	assert.deepEqual(calls, ['NameHasOwner']);
	assert.deepEqual(await port.cli.run(io(['xfce4-appfinder', '--quit']).io, { bus: bus(true) }), { code: 0 });
	assert.deepEqual(calls, ['NameHasOwner', 'NameHasOwner', 'Quit']);
});

test('appfinder_window_open: extra windows are non-unique instances, --disable-server never uses the service', () => {
	const { port } = require(path.join(output, 'port.js'));
	assert.equal(port.nonUnique(['xfce4-appfinder']), false);
	assert.equal(port.nonUnique(['xfrun4']), false);
	assert.equal(port.nonUnique(['xfce4-appfinder', '--disable-server']), true);
	assert.equal(port.nonUnique(['xfce4-appfinder', '--bogus']), false);
});
