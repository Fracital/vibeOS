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

function themeLookup(specs,roots=['/icons'],missing=[]){
 const files=new Map();
 files.set(roots[0]+'/Tango/index.theme','[Icon Theme]\nDirectories='+specs.map(s=>s[0]).join(',')+'\n'+specs.map(([path,size,type,scale=1,min,max])=>`[${path}]\nSize=${size}\nType=${type}\nScale=${scale}\n${min===undefined?'':`MinSize=${min}\n`}${max===undefined?'':`MaxSize=${max}\n`}`).join(''));
 for(const root of roots)for(const [path] of specs)if(!missing.includes(path))files.set(root+'/Tango/'+path+'/test.png','');
 return new GuestIconLookup({readFile:async p=>{if(!files.has(p))throw Error('ENOENT');return new TextEncoder().encode(files.get(p));},stat:async p=>{if(!files.has(p))throw Error('ENOENT');return {directory:false};},openUrl:async p=>({url:p,releaseId:p}),releaseUrl:()=>{}},roots);
}
test('GTK equal physical-distance icon matches replace with later directory, not always larger',async()=>{
 for(const sizes of [[48,128],[128,48]]){
  const lookup=themeLookup(sizes.map(s=>[String(s),s,'Threshold']));
  assert.equal((await lookup.lookup('test',44,2)).path,`/icons/Tango/${sizes[1]}/test.png`);lookup.dispose();
 }
});
test('GTK icon directory comparator prefers logical downscaling, exact scale and non-scalable type',async()=>{
 for(const [specs,size,scale,expected] of [
  [[['small',32,'Fixed'],['large',128,'Fixed']],44,1,'large'],
  [[['native2',44,'Fixed',2],['native1',88,'Fixed']],44,2,'native2'],
  [[['fixed',48,'Threshold'],['scalable',48,'Scalable',1,46,50]],48,1,'fixed'],
  [[['48',48,'Threshold'],['128',128,'Threshold'],['96',96,'Threshold']],44,2,'96'],
 ]){const lookup=themeLookup(specs);assert.equal((await lookup.lookup('test',size,scale)).path,`/icons/Tango/${expected}/test.png`);lookup.dispose();}
 const lookup=themeLookup([['48',48,'Threshold'],['128',128,'Threshold']],['/first','/second'],['128']);assert.equal((await lookup.lookup('test',44,2)).path,'/first/Tango/48/test.png');lookup.dispose();
});
