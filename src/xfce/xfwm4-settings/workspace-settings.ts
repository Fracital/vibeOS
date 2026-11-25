// xfwm4 4.20, settings-dialogs/workspace-settings.c, 7cadce332.
// Copyright (c) 2008 Brian Tarricone <bjt23@cornell.edu>
// Copyright (c) 2008 Stephan Arts <stephan@xfce.org>
// Copyright (c) 2008 Jannis Pohlmann <jannis@xfce.org>
// Copyright (c) 2008 Mike Massonnet <mmassonnet@xfce.org>
// Copyright (c) 2008 Olivier Fourdan <olivier@xfce.org>
// GPL-2.0-or-later. Matches the non-X11 workspace count adaptation in
// wasm/xfce/patches/xfwm4-4.20.0-broadway.patch.
// Skips get_default_wnck_screen and X11 xfconf_workspace_count_changed;
// GTK tree callbacks and response/main UI lifetime are in the view/host.
import { SettingsBindings, general, type SettingsChannel, type SettingMap, type SettingValue } from './bindings.ts';
import { bindings } from './workspace-settings-bindings.ts';

const namesProperty = general('workspace_names');
const countProperty = general('workspace_count');

export class WorkspaceSettings {
	private readonly binding: SettingsBindings;
	private names: string[] = [];
	private values: SettingMap = {};
	private namesSignal = 0;
	private alive = true;
	private configured = false;
	private revision = 0;
	private readonly channel: SettingsChannel;
	private readonly publish: (values: SettingMap) => void;
	constructor(channel: SettingsChannel, publish: (values: SettingMap) => void) {
		this.channel = channel;
		this.publish = publish;
		this.binding = new SettingsBindings(channel, bindings, values => {
			this.values = values;
			this.emit();
		});
	}

	async getWorkspaceCount(): Promise<number> { return await this.channel.getProperty<number>(countProperty, 1) ?? 1; }

	async workspaceNamesUpdateXfconf(workspace: number, newName: string): Promise<void> {
		const count = await this.getWorkspaceCount();
		if (!Number.isInteger(workspace) || workspace < 0 || workspace >= count) throw Error('Invalid workspace');
		const previous = await this.channel.getProperty<string[]>(namesProperty);
		const names = previous ? [...previous] : [];
		let doUpdateXfconf = true;
		if (names.length < count) {
			for (let i = names.length; i < count; i++) names[i] = 'Workspace ' + (i + 1);
		}
		// Preserve inactive workspace names when the count shrinks.
		if (previous && previous.length >= count && names[workspace] === newName) doUpdateXfconf = false;
		names[workspace] = newName;
		if (doUpdateXfconf) await this.channel.setProperty(namesProperty, names, 'av');
	}

	async treeviewWsNamesCellEdited(workspace: number, newName: string): Promise<void> {
		if (this.names[workspace] !== newName) await this.workspaceNamesUpdateXfconf(workspace, newName);
	}

	xfconfWorkspaceNamesUpdate(names: string[]): void {
		this.names = [...names];
		this.emit();
	}
	xfconfWorkspaceNamesChanged(value: unknown): void {
		if (value === undefined) this.xfconfWorkspaceNamesUpdate([]);
		else if (Array.isArray(value) && value.every(item => typeof item === 'string')) this.xfconfWorkspaceNamesUpdate(value);
	}
	async workspaceDialogCountChanged(): Promise<void> {
		const revision = this.revision;
		const names = await this.channel.getProperty<string[]>(namesProperty);
		if (revision === this.revision && this.alive) this.xfconfWorkspaceNamesChanged(names);
	}
	async workspaceDialogSetupNamesTreeview(): Promise<void> {
		this.namesSignal = this.channel.connect('property-changed::' + namesProperty, (_channel, _path, value) => {
			this.revision++;
			this.xfconfWorkspaceNamesChanged(value);
		});
		await this.workspaceDialogCountChanged();
	}
	async workspaceDialogConfigureWidgets(): Promise<void> {
		try {
			await this.workspaceDialogSetupNamesTreeview();
			await this.binding.start();
			this.configured = true;
			this.emit();
		} catch (error) {
			this.dispose();
			throw error;
		}
	}
	private emit(): void {
		const count = Number(this.values.workspace_count ?? 1);
		if (this.alive && this.configured) this.publish({...this.values,
			workspace_names: Array.from({length: count}, (_, i) => this.names[i] ?? 'Workspace ' + (i + 1))});
	}
	async set(key: string, value: SettingValue): Promise<void> { await this.binding.set(key, value); }
	dispose(): void {
		this.alive = false;
		if (this.namesSignal) this.channel.disconnect(this.namesSignal);
		this.binding.dispose();
	}
}
