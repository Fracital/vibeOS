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

export class XfdesktopSettingsWorker {
	readonly channel: XfconfChannel;
	readonly bindings: SettingsBindings;
	private background?: BackgroundSettings;
	private accelerators?: XfdesktopKeyboardShortcuts;
	private tree: SpecialIconRow[] = [];
	private readonly iconTimer: IconSizeTimer = {value: 48};
	private readonly dialogs: DialogHost;
	private window_size?: {width: number; height: number};
	private orientation_connected = false;
	private orientation?: number;
	private orientation_queue: Promise<void> = Promise.resolve();
	private dead = false;
	onQuit?: () => void;

	constructor(private readonly proc: SettingsProcess) {
		this.channel = proc.services.xfconf.channel('xfce4-desktop');
		this.dialogs = new DialogHost(proc);
		this.bindings = new SettingsBindings(this.channel, (widget, property, value) => this.setting(widget, property, value),
			message => proc.stderr(g_warning_text(proc.prgname, proc.pid, 'xfconf', message)));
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
	dispose_dialogs(): void { this.dialogs.dispose(); }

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
		for (const name of ['edit-clear', 'edit-undo', 'help-browser', 'window-close-symbolic', 'info']) {
			try {
				const icon = await services.icons.lookup(name, 16);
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
			await xfce_dialog_show_help_with_version_pending_s2(this.proc.services);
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
		if (message.type === 'dialog-response' || message.type === 'configure') {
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
		if (this.iconTimer.timer !== undefined) clearTimeout(this.iconTimer.timer);
		await this.queue;
		await this.orientation_queue;
		await this.accelerators?.xfdesktop_keyboard_shortcuts_shutdown();
		await this.background?.xfdesktop_background_settings_destroy();
		this.bindings.dispose();
	}
}

// Placeholder for S2's showHelpWithVersion (xfce_dialog_show_help_with_version
// (dialog, "xfdesktop", "start", NULL, VERSION_SHORT)): keeps the earlier
// launch of the guest help program until S2's dialog flow replaces it.
export async function xfce_dialog_show_help_with_version_pending_s2(services: PlatformServices): Promise<void> {
	await services.launcher.spawn(['xfce4-help', 'xfdesktop', 'start']);
}
