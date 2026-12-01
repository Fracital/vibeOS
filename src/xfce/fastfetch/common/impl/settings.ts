// fastfetch 2.71.0 src/common/settings.h and src/common/impl/settings.c as the
// wasm build compiles them: ENABLE_GIO, ENABLE_DCONF, ENABLE_DBUS, ENABLE_EET
// and ENABLE_SQLITE3 are OFF, so GSettings, DConf, Enlightenment and SQLite
// answer FF_VARIANT_NULL / 0 / false; xfconf goes through libxfconf-0 (the
// vibeOS patch, FF_HAVE_LIBXFCONF), which the Guest answers.
import type { FF } from '../ff';
import type { FFstrbuf } from '../FFstrbuf';
import { ffStrSet } from '../strutil';

export const FF_VARIANT_TYPE_STRING = 0, FF_VARIANT_TYPE_BOOL = 1, FF_VARIANT_TYPE_INT = 2;
export type FFvarianttype = typeof FF_VARIANT_TYPE_STRING | typeof FF_VARIANT_TYPE_BOOL | typeof FF_VARIANT_TYPE_INT;
// the FFvariant union: strValue null is FF_VARIANT_NULL for strings, intValue 0
// and boolValueSet false are what the same all-zero union reads as
export interface FFvariant { strValue: string | null; intValue: number; boolValueSet: boolean; boolValue: boolean }
export const FF_VARIANT_NULL = (): FFvariant => ({ strValue: null, intValue: 0, boolValueSet: false, boolValue: false });

export function ffSettingsGetGSettings(_ff: FF, _schemaName: string, _path: string | null, _key: string, _type: FFvarianttype): Promise<FFvariant> {
	return Promise.resolve(FF_VARIANT_NULL());
}
export function ffSettingsGetDConf(_ff: FF, _key: string, _type: FFvarianttype): Promise<FFvariant> {
	return Promise.resolve(FF_VARIANT_NULL());
}
export async function ffSettingsGetGnome(ff: FF, dconfKey: string, gsettingsSchemaName: string, gsettingsPath: string | null, gsettingsKey: string, type: FFvarianttype): Promise<FFvariant> {
	const gsettings = await ffSettingsGetGSettings(ff, gsettingsSchemaName, gsettingsPath, gsettingsKey, type);
	if ((type === FF_VARIANT_TYPE_BOOL && gsettings.boolValueSet) || (type !== FF_VARIANT_TYPE_BOOL && gsettings.strValue !== null)) return gsettings;
	return ffSettingsGetDConf(ff, dconfKey, type);
}

type XfconfValue = { type: 'string' | 'int' | 'uint' | 'bool'; value: string | number | boolean };
// getXfconfValue (patch): the GValue converted to TYPE
function getXfconfValue(value: XfconfValue, type: FFvarianttype): FFvariant {
	const v = FF_VARIANT_NULL();
	if (type === FF_VARIANT_TYPE_STRING) {
		if (value.type !== 'string' || !ffStrSet(value.value as string)) return v;
		v.strValue = value.value as string;
		return v;
	}
	if (type === FF_VARIANT_TYPE_INT) {
		if (value.type === 'int') { v.intValue = (value.value as number) | 0; return v; }
		if (value.type === 'uint') { v.intValue = (value.value as number) | 0; return v; }
		return v;
	}
	if (type === FF_VARIANT_TYPE_BOOL && value.type === 'bool') {
		v.boolValue = value.value as boolean;
		v.boolValueSet = true;
	}
	return v;
}

export async function ffSettingsGetXFConf(ff: FF, channelName: string, propertyName: string, type: FFvarianttype): Promise<FFvariant> {
	const value = await ff.guest.xfconf(channelName, propertyName);
	if (value === null) return FF_VARIANT_NULL();
	return getXfconfValue(value, type);
}
// CB returns true to skip the property (FFTestXfconfPropCallback)
export async function ffSettingsGetXFConfFirstMatch(ff: FF, channelName: string, propertyPrefix: string, type: FFvarianttype, cb: (propertyName: string) => boolean): Promise<FFvariant> {
	const properties = await ff.guest.xfconfProperties(channelName, propertyPrefix);
	if (properties === null) return FF_VARIANT_NULL();
	for (const [key, value] of properties) {
		if (cb(key)) continue;
		return getXfconfValue(value, type);
	}
	return FF_VARIANT_NULL();
}

export const ffSettingsGetSQLite3Int = (_ff: FF, _dbPath: string, _query: string): Promise<number> => Promise.resolve(0);
export const ffSettingsGetSQLite3String = (_ff: FF, _dbPath: string, _query: string, _result: FFstrbuf): Promise<boolean> => Promise.resolve(false);

export interface FFEnlightenmentSettings { theme: string | null; icon_theme: string | null; use_e_cursor: boolean; cursor_size: number; desktop_default_background: string | null; font: string | null }
export const ffSettingsGetEnlightenmentProperty = (_ff: FF, _result: FFEnlightenmentSettings): Promise<boolean> => Promise.resolve(false);
