// Shell worker integration for the xfce4-notifyd 9031cd94 daemon port.
// Widget measurement arrives from the view; placement and lifetime remain here.

import type { WorkerContext, WorkerProgram, ProgramMessage } from '../../vgtk/shell.ts';
import { isNotificationLink } from './xfce-notify-common.ts';
import type { MonitorInfo } from '../../vgtk/display.ts';
import { XfceNotifyDaemon, placeNotificationWindow, type DaemonSettings, type Rectangle } from './xfce-notify-daemon.ts';
import { translateGeometry, slideDirection } from './xfce-notify-window.ts';
import type { XfceNotification } from './xfce-notification.ts';
import { getDesktopIcon, iconFilePath, pixbufDataUrl, cacheLogIcon } from './xfce-notify-log-util.ts';
import { actionInvoked, notificationClosed, registerNotifyd, type NotifydBus } from './notifyd-bus.ts';
import { XfceNotifyLog, type LogStorage } from './xfce-notify-log.ts';
import { NotifydTheme, getNotifydThemeEngine } from './notifyd-theme.ts';
import { resolveNotificationSound, type NotificationSound } from './notifyd-sound.ts';
import { emitLogSignal } from './xfce-notify-daemon-log.ts';

interface Popup {
	monitor: MonitorInfo;
	geometry?: Rectangle;
	size?: { width: number; height: number };
	ltr: boolean;
	opacity: number;
	slide: number;
}
interface Active {
	notification: XfceNotification;
	config: Readonly<DaemonSettings>;
	popups: Map<string, Popup>;
	version: number;
	releaseId?: string;
	iconUrl?: string;
	actionIcons: (string | undefined)[];
}

export function selectMonitors(monitors: MonitorInfo[], active: string | undefined, showOn: number): MonitorInfo[] {
	if (showOn === 2) return monitors;
	const primary = monitors.find(monitor => monitor.primary) ?? monitors[0];
	const selected = showOn === 0 ? monitors.find(monitor => monitor.id === active) ?? primary : primary;
	return selected ? [selected] : [];
}

export async function createWorker(context: WorkerContext): Promise<WorkerProgram> {
	return createNotifydWorker(context);
}

// Persistent SQLite storage is injected by the native port descriptor.
export interface NotifydWorkerHandle extends WorkerProgram {
	dispose(): Promise<void>;
}

export async function createNotifydWorker(
	context: WorkerContext,
	storage?: LogStorage,
	bus: NotifydBus = context.services.bus,
	onQuit?: () => void,
): Promise<NotifydWorkerHandle> {
	const { services, send } = context;
	const active = new Map<number, Active>();
	const audio = new Map<number, string>();
	let nextAudioId = 1;
	let stopped = false;
	let releaseBus: (() => Promise<void>) | undefined;
	let unsubscribe = () => {};
	const reportError = (error: unknown) => console.error('notifyd:', error);
	const themeProvider = new NotifydTheme(getNotifydThemeEngine(services),
		(theme, css) => send('theme', { theme, css: css ?? null }), reportError);
	const log = storage ? new XfceNotifyLog(storage, signal => emitLogSignal(bus, signal), reportError) : undefined;

	async function playSound(sound: NotificationSound): Promise<void> {
		try {
			const theme = await services.xfconf.channel('xsettings').getProperty('/Net/SoundThemeName', 'freedesktop') ?? 'freedesktop';
			const path = await resolveNotificationSound(services.fs, services.env, sound, theme);
			if (!path || stopped) return;
			const opened = await services.fs.openUrl(path);
			if (stopped) { services.fs.releaseUrl(opened.releaseId); return; }
			const token = nextAudioId++;
			audio.set(token, opened.releaseId);
			send('sound', { token, url: opened.url });
		} catch (error) { reportError(error); }
	}

	function releaseSound(token: number): void {
		const releaseId = audio.get(token);
		if (releaseId !== undefined) {
			audio.delete(token);
			services.fs.releaseUrl(releaseId);
		}
	}

	function sendPopup(entry: Active, popup: Popup): void {
		const p = entry.notification.properties;
		send('bubble', {
			id: entry.notification.id, monitorId: popup.monitor.id, version: entry.version,
			summary: p.summary, body: p.body, iconOnly: p.iconOnly, iconUrl: entry.iconUrl ?? null,
			actions: p.actions.actions.map((a, index) => ({
				id: a.id, label: a.label, iconUrl: entry.actionIcons[index] ?? null,
			})),
			gaugeValue: p.gaugeValue, gaugeValueSet: p.gaugeValueSet,
			urgency: p.urgency, showTextWithGauge: entry.config.showTextWithGauge,
			minWidth: entry.config.minWidthEnabled ? entry.config.minWidth : 0,
			opacity: popup.opacity, slide: popup.slide, location: entry.config.notifyLocation,
		});
	}

	function position(entry: Active, popup: Popup): void {
		if (!popup.size) return;
		const workarea = popup.monitor.workarea;
		const reserved = [...active.values()].filter(other => other !== entry)
			.map(other => other.popups.get(popup.monitor.id)?.geometry)
			.filter((geometry): geometry is Rectangle => !!geometry);
		popup.geometry = placeNotificationWindow(popup.size, workarea, entry.config.notifyLocation, reserved);
		const g = translateGeometry(popup.geometry, workarea, entry.config.notifyLocation, popup.ltr);
		const direction = slideDirection(entry.config.notifyLocation, popup.ltr);
		const edgeDistance = direction > 0 ? popup.monitor.x + popup.monitor.width - g.x - g.width : g.x - popup.monitor.x;
		daemon.measure(entry.notification.id, g.width, popup.monitor.id, edgeDistance);
		send('position', { id: entry.notification.id, monitorId: popup.monitor.id, x: g.x, y: g.y, width: g.width, height: g.height });
	}

	function releaseIcon(entry: Active): void {
		if (entry.releaseId !== undefined) services.fs.releaseUrl(entry.releaseId);
		entry.releaseId = undefined;
	}

	async function resolveIcons(entry: Active): Promise<void> {
		const version = entry.version;
		const properties = entry.notification.properties;
		const valid = () => !stopped && active.get(entry.notification.id) === entry && entry.version === version;
		let url: string | undefined;
		let releaseId: string | undefined;
		try {
			if (properties.iconPixmap) url = await pixbufDataUrl(properties.iconPixmap);
			else if (properties.iconName) {
				const file = iconFilePath(properties.iconName);
				if (file) {
					const opened = await services.fs.openUrl(file);
					url = opened.url;
					releaseId = opened.releaseId;
				} else url = (await services.icons.lookup(properties.iconName, 48))?.url;
			}
		} catch (error) { reportError(error); }
		const actionIcons = await Promise.all(properties.actions.actions.map(async action => {
			const name = properties.actions.idsAreIconNames ? action.id : action.label === '' ? 'emblem-default-symbolic' : '';
			if (!name) return undefined;
			try { return (await services.icons.lookup(name, 16))?.url; }
			catch (error) { reportError(error); return undefined; }
		}));
		if (!valid()) {
			if (releaseId !== undefined) services.fs.releaseUrl(releaseId);
			return;
		}
		releaseIcon(entry);
		entry.releaseId = releaseId;
		entry.iconUrl = url;
		entry.actionIcons = actionIcons;
		for (const popup of entry.popups.values()) sendPopup(entry, popup);
	}

	function updateMonitors(monitors: MonitorInfo[]): void {
		for (const entry of active.values()) {
			const id = entry.notification.id;
			const existing = [...entry.popups.values()];
			const available = existing.filter(popup => monitors.some(monitor => monitor.id === popup.monitor.id));
			const targets = entry.config.showNotificationsOn === 2 || !available.length
				? selectMonitors(monitors, services.display.activeMonitor(), entry.config.showNotificationsOn)
				: available.map(popup => monitors.find(monitor => monitor.id === popup.monitor.id)!);
			for (const [monitorId] of entry.popups) {
				if (!targets.some(target => target.id === monitorId)) {
					entry.popups.delete(monitorId);
					daemon.removeWindow(id, monitorId);
					send('remove', { id, monitorId });
				}
			}
			for (const monitor of targets) {
				const popup = entry.popups.get(monitor.id);
				if (popup) {
					popup.monitor = monitor;
					popup.geometry = undefined;
				} else {
					const created = { monitor, ltr: true, opacity: entry.config.initialOpacity, slide: 0 };
					entry.popups.set(monitor.id, created);
					sendPopup(entry, created);
					daemon.addWindow(id, monitor.id);
				}
			}
		}
		for (const entry of active.values()) {
			for (const popup of entry.popups.values()) position(entry, popup);
		}
	}

	const desktopIcon = async (desktopId: string) => getDesktopIcon(desktopId, await services.garcon.listApplications());
	const daemon = new XfceNotifyDaemon({
		settings: services.xfconf.channel('xfce4-notifyd'),
		monitorIds: config => selectMonitors(services.display.monitors(), services.display.activeMonitor(), config.showNotificationsOn).map(monitor => monitor.id),
		log,
		desktopIcon,
		cacheIcon: async (data, path, icon, desktopId) => {
			try { return await cacheLogIcon(services.fs, services.env, data, path, icon, desktopId, desktopIcon); }
			catch (error) { reportError(error); return null; }
		},
		reportError,
		events: {
			show(notification, config) {
				const entry: Active = { notification, config, popups: new Map(), version: 1, actionIcons: [] };
				active.set(notification.id, entry);
				for (const monitor of selectMonitors(services.display.monitors(), services.display.activeMonitor(), config.showNotificationsOn)) {
					const popup = { monitor, ltr: true, opacity: config.initialOpacity, slide: 0 };
					entry.popups.set(monitor.id, popup);
					sendPopup(entry, popup);
				}
				void resolveIcons(entry);
			},
			update(notification) {
				const entry = active.get(notification.id);
				if (!entry) return;
				entry.version++;
				entry.iconUrl = undefined;
				entry.actionIcons = [];
				for (const popup of entry.popups.values()) sendPopup(entry, popup);
				void resolveIcons(entry);
			},
			remove(id) {
				const entry = active.get(id);
				if (!entry) return;
				active.delete(id);
				send('remove', { id });
				releaseIcon(entry);
			},
			opacity(id, value, monitorId) {
				const popup = active.get(id)?.popups.get(monitorId ?? '');
				if (popup) popup.opacity = value;
				send('opacity', { id, monitorId, value });
			},
			slide(id, pixels, monitorId) {
				const popup = active.get(id)?.popups.get(monitorId ?? '');
				if (popup) popup.slide = pixels;
				send('slide', { id, monitorId, pixels });
			},
			closed: (id, reason) => notificationClosed(bus, id, reason),
			actionInvoked: (id, action) => actionInvoked(bus, id, action),
			theme: theme => { void themeProvider.change(theme); },
			sound: (_, sound) => { void playSound(sound); },
		},
	});

	let disposal: Promise<void> | undefined;
	function dispose(): Promise<void> {
		if (disposal) return disposal;
		stopped = true;
		unsubscribe();
		themeProvider.dispose();
		for (const token of audio.keys()) { send('sound-stop', { token }); releaseSound(token); }
		daemon.dispose();
		disposal = (async () => {
			try { if (log) await log.dispose(); }
			finally { if (releaseBus) await releaseBus(); }
		})();
		return disposal;
	}

	try {
		await daemon.loadConfig();
		await themeProvider.ready();
		if (daemon.config.notificationLog && !storage) {
			throw new Error('Native notifyd requires persistent history storage when notification logging is enabled');
		}
		unsubscribe = services.display.subscribe(updateMonitors);
		releaseBus = await registerNotifyd(bus, daemon, () => {
			void dispose().catch(reportError).finally(onQuit);
		}, log);
	} catch (error) {
		await dispose();
		throw error;
	}

	return {
		receive(message: ProgramMessage) {
			if (stopped || !message.payload || typeof message.payload !== 'object' || Array.isArray(message.payload)) return;
			const payload = message.payload as Record<string, unknown>;
			if (message.type === 'sound-ended' && typeof payload.token === 'number') {
				releaseSound(payload.token);
				if (typeof payload.error === 'string') reportError(Error('Notification sound: ' + payload.error));
				return;
			}
			const { id, monitorId, version, width, height, ltr, action } = payload;
			if (typeof id !== 'number') return;
			const entry = active.get(id);
			if (!entry || version !== entry.version) return;
			if (message.type === 'measure' && typeof monitorId === 'string' &&
				typeof width === 'number' && width > 0 && Number.isFinite(width) &&
				typeof height === 'number' && height > 0 && Number.isFinite(height)) {
				const popup = entry.popups.get(monitorId);
				if (!popup) return;
				if (popup.size?.width === width && popup.size.height === height && popup.ltr === (ltr !== false)) return;
				popup.size = { width, height };
				popup.ltr = ltr !== false;
				position(entry, popup);
			} else if (message.type === 'motion') daemon.pointerMotion(id, typeof monitorId === 'string' ? monitorId : undefined);
			else if (message.type === 'leave') daemon.pointerLeave(id, typeof monitorId === 'string' ? monitorId : undefined);
			else if (message.type === 'dismiss') daemon.dismiss(id, typeof monitorId === 'string' ? monitorId : undefined);
			else if (message.type === 'action' && typeof action === 'string') daemon.clickAction(id, action, typeof monitorId === 'string' ? monitorId : undefined);
			else if (message.type === 'link' && typeof payload.uri === 'string' && isNotificationLink(payload.uri)) {
				return services.launcher.openUri(payload.uri);
			}
		},
		dispose,
	};
}
