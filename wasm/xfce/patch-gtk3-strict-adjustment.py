#!/usr/bin/env python3
"""Source-pin and stage GTK Adjustment in an isolated strict-ABI build."""
import argparse
import hashlib
from pathlib import Path

EXPECTED = '592ce152877541903e25344e7478a904d0c372ce3de1cbbdf8bb2c952c001a3f'

parser = argparse.ArgumentParser()
parser.add_argument('source', type=Path)
parser.add_argument('output', type=Path)
args = parser.parse_args()
original = args.source.read_bytes()
digest = hashlib.sha256(original).hexdigest()
if digest != EXPECTED:
    raise SystemExit(f'GtkAdjustment source SHA256 mismatch: {digest}, expected {EXPECTED}')
if original.count(b'G_DEFINE_TYPE_WITH_PRIVATE (GtkAdjustment, gtk_adjustment, G_TYPE_INITIALLY_UNOWNED)') != 1:
    raise SystemExit('Unexpected upstream GtkAdjustment GType declaration')
args.output.parent.mkdir(parents=True, exist_ok=True)
args.output.write_bytes(original)
print('PASS pinned upstream GtkAdjustment source, staged untouched for corrected GType macro compilation')
