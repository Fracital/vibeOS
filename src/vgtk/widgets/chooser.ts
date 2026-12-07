// GTK chooser interaction on vgtk. Directory contents and font metadata come
// from the guest worker; never use the browser's local file or font picker.
// Save mode, overwrite confirmation, folder creation and filters follow
// GTK 3.24 gtk/gtkfilechooserwidget.c, gtkfilechooserdialog.c and
// gtkfilefilter.c (/home/dev/src/xfce-demo/upstream/gtk3), LGPL-2.1-or-later.
// File information that GTK reads through GFile (existence, type) comes
// from FileChooserHost.queryInfo when the owner supplies it, otherwise from
// the worker listing of the parent folder (requestFolder/setDirectory).
// Not ported: the places sidebar, recent and search modes, the path bar,
// location-entry completion, "~" expansion, multiple selection, previews,
// extra widgets, shortcut folders, gtk_file_filter_add_custom and the
// FILENAME/URI filter flags.
import type { FontFamily, GuestFileEntry } from '../platform/choosers';
import { guestPath } from '../platform/choosers';
import { GObject } from '../object';
import { GtkDialog, GtkMessageDialog } from './window';
import { GtkButton } from './button';
import { GtkLabel } from './label';
import { GtkBox } from './box';
import { GtkEntry } from './entry';
import { GtkGrid } from './grid';
import { GtkImage } from './image';
import { GtkComboBoxText, GtkPopover } from './misc';
import { GtkSpinButton } from './spinButton';
import type { GtkWidget, WidgetProperties } from './widget';
import { GtkSettings } from './settings';

// GtkFileFilterFlags
export const GTK_FILE_FILTER_FILENAME=1,GTK_FILE_FILTER_URI=2,GTK_FILE_FILTER_DISPLAY_NAME=4,GTK_FILE_FILTER_MIME_TYPE=8;
export interface GtkFileFilterInfo {contains:number;displayName?:string;mimeType?:string}
export interface GdkPixbufFormat {name:string;mimeTypes:readonly string[];extensions:readonly string[]}
// gdk_pixbuf_get_formats of the wasm build: libgdk_pixbuf-2.0.a in
// /home/dev/src/xfce-demo/build/prefix links only the io-png and io-gif
// builtin loaders, whose mime_types are image/png and image/gif
export const GDK_PIXBUF_FORMATS:readonly GdkPixbufFormat[]=[
	{name:'png',mimeTypes:['image/png'],extensions:['png']},
	{name:'gif',mimeTypes:['image/gif'],extensions:['gif']},
];
// _gtk_fnmatch (pattern, string, no_leading_period FALSE, casefold FALSE)
export function gtkFnmatch(pattern:string,string:string):boolean{
	const p=[...pattern],s=[...string];
	const match=(pi:number,si:number):boolean=>{
		while(pi<p.length){
			const c=p[pi];
			if(c==='*'){
				while(p[pi]==='*')pi++;
				if(pi===p.length)return true;
				for(let k=si;k<=s.length;k++)if(match(pi,k))return true;
				return false;
			}
			if(si>=s.length)return false;
			if(c==='?'){pi++;si++;continue;}
			if(c==='['){
				let i=pi+1,negate=false,matched=false;
				if(p[i]==='!'||p[i]==='^'){negate=true;i++;}
				const start=i;
				for(;i<p.length&&(p[i]!==']'||i===start);i++){
					let lo=p[i];
					if(lo==='\\'&&i+1<p.length)lo=p[++i];
					let hi=lo;
					if(p[i+1]==='-'&&p[i+2]!==undefined&&p[i+2]!==']'){hi=p[i+2]==='\\'?p[i+3]??'':p[i+2];i+=p[i+2]==='\\'?3:2;}
					if(s[si]>=lo&&s[si]<=hi)matched=true;
				}
				if(i>=p.length)return false;
				if(matched===negate)return false;
				pi=i+1;si++;continue;
			}
			const literal=c==='\\'&&pi+1<p.length?p[++pi]:c;
			if(literal!==s[si])return false;
			pi++;si++;
		}
		return si===s.length;
	};
	return match(0,0);
}
// g_content_type_is_a for MIME types: equality, media wildcards and the
// shared-mime-info supertypes every type has (text/plain for text/*,
// application/octet-stream for non-inode types). Other sub-class-of
// relations of the guest mime database are not consulted.
export function contentTypeIsA(type:string,supertype:string):boolean{
	if(type===supertype)return true;
	if(supertype.endsWith('/*'))return type.startsWith(supertype.slice(0,-1));
	if(supertype==='text/plain')return type.startsWith('text/');
	if(supertype==='application/octet-stream')return !type.startsWith('inode/');
	return false;
}
type FilterRule={type:'pattern';pattern:string}|{type:'mime';mimeType:string}|{type:'pixbuf';formats:readonly GdkPixbufFormat[]};
export class GtkFileFilter extends GObject {
	private readonly rules:FilterRule[]=[];
	constructor(properties:Record<string,unknown>={}){super({name:null,...properties});}
	setName(name:string|null):void{this.setProperty('name',name);}
	getName():string|null{return this.getProperty<string|null>('name')??null;}
	addPattern(pattern:string):void{this.rules.push({type:'pattern',pattern});}
	addMimeType(mimeType:string):void{this.rules.push({type:'mime',mimeType});}
	addPixbufFormats(formats:readonly GdkPixbufFormat[]=GDK_PIXBUF_FORMATS):void{this.rules.push({type:'pixbuf',formats:formats.map(f=>({...f}))});}
	// gtk_file_filter_get_needed
	getNeeded():number{return this.rules.reduce((n,r)=>n|(r.type==='pattern'?GTK_FILE_FILTER_DISPLAY_NAME:GTK_FILE_FILTER_MIME_TYPE),0);}
	// gtk_file_filter_filter
	filter(info:GtkFileFilterInfo):boolean{
		for(const rule of this.rules){
			const needed=rule.type==='pattern'?GTK_FILE_FILTER_DISPLAY_NAME:GTK_FILE_FILTER_MIME_TYPE;
			if((info.contains&needed)!==needed)continue;
			if(rule.type==='pattern'&&info.displayName!=null&&gtkFnmatch(rule.pattern,info.displayName))return true;
			if(rule.type==='mime'&&info.mimeType!=null&&contentTypeIsA(info.mimeType,rule.mimeType))return true;
			if(rule.type==='pixbuf'&&info.mimeType!=null&&rule.formats.some(f=>f.mimeTypes.includes(info.mimeType!)))return true;
		}
		return false;
	}
}
// node_should_be_filtered_out: folders always pass in GTK's model
export function fileFilterAccepts(filter:GtkFileFilter|null|undefined,entry:GuestFileEntry):boolean{
	if(!filter||entry.directory)return true;
	const info:GtkFileFilterInfo={contains:GTK_FILE_FILTER_DISPLAY_NAME,displayName:entry.name};
	if((filter.getNeeded()&GTK_FILE_FILTER_MIME_TYPE)&&entry.mimeType){info.mimeType=entry.mimeType;info.contains|=GTK_FILE_FILTER_MIME_TYPE;}
	return filter.filter(info);
}

// gtk_file_chooser_add_filter / remove_filter / set_filter, shared by
// GtkFileChooserButton (which forwards to its dialog) and the dialog
class FilterList {
	filters:GtkFileFilter[]=[];
	current:GtkFileFilter|null=null;
	add(filter:GtkFileFilter):boolean{
		if(this.filters.includes(filter)){console.warn('gtk_file_chooser_add_filter() called on filter already in list');return false;}
		this.filters.push(filter);
		return true;
	}
	remove(filter:GtkFileFilter):number{
		const index=this.filters.indexOf(filter);
		if(index<0){console.warn('gtk_file_chooser_remove_filter() called on filter not in list');return -1;}
		this.filters.splice(index,1);
		return index;
	}
}

export class GtkFileChooserButton extends GtkButton {
	private readonly filterList=new FilterList();
	constructor(properties:WidgetProperties={}){
		super({title:'Select a File',action:'open',filename:'',...properties});
		this.element.classList.add('g-filechooserbutton');
		this.connect('clicked',()=>this.emit('choose-file',this.getFilename(),this.getProperty('action')));
		this.updateFile();
	}
	addFilter(filter:GtkFileFilter):void{if(this.filterList.add(filter)&&!this.filterList.filters.includes(this.filterList.current!))this.setFilter(filter);}
	removeFilter(filter:GtkFileFilter):void{
		if(this.filterList.remove(filter)<0)return;
		if(this.filterList.current===filter)this.setFilter(this.filterList.filters[0]??null);
	}
	listFilters():GtkFileFilter[]{return [...this.filterList.filters];}
	setFilter(filter:GtkFileFilter|null):void{
		const list=this.filterList;
		if(list.current===filter||(list.filters.length&&filter&&!list.filters.includes(filter)))return;
		list.current=filter;this.notify('filter');
	}
	getFilter():GtkFileFilter|null{return this.filterList.current;}
	// the dialog GtkFileChooserButton opens shares its filters: the dialog
	// lists them in its combo and a filter chosen there becomes the
	// button's filter
	attachDialog(dialog:GtkFileChooserDialog):void{
		for(const filter of this.filterList.filters)dialog.addFilter(filter);
		dialog.setFilter(this.filterList.current);
		dialog.connect('notify::filter',()=>this.setFilter(dialog.getFilter()));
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
// GtkFileChooserConfirmation, the confirm-overwrite return values
export const GTK_FILE_CHOOSER_CONFIRMATION_CONFIRM=0,GTK_FILE_CHOOSER_CONFIRMATION_ACCEPT_FILENAME=1,GTK_FILE_CHOOSER_CONFIRMATION_SELECT_AGAIN=2;
const GTK_RESPONSE_ACCEPT=-3,GTK_RESPONSE_CANCEL=-6;
// is_stock_accept_response_id
const isStockAcceptResponseId=(id:number)=>id===-3||id===-5||id===-8||id===-10;

export interface FileChooserHost {
	// maps a transient GtkMessageDialog (ViewContext.mountTransient) and
	// returns the unmap function; needed for overwrite confirmation and
	// error dialogs
	mount?(dialog:GtkDialog):(()=>void)|void;
	// _gtk_file_system_get_info: the entry for path, or null when it does
	// not exist (G_IO_ERROR_NOT_FOUND); other failures reject
	queryInfo?(path:string):Promise<GuestFileEntry|null>;
	// g_file_make_directory; without it the Create Folder button is hidden
	makeDirectory?(path:string):Promise<void>;
}
interface Probe {path:string;resolve:(entries:readonly GuestFileEntry[])=>void;reject:(error:Error)=>void}
const basename=(path:string)=>path==='/'?'/':path.split('/').filter(Boolean).pop()??'/';
const dirname=(path:string)=>guestPath(path+'/..');
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error);

const fileChooserCss=`
.g-filechooser {
	display: flex !important;
	flex-direction: column !important;
	width: 100%;
	height: 100%;
	min-height: 0;
	box-sizing: border-box;
	background-color: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #383c4a));
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #d3dae3));
}
.g-filechooser > .dialog-vbox {
	flex: 1 1 auto !important;
	min-height: 0 !important;
	padding: 0 !important;
	gap: 0 !important;
}
.g-filechooser .g-filechooser-toolbar {
	display: flex !important;
	align-items: center !important;
	gap: 6px !important;
	padding: 6px 8px !important;
	border-bottom: 1px solid var(--vgtk-color-borders, var(--gtk-borders, rgba(0, 0, 0, 0.22))) !important;
	background-color: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #383c4a)) !important;
	flex: 0 0 auto !important;
}
.g-filechooser .g-filechooser-pathbar {
	display: flex !important;
	align-items: center !important;
	flex: 1 1 auto !important;
	min-width: 0 !important;
	overflow-x: auto !important;
	gap: 2px !important;
}
.g-filechooser .g-filechooser-crumb {
	min-height: 24px !important;
	padding: 2px 8px !important;
	font-size: 12px !important;
	flex: 0 0 auto !important;
}
.g-filechooser .g-filechooser-crumb.current {
	font-weight: 600 !important;
}
.g-filechooser .g-filechooser-paned {
	display: flex !important;
	flex-direction: row !important;
	flex: 1 1 auto !important;
	min-height: 0 !important;
	width: 100% !important;
	border-bottom: 1px solid var(--vgtk-color-borders, var(--gtk-borders, rgba(0, 0, 0, 0.22))) !important;
}
.g-filechooser .g-filechooser-sidebar {
	display: flex !important;
	flex-direction: column !important;
	width: 168px !important;
	flex: 0 0 168px !important;
	min-height: 0 !important;
	overflow-y: auto !important;
	overflow-x: hidden !important;
	padding: 4px 0 !important;
	box-sizing: border-box !important;
	border-right: 1px solid var(--vgtk-color-borders, var(--gtk-borders, rgba(0, 0, 0, 0.22))) !important;
	background-color: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #353945)) !important;
}
.g-filechooser .g-filechooser-place {
	display: flex !important;
	align-items: center !important;
	justify-content: flex-start !important;
	gap: 8px !important;
	width: 100% !important;
	box-sizing: border-box !important;
	min-height: 28px !important;
	padding: 3px 10px !important;
	margin: 0 !important;
	border: 0 !important;
	border-radius: 0 !important;
	background: transparent !important;
	background-image: none !important;
	box-shadow: none !important;
	text-align: left !important;
	font-size: 12px !important;
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #d3dae3)) !important;
}
.g-filechooser .g-filechooser-place:hover {
	background-color: rgba(128, 128, 128, 0.14) !important;
}
.g-filechooser .g-filechooser-place.active {
	background-color: var(--vgtk-color-theme_selected_bg_color, var(--gtk-selected-bg, #5294e2)) !important;
	color: var(--vgtk-color-theme_selected_fg_color, var(--gtk-selected-fg, #ffffff)) !important;
}
.g-filechooser .g-filechooser-right {
	display: flex !important;
	flex-direction: column !important;
	flex: 1 1 auto !important;
	min-width: 0 !important;
	min-height: 0 !important;
	background-color: var(--vgtk-color-theme_base_color, var(--gtk-base, #404552)) !important;
}
.g-filechooser .g-filechooser-header {
	display: flex !important;
	align-items: center !important;
	justify-content: space-between !important;
	padding: 4px 10px !important;
	font-size: 11px !important;
	font-weight: 600 !important;
	opacity: 0.78;
	border-bottom: 1px solid var(--vgtk-color-borders, var(--gtk-borders, rgba(0, 0, 0, 0.22))) !important;
	background-color: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #383c4a)) !important;
	flex: 0 0 auto !important;
}
.g-filechooser .g-filechooser-list {
	display: flex !important;
	flex-direction: column !important;
	flex: 1 1 auto !important;
	min-height: 0 !important;
	overflow-y: auto !important;
	overflow-x: hidden !important;
	padding: 2px 0 !important;
	gap: 0 !important;
	box-sizing: border-box !important;
	background-color: var(--vgtk-color-theme_base_color, var(--gtk-base, #404552)) !important;
}
.g-filechooser .g-filechooser-row {
	display: flex !important;
	align-items: center !important;
	justify-content: flex-start !important;
	gap: 8px !important;
	width: 100% !important;
	box-sizing: border-box !important;
	min-height: 26px !important;
	padding: 2px 10px !important;
	margin: 0 !important;
	border: 0 !important;
	border-radius: 0 !important;
	background: transparent !important;
	background-image: none !important;
	box-shadow: none !important;
	text-align: left !important;
	font-size: 12.5px !important;
	font-weight: 400 !important;
	color: var(--vgtk-color-theme_text_color, var(--gtk-text, #d3dae3)) !important;
	flex: 0 0 auto !important;
}
.g-filechooser .g-filechooser-row:hover {
	background-color: rgba(128, 128, 128, 0.14) !important;
}
.g-filechooser .g-filechooser-row[aria-selected="true"],
.g-filechooser .g-filechooser-row.suggested-action {
	background-color: var(--vgtk-color-theme_selected_bg_color, var(--gtk-selected-bg, #5294e2)) !important;
	color: var(--vgtk-color-theme_selected_fg_color, var(--gtk-selected-fg, #ffffff)) !important;
}
.g-filechooser .g-filechooser-row-icon {
	width: 16px;
	height: 16px;
	flex: 0 0 16px;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	opacity: 0.9;
}
.g-filechooser .g-filechooser-row-name {
	flex: 1 1 auto;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	text-align: left;
}
.g-filechooser .g-filechooser-row-kind {
	flex: 0 0 auto;
	font-size: 11px;
	opacity: 0.65;
	margin-left: 8px;
}
.g-filechooser .dialog-action-area {
	padding: 8px 10px !important;
	gap: 6px !important;
	flex: 0 0 auto !important;
}
`;

function ensureFileChooserStyle(doc:Document|null):void{
	const head=doc?.head;
	if(!head||typeof head.querySelector!=='function')return;
	if(head.querySelector('style[data-vgtk-file-chooser]'))return;
	const style=doc.createElement('style');
	style.setAttribute('data-vgtk-file-chooser','');
	style.textContent=fileChooserCss;
	head.append(style);
}

const FOLDER_GLYPH='\u{1F4C1}';
const FILE_GLYPH='\u{1F4C4}';
const PLACES_ENTRIES:readonly {label:string;path:string;glyph:string}[]=[
	{label:'Home',path:'/home/user',glyph:'\u{1F3E0}'},
	{label:'Desktop',path:'/home/user/Desktop',glyph:'\u{1F5A5}'},
	{label:'Documents',path:'/home/user/Documents',glyph:FOLDER_GLYPH},
	{label:'Downloads',path:'/home/user/Downloads',glyph:FOLDER_GLYPH},
	{label:'Music',path:'/home/user/Music',glyph:FOLDER_GLYPH},
	{label:'Pictures',path:'/home/user/Pictures',glyph:FOLDER_GLYPH},
	{label:'Videos',path:'/home/user/Videos',glyph:FOLDER_GLYPH},
	{label:'File System',path:'/',glyph:'\u{1F4BD}'},
];

// the CSS font-size of gtk-font-name in pixels: points at 96 dpi, or an
// absolute "px" size as pango_font_description_from_string reads it
export function fileChooserFontPixels(font:string):number{
	const m=/(\d+(?:\.\d+)?)(px)?\s*$/.exec(font);
	const size=m?Number(m[1]):10;
	return m?.[2]?size:size*96/72;
}
export class GtkFileChooserDialog extends GtkDialog {
	private readonly pathLabel:GtkLabel;
	private readonly pathBar:GtkBox;
	private readonly sidebar:GtkBox;
	private readonly placeButtons:Array<{path:string;button:GtkButton}>=[];
	private readonly paned:GtkBox;
	private readonly listing:GtkBox;
	private readonly cancel:GtkButton;
	private readonly accept:GtkButton;
	private readonly host:FileChooserHost;
	private readonly filterList=new FilterList();
	private filterCombo?:GtkComboBoxText;
	private filterBox?:GtkBox;
	private readonly newFolderButton?:GtkButton;
	private saveWidgets?:GtkGrid;
	private locationEntry?:GtkEntry;
	private newFolderPopover?:GtkPopover;
	private newFolderEntry?:GtkEntry;
	private newFolderCreate?:GtkButton;
	private newFolderError?:GtkLabel;
	private selected?:GuestFileEntry;
	private selectedEntries:GuestFileEntry[]=[];
	private lastSelectedIndex=-1;
	private rowButtons:Array<{entry:GuestFileEntry;button:GtkButton}>=[];
	private entries:readonly GuestFileEntry[]=[];
	private listed=false;
	private folder='/';
	private generation=0;
	private readonly probes=new Map<number,Probe>();
	private responseRequested=false;
	private respondGeneration=0;
	private nameCheckGeneration=0;
	private lastFocus:'list'|'entry'|undefined;
	private frozenFilterSignal=false;
	private extraBox?:GtkBox;
	private previewBox?:GtkBox;
	constructor(properties:WidgetProperties={},host:FileChooserHost={}){
		super({title:'Select a File',action:'open',modal:true,'select-multiple':false,'do-overwrite-confirmation':false,'create-folders':true,'accept-label':null,'cancel-label':null,filter:null,...properties});
		this.host=host;
		this.element.classList.add('g-filechooser');
		ensureFileChooserStyle(this.element.ownerDocument);
		const area=this.getContentArea();
		const toolbar=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
		toolbar.addCssClass('g-filechooser-toolbar');
		const up=new GtkButton({label:'Up',visible:true});
		this.pathBar=new GtkBox({orientation:'horizontal',spacing:2,visible:true});
		this.pathBar.addCssClass('g-filechooser-pathbar');
		this.pathLabel=new GtkLabel({label:'/',visible:false,'no-show-all':true,xalign:0});
		up.connect('clicked',()=>this.requestFolder(guestPath(this.folder+'/..')));
		toolbar.packStart(up,false,false);
		toolbar.packStart(this.pathBar,true,true);
		toolbar.packStart(this.pathLabel,false,false);
		// browse_new_folder_button: a GtkMenuButton with folder-new-symbolic,
		// only built when the host can make directories
		if(host.makeDirectory){
			this.newFolderButton=new GtkButton({'tooltip-text':'Create Folder',visible:false,'no-show-all':true});
			this.newFolderButton.add(new GtkImage({'icon-name':'folder-new-symbolic','pixel-size':16,visible:true}));
			this.newFolderButton.connect('clicked',()=>this.newFolderPopoverActive());
			toolbar.packEnd(this.newFolderButton,false,false);
		}
		area.packStart(toolbar,false,true);

		// GTK 3.24 GtkFileChooserWidget paned body: Places sidebar on the left,
		// TreeView-style file list on the right.
		this.paned=new GtkBox({orientation:'horizontal',spacing:0,visible:true});
		this.paned.addCssClass('g-filechooser-paned');
		this.sidebar=new GtkBox({orientation:'vertical',spacing:0,visible:true});
		this.sidebar.addCssClass('g-filechooser-sidebar');
		for(const place of PLACES_ENTRIES){
			const btn=new GtkButton({visible:true});
			btn.addCssClass('g-filechooser-place');
			const doc=btn.element.ownerDocument;
			const iconSpan=doc.createElement('span');
			iconSpan.className='g-filechooser-row-icon';
			iconSpan.textContent=place.glyph;
			const labelSpan=doc.createElement('span');
			labelSpan.className='g-filechooser-row-name';
			labelSpan.textContent=place.label;
			btn.element.replaceChildren(iconSpan,labelSpan);
			btn.connect('clicked',()=>this.requestFolder(place.path));
			this.placeButtons.push({path:place.path,button:btn});
			this.sidebar.packStart(btn,false,true);
		}
		const rightPane=new GtkBox({orientation:'vertical',spacing:0,visible:true});
		rightPane.addCssClass('g-filechooser-right');
		const header=new GtkBox({orientation:'horizontal',spacing:0,visible:true});
		header.addCssClass('g-filechooser-header');
		const nameHead=new GtkLabel({label:'Name',xalign:0,visible:true});
		const kindHead=new GtkLabel({label:'Type',xalign:1,visible:true});
		header.packStart(nameHead,true,true);
		header.packEnd(kindHead,false,false);
		this.listing=new GtkBox({orientation:'vertical',visible:true});
		this.listing.addCssClass('g-filechooser-list');
		this.listing.element.style.overflowY='auto';
		this.listing.element.style.minHeight='0';
		rightPane.packStart(header,false,true);
		rightPane.packStart(this.listing,true,true);
		this.paned.packStart(this.sidebar,false,false);
		this.paned.packStart(rightPane,true,true);
		area.packStart(this.paned,true,true);
		const cancelLabel=this.getProperty<string|null>('cancel-label')||'Cancel';
		const acceptLabel=this.getProperty<string|null>('accept-label')||(this.isSave()?'Save':'Open');
		this.cancel=this.addButton(cancelLabel,GTK_RESPONSE_CANCEL);
		this.accept=this.addButton(acceptLabel,GTK_RESPONSE_ACCEPT);
		this.accept.setSensitive(false);
		this.setDefaultResponse(GTK_RESPONSE_ACCEPT);
		this.updateAppearance();
		// file_chooser_widget_default_size_changed: with no saved
		// window-size, find_good_size_from_style gives NUM_CHARS 60 by
		// NUM_LINES 45 times the font size in pixels (gint truncation)
		const px=fileChooserFontPixels(String(GtkSettings.getDefault().getProperty('gtk-font-name')??''));
		this.setDefaultSize(Math.trunc(px*60),Math.trunc(px*45));
	}
	private isSave():boolean{return this.getProperty('action')==='save';}
	// file_chooser_widget_selection_changed in save mode: the name entry or
	// a selected row gives gtk_file_chooser_get_uris a file
	private updateSaveSensitivity():void{
		if(this.isSave())this.accept?.setSensitive(Boolean(this.locationEntry?.getText())||Boolean(this.selected));
	}
	// gtkfilechooserdialog.c map: gtk_file_chooser_widget_initial_focus
	// focuses the location entry in save mode
	override present():void{
		super.present();
		if(this.isSave())this.locationEntry?.grabFocus();
	}
	// update_appearance: save widgets and the create folder button
	private updateAppearance():void{
		if(this.isSave())this.saveWidgetsCreate();
		else this.saveWidgetsDestroy();
		const visible=Boolean(this.getProperty('create-folders'))&&this.getProperty('action')!=='open';
		this.newFolderButton?.setVisible(visible);
		const customAccept=this.getProperty<string|null>('accept-label');
		this.accept.setLabel(customAccept||(this.isSave()?'Save':'Open'));
		const customCancel=this.getProperty<string|null>('cancel-label');
		this.cancel?.setLabel(customCancel||'Cancel');
		if(this.isSave())this.updateSaveSensitivity();
	}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if((name==='action'||name==='create-folders'||name==='accept-label'||name==='cancel-label')&&this.accept)this.updateAppearance();
	}
	setSelectMultiple(value:boolean):void{this.setProperty('select-multiple',Boolean(value));}
	getSelectMultiple():boolean{return Boolean(this.getProperty('select-multiple'));}
	// save_widgets_create
	private saveWidgetsCreate():void{
		if(this.saveWidgets)return;
		const table=new GtkGrid({visible:true,'border-width':10,'row-spacing':12,'column-spacing':12});
		const label=new GtkLabel({label:'_Name:','use-underline':true,halign:'start',valign:'center',visible:true});
		const entry=new GtkEntry({visible:true,hexpand:true});
		label.setMnemonicWidget(entry);
		table.attach(label,0,0,1,1);table.attach(entry,1,0,1,1);
		entry.input.addEventListener('focusin',()=>{this.lastFocus='entry';});
		// location_entry_changed_cb: selection-changed, and the dialog sets
		// the accept button sensitive while gtk_file_chooser_get_uris has one
		entry.connect('changed',()=>{this.updateSaveSensitivity();this.emit('selection-changed');});
		this.saveWidgets=table;this.locationEntry=entry;
		const area=this.getContentArea();
		area.packStart(table,false,false);
		area.reorderChild(table,0);
	}
	private saveWidgetsDestroy():void{
		this.saveWidgets?.destroy();
		this.saveWidgets=undefined;this.locationEntry=undefined;
	}
	// gtk_file_chooser_set_extra_widget: below the file list, above the
	// buttons. Built on first use so a chooser without one keeps its layout.
	setExtraWidget(widget:GtkWidget):void{
		if(!this.extraBox){
			this.extraBox=new GtkBox({orientation:'horizontal',visible:true});
			this.getContentArea().packStart(this.extraBox,false,true);
		}
		this.extraBox.getChildren().forEach(c=>this.extraBox!.remove(c));
		this.extraBox.packStart(widget,true,true);
	}
	// gtk_file_chooser_set_preview_widget: right of the file list, shown
	// while preview-widget-active; update-preview fires on each selection
	setPreviewWidget(widget:GtkWidget):void{
		if(!this.previewBox){
			this.previewBox=new GtkBox({orientation:'vertical',visible:false,'no-show-all':true});
			this.paned.packEnd(this.previewBox,false,false);
		}
		this.previewBox.getChildren().forEach(c=>this.previewBox!.remove(c));
		this.previewBox.packStart(widget,false,false);
	}
	setPreviewWidgetActive(active:boolean):void{this.previewBox?.setVisible(Boolean(active));}
	// gtk_file_chooser_get_preview_filename: the file under the cursor
	getPreviewFilename():string|undefined{return this.selected&&!this.selected.directory?this.selected.path:undefined;}
	getLocationEntry():GtkEntry|undefined{return this.locationEntry;}
	getNewFolderButton():GtkButton|undefined{return this.newFolderButton;}
	getFilterCombo():GtkComboBoxText|undefined{return this.filterCombo;}
	// the filter combo sits at the end of the bottom box, built on the
	// first gtk_file_chooser_add_filter and shown while filters exist
	// (show_filters)
	private ensureFilterCombo():GtkComboBoxText{
		if(this.filterCombo)return this.filterCombo;
		this.filterBox=new GtkBox({orientation:'horizontal',visible:false,'no-show-all':true});
		this.filterCombo=new GtkComboBoxText({visible:true});
		this.filterCombo.connect('changed',()=>this.filterComboChanged());
		this.filterBox.packEnd(this.filterCombo,false,false);
		this.getContentArea().packStart(this.filterBox,false,true);
		return this.filterCombo;
	}
	// gtk_file_chooser_set_current_name
	setCurrentName(name:string):void{
		if(!this.locationEntry)throw Error('gtk_file_chooser_set_current_name: action is not save');
		this.locationEntry.setText(name);
	}
	getCurrentName():string|undefined{return this.locationEntry?.getText();}
	setDoOverwriteConfirmation(value:boolean):void{this.setProperty('do-overwrite-confirmation',Boolean(value));}
	getDoOverwriteConfirmation():boolean{return Boolean(this.getProperty('do-overwrite-confirmation'));}
	setCreateFolders(value:boolean):void{this.setProperty('create-folders',Boolean(value));}
	// gtk_file_chooser_set_current_folder
	setCurrentFolder(path:string):number{return this.requestFolder(path);}
	requestFolder(path:string):number{return this.changeFolder(path,false);}
	// gtk_file_chooser_widget_update_current_folder; clear_entry empties
	// the name entry when the folder came from it
	private changeFolder(path:string,clearEntry:boolean):number{
		this.folder=guestPath(path);this.selected=undefined;this.selectedEntries=[];this.lastSelectedIndex=-1;this.pathLabel.setText(this.folder);
		this.entries=[];this.listed=false;
		if(this.isSave())this.updateSaveSensitivity();else this.accept.setSensitive(false);
		this.listing.getChildren().forEach(c=>c.destroy());this.rowButtons=[];
		if(clearEntry)this.locationEntry?.setText('');
		const generation=++this.generation;
		this.emit('folder-requested',this.folder,generation);
		return generation;
	}
	setDirectory(path:string,entries:readonly GuestFileEntry[],generation=this.generation):void{
		const probe=this.probes.get(generation);
		if(probe&&guestPath(path)===probe.path){this.probes.delete(generation);probe.resolve(entries);return;}
		if(guestPath(path)!==this.folder||generation!==this.generation)return;
		this.entries=entries.filter(entry=>guestPath(entry.path)===guestPath(this.folder+'/'+entry.name)&&!entry.name.includes('/')&&entry.name!=='.'&&entry.name!=='..');
		this.listed=true;
		this.renderListing();
	}
	// a listing request failed: a parent probe reports the GIO error
	setDirectoryError(path:string,message:string,generation=this.generation):void{
		const probe=this.probes.get(generation);
		if(probe&&guestPath(path)===probe.path){this.probes.delete(generation);probe.reject(Error(message));return;}
		if(guestPath(path)===this.folder&&generation===this.generation)this.errorMessage('The folder contents could not be displayed',message);
	}
	private updateRowSelectionStyles():void{
		const set=new Set(this.selectedEntries);
		for(const {entry,button} of this.rowButtons){
			const active=set.has(entry);
			button.element.classList.toggle('suggested-action',active);
			button.element.setAttribute('aria-selected',active?'true':'false');
		}
	}
	private refreshPathBarAndPlaces():void{
		const current=guestPath(this.folder);
		for(const item of this.placeButtons){
			item.button.element.classList.toggle('active',guestPath(item.path)===current);
		}
		this.pathBar.getChildren().forEach(c=>c.destroy());
		const parts=current.split('/').filter(Boolean);
		const segments:Array<{label:string;path:string}>=[{label:'/',path:'/'}];
		let acc='';
		for(const part of parts){
			acc+='/'+part;
			segments.push({label:part,path:acc});
		}
		segments.forEach((seg,idx)=>{
			const crumb=new GtkButton({label:seg.label,visible:true});
			crumb.addCssClass('g-filechooser-crumb');
			if(idx===segments.length-1)crumb.addCssClass('current');
			crumb.connect('clicked',()=>this.requestFolder(seg.path));
			this.pathBar.packStart(crumb,false,false);
		});
	}
	private renderListing():void{
		this.refreshPathBarAndPlaces();
		this.listing.getChildren().forEach(c=>c.destroy());this.rowButtons=[];this.selected=undefined;this.selectedEntries=[];this.lastSelectedIndex=-1;
		const foldersOnly=this.getProperty('action')==='select-folder',save=this.isSave();
		if(save)this.updateSaveSensitivity();else this.accept.setSensitive(foldersOnly);
		const filter=this.filterList.current;
		const shown=this.entries.filter(entry=>{
			if(foldersOnly&&!entry.directory)return false;
			return fileFilterAccepts(filter,entry);
		});
		shown.forEach((entry,index)=>{
			const row=new GtkButton({label:entry.name,visible:true});
			row.addCssClass('g-filechooser-row');
			const doc=row.element.ownerDocument;
			const iconSpan=doc.createElement('span');
			iconSpan.className='g-filechooser-row-icon';
			iconSpan.textContent=entry.directory?FOLDER_GLYPH:FILE_GLYPH;
			const nameSpan=doc.createElement('span');
			nameSpan.className='g-filechooser-row-name';
			nameSpan.textContent=entry.name;
			const kindSpan=doc.createElement('span');
			kindSpan.className='g-filechooser-row-kind';
			kindSpan.textContent=entry.directory?'Folder':'File';
			row.element.replaceChildren(iconSpan,nameSpan,kindSpan);
			let lastClickModifiers={ctrl:false,shift:false};
			row.element.addEventListener('click',ev=>{lastClickModifiers={ctrl:ev.ctrlKey||ev.metaKey,shift:ev.shiftKey};},true);
			row.connect('clicked',()=>{
				const multiple=this.getSelectMultiple()&&!save;
				if(multiple&&lastClickModifiers.ctrl){
					const idx=this.selectedEntries.indexOf(entry);
					if(idx>=0)this.selectedEntries.splice(idx,1);
					else this.selectedEntries.push(entry);
					this.lastSelectedIndex=index;
				}else if(multiple&&lastClickModifiers.shift&&this.lastSelectedIndex>=0){
					const start=Math.min(this.lastSelectedIndex,index);
					const end=Math.max(this.lastSelectedIndex,index);
					const next=new Set(this.selectedEntries);
					for(let i=start;i<=end;i++)next.add(shown[i]);
					this.selectedEntries=[...next];
				}else{
					this.selectedEntries=[entry];
					this.lastSelectedIndex=index;
				}
				this.selected=this.selectedEntries[this.selectedEntries.length-1];
				this.lastFocus='list';
				this.updateRowSelectionStyles();
				if(!save){
					if(foldersOnly)this.accept.setSensitive(true);
					else this.accept.setSensitive(this.selectedEntries.some(e=>!e.directory));
				}
				// update_chooser_entry: a file's name goes into the save
				// entry, a folder's does not
				if(save&&!entry.directory)this.locationEntry?.setText(entry.name);
				this.emit('selection-changed');
				if(this.previewBox)this.emit('update-preview');
			});
			row.element.addEventListener('dblclick',()=>{
				this.lastFocus='list';
				if(entry.directory)this.requestFolder(entry.path);
				else if(!foldersOnly){this.selected=entry;this.selectedEntries=[entry];this.updateRowSelectionStyles();if(save)this.locationEntry?.setText(entry.name);this.response(GTK_RESPONSE_ACCEPT);}
			});
			this.rowButtons.push({entry,button:row});
			this.listing.packStart(row,false,true);
		});
	}
	getCurrentFolder():string{return this.folder;}
	getFilename():string|undefined{
		if(this.getProperty('action')==='select-folder')return this.selected?.directory?this.selected.path:this.folder;
		if(this.isSave()){
			// gtk_file_chooser_widget_get_files: the file list when it had
			// focus last, otherwise the save entry
			if(this.lastFocus==='list'&&this.selected&&!this.selected.directory)return this.selected.path;
			return this.checkSaveEntry().file;
		}
		return this.selected&&!this.selected.directory?this.selected.path:undefined;
	}
	getFilenames():string[]{
		if(this.getSelectMultiple()&&!this.isSave()){
			if(this.getProperty('action')==='select-folder'){
				const dirs=this.selectedEntries.filter(e=>e.directory).map(e=>e.path);
				return dirs.length?dirs:[this.folder];
			}
			return this.selectedEntries.filter(e=>!e.directory).map(e=>e.path);
		}
		const single=this.getFilename();
		return single?[single]:[];
	}
	getUri():string|undefined{const path=this.getFilename();return path?'file://'+path.split('/').map(encodeURIComponent).join('/'):undefined;}
	// check_save_entry: the entry's folder is the current folder unless the
	// text names one; the file part is stripped of surrounding whitespace
	private checkSaveEntry():{empty:boolean;folder:string;filePart:string;file?:string}{
		const text=this.locationEntry?.getText()??'';
		if(!text)return {empty:true,folder:this.folder,filePart:''};
		const slash=text.lastIndexOf('/');
		const folderText=slash<0?'':text.slice(0,slash+1);
		const folder=guestPath(folderText.startsWith('/')?folderText||'/':this.folder+'/'+folderText);
		const filePart=text.slice(slash+1).trim();
		if(!filePart)return {empty:false,folder,filePart:'',file:folder};
		return {empty:false,folder,filePart,file:guestPath(folder+'/'+filePart)};
	}
	// the GFileInfo of a path: the host's query, else the parent listing
	private async fileInfo(path:string):Promise<GuestFileEntry|null>{
		if(path==='/')return {name:'/',path:'/',directory:true,size:0,mtime:null};
		if(this.host.queryInfo)return this.host.queryInfo(path);
		const parent=dirname(path),name=basename(path);
		const entries=parent===this.folder&&this.listed?this.entries:await this.probeFolder(parent);
		return entries.find(e=>e.name===name)??null;
	}
	// probe ids are negative so a probe never invalidates the generation
	// of the listing on display
	private probeFolder(path:string):Promise<readonly GuestFileEntry[]>{
		return new Promise((resolve,reject)=>{
			const id=--this.probeSerial;
			this.probes.set(id,{path,resolve,reject});
			this.emit('folder-requested',path,id);
		});
	}
	private probeSerial=0;
	override response(id:number):void{
		const requested=this.responseRequested;
		this.responseRequested=false;
		// response_cb runs before the caller's handlers and stops emission
		if(isStockAcceptResponseId(id)&&!requested&&!this.shouldRespond())return;
		super.response(id);
	}
	// file_chooser_widget_response_requested
	private requestResponse():void{
		this.responseRequested=true;
		this.response(GTK_RESPONSE_ACCEPT);
		this.responseRequested=false;
	}
	// gtk_file_chooser_widget_should_respond. Open and select-folder keep
	// vgtk's listing semantics, where Open is sensitive only for a valid
	// selection.
	private shouldRespond():boolean{
		if(!this.isSave())return true;
		if(this.lastFocus==='list'&&this.selected){
			if(this.selected.directory){this.requestFolder(this.selected.path);return false;}
			return this.shouldRespondAfterConfirmOverwrite(this.selected.name,this.folder);
		}
		const check=this.checkSaveEntry();
		if(check.empty){this.locationEntry?.grabFocus();return false;}
		if(!check.filePart){this.changeFolder(check.folder,true);return false;}
		const file=check.file!,token=++this.respondGeneration;
		// file_exists_get_info_cb, then name_entry_get_parent_info_cb
		void (async()=>{
			// file_exists_get_info_cb treats any error as a missing file and
			// leaves the diagnosis to the parent check
			let info:GuestFileEntry|null;
			try{info=await this.fileInfo(file);}
			catch{info=null;}
			if(token!==this.respondGeneration)return;
			if(info?.directory){this.changeFolder(file,true);return;}
			let parent:GuestFileEntry|null;
			try{parent=await this.fileInfo(check.folder);}
			catch(error){if(token===this.respondGeneration)this.errorMessage('The folder contents could not be displayed',errorText(error));return;}
			if(token!==this.respondGeneration)return;
			if(!parent){this.errorMessage('The folder contents could not be displayed','Error getting information for \u201c'+check.folder+'\u201d: No such file or directory');return;}
			if(!parent.directory){
				this.errorMessage('Cannot create a file under file://'+check.folder.split('/').map(encodeURIComponent).join('/')+' as it is not a folder','You need to choose a valid filename.');
				return;
			}
			if(info&&!info.directory){if(this.shouldRespondAfterConfirmOverwrite(check.filePart,check.folder))this.requestResponse();}
			else this.requestResponse();
		})();
		return false;
	}
	// should_respond_after_confirm_overwrite
	private shouldRespondAfterConfirmOverwrite(filePart:string,parent:string):boolean{
		if(!this.getProperty('do-overwrite-confirmation'))return true;
		const conf=this.emit('confirm-overwrite');
		if(conf===GTK_FILE_CHOOSER_CONFIRMATION_ACCEPT_FILENAME)return true;
		if(conf===GTK_FILE_CHOOSER_CONFIRMATION_SELECT_AGAIN)return false;
		// GTK_FILE_CHOOSER_CONFIRMATION_CONFIRM: the parent's display name,
		// then the question dialog
		const token=++this.respondGeneration;
		void this.confirmDialogShouldAcceptFilename(filePart,basename(parent)).then(accept=>{
			if(accept&&token===this.respondGeneration)this.requestResponse();
		});
		return false;
	}
	private mountMessage(dialog:GtkMessageDialog):Promise<number>{
		const mount=this.host.mount;
		if(!mount){dialog.destroy();return Promise.reject(Error('GtkFileChooserDialog needs FileChooserHost.mount for its message dialogs'));}
		return new Promise(resolve=>{
			let release:(()=>void)|void,done=false;
			const finish=(response:number)=>{if(done)return;done=true;release?.();dialog.destroy();resolve(response);};
			dialog.connect('response',(_d,response:number)=>finish(Number(response)));
			dialog.connect('destroy',()=>finish(-4));
			release=mount(dialog);
			dialog.present();
		});
	}
	// confirm_dialog_should_accept_filename
	confirmDialogShouldAcceptFilename(filePart:string,folderDisplayName:string):Promise<boolean>{
		const dialog=new GtkMessageDialog({'message-type':'question',buttons:'none',modal:true,'destroy-with-parent':true,'transient-for':this,
			text:'A file named \u201c'+filePart+'\u201d already exists.  Do you want to replace it?',
			'secondary-text':'The file already exists in \u201c'+folderDisplayName+'\u201d.  Replacing it will overwrite its contents.'});
		dialog.addButton('Cancel',GTK_RESPONSE_CANCEL);
		dialog.addButton('Replace',GTK_RESPONSE_ACCEPT);
		dialog.setAlternativeButtonOrder(GTK_RESPONSE_ACCEPT,GTK_RESPONSE_CANCEL,-1);
		dialog.setDefaultResponse(GTK_RESPONSE_ACCEPT);
		this.emit('confirm-dialog',dialog);
		return this.mountMessage(dialog).then(response=>response===GTK_RESPONSE_ACCEPT,error=>{console.error(error);return false;});
	}
	// error_message
	private errorMessage(msg:string,detail:string):void{
		const dialog=new GtkMessageDialog({'message-type':'error',buttons:'ok',modal:true,'destroy-with-parent':true,'transient-for':this,text:msg,'secondary-text':detail});
		this.emit('error-dialog',dialog);
		void this.mountMessage(dialog).catch(error=>console.error(msg+': '+detail,error));
	}
	// new_folder_popover_active
	private newFolderPopoverActive():void{
		if(!this.newFolderPopover){
			const popover=new GtkPopover({'relative-to':this.newFolderButton!});
			const grid=new GtkGrid({visible:true,'margin-top':10,'margin-bottom':10,'margin-start':10,'margin-end':10,'column-spacing':6,'row-spacing':6});
			const title=new GtkLabel({label:'Folder Name',halign:'start',visible:true});
			const entry=new GtkEntry({visible:true,'width-chars':25,hexpand:true});
			title.setMnemonicWidget(entry);
			const create=new GtkButton({label:'Create',visible:true,sensitive:false});
			create.addCssClass('suggested-action');
			const error=new GtkLabel({label:'',halign:'start',visible:true});
			grid.attach(title,0,0,2,1);grid.attach(entry,0,1,1,1);grid.attach(create,1,1,1,1);grid.attach(error,0,2,2,1);
			popover.add(grid);
			entry.connect('changed',()=>this.newFolderNameChanged());
			entry.connect('activate',()=>{if(create.getProperty('sensitive'))void this.newFolderCreateClicked();});
			create.connect('clicked',()=>void this.newFolderCreateClicked());
			this.newFolderPopover=popover;this.newFolderEntry=entry;this.newFolderCreate=create;this.newFolderError=error;
		}
		this.newFolderEntry!.setText('');
		this.newFolderCreate!.setSensitive(false);
		this.newFolderError!.setText('');
		this.newFolderPopover!.popup();
		this.newFolderEntry!.grabFocus();
	}
	getNewFolderWidgets():{entry:GtkEntry;create:GtkButton;error:GtkLabel}|undefined{
		return this.newFolderEntry&&{entry:this.newFolderEntry,create:this.newFolderCreate!,error:this.newFolderError!};
	}
	// new_folder_name_changed / check_valid_child_name for a folder
	private newFolderNameChanged():void{
		const name=this.newFolderEntry!.getText(),error=this.newFolderError!,button=this.newFolderCreate!;
		button.setSensitive(false);
		const token=++this.nameCheckGeneration;
		if(name==='')error.setText('');
		else if(name==='.')error.setText('A folder cannot be called \u201c.\u201d');
		else if(name==='..')error.setText('A folder cannot be called \u201c..\u201d');
		else if(name.includes('/'))error.setText('Folder names cannot contain \u201c/\u201d');
		else{
			error.setText('');
			if(/^[\t\n\v\f\r ]/.test(name))error.setText('Folder names should not begin with a space');
			else if(/[\t\n\v\f\r ]$/.test(name))error.setText('Folder names should not end with a space');
			else if(name.startsWith('.'))error.setText('Folder names starting with a \u201c.\u201d are hidden');
			// name_exists_get_info_cb
			void this.fileInfo(guestPath(this.folder+'/'+name)).then(info=>{
				if(token!==this.nameCheckGeneration)return;
				if(info){button.setSensitive(false);error.setText(info.directory?'A folder with that name already exists':'A file with that name already exists');}
				else button.setSensitive(true);
			},()=>{if(token===this.nameCheckGeneration)button.setSensitive(true);});
		}
	}
	// new_folder_create_clicked
	private async newFolderCreateClicked():Promise<void>{
		const name=this.newFolderEntry!.getText(),path=guestPath(this.folder+'/'+name);
		this.newFolderPopover!.popdown();
		try{await this.host.makeDirectory!(path);}
		catch(error){this.errorMessage('The folder could not be created',errorText(error));return;}
		this.changeFolder(path,false);
	}
	// gtk_file_chooser_add_filter
	addFilter(filter:GtkFileFilter):void{
		if(!this.filterList.add(filter))return;
		this.ensureFilterCombo().appendText(filter.getName()??'Untitled filter');
		if(!this.filterList.filters.includes(this.filterList.current!))this.setCurrentFilter(filter);
		this.filterBox!.setVisible(true);
	}
	// gtk_file_chooser_remove_filter
	removeFilter(filter:GtkFileFilter):void{
		const index=this.filterList.remove(filter);
		if(index<0)return;
		if(filter===this.filterList.current)this.setCurrentFilter(this.filterList.filters[0]??null);
		this.frozenFilterSignal=true;
		try{
			const active=this.filterList.current?this.filterList.filters.indexOf(this.filterList.current):-1;
			const combo=this.ensureFilterCombo();
			combo.removeAll();
			for(const f of this.filterList.filters)combo.appendText(f.getName()??'Untitled filter');
			combo.setProperty('active',active);
		}finally{this.frozenFilterSignal=false;}
		if(!this.filterList.filters.length)this.filterBox!.setVisible(false);
	}
	listFilters():GtkFileFilter[]{return [...this.filterList.filters];}
	setFilter(filter:GtkFileFilter|null):void{this.setCurrentFilter(filter);}
	getFilter():GtkFileFilter|null{return this.filterList.current;}
	// set_current_filter
	private setCurrentFilter(filter:GtkFileFilter|null):void{
		const list=this.filterList;
		if(list.current===filter)return;
		const index=filter?list.filters.indexOf(filter):-1;
		if(list.filters.length&&filter&&index<0)return;
		list.current=filter;
		if(list.filters.length){
			this.frozenFilterSignal=true;
			try{this.ensureFilterCombo().setProperty('active',index);}finally{this.frozenFilterSignal=false;}
		}
		if(this.listed)this.renderListing();
		this.notify('filter');
	}
	// filter_combo_changed
	private filterComboChanged():void{
		if(this.frozenFilterSignal)return;
		const index=this.filterCombo!.getProperty<number>('active');
		this.setCurrentFilter(this.filterList.filters[index]??null);
	}
	override destroy():void{
		for(const probe of this.probes.values())probe.reject(Error('GtkFileChooserDialog destroyed'));
		this.probes.clear();
		this.newFolderPopover?.destroy();
		super.destroy();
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
