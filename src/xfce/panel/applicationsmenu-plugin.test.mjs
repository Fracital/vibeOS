import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ApplicationsMenuPlugin, shellParseArgv, findProgramInPath, applicationsMenuRemoteEvent, DEFAULT_TITLE, DEFAULT_ICON_NAME} from './plugins/applicationsmenu/applicationsmenu.ts';

const entry = (id, extra = {}) => ({id, path: '/usr/share/applications/' + id, name: 'Name ' + id, categories: [], keywords: [], ...extra});

function make(properties = {}, {programs = [], custom = true} = {}) {
	const calls = [];
	const tree = path => ({id: 'root', name: 'Applications', children: [
		{kind: 'menu', id: 'sys', name: path ? 'Custom' : 'System', icon: 'applications-system', children: [
			{kind: 'item', entry: entry('a.desktop', {genericName: 'Generic A', comment: 'About A', icon: 'a-icon'})},
			{kind: 'separator'},
			{kind: 'item', entry: entry('b.desktop')},
		]},
	]});
	const services = {
		env: {PATH: '/usr/bin'},
		icons: {lookup: async (name, size) => ({url: name + '@' + size})},
		fs: {
			stat: async path => { if (programs.includes(path)) return {directory: false, executable: true}; throw Error('ENOENT'); },
			openUrl: async path => ({url: 'blob:' + path, releaseId: path}), releaseUrl: id => calls.push(['release', id]),
		},
		garcon: {load: async path => { calls.push(['load', path]); if (path && !custom) throw Error('bad menu'); return tree(path); }},
		launcher: {launch: async e => calls.push(['launch', e.id]), spawn: async argv => { calls.push(['spawn', argv]); if (argv[0] === 'broken') throw Error('No such file'); return 1; }},
	};
	return {plugin: new ApplicationsMenuPlugin(services, properties, 1, 16, 2), calls};
}

test('defaults follow class_init and the button state follows size_changed', async () => {
	const {plugin, calls} = make();
	const state = await plugin.construct();
	assert.equal(state.title, DEFAULT_TITLE);
	assert.equal(state.tooltip, DEFAULT_TITLE);
	assert.equal(state.showButtonTitle, true);
	assert.equal(state.iconSize, 32);
	assert.equal(state.icon, DEFAULT_ICON_NAME + '@32');
	assert.equal(state.editorFound, false);
	assert.equal(plugin.getProperty('menu-editor'), 'menulibre');
	assert.deepEqual(calls, [['load', undefined]]);
	for (const [key, value] of [['show-generic-names', false], ['show-menu-icons', true], ['show-tooltips', false], ['small', false], ['custom-menu', false], ['button-icon', DEFAULT_ICON_NAME]])
		assert.equal(plugin.getProperty(key), value, key);
	const small = make({small: true, 'button-title': '', 'button-icon': '/home/xfce/me.png', 'show-button-title': false});
	const s = await small.plugin.construct();
	assert.deepEqual([s.iconSize, s.title, s.tooltip, s.icon, s.showButtonTitle], [16, '', '', 'blob:/home/xfce/me.png', false]);
	small.plugin.dispose();
	assert.deepEqual(small.calls.at(-1), ['release', '/home/xfce/me.png']);
});

test('garcon menu options: generic names, icons, tooltips and the custom menu file', async () => {
	const {plugin, calls} = make({'show-generic-names': true, 'show-tooltips': true, 'show-menu-icons': false, 'custom-menu': true, 'custom-menu-file': '/etc/xdg/menus/my.menu'});
	const {nodes} = await plugin.construct();
	assert.equal(nodes[0].name, 'Custom');
	assert.equal(nodes[0].icon, '');
	assert.deepEqual(nodes[0].children.map(n => n.kind === 'item' ? [n.label, n.tooltip, n.icon] : n.kind), [['Generic A', 'About A', ''], 'separator', ['Name b.desktop', '', '']]);
	assert.deepEqual(calls, [['load', '/etc/xdg/menus/my.menu']]);
	await plugin.activate('a.desktop');
	assert.deepEqual(calls.at(-1), ['launch', 'a.desktop']);
	await assert.rejects(plugin.activate('nope.desktop'), /Unknown/);
	// custom-menu without a file, or a file that fails, uses the applications menu
	const unset = make({'custom-menu': true});
	await unset.plugin.construct();
	assert.deepEqual(unset.calls, [['load', undefined]]);
	const failing = make({'custom-menu': true, 'custom-menu-file': '/bad.menu'}, {custom: false});
	assert.equal((await failing.plugin.construct()).nodes[0].name, 'System');
	const icons = make();
	assert.equal((await icons.plugin.construct()).nodes[0].children[0].icon, 'a-icon@16');
});

test('Edit Menu finds the editor in PATH and spawns it', async () => {
	const {plugin, calls} = make({'menu-editor': 'menulibre --mode "full edit"'}, {programs: ['/usr/bin/menulibre --mode "full edit"']});
	await plugin.construct();
	assert.equal(await plugin.configureEdit(), undefined);
	assert.deepEqual(calls.at(-1), ['spawn', ['menulibre', '--mode', 'full edit']]);
	const found = make({}, {programs: ['/usr/bin/menulibre']});
	assert.equal((await found.plugin.construct()).editorFound, true);
	const broken = make({'menu-editor': 'broken'});
	await broken.plugin.construct();
	assert.deepEqual(await broken.plugin.configureEdit(), {primary: 'Failed to execute command "broken".', secondary: 'No such file'});
});

test('g_shell_parse_argv quoting, PATH lookup and the popup remote event', async () => {
	assert.deepEqual(shellParseArgv(`a 'b c' "d \\"e\\"" f\\ g`), ['a', 'b c', 'd "e"', 'f g']);
	assert.throws(() => shellParseArgv('  '), /empty/);
	assert.throws(() => shellParseArgv("a 'b"), /quote/);
	const services = {env: {PATH: '/bin:/usr/bin'}, fs: {stat: async p => { if (p === '/usr/bin/x') return {directory: false, executable: true}; throw Error(); }}};
	assert.equal(await findProgramInPath('x', services), '/usr/bin/x');
	assert.equal(await findProgramInPath('y', services), undefined);
	assert.deepEqual(applicationsMenuRemoteEvent('popup', true), {handled: true, atPointer: true});
	assert.deepEqual(applicationsMenuRemoteEvent('popup', 0), {handled: true, atPointer: false});
	assert.deepEqual(applicationsMenuRemoteEvent('show', true), {handled: false, atPointer: false});
});
