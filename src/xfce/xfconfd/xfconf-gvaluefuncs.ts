// xfconf 4.21.2, common/xfconf-gvaluefuncs.c and xfconfd/xfconf-backend-perchannel-xml.c.
// LGPL-2.0-only, copyright 2016 Ali Abdallah and 2008 Brian Tarricone. GValue ownership is represented by immutable typed variants.
// XML-only float and char metadata is retained even though GVariant widens them.
import type { Variant } from '../../vgtk/platform/types';
import { XfconfError } from './xfconf-backend';

export interface StoredValue {
	type: string;
	variant: Variant;
	items?: StoredValue[];
	// A G_TYPE_STRING GValue holding NULL: compares unequal to "" and is written as (null).
	nullString?: true;
}

const signatures: Record<string, string> = {
	string: 's', uchar: 'y', char: 'n', uint: 'u', int: 'i',
	uint64: 't', int64: 'x', float: 'd', double: 'd', bool: 'b', uint16: 'q', int16: 'n',
};

export function defaultValue(type: string): StoredValue | undefined {
	if (type === 'empty') return undefined;
	if (type === 'array') return { type, variant: { signature: 'av', value: [] }, items: [] };
	if (!Object.hasOwn(signatures, type)) throw new Error('Invalid XML value: ' + type);
	const signature = signatures[type];
	return { type, variant: { signature, value: signature === 's' ? '' : signature === 'b' ? false : ['x', 't'].includes(signature) ? 0n : 0 } };
}

// C isspace and g_ascii_isspace: space, \t, \n, \v, \f and \r.
const space = '[ \\t\\n\\v\\f\\r]*';
// musl __intscan consumes a bare "0x" prefix and returns 0, so *endptr is 0.
const integerPattern = new RegExp('^' + space + '([+-]?)(0[xX][0-9a-fA-F]*|0[0-7]*|[1-9][0-9]*)$');

// musl __intscan with base 0 (strtol, strtoul and the strtoull_l and
// strtoll_l behind g_ascii_strtoull and g_ascii_strtoll), as a magnitude.
// The caller has checked that the whole string is consumed (*endptr == 0).
function parseInteger(text: string): { negative: boolean; magnitude: bigint } {
	const match = integerPattern.exec(text);
	if (!match) throw new Error('Invalid integer');
	const digits = /^0[xX]$/.test(match[2]) ? '0' : match[2];
	const magnitude = BigInt(/^0[0-7]+$/.test(digits) ? '0o' + digits.slice(1) : digits);
	return { negative: match[1] === '-', magnitude };
}

// The wasm32 daemon has a 32-bit C long: strtol saturates at the 32-bit
// bounds, and strtoul wraps negative input modulo 2^32 before the range check.
const longMax = 2n ** 31n - 1n;
const ulongMax = 2n ** 32n - 1n;
function strtol(text: string): bigint {
	const { negative, magnitude } = parseInteger(text);
	if (negative) return magnitude > longMax + 1n ? -(longMax + 1n) : -magnitude;
	return magnitude > longMax ? longMax : magnitude;
}
function strtoul(text: string): bigint {
	const { negative, magnitude } = parseInteger(text);
	if (magnitude > ulongMax) return ulongMax;
	return negative ? (ulongMax + 1n - magnitude) % (ulongMax + 1n) : magnitude;
}
// g_ascii_strtoull is musl strtoull_l here: overflow is G_MAXUINT64 with
// ERANGE, negative input wraps.
function asciiStrtoull(text: string): bigint {
	const { negative, magnitude } = parseInteger(text);
	const max = 2n ** 64n - 1n;
	if (magnitude > max) return max;
	return negative ? BigInt.asUintN(64, -magnitude) : magnitude;
}
// g_ascii_strtoll (musl strtoll_l) clamps to G_MININT64 and G_MAXINT64.
function asciiStrtoll(text: string): bigint {
	const { negative, magnitude } = parseInteger(text);
	const max = 2n ** 63n - 1n;
	if (negative) return magnitude > max + 1n ? -(max + 1n) : -magnitude;
	return magnitude > max ? max : magnitude;
}

// Round m * 2^e2 to binary64 with ties to even, as musl's hexfloat does.
// Returns undefined when a nonzero input underflows to zero (ERANGE).
function scaleBinary(m: bigint, e2: number): number | undefined {
	if (m === 0n) return 0;
	const length = m.toString(2).length;
	const exponent = length - 1 + e2;
	if (exponent > 1023) return Infinity;
	const precision = exponent >= -1022 ? 53 : 53 - (-1022 - exponent);
	if (precision <= 0) {
		// Below half the smallest subnormal rounds to zero; above it rounds up.
		const half = precision === 0 && m > 1n << BigInt(length - 1);
		return half ? 2 ** -1074 : undefined;
	}
	let shift = length - precision;
	let q = m;
	if (shift > 0) {
		q = m >> BigInt(shift);
		const rest = m & ((1n << BigInt(shift)) - 1n);
		const half = 1n << BigInt(shift - 1);
		if (rest > half || (rest === half && (q & 1n))) q++;
	} else shift = 0;
	const scale = e2 + shift;
	const result = Number(q) * 2 ** Math.max(scale, -1074) * (scale < -1074 ? 2 ** (scale + 1074) : 1);
	return result;
}

// musl strtod in the C locale (GLib g_ascii_strtod uses strtod_l).
// Returns undefined when a nonzero input underflows to zero with ERANGE.
function asciiStrtod(text: string): { value: number | undefined } {
	const match = new RegExp('^' + space + '([+-]?)(inf(?:inity)?|nan(?:\\([A-Za-z0-9_]*\\))?|(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:e[+-]?[0-9]+)?|0x(?:[0-9a-f]+(?:\\.[0-9a-f]*)?|\\.[0-9a-f]+)(?:p[+-]?[0-9]+)?)$', 'i').exec(text);
	if (!match) throw new Error('Invalid floating point');
	const negative = match[1] === '-';
	const token = match[2].toLowerCase();
	let value: number | undefined;
	if (token.startsWith('inf')) value = Infinity;
	else if (token.startsWith('nan')) value = NaN;
	else if (token.startsWith('0x')) {
		const [mantissa, exponent = '0'] = token.slice(2).split('p');
		const [whole, fraction = ''] = mantissa.split('.');
		// Huge exponents saturate before scaling, like musl's int exponent scan.
		const e = Math.max(-100000, Math.min(100000, Number(exponent)));
		value = scaleBinary(BigInt('0x' + ((whole + fraction) || '0')), e - 4 * fraction.length);
	} else {
		value = Number(token);
		if (value === 0 && /[1-9]/.test(token.split('e')[0])) value = undefined;
	}
	if (value !== undefined && negative) value = -value;
	return { value };
}

export function fromString(type: string, value?: string): StoredValue | undefined {
	const result = defaultValue(type);
	if (!result || result.items) return result;
	const signature = result.variant.signature;
	if (value === undefined) {
		// g_value_set_string (value, NULL) when the attribute is absent.
		if (signature === 's') {
			result.nullString = true;
			return result;
		}
		throw new Error('Missing XML value: ' + type);
	}
	let parsed: unknown = value;
	if (signature === 'b') {
		if (value !== 'true' && value !== 'false') throw new Error('Invalid boolean');
		parsed = value === 'true';
	} else if (signature === 'd') {
		const { value: number } = asciiStrtod(value);
		// 0.0 == dval && ERANGE == errno: underflow to zero rejects the value.
		if (number === undefined) throw new Error('Floating point underflow');
		if (type === 'float') {
			// G_MINFLOAT is FLT_MIN, so zero, negative and subnormal values fail.
			if (number < 1.1754943508222875e-38 || number > 3.4028234663852886e38) throw new Error('Invalid float');
			parsed = Math.fround(number);
		} else parsed = number;
	} else if (signature !== 's') {
		const limits: Record<string, [bigint, bigint, (text: string) => bigint]> = {
			uchar: [0n, 255n, strtoul], char: [-128n, 127n, strtol], uint: [0n, 4294967295n, strtoul],
			int: [-2147483648n, 2147483647n, strtol], uint16: [0n, 65535n, strtol], int16: [-32768n, 32767n, strtol],
		};
		if (type === 'uint64') parsed = asciiStrtoull(value);
		else if (type === 'int64') parsed = asciiStrtoll(value);
		else {
			const [min, max, convert] = limits[type];
			const integer = convert(value);
			if (integer < min || integer > max) throw new Error('Integer out of range');
			parsed = Number(integer);
		}
	}
	result.variant.value = parsed;
	return result;
}

// xfconf_basic_gvalue_to_gvariant: float has no conversion. The custom 16-bit
// GTypes pass through g_dbus_gvalue_to_gvariant and return zero upstream.
// warn receives the g_warning text of each value that has no GVariant type.
export function toVariant(value: StoredValue, warn?: (message: string) => void): Variant | undefined {
	if (value.type === 'float') {
		warn?.('Unable to convert GType \'float\' to GVariant');
		return undefined;
	}
	if (value.type === 'invalid') {
		// _xfconf_string_from_gtype (G_TYPE_INVALID) warns and returns NULL.
		warn?.('GType (null) doesn\'t map to an Xfconf type');
		warn?.('Unable to convert GType \'(null)\' to GVariant');
		return undefined;
	}
	if (value.type === 'uint16' || value.type === 'int16') return { signature: value.variant.signature, value: 0 };
	if (value.type === 'array') return { signature: 'av', value: value.items!.flatMap(item => {
		const variant = toVariant(item, warn);
		return variant ? [variant] : [];
	}) };
	return structuredClone(value.variant);
}

export function appendValue(array: StoredValue, item: StoredValue): void {
	array.items!.push(item);
	(array.variant.value as Variant[]).push(item.variant);
}

export function fromVariant(variant: Variant): StoredValue {
	if (variant.signature === 'av' || variant.signature === 'as') {
		if (!Array.isArray(variant.value)) throw new XfconfError('InternalError', 'Invalid array');
		const array = fromString('array')!;
		for (const item of variant.value) {
			const input = variant.signature === 'as' ? { signature: 's', value: item } : item as Variant;
			// Unsupported GVariant members become invalid GValues in the C array.
			const element = ['av', 'as'].includes(input.signature) || !['b', 's', 'y', 'n', 'q', 'i', 'u', 'x', 't', 'd'].includes(input.signature)
				? { type: 'invalid', variant: input } : fromVariant(input);
			appendValue(array, element);
		}
		if (variant.signature === 'as') {
			array.type = 'strv';
			array.variant = structuredClone(variant);
		}
		return array;
	}
	// gvariant_to_gvalue widens 16-bit integer types.
	const signature = variant.signature === 'n' ? 'i' : variant.signature === 'q' ? 'u' : variant.signature;
	const type = Object.keys(signatures).find(key => signatures[key] === signature && key !== 'float' && key !== 'char');
	if (!type) throw new XfconfError('InternalError', 'An internal error occurred; this is probably a bug');
	const value = variant.value;
	const bounds: Record<string, [number, number]> = { y: [0, 255], i: [-2147483648, 2147483647], u: [0, 4294967295] };
	const range = bounds[signature];
	if ((signature === 's' && (typeof value !== 'string' || value.includes('\0'))) ||
		(signature === 'b' && typeof value !== 'boolean') ||
		(signature === 'd' && typeof value !== 'number') ||
		(range && (typeof value !== 'number' || !Number.isInteger(value) || value < range[0] || value > range[1])) ||
		(signature === 'x' && (typeof value !== 'bigint' || BigInt.asIntN(64, value) !== value)) ||
		(signature === 't' && (typeof value !== 'bigint' || BigInt.asUintN(64, value) !== value))) {
		throw new XfconfError('InternalError', 'Invalid variant value');
	}
	return { type, variant: { signature, value: structuredClone(value) } };
}

export function valuesEqual(a: StoredValue | undefined, b: StoredValue): boolean {
	if (!a || a.type !== b.type) return false;
	// Upstream _xfconf_gvalue_is_equal has no boxed-array comparison.
	if (a.items || b.items) return false;
	// g_strcmp0 (NULL, "") is nonzero.
	if (!!a.nullString !== !!b.nullString) return false;
	return a.variant.value === b.variant.value;
}
