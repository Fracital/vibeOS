import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {compositeCairoGlyphRun:draw,cairoGlyphPhase,cairoGlyphPosition,cairoGlyphMetricBox}=await import(pathToFileURL(resolve(process.argv[2]??'.','cairo/cairoGlyphRun.js')).href);
const target=(width,height)=>({width,height,stride:width*4,pixels:new Uint8Array(width*height*4),scale:1});
const glyph=(x,y,metrics,bytes,format=2,componentAlpha=false)=>({x,y,metrics,mask:{format,componentAlpha,width:2,height:1,stride:bytes.length,originX:0,originY:0,bytes:Uint8Array.from(bytes)}});
const words=t=>Array.from(new Uint32Array(t.pixels.buffer));
assert.equal(cairoGlyphPosition(1.875),2);
assert.equal(cairoGlyphPhase(1.625),3);
assert.deepEqual(cairoGlyphMetricBox([{x:-1,y:3},{x:4,y:-2}],.5,true),[-1,-2,2,1]);
// Unclipped no-mask run retains a raster fringe beyond its metrics box.
let t=target(4,2);
draw(t,0xffffffff,[glyph(.25,0,[0,0,1,1],[128,64])]);
assert.deepEqual(words(t),[0x80808080,0x40404040,0,0,0,0,0,0]);
// A bounded destination clips that fringe against the metrics box.
t=target(4,1);
draw(t,0xffffffff,[glyph(.25,0,[0,0,1,2],[128,64])]);
assert.deepEqual(words(t),[0x80808080,0,0,0]);
// Overlap accumulates ADD coverage before one OVER, rather than two OVERs.
t=target(4,1);
draw(t,0xffffffff,[glyph(0,0,[0,0,2,1],[128,64]),glyph(0,0,[0,0,2,1],[128,64])]);
assert.deepEqual(words(t),[0xffffffff,0x80808080,0,0]);
// A1 and LCD component alpha.
t=target(4,1);draw(t,0xffffffff,[glyph(0,0,[0,0,2,1],[1],3)]);
assert.deepEqual(words(t),[0xffffffff,0,0,0]);
t=target(4,1);draw(t,0xffffffff,[glyph(0,0,[0,0,2,1],[16,32,64,128,0,0,0,0],0,true)]);
assert.deepEqual(words(t),[0x80402010,0,0,0]);
console.log('Cairo glyph-run phase, clipped fringe, ADD overlap, A1 and LCD: PASS');
