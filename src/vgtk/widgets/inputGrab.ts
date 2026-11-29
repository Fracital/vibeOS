// xfce shortcut-dialog.c keyboard grab, preview and validation lifecycle.
import type {Unsubscribe} from '../platform/types';
import type {GtkWidget} from './widget';
import {BroadwayKeyTracker,GTK_DEFAULT_ACCEL_MOD_MASK,gtkAcceleratorName,gtkAcceleratorGetLabel,acceleratorKeycaps,type BroadwayKey} from './gtkAccelerator';
import {GDK_MOD1_MASK,GDK_SHIFT_MASK} from './gdkKeysyms';

export interface DesktopKeyboardGrab {
	// Implemented by the desktop's shortcut dispatcher. Release is idempotent.
	grabKeyboard(): Unsubscribe;
}
export interface ShortcutCaptureOptions {
	accept(accelerator:string):void;
	// undefined hides the keys and shows "Please press a key" again.
	preview?(accelerator:string|undefined,previewLabel?:string,keycaps?:string[]):void;
	// The 'validate-shortcut' handler. Without one the shortcut is accepted.
	validate?(accelerator:string):boolean|Promise<boolean>;
	validationError?(error:unknown):void;
	cancel():void;
}

// xfce-shortcut-dialog.c xfce_shortcut_dialog_key_pressed, for one
// Broadway key-press: the shortcut and its keycap label.
export function shortcutDialogKeyPressed(press:BroadwayKey):{shortcut:string;label:string;keycaps:string[]}{
	/* Get the keyboard state */
	const modMask=GTK_DEFAULT_ACCEL_MOD_MASK;
	let modifiers=press.state;
	let keyval=press.keyval;
	// the Broadway keymap translates at level 0 and consumes nothing
	let consumed=0;
	/* We want Alt + Print to be Alt + Print not SysReq. See bug #7897 */
	// GDK_KEY_Sys_Req 0xff15, GDK_KEY_Print 0xff61
	if(keyval===0xff15&&(modifiers&GDK_MOD1_MASK)!==0){consumed=0;keyval=0xff61;}
	/* If Shift was used when translating the keyboard state, we remove it
	 * from the consumed bit because gtk_accelerator_{name,parse} fail to
	 * handle this correctly. */
	if((modifiers&GDK_SHIFT_MASK)&&(consumed&GDK_SHIFT_MASK))consumed&=~GDK_SHIFT_MASK;
	modifiers&=~consumed;
	modifiers&=modMask;
	/* Get and store the pressed shortcut */
	const shortcut=gtkAcceleratorName(keyval,modifiers);
	const label=gtkAcceleratorGetLabel(keyval,modifiers);
	return {shortcut,label,keycaps:acceleratorKeycaps(label)};
}

// Restrict to one grab per document. Never claim OS/global keyboard grab.
const active = new WeakMap<Document,Unsubscribe>();
// The dialog's key-press-event and key-release-event handlers return TRUE,
// so no key reaches the dialog's own bindings: Escape is a shortcut like
// any other and cancelling is the dialog's Cancel button.
export function captureShortcut(widget:GtkWidget,host:DesktopKeyboardGrab,options:ShortcutCaptureOptions):Unsubscribe {
	const document=widget.element.ownerDocument;
	if(active.has(document))throw Error('Keyboard capture already active');
	const releaseHost=host.grabKeyboard();
	const abort=new AbortController();
	const view=document.defaultView;
	const previous=document.activeElement as HTMLElement|null;
	const keys=new BroadwayKeyTracker();
	let live=true;
	// dialog->shortcut: NULL until the first key-press of this capture
	let shortcut:string|undefined;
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
	const showPrompt=()=>options.preview?.(undefined);
	// xfce_shortcut_dialog_key_pressed
	const onKey=(event:KeyboardEvent)=>{
		swallow(event);
		const press=keys.keyDown(event);
		// The C validates in a nested main loop (a conflict dialog), which
		// owns the keys until it returns.
		if(!press||validating)return;
		const pressed=shortcutDialogKeyPressed(press);
		shortcut=pressed.shortcut;
		options.preview?.(pressed.shortcut,pressed.label,pressed.keycaps);
	};
	// xfce_shortcut_dialog_key_released: any release validates the stored shortcut
	const onRelease=(event:KeyboardEvent)=>{
		swallow(event);
		if(!keys.keyUp(event)||validating)return;
		const candidate=shortcut;
		// Every validate-shortcut handler of xfwm4-settings, xfce4-keyboard-settings
		// and the shortcuts editor rejects a NULL shortcut.
		if(candidate===undefined){showPrompt();return;}
		if(!options.validate){release();options.accept(candidate);return;}
		validating=true;
		void Promise.resolve().then(()=>options.validate!(candidate)).then(valid=>{
			if(!live)return;
			validating=false;
			if(valid){release();options.accept(candidate);}
			/* Hide keys, show info label */
			else showPrompt();
		},error=>{
			if(!live)return;
			validating=false;showPrompt();options.validationError?.(error);
		});
	};

	try{
		destroyId=widget.connect('destroy',()=>release());
		view?.addEventListener('keydown',onKey,{capture:true,signal:abort.signal});
		view?.addEventListener('keyup',onRelease,{capture:true,signal:abort.signal});
		// Losing the browser window loses the keys; GDK's seat grab cannot be
		// broken this way, so the capture ends as Cancel would end it.
		view?.addEventListener('blur',cancel,{signal:abort.signal});
		widget.grabFocus();
	}catch(error){release();throw error;}
	return release;
}
