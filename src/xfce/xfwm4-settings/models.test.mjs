import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RangeDebouncer} from './range-debouncer.ts';
import {SettingsBindings} from './bindings.ts';
import {TweaksSettings} from './tweaks-settings.ts';
import {WorkspaceSettings} from './workspace-settings.ts';
import {XfwmSettings} from './xfwm4-settings.ts';

class Channel {
	constructor(properties = {}) { this.properties = {...properties}; }
	handlers = new Map();
	writes = [];
	next = 1;
	connect(name, callback) { const id = this.next++; this.handlers.set(id, [name, callback]); return id; }
	disconnect(id) { this.handlers.delete(id); }
	async getProperty(path, fallback) { return this.properties[path] ?? fallback; }
	async getProperties(base) { return Object.fromEntries(Object.entries(this.properties).filter(([p]) => p.startsWith(base + '/'))); }
	emit(path, value) {
		for (const [signal, callback] of this.handlers.values()) {
			if (signal === 'property-changed' || signal === 'property-changed::' + path) callback(this, path, value);
		}
	}
	async setProperty(path, value, signature) { this.writes.push([path, value, signature]); this.properties[path] = value; this.emit(path, value); }
	async resetProperty(path, recursive) {
		const keys=Object.keys(this.properties).filter(key=>key===path||(recursive&&key.startsWith(path+'/')));
		if(!keys.length)throw Object.assign(Error('Property does not exist'),{name:'org.xfce.Xfconf.Error.PropertyNotFound'});
		for (const key of keys) {
			if (key === path || (recursive && key.startsWith(path + '/'))) {
				delete this.properties[key]; this.emit(key, undefined);
			}
		}
	}
}

test('range debounces pointer drag but not keyboard, and disconnects', () => {
	const handlers = new Map(); let next = 1; let value = 0;
	const emit = name => { for (const [signal, fn] of handlers.values()) if (signal === name) fn(); };
	const range = { getValue: () => value, setValue: v => { value = v; emit('value-changed'); },
		connect: (name, fn) => { const id = next++; handlers.set(id, [name, fn]); return id; },
		disconnect: id => handlers.delete(id) };
	const values = [];
	const debouncer = RangeDebouncer.bind(range, v => values.push(v));
	emit('button-press-event'); range.setValue(20); range.setValue(50);
	assert.deepEqual(values, []);
	emit('button-release-event'); range.setValue(51);
	assert.deepEqual(values, [50, 51]);
	debouncer.finalize(); assert.equal(handlers.size, 0);
});

test('bind preserves a change received during snapshot fetch and removes subscription', async () => {
	const channel = new Channel({'/general/flag': false});
	const original = channel.getProperties.bind(channel);
	channel.getProperties = async base => {
		const snapshot = await original(base);
		await channel.setProperty('/general/flag', true, 'b');
		return snapshot;
	};
	const states = [];
	const binding = new SettingsBindings(channel, [{key:'flag', signature:'b', fallback:false}], s => states.push(s));
	await binding.start();
	assert.equal(states.at(-1).flag, true);
	assert.equal(states.length, 1);
	channel.emit('/general/unrelated', true);
	channel.emit('/general/flag', true);
	assert.equal(states.length, 1);
	binding.dispose(); assert.equal(channel.handlers.size, 0);
});

test('tweaks writes exact xfconf types and coupled options', async () => {
	const channel = new Channel({'/general/repeat_urgent_blink':true, '/general/titleless_maximize':true});
	const states = [];
	const model = new TweaksSettings(channel, state => states.push(state));
	await model.wmTweaksDialogConfigureWidgets();
	await model.set('urgent_blink', false);
	await model.set('borderless_maximize', false);
	await model.set('tile_on_move', true);
	await model.set('cycle_tabwin_mode', 1);
	await model.cbActivatePlacementMouseRadioToggled(true);
	await model.cbEasyClickComboBoxChanged(2);
	assert.deepEqual(channel.writes, [
		['/general/repeat_urgent_blink',false,'b'], ['/general/urgent_blink',false,'b'],
		['/general/titleless_maximize',false,'b'], ['/general/borderless_maximize',false,'b'],
		['/general/wrap_windows',false,'b'], ['/general/tile_on_move',true,'b'],
		['/general/cycle_tabwin_mode',1,'i'], ['/general/placement_mode','mouse','s'], ['/general/easy_click','Control','s'],
	]);
	await channel.setProperty('/general/placement_ratio', 42, 'i');
	assert.equal(states.at(-1).placement_ratio, 42);
	model.dispose(); assert.equal(channel.handlers.size, 0);
});

test('external toggles invoke dependent xfconf writes after initial binding', async () => {
	const channel = new Channel({'/general/urgent_blink':true, '/general/repeat_urgent_blink':true,
		'/general/borderless_maximize':true, '/general/titleless_maximize':true, '/general/tile_on_move':false});
	const model = new TweaksSettings(channel, () => {});
	await model.wmTweaksDialogConfigureWidgets();
	assert.deepEqual(channel.writes, []);
	await channel.setProperty('/general/urgent_blink',false,'b');
	await channel.setProperty('/general/borderless_maximize',false,'b');
	await channel.setProperty('/general/tile_on_move',true,'b');
	assert.deepEqual(channel.writes,[['/general/urgent_blink',false,'b'],['/general/repeat_urgent_blink',false,'b'],
		['/general/borderless_maximize',false,'b'],['/general/titleless_maximize',false,'b'],
		['/general/tile_on_move',true,'b'],['/general/wrap_windows',false,'b']]);
	model.dispose();
});

test('workspace names extend with defaults and survive shrinking', async () => {
	const channel = new Channel({'/general/workspace_count':3, '/general/workspace_names':['One']});
	const states = [];
	const model = new WorkspaceSettings(channel, state => states.push(state));
	await model.workspaceDialogConfigureWidgets();
	assert.deepEqual(states.at(-1).workspace_names, ['One','Workspace 2','Workspace 3']);
	await model.treeviewWsNamesCellEdited(0,'Main');
	assert.deepEqual(channel.properties['/general/workspace_names'], ['Main','Workspace 2','Workspace 3']);
	await model.treeviewWsNamesCellEdited(2,'Third');
	await model.set('workspace_count',1);
	assert.deepEqual(states.at(-1).workspace_names, ['Main']);
	await model.set('workspace_count',3);
	assert.deepEqual(states.at(-1).workspace_names, ['Main','Workspace 2','Third']);
	assert.equal(channel.writes[0][2], 'av');
	model.dispose(); assert.equal(channel.handlers.size, 0);
});

test('window manager themes, coupled wrap option and shortcut defaults', async () => {
	const channel = new Channel();
	const shortcuts = new Channel({'/providers':['commands'], '/xfwm4/default/<Alt>F4':'close_window_key',
		'/commands/custom/override':true,'/commands/custom/<Alt>F2':'appfinder'});
	const themes = []; const rows = [];
	const files = {
		readDir: async path => path === '/usr/share/themes' ? ['Arc','Default','NotATheme'] : [],
		stat: async path => { if (path.includes('NotATheme')) throw Error('missing'); return {directory:false}; },
		readFile: async path => new TextEncoder().encode(path.includes('Arc') ? 'button_layout=O|C' : ''),
	};
	const model = new XfwmSettings(channel, shortcuts, files, {}, () => {}, value => themes.push(value), value => rows.push(value));
	await model.constructed();
	assert.deepEqual(themes.at(-1).map(t=>[t.name,t.buttonLayout]), [['Default',true],['Arc',false]]);
	assert.equal(rows.at(-1).find(row=>row.feature==='close_window_key').shortcut,'<Alt>F4');
	await model.set('wrap_windows',true);
	assert.deepEqual(channel.writes,[['/general/tile_on_move',false,'b'],['/general/wrap_windows',true,'b']]);
	await assert.rejects(model.shortcutRowActivated('close_window_key','<Alt>F2'),/already assigned/);
	await model.shortcutRowActivated('close_window_key','<Alt>F2',true);
	assert.equal(shortcuts.properties['/commands/custom/<Alt>F2'],undefined);
	assert.equal(shortcuts.properties['/xfwm4/custom/<Alt>F2'],'close_window_key');
	assert.deepEqual(XfwmSettings.buttonLayoutPropertyChanged('O|HMC'),{active:['O','|','H','M','C'],hidden:['T','S']});
	assert.deepEqual(XfwmSettings.buttonLayoutPropertyChanged('O|HOO?'),{active:['|','H','O'],hidden:['T','S','M','C']});
	assert.deepEqual(XfwmSettings.buttonLayoutPropertyChanged('T|', {active:['O','|','H','M','C'],hidden:['S','T']}),{active:['T','|'],hidden:['S','O','H','M','C']});
	model.dispose(); assert.equal(shortcuts.handlers.size,0);
});

test('help preferences use the guest config file and upstream redirect', async () => {
	const {Help} = await import('./help.ts');
	const files = new Map();
	const urls = [];
	const fs = {
		async readFile(path) {
			if (!files.has(path)) throw Error('ENOENT');
			return new TextEncoder().encode(files.get(path));
		},
		async mkdir() {},
		async writeFileAtomic(path, bytes) {files.set(path, new TextDecoder().decode(bytes));},
	};
	const help = new Help(fs,{openUri: async url=>urls.push(url)},{HOME:'/home/user',LANG:'en_US.UTF-8'},'preferences');
	const path='/home/user/.config/xfce4/help.rc';
	assert.equal(await help.autoOnline(),false);
	files.set(path,'other=untouched\n');
	await help.autoToggled(true);
	assert.equal(await help.autoOnline(),true);
	assert.match(files.get(path),/other=untouched/);
	await help.response(false);
	assert.equal(await help.autoOnline(),false);
	await help.response(true);
	assert.deepEqual(urls,['https://docs.xfce.org/help.php?version=4.21&locale=en_US&component=xfwm4&page=preferences']);
});
