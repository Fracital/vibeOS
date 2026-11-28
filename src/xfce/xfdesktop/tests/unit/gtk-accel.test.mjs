// common/gtk-accel.ts against real GTK 3: the fixtures are the output of
// tests/unit/oracle/gtk-accel-oracle.c (built with pkg-config gtk+-3.0,
// GTK 3.24.49 and GLib 2.84.4 on devbox) for the same command scripts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
	GtkAccelMap, GtkAccelGroup, gtkAcceleratorParse, gtkAcceleratorName, gtkAccelMapAddEntry, gtkAccelMapLookupEntry,
	gtkAccelMapChangeEntry, gtkAccelMapLoadScanner, gtkAccelMapSaveText, gtkAccelGroupsActivate,
	xfceGtkAccelGroupConnectActionEntries, xfceGtkAccelGroupDisconnectActionEntries, xfceGtkAccelMapAddEntries,
} from '../../common/gtk-accel.ts';
import { gdkKeyvalFromName, gdkKeyvalName } from '../../common/gdk-keys.ts';

const fixtures = 'src/xfce/xfdesktop/tests/unit/fixtures/';

function unescape(text) {
	return text.replace(/\\([nt\\])/g, (_, ch) => ch === 'n' ? '\n' : ch === 't' ? '\t' : '\\');
}

// The oracle's command interpreter, over the TS port.
function run(script) {
	GtkAccelMap.reset();
	let out = '';
	for (const line of script.split('\n')) {
		if (!line) continue;
		const f = line.split('\t');
		switch (f[0]) {
			case 'parse': {
				const key = gtkAcceleratorParse(unescape(f[1] ?? ''));
				out += `parse ${f[1] ?? ''} -> ${key.accelKey} ${key.accelMods} ${gtkAcceleratorName(key.accelKey, key.accelMods)}\n`;
				break;
			}
			case 'add':
				xfceGtkAccelMapAddEntries([{ id: 0, accelPath: f[1], defaultAccelerator: f[2] ?? '', menuItemType: 0, menuItemLabelText: null, menuItemTooltipText: null, menuItemIconName: null, callback: () => undefined }]);
				break;
			case 'change': {
				const key = gtkAcceleratorParse(f[2]);
				const ok = gtkAccelMapChangeEntry(f[1], key.accelKey, key.accelMods, f[3] === '1');
				out += `change ${f[1]} ${f[2]} -> ${ok ? 1 : 0}\n`;
				break;
			}
			case 'loadtext':
				gtkAccelMapLoadScanner(unescape(f[1] ?? ''));
				break;
			case 'save':
				out += gtkAccelMapSaveText('xfdesktop') + '--end\n';
				break;
			case 'lookup': {
				const key = gtkAccelMapLookupEntry(f[1]);
				out += key ? `lookup ${f[1]} -> ${key.accelKey} ${key.accelMods}\n` : `lookup ${f[1]} -> none\n`;
				break;
			}
		}
	}
	return out;
}

for (const name of ['parse', 'boot', 'user']) {
	test(`gtk accel ${name} script matches GTK`, () => {
		const script = readFileSync(fixtures + `gtk-accel-${name}.script`, 'utf8');
		const expected = readFileSync(fixtures + `gtk-accel-${name}.expected`, 'utf8');
		assert.equal(run(script), expected);
	});
}

test('keyval names follow gdk_keys_by_keyval', () => {
	assert.equal(gdkKeyvalName(0x27), 'apostrophe');
	assert.equal(gdkKeyvalFromName('quoteright'), 0x27);
	assert.equal(gdkKeyvalName(0x1008ff73), 'Reload');
	assert.equal(gdkKeyvalFromName('XF86Reload'), 0x1008ff73);
	// VoidSymbol sits out of order at the end; bsearch never reaches it
	// (host GTK prints the same).
	assert.equal(gdkKeyvalName(0xffffff), '0xffffff');
	assert.equal(gdkKeyvalName(0xfe50), 'dead_grave');
	assert.equal(gdkKeyvalName(0x12345678), '0x12345678');
	assert.equal(gdkKeyvalName(0x010020ac), 'U+20AC');
	assert.equal(gdkKeyvalName(0), null);
});

test('connect by path follows accel map changes and disconnect goes by key', () => {
	GtkAccelMap.reset();
	const group = new GtkAccelGroup();
	const window = {};
	group.attach(window);
	const calls = [];
	const entries = [
		{ id: 0, accelPath: '<Actions>/T/a', defaultAccelerator: '<Primary>a', menuItemType: 0, menuItemLabelText: null, menuItemTooltipText: null, menuItemIconName: null, callback: data => { calls.push('a:' + data); } },
		{ id: 1, accelPath: '<Actions>/T/b', defaultAccelerator: '<Primary>a', menuItemType: 0, menuItemLabelText: null, menuItemTooltipText: null, menuItemIconName: null, callback: data => { calls.push('b:' + data); } },
	];
	xfceGtkAccelMapAddEntries(entries);
	xfceGtkAccelGroupConnectActionEntries(group, entries, 'one');
	// Void callbacks do not stop the emission, and the key is not handled.
	assert.equal(gtkAccelGroupsActivate(window, 'a', 4), false);
	assert.deepEqual(calls, ['a:one', 'b:one']);
	// Moving b to a key a's group holds: with replace, a loses its key.
	assert.equal(gtkAccelMapChangeEntry('<Actions>/T/b', gdkKeyvalFromName('b'), 4, false), true);
	calls.length = 0;
	gtkAccelGroupsActivate(window, 'b', 4 | 1 << 4);
	assert.deepEqual(calls, ['b:one']);
	assert.equal(gtkAccelMapChangeEntry('<Actions>/T/a', gdkKeyvalFromName('b'), 4, false), false);
	assert.equal(gtkAccelMapChangeEntry('<Actions>/T/a', gdkKeyvalFromName('b'), 4, true), true);
	assert.equal(gtkAccelMapLookupEntry('<Actions>/T/b').accelKey, 0);
	calls.length = 0;
	gtkAccelGroupsActivate(window, 'b', 4);
	assert.deepEqual(calls, ['a:one']);
	// xfce_gtk_accel_group_disconnect_action_entries removes by key.
	xfceGtkAccelGroupDisconnectActionEntries(group, entries.slice(0, 1));
	calls.length = 0;
	gtkAccelGroupsActivate(window, 'b', 4);
	assert.deepEqual(calls, []);
});

test('accel map changed is detailed and needs the map object', () => {
	GtkAccelMap.reset();
	gtkAccelMapAddEntry('<Actions>/T/early', 0, 0);
	const seen = [];
	GtkAccelMap.get().connect('changed::<Actions>/T/x', (_map, path, key, mods) => seen.push([path, key, mods]));
	gtkAccelMapAddEntry('<Actions>/T/x', gdkKeyvalFromName('x'), 4);
	gtkAccelMapAddEntry('<Actions>/T/y', gdkKeyvalFromName('y'), 4);
	assert.deepEqual(seen, [['<Actions>/T/x', 0x78, 4]]);
});
