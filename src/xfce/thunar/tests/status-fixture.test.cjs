const {test}=require('node:test');
const assert=require('node:assert/strict');
function fixture(initial){
  const entries=new Map(initial);let creates=0;
  const session={async fs(op,path){
    if(op==='list')return [...entries.keys()].sort();
    const name=path.slice('/home/user/'.length);
    if(op==='mkdir'){creates++;entries.set(name,'dir');return 0}
    if(op==='stat'||op==='lstat')return {type:entries.get(name)};
    throw Error('Unexpected '+op+' '+path);
  }};
  return {session,creates:()=>creates};
}
test('home status fixture creates the actual cache directory once without filtering entries',async()=>{
  const {prepareHomeStatusFixture}=await import('./status-fixture.mjs');
  const f=fixture([['Desktop','dir'],['.bashrc','file']]);
  const first=await prepareHomeStatusFixture(f.session),second=await prepareHomeStatusFixture(f.session);
  assert.deepEqual(first.before,['.bashrc','Desktop']);
  assert.deepEqual(first.after,['.bashrc','.fontconfig','Desktop']);
  assert.deepEqual(first.directories,['.fontconfig','Desktop']);
  assert.deepEqual(second.before,first.after);assert.deepEqual(second.after,first.after);
  assert.equal(f.creates(),1);
});
test('home status fixture rejects a non-directory cache rather than replacing it',async()=>{
  const {prepareHomeStatusFixture}=await import('./status-fixture.mjs');
  const f=fixture([['.fontconfig','file']]);
  await assert.rejects(prepareHomeStatusFixture(f.session),/Expected real fontconfig cache directory/);
  assert.equal(f.creates(),0);
});
