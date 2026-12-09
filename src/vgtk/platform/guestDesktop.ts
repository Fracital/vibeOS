// Desktop Entry and Garcon guest menu data, based on the actual XDG files.
// All parsing runs in the shell worker. Locale fallbacks are deterministic.
import {ini} from './guestIcons';
import type {DesktopEntry,DesktopAction,Garcon,FileSystem,MenuTree,MenuNode,MenuDirectory} from './types';
const unescape=(text:string|undefined)=>text?.replace(/\\([sntr\\;])/g,(_,c:string)=>({s:' ',n:'\n',t:'\t',r:'\r','\\':'\\',';':';'}[c]!));
const list=(text:string|undefined)=>text?.split(/(?<!\\);/).filter(Boolean).map(s=>unescape(s)!)??[];
const boolean=(text:string|undefined)=>text==='true';
function localized(group:Map<string,string>,key:string,locale:string):string|undefined{
	const normalized=locale.replace(/\.[^@]+/,'');
	const lang=normalized.split(/[_@]/)[0];
	for(const l of [...new Set([normalized,normalized.split('@')[0],lang])]){const value=group.get(key+'['+l+']');if(value!==undefined)return unescape(value);}
	return unescape(group.get(key));
}
export function parseDesktopEntry(id:string,path:string,text:string,locale:string):DesktopEntry|undefined{
	const groups=ini(text),g=groups.get('Desktop Entry');
	if(!g||g.get('Type')!=='Application')return;
	const name=localized(g,'Name',locale);
	if(!name&&!boolean(g.get('Hidden')))return;
	const actions:DesktopAction[]=[];
	for(const actionId of list(g.get('Actions'))){const a=groups.get('Desktop Action '+actionId),exec=a?.get('Exec');if(a&&exec)actions.push({id:actionId,name:localized(a,'Name',locale)??actionId,exec:unescape(exec)!,icon:unescape(a.get('Icon'))});}
	return {id,path,name:name??id,genericName:localized(g,'GenericName',locale),comment:localized(g,'Comment',locale),icon:unescape(g.get('Icon')),exec:unescape(g.get('Exec')),tryExec:unescape(g.get('TryExec')),terminal:boolean(g.get('Terminal')),pathDirectory:unescape(g.get('Path')),categories:list(g.get('Categories')),keywords:list(localized(g,'Keywords',locale)),hidden:boolean(g.get('Hidden')),noDisplay:boolean(g.get('NoDisplay')),onlyShowIn:list(g.get('OnlyShowIn')),notShowIn:list(g.get('NotShowIn')),startupNotify:boolean(g.get('StartupNotify')),actions};
}
interface Xml {name:string;attrs:Record<string,string>;children:Xml[];text:string}
function xml(text:string):Xml{
	const root:Xml={name:'root',attrs:{},children:[],text:''},stack=[root];
	const decode=(s:string)=>s.replace(/&(amp|lt|gt|quot|apos);/g,(_,entity:string)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}[entity]!));
	for(const token of text.match(/<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<\?[^>]*\?>|<[^>]*>|[^<]+/g)??[]){
		if(token.startsWith('<!')||token.startsWith('<?'))continue;
		if(token.startsWith('</')){if(stack.pop()?.name!==token.slice(2,-1).trim())throw Error('Invalid Garcon menu XML');continue;}
		if(token.startsWith('<')){
			const match=/^<([\w-]+)([\s\S]*?)(\/?)>$/.exec(token);if(!match)throw Error('Invalid Garcon menu XML tag');
			const attrs=Object.fromEntries([...match[2].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(a=>[a[1],decode(a[2]??a[3])]));
			const node={name:match[1],attrs,children:[],text:''};stack.at(-1)!.children.push(node);if(!match[3])stack.push(node);
		}else stack.at(-1)!.text+=decode(token);
	}
	if(stack.length!==1)throw Error('Unclosed Garcon menu XML');
	return root.children.find(n=>n.name==='Menu')??root;
}
const child=(node:Xml,name:string)=>node.children.find(n=>n.name===name);
const rule=(node:Xml,entry:DesktopEntry):boolean=>{
	switch(node.name){
	case 'All':return true;
	case 'Filename':return node.text.trim()===entry.id;
	case 'Category':return entry.categories.includes(node.text.trim());
	case 'And':return node.children.every(n=>rule(n,entry));
	case 'Not':return !node.children.some(n=>rule(n,entry));
	case 'Include':case 'Exclude':case 'Or':return node.children.some(n=>rule(n,entry));
	default:return false;
	}
};
interface SharedGarconBucket {
	roots:Map<string,{gen:number;promise:Promise<DesktopEntry[]>}>;
	directories:Map<string,{gen:number;promise:Promise<({name?:string;icon?:string}&MenuDirectory)|null>}>;
	menus:Map<string,{gen:number;promise:Promise<Xml>}>;
}
const sharedGarconCaches=new WeakMap<SharedArrayBuffer,SharedGarconBucket>();
function getSharedGarconBucket(buffer:SharedArrayBuffer):SharedGarconBucket{
	let bucket=sharedGarconCaches.get(buffer);
	if(!bucket){
		bucket={roots:new Map(),directories:new Map(),menus:new Map()};
		sharedGarconCaches.set(buffer,bucket);
	}
	return bucket;
}
function isMutableGarconPath(path:string,home?:string):boolean{
	const h=home||'/home/user';
	return path===h||path.startsWith(h+'/')||path==='/home'||path.startsWith('/home/')||path==='/tmp'||path.startsWith('/tmp/');
}
function collectDirectoryNames(node:Xml,out:Set<string>):void{
	const dir=child(node,'Directory')?.text.trim();
	if(dir)out.add(dir);
	for(const sub of node.children)if(sub.name==='Menu')collectDirectoryNames(sub,out);
}
export class GuestGarcon implements Garcon{
	private readonly dirs:string[];
	private readonly configDirs:string[];
	private readonly locale:string;
	private readonly listeners=new Set<()=>void>();
	private readonly watches:(()=>void)[]=[];
	private readonly shared?:SharedGarconBucket;
	private readonly changeGen?:Int32Array;
	private appsCache?:Promise<DesktopEntry[]>;
	constructor(private readonly fs:FileSystem,private readonly env:Readonly<Record<string,string>>){
		const home=env.HOME&&env.HOME.startsWith('/')?env.HOME:'/home/user';
		this.dirs=[env.XDG_DATA_HOME||home+'/.local/share',...(env.XDG_DATA_DIRS||'/usr/local/share:/usr/share').split(':')].filter(p=>p.startsWith('/'));
		this.configDirs=[env.XDG_CONFIG_HOME||home+'/.config',...(env.XDG_CONFIG_DIRS||'/etc/xdg').split(':')].filter(p=>p.startsWith('/'));
		this.locale=env.LC_MESSAGES||env.LC_ALL||env.LANG||'C';
		const buffer=(fs as {changeBuffer?:SharedArrayBuffer}).changeBuffer;
		if(buffer instanceof SharedArrayBuffer){
			this.shared=getSharedGarconBucket(buffer);
			this.changeGen=new Int32Array(buffer);
		}
	}
	private currentGen():number{return this.changeGen?Atomics.load(this.changeGen,0):-1;}
	private async text(path:string):Promise<string>{return new TextDecoder().decode(await this.fs.readFile(path));}
	private async scan(path:string,prefix:string,entries:Map<string,DesktopEntry>):Promise<void>{
		let names:string[];
		try{names=await this.fs.readDir(path);}catch{return;}
		const valid=names.filter(name=>!name.includes('/')&&name!=='.'&&name!=='..');
		const results=await Promise.all(valid.map(async name=>{
			const file=path+'/'+name;
			try{
				const info=await this.fs.stat(file);
				if(info.directory)return {dir:true as const,name,file};
				if(!name.endsWith('.desktop'))return undefined;
				if(name==='vibeos-gtk-client.desktop'||name==='gtk3-demo.desktop')return undefined;
				const id=prefix+name;
				if(entries.has(id))return undefined;
				const entry=parseDesktopEntry(id,file,await this.text(file),this.locale);
				return entry?{dir:false as const,id,entry}:undefined;
			}catch{return undefined;}
		}));
		const subdirs:{name:string;file:string}[]=[];
		for(const r of results){
			if(!r)continue;
			if(r.dir)subdirs.push({name:r.name,file:r.file});
			else if(!entries.has(r.id))entries.set(r.id,r.entry);
		}
		for(const sub of subdirs)await this.scan(sub.file,prefix+sub.name+'-',entries);
	}
	private scanRoot(root:string):Promise<DesktopEntry[]>{
		const dirPath=root+'/applications';
		if(this.shared){
			const key=dirPath+'\0'+this.locale;
			const mutable=isMutableGarconPath(dirPath,this.env.HOME);
			const gen=mutable?this.currentGen():0;
			const cached=this.shared.roots.get(key);
			if(cached&&(!mutable||cached.gen===gen))return cached.promise;
			const promise=(async()=>{
				const entries=new Map<string,DesktopEntry>();
				await this.scan(dirPath,'',entries);
				return [...entries.values()];
			})().catch(err=>{
				if(this.shared?.roots.get(key)?.promise===promise)this.shared.roots.delete(key);
				throw err;
			});
			this.shared.roots.set(key,{gen,promise});
			return promise;
		}
		return (async()=>{
			const entries=new Map<string,DesktopEntry>();
			await this.scan(dirPath,'',entries);
			return [...entries.values()];
		})();
	}
	async listApplications(includeHidden=false):Promise<DesktopEntry[]>{
		if(this.shared){
			const batches=await Promise.all(this.dirs.map(root=>this.scanRoot(root)));
			const entries=new Map<string,DesktopEntry>();
			for(const batch of batches){
				for(const entry of batch){
					if(!entries.has(entry.id))entries.set(entry.id,entry);
				}
			}
			const all=[...entries.values()];
			return includeHidden?all:all.filter(e=>!e.hidden);
		}
		if(!this.appsCache){
			this.appsCache=(async()=>{
				const batches=await Promise.all(this.dirs.map(root=>this.scanRoot(root)));
				const entries=new Map<string,DesktopEntry>();
				for(const batch of batches){
					for(const entry of batch){
						if(!entries.has(entry.id))entries.set(entry.id,entry);
					}
				}
				return [...entries.values()];
			})().catch(err=>{this.appsCache=undefined;throw err;});
		}
		const all=await this.appsCache;
		return includeHidden?all:all.filter(e=>!e.hidden);
	}
	private async readMenuFile(path:string):Promise<Xml>{
		if(this.shared){
			const mutable=isMutableGarconPath(path,this.env.HOME);
			const gen=mutable?this.currentGen():0;
			const cached=this.shared.menus.get(path);
			if(cached&&(!mutable||cached.gen===gen))return cached.promise;
			const promise=this.text(path).then(xml).catch(err=>{
				if(this.shared?.menus.get(path)?.promise===promise)this.shared.menus.delete(path);
				throw err;
			});
			this.shared.menus.set(path,{gen,promise});
			return promise;
		}
		return xml(await this.text(path));
	}
	private async readMenu(path?:string):Promise<Xml>{
		if(path)return this.readMenuFile(path);
		for(const root of this.configDirs){try{return await this.readMenuFile(root+'/menus/xfce-applications.menu');}catch{}}
		throw Error('Guest Xfce applications menu not found');
	}
	private async directoryAt(root:string,name:string):Promise<({name?:string;icon?:string}&MenuDirectory)|null>{
		const filePath=root+'/desktop-directories/'+name;
		if(this.shared){
			const key=filePath+'\0'+this.locale;
			const mutable=isMutableGarconPath(filePath,this.env.HOME);
			const gen=mutable?this.currentGen():0;
			const cached=this.shared.directories.get(key);
			if(cached&&(!mutable||cached.gen===gen))return cached.promise;
			const promise=(async()=>{
				try{const g=ini(await this.text(filePath)).get('Desktop Entry');if(g&&g.has('Name'))return {name:localized(g,'Name',this.locale),icon:g.get('Icon'),hidden:boolean(g.get('Hidden')),noDisplay:boolean(g.get('NoDisplay')),onlyShowIn:g.has('OnlyShowIn')?list(g.get('OnlyShowIn')):undefined,notShowIn:g.has('NotShowIn')?list(g.get('NotShowIn')):undefined};}catch{}
				return null;
			})();
			this.shared.directories.set(key,{gen,promise});
			return promise;
		}
		try{const g=ini(await this.text(filePath)).get('Desktop Entry');if(g&&g.has('Name'))return {name:localized(g,'Name',this.locale),icon:g.get('Icon'),hidden:boolean(g.get('Hidden')),noDisplay:boolean(g.get('NoDisplay')),onlyShowIn:g.has('OnlyShowIn')?list(g.get('OnlyShowIn')):undefined,notShowIn:g.has('NotShowIn')?list(g.get('NotShowIn')):undefined};}catch{}
		return null;
	}
	private async directory(name:string):Promise<({name?:string;icon?:string}&MenuDirectory)|null>{
		const candidates=await Promise.all(this.dirs.map(root=>this.directoryAt(root,name)));
		return candidates.find(Boolean)??null;
	}
	async load(menuPath?:string,options?:{pool?:boolean}):Promise<MenuTree>{
		const desktop=(this.env.XDG_CURRENT_DESKTOP||'XFCE').split(':');
		// pool: every matched item, as garcon's item pool holds them, with
		// Hidden, NoDisplay and ShowIn left for the caller to apply the way
		// garcon_menu_item_get_element_visible does. xfce4-appfinder keeps
		// such items as rows (frecency, command icons) while showing none.
		const [xmlRoot,rawEntries]=await Promise.all([
			this.readMenu(menuPath),
			this.listApplications(options?.pool===true),
		]);
		const entries=options?.pool?rawEntries:rawEntries.filter(e=>!e.noDisplay&&(!e.onlyShowIn?.length||e.onlyShowIn.some(d=>desktop.includes(d)))&&!e.notShowIn?.some(d=>desktop.includes(d)));
		const dirNames=new Set<string>();
		collectDirectoryNames(xmlRoot,dirNames);
		const dirMap=new Map<string,({name?:string;icon?:string}&MenuDirectory)|null>(
			await Promise.all([...dirNames].map(async name=>[name,await this.directory(name)] as const))
		);
		const allocated=new Set<string>();
		const build=(node:Xml,parent:string):MenuTree=>{
			const id=child(node,'Name')?.text.trim()??'',dir=child(node,'Directory')?.text.trim();
			const info=dir?dirMap.get(dir)??null:null;
			const included=node.children.filter(n=>n.name==='Include'),excluded=node.children.filter(n=>n.name==='Exclude');
			const items=entries.filter(e=>(!child(node,'OnlyUnallocated')||!allocated.has(e.id))&&included.some(n=>rule(n,e))&&!excluded.some(n=>rule(n,e)));
			for(const e of items)allocated.add(e.id);
			const menus:MenuTree[]=[];
			for(const menu of node.children.filter(n=>n.name==='Menu')){const tree=build(menu,parent+'/'+id);if(options?.pool||tree.children.length)menus.push(tree);}
			// The item pool and submenu list exist independently of the
			// presentation layout. Appfinder walks both, not get_elements().
			if(options?.pool)return {id:parent+'/'+id,name:info?.name??id,icon:info?.icon,directory:info,
				children:[...items.map(entry=>({kind:'item' as const,entry})),...menus.map(m=>({kind:'menu' as const,...m}))]};
			const children:MenuNode[]=[],remainingItems=new Map(items.map(e=>[e.id,e])),remainingMenus=new Map(menus.map(m=>[m.id.split('/').at(-1)!,m]));
			const layout=child(node,'Layout')??child(node,'DefaultLayout');
			// garcon-menu.c:layout_elements_collect checks the entire layout,
			// including names *after* a Merge. Explicit entries stay reserved
			// until their Filename/Menuname slot, independent of merge order.
			const reservedItems=new Set(layout?.children.filter(n=>n.name==='Filename').map(n=>n.text.trim())??[]);
			const reservedMenus=new Set(layout?.children.filter(n=>n.name==='Menuname').map(n=>n.text.trim())??[]);
			const appendMerge=(type:string)=>{
				const merged:{key:string;name:string;node:MenuNode}[]=[];
				if(type!=='files')for(const [key,m] of remainingMenus)if(!reservedMenus.has(key))merged.push({key,name:m.name,node:{kind:'menu',...m}});
				if(type!=='menus')for(const [key,e] of remainingItems)if(!reservedItems.has(key))merged.push({key,name:e.name,node:{kind:'item',entry:e}});
				for(const {key,node:entry} of merged.sort((a,b)=>a.name.localeCompare(b.name))){children.push(entry);if(entry.kind==='menu')remainingMenus.delete(key);else remainingItems.delete(key);}
			};
			if(layout){for(const n of layout.children){
				const name=n.text.trim();
				if(n.name==='Filename'){const e=remainingItems.get(name);if(e){children.push({kind:'item',entry:e});remainingItems.delete(name);}}
				else if(n.name==='Menuname'){const m=remainingMenus.get(name);if(m){children.push({kind:'menu',...m});remainingMenus.delete(name);}}
				else if(n.name==='Separator')children.push({kind:'separator'});
				else if(n.name==='Merge')appendMerge(n.attrs.type??'all');
			}}else{appendMerge('menus');appendMerge('files');}
			const cleaned=children.filter((n,i)=>n.kind!=='separator'||i>0&&children[i-1].kind!=='separator'&&children.slice(i+1).some(m=>m.kind!=='separator'));
			return {id:parent+'/'+id,name:info?.name??id,icon:info?.icon,directory:info,children:info?.hidden?[]:cleaned};
		};
		return build(xmlRoot,'');
	}
	subscribe(callback:()=>void):()=>void{
		if(!this.listeners.size){
			for(const path of [...this.dirs.flatMap(p=>[p+'/applications',p+'/desktop-directories']),...this.configDirs.map(p=>p+'/menus')])
				if(path.startsWith('/'))this.watches.push(this.fs.watch(path,()=>{
					this.appsCache=undefined;
					if(this.shared){
						for(const key of this.shared.roots.keys())if(key.startsWith(path+'\0'))this.shared.roots.delete(key);
						for(const key of this.shared.directories.keys())if(key.startsWith(path+'/'))this.shared.directories.delete(key);
						for(const key of this.shared.menus.keys())if(key.startsWith(path+'/'))this.shared.menus.delete(key);
					}
					for(const listener of [...this.listeners])listener();
				}));
		}
		this.listeners.add(callback);return()=>{this.listeners.delete(callback);if(!this.listeners.size)for(const stop of this.watches.splice(0))stop();};
	}
	dispose():void{this.appsCache=undefined;for(const stop of this.watches.splice(0))stop();this.listeners.clear();}
}
