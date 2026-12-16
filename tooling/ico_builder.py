#!/usr/bin/env python3
"""
Spec-compliant Windows .ICO encoder for classic (Win95/98/Me/NT4) and XP eras.

Every generated DIB entry guarantees:
- BITMAPINFOHEADER (40 bytes), biWidth = w, biHeight = 2 * h, biPlanes = 1
- Bottom-up 32-bit DWORD-aligned XOR pixel data
- Bottom-up 32-bit DWORD-aligned 1-bit AND mask (1 = transparent, 0 = opaque)
- Strictly zeroed XOR bytes (0x00 / RGB(0,0,0)) wherever AND = 1
"""

import struct
from PIL import Image

# Standard Windows 16-color VGA palette (RGB order)
WIN16_PALETTE = [
    (0, 0, 0),        # 0: Black (also reserved for transparent XOR = 0)
    (128, 0, 0),      # 1: Dark Red
    (0, 128, 0),      # 2: Dark Green
    (128, 128, 0),    # 3: Dark Yellow / Olive
    (0, 0, 128),      # 4: Dark Blue
    (128, 0, 128),    # 5: Dark Magenta
    (0, 128, 128),    # 6: Dark Cyan / Teal
    (192, 192, 192),  # 7: Light Gray
    (128, 128, 128),  # 8: Dark Gray
    (255, 0, 0),      # 9: Red
    (0, 255, 0),      # 10: Green
    (255, 255, 0),    # 11: Yellow
    (0, 0, 255),      # 12: Blue
    (255, 0, 255),    # 13: Magenta
    (0, 255, 255),    # 14: Cyan
    (255, 255, 255),  # 15: White
]


def _make_and_mask(rgba: Image.Image, alpha_thresh: int = 128) -> bytes:
    w, h = rgba.size
    row_bytes = ((w + 31) // 32) * 4
    px = rgba.load()
    out = bytearray(row_bytes * h)
    for y in range(h):
        src_y = h - 1 - y  # bottom-up
        row_off = y * row_bytes
        for x in range(w):
            a = px[x, src_y][3]
            if a < alpha_thresh:
                out[row_off + (x >> 3)] |= 0x80 >> (x & 7)
    return bytes(out)


def encode_dib_32bpp(rgba: Image.Image, alpha_thresh: int = 128) -> bytes:
    w, h = rgba.size
    px = rgba.load()
    xor_buf = bytearray(w * h * 4)
    for y in range(h):
        src_y = h - 1 - y
        for x in range(w):
            r, g, b, a = px[x, src_y]
            off = (y * w + x) * 4
            if a == 0:
                # Strictly zero RGB for fully transparent pixels
                xor_buf[off:off + 4] = b"\x00\x00\x00\x00"
            else:
                xor_buf[off] = b
                xor_buf[off + 1] = g
                xor_buf[off + 2] = r
                xor_buf[off + 3] = a
    and_buf = _make_and_mask(rgba, alpha_thresh)
    hdr = struct.pack(
        "<IiiHHIIiiII",
        40, w, h * 2, 1, 32, 0, len(xor_buf) + len(and_buf), 0, 0, 0, 0
    )
    return hdr + bytes(xor_buf) + and_buf


def encode_dib_24bpp(rgba: Image.Image, alpha_thresh: int = 128) -> bytes:
    w, h = rgba.size
    px = rgba.load()
    row_bytes = ((w * 3 + 3) // 4) * 4
    xor_buf = bytearray(row_bytes * h)
    for y in range(h):
        src_y = h - 1 - y
        row_off = y * row_bytes
        for x in range(w):
            r, g, b, a = px[x, src_y]
            if a >= alpha_thresh:
                off = row_off + x * 3
                xor_buf[off] = b
                xor_buf[off + 1] = g
                xor_buf[off + 2] = r
            # else leave strictly 0x00,0x00,0x00
    and_buf = _make_and_mask(rgba, alpha_thresh)
    hdr = struct.pack(
        "<IiiHHIIiiII",
        40, w, h * 2, 1, 24, 0, len(xor_buf) + len(and_buf), 0, 0, 0, 0
    )
    return hdr + bytes(xor_buf) + and_buf


def encode_dib_8bpp(rgba: Image.Image, alpha_thresh: int = 128) -> bytes:
    w, h = rgba.size
    # Quantize opaque RGB pixels to 255 colors, reserving index 0 = (0,0,0) for transparency
    rgb = rgba.convert("RGB")
    q = rgb.quantize(colors=255, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    raw_pal = q.getpalette()[: 255 * 3]
    pal = [(0, 0, 0)]
    for i in range(0, len(raw_pal), 3):
        pal.append((raw_pal[i], raw_pal[i + 1], raw_pal[i + 2]))
    while len(pal) < 256:
        pal.append((0, 0, 0))

    pal_bytes = bytearray(256 * 4)
    for i, (r, g, b) in enumerate(pal):
        pal_bytes[i * 4] = b
        pal_bytes[i * 4 + 1] = g
        pal_bytes[i * 4 + 2] = r
        pal_bytes[i * 4 + 3] = 0

    px_rgba = rgba.load()
    px_q = q.load()
    row_bytes = ((w + 3) // 4) * 4
    xor_buf = bytearray(row_bytes * h)
    for y in range(h):
        src_y = h - 1 - y
        row_off = y * row_bytes
        for x in range(w):
            if px_rgba[x, src_y][3] < alpha_thresh:
                xor_buf[row_off + x] = 0  # index 0 = (0,0,0)
            else:
                xor_buf[row_off + x] = min(255, px_q[x, src_y] + 1)
    and_buf = _make_and_mask(rgba, alpha_thresh)
    hdr = struct.pack(
        "<IiiHHIIiiII",
        40, w, h * 2, 1, 8, 0, len(xor_buf) + len(and_buf), 0, 0, 256, 256
    )
    return hdr + bytes(pal_bytes) + bytes(xor_buf) + and_buf


def encode_dib_4bpp(rgba: Image.Image, alpha_thresh: int = 128) -> bytes:
    w, h = rgba.size
    # Map opaque pixels to standard Windows 16-color VGA palette with light Floyd-Steinberg dithering
    pal_img = Image.new("P", (1, 1))
    flat_pal = []
    for r, g, b in WIN16_PALETTE:
        flat_pal.extend([r, g, b])
    flat_pal.extend([0] * (768 - len(flat_pal)))
    pal_img.putpalette(flat_pal)

    # Composite semi-transparent/transparent onto black before quantizing
    rgb = Image.new("RGB", (w, h), (0, 0, 0))
    rgb.paste(rgba, mask=rgba.split()[3])
    q = rgb.quantize(palette=pal_img, dither=Image.Dither.FLOYDSTEINBERG)

    pal_bytes = bytearray(16 * 4)
    for i, (r, g, b) in enumerate(WIN16_PALETTE):
        pal_bytes[i * 4] = b
        pal_bytes[i * 4 + 1] = g
        pal_bytes[i * 4 + 2] = r
        pal_bytes[i * 4 + 3] = 0

    px_rgba = rgba.load()
    px_q = q.load()
    row_bytes = (((w + 1) // 2 + 3) // 4) * 4
    xor_buf = bytearray(row_bytes * h)
    for y in range(h):
        src_y = h - 1 - y
        row_off = y * row_bytes
        for x in range(w):
            if px_rgba[x, src_y][3] < alpha_thresh:
                idx = 0
            else:
                idx = px_q[x, src_y] & 0x0F
            byte_off = row_off + (x >> 1)
            if (x & 1) == 0:
                xor_buf[byte_off] |= idx << 4
            else:
                xor_buf[byte_off] |= idx
    and_buf = _make_and_mask(rgba, alpha_thresh)
    hdr = struct.pack(
        "<IiiHHIIiiII",
        40, w, h * 2, 1, 4, 0, len(xor_buf) + len(and_buf), 0, 0, 16, 16
    )
    return hdr + bytes(pal_bytes) + bytes(xor_buf) + and_buf


def build_ico(rgba: Image.Image, specs: list[tuple[int, int]]) -> bytes:
    """
    specs: list of (size, bpp) tuples, e.g.:
      Classic (Win95/98/NT4, 7966 bytes <= 8192):
        [(32, 24), (32, 8), (16, 8), (32, 4), (16, 4)]
      XP (7974 bytes <= 8192):
        [(32, 32), (16, 32), (32, 8), (16, 4)]
    """
    rgba = rgba.convert("RGBA")
    resized_cache: dict[int, Image.Image] = {}
    entries = []
    for size, bpp in specs:
        if size not in resized_cache:
            if rgba.size == (size, size):
                resized_cache[size] = rgba
            else:
                resized_cache[size] = rgba.resize((size, size), Image.Resampling.LANCZOS)
        im = resized_cache[size]
        if bpp == 32:
            dib = encode_dib_32bpp(im)
            cc = 0
        elif bpp == 24:
            dib = encode_dib_24bpp(im)
            cc = 0
        elif bpp == 8:
            dib = encode_dib_8bpp(im)
            cc = 0
        elif bpp == 4:
            dib = encode_dib_4bpp(im)
            cc = 16
        else:
            raise ValueError(f"Unsupported bpp: {bpp}")
        entries.append((size, cc, bpp, dib))

    header = struct.pack("<HHH", 0, 1, len(entries))
    offset = 6 + len(entries) * 16
    dir_entries = bytearray()
    bodies = bytearray()
    for size, cc, bpp, dib in entries:
        w_byte = 0 if size >= 256 else size
        dir_entries.extend(struct.pack("<BBBBHHII", w_byte, w_byte, cc, 0, 1, bpp, len(dib), offset))
        bodies.extend(dib)
        offset += len(dib)
    return header + bytes(dir_entries) + bytes(bodies)


CLASSIC_SPECS = [(32, 24), (32, 8), (16, 8), (32, 4), (16, 4)]
XP_SPECS = [(32, 32), (16, 32), (32, 8), (16, 4)]


if __name__ == "__main__":
    import sys
    src = sys.argv[1]
    im = Image.open(src)
    c = build_ico(im, CLASSIC_SPECS)
    x = build_ico(im, XP_SPECS)
    print(f"{src}: classic={len(c)} bytes, xp={len(x)} bytes")
