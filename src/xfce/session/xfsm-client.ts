// xfce4-session/xfsm-client.c, f6e8535b, GPL-2.0-or-later.
// Copyright (c) 2003-2004 Benedikt Meurer <benny@xfce.org>.
// Omitted: GDBus skeleton allocation, GObject lifetime and libSM calls
// (transport callbacks); discard execution and property signals are injected.
import { XfsmProperties, type SmProp } from './xfsm-properties.ts';

export const ClientState = {
	Idle: 0, Interacting: 1, SaveDone: 2, Saving: 3, SavingLocal: 4,
	WaitForInteract: 5, WaitForPhase2: 6, Disconnected: 7,
} as const;
export type ClientState = typeof ClientState[keyof typeof ClientState];
export interface SaveRequest { saveType: number; shutdown: boolean; interactStyle: number; fast: boolean }
export type ClientMessage =
	| { type: 'register-client-reply'; id: string }
	| ({ type: 'save-yourself' } & SaveRequest)
	| { type: 'interact' | 'save-yourself-phase2' | 'save-complete' | 'shutdown-cancelled' | 'die' | 'stop' | 'save-state' }
	| { type: 'properties-reply'; props: SmProp[] };

export interface ClientTransport {
	send(message: ClientMessage): void;
	close(): void;
}
export interface ClientHooks {
	stateChanged?(client: XfsmClient, oldState: ClientState, state: ClientState): void;
	propertyChanged?(client: XfsmClient, name: string, deleted: boolean): void;
	discardChanged?(properties: XfsmProperties, oldCommand: string[]): void | Promise<void>;
	finalized?(client:XfsmClient):void;
}

let addr: string | undefined;
let sequence = 0;
let objectPathNextSerial = 0;

export function generateId(pid: number, now = Date.now()): string {
	addr ??= '0' + crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, '0');
	const id = '1' + addr + Math.floor(now / 1000).toString().padStart(13, '0') +
		pid.toString().padStart(10, '0') + sequence.toString().padStart(4, '0');
	sequence = (sequence + 1) % 10000;
	return id;
}

export class XfsmClient {
	state: ClientState = ClientState.Idle;
	id = '';
	private appId?: string;
	private finalized=false;
	objectPath = '';
	properties?: XfsmProperties;
	dbusSaveRequested = false;
	readonly transport: ClientTransport;
	readonly sms: boolean;
	readonly client2: boolean;
	readonly hooks: ClientHooks;

	constructor(transport: ClientTransport, sms = true, client2 = false, hooks: ClientHooks = {}) {
		this.transport = transport;
		this.sms = sms;
		this.client2 = client2;
		this.hooks = hooks;
	}

	setInitialProperties(properties: XfsmProperties): void {
		this.properties = properties;
		this.id = properties.clientId;
		this.objectPath = '/org/xfce/SessionClients/' +
			(this.id + '_' + objectPathNextSerial++).replace(/[^A-Za-z0-9_]/g, '_');
	}

	setState(state: ClientState): void {
		if (this.state === state) return;
		const oldState = this.state;
		this.state = state;
		this.hooks.stateChanged?.(this, oldState, state);
	}

	getAppId(): string | undefined { return this.appId; }
	// The first nonempty app id is immutable for the client lifetime.
	setAppId(appId: string): boolean {
		if (this.appId !== undefined || !appId) return false;
		this.appId = appId;
		return true;
	}

	// XSMP termination uses SmsDie; D-Bus termination uses Stop.
	terminate(): void { this.transport.send({type: this.sms ? 'die' : 'stop'}); }
	endSession(): void { this.transport.send({type:'die'}); }
	cancelShutdown(): void { this.transport.send({type:'shutdown-cancelled'}); }

	canSaveState(): boolean { return this.sms || this.client2; }

	stealProperties(): XfsmProperties | undefined {
		const properties = this.properties;
		this.properties = undefined;
		return properties;
	}

	// xfsm_client_finalize: unexport the interfaces before releasing values.
	finalize(): void {
		if(this.finalized)return;
		this.finalized=true;
		this.hooks.finalized?.(this);
		this.properties=undefined;
		this.appId=undefined;
		this.id='';
		this.objectPath='';
	}

	async mergeProperties(props: SmProp[]): Promise<void> {
		const properties = this.properties;
		if (!properties) return;
		for (const prop of props) {
			const oldDiscard = prop.name === 'DiscardCommand' ? properties.getStrv(prop.name) : undefined;
			if (properties.setFromSmprop(prop)) {
				if (oldDiscard) {
					const next = properties.getStrv(prop.name);
					if (!next || next.length !== oldDiscard.length || next.some((v, i) => v !== oldDiscard[i]))
						await this.hooks.discardChanged?.(properties, oldDiscard);
				}
				// Upstream xfsm_client_signal_prop_change builds and unrefs a
				// GVariant but does not emit SmPropertyChanged in f6e8535b.
				// The JS property value is already represented by its variant
				// type; no observable signal is sent here.
				if(this.finalized)return;
			}
		}
	}

	deleteProperties(names: string[]): void {
		for (const name of names)
			if (this.properties?.remove(name)) this.hooks.propertyChanged?.(this, name, true);
	}
}
