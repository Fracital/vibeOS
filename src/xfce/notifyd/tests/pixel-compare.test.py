"""Pure comparator self-test using tiny PNGs; no browser or session."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class PixelCompare(unittest.TestCase):
    def test_exact_pixels_geometry_and_coverage(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            subprocess.run(["magick", "-size", "4x4", "xc:#112233", str(root / "a.png")], check=True)
            subprocess.run(["magick", str(root / "a.png"), "-fill", "#112234",
                            "-draw", "point 1,2", str(root / "b.png")], check=True)
            manifest = root / "pairs.json"
            pairs = [{"case": "example", "browser": browser, "scale": scale,
                      "wasm": {"png": "a.png", "rect": [0, 0, 4, 4]},
                      "native": {"png": "a.png", "rect": [0, 0, 4, 4]}}
                     for browser in ("Chromium", "Firefox") for scale in (1, 2)]

            def run():
                manifest.write_text(json.dumps(pairs))
                proc = subprocess.run([sys.executable, str(Path(__file__).with_name("pixel-compare.py")),
                                       str(manifest)], capture_output=True, text=True)
                return proc.returncode, json.loads(proc.stdout)

            self.assertEqual(run()[0], 0)
            pairs[0]["native"]["png"] = "b.png"
            code, result = run()
            self.assertEqual(code, 1)
            self.assertEqual(result["results"][0]["differentPixels"], 1)
            self.assertEqual(result["results"][0]["maxChannelDelta"], 1)
            self.assertEqual(result["results"][0]["differenceBounds"], [1, 2, 2, 3])
            pairs[0]["native"]["png"] = "a.png"
            pairs[0]["native"]["rect"] = [0, 0, 3, 4]
            self.assertFalse(run()[1]["results"][0]["geometryEqual"])
            pairs.pop()
            self.assertEqual(run()[1]["missingPairs"], [["example", "Firefox", 2]])


if __name__ == "__main__":
    unittest.main()
