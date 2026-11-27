#!/usr/bin/env python3
"""Generate the pinned IANA TZif archive (zic 2.41, -b fat)."""
import base64
import json
from pathlib import Path
import subprocess
import tempfile
import sys

here = Path(__file__).resolve().parent
source = here / "tzdata.zi"
version = source.read_text().splitlines()[0].removeprefix("# version ")
with tempfile.TemporaryDirectory(prefix="vibeos-zoneinfo-") as tmp:
    subprocess.run(["zic", "-b", "fat", "-d", tmp, str(source)], check=True)
    root = Path(tmp)
    zones, files, seen = {}, [], {}
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        blob = path.read_bytes()
        if not blob.startswith(b"TZif"):
            continue
        if blob not in seen:
            seen[blob] = len(files)
            files.append(base64.b64encode(blob).decode("ascii"))
        zones[path.relative_to(root).as_posix()] = seen[blob]
    # One line per zone/blob makes the generated data diffable.
    result = json.dumps({"version": version, "zones": zones, "files": files}, indent=1) + "\n"
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else here / "zoneinfo.json"
    target.write_text(result)
    print(f"{version}: {len(zones)} names, {len(files)} unique TZif files, {len(result)} bytes")
