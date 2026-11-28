// GTK 3.24 gdk/gdkrgba.c gdk_rgba_parse and gdk_rgba_to_string, the color
// format of Docklike's indicatorColor and inactiveColor keys. LGPL-2.1+.
// pango_color_parse covers '#' colors here; its rgb.txt names are not
// carried, so a named color reads as unparsable (the default color).
export interface GdkRGBA { red: number; green: number; blue: number; alpha: number }

const clamp = (x: number, low: number, high: number) => x > high ? high : x < low ? low : x;
const space = /^[ \t\n\v\f\r]*/;

// g_ascii_strtod prefix: the number and the rest of the string
function strtod(str: string): [number, string] | null {
	const match = /^[ \t\n\v\f\r]*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(str);
	if (!match) return null;
	return [Number(match[0].trim()), str.slice(match[0].length)];
}

function parseRgbValue(str: string): [number, string] | null {
	const parsed = strtod(str);
	if (!parsed || !Number.isFinite(parsed[0])) return null;
	let [number, rest] = parsed;
	const p = rest.replace(space, '');
	if (p.startsWith('%')) {
		rest = p.slice(1);
		number = clamp(number / 100, 0, 1);
	} else number = clamp(number / 255, 0, 1);
	return [number, rest];
}

// pango_color_parse for '#' plus 3, 6, 9 or 12 hex digits
function pangoColorParse(spec: string): GdkRGBA | null {
	if (!spec.startsWith('#')) return null;
	const hex = spec.slice(1);
	if (![3, 6, 9, 12].includes(hex.length) || !/^[0-9a-fA-F]+$/.test(hex)) return null;
	const len = hex.length / 3;
	const component = (i: number) => {
		let value = parseInt(hex.slice(i * len, (i + 1) * len), 16);
		let bits = len * 4;
		value <<= 16 - bits;
		while (bits < 16) {
			value |= value >> bits;
			bits *= 2;
		}
		return value / 65535;
	};
	return { red: component(0), green: component(1), blue: component(2), alpha: 1 };
}

export function rgbaParse(spec: string): GdkRGBA | null {
	let str = spec, hasAlpha: boolean, a = 1;
	if (str.startsWith('rgba')) {
		hasAlpha = true;
		str = str.slice(4);
	} else if (str.startsWith('rgb')) {
		hasAlpha = false;
		str = str.slice(3);
	} else return pangoColorParse(str);

	str = str.replace(space, '');
	if (!str.startsWith('(')) return null;
	str = str.slice(1);
	const values: number[] = [];
	for (let i = 0; i < 3; i++) {
		str = str.replace(space, '');
		const parsed = parseRgbValue(str);
		if (!parsed) return null;
		values.push(parsed[0]);
		str = parsed[1].replace(space, '');
		if (i < 2) {
			if (!str.startsWith(',')) return null;
			str = str.slice(1);
		}
	}
	if (hasAlpha) {
		if (!str.startsWith(',')) return null;
		str = str.slice(1).replace(space, '');
		const parsed = strtod(str);
		// g_ascii_strtod with no digits returns 0 and leaves the pointer
		if (parsed) {
			a = parsed[0];
			str = parsed[1];
		} else a = 0;
		str = str.replace(space, '');
	}
	if (!str.startsWith(')')) return null;
	str = str.slice(1).replace(space, '');
	if (str !== '') return null;
	return { red: clamp(values[0], 0, 1), green: clamp(values[1], 0, 1), blue: clamp(values[2], 0, 1), alpha: clamp(a, 0, 1) };
}

// printf "%g": six significant digits, trailing zeros removed
function formatG(value: number): string {
	if (value === 0) return '0';
	const exponent = Math.floor(Math.log10(Math.abs(Number(value.toPrecision(6)))));
	if (exponent < -4 || exponent >= 6) {
		const [mantissa, power] = value.toExponential(5).split('e');
		const trimmed = mantissa.replace(/\.?0+$/, '');
		return trimmed + 'e' + (power.startsWith('-') ? '-' : '+') + power.replace(/^[+-]/, '').padStart(2, '0');
	}
	const fixed = value.toFixed(Math.max(0, 5 - exponent));
	return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
}

export function rgbaToString(rgba: GdkRGBA): string {
	const c = (v: number) => Math.trunc(0.5 + clamp(v, 0, 1) * 255);
	if (rgba.alpha > 0.999)
		return 'rgb(' + c(rgba.red) + ',' + c(rgba.green) + ',' + c(rgba.blue) + ')';
	return 'rgba(' + c(rgba.red) + ',' + c(rgba.green) + ',' + c(rgba.blue) + ',' + formatG(clamp(rgba.alpha, 0, 1)) + ')';
}

// a CSS color for canvas and DOM painting
export function rgbaToCss(rgba: GdkRGBA): string {
	return 'rgba(' + rgba.red * 255 + ',' + rgba.green * 255 + ',' + rgba.blue * 255 + ',' + rgba.alpha + ')';
}
