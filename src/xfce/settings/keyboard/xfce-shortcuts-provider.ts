// libxfce4ui/libxfce4kbd-private/xfce-shortcuts-provider.c
// Upstream 9e5b8a1efbd887821d451bb68d582bdeee2c5e7b (4.21.9).
// Copyright (c) 2008 Jannis Pohlmann.
// SPDX-License-Identifier: LGPL-2.0-or-later
// Initial worker translation. GObject boilerplate and allocation/free helpers
// are replaced by JS object lifetime. Signals use the channel's property
// notifications. No global shortcut grabs or command execution occur here.
import type { XfconfChannel } from '../../../vgtk/platform';

export type Shortcut = {
	propertyName: string;
	shortcut: string;
	command: string;
	snotify: boolean;
};

export class ShortcutsProvider {
	private readonly defaultBaseProperty: string;
	private readonly customBaseProperty: string;
	constructor(private readonly channel: XfconfChannel, readonly name: string) {
		this.defaultBaseProperty = '/' + name + '/default';
		this.customBaseProperty = '/' + name + '/custom';
	}

	// C 165-181: constructed registers the provider before cloning defaults.
	async constructed(): Promise<void> {
		await this.register();
		if (!await this.isCustom()) await this.resetToDefaults();
	}

	// C 247-286.
	private async register(): Promise<void> {
		const names = await this.channel.getProperty<string[]>('/providers', []) ?? [];
		if (!names.includes(this.name)) await this.channel.setProperty('/providers', [...names, this.name]);
	}

	// C 291-324. No signal for override or the startup-notify child.
	connect(callback: (shortcut: string, added: boolean) => void): number {
		return this.channel.connect('property-changed', (_, path, value) => {
			const prefix = this.customBaseProperty + '/';
			if (!path.startsWith(prefix) || path === prefix + 'override' || path.endsWith('/startup-notify')) return;
			callback(path.slice(prefix.length), value !== undefined);
		});
	}

	disconnect(id: number): void {
		this.channel.disconnect(id);
	}

	// C 351-369. Construct every registered provider as upstream does.
	static async getProviders(channel: XfconfChannel): Promise<ShortcutsProvider[]> {
		const providers: ShortcutsProvider[] = [];
		for (const name of await channel.getProperty<string[]>('/providers', []) ?? []) {
			const provider = new ShortcutsProvider(channel, name);
			await provider.constructed();
			providers.push(provider);
		}
		return providers;
	}

	// C 400-413.
	async isCustom(): Promise<boolean> {
		return await this.channel.getProperty<boolean>(this.customBaseProperty + '/override', false) === true;
	}

	// C 418-427.
	async resetToDefaults(): Promise<void> {
		await this.channel.resetProperty(this.customBaseProperty, true);
		await this.cloneDefaults();
	}

	// C 431-486. Default shortcut values are strings or startup-notify bools.
	// The public xfconf client returns unwrapped values; these two types retain
	// their exact wire signatures via variantFor.
	private async cloneDefaults(): Promise<void> {
		const properties = await this.channel.getProperties(this.defaultBaseProperty);
		for (const [property, value] of Object.entries(properties)) {
			const shortcut = property.slice(this.defaultBaseProperty.length + 1);
			await this.channel.setProperty(this.customBaseProperty + '/' + shortcut, value);
		}
		await this.channel.setProperty(this.customBaseProperty + '/override', true, 'b');
	}

	// C 490-574. Unlike getShortcut, the list always uses the custom tree.
	async getShortcuts(): Promise<Shortcut[]> {
		const properties = await this.channel.getProperties(this.customBaseProperty);
		const shortcuts: Shortcut[] = [];
		const prefix = this.customBaseProperty + '/';
		for (const [propertyName, command] of Object.entries(properties)) {
			if (!propertyName.startsWith(prefix) || typeof command !== 'string' || !command) continue;
			const shortcut = propertyName.slice(prefix.length);
			if (!shortcut) continue;
			shortcuts.push({propertyName, shortcut, command, snotify: properties[propertyName + '/startup-notify'] === true});
		}
		return shortcuts;
	}

	// C 587-624.
	async getShortcut(shortcut: string): Promise<Shortcut | undefined> {
		const base = await this.isCustom() ? this.customBaseProperty : this.defaultBaseProperty;
		const propertyName = base + '/' + shortcut;
		const command = await this.channel.getProperty<string>(propertyName);
		if (typeof command !== 'string') return undefined;
		const snotify = await this.channel.getProperty<boolean>(propertyName + '/startup-notify', false) === true;
		return {propertyName, shortcut, command, snotify};
	}

	// C 629-669. Preserve the older GTK+ Control spelling check, separate
	// from getShortcut, which in upstream does not perform that fallback.
	async hasShortcut(shortcut: string): Promise<boolean> {
		const base = await this.isCustom() ? this.customBaseProperty : this.defaultBaseProperty;
		if (await this.channel.hasProperty(base + '/' + shortcut)) return true;
		return shortcut.includes('<Primary>') &&
			await this.channel.hasProperty(base + '/' + shortcut.replaceAll('Primary', 'Control'));
	}

	// C 674-705. Reset existing subtree, set notify first, then command.
	async setShortcut(shortcut: string, command: string, snotify: boolean): Promise<void> {
		if (!await this.isCustom()) return;
		const property = this.customBaseProperty + '/' + shortcut;
		if (await this.channel.hasProperty(property)) await this.channel.resetProperty(property, true);
		if (snotify) await this.channel.setProperty(property + '/startup-notify', true, 'b');
		await this.channel.setProperty(property, command, 's');
	}

	// C 710-725.
	async resetShortcut(shortcut: string): Promise<void> {
		await this.channel.resetProperty(this.customBaseProperty + '/' + shortcut, true);
	}
}
