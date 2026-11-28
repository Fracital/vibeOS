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
import { GDBusObjects } from './gdbus-objects.ts';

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
	// the logout dialog is up (xfsm_logout_dialog's nested main loop runs)
	dialogShowing?(): boolean;
}
const variant = (value: PropertyValue): Variant => ({ signature: typeof value === 'string' ? 's' : typeof value === 'number' ? 'y' : 'as', value });
const text = (value: unknown): string => String(value);
// LOCALSTATEDIR of the wasm GLib build: GDBus reads this path first.
const machineIdPaths = ['/home/dev/src/xfce-demo/build/prefix/var/lib/dbus/machine-id', '/etc/machine-id'] as const;
const quote = (text: string) => '\u201c' + text + '\u201d';

export class XfsmDbus {
	private readonly owners = new Map<XfsmClient, string>();
	private readonly exportedClients=new Map<string,XfsmClient>();
	// the GDBusConnection export tables, for introspection order
	private readonly objects=new GDBusObjects();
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
		// xfsm_client_dbus_init exports Client, then Client2
		this.objects.export(client.objectPath,clientInterface);
		if(client.client2)this.objects.export(client.objectPath,client2Interface);
		this.emit(managerPath, managerInterface, 'ClientRegistered', 'o', [client.objectPath]);
	}
	clientFinalized(client:XfsmClient):void{
		if(this.exportedClients.get(client.objectPath)===client){
			this.exportedClients.delete(client.objectPath);
			// xfsm_client_dbus_cleanup unexports Client2, then Client
			if(client.client2)this.objects.unexport(client.objectPath,client2Interface);
			this.objects.unexport(client.objectPath,clientInterface);
		}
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
	// In C the previous request's handler blocks the main loop until its
	// logout dialog runs a nested loop or the manager leaves the idle state;
	// a request that arrives meanwhile waits in the socket and is then checked
	// (xfsm_manager_save_yourself_dbus). The browser preflight is
	// asynchronous, so a request waits here for that same point.
	private async settled(): Promise<void> {
		while (this.dispatchingSave && !this.stopped && this.manager.state === ManagerState.Idle && !this.options.dialogShowing?.())
			await new Promise(resolve => setTimeout(resolve, 20));
	}
	private async schedule(operation: () => void | Promise<void>, request: string): Promise<void> {
		await this.settled();
		if (this.saveIdle !== undefined || this.manager.state !== ManagerState.Idle)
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
		const invoke = (action:'suspend'|'hibernate'|'hybrid-sleep'|'switch-user'): Method => ['', '', async () => {
			await this.schedule(() => {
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
			Checkpoint: ['s', '', async ([name]) => { await this.schedule(() => this.options.checkpoint(text(name)), 'checkpoint'); return []; }],
			Logout: ['bb', '', async ([prompt, save]) => { await this.schedule(() => this.options.logout(Boolean(prompt), Boolean(save)), 'shutdown'); return []; }],
			Shutdown: ['b', '', async ([save]) => { await this.schedule(() => this.options.shutdown('shutdown', Boolean(save)), 'shutdown'); return []; }],
			Restart: ['b', '', async ([save]) => { await this.schedule(() => this.options.shutdown('restart', Boolean(save)), 'restart'); return []; }],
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
	// GDBusConnection distribute_method_call, obj_message_func and
	// handle_generic_unlocked: the same replies and error texts as GDBus.
	private async dispatch(message: DBusMessage): Promise<void> {
		if (message.type !== 1) return;
		const field = (n: number) => message.fields.get(n)?.value;
		const path = String(field(1)), member = String(field(3));
		const iface = field(2) === undefined ? undefined : String(field(2));
		const signature = String(field(8) ?? '');
		const sender = String(field(7) ?? '');
		const respond = (sig: string, values: unknown[], error?: string) => {
			if (!(message.flags & 1)) this.peer.reply(message, sig, values, error);
		};
		const fail = (name: string, text: string) => respond('s', [text], name);
		const methods = (name: string): Methods | undefined => {
			if (name === managerInterface && path === managerPath) return this.managerMethods();
			const client = this.exportedClients.get(path);
			if (!client) return undefined;
			if (name === clientInterface) return this.clientMethods(client);
			if (name === client2Interface && client.client2) return this.client2Methods(client);
			return undefined;
		};
		const exported = this.objects.interfaces(path);
		let objectFound = false;
		try {
			if (exported) {
				if (iface !== undefined) {
					if (exported.includes(iface)) {
						const method = methods(iface)?.[member];
						if (!method || !Object.hasOwn(methods(iface)!, member)) return fail('org.freedesktop.DBus.Error.UnknownMethod', 'No such method ' + quote(member));
						if (signature !== method[0]) return fail('org.freedesktop.DBus.Error.InvalidArgs', 'Type of message, ' + quote('(' + signature + ')') + ', does not match expected type ' + quote('(' + method[0] + ')'));
						const result = await method[2](this.readBody(message), sender);
						if (Array.isArray(result)) respond(method[1], result);
						else {
							respond(method[1], result.values);
							try { result.afterReply(); } catch (error) { this.options.report(error); }
						}
						return;
					}
					objectFound = true;
				}
				if (iface === 'org.freedesktop.DBus.Introspectable' && member === 'Introspect' && signature === '') return respond('s', [this.objects.introspect(path)]);
				if (iface === 'org.freedesktop.DBus.Properties' && ((member === 'Get' && signature === 'ss') || (member === 'Set' && signature === 'ssv') || (member === 'GetAll' && signature === 's'))) {
					const [target, property] = this.readBody(message) as [string, string];
					if (!exported.includes(String(target))) return fail('org.freedesktop.DBus.Error.InvalidArgs', 'No such interface ' + quote(String(target)));
					// none of the session interfaces has properties
					if (member === 'GetAll') return respond('a{sv}', [[]]);
					return fail('org.freedesktop.DBus.Error.InvalidArgs', 'No such property ' + quote(String(property)));
				}
			}
			if (iface === 'org.freedesktop.DBus.Introspectable' && member === 'Introspect' && signature === '') return respond('s', [this.objects.introspect(path)]);
			if (iface === 'org.freedesktop.DBus.Peer' && member === 'Ping' && signature === '') return respond('', []);
			if (iface === 'org.freedesktop.DBus.Peer' && member === 'GetMachineId' && signature === '') {
				const id = await this.machineId();
				return typeof id === 'string' ? respond('s', [id]) : fail('org.freedesktop.DBus.Error.Failed', id.error);
			}
			if (objectFound) return fail('org.freedesktop.DBus.Error.UnknownMethod', 'No such interface ' + quote(String(iface)) + ' on object at path ' + path);
			return fail('org.freedesktop.DBus.Error.UnknownMethod', 'Object does not exist at path ' + quote(path));
		} catch (error) { respond('s', [error instanceof Error ? error.message : String(error)], error instanceof XfsmError ? error.name : xfsmErrorNames[XfsmErrorCode.BadState]); }
	}
	// _g_dbus_get_machine_id with g_file_get_contents error texts
	private async machineId(): Promise<string | {error: string}> {
		const fs = this.options.callerServices?.fs;
		let text: string | undefined, first = 'No such file or directory';
		for (const [i, path] of machineIdPaths.entries()) {
			try {
				if (!fs?.readFile) throw Object.assign(Error('No such file or directory'), { code: 'ENOENT' });
				text = new TextDecoder().decode(await fs.readFile(path));
				break;
			} catch (error) {
				// errors from the worker RPC keep their message, not their code
				const code = (error as { code?: string }).code ?? /\b(ENOENT|EACCES|EISDIR|ENOTDIR)\b/.exec(String(error))?.[1];
				const reason = ({ ENOENT: 'No such file or directory', EACCES: 'Permission denied', EISDIR: 'Is a directory', ENOTDIR: 'Not a directory' } as Record<string, string>)[code ?? '']
					?? (error instanceof Error ? error.message : String(error));
				if (i === 0) first = 'Failed to open file ' + quote(path) + ': ' + reason;
			}
		}
		if (text === undefined) return { error: 'Unable to load ' + machineIdPaths[0] + ' or ' + machineIdPaths[1] + ': ' + first };
		const valid = /^[0-9a-f]{32}\n$/.test(text) && /[1-9a-f]/.test(text);
		return valid ? text.slice(0, 32) : { error: 'Invalid machine ID in ' + machineIdPaths[0] + ' or ' + machineIdPaths[1] };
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
		// xfsm_manager_dbus_init exports the manager skeleton
		this.objects.export(managerPath, managerInterface);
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
