// xfce4-notifyd-config/main.c and xfce-notify-log-viewer.c, upstream 9031cd94.
// GPL-2.0-only. All settings and history operations go through guest services.
import type { WorkerContext, WorkerProgram, ProgramMessage } from '../../../vgtk/shell.ts';
import { migrateSettings, knownApplicationsProp, mutedApplicationsProp,
	deniedCriticalNotificationsProp, excludedFromLogApplicationsProp } from '../xfce-notify-common.ts';
import { readConfig, writeConfig, sensitivity, listThemes, knownApplications,
	setAppSwitch, forgetApplication, previewNotification, configProperties, type AppSwitch } from './model.ts';
import { NotifyLogClient, LogViewerModel } from './history.ts';

export async function createConfigWorker(ctx: WorkerContext): Promise<WorkerProgram> {
	const { bus, xfconf, fs, env, garcon, icons, launcher } = ctx.services;
	const channel = xfconf.channel('xfce4-notifyd');
	await migrateSettings(channel);
	await channel.prefetch();
	const client = new NotifyLogClient(bus);
	let disposed = false;
	let queue: Promise<unknown> = Promise.resolve();
	const report = (error: unknown) => {
		if (!disposed) ctx.send('config-error', String(error));
	};
	const publishHistory = () => {
		if (!disposed) ctx.send('history', {
			entries: history.entries.map(entry => ({ ...entry })),
			hasUnread: history.hasUnread, loading: history.loading, exhausted: history.exhausted,
		});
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
		if (!disposed) ctx.send('config', { values, sensitivity: sensitivity(values), themes });
	}
	async function publishApplications() {
		const counts = await client.counts().catch(error => { report(error); return new Map<string, number>(); });
		const apps = await knownApplications(channel, counts, await garcon.listApplications());
		const rows = await Promise.all(apps.map(async app => {
			const icon = await icons.lookup(app.icon || 'application-x-executable', 32, 1).catch(() => undefined);
			return { ...app, iconUrl: icon?.url ?? null };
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
		await Promise.all([queue, history.dispose()]);
	}
	async function receive(message: ProgramMessage) {
		await serial(async () => {
			const payload = message.payload;
			const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
			switch (message.type) {
				case 'ready':
					await publishConfig(); await publishDaemon(); await publishApplications();
					await history.refresh().catch(report); break;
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
				case 'history-clear': await client.clear(); break;
				default: throw Error('Unknown notification settings action: ' + message.type);
			}
		}).catch(() => undefined);
	}
	return { receive, dispose };
}
