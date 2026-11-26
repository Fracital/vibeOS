// xfce4-panel e801d6e2, plugins/clock/clock-time.c.
// Copyright (C) 2013 Andrzej <ndrwrdck@gmail.com>.
// GPL-2.0-or-later. Date/time provider replaces GLib GDateTime.
// Format specifiers used by the shipped clock presets are implemented;
// remaining GLib format modifiers, locale era and wake-from-sleep D-Bus
// monitor are pending. Unknown formats return null, not fabricated text.

// GLib's local timezone comes from the process and guest filesystem,
// never the outer browser. The shipped guest has neither TZ nor localtime;
// g_time_zone_new_local consequently resolves UTC.
export async function guestLocalTimezone(env:Readonly<Record<string,string>>,fs:{readlink?:(path:string)=>Promise<string>}):Promise<string>{
	const valid=(zone:string)=>{try{new Intl.DateTimeFormat('en-US',{timeZone:zone});return zone;}catch{return undefined;}};
	if(env.TZ!==undefined)return valid(env.TZ.replace(/^:/,''))??'UTC';
	try{
		const target=await fs.readlink?.('/etc/localtime');
		const marker='zoneinfo/';
		if(target?.includes(marker))return valid(target.slice(target.indexOf(marker)+marker.length))??'UTC';
	}catch{/* missing localtime in the shipped guest */}
	// A custom binary TZif localtime without an IANA identifier needs the
	// guest TZif reader; do not silently substitute the host browser zone.
	return 'UTC';
}

export interface ClockDateFields {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
}

export function intervalFromFormat(format: string): number {
	for (let p = 0; p < format.length; p++) {
		if (format[p] === '%' && p + 1 < format.length) {
			if ('cNrsSTX'.includes(format[++p])) return 1;
		}
	}
	return 60;
}

export class ClockTime {
	private timezone: string | undefined;
	constructor(timezone: string, private readonly locale = 'en-US', private readonly now = () => new Date()) {
		this.setTimezone(timezone);
	}

	setTimezone(value: string): void {
		if (!value) {
			this.timezone = undefined;
			return;
		}
		try {
			new Intl.DateTimeFormat('en-US', { timeZone: value });
			this.timezone = value;
		} catch {
			this.timezone = 'UTC';
		}
	}

	getTime(date = this.now()): ClockDateFields {
		const parts = new Intl.DateTimeFormat('en-US', {
			timeZone: this.timezone, year: 'numeric', month: 'numeric', day: 'numeric',
			hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23', calendar: 'gregory', numberingSystem: 'latn',
		}).formatToParts(date);
		const get = (name: string) => Number(parts.find(part => part.type === name)?.value);
		return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
	}

	strdupStrftime(format: string, date = this.now()): string | null {
		if (!format) return null;
		const { year, month, day, hour, minute, second } = this.getTime(date);
		const hour12 = hour % 12 || 12;
		const pad = (value: number, width = 2, char = '0') => String(value).padStart(width, char);
		const text = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(this.locale, { timeZone: this.timezone, ...options }).format(date);
		const meridiem = new Intl.DateTimeFormat(this.locale, { timeZone: this.timezone, hour: 'numeric', hour12: true }).formatToParts(date).find(part => part.type === 'dayPeriod')?.value ?? '';
		let invalid = false;
		const result = format.replace(/%(-|_|0)?(.)/gs, (_, modifier: string | undefined, code: string) => {
			const numeric = (value: number, width = 2, char = '0') => modifier === '-' ? String(value) : pad(value, width, modifier === '_' ? ' ' : modifier === '0' ? '0' : char);
			switch (code) {
				case '%': return '%';
				case 'A': return text({ weekday: 'long' });
				case 'a': return text({ weekday: 'short' });
				case 'B': return text({ month: 'long' });
				case 'b':
				case 'h': return text({ month: 'short' });
				case 'Y': return numeric(year, 4);
				case 'y': return numeric(year % 100);
				case 'm': return numeric(month);
				case 'd': return numeric(day);
				case 'e': return numeric(day, 2, ' ');
				case 'H': return numeric(hour);
				case 'k': return numeric(hour, 2, ' ');
				case 'I': return numeric(hour12);
				case 'l': return numeric(hour12, 2, ' ');
				case 'M': return numeric(minute);
				case 'S': return numeric(second);
				case 'R': return pad(hour) + ':' + pad(minute);
				case 'T': return pad(hour) + ':' + pad(minute) + ':' + pad(second);
				case 'p': return meridiem;
				case 'P': return meridiem.toLocaleLowerCase(this.locale);
				case 'r': return pad(hour12) + ':' + pad(minute) + ':' + pad(second) + ' ' + meridiem;
				case 'x': return text({ dateStyle: 'short' });
				case 'X': return text({ timeStyle: 'medium' });
				case 'c': return text({ dateStyle: 'medium', timeStyle: 'medium' });
				case 's': return String(Math.floor(date.getTime() / 1000));
				case 'N': return pad(date.getUTCMilliseconds() * 1000000, 9);
				case 'n': return '\n';
				case 't': return '\t';
				case 'V': {
					const utc = new Date(Date.UTC(year, month - 1, day));
					const weekday = utc.getUTCDay() || 7;
					utc.setUTCDate(utc.getUTCDate() + 4 - weekday);
					const yearStart = Date.UTC(utc.getUTCFullYear(), 0, 1);
					return numeric(Math.ceil(((utc.getTime() - yearStart) / 86400000 + 1) / 7));
				}
				default: invalid = true; return '';
			}
		});
		if (invalid || /(?:^|[^%])%$/.test(format)) return null;
		return result || null;
	}
}
