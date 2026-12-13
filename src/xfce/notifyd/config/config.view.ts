// xfce4-notifyd-config.glade, known-app.glade and main.c, upstream 9031cd94.
// GPL-2.0-only. Keep the original grid attachments and GTK widget hierarchy.
import * as gtk from '../../../vgtk/index.ts';
import type { ViewContext, ViewProgram } from '../../../vgtk/shell.ts';
import { sanitizeMarkup } from '../notifyd.view.ts';
import { bindings, type ConfigValues, type ConfigProperty, type KnownApplication, type AppSwitch } from './model.ts';
import type { GuestZone } from './guest-zone.ts';
import { formatTimestamp, timestampFields } from './timestamp.ts';
import { LogSelection, logTooltipMarkup, type HistoryEntry } from './history.ts';

const visible = { visible: true };
const margins = { 'margin-start': 12, 'margin-end': 12, 'margin-top': 12, 'margin-bottom': 12 };
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const label = (text: string, props: gtk.WidgetProperties = {}) => new gtk.GtkLabel({ ...visible, label: text, xalign: 0, ...props });
const box = (orientation: 'horizontal' | 'vertical', spacing = 0, props: gtk.WidgetProperties = {}) => new gtk.GtkBox({ ...visible, orientation, spacing, ...props });
const grid = (props: gtk.WidgetProperties = {}) => new gtk.GtkGrid({ ...visible, ...margins, 'row-spacing': 6, 'column-spacing': 12, ...props });
type AppRow = KnownApplication & { iconUrl?: string | null };
type LogRow = HistoryEntry & { iconUrl?: string | null; unreadUrl?: string | null };
type HistorySnapshot = { entries: LogRow[]; hasUnread: boolean; canClear?: boolean; loading: boolean; exhausted: boolean };
const markup = (text: string) => label(text, { 'use-markup': true });
// common/xfce-notify-common.c: xfce_notify_create_placeholder_label.
const placeholderLabel = (text: string) => label(text, { 'use-markup': true, xalign: 0.5, justify: 'center', sensitive: false, 'margin-top': 24, 'margin-bottom': 24, 'margin-start': 24, 'margin-end': 24 });
const idOf = (path: string) => path.slice(1).replace(/-/g, '_');

export function createConfigView(context: ViewContext): ViewProgram {
	let updating = false, disposed = false;
	let values = Object.fromEntries(Object.entries(bindings).map(([path, b]) => [path, b.fallback])) as ConfigValues;
	let history: HistorySnapshot = { entries: [], hasUnread: false, canClear: false, loading: false, exhausted: false };
	let previousThemes: string[] = [];
	let timezone = 'UTC', locale = 'C', zone: GuestZone | null = null;
	const assetUrls = new Map<string, string>();
	const imageBindings: { widget: gtk.GtkImage; icon: string }[] = [];
	const controls = new Map<ConfigProperty, { widget: gtk.GtkWidget; property: string }>();
	const dialog = new gtk.GtkDialog({ ...visible, title: 'Notifications', name: 'notifyd_settings_dlg' });
	// xfce4-notifyd-config.glade: dialog-vbox1 spacing.
	dialog.getContentArea().setProperty('spacing', 2);
	dialog.element.classList.add('xfce-notifyd-config');
	dialog.element.style.width = '100%';
	dialog.element.style.height = '100%';
	function themedImage(icon: string, size: number) {
		const widget = new gtk.GtkImage({ ...visible, 'icon-name': icon, 'pixel-size': size, src: assetUrls.get(icon) ?? '' });
		imageBindings.push({ widget, icon });
		return widget;
	}
	function decorateButton(button: gtk.GtkButton, text: string, icon: string, size = 16) {
		button.setLabel(text);
		button.setImage(themedImage(icon, size));
	}
	const help = dialog.addButton('Help', -11);
	const close = dialog.addButton('Close', -7);
	help.setProperty('name', 'help_btn'); close.setProperty('name', 'close_btn');
	dialog.getActionArea().setProperty('homogeneous', true);
	decorateButton(help, '_Help', 'help-browser'); decorateButton(close, '_Close', 'window-close-symbolic');
	help.setUseUnderline(true); close.setUseUnderline(true);
	dialog.connect('response', (_, response) => {
		if (response === -11) context.send('help');
		else context.requestClose();
	});
	const plug = box('vertical', 0, { name: 'plug-child' });
	plug.element.style.padding = '6px';
	plug.element.style.minHeight = '0';
	dialog.getContentArea().packStart(plug, true, true);
	const notRunning = new gtk.GtkRevealer({ ...visible, name: 'notifyd_running', 'margin-bottom': 12 });
	const warning = new gtk.GtkInfoBar({ ...visible, 'message-type': 'warning' });
	warning.getContentArea().packStart(label('The notification service is not running. No notifications will be shown.', { wrap: true }), true, true);
	notRunning.add(warning); plug.packStart(notRunning);
	const dnd = new gtk.GtkRevealer({ ...visible, name: 'do_not_disturb_info', 'margin-bottom': 12 });
	const info = new gtk.GtkInfoBar({ ...visible });
	const infoLabel = label('<b>Currently only urgent notifications are shown.</b>\nNotification logging is disabled.', { 'use-markup': true, wrap: true });
	infoLabel.setProperty('name', 'infobar_label');
	const infoContent = box('horizontal', 18);
	infoContent.packStart(themedImage('dialog-information-symbolic', 16));
	infoContent.packStart(infoLabel, true, true);
	info.getContentArea().packStart(infoContent, true, true);
	dnd.add(info); plug.packStart(dnd);
	const stack = new gtk.GtkStack({ ...visible, name: 'stack', 'transition-type': 'slide-left-right' });
	const switcher = new gtk.GtkStackSwitcher({ ...visible, name: 'stack_switcher', halign: 'center', 'margin-start': 12, 'margin-end': 12, stack });
	plug.packStart(switcher, false, false); plug.packStart(stack, true, true);
	stack.element.style.minHeight = '0';

	function bind<T extends gtk.GtkWidget>(path: ConfigProperty, widget: T, property: string): T {
		controls.set(path, { widget, property });
		widget.connect('notify::' + property, () => {
			if (!updating && !disposed) {
				const value = widget.getProperty(property);
				if (['string', 'boolean', 'number'].includes(typeof value)) context.send('set-property', { path, value: value as string | boolean | number });
			}
		});
		return widget;
	}
	function toggle(path: ConfigProperty, name = idOf(path)) {
		return bind(path, new gtk.GtkSwitch({ ...visible, name, halign: 'end', valign: 'center' }), 'active');
	}
	function check(path: ConfigProperty, text: string, name = idOf(path)) {
		return bind(path, new gtk.GtkCheckButton({ ...visible, name, label: text, 'use-underline': text.includes('_') }), 'active');
	}
	function combo(path: ConfigProperty, name: string, choices: readonly (readonly [string, string])[]) {
		const widget = new gtk.GtkComboBoxText({ ...visible, name, hexpand: true, valign: 'center' });
		widget.element.style.minWidth = '0';
		for (const [id, text] of choices) widget.append(id, text);
		return bind(path, widget, 'active-id');
	}
	function spin(path: ConfigProperty, name: string, lower: number, upper: number, value: number) {
		const adj = new gtk.GtkAdjustment({ lower, upper, value, 'step-increment': 1, 'page-increment': 10 });
		return bind(path, new gtk.GtkSpinButton({ ...visible, name, numeric: true, valign: 'center', adjustment: adj }), 'value');
	}
	function attach(g: gtk.GtkGrid, row: number, text: string, widget: gtk.GtkWidget, props: gtk.WidgetProperties = {}) {
		const l = label(text, { 'margin-start': 12, valign: 'center', 'use-underline': text.includes('_'), ...props });
		g.attach(l, 0, row); g.attach(widget, 1, row);
		return l;
	}

	const general = grid({ name: 'general', 'column-homogeneous': true });
	general.element.style.alignContent = 'start';
	general.element.style.gridTemplateColumns = 'repeat(2, minmax(0, 1fr))';
	general.attach(markup('<b>Behavior</b>'), 0, 0);
	attach(general, 1, 'When displaying notifications, show', combo('/notification-display-fields', 'display_fields', [
		['full', 'icon, summary, and body'], ['icon-summary', 'icon and summary'], ['icon-appname', 'icon and application name'],
	]), { wrap: true });
	attach(general, 2, 'Do not disturb', toggle('/do-not-disturb'));
	attach(general, 3, 'Always show percent-value notifications', toggle('/gauge-ignores-dnd'), { wrap: true });
	attach(general, 4, 'Show notifications on', combo('/show-notifications-on', 'show_notifications_on', [
		['active-monitor', 'monitor with mouse pointer'], ['primary-monitor', 'primary monitor'], ['all-monitors', 'all monitors'],
	]), { 'tooltip-text': 'By default the notification bubbles will be shown on the display on which the mouse pointer is located.', ellipsize: 'end' });
	const mute = toggle('/mute-sounds'), muteLabel = attach(general, 5, '_Mute sounds', mute, {
		'mnemonic-widget': mute,
		'tooltip-text': 'The "Enable event sounds" setting in the Appearance Settings dialog must be checked to hear notification sounds',
	});
	mute.hide(); muteLabel.hide();
	general.attach(label('<b>Animations</b>', { 'use-markup': true, 'margin-top': 12 }), 0, 6);
	attach(general, 7, 'Fade out', toggle('/do-fadeout'));
	attach(general, 8, '_Slide out', toggle('/do-slideout'));
	stack.addTitled(general, 'general', 'General');

	const appearance = grid({ name: 'appearance', 'column-homogeneous': true });
	appearance.element.style.alignContent = 'start';
	appearance.element.style.gridTemplateColumns = 'repeat(2, minmax(0, 1fr))';
	const themes = combo('/theme', 'theme_combo', []);
	attach(appearance, 0, '_Theme', themes);
	attach(appearance, 1, 'Default _position', combo('/notify-location', 'position_combo', [
		['top-left', 'Top left'], ['bottom-left', 'Bottom left'], ['top-right', 'Top right'], ['bottom-right', 'Bottom right'], ['top-center', 'Top center'], ['bottom-center', 'Bottom center'],
	]));
	const minEnabled = check('/min-width-enabled', '_Minimum notification width');
	minEnabled.setProperty('margin-start', 12); minEnabled.setProperty('valign', 'center'); appearance.attach(minEnabled, 0, 2);
	const min = spin('/min-width', 'min_width', 1, 1000, 150);
	const minBox = box('horizontal', 6); minBox.packEnd(min, false, false); appearance.attach(minBox, 1, 2);
	const opacity = bind('/initial-opacity', new gtk.GtkScale({ ...visible, name: 'opacity_slider', min: 0, max: 1, step: 0.01, value: 0.9, digits: 2, 'value-pos': 'right', valign: 'center' }), 'value');
	opacity.connect('format-value', (_, value) => Math.trunc(Number(value) * 100) + '%'); opacity.refreshValue();
	attach(appearance, 3, '_Opacity', opacity);
	const expires = check('/expire-timeout-enabled', '_Disappear after'); expires.setProperty('margin-start', 12); expires.setProperty('valign', 'center');
	appearance.attach(expires, 0, 4);
	const duration = spin('/expire-timeout', 'expire_timeout_sbtn', 1, 480, 10);
	const durationBox = box('horizontal', 6); durationBox.packEnd(label('seconds', { valign: 'center' })); durationBox.packEnd(duration, false, false); appearance.attach(durationBox, 1, 4);
	attach(appearance, 5, 'Honor app-requested "Disappear after" time', toggle('/expire-timeout-allow-override'), {
		'use-underline': true,
		wrap: true,
		'tooltip-text': 'When creating a notification, applications can request how long they\'d like the notification remain on screen. This setting controls whether or not that request is honored.',
	});
	attach(appearance, 6, 'Show text with percent _values', toggle('/show-text-with-gauge'), {
		wrap: true,
		'tooltip-text': 'Show the notification summary and body when the notification is a percent value, such as audio volume or screen brightness',
	});
	const date = combo('/date-time-format', 'datetime_format', [['locale-default', 'Locale default'], ['relative-times', 'Relative times'], ['iso8601', 'ISO8601'], ['custom', 'Custom']]);
	date.setProperty('hexpand', false);
	const custom = bind('/date-time-custom-format', new gtk.GtkEntry({ ...visible, name: 'custom_datetime_format', valign: 'center' }), 'text');
	custom.element.style.minWidth = '0';
	const dateBox = box('horizontal', 6); dateBox.packStart(date); dateBox.packStart(custom, true, true);
	attach(appearance, 7, 'Date/time _format', dateBox, { 'mnemonic-widget': date });
	const preview = new gtk.GtkButton({ ...visible, name: 'preview_button', label: 'Show _Preview', 'use-underline': true, 'margin-top': 6 });
	preview.connect('clicked', () => context.send('preview')); appearance.attach(preview, 1, 8);
	stack.addTitled(appearance, 'appearance', 'Appearance');

	const applications = grid({ name: 'applications', 'row-spacing': 0, 'column-spacing': 0 });
	applications.attach(label('<b>Per-application notification settings</b>', { 'use-markup': true, 'margin-bottom': 6 }), 0, 0, 2);
	const appScroll = new gtk.GtkScrolledWindow({ ...visible, name: 'known_applications_scrolled_window', hexpand: true, vexpand: true, 'shadow-type': 'in' });
	const appList = new gtk.GtkListBox({ ...visible, 'selection-mode': 'none' });
	appList.setPlaceholder(placeholderLabel('<big><b>Currently there are no known applications.</b></big>\nAs soon as an application sends a notification\nit will appear in this list.'));
	applications.element.style.gridTemplateRows = 'auto minmax(0, 1fr)';
	appScroll.add(appList); applications.attach(appScroll, 0, 1, 2);
	stack.addTitled(applications, 'applications', 'Applications');
	const log = grid({ name: 'log' });
	log.element.style.gridTemplateColumns = 'auto minmax(0, 1fr) auto';
	log.element.style.gridTemplateRows = 'auto auto auto minmax(0, 1fr)';
	const logLevelLabel = label('Log notifications', { valign: 'center' });
	log.attach(logLevelLabel, 0, 0);
	const level = combo('/log-level', 'log_level', [['not-fully-shown', 'only during "Do not disturb", or when notification bodies are not shown'], ['always', 'always']]);
	level.setProperty('hexpand', true);
	log.attach(level, 1, 0); log.attach(toggle('/notification-log', 'log_switch'), 2, 0);
	const appsLabel = label('Log applications', { valign: 'center' });
	log.attach(appsLabel, 0, 1);
	const logApps = combo('/log-level-apps', 'log_level_apps', [['all', 'all'], ['except-blocked', 'all except blocked'], ['only-blocked', 'only blocked']]);
	logApps.setProperty('hexpand', true);
	log.attach(logApps, 1, 1);
	const sizeEnabled = check('/log-max-size-enabled', 'Log size limit');
	sizeEnabled.setProperty('valign', 'center');
	const limit = spin('/log-max-size', 'log_max_size', 1, 100000, 1000);
	for (const widget of [sizeEnabled, limit]) widget.setProperty('tooltip-text', 'The maximum number of entries to be retained in the log.');
	limit.setProperty('halign', 'end');
	limit.setProperty('width-chars', 5);
	log.attach(sizeEnabled, 0, 2); log.attach(limit, 1, 2);
	const viewer = box('vertical', 0, { name: 'log_viewer_box', hexpand: true, vexpand: true });
	viewer.element.style.minHeight = '0';
	const logScroll = new gtk.GtkScrolledWindow({ ...visible, 'shadow-type': 'etched-in' });
	const logList = new gtk.GtkListBox({ ...visible, 'selection-mode': 'multiple' });
	logList.setPlaceholder(placeholderLabel('<big><b>Empty log</b></big>\nNo notifications have been logged yet.'));
	logScroll.add(logList); viewer.packStart(logScroll, true, true);
	// gtk_toolbar_new() defaults to GTK_TOOLBAR_BOTH_HORIZ in GTK 3.
	// The upstream GtkToolButtons are not important, so only their icons show.
	const toolbar = new gtk.GtkToolbar({ ...visible, 'toolbar-style': 'both-horiz' }); toolbar.addCssClass('inline-toolbar');
	function logToolButton(text: string, icon: string, tooltip: string, sensitive = true) {
		const button = new gtk.GtkToolButton({ ...visible, label: text, sensitive, 'tooltip-text': tooltip });
		button.setIconWidget(themedImage(icon, 16));
		toolbar.insert(button, -1);
		return button;
	}
	const refresh = logToolButton('Refresh', 'view-refresh-symbolic', 'Refresh the notification log');
	const clear = logToolButton('Clear', 'edit-clear-symbolic', 'Clear the notification log', false);
	const readAll = logToolButton('Mark All Read', 'checkbox-checked-symbolic', 'Mark all unread notifications as read', false);
	viewer.packEnd(toolbar); log.attach(viewer, 0, 3, 3);
	stack.addTitled(log, 'log', 'Log');

	let modal: gtk.GtkDialog | undefined;
	let releaseModal: (() => void) | undefined;
	let menu: gtk.GtkMenu | undefined;
	function mountModal(popup: gtk.GtkDialog, action: (response: unknown) => void, defaultResponse = -6) {
		modal?.destroy(); releaseModal?.();
		modal = popup;
		popup.setDefaultResponse(defaultResponse);
		popup.connect('response', (_, response) => {
			popup.destroy(); releaseModal?.(); releaseModal = undefined;
			if (modal === popup) modal = undefined;
			action(response);
		});
		if (!context.mountTransient) throw Error('notifyd-config requires a real transient host');
		releaseModal = context.mountTransient(popup); popup.present();
	}
	// libxfce4ui xfce_message_dialog_new: icon, a bold large primary line and
	// a plain secondary text; title only when one is given.
	function messageDialog(options: { title?: string; icon: string; primary: string; secondary?: string;
		buttons: [string, number, string?][]; extra?: gtk.GtkWidget; defaultResponse?: number }, action: (response: unknown) => void) {
		const popup = new gtk.GtkDialog({ ...visible, title: options.title ?? '', modal: true, 'default-width': 500 });
		const content = box('horizontal', 12, margins);
		content.packStart(themedImage(options.icon, 48));
		const labels = box('vertical', 6);
		labels.packStart(label('<span weight="bold" size="large">' + escape(options.primary) + '</span>', { 'use-markup': true, wrap: true, 'max-width-chars': 50 }));
		if (options.secondary !== undefined) labels.packStart(label(options.secondary, { wrap: true, 'max-width-chars': 70 }));
		content.packStart(labels, true, true);
		popup.getContentArea().packStart(content, true, true);
		if (options.extra) popup.getContentArea().packEnd(options.extra, false, true);
		for (const [text, response, icon] of options.buttons) {
			const button = popup.addButton(text, response);
			if (icon) decorateButton(button, text, icon);
		}
		mountModal(popup, action, options.defaultResponse);
	}
	// xfce_dialog_confirm (parent, "edit-delete", "Delete", text, "Forget
	// Application"): the question is the secondary text.
	function confirm(primary: string, secondary: string, button: string, icon: string, action: () => void) {
		messageDialog({ icon: 'dialog-question', primary, secondary, buttons: [['Cancel', -9], [button, -8, icon]] }, response => { if (response === -8) action(); });
	}
	// xfce_dialog_show_error: Close with window-close-symbolic.
	function errorDialog(primary: string, secondary: string) {
		messageDialog({ icon: 'dialog-error', primary, secondary, buttons: [['Close', -7, 'window-close-symbolic']], defaultResponse: -7 }, () => undefined);
	}
	// xfce_dialog_show_help_with_version without auto-online. Any response
	// but Read Online stores auto-online=false; the check button stores its
	// state as soon as it is toggled.
	function helpPrompt() {
		const always = new gtk.GtkCheckButton({ ...visible, label: 'Always go directly to the online documentation', halign: 'end', hexpand: true, 'margin-start': 6, 'margin-end': 6 });
		always.connect('toggled', () => context.send('help-auto', { active: always.getActive() }));
		messageDialog({ title: 'Read the manual', icon: 'dialog-question', primary: 'Do you want to read the manual online?',
			secondary: 'You will be redirected to the documentation website where the help pages are maintained and translated.',
			buttons: [['Cancel', -9], ['Read Online', -8]], extra: always, defaultResponse: -8 },
		response => context.send(response === -8 ? 'help-open' : 'help-auto', response === -8 ? undefined : { active: false }));
	}
	function clearPrompt(cacheSize: string | null) {
		const popup = new gtk.GtkDialog({ ...visible, title: 'Clear notification log', modal: true });
		const content = grid();
		content.attach(themedImage('edit-clear', 48), 0, 0, 1, 2);
		content.attach(markup('<big><b>Do you really want to clear the notification log?</b></big>'), 1, 0);
		const include = new gtk.GtkCheckButton({ ...visible, label: 'include icon cache' + (cacheSize ? ' (' + cacheSize + ')' : '') });
		content.attach(include, 1, 1); popup.getContentArea().add(content);
		popup.addButton('Cancel', -6); popup.addButton('Clear', -5);
		mountModal(popup, response => { if (response === -5) context.send('history-clear', { includeCache: include.getActive() }); });
	}

	refresh.connect('clicked', () => { selection.clear(); context.send('history-refresh'); });
	clear.connect('clicked', () => context.send('history-clear-prompt'));
	readAll.connect('clicked', () => context.send('history-read-all'));

	const expanded = new Set<string>();
	function renderApps(rows: AppRow[], rebuild: boolean) {
		// A known_applications change rebuilds every row, so upstream expanders
		// close; switch changes keep the rows.
		if (rebuild) expanded.clear();
		for (const child of appList.getChildren()) child.destroy();
		for (const [index, app] of rows.entries()) {
			const row = new gtk.GtkListBoxRow({ ...visible, selectable: false, activatable: false });
			const expander = new gtk.GtkExpander({ ...visible, label: app.name + (app.count > 0 ? '    ' + app.count : ''), expanded: expanded.has(app.id) });
			expander.connect('notify::expanded', () => { if (expander.getExpanded()) expanded.add(app.id); else expanded.delete(app.id); });
			const content = box('vertical', 6, { 'margin-start': 24, 'margin-end': 6, 'margin-top': 6, 'margin-bottom': 6 });
			for (const [text, toggle, active] of [
				['Mute application', 'mute', app.muted], ['Allow urgent notifications', 'allowCritical', app.allowCritical], ['Include in log', 'includeInLog', app.includeInLog],
			] as [string, AppSwitch, boolean][]) {
				const line = box('horizontal');
				line.packStart(label(text), true, true);
				const sw = new gtk.GtkSwitch({ ...visible, active, sensitive: app.sensitive });
				sw.connect('notify::active', () => context.send('application-toggle', { id: app.id, toggle, active: sw.getActive() }));
				line.packEnd(sw); content.packStart(line);
			}
			const buttons = new gtk.GtkButtonBox({ ...visible, 'layout-style': 'end' });
			const forget = new gtk.GtkButton({ ...visible, label: 'Forget Application', sensitive: app.sensitive });
			forget.connect('clicked', () => confirm('Forget Application', 'Are you sure you want to delete notification settings for application "' + app.name + '"?', 'Delete', 'edit-delete', () => context.send('application-forget', { id: app.id })));
			buttons.add(forget); content.packStart(buttons); expander.add(content);
			const outer = box('vertical');
			if (index) outer.packStart(new gtk.GtkSeparator({ ...visible, orientation: 'horizontal' }));
			outer.packStart(expander); row.add(outer); appList.add(row);
		}
	}

	const selection = new LogSelection();
	const logRows = new Map<string, gtk.GtkListBoxRow>();
	function syncSelection() {
		logList.unselectAll();
		for (const id of selection.selected) { const row = logRows.get(id); if (row) logList.selectRow(row); }
	}
	function timestamp(entry: HistoryEntry): string {
		return formatTimestamp(entry.timestamp, String(values['/date-time-format']), String(values['/date-time-custom-format']), timezone, locale, undefined, zone) ?? '';
	}
	function dateKey(timestamp: bigint) {
		const fields = timestampFields(timestamp, timezone, zone);
		return fields.y + '-' + fields.m + '-' + fields.d;
	}

	function contextMenu(event: MouseEvent) {
		menu?.destroy();
		const ids = [...selection.selected];
		const unread = history.entries.filter(row => ids.includes(row.id) && !row.isRead).map(row => row.id);
		if (!ids.length) return;
		const popup = new gtk.GtkMenu({ ...visible }); menu = popup;
		const read = new gtk.GtkImageMenuItem({ ...visible, 'icon-name': 'checkbox-checked-symbolic', src: assetUrls.get('checkbox-checked-symbolic') ?? '', 'use-underline': true, label: unread.length > 1 ? 'Mark ' + unread.length + ' log entries _read' : 'Mark log entry _read', sensitive: unread.length > 0 });
		const del = new gtk.GtkImageMenuItem({ ...visible, 'icon-name': 'edit-delete-symbolic', src: assetUrls.get('edit-delete-symbolic') ?? '', 'use-underline': true, label: ids.length > 1 ? '_Delete ' + ids.length + ' log entries' : '_Delete log entry' });
		read.connect('activate', () => context.send('history-read', { ids: unread }));
		del.connect('activate', () => context.send('history-delete', { ids }));
		popup.append(read); popup.append(del);
		popup.connect('deactivate', () => { popup.destroy(); if (menu === popup) menu = undefined; });
		popup.popupAtPointer(event);
	}
	function renderHistory() {
		const scrollTop = logScroll.element.scrollTop;
		for (const child of logList.getChildren()) child.destroy();
		logRows.clear(); selection.prune(history.entries.map(e => e.id));
		let oldHeader = false;
		const today = dateKey(BigInt(Date.now()) * 1000n);
		for (const [index, entry] of history.entries.entries()) {
			if (!oldHeader && dateKey(entry.timestamp) !== today) {
				const header = new gtk.GtkListBoxRow({ ...visible, selectable: false, activatable: false });
				header.add(label('Yesterday and before', { xalign: 0.5, sensitive: false, 'margin-top': 3, 'margin-bottom': 3 }));
				logList.add(header); oldHeader = true;
			}
			const row = new gtk.GtkListBoxRow({ ...visible, activatable: false });
			logRows.set(entry.id, row); row.element.dataset.entryId = entry.id;
			const outer = box('vertical');
			if (index) outer.packStart(new gtk.GtkSeparator({ ...visible, orientation: 'horizontal' }));
			const body = entry.body ? sanitizeMarkup(entry.body) : null;
			// gtk_widget_set_tooltip_markup; the DOM title shows its text.
			const tooltip = gtk.pangoMarkup(logTooltipMarkup(entry.appName || entry.appId, formatTimestamp(entry.timestamp, 'locale-default', '', timezone, locale, undefined, zone), body), document).textContent ?? '';
			const line = box('horizontal', 6, { 'tooltip-text': tooltip });
			const icon = box('horizontal', 0, { 'margin-start': 3, 'width-request': 24, 'height-request': 24 });
			icon.element.style.position = 'relative';
			const image = new gtk.GtkImage({ ...visible, src: entry.iconUrl ?? '', 'pixel-size': 24 });
			icon.packStart(image, false, false);
			if (!entry.isRead) {
				// The worker sends a blob URL, which loses the -symbolic name.
				// GtkImage's shared palette painter must receive that bit explicitly.
				const emblem = new gtk.GtkImage({ ...visible, src: entry.unreadUrl ?? '', 'pixel-size': 24, symbolic: Boolean(entry.unreadUrl) });
				icon.packStart(emblem);
				Object.assign(emblem.element.style, { position: 'absolute', inset: '0' });
				if (!entry.unreadUrl) Object.assign(emblem.element.style, { width: '12px', height: '12px', left: '12px', borderRadius: '50%', backgroundColor: 'var(--vgtk-color-error_color, red)' });
			}
			line.packStart(icon, false, false);
			const content = box('vertical', 4);
			const summary = label('<b>' + escape(entry.summary) + '</b>', { 'use-markup': true, ellipsize: 'end' });
			const time = label(timestamp(entry), { xalign: 1 });
			if (entry.body) {
				const inner = box('horizontal', 4); inner.packStart(summary, true, true); inner.packEnd(time);
				// GtkLabel's default activate-link opens the URI.
				const bodyLabel = label(body ?? '', { 'use-markup': true, ellipsize: 'end' });
				bodyLabel.connect('activate-link', (_, uri) => { if (typeof uri === 'string') context.send('open-link', { uri }); });
				content.packStart(inner); content.packStart(bodyLabel);
			} else { content.packStart(time); content.packStart(summary); }
			line.packStart(content, true, true); outer.packStart(line); row.add(outer); logList.add(row);
			// Capture click before GtkListBox's built-in click path.
			row.element.addEventListener('click', event => {
				// A link label takes the button press itself, as GtkLabel does.
				if (event.target instanceof Element && event.target.closest('a[href]')) return;
				event.stopImmediatePropagation();
				selection.click(history.entries.map(e => e.id), entry.id, event.ctrlKey, event.shiftKey);
				syncSelection();
			}, { capture: true });
			row.element.addEventListener('contextmenu', event => {
				event.preventDefault(); event.stopPropagation();
				selection.click(history.entries.map(e => e.id), entry.id, event.ctrlKey, event.shiftKey, true);
				syncSelection(); contextMenu(event);
			});
		}
		// The loading indicator is a real row (edge-reached), whereas the
		// empty-log widget is the list's placeholder and never a selectable row.
		if (history.loading) {
			const loadingRow = new gtk.GtkListBoxRow({ ...visible, selectable: false, activatable: false });
			loadingRow.add(placeholderLabel('<big><i>Loading more log entries...</i></big>'));
			logList.add(loadingRow);
		}
		syncSelection(); logScroll.element.scrollTop = scrollTop;
		clear.setSensitive(history.canClear ?? history.entries.length > 0); readAll.setSensitive(history.hasUnread);
	}
	const atLogBottom = () => {
		const el = logScroll.element;
		return el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
	};
	logScroll.element.addEventListener('scroll', () => {
		if (!history.loading && !history.exhausted && atLogBottom()) context.send('history-more');
	});
	// GtkScrolledWindow emits edge-reached on another downward gesture
	// at the bottom, even if the preceding List was short/empty. Keep the
	// exhausted hint for passive scroll events (including our own render).
	logScroll.element.addEventListener('wheel', event => {
		if (event.deltaY > 0 && !history.loading && atLogBottom()) context.send('history-more');
	}, { passive: true });
	function applyConfig(snapshot: { values: ConfigValues; themes: string[]; timezone?: string; locale?: string; zone?: GuestZone | null }) {
		updating = true;
		try {
			const old = values; values = snapshot.values; timezone = snapshot.timezone ?? timezone; locale = snapshot.locale ?? locale; zone = snapshot.zone ?? null;
			if (JSON.stringify(previousThemes) !== JSON.stringify(snapshot.themes)) {
				themes.removeAll(); for (const theme of snapshot.themes) themes.append(theme, theme);
				previousThemes = [...snapshot.themes];
			}
			for (const [path, { widget, property }] of controls) widget.setProperty(property, values[path]);
			dnd.setRevealChild(values['/do-not-disturb'] === true);
			infoLabel.setMarkup('<b>Currently only urgent notifications are shown.</b>\nNotification logging is ' + (values['/notification-log'] ? 'enabled' : 'disabled') + '.');
			min.setSensitive(values['/min-width-enabled'] === true); duration.setSensitive(values['/expire-timeout-enabled'] === true);
			custom.setSensitive(values['/date-time-format'] === 'custom');
			level.setSensitive(values['/notification-log'] === true); logApps.setSensitive(values['/notification-log'] === true);
			appsLabel.setSensitive(values['/notification-log'] === true); limit.setSensitive(values['/log-max-size-enabled'] === true);
			if (old['/date-time-format'] !== values['/date-time-format'] || old['/date-time-custom-format'] !== values['/date-time-custom-format']) renderHistory();
		} finally { updating = false; }
	}
	context.root.append(dialog.element);
	context.send('ready');
	return {
		receive(message) {
			if (disposed) return;
			switch (message.type) {
				case 'config': applyConfig(message.payload as unknown as { values: ConfigValues; themes: string[]; timezone?: string; locale?: string; zone?: GuestZone | null }); break;
				case 'applications': {
					const payload = message.payload as unknown as { rows: AppRow[]; rebuild: boolean };
					renderApps(payload.rows, payload.rebuild); break;
				}
				case 'history': history = message.payload as unknown as HistorySnapshot; renderHistory(); break;
				case 'daemon': {
					const { running, sound } = message.payload as { running: boolean; sound: boolean };
					notRunning.setRevealChild(!running); mute.setVisible(sound); muteLabel.setVisible(sound); break;
				}
				case 'icons':
					for (const [name, url] of Object.entries(message.payload as Record<string, string | null>)) if (url) assetUrls.set(name, url);
					for (const { widget, icon } of imageBindings) widget.setFromFile(assetUrls.get(icon) ?? '');
					break;
				case 'cache-size': clearPrompt(typeof message.payload === 'string' ? message.payload : null); break;
				case 'preview-error': errorDialog('Notification preview failed', String(message.payload ?? '')); break;
				case 'help-prompt': helpPrompt(); break;
				case 'help-error': errorDialog('Failed to open web browser for online documentation', String(message.payload ?? '')); break;
				case 'config-error': console.error('notifyd-config:', message.payload); break;
			}
		},
		dispose() { disposed = true; menu?.destroy(); modal?.destroy(); releaseModal?.(); dialog.destroy(); },
	};
}
