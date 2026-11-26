// xfce4-session f6e8535b, xfsm-inhibitor.c.
// Copyright (C) 2021-2022 Matias De lellis <mati86dl@gmail.com>.
// GPL-2.0-or-later.
import { XfsmInhibition } from './xfsm-inhibition.ts';
import { InhibitionFlag } from './xfsm-inhibition.ts';
import type { SessionAction, SessionActions } from '../../vgtk/platform/types';

export class XfsmInhibitor {
	private readonly inhibitions = new Map<number,XfsmInhibition>();
	add(inhibition: XfsmInhibition): boolean {
		this.inhibitions.set(inhibition.peekCookie(),inhibition);
		return true;
	}
	remove(cookie: number): boolean {
		for (const [key, inhibition] of this.inhibitions)
			if (inhibition.getCookie() === cookie) return this.inhibitions.delete(key);
		return false;
	}
	isEmpty(): boolean { return this.inhibitions.size===0; }
	hasFlags(flags: number): boolean {
		return [...this.inhibitions.values()].some(i=>(i.getFlags() & flags)!==0);
	}
	dispose(): void { this.inhibitions.clear(); }
}
const flagsFor: Record<SessionAction,number> = {
	logout:InhibitionFlag.Logout, restart:InhibitionFlag.Logout, shutdown:InhibitionFlag.Logout,
	suspend:InhibitionFlag.Suspend, hibernate:InhibitionFlag.Suspend,
	'switch-user':InhibitionFlag.Switch, lock:0,
};
// xfsm-shutdown.c's can_* queries combine the configured virtual
// capabilities with the same inhibition store the D-Bus manager owns.
export function inhibitedSessionActions(actions: SessionActions, store: XfsmInhibitor): SessionActions {
	const capabilities = async () => {
		const values = { ...await actions.capabilities() };
		for (const action of Object.keys(flagsFor) as SessionAction[]) {
			if (store.hasFlags(flagsFor[action])) values[action]=false;
		}
		return values;
	};
	return {
		capabilities,
		async invoke(action) {
			if (!(await capabilities())[action]) throw Error('Session action unavailable: '+action);
			await actions.invoke(action);
		},
	};
}
