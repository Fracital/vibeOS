// fastfetch 2.71.0 src/options/logo.c with FF_HAVE_IMAGE_LOGO (on in the wasm
// build) and without FF_HAVE_CHAFA (ENABLE_CHAFA follows ImageMagick, off).
import type { FF } from '../common/ff';
import type { FFdata } from '../common/ffdata';
import { FFstrbuf, ffStrbufSetJsonVal } from '../common/FFstrbuf';
import { ffOptionTestPrefix, ffOptionParseString, ffOptionParseEnum, ffOptionParseColor, ffOptionParseUInt32, ffOptionParseInt32, ffOptionParseBoolean, type FFKeyValuePair } from '../common/option';
import { ffJsonConfigParseEnum } from '../common/impl/jsonconfig';
import { ffStrEqualsIgnCase, ffStrStartsWithIgnCase } from '../common/strutil';
import { FASTFETCH_LOGO_MAX_COLORS, FF_LOGO_ANIMATION_FRAME_FIRST, FFLogoCacheStrategy, FFLogoPosition, FFLogoType, type FFOptionsLogo } from '../common/instance';
import { sprintf, strtod, strtoul, formatFloat } from '../common/libc';
import {
	type YyjsonVal, yyjson_obj_get, yyjson_is_null, yyjson_is_str, yyjson_is_obj, yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_str,
	yyjson_get_uint, yyjson_is_uint, yyjson_get_bool, yyjson_is_bool, yyjson_is_int, yyjson_get_sint, yyjson_is_num, yyjson_get_num,
	yyjson_mut_obj, yyjson_mut_obj_add_null, yyjson_mut_obj_add_str, yyjson_mut_obj_add_real, yyjson_mut_obj_add_val, yyjson_mut_obj_add,
	yyjson_mut_str, yyjson_mut_obj_add_uint, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_int,
} from '../3rdparty/yyjson';

const LOGO_TYPES: readonly FFKeyValuePair[] = [
	['auto', FFLogoType.AUTO], ['builtin', FFLogoType.BUILTIN], ['small', FFLogoType.SMALL], ['file', FFLogoType.FILE], ['file-raw', FFLogoType.FILE_RAW],
	['data', FFLogoType.DATA], ['data-raw', FFLogoType.DATA_RAW], ['command-raw', FFLogoType.COMMAND_RAW], ['sixel', FFLogoType.IMAGE_SIXEL],
	['kitty', FFLogoType.IMAGE_KITTY], ['kitty-direct', FFLogoType.IMAGE_KITTY_DIRECT], ['kitty-icat', FFLogoType.IMAGE_KITTY_ICAT],
	['iterm', FFLogoType.IMAGE_ITERM], ['chafa', FFLogoType.IMAGE_CHAFA], ['raw', FFLogoType.IMAGE_RAW], ['spin', FFLogoType.SPIN], ['none', FFLogoType.NONE],
];

// %g of a float as printf receives it (promoted to double)
const g = (v: number): string => formatFloat(Math.fround(v), 'g', 6, '');
function logoParseFloat(ff: FF, key: string, value: string | null, min: number, max: number): number {
	if (value === null) {
		ff.err(sprintf('Error: usage: %s <number>\n', key));
		ff.exit(477);
	}
	const [parsed, end] = strtod(value, 0);
	if (end === 0 || end !== value.length || parsed < Math.fround(min) || parsed > Math.fround(max)) {
		ff.err(sprintf('Error: %s must be a number between %s and %s\n', key, g(min), g(max)));
		ff.exit(477);
	}
	return Math.fround(parsed);
}
function logoParseImageFlag(ff: FF, options: FFOptionsLogo, key: string, value: string | null, type: FFLogoType): void {
	ffOptionParseString(ff, key, value, options.source);
	options.type = type;
}

export function ffLogoPositionToString(position: FFLogoPosition): string {
	switch (position) {
		case FFLogoPosition.TOP: return 'top';
		case FFLogoPosition.RIGHT: return 'right';
		case FFLogoPosition.AUTO: return 'auto';
		default: return 'left';
	}
}

export function ffOptionsInitLogo(): FFOptionsLogo {
	return {
		source: new FFstrbuf(),
		type: FFLogoType.AUTO,
		colors: Array.from({ length: FASTFETCH_LOGO_MAX_COLORS }, () => new FFstrbuf()),
		width: 0, height: 0, paddingTop: 0, paddingBottom: 0, paddingLeft: 0, paddingRight: 4,
		printRemaining: true, preserveAspectRatio: false, cache: FFLogoCacheStrategy.ON, position: FFLogoPosition.LEFT,
		animationFrame: FF_LOGO_ANIMATION_FRAME_FIRST,
		spin: { speedPerFrame: 0, speedPerRound: 0, tilt: 0, angle: 0 },
	};
}

export function ffOptionsParseLogoCommandLine(ff: FF, options: FFOptionsLogo, key: string, value: string | null): boolean {
	const logoType = (): void => {
		if (value === null) {
			ff.err(sprintf('Error: usage: %s <none|small|logo-source>\n', key));
			ff.exit(477);
		}
		if (ffStrEqualsIgnCase(value, 'none')) options.type = FFLogoType.NONE;
		else if (ffStrEqualsIgnCase(value, 'small')) options.type = FFLogoType.SMALL;
		else ffOptionParseString(ff, key, value, options.source);
	};
	if (ffStrEqualsIgnCase(key, '-l')) { logoType(); return true; }
	let subKey = ffOptionTestPrefix(key, 'logo');
	if (subKey !== null) {
		const s = (n: string) => ffStrEqualsIgnCase(subKey!, n);
		if (subKey === '') logoType();
		else if (s('type')) options.type = ffOptionParseEnum(ff, key, value, LOGO_TYPES);
		else if (ffStrStartsWithIgnCase(subKey, 'color-') && subKey.length >= 7 && subKey.length === 7) {
			const index = subKey.charCodeAt(6) - 48 - 1;
			if (index < 0 || index >= FASTFETCH_LOGO_MAX_COLORS) {
				ff.err(sprintf('Error: invalid --color-[1-9] index: %c\n', key.charCodeAt(13) || 0));
				ff.exit(472);
			}
			if (value === null) {
				ff.err(sprintf('Error: usage: %s <str>\n', key));
				ff.exit(477);
			}
			ffOptionParseColor(ff, value, options.colors[index]);
		} else if (s('width')) options.width = ffOptionParseUInt32(ff, key, value);
		else if (s('height')) options.height = ffOptionParseUInt32(ff, key, value);
		else if (s('padding')) { const p = ffOptionParseUInt32(ff, key, value); options.paddingLeft = p; options.paddingRight = p; }
		else if (s('padding-top')) options.paddingTop = ffOptionParseUInt32(ff, key, value);
		else if (s('padding-bottom')) options.paddingBottom = ffOptionParseUInt32(ff, key, value);
		else if (s('padding-left')) options.paddingLeft = ffOptionParseUInt32(ff, key, value);
		else if (s('padding-right')) options.paddingRight = ffOptionParseUInt32(ff, key, value);
		else if (s('print-remaining')) options.printRemaining = ffOptionParseBoolean(value);
		else if (s('preserve-aspect-ratio')) options.preserveAspectRatio = ffOptionParseBoolean(value);
		else if (s('cache')) {
			if (value !== null && ffStrEqualsIgnCase(value, 'regen')) options.cache = FFLogoCacheStrategy.REGEN;
			else options.cache = ffOptionParseBoolean(value) ? FFLogoCacheStrategy.ON : FFLogoCacheStrategy.OFF;
		} else if (s('recache')) {
			ff.err('--logo-recache has been replaced by --logo-cache regen\n');
			ff.exit(477);
		} else if (s('separate')) {
			ff.err('--logo-separate has been renamed to --logo-position\n');
			ff.exit(477);
		} else if (s('position')) options.position = ffOptionParseEnum(ff, key, value, [['auto', FFLogoPosition.AUTO], ['left', FFLogoPosition.LEFT], ['right', FFLogoPosition.RIGHT], ['top', FFLogoPosition.TOP]]);
		else if (s('animation-frame')) options.animationFrame = ffOptionParseInt32(ff, key, value);
		else if (s('spin-speed-per-frame')) options.spin.speedPerFrame = logoParseFloat(ff, key, value, -360, 360);
		else if (s('spin-speed-per-round')) options.spin.speedPerRound = logoParseFloat(ff, key, value, -3600, 3600);
		else if (s('spin-tilt')) options.spin.tilt = logoParseFloat(ff, key, value, -80, 80);
		else if (s('spin-angle')) options.spin.angle = logoParseFloat(ff, key, value, 0, 360);
		else return false;
	} else if ((subKey = ffOptionTestPrefix(key, 'file')) !== null) {
		if (subKey === '') { ffOptionParseString(ff, key, value, options.source); options.type = FFLogoType.FILE; }
		else if (ffStrEqualsIgnCase(subKey, 'raw')) { ffOptionParseString(ff, key, value, options.source); options.type = FFLogoType.FILE_RAW; }
		else return false;
	} else if ((subKey = ffOptionTestPrefix(key, 'data')) !== null) {
		if (subKey === '') { ffOptionParseString(ff, key, value, options.source); options.type = FFLogoType.DATA; }
		else if (ffStrEqualsIgnCase(subKey, 'raw')) { ffOptionParseString(ff, key, value, options.source); options.type = FFLogoType.DATA_RAW; }
		else return false;
	} else if (ffStrEqualsIgnCase(key, '--sixel')) logoParseImageFlag(ff, options, key, value, FFLogoType.IMAGE_SIXEL);
	else if (ffStrEqualsIgnCase(key, '--kitty')) logoParseImageFlag(ff, options, key, value, FFLogoType.IMAGE_KITTY);
	else if (ffStrEqualsIgnCase(key, '--kitty-direct')) logoParseImageFlag(ff, options, key, value, FFLogoType.IMAGE_KITTY_DIRECT);
	else if (ffStrEqualsIgnCase(key, '--kitty-icat')) logoParseImageFlag(ff, options, key, value, FFLogoType.IMAGE_KITTY_ICAT);
	else if (ffStrEqualsIgnCase(key, '--iterm')) logoParseImageFlag(ff, options, key, value, FFLogoType.IMAGE_ITERM);
	else if (ffStrEqualsIgnCase(key, '--raw')) { ffOptionParseString(ff, key, value, options.source); options.type = FFLogoType.IMAGE_RAW; }
	else if ((subKey = ffOptionTestPrefix(key, 'chafa')) !== null) {
		ff.err('Error: Chafa options are not supported because Fastfetch was built without Chafa support\n');
		ff.exit(477);
	} else return false;
	return true;
}

export function ffOptionsParseLogoJsonConfig(ff: FF, options: FFOptionsLogo, root: YyjsonVal, pkey: { key: YyjsonVal | null }): string | null {
	const object = yyjson_obj_get(root, 'logo');
	if (!object) return null;
	if (yyjson_is_null(object)) {
		options.type = FFLogoType.NONE;
		options.paddingTop = options.paddingBottom = options.paddingRight = options.paddingLeft = 0;
		return null;
	}
	if (yyjson_is_str(object)) { ffStrbufSetJsonVal(options.source, object); return null; }
	if (!yyjson_is_obj(object)) return "Property 'logo' must be an object";
	for (const [key, val] of yyjson_obj_entries(object)) {
		pkey.key = key;
		const is = (s: string) => unsafe_yyjson_equals_str(key, s);
		if (is('type')) {
			const [error, value] = ffJsonConfigParseEnum(val, LOGO_TYPES);
			if (error) return error;
			options.type = value;
		} else if (is('source')) ffStrbufSetJsonVal(options.source, val);
		else if (is('color')) {
			if (!yyjson_is_obj(val)) return "Property 'color' must be an object";
			for (const [keyc, valc] of yyjson_obj_entries(val)) {
				const index = strtoul(keyc.v, 0, 10)[0];
				if (index < 1 || index > FASTFETCH_LOGO_MAX_COLORS) return "Keys of property 'color' must be a number between 1 to 9";
				ffOptionParseColor(ff, yyjson_get_str(valc), options.colors[index - 1]);
			}
		} else if (is('width') || is('height')) {
			const w = is('width');
			if (yyjson_is_null(val)) { if (w) options.width = 0; else options.height = 0; }
			else {
				const value = Number(yyjson_get_uint(val) & 0xffffffffn);
				if (value === 0) return w ? 'Logo width must be a positive integer' : 'Logo height must be a positive integer';
				if (w) options.width = value; else options.height = value;
			}
		} else if (is('padding')) {
			if (!yyjson_is_obj(val)) return 'Logo padding must be an object';
			for (const [pos, field] of [['left', 'paddingLeft'], ['top', 'paddingTop'], ['right', 'paddingRight'], ['bottom', 'paddingBottom']] as const) {
				const p = yyjson_obj_get(val, pos);
				if (p) {
					if (!yyjson_is_uint(p)) return 'Logo padding values must be positive integers';
					options[field] = Number(yyjson_get_uint(p) & 0xffffffffn);
				}
			}
		} else if (is('printRemaining')) options.printRemaining = yyjson_get_bool(val);
		else if (is('preserveAspectRatio')) options.preserveAspectRatio = yyjson_get_bool(val);
		else if (is('cache')) {
			if (yyjson_is_bool(val)) options.cache = yyjson_get_bool(val) ? FFLogoCacheStrategy.ON : FFLogoCacheStrategy.OFF;
			else if (yyjson_is_str(val) && ffStrEqualsIgnCase(val.v, 'regen')) options.cache = FFLogoCacheStrategy.REGEN;
			else return "Property 'logo.cache' must be a boolean or the string \"regen\"";
		} else if (is('recache')) return "Property 'logo.recache' has been replaced by 'logo.cache' with the value \"regen\"";
		else if (is('position')) {
			const [error, value] = ffJsonConfigParseEnum(val, [['auto', FFLogoPosition.AUTO], ['left', FFLogoPosition.LEFT], ['top', FFLogoPosition.TOP], ['right', FFLogoPosition.RIGHT]]);
			if (error) return error;
			options.position = value;
		} else if (is('animationFrame')) {
			if (!yyjson_is_int(val)) return "Property 'logo.animationFrame' must be an integer";
			options.animationFrame = Number(BigInt.asIntN(32, yyjson_get_sint(val)));
		} else if (is('spin')) {
			if (!yyjson_is_obj(val)) return "Property 'logo.spin' must be an object";
			for (const [spinKey, spinVal] of yyjson_obj_entries(val)) {
				if (unsafe_yyjson_equals_str(spinKey, 'speed')) {
					if (!yyjson_is_obj(spinVal)) return "Property 'logo.spin.speed' must be an object";
					for (const [speedKey, speedVal] of yyjson_obj_entries(spinVal)) {
						if (unsafe_yyjson_equals_str(speedKey, 'perFrame')) {
							if (!yyjson_is_num(speedVal) || yyjson_get_num(speedVal) < -360 || yyjson_get_num(speedVal) > 360) return "Property 'logo.spin.speed.perFrame' must be a number between -360 and 360";
							options.spin.speedPerFrame = Math.fround(yyjson_get_num(speedVal));
						} else if (unsafe_yyjson_equals_str(speedKey, 'perRound')) {
							if (!yyjson_is_num(speedVal) || yyjson_get_num(speedVal) < -3600 || yyjson_get_num(speedVal) > 3600) return "Property 'logo.spin.speed.perRound' must be a number between -3600 and 3600";
							options.spin.speedPerRound = Math.fround(yyjson_get_num(speedVal));
						} else return 'Unknown logo.spin.speed key';
					}
				} else if (unsafe_yyjson_equals_str(spinKey, 'tilt')) {
					if (!yyjson_is_num(spinVal) || yyjson_get_num(spinVal) < -80 || yyjson_get_num(spinVal) > 80) return "Property 'logo.spin.tilt' must be a number between -80 and 80";
					options.spin.tilt = Math.fround(yyjson_get_num(spinVal));
				} else if (unsafe_yyjson_equals_str(spinKey, 'angle')) {
					if (!yyjson_is_num(spinVal) || yyjson_get_num(spinVal) < 0 || yyjson_get_num(spinVal) > 360) return "Property 'logo.spin.angle' must be a number between 0 and 360";
					options.spin.angle = Math.fround(yyjson_get_num(spinVal));
				} else return 'Unknown logo.spin key';
			}
		} else if (is('chafa')) return 'Chafa options are not supported because Fastfetch was built without Chafa support';
		else return 'Unknown logo key';
	}
	return null;
}

export function ffOptionsGenerateLogoJsonConfig(data: FFdata, options: FFOptionsLogo): void {
	const doc = data.resultDoc!;
	const obj = yyjson_mut_obj();
	const names: Partial<Record<FFLogoType, string>> = {
		[FFLogoType.BUILTIN]: 'builtin', [FFLogoType.SMALL]: 'small', [FFLogoType.FILE]: 'file', [FFLogoType.FILE_RAW]: 'file-raw',
		[FFLogoType.DATA]: 'data', [FFLogoType.DATA_RAW]: 'data-raw', [FFLogoType.COMMAND_RAW]: 'command-raw', [FFLogoType.IMAGE_SIXEL]: 'sixel',
		[FFLogoType.IMAGE_KITTY]: 'kitty', [FFLogoType.IMAGE_KITTY_DIRECT]: 'kitty-direct', [FFLogoType.IMAGE_KITTY_ICAT]: 'kitty-icat',
		[FFLogoType.IMAGE_ITERM]: 'iterm', [FFLogoType.IMAGE_CHAFA]: 'chafa', [FFLogoType.IMAGE_RAW]: 'raw', [FFLogoType.SPIN]: 'spin',
	};
	if (options.type === FFLogoType.NONE) { yyjson_mut_obj_add_null(doc, doc.root!, 'logo'); return; }
	yyjson_mut_obj_add_str(doc, obj, 'type', names[options.type] ?? 'auto');
	yyjson_mut_obj_add_str(doc, obj, 'source', options.source.chars);
	if (options.type === FFLogoType.SPIN) {
		const spin = yyjson_mut_obj(), speed = yyjson_mut_obj();
		yyjson_mut_obj_add_real(doc, speed, 'perFrame', options.spin.speedPerFrame);
		yyjson_mut_obj_add_real(doc, speed, 'perRound', options.spin.speedPerRound);
		yyjson_mut_obj_add_val(doc, spin, 'speed', speed);
		yyjson_mut_obj_add_real(doc, spin, 'tilt', options.spin.tilt);
		yyjson_mut_obj_add_real(doc, spin, 'angle', options.spin.angle);
		yyjson_mut_obj_add_val(doc, obj, 'spin', spin);
	}
	{
		const color = yyjson_mut_obj();
		for (let i = 0; i < FASTFETCH_LOGO_MAX_COLORS; i++) yyjson_mut_obj_add(color, yyjson_mut_str(String.fromCharCode(49 + i)), yyjson_mut_str(options.colors[i].chars));
		yyjson_mut_obj_add_val(doc, obj, 'color', color);
	}
	if (options.width === 0) yyjson_mut_obj_add_null(doc, obj, 'width'); else yyjson_mut_obj_add_uint(doc, obj, 'width', options.width);
	if (options.height === 0) yyjson_mut_obj_add_null(doc, obj, 'height'); else yyjson_mut_obj_add_uint(doc, obj, 'height', options.height);
	{
		const padding = yyjson_mut_obj_add_obj(doc, obj, 'padding');
		yyjson_mut_obj_add_uint(doc, padding, 'top', options.paddingTop);
		yyjson_mut_obj_add_uint(doc, padding, 'left', options.paddingLeft);
		yyjson_mut_obj_add_uint(doc, padding, 'bottom', options.paddingBottom);
		yyjson_mut_obj_add_uint(doc, padding, 'right', options.paddingRight);
	}
	yyjson_mut_obj_add_bool(doc, obj, 'printRemaining', options.printRemaining);
	yyjson_mut_obj_add_bool(doc, obj, 'preserveAspectRatio', options.preserveAspectRatio);
	if (options.cache === FFLogoCacheStrategy.OFF) yyjson_mut_obj_add_bool(doc, obj, 'cache', false);
	else if (options.cache === FFLogoCacheStrategy.REGEN) yyjson_mut_obj_add_str(doc, obj, 'cache', 'regen');
	else yyjson_mut_obj_add_bool(doc, obj, 'cache', true);
	yyjson_mut_obj_add_str(doc, obj, 'position', ffLogoPositionToString(options.position));
	yyjson_mut_obj_add_int(doc, obj, 'animationFrame', options.animationFrame);
	yyjson_mut_obj_add_val(doc, doc.root!, 'logo', obj);
}
