import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemQueryTooltip, buttonQueryTooltip } from './plugins/launcher/launcher-exec.ts';
import { LauncherArrow } from './plugins/launcher/launcher.ts';

// the GtkTooltip calls a query-tooltip handler makes
class FakeTooltip {
	constructor() { this.calls = []; }
	setMarkup(markup) { this.calls.push(['markup', markup]); }
	setText(text) { this.calls.push(['text', text]); }
	setIconFromGicon(url, size) { this.calls.push(['gicon', url, size]); }
}
const item = (name, comment, dialogIcon = 'icon32') => ({ serial: 1, name, comment, icon: 'icon', markup: '', dialogIcon, tooltip: '', uri: '', editable: false });

test('launcher_plugin_item_query_tooltip: bold escaped name over the comment, the DND-size icon', () => {
	const tooltip = new FakeTooltip();
	assert.equal(itemQueryTooltip(tooltip, item('A & B', '<web>')), true);
	assert.deepEqual(tooltip.calls, [['markup', '<b>A &amp; B</b>\n&lt;web&gt;'], ['gicon', 'icon32', 'dnd']]);
	const plain = new FakeTooltip();
	assert.equal(itemQueryTooltip(plain, item('Name', '', '')), true);
	assert.deepEqual(plain.calls, [['text', 'Name'], ['gicon', null, 'dnd']], 'no icon hides the image');
	assert.equal(itemQueryTooltip(new FakeTooltip(), item('', 'c')), false, 'an item needs a name');
});

test('launcher_plugin_button_query_tooltip: none with disabled tooltips, an inside arrow or no items', () => {
	const state = { items: [item('First', 'one')], disableTooltips: false, arrow: LauncherArrow.Default };
	const tooltip = new FakeTooltip();
	assert.equal(buttonQueryTooltip(tooltip, state), true);
	assert.equal(tooltip.calls[0][1], '<b>First</b>\none');
	assert.equal(buttonQueryTooltip(new FakeTooltip(), { ...state, disableTooltips: true }), false);
	assert.equal(buttonQueryTooltip(new FakeTooltip(), { ...state, arrow: LauncherArrow.Internal }), false);
	assert.equal(buttonQueryTooltip(new FakeTooltip(), { ...state, items: [] }), false);
});
