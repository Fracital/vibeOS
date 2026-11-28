// xfce4-panel e801d6e2, panel/panel-dialogs.c and the dialogs of
// panel/panel-application.c and panel/main.c, view side. libxfce4ui's
// xfce_dialog_confirm, xfce_dialog_show_error and xfce_message_dialog_new
// become GtkMessageDialog; GtkAboutDialog is built from a GtkDialog since vgtk
// has no about dialog. The worker sends 'core-dialog' and waits for the
// 'core-dialog-response' with the same request id.
import type { ProgramMessage } from '../../vgtk/index.ts';
import { GtkBox, GtkButton, GtkComboBoxText, GtkDialog, GtkLabel, GtkMessageDialog, GtkTextView } from '../../vgtk/index.ts';
import type { AboutDialogModel, ChoosePanelRow } from './panel-dialogs.ts';

// gtk/gtkdialog.h
const GTK_RESPONSE_OK = -5;
const GTK_RESPONSE_CANCEL = -6;
const GTK_RESPONSE_CLOSE = -7;

// a stock label without its mnemonic marker
const label = (text: string) => text.replace(/_(.)/, '$1');

export type CoreDialogRequest =
	| { request: number; kind: 'error'; primary: string; message: string }
	| { request: number; kind: 'warning'; primary: string; message: string }
	| { request: number; kind: 'confirm'; iconName: string; stockLabel: string; text: string | null; primary: string }
	| { request: number; kind: 'remove-plugin'; title: string; primary: string; secondary: string }
	| { request: number; kind: 'choose-panel'; rows: ChoosePanelRow[] }
	| { request: number; kind: 'about'; model: AboutDialogModel };

interface CoreDialogContext {
	send(type: string, payload?: unknown): void;
	present(dialog: GtkDialog): void;
}

function messageDialog(type: string, primary: string, secondary: string | null, title: string): GtkMessageDialog {
	return new GtkMessageDialog({ title, 'message-type': type, buttons: 'none', text: primary, 'secondary-text': secondary ?? '', visible: true });
}

// panel_about_dialog: the GtkAboutDialog fields panel_dialogs_show_about sets
function aboutDialog(model: AboutDialogModel, link: (uri: string) => void): GtkDialog {
	const dialog = new GtkDialog({ title: 'About ' + model.programName, visible: true, resizable: false });
	const box = new GtkBox({ orientation: 'vertical', spacing: 8, visible: true, 'border-width': 12 });
	const name = new GtkLabel({ visible: true });
	name.setMarkup('<span size="xx-large" weight="bold">' + model.programName + ' ' + model.version + '</span>');
	box.packStart(name, false, false);
	box.packStart(new GtkLabel({ label: model.comments, visible: true, wrap: true, justify: 'center' }), false, false);
	const website = new GtkButton({ label: 'Website', visible: true, relief: 'none' });
	website.connect('clicked', () => link(model.website));
	box.packStart(website, false, false);
	box.packStart(new GtkLabel({ label: model.copyright, visible: true }), false, false);
	const details = new GtkTextView({ visible: false, editable: false });
	box.packStart(details, true, true);
	// the credits page: GtkAboutDialog links each author's address as an
	// escaped mailto: uri, which the activate-link hook sees
	const credits = new GtkBox({ orientation: 'vertical', visible: false });
	credits.packStart(new GtkLabel({ label: 'Created by', visible: true }), false, false);
	for (const author of model.authors) {
		const match = /^(.*) <(.*)>$/.exec(author);
		const button = new GtkButton({ label: match ? match[1] : author, visible: true, relief: 'none' });
		if (match) button.connect('clicked', () => link('mailto:' + encodeURIComponent(match[2])));
		credits.packStart(button, false, false);
	}
	box.packStart(credits, false, false);
	dialog.getContentArea().packStart(box, true, true);
	dialog.addButton('Credits', 1).connect('clicked', () => { details.setProperty('visible', false); credits.setProperty('visible', true); });
	dialog.addButton('License', 2).connect('clicked', () => { credits.setProperty('visible', false); details.getBuffer().setText(model.license); details.setProperty('visible', true); });
	dialog.addButton('Close', GTK_RESPONSE_CLOSE);
	dialog.connect('response', (_, response) => { if (response === GTK_RESPONSE_CLOSE || response === -4) dialog.destroy(); });
	return dialog;
}

// one handler for the 'core-dialog' and 'core-dialog-close' messages; it
// returns false for other messages
export function createCoreDialogs(context: CoreDialogContext): { receive(message: ProgramMessage): boolean; dispose(): void } {
	const open = new Map<number, GtkDialog>();
	return {
		receive(message) {
			if (message.type === 'core-dialog-close') {
				const { request } = message.payload as unknown as { request: number };
				open.get(request)?.setProperty('visible', false);
				return true;
			}
			if (message.type !== 'core-dialog') return false;
			const request = message.payload as unknown as CoreDialogRequest;
			const dialog = showCoreDialog(request, context);
			open.set(request.request, dialog);
			dialog.connect('destroy', () => open.delete(request.request));
			return true;
		},
		dispose() {
			for (const dialog of [...open.values()]) dialog.destroy();
			open.clear();
		},
	};
}

function showCoreDialog(request: CoreDialogRequest, context: CoreDialogContext): GtkDialog {
	let answered = false;
	const reply = (result: unknown) => {
		if (answered) return;
		answered = true;
		context.send('core-dialog-response', { request: request.request, result });
	};
	// a dialog destroyed without a response answers like Cancel, so the
	// worker's gtk_dialog_run never waits on a closed panel
	const cancelOnDestroy = (dialog: GtkDialog, result: unknown) => {
		dialog.connect('destroy', () => reply(result));
		context.present(dialog);
		return dialog;
	};
	switch (request.kind) {
		case 'error':
		case 'warning': {
			const dialog = messageDialog(request.kind, request.primary, request.message, request.kind === 'error' ? 'Error' : 'Warning');
			dialog.addButton('Close', GTK_RESPONSE_CLOSE);
			dialog.connect('response', () => { reply(true); dialog.destroy(); });
			return cancelOnDestroy(dialog, true);
		}
		case 'confirm': {
			const dialog = messageDialog('question', request.primary, request.text, '');
			dialog.addButton('Cancel', GTK_RESPONSE_CANCEL);
			dialog.addButton(label(request.stockLabel), GTK_RESPONSE_OK);
			dialog.setDefaultResponse(GTK_RESPONSE_OK);
			dialog.connect('response', (_, response) => { reply(response === GTK_RESPONSE_OK); dialog.destroy(); });
			return cancelOnDestroy(dialog, false);
		}
		case 'remove-plugin': {
			const dialog = messageDialog('question', request.primary, null, request.title);
			// panel_utils_gtk_dialog_find_label_by_text + gtk_label_set_use_markup
			dialog.setSecondaryMarkup(request.secondary);
			dialog.addButton('Remove', GTK_RESPONSE_OK);
			dialog.addButton('Quit', GTK_RESPONSE_CANCEL);
			dialog.setDefaultResponse(GTK_RESPONSE_CANCEL);
			dialog.setProperty('position', 'center');
			dialog.connect('response', (_, response) => { reply(response === GTK_RESPONSE_OK); dialog.destroy(); });
			return cancelOnDestroy(dialog, false);
		}
		case 'choose-panel': {
			const dialog = new GtkDialog({ title: 'Add New Item', visible: true, 'icon-name': 'list-add', position: 'center' });
			dialog.addButton('Cancel', GTK_RESPONSE_CANCEL);
			dialog.addButton('Add', GTK_RESPONSE_OK);
			dialog.setDefaultResponse(GTK_RESPONSE_OK);
			const vbox = new GtkBox({ orientation: 'vertical', spacing: 6, visible: true, 'border-width': 6 });
			dialog.getContentArea().packStart(vbox, false, false);
			vbox.packStart(new GtkLabel({ label: 'Please choose a panel for the new plugin:', visible: true }), false, false);
			const combo = new GtkComboBoxText({ visible: true });
			vbox.packStart(combo, false, false);
			for (const row of request.rows) combo.append(String(row.id), row.text);
			combo.connect('changed', () => context.send('core-dialog-changed', { request: request.request, active: Number(combo.getProperty('active')) }));
			combo.setProperty('active', 0);
			dialog.connect('response', (_, response) => {
				reply({ ok: response === GTK_RESPONSE_OK, active: Number(combo.getProperty('active')) });
				dialog.destroy();
			});
			return cancelOnDestroy(dialog, { ok: false, active: -1 });
		}
		case 'about': {
			const dialog = aboutDialog(request.model, uri => context.send('core-dialog-link', { request: request.request, uri }));
			return cancelOnDestroy(dialog, true);
		}
	}
}
