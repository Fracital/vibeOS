// Read-only oracle for the actual packed guest rootfs. Use the compiled
// GuestIconLookup from the same candidate, never host icon files.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const [root,modulePath]=process.argv.slice(2);
assert.ok(root&&modulePath,'rootfs directory and compiled GuestIconLookup module required');
const {GuestIconLookup}=createRequire(import.meta.url)(path.resolve(modulePath));
const index=JSON.parse(fs.readFileSync(path.join(root,'rootfs.json'))),data=fs.readFileSync(path.join(root,'rootfs.data'));
assert.equal(index.links.length,0,'this packed guest has no symlinks');
const dirs=new Set(['/',...index.dirs.map(x=>x[0])]),files=new Map(index.files.map(x=>[x[0],x])),children=new Map();
for(const p of [...dirs,...files.keys()]){if(p==='/')continue;const parent=path.posix.dirname(p);if(!children.has(parent))children.set(parent,[]);children.get(parent).push(path.posix.basename(p));}
const readFile=p=>{const f=files.get(p);if(!f)throw Error('ENOENT '+p);return data.subarray(f[2],f[3]);};
const roots=['/home/user/.icons','/home/user/.local/share/icons','/usr/local/share/icons','/usr/share/icons','/usr/share/pixmaps'];
const adapter={readDir:async p=>{if(!dirs.has(p))throw Error('ENOENT '+p);return children.get(p)||[];},readFile:async p=>readFile(p),stat:async p=>{if(dirs.has(p))return{directory:true,mtime:0};if(files.has(p))return{directory:false};throw Error('ENOENT '+p);},openUrl:async p=>({url:p,releaseId:p}),releaseUrl(){}};
const lookup=new GuestIconLookup(adapter,roots),results=[];
try{
 lookup.setTheme('Tango');
 for(const scale of [1,2]){
  const v=await lookup.lookup('preferences-system-symbolic',16,scale,{symbolic:true});assert.ok(v);
  const b=readFile(v.path);assert.equal(b.subarray(1,4).toString(),'PNG');
  const dimensions=[b.readUInt32BE(16),b.readUInt32BE(20)];assert.deepEqual(dimensions,[16*scale,16*scale]);
  results.push({...v,dimensions,sha256:crypto.createHash('sha256').update(b).digest('hex')});
 }
}finally{lookup.dispose();}
console.log(JSON.stringify({theme:'Tango',roots,rootfsSha256:crypto.createHash('sha256').update(data).digest('hex'),results},null,2));
