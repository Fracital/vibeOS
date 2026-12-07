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
	iconPixmapSize?: { width: number; height: number };
	iconResolved: boolean;
	actionIcons: (string | undefined)[];
}

// g_themed_icon_new_with_default_fallbacks: the name, its dash-stripped
// prefixes, then the -symbolic variant of each. GtkIconHelper shows
// image-missing when none of them exists.
export function themedIconNames(name: string): string[] {
	const symbolic = name.endsWith('-symbolic');
	const base = symbolic ? name.slice(0, -9) : name;
	const names = [name];
	for (let last = base; last.includes('-');) {
		last = last.slice(0, last.lastIndexOf('-'));
		names.push(symbolic ? last + '-symbolic' : last);
	}
	const variants = names.map(n => n.endsWith('-symbolic') ? n.slice(0, -9) : n + '-symbolic').filter(n => !names.includes(n));
	return [...names, ...variants, 'image-missing'];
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
	// opt-in native extension; the wasm baseline has no sound support.
	options: { sound?: boolean } = {},
): Promise<NotifydWorkerHandle> {
	const { services, send } = context;
	const active = new Map<number, Active>();
	const audio = new Map<number, string>();
	let nextAudioId = 1;
	let stopped = false;
	let initialBoot = true;
	let deferredTheme: string | undefined;
	let deferredThemeTimer: ReturnType<typeof setTimeout> | undefined;
	const flushDeferredTheme = () => {
		if (deferredThemeTimer !== undefined) {
			clearTimeout(deferredThemeTimer);
			deferredThemeTimer = undefined;
		}
		if (stopped || deferredTheme === undefined) return;
		const theme = deferredTheme;
		deferredTheme = undefined;
		void themeProvider.change(theme);
	};
	let releaseBus: (() => Promise<void>) | undefined;
	let unsubscribe = () => {};
	const reportError = (error: unknown) => console.error('notifyd:', error);
	const themeProvider = new NotifydTheme(getNotifydThemeEngine(services),
		(theme, css) => send('theme', { theme, css: css ?? null }), reportError,
		theme => send('theme-name', { theme }));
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
			iconPixbuf: !!entry.iconPixmapSize, iconResolved: entry.iconResolved,
			iconPixmapSize: entry.iconPixmapSize,
			actions: p.actions.actions.map((a, index) => ({
				id: a.id, label: a.label, iconUrl: entry.actionIcons[index] ?? null,
			})),
			gaugeValue: p.gaugeValue, gaugeValueSet: p.gaugeValueSet,
			urgency: p.urgency, showTextWithGauge: entry.config.showTextWithGauge,
			minWidth: entry.config.minWidthEnabled ? entry.config.minWidth : 0,
			opacity: popup.opacity, slide: popup.slide, location: entry.config.notifyLocation,
		});
	}

	// reserved_rectangles: per monitor, in placement order. The overlap
	// search takes the first intersecting rectangle, and a window placed
	// again moves to the end, so the order changes where the next one lands.
	const reserved = new Map<string, Popup[]>();
	function unreserve(popup: Popup): void {
		for (const [monitorId, list] of reserved) {
			const index = list.indexOf(popup);
			if (index >= 0) list.splice(index, 1);
			if (!list.length) reserved.delete(monitorId);
		}
	}

	function position(entry: Active, popup: Popup): void {
		if (!popup.size) return;
		unreserve(popup);
		const workarea = popup.monitor.workarea;
		const list = reserved.get(popup.monitor.id) ?? [];
		popup.geometry = placeNotificationWindow(popup.size, workarea, entry.config.notifyLocation,
			list.map(other => other.geometry).filter((geometry): geometry is Rectangle => !!geometry));
		list.push(popup);
		reserved.set(popup.monitor.id, list);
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
				// xfce_notify_window_set_icon_name: an absolute path or file://
				// URI is a file icon or nothing; any other name is a themed icon.
				const name = properties.iconName;
				const file = iconFilePath(name);
				if (file) {
					const opened = await services.fs.openUrl(file);
					url = opened.url;
					releaseId = opened.releaseId;
				} else if (!name.startsWith('/') && !name.startsWith('file://')) {
					// GTK tries every name in one theme before the next theme;
					// the lookup service takes one name, so names go one by one.
					for (const candidate of themedIconNames(name)) {
						url = (await services.icons.lookup(candidate, 48))?.url;
						if (url) break;
					}
				}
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
		entry.iconPixmapSize = url && properties.iconPixmap ? { width: properties.iconPixmap.width, height: properties.iconPixmap.height } : undefined;
		entry.iconResolved = true;
		entry.actionIcons = actionIcons;
		for (const popup of entry.popups.values()) sendPopup(entry, popup);
	}

	// xfce_notify_daemon_screen_changed and update_workarea_positions.
	function updateMonitors(monitors: MonitorInfo[]): void {
		for (const entry of active.values()) {
			const id = entry.notification.id;
			const existing = [...entry.popups.values()];
			const available = existing.filter(popup => monitors.some(monitor => monitor.id === popup.monitor.id));
			// Windows are only created by Notify, so a new monitor gets none, even
			// for all-monitors. A window whose monitor is gone is placed with
			// monitor index 0 (xfce_notify_daemon_get_monitor_index). A
			// notification that never had a monitor is shown now.
			const targets = !existing.length
				? selectMonitors(monitors, services.display.activeMonitor(), entry.config.showNotificationsOn)
				: available.length
					? available.map(popup => monitors.find(monitor => monitor.id === popup.monitor.id)!)
					: monitors.slice(0, 1);
			if (existing.length && !available.length && targets.length) {
				// the same window, with its running timer, moves to monitor 0.
				const [oldId, kept] = entry.popups.entries().next().value!;
				unreserve(kept);
				entry.popups.delete(oldId);
				send('remove', { id, monitorId: oldId });
				daemon.moveWindow(id, oldId, targets[0].id);
				kept.monitor = targets[0];
				kept.size = undefined;
				entry.popups.set(targets[0].id, kept);
				sendPopup(entry, kept);
			}
			for (const [monitorId, popup] of entry.popups) {
				if (!targets.some(target => target.id === monitorId)) {
					unreserve(popup);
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
		// The lists are emptied, then g_tree_foreach places every window again
		// in the tree's descending ID order.
		reserved.clear();
		for (const entry of [...active.values()].sort((a, b) => b.notification.id - a.notification.id)) {
			for (const popup of entry.popups.values()) position(entry, popup);
		}
	}

	const desktopIcon = async (desktopId: string) => getDesktopIcon(desktopId, await services.garcon.listApplications());
	const daemon = new XfceNotifyDaemon({
		settings: services.xfconf.channel('xfce4-notifyd'),
		monitorIds: config => selectMonitors(services.display.monitors(), services.display.activeMonitor(), config.showNotificationsOn).map(monitor => monitor.id),
		log,
		sound: options.sound === true,
		desktopIcon,
		cacheIcon: async (data, path, icon, desktopId) => {
			try { return await cacheLogIcon(services.fs, services.env, data, path, icon, desktopId, desktopIcon); }
			catch (error) { reportError(error); return null; }
		},
		reportError,
		events: {
			show(notification, config) {
				flushDeferredTheme();
				const entry: Active = { notification, config, popups: new Map(), version: 1, iconResolved: false, actionIcons: [] };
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
				// the old icon stays until the new one is resolved; upstream
				// sets both icon properties within one thawed update.
				entry.iconResolved = false;
				entry.actionIcons = [];
				for (const popup of entry.popups.values()) sendPopup(entry, popup);
				void resolveIcons(entry);
			},
			remove(id) {
				const entry = active.get(id);
				if (!entry) return;
				active.delete(id);
				for (const popup of entry.popups.values()) unreserve(popup);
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
			theme: theme => {
				if (initialBoot) {
					deferredTheme = theme;
					return;
				}
				void themeProvider.change(theme);
			},
			sound: (_, sound) => { void playSound(sound); },
		},
	});

	let disposal: Promise<void> | undefined;
	function dispose(): Promise<void> {
		if (disposal) return disposal;
		stopped = true;
		if (deferredThemeTimer !== undefined) {
			clearTimeout(deferredThemeTimer);
			deferredThemeTimer = undefined;
		}
		deferredTheme = undefined;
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
		initialBoot = false;
		// Compile notifyd's theme after the shell settles so it does not starve
		// xfce4-panel and xfdesktop on the shared boot worker before first paint.
		if (deferredTheme !== undefined) {
			deferredThemeTimer = setTimeout(flushDeferredTheme, 1500);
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
