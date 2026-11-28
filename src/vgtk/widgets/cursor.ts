// GDK gdk/gdkcursor.c gdk_cursor_new_for_display and gdk_cursor_new_from_name,
// gdk/gdkwindow.c gdk_window_set_cursor. A widget's DOM element stands in for
// its event GdkWindow; the browser draws CSS cursors, so a GdkCursorType maps
// to the CSS name that the cursor themes alias it to
// (gdk/wayland/gdkcursor-wayland.c name_map, read in reverse).
import type { GtkWidget } from './widget';

export type GdkCursorType = 'blank-cursor' | 'left-ptr' | 'hand1' | 'hand2' | 'xterm' | 'watch' | 'crosshair' | 'cross'
	| 'fleur' | 'question-arrow' | 'sb-h-double-arrow' | 'sb-v-double-arrow' | 'top-side' | 'bottom-side' | 'left-side'
	| 'right-side' | 'top-left-corner' | 'top-right-corner' | 'bottom-left-corner' | 'bottom-right-corner';
const cssNames: Record<GdkCursorType, string> = {
	'blank-cursor': 'none',
	'left-ptr': 'default',
	// X cursor font hand1 and hand2 are pointing hands; GDK_HAND2 is the
	// single-click "link" cursor of file managers and appfinder.
	hand1: 'pointer',
	hand2: 'pointer',
	xterm: 'text',
	watch: 'wait',
	crosshair: 'cell',
	cross: 'crosshair',
	fleur: 'move',
	'question-arrow': 'help',
	'sb-h-double-arrow': 'ew-resize',
	'sb-v-double-arrow': 'ns-resize',
	'top-side': 'n-resize',
	'bottom-side': 's-resize',
	'left-side': 'w-resize',
	'right-side': 'e-resize',
	'top-left-corner': 'nw-resize',
	'top-right-corner': 'ne-resize',
	'bottom-left-corner': 'sw-resize',
	'bottom-right-corner': 'se-resize',
};

export class GdkCursor {
	private constructor(readonly name: string, private readonly type?: GdkCursorType) {}
	// The page has a single GdkDisplay, so the display argument is implied.
	static newForDisplay(type: GdkCursorType): GdkCursor {
		return new GdkCursor(cssNames[type], type);
	}
	// gdk_cursor_new_from_name takes CSS cursor names.
	static newFromName(name: string): GdkCursor {
		return new GdkCursor(name);
	}
	getCursorType(): GdkCursorType | 'cursor-is-pixmap' {
		return this.type ?? 'cursor-is-pixmap';
	}
}

const cursors = new WeakMap<GtkWidget, GdkCursor>();
// NULL makes the window use its parent's cursor, which is CSS inheritance.
export function gdkWindowSetCursor(widget: GtkWidget, cursor?: GdkCursor | null): void {
	if (cursor) cursors.set(widget, cursor);
	else cursors.delete(widget);
	widget.element.style.cursor = cursor ? cursor.name : '';
}
export function gdkWindowGetCursor(widget: GtkWidget): GdkCursor | undefined {
	return cursors.get(widget);
}
