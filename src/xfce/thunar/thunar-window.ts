// Thunar 4.21.7 c5787ce8, thunar/thunar-window.c (init, location bar,
// history, pane and preference binding). GPL-2.0-or-later; see THUNAR.LICENSE.
// Diagnostic single details window. Tabs, split view, search, job actions,
// device monitor, application ownership and window placement remain pending.
import { createStandardViewSession, isThunarViewType } from './thunar-standard-view';
import { ThunarShortcutsModel } from './thunar-shortcuts-model';
import { localLocation, GioError } from './thunar-file';
import { createFiles, childPath, makeDirectories, type ExclusiveTreeOperations } from './thunar-io-jobs';
import { nextNewFileNameRaw } from './thunar-util';
import { ThunarClipboardManager, type FileClipboard } from './thunar-clipboard-manager';
import { ThunarPathEntry, pathEntryText } from './thunar-path-entry';
import { activateLocation } from './thunar-location-entry';
import { ThunarLocationButtonsModel, type LocationButtonRow } from './thunar-location-buttons';
import type { ConflictResponse } from './thunar-transfer-job';
import type { CloneValue, WorkerContext, WorkerProgram, ProgramMessage } from '../../vgtk/shell';
export interface WindowSettings {
	menubar:boolean;statusbar:boolean;showHidden:boolean;separator:number;
	toolbar:string;smallIcons:boolean;icons:Record<string,string>;locationIcon:string;locationStyle:string;locationButtons:LocationButtonRow[];
}
const toolbarIcons:Record<string,string>={
	'path-left':'pan-start','path-right':'pan-end','path-edit':'document-edit',
	back:'go-previous',forward:'go-next','open-parent':'go-up','open-home':'go-home',
	search:'system-search',reload:'view-refresh','new-tab':'tab-new','new-window':'window-new',
	'zoom-out':'zoom-out','zoom-in':'zoom-in','zoom-reset':'zoom-original',
	'show-hidden':'view-hidden','view-as-icons':'view-grid','view-as-detailed-list':'view-list',
};
export async function createThunarWindowWorker(context:WorkerContext):Promise<WorkerProgram>{
	const session=await createStandardViewSession(context);
	const {view,preferences:prefs,files,metadata,home,scale}=session;
	const {services}=context;
	const transferFS:typeof services.fs&ExclusiveTreeOperations=services.fs;
	const pathEntry=new ThunarPathEntry(services.fs,files,services.env,async file=>{
		if(file)return await metadata.icon(file,16,scale()).catch(()=>undefined)??'';
		const symbolic=prefs.getProperty<boolean>('misc-symbolic-icons-in-toolbar');
		return (await services.icons.lookup(symbolic?'dialog-error-symbolic':'dialog-error',16,scale()).catch(()=>undefined))?.url??'';
	});
	const desktop=(await metadata.getSpecialDirs()).get('DESKTOP')??null;
	const pathButtons=new ThunarLocationButtonsModel(files,home,async file=>{
		const name=file.path==='/'?'drive-harddisk':file.isHome(home)?'user-home':desktop!==null&&file.isDesktop(desktop)?'user-desktop':null;
		if(name&&prefs.getProperty<boolean>('misc-symbolic-icons-in-toolbar')){
			const icon=await services.icons.lookup(name+'-symbolic',16,scale(),{symbolic:true}).catch(()=>undefined);
			if(icon)return icon.url;
		}
		return await metadata.icon(file,16,scale()).catch(()=>undefined)??'';
	},desktop);
	let visiblePathButtons:ReadonlySet<string>|undefined;
	let pathGeneration=0;
	let generation=0,disposed=false;
	const sharedClipboard=(services as typeof services & {fileClipboard?:FileClipboard}).fileClipboard;
	const clipboard=sharedClipboard?new ThunarClipboardManager(sharedClipboard,services.fs):undefined;
	let job:AbortController|undefined;
	let conflict:{id:number;resolve:(response:ConflictResponse)=>void}|undefined;
	let patternRequest:{id:number;directory:string|null}|undefined;
	let requestId=0,createRequest:{id:number;directory:string;folder:boolean}|undefined;
	let actionGeneration=0;
	const publishActions=async()=>{
		const id=++actionGeneration;
		const dir=view.getCurrentDirectory();
		const writable=dir?.path!==null&&dir?.isWritable()===true;
		const canPaste=!!clipboard&&await clipboard.getCanPaste().catch(()=>false);
		const canPasteAsLink=!!clipboard&&await clipboard.getCanPasteAsLink().catch(()=>false);
		if(disposed||id!==actionGeneration)return;
		const copy=!!clipboard&&view.getSelectedFiles().length>0&&!job;
		context.send('file-actions',{create:!!services.fs.createExclusive&&writable&&!job,folder:!!transferFS.mkdirExclusive&&writable&&!job,copy,cut:copy&&!!transferFS.renameNoReplace,paste:writable&&canPaste&&!job,pasteLink:writable&&canPasteAsLink&&!job});
	};
	const stopClipboard=clipboard?.subscribe(()=>void publishActions());
	view.connect('state-changed',()=>void publishActions());
	const startJob=(directory:string,operation:(signal:AbortSignal,completed:(path:string)=>void)=>Promise<unknown>)=>{
		if(job||disposed)return;
		const controller=new AbortController(),created:string[]=[];
		job=controller;void publishActions();
		void (async()=>{
			try{await operation(controller.signal,path=>created.push(path))}
			catch(error){if(!disposed)context.send('operation-error',error instanceof Error?error.message:String(error))}
			finally{
				if(job===controller)job=undefined;
				if(!disposed&&created.length&&view.getCurrentDirectory()?.path===directory){
					await view.reload();
					if(!disposed&&view.getCurrentDirectory()?.path===directory)view.setSelectedFiles(created.map(path=>localLocation(path).uri));
				}
				if(!disposed)void publishActions();
			}
		})().catch(error=>{if(!disposed)context.send('error',String(error))});
	};
	const askConflict=(source:string,destination:string):Promise<ConflictResponse>=>{
		if(disposed)return Promise.resolve('cancel');
		return new Promise(resolve=>{
			const id=++requestId;conflict={id,resolve};
			context.send('copy-conflict',{id,source,destination});
		});
	};

	const shortcuts=new ThunarShortcutsModel(services.fs,files,metadata,services.icons,prefs,services.env,scale,rows=>context.send('shortcuts',rows as unknown as CloneValue));
	const publish=async()=>{
		const id=++generation,smallIcons=prefs.getProperty<boolean>('misc-small-toolbar-icons');
		const symbolic=prefs.getProperty<boolean>('misc-symbolic-icons-in-toolbar');
		const icons:Record<string,string>={};
		await Promise.all(Object.entries(toolbarIcons).map(async([action,name])=>{
			const result=await services.icons.lookup(symbolic?name+'-symbolic':name,smallIcons?16:24,scale(),{symbolic}).catch(()=>undefined)
				??await services.icons.lookup(name,smallIcons?16:24,scale()).catch(()=>undefined);
			icons[action]=result?.url??'';
		}));
		const directory=view.getCurrentDirectory(),locationIcon=directory?await metadata.icon(directory,16,scale()).catch(()=>undefined):undefined;
		const locationStyle=prefs.getProperty<string>('last-location-bar');
		const locationButtons=locationStyle==='ThunarLocationButtons'?await pathButtons.setCurrentDirectory(directory,visiblePathButtons):[];
		if(disposed||id!==generation)return;
		const state:WindowSettings={menubar:prefs.getProperty('last-menubar-visible'),statusbar:prefs.getProperty('last-statusbar-visible'),showHidden:prefs.getProperty('last-show-hidden'),separator:prefs.getProperty('last-separator-position'),toolbar:prefs.getProperty('last-toolbar-items'),smallIcons,icons,locationIcon:locationIcon??'',locationStyle,locationButtons};
		context.send('window-settings',state as unknown as CloneValue);
	};
	const prefSignals=['last-menubar-visible','last-statusbar-visible','last-show-hidden','last-separator-position','last-toolbar-items','last-location-bar','misc-small-toolbar-icons','misc-symbolic-icons-in-toolbar'].map(name=>prefs.connect('notify::'+name,()=>void publish()));
	view.connect('notify::current-directory',()=>void publish());
	const stopIcons=services.icons.subscribe(()=>{void publish();void shortcuts.reload()});
	const stopScale=services.display.subscribe(()=>{void publish();void shortcuts.reload()});
	let started=false;
	return {
		async receive(message:ProgramMessage){
			try{
				switch(message.type){
					case 'window-init':
						if(started)return;
						started=true;shortcuts.start();
						{
							const preferred=prefs.getProperty<string>('default-view'),last=prefs.getProperty<string>('last-view');
							view.setViewType(isThunarViewType(preferred)?preferred:isThunarViewType(last)?last:'ThunarIconView');
						}
						await view.navigate(typeof message.payload==='string'&&message.payload?message.payload:home);
						await publish();await publishActions();return;
					case 'home':await view.navigate(home);return;
					case 'view-type':
						if(isThunarViewType(message.payload)){view.setViewType(message.payload);await prefs.set('last-view',message.payload)}
						return;
					case 'zoom-in':await view.zoom(1);return;
					case 'zoom-out':await view.zoom(-1);return;
					case 'zoom-reset':await view.zoom(0);return;
					case 'path-buttons-visible':
						if(Array.isArray(message.payload)&&message.payload.every(x=>typeof x==='string'))visiblePathButtons=new Set(message.payload as string[]);return;
					case 'location-style':{
						const style=message.payload;
						if(style==='ThunarLocationButtons'||style==='ThunarLocationEntry')await prefs.set('last-location-bar',style===prefs.getProperty('last-location-bar')?'void':style);
						return;
					}
					case 'path-entry-changed':{
						const data=message.payload as {id?:number;text?:string;append?:boolean;tab?:boolean}|undefined;
						if(typeof data?.id!=='number'||typeof data.text!=='string')return;
						const generation=++pathGeneration,directory=view.getCurrentDirectory()?.path??null;
						void pathEntry.changed(data.text,directory).then(result=>{
							if(!disposed&&generation===pathGeneration&&directory===(view.getCurrentDirectory()?.path??null))
								context.send('path-entry-result',{...result,id:data.id!,append:!!data.append,tab:!!data.tab} as unknown as CloneValue);
						}).catch(()=>{});
						return;
					}
					case 'location-activate':{
						if(typeof message.payload!=='string')return;
						pathGeneration++;
						await activateLocation(message.payload,pathEntry,files,view);
						const directory=view.getCurrentDirectory();
						context.send('location-reset',pathEntryText(directory));
						context.send('focus-current-view');return;
					}
					case 'request-create-folder':
					case 'request-create-file':{
						const folder=message.type==='request-create-folder';
						const dir=view.getCurrentDirectory();
						if(job||!(folder?transferFS.mkdirExclusive:services.fs.createExclusive)||!dir?.path||!dir.isWritable())return;
						const directory=dir.path,id=++requestId;
						const names=new Set(await services.fs.readDir(directory));
						if(disposed||view.getCurrentDirectory()?.path!==directory)return;
						const icon=await services.icons.lookup(folder?'folder':'text-x-generic',48,scale()).catch(()=>undefined);
						if(disposed||view.getCurrentDirectory()?.path!==directory)return;
						createRequest={id,directory,folder};
						context.send('create-file-dialog',{id,folder,name:nextNewFileNameRaw(names,folder?'New Folder':'New Empty File','new',folder),iconUrl:icon?.url??''});
						return;
					}
					case 'create-file-response':{
						const data=message.payload as {id?:number;name?:string}|undefined;
						if(!createRequest||data?.id!==createRequest.id)return;
						const {directory,folder}=createRequest;createRequest=undefined;
						if(typeof data?.name!=='string')return;
						const path=childPath(directory,data.name);
						startJob(directory,(signal,completed)=>folder?makeDirectories(transferFS,[path],signal,completed):createFiles(services.fs,[path],undefined,signal,completed));
						return;
					}
					case 'cut-files':
					case 'copy-files':
						if(clipboard&&!job&&(message.type!=='cut-files'||transferFS.renameNoReplace))await clipboard.copyFiles(view.getSelectedFiles(),message.type==='cut-files');
						await publishActions();return;
					case 'paste-link':
					case 'paste-files':{
						const dir=view.getCurrentDirectory();
						if(!clipboard||!dir?.path||!dir.isWritable()||job)return;
						const directory=dir.path;
						startJob(directory,(signal,completed)=>clipboard.pasteFiles(directory,{signal,ask:askConflict,onCopied:(_source,path)=>completed(path)},message.type==='paste-link'));
						return;
					}
					case 'copy-conflict-response':{
						const data=message.payload as {id?:number;response?:ConflictResponse}|undefined;
						if(conflict&&data?.id===conflict.id){
							const current=conflict;conflict=undefined;
							current.resolve(data.response==='rename'||data.response==='skip'?data.response:'cancel');
						}
						return;
					}
					case 'toggle-show-hidden':await prefs.set('last-show-hidden',!prefs.getProperty('last-show-hidden'));return;
					case 'toggle-menubar':await prefs.set('last-menubar-visible',!prefs.getProperty('last-menubar-visible'));return;
					case 'toggle-statusbar':await prefs.set('last-statusbar-visible',!prefs.getProperty('last-statusbar-visible'));return;
					case 'paned-position':if(typeof message.payload==='number')await prefs.set('last-separator-position',Math.max(0,Math.round(message.payload)));return;
					case 'select-all':view.selectAllFiles();return;
					case 'select-none':view.unselectAllFiles();return;
					case 'invert-selection':view.invertSelection();context.send('focus-current-view');return;
					case 'request-select-pattern':{
						const directory=view.getCurrentDirectory()?.uri??null,id=++requestId;
						const icon=await services.icons.lookup('dialog-information',16,scale()).catch(()=>undefined);
						if(disposed||directory!==(view.getCurrentDirectory()?.uri??null))return;
						patternRequest={id,directory};context.send('select-pattern-dialog',{id,iconUrl:icon?.url??''});return;
					}
					case 'select-pattern-response':{
						const data=message.payload as {id?:number;pattern?:string;caseSensitive?:boolean;matchDiacritics?:boolean}|undefined;
						if(!patternRequest||data?.id!==patternRequest.id)return;
						const request=patternRequest;patternRequest=undefined;
						if(typeof data.pattern!=='string'||request.directory!==(view.getCurrentDirectory()?.uri??null))return;
						const pattern=/[*?]/.test(data.pattern)?data.pattern:'*'+data.pattern+'*';
						view.setSelectionFromView(view.model.getPathsForPattern(pattern,data.caseSensitive===true,data.matchDiacritics===true));
						context.send('focus-current-view');return;
					}
					case 'open-root':await view.navigate(localLocation('/').uri);return;
					default:await session.receive(message);
				}
			}catch(error){context.send('error',error instanceof Error?error.message:String(error))}
		},
		dispose(){disposed=true;generation++;job?.abort();conflict?.resolve('cancel');conflict=undefined;createRequest=undefined;patternRequest=undefined;stopClipboard?.();stopIcons();stopScale();shortcuts.dispose();for(const id of prefSignals)prefs.disconnect(id);session.dispose()},
	};
}
