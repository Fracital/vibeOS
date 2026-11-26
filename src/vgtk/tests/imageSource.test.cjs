const {test}=require('node:test');
const assert=require('node:assert/strict');
const {imageSource,isSymbolicImage}=require('../../../.parity/vgtk-tests/widgets/imageSource.js');
test('GFileIcon URL without icon-name uses file storage, not symbolic name',()=>{
 const source=imageSource(undefined,'/guest/file.png');
 assert.deepEqual(source,{kind:'file',url:'/guest/file.png'});
 assert.equal(isSymbolicImage(source,'https://guest.test/'),false);
 assert.equal(isSymbolicImage(imageSource(undefined,'/guest/file.png?symbolic=true'),'https://guest.test/'),true);
 assert.equal(isSymbolicImage(imageSource('edit-find-symbolic','blob:https://guest.test/a'),'https://guest.test/'),true);
 assert.equal(isSymbolicImage(imageSource('edit-find-symbolic','/icon?symbolic=false'),'https://guest.test/'),false);
 assert.deepEqual(imageSource(undefined,undefined),{kind:'empty'});
});
