// Native views use the same selection broker as Broadway. CLIPBOARD is
// the broker's browser-aware clipboard; PRIMARY never reaches the OS.
export type TextSelection='clipboard'|'primary';
export interface ViewClipboard {
	readText(selection:TextSelection):Promise<string>;
	writeText(selection:TextSelection,text:string):Promise<void>;
}
export interface SharedClipboardPage {
	copyText(text:string):Promise<boolean>;
	pasteText():Promise<string|null>;
}
export interface SharedClipboardStoreModule {
	clipboardStore:{claim(selection:'PRIMARY',owner:unknown):unknown;releaseOwner(owner:string):void};
	staticSelection(id:string,timestamp:number,values:Map<string,unknown>):unknown;
	selectionText(text:string,type:string):unknown;
	readSelectionText(store:unknown,selection:'PRIMARY'):Promise<string|null>;
}
export function createViewClipboard(page:SharedClipboardPage|undefined,module:SharedClipboardStoreModule|undefined,owner:string):{clipboard:ViewClipboard;dispose():void}|undefined{
	if(!page||!module)return;
	let live=true;
	const check=()=>{if(!live)throw Error('Native clipboard view disposed');};
	const store=module.clipboardStore;
	const clipboard:ViewClipboard={
		async readText(selection){check();const text=selection==='primary'?await module.readSelectionText(store,'PRIMARY'):await page.pasteText();check();return text??'';},
		async writeText(selection,text){
			check();
			if(selection==='primary')store.claim('PRIMARY',module.staticSelection(owner,Date.now(),new Map([['text/plain',module.selectionText(text,'text/plain')]])));
			else await page.copyText(text); // denial of system clipboard still retains broker's claim
		},
	};
	return {clipboard,dispose(){if(live){live=false;store.releaseOwner(owner);}}};
}
