// The shared page host uses these functions to connect the real desktop
// controller with the single shell Worker's session port.
import { getVirtualSessionActions, installNativeSessionDispatch } from '../../dom/sessionActions';

export const virtualSessionActions = getVirtualSessionActions;

export function attachSessionActions(invokeNative: (argv: readonly string[]) => Promise<void>) {
	const lowLevel = getVirtualSessionActions();
	return installNativeSessionDispatch({
		actions: {
			capabilities: () => lowLevel.capabilities(),
			async invoke(action) {
				if (!(await lowLevel.capabilities())[action]) throw Error('Session action unavailable: ' + action);
				// Only logout is routed through the guest session manager.
				// Virtual desktop power operations are not guest logind calls.
				if (action === 'logout') await invokeNative(['xfce4-session-logout', '--logout']);
				else await lowLevel.invoke(action);
			},
		},
		showLogoutDialog: () => invokeNative(['xfce4-session-logout']),
	});
}
