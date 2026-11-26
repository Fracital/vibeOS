#!/usr/bin/env python3
"""Extract GLib 2.86.0 Unicode 16.0.0 tables; no host Unicode dependency."""
import json
import re
import sys
from pathlib import Path

root = Path(sys.argv[1])
d = root / 'glib'
decomp = (d / 'gunidecomp.h').read_text()
compose = (d / 'gunicomp.h').read_text()
assert 'G_UNICODE_DATA_VERSION "16.0.0"' in (d / 'gunichartables.h').read_text()
maximum = 0x110000 // 256

def body(source, name):
    return re.search(r'\b' + name + r'\[.*?\]\s*=\s*\{(.*?)\};', source, re.S).group(1)

def numbers(source, name):
    s = re.sub(r'/\*.*?\*/', '', body(source, name), flags=re.S)
    s = s.replace('G_UNICODE_NOT_PRESENT_OFFSET', '65535')
    s = re.sub(r'(\d+)\s*\+\s*G_UNICODE_MAX_TABLE_INDEX', lambda m: str(int(m[1]) + maximum), s)
    return [int(n, 0) for n in re.findall(r'0x[0-9a-fA-F]+|\d+', s)]

def expanded(source, table, data, pagebase=0):
    table = numbers(source, table)
    data = numbers(source, data)
    for page, index in enumerate(table):
        for low in range(256):
            value = index - maximum if index >= maximum else data[index * 256 + low]
            if value:
                yield (page + pagebase) * 256 + low, value

ccc = dict(expanded(decomp, 'combining_class_table_part1', 'cclass_data'))
ccc.update(expanded(decomp, 'combining_class_table_part2', 'cclass_data', 0xe00))
strings = re.search(r'\bdecomp_expansion_string\[\]\s*=\s*(.*?);', decomp, re.S)[1]
raw = b''.join(bytes(literal, 'ascii').decode('unicode_escape').encode('latin1') for literal in re.findall(r'"([^"]*)"', strings))
def expansion(offset):
    return raw[offset:raw.index(b'\0', offset)].decode('utf-8')
canonical, compatibility = {}, {}
entries = numbers(decomp, 'decomp_table')
for cp, canon, compat in zip(entries[::3], entries[1::3], entries[2::3]):
    if canon != 65535:
        canonical[cp] = expansion(canon)
    if compat != 65535:
        compatibility[cp] = expansion(compat)
indices = {index: cp for cp, index in expanded(compose, 'compose_table', 'compose_data')}
assert set(indices) == set(range(1, 456))
pairs = {}
for i, (b, result) in enumerate(zip(*[iter(numbers(compose, 'compose_first_single'))]*2), 149):
    pairs[(indices[i], b)] = result
for i, (a, result) in enumerate(zip(*[iter(numbers(compose, 'compose_second_single'))]*2), 424):
    pairs[(a, indices[i])] = result
for name, first, second, width in [('compose_array', 1, 381, 43), ('compose_either_array', 441, 441, 15)]:
    for i, result in enumerate(numbers(compose, name)):
        if result:
            pairs[(indices[first+i//width], indices[second+i%width])] = result
fold = {}
for line in (d / 'tests/casefold.txt').read_text().splitlines():
    if '\t' in line and not line.startswith('#'):
        a, b = line.split('\t')
        if len(a) == 1:
            fold[ord(a)] = b
# Emit strings of hex records to avoid huge inferred tuple types in TS.
def records(mapping):
    return ' '.join(f'{k:x}:'+('.'.join(f'{ord(c):x}' for c in v) if isinstance(v, str) else f'{v:x}') for k,v in sorted(mapping.items()))
out = Path(__file__).with_name('thunar-unicode-data.ts')
with out.open('w') as f:
    f.write('// Generated from GLib e33be08 (2.86.0), Unicode 16.0.0.\n// Unicode data © 2024 Unicode, Inc. See UNICODE.LICENSE.\n')
    for name, data in [('combiningClasses', ccc), ('canonicalDecomposition', canonical), ('compatibilityDecomposition', compatibility), ('caseFolding', fold), ('compositionPairs', {a*0x110000+b:v for (a,b),v in pairs.items()})]:
        print(name, len(data))
        f.write(f'export const {name} =\n')
        lines = records(data).split(' ')
        for i in range(0, len(lines), 16):
            f.write('\t'+json.dumps(' '.join(lines[i:i+16])+(' ' if i+16<len(lines) else ''))+(' +\n' if i+16<len(lines) else ';\n'))
