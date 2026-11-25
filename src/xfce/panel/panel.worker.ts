// xfce4-panel e801d6e2, panel/panel-application.c.
// Worker owns xfconf configuration, plugin I/O and timers. Incomplete
// plugin sets explicitly fail; no wrapper process is started.
import type { CloneValue, ProgramMessage, WorkerContext, WorkerProgram } from '../../vgtk/index.ts';
import type { XfconfChannel } from '../../vgtk/platform/index.ts';
import { loadReal, type PanelConfiguration, type PanelProperties } from './panel-application.ts';
import { implementedPluginNames } from './panel-module.ts';
import { ShowDesktopPlugin } from './plugins/showdesktop/showdesktop.ts';
import { ApplicationsMenuPlugin, type ApplicationsMenuNode } from './plugins/applicationsmenu/applicationsmenu.ts';
import { PanelPluginMetrics } from './vgtk-panel/panel-plugin.ts';

export type PanelPluginData =
	| { name: 'separator' }
	| { name: 'showdesktop'; icon: string; active: boolean; tooltip?: string }
	| { name: 'applicationsmenu'; icon: string; nodes: ApplicationsMenuNode[] };

export interface PanelSnapshot {
	config: PanelConfiguration;
	data: Record<number, PanelPluginData>;
}

export class PanelWorker implements WorkerProgram {
	private readonly channel: XfconfChannel;
	private readonly showDesktop = new Map<number, ShowDesktopPlugin>();
	private readonly applicationsMenu = new Map<number, ApplicationsMenuPlugin>();
	private data: Record<number, PanelPluginData> = {};
	private config: PanelConfiguration = { panels: [], darkMode: false };
	private subscriptions: (() => void)[] = [];
	private disposed = false;
	private queue: Promise<void> = Promise.resolve();

	constructor(private readonly ctx: WorkerContext) {
		this.channel = ctx.services.xfconf.channel('xfce4-panel');
	}

	private sendSnapshot(): void {
		if (this.disposed) return;
		this.ctx.send('snapshot', { config: this.config, data: this.data } as unknown as CloneValue);
	}

	private sendPlugin(id: number, data: PanelPluginData): void {
		if (this.disposed) return;
		this.data[id] = data;
		this.ctx.send('plugin-state', { id, data } as unknown as CloneValue);
	}

	async start(): Promise<void> {
		await this.load();
		const changed = () => {
			this.queue = this.queue.then(() => this.load()).catch(error => {
				if (!this.disposed) this.ctx.send('error', String(error));
			});
		};
		const handler = this.channel.connect('property-changed', changed);
		this.subscriptions.push(() => this.channel.disconnect(handler));
		this.subscriptions.push(this.ctx.services.icons.subscribe(changed));
		this.subscriptions.push(this.ctx.services.garcon.subscribe(changed));
		this.subscriptions.push(this.ctx.services.windows.subscribe(event => {
			if (event.type === 'showing-desktop-changed')
				for (const plugin of this.showDesktop.values()) plugin.showDesktopChanged();
		}));
	}

	private async load(): Promise<void> {
		if (this.disposed) return;
		const config = loadReal(await this.channel.getProperties('/') as PanelProperties);
		for (const panel of config.panels) {
			for (const plugin of panel.plugins) {
				if (!(implementedPluginNames as readonly (string | null)[]).includes(plugin.name))
					throw Error('Native panel plugin not implemented: ' + plugin.name + '-' + plugin.id);
			}
		}
		if (!config.panels.length) throw Error('Native panel has no configured panels; migration is not implemented');
		const showDesktop = new Map<number, ShowDesktopPlugin>();
		const applicationsMenu = new Map<number, ApplicationsMenuPlugin>();
		const data: Record<number, PanelPluginData> = {};
		const scale = this.ctx.services.display.monitors().find(monitor => monitor.primary)?.scale ?? 1;
		for (const panel of config.panels) {
			const number = (key: string, fallback: number) => typeof panel.properties[key] === 'number' ? Number(panel.properties[key]) : fallback;
			const metrics = new PanelPluginMetrics(number('size', 48), number('nrows', 1), number('icon-size', 0), number('mode', 0));
			for (const plugin of panel.plugins) {
				if (plugin.name === 'separator') data[plugin.id] = { name: 'separator' };
				else if (plugin.name === 'showdesktop') {
					const icon = (await this.ctx.services.icons.lookup('org.xfce.panel.showdesktop', metrics.getIconSize(), scale))?.url ?? '';
					const state = new ShowDesktopPlugin(this.ctx.services.windows, () => {
						this.sendPlugin(plugin.id, { name: 'showdesktop', icon, active: state.active, tooltip: state.updateTooltip() });
					});
					state.showOnHover = plugin.properties['show-on-hover'] === true;
					state.showTooltip = plugin.properties['show-tooltip'] !== false;
					showDesktop.set(plugin.id, state);
					data[plugin.id] = { name: 'showdesktop', icon, active: state.active, tooltip: state.updateTooltip() };
				} else if (plugin.name === 'applicationsmenu') {
					const state = new ApplicationsMenuPlugin(this.ctx.services, plugin.properties);
					const name = typeof plugin.properties['button-icon'] === 'string' ? plugin.properties['button-icon'] : 'org.xfce.panel.applicationsmenu';
					const iconSize = metrics.getIconSize() * (plugin.properties.small === true ? 1 : metrics.nrows);
					const icon = (await this.ctx.services.icons.lookup(name, iconSize, scale))?.url ?? '';
					const nodes = await state.setGarconMenu(scale);
					applicationsMenu.set(plugin.id, state);
					data[plugin.id] = { name: 'applicationsmenu', icon, nodes };
				}
			}
		}
		if (this.disposed) {
			for (const plugin of showDesktop.values()) plugin.dispose();
			return;
		}
		for (const plugin of this.showDesktop.values()) plugin.dispose();
		this.showDesktop.clear();
		for (const [id, plugin] of showDesktop) this.showDesktop.set(id, plugin);
		this.applicationsMenu.clear();
		for (const [id, plugin] of applicationsMenu) this.applicationsMenu.set(id, plugin);
		this.data = data;
		this.config = config;
		this.sendSnapshot();
	}

	async receive(message: ProgramMessage): Promise<void> {
		if (message.type === 'ready') {
			this.sendSnapshot();
			return;
		}
		const payload = message.payload as { id?: number; event?: string; value?: unknown } | undefined;
		if (!payload || typeof payload.id !== 'number') return;
		if (message.type === 'position' && typeof payload.value === 'string') {
			if (!this.config.panels.some(panel => panel.id === payload.id)) return;
			await this.channel.setProperty('/panels/panel-' + payload.id + '/position', payload.value, 's');
			return;
		}
		if (message.type !== 'plugin-event') return;
		const show = this.showDesktop.get(payload.id);
		if (show) {
			switch (payload.event) {
				case 'toggled': await show.toggled(payload.value === true); break;
				case 'enter': show.enter(); break;
				case 'leave': await show.leave(); break;
				case 'drag-motion': show.dragMotion(); break;
				case 'drag-leave': show.dragLeave(); break;
			}
		}
		if (payload.event === 'activate' && typeof payload.value === 'string')
			await this.applicationsMenu.get(payload.id)?.activate(payload.value);
	}

	dispose(): void {
		this.disposed = true;
		for (const remove of this.subscriptions.splice(0)) remove();
		for (const plugin of this.showDesktop.values()) plugin.dispose();
		this.showDesktop.clear();
		this.applicationsMenu.clear();
	}
}

export async function createWorker(context: WorkerContext): Promise<WorkerProgram> {
	const worker = new PanelWorker(context);
	try {
		await worker.start();
		return worker;
	} catch (error) {
		worker.dispose();
		throw error;
	}
}
