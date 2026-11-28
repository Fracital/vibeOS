import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ModuleFactoryItemDialogFactory } from './panel-item-dialog-factory.ts';

const moduleOf = (name, unique, usable = true) => ({
	getName: () => name, getDisplayName: () => name.toUpperCase(), getComment: () => null, getIconName: () => 'icon-' + name,
	isUnique: () => unique, isUsable: () => usable,
});

test('the item dialog factory adapter keeps one item per module and forwards unique-changed', async () => {
	const clock = moduleOf('clock', false), tray = moduleOf('systray', true, false);
	let modules = [clock, tray];
	const callbacks = new Set();
	const factory = new ModuleFactoryItemDialogFactory({
		getModules: async () => modules, hasLauncher: () => true,
		connectUniqueChanged: callback => { callbacks.add(callback); return () => callbacks.delete(callback); },
	});
	await factory.refresh();
	const [clockItem, trayItem] = factory.getModules();
	assert.deepEqual(clockItem, { name: 'clock', displayName: 'CLOCK', comment: null, iconName: 'icon-clock', uniqueMode: 'false' });
	assert.equal(trayItem.uniqueMode, 'true');
	assert.equal(factory.getModules()[0], clockItem);
	assert.equal(factory.isUsable(trayItem), false);
	assert.equal(factory.hasLauncher(), true);
	const seen = [];
	const id = factory.connect('unique-changed', item => seen.push(item));
	for (const callback of callbacks) callback(tray);
	assert.deepEqual(seen, [trayItem]);
	factory.disconnect(id);
	assert.equal(callbacks.size, 0);
	modules = [clock];
	await factory.refresh();
	assert.equal(factory.isValid(trayItem), false);
	assert.equal(factory.isValid(clockItem), true);
});
