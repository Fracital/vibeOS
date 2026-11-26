import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {DrawingMetrics} from '../../../.parity/app-oracle/js/vte/drawing-cairo.js';
import {terminalScreenGeometryHints,terminalScreenForceResizeWindow,constrainTerminalWindow} from '../../../.parity/app-oracle/js/screen-geometry.js';
const m=new DrawingMetrics({width:8,ascent:13,descent:4}),border={left:1,right:1,top:1,bottom:1};
test('terminal screen requistion and resize increments: 100x40',()=>{
 const grid={columns:100,rows:40},req={width:802,height:682};
 const hints=terminalScreenGeometryHints(m,grid,req,req,req);
 assert.deepEqual(hints,{baseWidth:2,baseHeight:2,minWidth:34,minHeight:19,widthInc:8,heightInc:17});
 assert.deepEqual(terminalScreenForceResizeWindow(m,border,100,40,grid,req,req),req);
 assert.deepEqual(constrainTerminalWindow(req,hints,{width:0,height:0}),req);
});
test('measured first-map CSD and GDK increments reproduce the frozen allocation',()=>{
 const req={width:802,height:682},grid={columns:21,rows:2};
 // Instrumented original session terminal-screen.c, Chromium 1x.
 const terminalRequest={width:170,height:36};
 const hints=terminalScreenGeometryHints(m,grid,terminalRequest,{width:185,height:46},{width:237,height:135});
 assert.deepEqual(hints,{baseWidth:54,baseHeight:91,minWidth:86,minHeight:108,widthInc:8,heightInc:17});
 assert.deepEqual(terminalScreenForceResizeWindow(m,border,100,40,grid,terminalRequest,terminalRequest),req);
 assert.deepEqual(constrainTerminalWindow(req,hints,{width:0,height:0}),{width:798,height:669});
 // Differential against actual installed libgdk-3, not the JS formula.
 const cases=[req,{width:800,height:700},{width:33,height:19},{width:1602,height:1340}];
 const program=`
import ctypes as c,json,sys
class Geometry(c.Structure):
 _fields_=[(k,c.c_int) for k in ["min_width","min_height","max_width","max_height","base_width","base_height","width_inc","height_inc"]]+[("min_aspect",c.c_double),("max_aspect",c.c_double),("win_gravity",c.c_int)]
lib=c.CDLL("libgdk-3.so.0")
f=lib.gdk_window_constrain_size;f.argtypes=[c.POINTER(Geometry),c.c_uint,c.c_int,c.c_int,c.POINTER(c.c_int),c.POINTER(c.c_int)]
g=Geometry(86,108,2147483647,2147483647,54,91,8,17,0,0,1)
out=[]
for p in json.loads(sys.argv[1]):
 w=c.c_int();h=c.c_int();f(c.byref(g),2|8|32,p["width"],p["height"],c.byref(w),c.byref(h));out.append({"width":w.value,"height":h.value})
print(json.dumps(out))
`;
 const actual=JSON.parse(execFileSync('python3',['-c',program,JSON.stringify(cases)],{encoding:'utf8'}));
 assert.deepEqual(cases.map(r=>constrainTerminalWindow(r,hints,{width:0,height:0})),actual);
});
