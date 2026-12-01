#!/usr/bin/env python3
# Emit ff/datatext.ts: FASTFETCH_DATATEXT_JSON_HELP as CMakeLists.txt makes it
# (json.dump with separators=(',',':'), ensure_ascii on) and the structure.
import json, sys
src, out = sys.argv[1], sys.argv[2]
with open(src) as f:
    text = json.dumps(json.load(f), separators=(',', ':'))
structure = "Title:Separator:OS:Host:Kernel:Uptime:Packages:Shell:Display:DE:WM:WMTheme:Theme:Icons:Font:Cursor:Terminal:TerminalFont:CPU:GPU:Memory:Swap:Disk:LocalIp:Battery:PowerAdapter:Locale:Break:Colors"
def lit(s):
    return "'" + s.replace('\\', '\\\\').replace("'", "\\'") + "'"
with open(out, 'w') as f:
    f.write('// fastfetch 2.71.0 src/fastfetch_datatext.h.in as CMakeLists.txt fills it:\n')
    f.write('// doc/help.json minified by Python json.dump (ASCII only) and DEFAULT_STRUCTURE.\n')
    f.write('export const FASTFETCH_DATATEXT_JSON_HELP = ' + lit(text) + ';\n')
    f.write('export const FASTFETCH_DATATEXT_STRUCTURE = ' + lit(structure) + ';\n')
