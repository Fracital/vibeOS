import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SeparatorPlugin, SeparatorStyle } from './plugins/separator/separator.js';
import { ShowDesktopPlugin } from './plugins/showdesktop/showdesktop.js';
import { defaultPluginNames, implementedPluginNames, isDefaultPlugin } from './panel-module.js';

test('separator size requests and draw styles retain upstream geometry', () => {
	const separator = new SeparatorPlugin();
	assert.deepEqual(separator.sizeChanged(26, true), { width: 8, height: 26 });
	separator.expand = true;
	assert.deepEqual(separator.sizeChanged(26, false), { width: 26, height: 1 });
	separator.setStyle(SeparatorStyle.Wrap);
	assert.equal(separator.style, SeparatorStyle.Separator);
	assert.deepEqual(separator.draw(8, 26, true), [{x:3,y:3,width:1,height:19,alpha:0.5}]);
	assert.deepEqual(separator.draw(26, 8, false), [{x:3,y:3,width:19,height:1,alpha:0.5}]);
	separator.setStyle(SeparatorStyle.Dots);
	assert.equal(separator.draw(8, 26, true).length, 3);
	separator.setStyle(SeparatorStyle.Handle);
	assert.equal(separator.draw(8, 26, true).length, 3);
	separator.setStyle(SeparatorStyle.Transparent);
	assert.deepEqual(separator.draw(8, 26, true), []);
});

test('show desktop uses actual WM global state and tooltip', async () => {
	let showing = false;
	const calls = [];
	const model = new ShowDesktopPlugin({
		getShowingDesktop: () => showing,
		showDesktop: async (value) => { showing = value; calls.push(value); },
	}, () => {});
	await model.toggled(true);
	assert.equal(model.active, true);
	assert.equal(model.updateTooltip(), 'Restore the minimized windows');
	await model.toggled(true);
	assert.deepEqual(calls, [true]);
	showing = false;
	model.showDesktopChanged();
	assert.equal(model.active, false);
	model.showTooltip = false;
	assert.equal(model.updateTooltip(), undefined);
	model.dispose();
});

test('default plugin registry keeps optional plugins out of the default layout', () => {
	assert.equal(defaultPluginNames.length, 10);
	assert.equal(new Set(defaultPluginNames).size, 10);
	assert.equal(isDefaultPlugin('whiskermenu'), false);
	assert.equal(isDefaultPlugin('docklike'), false);
	assert.equal(isDefaultPlugin(null), false);
	// windowmenu, whiskermenu and docklike are implemented but are not on the default panel
	const optional = new Set(['windowmenu', 'whiskermenu', 'docklike']);
	assert.equal(implementedPluginNames.filter(name => !optional.has(name)).every(isDefaultPlugin), true);
	assert.equal(defaultPluginNames.every(name => implementedPluginNames.includes(name)), true);
});
