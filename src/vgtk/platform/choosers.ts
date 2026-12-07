// Guest-side enumeration only. Views receive plain data over the shell channel.
import type { FileInfo, FileSystem, FileUrl } from './types';

// spacing is the face's FC_SPACING (FC_PROPORTIONAL 0, FC_DUAL 90, FC_MONO
// 100); monospace is pango_font_family_is_monospace for the family
export interface FontFace { name: string; style: string; weight: number; path: string; spacing: number }
export interface FontFamily { name: string; faces: FontFace[]; monospace: boolean }
export const FC_PROPORTIONAL=0,FC_DUAL=90,FC_MONO=100,FC_CHARCELL=110;
export interface FontService {
	list(): Promise<FontFamily[]>;
	load(name: string): Promise<FileUrl | undefined>;
}
export interface GuestFileEntry extends FileInfo { name: string; path: string; mtimeMs?: number | null }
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

export interface FileChooserFilter {
	name: string;
	extensions?: readonly string[];
	patterns?: readonly string[];
	mimeTypes?: readonly string[];
}

export interface PortalFileChooserOptions {
	mode: 'open' | 'save' | 'select-folder' | 'save-files';
	title?: string;
	acceptLabel?: string;
	cancelLabel?: string;
	currentFolder?: string;
	currentName?: string;
	multiple?: boolean;
	showHidden?: boolean;
	createDirectory?: boolean;
	filters?: readonly FileChooserFilter[];
}

export interface PortalFileChooserResult {
	canceled: boolean;
	filePaths: string[];
}

export function filePathToUri(path: string): string {
	const normalized = guestPath(path);
	return 'file://' + normalized.split('/').map(encodeURIComponent).join('/');
}

export function uriToFilePath(uri: string): string | null {
	if (!uri.startsWith('file://')) return null;
	try {
		const url = new URL(uri);
		if (url.protocol !== 'file:') return null;
		return guestPath(decodeURIComponent(url.pathname));
	} catch {
		return null;
	}
}

function matchGlobPattern(pattern: string, text: string): boolean {
	if (pattern === '*' || pattern === '*.*') return true;
	const p = [...pattern.toLowerCase()];
	const s = [...text.toLowerCase()];
	const match = (pi: number, si: number): boolean => {
		while (pi < p.length) {
			const c = p[pi];
			if (c === '*') {
				while (p[pi] === '*') pi++;
				if (pi === p.length) return true;
				for (let k = si; k <= s.length; k++) {
					if (match(pi, k)) return true;
				}
				return false;
			}
			if (si >= s.length) return false;
			if (c === '?') {
				pi++;
				si++;
				continue;
			}
			if (c === '[') {
				let i = pi + 1;
				let negate = false;
				let matched = false;
				if (p[i] === '!' || p[i] === '^') {
					negate = true;
					i++;
				}
				const start = i;
				for (; i < p.length && (p[i] !== ']' || i === start); i++) {
					let lo = p[i];
					if (lo === '\\' && i + 1 < p.length) lo = p[++i];
					let hi = lo;
					if (p[i + 1] === '-' && p[i + 2] !== undefined && p[i + 2] !== ']') {
						hi = p[i + 2] === '\\' ? (p[i + 3] ?? '') : p[i + 2];
						i += p[i + 2] === '\\' ? 3 : 2;
					}
					if (s[si] >= lo && s[si] <= hi) matched = true;
				}
				if (i >= p.length || matched === negate) return false;
				pi = i + 1;
				si++;
				continue;
			}
			const literal = c === '\\' && pi + 1 < p.length ? p[++pi] : c;
			if (literal !== s[si]) return false;
			pi++;
			si++;
		}
		return si === s.length;
	};
	return match(0, 0);
}

function matchMimeType(mime: string, rule: string): boolean {
	const m = mime.toLowerCase();
	const r = rule.toLowerCase();
	if (r === '*/*' || m === r) return true;
	if (r.endsWith('/*')) return m.startsWith(r.slice(0, -1));
	return false;
}

export function guessMimeTypeFromName(name: string): string {
	const lower = name.toLowerCase();
	const dot = lower.lastIndexOf('.');
	const ext = dot >= 0 ? lower.slice(dot + 1) : '';
	const map: Record<string, string> = {
		txt: 'text/plain',
		md: 'text/markdown',
		html: 'text/html',
		htm: 'text/html',
		css: 'text/css',
		js: 'application/javascript',
		mjs: 'application/javascript',
		cjs: 'application/javascript',
		ts: 'text/typescript',
		tsx: 'text/typescript',
		jsx: 'text/javascript',
		json: 'application/json',
		xml: 'application/xml',
		yaml: 'application/x-yaml',
		yml: 'application/x-yaml',
		csv: 'text/csv',
		svg: 'image/svg+xml',
		png: 'image/png',
		jpg: 'image/jpeg',
		jpeg: 'image/jpeg',
		gif: 'image/gif',
		webp: 'image/webp',
		ico: 'image/x-icon',
		bmp: 'image/bmp',
		mp3: 'audio/mpeg',
		wav: 'audio/wav',
		ogg: 'audio/ogg',
		flac: 'audio/flac',
		mp4: 'video/mp4',
		webm: 'video/webm',
		mkv: 'video/x-matroska',
		pdf: 'application/pdf',
		zip: 'application/zip',
		gz: 'application/gzip',
		tar: 'application/x-tar',
		wasm: 'application/wasm',
		ttf: 'font/ttf',
		otf: 'font/otf',
		woff: 'font/woff',
		woff2: 'font/woff2',
		sh: 'application/x-sh',
		py: 'text/x-python',
		c: 'text/x-c',
		h: 'text/x-c',
		cpp: 'text/x-c++',
		rs: 'text/x-rust',
		go: 'text/x-go',
	};
	return map[ext] ?? 'application/octet-stream';
}

export function matchFileChooserFilter(
	entry: Pick<GuestFileEntry, 'name' | 'directory' | 'mimeType'>,
	filter: FileChooserFilter | null | undefined
): boolean {
	if (!filter || entry.directory) return true;
	const hasRules =
		(filter.extensions && filter.extensions.length > 0) ||
		(filter.patterns && filter.patterns.length > 0) ||
		(filter.mimeTypes && filter.mimeTypes.length > 0);
	if (!hasRules) return true;

	const lowerName = entry.name.toLowerCase();
	if (filter.extensions) {
		for (const rawExt of filter.extensions) {
			const ext = rawExt.replace(/^\*?\./, '').toLowerCase();
			if (ext === '*' || ext === '') return true;
			if (lowerName.endsWith('.' + ext)) return true;
		}
	}
	if (filter.patterns) {
		for (const pattern of filter.patterns) {
			if (matchGlobPattern(pattern, entry.name)) return true;
		}
	}
	if (filter.mimeTypes) {
		const mime = entry.mimeType || guessMimeTypeFromName(entry.name);
		for (const rule of filter.mimeTypes) {
			if (matchMimeType(mime, rule)) return true;
		}
	}
	return false;
}

export function parseAcceptAttribute(accept: string): FileChooserFilter[] {
	const tokens = accept
		.split(',')
		.map(t => t.trim())
		.filter(Boolean);
	if (tokens.length === 0) return [];
	const extensions: string[] = [];
	const mimeTypes: string[] = [];
	for (const token of tokens) {
		if (token.startsWith('.')) {
			extensions.push(token.slice(1).toLowerCase());
		} else if (token.includes('/')) {
			mimeTypes.push(token.toLowerCase());
		}
	}
	if (extensions.length === 0 && mimeTypes.length === 0) return [];
	return [
		{ name: `Accepted (${tokens.join(', ')})`, extensions, mimeTypes },
		{ name: 'All Files', extensions: ['*'] },
	];
}

// FreeType 2.13 ftobjs.c find_unicode_charmap over sfobjs.c
// sfnt_find_encoding: a UCS-4 subtable (3,10) or (0,4) from the last
// record backwards, else the last Unicode one (platform 0 or 2, or 3 with
// encoding 1 or 10); encoding 'symbol' is FT_ENCODING_MS_SYMBOL (3,0).
// Returns the subtable offset within cmap, or -1.
function sfntSelectCharmap(view:DataView,cmap:number,cmapLength:number,encoding:'unicode'|'symbol'):number{
	if(cmapLength<4)return -1;
	const count=view.getUint16(cmap+2),records:{platform:number;id:number;offset:number}[]=[];
	for(let i=0;i<count&&4+i*8+8<=cmapLength;i++){
		const at=cmap+4+i*8,offset=view.getUint32(at+4);
		// tt_face_build_cmaps skips a subtable that does not fit
		if(offset+4>cmapLength)continue;
		const format=view.getUint16(cmap+offset);
		if(![0,2,4,6,8,10,12,13,14].includes(format))continue;
		records.push({platform:view.getUint16(at),id:view.getUint16(at+2),offset});
	}
	const unicode=(r:{platform:number;id:number})=>r.platform===0||r.platform===2||r.platform===3&&(r.id===1||r.id===10);
	if(encoding==='symbol'){const r=records.find(r=>r.platform===3&&r.id===0);return r?r.offset:-1;}
	for(let i=records.length-1;i>=0;i--){const r=records[i];if(r.platform===3&&r.id===10||r.platform===0&&r.id===4)return r.offset;}
	for(let i=records.length-1;i>=0;i--)if(unicode(records[i]))return records[i].offset;
	return -1;
}
// FT_Get_First_Char / FT_Get_Next_Char over one subtable: ascending
// character codes with a glyph below num_glyphs. Formats 2 and 8 (legacy
// CJK multibyte) and 14 (variation sequences) yield no characters here.
function* sfntCmapGlyphs(view:DataView,at:number,end:number,numGlyphs:number):Generator<number>{
	const u16=(p:number)=>p+2<=end?view.getUint16(p):0,u32=(p:number)=>p+4<=end?view.getUint32(p):0;
	const ok=(g:number)=>g>0&&g<numGlyphs;
	const format=u16(at);
	if(format===0){for(let c=0;c<256;c++){const g=at+6+c<end?view.getUint8(at+6+c):0;if(ok(g))yield g;}return;}
	if(format===6){const first=u16(at+6),n=u16(at+8);for(let i=0;i<n;i++){const g=u16(at+10+2*i);if(first+i<=0xffff&&ok(g))yield g;}return;}
	if(format===10){const n=u32(at+16);for(let i=0;i<n&&at+20+2*i+2<=end;i++){const g=u16(at+20+2*i);if(ok(g))yield g;}return;}
	if(format===12||format===13){
		const n=u32(at+12);let last=-1;
		for(let i=0;i<n&&at+16+12*i+12<=end;i++){
			const p=at+16+12*i,start=u32(p),stop=Math.min(u32(p+4),0x10ffff),id=u32(p+8);
			// tt_cmap12_char_next only moves forward
			for(let c=Math.max(start,last+1);c<=stop;c++){const g=format===12?id+c-start:id;last=c;if(ok(g))yield g;}
		}
		return;
	}
	if(format===4){
		const segs=u16(at+6)>>>1,ends=at+14,starts=ends+2*segs+2,deltas=starts+2*segs,offsets=deltas+2*segs;
		for(let s=0;s<segs;s++){
			const first=u16(starts+2*s),last=u16(ends+2*s),delta=u16(deltas+2*s),range=u16(offsets+2*s);
			for(let c=first;c<=last&&c<=0xffff;c++){
				let g:number;
				if(!range)g=(c+delta)&0xffff;
				else{g=u16(offsets+2*s+range+2*(c-first));if(g)g=(g+delta)&0xffff;}
				// tt_cmap4_char_next never returns 0xFFFF
				if(c!==0xffff&&ok(g))yield g;
			}
		}
	}
}
// fontconfig 2.17.1 fcfreetype.c FcFreeTypeSpacing: the unscaled hmtx
// advances (FT_Get_Advance, FT_LOAD_NO_SCALE) of the glyphs in charmap
// order, up to three distinct ones (fc_approximately_equal); none or one is
// FC_MONO, two with one about twice the other FC_DUAL, else proportional.
// Only FT_ENCODING_UNICODE is tried when it exists (the loop breaks after
// the first encoding FT_Select_Charmap accepts), then FT_ENCODING_MS_SYMBOL.
export function fcFreeTypeSpacing(bytes:Uint8Array,offset:number):number{
	const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
	const tables=new Map<string,[number,number]>();
	if(offset+12>bytes.length)return FC_PROPORTIONAL;
	for(let n=0,count=view.getUint16(offset+4);n<count&&offset+12+n*16+16<=bytes.length;n++){
		const row=offset+12+n*16,at=view.getUint32(row+8),length=view.getUint32(row+12);
		if(at+length<=bytes.length)tables.set(String.fromCharCode(...bytes.subarray(row,row+4)),[at,length]);
	}
	const hhea=tables.get('hhea'),hmtx=tables.get('hmtx'),maxp=tables.get('maxp'),cmap=tables.get('cmap');
	if(!hhea||!hmtx||!maxp||hhea[1]<36||maxp[1]<6)return FC_PROPORTIONAL;
	const numGlyphs=view.getUint16(maxp[0]+4),hMetrics=view.getUint16(hhea[0]+34);
	// ttmtx.c tt_face_get_metrics: glyphs past numberOfHMetrics reuse the last advance
	const advance=(g:number)=>{const k=Math.min(g,hMetrics-1);return k>=0&&hmtx[0]+4*k+2<=hmtx[0]+hmtx[1]?view.getUint16(hmtx[0]+4*k):0;};
	const approx=(x:number,y:number)=>Math.abs(x-y)*33<=Math.max(Math.abs(x),Math.abs(y));
	const advances:number[]=[];
	for(const encoding of ['unicode','symbol'] as const){
		const sub=cmap?sfntSelectCharmap(view,cmap[0],cmap[1],encoding):-1;
		if(sub<0)continue;
		for(const g of sfntCmapGlyphs(view,cmap![0]+sub,cmap![0]+cmap![1],numGlyphs)){
			const a=advance(g);
			if(a&&!advances.some(b=>approx(a,b)))advances.push(a);
			if(advances.length>=3)break;
		}
		break;
	}
	if(advances.length<=1)return FC_MONO;
	if(advances.length===2&&approx(Math.min(advances[0],advances[1])*2,Math.max(advances[0],advances[1])))return FC_DUAL;
	return FC_PROPORTIONAL;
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
		results.push({family,face:{name:names.get(4)?.value??family+' '+style,style,weight,path,spacing:fcFreeTypeSpacing(bytes,offset)}});
	}
	return results;
}
export class GuestFontService implements FontService {
	private catalog?: FontFamily[];
	private catalogPromise?: Promise<FontFamily[]>;
	constructor(private readonly fs: FileSystem, private readonly roots: readonly string[]) {}
	async list(): Promise<FontFamily[]> {
		if (this.catalog) return structuredClone(this.catalog);
		if (!this.catalogPromise) {
			this.catalogPromise = this.scanCatalog().catch(err => { this.catalogPromise = undefined; throw err; });
		}
		return structuredClone(await this.catalogPromise);
	}
	private async scanCatalog(): Promise<FontFamily[]> {
		const families = new Map<string,FontFamily>(), visited=new Set<string>();
		// fontconfig FcDirScanConfig: a directory's entries sorted by strcmp,
		// fonts first, subdirectories queued after it (FcConfigAddDirList).
		// The first face fontconfig lists for a family decides
		// pango_font_family_is_monospace (pangofc-fontmap.c ensure_families).
		const byteOrder=(a:string,b:string)=>{const x=new TextEncoder().encode(a),y=new TextEncoder().encode(b);for(let i=0;i<Math.min(x.length,y.length);i++)if(x[i]!==y[i])return x[i]-y[i];return x.length-y.length;};
		const queue:{path:string;depth:number}[]=this.roots.map(root=>({path:guestPath(root),depth:0}));
		while(queue.length){
			const {path,depth}=queue.shift()!;
			if(depth>16 || visited.has(path))continue;
			visited.add(path);
			let entries: GuestFileEntry[];
			try { entries=await listGuestDirectory(this.fs,path,{showHidden:true}); } catch { continue; }
			entries.sort((a,b)=>byteOrder(a.name,b.name));
			const fontFiles: GuestFileEntry[] = [];
			for(const entry of entries){
				if(entry.directory){queue.push({path:entry.path,depth:depth+1});continue;}
				if(/\.(ttf|otf|ttc|otc)$/i.test(entry.name))fontFiles.push(entry);
			}
			const loaded = await Promise.all(fontFiles.map(async entry => {
				try { return readFontFaces(await this.fs.readFile(entry.path), entry.path); }
				catch { return []; }
			}));
			for (const list of loaded) {
				for(const {family,face} of list){
					let value=families.get(family);
					if(!value)families.set(family,value={name:family,faces:[],monospace:face.spacing===FC_MONO||face.spacing===FC_DUAL||face.spacing===FC_CHARCELL});
					if(!value.faces.some(f=>f.name===face.name))value.faces.push(face);
				}
			}
		}
		this.catalog=[...families.values()].sort((a,b)=>a.name.localeCompare(b.name));
		for(const family of this.catalog)family.faces.sort((a,b)=>a.weight-b.weight||a.style.localeCompare(b.style));
		return this.catalog;
	}
	async load(name:string):Promise<FileUrl|undefined>{
		const catalog=this.catalog??await this.list();
		const face=catalog.flatMap(f=>f.faces).find(f=>f.name===name)??catalog.find(f=>f.name===name)?.faces[0];
		return face?this.fs.openUrl(face.path):undefined;
	}
}
