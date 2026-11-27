// xfdesktop src/xfdesktop-file-utils.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright(c) 2006,2024 Brian Tarricone, <brian@tarricone.org>
// Copyright(c) 2010-2011 Jannis Pohlmann, <jannis@xfce.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// Partial port: file naming, URI lists, and file manager D-Bus method bodies.
// Guest MIME database drives executable checks. File creation uses the
// kernel exclusive-create/copy adapter and captured desktop-item editor stdout.
export interface FileInfo {
	name: string;
	mimeType?: string;
	executable?: boolean;
}

// Shared MIME Info database, read from the guest rather than from the host.
// The two files are the same inputs GLib uses for alias and subclass lookups.
export class ContentTypeHierarchy {
	private readonly aliases = new Map<string, string>();
	private readonly parents = new Map<string, string[]>();

	constructor(aliases = '', subclasses = '') {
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
export class KeyFile extends Map<string, Map<string, string>> {
	readonly source: Uint8Array;
	private readonly comments = new Map<string, string>();
	constructor(source: Uint8Array) {
		super();
		this.source = source.slice();
	}
	setComment(group: string | null, key: string | null, lines: readonly string[]): void {
		const id = JSON.stringify([group, key]);
		if (lines.length) this.comments.set(id, lines.join('\n'));
		else this.comments.delete(id);
	}
	getComment(group: string | null, key: string | null = null): string | undefined {
		return this.comments.get(JSON.stringify([group, key]));
	}
}

export function parseKeyFile(contents: Uint8Array): KeyFile {
	const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	const groups = new KeyFile(contents);
	const commentDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
	let current: Map<string, string> | undefined;
	let currentName: string | undefined;
	let pendingComments: string[] = [];
	for (let start = 0; start < contents.length;) {
		const newline = contents.indexOf(10, start);
		const end = newline < 0 ? contents.length : newline;
		let bytes = contents.subarray(start, end);
		start = end + 1;
		const nul = bytes.indexOf(0);
		if (nul >= 0) bytes = bytes.subarray(0, nul);
		if (bytes.at(-1) === 13) bytes = bytes.subarray(0, -1);
		const rawLine = commentDecoder.decode(bytes);
		let offset = 0;
		while ([9, 11, 12, 13, 32].includes(bytes[offset])) offset++;
		bytes = bytes.subarray(offset);
		if (!bytes.length || bytes[0] === 35) {
			pendingComments.push(rawLine.startsWith('#') ? rawLine.slice(1) : rawLine);
			continue;
		}
		const equalByte = bytes.indexOf(61);
		const line = decoder.decode(equalByte >= 0 ? bytes.subarray(0, equalByte + 1) : bytes);
		if (!line || line.startsWith('#')) continue;
		const group = /^\[([^\[\]\u0000-\u001f]+)\][ \t]*$/.exec(line);
		if (group) {
			if (!groups.size) groups.setComment(null, null, pendingComments);
			currentName = group[1];
			groups.setComment(currentName, null, pendingComments);
			pendingComments = [];
			current = groups.get(currentName) ?? new Map();
			groups.set(currentName, current);
			continue;
		}
		const equals = line.indexOf('=');
		const key = equals < 0 ? '' : line.slice(0, equals).replace(/[ \t]+$/, '');
		if (!current || !key || !/^[^\[\]\u0000-\u001f]+(?:\[[^\[\]\u0000-\u001f]+\])?$/.test(key)) throw Error('Invalid key file line: ' + line);
		groups.setComment(currentName!, key, pendingComments);
		pendingComments = [];
		try { current.set(key, decoder.decode(bytes.subarray(equalByte + 1)).replace(/^[ \t\v\f\r]+/, '')); }
		catch { current.delete(key); }
	}
	if (!groups.size) groups.setComment(null, null, pendingComments);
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

// Structural subset of the documented vgtk Bus service.
interface Bus {
	call(destination: string, path: string, interfaceName: string, method: string, signature: string, args: unknown[]): Promise<unknown[]>;
}

interface Launcher {
	spawn(argv: string[]): Promise<number>;
}

const FILE_MANAGER = 'org.xfce.FileManager';
const FILE_MANAGER_PATH = '/org/xfce/FileManager';
const TRASH = 'org.xfce.Trash';
const FDO_FILE_MANAGER = 'org.freedesktop.FileManager1';
const FDO_FILE_MANAGER_PATH = '/org/freedesktop/FileManager1';
const DBUS = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';
const missingOwner = (error: unknown) => error instanceof Error &&
	[DBUS + '.Error.NameHasNoOwner', DBUS + '.Error.ServiceUnknown'].includes(error.name);

type ProxyInterface = typeof FILE_MANAGER | typeof TRASH | typeof FDO_FILE_MANAGER;
const proxyAddress = (iface: ProxyInterface): [string, string] => iface === FDO_FILE_MANAGER
	? [FDO_FILE_MANAGER, FDO_FILE_MANAGER_PATH] : [FILE_MANAGER, FILE_MANAGER_PATH];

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

// create_desktop_file_stdout_data_ready: collect until real pipe EOF,
// remove only trailing LF bytes, and treat empty output as cancellation.
// Exit status is not the upstream success criterion.
export async function captureDesktopItemEditor(launcher: Pick<import('../../vgtk/platform/types.ts').Launcher, 'spawnCapture'>, argv: string[], signal?: AbortSignal): Promise<string | undefined> {
	try {
		const result = await launcher.spawnCapture(argv, { signal });
		if (signal?.aborted) return undefined;
		let end = result.stdout.length;
		while (end && result.stdout[end - 1] === 10) end--;
		if (!end) return undefined;
		return new TextDecoder('utf-8', { fatal: true }).decode(result.stdout.subarray(0, end));
	} catch (error) {
		const code = (error as { code?: string; gioName?: string; name?: string } | null);
		if (signal?.aborted || code?.name === 'AbortError' || code?.gioName === 'G_IO_ERROR_CANCELLED'
			|| code?.gioName === 'G_IO_ERROR_NOT_SUPPORTED' || code?.code === 'ENOTSUP') return undefined;
		throw new FileOperationError('Launch Error',
			'Unable to launch "xfce-desktop-item-edit", which is required to create and edit launchers and links on the desktop.',
			errorMessage(error));
	}
}

export function unsupportedBulkRename(): FileOperationError {
	// The frozen wasm build has -Dthunarx=disabled: peek_thunar_proxy is NULL.
	return new FileOperationError('Rename Error', 'The files could not be renamed',
		'This feature requires a file manager service to be present (such as the one supplied by Thunar).');
}

export class XfdesktopFileUtils {
	private readonly proxies = new Set<ProxyInterface>();
	private references = 0;
	private generation = 0;
	private initializing?: Promise<void>;

	// The session bus is already connected by the native host. GDBus proxy
	// construction requests service activation, but a missing service name
	// does not by itself prevent constructing a proxy.
	init(): Promise<void> {
		if (this.references++) return this.initializing ?? Promise.resolve();
		const generation = ++this.generation;
		const create = async (iface: ProxyInterface) => {
			const [destination, path] = proxyAddress(iface);
			try {
				let owner: unknown;
				try {
					[owner] = await this.bus.call(DBUS, DBUS_PATH, DBUS, 'GetNameOwner', 's', [destination]);
				} catch (error) {
					if (!missingOwner(error)) throw error;
					try {
						await this.bus.call(DBUS, DBUS_PATH, DBUS, 'StartServiceByName', 'su', [destination, 0]);
						[owner] = await this.bus.call(DBUS, DBUS_PATH, DBUS, 'GetNameOwner', 's', [destination]);
					} catch (activationError) {
						if (!missingOwner(activationError)) throw activationError;
					}
				}
				if (typeof owner === 'string') {
					// No properties are declared by these three interfaces.
					// GDBus ignores errors fetching initial properties.
					await this.bus.call(owner, path, DBUS + '.Properties', 'GetAll', 's', [iface]).catch(() => []);
				}
				if (this.generation === generation && this.references) this.proxies.add(iface);
			} catch { /* failed proxy construction leaves the corresponding pointer NULL */ }
		};
		return this.initializing = Promise.all([create(TRASH), create(FILE_MANAGER), create(FDO_FILE_MANAGER)]).then(() => {});
	}

	cleanup(): void {
		if (this.references === 0 || --this.references !== 0) return;
		this.generation++;
		this.proxies.clear();
		this.initializing = undefined;
		// The bus itself belongs to the host, not to this client.
	}

	peekProxy(iface: ProxyInterface): boolean {
		return this.proxies.has(iface);
	}

	private requireProxy(iface: ProxyInterface, title: string, primary: string): void {
		if (!this.peekProxy(iface)) throw missingService(title, primary, iface === TRASH);
	}
	constructor(
		private readonly bus: Bus,
		private readonly launcher: Launcher,
		private readonly displayName: string,
		private readonly cursor?: (monitorId: string, busy: boolean) => void,
	) {}

	private startupId(eventTime: number): string {
		return '_TIME' + (Math.trunc(eventTime) | 0);
	}

	// GDK_WATCH is installed around dispatch, not for the entire remote
	// dialog lifetime. Clear it even if the transport throws synchronously.
	private dispatch(call: () => Promise<unknown[]>, monitorId?: string): Promise<unknown[]> {
		if (monitorId === undefined || !this.cursor) return call();
		this.cursor(monitorId, true);
		try { return call(); }
		finally { this.cursor(monitorId, false); }
	}

	private async callFileManager(method: string, signature: string, args: unknown[], monitorId?: string): Promise<void> {
		await this.finishFileOperation(this.dispatch(() => this.bus.call(FILE_MANAGER, FILE_MANAGER_PATH, FILE_MANAGER, method, signature, args), monitorId));
	}

	private async callTrash(method: string, signature: string, args: unknown[], monitorId?: string): Promise<void> {
		await this.finishFileOperation(this.dispatch(() => this.bus.call(FILE_MANAGER, FILE_MANAGER_PATH, TRASH, method, signature, args), monitorId));
	}

	private async finishFileOperation(result: Promise<unknown[]>): Promise<void> {
		try { await result; }
		catch (error) {
			const dialog = asyncFileOperationError(error);
			if (dialog) throw dialog;
		}
	}

	private async openFoldersFallback(uris: string[]): Promise<void> {
		let firstError: unknown;
		for (const uri of uris) {
			try {
				await this.launcher.spawn(['xfce-open', '--launch', 'FileManager', uri]);
			} catch (error) {
				if (firstError === undefined) firstError = error;
			}
		}
		if (firstError !== undefined) throw firstError;
	}

	async openFolders(files: readonly string[], eventTime: number): Promise<void> {
		const uris = fileListToUriArray(files);
		if (!uris.length) return;
		if (!this.peekProxy(FDO_FILE_MANAGER)) {
			try { await this.openFoldersFallback(uris); }
			catch (error) { throw new FileOperationError('Launch Error', 'The folder could not be opened', errorMessage(error)); }
			return;
		}
		try {
			await this.bus.call(FDO_FILE_MANAGER, FDO_FILE_MANAGER_PATH, FDO_FILE_MANAGER, 'ShowFolders', 'ass', [uris, this.startupId(eventTime)]);
		} catch (error) {
			try {
				await this.openFoldersFallback(uris);
			} catch {
				throw new FileOperationError('Launch Error', 'The folder could not be opened', errorMessage(error));
			}
		}
	}

	async bulkRename(): Promise<void> {
		throw unsupportedBulkRename();
	}

	async renameFile(file: string, eventTime: number, monitorId?: string): Promise<void> {
		this.requireProxy(FILE_MANAGER, 'Rename Error', 'The file could not be renamed');
		await this.callFileManager('RenameFile', 'sss', [fileUri(file), this.displayName, this.startupId(eventTime)], monitorId);
	}

	async unlinkFiles(files: readonly string[], eventTime: number, monitorId?: string): Promise<void> {
		if (!files.length) return;
		this.requireProxy(FILE_MANAGER, 'Delete Error', 'The selected files could not be deleted');
		await this.callFileManager('UnlinkFiles', 'sasss', ['', fileListToUriArray(files), this.displayName, this.startupId(eventTime)], monitorId);
	}

	async trashFiles(files: readonly string[], eventTime: number, monitorId?: string): Promise<void> {
		if (!files.length) return;
		this.requireProxy(TRASH, 'Trash Error', 'The selected files could not be moved to the trash');
		await this.callTrash('MoveToTrash', 'asss', [fileListToUriArray(files), this.displayName, this.startupId(eventTime)], monitorId);
	}

	async displayTrash(eventTime: number): Promise<void> {
		this.requireProxy(TRASH, 'Trash Error', 'The trash could not be opened');
		await this.callTrash('DisplayTrash', 'ss', [this.displayName, this.startupId(eventTime)]);
	}

	async emptyTrash(eventTime: number, monitorId?: string): Promise<void> {
		this.requireProxy(TRASH, 'Trash Error', 'Could not empty the trash');
		await this.callTrash('EmptyTrash', 'ss', [this.displayName, this.startupId(eventTime)], monitorId);
	}

	async launch(file: string, eventTime: number, monitorId?: string): Promise<void> {
		this.requireProxy(FILE_MANAGER, 'Launch Error', 'The file could not be opened');
		await this.callFileManager('LaunchFiles', 'sasss', [parentPath(file), [fileUri(file)], this.displayName, this.startupId(eventTime)], monitorId);
	}

	async execute(file: string, workingDirectory: string | null, files: readonly string[], eventTime: number, fallbackDirectory = ''): Promise<void> {
		const uri = fileUri(file);
		this.requireProxy(FILE_MANAGER, 'Launch Error', 'Failed to run "' + basename(uri) + '"');
		try {
			await this.bus.call(FILE_MANAGER, FILE_MANAGER_PATH, FILE_MANAGER, 'Execute', 'ssasss',
				[workingDirectory === null ? fallbackDirectory : fileUri(workingDirectory), uri, fileListToUriArray(files), this.displayName, this.startupId(eventTime)]);
		} catch (error) {
			throw new FileOperationError('Launch Error', 'Failed to run "' + basename(uri) + '"', errorMessage(error));
		}
	}

	async showPropertiesDialog(files: readonly string[], eventTime: number, monitorId?: string): Promise<void> {
		if (!files.length) return;
		if (files.length === 1 && this.peekProxy(FILE_MANAGER)) {
			await this.callFileManager('DisplayFileProperties', 'sss', [fileUri(files[0]), this.displayName, this.startupId(eventTime)], monitorId);
		} else if (this.peekProxy(FDO_FILE_MANAGER)) {
			await this.finishFileOperation(this.dispatch(() => this.bus.call(FDO_FILE_MANAGER, FDO_FILE_MANAGER_PATH, FDO_FILE_MANAGER, 'ShowItemProperties', 'ass', [fileListToUriArray(files), this.startupId(eventTime)]), monitorId));
		} else throw missingService('File Properties Error', 'The file properties dialog could not be opened');
	}

	async displayAppChooserDialog(file: string, open: boolean, eventTime: number, preselectDefault = false, monitorId?: string): Promise<void> {
		this.requireProxy(FILE_MANAGER, 'Launch Error', 'The application chooser could not be opened');
		await this.callFileManager('DisplayApplicationChooserDialog', 'sbbss', [fileUri(file), open, preselectDefault, this.displayName, this.startupId(eventTime)], monitorId);
	}

	async transferFiles(action: DragAction, sourceFiles: readonly string[], targetFiles: readonly string[], eventTime: number): Promise<void> {
		if (!sourceFiles.length || !targetFiles.length) return;
		this.requireProxy(FILE_MANAGER, 'Transfer Error', 'The file transfer could not be performed');
		const sourceUris = fileListToUriArray(sourceFiles);
		const targetUris = fileListToUriArray(targetFiles);
		const startupId = this.startupId(eventTime);
		try {
			const method = action === 'move' ? 'MoveInto' : action === 'copy' ? 'CopyTo' : 'LinkInto';
			await this.bus.call(FILE_MANAGER, FILE_MANAGER_PATH, FILE_MANAGER, method,
				action === 'copy' ? 'sasasss' : 'sassss',
				['', sourceUris, action === 'copy' ? targetUris : targetUris[0], this.displayName, startupId]);
		} catch (error) {
			throw new FileOperationError('Transfer Error', 'The file transfer could not be performed',
				error == null ? 'Unknown' : errorMessage(error));
		}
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
