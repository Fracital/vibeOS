// xfce4-panel e801d6e2, plugins/clock/clock-digital.c.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. Digital text and layout callbacks. Pango text markup
// and actual font metrics are supplied by vgtk; legacy xfconf migration
// and preferences dialog remain pending.
import { ClockTime, intervalFromFormat } from './clock-time.ts';

export enum DigitalLayout { DateTime, TimeDate, Date, Time }

export class DigitalClock {
	layout = DigitalLayout.DateTime;
	dateFont = 'Sans Regular 8';
	dateFormat = '%Y-%m-%d';
	timeFont = 'Sans Regular 8';
	timeFormat = '%R';

	update(time: ClockTime, date: Date) {
		return {
			time: time.strdupStrftime(this.timeFormat, date),
			date: time.strdupStrftime(this.dateFormat, date),
		};
	}

	updateLayout(): readonly ('date' | 'time')[] {
		switch (this.layout) {
			case DigitalLayout.Date: return ['date'];
			case DigitalLayout.Time: return ['time'];
			case DigitalLayout.DateTime: return ['date', 'time'];
			default: return ['time', 'date'];
		}
	}

	interval(): number {
		return Math.min(intervalFromFormat(this.dateFormat), intervalFromFormat(this.timeFormat));
	}
}
