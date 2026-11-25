// xfce4-panel e801d6e2, plugins/applicationsmenu/applicationsmenu.c.
// Copyright (C) 2010 Nick Schermer <nick@xfce.org>. GPL-2.0-or-later.
// Garcon data is loaded by the worker and handed to the view before popup.
// Configuration dialog, custom file icons and remote event at pointer pending.
import type { DesktopEntry, MenuNode, PlatformServices } from '../../../../vgtk/platform/index.ts';
import type { PanelProperties } from '../../panel-application.ts';

export type ApplicationsMenuNode =
	| { kind: 'separator' }
	| { kind: 'menu'; name: string; icon: string; children: ApplicationsMenuNode[] }
	| { kind: 'item'; id: string; label: string; icon: string; tooltip: string };

export class ApplicationsMenuPlugin {
	private readonly entries = new Map<string, DesktopEntry>();
	constructor(private readonly services: Pick<PlatformServices, 'garcon' | 'icons' | 'launcher'>, private readonly properties: PanelProperties) {}

	async setGarconMenu(scale: number): Promise<ApplicationsMenuNode[]> {
		const path = this.properties['custom-menu'] === true && typeof this.properties['custom-menu-file'] === 'string'
			? this.properties['custom-menu-file'] : undefined;
		const tree = await this.services.garcon.load(path);
		const entries = new Map<string, DesktopEntry>();
		const showIcons = this.properties['show-menu-icons'] !== false;
		const generic = this.properties['show-generic-names'] === true;
		const tooltips = this.properties['show-tooltips'] === true;
		const lookup = async (name?: string) => showIcons && name ? (await this.services.icons.lookup(name, 16, scale))?.url ?? '' : '';
		const convert = async (node: MenuNode): Promise<ApplicationsMenuNode> => {
			switch (node.kind) {
				case 'separator': return { kind: 'separator' };
				case 'menu': return { kind: 'menu', name: node.name, icon: await lookup(node.icon), children: await Promise.all(node.children.map(convert)) };
				case 'item': {
					const entry = node.entry;
					entries.set(entry.id, entry);
					return { kind: 'item', id: entry.id, label: generic && entry.genericName ? entry.genericName : entry.name, icon: await lookup(entry.icon), tooltip: tooltips ? entry.comment ?? '' : '' };
				}
			}
		};
		const nodes = await Promise.all(tree.children.map(convert));
		this.entries.clear();
		for (const [id, entry] of entries) this.entries.set(id, entry);
		return nodes;
	}

	async activate(id: string): Promise<void> {
		const entry = this.entries.get(id);
		if (!entry) throw Error('Unknown applications menu item: ' + id);
		await this.services.launcher.launch(entry);
	}
}
