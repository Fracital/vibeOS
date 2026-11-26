#!/usr/bin/env python3
# VTE 0.76.6 unicode-width.hh, modes.py generated headers.
import re,sys
from pathlib import Path
upstream,build,out=map(Path,sys.argv[1:])
s=(upstream/'unicode-width.hh').read_text()
maj,minor=s.split('static uint8_t _vte_width_min_table[][64] = {',1)
major=[int(n)+(252 if t=='WIDTH' else 0) for t,n in re.findall(r'\b(WIDTH|MIN_TABLE)\((\d+)\),',maj)]
small=[(int(a)<<6)|(int(b)<<4)|(int(c)<<2)|int(d) for a,b,c,d in re.findall(r'WIDTHS\(\s*(\d),\s*(\d),\s*(\d),\s*(\d)\s*\)',minor)]
assert len(major)==4352 and len(small)==109*64
def array(name,values):
    return 'const '+name+' = new Uint8Array([\n'+''.join('\t'+', '.join(map(str,values[i:i+32]))+',\n' for i in range(0,len(values),32))+']);\n'
ts='// VTE 0.76.6 src/unicode-width.hh, generated with GLib 2.78.0 upstream.\n// SPDX-License-Identifier: LGPL-3.0-or-later\n'
ts+=array('major',major)+array('minor',small)
ts+='''
export function unicharWidth(c: number, ambiguousWidth: number): number {
	if(c<0x80)return 1;
	let x=major[Math.floor(c/256)];
	if(x>=252)x-=252;
	else x=(minor[x*64+Math.floor(c%256/4)]>>(6-(c%4)*2))&3;
	if(x===3)x=ambiguousWidth;
	return x;
}
'''
(out/'unicode-width.ts').write_text(ts)
ts='// VTE 0.76.6 generated modes-ecma.hh and modes-dec.hh.\n// Copyright (C) 2018, 2020 Christian Persch\n// SPDX-License-Identifier: LGPL-3.0-or-later\n'
for file,name in [('ecma','ECMA'),('dec','Private')]:
    ts+=f'export const {name}Modes = [\n'
    for m in re.finditer(r'^MODE(_FIXED)?\((\w+), (\d+)(?:, ALWAYS_(SET|RESET))?\)',(build/f'modes-{file}.hh').read_text(),re.M):
        fixed,key,param,value=m.groups()
        v='true' if value=='SET' else 'false' if value=='RESET' else 'null'
        ts+=f"\t['{key}', {param}, {v}],\n"
    ts+='] as const;\n'
(out/'modes-tables.ts').write_text(ts)
