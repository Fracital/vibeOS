// xfwm4 4.20.0, settings-dialogs/workspace-settings.c, with
// wasm/xfce/patches/xfwm4-4.20.0-broadway.patch (no libwnck: the count is
// /general/workspace_count and the names follow its changes).
// Copyright (c) 2008 Brian Tarricone <bjt23@cornell.edu>
// Copyright (c) 2008 Stephan Arts <stephan@xfce.org>
// Copyright (c) 2008 Jannis Pohlmann <jannis@xfce.org>
// Copyright (c) 2008 Mike Massonnet <mmassonnet@xfce.org>
// Copyright (c) 2008 Olivier Fourdan <olivier@xfce.org>
// GPL-2.0-or-later. The names list store lives here and is published to
// the view; GTK tree and spin widgets are in the view, and
// workspace_dialog_response and main in port.ts. Skips
// get_default_wnck_screen and the X11 xfconf_workspace_count_changed.
import { SettingsBindings, general, typeName, type SettingsChannel, type SettingMap, type SettingValue } from './bindings.ts';
import { bindings } from './workspace-settings-bindings.ts';

const namesProperty = general('workspace_names');
const countProperty = general('workspace_count');

// One GtkListStore row: COL_NUMBER, COL_NAME.
export type WorkspaceRow = [number: number, name: string];
type Warn = (domain: string, message: string) => void;

export class WorkspaceSettings {
	private readonly binding: SettingsBindings;
	private rows: WorkspaceRow[] = [];
	private signals: number[] = [];
	private alive = true;
	private revision = 0;
	private readonly channel: SettingsChannel;
	private readonly publishRows: (rows: WorkspaceRow[]) => void;
	private readonly warn: Warn;
	constructor(channel: SettingsChannel, publish: (values: SettingMap) => void,
		publishRows: (rows: WorkspaceRow[]) => void = () => {}, warn: Warn = (_domain, message) => console.warn(message)) {
		this.channel = channel;
		this.publishRows = publishRows;
		this.warn = warn;
		this.binding = new SettingsBindings(channel, bindings, publish, undefined, {warn});
	}

	// workspace-settings.c get_workspace_count: xfconf_channel_get_int with
	// fallback 1, which warns and falls back on another type.
	async getWorkspaceCount(): Promise<number> {
		const value = await this.channel.getProperty<unknown>(countProperty);
		if (value === undefined) return 1;
		if (typeof value === 'number' && Number.isInteger(value)) return value;
		this.warn('xfconf', 'Type gint does not match type ' + typeName(value) + ' of property ' + countProperty);
		return 1;
	}

	// xfconf_channel_get_string_list: absent, not an array or holding a
	// non-string item (with a warning) is NULL.
	private async getStringList(): Promise<string[] | undefined> {
		const value = await this.channel.getProperty<unknown>(namesProperty);
		if (value === undefined) return undefined;
		if (!Array.isArray(value)) {
			this.warn('xfconf', 'Unexpected value type ' + typeName(value) + '\n');
			return undefined;
		}
		const item = value.find(entry => typeof entry !== 'string');
		if (item !== undefined) {
			this.warn('xfconf', 'Unexpected value type ' + typeName(item));
			return undefined;
		}
		return [...value] as string[];
	}

	// workspace-settings.c workspace_names_update_xfconf
	async workspaceNamesUpdateXfconf(workspace: number, newName: string): Promise<void> {
		let names = await this.getStringList();
		let doUpdateXfconf = true;
		if (!names) {
			// the property doesn't exist; build one from scratch
			const nWorkspaces = await this.getWorkspaceCount();
			names = [];
			for (let i = 0; i < nWorkspaces; ++i) names[i] = i !== workspace ? 'Workspace ' + (i + 1) : newName;
		} else {
			const propLen = names.length;
			const nWorkspaces = await this.getWorkspaceCount();
			if (propLen < nWorkspaces) {
				// shorter than the count: only the padded names can take the
				// edit, an edit of an existing entry is dropped
				for (let i = propLen; i < nWorkspaces; ++i) names[i] = i !== workspace ? 'Workspace ' + (i + 1) : newName;
			} else if (names[workspace] !== newName) {
				// longer is fine: a re-added workspace gets its old name back
				names[workspace] = newName;
			} else {
				doUpdateXfconf = false;
			}
		}
		if (doUpdateXfconf) await this.channel.setProperty(namesProperty, names, 'av');
	}

	// workspace-settings.c treeview_ws_names_cell_edited
	async treeviewWsNamesCellEdited(path: number, newName: string): Promise<void> {
		const row = this.rows[path];
		if (!row) return;
		const [wsNum, oldName] = row;
		if (oldName !== newName) {
			row[1] = newName;
			this.emitRows();
			await this.workspaceNamesUpdateXfconf(wsNum - 1, newName);
		}
	}

	// workspace-settings.c xfconf_workspace_names_update
	async xfconfWorkspaceNamesUpdate(names: readonly unknown[]): Promise<void> {
		const revision = this.revision;
		const nWorkspaces = await this.getWorkspaceCount();
		if (revision !== this.revision || !this.alive) return;
		for (let i = 0; i < nWorkspaces && i < names.length; ++i) {
			const value = names[i];
			if (typeof value !== 'string') {
				this.warn('', '(workspace names) Expected string but got ' + typeName(value) + ' for item ' + i);
				continue;
			}
			// rows are matched by position: after a skipped item the next
			// name becomes a new row at the end with its own number
			const row = this.rows[i];
			if (row) {
				if (row[1] !== value) row[1] = value;
			} else {
				this.rows.push([i + 1, value]);
			}
		}
		// if workspaces got destroyed, remove them from the treeview
		if (this.rows.length > nWorkspaces) this.rows.length = Math.max(0, nWorkspaces);
		this.emitRows();
	}

	// workspace-settings.c xfconf_workspace_names_changed
	async xfconfWorkspaceNamesChanged(value: unknown): Promise<void> {
		if (!Array.isArray(value)) {
			this.warn('', '(workspace names) Expected boxed GPtrArray property, got ' + typeName(value));
			return;
		}
		await this.xfconfWorkspaceNamesUpdate(value);
	}

	// workspace-settings.c workspace_dialog_count_changed:
	// xfconf_channel_get_arrayv, NULL when absent or not an array.
	async workspaceDialogCountChanged(): Promise<void> {
		const revision = ++this.revision;
		const names = await this.channel.getProperty<unknown>(namesProperty);
		if (revision !== this.revision || !this.alive) return;
		if (names === undefined) return;
		if (!Array.isArray(names)) {
			this.warn('xfconf', 'Unexpected value type ' + typeName(names) + '\n');
			return;
		}
		await this.xfconfWorkspaceNamesUpdate(names);
	}

	// workspace-settings.c workspace_dialog_setup_names_treeview
	async workspaceDialogSetupNamesTreeview(): Promise<void> {
		await this.workspaceDialogCountChanged();
		// the window manager follows /general/workspace_count itself, and the
		// names list follows the count once it has changed (own writes too)
		this.signals.push(this.channel.connect('property-changed::' + countProperty, () => {
			void this.workspaceDialogCountChanged().catch(console.error);
		}));
		this.signals.push(this.channel.connect('property-changed::' + namesProperty, (_channel, _path, value) => {
			++this.revision;
			void this.xfconfWorkspaceNamesChanged(value).catch(console.error);
		}));
	}

	// workspace-settings.c workspace_dialog_configure_widgets
	async workspaceDialogConfigureWidgets(): Promise<void> {
		try {
			await this.binding.start();
			await this.workspaceDialogSetupNamesTreeview();
		} catch (error) {
			this.dispose();
			throw error;
		}
	}
	private emitRows(): void {
		if (this.alive) this.publishRows(this.rows.map(row => [...row] as WorkspaceRow));
	}
	snapshotRows(): WorkspaceRow[] { return this.rows.map(row => [...row] as WorkspaceRow); }
	async set(key: string, value: SettingValue): Promise<void> { await this.binding.set(key, value); }
	dispose(): void {
		this.alive = false;
		for (const signal of this.signals) this.channel.disconnect(signal);
		this.signals = [];
		this.binding.dispose();
	}
}
