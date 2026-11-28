const assert = require('node:assert/strict');
const { test, mock } = require('node:test');
const completion = require('../../../.parity/vgtk-tests/widgets/entryCompletion.js');
const { GtkListStore } = require('../../../.parity/vgtk-tests/widgets/treeStore.js');
const { GtkEntryCompletion, computeCompletionPrefix, eventModifierState, modifierMask, completionTimeout, completionPageStep } = completion;

const chars = text => [...text];

// The GtkEntry side of CompletionEntry: set_text blocks the completion's
// changed handler, edits do not, and both emit insert-text first.
class FakeEntry {
	constructor() {
		this.text = '';
		this.selection = [0, 0];
		this.focus = true;
		this.mapped = true;
		// undefined is outside an event dispatch
		this.state = 0;
		this.popup = undefined;
		this.changes = [];
	}
	getText() { return this.text; }
	replace(text, edit) {
		if (text === this.text) return;
		if (!edit || edit.inserted) this.completion?.textInserted();
		this.text = text;
		const end = chars(text).length;
		this.selection = [end, end];
		this.changes.push(text);
		if (edit) this.completion?.changed();
	}
	setText(text) { this.replace(text); }
	insertText(text, position) {
		const c = chars(this.text);
		const at = position < 0 ? c.length : Math.min(position, c.length);
		this.replace(c.slice(0, at).join('') + text + c.slice(at).join(''), { inserted: true });
	}
	// typing replaces the selection, as gtk_entry_enter_text does
	type(text) {
		const c = chars(this.text);
		const [start, end] = this.selection;
		this.replace(c.slice(0, start).join('') + text + c.slice(end).join(''), { inserted: true });
	}
	backspace() {
		const c = chars(this.text);
		const [start, end] = this.selection;
		this.replace(start === end ? c.slice(0, start - 1).concat(c.slice(end)).join('') : c.slice(0, start).concat(c.slice(end)).join(''), { inserted: false });
	}
	selectRegion(start, end) {
		const length = chars(this.text).length;
		const clamp = value => value < 0 || value > length ? length : value;
		this.selection = [Math.min(clamp(start), clamp(end)), Math.max(clamp(start), clamp(end))];
	}
	setPosition(position) { this.selectRegion(position, position); }
	getSelectionBounds() { return [...this.selection]; }
	hasFocus() { return this.focus; }
	isMapped() { return this.mapped; }
	currentEventState() { return this.state; }
	mapPopup(rows, selected) { this.popup = { rows: [...rows], selected }; }
	updatePopup(rows, selected) { this.popup = { rows: [...rows], selected }; }
	unmapPopup() { this.popup = undefined; }
	setCompletion(value) {
		if (this.completion === value) return;
		this.completion?.disconnectEntry();
		this.completion = value;
		value?.connectEntry(this);
	}
	key(key, extra = {}) { return this.completion.keyPress({ key, ...extra }); }
}

function setup(texts, properties = {}) {
	const model = new GtkListStore(['string']);
	for (const text of texts) model.append([text]);
	const c = new GtkEntryCompletion({ 'text-column': 0, ...properties });
	c.setModel(model);
	const entry = new FakeEntry();
	entry.setCompletion(c);
	return { model, c, entry };
}

test('GTK 3.24 defaults and the COMPLETION_TIMEOUT popup', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	assert.equal(completionTimeout, 100);
	assert.equal(completionPageStep, 14);
	const defaults = new GtkEntryCompletion();
	assert.equal(defaults.getTextColumn(), -1);
	assert.equal(defaults.getMinimumKeyLength(), 1);
	assert.equal(defaults.getInlineCompletion(), false);
	assert.equal(defaults.getInlineSelection(), false);
	assert.equal(defaults.getPopupCompletion(), true);
	assert.equal(defaults.getPopupSingleMatch(), true);
	assert.equal(defaults.getPopupSetWidth(), true);

	const { c, entry } = setup(['Firefox', 'firefox-esr', 'xfce4-terminal']);
	entry.type('f');
	t.mock.timers.tick(completionTimeout - 1);
	assert.equal(entry.popup, undefined);
	t.mock.timers.tick(1);
	// the default match func compares the casefolded key with the casefolded row
	assert.deepEqual(entry.popup, { rows: ['Firefox', 'firefox-esr'], selected: -1 });
	assert.equal(c.isPopupMapped(), true);
	assert.equal(c.hasGrab(), true);
	// every edit reinstalls the timeout; the popup stays until it fires
	entry.type('i');
	t.mock.timers.tick(completionTimeout - 1);
	assert.deepEqual(entry.popup.rows, ['Firefox', 'firefox-esr']);
	entry.type('r');
	t.mock.timers.tick(completionTimeout - 1);
	entry.type('x');
	t.mock.timers.tick(completionTimeout);
	assert.equal(entry.popup, undefined);
	assert.equal(c.hasGrab(), false);
});

test('gtk_entry_set_text neither restarts the timeout nor pops down', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { entry } = setup(['alpha', 'alpine', 'beta']);
	entry.type('a');
	t.mock.timers.tick(completionTimeout);
	assert.deepEqual(entry.popup.rows, ['alpha', 'alpine']);
	entry.setText('b');
	t.mock.timers.tick(completionTimeout * 5);
	assert.deepEqual(entry.popup.rows, ['alpha', 'alpine']);
	// an edit to the empty text pops down at once with minimum-key-length 1
	entry.selectRegion(0, -1);
	entry.backspace();
	assert.equal(entry.popup, undefined);
});

test('minimum-key-length, popup-single-match, focus and the recorded device', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let { c, entry } = setup(['alpha', 'alpine'], { 'minimum-key-length': 2 });
	entry.type('a');
	t.mock.timers.tick(completionTimeout);
	assert.equal(entry.popup, undefined);
	entry.type('l');
	t.mock.timers.tick(completionTimeout);
	assert.deepEqual(entry.popup.rows, ['alpha', 'alpine']);

	({ c, entry } = setup(['alpha', 'beta'], { 'popup-single-match': false }));
	entry.type('a');
	t.mock.timers.tick(completionTimeout);
	assert.equal(entry.popup, undefined);
	c.setPopupSingleMatch(true);
	entry.type('l');
	t.mock.timers.tick(completionTimeout);
	assert.deepEqual(entry.popup.rows, ['alpha']);

	// gtk_entry_completion_popup needs the entry focus
	({ c, entry } = setup(['alpha']));
	entry.focus = false;
	entry.type('a');
	t.mock.timers.tick(completionTimeout);
	assert.equal(entry.popup, undefined);

	// without a current event no device is recorded and no window maps
	({ c, entry } = setup(['alpha']));
	entry.state = undefined;
	entry.type('a');
	t.mock.timers.tick(completionTimeout);
	assert.equal(entry.popup, undefined);
	assert.equal(c.hasGrab(), false);

	// popup-completion FALSE disconnects the timeout entirely
	({ c, entry } = setup(['alpha'], { 'popup-completion': false }));
	entry.type('a');
	t.mock.timers.tick(completionTimeout);
	assert.equal(entry.popup, undefined);
	c.complete();
	assert.equal(entry.popup, undefined);
	const noMatches = [];
	c.connect('no-matches', () => noMatches.push(entry.getText()));
	entry.setText('z');
	c.complete();
	assert.deepEqual(noMatches, ['z']);
});

test('gtk_entry_completion_set_match_func replaces the prefix match', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { c, model, entry } = setup(['xfce4-terminal', 'mousepad', 'thunar']);
	const keys = [];
	c.setMatchFunc((completion, key, iter) => {
		assert.equal(completion, c);
		keys.push(key);
		return String(model.get(iter, 0)).includes(entry.getText());
	});
	entry.type('UN');
	entry.setText('un');
	t.mock.timers.tick(completionTimeout);
	assert.deepEqual(entry.popup.rows, ['thunar']);
	assert.deepEqual([...new Set(keys)], ['un']);
	// the filter model evaluates rows inserted later with the same key
	model.append(['unzip']);
	assert.deepEqual(entry.popup.rows, ['thunar', 'unzip']);
});

test('Up and Down walk current_selected and wrap through the typed text', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { entry } = setup(['a1', 'a2', 'a3']);
	entry.type('a');
	t.mock.timers.tick(completionTimeout);
	const walk = keys => keys.map(key => {
		assert.equal(entry.key(key), true);
		return entry.popup.selected;
	});
	assert.deepEqual(walk(['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown']), [0, 1, 2, -1, 0]);
	assert.deepEqual(walk(['ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp']), [-1, 2, 1, 0]);
	// inline-selection is off, so the entry keeps the typed text
	assert.equal(entry.getText(), 'a');
});

test('Page_Up and Page_Down step by PAGE_STEP and stop at the ends', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const rows = Array.from({ length: 20 }, (_, i) => 'item' + i);
	const { entry } = setup(rows);
	entry.type('i');
	t.mock.timers.tick(completionTimeout);
	const walk = keys => keys.map(key => {
		assert.equal(entry.key(key), true);
		return entry.popup.selected;
	});
	assert.deepEqual(walk(['PageDown', 'PageDown', 'PageDown', 'PageDown']), [0, 14, 19, -1]);
	assert.deepEqual(walk(['PageUp', 'PageUp', 'PageUp', 'PageUp', 'PageUp']), [19, 5, 0, -1, 19]);
	// KP_Page_Down is not a cursor move for gtk_entry_completion_key_press
	assert.equal(entry.key('PageDown', { code: 'Numpad3' }), false);
	assert.equal(entry.popup.selected, 19);
});

test('Return emits match-selected with the event state, then the class handler', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { c, model, entry } = setup(['firefox', 'firefox-esr']);
	const selected = [];
	let handled = false;
	c.connect('match-selected', (_, m, iter, state) => {
		assert.equal(m, model);
		selected.push([model.get(iter, 0), state, entry.changes.length]);
		return handled;
	});
	entry.type('f');
	t.mock.timers.tick(completionTimeout);
	entry.key('ArrowDown');
	entry.key('ArrowDown');
	entry.state = eventModifierState({ ctrlKey: true, shiftKey: false, altKey: false, metaKey: false });
	assert.equal(entry.key('Enter'), true);
	assert.deepEqual(selected, [['firefox-esr', modifierMask.control, 1]]);
	assert.equal(entry.popup, undefined);
	assert.equal(entry.getText(), 'firefox-esr');
	assert.deepEqual(entry.getSelectionBounds(), [11, 11]);
	// the timeout is gone, and set_text did not reinstall it
	t.mock.timers.tick(completionTimeout * 3);
	assert.equal(entry.popup, undefined);

	// a TRUE handler skips the class handler
	handled = true;
	entry.setText('f');
	entry.type('i');
	t.mock.timers.tick(completionTimeout);
	entry.key('ArrowDown');
	entry.state = 0;
	assert.equal(entry.key('Enter'), true);
	assert.deepEqual(selected[1], ['firefox', 0, entry.changes.length]);
	assert.equal(entry.getText(), 'fi');

	// no selected row: the popup goes and the entry's activate binding runs
	entry.type('r');
	t.mock.timers.tick(completionTimeout);
	assert.equal(entry.key('Enter'), false);
	assert.equal(entry.popup, undefined);
	assert.equal(selected.length, 2);
});

test('Return and Escape drop a pending timeout with the popup unmapped', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	for (const key of ['Enter', 'Escape']) {
		const { entry } = setup(['alpha']);
		entry.type('a');
		assert.equal(entry.key(key), false);
		t.mock.timers.tick(completionTimeout);
		assert.equal(entry.popup, undefined);
	}
	const { entry } = setup(['alpha']);
	entry.type('a');
	assert.equal(entry.key('ArrowDown'), false);
	t.mock.timers.tick(completionTimeout);
	assert.deepEqual(entry.popup.rows, ['alpha']);
});

test('Escape, Left, Right and Tab pop down', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { entry } = setup(['a1', 'a2']);
	const open = () => {
		entry.type('a');
		t.mock.timers.tick(completionTimeout);
		assert.ok(entry.popup);
	};
	for (const key of ['Escape', 'ArrowLeft', 'ArrowRight', 'Tab']) {
		open();
		assert.equal(entry.key(key), false, key);
		assert.equal(entry.popup, undefined);
		entry.setText('');
	}
	// with a selected row (and no inline-selection) the key is consumed
	for (const key of ['Escape', 'ArrowLeft', 'ArrowRight']) {
		open();
		entry.key('ArrowDown');
		assert.equal(entry.key(key), true, key);
		assert.equal(entry.popup, undefined);
		entry.setText('');
	}
	open();
	entry.key('ArrowDown');
	assert.equal(entry.key('Tab'), false);
	assert.equal(entry.popup, undefined);
});

test('inline-selection shows the row under the cursor and restores the typed text', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { c, entry } = setup(['abc', 'abd'], { 'inline-selection': true });
	entry.type('ab');
	t.mock.timers.tick(completionTimeout);
	entry.key('ArrowDown');
	assert.equal(c.getCompletionPrefix(), 'ab');
	assert.equal(entry.getText(), 'abc');
	assert.deepEqual(entry.getSelectionBounds(), [2, 3]);
	entry.key('ArrowDown');
	assert.equal(entry.getText(), 'abd');
	entry.key('ArrowDown');
	assert.equal(entry.getText(), 'ab');
	assert.deepEqual(entry.getSelectionBounds(), [2, 2]);
	entry.key('ArrowUp');
	assert.equal(entry.getText(), 'abd');
	// the cursor moves are not edits: the popup stays put
	t.mock.timers.tick(completionTimeout * 3);
	assert.deepEqual(entry.popup.rows, ['abc', 'abd']);
	// Escape rejects the tentative completion
	assert.equal(entry.key('Escape'), true);
	assert.equal(entry.getText(), 'ab');
	assert.equal(c.getCompletionPrefix(), undefined);
});

test('inline-completion inserts and selects the common prefix from insert-text', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { c, entry } = setup(['xfce4-terminal', 'xfce4-taskmanager', 'thunar'], { 'inline-completion': true });
	entry.type('x');
	// check_completion_callback runs in an idle: complete, then insert_prefix
	t.mock.timers.tick(0);
	assert.deepEqual(entry.popup.rows, ['xfce4-terminal', 'xfce4-taskmanager']);
	assert.equal(entry.getText(), 'xfce4-t');
	assert.deepEqual(entry.getSelectionBounds(), [1, 7]);
	// activate accepts the completion: the cursor goes to the end
	c.accept();
	assert.deepEqual(entry.getSelectionBounds(), [7, 7]);
	// a moved cursor clears has_completion
	entry.type('e');
	t.mock.timers.tick(0);
	assert.equal(entry.getText(), 'xfce4-terminal');
	assert.deepEqual(entry.getSelectionBounds(), [8, 14]);
	entry.setPosition(3);
	c.accept();
	assert.deepEqual(entry.getSelectionBounds(), [3, 3]);
	// gtk_entry_set_text emits insert-text, so it schedules the idle too
	entry.setText('th');
	t.mock.timers.tick(0);
	assert.equal(entry.getText(), 'thunar');
	assert.deepEqual(entry.getSelectionBounds(), [2, 6]);
	// a TRUE insert-prefix handler takes over the insertion
	const prefixes = [];
	c.connect('insert-prefix', (_, prefix) => {
		prefixes.push(prefix);
		return true;
	});
	entry.setText('xf');
	t.mock.timers.tick(0);
	assert.deepEqual(prefixes, ['xfce4-t']);
	assert.equal(entry.getText(), 'xf');
	// gtk_entry_completion_insert_prefix works without a popup or a timeout
	assert.equal(c.computePrefix('xfce4-ta'), 'xfce4-taskmanager');
	assert.equal(c.computePrefix('q'), undefined);
});

test('gtk_entry_completion_compute_prefix strips a partial UTF-8 character', () => {
	assert.equal(computeCompletionPrefix(['firefox', 'firefox-esr', 'xfce4-terminal'], 'fi'), 'firefox');
	assert.equal(computeCompletionPrefix(['Firefox', 'firefox'], 'fi'), 'firefox');
	assert.equal(computeCompletionPrefix(['xfce4-terminal', 'xfce4-taskmanager'], 'xf'), 'xfce4-t');
	assert.equal(computeCompletionPrefix(['abc'], 'x'), undefined);
	assert.equal(computeCompletionPrefix(['café', 'cafè'], 'c'), 'caf');
	assert.equal(computeCompletionPrefix(['\u{1f600}a', '\u{1f601}b'], ''), '');
	assert.equal(computeCompletionPrefix([undefined, 'one'], 'o'), 'one');
});

test('real_insert_prefix selects characters, not UTF-16 units', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { c, entry } = setup(['\u{1f600}ab'], { 'inline-completion': true });
	entry.setText('\u{1f600}');
	t.mock.timers.tick(0);
	assert.equal(entry.getText(), '\u{1f600}ab');
	assert.deepEqual(entry.getSelectionBounds(), [1, 3]);
	c.setTextColumn(-1);
	assert.equal(c.computePrefix(''), undefined);
});

test('a held model defers the idle and the timeout to releaseModel', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { c, model, entry } = setup([], { 'inline-completion': true });
	c.holdModel();
	entry.type('x');
	t.mock.timers.tick(completionTimeout * 2);
	assert.equal(entry.popup, undefined);
	assert.equal(entry.getText(), 'x');
	model.append(['xfce4-terminal']);
	model.append(['xfce4-taskmanager']);
	c.releaseModel();
	// the idle ran first: complete and insert the prefix, whose insertion
	// reinstalled the timeout in place of the deferred one
	assert.deepEqual(entry.popup.rows, ['xfce4-terminal', 'xfce4-taskmanager']);
	assert.equal(entry.getText(), 'xfce4-t');
	c.releaseModel();
	assert.equal(entry.getText(), 'xfce4-t');
});

test('a press on a row selects it; hover selection feeds Return', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { c, model, entry } = setup(['a1', 'a2', 'a3']);
	const selected = [];
	c.connect('match-selected', (_, m, iter, state) => {
		selected.push([model.get(iter, 0), state]);
		return false;
	});
	entry.type('a');
	t.mock.timers.tick(completionTimeout);
	// the crossing into a popup that appeared under the pointer is ignored
	c.popupEnter(2);
	assert.equal(entry.popup.selected, -1);
	c.popupMotion(1);
	assert.equal(entry.popup.selected, 1);
	c.popupEnter(2);
	assert.equal(entry.popup.selected, 2);
	assert.equal(entry.key('Enter'), true);
	assert.deepEqual(selected, [['a3', 0]]);
	assert.equal(entry.getText(), 'a3');

	entry.setText('');
	entry.type('a');
	t.mock.timers.tick(completionTimeout);
	entry.state = modifierMask.control;
	assert.equal(c.popupButtonPress(0), true);
	assert.deepEqual(selected[1], ['a1', modifierMask.control]);
	assert.equal(entry.popup, undefined);
	assert.equal(c.popupButtonPress(0), false);
});

test('disconnecting the entry drops the popup, the timeout and the idle', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { c, entry } = setup(['alpha', 'alpine'], { 'inline-completion': true });
	entry.type('a');
	t.mock.timers.tick(completionTimeout);
	assert.ok(entry.popup);
	entry.setText('al');
	entry.setCompletion(undefined);
	assert.equal(entry.popup, undefined);
	assert.equal(c.getEntry(), undefined);
	t.mock.timers.tick(completionTimeout);
	assert.equal(entry.getText(), 'al');
	entry.setCompletion(c);
	c.dispose();
	assert.equal(entry.completion, undefined);
});

test('eventModifierState follows GdkModifierType', () => {
	const event = (mods, caps = false) => ({ shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...mods, getModifierState: key => key === 'CapsLock' && caps });
	assert.equal(eventModifierState(event({})), 0);
	assert.equal(eventModifierState(event({ ctrlKey: true })), 4);
	assert.equal(eventModifierState(event({ shiftKey: true, altKey: true })), 1 | 8);
	assert.equal(eventModifierState(event({ metaKey: true }, true)), (1 << 26) | 2);
});
