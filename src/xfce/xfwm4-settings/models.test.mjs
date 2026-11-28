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

test('tweaks launch with tile_on_move set writes wrap_windows=false once', async () => {
	// tweaks-settings.c:323-326 connects the toggled handler before the bind at 382-385
	const channel = new Channel({'/general/tile_on_move':true, '/general/urgent_blink':true, '/general/repeat_urgent_blink':true});
	const states = [];
	const model = new TweaksSettings(channel, state => states.push(state));
	await model.wmTweaksDialogConfigureWidgets();
	assert.deepEqual(channel.writes, [['/general/wrap_windows',false,'b']]);
	// the bind of urgent_blink clears the unbound repeat check, whose own
	// bind then applies the channel value
	assert.equal(states.at(-1).repeat_urgent_blink, true);
	model.dispose();
});

test('tweaks unset, removed and mismatched values follow the Glade and pspec defaults', async () => {
	const channel = new Channel({'/general/placement_ratio':20, '/general/frame_opacity':100,
		'/general/borderless_maximize':true, '/general/titleless_maximize':true, '/general/cycle_minimum':true});
	const states = [], warnings = [];
	const model = new TweaksSettings(channel, state => states.push(state), (domain, text) => warnings.push([domain, text]));
	await model.wmTweaksDialogConfigureWidgets();
	const first = states.at(-1);
	assert.equal(first.inactive_opacity, 90);
	assert.equal(first.focus_hint, false);
	assert.equal(first.cycle_tabwin_mode, false);
	assert.equal(first.placement_ratio, 20);
	await channel.resetProperty('/general/placement_ratio');
	assert.equal(states.at(-1).placement_ratio, 0);
	// removing borderless_maximize unchecks it, and its toggled handler
	// clears titleless_maximize through that binding
	await channel.resetProperty('/general/borderless_maximize');
	await settle();
	assert.equal(states.at(-1).borderless_maximize, false);
	assert.deepEqual(channel.writes.at(-1), ['/general/titleless_maximize',false,'b']);
	// int to bool transforms; a string cannot, warns and keeps the check
	await channel.setProperty('/general/cycle_minimum', 0, 'i');
	assert.equal(states.at(-1).cycle_minimum, false);
	await channel.setProperty('/general/cycle_minimum', 'yes', 's');
	assert.equal(states.at(-1).cycle_minimum, false);
	assert.deepEqual(warnings.at(-1), ['xfconf', 'Unable to transform the value of property "active" from type "gchararray" to "gboolean".']);
	model.dispose();
});

test('tweaks scales truncate like g_value_transform and own writes do not echo', async () => {
	const channel = new Channel();
	const states = [];
	const model = new TweaksSettings(channel, state => states.push(state));
	await model.wmTweaksDialogConfigureWidgets();
	await model.set('placement_ratio', 42.7);
	await model.set('frame_opacity', 99.99);
	await model.set('move_opacity', -0.5);
	assert.deepEqual(channel.writes, [['/general/placement_ratio',42,'i'], ['/general/frame_opacity',99,'i'], ['/general/move_opacity',0,'i']]);
	// the widget keeps the fraction: no echo snaps it to the written integer
	assert.equal(states.at(-1).placement_ratio, 42.7);
	const published = states.length;
	channel.emit('/general/placement_ratio', 42);
	assert.equal(states.length, published);
	await assert.rejects(model.set('placement_ratio', 'x'), /Invalid setting/);
	model.dispose();
});

test('tweaks read easy_click, activate_action and placement_mode once', async () => {
	const channel = new Channel({'/general/easy_click':'Hyper2', '/general/activate_action':'weird', '/general/placement_mode':'mouse'});
	const states = [];
	const model = new TweaksSettings(channel, state => states.push(state));
	await model.wmTweaksDialogConfigureWidgets();
	assert.deepEqual([states.at(-1).easy_click, states.at(-1).activate_action, states.at(-1).placement_mode], ['None','bring','mouse']);
	assert.deepEqual(channel.writes, []);
	const published = states.length;
	await channel.setProperty('/general/easy_click', 'Super', 's');
	await channel.setProperty('/general/placement_mode', 'center', 's');
	assert.equal(states.length, published);
	await model.cbEasyClickComboBoxChanged(6);
	assert.equal(states.at(-1).easy_click, 'Super');
	model.dispose();
});

// The names list follows workspace-settings.c: rows come only from
// /general/workspace_names, min(count, length) of them.
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
test('workspace rows come only from the names property and follow the count', async () => {
	const channel = new Channel({'/general/workspace_count':3, '/general/workspace_names':['One']});
	const rows = [];
	const model = new WorkspaceSettings(channel, () => {}, value => rows.push(value), () => {});
	await model.workspaceDialogConfigureWidgets();
	assert.deepEqual(rows.at(-1), [[1,'One']]);
	// shorter than the count: the list is padded and an edit of an existing
	// name is dropped (workspace-settings.c:127-137)
	await model.treeviewWsNamesCellEdited(0,'Main');
	await settle();
	assert.deepEqual(channel.writes.at(-1), ['/general/workspace_names',['One','Workspace 2','Workspace 3'],'av']);
	assert.deepEqual(rows.at(-1), [[1,'One'],[2,'Workspace 2'],[3,'Workspace 3']]);
	// long enough: the edit replaces, an unchanged name writes nothing
	await model.treeviewWsNamesCellEdited(2,'Third');
	await settle();
	assert.deepEqual(channel.properties['/general/workspace_names'], ['One','Workspace 2','Third']);
	const writes = channel.writes.length;
	await model.workspaceNamesUpdateXfconf(2,'Third');
	assert.equal(channel.writes.length, writes);
	await model.set('workspace_count',1);
	await settle();
	assert.deepEqual(rows.at(-1), [[1,'One']]);
	await model.set('workspace_count',3);
	await settle();
	assert.deepEqual(rows.at(-1), [[1,'One'],[2,'Workspace 2'],[3,'Third']]);
	// removal warns and keeps the rows
	await channel.resetProperty('/general/workspace_names');
	await settle();
	assert.deepEqual(rows.at(-1), [[1,'One'],[2,'Workspace 2'],[3,'Third']]);
	model.dispose(); assert.equal(channel.handlers.size, 0);
});

test('workspace names absent give no rows; an edit then writes a whole list', async () => {
	const channel = new Channel({'/general/workspace_count':2});
	const rows = [], warnings = [];
	const model = new WorkspaceSettings(channel, () => {}, value => rows.push(value), (domain, text) => warnings.push([domain, text]));
	await model.workspaceDialogConfigureWidgets();
	assert.deepEqual(model.snapshotRows(), []);
	await model.workspaceNamesUpdateXfconf(1,'Two');
	await settle();
	assert.deepEqual(channel.properties['/general/workspace_names'], ['Workspace 1','Two']);
	assert.deepEqual(rows.at(-1), [[1,'Workspace 1'],[2,'Two']]);
	// a non-string item is skipped, so the next name lands in the next free row
	const skipped = new WorkspaceSettings(new Channel({'/general/workspace_count':2, '/general/workspace_names':[5,'b']}), () => {}, () => {},
		(domain, text) => warnings.push([domain, text]));
	await skipped.workspaceDialogConfigureWidgets();
	assert.deepEqual(skipped.snapshotRows(), [[2,'b']]);
	assert.deepEqual(warnings.at(-1), ['', '(workspace names) Expected string but got gint for item 0']);
	model.dispose(); skipped.dispose();
});

test('workspace unset and removed spins use the Glade and pspec defaults', async () => {
	const channel = new Channel({'/general/workspace_count':4, '/general/margin_top':30});
	const states = [];
	const model = new WorkspaceSettings(channel, state => states.push(state), () => {}, () => {});
	await model.workspaceDialogConfigureWidgets();
	assert.equal(states.at(-1).margin_left, 0);
	await channel.resetProperty('/general/workspace_count');
	await channel.resetProperty('/general/margin_top');
	assert.equal(states.at(-1).workspace_count, 1);
	assert.equal(states.at(-1).margin_top, 0);
	model.dispose();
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
	// the launch writes the selected theme once (XW-STY-05)
	assert.deepEqual(channel.writes,[['/general/theme','Default','s'],['/general/tile_on_move',false,'b'],['/general/wrap_windows',true,'b']]);
	await assert.rejects(model.shortcutRowActivated('close_window_key','<Alt>F2'),/already assigned/);
	await model.shortcutRowActivated('close_window_key','<Alt>F2',true);
	assert.equal(shortcuts.properties['/commands/custom/<Alt>F2'],undefined);
	assert.equal(shortcuts.properties['/xfwm4/custom/<Alt>F2'],'close_window_key');
	assert.deepEqual(XfwmSettings.buttonLayoutPropertyChanged('O|HMC'),{active:['O','|','H','M','C'],hidden:['T','S']});
	assert.deepEqual(XfwmSettings.buttonLayoutPropertyChanged('O|HOO?'),{active:['|','H','O'],hidden:['T','S','M','C']});
	assert.deepEqual(XfwmSettings.buttonLayoutPropertyChanged('T|', {active:['O','|','H','M','C'],hidden:['S','T']}),{active:['T','|'],hidden:['S','O','H','M','C']});
	model.dispose(); assert.equal(shortcuts.handlers.size,0);
});

test('help wires xfce_dialog_show_help to the guest fs and launcher', async () => {
	const {Help, helpHost, DialogBridge} = await import('./help.ts');
	const uri = 'https://docs.xfce.org/help.php?version=4.21&locale=en_US&component=xfwm4&page=preferences';
	const files = new Map();
	const spawned = [];
	const fs = {
		async stat(path) {
			if (path === '/usr/bin/xfce-open') return {directory: false, executable: true};
			if (!files.has(path)) throw Error('ENOENT: ' + path);
			return {directory: false, executable: false};
		},
		async readFile(path) {
			if (!files.has(path)) throw Error('ENOENT');
			return new TextEncoder().encode(files.get(path));
		},
		async mkdir() {},
		async writeFileAtomic(path, bytes) {files.set(path, new TextDecoder().decode(bytes));},
	};
	const launcher = {async spawn(argv) {spawned.push(argv);}, async openUri() {throw Error('xfce-open should be used');}};
	const icons = {async lookup() {return undefined;}};
	const env = {HOME: '/home/user', PATH: '/usr/bin', LANG: 'en_US.UTF-8'};
	const rcPath = '/home/user/.config/xfce4/help.rc';

	// auto-online: xfce_dialog_show_help_uri launches xfce-open without asking.
	files.set(rcPath, 'auto-online=true\n');
	const quiet = new DialogBridge(() => {throw Error('no question expected');}, icons);
	await new Help(helpHost(fs, launcher, env, quiet), 'preferences', 'xfwm4-settings').show();
	assert.deepEqual(spawned, [['/usr/bin/xfce-open', '--launch', 'WebBrowser', uri]]);

	// Unset: the shared question is asked through the bridge; toggling it
	// writes help.rc and Read Online (GTK_RESPONSE_YES) spawns the browser.
	files.clear();
	spawned.length = 0;
	const sent = [];
	const bridge = new DialogBridge((type, payload) => sent.push({type, payload}), icons);
	const done = new Help(helpHost(fs, launcher, env, bridge), 'preferences', 'xfwm4-settings').show();
	while (sent.length === 0) await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(sent[0].type, 'xfce-dialog');
	assert.equal(sent[0].payload.spec.primary, 'Do you want to read the manual online?');
	const {id} = sent[0].payload;
	bridge.toggled(id, true);
	bridge.response(id, -8);
	await done;
	assert.equal(files.get(rcPath), 'auto-online=true\n\n');
	assert.deepEqual(spawned, [['/usr/bin/xfce-open', '--launch', 'WebBrowser', uri]]);
});
