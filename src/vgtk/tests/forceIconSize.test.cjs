const {test}=require('node:test');const assert=require('node:assert/strict');const {createHash}=require('node:crypto');const {readFileSync}=require('node:fs');const {forceIconSize}=require('../../../.parity/vgtk-tests/theme/pixops.js');const {decodePixbufPng}=require('../../../.parity/vgtk-tests/theme/pixbufPaint.js');
test('GTK FORCE_SIZE preserves aspect ratio and rounds to device pixels',()=>{
 const p={width:48,height:32,data:new Uint8Array(48*32*4),hasAlpha:true};
 const a=forceIconSize(p,44,1),b=forceIconSize(p,44,2);assert.deepEqual([a.width,a.height,b.width,b.height],[44,29,88,59]);
});
test('installed hicolor webbrowser FORCE_SIZE matches GtkIconInfo native RGBA',{skip:!process.env.VGTK_FORCE_ICON_ROOT},async()=>{
 for(const [d,digest] of [[1,'6e28b0a2d64bd9f73881df12ac3fd4be14da6b5e49f3ea258ddbf42eac5a37e0'],[2,'7ca601243aea8444b01cd1c237fba130ae1bf764a06610637db5e31514e55c4f']]){
  const path=process.env.VGTK_FORCE_ICON_ROOT+'/'+48*d+'x'+48*d+'/apps/org.xfce.webbrowser.png';
  const p=forceIconSize(await decodePixbufPng(readFileSync(path),{allowProfile:true}),44,d);
  assert.equal(createHash('sha256').update(p.data).digest('hex'),digest);
 }
});
