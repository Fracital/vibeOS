// Browser session actions for the xfce4-panel Action Buttons plugin and the
// panel "Log Out" menu items. Entries, labels and confirmation texts follow
// action_entries[] in plugins/actions/actions.c. The browser has one user and
// no power management, so Switch User, Suspend, Hibernate and Hybrid Sleep are
// reported as unavailable, like upstream hides actions the session refuses.
import { iconUrl } from './types';
import type { DesktopWindow } from './types';
import type { SessionActions, SessionAction } from '../vgtk/platform/types';
import './sessionActions.css';

export interface SessionActionEntry {
	name: string;
	displayName: string;
	question: string;
	status: string;
	icon: string;
	available: boolean;
}

export const sessionActionEntries: readonly SessionActionEntry[] = [
	{ name: 'separator', displayName: 'Separator', question: '', status: '', icon: '', available: true },
	{
		name: 'logout-dialog',
		displayName: 'Log Out',
		question: 'Are you sure you want to log out?',
		status: 'Logging out in %d seconds.',
		icon: 'actions/16/system-log-out.png',
		available: true,
	},
	{
		name: 'logout',
		displayName: 'Log Out...',
		question: '',
		status: '',
		icon: 'actions/16/system-log-out.png',
		available: true,
	},
	{
		name: 'switch-user',
		displayName: 'Switch User',
		question: '',
		status: '',
		icon: 'apps/16/system-users.png',
		available: false,
	},
	{
		name: 'lock-screen',
		displayName: 'Lock Screen',
		question: '',
		status: '',
		icon: 'actions/16/system-lock-screen.png',
		available: true,
	},
	{
		name: 'hibernate',
		displayName: 'Hibernate',
		question: 'Do you want to suspend to disk?',
		status: 'Hibernating computer in %d seconds.',
		icon: 'actions/16/system-shutdown.png',
		available: false,
	},
	{
		name: 'hybrid-sleep',
		displayName: 'Hybrid Sleep',
		question: 'Do you want to hibernate and suspend the system?',
		status: 'Hibernating and Suspending computer in %d seconds.',
		icon: 'actions/16/system-shutdown.png',
		available: false,
	},
	{
		name: 'suspend',
		displayName: 'Suspend',
		question: 'Do you want to suspend to RAM?',
		status: 'Suspending computer in %d seconds.',
		icon: 'actions/16/system-shutdown.png',
		available: false,
	},
	{
		name: 'restart',
		displayName: 'Restart',
		question: 'Are you sure you want to restart?',
		status: 'Restarting computer in %d seconds.',
		icon: 'actions/16/gtk-refresh.png',
		available: true,
	},
	{
		name: 'shutdown',
		displayName: 'Shut Down',
		question: 'Are you sure you want to shut down?',
		status: 'Turning off computer in %d seconds.',
		icon: 'actions/16/system-shutdown.png',
		available: true,
	},
];
export const sessionAction = (name: string): SessionActionEntry | undefined =>
	sessionActionEntries.find((entry) => entry.name === name);

export interface SessionController {
	run(name: string, askConfirmation?: boolean): void;
	showLogoutDialog(): void;
}

// The native shell host installs this bridge only after the opted-in
// session manager is ready. Low-level calls bypass the legacy dispatch,
// so the worker cannot recursively open its own logout dialog.
interface NativeSessionDispatch {
	actions: SessionActions;
	showLogoutDialog(): Promise<void>;
}
let virtualActions: SessionActions | undefined;
let nativeDispatch: NativeSessionDispatch | undefined;

export function getVirtualSessionActions(): SessionActions {
	if (!virtualActions) throw Error('Desktop session controller is not ready');
	return virtualActions;
}

export function installNativeSessionDispatch(dispatch: NativeSessionDispatch): () => void {
	// A native session page that starts again (after a failed start, or a
	// second page in the same tab) can attach before the previous page's
	// cleanup has run. Throwing here aborted the new session on the live site
	// (2026-12-02: "Native session dispatch is already installed"); the newest
	// session page owns the dispatch, and the stale page's disposer below
	// becomes a no-op.
	if (nativeDispatch) console.warn('vibeOS: replacing a stale native session dispatch');
	nativeDispatch = dispatch;
	return () => { if (nativeDispatch === dispatch) nativeDispatch = undefined; };
}

interface SessionOptions {
	root: HTMLElement;
	listWindows(): DesktopWindow[];
	userName: string;
}

const element = <K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className = '',
	text = ''
): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text) node.textContent = text;
	return node;
};
const dialogButton = (label: string, activate: () => void, icon = ''): HTMLButtonElement => {
	const button = element('button', 'vo-session-button');
	button.type = 'button';
	if (icon) {
		const image = element('img');
		image.src = iconUrl(icon);
		image.alt = '';
		button.append(image);
	}
	button.append(element('span', '', label));
	button.addEventListener('click', activate);
	return button;
};

export const createSessionController = (options: SessionOptions): SessionController => {
	let modal: HTMLElement | null = null;
	let inert: HTMLElement[] = [];
	const dismiss = (): void => {
		modal?.remove();
		modal = null;
		for (const node of inert) node.inert = false;
		inert = [];
	};
	// The lock screen, the greeter and the power off screen stand in for a locker or
	// display manager that grabs the keyboard and pointer: everything behind them is
	// inert, so Tab cannot reach the panel or windows and global shortcuts stop.
	const overlay = (className: string, grab = false): HTMLElement => {
		dismiss();
		const layer = element('div', 'vo-session-overlay ' + className);
		layer.setAttribute('role', 'dialog');
		layer.setAttribute('aria-modal', 'true');
		if (grab)
			for (const node of options.root.children)
				if (node instanceof HTMLElement && !node.inert) {
					node.inert = true;
					inert.push(node);
				}
		options.root.append(layer);
		modal = layer;
		return layer;
	};
	// xfce4-session asks every client to quit first. A window that refuses,
	// such as an editor with unsaved changes, cancels the whole request.
	const endSession = (): boolean => {
		for (const win of [...options.listWindows()]) {
			win.close();
			if (win.element.isConnected) {
				win.focus();
				return false;
			}
		}
		return true;
	};
	const clock = (): string =>
		new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(new Date());
	const lockScreen = (): void => {
		const layer = overlay('vo-session-lock', true);
		layer.setAttribute('aria-label', 'Screen locked');
		const time = element('div', 'vo-session-clock', clock());
		const timer = window.setInterval(() => {
			if (!layer.isConnected) window.clearInterval(timer);
			else time.textContent = clock();
		}, 15000);
		const unlock = dialogButton('Unlock', () => {
			window.clearInterval(timer);
			dismiss();
		});
		unlock.classList.add('vo-session-primary');
		layer.append(time, element('p', '', 'Locked by ' + options.userName), unlock);
		unlock.focus();
	};
	// newSession: the session manager ended the session and its clients (the
	// panel and the desktop), so logging in starts a new session, as a display
	// manager would, instead of returning to the emptied desktop.
	const greeter = (newSession: boolean): void => {
		const layer = overlay('vo-session-greeter', true);
		layer.setAttribute('aria-label', 'Log in');
		const login = dialogButton('Log In', newSession ? () => location.reload() : dismiss, 'apps/32/system-users.png');
		login.classList.add('vo-session-primary');
		layer.append(element('h2', '', 'vibeOS'), element('p', '', options.userName), login);
		login.focus();
	};
	const powerOff = (): void => {
		const layer = overlay('vo-session-off', true);
		layer.setAttribute('aria-label', 'Computer turned off');
		const power = dialogButton('Power On', () => location.reload(), 'actions/16/system-shutdown.png');
		layer.append(element('p', '', 'vibeOS has shut down. It is now safe to close this tab.'), power);
		power.focus();
	};
	const invokeVirtual = async (action: SessionAction): Promise<void> => {
		switch (action) {
			case 'logout':
				if (!endSession()) throw Error('Session logout cancelled');
				greeter(nativeDispatch !== undefined);
				return;
			case 'lock':
				lockScreen();
				return;
			case 'restart':
				if (!endSession()) throw Error('Session restart cancelled');
				location.reload();
				return;
			case 'shutdown':
				if (!endSession()) throw Error('Session shutdown cancelled');
				powerOff();
				return;
			default:
				throw Error('Session action unavailable: ' + action);
		}
	};
	virtualActions = {
		async capabilities() {
			return { logout: true, lock: true, restart: true, shutdown: true, suspend: false, hibernate: false, 'switch-user': false };
		},
		invoke: invokeVirtual,
	};
	const reportActionFailure = (error: unknown): void => {
		console.error('Session action failed', error);
	};
	const execute = (name: string): void => {
		if (name === 'logout') {
			showLogoutDialog();
			return;
		}
		const action = name === 'logout-dialog' ? 'logout' : name === 'lock-screen' ? 'lock' : name;
		if (action === 'logout' || action === 'lock' || action === 'restart' || action === 'shutdown') {
			const service = nativeDispatch?.actions;
			void (service ? service.invoke(action) : invokeVirtual(action)).catch(reportActionFailure);
		}
	};

	// actions_plugin_action_confirmation(): a question with a 30 second
	// timeout that runs the action unattended when it expires.
	const confirm = (entry: SessionActionEntry): void => {
		const layer = overlay('vo-session-confirm');
		layer.setAttribute('aria-label', entry.displayName);
		const box = element('div', 'vo-session-box');
		const heading = element('div', 'vo-session-heading');
		const icon = element('img');
		icon.src = iconUrl(entry.icon.replace('/16/', '/32/'));
		icon.alt = '';
		heading.append(icon, element('strong', '', entry.question));
		let left = 30;
		const status = element('p', 'vo-session-status', entry.status.replace('%d', String(left)));
		const timer = window.setInterval(() => {
			left--;
			if (!layer.isConnected) {
				window.clearInterval(timer);
				return;
			}
			status.textContent = entry.status.replace('%d', String(left));
			if (left <= 0) {
				window.clearInterval(timer);
				dismiss();
				execute(entry.name);
			}
		}, 1000);
		const cancel = dialogButton('Cancel', () => {
			window.clearInterval(timer);
			dismiss();
		});
		const accept = dialogButton(
			entry.displayName,
			() => {
				window.clearInterval(timer);
				dismiss();
				execute(entry.name);
			},
			entry.icon
		);
		accept.classList.add('vo-session-primary');
		const buttons = element('div', 'vo-session-buttons');
		buttons.append(cancel, accept);
		box.append(heading, status, buttons);
		layer.append(box);
		layer.addEventListener('keydown', (event) => {
			if (event.key !== 'Escape') return;
			event.stopPropagation();
			window.clearInterval(timer);
			dismiss();
		});
		accept.focus();
	};
	// The xfce4-session logout dialog that the panel's Log Out item opens.
	const showLogoutDialog = (): void => {
		if (nativeDispatch) {
			void nativeDispatch.showLogoutDialog().catch(reportActionFailure);
			return;
		}
		const layer = overlay('vo-session-confirm');
		layer.setAttribute('aria-label', 'Log out ' + options.userName);
		const box = element('div', 'vo-session-box vo-session-logout');
		box.append(element('strong', 'vo-session-title', 'Log out ' + options.userName));
		const buttons = element('div', 'vo-session-choices');
		for (const name of ['logout-dialog', 'restart', 'shutdown', 'lock-screen']) {
			const entry = sessionAction(name)!;
			const choice = dialogButton(
				entry.displayName,
				() => {
					dismiss();
					execute(name);
				},
				entry.icon.replace('/16/', '/32/')
			);
			choice.dataset.action = name;
			buttons.append(choice);
		}
		const cancel = dialogButton('Cancel', dismiss);
		const footer = element('div', 'vo-session-buttons');
		footer.append(cancel);
		box.append(buttons, footer);
		layer.append(box);
		layer.addEventListener('keydown', (event) => {
			if (event.key !== 'Escape') return;
			event.stopPropagation();
			dismiss();
		});
		cancel.focus();
	};
	return {
		run(name, askConfirmation = true) {
			const entry = sessionAction(name);
			if (!entry?.available || name === 'separator') return;
			if (askConfirmation && entry.question) confirm(entry);
			else execute(name);
		},
		showLogoutDialog,
	};
};
