const assert = require('node:assert/strict');
const { test } = require('node:test');
const { XfconfClient, BusXfconfTransport, variantFor } = require('../../../.parity/vgtk-tests/platform/xfconfChannel.js');

function fixture() {
	const data = new Map([['/panel/size', variantFor(32, 'u')], ['/panel/items', variantFor([1, 'two'])]]);
	const calls = [];
	let emit;
	const transport = {
		async get(channel, path) {
			calls.push(['get', channel, path]);
			return structuredClone(data.get(path));
		},
		async getAll(channel, base) {
			calls.push(['all', channel, base]);
			return Object.fromEntries([...data].filter(([path]) => base === '/' || path === base || path.startsWith(base + '/')));
		},
		async set(channel, path, value) {
			calls.push(['set', channel, path, value]);
			data.set(path, value);
			emit(channel, path, value);
		},
		async reset(channel, path) {
			data.set(path, variantFor(16, 'u'));
			emit(channel, path, data.get(path));
		},
		subscribe(callback) { emit = callback; return () => {}; },
	};
	const client = new XfconfClient(transport);
	return { data, calls, transport, client, channel: client.channel('xfce4-panel'), emit: (...args) => emit(...args) };
}

test('prefetch completes only its own subtree, arrays are copied', async () => {
	const { channel, client, calls } = fixture();
	assert.equal(channel, client.channel('xfce4-panel'));
	await channel.prefetch('/panel');
	assert.equal(await channel.getProperty('/panel/size'), 32);
	assert.equal(await channel.getProperty('/panel/missing', 12), 12);
	assert.equal(await channel.hasProperty('/panel/missing'), false);
	const array = await channel.getProperty('/panel/items');
	array.push('bad');
	assert.deepEqual(channel.getCached('/panel/items'), [1, 'two']);
	assert.equal(await channel.getProperty('/panel2/size'), undefined);
	assert.deepEqual(calls, [['all', 'xfce4-panel', '/panel'], ['get', 'xfce4-panel', '/panel2/size']]);
});

test('signal changes and removals, no duplicate local echo, reset refetches defaults', async () => {
	const { channel, calls, emit } = fixture();
	await channel.prefetch('/');
	const seen = [];
	channel.connect('property-changed::/panel/size', (_, path, value) => seen.push([path, value]));
	emit('other', '/panel/size', variantFor(64, 'u'));
	await channel.setProperty('/panel/size', 48, 'u');
	assert.equal(channel.getCached('/panel/size'), 48);
	emit('xfce4-panel', '/panel/size', undefined);
	assert.equal(await channel.getProperty('/panel/size', 10), 10);
	await channel.resetProperty('/panel/size');
	assert.equal(await channel.getProperty('/panel/size'), 16);
	assert.deepEqual(seen, [['/panel/size', 48], ['/panel/size', undefined], ['/panel/size', 16]]);
	assert.deepEqual(calls.at(-1), ['get', 'xfce4-panel', '/panel/size']);
});

test('failed optimistic write rolls back and propagates error', async () => {
	const { channel, transport } = fixture();
	await channel.prefetch('/');
	transport.set = async () => { throw Error('denied'); };
	const seen = [];
	channel.connect('property-changed', (_, path, value) => seen.push(value));
	await assert.rejects(channel.setProperty('/panel/size', 64, 'u'), /denied/);
	assert.deepEqual(seen, [64, 32]);
	assert.equal(channel.getCached('/panel/size'), 32);
});

test('late snapshot cannot overwrite newer signal', async () => {
	const { channel, transport, emit } = fixture();
	let finish;
	transport.getAll = () => new Promise(resolve => { finish = resolve; });
	const fetch = channel.prefetch('/');
	emit('xfce4-panel', '/panel/size', variantFor(64, 'u'));
	finish({ '/panel/size': variantFor(32, 'u') });
	await fetch;
	assert.equal(channel.getCached('/panel/size'), 64);
});

test('bus variant signatures, missing versus transport failure, signal filtering', async () => {
	const calls = [];
	let signal;
	const bus = {
		async call(...args) {
			calls.push(args);
			if (args[3] === 'GetProperty') {
				if (args[5][1] === '/missing') throw { dbusName: 'org.xfce.Xfconf.Error.PropertyNotFound' };
				if (args[5][1] === '/broken') throw Error('connection lost');
				return [variantFor(3, 'u')];
			}
			return [];
		},
		subscribe(match, callback) { signal = callback; return () => {}; },
	};
	const transport = new BusXfconfTransport(bus);
	assert.deepEqual(await transport.get('test', '/value'), { signature: 'u', value: 3 });
	assert.equal(await transport.get('test', '/missing'), undefined);
	await assert.rejects(transport.get('test', '/broken'), /connection lost/);
	await transport.set('test', '/value', variantFor(3, 'u'));
	assert.deepEqual(calls.at(-1), ['org.xfce.Xfconf', '/org/xfce/Xfconf', 'org.xfce.Xfconf', 'SetProperty', 'ssv', ['test', '/value', { signature: 'u', value: 3 }]]);
	const events = [];
	transport.subscribe((...args) => events.push(args));
	signal({ member: 'PropertyRemoved', args: ['test', '/value'] });
	assert.deepEqual(events, [['test', '/value', undefined]]);
});

test('bus dictionary entries preserve paths and variants', async () => {
	const transport = new BusXfconfTransport({
		async call() { return [[['/size', variantFor(24, 'u')], ['/items', variantFor(['one'])]]]; },
	});
	assert.deepEqual(await transport.getAll('panel', '/'), { '/size': variantFor(24, 'u'), '/items': variantFor(['one']) });
});

test('typed variant API retains integral double RGBA components and raw changes',async()=>{
	const {channel,client,transport}=fixture();
	transport.listChannels=async()=>['xsettings','xfdesktop'];
	transport.isPropertyLocked=async(name,path)=>name==='xfce4-panel'&&path==='/locked';
	const seen=[];
	channel.connect('property-changed-variant',(_,path,value)=>seen.push([path,value]));
	const rgba={signature:'av',value:[0,1,0.5,1].map(value=>({signature:'d',value}))};
	await channel.setProperty('/rgba',[0,1,.5,1],'av','d');
	assert.deepEqual(await channel.getPropertyVariant('/rgba'),rgba);
	assert.deepEqual(seen,[['/rgba',rgba]]);
	await channel.setPropertyVariant('/rgba',rgba);
	assert.equal(seen.length,1);
	assert.deepEqual(await channel.getProperty('/rgba'),[0,1,.5,1]);
	assert.deepEqual((await channel.getPropertiesVariants('/'))['/rgba'],rgba);
	assert.deepEqual(await client.listChannels(),['xsettings','xfdesktop']);
	assert.equal(await channel.isPropertyLocked('/locked'),true);
	assert.equal(await channel.isPropertyLocked('/rgba'),false);
	assert.throws(()=>variantFor([1,2],'av',['d']),/count mismatch/);
	assert.deepEqual(variantFor([1,2],'av',['u','d']),{signature:'av',value:[{signature:'u',value:1},{signature:'d',value:2}]});
});

test('process-scoped query bypasses stale shared cache and observes only transport signals', async () => {
	const data = new Map([['/toggle',variantFor(true,'b')]]);
	const listeners = new Set();
	const delayed = [];
	const transport = {
		async get(_c,p) { return structuredClone(data.get(p)); },
		async getAll() { return Object.fromEntries(data); },
		async set(c,p,v) { data.set(p,v); delayed.push([c,p,v]); },
		async reset(c,p) { data.delete(p); delayed.push([c,p,undefined]); },
		subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
	};
	const client = new XfconfClient(transport);
	const shared = client.channel('test');
	assert.equal(await shared.getProperty('/toggle'),true);
	const first = client.openQueryChannel('test');
	const seen = [];
	first.channel.connect('property-changed-variant',(_,p,v)=>seen.push([p,v]));
	await first.channel.setPropertyVariant('/toggle',variantFor(false,'b'));
	assert.equal(seen.length,0);
	for(const listener of listeners)listener('test','/toggle',variantFor(true,'b'));
	const second = client.openQueryChannel('test');
	assert.equal(await second.channel.getPropertyVariant('/toggle').then(v=>v.value),false);
	assert.equal(await shared.getProperty('/toggle'),true);
	for(const signal of delayed)for(const listener of listeners)listener(...signal);
	assert.deepEqual(seen,[['/toggle',variantFor(true,'b')],['/toggle',variantFor(false,'b')]]);
	first.close();second.close();client.dispose();assert.equal(listeners.size,0);
});
