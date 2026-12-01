// xfdesktop src/xfdesktop-file-utils.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright(c) 2006,2024 Brian Tarricone, <brian@tarricone.org>
// Copyright(c) 2010-2011 Jannis Pohlmann, <jannis@xfce.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// Partial port: file naming, URI lists, the file manager D-Bus proxies and
// method bodies, and the worker half of the create prompts. Guest MIME
// database drives executable checks and content type icons. File creation
// uses the kernel exclusive-create/copy adapter and captured
// desktop-item editor stdout. The prompt dialog widget is file-utils.view.ts.
import type { BusMatch, BusSignal, DesktopEntry } from '../../vgtk/platform/types.ts';

export interface FileInfo {
	name: string;
	mimeType?: string;
	executable?: boolean;
}

// gthemedicon.c g_themed_icon_update_names with use-default-fallbacks FALSE:
// unique names in order, then the opposite symbolic variant of each.
export function themedIconNames(initNames: readonly string[]): string[] {
	const names: string[] = [];
	for (const initName of initNames) {
		const isSymbolic = initName.endsWith('-symbolic');
		const name = isSymbolic ? initName.slice(0, -9) : initName;
		if (names.includes(name)) continue;
		names.push(isSymbolic ? initName : name);
	}
	const variants: string[] = [];
	for (const name of names) {
		const variant = name.endsWith('-symbolic') ? name.slice(0, -9) : name + '-symbolic';
		if (names.includes(variant) || variants.includes(variant)) continue;
		variants.push(variant);
	}
	return [...names, ...variants];
}

// Shared MIME Info database, read from the guest rather than from the host.
// The two files are the same inputs GLib uses for alias and subclass lookups.
export class ContentTypeHierarchy {
	private readonly aliases = new Map<string, string>();
	private readonly parents = new Map<string, string[]>();
	private readonly icons = new Map<string, string>();
	private readonly genericIcons = new Map<string, string>();

	constructor(aliases = '', subclasses = '', icons = '', genericIcons = '') {
		for (const line of aliases.split(/\r?\n/)) {
			const [alias, canonical] = line.trim().split(/\s+/);
			if (alias && canonical && !alias.startsWith('#')) this.aliases.set(alias, canonical);
		}
		for (const line of subclasses.split(/\r?\n/)) {
			const [child, parent] = line.trim().split(/\s+/);
			if (!child || !parent || child.startsWith('#')) continue;
			const key = this.canonical(child);
			const list = this.parents.get(key) ?? [];
			list.push(this.canonical(parent));
			this.parents.set(key, list);
		}
		// the mime.cache icon lists hold the same pairs, looked up without unaliasing
		this.readIconList(icons, this.icons);
		this.readIconList(genericIcons, this.genericIcons);
	}

	static async load(readFile: (path: string) => Promise<Uint8Array>): Promise<ContentTypeHierarchy> {
		const decoder = new TextDecoder();
		const read = async (name: string) => {
			try { return decoder.decode(await readFile('/usr/share/mime/' + name)); }
			catch { return ''; }
		};
		const [aliases, subclasses] = await Promise.all([read('aliases'), read('subclasses')]);
		return new ContentTypeHierarchy(aliases, subclasses);
	}

	// The icons and generic-icons lists for getIcon, read on their own so
	// load() keeps its two-file contract.
	async loadIcons(readFile: (path: string) => Promise<Uint8Array>): Promise<this> {
		const decoder = new TextDecoder();
		const read = async (name: string) => {
			try { return decoder.decode(await readFile('/usr/share/mime/' + name)); }
			catch { return ''; }
		};
		const [icons, genericIcons] = await Promise.all([read('icons'), read('generic-icons')]);
		this.readIconList(icons, this.icons);
		this.readIconList(genericIcons, this.genericIcons);
		return this;
	}

	// xdgmimeicon.c _xdg_mime_icon_read_from_file: "type:icon" lines. The
	// first entry for a type wins, as bsearch over a sorted list would find
	// one of them; real lists have no duplicates.
	private readIconList(text: string, map: Map<string, string>): void {
		for (const line of text.split('\n')) {
			if (line.startsWith('#')) continue;
			const colon = line.indexOf(':');
			if (colon < 0) continue;
			if (!map.has(line.slice(0, colon))) map.set(line.slice(0, colon), line.slice(colon + 1));
		}
	}

	// gcontenttype-fdo.c g_content_type_get_generic_icon_name_impl
	getGenericIconName(type: string): string {
		const xdgIconName = this.genericIcons.get(type);
		if (xdgIconName === undefined) {
			const slash = type.indexOf('/');
			return (slash < 0 ? type : type.slice(0, slash)) + '-x-generic';
		}
		return xdgIconName;
	}

	// gcontenttype-fdo.c g_content_type_get_icon_internal (symbolic FALSE),
	// returned as g_themed_icon_get_names of the GThemedIcon it builds.
	getIcon(type: string): string[] {
		const iconNames: string[] = [];
		const xdgIcon = this.icons.get(type);
		if (xdgIcon !== undefined) iconNames.push(xdgIcon);
		iconNames.push(type.replaceAll('/', '-'));
		iconNames.push(this.getGenericIconName(type));
		return themedIconNames(iconNames);
	}

	canonical(type: string): string {
		const seen = new Set<string>();
		while (this.aliases.has(type) && !seen.has(type)) {
			seen.add(type);
			type = this.aliases.get(type)!;
		}
		return type;
	}

	isA(type: string, parent: string): boolean {
		const wanted = this.canonical(parent);
		const pending = [this.canonical(type)];
		const seen = new Set<string>();
		while (pending.length) {
			const child = pending.pop()!;
			if (child === wanted) return true;
			if (seen.has(child)) continue;
			seen.add(child);
			pending.push(...(this.parents.get(child) ?? []));
		}
		return false;
	}
}

export function isDesktopFile(info: FileInfo, canonical: (type: string) => string = type => type): boolean {
	return info.mimeType !== undefined && canonical(info.mimeType) === 'application/x-desktop' && !info.name.endsWith('.directory');
}

export function fileIsExecutable(
	info: FileInfo,
	contentTypeIsA: (type: string, parent: string) => boolean,
	canonical: (type: string) => string = type => type,
): boolean {
	let canExecute = false;
	if (info.executable && info.mimeType) {
		canExecute = contentTypeIsA(info.mimeType, 'application/x-executable')
			|| contentTypeIsA(info.mimeType, 'application/x-shellscript');
	}
	return canExecute || isDesktopFile(info, canonical);
}

// format_time_for_display: local calendar days, not elapsed 24-hour
// intervals. The guest currently runs in C.UTF-8; formatters are the C locale.
export function formatTimeForDisplay(fileTime: number, now = new Date()): string {
	if (fileTime === 0) return 'Unknown';
	const file = new Date(fileTime * 1000);
	if (!Number.isFinite(file.getTime())) return 'Unknown';
	const julian = (d: Date) => {
		const day = new Date(0);
		day.setUTCFullYear(d.getFullYear(), d.getMonth(), d.getDate());
		day.setUTCHours(0, 0, 0, 0);
		return day.getTime() / 86400000;
	};
	const difference = julian(now) - julian(file);
	const pad = (n: number) => String(n).padStart(2, '0');
	const time = [file.getHours(), file.getMinutes(), file.getSeconds()].map(pad).join(':');
	let date: string;
	if (difference === 0) date = 'Today';
	else if (difference === 1) date = 'Yesterday';
	else if (difference > 1 && difference < 7) date = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][file.getDay()];
	else date = pad(file.getMonth() + 1) + '/' + pad(file.getDate()) + '/' + pad(file.getFullYear() % 100);
	return date + ' at ' + time;
}

// Read-only GKeyFile data used by the desktop icon. Keep the raw values
// because GLib validates and unescapes individual values at lookup time.
// Raw byte strings are keyed independently of their UTF-8 representation:
// GLib permits malformed bytes in a group/key name and validates values on
// lookup. A malformed name must not alias a valid U+FFFD name.
const keyFileByteId = (bytes: Uint8Array): string => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
type KeyFilePair = { key: Uint8Array | null; value: Uint8Array };
interface KeyFileGroupData {
	name: Uint8Array | null;
	pairs: KeyFilePair[];
	values: Map<string, Uint8Array>;
}
export class KeyFile extends Map<string, Map<string, string>> {
	readonly source: Uint8Array;
	private readonly groupsByBytes = new Map<string, KeyFileGroupData>();
	private readonly ordered: KeyFileGroupData[] = [];
	private readonly decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	constructor(source: Uint8Array) {
		super();
		this.source = source.slice();
		this.ordered.push({ name: null, pairs: [], values: new Map() });
	}
	private decode(bytes: Uint8Array): string | undefined {
		try { return this.decoder.decode(bytes); } catch { return undefined; }
	}
	topGroup(): KeyFileGroupData { return this.ordered[0]; }
	addGroup(name: Uint8Array): KeyFileGroupData {
		const id = keyFileByteId(name);
		const old = this.groupsByBytes.get(id);
		if (old) return old;
		const group = { name: name.slice(), pairs: [], values: new Map<string, Uint8Array>() };
		this.groupsByBytes.set(id, group);
		this.ordered.push(group);
		const decoded = this.decode(name);
		if (decoded !== undefined) this.set(decoded, new Map());
		return group;
	}
	addPair(group: KeyFileGroupData, key: Uint8Array, value: Uint8Array): void {
		const pair = { key: key.slice(), value: value.slice() };
		group.pairs.push(pair);
		group.values.set(keyFileByteId(key), pair.value);
		const name = this.decode(group.name!), decodedKey = this.decode(key), decodedValue = this.decode(value);
		if (name !== undefined && decodedKey !== undefined) {
			const view = this.get(name)!;
			if (decodedValue === undefined) view.delete(decodedKey);
			else view.set(decodedKey, decodedValue);
		}
	}
	addComment(group: KeyFileGroupData, value: Uint8Array): void {
		group.pairs.push({ key: null, value: value.slice() });
	}
	getRawValue(group: Uint8Array, key: Uint8Array): Uint8Array | undefined {
		return this.groupsByBytes.get(keyFileByteId(group))?.values.get(keyFileByteId(key))?.slice();
	}
	getComment(group: string | null, key: string | null = null): string | undefined {
		const encoder = new TextEncoder();
		let pairs: KeyFilePair[], end: number;
		if (group === null) {
			pairs = this.topGroup().pairs;
			end = pairs.length;
		} else {
			const data = this.groupsByBytes.get(keyFileByteId(encoder.encode(group)));
			if (!data) return undefined;
			if (key === null) {
				// GLib stores group comments at the tail of the previous
				// group's pair list, including for reopened groups.
				pairs = this.ordered[this.ordered.indexOf(data) - 1].pairs;
				end = pairs.length;
			} else {
				pairs = data.pairs;
				const id = keyFileByteId(encoder.encode(key));
				end = pairs.length - 1;
				while (end >= 0 && (pairs[end].key === null || keyFileByteId(pairs[end].key!) !== id)) end--;
				if (end < 0) return undefined;
			}
		}
		let start = end;
		while (start > 0 && pairs[start - 1].key === null) start--;
		if (start === end) return undefined;
		const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
		return pairs.slice(start, end).map(pair => {
			const value = decoder.decode(pair.value);
			return value.startsWith('#') ? value.slice(1) : value;
		}).join('\n');
	}
}

export function parseKeyFile(contents: Uint8Array): KeyFile {
	const groups = new KeyFile(contents);
	const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	const displayDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
	const asciiSpace = (byte: number) => byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32;
	let current = groups.topGroup();
	let first: KeyFileGroupData | undefined;
	for (let start = 0; start < contents.length;) {
		const newline = contents.indexOf(10, start);
		const end = newline < 0 ? contents.length : newline;
		let bytes = contents.subarray(start, end);
		start = end + 1;
		const nul = bytes.indexOf(0);
		if (nul >= 0) bytes = bytes.subarray(0, nul);
		if (bytes.at(-1) === 13) bytes = bytes.subarray(0, -1);
		const raw = bytes;
		let offset = 0;
		while (asciiSpace(bytes[offset])) offset++;
		bytes = bytes.subarray(offset);
		if (!bytes.length || bytes[0] === 35) {
			groups.addComment(current, raw);
			continue;
		}
		const close = bytes.indexOf(93);
		if (bytes[0] === 91 && close >= 1 && bytes.subarray(close + 1).every(byte => byte === 32 || byte === 9)) {
			const name = bytes.subarray(1, close);
			if (!name.length || name.some(byte => byte < 32 || byte === 127 || byte === 91 || byte === 93))
				throw Error('Invalid key file group: ' + displayDecoder.decode(name));
			current = groups.addGroup(name);
			first ??= current;
			continue;
		}
		const equal = bytes.indexOf(61);
		let keyEnd = equal;
		while (keyEnd > 0 && asciiSpace(bytes[keyEnd - 1])) keyEnd--;
		const key = bytes.subarray(0, keyEnd);
		const open = key.indexOf(91);
		const closeKey = key.indexOf(93);
		const base = open < 0 ? key : key.subarray(0, open);
		if (!current.name || equal < 1 || !base.length || base[0] === 32 || base.at(-1) === 32 ||
			(closeKey >= 0 && open < 0) || base.includes(93))
			throw Error('Invalid key file line: ' + displayDecoder.decode(bytes));
		if (open >= 0) {
			if (closeKey !== key.length - 1 || closeKey < open)
				throw Error('Invalid key file locale');
			let locale: string;
			try { locale = decoder.decode(key.subarray(open + 1, closeKey)); }
			catch { throw Error('Invalid key file locale'); }
			if (!/^[\p{L}\p{N}_.@-]*$/u.test(locale)) throw Error('Invalid key file locale');
		}
		let valueStart = equal + 1;
		while (asciiSpace(bytes[valueStart])) valueStart++;
		const value = bytes.subarray(valueStart);
		if (current === first && displayDecoder.decode(key) === 'Encoding' &&
			(value.length !== 5 || displayDecoder.decode(value).toLowerCase() !== 'utf-8'))
			throw Error('Unsupported key file encoding');
		groups.addPair(current, key, value);
	}
	return groups;
}

export async function queryKeyFile(path: string, readFile: (path: string) => Promise<Uint8Array>, signal?: AbortSignal): Promise<KeyFile> {
	signal?.throwIfAborted();
	const contents = await readFile(path);
	signal?.throwIfAborted();
	return parseKeyFile(contents);
}

export function keyFileString(group: Map<string, string> | undefined, key: string): string | undefined {
	const raw = group?.get(key);
	if (raw === undefined) return undefined;
	const escapes: Record<string, string> = { s: ' ', n: '\n', t: '\t', r: '\r', '\\': '\\' };
	let result = '';
	for (let i = 0; i < raw.length; i++) {
		if (raw[i] !== '\\') result += raw[i];
		else if (Object.hasOwn(escapes, raw[++i])) result += escapes[raw[i]];
		else return undefined;
	}
	return result;
}

// g_get_locale_variants orders modifier, territory and codeset masks
// descending (modifier=4, territory=2, codeset=1).
export function keyFileLocaleString(group: Map<string, string> | undefined, key: string, locale: string): string | undefined {
	const variants = new Set<string>();
	preferences: for (const preferred of locale.split(':')) {
		const parts = /^([^_.@]+)(_[^.@]+)?(\.[^@]+)?(@.+)?$/.exec(preferred);
		if (!parts) continue;
		const [, language, territory = '', codeset = '', modifier = ''] = parts;
		const mask = (modifier ? 4 : 0) | (territory ? 2 : 0) | (codeset ? 1 : 0);
		for (let i = mask; i >= 0; i--) {
			if (i & ~mask) continue;
			const candidate = language + (i & 2 ? territory : '') + (i & 1 ? codeset : '') + (i & 4 ? modifier : '');
			if (candidate === 'C') break preferences;
			variants.add(candidate);
		}
	}
	for (const candidate of variants) {
		const value = keyFileString(group, key + '[' + candidate + ']');
		if (value !== undefined) return value;
	}
	return keyFileString(group, key);
}

export async function getDisplayName(
	path: string, info: FileInfo & { displayName?: string },
	readFile: (path: string) => Promise<Uint8Array>, locale: string, language?: string,
): Promise<string> {
	if (isDesktopFile(info)) {
		try {
			const group = (await queryKeyFile(path, readFile)).get('Desktop Entry');
			const name = keyFileLocaleString(group, 'Name', language || locale);
			if (name) return name;
		} catch { /* g_key_file load errors fall back to GFileInfo display name */ }
	}
	return info.displayName ?? info.name;
}

function basename(path: string): string {
	return path.slice(path.lastIndexOf('/') + 1);
}

function parentPath(path: string): string {
	const slash = path.lastIndexOf('/');
	return slash === 0 ? '/' : path.slice(0, slash);
}

function childPath(folder: string, name: string): string {
	return folder.endsWith('/') ? folder + name : folder + '/' + name;
}

export async function nextNewFileName(
	file: string,
	exists: (path: string) => Promise<boolean>,
): Promise<string> {
	const folder = parentPath(file);
	const filename = basename(file);
	let fileNameSize = filename.length;
	let count = 0;
	let newName = filename;
	const dot = filename.lastIndexOf('.');
	const extension = dot <= 0 ? '' : filename.slice(dot);
	fileNameSize -= extension.length;
	while (true) {
		const newFile = childPath(folder, newName);
		if (!await exists(newFile)) return newFile;
		newName = filename.slice(0, fileNameSize) + ' ' + ++count + extension;
	}
}

export function newEmptyFileName(folder: string, exists: (path: string) => Promise<boolean>): Promise<string> {
	return nextNewFileName(childPath(folder, 'New Empty File'), exists);
}

export function fileIconListToFileList(icons: readonly { path: string | null }[]): string[] {
	return icons.flatMap(icon => icon.path ? [icon.path] : []);
}

// g_canonicalize_filename preserves exactly two leading slashes on Unix.
function canonicalAbsolutePath(path: string): string {
	const root = path.startsWith('//') && !path.startsWith('///') ? '//' : '/';
	const components: string[] = [];
	for (const part of path.split('/')) {
		if (part === '..') components.pop();
		else if (part && part !== '.') components.push(part);
	}
	return root + components.join('/');
}

// GLocalFile accepts local file paths, including a valid URI hostname.
// Invalid escaped slashes, NUL and non-UTF-8 paths cannot be passed to the
// guest's string-only filesystem interface.
export function localFilePath(uri: string): string | undefined {
	if (!/^file:/i.test(uri)) return undefined;
	let path = uri.slice(5).split(/[?#]/, 1)[0];
	if (path.startsWith('//')) {
		const slash = path.indexOf('/', 2);
		if (slash < 0) return undefined;
		const hostname = path.slice(2, slash);
		if (hostname && !/^[a-z0-9.-]+$/i.test(hostname)) return undefined;
		path = path.slice(slash);
	}
	if (!path.startsWith('/') || /%2f|%00/i.test(path)) return undefined;
	try { return canonicalAbsolutePath(decodeURIComponent(path)); }
	catch { return undefined; }
}

export function fileListFromString(value: string): string[] {
	// g_uri_list_extract_uris tests comments before stripping ASCII whitespace,
	// and skips to the next LF after reading up to CR.
	return value.split('\n').filter(line => !line.startsWith('#'))
		.map(line => line.split('\r', 1)[0].replace(/^[ \t\v\f]+|[ \t\v\f]+$/g, ''))
		.filter(Boolean).map(uri => localFilePath(uri) ?? uri);
}

export function fileUri(file: string): string {
	if (!file.startsWith('/')) {
		const local = localFilePath(file);
		if (local !== undefined) return fileUri(local);
		// GFile made from an unsupported URI still preserves that URI.
		return file;
	}
	// GLib's G_URI_RESERVED_CHARS_ALLOWED_IN_PATH excludes ';' here.
	const allowed = /%24|%26|%2B|%2C|%3D|%3A|%40/g;
	return 'file://' + canonicalAbsolutePath(file).split('/').map(part =>
		encodeURIComponent(part).replace(allowed, escape => String.fromCharCode(parseInt(escape.slice(1), 16)))).join('/');
}

export function fileListToString(files: readonly string[], prefix = '', formatForText = false): string {
	return prefix + files.map(file => {
		if (!formatForText) return fileUri(file);
		const local = file.startsWith('/') ? canonicalAbsolutePath(file) : localFilePath(file);
		return local === undefined ? file : /[\x00-\x1f\x7f]/.test(local) ? fileUri(local) : local;
	}).join('\n');
}

export function fileListToUriArray(files: readonly string[]): string[] {
	return files.map(fileUri);
}

// Structural subset of the documented vgtk Bus service. subscribe is
// optional so a bare call recorder still constructs the proxies.
interface Bus {
	call(destination: string, path: string, interfaceName: string, method: string, signature: string, args: unknown[]): Promise<unknown[]>;
	subscribe?(match: BusMatch, callback: (signal: BusSignal) => void): () => void;
}

interface Launcher {
	spawn(argv: string[]): Promise<number>;
	launch?(entry: DesktopEntry, options?: { files?: string[]; uris?: string[] }): Promise<void>;
}

const FILE_MANAGER = 'org.xfce.FileManager';
const FILE_MANAGER_PATH = '/org/xfce/FileManager';
const TRASH = 'org.xfce.Trash';
const FDO_FILE_MANAGER = 'org.freedesktop.FileManager1';
const FDO_FILE_MANAGER_PATH = '/org/freedesktop/FileManager1';
const DBUS = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';
const DBUS_PROPERTIES = DBUS + '.Properties';
const DBUS_START_REPLY_SUCCESS = 1;
const DBUS_START_REPLY_ALREADY_RUNNING = 2;
const dbusErrorName = (error: unknown) => error instanceof Error ? error.name : undefined;

type ProxyInterface = typeof FILE_MANAGER | typeof TRASH | typeof FDO_FILE_MANAGER;

// gdbus-codegen *_proxy_new_finish returns NULL on any init error.
class ProxyInitError extends Error {}

// gio/gdbusproxy.c (GLib 2.86), as constructed by the gdbus-codegen
// xfdesktop_*_proxy_new functions with G_DBUS_PROXY_FLAGS_NONE on the
// session bus. Kept: every message the proxy puts on the wire and the choice
// of call destination (the unique owner when known, else the well-known name
// so the bus may auto-start the service). The PropertiesChanged and
// per-object signal subscriptions of async_initable_init_first are left
// out: xfdesktop connects no proxy signals and these interfaces declare no
// properties, so they only add AddMatch rules.
export class XfdesktopDBusProxy {
	nameOwner: string | null = null;
	private nameOwnerChangedSubscription?: () => void;
	private getAllGeneration = 0;

	constructor(private readonly connection: Bus, readonly name: string, readonly objectPath: string, readonly interfaceName: string) {}

	// gdbusproxy.c async_initable_init_first: NameOwnerChanged with arg0 = name.
	// The vgtk match has no arg0 key, so the name is compared on delivery.
	private initFirst(): void {
		this.nameOwnerChangedSubscription = this.connection.subscribe?.(
			{ sender: DBUS, path: DBUS_PATH, interfaceName: DBUS, member: 'NameOwnerChanged' },
			signal => { if (signal.args[0] === this.name) this.onNameOwnerChanged(signal.args); });
	}

	// gdbusproxy.c on_name_owner_changed
	private onNameOwnerChanged(parameters: unknown[]): void {
		// cancels a GetAll still loading for an earlier owner
		const generation = ++this.getAllGeneration;
		const newOwner = String(parameters[2] ?? '');
		if (newOwner.length === 0) {
			this.nameOwner = null;
			return;
		}
		if (newOwner === this.nameOwner) return;
		const done = () => {
			// on_name_owner_changed_get_all_cb: a cancelled load does not notify
			if (generation === this.getAllGeneration) this.nameOwner = newOwner;
		};
		this.connection.call(newOwner, this.objectPath, DBUS_PROPERTIES, 'GetAll', 's', [this.interfaceName]).then(done, done);
	}

	// gdbusproxy.c async_init_data_set_name_owner
	private async setNameOwner(nameOwner: string | null): Promise<void> {
		if (nameOwner !== null) this.nameOwner = nameOwner;
		// G_DBUS_PROXY_FLAGS_DO_NOT_LOAD_PROPERTIES is not set; an unowned
		// well-known name loads nothing.
		if (nameOwner === null) return;
		// async_init_get_all_cb ignores every GetAll error
		try { await this.connection.call(nameOwner, this.objectPath, DBUS_PROPERTIES, 'GetAll', 's', [this.interfaceName]); }
		catch { /* the object may have no properties or deny them */ }
	}

	// gdbusproxy.c async_init_call_get_name_owner and async_init_get_name_owner_cb
	private async callGetNameOwner(): Promise<void> {
		let result: unknown[];
		try {
			result = await this.connection.call(DBUS, DBUS_PATH, DBUS, 'GetNameOwner', 's', [this.name]);
		} catch (error) {
			if (dbusErrorName(error) === DBUS + '.Error.NameHasNoOwner') return this.setNameOwner(null);
			throw new ProxyInitError(error instanceof Error ? error.message : String(error));
		}
		// GDBus rejects a reply that is not (s). dbus-daemon never sends one;
		// a malformed reply from a test double is taken as no owner, so only
		// real D-Bus errors change the proxy result.
		if (result.length !== 1 || typeof result[0] !== 'string') return this.setNameOwner(null);
		return this.setNameOwner(result[0]);
	}

	// gdbusproxy.c async_init_call_start_service_by_name and
	// async_init_start_service_by_name_cb
	private async callStartServiceByName(): Promise<void> {
		let result: unknown[] | undefined;
		try {
			result = await this.connection.call(DBUS, DBUS_PATH, DBUS, 'StartServiceByName', 'su', [this.name, 0]);
		} catch (error) {
			// ServiceUnknown and a masked systemd unit still mean an owner
			// may appear later, so GLib goes on to GetNameOwner.
			const remoteError = dbusErrorName(error);
			if (remoteError !== DBUS + '.Error.ServiceUnknown' && remoteError !== 'org.freedesktop.systemd1.Masked') {
				throw new ProxyInitError('Error calling StartServiceByName for ' + this.name + ': ' + (error instanceof Error ? error.message : String(error)));
			}
		}
		// as for GetNameOwner, a reply that is not (u) cannot come from
		// dbus-daemon and is passed over like ServiceUnknown
		if (result !== undefined && result.length === 1 && typeof result[0] === 'number') {
			const startServiceResult = result[0];
			if (startServiceResult !== DBUS_START_REPLY_SUCCESS && startServiceResult !== DBUS_START_REPLY_ALREADY_RUNNING) {
				throw new ProxyInitError('Unexpected reply ' + startServiceResult + ' from StartServiceByName("' + this.name + '") method');
			}
		}
		return this.callGetNameOwner();
	}

	// gdbusproxy.c async_initable_init_async: init_first, then
	// async_initable_init_second_async for a well-known name without
	// DO_NOT_AUTO_START.
	async init(): Promise<void> {
		this.initFirst();
		try { await this.callStartServiceByName(); }
		catch (error) {
			this.dispose();
			throw error;
		}
	}

	// gdbusproxy.c get_destination_for_call and g_dbus_proxy_call_internal
	call(method: string, signature: string, args: unknown[]): Promise<unknown[]> {
		return this.connection.call(this.nameOwner ?? this.name, this.objectPath, this.interfaceName, method, signature, args);
	}

	// g_dbus_proxy_finalize unsubscribes its signal subscriptions.
	dispose(): void {
		this.getAllGeneration++;
		this.nameOwnerChangedSubscription?.();
		this.nameOwnerChangedSubscription = undefined;
	}
}

// gdbus-codegen xfdesktop_<iface>_proxy_new with its _finish in the callback:
// the callback receives NULL when initialization failed.
function proxyNew(connection: Bus, name: string, objectPath: string, interfaceName: string, callback: (proxy: XfdesktopDBusProxy | null) => void): Promise<void> {
	const proxy = new XfdesktopDBusProxy(connection, name, objectPath, interfaceName);
	return proxy.init().then(() => callback(proxy), () => callback(null));
}

function missingService(title: string, primary: string, trash = false): FileOperationError {
	return new FileOperationError(title, primary,
		'This feature requires a ' + (trash ? 'trash' : 'file manager') + ' service to be present (such as the one supplied by Thunar).');
}

export type DragAction = 'move' | 'copy' | 'link';

export class FileOperationError extends Error {
	constructor(readonly title: string, readonly primary: string, readonly secondary: string) {
		super(secondary);
		this.name = 'FileOperationError';
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// GDBus locally expired calls map to G_IO_ERROR_TIMED_OUT, unlike remote
// errors (including a remote org.freedesktop.DBus.Error.NoReply).
export function asyncFileOperationError(error: unknown): FileOperationError | undefined {
	if (error instanceof Error && error.name === 'Error' && /^D-Bus call timed out: /.test(error.message)) return undefined;
	return new FileOperationError('Error', 'The requested operation could not be completed', errorMessage(error));
}

export function templateCreationError(dest: string, template: string | undefined, error: unknown): FileOperationError {
	return new FileOperationError('Create File Error', 'Could not create a new file',
		'Unable to create new file "' + dest + '" from template file "' + basename(template ?? dest) + '": ' + errorMessage(error));
}

export function folderCreationError(dest: string, error: unknown): FileOperationError {
	return new FileOperationError('Create File Error', 'Could not create a new folder',
		'Unable to create new folder "' + basename(dest) + '": ' + errorMessage(error));
}

export async function createFileFromTemplate(
	fs: {
		copy?(from: string, to: string): Promise<void>;
		writeFile?(path: string, bytes: Uint8Array): Promise<void>;
		copyNoReplace?(from: string, to: string): Promise<void>;
		createExclusive?(path: string, bytes?: Uint8Array): Promise<void>;
	},
	dest: string, template?: string,
): Promise<void> {
	try {
		if (template !== undefined) {
			if (!fs.copyNoReplace) throw Error('Guest exclusive copy is unavailable');
			await fs.copyNoReplace(template, dest);
		} else {
			if (!fs.createExclusive) throw Error('Guest exclusive create is unavailable');
			await fs.createExclusive(dest, new Uint8Array());
		}
	} catch (error) { throw templateCreationError(dest, template, error); }
}

export async function createFolder(fs: { mkdir?(path: string): Promise<void>; mkdirExclusive?(path: string): Promise<void> }, dest: string): Promise<void> {
	try {
		if (!fs.mkdirExclusive) throw Error('Guest exclusive mkdir is unavailable');
		await fs.mkdirExclusive(dest);
	}
	catch (error) { throw folderCreationError(dest, error); }
}

// xfdesktop_file_utils_create_desktop_file constructs this argv even when
// the caller does not request a saved-URI callback.
export function desktopItemEditorArguments(
	folder: string, type: 'Application' | 'Link', suggestedName?: string,
	suggestedCommandOrUrl?: string, x11Display?: string,
): string[] {
	const argv = ['xfce-desktop-item-edit'];
	if (x11Display !== undefined) argv.push('--display', x11Display);
	argv.push('--create-new', '--type', type);
	if (suggestedName !== undefined) argv.push('--name', suggestedName);
	if (suggestedCommandOrUrl !== undefined) argv.push(type === 'Application' ? '--command' : '--url', suggestedCommandOrUrl);
	argv.push('--print-saved-uri', fileUri(folder));
	return argv;
}

export async function launchDesktopItemEditor(launcher: Launcher, argv: string[]): Promise<number> {
	try { return await launcher.spawn(argv); }
	catch (error) {
		throw new FileOperationError('Launch Error',
			'Unable to launch "xfce-desktop-item-edit", which is required to create and edit launchers and links on the desktop.',
			errorMessage(error));
	}
}

// GIOErrorEnum values the create-desktop-file callback distinguishes.
export class GIOError extends Error {
	constructor(readonly code: 'G_IO_ERROR_CANCELLED' | 'G_IO_ERROR_NOT_SUPPORTED' | 'G_IO_ERROR_FAILED', message: string) {
		super(message);
		this.name = 'GIOError';
	}
}

export type CreateDesktopFileCallback = (file: string | null, error: Error | null) => void;

// CreateDesktopFileData: the GString output and the caller's callback.
// Its g_input_stream buffer is the capture service's stdout.
interface CreateDesktopFileData {
	signal?: AbortSignal;
	outputString: Uint8Array;
	callback: CreateDesktopFileCallback;
}

// xfdesktop-file-utils.c create_desktop_file_data_free: the AbortSignal
// and buffer are released with the object; nothing else is held.
function createDesktopFileDataFree(cdfdata: CreateDesktopFileData): void {
	cdfdata.outputString = new Uint8Array();
	cdfdata.signal = undefined;
}

// xfdesktop-file-utils.c create_desktop_file_stdout_data_ready. The
// platform returns stdout after EOF, so the 256-byte read loop has already
// appended every chunk: this is the bytes_read == 0 branch over the whole
// GString, or the bytes_read < 0 branch for a read error.
function createDesktopFileStdoutDataReady(cdfdata: CreateDesktopFileData, readError: Error | null): void {
	if (readError !== null) {
		cdfdata.callback(null, readError);
		createDesktopFileDataFree(cdfdata);
		return;
	}
	const bytes = cdfdata.outputString;
	let len = bytes.length;
	// GString str is a C string: g_str_has_suffix sees it up to the first NUL
	const strEnd = () => { const nul = bytes.subarray(0, len).indexOf(0); return nul < 0 ? len : nul; };
	while (strEnd() > 0 && bytes[strEnd() - 1] === 10) {
		len--;
	}

	if (len === 0) {
		cdfdata.callback(null, new GIOError('G_IO_ERROR_CANCELLED', 'User cancelled dialog'));
	} else {
		// g_file_new_for_uri (output_string->str)
		cdfdata.callback(new TextDecoder().decode(bytes.subarray(0, strEnd())), null);
	}

	createDesktopFileDataFree(cdfdata);
}

// xfdesktop-file-utils.c xfdesktop_file_utils_create_desktop_file, from the
// spawn on; desktopItemEditorArguments builds its argv. Without a callback
// the C spawns with no stdout pipe.
export async function createDesktopFile(
	launcher: Pick<import('../../vgtk/platform/types.ts').Launcher, 'spawnCapture'> & Partial<Pick<Launcher, 'spawn'>>,
	argv: string[], signal: AbortSignal | undefined, callback: CreateDesktopFileCallback | null,
): Promise<void> {
	if (callback === null) {
		try { await launcher.spawn?.(argv); }
		catch { /* g_error_free(error) with no callback to report to */ }
		return;
	}
	let result: { stdout: Uint8Array };
	try {
		result = await launcher.spawnCapture(argv, { signal });
	} catch (error) {
		const cancelled = signal?.aborted || (error instanceof Error && error.name === 'AbortError');
		callback(null, cancelled ? new GIOError('G_IO_ERROR_CANCELLED', 'Operation was cancelled')
			: error instanceof Error ? error : Error(String(error)));
		return;
	}
	const cdfdata: CreateDesktopFileData = { signal, outputString: result.stdout, callback };
	// a cancelled read finishes with G_IO_ERROR_CANCELLED, whatever was read
	createDesktopFileStdoutDataReady(cdfdata, signal?.aborted ? new GIOError('G_IO_ERROR_CANCELLED', 'Operation was cancelled') : null);
}

// xfdesktop-file-icon-manager.c desktop_file_created error branch folded in
// for the worker's current caller: cancellation and NOT_SUPPORTED are
// silent, any other error is the "Launch Error" dialog.
export async function captureDesktopItemEditor(launcher: Pick<import('../../vgtk/platform/types.ts').Launcher, 'spawnCapture'>, argv: string[], signal?: AbortSignal): Promise<string | undefined> {
	let file: string | null = null;
	let failure: Error | null = null;
	await createDesktopFile(launcher, argv, signal, (created, error) => { file = created; failure = error; });
	if (failure !== null) {
		const error: Error = failure;
		const code = error as { code?: string; gioName?: string };
		if (code.code === 'G_IO_ERROR_CANCELLED' || code.code === 'G_IO_ERROR_NOT_SUPPORTED'
			|| code.gioName === 'G_IO_ERROR_CANCELLED' || code.gioName === 'G_IO_ERROR_NOT_SUPPORTED' || code.code === 'ENOTSUP') return undefined;
		throw new FileOperationError('Launch Error',
			'Unable to launch "xfce-desktop-item-edit", which is required to create and edit launchers and links on the desktop.',
			errorMessage(error));
	}
	return file ?? undefined;
}

export function unsupportedBulkRename(): FileOperationError {
	// The frozen wasm build has -Dthunarx=disabled: peek_thunar_proxy is NULL.
	return new FileOperationError('Rename Error', 'The files could not be renamed',
		'This feature requires a file manager service to be present (such as the one supplied by Thunar).');
}

// gmarkup.c g_markup_escape_text, as used by g_markup_printf_escaped for %s
// (C0 controls other than tab, LF and CR become numeric references).
export function markupEscapeText(text: string): string {
	let result = '';
	for (const char of text) {
		const code = char.codePointAt(0)!;
		if (char === '&') result += '&amp;';
		else if (char === '<') result += '&lt;';
		else if (char === '>') result += '&gt;';
		else if (char === '\'') result += '&apos;';
		else if (char === '"') result += '&quot;';
		else if ((code >= 0x1 && code <= 0x8) || (code >= 0xb && code <= 0xc) || (code >= 0xe && code <= 0x1f) || (code >= 0x7f && code <= 0x84) || (code >= 0x86 && code <= 0x9f)) {
			result += '&#x' + code.toString(16) + ';';
		} else result += char;
	}
	return result;
}

// GFile helpers for the path-or-URI strings the port uses as GFile.
function fileGetPath(file: string): string | null {
	if (file.startsWith('/')) return canonicalAbsolutePath(file);
	return localFilePath(file) ?? null;
}

// g_file_query_exists, g_file_query_info(STANDARD_ICON) and the
// gtk_dialog_run of show_editable_file_create_dialog, which runs in the view.
export interface EditableFileCreateDialogRequest {
	title: string;
	// GThemedIcon names, in lookup order
	icon: string[];
	prompt: string;
	prefill: string;
	// parent GtkWindow: the desktop window of this monitor
	parent?: string;
	errorPrimaryText: string;
}

export interface FileCreatePromptHost {
	exists(path: string): Promise<boolean>;
	stat(path: string): Promise<{ directory?: boolean; mimeType?: string }>;
	contentTypes: Pick<ContentTypeHierarchy, 'getIcon'>;
	showEditableFileCreateDialog(request: EditableFileCreateDialogRequest): Promise<string | null>;
}

// glocalfileinfo.c get_icon for an ordinary file or directory: the content
// type icon. A file whose type cannot be determined is application/octet-stream.
async function queryStandardIcon(host: FileCreatePromptHost, file: string): Promise<string[] | null> {
	let info: { directory?: boolean; mimeType?: string };
	try { info = await host.stat(file); }
	catch { return null; }
	return host.contentTypes.getIcon(info.directory ? 'inode/directory' : info.mimeType ?? 'application/octet-stream');
}

// xfdesktop-file-utils.c xfdesktop_file_utils_prompt_for_template_file_name
export async function promptForTemplateFileName(parentFolder: string, templateFile: string | null, parent: string | undefined, host: FileCreatePromptHost): Promise<string | null> {
	let icon: string[] | null = null;
	if (templateFile !== null) {
		icon = await queryStandardIcon(host, templateFile);
	}

	if (icon === null) {
		icon = host.contentTypes.getIcon('text/plain');
	}

	let name: string;
	if (templateFile !== null) {
		name = basename(templateFile);
		const newFile = canonicalAbsolutePath(childPath(parentFolder, name));
		const nextNewFile = await nextNewFileName(newFile, host.exists);
		name = basename(nextNewFile);
	} else {
		const newFile = await newEmptyFileName(parentFolder, host.exists);
		name = basename(newFile);
	}

	const title = 'Create Document from template "' + name + '"';
	const filename = await host.showEditableFileCreateDialog({
		title, icon, prompt: 'Enter the name:', prefill: name, parent, errorPrimaryText: 'Could not create a new file',
	});

	if (filename !== null) {
		// g_file_get_child resolves "." and ".." against the folder
		return canonicalAbsolutePath(childPath(parentFolder, filename));
	}
	return null;
}

// xfdesktop-file-utils.c xfdesktop_file_utils_prompt_for_new_folder_name
export async function promptForNewFolderName(parentFolder: string, parent: string | undefined, host: FileCreatePromptHost): Promise<string | null> {
	const icon = host.contentTypes.getIcon('inode/directory');

	const newFolder = canonicalAbsolutePath(childPath(parentFolder, 'New Folder'));
	const nextNewFolder = await nextNewFileName(newFolder, host.exists);
	const prefill = basename(nextNewFolder);

	const folderName = await host.showEditableFileCreateDialog({
		title: 'Create New Folder', icon, prompt: 'Enter the name:', prefill, parent, errorPrimaryText: 'Could not create a new folder',
	});

	if (folderName !== null) {
		return canonicalAbsolutePath(childPath(parentFolder, folderName));
	}
	return null;
}

// GtkImage from a GThemedIcon at GTK_ICON_SIZE_DIALOG: the first name the
// icon theme resolves. GTK 3 searches each theme of the chain for all names
// before its parent theme; the guest lookup resolves one name through the
// whole chain, so a name only in an inherited theme can win early.
export async function resolveThemedIcon(icons: { lookup(name: string, size: number, scale?: number): Promise<{ url: string } | undefined> }, names: readonly string[], size = 48, scale = 1): Promise<string | undefined> {
	for (const name of names) {
		const icon = await icons.lookup(name, size, scale).catch(() => undefined);
		if (icon) return icon.url;
	}
	return undefined;
}

export interface XfdesktopFileUtilsOptions {
	// chdir(2) succeeds only for an existing directory; g_find_program_in_path
	// and helpers.rc for xfce_execute_preferred_application
	fs?: { stat(path: string): Promise<{ directory: boolean; executable?: boolean }>; readFile?(path: string): Promise<Uint8Array> };
	// the process environment (PATH, HOME, XDG_CONFIG_HOME)
	env?: Readonly<Record<string, string>>;
	// getcwd(3) of the xfdesktop process; undefined makes getcwd fail
	workingDirectory?: string;
	// xfce_message_dialog for the per-URI failures of
	// xfdesktop_file_utils_open_folders_fallback(report_errors = TRUE)
	reportError?: (error: FileOperationError) => void;
}

export class XfdesktopFileUtils {
	// xfdesktop-file-utils.c statics dbus_ref_cnt, dbus_gconn and the proxies
	private dbusRefCnt = 0;
	private dbusGconn: Bus | null = null;
	private dbusTrashProxy: XfdesktopDBusProxy | null = null;
	private dbusFilemanagerProxy: XfdesktopDBusProxy | null = null;
	private dbusFilemanagerFdoProxy: XfdesktopDBusProxy | null = null;
	// without HAVE_THUNARX dbus_thunar_proxy stays NULL
	private readonly dbusThunarProxy: XfdesktopDBusProxy | null = null;
	private initializing: Promise<void> = Promise.resolve();
	private processWorkingDirectory?: string;

	constructor(
		private readonly bus: Bus,
		private readonly launcher: Launcher,
		private readonly displayName: string,
		private readonly cursor?: (monitorId: string, busy: boolean) => void,
		private readonly options: XfdesktopFileUtilsOptions = {},
	) {
		this.processWorkingDirectory = options.workingDirectory;
	}

	// gtk_get_current_event_time printed with "_TIME%d"
	private startupId(eventTime: number): string {
		return '_TIME' + (Math.trunc(eventTime) | 0);
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_set_window_cursor. The view
	// drops the cursor of a monitor that has no realized window. Only
	// GDK_WATCH is used, which the seam carries as busy = true.
	setWindowCursor(window: string | undefined, cursorType: 'watch'): void {
		if (window === undefined || !this.cursor || cursorType !== 'watch') return;
		this.cursor(window, true);
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_unset_window_cursor
	private unsetWindowCursor(window: string | undefined): void {
		if (window !== undefined) {
			this.cursor?.(window, false);
		}
	}

	// GDK_WATCH is set around dispatch only, not for the remote call's
	// lifetime. Unset it even if the transport throws synchronously.
	private dispatch(parent: string | undefined, call: () => Promise<unknown[]>): Promise<unknown[]> {
		this.setWindowCursor(parent, 'watch');
		try { return call(); }
		finally { this.unsetWindowCursor(parent); }
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_change_working_directory
	private async changeWorkingDirectory(newDirectory: string): Promise<string | null> {
		if (!newDirectory) return null;

		let oldDirectory: string | null = this.processWorkingDirectory ?? null;

		try {
			const info = await this.options.fs?.stat(newDirectory);
			if (!info?.directory) throw Error('Not a directory');
			this.processWorkingDirectory = newDirectory;
		} catch {
			oldDirectory = null;
		}

		return oldDirectory;
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_app_info_launch. A spawned
	// GDesktopAppInfo without Path= inherits the process directory, which
	// the guest launcher takes as the entry's pathDirectory.
	async appInfoLaunch(appInfo: DesktopEntry, workingDirectory: string | null, files: readonly string[]): Promise<boolean> {
		let result = false;
		let newPath: string | null = null;
		let oldPath: string | null = null;

		if (!files.length || !this.launcher.launch) return false;

		if (workingDirectory !== null) {
			newPath = fileGetPath(workingDirectory);
			if (newPath) {
				oldPath = await this.changeWorkingDirectory(newPath);
				newPath = null;
			}
		}

		let error: unknown;
		try {
			const paths = files.flatMap(file => { const path = fileGetPath(file); return path === null ? [] : [path]; });
			await this.launcher.launch({ ...appInfo, pathDirectory: appInfo.pathDirectory ?? this.processWorkingDirectory }, { files: paths, uris: fileListToUriArray(files) });
			result = true;
		} catch (launchError) {
			error = launchError;
		}

		if (oldPath) {
			newPath = await this.changeWorkingDirectory(oldPath);
		}

		if (error !== undefined) throw error;
		return result;
	}

	// xfdesktop-file-utils.c report_open_folders_error
	private reportOpenFoldersError(error: unknown): FileOperationError {
		return new FileOperationError('Launch Error', 'The folder could not be opened', errorMessage(error));
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_open_folders_fallback.
	// Without an options.reportError sink the first failure is thrown, so a
	// caller that awaits gets one dialog.
	// glib gutils.c g_find_program_in_path, over the guest file system
	private async findProgramInPath(program: string): Promise<string | null> {
		const fs = this.options.fs;
		if (!fs) return null;
		if (program.includes('/')) {
			try { const info = await fs.stat(program); return !info.directory && info.executable !== false ? program : null; } catch { return null; }
		}
		for (const dir of (this.options.env?.PATH ?? '/bin:/usr/bin:.').split(':')) {
			const path = (dir || '.').replace(/\/$/, '') + '/' + program;
			try {
				const info = await fs.stat(path);
				if (!info.directory && info.executable !== false) return path;
			} catch { /* absent */ }
		}
		return null;
	}

	// libxfce4ui xfce-execute.c find_fallback_application_from_rc_file
	private async findFallbackApplicationFromRcFile(category: string): Promise<string | null> {
		const env = this.options.env ?? {};
		const cfg = (env.XDG_CONFIG_HOME || (env.HOME || '/') .replace(/\/$/, '') + '/.config') + '/xfce4/helpers.rc';
		let contents: string;
		try { contents = new TextDecoder().decode(await this.options.fs!.readFile!(cfg)); } catch { return null; }
		// g_key_file over "[Default]\n" + contents, the first group's key
		let group = 'Default';
		for (const raw of ('[Default]\n' + contents).split('\n')) {
			const line = raw.trim();
			const header = /^\[(.*)\]$/.exec(line);
			if (header) { group = header[1]; continue; }
			const eq = line.indexOf('=');
			if (group === 'Default' && eq > 0 && line.slice(0, eq).trim() === category) return this.findProgramInPath(line.slice(eq + 1).trim());
		}
		return null;
	}

	// libxfce4ui xfce-execute.c xfce_execute_preferred_application (category,
	// parameter, working_directory NULL, envp NULL). The xdg-mime query
	// fallback (find_fallback_application_from_xdg_mime) is not translated:
	// the guest always has xfce4-mime-helper.
	private async executePreferredApplication(category: string, parameter: string | null): Promise<void> {
		const argv: string[] = [];
		const helper = this.options.fs ? await this.findProgramInPath('xfce4-mime-helper') : '/usr/bin/xfce4-mime-helper';
		if (helper !== null) {
			argv.push(helper, '--launch', category);
		} else {
			const path = this.options.fs?.readFile ? await this.findFallbackApplicationFromRcFile(category) : null;
			if (path === null) throw Object.assign(Error('Could not find fallback ' + category + ' application'), { domain: 'g-exec-error-quark', code: 0 });
			argv.push(path);
		}
		if (parameter !== null) argv.push(parameter);
		await this.launcher.spawn(argv);
	}

	private async openFoldersFallback(uris: string[], reportErrors: boolean): Promise<boolean> {
		let succeeded = true;
		let firstError: unknown;
		for (const uri of uris) {
			try {
				// xfce_execute_preferred_application ("FileManager", uri, NULL, NULL):
				// the wasm build spawns /usr/bin/xfce4-mime-helper --launch
				// FileManager <uri>, which starts Thunar; xfce-open went to the
				// page's own launcher instead.
				await this.executePreferredApplication('FileManager', uri);
			} catch (error) {
				if (reportErrors) {
					if (this.options.reportError) this.options.reportError(this.reportOpenFoldersError(error));
					else if (firstError === undefined) firstError = error;
				}
				succeeded = false;
			}
		}
		if (firstError !== undefined) throw this.reportOpenFoldersError(firstError);
		return succeeded;
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_open_folders and show_folders_finished
	async openFolders(files: readonly string[], eventTime: number): Promise<void> {
		if (!files.length) return;
		const uris = fileListToUriArray(files);
		if (!uris.length) return;

		const filemanFdoProxy = this.peekFilemanagerFdoProxy();
		if (filemanFdoProxy !== null) {
			const startupId = this.startupId(eventTime);
			try {
				await filemanFdoProxy.call('ShowFolders', 'ass', [uris, startupId]);
			} catch (error) {
				if (!await this.openFoldersFallback(uris, false)) {
					throw this.reportOpenFoldersError(error);
				}
			}
		} else {
			await this.openFoldersFallback(uris, true);
		}
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_async_handle_error
	private async asyncHandleError(result: Promise<unknown[]>): Promise<void> {
		try { await result; }
		catch (error) {
			const dialog = asyncFileOperationError(error);
			if (dialog) throw dialog;
		}
	}

	// xfdesktop-file-utils.c rename_cb, bulk_rename_cb, unlink_files_cb,
	// trash_files_cb, empty_trash_cb, show_properties_fdo_cb,
	// show_properties_cb, launch_cb and display_chooser_cb: each finishes its
	// call and hands any error to xfdesktop_file_utils_async_handle_error.
	private finishFileOperation(result: Promise<unknown[]>): Promise<void> {
		return this.asyncHandleError(result);
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_rename_file
	async renameFile(file: string, eventTime: number, parent?: string): Promise<void> {
		const filemanProxy = this.peekFilemanagerProxy();
		if (filemanProxy) {
			const uri = fileUri(file);
			const displayName = this.displayName;
			const startupId = this.startupId(eventTime);
			const call = this.dispatch(parent, () => filemanProxy.call('RenameFile', 'sss', [uri, displayName, startupId]));
			return this.finishFileOperation(call);
		}
		throw missingService('Rename Error', 'The file could not be renamed');
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_bulk_rename. Callers that
	// pass no arguments keep working: the absent Thunar proxy reports the
	// error before any argument is read.
	async bulkRename(workingDirectory?: string, files: readonly string[] = [], eventTime = 0, parent?: string): Promise<void> {
		const thunarProxy = this.peekThunarProxy();
		if (thunarProxy && workingDirectory !== undefined) {
			const directory = fileGetPath(workingDirectory) ?? '';
			const filenames = files.map(file => basename(fileGetPath(file) ?? file));
			const displayName = this.displayName;
			const startupId = this.startupId(eventTime);
			const call = this.dispatch(parent, () => thunarProxy.call('BulkRename', 'sasbss', [directory, filenames, false, displayName, startupId]));
			return this.finishFileOperation(call);
		}
		throw unsupportedBulkRename();
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_unlink_files
	async unlinkFiles(files: readonly string[], eventTime: number, parent?: string): Promise<void> {
		if (!files.length) return;
		const filemanProxy = this.peekFilemanagerProxy();
		if (filemanProxy) {
			const uris = files.map(fileUri);
			const displayName = this.displayName;
			const startupId = this.startupId(eventTime);
			const call = this.dispatch(parent, () => filemanProxy.call('UnlinkFiles', 'sasss', ['', uris, displayName, startupId]));
			return this.finishFileOperation(call);
		}
		throw missingService('Delete Error', 'The selected files could not be deleted');
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_trash_files
	async trashFiles(files: readonly string[], eventTime: number, parent?: string): Promise<void> {
		if (!files.length) return;
		const trashProxy = this.peekTrashProxy();
		if (trashProxy) {
			const uris = files.map(fileUri);
			const displayName = this.displayName;
			const startupId = this.startupId(eventTime);
			const call = this.dispatch(parent, () => trashProxy.call('MoveToTrash', 'asss', [uris, displayName, startupId]));
			return this.finishFileOperation(call);
		}
		throw missingService('Trash Error', 'The selected files could not be moved to the trash', true);
	}

	// Not in xfdesktop-file-utils.c: xfdesktop-special-file-icon.c calls the
	// Trash proxy's DisplayTrash itself. Kept for the worker's current caller.
	async displayTrash(eventTime: number): Promise<void> {
		const trashProxy = this.peekTrashProxy();
		if (!trashProxy) throw missingService('Trash Error', 'The trash could not be opened', true);
		await this.finishFileOperation(trashProxy.call('DisplayTrash', 'ss', [this.displayName, this.startupId(eventTime)]));
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_empty_trash
	async emptyTrash(eventTime: number, parent?: string): Promise<void> {
		const trashProxy = this.peekTrashProxy();
		if (trashProxy) {
			const displayName = this.displayName;
			const startupId = this.startupId(eventTime);
			const call = this.dispatch(parent, () => trashProxy.call('EmptyTrash', 'ss', [displayName, startupId]));
			return this.finishFileOperation(call);
		}
		throw missingService('Trash Error', 'Could not empty the trash', true);
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_show_properties_dialog
	async showPropertiesDialog(files: readonly string[], eventTime: number, parent?: string): Promise<void> {
		if (!files.length) return;

		const filemanProxy = this.peekFilemanagerProxy();
		const filemanFdoProxy = this.peekFilemanagerFdoProxy();

		if ((files.length > 1 || filemanProxy === null) && filemanFdoProxy !== null) {
			const uris = files.map(fileUri);
			const startupId = this.startupId(eventTime);
			const call = this.dispatch(parent, () => filemanFdoProxy.call('ShowItemProperties', 'ass', [uris, startupId]));
			return this.finishFileOperation(call);
		} else if (files.length === 1 && filemanProxy) {
			const uri = fileUri(files[0]);
			const displayName = this.displayName;
			const startupId = this.startupId(eventTime);
			const call = this.dispatch(parent, () => filemanProxy.call('DisplayFileProperties', 'sss', [uri, displayName, startupId]));
			return this.finishFileOperation(call);
		}
		throw missingService('File Properties Error', 'The file properties dialog could not be opened');
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_launch. The cursor is set
	// before the URI list is built; neither step is observable apart.
	async launch(file: string, eventTime: number, parent?: string): Promise<void> {
		const filemanProxy = this.peekFilemanagerProxy();
		if (filemanProxy) {
			// g_file_get_path (g_file_get_parent (file)); a nonlocal file has
			// no path, which C would pass to g_variant_new as NULL.
			const path = fileGetPath(file);
			const parentDirectory = path === null ? '' : parentPath(path);
			const displayName = this.displayName;
			const startupId = this.startupId(eventTime);
			const uris = [fileUri(file)];
			const call = this.dispatch(parent, () => filemanProxy.call('LaunchFiles', 'sasss', [parentDirectory, uris, displayName, startupId]));
			return this.finishFileOperation(call);
		}
		throw missingService('Launch Error', 'The file could not be opened');
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_execute and
	// execute_finished_cb. With workingDirectory null the caller passes the
	// desktop entry's raw Path or the XDG desktop directory as
	// fallbackDirectory, as the C reads them before dispatch.
	async execute(file: string, workingDirectory: string | null, files: readonly string[], eventTime: number, fallbackDirectory = ''): Promise<void> {
		const filemanProxy = this.peekFilemanagerProxy();
		const uri = fileUri(file);
		// g_markup_printf_escaped (_("Failed to run \"%s\""), g_filename_display_basename (uri))
		const primary = 'Failed to run "' + markupEscapeText(basename(uri)) + '"';
		if (filemanProxy) {
			const workingDir = workingDirectory !== null ? fileUri(workingDirectory) : fallbackDirectory;
			const displayName = this.displayName;
			const startupId = this.startupId(eventTime);
			const uris = files.map(fileUri);
			try {
				await filemanProxy.call('Execute', 'ssasss', [workingDir, uri, uris, displayName, startupId]);
			} catch (error) {
				// execute_finished_cb shows every error, timeouts included
				throw new FileOperationError('Launch Error', primary, errorMessage(error));
			}
			return;
		}
		throw new FileOperationError('Launch Error', primary,
			'This feature requires a file manager service to be present (such as the one supplied by Thunar).');
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_display_app_chooser_dialog
	async displayAppChooserDialog(file: string, open: boolean, eventTime: number, preselectDefaultCheckbox = false, parent?: string): Promise<void> {
		const filemanProxy = this.peekFilemanagerProxy();
		if (filemanProxy) {
			const uri = fileUri(file);
			const displayName = this.displayName;
			const startupId = this.startupId(eventTime);
			const call = this.dispatch(parent, () => filemanProxy.call('DisplayApplicationChooserDialog', 'sbbss', [uri, open, preselectDefaultCheckbox, displayName, startupId]));
			return this.finishFileOperation(call);
		}
		throw missingService('Launch Error', 'The application chooser could not be opened');
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_transfer_files and transfer_files_cb
	async transferFiles(action: DragAction, sourceFiles: readonly string[], targetFiles: readonly string[], eventTime: number): Promise<void> {
		if (!sourceFiles.length || !targetFiles.length) return;
		const filemanProxy = this.peekFilemanagerProxy();
		if (filemanProxy) {
			const sourceUris = fileListToUriArray(sourceFiles);
			const targetUris = fileListToUriArray(targetFiles);
			const displayName = this.displayName;
			const startupId = this.startupId(eventTime);
			let call: Promise<unknown[]>;
			switch (action) {
				case 'move': call = filemanProxy.call('MoveInto', 'sassss', ['', sourceUris, targetUris[0], displayName, startupId]); break;
				case 'copy': call = filemanProxy.call('CopyTo', 'sasasss', ['', sourceUris, targetUris, displayName, startupId]); break;
				case 'link': call = filemanProxy.call('LinkInto', 'sassss', ['', sourceUris, targetUris[0], displayName, startupId]); break;
			}
			try { await call; }
			catch (error) {
				throw new FileOperationError('Transfer Error', 'The file transfer could not be performed',
					error == null ? 'Unknown' : errorMessage(error));
			}
			return;
		}
		throw new FileOperationError('Transfer Error', 'The file transfer could not be performed',
			'This feature requires a file manager service to be present (such as the one supplied by Thunar).');
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_dbus_init. TRUE is decided
	// synchronously; the promise settles once the proxy callbacks have run.
	init(): Promise<boolean> {
		let ret = true;

		if (this.dbusRefCnt++) return this.initializing.then(() => true);

		// g_bus_get_sync: the native host owns the session connection
		if (!this.dbusGconn) {
			this.dbusGconn = this.bus ?? null;
		}

		if (this.dbusGconn) {
			this.initializing = Promise.all([
				proxyNew(this.dbusGconn, FILE_MANAGER, FILE_MANAGER_PATH, TRASH, proxy => this.trashProxyNewCb(proxy)),
				proxyNew(this.dbusGconn, FILE_MANAGER, FILE_MANAGER_PATH, FILE_MANAGER, proxy => this.fileManagerProxyNewCb(proxy)),
				proxyNew(this.dbusGconn, FDO_FILE_MANAGER, FDO_FILE_MANAGER_PATH, FDO_FILE_MANAGER, proxy => this.fileManagerFdoProxyNewCb(proxy)),
			]).then(() => {});
			// HAVE_THUNARX is absent: no xfdesktop_thunar_proxy_new
		} else {
			ret = false;
			this.dbusRefCnt = 0;
		}

		return this.initializing.then(() => ret);
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_peek_trash_proxy
	private peekTrashProxy(): XfdesktopDBusProxy | null {
		return this.dbusTrashProxy;
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_peek_filemanager_proxy
	private peekFilemanagerProxy(): XfdesktopDBusProxy | null {
		return this.dbusFilemanagerProxy;
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_peek_filemanager_fdo_proxy
	private peekFilemanagerFdoProxy(): XfdesktopDBusProxy | null {
		return this.dbusFilemanagerFdoProxy;
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_peek_thunar_proxy (no HAVE_THUNARX)
	private peekThunarProxy(): XfdesktopDBusProxy | null {
		return this.dbusThunarProxy;
	}

	// Compatibility query for callers and tests: is that proxy constructed.
	peekProxy(iface: ProxyInterface): boolean {
		return (iface === TRASH ? this.peekTrashProxy() : iface === FILE_MANAGER ? this.peekFilemanagerProxy() : this.peekFilemanagerFdoProxy()) !== null;
	}

	// The callbacks assign unconditionally, as in C, including a completion
	// that arrives after cleanup. A replaced proxy is released here where C
	// would leak it.
	// xfdesktop-file-utils.c xfdesktop_file_utils_trash_proxy_new_cb
	private trashProxyNewCb(proxy: XfdesktopDBusProxy | null): void {
		if (this.dbusTrashProxy !== proxy) this.dbusTrashProxy?.dispose();
		this.dbusTrashProxy = proxy;
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_file_manager_proxy_new_cb
	private fileManagerProxyNewCb(proxy: XfdesktopDBusProxy | null): void {
		if (this.dbusFilemanagerProxy !== proxy) this.dbusFilemanagerProxy?.dispose();
		this.dbusFilemanagerProxy = proxy;
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_file_manager_fdo_proxy_new_cb
	private fileManagerFdoProxyNewCb(proxy: XfdesktopDBusProxy | null): void {
		if (this.dbusFilemanagerFdoProxy !== proxy) this.dbusFilemanagerFdoProxy?.dispose();
		this.dbusFilemanagerFdoProxy = proxy;
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_dbus_cleanup. C unrefs the
	// proxies without clearing the statics, so a later peek would use freed
	// memory; clearing them is the defined equivalent. The connection
	// belongs to the host and is kept.
	cleanup(): void {
		if (this.dbusRefCnt === 0 || --this.dbusRefCnt > 0) return;

		this.dbusTrashProxy?.dispose();
		this.dbusFilemanagerProxy?.dispose();
		this.dbusFilemanagerFdoProxy?.dispose();
		this.dbusTrashProxy = null;
		this.dbusFilemanagerProxy = null;
		this.dbusFilemanagerFdoProxy = null;
		this.initializing = Promise.resolve();
	}
}

function transferBasename(file: string): string | undefined {
	const local = file.startsWith('/') ? canonicalAbsolutePath(file) : localFilePath(file);
	if (local !== undefined) return basename(local) || '/';
	const path = /^[a-z][a-z0-9+.-]*:(?:\/\/[^/]*)?([^?#]*)/i.exec(file)?.[1];
	if (path === undefined) return undefined;
	try {
		const leaf = path.replace(/\/+$/, '').split('/').at(-1) || '/';
		if (/%2f|%00/i.test(leaf)) return undefined;
		return decodeURIComponent(leaf);
	} catch { return undefined; }
}

function transferChild(folder: string, name: string): string {
	const local = folder.startsWith('/') ? canonicalAbsolutePath(folder) : localFilePath(folder);
	if (local !== undefined) return canonicalAbsolutePath(childPath(local, name));
	return childPath(folder, encodeURIComponent(name));
}

export function buildTransferFileLists(
	action: DragAction,
	sourceIcons: readonly (string | null)[],
	destIcon: string,
): { sourceFiles: string[]; destFiles: string[] } {
	const sourceFiles: string[] = [];
	const destFiles: string[] = [];
	switch (action) {
		case 'move':
		case 'link':
			destFiles.push(destIcon);
			for (const sourceFile of sourceIcons) {
				if (sourceFile !== null) sourceFiles.push(sourceFile);
			}
			break;
		case 'copy':
			for (const sourceFile of sourceIcons) {
				if (sourceFile !== null) {
					const name = transferBasename(sourceFile);
					if (name) {
						destFiles.push(transferChild(destIcon, name));
						sourceFiles.push(sourceFile);
					}
				}
			}
			break;
	}
	return { sourceFiles, destFiles };
}
