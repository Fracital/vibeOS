// common/xfconf-binding.ts on a real vgtk XfconfChannel over an in-memory
// xfconfd transport.
import test from 'node:test';
import assert from 'node:assert/strict';
import { XfconfChannel } from '../../../../vgtk/platform/xfconfChannel.ts';
import { GObject } from '../../../../vgtk/object.ts';
import { xfconfGPropertyBind, xfconfGPropertyBindGdkrgba, xfconfGPropertyUnbind, xfconfGPropertyUnbindAll } from '../../common/xfconf-binding.ts';

class MemoryTransport {
	store = new Map();
	sets = [];
	listeners = new Set();
	async get(_channel, path) { return structuredClone(this.store.get(path)); }
	async getAll(_channel, base) { return Object.fromEntries([...this.store].filter(([p]) => base === '/' || p.startsWith(base))); }
	async set(channel, path, value) { this.sets.push([path, value]); this.store.set(path, structuredClone(value)); }
	async reset(channel, path) { this.store.delete(path); }
	subscribe(callback) { this.listeners.add(callback); return () => this.listeners.delete(callback); }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

async function channelWith(entries) {
	const transport = new MemoryTransport();
	for (const [path, value] of entries) transport.store.set(path, value);
	const channel = new XfconfChannel('xfce4-desktop', transport);
	await channel.prefetch('/');
	return { transport, channel };
}

test('a bound property takes the channel value, converts it, and writes back once', async () => {
	const { transport, channel } = await channelWith([['/a', { signature: 'i', value: 3 }]]);
	const object = new GObject({ flag: false });
	const id = xfconfGPropertyBind(channel, '/a', 'boolean', object, 'flag');
	assert.ok(id > 0);
	// int -> gboolean through g_value_transform
	assert.equal(object.getProperty('flag'), true);
	assert.deepEqual(transport.sets, []);

	object.setProperty('flag', false);
	await tick();
	assert.deepEqual(transport.sets, [['/a', { signature: 'b', value: false }]]);
	// the property-changed of our own write did not come back to the object
	object.setProperty('flag', true);
	await tick();
	assert.equal(channel.getCached('/a'), true);

	// a removed property resets the object to its default
	channel.receive('/a', undefined);
	assert.equal(object.getProperty('flag'), false);
	xfconfGPropertyUnbind(id);
	channel.receive('/a', { signature: 'b', value: true });
	assert.equal(object.getProperty('flag'), false);
});

test('a value GLib cannot transform leaves the object alone', async () => {
	const { channel } = await channelWith([['/s', { signature: 's', value: 'no' }]]);
	const object = new GObject({ size: 7 });
	const warnings = [];
	const warn = console.warn;
	console.warn = message => warnings.push(message);
	try {
		xfconfGPropertyBind(channel, '/s', 'int', object, 'size');
	} finally {
		console.warn = warn;
	}
	assert.equal(object.getProperty('size'), 7);
	assert.deepEqual(warnings, ['Unable to transform the value of property "size" from type "gchararray" to "gint".']);
});

test('doubles truncate into ints and print with %f into strings', async () => {
	const { channel } = await channelWith([['/d', { signature: 'd', value: -2.75 }], ['/e', { signature: 'd', value: 1.5 }]]);
	const object = new GObject({ n: 0, label: '' });
	xfconfGPropertyBind(channel, '/d', 'int', object, 'n');
	xfconfGPropertyBind(channel, '/e', 'string', object, 'label');
	assert.equal(object.getProperty('n'), -2);
	assert.equal(object.getProperty('label'), '1.500000');
	xfconfGPropertyUnbindAll(object);
});

test('GdkRGBA bindings read av of doubles, need four, and write four doubles', async () => {
	const rgba = values => ({ signature: 'av', value: values.map(value => ({ signature: 'd', value })) });
	const { transport, channel } = await channelWith([['/c', rgba([0.1, 0.2, 0.3, 1, 9])], ['/short', rgba([1, 1, 1])]]);
	const object = new GObject({ color: [0, 0, 0, 1], other: [0, 0, 0, 0] });
	xfconfGPropertyBindGdkrgba(channel, '/c', object, 'color');
	xfconfGPropertyBindGdkrgba(channel, '/short', object, 'other');
	await tick();
	assert.deepEqual(object.getProperty('color'), [0.1, 0.2, 0.3, 1]);
	assert.deepEqual(object.getProperty('other'), [0, 0, 0, 0]);
	object.setProperty('color', [1, 0, 0, 0.5]);
	await tick();
	assert.deepEqual(transport.sets.at(-1), ['/c', rgba([1, 0, 0, 0.5])]);
	// a reset does not touch a boxed property
	channel.receive('/c', undefined);
	assert.deepEqual(object.getProperty('color'), [1, 0, 0, 0.5]);
});
