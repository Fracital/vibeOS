import type { DisplayInfo, MonitorInfo } from '../display';
import type { WindowList, WindowInfo, WindowEvent, WorkspaceInfo, WindowState, WindowStateEvent, WindowStateProvider } from './types';
import type { NativeRpc } from './rpc';
import {scopeWindowPicking} from './windowPickRpc';
export interface WmSnapshot {windows:WindowInfo[];workspaces:WorkspaceInfo[];workspace:number;showingDesktop:boolean;monitors:MonitorInfo[];activeMonitor?:string;windowStates?:readonly WindowState[]}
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
	const stateListeners=new Set<(event:WindowStateEvent)=>void>();
	const states=state.windowStates===undefined?undefined:new Map(state.windowStates.map(value=>[value.id,value]));
	const offState=rpc.on('wm.state',(event:WindowStateEvent)=>{
		if(!states)return;
		if(event.type==='removed')states.delete(event.id);else states.set(event.state.id,structuredClone(event.state));
		for(const listener of [...stateListeners])listener(structuredClone(event));
	});
	const windowState:WindowStateProvider|undefined=states?{
		get:id=>structuredClone(states.get(id)),
		list:()=>structuredClone([...states.values()]),
		subscribe(callback){stateListeners.add(callback);return()=>stateListeners.delete(callback);}
	}:undefined;
	const action=(method:string)=>(...args:unknown[])=>rpc.call<void>('wm.action',[method,...args]);
	const windows:WindowList={
		list:()=>structuredClone(state.windows),subscribe(callback){windowListeners.add(callback);return()=>windowListeners.delete(callback);},
		activate:action('activate'),minimize:action('minimize'),unminimize:action('unminimize'),
		maximize:action('maximize'),unmaximize:action('unmaximize'),fullscreen:action('fullscreen'),unfullscreen:action('unfullscreen'),close:action('close'),moveToWorkspace:action('moveToWorkspace'),
		activateWorkspace:action('activateWorkspace'),showDesktop:action('showDesktop'),
		getWorkspace:()=>state.workspace,listWorkspaces:()=>structuredClone(state.workspaces),getShowingDesktop:()=>state.showingDesktop,
	};
	const display:DisplayInfo={monitors:()=>structuredClone(state.monitors),activeMonitor:()=>state.activeMonitor,subscribe(callback){displayListeners.add(callback);return()=>displayListeners.delete(callback);}};
	return {windows,display,windowState,scopePicking:(pid:number)=>scopeWindowPicking(rpc,windows,pid),dispose(){offWindow();offDisplay();offState();windowListeners.clear();displayListeners.clear();stateListeners.clear();}};
}
