import test from 'node:test';
import assert from 'node:assert/strict';
import { GHashTable, GDBusObjects, gStrHash, introspectHeader, interfaceXml } from '../gdbus-objects.ts';

// Recorded from the wasm xfce4-session on 2026-11-27 (GDBus 2.86.0).
const wasmRoot = introspectHeader + '  <node name="org"/>\n</node>\n';
const wasmXfce = introspectHeader + '  <node name="SessionManager"/>\n</node>\n';

test('g_str_hash matches GLib', () => {
	assert.equal(gStrHash(''), 5381);
	assert.equal(gStrHash('a'), 177670);
	assert.equal(gStrHash('SessionManager'), (() => { let h = 5381; for (const c of 'SessionManager') h = (Math.imul(h, 33) + c.charCodeAt(0)) >>> 0; return h; })());
});

test('GHashTable keeps bucket order through growth, removal and shrink', () => {
	const table = new GHashTable();
	const keys = Array.from({ length: 40 }, (_, i) => 'key' + i);
	for (const key of keys) table.set(key, key);
	assert.equal(table.length, 40);
	assert.deepEqual([...table.entries()].map(([k]) => k).sort(), [...keys].sort());
	for (const key of keys.slice(0, 37)) assert.equal(table.delete(key), true);
	assert.equal(table.delete('key0'), false);
	assert.deepEqual([...table.entries()].map(([k]) => k).sort(), ['key37', 'key38', 'key39']);
	assert.equal(table.get('key38'), 'key38');
	assert.equal(table.has('key1'), false);
});

test('introspection of intermediate and exported nodes matches the wasm build', () => {
	const objects = new GDBusObjects();
	objects.export('/org/xfce/SessionManager', 'org.xfce.Session.Manager');
	assert.equal(objects.introspect('/'), wasmRoot);
	assert.equal(objects.introspect('/org/xfce'), wasmXfce);
	assert.equal(objects.introspect('/nowhere'), introspectHeader + '</node>\n');
	const manager = objects.introspect('/org/xfce/SessionManager');
	assert.ok(manager.startsWith(introspectHeader + '  <interface name="org.freedesktop.DBus.Properties">\n'));
	assert.ok(manager.endsWith(interfaceXml['org.xfce.Session.Manager'] + '</node>\n'));
	assert.match(manager, /<method name="Suspend"\/>\n/);
	objects.export('/org/xfce/SessionClients/a_1', 'org.xfce.Session.Client');
	objects.export('/org/xfce/SessionClients/a_1', 'org.xfce.Session.Client2');
	assert.deepEqual(objects.children('/org/xfce').sort(), ['SessionClients', 'SessionManager']);
	const client = objects.introspect('/org/xfce/SessionClients/a_1');
	assert.ok(client.indexOf('org.xfce.Session.Client"') < client.indexOf('org.xfce.Session.Client2"'));
	objects.unexport('/org/xfce/SessionClients/a_1', 'org.xfce.Session.Client2');
	objects.unexport('/org/xfce/SessionClients/a_1', 'org.xfce.Session.Client');
	assert.equal(objects.interfaces('/org/xfce/SessionClients/a_1'), undefined);
	assert.equal(objects.introspect('/org/xfce'), wasmXfce);
});
