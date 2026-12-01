// fastfetch 2.71.0 src/common/option.h: FFModuleBaseInfo, FFModuleDisplayName
// and FF_MODULE_GET_DISPLAY_NAME. Each module file exports one ModuleInfo;
// its options object is what the C module's FF<Name>Options holds.
import type { FF } from '../common/ff';
import type { FFModuleFormatArg } from '../common/option';
import type { YyjsonMutDoc, YyjsonVal } from '../3rdparty/yyjson';
import { u8 } from '../common/libc';

export type FFLanguage = 'en' | 'ar' | 'cs' | 'de' | 'es' | 'fi' | 'fr' | 'gl' | 'he' | 'id' | 'it' | 'ja' | 'ko' | 'pl' | 'pt' | 'ru' | 'tr' | 'uk' | 'vi' | 'zh_CN' | 'zh_TW';
// byte strings (UTF-8); a language the C initializer leaves out is absent (a null pointer)
export type FFModuleDisplayName = { en: string } & Partial<Record<FFLanguage, string>>;

export interface FFModuleBaseInfo<O = any> {
	name: string;
	description: string;
	displayName: FFModuleDisplayName;
	initOptions(ff: FF): O;
	destroyOptions(options: O): void;
	parseJsonObject(ff: FF, options: O, module: YyjsonVal): void;
	printModule(ff: FF, options: O): Promise<boolean>;
	generateJsonResult: ((ff: FF, options: O, doc: YyjsonMutDoc, module: YyjsonVal) => Promise<boolean>) | null;
	generateJsonConfig: ((ff: FF, options: O, doc: YyjsonMutDoc, module: YyjsonVal) => void) | null;
	formatArgs: readonly FFModuleFormatArg[];
	defaultOrder: number;
	// the prepare pass of jsonconfig.c / commandoption.c (CPUUsage, Command,
	// DiskIO, NetIO, PublicIp, Top, Weather): `parse` says whether the C code
	// parses the module's JSON options before it prepares
	prepare?: { parse: boolean; run(ff: FF, options: O): Promise<void> };
}

// FF_MODULE_GET_DISPLAY_NAME: the display name in display.keyLanguage as
// UTF-8 bytes, null when that member is unset
const cache = new WeakMap<FFModuleDisplayName, Map<string, string>>();
export function ffModuleDisplayName(ff: FF, info: FFModuleBaseInfo): string | null {
	const lang = ff.instance.config.display.keyLanguage as FFLanguage;
	const text = info.displayName[lang];
	if (text === undefined) return null;
	let m = cache.get(info.displayName);
	if (!m) cache.set(info.displayName, m = new Map());
	let bytes = m.get(lang);
	if (bytes === undefined) m.set(lang, bytes = u8(text));
	return bytes;
}
