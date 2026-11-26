const {registerHooks}=require('node:module');
const {test}=require('node:test');
const assert=require('node:assert/strict');
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}});
const {ThunarFileCache}=require('../thunar-file.ts');
const {parseApplicationOptions,processFilenames,commandLine}=require('../thunar-application.ts');
const {pokeFile,pokeLocation}=require('../thunar-browser.ts');
function fixture(){
	const paths=new Map([['/home/user',{directory:true}],['/home/user/file.txt',{directory:false}],['/tmp',{directory:true}],['/tmp/file',{directory:false}]]);
	const fs={async stat(path){if(!paths.has(path))throw Object.assign(Error('ENOENT: '+path),{code:'ENOENT'});return {size:0,mtime:1,...paths.get(path)};}};
	const files=new ThunarFileCache(fs);
	const events=[];
	const host={async openWindow(dir,id,force){events.push(['window',dir.path,id,force]);return {showAndSelectFiles(uris){events.push(['select',...uris])}}},async launchFile(file,id){events.push(['launch',file.path,id])},showOpenError(name){events.push(['error',name])},quit(){events.push(['quit'])},setDaemon(v){events.push(['daemon',v])},printVersion(){events.push(['version'])},async bulkRename(cwd,names,standalone){events.push(['bulk',cwd,...names,standalone])}};
	return {files,paths,host,events};
}
test('Thunar option entries accept short clusters, interspersed arguments, hidden id and terminator',()=>{
	assert.deepEqual(parseApplicationOptions(['thunar','a','-Bw','--sm-client-id=xyz','--','--daemon']),{bulkRename:true,forceNewWindow:true,daemon:false,quit:false,version:false,smClientId:'xyz',filenames:['a','--daemon']});
	assert.throws(()=>parseApplicationOptions(['thunar','--unknown']),/Unknown option/);
	assert.throws(()=>parseApplicationOptions(['thunar','--sm-client-id']),/Missing argument/);
});
test('command line preflight resolves all names, regular files select instead of executing, force consumed once',async()=>{
	const {files,host,events}=fixture();try{
		assert.equal(await commandLine(files,host,['thunar','-w','file.txt','/tmp'],'/home/user'),0);
		assert.deepEqual(events,[['window','/home/user',null,true],['select','file:///home/user/file.txt'],['window','/tmp',null,false]]);
		events.length=0;
		assert.equal(await commandLine(files,host,['thunar','file.txt','missing'],'/home/user'),1);
		assert.deepEqual(events,[['error','missing']]);
		events.length=0;
		assert.equal(await commandLine(files,host,['thunar'],'/tmp'),0);
		assert.deepEqual(events,[['window','/tmp',null,false]]);
	}finally{files.dispose()}
});
test('local options precede remote quit, daemon and bulk rename; explicit launch uses target',async()=>{
	const {files,host,events}=fixture();try{
		for(const args of [['-V','-q'],['-q','--daemon'],['--daemon','-B'],['-B','file']])
			assert.equal(await commandLine(files,host,['thunar',...args],'/tmp'),0);
		await processFilenames(files,host,'/tmp',['file'],'launch','startup');
		assert.deepEqual(events,[['version'],['quit'],['daemon',true],['bulk','/tmp','file',true],['launch','/tmp/file','startup']]);
	}finally{files.dispose()}
});
test('browser shortcut recursion retains original source; mounted mountables resolve one target; cycles reject',async()=>{
	const {files,paths}=fixture();try{
		paths.set('/shortcut',{directory:false,kind:'shortcut',targetUri:'file:///shortcut2'});
		paths.set('/shortcut2',{directory:false,kind:'shortcut',targetUri:'file:///tmp/file'});
		paths.set('/mount',{directory:false,kind:'mountable',mounted:true,targetUri:'file:///tmp'});
		paths.set('/loop',{directory:false,kind:'shortcut',targetUri:'file:///loop'});
		const source=await files.getForUri('/shortcut');
		const result=await pokeFile(files,source);
		assert.equal(result.source,source);assert.equal(result.target.path,'/tmp/file');
		assert.equal((await pokeLocation(files,{path:'/mount',uri:'file:///mount'})).target.path,'/tmp');
		await assert.rejects(pokeFile(files,await files.getForUri('/loop')),{code:'TOO_MANY_LINKS'});
	}finally{files.dispose()}
});
