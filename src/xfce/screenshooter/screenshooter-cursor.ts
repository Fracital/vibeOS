// xfce4-screenshooter 1.11.1, lib/screenshooter-capture-x11.c: get_cursor_pixbuf
// and capture_cursor (GPL-2.0-or-later). XFixesGetCursorImage becomes the
// page's themed CSS cursor under the last pointer position.
import type { Rectangle } from './screenshooter-region.ts';
export interface ParsedCursor { url: string; density: number; hotX: number; hotY: number }
export interface CursorImage { image: CanvasImageSource; cssWidth: number; cssHeight: number; hotX: number; hotY: number }
// The first image of a computed CSS cursor: url(...) or image-set(url(...) Nx),
// with its hotspot. Keyword-only cursors carry no image.
export function parseCssCursor(value: string): ParsedCursor | null {
	const match = /^\s*(?:image-set\(\s*url\((["']?)(.*?)\1\)\s*([0-9.]+)x[^)]*\)|url\((["']?)(.*?)\4\))(?:\s+(-?[0-9.]+)\s+(-?[0-9.]+))?/.exec(value);
	if (!match) return null;
	const url = match[2] ?? match[5];
	if (!url) return null;
	return {url, density: match[3] ? Number(match[3]) : 1, hotX: Number(match[6] ?? 0), hotY: Number(match[7] ?? 0)};
}
const intersect = (a: Rectangle, b: Rectangle): Rectangle | null => {
	const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
	const right = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height);
	return right > x && bottom > y ? {x, y, width: right - x, height: bottom - y} : null;
};
// capture_cursor (screenshot, NULL, scale, x, y, w, h): the window rectangle
// is in device pixels, the cursor rectangle starts at the pointer position
// as XFixes reports it, and gdk_pixbuf_composite draws the image offset by
// the hotspot into the intersected area.
export function captureCursor(screenshot: HTMLCanvasElement, cursor: CursorImage, scale: number, window: Rectangle, pointer: {x: number; y: number}): boolean {
	const cursorX = Math.round(pointer.x * scale), cursorY = Math.round(pointer.y * scale);
	const width = Math.round(cursor.cssWidth * scale), height = Math.round(cursor.cssHeight * scale);
	const xhot = Math.round(cursor.hotX * scale), yhot = Math.round(cursor.hotY * scale);
	const rectangleWindow = {x: window.x * scale, y: window.y * scale, width: window.width * scale, height: window.height * scale};
	const area = intersect(rectangleWindow, {x: cursorX, y: cursorY, width, height});
	if (!area) return false;
	const destX = cursorX - rectangleWindow.x - xhot, destY = cursorY - rectangleWindow.y - yhot;
	const regionX = destX < 0 ? 0 : destX, regionY = destY < 0 ? 0 : destY;
	// gdk_pixbuf_composite's g_return_if_fail on the destination region
	if (regionX + area.width > screenshot.width || regionY + area.height > screenshot.height) return false;
	const ctx = screenshot.getContext('2d')!;
	ctx.save();
	ctx.beginPath(); ctx.rect(regionX, regionY, area.width, area.height); ctx.clip();
	ctx.imageSmoothingEnabled = true;
	ctx.drawImage(cursor.image, destX, destY, width, height);
	ctx.restore();
	return true;
}
