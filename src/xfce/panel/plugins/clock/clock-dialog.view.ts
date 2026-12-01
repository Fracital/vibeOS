// xfce4-panel e801d6e2, plugins/clock/clock.c clock_plugin_configure_plugin
// and common/resources/clock-dialog.glade.
// GPL-2.0-or-later. The clock properties dialog. GObject bindings become a
// sync from the effective clock values (a ClockPlugin built from the stored
// xfconf values) and xfconf writes through the worker on user changes.
import {
	GtkBox, GtkCheckButton, GtkComboBoxText, GtkDialog, GtkEntry, GtkEntryCompletion, GtkFontButton, GtkFontChooserDialog,
	GtkFrame, GtkGrid, GtkLabel, GtkListStore, GtkScale, type GtkTreeStore, type GtkWidget, type TreeIter,
} from '../../../../vgtk/index.ts';
import type { FontFamily } from '../../../../vgtk/platform/choosers.ts';
import type { ConfiguredPlugin } from '../../panel-application.ts';
import { ClockTimers, intlZone, type ClockTime } from './clock-time.ts';
import type { ClockValue } from './clock-widget.ts';
import { DigitalLayout } from './clock-digital.ts';
import { ClockMode, ClockPlugin, modeActive, tzMatch, tooltipFormats, digitalTimeFormats, digitalDateFormats, type ClockState, type ClockMessage } from './clock.ts';

const formatTooltip = 'The format describes the date and time parts to insert into the panel. For example, %Y will be substituted with the year, %m with the month and %d with the day. Similarly, <b></b> tags will make the text bold. See the "Help" page for additional information.';

// gtk_entry_completion_set_match_func, which vgtk's completion lacks
class ZoneCompletion extends GtkEntryCompletion {
	private target?: GtkEntry;
	override attach(entry?: GtkEntry): void {
		this.target = entry;
		super.attach(entry);
	}
	override complete(): void {
		const entry = this.target;
		const model = this.getProperty<GtkTreeStore>('model');
		const text = entry?.getText() ?? '';
		if (!entry || !model || text.length < this.getProperty<number>('minimum-key-length')) {
			entry?.showCompletion([]);
			return;
		}
		const column = this.getProperty<number>('text-column');
		const matches = model.getRows().map((iter: TreeIter) => ({ iter, text: String(model.get(iter, column) ?? '') }))
			.filter(item => tzMatch(text, item.text));
		entry.showCompletion(this.getProperty('popup-completion') ? matches : []);
	}
}

export interface ClockDialogHooks {
	change(key: string, value: ClockValue): void;
	help(): void;
	// a plugin-event intent to the worker
	send(event: string, value?: string): void;
	present?(dialog: GtkDialog): void;
}

// gtk_widget_show and gtk_widget_hide that survive the dialog's show_all
function showWidget(widget: GtkWidget, visible: boolean): void {
	widget.setProperty('no-show-all', !visible);
	widget.setVisible(visible);
}

// clock_plugin_configure_plugin_mode_changed's names[]
const modeWidgets = [
	['show-seconds', 'show-seconds'], ['binary-box', 'binary-mode'], ['show-military', 'show-military'],
	['flash-separators', 'flash-separators'], ['show-meridiem', 'show-meridiem'], ['digital-box', 'digital-layout'],
	['digital-box', 'digital-date-format'], ['digital-box', 'digital-time-format'], ['digital-box', 'digital-date-font'],
	['digital-box', 'digital-time-font'], ['fuzziness-box', 'fuzziness'], ['show-inactive', 'show-inactive'], ['show-grid', 'show-grid'],
] as const;

interface Binding {
	get(): ClockValue;
	set(value: ClockValue): void;
}

export class ClockDialogView extends GtkDialog {
	private raw: Record<string, unknown>;
	private model: ClockPlugin;
	private updating = false;
	private readonly objects = new Map<string, GtkWidget>();
	private readonly bindings = new Map<string, Binding>();
	// plugin and time bindings live for the dialog; clock bindings follow
	// the mode, as they die with the clock they were made on
	private readonly bound = new Set<string>(['time-config-tool', 'timezone', 'mode', 'tooltip-format', 'command', 'show-week-numbers']);
	private readonly timezone: GtkEntry;
	private zonecompletionIdle?: ReturnType<typeof setTimeout>;
	private fontTarget?: GtkFontButton;

	// clock_plugin_configure_plugin
	constructor(readonly plugin: ConfiguredPlugin, private readonly state: ClockState | undefined, private readonly hooks: ClockDialogHooks) {
		super({ title: 'Clock', 'icon-name': 'org.xfce.panel.clock', resizable: false, visible: true });
		this.raw = { ...plugin.properties };
		this.model = this.createModel();
		const vbox = new GtkBox({ orientation: 'vertical', spacing: 6, 'border-width': 6, visible: true });
		this.getContentArea().packStart(vbox, true, true);

		const settings = this.frame(vbox, 'Time Settings', true);
		this.timezone = this.entry('timezone-name', 'Name of a timezone corresponding a file in the zoneinfo database, for example "America/New_York". Leave empty to use the localtime.');
		settings.attach(this.label('Time_zone:'), 0, 0);
		settings.attach(this.timezone, 1, 0);
		const tool = this.entry('time-config-tool-name', 'Command to start on right-click "Time settings" menu item. Default is "time-admin".');
		settings.attach(this.label('Configuration tool:'), 0, 1);
		settings.attach(tool, 1, 1);

		const calendar = this.frame(vbox, 'Calendar', true);
		const weeks = this.check('show-week-numbers', '_Show week numbers');
		calendar.attach(weeks, 0, 0, 2);
		const command = this.entry('command', 'If set, this command is run when the plugin is left-clicked, instead of displaying the default calendar.');
		calendar.attach(this.label('Co_mmand:'), 0, 1);
		calendar.attach(command, 1, 1);

		const appearance = this.frame(vbox, 'Appearance', true);
		const mode = this.combo('mode', ['Analog', 'Binary', 'Digital', 'Fuzzy', 'LCD']);
		mode.setProperty('hexpand', true);
		appearance.attach(this.label('_Layout:'), 0, 0);
		appearance.attach(mode, 1, 0);
		const tooltipChooser = new GtkComboBoxText({ visible: true });
		this.objects.set('tooltip-chooser', tooltipChooser);
		appearance.attach(this.label('_Tooltip format:'), 0, 1);
		appearance.attach(tooltipChooser, 1, 1);
		const tooltipFormat = this.entry('tooltip-format', formatTooltip);
		appearance.attach(tooltipFormat, 0, 2, 2);

		const options = this.frame(vbox, 'Clock Options', false);
		options.setProperty('hexpand', true);
		const binaryBox = new GtkGrid({ visible: true, hexpand: true, 'row-spacing': 6, 'column-spacing': 12 });
		this.objects.set('binary-box', binaryBox);
		binaryBox.attach(this.label('Binary mode:'), 0, 0);
		const binaryMode = this.combo('binary-mode', ['Decimal', 'Sexagesimal', 'Binary time']);
		binaryMode.setProperty('hexpand', true);
		binaryBox.attach(binaryMode, 1, 0);
		options.attach(binaryBox, 0, 0, 2);
		options.attach(this.check('show-seconds', 'Display _seconds'), 0, 1, 2);
		options.attach(this.check('show-military', '24-_hour clock'), 0, 2, 2);
		options.attach(this.check('flash-separators', 'Fl_ash time separators'), 0, 3, 2);
		options.attach(this.check('show-meridiem', 'Sho_w AM/PM'), 0, 4, 2);

		const digitalBox = new GtkGrid({ visible: true, hexpand: true, 'row-spacing': 6, 'column-spacing': 12 });
		this.objects.set('digital-box', digitalBox);
		digitalBox.attach(this.label('_Layout:'), 0, 0);
		const digitalLayout = this.combo('digital-layout', ['Date, then time', 'Time, then date', 'Date Only', 'Time Only']);
		digitalLayout.setProperty('hexpand', true);
		digitalLayout.setProperty('active', 0);
		digitalBox.attach(digitalLayout, 1, 0);
		digitalBox.attach(this.digitalPart('digital-date', 'Date'), 0, 1, 2);
		digitalBox.attach(this.digitalPart('digital-time', 'Time'), 0, 2, 2);
		options.attach(digitalBox, 0, 5, 2);

		const fuzzinessBox = new GtkBox({ visible: true, orientation: 'horizontal' });
		this.objects.set('fuzziness-box', fuzzinessBox);
		fuzzinessBox.packStart(this.label('F_uzziness:'), false, true);
		// the adjustment's upper 3 with page size 1 allows 0 to 2
		const scale = new GtkScale({ visible: true, hexpand: true, min: 0, max: 2, step: 1, digits: 0, 'value-pos': 'right' });
		this.objects.set('fuzziness', scale);
		this.bindings.set('fuzziness', { get: () => Math.round(scale.getValue()), set: value => scale.setValue(Number(value)) });
		scale.connect('value-changed', () => this.userChanged('fuzziness'));
		fuzzinessBox.packStart(scale, true, true);
		options.attach(fuzzinessBox, 0, 6, 2);
		options.attach(this.check('show-inactive', 'Show _inactive segments'), 0, 7, 2);
		options.attach(this.check('show-grid', 'Show gri_d'), 0, 8, 2);

		this.bindings.set('time-config-tool', this.entryBinding(tool, 'time-config-tool'));

		this.timezone.connect('changed', () => this.validateEntryTz(this.timezone));
		this.bindings.set('timezone', this.entryBinding(this.timezone, 'timezone'));
		this.syncBinding('timezone');

		// idle add the zone completion
		this.zonecompletionIdle = setTimeout(() => this.configureZoneinfoModel(), 0);

		mode.connect('changed', () => this.configurePluginModeChanged(mode));
		this.syncBinding('mode');
		this.syncBinding('time-config-tool');

		this.bindings.set('tooltip-format', this.entryBinding(tooltipFormat, 'tooltip-format'));
		this.syncBinding('tooltip-format');
		this.configurePluginChooserFill(tooltipChooser, tooltipFormat, tooltipFormats);

		this.bindings.set('command', this.entryBinding(command, 'command'));
		this.syncBinding('command');
		this.syncBinding('show-week-numbers');

		digitalLayout.connect('changed', () => this.digitalLayoutChanged(digitalLayout));
		this.digitalLayoutChanged(digitalLayout);

		const timeFormat = this.objects.get('digital-time-format') as GtkEntry;
		timeFormat.connect('changed', () => this.validateEntryText(timeFormat));
		this.configurePluginChooserFill(this.objects.get('digital-time-chooser') as GtkComboBoxText, timeFormat, digitalTimeFormats);

		const dateFormat = this.objects.get('digital-date-format') as GtkEntry;
		dateFormat.connect('changed', () => this.validateEntryText(dateFormat));
		this.configurePluginChooserFill(this.objects.get('digital-date-chooser') as GtkComboBoxText, dateFormat, digitalDateFormats);

		this.addButton('Help', -11);
		this.addButton('Close', -7);
		this.setDefaultResponse(-7);
		this.connect('response', (_, response: number) => {
			if (response === -11) this.hooks.help();
			else this.destroy();
		});
	}

	// the effective clock for the stored values, with plugin->time's zone
	private createModel(): ClockPlugin {
		const zone = this.state?.zone;
		const timezone = typeof this.raw.timezone === 'string' ? this.raw.timezone : '';
		return new ClockPlugin(this.raw, {
			locale: zone?.locale, localZone: zone?.local, sleepMonitor: null, timers: new ClockTimers(false),
			resolve: identifier => identifier === timezone && zone ? zone.active : intlZone(identifier),
		});
	}

	private get time(): ClockTime {
		return this.model.time;
	}

	private frame(parent: GtkBox, title: string, spaced: boolean): GtkGrid {
		const frame = new GtkFrame({ 'shadow-type': 'none', 'label-xalign': 0, visible: true, 'margin-bottom': spaced ? 18 : 0 });
		frame.setLabelWidget(new GtkLabel({ label: '<b>' + title + '</b>', 'use-markup': true, 'margin-bottom': 6, visible: true }));
		const grid = new GtkGrid({ visible: true, 'margin-start': 18, 'row-spacing': 6, 'column-spacing': 12 });
		frame.add(grid);
		parent.packStart(frame, false, true);
		return grid;
	}

	// the clock-dialog.glade labels with use-underline; a label without an
	// underscore has no mnemonic, so the flag does not change it
	private label(text: string, bold = false): GtkLabel {
		return new GtkLabel({ label: bold ? '<b>' + text + '</b>' : text, 'use-markup': bold, 'use-underline': true, xalign: 0, visible: true });
	}

	private entry(id: string, tooltip: string): GtkEntry {
		const entry = new GtkEntry({ visible: true, hexpand: true });
		entry.setIconFromIconName('secondary', 'help-contents');
		entry.setIconActivatable('primary', false);
		entry.setIconTooltipText('secondary', tooltip);
		this.objects.set(id, entry);
		return entry;
	}

	private entryBinding(entry: GtkEntry, name: string): Binding {
		entry.connect('changed', () => this.userChanged(name));
		return { get: () => entry.getText(), set: value => entry.setText(String(value)) };
	}

	private check(name: string, label: string): GtkCheckButton {
		const widget = new GtkCheckButton({ label, visible: true });
		// gtk_button_set_use_underline: use-underline on the button's label
		const child = widget.getChild();
		if (child instanceof GtkLabel) child.setUseUnderline(true);
		this.objects.set(name, widget);
		this.bindings.set(name, { get: () => widget.getActive(), set: value => widget.setActive(Boolean(value)) });
		widget.connect('toggled', () => this.userChanged(name));
		return widget;
	}

	private combo(name: string, items: string[]): GtkComboBoxText {
		const widget = new GtkComboBoxText({ visible: true });
		items.forEach((item, i) => widget.append(String(i), item));
		this.objects.set(name, widget);
		this.bindings.set(name, { get: () => widget.getProperty<number>('active'), set: value => widget.setProperty('active', Number(value)) });
		widget.connect('changed', () => this.userChanged(name));
		return widget;
	}

	private font(name: string): GtkFontButton {
		const widget = new GtkFontButton({ visible: true, 'font-name': 'Sans 12' });
		this.objects.set(name, widget);
		this.bindings.set(name, { get: () => widget.getFontName(), set: value => widget.setFontName(String(value)) });
		widget.connect('notify::font-name', () => this.userChanged(name));
		widget.connect('choose-font', () => {
			this.fontTarget = widget;
			this.hooks.send('fonts');
		});
		return widget;
	}

	private digitalPart(id: 'digital-date' | 'digital-time', title: string): GtkGrid {
		const kind = id === 'digital-date' ? 'date' : 'time';
		const grid = new GtkGrid({ visible: true, 'row-spacing': 6, 'column-spacing': 12 });
		this.objects.set(id, grid);
		grid.attach(this.label(title, true), 0, 0, 3);
		const fontLabel = this.label('Font:');
		fontLabel.setProperty('margin-start', 18);
		grid.attach(fontLabel, 0, 1);
		grid.attach(this.font('digital-' + kind + '-font'), 1, 1);
		const formatLabel = this.label('Format:');
		formatLabel.setProperty('margin-start', 18);
		grid.attach(formatLabel, 0, 2);
		const chooser = new GtkComboBoxText({ visible: true, hexpand: true });
		this.objects.set('digital-' + kind + '-chooser', chooser);
		grid.attach(chooser, 1, 2);
		const entry = this.entry('digital-' + kind + '-format', formatTooltip);
		entry.setProperty('margin-start', 18);
		this.bindings.set('digital-' + kind + '-format', this.entryBinding(entry, 'digital-' + kind + '-format'));
		grid.attach(entry, 0, 3, 2);
		return grid;
	}

	// a bound widget the user changed: g_object_bind_property's reverse
	// direction, then the property's xfconf binding
	private userChanged(name: string): void {
		if (this.updating || !this.bound.has(name)) return;
		const binding = this.bindings.get(name);
		if (!binding) return;
		const value = binding.get();
		if (this.model.values()[name] === value) return;
		this.raw = { ...this.raw, [name]: value };
		this.hooks.change(name, value);
	}

	// G_BINDING_SYNC_CREATE and later notifications from the clock
	private syncBinding(name: string): void {
		const value = this.model.values()[name];
		const binding = this.bindings.get(name);
		if (value === undefined || !binding || binding.get() === value) return;
		const before = this.updating;
		this.updating = true;
		try {
			binding.set(value);
		} finally {
			this.updating = before;
		}
	}

	// clock_plugin_configure_plugin_mode_changed
	private configurePluginModeChanged(combo: GtkComboBoxText): void {
		const mode = combo.getProperty<number>('active') as ClockMode;
		if (mode < ClockMode.Analog || mode > ClockMode.Lcd) return;
		const active = modeActive(mode);

		// show or hide the dialog widgets
		const shown = new Set<string>();
		modeWidgets.forEach(([widget], i) => { if (active & (1 << (i + 1))) shown.add(widget); });
		for (const [widget] of modeWidgets) {
			const object = this.objects.get(widget);
			if (object) showWidget(object, shown.has(widget));
		}

		// make sure the new mode is set; the mode binding already wrote it
		if (this.model.mode !== mode) {
			this.raw = { ...this.raw, mode };
			this.model.dispose();
			this.model = this.createModel();
		}

		// connect the bindings
		for (const [, binding] of modeWidgets) this.bound.delete(binding);
		modeWidgets.forEach(([, binding], i) => {
			if (active & (1 << (i + 1))) {
				this.bound.add(binding);
				this.syncBinding(binding);
			}
		});
	}

	// clock_plugin_digital_layout_changed
	private digitalLayoutChanged(combo: GtkComboBoxText): void {
		const date = this.objects.get('digital-date')!, time = this.objects.get('digital-time')!;
		const show = showWidget;
		switch (combo.getProperty<number>('active')) {
			case DigitalLayout.Date: show(date, true); show(time, false); break;
			case DigitalLayout.Time: show(date, false); show(time, true); break;
			case DigitalLayout.DateTime: show(date, true); show(time, true); break;
			case DigitalLayout.TimeDate: show(date, true); show(time, true); break;
		}
	}

	// clock_plugin_configure_plugin_chooser_changed
	private configurePluginChooserChanged(combo: GtkComboBoxText, entry: GtkEntry, formats: readonly (string | null)[]): void {
		const active = combo.getProperty<number>('active');
		if (active < 0) return;
		const format = formats[active];
		if (format) {
			entry.setText(format);
			showWidget(entry, false);
		} else {
			showWidget(entry, true);
		}
	}

	// clock_plugin_validate_format_specifier
	private validateFormatSpecifier(entry: GtkEntry, format: string): void {
		if (this.time.strdupStrftime(format) === null) entry.addCssClass('error');
		else entry.removeCssClass('error');
	}

	// clock_plugin_validate_entry_text
	private validateEntryText(entry: GtkEntry): void {
		this.validateFormatSpecifier(entry, entry.getText());
	}

	// clock_plugin_validate_entry_tz; the file test runs in the worker and
	// clock_plugin_validate_timezone applies its answer
	private validateEntryTz(entry: GtkEntry): void {
		const text = entry.getText();
		if (text === '') {
			entry.removeCssClass('error');
			return;
		}
		this.hooks.send('validate-timezone', text);
	}

	// clock_plugin_validate_timezone
	private validateTimezone(text: string, regular: boolean): void {
		if (this.timezone.getText() !== text) return;
		if (text !== '' && !regular) this.timezone.addCssClass('error');
		else this.timezone.removeCssClass('error');
	}

	// clock_plugin_configure_plugin_chooser_fill. Each row keeps its format;
	// the separator row and "Custom Format" have none.
	private configurePluginChooserFill(combo: GtkComboBoxText, entry: GtkEntry, formats: readonly string[]): void {
		// clock_plugin_configure_plugin_chooser_separator reads COLUMN_SEPARATOR,
		// which is TRUE only for the row with id "separator"
		combo.setRowSeparatorFunc((box, index) => box.getRowId(index) === 'separator');
		const rows: (string | null)[] = [];
		const activeFormat = entry.getText();
		let hasActive = false;
		for (const format of formats) {
			const preview = this.time.strdupStrftime(format);
			if (preview) {
				combo.append(String(rows.length), preview);
				rows.push(format);
				if (!hasActive && activeFormat && activeFormat === format) {
					combo.setProperty('active', rows.length - 1);
					showWidget(entry, false);
					hasActive = true;
				}
			} else {
				console.warn('Getting a time preview failed for format specifier ' + format + ', so omitting it from the list of default formats.');
			}
		}

		combo.append('separator', '');
		rows.push(null);

		combo.append('custom', 'Custom Format');
		rows.push(null);
		if (!hasActive) {
			combo.setProperty('active', rows.length - 1);
			showWidget(entry, true);
			this.validateFormatSpecifier(entry, entry.getText());
		}
		combo.connect('changed', () => this.configurePluginChooserChanged(combo, entry, rows));
	}

	// clock_plugin_configure_zoneinfo_model, with the list from the worker
	private configureZoneinfoModel(): void {
		this.zonecompletionIdle = undefined;
		this.hooks.send('zoneinfo');
	}

	private zoneinfoReady(names: string[]): void {
		const store = new GtkListStore(['string']);
		for (const name of [...names].sort((a, b) => a.localeCompare(b))) store.append([name]);
		const completion = new ZoneCompletion({ 'popup-single-match': true });
		completion.setModel(store);
		this.timezone.setCompletion(completion);
		completion.setTextColumn(0);
	}

	private fontsReady(families: FontFamily[]): void {
		const target = this.fontTarget;
		if (!target || !this.hooks.present) return;
		const chooser = new GtkFontChooserDialog({ title: target.getProperty<string>('title') || 'Pick a Font', visible: true });
		chooser.setFonts(families);
		chooser.connect('response', (_, response: number) => {
			const font = chooser.getFont();
			if (response === -3 && font) target.chooseFont(font);
			chooser.destroy();
		});
		this.hooks.present(chooser);
	}

	// worker answers for this dialog
	receive(message: ClockMessage): void {
		if (message.kind === 'zoneinfo') this.zoneinfoReady(message.names);
		else if (message.kind === 'timezone-valid') this.validateTimezone(message.text, message.regular);
		else if (message.kind === 'fonts') this.fontsReady(message.families);
	}

	// a reloaded configuration: resync every live binding
	updateProperties(properties: ConfiguredPlugin['properties']): void {
		this.raw = { ...properties };
		this.model.dispose();
		this.model = this.createModel();
		for (const name of this.bound) this.syncBinding(name);
	}

	// clock_plugin_configure_plugin_free
	override destroy(): void {
		if (this.zonecompletionIdle !== undefined) clearTimeout(this.zonecompletionIdle);
		this.zonecompletionIdle = undefined;
		this.model.dispose();
		super.destroy();
	}
}
