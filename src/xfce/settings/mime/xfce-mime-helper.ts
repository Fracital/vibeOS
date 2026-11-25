// xfce4-settings/dialogs/mime-settings/xfce-mime-helper.c
// aacc6077e924fc0947b906b5a45e1d86526bb6a1; GPL-2.0-or-later.
// Helper construction and resource database. Process exit observation and
// startup notification require the guest process service, not a browser timer.
import type { FileSystem } from '../../../vgtk/platform';
import { ini } from '../../../vgtk/platform/guestIcons';

export const categories=['WebBrowser','MailReader','FileManager','TerminalEmulator','TextEditor','ImageViewer','AudioPlayer','VideoPlayer'] as const;
export type Category=typeof categories[number];
export interface Helper {id:string;category:Category;name:string;icon?:string;startupNotify:boolean;commands:string[];commandsWithFlag:string[];commandsWithParameter:string[]}
const split=(s:string)=>s.split(';').filter(Boolean);
const substitute=(commands:string,binary?:string)=>split(commands).map(c=>binary===undefined?c:c.replaceAll('%B',binary));
export function categoryFromString(value:string):Category|undefined{return categories.find(c=>c.toLowerCase()===value.toLowerCase());}
export async function parseHelper(id:string,text:string,locale:string,findBinary:(name:string)=>Promise<string|undefined>):Promise<Helper|undefined>{
	const g=ini(text).get('Desktop Entry');
	if(!g||g.get('Type')!=='X-XFCE-Helper')return;
	const category=categoryFromString(g.get('X-XFCE-Category')??'');
	const lang=locale.replace(/\.[^@]+/,'');
	const name=g.get('Name['+lang+']')??g.get('Name['+lang.split(/[_@]/)[0]+']')??g.get('Name');
	const cmd=g.get('X-XFCE-Commands'),param=g.get('X-XFCE-CommandsWithParameter');
	if(!category||!name||cmd===undefined||param===undefined)return;
	let binary:string|undefined;
	if(cmd.includes('%B')||param.includes('%B')){
		for(const bin of split(g.get('X-XFCE-Binaries')??'')){binary=await findBinary(bin);if(binary)break;}
		if(!binary)return;
	}
	let commands=substitute(cmd,binary);
	if(commands[0]==='env'){
		const replaced=substitute(param.replaceAll('%s','').replaceAll('""',''),binary);
		if(replaced.length&&replaced[0]!=='env')commands=replaced;
	}
	const commandsWithParameter=substitute(param,binary);
	if(!commands.length||!commandsWithParameter.length)return;
	return {id,category,name,icon:g.get('Icon')||undefined,startupNotify:g.get('StartupNotify')?.toLowerCase()==='true',commands,commandsWithFlag:substitute(cmd.replaceAll(';',' %s;'),binary),commandsWithParameter};
}
export function helperCommands(helper:Helper,parameter?:string):string[]{
	const p=parameter?.startsWith('mailto:')?parameter.slice(7):parameter;
	const cmds=p?.startsWith('-')?helper.commandsWithFlag:p?helper.commandsWithParameter:helper.commands;
	return cmds.map(c=>p?c.replaceAll('%s',p):c);
}
const safeId=(id:string)=>!!id&&!/[\/\\\0\r\n]/.test(id)&&id!=='.'&&id!=='..';
const dirs=(value:string|undefined,defaults:string)=> (value||defaults).split(':').filter(p=>p.startsWith('/'));
const decode=(data:Uint8Array)=>new TextDecoder().decode(data);
export class HelperDatabase {
	private cache=new Map<string,Helper>();
	readonly dataDirs:string[];
	readonly configDirs:string[];
	constructor(private fs:FileSystem,private env:Readonly<Record<string,string>>){
		const home=env.HOME||'/home/user';
		this.dataDirs=[env.XDG_DATA_HOME||home+'/.local/share',...dirs(env.XDG_DATA_DIRS,'/usr/local/share:/usr/share')];
		this.configDirs=[env.XDG_CONFIG_HOME||home+'/.config',...dirs(env.XDG_CONFIG_DIRS,'/etc/xdg')];
	}
	private async read(path:string):Promise<string|undefined>{try{return decode(await this.fs.readFile(path));}catch{return undefined;}}
	private async findBinary(name:string):Promise<string|undefined>{
		for(const path of name.includes('/')?[name]:dirs(this.env.PATH,'/usr/local/bin:/usr/bin:/bin').map(d=>d+'/'+name)){
			try{const st=await this.fs.stat(path);if(!st.directory&&(st.executable??!!((st.mode??0)&0o111)))return path;}catch{}
		}
	}
	async lookup(category:Category,id:string):Promise<Helper|undefined>{
		if(!safeId(id))return;
		let helper=this.cache.get(id);
		if(!helper){
			for(const root of this.dataDirs){
				const text=await this.read(root+'/xfce4/helpers/'+id+'.desktop');
				if(text===undefined)continue;
				helper=await parseHelper(id,text,this.env.LC_ALL||this.env.LC_MESSAGES||this.env.LANG||'C',bin=>this.findBinary(bin));
				break;
			}
			if(helper)this.cache.set(id,helper);
		}
		return helper?.category===category?helper:undefined;
	}
	async getAll(category:Category):Promise<Helper[]>{
		const ids=new Set<string>();
		for(const root of this.dataDirs){try{for(const file of await this.fs.readDir(root+'/xfce4/helpers'))if(file.endsWith('.desktop'))ids.add(file.slice(0,-8));}catch{}}
		const helpers:Helper[]=[];
		for(const id of ids){const h=await this.lookup(category,id);if(h)helpers.push(h);}
		return helpers.sort((a,b)=>a.name.localeCompare(b.name));
	}
	async getDefault(category:Category):Promise<Helper|undefined>{
		for(const root of this.configDirs){
			const text=await this.read(root+'/xfce4/helpers.rc');
			if(text===undefined)continue;
			const id=ini('[helpers]\n'+text).get('helpers')?.get(category);
			if(id===undefined)continue;
			return await this.lookup(category,id)??(id==='Thunar'?await this.lookup(category,'thunar'):undefined);
		}
	}
}
