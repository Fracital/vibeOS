// xfce4-panel e801d6e2, plugins/clock/clock-fuzzy.c.
// Copyright (c) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. XfceClockFuzzy properties, timeout and text in the
// worker; the view shows the text in a GtkLabel. The translate callback
// stands in for gettext with the clock's msgctxt values.
import { ClockWidget, type ClockOrientation, type ClockPropertySpec, type ClockValue } from './clock-widget.ts';
import { CLOCK_INTERVAL_MINUTE, ClockTimeTimeout, type ClockTime } from './clock-time.ts';
import type { ClockSleepMonitor } from './clock-sleep-monitor.ts';

export enum Fuzziness {
	FiveMinutes, FifteenMinutes, Day
}

const daySectors = [
	'Night', 'Early morning', 'Morning', 'Almost noon', 'Noon',
	'Afternoon', 'Evening', 'Late evening',
];
const hourSectors = [
	"%0 o'clock", 'five past %0', 'ten past %0', 'quarter past %0',
	'twenty past %0', 'twenty five past %0', 'half past %0',
	'twenty five to %1', 'twenty to %1', 'quarter to %1',
	'ten to %1', 'five to %1', "%1 o'clock",
];
const hourNames = [
	'one', 'two', 'three', 'four', 'five', 'six', 'seven',
	'eight', 'nine', 'ten', 'eleven', 'twelve',
];

export type Translate = (text: string, context?: string) => string;

// xfce_clock_fuzzy_update
export function fuzzyUpdate(
	hour: number, minute: number, fuzziness: Fuzziness, translate: Translate = (text) => text,
): string {
	if (fuzziness === Fuzziness.FiveMinutes || fuzziness === Fuzziness.FifteenMinutes) {
		let sector = 0;
		if (fuzziness === Fuzziness.FiveMinutes) {
			if (minute > 2) sector = Math.trunc((minute - 3) / 5) + 1;
		} else {
			if (minute > 6) sector = (Math.trunc((minute - 7) / 15) + 1) * 3;
		}
		let timeFormat = translate(hourSectors[sector]);
		let match = /%(\d)/.exec(timeFormat);
		if (match) hour += Number(match[1]);
		const isPm = hour >= 12 && hour !== 24;
		if (hour % 12 > 0) hour = hour % 12 - 1;
		else hour = 12 - hour % 12 - 1;
		if (hour === 0) {
			timeFormat = translate(hourSectors[sector], 'one');
			match = /%(\d)/.exec(timeFormat);
		}
		const pattern = match ? match[0] : '%0';
		const pos = timeFormat.indexOf(pattern);
		if (pos !== -1)
			return timeFormat.slice(0, pos) + translate(hourNames[hour], isPm ? 'pm' : 'am') + timeFormat.slice(pos + pattern.length);
		return timeFormat;
	}
	return translate(daySectors[Math.trunc(hour / 3)]);
}

const fuzzySpecs: Record<string, ClockPropertySpec> = {
	fuzziness: { type: 'u', initial: Fuzziness.FiveMinutes, min: Fuzziness.FiveMinutes, max: Fuzziness.Day },
};

// XfceClockFuzzy (a GtkLabel subclass upstream)
export class XfceClockFuzzy extends ClockWidget {
	readonly specs = fuzzySpecs;
	fuzziness = Fuzziness.FiveMinutes;
	// gtk_label_set_angle and the label text; gtk_label_set_justify CENTER
	angle = 0;
	text = '';

	// xfce_clock_fuzzy_new; xfce_clock_fuzzy_init sets the defaults
	constructor(time: ClockTime, sleepMonitor: ClockSleepMonitor | undefined, private readonly translate: Translate = text => text) {
		super(time);
		this.timeout = new ClockTimeTimeout(CLOCK_INTERVAL_MINUTE, this.time, sleepMonitor, () => this.update());
	}

	// xfce_clock_fuzzy_set_property
	protected setPropertyValue(name: string, value: unknown): boolean {
		switch (name) {
			case 'orientation': this.angle = value === 'horizontal' ? 0 : 270; this.queueResize(); return true;
			case 'container-orientation': this.containerOrientation = value as ClockOrientation; return true;
			case 'fuzziness':
				if (this.fuzziness !== value) {
					this.fuzziness = value as Fuzziness;
					this.update();
				}
				return true;
		}
		return false;
	}

	// xfce_clock_fuzzy_get_property
	get(name: string): ClockValue | undefined {
		return name === 'fuzziness' ? this.fuzziness : undefined;
	}

	// xfce_clock_fuzzy_update
	update(): boolean {
		const { hour, minute } = this.time.getTime();
		this.text = fuzzyUpdate(hour, minute, this.fuzziness ?? Fuzziness.FiveMinutes, this.translate ?? (text => text));
		this.queueResize();
		return true;
	}
}
