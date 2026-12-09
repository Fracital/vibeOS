// xfce4-panel e801d6e2, plugins/actions/actions.c.
// Copyright (C) 2009-2011 Nick Schermer <nick@xfce.org>,
// Copyright (c) 2009 Brian Tarricone <brian@tarricone.org>. GPL-2.0-or-later.
// The worker owns the plugin object: properties, the session manager name
// watch, the allowed-actions mask and the confirmation timeout. Widgets are
// built by actions.view.ts from the packed state this file produces.
import type { PlatformServices } from '../../../../vgtk/platform/index.ts';
import type { PanelProperties, PanelConfigValue } from '../../panel-application.ts';
import {
	ActionType, AppearanceType, ButtonTitleType, DEFAULT_TIMEOUT, DEFAULT_TITLE,
	actionsPluginDefaultArray, actionsPluginLookupEntry, actionsConfigureStore, actionsConfigureRows,
	type ActionEntry, type ActionsStoreRow,
} from './actions-entries.ts';

export { ActionType, AppearanceType, ButtonTitleType, actionsPluginDefaultArray, actionsPluginLookupEntry, actionsConfigureRows };
export const defaultArray = actionsPluginDefaultArray();

// one packed child, in item order; a separator carries no action
export interface ActionItem {
	name: string;
	type: ActionType;
	label: string;
	mnemonic: string;
	// GTK_ICON_SIZE_BUTTON image for buttons, GTK_ICON_SIZE_MENU for the menu
	icon: string;
	menuIcon: string;
	allowed: boolean;
}
export interface ActionsState { appearance: AppearanceType; title: string; items: ActionItem[]; rows: ActionsStoreRow[] }
export interface ActionConfirmation { name: string; title: string; question: string; status: string; mnemonic: string; icon: string; remaining: number }

const sessionName = 'org.xfce.SessionManager';
const sessionPath = '/org/xfce/SessionManager';
const sessionInterface = 'org.xfce.Session.Manager';
const dbusName = 'org.freedesktop.DBus';
const dbusPath = '/org/freedesktop/DBus';

export type ActionsServices = Pick<PlatformServices, 'bus' | 'env' | 'fs' | 'icons' | 'launcher'>;
export interface ActionsCallbacks {
	confirmation(state: ActionConfirmation | null): void;
	// xfce_dialog_show_error (NULL, error, primary)
	showError(primary: string, secondary: string): void;
	// a pack after the name watch changed the allowed actions
	packed(state: ActionsState): void;
	// g_object_notify "items" from actions_plugin_configure_store, which
	// panel_properties_bind writes to xfconf
	storeItems(items: string[]): Promise<void>;
}

interface PasswdEntry { name: string; uid: string; gecos: string }

// g_spawn_command_line_async parses with g_shell_parse_argv; every command
// here is a fixed literal, so only the quoted empty argument needs handling.
function commandLineArgv(command: string): string[] {
	return command.split(' ').map(word => word === "''" ? '' : word);
}

// g_find_program_in_path over the guest filesystem
async function findProgramInPath(name: string, services: Pick<PlatformServices, 'env' | 'fs'>): Promise<string | undefined> {
	const dirs = (services.env.PATH ?? '/usr/local/bin:/usr/bin:/bin').split(':');
	const results = await Promise.all(dirs.map(async dir => {
		const path = (dir || '.').replace(/\/$/, '') + '/' + name;
		try {
			const info = await services.fs.stat(path);
			return !info.directory && info.executable !== false ? path : undefined;
		} catch {
			return undefined;
		}
	}));
	return results.find(path => path !== undefined);
}

interface ActionTimeout { entry: ActionEntry; timeLeft: number; unattended: boolean; timer?: ReturnType<typeof setInterval>; finish(accept: boolean): void }

export class ActionsPlugin {
	// actions_plugin_init
	private type: AppearanceType = AppearanceType.Menu;
	private buttonTitle: ButtonTitleType = ButtonTitleType.Fullname;
	private customTitle: string | undefined;
	private items: string[] | undefined;
	private askConfirmation = true;
	private proxy = false;
	private switchUserCmd: string | undefined;
	private lockSessionCmd: string | undefined;
	private watch: (() => void) | undefined;
	private timeout: ActionTimeout | undefined;
	private state: ActionsState | undefined;
	private disposed = false;
	private packQueue: Promise<ActionsState | undefined> = Promise.resolve(undefined);

	constructor(private readonly services: ActionsServices, properties: PanelProperties,
		private readonly scale: number, private readonly iconSize: number, private readonly callbacks: ActionsCallbacks) {
		// panel_properties_bind in actions_plugin_construct
		for (const key of ['items', 'appearance', 'button-title', 'custom-title', 'ask-confirmation'])
			if (properties[key] !== undefined) this.setProperty(key, properties[key]);
	}

	// actions_plugin_get_property
	getProperty(key: string): PanelConfigValue | undefined {
		switch (key) {
			case 'items': return this.items;
			case 'appearance': return this.type;
			case 'button-title': return this.buttonTitle;
			case 'custom-title': return this.customTitle ?? DEFAULT_TITLE;
			case 'ask-confirmation': return this.askConfirmation;
		}
		return undefined;
	}

	// actions_plugin_set_property. Packing is an idle source in C, so one
	// pack after construct covers all bound properties.
	setProperty(key: string, value: PanelConfigValue): void {
		switch (key) {
			case 'items':
				this.items = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined;
				break;
			case 'appearance':
				if (typeof value === 'number') this.type = value === AppearanceType.Buttons ? AppearanceType.Buttons : AppearanceType.Menu;
				break;
			case 'button-title':
				if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= ButtonTitleType.Custom) this.buttonTitle = value;
				break;
			case 'custom-title': this.customTitle = typeof value === 'string' ? value : undefined; break;
			case 'ask-confirmation': this.askConfirmation = value !== false; break;
		}
	}

	// actions_plugin_construct, with actions_plugin_init's g_bus_watch_name:
	// the watcher reports the current owner first, then every change.
	async construct(): Promise<ActionsState> {
		let pending: Promise<void> = Promise.resolve();
		const changed = (owned: boolean) => {
			pending = pending.then(async () => {
				if (this.disposed || owned === this.proxy) return;
				if (owned) this.nameAppeared(); else this.nameVanished();
				const state = await this.pack();
				if (state && !this.disposed) this.callbacks.packed(state);
			}).catch(error => console.warn('actions: session manager watch', error));
		};
		this.watch = this.services.bus.subscribe({ sender: dbusName, path: dbusPath, interfaceName: dbusName, member: 'NameOwnerChanged' }, signal => {
			if (signal.args[0] === sessionName) changed(typeof signal.args[2] === 'string' && signal.args[2] !== '');
		});
		try {
			const [owned] = await this.services.bus.call(dbusName, dbusPath, dbusName, 'NameHasOwner', 's', [sessionName]);
			this.proxy = owned === true;
		} catch (error) {
			console.warn('actions: NameHasOwner ' + sessionName, error);
		}
		return (await this.pack())!;
	}

	// name_appeared: the DO_NOT_AUTO_START proxy records that the name has
	// an owner; calls go to the well known name.
	private nameAppeared(): void { this.proxy = true; }

	// name_vanished
	private nameVanished(): void { this.proxy = false; }

	// actions_plugin_free_data
	dispose(): void {
		this.disposed = true;
		this.watch?.();
		this.watch = undefined;
		this.timeout?.finish(false);
	}

	// actions_plugin_size_changed is view geometry: actions.view.ts sets the
	// size request of each button to size / nrows and the icon pixel size.

	// actions_plugin_configure_store, actions_plugin_configure_visible_toggled:
	// the dialog sends its whole store in row order
	async configureStore(rows: readonly { visible: boolean; name: string }[]): Promise<void> {
		const array = actionsConfigureStore(rows.filter(row => actionsPluginLookupEntry(row.name)));
		this.items = array;
		await this.callbacks.storeItems(array);
	}

	// actions_plugin_action_confirmation_time and _confirmation: one tick at
	// once, then each second; at zero the dialog accepts as unattended so
	// the session is not saved.
	private async confirm(entry: ActionEntry): Promise<{ accept: boolean; unattended: boolean }> {
		const icon = await this.lookupIcon(entry, 16);
		return new Promise(resolve => {
			const timeout: ActionTimeout = {
				entry, timeLeft: DEFAULT_TIMEOUT, unattended: false,
				finish: accept => {
					clearInterval(timeout.timer);
					if (this.timeout !== timeout) return;
					this.timeout = undefined;
					this.callbacks.confirmation(null);
					resolve({ accept, unattended: timeout.unattended });
				},
			};
			this.timeout = timeout;
			const tick = (): boolean => {
				if (timeout.timeLeft === 0) {
					timeout.unattended = true;
					timeout.finish(true);
				} else {
					this.callbacks.confirmation({
						name: entry.name, title: entry.displayName, question: entry.question!,
						status: entry.status!.replace('%d', String(timeout.timeLeft)), mnemonic: entry.mnemonic, icon, remaining: timeout.timeLeft,
					});
				}
				return --timeout.timeLeft >= 0;
			};
			timeout.timer = setInterval(() => { if (!tick()) clearInterval(timeout.timer); }, 1000);
			tick();
		});
	}

	// gtk_dialog_response from the view; cancel and window close both reject
	respond(accept: boolean): void {
		this.timeout?.finish(accept);
	}

	// actions_plugin_action_dbus_xfsm
	private async dbusXfsm(method: string, showDialog: boolean, allowSave: boolean): Promise<void> {
		if (this.proxy) {
			const call = (signature: string, args: unknown[]) => this.services.bus.call(sessionName, sessionPath, sessionInterface, method, signature, args);
			if (method === 'Logout') await call('bb', [showDialog, allowSave]);
			else if (method === 'Suspend' || method === 'Hibernate' || method === 'HybridSleep' || method === 'SwitchUser') await call('', []);
			else if (method === 'Restart' || method === 'Shutdown') await call('b', [allowSave]);
			else throw Error('Unknown session manager method ' + method);
			return;
		}
		let command: string | undefined;
		if (method === 'Logout') command = "loginctl terminate-session ''";
		else if (method === 'Suspend') command = 'systemctl suspend';
		else if (method === 'SwitchUser') command = this.switchUserCmd;
		else if (method === 'Restart') command = 'shutdown --reboot';
		else if (method === 'Shutdown') command = 'shutdown --poweroff';
		if (!command) throw Error('No command for ' + method);
		await this.services.launcher.spawn(commandLineArgv(command));
	}

	// actions_plugin_action_dbus_can
	private async dbusCan(method: string): Promise<boolean> {
		try {
			const [allowed] = await this.services.bus.call(sessionName, sessionPath, sessionInterface, method, '', []);
			return allowed === true;
		} catch (error) {
			console.warn('Calling ' + method + ' failed ' + (error instanceof Error ? error.message : String(error)));
			return false;
		}
	}

	// actions_plugin_actions_allowed
	async actionsAllowed(): Promise<number> {
		const find = (name: string) => findProgramInPath(name, this.services);
		let mask: number = ActionType.Separator;
		if (this.proxy) {
			mask |= ActionType.Logout | ActionType.LogoutDialog | ActionType.SwitchUser;
			const [xflock4, canShutdown, canRestart, canSuspend, canHibernate, canHybridSleep] = await Promise.all([
				find('xflock4'),
				this.dbusCan('CanShutdown'),
				this.dbusCan('CanRestart'),
				this.dbusCan('CanSuspend'),
				this.dbusCan('CanHibernate'),
				this.dbusCan('CanHybridSleep'),
			]);
			if (xflock4) {
				mask |= ActionType.LockScreen;
				this.lockSessionCmd = 'xflock4';
			}
			if (canShutdown) mask |= ActionType.Shutdown;
			if (canRestart) mask |= ActionType.Restart;
			if (canSuspend) mask |= ActionType.Suspend;
			if (canHibernate) mask |= ActionType.Hibernate;
			if (canHybridSleep) mask |= ActionType.HybridSleep;
			return mask;
		}
		const [xflock4, loginctl, dmTool, gdmflexiserver, shutdown, systemctl] = await Promise.all([
			find('xflock4'),
			find('loginctl'),
			find('dm-tool'),
			find('gdmflexiserver'),
			find('shutdown'),
			find('systemctl'),
		]);
		if (xflock4) {
			mask |= ActionType.LockScreen;
			this.lockSessionCmd = 'xflock4';
		}
		if (loginctl) {
			mask |= ActionType.LockScreen | ActionType.Logout;
			this.lockSessionCmd = 'loginctl lock-session';
		}
		if (dmTool) {
			mask |= ActionType.SwitchUser;
			this.switchUserCmd = 'dm-tool switch-to-greeter';
		} else if (gdmflexiserver) {
			mask |= ActionType.SwitchUser;
			this.switchUserCmd = 'gdmflexiserver';
		}
		if (shutdown) mask |= ActionType.Shutdown | ActionType.Restart;
		if (systemctl) mask |= ActionType.Suspend;
		return mask;
	}

	// actions_plugin_action_activate
	async actionActivate(name: string): Promise<void> {
		const entry = actionsPluginLookupEntry(name);
		if (!entry || entry.type === ActionType.Separator) return;
		// gtk_dialog_run is modal: no second activation while it runs
		if (this.timeout) return;
		let unattended = false;
		if (this.askConfirmation && entry.question !== undefined && entry.status !== undefined) {
			const result = await this.confirm(entry);
			if (!result.accept) return;
			unattended = result.unattended;
		}
		try {
			switch (entry.type) {
				case ActionType.Logout: await this.dbusXfsm('Logout', false, !unattended); break;
				case ActionType.LogoutDialog: await this.dbusXfsm('Logout', true, !unattended); break;
				case ActionType.Restart: await this.dbusXfsm('Restart', false, !unattended); break;
				case ActionType.Shutdown: await this.dbusXfsm('Shutdown', false, !unattended); break;
				case ActionType.Hibernate: await this.dbusXfsm('Hibernate', false, false); break;
				case ActionType.HybridSleep: await this.dbusXfsm('HybridSleep', false, false); break;
				case ActionType.Suspend: await this.dbusXfsm('Suspend', false, false); break;
				case ActionType.SwitchUser: await this.dbusXfsm('SwitchUser', false, false); break;
				case ActionType.LockScreen:
					if (!this.lockSessionCmd) throw Error('No lock command');
					await this.services.launcher.spawn(commandLineArgv(this.lockSessionCmd));
					break;
			}
		} catch (error) {
			this.callbacks.showError('Failed to run action "' + entry.displayName + '"', error instanceof Error ? error.message : String(error));
		}
	}

	// gtk_icon_theme_has_icon (icon_name) else fallback_icon_name
	private async lookupIcon(entry: ActionEntry, size: number): Promise<string> {
		if (!entry.iconName) return '';
		const icon = await this.services.icons.lookup(entry.iconName, size, this.scale)
			?? (entry.fallbackIconName ? await this.services.icons.lookup(entry.fallbackIconName, size, this.scale) : undefined);
		return icon?.url ?? '';
	}

	// the worker half of actions_plugin_action_button and
	// actions_plugin_action_menu_item: entry, icons and sensitivity
	private async resolveActionIcons(name: string): Promise<{ entry: ActionEntry; icon: string; menuIcon: string } | undefined> {
		const entry = actionsPluginLookupEntry(name);
		if (!entry) return undefined;
		if (this.iconSize === 16) {
			const icon = await this.lookupIcon(entry, 16);
			return { entry, icon, menuIcon: icon };
		}
		const [icon, menuIcon] = await Promise.all([
			this.lookupIcon(entry, this.iconSize),
			this.lookupIcon(entry, 16),
		]);
		return { entry, icon, menuIcon };
	}

	private async passwdEntry(): Promise<PasswdEntry | undefined> {
		const user = this.services.env.LOGNAME || this.services.env.USER;
		try {
			const text = new TextDecoder().decode(await this.services.fs.readFile('/etc/passwd'));
			const records = text.split('\n').map(line => line.split(':')).filter(parts => parts.length >= 7);
			const uid = this.services.env.UID;
			const record = (user ? records.find(parts => parts[0] === user) : undefined) ?? (uid !== undefined ? records.find(parts => parts[2] === uid) : undefined);
			return record ? { name: record[0], uid: record[2], gecos: record[4] } : undefined;
		} catch {
			return undefined;
		}
	}

	// g_get_real_name: the GECOS field up to the first comma, "&" replaced by
	// the capitalized user name, "Unknown" when empty or without an entry
	private realName(entry: PasswdEntry | undefined): string {
		if (!entry) return 'Unknown';
		let gecos = entry.gecos.split(',')[0];
		if (gecos.includes('&')) gecos = gecos.replaceAll('&', entry.name.charAt(0).toUpperCase() + entry.name.slice(1));
		return gecos || 'Unknown';
	}

	// the button_title switch of actions_plugin_pack_idle
	private async title(): Promise<string> {
		const entry = await this.passwdEntry();
		const userName = entry?.name ?? (this.services.env.LOGNAME || this.services.env.USER || '');
		switch (this.buttonTitle) {
			case ButtonTitleType.Fullname: {
				let title = this.realName(entry);
				if (!title || title === 'Unknown') {
					title = userName;
					if (!title || title === 'username') title = 'Little Mouse';
				}
				return title;
			}
			case ButtonTitleType.Username: return userName || 'username';
			case ButtonTitleType.Userid: return entry?.uid ?? this.services.env.UID ?? '';
			default: return this.customTitle ?? DEFAULT_TITLE;
		}
	}

	// actions_plugin_pack, actions_plugin_pack_idle and
	// actions_plugin_pack_idle_destoyed: requests queue behind the running
	// pack the way the single idle source id does. actions_plugin_menu
	// builds its menu from the same items and allowed mask.
	pack(): Promise<ActionsState | undefined> {
		this.packQueue = this.packQueue.then(async () => {
			if (this.disposed) return undefined;
			if (this.items === undefined) this.items = actionsPluginDefaultArray();
			const visibleNames = this.items.filter(name => name.startsWith('+')).map(name => name.slice(1));
			const [allowed, title, resolved] = await Promise.all([
				this.actionsAllowed(),
				this.type === AppearanceType.Menu ? this.title() : Promise.resolve(''),
				Promise.all(visibleNames.map(name => this.resolveActionIcons(name))),
			]);
			const items: ActionItem[] = [];
			for (const entry of resolved) {
				if (!entry) continue;
				items.push({
					name: entry.entry.name, type: entry.entry.type, label: entry.entry.displayName, mnemonic: entry.entry.mnemonic,
					icon: entry.icon, menuIcon: entry.menuIcon,
					allowed: (allowed & entry.entry.type) !== 0,
				});
			}
			this.state = { appearance: this.type, title, items, rows: actionsConfigureRows(this.items) };
			return this.state;
		}).catch(error => { console.warn('actions: pack', error); return undefined; });
		return this.packQueue;
	}

	snapshot(): ActionsState | undefined { return this.state; }
}
