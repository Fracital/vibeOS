import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorker } from './panel.worker.js';

function servicesFor(config) {
	const writes = [];
	const launches = [];
	const messages = [];
	let showing = false;
	const listeners = new Set();
	const context = {
		id: 'panel-test',
		send: (type, payload) => messages.push({ type, payload: structuredClone(payload) }),
		services: {
			xfconf: { channel: () => ({
				getProperties: async () => config,
				connect: () => 1, disconnect: () => {},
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
	return { context, writes, launches, messages, listeners };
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
	assert.equal(snapshot.data[1].nodes[0].label, 'Generic');
	assert.equal(snapshot.data[3].active, false);
	await worker.receive({ type: 'plugin-event', payload: { id: 1, event: 'activate', value: 'one.desktop' } });
	assert.deepEqual(launches, ['one.desktop']);
	await worker.receive({ type: 'plugin-event', payload: { id: 3, event: 'toggled', value: true } });
	assert.equal(messages.at(-1).payload.data.active, true);
	await worker.receive({ type: 'position', payload: { id: 1, value: 'p=10;x=50;y=60' } });
	assert.deepEqual(writes, [['/panels/panel-1/position', 'p=10;x=50;y=60', 's']]);
	worker.dispose();
	assert.equal(listeners.size, 0);
});

test('worker refuses incomplete and external configs before emitting a panel snapshot', async () => {
	for (const name of ['docklike', 'whiskermenu']) {
		const { context, messages } = servicesFor({
			'/panels': [1], '/panels/panel-1/plugin-ids': [1], '/plugins/plugin-1': name,
		});
		await assert.rejects(createWorker(context), /not implemented/);
		assert.equal(messages.length, 0);
	}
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
	assert.deepEqual(writes,[['/plugins/plugin-1/style',3,'u'],['/plugins/plugin-1/expand',true,'b'],['/plugins/plugin-2/show-tooltip',false,'b']]);
	worker.dispose();
});

test('watcher starts and stops when tray is inserted and removed without restarting panel', async () => {
	const config={'/panels':[1],'/panels/panel-1/plugin-ids':[1],'/plugins/plugin-1':'separator'};
	const {context,messages}=servicesFor(config);
	let onConfig,subscribed=false;
	const names=[];
	const exports=new Map();
	const channel=context.services.xfconf.channel();
	channel.connect=(_name,callback)=>{onConfig=callback;return 1;};
	context.services.xfconf.channel=()=>channel;
	context.services.bus={
		exportObject:(_path,name,handlers)=>{exports.set(name,handlers);return()=>exports.delete(name);},
		subscribe:()=>()=>{},emitSignal:()=>{},
		requestName:async name=>names.push(name),releaseName:async name=>names.push('-'+name),
	};
	context.services.statusIcons={list:()=>[],subscribe(){subscribed=true;return()=>{subscribed=false;};}};
	const worker=await createWorker(context);
	assert.deepEqual(names,[]);assert.equal(subscribed,false);
	config['/panels/panel-1/plugin-ids']=[1,2];config['/plugins/plugin-2']='systray';onConfig();
	await new Promise(resolve=>setTimeout(resolve,0));
	assert.equal(messages.at(-1).payload.data[2].name,'systray');assert.equal(subscribed,true);
	config['/panels/panel-1/plugin-ids']=[1];onConfig();
	await new Promise(resolve=>setTimeout(resolve,0));
	assert.equal(subscribed,false);assert.equal(exports.size,0);
	assert.deepEqual(names,['org.kde.StatusNotifierWatcher','-org.kde.StatusNotifierWatcher']);
	await worker.dispose();
});
