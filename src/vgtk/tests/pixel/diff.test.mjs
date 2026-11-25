import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compareExact,encodePng,cropPng} from './diff.mjs';
const make=(width,height,values)=>({width,height,data:Buffer.from(values)});
test('exact RGBA, dimensions and alpha are not tolerated',()=>{
	const a=make(2,1,[1,2,3,255,8,9,10,255]);
	assert.equal(compareExact(a,a).report.identical,true);
	const b=make(2,1,[1,2,3,254,8,9,10,255]);
	const report=compareExact(a,b).report;
	assert.equal(report.differingPixels,1);
	assert.equal(report.maxChannelDelta,1);
	assert.deepEqual(report.diffBounds,{x:0,y:0,width:1,height:1});
	assert.equal(compareExact(a,make(1,1,[1,2,3,255])).report.geometryEqual,false);
});
test('PNG round trip crop uses device pixels without resizing',()=>{
	const source=make(2,2,[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]);
	const cropped=cropPng(encodePng(source),{x:0.5,y:0.5,width:0.5,height:0.5},2);
	assert.deepEqual(cropped,make(1,1,[13,14,15,16]));
});
