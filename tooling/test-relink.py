#!/usr/bin/env python3
"""Run the real saved-link rewriter with normal and nested scratch checkouts."""
import pathlib
import shlex
import shutil
import subprocess
import tempfile
import unittest

SOURCE = pathlib.Path(__file__).resolve().parents[1] / "wasm/xfce/vibeos-session-wasm/relink.py"


class RelinkPaths(unittest.TestCase):
    def test_nested_parity_and_multiple_path_arguments(self):
        with tempfile.TemporaryDirectory(prefix="relink-test-") as tmp:
            root = pathlib.Path(tmp) / ".parity" / "scratch"
            script = root / "wasm/xfce/vibeos-session-wasm/relink.py"
            script.parent.mkdir(parents=True)
            shutil.copyfile(SOURCE, script)
            stage = root / ".parity"
            for path in ("dbus/obj/gdbus-wasm-transport.o", "taskmanager/self-symbols.o"):
                file = stage / path
                file.parent.mkdir(parents=True, exist_ok=True)
                file.touch()
            # Test a saved link emitted by this nested checkout, and a
            # foreign nested checkout, plus independent comma-list paths.
            foreign = pathlib.Path(tmp) / "previous/.parity/owner/.parity"
            saved = root / "saved.sh"
            tokens = ["emcc", "-o", "old.js",
                      str(stage / "dbus/obj/gdbus-wasm-transport.o"),
                      str(foreign / "taskmanager/self-symbols.o"),
                      "-I" + str(foreign / "include"),
                      "-Wl,-rpath," + str(foreign / "lib") + "," + str(stage / "other"),
                      "-L" + str(pathlib.Path(tmp) / "original/.parity/plain")]
            saved.write_text(shlex.join(tokens) + "\n")
            args = ["python3", str(script), str(saved), str(root), "out.js",
                    "kfd.js", "runtime.o", "", "frame.o"]
            # The runtime object is added by relink.py and checked too.
            (root / "runtime.o").touch()
            result = subprocess.run(args, text=True, capture_output=True, check=True)
            rewritten = shlex.split(result.stdout.splitlines()[-1])
            for value in (str(stage / "dbus/obj/gdbus-wasm-transport.o"),
                          str(stage / "taskmanager/self-symbols.o"),
                          "-I" + str(stage / "include"),
                          "-Wl,-rpath," + str(stage / "lib") + "," + str(stage / "other"),
                          "-L" + str(stage / "plain")):
                self.assertIn(value, rewritten)
            self.assertNotIn("/scratch/.parity/scratch/.parity/", result.stdout)


if __name__ == "__main__":
    unittest.main()
