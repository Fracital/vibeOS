import type { FileSystem, IconLookup } from '../platform/types';
import type { FontService } from '../platform/choosers';
import type { XfconfChannel } from '../platform/xfconfChannel';
import type { ThemeEngine } from './engine';
import {gtkTextFontOptions} from './guestText';
import type {TextFontOptions} from './textRasterizer';
import { parseFontDescription } from './fontDescription';
import { pangoPixelMetrics, readSfntVerticalMetrics } from './fontMetrics';

export interface LiveThemeSnapshot {css:string; theme:string; font:string; unsupported:string[]; fonts:string[];namedColors:Record<string,string>;textFontOptions?:TextFontOptions;}
const paths=['/Net/ThemeName','/Gtk/FontName','/Net/IconThemeName','/Xft/DPI','/Xft/Antialias','/Xft/Hinting','/Xft/HintStyle','/Xft/RGBA'];
export const structureCss=`
.vgtk-theme button,.vgtk-theme input {font:inherit;color:inherit;box-sizing:content-box}
.vgtk-theme input.g-entry-text {border:0;background:transparent;padding:0;outline:0}
.vgtk-theme .g-entry input {min-width:0}
.vgtk-theme .vgtk-entry-icon {padding:0;border:0;margin:0;min-height:0;min-width:0;background:transparent;box-shadow:none;background-size:16px 16px;background-repeat:no-repeat;background-position:center;mask-size:16px 16px;mask-repeat:no-repeat;mask-position:center}
.vgtk-theme .g-entry {align-items:center}
.vgtk-theme .vgtk-sort-arrow {mask-size:16px 16px;mask-position:center;mask-repeat:no-repeat;background-size:16px 16px;background-repeat:no-repeat}
.vgtk-theme .g-button {font:inherit;text-align:center}
.vgtk-theme .g-checkbutton {border:0;background:none;text-align:left;align-items:center}
.vgtk-theme .g-check,.vgtk-theme .g-radio {display:inline-block;position:relative;flex-shrink:0;--vgtk-indicator-mask:none}
.vgtk-theme .g-check::after,.vgtk-theme .g-radio::after {content:'';position:absolute;inset:0;mask-image:var(--vgtk-indicator-mask);mask-position:center;mask-repeat:no-repeat;mask-size:contain;background-color:currentColor;pointer-events:none}
.vgtk-theme .g-iconview .g-cell.selected,.vgtk-theme .g-treeview .g-row.selected {background-color:var(--vgtk-color-theme_selected_bg_color,transparent);color:var(--vgtk-color-theme_selected_fg_color,inherit)}
.vgtk-theme .g-label {justify-content:center}
/* gtk_window_get_preferred_size ignores the window node's CSS padding.
 * gtk_dialog_update_spacings instead applies GtkDialog's style properties
 * to the internal content box and action area. */
.vgtk-theme .g-dialog[data-vgtk] {padding:0;margin:0}
.vgtk-theme .g-dialog[data-vgtk] > .g-box {padding:var(--vgtk-dialog-content-area-border,2px)}
.vgtk-theme .g-dialog[data-vgtk] .dialog-action-area {padding:var(--vgtk-dialog-action-area-border,5px)}
.vgtk-theme .g-dialog[data-vgtk] .dialog-action-area:not(.linked) {gap:var(--vgtk-dialog-button-spacing,6px)!important}
.vgtk-theme {--vgtk-icon-opacity:1}
.vgtk-theme img.g-image:not([data-icon-name$="-symbolic"]) {opacity:var(--vgtk-icon-opacity)}
`;
/** Read Fontconfig's ordered prefer lists, not host OS font defaults. */
export function fontAliases(xml:string):Map<string,string[]>{
	const aliases=new Map<string,string[]>();
	for(const m of xml.matchAll(/<alias\b[^>]*>([\s\S]*?)<\/alias>/g)){
		const body=m[1],first=/<family>([^<]+)<\/family>/.exec(body)?.[1],prefer=/<prefer>([\s\S]*?)<\/prefer>/.exec(body)?.[1];
		if(first&&prefer)aliases.set(first.trim().toLowerCase(),[...prefer.matchAll(/<family>([^<]+)<\/family>/g)].map(v=>v[1].trim()));
	}
	return aliases;
}
// Each process with a preference uses its own non-nested theme root
// class on every dock, window, menu and transient. The caller owns
// mounting/unmounting that scope; do not add the global vgtk-theme
// class to those roots or its unrelated rules would also match.
export interface LiveThemeScope {scope:string;preferDark?:boolean;}
export class LiveTheme {
	private generation=0;
	private current?:Promise<void>;
	private subscription?:number;
	private disposed=false;
	private readonly scope:string;
	private preferDark:boolean;
	private fontUrls=new Map<string,{url:string;releaseId:string}>();
	constructor(private readonly channel:XfconfChannel,private readonly fs:FileSystem,private readonly fonts:FontService,private readonly engine:ThemeEngine,private readonly install:(snapshot:LiveThemeSnapshot)=>Promise<void>,private readonly setIcons:(theme:string)=>void,private readonly icons?:IconLookup,private readonly language='',options:LiveThemeScope={scope:'vgtk-theme'}){
		if(!/^[a-zA-Z_][\w-]*$/.test(options.scope))throw Error('Invalid live theme scope');
		this.scope=options.scope;this.preferDark=!!options.preferDark;
	}
	async setPreferDark(value:boolean):Promise<void>{
		if(this.disposed)throw Error('Disposed live GTK theme');
		if(this.preferDark!==value){this.preferDark=value;if(this.current)this.refresh();}
		await this.ensure();
	}
	async ensure():Promise<void>{
		if(this.disposed)throw Error('Disposed live GTK theme');
		if(!this.subscription)this.subscription=this.channel.connect('property-changed',(_c,path)=>{if(paths.includes(path))void this.refresh().catch(console.error);});
		if(!this.current)this.refresh();
		for(;;){const current=this.current!;await current;if(current===this.current)return;}
	}
	private refresh():Promise<void>{
		const generation=++this.generation;
		const pending=this.compile(generation);
		this.current=pending;
		void pending.catch(()=>{if(this.current===pending)this.current=undefined;});
		return pending;
	}
	private async compile(generation:number):Promise<void>{
		const [themeName,fontName,iconName,dpiValue,antialias,hinting,hintStyle,rgba]=await Promise.all([
			this.channel.getProperty<string>(paths[0],'Adwaita'),this.channel.getProperty<string>(paths[1],'Sans 10'),
			this.channel.getProperty<string>(paths[2],'Tango'),this.channel.getProperty<number>(paths[3],96),
			this.channel.getProperty<number>(paths[4],-1),this.channel.getProperty<number>(paths[5],-1),
			this.channel.getProperty<string>(paths[6],''),this.channel.getProperty<string>(paths[7],''),
		]);
		const theme=themeName??'Adwaita',font=fontName??'Sans 10',dpi=typeof dpiValue==='number'&&dpiValue>0?dpiValue:96;
		const description=parseFontDescription(font),catalog=await this.fonts.list();
		const aliases=new Map<string,string[]>();
		for(const file of ['60-generic.conf','60-latin.conf']){
			try{for(const [key,values] of fontAliases(new TextDecoder().decode(await this.fs.readFile('/etc/fonts/conf.d/'+file))))aliases.set(key,values);}catch{}
		}
		const families=description.families.flatMap(f=>[f,...(aliases.get(f.toLowerCase()==='sans'?'sans-serif':f.toLowerCase())??[])]);
		const selected=families.map(name=>catalog.find(f=>f.name.toLowerCase()===name.toLowerCase())).find(Boolean);
		if(!selected)throw Error('No guest font matching '+font);
		const faces=selected.faces;
		const face=faces.reduce((a,b)=>Math.abs(b.weight-description.weight)<Math.abs(a.weight-description.weight)?b:a);
		const metrics=pangoPixelMetrics(readSfntVerticalMetrics(await this.fs.readFile(face.path)),description.size,dpi,description.absolute);
		const declarations:string[]=[];
		for(const family of catalog)for(const f of family.faces){
			// Use actual guest font bytes. Do not advertise host font substitutes.
			let lease=this.fontUrls.get(f.path);
			if(!lease){
				lease=await this.fs.openUrl(f.path);
				if(this.disposed||generation!==this.generation){this.fs.releaseUrl(lease.releaseId);return;}
				this.fontUrls.set(f.path,lease);
			}
			declarations.push('@font-face{font-family:'+JSON.stringify(family.name)+';src:url('+JSON.stringify(lease.url)+');font-weight:'+f.weight+';font-style:'+(/italic/i.test(f.style)?'italic':/oblique/i.test(f.style)?'oblique':'normal')+'}');
		}
		const result=await this.engine.load(theme,this.scope,this.preferDark);
		if(this.disposed||generation!==this.generation)return;
		this.setIcons(iconName??'Tango');
		const iconCss:string[]=[];
		if(this.icons)for(const [direction,names] of [['down',['value-decrease-symbolic','list-remove-symbolic']],['up',['value-increase-symbolic','list-add-symbolic']]] as const){
			for(const scale of [1,2]){
				let icon;
				for(const name of names){icon=await this.icons.lookup(name,16,scale);if(icon)break;}
				if(icon?.symbolic){
					const rule='.'+this.scope+' .g-spinbutton .'+direction+' .vgtk-spin-symbol{font-size:0;background-color:currentColor;mask:url('+JSON.stringify(icon.url)+') center / 16px 16px no-repeat;}';
					iconCss.push(scale===1?rule:'@media(min-resolution:2dppx){'+rule+'}');
				}
			}
		}
		if(this.icons)for(const name of ['edit-find-symbolic','edit-clear-symbolic','go-up-symbolic','go-down-symbolic','dialog-error-symbolic','pan-up-symbolic','pan-down-symbolic']){
			for(const scale of [1,2]){
				const icon=await this.icons.lookup(name,16,scale);
				if(!icon)continue;
				const selector='.'+this.scope+' :is(.vgtk-entry-icon,.vgtk-sort-arrow)[data-icon-name='+JSON.stringify(name)+']';
				const url='url('+JSON.stringify(icon.url)+')';
				const rule=selector+'{'+(icon.symbolic?'background-color:currentColor;mask-image:'+url+';--vgtk-symbolic-png:'+url:'background-image:'+url)+';}';
				iconCss.push(scale===1?rule:'@media(min-resolution:2dppx){'+rule+'}');
			}
		}
		if(this.disposed||generation!==this.generation)return;
		const css=iconCss.join('\n')+'\n'+declarations.join('\n')+'\n'+structureCss.replaceAll('.vgtk-theme','.'+this.scope)+'\n.'+this.scope+'{--vgtk-point-size:'+dpi/72+'px;font-family:'+JSON.stringify(selected.name)+';font-size:'+metrics.px+'px;font-weight:'+description.weight+';font-style:'+description.style+';line-height:'+metrics.height+'px}\n'+result.css;
		await this.install({css,theme,font,unsupported:[...description.unsupported,...result.unsupported],fonts:[metrics.px+'px '+JSON.stringify(selected.name)],namedColors:result.namedColors,textFontOptions:gtkTextFontOptions(font,dpi,this.language,antialias??-1,hinting??-1,hintStyle,rgba)});
	}
	dispose():void{
		this.disposed=true;this.generation++;
		if(this.subscription)this.channel.disconnect(this.subscription);
		for(const lease of this.fontUrls.values())this.fs.releaseUrl(lease.releaseId);
		this.fontUrls.clear();
	}
}
