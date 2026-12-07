// xfce4-session f6e8535b, settings/main.c, settings/xfae-model.c,
// settings/xfae-window.c, settings/xfae-dialog.c, settings/session-editor.c.
// GPL-2.0-or-later.
import type { PlatformServices } from '../../vgtk/platform';
import type { CloneValue, ProgramMessage } from '../../vgtk/shell';
import { encode, type CommandIO } from './cli.ts';
import type { SessionCliViewHost } from './session-cli-adapter.ts';
import { XfsmKeyFile } from './xfsm-key-file.ts';

const SETTINGS_CHANNEL = 'xfce4-session';
const MANAGER_SERVICE = 'org.xfce.SessionManager';
const MANAGER_PATH = '/org/xfce/SessionManager';
const MANAGER_IFACE = 'org.xfce.Session.Manager';
const CLIENT_IFACE = 'org.xfce.Session.Client';

export const RUN_HOOK_LABELS = [
	'on login',
	'on logout',
	'on shutdown',
	'on restart',
	'on suspend',
	'on hibernate',
	'on hybrid sleep',
	'on switch user',
] as const;

export const RESTART_STYLE_LABELS = [
	'If running',
	'Always',
	'Immediately',
	'Never',
] as const;

export type GeneralSettingPath =
	| '/chooser/AlwaysDisplay'
	| '/general/SaveOnExit'
	| '/general/PromptOnLogout'
	| '/shutdown/LockScreen';

export const GENERAL_DEFAULTS: Record<GeneralSettingPath, boolean> = {
	'/chooser/AlwaysDisplay': false,
	'/general/SaveOnExit': false,
	'/general/PromptOnLogout': true,
	'/shutdown/LockScreen': false,
};

export interface AutostartItem {
	filename: string;
	name: string;
	comment: string;
	command: string;
	icon: string;
	enabled: boolean;
	runHook: number;
	removable: boolean;
	systemPath?: string;
	userPath?: string;
}

export interface SessionClientItem {
	id: string;
	objectPath?: string;
	pid: number;
	name: string;
	command: string;
	priority: number;
	restartStyle: string;
}

export interface SavedSessionItem {
	file: string;
	name: string;
	atime: number;
	accessed: string;
}

export interface SessionSettingsState {
	general: Record<GeneralSettingPath, boolean>;
	activeSession: string;
	autostart: AutostartItem[];
	clients: SessionClientItem[];
	savedSessions: SavedSessionItem[];
}

const decoder = new TextDecoder('utf-8');
const encoder = new TextEncoder();

function userConfigDir(env: Readonly<Record<string, string>>): string {
	const xdg = env.XDG_CONFIG_HOME?.trim();
	if (xdg && xdg.startsWith('/')) return xdg.replace(/\/+$/, '');
	const home = (env.HOME || '/home/user').replace(/\/+$/, '');
	return home + '/.config';
}

function userCacheDir(env: Readonly<Record<string, string>>): string {
	const xdg = env.XDG_CACHE_HOME?.trim();
	if (xdg && xdg.startsWith('/')) return xdg.replace(/\/+$/, '');
	const home = (env.HOME || '/home/user').replace(/\/+$/, '');
	return home + '/.cache';
}

function parseDesktopEntry(text: string): Map<string, string> {
	const map = new Map<string, string>();
	let inMain = false;
	for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith('#')) continue;
		if (line.startsWith('[') && line.endsWith(']')) {
			inMain = line === '[Desktop Entry]';
			continue;
		}
		if (!inMain) continue;
		const eq = line.indexOf('=');
		if (eq < 1) continue;
		const key = line.slice(0, eq).trim();
		const value = line.slice(eq + 1).trim();
		map.set(key, value);
	}
	return map;
}

function formatDesktopEntry(fields: Map<string, string>): string {
	const lines = ['[Desktop Entry]'];
	for (const [key, value] of fields) lines.push(`${key}=${value}`);
	return lines.join('\n') + '\n';
}

function sanitizeDesktopFilename(name: string): string {
	const base = name.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'autostart-app';
	return base.endsWith('.desktop') ? base : base + '.desktop';
}

function formatTimestamp(epochSeconds: number): string {
	if (!epochSeconds) return 'Unknown';
	try {
		return new Date(epochSeconds * 1000).toLocaleString();
	} catch {
		return String(epochSeconds);
	}
}

async function safeReadDir(fs: PlatformServices['fs'], path: string): Promise<string[]> {
	try {
		return await fs.readDir(path);
	} catch {
		return [];
	}
}

async function safeReadText(fs: PlatformServices['fs'], path: string): Promise<string | undefined> {
	try {
		return decoder.decode(await fs.readFile(path));
	} catch {
		return undefined;
	}
}

async function loadAutostartItems(fs: PlatformServices['fs'], env: Readonly<Record<string, string>>): Promise<AutostartItem[]> {
	const userDir = userConfigDir(env) + '/autostart';
	const systemDir = '/etc/xdg/autostart';
	const [systemEntries, userEntries] = await Promise.all([
		safeReadDir(fs, systemDir),
		safeReadDir(fs, userDir),
	]);

	const byFile = new Map<string, { systemPath?: string; userPath?: string }>();
	for (const name of systemEntries) {
		if (!name.endsWith('.desktop')) continue;
		byFile.set(name, { systemPath: `${systemDir}/${name}` });
	}
	for (const name of userEntries) {
		if (!name.endsWith('.desktop')) continue;
		const existing = byFile.get(name) ?? {};
		existing.userPath = `${userDir}/${name}`;
		byFile.set(name, existing);
	}

	const items: AutostartItem[] = [];
	for (const [filename, paths] of byFile) {
		const sysText = paths.systemPath ? await safeReadText(fs, paths.systemPath) : undefined;
		const userText = paths.userPath ? await safeReadText(fs, paths.userPath) : undefined;
		const fields = new Map<string, string>();
		if (sysText) for (const [k, v] of parseDesktopEntry(sysText)) fields.set(k, v);
		if (userText) for (const [k, v] of parseDesktopEntry(userText)) fields.set(k, v);
		if (!fields.size) continue;

		const hidden = fields.get('Hidden')?.toLowerCase() === 'true';
		// System items overridden as Hidden=true with no Exec or Name are ignored if user-only deleted.
		const name = fields.get('Name') || filename.replace(/\.desktop$/, '');
		const comment = fields.get('Comment') || '';
		const command = fields.get('Exec') || '';
		const icon = fields.get('Icon') || 'application-x-executable';
		const rawHook = Number.parseInt(fields.get('RunHook') ?? '0', 10);
		const runHook = Number.isInteger(rawHook) && rawHook >= 0 && rawHook < RUN_HOOK_LABELS.length ? rawHook : 0;

		items.push({
			filename,
			name,
			comment,
			command,
			icon,
			enabled: !hidden,
			runHook,
			removable: paths.userPath !== undefined && paths.systemPath === undefined,
			systemPath: paths.systemPath,
			userPath: paths.userPath,
		});
	}

	items.sort((a, b) => a.name.localeCompare(b.name));
	return items;
}

async function writeAutostartDesktop(
	fs: PlatformServices['fs'],
	env: Readonly<Record<string, string>>,
	filename: string,
	mutate: (fields: Map<string, string>) => void,
	systemPath?: string,
): Promise<void> {
	const userDir = userConfigDir(env) + '/autostart';
	const userPath = `${userDir}/${filename}`;
	await fs.mkdir(userDir, true);
	const existingUser = await safeReadText(fs, userPath);
	const existingSystem = !existingUser && systemPath ? await safeReadText(fs, systemPath) : undefined;
	const fields = existingUser
		? parseDesktopEntry(existingUser)
		: existingSystem
			? parseDesktopEntry(existingSystem)
			: new Map<string, string>([
				['Encoding', 'UTF-8'],
				['Version', '0.9.4'],
				['Type', 'Application'],
			]);
	mutate(fields);
	await fs.writeFileAtomic(userPath, encoder.encode(formatDesktopEntry(fields)));
}

function unwrapVariant(value: unknown): unknown {
	if (value && typeof value === 'object' && 'value' in value && 'signature' in value) {
		return (value as { value: unknown }).value;
	}
	return value;
}

async function loadSessionClients(services: PlatformServices): Promise<SessionClientItem[]> {
	const clients: SessionClientItem[] = [];
	const seenPids = new Set<number>();

	try {
		const [paths] = await services.bus.call(MANAGER_SERVICE, MANAGER_PATH, MANAGER_IFACE, 'ListClients', '', []);
		if (Array.isArray(paths)) {
			for (const rawPath of paths) {
				const objectPath = String(rawPath);
				try {
					const [propsRaw] = await services.bus.call(MANAGER_SERVICE, objectPath, CLIENT_IFACE, 'GetAllSmProperties', '', []);
					const props = (propsRaw && typeof propsRaw === 'object' ? propsRaw : {}) as Record<string, unknown>;
					const program = String(unwrapVariant(props['Program']) ?? '');
					const restartCmd = unwrapVariant(props['RestartCommand']);
					const command = Array.isArray(restartCmd) ? restartCmd.map(String).join(' ') : program;
					const name = program || command.split(/\s+/)[0] || objectPath.split('/').at(-1) || 'Client';
					const rawPid = Number(unwrapVariant(props['ProcessID']) ?? 0);
					const pid = Number.isFinite(rawPid) ? rawPid : 0;
					const rawPrio = Number(unwrapVariant(props['_GSM_Priority']) ?? 50);
					const priority = Number.isFinite(rawPrio) ? rawPrio : 50;
					const rawStyle = Number(unwrapVariant(props['RestartStyleHint']) ?? 0);
					const restartStyle = RESTART_STYLE_LABELS[rawStyle] ?? RESTART_STYLE_LABELS[0];
					if (pid > 0) seenPids.add(pid);
					clients.push({
						id: 'dbus:' + objectPath,
						objectPath,
						pid,
						name,
						command: command || name,
						priority,
						restartStyle,
					});
				} catch {
					// Client may have disconnected between ListClients and GetAllSmProperties.
				}
			}
		}
	} catch {
		// Session manager bus may be unavailable; fall back to live process table.
	}

	try {
		const procs = await services.processes.list();
		for (const proc of procs) {
			if (proc.pid <= 0 || seenPids.has(proc.pid)) continue;
			const command = proc.argv.length ? proc.argv.join(' ') : proc.name;
			clients.push({
				id: 'pid:' + proc.pid,
				pid: proc.pid,
				name: proc.name || proc.argv[0] || String(proc.pid),
				command,
				priority: 50,
				restartStyle: RESTART_STYLE_LABELS[0],
			});
		}
	} catch {
		// Process list unavailable.
	}

	clients.sort((a, b) => a.priority - b.priority || a.pid - b.pid || a.name.localeCompare(b.name));
	return clients;
}

async function loadSavedSessions(fs: PlatformServices['fs'], env: Readonly<Record<string, string>>): Promise<SavedSessionItem[]> {
	const sessionsDir = userCacheDir(env) + '/sessions';
	const entries = await safeReadDir(fs, sessionsDir);
	const items: SavedSessionItem[] = [];
	for (const entry of entries) {
		if (!entry.startsWith('xfce4-session-')) continue;
		const text = await safeReadText(fs, `${sessionsDir}/${entry}`);
		if (!text) continue;
		try {
			const keyFile = XfsmKeyFile.parse(text);
			for (const group of keyFile.getGroups()) {
				if (!group.startsWith('Session: ')) continue;
				const name = group.slice('Session: '.length);
				const atime = keyFile.getInteger(group, 'LastAccess') ?? 0;
				items.push({
					file: entry,
					name,
					atime,
					accessed: formatTimestamp(atime),
				});
			}
		} catch {
			// Skip malformed cache files.
		}
	}
	items.sort((a, b) => b.atime - a.atime || a.name.localeCompare(b.name));
	return items;
}

async function deleteSavedSession(
	fs: PlatformServices['fs'],
	env: Readonly<Record<string, string>>,
	file: string,
	sessionName: string,
): Promise<void> {
	const sessionsDir = userCacheDir(env) + '/sessions';
	const fullPath = `${sessionsDir}/${file}`;
	const text = await safeReadText(fs, fullPath);
	if (!text) return;
	const keyFile = XfsmKeyFile.parse(text);
	keyFile.removeGroup('Session: ' + sessionName);
	const remaining = keyFile.getGroups().filter(g => g.startsWith('Session: '));
	if (remaining.length === 0) {
		await fs.unlink(fullPath);
	} else {
		await fs.writeFileAtomic(fullPath, encoder.encode(keyFile.serialize()));
	}
}

async function clearSavedSessions(fs: PlatformServices['fs'], env: Readonly<Record<string, string>>): Promise<void> {
	const sessionsDir = userCacheDir(env) + '/sessions';
	const entries = await safeReadDir(fs, sessionsDir);
	for (const entry of entries) {
		if (
			!entry.startsWith('xfce4-session-')
			&& !entry.startsWith('Thunar-')
			&& !entry.startsWith('xfwm4-')
		) continue;
		try {
			await fs.unlink(`${sessionsDir}/${entry}`);
		} catch {
			// Continue clearing remaining files.
		}
	}
}

export async function runSessionSettingsCommand(
	io: CommandIO,
	services: PlatformServices,
	view?: SessionCliViewHost,
): Promise<number> {
	const args = io.argv.slice(1);
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === '-h' || arg === '--help' || arg === '-?') {
			await io.stdout(encode('Usage:\n  xfce4-session-settings [OPTION...]\n\nHelp Options:\n  -h, --help               Show help options\n\nApplication Options:\n  -s, --socket-id=SOCKET   Settings manager socket\n  -V, --version            Version information\n'));
			return 0;
		}
		if (arg === '-V' || arg === '--version') {
			await io.stdout(encode('xfce4-session-settings 4.21.0 (Xfce 4.21)\n\nCopyright (c) 2004-2026\n\tThe Xfce development team. All rights reserved.\n'));
			return 0;
		}
		if (arg === '-s' || arg === '--socket-id') {
			i++;
			continue;
		}
	}

	if (!view) {
		await io.stderr(encode('xfce4-session-settings: Unable to open display.\n'));
		return 1;
	}
	if (io.signal?.aborted) return 0;

	const env = { ...services.env, ...io.env };
	const channel = services.xfconf.channel(SETTINGS_CHANNEL);

	const readGeneral = async (): Promise<Record<GeneralSettingPath, boolean>> => {
		const [alwaysDisplay, saveOnExit, promptOnLogout, lockScreen] = await Promise.all([
			channel.getProperty('/chooser/AlwaysDisplay', GENERAL_DEFAULTS['/chooser/AlwaysDisplay']),
			channel.getProperty('/general/SaveOnExit', GENERAL_DEFAULTS['/general/SaveOnExit']),
			channel.getProperty('/general/PromptOnLogout', GENERAL_DEFAULTS['/general/PromptOnLogout']),
			channel.getProperty('/shutdown/LockScreen', GENERAL_DEFAULTS['/shutdown/LockScreen']),
		]);
		return {
			'/chooser/AlwaysDisplay': Boolean(alwaysDisplay),
			'/general/SaveOnExit': Boolean(saveOnExit),
			'/general/PromptOnLogout': Boolean(promptOnLogout),
			'/shutdown/LockScreen': Boolean(lockScreen),
		};
	};

	const buildState = async (): Promise<SessionSettingsState> => {
		const [general, activeSessionRaw, autostart, clients, savedSessions] = await Promise.all([
			readGeneral(),
			channel.getProperty('/general/SessionName', 'Default'),
			loadAutostartItems(services.fs, env),
			loadSessionClients(services),
			loadSavedSessions(services.fs, env),
		]);
		return {
			general,
			activeSession: typeof activeSessionRaw === 'string' && activeSessionRaw ? activeSessionRaw : 'Default',
			autostart,
			clients,
			savedSessions,
		};
	};

	const pushState = async (): Promise<void> => {
		if (io.signal?.aborted) return;
		const state = await buildState();
		view.send('session-settings-state', state as unknown as CloneValue);
	};

	let finish!: () => void;
	const done = new Promise<void>(resolve => { finish = resolve; });
	const onAbort = () => finish();
	io.signal?.addEventListener('abort', onAbort, { once: true });

	const xfconfSigId = channel.connect('property-changed', () => {
		void pushState().catch(() => {});
	});

	const handleMessage = async (message: ProgramMessage): Promise<void> => {
		try {
			if (message.type === 'ready') {
				await pushState();
				return;
			}
			if (message.type === 'session-settings-close') {
				finish();
				return;
			}
			if (message.type === 'session-settings-set-general') {
				const { path, value } = message.payload as { path: GeneralSettingPath; value: boolean };
				if (Object.hasOwn(GENERAL_DEFAULTS, path)) {
					await channel.setProperty(path, Boolean(value));
				}
				return;
			}
			if (message.type === 'session-settings-autostart-toggle') {
				const { filename, enabled } = message.payload as { filename: string; enabled: boolean };
				const items = await loadAutostartItems(services.fs, env);
				const item = items.find(i => i.filename === filename);
				await writeAutostartDesktop(services.fs, env, filename, fields => {
					fields.set('Hidden', enabled ? 'false' : 'true');
				}, item?.systemPath);
				await pushState();
				return;
			}
			if (message.type === 'session-settings-autostart-add') {
				const { name, comment, command, runHook } = message.payload as {
					name: string;
					comment: string;
					command: string;
					runHook: number;
				};
				const trimmedName = name.trim();
				const trimmedCmd = command.trim();
				if (!trimmedName || !trimmedCmd) return;
				const userDir = userConfigDir(env) + '/autostart';
				const existing = new Set(await safeReadDir(services.fs, userDir));
				let filename = sanitizeDesktopFilename(trimmedName);
				let suffix = 1;
				while (existing.has(filename)) {
					const stem = filename.replace(/\.desktop$/, '').replace(/-\d+$/, '');
					filename = `${stem}-${suffix++}.desktop`;
				}
				await writeAutostartDesktop(services.fs, env, filename, fields => {
					fields.set('Name', trimmedName);
					fields.set('Comment', comment.trim());
					fields.set('Exec', trimmedCmd);
					fields.set('OnlyShowIn', 'XFCE;');
					fields.set('RunHook', String(runHook));
					fields.set('StartupNotify', 'false');
					fields.set('Terminal', 'false');
					fields.set('Hidden', 'false');
				});
				await pushState();
				return;
			}
			if (message.type === 'session-settings-autostart-edit') {
				const { filename, name, comment, command, runHook } = message.payload as {
					filename: string;
					name: string;
					comment: string;
					command: string;
					runHook: number;
				};
				const trimmedName = name.trim();
				const trimmedCmd = command.trim();
				if (!filename || !trimmedName || !trimmedCmd) return;
				const items = await loadAutostartItems(services.fs, env);
				const item = items.find(i => i.filename === filename);
				await writeAutostartDesktop(services.fs, env, filename, fields => {
					fields.set('Name', trimmedName);
					fields.set('Comment', comment.trim());
					fields.set('Exec', trimmedCmd);
					fields.set('RunHook', String(runHook));
				}, item?.systemPath);
				await pushState();
				return;
			}
			if (message.type === 'session-settings-autostart-remove') {
				const { filename } = message.payload as { filename: string };
				const items = await loadAutostartItems(services.fs, env);
				const item = items.find(i => i.filename === filename);
				if (!item) return;
				if (item.systemPath) {
					// System autostart entry cannot be deleted from /etc/xdg/autostart; hide via user override.
					await writeAutostartDesktop(services.fs, env, filename, fields => {
						fields.set('Hidden', 'true');
					}, item.systemPath);
				} else if (item.userPath) {
					await services.fs.unlink(item.userPath);
				}
				await pushState();
				return;
			}
			if (message.type === 'session-settings-refresh-clients') {
				await pushState();
				return;
			}
			if (message.type === 'session-settings-quit-client') {
				const { id, objectPath, pid } = message.payload as { id: string; objectPath?: string; pid: number };
				if (objectPath) {
					await services.bus.call(MANAGER_SERVICE, objectPath, CLIENT_IFACE, 'Terminate', '', []);
				} else if (pid > 0 && id.startsWith('pid:')) {
					await services.processes.signal(pid, 15);
				}
				await pushState();
				return;
			}
			if (message.type === 'session-settings-save-session') {
				await services.bus.call(MANAGER_SERVICE, MANAGER_PATH, MANAGER_IFACE, 'Checkpoint', 's', ['']);
				await pushState();
				return;
			}
			if (message.type === 'session-settings-delete-saved') {
				const { file, name } = message.payload as { file: string; name: string };
				await deleteSavedSession(services.fs, env, file, name);
				await pushState();
				return;
			}
			if (message.type === 'session-settings-clear-saved') {
				await clearSavedSessions(services.fs, env);
				await pushState();
				return;
			}
		} catch (error) {
			view.send('session-settings-error', error instanceof Error ? error.message : String(error));
		}
	};

	try {
		await view.open(
			{
				title: 'Session and Startup',
				kind: 'window',
				iconName: 'org.xfce.session',
				desktopId: 'xfce-session-settings.desktop',
				width: 560,
				height: 520,
				resizable: true,
			},
			handleMessage,
			finish,
		);
		if (io.signal?.aborted) finish();
		await done;
	} finally {
		channel.disconnect(xfconfSigId);
		io.signal?.removeEventListener('abort', onAbort);
		await view.close();
	}

	return 0;
}
