// xfce4-panel e801d6e2, plugins/clock/clock-digital.c.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. XfceClockDigital properties, timeout, label texts and
// layout in the worker. The view's two GtkLabels apply the Pango markup and
// font description the worker sends.
import { ClockWidget, type ClockOrientation, type ClockPropertySpec, type ClockValue } from './clock-widget.ts';
import { ClockTimeTimeout, intervalFromFormat, type ClockTime } from './clock-time.ts';
import type { ClockSleepMonitor } from './clock-sleep-monitor.ts';

export enum DigitalLayout { DateTime, TimeDate, Date, Time }

export const DEFAULT_DIGITAL_TIME_FORMAT = '%R';
export const DEFAULT_DIGITAL_DATE_FORMAT = '%Y-%m-%d';
const DEFAULT_FONT = 'Sans Regular 8';

const digitalSpecs: Record<string, ClockPropertySpec> = {
	'digital-layout': { type: 'u', initial: DigitalLayout.DateTime, min: DigitalLayout.DateTime, max: DigitalLayout.Time },
	'digital-date-font': { type: 's', initial: DEFAULT_FONT },
	'digital-date-format': { type: 's', initial: DEFAULT_DIGITAL_DATE_FORMAT },
	'digital-time-font': { type: 's', initial: DEFAULT_FONT },
	'digital-time-format': { type: 's', initial: DEFAULT_DIGITAL_TIME_FORMAT },
};

const pangoTags = new Set(['b', 'big', 'i', 's', 'sub', 'sup', 'small', 'tt', 'u', 'span']);

// the accept/reject half of pango_parse_markup: well formed text with
// Pango's tags and the XML entities. The view does the actual parsing.
export function pangoMarkupValid(markup: string): boolean {
	const stack: string[] = [];
	const tag = /<(\/?)([A-Za-z]+)((?:\s+[A-Za-z_-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
	const entity = /&(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9A-Fa-f]+);/y;
	for (let i = 0; i < markup.length;) {
		const c = markup[i];
		if (c === '<') {
			tag.lastIndex = i;
			const match = tag.exec(markup);
			if (!match || !pangoTags.has(match[2])) return false;
			if (match[1]) {
				if (stack.pop() !== match[2] || match[3]) return false;
			} else if (!match[4]) stack.push(match[2]);
			i = tag.lastIndex;
		} else if (c === '&') {
			entity.lastIndex = i;
			if (!entity.exec(markup)) return false;
			i = entity.lastIndex;
		} else if (c === '>') {
			return false;
		} else i++;
	}
	return stack.length === 0;
}

export interface DigitalLabel {
	name: 'date' | 'time';
	markup: string | null;
	font: string;
}

// XfceClockDigital (a GtkBox holding a homogeneous vbox of two labels)
export class XfceClockDigital extends ClockWidget {
	readonly specs = digitalSpecs;
	layout = DigitalLayout.DateTime;
	dateFormat = DEFAULT_DIGITAL_DATE_FORMAT;
	dateFont = DEFAULT_FONT;
	timeFormat = DEFAULT_DIGITAL_TIME_FORMAT;
	timeFont = DEFAULT_FONT;
	// gtk_label_set_angle on both labels
	angle = 0;
	// the label texts, which keep their last good value
	timeLabel: string | null = null;
	dateLabel: string | null = null;
	// gtk_box_pack_start order: the time label, then the date label
	labelOrder: ('date' | 'time')[] = ['time', 'date'];
	labelVisible = { date: true, time: true };
	private anchoredDone = false;

	// xfce_clock_digital_new; xfce_clock_digital_init sets the defaults
	constructor(time: ClockTime, sleepMonitor: ClockSleepMonitor | undefined) {
		super(time);
		this.timeout = new ClockTimeTimeout(intervalFromFormat(this.timeFormat), this.time, sleepMonitor, () => this.update());
		this.updateLayout();
	}

	// xfce_clock_digital_set_property
	protected setPropertyValue(name: string, value: unknown): boolean {
		let known = true;
		switch (name) {
			case 'orientation': this.angle = value === 'horizontal' ? 0 : 270; break;
			case 'container-orientation': this.containerOrientation = value as ClockOrientation; break;
			case 'digital-layout': this.layout = value as DigitalLayout; this.updateLayout(); break;
			case 'digital-date-font': this.dateFont = value as string; break;
			case 'digital-date-format': this.dateFormat = value as string; break;
			case 'digital-time-font': this.timeFont = value as string; break;
			case 'digital-time-format': this.timeFormat = value as string; break;
			default: known = false;
		}

		// reschedule the timeout and redraw
		const interval = Math.min(intervalFromFormat(this.dateFormat), intervalFromFormat(this.timeFormat));
		this.timeout.setInterval(interval);
		this.update();
		return known;
	}

	// xfce_clock_digital_get_property
	get(name: string): ClockValue | undefined {
		switch (name) {
			case 'digital-layout': return this.layout;
			case 'digital-date-format': return this.dateFormat;
			case 'digital-date-font': return this.dateFont;
			case 'digital-time-format': return this.timeFormat;
			case 'digital-time-font': return this.timeFont;
		}
		return undefined;
	}

	// xfce_clock_digital_finalize
	override destroy(): void {
		super.destroy();
	}

	// xfce_clock_digital_update: a failed format or markup leaves the label
	update(): void {
		// timeout_new emits time-changed before the fields exist
		if (this.timeFormat === undefined) return;
		const time = this.time.strdupStrftime(this.timeFormat);
		if (time !== null && pangoMarkupValid(time)) this.timeLabel = time;
		const date = this.time.strdupStrftime(this.dateFormat);
		if (date !== null && pangoMarkupValid(date)) this.dateLabel = date;
		this.queueDraw();
	}

	// xfce_clock_digital_update_layout
	updateLayout(): void {
		this.labelVisible = { date: false, time: false };
		if (this.layout === DigitalLayout.Date) {
			this.labelVisible.date = true;
		} else if (this.layout === DigitalLayout.Time) {
			this.labelVisible.time = true;
		} else if (this.layout === DigitalLayout.DateTime) {
			this.labelVisible = { date: true, time: true };
			this.labelOrder = ['date', 'time'];
		} else {
			this.labelVisible = { date: true, time: true };
			this.labelOrder = ['time', 'date'];
		}
		this.queueResize();
	}

	// the visible labels in box order, as the view packs them
	labels(): DigitalLabel[] {
		return this.labelOrder.filter(name => this.labelVisible[name]).map(name => ({
			name, markup: name === 'date' ? this.dateLabel : this.timeLabel, font: name === 'date' ? this.dateFont : this.timeFont,
		}));
	}

	// xfce_clock_digital_anchored: a user of the single digital-format
	// property from 4.10 gets layout "time only" with that format, the best
	// that maps. Runs once, when the clock is first added to the plugin.
	anchored(hasProperty: (name: string) => boolean, getString: (name: string) => string | undefined): void {
		if (this.anchoredDone) return;
		this.anchoredDone = true;

		// see if any of the new properties are set
		for (const name of ['digital-layout', 'digital-time-font', 'digital-time-format', 'digital-date-font', 'digital-date-format'])
			if (hasProperty(name)) return;

		// new user, see if they have an old format
		if (!hasProperty('digital-format')) return;

		// set layout to time only and time format to old format
		const format = getString('digital-format') ?? DEFAULT_DIGITAL_TIME_FORMAT;
		this.freezeNotify();
		this.set('digital-layout', DigitalLayout.Time);
		this.set('digital-time-format', format);
		this.thawNotify();
	}
}
