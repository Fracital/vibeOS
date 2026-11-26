// xfce4-session f6e8535b, libxfsm/xfsm-util.c
// settings_list_sessions_{get_filename,open_key_file} and
// xfsm-manager.c xfsm_manager_{load,store}_session.
// The display basename is injected by the runtime, so the same cache file
// can be used by the wasm session. No host filesystem access.
import type { FileSystem, WindowList } from '../../vgtk/platform/types';
import { XfsmKeyFile } from './xfsm-key-file.ts';
import { XfsmProperties } from './xfsm-properties.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
type SessionFs = Pick<FileSystem, 'readDir' | 'readFile' | 'mkdir' | 'writeFileAtomic'>;

export function sessionFileName(env: Readonly<Record<string, string>>, displayName: string): string {
	if (!displayName || /[/\0]/.test(displayName)) throw new Error('Invalid session display name');
	const cache = env.XDG_CACHE_HOME || (env.HOME ? env.HOME + '/.cache' : '');
	if (!cache.startsWith('/')) throw new Error('Missing absolute XDG cache directory');
	return cache.replace(/\/$/, '') + '/sessions/xfce4-session-' + displayName;
}

export interface SavedSession { name: string; atime: number; previewPath: string }

export class XfsmSessionStore {
	readonly fileName: string;
	private readonly fs: SessionFs;
	private queue: Promise<void> = Promise.resolve();

	constructor(fs: SessionFs, fileName: string) {
		this.fs = fs;
		this.fileName = fileName;
	}

	async openKeyFile(readonly: boolean): Promise<XfsmKeyFile | undefined> {
		const slash = this.fileName.lastIndexOf('/');
		const parent = this.fileName.slice(0, slash);
		const base = this.fileName.slice(slash + 1);
		// Distinguish missing data from I/O or parse errors; do not overwrite
		// a corrupt or inaccessible existing session.
		await this.fs.mkdir(parent, true);
		const entries = await this.fs.readDir(parent);
		if (!entries.includes(base)) return readonly ? undefined : new XfsmKeyFile();
		return XfsmKeyFile.parse(decoder.decode(await this.fs.readFile(this.fileName)));
	}

	// libxfsm/xfsm-util.c settings_list_sessions: include every Session
	// group even if Count is zero, and preserve the order of equal times.
	async listSessions(): Promise<SavedSession[]> {
		const file = await this.openKeyFile(true);
		return file?this.sessionsFromFile(file):[];
	}

	sessionsFromFile(file:XfsmKeyFile):SavedSession[]{
		const thumbs = this.fileName.replace(/\/xfce4-session-([^/]+)$/, '/thumbs-$1');
		return file.getGroups().filter(group => group.startsWith('Session: ')).map(group => ({
			name: group.slice(9),
			atime: file.getInteger(group, 'LastAccess') ?? 0,
			previewPath: thumbs + '/' + group.slice(9) + '.png',
		})).sort((a,b) => b.atime - a.atime);
	}

	async loadSession(sessionName: string): Promise<XfsmProperties[]> {
		const file = await this.openKeyFile(true);
		return file?this.propertiesFromFile(file,sessionName):[];
	}

	propertiesFromFile(file:XfsmKeyFile,sessionName:string):XfsmProperties[]{
		const group = 'Session: ' + sessionName;
		let count = file.getInteger(group, 'Count') ?? 0;
		const properties: XfsmProperties[] = [];
		// Never loop over a corrupt multi-billion count.
		if (count > 100000) throw new Error('Invalid Xfce session client count');
		while (count-- > 0) {
			const client = XfsmProperties.load(file, 'Client' + count + '_', group);
			if (client) properties.push(client);
		}
		return properties;
	}

	// xfsm_manager_restore_active_workspace: a browser session has one
	// workspace group. Restore after the window manager and clients start.
	async restoreActiveWorkspace(sessionName: string, windows: Pick<WindowList, 'listWorkspaces' | 'activateWorkspace'>): Promise<void> {
		const file = await this.openKeyFile(true);
		const workspace = file?.getInteger('Session: ' + sessionName, 'Screen0_ActiveWorkspace');
		if (workspace === undefined || workspace < 0) return;
		const target = windows.listWorkspaces()[workspace];
		if (target) await windows.activateWorkspace(target.id);
	}

	storeSession(sessionName: string, properties: XfsmProperties[], workspaces: number[], lastAccess = Date.now()): Promise<void> {
		// Serialize writes so separate session groups cannot clobber one
		// another; snapshot before waiting for the previous write.
		const snapshot = new XfsmKeyFile();
		const group = 'Session: ' + sessionName;
		properties.forEach((p, i) => p.store(snapshot, 'Client' + i + '_', group));
		snapshot.setInteger(group, 'Count', properties.length);
		workspaces.forEach((workspace, i) => snapshot.setInteger(group, 'Screen' + i + '_ActiveWorkspace', workspace));
		snapshot.setInteger(group, 'LastAccess', Math.floor(lastAccess / 1000));
		const operation = this.queue.then(async () => {
			const file = (await this.openKeyFile(false))!;
			file.replaceGroupFrom(snapshot, group);
			await this.fs.writeFileAtomic(this.fileName, encoder.encode(file.serialize()));
		});
		this.queue = operation.catch(() => {});
		return operation;
	}
}
