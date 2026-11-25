// Native CLI invocations are owned by the guest kernel, not GUI service handles.
import type { PlatformServices } from './index';
export interface NativeCliInvocation {
	readonly pid:number;
	readonly argv:readonly string[];
	readonly cwd:string;
	readonly env:Readonly<Record<string,string>>;
	readonly stdin:AsyncIterable<Uint8Array>;
	stdout(bytes:Uint8Array):Promise<void>;
	stderr(bytes:Uint8Array):Promise<void>;
	isatty(fd:number):boolean;
	terminalSize(fd:number):{rows:number;columns:number}|undefined;
	readonly signal:AbortSignal;
	onSignal(handler:(signal:number)=>void):()=>void;
}
export type NativeCliResult={code:number}|{signal:number};
export interface NativeCliDescriptor {
	readonly names:readonly string[];
	// Synchronous, pure predicate evaluated before kernel allocation.
	matches?(argv:readonly string[]):boolean;
	run(io:NativeCliInvocation,services:PlatformServices):Promise<NativeCliResult>;
}
export function validateCliResult(result:NativeCliResult):NativeCliResult{
	if('code' in result&&!('signal' in result)&&Number.isInteger(result.code)&&result.code>=0&&result.code<=255)return {code:result.code};
	if('signal' in result&&!('code' in result)&&Number.isInteger(result.signal)&&result.signal>0&&result.signal<=64)return {signal:result.signal};
	throw Error('Invalid native CLI wait status');
}
