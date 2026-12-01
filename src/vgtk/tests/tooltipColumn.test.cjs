// tooltip-column on GtkIconView and GtkTreeView holds Pango markup
// (gtk_tooltip_set_markup); the DOM title is the markup's text.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { tooltipMarkupText } = require('../../../.parity/vgtk-tests/widgets/iconView.js');

test('tooltip-column markup shows its text, rejected markup an empty label', () => {
	assert.equal(tooltipMarkupText('<b>Name:</b> A &amp; B\n<b>Comment:</b> &lt;x&gt;'), 'Name: A & B\nComment: <x>');
	assert.equal(tooltipMarkupText('plain'), 'plain');
	assert.equal(tooltipMarkupText('<b>unclosed'), '');
});
