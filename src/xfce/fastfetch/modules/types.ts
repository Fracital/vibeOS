import type { DisplayOptions } from '../logo/logo';
import type { Guest, Uname } from '../guest';
import type { SizeOptions } from '../common/impl/size';
export interface Options { type: string; key?: string; format?: string; compactType?: string; condition?: { succeeded?: boolean }; [key: string]: unknown }
export interface Context { guest: Guest; uname: Uname; pipe: boolean; size: SizeOptions; percent: boolean; display?: DisplayOptions; titleColor?:string; separator: string; showErrors: boolean }
export interface Line { key: string | null; text: string; args?:Record<string,unknown>; keyArgs?:Record<string,unknown>; separator?:string; keyColor?:string; outputColor?:string; keyWidth?:number; kind?: 'title'|'separator'|'break'|'colors' }
export interface ModuleResult { result?: unknown; error?: string; textError?: string; lines: Line[]; args?: Record<string, unknown> }
export type Module = (ctx: Context, options: Options) => Promise<ModuleResult> | ModuleResult;
export const fail = (error: string): ModuleResult => ({error,lines:[]});
export const ok = (result: unknown, key: string | null, text: string, args?: Record<string,unknown>): ModuleResult => ({result,lines:[{key,text}],args});
export const unsupported = (lines: Line[]): ModuleResult => ({error:'Unsupported for JSON format',lines});
