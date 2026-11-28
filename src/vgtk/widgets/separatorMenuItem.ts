// GTK gtk/gtkseparatormenuitem.c: a GtkMenuItem whose CSS node is
// "separator" (menu > separator in the theme), with ATK role separator, an
// empty label and no child.
import { GtkMenuItem } from './menu';
import type { WidgetProperties } from './widget';

export class GtkSeparatorMenuItem extends GtkMenuItem {
	constructor(properties: WidgetProperties = {}) {
		super(properties, 'separator');
		this.element.setAttribute('role', 'separator');
		this.element.setAttribute('aria-orientation', 'horizontal');
	}
	// gtk_separator_menu_item_get_label returns "" and child_type is NULL,
	// so no GtkAccelLabel is ever created for the item.
	override setLabel(_label: string): void {}
	// _gtk_menu_item_is_selectable: never prelit, keyboard selected or
	// activated by a menu shell.
	override isSelectable(): boolean { return false; }
	override activate(): void {}
}
