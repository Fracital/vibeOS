// GTK chooser interaction on vgtk. Directory contents and font metadata come
// from the guest worker; never use the browser's local file or font picker.
import type { FontFamily, GuestFileEntry } from '../platform/choosers';
import { guestPath } from '../platform/choosers';
import { GtkDialog } from './window';
import { GtkButton } from './button';
import { GtkLabel } from './label';
import { GtkBox } from './box';
import { GtkEntry } from './entry';
import { GtkSpinButton } from './spinButton';
import type { WidgetProperties } from './widget';

export class GtkFileChooserButton extends GtkButton {
	constructor(properties:WidgetProperties={}){
		super({title:'Select a File',action:'open',filename:'',...properties});
		this.element.classList.add('g-filechooserbutton');
		this.connect('clicked',()=>this.emit('choose-file',this.getFilename(),this.getProperty('action')));
		this.updateFile();
	}
	private updateFile():void{
		const path=this.getFilename();
		this.setLabel(path?path.split('/').filter(Boolean).pop()??'/':'(None)');
	}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(name==='filename')this.updateFile();
	}
	getFilename():string|undefined{return this.getProperty<string>('filename')||undefined;}
	setFilename(path:string):boolean{this.setProperty('filename',guestPath(path));return true;}
	chooseFile(path:string):void{this.setFilename(path);this.emit('file-set');}
	getUri():string|undefined{const path=this.getFilename();return path?'file://'+path.split('/').map(encodeURIComponent).join('/'):undefined;}
}
export class GtkFileChooserDialog extends GtkDialog {
	private readonly pathLabel:GtkLabel;
	private readonly listing:GtkBox;
	private readonly accept:GtkButton;
	private selected?:GuestFileEntry;
	private folder='/';
	private generation=0;
	constructor(properties:WidgetProperties={}){
		super({title:'Select a File',action:'open',modal:true,...properties});
		this.element.classList.add('g-filechooser');
		const area=this.getContentArea();
		const toolbar=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
		const up=new GtkButton({label:'Up',visible:true});
		this.pathLabel=new GtkLabel({label:'/',visible:true,xalign:0});
		up.connect('clicked',()=>this.requestFolder(guestPath(this.folder+'/..')));
		toolbar.packStart(up,false,false);toolbar.packStart(this.pathLabel,true,true);
		area.packStart(toolbar,false,true);
		this.listing=new GtkBox({orientation:'vertical',visible:true});
		area.packStart(this.listing,true,true);
		this.addButton('Cancel',-6);this.accept=this.addButton('Open',-3);this.accept.setSensitive(false);
		this.setDefaultResponse(-3);
	}
	requestFolder(path:string):number{
		this.folder=guestPath(path);this.selected=undefined;this.pathLabel.setText(this.folder);
		this.accept.setSensitive(false);this.listing.getChildren().forEach(c=>c.destroy());
		const generation=++this.generation;
		this.emit('folder-requested',this.folder,generation);
		return generation;
	}
	setDirectory(path:string,entries:readonly GuestFileEntry[],generation=this.generation):void{
		if(guestPath(path)!==this.folder||generation!==this.generation)return;
		this.listing.getChildren().forEach(c=>c.destroy());this.selected=undefined;
		const foldersOnly=this.getProperty('action')==='select-folder';
		this.accept.setSensitive(foldersOnly);
		for(const entry of entries){
			if(guestPath(entry.path)!==guestPath(this.folder+'/'+entry.name)||entry.name.includes('/')||entry.name==='.'||entry.name==='..')continue;
			if(foldersOnly&&!entry.directory)continue;
			const row=new GtkButton({label:entry.name,visible:true});
			row.connect('clicked',()=>{
				this.selected=entry;this.accept.setSensitive(foldersOnly?entry.directory:!entry.directory);
				this.emit('selection-changed');
			});
			row.element.addEventListener('dblclick',()=>{if(entry.directory)this.requestFolder(entry.path);else if(!foldersOnly){this.selected=entry;this.response(-3);}});
			this.listing.packStart(row,false,true);
		}
	}
	getCurrentFolder():string{return this.folder;}
	getFilename():string|undefined{
		if(this.getProperty('action')==='select-folder')return this.selected?.directory?this.selected.path:this.folder;
		return this.selected&&!this.selected.directory?this.selected.path:undefined;
	}
}
export class GtkFontChooserDialog extends GtkDialog{
	private readonly listing:GtkBox;
	private readonly search:GtkEntry;
	private readonly size:GtkSpinButton;
	private readonly accept:GtkButton;
	private families:FontFamily[]=[];
	private selected?:{family:string;style:string;name:string};
	constructor(properties:WidgetProperties={}){
		super({title:'Pick a Font',modal:true,...properties});
		const area=this.getContentArea();
		this.search=new GtkEntry({visible:true,'placeholder-text':'Search fonts'});
		this.listing=new GtkBox({orientation:'vertical',visible:true});
		this.size=new GtkSpinButton({lower:1,upper:256,step:1,value:12,visible:true});
		area.packStart(this.search,false,true);area.packStart(this.listing,true,true);area.packStart(this.size,false,true);
		this.search.connect('changed',()=>this.render());
		this.addButton('Cancel',-6);this.accept=this.addButton('Select',-3);this.accept.setSensitive(false);
		this.setDefaultResponse(-3);
	}
	setFonts(families:readonly FontFamily[]):void{this.families=structuredClone([...families]);this.selected=undefined;this.accept.setSensitive(false);this.render();}
	private render():void{
		this.listing.getChildren().forEach(c=>c.destroy());
		const query=this.search.getText().toLocaleLowerCase();
		for(const family of this.families){
			for(const face of family.faces){
				if(!(family.name+' '+face.style).toLocaleLowerCase().includes(query))continue;
				const row=new GtkButton({visible:true,label:family.name+' '+face.style});
				row.connect('clicked',()=>{this.selected={family:family.name,style:face.style,name:face.name};this.accept.setSensitive(true);this.emit('font-selected',face.name);});
				this.listing.packStart(row,false,true);
			}
		}
	}
	getFont():string|undefined{
		if(!this.selected)return undefined;
		const style=/^(regular|normal)$/i.test(this.selected.style)?'':' '+this.selected.style;
		return this.selected.family+style+' '+this.size.getValue();
	}
}
