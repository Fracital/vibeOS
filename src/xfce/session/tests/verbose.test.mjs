import test from 'node:test';
import assert from 'node:assert/strict';
import { XfsmVerbose } from '../xfsm-global.ts';

test('verbose trace is opt-in, rotates existing log once, and preserves trace order', async () => {
	const path = '/home/guest/.xfce4-session.verbose-log';
	const enc = new TextEncoder();
	const files = new Map([[path, enc.encode('old log')]]);
	const fs = {
		async stat(p) { if (!files.has(p)) throw Error('ENOENT'); },
		async rename(a,b) { files.set(b,files.get(a)); files.delete(a); },
		async readFile(p) { return files.get(p); },
		async writeFile(p,b) { files.set(p,b); },
	};
	const verbose = new XfsmVerbose(fs, '/home/guest', assert.fail);
	assert.equal(verbose.isEnabled(), false);
	verbose.trace('ignored', 'test.c', 1, 'no');
	await verbose.flush();
	assert.equal(new TextDecoder().decode(files.get(path)), 'old log');
	verbose.enable();
	assert.equal(verbose.isEnabled(), true);
	verbose.trace('first', 'test.c', 2, 'one\n');
	verbose.trace('second', 'test.c', 3, 'two\n');
	await verbose.flush();
	assert.equal(new TextDecoder().decode(files.get(path+'.last')), 'old log');
	assert.equal(new TextDecoder().decode(files.get(path)), 'log file opened\nTRACE[test.c:2] first(): one\nTRACE[test.c:3] second(): two\n');
});
