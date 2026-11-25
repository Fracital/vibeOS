const {test}=require('node:test');
const assert=require('node:assert/strict');
const {GuestIconLookup}=require('../../../.parity/vgtk-tests/platform/guestIcons.js');
test('GTK fallback theme order and encoded symbolic PNG lookup',async()=>{
 const files=new Map([
  ['/icons/Adwaita/index.theme','[Icon Theme]\nDirectories=16x16/actions\n[16x16/actions]\nSize=16\nType=Fixed\n'],
  ['/icons/hicolor/index.theme','[Icon Theme]\nDirectories=16x16/actions\n[16x16/actions]\nSize=16\nType=Fixed\n'],
  ['/icons/Adwaita/16x16/actions/edit-find-symbolic.symbolic.png',''],
  ['/icons/hicolor/16x16/actions/edit-find-symbolic.png',''],
 ]);
 const released=[];
 const icons=new GuestIconLookup({
  readFile:async path=>{if(!files.has(path))throw Error('ENOENT');return new TextEncoder().encode(files.get(path));},
  stat:async path=>{if(!files.has(path))throw Error('ENOENT');return {directory:false};},
  openUrl:async path=>({url:'guest:'+path,releaseId:path}),
  releaseUrl:id=>released.push(id),
 },['/icons']);
 const result=await icons.lookup('edit-find-symbolic',16);
 assert.equal(result.path,'/icons/Adwaita/16x16/actions/edit-find-symbolic.symbolic.png');
 assert.equal(result.symbolic,true);
 icons.dispose();assert.deepEqual(released,[result.path]);
});
