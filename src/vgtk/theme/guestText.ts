// Page-side guest Pango/Fontconfig service. Font bytes and configuration
// come exclusively from the running guest filesystem, never host fonts.
import {PangoTextRasterizer,type TextRasterizerModule,type TextFontOptions,type PangoTextLayout} from './textRasterizer';
import {createCairoRasterizer,type CairoSurfaceFactory,type CairoSurface,type CairoBackend} from './cairoRasterizer';
import {defaultThemeScope,themeScopeOf} from './scope';
export interface TextModule extends TextRasterizerModule {
	FS:{mkdirTree(path:string):void;writeFile(path:string,bytes:Uint8Array):void;symlink(target:string,path:string):void};
	ENV?:Record<string,string>;
	PThread?:{terminateAllThreads():void};
}
export type GuestTextRead=(op:string,path:string,data?:unknown)=>Promise<unknown>;
const dirname=(path:string)=>path.slice(0,path.lastIndexOf('/'))||'/';
export async function mirrorGuestFontTree(fs:GuestTextRead,target:TextModule['FS'],roots:readonly string[]):Promise<void>{
	const visited=new Set<string>();
	const visit=async(path:string)=>{
		if(visited.has(path))return;
		visited.add(path);
		const info=await fs('stat',path) as {mode:number;target?:string};
		switch(info.mode&0o170000){
			case 0o040000:{
				target.mkdirTree(path);
				const children=await fs('list',path);
				if(!Array.isArray(children))throw Error('Invalid guest font directory '+path);
				for(const name of children){
					if(typeof name!=='string'||!name||name==='.'||name==='..'||/[\/\0]/.test(name))throw Error('Invalid guest font filename');
					await visit(path+'/'+name);
				}
				break;
			}
			case 0o100000:{
				const bytes=await fs('read',path);
				if(!(bytes instanceof Uint8Array))throw Error('Invalid guest font bytes '+path);
				target.mkdirTree(dirname(path));target.writeFile(path,bytes);break;
			}
			case 0o120000:
				if(typeof info.target!=='string'||!info.target)throw Error('Missing guest font symlink target '+path);
				target.mkdirTree(dirname(path));target.symlink(info.target,path);break;
			default:throw Error('Unsupported guest font entry '+path);
		}
	};
	for(const root of roots){
		if(await fs('exists',root))await visit(root);
	}
}
export function guestFontRoots(env:Readonly<Record<string,string>>):string[]{
	const home=env.HOME;
	return [...new Set(['/etc/fonts','/usr/share/fontconfig','/usr/share/fonts','/usr/local/share/fonts',
		...((env.XDG_DATA_DIRS??'/usr/local/share:/usr/share').split(':').filter(p=>p.startsWith('/')).map(p=>p+'/fonts')),
		...(home?[home+'/.fonts',(env.XDG_DATA_HOME||home+'/.local/share')+'/fonts',(env.XDG_CONFIG_HOME||home+'/.config')+'/fontconfig']:[])])];
}
// gtksettings.c:settings_update_font_options maps GtkSettings values to
// Cairo enum values. GTK's unset values (-1/null) retain Cairo DEFAULT.
export function gtkTextFontOptions(description:string,dpi:number,language:string,antialias:number,hinting:number,hintStyle?:string,rgba?:string):TextFontOptions{
	const orders:Record<string,number>={rgb:1,bgr:2,vrgb:3,vbgr:4};
	const styles:Record<string,number>={hintnone:1,hintslight:2,hintmedium:3,hintfull:4};
	const subpixelOrder=orders[rgba??'']??0;
	return {description,dpi,language,direction:0,subpixelOrder,
		hintStyle:hinting===0?1:hinting===1?styles[hintStyle??'']??0:0,
		antialias:antialias===0?1:antialias===1?(subpixelOrder?3:2):0,hintMetrics:2};
}
export class GuestPageText {
	private rasterizer:PangoTextRasterizer;
	private readonly cairo:CairoSurfaceFactory;
	private options:TextFontOptions;
	private readonly scopedOptions=new Map<string,TextFontOptions>();
	constructor(private readonly module:TextModule,options:TextFontOptions,cairoBackend:CairoBackend='wasm'){
		this.options={...options};
		this.rasterizer=new PangoTextRasterizer(module,'/etc/fonts/fonts.conf');
		this.cairo=createCairoRasterizer(module,cairoBackend);
	}
	setOptions(options:TextFontOptions):void{this.options={...options};}
	setScopeOptions(scope:string,options:TextFontOptions):void{
		if(scope===defaultThemeScope)this.setOptions(options);else this.scopedOptions.set(scope,{...options});
	}
	removeScopeOptions(scope:string):void{this.scopedOptions.delete(scope);}
	fontOptions(node?:Element):TextFontOptions{
		const scope=themeScopeOf(node);return {...(scope?this.scopedOptions.get(scope)??this.options:this.options)};
	}
	createLayout(overrides:Partial<TextFontOptions>={},node?:Element):PangoTextLayout{
		return this.rasterizer.createLayout({...this.fontOptions(node),...overrides});
	}
	createCairoSurface(width:number,height:number,deviceScale=1):CairoSurface{
		return this.cairo.createSurface(width,height,deviceScale);
	}
	dispose():void{this.cairo.dispose();this.scopedOptions.clear();this.rasterizer.dispose();this.module.PThread?.terminateAllThreads();}
}
export async function prepareGuestPageText(module:TextModule,fs:GuestTextRead,env:Readonly<Record<string,string>>,options:TextFontOptions,cairoBackend:CairoBackend='wasm'):Promise<GuestPageText>{
	try{
		if(module.ENV)for(const key of ['HOME','LANG','LC_ALL','LC_CTYPE','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_DATA_DIRS','XDG_CACHE_HOME','FONTCONFIG_PATH']){
			if(env[key]!==undefined)module.ENV[key]=env[key];
		}
		await mirrorGuestFontTree(fs,module.FS,guestFontRoots(env));
		if(!await fs('exists','/etc/fonts/fonts.conf'))throw Error('Missing actual guest Fontconfig configuration');
		return new GuestPageText(module,options,cairoBackend);
	}catch(error){module.PThread?.terminateAllThreads();throw error;}
}
// Same page slot as the WM provider. Native widgets can use this service
// for real Pango layout; no automatic browser-text equivalence claim.
let current:GuestPageText|undefined;
export function installGuestPageText(service:GuestPageText):()=>void{
	if(current)throw Error('Guest page text service already installed');
	current=service;return ()=>{if(current===service)current=undefined;};
}
export function getGuestPageText():GuestPageText|undefined{return current;}
