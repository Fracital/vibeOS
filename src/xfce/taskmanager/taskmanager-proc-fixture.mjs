// Test-only, private HTTP staging helper. Not imported by production code.
// It overlays procfs nodes for exactly the real taskmanager caller, leaving
// every other process, system call, and kernel operation on the live kernel.
export function fixtureKernelSource(source, fixture) {
 if(fixture.version!==1||!Array.isArray(fixture.pids)||!fixture.pids.length||
    fixture.pids.some(p=>!Number.isSafeInteger(p)||p<=0)||new Set(fixture.pids).size!==fixture.pids.length)
  throw Error('Invalid recorded proc fixture');
 const files=fixture.files;
 for(const path of ['/proc/stat','/proc/meminfo','/proc/cpuinfo','/proc/uptime',...fixture.pids.flatMap(p=>['stat','status','comm','cmdline'].map(f=>'/proc/'+p+'/'+f))])
  if(typeof files?.[path]!=='string')throw Error('Missing recorded file '+path);
 const self=fixture.pids.find(p=>files['/proc/'+p+'/cmdline'].split('\0')[0].split('/').at(-1)==='xfce4-taskmanager');
 if(!self)throw Error('Recorded fixture does not contain taskmanager');
 const marker='\tnode(ino, caller) {';
 if(source.split(marker).length!==2)throw Error('Unsupported staged ProcFs node implementation');
 const literal=JSON.stringify({pids:fixture.pids,files,self});
 const method=`
 // PRIVATE TEST FIXTURE; this source is served only by the test harness.
 node(ino, caller) {
  const fixture=${literal};
  const proc=this.kernel.procs.get(caller);
  const name=(proc?.argv?.[0]??proc?.name??'').split('/').at(-1);
  if(name==='xfce4-taskmanager'){
   const fixed=this.fixed.get(ino);
   if(fixed?.pids){
    const node=this.fixtureLiveNode(ino,caller);
    node.entries=()=>[...fixed.entries,...fixture.pids.map(pid=>[String(pid),PIDS+pid*16])];
    return node;
   }
   if(fixed?.kind==='file'&&fixed.parent===PROC_ROOT){
    const path='/proc/'+fixed.name;
    if(Object.hasOwn(fixture.files,path)){
     const node=this.fixtureLiveNode(ino,caller);
     node.text=()=>fixture.files[path];return node;
    }
   }
   if(ino>=PIDS){
    const pid=Math.floor((ino-PIDS)/16), index=(ino-PIDS)%16;
    const entry=pidEntries[index], recorded=fixture.pids.includes(pid)?pid:pid===caller?fixture.self:null;
    if(recorded===null||index>=pidEntries.length)fail(ENOENT);
    const path='/proc/'+recorded+'/'+entry;
    if(entry==='')return {ino,kind:'dir',mtime:this.mountTime,entries:()=>pidEntries.map((name,i)=>[name,PIDS+pid*16+i]).filter(([name])=>Object.hasOwn(fixture.files,'/proc/'+recorded+'/'+name))};
    if(Object.hasOwn(fixture.files,path))return {ino,kind:'file',mtime:this.mountTime,text:()=>fixture.files[path]};
    fail(ENOENT);
   }
  }
  return this.fixtureLiveNode(ino,caller);
 }
 fixtureLiveNode(ino, caller) {`;
 const lookup='\tlookup(dir, name, caller) {';
 if(source.split(lookup).length!==2)throw Error('Unsupported staged ProcFs lookup implementation');
 return source.replace(marker,method).replace(lookup,`${lookup}
  const proc=this.kernel.procs.get(caller);
  if(dir.ino===PROC_ROOT&&name===String(caller)&&(proc?.argv?.[0]??proc?.name??'').split('/').at(-1)==='xfce4-taskmanager')return this.node(PIDS+caller*16,caller);`);
}
