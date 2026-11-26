const assert=require('node:assert/strict');
const {test}=require('node:test');
const {readSfntVerticalMetrics,pangoPixelMetrics}=require('../../../.parity/vgtk-tests/theme/fontMetrics.js');
test('SFNT hhea metrics use scaled separate ascent and descent',()=>{
	const bytes=new Uint8Array(96),view=new DataView(bytes.buffer);
	view.setUint16(4,2);
	bytes.set(Buffer.from('head'),12);view.setUint32(20,44);view.setUint32(24,20);
	bytes.set(Buffer.from('hhea'),28);view.setUint32(36,64);view.setUint32(40,10);
	view.setUint16(62,2048);view.setInt16(68,1901);view.setInt16(70,-483);
	const metrics=readSfntVerticalMetrics(bytes);
	assert.deepEqual(metrics,{unitsPerEm:2048,ascender:1901,descender:-483,lineGap:0});
	assert.deepEqual(pangoPixelMetrics(metrics,10),{ascent:13,descent:4,height:17,px:40/3});
	assert.throws(()=>readSfntVerticalMetrics(bytes.slice(0,60)),/bounds/);
});
