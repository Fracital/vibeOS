// xfce4-session f6e8535b, xfsm-shutdown.c and xfsm-manager.c.
// Guest shutdown backend: the wasm guest has no logind, ConsoleKit or
// display manager. Virtual desktop power actions remain separate.
import type { SessionAction, SessionActions } from '../../vgtk/platform/types';
import { nativePortSelected } from '../../vgtk/platform/nativeDefaults.ts';
export type { SessionAction, SessionActions } from '../../vgtk/platform/types';

export type SessionActionHandlers = Partial<Record<SessionAction, () => void | Promise<void>>>;

export function createSessionActions(handlers: SessionActionHandlers): SessionActions {
	const actions = { ...handlers };
	return {
		async capabilities() {
			return {
				lock: typeof actions.lock === 'function',
				logout: typeof actions.logout === 'function',
				shutdown: typeof actions.shutdown === 'function',
				restart: typeof actions.restart === 'function',
				suspend: typeof actions.suspend === 'function',
				hibernate: typeof actions.hibernate === 'function',
				'switch-user': typeof actions['switch-user'] === 'function',
			};
		},
		async invoke(action) {
			const handler = Object.hasOwn(actions, action) ? actions[action] : undefined;
			if (typeof handler !== 'function') throw new Error('Session action unavailable: ' + action);
			await handler();
		},
	};
}

// xfsm-shutdown.c: the guest has no system power backend. In particular,
// the desktop's virtual restart/shutdown buttons do not establish a guest
// logind capability.
export function wasmGuestSessionActions(virtual: SessionActions): SessionActions {
	return {
		async capabilities() {
			const { lock, logout } = await virtual.capabilities();
			return { lock, logout, restart: false, shutdown: false,
				suspend: false, hibernate: false, 'switch-user': false };
		},
		async invoke(action) {
			if (action !== 'logout' && action !== 'lock')
				throw new Error('Session action unavailable: ' + action);
			await virtual.invoke(action);
		},
	};
}

// On by default (nativeDefaults.ts). The bootstrap owner selects the wasm
// fallback for native-session=0 or native-all=0.
export function nativeSessionEnabled(search: string): boolean {
	return nativePortSelected(new URLSearchParams(search), 'session');
}
