// Native apps: upstream GTK 3.24.53, broadwayd and XFCE programs compiled to
// wasm32 (see docs/NATIVE_INTEGRATION.md). Each runtime is staged from its
// .parity build into /native/<id>/ by tooling/stage-native.mjs. A vibeOS window
// hosts the runtime's page in a same-origin iframe: broadwayd.wasm and
// broadway.js (and for XFCE the D-Bus bus and xfconfd) on the frame's page,
// every program in its own Web Worker. The vibeOS window manager owns the
// outer window; broadwayd only manages the GTK toplevels inside the frame.
import type { DesktopAPI, DesktopWindow } from './types';
import './nativeGtk.css';

export const nativeGtkBase = '/native/broadway/';
export const nativeGtkIcon = 'apps/16/cs-windows.png';
export const nativePanelIcon = 'categories/16/xfce-system-settings.png';
export const nativeSessionIcon = 'actions/16/xfsm-logout.png';
export const nativeDesktopIcon = 'places/16/user-desktop.png';
export const nativeXfdesktopIcon = 'apps/16/preferences-desktop-wallpaper.png';
export const nativeSettingsIcon = 'categories/16/preferences-desktop.png';
export const nativeThunarIcon = 'apps/16/system-file-manager.png';
export const nativeMousepadIcon = 'apps/16/accessories-text-editor.png';
export const nativeAppfinderIcon = 'actions/16/system-search.png';
export const nativeNotifydIcon = 'apps/16/cs-notifications.png';
export const nativeTerminalIcon = 'apps/16/utilities-terminal.png';
const pollMs = 250;
const isolationMessage = 'The native runtime needs a cross-origin isolated page (COOP same-origin, COEP).';

type NativeState = 'loading' | 'running' | 'exited' | 'missing' | 'error';

interface NativeManifest {
	version: number;
	runtime: string;
	entry: string;
}

interface NativeProcess {
	name?: string;
	worker?: Worker;
	exited?: boolean;
	status?: number;
}

// proc-kernel.mjs: every program of the runtime is one process in a worker
interface NativeKernel {
	procs?: Map<number, NativeProcess>;
}

// the globals the runtime pages define in the frame: broadway-split.js and
// broadway-socket.js (all runtimes), xfce-panel-page.js, session-page.mjs,
// desktop-page.mjs (the combined desktop) and xfdesktop-page.js (also
// vibeosDesktop, without a kernel). The XFCE applications run in the shared
// session instead (src/dom/nativeSession.ts).
interface NativeFrame extends Window {
	vibeosGtkLog?: string[];
	vibeosClients?: Map<string, { worker: Worker; retry: number }>;
	vibeosSession?: {
		pid: number;
		done: { status?: number; error?: string } | null;
		logout?: (args?: string[]) => number;
		kernel?: NativeKernel;
	};
	vibeosPanel?: {
		processes?: { panel?: number };
		kernel?: NativeKernel;
	};
	vibeosDesktop?: {
		pid?: number;
		done?: { status?: number; error?: string } | null;
		kernel?: NativeKernel;
	};
}

interface NativeAction {
	label: string;
	title: string;
	// whether the button is enabled for the running runtime
	enabled: (frame: NativeFrame) => boolean;
	run: (frame: NativeFrame) => void;
}

export interface NativeAppSpec {
	title: string;
	appId: string;
	icon: string;
	// the staged runtime directory, its manifest runtime and entry page
	base: string;
	runtime: string;
	entry: string;
	query?: string;
	frameTitle: string;
	width: number;
	height: number;
	minWidth: number;
	minHeight: number;
	// the build document named by the "not built" message
	docs: string;
	starting: string;
	// host log lines (window.vibeosGtkLog in the frame)
	ready: RegExp;
	// the main program ended: a log line, or a check of the frame's state
	exited?: RegExp;
	exitedText?: (match: RegExpExecArray) => string;
	ended?: (frame: NativeFrame) => string | null;
	restartLabel?: string;
	// a toolbar above the display, with a status line and buttons
	actions?: NativeAction[];
	describe?: (frame: NativeFrame) => string;
	// runs once each time the runtime reports ready
	onReady?: (frame: NativeFrame) => void;
}

// a failure reported by the vibeOS hosts, never by a GTK program's own output
const failure = /^(vibeos-host|vibeos-panel|vibeos-desktop|session-page|desktop-page|vibeos-gtk\[[^\]]*\]): FAIL\b/;

const readManifest = async (spec: NativeAppSpec, signal: AbortSignal): Promise<NativeManifest | null> => {
	const response = await fetch(`${spec.base}manifest.json`, { cache: 'no-cache', signal });
	// the SPA fallback answers unknown paths with index.html, so check the type
	if (!response.ok || !(response.headers.get('content-type') ?? '').includes('json')) return null;
	const value: unknown = await response.json().catch(() => null);
	if (typeof value !== 'object' || value == null) return null;
	const manifest = value as Partial<NativeManifest>;
	if (manifest.version !== 1 || manifest.runtime !== spec.runtime || manifest.entry !== spec.entry) return null;
	return manifest as NativeManifest;
};

// terminating a worker also ends its pthread workers and frees its shared
// linear memory; the frame's own modules (broadwayd, the bus, xfconfd) and
// their pthreads go with the frame document
const stopFrameWorkers = (child: NativeFrame | null) => {
	try {
		child?.vibeosClients?.forEach((e) => {
			if (e.retry) child.clearTimeout(e.retry);
			e.worker.terminate();
		});
		child?.vibeosClients?.clear();
		for (const page of [child?.vibeosSession, child?.vibeosPanel, child?.vibeosDesktop]) {
			page?.kernel?.procs?.forEach((e) => e.worker?.terminate());
		}
	} catch {
		// the frame may already be navigating away
	}
};

export const nativeGtkApp: NativeAppSpec = {
	title: 'GTK (native)',
	appId: 'native-gtk',
	icon: nativeGtkIcon,
	base: nativeGtkBase,
	runtime: 'broadway-split',
	entry: 'split.html',
	query: '?apps=gtk:12:12',
	frameTitle: 'GTK Broadway display',
	width: 560,
	height: 420,
	minWidth: 320,
	minHeight: 240,
	docs: 'docs/XFCE_BROADWAY_BROWSER.md',
	starting: 'Starting the native GTK runtime...',
	ready: /^vibeos-gtk\[[^\]]+\]: ready /,
	exited: /^vibeos-host: client .+ exited$/,
	exitedText: () => 'The GTK application exited.',
};

// upstream xfce4-panel with its default layout as the first process of the
// runtime's process kernel (what it launches becomes another process),
// xfconfd keeping changes in IndexedDB, and a GTK window from another worker
// for the tasklist
export const nativePanelApp: NativeAppSpec = {
	title: 'Xfce Panel (native)',
	appId: 'native-xfce-panel',
	icon: nativePanelIcon,
	base: '/native/xfce-panel/',
	runtime: 'xfce-panel',
	entry: 'index.html',
	frameTitle: 'xfce4-panel on a GTK Broadway display',
	width: 900,
	height: 560,
	minWidth: 480,
	minHeight: 320,
	docs: 'docs/XFCE_PANEL_WASM.md',
	starting: 'Starting the D-Bus session bus, xfconfd and xfce4-panel...',
	ready: /^vibeos-host: client xfce4-panel(\[\d+\])? stream 0 connected /,
	ended: (frame) => {
		const panel = frame.vibeosPanel;
		const pid = panel?.processes?.panel;
		const proc = pid == null ? undefined : panel?.kernel?.procs?.get(pid);
		return proc?.exited ? `xfce4-panel exited (wait status ${proc.status ?? 0}).` : null;
	},
};

const sessionRunning = (frame: NativeFrame) => {
	const session = frame.vibeosSession;
	return session != null && session.pid > 0 && session.done == null;
};

// upstream xfce4-session with the minimal vibeOS session (one XSMP client);
// Log Out runs upstream xfce4-session-logout, which asks the session manager
// over D-Bus, and xfce4-session shows its own logout dialog
export const nativeSessionApp: NativeAppSpec = {
	title: 'Xfce Session (native)',
	appId: 'native-xfce-session',
	icon: nativeSessionIcon,
	base: '/native/xfce-session/',
	runtime: 'xfce-session',
	entry: 'session.html',
	frameTitle: 'xfce4-session on a GTK Broadway display',
	width: 640,
	height: 460,
	minWidth: 420,
	minHeight: 300,
	docs: 'docs/XFCE_SESSION_WASM.md',
	starting: 'Starting the D-Bus session bus, xfconfd and xfce4-session...',
	ready: /^session-page: started xfce4-session as pid \d+$/,
	exited: /^session-page: xfce4-session exited with wait status (\d+)$/,
	exitedText: (match) =>
		match[1] === '0'
			? 'The session ended: xfce4-session logged out and exited with status 0.'
			: `xfce4-session ended with wait status ${match[1]}.`,
	restartLabel: 'Start a new session',
	actions: [
		{
			label: 'Log Out...',
			title: 'Run xfce4-session-logout',
			enabled: sessionRunning,
			run: (frame) => frame.vibeosSession?.logout?.(),
		},
	],
	describe: (frame) => {
		const session = frame.vibeosSession;
		if (session == null || session.pid === 0) return 'Starting xfce4-session...';
		if (session.done != null) return 'xfce4-session has exited.';
		return `xfce4-session is running as pid ${session.pid}.`;
	},
};

// the combined native desktop: upstream xfce4-session is the first process
// and starts upstream xfce4-panel as its session client; the panel's Log Out
// action runs xfce4-session-logout, and the session ends with its dialog
export const nativeDesktopApp: NativeAppSpec = {
	title: 'Xfce Desktop (native)',
	appId: 'native-xfce-desktop',
	icon: nativeDesktopIcon,
	base: '/native/xfce-desktop/',
	runtime: 'xfce-desktop',
	entry: 'desktop.html',
	frameTitle: 'xfce4-session and xfce4-panel on a GTK Broadway display',
	width: 900,
	height: 560,
	minWidth: 480,
	minHeight: 320,
	docs: 'docs/XFCE_NATIVE_DESKTOP.md',
	starting: 'Starting the D-Bus session bus, xfconfd, xfce4-session and xfce4-panel...',
	ready: /^vibeos-host: client xfce4-panel(\[\d+\])? stream 0 connected /,
	exited: /^desktop-page: xfce4-session exited with wait status (\d+)$/,
	exitedText: (match) =>
		match[1] === '0'
			? 'The session ended: xfce4-session logged out and exited with status 0.'
			: `xfce4-session ended with wait status ${match[1]}.`,
	restartLabel: 'Start a new session',
	describe: (frame) => {
		const desktop = frame.vibeosDesktop;
		if (desktop == null || !desktop.pid) return 'Starting xfce4-session...';
		if (desktop.done != null) return 'xfce4-session has exited.';
		return `xfce4-session is running as pid ${desktop.pid}, with xfce4-panel as its client.`;
	},
};

// upstream xfdesktop: the backdrop from xfconf and the file icon view, the
// DESKTOP type window covering the Broadway screen; settings persist in
// IndexedDB like the panel's
export const nativeXfdesktopApp: NativeAppSpec = {
	title: 'xfdesktop (native)',
	appId: 'native-xfdesktop',
	icon: nativeXfdesktopIcon,
	base: '/native/xfdesktop/',
	runtime: 'xfdesktop',
	entry: 'index.html',
	query: '?demo=0',
	frameTitle: 'xfdesktop on a GTK Broadway display',
	width: 900,
	height: 560,
	minWidth: 480,
	minHeight: 320,
	docs: 'docs/XFDESKTOP_WASM.md',
	starting: 'Starting the D-Bus session bus, xfconfd and xfdesktop...',
	ready: /^vibeos-host: client xfdesktop(\[\d+\])? stream 0 connected /,
	exited: /^vibeos-host: client xfdesktop(\[\d+\])? exited$/,
	exitedText: () => 'xfdesktop exited.',
};

export function openNativeApp(api: DesktopAPI, spec: NativeAppSpec): DesktopWindow {
	return api.openWindow({
		title: spec.title,
		appId: spec.appId,
		icon: spec.icon,
		width: spec.width,
		height: spec.height,
		minWidth: spec.minWidth,
		minHeight: spec.minHeight,
		render(win) {
			const content = win.content;
			content.classList.add('vo-native-gtk');
			content.dataset.nativeRuntime = spec.runtime;
			const status = document.createElement('div');
			status.className = 'vo-native-gtk-status';
			const message = document.createElement('p');
			const restart = document.createElement('button');
			restart.type = 'button';
			restart.className = 'button';
			restart.textContent = spec.restartLabel ?? 'Restart';
			restart.hidden = true;
			status.append(message, restart);
			content.append(status);
			const iframe = document.createElement('iframe');
			iframe.className = 'vo-native-gtk-frame';
			iframe.title = spec.frameTitle;
			// same origin on purpose: SharedArrayBuffer needs a cross-origin isolated
			// frame, and an opaque sandbox origin is never isolated
			iframe.allow = 'cross-origin-isolated';
			const toolbar = document.createElement('div');
			toolbar.className = 'vo-native-gtk-toolbar';
			const toolbarText = document.createElement('span');
			toolbar.append(toolbarText);
			const actionButtons = (spec.actions ?? []).map((action) => {
				const button = document.createElement('button');
				button.type = 'button';
				button.className = 'button';
				button.textContent = action.label;
				button.title = action.title;
				button.disabled = true;
				button.addEventListener('click', () => {
					const child = frame();
					if (child == null || !action.enabled(child)) return;
					action.run(child);
				});
				toolbar.append(button);
				return { action, button };
			});
			const controller = new AbortController();
			let timer = 0;
			let seen = 0;
			let stale: string[] | undefined;
			let closed = false;
			let state: NativeState = 'loading';

			const setState = (next: NativeState, text = '') => {
				// a program that ends takes its window with it, as on a real
				// desktop: no "exited" page and no Restart button
				if (next === 'exited') {
					state = next;
					content.dataset.nativeState = next;
					// why it ended, and the runtime's log, for whoever listens
					// (the window that would have shown it is gone)
					window.dispatchEvent(
						new CustomEvent('vibeos:native-exit', {
							detail: { appId: spec.appId, title: spec.title, text, log: [...(frame()?.vibeosGtkLog ?? [])] },
						})
					);
					queueMicrotask(() => win.close());
					return;
				}
				state = next;
				content.dataset.nativeState = next;
				message.textContent = text;
				status.hidden = next === 'running';
				restart.hidden = next !== 'error';
			};
			const frame = (): NativeFrame | null => {
				try {
					return iframe.contentWindow as NativeFrame | null;
				} catch {
					return null;
				}
			};
			const stopWorkers = () => stopFrameWorkers(frame());
			const updateToolbar = (child: NativeFrame | null) => {
				if (spec.actions == null && spec.describe == null) return;
				const live = child != null && state === 'running';
				toolbarText.textContent = live && spec.describe ? spec.describe(child) : '';
				actionButtons.forEach((e) => {
					e.button.disabled = !live || !e.action.enabled(child);
				});
			};
			const watch = () => {
				const child = frame();
				const log = child?.vibeosGtkLog;
				// until the restarted page replaces it, the old document's log is stale
				if (child == null || log == null || log === stale) {
					updateToolbar(null);
					return;
				}
				if (!child.crossOriginIsolated) {
					setState('error', isolationMessage);
					return;
				}
				for (; seen < log.length; seen++) {
					const line = log[seen];
					const exited = spec.exited?.exec(line);
					if (spec.ready.test(line)) {
						if (state === 'loading') {
							setState('running');
							spec.onReady?.(child);
						}
						if (win.element.classList.contains('vo-active')) iframe.focus();
					} else if (exited) {
						setState('exited', spec.exitedText?.(exited) ?? 'The program exited.');
					} else if (failure.test(line)) {
						setState('error', line);
					}
				}
				const ended = state === 'running' ? spec.ended?.(child) : null;
				if (ended != null) setState('exited', ended);
				updateToolbar(child);
			};
			const start = () => {
				stale = frame()?.vibeosGtkLog;
				stopWorkers();
				seen = 0;
				setState('loading', spec.starting);
				updateToolbar(null);
				iframe.src = `${spec.base}${spec.entry}${spec.query ?? ''}`;
			};
			restart.addEventListener('click', start);

			setState('loading', 'Checking the native runtime...');
			void (async () => {
				let manifest: NativeManifest | null = null;
				try {
					manifest = await readManifest(spec, controller.signal);
				} catch (error) {
					if (closed) return;
					console.warn(`${spec.title}: manifest check failed`, error);
				}
				if (closed) return;
				if (manifest == null) {
					setState(
						'missing',
						`Native runtime not built. Build it as described in ${spec.docs}, then run npm run dev or npm run build again to stage it.`
					);
					return;
				}
				if (!globalThis.crossOriginIsolated) {
					setState('error', isolationMessage);
					return;
				}
				if (spec.actions != null || spec.describe != null) content.prepend(toolbar, iframe);
				else content.prepend(iframe);
				start();
				timer = window.setInterval(watch, pollMs);
			})();

			return () => {
				closed = true;
				controller.abort();
				window.clearInterval(timer);
				restart.removeEventListener('click', start);
				stopWorkers();
				iframe.remove();
			};
		},
	});
}

export function openNativeGtk(api: DesktopAPI): DesktopWindow {
	return openNativeApp(api, nativeGtkApp);
}
