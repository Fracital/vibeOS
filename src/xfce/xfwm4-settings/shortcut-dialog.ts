// The view-context extensions the xfwm4 dialogs need from the host: the
// shared desktop keyboard grab (xfce_shortcut_dialog_run's gdk_seat_grab) and
// the transient-child mount (XfceTitledDialog's transient parent). The
// capture dialog itself is src/xfce/libxfce4ui/xfce-shortcut-dialog.view.ts
// (XfceShortcutDialog), the conflict and help dialogs
// xfce-dialogs.view.ts/xfce-shortcuts.ts.
import type { GtkDialog, ViewContext } from '../../vgtk/index.ts';
import type { DesktopKeyboardGrab } from '../../vgtk/widgets/inputGrab.ts';

export type DialogContext = ViewContext & {
	keyboardGrab?: DesktopKeyboardGrab;
	// Shared host adapter: a child WM frame with transient parent.
	mountTransient?: (widget: GtkDialog) => () => void;
};
