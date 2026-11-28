import test from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../main.ts';

function fixture() {
	const values = new Map([
		['/a', { signature: 'u', value: 42 }],
		['/long', { signature: 'd', value: 1 }],
		['/mixed', { signature: 'av', value: [{ signature: 'b', value: true }, { signature: 's', value: 'hello' }, { signature: 't', value: 18446744073709551615n }] }],
	]);
	const handlers = new Map();
	let next = 0;
	const channel = {
		async getPropertyVariant(path) { return values.get(path); },
		async getPropertiesVariants(base = '/') { return Object.fromEntries([...values].filter(([path]) => base === '/' || path === base || path.startsWith(base + '/'))); },
		async setPropertyVariant(path, value) { values.set(path, value); for (const cb of handlers.values()) cb(channel, path, value); },
		async resetProperty(path, recursive) {
			for (const key of values.keys()) if (key === path || (recursive && key.startsWith(path + '/'))) {
				values.delete(key);
				for (const cb of handlers.values()) cb(channel, key, undefined);
			}
		},
		async hasProperty(path) { return values.has(path); },
		connect(signal, cb) { assert.equal(signal, 'property-changed-variant'); handlers.set(++next, cb); return next; },
		disconnect(id) { handlers.delete(id); },
	};
	const client = { channel: () => channel, listChannels: async () => ['z', 'a'] };
	const run = async (args, signal = new AbortController().signal) => {
		let stdout = '', stderr = '';
		const code = await main(args, client, { signal, stdout: s => stdout += s, stderr: s => stderr += s });
		return { code, stdout, stderr };
	};
	return { values, handlers, channel, client, run };
}
const ok = stdout => ({ code: 0, stdout, stderr: '' });
const err = stderr => ({ code: 1, stdout: '', stderr });

test('channel listing and sorted property listing', async () => {
	const { run } = fixture();
	assert.deepEqual(await run(['-l']), ok('Channels:\n  a\n  z\n'));
	assert.deepEqual(await run(['-c', 'test', '-l']), ok('/a\n/long\n/mixed\n'));
	assert.deepEqual(await run(['-c', 'test', '-lv']), ok('/a      42\n/long   1.000000\n/mixed  [true,hello,18446744073709551615]\n'));
});
test('read scalar and array', async () => {
	const { run } = fixture();
	assert.deepEqual(await run(['-c', 'test', '-p', '/long']), ok('1.000000\n'));
	assert.deepEqual(await run(['-c', 'test', '-p', '/mixed']), ok('Value is an array with 3 items:\n\ntrue\nhello\n18446744073709551615\n'));
	assert.deepEqual(await run(['-c', 'test', '-p', '/missing']), err('Property "/missing" does not exist on channel "test".\n'));
});
test('preserves existing unsigned, double, heterogeneous array types', async () => {
	const { run, values } = fixture();
	assert.deepEqual(await run(['-c','test','-p','/a','-s','4000000000']), ok(''));
	assert.deepEqual(values.get('/a'), { signature: 'u', value: 4000000000 });
	assert.deepEqual(await run(['-c','test','-p','/long','-s','2']), ok(''));
	assert.deepEqual(values.get('/long'), { signature: 'd', value: 2 });
	assert.deepEqual(await run(['-c','test','-p','/mixed','-s','false','-s','new','-s','8']), ok(''));
	assert.deepEqual(values.get('/mixed'), { signature: 'av', value: [{signature:'b',value:false},{signature:'s',value:'new'},{signature:'t',value:8n}] });
});
test('create, explicit type, force array, toggle', async () => {
	const { run, values } = fixture();
	assert.deepEqual(await run(['-c','test','-p','/new','-n','-t','bool','-s','true']), ok(''));
	assert.deepEqual(await run(['-c','test','-p','/new','-T']), ok(''));
	assert.deepEqual(values.get('/new'), {signature:'b',value:false});
	assert.deepEqual(await run(['-c','test','-p','/arr','-n','-a','-t','uint','-s','0xff']), ok(''));
	assert.deepEqual(values.get('/arr'), {signature:'av',value:[{signature:'u',value:255}]});
});
test('error strings and exit status', async () => {
	const { run } = fixture();
	assert.deepEqual(await run([]), err('No property specified.\n'));
	assert.deepEqual(await run(['-l','-n']), err('--create and --reset options can not be used together with --list.\n'));
	assert.deepEqual(await run(['-c','test','-p','/new','-n','-s','x']), err('When creating a new property, the value type must be specified.\n'));
	assert.deepEqual(await run(['-c','test','-p','/a','-T']), err('--toggle only works with boolean values.\n'));
	assert.deepEqual(await run(['-c','test','-p','/mixed','-s','x']), err('A value type must be specified to change an array into a single value.\n'));
	assert.deepEqual(await run(['-c','test','-p','/mixed','-s','x','-s','y']), err('There are 2 new values, but only 3 types could be determined.\n'));
	assert.deepEqual(await run(['-c','test','-p','/a','-t','bool','-s','1']), err('Unable to convert "1" to type "gboolean".\n'));
});
test('reset and recursive reset', async () => {
	const { run, values } = fixture();
	values.set('/a/child', {signature:'s',value:'x'});
	assert.deepEqual(await run(['-c','test','-p','/a','-r']), ok(''));
	assert.equal(values.has('/a/child'), true);
	assert.deepEqual(await run(['-c','test','-p','/a','-rR']), ok(''));
	assert.equal(values.has('/a/child'), false);
});
test('monitor uses prefix, streams changes, and unregisters on cancellation', async () => {
	const { run, handlers, channel } = fixture();
	const controller = new AbortController();
	const pending = run(['-c','test','-p','/a','-mv'], controller.signal);
	await channel.setPropertyVariant('/a', {signature:'u',value:99});
	await channel.setPropertyVariant('/long', {signature:'d',value:2});
	await channel.resetProperty('/a', false);
	controller.abort();
	assert.deepEqual(await pending, {code:130, stdout:'Start monitoring channel "test":\n\nset: /a (99)\nreset: /a\n', stderr:''});
	assert.equal(handlers.size, 0);
});
test('version matches retained wasm version output', async () => {
	const { run } = fixture();
	assert.deepEqual(await run(['-V']), ok('xfconf-query 4.21.2\n\nCopyright (c) 2008-2026\n\tThe Xfce development team. All rights reserved.\n\nPlease report bugs to <https://gitlab.xfce.org/xfce/xfconf/-/issues>.\n'));
});

test('GLib help banner uses the upstream UTF-8 ellipsis', async () => {
	const { run } = fixture();
	const result = await run(['--help']);
	assert.equal(result.code, 0);
	assert.ok(result.stdout.startsWith('Usage:\n  xfconf-query [OPTION\u2026] - Xfconf commandline utility\n\n'));
});
