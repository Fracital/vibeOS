// xfdesktop common/xfdesktop-mime-type.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Pure plus the guest file system. The content type is the guest MIME
// database's glob match (PlatformServices.fs.stat, GuestMimeGlobs over
// /usr/share/mime/globs2); GIO would also sniff file contents with the magic
// rules, which the guest helpers do not have, so a name no glob matches is
// application/octet-stream here.
// ENABLE_VIDEO_BACKDROP is not defined: video_mime_type_list and
// xfdesktop_file_has_video_mime_type are left out.
import type { FileSystem } from '../../../vgtk/platform/index.ts';

// gdk_pixbuf_get_formats () of the wasm gdk-pixbuf: builtin_loaders png
// and gif and no loaders.cache in the guest rootfs (meson-info of
// xfce-demo/build/gdk-pixbuf-wasm-devbox: builtin_loaders ['png', 'gif'],
// others, jpeg, tiff disabled), with the mime_types of io-png.c and
// io-gif.c.
export const GDK_PIXBUF_FORMAT_MIME_TYPES: readonly (readonly string[])[] = [
	['image/png'],
	['image/gif'],
];

let pixbufMimeTypeSet: Set<string> | null = null;

// xfdesktop-mime-type.c xfdesktop_get_file_mime_type
export async function xfdesktopGetFileMimeType(fs: Pick<FileSystem, 'stat'>, file: string): Promise<string | null> {
	let info;
	try {
		info = await fs.stat(file);
	} catch {
		return null;
	}
	return info.mimeType ?? 'application/octet-stream';
}

// xfdesktop-mime-type.c build_pixbuf_mime_type_set
function buildPixbufMimeTypeSet(): void {
	if (pixbufMimeTypeSet != null) {
		console.error('build_pixbuf_mime_type_set: assertion \'pixbuf_mime_type_set == NULL\' failed');
		return;
	}
	pixbufMimeTypeSet = new Set();
	for (const mimetypes of GDK_PIXBUF_FORMAT_MIME_TYPES) {
		for (const mimetype of mimetypes) pixbufMimeTypeSet.add(mimetype);
	}
}

// xfdesktop-mime-type.c is_pixbuf_mimetype
export function isPixbufMimetype(mimetype: string): boolean {
	if (pixbufMimeTypeSet == null) buildPixbufMimeTypeSet();
	return pixbufMimeTypeSet!.has(mimetype);
}

/** The GtkFileFilter calls xfdesktop_media_mime_type_to_filter makes. */
export interface GtkFileFilterLike {
	addPixbufFormats(): void;
	addMimeType(mimeType: string): void;
}

// xfdesktop-mime-type.c xfdesktop_media_mime_type_to_filter
export function xfdesktopMediaMimeTypeToFilter(filter: GtkFileFilterLike): void {
	filter.addPixbufFormats();
	// ENABLE_VIDEO_BACKDROP: video_mime_type_list is not added
}

// xfdesktop-mime-type.c xfdesktop_file_has_media_mime_type
export async function xfdesktopFileHasMediaMimeType(fs: Pick<FileSystem, 'stat'>, file: string): Promise<boolean> {
	const fileMimetype = await xfdesktopGetFileMimeType(fs, file);
	if (fileMimetype == null) return false;
	let has = false;
	if (!has) has = isPixbufMimetype(fileMimetype);
	// ENABLE_VIDEO_BACKDROP: no video_mime_type_list check
	return has;
}
