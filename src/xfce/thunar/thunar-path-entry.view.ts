// Thunar 4.21.7 c5787ce8, thunar-path-entry.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// GtkEntryCompletion backed by worker replies. GIO file objects stay on the
// worker; GTK's completion renderer/keyboard navigation parity is pending.
import { GtkEntry, GtkEntryCompletion } from '../../vgtk/widgets/entry';
import { GtkListStore, type TreeIter } from '../../vgtk/widgets/treeStore';
import type { CloneValue } from '../../vgtk/shell';
import type { PathEntryResult } from './thunar-path-entry';

export class ThunarPathEntryView {
	readonly entry=new GtkEntry({visible:true,hexpand:true});
	private readonly model=new GtkListStore();
	private readonly completion=new GtkEntryCompletion({'text-column':0,'popup-completion':false});
	private readonly send:(type:string,payload?:CloneValue)=>void;
	private generation=0;
	private applying=false;
	private highlighted=false;
	private directoryText='';
	private previousText='';
	private directoryIcon='';
	private disposed=false;
	constructor(send:(type:string,payload?:CloneValue)=>void){
		this.send=send;
		this.completion.setModel(this.model);
		this.entry.setCompletion(this.completion);
		this.completion.connect('match-selected',(_sender,model:GtkListStore,iter:TreeIter)=>{
			this.setText(model.get<string>(iter,1));
			this.highlighted=false;
			this.entry.input.setSelectionRange(this.entry.getText().length,this.entry.getText().length);
			this.request(false,false);
			return true;
		});
		this.entry.connect('changed',()=>{
			const text=this.entry.getText(),inserted=text.length>this.previousText.length;
			this.previousText=text;
			if(this.applying)return;
			this.highlighted=false;
			this.request(inserted,false);
		});
		this.entry.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
			if(event.key==='Escape'){this.reset();return true}
			if(event.key==='Tab'&&!event.ctrlKey&&!event.shiftKey){
				const length=this.entry.getText().length;
				if(this.highlighted){
					this.highlighted=false;this.entry.input.setSelectionRange(length,length);this.request(false,true);
				}else this.request(this.entry.input.selectionEnd===length,true);
				return true;
			}
		});
		this.entry.connect('activate',()=>{
			this.highlighted=false;this.generation++;this.entry.showCompletion([]);
			this.send('location-activate',this.entry.getText());
		});
	}
	private setText(text:string):void{
		this.applying=true;
		try{this.entry.setText(text);this.previousText=text}
		finally{this.applying=false}
	}
	private request(append:boolean,tab:boolean):void{
		this.entry.showCompletion([]);
		this.send('path-entry-changed',{id:++this.generation,text:this.entry.getText(),append,tab});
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
		this.entry.setIconFromUrl('primary',this.directoryIcon);this.entry.showCompletion([]);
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
		this.model.clear();
		// GTK popup-single-match is FALSE. Keep the actual completed text in
		// column 1 and show only the file basename from column 0.
		if(result.matches.length<=1)return;
		for(const match of result.matches)this.model.append([match.name,match.text]);
		this.entry.showCompletion(this.model.getRows().map(iter=>({iter,text:this.model.get<string>(iter,0)})));
	}
	dispose():void{if(this.disposed)return;this.disposed=true;this.generation++;this.entry.setCompletion(undefined);this.completion.dispose();this.model.dispose();this.entry.destroy()}
}
