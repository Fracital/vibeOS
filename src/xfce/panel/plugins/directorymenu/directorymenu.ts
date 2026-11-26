// xfce4-panel e801d6e2, plugins/directorymenu/directorymenu.c.
// GPL-2.0-or-later. Enumerate only on menu load; guest paths stay in worker.
import type { DesktopEntry, FileInfo, PlatformServices } from '../../../../vgtk/platform/index.ts';
import { desktopEntryFromText } from '../../../../dom/desktopEntry.ts';
import type { PanelProperties } from '../../panel-application.ts';

export type DirectoryAction = 'open' | 'terminal' | 'new-folder' | 'new-document' | 'launch';
export interface DirectoryItem { kind: 'action' | 'directory' | 'file' | 'separator'; label: string; path: string; icon: string; action?: DirectoryAction; tooltip?: string }
export interface DirectoryState { path: string; icon: string }
export function patternMatches(pattern: string, name: string): boolean {
	const regex = Array.from(pattern, c => c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
	return new RegExp('^' + regex + '$', 'su').test(name);
}
export function sortDirectoryEntries(entries: { name: string; info: FileInfo }[], modified: boolean, reversed: boolean) {
	const hidden = (e: {name:string;info:FileInfo}) => e.info.hidden || e.name.startsWith('.');
	return entries.sort((a,b) => Number(b.info.directory)-Number(a.info.directory)
		|| Number(Boolean(hidden(b)))-Number(Boolean(hidden(a)))
		|| (reversed ? -1 : 1) * (modified && a.info.mtime!==null && b.info.mtime!==null && a.info.mtime !== b.info.mtime ? b.info.mtime-a.info.mtime : a.name.localeCompare(b.name,undefined,{numeric:true})));
}
export class DirectoryMenuPlugin {
	private readonly path: string;
	private readonly patterns: string[];
	private readonly desktopEntries = new Map<string, DesktopEntry>();
	private readonly urls: string[] = [];
	private readonly locale: string;
	private readonly allowed = new Set<string>();
	constructor(private readonly services: Pick<PlatformServices,'fs'|'icons'|'launcher'|'env'>,
		private readonly properties: PanelProperties, private readonly scale: number, private readonly iconSize: number) {
		const base = String(properties['base-directory'] || services.env.HOME || '/home/user');
		this.path = base.startsWith('file://') ? decodeURIComponent(new URL(base).pathname) : base;
		this.patterns = String(properties['file-pattern'] ?? '').split(';').filter(Boolean);
		this.locale = services.env.LC_ALL || services.env.LC_MESSAGES || services.env.LANG || 'C';
		this.allowed.add(this.path);
	}
	private async icon(name: string, size = 16): Promise<string> {
		if(name.startsWith('/')) {
			try { const resource=await this.services.fs.openUrl(name);this.urls.push(resource.releaseId);return resource.url; } catch {return '';}
		}
		return (await this.services.icons.lookup(name,size,this.scale))?.url ?? '';
	}
	async snapshot(): Promise<DirectoryState> {return {path:this.path,icon:await this.icon(String(this.properties['icon-name'] || 'folder'),this.iconSize)};}
	async menuLoad(path: string): Promise<DirectoryItem[]> {
		if(!this.allowed.has(path))return [];
		const items:DirectoryItem[]=[];
		const actions: [DirectoryAction,string,string,string][] = [
			['open','open-folder','Open Folder','folder-open'],
			['terminal','open-in-terminal','Open in Terminal','utilities-terminal'],
			['new-folder','new-folder','Create Folder...','folder-new'],
			['new-document','new-document','Create Text Document...','document-new'],
		];
		for(const [action,property,label,icon] of actions)if(this.properties[property]!==false)
			items.push({kind:'action',action,label,path,icon:await this.icon(icon)});
		const entries: {name:string;info:FileInfo}[]=[];
		for(const name of await this.services.fs.readDir(path)){
			if(name==='.'||name==='..'||name.includes('/'))continue;
			const full=path.replace(/\/$/,'')+'/'+name;
			let info:FileInfo;
			try {info=await this.services.fs.stat(full);} catch {continue;}
			if(this.properties['hidden-files']!==true&&(info.hidden||name.startsWith('.')))continue;
			if(!info.directory&&!this.patterns.some(pattern=>patternMatches(pattern,name)))continue;
			entries.push({name,info});
		}
		if(entries.length&&(this.properties['open-folder']!==false||this.properties['open-in-terminal']!==false))
			items.push({kind:'separator',label:'',path,icon:''});
		for(const {name,info} of sortDirectoryEntries(entries,Number(this.properties['sort-mode'])===1,this.properties['sort-reversed']===true)){
			const full=path.replace(/\/$/,'')+'/'+name;
			let label=name,icon=info.directory?'folder':(info.mimeType||'application/octet-stream').replace('/','-'),tooltip:string|undefined;
			if(!info.directory&&name.endsWith('.desktop')){
				try {
					const entry=desktopEntryFromText(name,full,new TextDecoder().decode(await this.services.fs.readFile(full)),this.locale);
					if(!entry||entry.hidden||entry.noDisplay)continue;
					this.desktopEntries.set(full,{...entry,pathDirectory:entry.workingDirectory});
					label=entry.name;icon=entry.icon||'application-x-executable';tooltip=entry.comment;
				}catch{continue;}
			}
			this.allowed.add(full);
			items.push({kind:info.directory?'directory':'file',action:info.directory?undefined:'launch',label,path:full,icon:await this.icon(icon),tooltip});
		}
		return items;
	}
	async activate(action: DirectoryAction,path: string): Promise<void> {
		if(!this.allowed.has(path))return;
		const uri='file://'+path.split('/').map(encodeURIComponent).join('/');
		if(action==='open')await this.services.launcher.spawn(['exo-open','--launch','FileManager',path],{cwd:path});
		else if(action==='terminal')await this.services.launcher.spawn(['exo-open','--launch','TerminalEmulator'],{cwd:path});
		else if(action==='launch'){
			const entry=this.desktopEntries.get(path);
			if(entry)await this.services.launcher.launch(entry);
			else await this.services.launcher.openUri(uri);
		}
	}
	async create(path: string,name: string,folder: boolean,open: boolean): Promise<void> {
		if(!this.allowed.has(path)||!name||name==='.'||name==='..'||name.includes('/')||name.includes('\0'))return;
		const full=path.replace(/\/$/,'')+'/'+name;
		if(await this.services.fs.stat(full).then(()=>true,()=>false))throw Error('File already exists: '+full);
		if(folder)await this.services.fs.mkdir(full);
		else await this.services.fs.writeFile(full,new Uint8Array());
		this.allowed.add(full);
		if(open)await this.activate(folder?'open':'launch',full);
	}
	dispose():void { for(const id of this.urls)this.services.fs.releaseUrl(id);this.urls.length=0; }
}
