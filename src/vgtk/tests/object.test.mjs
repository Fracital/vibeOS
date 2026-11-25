import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GObject } from '../object.ts';

test('detailed notifications, freeze nesting and reverse queue order', () => {
	const object = new GObject({ a: 0 });
	const seen = [];
	object.connect('notify', (_, name) => seen.push(name));
	object.connect('notify::a', (_, name) => seen.push('detail:' + name));
	object.freezeNotify();
	object.freezeNotify();
	object.setProperty('a', 1);
	object.setProperty('b', 2);
	object.setProperty('a', 3);
	object.thawNotify();
	assert.deepEqual(seen, []);
	object.thawNotify();
	assert.deepEqual(seen, ['b', 'a', 'detail:a']);
	object.setProperty('a', 3);
	assert.equal(seen.length, 3);
	assert.equal(object.getProperty('a'), 3);
});

test('normal, default and after handlers, disconnect during emission', () => {
	class ObjectWithDefault extends GObject {
		constructor() {
			super();
			this.setDefaultHandler('run', () => seen.push('default'));
		}
	}
	const seen = [];
	const object = new ObjectWithDefault();
	object.connect('run', () => {
		seen.push('first');
		object.disconnect(second);
		object.connect('run', () => seen.push('new'));
	});
	const second = object.connect('run', () => seen.push('second'));
	object.connect('run', () => seen.push('after'), { after: true });
	object.emit('run');
	assert.deepEqual(seen, ['first', 'default', 'after']);
});

test('dispose stops callbacks and clears notifications', () => {
	const object = new GObject();
	object.connect('run', () => object.dispose());
	object.connect('run', () => assert.fail('disposed handler ran'));
	object.emit('run');
	assert.throws(() => object.connect('run', () => {}));
});
