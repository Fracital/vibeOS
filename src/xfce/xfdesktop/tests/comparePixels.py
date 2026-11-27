#!/usr/bin/env python3
"""Compare actual, unmodified browser PNG pixels as RGBA8, without tolerance."""
import argparse
import json
import struct
import sys
import zlib
from pathlib import Path

SIGNATURE = b'\x89PNG\r\n\x1a\n'


def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))


def write_rgba(path, width, height, pixels):
    stride = width * 4
    rows = b''.join(b'\0' + pixels[y:y + stride] for y in range(0, len(pixels), stride))
    path.write_bytes(SIGNATURE + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))


def paeth(a, b, c):
    p = a + b - c
    da, db, dc = abs(p - a), abs(p - b), abs(p - c)
    return a if da <= db and da <= dc else b if db <= dc else c


def read_rgba(path):
    data = path.read_bytes()
    if data[:8] != SIGNATURE:
        raise ValueError(f'{path}: not PNG')
    pos = 8
    compressed = []
    header = None
    while pos < len(data):
        length = struct.unpack_from('>I', data, pos)[0]
        kind = data[pos+4:pos+8]
        payload = data[pos+8:pos+8+length]
        if zlib.crc32(kind+payload) != struct.unpack_from('>I', data, pos+8+length)[0]:
            raise ValueError(f'{path}: corrupt {kind!r}')
        pos += length + 12
        if kind == b'IHDR':
            header = struct.unpack('>IIBBBBB', payload)
        elif kind == b'IDAT':
            compressed.append(payload)
        elif kind == b'tRNS':
            raise ValueError(f'{path}: transparency key unsupported; no conversion allowed')
        elif kind == b'IEND':
            break
    if header is None:
        raise ValueError(f'{path}: missing IHDR')
    width, height, depth, kind, compression, filtering, interlace = header
    if depth != 8 or kind not in (2, 6) or compression or filtering or interlace:
        raise ValueError(f'{path}: unsupported PNG encoding {header!r}; not silently converted')
    channels = 3 if kind == 2 else 4
    stride = width * channels
    raw = zlib.decompress(b''.join(compressed))
    if len(raw) != (stride + 1) * height:
        raise ValueError(f'{path}: incorrect decompressed length')
    previous = bytearray(stride)
    rgba = bytearray(width * height * 4)
    for y in range(height):
        index = y * (stride + 1)
        filter_type = raw[index]
        row = bytearray(raw[index+1:index+1+stride])
        for x in range(stride):
            a = row[x-channels] if x >= channels else 0
            b = previous[x]
            c = previous[x-channels] if x >= channels else 0
            if filter_type == 1:
                row[x] = (row[x]+a) & 255
            elif filter_type == 2:
                row[x] = (row[x]+b) & 255
            elif filter_type == 3:
                row[x] = (row[x]+((a+b)//2)) & 255
            elif filter_type == 4:
                row[x] = (row[x]+paeth(a,b,c)) & 255
            elif filter_type != 0:
                raise ValueError(f'{path}: invalid filter {filter_type}')
        start = y * width * 4
        if channels == 4:
            rgba[start:start+width*4] = row
        else:
            rgba[start:start+width*4:4] = row[0::3]
            rgba[start+1:start+width*4:4] = row[1::3]
            rgba[start+2:start+width*4:4] = row[2::3]
            rgba[start+3:start+width*4:4] = b'\xff' * width
        previous = row
    return width, height, rgba


def compare(reference, candidate, diff):
    width, height, expected = read_rgba(reference)
    cw, ch, actual = read_rgba(candidate)
    if (width, height) != (cw, ch):
        raise ValueError(f'dimensions differ: {width}x{height} vs {cw}x{ch}; no resampling')
    different = 0
    marked = bytearray(width * height * 4)
    for offset in range(0, len(expected), 4):
        changed = expected[offset:offset+4] != actual[offset:offset+4]
        different += changed
        marked[offset:offset+4] = b'\xff\x00\x00\xff' if changed else b'\x00\x00\x00\xff'
    write_rgba(diff, width, height, marked)
    return {'reference': str(reference), 'candidate': str(candidate), 'width': width, 'height': height,
            'total': width*height, 'identical': width*height-different, 'different': different,
            'diff': str(diff)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reference', type=Path)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('diff', type=Path)
    args = parser.parse_args()
    result = compare(args.reference, args.candidate, args.diff)
    print(json.dumps(result))
    sys.exit(1 if result['different'] else 0)
