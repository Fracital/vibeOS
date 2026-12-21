#!/usr/bin/env python3
"""Render a PNG as ASCII art so a text-only model can inspect a guest screenshot.

Usage:
    python3 tooling/png-ascii.py IMAGE [--cols 100] [--invert]
"""

import argparse
import sys

from PIL import Image

RAMP = " .:-=+*#%@"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image")
    ap.add_argument("--cols", type=int, default=100)
    ap.add_argument("--invert", action="store_true", help="treat bright as background")
    args = ap.parse_args()

    im = Image.open(args.image).convert("L")
    w, h = im.size
    # character cells are roughly twice as tall as wide
    rows = max(1, int(args.cols * h / w / 2.1))
    im = im.resize((args.cols, rows), Image.LANCZOS)
    px = im.load()
    out = []
    for y in range(rows):
        line = []
        for x in range(args.cols):
            v = px[x, y]
            if args.invert:
                v = 255 - v
            line.append(RAMP[min(len(RAMP) - 1, v * len(RAMP) // 256)])
        out.append("".join(line).rstrip())
    print(f"{args.image}  {w}x{h}  -> {args.cols}x{rows}")
    print("\n".join(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
