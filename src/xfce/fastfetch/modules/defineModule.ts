// An FFModuleBaseInfo from the module's functions and its static fields in
// moduleInfoData.ts (generated from the C initializers).
import type { FFModuleBaseInfo } from './module';
import { ffModuleMeta } from './moduleInfoData';
import { u8 } from '../common/libc';

type Fns<O> = Pick<FFModuleBaseInfo<O>, 'initOptions' | 'destroyOptions' | 'parseJsonObject' | 'printModule' | 'generateJsonResult' | 'generateJsonConfig'> & Partial<Pick<FFModuleBaseInfo<O>, 'prepare'>>;

// the keyIcon of ID's ffOptionInitModuleArg (Linux branch), as UTF-8 bytes; null for nullptr
export function ffModuleIcon(id: string): string | null {
	const icon = ffModuleMeta[id]?.icon;
	return icon == null ? null : u8(icon);
}
export function defineModule<O>(id: string, fns: Fns<O>): FFModuleBaseInfo<O> {
	const meta = ffModuleMeta[id];
	if (!meta) throw Error('no module ' + id);
	if ((fns.generateJsonResult === null) !== (meta.fns.generateJsonResult === null)) throw Error(id + ': generateJsonResult presence differs from C');
	if ((fns.generateJsonConfig === null) !== (meta.fns.generateJsonConfig === null)) throw Error(id + ': generateJsonConfig presence differs from C');
	return { name: meta.name, description: meta.description, displayName: meta.displayName, formatArgs: meta.formatArgs, defaultOrder: meta.defaultOrder, ...fns };
}
