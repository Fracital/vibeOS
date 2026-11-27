// Stage 0 inputs for the guest Pango/Cairo oracle. All sizes are logical
// pixels except the Pango font descriptions (points) and explicit DPI.
export const defaults = {
	description: 'DejaVu Sans 10', language: 'en-US', direction: 0,
	dpi: 96, antialias: 2, hintStyle: 4, hintMetrics: 2, subpixelOrder: 0,
};

const strings = [
	'', 'Widget parity', 'Apply', 'Sample', '4', 'Enabled', 'vgtk pixel reference',
	'Applications', 'Application Finder', 'Run Program', 'Search', 'Mousepad',
	'Untitled 1 - Mousepad', 'File', 'Edit', 'View', 'Document', 'Help', 'Open',
	'Save As...', 'Preferences', 'Cancel', 'Close', 'OK', 'Read Only', 'Paste',
	'Shell 1', 'Renamed PTY', 'Terminal', 'Task Manager', 'CPU', 'Memory', 'PID',
	'Process', 'User', 'Settings', 'Appearance', 'Window Manager', 'Font',
	'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
	'AV To WA office ffi fl fij', 'a b\tc\nshorter', 'e\u0301 A\u0308 \u00e9',
	'\u05e9\u05dc\u05d5\u05dd 123 abc', '\u0645\u0631\u062d\u0628\u0627 123 abc',
	'\u0915\u093f\u0930\u0923', '\u754c\u4e16 \u{1f642} \u{10ffff}',
	'\u2500\u2502\u2514\u2588\u2591 \u2192 \u00b1 \u03a9',
	'user@vibeos:~$ ', 'CONTEXT_PTY_OK', 'file-name-long-extension.txt',
];

export function* corpus() {
	let id = 0;
	const make = (group, value, font = {}, layout = {}, scale = 1, backdrop = 0) => ({
		id: id++, group, value, font: {...defaults, ...font},
		layout: {markup: false, width: -1, height: -1, wrap: 2, ellipsize: 0,
			singleParagraph: false, alignment: 0, ...layout},
		scale, backdrop,
	});
	const families = ['DejaVu Sans', 'DejaVu Sans Bold', 'DejaVu Sans Mono',
		'DejaVu Sans Mono Bold', 'DejaVu Serif', 'Cantarell', 'Sans', 'Monospace', 'Serif'];
	for (const scale of [1, 2]) {
		for (const description of families) {
			for (const value of strings) {
				yield make('strings', value, {description: description + ' 10'}, {}, scale);
			}
			for (let size = 6; size <= 24; size++) {
				for (const dpi of [96, 192]) {
					yield make('sizes', 'AV fi 0123 e\u0301', {description: description + ' ' + size, dpi}, {}, scale);
				}
			}
		}
		for (const dpi of [96, 192]) {
			for (const antialias of [0, 1, 2, 3, 4, 5, 6]) {
				for (const hintStyle of [0, 1, 2, 3, 4]) {
					for (const hintMetrics of [0, 1, 2]) {
						for (const subpixelOrder of [0, 1, 2, 3, 4]) {
							yield make('font-options', 'AV fij 09 e\u0301', {dpi, antialias, hintStyle,
								hintMetrics, subpixelOrder}, {}, scale, 1);
						}
					}
				}
			}
		}
		for (const wrap of [0, 1, 2]) {
			for (const ellipsize of [0, 1, 2, 3]) {
				for (const alignment of [0, 1, 2]) {
					for (const width of [0, 51.5, 90]) {
						yield make('layout', 'short\nword character wrapping with a long word', {},
							{width, height: 34, wrap, ellipsize, alignment}, scale);
						yield make('single-paragraph', 'short\nlong file-name.txt', {},
							{width, wrap, ellipsize, alignment, singleParagraph: true}, scale);
					}
				}
			}
		}
		for (const [language, direction] of [['en-US', 0], ['he', 1], ['ar', 1], ['hi', 0]]) {
			for (const value of strings.slice(39, 47)) {
				yield make('direction', value, {language, direction}, {width: 95, alignment: 1}, scale, 2);
			}
		}
		for (const value of [
			'<span weight="bold">fij</span> <i>hello</i>',
			'<span size="small" foreground="#aa0033">small</span> <u>underlined</u>',
			'<span font_desc="DejaVu Serif 14" rise="2048">A&amp;B</span>',
			'<s>strike</s> <b>bold</b> <tt>mono</tt>', '<span>',
		]) {
			yield make('markup', value, {}, {markup: true, width: 120}, scale, 2);
		}
		for (let cp = 32; cp < 127; cp++) {
			yield make('terminal-cell', String.fromCodePoint(cp),
				{description: 'DejaVu Sans Mono 10'}, {}, scale, 2);
		}
	}
}

// Premultiplied BGRA with padding included in the hash. Three backdrops
// exercise opaque, transparent and partial-alpha compositing.
export function targetFor(input) {
	const width = 320 * input.scale;
	const height = 112 * input.scale;
	const stride = width * 4 + 8;
	const pixels = new Uint8Array(stride * height);
	for (let y = 0; y < height; y++) {
		const row = new Uint32Array(pixels.buffer, y * stride, width);
		row.fill([0xfff1f3f5, 0x80403020, 0][input.backdrop]);
		pixels.fill(0x5a, y * stride + width * 4, (y + 1) * stride);
	}
	return {pixels, width, height, stride, scale: input.scale,
		x: input.backdrop === 1 ? 3.25 : 3, y: input.backdrop === 1 ? 2.5 : 2,
		color: input.backdrop === 1 ? [.8, .2, .4, .65] : [.12, .18, .24, 1]};
}
