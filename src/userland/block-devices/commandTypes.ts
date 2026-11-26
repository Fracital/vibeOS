import type { FSBackend } from '@nightnetwork/dusk';
import type { FSCaller } from '../../dom/guestFs';
import { normalizePath, fsError } from '../../dom/guestFs';

export interface Result { stdout: string; stderr: string; status: number }
export const ok = (stdout = ''): Result => ({stdout,stderr:'',status:0});
export const fail = (name:string,message:string,status=1): Result => ({stdout:'',stderr:name+': '+message+'\n',status});
export interface BlockCommandContext {
	argv: string[];
	cwd: string;
	caller: FSCaller;
	fs: FSBackend;
	read(size:number):Promise<Uint8Array>;
	write(bytes:Uint8Array|string):Promise<void>;
	error(bytes:Uint8Array|string):Promise<void>;
	vfs: {realpath(path:string,caller?:FSCaller):Promise<string>};
}
export const absolute = (cwd:string,path:string) => normalizePath(path.startsWith('/') ? path : cwd+'/'+path);
export function parseSize(value:string):number {
	const m=/^(\d+)([KMGTPE]?)(?:i?B)?$/i.exec(value);
	if(!m) throw fsError('EINVAL','size',value);
	const n=Number(m[1])*1024**(' KMGTPE'.indexOf(m[2].toUpperCase()||' '));
	if(!Number.isSafeInteger(n)) throw fsError('EINVAL','size',value);
	return n;
}
export const message = (error:unknown):string => error instanceof Error ? error.message : String(error);
