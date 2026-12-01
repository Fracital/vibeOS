// View half of the panel's XfceIconChooserDialog (icon-chooser.ts is the
// worker half): the plugins' icon chooser functions and the 48 px images of
// their "icon-button". panel.view.ts installs the transport to the worker.
import { GtkImage, xfceIconChooserDialogNew, type GtkDialog, type XfceIconChooserDialog, type IconChooserItem } from '../../vgtk/index.ts';
import type { GuestFileEntry } from '../../vgtk/platform/choosers.ts';
import type { IconChooserRequest } from './icon-chooser.ts';
import { xfcePanelSetImageFromSource } from './vgtk-panel/xfce-panel-convenience.view.ts';

// DIALOG_ICON_SIZE of applicationsmenu.c and directorymenu.c
export const DIALOG_ICON_SIZE = 48;
// XfceCellRendererIcon "size" default
const CHOOSER_ICON_SIZE = 48;

let transport: ((request: IconChooserRequest) => void) | undefined;
let nextId = 1;
const dialogs = new Map<number, XfceIconChooserDialog>();
const resolves = new Map<number, (url: string) => void>();
const scale = () => globalThis.devicePixelRatio || 1;

export function setIconChooserTransport(send: ((request: IconChooserRequest) => void) | undefined): void { transport = send; }

// the worker's answers to the IconChooserRequest messages
export function receiveIconChooserMessage(payload: unknown): void {
	const message = payload as { kind?: string; dialog?: number; request?: number } & Record<string, unknown>;
	if (message.kind === 'resolve' && typeof message.request === 'number') {
		const done = resolves.get(message.request);
		resolves.delete(message.request);
		done?.(String(message.url ?? ''));
		return;
	}
	const dialog = typeof message.dialog === 'number' ? dialogs.get(message.dialog) : undefined;
	if (!dialog) return;
	if (message.kind === 'model') dialog.setModel(message.items as IconChooserItem[]);
	else if (message.kind === 'icons') dialog.setIconUrls(message.urls as Record<string, string>);
	else if (message.kind === 'folder') dialog.fileChooser.setDirectory(String(message.path), message.entries as GuestFileEntry[], Number(message.generation));
}

// the shared body of applications_menu_plugin_configure_plugin_icon_chooser
// and directory_menu_plugin_configure_plugin_icon_chooser: gtk_dialog_run of
// the chooser, the icon on GTK_RESPONSE_ACCEPT, then gtk_widget_destroy
export function panelIconChooserRun(icon: string, present: (dialog: GtkDialog) => void, accept: (icon: string) => void, parentModal?: boolean, title = 'Select An Icon'): XfceIconChooserDialog {
	const chooser = xfceIconChooserDialogNew(title, parentModal, [['Cancel', -6], ['OK', -3]]);
	chooser.setDefaultResponse(-3);
	const id = nextId++;
	dialogs.set(id, chooser);
	chooser.connect('model-requested', () => transport?.({ kind: 'model', dialog: id }));
	chooser.connect('icons-requested', (_sender, names: string[]) => transport?.({ kind: 'icons', dialog: id, names, size: CHOOSER_ICON_SIZE, scale: scale() }));
	chooser.fileChooser.connect('folder-requested', (_sender, path: string, generation: number) => transport?.({ kind: 'folder', dialog: id, path, generation }));
	chooser.connect('destroy', () => dialogs.delete(id));
	chooser.setIcon(icon);
	let answered = false;
	chooser.connect('response', (_sender, response: number) => {
		if (answered) return;
		answered = true;
		const chosen = response === -3 ? chooser.getIcon() : undefined;
		chooser.destroy();
		if (chosen !== undefined) accept(chosen);
	});
	present(chooser);
	return chooser;
}

// xfce_panel_set_image_from_source on a new GtkImage: the worker resolves
// the file or icon name at size and the monitor scale
export function panelImageFromSource(source: string, size = DIALOG_ICON_SIZE): GtkImage {
	const image = new GtkImage({ visible: true, 'pixel-size': size });
	if (!source || !transport) return image;
	const request = nextId++, factor = scale();
	resolves.set(request, url => { if (url) xfcePanelSetImageFromSource(image, { url, path: source }, size, factor); });
	transport({ kind: 'resolve', request, source, size, scale: factor });
	return image;
}
