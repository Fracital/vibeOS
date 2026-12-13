// GTK chooser interaction on vgtk. Directory contents and font metadata come
// from the guest worker; never use the browser's local file or font picker.
// Save mode, overwrite confirmation, folder creation and filters follow
// GTK 3.24 gtk/gtkfilechooserwidget.c, gtkfilechooserdialog.c and
// gtkfilefilter.c (/home/dev/src/xfce-demo/upstream/gtk3), LGPL-2.1-or-later.
// File information that GTK reads through GFile (existence, type) comes
// from FileChooserHost.queryInfo when the owner supplies it, otherwise from
// the worker listing of the parent folder (requestFolder/setDirectory).
// Not ported: recent and search modes, location-entry completion, "~"
// expansion, gtk_file_filter_add_custom and the FILENAME/URI filter flags.
import type { FontFamily, GuestFileEntry } from '../platform/choosers';
import { guestPath, guessMimeTypeFromName } from '../platform/choosers';
import { GObject } from '../object';
import { GtkDialog, GtkMessageDialog } from './window';
import { GtkButton } from './button';
import { GtkImage } from './image';
import { GtkLabel } from './label';
import { GtkBox } from './box';
import { GtkEntry } from './entry';
import { GtkGrid } from './grid';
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
	private tooltip:string|null=null;
	constructor(properties:Record<string,unknown>={}){super({name:null,...properties});}
	setName(name:string|null):void{this.setProperty('name',name);}
	getName():string|null{return this.getProperty<string|null>('name')??null;}
	setTooltip(tooltip:string|null):void{this.tooltip=tooltip;}
	getTooltip():string|null{return this.tooltip;}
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
	// Translate GTK filter rules into a browser <input type="file" accept="..."> value.
	toAcceptAttribute():string{
		const tokens=new Set<string>();
		for(const rule of this.rules){
			if(rule.type==='pattern'){
				const p=rule.pattern.trim();
				if(p==='*'||p==='*.*')return '';
				if(p.startsWith('*.')){
					const suffix=p.slice(2);
					if(suffix&&!/[*?[\]/\\]/.test(suffix))tokens.add('.'+suffix.toLowerCase());
				}
			}else if(rule.type==='mime'){
				const m=rule.mimeType.trim().toLowerCase();
				if(m==='*/*'||m==='*')return '';
				if(m.includes('/'))tokens.add(m);
			}else if(rule.type==='pixbuf'){
				for(const fmt of rule.formats){
					for(const mime of fmt.mimeTypes)if(mime)tokens.add(mime.toLowerCase());
					for(const ext of fmt.extensions)if(ext)tokens.add('.'+ext.replace(/^\./,'').toLowerCase());
				}
			}
		}
		return [...tokens].join(',');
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
	private readonly shortcutFolders:string[]=[];
	private readonly iconWidget:GtkImage;
	private readonly captionLabel:GtkLabel;
	private readonly arrowEl:HTMLSpanElement;
	constructor(properties:WidgetProperties={}){
		super({title:'Select a File',action:'open',filename:'',...properties});
		this.element.classList.add('g-filechooserbutton');
		ensureFileChooserStyle(this.element.ownerDocument);
		const row=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
		Object.assign(row.element.style,{width:'100%',alignItems:'center',minWidth:'0'});
		const folderMode=this.getProperty<string>('action')==='select-folder';
		this.iconWidget=new GtkImage({'icon-name':folderMode?'folder':'document-open','pixel-size':16,visible:true});
		this.iconWidget.element.style.flex='0 0 auto';
		this.captionLabel=new GtkLabel({label:'(None)',xalign:0,hexpand:true,ellipsize:'end',visible:true});
		Object.assign(this.captionLabel.element.style,{flex:'1 1 auto',minWidth:'0',textAlign:'left',justifyContent:'flex-start'});
		this.arrowEl=this.element.ownerDocument.createElement('span');
		this.arrowEl.className='g-filechooserbutton-arrow';
		this.arrowEl.setAttribute('aria-hidden','true');
		row.packStart(this.iconWidget,false,false,0);
		row.packStart(this.captionLabel,true,true,0);
		row.element.append(this.arrowEl);
		this.add(row);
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
	// gtk_file_chooser_add_shortcut_folder / remove_shortcut_folder / list_shortcut_folders
	addShortcutFolder(folder:string):boolean{
		const normalized=normalizeShortcutFolder(folder);
		if(!normalized||this.shortcutFolders.includes(normalized))return false;
		this.shortcutFolders.push(normalized);
		return true;
	}
	removeShortcutFolder(folder:string):boolean{
		const normalized=normalizeShortcutFolder(folder);
		if(!normalized)return false;
		const index=this.shortcutFolders.indexOf(normalized);
		if(index<0)return false;
		this.shortcutFolders.splice(index,1);
		return true;
	}
	listShortcutFolders():string[]{return [...this.shortcutFolders];}
	// the dialog GtkFileChooserButton opens shares its filters and shortcuts:
	// the dialog lists them and a filter chosen there becomes the button's filter
	attachDialog(dialog:GtkFileChooserDialog):void{
		for(const filter of this.filterList.filters)dialog.addFilter(filter);
		dialog.setFilter(this.filterList.current);
		for(const folder of this.shortcutFolders)dialog.addShortcutFolder(folder);
		dialog.connect('notify::filter',()=>this.setFilter(dialog.getFilter()));
	}
	private updateFile():void{
		const path=this.getFilename();
		const text=path?path.split('/').filter(Boolean).pop()??'/':'(None)';
		const folderMode=this.getProperty<string>('action')==='select-folder';
		this.iconWidget.setFromIconName(folderMode?'folder':(path?'text-x-generic':'document-open'),16);
		this.captionLabel.setText(text);
		this.element.setAttribute('aria-label',text);
	}
	getLabel():string{return this.captionLabel.getText();}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(name==='filename'||name==='action')this.updateFile();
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
	// Writes uploaded local file bytes into the guest filesystem; when
	// provided, open/select-folder dialogs show an Upload button next to Open.
	writeFile?(path:string,data:Uint8Array):Promise<void>;
}
interface Probe {path:string;resolve:(entries:readonly GuestFileEntry[])=>void;reject:(error:Error)=>void}
const basename=(path:string)=>path==='/'?'/':path.split('/').filter(Boolean).pop()??'/';
const dirname=(path:string)=>guestPath(path+'/..');
function normalizeShortcutFolder(folder:string):string|null{
	if(typeof folder!=='string')return null;
	const trimmed=folder.trim();
	if(!trimmed||!trimmed.startsWith('/'))return null;
	return guestPath(trimmed);
}
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error);
function formatFilterDisplayName(rawName:string):string{
	const trimmed=rawName.trim()||'Untitled filter';
	if(trimmed.length<=40)return trimmed;
	const open=trimmed.indexOf('(');
	const close=trimmed.lastIndexOf(')');
	if(open>0&&close>open){
		const prefix=trimmed.slice(0,open).trim();
		const parts=trimmed.slice(open+1,close).split(',').map(s=>s.trim()).filter(Boolean);
		if(parts.length>4){
			const shortened=`${prefix} (${parts.slice(0,3).join(', ')}, ...)`;
			if(shortened.length<=40)return shortened;
		}
	}
	return trimmed.slice(0,37).trimEnd()+'...';
}

const fileChooserCss=`
.g-filechooserbutton:not([hidden]) {
	justify-content: flex-start !important;
	text-align: left !important;
}
.g-filechooserbutton-arrow {
	flex: 0 0 auto;
	width: 10px;
	height: 10px;
	margin-left: auto;
	opacity: 0.85;
	background-color: currentColor;
	-webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round' d='M2.5 4.25L6 7.75L9.5 4.25'/%3E%3C/svg%3E") center / contain no-repeat;
	mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round' d='M2.5 4.25L6 7.75L9.5 4.25'/%3E%3C/svg%3E") center / contain no-repeat;
}
.g-filechooser:not([hidden]) {
	--g-fc-bg: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #383c4a));
	--g-fc-base: var(--vgtk-color-theme_base_color, var(--gtk-base, #2f343f));
	--g-fc-fg: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #d3dae3));
	--g-fc-text: var(--vgtk-color-theme_text_color, var(--gtk-text, var(--g-fc-fg)));
	--g-fc-borders: var(--vgtk-color-borders, var(--gtk-borders, #2b2e39));
	--g-fc-selected-bg: var(--vgtk-color-theme_selected_bg_color, var(--gtk-selected-bg, #5294e2));
	--g-fc-selected-fg: var(--vgtk-color-theme_selected_fg_color, var(--gtk-selected-fg, #ffffff));
	--g-fc-insensitive-fg: var(--vgtk-color-insensitive_fg_color, var(--gtk-insensitive-fg, color-mix(in srgb, var(--g-fc-fg) 48%, transparent)));
	--g-fc-insensitive-bg: var(--vgtk-color-insensitive_bg_color, var(--gtk-insensitive-bg, color-mix(in srgb, var(--g-fc-bg) 92%, var(--g-fc-base))));
	--g-fc-btn-bg: var(--vgtk-color-button_bg_color, var(--gtk-button-bg, color-mix(in srgb, var(--g-fc-base) 55%, var(--g-fc-bg))));
	--g-fc-btn-hover-bg: var(--vgtk-color-button_hover_bg_color, var(--gtk-button-hover-bg, color-mix(in srgb, var(--g-fc-btn-bg) 90%, var(--g-fc-fg))));
	--g-fc-btn-active-bg: color-mix(in srgb, var(--g-fc-btn-bg) 80%, var(--g-fc-fg));
	--g-fc-btn-border: var(--gtk-button-border, var(--g-fc-borders));
	--g-fc-hover-row: color-mix(in srgb, var(--g-fc-fg) 8%, transparent);
	--g-fc-scroll-thumb: color-mix(in srgb, var(--g-fc-fg) 28%, transparent);
	display: flex !important;
	flex-direction: column !important;
	width: 100%;
	height: 100%;
	min-height: 0;
	box-sizing: border-box;
	font-family: var(--vgtk-font-family, var(--gtk-font-family, "Noto Sans", sans-serif));
	font-size: var(--vgtk-filechooser-font-size, 12px);
	line-height: 1.35;
	background-color: var(--g-fc-bg);
	color: var(--g-fc-fg);
}
.g-filechooser input,
.g-filechooser select,
.g-filechooser button {
	font: inherit;
	font-size: inherit;
}
.g-filechooser .g-entry,
.g-filechooser .g-entry input.g-entry-text,
.g-filechooser .g-combobox,
.g-filechooser .g-combobox button,
.g-filechooser .g-combobox .g-label {
	font: inherit !important;
	font-size: inherit !important;
	line-height: normal !important;
}
.g-filechooser .g-entry,
.g-filechooser input:not([type="file"]) {
	color: var(--g-fc-text) !important;
	background-color: var(--g-fc-base) !important;
	background-image: none !important;
	border: 1px solid var(--g-fc-borders) !important;
	border-radius: 3px !important;
	box-shadow: none !important;
}
.g-filechooser .g-entry:focus-within,
.g-filechooser input:not([type="file"]):focus {
	border-color: var(--g-fc-selected-bg) !important;
	outline: none !important;
}
.g-filechooser .g-entry input.g-entry-text {
	border: 0 !important;
	background: transparent !important;
	color: inherit !important;
	padding: 3px 6px !important;
}
.g-filechooser > .dialog-vbox,
.g-filechooser > .g-box,
.g-filechooser .dialog-content-area {
	flex: 1 1 auto !important;
	min-height: 0 !important;
	min-width: 0 !important;
	padding: 0 !important;
	margin: 0 !important;
	gap: 0 !important;
}
.g-filechooser .dialog-content-area {
	overflow: hidden !important;
}
.g-filechooser .g-filechooser-save-grid {
	border-bottom: 1px solid var(--g-fc-borders) !important;
	background-color: var(--g-fc-bg) !important;
}
.g-filechooser .g-filechooser-toolbar:not([hidden]) {
	display: flex !important;
	align-items: center !important;
	gap: 6px !important;
	padding: 5px 8px !important;
	border-bottom: 1px solid var(--g-fc-borders) !important;
	background-color: var(--g-fc-bg) !important;
	flex: 0 0 auto !important;
	box-sizing: border-box !important;
}
.g-filechooser .g-filechooser-tool-btn:not([hidden]) {
	display: inline-flex !important;
	align-items: center !important;
	justify-content: center !important;
	width: 24px !important;
	height: 24px !important;
	min-width: 24px !important;
	min-height: 24px !important;
	padding: 0 !important;
	margin: 0 !important;
	flex: 0 0 auto !important;
	border-radius: 3px !important;
	color: var(--g-fc-fg) !important;
	background-color: var(--g-fc-btn-bg) !important;
	background-image: none !important;
	border: 1px solid var(--g-fc-btn-border) !important;
	box-shadow: none !important;
	text-shadow: none !important;
	cursor: default !important;
}
.g-filechooser .g-filechooser-tool-btn:not([hidden]):not(:disabled):hover {
	background-color: var(--g-fc-btn-hover-bg) !important;
}
.g-filechooser .g-filechooser-tool-btn:not([hidden]):not(:disabled):active {
	background-color: var(--g-fc-btn-active-bg) !important;
}
.g-filechooser .g-filechooser-tool-btn:not([hidden]):disabled {
	color: var(--g-fc-insensitive-fg) !important;
	background-color: var(--g-fc-insensitive-bg) !important;
	border-color: var(--g-fc-borders) !important;
	opacity: 0.72 !important;
}
.g-filechooser .g-filechooser-pathbar.linked.path-bar:not([hidden]) {
	display: flex !important;
	align-items: center !important;
	flex: 1 1 auto !important;
	min-width: 0 !important;
	overflow-x: auto !important;
	overflow-y: hidden !important;
	gap: 0 !important;
	scrollbar-width: none !important;
}
.g-filechooser .g-filechooser-pathbar.linked.path-bar::-webkit-scrollbar {
	display: none !important;
}
.g-filechooser .g-filechooser-crumb:not([hidden]) {
	display: inline-flex !important;
	align-items: center !important;
	gap: 5px !important;
	min-height: 24px !important;
	height: auto !important;
	padding: 2px 8px !important;
	margin: 0 !important;
	box-sizing: border-box !important;
	font: inherit !important;
	font-size: inherit !important;
	font-weight: 400 !important;
	line-height: normal !important;
	flex: 0 0 auto !important;
	cursor: default !important;
	user-select: none !important;
	white-space: nowrap !important;
	color: var(--g-fc-fg) !important;
	background-color: var(--g-fc-btn-bg) !important;
	background-image: none !important;
	border: 1px solid var(--g-fc-btn-border) !important;
	border-radius: 0 !important;
	box-shadow: none !important;
	text-shadow: none !important;
}
.g-filechooser .g-filechooser-crumb:not(:first-child) {
	margin-left: -1px !important;
}
.g-filechooser .g-filechooser-crumb:first-child {
	border-radius: 3px 0 0 3px !important;
}
.g-filechooser .g-filechooser-crumb:last-child {
	border-radius: 0 3px 3px 0 !important;
}
.g-filechooser .g-filechooser-crumb:only-child {
	border-radius: 3px !important;
}
.g-filechooser .g-filechooser-crumb:not(.disabled):not(.current):hover {
	background-color: var(--g-fc-btn-hover-bg) !important;
	z-index: 1;
}
.g-filechooser .g-filechooser-crumb:not(.disabled):not(.current):active {
	background-color: var(--g-fc-btn-active-bg) !important;
	z-index: 1;
}
.g-filechooser .g-filechooser-crumb.chevron {
	width: 24px !important;
	padding: 0 !important;
	justify-content: center !important;
}
.g-filechooser .g-filechooser-crumb.chevron.disabled {
	color: var(--g-fc-insensitive-fg) !important;
	background-color: var(--g-fc-insensitive-bg) !important;
	border-color: var(--g-fc-borders) !important;
	opacity: 0.72 !important;
}
.g-filechooser .g-filechooser-crumb.current {
	font-weight: 500 !important;
	color: var(--g-fc-selected-fg) !important;
	background-color: var(--g-fc-selected-bg) !important;
	border-color: var(--g-fc-selected-bg) !important;
	box-shadow: none !important;
	text-shadow: none !important;
	z-index: 2;
}
.g-filechooser .g-filechooser-sym:not([hidden]) {
	width: 16px !important;
	height: 16px !important;
	flex: 0 0 16px !important;
	display: inline-flex !important;
	align-items: center !important;
	justify-content: center !important;
	color: inherit !important;
	opacity: 0.85;
	pointer-events: none !important;
}
.g-filechooser .g-filechooser-place.active .g-filechooser-sym,
.g-filechooser .g-filechooser-crumb.current .g-filechooser-sym {
	opacity: 1;
}
.g-filechooser .g-filechooser-paned:not([hidden]) {
	display: flex !important;
	flex-direction: row !important;
	flex: 1 1 auto !important;
	min-height: 0 !important;
	min-width: 0 !important;
	width: 100% !important;
	box-sizing: border-box !important;
}
.g-filechooser .g-filechooser-sidebar:not([hidden]) {
	display: flex !important;
	flex-direction: column !important;
	width: 146px !important;
	flex: 0 0 146px !important;
	min-height: 0 !important;
	overflow-y: auto !important;
	overflow-x: hidden !important;
	padding: 4px 0 !important;
	box-sizing: border-box !important;
	border-right: 1px solid var(--g-fc-borders) !important;
	background-color: var(--vgtk-color-sidebar_bg_color, var(--g-fc-base)) !important;
	scrollbar-width: thin !important;
	scrollbar-color: var(--g-fc-scroll-thumb) transparent !important;
}
.g-filechooser .g-filechooser-sidebar::-webkit-scrollbar,
.g-filechooser .g-filechooser-list::-webkit-scrollbar {
	width: 7px !important;
	height: 7px !important;
}
.g-filechooser .g-filechooser-sidebar::-webkit-scrollbar-track,
.g-filechooser .g-filechooser-list::-webkit-scrollbar-track {
	background: transparent !important;
}
.g-filechooser .g-filechooser-sidebar::-webkit-scrollbar-thumb,
.g-filechooser .g-filechooser-list::-webkit-scrollbar-thumb {
	background-color: var(--g-fc-scroll-thumb) !important;
	border-radius: 4px !important;
}
.g-filechooser .g-filechooser-place:not([hidden]) {
	display: flex !important;
	align-items: center !important;
	justify-content: flex-start !important;
	gap: 7px !important;
	width: 100% !important;
	min-height: 25px !important;
	height: auto !important;
	box-sizing: border-box !important;
	padding: 3px 10px !important;
	margin: 0 !important;
	border: 0 !important;
	border-radius: 0 !important;
	background: transparent !important;
	text-align: left !important;
	font: inherit !important;
	font-size: inherit !important;
	line-height: normal !important;
	cursor: default !important;
	user-select: none !important;
	color: var(--g-fc-fg) !important;
	flex: 0 0 auto !important;
}
.g-filechooser .g-filechooser-place:hover {
	background-color: var(--g-fc-hover-row) !important;
}
.g-filechooser .g-filechooser-place.active {
	background-color: var(--g-fc-selected-bg) !important;
	color: var(--g-fc-selected-fg) !important;
}
.g-filechooser .g-filechooser-places-sep {
	height: 1px !important;
	margin: 4px 8px !important;
	background-color: var(--g-fc-borders) !important;
	flex: 0 0 auto !important;
}
.g-filechooser .g-filechooser-right:not([hidden]) {
	display: flex !important;
	flex-direction: column !important;
	flex: 1 1 auto !important;
	min-width: 0 !important;
	min-height: 0 !important;
	overflow: hidden !important;
	background-color: var(--g-fc-base) !important;
}
.g-filechooser .g-filechooser-header:not([hidden]) {
	display: flex !important;
	align-items: stretch !important;
	width: 100% !important;
	box-sizing: border-box !important;
	font: inherit !important;
	font-size: inherit !important;
	font-weight: 500 !important;
	line-height: normal !important;
	color: var(--g-fc-fg) !important;
	border-bottom: 1px solid var(--g-fc-borders) !important;
	background-color: var(--g-fc-bg) !important;
	flex: 0 0 auto !important;
	user-select: none !important;
}
.g-filechooser .g-filechooser-col-name {
	flex: 1 1 auto !important;
	min-width: 120px !important;
	box-sizing: border-box !important;
	padding: 4px 10px !important;
	text-align: left !important;
	border-right: 1px solid var(--g-fc-borders) !important;
	overflow: hidden !important;
	text-overflow: ellipsis !important;
	white-space: nowrap !important;
}
.g-filechooser .g-filechooser-col-size {
	flex: 0 0 76px !important;
	width: 76px !important;
	box-sizing: border-box !important;
	padding: 4px 8px !important;
	text-align: left !important;
	border-right: 1px solid var(--g-fc-borders) !important;
	white-space: nowrap !important;
	overflow: hidden !important;
	text-overflow: ellipsis !important;
}
.g-filechooser .g-filechooser-col-type {
	flex: 0 0 86px !important;
	width: 86px !important;
	box-sizing: border-box !important;
	padding: 4px 8px !important;
	text-align: left !important;
	border-right: 1px solid var(--g-fc-borders) !important;
	white-space: nowrap !important;
	overflow: hidden !important;
	text-overflow: ellipsis !important;
}
.g-filechooser .g-filechooser-col-modified {
	flex: 0 0 110px !important;
	width: 110px !important;
	box-sizing: border-box !important;
	padding: 4px 10px 4px 8px !important;
	text-align: left !important;
	white-space: nowrap !important;
	overflow: hidden !important;
	text-overflow: ellipsis !important;
}
.g-filechooser .g-filechooser-list:not([hidden]) {
	display: flex !important;
	flex-direction: column !important;
	flex: 1 1 auto !important;
	min-height: 0 !important;
	width: 100% !important;
	overflow-y: auto !important;
	overflow-x: hidden !important;
	padding: 2px 0 !important;
	gap: 0 !important;
	box-sizing: border-box !important;
	background-color: var(--g-fc-base) !important;
	scrollbar-width: thin !important;
	scrollbar-color: var(--g-fc-scroll-thumb) transparent !important;
}
.g-filechooser .g-filechooser-row:not([hidden]) {
	display: flex !important;
	align-items: center !important;
	width: 100% !important;
	min-height: 24px !important;
	height: auto !important;
	box-sizing: border-box !important;
	padding: 1px 0 !important;
	margin: 0 !important;
	border: 0 !important;
	border-radius: 0 !important;
	background: transparent !important;
	font: inherit !important;
	font-size: inherit !important;
	font-weight: 400 !important;
	line-height: normal !important;
	color: var(--g-fc-text) !important;
	cursor: default !important;
	user-select: none !important;
	flex: 0 0 auto !important;
}
.g-filechooser .g-filechooser-row:hover {
	background-color: var(--g-fc-hover-row) !important;
}
.g-filechooser .g-filechooser-row.insensitive {
	opacity: 0.45 !important;
}
.g-filechooser .g-filechooser-row.insensitive:hover {
	background-color: transparent !important;
}
.g-filechooser .g-filechooser-row[aria-selected="true"] {
	background-color: var(--g-fc-selected-bg) !important;
	color: var(--g-fc-selected-fg) !important;
}
.g-filechooser .g-filechooser-row-name-cell:not([hidden]) {
	display: flex !important;
	align-items: center !important;
	gap: 7px !important;
	flex: 1 1 auto !important;
	min-width: 120px !important;
	box-sizing: border-box !important;
	padding: 0 8px 0 10px !important;
	overflow: hidden !important;
}
.g-filechooser .g-filechooser-icon:not([hidden]) {
	width: 16px !important;
	height: 16px !important;
	flex: 0 0 16px !important;
	display: block !important;
	object-fit: contain !important;
	pointer-events: none !important;
}
.g-filechooser .g-filechooser-row-btn {
	all: unset !important;
	display: block !important;
	flex: 1 1 auto !important;
	min-width: 0 !important;
	padding: 2px 0 !important;
	overflow: hidden !important;
	text-overflow: ellipsis !important;
	white-space: nowrap !important;
	text-align: left !important;
	font: inherit !important;
	font-size: inherit !important;
	line-height: 1.3 !important;
	color: inherit !important;
	cursor: default !important;
}
.g-filechooser .g-filechooser-row-name {
	flex: 1 1 auto !important;
	min-width: 0 !important;
	padding: 1px 0 !important;
	overflow: hidden !important;
	text-overflow: ellipsis !important;
	white-space: nowrap !important;
	text-align: left !important;
	line-height: 1.3 !important;
}
.g-filechooser .g-filechooser-row-size {
	flex: 0 0 76px !important;
	width: 76px !important;
	box-sizing: border-box !important;
	padding: 2px 8px !important;
	text-align: left !important;
	font: inherit !important;
	font-size: inherit !important;
	line-height: 1.3 !important;
	opacity: 0.78;
	white-space: nowrap !important;
	overflow: hidden !important;
	text-overflow: ellipsis !important;
}
.g-filechooser .g-filechooser-row-type {
	flex: 0 0 86px !important;
	width: 86px !important;
	box-sizing: border-box !important;
	padding: 2px 8px !important;
	text-align: left !important;
	font: inherit !important;
	font-size: inherit !important;
	line-height: 1.3 !important;
	opacity: 0.78;
	white-space: nowrap !important;
	overflow: hidden !important;
	text-overflow: ellipsis !important;
}
.g-filechooser .g-filechooser-row-modified {
	flex: 0 0 110px !important;
	width: 110px !important;
	box-sizing: border-box !important;
	padding: 2px 10px 2px 8px !important;
	text-align: left !important;
	font: inherit !important;
	font-size: inherit !important;
	line-height: 1.3 !important;
	opacity: 0.78;
	white-space: nowrap !important;
	overflow: hidden !important;
	text-overflow: ellipsis !important;
}
.g-filechooser .g-filechooser-row[aria-selected="true"] .g-filechooser-row-size,
.g-filechooser .g-filechooser-row[aria-selected="true"] .g-filechooser-row-type,
.g-filechooser .g-filechooser-row[aria-selected="true"] .g-filechooser-row-modified {
	opacity: 0.95;
}
.g-filechooser .g-filechooser-status:not([hidden]) {
	display: flex !important;
	align-items: center !important;
	padding: 4px 10px !important;
	box-sizing: border-box !important;
	flex: 0 0 auto !important;
	font: inherit !important;
	font-size: inherit !important;
	line-height: 1.3 !important;
	color: var(--g-fc-fg) !important;
	background-color: var(--g-fc-hover-row) !important;
	border-top: 1px solid var(--g-fc-borders) !important;
}
.g-filechooser .g-filechooser-status.error {
	color: #ffffff !important;
	background-color: #c0392b !important;
}
.g-filechooser .g-filechooser-footer {
	display: flex !important;
	flex-direction: row !important;
	align-items: center !important;
	justify-content: space-between !important;
	gap: 8px !important;
	padding: 8px 12px !important;
	flex: 0 0 auto !important;
	min-width: 0 !important;
	box-sizing: border-box !important;
	border-top: 1px solid var(--g-fc-borders) !important;
	background-color: var(--g-fc-bg) !important;
}
.g-filechooser .g-filechooser-filterbar:not([hidden]) {
	display: flex !important;
	align-items: center !important;
	justify-content: flex-start !important;
	flex: 0 1 auto !important;
	min-width: 0 !important;
	max-width: 220px !important;
	padding: 0 !important;
	margin: 0 !important;
	box-sizing: border-box !important;
}
.g-filechooser .g-filechooser-filterbar .g-combobox,
.g-filechooser .g-filechooser-filterbar select {
	max-width: 220px !important;
	min-width: 120px !important;
	width: auto !important;
	overflow: hidden !important;
	text-overflow: ellipsis !important;
	white-space: nowrap !important;
	box-sizing: border-box !important;
}
.g-filechooser .g-filechooser-filterbar select {
	min-height: 26px !important;
	padding: 3px 8px !important;
	color: var(--g-fc-fg) !important;
	background-color: var(--g-fc-btn-bg) !important;
	background-image: none !important;
	border: 1px solid var(--g-fc-btn-border) !important;
	border-radius: 3px !important;
	box-shadow: none !important;
	text-shadow: none !important;
}
.g-filechooser .g-filechooser-filterbar select:not(:disabled):hover {
	background-color: var(--g-fc-btn-hover-bg) !important;
}
.g-filechooser .g-combobox button.g-button.combo {
	display: inline-flex !important;
	align-items: center !important;
	gap: 4px !important;
	min-height: 26px !important;
	max-width: 220px !important;
	min-width: 120px !important;
	width: auto !important;
	padding: 2px 8px !important;
	margin: 0 !important;
	box-sizing: border-box !important;
	overflow: hidden !important;
	text-overflow: ellipsis !important;
	white-space: nowrap !important;
	color: var(--g-fc-fg) !important;
	background-color: var(--g-fc-btn-bg) !important;
	background-image: none !important;
	border: 1px solid var(--g-fc-btn-border) !important;
	border-radius: 3px !important;
	box-shadow: none !important;
	text-shadow: none !important;
	outline: none !important;
	cursor: default !important;
}
.g-filechooser .g-combobox button.g-button.combo:not(:disabled):hover {
	background-color: var(--g-fc-btn-hover-bg) !important;
}
.g-filechooser .g-combobox button.g-button.combo:not(:disabled):active {
	background-color: var(--g-fc-btn-active-bg) !important;
}
.g-filechooser .g-combobox button.g-button.combo:disabled {
	color: var(--g-fc-insensitive-fg) !important;
	background-color: var(--g-fc-insensitive-bg) !important;
	border-color: var(--g-fc-borders) !important;
	opacity: 0.72 !important;
}
.g-filechooser .g-combobox .g-cellview {
	color: inherit !important;
	overflow: hidden !important;
}
.g-filechooser .g-combobox .g-arrow {
	width: 12px !important;
	height: 12px !important;
	margin-left: 4px !important;
	align-self: center !important;
	top: 0 !important;
	opacity: 0.85;
	background-color: currentColor !important;
	-webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round' d='M2.5 4.25L6 7.75L9.5 4.25'/%3E%3C/svg%3E") center / contain no-repeat !important;
	mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round' d='M2.5 4.25L6 7.75L9.5 4.25'/%3E%3C/svg%3E") center / contain no-repeat !important;
}
.g-filechooser .dialog-action-area {
	display: flex !important;
	align-items: center !important;
	justify-content: flex-end !important;
	margin-left: auto !important;
	padding: 0 !important;
	gap: 6px !important;
	flex: 0 0 auto !important;
	box-sizing: border-box !important;
}
.g-filechooser .dialog-action-area button.g-button {
	display: inline-flex !important;
	align-items: center !important;
	justify-content: center !important;
	font: inherit !important;
	font-size: inherit !important;
	line-height: normal !important;
	min-height: 26px !important;
	padding: 3px 14px !important;
	box-sizing: border-box !important;
	white-space: nowrap !important;
	color: var(--g-fc-fg) !important;
	background-color: var(--g-fc-btn-bg) !important;
	background-image: none !important;
	border: 1px solid var(--g-fc-btn-border) !important;
	border-radius: 3px !important;
	box-shadow: none !important;
	text-shadow: none !important;
	outline: none !important;
	cursor: default !important;
}
.g-filechooser .dialog-action-area button.g-button:not(:disabled):hover {
	background-color: var(--g-fc-btn-hover-bg) !important;
}
.g-filechooser .dialog-action-area button.g-button:not(:disabled):active {
	background-color: var(--g-fc-selected-bg) !important;
	color: var(--g-fc-selected-fg) !important;
	border-color: var(--g-fc-selected-bg) !important;
}
.g-filechooser .dialog-action-area button.g-button:disabled {
	color: var(--g-fc-insensitive-fg) !important;
	background-color: var(--g-fc-insensitive-bg) !important;
	background-image: none !important;
	border-color: var(--g-fc-borders) !important;
	text-shadow: none !important;
	opacity: 0.72 !important;
}
.g-filechooser .dialog-action-area button.g-button .g-label {
	font: inherit !important;
	font-size: inherit !important;
	line-height: normal !important;
	color: inherit !important;
}
.g-filechooser .dialog-action-area button.suggested-action:not(:disabled) {
	background-color: var(--g-fc-selected-bg) !important;
	background-image: none !important;
	color: var(--g-fc-selected-fg) !important;
	border-color: var(--g-fc-selected-bg) !important;
	text-shadow: none !important;
}
.g-filechooser .dialog-action-area button.suggested-action:not(:disabled):hover {
	filter: brightness(1.08);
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

const HOME_DIR='/home/user';
const TANGO_PLACES='/tango/places/16/';
const TANGO_MIME='/tango/mimetypes/16/';

const SYMBOLIC_SVG:Readonly<Record<string,string>>={
	recent:'<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.8" stroke-linecap="round"/></svg>',
	home:'<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor"><path d="M8 2L1.5 7.8h1.8V14h3.4v-3.8h2.6V14h3.4V7.8h1.8L8 2z"/></svg>',
	desktop:'<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2.5" width="12" height="8.5" rx="1"/><path d="M5.5 13.5h5M8 11v2.5" stroke-linecap="round"/></svg>',
	documents:'<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M3.5 2h6l3 3v9h-9z"/><path d="M9.5 2v3h3"/></svg>',
	downloads:'<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v8M5 7.8L8 11l3-3.2M3 13.5h10"/></svg>',
	music:'<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor"><path d="M12.5 2.5L6 4v6.7a2 2 0 1 0 1.2 1.8V6.2l4.1-.9v4.4a2 2 0 1 0 1.2 1.8V2.5z"/></svg>',
	pictures:'<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="3.5" width="12" height="9.5" rx="1.2"/><circle cx="8" cy="8.2" r="2.2"/><path d="M5.5 3.5l1-1.5h3l1 1.5"/></svg>',
	videos:'<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="3" width="12" height="10" rx="1"/><path d="M4.5 3v10M11.5 3v10M2 6h2.5M11.5 6H14M2 10h2.5M11.5 10H14"/></svg>',
	drive:'<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.5" y="2" width="11" height="12" rx="1.2"/><circle cx="8" cy="7" r="2.4"/><path d="M5 11.8h6" stroke-linecap="round"/></svg>',
	folder:'<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.3 1.5h5.3A1.2 1.2 0 0 1 14 5.7v6.6a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 12.3V4.2z"/></svg>',
	folderNew:'<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.3 1.5h5.3A1.2 1.2 0 0 1 14 5.7v6.6a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 12.3V4.2z"/><path d="M8 7v4M6 9h4" stroke-linecap="round"/></svg>',
	chevLeft:'<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5L5.5 8 10 12.5"/></svg>',
	chevRight:'<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5L10.5 8 6 12.5"/></svg>',
};

function createSymbolicIcon(doc:Document,name:string):HTMLSpanElement{
	const span=doc.createElement('span');
	span.className='g-filechooser-sym';
	span.innerHTML=SYMBOLIC_SVG[name]??'';
	return span;
}

const USER_PLACES:readonly {label:string;path:string;sym:string}[]=[
	{label:'Recent',path:HOME_DIR,sym:'recent'},
	{label:'Home',path:HOME_DIR,sym:'home'},
	{label:'Desktop',path:HOME_DIR+'/Desktop',sym:'desktop'},
	{label:'Documents',path:HOME_DIR+'/Documents',sym:'documents'},
	{label:'Downloads',path:HOME_DIR+'/Downloads',sym:'downloads'},
	{label:'Music',path:HOME_DIR+'/Music',sym:'music'},
	{label:'Pictures',path:HOME_DIR+'/Pictures',sym:'pictures'},
	{label:'Videos',path:HOME_DIR+'/Videos',sym:'videos'},
];
const SYSTEM_PLACES:readonly {label:string;path:string;sym:string}[]=[
	{label:'File System',path:'/',sym:'drive'},
];

const SPECIAL_FOLDER_ICONS:Readonly<Record<string,string>>={
	[HOME_DIR]:TANGO_PLACES+'user-home.png',
	[HOME_DIR+'/Desktop']:TANGO_PLACES+'user-desktop.png',
	[HOME_DIR+'/Documents']:TANGO_PLACES+'folder-documents.png',
	[HOME_DIR+'/Downloads']:TANGO_PLACES+'folder-download.png',
	[HOME_DIR+'/Music']:TANGO_PLACES+'folder-music.png',
	[HOME_DIR+'/Pictures']:TANGO_PLACES+'folder-pictures.png',
	[HOME_DIR+'/Videos']:TANGO_PLACES+'folder-videos.png',
};

function createIconImg(doc:Document,src:string):HTMLImageElement{
	const img=doc.createElement('img');
	img.className='g-filechooser-icon';
	img.src=src;
	img.alt='';
	img.width=16;
	img.height=16;
	img.draggable=false;
	return img;
}

function entryIconSrc(entry:GuestFileEntry):string{
	if(entry.directory){
		const special=SPECIAL_FOLDER_ICONS[guestPath(entry.path)];
		return special??TANGO_PLACES+'folder.png';
	}
	const mime=(entry.mimeType||guessMimeTypeFromName(entry.name)).toLowerCase();
	const lower=entry.name.toLowerCase();
	if(mime==='image/svg+xml'||lower.endsWith('.svg'))return TANGO_MIME+'image-svg+xml.png';
	if(mime.startsWith('image/'))return TANGO_MIME+'image-x-generic.png';
	if(mime.startsWith('audio/'))return TANGO_MIME+'audio-x-generic.png';
	if(mime.startsWith('video/'))return TANGO_MIME+'video-x-generic.png';
	if(mime==='text/html'||lower.endsWith('.html')||lower.endsWith('.htm'))return TANGO_MIME+'text-html.png';
	if(mime==='text/csv'||lower.endsWith('.csv'))return TANGO_MIME+'text-csv.png';
	if(mime.startsWith('font/')||/\.(ttf|otf|woff2?)$/.test(lower))return TANGO_MIME+'font-x-generic.png';
	if(mime==='application/pdf'||/\.(pdf|odt|docx?|rtf)$/.test(lower))return TANGO_MIME+'x-office-document.png';
	if(/\.(ods|xlsx?)$/.test(lower))return TANGO_MIME+'x-office-spreadsheet.png';
	if(mime==='application/x-sh'||mime==='text/x-python'||mime==='application/javascript'||mime==='text/javascript'||mime==='text/typescript'||/\.(sh|bash|zsh|py|rb|pl|js|mjs|cjs|ts|tsx|jsx)$/.test(lower))return TANGO_MIME+'text-x-script.png';
	if(mime==='application/zip'||mime==='application/gzip'||mime==='application/x-tar'||/\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/.test(lower))return TANGO_MIME+'package-x-generic.png';
	if(entry.executable||mime==='application/wasm'||mime==='application/x-executable')return TANGO_MIME+'application-x-executable.png';
	return TANGO_MIME+'text-x-generic.png';
}

function formatFileSize(size:number|undefined):string{
	if(size===undefined||!Number.isFinite(size)||size<0)return '';
	if(size===1)return '1 byte';
	if(size<1000)return `${Math.round(size)} bytes`;
	if(size<1000*1000)return `${(size/1000).toFixed(1)} kB`;
	if(size<1000*1000*1000)return `${(size/(1000*1000)).toFixed(1)} MB`;
	return `${(size/(1000*1000*1000)).toFixed(1)} GB`;
}

function formatFileType(entry:GuestFileEntry):string{
	if(entry.directory)return '';
	const mime=(entry.mimeType||guessMimeTypeFromName(entry.name)).toLowerCase();
	const lower=entry.name.toLowerCase();
	if(mime==='application/zip'||mime==='application/gzip'||mime==='application/x-tar'||/\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/.test(lower))return 'Archive';
	if(mime.startsWith('image/')||lower.endsWith('.svg'))return 'Image';
	if(mime.startsWith('audio/'))return 'Audio';
	if(mime.startsWith('video/'))return 'Video';
	if(mime==='application/pdf'||/\.(pdf|odt|docx?|rtf)$/.test(lower))return 'Document';
	if(/\.(ods|xlsx?)$/.test(lower))return 'Spreadsheet';
	if(entry.executable||mime==='application/wasm'||mime==='application/x-executable'||lower.endsWith('.appimage'))return 'Program';
	if(mime.startsWith('text/')||mime==='application/json'||mime==='application/javascript'||/\.(txt|md|json|js|ts|css|html|xml|sh|py|c|h|rs|go)$/.test(lower))return 'Text';
	return 'File';
}

const MONTH_NAMES=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const DAY_NAMES=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
function formatFileDate(raw:number|null|undefined):string{
	if(raw===null||raw===undefined||!Number.isFinite(raw)||raw<=0)return '';
	const ms=raw<1e11?raw*1000:raw;
	const d=new Date(ms);
	if(Number.isNaN(d.getTime()))return '';
	const now=new Date();
	const startOfToday=new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime();
	const startOfDay=new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();
	const diffDays=Math.round((startOfToday-startOfDay)/86400000);
	if(diffDays===0){
		const hh=String(d.getHours()).padStart(2,'0');
		const mm=String(d.getMinutes()).padStart(2,'0');
		return `${hh}:${mm}`;
	}
	if(diffDays>0&&diffDays<7)return DAY_NAMES[d.getDay()];
	const month=MONTH_NAMES[d.getMonth()];
	if(d.getFullYear()===now.getFullYear())return `${d.getDate()} ${month}`;
	return `${d.getDate()} ${month} ${d.getFullYear()}`;
}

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
	private readonly placeRows:Array<{label:string;path:string;element:HTMLElement}>=[];
	private readonly shortcutFolders:string[]=[];
	private readonly paned:GtkBox;
	private readonly listing:GtkBox;
	private readonly cancel:GtkButton;
	private readonly uploadButton?:GtkButton;
	private readonly accept:GtkButton;
	private readonly footer:HTMLElement;
	private readonly statusBar:HTMLElement;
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
	private rowItems:Array<{entry:GuestFileEntry;element:HTMLElement}>=[];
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
	private uploading=false;
	private pendingSelectPaths?:Set<string>;
	private pendingSelectDir?:string;
	constructor(properties:WidgetProperties={},host:FileChooserHost={}){
		super({title:'Select a File',action:'open',modal:true,'select-multiple':false,'do-overwrite-confirmation':false,'create-folders':true,'accept-label':null,'cancel-label':null,filter:null,...properties});
		this.host=host;
		this.element.classList.add('g-filechooser');
		const doc=this.element.ownerDocument;
		ensureFileChooserStyle(doc);
		const area=this.getContentArea();
		const toolbar=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
		toolbar.addCssClass('g-filechooser-toolbar');
		this.pathBar=new GtkBox({orientation:'horizontal',spacing:0,visible:true});
		this.pathBar.addCssClass('g-filechooser-pathbar');
		this.pathBar.addCssClass('linked');
		this.pathBar.addCssClass('path-bar');
		this.pathLabel=new GtkLabel({label:'/',visible:false,'no-show-all':true,xalign:0});
		toolbar.packStart(this.pathBar,true,true);
		toolbar.packStart(this.pathLabel,false,false);
		// browse_new_folder_button: a GtkMenuButton with folder-new-symbolic,
		// only built when the host can make directories
		if(host.makeDirectory){
			this.newFolderButton=new GtkButton({'tooltip-text':'Create Folder',visible:false,'no-show-all':true});
			this.newFolderButton.addCssClass('g-filechooser-tool-btn');
			this.newFolderButton.element.setAttribute('aria-label','Create Folder');
			this.newFolderButton.element.append(createSymbolicIcon(doc,'folderNew'));
			this.newFolderButton.connect('clicked',()=>this.newFolderPopoverActive());
			toolbar.packEnd(this.newFolderButton,false,false);
		}

		// GTK 3.24 GtkFileChooserWidget paned body: full-height GtkPlacesSidebar
		// on the left; pathbar + GtkTreeView (Name, Size, Type, Modified) on the right.
		this.paned=new GtkBox({orientation:'horizontal',spacing:0,visible:true});
		this.paned.addCssClass('g-filechooser-paned');
		this.sidebar=new GtkBox({orientation:'vertical',spacing:0,visible:true});
		this.sidebar.addCssClass('g-filechooser-sidebar');
		this.sidebar.element.setAttribute('role','listbox');
		this.sidebar.element.setAttribute('aria-label','Places');
		this.renderSidebar();

		const rightPane=new GtkBox({orientation:'vertical',spacing:0,visible:true});
		rightPane.addCssClass('g-filechooser-right');
		rightPane.packStart(toolbar,false,true);
		const header=new GtkBox({orientation:'horizontal',spacing:0,visible:true});
		header.addCssClass('g-filechooser-header');
		header.element.setAttribute('role','row');
		const nameHead=doc.createElement('div');
		nameHead.className='g-filechooser-col-name';
		nameHead.setAttribute('role','columnheader');
		nameHead.textContent='Name';
		const sizeHead=doc.createElement('div');
		sizeHead.className='g-filechooser-col-size';
		sizeHead.setAttribute('role','columnheader');
		sizeHead.textContent='Size';
		const typeHead=doc.createElement('div');
		typeHead.className='g-filechooser-col-type';
		typeHead.setAttribute('role','columnheader');
		typeHead.textContent='Type';
		const modHead=doc.createElement('div');
		modHead.className='g-filechooser-col-modified';
		modHead.setAttribute('role','columnheader');
		modHead.textContent='Modified \u25B4';
		header.element.append(nameHead,sizeHead,typeHead,modHead);
		this.listing=new GtkBox({orientation:'vertical',visible:true});
		this.listing.addCssClass('g-filechooser-list');
		this.listing.element.setAttribute('role','grid');
		this.listing.element.style.overflowY='auto';
		this.listing.element.style.minHeight='0';
		rightPane.packStart(header,false,true);
		rightPane.packStart(this.listing,true,true);
		this.paned.packStart(this.sidebar,false,false);
		this.paned.packStart(rightPane,true,true);
		area.packStart(this.paned,true,true);
		this.statusBar=doc.createElement('div');
		this.statusBar.className='g-filechooser-status';
		this.statusBar.setAttribute('role','status');
		this.statusBar.hidden=true;
		area.element.append(this.statusBar);
		const cancelLabel=this.getProperty<string|null>('cancel-label')||'Cancel';
		const acceptLabel=this.getProperty<string|null>('accept-label')||(this.isSave()?'Save':'Open');
		this.cancel=this.addButton(cancelLabel,GTK_RESPONSE_CANCEL);
		if(host.writeFile){
			this.uploadButton=new GtkButton({label:'Upload...',visible:true});
			this.uploadButton.addCssClass('g-filechooser-upload-btn');
			this.uploadButton.connect('clicked',()=>this.triggerLocalUpload());
			this.getActionArea().packStart(this.uploadButton,false,false);
		}
		this.accept=this.addButton(acceptLabel,GTK_RESPONSE_ACCEPT);
		this.accept.addCssClass('suggested-action');
		this.accept.setSensitive(false);
		this.setDefaultResponse(GTK_RESPONSE_ACCEPT);
		const layout=this.getChild() as GtkBox;
		this.footer=doc.createElement('div');
		this.footer.className='g-filechooser-footer';
		this.footer.append(this.getActionArea().element);
		layout.element.append(this.footer);
		this.updateAppearance();
		this.refreshPathBarAndPlaces();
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
		this.uploadButton?.setVisible(!this.isSave());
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
		table.addCssClass('g-filechooser-save-grid');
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
	getUploadButton():GtkButton|undefined{return this.uploadButton;}
	getFilterCombo():GtkComboBoxText|undefined{return this.filterCombo;}
	private setStatus(message:string,isError=false):void{
		this.statusBar.textContent=message;
		this.statusBar.classList.toggle('error',isError);
		this.statusBar.hidden=!message;
	}
	private triggerLocalUpload():void{
		if(!this.host.writeFile||this.uploading)return;
		const doc=this.element.ownerDocument;
		const input=doc.createElement('input');
		input.type='file';
		input.setAttribute('data-vgtk-native-upload','true');
		input.style.display='none';
		const isFolderMode=this.getProperty('action')==='select-folder';
		if(isFolderMode){
			(input as HTMLInputElement&{webkitdirectory?:boolean}).webkitdirectory=true;
			input.setAttribute('webkitdirectory','');
			input.multiple=true;
		}else{
			input.multiple=this.getSelectMultiple();
			const accept=this.filterList.current?.toAcceptAttribute()??'';
			if(accept)input.accept=accept;
		}
		const cleanup=()=>{input.remove();};
		input.addEventListener('change',()=>{
			const files=input.files?Array.from(input.files):[];
			cleanup();
			if(files.length>0)void this.uploadFiles(files);
		},{once:true});
		input.addEventListener('cancel',cleanup,{once:true});
		doc.body.append(input);
		input.click();
	}
	async uploadFiles(files:readonly File[]):Promise<void>{
		if(!this.host.writeFile||this.uploading||files.length===0)return;
		this.uploading=true;
		this.uploadButton?.setSensitive(false);
		const isFolderMode=this.getProperty('action')==='select-folder';
		this.setStatus(files.length===1?`Uploading ${files[0].name}...`:`Uploading ${files.length} files...`);
		try{
			const prepared:Array<{relSegments:string[];bytes:Uint8Array}>=[];
			for(const file of files){
				const relRaw=(file as File&{webkitRelativePath?:string}).webkitRelativePath||'';
				const rawSegments=relRaw?relRaw.split('/'):[file.name];
				const relSegments=rawSegments.map(s=>s.trim()).filter(s=>Boolean(s)&&s!=='.'&&s!=='..'&&!s.includes('\0'));
				if(relSegments.length===0)continue;
				const bytes=new Uint8Array(await file.arrayBuffer());
				prepared.push({relSegments,bytes});
			}
			if(prepared.length===0){
				this.setStatus('Upload failed: no valid files were selected.',true);
				return;
			}
			const candidates:string[]=[this.folder];
			const fallbackDownloads=HOME_DIR+'/Downloads';
			if(!candidates.includes(fallbackDownloads))candidates.push(fallbackDownloads);
			if(!candidates.includes('/tmp'))candidates.push('/tmp');
			let usedDir:string|undefined;
			let lastError:unknown;
			const topLevelNames=new Set<string>();
			for(const candidate of candidates){
				topLevelNames.clear();
				const createdDirs=new Set<string>();
				try{
					if(candidate!==this.folder&&this.host.makeDirectory){
						try{await this.host.makeDirectory(candidate);}catch{
							// Ignore if fallback directory already exists; writeFile will report real failures.
						}
					}
					for(const item of prepared){
						topLevelNames.add(item.relSegments[0]);
						const destPath=guestPath(candidate+'/'+item.relSegments.join('/'));
						if(item.relSegments.length>1&&this.host.makeDirectory){
							const parentDir=dirname(destPath);
							if(!createdDirs.has(parentDir)){
								await this.host.makeDirectory(parentDir);
								createdDirs.add(parentDir);
							}
						}
						await this.host.writeFile(destPath,item.bytes);
					}
					usedDir=candidate;
					break;
				}catch(error){
					lastError=error;
				}
			}
			if(!usedDir){
				this.setStatus(`Upload failed: ${errorText(lastError)}`,true);
				return;
			}
			const selectPaths=[...topLevelNames].map(name=>guestPath(usedDir+'/'+name));
			this.pendingSelectPaths=new Set(selectPaths);
			this.pendingSelectDir=usedDir;
			const usedFallback=usedDir!==this.folder;
			this.requestFolder(usedDir);
			if(usedFallback){
				this.setStatus(`Uploaded to ${usedDir} (current folder was read-only).`);
			}else if(isFolderMode&&topLevelNames.size===1){
				this.setStatus(`Uploaded folder ${[...topLevelNames][0]}.`);
			}else{
				this.setStatus(prepared.length===1?`Uploaded ${prepared[0].relSegments[prepared[0].relSegments.length-1]}.`:`Uploaded ${prepared.length} files.`);
			}
		}catch(error){
			this.setStatus(`Upload failed: ${errorText(error)}`,true);
		}finally{
			this.uploading=false;
			this.uploadButton?.setSensitive(true);
		}
	}
	// the filter combo sits on the left of the bottom bar, built on the
	// first gtk_file_chooser_add_filter and shown while filters exist
	// (show_filters)
	private ensureFilterCombo():GtkComboBoxText{
		if(this.filterCombo)return this.filterCombo;
		this.filterBox=new GtkBox({orientation:'horizontal',visible:false,'no-show-all':true});
		this.filterBox.addCssClass('g-filechooser-filterbar');
		this.filterCombo=new GtkComboBoxText({visible:true});
		this.filterCombo.addCssClass('g-filechooser-filter-combo');
		this.filterCombo.connect('changed',()=>this.filterComboChanged());
		this.filterBox.packStart(this.filterCombo,false,false);
		this.footer.prepend(this.filterBox.element);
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
		const nextFolder=guestPath(path);
		if(this.pendingSelectDir&&this.pendingSelectDir!==nextFolder){
			this.pendingSelectPaths=undefined;
			this.pendingSelectDir=undefined;
		}
		if(!this.pendingSelectPaths)this.setStatus('');
		this.folder=nextFolder;this.selected=undefined;this.selectedEntries=[];this.lastSelectedIndex=-1;this.pathLabel.setText(this.folder);
		this.entries=[];this.listed=false;
		if(this.isSave())this.updateSaveSensitivity();else this.accept.setSensitive(false);
		this.listing.getChildren().forEach(c=>c.destroy());this.listing.element.replaceChildren();this.rowItems=[];
		this.refreshPathBarAndPlaces();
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
		for(const {entry,element} of this.rowItems){
			const active=set.has(entry);
			element.setAttribute('aria-selected',active?'true':'false');
		}
	}
	// gtk_file_chooser_add_shortcut_folder
	addShortcutFolder(folder:string):boolean{
		const normalized=normalizeShortcutFolder(folder);
		if(!normalized||this.shortcutFolders.includes(normalized))return false;
		this.shortcutFolders.push(normalized);
		this.renderSidebar();
		return true;
	}
	// gtk_file_chooser_remove_shortcut_folder
	removeShortcutFolder(folder:string):boolean{
		const normalized=normalizeShortcutFolder(folder);
		if(!normalized)return false;
		const index=this.shortcutFolders.indexOf(normalized);
		if(index<0)return false;
		this.shortcutFolders.splice(index,1);
		this.renderSidebar();
		return true;
	}
	// gtk_file_chooser_list_shortcut_folders
	listShortcutFolders():string[]{
		return [...this.shortcutFolders];
	}
	private renderSidebar():void{
		const doc=this.sidebar.element.ownerDocument;
		this.sidebar.element.replaceChildren();
		this.placeRows.length=0;
		const appendPlace=(place:{label:string;path:string;sym:string;shortcut?:boolean})=>{
			const item=doc.createElement('div');
			item.className='g-filechooser-place'+(place.shortcut?' g-filechooser-shortcut':'');
			item.setAttribute('role','option');
			item.setAttribute('aria-selected','false');
			item.tabIndex=0;
			if(place.shortcut){
				item.setAttribute('data-shortcut-folder',place.path);
				item.title=place.path;
			}
			const icon=createSymbolicIcon(doc,place.sym);
			const labelSpan=doc.createElement('span');
			labelSpan.className='g-filechooser-row-name';
			labelSpan.textContent=place.label;
			item.append(icon,labelSpan);
			const activate=()=>this.requestFolder(place.path);
			item.addEventListener('click',activate);
			item.addEventListener('keydown',ev=>{
				const key=(ev as KeyboardEvent).key;
				if(key==='Enter'||key===' '){ev.preventDefault();activate();}
			});
			this.placeRows.push({label:place.label,path:place.path,element:item});
			this.sidebar.element.append(item);
		};
		const appendSeparator=()=>{
			const sep=doc.createElement('div');
			sep.className='g-filechooser-places-sep';
			sep.setAttribute('role','separator');
			this.sidebar.element.append(sep);
		};
		for(const place of USER_PLACES)appendPlace(place);
		appendSeparator();
		for(const place of SYSTEM_PLACES)appendPlace(place);
		if(this.shortcutFolders.length>0){
			appendSeparator();
			for(const folderPath of this.shortcutFolders){
				appendPlace({label:basename(folderPath),path:folderPath,sym:'folder',shortcut:true});
			}
		}
		this.updatePlacesActive();
	}
	private updatePlacesActive():void{
		const current=guestPath(this.folder);
		for(const item of this.placeRows){
			const active=item.label!=='Recent'&&guestPath(item.path)===current;
			item.element.classList.toggle('active',active);
			item.element.setAttribute('aria-selected',active?'true':'false');
		}
	}
	private refreshPathBarAndPlaces():void{
		const current=guestPath(this.folder);
		this.updatePlacesActive();
		const doc=this.pathBar.element.ownerDocument;
		this.pathBar.element.replaceChildren();
		const segments:Array<{label:string;path:string;sym?:string}>=[];
		if(current===HOME_DIR||current.startsWith(HOME_DIR+'/')){
			segments.push({label:'user',path:HOME_DIR,sym:'home'});
			const rel=current.slice(HOME_DIR.length).split('/').filter(Boolean);
			let acc=HOME_DIR;
			for(const part of rel){
				acc+='/'+part;
				segments.push({label:part,path:acc});
			}
		}else{
			segments.push({label:'/',path:'/',sym:'drive'});
			const parts=current.split('/').filter(Boolean);
			let acc='';
			for(const part of parts){
				acc+='/'+part;
				segments.push({label:part,path:acc});
			}
		}
		const prevBtn=doc.createElement('div');
		prevBtn.className='g-filechooser-crumb chevron'+(current==='/'?' disabled':'');
		prevBtn.setAttribute('role','button');
		prevBtn.setAttribute('aria-label','Parent folder');
		prevBtn.append(createSymbolicIcon(doc,'chevLeft'));
		if(current!=='/')prevBtn.addEventListener('click',()=>this.requestFolder(guestPath(current+'/..')));
		this.pathBar.element.append(prevBtn);

		segments.forEach((seg,idx)=>{
			const crumb=doc.createElement('div');
			crumb.className='g-filechooser-crumb'+(idx===segments.length-1?' current':'');
			crumb.setAttribute('role','button');
			crumb.setAttribute('aria-current',idx===segments.length-1?'location':'false');
			crumb.tabIndex=0;
			if(seg.sym)crumb.append(createSymbolicIcon(doc,seg.sym));
			if(seg.label!=='/'||segments.length===1){
				const text=doc.createElement('span');
				text.textContent=seg.label==='/'?'File System':seg.label;
				crumb.append(text);
			}
			const activate=()=>this.requestFolder(seg.path);
			crumb.addEventListener('click',activate);
			crumb.addEventListener('keydown',ev=>{
				const key=(ev as KeyboardEvent).key;
				if(key==='Enter'||key===' '){ev.preventDefault();activate();}
			});
			this.pathBar.element.append(crumb);
		});

		const nextBtn=doc.createElement('div');
		nextBtn.className='g-filechooser-crumb chevron disabled';
		nextBtn.setAttribute('role','button');
		nextBtn.setAttribute('aria-label','Next');
		nextBtn.append(createSymbolicIcon(doc,'chevRight'));
		this.pathBar.element.append(nextBtn);
	}
	private renderListing():void{
		this.refreshPathBarAndPlaces();
		this.listing.getChildren().forEach(c=>c.destroy());this.listing.element.replaceChildren();this.rowItems=[];this.selected=undefined;this.selectedEntries=[];this.lastSelectedIndex=-1;
		const foldersOnly=this.getProperty('action')==='select-folder',save=this.isSave();
		if(save)this.updateSaveSensitivity();else this.accept.setSensitive(foldersOnly);
		const filter=this.filterList.current;
		const shown=this.entries.filter(entry=>fileFilterAccepts(filter,entry));
		const doc=this.listing.element.ownerDocument;
		shown.forEach((entry,index)=>{
			const insensitive=foldersOnly&&!entry.directory;
			const row=doc.createElement('div');
			row.className='g-filechooser-row'+(insensitive?' insensitive':'');
			row.setAttribute('role','row');
			row.setAttribute('aria-selected','false');

			const nameCell=doc.createElement('div');
			nameCell.className='g-filechooser-row-name-cell';
			nameCell.setAttribute('role','gridcell');
			const icon=createIconImg(doc,entryIconSrc(entry));
			const nameBtn=doc.createElement('button');
			nameBtn.type='button';
			nameBtn.className='g-filechooser-row-btn';
			nameBtn.textContent=entry.name;
			nameBtn.title=entry.name;
			if(insensitive)nameBtn.disabled=true;
			nameCell.append(icon,nameBtn);

			const sizeCell=doc.createElement('span');
			sizeCell.className='g-filechooser-row-size';
			sizeCell.setAttribute('role','gridcell');
			sizeCell.textContent=entry.directory?'':formatFileSize(entry.size);

			const typeCell=doc.createElement('span');
			typeCell.className='g-filechooser-row-type';
			typeCell.setAttribute('role','gridcell');
			typeCell.textContent=formatFileType(entry);

			const modCell=doc.createElement('span');
			modCell.className='g-filechooser-row-modified';
			modCell.setAttribute('role','gridcell');
			modCell.textContent=formatFileDate(entry.mtimeMs??entry.mtime);

			row.append(nameCell,sizeCell,typeCell,modCell);
			row.addEventListener('click',ev=>{
				if(insensitive)return;
				const me=ev as MouseEvent;
				const ctrl=Boolean(me.ctrlKey||me.metaKey);
				const shift=Boolean(me.shiftKey);
				const multiple=this.getSelectMultiple()&&!save;
				if(multiple&&ctrl){
					const idx=this.selectedEntries.indexOf(entry);
					if(idx>=0)this.selectedEntries.splice(idx,1);
					else this.selectedEntries.push(entry);
					this.lastSelectedIndex=index;
				}else if(multiple&&shift&&this.lastSelectedIndex>=0){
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
			row.addEventListener('dblclick',()=>{
				this.lastFocus='list';
				if(entry.directory)this.requestFolder(entry.path);
				else if(!foldersOnly){this.selected=entry;this.selectedEntries=[entry];this.updateRowSelectionStyles();if(save)this.locationEntry?.setText(entry.name);this.response(GTK_RESPONSE_ACCEPT);}
			});
			this.rowItems.push({entry,element:row});
			this.listing.element.append(row);
		});
		if(this.pendingSelectPaths&&this.pendingSelectDir===this.folder){
			const targets=this.pendingSelectPaths;
			this.pendingSelectPaths=undefined;
			this.pendingSelectDir=undefined;
			const matched=this.rowItems.filter(item=>targets.has(item.entry.path)&&!(foldersOnly&&!item.entry.directory));
			if(matched.length>0){
				const multiple=this.getSelectMultiple()&&!save;
				this.selectedEntries=multiple?matched.map(m=>m.entry):[matched[0].entry];
				this.selected=this.selectedEntries[this.selectedEntries.length-1];
				this.lastSelectedIndex=shown.indexOf(this.selected);
				this.lastFocus='list';
				this.updateRowSelectionStyles();
				if(!save){
					if(foldersOnly)this.accept.setSensitive(true);
					else this.accept.setSensitive(this.selectedEntries.some(e=>!e.directory));
				}
				if(typeof matched[0].element.scrollIntoView==='function'){
					matched[0].element.scrollIntoView({block:'nearest'});
				}
				this.emit('selection-changed');
				if(this.previewBox)this.emit('update-preview');
			}else if(this.filterList.current){
				this.setStatus(`Uploaded to ${this.folder} (hidden by active file filter).`);
			}
		}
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
		this.ensureFilterCombo().appendText(formatFilterDisplayName(filter.getName()??'Untitled filter'));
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
			for(const f of this.filterList.filters)combo.appendText(formatFilterDisplayName(f.getName()??'Untitled filter'));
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
			try{
				const combo=this.ensureFilterCombo();
				combo.setProperty('active',index);
				const tip=filter?.getTooltip()??filter?.getName()??'';
				combo.element.title=tip;
				const btn=combo.element.querySelector('button');
				if(btn)btn.title=tip;
			}finally{this.frozenFilterSignal=false;}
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
		this.filterBox?.destroy();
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
