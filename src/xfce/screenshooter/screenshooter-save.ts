// xfce4-screenshooter 1.11.1, lib/screenshooter-dialogs.c: cb_progress_upload
// through save_screenshot_to_remote_location and screenshooter_save_screenshot(_to),
// lib/screenshooter-utils.c: screenshooter_restrict_file_permission
// (GPL-2.0-or-later). The pixbuf saver is gdk-pixbuf's gdk_pixbuf_savev.
import { screenshooterGetImageFormats, screenshooterImageFormatMatchExtension, type WritableFormat } from './screenshooter-format.ts';
import { screenshooterIsRemoteUri } from './screenshooter-utils.ts';

// g_build_filename with "/" (GLib gutils.c g_build_path_va).
export function gBuildFilename(...elements: string[]): string {
	let result = '', isFirst = true, haveLeading = false, singleElement: string | null = null, lastTrailing = '';
	for (const element of elements) {
		if (!element) continue;
		let start = 0, end = element.length;
		while (element.startsWith('/', start)) start++;
		while (end > start && element[end - 1] === '/') end--;
		let trailing = end;
		while (trailing > 0 && element[trailing - 1] === '/') trailing--;
		if (!haveLeading) {
			if (trailing <= start) singleElement = element;
			result += element.slice(0, start);
			haveLeading = true;
		} else singleElement = null;
		lastTrailing = element.slice(trailing);
		if (end === start) continue;
		if (!isFirst) result += '/';
		result += element.slice(start, end);
		isFirst = false;
	}
	if (singleElement !== null) return singleElement;
	return result + lastTrailing;
}
// g_filename_from_uri for a local file: URI. Returns null where GLib does.
export function gFilenameFromUri(uri: string): string | null {
	const match = /^file:(\/\/[^/]*)?(\/.*)?$/i.exec(uri);
	if (!match || !match[2]) return null;
	const host = match[1]?.slice(2) ?? '';
	if (host && host !== 'localhost') return null;
	const path = match[2];
	if (/%(?![0-9a-fA-F]{2})/.test(path)) return null;
	// g_unescape_uri_string rejects an escaped NUL or "/"
	if (/%00|%2f/i.test(path)) return null;
	const raw = new TextEncoder().encode(path), bytes: number[] = [];
	for (let i = 0; i < raw.length; i++) {
		if (raw[i] === 37) { bytes.push(parseInt(String.fromCharCode(raw[i + 1], raw[i + 2]), 16)); i += 2; }
		else bytes.push(raw[i]);
	}
	return new TextDecoder().decode(new Uint8Array(bytes));
}
// g_filename_to_uri: keep unreserved characters and "/", escape the rest.
export function gFilenameToUri(path: string): string {
	const allowed = /[A-Za-z0-9\-._~!$&'()*+,;=:@/]/;
	let out = 'file://';
	for (const byte of new TextEncoder().encode(path)) {
		const c = String.fromCharCode(byte);
		out += byte < 128 && allowed.test(c) ? c : '%' + byte.toString(16).toUpperCase().padStart(2, '0');
	}
	return out;
}
// g_file_new_for_commandline_arg: a URI stays a URI, a path is made absolute
// against the working directory and turned into a file: URI.
export function commandlineUri(arg: string, cwd: string): string {
	if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(arg)) return arg;
	const absolute = arg.startsWith('/') ? arg : cwd.replace(/\/$/, '') + '/' + arg;
	const parts: string[] = [];
	for (const part of absolute.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') parts.pop(); else parts.push(part);
	}
	return gFilenameToUri('/' + parts.join('/'));
}
const basename = (path: string) => { const trimmed = path.replace(/\/+$/, ''); return trimmed.slice(trimmed.lastIndexOf('/') + 1) || '/'; };
const dirname = (path: string) => { const i = path.replace(/\/+$/, '').lastIndexOf('/'); return i <= 0 ? '/' : path.slice(0, i); };
export interface SaveServices {
	formats: readonly WritableFormat[];
	tmpDir: string;
	// gdk_pixbuf_savev: the encoder for a gdk-pixbuf type
	encode(png: Uint8Array, type: string): Promise<Uint8Array>;
	writeFile(path: string, bytes: Uint8Array): Promise<void>;
	unlink(path: string): Promise<void>;
	exists(path: string): Promise<boolean>;
	directoryExists(path: string): Promise<boolean>;
	// the owner user name of a directory, or null when g_file_query_info fails
	ownerOf(path: string): Promise<string | null | undefined>;
	userName: string;
	chmod600(path: string): Promise<void>;
	warning(message: string): void;
	// screenshooter_error: stderr line and the modal message dialog
	error(markup: string): Promise<void>;
	saveDialog(options: SaveDialogOptions): Promise<string | null>;
	transfer(options: TransferOptions): Promise<void>;
}
export interface SaveDialogOptions {
	title: string; folderUri: string; currentName: string; extension: string; preview: boolean;
	formats: {id: string; name: string}[];
}
export interface TransferOptions {
	parentUri: string;
	// g_file_copy_async on a destination with no GVfs backend
	copy(): Promise<string | null>;
}
// screenshooter_restrict_file_permission
export async function screenshooterRestrictFilePermission(path: string, services: SaveServices): Promise<void> {
	const owner = await services.ownerOf(dirname(path));
	if (owner === null) { services.warning('Failed to query file info: ' + path); return; }
	if (services.userName !== owner) {
		// g_fopen (path, "w"), g_chmod (path, 0600), fclose
		try { await services.writeFile(path, new Uint8Array()); await services.chmod600(path); } catch { /* fopen failure is not checked upstream */ }
	}
}
const errnoText: Record<string, string> = {ENOENT: 'No such file or directory', EACCES: 'Permission denied', EISDIR: 'Is a directory', ENOTDIR: 'Not a directory', EROFS: 'Read-only file system', ENOSPC: 'No space left on device'};
function errnoMessage(error: unknown): string {
	const e = error as {code?: string; message?: string};
	if (e?.code && errnoText[e.code]) return errnoText[e.code];
	const match = /\b(ENOENT|EACCES|EISDIR|ENOTDIR|EROFS|ENOSPC)\b/.exec(String(e?.message ?? error));
	return match ? errnoText[match[1]] : String(e?.message ?? error);
}
// gdk_pixbuf_savev on the session's gdk-pixbuf build, with the type chosen
// from the extension. Returns the GError message, or null on success.
async function gdkPixbufSavev(png: Uint8Array, path: string, type: string, services: SaveServices): Promise<string | null> {
	let bytes: Uint8Array;
	try { bytes = await services.encode(png, type); } catch (error) {
		// the file is opened before the module lookup and unlinked on failure
		try { await services.writeFile(path, new Uint8Array()); await services.unlink(path); }
		catch (open) { return 'Failed to open “' + path + '” for writing: ' + errnoMessage(open); }
		return String((error as Error).message ?? error);
	}
	try { await services.writeFile(path, bytes); }
	catch (open) { return 'Failed to open “' + path + '” for writing: ' + errnoMessage(open); }
	return null;
}
// save_screenshot_to_local_path
export async function saveScreenshotToLocalPath(png: Uint8Array, savePath: string, services: SaveServices): Promise<string | null> {
	let type = 'png';
	for (const format of screenshooterGetImageFormats(services.formats)) {
		if (!format.supported) continue;
		if (screenshooterImageFormatMatchExtension(format, savePath)) { type = format.type; break; }
	}
	// Restrict file permission if not saved in a user-owned directory
	await screenshooterRestrictFilePermission(savePath, services);
	const error = await gdkPixbufSavev(png, savePath, type, services);
	if (error === null) return savePath;
	await services.error(error);
	return null;
}
// save_screenshot_to_remote_location: GIO has no remote backends in the
// session (no GVfs), so g_file_new_for_uri gives a GDummyFile and the copy
// fails in g_file_replace with G_IO_ERROR_NOT_SUPPORTED.
export async function saveScreenshotToRemoteLocation(png: Uint8Array, saveUri: string, services: SaveServices): Promise<void> {
	const withoutQuery = saveUri.replace(/[?#].*$/, '');
	const afterScheme = withoutQuery.replace(/^[A-Za-z][A-Za-z0-9+.-]*:(\/\/[^/]*)?/, '');
	const saveBasename = basename(decodeURIComponent(afterScheme || '/'));
	const savePath = gBuildFilename(services.tmpDir, saveBasename);
	const schemeAuthority = /^[A-Za-z][A-Za-z0-9+.-]*:(\/\/[^/]*)?/.exec(withoutQuery)?.[0] ?? '';
	const parentPath = dirname(afterScheme || '/');
	const parentUri = schemeAuthority + (parentPath.endsWith('/') ? parentPath : parentPath + '/');
	await saveScreenshotToLocalPath(png, savePath, services);
	await services.transfer({parentUri, copy: async () => {
		if (!await services.exists(savePath)) return 'Error when getting information for file “' + savePath + '”: No such file or directory';
		return 'Operation not supported';
	}});
	try { await services.unlink(savePath); } catch { /* g_file_delete errors are ignored */ }
}
// screenshooter_save_screenshot_to
export async function screenshooterSaveScreenshotTo(png: Uint8Array, saveUri: string, services: SaveServices): Promise<string | null> {
	if (!screenshooterIsRemoteUri(saveUri)) {
		const path = gFilenameFromUri(saveUri);
		// gdk_pixbuf_savev returns FALSE without a GError for a NULL path
		if (path === null) return null;
		return saveScreenshotToLocalPath(png, path, services);
	}
	await saveScreenshotToRemoteLocation(png, saveUri, services);
	return null;
}
// screenshooter_save_screenshot
export async function screenshooterSaveScreenshot(png: Uint8Array, directory: string, filename: string, extension: string, saveDialog: boolean, showPreview: boolean, services: SaveServices): Promise<string | null> {
	const saveUri = gBuildFilename(directory, filename);
	if (!saveDialog) return screenshooterSaveScreenshotTo(png, saveUri, services);
	const formats = screenshooterGetImageFormats(services.formats).filter(f => f.supported).map(f => ({id: f.extensions[0], name: f.name}));
	const chosen = await services.saveDialog({title: 'Save screenshot as...', folderUri: directory, currentName: filename, extension, preview: showPreview, formats});
	if (chosen === null) return null;
	return screenshooterSaveScreenshotTo(png, chosen, services);
}
