// libxfce4ui 4.21.9, libxfce4kbd-private/xfce-shortcut-dialog.c.
// GPL-2.0-or-later. The shared desktop grab is required; no fallback
// pretending to intercept global shortcuts.
import {GtkDialog, GtkLabel, captureShortcut, type ViewContext} from '../../vgtk/index.ts';
import type {DesktopKeyboardGrab} from '../../vgtk/widgets/inputGrab.ts';
import {box} from './dialog-view.ts';

export type DialogContext = ViewContext & {
	keyboardGrab?: DesktopKeyboardGrab;
	// Shared host adapter: a child WM frame with transient parent.
	mountTransient?: (widget:GtkDialog)=>()=>void;
};

// gdk_keyval_to_unicode for the keysym names an accelerator can carry
// whose character is printable; the keypad maps to its plain character.
const keyChars:Record<string,string>={space:' ',exclam:'!',quotedbl:'"',numbersign:'#',dollar:'$',percent:'%',ampersand:'&',
	apostrophe:"'",parenleft:'(',parenright:')',asterisk:'*',plus:'+',comma:',',minus:'-',period:'.',slash:'/',colon:':',
	semicolon:';',less:'<',equal:'=',greater:'>',question:'?',at:'@',bracketleft:'[',backslash:'\\',bracketright:']',
	asciicircum:'^',underscore:'_',grave:'`',braceleft:'{',bar:'|',braceright:'}',asciitilde:'~',
	KP_Space:' ',KP_Equal:'=',KP_Multiply:'*',KP_Add:'+',KP_Separator:',',KP_Subtract:'-',KP_Decimal:'.',KP_Divide:'/',
	...Object.fromEntries([...'0123456789'].map(digit=>['KP_'+digit,digit]))};
// gtk_accelerator_parse modifier names, case-insensitive.
const modifierNames:Record<string,string>={primary:'Control',control:'Control',ctrl:'Control',ctl:'Control',shift:'Shift',shft:'Shift',
	alt:'Mod1',mod1:'Mod1',mod2:'Mod2',mod3:'Mod3',mod4:'Mod4',mod5:'Mod5',meta:'Meta',hyper:'Hyper',super:'Super',release:'Release'};
// _gtk_accel_label_class_get_accelerator_label modifier order and text.
const modifierLabels:[string,string][]=[['Shift','Shift'],['Control','Ctrl'],['Mod1','Alt'],['Mod2','Mod2'],['Mod3','Mod3'],
	['Mod4','Mod4'],['Mod5','Mod5'],['Super','Super'],['Hyper','Hyper'],['Meta','Meta']];

// gtk_accelerator_parse followed by gtk_accelerator_get_label (GTK 3.24,
// not Quartz). Interim until the shared acceleratorGetLabel replaces it.
export function acceleratorLabel(accelerator:string):string {
	const mods=new Set<string>();
	let rest=accelerator;
	for(let match=/^<([^>]*)>/.exec(rest);match;match=/^<([^>]*)>/.exec(rest)){
		const name=modifierNames[match[1].toLowerCase()];
		if(name)mods.add(name);
		rest=rest.slice(match[0].length);
	}
	if(!rest)return '';
	// gdk_keyval_to_lower for the single-letter keysyms.
	const key=/^[A-Z]$/.test(rest)?rest.toLowerCase():rest;
	const parts=modifierLabels.filter(([mask])=>mods.has(mask)).map(([,label])=>label);
	const ch=key.length===1?key:keyChars[key];
	if(ch!==undefined){
		parts.push(ch===' '?'Space':ch==='\\'?'Backslash':ch.toUpperCase());
		return parts.join('+');
	}
	// gtk_accelerator_name (keyval, 0) with substitute_underscores.
	parts.push(key.replaceAll('_',' '));
	return parts.join('+');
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
	isShowing():boolean {return this.current!==undefined;}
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
	// xfce_shortcut_dialog_run. validate is the "validate-shortcut" signal:
	// a refused shortcut leaves the dialog open for another key
	// (xfce_shortcut_dialog_key_released). Resolves to the accepted
	// shortcut (GTK_RESPONSE_OK), null for Clear (GTK_RESPONSE_REJECT) or
	// undefined for Cancel and close.
	capture(action:string,validate?:(shortcut:string)=>Promise<boolean>):Promise<string|undefined|null> {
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
			let live=true;
			this.show(dialog,response=>{live=false;resolve(response===-2?null:response===-5?accepted:undefined);});
			const arm = () => captureShortcut(dialog,host,{
					accept:shortcut=>{
						if(!validate){
							// Return/space can activate the row; keep waiting.
							if(shortcut==='Return'||shortcut==='space'){arm();return;}
							accepted=shortcut;dialog.response(-5);
							return;
						}
						void validate(shortcut).then(valid=>{
							if(!live)return;
							if(valid){accepted=shortcut;dialog.response(-5);}
							else arm();
						},error=>{console.error(error);if(live)arm();});
					},
					cancel:()=>dialog.response(-6),
				});
			try { arm(); } catch {dialog.response(-6);}
		});
	}
}
