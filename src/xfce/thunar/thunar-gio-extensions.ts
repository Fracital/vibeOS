// Thunar 4.21.7 c5787ce8, thunar/thunar-gio-extensions.c (selected functions, lines 123-2365).
// Copyright (c) 2009-2010 Jannis Pohlmann <jannis@xfce.org>
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Partial module: mount/device type, attributes, copy, content type,
// permissions, compare and other functions not yet translated.
// GFile is represented by its URI here; guest paths must not use browser storage.
import { fileLocation, localLocation, parentLocation, type FileLocation } from './thunar-file';
import { formatSize } from './thunar-util';
import { patternMatch } from './thunar-gobject-extensions';
function pathUri(path: string): string {
	if (!path.startsWith('/')) throw Error('Expected absolute guest path');
	return 'file://' + path.split('/').map(encodeURIComponent).join('/');
}
export function newForHome(home: string): string { return pathUri(home); }
export function newForRoot(): string { return 'file:///'; }
export function newForRecent(): string { return 'recent:///'; }
export function newForTrash(): string { return 'trash:///'; }
export function newForComputer(): string { return 'computer://'; }
export function newForNetwork(): string { return 'network://'; }
export function newForDesktop(desktop: string): string { return pathUri(desktop); }
export function newForBookmarks(configDir: string): string {
	return pathUri(configDir.replace(/\/+$/, '') + '/gtk-3.0/bookmarks');
}

export interface FileSystemInfoSource {
	queryFilesystemInfo(uri: string): Promise<FilesystemInfo | null>;
}

export async function getFsType(file: string, source: FileSystemInfoSource): Promise<string | null> {
	const info = await source.queryFilesystemInfo(file).catch(() => null);
	if (info === null || info.type === undefined) return null;
	return info.type;
}

export async function getFsMaxNameLength(file: string | null, source: FileSystemInfoSource): Promise<number> {
	if (file === null) return 255;
	const fsType = await getFsType(file, source);
	// Carry vibeOS wasm/xfce/patches/thunar-c5787ce8-fs-type-null.patch.
	if (fsType !== null && fsType.includes('bcachefs')) return 512;
	return 255;
}

// thunar_g_file_is_root, is_trashed, is_in_recent, is_home, is_trash,
// is_recent, is_computer, is_network (293-411).
export function isRoot(file: FileLocation): boolean { return parentLocation(file) === null; }
export function isTrashed(file: FileLocation): boolean { return /^trash:/i.test(file.uri); }
export function isInRecent(file: FileLocation): boolean { return /^recent:/i.test(file.uri); }
export function isHome(file: FileLocation, home: string): boolean { return file.uri === localLocation(home).uri; }
export function isTrash(file: FileLocation): boolean { return file.uri === 'trash:///'; }
export function isRecent(file: FileLocation): boolean { return file.uri === 'recent:///'; }
export function isComputer(file: FileLocation): boolean { return file.uri === 'computer:///'; }
export function isNetwork(file: FileLocation): boolean { return file.uri === 'network:///'; }
export function getLocation(file: FileLocation): string { return file.path ?? file.uri; }

// g_uri_list_extract_uris (GLib gconvert.c): no RFC validation; comments
// only at the initial cursor, ASCII whitespace, CRLF/LF, no one-byte entries.
export function extractUriList(input: string): string[] {
	const uris: string[] = [];
	const end = input.indexOf('\0');
	const text = end === -1 ? input : input.slice(0,end);
	let p = 0;
	const whitespace = (c: string) => /^[ \t\r\n\v\f]$/.test(c);
	while (p < text.length) {
		if (text[p] !== '#') {
			while (p < text.length && whitespace(text[p])) p++;
			let q = p;
			while (q < text.length && text[q] !== '\n' && text[q] !== '\r') q++;
			q--;
			while (q > p && whitespace(text[q])) q--;
			if (q > p || (q === p && new TextEncoder().encode(text[p]).length > 1)) uris.push(text.slice(p,q+1));
		}
		const newline = text.indexOf('\n',p);
		if (newline === -1) break;
		p = newline+1;
	}
	return uris;
}
export function fileListNewFromString(input: string): FileLocation[] {
	return extractUriList(input).map(uri => fileLocation(uri));
}
export function fileListToStringv(files: readonly FileLocation[]): string[] {
	return files.map(file => file.path === null ? file.uri : localLocation(file.path).uri);
}
export function fileListGetParents(files: readonly FileLocation[]): FileLocation[] {
	const parents = new Map<string,FileLocation>();
	for (const file of files) {
		const parent = parentLocation(file);
		if (parent !== null && !parents.has(parent.uri)) parents.set(parent.uri,parent);
	}
	return [...parents.values()];
}
export function isDescendant(descendant: FileLocation, ancestor: FileLocation): boolean {
	for (let parent: FileLocation | null = descendant; parent !== null; parent = parentLocation(parent)) {
		if (parent.uri === ancestor.uri) return true;
	}
	return false;
}

// thunar_g_file_fs_uses_fat_name_scheme (2238) and basename transformation
// (2289). The caller still needs authoritative guest filesystem type.
export async function fsUsesFatNameScheme(file: FileLocation, source: FileSystemInfoSource): Promise<boolean> {
	const parent = parentLocation(file);
	if (!parent) return false;
	const type = await getFsType(parent.uri,source);
	return type !== null && ['fat','vfat','exfat','fuse','ntfs','msdos','msdosfs'].includes(type);
}
export function transformFatBasename(basename: string): string {
	let name = basename.replace(/[ \t\r\n\v\f]+$/,'').replace(/[\x00-\x1f/:*?"<>\\|]/g,'_');
	if (/^(?:COM[0-9]|LPT[0-9]|CON|PRN|AUX|NUL)(?:\..*)?$/i.test(name)) name = '__'+name;
	if (name.endsWith('.')) name += '___';
	return name;
}

// thunar_g_file_get_fs_space (757-815). Missing attributes remain absent,
// unlike zero; do not use browser storage quota as filesystem information.
export interface FilesystemInfo {
	type?:string;
	totalBytes?:number|bigint;
	freeBytes?:number|bigint;
	usedBytes?:number|bigint;
	availableBytes?:number|bigint;
	filesystemId?:string;
	maxNameLength?:number;
}
export interface FilesystemSpace {
	total?:bigint;
	free?:bigint;
	used?:bigint;
	usable?:bigint;
}
function unsignedBytes(value:number|bigint|undefined):bigint|undefined {
	if(typeof value==='bigint')return value>=0n?value:undefined;
	if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)return BigInt(value);
	return undefined;
}
export async function getFsSpace(uri:string,source:FileSystemInfoSource):Promise<FilesystemSpace>{
	const info=await source.queryFilesystemInfo(uri).catch(()=>null);
	if(!info)return {};
	const total=unsignedBytes(info.totalBytes),free=unsignedBytes(info.freeBytes);
	let used=unsignedBytes(info.usedBytes),usable:bigint|undefined;
	if(used===undefined&&total!==undefined&&free!==undefined&&total>=free)used=total-free;
	if(free!==undefined){
		if(used!==undefined)usable=free+used;
		else if(total!==undefined)usable=total;
	}
	return {total,free,used,usable};
}
// thunar_g_file_get_free_space_string (828-849).
export function getFreeSpaceString(space:FilesystemSpace,binary:boolean):string|null{
	const {usable,free,used}=space;
	if(usable===undefined||usable===0n||free===undefined||used===undefined)return null;
	const percent=(bytes:bigint)=>{const numerator=bytes*100n,whole=numerator/usable,remainder=numerator%usable;return String(whole+(remainder*2n>usable||remainder*2n===usable&&whole%2n===1n?1n:0n))};
	return formatSize(Number(used),binary)+' used ('+percent(used)+'%)  |  '+formatSize(Number(free),binary)+' free ('+percent(free)+'%)';
}

// Device icon precedence is upstream's ordered table, not a guessed drive
// type based on a path. Only a real themed-icon name can produce a result.
const deviceIconNames:readonly (readonly [string,string])[]=[
	['multimedia-player-apple-ipod-touch','iPod touch'],['computer-apple-ipad','iPad'],
	['phone-apple-iphone','iPhone'],['drive-harddisk-solidstate','Solid State Drive'],
	['drive-harddisk-system','System Drive'],['drive-harddisk-usb','USB Drive'],
	['drive-removable-media-usb','USB Drive'],['camera-photo*','Camera'],
	['drive-harddisk*','Harddisk'],['drive-optical*','Optical Drive'],
	['drive-removable-media*','Removable Drive'],['media-flash*','Flash Drive'],
	['media-floppy*','Floppy'],['media-optical*','Optical Media'],['media-tape*','Tape'],
	['multimedia-player*','Multimedia Player'],['pda*','PDA'],['phone*','Phone'],
];
export function guessDeviceTypeFromIconName(name:string|null):string|null{
	return name===null?null:deviceIconNames.find(([pattern])=>patternMatch(pattern,name))?.[1]??null;
}
export function vfsIsUriSchemeSupported(scheme:string,supported:readonly string[]|null):boolean{
	return !!scheme&&supported!==null&&supported.includes(scheme);
}
