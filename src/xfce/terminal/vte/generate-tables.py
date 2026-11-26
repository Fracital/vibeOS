#!/usr/bin/env python3
# VTE 0.76.6: convert parser-seq.py generated headers and charset headers.
# Invoke with upstream src, generated build src, and output directory.
import ast
import re
import sys
from pathlib import Path

upstream, build, out = map(Path, sys.argv[1:])
def uncomment(s):
    return re.sub(r'/\*.*?\*/|//[^\n]*', '', s, flags=re.S)

def notice(path):
    s = path.read_text()
    start = s.index('/*\n * Copyright')
    return s[start:s.index('*/', start)+2].replace('©', '(C)') + '\n'

names = re.findall(r'^_VTE_(?:CMD|NOP)\((\w+)\)', (build/'parser-cmd.hh').read_text(), re.M)
intermediates = ['NONE', 'SPACE', 'BANG', 'DQUOTE', 'HASH', 'CASH', 'PERCENT', 'AND',
                 'SQUOTE', 'POPEN', 'PCLOSE', 'MULT', 'PLUS', 'COMMA', 'MINUS', 'DOT', 'SLASH']
parameters = ['NONE', 'WHAT', 'GT', 'EQUAL', 'LT']
ts = notice(build/'parser-cmd.hh') + '// VTE 0.76.6 src/parser-seq.py; generated command tables.\n'
ts += '// PARSER_INCLUDE_NOP is off in the vibeOS wasm build.\n'
ts += 'export enum Command {\n' + ''.join(f'\t{n},\n' for n in names) + '}\n'
for file in ['c01','esc','csi','dcs','sci']:
    ts += f'\nexport const {file} = new Map<number, readonly [Command, number]>([\n'
    for m in re.finditer(r"^_VTE_SEQ\((\w+), \w+, (.+?), (\w+), (\d+), (\w+), (.*?) \)", (build/f'parser-{file}.hh').read_text(), re.M):
        name, final, param, ni, inter, flags = m.groups()
        f = ord(ast.literal_eval(final)) if final.startswith("'") else int(final,0)
        i = intermediates.index(inter)
        p = parameters.index(param)
        key = f if file == 'c01' else ((f-0x30) | ((i>>1)<<7)) if file == 'esc' else ((f-0x40) | ((p | i<<3)<<6))
        flag = 0 if flags == '0' else 1 if flags == 'VTE_DISPATCH_UNRIPE' else int(flags)
        ts += f'\t[{key}, [Command.{name}, {flag}]],\n'
    ts += ']);\n'
(out/'parser-seq.ts').write_text(ts)

def expand(s):
    s = re.sub(r'\b(?:IR_NAME|IR)\((\w+)\)',r'ISO_2375_IR_\1',s)
    s = re.sub(r'\b(?:DEC_NAME|DEC)\((\w+)\)',r'DEC_\1',s)
    s = re.sub(r'\b(?:NRCS_NAME|NRCS)\((\w+)\)',r'\1_NRCS',s)
    s = re.sub(r'\bSUPPLEMENTAL_NAME\((\w+)\)',r'ISO_\1_SUPPLEMENTAL',s)
    return s

source = upstream/'parser-charset.hh'
ts = notice(source) + '// VTE 0.76.6 src/parser-charset.hh, macro expansion in upstream order.\nexport enum Charset {\n'
for line in uncomment(source.read_text()).splitlines():
    line = line.strip()
    if not line or line.startswith('#'):
        continue
    line = expand(line)
    if line.startswith('_VTE_CHARSET('):
        line = line[13:-1]
    if line.startswith('ALIAS('):
        line = ' = '.join(x.strip() for x in line[6:-1].split(','))
    assert re.fullmatch(r'\w+(?: = \w+)?',line), line
    ts += '\t' + line + ',\n'
ts += '}\n'
(out/'parser-charset.ts').write_text(ts)

source = upstream/'parser-charset-tables.hh'
ts = notice(source) + '// VTE 0.76.6 src/parser-charset-tables.hh.\nimport { Charset } from \'./parser-charset.ts\';\n'
for name, data in re.findall(r'static uint8_t const (\w+)\[\] = \{(.*?)\};',uncomment(source.read_text()),re.S):
    values = [v.strip() for v in expand(data).split(',') if v.strip()]
    values = ['NONE' if v == 'NA' else 'RETURN' if v == 'RET' else v.removeprefix('VTE_CHARSET_') for v in values]
    ts += f'export const {name} = new Uint8Array([\n' + ''.join(f'\tCharset.{v},\n' for v in values) + ']);\n'
(out/'parser-charset-tables.ts').write_text(ts)
