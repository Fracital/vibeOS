import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,readFile,open,lstat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){return /^\.\.?\//.test(s)&&!s.endsWith('.ts')?n(s+'.ts',c):n(s,c);}});
const {main:special}=await import('./special-files.ts'),{main:shred,patterns}=await import('./shred.ts'),{main:stty}=await import('./stty.ts');
const native=(p,args,cwd)=>{const r=spawnSync('/usr/bin/'+p,args,{cwd,env:{LC_ALL:'C',PATH:'/usr/bin:/bin'},encoding:'utf8',argv0:p});return {stdout:r.stdout,stderr:r.stderr,status:r.status};};
test('mkfifo and mknod native special-inode oracle in private directory',async t=>{
 const d=await mkdtemp(join(tmpdir(),'vibe-special-'));t.after(()=>rm(d,{recursive:true,force:true}));
 const io={umask:async()=>process.umask(),create:async(p,type,mode)=>{assert.equal(type,'p');const r=native('mkfifo',['-m',mode.toString(8),p],d);if(r.status)throw Error(r.stderr);}};
 for(const [p,a] of [['mkfifo',[]],['mkfifo',['-m','bad','foo']],['mkfifo',['-m','1777','foo']],['mknod',['foo']],['mknod',['foo','c','x','1']],['mknod',['foo','p','1']]])assert.deepEqual(await special(p,a,io),native(p,a,d));
 for(const [p,a] of [['mkfifo',['-m','u=rw,g=r,o=','a']],['mknod',['-m','640','b','p']]]){const n=native(p,a,d);assert.equal(n.status,0);const st=await lstat(join(d,a[2]));await rm(join(d,a[2]));assert.deepEqual(await special(p,a,io),n);const actual=await lstat(join(d,a[2]));assert.equal(actual.mode,st.mode);assert.ok(actual.isFIFO());}
});
test('shred native private file overwrite, explicit sizes and pass schedule',async t=>{
 const d=await mkdtemp(join(tmpdir(),'vibe-shred-'));t.after(()=>rm(d,{recursive:true,force:true}));
 const io={random:async n=>crypto.getRandomValues(new Uint8Array(n)),open:async p=>{const f=await open(join(d,p),'r+'),st=await f.stat();return {size:st.size,block:st.blksize,write:async(b,o)=>(await f.write(b,0,b.length,o)).bytesWritten,sync:()=>f.sync(),truncate:n=>f.truncate(n),close:()=>f.close()};}};
 for(const a of [['-n0','-z','-x'],['-n1','-z','-s','17'],['-n0','-z']]){await writeFile(join(d,'native'),'hello world');await writeFile(join(d,'actual'),'hello world');const n=native('shred',[...a,'native'],d);assert.deepEqual(await shred([...a,'actual'],io),n);assert.deepEqual(await readFile(join(d,'actual')),await readFile(join(d,'native')));}
 for(const a of [[],['-n-1','foo'],['-sbad','foo'],['--remove=bad','foo']])assert.deepEqual(await shred(a,io),native('shred',a,d));
 for(let n=1;n<100;n++){const p=await patterns(n,async()=>0);assert.equal(p.length,n);assert.equal(p[0],-1);assert.equal(p.at(-1),-1);assert.ok(p.every(Number.isInteger));}
});
test('stty native PTY snapshot and changes against Linux',async()=>{
 const r=spawnSync('python3',['-c',`import os,pty,subprocess,json
m,s=pty.openpty()
def run(*a):
 r=subprocess.run(['/usr/bin/stty',*a],stdin=s,capture_output=True,text=True,env={'LC_ALL':'C'})
 return dict(stdout=r.stdout,stderr=r.stderr,status=r.returncode)
base=run('-g')
out={'base':base,'speed':run('speed'),'size':run('size'),'all':run('-a'),'default':run()}
out['set']=run('-echo','min','3','time','2');out['after']=run('-g')
print(json.dumps(out))
os.close(m);os.close(s)
`],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);const expected=JSON.parse(r.stdout),b=new Uint8Array(60),v=new DataView(b.buffer),fields=expected.base.stdout.trim().split(':').map(x=>parseInt(x,16));for(let i=0;i<4;i++)v.setUint32(i*4,fields[i],true);b.set(fields.slice(4),17);const io={ioctl:async(req,bytes)=>{if(req===0x5401)return b.slice();if(req===0x5413)return new Uint8Array(8);assert.equal(req,0x5402);b.set(bytes);return new Uint8Array();}};
 for(const [a,k] of [[['-g'],'base'],[['speed'],'speed'],[['size'],'size'],[['-a'],'all'],[[],'default']])assert.deepEqual(await stty(a,io),expected[k]);
 assert.deepEqual(await stty(['-echo','min','3','time','2'],io),expected.set);assert.deepEqual(await stty(['-g'],io),expected.after);
});
