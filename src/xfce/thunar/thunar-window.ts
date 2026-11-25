// Thunar 4.21.7 c5787ce8, thunar/thunar-window.c (init, location bar,
// history, pane and preference binding). GPL-2.0-or-later; see THUNAR.LICENSE.
// Diagnostic single details window. Tabs, split view, search, job actions,
// device monitor, application ownership and window placement remain pending.
import { createStandardViewSession, isThunarViewType } from './thunar-standard-view';
import { ThunarShortcutsModel } from './thunar-shortcuts-model';
import { localLocation } from './thunar-file';
import type { CloneValue, WorkerContext, WorkerProgram, ProgramMessage } from '../../vgtk/shell';
export interface WindowSettings {
	menubar:boolean;statusbar:boolean;showHidden:boolean;separator:number;
	toolbar:string;smallIcons:boolean;icons:Record<string,string>;locationIcon:string;
}
const toolbarIcons:Record<string,string>={
	back:'go-previous',forward:'go-next','open-parent':'go-up','open-home':'go-home',
	search:'system-search',reload:'view-refresh','new-tab':'tab-new','new-window':'window-new',
	'zoom-out':'zoom-out','zoom-in':'zoom-in','zoom-reset':'zoom-original',
	'show-hidden':'view-hidden','view-as-icons':'view-grid','view-as-detailed-list':'view-list',
};
export async function createThunarWindowWorker(context:WorkerContext):Promise<WorkerProgram>{
	const session=await createStandardViewSession(context);
	const {view,preferences:prefs,files,metadata,home,scale}=session;
	const {services}=context;
	let generation=0,disposed=false;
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
		if(disposed||id!==generation)return;
		const state:WindowSettings={menubar:prefs.getProperty('last-menubar-visible'),statusbar:prefs.getProperty('last-statusbar-visible'),showHidden:prefs.getProperty('last-show-hidden'),separator:prefs.getProperty('last-separator-position'),toolbar:prefs.getProperty('last-toolbar-items'),smallIcons,icons,locationIcon:locationIcon??''};
		context.send('window-settings',state as unknown as CloneValue);
	};
	const prefSignals=['last-menubar-visible','last-statusbar-visible','last-show-hidden','last-separator-position','last-toolbar-items','misc-small-toolbar-icons','misc-symbolic-icons-in-toolbar'].map(name=>prefs.connect('notify::'+name,()=>void publish()));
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
						await publish();return;
					case 'home':await view.navigate(home);return;
					case 'view-type':
						if(isThunarViewType(message.payload)){view.setViewType(message.payload);await prefs.set('last-view',message.payload)}
						return;
					case 'zoom-in':await view.zoom(1);return;
					case 'zoom-out':await view.zoom(-1);return;
					case 'zoom-reset':await view.zoom(0);return;
					case 'location-activate':{
						if(typeof message.payload!=='string')return;
						const text=message.payload.startsWith('~/')?home+message.payload.slice(1):message.payload==='~'?home:message.payload;
						const file=await files.getForUri(text,view.getCurrentDirectory()?.path??home);
						if(file.isDirectory())await view.setCurrentDirectory(file);
						else await services.launcher.openUri(file.uri);
						return;
					}
					case 'toggle-show-hidden':await prefs.set('last-show-hidden',!prefs.getProperty('last-show-hidden'));return;
					case 'toggle-menubar':await prefs.set('last-menubar-visible',!prefs.getProperty('last-menubar-visible'));return;
					case 'toggle-statusbar':await prefs.set('last-statusbar-visible',!prefs.getProperty('last-statusbar-visible'));return;
					case 'paned-position':if(typeof message.payload==='number')await prefs.set('last-separator-position',Math.max(0,Math.round(message.payload)));return;
					case 'select-all':view.setSelectedFiles(view.model.getFiles().map(file=>file.uri));return;
					case 'select-none':view.setSelectedFiles([]);return;
					case 'open-root':await view.navigate(localLocation('/').uri);return;
					default:await session.receive(message);
				}
			}catch(error){context.send('error',error instanceof Error?error.message:String(error))}
		},
		dispose(){disposed=true;generation++;stopIcons();stopScale();shortcuts.dispose();for(const id of prefSignals)prefs.disconnect(id);session.dispose()},
	};
}
