// Thunar 4.21.7 c5787ce8, thunar-path-entry.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// GtkEntryCompletion semantics backed by worker replies. GIO file objects stay on the worker.
import { GtkEntry } from '../../vgtk/widgets/entry';
import { ThunarPathCompletionView } from './thunar-path-completion.view';
import type { CompletionMove } from './thunar-path-completion';
import type { CloneValue } from '../../vgtk/shell';
import type { PathEntryResult } from './thunar-path-entry';

export class ThunarPathEntryView {
	readonly entry=new GtkEntry({visible:true,hexpand:true});
	private readonly completion:ThunarPathCompletionView;
	private readonly listeners=new AbortController();
	private suppressPopup=0;
	private readonly send:(type:string,payload?:CloneValue)=>void;
	private generation=0;
	private applying=false;
	private highlighted=false;
	private directoryText='';
	private previousText='';
	private directoryIcon='';
	private disposed=false;
	constructor(send:(type:string,payload?:CloneValue)=>void,editDone:()=>void=()=>{}){
		this.send=send;
		this.completion=new ThunarPathCompletionView(this.entry,match=>{
			this.setText(match.text);this.highlighted=false;
			const length=this.entry.getText().length;this.entry.input.setSelectionRange(length,length);
			this.request(false,false,false);
		});
		this.entry.connect('changed',()=>{
			const text=this.entry.getText(),inserted=text.length>this.previousText.length;
			this.previousText=text;
			if(this.applying)return;
			this.highlighted=false;
			this.request(inserted&&!text.endsWith('/'),false);
		});
		// Capture before GtkEntry's default Return activation. A selected
		// completion consumes Return, leaving a second Return to navigate.
		this.entry.input.addEventListener('keydown',event=>{
			if(event.isComposing)return;
			const key=event.key;
			let handled=false;
			if(key==='Tab'&&!event.ctrlKey&&!event.shiftKey){
				const length=this.entry.getText().length;
				const append=!this.highlighted&&this.entry.input.selectionEnd===length;
				this.highlighted=false;this.entry.input.setSelectionRange(length,length);this.request(append,true);handled=true;
			}else if(this.completion.visible&&['ArrowUp','ArrowDown','PageUp','PageDown'].includes(key)){
				this.completion.move(key as CompletionMove);handled=true;
			}else if(key==='Enter'&&this.completion.visible){
				handled=this.completion.choose();if(!handled)this.completion.hide();
			}else if(key==='Escape'||key==='ArrowLeft'||key==='ArrowRight'){
				if(this.completion.visible){handled=this.completion.selected>=0;this.completion.hide();this.generation++}
				if(!handled&&key==='Escape'){this.reset();this.entry.input.select();editDone();handled=true}
				else if(!handled&&this.highlighted){this.highlighted=false;this.generation++}
			}
			if(handled){event.preventDefault();event.stopImmediatePropagation()}
		},{capture:true,signal:this.listeners.signal});
		this.entry.input.addEventListener('blur',()=>{this.generation++;this.highlighted=false;this.completion.hide()},{signal:this.listeners.signal});
		this.entry.connect('activate',()=>{
			this.highlighted=false;this.generation++;this.completion.hide();
			this.send('location-activate',this.entry.getText());
		});
	}
	private setText(text:string):void{
		this.applying=true;
		try{this.entry.setText(text);this.previousText=text}
		finally{this.applying=false}
	}
	private request(append:boolean,tab:boolean,popup=true):void{
		this.completion.hide();
		const id=++this.generation;if(!popup)this.suppressPopup=id;
		this.send('path-entry-changed',{id,text:this.entry.getText(),append,tab});
	}
	setDirectory(text:string,iconUrl?:string):void{
		this.directoryText=text;
		if(iconUrl!==undefined)this.directoryIcon=iconUrl;
		this.reset();
	}
	setDirectoryIcon(url:string):void{
		this.directoryIcon=url;
		if(this.entry.getText()===this.directoryText)this.entry.setIconFromUrl('primary',url);
	}
	reset():void{
		this.generation++;this.highlighted=false;this.setText(this.directoryText);
		this.entry.setIconFromUrl('primary',this.directoryIcon);this.completion.hide();
	}
	acceptFocus():void{this.entry.grabFocus();this.entry.input.select()}
	applyResult(result:PathEntryResult&{id:number;append:boolean;tab:boolean}):void{
		if(this.disposed||result.id!==this.generation||result.text!==this.entry.getText()||this.entry.input!==this.entry.element.ownerDocument.activeElement)return;
		this.entry.setIconFromUrl('primary',result.iconUrl);
		if(result.append&&result.completedText!==null){
			const length=result.text.length;
			this.setText(result.completedText);
			const end=result.completedText.length;
			this.highlighted=!result.tab;
			this.entry.input.setSelectionRange(result.tab?end:length,end);
			if(result.tab)this.request(false,true);
			return;
		}
		if(result.id!==this.suppressPopup)this.completion.show(result.matches);
	}
	dispose():void{if(this.disposed)return;this.disposed=true;this.generation++;this.listeners.abort();this.completion.dispose();this.entry.destroy()}
}
