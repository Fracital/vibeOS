// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-file.c and mousepad-file.h.
// SPDX-License-Identifier: GPL-2.0-or-later
// MousepadFile in upstream function order. GIO is not available in the
// worker, so the GLib calls mousepad-file.c makes (g_file_load_contents,
// g_file_replace_contents, g_file_query_info, g_file_monitor_file) are
// translated below over services.fs, keeping the GError domains, codes and
// messages of gio/glocalfile.c and gio/glocalfileoutputstream.c
// (e33be08bda99f453e497064e9e021d6306bbeb7d). Async where GIO blocks: every
// guest file operation is a message to the kernel worker.
import {GObject} from '../../vgtk/object';
import type {FileInfo,FileSystem} from '../../vgtk/platform/types';
import {
	G_CONVERT_ERROR,G_CONVERT_ERROR_ILLEGAL_SEQUENCE,G_CONVERT_ERROR_NO_CONVERSION,
	MOUSEPAD_ENCODING_NONE,MOUSEPAD_ENCODING_UTF_7,MOUSEPAD_ENCODING_UTF_8,MOUSEPAD_ENCODING_UTF_16BE,MOUSEPAD_ENCODING_UTF_16LE,
	MOUSEPAD_ENCODING_UTF_32BE,MOUSEPAD_ENCODING_UTF_32LE,
	g_convert,g_set_error,mousepad_encoding_get_charset,mousepad_encoding_get_default,mousepad_encoding_read_bom,mousepad_encoding_write_bom,
	type GError,type GErrorRef,
} from './mousepad-encoding';

export type {GError,GErrorRef};

// mousepad-file.h: I/O errors
export const ERROR_READING_FAILED = -1;
export const ERROR_CONVERTING_FAILED = -2;
export const ERROR_ENCODING_NOT_VALID = -3;
export const ERROR_FILE_STATUS_FAILED = -4;

// mousepad-file.h: MousepadLineEnding
export const MOUSEPAD_EOL_UNIX = 0;
export const MOUSEPAD_EOL_MAC = 1;
export const MOUSEPAD_EOL_DOS = 2;

// mousepad-file.h: location type
export const MOUSEPAD_LOCATION_VIRTUAL = 0;
export const MOUSEPAD_LOCATION_REVERT = 1;
export const MOUSEPAD_LOCATION_REAL = 2;

export const MOUSEPAD_LANGUAGE_NONE = 'plain-text';

// mousepad-dialogs.h
export const MOUSEPAD_MESSAGE_IO_ERROR_SAVE = 'Failed to save the document';
export const MOUSEPAD_MESSAGE_UNSUPPORTED_ENCODING = 'Unsupported character set';

// mousepad-history.h
export const MOUSEPAD_SESSION_QUITTING_NO = 0;
export const MOUSEPAD_SESSION_QUITTING_INTERACTIVE = 1;
export const MOUSEPAD_SESSION_QUITTING_NON_INTERACTIVE = 2;

// gtk/gtkdialog.h: what mousepad_dialogs_confirm_encoding answers to keep the chosen encoding
export const GTK_RESPONSE_YES = -8;

// gio/gioenums.h: GIOErrorEnum values mousepad-file.c and the GIO paths below raise
export const G_IO_ERROR = 'g-io-error-quark';
export const G_IO_ERROR_FAILED = 0;
export const G_IO_ERROR_NOT_FOUND = 1;
export const G_IO_ERROR_IS_DIRECTORY = 3;
export const G_IO_ERROR_NOT_REGULAR_FILE = 6;
export const G_IO_ERROR_NOT_SUPPORTED = 15;
export const G_IO_ERROR_PERMISSION_DENIED = 14;
export const G_IO_ERROR_READ_ONLY = 21;
export const G_IO_ERROR_CANT_CREATE_BACKUP = 22;
export const G_IO_ERROR_WRONG_ETAG = 23;

// gio/gioenums.h: GFileMonitorEvent
const G_FILE_MONITOR_EVENT_CHANGED = 0;
const G_FILE_MONITOR_EVENT_CHANGES_DONE_HINT = 1;
const G_FILE_MONITOR_EVENT_DELETED = 2;
const G_FILE_MONITOR_EVENT_CREATED = 3;
const G_FILE_MONITOR_EVENT_ATTRIBUTE_CHANGED = 4;
const G_FILE_MONITOR_EVENT_RENAMED = 8;
const G_FILE_MONITOR_EVENT_MOVED_IN = 9;
const G_FILE_MONITOR_EVENT_MOVED_OUT = 10;

// the GtkTextBuffer / GtkSourceBuffer calls mousepad-file.c makes; the vgtk
// GtkSourceBuffer has this shape, and so does MousepadStringBuffer below
export interface MousepadFileBuffer<I = unknown> {
	getBounds(): [I, I];
	getStartIter(): I;
	getEndIter(): I;
	getSlice(start: I, end: I, includeHidden: boolean): string;
	delete(start: I, end: I): void;
	insert(iter: I, text: string): void;
	getCharCount(): number;
	getModified(): boolean;
	setModified(modified: boolean): void;
	connect(name: string, callback: (...args: any[]) => unknown, options?: { after?: boolean }): number;
	disconnect(id: number): void;
	beginNotUndoableAction?(): void;
	endNotUndoableAction?(): void;
	setLanguage?(language: unknown): void;
	getLanguage?(): unknown;
}

// MOUSEPAD_SETTING_* used by this file, keys of org.xfce.mousepad.gschema.xml
export interface MousepadFileSettings {
	getBoolean(key: 'add-last-end-of-line' | 'make-backup' | 'monitor-changes'): boolean;
	getUint(key: 'monitor-disabling-timer' | 'autosave-timer'): number;
	getString(key: 'default-encoding'): string;
	// MOUSEPAD_SETTING_CONNECT_OBJECT; returns the disconnect function
	connect?(key: string, callback: () => void): () => void;
}

// gschema defaults: preferences.file.* and state.* as shipped
export const mousepadFileDefaultSettings: MousepadFileSettings = {
	getBoolean: (key) => key === 'monitor-changes',
	getUint: (key) => (key === 'monitor-disabling-timer' ? 500 : 30),
	getString: () => 'UTF-8',
};

// the services.fs operations used; create, lstat and access are optional
// because only GuestFileSystem has the first two and nothing has access yet
export type MousepadFileSystem = Pick<FileSystem, 'readFile' | 'stat' | 'writeFile' | 'unlink' | 'rename' | 'watch'>
	& Partial<Pick<FileSystem, 'lstat' | 'readlink' | 'create'>>
	& { access?(path: string, mode: 'w'): Promise<boolean> };

// what mousepad-file.c reaches outside GLib: dialogs, history, the language
// manager and the application; each is optional and documented at its use
export interface MousepadFileEnv {
	fs: MousepadFileSystem;
	settings?: MousepadFileSettings;
	// g_get_user_data_dir (); autosave stays off without it
	userDataDir?: string;
	// mousepad_dialogs_confirm_encoding (bom charset, chosen charset)
	confirmEncoding?(bomCharset: string, charset: string | null): number | Promise<number>;
	// mousepad_dialogs_show_error (active window, error, message)
	showError?(error: GError, message: string): void;
	// mousepad_util_place_cursor
	placeCursor?(buffer: MousepadFileBuffer, line: number, column: number): void;
	// gtk_source_language_manager_get_default () and g_content_type_guess
	languages?: {
		getLanguage(id: string): unknown;
		guessLanguage(filename: string | null, contentType: string | null): unknown;
		getId(language: unknown): string;
		contentTypeGuess?(filename: string | null, data: Uint8Array): { type: string; uncertain: boolean };
	};
	history?: {
		recentGetLanguage?(location: MousepadGFile): string | null;
		autosaveIds?(): Iterable<number>;
		sessionSave?(): void;
		sessionGetQuitting?(): number;
	};
	// g_application_hold / g_application_release on the default application
	application?: { hold(): void; release(): void };
	log?: { warning(message: string): void; message(message: string): void; critical(message: string): void };
}

const defaultLog = {
	warning: (message: string) => console.warn('Mousepad-WARNING **: ' + message),
	message: (message: string) => console.info('Mousepad-Message: ' + message),
	critical: (message: string) => console.error('Mousepad-CRITICAL **: ' + message),
};

// GFile for a guest path or a file:// URI, with g_object_set_data storage
// (mousepad_object_set_data keeps "autosave-uri" on the location)
export class MousepadGFile {
	readonly path: string | null;
	readonly uri: string;
	readonly data = new Map<string, unknown>();

	constructor(path: string | null, uri?: string) {
		this.path = path;
		this.uri = uri ?? g_filename_to_uri(path ?? '/');
	}

	static newForPath(path: string): MousepadGFile {
		return new MousepadGFile(path);
	}

	static newForUri(uri: string): MousepadGFile {
		const match = /^file:\/\/(?:localhost)?(\/[^?#]*)$/i.exec(uri);
		return match ? new MousepadGFile(unescapeUriPath(match[1]), uri) : new MousepadGFile(null, uri);
	}

	equal(other: MousepadGFile | null): boolean {
		return other != null && (this.path != null ? this.path === other.path : this.uri === other.uri);
	}

	getBasename(): string {
		return (this.path ?? this.uri).replace(/\/+$/, '').split('/').at(-1) || '/';
	}
}

// glib/gconvert.c g_filename_to_uri: g_escape_uri_string (UNSAFE_PATH)
function g_filename_to_uri(path: string): string {
	let out = 'file://';
	for (const b of new TextEncoder().encode(path)) {
		const c = String.fromCharCode(b);
		out += b < 0x80 && /[A-Za-z0-9!$&'()*+,\-./:=@_~]/.test(c) ? c : '%' + (b < 16 ? '0' : '') + b.toString(16).toUpperCase();
	}
	return out;
}

function unescapeUriPath(path: string): string {
	const bytes: number[] = [];
	for (let i = 0; i < path.length; i++) {
		if (path[i] === '%' && /^[0-9a-fA-F]{2}$/.test(path.slice(i + 1, i + 3))) {
			bytes.push(parseInt(path.slice(i + 1, i + 3), 16));
			i += 2;
		} else bytes.push(...new TextEncoder().encode(path[i]));
	}
	return new TextDecoder('utf-8', { ignoreBOM: true }).decode(Uint8Array.from(bytes));
}

// glib/gutf8.c g_utf8_validate with max_len: the index of the first invalid
// character, NUL counting as invalid, or end when everything is valid
export function g_utf8_validate(str: Uint8Array, start: number, end: number): number {
	let i = start;
	while (i < end) {
		const c = str[i];
		if (c === 0) return i;
		if (c < 0x80) { i++; continue; }
		let n: number, lo = 0x80, hi = 0xbf;
		if (c >= 0xc2 && c <= 0xdf) n = 1;
		else if (c === 0xe0) { n = 2; lo = 0xa0; }
		else if (c >= 0xe1 && c <= 0xec) n = 2;
		else if (c === 0xed) { n = 2; hi = 0x9f; }
		else if (c >= 0xee && c <= 0xef) n = 2;
		else if (c === 0xf0) { n = 3; lo = 0x90; }
		else if (c >= 0xf1 && c <= 0xf3) n = 3;
		else if (c === 0xf4) { n = 3; hi = 0x8f; }
		else return i;
		if (i + n >= end) return i;
		if (str[i + 1] < lo || str[i + 1] > hi) return i;
		for (let k = 2; k <= n; k++)
			if ((str[i + k] & 0xc0) !== 0x80) return i;
		i += n + 1;
	}
	return end;
}

// glib/gutf8.c g_utf8_make_valid: one U+FFFD per invalid byte
export function g_utf8_make_valid(str: Uint8Array, len: number): Uint8Array {
	const parts: Uint8Array[] = [];
	let remainder = 0, remaining = len;
	while (remaining !== 0) {
		const invalid = g_utf8_validate(str, remainder, remainder + remaining);
		if (invalid === remainder + remaining) break;
		parts.push(str.subarray(remainder, invalid), Uint8Array.of(0xef, 0xbf, 0xbd));
		remaining -= invalid - remainder + 1;
		remainder = invalid + 1;
	}
	parts.push(str.subarray(remainder, remainder + remaining));
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

// g_utf8_next_char over valid UTF-8
function g_utf8_next_char(str: Uint8Array, i: number): number {
	const c = str[i];
	return i + (c < 0xc0 ? 1 : c < 0xe0 ? 2 : c < 0xf0 ? 3 : 4);
}

// gtk_text_buffer_insert: text that is not valid UTF-8 for len bytes hits
// g_return_if_fail and nothing is inserted
function buffer_insert(buffer: MousepadFileBuffer, iter: unknown, str: Uint8Array, start: number, end: number, log: NonNullable<MousepadFileEnv['log']>): void {
	if (g_utf8_validate(str, start, end) !== end) {
		log.critical('gtk_text_buffer_emit_insert: assertion \'g_utf8_validate (text, len, NULL)\' failed');
		return;
	}
	if (end > start) buffer.insert(iter, new TextDecoder('utf-8', { ignoreBOM: true }).decode(str.subarray(start, end)));
}

// glibc strerror and gio/gioerror.c g_io_error_from_errno for the errno names
// the guest kernel and Node report
const errnoTable: Record<string, [number, string]> = {
	EPERM: [14, 'Operation not permitted'], ENOENT: [1, 'No such file or directory'], EIO: [0, 'Input/output error'],
	ENXIO: [6, 'No such device or address'], EBADF: [0, 'Bad file descriptor'], EAGAIN: [27, 'Resource temporarily unavailable'],
	ENOMEM: [12, 'Cannot allocate memory'], EACCES: [14, 'Permission denied'], EBUSY: [26, 'Device or resource busy'],
	EEXIST: [2, 'File exists'], EXDEV: [0, 'Invalid cross-device link'], ENODEV: [47, 'No such device'],
	ENOTDIR: [4, 'Not a directory'], EISDIR: [3, 'Is a directory'], EINVAL: [13, 'Invalid argument'],
	ENFILE: [31, 'Too many open files in system'], EMFILE: [31, 'Too many open files'], ETXTBSY: [26, 'Text file busy'],
	EFBIG: [0, 'File too large'], ENOSPC: [12, 'No space left on device'], ESPIPE: [0, 'Illegal seek'],
	EROFS: [21, 'Read-only file system'], EMLINK: [11, 'Too many links'], ENAMETOOLONG: [9, 'File name too long'],
	ENOTEMPTY: [5, 'Directory not empty'], ELOOP: [11, 'Too many levels of symbolic links'], ENOTSUP: [15, 'Operation not supported'],
	EOPNOTSUPP: [15, 'Operation not supported'], ETIMEDOUT: [24, 'Connection timed out'], EDQUOT: [0, 'Disk quota exceeded'],
	ECANCELED: [19, 'Operation canceled'],
};
export {errnoTable as mousepadFileErrnoTable};

// the errno name of a services.fs failure, or null when it carries none
function errnoOf(error: unknown): string | null {
	const code = (error as { code?: unknown } | null)?.code;
	if (typeof code === 'string' && /^E[A-Z0-9]+$/.test(code)) return code;
	const message = error instanceof Error ? error.message : String(error);
	return /^(E[A-Z0-9]+)\b/.exec(message)?.[1] ?? null;
}

// g_set_io_error and its callers: G_IO_ERROR from errno, message with strerror
function set_io_error(error: GErrorRef | null, format: (detail: string) => string, cause: unknown): void {
	const name = errnoOf(cause);
	const entry = name ? errnoTable[name] : undefined;
	if (entry) g_set_error(error, G_IO_ERROR, entry[0], format(entry[1]));
	else g_set_error(error, G_IO_ERROR, G_IO_ERROR_FAILED, format(name ? 'Unknown error ' + name : cause instanceof Error ? cause.message : String(cause)));
}

// gio/glocalfileinfo.c _g_local_file_info_create_etag: "%lu:%lu" of the mtime.
// services.fs reports milliseconds, so usec has millisecond resolution here
// and two etags only compare equal against each other
function create_etag(info: FileInfo): string | null {
	if (info.mtime == null) return null;
	const total = Math.round(info.mtime * 1000);
	return Math.floor(total / 1e6) + ':' + (total % 1e6);
}

async function lstatOf(fs: MousepadFileSystem, path: string): Promise<FileInfo> {
	return fs.lstat ? fs.lstat(path) : fs.stat(path);
}

// mousepad_util_query_exists
async function mousepad_util_query_exists(fs: MousepadFileSystem, file: MousepadGFile | null, follow_symlink: boolean): Promise<boolean> {
	if (file?.path == null) return false;
	try {
		await (follow_symlink ? fs.stat(file.path) : lstatOf(fs, file.path));
		return true;
	} catch {
		return false;
	}
}

// mousepad_util_is_symlink: g_file_query_file_type (NOFOLLOW_SYMLINKS)
async function mousepad_util_is_symlink(fs: MousepadFileSystem, file: MousepadGFile | null): Promise<boolean> {
	if (file?.path == null || !fs.lstat) return false;
	try {
		const info = await fs.lstat(file.path);
		return info.kind === 'symbolic-link' || info.symlink === true;
	} catch {
		return false;
	}
}

// g_file_query_info (G_FILE_ATTRIBUTE_ACCESS_CAN_WRITE): access (W_OK) in GIO.
// Without fs.access the write bits of the mode stand in, which is wrong for
// root and for files owned by another user
async function query_can_write(fs: MousepadFileSystem, file: MousepadGFile, error: GErrorRef | null): Promise<boolean | null> {
	const path = file.path;
	if (path == null) {
		g_set_error(error, G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED, 'Operation not supported');
		return null;
	}
	let info: FileInfo;
	try {
		info = await lstatOf(fs, path);
		if (info.kind === 'symbolic-link' || info.symlink) info = await fs.stat(path).catch(() => info);
	} catch (cause) {
		set_io_error(error, (detail) => 'Error when getting information for file \u201c' + path + '\u201d: ' + detail, cause);
		return null;
	}
	if (fs.access) return fs.access(path, 'w').catch(() => false);
	return info.readonly !== undefined ? !info.readonly : info.mode !== undefined ? (info.mode & 0o222) !== 0 : true;
}

// gio/gfile.c g_file_load_contents over gio/glocalfile.c g_local_file_read
export async function g_file_load_contents(fs: MousepadFileSystem, file: MousepadGFile, error: GErrorRef | null): Promise<{ contents: Uint8Array; etag: string | null } | null> {
	const path = file.path;
	if (path == null) {
		g_set_error(error, G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED, 'Operation not supported');
		return null;
	}
	let contents: Uint8Array;
	try {
		contents = await fs.readFile(path);
	} catch (cause) {
		// a directory fails the fstat after open () with EISDIR and the same message
		set_io_error(error, (detail) => 'Error opening file ' + path + ': ' + detail, cause);
		return null;
	}
	const info = await fs.stat(path).catch(() => null);
	return { contents, etag: info ? create_etag(info) : null };
}

// gio/glocalfileoutputstream.c _g_local_file_output_stream_replace and
// handle_overwrite_open, G_FILE_CREATE_NONE: the open checks, the etag check,
// then the temp file and rename strategy or, for links (or when the temp file
// cannot get the original mode and owner), the copy backup and in place rewrite
async function g_file_replace_contents(fs: MousepadFileSystem, file: MousepadGFile, contents: Uint8Array, etag: string | null, make_backup: boolean, error: GErrorRef | null): Promise<{ etag: string | null } | null> {
	const filename = file.path;
	if (filename == null) {
		g_set_error(error, G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED, 'Operation not supported');
		return null;
	}
	const opening = (detail: string) => 'Error opening file \u201c' + filename + '\u201d: ' + detail;
	const done = async () => {
		const info = await fs.stat(filename).catch(() => null);
		return { etag: info ? create_etag(info) : null };
	};

	// g_open (O_CREAT | O_EXCL): a new file is written directly
	let link: FileInfo;
	try {
		link = await lstatOf(fs, filename);
	} catch (cause) {
		if (errnoOf(cause) !== 'ENOENT') {
			set_io_error(error, opening, cause);
			return null;
		}
		try {
			await fs.writeFile(filename, contents);
		} catch (writeError) {
			set_io_error(error, opening, writeError);
			return null;
		}
		return done();
	}

	// handle_overwrite_open: O_NOFOLLOW first, then through the link
	const is_symlink = link.kind === 'symbolic-link' || link.symlink === true;
	let target: FileInfo | null = link;
	if (is_symlink) target = await fs.stat(filename).catch(() => null);
	if (target?.directory) {
		set_io_error(error, opening, { code: 'EISDIR' });
		return null;
	}
	if (target != null && !(await query_can_write(fs, file, null))) {
		set_io_error(error, opening, { code: 'EACCES' });
		return null;
	}
	const original = is_symlink ? link : target!;
	if (!is_symlink && original.kind !== undefined && original.kind !== 'regular') {
		g_set_error(error, G_IO_ERROR, G_IO_ERROR_NOT_REGULAR_FILE, 'Target file is not a regular file');
		return null;
	}
	if (etag != null) {
		let current: FileInfo = original;
		if (is_symlink) {
			try {
				current = await fs.stat(filename);
			} catch (cause) {
				set_io_error(error, (detail) => 'Error when getting information for file \u201c' + filename + '\u201d: ' + detail, cause);
				return null;
			}
		}
		if (etag !== create_etag(current)) {
			g_set_error(error, G_IO_ERROR, G_IO_ERROR_WRONG_ETAG, 'The file was externally modified');
			return null;
		}
	}

	const backup_filename = filename + '~';
	const dirname = filename.slice(0, filename.lastIndexOf('/')) || '/';
	if (!is_symlink && (original.nlink ?? 1) <= 1 && fs.create) {
		// g_mkstemp_full, then fchown/fchmod to the original: when the new file
		// does not end up with the same owner and mode, use the fallback
		const tmp_filename = dirname.replace(/\/$/, '') + '/.goutputstream-' + Array.from({ length: 6 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 62)]).join('');
		let created = false;
		try {
			await fs.create(tmp_filename, { exclusive: true, mode: original.mode !== undefined ? original.mode & 0o7777 : undefined, bytes: contents });
			created = true;
			const tmp = await fs.stat(tmp_filename);
			if ((original.uid !== undefined && tmp.uid !== original.uid) || (original.gid !== undefined && tmp.gid !== original.gid) || (original.mode !== undefined && tmp.mode !== original.mode))
				throw Error('owner or mode differs');
		} catch {
			if (created) await fs.unlink(tmp_filename).catch(() => {});
			created = false;
		}
		if (created) {
			// g_local_file_output_stream_close: the backup, then tmp -> original
			if (make_backup) {
				try {
					await fs.unlink(backup_filename);
				} catch (cause) {
					if (errnoOf(cause) !== 'ENOENT') {
						await fs.unlink(tmp_filename).catch(() => {});
						g_set_error(error, G_IO_ERROR, G_IO_ERROR_CANT_CREATE_BACKUP, 'Error removing old backup link: ' + strerrorOf(cause));
						return null;
					}
				}
				// link () is not in services.fs: the rename that GIO falls back to
				try {
					await fs.rename(filename, backup_filename);
				} catch (cause) {
					await fs.unlink(tmp_filename).catch(() => {});
					g_set_error(error, G_IO_ERROR, G_IO_ERROR_CANT_CREATE_BACKUP, 'Error creating backup copy: ' + strerrorOf(cause));
					return null;
				}
			}
			try {
				await fs.rename(tmp_filename, filename);
			} catch (cause) {
				await fs.unlink(tmp_filename).catch(() => {});
				set_io_error(error, (detail) => 'Error renaming temporary file: ' + detail, cause);
				return null;
			}
			return done();
		}
	}

	// fallback_strategy
	// the backup gets the mode of what was opened: for a link, the link's 0777
	if (make_backup && target != null) {
		try {
			await fs.unlink(backup_filename).catch((cause) => {
				if (errnoOf(cause) !== 'ENOENT') throw cause;
			});
			const old = await fs.readFile(filename);
			if (fs.create) await fs.create(backup_filename, { exclusive: true, mode: original.mode !== undefined ? original.mode & 0o777 : undefined, bytes: old });
			else await fs.writeFile(backup_filename, old);
		} catch {
			g_set_error(error, G_IO_ERROR, G_IO_ERROR_CANT_CREATE_BACKUP, 'Backup file creation failed');
			return null;
		}
	}
	try {
		await fs.writeFile(filename, contents);
	} catch (cause) {
		set_io_error(error, target == null ? opening : (detail) => 'Error writing to file: ' + detail, cause);
		return null;
	}
	return done();
}

function strerrorOf(cause: unknown): string {
	const name = errnoOf(cause);
	return name && errnoTable[name] ? errnoTable[name][1] : cause instanceof Error ? cause.message : String(cause);
}

// gio/glocalfile.c g_local_file_delete
async function g_file_delete(fs: MousepadFileSystem, file: MousepadGFile, error: GErrorRef | null): Promise<boolean> {
	if (file.path == null) {
		g_set_error(error, G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED, 'Operation not supported');
		return false;
	}
	try {
		await fs.unlink(file.path);
		return true;
	} catch (cause) {
		set_io_error(error, (detail) => 'Error removing file ' + file.path + ': ' + detail, cause);
		return false;
	}
}

// realpath (3) over readlink: services.fs has no realpath, so only the final
// component is resolved, up to the 40 links Linux follows
async function realpath(fs: MousepadFileSystem, path: string): Promise<{ path: string | null; errno: string | null }> {
	if (!fs.readlink || !fs.lstat) return { path, errno: null };
	for (let hops = 0; hops < 40; hops++) {
		let info: FileInfo;
		try {
			info = await fs.lstat(path);
		} catch (cause) {
			return { path: null, errno: errnoOf(cause) };
		}
		if (!(info.kind === 'symbolic-link' || info.symlink)) return { path, errno: null };
		const link = await fs.readlink(path);
		path = link.startsWith('/') ? link : (path.slice(0, path.lastIndexOf('/')) || '') + '/' + link;
	}
	return { path: null, errno: 'ELOOP' };
}

// GFileMonitor over fs.watch, which only says that a stat changed: the event
// type is recovered from the previous and the new stat
interface MousepadFileMonitor {
	stop(): void;
	blocked: number;
}

function g_file_monitor_file(fs: MousepadFileSystem, location: MousepadGFile, changed: (location: MousepadGFile, other: MousepadGFile | null, event: number) => void): MousepadFileMonitor {
	const path = location.path!;
	let previous: FileInfo | null | undefined;
	const monitor: MousepadFileMonitor = { stop: () => {}, blocked: 0 };
	void fs.stat(path).then((info) => { previous ??= info; }, () => { previous ??= null; });
	monitor.stop = fs.watch(path, () => {
		void fs.stat(path).then((info) => info, () => null).then((info) => {
			const before = previous;
			previous = info;
			if (monitor.blocked) return;
			if (info == null) changed(location, null, G_FILE_MONITOR_EVENT_DELETED);
			else if (before == null) changed(location, null, G_FILE_MONITOR_EVENT_CREATED);
			else if (before.mtime === info.mtime && before.size === info.size && before.mode !== info.mode) changed(location, null, G_FILE_MONITOR_EVENT_ATTRIBUTE_CHANGED);
			else {
				changed(location, null, G_FILE_MONITOR_EVENT_CHANGED);
				changed(location, null, G_FILE_MONITOR_EVENT_CHANGES_DONE_HINT);
			}
		});
	});
	return monitor;
}

// struct _MousepadFile
export class MousepadFile extends GObject {
	// the text buffer this file belongs to
	buffer: MousepadFileBuffer;
	env: MousepadFileEnv;

	// location
	location: MousepadGFile | null = null;
	temporary = false;

	// file monitoring
	monitor: MousepadFileMonitor | null = null;
	monitor_location: MousepadGFile | null = null;
	etag: string | null = null;
	readonly = false;
	symlink = false;
	deleted_id = 0;
	modified_id = 0;

	// encoding of the file
	encoding = MOUSEPAD_ENCODING_NONE;

	// line ending of the file
	line_ending = MOUSEPAD_EOL_UNIX;

	// whether we write the bom at the start of the file
	write_bom = false;

	// whether the filetype has been set by user or we should guess it
	user_set_language = false;

	// autosave
	autosave_location: MousepadGFile | null = null;
	autosave_scheduled = 0;

	// saved state on disk
	saved_state: { text: string | null; char_count: number; line_ending: number; write_bom: boolean; id: number } = { text: '', char_count: 0, line_ending: MOUSEPAD_EOL_UNIX, write_bom: false, id: 0 };

	// mousepad_util_source_autoremove: sources die with the file
	sources = new Map<number, ReturnType<typeof setTimeout>>();
	nextSource = 1;
	disconnects: (() => void)[] = [];
	autosaveHandlers: number[] = [];

	constructor(buffer: MousepadFileBuffer, env: MousepadFileEnv) {
		super();
		this.buffer = buffer;
		this.env = env;
	}

	get settings(): MousepadFileSettings {
		return this.env.settings ?? mousepadFileDefaultSettings;
	}

	get log(): NonNullable<MousepadFileEnv['log']> {
		return this.env.log ?? defaultLog;
	}
}

// g_timeout_add with mousepad_util_source_autoremove (file); 0 is never an id
function g_timeout_add(file: MousepadFile, interval: number, func: () => unknown): number {
	const id = file.nextSource++;
	file.sources.set(id, setTimeout(() => {
		file.sources.delete(id);
		void func();
	}, interval));
	return id;
}

function g_source_remove(file: MousepadFile, id: number): void {
	const timer = file.sources.get(id);
	if (timer !== undefined) clearTimeout(timer);
	file.sources.delete(id);
}

// mousepad_file_init
function mousepad_file_init(file: MousepadFile): void {
	// initialize
	file.location = null;
	file.temporary = false;
	file.monitor = null;
	file.monitor_location = null;
	file.readonly = false;
	file.symlink = false;
	file.deleted_id = 0;
	file.modified_id = 0;
	file.encoding = mousepad_encoding_get_default(file.settings.getString('default-encoding'), (m) => file.log.warning(m));
	file.line_ending = MOUSEPAD_EOL_UNIX;
	file.etag = null;
	file.write_bom = false;
	file.user_set_language = false;
	file.autosave_location = null;
	file.autosave_scheduled = 0;
	file.saved_state.text = '';
	file.saved_state.char_count = 0;
	file.saved_state.line_ending = file.line_ending;
	file.saved_state.write_bom = file.write_bom;
	file.saved_state.id = 0;

	// file monitoring
	const off = file.settings.connect?.('monitor-changes', () => void mousepad_file_set_monitor(file));
	if (off) file.disconnects.push(off);
}

// mousepad_file_finalize: the GObject has no refcount, owners call this
export function mousepad_file_finalize(file: MousepadFile): void {
	// cleanup
	for (const id of [...file.sources.keys()]) g_source_remove(file, id);
	for (const off of file.disconnects) off();
	file.disconnects = [];
	for (const id of file.autosaveHandlers) file.buffer.disconnect(id);
	file.autosaveHandlers = [];
	file.monitor?.stop();
	file.monitor = null;
	file.dispose();
}

function buffer_text(buffer: MousepadFileBuffer): string {
	const [start, end] = buffer.getBounds();
	return buffer.getSlice(start, end, true);
}

function mousepad_file_buffer_changed_idle(file: MousepadFile): boolean {
	const text = buffer_text(file.buffer);
	if (text === file.saved_state.text)
		file.buffer.setModified(false);

	file.saved_state.id = 0;

	return false;
}

function mousepad_file_buffer_changed(file: MousepadFile): void {
	if (file.saved_state.id !== 0) {
		g_source_remove(file, file.saved_state.id);
		file.saved_state.id = 0;
	}

	if (file.saved_state.text == null
		|| file.line_ending !== file.saved_state.line_ending
		|| file.write_bom !== file.saved_state.write_bom
		|| file.buffer.getCharCount() !== file.saved_state.char_count)
		return;

	// the string comparison waits 100 ms (G_PRIORITY_HIGH_IDLE upstream) so a
	// replace-all, its undo or held Ctrl+Z finish before the buffer is compared
	file.saved_state.id = g_timeout_add(file, 100, () => mousepad_file_buffer_changed_idle(file));
}

function mousepad_file_buffer_modified_changed(file: MousepadFile): void {
	if (file.location == null
		|| file.location.data.get('autosave-uri') != null
		|| file.buffer.getModified())
		return;

	// buffer was set to unmodified for a named document: update saved state
	file.saved_state.text = buffer_text(file.buffer);
	file.saved_state.char_count = file.buffer.getCharCount();
	file.saved_state.line_ending = file.line_ending;
	file.saved_state.write_bom = file.write_bom;
}

export function mousepad_file_new(buffer: MousepadFileBuffer, env: MousepadFileEnv): MousepadFile {
	const file = new MousepadFile(buffer, env);
	mousepad_file_init(file);

	// set the buffer
	file.disconnects.push(((id) => () => buffer.disconnect(id))(buffer.connect('changed', () => mousepad_file_buffer_changed(file), { after: true })));
	file.disconnects.push(((id) => () => buffer.disconnect(id))(buffer.connect('modified-changed', () => mousepad_file_buffer_modified_changed(file))));

	return file;
}

function mousepad_file_monitor_modified(file: MousepadFile): boolean {
	file.emit('externally-modified');
	file.modified_id = 0;

	return false;
}

async function mousepad_file_monitor_deleted(file: MousepadFile): Promise<boolean> {
	if (!(await mousepad_util_query_exists(file.env.fs, file.monitor_location, false)))
		mousepad_file_invalidate_saved_state(file);

	file.deleted_id = 0;

	return false;
}

// static gboolean deleted_pending in mousepad_file_monitor_changed
let deleted_pending = false;

function mousepad_file_monitor_changed(file: MousepadFile, location: MousepadGFile, other_location: MousepadGFile | null, event_type: number): void {
	// update readonly status
	if (event_type === G_FILE_MONITOR_EVENT_ATTRIBUTE_CHANGED) {
		void query_can_write(file.env.fs, location, null).then((can_write) => {
			if (can_write != null) mousepad_file_set_read_only(file, !can_write);
		});
	}
	// the file has been externally modified
	else if (event_type === G_FILE_MONITOR_EVENT_CHANGED
		|| event_type === G_FILE_MONITOR_EVENT_CREATED
		|| event_type === G_FILE_MONITOR_EVENT_MOVED_IN
		|| (event_type === G_FILE_MONITOR_EVENT_RENAMED
			&& file.monitor_location?.equal(other_location))) {
		if (event_type !== G_FILE_MONITOR_EVENT_CHANGED && file.deleted_id !== 0) {
			g_source_remove(file, file.deleted_id);
			file.deleted_id = 0;
			deleted_pending = true;

			return;
		}

		if (file.modified_id !== 0)
			g_source_remove(file, file.modified_id);

		file.modified_id = g_timeout_add(file, file.settings.getUint('monitor-disabling-timer'), () => mousepad_file_monitor_modified(file));

		// update monitor location in case of a symlink (exit this handler first)
		if (event_type !== G_FILE_MONITOR_EVENT_CHANGED) {
			void (async () => {
				if (file.symlink || (file.symlink = await mousepad_util_is_symlink(file.env.fs, file.location)))
					g_timeout_add(file, 0, () => mousepad_file_set_monitor(file));
			})();
		}

		// a "changed" event may or may not be issued following a "deleted"-"created" pair:
		// if it is issued, we no longer wait for "done-hint" to issue it manually
		if (event_type === G_FILE_MONITOR_EVENT_CHANGED && deleted_pending)
			deleted_pending = false;
	}
	// the file has been deleted, permanently or as a step of a modification that
	// creates it again: give the "created" event a chance to arrive first
	else if (event_type === G_FILE_MONITOR_EVENT_DELETED
		|| event_type === G_FILE_MONITOR_EVENT_MOVED_OUT
		|| (event_type === G_FILE_MONITOR_EVENT_RENAMED
			&& file.monitor_location?.equal(location))) {
		if (file.modified_id !== 0) {
			g_source_remove(file, file.modified_id);
			file.modified_id = 0;
		}
		if (file.deleted_id !== 0)
			g_source_remove(file, file.deleted_id);

		file.deleted_id = g_timeout_add(file, file.settings.getUint('monitor-disabling-timer'), () => mousepad_file_monitor_deleted(file));
	} else if (event_type === G_FILE_MONITOR_EVENT_CHANGES_DONE_HINT && deleted_pending)
		mousepad_file_monitor_changed(file, location, null, G_FILE_MONITOR_EVENT_CHANGED);
}

async function mousepad_file_set_monitor(file: MousepadFile): Promise<boolean> {
	if (file.monitor != null) {
		file.monitor.stop();
		file.monitor = null;
	}

	file.monitor_location = null;

	if (file.location?.path != null && file.settings.getBoolean('monitor-changes')) {
		const fs = file.env.fs;
		// monitor the final target in case of a symlink: see
		// https://gitlab.gnome.org/GNOME/glib/-/issues/2421
		if ((file.symlink = await mousepad_util_is_symlink(fs, file.location))) {
			// try to get the final target; a broken link resolves through readlink too
			const resolved = await realpath(fs, file.location.path);
			let path = resolved.path;
			if (path == null && resolved.errno !== 'ENOENT') path = null;

			// we managed to get the final target, or fall back to the original location
			file.monitor_location = path != null ? MousepadGFile.newForPath(path) : file.location;
		} else
			file.monitor_location = file.location;

		// watch file for changes
		try {
			file.monitor = g_file_monitor_file(fs, file.monitor_location, (location, other, event) => mousepad_file_monitor_changed(file, location, other, event));
		} catch (cause) {
			// inform the user
			file.log.message('File monitoring is disabled for file \'' + file.location.path + '\': ' + (cause instanceof Error ? cause.message : String(cause)));
		}
	}

	return false;
}

export async function mousepad_file_set_location(file: MousepadFile, location: MousepadGFile | null, type: number): Promise<void> {
	const fs = file.env.fs;

	// update location state
	file.temporary = (type === MOUSEPAD_LOCATION_VIRTUAL);

	// set location
	if (file.location == null && location != null) {
		file.location = location;

		// mark the document as modified (and therefore savable) in case of a new, empty
		// but localized document
		if (!(await mousepad_util_query_exists(fs, location, true)))
			mousepad_file_invalidate_saved_state(file);
	}
	// reset location
	else if (file.location != null && location == null)
		file.location = null;
	// update location
	else if (file.location != null && location != null && !file.location.equal(location))
		file.location = location;

	// not a virtual change, such as when trying to save as
	if (type === MOUSEPAD_LOCATION_REAL && location != null) {
		// update read-only status
		const can_write = await mousepad_util_query_exists(fs, location, true) ? await query_can_write(fs, location, null) : null;
		if (can_write != null)
			mousepad_file_set_read_only(file, !can_write);
		else if (location.path == null && !/^admin:/i.test(location.uri))
			mousepad_file_set_read_only(file, true);
		else
			mousepad_file_set_read_only(file, false);

		// activate file monitoring with a delay, to not consider our own saving as
		// external modification after a save as
		g_timeout_add(file, file.settings.getUint('monitor-disabling-timer'), () => mousepad_file_set_monitor(file));

		// send a signal that the name has been changed
		file.emit('location-changed', location);
	}
}

export function mousepad_file_get_location(file: MousepadFile): MousepadGFile | null {
	return file.location;
}

export function mousepad_file_location_is_set(file: MousepadFile): boolean {
	return file.location != null && !file.temporary;
}

export function mousepad_file_get_path(file: MousepadFile): string | null {
	return file.location?.path ?? null;
}

export function mousepad_file_get_uri(file: MousepadFile): string | null {
	return file.location?.uri ?? null;
}

function mousepad_file_set_read_only(file: MousepadFile, readonly: boolean): void {
	if (file.readonly !== readonly) {
		// store new value
		file.readonly = readonly;

		// emit signal
		file.emit('readonly-changed', readonly);
	}
}

export function mousepad_file_get_read_only(file: MousepadFile): boolean {
	return file.readonly;
}

export function mousepad_file_invalidate_saved_state(file: MousepadFile): void {
	file.saved_state.text = null;
	file.buffer.setModified(true);
}

export function mousepad_file_is_savable(file: MousepadFile): boolean {
	return file.location == null || file.buffer.getModified();
}

export function mousepad_file_set_encoding(file: MousepadFile, encoding: number): void {
	if (file.encoding === encoding)
		return;

	// set new encoding
	file.encoding = encoding;

	// send a signal that the encoding has been changed
	file.emit('encoding-changed', file.encoding);
}

export function mousepad_file_get_encoding(file: MousepadFile): number {
	return file.encoding;
}

function mousepad_file_set_modified_unbuffered(file: MousepadFile): void {
	// the undo manager cannot undo an unbuffered modification, so the undo list is
	// cleared, otherwise undo could reach an unmodified state that was never saved
	file.buffer.beginNotUndoableAction?.();
	file.buffer.setModified(true);
	file.buffer.endNotUndoableAction?.();

	// emulate a buffer change to update its modified state if needed
	mousepad_file_buffer_changed(file);
}

export function mousepad_file_set_write_bom(file: MousepadFile, write_bom: boolean): void {
	if (!!file.write_bom === !!write_bom)
		return;

	// set new value
	file.write_bom = write_bom;

	// set the encoding to UTF-8 if not already compatible
	if (file.encoding !== MOUSEPAD_ENCODING_UTF_7
		&& file.encoding !== MOUSEPAD_ENCODING_UTF_8
		&& file.encoding !== MOUSEPAD_ENCODING_UTF_16BE
		&& file.encoding !== MOUSEPAD_ENCODING_UTF_16LE
		&& file.encoding !== MOUSEPAD_ENCODING_UTF_32BE
		&& file.encoding !== MOUSEPAD_ENCODING_UTF_32LE)
		mousepad_file_set_encoding(file, MOUSEPAD_ENCODING_UTF_8);

	mousepad_file_set_modified_unbuffered(file);
}

export function mousepad_file_get_write_bom(file: MousepadFile): boolean {
	return file.write_bom;
}

export function mousepad_file_get_buffer(file: MousepadFile): MousepadFileBuffer {
	return file.buffer;
}

export function mousepad_file_set_line_ending(file: MousepadFile, line_ending: number): void {
	if (file.line_ending === line_ending)
		return;

	file.line_ending = line_ending;
	mousepad_file_set_modified_unbuffered(file);
}

export function mousepad_file_get_line_ending(file: MousepadFile): number {
	return file.line_ending;
}

// without env.languages and a buffer that takes a language this only keeps
// the user_set_language bookkeeping
export function mousepad_file_set_language(file: MousepadFile, language_id: string | null): void {
	const manager = file.env.languages;

	// the language is set by the user
	if (language_id != null) {
		file.user_set_language = true;
		file.buffer.setLanguage?.(manager?.getLanguage(language_id) ?? null);

		return;
	}
	// exit if the user has already set the language during this session...
	else if (file.user_set_language)
		return;

	// ... or a previous one
	const data = file.location ? file.env.history?.recentGetLanguage?.(file.location) ?? null : null;
	if (data != null) {
		file.user_set_language = true;
		file.buffer.setLanguage?.(manager?.getLanguage(data) ?? null);

		return;
	}

	if (!manager || !file.buffer.setLanguage) return;

	// guess language from the first 255 characters
	const text = [...buffer_text(file.buffer)].slice(0, 255).join('');
	const guess = manager.contentTypeGuess?.(mousepad_file_get_path(file), new TextEncoder().encode(text)) ?? { type: 'application/octet-stream', uncertain: true };
	const basename = file.location?.getBasename() ?? null;
	file.buffer.setLanguage(manager.guessLanguage(basename, guess.uncertain ? null : guess.type));
}

export function mousepad_file_get_language(file: MousepadFile): string {
	const language = file.buffer.getLanguage?.() ?? null;

	return language != null && file.env.languages ? file.env.languages.getId(language) : MOUSEPAD_LANGUAGE_NONE;
}

export function mousepad_file_get_user_set_language(file: MousepadFile): boolean {
	return file.user_set_language;
}

export async function mousepad_file_open(file: MousepadFile, line: number, column: number, must_exist: boolean, ignore_bom: boolean, make_valid: boolean, error: GErrorRef | null): Promise<number> {
	const fs = file.env.fs;
	let location: MousepadGFile;
	let autosave_uri: string | null;
	let retval = ERROR_READING_FAILED;

	if (file.location == null) {
		file.log.critical('mousepad_file_open: assertion \'file->location != NULL\' failed');
		return 0;
	}

	// autosave restore
	if ((autosave_uri = (file.location.data.get('autosave-uri') as string | undefined) ?? null) != null) {
		location = MousepadGFile.newForUri(autosave_uri);

		// if autosaved file has a reference file on disk, load it first to init 'saved_state'
		if (!location.equal(file.location)) {
			file.location.data.delete('autosave-uri');
			await mousepad_file_open(file, line, column, must_exist, ignore_bom, make_valid, null);
			file.location.data.set('autosave-uri', autosave_uri);
		}
	} else {
		location = file.location;

		// update monitor location in case of a symlink (really useful only on reload,
		// but not very costly)
		if (file.monitor != null
			&& (file.symlink || (file.symlink = await mousepad_util_is_symlink(fs, file.location))))
			await mousepad_file_set_monitor(file);
	}

	// GError ** may be NULL (the autosave recursion passes NULL): failures are
	// still detected through a local error
	const local: GErrorRef = { value: null };
	const loaded = await g_file_load_contents(fs, location, local);

	// if the file does not exist and this is allowed, no problem
	if (loaded == null
		&& (error == null || local.value?.code === G_IO_ERROR_NOT_FOUND)
		&& !must_exist)
		return 0;

	if (loaded == null && error != null) {
		g_set_error(error, local.value!.domain, local.value!.code, local.value!.message);
		return retval;
	}

	// the file was sucessfully loaded; with a NULL error and must_exist the C
	// code goes on with uninitialized contents, an empty file here
	let contents: Uint8Array = loaded?.contents ?? new Uint8Array();
	let file_size = contents.length;
	const etag = loaded?.etag ?? null;

	// update etag
	file.etag = etag;

	// make sure the buffer is empty, in particular for reloading
	let [start, end] = file.buffer.getBounds();
	file.buffer.delete(start, end);

	failed: {
		if (file_size > 0) {
			// get the encoding charset
			let charset = mousepad_encoding_get_charset(file.encoding);

			// detect if there is a bom with the encoding type
			if (!ignore_bom) {
				const { encoding: bom_encoding, bom_length } = mousepad_encoding_read_bom(contents, file_size);
				if (bom_encoding !== MOUSEPAD_ENCODING_NONE) {
					// ask the user what to do if he has set an encoding different from default
					// (including with respect to GSettings, i.e. UTF-8 only); no dialog
					// available means the bom wins, as it does for any answer but Yes
					const bom_charset = mousepad_encoding_get_charset(bom_encoding)!;
					if (file.encoding === MOUSEPAD_ENCODING_UTF_8 || file.encoding === bom_encoding
						|| (await file.env.confirmEncoding?.(bom_charset, charset)) !== GTK_RESPONSE_YES) {
						// we've found a valid bom at the start of the contents
						file.write_bom = true;

						// advance the contents offset and decrease size: there may be null bytes
						file_size -= bom_length;
						contents = contents.slice(bom_length, bom_length + file_size);

						// set the detected encoding
						file.encoding = bom_encoding;
						charset = bom_charset;
					}
				}
			}

			// try to convert the contents if needed
			if (file.encoding !== MOUSEPAD_ENCODING_UTF_8) {
				const written = { value: 0 };
				const temp = g_convert(contents, file_size, 'UTF-8', charset, null, written, error);

				// check if the conversion succeed at least partially
				if (temp == null) {
					// set return value
					retval = ERROR_CONVERTING_FAILED;

					break failed;
				}
				// set new values
				file_size = written.value;
				contents = temp;
			}

			let endc = g_utf8_validate(contents, 0, file_size);
			if (endc !== file_size) {
				// leave when the encoding is not valid...
				if (!make_valid) {
					// set return value
					retval = ERROR_ENCODING_NOT_VALID;

					// set an error
					g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_ILLEGAL_SEQUENCE, 'Invalid byte sequence in conversion input');

					break failed;
				}
				// ... or make it valid and update location for end of valid data;
				// file_size keeps the length before the replacement characters,
				// so the unix branch below inserts a cut text, as upstream does
				contents = g_utf8_make_valid(contents, file_size);
				endc = g_utf8_validate(contents, 0, contents.length);
			}

			// bytes past the end read as the NUL terminator g_convert and
			// g_file_load_contents leave (after a bom, upstream reads past g_memdup)
			const at = (i: number) => (i < contents.length ? contents[i] : 0);

			// detect the line ending, based on the first eol we match
			for (let n = 0; n < endc; n = g_utf8_next_char(contents, n)) {
				if (contents[n] === 0x0a) {
					// set unix line ending
					file.line_ending = MOUSEPAD_EOL_UNIX;

					break;
				} else if (contents[n] === 0x0d) {
					// get next character
					n = g_utf8_next_char(contents, n);

					// set dos or mac line ending
					file.line_ending = (at(n) === 0x0a) ? MOUSEPAD_EOL_DOS : MOUSEPAD_EOL_MAC;

					break;
				}
			}

			// get the iter at the beginning of the document
			const iter = file.buffer.getStartIter();

			// insert the file contents in the buffer
			if (file.line_ending === MOUSEPAD_EOL_UNIX)
				buffer_insert(file.buffer, iter, contents, 0, Math.min(file_size, contents.length), file.log);
			else {
				let n = 0, m = 0;
				for (; n < endc; n = g_utf8_next_char(contents, n)) {
					if (contents[n] === 0x0d) {
						// insert the text in the buffer
						if (n - m > 0)
							buffer_insert(file.buffer, iter, contents, m, n, file.log);

						// advance the offset
						m = g_utf8_next_char(contents, n);

						// insert a new line when the document is not cr+lf
						if (at(m) !== 0x0a)
							file.buffer.insert(iter, '\n');
					}
				}

				// insert the remaining part
				if (n - m > 0)
					buffer_insert(file.buffer, iter, contents, m, n, file.log);
			}

			// place cursor at (line, column)
			file.env.placeCursor?.(file.buffer, line, column);
		}

		// assume everything when file
		retval = 0;

		// store the file status
		if (!file.temporary) {
			const can_write = await query_can_write(fs, location, error);
			if (can_write != null)
				mousepad_file_set_read_only(file, !can_write);
			// set return value
			else
				retval = ERROR_FILE_STATUS_FAILED;
		}
		// this is a new document with content from a template
		else
			file.etag = null;
	}

	// make sure the buffer is empty if we did not succeed
	if (retval !== 0) {
		[start, end] = file.buffer.getBounds();
		file.buffer.delete(start, end);
	}

	// guess and set the file's filetype/language
	mousepad_file_set_language(file, null);

	// this does not count as a modified buffer
	if (autosave_uri == null)
		file.buffer.setModified(false);

	return retval;
}

function mousepad_file_monitor_unblock(file: MousepadFile): boolean {
	if (file.monitor) file.monitor.blocked = Math.max(0, file.monitor.blocked - 1);

	return false;
}

async function mousepad_file_replace_contents(m_file: MousepadFile, file: MousepadGFile, contents: Uint8Array, etag: string | null, make_backup: boolean, error: GErrorRef | null): Promise<{ etag: string | null } | null> {
	const fs = m_file.env.fs;

	// suspend file monitoring
	const monitor = m_file.monitor;
	if (monitor != null) monitor.blocked++;

	// prevent g_file_replace_contents () from returning G_IO_ERROR_WRONG_ETAG when the
	// link target has been removed, https://gitlab.gnome.org/GNOME/glib/-/issues/2466
	if (await mousepad_util_is_symlink(fs, m_file.location)
		&& !(await mousepad_util_query_exists(fs, m_file.location, true)))
		etag = null;

	// replace contents
	const succeed = await g_file_replace_contents(fs, file, contents, etag, make_backup, error);

	if (monitor != null) {
		// update monitor location in case of a symlink
		if (succeed && (m_file.symlink || (m_file.symlink = await mousepad_util_is_symlink(fs, m_file.location)))) {
			monitor.blocked--;
			g_timeout_add(m_file, m_file.settings.getUint('monitor-disabling-timer'), () => mousepad_file_set_monitor(m_file));
		}
		// reactivate file monitoring with a delay, to not consider our own saving as
		// external modification
		else
			g_timeout_add(m_file, m_file.settings.getUint('monitor-disabling-timer'), () => mousepad_file_monitor_unblock(m_file));
	}

	return succeed;
}

// gchar **out_contents, gsize *out_length and gchar **out_eol come back as a
// record; null is the FALSE return with error set
function mousepad_file_prepare_save_contents(file: MousepadFile, error: GErrorRef | null): { contents: Uint8Array; eol: string | null } | null {
	// get buffer contents; strlen stops at a NUL as upstream
	let contents: Uint8Array = new TextEncoder().encode(buffer_text(file.buffer));
	const nul = contents.indexOf(0);
	if (nul >= 0) contents = contents.subarray(0, nul);
	let eol: string | null = null;

	// handle line endings
	if (file.line_ending === MOUSEPAD_EOL_MAC) {
		// replace the unix with a mac line ending
		contents = contents.map((b) => (b === 0x0a ? 0x0d : b));
	} else if (file.line_ending === MOUSEPAD_EOL_DOS) {
		// split the contents into chunks and join them with dos line endings in between
		const count = contents.reduce((n, b) => n + (b === 0x0a ? 1 : 0), 0);
		const joined = new Uint8Array(contents.length + count);
		let at = 0;
		for (const b of contents) {
			if (b === 0x0a) joined[at++] = 0x0d;
			joined[at++] = b;
		}
		contents = joined;
	}

	// add line ending at end of last line if not present
	let length = contents.length;
	if (length > 0 && file.settings.getBoolean('add-last-end-of-line')) {
		let add: number[] = [];
		switch (file.line_ending) {
			case MOUSEPAD_EOL_UNIX:
				if (contents[length - 1] !== 0x0a) {
					add = [0x0a];
					eol = '\n';
				}
				break;

			case MOUSEPAD_EOL_MAC:
				if (contents[length - 1] !== 0x0d) {
					add = [0x0d];
					eol = '\r';
				}
				break;

			case MOUSEPAD_EOL_DOS:
				if (contents[length - 1] !== 0x0a || (length > 1 && contents[length - 2] !== 0x0d)) {
					add = [0x0d, 0x0a];
					eol = '\r\n';
				}
				break;
		}
		if (add.length) {
			const grown = new Uint8Array(length + add.length);
			grown.set(contents);
			grown.set(add, length);
			contents = grown;
			length = grown.length;
		}
	}

	// convert to the encoding if different from UTF-8: must be done after the above
	if (file.encoding !== MOUSEPAD_ENCODING_UTF_8) {
		// get the charset
		const charset = mousepad_encoding_get_charset(file.encoding);
		if (charset == null) {
			g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_NO_CONVERSION, MOUSEPAD_MESSAGE_UNSUPPORTED_ENCODING);

			return null;
		}

		// convert the content to the user encoding
		const encoded = g_convert(contents, length, charset, 'UTF-8', null, null, error);

		// return if nothing was encoded
		if (encoded == null)
			return null;

		// set the new contents
		contents = encoded;
	}

	// add a bom at the start of the contents if needed; UTF-7 becomes UTF-8 here
	if (file.write_bom) {
		const bom = mousepad_encoding_write_bom(file.encoding, contents);
		file.encoding = bom.encoding;
		contents = bom.contents;
	}

	return { contents, eol };
}

export async function mousepad_file_save(file: MousepadFile, forced: boolean, error: GErrorRef | null): Promise<boolean> {
	// prepare save contents
	const prepared = mousepad_file_prepare_save_contents(file, error);
	if (prepared == null)
		return false;

	if (file.location == null) {
		file.log.critical('mousepad_file_save: assertion \'G_IS_FILE (file)\' failed');
		return false;
	}

	// write the buffer to the file
	const replaced = await mousepad_file_replace_contents(file, file.location, prepared.contents,
		(file.temporary || forced) ? null : file.etag,
		file.settings.getBoolean('make-backup'), error);
	if (replaced == null)
		return false;

	// update etag
	file.etag = replaced.etag;

	// add last eol if needed
	if (prepared.eol != null)
		file.buffer.insert(file.buffer.getEndIter(), prepared.eol);

	// everything has been saved
	file.buffer.setModified(false);

	// re-guess the filetype which could have changed
	mousepad_file_set_language(file, null);

	return true;
}

function mousepad_file_autosave_save_finish(file: MousepadFile, error: GError | null): void {
	if (error != null)
		file.log.warning('Autosave failed: ' + error.message);

	// decrease application use count in all cases
	file.env.application?.release();
}

function mousepad_file_autosave_save(file: MousepadFile): boolean {
	// autosave cancelled
	if (!file.autosave_scheduled)
		return false;

	// update autosave state right now, in particular to prevent any concurrent sync saving
	file.autosave_scheduled = 0;

	// prepare save contents
	const error: GErrorRef = { value: null };
	const prepared = mousepad_file_prepare_save_contents(file, error);
	if (prepared == null) {
		file.log.warning('Autosave failed: ' + error.value!.message);

		return false;
	}

	// increase application use count during async saving
	file.env.application?.hold();

	// save contents
	const location = file.autosave_location!;
	void g_file_replace_contents(file.env.fs, location, prepared.contents, null, false, error)
		.then(() => mousepad_file_autosave_save_finish(file, error.value));

	return false;
}

function mousepad_file_autosave_schedule(file: MousepadFile): void {
	// mainly a switch to the "modified" state, especially when the buffer changes
	// state without real modification: EOL change, BOM change...
	if (!file.buffer.getModified()) {
		// cancel any previous scheduled saving
		file.autosave_scheduled = 0;

		return;
	}

	if (!file.autosave_scheduled)
		file.autosave_scheduled = g_timeout_add(file, file.settings.getUint('autosave-timer') * 1000, () => mousepad_file_autosave_save(file));
}

function mousepad_file_autosave_delete_finish(file: MousepadFile, error: GError | null): void {
	if (error != null && error.code !== G_IO_ERROR_NOT_FOUND)
		file.log.warning('Autoremove failed: ' + error.message);

	// decrease application use count
	file.env.application?.release();
}

function mousepad_file_autosave_delete(file: MousepadFile): void {
	// only a switch to the "unmodified" state, i.e. when the file was regularly
	// saved, or changes were reverted by some means
	if (file.buffer.getModified())
		return;

	// increase application use count during async delete
	file.env.application?.hold();

	// delete file
	const error: GErrorRef = { value: null };
	void g_file_delete(file.env.fs, file.autosave_location!, error).then(() => mousepad_file_autosave_delete_finish(file, error.value));
}

// static guint autosave_id in mousepad_history_autosave_get_location
let autosave_id = 0;

// mousepad-history.c mousepad_history_autosave_get_location: AUTOSAVE_PREFIX
// "autosave-" plus the first id not taken by a restored session
export function mousepad_history_autosave_get_location(userDataDir: string, autosave_ids: Iterable<number> = []): MousepadGFile {
	const taken = new Set(autosave_ids);

	// update autosave id
	while (taken.has(autosave_id++))
		;

	// build location
	return MousepadGFile.newForPath(userDataDir.replace(/\/+$/, '') + '/Mousepad/autosave-' + (autosave_id - 1));
}

function mousepad_file_autosave_timer_changed(file: MousepadFile): void {
	const timer = file.settings.getUint('autosave-timer');

	// disabled -> enabled
	if (file.autosave_location == null && timer > 0) {
		// get autosave location
		const autosave_uri = (file.location?.data.get('autosave-uri') as string | undefined) ?? null;
		if (file.location != null && autosave_uri != null)
			file.autosave_location = MousepadGFile.newForUri(autosave_uri);
		else if (file.env.userDataDir != null)
			file.autosave_location = mousepad_history_autosave_get_location(file.env.userDataDir, file.env.history?.autosaveIds?.() ?? []);
		else
			return;

		// schedule a first saving if needed (autosave enabling after startup)
		if (file.buffer.getModified())
			mousepad_file_autosave_schedule(file);

		// connect to required signals to monitor buffer state
		file.autosaveHandlers.push(
			file.buffer.connect('changed', () => mousepad_file_autosave_schedule(file)),
			file.buffer.connect('modified-changed', () => mousepad_file_autosave_schedule(file)),
			file.buffer.connect('modified-changed', () => mousepad_file_autosave_delete(file)),
			file.buffer.connect('modified-changed', () => file.env.history?.sessionSave?.()));
	}
	// enabled -> disabled
	else if (file.autosave_location != null && timer === 0) {
		// reset autosave location
		file.autosave_location = null;

		// disconnect handlers
		for (const id of file.autosaveHandlers) file.buffer.disconnect(id);
		file.autosaveHandlers = [];
	}
}

export function mousepad_file_autosave_init(file: MousepadFile): void {
	// bind to the settings
	mousepad_file_autosave_timer_changed(file);
	const off = file.settings.connect?.('autosave-timer', () => mousepad_file_autosave_timer_changed(file));
	if (off) file.disconnects.push(off);
}

export function mousepad_file_autosave_location_is_set(file: MousepadFile): boolean {
	return file.autosave_location != null;
}

export function mousepad_file_autosave_get_uri(file: MousepadFile): string | null {
	return file.autosave_location?.uri ?? null;
}

export async function mousepad_file_autosave_save_sync(file: MousepadFile): Promise<boolean> {
	// file already saved
	if (!file.autosave_scheduled)
		return true;

	// update autosave state right now, in particular to prevent any concurrent async saving
	g_source_remove(file, file.autosave_scheduled);
	file.autosave_scheduled = 0;

	// handle error only in interactive mode
	const error: GErrorRef = { value: null };
	const perror = file.env.history?.sessionGetQuitting?.() === MOUSEPAD_SESSION_QUITTING_INTERACTIVE ? error : null;

	// prepare save contents
	const prepared = mousepad_file_prepare_save_contents(file, perror);
	if (prepared == null && perror != null) {
		file.env.showError?.(error.value!, MOUSEPAD_MESSAGE_IO_ERROR_SAVE);

		return false;
	}

	// save contents
	if (prepared != null
		&& (await g_file_replace_contents(file.env.fs, file.autosave_location!, prepared.contents, null, false, perror)) == null
		&& perror != null) {
		file.env.showError?.(error.value!, MOUSEPAD_MESSAGE_IO_ERROR_SAVE);

		return false;
	}

	return true;
}

// a GtkTextBuffer stand-in over a string, for callers without a vgtk buffer
// (the loadFile/saveFile wrappers): iters are code point offsets
export class MousepadStringBuffer {
	text = '';
	modified = false;
	private handlers = new Map<number, { name: string; callback: () => unknown }>();
	private next = 1;

	getBounds(): [{ offset: number }, { offset: number }] {
		return [this.getStartIter(), this.getEndIter()];
	}
	getStartIter(): { offset: number } {
		return { offset: 0 };
	}
	getEndIter(): { offset: number } {
		return { offset: [...this.text].length };
	}
	getSlice(start: { offset: number }, end: { offset: number }): string {
		return [...this.text].slice(start.offset, end.offset).join('');
	}
	delete(start: { offset: number }, end: { offset: number }): void {
		const chars = [...this.text];
		if (end.offset <= start.offset) return;
		chars.splice(start.offset, end.offset - start.offset);
		this.text = chars.join('');
		end.offset = start.offset;
		this.emit('changed');
	}
	insert(iter: { offset: number }, text: string): void {
		const chars = [...this.text];
		const added = [...text];
		chars.splice(iter.offset, 0, ...added);
		this.text = chars.join('');
		iter.offset += added.length;
		this.emit('changed');
	}
	getCharCount(): number {
		return [...this.text].length;
	}
	getModified(): boolean {
		return this.modified;
	}
	setModified(modified: boolean): void {
		if (modified === this.modified) return;
		this.modified = modified;
		this.emit('modified-changed');
	}
	connect(name: string, callback: () => unknown): number {
		this.handlers.set(this.next, { name, callback });
		return this.next++;
	}
	disconnect(id: number): void {
		this.handlers.delete(id);
	}
	private emit(name: string): void {
		for (const handler of [...this.handlers.values()]) if (handler.name === name) handler.callback();
	}
}

// What mousepad.worker.ts loaded, per path, so a save writes the file back in
// its encoding, line ending and bom instead of UTF-8 LF
export interface MousepadFileFormat {encoding:number;line_ending:number;write_bom:boolean}
export interface MousepadFileVersion {etag:string|null;exists:boolean}
export interface MousepadLoadedDocument {text:string;modified:boolean;format:MousepadFileFormat;version:MousepadFileVersion;readOnly:boolean}
const loadedFormats = new Map<string, MousepadFileFormat>();
export function defaultFileFormat(settings:MousepadFileSettings=mousepadFileDefaultSettings):MousepadFileFormat{
	return {encoding:mousepad_encoding_get_default(settings.getString('default-encoding')),line_ending:MOUSEPAD_EOL_UNIX,write_bom:false};
}
export async function documentFileVersion(fs:MousepadFileSystem,path:string):Promise<MousepadFileVersion>{
	try{
		const info=await fs.stat(path);
		if(info.directory)throw Object.assign(Error('Target is a directory: '+path),{code:'EISDIR'});
		return {etag:create_etag(info),exists:true};
	}catch(error){
		if(errnoOf(error)!=='ENOENT')throw error;
		// A dangling link is still an existing directory entry.
		if(fs.lstat){
			try{await fs.lstat(path);return {etag:null,exists:true};}
			catch(cause){if(errnoOf(cause)!=='ENOENT')throw cause;}
		}
		return {etag:null,exists:false};
	}
}
export function sameFileVersion(a:MousepadFileVersion,b:MousepadFileVersion):boolean{
	return a.exists===b.exists&&a.etag===b.etag;
}
const formatOf=(file:MousepadFile):MousepadFileFormat=>({encoding:file.encoding,line_ending:file.line_ending,write_bom:file.write_bom});


function errorFromGError(gerror: GError): Error {
	return Object.assign(Error(gerror.message), { gioDomain: gerror.domain, gioCode: gerror.code });
}

// mousepad_window_open_file: the chooser requires an existing file, while
// application_open permits a named empty document for a missing file.
export async function loadDocumentFile(fs: MousepadFileSystem, path: string, settings?: MousepadFileSettings, options: { mustExist?: boolean; encoding?: number; userSetEncoding?: boolean; confirmEncoding?: MousepadFileEnv['confirmEncoding'] } = {}): Promise<MousepadLoadedDocument> {
	const buffer = new MousepadStringBuffer();
	const file = mousepad_file_new(buffer, { fs, settings, confirmEncoding: options.confirmEncoding });
	try {
		await mousepad_file_set_location(file, MousepadGFile.newForPath(path), MOUSEPAD_LOCATION_REVERT);
		if (options.encoding !== undefined) mousepad_file_set_encoding(file, options.encoding);
		const error: GErrorRef = { value: null };
		const result = await mousepad_file_open(file, 0, 0, options.mustExist ?? true, false, options.userSetEncoding ?? false, error);
		if (result !== 0) throw errorFromGError(error.value ?? { domain: G_IO_ERROR, code: G_IO_ERROR_FAILED, message: 'Failed to open the document' });
		const format=formatOf(file);
		return {text:buffer.text,modified:buffer.getModified(),format,version:{etag:file.etag,exists:file.etag!==null||!buffer.getModified()},readOnly:file.readonly};
	} finally {
		mousepad_file_finalize(file);
	}
}

export async function loadFile(fs: MousepadFileSystem, path: string, settings?: MousepadFileSettings): Promise<string> {
	const loaded=await loadDocumentFile(fs,path,settings);loadedFormats.set(path,loaded.format);return loaded.text;
}

// mousepad_file_save, forced: the externally modified dialog that answers
// G_IO_ERROR_WRONG_ETAG is not translated, so the etag is not checked;
// add-last-end-of-line and make-backup keep their gschema defaults (false)
export async function saveFile(fs: MousepadFileSystem, path: string, text: string, settings?: MousepadFileSettings): Promise<void> {
	const buffer = new MousepadStringBuffer();
	buffer.text = text;
	const file = mousepad_file_new(buffer, { fs, settings });
	try {
		file.location = MousepadGFile.newForPath(path);
		const format = loadedFormats.get(path);
		if (format) {
			file.encoding = format.encoding;
			file.line_ending = format.line_ending;
			file.write_bom = format.write_bom;
		}
		const error: GErrorRef = { value: null };
		if (!(await mousepad_file_save(file, true, error))) throw errorFromGError(error.value!);
	} finally {
		mousepad_file_finalize(file);
	}
}

// mousepad_window_action_save / save_as: the version and format belong to the
// document, not the pathname (two independent editors may open one file).
export async function saveDocumentFile(fs:MousepadFileSystem,path:string,text:string,format:MousepadFileFormat,expected:MousepadFileVersion,settings?:MousepadFileSettings):Promise<{format:MousepadFileFormat;version:MousepadFileVersion;text:string}>{
	const conflict=()=>errorFromGError({domain:G_IO_ERROR,code:G_IO_ERROR_WRONG_ETAG,message:'The file was externally modified'});
	const actual=await documentFileVersion(fs,path);
	if(!sameFileVersion(expected,actual))throw conflict();
	const buffer=new MousepadStringBuffer();buffer.text=text;
	const file=mousepad_file_new(buffer,{fs,settings});
	try{
		file.location=MousepadGFile.newForPath(path);
		file.encoding=format.encoding;file.line_ending=format.line_ending;file.write_bom=format.write_bom;file.etag=expected.etag;
		const error:GErrorRef={value:null};
		if(!expected.exists&&fs.create){
			// GIO's O_CREAT|O_EXCL path: never replace a file created while
			// the chooser was open. Use the exact same byte preparation.
			const prepared=mousepad_file_prepare_save_contents(file,error);
			if(!prepared)throw errorFromGError(error.value!);
			try{await fs.create(path,{exclusive:true,bytes:prepared.contents});}
			catch(cause){if(errnoOf(cause)==='EEXIST')throw conflict();throw cause;}
			file.etag=(await documentFileVersion(fs,path)).etag;
			if(prepared.eol)buffer.insert(buffer.getEndIter(),prepared.eol);
		}else if(!await mousepad_file_save(file,false,error))throw errorFromGError(error.value!);
		// The file layer may append a final EOL; editor text uses normalized LF.
		return {format:formatOf(file),version:{etag:file.etag,exists:true},text:buffer.text===text?text:text+'\n'};
	}finally{mousepad_file_finalize(file);}
}
