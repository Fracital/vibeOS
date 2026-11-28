// xfwm4 4.20.0, settings-dialogs/workspace-settings.c: xfconf binding
// declarations in workspace_dialog_configure_widgets order. Unset values
// are the xfwm4-workspace-dialog.glade adjustments; a removed property
// gives the spin "value" pspec default 0, clamped to the lower bound.
// adjustment1 sets lower 1 and no value: gtk_adjustment_set_lower does not
// clamp, so the unset count spin holds 0.
import type { Binding } from './bindings.ts';
export const bindings: readonly Binding[] = [
	{key: 'workspace_count', signature: 'i', fallback: 0, removed: 1},
	{key: 'margin_top', signature: 'i', fallback: 0, removed: 0},
	{key: 'margin_right', signature: 'i', fallback: 0, removed: 0},
	{key: 'margin_bottom', signature: 'i', fallback: 0, removed: 0},
	{key: 'margin_left', signature: 'i', fallback: 0, removed: 0},
];
