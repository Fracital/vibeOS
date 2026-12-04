// thunar 4.21.7 c5787ce8, thunar/thunar-session-client.c with
// ENABLE_SESSION_MANAGEMENT, on the JS libxfce4session-client
// (src/xfce/xfdesktop/xfce-session-client.ts).
// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2004-2009 Benedikt Meurer, (c) 2009-2011 Jannis Pohlmann.
//
// The wasm build has session management disabled (meson
// -Dsession-management=disabled, build-thunar-wasm.sh), but the JS
// xfce4-session starts the failsafe session's "Thunar --daemon" and waits
// for it to register: without this client its priority group (and
// xfdesktop's after it) waited the full 8 s STARTUP_TIMEOUT on every boot.
//
// Thunar windows have no window role in this port (thunar_application's
// "Thunar-<time>-<random>" role is not set), so thunar_session_client_add_window
// and _restore find no role, as in C for a window without one, and
// save-state writes a session file with no window groups.
import { XfceSessionClient, XfceSessionClientPriority, type XfceSessionClientServices } from '../xfdesktop/xfce-session-client';
import { XfceResourceType, xfceResourceSaveLocation } from '../xfdesktop/common/xfce-resource';

// DATADIR "/applications/" PACKAGE_NAME ".desktop"
const DESKTOP_FILE = '/usr/share/applications/thunar.desktop';

export interface ThunarSessionApplication {
	// thunar_application_get_windows: only their count matters without roles
	windowCount(): number;
	// thunar_application_quit
	quit(): void | Promise<void>;
}

export class ThunarSessionClient {
	path: string | null = null;
	id: string | null = null;
	private client: XfceSessionClient | null = null;
	private discardOnFinalize = true;
	private constructor(private readonly services: XfceSessionClientServices, private readonly application: ThunarSessionApplication) {}

	// thunar_session_client_new
	static async create(services: XfceSessionClientServices, application: ThunarSessionApplication, sessionId: string | null): Promise<ThunarSessionClient> {
		const sessionClient = new ThunarSessionClient(services, application);
		// thunar_session_client_restore opens one window per saved role;
		// the port saves none (see the file comment)
		await sessionClient.connect(sessionId);
		return sessionClient;
	}

	// thunar_session_client_connect
	private async connect(previousId: string | null): Promise<boolean> {
		const client = await XfceSessionClient.newFull(this.services, 'normal', XfceSessionClientPriority.Default, previousId, null, null, DESKTOP_FILE);
		this.client = client;
		client.connect('save-state', () => this.saveState(client));
		client.connect('quit', () => this.quit(client));

		const connected = await client.connectToSessionManager();
		if (!connected.ok) {
			this.clear();
			return false;
		}

		// remember the returned client id
		this.id = client.getClientId();
		await client.setRestartCommand(['Thunar', '--sm-client-id', this.id ?? '', '--daemon']);

		this.path = await client.getStateFile();
		// verify that we were able to create the path to the file
		if (this.path === null) {
			this.clear();
			return false;
		}

		// try to migrate from the old location, if it exists
		const fs = this.services.fs;
		if (fs && !await exists(fs, this.path)) {
			const oldPath = await xfceResourceSaveLocation({ env: this.services.env, fs }, XfceResourceType.Cache, 'sessions/Thunar-' + this.id, false);
			if (oldPath !== null && await regularOrSymlink(fs, oldPath)) {
				try {
					if (!fs.rename) throw Error('rename unavailable');
					await fs.rename(oldPath, this.path);
				} catch {
					try {
						if (fs.writeFileAtomic) {
							await fs.writeFileAtomic(this.path, await fs.readFile(oldPath));
							await fs.unlink?.(oldPath);
						}
					} catch { /* g_file_get_contents or g_file_set_contents failed */ }
				}
			}
		}
		return true;
	}

	// g_clear_object (&session_client->client): disconnects from the SM
	private clear(): void {
		this.client?.dispose();
		this.client = null;
	}

	// thunar_session_client_quit: the session manager, not the user, ends
	// Thunar, so the session keeps its data
	private quit(client: XfceSessionClient): void {
		if (client !== this.client) return;
		this.discardOnFinalize = false;
		void Promise.resolve(this.application.quit()).catch(console.error);
	}

	// thunar_session_client_save_state. The C handler writes the file
	// before the library answers the save; the guest file system is
	// asynchronous, so the write is started here and finishes after.
	private saveState(client: XfceSessionClient): void {
		if (client !== this.client || this.path === null) return;
		const fs = this.services.fs, path = this.path;
		if (!fs) return;
		// every window is skipped for its missing role: fopen ("w") truncates
		const write = this.application.windowCount() > 0
			? fs.writeFileAtomic?.(path, new Uint8Array())
			// no windows, remove the file
			: fs.unlink?.(path);
		void Promise.resolve(write).catch(() => {});
	}

	// thunar_session_client_finalize: disconnect from the session manager
	async finalize(): Promise<void> {
		const client = this.client;
		this.client = null;
		if (!client) return;
		try {
			if (this.discardOnFinalize) await client.discard();
		} finally {
			client.dispose();
		}
	}
}

type Fs = NonNullable<XfceSessionClientServices['fs']>;
// g_file_test (G_FILE_TEST_EXISTS)
async function exists(fs: Fs, path: string): Promise<boolean> {
	try { await fs.stat(path); return true; } catch { return false; }
}
// g_file_test (G_FILE_TEST_IS_REGULAR | G_FILE_TEST_IS_SYMLINK)
async function regularOrSymlink(fs: Fs, path: string): Promise<boolean> {
	try {
		const info = await (fs.lstat ? fs.lstat(path) : fs.stat(path));
		return info.kind === 'regular' || info.kind === 'symbolic-link' || info.symlink === true || (info.kind === undefined && !info.directory);
	} catch { return false; }
}
