// Per-process entry points, separate from the boot daemon descriptor.
// The kernel's CLI adapter supplies real guest stdin/out/err, environment,
// working directory, exit status, TTY and cancellation for each invocation.
import type { CommandIO } from './cli.ts';
import { runIceAuth, type IceAuthServices } from './iceauth.ts';
import { runLogoutCommand, type LogoutCommandServices } from './xfce4-session-logout.ts';
export type SessionCommandServices = IceAuthServices & LogoutCommandServices;
export const sessionCommandNames = ['xfce4-session', 'xfce4-session-logout', 'xfce4-session-settings', 'iceauth'] as const;
export async function runSessionCommand(io: CommandIO, services: SessionCommandServices): Promise<number> {
	const command = io.argv[0]?.split('/').at(-1);
	switch (command) {
		case 'xfce4-session-logout': return runLogoutCommand(io, services);
		case 'iceauth': return runIceAuth(io, services);
		default: throw Error('Unknown native session command: ' + command);
	}
}
