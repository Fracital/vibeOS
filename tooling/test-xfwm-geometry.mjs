import assert from 'node:assert/strict';
import {test} from 'node:test';
import {constrainClientAxis,copyGeometryHints,keyboardResizeIncrement} from '../src/dom/xfwmGeometry.ts';
const hints={baseWidth:73,baseHeight:122,minWidth:113,minHeight:141,widthInc:10,heightInc:19};
test('terminal first map and resize use the client grid',()=>{
 assert.equal(constrainClientAxis(821,73,113,10,1280),813);
 assert.equal(constrainClientAxis(489,122,141,19,820),483);
 assert.equal(constrainClientAxis(908,73,113,10,1280),903);
 assert.equal(constrainClientAxis(543,122,141,19,820),540);
});
test('minimum and workarea fit',()=>{
 assert.equal(constrainClientAxis(1,73,113,10,1280),113);
 assert.equal(constrainClientAxis(1,122,141,19,820),141);
 assert.equal(constrainClientAxis(1200,73,113,10,802),793);
 assert.equal(constrainClientAxis(200,73,113,10,90),90);
});
test('copy and validate hints, keyboard uses integral grid steps',()=>{
 const copy=copyGeometryHints(hints);assert.deepEqual(copy,hints);assert.notEqual(copy,hints);
 assert.throws(()=>copyGeometryHints({...hints,widthInc:0}));
 assert.throws(()=>copyGeometryHints({...hints,baseHeight:-1}));
 assert.equal(keyboardResizeIncrement(1),10);assert.equal(keyboardResizeIncrement(3),9);
 assert.equal(keyboardResizeIncrement(10),10);assert.equal(keyboardResizeIncrement(19),19);
});
