// xfdesktop 4.21.1, settings/main.c and xfdesktop-settings.h, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later.
// The settings process between gtk_window_present and gtk_main_quit: the
// signal handlers of the dialog's widgets, which reach this worker as view
// messages. All guest file system and xfconf access stays here.
import type { CloneValue, ProgramMessage } from '../../vgtk';
import { listGuestDirectory, type PlatformServices, type XfconfChannel, type XfconfValue } from '../../vgtk/platform';
import { SettingsBindings } from './bindings';
import { BackgroundSettings, cb_xfdesktop_chk_cycle_backdrop_toggled, cb_combo_backdrop_cycle_period_change, cb_xfdesktop_combo_image_style_changed, cb_xfdesktop_combo_color_changed } from './xfdesktop-background-settings';
import { xfdesktop_menu_settings_init } from './xfdesktop-menu-settings';
import { xfdesktop_icon_settings_init, cb_xfdesktop_spin_icon_size_changed, cb_xfdesktop_icon_orientation_changed, type IconSizeTimer, type ArrangeIconsDialog } from './xfdesktop-icon-settings';
import { xfdesktop_file_icon_settings_init, cb_special_icon_toggled, type SpecialIconRow } from './xfdesktop-file-icon-settings';
import { XfdesktopKeyboardShortcuts } from './xfdesktop-keyboard-shortcuts';
import { xfdesktop_keyboard_shortcut_settings_init } from './xfdesktop-keyboard-shortcuts-settings';
import { xfce_shortcuts_editor_validate_shortcut, xfce_shortcuts_editor_shortcut_clear_clicked, xfce_shortcuts_editor_shortcut_reset_clicked, type ShortcutEditResult } from './xfce-shortcuts-editor';
import { xfdesktop_settings_response, GTK_RESPONSE_HELP } from './main';
import { showHelpWithVersion, type HelpHost, type XfceMessageDialogSpec } from '../libxfce4ui/xfce-dialogs';

export interface SettingsProcess {
	services: PlatformServices;
	pid: number;
	// g_get_prgname: basename of argv[0], or the value of --name.
	prgname: string;
	debug: boolean;
	stdout(text: string): void;
	stderr(text: string): void;
	send(type: string, payload?: CloneValue): void;
}

const GTK_RESPONSE_CLOSE = -7;
const GTK_RESPONSE_YES = -8;
const GTK_RESPONSE_NO = -9;
const GTK_RESPONSE_ACCEPT = -3;
const GTK_RESPONSE_DELETE_EVENT = -4;

// VERSION_SHORT of the wasm build; xfce_dialog_show_help_with_version passes
// it as the help URI's version.
const VERSION_SHORT = '4.21';

// One xfce_message_dialog_new_valist button: XFCE_BUTTON_TYPE_MIXED with an
// icon, or a stock (label only) button.
export interface MessageDialogButton { stock_id?: string; label: string; response: number; iconUrl?: string }
export interface MessageDialogSpec {
	id: number;
	// NULL parent: the dialog is the process's only window.
	parent: boolean;
	title: string | null;
	icon: string;
	iconUrl?: string;
	primary: string;
	secondary: string | null;
	buttons: MessageDialogButton[];
}

// GLib's default log writer for a warning, without color.
export function g_warning_text(prgname: string, pid: number, domain: string, message: string, now = new Date()): string {
	const pad = (n: number, w = 2) => String(n).padStart(w, '0');
	const time = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3);
	return '\n(' + prgname + ':' + pid + '): ' + domain + '-WARNING **: ' + time + ': ' + message + '\n';
}

// common/xfdesktop-common.c xfdesktop_debug: XF_DEBUG prints to stdout.
export const xf_debug_text = (file: string, line: number, func: string, message: string) => 'DBG[' + file + ':' + line + '] ' + func + '(): ' + message + '\n';

// GLib's default log writer for a message or critical line (no color), the
// HelpHost.log output of xfce_dialog_show_help_uri's g_message and a
// libxfce4ui g_critical.
export function g_log_text(prgname: string, pid: number, level: 'message' | 'critical', domain: string, message: string, now = new Date()): string {
	const pad = (n: number, w = 2) => String(n).padStart(w, '0');
	const time = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3);
	const tag = level === 'critical' ? domain + '-CRITICAL **' : domain + '-Message';
	return '\n(' + prgname + ':' + pid + '): ' + tag + ': ' + time + ': ' + message + '\n';
}

// GTK_ICON_SIZE_DIALOG (48) for the dialog image, GTK_ICON_SIZE_BUTTON (16)
// for a mixed button's icon (xfce-dialogs.view.ts).
function specIcons(spec: XfceMessageDialogSpec): {name: string; size: number}[] {
	const list = spec.icon !== undefined ? [{name: spec.icon, size: 48}] : [];
	for (const button of spec.buttons) if (button.type === 'mixed' && button.icon) list.push({name: button.icon, size: 16});
	return list;
}

// gtk_dialog_run on xfce_message_dialog windows: the worker waits for the
// view's response. Messages keep flowing while a dialog is up, as the
// nested main loop dispatches them.
class DialogHost {
	private next = 1;
	private readonly pending = new Map<number, (response: number) => void>();
	constructor(private readonly proc: SettingsProcess) {}
	async run(spec: Omit<MessageDialogSpec, 'id'>): Promise<number> {
		const id = this.next++;
		const icons = this.proc.services.icons;
		const url = async (name: string, size: number) => { try { return (await icons.lookup(name, size))?.url; } catch { return undefined; } };
		// GTK_ICON_SIZE_DIALOG is 48 px, GTK_ICON_SIZE_BUTTON 16 px.
		const iconUrl = await url(spec.icon, 48);
		const buttons = await Promise.all(spec.buttons.map(async b => ({...b, ...(b.stock_id ? {iconUrl: await url(b.stock_id, 16)} : {})})));
		const response = new Promise<number>(resolve => this.pending.set(id, resolve));
		this.proc.send('message-dialog', {...spec, id, iconUrl, buttons} as unknown as CloneValue);
		return response;
	}
	response(id: number, response: number): void {
		const resolve = this.pending.get(id);
		this.pending.delete(id);
		resolve?.(response);
	}
	dispose(): void {
		for (const resolve of this.pending.values()) resolve(GTK_RESPONSE_DELETE_EVENT);
		this.pending.clear();
	}
}

// The 'xfce-dialog' round trip for the shared xfce_message_dialog_new dialogs
// (the Read the manual question with its check button, and the help error),
// built in the view by xfce-dialogs.view.ts. Separate from DialogHost, which
// carries the port's own MessageDialogSpec dialogs; the shared spec renders
// the check button and the YES/NO buttons the help flow needs. The view
// answers with 'xfce-dialog-toggled' per check toggle and one
// 'xfce-dialog-response'.
class XfceDialogBridge {
	private next = 1;
	private readonly pending = new Map<number, {resolve: (response: number) => void; toggled?: (active: boolean) => void}>();
	constructor(private readonly proc: SettingsProcess) {}
	async run(spec: XfceMessageDialogSpec, toggled?: (active: boolean) => void): Promise<number> {
		const lookup = this.proc.services.icons;
		const icons: Record<string, string> = {};
		for (const {name, size} of specIcons(spec)) {
			try { const icon = await lookup.lookup(name, size); if (icon?.url) icons[name + '@' + size] = icon.url; }
			catch { /* the image stays empty */ }
		}
		const id = this.next++;
		return new Promise(resolve => {
			this.pending.set(id, {resolve, toggled});
			this.proc.send('xfce-dialog', {id, spec, icons} as unknown as CloneValue);
		});
	}
	toggled(id: number, active: boolean): void { this.pending.get(id)?.toggled?.(active); }
	response(id: number, response: number): void {
		const pending = this.pending.get(id);
		this.pending.delete(id);
		pending?.resolve(response);
	}
	dispose(): void {
		for (const id of [...this.pending.keys()]) this.response(id, GTK_RESPONSE_DELETE_EVENT);
	}
}

export class XfdesktopSettingsWorker {
	readonly channel: XfconfChannel;
	readonly bindings: SettingsBindings;
	private background?: BackgroundSettings;
	private accelerators?: XfdesktopKeyboardShortcuts;
	private tree: SpecialIconRow[] = [];
	private readonly iconTimer: IconSizeTimer = {value: 48};
	private readonly dialogs: DialogHost;
	private readonly xfceDialogs: XfceDialogBridge;
	private readonly helpHost: HelpHost;
	private window_size?: {width: number; height: number};
	private orientation_connected = false;
	private orientation?: number;
	private orientation_queue: Promise<void> = Promise.resolve();
	private dead = false;
	onQuit?: () => void;

	constructor(private readonly proc: SettingsProcess) {
		this.channel = proc.services.xfconf.channel('xfce4-desktop');
		this.dialogs = new DialogHost(proc);
		this.xfceDialogs = new XfceDialogBridge(proc);
		this.helpHost = this.make_help_host();
		this.bindings = new SettingsBindings(this.channel, (widget, property, value) => this.setting(widget, property, value),
			message => proc.stderr(g_warning_text(proc.prgname, proc.pid, 'xfconf', message)));
	}

	// The HelpHost of xfce_dialog_show_help_with_version on the guest services:
	// help.rc through fs, xfce-open through the launcher, and the question and
	// error dialogs through the xfce-dialog bridge.
	private make_help_host(): HelpHost {
		const {fs, env, launcher} = this.proc.services;
		const missing = (error: unknown) => /ENOENT|not found|no such file/i.test(String(error));
		return {
			env,
			cwd: env.PWD,
			// XfceRc reads a regular file only
			async readFile(path) {
				try {
					const info = await fs.stat(path);
					if (info.directory) return undefined;
					return new TextDecoder().decode(await fs.readFile(path));
				} catch (error) {
					if (missing(error)) return undefined;
					throw error;
				}
			},
			writeFileAtomic: (path, text) => fs.writeFileAtomic(path, new TextEncoder().encode(text)),
			mkdir: path => fs.mkdir(path, true),
			log: (level, domain, text) => this.proc.stderr(g_log_text(this.proc.prgname, this.proc.pid, level, domain, text)),
			// g_file_test (G_FILE_TEST_IS_EXECUTABLE) && !G_FILE_TEST_IS_DIR
			async isExecutable(path) {
				try { const info = await fs.stat(path); return !info.directory && info.executable === true; }
				catch { return false; }
			},
			async spawn(argv, childEnv) { await launcher.spawn(argv, {env: childEnv}); },
			showUri: uri => launcher.openUri(uri),
			question: (spec, toggled) => this.xfceDialogs.run(spec, toggled),
			message: spec => this.xfceDialogs.run(spec),
		};
	}

	private send(type: string, payload?: unknown): void {
		if (!this.dead) this.proc.send(type, payload as CloneValue);
	}
	private internal_error(error: unknown): void {
		this.proc.stderr(g_warning_text(this.proc.prgname, this.proc.pid, 'xfdesktop-settings', error instanceof Error ? error.message : String(error)));
	}

	// The binding's widget update and the "changed" / "toggled" handlers that
	// follow from it.
	private setting(widget: string, property: string, value: XfconfValue): void {
		this.send('setting', {widget, property, value});
		const background = this.background;
		if (widget === 'combo_orientation' && property === 'active') {
			const previous = this.orientation;
			this.orientation = Number(value);
			// An xfconf change that moves the combo emits "changed" too.
			if (this.orientation_connected && previous !== this.orientation) this.queue_orientation(undefined);
		}
		if (!background || property !== 'active') return;
		if (widget === 'combo_style') cb_xfdesktop_combo_image_style_changed(background);
		else if (widget === 'combo_colors') cb_xfdesktop_combo_color_changed(background);
		else if (widget === 'chk_cycle_backdrop') cb_xfdesktop_chk_cycle_backdrop_toggled(background);
		else if (widget === 'combo_cycle_backdrop_period') cb_combo_backdrop_cycle_period_change(background);
	}

	private readonly arrange_dialog: ArrangeIconsDialog = {
		// xfce_dialog_confirm
		xfce_dialog_confirm: async (stock_id, confirm_label, secondary_text, primary_text) => {
			const response = await this.dialogs.run({parent: true, title: null, icon: 'dialog-question', primary: primary_text, secondary: secondary_text,
				buttons: [{label: 'Cancel', response: GTK_RESPONSE_NO}, {stock_id, label: confirm_label, response: GTK_RESPONSE_YES}]});
			return response === GTK_RESPONSE_YES;
		},
		xfce_message_dialog: (title, icon_stock_id, primary_text, secondary_text, buttons) =>
			this.dialogs.run({parent: true, title, icon: icon_stock_id, primary: primary_text, secondary: secondary_text, buttons}),
	};

	// combo_orientation "changed", then (for a user change) notify::active,
	// which writes /desktop-icons/gravity after the dialog has closed.
	private queue_orientation(write: number | undefined): void {
		this.orientation_queue = this.orientation_queue.then(async () => {
			await cb_xfdesktop_icon_orientation_changed(this.proc.services.launcher, this.arrange_dialog);
			if (write !== undefined && !this.dead) await this.bindings.change('combo_orientation', 'active', write);
		}).catch(error => this.internal_error(error));
	}

	// xfconf_init
	async xfconf_init(): Promise<string | null> {
		try {
			await this.channel.prefetch('/');
			return null;
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	}

	// main.c 129-134
	async xfconf_unavailable_dialog(message: string): Promise<number> {
		return this.dialogs.run({parent: false, title: 'Desktop Settings', icon: 'dialog-error', primary: 'Unable to contact settings server', secondary: message,
			buttons: [{stock_id: 'application-exit', label: 'Quit', response: GTK_RESPONSE_ACCEPT}]});
	}
	dispose_dialogs(): void { this.dialogs.dispose(); this.xfceDialogs.dispose(); }

	// main.c 148-158: xfdesktop_keyboard_shortcuts_init, main's own
	// accel_map_changed handler, then xfdesktop_debug_set.
	async keyboard_shortcuts_init(): Promise<void> {
		const {fs, env} = this.proc.services;
		this.accelerators = new XfdesktopKeyboardShortcuts(fs, env, this.proc.prgname);
		await this.accelerators.xfdesktop_keyboard_shortcuts_init();
		const accelerators = this.accelerators;
		// accel_map_changed in main.c
		accelerators.accel_map.connect_changed(() => void accelerators.xfdesktop_keyboard_shortcuts_save().catch(error => this.internal_error(error)));
		if (this.proc.debug) this.proc.stdout(xf_debug_text('../src/xfdesktop-37729c47/common/xfdesktop-common.c', 421, 'xfdesktop_debug_set', 'debugging enabled'));
	}

	// main.c 195-201
	async init(): Promise<void> {
		const {services} = this.proc;
		const icons: Record<string, string> = {};
		// The editor row buttons and infobar at GTK_ICON_SIZE_BUTTON (16);
		// dialog-warning is the conflict warning's GTK_ICON_SIZE_DIALOG (48)
		// image (xfce_dialog_show_warning). Keyed by name; the view's
		// iconSource ignores the size.
		const iconSpecs: [string, number][] = [['edit-clear', 16], ['edit-undo', 16], ['help-browser', 16], ['window-close-symbolic', 16], ['info', 16], ['dialog-warning', 48]];
		for (const [name, size] of iconSpecs) {
			try {
				const icon = await services.icons.lookup(name, size);
				if (icon) icons[name] = icon.url;
			} catch { /* missing theme icon: the image stays empty */ }
		}
		this.send('icons', icons);
		this.background = new BackgroundSettings(this.bindings, services, {pid: this.proc.pid, title: 'Desktop'}, snapshot => this.send('background', snapshot), error => this.internal_error(error),
			(primary, secondary) => void this.dialogs.run({parent: true, title: null, icon: 'dialog-error', primary, secondary,
				buttons: [{stock_id: 'window-close-symbolic', label: 'Close', response: GTK_RESPONSE_CLOSE}]}));
		await this.background.xfdesktop_background_settings_init();
		await xfdesktop_menu_settings_init(this.bindings);
		await xfdesktop_icon_settings_init(this.bindings, this.iconTimer, error => this.internal_error(error));
		this.orientation_connected = true;
		this.tree = await xfdesktop_file_icon_settings_init(this.bindings, services.icons);
		this.send('special-icons', this.tree);
		this.send('shortcuts', {sections: xfdesktop_keyboard_shortcut_settings_init(this.accelerators!), icons});
	}

	private shortcut_result(path: string, result: ShortcutEditResult): void {
		if (result.kind === 'in-use') this.send('shortcut-result', {path, conflict: result.command});
		else if (result.kind === 'rejected') this.send('shortcut-result', {path, rejected: true});
		else if (result.kind === 'accepted') this.send('shortcut-result', {path});
		if (result.kind === 'accepted' || result.kind === 'changed') this.send('shortcut-label', {path, accelerator: result.accelerator});
	}

	// gdk_window_get_state for the dialog's toplevel: the WM's state of
	// this process's window titled "Desktop".
	private window_state(): {maximized: boolean; fullscreen: boolean} {
		const {windows, windowState} = this.proc.services;
		const window = windows.list().find(w => w.pid === this.proc.pid && w.title === 'Desktop');
		if (!window) return {maximized: false, fullscreen: false};
		const state = windowState?.get(window.id);
		return {maximized: state?.maximized ?? window.maximized, fullscreen: state?.fullscreen ?? false};
	}

	// xfdesktop_settings_response
	async xfdesktop_settings_response_handler(response_id: number): Promise<void> {
		if (response_id === GTK_RESPONSE_HELP) {
			// xfce_dialog_show_help_with_version (dialog, "xfdesktop", "start",
			// NULL, VERSION_SHORT). The C returns at once and handles the answer
			// from the main loop, so this does not block the message queue. The
			// program never calls g_set_application_name, so the application
			// name is the prgname and the question uses the generic primary text.
			void showHelpWithVersion(this.helpHost, {component: 'xfdesktop', page: 'start', version: VERSION_SHORT,
				applicationName: this.proc.prgname, prgname: this.proc.prgname, parent: true}).catch(error => this.internal_error(error));
			return;
		}
		if (this.window_size) await xfdesktop_settings_response(this.channel, {...this.window_size, ...this.window_state()});
		this.onQuit?.();
	}

	private queue: Promise<void> = Promise.resolve();
	// Handlers run in message order. A handler that opens a modal dialog
	// does not wait for it here, and dialog responses bypass the queue, so
	// the response arrives while the dialog runs, as in gtk_dialog_run's
	// nested main loop.
	receive(message: ProgramMessage): void {
		if (this.dead) return;
		// Dialog answers and toggles bypass the queue so they arrive while a
		// dialog's run awaits them, as gtk_dialog_run's nested main loop does.
		if (message.type === 'dialog-response' || message.type === 'configure' || message.type === 'xfce-dialog-toggled' || message.type === 'xfce-dialog-response') {
			void this.dispatch(message).catch(error => this.internal_error(error));
			return;
		}
		this.queue = this.queue.then(() => this.dead ? undefined : this.dispatch(message)).catch(error => this.internal_error(error));
	}

	private async dispatch(message: ProgramMessage): Promise<void> {
		const {services} = this.proc;
		switch (message.type) {
			case 'dialog-response': {
				const {id, response} = message.payload as {id: number; response: number};
				this.dialogs.response(id, response);
				break;
			}
			case 'xfce-dialog-toggled': {
				const {id, active} = message.payload as {id: number; active: boolean};
				this.xfceDialogs.toggled(id, active);
				break;
			}
			case 'xfce-dialog-response': {
				const {id, response} = message.payload as {id: number; response: number};
				this.xfceDialogs.response(id, response);
				break;
			}
			// libxfce4kbd-private g_warning from the view's capture dialog
			// (xfce_shortcut_dialog_run "Could not grab the keyboard.").
			case 'warn': {
				const {domain, message: text} = message.payload as {domain: string; message: string};
				this.proc.stderr(g_warning_text(this.proc.prgname, this.proc.pid, domain, text));
				break;
			}
			case 'configure': {
				// configure-event: gtk_window_get_size reports the last one.
				const {width, height} = message.payload as {width: number; height: number};
				if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) this.window_size = {width: Math.round(width), height: Math.round(height)};
				break;
			}
			case 'response': await this.xfdesktop_settings_response_handler(Number(message.payload)); break;
			case 'setting': {
				const {widget, property, value} = message.payload as {widget: string; property: string; value: XfconfValue};
				if (widget === 'chk_apply_to_all' && typeof value === 'boolean') { await this.background?.apply_to_all(value); break; }
				if (widget === 'spin_icon_size' && typeof value === 'number') { cb_xfdesktop_spin_icon_size_changed(this.bindings, this.iconTimer, value, error => this.internal_error(error)); break; }
				if (widget === 'combo_orientation' && property === 'active' && typeof value === 'number') {
					this.orientation = value;
					this.queue_orientation(value);
					break;
				}
				await this.bindings.change(widget, property, value);
				break;
			}
			case 'folder': await this.background?.cb_folder_selection_changed(String(message.payload)); break;
			case 'folder-list': {
				const {path, generation} = message.payload as {path: string; generation: number};
				try { this.send('folder-list', {path, generation, entries: await listGuestDirectory(services.fs, path, {foldersOnly: true})}); }
				catch { this.send('folder-list', {path, generation, entries: []}); }
				break;
			}
			case 'image': await this.background?.select(String(message.payload)); break;
			case 'folder-apply': await this.background?.cb_folder_apply_clicked(); break;
			case 'special-toggle': await cb_special_icon_toggled(this.channel, this.tree, message.payload as number[]); this.send('special-icons', this.tree); break;
			case 'shortcut-edit': {
				const {path, shortcut} = message.payload as {path: string; shortcut: string};
				this.shortcut_result(path, xfce_shortcuts_editor_validate_shortcut(this.accelerators!, path, shortcut));
				break;
			}
			case 'shortcut-clear': { const path = String(message.payload); this.shortcut_result(path, xfce_shortcuts_editor_shortcut_clear_clicked(this.accelerators!, path)); break; }
			case 'shortcut-reset': { const path = String(message.payload); this.shortcut_result(path, xfce_shortcuts_editor_shortcut_reset_clicked(this.accelerators!, path)); break; }
		}
	}

	// main.c 205-212, after gtk_main returns.
	async shutdown(): Promise<void> {
		if (this.dead) return;
		this.dead = true;
		this.dialogs.dispose();
		this.xfceDialogs.dispose();
		if (this.iconTimer.timer !== undefined) clearTimeout(this.iconTimer.timer);
		await this.queue;
		await this.orientation_queue;
		await this.accelerators?.xfdesktop_keyboard_shortcuts_shutdown();
		await this.background?.xfdesktop_background_settings_destroy();
		this.bindings.dispose();
	}
}
