#!/usr/bin/env python3
"""Capture g_key_file_load_from_data and g_key_file_get_string on host GLib."""
import base64
import ctypes as C
import json
import subprocess

g = C.CDLL('libglib-2.0.so.0')
g.g_key_file_new.restype = C.c_void_p
g.g_key_file_load_from_data.argtypes = [C.c_void_p, C.c_char_p, C.c_size_t, C.c_int, C.c_void_p]
g.g_key_file_load_from_data.restype = C.c_int
g.g_key_file_get_string.argtypes = [C.c_void_p, C.c_char_p, C.c_char_p, C.c_void_p]
g.g_key_file_get_string.restype = C.c_void_p
g.g_key_file_free.argtypes = [C.c_void_p]
g.g_free.argtypes = [C.c_void_p]
prefix = b'[Desktop Entry]\n'
cases = {
    'empty': b'', 'comment-only': b'# comment\n', 'no-group': b'Name=x\n',
    'missing-bracket': b'[Desktop Entry\nName=x', 'inline-group-comment': b'[Desktop Entry] # x\nName=x',
    'leading-space': b'  [Desktop Entry]  \n  Name = value  \n',
    'crlf': b'[Desktop Entry]\r\nName=hello\r\n',
    'duplicate': prefix + b'Name=first\nName=second',
    'duplicate-group': prefix + b'Name=first\n[Desktop Entry]\nName=second',
    'empty-key': prefix + b'=value', 'empty-value': prefix + b'Name=',
    'bad-key-bracket': prefix + b'Name[=x', 'invalid-key-utf8': prefix + b'Na\xffme=x',
    'invalid-value-utf8': prefix + b'Name=\xff', 'invalid-duplicate': prefix + b'Name=good\nName=\xff',
    'bom': b'\xef\xbb\xbf' + prefix + b'Name=x',
    'nul': prefix + b'Name=abc\x00tail\n',
    'bad-escape': prefix + b'Name=abc\\q', 'good-escape': prefix + b'Name=\\sabc\\n',
    'group-tab': b'[Desktop\tEntry]\nName=x', 'bare-line': prefix + b'Name=x\nnot a key',
    'non-utf8-comment': b'#\xff\n' + prefix + b'Name=x',
}
out = []
for label, data in cases.items():
    f = g.g_key_file_new()
    ok = len(data) == 0 or bool(g.g_key_file_load_from_data(f, data, len(data), 3, None))
    value = None
    if ok:
        ptr = g.g_key_file_get_string(f, b'Desktop Entry', b'Name', None)
        if ptr:
            value = C.string_at(ptr).decode('utf8')
            g.g_free(ptr)
    g.g_key_file_free(f)
    out.append({'name': label, 'bytes': base64.b64encode(data).decode(), 'ok': ok, 'value': value})
print(json.dumps({'source': 'host GLib ' + subprocess.check_output(['pkg-config','--modversion','glib-2.0'], text=True).strip(), 'cases': out}, indent=2))
