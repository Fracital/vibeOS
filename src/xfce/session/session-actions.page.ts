// The shared page host uses these functions to connect the real desktop
// controller with the single shell Worker's session port.
import { getVirtualSessionActions, installNativeSessionDispatch } from '../../dom/sessionActions';
import type { SessionAction } from '../../vgtk/platform/types';

export const virtualSessionActions = getVirtualSessionActions;

export function attachSessionActions(invokeNative: (argv: readonly string[]) => Promise<void>) {
	const argumentsFor: Record<SessionAction, string> = {
		logout: '--logout', lock: '--lock', restart: '--reboot', shutdown: '--halt',
		suspend: '--suspend', hibernate: '--hibernate', 'switch-user': '--switch-user',
	};
	const lowLevel = getVirtualSessionActions();
	return installNativeSessionDispatch({
		actions: {
			capabilities: () => lowLevel.capabilities(),
			async invoke(action) {
				if (!(await lowLevel.capabilities())[action]) throw Error('Session action unavailable: ' + action);
				// Lock is a Session.Manager method, not an option understood
				// by the real xfce4-session-logout command.
				if (action === 'lock') await lowLevel.invoke('lock');
				else await invokeNative(['xfce4-session-logout', argumentsFor[action]]);
			},
		},
		showLogoutDialog: () => invokeNative(['xfce4-session-logout']),
	});
}
