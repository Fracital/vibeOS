#!/usr/bin/env python3
"""Compare real paired session PNG captures, not synthetic DOM snapshots.

Manifest: array of {case,browser,scale,wasm:{png,rect},native:{png,rect}}.
rect is [x,y,width,height] in physical screenshot pixels. Paths are relative
to the manifest. Rect coordinates must match as well as cropped RGBA bytes.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys


def rgba(path, rect):
    if len(rect) != 4 or any(type(n) is not int for n in rect):
        raise ValueError("rect must contain four integers")
    x, y, w, h = rect
    if min(x, y) < 0 or min(w, h) <= 0:
        raise ValueError("invalid rect")
    size = subprocess.check_output(
        ["magick", "identify", "-ping", "-format", "%w %h", str(path)],
        text=True,
    ).split()
    if len(size) != 2 or x + w > int(size[0]) or y + h > int(size[1]):
        raise ValueError(f"rect outside image: {path}")
    data = subprocess.check_output([
        "magick", str(path), "-crop", f"{w}x{h}+{x}+{y}", "+repage",
        "-alpha", "on", "-depth", "8", "rgba:-",
    ])
    if len(data) != w * h * 4:
        raise ValueError("unexpected RGBA byte count")
    return data


def compare(pair, root):
    if pair["browser"] not in ("Chromium", "Firefox") or pair["scale"] not in (1, 2):
        raise ValueError("invalid browser or scale")
    a, b = pair["wasm"], pair["native"]
    ra, rb = a["rect"], b["rect"]
    aa, bb = rgba(root / a["png"], ra), rgba(root / b["png"], rb)
    result = {
        "case": pair["case"], "browser": pair["browser"], "scale": pair["scale"],
        "wasmRect": ra, "nativeRect": rb, "geometryEqual": ra == rb,
        "differentPixels": None, "maxChannelDelta": None, "differenceBounds": None,
    }
    if ra[2:] == rb[2:]:
        w, h = ra[2:]
        count = maximum = 0
        left, top, right, bottom = w, h, -1, -1
        for i in range(0, len(aa), 4):
            if aa[i:i+4] != bb[i:i+4]:
                count += 1
                maximum = max(maximum, *(abs(aa[j] - bb[j]) for j in range(i, i+4)))
                y, x = divmod(i // 4, w)
                left, top = min(left, x), min(top, y)
                right, bottom = max(right, x), max(bottom, y)
        result.update(differentPixels=count, maxChannelDelta=maximum,
                      differenceBounds=[left, top, right+1, bottom+1] if count else None)
    result["pass"] = result["geometryEqual"] and result["differentPixels"] == 0
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    pairs = json.loads(args.manifest.read_text())
    if not isinstance(pairs, list) or not pairs:
        raise ValueError("manifest must contain capture pairs")
    keys = [(p["case"], p["browser"], p["scale"]) for p in pairs]
    if len(set(keys)) != len(keys):
        raise ValueError("duplicate capture")
    cases = {key[0] for key in keys}
    missing = sorted((case, browser, scale) for case in cases
                     for browser in ("Chromium", "Firefox") for scale in (1, 2)
                     if (case, browser, scale) not in keys)
    results = [compare(pair, args.manifest.parent) for pair in pairs]
    passed = not missing and all(r["pass"] for r in results)
    print(json.dumps({"pass": passed, "missingPairs": missing, "results": results}, indent=2))
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
