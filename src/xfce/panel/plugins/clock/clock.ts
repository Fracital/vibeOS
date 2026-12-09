// xfce4-panel e801d6e2, plugins/clock/clock.c.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// Copyright (C) 2012 Guido Berhoerster <gber@opensuse.org>.
// GPL-2.0-or-later. ClockPlugin in the worker: its properties and xfconf
// binding, the per-mode clock widget, the tooltip timeout, the click
// command, the "Time settings" item and the guest file lookups the
// properties dialog needs. The button, calendar and dialog live in the view.
import { GObject } from '../../../../vgtk/object.ts';
import {
	ClockTime, ClockTimeTimeout, ClockTimers, intervalFromFormat, intlZone, resolveTimeZone, guestLocalZone, localeFromEnv,
	utcZone, type ClockZone, type ZoneFs,
} from './clock-time.ts';
import { clockSleepMonitorCreate, type ClockSleepMonitor, type SleepMonitorHost } from './clock-sleep-monitor.ts';
import { ClockWidget, validClockValue, type ClockOrientation, type ClockPropertySpec, type ClockValue } from './clock-widget.ts';
import { XfceClockAnalog } from './clock-analog.ts';
import { XfceClockBinary, type BinaryMode, type ClockFields } from './clock-binary.ts';
import { XfceClockDigital, DEFAULT_DIGITAL_DATE_FORMAT, DEFAULT_DIGITAL_TIME_FORMAT } from './clock-digital.ts';
import { XfceClockFuzzy, type Translate } from './clock-fuzzy.ts';
import { XfceClockLcd, type LcdOptions } from './clock-lcd.ts';
import type { FontFamily } from '../../../../vgtk/platform/choosers.ts';
import { XfcePanelPluginMode as PanelPluginMode } from '../../vgtk-panel/libxfce4panel-enums.ts';

export enum ClockMode { Analog, Binary, Digital, Fuzzy, Lcd }

export { PanelPluginMode };

// TRANSLATORS: adjust this accordingly for your locale format
export const DEFAULT_TOOLTIP_FORMAT = '%A %d %B %Y';
// the command for "Time settings"; distributions adjust it
export const DEFAULT_TIME_CONFIG_TOOL = 'time-admin';
// the posix directory names; posix or right zones are typed by hand
export const ZONEINFO_DIR = '/usr/share/zoneinfo/';

export const tooltipFormats = [DEFAULT_TOOLTIP_FORMAT, '%x', 'Week %V'] as const;
export const digitalTimeFormats = [DEFAULT_DIGITAL_TIME_FORMAT, '%T', '%-H:%M', '%H:%M', '%I:%M %p', '%H:%M:%S', '%-l:%M:%S %P'] as const;
export const digitalDateFormats = [
	DEFAULT_DIGITAL_DATE_FORMAT, '%Y %B %d', '%m/%d/%Y', '%B %d, %Y', '%b %d, %Y', '%d/%m/%Y', '%d %B %Y',
	'%d %b %Y', '%A, %B %d, %Y', '%a, %b %d, %Y', '%A, %d %B %Y', '%a, %d %b %Y',
] as const;

const b = (initial: boolean): ClockPropertySpec => ({ type: 'b', initial });
const u = (initial: number, min: number, max: number): ClockPropertySpec => ({ type: 'u', initial, min, max });
const s = (initial: string): ClockPropertySpec => ({ type: 's', initial });

// clock_plugin_class_init, in clock_plugin_construct's bind order
export const pluginSpecs: Record<string, ClockPropertySpec> = {
	mode: u(ClockMode.Digital, ClockMode.Analog, ClockMode.Lcd),
	'tooltip-format': s(DEFAULT_TOOLTIP_FORMAT),
	command: s(''),
	'show-week-numbers': b(true),
	'rotate-vertically': b(true),
	'time-config-tool': s(DEFAULT_TIME_CONFIG_TOOL),
};
const timeSpecs: Record<string, ClockPropertySpec> = { timezone: s('') };

// clock_plugin_set_mode: the properties bound to each mode's clock
export const modeProperties: readonly (readonly string[])[] = [
	['show-seconds', 'show-military'],
	['show-seconds', 'binary-mode', 'show-inactive', 'show-grid'],
	['digital-layout', 'digital-time-format', 'digital-date-format', 'digital-time-font', 'digital-date-font'],
	['fuzziness'],
	['show-seconds', 'show-military', 'show-meridiem', 'flash-separators', 'show-inactive'],
];

// every xfconf property the plugin binds, for the worker's write check;
// the initial values are the GParamSpec defaults, not the per-mode init
export const clockProperties: Record<string, ClockPropertySpec> = {
	...pluginSpecs, ...timeSpecs,
	'show-seconds': b(false), 'show-military': b(false), 'binary-mode': u(0, 0, 2), 'show-inactive': b(true),
	'show-grid': b(false), 'show-meridiem': b(true), 'flash-separators': b(false), fuzziness: u(0, 0, 2),
	'digital-layout': u(0, 0, 3), 'digital-date-font': s('Sans Regular 8'), 'digital-time-font': s('Sans Regular 8'),
	'digital-date-format': s(DEFAULT_DIGITAL_DATE_FORMAT), 'digital-time-format': s(DEFAULT_DIGITAL_TIME_FORMAT),
};

type Graphic = { time: ClockFields; binaryMode: BinaryMode; grid: boolean } & LcdOptions;

export interface ClockState {
	mode: ClockMode;
	labels: { text: string | null; font?: string; markup: boolean }[];
	// gtk_widget_set_tooltip_markup; null until the pointer first enters
	tooltip: string | null;
	graphic?: Graphic;
	// clock_plugin_calendar_show and clock_plugin_set_calendar_options
	calendar: { year: number; month: number; day: number; showWeekNumbers: boolean };
	// a non-empty command replaces the calendar on click
	command: string;
	// the "Time settings" menu item
	timeConfig: { sensitive: boolean; tooltip: string | null };
	// what the dialog needs to rebuild plugin->time for its previews
	zone: { local: ClockZone; active: ClockZone; locale: string };
	values: Record<string, ClockValue>;
}

export type ClockMessage =
	| { kind: 'error'; primary: string; secondary: string }
	| { kind: 'zoneinfo'; names: string[] }
	| { kind: 'timezone-valid'; text: string; regular: boolean }
	| { kind: 'fonts'; families: FontFamily[] };

export interface ClockOptions {
	locale?: string;
	localZone?: ClockZone;
	resolve?: (identifier: string) => ClockZone | undefined;
	now?: () => Date;
	timers?: ClockTimers;
	panelMode?: PanelPluginMode;
	// g_find_program_in_path, answered from a lookup done before construct
	findProgram?: (name: string) => string | undefined;
	spawn?: (argv: string[]) => Promise<unknown>;
	// xfconf_g_property_bind's object to channel direction
	persist?: (key: string, value: ClockValue) => void;
	message?: (message: ClockMessage) => void;
	update?: (state: ClockState) => void;
	sleep?: SleepMonitorHost;
	sleepMonitor?: ClockSleepMonitor | null;
	translate?: Translate;
	fs?: Pick<GuestFs, 'readDir' | 'stat' | 'lstat'>;
	// the guest font catalog for the digital font buttons
	fonts?: { list(): Promise<FontFamily[]> };
}

interface GuestFs {
	readDir(path: string): Promise<string[]>;
	stat(path: string): Promise<{ directory: boolean; executable?: boolean; kind?: string; symlink?: boolean }>;
	lstat?(path: string): Promise<{ directory: boolean; symlink?: boolean; kind?: string }>;
	readFile?(path: string): Promise<Uint8Array>;
	readlink?(path: string): Promise<string>;
}

export interface ClockServices {
	env?: Readonly<Record<string, string>>;
	fs: GuestFs;
	launcher: { spawn(argv: string[]): Promise<unknown> };
	fonts?: { list(): Promise<FontFamily[]> };
}

// g_shell_parse_argv (glib gshell.c tokenize_command_line and
// g_shell_unquote): quoting, backslashes and comments, no expansion
export function shellParseArgv(command: string): string[] {
	const args: string[] = [];
	let word = '', started = false, quote: '"' | "'" | undefined;
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (quote === "'") {
			if (c === "'") quote = undefined;
			else word += c;
			continue;
		}
		if (c === '\\') {
			if (i + 1 === command.length) throw Error('Text ended just after a "\\" character. (The text was "' + command + '")');
			const n = command[++i];
			if (n === '\n') continue;
			if (quote === '"' && !['"', '\\', '$', '`'].includes(n)) word += '\\';
			word += n; started = true;
			continue;
		}
		if (quote === '"') {
			if (c === '"') quote = undefined;
			else word += c;
			continue;
		}
		if (c === '"' || c === "'") { quote = c; started = true; continue; }
		if (c === ' ' || c === '\t' || c === '\n') {
			if (started) args.push(word);
			word = ''; started = false;
			continue;
		}
		if (c === '#' && !started) {
			while (i + 1 < command.length && command[i + 1] !== '\n') i++;
			continue;
		}
		word += c; started = true;
	}
	if (quote) throw Error('Text ended before matching quote was found for ' + quote + '. (The text was "' + command + '")');
	if (started) args.push(word);
	if (!args.length) throw Error('Text was empty (or contained only whitespace)');
	return args;
}

// g_find_program_in_path over the guest filesystem
export async function findProgramInPath(name: string, env: Readonly<Record<string, string>>, fs: Pick<GuestFs, 'stat'>): Promise<string | undefined> {
	const executable = async (path: string) => {
		try {
			const info = await fs.stat(path);
			return !info.directory && info.executable === true;
		} catch {
			return false;
		}
	};
	if (name.includes('/')) return await executable(name) ? name : undefined;
	const candidates = (env.PATH ?? '/bin:/usr/bin:.').split(':').map(dir => (dir || '.') + '/' + name);
	const hits = await Promise.all(candidates.map(async path => (await executable(path)) ? path : undefined));
	return hits.find(path => path !== undefined);
}

export class ClockPlugin extends GObject {
	clock?: ClockWidget;
	mode = ClockMode.Digital;
	tooltipFormat = DEFAULT_TOOLTIP_FORMAT;
	tooltipTimeout?: ClockTimeTimeout;
	tooltipMarkup: string | null = null;
	command = '';
	showWeekNumbers = true;
	timeConfigTool = DEFAULT_TIME_CONFIG_TOOL;
	rotateVertically = true;
	readonly time: ClockTime;
	// may be undefined if no sleep monitor could be instantiated
	readonly sleepMonitor?: ClockSleepMonitor;
	timeConfigSensitive = false;
	timeConfigTooltip: string | null = null;
	panelMode: PanelPluginMode;
	private readonly options: ClockOptions;
	private readonly timers: ClockTimers;
	private started = false;
	private queued = false;
	private binding = false;
	private constructed = false;

	// clock_plugin_init, then clock_plugin_construct
	constructor(private readonly stored: Record<string, unknown>, options: ClockOptions = {}) {
		super();
		this.options = options;
		this.panelMode = options.panelMode ?? PanelPluginMode.Horizontal;
		this.timers = options.timers ?? new ClockTimers(false);
		this.time = new ClockTime(options.localZone ?? utcZone, options.locale ?? 'C', options.now, options.resolve ?? intlZone, this.timers);
		this.sleepMonitor = options.sleepMonitor === undefined ? clockSleepMonitorCreate(options.sleep) : options.sleepMonitor ?? undefined;
		this.connect('notify::time-config-tool', () => this.configureConfigToolChanged());
		this.configureConfigToolChanged();
		this.construct();
	}

	// ClockPlugin factory for the panel worker: g_time_zone_new_local,
	// g_time_zone_new_identifier and g_find_program_in_path read the guest
	// before construct, which needs their results synchronously
	static async create(services: ClockServices, properties: Record<string, unknown>, options: ClockOptions = {}): Promise<ClockPlugin> {
		const env = services.env ?? {};
		const fs = services.fs as GuestFs & ZoneFs;
		const tzProp = typeof properties.timezone === 'string' && properties.timezone ? properties.timezone : undefined;
		const tool = typeof properties['time-config-tool'] === 'string' ? properties['time-config-tool'] : DEFAULT_TIME_CONFIG_TOOL;
		const name = tool ? tool.split(' ')[0] : undefined;
		const [localZone, resolvedTz, foundProgram] = await Promise.all([
			guestLocalZone(env, fs),
			tzProp ? resolveTimeZone(tzProp, env, fs) : Promise.resolve(undefined),
			name !== undefined ? findProgramInPath(name, env, services.fs) : Promise.resolve(undefined),
		]);
		const zones = new Map<string, ClockZone | undefined>();
		if (tzProp) zones.set(tzProp, resolvedTz);
		const programs = new Map<string, string | undefined>();
		if (name !== undefined) programs.set(name, foundProgram);
		return new ClockPlugin(properties, {
			locale: localeFromEnv(env), localZone,
			resolve: identifier => zones.has(identifier) ? zones.get(identifier) : intlZone(identifier),
			findProgram: name => programs.get(name),
			spawn: argv => services.launcher.spawn(argv),
			fs: services.fs,
			fonts: services.fonts,
			...options,
		});
	}

	// clock_plugin_get_property
	get(name: string): ClockValue | undefined {
		switch (name) {
			case 'mode': return this.mode;
			case 'tooltip-format': return this.tooltipFormat;
			case 'command': return this.command;
			case 'show-week-numbers': return this.showWeekNumbers;
			case 'time-config-tool': return this.timeConfigTool;
			case 'rotate-vertically': return this.rotateVertically;
		}
		return undefined;
	}

	// clock_plugin_set_property, through g_object_set
	set(name: string, value: unknown): void {
		const spec = pluginSpecs[name];
		if (!spec || !validClockValue(spec, value)) {
			console.warn('invalid value for clock property ' + name);
			return;
		}
		switch (name) {
			case 'mode':
				if (this.mode !== value) {
					this.mode = value as ClockMode;
					this.setMode();
				}
				break;
			case 'tooltip-format': this.tooltipFormat = value as string; break;
			case 'command':
				this.command = value as string;
				// a non-empty command disables toggling; the view hides the
				// calendar window when it sees the command
				this.changed();
				break;
			case 'show-week-numbers':
				this.showWeekNumbers = value as boolean;
				this.setCalendarOptions();
				break;
			case 'time-config-tool': this.timeConfigTool = value as string; break;
			case 'rotate-vertically':
				if (this.rotateVertically !== value) {
					this.rotateVertically = value as boolean;
					this.setMode();
				}
				break;
		}
		this.notify(name);
	}

	// panel_properties_bind (common/panel-xfconf.c) with save FALSE: set the
	// stored values in list order, then write later changes back
	private bindProperties(target: { set(name: string, value: unknown): void; get(name: string): ClockValue | undefined } & GObject, names: readonly string[]): void {
		this.binding = true;
		try {
			for (const name of names) if (Object.hasOwn(this.stored, name)) target.set(name, this.stored[name]);
		} finally {
			this.binding = false;
		}
		for (const name of names) {
			target.connect('notify::' + name, () => {
				if (this.binding) return;
				const value = target.get(name);
				if (value !== undefined && value !== this.stored[name]) this.options.persist?.(name, value);
			});
		}
	}

	// xfconf_g_property_bind's channel to object direction: a change of one
	// bound property reaches only this plugin, as set_property. A property
	// of another clock mode is only stored, for when that mode binds it.
	// False for a name the clock does not bind.
	xfconfChanged(name: string, value: unknown): boolean {
		const target = Object.hasOwn(pluginSpecs, name) ? this
			: Object.hasOwn(timeSpecs, name) ? this.time
			: modeProperties[this.mode].includes(name) ? this.clock
			: modeProperties.some(names => names.includes(name)) ? null : undefined;
		if (target === undefined) return false;
		// a reset property keeps the object's value, as xfconf does
		if (value === undefined) return true;
		this.stored[name] = value;
		if (!target || target.get(name) === value) return true;
		this.binding = true;
		try {
			target.set(name, value);
		} finally {
			this.binding = false;
		}
		return true;
	}

	// clock_plugin_leave_notify_event: stop a running tooltip timeout
	leaveNotifyEvent(): boolean {
		this.tooltipTimeout?.free();
		this.tooltipTimeout = undefined;
		return false;
	}

	// clock_plugin_enter_notify_event: start the tooltip timeout if needed,
	// without the sleep monitor
	enterNotifyEvent(): boolean {
		if (this.tooltipTimeout === undefined) {
			const interval = intervalFromFormat(this.tooltipFormat);
			this.tooltipTimeout = new ClockTimeTimeout(interval, this.time, undefined, () => this.tooltip());
		}
		return false;
	}

	// clock_plugin_button_press_event for the worker's half: buttons 1 and 2
	// toggle the calendar (done in the view) or run the command
	async buttonPressEvent(button: number, type: 'press' | '2press' | '3press' = 'press'): Promise<'calendar' | 'handled' | 'pass'> {
		if (button === 1 || button === 2) {
			if (type === 'press' && !this.command) return 'calendar';
			if (type === 'press' && this.command) await this.spawnCommandLine(this.command, 'Failed to execute clock command');
			return 'handled';
		}
		// bypass GtkToggleButton and go to the plugin's handler (the menu)
		return 'pass';
	}

	// xfce_spawn_command_line, with xfce_dialog_show_error on failure
	private async spawnCommandLine(command: string, primary: string): Promise<void> {
		try {
			const argv = shellParseArgv(command);
			if (!this.options.spawn) throw Error('No guest launcher');
			await this.options.spawn(argv);
		} catch (error) {
			this.options.message?.({ kind: 'error', primary, secondary: error instanceof Error ? error.message : String(error) });
		}
	}

	// clock_plugin_construct
	private construct(): void {
		// the view always shows "Properties" for the clock

		// connect all properties
		this.bindProperties(this, Object.keys(pluginSpecs));
		this.bindProperties(this.time, Object.keys(timeSpecs));
		this.constructed = true;

		// make sure a mode is set
		if (this.mode === ClockMode.Digital) this.setMode();
	}

	// clock_plugin_free_data
	freeData(): void {
		this.tooltipTimeout?.free();
		this.tooltipTimeout = undefined;
		this.clock?.destroy();
		this.clock = undefined;
		this.time.finalize();
		this.sleepMonitor?.finalize();
		this.timers.dispose();
		this.dispose();
	}

	// clock_plugin_size_changed: the button requests its own size
	sizeChanged(_size: number): boolean {
		return true;
	}

	// clock_plugin_mode_changed
	modeChanged(mode: PanelPluginMode): void {
		this.panelMode = mode;
		if (!this.clock) return;
		this.clock.set('container-orientation', mode === PanelPluginMode.Horizontal ? 'horizontal' : 'vertical');
		if (this.rotateVertically) this.clock.set('orientation', mode === PanelPluginMode.Vertical ? 'vertical' : 'horizontal');
	}

	// clock_plugin_get_request_mode; the preferred sizes are the button's,
	// measured in the view
	getRequestMode(): 'width-for-height' | 'height-for-width' {
		return this.panelMode === PanelPluginMode.Horizontal ? 'width-for-height' : 'height-for-width';
	}

	// clock_plugin_configure_config_tool_changed
	configureConfigToolChanged(): void {
		const application = this.timeConfigTool === '' ? [] : this.timeConfigTool.split(' ');
		const path = application[0] !== undefined ? this.options.findProgram?.(application[0]) : undefined;
		this.timeConfigSensitive = path !== undefined;
		this.timeConfigTooltip = this.timeConfigSensitive ? null : 'Configuration tool not found, please set it in the settings dialog';
		this.changed();
	}

	// clock_plugin_configure_run_config_tool
	async configureRunConfigTool(): Promise<void> {
		await this.spawnCommandLine(this.timeConfigTool, 'Failed to execute command "' + this.timeConfigTool + '".');
	}

	// clock_plugin_configure_zoneinfo_model_insert
	async zoneinfoModelInsert(names: string[], parent: string): Promise<void> {
		const fs = this.options.fs;
		if (!fs) return;
		const dirlen = ZONEINFO_DIR.length;
		if (parent.endsWith('posix') || parent.endsWith('right')) return;
		let entries: string[];
		try {
			entries = await fs.readDir(parent);
		} catch {
			return;
		}
		for (const name of entries) {
			const filename = parent.replace(/\/$/, '') + '/' + name;
			let directory = false;
			try {
				directory = (await fs.stat(filename)).directory;
			} catch {
				directory = false;
			}
			if (directory) {
				let symlink = false;
				try {
					const info = await fs.lstat?.(filename);
					symlink = info?.symlink === true || info?.kind === 'symbolic-link';
				} catch {
					symlink = false;
				}
				if (!symlink) await this.zoneinfoModelInsert(names, filename);
			} else {
				names.push(filename.slice(dirlen));
			}
		}
	}

	// clock_plugin_configure_zoneinfo_model: the list for the completion
	async configureZoneinfoModel(): Promise<string[]> {
		const names: string[] = [];
		await this.zoneinfoModelInsert(names, ZONEINFO_DIR);
		return names;
	}

	// clock_plugin_validate_timezone: g_file_test (G_FILE_TEST_IS_REGULAR)
	async validateTimezone(text: string): Promise<boolean> {
		if (text === '') return true;
		const fs = this.options.fs;
		if (!fs) return false;
		try {
			const info = await fs.stat(ZONEINFO_DIR + text.replace(/^\/+/, ''));
			return !info.directory && (info.kind === undefined || info.kind === 'regular');
		} catch {
			return false;
		}
	}

	// clock_plugin_set_mode
	setMode(): void {
		this.clock?.destroy();

		// create a new clock
		const time = this.time, monitor = this.sleepMonitor;
		let clock: ClockWidget;
		if (this.mode === ClockMode.Analog) clock = new XfceClockAnalog(time, monitor);
		else if (this.mode === ClockMode.Binary) clock = new XfceClockBinary(time, monitor);
		else if (this.mode === ClockMode.Digital) clock = new XfceClockDigital(time, monitor);
		else if (this.mode === ClockMode.Fuzzy) clock = new XfceClockFuzzy(time, monitor, this.options.translate);
		else clock = new XfceClockLcd(time, monitor);
		this.clock = clock;
		clock.connect('queue-draw', () => this.changed());
		clock.connect('queue-resize', () => this.changed());

		const containerOrientation: ClockOrientation = this.panelMode === PanelPluginMode.Horizontal ? 'horizontal' : 'vertical';
		clock.set('container-orientation', containerOrientation);
		if (this.rotateVertically) clock.set('orientation', this.panelMode === PanelPluginMode.Vertical ? 'vertical' : 'horizontal');

		this.bindProperties(clock, modeProperties[this.mode]);

		// gtk_container_add emits hierarchy-changed for the digital clock
		if (clock instanceof XfceClockDigital) {
			clock.anchored(name => Object.hasOwn(this.stored, name), name => {
				const value = this.stored[name];
				return typeof value === 'string' ? value : undefined;
			});
		}
		clock.visible = true;
		this.changed();
	}

	// clock_plugin_tooltip: set the tooltip and keep the timeout running
	tooltip(): boolean {
		this.tooltipMarkup = this.time.strdupStrftime(this.tooltipFormat);
		this.changed();
		return true;
	}

	// clock_plugin_set_calendar_options: GTK_CALENDAR_SHOW_HEADING and
	// SHOW_DAY_NAMES always, week numbers on request (applied by the view)
	setCalendarOptions(): void {
		this.changed();
	}

	// queue one state message per main loop turn
	private changed(): void {
		if (!this.constructed || !this.started || this.queued) return;
		this.queued = true;
		queueMicrotask(() => {
			this.queued = false;
			if (this.started) this.options.update?.(this.snapshot());
		});
	}

	values(): Record<string, ClockValue> {
		const values: Record<string, ClockValue> = {};
		for (const name of Object.keys(pluginSpecs)) values[name] = this.get(name)!;
		values.timezone = this.time.timezone;
		return { ...values, ...this.clock?.values() };
	}

	snapshot(): ClockState {
		const now = this.time.now();
		const fields = this.time.getTime(now);
		const clock = this.clock;
		let labels: ClockState['labels'] = [];
		let graphic: Graphic | undefined;
		if (clock instanceof XfceClockDigital) {
			labels = clock.labels().map(label => ({ text: label.markup, font: label.font, markup: true }));
		} else if (clock instanceof XfceClockFuzzy) {
			labels = [{ text: clock.text, markup: false }];
		} else if (clock) {
			const time = { hour: fields.hour, minute: fields.minute, second: fields.second };
			const base = { time, binaryMode: 0 as BinaryMode, grid: false, seconds: false, military: false, meridiem: false, flash: false, inactive: false };
			if (clock instanceof XfceClockAnalog) graphic = { ...base, seconds: clock.showSeconds, military: clock.showMilitary };
			else if (clock instanceof XfceClockBinary) graphic = { ...base, seconds: clock.showSeconds, binaryMode: clock.mode, inactive: clock.showInactive, grid: clock.showGrid };
			else if (clock instanceof XfceClockLcd) graphic = { ...base, seconds: clock.showSeconds, military: clock.showMilitary, meridiem: clock.showMeridiem, flash: clock.flashSeparators, inactive: clock.showInactive };
		}
		return {
			mode: this.mode, labels, tooltip: this.tooltipMarkup, graphic,
			calendar: { year: fields.year, month: fields.month, day: fields.day, showWeekNumbers: this.showWeekNumbers },
			command: this.command,
			timeConfig: { sensitive: this.timeConfigSensitive, tooltip: this.timeConfigTooltip },
			zone: { local: this.time.localZone, active: this.time.activeZone, locale: this.time.locale },
			values: this.values(),
		};
	}

	// the worker's plugin-event intents from the view
	async event(name: string | undefined, value: unknown): Promise<ClockMessage | undefined> {
		switch (name) {
			case 'enter': this.enterNotifyEvent(); return;
			case 'leave': this.leaveNotifyEvent(); return;
			case 'button-press': if (typeof value === 'number') await this.buttonPressEvent(value); return;
			case 'time-settings': await this.configureRunConfigTool(); return;
			case 'zoneinfo': {
				const message: ClockMessage = { kind: 'zoneinfo', names: await this.configureZoneinfoModel() };
				this.options.message?.(message);
				return message;
			}
			case 'fonts': {
				let families: FontFamily[] = [];
				try {
					families = await this.options.fonts?.list() ?? [];
				} catch {
					families = [];
				}
				const message: ClockMessage = { kind: 'fonts', families };
				this.options.message?.(message);
				return message;
			}
			case 'validate-timezone': {
				if (typeof value !== 'string') return;
				const message: ClockMessage = { kind: 'timezone-valid', text: value, regular: await this.validateTimezone(value) };
				this.options.message?.(message);
				return message;
			}
		}
		return;
	}

	// arm the timeouts once the worker published the first snapshot
	start(): void {
		this.started = true;
		this.timers.start();
		this.sleepMonitor?.start();
	}

	override dispose(): void {
		if (this.started || this.constructed) {
			this.started = false;
			this.constructed = false;
			this.freeData();
			return;
		}
		super.dispose();
	}
}

// clock_plugin_tz_match_func: the casefolded, NFKD normalized zone name
// contains the key, which GtkEntryCompletion normalizes the same way
export function tzMatch(key: string, item: string | null | undefined): boolean {
	if (item == null) return false;
	const fold = (text: string) => text.normalize('NFKD').toLocaleLowerCase();
	return fold(item).includes(fold(key));
}

// clock_plugin_configure_plugin_mode_changed: the active items for each mode
export function modeActive(mode: ClockMode): number {
	switch (mode) {
		case ClockMode.Analog: return 1 << 1 | 1 << 3;
		case ClockMode.Binary: return 1 << 1 | 1 << 2 | 1 << 12 | 1 << 13;
		case ClockMode.Digital: return 1 << 6 | 1 << 7 | 1 << 8 | 1 << 9 | 1 << 10;
		case ClockMode.Fuzzy: return 1 << 11;
		case ClockMode.Lcd: return 1 << 1 | 1 << 3 | 1 << 4 | 1 << 5 | 1 << 12;
	}
	return 0;
}
