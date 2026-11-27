#!/usr/bin/env python3
"""Generate TS bidi class/bracket ranges from FriBidi 1.0.16 packed tables."""
import re
import sys
from pathlib import Path

root = Path(sys.argv[1])
def unpack(file, prefix, shift, names=None):
    text = (root / file).read_text()
    defines = {k: int(v, 0) for k, v in re.findall(r'#define ('+prefix+r'Lev1_\w+) (0x[0-9a-fA-F]+)', text)}
    def array(level):
        raw = re.search(r'\b'+prefix+r'Lev'+str(level)+r'\[.*?\]\s*=\s*\{([\s\S]*?)\};', text)[1]
        raw = re.sub(r'^#.*$', '', raw, flags=re.M)
        raw = re.sub(r'/\*[\s\S]*?\*/', '', raw)
        return [names[x] if names and x in names else defines[x] if x in defines else int(x, 0) for x in re.findall(r'\w+|-\d+', raw)]
    a,b = array(1),array(0)
    return [a[b[i>>shift]+(i&((1<<shift)-1))] for i in range(len(b)<<shift)]

names = 'LTR RTL AL EN AN ES ET CS NSM BN BS SS WS ON LRE RLE LRO RLO PDF LRI RLI FSI PDI'.split()
ids = {x:i for i,x in enumerate(names)}
bidi = unpack('bidi-type.tab.i','Bid',8,ids)
typ = unpack('brackets-type.tab.i','Brt',7)
delta = unpack('brackets.tab.i','Brk',6)
print('// Generated from GNU FriBidi 1.0.16 Unicode 16.0.0 tables by genTables.py.')
print('export const bidiNames='+repr(names).replace("'",'"')+' as const;')
print('export type BidiType=typeof bidiNames[number];')
print('const ranges=new Uint32Array([')
start=0
for i,v in enumerate(bidi):
    if v!=bidi[start]:
        print(f' {start},{bidi[start]},')
        start=i
print(f' {start},{bidi[start]},\n]);')
print('export function bidiType(cp:number):BidiType{let l=0,h=ranges.length/2;while(l+1<h){const m=(l+h)>>1;if(ranges[2*m]<=cp)l=m;else h=m;}return bidiNames[ranges[2*l+1]];}')
print('const brackets=new Map<number,number>([')
for i,t in enumerate(typ):
    if t: print(f' [{i},{(i+delta[i]) | (0x80000000 if t&2 else 0)}],')
print(']);\nexport function bidiBracket(cp:number):number{return brackets.get(cp)??0;}')
