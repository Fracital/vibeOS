// xfce4-session f6e8535b, xfsm-shutdown.c and xfsm-manager.c.
// vibeOS adapter: logind, UPower, ConsoleKit and display manager calls
// are replaced by injected virtual session actions, never host power calls.
export type SessionAction = 'lock' | 'logout' | 'shutdown' | 'restart' | 'suspend' | 'hibernate' | 'switch-user';

export interface SessionActions {
	capabilities(): Promise<Record<SessionAction, boolean>>;
	invoke(action: SessionAction): Promise<void>;
}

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
	return new URLSearchParams(search).get('native-session-port') === '1';
}
