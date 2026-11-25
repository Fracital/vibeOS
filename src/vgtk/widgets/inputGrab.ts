// GDK key names for the keyboard shortcut editor. Browser/OS reserved
// shortcuts cannot be grabbed; the desktop host must suppress its own
// bindings for the duration of a capture.
import type { Unsubscribe } from '../platform/types';
import type { GtkWidget } from './widget';

const keyNames: Record<string,string> = {
	' ': 'space', Escape:'Escape', Enter:'Return', Backspace:'BackSpace',
	Delete:'Delete', Insert:'Insert', PageUp:'Page_Up', PageDown:'Page_Down',
	ArrowUp:'Up', ArrowDown:'Down', ArrowLeft:'Left', ArrowRight:'Right',
	Home:'Home', End:'End', Tab:'Tab', PrintScreen:'Print', Pause:'Pause',
	'+':'plus','-':'minus','=':'equal',',':'comma','.':'period','/':'slash',
	'\\':'backslash',';':'semicolon',"'":'apostrophe','[':'bracketleft',']':'bracketright',
	'`':'grave','_':'underscore','!':'exclam','@':'at','#':'numbersign',
};
export interface AcceleratorKey { key:string; code?:string; ctrlKey:boolean; altKey:boolean; shiftKey:boolean; metaKey:boolean; isComposing?:boolean }
export function acceleratorName(event: AcceleratorKey): string | undefined {
	if(event.isComposing||['Control','Alt','AltGraph','Shift','Meta','Super','Dead','Unidentified','Process'].includes(event.key))return undefined;
	const key=keyNames[event.key]??(/^[A-Z]$/.test(event.key)?event.key.toLowerCase():event.key);
	if(!key||(!/^[a-zA-Z0-9_]+$/.test(key)&&key.length!==1))return undefined;
	return (event.shiftKey?'<Shift>':'')+(event.ctrlKey?'<Control>':'')+(event.altKey?'<Alt>':'')+(event.metaKey?'<Super>':'')+key;
}
export interface DesktopKeyboardGrab {
	// Implemented by the desktop's shortcut dispatcher. Release is idempotent.
	grabKeyboard(): Unsubscribe;
}
export interface ShortcutCaptureOptions {
	accept(accelerator:string):void;
	preview?(accelerator:string|undefined):void;
	validate?(accelerator:string):boolean|Promise<boolean>;
	validationError?(error:unknown):void;
	cancel():void;
}
// Restrict to one grab per document. Never claim OS/global keyboard grab.
const active = new WeakMap<Document,Unsubscribe>();
export function captureShortcut(widget:GtkWidget,host:DesktopKeyboardGrab,options:ShortcutCaptureOptions):Unsubscribe {
	const document=widget.element.ownerDocument;
	if(active.has(document))throw Error('Keyboard capture already active');
	const releaseHost=host.grabKeyboard();
	const abort=new AbortController();
	const view=document.defaultView;
	const previous=document.activeElement as HTMLElement|null;
	let live=true;
	let candidate:{name:string;key:string;code?:string}|undefined;
	let validating=false;
	let destroyId:number|undefined;
	const release=()=>{
		if(!live)return;
		live=false;abort.abort();active.delete(document);
		if(destroyId!==undefined)widget.disconnect(destroyId);
		try{releaseHost();}finally{if(previous?.isConnected)previous.focus({preventScroll:true});}
	};
	active.set(document,release);
	const cancel=()=>{release();options.cancel();};
	const swallow=(event:KeyboardEvent)=>{event.preventDefault();event.stopImmediatePropagation();};
	const onKey=(event:KeyboardEvent)=>{
		swallow(event);
		if(event.repeat)return;
		if(event.key==='Escape'&&!event.ctrlKey&&!event.altKey&&!event.shiftKey&&!event.metaKey){cancel();return;}
		if(validating||candidate)return;
		const name=acceleratorName(event);if(!name)return;
		candidate={name,key:event.key,code:event.code||undefined};
		options.preview?.(name);
	};
	const onRelease=(event:KeyboardEvent)=>{
		swallow(event);
		const pressed=candidate;
		if(!pressed||validating||(pressed.code?pressed.code!==event.code:pressed.key!==event.key))return;
		candidate=undefined;
		if(!options.validate){release();options.accept(pressed.name);return;}
		validating=true;
		void Promise.resolve().then(()=>options.validate!(pressed.name)).then(valid=>{
			if(!live)return;
			validating=false;
			if(valid){release();options.accept(pressed.name);}
			else options.preview?.(undefined);
		},error=>{
			if(!live)return;
			validating=false;options.preview?.(undefined);options.validationError?.(error);
		});
	};

	try{
		destroyId=widget.connect('destroy',()=>release());
		view?.addEventListener('keydown',onKey,{capture:true,signal:abort.signal});
		view?.addEventListener('keyup',onRelease,{capture:true,signal:abort.signal});
		view?.addEventListener('blur',cancel,{signal:abort.signal});
		widget.grabFocus();
	}catch(error){release();throw error;}
	return release;
}
