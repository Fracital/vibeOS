// Expected values come from libxfce4ui 4.21.9 libxfce4kbd-private
// xfce-shortcuts.c, xfce-shortcuts-xfwm4.c and xfce-shortcut-dialog.c.
// xfce-shortcut-dialog.view.ts needs a DOM, so only the dialog texts are
// covered here; the widget module is checked by tsc.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shortcutDialogTexts, shortcutKeycaps } from '../xfce-shortcut-dialog.ts';
import { shortcutConflictPlan, xfceShortcutConflictDialog, xfceShortcutsXfwm4GetFeatureName, xfceShortcutsXfwm4GetFeatureList, defaultAcceleratorLabel, GTK_RESPONSE_ACCEPT, GTK_RESPONSE_REJECT } from '../xfce-shortcuts.ts';

const close = { type: 'mixed', icon: 'window-close-symbolic', label: 'Close', response: -7 };

test('shortcut dialog title, icon, explanation and Clear button per provider', () => {
	const prompt = '<span size=\'x-large\'><b>Please press a key</b></span>';
	assert.deepEqual(shortcutDialogTexts('xfwm4', 'Close window'), { title: 'Window Manager Action Shortcut', actionType: 'action', iconName: 'org.xfce.xfwm4', explanation: 'Press keyboard keys to trigger the action \'Close window\'.', clear: true, prompt });
	assert.deepEqual(shortcutDialogTexts('commands', 'xfce4-terminal'), { title: 'Command Shortcut', actionType: 'command', iconName: 'org.xfce.settings.keyboard', explanation: 'Press keyboard keys to trigger the command \'xfce4-terminal\'.', clear: false, prompt });
	assert.deepEqual(shortcutDialogTexts('xfdesktop', 'Next background'), { title: 'Shortcut', actionType: 'action', iconName: 'input-keyboard', explanation: 'Press keyboard keys to trigger the action \'Next background\'.', clear: false, prompt });
	assert.deepEqual(shortcutKeycaps('Ctrl+Alt+<'), ['<span size=\'large\'>Ctrl</span>', '<span size=\'large\'>Alt</span>', '<span size=\'large\'>&lt;</span>']);
	// g_strsplit keeps the empty pieces around a '+' key
	assert.deepEqual(shortcutKeycaps('Ctrl++'), ['<span size=\'large\'>Ctrl</span>', '<span size=\'large\'></span>', '<span size=\'large\'></span>']);
});

test('xfwm4 feature names', () => {
	assert.equal(xfceShortcutsXfwm4GetFeatureList().length, 80);
	assert.equal(xfceShortcutsXfwm4GetFeatureList()[0], 'popup_menu_key');
	assert.equal(xfceShortcutsXfwm4GetFeatureName('cycle_reverse_windows_key'), 'Cycle windows (Reverse)');
	assert.equal(xfceShortcutsXfwm4GetFeatureName('del_active_workspace_key'), 'Delete active workspace');
	assert.equal(xfceShortcutsXfwm4GetFeatureName('bogus'), undefined);
	assert.equal(defaultAcceleratorLabel('<Alt><Primary><Shift>t'), 'Shift+Ctrl+Alt+T');
	assert.equal(defaultAcceleratorLabel('<Super>space'), 'Super+Space');
	assert.equal(defaultAcceleratorLabel('<Primary>backslash'), 'Ctrl+Backslash');
	assert.equal(defaultAcceleratorLabel('<Primary>KP_1'), 'Ctrl+KP 1');
	assert.equal(defaultAcceleratorLabel('F11'), 'F11');
	assert.equal(defaultAcceleratorLabel('DefinitelyNotAKey'), '');
});

test('conflict dialog texts and buttons per owner and other provider', () => {
	const plan = (owner, other, ownerAction, otherAction, ignoreSameProvider = false) => shortcutConflictPlan({ owner, other, shortcut: '<Primary><Alt>t', ownerAction, otherAction, ignoreSameProvider });
	assert.deepEqual(plan('xfwm4', 'xfwm4', 'a', 'b', true), { kind: 'accept' });
	assert.deepEqual(plan('commands', 'commands', 'xterm', 'xterm'), { kind: 'dialog', returns: 'reject', spec: { icon: 'dialog-warning', primary: 'Ctrl+Alt+T already triggers this action.', secondary: 'Please use another key combination.', buttons: [close], modal: true } });
	const question = (owner, other, ownerAction, otherAction, secondary, use, keep) => ({ kind: 'dialog', returns: 'response', spec: {
		title: 'Conflicting actions for Ctrl+Alt+T', icon: 'dialog-question', primary: 'Conflicting actions for Ctrl+Alt+T', secondary,
		buttons: [{ type: 'mixed', label: use, response: -3 }, { type: 'mixed', label: keep, response: -2 }], modal: true,
	} });
	assert.deepEqual(plan('xfwm4', 'xfwm4', 'close_window_key', 'hide_window_key'), question('xfwm4', 'xfwm4', 0, 0, 'This shortcut is already being used for the action \'Hide window\'. Which action do you want to use?', 'Use \'Close window\'', 'Keep \'Hide window\''));
	assert.deepEqual(plan('xfwm4', 'commands', 'close_window_key', 'xterm'), question(0, 0, 0, 0, 'This shortcut is already being used for the command \'xterm\'. Which action do you want to use?', 'Use \'Close window\'', 'Keep \'xterm\''));
	assert.deepEqual(plan('commands', 'commands', 'xterm', 'thunar'), question(0, 0, 0, 0, 'This shortcut is already being used for the command \'thunar\'. Which action do you want to use?', 'Use \'xterm\'', 'Keep \'thunar\''));
	assert.deepEqual(plan('commands', 'xfwm4', 'xterm', 'bogus_key'), question(0, 0, 0, 0, 'This shortcut is already being used by the action \'(null)\'. Which action do you want to use?', 'Use \'xterm\'', 'Keep \'(null)\''));
	assert.deepEqual(plan('xfdesktop', 'commands', 'a', 'b'), { kind: 'dialog', returns: 'reject', spec: {
		title: 'Conflicting actions for Ctrl+Alt+T', icon: 'dialog-error', primary: 'Conflicting actions for Ctrl+Alt+T', secondary: 'This shortcut is already being used for something else.',
		buttons: [{ type: 'stock', label: 'window-close-symbolic', response: -7 }], modal: true,
	} });
	assert.equal(shortcutConflictPlan({ owner: 'a', other: 'a', shortcut: 'x', ownerAction: 'p', otherAction: 'p', ignoreSameProvider: false, label: () => 'L' }).spec.primary, 'L already triggers this action.');
});

test('xfce_shortcut_conflict_dialog return values', async () => {
	const run = (response, request) => xfceShortcutConflictDialog(async () => response, { shortcut: 'x', ignoreSameProvider: false, ...request });
	assert.equal(await run(-4, { owner: 'xfwm4', other: 'xfwm4', ignoreSameProvider: true }), GTK_RESPONSE_ACCEPT);
	assert.equal(await run(GTK_RESPONSE_ACCEPT, { owner: 'xfwm4', other: 'commands', ownerAction: 'up_key', otherAction: 'a' }), GTK_RESPONSE_ACCEPT);
	assert.equal(await run(-4, { owner: 'xfwm4', other: 'commands', ownerAction: 'up_key', otherAction: 'a' }), -4);
	assert.equal(await run(-7, { owner: 'commands', other: 'commands', ownerAction: 'a', otherAction: 'a' }), GTK_RESPONSE_REJECT);
	assert.equal(await run(-7, { owner: 'x', other: 'y', ownerAction: 'a', otherAction: 'b' }), GTK_RESPONSE_REJECT);
});
