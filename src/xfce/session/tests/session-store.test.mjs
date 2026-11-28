import test from 'node:test';
import assert from 'node:assert/strict';
import { XfsmKeyFile } from '../xfsm-key-file.ts';
import { XfsmProperties } from '../xfsm-properties.ts';
import { XfsmSessionStore, sessionFileName } from '../xfsm-session-store.ts';

test('upstream session file uses comma-separated escaped lists', () => {
	const p = new XfsmProperties('id', 'host');
	const argv = ['prog', 'with,comma', 'with\\slash', ' leading ', '', 'with\nnewline'];
	p.setStrv('RestartCommand', argv);
	const file = new XfsmKeyFile();
	p.store(file, 'Client0_', 'Session: Default');
	const parsed = XfsmKeyFile.parse(file.serialize());
	const q = XfsmProperties.load(parsed, 'Client0_', 'Session: Default');
	assert.deepEqual(q.getStrv('RestartCommand'), argv);
	assert.equal(q.getUchar('_GSM_Priority', 0), 50);
	assert.equal(q.getUchar('RestartStyleHint', 99), 0);
});

test('atomic session storage preserves other groups and refuses corrupt data', async () => {
	const path = sessionFileName({ HOME: '/home/user' }, 'vibeos:0');
	const files = new Map();
	const fs = {
		async mkdir() {},
		async readDir() { return [...files.keys()].map(name => name.split('/').at(-1)); },
		async readFile(name) { return files.get(name); },
		async writeFileAtomic(name, data) { files.set(name, data); },
	};
	const store = new XfsmSessionStore(fs, path);
	const p = new XfsmProperties('id', 'host');
	p.setStrv('RestartCommand', ['prog', 'arg,1']);
	await Promise.all([
		store.storeSession('Default', [p], [2], 10000),
		store.storeSession('Other', [p], [1], 20000),
	]);
	const parsed = XfsmKeyFile.parse(new TextDecoder().decode(files.get(path)));
	assert.equal(parsed.getInteger('Session: Default', 'Screen0_ActiveWorkspace'), 2);
	assert.equal(parsed.getInteger('Session: Other', 'LastAccess'), 20);
	assert.deepEqual((await store.loadSession('Default'))[0].getStrv('RestartCommand'), ['prog', 'arg,1']);
	const activated = [];
	const windows = { listWorkspaces: () => [{id:0},{id:1},{id:2}], activateWorkspace: async id => activated.push(id) };
	await store.restoreActiveWorkspace('Default', windows);
	await store.restoreActiveWorkspace('Other', windows);
	await store.restoreActiveWorkspace('Missing', windows);
	await store.restoreActiveWorkspace('Default', {...windows,listWorkspaces:()=>[{id:0}]});
	assert.deepEqual(activated,[2,1]);
	files.set(path, new TextEncoder().encode('not a keyfile'));
	await assert.rejects(store.storeSession('Other', [p], [], 0), /Invalid/);
	assert.equal(new TextDecoder().decode(files.get(path)), 'not a keyfile');
});

test('session file layout matches g_key_file_to_data: blank line between groups, none after the last', () => {
	const file = XfsmKeyFile.parse('[Session: Default]\nCount=1\n\n[Session: Other]\nCount=2\n');
	assert.equal(file.serialize(), '[Session: Default]\nCount=1\n\n[Session: Other]\nCount=2\n');
});
