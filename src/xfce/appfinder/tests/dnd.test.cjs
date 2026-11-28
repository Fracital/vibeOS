const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const output = process.env.APPFINDER_TEST_OUTPUT;
if (!output) throw new Error('Set APPFINDER_TEST_OUTPUT to the compiled directory.');
const ui = require(path.join(output, 'appfinder-window-ui.js'));

test('set_item_width renderer alignment follows update_*_cell and the horizontal yalign workaround', () => {
	assert.deepEqual(ui.iconCellAlignment('vertical'), { pixbufXalign: 0.5, pixbufYalign: 1, textXalign: 0.5, textYalign: 0, textAlignment: 'center' });
	assert.deepEqual(ui.iconCellAlignment('horizontal'), { pixbufXalign: 0, pixbufYalign: 0.5, textXalign: 0, textYalign: 0.5, textAlignment: 'left' });
});

test('drag source offers text/uri-list with the selected row URI', () => {
	assert.deepEqual(ui.dragTargets, [{ target: 'text/uri-list', flags: 0, info: 0 }]);
	assert.deepEqual(ui.dragUris({ uri: 'file:///usr/share/applications/xfce4-terminal.desktop' }), ['file:///usr/share/applications/xfce4-terminal.desktop']);
	// a custom command row has a NULL URI column
	assert.deepEqual(ui.dragUris({ uri: '' }), []);
	assert.equal(ui.dragUris(undefined), undefined);
});

test('drag_begin uses the large icon, nothing for a command row, dialog-error without a selection', () => {
	assert.deepEqual(ui.dragBeginIcon({ desktop: true }), { kind: 'surface' });
	assert.deepEqual(ui.dragBeginIcon({ desktop: false }), { kind: 'none' });
	assert.deepEqual(ui.dragBeginIcon(undefined), { kind: 'name', name: 'dialog-error-symbolic' });
});
