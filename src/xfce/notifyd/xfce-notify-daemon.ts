// upstream xfce4-notifyd/xfce-notify-daemon.c, xfce4-notifyd 9031cd94
// Copyright (c) 2008-2023 Brian Tarricone, 2009 Jerome Guelfucci,
// 2015 Ali Abdallah; GPL-2.0-only, see COPYING.
// GObject and generated GDBus skeleton boilerplate omitted. Monitor placement,
// theme providers and bus-name acquisition are separate view/worker stages.
// g_utf8_casefold is approximated by JS upper then lower casing.

import {
	CloseReason, Urgency, deniedCriticalNotificationsProp, displayFields,
	enumValueFromNick, excludedFromLogApplicationsProp, knownApplicationsProp,
	logLevelApps, logLevels, migrateSettings, mutedApplicationsProp, positions, showOn,
	settingsVariantValue, type SettingsChannel,
} from './xfce-notify-common.ts';
import { XfceNotification, type NotificationProperties } from './xfce-notification.ts';
import { XfceNotifyWindow, type Clock } from './xfce-notify-window.ts';
import { type NotificationActions } from './xfce-notify-types.ts';
import type { NotificationSound } from './notifyd-sound.ts';
import { pixbufFromImageData, type ImageDataHint } from './xfce-notify-log-util.ts';

export interface Rectangle {
	x: number;
	y: number;
	width: number;
	height: number;
}

const space = 16;

function intersects(a: Rectangle, b: Rectangle): boolean {
	return a.x < b.x + b.width && a.x + a.width > b.x &&
		a.y < b.y + b.height && a.y + a.height > b.y;
}

export function placeNotificationWindow(
	allocation: Pick<Rectangle, 'width' | 'height'>,
	workarea: Rectangle,
	location: number,
	reserved: readonly Rectangle[],
): Rectangle {
	const widgetGeom = { x: space, y: space, ...allocation };
	const isCenter = location === 4 || location === 5;
	let pastCenter = false;
	let maxWidth = 0;

	while (true) {
		if (isCenter && !pastCenter && widgetGeom.x + widgetGeom.width > Math.floor(workarea.width / 2)) {
			widgetGeom.x = Math.floor(workarea.width / 2) + space;
			pastCenter = true;
		}
		const overlapRect = reserved.find((rectangle) => intersects(rectangle, widgetGeom));
		if (!overlapRect) break;
		if (overlapRect.x === widgetGeom.x && overlapRect.width > maxWidth) maxWidth = overlapRect.width;
		widgetGeom.y = overlapRect.y + overlapRect.height + space;
		if (widgetGeom.y + widgetGeom.height > workarea.height) {
			widgetGeom.x += maxWidth + space;
			widgetGeom.y = space;
			maxWidth = 0;
			if (widgetGeom.x + widgetGeom.width > workarea.width) {
				widgetGeom.x = space;
				widgetGeom.y = space;
				break;
			}
		}
	}
	return widgetGeom;
}

// a{sv} entries in message order. Upstream walks the dictionary with
// g_variant_iter, so a repeated key is seen once per occurrence.
export type NotificationHints = Record<string, unknown> | readonly (readonly [string, unknown])[];

export interface NotificationRequest {
	appName: string;
	replacesId: number;
	appIcon: string;
	summary: string;
	body: string;
	actions: string[];
	hints: NotificationHints;
	expireTimeout: number;
}

export interface LogEntry {
	appId: string;
	summary: string;
	body: string;
	iconId: string | null;
	expireTimeout: number;
	actions: NotificationActions;
}

// Storage implementation is injected. Do not overwrite the wasm SQLite log.
export interface NotificationLog {
	insert(entry: LogEntry): string;
	truncate(count: number): void;
	markRead(id: string): void;
}

export interface NotifyDaemonEvents {
	show(notification: XfceNotification, config: Readonly<DaemonSettings>): void;
	update(notification: XfceNotification): void;
	remove(id: number): void;
	opacity(id: number, value: number, monitorId?: string): void;
	slide(id: number, pixels: number, monitorId?: string): void;
	closed(id: number, reason: CloseReason): void;
	actionInvoked(id: number, action: string): void;
	theme(theme: string): void;
	sound?(id: number, sound: NotificationSound): void;
}

export interface DaemonSettings {
	minWidthEnabled: boolean;
	minWidth: number;
	expireTimeoutEnabled: boolean;
	expireTimeout: number;
	expireTimeoutAllowOverride: boolean;
	initialOpacity: number;
	notifyLocation: number;
	doFadeout: boolean;
	doSlideout: boolean;
	showTextWithGauge: boolean;
	muteSounds: boolean;
	showNotificationsOn: number;
	displayFields: number;
	doNotDisturb: boolean;
	gaugeIgnoresDnd: boolean;
	notificationLog: boolean;
	logLevel: number;
	logLevelApps: number;
	logMaxSizeEnabled: boolean;
	logMaxSize: number;
	windowsUseOverrideRedirect: boolean;
}

type Setting = {
	[K in keyof DaemonSettings]: readonly [string, K, DaemonSettings[K], (readonly string[])?]
}[keyof DaemonSettings];

const settings: Setting[] = [
	['/min-width-enabled', 'minWidthEnabled', false],
	['/min-width', 'minWidth', 150],
	['/expire-timeout-enabled', 'expireTimeoutEnabled', true],
	['/expire-timeout', 'expireTimeout', 10],
	['/expire-timeout-allow-override', 'expireTimeoutAllowOverride', true],
	['/initial-opacity', 'initialOpacity', 0.9],
	['/notify-location', 'notifyLocation', 2, positions],
	['/do-fadeout', 'doFadeout', true],
	['/do-slideout', 'doSlideout', false],
	['/show-text-with-gauge', 'showTextWithGauge', false],
	['/mute-sounds', 'muteSounds', false],
	['/show-notifications-on', 'showNotificationsOn', 0, showOn],
	['/notification-display-fields', 'displayFields', 0, displayFields],
	['/do-not-disturb', 'doNotDisturb', false],
	['/gauge-ignores-dnd', 'gaugeIgnoresDnd', true],
	['/notification-log', 'notificationLog', false],
	['/log-level', 'logLevel', 0, logLevels],
	['/log-level-apps', 'logLevelApps', 0, logLevelApps],
	['/log-max-size-enabled', 'logMaxSizeEnabled', true],
	['/log-max-size', 'logMaxSize', 1000],
	['/compat/use-override-redirect-windows', 'windowsUseOverrideRedirect', false],
];

// D-Bus signature of each setting's GType in daemon.c's table; an enum is
// read as its string nick, every other setting is a gboolean
const settingSignatures: Readonly<Record<string, string>> = {
	'/min-width': 'u', '/expire-timeout': 'i', '/initial-opacity': 'd', '/log-max-size': 'u',
};

// SIGNATURE is the xfconf value's D-Bus type when the channel gives it, and
// then a value of another type means the default, as upstream (an int
// /min-width falls back to 150). Without it, the JS type stands in.
function settingValue(setting: Setting, value: unknown, signature?: string): number | boolean {
	const [path, key, fallback, enums] = setting;
	if (enums) return enumValueFromNick(enums, signature === undefined || signature === 's' ? value : undefined, Number(fallback));
	const typed = signature === undefined
		? typeof value === typeof fallback
		: signature === (settingSignatures[path] ?? 'b') && typeof value === typeof fallback;
	const result = typed ? value as number | boolean : fallback;
	return key === 'expireTimeout' && result !== -1 ? Number(result) * 1000 : result;
}

function strings(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function asciiLower(value: string): string {
	return value.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

// g_ascii_strcasecmp compares UTF-8 bytes, which is code point order. The
// JS < operator compares UTF-16 units and sorts astral characters before
// U+E000..U+FFFF, which would put known_applications in another order.
export function asciiStrcasecmp(a: string, b: string): number {
	const x = Array.from(asciiLower(a), (c) => c.codePointAt(0)!);
	const y = Array.from(asciiLower(b), (c) => c.codePointAt(0)!);
	for (let i = 0; i < Math.min(x.length, y.length); ++i) if (x[i] !== y[i]) return x[i] - y[i];
	return x.length - y.length;
}

// g_str_tokenize_and_fold: a word is a run of letters, marks and numbers
// (g_unichar_isalnum or g_unichar_ismark), normalized with G_NORMALIZE_ALL
// (NFKD) and then case folded. Upper then lower casing stands in for
// g_utf8_casefold, so the sharp s folds to "ss" as in GLib.
function tokenizeAndFold(value: string): string[] {
	return (value.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).map((word) => word.normalize('NFKD').toUpperCase().toLowerCase());
}

// g_str_match_string (search, hit, FALSE): every search token must be a
// prefix of some hit token. A search term without tokens matches anything.
export function matchString(search: string, candidate: string): boolean {
	const hits = tokenizeAndFold(candidate);
	return tokenizeAndFold(search).every((token) => hits.some((word) => word.startsWith(token)));
}

interface ActiveWindow {
	window: XfceNotifyWindow;
	width: number;
	edgeDistance: number;
	monitorId: string;
}

interface Active {
	notification: XfceNotification;
	config: Readonly<DaemonSettings>;
	windows: Map<string, ActiveWindow>;
}

interface HintValue {
	signature: string;
	value: unknown;
}

function hint(value: unknown, ...signatures: string[]): unknown {
	if (value && typeof value === 'object' && 'signature' in value && 'value' in value) {
		const variant = value as HintValue;
		return signatures.includes(variant.signature) ? variant.value : undefined;
	}
	return value;
}

export interface DaemonOptions {
	settings: SettingsChannel;
	events: NotifyDaemonEvents;
	log?: NotificationLog;
	clock?: Clock;
	monitorIds?: (config: Readonly<DaemonSettings>) => string[];
	desktopIcon?: (desktopId: string) => Promise<string | null>;
	cacheIcon?: (imageData: unknown, imagePath: string | null, appIcon: string, desktopId: string | null) => Promise<string | null>;
	reportError?: (error: unknown) => void;
	// ENABLE_SOUND. The wasm baseline builds with -Dsound=disabled, so it
	// neither advertises "sound" nor reads the sound hints; off by default.
	sound?: boolean;
}

export class XfceNotifyDaemon {
	readonly config = Object.fromEntries(settings.map((setting) => [setting[1], settingValue(setting, undefined)])) as unknown as DaemonSettings;
	private readonly options: DaemonOptions;
	private readonly activeNotifications = new Map<number, Active>();
	private readonly deniedCriticalNotifications = new Set<string>();
	private readonly excludedFromLog = new Set<string>();
	private lastNotificationId = 1;
	private settingsHandler: number | null = null;
	private mutedApplications: string[] = [];
	private queue: Promise<unknown> = Promise.resolve();
	private disposed = false;

	constructor(options: DaemonOptions) {
		this.options = options;
	}

	generateId(): number {
		if (this.lastNotificationId === 0) this.lastNotificationId = 1;
		const id = this.lastNotificationId;
		this.lastNotificationId = (id + 1) >>> 0;
		return id;
	}

	actionInvoked(id: number, action: string): void {
		this.options.events.actionInvoked(id, action);
	}

	closed(id: number, reason: CloseReason): void {
		const active = this.activeNotifications.get(id);
		if (!active) return;
		if (reason === CloseReason.Dismissed && active.notification.logId !== null) {
			this.options.log?.markRead(active.notification.logId);
		}
		for (const item of active.windows.values()) item.window.dispose();
		this.activeNotifications.delete(id);
		this.options.events.remove(id);
		this.options.events.closed(id, reason);
	}

	getCapabilities(): string[] {
		const capabilities = ['action-icons', 'actions', 'body', 'body-hyperlinks', 'body-markup', 'icon-static'];
		if (this.options.sound && this.options.events.sound) capabilities.push('sound');
		capabilities.push('x-canonical-private-icon-only');
		return capabilities;
	}

	async updateKnownApplications(newAppName: string): Promise<void> {
		// refresh before each write, like xfconf_channel_get_arrayv upstream.
		const known = strings(await this.options.settings.getProperty(knownApplicationsProp));
		let index = 0;
		for (let i = 0; i < known.length; ++i) {
			if (asciiStrcasecmp(known[i], newAppName) < 0) index = i + 1;
			else if (newAppName === known[i]) return;
		}
		known.splice(index, 0, newAppName);
		try {
			await this.options.settings.setProperty(knownApplicationsProp, known, 'av');
		} catch (error) {
			this.options.reportError?.(error);
		}
	}

	applicationIsMuted(newAppName: string): boolean {
		return this.mutedApplications.some((muted) => matchString(newAppName, muted));
	}

	private logInsert(entry: LogEntry): string | null {
		const log = this.options.log;
		if (!log) return null;
		const id = log.insert(entry);
		// upstream reads log-max-size as a signed int: past 2^31-1 it skips truncation
		if (this.config.logMaxSizeEnabled && (this.config.logMaxSize | 0) > 0) log.truncate(this.config.logMaxSize);
		return id;
	}

	// async settings/icon work must not interleave Notify and CloseNotification calls.
	notify(request: NotificationRequest): Promise<{ id: number; suppressed: boolean }> {
		return this.enqueue(() => this.notifyImpl(request));
	}

	private enqueue<T>(fn: () => T | Promise<T>): Promise<T> {
		const result = this.queue.then(() => {
			if (this.disposed) throw new Error('notifyd disposed');
			return fn();
		});
		this.queue = result.catch(() => undefined);
		return result;
	}

	private async notifyImpl(request: NotificationRequest): Promise<{ id: number; suppressed: boolean }> {
		const { appName, replacesId, appIcon, summary, body, actions: actionsData, hints } = request;
		let expireTimeout = request.expireTimeout;
		// a present image-data or icon-data hint of the wrong type still wins
		// the icon priority; notify_pixbuf_from_image_data then yields none.
		let imageData: unknown;
		let imageDataSet = false;
		// the icon cache hashes the hint as sent, of any variant type, like
		// xfce_notify_log_cache_icon
		let imageDataVariant: unknown = null;
		let iconData: unknown;
		let iconDataSet = false;
		let imagePath: string | null = null;
		let desktopId: string | null = null;
		let iconName: string | null = null;
		let iconPixmap: ImageDataHint | null = null;
		let iconId: string | null = null;
		let valueHint = 0;
		// the raw byte; only 0..2 are valid XfceNotifyUrgency values.
		let urgency: number = Urgency.Normal;
		let valueHintSet = false;
		let iconOnly = false;
		let transient = false;
		let actionsAreIconNames = false;
		let sound: NotificationSound | undefined = this.options.sound && this.options.events.sound && !this.config.muteSounds ? {} : undefined;
		let logLevelOk = false;
		let logLevelAppsOk = false;
		const outId = replacesId !== 0 ? replacesId : this.generateId();

		for (const [key, value] of Array.isArray(hints) ? hints : Object.entries(hints)) {
			if (key === 'urgency') {
				const v = hint(value, 'y');
				if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 255) urgency = v;
			} else if (key === 'image-data' || key === 'image_data') {
				imageData = hint(value, '(iiibiiay)');
				imageDataVariant = value;
				imageDataSet = true;
			} else if (key === 'icon-data' || key === 'icon_data') {
				iconData = hint(value, '(iiibiiay)');
				iconDataSet = true;
			} else if (key === 'image-path' || key === 'image_path') {
				// g_variant_get_string reads s, o and g; any other type gives NULL.
				const v = hint(value, 's', 'o', 'g');
				imagePath = typeof v === 'string' ? v : null;
			} else if (key === 'desktop_entry' || key === 'desktop-entry') {
				const v = hint(value, 's');
				if (typeof v === 'string') desktopId = v;
			} else if (key === 'value') {
				const v = hint(value, 'i');
				if (typeof v === 'number' && Number.isInteger(v)) {
					valueHint = v;
					valueHintSet = true;
				}
			} else if (key === 'transient') {
				transient = true;
			} else if (key === 'action-icons') {
				const v = hint(value, 'b');
				if (typeof v === 'boolean') actionsAreIconNames = v;
			} else if (key === 'x-canonical-private-icon-only') {
				iconOnly = true;
			} else if (key === 'sound-file' || key === 'sound-name') {
				const v = hint(value, 's');
				if (sound && typeof v === 'string') {
					if (key === 'sound-file') sound.file = v;
					else sound.name = v;
				}
			} else if (key === 'suppress-sound' && hint(value, 'b') === true) {
				sound = undefined;
			}
		}

		const newAppName = desktopId ?? appName;
		if (urgency === Urgency.Critical && this.deniedCriticalNotifications.has(newAppName)) urgency = Urgency.Normal;
		await this.updateKnownApplications(newAppName);

		if (expireTimeout === -1 || !this.config.expireTimeoutAllowOverride) {
			expireTimeout = this.config.expireTimeoutEnabled ? this.config.expireTimeout : 0;
		}
		const applicationIsMuted = this.applicationIsMuted(newAppName);

		if (imageDataSet) iconPixmap = imageData != null ? pixbufFromImageData(imageData) : null;
		else if (imagePath !== null) iconName = imagePath;
		else if (appIcon !== '') iconName = appIcon;
		else if (iconDataSet) iconPixmap = iconData != null ? pixbufFromImageData(iconData) : null;
		else if (desktopId !== null) iconName = await this.options.desktopIcon?.(desktopId) ?? null;

		const actions: NotificationActions = { idsAreIconNames: actionsAreIconNames, actions: [] };
		// ignore an unmatched trailing action ID instead of looping forever.
		for (let i = 0; i + 1 < actionsData.length; i += 2) {
			actions.actions.push({ id: actionsData[i], label: actionsData[i + 1] });
		}
		switch (this.config.logLevel) {
			case 0: logLevelOk = this.config.doNotDisturb || this.config.displayFields !== 0; break;
			case 1: logLevelOk = true; break;
		}
		switch (this.config.logLevelApps) {
			case 0: logLevelAppsOk = true; break;
			case 1: logLevelAppsOk = !applicationIsMuted; break;
			case 2: logLevelAppsOk = applicationIsMuted; break;
		}

		const active = replacesId > 0 ? this.activeNotifications.get(replacesId) : undefined;
		let logId: string | null = null;
		if (this.config.notificationLog && this.options.log && logLevelOk && logLevelAppsOk &&
			!transient && !this.excludedFromLog.has(newAppName)) {
			iconId = this.options.cacheIcon ? await this.options.cacheIcon(imageDataSet ? imageDataVariant : null, imagePath, appIcon, desktopId) : iconName;
			const n = active?.notification;
			if (!n || summary !== n.getSummary() || body !== n.getBody() || iconId !== n.getIconId()) {
				logId = this.logInsert({ appId: newAppName, summary, body, iconId, expireTimeout, actions });
			}
		}

		let summaryText = summary;
		let bodyText: string | null = body;
		switch (this.config.displayFields) {
			case 1: bodyText = null; break;
			case 2: summaryText = newAppName; bodyText = null; break;
		}

		const suppressed = urgency !== Urgency.Critical &&
			((this.config.doNotDisturb && (!valueHintSet || !this.config.gaugeIgnoresDnd)) || applicationIsMuted);
		// g_object_new and g_object_set skip a value outside the GParamSpec
		// range: expire-timeout is uint 0..G_MAXINT, gauge-value uint 0..100 and
		// urgency an enum. The property keeps its previous value, or the
		// zero-filled instance value for a new notification, so a -2 timeout
		// (or the -1 that a /expire-timeout of -1 passes through) never expires.
		const previous = active?.notification.properties;
		const properties: NotificationProperties = {
			summary: summaryText, body: bodyText, iconOnly, iconName, iconPixmap, iconId,
			gaugeValue: valueHint >= 0 && valueHint <= 100 ? valueHint : previous?.gaugeValue ?? 0,
			gaugeValueSet: valueHintSet, actions,
			expireTimeout: expireTimeout >= 0 ? expireTimeout : previous?.expireTimeout ?? 0,
			urgency: urgency <= Urgency.Critical ? urgency as Urgency : previous?.urgency ?? Urgency.Low,
		};
		if (this.disposed) throw new Error('notifyd disposed');
		if (suppressed) {
			if (active) {
				properties.expireTimeout = 500;
				this.update(active, properties);
			}
		} else if (active) {
			this.update(active, properties);
		} else {
			const notification = new XfceNotification(outId, logId, properties, this.config.doFadeout, this.config.doSlideout);
			const entry: Active = { notification, config: { ...this.config }, windows: new Map() };
			// upstream asserts on collision; never silently replace an unrelated active notification.
			if (this.activeNotifications.has(outId)) throw new Error('notification ID collision');
			this.activeNotifications.set(outId, entry);
			this.options.events.show(notification, entry.config);
			for (const monitorId of this.options.monitorIds?.(entry.config) ?? ['']) this.addWindow(outId, monitorId);
		}
		// xfce_notification_play_sound only runs once the notification has windows.
		if (!suppressed && sound && (sound.file || sound.name) && this.activeNotifications.get(outId)?.windows.size) {
			this.options.events.sound?.(outId, sound);
		}
		// caller must emit Unknown after completing the D-Bus method reply.
		return { id: outId, suppressed: suppressed && !active };
	}

	private update(active: Active, properties: NotificationProperties): void {
		active.notification.update(properties);
		for (const item of active.windows.values()) {
			item.window.setUrgency(properties.urgency);
			item.window.setExpireTimeout(properties.expireTimeout);
		}
		this.options.events.update(active.notification);
	}

	// xfce_notification_create_windows / create_notify_window: one timer
	// and hover state for every actual popup. Closing any copy closes all.
	addWindow(id: number, monitorId: string): void {
		const active = this.activeNotifications.get(id);
		if (!active || active.windows.has(monitorId)) return;
		const p = active.notification.properties;
		const item: ActiveWindow = {
			width: 300, edgeDistance: 0, monitorId,
			window: new XfceNotifyWindow({
				opacity: value => this.options.events.opacity(id, value, item.monitorId),
				slide: pixels => this.options.events.slide(id, pixels, item.monitorId),
				closed: reason => this.closed(id, reason),
				actionInvoked: action => this.actionInvoked(id, action),
			}, active.config.initialOpacity, active.notification.doFadeout, active.notification.doSlideout,
				this.options.clock, () => item.width, () => item.edgeDistance),
		};
		active.windows.set(monitorId, item);
		item.window.setExpireTimeout(p.expireTimeout);
		item.window.setUrgency(p.urgency);
		item.window.realize();
	}

	// a window whose monitor is gone stays open, with its timer and hover
	// state, and is placed on another monitor.
	moveWindow(id: number, from: string, to: string): void {
		const active = this.activeNotifications.get(id);
		const item = active?.windows.get(from);
		if (!item || active!.windows.has(to)) return;
		active!.windows.delete(from);
		item.monitorId = to;
		active!.windows.set(to, item);
	}

	removeWindow(id: number, monitorId: string): void {
		const active = this.activeNotifications.get(id);
		const item = active?.windows.get(monitorId);
		if (item) {
			item.window.dispose();
			active!.windows.delete(monitorId);
		}
	}

	private window(id: number, monitorId?: string): ActiveWindow | undefined {
		const active = this.activeNotifications.get(id);
		return monitorId === undefined ? active?.windows.values().next().value : active?.windows.get(monitorId);
	}

	measure(id: number, width: number, monitorId?: string, edgeDistance = 0): void {
		const item = this.window(id, monitorId);
		if (item && Number.isFinite(width) && width > 0) {
			item.width = width;
			item.edgeDistance = Math.max(0, edgeDistance);
		}
	}

	pointerMotion(id: number, monitorId?: string): void {
		this.window(id, monitorId)?.window.motionNotify();
	}

	pointerLeave(id: number, monitorId?: string): void {
		this.window(id, monitorId)?.window.enterLeave();
	}

	dismiss(id: number, monitorId?: string): void {
		this.window(id, monitorId)?.window.buttonRelease();
	}

	clickAction(id: number, action: string, monitorId?: string): void {
		const active = this.activeNotifications.get(id);
		if (active?.notification.properties.actions.actions.some((item) => item.id === action)) {
			this.window(id, monitorId)?.window.buttonClicked(action);
		}
	}

	closeNotification(id: number): Promise<void> {
		return this.enqueue(() => this.closed(id, CloseReason.Client));
	}

	getServerInformation(): string[] {
		return ['Xfce Notify Daemon', 'Xfce', '0.9.7', '1.2'];
	}

	settingsChanged(path: string, value: unknown, signature?: string): void {
		if (path === '/theme') this.options.events.theme(typeof value === 'string' ? value : 'Default');
		else if (path === deniedCriticalNotificationsProp || path === excludedFromLogApplicationsProp) {
			const table = path === deniedCriticalNotificationsProp ? this.deniedCriticalNotifications : this.excludedFromLog;
			table.clear();
			for (const app of strings(value)) table.add(app);
		} else if (path === mutedApplicationsProp) {
			this.mutedApplications = strings(value);
		} else if (path === knownApplicationsProp) {
			// the next Notify reads the current channel value.
		} else {
			const setting = settings.find((s) => s[0] === path);
			if (setting) Object.assign(this.config, { [setting[1]]: settingValue(setting, value, value === undefined ? undefined : signature) });
			if (path === '/do-not-disturb' && this.config.doNotDisturb) {
				// g_tree_foreach walks the descending-ID tree and prepends, so
				// NotificationClosed goes out in ascending ID order.
				const toRemove = [...this.activeNotifications.values()]
					.filter((entry) => entry.notification.getUrgency() < Urgency.Critical)
					.sort((a, b) => a.notification.id - b.notification.id);
				for (const entry of toRemove) this.closed(entry.notification.id, CloseReason.Unknown);
			} else if (path === '/do-fadeout') {
				for (const entry of this.activeNotifications.values()) {
					entry.notification.setDoFadeout(this.config.doFadeout);
					for (const item of entry.windows.values()) item.window.setDoFadeout(this.config.doFadeout);
				}
			} else if (path === '/do-slideout') {
				for (const entry of this.activeNotifications.values()) {
					entry.notification.setDoSlideout(this.config.doSlideout);
					for (const item of entry.windows.values()) item.window.setDoSlideout(this.config.doSlideout);
				}
			}
		}
	}

	async loadConfig(): Promise<void> {
		const channel = this.options.settings;
		await migrateSettings(channel);
		await channel.prefetch('/');
		this.settingsChanged('/theme', await channel.getProperty('/theme', 'Default'));
		for (const path of [deniedCriticalNotificationsProp, excludedFromLogApplicationsProp, mutedApplicationsProp, knownApplicationsProp]) {
			this.settingsChanged(path, await channel.getProperty(path));
		}
		const typed = typeof channel.getPropertyVariant === 'function';
		for (const [path] of settings) {
			if (!typed) { this.settingsChanged(path, await channel.getProperty(path)); continue; }
			const variant = await channel.getPropertyVariant!(path);
			this.settingsChanged(path, settingsVariantValue(variant), variant?.signature);
		}
		// The upstream xfconf reset is a void, best-effort cleanup. In a
		// fresh profile the recursive property may not exist at all.
		try {
			await channel.resetProperty('/backlog', true);
		} catch (error) {
			if (typeof error !== 'object' || error === null ||
				(!('name' in error && error.name === 'org.xfce.Xfconf.Error.PropertyNotFound') &&
				 !('dbusName' in error && error.dbusName === 'org.xfce.Xfconf.Error.PropertyNotFound'))) throw error;
		}
		this.settingsHandler = typed
			? channel.connect('property-changed-variant', (_, path, variant) => this.settingsChanged(path, settingsVariantValue(variant), variant?.signature))
			: channel.connect('property-changed', (_, path, value) => this.settingsChanged(path, value));
	}

	dispose(): void {
		this.disposed = true;
		if (this.settingsHandler !== null) this.options.settings.disconnect(this.settingsHandler);
		for (const [id, entry] of this.activeNotifications) {
			for (const item of entry.windows.values()) item.window.dispose();
			this.options.events.remove(id);
		}
		this.activeNotifications.clear();
	}
}
