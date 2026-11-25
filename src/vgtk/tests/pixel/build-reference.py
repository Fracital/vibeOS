#!/usr/bin/env python3
"""Relink only the deterministic fixture using an existing session GTK recipe.
Run after coordinator approval through slot build. All outputs are private.
"""
import argparse
import os
from pathlib import Path
import shlex
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument("--checkout", type=Path, required=True)
parser.add_argument("--out", type=Path, required=True)
parser.add_argument("--client-lib", type=Path, required=True)
args = parser.parse_args()
checkout = args.checkout.resolve()
out = args.out.resolve()
out.mkdir(parents=True, exist_ok=True)
recipe = checkout / ".parity/vibeos-session-wasm/work/gtk-client-link.sh"
lines = recipe.read_text().splitlines()
cwd = Path(shlex.split(next(line for line in lines if line.startswith("cd ")))[1])
link = shlex.split(next(line for line in lines if line.startswith("emcc ")))
assert Path(link[1]).name == "gtk-broadway-demo.o", "GTK recipe changed"
output = link.index("-o") + 1
assert Path(link[output]).name == "gtk-client.js"
root = checkout / ".parity/xfce-gtk3-build"
upstream = Path(os.environ.get("XFCE_DEMO", "/home/dev/src/xfce-demo")) / "upstream/gtk3"
env = os.environ.copy()
env["PKG_CONFIG_PATH"] = ""
env["PKG_CONFIG_LIBDIR"] = str(root / "pkgconfig-tools") + ":" + str(root / "merged-prefix/lib/pkgconfig")
flags = shlex.split(subprocess.check_output(["pkg-config", "--cflags", "atk", "pangocairo", "gdk-pixbuf-2.0", "gio-unix-2.0"], env=env, text=True))
source = Path(__file__).with_name("reference.c").resolve()
obj = out / "reference.o"
subprocess.run(["emcc", "-pthread", "-O0", "-I" + str(root / "gtk-build"), "-I" + str(root / "gtk-build/gdk"), "-I" + str(root / "gtk-build/gtk"), "-I" + str(upstream), "-I" + str(upstream / "gdk"), "-I" + str(upstream / "gtk"), *flags, "-c", str(source), "-o", str(obj)], check=True, env=env, cwd=out)
client_lib = args.client_lib.resolve()
assert client_lib.is_file() and client_lib.name == "libvibeos-broadway-wasm-client.a"
# Replace the missing shared client archive explicitly, do not borrow another port.
link[link.index("-lvibeos-broadway-wasm-client")] = str(client_lib)
link[1] = str(obj)
link[output] = str(out / "gtk-client.js")
subprocess.run(link, check=True, env=env, cwd=cwd)
print("Built private GTK fixture:", out / "gtk-client.wasm")
