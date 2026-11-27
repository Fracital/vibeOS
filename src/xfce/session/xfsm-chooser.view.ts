// xfce4-session f6e8535b, xfsm-chooser.c and xfsm_splash_screen_choose.
// Gtk content; window placement and keyboard/modal input belong to the host.
import { GtkBox, GtkButton, GtkDialog, GtkEntry, GtkImage, GtkLabel, GtkListStore, GtkScrolledWindow, GtkTreeView, GtkTreeViewColumn } from '../../vgtk/index';
import type { ViewContext } from '../../vgtk/shell';
import type { ChooserRow } from './xfsm-chooser';

export interface ChooserViewModel {
	mode: 'choose' | 'new' | 'done';
	rows: ChooserRow[];
	selected?: string;
	addIcon?: string;
	removeIcon?: string;
	logoutIcon?: string;
}
const CANCEL = -6;
const OK = -5;
const DELETE = -4;
const LOAD = 1;
const NEW = 2;

function ctime(atime: number): string {
	// libc ctime layout, in the browser guest's local time.
	const date = new Date(atime * 1000);
	const weekdays = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
	const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
	const pad = (n: number) => String(n).padStart(2,'0');
	return weekdays[date.getDay()] + ' ' + months[date.getMonth()] + ' ' + String(date.getDate()).padStart(2,' ') +
		' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds()) + ' ' + date.getFullYear();
}

export class XfsmChooserView {
	private dialog?: GtkDialog;
	private readonly context: ViewContext;
	constructor(context: ViewContext) { this.context = context; }

	render(model: ChooserViewModel): void {
		this.dispose();
		if (model.mode === 'done') return;
		const dialog = this.dialog = new GtkDialog({visible:true, title:'', decorated:false, modal:true,resizable:false});
		dialog.addCssClass('keycap');
		dialog.addCssClass('xfsm-session-chooser');
		dialog.element.style.padding = model.mode === 'new' ? '12px' : '6px';
		dialog.connect('present',()=>{dialog.element.style.cursor='default';});
		this.context.root.append(dialog.element);
		if (model.mode === 'new') {
			const area = dialog.getContentArea();
			const label = new GtkLabel({visible:true,'use-markup':true,label:'<big><b>Name for the new session</b></big>'});
			area.packStart(label,true,true,6);
			const entry = new GtkEntry({visible:true});
			area.packStart(entry,true,true,6);
			dialog.addButton('Cancel',CANCEL);
			dialog.addButton('OK',OK).addCssClass('suggested-action');
			dialog.setDefaultResponse(OK);
			dialog.connect('response',(_dialog,id)=>{
				if (id===OK) { if(entry.getText()) this.context.send('chooser-name',entry.getText()); }
				else if (id===CANCEL||id===DELETE) this.context.send('chooser-cancel');
			});
			dialog.present();
			entry.grabFocus();
			return;
		}
		dialog.addCssClass('xfsm-chooser-dialog');
		// GTK initial font resolves to the configured guest default, not CSS 16px.
		dialog.element.style.fontSize='inherit';
		const box = new GtkBox({visible:true,orientation:'vertical'});
		box.element.style.padding='9px';
		dialog.getContentArea().packStart(box,true,true);
		box.packStart(new GtkLabel({visible:true,'use-markup':true,label:'<big><b>Session Manager</b></big>','margin-bottom':12}),true,false);
		const scroll = new GtkScrolledWindow({visible:true,'hscrollbar-policy':'never','vscrollbar-policy':'automatic'});
		scroll.element.style.minHeight='200px';
		scroll.addCssClass('frame');
		box.packStart(scroll,true,true);
		const list = new GtkListStore(['string','string','string','string']);
		for(const row of model.rows) list.append([row.preview,row.name,ctime(row.atime),'']);
		const tree = new GtkTreeView({visible:true,model:list,'selection-mode':'single','headers-visible':true,'height-request':150,
			'tooltip-text':'Choose the session you want to restore. You can simply double-click the session name to restore it.'});
		tree.appendColumn(new GtkTreeViewColumn({title:'',iconColumn:0,textColumn:3,width:64}));
		tree.appendColumn(new GtkTreeViewColumn({title:'Session',textColumn:1,expand:true}));
		tree.appendColumn(new GtkTreeViewColumn({title:'Last accessed',textColumn:2,xalign:1}));
		tree.addCssClass('xfsm-session-list');
		scroll.add(tree);
		const selected = () => {
			const path = tree.getSelectedPaths()[0];
			const iter = path && list.getIter(path);
			return iter ? list.get<string>(iter,1) : undefined;
		};
		tree.connect('row-activated',()=>dialog.response(LOAD));
		const toolbar = new GtkBox({visible:true,orientation:'horizontal','margin-bottom':12});
		toolbar.addCssClass('inline-toolbar');
		box.packStart(toolbar,true,false);
		const iconButton = (src: string|undefined, label:string, action:()=>void) => {
			const button = new GtkButton({visible:true,'tooltip-text':label});
			button.add(new GtkImage({visible:true,src:src??'','pixel-size':16}));
			button.element.setAttribute('aria-label',label);
			button.connect('clicked',action);
			toolbar.packStart(button,false,false);
		};
		iconButton(model.addIcon,'Create a new session.',()=>this.context.send('chooser-new'));
		iconButton(model.removeIcon,'Delete a saved session.',()=>{const name=selected();if(name!==undefined)this.context.send('chooser-delete',name);});
		// xfsm_chooser_init uses a separate horizontal GtkButtonBox with
		// GTK_BUTTONBOX_EDGE, packed inside the content vbox.
		const actions=new GtkBox({visible:true,orientation:'horizontal'});
		actions.addCssClass('xfsm-chooser-actions');
		box.packStart(actions,true,false);
		actions.element.style.alignSelf='stretch';
		const logout=new GtkButton({visible:true,label:'Log Out'});
		logout.connect('clicked',()=>dialog.response(CANCEL));
		actions.packStart(logout,false,false);
		if(model.logoutIcon){
			const content=new GtkBox({visible:true,spacing:6});
			content.add(new GtkImage({visible:true,src:model.logoutIcon,'pixel-size':16}));
			content.add(new GtkLabel({visible:true,label:'Log Out'}));
			logout.add(content);
		}
		logout.setProperty('tooltip-text','Cancel the login attempt and return to the login screen.');
		const start=new GtkButton({visible:true,label:'Start'});
		start.connect('clicked',()=>dialog.response(LOAD));
		actions.packEnd(start,false,false);
		start.addCssClass('suggested-action');
		start.setProperty('tooltip-text','Start an existing session.');
		dialog.setDefaultResponse(LOAD);
		dialog.connect('key-press-event',(_widget,event)=>{
			const key=event as KeyboardEvent;
			if(key.key==='Enter'&&key.target===dialog.element){
				dialog.response(LOAD);return true;
			}
			return false;
		});
		dialog.connect('response',(_dialog,id)=>{
			if(id===LOAD){const name=selected();if(name!==undefined)this.context.send('chooser-load',name);}
			else if(id===CANCEL||id===DELETE)this.context.send('chooser-cancel');
			else if(id===NEW)this.context.send('chooser-new');
		});
		if(model.selected!==undefined){
			const index=model.rows.findIndex(row=>row.name===model.selected);
			if(index>=0)tree.selectPath([index]);
		}
		dialog.present();
		start.grabFocus();
	}
	dispose(): void { this.dialog?.destroy(); this.dialog=undefined; }
}
