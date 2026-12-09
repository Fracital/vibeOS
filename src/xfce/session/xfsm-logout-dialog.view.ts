// xfce4-session f6e8535b, xfsm-logout-dialog.c:137-513.
// Copyright (c) 2003-2004 Benedikt Meurer, 2011 Nick Schermer.
// The host owns override-redirect positioning and modal input outside the
// dialog. GtkDialog handles its content, default response and focus cycle.
import { GtkBox, GtkButton, GtkDialog, GtkLabel, GtkImage, GtkSeparator } from '../../vgtk/index';
import type { ViewContext, ViewProgram } from '../../vgtk/shell';
import type { LogoutAction, LogoutModel } from './xfsm-logout-dialog.worker';
import { XfsmChooserView, type ChooserViewModel } from './xfsm-chooser.view';
import { createSessionSettingsView } from './xfce4-session-settings.view';

const CANCEL = -6;
const OK = -5;
const DELETE = -4;

export function createView(context: ViewContext): ViewProgram {
	const chooser = new XfsmChooserView(context);
	let settingsView: ViewProgram | undefined;
	let dialog: GtkDialog | undefined;
	let main: GtkBox | undefined;
	let cancel: GtkButton | undefined;
	let buttons: GtkButton[] = [];
	let errorBox: GtkBox | undefined;
	// GTK's invisible mode contributes neither paint nor requisition.
	// Keep both widget objects, but only parent the active content box.
	const setMode=(error:boolean)=>{
		const active=error?errorBox:buttonBox;
		const inactive=error?buttonBox:errorBox;
		if(inactive&&main&&inactive.parent===main)main.remove(inactive);
		inactive?.hide();
		if(active&&main&&!active.parent)main.packStart(active,true,true,0);
		active?.show();
		cancel?.setVisible(!error);
	};
	const destroyLogoutModes=()=>{
		if(errorBox&&!errorBox.parent)errorBox.destroy();
		if(buttonBox&&!buttonBox.parent)buttonBox.destroy();
		errorBox=undefined;buttonBox=undefined;main=undefined;
	};
	let buttonBox: GtkBox | undefined;
	let busy = false;
	let typeClicked: LogoutAction = 'logout';
	const style = context.root.ownerDocument.createElement('style');
	// GTK font-size:initial resolves to the default GtkSettings font size
	// (gtk_css_font_size_get_default_px), not the browser medium keyword.
	// The live vgtk-theme root supplies that guest font size.
	// Preserve upstream GtkContainer border widths and Pango attributes.
	style.textContent = '.xfsm-logout-dialog{font-size:inherit}.xfsm-logout-content{padding:12px}.xfsm-logout-label{font-size:1.2em;font-weight:bold;text-align:center}.xfsm-logout-button-content{padding:6px}.xfsm-logout-error-label{font-weight:bold}.xfsm-logout-dialog .dialog-action-area{padding:4px 12px 12px 12px !important;gap:8px}';
	context.root.append(style);
	const render = (model: LogoutModel) => {
		chooser.dispose();
		destroyLogoutModes();
		dialog?.destroy();
		buttons = [];
		errorBox = undefined;
		busy = false;
		typeClicked = 'logout';
		dialog = new GtkDialog({ visible: true, title: '', decorated: false, modal: true, resizable: false });
		dialog.setDefaultResponse(CANCEL);
		if(model.accessibility)dialog.element.setAttribute('role','alertdialog');
		dialog.addCssClass('keycap');
		dialog.addCssClass('xfsm-logout-dialog');
		dialog.connect('response', (_dialog, id) => {
			if (busy) return;
			if (id === OK) context.send('choose', typeClicked);
			else if (id === CANCEL || id === DELETE) context.send('cancel');
		});
		main = new GtkBox({ visible: true, orientation: 'vertical', spacing: 6 });
		main.addCssClass('xfsm-logout-content');
		dialog.getContentArea().packStart(main, true, true, 0);
		const label = new GtkLabel({ visible: true, label: model.title, xalign: 0.5 });
		label.addCssClass('xfsm-logout-label');
		main.packStart(label, false, true, 0);
		main.packStart(new GtkSeparator({ visible: true, orientation: 'horizontal' }), false, true, 0);
		const vbox = buttonBox = new GtkBox({ visible: true, orientation: 'vertical', spacing: 6 });
		main.packStart(vbox, true, true, 0);
		cancel = dialog.addButton('Cancel', CANCEL);
		const buttonVBox = new GtkBox({ visible: true, orientation: 'vertical', spacing: 6 });
		buttonVBox.addCssClass('xfsm-logout-buttons');
		vbox.packStart(buttonVBox, false, true, 0);
		let focus: GtkButton | undefined;
		let logout: GtkButton | undefined;
		const mnemonics = new Map<string, GtkButton>();
		for (const row of model.rows) {
			const hbox = new GtkBox({ visible: true, orientation: 'horizontal', spacing: 6, homogeneous: true });
			buttonVBox.packStart(hbox, false, true, 0);
			for (const spec of row) {
				const button = new GtkButton({ visible: true });
				const content = new GtkBox({ visible: true, orientation: 'vertical', spacing: 6 });
				content.addCssClass('xfsm-logout-button-content');
				const image = new GtkImage({ visible: true, src: spec.src ?? '', 'pixel-size': 48 });
				content.packStart(image, false, false, 0);
				content.packStart(new GtkLabel({ visible: true, label: spec.label.replace('_', '') }), false, false, 0);
				button.add(content);
				button.setSensitive(spec.enabled);
				button.connect('clicked', () => {
					if (!busy && spec.enabled) {
						typeClicked = spec.action;
						dialog?.response(OK);
					}
				});
				hbox.packStart(button, true, true, 0);
				buttons.push(button);
				const mnemonic = spec.label.match(/_(.)/)?.[1].toLowerCase();
				if (mnemonic && spec.enabled) mnemonics.set(mnemonic, button);
				if (spec.enabled && spec.action === model.focus) focus = button;
				if (spec.enabled && spec.action === 'logout') logout = button;
			}
		}
		// xfsm_logout_dialog_init constructs both modes, then set_mode
		// selects the buttons and hides the unused error content.
		errorBox=new GtkBox({visible:false,orientation:'vertical',spacing:6});
		const errorRow=new GtkBox({visible:true,orientation:'horizontal',spacing:12});
		errorRow.packStart(new GtkImage({visible:true,src:model.errorIcon??'','pixel-size':48}),false,false,0);
		const errorText=new GtkBox({visible:true,orientation:'vertical',spacing:6});
		const errorTitle=new GtkLabel({visible:true,label:'An error occurred',xalign:0});
		errorTitle.addCssClass('xfsm-logout-error-label');
		errorText.packStart(errorTitle,false,false,0);
		errorRow.packStart(errorText,true,true,0);
		errorBox.packStart(errorRow,false,true,0);
		setMode(false);
		mnemonics.set('c', cancel);
		dialog.connect('key-press-event', (_dialog, event) => {
			const key = event as KeyboardEvent;
			const button = key.altKey && !busy ? mnemonics.get(key.key.toLowerCase()) : undefined;
			if (!button) return false;
			if (!button.getProperty<boolean>('sensitive') || button.element.hidden) return false;
			button.clicked();
			return true;
		});
		context.root.append(dialog.element);
		dialog.present();
		(focus ?? logout ?? cancel).grabFocus();
	};
	context.send('ready');
	return {
		receive(message) {
			if (message.type.startsWith('session-settings-')) {
				if (!settingsView) {
					chooser.dispose();
					destroyLogoutModes();
					dialog?.destroy();
					dialog = undefined;
					settingsView = createSessionSettingsView(context);
				}
				settingsView.receive(message);
				return;
			}
			if (message.type === 'cli-error-model') {
				chooser.dispose();
				destroyLogoutModes();
				dialog?.destroy();
				const model=message.payload as {message:string;detail:string;icon?:string;closeIcon?:string};
				dialog=new GtkDialog({visible:true,title:'',modal:true,resizable:false});
				const row=new GtkBox({visible:true,orientation:'horizontal',spacing:12});
				row.element.style.padding='6px';
				row.packStart(new GtkImage({visible:true,src:model.icon??'','pixel-size':48}),false,false,0);
				const text=new GtkBox({visible:true,orientation:'vertical',spacing:6});
				const primary=new GtkLabel({visible:true,label:model.message,wrap:true,xalign:0});
				primary.element.style.fontWeight='bold';
				primary.element.style.fontSize='1.2em';
				text.packStart(primary,false,true,0);
				text.packStart(new GtkLabel({visible:true,label:model.detail,wrap:true,xalign:0}),false,true,0);
				row.packStart(text,true,true,0);
				dialog.getContentArea().packStart(row,true,true,0);
				const close=dialog.addButton('Close',-7);
				if(model.closeIcon){
					const content=new GtkBox({visible:true,orientation:'horizontal',spacing:6});
					content.packStart(new GtkImage({visible:true,src:model.closeIcon,'pixel-size':16}),false,false,0);
					content.packStart(new GtkLabel({visible:true,label:'Close'}),false,false,0);
					close.add(content);
				}
				dialog.setDefaultResponse(-7);
				dialog.connect('response',()=>context.send('cli-error-close'));
				context.root.append(dialog.element);
				dialog.present();
				close.grabFocus();
			} else if (message.type === 'chooser-model') {
				destroyLogoutModes();
				dialog?.destroy();
				dialog = undefined;
				chooser.render(message.payload as unknown as ChooserViewModel);
			} else if (message.type === 'dns-model') {
				chooser.dispose();
				destroyLogoutModes();
				dialog?.destroy();
				dialog = new GtkDialog({visible:true, title:'', modal:true, resizable:false});
				const content = new GtkBox({visible:true, orientation:'horizontal', spacing:12});
				content.element.style.padding = '6px';
				content.packStart(new GtkLabel({visible:true,label:String(message.payload),wrap:true,xalign:0}),true,true,0);
				dialog.getContentArea().packStart(content,true,true,0);
				dialog.addButton('Continue anyway',0);
				const retry = dialog.addButton('Try again',1);
				dialog.setDefaultResponse(1);
				dialog.connect('response',(_dialog,id)=>context.send(id===1?'dns-retry':'dns-continue'));
				context.root.append(dialog.element);
				dialog.present();
				retry.grabFocus();
			} else if (message.type === 'model') render(message.payload as LogoutModel);
			else if (message.type === 'busy') {
				busy = true;
				buttons.forEach(button => button.setSensitive(false));
				cancel?.setSensitive(false);
			} else if (message.type === 'logout-error-mode' && main) {
				// The C error mode is constructed but not entered by the
				// frozen dialog's successful response path.
				busy = false;
				setMode(true);
			} else if (message.type === 'close') {
				// The persistent session runtime owns closeView(). Do not stop
				// the daemon via the on-demand view's requestClose lifecycle.
				dialog?.hide();
			}
		},
		dispose() {
			settingsView?.dispose?.();
			settingsView = undefined;
			chooser.dispose();
			destroyLogoutModes();
			dialog?.destroy();
			style.remove();
		},
	};
}
