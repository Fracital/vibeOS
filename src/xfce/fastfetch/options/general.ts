// fastfetch 2.71.0 src/options/general.c (the __linux__ branches; no Lua).
import type { FF } from '../common/ff';
import type { FFdata } from '../common/ffdata';
import { FFstrbuf, ffStrbufSetJsonVal } from '../common/FFstrbuf';
import { ffOptionParseBoolean, ffOptionParseInt32, ffOptionParseString } from '../common/option';
import { ffJsonConfigParseEnum } from '../common/impl/jsonconfig';
import { ffStrEqualsIgnCase } from '../common/strutil';
import { FFDsForceDrmType, type FFOptionsGeneral } from '../common/instance';
import {
	type YyjsonVal, yyjson_obj_get, yyjson_is_obj, yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_get_int, yyjson_is_str,
	yyjson_mut_obj_add_obj, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_int, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_str,
} from '../3rdparty/yyjson';

export function ffOptionsParseGeneralJsonConfig(options: FFOptionsGeneral, root: YyjsonVal, pkey: { key: YyjsonVal | null }): string | null {
	const object = yyjson_obj_get(root, 'general');
	if (!object) return null;
	if (!yyjson_is_obj(object)) return "Property 'general' must be an object";
	for (const [key, val] of yyjson_obj_entries(object)) {
		pkey.key = key;
		const is = (s: string) => unsafe_yyjson_equals_str(key, s);
		if (is('thread')) options.multithreading = yyjson_get_bool(val);
		else if (is('processingTimeout')) options.processingTimeout = yyjson_get_int(val);
		else if (is('preRun')) return 'general.preRun is removed due to security concerns.';
		else if (is('detectVersion')) options.detectVersion = yyjson_get_bool(val);
		else if (is('playerName')) ffStrbufSetJsonVal(options.playerName, val);
		else if (is('preload')) {
			if (!yyjson_is_obj(val)) return "Property 'general.preload' must be an object";
			const script = yyjson_obj_get(val, 'lua');
			if (script) {
				if (!yyjson_is_str(script)) return "Property 'general.preload.lua' must be a string";
				return "Property 'general.preload.lua' requires a build with Lua support";
			}
		} else if (is('dsForceDrm')) {
			if (yyjson_is_str(val)) {
				const [error, value] = ffJsonConfigParseEnum(val, [['sysfs-only', FFDsForceDrmType.SYSFS_ONLY], ['false', FFDsForceDrmType.FALSE], ['true', FFDsForceDrmType.TRUE]]);
				if (error) return 'Invalid enum value of `dsForceDrm`';
				options.dsForceDrm = value;
			} else options.dsForceDrm = yyjson_get_bool(val) ? FFDsForceDrmType.TRUE : FFDsForceDrmType.FALSE;
		} else return 'Unknown general property';
	}
	return null;
}

export function ffOptionsParseGeneralCommandLine(ff: FF, options: FFOptionsGeneral, key: string, value: string | null): boolean {
	if (ffStrEqualsIgnCase(key, '--thread') || ffStrEqualsIgnCase(key, '--multithreading')) options.multithreading = ffOptionParseBoolean(value);
	else if (ffStrEqualsIgnCase(key, '--processing-timeout')) options.processingTimeout = ffOptionParseInt32(ff, key, value);
	else if (ffStrEqualsIgnCase(key, '--detect-version')) options.detectVersion = ffOptionParseBoolean(value);
	else if (ffStrEqualsIgnCase(key, '--player-name')) ffOptionParseString(ff, key, value, options.playerName);
	else if (ffStrEqualsIgnCase(key, '--ds-force-drm')) {
		if (ffOptionParseBoolean(value)) options.dsForceDrm = FFDsForceDrmType.TRUE;
		else if (ffStrEqualsIgnCase(value!, 'sysfs-only')) options.dsForceDrm = FFDsForceDrmType.SYSFS_ONLY;
		else options.dsForceDrm = FFDsForceDrmType.FALSE;
	} else return false;
	return true;
}

export const ffOptionsInitGeneral = (): FFOptionsGeneral => ({ processingTimeout: 5000, multithreading: true, detectVersion: true, playerName: new FFstrbuf(), dsForceDrm: FFDsForceDrmType.FALSE });

export function ffOptionsGenerateGeneralJsonConfig(data: FFdata, options: FFOptionsGeneral): void {
	const doc = data.resultDoc!;
	const obj = yyjson_mut_obj_add_obj(doc, doc.root!, 'general');
	yyjson_mut_obj_add_bool(doc, obj, 'thread', options.multithreading);
	yyjson_mut_obj_add_int(doc, obj, 'processingTimeout', options.processingTimeout);
	yyjson_mut_obj_add_bool(doc, obj, 'detectVersion', options.detectVersion);
	yyjson_mut_obj_add_strbuf(doc, obj, 'playerName', options.playerName);
	if (options.dsForceDrm === FFDsForceDrmType.FALSE) yyjson_mut_obj_add_bool(doc, obj, 'dsForceDrm', false);
	else if (options.dsForceDrm === FFDsForceDrmType.SYSFS_ONLY) yyjson_mut_obj_add_str(doc, obj, 'dsForceDrm', 'sysfs-only');
	else yyjson_mut_obj_add_bool(doc, obj, 'dsForceDrm', true);
}
