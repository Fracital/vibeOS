// upstream common/xfce-notify-log-util.c, xfce4-notifyd 9031cd94
// Copyright (c) 2016 Simon Steinbeiss, 2023 Brian Tarricone;
// GPL-2.0-only, see COPYING.
// GdkPixbuf and GDesktopAppInfo adapters are replaced by worker data and
// vgtk services. Legacy keyfile migration and cache statistics are deferred.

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

async function sha1(bytes: Uint8Array): Promise<string> {
	const hash = await crypto.subtle.digest('SHA-1', Uint8Array.from(bytes));
	return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
}

// common/xfce-notify-log-util.c: xfce_notify_log_cache_icon.
export async function cacheLogIcon(
	fs: FileSystem, env: Readonly<Record<string, string>>,
	imageData: unknown, imagePath: string | null, appIcon: string, desktopId: string | null,
	desktopIcon: (id: string) => Promise<string | null>,
): Promise<string | null> {
	const cache = env.XDG_CACHE_HOME || (env.HOME ? env.HOME + '/.cache' : '');
	if (!cache.startsWith('/')) throw Error('notifyd requires guest HOME or XDG_CACHE_HOME');
	const directory = cache.replace(/\/+$/, '') + '/xfce4/notifyd/icons';
	async function save(id: string, bytes: Uint8Array): Promise<void> {
		await fs.mkdir(directory, true);
		const name = id + '.png';
		if (!(await fs.readDir(directory)).includes(name)) await fs.writeFileAtomic(directory + '/' + name, bytes);
	}
	if (imageData != null) {
		const pixbuf = pixbufFromImageData(imageData);
		if (!pixbuf) return null;
		const id = await sha1(serializeImageVariant(pixbuf));
		await save(id, await pixbufToPng(pixbuf));
		return id;
	}
	if (imagePath !== null) {
		// The upstream copies files directly under /tmp, regardless of suffix.
		if (imagePath.slice(0, imagePath.lastIndexOf('/')) === '/tmp') {
			const bytes = await fs.readFile(imagePath);
			const id = await sha1(bytes);
			await save(id, bytes);
			return id;
		}
		return imagePath;
	}
	if (appIcon) return appIcon;
	return desktopId ? desktopIcon(desktopId) : null;
}
