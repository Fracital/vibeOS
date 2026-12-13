// Page endpoint of the native shell. Only this endpoint constructs widgets
// and uses the real desktop window manager. Worker models remain off-page.
import {guestClipboardGetRevisioned,guestClipboardSet,guestClipboardClearIfOwned} from '../../dom/guestClipboard';
import { getWmHost } from '../../dom/wmHost';
import {dispatchSessionAction} from '../../dom/nativeLaunchRouting';
import {nativeDataDirs,openVibeosApp} from '../../dom/appRegistry';
import type { DesktopAPI, DesktopWindow } from '../../dom/types';
import type { NativePortDescriptor, NativePortId, NativePortMetadata, NativeViewOpenOptions, NativeCloseGeometry, GtkWindowPosition } from './nativePorts';
import type { SessionPortHost, SessionBridge } from './sessionContract';
import {jsOnlyProgramsSelected} from './nativeDefaults';
import type { ViewProgram, ProgramMessage, CloneValue } from '../shell';
import { createGuestAuthorityFs, type GuestAuthorityFs } from './authorityFs';
import { NativeRpc, RpcTransfer } from './rpc';
import {serveGuestPtys} from './ptyRpc';
import {serveGuestCapture} from './captureRpc';
import {serveWindowPicking} from './windowPickRpc';
import { loadRegistry, prefetchPorts } from './registry';
import { createSessionFiles } from './sessionFiles.mjs';
import {validateCliInit,type NativeCliInit} from './cliWire';
import {getWindowStateProvider} from './windowState';
import type { WmSnapshot } from './wmClient';
import type { GtkDialog } from '../widgets/window';
import type {ClientTitlebarDetail,HeaderBarToplevelState,HeaderBarWindowActionDetail} from '../widgets/headerBar';
import {windowGeometryRequest,validateGeometryHints,type GtkWindowGeometryHints} from '../widgets/windowGeometry';
import {floorCenteredPopup} from './popupPlacement';
import { measureNaturalClient,measureInitialClient } from '../widgets/requisition';
import { setIconNameResolver } from '../widgets/imageSource';
import {initialClientPosition,takeWindowMove,mappedMoveBounds,type ClientPosition} from '../widgets/windowPosition';
import type { DesktopKeyboardGrab } from '../widgets/inputGrab';
import type { Allocation, DisplayHost } from '../display';
import {desktopParentAllocation} from './transientPlacement';
import {applyThemeScope,defaultThemeScope} from '../theme/scope';
import type {LiveThemeSnapshot} from '../theme/liveTheme';
import {cairoBackendFromSearch} from '../theme/cairoRasterizer';
import {selectGuestTextModule,type TsGuestTextProvider} from '../theme/guestTextBackend';
import {prepareGuestPageText,installGuestPageText,type GuestPageText,type GuestTextRead,type TextModule} from '../theme/guestText';
import type {SessionAction,SessionActions} from './types';
import {guestStatvfs,guestUname,type GuestSystemKernel} from './guestSystem';
import {LogoutKeyboardGrabs,captureRootBacking,nativeWindowHints,type LogoutKeyboardProvider,type LogoutGrabTarget} from './logoutHost';
import {createViewClipboard,type SharedClipboardPage,type SharedClipboardStoreModule} from './textClipboard';
import {createClientPaintProducer} from '../theme/clientPaintProducer';
import {bootMark,remark} from './bootTrace';
type ClientSnapshot=NonNullable<ReturnType<ReturnType<typeof createClientPaintProducer>['snapshot']>>;
type PaintGroup={width:number;height:number;compose(layers:ClientSnapshot['layers']):void;present(canvas:HTMLCanvasElement,scale:number):void};
type PaintFrame={width:number;height:number;scale:number};
type PaintHost={beginFrame():PaintFrame|undefined;presentComplete(frame:PaintFrame,group:PaintGroup):boolean;invalidate():void;dispose():void};
const clientPaintModules=import.meta.glob('../theme/clientPaintGroup.ts',{eager:true}) as Record<string,{ClientPaintGroup:new(width:number,height:number)=>PaintGroup}>;
function attachOptInClientPaint(win:DesktopWindow,root:HTMLElement):(()=>void)|undefined{
 const provider=win as DesktopWindow&{attachClientPaint?:(root:HTMLElement)=>PaintHost};
 const renderer=Object.values(clientPaintModules)[0];
 if(!renderer||!provider.attachClientPaint)return;
 const host=provider.attachClientPaint(root),producer=createClientPaintProducer(root);
 let frame=0,dead=false;
 const schedule=()=>{
  if(dead)return;
  host.invalidate();if(frame)return;
  frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(()=>{
   frame=0;if(dead)return;
   const token=host.beginFrame(),snapshot=producer.snapshot();
   if(!token||!snapshot||token.width!==snapshot.width||token.height!==snapshot.height||token.scale!==snapshot.scale){host.invalidate();return;}
   try{const group=new renderer.ClientPaintGroup(snapshot.width,snapshot.height);group.compose(snapshot.layers);host.presentComplete(token,group);}
   catch{host.invalidate();}
  });});
 };
 const off=producer.subscribe(schedule);schedule();
 return()=>{dead=true;cancelAnimationFrame(frame);off();producer.dispose();host.dispose();};
}

// Optional only for older builds before the shared clipboard landed.
const clipboardPages=import.meta.glob('../../dom/clipboardPage.ts',{eager:true}) as Record<string,{clipboardPage:SharedClipboardPage}>;
const clipboardStores=import.meta.glob('../../dom/clipboardStore.ts',{eager:true}) as Record<string,SharedClipboardStoreModule>;
// The peer implementation is composed independently; no default-path import.
const tsGuestTextModules=import.meta.glob<TsGuestTextProvider>('../theme/textRasterizerTs.ts');
const sessionActionModules=import.meta.glob('../../xfce/session/session-actions.page.ts') as Record<string,()=>Promise<{virtualSessionActions():SessionActions;attachSessionActions(invoke:(argv:readonly string[])=>Promise<void>):()=>void}>>;

interface View {
	program?:ViewProgram;
	// the executable the view was opened for, for its dialogs' WM icons
	programName?:string;
	// the kernel process that owns the view, for a view with no WM window
	pid?:number;
	root:HTMLElement;
	themeScope:string;
	window?:DesktopWindow;
	customIcon?:boolean;
	unmount?:()=>void;
	closing:boolean;
	approved:boolean;
	geometry?:{width:number;height:number};
	observer?:ResizeObserver;
	children?:Set<()=>void>;
	desktopParents?:Map<string,HTMLElement>;
	identityWait?:Promise<unknown>;
	initialRequisition?:{width?:number;height?:number;position?:GtkWindowPosition;parent?:DesktopWindow};
}
const basename=(path:string)=>path.slice(path.lastIndexOf('/')+1);
const themeCacheKey='vibeos.vgtkThemeCache.v1';
const themeCacheVersion=1;
const maxCachedThemeBytes=1_500_000;
const blankSvgDataUrl='url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'/>")';
interface CachedThemeScope {theme:string;aliasOf?:string;css?:string;}
interface CachedThemeStore {v:number;app:string;theme:string;css:string;scopes:Record<string,CachedThemeScope>;}
function sanitizeCachedThemeCss(css:string):string{
	return css.replace(/^@font-face\{[^}]*\}\n?/gm,'').replace(/url\(\s*["']?blob:[^)"'\s]+["']?\s*\)/g,blankSvgDataUrl);
}
function readExpectedXfconfTheme():string|undefined{
	try{
		const raw=typeof localStorage!=='undefined'?localStorage.getItem('vibeos.xfconf.v1'):null;
		if(!raw)return;
		const parsed=JSON.parse(raw) as {channels?:{xsettings?:Record<string,unknown>};xsettings?:Record<string,unknown>};
		const val=parsed?.channels?.xsettings?.['/Net/ThemeName']??parsed?.xsettings?.['/Net/ThemeName'];
		return typeof val==='string'&&val?val:undefined;
	}catch{return;}
}
function readCachedThemeStore(app:string):CachedThemeStore|undefined{
	if(typeof localStorage==='undefined')return;
	try{
		const raw=localStorage.getItem(themeCacheKey);
		if(!raw)return;
		const parsed=JSON.parse(raw) as Partial<CachedThemeStore>;
		if(parsed.v!==themeCacheVersion||parsed.app!==app||typeof parsed.theme!=='string'||typeof parsed.css!=='string'||!parsed.css)return;
		const expected=readExpectedXfconfTheme();
		if(expected&&expected!==parsed.theme)return;
		return {v:themeCacheVersion,app,theme:parsed.theme,css:parsed.css,scopes:parsed.scopes&&typeof parsed.scopes==='object'?parsed.scopes:{}};
	}catch{return;}
}
export async function prepareSessionPorts(search:string,base:string,getDesktop:()=>DesktopAPI|null):Promise<SessionPortHost>{
	const searchParams=new URLSearchParams(search);
	const themeStyles=new Map<string,HTMLStyleElement>(),themeGenerations=new Map<string,number>();
	const loadedThemeFonts=new Set<string>(),warnedThemeUnsupported=new Set<string>();
	const cacheApp=base;
	const cachedStore=readCachedThemeStore(cacheApp);
	let pendingCacheStore:CachedThemeStore|undefined=cachedStore;
	let cachePersistTimer=0;
	if(cachedStore){
		const injectCached=(scope:string,theme:string,css:string)=>{
			const style=document.createElement('style');
			style.dataset.vgtkTheme=theme;style.dataset.vgtkThemeScope=scope;style.dataset.vgtkThemeCached='1';
			style.textContent=css;
			document.head.append(style);
			themeStyles.set(scope,style);
		};
		injectCached(defaultThemeScope,cachedStore.theme,cachedStore.css);
		for(const [scope,entry] of Object.entries(cachedStore.scopes)){
			if(!entry||typeof entry.theme!=='string')continue;
			const css=entry.aliasOf===defaultThemeScope?cachedStore.css.replaceAll('.'+defaultThemeScope,'.'+scope):entry.css;
			if(typeof css==='string'&&css)injectCached(scope,entry.theme,css);
		}
		bootMark('theme-cache-hydrated');
	}
	const registry=await loadRegistry(search);
	const descriptors=new Map<NativePortId,NativePortDescriptor>(registry.select(search).map(d=>[d.id,d]));
	const metadata=registry.metadata(search);
	bootMark('page-registry');
	const worker=new Worker(new URL('native-port-worker.mjs',base),{type:'module',name:'vibeos-native-shell'});
	const rpc=new NativeRpc(worker);
	rpc.on('boot.mark',remark);
	const views=new Map<string,View>(),cleanups:(()=>void)[]=[];
	const logoutGrabs=new LogoutKeyboardGrabs();cleanups.push(()=>logoutGrabs.dispose());
	let bridge:SessionBridge|undefined,dead=false,frame=0,bootReady=false,nextClipboardOwner=1;
	let actionsModule:Awaited<ReturnType<(typeof sessionActionModules)[string]>>|undefined,actions:SessionActions|undefined;
	let detachActions:(()=>void)|undefined;
	const shellMounts=new Set<{element:HTMLElement;portId:NativePortId;frame:number;ready:boolean;check():void;dispose():void}>();
	const pending:{id:string;message:ProgramMessage;view:View}[]=[];
	const fail=(event:ErrorEvent)=>{console.error('Native shell worker',event.message);rpc.close();void dispose();};
	worker.addEventListener('error',fail);
	function portDisplay(display:DisplayHost,portId:NativePortId,view:View):DisplayHost{

		const mount=(kind:'dock'|'desktop',id:string,element:HTMLElement,monitor:string)=>{
			applyThemeScope(element,view.themeScope);
			const unmount=kind==='dock'?display.mountDock(id,element,monitor):display.mountDesktop(id,element,monitor);
			// A desktop controller has no DesktopWindow; its mounted holder
			// is full-monitor geometry while the controller root is hidden.
			if(kind==='desktop'&&element.parentElement)(view.desktopParents??=new Map()).set(monitor,element.parentElement);
			const remove=()=>{if(kind==='desktop'&&view.desktopParents?.get(monitor)===element.parentElement)view.desktopParents.delete(monitor);unmount();};
			if((kind==='dock'&&portId!=='panel')||(kind==='desktop'&&portId!=='xfdesktop'))return remove;
			const children=view.children??=new Set();
			const entry={element,portId,frame:0,ready:false,check(){
				if(dead||!shellMounts.has(entry)||!entry.ready||!bootReady||element.dataset.vgtkShellPainted)return;
				if(!element.isConnected){entry.dispose();return;}
				const rect=element.getBoundingClientRect();
				if(rect.width>0&&rect.height>0){
					const style=getComputedStyle(element);
					if(style.visibility==='visible'&&style.display!=='none'&&Number(style.opacity)>0){
						element.dataset.vgtkShellPainted=portId;
						bootMark('painted:'+portId);
						window.dispatchEvent(new Event('vibeos:native-shell-painted'));
						return;
					}
				}
				entry.frame=requestAnimationFrame(()=>entry.check());
			},dispose(){
				if(!shellMounts.delete(entry))return;
				cancelAnimationFrame(entry.frame);
				delete element.dataset.vgtkShellPainted;
				children.delete(entry.dispose);
				remove();
			}};
			shellMounts.add(entry);children.add(entry.dispose);
			// Only a mounted, laid-out surface after successful service startup
			// counts toward takeover. Wait through a rendering frame, not a
			// hidden worker controller or a merely registered descriptor.
			entry.frame=requestAnimationFrame(()=>{entry.frame=requestAnimationFrame(()=>{
				entry.frame=0;
				entry.ready=true;
				entry.check();
			});});
			return entry.dispose;
		};
		return {...display,mountDock:(id,element,monitor)=>mount('dock',id,element,monitor),
			mountDesktop:(id,element,monitor)=>mount('desktop',id,element,monitor),
			mountPopup:(id,element,monitor)=>{applyThemeScope(element,view.themeScope);return display.mountPopup(id,element,monitor);}};
	}
	function cliViewOf(id:string,pid:number):boolean{return id==='cli:'+pid||new RegExp('^cli:'+pid+':[1-9][0-9]*$').test(id);}
	function disposeView(id:string):void{
		logoutGrabs.release(id);
		const view=views.get(id);if(!view)return;views.delete(id);
		if(view.window){view.window.element.classList.add('vo-window-closing');view.window.element.hidden=true;view.window.element.inert=true;}
		view.approved=true;view.observer?.disconnect();
		for(const close of [...(view.children??[])])close();
		try{view.program?.dispose?.();}finally{view.unmount?.();view.window?.close();view.root.remove();}
	}
	// GtkWindow requests client dimensions. The desktop API sizes the frame.
	function resizeClient(win:DesktopWindow,width?:number,height?:number,initial=false,clientPosition?:ClientPosition):void{
		if(win.isMaximized()||win.element.classList.contains('vo-xfwm-fullscreen'))return;
		const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0;
		const hasW=valid(width),hasH=valid(height);
		if(!hasW&&!hasH&&!initial)return;
		const outer=win.element.getBoundingClientRect(),client=win.content.getBoundingClientRect();
		const nextW=hasW?width+outer.width-client.width:outer.width;
		const nextH=hasH?height+outer.height-client.height:outer.height;
		if(!initial&&Math.abs(nextW-outer.width)<0.5&&Math.abs(nextH-outer.height)<0.5)return;
		// The WM owner extends setSize with the optional initial placement hint.
		const setSize:(width:number,height:number,options?:{initial:boolean;clientPosition?:ClientPosition})=>void=win.setSize.bind(win);
		setSize(nextW,nextH,initial?{initial:true,...(clientPosition?{clientPosition}:{})}:undefined);
	}
	function applyGeometryHints(win:DesktopWindow,hints?:GtkWindowGeometryHints):void{
		// Older WM revisions omit this seam. No vgtk-side resize emulation:
		// the owner WM handles frame extents, dragging, maximize and snap.
		const provider=win as DesktopWindow&{setGeometryHints?(hints?:GtkWindowGeometryHints):void};
		provider.setGeometryHints?.(hints===undefined?undefined:validateGeometryHints(hints));
	}
	function bindClientRequests(win:DesktopWindow,root:HTMLElement,initialPending:()=>boolean=()=>false,frameState:Partial<HeaderBarToplevelState>={}):void{
		// GtkHeaderBar's window buttons and title gestures: the vibeOS frame
		// is the GdkWindow that iconifies, maximizes, closes and moves.
		// close goes through beforeClose like the frame's own close button.
		// the client titlebar's state callback, for window menu changes
		let reportTitlebarState:((state:{keepAbove?:boolean;maximized?:boolean})=>void)|undefined;
		root.addEventListener('vgtk:window-action',event=>{
			const action=(event as CustomEvent<HeaderBarWindowActionDetail>).detail?.action;
			if(action==='minimize')win.minimize();
			else if(action==='toggle-maximize')win.toggleMaximize();
			else if(action==='restore'){if(win.isMaximized())win.toggleMaximize();}
			else if(action==='maximize'){if(!win.isMaximized())win.toggleMaximize();}
			else if(action==='move'||action==='resize')win.beginMoveResize(action);
			else if(action==='keep-above'||action==='keep-below-not-above'){win.setKeepAbove(action==='keep-above');reportTitlebarState?.({keepAbove:win.isKeepAbove()});}
			else if(action==='close')win.close();
			else return;
			event.preventDefault();
		});
		root.addEventListener('vgtk:client-titlebar',event=>{
			const detail=(event as CustomEvent<ClientTitlebarDetail>).detail;
			if(!detail||!(detail.handle instanceof HTMLElement)||!root.contains(detail.handle))return;
			const unbind=win.bindDrag(detail.handle);
			let maximized=win.isMaximized();
			detail.state({...frameState,maximized,keepAbove:win.isKeepAbove()});
			reportTitlebarState=state=>detail.state(state);
			const observer=new MutationObserver(()=>{
				if(win.isMaximized()===maximized)return;
				maximized=win.isMaximized();detail.state({maximized});
			});
			observer.observe(win.element,{attributes:true,attributeFilter:['class']});
			detail.release=()=>{observer.disconnect();unbind();};
		});
		root.addEventListener('vgtk:geometry-hints-request',event=>{
			if(!(event.target instanceof HTMLElement)||event.target.parentElement!==root)return;
			const request=windowGeometryRequest(event.target);
			if(request)applyGeometryHints(win,request.hints);
		});
		root.addEventListener('vgtk:resize-request',event=>{
			const request=(event as CustomEvent<{width:number;height:number}>).detail;
			if(!request)return;
			resizeClient(win,request.width,request.height);
			const element=event.target;
			if(element instanceof HTMLElement&&element.parentElement===root){
				element.style.width='100%';element.style.height='100%';
			}
		});
		root.addEventListener('vgtk:move-request',event=>{
			const element=event.target;
			if(!(element instanceof HTMLElement)||element.parentElement!==root||initialPending()||element.hidden)return;
			const position=takeWindowMove(element);if(!position)return;
			const rect=win.element.getBoundingClientRect(),client=win.content.getBoundingClientRect();
			const at=mappedMoveBounds(position,client,{left:win.element.offsetLeft,top:win.element.offsetTop});
			win.setBounds(at.x,at.y,rect.width,rect.height);
		});
	}
	// The default client size is a request, not permission to allocate
	// below the widget's minimum. GTK negotiates after the child tree is
	// constructed; do it before the first rendered native frame.
	function mapPosition(position:GtkWindowPosition|undefined,width:number,height:number,parent?:DesktopWindow,desktopParent?:Allocation):ClientPosition|undefined{
		const display=getWmHost()?.display;if(!display)return;
		const mapped=parent&&!parent.element.hidden&&!parent.element.classList.contains('vo-workspace-hidden')&&parent.content.getClientRects().length?parent.content.getBoundingClientRect():undefined;
		return initialClientPosition(position,width,height,display.monitors(),display.activeMonitor(),mapped&&mapped.width>0&&mapped.height>0?mapped:desktopParent);
	}
	function initialRequisition(view:View):void{
		const request=view.initialRequisition,win=view.window;
		if(!request||!win)return;
		const child=[...view.root.children].find((node):node is HTMLElement=>node instanceof HTMLElement&&node.matches('[data-vgtk]')&&!node.hidden);
		if(!child)return;
		const geometryRequest=windowGeometryRequest(child);
		if(geometryRequest)applyGeometryHints(win,geometryRequest.hints);
		const size=measureInitialClient(child,request.width??-1,request.height??-1);
		view.initialRequisition=undefined;
		const position=(child.dataset.vgtkWindowPosition as GtkWindowPosition|undefined)??request.position;
		resizeClient(win,size.width,size.height,true,takeWindowMove(child)??mapPosition(position,size.width,size.height,request.parent));
		normalGeometry(view);
	}
	function normalGeometry(view:View):void{
		const win=view.window;
		if(!win||win.isMaximized()||win.element.classList.contains('vo-xfwm-fullscreen'))return;
		const width=win.content.clientWidth,height=win.content.clientHeight;
		if(width>0&&height>0)view.geometry={width,height};
	}
	const erroredImages=new WeakSet<HTMLImageElement>();
	function windowImagesReady(root:HTMLElement):boolean{
		for(const img of root.querySelectorAll('img')){
			if(img.dataset.vgtkImagePending==='1'||img.dataset.vgtkForceSize==='pending')return false;
			const src=img.getAttribute('src');
			if(src&&!erroredImages.has(img)&&(!img.complete||img.naturalWidth===0))return false;
		}
		return true;
	}
	function revealWindowAfterImages(
		win:DesktopWindow,
		_extraWait?:Promise<unknown>,
		beforeReveal?:()=>void,
		isReady?:()=>boolean,
		timeoutMs=500
	):void{
		const el=win.element;
		el.dataset.vgtkRevealLock='1';
		el.classList.add('vo-window-loading');
		let done=false,rafId=0,timerId=0;
		const cleanups:Array<()=>void>=[];
		const finish=()=>{
			if(done)return;done=true;
			window.clearTimeout(timerId);
			if(rafId)cancelAnimationFrame(rafId);
			for(const fn of cleanups)fn();
			delete el.dataset.vgtkRevealLock;
			if(!dead&&el.isConnected){
				beforeReveal?.();
				el.classList.remove('vo-window-loading');
				const activeEl=document.activeElement;
				const needsFocus=!activeEl||activeEl===document.body||!el.contains(activeEl)||activeEl===el||activeEl.classList.contains('vo-content');
				if(el.classList.contains('vo-active')&&needsFocus){
					const target=el.querySelector<HTMLElement>('.vte-terminal canvas[tabindex], canvas[tabindex="0"], .g-textview .g-text[contenteditable="plaintext-only"], .g-textview .g-text[contenteditable="true"], .g-entry input');
					if(target){
						if(el.style.visibility==='hidden'){
							requestAnimationFrame(()=>{
								if(!dead&&el.isConnected&&el.classList.contains('vo-active')&&el.style.visibility!=='hidden')
									target.focus({preventScroll:true});
							});
						}else target.focus({preventScroll:true});
					}
				}
			}
		};
		// Never block window reveal on icon downloads or decodes: icons have
		// pre-allocated pixel-size dimensions and stream in without shifting layout.
		const tryFinish=()=>{
			if(done)return;
			if(dead||!el.isConnected){finish();return;}
			beforeReveal?.();
			if(isReady&&!isReady())return;
			finish();
		};
		const scheduleCheck=()=>{if(!done&&!rafId)rafId=requestAnimationFrame(()=>{rafId=0;tryFinish();});};
		if(isReady&&!isReady()){
			const mo=new MutationObserver(scheduleCheck);
			mo.observe(el,{subtree:true,childList:true,attributes:true,attributeFilter:['data-vgtk-content-ready']});
			cleanups.push(()=>mo.disconnect());
			timerId=window.setTimeout(finish,timeoutMs);
		}
		queueMicrotask(tryFinish);
	}
	function mountTransient(view:View,dialog:GtkDialog,portId:NativePortId):()=>void{
		const api=getDesktop();if(!api)throw Error('Native transient requires the desktop API');
		const children=view.children??=new Set();
		let live=true,win:DesktopWindow|undefined;
		const frame=document.createElement('div');
		frame.className='g-window background';
		applyThemeScope(frame,dialog.getProperty<string|undefined>('theme-scope')||view.themeScope);
		frame.append(dialog.element);
		const release=()=>{
			if(!live)return;live=false;children.delete(release);
			dialog.disconnect(destroyId);
			win?.close();frame.remove();
		};
		const destroyId=dialog.connect('destroy',release);
		children.add(release);
		try{
			// GTK shows the content before computing its initial requisition.
			// Measure it in the actual theme context without exposing a frame.
			dialog.showAll();
			Object.assign(frame.style,{position:'absolute',visibility:'hidden',left:'-100000px',top:'0'});
			document.body.append(frame);
			dialog.getActionArea().requisition();
			const measured=measureNaturalClient(dialog.element,Number(dialog.getProperty('default-width')),Number(dialog.getProperty('default-height')));
			const display=getWmHost()?.display;
			const active=display?.activeMonitor();
			const monitor=display?.monitors().find(m=>m.id===active)??display?.monitors().find(m=>m.primary)??display?.monitors()[0];
			// Clamp initial dialog client size to the usable workarea so dialogs
			// never overlap the top panel or bottom dock.
			const maxClientW=monitor?Math.max(200,monitor.workarea.width-16):Infinity;
			const maxClientH=monitor?Math.max(160,monitor.workarea.height-40):Infinity;
			const width=Math.min(measured.width,maxClientW);
			const height=Math.min(measured.height,maxClientH);
			frame.remove();
			Object.assign(frame.style,{position:'',visibility:'',left:'',top:'',width:'100%',height:'100%'});
			Object.assign(dialog.element.style,{width:'100%',height:'100%',boxSizing:'border-box'});
			const parentIcon=view.window?.element.querySelector<HTMLImageElement>(':scope > .vo-titlebar > .vo-title-icon')?.getAttribute('src')||undefined;
			// gtk_window_set_icon_name (or GtkAboutDialog's logo-icon-name) is its frame's icon.
			const iconName=dialog.getProperty<string>('icon-name')||dialog.getProperty<string>('logo-icon-name'),resolveIdentity=window.vibeosNativeShell?.resolveWindowIdentity;
			const dialogIdentityKey=iconName&&view.programName?windowIdentityKey(view.programName,undefined,iconName):undefined;
			const cachedDialogIdentity=dialogIdentityKey?windowIdentityCache.get(dialogIdentityKey):undefined;
			win=api.openWindow({
				title:String(dialog.getProperty('title')),appId:'native-'+portId,
				icon:cachedDialogIdentity?.icon??parentIcon,
				width:width>0?width:undefined,height:height>0?height:undefined,
				minHeight:height>0?Math.min(height,64):undefined,
				resizable:Boolean(dialog.getProperty('resizable')),
				...nativeWindowHints({geometryHints:windowGeometryRequest(dialog.element)?.hints}),
				beforeClose(){if(!live)return true;dialog.close();return false;},
				render(window){window.content.append(frame);},
			});
			if(view.window)win.setTransientFor(view.window);
			let identityWait:Promise<unknown>|undefined;
			if(!cachedDialogIdentity&&dialogIdentityKey&&iconName&&view.programName&&resolveIdentity){
				const dialogWin=win;
				identityWait=Promise.resolve().then(()=>resolveIdentity.call(window.vibeosNativeShell,{program:view.programName!,iconName})).then(resolved=>{
					cacheWindowIdentity(dialogIdentityKey,resolved);
					if(live&&resolved.icon&&dialogWin.element.isConnected)dialogWin.setIcon(resolved.icon);
				}).catch(error=>console.warn('Native dialog icon lookup failed',error));
			}
			// _NET_WM_PID: a GTK dialog belongs to its process like the wasm
			// program's dialogs do, so pid-keyed WM and taskmanager lookups see it
			const ownerPid=view.window?.element.dataset.gtkPid??(view.pid!==undefined?String(view.pid):undefined);if(ownerPid)win.element.dataset.gtkPid=ownerPid;
			const desktopParent=!view.window&&display?desktopParentAllocation(
				view.root,view.desktopParents,display.monitors(),active,
			):undefined;
			resizeClient(win,width,height,true,takeWindowMove(dialog.element)??mapPosition(dialog.getProperty<GtkWindowPosition>('window-position'),width,height,view.window,desktopParent));
			bindClientRequests(win,frame,undefined,{modal:Boolean(dialog.getProperty('modal')),transient:true,resizable:Boolean(dialog.getProperty('resizable'))});
			win.setModal(Boolean(dialog.getProperty('modal')));
			win.focus();
			revealWindowAfterImages(win,identityWait);
		}catch(error){release();throw error;}
		return release;
	}
	function requestClose(id:string):void{
		const view=views.get(id);if(!view||view.closing)return;
		view.closing=true;normalGeometry(view);
		const win=view.window;
		let geometry:NativeCloseGeometry|undefined;
		if(win&&view.geometry)geometry={...view.geometry,maximized:win.isMaximized(),fullscreen:win.element.classList.contains('vo-xfwm-fullscreen')};
		// Only apps with close-confirmation prompts (mousepad, terminal) need the
		// frame to stay visible while the worker answers; every other toplevel
		// hides immediately so the user never sees half-dismantled widgets.
		const port=view.root.dataset.nativePort;
		const negotiable=/^cli:[0-9]+:[0-9]+$/.test(id)&&(port==='mousepad'||port==='terminal');
		// Any other toplevel's close always ends in disposal:
		// gtk_widget_destroy unmaps it at once and the worker's close (unmap
		// geometry, the port's queue) finishes after. Waiting for it with the
		// frame shown kept appfinder visible 1.1 to 4.6 s after Return or
		// Escape (wasm under 0.5 s). A failed close shows it again.
		const hidden=!negotiable&&!!win&&!win.element.hidden;
		if(hidden){win.element.classList.add('vo-window-closing');win.element.hidden=true;win.element.inert=true;}
		const reshow=()=>{if(hidden&&views.get(id)===view){win.element.classList.remove('vo-window-closing');win.element.hidden=false;win.element.inert=false;}};
		void rpc.call<boolean>('view.closed',[id,geometry],[],negotiable?null:undefined).then(approved=>{if(views.get(id)!==view)return;if(approved)disposeView(id);else{view.closing=false;reshow();}},error=>{view.closing=false;reshow();console.error('Native view close failed',id,error);});
	}
	let guestTextFs:GuestTextRead|undefined,textService:GuestPageText|undefined,textLoad:Promise<GuestPageText|undefined>|undefined;
	let releaseText:(()=>void)|undefined;
	const ensureText=(snapshot:LiveThemeSnapshot)=>{
		if(searchParams.get('native-canvas-paint')!=='1'&&!searchParams.has('native-text-rasterizer'))return Promise.resolve(undefined);
		if(!snapshot.textFontOptions||!guestTextFs||!bridge)return Promise.resolve(undefined);
		if(!textLoad){
			const options=snapshot.textFontOptions,fs=guestTextFs,env=bridge.env;
			textLoad=(async()=>{
				const module=await selectGuestTextModule(search,async()=>{
					const url=new URL('native-text-rasterizer.mjs',base).href;
					const asset=await fetch(url,{method:'HEAD'});
					if(asset.status===404)return undefined; // old stages: renderer capability absent
					if(!asset.ok)throw Error('Guest text rasterizer HTTP '+asset.status);
					const {default:create}=await import(/* @vite-ignore */url) as {default:(options?:unknown)=>Promise<TextModule>};
					return create();
				},tsGuestTextModules['../theme/textRasterizerTs.ts'],env);
				if(!module)return undefined;
				const service=await prepareGuestPageText(module,fs,env,options,cairoBackendFromSearch(search));
				if(dead){service.dispose();return undefined;}
				textService=service;releaseText=installGuestPageText(service);
				if(searchParams.get('native-button-paint')==='1'){
					const {installGtkButtonDomPaint}=await import('../theme/gtkButtonDomPaint');
					if(!dead)cleanups.push(installGtkButtonDomPaint(document));
				}
				return service;
			})();
		}
		return textLoad;
	};
	cleanups.push(()=>{releaseText?.();textService?.dispose();});
	// Page-side cache for icon-name lookups and resolved window identities so
	// repeated app launches and toolbar icons avoid cross-worker RPC round-trips.
	const iconLookupCache=new Map<string,Promise<{url:string;symbolic:boolean}|undefined>>();
	const maxIconLookupCache=512;
	type CachedWindowIdentity={program:string;desktopId?:string;icon?:string};
	const windowIdentityCache=new Map<string,CachedWindowIdentity>();
	const maxWindowIdentityCache=128;
	const windowIdentityKey=(program:string,desktopId?:string,iconName?:string)=>program+'\0'+(desktopId??'')+'\0'+(iconName??'');
	const cacheWindowIdentity=(key:string,value:CachedWindowIdentity)=>{
		if(windowIdentityCache.size>=maxWindowIdentityCache&&!windowIdentityCache.has(key)){
			const oldest=windowIdentityCache.keys().next().value;
			if(oldest!==undefined)windowIdentityCache.delete(oldest);
		}
		windowIdentityCache.set(key,value);
	};
	const clearAppsIdentityCache=()=>windowIdentityCache.clear();
	window.addEventListener('vibeos:apps-changed',clearAppsIdentityCache);
	cleanups.push(()=>{window.removeEventListener('vibeos:apps-changed',clearAppsIdentityCache);windowIdentityCache.clear();iconLookupCache.clear();});
	// The views' icon-name images resolve through the session's icon theme.
	setIconNameResolver(document,(name,size,scale)=>{
		const key=name+'\0'+size+'\0'+scale;
		let pending=iconLookupCache.get(key);
		if(!pending){
			pending=rpc.call<{url:string;symbolic:boolean}|undefined>('icons.lookup',[name,size,scale]).catch(error=>{
				if(iconLookupCache.get(key)===pending)iconLookupCache.delete(key);
				throw error;
			});
			if(iconLookupCache.size>=maxIconLookupCache){
				const oldest=iconLookupCache.keys().next().value;
				if(oldest!==undefined)iconLookupCache.delete(oldest);
			}
			iconLookupCache.set(key,pending);
		}
		return pending;
	});
	cleanups.push(()=>setIconNameResolver(document,undefined));
	const scheduleThemeCachePersist=(scope:string,theme:string,css:string)=>{
		if(typeof localStorage==='undefined'||(scope!==defaultThemeScope&&scope!=='vgtk-process-1'))return;
		const sanitized=sanitizeCachedThemeCss(css);
		if(scope===defaultThemeScope){
			const prevScopes=pendingCacheStore?.theme===theme?pendingCacheStore.scopes:{};
			pendingCacheStore={v:themeCacheVersion,app:cacheApp,theme,css:sanitized,scopes:prevScopes};
		}else if(pendingCacheStore){
			const sameAsBase=sanitized.replaceAll('.'+scope,'.'+defaultThemeScope)===pendingCacheStore.css;
			pendingCacheStore.scopes[scope]=sameAsBase?{theme,aliasOf:defaultThemeScope}:{theme,css:sanitized};
		}else return;
		if(cachePersistTimer)return;
		cachePersistTimer=window.setTimeout(()=>{
			cachePersistTimer=0;
			if(dead||!pendingCacheStore)return;
			try{
				const serialized=JSON.stringify(pendingCacheStore);
				if(serialized.length<=maxCachedThemeBytes)localStorage.setItem(themeCacheKey,serialized);
			}catch{/* storage quota or private browsing */}
		},0);
	};
	let lastDefaultFontFaces='';
	const extractFontFaces=(css:string)=>(css.match(/^@font-face\{[^}]*\}/gm)??[]).join('\n');
	const syncRootFont=(snapshot:LiveThemeSnapshot)=>{
		if(snapshot.fontSizePx){
			document.documentElement.style.setProperty('--vgtk-font-size',snapshot.fontSizePx+'px');
			document.documentElement.style.setProperty('--gtk-font-size',snapshot.fontSizePx+'px');
		}
		if(snapshot.fontFamilyCss){
			document.documentElement.style.setProperty('--vgtk-font-family',snapshot.fontFamilyCss);
			document.documentElement.style.setProperty('--gtk-font-family',snapshot.fontFamilyCss);
		}
	};
	rpc.handle('theme.install',async(snapshot:LiveThemeSnapshot,scope=defaultThemeScope)=>{
		if(dead)throw Error('Native shell is closed');
		const generation=(themeGenerations.get(scope)??0)+1;themeGenerations.set(scope,generation);
		const existing=themeStyles.get(scope);
		if(existing&&!existing.dataset.vgtkThemeCached&&existing.textContent===snapshot.css){
			if(scope===defaultThemeScope)syncRootFont(snapshot);
			const text=await ensureText(snapshot);
			if(dead)throw Error('Native shell is closed');
			if(generation===themeGenerations.get(scope)&&snapshot.textFontOptions)text?.setScopeOptions(scope,snapshot.textFontOptions);
			return;
		}
		const hadLiveDefault=scope===defaultThemeScope&&!!existing&&!existing.dataset.vgtkThemeCached;
		const next=document.createElement('style');
		next.dataset.vgtkTheme=snapshot.theme;next.dataset.vgtkThemeScope=scope;
		next.textContent=snapshot.css;
		document.head.append(next);
		try{
			const defaultFontFaces=scope===defaultThemeScope?extractFontFaces(snapshot.css):'';
			const defaultFacesChanged=scope===defaultThemeScope&&defaultFontFaces!==lastDefaultFontFaces;
			if(defaultFacesChanged)loadedThemeFonts.clear();
			const fontsToLoad=defaultFacesChanged?snapshot.fonts:snapshot.fonts.filter(font=>!loadedThemeFonts.has(font));
			const [,text]=await Promise.all([fontsToLoad.length?Promise.all(fontsToLoad.map(font=>document.fonts.load(font))):Promise.resolve(),ensureText(snapshot)]);
			if(dead)throw Error('Native shell is closed');
			if(generation!==themeGenerations.get(scope)){next.remove();return;}
			if(scope===defaultThemeScope){
				lastDefaultFontFaces=defaultFontFaces;
				syncRootFont(snapshot);
			}
			for(const font of fontsToLoad)loadedThemeFonts.add(font);
			if(hadLiveDefault){iconLookupCache.clear();windowIdentityCache.clear();}
			if(snapshot.textFontOptions)text?.setScopeOptions(scope,snapshot.textFontOptions);
			themeStyles.get(scope)?.remove();themeStyles.set(scope,next);
			document.dispatchEvent(new Event('vgtk:theme-changed'));
			scheduleThemeCachePersist(scope,snapshot.theme,snapshot.css);
			if(snapshot.unsupported.length){
				const warnKey=snapshot.theme+'\0'+snapshot.unsupported.join('\0');
				if(!warnedThemeUnsupported.has(warnKey)){
					warnedThemeUnsupported.add(warnKey);
					console.warn('GTK theme unsupported declarations',snapshot.theme,snapshot.unsupported);
				}
			}
		}catch(error){next.remove();throw error;}
	});
	rpc.handle('theme.remove',(scope:string)=>{
		themeGenerations.set(scope,(themeGenerations.get(scope)??0)+1);
		textService?.removeScopeOptions(scope);
		themeStyles.get(scope)?.remove();themeStyles.delete(scope);
	});
	cleanups.push(()=>{if(cachePersistTimer){window.clearTimeout(cachePersistTimer);cachePersistTimer=0;}for(const style of themeStyles.values())style.remove();themeStyles.clear();});
	rpc.handle('view.open',async(id:string,options:NativeViewOpenOptions={},portId:NativePortId,themeScope=defaultThemeScope,cliPid?:number)=>{
		if(dead)throw Error('Native shell is closed');
		bootMark('view-open:'+id);
		if(cliPid!==undefined){
			// a GApplication process owns several toplevels: cli:<pid>:<n>
			if(!cliViewOf(id,cliPid)||cliPids.get(cliPid)!==portId)throw Error('Unknown native CLI view PID');
		}else if(id.startsWith('cli:'))throw Error('Native CLI view requires a kernel PID');
		const existing=views.get(id);
		if(existing){existing.window?.focus();return existing.window?.element.dataset.windowId;}
		const rawDescriptor=descriptors.get(portId);
		const descriptor=rawDescriptor?.load?await rawDescriptor.load():rawDescriptor;
		const factory=descriptor?.view;
		if(!factory)throw Error('No native view factory for '+portId);
		const wm=getWmHost();
		if(!wm)throw Error('Native WM host is unavailable');
		const root=document.createElement('div');root.className='g-window background';applyThemeScope(root,themeScope);root.dataset.nativePort=portId;
		const view:View={root,themeScope,closing:false,approved:false,pid:cliPid??processIds.get(id),programName:options.program};views.set(id,view);
		try{
			if(!options.kind||options.kind==='window'){
				const api=getDesktop();if(!api)throw Error('Native toplevel requires the desktop API');
				// The actual program and explicit desktop ID are available at map
				// time. GTK's icon-theme lookup can await guest Xfconf and image
				// bytes; never hold the WM open RPC hostage to that optional work.
				const identityKey=options.program?windowIdentityKey(options.program,options.desktopId,options.iconName):undefined;
				const cachedIdentity=identityKey?windowIdentityCache.get(identityKey):undefined;
				const identity={program:cachedIdentity?.program??options.program,desktopId:cachedIdentity?.desktopId??options.desktopId};
				// a GtkHeaderBar titlebar (gtk_window_set_titlebar): the frame
				// keeps resize edges, stacking, focus and the taskbar entry
				const clientDecorated=options.clientDecorated===true;
				const win=api.openWindow({
					title:options.title??portId,appId:'native-'+portId,width:options.width,height:options.height,chrome:clientDecorated,
					...(cachedIdentity?.icon?{icon:cachedIdentity.icon}:{}),
					...identity,
					...nativeWindowHints(options),
					resizable:options.resizable,
					beforeClose(){
						if(view.approved)return true;
						// GTK sends delete-event first; a handler returning true keeps the window
						try{if(view.program?.deleteEvent?.()===true)return false;}catch(error){console.error(error);}
						requestClose(id);return false;
					},
					render(win){win.content.append(root);},
				});
				view.window=win;
				win.element.dataset.vgtkRevealLock='1';
				win.element.classList.add('vo-window-loading');
				if(clientDecorated)win.element.classList.add('vo-gtk-csd');
				let identityWait:Promise<unknown>|undefined;
				if(!cachedIdentity&&identityKey&&options.program&&window.vibeosNativeShell?.resolveWindowIdentity){
					const resolve=window.vibeosNativeShell.resolveWindowIdentity.bind(window.vibeosNativeShell);
					identityWait=Promise.resolve().then(()=>resolve({program:options.program!,desktopId:options.desktopId,iconName:options.iconName})).then(resolved=>{
						cacheWindowIdentity(identityKey,resolved);
						if(dead||views.get(id)!==view||view.window!==win||!win.element.isConnected)return;
						win.setAppId('native-'+portId,{program:resolved.program,desktopId:resolved.desktopId});
						if(resolved.icon&&!view.customIcon)win.setIcon(resolved.icon);
					}).catch(error=>console.warn('Native window identity lookup failed',id,error));
				}
				view.identityWait=identityWait;
				view.initialRequisition={width:options.width,height:options.height,position:options.position};
				// a keyed window ('<instance>#<key>') belongs to its instance's process
				const pid=cliPid??processIds.get(id.split('#')[0]);if(pid!==undefined)win.element.dataset.gtkPid=String(pid);
				if(!win.element.dataset.windowId)throw Error('Native frame has no WM identity');
				Object.assign(root.style,{width:'100%',height:'100%',overflow:'hidden'});
				const releaseGroup=createClientPaintProducer.groupNativeClientSurface(root);
				(view.children??=new Set()).add(releaseGroup);
				resizeClient(win,options.width,options.height);
				bindClientRequests(win,root,()=>!!view.initialRequisition,{modal:options.modal===true,transient:options.transientFor!==undefined,resizable:options.resizable!==false});
				normalGeometry(view);
				view.observer=new ResizeObserver(()=>normalGeometry(view));view.observer.observe(win.content);
				if(options.transientFor){const parent=views.get(options.transientFor)?.window;if(!parent)throw Error('Unknown native transient parent');win.setTransientFor(parent);view.initialRequisition.parent=parent;}
				if(options.modal)win.setModal(true);
				if(options.maximized&&!win.isMaximized())win.toggleMaximize();
				if(options.fullscreen)throw Error('Native fullscreen request requires the WM fullscreen API');
			}else if(options.kind==='popup'&&options.modal){
				const monitor=wm.display.activeMonitor();
				if(!monitor)throw Error('Native modal requires an active monitor');
				const shield=document.createElement('div');
				Object.assign(shield.style,{position:'absolute',inset:'0',display:'flex',alignItems:'center',justifyContent:'center',pointerEvents:'auto'});
				Object.assign(root.style,{width:'max-content',height:'max-content',maxWidth:'100%',maxHeight:'100%',overflow:'hidden'});
				root.setAttribute('role','dialog');root.setAttribute('aria-modal','true');
				shield.append(root);
				const focus=document.activeElement as HTMLElement|null;
				const unmount=wm.display.mountPopup(id,shield,monitor);
				const releasePlacement=floorCenteredPopup(shield,root);
				const guard=(event:FocusEvent)=>{
					if(!root.contains(event.target as Node)){
						const target=root.querySelector<HTMLElement>('button:not([disabled]),input:not([disabled]),[tabindex="0"]')??root;
						target.focus({preventScroll:true});
					}
				};
				root.tabIndex=-1;root.focus({preventScroll:true});
				document.addEventListener('focusin',guard,true);
				view.unmount=()=>{document.removeEventListener('focusin',guard,true);releasePlacement();unmount();if(focus?.isConnected)focus.focus({preventScroll:true});};
			}else{
				// Persistent desktop, dock and popup controllers mount their actual
				// surfaces through DisplayHost. Do not add a competing full-screen root.
				root.hidden=true;document.body.append(root);view.unmount=()=>root.remove();
			}
			const keyboardGrab=wm as typeof wm & Partial<DesktopKeyboardGrab>;
			const clip=createViewClipboard(Object.values(clipboardPages)[0]?.clipboardPage,Object.values(clipboardStores)[0],'vgtk:'+id+':'+nextClipboardOwner++);
			if(clip)(view.children??=new Set()).add(()=>clip.dispose());
			if(view.window&&searchParams.get('native-client-paint')==='1'){const release=attachOptInClientPaint(view.window,root);if(release)(view.children??=new Set()).add(release);}
			view.program=factory({id,root,themeScope,display:portDisplay(wm.display,portId,view),clipboard:clip?.clipboard,
				...(view.window&&options.clientDecorated===true?{clientDecorated:true}:{}),
				keyboardGrab:typeof keyboardGrab.grabKeyboard==='function'?{grabKeyboard:()=>keyboardGrab.grabKeyboard!()}:undefined,
				mountTransient:dialog=>mountTransient(view,dialog,portId),
				requestClose:()=>requestClose(id),
				send(type:string,payload?:CloneValue,waitForUser=false){if(views.get(id)===view)void rpc.call('view.receive',[id,{type,payload}],[],waitForUser?null:undefined).catch(console.error);},
			});
			applyThemeScope(root,themeScope);
			initialRequisition(view);
			if(view.window)revealWindowAfterImages(
				view.window,
				view.identityWait,
				()=>{if(views.get(id)===view)initialRequisition(view);},
				()=>views.get(id)!==view||(!view.initialRequisition&&(portId!=='thunar'||view.window?.element.dataset.vgtkContentReady==='1'||root.dataset.vgtkContentReady==='1')),
				portId==='thunar'?2500:3500
			);
			bootMark('view-opened:'+id);
			return view.window?.element.dataset.windowId;
		}catch(error){disposeView(id);throw error;}
	});
	rpc.handle('view.close',(id:string)=>disposeView(id));
	rpc.handle('view.title',(id:string,title:string)=>{
		const win=views.get(id)?.window;if(!win||dead)throw Error('Native toplevel unavailable: '+id);
		if(typeof title!=='string')throw Error('Invalid native window title');
		win.setTitle(title);
	});
	rpc.handle('view.icon',(id:string,icon:string)=>{
		const view=views.get(id),win=view?.window;if(!view||!win||dead)throw Error('Native toplevel unavailable: '+id);
		if(typeof icon!=='string')throw Error('Invalid native window icon');
		view.customIcon=true;
		win.setIcon(icon);
	});
	const deliverViewMessage=(id:string,message:ProgramMessage,view:View):void=>{
		if(views.get(id)!==view)return;
		try{
			const result=view.program?.receive(message);
			initialRequisition(view);
			if(result&&typeof (result as PromiseLike<unknown>).then==='function')void Promise.resolve(result).then(()=>{if(views.get(id)===view)initialRequisition(view);}).catch(console.error);
		}catch(error){console.error(error);}
	};
	rpc.on('view.message',(id:string,message:ProgramMessage)=>{
		const view=views.get(id);if(!view)return;
		// While a toplevel is hidden awaiting its initial render, deliver its
		// messages immediately instead of adding a full animation-frame delay.
		if(view.window?.element.dataset.vgtkRevealLock==='1'&&!pending.some(entry=>entry.id===id)){
			deliverViewMessage(id,message,view);
			return;
		}
		pending.push({id,message,view});
		if(frame)return;
		frame=requestAnimationFrame(()=>{
			frame=0;
			for(const entry of pending.splice(0))deliverViewMessage(entry.id,entry.message,entry.view);
		});
	});
	const requireBridge=()=>{if(!bridge||dead)throw Error('Native session bridge unavailable');return bridge;};
	rpc.handle('guest.dbus',async()=>{const port=await requireBridge().connectDBus();return new RpcTransfer(port,[port]);});
	const iceListeners=new Map<number,()=>void>();
	let nextIce=1;
	rpc.handle('session.ice.listen',async(path:string,port:MessagePort)=>{
		const kernel=requireBridge().kernel as {listenNativeIce?(path:string,accept:(connection:import('./nativePorts').NativeIceConnection)=>void):Promise<()=>void>|(()=>void)};
		if(!kernel.listenNativeIce)throw Error('Native ICE kernel listener unavailable');
		const id=nextIce++;
		let off:()=>void;
		try{off=await kernel.listenNativeIce(path,connection=>port.postMessage(connection,[connection.port]));}
		catch(error){port.close();throw error;}
		const close=()=>{iceListeners.delete(id);off();port.close();};
		iceListeners.set(id,close);port.onmessage=event=>{if(event.data==='close')close();};port.onmessageerror=close;
		return id;
	});
	cleanups.push(()=>{for(const close of iceListeners.values())close();});
	const processIds=new Map<string,number>();
	const cliPids=new Map<number,NativePortId>();
	const picking=serveWindowPicking(rpc,()=>{
		const kernel=bridge?.kernel as ProcessKernel|undefined;
		return kernel?.pickWindow?.bind(kernel);
	},pid=>!dead&&descriptors.has('taskmanager')&&searchParams.get('taskmanager-identify')==='1'&&processIds.get('taskmanager')===pid);
	cleanups.push(()=>picking.dispose());
	const livePid=(pid:number)=>!dead&&([...processIds.values()].includes(pid)||cliPids.has(pid));
	const ptys=serveGuestPtys(rpc,()=>bridge?.pty,livePid);
	const captures=serveGuestCapture(rpc,()=>bridge?.spawnCapture.bind(bridge),livePid);
	cleanups.push(()=>captures.dispose());
	cleanups.push(()=>{void ptys.dispose().catch(console.error);});
	rpc.on('cli.finished',(pid:number)=>{if(cliPids.delete(pid)){captures.release(pid);void ptys.release(pid).catch(console.error);for(const id of [...views.keys()])if(cliViewOf(id,pid))disposeView(id);}});
	rpc.on('cli.error',(pid:number,message:string)=>console.error('Native CLI '+pid+': '+message));
	cleanups.push(()=>cliPids.clear());
	type ProcessKernel={
		registerPageProcess?(spec:{argv:string[];runtime:'js';path:string;ppid?:number},handlers:{onExit:(code:number,signal:number)=>void;onSignal:(signal:number)=>void}):Promise<number>;
		unregisterPageProcess?(pid:number,code:number,signal:number):Promise<boolean>;
		killAcknowledged?(pid:number,signal:number):Promise<number>;
		setPriority?(pid:number,nice:number,caller?:number,which?:number):Promise<number>|number;
		pickWindow?(pid:number,signal?:AbortSignal):Promise<number>;
		writePageProcess?(pid:number,fd:number,bytes:Uint8Array):Promise<number>|number;
		setPageProcessSignalDisposition?(pid:number,signal:number,disposition:string):Promise<number>|number;
	};
	rpc.handle('process.register',async(id:string,argv:string[],parentPid?:number)=>{
		if(processIds.has(id))throw Error('Duplicate native process instance: '+id);
		const kernel=requireBridge().kernel as ProcessKernel;
		if(!kernel.registerPageProcess||!kernel.unregisterPageProcess)throw Error('Native process registration requires the 0e kernel');
		let earlyExit:{code:number;signal:number}|undefined,registeredPid:number|undefined;
		// parentPid: the guest process that launched this one (the kernel
		// keeps 0 for a PID that is not live)
		const ppid=Number.isSafeInteger(parentPid)&&parentPid!>0?parentPid:undefined;
		const pid=await kernel.registerPageProcess({argv:[...argv],runtime:'js',path:argv[0].startsWith('/')?argv[0]:'/usr/bin/'+basename(argv[0]),...(ppid!==undefined?{ppid}:{})},{
			onExit:(code,signal)=>{
				if(registeredPid===undefined){earlyExit={code,signal};return;}
				if(processIds.get(id)===registeredPid){logoutGrabs.release(id);processIds.delete(id);picking.release(registeredPid);captures.release(registeredPid);void ptys.release(registeredPid).catch(console.error);rpc.emit('process.exited',[id,registeredPid,code,signal]);}
			},
			// The kernel also reports signals whose default action is to
			// ignore; the Worker passes on only those the process catches.
			onSignal:signal=>{if(registeredPid!==undefined&&processIds.get(id)===registeredPid)rpc.emit('process.signal',[id,registeredPid,signal]);},
		});
		registeredPid=pid;
		if(earlyExit)throw Error('Native process exited before registration completed');
		if(dead){await kernel.unregisterPageProcess(pid,1,0);throw Error('Native shell is closed');}
		processIds.set(id,pid);
		return pid;
	});
	// Keep in step with bootProcessPorts in nativePorts.ts; a value import
	// of that module would pull the port runtime into the page bundle.
	const bootProcessIds=new Set<string>(['session','xfconfd']);
	const sessionBootKernel=(id:string,pid:number)=>{
		if(dead||!bootProcessIds.has(id)||!descriptors.has(id as NativePortId)||processIds.get(id)!==pid)throw Object.assign(Error('Unknown session boot process'),{errno:71});
		return requireBridge().kernel as ProcessKernel;
	};
	rpc.handle('process.boot.write',async(id:string,pid:number,fd:number,bytes:Uint8Array)=>{
		const kernel=sessionBootKernel(id,pid);
		if(!kernel.writePageProcess)throw Error('Session boot stdio unavailable');
		if((fd!==1&&fd!==2)||!(bytes instanceof Uint8Array))throw Error('Invalid session boot output');
		const n=await kernel.writePageProcess(pid,fd,bytes);
		if(n!==bytes.length)throw Object.assign(Error('Session boot write failed'),{errno:n<0?-n:29});
	});
	rpc.handle('process.boot.sigaction',async(id:string,pid:number,signal:number,disposition:string)=>{
		const kernel=sessionBootKernel(id,pid);
		if(!kernel.setPageProcessSignalDisposition)throw Error('Session boot signal disposition unavailable');
		const n=await kernel.setPageProcessSignalDisposition(pid,signal,disposition);
		if(n!==0)throw Object.assign(Error('Session boot sigaction failed'),{errno:-n});
	});
	rpc.handle('process.boot.exit',async(id:string,pid:number,code:number)=>{
		const kernel=sessionBootKernel(id,pid);
		if(!Number.isInteger(code)||code<0||code>255||!kernel.unregisterPageProcess)throw Error('Invalid session boot exit');
		// Leave registration intact until onExit: the runtime receives
		// the real kernel exit event and releases its handle exactly once.
		if(!await kernel.unregisterPageProcess(pid,code,0))throw Error('Session boot already exited');
	});

	rpc.handle('process.unregister',async(id:string,pid:number,code:number,signal:number)=>{
		if(processIds.get(id)!==pid)return;
		logoutGrabs.release(id);
		processIds.delete(id);
		picking.release(pid);
		captures.release(pid);
		await ptys.release(pid);
		const kernel=requireBridge().kernel as ProcessKernel;
		if(!kernel.unregisterPageProcess)throw Error('Native process unregister unavailable');
		await kernel.unregisterPageProcess(pid,code,signal);
	});
	cleanups.push(()=>{const kernel=bridge?.kernel as ProcessKernel|undefined;for(const pid of processIds.values())void kernel?.unregisterPageProcess?.(pid,1,0).catch(console.error);processIds.clear();});
	const authority=new Map<number,GuestAuthorityFs>();
	const authorityFor=(pid:number)=>{
		const bridge=requireBridge(),kernel=bridge.kernel as {procs:Map<number,{exited?:boolean;placeholder?:boolean}>};
		const identity=kernel.procs.get(pid);
		const live=()=>!!identity&&kernel.procs.get(pid)===identity&&!identity.exited&&!identity.placeholder;
		if(!live()){authority.delete(pid);throw Object.assign(Error('Guest process no longer exists'),{code:'ESRCH',errno:71});}
		let fs=authority.get(pid);
		if(!fs){
			fs=createGuestAuthorityFs(bridge.files as Parameters<typeof createGuestAuthorityFs>[0],pid,bridge.home,live);
			authority.set(pid,fs);
		}
		return fs;
	};
	rpc.handle('guest.authority.page',(pid:number,op:string,path:string,data:unknown)=>authorityFor(pid).page(op,path,data));
	rpc.handle('guest.authority.request',(pid:number,op:number,a:number,b:number,payload:Uint8Array)=>authorityFor(pid).request(pid,op,a,b,payload));
	cleanups.push(()=>authority.clear());
	rpc.handle('fileClipboard.get',()=>guestClipboardGetRevisioned());
	rpc.handle('fileClipboard.set',(paths:string[],cut:boolean)=>{
		if(!Array.isArray(paths)||!paths.length||!paths.every(path=>typeof path==='string'&&path.startsWith('/')&&!path.includes('\0'))||typeof cut!=='boolean')
			throw Error('Invalid guest file clipboard selection');
		guestClipboardSet({path:paths[0],paths,cut});
	});
	rpc.handle('fileClipboard.clearIfOwned',(revision:number|string)=>guestClipboardClearIfOwned(revision));
	const fileClipboardChanged=()=>rpc.emit('fileClipboard.changed',[]);
	window.addEventListener('vibeos:file-clipboard-changed',fileClipboardChanged);
	cleanups.push(()=>window.removeEventListener('vibeos:file-clipboard-changed',fileClipboardChanged));
	rpc.handle('guest.waitForExit',async(pid:number)=>{
		const kernel=requireBridge().kernel as {waitForExit?(pid:number):Promise<number>};
		if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Invalid guest wait PID');
		if(!kernel.waitForExit)throw Error('Native guest wait requires the kernel CLI provider');
		return await kernel.waitForExit(pid);
	});
	rpc.handle('vibeos.open',(appId:string,args:string[]=[])=>{
		if(dead||typeof appId!=='string'||!appId)return false;
		return openVibeosApp(appId,Array.isArray(args)?args.map(String):[]);
	});
	const win32VmExeScanCache=new Map<string,Promise<string[]>>();
	const win32RegistryCache=new Map<string,Promise<import('../../nt/registry').NtRegistry>>();
	const WIN32_PROBE_DIRS=[
		'/WINDOWS/system32','/WINNT/system32','/Windows/System32',
		'/WINDOWS','/WINNT','/Windows',
		'/Program Files/Windows NT/Accessories','/Program Files/Accessories',
		'/Program Files/Internet Explorer','/Program Files/Windows Media Player',
	];
	rpc.handle('win32.queryFileAssociations',async(uri:string)=>{
		if(dead||typeof uri!=='string'||!uri)return null;
		const {parseWindowsDriveContext,queryWindowsFileAssociations,windowsRecommendedAppToAppInfo}=await import('../../nt/windowsFileAssoc');
		const ctx=parseWindowsDriveContext(uri);
		if(!ctx)return null;
		let existingExePaths:string[]=[];
		if(ctx.kind==='vm'&&ctx.vmId){
			const vmId=ctx.vmId;
			let scanPromise=win32VmExeScanCache.get(vmId);
			if(!scanPromise){
				scanPromise=(async()=>{
					const {getMountedVmDisk}=await import('../../dom/vmDiskMount');
					const mount=getMountedVmDisk(vmId);
					if(!mount)return [];
					const found:string[]=[];
					for(const dir of WIN32_PROBE_DIRS){
						try{
							const entries=await mount.listDir(dir);
							for(const entry of entries){
								if(!entry.directory&&/\.(exe|com)$/i.test(entry.name))found.push(entry.relPath);
							}
						}catch{
							// directory does not exist on this VM
						}
					}
					return found;
				})().catch(()=>{win32VmExeScanCache.delete(vmId);return [];});
				win32VmExeScanCache.set(vmId,scanPromise);
			}
			existingExePaths=await scanPromise;
		}
		const regKey=ctx.osId||ctx.vmId||'default';
		let regPromise=win32RegistryCache.get(regKey);
		if(!regPromise){
			regPromise=(async()=>{
				const {NtRegistry}=await import('../../nt/registry');
				const reg=new NtRegistry();
				if(ctx.osId){
					try{
						const {loadPrefixHivesIntoRegistry}=await import('../../nt/prefixManager');
						await loadPrefixHivesIntoRegistry(ctx.osId,reg);
					}catch{
						// Prefix hives not provisioned yet; seeded registry defaults still apply.
					}
				}
				return reg;
			})();
			win32RegistryCache.set(regKey,regPromise);
		}
		const registry=await regPromise;
		const recs=queryWindowsFileAssociations(ctx.relPath,{
			registry,
			osId:ctx.osId,
			vmId:ctx.vmId,
			existingExePaths,
		});
		if(!recs.length)return null;
		const recommendedApps=recs.map(windowsRecommendedAppToAppInfo);
		const defaultIdx=recs.findIndex(r=>r.isDefault);
		return {
			defaultApp:defaultIdx>=0?recommendedApps[defaultIdx]:recommendedApps[0]??null,
			recommendedApps,
		};
	});
	// ppid names the native process that launches the program (Settings Manager
	// starting a dialog), so the child is that process's child as in the wasm build.
	rpc.handle('guest.spawn',(argv:string[],options?:{cwd?:string;env?:Record<string,string>;ppid?:number})=>{
		if(options?.ppid!==undefined&&(!Number.isSafeInteger(options.ppid)||options.ppid<=0||!livePid(options.ppid)))throw Error('Invalid guest spawn parent PID');
		return requireBridge().spawn(argv,options).pid;
	});
	rpc.handle('guest.system.uname',()=>guestUname(requireBridge().kernel as GuestSystemKernel));
	rpc.handle('guest.system.statvfs',(pid:number,path:string)=>{
		if(!livePid(pid))throw Object.assign(Error('Guest process no longer exists'),{code:'ESRCH',errno:71});
		return guestStatvfs(requireBridge().kernel as GuestSystemKernel,path);
	});
	rpc.handle('guest.kill',(pid:number,signal:number)=>{const b=requireBridge(),k=b.kernel as ProcessKernel;return k.killAcknowledged?k.killAcknowledged(pid,signal):b.kill(pid,signal);});
	rpc.handle('guest.setPriority',(pid:number,nice:number,caller?:number,which?:number)=>{const b=requireBridge(),k=b.kernel as ProcessKernel;if(!k.setPriority)throw Error('Guest setpriority is not available in this kernel');return k.setPriority(pid,nice,caller,which);});
	const liveSession=(id:string)=>!dead&&id==='session'&&descriptors.has('session')&&processIds.has(id);
	rpc.handle('session.root.capture',async(id:string)=>{
		if(!liveSession(id))return;
		const shot=await captureRootBacking(requireBridge());
		if(!shot||!liveSession(id))return;
		return new RpcTransfer(shot,[shot.rgba.buffer as ArrayBuffer]);
	});
	rpc.handle('session.keyboard.grab',(id:string,target:LogoutGrabTarget)=>{
		if(!liveSession(id))return;
		const wm=getWmHost();if(!wm)return;
		return logoutGrabs.acquire(id,target,wm as typeof wm&Partial<LogoutKeyboardProvider>,wm.display,views.get(id)?.root);
	});
	rpc.handle('session.keyboard.release',(id:string,token:number)=>logoutGrabs.release(id,token));
	rpc.handle('session.capabilities',()=>{if(!actions)throw Error('Virtual session actions unavailable');return actions.capabilities();});
	rpc.handle('session.action',(action:SessionAction)=>{if(!actions)throw Error('Virtual session actions unavailable');return actions.invoke(action);});
	cleanups.push(()=>detachActions?.());
	rpc.handle('session.environment',env=>requireBridge().installEnvironment(env));
	rpc.handle('session.removeEnvironment',()=>requireBridge().removeEnvironment());
	const wmMethods=new Set(['activate','minimize','unminimize','maximize','unmaximize','fullscreen','unfullscreen','close','moveToWorkspace','activateWorkspace','showDesktop']);
	rpc.handle('wm.action',(method:string,...args:unknown[])=>{
		const wm=getWmHost();if(!wm||!wmMethods.has(method))throw Error('Unsupported WM operation '+method);
		const fn=wm.windows[method as keyof typeof wm.windows] as (...values:unknown[])=>unknown;
		return fn(...args);
	});
	async function dispose():Promise<void>{
		if(dead)return;
		try{await rpc.call('dispose');}catch(error){console.error('Native worker disposal',error);}
		finally{
			dead=true;cancelAnimationFrame(frame);pending.length=0;
			for(const cleanup of cleanups.splice(0))cleanup();
			for(const id of [...views.keys()])disposeView(id);
			rpc.close();worker.removeEventListener('error',fail);worker.terminate();bridge=undefined;
		}
	}
	try{
		const selected=await rpc.call<NativePortMetadata[]>('prepare',[search]);
		bootMark('prepared');
		if(JSON.stringify(selected)!==JSON.stringify(metadata))throw Error('Native page/worker registry mismatch');
	}catch(error){for(const style of themeStyles.values())style.remove();themeStyles.clear();rpc.close();worker.terminate();throw error;}
	// Right after the desktop is painted and interactive (vibeos:shell-native),
	// idle-prefetch lazy app chunks on both page and worker so opening any app
	// or settings dialog hits parsed memory with zero network wait and zero
	// contention with cold boot or takeover layout.
	const primaryPrefetchIds:NativePortId[]=[
		'terminal','thunar','mousepad','taskmanager','appfinder','settings','about',
	];
	const secondaryPrefetchIds:NativePortId[]=[
		'xfwm4-settings','xfdesktop-settings','notifyd-config',
		'screenshooter','desktop-item-edit','fastfetch','xfconf-query','busybox',
	];
	let prefetched=false,prefetchTimer=0,prefetchIdle=0;
	const winIdle=window as Window&{
		requestIdleCallback?:(cb:()=>void,opts?:{timeout:number})=>number;
		cancelIdleCallback?:(id:number)=>void;
	};
	const runPrefetchNow=()=>{
		if(dead)return;
		void prefetchPorts(primaryPrefetchIds,search).then(()=>{
			if(!dead)void prefetchPorts(secondaryPrefetchIds,search);
		});
		void rpc.call('prefetch',[primaryPrefetchIds]).then(()=>{
			if(!dead)void rpc.call('prefetch',[secondaryPrefetchIds]).catch(()=>{});
		}).catch(()=>{});
	};
	const schedulePostBootPrefetch=()=>{
		if(prefetched||dead)return;
		prefetched=true;
		window.removeEventListener('vibeos:shell-native',schedulePostBootPrefetch);
		// Let the takeover frame and afterShellStart settle before prewarming.
		prefetchTimer=window.setTimeout(()=>{
			prefetchTimer=0;
			if(dead)return;
			if(typeof winIdle.requestIdleCallback==='function'){
				prefetchIdle=winIdle.requestIdleCallback(()=>{prefetchIdle=0;runPrefetchNow();},{timeout:1500});
			}else{
				runPrefetchNow();
			}
		},200);
	};
	window.addEventListener('vibeos:shell-native',schedulePostBootPrefetch);
	if(window.vibeosNativeShell?.state?.()==='native')schedulePostBootPrefetch();
	cleanups.push(()=>{
		window.removeEventListener('vibeos:shell-native',schedulePostBootPrefetch);
		if(prefetchTimer){window.clearTimeout(prefetchTimer);prefetchTimer=0;}
		if(prefetchIdle){winIdle.cancelIdleCallback?.(prefetchIdle);prefetchIdle=0;}
	});
	return {
		metadata,
		async initialize(value){
			if(bridge)throw Error('Native shell already initialized');bridge=value;
			// a selected port's CLI program the session build does not package
			// joins the kernel's program table, so the kernel spawns it and
			// routes it to the port (jsOnlyNativePrograms)
			const table=(value.kernel as {programs?:Record<string,unknown>}).programs;
			for(const name of jsOnlyProgramsSelected(searchParams))
				if(table&&!Object.hasOwn(table,name))table[name]={script:null,factory:null,display:false};
			const load=Object.values(sessionActionModules)[0];
			if(load){actionsModule=await load();actions=actionsModule.virtualSessionActions();}
			else if(descriptors.has('session'))throw Error('Native session page action adapter is missing');
			const fs=createSessionFiles(value.rootfs,value.files,value.kernel,value.home);
			guestTextFs=fs;
			rpc.handle('guest.fs',(op,path,data,pid=0)=>{
				if(pid!==0&&!cliPids.has(pid)&&![...processIds.values()].includes(pid))throw Error('Unknown native controller PID');
				return fs(op,path,data,pid);
			});
			const wm=getWmHost();
			// The snapshot and subscriptions are captured synchronously.
			const snapshot:WmSnapshot=wm?{...wm.snapshot(),monitors:wm.display.monitors(),activeMonitor:wm.display.activeMonitor()}:{windows:[],workspaces:[],workspace:0,showingDesktop:false,monitors:[]};
			if(wm){
				cleanups.push(wm.windows.subscribe(event=>rpc.emit('wm.event',[event])));
				cleanups.push(wm.display.subscribe(monitors=>rpc.emit('wm.monitors',[monitors,wm.display.activeMonitor()])));
			}
			const provider=getWindowStateProvider();
			if(provider){snapshot.windowStates=provider.list();cleanups.push(provider.subscribe(event=>rpc.emit('wm.state',[event])));}
			const fsChangeBuffer=(value.files as {changeBuffer?:SharedArrayBuffer}|undefined)?.changeBuffer;
			bootMark('initialize');
			await rpc.call('initialize',[{...value.env},snapshot,{},Boolean(wm&&getDesktop()),!!value.pty,nativeDataDirs,fsChangeBuffer]);
			bootMark('initialized');
		},
		async startService(id){
			bootMark('service:'+id);
			const started=await rpc.call<boolean>('startService',[id],[],id==='session'?null:60000);
			bootMark('service-done:'+id);
			if(id==='session'&&started&&!detachActions){
				if(!actionsModule)throw Error('Native session page action adapter is missing');
				detachActions=actionsModule.attachSessionActions(argv=>dispatchSessionAction(
					argv,args=>registry.route(search,args),args=>requireBridge().spawn(args),
					args=>rpc.call<boolean>('launch',[args]),
				));
			}
			return started;
		},
		async startBoot(){await rpc.call('startBoot',[],[],null);bootReady=true;bootMark('boot-ready');for(const entry of [...shellMounts])entry.check();},
		launch:(argv,environment)=>rpc.call('launch',[argv,environment]),
		route:argv=>registry.route(search,argv),
		async startCli(init,port){
			validateCliInit(init);
			if(dead||registry.route(search,init.argv)!=='cli'||cliPids.has(init.pid)){port.close();throw Error('Invalid native CLI dispatch');}
			const portId=registry.program(init.argv[0]);
			if(!portId){port.close();throw Error('Unknown native CLI program');}
			cliPids.set(init.pid,portId);
			try{await rpc.call('cli.start',[init,port],[port]);}
			catch(error){cliPids.delete(init.pid);port.close();throw error;}
		},
		replaces:argv0=>metadata.some(m=>m.replaces.some(p=>basename(p)===basename(argv0))),
		dispose,
	};
}
