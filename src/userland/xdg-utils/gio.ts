// GLib 2.86.0 gio/gio-tool.c (main, usage, version) and gio/gio-tool-info.c
// (gio info), with the local file backend they reach: gio/glocalfile.c
// (query_info, settable attributes), gio/glocalfileinfo.c
// (_g_local_file_info_get), gio/gfileinfo.c (attribute order and matchers),
// gio/gthemedicon.c (icon names) and glib/gconvert.c (file URIs).
// LGPL-2.1-or-later. Copyright 2015 Red Hat, Inc. (Matthias Clasen) and the
// GLib authors.
//
// The guest runs GLib's local VFS (no GVfs daemon), so any URI other than
// file:// is a GDummyFile: "Operation not supported".
//
// Subcommands: help, version and info are ported. The other gio commands
// (cat, copy, launch, list, mime, mkdir, monitor, mount, move, open,
// rename, remove, save, set, trash, tree) are not, so usage lists only the
// three and any other name takes gio's unknown command path (usage on
// stderr, status 1). xdg-open then falls past `gio help open` to its next
// method instead of running an open that does not exist.
//
// Attributes left out of `gio info` because the guest has no source for
// them (GLib sets each only from data the guest does not report):
//   standard::allocated-size, unix::block-size, unix::blocks (no st_blocks
//     or st_blksize), unix::device, unix::rdev, id::file, id::filesystem,
//     unix::is-mountpoint, access::can-trash (no st_dev; the trash and
//     mount point tests compare devices),
//   time::created, time::created-usec, time::created-nsec (no statx btime),
//   owner::user-real (no GECOS field),
//   selinux::context, xattr::*, xattr-sys::* (none in the guest),
//   thumbnail::* (no thumbnailer writes ~/.cache/thumbnails in the guest),
//   metadata::* (GVfs metadata daemon), the "unix mount:" line (no mount
//   table), and the lost+found test of standard::is-hidden.
// `gio info -f` reports "Operation not supported": the guest has no statfs
// for the filesystem::* attributes.
import type { XdgSys, XdgStat } from './sys';
import { MimeDatabase, localContentType, pathBasename, pathDirname, buildFilename } from './content-type';

// the session's GLib, the version its wasm gio links
const GLIB_VERSION = '2.86.0';

interface Ported { name: string; description: string }
const subcommands: Ported[] = [
	{name: 'help', description: 'Print help'},
	{name: 'version', description: 'Print version'},
	{name: 'info', description: 'Show information about locations'},
];

const usageText = (): string => {
	const width = Math.max(...subcommands.map(s => s.name.length));
	let out = 'Usage:\n  gio COMMAND [ARGS\u2026]\n\nCommands:\n';
	for (const s of subcommands) out += '  ' + s.name.padEnd(width) + '  ' + s.description + '\n';
	return out + '\nUse \u201cgio help COMMAND\u201d to get detailed help.\n';
};

const infoHelp =
	'Usage:\n' +
	'  gio info [OPTION\u2026] LOCATION\u2026\n' +
	'\n' +
	'Show information about locations.\n' +
	'\n' +
	'Options:\n' +
	'  -w, --query-writable            List writable attributes\n' +
	'  -f, --filesystem                Get file system info\n' +
	'  -a, --attributes=ATTRIBUTES     The attributes to get\n' +
	'  -n, --nofollow-symlinks         Don\u2019t follow symbolic links\n' +
	'\n' +
	'gio info is similar to the traditional ls utility, but using GIO\n' +
	'locations instead of local files: for example, you can use something\n' +
	'like smb://server/resource/file.txt as location. File attributes can\n' +
	'be specified with their GIO name, e.g. standard::icon, or just by\n' +
	'namespace, e.g. unix, or by \u201c*\u201d, which matches all attributes\n';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ---- file locations (gfile.c new_for_cmdline_arg, gconvert.c) ----

interface Location { uri: string; path: string | null }

// g_canonicalize_filename on an absolute path: no symbolic link is read
function canonicalize(path: string): string {
	const lead = /^\/+/.exec(path)?.[0].length ?? 0;
	// POSIX lets exactly two leading slashes mean something else
	const root = lead === 2 ? '//' : '/';
	const parts: string[] = [];
	for (const part of path.slice(lead).split('/')) {
		if (part === '' || part === '.') continue;
		if (part === '..') parts.pop();
		else parts.push(part);
	}
	return root + parts.join('/');
}

// g_escape_uri_string with UNSAFE_PATH, over the UTF-8 bytes
function escapePath(path: string): string {
	const safe = /[A-Za-z0-9!$&'()*+,\-./:=@_~]/;
	let out = '';
	for (const b of encoder.encode(path)) {
		const c = String.fromCharCode(b);
		out += b < 128 && safe.test(c) ? c : '%' + b.toString(16).toUpperCase().padStart(2, '0');
	}
	return out;
}

// g_filename_from_uri; null where GLib fails and the local VFS falls back
// to a GDummyFile
function filenameFromUri(uri: string): string | null {
	if (uri.slice(0, 6).toLowerCase() !== 'file:/') return null;
	let rest = uri.slice(5);
	const query = rest.indexOf('?');
	if (query >= 0) rest = rest.slice(0, query);
	const fragment = rest.indexOf('#');
	if (fragment >= 0) rest = rest.slice(0, fragment);
	if (rest.startsWith('///')) rest = rest.slice(2);
	else if (rest.startsWith('//')) {
		const slash = rest.indexOf('/', 2);
		if (slash < 0) return null;
		const host = rest.slice(2, slash);
		if (!/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.?)?$/.test(host)) return null;
		rest = rest.slice(slash);
	}
	const out: number[] = [];
	const raw = encoder.encode(rest);
	for (let i = 0; i < raw.length; i++) {
		if (raw[i] !== 0x25) { out.push(raw[i]); continue; }
		const hex = String.fromCharCode(raw[i + 1] ?? 0, raw[i + 2] ?? 0);
		if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return null;
		const value = parseInt(hex, 16);
		// an escaped NUL or / is invalid in a file URI
		if (value === 0 || value === 0x2f) return null;
		out.push(value);
		i += 2;
	}
	return decoder.decode(Uint8Array.from(out));
}

function commandLineLocation(arg: string, cwd: string): Location {
	let path: string | null;
	if (arg.startsWith('/')) path = arg;
	else if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(arg)) {
		path = filenameFromUri(arg);
		if (path === null) return {uri: arg, path: null};
	} else path = buildFilename(cwd, arg);
	path = canonicalize(path);
	return {uri: 'file://' + escapePath(path), path};
}

// ---- attributes (gfileinfo.c) ----

type Value =
	| {type: 'string'; value: string}
	| {type: 'bytestring'; value: string}
	| {type: 'boolean'; value: boolean}
	| {type: 'uint32' | 'uint64'; value: number}
	| {type: 'icon'; value: string[]};

// ensure_attribute_hash: the order GFileInfo lists attributes in
const attributeOrder = [
	'standard::type', 'standard::is-hidden', 'standard::is-backup', 'standard::is-symlink', 'standard::is-virtual',
	'standard::name', 'standard::display-name', 'standard::edit-name', 'standard::copy-name', 'standard::description',
	'standard::icon', 'standard::content-type', 'standard::fast-content-type', 'standard::size', 'standard::allocated-size',
	'standard::symlink-target', 'standard::target-uri', 'standard::sort-order', 'standard::symbolic-icon', 'standard::is-volatile',
	'etag::value', 'id::file', 'id::filesystem',
	'access::can-read', 'access::can-write', 'access::can-execute', 'access::can-delete', 'access::can-trash', 'access::can-rename',
	'time::modified', 'time::modified-usec', 'time::access', 'time::access-usec', 'time::changed', 'time::changed-usec',
	'time::created', 'time::created-usec', 'time::modified-nsec', 'time::access-nsec', 'time::created-nsec', 'time::changed-nsec',
	'unix::device', 'unix::inode', 'unix::mode', 'unix::nlink', 'unix::uid', 'unix::gid', 'unix::rdev', 'unix::block-size',
	'unix::blocks', 'unix::is-mountpoint',
	'owner::user', 'owner::user-real', 'owner::group',
];

// g_file_attribute_matcher_new
class Matcher {
	readonly all: boolean;
	private readonly exact = new Set<string>();
	private readonly namespaces = new Set<string>();
	readonly empty: boolean;
	constructor(attributes: string) {
		let all = false;
		this.empty = attributes === '';
		if (!this.empty) for (const item of attributes.split(',')) {
			if (item === '*') { all = true; continue; }
			const colon = item.indexOf('::');
			if (colon >= 0 && !(item.length === colon + 2 || item.slice(colon + 2) === '*')) this.exact.add(item);
			else this.namespaces.add(colon >= 0 ? item.slice(0, colon) : item);
		}
		this.all = all;
	}
	matches(attribute: string): boolean {
		if (this.empty) return false;
		if (this.all || this.exact.has(attribute)) return true;
		return this.namespaces.has(attribute.slice(0, attribute.indexOf('::')));
	}
}

// escape_byte_string and gio-tool-info.c escape_string: bytes outside
// printable ASCII, and the backslash, as \xNN
function escapeBytes(text: string): string {
	let out = '';
	for (const b of encoder.encode(text)) {
		if (b >= 32 && b <= 126 && b !== 0x5c) out += String.fromCharCode(b);
		else out += '\\x' + b.toString(16).padStart(2, '0');
	}
	return out;
}

const flatten = (text: string): string => text.replaceAll('\n', ' \u21b5 ');

function asString(value: Value): string {
	switch (value.type) {
		case 'string': return value.value;
		case 'bytestring': return escapeBytes(value.value);
		case 'boolean': return value.value ? 'TRUE' : 'FALSE';
		case 'icon': return value.value.join(', ');
		default: return String(value.value);
	}
}

// g_themed_icon_update_names
function themedIconNames(initial: string[], fallbacks: boolean): string[] {
	let names: string[] = [];
	for (const init of initial) {
		const symbolic = init.endsWith('-symbolic');
		const name = symbolic ? init.slice(0, -9) : init;
		if (names.includes(name)) continue;
		names.unshift(symbolic ? init : name);
		if (fallbacks) {
			let last = name;
			let dash;
			while ((dash = last.lastIndexOf('-')) >= 0) {
				last = last.slice(0, dash);
				const fallback = symbolic ? last + '-symbolic' : last;
				if (names.includes(fallback)) break;
				names.unshift(fallback);
			}
		}
	}
	const variants: string[] = [];
	for (const name of names) {
		const variant = name.endsWith('-symbolic') ? name.slice(0, -9) : name + '-symbolic';
		if (names.includes(variant) || variants.includes(variant)) continue;
		variants.unshift(variant);
	}
	names = names.reverse();
	return [...names, ...variants];
}

// gutils.c load_user_special_dirs and g_get_user_special_dir
async function specialDirs(sys: XdgSys, home: string): Promise<Map<string, string>> {
	const dirs = new Map<string, string>();
	const config = sys.env.XDG_CONFIG_HOME ? sys.env.XDG_CONFIG_HOME : buildFilename(home, '.config');
	let text = '';
	try { text = decoder.decode(await sys.readFile(buildFilename(config, 'user-dirs.dirs'))); } catch { /* none */ }
	const keys = ['DESKTOP', 'DOCUMENTS', 'DOWNLOAD', 'MUSIC', 'PICTURES', 'PUBLICSHARE', 'TEMPLATES', 'VIDEOS'];
	for (const line of text ? text.split('\n') : []) {
		let p = line.replace(/^[ \t]*/, '');
		const key = keys.find(k => p.startsWith('XDG_' + k + '_DIR'));
		if (!key) continue;
		p = p.slice(('XDG_' + key + '_DIR').length).replace(/^[ \t]*/, '');
		if (p[0] !== '=') continue;
		p = p.slice(1).replace(/^[ \t]*/, '');
		if (p[0] !== '"') continue;
		p = p.slice(1);
		let relative = false;
		if (p.startsWith('$HOME')) { p = p.slice(5); relative = true; }
		else if (p[0] !== '/') continue;
		const close = p.lastIndexOf('"');
		if (close < 0) continue;
		let d = p.slice(0, close);
		if (d.endsWith('/')) d = d.slice(0, -1);
		dirs.set(key, relative ? buildFilename(home, d) : d);
	}
	if (!dirs.has('DESKTOP')) dirs.set('DESKTOP', buildFilename(home, 'Desktop'));
	return dirs;
}

// glocalfileinfo.c get_icon_name and get_icon
async function fileIcon(sys: XdgSys, db: MimeDatabase, path: string, type: string, symbolic: boolean): Promise<string[]> {
	const home = sys.env.HOME || '/';
	const dirs = await specialDirs(sys, home);
	const special: [string | undefined, string, boolean][] = [
		[home, 'user-home', false], [dirs.get('DESKTOP'), 'user-desktop', false],
		[dirs.get('DOCUMENTS'), 'folder-documents', true], [dirs.get('DOWNLOAD'), 'folder-download', true],
		[dirs.get('MUSIC'), 'folder-music', true], [dirs.get('PICTURES'), 'folder-pictures', true],
		[dirs.get('PUBLICSHARE'), 'folder-publicshare', true], [dirs.get('TEMPLATES'), 'folder-templates', true],
		[dirs.get('VIDEOS'), 'folder-videos', true],
	];
	for (const [dir, name, fallbacks] of special)
		if (dir !== undefined && dir === path) return themedIconNames([symbolic ? name + '-symbolic' : name], fallbacks);
	return themedIconNames(db.iconNames(type, symbolic), false);
}

const strerror: Record<string, string> = {
	ENOENT: 'No such file or directory', ENOTDIR: 'Not a directory', ELOOP: 'Too many levels of symbolic links',
	ENAMETOOLONG: 'File name too long', EIO: 'Input/output error', EACCES: 'Permission denied',
};

// ENOENT or ENOTDIR for a path lstat did not find: ENOTDIR when a leading
// component exists and is not a directory
async function missingError(sys: XdgSys, path: string): Promise<string> {
	const parts = path.split('/').filter(Boolean);
	for (let i = 1; i < parts.length; i++) {
		const stat = await sys.stat('/' + parts.slice(0, i).join('/')).catch(() => null);
		if (stat === null) return 'ENOENT';
		if (stat.kind !== 'directory') return 'ENOTDIR';
	}
	return 'ENOENT';
}

type InfoResult = {attributes: Map<string, Value>} | {error: string};

// g_local_file_query_info and _g_local_file_info_get
async function localFileInfo(sys: XdgSys, path: string, matcher: Matcher, nofollow: boolean, db: () => Promise<MimeDatabase>): Promise<InfoResult> {
	const info = new Map<string, Value>();
	const set = (name: string, value: Value) => { if (matcher.matches(name)) info.set(name, value); };
	const basename = pathBasename(path);
	const dirname = pathDirname(path);

	// _g_local_file_info_get_parent_info
	let parentWritable = false, parentSticky = false, parentOwner = -1;
	if (matcher.matches('access::can-rename') || matcher.matches('access::can-delete')) {
		parentWritable = await sys.access(dirname, 'w');
		const parent = await sys.stat(dirname).catch(() => null);
		if (parent) {
			parentSticky = (parent.mode & 0o1000) !== 0;
			parentOwner = parent.uid;
		}
	}

	// _g_local_file_info_get_nostat
	set('standard::name', {type: 'bytestring', value: basename});
	set('standard::display-name', {type: 'string', value: basename});
	set('standard::edit-name', {type: 'string', value: basename});
	set('standard::copy-name', {type: 'string', value: basename});
	if (matcher.empty) return {attributes: info};

	let stat: XdgStat | null;
	let statOk = true;
	try {
		stat = await sys.lstat(path);
	} catch (error) {
		const code = (error as {code?: string}).code ?? 'EIO';
		// permission denied (SELinux) still gives the other attributes
		if (code !== 'EACCES') return {error: 'Error when getting information for file \u201c' + path + '\u201d: ' + (strerror[code] ?? code)};
		stat = null;
		statOk = false;
	}
	if (statOk && stat === null) {
		const code = await missingError(sys, path);
		return {error: 'Error when getting information for file \u201c' + path + '\u201d: ' + strerror[code]};
	}
	const isSymlink = statOk && stat!.kind === 'symlink';
	const linkTarget = isSymlink ? stat!.target ?? await sys.readlink(path) : null;
	let broken = false;
	set('standard::is-symlink', {type: 'boolean', value: isSymlink});
	if (isSymlink && !nofollow) {
		const target = await sys.stat(path).catch(() => null);
		if (target) stat = target;
		else broken = true;
	}

	// set_info_from_stat
	if (statOk && stat) {
		const fmt = stat.mode & 0o170000;
		const fileType = fmt === 0o100000 ? 1 : fmt === 0o040000 ? 2 : fmt === 0o120000 ? 3 : [0o020000, 0o060000, 0o010000, 0o140000].includes(fmt) ? 4 : 0;
		set('standard::type', {type: 'uint32', value: fileType});
		set('standard::size', {type: 'uint64', value: stat.size});
		set('unix::nlink', {type: 'uint32', value: stat.nlink});
		set('unix::inode', {type: 'uint64', value: stat.ino});
		set('unix::uid', {type: 'uint32', value: stat.uid});
		set('unix::gid', {type: 'uint32', value: stat.gid});
		set('unix::mode', {type: 'uint32', value: stat.mode});
		if (stat.mtime !== null) {
			set('time::modified', {type: 'uint64', value: stat.mtime});
			set('time::modified-usec', {type: 'uint32', value: Math.floor(stat.mtimeNsec / 1000)});
			set('time::modified-nsec', {type: 'uint32', value: stat.mtimeNsec});
			set('etag::value', {type: 'string', value: stat.mtime + ':' + Math.floor(stat.mtimeNsec / 1000) + ':' + stat.mtimeNsec});
		}
		if (stat.atime !== null) {
			set('time::access', {type: 'uint64', value: stat.atime});
			set('time::access-usec', {type: 'uint32', value: Math.floor(stat.atimeNsec / 1000)});
			set('time::access-nsec', {type: 'uint32', value: stat.atimeNsec});
		}
		if (stat.ctime !== null) {
			set('time::changed', {type: 'uint64', value: stat.ctime});
			set('time::changed-usec', {type: 'uint32', value: Math.floor(stat.ctimeNsec / 1000)});
			set('time::changed-nsec', {type: 'uint32', value: stat.ctimeNsec});
		}
	}

	if (matcher.matches('standard::is-hidden')) {
		let hidden = basename.startsWith('.');
		if (!hidden) {
			try {
				const lines = decoder.decode(await sys.readFile(buildFilename(dirname, '.hidden'))).split('\n');
				hidden = lines.includes(basename);
			} catch { /* no .hidden */ }
		}
		set('standard::is-hidden', {type: 'boolean', value: hidden});
	}
	set('standard::is-backup', {type: 'boolean', value: basename.endsWith('~') && statOk && !!stat && (stat.mode & 0o170000) === 0o100000});
	if (isSymlink && linkTarget !== null) set('standard::symlink-target', {type: 'bytestring', value: linkTarget});

	const readHead = async (length: number): Promise<Uint8Array | null> => {
		// XdgSys reads whole files; GLib reads only the sniff length
		try { return (await sys.readFile(path)).subarray(0, length); } catch { return null; }
	};
	const statForType = statOk ? stat : null;
	if (matcher.matches('standard::content-type') || matcher.matches('standard::icon') || matcher.matches('standard::symbolic-icon')) {
		const mime = await db();
		const type = await localContentType(mime, basename, statForType, isSymlink, broken, nofollow, false, readHead);
		set('standard::content-type', {type: 'string', value: type});
		if (matcher.matches('standard::icon') || matcher.matches('standard::symbolic-icon')) {
			set('standard::icon', {type: 'icon', value: await fileIcon(sys, mime, path, type, false)});
			set('standard::symbolic-icon', {type: 'icon', value: await fileIcon(sys, mime, path, type, true)});
		}
	}
	if (matcher.matches('standard::fast-content-type'))
		set('standard::fast-content-type', {type: 'string', value: await localContentType(await db(), basename, statForType, isSymlink, broken, nofollow, true, readHead)});

	if (statOk && stat) {
		if (matcher.matches('owner::user')) set('owner::user', {type: 'string', value: await sys.userName(stat.uid) ?? String(stat.uid)});
		if (matcher.matches('owner::group')) set('owner::group', {type: 'string', value: await sys.groupName(stat.gid) ?? String(stat.gid)});
		// get_access_rights
		if (matcher.matches('access::can-read')) set('access::can-read', {type: 'boolean', value: await sys.access(path, 'r')});
		if (matcher.matches('access::can-write')) set('access::can-write', {type: 'boolean', value: await sys.access(path, 'w')});
		if (matcher.matches('access::can-execute')) set('access::can-execute', {type: 'boolean', value: await sys.access(path, 'x')});
		let writable = false;
		if (parentWritable) writable = !parentSticky || sys.uid === stat.uid || sys.uid === parentOwner || sys.uid === 0;
		set('access::can-rename', {type: 'boolean', value: writable});
		set('access::can-delete', {type: 'boolean', value: writable});
	}
	return {attributes: info};
}

function showAttributes(info: Map<string, Value>): string {
	let out = 'attributes:\n';
	for (const name of attributeOrder) {
		const value = info.get(name);
		if (!value) continue;
		out += '  ' + name + ': ' + (value.type === 'icon' ? asString(value) : flatten(asString(value))) + '\n';
	}
	return out;
}

function showInfo(location: Location, info: Map<string, Value>): string {
	let out = '';
	const string = (name: string) => { const v = info.get(name); return v && (v.type === 'string' || v.type === 'bytestring') ? v.value : null; };
	const displayName = string('standard::display-name');
	if (displayName !== null) out += 'display name: ' + flatten(displayName) + '\n';
	const editName = string('standard::edit-name');
	if (editName !== null) out += 'edit name: ' + flatten(editName) + '\n';
	const name = string('standard::name');
	if (name !== null) out += 'name: ' + escapeBytes(name) + '\n';
	const type = info.get('standard::type');
	if (type) out += 'type: ' + (['unknown', 'regular', 'directory', 'symlink', 'special'][type.value as number] ?? 'invalid type') + '\n';
	const size = info.get('standard::size');
	if (size) out += 'size: ' + ' ' + String(size.value) + '\n';
	const hidden = info.get('standard::is-hidden');
	if (hidden && hidden.value === true) out += 'hidden\n';
	out += 'uri: ' + location.uri + '\n';
	if (location.path !== null) out += 'local path: ' + flatten(location.path) + '\n';
	return out + showAttributes(info);
}

// glocalfile.c local_writable_attributes; the guest has no xattr and no
// GVfs metadata, so no writable namespaces
const settable =
	'Settable attributes:\n' +
	' standard::symlink-target (bytestring)\n' +
	' time::access (uint64, Keep with file when moved)\n' +
	' time::access-nsec (uint32, Keep with file when moved)\n' +
	' time::access-usec (uint32, Keep with file when moved)\n' +
	' time::modified (uint64, Copy with file, Keep with file when moved)\n' +
	' time::modified-nsec (uint32, Copy with file, Keep with file when moved)\n' +
	' time::modified-usec (uint32, Copy with file, Keep with file when moved)\n' +
	' unix::gid (uint32, Keep with file when moved)\n' +
	' unix::mode (uint32, Copy with file, Keep with file when moved)\n' +
	' unix::uid (uint32, Keep with file when moved)\n';

// GOptionContext over the entries of gio-tool-info.c, help disabled
interface InfoOptions { writable: boolean; filesystem: boolean; attributes: string | null; nofollow: boolean; rest: string[] }
function parseInfoOptions(argv: string[]): InfoOptions | {error: string} {
	const options: InfoOptions = {writable: false, filesystem: false, attributes: null, nofollow: false, rest: []};
	const flags: Record<string, 'writable' | 'filesystem' | 'nofollow'> = {w: 'writable', f: 'filesystem', n: 'nofollow'};
	const longFlags: Record<string, 'writable' | 'filesystem' | 'nofollow'> = {'query-writable': 'writable', filesystem: 'filesystem', 'nofollow-symlinks': 'nofollow'};
	let stop = false, separator = -1, keepSeparator = false;
	const rest: {arg: string; index: number}[] = [];
	for (let i = 1; i < argv.length; i++) {
		const arg = argv[i];
		if (arg[0] === '-' && arg.length > 1 && !stop) {
			if (arg[1] === '-') {
				const body = arg.slice(2);
				if (body === '') { separator = i; stop = true; continue; }
				const eq = body.indexOf('=');
				const name = eq >= 0 ? body.slice(0, eq) : body;
				if (longFlags[name]) { options[longFlags[name]] = true; continue; }
				if (name === 'attributes') {
					if (eq >= 0) options.attributes = body.slice(eq + 1);
					else if (i + 1 < argv.length) options.attributes = argv[++i];
					else return {error: 'Missing argument for --attributes'};
					continue;
				}
				return {error: 'Unknown option ' + arg};
			}
			let next = i;
			for (const c of arg.slice(1)) {
				if (flags[c]) { options[flags[c]] = true; continue; }
				if (c === 'a') {
					if (next + 1 < argv.length) options.attributes = argv[++next];
					else return {error: 'Missing argument for -a'};
					continue;
				}
				return {error: 'Unknown option ' + arg};
			}
			i = next;
			continue;
		}
		// GOption drops the -- unless an argument after it looks like an
		// option, which then keeps it as a location
		if (separator > 0 && arg[0] === '-') keepSeparator = true;
		rest.push({arg, index: i});
	}
	if (separator > 0 && keepSeparator) rest.push({arg: '--', index: separator});
	options.rest = rest.sort((a, b) => a.index - b.index).map(r => r.arg);
	return options;
}

async function handleInfo(sys: XdgSys, argv: string[], doHelp: boolean): Promise<number> {
	if (doHelp) { await sys.err(infoHelp); return 0; }
	const parsed = parseInfoOptions(argv);
	if ('error' in parsed) { await sys.err('gio: ' + parsed.error + '\n\n' + infoHelp); return 1; }
	if (parsed.rest.length < 1) { await sys.err('gio: No locations given\n\n' + infoHelp); return 1; }
	let database: Promise<MimeDatabase> | null = null;
	const db = () => (database ??= MimeDatabase.load(sys));
	let ok = true;
	for (const arg of parsed.rest) {
		const location = commandLineLocation(arg, sys.cwd);
		if (parsed.writable) {
			if (location.path !== null) await sys.out(settable);
			continue;
		}
		if (location.path === null || parsed.filesystem) {
			await sys.err('gio: ' + location.uri + ': Operation not supported\n');
			ok = false;
			continue;
		}
		const result = await localFileInfo(sys, location.path, new Matcher(parsed.attributes ?? '*'), parsed.nofollow, db);
		if ('error' in result) {
			await sys.err('gio: ' + location.uri + ': ' + result.error + '\n');
			ok = false;
			continue;
		}
		await sys.out(showInfo(location, result.attributes));
	}
	return ok ? 0 : 2;
}

async function handleVersion(sys: XdgSys, argv: string[], doHelp: boolean): Promise<number> {
	if (doHelp || argv.length > 1) {
		let text = '';
		if (!doHelp) text += 'gio: \u201cversion\u201d takes no arguments\n\n';
		text += 'Usage:\n  gio version\n\nPrint version information and exit.\n';
		await sys.err(text);
		return doHelp ? 0 : 2;
	}
	await sys.out(GLIB_VERSION + '\n');
	return 0;
}

// gio-tool.c main; ARGS are the arguments after the program name
export async function gioMain(sys: XdgSys, args: string[]): Promise<number> {
	if (args.length < 1) { await sys.err(usageText()); return 1; }
	let command = args[0];
	const argv = args;
	let doHelp = false;
	if (command === 'help') {
		if (argv.length === 1) { await sys.out(usageText()); return 0; }
		command = argv[1];
		doHelp = true;
	} else if (command === '--help') {
		await sys.out(usageText());
		return 0;
	} else if (command === '--version') command = 'version';
	if (command === 'version') return handleVersion(sys, argv, doHelp);
	if (command === 'info') return handleInfo(sys, argv, doHelp);
	await sys.err(usageText());
	return 1;
}
