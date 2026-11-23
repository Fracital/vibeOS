#!/usr/bin/env python3
"""Reapply pinned GType ABI patch without changing the installed headers."""
import argparse
import hashlib
import importlib.util
import re
import shutil
from pathlib import Path

GTYPE_SHA = '73371810832a619722124a7ef84cf376a84f2622bb9b27b752144f6c52f49f4d'
PANGO_SHA = 'c804cc0e0f364d1e9f67cdc3ee44f93d3f0bc67be073525c60087a017455199e'
GOBJECT_SHA = '10f49799f776725eec183343f06658f0fd1285574e7dd0ffff8549906707a374'
PANGO_INTERFACE_FILES = {
    'pango-fontmap.c': ('65cab1d7c61eba7c833e6e31a2fe07807b8ac492a4e97d6b374e039853d254d5',
                        [('pango_font_map_list_model_init', 'GListModelInterface', 2)]),
    'pangofc-fontmap.c': ('2d38cd77669fa72b2b3a3f6e0f931d4a754068b11d7077d6a78945ea98d15db3',
                          [('pango_fc_font_map_list_model_init', 'GListModelInterface', 1),
                           ('pango_fc_family_list_model_init', 'GListModelInterface', 1)]),
    'pangocairo-fcfontmap.c': ('ea28db839e1468bc0e01730027f18c637665f4de3805d043146269b116ce1eff',
                               [('cairo_font_map_iface_init', 'PangoCairoFontMapIface', 1)]),
    'pangocairo-fcfont.c': ('77b90ec43bf1d725289880e0c0df062b84d5a4d8b26914f04dec208482487723',
                            [('cairo_font_iface_init', 'PangoCairoFontIface', 1)]),
    'fonts.c': ('3414b860bf9bdfa98fb4bb59b822af285be427c2a7f19f7c28fe1d9c5242d6ed',
                [('pango_font_family_list_model_init', 'GListModelInterface', 1)]),
}
PANGO_GFUNC_SHA = 'dd6a0a2eae3ff836903839f3e289e58b953778b7e75d2455e9d7360dbbb2ccab'


def verify(path, expected):
    actual = hashlib.sha256(path.read_bytes()).hexdigest()
    if actual != expected:
        raise RuntimeError(f'source SHA256 mismatch: {path} actual={actual} expected={expected}')


def patch_interfaces(source, destination):
    # Explicitly fix GInterfaceInitFunc's two-pointer ABI, including forward
    # declarations. This is source-compatible C and never changes installed
    # GLib headers or any tracked source tree.
    for filename, (digest, functions) in PANGO_INTERFACE_FILES.items():
        original = source / 'pango' / filename
        verify(original, digest)
        data = original.read_text(encoding='utf-8')
        for func, type_name, occurrences in functions:
            pattern = rf'({func}\s*\({type_name}\s*\*iface)\)'
            data, count = re.subn(pattern, r'\1, gpointer iface_data)', data)
            if count != occurrences:
                raise RuntimeError(f'expected {occurrences} signatures in {filename}:{func}, found {count}')
            # A definition, not a declaration, gets an unused-argument marker.
            pattern = rf'({func}\s*\({type_name}\s*\*iface, gpointer iface_data\)\s*\{{)'
            data, count = re.subn(pattern, r'\1\n  (void) iface_data;', data)
            if count != 1:
                raise RuntimeError(f'expected one function body in {filename}:{func}, found {count}')
        (destination / 'pango' / filename).write_text(data, encoding='utf-8')

    original = source / 'pango' / 'pangocairo-font.c'
    verify(original, PANGO_GFUNC_SHA)
    data = original.read_text(encoding='utf-8')
    old = 'free_metrics_info (PangoCairoFontMetricsInfo *info)\n{'
    new = '''free_metrics_info_wasm (gpointer data, gpointer user_data)
{
  (void) user_data;
  PangoCairoFontMetricsInfo *info = data;'''
    if data.count(old) != 1:
        raise RuntimeError('unexpected free_metrics_info definition')
    data = data.replace(old, new)
    old = 'g_slist_foreach (cf_priv->metrics_by_lang, (GFunc)free_metrics_info, NULL);'
    new = 'g_slist_foreach (cf_priv->metrics_by_lang, free_metrics_info_wasm, NULL);'
    if data.count(old) != 1:
        raise RuntimeError('unexpected g_slist_foreach callback cast')
    data = data.replace(old, new)
    (destination / 'pango' / 'pangocairo-font.c').write_text(data, encoding='utf-8')


def patch_gobject_weak_notify(source, destination, baseline_patcher):
    verify(source, GOBJECT_SHA)
    data = baseline_patcher.patch_gobject(source.read_text(encoding='utf-8'))
    original = 'void\ng_object_add_weak_pointer (GObject  *object,'
    wrapper = '''static void
g_object_nullify_weak_notify_wasm (gpointer data, GObject *object)
{
  (void) object;
  g_nullify_pointer ((gpointer *) data);
}

'''
    if data.count(original) != 1:
        raise RuntimeError('unexpected g_object_add_weak_pointer declaration')
    data = data.replace(original, wrapper + original)
    original = '(GWeakNotify) g_nullify_pointer'
    if data.count(original) != 2:
        raise RuntimeError('unexpected GWeakNotify cast count')
    data = data.replace(original, 'g_object_nullify_weak_notify_wasm')
    destination.write_text(data, encoding='utf-8')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--gtype', type=Path, required=True)
    parser.add_argument('--pango', type=Path, required=True)
    parser.add_argument('--overlay', type=Path, required=True)
    parser.add_argument('--patched-pango', type=Path, required=True)
    parser.add_argument('--gobject', type=Path, required=True)
    parser.add_argument('--patched-gobject', type=Path, required=True)
    args = parser.parse_args()
    verify(args.gtype, GTYPE_SHA)
    verify(args.pango / 'meson.build', PANGO_SHA)

    # Reuse the already source-reviewed GType macro rewrite, but never mutate
    # its authoring script or the shared GLib target prefix.
    patcher_path = Path(__file__).with_name('patch-gobject-wasm.py')
    spec = importlib.util.spec_from_file_location('pinned_gobject_patcher', patcher_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    result = module.patch(args.gtype.read_text(encoding='utf-8'))
    dest = args.overlay / 'gobject' / 'gtype.h'
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(result, encoding='utf-8')
    shutil.copytree(args.pango, args.patched_pango)
    patch_interfaces(args.pango, args.patched_pango)
    patch_gobject_weak_notify(args.gobject, args.patched_gobject, module)
    print(f'PASS source-pinned signature-correct GType macros staged at {dest}')
    print(f'PASS source-pinned Pango interface callback signatures staged at {args.patched_pango}')
    print(f'PASS source-pinned GObject weak-notify adapter staged at {args.patched_gobject}')


if __name__ == '__main__':
    main()
