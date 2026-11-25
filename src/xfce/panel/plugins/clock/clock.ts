// xfce4-panel e801d6e2, plugins/clock/clock.c.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// Copyright (C) 2012 Guido Berhoerster <gber@opensuse.org>.
// GPL-2.0-or-later. Worker clock lifecycle for digital/fuzzy display.
// Calendar and click commands pending.
import type { PanelProperties } from '../../panel-application.ts';
import { ClockTime, intervalFromFormat } from './clock-time.ts';
import { DigitalClock } from './clock-digital.ts';
import type { ClockFields, BinaryMode } from './clock-binary.ts';
import type { LcdOptions } from './clock-lcd.ts';
import { fuzzyUpdate } from './clock-fuzzy.ts';

export enum ClockMode { Analog, Binary, Digital, Fuzzy, Lcd }

export interface ClockState {
	mode: ClockMode;
	labels: { text: string | null; font?: string; markup: boolean }[];
	tooltip: string | null;
	graphic?: {time:ClockFields;binaryMode:BinaryMode;grid:boolean}&LcdOptions;
}

export class ClockPlugin {
	readonly time: ClockTime;
	readonly digital = new DigitalClock();
	readonly mode: ClockMode;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private readonly tooltipFormat: string;
	private readonly fuzziness: number;
	private readonly options: Omit<NonNullable<ClockState['graphic']>,'time'>;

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
		if (!Number.isInteger(this.mode)||this.mode<0||this.mode>4) throw Error('Invalid clock mode: '+this.mode);
		this.options={seconds:properties['show-seconds']===true,military:typeof properties['show-military']==='boolean'?properties['show-military']:this.mode===ClockMode.Lcd,
			binaryMode:num('binary-mode',0),grid:properties['show-grid']===true,meridiem:properties['show-meridiem']===true,
			flash:properties['flash-separators']===true,inactive:typeof properties['show-inactive']==='boolean'?properties['show-inactive']:this.mode===ClockMode.Binary};
	}

	snapshot(): ClockState {
		const now = this.now();
		const tooltip = this.time.strdupStrftime(this.tooltipFormat, now);
		if (this.mode === ClockMode.Digital) {
			const labels = this.digital.update(this.time, now);
			return { mode: this.mode, tooltip, labels: this.digital.updateLayout().map(name => ({ text: labels[name], font: name === 'date' ? this.digital.dateFont : this.digital.timeFont, markup: true })) };
		}
		const time=this.time.getTime(now);
		if(this.mode!==ClockMode.Fuzzy)return {mode:this.mode,tooltip,labels:[],graphic:{time,...this.options}};
		const {hour,minute}=time;
		return { mode: this.mode, tooltip, labels: [{ text: fuzzyUpdate(hour, minute, this.fuzziness), markup: false }] };
	}

	start(): void {
		this.dispose();
		const interval = Math.min(this.mode === ClockMode.Digital ? this.digital.interval() : this.options.seconds || (this.mode===ClockMode.Lcd && this.options.flash) ? 1 : 60, intervalFromFormat(this.tooltipFormat));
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
