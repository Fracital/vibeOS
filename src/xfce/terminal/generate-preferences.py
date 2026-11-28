#!/usr/bin/env python3
"""Generate GParamSpec data from the exact upstream terminal-preferences.c/h."""
import pathlib,re,json,sys
u=pathlib.Path(sys.argv[1])
s=(u/'terminal-preferences.c').read_text()
h=(u/'terminal-preferences.h').read_text()
enums={'GTK_TYPE_POSITION_TYPE':['GTK_POS_LEFT','GTK_POS_RIGHT','GTK_POS_TOP','GTK_POS_BOTTOM']}
for group,body in re.findall(r'typedef enum /\*< enum,prefix=([A-Z_]+) >\*/\s*\{(.*?)\}',h,re.S):
    enums[group.replace('TERMINAL_','TERMINAL_TYPE_',1)]=re.findall(r'\b'+group+r'_[A-Z_]+\b',re.sub(r'/\*.*?\*/','',body))
props={}
for kind,name,legacy,args in re.findall(r'g_param_spec_(\w+)\s*\("([^"]+)",\s*NULL,\s*"([^"]+)",\s*(.*?),\s*G_PARAM_READWRITE\s*\|\s*G_PARAM_STATIC_STRINGS\)',s,re.S):
    if kind=='enum':
        typ,default=map(str.strip,args.split(','))
        values=enums[typ];spec=[kind,legacy,values.index(default),values]
    elif kind=='string':
        val=None if args=='NULL' else ''.join(json.loads(x) for x in re.findall(r'"(?:[^"\\]|\\.)*"',args))
        spec=[kind,legacy,val]
    elif kind=='boolean':spec=[kind,legacy,args=='TRUE']
    elif kind in ('double','uint'):
        def number(v):
            v=v.strip().replace('u','')
            if '*' in v:return int(v.split('*')[0])*int(v.split('*')[1])
            return float(v) if '.' in v else int(v)
        lo,hi,val=map(number,args.split(','));spec=[kind,legacy,val,lo,hi]
    else:raise ValueError(kind)
    props[name]=spec
assert len(props)==len(re.findall(r'g_param_spec_(?:enum|string|boolean|double|uint)\s*\(',s))
print('// Generated from xfce4-terminal '+(sys.argv[2] if len(sys.argv)>2 else 'bcc92696')+' terminal-preferences.c/h by generate-preferences.py.\n// SPDX-License-Identifier: GPL-2.0-or-later\nexport const preferenceSchema = '+json.dumps(props,indent=2,ensure_ascii=True)+' as const;')
