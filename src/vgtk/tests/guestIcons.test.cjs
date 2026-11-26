const {test}=require('node:test');
const assert=require('node:assert/strict');
const {GuestIconLookup}=require('../../../.parity/vgtk-tests/platform/guestIcons.js');
function directory(files,path){const prefix=path+'/';const names=[...files.keys()].filter(p=>p.startsWith(prefix)).map(p=>p.slice(prefix.length).split('/')[0]);if(!names.length)throw Error('ENOENT');return [...new Set(names)];}
test('GTK fallback theme order and encoded symbolic PNG lookup',async()=>{
 const files=new Map([
  ['/icons/Adwaita/index.theme','[Icon Theme]\nDirectories=16x16/actions\n[16x16/actions]\nSize=16\nType=Fixed\n'],
  ['/icons/hicolor/index.theme','[Icon Theme]\nDirectories=16x16/actions\n[16x16/actions]\nSize=16\nType=Fixed\n'],
  ['/icons/Adwaita/16x16/actions/edit-find-symbolic.symbolic.png',''],
  ['/icons/hicolor/16x16/actions/edit-find-symbolic.png',''],
 ]);
 const released=[];
 const icons=new GuestIconLookup({
  readDir:async path=>directory(files,path),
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
 return new GuestIconLookup({readDir:async p=>directory(files,p),readFile:async p=>{if(!files.has(p))throw Error('ENOENT');return new TextEncoder().encode(files.get(p));},stat:async p=>{if(!files.has(p))throw Error('ENOENT');return {directory:false};},openUrl:async p=>({url:p,releaseId:p}),releaseUrl:()=>{}},roots);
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

test('directory listings and candidate checks coalesce across concurrent menu lookups',async()=>{
 const files=new Map([['/icons/Tango/index.theme','[Icon Theme]\nDirectories=16x16/apps,missing/apps\n[16x16/apps]\nSize=16\n[missing/apps]\nSize=16']]);
 for(let i=0;i<64;i++)files.set('/icons/Tango/16x16/apps/app'+i+'.png','');
 let reads=0,stats=0;const paths=new Map();
 const lookup=new GuestIconLookup({readDir:async p=>{reads++;paths.set(p,(paths.get(p)||0)+1);return directory(files,p);},readFile:async p=>{if(!files.has(p))throw Error('ENOENT');return new TextEncoder().encode(files.get(p));},stat:async p=>{stats++;if(files.has(p))return {directory:false};if([...files.keys()].some(k=>k.startsWith(p+'/')))return {directory:true,mtime:1};throw Error('ENOENT');},openUrl:async p=>({url:p,releaseId:p}),releaseUrl:()=>{}},['/icons','/not-installed']);
 const results=await Promise.all(Array.from({length:128},(_,i)=>lookup.lookup('app'+(i%64),16)));
 assert.equal(results.filter(Boolean).length,128);assert.ok([...paths.values()].every(n=>n===1));assert.ok(!paths.has('/icons/Tango/missing/apps'));assert.ok(stats<=68,`stats ${stats}`);assert.ok(reads<=5,`reads ${reads}`);
 lookup.dispose();
});

test('GThemedIcon names include the alternate symbolic form in GTK theme order',async()=>{
 const files=new Map();
 for(const theme of ['Tango','Adwaita','HighContrast'])files.set('/icons/'+theme+'/index.theme','[Icon Theme]\nDirectories=16x16/actions\n[16x16/actions]\nSize=16\nType=Fixed');
 files.set('/icons/Tango/16x16/actions/regular-symbolic.symbolic.png','');
 files.set('/icons/Adwaita/16x16/actions/regular.png','');
 files.set('/icons/Adwaita/16x16/actions/insert-link-symbolic.symbolic.png','');
 files.set('/icons/HighContrast/16x16/actions/insert-link.png','');
 const icons=new GuestIconLookup({readDir:async p=>directory(files,p),readFile:async p=>{if(!files.has(p))throw Error('ENOENT');return new TextEncoder().encode(files.get(p));},stat:async p=>{if(!files.has(p))throw Error('ENOENT');return {directory:false};},openUrl:async p=>({url:p,releaseId:p}),releaseUrl:()=>{}},['/icons']);
 assert.equal(await icons.lookup('insert-link',16),undefined);
 const icon=await icons.lookup('insert-link',16,1,{gicon:true});assert.equal(icon.path,'/icons/Adwaita/16x16/actions/insert-link-symbolic.symbolic.png');assert.equal(icon.symbolic,true);
 assert.equal((await icons.lookup('regular',16,1,{gicon:true})).path,'/icons/Tango/16x16/actions/regular-symbolic.symbolic.png');icons.dispose();
});

test('natural themed raster uses 1x directory size at 2x without FORCE_SIZE',async()=>{
 const lookup=themeLookup([['48',48,'Fixed'],['22',22,'Threshold']]);
 const a=await lookup.lookup('test',24,1,{natural:true});
 const b=await lookup.lookup('test',24,2,{natural:true});
 assert.deepEqual([a.path,a.surface,b.path,b.surface],['/icons/Tango/22/test.png',{scale:1,factor:1},'/icons/Tango/48/test.png',{scale:2,factor:44/48}]);
 assert.equal((await lookup.lookup('test',24,2)).surface,undefined);
 lookup.dispose();
});
test('natural scalable raster clamps to the directory size bounds',async()=>{
 const lookup=themeLookup([['scalable',32,'Scalable',1,16,48]]);
 assert.deepEqual((await lookup.lookup('test',24,1,{natural:true})).surface,{scale:1,factor:.75});
 assert.deepEqual((await lookup.lookup('test',32,2,{natural:true})).surface,{scale:2,factor:1.5});
 lookup.dispose();
});
