// libxfce4ui 4.21.9, libxfce4kbd-private/xfce-shortcut-dialog.c.
// GPL-2.0-or-later. The shared desktop grab is required; no fallback
// pretending to intercept global shortcuts.
import {GtkDialog, GtkLabel, captureShortcut, type ViewContext} from '../../vgtk/index.ts';
import type {DesktopKeyboardGrab} from '../../vgtk/widgets/inputGrab.ts';
import {box} from './dialog-view.ts';

export type DialogContext = ViewContext & {
	keyboardGrab?: DesktopKeyboardGrab;
	// Pending shared host adapter: a child WM frame with transient parent.
	mountTransient?: (widget:GtkDialog)=>()=>void;
};

export function acceleratorLabel(accelerator:string):string {
	const names:Record<string,string>={Primary:'Ctrl',Control:'Ctrl',Alt:'Alt',Shift:'Shift',Super:'Super',Meta:'Meta',Hyper:'Hyper',
		space:'Space',Return:'Return',BackSpace:'BackSpace',Page_Up:'Page Up',Page_Down:'Page Down',Print:'Print',
		plus:'+',minus:'-',equal:'=',comma:',',period:'.',slash:'/',backslash:'\\',semicolon:';',apostrophe:"'",grave:'`'};
	const mods=[...accelerator.matchAll(/<([^>]+)>/g)].map(match=>match[1]);
	const order=['Shift','Control','Primary','Alt','Mod2','Mod3','Mod4','Mod5','Super','Hyper','Meta'];
	mods.sort((a,b)=>order.indexOf(a)-order.indexOf(b));
	const key=accelerator.replace(/<[^>]+>/g,'');
	return [...mods.map(mod=>names[mod]??mod),names[key]??(key.length===1?key.toUpperCase():key)].filter(Boolean).join('+');
}

export class DialogPresenter {
	private current?: {dialog:GtkDialog; finish:(response:number)=>void};
	private readonly context:DialogContext;
	constructor(context:DialogContext) {this.context=context;}
	show(dialog:GtkDialog, onResponse:(response:number)=>void):void {
		this.cancel();
		const parent=this.context.root;
		const previous=parent.ownerDocument.activeElement as HTMLElement|null;
		let release:()=>void;
		if(this.context.mountTransient) release=this.context.mountTransient(dialog);
		else {
			// A vgtk child dialog inside the existing native window until the
			// shared WM transient adapter lands. Not a parity claim.
			const children=[...parent.children] as HTMLElement[];
			const inert=children.map(child=>child.inert);
			for(const child of children)child.inert=true;
			parent.append(dialog.element);
			release=()=>{
				children.forEach((child,index)=>{child.inert=inert[index];});
				if(previous?.isConnected)previous.focus({preventScroll:true});
			};
		}
		let live=true;
		const finish=(response:number)=>{
			if(!live)return;
			live=false;this.current=undefined;
			dialog.destroy();release();onResponse(response);
		};
		this.current={dialog,finish};
		dialog.connect('response',(_sender,response)=>finish(Number(response)));
		dialog.present();
	}
	cancel():void {this.current?.finish(-6);}
	confirm(title:string,message:string,accept:string):Promise<boolean> {
		return new Promise(resolve=>{
			const dialog=new GtkDialog({title,modal:true});
			const text=new GtkLabel({label:message,wrap:true});
			dialog.getContentArea().packStart(text,true,true);
			dialog.addButton('Cancel',-6);dialog.addButton(accept,-3);
			dialog.setDefaultResponse(-6);
			this.show(dialog,response=>resolve(response===-3));
		});
	}
	capture(action:string):Promise<string|undefined|null> {
		const host=this.context.keyboardGrab;
		if(!host) {
			// Fail visibly rather than capture through the page WM's bindings.
			void this.confirm('Window Manager Action Shortcut','Could not grab the keyboard.','OK');
			return Promise.resolve(undefined);
		}
		return new Promise(resolve=>{
			const dialog=new GtkDialog({title:'Window Manager Action Shortcut',modal:true});
			const content=box(true,18,6);
			content.packStart(new GtkLabel({label:"Press keyboard keys to trigger the action '"+action+"'.",wrap:true}));
			const prompt=new GtkLabel({label:"<span size='x-large'><b>Please press a key</b></span>",'use-markup':true});
			content.packStart(prompt,true,true);
			dialog.getContentArea().packStart(content,true,true);
			dialog.addButton('Clear',-2);dialog.addButton('Cancel',-6);
			let accepted:string|undefined;
			this.show(dialog,response=>resolve(response===-2?null:response===-5?accepted:undefined));
			try {
				captureShortcut(dialog,host,{
					accept:shortcut=>{
						// Return/space can activate the row; keep waiting.
						if(shortcut==='Return'||shortcut==='space'){
							dialog.response(-6);
							return;
						}
						accepted=shortcut;dialog.response(-5);
					},
					cancel:()=>dialog.response(-6),
				});
			} catch {dialog.response(-6);}
		});
	}
}
