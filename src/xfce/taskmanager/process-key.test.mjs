import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processKeyAction } from './process-tree-view.ts';
const key = (key, modifiers = {}) => ({ key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...modifiers });
test('upstream filter escape clears when enabled, including an already empty filter', () => {
	assert.equal(processKeyAction(key('Escape'), true, true, false), 'clear-filter');
	assert.equal(processKeyAction(key('Escape'), true, false, false), 'close');
	assert.equal(processKeyAction(key('Escape'), false, true, true), 'close');
	assert.equal(processKeyAction(key('f', { ctrlKey: true }), false, false, false), 'focus-filter');
	assert.equal(processKeyAction(key('q', { ctrlKey: true }), true, true, false), 'close');
});
test('upstream tree keyboard operations require a selected task and exact copy and kill modifiers', () => {
	assert.equal(processKeyAction(key('ContextMenu'), false, false, true), 'menu');
	assert.equal(processKeyAction(key('Delete'), false, false, true), 'terminate');
	assert.equal(processKeyAction(key('Delete', { shiftKey: true }), false, false, true), 'kill');
	assert.equal(processKeyAction(key('Delete', { shiftKey: true, ctrlKey: true }), false, false, true), 'terminate');
	assert.equal(processKeyAction(key('Delete'), false, false, false), undefined);
	assert.equal(processKeyAction(key('c', { ctrlKey: true }), false, false, true), 'copy');
	assert.equal(processKeyAction(key('c', { ctrlKey: true, shiftKey: true }), false, false, true), undefined);
});
