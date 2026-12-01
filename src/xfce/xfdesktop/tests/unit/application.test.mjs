// Replies of the exported GApplication interfaces must marshal with their
// declared out signatures on the real wire encoder: a remote
// "xfdesktop --reload" calls DescribeAll before CommandLine.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { registerApplication } from '../../application.ts';

// test-models.sh runs from the repository root.
const wire = await import(new URL('wasm/xfce/dbus-wasm/dbus-wire.mjs', pathToFileURL(process.cwd() + '/')).href);

function marshal(signature, values) {
	const bytes = wire.makeMessage({ type: wire.TYPE.method_return, serial: 2, fields: { reply: 1 }, signature, values });
	return wire.readBody(wire.parseMessage(bytes));
}

test('every exported GApplication reply encodes with its declared out signature', async () => {
	const exported = new Map(), launched = [];
	const bus = {
		exportObject: (_path, iface, handlers, options) => { exported.set(iface, { handlers, methods: options.methods }); return () => exported.delete(iface); },
		requestName: async () => {},
		releaseName: async () => {},
	};
	const dispose = await registerApplication(bus, { launch: async argv => { launched.push(argv); return 0; } });
	const encode = argv => argv.map(arg => [...new TextEncoder().encode(arg + '\0')]);
	const calls = {
		'org.gtk.Actions': { List: [], Describe: ['menu'], DescribeAll: [], Activate: ['reload', [], {}] },
		'org.gtk.Application': { Activate: [{}], CommandLine: ['/org/gtk/Application/CommandLine', encode(['xfdesktop', '--reload']), {}] },
		'org.freedesktop.Application': { Activate: [{}], ActivateAction: ['next', [], {}] },
	};
	for (const [iface, methods] of Object.entries(calls)) {
		const entry = exported.get(iface);
		assert.ok(entry, iface);
		for (const [member, args] of Object.entries(methods)) {
			const reply = await entry.handlers[member](args);
			assert.doesNotThrow(() => marshal(entry.methods[member].outSignature, reply), iface + '.' + member);
		}
	}
	const all = marshal('a{s(bgav)}', await exported.get('org.gtk.Actions').handlers.DescribeAll([]))[0];
	assert.deepEqual(all.map(([name]) => name), ['quit', 'arrange', 'menu', 'debug', 'next', 'reload']);
	assert.deepEqual(all.find(([name]) => name === 'menu')[1], [true, 'b', []]);
	assert.deepEqual(marshal('i', await exported.get('org.gtk.Application').handlers.CommandLine(calls['org.gtk.Application'].CommandLine)), [0]);
	assert.deepEqual(launched.at(-1), ['xfdesktop', '--reload']);
	await dispose();
	assert.equal(exported.size, 0);
});

test('CommandLine returns the status the running application answers', async () => {
	const exported = new Map();
	const bus = {
		exportObject: (_path, iface, handlers) => { exported.set(iface, handlers); return () => exported.delete(iface); },
		requestName: async () => {},
		releaseName: async () => {},
	};
	const dispose = await registerApplication(bus, { launch: async () => 1 });
	const argv = ['xfdesktop', '--reload'].map(arg => [...new TextEncoder().encode(arg + '\0')]);
	assert.deepEqual(await exported.get('org.gtk.Application').CommandLine(['/p', argv, {}]), [1]);
	await dispose();
});

test('CommandLine dispatches GLib platform-data options after argv is stripped', async () => {
	const exported = new Map(), launched = [];
	const dispose = await registerApplication({
		exportObject: (_path, iface, handlers) => { exported.set(iface, handlers); return () => exported.delete(iface); },
		requestName: async () => {}, releaseName: async () => {},
	}, { launch: async argv => { launched.push(argv); return 0; } });
	for (const name of ['reload', 'arrange']) {
		const args = marshal('oaaya{sv}', ['/p', [[...new TextEncoder().encode('xfdesktop\0')]], [
			['options', { signature: 'a{sv}', value: [[name, { signature: 'b', value: true }]] }],
		]]);
		assert.deepEqual(await exported.get('org.gtk.Application').CommandLine(args), [0]);
		assert.deepEqual(launched.at(-1), ['xfdesktop', '--' + name]);
	}
	await dispose();
});
