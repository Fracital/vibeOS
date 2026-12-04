// Native session assembly. The shared shell host supplies the virtual
// process kernel and boot environment. No DOM or host OS power calls.
import type { NativePortContext, NativePortHandle, NativePortHost } from '../../vgtk/platform/nativePorts';
import type { SessionActions } from '../../vgtk/platform/types';
import { IceConnection, iceAuthority, type IceStream } from './ice-layer.ts';
import { createIceAuthGuestServices, type GuestAuthorityFs } from './iceauth-guest.ts';
import { readAuthEntries, writeAuthEntries } from './iceauth-file.ts';
import { SmLayer } from './sm-layer.ts';
import { XfsmManager, ManagerState, ManagerCompat, type ShutdownType } from './xfsm-manager.ts';
import { XfsmSessionStore, sessionFileName } from './xfsm-session-store.ts';
import { XfsmDbus } from './xfsm-dbus.ts';
import { XfsmStartup } from './xfsm-startup.ts';
import { loadManager } from './xfsm-manager-load.ts';
import { chooseSession } from './xfsm-chooser-boot.ts';
import type { SessionHostExtension } from './session-launch-seam.ts';
import { XfsmInhibitor } from './xfsm-inhibitor.ts';
import { XfsmGuestShutdown, loadKioskSettings } from './xfsm-shutdown.ts';
import { launchDesktopFilesOnLogin, launchDesktopFilesOnShutdown } from './xfsm-run-hooks.ts';
import { KdeCompatibility } from './xfsm-compat-kde.ts';
import { askDnsRetry, broadwayResolver, dnsCheck } from './xfsm-dns.ts';
import { startupAgents, startAssistiveTechnologies } from './xfsm-startup-agents.ts';
import { findProgramInPath, prepareManagerMain, managerLogLine, type SessionBootProcess } from './xfsm-main.ts';
import { encode } from './cli.ts';
import { XfsmVerbose } from './xfsm-global.ts';
import type { SaveRequest } from './xfsm-client.ts';
import { createWorker } from './xfsm-logout-dialog.worker.ts';
import { LogoutLifecycle, saveLogoutScreenshot, type LogoutLifecycleHost } from './xfsm-logout-lifecycle.ts';

export function portStream(port: MessagePort): IceStream {
	let closed = false;
	const data = new Set<(bytes: Uint8Array) => void>();
	const close = new Set<() => void>();
	const finish = (notify: boolean) => {
		if (closed) return;
		closed = true;
		if (notify) port.postMessage({ type: 'close' });
		port.close();
		for (const fn of close) fn();
		data.clear();
		close.clear();
	};
	port.onmessage = event => {
		if (event.data?.type === 'data' && event.data.bytes instanceof Uint8Array) {
			for (const fn of data) fn(event.data.bytes);
		} else if (event.data?.type === 'close') finish(false);
	};
	port.onmessageerror = () => finish(true);
	return {
		send(bytes) { if (!closed) port.postMessage({ type: 'data', bytes }); },
		close() { finish(true); },
		onData(fn) { data.add(fn); return () => { data.delete(fn); }; },
		onClose(fn) { close.add(fn); return () => { close.delete(fn); }; },
	};
}

// main.c:init_display and sm_init. The Broadway guest has no X11 flush
// or TCP listener; the transferred virtual ICE streams are its display
// transport. Own the authority file and subscriptions until shutdown.
export interface SessionDisplay { close(): Promise<void> }
export async function initDisplay(
	host: Pick<NativePortHost,'listenNativeIce'|'installSessionEnvironment'>,
	sm: SmLayer, fs: {writeFileAtomic(path:string,bytes:Uint8Array):Promise<void>},
	options: {path:string;authority:string;networkId:string;cookie:Uint8Array;xsmpCookie:Uint8Array;
		removeEntries():Promise<void>;report(message:string):void}
):Promise<SessionDisplay>{
	const connections=new Set<IceConnection>();
	let unlisten:(()=>void)|undefined,unsetEnv:(()=>void)|undefined;
	let written=false,closed=false;
	const close=async()=>{
		if(closed)return;
		closed=true;
		const errors:unknown[]=[];
		const cleanup=async(fn:()=>unknown)=>{try{await fn();}catch(error){errors.push(error);}};
		await cleanup(()=>unsetEnv?.());
		await cleanup(()=>unlisten?.());
		for(const connection of connections)await cleanup(()=>connection.close());
		connections.clear();
		// ice_cleanup: remove this manager's entries, keep the authority file
		if(written)await cleanup(options.removeEntries);
		if(errors.length)throw new AggregateError(errors,'Session display cleanup failed');
	};
	try{
		await fs.writeFileAtomic(options.authority,iceAuthority(options.networkId,options.cookie,options.xsmpCookie));
		written=true;
		unlisten=await host.listenNativeIce(options.path,info=>{
			if(closed){info.port.close();return;}
			const conn=new IceConnection(portStream(info.port),sm,info.hostname,options.cookie,()=>connections.delete(conn),options.report);
			connections.add(conn);
		});
		unsetEnv=await host.installSessionEnvironment({SESSION_MANAGER:options.networkId,ICEAUTHORITY:options.authority});
		return {close};
	}catch(error){
		try{await close();}catch(cleanup){throw new AggregateError([error,cleanup],'Session display initialization failed');}
		throw error;
	}
}

export async function startSession(host: NativePortHost, ctx: NativePortContext): Promise<NativePortHandle> {
	if (!host.listenNativeIce || !host.installSessionEnvironment)
		throw new Error('Native session requires the ICE and virtual session boot adapters');
	const extension = host as NativePortHost & Partial<SessionHostExtension>;
	if (!extension.launchSessionClient) throw Error('Native session requires the shared session client launcher');
	const services = ctx.services;
	const process = (ctx as NativePortContext & {process?:SessionBootProcess}).process;
	const pid=(ctx as NativePortContext & {pid?:number}).pid;
	if(!process||!pid||process.pid!==pid)throw Error('Native session requires its registered boot process');
	// Serialize stdout/stderr against the real boot PID. This includes the
	// final partial line before exit; the kernel owns the line sink.
	let writes=Promise.resolve(),exiting:Promise<void>|undefined;
	const output=(fd:1|2,bytes:Uint8Array)=>{
		const copy=bytes.slice();
		writes=writes.then(()=>fd===1?process.stdout(copy):process.stderr(copy));
		void writes.catch(()=>{});
	};
	const log=(level:'WARNING'|'CRITICAL',message:string,program='process')=>output(2,encode(managerLogLine(pid,level,message,true,new Date(),program)));
	const warn=(message:string)=>log('WARNING',message,'xfce4-session');
	const exit=(code:number)=>exiting??=(async()=>{try{await writes;}finally{await process.exit(code);}})();
	const channel=services.xfconf.channel('xfce4-session');
	const options=await prepareManagerMain({
		argv:ctx.argv??['xfce4-session'],env:services.env,
		stdout:bytes=>output(1,bytes),stderr:bytes=>output(2,bytes),flush:()=>writes,
	},{
		fs:services.fs,log,
		ignoreSigpipe:()=>process.setSignalDisposition(13,'ignore'),
		initialize:async()=>{
			if(services.env.DBUS_SESSION_BUS_ADDRESS==='')throw Error('The given address is empty');
			await channel.getProperty('/compat/LaunchGNOME',false);
			await startupAgents(channel,services,message=>log('WARNING',message));
		},
	});
	if(options.kind==='exit'){
		await exit(options.code);
		return {dispose(){}};
	}
	const guestAuthority = (services as typeof services & {
		guestAuthorityFs?(pid: number): GuestAuthorityFs | Promise<GuestAuthorityFs>;
	}).guestAuthorityFs;
	if (!guestAuthority) throw Error('Native session requires a registered guest PID and private authority filesystem');
	const authorityFs = createIceAuthGuestServices(await guestAuthority(pid), pid).fs;
	const verbose = new XfsmVerbose(services.fs, services.env.HOME, warn, message => output(1,encode(message)));
	// The shared host supplies the low-level guest actions. Keep that
	// reference before publishing the native panel adapter.
	const previousActions = services.session;
	const inhibitors = new XfsmInhibitor();
	const lowLevel = new XfsmGuestShutdown(previousActions,inhibitors,await loadKioskSettings(services.fs),channel);
	let sessionName = 'Default';
	// The boot adapter can inject the upstream display basename. A single
	// virtual display has a stable default rather than a physical host name.
	const store = new XfsmSessionStore(services.fs, sessionFileName(services.env, services.env.VIBEOS_SESSION_DISPLAY_NAME || 'Broadway'));
	const cookie = crypto.getRandomValues(new Uint8Array(16));
	const xsmpCookie = crypto.getRandomValues(new Uint8Array(16));
	const id = crypto.randomUUID();
	const path = '/tmp/.ICE-wasm/' + id;
	const authority = '/tmp/.ICEauthority-' + id;
	const networkId = 'wasm/emscripten:' + path;
	let display: SessionDisplay | undefined;
	const logoutHost=host as NativePortHost & LogoutLifecycleHost;
	const logoutLifecycle=new LogoutLifecycle(logoutHost,warn);
	let disposed = false;
	let released = false;
	let dbus: XfsmDbus | undefined;
	let checkpointName: string | undefined;
	const defaultRequest:SaveRequest = {saveType:2, shutdown:true, interactStyle:2, fast:false};
	let dialogAllowSave = true;
	let dialogRequest = defaultRequest;
	let completingDialog = false;
	let settleShutdown: ((error?: unknown) => void) | undefined;
	const showDialog = async (allowSave=true, request=defaultRequest) => {
		const screenshots=await channel.getProperty('/general/ShowScreenshots',true)??true;
		if (logoutLifecycle.active || completingDialog || disposed) return;
		dialogAllowSave=allowSave;
		dialogRequest=request;
		await logoutLifecycle.open(manager.getStartAt(),screenshots);
	};
	const manager: XfsmManager = new XfsmManager({
		pid,
		warn,
		clientRegistered: client => { if (client.properties) startup.registered(client.properties); dbus?.clientRegistered(client); },
		stateChangedManager: (state, old) => {
			const names = ['STARTUP', 'IDLE', 'CHECKPOINT', 'SHUTDOWN', 'SHUTDOWNPHASE2'];
			verbose.trace('xfsm_manager_set_state', 'xfsm-manager.c', 271,
				'\nstate is now ' + (names[state] ? 'XFSM_MANAGER_' + names[state] : 'unknown') + '\n');
			dbus?.managerStateChanged(state, old);
		},
		stateChanged: (client, old, state) => dbus?.clientStateChanged(client, old, state),
		propertyChanged: (client, name, deleted) => dbus?.propertyChanged(client, name, deleted),
		finalized:client=>dbus?.clientFinalized(client),
		failedProperties: properties => { void startup.failedProperties(properties); },
		freeProperties:properties=>startup.releaseProperties(properties),
		reregistered:properties=>startup.reregistered(properties),
		discardChanged: async (properties, oldCommand) => { await startup.runCommand(properties, oldCommand,true).catch(error => ctx.send('error', String(error))); },
		storeSession: props => {
			const name = (manager.state===ManagerState.Checkpoint && checkpointName) || sessionName;
			checkpointName = undefined;
			return store.storeSession(name, props, [services.windows.getWorkspace()]);
		},
		storeFailed: error => { ctx.send('error', String(error)); },
		shutdownCommand: async (properties,command) => { await startup.runCommand(properties,command,true); },
		shutdownCancelled: () => { dbus?.shutdownCancelled(); settleShutdown?.(new Error('Session shutdown cancelled')); },
		requestShutdown: request => { void requestLogout(!request.fast,true,request).catch(error => ctx.send('error',String(error))); },
		quit: type => {
			void finishManager().then(async () => {
				// The C main loop returns success after name loss, even if
				// the requested power operation fails. Log the failure
				// before the boot process exits.
				try { await (type==='logout' ? previousActions.invoke('logout') : lowLevel.tryType(type)); settleShutdown?.(); }
				catch(error){warn(String(error));settleShutdown?.(error);}
			},error=>{warn(String(error));settleShutdown?.(error);})
				.finally(async()=>{lowLevel.dispose();await exit(0);}).catch(error=>ctx.send('error',String(error)));
		},
	});
	const startup = new XfsmStartup(manager, services, extension.launchSessionClient.bind(extension));
	const sm = new SmLayer(manager);
	const shutdown = async (action: ShutdownType, allowSave: boolean, request=defaultRequest) => {
		if (manager.state !== ManagerState.Idle || settleShutdown) throw Error('Session manager is busy');
		const save = allowSave && lowLevel.canSaveSession() && (await channel.getProperty('/general/SaveOnExit', false) ?? false);
		if (manager.state !== ManagerState.Idle || settleShutdown) throw Error('Session manager is busy');
		await new Promise<void>((resolve, reject) => {
			settleShutdown = error => {
				settleShutdown = undefined;
				if (error) reject(error); else resolve();
			};
			void launchDesktopFilesOnShutdown(services, action).then(() => {
				if (!disposed) manager.saveYourselfGlobal(request, action, save);
			}).catch(error => settleShutdown?.(error));
		});
	};
	const requestLogout = async (prompt:boolean,allowSave:boolean,request=defaultRequest) => {
		if (prompt && await channel.getProperty('/general/PromptOnLogout',true)) await showDialog(allowSave,request);
		else await shutdown(request.fast ? manager.getShutdownType() : 'logout',allowSave,request);
	};
	const transientAction = async (action:'suspend'|'hibernate'|'hybrid-sleep'|'switch-user') => {
		await launchDesktopFilesOnShutdown(services,action);
		await lowLevel.tryType(action);
	};
	const direct: SessionActions = {
		capabilities: () => lowLevel.capabilities(),
		async invoke(action) {
			if (!(await lowLevel.capabilities())[action]) throw Error('Session action unavailable: ' + action);
			if(action==='lock')await lowLevel.invoke(action);
			else if(action==='suspend'||action==='hibernate'||action==='switch-user')await transientAction(action);
			else {
				await shutdown(action,true,defaultRequest);
			}
		},
	};

	const actions: SessionActions = {
		capabilities: direct.capabilities,
		async invoke(action) {
			if (action === 'logout') await requestLogout(true,true);
			else if (action === 'restart' || action === 'shutdown') await shutdown(action, true);
			else await direct.invoke(action);
		},
	};
	const dialog = createWorker({
		...ctx, services: { ...services, session: direct },
		send(type, payload) { ctx.send(type,payload); },
	},{
		async respond(action){
			if(!logoutLifecycle.active||completingDialog)return;
			const request=dialogRequest,allowSave=dialogAllowSave;
			completingDialog=true;
			try{
				const shot=await logoutLifecycle.close(action!==undefined);
				if(action===undefined)return;
				await channel.setProperty('/general/SessionName',sessionName);
				if(shot){
					try{await saveLogoutScreenshot(logoutHost,services.fs,services.env,sessionName,shot);}
					catch(error){warn('Failed to save session screenshot: '+String(error));}
				}
				if(action==='suspend'||action==='hibernate'||action==='switch-user')await transientAction(action);
				else await shutdown(action,allowSave,request);
			}finally{completingDialog=false;}
		},
		accessibility:()=>manager.getStartAt(),
	});
	// manager_quit_cb/name_lost: relinquish the bus name, close the
	// ICE connections and restore the guest environment before logout.
	// Every cleanup is attempted even if the bus or a client failed.
	const finishManager = async () => {
		if (released) return;
		released = true;
		const errors: unknown[] = [];
		const cleanup = async (fn: () => unknown) => {
			try { await fn(); } catch (error) { errors.push(error); }
		};
		startup.dispose();
		manager.dispose();
		await cleanup(() => logoutLifecycle.close(false));
		await cleanup(() => verbose.flush());
		await cleanup(() => startup.stopNativeClients());
		await cleanup(() => dbus?.dispose());
		if (services.session === actions) services.session = previousActions;
		await cleanup(() => display?.close());
		if (errors.length) throw new AggregateError(errors, 'Session manager cleanup failed');
	};
	const dispose = async () => {
		if (disposed) return;
		disposed = true;
		dialog.dispose?.();
		settleShutdown?.(new Error('Session manager stopped'));
		try{await finishManager();}finally{lowLevel.dispose();}
	};
	try {
		dbus = new XfsmDbus(await host.connectDBus(), manager, message => host.readDBusBody(message), {
			busAcquired: async name => {
				verbose.trace('bus_acquired','main.c',155,'bus_acquired '+name+'\n');
				if (services.env.XFSM_VERBOSE !== undefined) verbose.enable();
				display=await initDisplay(host,sm,authorityFs,{
					path,authority,networkId,cookie,xsmpCookie,
					// ice_cleanup runs `iceauth source` with remove commands for the
					// ICE and XSMP entries it added; the file and other entries stay.
					removeEntries:async()=>{
						const remaining=readAuthEntries(await authorityFs.readFile(authority)).filter(entry=>
							entry.networkId!==networkId||entry.authName!=='MIT-MAGIC-COOKIE-1'||(entry.protocolName!=='ICE'&&entry.protocolName!=='XSMP'));
						await authorityFs.writeFileAtomic(authority,writeAuthEntries(remaining));
					},
					report:message=>ctx.send('error',message),
				});
				manager.setEnvVar('SESSION_MANAGER',networkId);
			},
			actions: lowLevel,
			busName: services.env.XFCE4_SESSION_DBUS_BUS_NAME,
			dialogShowing: () => logoutLifecycle.active,
			nameLost: async()=>{
				verbose.trace('name_lost','main.c',212,'name_lost\n');
				verbose.trace('name_lost','main.c',226,'Disconnected from D-Bus');
				try{await dispose();}finally{await exit(0);}
			},
			nameAcquired: () => verbose.trace('name_acquired','main.c',199,'name_acquired\n'),
			callerServices: services,
			// Upstream exports manager-set variables, not the entire process environment.
			env: () => Object.fromEntries(manager.sessionEnvironment),
			logout: requestLogout,
			shutdown,
			transientAction,
			checkpoint: name => {
				checkpointName = name || undefined;
				manager.saveYourselfGlobal({ saveType: 2, shutdown: false, interactStyle: 0, fast: false }, 'logout', true);
			},
			report: error => ctx.send('error', String(error)),
		}, inhibitors);
		await dbus.start();
		if (!options.disableTcp && await channel.getProperty('/security/EnableTcp', false)){
			await dnsCheck(broadwayResolver, message=>{
				if(!extension.openBootModal)throw Error('Native session DNS warning requires the boot modal receiver');
				return askDnsRetry({openBootModal:extension.openBootModal.bind(extension)},ctx,message);
			});
		}
		const loaded = await loadManager(store,channel,services.env.HOSTNAME||'vibeos',manager.hooks.pid,
			async sessions=>{
				if(!extension.openBootModal)throw Error('Native session chooser requires the shared boot modal receiver');
				return chooseSession({openBootModal:extension.openBootModal.bind(extension)},ctx,sessions);
			},message=>ctx.send('error',message));
		if(loaded.kind==='logout'){
			await dispose();
			await previousActions.invoke('logout');
			await exit(0);
			return {dispose(){}};
		}
		sessionName=loaded.settings.name;
		manager.configure(loaded.settings,loaded.failsafe);
		manager.pendingProperties.push(...loaded.properties);
		await manager.restart(async()=>{
			// xfsm_startup_foreign: KDE before GNOME. The frozen guest has no
			// keyring executable; successful startup requires inherited-FD capture.
			if(manager.getCompatStartup(ManagerCompat.Kde)){
				await new KdeCompatibility(services.launcher,message=>ctx.send('error',message)).startup(networkId,1);
			}
			if(manager.getCompatStartup(ManagerCompat.Gnome)){
				if(await findProgramInPath('gnome-keyring-daemon',services.env,services.fs))throw Error('GNOME keyring execution is outside the frozen guest target');
				ctx.send('error','Failed to run gnome-keyring-daemon: Failed to execute child process \u201cgnome-keyring-daemon\u201d (No such file or directory)');
			}
			if(manager.getStartAt())await startAssistiveTechnologies(()=>launchDesktopFilesOnLogin(services,true),message=>ctx.send('error',message));
			await startup.restore(() => launchDesktopFilesOnLogin(services),manager.getUseFailsafeMode(),{deferBackground:true});
			if(!manager.getUseFailsafeMode())await store.restoreActiveWorkspace(sessionName,services.windows);
		});
		services.session = actions;
		return {
			receive: message => dialog.receive(message),
			beforeClose: async () => { dialog.reset(); await logoutLifecycle.close(false,true); },
			async launch(argv) {
				const allowSave = !argv.includes('--fast');
				if (argv.includes('--halt')) await shutdown('shutdown',allowSave);
				else if (argv.includes('--reboot')) await shutdown('restart',allowSave);
				else if (argv.includes('--logout')) await requestLogout(false,allowSave);
				else if (argv.includes('--suspend')) await transientAction('suspend');
				else if (argv.includes('--hibernate')) await transientAction('hibernate');
				else if (argv.includes('--lock')) await lowLevel.invoke('lock');
				else if (argv.includes('--switch-user')) await transientAction('switch-user');
				else if (argv.every((arg,index)=>index===0||arg==='--fast')) await requestLogout(true,allowSave);
				else throw new Error('Unsupported session logout arguments');
			},
			dispose,
		};
	} catch (error) {
		try { await dispose(); } catch (cleanupError) { warn(String(cleanupError)); }
		log('CRITICAL',error instanceof Error?error.message:String(error),'xfce4-session');
		await exit(1);
		return {dispose(){}};
	}
}
