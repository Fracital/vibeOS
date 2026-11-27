// Thunar 4.21.7 c5787ce8, thunar/thunar-history.c: thunar_history_show_menu.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// The worker provides cached file names, parse names, icon URLs and menu IDs.
// GtkMenu popup replaces the blocking nested GTK main loop.
import { GtkMenu, GtkImageMenuItem } from '../../vgtk/widgets/menu';
import type { GtkWidget } from '../../vgtk/widgets/widget';
import type { HistoryMenuEntry } from './thunar-history';

export function showHistoryMenu(
	entries: readonly HistoryMenuEntry[],
	parent: GtkWidget,
	activate: (id: number) => void,
	pointer?: {clientX: number; clientY: number},
): GtkMenu | undefined {
	// thunar_gtk_menu_run_at_event does not show empty menus.
	if (!entries.length) return undefined;
	const menu = new GtkMenu();
	menu.element.classList.add('thunar-history-menu');
	for (const entry of entries) {
		const item = new GtkImageMenuItem({
			label: entry.displayName,
			'tooltip-text': entry.parseName,
			'icon-name': entry.iconName,
			'pixel-size': 16,
			src: entry.iconUrl,
		});
		item.connect('activate', () => activate(entry.id));
		menu.append(item);
	}
	// The toolkit's popdown restores focus after emitting deactivate.
	// Defer destruction until that callback completes.
	menu.connect('deactivate', () => queueMicrotask(() => menu.destroy()));
	if (pointer) menu.popupAtPointer(pointer,parent);
	else menu.popupAtWidget(parent, 'south-west', 'north-west');
	return menu;
}
