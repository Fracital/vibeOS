// xfce4-panel e801d6e2, plugins/clock/clock.c.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// Copyright (C) 2012 Guido Berhoerster <gber@opensuse.org>.
// GPL-2.0-or-later. Worker clock lifecycle for digital/fuzzy display.
// Analog/binary/LCD view integration, calendar and click commands pending.
import type { PanelProperties } from '../../panel-application.ts';
import { ClockTime, intervalFromFormat } from './clock-time.ts';
import { DigitalClock } from './clock-digital.ts';
import { fuzzyUpdate } from './clock-fuzzy.ts';

export enum ClockMode { Analog, Binary, Digital, Fuzzy, Lcd }

export interface ClockState {
	mode: ClockMode;
	labels: { text: string | null; font?: string; markup: boolean }[];
	tooltip: string | null;
}

export class ClockPlugin {
	readonly time: ClockTime;
	readonly digital = new DigitalClock();
	readonly mode: ClockMode;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private readonly tooltipFormat: string;
	private readonly fuzziness: number;

	constructor(properties: PanelProperties, locale: string, private readonly update: (state: ClockState) => void, private readonly now = () => new Date()) {
		const str = (name: string, fallback: string) => typeof properties[name] === 'string' ? properties[name] : fallback;
		const num = (name: string, fallback: number) => typeof properties[name] === 'number' ? properties[name] : fallback;
		this.time = new ClockTime(str('timezone', ''), locale, now);
		this.mode = num('mode', ClockMode.Digital);
		this.tooltipFormat = str('tooltip-format', '%A %d %B %Y');
		this.fuzziness = num('fuzziness', 0);
		this.digital.layout = num('digital-layout', 0);
		this.digital.timeFont = str('digital-time-font', 'Sans Regular 8');
		this.digital.dateFont = str('digital-date-font', 'Sans Regular 8');
		this.digital.timeFormat = str('digital-time-format', '%R');
		this.digital.dateFormat = str('digital-date-format', '%Y-%m-%d');
		if (!['digital-layout','digital-time-font','digital-date-font','digital-time-format','digital-date-format'].some(name => name in properties)
			&& typeof properties['digital-format'] === 'string') {
			this.digital.layout = 3;
			this.digital.timeFormat = properties['digital-format'];
		}
		if (this.mode !== ClockMode.Digital && this.mode !== ClockMode.Fuzzy)
			throw Error('Native clock mode not implemented: ' + this.mode);
	}

	snapshot(): ClockState {
		const now = this.now();
		const tooltip = this.time.strdupStrftime(this.tooltipFormat, now);
		if (this.mode === ClockMode.Digital) {
			const labels = this.digital.update(this.time, now);
			return { mode: this.mode, tooltip, labels: this.digital.updateLayout().map(name => ({ text: labels[name], font: name === 'date' ? this.digital.dateFont : this.digital.timeFont, markup: true })) };
		}
		const { hour, minute } = this.time.getTime(now);
		return { mode: this.mode, tooltip, labels: [{ text: fuzzyUpdate(hour, minute, this.fuzziness), markup: false }] };
	}

	start(): void {
		this.dispose();
		const interval = Math.min(this.mode === ClockMode.Digital ? this.digital.interval() : 60, intervalFromFormat(this.tooltipFormat));
		const tick = () => {
			this.update(this.snapshot());
			const time = this.now();
			const fields = this.time.getTime(time);
			const delay = interval === 60 ? (60 - fields.second) * 1000 : 1000 - time.getMilliseconds();
			this.timer = setTimeout(tick, delay);
		};
		tick();
	}

	dispose(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
	}
}
