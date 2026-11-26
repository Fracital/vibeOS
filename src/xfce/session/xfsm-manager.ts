// xfce4-session/xfsm-manager.c, f6e8535b, GPL-2.0-or-later.
// Copyright (c) 2003-2004 Benedikt Meurer <benny@xfce.org>.
// First pass: registration, save, interact and shutdown paths.
// Omitted: X11/Wayland legacy session, GDBus skeleton and startup/failsafe
// process orchestration (bootstrap owner). Persistence and restart hooks
// are injected; runtime integration must supply them.
import { ClientState, XfsmClient, generateId, type ClientTransport, type ClientHooks, type SaveRequest } from './xfsm-client.ts';
import { XfsmProperties, type KeyFile } from './xfsm-properties.ts';
import type { ManagerSettings } from './xfsm-manager-load.ts';

export const ManagerState = { Startup: 0, Idle: 1, Checkpoint: 2, Shutdown: 3, ShutdownPhase2: 4 } as const;
export type ManagerState = typeof ManagerState[keyof typeof ManagerState];
export type ShutdownType = 'logout' | 'restart' | 'shutdown';
export const ManagerQueue={Pending:0,Starting:1,Restart:2,Running:3} as const;
export const ManagerCompat={Gnome:0,Kde:1} as const;
const SAVE_TIMEOUT = 60000;
const DIE_TIMEOUT = 7000;

export interface ManagerHooks extends ClientHooks {
	pid: number;
	clientRegistered?(client: XfsmClient): void;
	stateChangedManager?(state: ManagerState, oldState: ManagerState): void;
	shutdownCancelled?(): void;
	storeSession?(properties: XfsmProperties[]): void | Promise<void>;
	requestShutdown?(request: SaveRequest): void;
	shutdownCommand?(properties:XfsmProperties, command:string[]):void | Promise<void>;
	storeFailed?(error: unknown): void;
	quit?(type: ShutdownType): void;
	failedProperties?(properties: XfsmProperties): void;
	freeProperties?(properties:XfsmProperties):void;
	reregistered?(properties:XfsmProperties):void;
	warn?(message:string):void;
}

export class XfsmManager {
	state: ManagerState = ManagerState.Startup;
	readonly pendingProperties: XfsmProperties[] = [];
	readonly startingProperties: XfsmProperties[] = [];
	readonly restartProperties: XfsmProperties[] = [];
	readonly runningClients: XfsmClient[] = [];
	readonly hooks: ManagerHooks;
	private saveSession = true;
	private sessionName?:string;
	private sessionChooser=false;
	private failsafeMode=true;
	private compatGnome=false;
	private compatKde=false;
	private startAt=false;
	private startupIdle?:ReturnType<typeof setTimeout>;
	private cancelStartup?:()=>void;
	private shutdownType: ShutdownType = 'logout';
	private readonly saveTimers = new Map<XfsmClient, ReturnType<typeof setTimeout>>();
	private dieTimer?: ReturnType<typeof setTimeout>;
	private completing = false;
	private sendingDie = false;
	private stopped = false;
	private quitting = false;

	constructor(hooks: ManagerHooks) { this.hooks = hooks; }

	// xfsm_manager_load / init: keep settings on the manager, not a second
	// process-global copy. The environment map exports only values set here.
	readonly sessionEnvironment=new Map<string,string>();
	configure(settings:ManagerSettings,failsafe:boolean):void{
		this.sessionName=settings.name;
		this.sessionChooser=settings.chooser;
		this.failsafeMode=failsafe;
		this.compatGnome=settings.compatGnome;
		this.compatKde=settings.compatKde;
		this.startAt=settings.startAt;
	}
	getSessionName():string|undefined{return this.sessionName;}
	getUseFailsafeMode():boolean{return this.failsafeMode;}
	getShutdownType():ShutdownType{return this.shutdownType;}
	getQueue(type:number):XfsmProperties[]|XfsmClient[]|undefined{
		switch(type){
			case ManagerQueue.Pending:return this.pendingProperties;
			case ManagerQueue.Starting:return this.startingProperties;
			case ManagerQueue.Restart:return this.restartProperties;
			case ManagerQueue.Running:return this.runningClients;
			default:this.hooks.warn?.('Requested invalid queue type '+type);return undefined;
		}
	}
	getCompatStartup(type:number):boolean{
		switch(type){
			case ManagerCompat.Gnome:return this.compatGnome;
			case ManagerCompat.Kde:return this.compatKde;
			default:this.hooks.warn?.('Invalid compat startup type '+type);return false;
		}
	}
	getStartAt():boolean{return this.startAt;}
	setEnvVar(name:string,value:string):void{
		if(!name||!value)return;
		this.sessionEnvironment.set(name,value);
	}
	// xfsm_manager_restart uses g_idle_add_once. Promise completion is for
	// the boot adapter, not a synchronous nested main loop.
	restart(start:()=>Promise<void>):Promise<void>{
		if(this.sessionName===undefined)throw Error('Session name not set');
		if(this.stopped||this.startupIdle!==undefined)throw Error('Session manager cannot restart');
		return new Promise((resolve,reject)=>{
			this.cancelStartup=()=>reject(Error('Session manager startup cancelled'));
			this.startupIdle=setTimeout(()=>{
				this.startupIdle=undefined;
				this.cancelStartup=undefined;
				void start().then(resolve,reject);
			},0);
		});
	}


	setState(state: ManagerState): void {
		if (state === this.state) return;
		const oldState = this.state;
		this.state = state;
		this.hooks.stateChangedManager?.(state, oldState);
	}

	loadSession(file: KeyFile, sessionName: string): boolean {
		const group = 'Session: ' + sessionName;
		let count = file.getInteger(group, 'Count') ?? 0;
		while (count-- > 0) {
			const properties = XfsmProperties.load(file, 'Client' + count + '_', group);
			if (properties) this.pendingProperties.push(properties);
		}
		return this.pendingProperties.length > 0;
	}

	signalStartupDone(): void { this.setState(ManagerState.Idle); }

	newClient(transport: ClientTransport, sms = true, client2 = false): XfsmClient {
		if (this.state !== ManagerState.Idle && this.state !== ManagerState.Startup)
			throw new Error("We don't accept clients while in CheckPoint/Shutdown state!");
		return new XfsmClient(transport, sms, client2, this.hooks);
	}

	getPendingProperties(previousId: string): XfsmProperties | undefined {
		for (const queue of [this.startingProperties, this.pendingProperties]) {
			const index = queue.findIndex(p => p.compareId(previousId) === 0);
			if (index !== -1) return queue.splice(index, 1)[0];
		}
	}

	registerClient(client: XfsmClient, hostname: string, previousId?: string, dbusClientId?: string): boolean {
		if (client.properties || this.stopped || (client.sms && this.state !== ManagerState.Startup && this.state !== ManagerState.Idle)) return false;
		let properties: XfsmProperties | undefined;
		if (previousId != null) {
			properties = this.getPendingProperties(previousId);
			if (!properties) return false;
		} else if (client.sms) {
			properties = new XfsmProperties(generateId(this.hooks.pid), hostname);
		}
		if (dbusClientId != null) {
			const resumed = this.getPendingProperties(dbusClientId);
			if (resumed) previousId = dbusClientId;
			properties = resumed ?? new XfsmProperties(dbusClientId, hostname);
		}
		if (!properties) return false;
		client.setInitialProperties(properties);
		if(previousId!=null)this.hooks.reregistered?.(properties);
		this.runningClients.push(client);
		if (client.sms) client.transport.send({ type: 'register-client-reply', id: client.id });
		this.hooks.clientRegistered?.(client);
		if (previousId == null && client.sms) {
			client.transport.send({ type: 'save-yourself', saveType: 1, shutdown: false, interactStyle: 0, fast: false });
			client.setState(ClientState.SavingLocal);
			this.startClientSaveTimeout(client);
		}
		return true;
	}

	replaceClient(old: XfsmClient, client: XfsmClient): void {
		const index = this.runningClients.indexOf(old);
		if (index < 0 || !old.properties) throw Error('Client not registered');
		this.cancelClientSaveTimeout(old);
		const properties = old.stealProperties()!;
		this.runningClients.splice(index, 1);
		old.setState(ClientState.Disconnected);
		old.transport.close();
		old.finalize();
		client.setInitialProperties(properties);
		this.hooks.reregistered?.(properties);
		this.runningClients.push(client);
		this.hooks.clientRegistered?.(client);
	}

	startInteract(client: XfsmClient): void {
		if (client.sms) client.transport.send({ type: 'interact' });
		client.setState(ClientState.Interacting);
		this.cancelClientSaveTimeout(client);
	}

	interact(client: XfsmClient, _dialogType: number): void {
		if (client.state !== ClientState.Saving ||
			(this.state !== ManagerState.Checkpoint && this.state !== ManagerState.Shutdown)) {
			this.closeConnection(client, true);
			return;
		}
		for (const cl of this.runningClients) {
			if (cl.state === ClientState.Interacting) {
				client.setState(ClientState.WaitForInteract);
				this.cancelClientSaveTimeout(client);
				return;
			}
		}
		this.startInteract(client);
	}

	interactDone(client: XfsmClient, cancelShutdown: boolean): void {
		if (client.state !== ClientState.Interacting ||
			(this.state !== ManagerState.Checkpoint && this.state !== ManagerState.Shutdown)) {
			this.closeConnection(client, true);
			return;
		}
		client.setState(ClientState.Saving);
		if (cancelShutdown && this.state === ManagerState.Shutdown) {
			this.setState(ManagerState.Checkpoint);
			for (const cl of this.runningClients) {
				if (cl.sms && cl.state !== ClientState.WaitForInteract) continue;
				// upstream sets client, not cl; retain that transition.
				client.setState(ClientState.Saving);
				cl.transport.send({ type: 'shutdown-cancelled' });
			}
			this.hooks.shutdownCancelled?.();
		} else {
			const next = this.runningClients.find(cl => cl.state === ClientState.WaitForInteract);
			if (next) this.startInteract(next);
		}
		this.startClientSaveTimeout(client);
	}

	saveYourselfGlobal(request: SaveRequest, shutdownType: ShutdownType, allowShutdownSave: boolean): void {
		if (this.state !== ManagerState.Idle) throw new Error('Session manager is busy');
		const { shutdown, interactStyle, fast } = request;
		let { saveType } = request;
		if (shutdown) this.shutdownType = shutdownType;
		this.saveSession = !shutdown || allowShutdownSave;
		if (saveType === 2 && !this.saveSession) saveType = 0;
		this.setState(shutdown ? ManagerState.Shutdown : ManagerState.Checkpoint);
		for (const client of this.runningClients) {
			if (!client.canSaveState()) continue;
			if (client.properties?.getString('Program')?.toLowerCase() === 'xterm') continue;
			if (client.state !== ClientState.SavingLocal && client.sms)
				client.transport.send({ type: 'save-yourself', saveType, shutdown, interactStyle, fast });
			client.setState(ClientState.Saving);
			this.startClientSaveTimeout(client);
		}
		this.completeSaveYourself();
	}

	saveYourself(client: XfsmClient, request: SaveRequest, global: boolean): void {
		if (client.state !== ClientState.Idle || this.state !== ManagerState.Idle) {
			this.closeConnection(client, true);
			return;
		}
		if (!global) {
			if (client.sms) client.transport.send({ type: 'save-yourself', ...request, shutdown: false });
			client.setState(ClientState.SavingLocal);
			this.startClientSaveTimeout(client);
		} else if (request.shutdown && this.hooks.requestShutdown) {
			this.hooks.requestShutdown(request);
		} else if (request.shutdown && !request.fast) {
			client.cancelShutdown();
		} else {
			this.saveYourselfGlobal(request, this.shutdownType, true);
		}
	}

	saveYourselfPhase2(client: XfsmClient): void {
		if (this.state !== ManagerState.Checkpoint && this.state !== ManagerState.Shutdown) {
			if (client.sms) client.transport.send({ type: 'save-yourself-phase2' });
			client.setState(ClientState.SavingLocal);
			this.startClientSaveTimeout(client);
		} else {
			client.setState(ClientState.WaitForPhase2);
			this.cancelClientSaveTimeout(client);
			if (!this.checkClientsSaving()) this.maybeEnterPhase2();
		}
	}

	saveYourselfDone(client: XfsmClient, _success: boolean): void {
		if (client.state !== ClientState.Saving && client.state !== ClientState.SavingLocal &&
			client.state !== ClientState.WaitForInteract) {
			this.closeConnection(client, true);
			return;
		}
		if (client.state === ClientState.SavingLocal) {
			client.setState(ClientState.Idle);
			this.cancelClientSaveTimeout(client);
			if (client.sms) client.transport.send({ type: 'save-complete' });
		} else if (this.state !== ManagerState.Checkpoint && this.state !== ManagerState.Shutdown) {
			this.closeConnection(client, true);
		} else if (this.state === ManagerState.Shutdown && this.saveSession && client.canSaveState() &&
			!client.sms && !client.dbusSaveRequested) {
			client.dbusSaveRequested = true;
			client.transport.send({ type: 'save-state' });
		} else {
			client.dbusSaveRequested = false;
			client.setState(ClientState.SaveDone);
			this.cancelClientSaveTimeout(client);
			this.completeSaveYourself();
		}
	}

	closeConnection(client: XfsmClient, force = false): void {
		if (client.state === ClientState.Disconnected) return;
		client.setState(ClientState.Disconnected);
		this.cancelClientSaveTimeout(client);
		if (force) {
			if (client.sms) client.transport.close();
			else if (this.state === ManagerState.ShutdownPhase2) client.terminate();
		}
		if (!this.runningClients.includes(client) || this.stopped) { client.finalize(); return; }
		if (this.state === ManagerState.ShutdownPhase2) {
			if (!this.sendingDie && this.runningClients.every(cl => cl.state === ClientState.Disconnected)) this.quit();
		} else {
			const index = this.runningClients.indexOf(client);
			if (index !== -1) this.runningClients.splice(index, 1);
			if (this.state === ManagerState.Shutdown || this.state === ManagerState.Checkpoint) {
				const properties=client.stealProperties();
				if(properties)this.freeProperties(properties);
				client.finalize();
				this.completeSaveYourself();
			} else {
				const properties = client.stealProperties();
				if (properties) {
					if(this.hooks.failedProperties)this.hooks.failedProperties(properties);else this.freeProperties(properties);
				}
				client.finalize();
			}
		}
	}

	terminateClient(client: XfsmClient): boolean {
		if (this.state !== ManagerState.Idle || client.state !== ClientState.Idle) return false;
		client.terminate();
		return true;
	}

	performShutdown(): void {
		this.sendingDie = true;
		this.setState(ManagerState.ShutdownPhase2);
		for (const client of [...this.runningClients]) client.endSession();
		const finish = () => {
			this.sendingDie = false;
			if (this.stopped) return;
			if (this.runningClients.every(c => c.state === ClientState.Disconnected)) this.quit();
			else this.dieTimer = setTimeout(() => this.quit(), DIE_TIMEOUT);
		};
		// The C main loop cannot dispatch disconnects while g_spawn_sync runs.
		// Await the guest child's exit before allowing the asynchronous loop to quit.
		const commands = this.restartProperties.flatMap(properties => {
			const command = properties.getStrv('ShutdownCommand');
			return properties.getUchar('RestartStyleHint', 0) === 1 && command
				? [{properties, command}] : [];
		});
		if (!commands.length || !this.hooks.shutdownCommand) { finish(); return; }
		void (async () => {
			for (const {properties,command} of commands) {
				if (this.stopped) break;
				try { await this.hooks.shutdownCommand!(properties, command); }
				catch (error) { this.hooks.warn?.(String(error)); }
			}
		})().then(finish);
	}

	checkClientsSaving(): boolean {
		return this.runningClients.some(client => client.state === ClientState.Saving ||
			client.state === ClientState.WaitForInteract || client.state === ClientState.Interacting);
	}

	maybeEnterPhase2(): boolean {
		let entered = false;
		for (const client of this.runningClients) {
			if (client.state !== ClientState.WaitForPhase2) continue;
			entered = true;
			if (client.sms) client.transport.send({ type: 'save-yourself-phase2' });
			client.setState(ClientState.Saving);
			this.startClientSaveTimeout(client);
		}
		return entered;
	}

	completeSaveYourself(): void {
		if (this.stopped || this.completing || (this.state !== ManagerState.Checkpoint && this.state !== ManagerState.Shutdown)) return;
		if (this.checkClientsSaving() || this.maybeEnterPhase2()) return;
		this.completing = true;
		const finish = () => {
			this.completing = false;
			if (this.stopped) return;
			if (this.state === ManagerState.Checkpoint) {
				this.setState(ManagerState.Idle);
				for (const client of this.runningClients) {
					client.setState(ClientState.Idle);
					if (client.sms) client.transport.send({ type: 'save-complete' });
				}
			} else this.performShutdown();
		};
		const failed = (error: unknown) => {
			this.hooks.storeFailed?.(error);
			// xfsm_manager_store_session reports the error and returns; the
			// requested shutdown still proceeds.
			finish();
		};
		try {
			const stored = this.saveSession && this.hooks.storeSession?.(this.sessionProperties());
			if (stored && typeof stored.then === 'function') void Promise.resolve(stored).then(finish, failed);
			else finish();
		} catch (error) { failed(error); }
	}

	private startClientSaveTimeout(client: XfsmClient): void {
		this.cancelClientSaveTimeout(client);
		this.saveTimers.set(client, setTimeout(() => this.saveTimeout(client), SAVE_TIMEOUT));
	}

	private saveTimeout(client:XfsmClient):void {
		this.saveTimers.delete(client);
		this.closeConnection(client, true);
	}

	private cancelClientSaveTimeout(client: XfsmClient): void {
		clearTimeout(this.saveTimers.get(client));
		this.saveTimers.delete(client);
	}

	sessionProperties(): XfsmProperties[] {
		return [...this.restartProperties, ...this.runningClients.flatMap(client => {
			const properties = client.properties;
			return properties?.areUseful() && properties.getUchar('RestartStyleHint', 0) !== 3 ? [properties] : [];
		})];
	}

	private quit(): void {
		if (this.quitting || this.stopped) return;
		this.quitting = true;
		clearTimeout(this.dieTimer);
		this.dieTimer = undefined;
		this.hooks.quit?.(this.shutdownType);
	}

	private freeProperties(properties:XfsmProperties):void{
		if(this.hooks.freeProperties)this.hooks.freeProperties(properties);else properties.free();
	}

	dispose(): void {
		if(this.stopped)return;
		this.stopped = true;
		clearTimeout(this.startupIdle);
		this.startupIdle=undefined;
		this.cancelStartup?.();
		this.cancelStartup=undefined;
		clearTimeout(this.dieTimer);
		for (const timer of this.saveTimers.values()) clearTimeout(timer);
		this.saveTimers.clear();
		for(const client of this.runningClients.splice(0)){
			const properties=client.stealProperties();
			if(client.sms)client.transport.close();
			if(properties)this.freeProperties(properties);
			client.finalize();
		}
		for(const properties of new Set([this.pendingProperties,this.startingProperties,this.restartProperties].flatMap(q=>q.splice(0))))this.freeProperties(properties);
		this.sessionEnvironment.clear();
		this.sessionName=undefined;
	}
}
