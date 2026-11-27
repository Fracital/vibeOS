// Frozen home status-bar fixture.  The native fontconfig cache directory
// is lazily created at boot, so create that real directory before opening
// the file manager. This is harness-only; no application count/paint changes.
// This function is serialized into the private browser page by the harness.
export async function prepareHomeStatusFixture(session) {
  const home='/home/user',cache=home+'/.fontconfig';
  const before=await session.fs('list',home);
  if(!before.includes('.fontconfig'))await session.fs('mkdir',cache);
  const stat=await session.fs('lstat',cache);
  if(stat.type!=='dir')throw Error('Expected real fontconfig cache directory');
  const after=await session.fs('list',home);
  const directories=[];
  for(const name of after){
    const entry=await session.fs('stat',home+'/'+name,{follow:true});
    if(entry.type==='dir')directories.push(name);
  }
  return {before,after,directories,cacheType:stat.type};
}
