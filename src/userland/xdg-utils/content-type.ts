// GLib 2.86.0 content types on the shared-mime-info database:
// gio/xdgmime/xdgmimecache.c (glob, magic, alias, parent and icon lookups in
// mime.cache), gio/xdgmime/xdgmime.c and xdgmimeint.c (the entry points and
// the binary or text fallback), gio/gcontenttype-fdo.c (g_content_type_guess,
// the icons) and gio/glocalfileinfo.c get_content_type. LGPL-2.1-or-later
// (xdgmime: LGPL-2.1-or-later or AFL-2.0). Copyright Red Hat, Inc. and the
// GLib authors.
//
// GLib reads mime.cache whenever a data directory has one and then never
// consults the text globs2 and magic files (xdgmime.c, `if (_caches)`). The
// guest's database (shared-mime-info 2.4 in the session's root file system)
// ships a mime.cache, so only the cache path is ported; a guest with no
// mime.cache in any data directory gets GLib's behavior for an empty
// database, not the text-file fallback of xdgmimeglob.c and xdgmimemagic.c.
import type { XdgSys, XdgStat } from './sys';

// XDG_MIME_TYPE_UNKNOWN, XDG_MIME_TYPE_EMPTY and XDG_MIME_TYPE_TEXTPLAIN.
// GLib compares the unknown type by pointer, so a cache string that reads
// "application/octet-stream" is not unknown; Sniffed keeps that distinction.
export const TYPE_UNKNOWN = 'application/octet-stream';
const TYPE_EMPTY = 'application/x-zerosize';
const TYPE_TEXTPLAIN = 'text/plain';
interface Sniffed { type: string; unknown: boolean }

const encoder = new TextEncoder();
// strings as C sees them: one JS char per byte, so < and > are strcmp
const bytes = (s: string): string => {
	let out = '';
	for (const b of encoder.encode(s)) out += String.fromCharCode(b);
	return out;
};
const unbytes = (s: string): string => new TextDecoder().decode(Uint8Array.from(s, c => c.charCodeAt(0)));

class Cache {
	readonly buffer: Uint8Array;
	readonly size: number;
	private readonly view: DataView;
	constructor(buffer: Uint8Array) {
		this.buffer = buffer;
		this.size = buffer.length;
		this.view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
	}
	u16(offset: number): number { return offset + 2 <= this.size ? this.view.getUint16(offset) : 0; }
	u32(offset: number): number { return offset + 4 <= this.size ? this.view.getUint32(offset) : 0; }
	str(offset: number): string {
		let out = '';
		for (let i = offset; i < this.size && this.buffer[i] !== 0; i++) out += String.fromCharCode(this.buffer[i]);
		return out;
	}
	// OUT_OF_BOUNDS
	outOfBounds(offset: number, n: number, recordSize: number): boolean {
		return (offset & 0x3) !== 0 || offset > this.size || n > Math.floor((this.size - offset) / recordSize);
	}
}

interface MimeWeight { mime: string; weight: number }

// fnmatch (pattern, string, 0) on bytes: no FNM_PATHNAME or FNM_PERIOD, so
// * matches / and a leading dot; backslash quotes the next character
function fnmatch(pattern: string, name: string): boolean {
	const match = (p: number, n: number): boolean => {
		while (p < pattern.length) {
			const c = pattern[p];
			if (c === '*') {
				while (pattern[p] === '*') p++;
				if (p === pattern.length) return true;
				for (let k = n; k <= name.length; k++) if (match(p, k)) return true;
				return false;
			}
			if (n >= name.length) return false;
			if (c === '?') { p++; n++; continue; }
			if (c === '[') {
				let q = p + 1;
				const negate = pattern[q] === '!' || pattern[q] === '^';
				if (negate) q++;
				let matched = false, first = true;
				while (q < pattern.length && (first || pattern[q] !== ']')) {
					first = false;
					let lo = pattern[q];
					if (lo === '\\' && q + 1 < pattern.length) lo = pattern[++q];
					q++;
					if (pattern[q] === '-' && q + 1 < pattern.length && pattern[q + 1] !== ']') {
						let hi = pattern[q + 1];
						q += 2;
						if (hi === '\\' && q < pattern.length) hi = pattern[q++];
						if (name[n] >= lo && name[n] <= hi) matched = true;
					} else if (name[n] === lo) matched = true;
				}
				// an unterminated bracket is an ordinary character
				if (q >= pattern.length) {
					if (name[n] !== '[') return false;
					p++; n++; continue;
				}
				if (matched === negate) return false;
				p = q + 1; n++; continue;
			}
			let literal = c;
			if (c === '\\' && p + 1 < pattern.length) literal = pattern[++p];
			if (name[n] !== literal) return false;
			p++; n++;
		}
		return n === name.length;
	};
	return match(0, 0);
}

export class MimeDatabase {
	private readonly caches: Cache[];
	constructor(caches: Uint8Array[]) {
		this.caches = [];
		for (const buffer of caches) {
			// _xdg_mime_cache_new_from_file: at least the 40 byte header,
			// major version 1, minor 1 or 2
			if (buffer.length < 40) continue;
			const cache = new Cache(buffer);
			const minor = cache.u16(2);
			if (cache.u16(0) !== 1 || minor < 1 || minor > 2) continue;
			this.caches.push(cache);
		}
	}

	// the directories of _g_content_type_set_mime_dirs_locked: the user data
	// directory, then each system data directory, each with /mime
	static async load(sys: XdgSys): Promise<MimeDatabase> {
		const env = sys.env;
		const home = env.HOME || '/';
		const dataHome = env.XDG_DATA_HOME ? env.XDG_DATA_HOME : buildFilename(home, '.local', 'share');
		const systemDirs = (env.XDG_DATA_DIRS ? env.XDG_DATA_DIRS : '/usr/local/share/:/usr/share/').split(':');
		const buffers: Uint8Array[] = [];
		for (const dir of [dataHome, ...systemDirs]) {
			const file = buildFilename(dir, 'mime') + '/mime.cache';
			const stat = await sys.stat(file).catch(() => null);
			let data: Uint8Array | null = null;
			if (stat) data = await sys.readFile(file).catch(() => null);
			else data = await sys.systemData(file).catch(() => null);
			if (data) buffers.push(data);
		}
		return new MimeDatabase(buffers);
	}

	// cache_alias_lookup and _xdg_mime_cache_unalias_mime_type
	unalias(mime: string): string {
		const key = bytes(mime);
		for (const cache of this.caches) {
			const list = cache.u32(4);
			if (cache.outOfBounds(list, 1, 4)) continue;
			const n = cache.u32(list);
			if (cache.outOfBounds(list + 4, n, 8)) continue;
			let min = 0, max = n - 1;
			while (max >= min) {
				const mid = Math.floor((min + max) / 2);
				const ptr = cache.str(cache.u32(list + 4 + 8 * mid));
				if (ptr < key) min = mid + 1;
				else if (ptr > key) max = mid - 1;
				else return unbytes(cache.str(cache.u32(list + 4 + 8 * mid + 4)));
			}
		}
		return mime;
	}

	private globLiteral(name: string, caseSensitiveCheck: boolean): string | null {
		for (const cache of this.caches) {
			const list = cache.u32(12);
			if (cache.outOfBounds(list, 1, 4)) continue;
			const n = cache.u32(list);
			if (cache.outOfBounds(list + 4, n, 12)) continue;
			let min = 0, max = n - 1;
			while (max >= min) {
				const mid = Math.floor((min + max) / 2);
				const ptr = cache.str(cache.u32(list + 4 + 12 * mid));
				if (ptr < name) min = mid + 1;
				else if (ptr > name) max = mid - 1;
				else {
					const caseSensitive = cache.u32(list + 4 + 12 * mid + 8) & 0x100;
					if (caseSensitiveCheck || !caseSensitive) return cache.str(cache.u32(list + 4 + 12 * mid + 4));
					return null;
				}
			}
		}
		return null;
	}

	private globFnmatch(name: string, out: MimeWeight[], limit: number, caseSensitiveCheck: boolean): number {
		let n = 0;
		for (const cache of this.caches) {
			const list = cache.u32(20);
			if (cache.outOfBounds(list, 1, 4)) continue;
			const entries = cache.u32(list);
			if (cache.outOfBounds(list + 4, entries, 12)) continue;
			for (let j = 0; j < entries && n < limit; j++) {
				const pattern = cache.str(cache.u32(list + 4 + 12 * j));
				const mime = cache.str(cache.u32(list + 4 + 12 * j + 4));
				const raw = cache.u32(list + 4 + 12 * j + 8);
				if ((caseSensitiveCheck || !(raw & 0x100)) && fnmatch(pattern, name)) {
					out.push({mime, weight: raw & 0xff});
					n++;
				}
			}
			if (n === limit) break;
		}
		return n;
	}

	// cache_glob_node_lookup_suffix: the last byte of NAME[0..len) is a
	// signed char widened to xdg_unichar_t, so a byte over 0x7f never
	// matches the tree's code points
	private suffixNode(cache: Cache, entries: number, offset: number, name: string, len: number, caseSensitiveCheck: boolean, out: MimeWeight[], limit: number): number {
		const byte = name.charCodeAt(len - 1);
		const character = (byte >= 0x80 ? byte - 256 : byte) >>> 0;
		let min = 0, max = entries - 1;
		while (max >= min) {
			const mid = Math.floor((min + max) / 2);
			const matchChar = cache.u32(offset + 12 * mid);
			if (matchChar < character) min = mid + 1;
			else if (matchChar > character) max = mid - 1;
			else {
				len--;
				let n = 0;
				const children = cache.u32(offset + 12 * mid + 4);
				const childOffset = cache.u32(offset + 12 * mid + 8);
				if (cache.outOfBounds(childOffset, children, 12)) return 0;
				if (len > 0) n = this.suffixNode(cache, children, childOffset, name, len, caseSensitiveCheck, out, limit);
				if (n === 0) {
					let i = 0;
					while (n < limit && i < children) {
						if (cache.u32(childOffset + 12 * i) !== 0) break;
						const mime = cache.str(cache.u32(childOffset + 12 * i + 4));
						const raw = cache.u32(childOffset + 12 * i + 8);
						if (caseSensitiveCheck || !(raw & 0x100)) {
							out.push({mime, weight: raw & 0xff});
							n++;
						}
						i++;
					}
				}
				return n;
			}
		}
		return 0;
	}

	private globSuffix(name: string, caseSensitiveCheck: boolean, out: MimeWeight[], limit: number): number {
		let n = 0;
		for (const cache of this.caches) {
			const list = cache.u32(16);
			if (cache.outOfBounds(list, 1, 8)) continue;
			const entries = cache.u32(list);
			const offset = cache.u32(list + 4);
			if (cache.outOfBounds(offset, entries, 12)) continue;
			n += this.suffixNode(cache, entries, offset, name, name.length, caseSensitiveCheck, out, limit - n);
			if (n === limit) break;
		}
		return n;
	}

	// cache_glob_lookup_file_name; at most limit types, best weight first
	typesFromFileName(fileName: string, limit = 10): string[] {
		const name = bytes(fileName);
		const lower = name.replace(/[A-Z]/g, c => c.toLowerCase());
		const literal = this.globLiteral(lower, false) ?? this.globLiteral(name, true);
		if (literal !== null) return [unbytes(literal)];
		const mimes: MimeWeight[] = [];
		const max = 10;
		let n = 0;
		// an empty name has no last character to look up in the suffix tree
		if (name.length) {
			n = this.globSuffix(lower, false, mimes, max);
			if (n < 2) n += this.globSuffix(name, true, mimes, max - n);
		}
		if (n === 0) n = this.globFnmatch(lower, mimes, max, false);
		if (n < 2) n += this.globFnmatch(name, mimes, max - n, true);
		// filter_out_dupes
		let last = n;
		for (let i = 0; i < last; i++) {
			let j = i + 1;
			while (j < last) {
				if (mimes[i].mime === mimes[j].mime) {
					mimes[i].weight = Math.max(mimes[i].weight, mimes[j].weight);
					last--;
					mimes[j] = mimes[last];
				} else j++;
			}
		}
		// qsort by weight, highest first. glibc's qsort (devbox) keeps equal
		// weights in order; this sort does too.
		const sorted = mimes.slice(0, last).sort((a, b) => b.weight - a.weight);
		return sorted.slice(0, Math.min(limit, sorted.length)).map(m => unbytes(m.mime));
	}

	// _xdg_mime_cache_get_max_buffer_extents
	maxBufferExtents(): number {
		let max = 0;
		for (const cache of this.caches) {
			const offset = cache.u32(24);
			if (cache.outOfBounds(offset, 1, 8)) continue;
			max = Math.max(max, cache.u32(offset + 4));
		}
		return max;
	}

	private matchletData(cache: Cache, offset: number, data: Uint8Array): boolean {
		const rangeStart = cache.u32(offset);
		const rangeLength = cache.u32(offset + 4);
		const dataLength = cache.u32(offset + 12);
		const dataOffset = cache.u32(offset + 16);
		const maskOffset = cache.u32(offset + 20);
		const b = cache.buffer;
		for (let i = rangeStart; i < rangeStart + rangeLength; i++) {
			let valid = true;
			if (i + dataLength > data.length) return false;
			if (maskOffset) {
				for (let j = 0; j < dataLength; j++)
					if ((b[dataOffset + j] & b[maskOffset + j]) !== (data[j + i] & b[maskOffset + j])) { valid = false; break; }
			} else {
				for (let j = 0; j < dataLength; j++)
					if (b[dataOffset + j] !== data[j + i]) { valid = false; break; }
			}
			if (valid) return true;
		}
		return false;
	}

	private matchlet(cache: Cache, offset: number, data: Uint8Array): boolean {
		const children = cache.u32(offset + 24);
		const childOffset = cache.u32(offset + 28);
		if (cache.outOfBounds(childOffset, children, 32)) return false;
		if (this.matchletData(cache, offset, data)) {
			if (children === 0) return true;
			for (let i = 0; i < children; i++) if (this.matchlet(cache, childOffset + 32 * i, data)) return true;
		}
		return false;
	}

	// cache_magic_lookup_data: the first entry (highest priority) that matches
	private magic(cache: Cache, data: Uint8Array): {mime: string; prio: number} | null {
		const list = cache.u32(24);
		if (cache.outOfBounds(list, 1, 12)) return null;
		const entries = cache.u32(list);
		const offset = cache.u32(list + 8);
		if (cache.outOfBounds(offset, entries, 16)) return null;
		for (let j = 0; j < entries; j++) {
			const entry = offset + 16 * j;
			const matchlets = cache.u32(entry + 8);
			const matchletOffset = cache.u32(entry + 12);
			if (cache.outOfBounds(matchletOffset, matchlets, 32)) continue;
			for (let i = 0; i < matchlets; i++)
				if (this.matchlet(cache, matchletOffset + i * 32, data))
					return {mime: cache.str(cache.u32(entry + 4)), prio: cache.u32(entry)};
		}
		return null;
	}

	// xdg_mime_get_mime_type_for_data over the caches
	// (cache_get_mime_type_for_data with no glob results, then
	// _xdg_binary_or_text_fallback)
	typeForData(data: Uint8Array): {sniffed: Sniffed; prio: number} {
		if (data.length === 0) return {sniffed: {type: TYPE_EMPTY, unknown: false}, prio: 100};
		let priority = 0, mime: string | null = null;
		for (const cache of this.caches) {
			const match = this.magic(cache, data);
			if (match && match.prio > priority) { priority = match.prio; mime = match.mime; }
		}
		if (priority > 0 && mime !== null) return {sniffed: {type: unbytes(mime), unknown: false}, prio: priority};
		for (let i = 0; i < 128 && i < data.length; i++) {
			const c = data[i];
			if (c < 32 && c !== 9 && c !== 10 && c !== 13) return {sniffed: {type: TYPE_UNKNOWN, unknown: true}, prio: priority};
		}
		return {sniffed: {type: TYPE_TEXTPLAIN, unknown: false}, prio: priority};
	}

	// the parents of MIME in each cache, as (cache, offset) for the seen list
	private parents(mime: string): {key: string; mime: string}[] | null {
		const key = bytes(mime);
		for (let c = 0; c < this.caches.length; c++) {
			const cache = this.caches[c];
			const list = cache.u32(8);
			if (cache.outOfBounds(list, 1, 4)) continue;
			const n = cache.u32(list);
			if (cache.outOfBounds(list + 4, n, 8)) continue;
			let min = 0, max = n - 1;
			while (max >= min) {
				const med = Math.floor((min + max) / 2);
				const ptr = cache.str(cache.u32(list + 4 + 8 * med));
				if (ptr < key) min = med + 1;
				else if (ptr > key) max = med - 1;
				else {
					const offset = cache.u32(list + 4 + 8 * med + 4);
					const count = cache.u32(offset);
					const result = [];
					for (let j = 0; j < count; j++) {
						const parent = cache.u32(offset + 4 + 4 * j);
						result.push({key: c + ':' + parent, mime: unbytes(cache.str(parent))});
					}
					return result;
				}
			}
		}
		return null;
	}

	// _xdg_mime_cache_mime_type_subclass
	subclass(mime: string, base: string, seen: Set<string> = new Set()): boolean {
		const umime = this.unalias(mime);
		const ubase = this.unalias(base);
		if (umime === ubase) return true;
		// supertypes (text/*) and the text/plain and octet-stream special cases
		const slash = umime.indexOf('/');
		if (ubase.endsWith('/*') && slash >= 0 && ubase.startsWith(umime.slice(0, slash + 1))) return true;
		if (ubase === 'text/plain' && umime.startsWith('text/')) return true;
		if (ubase === 'application/octet-stream' && !umime.startsWith('inode/')) return true;
		for (const parent of this.parents(umime) ?? []) {
			if (seen.has(parent.key)) continue;
			seen.add(parent.key);
			if (this.subclass(parent.mime, ubase, seen)) return true;
		}
		return false;
	}

	// cache_lookup_icon at header 32 (icons) or 36 (generic-icons)
	private icon(mime: string, header: number): string | null {
		const key = bytes(mime);
		for (const cache of this.caches) {
			if (cache.outOfBounds(header, 1, 4)) continue;
			const list = cache.u32(header);
			if (cache.outOfBounds(list, 1, 4)) continue;
			const n = cache.u32(list);
			if (cache.outOfBounds(list + 4, n, 8)) continue;
			let min = 0, max = n - 1;
			while (max >= min) {
				const mid = Math.floor((min + max) / 2);
				const ptr = cache.str(cache.u32(list + 4 + 8 * mid));
				if (ptr < key) min = mid + 1;
				else if (ptr > key) max = mid - 1;
				else return unbytes(cache.str(cache.u32(list + 4 + 8 * mid + 4)));
			}
		}
		return null;
	}

	// g_content_type_get_generic_icon_name
	genericIconName(type: string): string {
		const icon = this.icon(type, 36);
		if (icon !== null) return icon;
		const slash = type.indexOf('/');
		return (slash < 0 ? type : type.slice(0, slash)) + '-x-generic';
	}

	// g_content_type_get_icon_internal: the names given to the themed icon
	iconNames(type: string, symbolic: boolean): string[] {
		const names: string[] = [];
		const xdgIcon = this.icon(type, 32);
		if (xdgIcon !== null) names.push(xdgIcon);
		names.push(type.replaceAll('/', '-'));
		names.push(this.genericIconName(type));
		if (symbolic) return [...names.map(n => n + '-symbolic'), ...names];
		return names;
	}

	// g_content_type_guess_impl; DATA null is a NULL pointer, not empty data
	guess(filename: string | null, data: Uint8Array | null): {type: string; uncertain: boolean} {
		let uncertain = false;
		let nameTypes: string[] = [];
		let sniffed: Sniffed = {type: TYPE_UNKNOWN, unknown: true};
		let prio = 0;
		if (filename !== null) {
			if (filename.length > 0 && filename.endsWith('/')) {
				nameTypes = ['inode/directory'];
				uncertain = true;
			} else nameTypes = this.typesFromFileName(pathBasename(filename), 10);
		}
		if (nameTypes.length === 1) return {type: nameTypes[0], uncertain};
		if (data !== null) {
			({sniffed, prio} = this.typeForData(data));
			if (sniffed.unknown && looksLikeText(data)) sniffed = {type: 'text/plain', unknown: false};
			// a file named other than *.desktop is never sniffed as a desktop
			// file, which could run any program while looking like something
			// else
			if (filename !== null && sniffed.type === 'application/x-desktop') sniffed = {type: 'text/plain', unknown: false};
		}
		if (nameTypes.length === 0) {
			if (sniffed.unknown) uncertain = true;
			return {type: sniffed.type, uncertain};
		}
		let type: string | null = null;
		if (!sniffed.unknown) {
			if (prio >= 80) type = sniffed.type;
			else for (const name of nameTypes) if (this.subclass(name, sniffed.type)) { type = name; break; }
		}
		if (type === null) {
			type = nameTypes[0];
			uncertain = true;
		}
		return {type, uncertain};
	}
}

// looks_like_text: no ASCII control character other than white space and
// backspace (bytes over 0x7f are not controls in g_ascii_table)
function looksLikeText(data: Uint8Array): boolean {
	for (const c of data) {
		const control = c < 32 || c === 127;
		const space = c === 32 || (c >= 9 && c <= 13);
		if (control && !space && c !== 8) return false;
	}
	return true;
}

// g_path_get_basename
export function pathBasename(path: string): string {
	if (path === '') return '.';
	let end = path.length - 1;
	while (end >= 0 && path[end] === '/') end--;
	if (end < 0) return '/';
	let start = end;
	while (start >= 0 && path[start] !== '/') start--;
	return path.slice(start + 1, end + 1);
}

// g_path_get_dirname
export function pathDirname(path: string): string {
	let base = path.lastIndexOf('/');
	if (base < 0) return '.';
	while (base > 0 && path[base] === '/') base--;
	return path.slice(0, base + 1);
}

// g_build_filename: elements joined by one separator, leading separators
// of the first and trailing separators of the last kept
export function buildFilename(...elements: string[]): string {
	const parts = elements.filter(e => e !== '');
	if (!parts.length) return '';
	let out = '';
	parts.forEach((part, i) => {
		let p = part;
		if (i > 0) p = p.replace(/^\/+/, '');
		if (i < parts.length - 1) p = p.replace(/\/+$/, '');
		if (i === 0) out = p === '' ? '/' : p;
		else if (p !== '') out = out.endsWith('/') ? out + p : out + '/' + p;
	});
	return out;
}

const S_IFMT = 0o170000;
// glocalfileinfo.c get_content_type. STAT is the stat that followed the
// link, or the link's own when it did not; readHead reads the first bytes
// of the file, or null when it cannot be opened.
export async function localContentType(
	db: MimeDatabase, basename: string, stat: XdgStat | null, isSymlink: boolean, symlinkBroken: boolean,
	nofollow: boolean, fast: boolean, readHead: (length: number) => Promise<Uint8Array | null>,
): Promise<string> {
	const fmt = stat ? stat.mode & S_IFMT : 0;
	if (isSymlink && (symlinkBroken || nofollow)) return db.unalias('inode/symlink');
	if (stat && fmt === 0o040000) return db.unalias('inode/directory');
	if (stat && fmt === 0o020000) return db.unalias('inode/chardevice');
	if (stat && fmt === 0o060000) return db.unalias('inode/blockdevice');
	if (stat && fmt === 0o010000) return db.unalias('inode/fifo');
	// zero-length files are not sniffed: files in /proc and /sys look empty
	if (stat && fmt === 0o100000 && stat.size === 0) return db.unalias('application/x-zerosize');
	if (stat && fmt === 0o140000) return db.unalias('inode/socket');
	const first = db.guess(basename, null);
	if (fast || !first.uncertain) return first.type;
	// the first 16 KiB, or what xdgmime says it needs when less
	let length = db.maxBufferExtents();
	if (length === 0 || length > 16384) length = 16384;
	const head = await readHead(length);
	if (head === null) return first.type;
	return db.guess(basename, head.subarray(0, length)).type;
}
