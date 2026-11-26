// xfce4-panel e801d6e2, plugins/tasklist/tasklist.c:
// tasklist_plugin_init and tasklist_plugin_handle_draw.
// GPL-2.0-or-later.
export const tasklistHandleRequest = 8;
const handleSize = 4;

export function tasklistHandleLength(show: boolean): number {
	return show ? tasklistHandleRequest : 0;
}

/** Cairo ANTIALIAS_NONE, width 1, butt caps: select pixels by their centers. */
export function tasklistHandleRects(width: number, height: number, horizontal: boolean, scale: number) {
	const x = Math.trunc((width - handleSize) / 2);
	const y = Math.trunc((height - handleSize) / 2);
	const pixel = (coordinate: number) => Math.ceil(coordinate * scale - 0.5);
	const rects = [];
	for (let i = 0; i < 3; i++) {
		const offset = i * handleSize - handleSize / 2;
		const left = pixel(horizontal ? x : x + offset - 0.5);
		const top = pixel(horizontal ? y + offset - 0.5 : y);
		const right = pixel(horizontal ? x + handleSize : x + offset + 0.5);
		const bottom = pixel(horizontal ? y + offset + 0.5 : y + handleSize);
		rects.push({ x: left, y: top, width: right - left, height: bottom - top });
	}
	return rects;
}
