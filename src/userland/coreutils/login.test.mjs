import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,rm,writeFile,readFile,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!/\.[a-z]+$/.test(s))return n(s+'.ts',c);return n(s,c);}});
const {main:users}=await import('./users.ts'),{main:who}=await import('./who.ts'),{main:pinky}=await import('./pinky.ts'),{main:logname}=await import('./logname.ts'),{main:hostid}=await import('./hostid.ts');
const {readUtmp32,read_utmp_from_file,cTimeString}=await import('./readutmp.ts');
const env={LC_ALL:'C',TZ:'UTC',PATH:'/usr/bin:/bin'};
function native(name,args,cwd){const r=spawnSync('/usr/bin/'+name,args,{env,argv0:name,cwd});return {status:r.status,stdout:r.stdout.toString(),stderr:r.stderr.toString()};}
function entry(type,user,line,pid=0,id='',host='',time=1700000000,termination=0,exit=0){
 const b=Buffer.alloc(384);b.writeInt16LE(type,0);b.writeInt32LE(pid,4);b.write(line,8,32);b.write(id,40,4);b.write(user,44,32);b.write(host,76,256);b.writeInt16LE(termination,332);b.writeInt16LE(exit,334);b.writeUInt32LE(time,340);return b;
}
const records=Buffer.concat([
 entry(2,'reboot','~',0,'','',1699999000),
 entry(7,'zeta','vibe-test-tty-xy',111,'u1','test.example:1'),
 entry(7,'alpha','vibe-test-tty-xz',112,'u2'),
 entry(7,'alpha  ','vibe-test-tty-xa',113,'u3'),
 entry(7,'','vibe-test-tty-empty',114),
 entry(1,'runlevel','~',78*256+53),
 entry(3,'','|'),entry(4,'','}'),entry(5,'','vibe-init',115,'i1'),
 entry(6,'LOGIN','vibe-login',116,'l1'),entry(8,'','vibe-dead',117,'d1','',1700000010,9,4),
 entry(0,'',''),Buffer.from([1,2,3])
]);
test('utmp32 decoder and pid validation',async()=>{
 const e=readUtmp32(records);assert.equal(e.length,12);assert.deepEqual(e[1],{type:7,pid:111,line:'vibe-test-tty-xy',id:'u1',user:'zeta',host:'test.example:1',termination:0,exit:0,session:0,time:1700000000});
 const checked=await read_utmp_from_file(records,true,async pid=>pid!==111);
 assert.ok(!checked.some(u=>u.pid===111));assert.equal(checked.length,11);
 await assert.rejects(read_utmp_from_file(records,true),{code:'ENOSYS'});
});
test('users and who compare exact native output using isolated utmp',async t=>{
 const root=await mkdtemp(join(tmpdir(),'vibe-utmp-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await writeFile(join(root,'utmp'),records);await writeFile(join(root,'empty'),new Uint8Array());
 const io={readUtmp:async(p,check)=>{try{return await read_utmp_from_file(await readFile(join(root,p)),check);}catch(e){if(e.code==='ENOENT'&&!check)return [];throw e;}},ttyname:async()=>null,ttyStat:async()=>{throw Error('missing');},ttyGroup:async()=>5,canonicalHost:async()=>null,now:()=>1700000500,timeString:s=>cTimeString(s,true),timeWidth:12};
 for(const [name,main] of [['users',users],['who',who]])for(const args of [['--help'],['--version'],['--bad'],['-Z'],['utmp'],['empty'],['absent'],['utmp','x','y']]){
  await t.test(name+' '+args.join(' '),async()=>assert.deepEqual(await main(args,io,env),native(name,args,root)));
 }
 for(const args of [['-a'],['-b'],['-d'],['-H'],['-l'],['-p'],['-q'],['-r'],['-s'],['-t'],['-T'],['-u'],['-m'],['-auH'],['-su'],['-us'],['-qH'],['-bT'],['--writable'],['--message'],['--mesg'],['--lookup'],['-aHs']]){
  await t.test('who '+args.join(' '),async()=>assert.deepEqual(await who([...args,'utmp'],io,env),native('who',[...args,'utmp'],root)));
 }
});
test('login name, hostid and pinky long mode native comparisons',async t=>{
 const passwd=(await readFile('/etc/passwd','utf8')).split('\n').map(s=>s.split(':'));
 const io={getlogin:async()=>null,gethostid:async()=>BigInt('0x'+native('hostid',[]).stdout.trim()),passwd:async n=>{const p=passwd.find(p=>p[0]===n);return p?{name:p[0],gecos:p[4],home:p[5],shell:p[6]}:null;},readText:p=>readFile(p,'utf8')};
 for(const [name,main,cases] of [['logname',logname,[[],['--help'],['--version'],['--bad'],['extra']]],['hostid',hostid,[[],['--help'],['--version'],['--bad'],['extra']]],['pinky',pinky,[['--help'],['--version'],['--bad'],['-l'],['-l','root'],['-lbhp','root'],['-l','nonexistent-vibeos-pinky'],['-l','root','nobody']]]]){
  for(const args of cases)await t.test(name+' '+args.join(' '),async()=>assert.deepEqual(await main(args,io,env),native(name,args)));
 }
 assert.equal((await hostid([],{gethostid:async()=>-1n})).stdout,'ffffffff\n');
});

test('guest adapters use actual utmp and passwd data, not host data',async()=>{
 const {guestUtmp,guestUserCount,guestHostid,loginIO}=await import('../login.ts');
 const {registerCommands}=await import('../login.command.ts');
 const commands=new Map();registerCommands((name,module)=>commands.set(name,module.run));
 const caller={pid:27},seen=[],out=[],err=[];
 const fs={async readFileBytes(p,c){assert.equal(c,caller);if(p==='/var/run/utmp'||p==='/home/user/file')return records;if(p==='/etc/hostid')return new Uint8Array([0x78,0x56,0x34,0x12]);throw Object.assign(Error(),{code:'ENOENT'});},async readFile(p,c){assert.equal(c,caller);if(p==='/etc/passwd')return 'guest:x:1000:1000:& User:/home/user:/bin/sh\n';throw Object.assign(Error(),{code:'ENOENT'});}};
 const ctx={pid:27,caller,cwd:'/home/user',env:{TZ:'UTC'},fs,vfs:{stat:async()=>{throw Object.assign(Error(),{code:'ENOENT'});}},kernelCall:async(op,a)=>{seen.push([op,a]);return a.path!=='/proc/111';},write:async s=>out.push(s),error:async s=>err.push(s)};
 assert.equal(await guestUserCount(ctx),2);assert.equal(seen.length,3);
 assert.equal((await guestUtmp(ctx,'file',false)).length,12);
 assert.equal(await guestHostid(ctx),0x12345678n);
 assert.deepEqual(await loginIO(ctx).passwd('guest'),{name:'guest',gecos:'& User',home:'/home/user',shell:'/bin/sh'});
 ctx.argv=['file'];assert.equal(await commands.get('users')(ctx),0);assert.equal(out.join(''),'alpha alpha zeta\n');
 ctx.argv=['-l','guest'];out.length=0;assert.equal(await commands.get('pinky')(ctx),0);assert.match(out.join(''),/Guest User/);
 ctx.argv=[];out.length=0;assert.equal(await commands.get('hostid')(ctx),0);assert.equal(out.join(''),'12345678\n');
 assert.equal(err.join(''),'');
 const missing={...ctx,fs:{readFileBytes:async()=>{throw Object.assign(Error(),{code:'ENOENT'});}}};
 await assert.rejects(guestUserCount(missing),{code:'ENOSYS'});await assert.rejects(guestHostid(missing),{code:'ENOSYS'});
 assert.deepEqual(await guestUtmp(missing,'missing',false),[]);
});
