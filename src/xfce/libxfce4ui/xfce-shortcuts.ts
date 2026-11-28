// libxfce4ui 4.21.9 libxfce4kbd-private/xfce-shortcuts.c
// xfce_shortcut_conflict_dialog, with xfce-shortcuts-xfwm4.c
// (xfwm4_shortcut_values, xfce_shortcuts_xfwm4_get_feature_name) and
// xfce-dialogs.c xfce_dialog_show_warning. LGPL-2.0-or-later. No widgets:
// the dialogs are XfceMessageDialogSpec values that a show callback runs,
// xfce-dialogs.view.ts runXfceMessageDialog in a view or HelpHost.message
// in a worker.
//
// gtk_accelerator_parse and gtk_accelerator_get_label are S1's
// (src/vgtk/widgets/inputGrab.ts acceleratorParse and acceleratorGetLabel,
// not on master yet): ports pass the label function, and
// defaultAcceleratorLabel stands in until then.

import { GTK_RESPONSE_CLOSE, type XfceMessageDialogSpec } from './xfce-dialogs.ts';

// gtk/gtkdialog.h
export const GTK_RESPONSE_REJECT = -2;
export const GTK_RESPONSE_ACCEPT = -3;

// xfce-shortcuts-xfwm4.c xfwm4_shortcut_values as [feature, name]
export const xfwm4ShortcutValues: readonly (readonly [string, string])[] = [
	['popup_menu_key', 'Window operations menu'],
	['up_key', 'Up'],
	['down_key', 'Down'],
	['left_key', 'Left'],
	['right_key', 'Right'],
	['cancel_key', 'Cancel'],
	['cycle_windows_key', 'Cycle windows'],
	['cycle_reverse_windows_key', 'Cycle windows (Reverse)'],
	['switch_window_key', 'Switch window for same application'],
	['switch_application_key', 'Switch application'],
	['close_window_key', 'Close window'],
	['maximize_horiz_key', 'Maximize window horizontally'],
	['maximize_vert_key', 'Maximize window vertically'],
	['maximize_window_key', 'Maximize window'],
	['hide_window_key', 'Hide window'],
	['move_window_key', 'Move window'],
	['resize_window_key', 'Resize window'],
	['shade_window_key', 'Shade window'],
	['stick_window_key', 'Stick window'],
	['raise_window_key', 'Raise window'],
	['lower_window_key', 'Lower window'],
	['raiselower_window_key', 'Raise or lower window'],
	['fill_window_key', 'Fill window'],
	['fill_horiz_key', 'Fill window horizontally'],
	['fill_vert_key', 'Fill window vertically'],
	['above_key', 'Toggle above'],
	['fullscreen_key', 'Toggle fullscreen'],
	['move_window_to_monitor_down_key', 'Move window to lower monitor'],
	['move_window_to_monitor_left_key', 'Move window to left monitor'],
	['move_window_to_monitor_right_key', 'Move window to right monitor'],
	['move_window_to_monitor_up_key', 'Move window to upper monitor'],
	['move_window_up_workspace_key', 'Move window to upper workspace'],
	['move_window_down_workspace_key', 'Move window to bottom workspace'],
	['move_window_left_workspace_key', 'Move window to left workspace'],
	['move_window_right_workspace_key', 'Move window to right workspace'],
	['move_window_prev_workspace_key', 'Move window to previous workspace'],
	['move_window_next_workspace_key', 'Move window to next workspace'],
	['move_window_workspace_1_key', 'Move window to workspace 1'],
	['move_window_workspace_2_key', 'Move window to workspace 2'],
	['move_window_workspace_3_key', 'Move window to workspace 3'],
	['move_window_workspace_4_key', 'Move window to workspace 4'],
	['move_window_workspace_5_key', 'Move window to workspace 5'],
	['move_window_workspace_6_key', 'Move window to workspace 6'],
	['move_window_workspace_7_key', 'Move window to workspace 7'],
	['move_window_workspace_8_key', 'Move window to workspace 8'],
	['move_window_workspace_9_key', 'Move window to workspace 9'],
	['move_window_workspace_10_key', 'Move window to workspace 10'],
	['move_window_workspace_11_key', 'Move window to workspace 11'],
	['move_window_workspace_12_key', 'Move window to workspace 12'],
	['tile_up_key', 'Tile window to the top'],
	['tile_down_key', 'Tile window to the bottom'],
	['tile_left_key', 'Tile window to the left'],
	['tile_right_key', 'Tile window to the right'],
	['tile_up_left_key', 'Tile window to the top-left'],
	['tile_up_right_key', 'Tile window to the top-right'],
	['tile_down_left_key', 'Tile window to the bottom-left'],
	['tile_down_right_key', 'Tile window to the bottom-right'],
	['show_desktop_key', 'Show desktop'],
	['up_workspace_key', 'Upper workspace'],
	['down_workspace_key', 'Bottom workspace'],
	['left_workspace_key', 'Left workspace'],
	['right_workspace_key', 'Right workspace'],
	['prev_workspace_key', 'Previous workspace'],
	['next_workspace_key', 'Next workspace'],
	['workspace_1_key', 'Workspace 1'],
	['workspace_2_key', 'Workspace 2'],
	['workspace_3_key', 'Workspace 3'],
	['workspace_4_key', 'Workspace 4'],
	['workspace_5_key', 'Workspace 5'],
	['workspace_6_key', 'Workspace 6'],
	['workspace_7_key', 'Workspace 7'],
	['workspace_8_key', 'Workspace 8'],
	['workspace_9_key', 'Workspace 9'],
	['workspace_10_key', 'Workspace 10'],
	['workspace_11_key', 'Workspace 11'],
	['workspace_12_key', 'Workspace 12'],
	['add_workspace_key', 'Add workspace'],
	['add_adjacent_workspace_key', 'Add adjacent workspace'],
	['del_workspace_key', 'Delete last workspace'],
	['del_active_workspace_key', 'Delete active workspace'],
];

// xfce-shortcuts-xfwm4.c xfce_shortcuts_xfwm4_get_feature_name
export function xfceShortcutsXfwm4GetFeatureName(feature: string): string | undefined {
	return xfwm4ShortcutValues.find(([key]) => key === feature)?.[1];
}

// xfce-shortcuts-xfwm4.c xfce_shortcuts_xfwm4_get_feature_list
export function xfceShortcutsXfwm4GetFeatureList(): string[] {
	return xfwm4ShortcutValues.map(([feature]) => feature);
}

// Stand-in for gtk_accelerator_get_label (gtk_accelerator_parse (shortcut))
// until S1's acceleratorGetLabel: modifiers in GTK's label order joined with
// '+', a one-character key upper-cased, and the key names GTK spells apart.
export function defaultAcceleratorLabel(accelerator: string): string {
	const names: Record<string, string> = { Primary: 'Ctrl', Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Super: 'Super', Meta: 'Meta', Hyper: 'Hyper', space: 'Space', Page_Up: 'Page Up', Page_Down: 'Page Down', plus: '+', minus: '-', equal: '=', comma: ',', period: '.', slash: '/', backslash: '\\', semicolon: ';', apostrophe: '\'', grave: '`' };
	const order = ['Shift', 'Control', 'Primary', 'Alt', 'Mod2', 'Mod3', 'Mod4', 'Mod5', 'Super', 'Hyper', 'Meta'];
	const mods = [...accelerator.matchAll(/<([^>]+)>/g)].map(match => match[1]).sort((a, b) => order.indexOf(a) - order.indexOf(b));
	const key = accelerator.replace(/<[^>]+>/g, '');
	return [...mods.map(mod => names[mod] ?? mod), names[key] ?? (key.length === 1 ? key.toUpperCase() : key)].filter(Boolean).join('+');
}

interface ConflictMessage { owner: string; other: string; message: string }

// xfce-shortcuts.c conflict_messages; every row has "Use '%s'" and "Keep '%s'"
const conflictMessages: readonly ConflictMessage[] = [
	{ owner: 'xfwm4', other: 'xfwm4', message: 'This shortcut is already being used for the action \'%s\'. Which action do you want to use?' },
	{ owner: 'xfwm4', other: 'commands', message: 'This shortcut is already being used for the command \'%s\'. Which action do you want to use?' },
	{ owner: 'commands', other: 'commands', message: 'This shortcut is already being used for the command \'%s\'. Which action do you want to use?' },
	{ owner: 'commands', other: 'xfwm4', message: 'This shortcut is already being used by the action \'%s\'. Which action do you want to use?' },
];

// g_strdup_printf with one %s: musl prints NULL as "(null)"
function printf(format: string, value: string | undefined): string {
	return format.replace('%s', () => value ?? '(null)');
}

// xfce-dialogs.c xfce_dialog_show_warning
export function warningDialogSpec(primary: string, secondary?: string): XfceMessageDialogSpec {
	return { icon: 'dialog-warning', primary, secondary, buttons: [{ type: 'mixed', icon: 'window-close-symbolic', label: 'Close', response: GTK_RESPONSE_CLOSE }], modal: true };
}

export interface ShortcutConflictRequest {
	// shortcut providers, "xfwm4" or "commands" in the rows above
	owner: string;
	other: string;
	shortcut: string;
	ownerAction?: string;
	otherAction?: string;
	ignoreSameProvider: boolean;
	// gtk_accelerator_get_label of gtk_accelerator_parse (shortcut)
	label?: (accelerator: string) => string;
}

// What xfce_shortcut_conflict_dialog shows: nothing (it returns ACCEPT), or
// a dialog after which it returns the response or REJECT.
export type ShortcutConflictPlan =
	| { kind: 'accept' }
	| { kind: 'dialog'; spec: XfceMessageDialogSpec; returns: 'response' | 'reject' };

// xfce-shortcuts.c xfce_shortcut_conflict_dialog, up to the dialog
export function shortcutConflictPlan(request: ShortcutConflictRequest): ShortcutConflictPlan {
	const { owner, other, ownerAction, otherAction } = request;
	if (owner === other && request.ignoreSameProvider) return { kind: 'accept' };

	// get the shortcut label
	const shortcutLabel = (request.label ?? defaultAcceleratorLabel)(request.shortcut);

	// this shortcut already exists in the provider, we don't want it twice
	if (owner === other && ownerAction === otherAction) {
		return { kind: 'dialog', spec: warningDialogSpec(printf('%s already triggers this action.', shortcutLabel), 'Please use another key combination.'), returns: 'reject' };
	}

	const title = printf('Conflicting actions for %s', shortcutLabel);
	const row = conflictMessages.find(item => item.owner === owner && item.other === other);
	if (row) {
		// the human readable strings of the xfwm4 action names
		const ownerActionName = ownerAction === undefined ? undefined : owner === 'xfwm4' ? xfceShortcutsXfwm4GetFeatureName(ownerAction) : ownerAction;
		const otherActionName = otherAction === undefined ? undefined : other === 'xfwm4' ? xfceShortcutsXfwm4GetFeatureName(otherAction) : otherAction;
		return {
			kind: 'dialog',
			spec: {
				title,
				icon: 'dialog-question',
				primary: title,
				secondary: printf(row.message, otherActionName),
				buttons: [
					{ type: 'mixed', label: printf('Use \'%s\'', ownerActionName), response: GTK_RESPONSE_ACCEPT },
					{ type: 'mixed', label: printf('Keep \'%s\'', otherActionName), response: GTK_RESPONSE_REJECT },
				],
				modal: true,
			},
			returns: 'response',
		};
	}
	// a stock button with the text "window-close-symbolic": GTK has no such
	// stock id, so the button shows that text
	return {
		kind: 'dialog',
		spec: { title, icon: 'dialog-error', primary: title, secondary: 'This shortcut is already being used for something else.', buttons: [{ type: 'stock', label: 'window-close-symbolic', response: GTK_RESPONSE_CLOSE }], modal: true },
		returns: 'reject',
	};
}

// xfce-shortcuts.c xfce_shortcut_conflict_dialog: GTK_RESPONSE_ACCEPT to give
// the shortcut to the owner action, GTK_RESPONSE_REJECT to keep the other
// one, or what else gtk_dialog_run returned (-4 for a closed window). show
// runs the dialog modally and resolves with its response.
export async function xfceShortcutConflictDialog(show: (spec: XfceMessageDialogSpec) => Promise<number>, request: ShortcutConflictRequest): Promise<number> {
	const plan = shortcutConflictPlan(request);
	if (plan.kind === 'accept') return GTK_RESPONSE_ACCEPT;
	const response = await show(plan.spec);
	return plan.returns === 'response' ? response : GTK_RESPONSE_REJECT;
}
