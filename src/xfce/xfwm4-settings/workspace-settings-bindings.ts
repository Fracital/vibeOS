// xfwm4 4.20, settings-dialogs/workspace-settings.c, 7cadce332: xfconf binding declarations.
import type { Binding } from './bindings.ts';
export const bindings: readonly Binding[] = [
	{key: 'workspace_count', signature: 'i', fallback: 1},
	{key: 'margin_top', signature: 'i', fallback: 0},
	{key: 'margin_right', signature: 'i', fallback: 0},
	{key: 'margin_bottom', signature: 'i', fallback: 0},
	{key: 'margin_left', signature: 'i', fallback: 0},
];
