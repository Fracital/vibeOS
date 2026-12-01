// xfce4-panel e801d6e2, plugins/tasklist/tasklist-widget.c: the text helpers
// of the tasklist's proxy menu items. GPL-2.0-or-later. The window action
// menu is xfw/xfw-window-action-menu.ts.
import { XfwWindowState as State } from './tasklist-xfw.ts';

export { stripMnemonic } from '../../xfw/xfw-window-action-menu.ts';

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
