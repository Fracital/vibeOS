#!/usr/bin/env python3
# Renders hinted 1 bpp glyph strikes for tooling/build-font-tables.mjs.
# FreeType (through Pillow) runs the TrueType bytecode of the free
# metric-compatible fonts, which gives the crisp aliased look of Windows 9x
# to XP text at UI sizes. The TypeScript engine has no hinting interpreter.
#
# usage: font-strikes.py <font.ttf> <ppem,ppem,...> <hex codepoints,...>
# prints JSON: {"<ppem>": [[cp, advance, w, h, left, top, hexbits], ...]}

import json
import os
import sys

os.environ.setdefault('FREETYPE_PROPERTIES', 'truetype:interpreter-version=35')

from PIL import Image, ImageDraw, ImageFont  # noqa: E402


def render(path, ppem, cps):
	font = ImageFont.truetype(path, ppem)
	out = []
	for cp in cps:
		ch = chr(cp)
		advance = int(round(font.getlength(ch)))
		left, top, right, bottom = font.getbbox(ch, mode='1', anchor='ls')
		w = max(0, right - left)
		h = max(0, bottom - top)
		bits = bytearray()
		if w > 0 and h > 0:
			img = Image.new('1', (w, h), 0)
			draw = ImageDraw.Draw(img)
			draw.fontmode = '1'
			draw.text((-left, -top), ch, font=font, fill=1, anchor='ls')
			stride = (w + 7) // 8
			px = img.load()
			for y in range(h):
				row = bytearray(stride)
				for x in range(w):
					if px[x, y]:
						row[x >> 3] |= 0x80 >> (x & 7)
				bits += row
		out.append([cp, advance, w, h, left, -top, bits.hex()])
	return out


def main():
	path = sys.argv[1]
	sizes = [int(s) for s in sys.argv[2].split(',') if s]
	cps = [int(c, 16) for c in sys.argv[3].split(',') if c]
	print(json.dumps({str(s): render(path, s, cps) for s in sizes}))


if __name__ == '__main__':
	main()
