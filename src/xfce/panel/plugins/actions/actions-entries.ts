// xfce4-panel e801d6e2, plugins/actions/actions.c: the static tables and
// the pure helpers, kept apart from actions.ts so the view thread can use
// them without the worker's platform imports.
// Copyright (C) 2009-2011 Nick Schermer <nick@xfce.org>,
// Copyright (c) 2009 Brian Tarricone <brian@tarricone.org>. GPL-2.0-or-later.

export const DEFAULT_TITLE = 'Session Menu';
export const DEFAULT_TIMEOUT = 30;

export enum AppearanceType { Buttons, Menu }
export enum ButtonTitleType { Fullname, Username, Userid, Custom }

export enum ActionType {
	Separator = 1 << 1,
	Logout = 1 << 2,
	LogoutDialog = 1 << 3,
	SwitchUser = 1 << 4,
	LockScreen = 1 << 5,
	Hibernate = 1 << 6,
	HybridSleep = 1 << 7,
	Suspend = 1 << 8,
	Restart = 1 << 9,
	Shutdown = 1 << 10,
}

export interface ActionEntry {
	type: ActionType;
	name: string;
	displayName: string;
	mnemonic: string;
	question?: string;
	status?: string;
	iconName?: string;
	fallbackIconName?: string;
}

// action_entries (actions.c:157). "logout-dialog" is the direct logout with
// the plugin's own confirmation; "logout" asks xfce4-session for its dialog.
export const actionEntries: readonly ActionEntry[] = [
	{ type: ActionType.Separator, name: 'separator', displayName: '', mnemonic: '' },
	{ type: ActionType.Logout, name: 'logout-dialog', displayName: 'Log Out', mnemonic: '_Log Out', question: 'Are you sure you want to log out?', status: 'Logging out in %d seconds.', iconName: 'xfsm-logout', fallbackIconName: 'system-log-out' },
	{ type: ActionType.LogoutDialog, name: 'logout', displayName: 'Log Out...', mnemonic: 'Log _Out...', iconName: 'xfsm-logout', fallbackIconName: 'system-log-out' },
	{ type: ActionType.SwitchUser, name: 'switch-user', displayName: 'Switch User', mnemonic: '_Switch User', iconName: 'xfsm-switch-user', fallbackIconName: 'system-users' },
	{ type: ActionType.LockScreen, name: 'lock-screen', displayName: 'Lock Screen', mnemonic: 'Loc_k Screen', iconName: 'xfsm-lock', fallbackIconName: 'system-lock-screen' },
	{ type: ActionType.Hibernate, name: 'hibernate', displayName: 'Hibernate', mnemonic: '_Hibernate', question: 'Do you want to suspend to disk?', status: 'Hibernating computer in %d seconds.', iconName: 'xfsm-hibernate', fallbackIconName: 'system-hibernate' },
	{ type: ActionType.HybridSleep, name: 'hybrid-sleep', displayName: 'Hybrid Sleep', mnemonic: '_Hybrid Sleep', question: 'Do you want to hibernate and suspend the system?', status: 'Hibernating and Suspending computer in %d seconds.', iconName: 'xfsm-hibernate', fallbackIconName: 'system-hibernate' },
	{ type: ActionType.Suspend, name: 'suspend', displayName: 'Suspend', mnemonic: 'Sus_pend', question: 'Do you want to suspend to RAM?', status: 'Suspending computer in %d seconds.', iconName: 'xfsm-suspend', fallbackIconName: 'system-suspend' },
	{ type: ActionType.Restart, name: 'restart', displayName: 'Restart', mnemonic: '_Restart', question: 'Are you sure you want to restart?', status: 'Restarting computer in %d seconds.', iconName: 'xfsm-reboot', fallbackIconName: 'system-reboot' },
	{ type: ActionType.Shutdown, name: 'shutdown', displayName: 'Shut Down', mnemonic: 'Shut _Down', question: 'Are you sure you want to shut down?', status: 'Turning off computer in %d seconds.', iconName: 'xfsm-shutdown', fallbackIconName: 'system-shutdown' },
];

// vgtk labels have no use-underline: show the mnemonic text without its marker
export function mnemonicText(label: string): string {
	return label.replace(/_(.)/g, '$1');
}

// actions_plugin_lookup_entry
export function actionsPluginLookupEntry(name: string | undefined): ActionEntry | undefined {
	return actionEntries.find(entry => entry.name === name);
}

// actions_plugin_default_array
export function actionsPluginDefaultArray(): string[] {
	return ['+lock-screen', '+switch-user', '+separator', '+suspend', '-hibernate', '-hybrid-sleep', '-separator', '+shutdown', '-restart', '+separator', '+logout'];
}

// the items-store columns COLUMN_VISIBLE, COLUMN_DISPLAY_NAME, COLUMN_NAME, COLUMN_TYPE
export interface ActionsStoreRow { visible: boolean; displayName: string; name: string; type: ActionType }

// the store filling half of actions_plugin_configure_plugin: configured
// items in their order (separators shown as grey italic "Separator"), then
// every known action missing from the settings, hidden.
export function actionsConfigureRows(items: readonly string[]): ActionsStoreRow[] {
	const rows: ActionsStoreRow[] = [];
	for (const name of items) {
		if (!name) continue;
		const entry = actionsPluginLookupEntry(name.slice(1));
		if (!entry) continue;
		rows.push({ visible: name.startsWith('+'), displayName: entry.type === ActionType.Separator ? "<span color='grey' style='italic'>Separator</span>" : entry.displayName, name: entry.name, type: entry.type });
	}
	for (const entry of actionEntries) {
		if (items.some(name => name.slice(1) === entry.name)) continue;
		rows.push({ visible: false, displayName: entry.displayName, name: entry.name, type: entry.type });
	}
	return rows;
}

// actions_plugin_configure_store: rows in store order become "+name" or "-name"
export function actionsConfigureStore(rows: readonly { visible: boolean; name: string }[]): string[] {
	return rows.map(row => (row.visible ? '+' : '-') + row.name);
}

// actions_plugin_configure_visible_toggled on the store rows
export function actionsConfigureVisibleToggled(rows: readonly ActionsStoreRow[], index: number): ActionsStoreRow[] {
	return rows.map((row, i) => i === index ? { ...row, visible: !row.visible } : row);
}
