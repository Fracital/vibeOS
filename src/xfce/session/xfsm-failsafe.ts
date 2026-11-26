// xfce4-session f6e8535b, xfsm-manager.c:573-665.
// Browser Broadway is neither X11 nor Wayland; use the configured base
// session. Failsafe commands are read from the guest xfconf channel.
import { generateId } from './xfsm-client.ts';
import { XfsmProperties } from './xfsm-properties.ts';
import type { XfconfChannel } from '../../vgtk/platform/xfconfChannel';

export async function loadFailsafe(channel: Pick<XfconfChannel, 'getProperty'>, hostname: string, pid: number): Promise<XfsmProperties[]> {
	const name = await channel.getProperty<string>('/general/FailsafeSessionName');
	if (!name) throw Error('Unable to determine failsafe session name.  Possible causes: xfconfd isn\'t running (D-Bus setup problem); environment variable $XDG_CONFIG_DIRS is set incorrectly (must include "/etc"), or xfce4-session is installed incorrectly.');
	const base = '/sessions/' + name;
	if (!await channel.getProperty(base + '/IsFailsafe', false))
		throw Error('The specified failsafe session ("' + name + '") is not marked as a failsafe session.');
	const count = await channel.getProperty(base + '/Count', 0) ?? 0;
	if (!Number.isSafeInteger(count) || count > 100000) throw Error('Invalid failsafe session client count');
	const clients: XfsmProperties[] = [];
	for (let i = 0; i < count; ++i) {
		const argv = await channel.getProperty<string[]>(base + '/Client' + i + '_Command');
		if (!Array.isArray(argv) || !argv.length || !argv.every(v => typeof v === 'string') || !argv[0]) continue;
		const properties = new XfsmProperties(generateId(pid), hostname);
		properties.setString('Program', argv[0]);
		properties.setStrv('RestartCommand', argv);
		properties.setUchar('_GSM_Priority', await channel.getProperty(base + '/Client' + i + '_Priority', 50) ?? 50);
		clients.push(properties);
	}
	if (!clients.length) throw Error('The list of applications in the failsafe session is empty.');
	return clients.sort((a, b) => a.compare(b));
}
