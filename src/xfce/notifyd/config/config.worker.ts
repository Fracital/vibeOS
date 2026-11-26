// xfce4-notifyd-config/main.c and xfce-notify-log-viewer.c, upstream 9031cd94.
// GPL-2.0-only. All settings and history operations go through guest services.
import type { WorkerContext, WorkerProgram, ProgramMessage } from '../../../vgtk/shell.ts';
import { migrateSettings, knownApplicationsProp, mutedApplicationsProp,
	deniedCriticalNotificationsProp, excludedFromLogApplicationsProp } from '../xfce-notify-common.ts';
import { readConfig, writeConfig, sensitivity, listThemes, knownApplications,
	setAppSwitch, forgetApplication, previewNotification, configProperties, type AppSwitch } from './model.ts';
import { ConfigAssets } from './assets.ts';
import { NotifyLogClient, LogViewerModel } from './history.ts';

export async function createConfigWorker(ctx: WorkerContext): Promise<WorkerProgram> {
	const { bus, xfconf, fs, env, garcon, launcher } = ctx.services;
	const channel = xfconf.channel('xfce4-notifyd');
	await migrateSettings(channel);
	await channel.prefetch();
	const client = new NotifyLogClient(bus);
	const assets = new ConfigAssets(ctx.services);
	let historyGeneration = 0;
	let historyPending: Promise<void> = Promise.resolve();
	let disposed = false;
	let queue: Promise<unknown> = Promise.resolve();
	const report = (error: unknown) => {
		if (!disposed) ctx.send('config-error', String(error));
	};
	const publishHistory = () => {
		const generation = ++historyGeneration;
		const snapshot = { entries: [...history.entries], hasUnread: history.hasUnread, loading: history.loading, exhausted: history.exhausted };
		historyPending = historyPending.then(async () => {
			if (disposed || generation !== historyGeneration) return;
			const entries = await Promise.all(snapshot.entries.map(async entry => ({ ...entry, ...await assets.history(entry) })));
			if (!disposed && generation === historyGeneration) ctx.send('history', { ...snapshot, entries });
		}).catch(report);
	};
	const history = new LogViewerModel(client, publishHistory, report);
	function serial(fn: () => Promise<void>): Promise<void> {
		const next = queue.then(async () => { if (!disposed) await fn(); });
		queue = next.catch(report);
		return next;
	}
	async function publishConfig() {
		const values = await readConfig(channel);
		const themes = await listThemes(fs, env, String(values['/theme']));
		if (!disposed) ctx.send('config', { values, sensitivity: sensitivity(values), themes, timezone: env.TZ || 'UTC', locale: env.LC_TIME || env.LC_ALL || env.LANG || 'C' });
	}
	async function publishApplications() {
		const counts = await client.counts().catch(error => { report(error); return new Map<string, number>(); });
		const apps = await knownApplications(channel, counts, await garcon.listApplications());
		const rows = await Promise.all(apps.map(async app => {
			return { ...app, iconUrl: await assets.application(app.id, app.icon) };
		}));
		if (!disposed) ctx.send('applications', rows);
	}
	async function publishDaemon() {
		const [running] = await bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus',
			'org.freedesktop.DBus', 'NameHasOwner', 's', ['org.freedesktop.Notifications']);
		let sound = false;
		if (running) {
			const [capabilities] = await bus.call('org.freedesktop.Notifications', '/org/freedesktop/Notifications',
				'org.freedesktop.Notifications', 'GetCapabilities', '', []);
			sound = Array.isArray(capabilities) && capabilities.includes('sound');
		}
		if (!disposed) ctx.send('daemon', { running: running === true, sound });
	}
	const properties = new Set<string>(configProperties);
	const appProperties = new Set([knownApplicationsProp, mutedApplicationsProp, deniedCriticalNotificationsProp, excludedFromLogApplicationsProp]);
	const changeId = channel.connect('property-changed', (_channel, path) => {
		void serial(async () => {
			if (properties.has(path)) await publishConfig();
			if (appProperties.has(path)) await publishApplications();
			if (path === '/theme') await previewNotification(bus);
			if (path === '/date-time-format' || path === '/date-time-custom-format') await history.refresh();
		}).catch(() => undefined);
	});
	const ownerUnsubscribe = bus.subscribe({ sender: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus',
		interfaceName: 'org.freedesktop.DBus', member: 'NameOwnerChanged' }, signal => {
		if (signal.args[0] === 'org.freedesktop.Notifications' || signal.args[0] === 'org.xfce.Notifyd')
			void serial(async () => { await publishDaemon(); await history.refresh(); await publishApplications(); }).catch(() => undefined);
	});
	const countsUnsubscribe = client.subscribe(signal => {
		if (['RowAdded', 'RowDeleted', 'Truncated', 'Cleared'].includes(signal.member ?? ''))
			void serial(publishApplications).catch(() => undefined);
	});
	const appsUnsubscribe = garcon.subscribe(() => { void serial(publishApplications).catch(() => undefined); });
	async function dispose() {
		disposed = true;
		channel.disconnect(changeId);
		ownerUnsubscribe(); countsUnsubscribe(); appsUnsubscribe();
		await Promise.all([queue, history.dispose(), historyPending]);
		assets.dispose();
	}
	async function receive(message: ProgramMessage) {
		await serial(async () => {
			const payload = message.payload;
			const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
			switch (message.type) {
				case 'ready':
					await publishConfig(); await publishDaemon(); await publishApplications();
					const names = ['window-close-symbolic', 'help-browser', 'dialog-information-symbolic', 'view-refresh-symbolic', 'edit-clear-symbolic', 'checkbox-checked-symbolic', 'edit-delete-symbolic', 'edit-clear'];
					const sizes = [16, 16, 16, 16, 16, 16, 16, 48];
					const iconEntries = await Promise.all(names.map(async (name, i) => [name, await assets.icon(name, sizes[i])]));
					ctx.send('icons', Object.fromEntries(iconEntries));
					await history.refresh().catch(report); await historyPending; break;
				case 'set-property':
					await writeConfig(channel, String(data.path), data.value); await publishConfig(); break;
				case 'preview': await previewNotification(bus); break;
				case 'help': await launcher.openUri('https://docs.xfce.org/apps/xfce4-notifyd/start'); break;
				case 'application-toggle':
					if (typeof data.active !== 'boolean') throw Error('Invalid switch value');
					await setAppSwitch(channel, String(data.id), String(data.toggle) as AppSwitch, data.active);
					await publishApplications(); break;
				case 'application-forget': await forgetApplication(channel, String(data.id)); await publishApplications(); break;
				case 'history-refresh': await history.refresh(); break;
				case 'history-more': await history.more(); break;
				case 'history-read': case 'history-delete': {
					if (!Array.isArray(data.ids) || !data.ids.every(id => typeof id === 'string')) throw Error('Invalid log selection');
					if (message.type === 'history-read') await client.markRead(data.ids);
					else await client.delete(data.ids);
					break;
				}
				case 'history-read-all': await client.markAllRead(); break;
				case 'history-clear-prompt': ctx.send('cache-size', await assets.cacheSize()); break;
				case 'history-clear':
					if (data.includeCache === true) await assets.clearCache();
					await client.clear(); break;
				default: throw Error('Unknown notification settings action: ' + message.type);
			}
		}).catch(() => undefined);
	}
	return { receive, dispose };
}
