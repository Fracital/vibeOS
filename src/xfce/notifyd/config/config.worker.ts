// xfce4-notifyd-config/main.c and xfce-notify-log-viewer.c, upstream 9031cd94.
// GPL-2.0-only. All settings and history operations go through guest services.
import type { WorkerContext, WorkerProgram, ProgramMessage } from '../../../vgtk/shell.ts';
import { migrateSettings, knownApplicationsProp, mutedApplicationsProp, isNotificationLink,
	deniedCriticalNotificationsProp, excludedFromLogApplicationsProp } from '../xfce-notify-common.ts';
import { readConfig, writeConfig, sensitivity, listThemes, knownApplications, normalizeConfig, themeChanged,
	updateAppSwitches, setAppSwitch, forgetApplication, PreviewSender, configProperties,
	type AppSwitch, type KnownApplication } from './model.ts';
import { ConfigAssets } from './assets.ts';
import { NotifyLogClient, LogViewerModel } from './history.ts';
import { loadGuestZone } from './guest-zone.ts';
import { helpUri, readAutoOnline, writeAutoOnline } from './help.ts';

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export async function createConfigWorker(ctx: WorkerContext): Promise<WorkerProgram> {
	const { bus, xfconf, fs, env, garcon, launcher } = ctx.services;
	const channel = xfconf.channel('xfce4-notifyd');
	await migrateSettings(channel);
	await channel.prefetch();
	await normalizeConfig(channel);
	// The theme list is read once, when the dialog is built.
	let themes = await listThemes(fs, env);
	const localZone = await loadGuestZone(fs, env);
	const client = new NotifyLogClient(bus);
	const assets = new ConfigAssets(ctx.services);
	const preview = new PreviewSender(bus, (ctx as WorkerContext & { pid?: number }).pid);
	let apps: (KnownApplication & { iconUrl: string | null })[] = [];
	let historyGeneration = 0;
	let historyPending: Promise<void> = Promise.resolve();
	let disposed = false;
	let queue: Promise<unknown> = Promise.resolve();
	const report = (error: unknown) => {
		if (!disposed) ctx.send('config-error', String(error));
	};
	const publishHistory = () => {
		const generation = ++historyGeneration;
		const snapshot = { entries: [...history.entries], hasUnread: history.hasUnread, canClear: history.canClear, loading: history.loading, exhausted: history.exhausted };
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
		if (!disposed) ctx.send('config', { values, sensitivity: sensitivity(values), themes, ...localZone, locale: env.LC_ALL || env.LC_TIME || env.LANG || 'C' });
	}
	// xfce4_notifyd_known_applications_changed: GetAppIdCounts and a full
	// rebuild only when known_applications changes. Log signals and desktop
	// file changes do not refresh the counts or names.
	async function rebuildApplications() {
		const counts = await client.counts().catch(error => { report(error); return new Map<string, number>(); });
		const rows = await knownApplications(channel, counts, await garcon.listApplications());
		apps = await Promise.all(rows.map(async app => ({ ...app, iconUrl: app.sensitive ? await assets.application(app.id, app.icon) : null })));
		if (!disposed) ctx.send('applications', { rows: apps.map(app => ({ ...app })), rebuild: true });
	}
	function updateApplications(path: string, value: unknown) {
		apps = updateAppSwitches(apps, path, value) as typeof apps;
		if (!disposed) ctx.send('applications', { rows: apps.map(app => ({ ...app })), rebuild: false });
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
	// xfce_notifyd_config_show_notification_preview: a failed show opens
	// xfce_dialog_show_error with "Notification preview failed".
	async function showPreview() {
		try { await preview.send(); }
		catch (error) { if (!disposed) ctx.send('preview-error', message(error)); }
	}
	// xfce_dialog_show_help_uri: xfce-open --launch WebBrowser 'uri', and on
	// failure an error dialog.
	async function openHelp() {
		try { await launcher.spawn(['xfce-open', '--launch', 'WebBrowser', helpUri(env)]); }
		catch (error) { if (!disposed) ctx.send('help-error', message(error)); }
	}
	const properties = new Set<string>(configProperties);
	const switchProperties = new Set([mutedApplicationsProp, deniedCriticalNotificationsProp, excludedFromLogApplicationsProp]);
	const changeId = channel.connect('property-changed', (_channel, path, value) => {
		void serial(async () => {
			let showThemePreview = false;
			if (path === '/theme') {
				const change = themeChanged(themes, value);
				themes = change.themes; showThemePreview = change.preview;
			}
			if (properties.has(path)) await publishConfig();
			if (path === knownApplicationsProp) await rebuildApplications();
			else if (switchProperties.has(path)) updateApplications(path, value);
			if (showThemePreview) await showPreview();
			if (path === '/date-time-format' || path === '/date-time-custom-format') await history.refresh();
		}).catch(() => undefined);
	});
	// g_bus_watch_name (org.freedesktop.Notifications) drives the "not
	// running" info bar; libnotify asks the new owner for its spec version.
	const ownerUnsubscribe = bus.subscribe({ sender: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus',
		interfaceName: 'org.freedesktop.DBus', member: 'NameOwnerChanged' }, signal => {
		if (signal.args[0] !== 'org.freedesktop.Notifications') return;
		preview.ownerChanged();
		void serial(publishDaemon).catch(() => undefined);
	});
	async function dispose() {
		disposed = true;
		channel.disconnect(changeId);
		ownerUnsubscribe();
		await Promise.all([queue, history.dispose(), historyPending]);
		assets.dispose();
	}
	async function receive(message: ProgramMessage) {
		await serial(async () => {
			const payload = message.payload;
			const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
			switch (message.type) {
				case 'ready': {
					await publishConfig(); await publishDaemon(); await rebuildApplications();
					const names = ['window-close-symbolic', 'help-browser', 'dialog-information-symbolic', 'view-refresh-symbolic', 'edit-clear-symbolic', 'checkbox-checked-symbolic', 'edit-delete-symbolic', 'edit-delete', 'edit-clear', 'dialog-question', 'dialog-error'];
					const sizes = [16, 16, 16, 16, 16, 16, 16, 16, 48, 48, 48];
					const iconEntries = await Promise.all(names.map(async (name, i) => [name, await assets.icon(name, sizes[i])]));
					ctx.send('icons', Object.fromEntries(iconEntries));
					await history.refresh().catch(report); await historyPending; break;
				}
				case 'set-property':
					await writeConfig(channel, String(data.path), data.value); await publishConfig(); break;
				case 'preview': await showPreview(); break;
				case 'help':
					if (await readAutoOnline(fs, env)) await openHelp();
					else ctx.send('help-prompt');
					break;
				case 'help-auto': await writeAutoOnline(fs, env, data.active === true); break;
				case 'help-open': await openHelp(); break;
				case 'open-link':
					if (typeof data.uri === 'string' && isNotificationLink(data.uri)) await launcher.openUri(data.uri);
					break;
				case 'application-toggle':
					if (typeof data.active !== 'boolean') throw Error('Invalid switch value');
					await setAppSwitch(channel, String(data.id), String(data.toggle) as AppSwitch, data.active);
					break;
				case 'application-forget': await forgetApplication(channel, String(data.id)); break;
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
