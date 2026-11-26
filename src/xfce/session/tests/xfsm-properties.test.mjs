import test from 'node:test';
import assert from 'node:assert/strict';
import { XfsmProperties } from '../xfsm-properties.ts';

test('SM properties preserve type, ordering and copied values', () => {
	const p = new XfsmProperties('1', 'localhost');
	const argv = ['app', '--arg'];
	p.setStrv('RestartCommand', argv);
	argv.push('mutated');
	p.setString('Program', 'app');
	p.setUchar('RestartStyleHint', 1);
	assert.equal(p.canAutorun(), true);
	const q = new XfsmProperties('2', 'localhost');
	for (const prop of p.extract()) assert.equal(q.setFromSmprop(prop), true);
	assert.deepEqual(q.extract(), p.extract());
	assert.deepEqual(q.getStrv('RestartCommand'), ['app', '--arg']);
	q.setUchar('RestartStyleHint', 3);
	assert.equal(q.canAutorun(), false);
	assert.equal(q.setFromSmprop({ name: 'bad', type: 'CARD8', vals: [] }), false);
	assert.equal(q.remove('RestartCommand'), true);
	assert.equal(q.areUseful(), false);
});
