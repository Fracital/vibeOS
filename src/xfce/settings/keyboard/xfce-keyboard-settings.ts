// xfce4-settings/dialogs/keyboard-settings/xfce-keyboard-settings.c
// Upstream aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// Copyright (c) 2008 Jannis Pohlmann, Olivier Fourdan; portions (c) 2007 Gauvain Pocentek.
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker slice, not registered. GTKBuilder, shortcut capture/dialogs,
// accelerator labels, XKB registry/layout/model/group/compose UI and
// keyboard-device effects are not translated here. No X11/Wayland backend.
import type { PlatformServices, XfconfChannel } from '../../../vgtk/platform';
import type { CloneValue } from '../../../vgtk/shell';
import { ShortcutsProvider, type Shortcut } from './xfce-shortcuts-provider';

export const bindings = {
	'/Default/KeyRepeat': {channel: 'keyboards', signature: 'b', fallback: true},
	'/Default/KeyRepeat/Rate': {channel: 'keyboards', signature: 'i', fallback: 20},
	'/Default/KeyRepeat/Delay': {channel: 'keyboards', signature: 'i', fallback: 500},
	'/Default/RestoreNumlock': {channel: 'keyboards', signature: 'b', fallback: false},
	'/Net/CursorBlink': {channel: 'xsettings', signature: 'b', fallback: false},
	'/Net/CursorBlinkTime': {channel: 'xsettings', signature: 'i', fallback: 1000},
} as const;
export type Binding = keyof typeof bindings;
type Send = (type: string, payload?: CloneValue) => void;
export type ShortcutInfo = { provider: ShortcutsProvider; shortcut: Shortcut };

export class KeyboardSettings {
	private readonly keyboardsChannel: XfconfChannel;
	private readonly xsettingsChannel: XfconfChannel;
	private readonly shortcutsChannel: XfconfChannel;
	private readonly provider: ShortcutsProvider;
	private readonly signals: [XfconfChannel, number][] = [];
	private providerSignal?: number;
	private generation = 0;
	private disposed = false;
	private values = new Map<Binding,boolean|number>();
	private rows:Shortcut[]=[];

	// C 310-333.
	constructor(services: Pick<PlatformServices, 'xfconf'>, private readonly send: Send) {
		this.keyboardsChannel = services.xfconf.channel('keyboards');
		this.xsettingsChannel = services.xfconf.channel('xsettings');
		this.shortcutsChannel = services.xfconf.channel('xfce4-keyboard-shortcuts');
		this.provider = new ShortcutsProvider(this.shortcutsChannel, 'commands');
	}

	// C 416-519: non-layout bindings and shortcut model.
	async constructed(): Promise<void> {
		const bindingPaths = Object.keys(bindings) as Binding[];
		const bindingTask = Promise.all(bindingPaths.map(async path => {
			const binding = bindings[path];
			const channel = this.channelFor(path);
			this.signals.push([channel, channel.connect('property-changed::' + path, (_, key, value) => {
				if (!this.disposed) { const actual=typeof value===typeof binding.fallback?value as boolean|number:binding.fallback;this.values.set(path,actual);this.send('binding', {path: key, value:actual}); }
			})]);
			const value = await channel.getProperty<boolean | number>(path, binding.fallback);
			if (!this.disposed) {this.values.set(path,value??binding.fallback);this.send('binding', {path, value: value ?? binding.fallback});}
		}));
		const shortcutsTask = (async () => {
			await this.provider.constructed();
			this.providerSignal = this.provider.connect(() => {
				void this.loadShortcuts().catch(error => this.send('error', String(error)));
			});
			await this.loadShortcuts();
		})();
		await Promise.all([bindingTask, shortcutsTask]);
	}

	publish():void{for(const [path,value] of this.values)this.send('binding',{path,value});this.send('shortcuts',this.rows);}

	private channelFor(path: Binding): XfconfChannel {
		return bindings[path].channel === 'keyboards' ? this.keyboardsChannel : this.xsettingsChannel;
	}

	async setBinding(path: Binding, value: boolean | number): Promise<void> {
		const binding = bindings[path];
		if (!binding || (binding.signature === 'b' ? typeof value !== 'boolean' : !Number.isInteger(value))) {
			throw new Error('Invalid keyboard setting: ' + path);
		}
		await this.channelFor(path).setProperty(path, value, binding.signature);
	}

	// C 626-641: release subscriptions.
	dispose(): void {
		this.disposed = true;
		this.generation++;
		for (const [channel, id] of this.signals.splice(0)) channel.disconnect(id);
		if (this.providerSignal !== undefined) this.provider.disconnect(this.providerSignal);
	}

	// C 731-788: labels and markup escaping belong to the vgtk view.
	async loadShortcuts(): Promise<void> {
		const generation = ++this.generation;
		const rows = await this.provider.getShortcuts();
		rows.sort((a, b) => a.command.localeCompare(b.command));
		if (!this.disposed && generation === this.generation) {this.rows=rows;this.send('shortcuts', rows);}
	}

	// C 793-848. Called only after the dialog accepted a validated shortcut.
	async editShortcut(oldShortcut: string, newShortcut: string, command: string, snotify: boolean): Promise<void> {
		await this.provider.resetShortcut(oldShortcut);
		await this.provider.setShortcut(newShortcut, command, snotify);
		await this.loadShortcuts();
	}

	// C 853-915. Skip a no-op change.
	async editCommand(shortcut: string, command: string, snotify: boolean): Promise<void> {
		const old = await this.provider.getShortcut(shortcut);
		if (!old || old.command === command && old.snotify === snotify) return;
		await this.provider.setShortcut(shortcut, command, snotify);
		await this.loadShortcuts();
	}

	// C 920-976. Conflict confirmation is supplied by the view, not guessed.
	async validateShortcut(shortcut: string, confirm: (info: ShortcutInfo) => Promise<boolean>): Promise<boolean> {
		if (!shortcut || shortcut === 'Return' || shortcut === 'space') return false;
		const info = await this.getShortcutInfo(shortcut);
		if (!info) return true;
		if (!await confirm(info)) return false;
		await info.provider.resetShortcut(shortcut);
		await this.loadShortcuts();
		return true;
	}

	// C 981-1017.
	async getShortcutInfo(shortcut: string): Promise<ShortcutInfo | undefined> {
		for (const provider of await ShortcutsProvider.getProviders(this.shortcutsChannel)) {
			if (!await provider.hasShortcut(shortcut)) continue;
			const info = await provider.getShortcut(shortcut);
			if (info) return {provider, shortcut: info};
		}
		return undefined;
	}

	// C 1127-1182: both dialogs must have accepted before calling.
	async addShortcut(shortcut: string, command: string, snotify: boolean): Promise<void> {
		await this.provider.setShortcut(shortcut, command, snotify);
		await this.loadShortcuts();
	}

	// C 1325-1377: callers pass stable selected shortcuts rather than row paths.
	async deleteShortcuts(shortcuts: readonly string[]): Promise<void> {
		for (const shortcut of shortcuts) await this.provider.resetShortcut(shortcut);
		await this.loadShortcuts();
	}

	// C 1380-1405: caller supplies explicit confirmation.
	async resetShortcuts(confirmed: boolean): Promise<void> {
		if (!confirmed) return;
		await this.provider.resetToDefaults();
		await this.loadShortcuts();
	}
}
