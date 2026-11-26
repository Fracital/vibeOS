#!/usr/bin/env python3
"""Compare top-1415's frozen window pair and the isolated Bash oracle.

Keep full-window counts and independent, explicitly located cell comparisons.
Do not subtract the prompt-bearing rows from the full-window result.
"""
import gzip
import hashlib
import json
import sys
from pathlib import Path

source, oracle = map(Path, sys.argv[1:3])
records = json.loads((source / "comparison.json").read_text())
native = {v["scale"]: v for v in json.loads((oracle / "native-oracle.json").read_text())}

def raw(path):
    return gzip.decompress(path.read_bytes()) if path.suffix == ".gz" else path.read_bytes()

def difference(a, aw, ax, ay, b, bw, bx, by, width, height):
    total = 0
    for y in range(height):
        ai, bi = ((ay + y) * aw + ax) * 4, ((by + y) * bw + bx) * 4
        aa, bb = a[ai:ai + width * 4], b[bi:bi + width * 4]
        assert len(aa) == len(bb) == width * 4
        if aa != bb:
            total += sum(aa[i:i+4] != bb[i:i+4] for i in range(0, len(aa), 4))
    return total

results = []
for record in records:
    tag = record["tag"]
    scale = int(tag.rsplit("-", 1)[1])
    w, client_h = record["clientDimensions"]
    assert (w, client_h) == (798 * scale, 669 * scale)
    h = client_h + 30 * scale
    candidate = raw(source / (tag + "-native-baseline.rgba.gz"))
    reference = raw(source / (tag + "-native-ref-baseline.rgba.gz"))
    assert len(candidate) == len(reference) == w * h * 4
    n = native[scale]
    np = oracle / f"native-{scale}.rgba"
    native_bytes = raw(np if np.exists() else np.with_suffix(".rgba.gz"))
    nw, nh = n["width"], n["height"]
    assert len(native_bytes) == nw * nh * 4
    assert hashlib.sha256(native_bytes).hexdigest() == n["sha256"]

    def compare(other, other_width, x, y, ox, oy, width, height):
        return difference(candidate, w, x * scale, y * scale,
                          other, other_width, ox * scale, oy * scale,
                          width * scale, height * scale)

    def frozen(*args):
        return compare(reference, w, *args)

    def bash(*args):
        return compare(native_bytes, nw, *args)

    full = frozen(0, 0, 0, 0, 798, 699)
    assert full == record["baselineDifferentPixels"]
    # Prompt is 17 cells vs 5 cells (8 CSS pixels per cell).
    # Row 1 includes the underscore descender at y47. Row 2 begins y48.
    first_row = frozen(0, 30, 0, 30, 798, 18)
    third_row = frozen(0, 65, 0, 65, 798, 17)
    result = {
        "tag": tag, "fullWindowDifferentPixels": full,
        "outsideTwoPromptRowsDifferentPixels": full - first_row - third_row,
        "titleDifferentPixels": frozen(0, 0, 0, 0, 798, 30),
        "translatedTypedEchoDifferentPixels": frozen(136, 30, 40, 30, 144, 18),
        "outputDifferentPixels": frozen(0, 48, 0, 48, 798, 17),
        "translatedCursorDifferentPixels": frozen(136, 64, 40, 64, 8, 18),
        "nativeDimensions": [nw, nh],
        "nativePrompt1DifferentPixels": bash(0, 30, 0, 0, 136, 18),
        "nativeTypedEchoDifferentPixels": bash(136, 30, 136, 0, 144, 18),
        "nativeOutputDifferentPixels": bash(0, 48, 0, 18, 144, 17),
        "nativePrompt2DifferentPixels": bash(0, 64, 0, 34, 136, 18),
        "nativeCursorDifferentPixels": bash(136, 64, 136, 34, 8, 18),
    }
    assert all(result[k] == 0 for k in (
        "outsideTwoPromptRowsDifferentPixels", "titleDifferentPixels",
        "translatedTypedEchoDifferentPixels", "outputDifferentPixels",
        "translatedCursorDifferentPixels"))
    results.append(result)
print(json.dumps(results, indent=2))
