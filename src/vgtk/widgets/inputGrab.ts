// Keyboard shortcut capture as the wasm build runs it: browser key events
// become the keyvals GDK Broadway reports (GTK 3.24.53 f90db0289333
// gdk/broadway/broadway.js, gdkkeys-broadway.c with vibeOS patch
// gtk-3.24.53-broadway-keymap-consumed-modifiers.patch), accelerators are
// named and labelled as gtk/gtkaccelgroup.c and gtk/gtkaccellabel.c do,
// and captureShortcut follows libxfce4ui 4.21.9
// libxfce4kbd-private/xfce-shortcut-dialog.c. Browser and OS reserved
// shortcuts cannot be grabbed; the desktop host suppresses its own bindings
// for the duration of a capture.
import type { Unsubscribe } from '../platform/types';
import type { GtkWidget } from './widget';
import {broadwayUnicodeTable} from './gdkKeyTables';
import {
	GDK_CONTROL_MASK,GDK_HYPER_MASK,GDK_META_MASK,GDK_MOD1_MASK,GDK_MOD2_MASK,GDK_MOD3_MASK,GDK_MOD4_MASK,GDK_MOD5_MASK,
	GDK_MODIFIER_MASK,GDK_RELEASE_MASK,GDK_SHIFT_MASK,GDK_SUPER_MASK,GDK_KEY_VoidSymbol,
	gdkKeyvalFromName,gdkKeyvalName,gdkKeyvalToLower,gdkKeyvalToUnicode,unicharCase,
} from './gdkKeys';

/** The KeyboardEvent fields broadway.js reads. A real KeyboardEvent has them all. */
export interface AcceleratorKey {
	key:string; code?:string; ctrlKey:boolean; altKey:boolean; shiftKey:boolean; metaKey:boolean; isComposing?:boolean;
	keyCode?:number; which?:number;
	// Only legacy engines had keyLocation; KeyboardEvent.location is not read by broadway.js.
	keyLocation?:number;
}
/** A GDK key event as the Broadway backend delivers it: keyval and modifier state. */
export interface BroadwayKey { keyval:number; state:number }

// gtk_accelerator_get_default_mod_mask on Broadway: gdkkeys.c
// gdk_keymap_real_get_modifier_mask (GDK_MODIFIER_INTENT_DEFAULT_MOD_MASK).
export const GTK_DEFAULT_ACCEL_MOD_MASK=GDK_SHIFT_MASK|GDK_CONTROL_MASK|GDK_MOD1_MASK|GDK_SUPER_MASK|GDK_HYPER_MASK|GDK_META_MASK;
// _gtk_get_primary_accel_mod: GDK_MODIFIER_INTENT_PRIMARY_ACCELERATOR
const primaryAccelMod=GDK_CONTROL_MASK;

const ON_KEYDOWN=1<<0; /* Report on keydown, otherwise wait until keypress  */
// broadway.js specialKeyTable
const specialKeyTable:Record<number,number|[number,number]>={
	// These generate a keyDown and keyPress in Firefox and Opera
	8:[0xFF08,ON_KEYDOWN], // BACKSPACE
	13:[0xFF0D,ON_KEYDOWN], // ENTER
	// This generates a keyDown and keyPress in Opera
	9:[0xFF09,ON_KEYDOWN], // TAB
	27:0xFF1B, // ESCAPE
	46:0xFFFF, // DELETE
	36:0xFF50, // HOME
	35:0xFF57, // END
	33:0xFF55, // PAGE_UP
	34:0xFF56, // PAGE_DOWN
	45:0xFF63, // INSERT
	37:0xFF51, // LEFT
	38:0xFF52, // UP
	39:0xFF53, // RIGHT
	40:0xFF54, // DOWN
	16:0xFFE1, // SHIFT
	17:0xFFE3, // CONTROL
	18:0xFFE9, // Left ALT (Mac Command)
	112:0xFFBE, // F1
	113:0xFFBF, // F2
	114:0xFFC0, // F3
	115:0xFFC1, // F4
	116:0xFFC2, // F5
	117:0xFFC3, // F6
	118:0xFFC4, // F7
	119:0xFFC5, // F8
	120:0xFFC6, // F9
	121:0xFFC7, // F10
	122:0xFFC8, // F11
	123:0xFFC9, // F12
};
const unicodeTable=new Map<number,number>(broadwayUnicodeTable.split(' ').map(entry=>{
	const [ucs,keysym]=entry.split(':');return [parseInt(ucs,16),parseInt(keysym,16)];
}));

// Synthetic events (tests, programmatic callers) may lack keyCode; this is
// the US-layout keyCode a browser reports for the same key and code.
const namedKeyCodes:Record<string,number>={
	Backspace:8,Tab:9,Enter:13,Shift:16,Control:17,Alt:18,Pause:19,CapsLock:20,Escape:27,' ':32,
	PageUp:33,PageDown:34,End:35,Home:36,ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40,PrintScreen:44,
	Insert:45,Delete:46,Clear:12,Meta:91,OS:91,ContextMenu:93,NumLock:144,ScrollLock:145,AltGraph:225,Process:229,
};
const codeKeyCodes:Record<string,number>={
	Space:32,NumpadMultiply:106,NumpadAdd:107,NumpadSubtract:109,NumpadDecimal:110,NumpadDivide:111,NumpadEnter:13,
	Semicolon:186,Equal:187,Comma:188,Minus:189,Period:190,Slash:191,Backquote:192,BracketLeft:219,Backslash:220,BracketRight:221,Quote:222,
};
const charKeyCodes:Record<string,number>={
	';':186,':':186,'=':187,'+':187,',':188,'<':188,'-':189,'_':189,'.':190,'>':190,'/':191,'?':191,'`':192,'~':192,
	'[':219,'{':219,'\\':220,'|':220,']':221,'}':221,"'":222,'"':222,
	')':48,'!':49,'@':50,'#':51,'$':52,'%':53,'^':54,'&':55,'*':56,'(':57,
};
function legacyKeyCode(event:AcceleratorKey):number{
	if(event.keyCode!==undefined)return event.keyCode;
	if(event.isComposing)return 229;
	if(namedKeyCodes[event.key]!==undefined&&!(event.key===' '&&event.code&&event.code!=='Space'))return namedKeyCodes[event.key];
	const fn=/^F(\d{1,2})$/.exec(event.key);if(fn)return 111+Number(fn[1]);
	const code=event.code??'';
	if(/^Key[A-Z]$/.test(code))return code.charCodeAt(3);
	if(/^Digit\d$/.test(code))return 48+Number(code[5]);
	if(/^Numpad\d$/.test(code))return 96+Number(code[6]);
	if(codeKeyCodes[code]!==undefined)return codeKeyCodes[code];
	if(/^[a-z]$/i.test(event.key))return event.key.toUpperCase().charCodeAt(0);
	if(/^\d$/.test(event.key))return event.key.charCodeAt(0);
	return charKeyCodes[event.key]??0;
}

// broadway.js getEventKeySym
function getEventKeySym(event:AcceleratorKey):number{
	if(event.which!==undefined&&event.which>0)return event.which;
	return legacyKeyCode(event);
}

// broadway.js getKeysymSpecial, for the keydown event
function getKeysymSpecial(event:AcceleratorKey):number|null{
	const keyCode=legacyKeyCode(event);
	if(keyCode in specialKeyTable){
		const entry=specialKeyTable[keyCode];
		return typeof entry==='number'?entry:entry[0];
	}
	// If we don't hold alt or ctrl, then we should be safe to pass
	// on to keypressed and look at the translated data
	if(!event.ctrlKey&&!event.altKey)return null;
	let keysym=getEventKeySym(event);
	/* Remap symbols */
	switch(keysym){
		case 186:keysym=59;break; // ; (IE)
		case 187:keysym=61;break; // = (IE)
		case 188:keysym=44;break; // , (Mozilla, IE)
		case 109:keysym=45;break; // - (Mozilla, Opera)
		case 189:keysym=45;break; // - (IE)
		case 190:keysym=46;break; // . (Mozilla, IE)
		case 191:keysym=47;break; // / (Mozilla, IE)
		case 192:keysym=96;break; // ` (Mozilla, IE)
		case 219:keysym=91;break; // [ (Mozilla, IE)
		case 220:keysym=92;break; // \ (Mozilla, IE)
		case 221:keysym=93;break; // ] (Mozilla, IE)
		case 222:keysym=39;break; // ' (Mozilla, IE)
	}
	/* Remap shifted and unshifted keys */
	if(event.shiftKey){
		const shifted:Record<number,number>={48:41,49:33,50:64,51:35,52:36,53:37,54:94,55:38,56:42,57:40,59:58,61:43,44:60,45:95,46:62,47:63,96:126,91:123,92:124,93:125,39:34};
		keysym=shifted[keysym]??keysym;
	}else if(keysym>=65&&keysym<=90){
		/* Remap unshifted A-Z */
		keysym+=32;
	}else if(event.keyLocation===3){
		// numpad keys
		const numpad:Record<number,number>={96:48,97:49,98:50,99:51,100:52,101:53,102:54,103:55,104:56,105:57,109:45,110:46,111:47};
		keysym=numpad[keysym]??keysym;
	}
	return keysym;
}

// broadway.js getKeysym, for the keypress event that follows a keydown
// without Ctrl or Alt. A keypress fires when the key produces a character.
function getKeysym(event:AcceleratorKey):number{
	const chars=[...event.key];
	if(chars.length!==1)return 0;
	let keysym=chars[0].codePointAt(0)!;
	if(keysym>255&&keysym<0xFF00){
		// Map Unicode outside Latin 1 to gdk keysyms
		keysym=unicodeTable.get(keysym)??0;
	}
	return keysym;
}

// broadway.js updateForEvent: the state sent with every input message.
// The browser sets shiftKey, ctrlKey and altKey on a modifier's own
// keydown, so a bare Shift arrives with GDK_SHIFT_MASK. Super is never set.
export function broadwayState(event:AcceleratorKey):number{
	return (event.shiftKey?GDK_SHIFT_MASK:0)|(event.ctrlKey?GDK_CONTROL_MASK:0)|(event.altKey?GDK_MOD1_MASK:0);
}

/**
 * The key-press event GDK Broadway delivers for a browser keydown, or
 * undefined when broadway.js sends none (handleKeyDown, then handleKeyPress
 * for keys it leaves to the keypress event). The Broadway keymap reports
 * the keysym as keyval and consumes no modifier. This is the single place
 * where browser keys become GDK keyvals.
 */
export function broadwayKeyPress(event:AcceleratorKey):BroadwayKey|undefined{
	const keyCode=legacyKeyCode(event);
	// ignoreKeyEvent: French AZERTY dead key and IME composition
	if(keyCode===229||event.isComposing)return undefined;
	const special=getKeysymSpecial(event);
	if(special)return {keyval:special,state:broadwayState(event)};
	if(special===0)return undefined;
	const keysym=getKeysym(event);
	return keysym>0?{keyval:keysym,state:broadwayState(event)}:undefined;
}

/**
 * broadway.js keyDownList: a keyup reports a release only for a key whose
 * keydown (or keypress) produced a keysym, looked up by keyCode, last first.
 */
export class BroadwayKeyTracker {
	private readonly down:{keyCode:number;keysym:number}[]=[];
	keyDown(event:AcceleratorKey):BroadwayKey|undefined{
		const keyCode=legacyKeyCode(event);
		const press=broadwayKeyPress(event);
		if(keyCode!==229)this.down.push({keyCode,keysym:press?.keyval??0});
		return press;
	}
	keyUp(event:AcceleratorKey):BroadwayKey|undefined{
		const keyCode=legacyKeyCode(event);
		for(let i=this.down.length-1;i>=0;i--){
			if(this.down[i].keyCode!==keyCode)continue;
			const [entry]=this.down.splice(i,1);
			return entry.keysym>0?{keyval:entry.keysym,state:broadwayState(event)}:undefined;
		}
		return undefined;
	}
}

// gtkaccelgroup.c gtk_accelerator_valid
export function gtkAcceleratorValid(keyval:number,modifiers:number):boolean{
	const invalidAcceleratorVals=[
		'Shift_L','Shift_R','Shift_Lock','Caps_Lock','ISO_Lock','Control_L','Control_R','Meta_L','Meta_R',
		'Alt_L','Alt_R','Super_L','Super_R','Hyper_L','Hyper_R','ISO_Level3_Shift',
		'ISO_Next_Group','ISO_Prev_Group','ISO_First_Group','ISO_Last_Group',
		'Mode_switch','Num_Lock','Multi_key','Scroll_Lock','Sys_Req',
		'Tab','ISO_Left_Tab','KP_Tab',
		'First_Virtual_Screen','Prev_Virtual_Screen','Next_Virtual_Screen','Last_Virtual_Screen',
		'Terminate_Server','AudibleBell_Enable',
	].map(gdkKeyvalFromName);
	const invalidUnmodifiedVals=['Up','Down','Left','Right','KP_Up','KP_Down','KP_Left','KP_Right'].map(gdkKeyvalFromName);
	modifiers&=GDK_MODIFIER_MASK;
	if(keyval<=0xFF)return keyval>=0x20;
	if(invalidAcceleratorVals.includes(keyval))return false;
	if(!modifiers&&invalidUnmodifiedVals.includes(keyval))return false;
	return true;
}

const ci=(s:string,at:number,word:string)=>s.slice(at,at+word.length).toLowerCase()===word;
// gtkaccelgroup.c is_release, is_primary, is_control, ...: each test reads
// "<word>" case-insensitively at the current position.
const isWord=(s:string,at:number,word:string)=>ci(s,at,'<'+word+'>');
const isModx=(s:string,at:number)=>s[at]==='<'&&ci(s,at+1,'mod')&&s[at+4]>='1'&&s[at+4]<='5'&&s[at+5]==='>';
const isKeycode=(s:string,at:number)=>s[at]==='0'&&s[at+1]==='x'&&/^[0-9a-fA-F]{2}$/.test(s.slice(at+2,at+4));

// gtkaccelgroup.c gtk_accelerator_parse_with_keycode, called with
// accelerator_codes NULL as gtk_accelerator_parse does.
export function gtkAcceleratorParse(accelerator:string):{key:number;mods:number}{
	let error=false,keyval=0,mods=0;
	let at=0,len=accelerator.length;
	while(len){
		if(accelerator[at]==='<'){
			if(len>=9&&isWord(accelerator,at,'release')){at+=9;len-=9;mods|=GDK_RELEASE_MASK;}
			else if(len>=9&&isWord(accelerator,at,'primary')){at+=9;len-=9;mods|=primaryAccelMod;}
			else if(len>=9&&isWord(accelerator,at,'control')){at+=9;len-=9;mods|=GDK_CONTROL_MASK;}
			else if(len>=7&&isWord(accelerator,at,'shift')){at+=7;len-=7;mods|=GDK_SHIFT_MASK;}
			else if(len>=6&&isWord(accelerator,at,'shft')){at+=6;len-=6;mods|=GDK_SHIFT_MASK;}
			else if(len>=6&&isWord(accelerator,at,'ctrl')){at+=6;len-=6;mods|=GDK_CONTROL_MASK;}
			else if(len>=6&&isModx(accelerator,at)){
				const modVals=[GDK_MOD1_MASK,GDK_MOD2_MASK,GDK_MOD3_MASK,GDK_MOD4_MASK,GDK_MOD5_MASK];
				len-=6;mods|=modVals[accelerator.charCodeAt(at+4)-49];at+=6;
			}
			else if(len>=5&&isWord(accelerator,at,'ctl')){at+=5;len-=5;mods|=GDK_CONTROL_MASK;}
			else if(len>=5&&isWord(accelerator,at,'alt')){at+=5;len-=5;mods|=GDK_MOD1_MASK;}
			else if(len>=6&&isWord(accelerator,at,'meta')){at+=6;len-=6;mods|=GDK_META_MASK;}
			else if(len>=7&&isWord(accelerator,at,'hyper')){at+=7;len-=7;mods|=GDK_HYPER_MASK;}
			else if(len>=7&&isWord(accelerator,at,'super')){at+=7;len-=7;mods|=GDK_SUPER_MASK;}
			else{
				// an unknown modifier: skip to its '>', which then starts the key name
				let lastCh=accelerator[at];
				while(lastCh&&lastCh!=='>'){at+=1;len-=1;lastCh=accelerator[at];}
			}
		}else{
			if(len>=4&&isKeycode(accelerator,at)){
				// There was a keycode in the string, but we cannot store it, so we have an error
				error=true;break;
			}else{
				keyval=gdkKeyvalFromName(accelerator.slice(at));
				if(keyval===GDK_KEY_VoidSymbol){error=true;break;}
			}
			at+=len;len-=len;
		}
	}
	if(error)keyval=mods=0;
	return {key:gdkKeyvalToLower(keyval),mods};
}

// gtkaccelgroup.c gtk_accelerator_name
export function gtkAcceleratorName(acceleratorKey:number,acceleratorMods:number):string{
	acceleratorMods&=GDK_MODIFIER_MASK;
	const keyvalName=gdkKeyvalName(gdkKeyvalToLower(acceleratorKey))??'';
	let accelerator='';
	if(acceleratorMods&GDK_RELEASE_MASK)accelerator+='<Release>';
	if(acceleratorMods&primaryAccelMod){
		accelerator+='<Primary>';
		acceleratorMods&=~primaryAccelMod; /* consume the default accel */
	}
	if(acceleratorMods&GDK_SHIFT_MASK)accelerator+='<Shift>';
	if(acceleratorMods&GDK_CONTROL_MASK)accelerator+='<Control>';
	if(acceleratorMods&GDK_MOD1_MASK)accelerator+='<Alt>';
	if(acceleratorMods&GDK_MOD2_MASK)accelerator+='<Mod2>';
	if(acceleratorMods&GDK_MOD3_MASK)accelerator+='<Mod3>';
	if(acceleratorMods&GDK_MOD4_MASK)accelerator+='<Mod4>';
	if(acceleratorMods&GDK_MOD5_MASK)accelerator+='<Mod5>';
	if(acceleratorMods&GDK_META_MASK)accelerator+='<Meta>';
	if(acceleratorMods&GDK_HYPER_MASK)accelerator+='<Hyper>';
	if(acceleratorMods&GDK_SUPER_MASK)accelerator+='<Super>';
	return accelerator+keyvalName;
}

// glib g_unichar_isgraph
const notGraph=/^[\p{Cc}\p{Cf}\p{Cn}\p{Cs}\p{Zs}]$/u;
const unicharToupper=(ch:string)=>String.fromCodePoint(unicharCase(ch.codePointAt(0)!,true));

// gtkaccellabel.c append_without_underscores
function appendWithoutUnderscores(str:string):string{
	const p=str.startsWith('XF86')||str.startsWith('ISO_')?str.slice(4):str;
	return p.replace(/_/g,' ');
}

// gtkaccellabel.c _gtk_accel_label_class_get_accelerator_label, through
// gtkaccelgroup.c gtk_accelerator_get_label. The wasm build is not Quartz
// and runs untranslated: "Shift", "Ctrl", "Alt" joined by "+".
export function gtkAcceleratorGetLabel(acceleratorKey:number,acceleratorMods:number):string{
	const sep='+';
	let gstring='',seenMod=false;
	const mod=(mask:number,name:string)=>{
		if(!(acceleratorMods&mask))return;
		if(seenMod)gstring+=sep;
		gstring+=name;seenMod=true;
	};
	mod(GDK_SHIFT_MASK,'Shift');
	mod(GDK_CONTROL_MASK,'Ctrl');
	mod(GDK_MOD1_MASK,'Alt');
	mod(GDK_MOD2_MASK,'Mod2');
	mod(GDK_MOD3_MASK,'Mod3');
	mod(GDK_MOD4_MASK,'Mod4');
	mod(GDK_MOD5_MASK,'Mod5');
	mod(GDK_SUPER_MASK,'Super');
	mod(GDK_HYPER_MASK,'Hyper');
	mod(GDK_META_MASK,'Meta');
	const ch=gdkKeyvalToUnicode(acceleratorKey);
	const text=ch?String.fromCodePoint(ch):'';
	if(ch&&(ch===0x20||!notGraph.test(text))){
		if(seenMod)gstring+=sep;
		// GDK_KEY_KP_Space to GDK_KEY_KP_9
		if(acceleratorKey>=0xff80&&acceleratorKey<=0xffb9)gstring+='KP ';
		switch(ch){
			case 0x20:gstring+='Space';break;
			case 0x5c:gstring+='Backslash';break;
			default:gstring+=unicharToupper(text);break;
		}
	}else{
		// append_keyval_symbol is FALSE outside Quartz
		const tmp=gdkKeyvalName(gdkKeyvalToLower(acceleratorKey));
		if(tmp!==undefined){
			if(seenMod)gstring+=sep;
			if(tmp.length===1)gstring+=tmp.toUpperCase();
			// no "keyboard label" translation in the untranslated locale
			else gstring+=appendWithoutUnderscores(tmp);
		}
	}
	return gstring;
}

/** gtk_accelerator_name for the key-press event Broadway delivers for this browser event. */
export function acceleratorName(event:AcceleratorKey):string|undefined{
	const press=broadwayKeyPress(event);
	return press?gtkAcceleratorName(press.keyval,press.state&GTK_DEFAULT_ACCEL_MOD_MASK):undefined;
}
/** gtk_accelerator_parse; undefined when it yields no key and no modifier (a parse error). */
export function acceleratorParse(accel:string):{keyval:string;code:number;mods:number}|undefined{
	const {key,mods}=gtkAcceleratorParse(accel);
	if(!key&&!mods)return undefined;
	return {keyval:gdkKeyvalName(key)??'',code:key,mods};
}
/** gtk_accelerator_get_label of the parsed accelerator. */
export function acceleratorGetLabel(accel:string):string{
	const {key,mods}=gtkAcceleratorParse(accel);
	return gtkAcceleratorGetLabel(key,mods);
}
/** The keycap texts xfce_shortcut_dialog_key_pressed shows: the label split on "+" (g_strsplit). */
export function acceleratorKeycaps(label:string):string[]{
	return label?label.split('+'):[];
}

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
