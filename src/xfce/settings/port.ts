// Every xfce4-settings program runs as a kernel process, as the wasm programs
// do: the kernel allocates its PID, the window is that process's view, options
// print to its stdout, and the window closing or a signal decides its wait
// status. The settings port routes the manager and the implemented sub-dialogs
// (appearance, keyboard, mouse, editor) to their respective JS workers and views.
import type {
	NativeCloseGeometry, NativePortContext, NativePortDescriptor, NativePortHandle,
	NativePortHost, NativeViewOptions, PlatformServices,
} from '../../vgtk/platform';
import { GuestGarcon } from '../../vgtk/platform/guestDesktop';
import type { NativeCliInvocation, NativeCliResult, NativeCliViewHost } from '../../vgtk/platform/cli';
import type { ProgramMessage, ViewContext, ViewProgram } from '../../vgtk/shell';
import { main as managerMain } from './manager/main';
import { createView as createManagerView } from './manager/xfce-settings-manager-dialog.view';
import { main as appearanceMain } from './appearance/main';
import { createAppearanceView } from './appearance/main.view';
import { main as keyboardMain } from './keyboard/main';
import { createKeyboardView } from './keyboard/xfce-keyboard-settings.view';
import { main as mouseMain } from './mouse/main';
import { createMouseView } from './mouse/main.view';
import { main as editorMain } from './editor/main';
import { createEditorView } from './editor/xfce-settings-editor-box.view';
import { main as mimeMain } from './mime/main';
import { createMimeView } from './mime/main.view';

// Signals whose default action terminates a GTK program that installs no
// handlers (signal(7)); stop, continue and ignore defaults are left alone.
const terminating = new Set([1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 24, 25, 26, 27, 29, 30, 31]);

type SettingsDialogKind = 'manager' | 'appearance' | 'keyboard' | 'mouse' | 'editor' | 'mime';
type SubDialogMain = (host: NativePortHost, context: NativePortContext) => Promise<NativePortHandle>;

interface SubDialogEntry {
	kind: Exclude<SettingsDialogKind, 'manager'>;
	main: SubDialogMain;
	windowMeta: Pick<NativeViewOptions, 'iconName' | 'desktopId'>;
}

const subDialogs: Record<string, SubDialogEntry> = {
	'xfce4-appearance-settings': {
		kind: 'appearance',
		main: appearanceMain,
		windowMeta: { iconName: 'preferences-desktop-theme', desktopId: 'xfce-ui-settings.desktop' },
	},
	'xfce4-keyboard-settings': {
		kind: 'keyboard',
		main: keyboardMain,
		windowMeta: { iconName: 'preferences-desktop-keyboard', desktopId: 'xfce-keyboard-settings.desktop' },
	},
	'xfce4-mouse-settings': {
		kind: 'mouse',
		main: mouseMain,
		windowMeta: { iconName: 'preferences-desktop-peripherals', desktopId: 'xfce-mouse-settings.desktop' },
	},
	'xfce4-settings-editor': {
		kind: 'editor',
		main: editorMain,
		windowMeta: { iconName: 'org.xfce.settings.editor', desktopId: 'xfce4-settings-editor.desktop' },
	},
	'xfce4-mime-settings': {
		kind: 'mime',
		main: mimeMain,
		windowMeta: { iconName: 'preferences-desktop-default-applications', desktopId: 'xfce4-mime-settings.desktop' },
	},
};

const viewFactories: Record<SettingsDialogKind, (context: ViewContext) => ViewProgram> = {
	manager: createManagerView,
	appearance: createAppearanceView,
	keyboard: createKeyboardView,
	mouse: createMouseView,
	editor: createEditorView,
	mime: createMimeView,
};

const settingsCommands = [
	'xfce4-settings-manager',
	'xfce4-appearance-settings',
	'xfce4-keyboard-settings',
	'xfce4-mouse-settings',
	'xfce4-settings-editor',
	'xfce4-mime-settings',
] as const;

function basename(path: string): string {
	return path.substring(path.lastIndexOf('/') + 1);
}

// Single ViewFactory for the settings port: the worker sends __settings-view
// immediately after opening the window so the router mounts the matching dialog.
function createSettingsView(context: ViewContext): ViewProgram {
	let active: ViewProgram | undefined;
	let disposed = false;
	return {
		receive(message: ProgramMessage) {
			if (disposed) return;
			if (message.type === '__settings-view' && typeof message.payload === 'string' && Object.hasOwn(viewFactories, message.payload)) {
				if (!active) active = viewFactories[message.payload as SettingsDialogKind](context);
				return;
			}
			// Direct callers (such as isolated unit tests) default to the manager view.
			if (!active) active = createManagerView(context);
			return active.receive(message);
		},
		deleteEvent() {
			return active?.deleteEvent?.() ?? false;
		},
		dispose() {
			disposed = true;
			active?.dispose?.();
			active = undefined;
		},
	};
}

async function runSubDialog(
	command: string,
	entry: SubDialogEntry,
	io: NativeCliInvocation,
	services: PlatformServices,
	view: NativeCliViewHost | undefined,
	write: (fd: 1 | 2, text: string) => void,
	terminated: Promise<NativeCliResult>,
): Promise<NativeCliResult> {
	const args = io.argv.slice(1);
	if (args.includes('-h') || args.includes('--help') || args.includes('-?')) {
		write(1, 'Usage:\n  ' + command + ' [OPTION...]\n');
		return { code: 0 };
	}
	if (args.includes('-V') || args.includes('--version')) {
		write(1, command + ' 4.21.3 (Xfce 4.21)\n');
		return { code: 0 };
	}
	if (!view) {
		write(2, command + ': Cannot open display.\n');
		return { code: 1 };
	}
	let finish!: (result: NativeCliResult) => void;
	const done = new Promise<NativeCliResult>(resolve => { finish = resolve; });
	void terminated.then(finish);

	let handle: NativePortHandle | undefined;
	let resolveHandle!: (h: NativePortHandle | undefined) => void;
	const handleReady = new Promise<NativePortHandle | undefined>(resolve => { resolveHandle = resolve; });

	const receive = async (message: ProgramMessage) => {
		const target = handle ?? await handleReady;
		await target?.receive?.(message);
	};
	const onClose = async (geometry?: NativeCloseGeometry) => {
		const target = handle ?? await handleReady;
		if (geometry && target?.beforeClose) await target.beforeClose(geometry);
		finish({ code: 0 });
	};

	const unsupported = (name: string) => () => { throw Error(command + ': ' + name + ' is unavailable in CLI mode'); };
	const host: NativePortHost = {
		connectDBus: unsupported('connectDBus'),
		readDBusBody: unsupported('readDBusBody'),
		listenNativeIce: unsupported('listenNativeIce'),
		installSessionEnvironment: unsupported('installSessionEnvironment'),
		launchSessionClient: unsupported('launchSessionClient'),
		openBootModal: unsupported('openBootModal'),
		async openView(options?: NativeViewOptions) {
			await view.open({ ...entry.windowMeta, ...options }, receive, onClose);
			// Select the sub-dialog view before any worker state messages arrive.
			view.send('__settings-view', entry.kind);
			return undefined;
		},
		closeView: () => view.close(),
	};

	const instanceId = command + '-' + io.pid;
	const context: NativePortContext = {
		id: instanceId,
		search: '',
		portId: 'settings',
		instanceId,
		argv: io.argv,
		env: io.env,
		pid: io.pid,
		services: { ...services, env: io.env },
		send(type, payload) { view.send(type, payload); },
	};

	try {
		handle = await entry.main(host, context);
		resolveHandle(handle);
		return await done;
	} finally {
		resolveHandle(undefined);
		await handle?.dispose();
		await view.close();
	}
}

async function run(io: NativeCliInvocation, services: PlatformServices, view?: NativeCliViewHost): Promise<NativeCliResult> {
	const encoder = new TextEncoder();
	let writes = Promise.resolve();
	const write = (fd: 1 | 2, text: string) => {
		if (!text) return;
		const bytes = encoder.encode(text);
		writes = writes.then(() => fd === 1 ? io.stdout(bytes) : io.stderr(bytes));
		void writes.catch(() => {});
	};
	let terminate!: (result: NativeCliResult) => void;
	const terminated = new Promise<NativeCliResult>(resolve => { terminate = resolve; });
	const off = io.onSignal(signal => { if (terminating.has(signal)) terminate({ signal }); });
	const aborted = () => terminate({ code: 0 });
	io.signal.addEventListener('abort', aborted, { once: true });

	const command = basename(io.argv[0] ?? 'xfce4-settings-manager');
	const subDialog = Object.hasOwn(subDialogs, command) ? subDialogs[command] : undefined;
	if (subDialog) {
		try {
			const result = await runSubDialog(command, subDialog, io, services, view, write, terminated);
			await writes;
			return result;
		} finally {
			off();
			io.signal.removeEventListener('abort', aborted);
		}
	}

	// main.c garcon_set_environment ("XFCE"): OnlyShowIn and NotShowIn are read
	// against XFCE whatever XDG_CURRENT_DESKTOP says
	const garcon = new GuestGarcon(services.fs, { ...io.env, XDG_CURRENT_DESKTOP: 'XFCE' });
	const managerView: NativeCliViewHost | undefined = view ? {
		...view,
		async open(options, receive, onClose) {
			await view.open(options, receive, onClose);
			view.send('__settings-view', 'manager');
		},
	} : undefined;
	try {
		const result = await managerMain({
			argv: io.argv, env: io.env, cwd: io.cwd, pid: io.pid, stderrIsTty: io.isatty(2), write, terminated,
		}, { ...services, garcon }, managerView);
		await writes;
		return result;
	} finally {
		off();
		io.signal.removeEventListener('abort', aborted);
		garcon.dispose();
	}
}

export const port = {
	id: 'settings',
	replaces: settingsCommands,
	busNames: [],
	startup: 'on-demand',
	instancePolicy: 'per-launch',
	view: createSettingsView,
	cli: { names: settingsCommands, run },
	// The registry routes every settings argv to cli.run, so a vibeOS launch
	// also spawns the kernel process.
	start() { throw Error('xfce4-settings-manager requires a kernel CLI invocation'); },
} satisfies NativePortDescriptor;

export default port;
