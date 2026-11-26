import test from 'node:test';
import assert from 'node:assert/strict';
import { cropPng, encodePng, compareRgba } from './exact-rgba.mjs';
test('PNG round trip, exact alpha and channel changes and different allocations',()=>{
	const source={width:2,height:2,data:Buffer.from([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16])};
	const png=encodePng(source);
	assert.deepEqual(cropPng(png,{x:0,y:0,width:2,height:2}),source);
	const cropped=cropPng(png,{x:1,y:0,width:1,height:2});
	assert.deepEqual([...cropped.data],[5,6,7,8,13,14,15,16]);
	assert.equal(compareRgba(source,source).result.exact,true);
	const changed={...source,data:Buffer.from(source.data)};
	changed.data[3]++;
	assert.equal(compareRgba(source,changed).result.pixelsDiffer,1);
	const smaller=cropPng(png,{x:0,y:0,width:1,height:2});
	assert.equal(compareRgba(source,smaller).result.pixelsDiffer,2);
});
