// upstream common/xfce-notify-log-util.c, xfce4-notifyd 9031cd94
// Copyright (c) 2016 Simon Steinbeiss, 2023 Brian Tarricone;
// GPL-2.0-only, see COPYING.
// GdkPixbuf and GDesktopAppInfo adapters are replaced by worker data and
// vgtk services. The GKeyFile, GDateTime ISO 8601 and GTimeZone adapters at
// the end follow GLib 2.86 (gkeyfile.c, gdatetime.c, gtimezone.c), which
// the wasm daemon links; xfce-notify-log.c needs them for the keyfile
// migration and the stored tz_identifier column.

import type { DesktopEntry, FileSystem } from '../../vgtk/platform/types.ts';

export interface ImageDataHint {
	width: number;
	height: number;
	rowstride: number;
	hasAlpha: boolean;
	bitsPerSample: number;
	channels: number;
	data: Uint8Array;
}

export function pixbufFromImageData(imageData: unknown): ImageDataHint | null {
	if (!Array.isArray(imageData) || imageData.length !== 7) return null;
	const [width, height, rowstride, hasAlpha, bitsPerSample, channels, pixelData] = imageData;
	if (![width, height, rowstride, bitsPerSample, channels].every(Number.isSafeInteger) ||
		width <= 0 || height <= 0 || typeof hasAlpha !== 'boolean' ||
		bitsPerSample !== 8 || channels !== (hasAlpha ? 4 : 3) ||
		rowstride < width * channels) return null;

	// Bound untrusted D-Bus input before allocation. GdkPixbuf only accepts
	// RGB/RGBA, and the browser does not need more than this many pixels.
	const correctLength = (height - 1) * rowstride + width * Math.ceil(channels * bitsPerSample / 8);
	if (!Number.isSafeInteger(correctLength) || correctLength > 32 * 1024 * 1024) return null;
	if (!(pixelData instanceof Uint8Array) &&
		(!Array.isArray(pixelData) || !pixelData.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255))) {
		return null;
	}
	if (pixelData.length !== correctLength) return null;
	return { width, height, rowstride, hasAlpha, bitsPerSample, channels, data: Uint8Array.from(pixelData) };
}

// Browser adapter for gdk_pixbuf: PNG encoding without a DOM or canvas.
// CompressionStream writes the zlib stream required by PNG IDAT.
function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; ++bit) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(data.length + 12);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	out.set(new TextEncoder().encode(type), 4);
	out.set(data, 8);
	view.setUint32(data.length + 8, crc32(out.subarray(4, data.length + 8)));
	return out;
}

export async function pixbufToPng(pixbuf: ImageDataHint): Promise<Uint8Array> {
	const { width, height, rowstride, channels, data } = pixbuf;
	const rowBytes = width * channels;
	const rows = new Uint8Array((rowBytes + 1) * height);
	for (let y = 0; y < height; ++y) {
		rows.set(data.subarray(y * rowstride, y * rowstride + rowBytes), y * (rowBytes + 1) + 1);
	}
	const compressed = new Uint8Array(await new Response(new Blob([rows]).stream()
		.pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
	const header = new Uint8Array(13);
	const headerView = new DataView(header.buffer);
	headerView.setUint32(0, width);
	headerView.setUint32(4, height);
	header[8] = 8;
	header[9] = pixbuf.hasAlpha ? 6 : 2;
	const parts = [
		new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk('IHDR', header), chunk('IDAT', compressed), chunk('IEND', new Uint8Array()),
	];
	const png = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		png.set(part, offset);
		offset += part.length;
	}
	return png;
}

export async function pixbufDataUrl(pixbuf: ImageDataHint): Promise<string> {
	const bytes = await pixbufToPng(pixbuf);
	let text = '';
	for (let offset = 0; offset < bytes.length; offset += 16384) {
		text += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
	}
	return 'data:image/png;base64,' + btoa(text);
}

export function getDesktopIcon(desktopId: string, entries: readonly DesktopEntry[]): string | null {
	const id = desktopId + '.desktop';
	const exact = entries.find((entry) => entry.id === id || entry.id === desktopId);
	if (exact?.icon) return exact.icon;
	// GIO search ranking is not exposed by garcon; preserve exact ID before
	// falling back to the first matching entry.
	const normalized = desktopId.toLowerCase();
	return entries.find((entry) => entry.icon &&
		(entry.id.toLowerCase().includes(normalized) || entry.name.toLowerCase().includes(normalized)))?.icon ?? null;
}

export function iconFilePath(iconName: string): string | null {
	if (iconName.startsWith('/')) return iconName;
	if (iconName.startsWith('file://')) {
		try {
			const url = new URL(iconName);
			if (url.hostname === '' || url.hostname === 'localhost') return decodeURIComponent(url.pathname);
		} catch {
			return null;
		}
	}
	return null;
}

// The GVariant tuple (iiibiiay) has three int32 fields, one byte boolean,
// padding to four-byte alignment, two int32 fields and the final byte array.
// The final variable-length member needs no framing offset. Guest GLib is
// little endian. Hash this representation, not the PNG or D-Bus wire bytes.
export function serializeImageVariant(pixbuf: ImageDataHint): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(24 + pixbuf.data.length);
	const view = new DataView(bytes.buffer);
	view.setInt32(0, pixbuf.width, true);
	view.setInt32(4, pixbuf.height, true);
	view.setInt32(8, pixbuf.rowstride, true);
	bytes[12] = pixbuf.hasAlpha ? 1 : 0;
	view.setInt32(16, pixbuf.bitsPerSample, true);
	view.setInt32(20, pixbuf.channels, true);
	bytes.set(pixbuf.data, 24);
	return bytes;
}

// glib/gvariant-serialiser.c normal form, little endian, for the values the
// vgtk bus decodes: numbers, booleans, bigint for x/t, strings, arrays for
// a/()/{} (dict entries as [key, value]) and { signature, value } for v.
function variantTypes(signature: string): string[] {
	const types: string[] = [];
	let i = 0;
	while (i < signature.length) {
		const start = i;
		while (signature[i] === 'a' || signature[i] === 'm') ++i;
		if (signature[i] === '(' || signature[i] === '{') {
			let depth = 0;
			do {
				if (signature[i] === '(' || signature[i] === '{') ++depth;
				else if (signature[i] === ')' || signature[i] === '}') --depth;
				++i;
			} while (depth > 0 && i < signature.length);
			if (depth) throw Error('Invalid GVariant type ' + signature);
		} else if (i < signature.length) ++i;
		else throw Error('Invalid GVariant type ' + signature);
		types.push(signature.slice(start, i));
	}
	return types;
}

const basicSizes: Record<string, number> = { y: 1, b: 1, n: 2, q: 2, i: 4, u: 4, h: 4, x: 8, t: 8, d: 8 };

function variantAlignment(type: string): number {
	const t = type[0];
	if (t in basicSizes) return basicSizes[t];
	if (t === 'v') return 8;
	if (t === 'a' || t === 'm') return variantAlignment(type.slice(1));
	if (t === '(' || t === '{') return Math.max(1, ...variantTypes(type.slice(1, -1)).map(variantAlignment));
	return 1;
}

// null for variable-size types.
function variantFixedSize(type: string): number | null {
	const t = type[0];
	if (t in basicSizes) return basicSizes[t];
	if (t !== '(' && t !== '{') return null;
	const members = variantTypes(type.slice(1, -1));
	if (!members.length) return 1;
	let offset = 0;
	for (const member of members) {
		const size = variantFixedSize(member);
		if (size === null) return null;
		offset = alignUp(offset, variantAlignment(member)) + size;
	}
	return alignUp(offset, variantAlignment(type));
}

const alignUp = (offset: number, alignment: number) => (offset + alignment - 1) & -alignment;

function offsetSize(size: number): number {
	return size > 0xffffffff ? 8 : size > 0xffff ? 4 : size > 0xff ? 2 : size > 0 ? 1 : 0;
}

function totalSize(body: number, offsets: number): number {
	for (const size of [1, 2, 4]) if (body + size * offsets <= 2 ** (8 * size) - 1) return body + size * offsets;
	return body + 8 * offsets;
}

function concat(parts: { at: number; bytes: Uint8Array }[], size: number): Uint8Array {
	const out = new Uint8Array(size);
	for (const { at, bytes } of parts) out.set(bytes, at);
	return out;
}

function writeOffset(out: Uint8Array, at: number, value: number, size: number): void {
	for (let i = 0; i < size; ++i) out[at + i] = Math.floor(value / 2 ** (8 * i)) & 0xff;
}

export function serializeVariant(type: string, value: unknown): Uint8Array {
	const t = type[0];
	if (t in basicSizes) {
		const out = new Uint8Array(basicSizes[t]);
		const view = new DataView(out.buffer);
		if (t === 'y') out[0] = Number(value);
		else if (t === 'b') out[0] = value ? 1 : 0;
		else if (t === 'n') view.setInt16(0, Number(value), true);
		else if (t === 'q') view.setUint16(0, Number(value), true);
		else if (t === 'i') view.setInt32(0, Number(value), true);
		else if (t === 'u' || t === 'h') view.setUint32(0, Number(value), true);
		else if (t === 'x') view.setBigInt64(0, BigInt(value as bigint), true);
		else if (t === 't') view.setBigUint64(0, BigInt(value as bigint), true);
		else view.setFloat64(0, Number(value), true);
		return out;
	}
	if (t === 's' || t === 'o' || t === 'g') {
		const text = new TextEncoder().encode(String(value));
		return concat([{ at: 0, bytes: text }], text.length + 1);
	}
	if (t === 'v') {
		const inner = value as { signature: string; value: unknown };
		const child = serializeVariant(inner.signature, inner.value);
		const name = new TextEncoder().encode(inner.signature);
		return concat([{ at: 0, bytes: child }, { at: child.length + 1, bytes: name }], child.length + 1 + name.length);
	}
	if (t === 'a') {
		const element = type.slice(1);
		const items = Array.from(value as ArrayLike<unknown>);
		const parts: { at: number; bytes: Uint8Array }[] = [];
		const fixed = variantFixedSize(element);
		const alignment = variantAlignment(element);
		let offset = 0;
		const ends: number[] = [];
		for (const item of items) {
			offset = alignUp(offset, alignment);
			const bytes = serializeVariant(element, item);
			parts.push({ at: offset, bytes });
			offset += bytes.length;
			ends.push(offset);
		}
		if (fixed !== null) return concat(parts, offset);
		const size = totalSize(offset, items.length);
		const out = concat(parts, size);
		const width = offsetSize(size);
		ends.forEach((end, i) => writeOffset(out, offset + i * width, end, width));
		return out;
	}
	if (t === '(' || t === '{') {
		const members = variantTypes(type.slice(1, -1));
		const values = value as unknown[];
		const fixed = variantFixedSize(type);
		const parts: { at: number; bytes: Uint8Array }[] = [];
		const ends: number[] = [];
		let offset = 0;
		members.forEach((member, i) => {
			offset = alignUp(offset, variantAlignment(member));
			const bytes = serializeVariant(member, values[i]);
			parts.push({ at: offset, bytes });
			offset += bytes.length;
			if (i < members.length - 1 && variantFixedSize(member) === null) ends.push(offset);
		});
		if (fixed !== null) return concat(parts, fixed);
		const size = totalSize(offset, ends.length);
		const out = concat(parts, size);
		const width = offsetSize(size);
		// framing offsets run backwards from the end, first member last.
		ends.forEach((end, i) => writeOffset(out, size - (i + 1) * width, end, width));
		return out;
	}
	throw Error('Unsupported GVariant type ' + type);
}

// The image-data hint as the daemon received it: a { signature, value }
// variant of any type, or a bare (iiibiiay) tuple.
function imageHintVariant(imageData: unknown): { signature: string; value: unknown } {
	if (imageData && typeof imageData === 'object' && !Array.isArray(imageData) && 'signature' in imageData && 'value' in imageData) {
		return imageData as { signature: string; value: unknown };
	}
	return { signature: '(iiibiiay)', value: imageData };
}

async function sha1(bytes: Uint8Array): Promise<string> {
	const hash = await crypto.subtle.digest('SHA-1', Uint8Array.from(bytes));
	return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
}

// glib g_get_user_cache_dir. A relative XDG_CACHE_HOME would resolve against
// the daemon's cwd, which the worker does not have.
export function userCacheDir(env: Readonly<Record<string, string>>): string {
	const cache = env.XDG_CACHE_HOME || (env.HOME ? env.HOME + '/.cache' : '');
	if (!cache.startsWith('/')) throw Error('notifyd requires guest HOME or XDG_CACHE_HOME');
	return cache.replace(/\/+$/, '');
}

// common/xfce-notify-log-util.c: xfce_notify_log_get_icon_folder.
export function logIconFolder(env: Readonly<Record<string, string>>): string {
	return userCacheDir(env) + '/xfce4/notifyd/icons';
}

// glib g_path_get_dirname: separators before the base name are dropped, so
// /tmp//x and /tmp/ both name the /tmp directory.
export function pathDirname(path: string): string {
	let base = path.lastIndexOf('/');
	if (base < 0) return '.';
	while (base > 0 && path[base] === '/') --base;
	return path.slice(0, base + 1);
}

async function exists(fs: FileSystem, path: string): Promise<boolean> {
	try {
		await fs.stat(path);
		return true;
	} catch {
		return false;
	}
}

// common/xfce-notify-log-util.c: xfce_notify_log_cache_icon. The daemon
// never creates the icons folder (only the panel plugin does, and clearing
// the icon cache in the settings dialog deletes it), so a missing folder
// means a failed save with the id still returned, exactly as in the wasm
// build where the log viewer then falls back to the application icon.
export async function cacheLogIcon(
	fs: FileSystem, env: Readonly<Record<string, string>>,
	imageData: unknown, imagePath: string | null, appIcon: string, desktopId: string | null,
	desktopIcon: (id: string) => Promise<string | null>,
): Promise<string | null> {
	const directory = logIconFolder(env);
	async function save(path: string, bytes: () => Promise<Uint8Array>, warning: string): Promise<void> {
		if (await exists(fs, path)) return;
		try {
			await fs.writeFileAtomic(path, await bytes());
		} catch (error) {
			console.warn('notifyd: ' + warning + path, error);
		}
	}
	if (imageData != null) {
		// g_variant_get_data_as_bytes is hashed whatever the hint's type, and
		// before notify_pixbuf_from_image_data checks type, depth or length.
		const hint = imageHintVariant(imageData);
		let variant: Uint8Array;
		try {
			variant = serializeVariant(hint.signature, hint.value);
		} catch {
			return null;
		}
		const id = await sha1(variant);
		const pixbuf = hint.signature === '(iiibiiay)' ? pixbufFromImageData(hint.value) : null;
		if (pixbuf) await save(directory + '/' + id + '.png', () => pixbufToPng(pixbuf), 'Could not save the pixbuf to: ');
		return id;
	}
	if (imagePath !== null) {
		// Chromium references icons in /tmp; copy them so the history keeps them.
		if (pathDirname(imagePath) === '/tmp') {
			let bytes: Uint8Array;
			try {
				bytes = await fs.readFile(imagePath);
			} catch {
				console.warn('notifyd: Could not read image: ' + imagePath);
				return null;
			}
			const id = await sha1(bytes);
			await save(directory + '/' + id + '.png', async () => bytes, 'Failed to copy the image from /tmp to the cache directory: ');
			return id;
		}
		return imagePath;
	}
	if (appIcon) return appIcon;
	return desktopId ? desktopIcon(desktopId) : null;
}

// glib/gkeyfile.c parsing as used by g_key_file_load_from_file with
// G_KEY_FILE_NONE: comments dropped, groups merged on repeat, the last
// duplicate key wins. Values stay raw bytes until a typed getter reads them.
export class KeyFile {
	readonly groups: string[] = [];
	private readonly values = new Map<string, Map<string, Uint8Array>>();

	static load(bytes: Uint8Array): KeyFile | null {
		const file = new KeyFile();
		let current: Map<string, Uint8Array> | null = null;
		let start: Map<string, Uint8Array> | null = null;
		const lines: Uint8Array[] = [];
		let offset = 0;
		while (offset < bytes.length) {
			const end = bytes.indexOf(0x0a, offset);
			if (end < 0) {
				lines.push(bytes.subarray(offset));
				break;
			}
			// g_key_file_parse_data strips one CR only before a newline.
			lines.push(bytes.subarray(offset, end > offset && bytes[end - 1] === 0x0d ? end - 1 : end));
			offset = end + 1;
		}
		for (const raw of lines) {
			const nul = raw.indexOf(0);
			const line = nul >= 0 ? raw.subarray(0, nul) : raw;
			let i = 0;
			while (i < line.length && isAsciiSpace(line[i])) ++i;
			const text = line.subarray(i);
			if (text.length === 0 || text[0] === 0x23) continue;
			if (isGroupLine(text)) {
				const name = text.subarray(1, text.lastIndexOf(0x5d));
				if (!name.length || name.some((b) => b === 0x5b || b === 0x5d || b < 0x20 || b === 0x7f)) return null;
				const group = decoder.decode(name);
				let entry = file.values.get(group);
				if (!entry) {
					entry = new Map();
					file.values.set(group, entry);
					file.groups.push(group);
				}
				current = entry;
				start ??= entry;
				continue;
			}
			const equals = text.indexOf(0x3d);
			if (equals <= 0) return null;
			if (!current) return null;
			let keyEnd = equals - 1;
			while (keyEnd > 0 && isAsciiSpace(text[keyEnd])) --keyEnd;
			const key = text.subarray(0, keyEnd + 1);
			if (!isKeyName(key)) return null;
			let valueStart = equals + 1;
			while (valueStart < text.length && isAsciiSpace(text[valueStart])) ++valueStart;
			const value = text.slice(valueStart);
			const keyName = decoder.decode(key);
			if (current === start && keyName === 'Encoding' && decoder.decode(value).toUpperCase() !== 'UTF-8') return null;
			current.set(keyName, value);
		}
		return file;
	}

	// g_key_file_get_string: NULL for a missing key, invalid UTF-8 or an
	// invalid escape sequence.
	getString(group: string, key: string): string | null {
		const raw = this.values.get(group)?.get(key);
		if (!raw) return null;
		let text: string;
		try {
			text = strictDecoder.decode(raw);
		} catch {
			return null;
		}
		let out = '';
		for (let i = 0; i < text.length; ++i) {
			if (text[i] !== '\\') {
				out += text[i];
				continue;
			}
			const next = text[++i];
			if (next === 's') out += ' ';
			else if (next === 'n') out += '\n';
			else if (next === 't') out += '\t';
			else if (next === 'r') out += '\r';
			else if (next === '\\') out += '\\';
			else return null;
		}
		return out;
	}

	// g_key_file_get_integer: 0 on any error. strtol on the wasm32 glong
	// fails with ERANGE outside int32, like the int_value range check.
	getInteger(group: string, key: string): number {
		const raw = this.values.get(group)?.get(key);
		if (!raw) return 0;
		const text = decoder.decode(raw);
		const match = /^[ \t\n\v\f\r]*([+-]?[0-9]+)([^]*)$/.exec(text);
		if (!match || (match[2] !== '' && !isAsciiSpace(match[2].charCodeAt(0)))) return 0;
		const value = Number(match[1]);
		return value >= -0x80000000 && value <= 0x7fffffff ? value : 0;
	}
}

const decoder = new TextDecoder();
const strictDecoder = new TextDecoder('utf-8', { fatal: true });

function isAsciiSpace(byte: number): boolean {
	return byte === 0x20 || (byte >= 0x09 && byte <= 0x0d);
}

function isGroupLine(line: Uint8Array): boolean {
	if (line[0] !== 0x5b) return false;
	const close = line.indexOf(0x5d, 1);
	if (close < 0) return false;
	for (let i = close + 1; i < line.length; ++i) if (line[i] !== 0x20 && line[i] !== 0x09) return false;
	return true;
}

// g_key_file_is_key_name: no empty key, no leading or trailing space, and
// an optional [locale] suffix of alphanumerics, '-', '_', '.' or '@'.
function isKeyName(key: Uint8Array): boolean {
	let q = 0;
	while (q < key.length && key[q] !== 0x3d && key[q] !== 0x5b && key[q] !== 0x5d) ++q;
	if (q === 0 || key[0] === 0x20 || key[q - 1] === 0x20) return false;
	if (key[q] === 0x5b) {
		++q;
		while (q < key.length && (key[q] >= 0x80 || /[A-Za-z0-9\-_.@]/.test(String.fromCharCode(key[q])))) ++q;
		if (key[q] !== 0x5d) return false;
		++q;
	}
	return q >= key.length;
}

// gtimezone.c parse_constant_offset with rfc8536 FALSE. Returns seconds
// east of UTC, or null when the identifier is not a constant offset.
export function constantOffset(name: string): number | null {
	if (name === 'UTC') return 0;
	const first = name[0];
	if (first >= '0' && first <= '9') return parseZoneTime(name);
	if (first === 'Z') return name.length === 1 ? 0 : null;
	if (first === '+') return parseZoneTime(name.slice(1));
	if (first === '-') {
		const offset = parseZoneTime(name.slice(1));
		return offset === null ? null : -offset;
	}
	return null;
}

function parseZoneTime(text: string): number | null {
	const digit = (i: number) => text[i] >= '0' && text[i] <= '9';
	let i = 0;
	if (!digit(i)) return null;
	let offset = 3600 * Number(text[i++]);
	if (i === text.length) return offset;
	if (text[i] !== ':') {
		if (!digit(i)) return null;
		offset = offset * 10 + 3600 * Number(text[i++]);
		if (offset > 24 * 3600) return null;
		if (i === text.length) return offset;
	}
	for (const unit of [60, 1]) {
		if (text[i] === ':') ++i;
		if (!(text[i] >= '0' && text[i] <= '5')) return null;
		offset += 10 * unit * Number(text[i++]);
		if (!digit(i)) return null;
		offset += unit * Number(text[i++]);
		if (i === text.length) return offset;
	}
	return null;
}

// g_time_zone_new_identifier succeeds for constant offsets and for TZif
// files under TZDIR (default /usr/share/zoneinfo) or at an absolute path.
// POSIX TZ rule strings such as EST5EDT,M3.2.0,M11.1.0 are not parsed.
export async function timeZoneLoadable(fs: FileSystem, env: Readonly<Record<string, string>>, identifier: string): Promise<boolean> {
	if (constantOffset(identifier) !== null) return true;
	const name = identifier.startsWith(':') ? identifier.slice(1) : identifier;
	if (!name) return false;
	const path = name.startsWith('/') ? name : (env.TZDIR ?? '/usr/share/zoneinfo') + '/' + name;
	try {
		const bytes = await fs.readFile(path);
		return bytes.length >= 4 && decoder.decode(bytes.subarray(0, 4)) === 'TZif';
	} catch {
		return false;
	}
}

// g_time_zone_new_local: TZ when it loads, else UTC. The session sets TZ only
// when it packs that zone into the guest, and the default rootfs has no
// /etc/localtime, so an unset TZ is UTC in the wasm build.
export async function guestLocalTimeZone(fs: FileSystem, env: Readonly<Record<string, string>>): Promise<string> {
	const tz = env.TZ;
	return tz != null && await timeZoneLoadable(fs, env, tz) ? tz : 'UTC';
}

// Seconds east of UTC at a UTC instant. Named zones use the browser's IANA
// data, which is what the session packs into the guest.
export function zoneOffsetAt(identifier: string, unixSeconds: number): number {
	const fixed = constantOffset(identifier);
	if (fixed !== null) return fixed;
	try {
		const format = new Intl.DateTimeFormat('en-US', {
			timeZone: identifier.startsWith(':') ? identifier.slice(1) : identifier, hourCycle: 'h23',
			year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', era: 'short',
		});
		const parts = Object.fromEntries(format.formatToParts(new Date(unixSeconds * 1000)).map((p) => [p.type, p.value]));
		const year = parts.era === 'BC' ? 1 - Number(parts.year) : Number(parts.year);
		const local = civilToUnix(year, Number(parts.month), Number(parts.day)) +
			3600 * Number(parts.hour) + 60 * Number(parts.minute) + Number(parts.second);
		return local - unixSeconds;
	} catch {
		return 0;
	}
}

// g_time_zone_adjust_time with G_TIME_TYPE_STANDARD: an ambiguous local time
// takes the standard (smaller) offset, a skipped one the offset before the gap.
function localToUnix(identifier: string, local: number): number {
	const fixed = constantOffset(identifier);
	if (fixed !== null) return local - fixed;
	const before = zoneOffsetAt(identifier, local - 86400);
	const after = zoneOffsetAt(identifier, local + 86400);
	const valid = [before, after].filter((offset) => zoneOffsetAt(identifier, local - offset) === offset);
	return local - (valid.length ? Math.min(...valid) : before);
}

const leap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const monthDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

// gdatetime.c ymd_to_days counts 0001-01-01 as day 1; 1970-01-01 is 719163.
function ymdToDays(year: number, month: number, day: number): number {
	const y = year - 1;
	let days = y * 365 + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400);
	for (let m = 1; m < month; ++m) days += monthDays[m - 1] + (m === 2 && leap(year) ? 1 : 0);
	return days + day;
}

function civilToUnix(year: number, month: number, day: number): number {
	return (ymdToDays(year, month, day) - 719163) * 86400;
}

export interface GuestDateTime {
	unixMicros: bigint;
	timezone: string;
}

// gdatetime.c g_date_time_new, including its seconds-to-microseconds rounding.
function dateTimeNew(tz: string, year: number, month: number, day: number, hour: number, minute: number, seconds: number, extraDays = 0): GuestDateTime | null {
	if (year < 1 || year > 9999 || month < 1 || month > 12 ||
		day < 1 || day > monthDays[month - 1] + (month === 2 && leap(year) ? 1 : 0) ||
		hour < 0 || hour > 23 || minute < 0 || minute > 59 || Number.isNaN(seconds) || seconds < 0 || seconds >= 60) return null;
	const local = civilToUnix(year, month, day) + 3600 * hour + 60 * minute + Math.trunc(seconds);
	let usec = Math.trunc(seconds * 1e6);
	if ((usec + 1) * 1e-6 <= seconds) ++usec;
	const unix = localToUnix(tz, local) + 86400 * extraDays;
	return { unixMicros: BigInt(unix) * 1000000n + BigInt(usec % 1000000), timezone: tz };
}

function dateTimeOrdinal(tz: string, year: number, ordinal: number, hour: number, minute: number, seconds: number): GuestDateTime | null {
	if (ordinal < 1 || ordinal > (leap(year) ? 366 : 365)) return null;
	// upstream adds the days after building January 1st, keeping its offset.
	return dateTimeNew(tz, year, 1, 1, hour, minute, seconds, ordinal - 1);
}

function dateTimeWeek(tz: string, year: number, week: number, weekDay: number, hour: number, minute: number, seconds: number): GuestDateTime | null {
	const p = (year * 365 + Math.trunc(year / 4) - Math.trunc(year / 100) + Math.trunc(year / 400)) % 7;
	if (week < 1 || week > (p === 4 ? 53 : 52) || weekDay < 1 || weekDay > 7) return null;
	if (!dateTimeNew(tz, year, 1, 4, 0, 0, 0)) return null;
	const jan4WeekDay = (ymdToDays(year, 1, 4) - 1) % 7 + 1;
	let ordinal = week * 7 + weekDay - (jan4WeekDay + 3);
	if (ordinal < 0) {
		--year;
		ordinal += leap(year) ? 366 : 365;
	} else if (ordinal > (leap(year) ? 366 : 365)) {
		ordinal -= leap(year) ? 366 : 365;
		++year;
	}
	return dateTimeOrdinal(tz, year, ordinal, hour, minute, seconds);
}

function iso8601Int(text: string, start: number, length: number): number | null {
	const part = text.slice(start, start + length);
	return part.length === length && /^[0-9]{1,4}$/.test(part) ? Number(part) : null;
}

function iso8601Seconds(text: string): number | null {
	if (text.length < 2 || !/^[0-9]{2}$/.test(text.slice(0, 2))) return null;
	if (text.length > 2 && text[2] !== '.' && text[2] !== ',') return null;
	let whole = BigInt(text.slice(0, 2));
	// GDateTime ignores leap seconds.
	if (whole === 60n || whole === 61n) whole = 59n;
	if (text.length === 3) return null;
	if (text.length === 2) return Number(whole);
	let value = whole, divisor = 1n;
	for (const c of text.slice(3)) {
		if (c < '0' || c > '9' || value > (0xffffffffffffffffn - BigInt(c)) / 10n || divisor > 0xffffffffffffffffn / 10n) return null;
		value = value * 10n + BigInt(c);
		divisor *= 10n;
	}
	return Number(value) / Number(divisor);
}

// gdatetime.c parse_iso8601_timezone: Z, +hh:mm, +hhmm or +hh at the end.
function iso8601TimeZone(text: string): { identifier: string; cut: number } | null {
	if (text.endsWith('Z')) return { identifier: 'UTC', cut: text.length - 1 };
	const start = Math.max(text.lastIndexOf('+'), text.lastIndexOf('-'));
	if (start < 0) return null;
	const zone = text.slice(start);
	let hours: number | null, minutes: number | null = 0;
	if (zone.length === 6 && zone[3] === ':') {
		hours = iso8601Int(zone, 1, 2);
		minutes = iso8601Int(zone, 4, 2);
	} else if (zone.length === 5) {
		hours = iso8601Int(zone, 1, 2);
		minutes = iso8601Int(zone, 3, 2);
	} else if (zone.length === 3) hours = iso8601Int(zone, 1, 2);
	else return null;
	if (hours === null || minutes === null) return null;
	const sign = zone[0] === '-' ? -1 : 1;
	return constantOffset(zone) === sign * (hours * 3600 + minutes * 60) ? { identifier: zone, cut: start } : null;
}

// gdatetime.c g_date_time_new_from_iso8601: <date><T|t|space><time>[<tz>].
export function dateTimeFromIso8601(input: string, defaultTimeZone: string): GuestDateTime | null {
	const nul = input.indexOf('\0');
	const text = nul >= 0 ? input.slice(0, nul) : input;
	const separator = text.search(/[Tt ]/);
	if (separator < 0) return null;
	let time = text.slice(separator + 1);
	const zone = iso8601TimeZone(time);
	if (zone) time = time.slice(0, zone.cut);
	let hour: number | null, minute: number | null, seconds: number | null;
	if (time.length >= 8 && time[2] === ':' && time[5] === ':') {
		hour = iso8601Int(time, 0, 2);
		minute = iso8601Int(time, 3, 2);
		seconds = hour === null || minute === null ? null : iso8601Seconds(time.slice(6));
	} else if (time.length >= 6) {
		hour = iso8601Int(time, 0, 2);
		minute = iso8601Int(time, 2, 2);
		seconds = hour === null || minute === null ? null : iso8601Seconds(time.slice(4));
	} else return null;
	if (hour === null || minute === null || seconds === null) return null;
	const tz = zone?.identifier ?? defaultTimeZone;
	const date = text.slice(0, separator);
	const int = (start: number, length: number) => iso8601Int(date, start, length);
	const all = (...values: (number | null)[]) => values.every((v) => v !== null) ? values as number[] : null;
	let fields: number[] | null;
	if (date.length === 10 && date[4] === '-' && date[7] === '-') {
		fields = all(int(0, 4), int(5, 2), int(8, 2));
		return fields && dateTimeNew(tz, fields[0], fields[1], fields[2], hour, minute, seconds);
	}
	if (date.length === 8 && date[4] === '-') {
		fields = all(int(0, 4), int(5, 3));
		return fields && dateTimeOrdinal(tz, fields[0], fields[1], hour, minute, seconds);
	}
	if (date.length === 10 && date[4] === '-' && date[5] === 'W' && date[8] === '-') {
		fields = all(int(0, 4), int(6, 2), int(9, 1));
		return fields && dateTimeWeek(tz, fields[0], fields[1], fields[2], hour, minute, seconds);
	}
	if (date.length === 8 && date[4] === 'W') {
		fields = all(int(0, 4), int(5, 2), int(7, 1));
		return fields && dateTimeWeek(tz, fields[0], fields[1], fields[2], hour, minute, seconds);
	}
	if (date.length === 8) {
		fields = all(int(0, 4), int(4, 2), int(6, 2));
		return fields && dateTimeNew(tz, fields[0], fields[1], fields[2], hour, minute, seconds);
	}
	if (date.length === 7) {
		fields = all(int(0, 4), int(4, 3));
		return fields && dateTimeOrdinal(tz, fields[0], fields[1], hour, minute, seconds);
	}
	return null;
}

// GDateTime only represents 0001-01-01 to 9999-12-31 23:59:59.999999 UTC;
// upstream drops rows outside it (stmt_get_log_entry returns NULL).
export function timestampInRange(unixMicros: bigint): boolean {
	return unixMicros >= -62135596800000000n && unixMicros <= 253402300799999999n;
}
