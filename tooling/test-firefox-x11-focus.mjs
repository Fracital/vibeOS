import assert from 'node:assert/strict';
import {test} from 'node:test';
import {firefoxContentPoint} from './firefox-x11-focus.mjs';

test('BiDi virtual viewport and DPR do not send physical clicks outside the real Firefox window',()=>{
	const win={x:0,y:0,width:1162,height:931},screen={width:1280,height:1024};
	for(const dpr of [1,2])assert.deepEqual(firefoxContentPoint({x:0,y:85,screenX:0,screenY:0,width:1280,height:800,outerWidth:1162,devicePixelRatio:dpr},win,screen),{x:1132,y:485});
});
test('physical geometry scale and offset are respected and clicks remain visible',()=>{
	assert.deepEqual(firefoxContentPoint({x:50,y:140,screenX:50,screenY:50,width:1000,height:500,outerWidth:600},{x:100,y:100,width:1200,height:900},{width:1280,height:1024}),{x:1220,y:640});
	assert.throws(()=>firefoxContentPoint({x:0,y:100,screenX:0,screenY:0,width:1280,height:800,outerWidth:100},{x:1400,y:0,width:100,height:100},{width:1280,height:1024}),/not visible/);
});
