// xfce4-session f6e8535b, xfsm-global.c and xfsm-client.c.
// Guest caller metadata. Never substitute the browser's host PID.
import type { DBusPeer } from '../../vgtk/platform/nativePorts';
import type { FileSystem, Processes, Garcon } from '../../vgtk/platform/types';
import type { XfsmClient } from './xfsm-client.ts';

export async function dbusGetCallerInfo(peer: Pick<DBusPeer, 'busCall'>, sender: string): Promise<number> {
	if (!sender) return 0;
	try {
		const [pid] = await peer.busCall('GetConnectionUnixProcessID', 's', [sender]);
		return typeof pid === 'number' && Number.isInteger(pid) && pid >= 0 && pid <= 0xffffffff ? pid : 0;
	} catch { return 0; }
}

export interface CallerServices {
	fs: Pick<FileSystem, 'stat'> & {readlink?(path: string): Promise<string>};
	processes: Pick<Processes, 'list'>;
	garcon: Pick<Garcon, 'listApplications'>;
}

// Prefer the basename of the actual guest /proc/PID/exe link. The guest
// process table supplies the ps comm fallback without a second process.
export async function saveCallerProgram(client: XfsmClient, pid: number, services?: CallerServices): Promise<void> {
	const properties = client.properties;
	if (!properties) return;
	properties.pid = pid;
	properties.setString('ProcessID', String(pid));
	if (!pid || !services) return;
	try {
		const path = await services.fs.readlink?.('/proc/' + pid + '/exe');
		if (path) {
			properties.setString('Program', path.replace(/\/+$/, '').split('/').pop() || '/');
			return;
		}
	} catch { /* use the guest ps comm fallback */ }
	try {
		const proc = (await services.processes.list()).find(p => p.pid === pid);
		if (proc?.name) properties.setString('Program', proc.name);
	} catch { /* the guest process may have exited */ }
}

export async function saveCallerDesktop(client: XfsmClient, appId: string, services?: CallerServices): Promise<void> {
	const props = client.properties;
	if (!props || !client.setAppId(appId) || !services) return;
	const saved = props.getString('_GSM_DesktopFile');
	if (saved) {
		try { if (!(await services.fs.stat(saved)).directory) return; }
		catch { /* search again */ }
	}
	try {
		const entries = await services.garcon.listApplications();
		const id = appId + '.desktop';
		const dot = appId.lastIndexOf('.');
		const fallback = dot < 0 ? undefined : appId.slice(dot + 1) + '.desktop';
		const entry = entries.find(e => e.id === id) ?? entries.find(e => e.id === fallback);
		if (entry) props.setString('_GSM_DesktopFile', entry.path);
	} catch { /* no desktop file for this application */ }
}

// xfsm_delegate_is_authorized: only the guest parent process may delegate.
export async function delegateIsAuthorized(peer: Pick<DBusPeer,'busCall'>, sender: string | undefined, parentPid: number): Promise<boolean> {
	if (!sender) return false;
	const pid = await dbusGetCallerInfo(peer, sender);
	return pid > 0 && pid === parentPid;
}
