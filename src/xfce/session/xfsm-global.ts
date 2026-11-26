// xfce4-session/xfsm-global.c, f6e8535b, GPL-2.0-or-later.
// Copyright (c) 2003-2004 Benedikt Meurer; 2008 Brian Tarricone.
// The guest filesystem replaces the C FILE handle. Serialize operations
// because the guest filesystem bridge is asynchronous.
import type { FileSystem } from '../../vgtk/platform/types';

export class XfsmVerbose {
	private enabled = false;
	private opened = false;
	private pending: Promise<void> = Promise.resolve();
	private readonly path: string | undefined;
	private readonly fs: Pick<FileSystem, 'stat' | 'rename' | 'writeFile' | 'readFile'>;
	private readonly warning: (message: string) => void;
	private readonly stdout?: (message: string) => void;
	constructor(fs: Pick<FileSystem, 'stat' | 'rename' | 'writeFile' | 'readFile'>,
		home: string | undefined, warning: (message: string) => void, stdout?: (message: string) => void) {
		this.fs = fs;
		this.warning = warning;
		this.stdout = stdout;
		this.path = home ? home.replace(/\/$/, '') + '/.xfce4-session.verbose-log' : undefined;
	}
	enable(): void {
		if(this.enabled)return;
		this.enabled=true;
		this.stdout?.('xfce4-session: Session Manager running in verbose mode.\n');
	}
	isEnabled(): boolean { return this.enabled; }
	trace(func: string, file: string, line: number, message: string): void {
		if (!this.enabled || !this.path) return;
		const path = this.path;
		this.pending = this.pending.then(async () => {
			if (!this.opened) {
				if (await this.fs.stat(path).then(() => true, () => false)) {
					try { await this.fs.rename(path, path + '.last'); }
					catch { this.warning('unable to rename logfile'); }
				}
				await this.fs.writeFile(path, new TextEncoder().encode('log file opened\n'));
				this.opened = true;
			}
			const old = await this.fs.readFile(path);
			const next = new TextEncoder().encode(`TRACE[${file}:${line}] ${func}(): ${message}`);
			const bytes = new Uint8Array(old.length + next.length);
			bytes.set(old);
			bytes.set(next, old.length);
			await this.fs.writeFile(path, bytes);
		}).catch(() => { this.opened = false; });
	}
	flush(): Promise<void> { return this.pending; }
}

// xfsm_g_value_new/free: the three GValue types accepted by session
// properties. A boxed vector owns a copy; unset releases the reference.
export type XfsmValueType = 'string' | 'strv' | 'uchar';
export class XfsmValue {
	type: XfsmValueType | undefined;
	value: string | string[] | number | null;
	constructor(type:XfsmValueType){this.type=type;this.value=type==='uchar'?0:null;}
	set(type:XfsmValueType,value:string|string[]|number):void{
		this.type=type;
		this.value=Array.isArray(value)?[...value]:value;
	}
	free():void{this.type=undefined;this.value=null;}
}
export function gValueNew(type:XfsmValueType):XfsmValue{return new XfsmValue(type);}
export function gValueFree(value:XfsmValue|null|undefined):void{value?.free();}
