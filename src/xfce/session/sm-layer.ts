// xfce4-session/sm-layer.c f6e8535b, GPL-2.0-or-later.
// The libSM callbacks map directly to the native manager. The ICE listener
// and authentication are supplied by ice-layer.ts and the virtual kernel.
import { XfsmClient, type ClientTransport, type SaveRequest } from './xfsm-client.ts';
import { XfsmManager } from './xfsm-manager.ts';
import type { SmProp } from './xfsm-properties.ts';

export class SmLayer {
	readonly manager: XfsmManager;
	constructor(manager: XfsmManager) { this.manager = manager; }

	newClient(transport: ClientTransport): XfsmClient { return this.manager.newClient(transport); }

	registerClient(client: XfsmClient, hostname: string, previousId?: string): boolean {
		return this.manager.registerClient(client, hostname, previousId);
	}

	interactRequest(client: XfsmClient, dialogType: number): void { this.manager.interact(client, dialogType); }
	interactDone(client: XfsmClient, cancelShutdown: boolean): void { this.manager.interactDone(client, cancelShutdown); }
	saveYourselfRequest(client: XfsmClient, request: SaveRequest, global: boolean): void {
		this.manager.saveYourself(client, request, global);
	}
	saveYourselfPhase2Request(client: XfsmClient): void { this.manager.saveYourselfPhase2(client); }
	saveYourselfDone(client: XfsmClient, success: boolean): void { this.manager.saveYourselfDone(client, success); }
	closeConnection(client: XfsmClient): void { this.manager.closeConnection(client, true); }
	setProperties(client: XfsmClient, props: SmProp[]): Promise<void> { return client.mergeProperties(props); }
	deleteProperties(client: XfsmClient, names: string[]): void { client.deleteProperties(names); }
	getProperties(client: XfsmClient): void {
		client.transport.send({ type: 'properties-reply', props: client.properties?.extract() ?? [] });
	}
}
