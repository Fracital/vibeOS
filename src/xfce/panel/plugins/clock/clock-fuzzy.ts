// xfce4-panel e801d6e2, plugins/clock/clock-fuzzy.c.
// Copyright (c) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. Worker text calculation; GTK property/lifecycle binding
// and timeout setup remain pending. Translation callback replaces gettext.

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
