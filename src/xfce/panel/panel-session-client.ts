// xfce4-panel e801d6e2, panel/main.c: XfceSessionClient hooks
// (panel_sm_client_replaced, panel_sm_client_quit, panel_application_logout).
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>. GPL-2.0-or-later.
import type { Bus, Unsubscribe } from '../../vgtk/platform/types.ts';

export type PanelSmRestartStyle = 'if-running' | 'immediately' | 'never';

export const PANEL_SM_PRIORITY = 25;
export const PANEL_SM_DESKTOP_FILE = '/usr/share/applications/xfce4-panel.desktop';
const SESSION_BUS_NAME = 'org.xfce.SessionManager';
const SESSION_BUS_PATH = '/org/xfce/SessionManager';
const SESSION_BUS_INTERFACE = 'org.xfce.Session.Manager';

export interface PanelSessionClientOptions {
	bus?: Pick<Bus, 'call' | 'subscribe'>;
	env?: Readonly<Record<string, string>>;
	clientId?: string | null;
	disabled?: boolean;
	onReplaced?: () => void;
	onQuit?: () => void;
}

/**
 * XfceSessionClient adapter for xfce4-panel.
 * Mirrors panel/main.c: registers with priority 25, restart-style immediately,
 * desktop file /usr/share/applications/xfce4-panel.desktop, and handles
 * replaced (panel_sm_client_replaced) and quit (panel_sm_client_quit).
 */
export class PanelSessionClient {
	restartStyle: PanelSmRestartStyle = 'immediately';
	priority = PANEL_SM_PRIORITY;
	desktopFile = PANEL_SM_DESKTOP_FILE;
	clientId: string | null;
	private connected = false;
	private disposed = false;
	private unsub?: Unsubscribe;
	private readonly bus?: Pick<Bus, 'call' | 'subscribe'>;
	private readonly env: Readonly<Record<string, string>>;
	private readonly disabled: boolean;
	private readonly onReplacedCb?: () => void;
	private readonly onQuitCb?: () => void;

	constructor(options: PanelSessionClientOptions = {}) {
		this.bus = options.bus;
		this.env = options.env ?? {};
		this.clientId = options.clientId ?? null;
		this.disabled = options.disabled === true;
		this.onReplacedCb = options.onReplaced;
		this.onQuitCb = options.onQuit;
	}

	isConnected(): boolean {
		return this.connected && !this.disposed;
	}

	setRestartStyle(style: PanelSmRestartStyle): void {
		this.restartStyle = style;
	}

	setPriority(priority: number): void {
		this.priority = priority;
	}

	setDesktopFile(desktopFile: string): void {
		this.desktopFile = desktopFile;
	}

	// xfce_session_client_connect: connects to session manager when enabled and available.
	// Connection failure is non-fatal (upstream logs a warning and continues).
	async connect(): Promise<boolean> {
		if (this.disabled || this.disposed || !this.bus) return false;
		if (!this.env.SESSION_MANAGER && !this.clientId) {
			// Probe D-Bus session manager state if no SESSION_MANAGER env is set
			try {
				await this.bus.call(SESSION_BUS_NAME, SESSION_BUS_PATH, SESSION_BUS_INTERFACE, 'GetState', '', []);
			} catch {
				return false;
			}
		}
		this.connected = true;
		if (this.bus.subscribe) {
			this.unsub = this.bus.subscribe({
				sender: SESSION_BUS_NAME,
				path: SESSION_BUS_PATH,
				interfaceName: SESSION_BUS_INTERFACE,
			}, signal => {
				if (this.disposed) return;
				if (signal.member === 'ClientReplaced') {
					const targetId = signal.args?.[0];
					if (!this.clientId || !targetId || String(targetId) === this.clientId) {
						this.handleReplaced();
					}
				} else if (signal.member === 'ShutdownCancelled') {
					// Keep panel alive on cancelled shutdown
				} else if (signal.member === 'StateChanged') {
					const nextState = Number(signal.args?.[1] ?? -1);
					// XFSM_MANAGER_SHUTDOWN = 4
					if (nextState === 4) this.handleQuit();
				}
			});
		}
		return true;
	}

	// panel_sm_client_replaced: do not restart if another panel replaced us, then quit
	handleReplaced(): void {
		if (this.disposed) return;
		this.restartStyle = 'never';
		this.onReplacedCb?.();
	}

	// panel_sm_client_quit: session manager requested panel exit
	handleQuit(): void {
		if (this.disposed) return;
		this.onQuitCb?.();
	}

	// xfce_session_client_request_shutdown (used by panel_application_logout)
	async requestShutdown(): Promise<void> {
		if (!this.connected || !this.bus) return;
		await this.bus.call(SESSION_BUS_NAME, SESSION_BUS_PATH, SESSION_BUS_INTERFACE, 'Logout', 'bb', [true, true]);
	}

	dispose(): void {
		this.disposed = true;
		this.connected = false;
		this.unsub?.();
		this.unsub = undefined;
	}
}
