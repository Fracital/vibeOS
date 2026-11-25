// Guest-side enumeration only. Views receive plain data over the shell channel.
import type { FileInfo, FileSystem, FileUrl } from './types';

export interface FontFace { name: string; style: string; weight: number; path: string }
export interface FontFamily { name: string; faces: FontFace[] }
export interface FontService {
	list(): Promise<FontFamily[]>;
	load(name: string): Promise<FileUrl | undefined>;
}
export interface GuestFileEntry extends FileInfo { name: string; path: string }
export function guestPath(path: string): string {
	if (!path.startsWith('/') || path.includes('\0')) throw Error('Expected absolute guest path');
	const parts: string[] = [];
	for (const part of path.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') parts.pop(); else parts.push(part);
	}
	return '/' + parts.join('/');
}
export async function listGuestDirectory(fs: FileSystem, path: string, options: { foldersOnly?: boolean; showHidden?: boolean } = {}): Promise<GuestFileEntry[]> {
	path = guestPath(path);
	const entries: GuestFileEntry[] = [];
	for (const name of await fs.readDir(path)) {
		if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) continue;
		const child = guestPath(path + '/' + name);
		let info: FileInfo;
		try { info = await fs.stat(child); } catch { continue; } // disappearing entry
		if (!options.showHidden && (name.startsWith('.') || info.hidden)) continue;
		if (options.foldersOnly && !info.directory) continue;
		entries.push({...info, name, path: child});
	}
	return entries.sort((a,b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
}

// Read the actual SFNT name and OS/2 tables, not font file basenames.
// OpenType collections have one directory per face; name offsets are relative
// to the collection, not the individual face.
export function readFontFaces(bytes: Uint8Array, path: string): {family: string; face: FontFace}[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const u16 = (at: number) => view.getUint16(at, false);
	const u32 = (at: number) => view.getUint32(at, false);
	const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
	const valid = (at: number, length: number) => at >= 0 && length >= 0 && at + length <= bytes.length;
	if (!valid(0,12)) return [];
	const collection = tag(0) === 'ttcf';
	const count = collection ? u32(8) : 1;
	if (count > 1024 || (collection && !valid(12,count*4))) return [];
	const results: {family:string; face:FontFace}[] = [];
	for (let i=0;i<count;i++) {
		const offset = collection ? u32(12+i*4) : 0;
		if (!valid(offset,12)) continue;
		const tables = u16(offset+4);
		if (!valid(offset+12,tables*16)) continue;
		let nameTable: [number,number] | undefined, weight = 400;
		for (let n=0;n<tables;n++) {
			const row = offset+12+n*16, at=u32(row+8), length=u32(row+12);
			if (!valid(at,length)) continue;
			if (tag(row)==='name') nameTable=[at,length];
			if (tag(row)==='OS/2' && length>=6) weight=u16(at+4);
		}
		if (!nameTable) continue;
		const [at,length]=nameTable;
		if(length<6) continue;
		const records=u16(at+2), strings=u16(at+4);
		if(6+records*12>length || strings>length) continue;
		const names=new Map<number,{value:string;rank:number}>();
		for(let n=0;n<records;n++){
			const row=at+6+n*12, platform=u16(row), lang=u16(row+4), id=u16(row+6), size=u16(row+8), start=strings+u16(row+10);
			if(![1,2,4,16,17].includes(id) || start+size>length || ![0,3].includes(platform) || size%2)continue;
			const value=new TextDecoder('utf-16be').decode(bytes.subarray(at+start,at+start+size)).replace(/\0/g,'').trim();
			const rank=(platform===3 && lang===0x409?3:platform===0?2:1);
			if(value && (names.get(id)?.rank??0)<rank)names.set(id,{value,rank});
		}
		const family=names.get(16)?.value??names.get(1)?.value;
		if(!family)continue;
		const style=names.get(17)?.value??names.get(2)?.value??'Regular';
		results.push({family,face:{name:names.get(4)?.value??family+' '+style,style,weight,path}});
	}
	return results;
}
export class GuestFontService implements FontService {
	private catalog?: FontFamily[];
	constructor(private readonly fs: FileSystem, private readonly roots: readonly string[]) {}
	async list(): Promise<FontFamily[]> {
		const families = new Map<string,FontFamily>(), visited=new Set<string>();
		const walk=async(path:string,depth:number):Promise<void>=>{
			if(depth>16 || visited.has(path))return;
			visited.add(path);
			let entries: GuestFileEntry[];
			try { entries=await listGuestDirectory(this.fs,path,{showHidden:true}); } catch { return; }
			for(const entry of entries){
				if(entry.directory){await walk(entry.path,depth+1);continue;}
				if(!/\.(ttf|otf|ttc|otc)$/i.test(entry.name))continue;
				try{
					for(const {family,face} of readFontFaces(await this.fs.readFile(entry.path),entry.path)){
						let value=families.get(family);
						if(!value)families.set(family,value={name:family,faces:[]});
						if(!value.faces.some(f=>f.name===face.name))value.faces.push(face);
					}
				}catch{ /* invalid/unavailable guest font */ }
			}
		};
		for(const root of this.roots)await walk(guestPath(root),0);
		this.catalog=[...families.values()].sort((a,b)=>a.name.localeCompare(b.name));
		for(const family of this.catalog)family.faces.sort((a,b)=>a.weight-b.weight||a.style.localeCompare(b.style));
		return structuredClone(this.catalog);
	}
	async load(name:string):Promise<FileUrl|undefined>{
		const catalog=this.catalog??await this.list();
		const face=catalog.flatMap(f=>f.faces).find(f=>f.name===name)??catalog.find(f=>f.name===name)?.faces[0];
		return face?this.fs.openUrl(face.path):undefined;
	}
}
