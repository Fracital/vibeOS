import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	bindingsUpdate, outputChanged, autohideChanged, bgStyleChanged,
	lengthMaxNotified, lengthTransformTo, lengthTransformFrom, panelSensitive,
	panelComboboxRebuild, iconSizeStateSet, iconSizeChanged, itemSelectionChanged,
} from './panel-preferences-dialog.js';

test('output selection follows upstream automatic, primary, duplicate and missing connector rules', () => {
	const monitors = [{ connector: 'DP-1' }, { connector: 'DP-1' }, { connector: null }];
	const output = bindingsUpdate(monitors, 'monitor-1-DP-1');
	assert.deepEqual(output.rows.map((row) => row.name), ['Automatic', 'Primary', 'DP-1', 'monitor-1-DP-1', 'monitor-2']);
	assert.equal(output.active, 3);
	assert.equal(output.spanMonitorsSensitive, false);
	assert.equal(bindingsUpdate(monitors, 'missing').active, 5);
	assert.equal(bindingsUpdate(monitors, 'Primary').active, 1);
	assert.equal(bindingsUpdate(monitors, null).active, 0);
	assert.equal(bindingsUpdate(monitors.slice(0, 1), null).visible, false);
	assert.deepEqual(outputChanged(output.rows[0]), { outputName: 'Automatic', spanMonitorsSensitive: true });
});

test('autohide and background controls follow binding state', () => {
	assert.deepEqual(autohideChanged(0), { enableStrutsSensitive: true, keepBelowSensitive: true });
	assert.deepEqual(autohideChanged(1), { enableStrutsSensitive: false, keepBelowSensitive: false });
	assert.deepEqual(bgStyleChanged(1, true), { useAlpha: true, colorVisible: true, imageVisible: false });
	assert.deepEqual(bgStyleChanged(2, false), { useAlpha: false, colorVisible: false, imageVisible: true });
});

test('length adjustment uses rint ties-to-even, not Math.round ties-up', () => {
	assert.deepEqual(lengthMaxNotified(25, 101), { upper: 101, value: 25.25 });
	assert.equal(lengthTransformTo(50, 101), 50);
	assert.equal(lengthTransformTo(50, 103), 52);
	assert.equal(lengthTransformFrom(25, 200), 12.5);
});

test('panel selector retains order and locking controls', () => {
	assert.deepEqual(panelComboboxRebuild([5, 2], 2), { rows: [{ id: 5, name: 'Panel 5' }, { id: 2, name: 'Panel 2' }], active: 1 });
	assert.equal(panelComboboxRebuild([5], 2).active, -1);
	assert.deepEqual(panelSensitive(false, 1, false), { removeSensitive: false, addSensitive: true, notebookSensitive: true, listEditable: true });
	assert.deepEqual(panelSensitive(null, 2, true), { removeSensitive: false, addSensitive: false, notebookSensitive: false, listEditable: false });
	assert.equal(panelSensitive(false, 2, false).removeSensitive, true);
});

test('icon auto size and selection callbacks retain upstream conditions', () => {
	assert.deepEqual(iconSizeStateSet(true, 44), { value: 0, reveal: false, state: true });
	assert.deepEqual(iconSizeStateSet(false, 0), { value: 16, reveal: true, state: false });
	assert.deepEqual(iconSizeStateSet(false, 44), { value: 44, reveal: true, state: false });
	assert.equal(iconSizeChanged(10, true), 16);
	assert.equal(iconSizeChanged(10, false), 10);
	assert.equal(itemSelectionChanged([4], (id) => id === 4), true);
	assert.equal(itemSelectionChanged([4, 5], () => true), false);
});
