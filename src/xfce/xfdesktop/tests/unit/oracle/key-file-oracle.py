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
g.g_key_file_get_value.argtypes = [C.c_void_p, C.c_char_p, C.c_char_p, C.c_void_p]
g.g_key_file_get_value.restype = C.c_void_p
g.g_key_file_get_comment.argtypes = [C.c_void_p, C.c_char_p, C.c_char_p, C.c_void_p]
g.g_key_file_get_comment.restype = C.c_void_p
g.g_key_file_free.argtypes = [C.c_void_p]
g.g_free.argtypes = [C.c_void_p]
prefix = b'[Desktop Entry]\n'
cases = {
    'comments-duplicates': b'#top\n[A]\n#first\nName=x\n#second\nName=y\n#before B\n[B]\n#first B\nName=b\n#before reopened A\n[A]\n#last A\nName=z\n#tail\n',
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
    'encoding-valid': prefix + b'Encoding=utf-8\nName=x',
    'encoding-invalid': prefix + b'Encoding=ISO-8859-1\nName=x',
    'encoding-trailing-space': prefix + b'Encoding=UTF-8 \nName=x',
    'encoding-later-group': b'[First]\nName=z\n' + prefix + b'Encoding=ISO-8859-1\nName=x',
    'key-interior-tab': prefix + b'Na\tme=x\nName=y',
    'key-trailing-tab': prefix + b'Name\t=x',
    'key-trailing-vtab': prefix + b'Name\v=x',
    'key-interior-control': prefix + b'Na\x01me=x\nName=y',
    'group-del': b'[Desktop\x7fEntry]\nName=x',
    'locale-space': prefix + b'Name[fr ca]=x\nName=y',
    'locale-slash': prefix + b'Name[fr/ca]=x\nName=y',
    'locale-empty': prefix + b'Name[]=x\nName=y',
    'locale-non-ascii': prefix + 'Name[日本語]=x\nName=y'.encode(),
    'locale-invalid-byte': prefix + b'Name[fr\xff]=x\nName=y',
    'group-invalid-byte': b'[Desktop\xffEntry]\nName=x\n' + prefix + b'Name=y',
    'key-invalid-byte-and-replacement': prefix + b'Na\xffme=x\n' + 'Na�me=y\nName=z'.encode(),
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
    raw = []
    comments = []
    if ok:
        for group, key in [(b'Desktop Entry', b'Na\xffme'), (b'Desktop Entry', 'Na�me'.encode()), (b'Desktop Entry', b'Name'), (b'Desktop\xffEntry', b'Name')]:
            ptr = g.g_key_file_get_value(f, group, key, None)
            raw.append(dict(group=base64.b64encode(group).decode(), key=base64.b64encode(key).decode(), value=base64.b64encode(C.string_at(ptr)).decode() if ptr else None))
            if ptr:
                g.g_free(ptr)
        if label == 'comments-duplicates':
            for group, key in [(None, None), (b'A', None), (b'A', b'Name'), (b'B', None), (b'B', b'Name')]:
                ptr = g.g_key_file_get_comment(f, group, key, None)
                comments.append(dict(group=group.decode() if group else None, key=key.decode() if key else None, value=C.string_at(ptr).decode() if ptr else None))
                if ptr:
                    g.g_free(ptr)
    g.g_key_file_free(f)
    out.append({'name': label, 'bytes': base64.b64encode(data).decode(), 'ok': ok, 'value': value, 'raw': raw, 'comments': comments})
print(json.dumps({'source': 'host GLib ' + subprocess.check_output(['pkg-config','--modversion','glib-2.0'], text=True).strip(), 'cases': out}, indent=2))
