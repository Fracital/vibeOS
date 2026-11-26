// libICE 1.1.2 src/authutil.c, IceReadAuthFileEntry/IceWriteAuthFileEntry.
// Copyright 1989, 1998 The Open Group; see iceauth.LICENSE.
import { encode, decode, guestPath } from './cli.ts';

export interface IceAuthFileEntry {
	protocolName: string;
	protocolData: Uint8Array;
	networkId: string;
	authName: string;
	authData: Uint8Array;
}
export function readAuthEntries(bytes: Uint8Array): IceAuthFileEntry[] {
	const entries: IceAuthFileEntry[] = [];
	let offset = 0;
	const field = () => {
		if (offset + 2 > bytes.length) throw Error('Truncated ICE authority field length');
		const size = bytes[offset] * 256 + bytes[offset + 1];
		offset += 2;
		if (offset + size > bytes.length) throw Error('Truncated ICE authority field');
		const result = bytes.slice(offset, offset + size);
		offset += size;
		return result;
	};
	const string = () => decode(field()).split('\0', 1)[0];
	while (offset < bytes.length) {
		try {
			entries.push({ protocolName: string(), protocolData: field(), networkId: string(), authName: string(), authData: field() });
		} catch { break; } // IceReadAuthFileEntry returns NULL on partial entries.
	}
	return entries;
}
export function writeAuthEntries(entries: IceAuthFileEntry[]): Uint8Array {
	const fields = entries.flatMap(e => [encode(e.protocolName), e.protocolData, encode(e.networkId), encode(e.authName), e.authData]);
	const result = new Uint8Array(fields.reduce((n, f) => n + 2 + f.length, 0));
	let offset = 0;
	for (const field of fields) {
		if (field.length > 65535) throw Error('ICE authority field too long');
		result[offset++] = field.length >>> 8;
		result[offset++] = field.length & 255;
		result.set(field, offset);
		offset += field.length;
	}
	return result;
}
export function binaryEqual(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((v,i) => v === b[i]);
}

export function iceAuthFileName(env:Readonly<Record<string,string>>):string|undefined{
	if(env.ICEAUTHORITY!==undefined)return env.ICEAUTHORITY;
	const directory=env.XDG_RUNTIME_DIR||env.HOME;
	if(!directory)return;
	return (directory.length===1?'':directory)+'/'+(env.XDG_RUNTIME_DIR!==undefined?'ICEauthority':'.ICEauthority');
}
// IceGetAuthFileEntry returns the first complete matching record, not
// necessarily the last duplicate. Protocol data is not part of the key.
export async function getAuthFileEntry(fs:{readFile(path:string):Promise<Uint8Array>},env:Readonly<Record<string,string>>,cwd:string,protocolName:string,networkId:string,authName:string):Promise<IceAuthFileEntry|undefined>{
	const filename=iceAuthFileName(env);
	if(filename===undefined)return;
	try{
		return readAuthEntries(await fs.readFile(guestPath(cwd,filename))).find(e=>e.protocolName===protocolName&&e.networkId===networkId&&e.authName===authName);
	}catch{return undefined;}
}
