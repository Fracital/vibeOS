#!/usr/bin/env python3
"""Stage an exact-source-checked GObject callback ABI header in a new directory."""

import argparse
import hashlib
from pathlib import Path

EXPECTED_SHA256 = '73371810832a619722124a7ef84cf376a84f2622bb9b27b752144f6c52f49f4d'
SOURCES = {
    'gtype.h': EXPECTED_SHA256,
    'gobject.c': '10f49799f776725eec183343f06658f0fd1285574e7dd0ffff8549906707a374',
    'gparam.c': '59ab7e1283162ad96c894409e8bd4d88732c18e0876a223b20b16045bc30b7f5',
    'gdk-pixbuf.c': 'cac75c3659dcf310ad880cf692b0a233b40bcacc4c2739659fb4dfb57f37c277',
}


def replace_exact(text: str, old: str, new: str, count: int = 1) -> str:
    actual = text.count(old)
    if actual != count:
        raise ValueError(f'expected {count} matches, found {actual}: {old[:80]!r}')
    return text.replace(old, new)


def patch(text: str) -> str:
    slash = chr(92)
    old = f'static void     type_name##_class_intern_init (gpointer klass) {slash}'
    new = f'static void     type_name##_class_intern_init (gpointer klass, gpointer class_data) {slash}'
    text = replace_exact(text, old, new, 2)
    old = f'{chr(123)} {slash}\n  type_name##_parent_class'
    new = f'{chr(123)} {slash}\n  (void) class_data; {slash}\n  type_name##_parent_class'
    text = replace_exact(text, old, new, 2)
    old = f'static GType    type_name##_get_type_once     (void); {slash}'
    new = '\n'.join([
        f'static void     type_name##_instance_intern_init (GTypeInstance *instance, gpointer g_class) {slash}',
        f'{chr(123)} {slash}',
        f'  (void) g_class; {slash}',
        f'  type_name##_init ((TypeName *) instance); {slash}',
        f'{chr(125)} {slash}',
        old,
    ])
    text = replace_exact(text, old, new)
    text = replace_exact(text, '(GClassInitFunc)(void (*)(void)) type_name##_class_intern_init',
                         '(GClassInitFunc) type_name##_class_intern_init')
    text = replace_exact(text, '(GInstanceInitFunc)(void (*)(void)) type_name##_init',
                         '(GInstanceInitFunc) type_name##_instance_intern_init')
    interface_decl = f'static void     type_name##_default_init        (TypeName##Interface *klass); {slash}'
    interface_wrapper = '\n'.join([
        interface_decl,
        f'static void     type_name##_default_intern_init (gpointer klass, gpointer class_data) {slash}',
        f'{chr(123)} {slash}',
        f'  (void) class_data; {slash}',
        f'  type_name##_default_init ((TypeName##Interface *) klass); {slash}',
        f'{chr(125)} {slash}',
    ])
    text = replace_exact(text, interface_decl, interface_wrapper)
    text = replace_exact(text, '(GClassInitFunc)(void (*)(void)) type_name##_default_init',
                         '(GClassInitFunc) type_name##_default_intern_init')
    return text


def patch_gobject(text: str) -> str:
    text = replace_exact(text, 'void\n_g_object_type_init (void)', '''static void
g_object_do_class_init_wasm (gpointer klass, gpointer class_data)
{
  (void) class_data;
  g_object_do_class_init ((GObjectClass *) klass);
}

void
_g_object_type_init (void)''')
    return replace_exact(text, '(GClassInitFunc) g_object_do_class_init,',
                         'g_object_do_class_init_wasm,')


def patch_gparam(text: str) -> str:
    text = replace_exact(text, 'GType\ng_param_type_register_static (const gchar',
                         '''static void
param_spec_instance_init_wasm (GTypeInstance *instance, gpointer g_class)
{
  GQuark key = g_quark_from_static_string ("gparam-wasm-instance-init");
  void (*init) (GParamSpec *) = (void (*)(GParamSpec *)) g_type_get_qdata (G_TYPE_FROM_CLASS (g_class), key);
  if (init)
    init ((GParamSpec *) instance);
}

GType
g_param_type_register_static (const gchar''')
    text = replace_exact(text,
                         'info.instance_init = (GInstanceInitFunc) pspec_info->instance_init;',
                         'info.instance_init = pspec_info->instance_init ? param_spec_instance_init_wasm : NULL;')
    return replace_exact(text, 'return g_type_register_static (G_TYPE_PARAM, name, &info, 0);',
                         '''GType type = g_type_register_static (G_TYPE_PARAM, name, &info, 0);
  if (type && pspec_info->instance_init)
    g_type_set_qdata (type, g_quark_from_static_string ("gparam-wasm-instance-init"), (gpointer) pspec_info->instance_init);
  return type;''')


def patch_pixbuf(text: str) -> str:
    for name, typ in [('gdk_pixbuf_icon_iface_init', 'GIconIface'),
                      ('gdk_pixbuf_loadable_icon_iface_init', 'GLoadableIconIface')]:
        old = f'{name} ({typ} *iface)'
        new = f'{name} ({typ} *iface, gpointer iface_data)'
        text = replace_exact(text, old, new, 2)
        text = replace_exact(text, f'{new}\n{{',
                             f'{new}\n{{\n  (void) iface_data;')
    return text


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    original = args.source.read_bytes()
    sha = hashlib.sha256(original).hexdigest()
    expected = SOURCES.get(args.source.name)
    if not expected or sha != expected:
        raise SystemExit(f'unknown source {args.source.name}: SHA256 {sha}; expected {expected}')
    modifiers = {'gtype.h': patch, 'gobject.c': patch_gobject,
                 'gparam.c': patch_gparam, 'gdk-pixbuf.c': patch_pixbuf}
    result = modifiers[args.source.name](original.decode('utf-8'))
    args.destination.parent.mkdir(parents=True, exist_ok=True)
    args.destination.write_text(result, encoding='utf-8')
    print(f'staged patched header at {args.destination}')


if __name__ == '__main__':
    main()
