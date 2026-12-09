import type { CloneValue, ProgramMessage, ViewFactory, WorkerContext } from '../shell';
import type { PlatformServices } from './index';
import type { XfconfTransport } from './xfconfCache';
import { XfconfClient } from './xfconfChannel';
import type { Variant, Unsubscribe } from './types';
import {encodeScaledRootPng} from '../theme/pixbufPng';
import type {RootScreenshot} from './rootWindow';
import type {LogoutGrabTarget,NativeWindowHints} from './logoutHost';
import {nativePortSelected,nativePortExplicit} from './nativeDefaults';
import {validateCliResult,type NativeCliDescriptor,type NativeCliInvocation,type NativeCliResult,type NativeCliViewHost,type NativeCliWindow,type NativeCliProcess} from './cli';
import {NativeBus} from './bus';
import {bootMark} from './bootTrace';
import {startXdgDesktopPortal,type XdgDesktopPortalHandle} from './xdgPortal';

export const nativePortIds = ['panel', 'xfdesktop', 'notifyd', 'taskmanager', 'appfinder', 'xfconfd', 'session', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'xfconf-query', 'notifyd-config', 'thunar', 'terminal', 'mousepad', 'fastfetch', 'busybox', 'screenshooter', 'desktop-item-edit'] as const;
export type NativePortId = typeof nativePortIds[number];
// Boot services whose registered kernel process writes its own stdio,
// sets signal dispositions and exits: xfce4-session and xfconfd, whose
// wasm programs exit on their own (logout, idle shutdown, lost bus name).
export const bootProcessPorts: ReadonlySet<NativePortId> = new Set<NativePortId>(['session', 'xfconfd']);

export function enabledNativePorts(search: string): NativePortId[] {
	const params = new URLSearchParams(search);
	return nativePortIds.filter(id => nativePortSelected(params, id));
}

export interface DBusMessage {
	type: number;
	flags: number;
	serial: number;
	fields: Map<number, Variant>;
}
export interface DBusCall {
	destination?: string;
	path: string;
	interface?: string;
	member: string;
	signature?: string;
	values?: unknown[];
	flags?: number;
}
export interface DBusSignal extends DBusCall { sender?: string }
export interface DBusPeer {
	busCall(member: string, signature?: string, values?: unknown[]): Promise<unknown[]>;
	call(options: DBusCall): Promise<unknown[]>;
	onMessage(callback: (message: DBusMessage) => void): Unsubscribe;
	onSignal(callback: (signal: DBusSignal) => void): Unsubscribe;
	reply(message: DBusMessage, signature?: string, values?: unknown[], errorName?: string): void;
	signal(options: DBusCall): void;
	close(): void;
}
/** GtkWindowPosition hints currently supported by the native WM. */
export type GtkWindowPosition='none'|'center'|'center-on-parent';
export interface NativeViewOptions extends NativeWindowHints {
	title?: string;
	/** GtkWindow icon name and explicit desktop entry identity. */
	iconName?: string;
	desktopId?: string;
	position?: GtkWindowPosition;
	/** Per-process GTK preference, applied to all of its detached surfaces. */
	preferDark?:boolean;
	/** Read this process's GTK settings files instead of XFCE xsettings. */
	ignoreXsettings?:boolean;
	width?: number;
	height?: number;
	modal?: boolean;
	maximized?: boolean;
	fullscreen?: boolean;
	resizable?: boolean;
	transientFor?: string;
	kind?: 'window' | 'dock' | 'desktop' | 'popup';
	/** gtk_window_set_titlebar with a GtkHeaderBar: the frame draws no
	 * titlebar and the view's header bar moves, maximizes and closes it. */
	clientDecorated?: boolean;
}
/** Runtime supplies the registered process's argv[0], not the view caller. */
export interface NativeViewOpenOptions extends NativeViewOptions { program?: string; settingsEnvironment?:Readonly<Record<string,string>> }
export interface NativeCloseGeometry { width: number; height: number; maximized: boolean; fullscreen: boolean }
export interface NativeIceConnection { id: number; pid: number; hostname: string; port: MessagePort }
export interface NativeSessionEnvironment { SESSION_MANAGER: string; ICEAUTHORITY: string }
export interface SessionClientLifecycle {
	onExit(callback:()=>void):Unsubscribe;
	stop():Promise<void>;
}
export type SessionClientLaunch={kind:'native';ready:Promise<void>;lifecycle:SessionClientLifecycle}|{kind:'guest';pid:number};
export interface SessionBootModal {close():Promise<void>}
export interface SessionBootModalOptions {title:string;modal:true;kind:'popup';resizable:false}
export interface SessionBootReceiver {receive(message:ProgramMessage):void|Promise<void>;cancel():void}
export interface NativePortHost {
	connectDBus(): Promise<DBusPeer>;
	readDBusBody(message: DBusMessage): unknown[];
	listenNativeIce(path: string, accept: (connection: NativeIceConnection) => void): Promise<Unsubscribe>;
	installSessionEnvironment(env: NativeSessionEnvironment): Promise<Unsubscribe>;
	launchSessionClient(argv:string[],options?:{cwd?:string;env?:Record<string,string>}):Promise<SessionClientLaunch>;
	openBootModal(options:SessionBootModalOptions,receiver:SessionBootReceiver):Promise<SessionBootModal>;
	/** Session-only capabilities; absent provider yields undefined. */
	tryGrabLogoutKeyboard?(target:LogoutGrabTarget):Promise<(()=>void|Promise<void>)|undefined>;
	captureRootWindow?():Promise<RootScreenshot|undefined>;
	encodeScaledRootPng?(image:RootScreenshot,width:number,height:number):Promise<Uint8Array>;
	openView(options?: NativeViewOptions): Promise<string | undefined>;
	setPreferDark?(value:boolean):Promise<void>;
	setTitle?(title:string):Promise<void>;
	setIcon?(icon:string):Promise<void>;
	closeView(): Promise<void>;
	/** A further toplevel of this same process, keyed by the port (one GTK
	 * process with several windows: xfce4-terminal, Mousepad). Each key is
	 * its own WM frame; the instance ends when its last view closes. */
	openKeyedView?(key:string,options?:NativeViewOptions):Promise<string|undefined>;
	setKeyedTitle?(key:string,title:string):Promise<void>;
	closeKeyedView?(key:string):Promise<void>;
}
// Boot service IO is bound to its registered process and never reuses
// the command invocation's separate fd table.
export interface NativeBootProcess {
	readonly pid:number;
	stdout(bytes:Uint8Array):Promise<void>;
	stderr(bytes:Uint8Array):Promise<void>;
	setSignalDisposition(signal:number,disposition:'default'|'ignore'|'catch'):Promise<void>;
	/** Handlers run for signals whose disposition is 'catch'. */
	onSignal(handler:(signal:number)=>void):()=>void;
	exit(code:number):Promise<void>;
}
export interface NativePortContext extends WorkerContext {
	search: string;
	portId: NativePortId;
	instanceId: string;
	argv: readonly string[];
	env: Readonly<Record<string,string>>;
	pid?:number;
	process?:NativeBootProcess;
	/** Send to one keyed view (NativePortHost.openKeyedView). */
	sendView?(key:string,type:string,payload?:CloneValue):void;
}
export interface NativePortHandle {
	receive?(message: ProgramMessage): void | Promise<void>;
	/** A message from a keyed view. */
	receiveView?(key:string,message:ProgramMessage):void|Promise<void>;
	/** The WM closed a keyed view; the runtime has disposed it on the page. */
	keyedViewClosed?(key:string,geometry?:NativeCloseGeometry):void|Promise<void>;
	launch?(argv: readonly string[]): void | Promise<void>;
	beforeClose?(geometry: NativeCloseGeometry): void | Promise<void>;
	dispose(): void | Promise<void>;
	transport?: XfconfTransport;
	/** The launch finished without a window, like a GTK main () that returns
	 * before gtk_main (xfce4-taskmanager --start-hidden without a tray). The
	 * runtime disposes the handle and ends the process with this code. */
	exited?: { code: number };
	/** Read when the view closes, overriding the descriptor's closePolicy
	 * for this instance: a GTK program decides at its last window's destroy
	 * whether gtk_main_quit runs (xfce4-appfinder without its D-Bus service,
	 * or with /enable-service off). */
	readonly closePolicy?: 'dispose' | 'keep-running';
}
export interface NativePortDescriptor {
	id: NativePortId;
	/** Explicit per-port boolean query switches, never forwarded for a disabled port. */
	optInKeys?: readonly string[];
	replaces: readonly string[];
	busNames: readonly string[];
	startup?: 'boot' | 'on-demand';
	bootArgv?: readonly string[];
	instancePolicy?: 'singleton' | 'per-launch';
	/** A singleton port's argv that asks for its own process, as
	 * G_APPLICATION_NON_UNIQUE does for xfce4-taskmanager --standalone. That
	 * launch gets a separate per-launch instance and must claim no bus name. */
	nonUnique?(argv: readonly string[]): boolean;
	closePolicy?: 'dispose' | 'keep-running';
	view?: ViewFactory;
	cli?: NativeCliDescriptor;
	/** Lazily resolves the real descriptor for on-demand ports loaded after boot. */
	load?(): Promise<NativePortDescriptor>;
	start(host: NativePortHost, context: NativePortContext): NativePortHandle | Promise<NativePortHandle>;
}
export interface NativePortMetadata {
	id: NativePortId;
	replaces: readonly string[];
	busNames: readonly string[];
	startup: 'boot' | 'on-demand';
	cliNames?: readonly string[];
}
function validCloseGeometry(geometry: NativeCloseGeometry | undefined): geometry is NativeCloseGeometry {
	return !!geometry && Number.isFinite(geometry.width) && Number.isFinite(geometry.height) &&
		geometry.width > 0 && geometry.height > 0 && typeof geometry.maximized === 'boolean' &&
		typeof geometry.fullscreen === 'boolean';
}
function basename(path: string): string { return path.substring(path.lastIndexOf('/') + 1); }

export class NativePortRegistry {
	private readonly ports = new Map<NativePortId, NativePortDescriptor>();
	private readonly programs = new Map<string, NativePortId>();
	constructor(descriptors: readonly NativePortDescriptor[]) {
		const names = new Set<string>(), optInKeys = new Set<string>();
		for (const port of descriptors) {
			if (!nativePortIds.includes(port.id) || this.ports.has(port.id)) throw Error('Invalid or duplicate native port: ' + port.id);
			for (const key of port.optInKeys??[]) {
				if(!key.startsWith(port.id+'-')||!/^[a-z][a-z0-9-]*$/.test(key)||key.startsWith('native-')||optInKeys.has(key))throw Error('Invalid or duplicate native port opt-in: '+key);
				optInKeys.add(key);
			}
			if (port.instancePolicy === 'per-launch' && (port.startup !== 'on-demand' || port.busNames.length)) throw Error('Per-launch ports must be on-demand and own no bus names: ' + port.id);
			if(port.cli){
				const names=new Set(port.replaces.map(basename));
				if(!port.cli.names.length||port.cli.names.some(name=>!name||basename(name)!==name||!names.has(name)))throw Error('Invalid CLI names for '+port.id);
			}
			this.ports.set(port.id, port);
			for (const name of port.replaces) {
				const key = basename(name);
				if (!key || (this.programs.has(key) && this.programs.get(key) !== port.id)) throw Error('Duplicate or invalid native program: ' + name);
				this.programs.set(key, port.id);
			}
			for (const name of port.busNames) {
				if (!name || names.has(name)) throw Error('Duplicate or invalid native bus name: ' + name);
				names.add(name);
			}
		}
	}
	select(search: string): NativePortDescriptor[] {
		const params = new URLSearchParams(search);
		return enabledNativePorts(search).flatMap(id => {
			const port = this.ports.get(id);
			if (port) return [port];
			if (nativePortExplicit(params, id)) throw Error('Native port is enabled but not built: ' + id);
			return [];
		});
	}
	forwardOptIns(pageQuery:URLSearchParams,sessionQuery:URLSearchParams):void {
		for(const port of this.select(sessionQuery.toString()))for(const key of port.optInKeys??[])if(pageQuery.get(key)==='1')sessionQuery.set(key,'1');
	}
	metadata(search: string): NativePortMetadata[] {
		return this.select(search).map(({id, replaces, busNames, startup,cli}) => ({
			id, replaces: [...replaces], busNames: [...busNames], startup: startup ?? 'boot', ...(cli?{cliNames:[...cli.names]}:{}),
		}));
	}
	program(argv0: string): NativePortId | undefined { return this.programs.get(basename(argv0)); }
	route(search:string,argv:readonly string[]):'cli'|'gui'|'wasm'{
		const name=basename(argv[0]??''),id=this.program(name),port=id&&this.ports.get(id);
		if(!port||!enabledNativePorts(search).includes(port.id))return 'wasm';
		if(port.cli?.names.includes(name)){
			if(!port.cli.matches||port.cli.matches(argv))return 'cli';
			if(!port.view)return 'wasm';
		}
		return 'gui';
	}
}

export interface NativePortAdapter {
	services: PlatformServices;
	/** The actual desktop session launch environment, supplied by the page. */
	desktopEnvironment?:Readonly<Record<string,string>>;
	/** Mirrored catalog is visible to the panel process only. */
	panelDataDirs?:string;
	/** Actual page WM/desktop capability, not host DISPLAY or process guesses. */
	cliDisplayAvailable?:boolean;
	connectDBus(): Promise<DBusPeer>;
	readDBusBody(message: DBusMessage): unknown[];
	listenNativeIce?(path: string, accept: (connection: NativeIceConnection) => void): Promise<Unsubscribe>;
	installSessionEnvironment?(env: NativeSessionEnvironment): Promise<Unsubscribe>;
	tryGrabLogoutKeyboard?(instanceId:string,target:LogoutGrabTarget):Promise<(()=>void|Promise<void>)|undefined>;
	captureRootWindow?(instanceId:string):Promise<RootScreenshot|undefined>;
	openView(instanceId: string, options?: NativeViewOpenOptions, portId?: NativePortId, cliPid?:number): Promise<string | undefined>;
	setPreferDark?(instanceId:string,value:boolean):Promise<void>;
	setTitle?(instanceId:string,title:string):Promise<void>;
	setIcon?(instanceId:string,icon:string):Promise<void>;
	closeView(instanceId: string): Promise<void>;
	send(instanceId: string, message: ProgramMessage): void;
	/** parentPid: the guest process that launched this instance, if any. */
	registerProcess?(instanceId:string,argv:readonly string[],parentPid?:number):Promise<number>;
	bootProcess?(instanceId:string,pid:number):NativeBootProcess;
	scopeProcessServices?(pid:number,services:PlatformServices,env:Readonly<Record<string,string>>):{services:PlatformServices;dispose():void};
	unregisterProcess?(instanceId:string,pid:number,code:number,signal:number):Promise<void>;
	spawnGuest?(argv:string[],options?:{cwd?:string;env?:Record<string,string>}):Promise<number>;
}
interface CliView {
	receive(message:ProgramMessage):Promise<void>;
	userClose(geometry?:NativeCloseGeometry):Promise<boolean>;
	shutdown():Promise<void>;
}
interface ActivePort {
	port: NativePortDescriptor;
	handle: NativePortHandle;
	pid?:number;
	releaseServices?():void;
	invalidate(): void;
	// open keyed views of this instance, and whether its own view is open
	keyed:Set<string>;
	mainView:boolean;
}
// Keyed view ids are '<instance>#<key>'; instance ids never contain '#'.
const keyedViewId=(instanceId:string,key:string):string=>{
	if(!/^[A-Za-z0-9_.-]{1,64}$/.test(key))throw Error('Invalid native view key: '+key);
	return instanceId+'#'+key;
};
export const nativeViewOwner=(viewId:string):{instanceId:string;key?:string}=>{
	const at=viewId.indexOf('#');
	return at<0?{instanceId:viewId}:{instanceId:viewId.slice(0,at),key:viewId.slice(at+1)};
};

// Worker-side lifecycle. The adapter is the sole boundary to the real guest
// kernel, D-Bus router and page view host. No substitute desktop or bus.
export class NativePortRuntime {
	private readonly selected = new Map<NativePortId, NativePortDescriptor>();
	private readonly handles = new Map<string, ActivePort>();
	private readonly cliViews = new Map<string,CliView>();
	private readonly queues = new Map<string, Promise<unknown>>();
	// boot marks: the first view message of each instance, when queued and when run
	private readonly firstReceive = new Set<string>();
	private nextInstance = 1;
	private readonly delegatedBoot=new Set<NativePortId>();
	private readonly exits=new Map<string,Set<()=>void>>();
	private readonly bootModals=new Map<string,{receiver:SessionBootReceiver;close():Promise<void>;cancel():Promise<void>}>();
	private readonly services: PlatformServices;
	private directXfconf?: XfconfClient;
	private xdgPortal?: XdgDesktopPortalHandle;
	private sessionEnvironment?: NativeSessionEnvironment;
	private bootCompleted = false;
	private deferredBootTasks: Array<() => void> = [];
	private deferredBootTimer?: ReturnType<typeof setTimeout>;
	private disposed = false;
	constructor(private readonly registry: NativePortRegistry, private readonly search: string, private readonly adapter: NativePortAdapter) {
		for (const port of registry.select(search)) this.selected.set(port.id, port);
		this.services = { ...adapter.services };
	}
	private serial<T>(id: string, operation: () => Promise<T>): Promise<T> {
		const previous = this.queues.get(id) ?? Promise.resolve();
		const next = previous.catch(() => {}).then(operation);
		this.queues.set(id, next);
		void next.finally(() => { if (this.queues.get(id) === next) this.queues.delete(id); }).catch(() => {});
		return next;
	}
	private instanceKey(port:NativePortDescriptor,argv:readonly string[]):string{
		return port.instancePolicy==='per-launch'||port.nonUnique?.(argv)?port.id+':'+this.nextInstance++:port.id;
	}
	private async start(port: NativePortDescriptor, argv: readonly string[], instanceId = String(port.id), environment?:Readonly<Record<string,string>>,parentPid?:number): Promise<number|undefined> {
		if (this.disposed) throw Error('Native port runtime is disposed');
		const existing = this.handles.get(instanceId);
		if (existing) {
			if (!existing.handle.launch) throw Error('Native port does not accept another launch: ' + port.id);
			await existing.handle.launch(argv);
			return existing.pid;
		}
		// The panel's frozen process sees the mirrored desktop catalog.
		// Do not inject its XDG search path into Appfinder or other services.
		// CLI invocations retain io.env exactly.
		const env=Object.freeze({...this.services.env,...this.adapter.desktopEnvironment,...this.sessionEnvironment,...environment,...(port.id==='panel'&&this.adapter.panelDataDirs?{XDG_DATA_DIRS:this.adapter.panelDataDirs}:{})});
		let live = true;
		const host: NativePortHost = {
			setTitle:this.adapter.setTitle?async title=>{
				if(!live||this.disposed)throw Error('Native port is stopped: '+port.id);
				await this.adapter.setTitle!(instanceId,title);
			}:undefined,
			setIcon:this.adapter.setIcon?async icon=>{
				if(!live||this.disposed)throw Error('Native port is stopped: '+port.id);
				await this.adapter.setIcon!(instanceId,icon);
			}:undefined,
			setPreferDark: this.adapter.setPreferDark ? value=>{if(!live||this.disposed)return Promise.reject(Error('Native port is stopped: '+port.id));return this.adapter.setPreferDark!(instanceId,value);}:undefined,
			connectDBus: () => this.adapter.connectDBus(),
			readDBusBody: message => this.adapter.readDBusBody(message),
			listenNativeIce: (path, accept) => {
				if (port.id !== 'session' || !this.adapter.listenNativeIce) return Promise.reject(Error('Native ICE listener is unavailable'));
				return this.adapter.listenNativeIce(path, accept);
			},
			installSessionEnvironment: async value => {
				if (port.id !== 'session' || !this.adapter.installSessionEnvironment) throw Error('Native session environment is unavailable');
				if(this.sessionEnvironment)throw Error('Native session environment already installed');
				const release=await this.adapter.installSessionEnvironment(value);
				const installed={...value};this.sessionEnvironment=installed;
				return ()=>{if(this.sessionEnvironment!==installed)return;this.sessionEnvironment=undefined;release();};
			},
			launchSessionClient: (argv,options)=>{
				if(port.id!=='session'||!live||this.disposed)return Promise.reject(Error('Native session client launcher unavailable'));
				return this.launchSessionClient(argv,{...options,env:{...env,...this.sessionEnvironment,...options?.env}});
			},
			openBootModal:(options,receiver)=>{
				if(port.id!=='session'||!live||this.disposed)return Promise.reject(Error('Native boot modal unavailable'));
				return this.openBootModal(instanceId,options,receiver);
			},
			tryGrabLogoutKeyboard:port.id==='session'&&this.adapter.tryGrabLogoutKeyboard?async target=>{
				if(!live||this.disposed)return;
				const release=await this.adapter.tryGrabLogoutKeyboard!(instanceId,target);
				if(!release)return;
				if(!live||this.disposed){await release();return;}
				let held=true;return async()=>{if(held){held=false;await release();}};
			}:undefined,
			captureRootWindow:port.id==='session'&&this.adapter.captureRootWindow?async()=>{
				if(!live||this.disposed)return;
				const image=await this.adapter.captureRootWindow!(instanceId);
				return live&&!this.disposed?image:undefined;
			}:undefined,
			encodeScaledRootPng:port.id==='session'?async(image,width,height)=>{
				if(!live||this.disposed)throw Error('Native session is stopped');
				return encodeScaledRootPng(image,width,height);
			}:undefined,
			openView: async options => {
				if (!live || this.disposed) throw Error('Native port is stopped: ' + port.id);
				const frame=await this.adapter.openView(instanceId, {...options,program:argv[0],...(options?.ignoreXsettings?{settingsEnvironment:env}:{})}, port.id);
				if(entry)entry.mainView=true;else mainView=true;
				return frame;
			},
			closeView: async () => {
				if(entry)entry.mainView=false;else mainView=false;
				await this.adapter.closeView(instanceId);
			},
			openKeyedView: async (key,options) => {
				if (!live || this.disposed) throw Error('Native port is stopped: ' + port.id);
				const id=keyedViewId(instanceId,key);
				// Register before opening: the view's first message may arrive
				// before the adapter call resolves.
				keyed.add(key);
				try{return await this.adapter.openView(id,{...options,program:argv[0],...(options?.ignoreXsettings?{settingsEnvironment:env}:{})},port.id);}
				catch(error){keyed.delete(key);await this.adapter.closeView(id);throw error;}
			},
			setKeyedTitle:this.adapter.setTitle?async(key,title)=>{
				if(!live||this.disposed||!keyed.has(key))throw Error('Native view is closed: '+port.id+' '+key);
				await this.adapter.setTitle!(keyedViewId(instanceId,key),title);
			}:undefined,
			closeKeyedView: async key => {
				const id=keyedViewId(instanceId,key);
				keyed.delete(key);await this.adapter.closeView(id);
			},
		};
		const keyed=new Set<string>();
		let mainView=false,entry:ActivePort|undefined;
		let handle: NativePortHandle | undefined;
		let pid:number|undefined;
		let scope:ReturnType<NonNullable<NativePortAdapter["scopeProcessServices"]>>|undefined;
		try {
			bootMark('start:'+instanceId);
			if(this.adapter.registerProcess){
				pid=await this.adapter.registerProcess(instanceId,argv,parentPid);
				if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Invalid native process identity');
				bootMark('registered:'+instanceId);
			}
			if(pid!==undefined)scope=this.adapter.scopeProcessServices?.(pid,this.services,env);
			handle = await port.start(host, {
				id: instanceId, instanceId, portId: port.id, services: {...(scope?.services??this.services),env}, search: this.search, argv: [...argv],env,pid,
				process:bootProcessPorts.has(port.id)&&instanceId===port.id&&pid!==undefined?this.adapter.bootProcess?.(instanceId,pid):undefined,
				send: (type: string, payload?: CloneValue) => {
					if (live && !this.disposed) this.adapter.send(instanceId, structuredClone({type, payload}));
				},
				sendView: (key:string,type:string,payload?:CloneValue) => {
					if (live && !this.disposed && keyed.has(key)) this.adapter.send(keyedViewId(instanceId,key), structuredClone({type, payload}));
				},
			});
			bootMark('started:'+instanceId);
			if (this.disposed) throw Error('Native port runtime is disposed');
			if (handle.exited) {
				const code=handle.exited.code;
				if(!Number.isInteger(code)||code<0||code>255)throw Error('Invalid native port exit code: '+port.id);
				live = false;
				try { await handle.dispose(); } finally { try{await this.closeKeyed(instanceId,keyed);await this.adapter.closeView(instanceId);}finally{try{if(pid!==undefined)await this.adapter.unregisterProcess?.(instanceId,pid,code,0);}finally{scope?.dispose();this.emitExit(instanceId);}} }
				return pid;
			}
			if (port.id === 'xfconfd') {
				if (!handle.transport) throw Error('Native xfconfd did not provide its direct transport');
				this.directXfconf = new XfconfClient(handle.transport);
				this.services.xfconf = this.directXfconf;
			}
			entry={ port, handle,pid,releaseServices:scope&&(()=>scope?.dispose()), invalidate: () => { live = false; },keyed,mainView };
			this.handles.set(instanceId, entry);
			return pid;
		} catch (error) {
			live = false;
			try { await this.bootModals.get(instanceId)?.cancel(); await handle?.dispose(); } finally { try{await this.closeKeyed(instanceId,keyed);await this.adapter.closeView(instanceId);}finally{try{if(pid!==undefined)await this.adapter.unregisterProcess?.(instanceId,pid,1,0);}finally{scope?.dispose();this.emitExit(instanceId);}} }
			throw error;
		}
	}
	async startService(id: NativePortId): Promise<boolean> {
		if (this.disposed) throw Error('Native port runtime is disposed');
		const port = this.selected.get(id);
		if (!port) return false;
		if (port.startup === 'on-demand') throw Error('Not a boot service: ' + id);
		// vibeos-session.mjs calls startService('notifyd') alongside
		// startService('session') before startBoot(). Defer notifyd until
		// startDeferredBoot() so it does not compete with panel and xfdesktop
		// on the shared port worker before first paint, while still returning
		// true so the session does not spawn the wasm xfce4-notifyd fallback.
		if (id === 'notifyd' && !this.bootCompleted && this.selected.has('session')) {
			return true;
		}
		await this.serial(id, async () => {
			if (!this.handles.has(id)) await this.start(port, port.bootArgv??[port.replaces[0] ?? id]);
		});
		return true;
	}
	private async startDeferredBoot(deferredIds: readonly NativePortId[]): Promise<void> {
		if (this.disposed) return;
		const tasks = this.deferredBootTasks.splice(0);
		for (const run of tasks) {
			if (this.disposed) return;
			try { run(); } catch (error) { console.warn('Deferred native boot task failed', error); }
		}
		for (const id of deferredIds) {
			if (this.disposed) return;
			const port = this.selected.get(id);
			if (port && port.startup !== 'on-demand' && !this.delegatedBoot.has(id) && !this.handles.has(id)) {
				try { await this.startService(id); } catch (error) { console.warn('Deferred native boot service failed: ' + id, error); }
			}
		}
		if (!this.disposed && !this.xdgPortal && typeof this.adapter.connectDBus === 'function' && typeof this.adapter.readDBusBody === 'function') {
			try {
				this.xdgPortal = await startXdgDesktopPortal({
					connectDBus: () => this.adapter.connectDBus(),
					readDBusBody: message => this.adapter.readDBusBody(message),
					services: this.services,
				});
			} catch (error) {
				console.warn('XDG Desktop Portal startup failed', error);
			}
		}
	}
	async startBoot(): Promise<void> {
		if (this.disposed) throw Error('Native port runtime is disposed');
		// Xfconf must own its name before any other component reads settings.
		// Start session, then panel and xfdesktop in parallel so the desktop
		// paints first. Defer non-visual background daemons (notifyd, Thunar
		// --daemon, xdgPortal) until after bootReady is signalled.
		const criticalSerial: NativePortId[] = ['xfconfd', 'session'];
		const visualShell: NativePortId[] = ['panel', 'xfdesktop'];
		const deferredOrder: NativePortId[] = ['notifyd', 'taskmanager', 'appfinder', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'xfconf-query', 'notifyd-config', 'thunar', 'terminal', 'mousepad', 'fastfetch', 'busybox', 'screenshooter', 'desktop-item-edit'];
		bootMark('boot');
		try {
			for (const id of criticalSerial) {
				const port = this.selected.get(id);
				if (port && port.startup !== 'on-demand' && !this.delegatedBoot.has(id)) await this.startService(id);
			}
			const visualToStart = visualShell.filter(id => {
				const port = this.selected.get(id);
				return !!port && port.startup !== 'on-demand' && !this.delegatedBoot.has(id);
			});
			if (visualToStart.length) {
				await Promise.all(visualToStart.map(id => this.startService(id)));
			}
			this.bootCompleted = true;
			bootMark('boot-done');
			if (!this.disposed) {
				this.deferredBootTimer = setTimeout(() => {
					this.deferredBootTimer = undefined;
					void this.startDeferredBoot(deferredOrder);
				}, 0);
			}
		} catch (error) {
			try { await this.dispose(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Native port startup and cleanup failed'); }
			throw error;
		}
	}
	replaces(argv0: string): boolean {
		const id = this.registry.program(argv0);
		return id !== undefined && this.selected.has(id);
	}
	ready(id: NativePortId): boolean { return [...this.handles.values()].some(entry => entry.port.id === id); }
	instances(id: NativePortId): string[] { return [...this.handles].filter(([,entry]) => entry.port.id === id).map(([key]) => key); }
	async runCli(io:NativeCliInvocation):Promise<NativeCliResult>{
		if(this.disposed)throw Error('Native port runtime is disposed');
		const name=basename(io.argv[0]??''),id=this.registry.program(name),port=id&&this.selected.get(id);
		if(!port||!port.cli||this.registry.route(this.search,io.argv)!=='cli')throw Error('No enabled native CLI descriptor: '+name);
		if(!Number.isSafeInteger(io.pid)||io.pid<=0)throw Error('Native CLI requires an allocated kernel PID');
		const instanceId='cli:'+io.pid;
		if(this.cliViews.has(instanceId))throw Error('Duplicate native CLI view: '+instanceId);
		const env=Object.freeze({...io.env});
		const scope=this.adapter.scopeProcessServices?.(io.pid,this.services,env);
		const services={...(scope?.services??this.services),env};
		// each connection the process opens closes with the invocation
		const buses=new Set<NativeBus>();
		const processHost:NativeCliProcess={
			connectBus:async()=>{
				if(this.disposed||io.signal.aborted)throw Error('Native CLI invocation has ended');
				const bus=new NativeBus(await this.adapter.connectDBus(),message=>this.adapter.readDBusBody(message));
				buses.add(bus);
				try{await bus.initialize();}catch(error){buses.delete(bus);bus.dispose();throw error;}
				const dispose=bus.dispose.bind(bus);
				return Object.assign(bus,{dispose:()=>{if(buses.delete(bus))dispose();}});
			},
		};
		const closeBuses=()=>{for(const bus of [...buses])bus.dispose();};
		if(!port.view||!this.adapter.cliDisplayAvailable){
			try{return validateCliResult(await port.cli.run(io,services,undefined,processHost));}finally{closeBuses();scope?.dispose();}
		}
		// A view is one-shot for this invocation. Register before opening so
		// even a synchronous first message can reach the command.
		let opening:Promise<unknown>|undefined,closing:Promise<void>|undefined;
		let receive:((message:ProgramMessage)=>void|Promise<void>)|undefined;
		let onClose:((geometry?:NativeCloseGeometry)=>void|Promise<void>)|undefined;
		let stopped=false,userClosing=false;
		let messages=Promise.resolve();
		let interrupt!:(reason:unknown)=>void;
		let nextWindow=1;
		const windows=new Map<string,{close():Promise<void>}>();
		const close=():Promise<void>=>{
			if(closing)return closing;
			stopped=true;receive=undefined;onClose=undefined;
			closing=(async()=>{
				await Promise.allSettled([...windows.values()].map(window=>window.close()));
				if(opening){try{await opening;}catch{/* adapter may have partially opened */}await this.adapter.closeView(instanceId);}
			})();
			return closing;
		};
		// one toplevel of a multi-window process, routed by its own view id
		const openWindow=async(options:NativeViewOptions,handler:(message:ProgramMessage)=>void|Promise<void>,closed:(geometry?:NativeCloseGeometry)=>void|Promise<void>,modalMessages:readonly string[]=[]):Promise<NativeCliWindow>=>{
			if(stopped||this.disposed||io.signal.aborted)throw Error('Native CLI view is stopped');
			const id=instanceId+':'+nextWindow++;
			let live=true,windowClosing=false,queue=Promise.resolve(),shut:Promise<void>|undefined;
			const shutdown=()=>{
				if(shut)return shut;
				live=false;
				shut=(async()=>{try{await opened.catch(()=>{});await this.adapter.closeView(id);}finally{windows.delete(id);if(this.cliViews.get(id)===view)this.cliViews.delete(id);}})();
				return shut;
			};
			const view:CliView={
				receive:message=>{
					if(!live)return Promise.resolve();
					// GtkDialog runs a nested main loop. Only explicitly declared
					// modal messages bypass this window's ordinary event queue.
					if(modalMessages.includes(message.type))return Promise.resolve().then(async()=>{if(live)await handler(message);});
					if(windowClosing)return Promise.resolve();
					const next=queue.catch(()=>{}).then(async()=>{if(live)await handler(message);});queue=next;return next;
				},
				async userClose(geometry){
					if(!live)return true;
					if(windowClosing)return false;
					windowClosing=true;
					// Finish edits already queued before closing. The application
					// may cancel (or wait for a nested dialog reply); explicit
					// NativeCliWindow.close is the only approval to unmap.
					try{await queue.catch(()=>{});if(live)await closed(geometry);return !live;}
					finally{windowClosing=false;}
				},
				shutdown,
			};
			this.cliViews.set(id,view);windows.set(id,{close:shutdown});
			const opened=Promise.resolve().then(()=>this.adapter.openView(id,{...options,program:io.argv[0],...(options?.ignoreXsettings?{settingsEnvironment:env}:{})},port.id,io.pid));
			try{await opened;}catch(error){await shutdown();throw error;}
			if(io.signal.aborted||this.disposed||stopped){await shutdown();throw Error('Native CLI view is stopped');}
			return {
				id,
				send:(type,payload)=>{if(live&&!this.disposed&&!io.signal.aborted)this.adapter.send(id,structuredClone({type,payload}));},
				setTitle:async title=>{if(!live)throw Error('Native window is closed: '+id);if(!this.adapter.setTitle)throw Error('Native window titles are unavailable');await this.adapter.setTitle(id,title);},
				setIcon:this.adapter.setIcon?async icon=>{if(!live)throw Error('Native window is closed: '+id);await this.adapter.setIcon!(id,icon);}:undefined,
				close:shutdown,
			};
		};
		const entry:CliView={
			receive:message=>{
				const next=messages.catch(()=>{}).then(async()=>{if(!stopped&&!userClosing)await receive?.(message);});
				messages=next;return next;
			},
			async userClose(geometry){
				if(stopped)return true;
				if(userClosing)return false;
				userClosing=true;
				try{await onClose?.(geometry);}finally{await close();}
				return true;
			},
			shutdown(){interrupt(Error('Native port runtime is disposed'));return close();},
		};
		const view:NativeCliViewHost={
			open:async(options,handler,closed)=>{
				if(stopped||this.disposed||io.signal.aborted)throw Error('Native CLI view is stopped');
				if(opening)throw Error('Native CLI view already opened');
				receive=handler;onClose=closed;
				opening=Promise.resolve().then(()=>this.adapter.openView(instanceId,{...options,program:io.argv[0],...(options?.ignoreXsettings?{settingsEnvironment:env}:{})},port.id,io.pid));
				await opening;
				if(io.signal.aborted||this.disposed)throw Error('Native CLI view is stopped');
			},
			send:(type,payload)=>{if(opening&&!stopped&&!this.disposed&&!io.signal.aborted)this.adapter.send(instanceId,structuredClone({type,payload}));},
			close,
			openWindow,
		};
		this.cliViews.set(instanceId,entry);
		let abort!:()=>void;
		const aborted=new Promise<never>((_,reject)=>{
			interrupt=reject;
			abort=()=>interrupt(io.signal.reason??Error('Native CLI aborted'));
			if(io.signal.aborted)abort();
			else io.signal.addEventListener('abort',abort,{once:true});
		});
		try{
			const command=Promise.resolve().then(()=>{
				if(this.disposed)throw Error('Native port runtime is disposed');
				if(io.signal.aborted)throw io.signal.reason??Error('Native CLI aborted');
				return port.cli!.run(io,services,view,processHost);
			});
			return validateCliResult(await Promise.race([command,aborted]));
		}finally{
			io.signal.removeEventListener('abort',abort);
			try{await close();}finally{
				if(this.cliViews.get(instanceId)===entry)this.cliViews.delete(instanceId);
				closeBuses();scope?.dispose();
			}
		}
	}
	// parentPid: the launching guest process, the parent a new instance
	// reports (a running singleton keeps its own).
	async launchInstance(argv:readonly string[],environment?:Readonly<Record<string,string>>,parentPid?:number):Promise<{instanceId:string;pid?:number}|undefined>{
		const id=this.registry.program(argv[0]??''),port=id&&this.selected.get(id);
		if(!port||this.registry.route(this.search,argv)==='wasm')return undefined;
		if(this.registry.route(this.search,argv)==='cli')throw Error('Native CLI requires kernel invocation: '+argv[0]);
		const instanceId=this.instanceKey(port,argv);
		return this.serial(instanceId,async()=>{
			const pid=await this.start(port,argv,instanceId,environment,parentPid);
			return {instanceId,pid};
		});
	}
	async launch(argv:readonly string[],environment?:Readonly<Record<string,string>>):Promise<boolean>{return (await this.launchInstance(argv,environment))!==undefined;}
	private emitExit(id:string):void{
		const listeners=this.exits.get(id);this.exits.delete(id);
		for(const callback of listeners??[])try{callback();}catch(error){console.error('Native client exit callback',error);}
	}
	private async launchSessionClient(argv:string[],options?:{cwd?:string;env?:Record<string,string>}):Promise<SessionClientLaunch>{
		const id=this.registry.program(argv[0]??''),port=id&&this.selected.get(id);
		if(!port||this.registry.route(this.search,argv)!=='gui'){
			if(!this.adapter.spawnGuest)throw Error('Guest session client launcher unavailable');
			// A native session can still delegate to the WASM panel. Give
			// that real process the same catalog as the normal shell path.
			const guestOptions=basename(argv[0]??'')==='xfce4-panel'&&this.adapter.panelDataDirs
				?{...options,env:{...options?.env,XDG_DATA_DIRS:this.adapter.panelDataDirs}}:options;
			const pid=await this.adapter.spawnGuest(argv,guestOptions);
			if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Guest session client has no allocated PID');
			return {kind:'guest',pid};
		}
		if(port.id==='session')throw Error('Session cannot launch itself as a client');
		if(port.startup!=='on-demand')this.delegatedBoot.add(port.id);
		const key=this.instanceKey(port,argv);
		let listeners=this.exits.get(key);
		if(!listeners)this.exits.set(key,listeners=new Set());
		const identity=listeners;
		// Defer non-visual background daemons (Thunar --daemon) until after
		// panel and xfdesktop mount so xfce4-session does not stall xfdesktop
		// behind loading Thunar's lazy bundle during boot.
		if(port.id==='thunar'&&argv.includes('--daemon')&&!this.bootCompleted){
			let cancelled=false;
			this.deferredBootTasks.push(()=>{
				if(cancelled||this.disposed)return;
				const run=this.serial(key,async()=>{
					if(!cancelled&&!this.disposed&&(!this.handles.has(key)||port.startup==='on-demand'))await this.start(port,argv,key,options?.env);
				});
				void run.catch(()=>{if(this.exits.get(key)===identity)this.emitExit(key);});
			});
			const lifecycle:SessionClientLifecycle={
				onExit:callback=>{
					if(this.exits.get(key)!==identity){callback();return()=>{};}
					identity.add(callback);return()=>identity.delete(callback);
				},
				stop:()=>{
					cancelled=true;
					return this.serial(key,async()=>{
						if(this.exits.get(key)===identity)await this.stop(key);
					});
				},
			};
			return {kind:'native',ready:Promise.resolve(),lifecycle};
		}
		const ready=this.serial(key,async()=>{
			if(!this.handles.has(key)||port.startup==='on-demand')await this.start(port,argv,key,options?.env);
		});
		void ready.catch((err)=>{console.error('Native session client failed:', key, err);if(this.exits.get(key)===identity)this.emitExit(key);});
		const lifecycle:SessionClientLifecycle={
			onExit:callback=>{
				if(this.exits.get(key)!==identity){callback();return()=>{};}
				identity.add(callback);return()=>identity.delete(callback);
			},
			stop:()=>this.serial(key,async()=>{
				if(this.exits.get(key)===identity)await this.stop(key);
			}),
		};
		return {kind:'native',ready,lifecycle};
	}
	private async openBootModal(id:string,options:SessionBootModalOptions,receiver:SessionBootReceiver):Promise<SessionBootModal>{
		if(this.bootModals.has(id))throw Error('Native boot modal already open');
		let closed=false;
		const close=async()=>{
			if(closed)return;closed=true;
			this.bootModals.delete(id);await this.adapter.closeView(id);
		};
		const cancel=async()=>{if(closed)return;try{receiver.cancel();}finally{await close();}};
		this.bootModals.set(id,{receiver,close,cancel});
		try{await this.adapter.openView(id,options,'session');}
		catch(error){await cancel();throw error;}
		return {close};
	}
	receive(id: string, message: ProgramMessage): Promise<void> {
		const cli=this.cliViews.get(id);
		if(cli)return cli.receive(message);
		const modal=this.bootModals.get(id);
		if(modal)return Promise.resolve().then(()=>modal.receiver.receive(message));
		const {instanceId,key}=nativeViewOwner(id);
		if(key!==undefined)return this.serial(instanceId, async () => {
			const entry=this.handles.get(instanceId);
			if(entry?.keyed.has(key))await entry.handle.receiveView?.(key,message);
		});
		const first = !this.firstReceive.has(id);
		if (first) { this.firstReceive.add(id); bootMark('receive-queued:' + id); }
		return this.serial(id, async () => {
			if (first) bootMark('receive-run:' + id + (this.handles.get(id)?.handle.receive ? '' : '-dropped'));
			await this.handles.get(id)?.handle.receive?.(message);
		});
	}
	private async closeKeyed(instanceId:string,keyed:Set<string>):Promise<void>{
		const errors:unknown[]=[];
		for(const key of [...keyed]){keyed.delete(key);try{await this.adapter.closeView(keyedViewId(instanceId,key));}catch(error){errors.push(error);}}
		if(errors.length)throw new AggregateError(errors,'Native keyed view close failed');
	}
	private readonly respawnHistory = new Map<string, number[]>();
	private scheduleDaemonRespawn(id: string): void {
		if (this.disposed) return;
		const now = Date.now();
		const recent = (this.respawnHistory.get(id) ?? []).filter(t => now - t < 10_000);
		if (recent.length >= 5) return;
		recent.push(now);
		this.respawnHistory.set(id, recent);
		const delayMs = id === 'xfconfd' ? 50 : 350;
		setTimeout(() => {
			if (this.disposed || this.handles.has(id)) return;
			void this.startService(id as NativePortId).catch(error => console.warn('Native daemon respawn failed:', id, error));
		}, delayMs);
	}
	async processExited(id:string,pid:number,code:number,signal:number):Promise<void>{
		let respawn = false;
		await this.serial(id,async()=>{
			const entry=this.handles.get(id);
			if(entry?.pid===pid){
				if (id === 'xfconfd') {
					this.directXfconf?.dispose();
					this.directXfconf = undefined;
					this.services.xfconf = this.adapter.services.xfconf;
				}
				await this.stop(id,code,signal,true);
				if (!this.disposed && (signal > 0 || code !== 0) && (id === 'xfconfd' || id === 'session' || id === 'panel' || id === 'xfdesktop' || id === 'notifyd')) {
					respawn = true;
				}
			}
		});
		if (respawn) this.scheduleDaemonRespawn(id);
	}
	private async stop(id: string,code=0,signal=0,alreadyExited=false): Promise<void> {
		const entry = this.handles.get(id);
		if (!entry) return;
		this.handles.delete(id);
		entry.invalidate();
		try { await entry.handle.dispose(); } finally { try { await this.closeKeyed(id,entry.keyed);await this.adapter.closeView(id); } finally { try{if(entry.pid!==undefined&&!alreadyExited)await this.adapter.unregisterProcess?.(id,entry.pid,code,signal);}finally{entry.releaseServices?.();this.emitExit(id);} } }
	}
	async viewClosed(id: string, geometry?: NativeCloseGeometry): Promise<boolean> {
		// A CLI view saves its window size from the same WM geometry a GUI
		// handle gets in beforeClose; a malformed one is dropped, not fatal,
		// because the close itself must still end the process. The result is
		// the close approval: a GtkApplication window may cancel it.
		const cli=this.cliViews.get(id);if(cli)return cli.userClose(validCloseGeometry(geometry)?{...geometry}:undefined);
		const modal=this.bootModals.get(id);if(modal){await modal.cancel();return true;}
		const {instanceId,key}=nativeViewOwner(id);
		if(key!==undefined){
			await this.serial(instanceId,async()=>{
				const entry=this.handles.get(instanceId);
				if(!entry||!entry.keyed.has(key))return;
				entry.keyed.delete(key);
				try{await entry.handle.keyedViewClosed?.(key,geometry&&{...geometry});}
				finally{await this.adapter.closeView(id);}
				if(!entry.keyed.size&&!entry.mainView&&entry.port.startup==='on-demand'&&(entry.handle.closePolicy??entry.port.closePolicy)!=='keep-running')await this.stop(instanceId);
			});
			return true;
		}
		await this.serial(id, async () => {
			const entry = this.handles.get(id);
			if (!entry) return;
			entry.mainView=false;
			if (entry.handle.beforeClose) {
				if (!validCloseGeometry(geometry)) throw Error('Native WM close geometry required: ' + id);
				await entry.handle.beforeClose({...geometry});
			}
			// A process with other windows open keeps running.
			if (entry.port.startup === 'on-demand' && (entry.handle.closePolicy ?? entry.port.closePolicy) !== 'keep-running' && !entry.keyed.size) await this.stop(id);
		});
		return true;
	}
	async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;
		if (this.deferredBootTimer !== undefined) {
			clearTimeout(this.deferredBootTimer);
			this.deferredBootTimer = undefined;
		}
		this.deferredBootTasks.length = 0;
		await Promise.allSettled([...this.bootModals.values()].map(modal=>modal.cancel()));
		await Promise.allSettled([...this.cliViews.values()].map(view=>view.shutdown()));
		await Promise.allSettled([...this.queues.values()]);
		const errors: unknown[] = [];
		if (this.xdgPortal) {
			const portal = this.xdgPortal;
			this.xdgPortal = undefined;
			try { await portal.dispose(); } catch (error) { errors.push(error); }
		}
		for (const id of [...this.handles.keys()].reverse()) {
			if (id === 'xfconfd') {
				this.directXfconf?.dispose();
				this.services.xfconf = this.adapter.services.xfconf;
			}
			try { await this.stop(id); } catch (error) { errors.push(error); }
		}
		if (errors.length) throw new AggregateError(errors, 'Native port shutdown failed');
	}
}
