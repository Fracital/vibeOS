#!/usr/bin/env python3
"""Prepare a private test site using a snapshot of the staged d8f6bd5 release.
No shared output is changed. Extract theme/font bytes from the packed guest FS.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument("--dist", type=Path, required=True)
parser.add_argument("--out", type=Path, required=True)
parser.add_argument("--base", default="/native/v/9c58fd301bec9415/")
args = parser.parse_args()
dist = args.dist.resolve()
out = args.out.resolve()
site = out / "site"
reference = out / "reference"
assert args.base == json.loads((dist / "native/session.json").read_text())["base"], "unexpected staged native version"
assert not site.exists(), "use a new private site or remove the previous private site"
site.mkdir(parents=True)
subprocess.run(["cp", "-a", "--reflink=auto", str(dist) + "/.", str(site)], check=True)
native = site / args.base.strip("/")
manifest = json.loads((native / "manifest.json").read_text())
original_manifest = hashlib.sha256((native / "manifest.json").read_bytes()).hexdigest()
def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()
for name in ["gtk-client.js", "gtk-client.wasm"]:
    target = native / name
    shutil.copyfile(reference / name, target)
    (native / (name + ".gz")).unlink(missing_ok=True)
    entry = next(entry for entry in manifest["files"] if entry["path"] == name)
    entry.update(bytes=target.stat().st_size, sha256=digest(target), source="private vgtk pixel reference")
manifest["vgtkTestOnly"] = True
(native / "manifest.json").write_text(json.dumps(manifest, indent=2))
packed = (native / "rootfs.data").read_bytes()
files = {row[0]: row[2:4] for row in json.loads((native / "rootfs.json").read_text())["files"]}
def extract(path, target):
    start, end = files[path]
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(packed[start:end])
    return digest(target)
theme = site / "vgtk-fixture/theme"
theme.mkdir(parents=True)
hashes = {}
for name in ["gtk.css", "gtk.gresource"]:
    hashes[name] = extract("/usr/share/themes/Arc/gtk-3.0/" + name, theme / name)
for name in ["DejaVuSans.ttf", "DejaVuSans-Bold.ttf"]:
    hashes[name] = extract("/usr/share/fonts/truetype/dejavu/" + name, site / "vgtk-fixture/fonts" / name)
for size in [16, 32]:
    for direction in ["decrease", "increase"]:
        name = f"value-{direction}-symbolic.symbolic.png"
        hashes[f"{size}/{name}"] = extract(
            f"/usr/share/icons/Adwaita/{size}x{size}/actions/{name}",
            site / "vgtk-fixture/icons" / str(size) / name)
resource = theme / "gtk.gresource"
for path in subprocess.check_output(["gresource", "list", str(resource)], text=True).splitlines():
    target = site / "vgtk-fixture/resources" / path.lstrip("/")
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("wb") as f:
        subprocess.run(["gresource", "extract", str(resource), path], stdout=f, check=True)
provenance = {"nativeBase": args.base, "originalManifestSha256": original_manifest,
              "theme": "Arc", "font": "DejaVu Sans 10", "guestResourceHashes": hashes,
              "referenceWasmSha256": digest(reference / "gtk-client.wasm"),
              "baselineCommit": (out / "baseline-client/baseline-commit.txt").read_text().strip()}
(out / "provenance.json").write_text(json.dumps(provenance, indent=2))
print(json.dumps(provenance, indent=2))
