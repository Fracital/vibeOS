const {registerHooks}=require('node:module');
const {test}=require('node:test');
const assert=require('node:assert/strict');
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}});
const {updateUserSpecialDir}=require('../thunar-special-dirs.ts');
const {ThunarFileMetadata,parseUserDirs}=require('../thunar-file-metadata.ts');
test('special dir update uses argv, waits for real child completion before reloading',async()=>{
	const steps=[];let complete;
	const launcher={spawn:async argv=>{steps.push(argv);return 71},waitForExit:async pid=>{steps.push(pid);return new Promise(r=>complete=r)}};
	const result=updateUserSpecialDir(launcher,'DESKTOP','/home/user/a "quoted" $dir',async()=>{steps.push('reload')});
	await new Promise(r=>setImmediate(r));assert.deepEqual(steps,[['xdg-user-dirs-update','--set','DESKTOP','/home/user/a "quoted" $dir'],71]);
	complete(0);assert.equal(await result,true);assert.equal(steps.at(-1),'reload');
});
test('nonzero child exit reloads actual configuration; failed spawn does not reload',async()=>{
	const steps=[];const reload=async()=>steps.push('reload');const warn=s=>steps.push(s);
	assert.equal(await updateUserSpecialDir({spawn:async()=>1,waitForExit:async()=>256},'DESKTOP','/a',reload,warn),false);
	assert.equal(steps[0],'reload');assert.match(steps[1],/256/);
	steps.length=0;assert.equal(await updateUserSpecialDir({spawn:async()=>{throw Error('ENOENT')},waitForExit:async()=>0},'DESKTOP','/a',reload,warn),false);
	assert.equal(steps.length,1);assert.match(steps[0],/ENOENT/);
});
test('special dirs cache reloads only the user-dirs file and handles $HOME',async()=>{
	let value='XDG_DESKTOP_DIR="$HOME/Desktop"\nXDG_DOCUMENTS_DIR="$HOME"';let reads=0;
	const meta=new ThunarFileMetadata({readFile:async path=>{if(path.endsWith('/user-dirs.dirs')){reads++;return new TextEncoder().encode(value)}throw Error('missing')},readDir:async()=>[]},{},{HOME:'/home/user'});
	assert.equal((await meta.getSpecialDirs()).get('DOCUMENTS'),'/home/user');
	value='XDG_DESKTOP_DIR="$HOME/New Desktop"';
	assert.equal((await meta.getSpecialDirs()).get('DESKTOP'),'/home/user/Desktop');
	assert.equal((await meta.reloadSpecialDirs()).get('DESKTOP'),'/home/user/New Desktop');
	assert.equal(reads,2);
});
