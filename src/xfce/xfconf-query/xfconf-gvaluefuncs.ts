// xfconf 4.21.2, common/xfconf-gvaluefuncs.c, LGPL-2.0-only.
// Copyright (c) 2016 Ali Abdallah, 2008 Brian Tarricone.
// Only CLI conversion functions and GVariant mappings are used here.
// Skipped: equality, free/dup, hash conversion, and GLib allocation helpers.
export interface Variant {
	signature: string;
	value: unknown;
}

const types = {
	empty: '', string: 's', int: 'i', double: 'd', bool: 'b', array: 'av',
	uint: 'u', uchar: 'y', char: 'n', uint16: 'q', int16: 'n',
	uint64: 't', int64: 'x', float: 'float',
} as const;
export type GType = keyof typeof types;

export function xfconfGtypeFromString(type: string): GType | undefined {
	return Object.hasOwn(types, type) ? type as GType : undefined;
}

export function xfconfStringFromGtype(type: GType): string {
	return type;
}

export function gTypeName(type: GType): string {
	return ({
		empty: 'void', string: 'gchararray', int: 'gint', double: 'gdouble',
		bool: 'gboolean', array: 'GPtrArray', uint: 'guint', uchar: 'guchar',
		char: 'gchar', uint16: 'XfconfUInt16', int16: 'XfconfInt16',
		uint64: 'guint64', int64: 'gint64', float: 'gfloat',
	})[type];
}

function parseInteger(str: string): bigint | undefined {
	const match = /^\s*([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/.exec(str);
	if (!match) return undefined;
	const [, sign, digits] = match;
	const n = BigInt(/^0[0-7]+$/.test(digits) ? '0o' + digits.slice(1) : digits);
	return sign === '-' ? -n : n;
}

export function xfconfGvalueFromString(type: GType, str: string): Variant | undefined {
	const signature = types[type];
	if (type === 'string') return { signature, value: str };
	if (type === 'bool') return str === 'true' || str === 'false' ? { signature, value: str === 'true' } : undefined;
	if (type === 'array') return { signature, value: [] };
	if (type === 'empty') return undefined;
	if (type === 'double' || type === 'float') {
		if (!/^\s*[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|inf(?:inity)?|nan(?:\([^)]*\))?)$/i.test(str)) return undefined;
		let value = /^\s*-?inf/i.test(str) ? (str.trim().startsWith('-') ? -Infinity : Infinity) :
			/^\s*\+inf/i.test(str) ? Infinity : Number(str);
		if (type === 'float') {
			if (value < 1.1754943508222875e-38 || value > 3.4028234663852886e38) return undefined;
			value = Math.fround(value);
		}
		return { signature, value };
	}
	const limits = {
		uchar: [0n, 255n], char: [-128n, 127n], uint: [0n, 4294967295n],
		int: [-2147483648n, 2147483647n], uint16: [0n, 65535n], int16: [-32768n, 32767n],
		uint64: [0n, 18446744073709551615n], int64: [-9223372036854775808n, 9223372036854775807n],
	};
	let value = parseInteger(str);
	if (value === undefined) return undefined;
	const [min, max] = limits[type];
	// g_ascii_strtoull accepts negative magnitudes and wraps.
	if (type === 'uint64' && value < 0n && value >= -max) value = BigInt.asUintN(64, value);
	// strtol/strtoul in wasm32 saturate on overflow before the range check.
	if (type === 'int64') value = value < min ? min : value > max ? max : value;
	if (type === 'uint64') value = value > max ? max : value;
	if (type === 'int') value = value < min ? min : value > max ? max : value;
	if (type === 'uint') {
		if (value < 0n && value >= -max) value = BigInt.asUintN(32, value);
		else if (value > max || value < -max) value = max;
	}
	if (value < min || value > max) return undefined;
	return { signature, value: type === 'int64' || type === 'uint64' ? value : Number(value) };
}

export function xfconfStringFromGvalue(val: Variant): string | undefined {
	switch (val.signature) {
		case 's': case 'y': case 'n': case 'q': case 'i': case 'u': case 'x': case 't': return String(val.value);
		case 'b': return val.value ? 'true' : 'false';
		case 'd': case 'float': {
			const n = Number(val.value);
			if (Number.isNaN(n)) return 'nan';
			if (!Number.isFinite(n)) return n < 0 ? '-inf' : 'inf';
			// toFixed uses exponential form for large doubles; Intl avoids that.
			return Math.abs(n) >= 1e21
				? n.toLocaleString('en-US', { useGrouping: false, minimumFractionDigits: 6, maximumFractionDigits: 6 })
				: Object.is(n, -0) ? '-0.000000' : n.toFixed(6);
		}
		default: return undefined;
	}
}

// xfconf_basic_gvariant_to_gvalue normalizes 16-bit integers to 32-bit.
export function xfconfBasicGvariantToGtype(value: Variant): GType | undefined {
	return ({ s: 'string', y: 'uchar', n: 'int', q: 'uint', i: 'int', u: 'uint',
		x: 'int64', t: 'uint64', d: 'double', b: 'bool', av: 'array' } as Record<string, GType>)[value.signature];
}
