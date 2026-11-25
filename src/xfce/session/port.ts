import type { NativePortDescriptor } from '../../vgtk/platform/nativePorts';
import { createView } from './xfsm-logout-dialog.view';
import { startSession } from './session-runtime';

export const port: NativePortDescriptor & { bootArgv: readonly string[] } = {
	id: 'session',
	replaces: ['xfce4-session-logout'],
	busNames: ['org.xfce.SessionManager'],
	closePolicy: 'keep-running',
	startup: 'boot',
	bootArgv: ['xfce4-session'],
	view: createView,
	start: startSession,
};
export default port;
