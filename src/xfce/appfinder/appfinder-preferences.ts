// xfce4-appfinder src/appfinder-preferences.c and appfinder-preferences.glade, 1ce6be94.
// Copyright (C) 2011 Nick Schermer <nick@xfce.org>, GPL-2.0-or-later.
// xfconf property bindings become worker-side values. GtkBuilder dialog and action
// editor callbacks are pending vgtk widgets; no preference dialog is claimed here.

import type { XfconfChannel, XfconfValue } from '../../vgtk/platform';
import type { XfceAppfinderActions } from './appfinder-actions';

export const defaults = {
	'/remember-category': false,
	'/always-center': true,
	'/close-on-focus-lost': false,
	'/enable-service': true,
	'/single-window': true,
	'/sort-by-frecency': false,
	'/single-click-execute': false,
	'/icon-view': false,
	'/text-beside-icons': false,
	'/item-icon-size': 2,
	'/category-icon-size': 1,
	'/hide-category-pane': true,
	'/hide-window-decorations': false,
	'/generic-names': false,
	'/disable-completion': false,
	'/last/window-height': 422,
	'/last/window-width': 580,
	'/last/pane-position': 180,
	'/last/category': '',
};

export type Preference = keyof typeof defaults;
export type Preferences = typeof defaults;
export const iconSizes = [16, 24, 32, 48, 64, 96, 128];

export class XfceAppfinderPreferences {
	readonly values: Preferences = { ...defaults };
	private propertyWatchId = 0;

	constructor(readonly channel: XfconfChannel, private readonly onChange: (path: Preference) => void) {}

	async init(): Promise<void> {
		await this.channel.prefetch('/');
		for (const path of Object.keys(defaults) as Preference[]) this.assign(path, this.channel.getCached(path));
		this.propertyWatchId = this.channel.connect('property-changed', (_, path, value) => {
			if (!Object.hasOwn(defaults, path)) return;
			this.assign(path as Preference, value);
			this.onChange(path as Preference);
		});
	}

	private assign(path: Preference, value: XfconfValue | undefined): void {
		const fallback = defaults[path];
		if (typeof value !== typeof fallback) value = fallback;
		if (path === '/item-icon-size' || path === '/category-icon-size') {
			if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= iconSizes.length) value = fallback;
		}
		Object.assign(this.values, { [path]: value });
	}

	async set(path: Preference, value: XfconfValue): Promise<void> {
		if (typeof value !== typeof defaults[path]) throw new Error('Invalid appfinder preference: ' + path);
		const signature = path === '/item-icon-size' || path === '/category-icon-size' ? 'u' : undefined;
		await this.channel.setProperty(path, value, signature);
		this.assign(path, value);
	}

	// Preferences keeps the configured ID order, unlike the execution model's
	// prefix/regex sort order.
	actionPopulate(): number[] {
		const ids = this.channel.getCached<number[]>('/actions', []);
		return (ids ?? []).filter(id => Number.isInteger(id) && id > 0);
	}

	async actionSave(ids: number[]): Promise<void> {
		await this.channel.setProperty('/actions', ids, 'av', 'i');
	}

	async actionAdd(actions: XfceAppfinderActions): Promise<number> {
		let id = actions.getUniqueId();
		const ids = this.actionPopulate();
		while (ids.includes(id) && id < 2147483647) id++;
		if (id <= 0 || id >= 2147483647) throw new Error('No free appfinder action ID');
		await this.channel.resetProperty('/actions/action-' + id, true);
		await this.actionSave([...ids, id]);
		return id;
	}

	async actionRemove(id: number): Promise<void> {
		const ids = this.actionPopulate();
		if (!ids.includes(id)) return;
		await this.channel.resetProperty('/actions/action-' + id, true);
		await this.actionSave(ids.filter(other => other !== id));
	}

	actionSelectionChanged(id: number) {
		const prop = '/actions/action-' + id + '/';
		return {
			id,
			type: this.channel.getCached<number>(prop + 'type', 0) ?? 0,
			name: this.channel.getCached<string>(prop + 'name', '') ?? '',
			pattern: this.channel.getCached<string>(prop + 'pattern', '') ?? '',
			command: this.channel.getCached<string>(prop + 'command', '') ?? '',
			save: this.channel.getCached<boolean>(prop + 'save', false) ?? false,
		};
	}

	async actionChanged(id: number, field: string, value: XfconfValue): Promise<void> {
		if (!this.actionPopulate().includes(id)) return;
		switch (field) {
			case 'type':
				if (value !== 0 && value !== 1) return;
				break;
			case 'name':
			case 'pattern':
			case 'command':
				if (typeof value !== 'string') return;
				break;
			case 'save':
				if (typeof value !== 'boolean') return;
				break;
			default:
				return;
		}
		await this.channel.setProperty('/actions/action-' + id + '/' + field, value, field === 'type' ? 'i' : undefined);
	}

	dispose(): void {
		if (this.propertyWatchId) this.channel.disconnect(this.propertyWatchId);
	}
}
