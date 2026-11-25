import type { DisplayInfo, MonitorInfo } from '../display';
import type { WindowList, WindowInfo, WindowEvent, WorkspaceInfo } from './types';
import type { NativeRpc } from './rpc';
export interface WmSnapshot {windows:WindowInfo[];workspaces:WorkspaceInfo[];workspace:number;showingDesktop:boolean;monitors:MonitorInfo[];activeMonitor?:string}
export function createWmClient(rpc:NativeRpc,snapshot:WmSnapshot){
	let state=structuredClone(snapshot);
	const windowListeners=new Set<(event:WindowEvent)=>void>(),displayListeners=new Set<(monitors:MonitorInfo[])=>void>();
	const offWindow=rpc.on('wm.event',(event:WindowEvent)=>{
		switch(event.type){
		case 'added':case 'changed':state.windows=state.windows.filter(w=>w.id!==event.window.id).concat(event.window);break;
		case 'removed':state.windows=state.windows.filter(w=>w.id!==event.id);break;
		case 'workspace-changed':state.workspace=event.workspace;break;
		case 'workspaces-changed':state.workspaces=event.workspaces;break;
		case 'showing-desktop-changed':state.showingDesktop=event.showing;break;
		}
		for(const listener of [...windowListeners])listener(structuredClone(event));
	});
	const offDisplay=rpc.on('wm.monitors',(monitors:MonitorInfo[],active?:string)=>{
		state.monitors=monitors;state.activeMonitor=active;
		for(const listener of [...displayListeners])listener(structuredClone(monitors));
	});
	const action=(method:string)=>(...args:unknown[])=>rpc.call<void>('wm.action',[method,...args]);
	const windows:WindowList={
		list:()=>structuredClone(state.windows),subscribe(callback){windowListeners.add(callback);return()=>windowListeners.delete(callback);},
		activate:action('activate'),minimize:action('minimize'),unminimize:action('unminimize'),
		maximize:action('maximize'),unmaximize:action('unmaximize'),close:action('close'),moveToWorkspace:action('moveToWorkspace'),
		activateWorkspace:action('activateWorkspace'),showDesktop:action('showDesktop'),
		getWorkspace:()=>state.workspace,listWorkspaces:()=>structuredClone(state.workspaces),getShowingDesktop:()=>state.showingDesktop,
	};
	const display:DisplayInfo={monitors:()=>structuredClone(state.monitors),activeMonitor:()=>state.activeMonitor,subscribe(callback){displayListeners.add(callback);return()=>displayListeners.delete(callback);}};
	return {windows,display,dispose(){offWindow();offDisplay();windowListeners.clear();displayListeners.clear();}};
}
