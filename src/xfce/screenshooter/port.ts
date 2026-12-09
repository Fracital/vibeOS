// Native xfce4-screenshooter: one kernel CLI invocation per launch, as the
// upstream program is one GTK process per run with no GApplication. The
// kernel owns argv, stdout, stderr and the exit status; dialogs and captures
// run in the invocation's view.
import type { NativePortDescriptor } from '../../vgtk/platform/nativePorts';
import type { NativeCliInvocation, NativeCliViewHost, NativeCliResult } from '../../vgtk/platform/cli';
import type { PlatformServices } from '../../vgtk/platform';
import type { CloneValue, ProgramMessage } from '../../vgtk/shell';
import type { DesktopEntry } from '../../vgtk/platform/types';
import { listGuestDirectory, type GuestFileEntry } from '../../vgtk/platform/choosers';
import { main, PACKAGE } from './main';
import { screenshooterTakeScreenshot, type ActionServices } from './screenshooter-actions';
import { screenshooterCustomActionExecute, screenshooterCustomActionLoad, screenshooterCustomActionSave, shellParseArgv, type CustomAction } from './screenshooter-custom-actions';
import { screenshooterSaveScreenshot, screenshooterSaveScreenshotTo, gFilenameFromUri, gFilenameToUri, commandlineUri, type SaveServices } from './screenshooter-save';
import { xfceDialogShowHelp } from './xfce-dialogs';
import type { ScreenshotData } from './screenshooter-global';
import { createView } from './screenshooter.view';

const encoder = new TextEncoder(), decoder = new TextDecoder();
const parent = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
const data = (sd: ScreenshotData) => { const {finalizeCallback, ...rest} = sd; return rest; };
// gdk-pixbuf in the session is built with the png and gif modules only; gif
// has no saver. screenshooter_is_format_supported reads this list.
export const sessionPixbufFormats = [{name: 'png', writable: true}, {name: 'gif', writable: false}] as const;
interface Io {
	argv: readonly string[]; cwd: string; env: Readonly<Record<string, string>>; pid: number;
	stdout(bytes: Uint8Array): Promise<void>; stderr(bytes: Uint8Array): Promise<void>;
}
export async function runScreenshooter(io: Io, services: PlatformServices, view: NativeCliViewHost | undefined): Promise<number> {
	let writes = Promise.resolve();
	const write = (fd: 1 | 2, text: string) => {
		const bytes = encoder.encode(text);
		writes = writes.then(() => fd === 1 ? io.stdout(bytes) : io.stderr(bytes));
		void writes.catch(() => {});
	};
	const env = io.env, fs = services.fs, home = env.HOME || '/home/user';
	const prgname = (io.argv[0] ?? PACKAGE).slice((io.argv[0] ?? PACKAGE).lastIndexOf('/') + 1) || PACKAGE;
	const warning = (message: string) => {
		const now = new Date(), pad = (n: number, w = 2) => String(n).padStart(w, '0');
		write(2, '\n** (' + prgname + ':' + io.pid + '): WARNING **: ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3) + ': ' + message + '\n');
	};
	// The view opens on the first dialog or capture, as gtk_init opens the
	// display before any window appears.
	let opened: Promise<void> | undefined, closed = false, next = 1;
	const pending = new Map<number, {resolve(value: any): void; reject(error: Error): void}>();
	const handlers = new Map<string, (payload: any) => void>();
	const receive = (message: ProgramMessage) => {
		if (message.type !== 'result') { handlers.get(message.type)?.(message.payload); return; }
		const result = message.payload as unknown as {id: number; error?: string; value: any};
		const callback = pending.get(result.id); if (!callback) return;
		pending.delete(result.id);
		if (result.error) callback.reject(Error(result.error)); else callback.resolve(result.value);
	};
	const open = () => {
		if (!view) return Promise.reject(Error('cannot open display: ' + (env.DISPLAY ?? '')));
		opened ??= view.open({kind: 'popup'}, receive, () => {
			closed = true;
			for (const callback of pending.values()) callback.reject(Error('Screenshooter closed'));
			pending.clear();
		});
		return opened;
	};
	const request = async <T>(type: string, ...args: CloneValue[]): Promise<T> => {
		await open();
		if (closed) throw Error('Screenshooter closed');
		return new Promise<T>((resolve, reject) => {
			const id = next++; pending.set(id, {resolve, reject});
			view!.send(type, {id, args});
		});
	};
	const channel = services.xfconf.channel('xfce4-screenshooter');
	const rcPath = (env.XDG_CONFIG_HOME || home + '/.config') + '/xfce4/xfce4-screenshooter';
	const helpRcPath = (env.XDG_CONFIG_HOME || home + '/.config') + '/xfce4/help.rc';
	const tmpDir = env.TMPDIR || '/tmp';
	const readText = async (path: string) => { try { return decoder.decode(await fs.readFile(path)); } catch { return null; } };
	const pathOf = (uri: string) => gFilenameFromUri(uri);
	const fileQueries = {
		async queryDirectory(uri: string) {
			const path = pathOf(uri);
			if (path === null) return {exists: false, directory: false, writable: false, executable: false};
			try { const f = await fs.stat(path); return {exists: true, directory: f.directory, writable: !f.readonly, executable: f.executable !== false}; }
			catch { return {exists: false, directory: false, writable: false, executable: false}; }
		},
		async exists(uri: string) { const path = pathOf(uri); if (path === null) return false; try { await fs.stat(path); return true; } catch { return false; } },
	};
	let cachedPasswd: Promise<string[][]> | undefined;
	const passwd = () => (cachedPasswd ??= readText('/etc/passwd').then(text => text?.split('\n').map(line => line.split(':')) ?? []));
	// g_get_user_name: the passwd name of the process uid, which owns $HOME
	// screenshooter_get_xdg_image_dir_uri: XDG_PICTURES_DIR from user-dirs.dirs, else $HOME
	let userName = env.USER || env.LOGNAME || 'user';
	const [homeStat, passwdRows, userDirs] = await Promise.all([
		fs.stat(home).catch(() => undefined),
		passwd().catch(() => [] as string[][]),
		readText((env.XDG_CONFIG_HOME || home + '/.config') + '/user-dirs.dirs'),
	]);
	if (homeStat?.uid !== undefined) {
		const row = passwdRows.find(r => Number(r[2]) === homeStat.uid);
		if (row) userName = row[0];
	}
	const errorDialog = async (markup: string) => {
		write(2, 'Error: ' + markup + '\n');
		try { await request<void>('error', markup); } catch { /* the view is gone */ }
	};
	const xfceDialog = (kind: 'warning' | 'error', primary: string, secondary: string | null) => request<void>('xfce-dialog', kind, primary, secondary).catch(() => {});
	const help = () => xfceDialogShowHelp('screenshooter', 'start', '', {
		env, readRc: () => readText(helpRcPath),
		writeRc: async text => { await fs.mkdir(parent(helpRcPath), true); await fs.writeFileAtomic(helpRcPath, encoder.encode(text)); },
		ask: () => request<{response: number; always: boolean[]}>('help-dialog'),
		findProgram: async name => {
			for (const dir of (env.PATH ?? '/usr/bin:/bin').split(':')) { try { const f = await fs.stat((dir || '.') + '/' + name); if (!f.directory) return dir + '/' + name; } catch { /* next */ } }
			return null;
		},
		spawn: async argv => { await services.launcher.spawn(argv); },
		showUri: uri => services.launcher.openUri(uri),
		error: (primary, secondary) => xfceDialog('error', primary, secondary),
	});
	let preferencesWrite = Promise.resolve();
	handlers.set('warning', message => warning(String(message)));
	handlers.set('list-folder', async ({path, generation}: {path: string; generation: number}) => {
		let entries: GuestFileEntry[] = [];
		try { entries = await listGuestDirectory(fs, path); } catch { /* an unreadable folder lists empty */ }
		view?.send('folder-listing', {path, generation, entries: entries as unknown as CloneValue});
	});
	handlers.set('read-preview', async ({path, generation}: {path: string; generation: number}) => {
		let bytes: Uint8Array | null = null, type: string | null = null;
		try {
			bytes = await fs.readFile(path);
			type = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 ? 'image/png' : bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 ? 'image/gif' : null;
		} catch { bytes = null; }
		view?.send('preview', {generation, bytes: type ? bytes : null, type});
	});
	handlers.set('help', () => { void help(); });
	handlers.set('preferences-saved', payload => {
		preferencesWrite = preferencesWrite.then(() => screenshooterCustomActionSave(payload as CustomAction[], channel)).catch(() => {});
	});
	let apps: DesktopEntry[] = [];
	async function applications() {
		const entries = (await services.garcon.listApplications()).filter(entry => !entry.hidden);
		const matched = await Promise.all(entries.map(async entry => {
			try {
				const text = decoder.decode(await fs.readFile(entry.path));
				return /^MimeType=(?:.*;)?image\/(?:png|\*)(?:;|$)/m.test(text) ? entry : undefined;
			} catch { return undefined; /* disappeared */ }
		}));
		apps = matched.filter((entry): entry is DesktopEntry => entry !== undefined);
		return apps.map(app => ({id: app.id, name: app.name, command: shellParseArgv(app.exec ?? '')?.[0] ?? '', icon: app.icon}));
	}
	// Omit bundled custom actions whose helper script is not installed in the
	// guest rootfs (e.g. the upstream imgur-upload.sh script) so the Actions
	// dialog never offers a dead command that fails on spawn.
	async function availableCustomActions(): Promise<CustomAction[]> {
		const loaded = await screenshooterCustomActionLoad(channel);
		const checked = await Promise.all(loaded.map(async action => {
			const program = shellParseArgv(action.command)?.find(token => !token.includes('='));
			if (program?.startsWith('/')) {
				try { await fs.stat(program); } catch { return undefined; }
			}
			return action;
		}));
		return checked.filter((action): action is CustomAction => action !== undefined);
	}
	const saveServices: SaveServices = {
		formats: sessionPixbufFormats, tmpDir,
		encode: (png, type) => request<Uint8Array>('encode', png, type),
		writeFile: (path, bytes) => fs.writeFile(path, bytes),
		unlink: path => fs.unlink(path),
		exists: async path => { try { await fs.stat(path); return true; } catch { return false; } },
		directoryExists: async path => { try { return (await fs.stat(path)).directory; } catch { return false; } },
		async ownerOf(path) {
			let uid: number | undefined;
			try { uid = (await fs.stat(path)).uid; } catch { return null; }
			return (await passwd()).find(r => Number(r[2]) === uid)?.[0];
		},
		userName,
		async chmod600(path) { await services.launcher.spawnCapture(['chmod', '600', path]); },
		warning,
		error: errorDialog,
		saveDialog: options => request<string | null>('save-dialog', options as unknown as CloneValue),
		async transfer(options) {
			await open();
			const id = next++;
			const shown = new Promise<void>(resolve => handlers.set('transfer-closed', () => resolve()));
			view!.send('transfer-dialog', {id, args: [options.parentUri]});
			const message = await options.copy();
			if (message !== null) await errorDialog(message);
			view!.send('transfer-finished', {id, args: []});
			await shown;
		},
	};
	const actions: ActionServices = {
		async actionsDialog(sd) {
			const [list, custom] = await Promise.all([applications(), availableCustomActions()]);
			const result = await request<{response: number; data: ReturnType<typeof data>}>('actions-dialog', data(sd) as unknown as CloneValue, list as unknown as CloneValue, custom as unknown as CloneValue);
			Object.assign(sd, result.data);
			return result.response;
		},
		async regionDialogShow(sd) {
			const iconNames = ['dialog-information', 'list-add-symbolic', 'list-remove-symbolic'] as const;
			const [custom, iconEntries] = await Promise.all([
				screenshooterCustomActionLoad(channel),
				Promise.all(iconNames.map(async name => {
					try {
						const icon = await services.icons.lookup(name, name === 'dialog-information' ? 32 : 16, 1, { gicon: true });
						return icon ? [name, icon.url] as const : undefined;
					} catch { return undefined; /* missing icon */ }
				})),
				open(),
			]);
			const icons: Record<string, string> = {};
			for (const entry of iconEntries) if (entry) icons[entry[0]] = entry[1];
			const result = await request<{response: number; data: ReturnType<typeof data>}>('region-dialog', data(sd) as unknown as CloneValue, custom as unknown as CloneValue, icons);
			Object.assign(sd, result.data);
			await preferencesWrite;
			// cb_dialog_response
			if (result.response === -5) await screenshooterTakeScreenshot(sd, false, actions);
			else sd.finalizeCallback(false);
		},
		copyToClipboard: png => request<void>('clipboard', png),
		saveScreenshotTo: (png, uri) => uri === null ? Promise.resolve(null) : screenshooterSaveScreenshotTo(png, uri, saveServices),
		saveScreenshot: (png, directory, filename, extension, dialog, preview) => screenshooterSaveScreenshot(png, directory, filename, extension, dialog, preview, saveServices),
		defaultUri: '', tempUri: gFilenameToUri(tmpDir), files: fileQueries,
		async showFileInFolder(path) {
			if (path === null) return;
			try { await services.bus.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1', 'org.freedesktop.FileManager1', 'ShowItems', 'ass', [[gFilenameToUri(path)], 'xfce4-screenshooter-' + Math.floor(performance.now() / 1000)]); }
			catch { /* g_dbus_proxy_call_sync errors are ignored */ }
		},
		async openScreenshot(path, application, appInfo) {
			if (application === 'none') return;
			try {
				const app = apps.find(a => a.id === appInfo);
				if (appInfo !== null && app) await services.launcher.launch(app, {files: [path]});
				else {
					// g_spawn_command_line_async (application + " \"" + path + "\"")
					const argv = shellParseArgv(application + ' "' + path + '"');
					if (!argv) throw Error('Text ended before matching quote was found for ".');
					await services.launcher.spawn(argv);
				}
			} catch (e) { await errorDialog('<b>The application could not be launched.</b>\n' + String((e as Error)?.message ?? e)); }
		},
		async customActionExecute(path, name, command) {
			await screenshooterCustomActionExecute(path, name, command, {env, home,
				async homeForUser(user) { return (await passwd()).find(row => row[0] === user)?.[5]; },
				async spawn(argv, environment) { await services.launcher.spawn(argv, {env: environment}); },
				warning: (primary, secondary) => xfceDialog('warning', primary, secondary),
				error: (primary, error) => xfceDialog('error', primary, String((error as Error)?.message ?? error)),
			});
		},
		formats: sessionPixbufFormats,
		async capture(region, delay, mouse, border) { return request<Uint8Array | null>('capture', region, delay, mouse, border); },
		sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
	};
	let pictures = userDirs?.match(/^XDG_PICTURES_DIR="([^"]*)"/m)?.[1] ?? null;
	if (pictures !== null) {
		pictures = pictures.startsWith('$HOME') ? home + pictures.slice(5) : pictures.startsWith('/') ? pictures : home + '/' + pictures;
		if (pictures.length > 1 && pictures.endsWith('/')) pictures = pictures.slice(0, -1);
	}
	const defaultUri = 'file://' + (pictures ?? home);
	actions.defaultUri = defaultUri;
	try {
		return await main(io.argv, {
			env, stdout: s => write(1, s), stderr: s => write(2, s), warning, formats: sessionPixbufFormats,
			// xfce_resource_save_location (..., TRUE) creates the folder first
			async readRc() { try { await fs.mkdir(parent(rcPath), true); } catch { /* reported by the write */ } return readText(rcPath); },
			async writeRc(text) { await fs.mkdir(parent(rcPath), true); await fs.writeFileAtomic(rcPath, encoder.encode(text)); },
			defaultUri, fileQueries, commandlineUri: path => commandlineUri(path, io.cwd),
			async isDirectory(path) { try { return (await fs.stat(path.startsWith('/') ? path : io.cwd.replace(/\/$/, '') + '/' + path)).directory; } catch { return false; } },
			takeScreenshot: (sd, immediate) => screenshooterTakeScreenshot(sd, immediate, actions),
			regionDialogShow: actions.regionDialogShow,
		});
	} finally {
		await writes;
		if (opened) { try { await opened; } catch { /* never opened */ } await view?.close(); }
	}
}
export const port: NativePortDescriptor = {
	id: 'screenshooter', replaces: ['xfce4-screenshooter'], busNames: [], startup: 'on-demand', instancePolicy: 'per-launch', view: createView,
	cli: {
		names: ['xfce4-screenshooter'],
		async run(io: NativeCliInvocation, services: PlatformServices, view?: NativeCliViewHost): Promise<NativeCliResult> {
			return {code: await runScreenshooter(io, services, view)};
		},
	},
	// Every launch routes through the kernel CLI; a GUI start has no process
	// streams to report to.
	start() { throw Error('xfce4-screenshooter runs as a kernel CLI invocation'); },
};
