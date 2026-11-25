// xfce4-session f6e8535b, xfsm-manager.c:2342-2985,
// xfsm-client.c:306-343, 680-1100; xfsm-{manager,client}-dbus.xml.
// GPL-2.0-or-later. A dedicated peer owns the original well-known name.
import type { DBusPeer, DBusMessage } from '../../vgtk/platform/nativePorts';
import type { SessionActions, SessionAction, Variant } from '../../vgtk/platform/types';
import { XfsmClient, ClientState, generateId } from './xfsm-client.ts';
import { XfsmManager, ManagerState, type ShutdownType } from './xfsm-manager.ts';
import type { PropertyValue } from './xfsm-properties.ts';

export const service = 'org.xfce.SessionManager';
const managerPath = '/org/xfce/SessionManager';
const managerInterface = 'org.xfce.Session.Manager';
const clientInterface = 'org.xfce.Session.Client';
const client2Interface = 'org.xfce.Session.Client2';
type Method = [input: string, output: string, fn: (args: unknown[], sender: string) => unknown[] | Promise<unknown[]>];
type Methods = Record<string, Method>;
export interface SessionBusOptions {
	actions: SessionActions;
	env(): Record<string, string>;
	logout(prompt: boolean, allowSave: boolean): Promise<void>;
	shutdown(type: ShutdownType, allowSave: boolean): Promise<void>;
	checkpoint(name: string): void;
	report(error: unknown): void;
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
	private readonly inhibitors = new Map<number, { sender: string; flags: number }>();
	private cookie = 0;
	private off?: () => void;
	private offSignal?: () => void;
	private owned = false;
	private queued = false;
	private stopped = false;
	readonly peer: DBusPeer;
	readonly manager: XfsmManager;
	readonly readBody: (message: DBusMessage) => unknown[];
	readonly options: SessionBusOptions;
	constructor(peer: DBusPeer, manager: XfsmManager, readBody: (message: DBusMessage) => unknown[], options: SessionBusOptions) {
		this.peer = peer; this.manager = manager; this.readBody = readBody; this.options = options;
	}

	private emit(path: string, iface: string, member: string, signature = '', values: unknown[] = [], destination?: string): void {
		if (!this.stopped) this.peer.signal({ path, interface: iface, member, signature, values, destination });
	}
	managerStateChanged(state: ManagerState, old: ManagerState): void {
		this.emit(managerPath, managerInterface, 'StateChanged', 'uu', [old, state]);
	}
	clientRegistered(client: XfsmClient): void {
		this.emit(managerPath, managerInterface, 'ClientRegistered', 'o', [client.objectPath]);
	}
	shutdownCancelled(): void { this.emit(managerPath, managerInterface, 'ShutdownCancelled'); }
	clientStateChanged(client: XfsmClient, old: ClientState, state: ClientState): void {
		this.emit(client.objectPath, clientInterface, 'StateChanged', 'uu', [old, state]);
		if (state === ClientState.Disconnected) this.owners.delete(client);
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
	private schedule(operation: () => void | Promise<void>): void {
		if (this.queued || this.manager.state !== ManagerState.Idle) throw Error('Session manager is busy');
		this.queued = true;
		setTimeout(() => {
			if (this.stopped) return;
			void Promise.resolve().then(operation).catch(error => this.options.report(error)).finally(() => { this.queued = false; });
		}, 0);
	}
	private async register(sender: string, id: string, second: boolean, appId?: string): Promise<unknown[]> {
		if (!sender.startsWith(':')) throw Error('Missing D-Bus sender');
		if (!id) id = generateId(this.manager.hooks.pid);
		const old = this.manager.runningClients.find(client => client.id === id);
		if (old && !second) id = generateId(this.manager.hooks.pid);
		let resumed = this.manager.pendingProperties.some(p => p.clientId === id) || this.manager.startingProperties.some(p => p.clientId === id);
		let client: XfsmClient;
		client = this.manager.newClient({
			send: message => {
				if (message.type === 'save-state') this.emit(client.objectPath, client2Interface, 'RequestSaveState');
				else if (message.type === 'shutdown-cancelled') this.emit(client.objectPath, clientInterface, 'CancelEndSession');
				else if (message.type === 'die') this.emit(client.objectPath, clientInterface, 'EndSession', 'u', [1]);
			},
			close: () => this.owners.delete(client),
		}, false, second);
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
		if (appId) props.setString('Program', appId);
		try {
			const [pid] = await this.peer.busCall('GetConnectionUnixProcessID', 's', [sender]);
			if (typeof pid === 'number') props.pid = pid;
		} catch { /* the virtual bus may not expose UNIX credentials */ }
		return second ? [id, client.objectPath, resumed] : [client.objectPath];
	}
	private managerMethods(): Methods {
		const actions = this.options.actions;
		const can = (action: SessionAction): Method => ['', 'b', async () => [(await actions.capabilities())[action]]];
		const invoke = (action: SessionAction): Method => ['', '', () => { this.schedule(() => actions.invoke(action)); return []; }];
		return {
			GetInfo: ['', 'sss', () => ['xfce4-session', '4.21', 'Xfce']],
			GetEnvironment: ['', 'a{ss}', () => [Object.entries(this.options.env())]],
			ListClients: ['', 'ao', () => [this.manager.runningClients.filter(c => c.state !== ClientState.Disconnected).map(c => c.objectPath)]],
			GetState: ['', 'u', () => [this.manager.state]],
			Checkpoint: ['s', '', ([name]) => { this.schedule(() => this.options.checkpoint(text(name))); return []; }],
			Logout: ['bb', '', ([prompt, save]) => { this.schedule(() => this.options.logout(Boolean(prompt), Boolean(save))); return []; }],
			Shutdown: ['b', '', ([save]) => { this.schedule(() => this.options.shutdown('shutdown', Boolean(save))); return []; }],
			Restart: ['b', '', ([save]) => { this.schedule(() => this.options.shutdown('restart', Boolean(save))); return []; }],
			CanShutdown: can('shutdown'), CanRestart: can('restart'), CanSuspend: can('suspend'), CanHibernate: can('hibernate'),
			CanHybridSleep: ['', 'b', () => [false]],
			Suspend: invoke('suspend'), Hibernate: invoke('hibernate'), SwitchUser: invoke('switch-user'),
			HybridSleep: ['', '', () => { throw Error('Hybrid sleep is unavailable'); }],
			Lock: ['', 'b', async () => { try { await actions.invoke('lock'); return [true]; } catch { return [false]; } }],
			RegisterClient: ['ss', 'o', ([app, id], sender) => this.register(sender, text(id) || text(app), false, text(app))],
			RegisterClient2: ['s', 'sob', ([id], sender) => this.register(sender, text(id), true)],
			UnregisterClient: ['o', '', ([path], sender) => {
				const client = this.manager.runningClients.find(c => c.objectPath === path);
				if (!client || client.sms || this.owners.get(client) !== sender) throw Error('Not the registered D-Bus client');
				this.manager.closeConnection(client, true);
				return [];
			}],
			Inhibit: ['susu', 'u', ([, , , flags], sender) => {
				do { this.cookie = (this.cookie + 1) >>> 0; } while (!this.cookie || this.inhibitors.has(this.cookie));
				this.inhibitors.set(this.cookie, { sender, flags: Number(flags) });
				return [this.cookie];
			}],
			Uninhibit: ['u', '', ([cookie], sender) => {
				if (this.inhibitors.get(Number(cookie))?.sender === sender) this.inhibitors.delete(Number(cookie));
				return [];
			}],
			IsInhibited: ['u', 'b', ([flags]) => [[...this.inhibitors.values()].some(i => (i.flags & Number(flags)) !== 0)]],
		};
	}
	private clientMethods(client: XfsmClient): Methods {
		const own = (sender: string) => {
			if (this.owners.get(client) !== sender) throw Error('Not the registered D-Bus client');
		};
		const properties = (names: string[]) => [names.flatMap(name => {
			const value = client.properties?.get(name);
			return value === undefined ? [] : [[name, variant(value)]];
		})];
		return {
			GetID: ['', 's', () => [client.id]],
			GetState: ['', 'u', () => [client.state]],
			GetAllSmProperties: ['', 'a{sv}', () => properties(client.properties?.extract().map(p => p.name) ?? [])],
			GetSmProperties: ['as', 'a{sv}', ([names]) => properties(names as string[])],
			SetSmProperties: ['a{sv}', '', ([entries]) => {
				for (const [name, value] of entries as [string, Variant][]) {
					if (!['s', 'as', 'y'].includes(value.signature) || !client.properties?.set(name, value.value as PropertyValue))
						throw Error('Invalid SM property ' + name);
					this.propertyChanged(client, name, false);
				}
				return [];
			}],
			DeleteSmProperties: ['as', '', ([names]) => { client.deleteProperties(names as string[]); return []; }],
			Terminate: ['', '', () => {
				if (client.sms) client.transport.send({ type: 'die' });
				else this.emit(client.objectPath, clientInterface, 'Stop');
				return [];
			}],
			EndSessionResponse: ['bs', '', ([ok], sender) => {
				own(sender);
				if (this.manager.state === ManagerState.Shutdown) this.manager.saveYourselfDone(client, Boolean(ok));
				else if (this.manager.state === ManagerState.ShutdownPhase2) this.manager.closeConnection(client, true);
				else throw Error('Unexpected end session response');
				return [];
			}],
		};
	}
	private client2Methods(client: XfsmClient): Methods {
		return { StateSaved: ['b', '', ([success], sender) => {
			if (this.owners.get(client) !== sender || client.state !== ClientState.Saving) throw Error('Unexpected StateSaved');
			this.manager.saveYourselfDone(client, Boolean(success));
			return [];
		}] };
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
			const client = this.manager.runningClients.find(c => c.objectPath === path && c.state !== ClientState.Disconnected);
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
			respond(method[1], await method[2](this.readBody(message), sender));
		} catch (error) { respond('s', [String(error)], 'org.xfce.Session.Error.Failed'); }
	}
	async start(): Promise<void> {
		this.off = this.peer.onMessage(message => { void this.dispatch(message).catch(this.options.report); });
		this.offSignal = this.peer.onSignal(signal => {
			if (signal.interface !== 'org.freedesktop.DBus' || signal.member !== 'NameOwnerChanged' || signal.sender !== 'org.freedesktop.DBus') return;
			const [name, , owner] = signal.values ?? [];
			if (owner || typeof name !== 'string' || !name.startsWith(':')) return;
			for (const [client, sender] of this.owners) if (sender === name) this.manager.closeConnection(client, true);
			for (const [id, inhibition] of this.inhibitors) if (inhibition.sender === name) this.inhibitors.delete(id);
		});
		try {
			await this.peer.busCall('AddMatch', 's', ["type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged'"]);
			const [result] = await this.peer.busCall('RequestName', 'su', [service, 4]);
			if (result !== 1 && result !== 4) throw Error('Session bus name is already owned');
			this.owned = true;
		} catch (error) { await this.dispose(); throw error; }
	}
	async dispose(): Promise<void> {
		if (this.stopped) return;
		this.stopped = true;
		this.off?.();
		this.offSignal?.();
		try { if (this.owned) await this.peer.busCall('ReleaseName', 's', [service]); }
		finally { this.peer.close(); }
	}
}
