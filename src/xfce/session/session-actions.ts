// xfce4-session f6e8535b, xfsm-shutdown.c and xfsm-manager.c.
// vibeOS adapter: logind, UPower, ConsoleKit and display manager calls
// are replaced by injected virtual session actions, never host power calls.
import type { SessionAction, SessionActions } from '../../vgtk/platform/types';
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

// Opt in only. The bootstrap owner must select the wasm fallback when false.
export function nativeSessionEnabled(search: string): boolean {
	const params = new URLSearchParams(search);
	const enabled = params.get('native-session');
	return enabled === '1' || (enabled !== '0' && params.get('native-all') === '1');
}
