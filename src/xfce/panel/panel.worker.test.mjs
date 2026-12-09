import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorker } from './panel.worker.js';

function servicesFor(config) {
	const writes = [];
	const launches = [];
	const messages = [];
	let showing = false;
	const listeners = new Set();
	const channelHandlers = [];
	const context = {
		id: 'panel-test',
		send: (type, payload) => messages.push({ type, payload: structuredClone(payload) }),
		services: {
			xfconf: { channel: () => ({
				getProperties: async () => config,
				// panel_application_init reads /configver before the first load
				getProperty: async (path, fallback) => path === '/configver' ? 2 : path in config ? config[path] : fallback,
				hasProperty: async path => path in config,
				resetProperty: async (...args) => writes.push(['reset', ...args]),
				connect: (signal, handler) => { channelHandlers.push([signal, handler]); return channelHandlers.length; }, disconnect: () => {},
				setProperty: async (...args) => writes.push(args),
			}) },
			icons: { lookup: async (name) => ({ url: 'test:' + name }), subscribe: () => () => {} },
			garcon: {
				load: async () => ({ id: 'root', name: 'Applications', children: [
					{ kind: 'item', entry: { id: 'one.desktop', name: 'One', genericName: 'Generic', icon: 'one', categories: [], keywords: [] } },
				] }),
				subscribe: () => () => {},
			},
			launcher: { launch: async (entry) => launches.push(entry.id) },
			display: { monitors: () => [{ primary: true, scale: 2 }] },
			env: { PATH: '/usr/bin:/bin', HOME: '/home/user' },
			windows: {
				getShowingDesktop: () => showing,
                list: () => [],
				showDesktop: async (value) => {
					showing = value;
					for (const callback of listeners) callback({ type: 'showing-desktop-changed', showing });
				},
				subscribe: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
			},
		},
	};
	return { context, writes, launches, messages, listeners, channelHandlers };
}

test('worker reads actual xfconf shape, prepares cached menu and forwards WM and launch actions', async () => {
	const { context, writes, launches, messages, listeners } = servicesFor({
		'/panels': [1],
		'/panels/panel-1/plugin-ids': [1, 2, 3],
		'/plugins/plugin-1': 'applicationsmenu',
		'/plugins/plugin-1/show-generic-names': true,
		'/plugins/plugin-2': 'separator',
		'/plugins/plugin-3': 'showdesktop',
	});
	const worker = await createWorker(context);
	const snapshot = messages[0].payload;
	assert.equal(snapshot.data[1].state.nodes[0].label, 'Generic');
	assert.equal(snapshot.data[3].active, false);
	await worker.receive({ type: 'plugin-event', payload: { id: 1, event: 'activate', value: 'one.desktop' } });
	assert.deepEqual(launches, ['one.desktop']);
	await worker.receive({ type: 'plugin-event', payload: { id: 3, event: 'toggled', value: true } });
	assert.equal(messages.at(-1).payload.data.active, true);
	await worker.receive({ type: 'position', payload: { id: 1, value: 'p=10;x=50;y=60' } });
	// the separator's unset size is written at load (xfce_panel_plugin_provider_set_size)
	assert.deepEqual(writes, [['/plugins/plugin-2/size', 8, 'u'], ['/panels/panel-1/position', 'p=10;x=50;y=60', 's']]);
	worker.dispose();
	assert.equal(listeners.size, 0);
});

test('worker skips unknown external plugins without emitting a broken plugin snapshot', async () => {
	const { context, messages } = servicesFor({
		'/panels': [1], '/panels/panel-1/plugin-ids': [1], '/plugins/plugin-1': 'unknownplugin',
	});
	const worker = await createWorker(context);
	worker.dispose();
	assert.equal(messages.length, 1);
	assert.equal(messages[0].payload.data[1], undefined);
});

test('plugin property changes preserve xfconf types and reject unknown keys and ranges', async () => {
	const {context,writes}=servicesFor({
		'/panels':[1],'/panels/panel-1/plugin-ids':[1,2],
		'/plugins/plugin-1':'separator','/plugins/plugin-2':'showdesktop',
	});
	const worker=await createWorker(context);
	const change=(id,key,value)=>worker.receive({type:'plugin-property',payload:{id,key,value}});
	await change(1,'style',3);
	await change(1,'size',0);
	await change(1,'expand',true);
	await change(2,'show-tooltip',false);
	await change(2,'show-on-hover',1);
	await change(2,'../../panels',true);
	assert.deepEqual(writes,[['/plugins/plugin-1/size',8,'u'],['/plugins/plugin-1/style',3,'u'],['/plugins/plugin-1/expand',true,'b'],['/plugins/plugin-2/show-tooltip',false,'b']]);
	worker.dispose();
});

test('tray inserted and removed without restarting panel; no watcher without HAVE_DBUSMENU', async () => {
	const config={'/panels':[1],'/panels/panel-1/plugin-ids':[1],'/plugins/plugin-1':'separator'};
	const {context,messages}=servicesFor(config);
	let onConfig;
	const names=[];
	const exports=new Map();
	const channel=context.services.xfconf.channel();
	channel.connect=(_name,callback)=>{onConfig=callback;return 1;};
	context.services.xfconf.channel=()=>channel;
	context.services.bus={
		exportObject:(_path,name,handlers)=>{exports.set(name,handlers);return()=>exports.delete(name);},
		subscribe:()=>()=>{},emitSignal:()=>{},call:async()=>{throw Object.assign(Error('no owner'),{name:'org.freedesktop.DBus.Error.NameHasNoOwner'});},
		requestName:async name=>names.push(name),releaseName:async name=>names.push('-'+name),
	};
	const worker=await createWorker(context);
	config['/panels/panel-1/plugin-ids']=[1,2];config['/plugins/plugin-2']='systray';config['/plugins/plugin-2/known-items']=['nm-applet'];onConfig();
	await new Promise(resolve=>setTimeout(resolve,10));
	const tray=messages.filter(m=>m.type==='snapshot').at(-1).payload.data[2];
	assert.equal(tray.name,'systray');assert.equal(tray.state.haveDbusmenu,false);assert.deepEqual(tray.state.known,['nm-applet']);
	// the wasm build (-Ddbusmenu=disabled) never owns org.kde.StatusNotifierWatcher
	assert.deepEqual(names,[]);assert.equal(exports.size,0);
	config['/panels/panel-1/plugin-ids']=[1];onConfig();
	await new Promise(resolve=>setTimeout(resolve,10));
	assert.equal(messages.filter(m=>m.type==='snapshot').at(-1).payload.data[2],undefined);
	await worker.dispose();
});

test('a bound clock property change reaches the clock alone, without reloading the panel', async () => {
	const config = {
		'/panels': [1],
		'/panels/panel-1/plugin-ids': [1],
		'/plugins/plugin-1': 'clock',
		'/plugins/plugin-1/digital-layout': 0,
	};
	const { context, messages, channelHandlers } = servicesFor(config);
	context.services.fs = {
		readDir: async () => [], stat: async () => { throw Error('ENOENT'); }, lstat: async () => { throw Error('ENOENT'); },
		readFile: async () => { throw Error('ENOENT'); }, readlink: async () => { throw Error('ENOENT'); },
	};
	const worker = await createWorker(context);
	try {
		const snapshots = () => messages.filter(m => m.type === 'snapshot').length;
		const before = snapshots();
		const changed = channelHandlers.find(([signal]) => signal === 'property-changed')[1];
		config['/plugins/plugin-1/digital-time-format'] = '23:32';
		changed({}, '/plugins/plugin-1/digital-time-format', '23:32');
		await new Promise(resolve => setTimeout(resolve, 20));
		const state = messages.filter(m => m.type === 'plugin-state' && m.payload.id === 1).at(-1)?.payload.data.state;
		assert.equal(state?.labels.at(-1).text, '23:32');
		assert.equal(snapshots(), before, 'no reload snapshot');
		// a structural change still reloads the panel
		changed({}, '/panels/panel-1/plugin-ids', [1]);
		await new Promise(resolve => setTimeout(resolve, 50));
		assert.equal(snapshots(), before + 1);
	} finally {
		await worker.dispose();
	}
});

test('garcon changes refresh applicationsmenu via plugin-state without reloading the panel', async () => {
	const config = {
		'/panels': [1],
		'/panels/panel-1/plugin-ids': [1],
		'/plugins/plugin-1': 'applicationsmenu',
	};
	const { context, messages } = servicesFor(config);
	let garconCb;
	let menuName = 'One';
	context.services.garcon = {
		load: async () => ({ id: 'root', name: 'Applications', children: [
			{ kind: 'item', entry: { id: 'one.desktop', name: menuName, genericName: 'Generic', icon: 'one', categories: [], keywords: [] } },
		] }),
		subscribe: cb => { garconCb = cb; return () => {}; },
	};
	const worker = await createWorker(context);
	try {
		const snapshots = () => messages.filter(m => m.type === 'snapshot').length;
		const before = snapshots();
		menuName = 'Two';
		garconCb();
		garconCb();
		await new Promise(resolve => setTimeout(resolve, 20));
		const state = messages.filter(m => m.type === 'plugin-state' && m.payload.id === 1).at(-1)?.payload.data.state;
		assert.equal(state?.nodes?.[0]?.label, 'Two');
		assert.equal(snapshots(), before, 'garcon update must not emit full snapshot');
	} finally {
		await worker.dispose();
	}
});

test('actions session owner updates use plugin-state instead of full panel snapshot', async () => {
	const config = {
		'/panels': [1],
		'/panels/panel-1/plugin-ids': [1],
		'/plugins/plugin-1': 'actions',
	};
	const { context, messages } = servicesFor(config);
	let ownerChanged;
	context.services.fs = {
		readDir: async () => [], stat: async () => { throw Error('ENOENT'); },
	};
	context.services.bus = {
		subscribe: (_match, cb) => { ownerChanged = cb; return () => {}; },
		call: async (_d, _p, _i, method) => [method === 'NameHasOwner' ? false : true],
	};
	const worker = await createWorker(context);
	try {
		const snapshots = () => messages.filter(m => m.type === 'snapshot').length;
		const before = snapshots();
		ownerChanged({ args: ['org.xfce.SessionManager', '', ':1.42'] });
		await new Promise(resolve => setTimeout(resolve, 20));
		const actionUpdates = messages.filter(m => m.type === 'plugin-state' && m.payload.id === 1 && m.payload.data.name === 'actions');
		assert.equal(actionUpdates.length, 1);
		assert.equal(snapshots(), before, 'actions packed must not emit full snapshot');
	} finally {
		await worker.dispose();
	}
});
