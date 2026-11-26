import type { NativePortDescriptor } from '../../vgtk/platform/nativePorts';
import { createView } from './xfsm-logout-dialog.view';
import { sessionCli } from './session-cli-adapter';
import { startSession } from './session-runtime';

export const port: NativePortDescriptor & { bootArgv: readonly string[]; cli: typeof sessionCli } = {
	id: 'session',
	replaces: sessionCli.names,
	cli: sessionCli,
	busNames: ['org.xfce.SessionManager'],
	closePolicy: 'keep-running',
	startup: 'boot',
	bootArgv: ['xfce4-session'],
	view: createView,
	start: startSession,
};
export default port;
