// xfce4-session f6e8535b, xfsm-manager.c:2342-2985,
// xfsm-client.c:306-343, 680-1100; xfsm-{manager,client}-dbus.xml.
// GPL-2.0-or-later. A dedicated peer owns the original well-known name.
import type { DBusPeer, DBusMessage } from '../../vgtk/platform/nativePorts';
import type { SessionActions, SessionAction, Variant } from '../../vgtk/platform/types';
import { XfsmClient, ClientState, generateId } from './xfsm-client.ts';
import { XfsmManager, ManagerState, type ShutdownType } from './xfsm-manager.ts';
import type { PropertyValue } from './xfsm-properties.ts';
import { XfsmInhibition } from './xfsm-inhibition.ts';
import { XfsmInhibitor } from './xfsm-inhibitor.ts';
import { dbusGetCallerInfo, saveCallerProgram, saveCallerDesktop, type CallerServices } from './xfsm-caller.ts';
import { XfsmError, XfsmErrorCode, throwError, xfsmErrorNames } from './xfsm-error.ts';

export const service = 'org.xfce.SessionManager';
const managerPath = '/org/xfce/SessionManager';
const managerInterface = 'org.xfce.Session.Manager';
const clientInterface = 'org.xfce.Session.Client';
const client2Interface = 'org.xfce.Session.Client2';
type AfterReply = {values:unknown[];afterReply():void};
type MethodResult = unknown[] | AfterReply;
type Method = [input: string, output: string, fn: (args: unknown[], sender: string) => MethodResult | Promise<MethodResult>];
type Methods = Record<string, Method>;
export interface SessionBusOptions {
	actions: SessionActions;
	callerServices?: CallerServices;
	env(): Record<string, string>;
	logout(prompt: boolean, allowSave: boolean): Promise<void>;
	shutdown(type: ShutdownType, allowSave: boolean): Promise<void>;
	checkpoint(name: string): void;
	transientAction?(action:'suspend'|'hibernate'|'hybrid-sleep'|'switch-user'):Promise<void>;
	report(error: unknown): void;
	nameLost?(): void | Promise<void>;
	nameAcquired?(): void;
	busAcquired?(name:string):void | Promise<void>;
	busName?: string;
}
const variant = (value: PropertyValue): Variant => ({ signature: typeof value === 'string' ? 's' : typeof value === 'number' ? 'y' : 'as', value });
const text = (value: unknown): string => String(value);
function introspect(interfaces: [string, Methods, Record<string, string>?][]): string {
	// These are the signatures used by the upstream XML (no custom methods).
	const args = (signature: string, direction?: string) => (signature.match(/a\{[^}]+\}|a[os]|[a-z]/g) ?? []).map(t =>
		'<arg type="' + t + '"' + (direction ? ' direction="' + direction + '"' : '') + '/>').join('');
	return '<node>' + interfaces.map(([name, methods, signals]) =>
		'<interface name="' + name + '">' + Object.entries(methods).map(([member, [i, o]]) =>
			'<method name="' + member + '">' + args(i, 'in') + args(o, 'out') + '</method>').join('') +
			Object.entries(signals ?? {}).map(([member, sig]) => '<signal name="' + member + '">' + args(sig) + '</signal>').join('') + '</interface>').join('') +
		'<interface name="org.freedesktop.DBus.Introspectable"><method name="Introspect"><arg type="s" direction="out"/></method></interface></node>';
}

export class XfsmDbus {
	private readonly owners = new Map<XfsmClient, string>();
	private readonly exportedClients=new Map<string,XfsmClient>();
	readonly inhibitors: XfsmInhibitor;
	private off?: () => void;
	private offSignal?: () => void;
	private owned = false;
	private saveIdle?: ReturnType<typeof setTimeout>;
	private dispatchingSave = false;
	private stopped = false;
	private get busName(): string { return this.options.busName || service; }
	readonly peer: DBusPeer;
	readonly manager: XfsmManager;
	readonly readBody: (message: DBusMessage) => unknown[];
	readonly options: SessionBusOptions;
	constructor(peer: DBusPeer, manager: XfsmManager, readBody: (message: DBusMessage) => unknown[], options: SessionBusOptions, inhibitors = new XfsmInhibitor()) {
		this.inhibitors = inhibitors;
		this.peer = peer; this.manager = manager; this.readBody = readBody; this.options = options;
	}

	private emit(path: string, iface: string, member: string, signature = '', values: unknown[] = [], destination?: string): void {
		if (!this.stopped) this.peer.signal({ path, interface: iface, member, signature, values, destination });
	}
	managerStateChanged(state: ManagerState, old: ManagerState): void {
		this.emit(managerPath, managerInterface, 'StateChanged', 'uu', [old, state]);
	}
	clientRegistered(client: XfsmClient): void {
		if(this.exportedClients.has(client.objectPath))throw Error('Client object path already exported');
		this.exportedClients.set(client.objectPath,client);
		this.emit(managerPath, managerInterface, 'ClientRegistered', 'o', [client.objectPath]);
	}
	clientFinalized(client:XfsmClient):void{
		if(this.exportedClients.get(client.objectPath)===client)this.exportedClients.delete(client.objectPath);
		this.owners.delete(client);
	}
	shutdownCancelled(): void { this.emit(managerPath, managerInterface, 'ShutdownCancelled'); }
	clientStateChanged(client: XfsmClient, old: ClientState, state: ClientState): void {
		this.emit(client.objectPath, clientInterface, 'StateChanged', 'uu', [old, state]);
		if (client.sms || state !== ClientState.Saving) return;
		if (this.manager.state === ManagerState.Checkpoint && client.client2)
			this.emit(client.objectPath, client2Interface, 'RequestSaveState');
		else if (this.manager.state === ManagerState.Shutdown)
			this.emit(client.objectPath, clientInterface, 'QueryEndSession', 'u', [1]);
	}
	propertyChanged(client: XfsmClient, name: string, deleted: boolean): void {
		if (deleted) this.emit(client.objectPath, clientInterface, 'SmPropertyDeleted', 's', [name]);
		else {
			const value = client.properties?.get(name);
			if (value !== undefined) this.emit(client.objectPath, clientInterface, 'SmPropertyChanged', 'sv', [name, variant(value)]);
		}
	}
	private schedule(operation: () => void | Promise<void>, request: string): void {
		if (this.saveIdle !== undefined || this.dispatchingSave || this.manager.state !== ManagerState.Idle)
			throwError(XfsmErrorCode.BadState, 'Session manager must be in idle state when requesting a ' + request);
		this.saveIdle = setTimeout(() => {
			this.saveIdle = undefined;
			if (this.stopped) return;
			// Keep the asynchronous browser preflight serialized, as the C
			// main loop is blocked during its synchronous preflight.
			this.dispatchingSave = true;
			void Promise.resolve().then(operation).catch(error => this.options.report(error)).finally(() => { this.dispatchingSave = false; });
		}, 0);
	}
	private async register(sender: string, id: string, second: boolean, appId?: string): Promise<unknown[]> {
		if (!sender.startsWith(':')) throw Error('Missing D-Bus sender');
		if (second && !id) id = generateId(this.manager.hooks.pid);
		const old = this.manager.runningClients.find(client => client.id === id);
		if (old && !second) id = generateId(this.manager.hooks.pid);
		let resumed = this.manager.pendingProperties.some(p => p.clientId === id) || this.manager.startingProperties.some(p => p.clientId === id);
		let client: XfsmClient;
		// Unlike the XSMP admission callback, the C D-Bus handlers
		// construct the client directly, including during a checkpoint.
		client = new XfsmClient({
			send: message => {
				if (message.type === 'save-state') this.emit(client.objectPath, client2Interface, 'RequestSaveState');
				else if (message.type === 'shutdown-cancelled') this.emit(client.objectPath, clientInterface, 'CancelEndSession');
				else if (message.type === 'stop') this.emit(client.objectPath, clientInterface, 'Stop');
				else if (message.type === 'die') this.emit(client.objectPath, clientInterface, 'EndSession', 'u', [1]);
			},
			close: () => this.owners.delete(client),
		}, false, second, this.manager.hooks);
		this.owners.set(client, sender);
		if (old && second) {
			if (old.client2) this.emit(old.objectPath, client2Interface, 'Replaced');
			this.manager.replaceClient(old, client);
			resumed = true;
		} else if (!this.manager.registerClient(client, 'vibeos', undefined, id)) {
			this.owners.delete(client);
			throw Error('Client registration refused');
		}
		const props = client.properties!;
		props.serviceName = sender;
		if (appId) await saveCallerDesktop(client, appId, this.options.callerServices);
		await saveCallerProgram(client, await dbusGetCallerInfo(this.peer, sender), this.options.callerServices);
		return second ? [id, client.objectPath, resumed] : [client.objectPath];
	}
	private managerMethods(): Methods {
		const actions = this.options.actions;
		const can = (action: SessionAction): Method => ['', 'b', async () => [(await actions.capabilities())[action]]];
		const invoke = (action:'suspend'|'hibernate'|'hybrid-sleep'|'switch-user'): Method => ['', '', () => {
			this.schedule(() => {
				if(this.options.transientAction)return this.options.transientAction(action);
				if(action==='hybrid-sleep')throw Error('Hybrid sleep is unavailable');
				return actions.invoke(action);
			}, action === 'switch-user' ? 'user switch' : 'sleep');
			return [];
		}];
		return {
			GetInfo: ['', 'sss', () => ['xfce4-session', '4.21.2-dev-0a38247', 'Xfce']],
			GetEnvironment: ['', 'a{ss}', () => [Object.entries(this.options.env())]],
			ListClients: ['', 'ao', () => [this.manager.runningClients.map(c => c.objectPath)]],
			GetState: ['', 'u', () => [this.manager.state]],
			Checkpoint: ['s', '', ([name]) => { this.schedule(() => this.options.checkpoint(text(name)), 'checkpoint'); return []; }],
			Logout: ['bb', '', ([prompt, save]) => { this.schedule(() => this.options.logout(Boolean(prompt), Boolean(save)), 'shutdown'); return []; }],
			Shutdown: ['b', '', ([save]) => { this.schedule(() => this.options.shutdown('shutdown', Boolean(save)), 'shutdown'); return []; }],
			Restart: ['b', '', ([save]) => { this.schedule(() => this.options.shutdown('restart', Boolean(save)), 'restart'); return []; }],
			CanShutdown: can('shutdown'), CanRestart: can('restart'), CanSuspend: can('suspend'), CanHibernate: can('hibernate'),
			CanHybridSleep: ['', 'b', () => [false]],
			Suspend: invoke('suspend'), Hibernate: invoke('hibernate'), SwitchUser: invoke('switch-user'),
			HybridSleep: invoke('hybrid-sleep'),
			Lock: ['', 'b', async () => { try { await actions.invoke('lock'); return [true]; } catch { return [false]; } }],
			RegisterClient: ['ss', 'o', ([app, id], sender) => this.register(sender, text(id) || text(app), false, text(app))],
			RegisterClient2: ['s', 'sob', ([id], sender) => this.register(sender, text(id), true)],
			UnregisterClient: ['o', '', ([path]) => {
				const client = this.manager.runningClients.find(c => c.objectPath === path);
				if (!client) throwError(XfsmErrorCode.BadValue, "Client with id of '" + path + "' was not found");
				if (client.sms) throwError(XfsmErrorCode.BadValue, "Client with id of '" + path + "' is an XSMP client");
				this.manager.closeConnection(client);
				return [];
			}],
			Inhibit: ['susu', 'u', ([appId, xid, reason, flags]) => {
				const inhibition = new XfsmInhibition(text(appId),Number(xid),Number(flags),text(reason));
				this.inhibitors.add(inhibition);
				return [inhibition.getCookie()];
			}],
			Uninhibit: ['u', '', ([cookie]) => { this.inhibitors.remove(Number(cookie)); return []; }],
			IsInhibited: ['u', 'b', ([flags]) => [this.inhibitors.hasFlags(Number(flags))]],
		};
	}
	private clientMethods(client: XfsmClient): Methods {
		const requireProperties = () => client.properties ?? throwError(XfsmErrorCode.BadValue, "The client doesn't have any properties set yet");
		const properties = (names: string[]) => {
			const props = requireProperties();
			return [names.flatMap(name => {
			const value = props.get(name);
			return value === undefined ? [] : [[name, variant(value)]];
			})];
		};
		return {
			GetID: ['', 's', () => [client.id]],
			GetState: ['', 'u', () => [client.state]],
			GetAllSmProperties: ['', 'a{sv}', () => properties(client.properties?.extract().map(p => p.name) ?? [])],
			GetSmProperties: ['as', 'a{sv}', ([names]) => properties(names as string[])],
			SetSmProperties: ['a{sv}', '', ([entries]) => {
				const props = requireProperties();
				for (const [name, value] of entries as [string, Variant][]) {
					// xfsm_properties_set rejects unsupported GValue types;
					// the D-Bus setter continues to the next property.
					// The D-Bus setter calls xfsm_properties_set directly, unlike XSMP merge.
					if (['s', 'as', 'y'].includes(value.signature)) props.set(name, value.value as PropertyValue);
				}
				return [];
			}],
			DeleteSmProperties: ['as', '', ([names]) => { requireProperties(); client.deleteProperties(names as string[]); return []; }],
			Terminate: ['', '', () => {
				if (!this.manager.terminateClient(client))
					throwError(XfsmErrorCode.BadState, 'Unable to terminate client, error was: Can only terminate clients when in the idle state');
				return [];
			}],
			EndSessionResponse: ['bs', '', ([ok]) => {
				// Complete the D-Bus call before the manager advances or releases
				// its name. The upstream interface does not check sender identity.
				if (this.manager.state === ManagerState.Shutdown)
					return {values:[],afterReply:()=>this.manager.saveYourselfDone(client,Boolean(ok))};
				if (this.manager.state === ManagerState.ShutdownPhase2)
					return {values:[],afterReply:()=>this.manager.closeConnection(client,true)};
				throwError(XfsmErrorCode.BadState, 'This method should be sent in response to a QueryEndSession or EndSession signal only');
			}],
		};
	}
	private client2Methods(client: XfsmClient): Methods {
		return { StateSaved: ['b', '', ([success]) => ({
			values:[],afterReply:()=>this.manager.saveYourselfDone(client,Boolean(success)),
		})] };
	}
	private async dispatch(message: DBusMessage): Promise<void> {
		if (message.type !== 1) return;
		const field = (n: number) => message.fields.get(n)?.value;
		const path = field(1), iface = field(2), member = String(field(3));
		const sender = String(field(7) ?? '');
		const respond = (signature: string, values: unknown[], error?: string) => {
			if (!(message.flags & 1)) this.peer.reply(message, signature, values, error);
		};
		const interfaces: [string, Methods, Record<string, string>?][] = [];
		if (path === managerPath) interfaces.push([managerInterface, this.managerMethods(), { StateChanged: 'uu', ClientRegistered: 'o', ShutdownCancelled: '' }]);
		else {
			const client = this.exportedClients.get(String(path));
			if (client) {
				interfaces.push([clientInterface, this.clientMethods(client), { StateChanged: 'uu', SmPropertyChanged: 'sv', SmPropertyDeleted: 's', QueryEndSession: 'u', EndSession: 'u', CancelEndSession: '', Stop: '' }]);
				if (client.client2) interfaces.push([client2Interface, this.client2Methods(client), { RequestSaveState: '', Replaced: '' }]);
			}
		}
		try {
			if (!interfaces.length) return respond('s', ['Unknown object'], 'org.freedesktop.DBus.Error.UnknownObject');
			if (iface === 'org.freedesktop.DBus.Introspectable' && member === 'Introspect') return respond('s', [introspect(interfaces)]);
			if (iface === 'org.freedesktop.DBus.Peer' && member === 'Ping') return respond('', []);
			const method = interfaces.find(([name, methods]) => (!iface || iface === name) && Object.hasOwn(methods, member))?.[1][member];
			if (!method) return respond('s', ['Unknown method'], 'org.freedesktop.DBus.Error.UnknownMethod');
			if ((field(8) ?? '') !== method[0]) return respond('s', ['Invalid signature'], 'org.freedesktop.DBus.Error.InvalidArgs');
			const result=await method[2](this.readBody(message),sender);
			if(Array.isArray(result))respond(method[1],result);
			else{
				respond(method[1],result.values);
				try{result.afterReply();}catch(error){this.options.report(error);}
			}
		} catch (error) { respond('s', [error instanceof Error ? error.message : String(error)], error instanceof XfsmError ? error.name : xfsmErrorNames[XfsmErrorCode.BadState]); }
	}
	async start(): Promise<void> {
		this.off = this.peer.onMessage(message => { void this.dispatch(message).catch(this.options.report); });
		this.offSignal = this.peer.onSignal(signal => {
			if (signal.interface !== 'org.freedesktop.DBus' || signal.sender !== 'org.freedesktop.DBus') return;
			if (signal.member === 'NameLost' && signal.values?.[0] === this.busName && this.owned && !this.stopped) {
				this.owned = false;
				void Promise.resolve().then(() => this.options.nameLost?.()).catch(this.options.report);
				return;
			}
			if (signal.member !== 'NameOwnerChanged') return;
			const [, oldOwner, newOwner] = signal.values ?? [];
			if (newOwner !== '' || typeof oldOwner !== 'string' || !oldOwner) return;
			for (const client of [...this.manager.runningClients]) {
				if (client.properties?.serviceName === oldOwner) this.manager.closeConnection(client);
			}
		});
		try {
			await this.peer.busCall('AddMatch', 's', ["type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged'"]);
			await this.options.busAcquired?.(this.busName);
			const [result] = await this.peer.busCall('RequestName', 'su', [this.busName, 4]);
			if (result !== 1 && result !== 4) throw Error('Session bus name is already owned');
			this.owned = true;
			this.options.nameAcquired?.();
		} catch (error) { await this.dispose(); throw error; }
	}
	async dispose(): Promise<void> {
		if (this.stopped) return;
		this.stopped = true;
		clearTimeout(this.saveIdle);
		this.saveIdle = undefined;
		this.off?.();
		this.offSignal?.();
		this.inhibitors.dispose();
		this.exportedClients.clear();
		this.owners.clear();
		try { if (this.owned) await this.peer.busCall('ReleaseName', 's', [this.busName]); }
		finally { this.peer.close(); }
	}
}
