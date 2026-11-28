import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	PanelPluginExternal, ProviderPropType, ProviderSignal, PluginExit, OFFSCREEN, SIGTERM, SIGUSR1,
	gvalueFromVariant, wIfExited, wExitStatus, wIfSignaled, wTermSig,
} from './panel-plugin-external.ts';
import {
	gvaluePropToGvariant, resetRemoteEventHandles, panelDbusWrapperPath, PANEL_DBUS_WRAPPER_INTERFACE,
	PANEL_DBUS_EXTERNAL_INTERFACE, panelDbusPluginName, panelDbusPluginPath,
} from './panel-plugin-external-wrapper.ts';
import { PanelPluginExternalWrapperBroadway } from './panel-plugin-external-wrapper-broadway.ts';
import {
	ExternalPlugins, lookupExternalModule, panelScreenPosition, providerInfoOf, pluginDesktopDirs, externalSeam,
} from './panel-plugin-external-host.ts';
import { SnapPosition } from './panel-window.ts';
import { XfceScreenPosition } from './vgtk-panel/libxfce4panel-enums.ts';

const exited = code => code << 8;
const signaled = signal => signal;
const flush = () => new Promise(resolve => setImmediate(resolve));

function fakeBus() {
	const objects = new Map(), signals = [], subscriptions = [], calls = [];
	return {
		objects, signals, subscriptions, calls,
		exportObject(path, iface, handlers, options) {
			const key = path + ' ' + iface;
			if (objects.has(key)) throw Error('Duplicate D-Bus interface: ' + key);
			objects.set(key, { handlers, options });
			return () => objects.delete(key);
		},
		emitSignal(path, iface, member, signature, args) { signals.push({ path, iface, member, signature, args }); },
		subscribe(match, callback) {
			const record = { match, callback };
			subscriptions.push(record);
			return () => subscriptions.splice(subscriptions.indexOf(record), 1);
		},
		emitFromWrapper(member, args = []) {
			for (const { match, callback } of [...subscriptions]) if (match.member === member) callback({ ...match, signature: '', args });
		},
		async call(...args) { calls.push(args); return [false]; },
		async requestName() {}, async releaseName() {},
	};
}

function fakeScheduler() {
	let now = 1000;
	const timeouts = [], idles = [];
	return {
		timeouts, idles,
		advance(seconds) { now += seconds; },
		timeout(ms, callback) { const t = { ms, callback, cancelled: false, cancel() { this.cancelled = true; } }; timeouts.push(t); return t; },
		idle(callback) { const t = { callback, cancelled: false, cancel() { this.cancelled = true; } }; idles.push(t); return t; },
		now: () => now,
		runTimeouts() { for (const t of timeouts.splice(0)) if (!t.cancelled && t.callback()) timeouts.push(t); },
		runIdles() { for (const t of idles.splice(0)) if (!t.cancelled) t.callback(); },
	};
}

function fakeHost() {
	let nextPid = 100;
	const exits = new Map();
	const host = {
		spawned: [], killed: [], signals: [], infos: 0, asked: [], messages: [], warnings: [], criticals: [], answer: true,
		async spawn(argv) { const pid = nextPid++; host.spawned.push({ pid, argv }); return pid; },
		waitForExit(pid) { return new Promise(resolve => exits.set(pid, resolve)); },
		exit(pid, status) { exits.get(pid)(status); },
		async kill(pid, signal) { host.killed.push([pid, signal]); },
		emitProviderSignal(signal) { host.signals.push(signal); },
		setProviderInfo() { host.infos++; },
		async askRestart(primary, secondary) { host.asked.push([primary, secondary]); return host.answer; },
		message: m => host.messages.push(m), warning: m => host.warnings.push(m), critical: m => host.criticals.push(m),
	};
	return host;
}

const module = { name: 'docklike', filename: '/usr/lib/xfce4/panel/plugins/libdocklike.so', displayName: 'Docklike Taskbar', comment: 'A modern, minimalist taskbar for Xfce', api: '2.0' };

function makeView() {
	const view = { requests: [], pointer: [] };
	view.setSizeRequest = (w, h) => view.requests.push([w, h]);
	view.pointerEnter = () => view.pointer.push('enter');
	view.pointerLeave = () => view.pointer.push('leave');
	return view;
}

function make(id = 5) {
	resetRemoteEventHandles();
	const bus = fakeBus(), host = fakeHost(), scheduler = fakeScheduler(), view = makeView();
	const plugin = new PanelPluginExternalWrapperBroadway(module, id, null, host, bus, view, scheduler);
	return { bus, host, scheduler, view, plugin };
}

const sets = bus => bus.signals.filter(s => s.member === 'Set').map(s => s.args[0].map(([type, v]) => [type, v.signature, v.value]));

test('external wrapper exports org.xfce.Panel.Wrapper and subscribes to the plug at its plugin name', () => {
	const { bus, plugin } = make(5);
	assert.equal(panelDbusWrapperPath(5), '/org/xfce/Panel/Wrapper/5');
	const exported = bus.objects.get('/org/xfce/Panel/Wrapper/5 ' + PANEL_DBUS_WRAPPER_INTERFACE);
	assert.ok(exported);
	assert.deepEqual(exported.options.methods, { ProviderSignal: { inSignature: 'u', outSignature: '' }, RemoteEventResult: { inSignature: 'ub', outSignature: '' } });
	assert.match(exported.options.introspectionXml, /<signal name="Set"><arg name="values" type="a\(uv\)"\/>/);
	assert.deepEqual(bus.subscriptions.map(s => s.match.member), ['SetRequisition', 'Embedded', 'PointerEnter', 'PointerLeave']);
	assert.equal(panelDbusPluginName(5), 'org.xfce.PanelPlugin5');
	assert.equal(panelDbusPluginPath(5), '/org/xfce/PanelPlugin5');
	assert.ok(bus.subscriptions.every(s => s.match.sender === 'org.xfce.PanelPlugin5' && s.match.path === '/org/xfce/PanelPlugin5' && s.match.interfaceName === PANEL_DBUS_EXTERNAL_INTERFACE));
	plugin.dispose();
	assert.equal(bus.objects.size, 0);
	assert.equal(bus.subscriptions.length, 0);
});

test('external realize spawns wrapper-2.0 with the Broadway argv', async () => {
	const { host, plugin } = make(5);
	plugin.realize();
	await flush();
	assert.deepEqual(host.spawned[0].argv, ['/usr/lib/xfce4/panel/wrapper-2.0', module.filename, '5', '0', 'docklike', 'Docklike Taskbar', module.comment]);
	assert.equal(plugin.getPid(), 100);
});

test('external queue waits for Embedded, then goes out as one Set batch in order', async () => {
	const { bus, plugin } = make();
	plugin.setLocked(false);
	plugin.setMode(1);
	plugin.setSize(30);
	plugin.setOpacity(0.5);
	plugin.realize();
	await flush();
	assert.equal(sets(bus).length, 0);
	assert.equal(plugin.orientation, 'vertical');
	bus.emitFromWrapper('Embedded');
	assert.equal(plugin.getEmbedded(), true);
	assert.deepEqual(sets(bus), [[
		[ProviderPropType.SetLocked, 'b', false], [ProviderPropType.SetMode, 'i', 1],
		[ProviderPropType.SetSize, 'i', 30], [ProviderPropType.SetOpacity, 'd', 0.5],
	]]);
	plugin.setDarkMode(true);
	plugin.showConfigure();
	assert.deepEqual(sets(bus).slice(1), [[[ProviderPropType.SetDarkMode, 'b', true]], [[ProviderPropType.ActionShowConfigure, 'b', false]]]);
	assert.equal(bus.signals.every(s => s.path === '/org/xfce/Panel/Wrapper/5' && s.iface === 'org.xfce.Panel.Wrapper' && s.signature === 'a(uv)'), true);
});

test('external sensitivity follows notify::sensitive only on change', () => {
	const { plugin } = make();
	plugin.setSensitive(true);
	assert.equal(plugin.queuedProperties().length, 0);
	plugin.setSensitive(false);
	assert.deepEqual(plugin.queuedProperties(), [{ type: ProviderPropType.SetSensitive, value: { type: 'boolean', value: false } }]);
});

test('external child exit statuses: success, restart request, removal and crash restart dialog', async () => {
	const { host, plugin, scheduler } = make();
	plugin.realize();
	await flush();
	// normal exit, do not try to restart
	host.exit(100, exited(PluginExit.Success));
	await flush();
	assert.equal(plugin.getPid(), 0);
	assert.equal(scheduler.timeouts.length, 0);

	// the panel asked for a restart: respawn after 100 ms, no dialog
	const second = make();
	second.plugin.realize(); await flush();
	second.host.exit(100, exited(PluginExit.SuccessAndRestart)); await flush();
	assert.equal(second.scheduler.timeouts[0].ms, 100);
	second.scheduler.runTimeouts(); await flush();
	assert.equal(second.host.spawned.length, 2);
	assert.equal(second.host.infos, 1);
	assert.equal(second.host.asked.length, 0);

	// a crash: automatic restart once, the dialog within 60 s
	const third = make();
	third.plugin.realize(); await flush();
	third.host.exit(100, signaled(11)); await flush();
	assert.match(third.host.messages[0], /^Plugin docklike-5 has been automatically restarted after crash\.$/);
	third.scheduler.runTimeouts(); await flush();
	third.scheduler.advance(10);
	third.host.answer = false;
	third.host.exit(101, exited(PluginExit.Failure)); await flush();
	assert.deepEqual(third.host.asked[0], [
		'Plugin "Docklike Taskbar" unexpectedly left the panel, do you want to restart it?',
		'The plugin restarted more than once in the last 60 seconds. If you press Execute the panel will try to restart the plugin otherwise it will be permanently removed from the panel.',
	]);
	assert.equal(third.scheduler.timeouts.length, 0);
	third.scheduler.runIdles();
	assert.deepEqual(third.host.signals, [ProviderSignal.RemovePlugin]);

	// after more than 60 s the crash restarts automatically again
	const fourth = make();
	fourth.plugin.realize(); await flush();
	fourth.host.exit(100, exited(PluginExit.Failure)); await flush();
	fourth.scheduler.runTimeouts(); await flush();
	fourth.scheduler.advance(61);
	fourth.host.exit(101, exited(PluginExit.Failure)); await flush();
	assert.equal(fourth.host.asked.length, 0);
	assert.equal(fourth.host.messages.length, 2);
});

test('external startup failures remove the plugin, SIGUSR1 restarts it quietly', async () => {
	for (const code of [PluginExit.ArgumentsFailed, PluginExit.PreinitFailed, PluginExit.CheckFailed, PluginExit.NoProvider]) {
		const { host, plugin, scheduler } = make();
		plugin.realize(); await flush();
		host.exit(100, exited(code)); await flush();
		assert.match(host.warnings[0], new RegExp('^Plugin docklike-5 exited with status ' + code + ', removing from panel configuration$'));
		scheduler.runIdles();
		assert.deepEqual(host.signals, [ProviderSignal.RemovePlugin]);
	}
	const { host, plugin, scheduler } = make();
	plugin.realize(); await flush();
	host.exit(100, signaled(SIGUSR1)); await flush();
	assert.equal(host.messages.length, 0);
	assert.equal(scheduler.timeouts.length, 1);
	// NAME_LOST is not in the switch: the restart question applies
	const lost = make();
	lost.plugin.realize(); await flush();
	lost.host.exit(100, exited(PluginExit.NameLost)); await flush();
	assert.equal(lost.host.messages.length, 1);
});

test('external unrealize and restart: queued quit when embedded, signals otherwise', async () => {
	const a = make();
	a.plugin.realize(); await flush();
	a.plugin.unrealize();
	assert.deepEqual(a.host.killed, [[100, SIGTERM]]);
	const b = make();
	b.plugin.realize(); await flush();
	b.bus.emitFromWrapper('Embedded');
	b.plugin.unrealize();
	assert.deepEqual(sets(b.bus).at(-1), [[ProviderPropType.ActionQuit, 'b', false]]);
	// a respawn waits while the old child is still there
	b.plugin.realize();
	assert.equal(b.scheduler.timeouts.length, 1);
	b.scheduler.runTimeouts();
	assert.equal(b.scheduler.timeouts.length, 1);
	b.host.exit(100, exited(PluginExit.Success)); await flush();
	b.scheduler.runTimeouts(); await flush();
	assert.equal(b.host.spawned.length, 2);

	const c = make();
	c.plugin.realize(); await flush();
	c.plugin.setSize(10);
	c.plugin.restart();
	assert.equal(c.plugin.queuedProperties().length, 0);
	assert.deepEqual(c.host.killed, [[100, SIGUSR1]]);
	c.bus.emitFromWrapper('Embedded');
	c.plugin.restart();
	assert.deepEqual(sets(c.bus).at(-1), [[ProviderPropType.ActionQuitForRestart, 'b', false]]);
});

test('external remote events carry a fresh handle and the upstream empty variant', () => {
	const { bus, plugin } = make();
	const handle = { value: 0 };
	assert.equal(plugin.remoteEvent('popup', null, handle), true);
	assert.equal(handle.value, 1);
	assert.equal(plugin.remoteEvent('show', { signature: 'b', value: true }, handle), true);
	assert.equal(handle.value, 2);
	const events = bus.signals.filter(s => s.member === 'RemoteEvent');
	assert.deepEqual(events.map(s => [s.signature, s.args]), [
		['svu', ['popup', { signature: 'v', value: { signature: 'y', value: 0 } }, 1]],
		['svu', ['show', { signature: 'b', value: true }, 2]],
	]);
	const results = [];
	plugin.connectRemoteEventResult((h, r) => results.push([h, r]));
	bus.objects.get('/org/xfce/Panel/Wrapper/5 org.xfce.Panel.Wrapper').handlers.RemoteEventResult([2, true]);
	assert.deepEqual(results, [[2, true]]);
});

test('external provider signals: configure and about flags stay in the wrapper, the rest reach the panel', () => {
	const { bus, host, plugin } = make();
	const { handlers } = bus.objects.get('/org/xfce/Panel/Wrapper/5 org.xfce.Panel.Wrapper');
	assert.equal(plugin.getShowConfigure(), false);
	handlers.ProviderSignal([ProviderSignal.ShowConfigure]);
	handlers.ProviderSignal([ProviderSignal.ShowAbout]);
	handlers.ProviderSignal([ProviderSignal.ExpandPlugin]);
	assert.equal(plugin.getShowConfigure(), true);
	assert.equal(plugin.getShowAbout(), true);
	assert.deepEqual(host.signals, [ProviderSignal.ExpandPlugin]);
});

test('external Broadway geometry: root position of the slot, offscreen when hidden, monitor once', () => {
	const { bus, plugin, view } = make();
	bus.emitFromWrapper('Embedded');
	const window = { allocation: { x: 40, y: 2, width: 120, height: 26 }, origin: { x: 300, y: 742 }, visible: true, monitor: 0, monitors: 1 };
	plugin.sizeAllocate(window);
	// embedded: each queued property goes out at once
	assert.deepEqual(sets(bus), [[[ProviderPropType.SetMonitor, 'i', 0]], [[ProviderPropType.SetGeometry, '(iiii)', [340, 744, 120, 26]]]]);
	const count = bus.signals.length;
	plugin.windowConfigured(window);
	assert.equal(bus.signals.length, count);
	plugin.windowConfigured({ ...window, visible: false });
	assert.deepEqual(sets(bus).flat().at(-1), [ProviderPropType.SetGeometry, '(iiii)', [OFFSCREEN, OFFSCREEN, 120, 26]]);
	bus.emitFromWrapper('SetRequisition', [[34, 28]]);
	assert.deepEqual(view.requests, [[34, 28]]);
	assert.deepEqual(plugin.requisition, { width: 34, height: 28 });
	bus.emitFromWrapper('PointerEnter');
	bus.emitFromWrapper('PointerLeave');
	assert.deepEqual(view.pointer, ['enter', 'leave']);
});

test('external Embedded after a respawn resets the geometry and resends it', async () => {
	const { bus, plugin } = make();
	const window = { allocation: { x: 0, y: 0, width: 50, height: 26 }, origin: { x: 10, y: 20 }, visible: true, monitor: 1, monitors: 2 };
	plugin.sizeAllocate(window);
	assert.deepEqual(plugin.queuedProperties().map(p => [p.type, p.value.value]), [[ProviderPropType.SetMonitor, 1], [ProviderPropType.SetGeometry, { signature: '(iiii)', value: [10, 20, 50, 26] }]]);
	bus.emitFromWrapper('Embedded');
	assert.equal(plugin.queuedProperties().length, 0);
	// the queued batch, then monitor and geometry again after the reset
	assert.deepEqual(sets(bus).map(batch => batch.map(p => p[0])), [[ProviderPropType.SetMonitor, ProviderPropType.SetGeometry], [ProviderPropType.SetMonitor], [ProviderPropType.SetGeometry]]);
	// SET_MONITOR with no monitor is the loop end, n_monitors
	plugin.sizeAllocate({ ...window, monitor: null });
	assert.deepEqual(sets(bus).at(-1), [[ProviderPropType.SetMonitor, 'i', 2]]);
});

test('external pointer_is_outside is TRUE until embedded, then asks the plug', async () => {
	const { bus, plugin } = make();
	assert.equal(await plugin.pointerIsOutside(), true);
	bus.emitFromWrapper('Embedded');
	assert.equal(await plugin.pointerIsOutside(), false);
	assert.deepEqual(bus.calls[0], ['org.xfce.PanelPlugin5', '/org/xfce/PanelPlugin5', 'org.xfce.Panel.External', 'PointerIsOutside', '', []]);
});

test('external GValue and GVariant conversions follow GDBus', () => {
	assert.deepEqual(gvaluePropToGvariant({ type: 'int', value: 3 }), { signature: 'i', value: 3 });
	assert.deepEqual(gvaluePropToGvariant({ type: 'uint64', value: 3n }), { signature: 't', value: 3n });
	assert.deepEqual(gvaluePropToGvariant({ type: 'variant', value: { signature: '(iiii)', value: [1, 2, 3, 4] } }), { signature: '(iiii)', value: [1, 2, 3, 4] });
	assert.equal(gvaluePropToGvariant({ type: 'strv', value: [] }), null);
	assert.deepEqual(gvalueFromVariant({ signature: 'x', value: 5n }), { type: 'int64', value: 5n });
	assert.deepEqual(gvalueFromVariant({ signature: 's', value: 'a' }), { type: 'string', value: 'a' });
	assert.deepEqual(gvalueFromVariant({ signature: '(ii)', value: [1, 2] }), { type: 'variant', value: { signature: '(ii)', value: [1, 2] } });
	// an unconvertible property drops the whole Set batch, as upstream returns early
	const { bus, plugin } = make();
	bus.emitFromWrapper('Embedded');
	plugin.queueAdd(ProviderPropType.SetSize, { type: 'strv', value: ['x'] });
	assert.equal(sets(bus).length, 0);
	assert.equal(wIfExited(exited(7)), true);
	assert.equal(wExitStatus(exited(7)), 7);
	assert.equal(wIfSignaled(signaled(15)), true);
	assert.equal(wTermSig(signaled(15)), 15);
});

test('external screen position and provider info come from the panel properties', () => {
	assert.equal(panelScreenPosition(SnapPosition.S, true), XfceScreenPosition.S);
	assert.equal(panelScreenPosition(SnapPosition.S, false), XfceScreenPosition.FloatingV);
	assert.equal(panelScreenPosition(SnapPosition.W, false), XfceScreenPosition.W);
	assert.equal(panelScreenPosition(SnapPosition.NE, false), XfceScreenPosition.NeV);
	assert.equal(panelScreenPosition(SnapPosition.None, true), XfceScreenPosition.FloatingH);
	const info = providerInfoOf({ id: 1, properties: { position: 'p=10;x=0;y=0', size: 30, nrows: 2, 'icon-size': 16, 'leave-opacity': 80 }, plugins: [] }, true, true);
	assert.deepEqual(info, { locked: false, mode: 0, screenPosition: XfceScreenPosition.S, size: 30, iconSize: 16, darkMode: true, nrows: 2, opacity: 0.8 });
});

function fakeFiles(entries) {
	return {
		async readDir() { return null; },
		async readText(path) { return entries[path] ?? null; },
		async exists(path) { return path in entries; },
	};
}

const docklikeDesktop = '[Xfce Panel]\nType=X-XFCE-PanelPlugin\nEncoding=UTF-8\nName=Docklike Taskbar\nComment=A modern, minimalist taskbar for Xfce\nIcon=view-grid\nX-XFCE-Internal=false\nX-XFCE-Module=docklike\nX-XFCE-API=2.0\n';
const files = fakeFiles({
	'/usr/share/xfce4/panel/plugins/docklike.desktop': docklikeDesktop,
	'/usr/lib/xfce4/panel/plugins/libdocklike.so': '',
	'/usr/share/xfce4/panel/plugins/nolib.desktop': docklikeDesktop.replace('X-XFCE-Module=docklike', 'X-XFCE-Module=nolib'),
});

test('external module lookup: an installed library outside the panel runs in the wrapper', async () => {
	assert.deepEqual(pluginDesktopDirs({ HOME: '/home/u', XDG_DATA_DIRS: '/usr/share' }), ['/home/u/.local/share/xfce4/panel/plugins', '/usr/share/xfce4/panel/plugins']);
	const env = { HOME: '/home/u', XDG_DATA_DIRS: '/usr/share' };
	const module = await lookupExternalModule(files, env, 'docklike');
	assert.equal(module.getFilename(), '/usr/lib/xfce4/panel/plugins/libdocklike.so');
	assert.equal(module.getDisplayName(), 'Docklike Taskbar');
	assert.equal(await lookupExternalModule(files, env, 'nolib'), null);
	assert.equal(await lookupExternalModule(files, env, 'clock'), null);
	assert.equal(await lookupExternalModule(files, env, '../x'), null);
});

test('external seam needs a child watch', () => {
	const services = { launcher: { spawn: async () => 1 }, bus: fakeBus(), processes: { signal: async () => {} } };
	assert.equal(externalSeam(services), null);
	services.launcher.waitForExit = async () => 0;
	assert.ok(externalSeam(services));
});

test('external plugins host: sync, provider info diff, provider signals and removal', async () => {
	resetRemoteEventHandles();
	const bus = fakeBus(), host = fakeHost(), scheduler = fakeScheduler();
	const sent = [], removed = [];
	const seam = { bus, spawn: host.spawn, waitForExit: pid => host.waitForExit(pid), kill: host.kill };
	const services = { env: { HOME: '/home/u', XDG_DATA_DIRS: '/usr/share' }, fs: {}, launcher: {}, bus, processes: {} };
	const changed = [];
	const app = { send: (type, payload) => sent.push([type, payload]), changed: (id, data) => changed.push([id, { ...data }]), removePlugin: async (panel, id, name) => removed.push([panel, id, name]) };
	const externals = new ExternalPlugins(services, seam, app, { scheduler }, files);
	const config = { darkMode: false, panels: [{ id: 1, properties: { position: 'p=10;x=0;y=0', size: 30 }, plugins: [{ id: 7, name: 'docklike', properties: {} }, { id: 8, name: 'clock', properties: {} }] }] };
	const modules = await externals.resolve(config);
	assert.deepEqual([...modules.keys()], [7]);
	externals.sync(config, modules);
	await flush();
	assert.equal(host.spawned.length, 1);
	const plugin = externals.plugin(7);
	assert.deepEqual(plugin.queuedProperties().map(p => p.type), [ProviderPropType.SetLocked, ProviderPropType.SetOpacity, ProviderPropType.SetMode, ProviderPropType.SetScreenPosition, ProviderPropType.SetSize, ProviderPropType.SetIconSize, ProviderPropType.SetDarkMode, ProviderPropType.SetNrows]);
	bus.emitFromWrapper('Embedded');
	// a changed size only sends the size
	const resized = { ...config, panels: [{ ...config.panels[0], properties: { ...config.panels[0].properties, size: 40 } }] };
	externals.sync(resized, modules);
	assert.deepEqual(sets(bus).at(-1), [[ProviderPropType.SetSize, 'i', 40]]);
	assert.equal(host.spawned.length, 1);
	// view messages
	assert.equal(externals.receive('external-geometry', { id: 7, window: { allocation: { x: 1, y: 2, width: 3, height: 4 }, origin: { x: 0, y: 0 }, visible: true, monitor: 0, monitors: 1 } }), true);
	assert.deepEqual(sets(bus).flat().at(-1), [ProviderPropType.SetGeometry, '(iiii)', [1, 2, 3, 4]]);
	externals.receive('external-hidden', { id: 7, hidden: true });
	assert.deepEqual(sets(bus).at(-1), [[ProviderPropType.EventHidden, 'b', true]]);
	assert.equal(externals.receive('plugin-event', { id: 7 }), false);
	// provider signals through D-Bus
	const { handlers } = bus.objects.get('/org/xfce/Panel/Wrapper/7 org.xfce.Panel.Wrapper');
	handlers.ProviderSignal([ProviderSignal.ExpandPlugin]);
	handlers.ProviderSignal([ProviderSignal.LockPanel]);
	handlers.ProviderSignal([ProviderSignal.PanelPreferences]);
	await flush();
	assert.deepEqual(changed.map(([id, data]) => [id, data.expand]), [[7, true]]);
	assert.deepEqual(sent.filter(([t]) => t !== 'external-requisition'), [
		['external-autohide', { id: 7, freeze: true }],
		['open-preferences', { id: 1 }],
	]);
	assert.equal(externals.data(7).expand, true);
	// remote events reach the first matching plugin
	assert.equal(externals.remoteEvent('docklike', 'popup', null), true);
	assert.equal(externals.remoteEvent('clock', 'popup', null), undefined);
	// the restart dialog goes through the view
	const asked = externals['askRestart'](7, 'p', 's');
	const [, payload] = sent.at(-1);
	assert.deepEqual(sent.at(-1), ['external-restart', { id: 7, serial: payload.serial, primary: 'p', secondary: 's' }]);
	externals.receive('external-restart-response', { id: 7, serial: payload.serial, execute: false });
	assert.equal(await asked, false);
	// removal: removed () goes to the plugin, then the configuration
	handlers.ProviderSignal([ProviderSignal.RemovePlugin]);
	await flush();
	assert.deepEqual(sets(bus).slice(-2), [[[ProviderPropType.ActionRemoved, 'b', false]], [[ProviderPropType.ActionQuit, 'b', false]]]);
	assert.deepEqual(removed, [[1, 7, 'docklike']]);
	assert.equal(externals.has(7), false);
	assert.equal(bus.objects.size, 0);
	externals.dispose();
});

test('external plugins host: leaving the configuration unrealizes and finalizes', async () => {
	resetRemoteEventHandles();
	const bus = fakeBus(), host = fakeHost();
	const seam = { bus, spawn: host.spawn, waitForExit: pid => host.waitForExit(pid), kill: host.kill };
	const externals = new ExternalPlugins({ env: {}, bus }, seam, { send() {}, changed() {}, async removePlugin() {} }, { scheduler: fakeScheduler() }, files);
	const config = { darkMode: false, panels: [{ id: 1, properties: {}, plugins: [{ id: 7, name: 'docklike', properties: {} }] }] };
	const modules = await externals.resolve(config);
	externals.sync(config, modules);
	await flush();
	externals.sync({ darkMode: false, panels: [{ id: 1, properties: {}, plugins: [] }] }, new Map());
	assert.deepEqual(host.killed, [[100, SIGTERM]]);
	assert.equal(bus.objects.size, 0);
	externals.dispose();
});
