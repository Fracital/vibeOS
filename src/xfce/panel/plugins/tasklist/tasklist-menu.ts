// libxfce4windowing 4.20.7, libxfce4windowingui/xfw-window-action-menu.c:
// the items xfw_window_action_menu_new builds and what update_menu_items and
// update_move_submenu make of them, as data the view turns into GtkMenus.
// Also the text helpers of the tasklist's proxy menu items. LGPL-2.1-or-later.
import { XfwWindowCapabilities as Caps, XfwWindowState as State } from './tasklist-xfw.ts';

// gtk_label_set_text_with_mnemonic without the underline: vgtk labels have
// no mnemonics
export function stripMnemonic(text: string): string {
	return text.replace(/__|_/g, match => match === '__' ? '_' : '');
}

// g_markup_printf_escaped
export function escapeMarkup(text: string): string {
	return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c]!);
}

// xfce_tasklist_button_proxy_menu_item: bold italic for the active window,
// bold for an urgent one
export function proxyMenuItemMarkup(label: string, state: number): string {
	const text = escapeMarkup(label);
	if ((state & State.Active) !== 0) return '<b><i>' + text + '</i></b>';
	if ((state & State.Urgent) !== 0) return '<b>' + text + '</b>';
	return text;
}

// update_move_submenu's mnemonic label for one workspace
export function workspaceItemLabel(name: string | null, index: number): string {
	const number = index + 1;
	if (name === null) return number < 10 ? 'Workspace _' + number : 'Workspace ' + number;
	if (number >= 10) return name;
	let label = name.replace(/_/g, '__');
	const match = new RegExp('(?:^|[^\\d])(' + number + ')(?:[^\\d]|$)').exec(label);
	if (match) {
		const digit = match.index + match[0].lastIndexOf(String(number));
		label = label.slice(0, digit) + '_' + label.slice(digit);
	} else label += ' (_' + number + ')';
	return label;
}

export type ActionMenuIcon = 'minimize' | 'maximize' | 'close';
export interface ActionMenuItem {
	kind: 'item' | 'image' | 'check' | 'radio' | 'separator' | 'submenu';
	// with mnemonic underlines
	label: string;
	action?: string;
	workspace?: number;
	icon?: ActionMenuIcon;
	sensitive: boolean;
	visible: boolean;
	active?: boolean;
	submenu?: ActionMenuItem[];
}

// xfw_window_action_menu_constructed with update_menu_items applied; the
// direction items need xfw_workspace_get_neighbor, which the dummy
// workspace answers with NULL
export function actionMenuItems(state: number, caps: number, workspaces: readonly { id: number; name: string }[], workspace: number | null): ActionMenuItem[] {
	const minimized = (state & State.Minimized) !== 0;
	const maximized = (state & State.Maximized) !== 0;
	const above = (state & State.Above) !== 0;
	const pinned = (state & State.Pinned) !== 0;
	const changeWorkspace = (caps & Caps.CanChangeWorkspace) !== 0;
	const has = (bit: number) => (caps & bit) !== 0;
	const items: ActionMenuItem[] = [
		{ kind: 'image', label: minimized ? 'Unmi_nimize' : 'Mi_nimize', action: 'minimize', icon: 'minimize', visible: true,
			sensitive: (!minimized && has(Caps.CanMinimize)) || (minimized && has(Caps.CanUnminimize)) },
		{ kind: 'image', label: maximized ? 'Unma_ximize' : 'Ma_ximize', action: 'maximize', icon: 'maximize', visible: true,
			sensitive: (!maximized && has(Caps.CanMaximize)) || (maximized && has(Caps.CanUnmaximize)) },
		{ kind: 'item', label: '_Move', action: 'move', visible: true, sensitive: has(Caps.CanMove) },
		{ kind: 'item', label: '_Resize', action: 'resize', visible: true, sensitive: has(Caps.CanResize) },
		{ kind: 'separator', label: '', visible: true, sensitive: true },
		{ kind: 'check', label: 'Always on _Top', action: 'above', visible: true, active: above,
			sensitive: (!above && has(Caps.CanPlaceAbove)) || (above && has(Caps.CanUnplaceAbove)) },
		{ kind: 'radio', label: '_Always on Visible Workspace', action: 'pin', visible: true, active: pinned, sensitive: changeWorkspace },
		{ kind: 'radio', label: '_Only on This Workspace', action: 'pin', visible: true, active: !pinned, sensitive: changeWorkspace },
	];
	for (const label of ['Move to Workspace _Left', 'Move to Workspace R_ight', 'Move to Workspace _Up', 'Move to Workspace _Down'])
		items.push({ kind: 'item', label, action: 'workspace-direction', visible: false, sensitive: true });
	const submenu = changeWorkspace && workspaces.length > 1 ? workspaces.map((other, index): ActionMenuItem => ({
		kind: 'item', label: workspaceItemLabel(other.name || null, index), action: 'workspace', workspace: other.id,
		visible: true, sensitive: other.id !== workspace,
	})) : undefined;
	items.push({ kind: 'submenu', label: 'Move to Another _Workspace', visible: submenu !== undefined, sensitive: true, submenu });
	items.push({ kind: 'separator', label: '', visible: true, sensitive: true });
	items.push({ kind: 'image', label: '_Close', action: 'close', icon: 'close', visible: true, sensitive: true });
	return items;
}
